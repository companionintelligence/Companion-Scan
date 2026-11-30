/**
 * The server's check of a keyframe's depth part (src/shared/keyframe-depth.ts has the format).
 *
 * The part is untrusted. Its grid is bounded before anything is read, the stored bytes can be no larger than the grid
 * plus the compressor's framing, and inflating stops at the grid's size, so a small upload cannot become a large one in
 * memory. Nothing the client wrote is copied into the record unchecked, and the file's name is the server's.
 *
 * A part that fails is dropped and the colour keyframe is kept (server/wp-a-keyframes.ts records the reason).
 *
 * This is the phone's format, which `depthMeta` describes. A depth map measured by a device's own depth camera is a PNG
 * described by `meta.depth` (server/keyframe_sensor_depth.ts).
 */
import { inflate } from 'node:zlib'
import {
  KEYFRAME_DEPTH_ENCODINGS,
  KEYFRAME_DEPTH_INVALID,
  KEYFRAME_DEPTH_REGISTRATIONS,
  KEYFRAME_DEPTH_SAMPLE,
  KEYFRAME_DEPTH_SCHEMA,
  KEYFRAME_DEPTH_SOURCES,
  KEYFRAME_DEPTH_UNIT,
  depthDimensionsOk,
  type KeyframeDepthEncoding,
  type KeyframeDepthMeta,
} from '../src/shared/keyframe-depth.ts'
import type { CameraIntrinsics } from '../src/shared/camera-intrinsics.ts'

/** The name of a depth file: the keyframe's, with `.depth` for `.jpg`. It is not a keyframe file and no route serves it. */
export const KEYFRAME_DEPTH_FILE_RE = /^kf-\d{5}\.depth$/

export function depthFileName(keyframeName: string): string {
  return keyframeName.replace(/\.jpg$/, '.depth')
}

/** The longest `depthMeta` read, in characters. The real one is a few hundred. */
const MAX_DEPTH_META_CHARS = 4096
/** What a zlib stream may be larger than its input by: the client sends `raw` rather than a deflate that grew. */
const DEFLATE_SLACK_BYTES = 1024
/** The largest image side the intrinsics may name. */
const MAX_IMAGE_SIDE = 65_535

/** Why a depth part was not kept: the `depthDropped` of the keyframes.jsonl line. */
export type DepthDropReason =
  | 'missing-part'
  | 'missing-metadata'
  | 'bad-metadata'
  | 'unsupported-schema'
  | 'unsupported-format'
  | 'bad-dimensions'
  | 'bad-intrinsics'
  | 'size-mismatch'
  | 'bad-compression'
  | 'over-session-budget'
  | 'write-failed'

export type CheckedDepth =
  | { ok: true; meta: KeyframeDepthMeta; bytes: Uint8Array }
  | { ok: false; reason: DepthDropReason }

/** The two multipart fields as `FormData.get` answers them. */
export interface DepthUpload {
  part: unknown
  meta: unknown
}

/**
 * The samples' bytes from a stored depth part: `expectedBytes` of them, or an error. Inflating stops at that size.
 */
export function inflateDepth(bytes: Uint8Array, encoding: KeyframeDepthEncoding, expectedBytes: number): Promise<Uint8Array> {
  const mismatch = () => new RangeError('the depth part is not the size of its grid')
  if (encoding === 'raw') {
    return bytes.byteLength === expectedBytes ? Promise.resolve(bytes) : Promise.reject(mismatch())
  }
  return new Promise((resolve, reject) => {
    inflate(bytes, { maxOutputLength: expectedBytes }, (error, out) => {
      if (error) reject((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? mismatch() : error)
      else if (out.byteLength !== expectedBytes) reject(mismatch())
      else resolve(out)
    })
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readIntrinsics(value: unknown): CameraIntrinsics | null {
  if (!isRecord(value)) return null
  const { fx, fy, cx, cy, width, height } = value
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const side = (v: unknown): v is number => finite(v) && Number.isInteger(v) && v > 0 && v <= MAX_IMAGE_SIDE
  if (!finite(fx) || !finite(fy) || !finite(cx) || !finite(cy) || !(fx > 0) || !(fy > 0)) return null
  if (!side(width) || !side(height)) return null
  return { fx, fy, cx, cy, width, height }
}

/** `depthMeta`, with only the fields the format has, or the reason it is refused. */
function readDepthMeta(raw: unknown): KeyframeDepthMeta | DepthDropReason {
  if (typeof raw !== 'string' || raw.length > MAX_DEPTH_META_CHARS) return 'bad-metadata'
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return 'bad-metadata'
  }
  if (!isRecord(value)) return 'bad-metadata'
  if (value['schema'] !== KEYFRAME_DEPTH_SCHEMA) return 'unsupported-schema'
  const encoding = KEYFRAME_DEPTH_ENCODINGS.find((known) => known === value['encoding'])
  if (
    value['unit'] !== KEYFRAME_DEPTH_UNIT || value['type'] !== KEYFRAME_DEPTH_SAMPLE ||
    value['invalid'] !== KEYFRAME_DEPTH_INVALID || !encoding
  ) return 'unsupported-format'
  const { width, height } = value
  if (!depthDimensionsOk(width, height)) return 'bad-dimensions'
  const intrinsics = readIntrinsics(value['intrinsics'])
  if (!intrinsics) return 'bad-intrinsics'
  const registration = KEYFRAME_DEPTH_REGISTRATIONS.find((known) => known === value['registration'])
  if (!registration) return 'bad-metadata'
  const source = KEYFRAME_DEPTH_SOURCES.find((known) => known === value['source'])
  return {
    schema: KEYFRAME_DEPTH_SCHEMA,
    width: width as number,
    height: height as number,
    unit: KEYFRAME_DEPTH_UNIT,
    type: KEYFRAME_DEPTH_SAMPLE,
    encoding,
    invalid: KEYFRAME_DEPTH_INVALID,
    intrinsics,
    registration,
    ...(source ? { source } : {}),
  }
}

/**
 * The depth of one upload: null when it carries none (neither field), the checked part, or the reason it is dropped.
 * Never throws.
 */
export async function checkKeyframeDepth(upload: DepthUpload | undefined): Promise<CheckedDepth | null> {
  const part = upload?.part ?? null
  const rawMeta = upload?.meta ?? null
  if (part === null && rawMeta === null) return null
  if (part === null) return { ok: false, reason: 'missing-part' }
  if (rawMeta === null) return { ok: false, reason: 'missing-metadata' }
  const meta = readDepthMeta(rawMeta)
  if (typeof meta === 'string') return { ok: false, reason: meta }
  const expected = meta.width * meta.height * 2
  // A text field where a file belongs has no bytes to read.
  if (!(part instanceof Blob)) return { ok: false, reason: 'missing-part' }
  if (part.size === 0 || part.size > expected + DEFLATE_SLACK_BYTES) return { ok: false, reason: 'size-mismatch' }
  try {
    const bytes = new Uint8Array(await part.arrayBuffer())
    await inflateDepth(bytes, meta.encoding, expected)
    return { ok: true, meta, bytes }
  } catch (error) {
    return { ok: false, reason: error instanceof RangeError ? 'size-mismatch' : 'bad-compression' }
  }
}
