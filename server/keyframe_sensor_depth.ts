/**
 * A depth map a device measured in its own depth camera and sent with a keyframe (`POST /sessions/:id/keyframes`, field
 * `depth`, described by `meta.depth`): its file name, and the check its bytes and that record must pass before either is
 * kept. The phone's depth grid, which `depthMeta` describes, is the other format (server/keyframe_depth.ts).
 *
 * The depth camera is not the keyframe's camera: on a Quest the environment depth comes from the depth sensor's frustum,
 * at its own pose, size and time. So the record carries that camera, and nothing here lines the depth up with the photo;
 * `depth-reconstruct` does that later (docs/factory/11-panoramic-canvas/0002-implement-depth-reconstruct.md). The format
 * is the one that ticket chose for depth: a 16-bit greyscale PNG in millimetres, 0 meaning no data.
 * docs/pipelines/keyframe-depth.md is the contract.
 *
 * A depth map that fails the check is dropped and the keyframe is kept: the frame is the scan's data, and the depth
 * only adds to it. The route says why in its reply, and the frame's keyframes.jsonl line records it
 * (server/wp-a-keyframes.ts).
 *
 * Pure: no I/O, so tests/unit/server/keyframe_sensor_depth.test.ts runs it directly.
 */
import type { KeyframeDepth, Quat, Vec3 } from '../src/world/types.ts'

/** The name the server gives a keyframe's measured depth map in its session: `kf-NNNNN.sensor-depth.png`. */
export const SENSOR_DEPTH_FILE_RE = /^kf-\d{5}\.sensor-depth\.png$/

/**
 * The longest side a measured depth map may have, pixels. Depth sensors are far smaller than this (a Quest 3's
 * environment depth is 320 by 320); the cap only keeps a mistaken full-size image out.
 */
export const SENSOR_DEPTH_MAX_SIDE = 2048

/** The depth map's file name for the keyframe `keyframeName` (`kf-NNNNN.jpg`). */
export function sensorDepthFileName(keyframeName: string): string {
  return keyframeName.replace(/\.jpg$/, '.sensor-depth.png')
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** What a PNG's IHDR chunk says. */
export interface PngHeader {
  width: number
  height: number
  bitDepth: number
  colorType: number
  interlace: number
}

/** The PNG header of `bytes`, or null when they do not start with a PNG signature and an IHDR chunk. */
export function readPngHeader(bytes: Uint8Array): PngHeader | null {
  if (bytes.length < 33) return null
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (bytes[i] !== PNG_SIGNATURE[i]) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The first chunk must be IHDR, 13 bytes long.
  if (view.getUint32(8) !== 13) return null
  if (String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!) !== 'IHDR') return null
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: bytes[24]!,
    colorType: bytes[25]!,
    interlace: bytes[28]!,
  }
}

export type SensorDepthCheck =
  | { ok: true; record: Omit<KeyframeDepth, 'file' | 'bytes'> }
  | { ok: false; problem: string }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function readVec3(value: unknown): Vec3 | null {
  if (!isObject(value) || !isFiniteNumber(value['x']) || !isFiniteNumber(value['y']) || !isFiniteNumber(value['z'])) return null
  return { x: value['x'], y: value['y'], z: value['z'] }
}

function readQuat(value: unknown): Quat | null {
  if (!isObject(value)) return null
  const { x, y, z, w } = value
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z) || !isFiniteNumber(w)) return null
  // A rotation is a unit quaternion. A client's float rounding is allowed; a zero or a scaled one is not a rotation.
  const norm = Math.hypot(x, y, z, w)
  if (norm < 0.99 || norm > 1.01) return null
  return { x, y, z, w }
}

/**
 * Checks a depth map's bytes against the record that came with it, and returns the record the server keeps: only the
 * fields the contract names, each checked. `descriptor` is the client's `meta.depth`.
 */
export function checkSensorDepth(descriptor: unknown, png: Uint8Array): SensorDepthCheck {
  const header = readPngHeader(png)
  if (!header) return { ok: false, problem: 'depth is not a PNG' }
  if (header.bitDepth !== 16 || header.colorType !== 0) {
    return { ok: false, problem: `depth must be a 16-bit greyscale PNG; this one has bit depth ${header.bitDepth} and colour type ${header.colorType}` }
  }
  if (header.interlace !== 0) return { ok: false, problem: 'depth must not be interlaced' }
  if (header.width < 1 || header.height < 1 || header.width > SENSOR_DEPTH_MAX_SIDE || header.height > SENSOR_DEPTH_MAX_SIDE) {
    return { ok: false, problem: `depth is ${header.width} by ${header.height}; each side must be 1 to ${SENSOR_DEPTH_MAX_SIDE} pixels` }
  }
  if (!isObject(descriptor)) return { ok: false, problem: 'meta.depth is missing: it says which camera measured the depth' }
  const { width, height } = descriptor
  if (width !== header.width || height !== header.height) {
    // The reason goes on the frame's keyframes.jsonl line, where `meta.depth` does not count against the meta cap
    // (KEYFRAME_META_MAX_BYTES), so only numbers from it are named back, never a string of any length.
    return {
      ok: false,
      problem: typeof width === 'number' && typeof height === 'number'
        ? `meta.depth says ${width} by ${height}; the PNG is ${header.width} by ${header.height}`
        : `meta.depth.width and meta.depth.height must be numbers; the PNG is ${header.width} by ${header.height}`,
    }
  }
  if (descriptor['units'] !== 'mm') return { ok: false, problem: "meta.depth.units must be 'mm'" }
  if (descriptor['kind'] !== 'z') return { ok: false, problem: "meta.depth.kind must be 'z', the distance along the camera's viewing axis" }
  const pose = descriptor['pose']
  const position = isObject(pose) ? readVec3(pose['position']) : null
  const rotation = isObject(pose) ? readQuat(pose['rotation']) : null
  if (!position || !rotation) {
    return { ok: false, problem: 'meta.depth.pose needs a finite position and a unit quaternion rotation, in the scan frame' }
  }
  const intrinsics = descriptor['intrinsics']
  if (!isObject(intrinsics)) return { ok: false, problem: 'meta.depth.intrinsics is missing' }
  const { fx, fy, cx, cy } = intrinsics
  if (!isFiniteNumber(fx) || !isFiniteNumber(fy) || fx <= 0 || fy <= 0 || !isFiniteNumber(cx) || !isFiniteNumber(cy)) {
    return { ok: false, problem: 'meta.depth.intrinsics needs fx and fy above 0, and finite cx and cy, in depth-image pixels' }
  }
  const source = descriptor['source']
  if (typeof source !== 'string' || source.trim() === '' || source.length > 64) {
    return { ok: false, problem: 'meta.depth.source must name what measured the depth, in at most 64 characters' }
  }
  const record: Omit<KeyframeDepth, 'file' | 'bytes'> = {
    width: header.width,
    height: header.height,
    units: 'mm',
    kind: 'z',
    pose: { position, rotation },
    intrinsics: { fx, fy, cx, cy },
    source: source.trim(),
  }
  // The optional fields are kept when they are numbers that mean something, and left out otherwise, never guessed.
  const timestampNs = descriptor['timestampNs']
  if (isFiniteNumber(timestampNs) && timestampNs >= 0) record.timestampNs = timestampNs
  const nearM = descriptor['nearM']
  if (isFiniteNumber(nearM) && nearM > 0) record.nearM = nearM
  const farM = descriptor['farM']
  if (isFiniteNumber(farM) && farM > 0 && (record.nearM === undefined || farM > record.nearM)) record.farM = farM
  return { ok: true, record }
}
