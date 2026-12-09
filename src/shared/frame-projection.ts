/**
 * Which keyframe photos see a point, and where in each photo it lands: the link between a tag in the scan and the
 * images it was captured in (wave 25, ticket 0002).
 *
 * The link is geometric, not recorded. A keyframe stores the pose its camera had (camera to scan, the three.js
 * convention: the camera looks down -Z with +Y up) and the pinhole of its JPEG (`FrameObservation` in
 * src/world/types.ts). An object's position is in the same scan frame, so projecting it through each keyframe's
 * pinhole says which photos show it, without a field on the detection naming its source frame. The same maths run
 * backwards give the ray through a pixel, which is how a tag placed on a photo finds its place in the scan.
 *
 * Pixels are the image's own: x right, y down, origin at the top-left corner (CameraIntrinsics,
 * src/shared/camera-intrinsics.ts). No lens distortion is modelled, as nowhere else in the capture path does.
 *
 * Pure and import-free beyond types and the shared pose maths, so the editor, the Node tests and the server can all
 * use it.
 */
import type { CameraIntrinsics } from './camera-intrinsics.ts'
import { conjugateQuat, isRotation, rotateVectorByQuat, type QuatLike, type Vec3Like } from './pose-math.ts'

/** The part of a FrameObservation this module reads. */
export interface ProjectableFrame {
  pose: { position: Vec3Like; rotation: QuatLike }
  intrinsics: { width: number; height: number; fovYDeg?: number; fx?: number; fy?: number; cx?: number; cy?: number }
  /** False when the record had no whole pose: such a frame is at the origin, unturned, and sees nothing. */
  posed?: boolean
}

/** Where a point lands in one photo. */
export interface FramePixel {
  /** Pixels from the left edge. */
  u: number
  /** Pixels from the top edge. */
  v: number
  /** Distance in front of the camera along its view axis, metres. */
  depthM: number
}

export interface ProjectOptions {
  /** Points nearer than this are not seen. Default 0.05 m, the frustum's near plane on the server. */
  nearM?: number
  /** Points farther than this are not counted as seen. Default 6 m: far enough for a room, near enough to name a thing. */
  farM?: number
  /** Pixels a point may lie outside the image and still count, for an object whose centre is just off the edge. Default 0. */
  marginPx?: number
}

const DEFAULT_NEAR_M = 0.05
const DEFAULT_FAR_M = 6
const DEFAULT_FOV_Y_DEG = 60

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * The pinhole of a frame, in its image's pixels. Recorded fx/fy/cx/cy win; without them the focal length comes from
 * the vertical field of view and the principal point is the image centre. Null when the image has no size.
 */
export function framePinhole(frame: ProjectableFrame): CameraIntrinsics | null {
  const { width, height } = frame.intrinsics
  if (!finite(width) || !finite(height) || width <= 1 || height <= 1) return null
  const fovYDeg = finite(frame.intrinsics.fovYDeg) && frame.intrinsics.fovYDeg > 0 && frame.intrinsics.fovYDeg < 180
    ? frame.intrinsics.fovYDeg
    : DEFAULT_FOV_Y_DEG
  const fromFov = (height / 2) / Math.tan((fovYDeg * Math.PI) / 360)
  const fy = finite(frame.intrinsics.fy) && frame.intrinsics.fy > 0 ? frame.intrinsics.fy : fromFov
  const fx = finite(frame.intrinsics.fx) && frame.intrinsics.fx > 0 ? frame.intrinsics.fx : fy
  const cx = finite(frame.intrinsics.cx) ? frame.intrinsics.cx : width / 2
  const cy = finite(frame.intrinsics.cy) ? frame.intrinsics.cy : height / 2
  return { fx, fy, cx, cy, width, height }
}

/** Whether a frame's pose can place anything: it was recorded whole and its rotation is a rotation. */
export function framePosed(frame: ProjectableFrame): boolean {
  return frame.posed !== false && isRotation(frame.pose.rotation)
    && finite(frame.pose.position.x) && finite(frame.pose.position.y) && finite(frame.pose.position.z)
}

/**
 * Where `point` (scan frame, metres) lands in `frame`'s photo, or null when the photo does not show it: the frame has
 * no pose, the point is behind the camera or outside [nearM, farM], or it falls outside the image (plus marginPx).
 */
export function projectToFrame(frame: ProjectableFrame, point: Vec3Like, options: ProjectOptions = {}): FramePixel | null {
  if (!framePosed(frame)) return null
  const pinhole = framePinhole(frame)
  if (!pinhole) return null
  const { position, rotation } = frame.pose
  const camera = rotateVectorByQuat(conjugateQuat(rotation), {
    x: point.x - position.x,
    y: point.y - position.y,
    z: point.z - position.z,
  })
  const depthM = -camera.z
  if (!(depthM >= (options.nearM ?? DEFAULT_NEAR_M)) || depthM > (options.farM ?? DEFAULT_FAR_M)) return null
  const u = pinhole.cx + pinhole.fx * (camera.x / depthM)
  const v = pinhole.cy - pinhole.fy * (camera.y / depthM)
  const margin = Math.max(0, options.marginPx ?? 0)
  if (u < -margin || u > pinhole.width + margin || v < -margin || v > pinhole.height + margin) return null
  return { u, v, depthM }
}

/** One photo that sees a point. */
export interface FrameSighting<F> {
  frame: F
  pixel: FramePixel
  /** How good a view it is, lower is better: depth times (1 + its off-centre share). Sightings of one point in several scans' frames sort by it. */
  score: number
}

/**
 * Every frame that sees `point`, best view first: the nearer the camera and the nearer the image centre, the better.
 * `limit` keeps the best few (default: all).
 */
export function framesSeeing<F extends ProjectableFrame>(
  frames: readonly F[],
  point: Vec3Like,
  options: ProjectOptions & { limit?: number } = {},
): FrameSighting<F>[] {
  const sightings: FrameSighting<F>[] = []
  for (const frame of frames) {
    const pixel = projectToFrame(frame, point, options)
    if (!pixel) continue
    const pinhole = framePinhole(frame)!
    // Off-centre distance as a share of the half diagonal, 0 at the centre and 1 at a corner.
    const off = Math.hypot(pixel.u - pinhole.width / 2, pixel.v - pinhole.height / 2) / Math.hypot(pinhole.width / 2, pinhole.height / 2)
    sightings.push({ frame, pixel, score: pixel.depthM * (1 + off) })
  }
  sightings.sort((a, b) => a.score - b.score)
  const kept = options.limit !== undefined ? sightings.slice(0, Math.max(0, options.limit)) : sightings
  return kept
}

/**
 * The ray in the scan frame through pixel (u, v) of `frame`'s photo: from the camera's centre, `direction` a unit
 * vector. Null when the frame has no pose or no pinhole. A point `t` metres along it projects back to (u, v) at depth
 * `t * cos` of its angle off the view axis.
 */
export function frameRay(frame: ProjectableFrame, u: number, v: number): { origin: Vec3Like; direction: Vec3Like } | null {
  if (!framePosed(frame) || !finite(u) || !finite(v)) return null
  const pinhole = framePinhole(frame)
  if (!pinhole) return null
  const local = { x: (u - pinhole.cx) / pinhole.fx, y: -(v - pinhole.cy) / pinhole.fy, z: -1 }
  const world = rotateVectorByQuat(frame.pose.rotation, local)
  const length = Math.hypot(world.x, world.y, world.z)
  const { x, y, z } = frame.pose.position
  return { origin: { x, y, z }, direction: { x: world.x / length, y: world.y / length, z: world.z / length } }
}

/**
 * The four corners of a frame's image plane at `distanceM` in front of its camera, in the camera's own frame (x right,
 * y up, -z forward): top-left, top-right, bottom-right, bottom-left. What a frustum drawn from the real pinhole puts
 * its photo on. Null when the image has no size.
 */
export function frameImageCorners(frame: ProjectableFrame, distanceM: number): [Vec3Like, Vec3Like, Vec3Like, Vec3Like] | null {
  const pinhole = framePinhole(frame)
  if (!pinhole || !(distanceM > 0)) return null
  const at = (u: number, v: number): Vec3Like => ({
    x: ((u - pinhole.cx) / pinhole.fx) * distanceM,
    y: (-(v - pinhole.cy) / pinhole.fy) * distanceM,
    z: -distanceM,
  })
  return [at(0, 0), at(pinhole.width, 0), at(pinhole.width, pinhole.height), at(0, pinhole.height)]
}
