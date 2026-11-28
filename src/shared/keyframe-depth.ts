/**
 * The depth part of a streamed keyframe: what the phone sends beside the JPEG and what the Scan server accepts and
 * records. The client writes it (src/capture/keyframe-depth.ts) and the server checks it (server/keyframe_depth.ts), so
 * the format is declared once, here. Runtime-agnostic: no DOM and no Node.
 *
 * ## Format, schema 1
 *
 * The samples are unsigned 16-bit integers, little-endian, row-major, `width * height` of them, in the portrait
 * orientation of the keyframe's JPEG (both native plugins turn the depth map the same way they turn the image). A sample
 * is a depth in whole millimetres; 0 means there is no depth there. The millimetre rounding is the only loss: `deflate`
 * (the zlib format of RFC 1950, what `CompressionStream('deflate')` writes) and `raw` are both lossless.
 *
 * Upload: two extra multipart fields on `POST /sessions/:id/keyframes`, `depth` (the bytes) and `depthMeta` (JSON,
 * `KeyframeDepthMeta`). They are separate from `meta`, so a server that does not know them ignores both and records
 * nothing about depth.
 */

export const KEYFRAME_DEPTH_SCHEMA = 1
export const KEYFRAME_DEPTH_UNIT = 'millimetre'
export const KEYFRAME_DEPTH_SAMPLE = 'uint16le'
/** The sample value that means "no depth at this pixel". */
export const KEYFRAME_DEPTH_INVALID = 0

export const KEYFRAME_DEPTH_ENCODINGS = ['deflate', 'raw'] as const
export type KeyframeDepthEncoding = (typeof KEYFRAME_DEPTH_ENCODINGS)[number]

/** The longest side of a depth map, in samples. */
export const KEYFRAME_DEPTH_MAX_SIDE = 4096
/**
 * The most samples a depth map may hold: 2 MiB once decompressed, which bounds what the server will inflate for one
 * upload. Adopted, not measured (ADR 0005 rule 5): well above the platform depth maps these plugins return.
 */
export const KEYFRAME_DEPTH_MAX_PIXELS = 1_048_576

/**
 * A pinhole camera in continuous pixel coordinates of a `width` x `height` image, origin at its top-left corner, u to the
 * right and v down: a point (X, Y, Z) of the display-oriented camera (it looks down -Z, +Y up) at distance d = -Z lands
 * on u = fx * X / d + cx, v = fy * -Y / d + cy.
 */
export interface PinholeIntrinsics {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}

/**
 * What is established about how the depth map lies on the colour image.
 *
 * `color-frame`: the depth grid covers the same field of view as the JPEG, so a depth sample (i, j) is the image point
 * ((i + 0.5) / width, (j + 0.5) / height). Claimed only for ARKit, whose scene depth is documented as registered to the
 * captured image and which the plugin turns the same way, and only when the two shapes agree. Not checked on a device.
 *
 * `unverified`: neither that, nor that the intrinsics describe the JPEG, is established. ARCore's depth image is
 * registered to its GPU texture and the plugin does not map it to the CPU image the JPEG is made from, so every ARCore
 * map reads this.
 */
export const KEYFRAME_DEPTH_REGISTRATIONS = ['color-frame', 'unverified'] as const
export type DepthRegistration = (typeof KEYFRAME_DEPTH_REGISTRATIONS)[number]

/** The AR runtime that measured the depth. */
export const KEYFRAME_DEPTH_SOURCES = ['arkit', 'arcore'] as const
export type DepthSource = (typeof KEYFRAME_DEPTH_SOURCES)[number]

/** The `depthMeta` multipart field. */
export interface KeyframeDepthMeta {
  schema: typeof KEYFRAME_DEPTH_SCHEMA
  /** The depth grid. */
  width: number
  height: number
  unit: typeof KEYFRAME_DEPTH_UNIT
  type: typeof KEYFRAME_DEPTH_SAMPLE
  encoding: KeyframeDepthEncoding
  invalid: typeof KEYFRAME_DEPTH_INVALID
  /**
   * The colour camera's pinhole, from the projection of the same frame, in the pixels of the uploaded JPEG (`width` and
   * `height` inside it say which grid). Under `color-frame` registration the depth grid's own intrinsics are these scaled
   * by the ratio of the two grids.
   */
  intrinsics: PinholeIntrinsics
  registration: DepthRegistration
  source?: DepthSource
}

/** Whether `width` x `height` is a depth grid this format carries. */
export function depthDimensionsOk(width: unknown, height: unknown): boolean {
  const side = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= KEYFRAME_DEPTH_MAX_SIDE
  return side(width) && side(height) && width * height <= KEYFRAME_DEPTH_MAX_PIXELS
}
