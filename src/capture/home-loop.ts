/** Private, in-memory image checks for a repeated approach in one walk. */
import { frameRay, projectToFrame } from '../shared/frame-projection.ts'
import { isUsablePose, planeNormal, dot, pointInPolygon, poseInverseApply, sub } from '../ar/scene-geometry.ts'
import type { ScenePlane, Vec3 } from '../world/types.ts'
import type { AcceptedView } from './room-photo-views.ts'
import type { HomeStep } from './home-stitch.ts'
import { fitLongEdge, motionBlurLimitPx } from './frame-image.ts'
import { usableLens } from './view-arc.ts'
import { distance, fit, transform, type Pair } from './home-graph.ts'

interface Feature {
  point: Vec3
  patch: Float32Array
}
export interface LoopView {
  camera: Vec3
  features: Feature[]
  fingerprint: number
}

export async function readHomePhoto(
  view: AcceptedView,
  jpeg: Blob,
  step: HomeStep,
): Promise<LoopView | undefined> {
  const lens = view.intrinsics
  if (
    !lens ||
    !usableLens(lens) ||
    !lens.fx ||
    !lens.fy ||
    jpeg.size > 12 * 1024 * 1024 ||
    (view.motionBlurPx ?? 0) > motionBlurLimitPx(Math.max(lens.width, lens.height))
  )
    return
  const image = await createImageBitmap(jpeg)
  try {
    if (image.width !== lens.width || image.height !== lens.height) return
    const { width, height } = fitLongEdge(image.width, image.height, 192)
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(image, 0, 0, width, height)
    const rgba = ctx.getImageData(0, 0, width, height).data
    const grey = new Uint8Array(width * height)
    for (let i = 0; i < grey.length; i++) grey[i] = (rgba[i * 4] + 2 * rgba[i * 4 + 1] + rgba[i * 4 + 2]) >> 2
    return extractView(view, step, grey, width, height)
  } finally {
    image.close()
  }
}

// Lift an image corner only with metric support. First use a calibrated patch of
// registered depth, then a nearby projected visual point or a measured wall.
function liftCorners(view: AcceptedView, step: HomeStep, w: number, h: number) {
  const lens = view.intrinsics!
  const frame = { pose: view.pose, intrinsics: lens }
  const walls: ScenePlane[] = step.planes
    .filter(
      (p) =>
        (p.epoch ?? 0) === view.epoch &&
        p.semanticLabel === 'wall' &&
        p.confidence !== 'low' &&
        isUsablePose(p.pose) &&
        p.polygon.length >= 3 &&
        p.polygon.length <= 128,
    )
    .slice(0, 32)
  const points = (step.points ?? []).slice(0, 1024).flatMap((p) => {
    const q = projectToFrame(frame, p)
    return q ? [{ p, x: (q.u * w) / lens.width, y: (q.v * h) / lens.height }] : []
  })
  return (x: number, y: number): Vec3 | undefined => {
    const u = ((x + 0.5) * lens.width) / w,
      v = ((y + 0.5) * lens.height) / h
    const ray = frameRay(frame, u, v)
    if (!ray) return
    const { origin, direction } = ray
    const at = (t: number) => ({
      x: origin.x + t * direction.x,
      y: origin.y + t * direction.y,
      z: origin.z + t * direction.z,
    })
    const grid = view.coverageDepth
    if (grid) {
      const i =
        Math.floor((u / lens.width) * grid.width) + grid.width * Math.floor((v / lens.height) * grid.height)
      const depth = grid.farthest[i] / 1000
      if (depth >= 0.5 && depth <= 5 && !(grid.mixed[i >> 3] & (1 << (i & 7))))
        return at(depth * Math.hypot(1, (u - lens.cx!) / lens.fx!, (v - lens.cy!) / lens.fy!))
      return
    }
    let nearest = 1.75,
      feature: Vec3 | undefined
    for (const q of points) {
      const e = Math.hypot(q.x - x - 0.5, q.y - y - 0.5)
      if (e < nearest) {
        nearest = e
        feature = q.p
      }
    }
    if (feature) return feature
    let depth = 5,
      hit: Vec3 | undefined
    for (const wall of walls) {
      const normal = planeNormal(wall.pose)
      const incidence = dot(normal, direction)
      if (Math.abs(incidence) < 0.4) continue
      const t = dot(normal, sub(wall.pose.position, origin)) / incidence
      if (!(t > 0.5 && t < depth)) continue
      const p = at(t),
        local = poseInverseApply(wall.pose, p)
      if (!pointInPolygon(local.x, local.z, wall.polygon)) continue
      depth = t
      hit = p
    }
    return hit
  }
}

/** One well-localized corner per tile, then contrast-normalised patches. */
export function extractView(
  view: AcceptedView,
  step: HomeStep,
  grey: Uint8Array,
  w: number,
  h: number,
): LoopView {
  const lift = liftCorners(view, step, w, h)
  const features: Feature[] = []
  for (let top = 4; top < h - 4; top += 18)
    for (let left = 4; left < w - 4; left += 18) {
      let best = 6000,
        center = -1
      for (let y = top; y < Math.min(top + 18, h - 4); y++)
        for (let x = left; x < Math.min(left + 18, w - 4); x++) {
          let a = 0,
            b = 0,
            c = 0
          for (let j = -1; j <= 1; j++)
            for (let i = -1; i <= 1; i++) {
              const k = (y + j) * w + x + i,
                dx = grey[k + 1] - grey[k - 1],
                dy = grey[k + w] - grey[k - w]
              a += dx * dx
              b += dx * dy
              c += dy * dy
            }
          const score = a + c - Math.hypot(a - c, 2 * b)
          if (score > best) {
            best = score
            center = y * w + x
          }
        }
      if (center < 0) continue
      const point = lift(center % w, Math.floor(center / w))
      if (!point || features.some((f) => Math.hypot(distance(f.point, point), f.point.y - point.y) < 0.08))
        continue
      const patch = new Float32Array(49)
      let mean = 0,
        k = 0,
        norm = 0
      for (let j = -3; j <= 3; j++)
        for (let i = -3; i <= 3; i++) mean += (patch[k++] = grey[center + j * w + i]) / 49
      for (let i = 0; i < 49; i++) {
        patch[i] -= mean
        norm += patch[i] * patch[i]
      }
      if (norm < 4900) continue
      norm = Math.sqrt(norm)
      for (let i = 0; i < 49; i++) patch[i] /= norm
      features.push({ point, patch })
    }
  const fingerprint = grey.reduce((v, b) => (Math.imul(31, v) + b) | 0, 0)
  return { camera: { ...view.pose.position }, features, fingerprint }
}

function nearest(f: Feature, pool: Feature[]) {
  let index = -1,
    first = -1,
    second = -1
  for (let i = 0; i < pool.length; i++) {
    const q = pool[i]
    let score = 0
    for (let k = 0; k < 49; k++) score += q.patch[k] * f.patch[k]
    if (score > first) {
      second = first
      first = score
      index = i
    } else if (score > second) second = score
  }
  return first > 0.8 && 1 - first < 0.55 * (1 - second) ? index : -1
}

/** Require mutual image matches, a low-drift rigid fit, vertical and horizontal
 * spread, and held-out support. A similar heading or trajectory earns no vote. */
export function visualPairs(a: LoopView, b: LoopView): Pair[] | undefined {
  if (Math.hypot(distance(a.camera, b.camera), a.camera.y - b.camera.y) > 1.1) return
  const pairs = a.features.flatMap((f, i) => {
    const j = nearest(f, b.features)
    if (j < 0 || nearest(b.features[j], a.features) !== i) return []
    const p = f.point,
      q = b.features[j].point
    return Math.abs(p.y - q.y) <= 0.08 && distance(p, q) < 0.35 ? [{ a: p, b: q }] : []
  })
  if (pairs.length < 12) return
  const train = pairs.filter((_, i) => i % 4 !== 0),
    check = pairs.filter((_, i) => i % 4 === 0)
  const seed = fit(train)
  const consistent = train.filter((p) => distance(transform(p.a, seed), p.b) < 0.08)
  if (consistent.length < 0.75 * train.length) return
  const t = fit(consistent)
  const agrees = (p: Pair) => distance(transform(p.a, t), p.b) <= 0.065
  if (Math.abs(t.yawRad) > 0.085 || check.filter(agrees).length < Math.max(3, check.length * 0.7)) return
  const good = pairs.filter(agrees)
  const heights = good.map((p) => p.a.y)
  if (
    good.length < 10 ||
    Math.max(...heights) - Math.min(...heights) < 0.55 ||
    !good.some((p) => good.some((q) => distance(p.a, q.a) > 1.1))
  )
    return
  return good
}
