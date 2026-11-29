/**
 * The geometry the scene code shares: poses applied to points, plane polygons (area, inside test, outline in the scan
 * frame) and the upright box around a mesh's bounds. Used by the WebXR scene (./xr-scene.ts), the ARCore planes
 * (./native-scene.ts) and the scene tier of the resolver (src/spatial/scene-raycast.ts), so each rule exists once.
 *
 * Conventions are the contract's (src/world/types.ts, "Scene structure"): the scan frame is right-handed, +Y up, metres;
 * a plane's pose has its normal along local +Y and its polygon in local x, z; a volume's size is along its own x, y (up)
 * and z. Pure and browser-safe: no DOM, no three.js.
 */
import type { Quat, ScenePose, Vec3 } from '../world/types.ts'
import { conjugateQuat, rotateVectorByQuat } from '../shared/pose-math.ts'

export const UP: Vec3 = { x: 0, y: 1, z: 0 }

export function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

export function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s }
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}

export function length(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z)
}

export function normalize(a: Vec3): Vec3 | null {
  const n = length(a)
  return n > 1e-12 && Number.isFinite(n) ? scale(a, 1 / n) : null
}

export function isFiniteVec3(v: Vec3 | null | undefined): v is Vec3 {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
}

/** Four finite numbers, not all zero: something a pose can be turned by. */
export function isUsableQuat(q: Quat | null | undefined): q is Quat {
  if (!q || ![q.x, q.y, q.z, q.w].every(Number.isFinite)) return false
  return Math.hypot(q.x, q.y, q.z, q.w) > 1e-9
}

export function unitQuat(q: Quat): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
}

export function isUsablePose(pose: ScenePose | null | undefined): pose is ScenePose {
  return !!pose && isFiniteVec3(pose.position) && isUsableQuat(pose.rotation)
}

/** A point given in a pose's local frame, in the frame the pose is given in. */
export function poseApply(pose: ScenePose, local: Vec3): Vec3 {
  return add(rotateVectorByQuat(pose.rotation, local), pose.position)
}

/** A point of the pose's frame, in the pose's local frame: the inverse of poseApply. */
export function poseInverseApply(pose: ScenePose, point: Vec3): Vec3 {
  return rotateVectorByQuat(conjugateQuat(pose.rotation), sub(point, pose.position))
}

/** A direction, turned by the pose's rotation only. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  return rotateVectorByQuat(q, v)
}

export function rotateInverse(q: Quat, v: Vec3): Vec3 {
  return rotateVectorByQuat(conjugateQuat(q), v)
}

/** The rotation about +Y by `rad` radians. It takes +X to (cos, 0, -sin). */
export function yawQuat(rad: number): Quat {
  return { x: 0, y: Math.sin(rad / 2), z: 0, w: Math.cos(rad / 2) }
}

/** The yaw (about +Y) whose +X is the horizontal direction `dir`, or null when `dir` has no horizontal part. */
export function yawQuatFacing(dir: Vec3): Quat | null {
  const h = normalize({ x: dir.x, y: 0, z: dir.z })
  return h ? yawQuat(Math.atan2(-h.z, h.x)) : null
}

/** A plane pose's normal in its frame: its local +Y turned. */
export function planeNormal(pose: ScenePose): Vec3 {
  return rotate(pose.rotation, UP)
}

/**
 * A polygon without a repeated closing vertex, of at most `maxVertices` vertices (an even decimation, first vertex
 * kept). Vertices with a coordinate that is not a finite number are dropped.
 */
export function cleanPolygon(points: ReadonlyArray<readonly [number, number]>, maxVertices: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const [x, z] of points) {
    if (Number.isFinite(x) && Number.isFinite(z)) out.push([x, z])
  }
  if (out.length > 1) {
    const [fx, fz] = out[0]!
    const [lx, lz] = out[out.length - 1]!
    if (Math.abs(fx - lx) < 1e-9 && Math.abs(fz - lz) < 1e-9) out.pop()
  }
  if (out.length <= maxVertices || maxVertices < 3) return out
  const kept: Array<[number, number]> = []
  for (let i = 0; i < maxVertices; i++) kept.push(out[Math.floor((i * out.length) / maxVertices)]!)
  return kept
}

/** The polygon's area by the shoelace formula, square metres. */
export function polygonArea(polygon: ReadonlyArray<readonly [number, number]>): number {
  let twice = 0
  for (let i = 0; i < polygon.length; i++) {
    const [x1, z1] = polygon[i]!
    const [x2, z2] = polygon[(i + 1) % polygon.length]!
    twice += x1 * z2 - x2 * z1
  }
  return Math.abs(twice) / 2
}

/** Whether (x, z) is inside the polygon, by the even-odd rule. A point on an edge may read either way. */
export function pointInPolygon(x: number, z: number, polygon: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i]!
    const [xj, zj] = polygon[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/** The plane's outline in the frame its pose is given in: each polygon vertex (x, 0, z) through the pose. */
export function planeOutline(pose: ScenePose, polygon: ReadonlyArray<readonly [number, number]>): Array<[number, number, number]> {
  return polygon.map(([x, z]) => {
    const p = poseApply(pose, { x, y: 0, z })
    return [p.x, p.y, p.z]
  })
}

export type PlaneOrientation = 'horizontal' | 'vertical'

/** How far a normal may lean and still be called horizontal-facing or vertical-facing, degrees. */
const ORIENTATION_TOLERANCE_DEG = 30

/** Horizontal when the normal is within 30° of vertical, vertical when it is within 30° of level, otherwise null. */
export function orientationOfNormal(normal: Vec3): PlaneOrientation | null {
  const n = normalize(normal)
  if (!n) return null
  const tilt = Math.abs(n.y)
  if (tilt >= Math.cos((ORIENTATION_TOLERANCE_DEG * Math.PI) / 180)) return 'horizontal'
  if (tilt <= Math.sin((ORIENTATION_TOLERANCE_DEG * Math.PI) / 180)) return 'vertical'
  return null
}

/** An upright box: centre and yaw in the scan frame, full side lengths along its own x, y (up), z. */
export interface UprightBox {
  center: Vec3
  rotation: Quat
  size: Vec3
}

/**
 * The upright box around a local box (`min`..`max` in a pose's frame), in the pose's frame: its yaw follows the local
 * axis that is most nearly level, its +Y is up, and it holds the eight corners. A runtime's mesh frame may have its up
 * along local +Y or local +Z; the box comes out upright either way, and for a local box that is upright already it is
 * that box. Null when the pose or the bounds are not usable.
 */
export function uprightBoxAround(pose: ScenePose, min: Vec3, max: Vec3): UprightBox | null {
  if (!isUsablePose(pose) || !isFiniteVec3(min) || !isFiniteVec3(max)) return null
  const q = unitQuat(pose.rotation)
  const axes = [rotate(q, { x: 1, y: 0, z: 0 }), rotate(q, { x: 0, y: 1, z: 0 }), rotate(q, { x: 0, y: 0, z: 1 })]
  let up = 0
  for (let k = 1; k < 3; k++) if (Math.abs(axes[k]!.y) > Math.abs(axes[up]!.y)) up = k
  // The first of the other two local axes sets the yaw: x, unless x is the one that points up.
  const along = up === 0 ? 1 : 0
  const yaw = yawQuatFacing(axes[along]!) ?? yawQuatFacing(axes[3 - up - along]!) ?? { x: 0, y: 0, z: 0, w: 1 }
  const lo = { x: Infinity, y: Infinity, z: Infinity }
  const hi = { x: -Infinity, y: -Infinity, z: -Infinity }
  for (const cx of [min.x, max.x]) {
    for (const cy of [min.y, max.y]) {
      for (const cz of [min.z, max.z]) {
        const world = poseApply({ position: pose.position, rotation: q }, { x: cx, y: cy, z: cz })
        const inYaw = rotateInverse(yaw, sub(world, pose.position))
        lo.x = Math.min(lo.x, inYaw.x)
        lo.y = Math.min(lo.y, inYaw.y)
        lo.z = Math.min(lo.z, inYaw.z)
        hi.x = Math.max(hi.x, inYaw.x)
        hi.y = Math.max(hi.y, inYaw.y)
        hi.z = Math.max(hi.z, inYaw.z)
      }
    }
  }
  const mid = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2, z: (lo.z + hi.z) / 2 }
  return {
    center: add(pose.position, rotate(yaw, mid)),
    rotation: yaw,
    size: { x: hi.x - lo.x, y: hi.y - lo.y, z: hi.z - lo.z },
  }
}

/** The axis-aligned bounds of x, y, z triples. Null for none. */
export function boundsOf(xyz: ArrayLike<number>): { min: Vec3; max: Vec3 } | null {
  const count = Math.floor(xyz.length / 3)
  if (count === 0) return null
  const min = { x: Infinity, y: Infinity, z: Infinity }
  const max = { x: -Infinity, y: -Infinity, z: -Infinity }
  let seen = 0
  for (let i = 0; i < count; i++) {
    const x = xyz[i * 3]!
    const y = xyz[i * 3 + 1]!
    const z = xyz[i * 3 + 2]!
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    seen++
    if (x < min.x) min.x = x
    if (y < min.y) min.y = y
    if (z < min.z) min.z = z
    if (x > max.x) max.x = x
    if (y > max.y) max.y = y
    if (z > max.z) max.z = z
  }
  return seen > 0 ? { min, max } : null
}

/** How far apart two poses are: metres between their positions and degrees between their rotations. */
export function poseChange(a: ScenePose, b: ScenePose): { moveM: number; turnDeg: number } {
  const moveM = length(sub(a.position, b.position))
  const qa = unitQuat(a.rotation)
  const qb = unitQuat(b.rotation)
  const d = Math.min(1, Math.abs(qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w))
  return { moveM, turnDeg: (2 * Math.acos(d) * 180) / Math.PI }
}

/**
 * Points spread over a plane polygon, in the frame the pose is given in: a grid of `spacingM` over the polygon's
 * bounds, the ones inside kept, at most `max`. A polygon too small for the grid gives its centroid.
 */
export function samplePolygon(pose: ScenePose, polygon: ReadonlyArray<readonly [number, number]>, spacingM: number, max: number): Vec3[] {
  if (polygon.length < 3 || max <= 0) return []
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const [x, z] of polygon) {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minZ = Math.min(minZ, z)
    maxZ = Math.max(maxZ, z)
  }
  // Widen the spacing until the whole grid fits the cap, so a large floor is covered evenly rather than cut off.
  let step = Math.max(spacingM, 1e-3)
  while ((Math.floor((maxX - minX) / step) + 1) * (Math.floor((maxZ - minZ) / step) + 1) > max) step *= 1.25
  const out: Vec3[] = []
  for (let x = minX + step / 2; x <= maxX && out.length < max; x += step) {
    for (let z = minZ + step / 2; z <= maxZ && out.length < max; z += step) {
      if (pointInPolygon(x, z, polygon)) out.push(poseApply(pose, { x, y: 0, z }))
    }
  }
  if (out.length === 0) {
    const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length
    const cz = polygon.reduce((s, p) => s + p[1], 0) / polygon.length
    out.push(poseApply(pose, { x: cx, y: 0, z: cz }))
  }
  return out
}
