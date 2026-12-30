/**
 * The body of POST /upload-scan, read as it arrives (server/multipart_stream.ts) instead of whole by
 * `Response.formData()`, which parsed the whole body in one go on the server's one thread: about 0.6 s for a 240 MB
 * body on a workstation, during which the server answered nothing. The scan file is written to the scans folder's tmp/
 * as it arrives, as the video and photo ingests write theirs, and read back once the body has ended. The text fields
 * the route reads are kept as text, and the crops in memory, each up to MAX_CROP_BYTES.
 *
 * The route reads it as it read FormData, and answers as it did:
 *
 *  - `get` gives the first part sent under a name, as FormData.get does: its text, a file, or null. A field sent as a
 *    file is still told apart from one not sent (the RoomPlan room's `not-text`).
 *  - A body over `maxBytes` is null, which the route answers 413, by its declared length before a byte is read and
 *    otherwise as it arrives.
 *  - A body it cannot read throws, as formData() did, which app.onError answers 500. The offline queue sends a scan
 *    again after a 500 and drops it after most 4xx (public/sw.js), so a body cut short must not become a 400 here.
 *  - No new limit: no part count, no field size but `maxBytes`, no idle time and no rate floor, none of which the route
 *    had. A body that is not multipart (a urlencoded form, say) carries no file, and readFormDataCapped reads it as before.
 *
 * tests/unit/server/scan_upload_form.test.ts covers it.
 */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { MultipartRefusal, multipartBoundary, streamFormToDisk } from './multipart_stream.ts'
import { CROP_FIELD_PREFIX, MAX_CROP_BYTES, cropsOfForm, cropsOfParts } from './scan_crops.ts'
import { readFormDataCapped } from './wp-a-body.ts'

/** A file part as the route reads it: the name it was sent with, and its bytes. */
export interface UploadedFile {
  name: string
  arrayBuffer(): Promise<ArrayBuffer>
}

/** What the route reads from an upload's body. */
export interface ScanUploadForm {
  /** The first part sent under `name`, as FormData.get gives it: its text, a file, or null when none was sent. */
  get(name: string): string | UploadedFile | null
  /** The crops sent with the scan (server/scan_crops.ts cropsOfForm). */
  crops(): Promise<{ crops: Map<string, Uint8Array>; refused: string[] }>
}

export interface ScanUploadFormOptions {
  /** Most bytes the whole body may carry. */
  maxBytes: number
  /** Where the scan file is written while the body arrives: the scans folder's tmp/, which the server empties at start. */
  tmpDir: string
  /** The field the scan file is sent under. */
  fileField: string
  /** The text fields the route reads. */
  textFields: readonly string[]
  /**
   * The names in `tmpDir` of the uploads being taken now, which delete-all leaves (server/scan_deletion.ts). This
   * upload's own name is in it while its file is there.
   */
  inFlight?: Set<string>
}

/** A part sent as a file under a name the route reads as text. Its bytes are not kept. */
const SENT_AS_FILE: UploadedFile = {
  name: '',
  arrayBuffer: () => Promise.reject(new Error('This part was sent as a file, and its bytes were not kept.')),
}

/** How much of the scan file one read takes. */
const READ_PIECE = 16 * 1024 * 1024

/**
 * The whole file at `path`, read a piece at a time into one array. fs.readFile refuses a file over 2 GiB
 * (ERR_FS_FILE_TOO_LARGE), which an UPLOAD_MAX_SCAN_BYTES raised past it lets through, where formData() took it.
 */
async function readWhole(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await fs.open(path, 'r')
  try {
    const size = (await handle.stat()).size
    const bytes = new Uint8Array(size)
    for (let at = 0; at < size;) {
      const { bytesRead } = await handle.read(bytes, at, Math.min(size - at, READ_PIECE), at)
      if (bytesRead === 0) throw new Error(`the scan file ended at ${at} of ${size} bytes`)
      at += bytesRead
    }
    return bytes
  } finally {
    await handle.close()
  }
}

/**
 * The upload's body, read under `options`: null when it is over `maxBytes`. Throws for a body it cannot read. The scan
 * file is in memory by the time this resolves, and nothing it wrote is left in `tmpDir`.
 */
export async function readScanUploadForm(req: Request, options: ScanUploadFormOptions): Promise<ScanUploadForm | null> {
  if (multipartBoundary(req.headers.get('content-type')) === null) {
    const form = await readFormDataCapped(req, options.maxBytes)
    return form && { get: (name) => form.get(name), crops: () => cropsOfForm(form) }
  }
  await fs.mkdir(options.tmpDir, { recursive: true })
  const name = `upload-scan-${Date.now()}-${randomUUID().slice(0, 8)}`
  const path = `${options.tmpDir}/${name}.glb`
  options.inFlight?.add(name)
  try {
    let named = false
    const form = await streamFormToDisk(req, {
      maxBytes: options.maxBytes,
      maxParts: Number.POSITIVE_INFINITY,
      fields: [options.fileField, ...options.textFields],
      maxFieldBytes: options.maxBytes,
      idleMs: Number.POSITIVE_INFINITY,
      minBytesPerSecond: 0,
      // Only the first file sent under the file field is kept, as FormData.get gives only that one.
      fileTarget: (part) => {
        if (part.field !== options.fileField || named) return null
        named = true
        return path
      },
      memoryTarget: (part) => (part.field.startsWith(CROP_FIELD_PREFIX) ? MAX_CROP_BYTES : null),
    }).catch((error: unknown) => {
      if (error instanceof MultipartRefusal && error.reason === 'too-large') return null
      throw error
    })
    if (!form) return null
    const written = form.firstPart(options.fileField) === 'file' ? form.file(options.fileField) : null
    // Read now, so the file can go before this returns. The route held it in memory before too.
    const bytes = written ? await readWhole(path) : null
    const file: UploadedFile | null = written && bytes ? { name: written.filename, arrayBuffer: async () => bytes.buffer } : null
    return {
      get: (name) => {
        const first = form.firstPart(name)
        if (first === 'text') return form.get(name)
        if (first !== 'file') return null
        return name === options.fileField ? file : SENT_AS_FILE
      },
      crops: () => cropsOfParts(form.inMemory.map((part) => [part.field, {
        size: part.size,
        arrayBuffer: async () => (part.bytes ?? new Uint8Array(0)).buffer as ArrayBuffer,
      }])),
    }
  } finally {
    // A file that cannot be removed now must not turn a body read whole into a 500 or keep its name in `inFlight`:
    // once the name is out, delete-all and the next start remove the file.
    await fs.rm(path, { force: true }).catch((error: unknown) => {
      console.warn('[upload-scan] could not remove the upload\'s file in tmp:', error)
    })
    options.inFlight?.delete(name)
  }
}
