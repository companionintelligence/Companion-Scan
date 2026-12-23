/**
 * A detection's photo crop as a file beside its scan, not a data URL inside the GLB (wave 25, ticket 0008).
 *
 * The scanner used to write each crop into its GLB node's extras as `thumbnailDataUrl`, so a scan's GLB carried every
 * picture twice over in base64: one autosave measured 901 KB, 87 KB without them. Now the crop travels as its own part
 * of the same `/upload-scan` multipart body (`crop:<objectId>`, a JPEG), which the service worker's offline queue keeps
 * whole, and the node's extras carry `thumbnailUrl`, a path relative to the GLB's own URL as glTF resolves a URI:
 *
 *   scans/<stem>.glb                  the scan
 *   scans/<stem>.crops/<objectId>.jpg  its crops, served as GET /scans/<stem>.crops/<objectId>.jpg
 *
 * The scanner cannot know `<stem>` (the server names the file: a timestamp, the sender's name, and on a clash a
 * suffix), so it writes the reference under the name it sent, and `glbWithCropsAt` rewrites each one to the stored
 * name when the file is claimed. The names themselves are in src/shared/scan-crops.ts, which the scanner and the
 * editor read too. A reference to a crop that did not arrive (refused, or never sent) is taken out, so
 * every `thumbnailUrl` in a stored GLB names a file that is there. A GLB that carries `thumbnailDataUrl` (every scan
 * before this, and a reader of one) is left as it is, and so is one whose JSON chunk is too long to read
 * (MAX_CHECKED_METADATA_CHARS): its references stay as the sender wrote them.
 */

import { CROP_FIELD_PREFIX, CROP_ID, cropReferenceId, cropsDirOf } from '../src/shared/scan-crops.ts'
import { MAX_CHECKED_METADATA_CHARS } from './world/patch_validate.ts'

export { CROP_FIELD_PREFIX, CROPS_DIR_SUFFIX, cropsDirOf, isCropFileName } from '../src/shared/scan-crops.ts'

/** At most this many crops per scan, and this many bytes each: a crop is a small JPEG of one object's box. */
export const MAX_CROPS = 512
export const MAX_CROP_BYTES = 512 * 1024

const isJpeg = (bytes: Uint8Array) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

/** A part of an upload as the crops are read from it: its text, or a file's size and a way to read its bytes. */
export type CropPart = string | { size: number; arrayBuffer(): Promise<ArrayBuffer> }

/**
 * The crops of an upload's form, by objectId, and why any part was left out. A part is kept when its name is a safe
 * objectId, it is a file of at most MAX_CROP_BYTES and it is a JPEG; at most MAX_CROPS are kept. A refused crop never
 * refuses the scan: the GLB is the upload, its pictures are extra.
 */
export async function cropsOfForm(form: FormData): Promise<{ crops: Map<string, Uint8Array>; refused: string[] }> {
  return cropsOfParts(form.entries())
}

/**
 * cropsOfForm, of an upload's parts in the order they were sent, as `[field name, part]`. A file's bytes are read only
 * when nothing else refuses it. /upload-scan reads its body as it arrives (server/scan_upload_form.ts) and passes the
 * file parts it kept in memory.
 */
export async function cropsOfParts(parts: Iterable<[string, CropPart]>): Promise<{ crops: Map<string, Uint8Array>; refused: string[] }> {
  const crops = new Map<string, Uint8Array>()
  const refused: string[] = []
  for (const [field, value] of parts) {
    if (!field.startsWith(CROP_FIELD_PREFIX)) continue
    const objectId = field.slice(CROP_FIELD_PREFIX.length)
    const problem = !CROP_ID.test(objectId) ? 'not an objectId'
      : typeof value === 'string' ? 'not a file'
      : value.size > MAX_CROP_BYTES ? `over ${MAX_CROP_BYTES} bytes`
      : crops.size >= MAX_CROPS ? `more than ${MAX_CROPS} crops`
      : crops.has(objectId) ? 'sent twice'
      : null
    if (problem) {
      refused.push(`${field.slice(0, 120)}: ${problem}`)
      continue
    }
    const bytes = new Uint8Array(await (value as Exclude<CropPart, string>).arrayBuffer())
    if (!isJpeg(bytes)) {
      refused.push(`${field}: not a JPEG`)
      continue
    }
    crops.set(objectId, bytes)
  }
  return { crops, refused }
}

const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a

/**
 * `bytes` (a GLB) with every node's `extras.thumbnailUrl` pointing into the crops folder of the scan stored as
 * `scanFilename`: a reference to a crop in `stored` is rewritten to `<stem>.crops/<objectId>.jpg`, and one to a crop
 * that is not there is taken out. Every other byte of the file is kept: the binary chunk is copied as it is. A file
 * that is not a GLB, or has no such reference, comes back unchanged (the same array). So does one whose JSON chunk is
 * longer than MAX_CHECKED_METADATA_CHARS bytes, which is not read: the parse is synchronous, the server has one thread,
 * and the upload cap allows a chunk of nearly 300 MB. The scanner's chunk is far smaller, with its pictures sent apart.
 */
export function glbWithCropsAt(bytes: Uint8Array, scanFilename: string, stored: ReadonlySet<string>): Uint8Array {
  if (bytes.length < 20) return bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2) return bytes
  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== CHUNK_JSON || 20 + jsonLength > bytes.length) return bytes
  // Bytes, which are never fewer than the characters they decode to.
  if (jsonLength > MAX_CHECKED_METADATA_CHARS) return bytes
  let gltf: { nodes?: Array<{ extras?: Record<string, unknown> }> }
  try {
    gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  } catch {
    return bytes
  }
  const dir = cropsDirOf(scanFilename)
  let changed = false
  for (const node of gltf.nodes ?? []) {
    const extras = node?.extras
    const reference = extras?.['thumbnailUrl']
    if (!extras || typeof reference !== 'string') continue
    const objectId = cropReferenceId(reference)
    const at = objectId && stored.has(objectId) ? `${dir}/${objectId}.jpg` : null
    if (at === reference) continue
    if (at) extras['thumbnailUrl'] = at
    else delete extras['thumbnailUrl']
    changed = true
  }
  if (!changed) return bytes
  const text = new TextEncoder().encode(JSON.stringify(gltf))
  const padded = text.length + ((4 - (text.length % 4)) % 4)
  const rest = bytes.subarray(20 + jsonLength)
  const out = new Uint8Array(20 + padded + rest.length)
  const outView = new DataView(out.buffer)
  out.set(bytes.subarray(0, 12))
  outView.setUint32(8, out.length, true)
  outView.setUint32(12, padded, true)
  outView.setUint32(16, CHUNK_JSON, true)
  out.set(text, 20)
  out.fill(0x20, 20 + text.length, 20 + padded)
  out.set(rest, 20 + padded)
  return out
}
