/** Offline review only. Never export raw pixels, poses or the registration observations to MCP. */
import { pointInPolygon, polygonArea } from '../../src/ar/scene-geometry.ts'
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
const coordinate = z.number().min(-10000).max(10000)
const measuredSurface = z.strictObject({
  epoch: natural,
  kind: z.enum(['wall', 'counter', 'ceiling']),
  polygon: z
    .array(z.tuple([coordinate, coordinate, coordinate]))
    .min(3)
    .max(512),
})
export const reviewSchema = z.strictObject({
  reference: z.string().min(1),
  referenceEpoch: natural,
  surfaces: z.array(measuredSurface).max(128).optional(),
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

/** The observed floor can stop at furniture. Test elevated points against actual
 * bounded surfaces in the reference frame, without changing the floor or point. */
export const surfaceEvidence = z.strictObject({
  wallOffsetM: z.number().nonnegative().optional(),
  onCameraSideOfWall: z.boolean().optional(),
  belowCeilingPatch: z.literal(true).optional(),
  counterHeightDeltaM: z.number().optional(),
  counterEdgeGapM: z.number().nonnegative().optional(),
})

type UV = [number, number]
function edgeDistance(point: UV, poly: UV[]) {
  return Math.min(
    ...poly.map(([x, y], i) => {
      const [x1, y1] = poly[(i + 1) % poly.length]!
      const a = x1 - x,
        b = y1 - y,
        u = point[0] - x,
        v = point[1] - y
      const t = Math.max(0, Math.min(1, (u * a + v * b) / (a * a + b * b || 1)))
      return Math.hypot(u - t * a, v - t * b)
    }),
  )
}
export function floorProjection(u: number, v: number, outlines: UV[][]) {
  const patches = outlines.filter((poly) => polygonArea(poly) > 1e-10)
  if (!patches.length) return null
  // Signed offset to a measured patch, never a claim about a closed room.
  const offsets = patches.map((poly) => {
    const gap = edgeDistance([u, v], poly)
    if (gap <= 1e-8) return 0
    return pointInPolygon(u, v, poly) ? gap : -gap
  })
  const signed = Math.max(...offsets)
  return { inside: signed >= 0, edgeOffsetM: Math.round(signed * 1000) / 1000 }
}
export function referenceSurfaces(spec: Review) {
  const origins = spec.groups
    .flatMap((g) => g.tracks.flat())
    .filter((s) => s.epoch === spec.referenceEpoch)
    .map((s) => {
      const { x, y, z } = s.pose.position
      return [x, y, z] as V
    })
  const planes = (spec.surfaces ?? []).map(({ kind, polygon, epoch }) => {
    if (epoch !== spec.referenceEpoch) throw Error('Surface must be in the reference epoch')
    const o = polygon[0]!
    const sub = (p: V) => add(p, scale(o, -1))
    const area = polygon.reduce<V>(
      (sum, p, i) => add(sum, cross(sub(p), sub(polygon[(i + 1) % polygon.length]!))),
      [0, 0, 0],
    )
    const length = Math.hypot(...area)
    if (length < 0.02) throw Error('Degenerate reference polygon')
    const n = scale(area, 1 / length)
    const distance = (p: V) => dot(n, sub(p))
    if (
      polygon.some((p) => Math.abs(distance(p)) > 0.01) ||
      (kind === 'wall' ? Math.abs(n[1]) > 0.1 : Math.abs(n[1]) < 0.995)
    )
      throw Error('Inconsistent reference surface')
    const axis = cross(n, kind === 'wall' ? [0, 1, 0] : [1, 0, 0])
    const e = scale(axis, 1 / Math.hypot(...axis)),
      f = cross(n, e)
    const project = (p: V): UV => [dot(e, sub(p)), dot(f, sub(p))]
    const outline = polygon.map(project)
    const side =
      origins.length >= 3 && origins.every((p) => distance(p) > 0.05)
        ? 1
        : origins.length >= 3 && origins.every((p) => distance(p) < -0.05)
          ? -1
          : 0
    return { kind, distance, project, outline, side, n }
  })
  return (p: { u: number; v: number; up: number }) => {
    const q: V = [p.u, p.up, -p.v]
    const result: z.infer<typeof surfaceEvidence> = {}
    const mm = (x: number) => Math.round(x * 1000) / 1000
    let nearestWall = Infinity,
      nearestCounter = Infinity
    for (const { kind, project, outline, distance, n, side } of planes) {
      const d = distance(q)
      const uv = project(kind === 'wall' ? q : add(q, [0, -d / n[1], 0]))
      const inside = pointInPolygon(...uv, outline) || edgeDistance(uv, outline) <= 1e-8
      if (kind === 'wall' && inside && Math.abs(d) < nearestWall && Math.abs(d) <= 0.6) {
        nearestWall = Math.abs(d)
        result.wallOffsetM = mm(nearestWall)
        delete result.onCameraSideOfWall
        if (side && nearestWall > 0.01) result.onCameraSideOfWall = side * d > 0
      }
      if (kind === 'ceiling' && inside && d / n[1] < 0) result.belowCeilingPatch = true
      if (kind === 'counter') {
        const gap = inside ? 0 : edgeDistance(uv, outline)
        const delta = d / n[1],
          dist = Math.hypot(gap, delta)
        if (gap <= 0.08 && Math.abs(delta) <= 0.05 && dist < nearestCounter) {
          nearestCounter = dist
          result.counterHeightDeltaM = mm(delta)
          result.counterEdgeGapM = mm(gap)
        }
      }
    }
    return Object.keys(result).length ? result : undefined
  }
}
