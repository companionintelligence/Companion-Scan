/**
 * Boxes for the room evaluation harness (docs/testing/EVALUATION_ROOMS.md): the frame, the yaw convention, and the
 * overlap of two boxes.
 *
 * Frame: metres, +Y up, right-handed (the frame of the scene, WebXR local-floor and three.js). A box is gravity-aligned
 * and turned about +Y by its yaw, so its footprint is a rectangle in the horizontal (x, z) plane and its vertical
 * extent is an interval on y. Yaw is the right-hand rotation about +Y, in radians: it turns the box's local +x toward
 * -z, so the local x axis points along (cos yaw, 0, -sin yaw) and the local z axis along (sin yaw, 0, cos yaw), the
 * same as three.js's `rotation.y`.
 *
 * Overlap is exact for these boxes: the footprints are clipped against each other as convex polygons (Sutherland and
 * Hodgman), and the clipped area is multiplied by the overlap of the two vertical intervals. A box that comes with a full
 * rotation (a quaternion) is brought to this form by `boxFromPose`: up to TILT_TOLERANCE_DEG of lean it is treated as
 * upright; a box that leans more is replaced by the axis-aligned box around its eight corners, which only ever
 * overstates its volume, and it is marked `tilted` so a report can count it.
 *
 * Node-API-free and dependency-free.
 */

export type Vec3 = [number, number, number]
/** A quaternion as x, y, z, w (the order of OpenXR, three.js and `Quat` in src/world/types.ts). */
export type Quat = [number, number, number, number]

export interface Box3 {
  /** Unique within one file. */
  id: string
  /** The label the metrics compare (already the canon's form for an object; a plane's kind for layout). */
  label: string
  /** Centre: x, y (up), z, metres. */
  center: Vec3
  /** Full side lengths along the box's own x, y (vertical) and z after the yaw, metres. Null when a prediction has no size. */
  size: Vec3 | null
  /** Rotation about +Y, radians. */
  yaw: number
  /** A prediction's confidence, 0 to 1 when it has one. */
  score?: number
  /** For a box made from a full rotation: the lean of its most vertical axis from vertical, degrees. */
  tiltDeg?: number
  /** True when the lean was over the tolerance and the box is its axis-aligned bound instead. */
  tilted?: boolean
}

export type SizedBox = Box3 & { size: Vec3 }

/** How far a box made from a full rotation may lean and still be treated as upright, degrees. */
export const TILT_TOLERANCE_DEG = 10

export const degToRad = (degrees: number): number => (degrees * Math.PI) / 180
export const radToDeg = (radians: number): number => (radians * 180) / Math.PI

export function isSized(box: Box3): box is SizedBox {
  return box.size !== null
}

export function volume(box: SizedBox): number {
  return box.size[0] * box.size[1] * box.size[2]
}

type Point2 = [number, number]

/** The corners of the footprint in the (x, z) plane, counter-clockwise (a proper rotation of the local rectangle). */
export function footprint(box: SizedBox): Point2[] {
  const hx = box.size[0] / 2
  const hz = box.size[2] / 2
  const cos = Math.cos(box.yaw)
  const sin = Math.sin(box.yaw)
  return ([[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]] as Point2[]).map(([lx, lz]) => [
    box.center[0] + lx * cos + lz * sin,
    box.center[2] - lx * sin + lz * cos,
  ])
}

/** Twice the signed area is positive for a counter-clockwise polygon; this is the area itself, absolute. */
export function polygonArea(points: readonly Point2[]): number {
  let twice = 0
  for (let i = 0; i < points.length; i++) {
    const [x1, z1] = points[i]!
    const [x2, z2] = points[(i + 1) % points.length]!
    twice += x1 * z2 - x2 * z1
  }
  return Math.abs(twice) / 2
}

/** Positive when `p` is left of the directed line a to b. */
const side = (a: Point2, b: Point2, p: Point2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])

/** The part of the convex polygon `subject` inside the convex counter-clockwise polygon `clip` (Sutherland and Hodgman). */
export function clipConvex(subject: readonly Point2[], clip: readonly Point2[]): Point2[] {
  let output: Point2[] = [...subject]
  for (let i = 0; i < clip.length && output.length > 0; i++) {
    const a = clip[i]!
    const b = clip[(i + 1) % clip.length]!
    const input = output
    output = []
    let previous = input[input.length - 1]!
    let previousSide = side(a, b, previous)
    for (const current of input) {
      const currentSide = side(a, b, current)
      if (currentSide >= 0) {
        if (previousSide < 0) output.push(crossing(previous, current, previousSide, currentSide))
        output.push(current)
      } else if (previousSide >= 0) {
        output.push(crossing(previous, current, previousSide, currentSide))
      }
      previous = current
      previousSide = currentSide
    }
  }
  return output
}

function crossing(p: Point2, q: Point2, sideP: number, sideQ: number): Point2 {
  const t = sideP / (sideP - sideQ)
  return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]
}

/** The volume the two boxes share, cubic metres. Zero when they do not touch. */
export function intersectionVolume(a: SizedBox, b: SizedBox): number {
  const bottom = Math.max(a.center[1] - a.size[1] / 2, b.center[1] - b.size[1] / 2)
  const top = Math.min(a.center[1] + a.size[1] / 2, b.center[1] + b.size[1] / 2)
  const overlap = top - bottom
  if (!(overlap > 0)) return 0
  const reach = Math.hypot(a.size[0], a.size[2]) / 2 + Math.hypot(b.size[0], b.size[2]) / 2
  if (Math.hypot(a.center[0] - b.center[0], a.center[2] - b.center[2]) >= reach) return 0
  return polygonArea(clipConvex(footprint(a), footprint(b))) * overlap
}

/** Intersection over union of two boxes, 0 to 1. Labels are not looked at here (see `labelAwareIou`). */
export function iou3d(a: SizedBox, b: SizedBox): number {
  const shared = intersectionVolume(a, b)
  if (!(shared > 0)) return 0
  const union = volume(a) + volume(b) - shared
  return union > 0 ? Math.min(1, shared / union) : 0
}

/** The overlap that is zero between boxes of different labels, so a match can only be between like and like. */
export function labelAwareIou(a: SizedBox, b: SizedBox): number {
  return a.label === b.label ? iou3d(a, b) : 0
}

/** The rotation matrix of a quaternion, row by row. A zero quaternion is not a rotation and throws. */
export function quatToMatrix(rotation: Quat): [Vec3, Vec3, Vec3] {
  const [x0, y0, z0, w0] = rotation
  const norm = Math.hypot(x0, y0, z0, w0)
  if (!(norm > 1e-9)) throw new RangeError('rotation is not a quaternion: all four numbers are zero')
  const x = x0 / norm
  const y = y0 / norm
  const z = z0 / norm
  const w = w0 / norm
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ]
}

/** Yaw of a horizontal direction given by its world x and z components: the angle that turns local +x onto it. */
export const yawOfDirection = (dx: number, dz: number): number => Math.atan2(-dz, dx)

export interface PoseBoxInput {
  id: string
  label: string
  center: Vec3
  rotation: Quat
  /** Full side lengths along the box's own x, y and z axes, before any rotation. */
  extents: Vec3
  score?: number
}

/**
 * A box given as a centre, a full rotation and three extents, as the yaw-only box the metrics use. The local axis most
 * aligned with up becomes the vertical one, whichever of the three it is (a Meta scene volume's local z is up; a Scan
 * sidecar box's local y is). If it leans from vertical by no more than `toleranceDeg` the box is upright with the yaw of
 * the first of the other two axes. Otherwise the box is its own axis-aligned bound, marked `tilted`.
 */
export function boxFromPose(input: PoseBoxInput, toleranceDeg = TILT_TOLERANCE_DEG): Box3 {
  const matrix = quatToMatrix(input.rotation)
  const upward: Vec3 = [Math.abs(matrix[1][0]), Math.abs(matrix[1][1]), Math.abs(matrix[1][2])]
  const vertical = upward[0] >= upward[1] && upward[0] >= upward[2] ? 0 : upward[1] >= upward[2] ? 1 : 2
  const tiltDeg = radToDeg(Math.acos(Math.min(1, upward[vertical])))
  const base = { id: input.id, label: input.label, center: [...input.center] as Vec3, ...(input.score !== undefined ? { score: input.score } : {}) }
  if (tiltDeg <= toleranceDeg) {
    const [first, second] = ([0, 1, 2] as const).filter((axis) => axis !== vertical) as [0 | 1 | 2, 0 | 1 | 2]
    return {
      ...base,
      size: [input.extents[first], input.extents[vertical], input.extents[second]],
      yaw: yawOfDirection(matrix[0][first], matrix[2][first]),
      tiltDeg,
    }
  }
  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const sx of [-0.5, 0.5]) {
    for (const sy of [-0.5, 0.5]) {
      for (const sz of [-0.5, 0.5]) {
        const local: Vec3 = [sx * input.extents[0], sy * input.extents[1], sz * input.extents[2]]
        for (let axis = 0; axis < 3; axis++) {
          const row = matrix[axis]!
          const value = input.center[axis]! + row[0] * local[0] + row[1] * local[1] + row[2] * local[2]
          low[axis] = Math.min(low[axis]!, value)
          high[axis] = Math.max(high[axis]!, value)
        }
      }
    }
  }
  return {
    ...base,
    center: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2],
    size: [high[0] - low[0], high[1] - low[1], high[2] - low[2]],
    yaw: 0,
    tiltDeg,
    tilted: true,
  }
}

/** The quaternion of a turn about +Y. */
export function yawQuat(yaw: number): Quat {
  return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]
}

/** A point turned about the vertical axis through the origin by `yaw` (the same turn as a box's yaw). */
export function rotateY(point: Vec3, yaw: number): Vec3 {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  return [point[0] * cos + point[2] * sin, point[1], -point[0] * sin + point[2] * cos]
}

export const distance3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
