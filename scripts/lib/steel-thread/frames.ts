/**
 * The keyframes of a synthetic scan: a camera that walks round the room's middle, its pose in the contract's convention
 * (right-handed, y up, metres, camera-to-world with the camera looking down its own -z), the `meta` record a keyframe
 * upload carries, and a placeholder JPEG. The pictures are flat colours: no room is photographed, so nothing here shows
 * what a camera would see. A pose's rotation is the one that turns -z to the direction the camera looks.
 */
import { Jimp } from 'jimp'
import type { Vec3 } from '../eval-rooms/geometry.ts'
import type { Json } from './contract.ts'

export interface Quat {
  x: number
  y: number
  z: number
  w: number
}

export interface Pose {
  position: { x: number; y: number; z: number }
  rotation: Quat
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2])
  if (!(length > 1e-12)) throw new RangeError('a direction of length zero has no rotation')
  return [a[0] / length, a[1] / length, a[2] / length]
}

/** The quaternion of a rotation matrix given by its columns (x, y, z), by the largest-diagonal method. */
export function quatOfColumns(columnX: Vec3, columnY: Vec3, columnZ: Vec3): Quat {
  const m00 = columnX[0]
  const m10 = columnX[1]
  const m20 = columnX[2]
  const m01 = columnY[0]
  const m11 = columnY[1]
  const m21 = columnY[2]
  const m02 = columnZ[0]
  const m12 = columnZ[1]
  const m22 = columnZ[2]
  const trace = m00 + m11 + m22
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2
    return { w: 0.25 * s, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s }
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    return { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s }
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    return { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s }
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2
  return { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s }
}

/** The camera-to-world rotation of a camera at `position` looking at `target`, with y up (OpenGL axes: it looks down -z). */
export function lookRotation(position: Vec3, target: Vec3): Quat {
  const forward = normalize(sub(target, position))
  const right = normalize(cross(forward, [0, 1, 0]))
  const up = cross(sub([0, 0, 0], forward), right)
  return quatOfColumns(right, up, sub([0, 0, 0], forward))
}

/** The pose of keyframe `index` of `count`: the camera on a circle of `radiusM` round `centre`, looking at its middle. */
export function orbitPose(input: { centre: Vec3; index: number; count: number; radiusM: number; eyeHeightM: number; targetHeightM: number }): Pose {
  const angle = (2 * Math.PI * input.index) / input.count
  const position: Vec3 = [input.centre[0] + input.radiusM * Math.cos(angle), input.eyeHeightM, input.centre[2] + input.radiusM * Math.sin(angle)]
  const target: Vec3 = [input.centre[0], input.targetHeightM, input.centre[2]]
  return { position: { x: position[0], y: position[1], z: position[2] }, rotation: lookRotation(position, target) }
}

export interface KeyframeInput {
  index: number
  capturedAtMs: number
  pose: Pose
  width: number
  height: number
  fovYDeg: number
}

/** The `meta` part of a keyframe upload, as the contract's keyframe-meta.json lists it (no depth, no AR run). */
export function keyframeMeta(input: KeyframeInput): Record<string, Json> {
  const focal = input.height / 2 / Math.tan((input.fovYDeg * Math.PI) / 360)
  return {
    index: input.index,
    timestamp: input.capturedAtMs,
    capturedAt: input.capturedAtMs,
    epoch: 0,
    pose: {
      position: { x: input.pose.position.x, y: input.pose.position.y, z: input.pose.position.z },
      rotation: { x: input.pose.rotation.x, y: input.pose.rotation.y, z: input.pose.rotation.z, w: input.pose.rotation.w },
    },
    intrinsics: {
      fovYDeg: input.fovYDeg,
      aspect: input.width / input.height,
      width: input.width,
      height: input.height,
      sourceWidth: input.width,
      sourceHeight: input.height,
      fx: focal,
      fy: focal,
      cx: input.width / 2,
      cy: input.height / 2,
      source: 'synthetic',
      perFrame: false,
    },
  }
}

/** A JPEG of one flat colour, the colour chosen by the keyframe's index: a placeholder, not a picture of any room. */
export async function placeholderJpeg(index: number, width: number, height: number): Promise<Uint8Array> {
  const red = 60 + ((index * 37) % 160)
  const green = 90 + ((index * 71) % 120)
  const colour = ((red << 24) | (green << 16) | (140 << 8) | 0xff) >>> 0
  const image = new Jimp({ width, height, color: colour })
  return new Uint8Array(await image.getBuffer('image/jpeg', { quality: 80 }))
}
