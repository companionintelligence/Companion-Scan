/**
 * Turns the depth map a provider returned with a frame into the depth part of a keyframe upload
 * (src/shared/keyframe-depth.ts has the format): whole millimetres as little-endian uint16, deflated where the runtime
 * has `CompressionStream`, sent as it is where it does not.
 */
import type { RawDepth } from '../ar/provider.ts'
import {
  KEYFRAME_DEPTH_INVALID,
  KEYFRAME_DEPTH_SAMPLE,
  KEYFRAME_DEPTH_SCHEMA,
  KEYFRAME_DEPTH_UNIT,
  depthDimensionsOk,
  type KeyframeDepthEncoding,
  type KeyframeDepthMeta,
} from '../shared/keyframe-depth.ts'
import type { CameraIntrinsics } from '../shared/camera-intrinsics.ts'

/** The largest depth a uint16 of millimetres holds. */
const MAX_MILLIMETRES = 0xffff

export interface EncodedKeyframeDepth {
  blob: Blob
  meta: KeyframeDepthMeta
}

/**
 * Metres as little-endian uint16 millimetres. A sample that is not a positive finite distance, that rounds to 0 mm, or
 * that is past 65.535 m is written as invalid: it is never clamped to a distance that was not measured.
 */
export function depthToMillimetreBytes(meters: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(meters.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < meters.length; i++) {
    const millimetres = Math.round(meters[i]! * 1000)
    const valid = Number.isFinite(millimetres) && millimetres > 0 && millimetres <= MAX_MILLIMETRES
    view.setUint16(i * 2, valid ? millimetres : KEYFRAME_DEPTH_INVALID, true)
  }
  return bytes
}

/**
 * Deflates `raw`, or hands it back as `raw` when there is no compressor (null), when compressing throws, or when the
 * result is no smaller. Either way the bytes are lossless.
 */
export async function deflateDepth(
  raw: Uint8Array<ArrayBuffer>,
  Compressor: typeof CompressionStream | null = typeof CompressionStream === 'function' ? CompressionStream : null,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; encoding: KeyframeDepthEncoding }> {
  if (Compressor) {
    try {
      const stream = new Blob([raw]).stream().pipeThrough(new Compressor('deflate'))
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
      if (bytes.byteLength < raw.byteLength) return { bytes, encoding: 'deflate' }
    } catch (error) {
      console.warn('[keyframes] depth could not be compressed, so it is sent uncompressed:', error)
    }
  }
  return { bytes: raw, encoding: 'raw' }
}

/** The pinhole of `from`'s image, for the same image resized to `width` x `height`. */
function resizeIntrinsics(from: CameraIntrinsics, width: number, height: number): CameraIntrinsics {
  const x = width / from.width
  const y = height / from.height
  return { fx: from.fx * x, fy: from.fy * y, cx: from.cx * x, cy: from.cy * y, width, height }
}

/**
 * The depth part for one keyframe whose JPEG is `image` in size. Throws when the map is not one the format carries, so
 * that the caller can send the colour frame without it.
 */
export async function encodeKeyframeDepth(
  depth: RawDepth,
  image: { width: number; height: number },
  Compressor?: typeof CompressionStream | null,
): Promise<EncodedKeyframeDepth> {
  const { width, height, meters } = depth
  if (!depthDimensionsOk(width, height) || meters.length !== width * height) {
    throw new Error(`a ${width} x ${height} depth map with ${meters.length} samples cannot be sent`)
  }
  const { bytes, encoding } = await deflateDepth(depthToMillimetreBytes(meters), Compressor)
  return {
    blob: new Blob([bytes], { type: 'application/octet-stream' }),
    meta: {
      schema: KEYFRAME_DEPTH_SCHEMA,
      width,
      height,
      unit: KEYFRAME_DEPTH_UNIT,
      type: KEYFRAME_DEPTH_SAMPLE,
      encoding,
      invalid: KEYFRAME_DEPTH_INVALID,
      intrinsics: resizeIntrinsics(depth.intrinsics, image.width, image.height),
      registration: depth.registration,
      ...(depth.source ? { source: depth.source } : {}),
    },
  }
}
