/** Offline review only. Never export raw pixels, poses or the registration observations to MCP. */
import { z } from 'zod'
import { rotateVectorByQuat } from '../../src/shared/pose-math.ts'

type V = [number, number, number]
const natural = z.number().int().nonnegative()
const vec = z.object({ x: z.number(), y: z.number(), z: z.number() })
const sample = z.object({
  index: natural,
  epoch: natural,
  holdout: z.boolean(),
  uv: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
  pose: z.object({ position: vec, rotation: vec.extend({ w: z.number() }) }),
  intrinsics: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    fx: z.number().positive(),
    fy: z.number().positive(),
    cx: z.number(),
    cy: z.number(),
  }),
})
const track = z.array(sample).min(4).max(64)
const registration = z
  .strictObject({
    yaw: z.number().min(-Math.PI).max(Math.PI),
    translation: z.tuple([z.number(), z.number(), z.number()]),
    heldOutViews: natural.min(2),
    matchCount: natural.min(20),
    frameLongSidePx: natural.positive(),
    medianErrorPx: z.number().nonnegative(),
    p90ErrorPx: z.number().nonnegative(),
  })
  .refine(
    (r) =>
      r.medianErrorPx <= r.p90ErrorPx &&
      r.medianErrorPx / r.frameLongSidePx <= 0.01 &&
      r.p90ErrorPx / r.frameLongSidePx <= 0.02,
  )
export const landmarkName = z.enum(['reviewed point', 'control midpoint', 'handle top', 'faucet base'])
export const reviewSchema = z.strictObject({
  reference: z.string().min(1),
  referenceEpoch: natural,
  transforms: z.record(z.string().regex(/^\d+$/), registration),
  groups: z
    .array(
      z
        .strictObject({
          objectIds: z.array(z.string().min(1)).min(1).max(20),
          landmark: landmarkName,
          tracks: z.array(track).min(1).max(2),
        })
        .refine((g) => g.tracks.length === (g.landmark === 'control midpoint' ? 2 : 1)),
    )
    .min(1)
    .max(100),
})
export type Review = z.infer<typeof reviewSchema>

const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const scale = (a: V, k: number): V => [k * a[0], k * a[1], k * a[2]]
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function camera(o: z.infer<typeof sample>) {
  const {
    intrinsics: k,
    pose: { position: p, rotation: q },
    uv,
  } = o
  if (Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.01) throw Error('Invalid camera rotation')
  function axis(x: number, y: number, z: number): V {
    const v = rotateVectorByQuat(q, { x, y, z })
    return [v.x, v.y, v.z]
  }
  const x = (uv[0] * k.width - k.cx) / k.fx,
    y = (uv[1] * k.height - k.cy) / k.fy
  const ray = axis(x, -y, -1)
  const origin: V = [p.x, p.y, p.z]
  return {
    origin,
    ray: scale(ray, 1 / Math.hypot(...ray)),
    forward: axis(0, 0, -1),
    size: Math.max(k.width, k.height),
    holdout: o.holdout,
    axes: [
      { axis: axis(1, 0, 0), pixel: x, f: k.fx },
      { axis: axis(0, -1, 0), pixel: y, f: k.fy },
    ],
  }
}
// Solve the three normal equations. A weak baseline is rejected independently below.
function leastSquares(rows: { axis: V; value: number; weight: number }[]): V {
  const cols: [V, V, V] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  let rhs: V = [0, 0, 0]
  for (const { axis, value, weight } of rows) {
    for (const i of [0, 1, 2] as const) cols[i] = add(cols[i], scale(axis, axis[i] * weight))
    rhs = add(rhs, scale(axis, value * weight))
  }
  const [a, b, c] = cols,
    d = dot(a, cross(b, c))
  if (!Number.isFinite(d) || d < 1e-12) throw Error('Ill-conditioned landmark')
  return [dot(rhs, cross(b, c)) / d, dot(rhs, cross(c, a)) / d, dot(rhs, cross(a, b)) / d]
}
/** Calibrated multiview reprojection with robust weighting. Held-out frames never enter the fit. */
export function triangulate(input: unknown) {
  const samples = track.parse(input)
  if (new Set(samples.map((s) => s.epoch)).size !== 1 || new Set(samples.map((s) => s.index)).size !== samples.length)
    throw Error('Track requires distinct frames from one tracking epoch')
  const cameras = samples.map(camera)
  const fit = cameras.filter((c) => !c.holdout)
  if (
    fit.length < 3 ||
    fit.length === cameras.length ||
    !fit.some((a) =>
      fit.some(
        (b) =>
          dot(a.ray, b.ray) < Math.cos((5 * Math.PI) / 180) && Math.hypot(...add(a.origin, scale(b.origin, -1))) >= 0.1,
      ),
    )
  )
    throw Error('Insufficient baseline or held-out evidence')
  let point = leastSquares(
    fit.flatMap((c) =>
      c.axes.map((a) => {
        const axis = add(a.axis, scale(c.forward, -a.pixel))
        return { axis, value: dot(axis, c.origin), weight: 1 }
      }),
    ),
  )
  function project(c: ReturnType<typeof camera>) {
    const offset = add(point, scale(c.origin, -1)),
      depth = dot(c.forward, offset)
    if (!Number.isFinite(depth) || depth <= 0.05) throw Error('Landmark behind camera')
    return c.axes.map((a) => {
      const projected = dot(a.axis, offset) / depth
      const axis = scale(add(a.axis, scale(c.forward, -projected)), a.f / depth)
      const error = (projected - a.pixel) * a.f
      return { axis, value: -error, weight: 1 / Math.hypot(1, error / (c.size / 480)), error }
    })
  }
  for (let i = 0; i < 24; i++) {
    const delta = leastSquares(fit.flatMap(project))
    point = add(point, delta)
    if (Math.hypot(...delta) < 1e-8) break
  }
  const errors = cameras.map((c) => Math.hypot(...project(c).map((r) => r.error)) / c.size)
  if (errors.some((e) => !Number.isFinite(e) || e > 0.015)) throw Error('Reprojection inconsistent')
  return {
    point,
    epoch: samples[0]!.epoch,
    views: fit.length,
    heldOut: Math.max(...errors.filter((_, i) => cameras[i]!.holdout)),
  }
}
export function reviewedPoint(group: Review['groups'][number], review: Review, sameWalk: boolean) {
  const parts = group.tracks.map(triangulate)
  const epoch = parts[0]!.epoch
  if (parts.some((p) => p.epoch !== epoch)) throw Error('Cannot average independent tracking segments')
  if (parts.length === 2 && Math.hypot(...add(parts[0]!.point, scale(parts[1]!.point, -1))) < 0.01)
    throw Error('A midpoint requires distinct landmarks')
  const tr = review.transforms[String(epoch)]
  if (!tr && !(sameWalk && epoch === review.referenceEpoch)) throw Error('Missing alignment to floor reference')
  if (tr && sameWalk && epoch === review.referenceEpoch) throw Error('Reference must remain fixed')
  const [x, y, z] = scale(
    parts.reduce<V>((v, a) => add(v, a.point), [0, 0, 0]),
    1 / parts.length,
  )
  const c = Math.cos(tr?.yaw ?? 0),
    s = Math.sin(tr?.yaw ?? 0)
  const [u, up, w] = add([x * c + z * s, y, z * c - x * s], tr?.translation ?? [0, 0, 0])
  return {
    u,
    v: -w,
    up,
    landmark: group.landmark,
    observations: parts.reduce((n, p) => n + p.views, 0),
    maxHoldoutFraction: Math.max(...parts.map((p) => p.heldOut)),
  }
}
