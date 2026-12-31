/**
 * A multipart/form-data upload read as it arrives, each file part written to disk as its bytes come in (S-08 of the
 * 2026-12-02 iOS review).
 *
 * `Response.formData()` (readFormDataCapped in server/wp-a-body.ts) holds a whole body in memory until its last byte
 * has arrived, then parses it in one go on the server's one thread. For POST /ingest-video and /ingest-photos that was
 * up to 1.5 GB an upload. POST /upload-scan reads its body here too (server/scan_upload_form.ts). Here the next chunk
 * is read only once the last one is on disk, so a slow disk slows the sender down instead of filling memory. What one upload
 * holds in memory is set by its options, not by its size: a chunk or two of the body, the first value of each text
 * field asked for (each under `maxFieldBytes`), each file part `memoryTarget` keeps (each under the cap it gives), and a
 * record of a few hundred bytes for each file written and for each field name the file parts used, of which there are
 * at most `maxParts`. A repeat of a kept field is read and dropped,
 * as a field nobody asked for is, and a part's field name, file name and type are kept to their first 255 characters.
 *
 * The caller names the text fields it reads, and is told for each of them whether its first part was text or a file, as
 * FormData.get would give it. As each file part starts, the caller says where it goes: a path, or null to count the
 * part's bytes and keep none. A caller may keep a small file part in memory instead, up to a size it names
 * (`memoryTarget`), so many small parts cost no file each. A written part that passes `maxFileBytes` is cut off there and its file
 * removed, and the rest of its bytes are still counted, so the caller can say how large it was (`tally`). The body is
 * refused past `maxBytes` (by its declared length before a byte is read, otherwise as it arrives), past `maxParts`
 * parts, when nothing arrives for `idleMs`, when it arrives slower on average than `minBytesPerSecond` once
 * `rateGraceMs` have passed, and when it is not well-formed multipart. On a refusal, and on a write that fails, every
 * file written is removed before the promise settles. On success the files are the caller's to remove.
 *
 * The rate floor is what bounds how long one upload can hold an ingest slot (server/ingest_slots.ts): a sender that
 * keeps the connection alive with a byte now and then is refused once its average falls below the floor, and one that
 * keeps to the floor reaches `maxBytes` within `maxBytes / minBytesPerSecond` seconds.
 *
 * tests/unit/server/multipart_stream.test.ts covers it.
 */
import * as fs from 'node:fs/promises'
import { declaredLengthExceeds } from './wp-a-body.ts'

/** Why an upload was refused. Each route answers in its own words. */
export type MultipartRefusalReason =
  | 'not-multipart'
  | 'malformed'
  | 'too-large'
  | 'too-many-parts'
  | 'field-too-large'
  | 'idle'
  | 'too-slow'

/** Thrown for a body this reader refuses. A write that fails is thrown as it is. */
export class MultipartRefusal extends Error {
  readonly reason: MultipartRefusalReason

  constructor(reason: MultipartRefusalReason, message: string) {
    super(message)
    this.name = 'MultipartRefusal'
    this.reason = reason
  }
}

/**
 * The HTTP status a refusal is answered with: 413 past a cap, 408 for an upload that stopped arriving or arrived too
 * slowly (the status Node itself gives a request that times out), and 400 for a body that is not multipart form data
 * or is cut short.
 */
export function refusalStatus(reason: MultipartRefusalReason): 400 | 408 | 413 {
  if (reason === 'too-large' || reason === 'too-many-parts' || reason === 'field-too-large') return 413
  if (reason === 'idle' || reason === 'too-slow') return 408
  return 400
}

/** The words a route answers an upload it could not read in. */
export interface UploadFailureWords {
  /** The route, for the log line of a write that failed. */
  route: string
  /** The error for a body that is not multipart form data, or is cut short. */
  notForm: string
  /** The whole answer to a body past `maxBytes`. */
  overCap: Record<string, unknown>
  /** The error for a write that failed. */
  writeFailed: string
}

/**
 * The answer to an upload streamFormToDisk could not read: 413 past a cap, in the route's own words past `maxBytes`;
 * 408 with code `timeout` for one that stopped arriving or arrived too slowly; 400 with code `bad-request` for a body
 * that is not multipart form data or is cut short; and 500 for a write that failed, which `log` is given first.
 */
export function ingestUploadFailure(
  err: unknown,
  words: UploadFailureWords,
  log: (...data: unknown[]) => void = console.error,
): { status: 400 | 408 | 413 | 500; body: Record<string, unknown> } {
  if (!(err instanceof MultipartRefusal)) {
    log(`[${words.route}] could not buffer the upload:`, err)
    return { status: 500, body: { error: words.writeFailed } }
  }
  const status = refusalStatus(err.reason)
  if (err.reason === 'too-large') return { status, body: words.overCap }
  if (status === 400) return { status, body: { error: words.notForm, code: 'bad-request' } }
  return { status, body: status === 408 ? { error: err.message, code: 'timeout' } : { error: err.message } }
}

/** A file part as it starts: its field, and the file name and type the sender gave ('' for none). */
export interface FilePartStart {
  field: string
  filename: string
  contentType: string
}

/** A file part that was written: where, and how many bytes it carried. */
export interface FilePart extends FilePartStart {
  path: string
  size: number
}

/** A file part kept in memory (`memoryTarget`): how many bytes it carried, and those bytes, or null past its cap. */
export interface MemoryFilePart extends FilePartStart {
  size: number
  bytes: Uint8Array | null
}

/** The file parts sent under one field name, written or not: how many, and the bytes of the largest. */
export interface FileTally {
  count: number
  largest: number
}

export interface StreamFormOptions {
  /** Most bytes the whole body may carry. */
  maxBytes: number
  /** Most parts the body may have, text fields and files together. */
  maxParts: number
  /** The text fields to keep. Any other is read and dropped, and so is a second value of one of these. */
  fields: readonly string[]
  /** Where a file part is written, or null to count its bytes and keep none. Asked as each part starts. */
  fileTarget: (part: FilePartStart) => string | null
  /**
   * The most bytes of a file part to keep in memory instead, or null to leave the part to `fileTarget`. Asked first,
   * as each part starts. A part past its cap keeps no bytes and is only counted. Default: none is kept in memory.
   */
  memoryTarget?: (part: FilePartStart) => number | null
  /** Most bytes one written file part may hold. Default: no cap but `maxBytes`. */
  maxFileBytes?: number
  /** Most bytes one kept text field may hold. Default DEFAULT_MAX_FIELD_BYTES. */
  maxFieldBytes?: number
  /** Longest wait for the next piece of the body, in milliseconds, or Infinity for no limit. Default DEFAULT_IDLE_MS. */
  idleMs?: number
  /** Slowest average the body may arrive at, in bytes a second, once `rateGraceMs` have passed. Default DEFAULT_MIN_BYTES_PER_SECOND. */
  minBytesPerSecond?: number
  /** How long the body may take to reach `minBytesPerSecond` on average, in milliseconds. Default DEFAULT_RATE_GRACE_MS. */
  rateGraceMs?: number
}

/** A kept text field: stations for 1000 photos is a few KB, so 1 MiB is ample. */
export const DEFAULT_MAX_FIELD_BYTES = 1024 * 1024
/** Two minutes without a byte: a phone that lost its connection, whose upload would otherwise hold its slot for ever. */
export const DEFAULT_IDLE_MS = 120_000
/**
 * 32 KiB a second (256 kbit/s), averaged from the start of the body. A phone on Wi-Fi or the tailnet sends a hundred
 * times that; a sender below it holds an ingest slot without uploading anything worth the wait.
 */
export const DEFAULT_MIN_BYTES_PER_SECOND = 32 * 1024
/** A minute before the rate floor applies, so a connection's slow start is never held against it. */
export const DEFAULT_RATE_GRACE_MS = 60_000
/** A part's headers: a few hundred bytes from any browser. */
const MAX_HEADER_BYTES = 16 * 1024
/** Spaces and tabs allowed between a boundary and its line break (RFC 2046 transport padding). */
const MAX_PADDING = 64
/** The most characters of a field name, file name or type kept in a record: the longest file name most file systems take. */
const MAX_KEPT_TEXT = 255

/**
 * How much of an uploaded file's own name goes into the name it is stored under. A file system takes 255 characters, and
 * the longest name made from a scan's adds 96: `<time>_<name>-<8 more>.depth-reconstruct.manifest.json.<uuid>.tmp`.
 * With 120 the scan's id, made from its name, also stays within the 160 that Ask takes (server/scene_agent/scene.ts).
 */
export const STORED_NAME_CHARS = 120

const CR = 0x0d
const LF = 0x0a
const DASH = 0x2d
const SPACE = 0x20
const TAB = 0x09
const HEADER_END = Buffer.from('\r\n\r\n')
const EMPTY = Buffer.alloc(0)

/** `text` cut to MAX_KEPT_TEXT characters, for a record kept until the body has been read. */
function kept(text: string): string {
  return text.length > MAX_KEPT_TEXT ? text.slice(0, MAX_KEPT_TEXT) : text
}

/** What was sent: the text fields asked for, the file parts written, and a tally of every file part by field. */
export class StreamedForm {
  /** The file parts written, in the order sent. */
  readonly files: readonly FilePart[]
  /** The file parts kept in memory (`memoryTarget`), in the order sent. */
  readonly inMemory: readonly MemoryFilePart[]
  readonly #fields: ReadonlyMap<string, string>
  readonly #tallies: ReadonlyMap<string, FileTally>
  readonly #firstKinds: ReadonlyMap<string, 'text' | 'file'>

  constructor(
    fields: ReadonlyMap<string, string>,
    files: readonly FilePart[],
    tallies: ReadonlyMap<string, FileTally>,
    inMemory: readonly MemoryFilePart[] = [],
    firstKinds: ReadonlyMap<string, 'text' | 'file'> = new Map(),
  ) {
    this.#fields = fields
    this.files = files
    this.#tallies = tallies
    this.inMemory = inMemory
    this.#firstKinds = firstKinds
  }

  /**
   * Whether the first part sent under `name`, one of the text fields asked for, was text or a file, or null when none
   * was sent. FormData.get gives that first part, so a caller can tell a field sent as a file from one not sent.
   */
  firstPart(name: string): 'text' | 'file' | null {
    return this.#firstKinds.get(name) ?? null
  }

  /** The first value sent for a kept text field, or null, as FormData.get gives a text field. */
  get(name: string): string | null {
    return this.#fields.get(name) ?? null
  }

  /** The first file part written under `name`, or null. */
  file(name: string): FilePart | null {
    return this.files.find((part) => part.field === name) ?? null
  }

  /** How many file parts were sent under `name`, written or not, and the bytes of the largest. */
  tally(name: string): FileTally {
    const tally = this.#tallies.get(kept(name))
    return tally ? { ...tally } : { count: 0, largest: 0 }
  }
}

/** The boundary of a multipart/form-data content type, or null when it is not one or names none (RFC 2046: 1 to 70 characters). */
export function multipartBoundary(contentType: string | null): string | null {
  if (!contentType) return null
  const [type, ...params] = contentType.split(';')
  if (type?.trim().toLowerCase() !== 'multipart/form-data') return null
  for (const param of params) {
    const at = param.indexOf('=')
    if (at < 0 || param.slice(0, at).trim().toLowerCase() !== 'boundary') continue
    let value = param.slice(at + 1).trim()
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    return value.length >= 1 && value.length <= 70 ? value : null
  }
  return null
}

/**
 * A part's headers, by lowercased name. The block is decoded as UTF-8, because browsers send a file name with letters
 * outside ASCII as UTF-8 bytes.
 */
function partHeaders(block: Buffer): Map<string, string> {
  const headers = new Map<string, string>()
  for (const line of block.toString('utf8').split('\r\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim())
  }
  return headers
}

/**
 * The parameters of a Content-Disposition value, by lowercased name. A quoted value runs to the next quote, and a
 * browser's escapes in a name (`%22`, `%0D`, `%0A`) are undone, as fetch's own form-data parser does.
 */
function dispositionParams(value: string): Map<string, string> {
  const params = new Map<string, string>()
  const param = /;\s*([^\s=;]+)\s*=\s*(?:"([^"]*)"|([^;]*))/g
  for (let match = param.exec(value); match !== null; match = param.exec(value)) {
    const name = (match[1] ?? '').toLowerCase()
    const raw = match[2] ?? (match[3] ?? '').trim()
    if (!params.has(name)) params.set(name, raw.replace(/%0A/gi, '\n').replace(/%0D/gi, '\r').replace(/%22/g, '"'))
  }
  return params
}

/**
 * The value of an RFC 8187 extended parameter in UTF-8 (`filename*=UTF-8''K%C3%BCche.glb`), or undefined when there is
 * none or it does not decode. fetch's form-data parser reads `filename*` ahead of `filename` (.NET's
 * MultipartFormDataContent sends both). A part with `name*` and no `name` is named by it, as that parser names it.
 */
function extendedParam(raw: string | undefined): string | undefined {
  const match = raw === undefined ? null : /^utf-8'[^']*'(.*)$/i.exec(raw)
  if (!match) return undefined
  try {
    return decodeURIComponent(match[1] ?? '')
  } catch {
    return undefined
  }
}

/** Writes all of `bytes`: a write to a file may take fewer than it was given. */
async function writeAll(handle: fs.FileHandle, bytes: Buffer): Promise<void> {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
    offset += bytesWritten
  }
}

type OpenPart =
  | { kind: 'none' }
  | { kind: 'field'; name: string; keep: boolean; size: number; chunks: Buffer[] }
  | { kind: 'file'; start: FilePartStart; path: string | null; handle: fs.FileHandle | null; size: number }
  | { kind: 'memory'; start: FilePartStart; cap: number; size: number; chunks: Buffer[] | null }

/** The parser: bytes in, parts out, one state at a time. */
class PartWriter {
  readonly #delimiter: Buffer
  readonly #options: StreamFormOptions
  readonly #maxFieldBytes: number
  readonly #wanted: ReadonlySet<string>
  readonly #fields = new Map<string, string>()
  readonly #files: FilePart[] = []
  readonly #inMemory: MemoryFilePart[] = []
  readonly #tallies = new Map<string, FileTally>()
  readonly #firstKinds = new Map<string, 'text' | 'file'>()
  /** Every path written and not yet removed. */
  readonly #written = new Set<string>()
  #parts = 0
  #state: 'preamble' | 'boundary' | 'headers' | 'body' | 'epilogue' = 'preamble'
  /** A line break before the first delimiter, so a body that opens with it is found like every later one. */
  #pending: Buffer = Buffer.from('\r\n')
  #part: OpenPart = { kind: 'none' }

  constructor(boundary: string, options: StreamFormOptions) {
    this.#delimiter = Buffer.from(`\r\n--${boundary}`)
    this.#options = options
    this.#maxFieldBytes = options.maxFieldBytes ?? DEFAULT_MAX_FIELD_BYTES
    this.#wanted = new Set(options.fields)
  }

  async push(chunk: Buffer): Promise<void> {
    this.#pending = this.#pending.length === 0 ? chunk : Buffer.concat([this.#pending, chunk])
    await this.#drain()
  }

  /** The form, once the body has ended. A body that ends before its closing delimiter is malformed. */
  async finish(): Promise<StreamedForm> {
    await this.#drain()
    if (this.#state !== 'epilogue') throw new MultipartRefusal('malformed', 'the body ended before its closing boundary')
    return new StreamedForm(this.#fields, this.#files, this.#tallies, this.#inMemory, this.#firstKinds)
  }

  /** Closes the file being written and removes every file written. */
  async abandon(): Promise<void> {
    if (this.#part.kind === 'file' && this.#part.handle) await this.#part.handle.close().catch(() => undefined)
    this.#part = { kind: 'none' }
    for (const path of this.#written) await fs.rm(path, { force: true }).catch(() => undefined)
    this.#written.clear()
  }

  async #drain(): Promise<void> {
    for (;;) {
      if (this.#state === 'preamble') {
        const at = this.#pending.indexOf(this.#delimiter)
        if (at < 0) {
          this.#pending = this.#tail(this.#pending)
          return
        }
        this.#pending = this.#pending.subarray(at + this.#delimiter.length)
        this.#state = 'boundary'
      } else if (this.#state === 'boundary') {
        // After a delimiter, `--` ends the body. Anything else is padding, a line break, and the next part's headers.
        if (this.#pending.length < 2) return
        if (this.#pending[0] === DASH && this.#pending[1] === DASH) {
          this.#state = 'epilogue'
          continue
        }
        let at = 0
        while (at < this.#pending.length && (this.#pending[at] === SPACE || this.#pending[at] === TAB)) at++
        if (at > MAX_PADDING) throw new MultipartRefusal('malformed', 'a boundary is not followed by a line break')
        if (this.#pending.length < at + 2) return
        if (this.#pending[at] !== CR || this.#pending[at + 1] !== LF) {
          throw new MultipartRefusal('malformed', 'a boundary is not followed by a line break')
        }
        this.#pending = this.#pending.subarray(at + 2)
        this.#state = 'headers'
      } else if (this.#state === 'headers') {
        // A part with no headers at all starts with the blank line that ends them.
        const bare = this.#pending.length >= 2 && this.#pending[0] === CR && this.#pending[1] === LF
        const end = bare ? 0 : this.#pending.indexOf(HEADER_END)
        if (end < 0) {
          if (this.#pending.length > MAX_HEADER_BYTES) throw new MultipartRefusal('malformed', 'a part\'s headers are too long')
          return
        }
        await this.#startPart(this.#pending.subarray(0, end))
        this.#pending = this.#pending.subarray(end + (bare ? 2 : HEADER_END.length))
        this.#state = 'body'
      } else if (this.#state === 'body') {
        const at = this.#pending.indexOf(this.#delimiter)
        if (at < 0) {
          // All but what could be the start of the delimiter is this part's.
          const keep = Math.min(this.#pending.length, this.#delimiter.length - 1)
          await this.#write(this.#pending.subarray(0, this.#pending.length - keep))
          this.#pending = this.#tail(this.#pending)
          return
        }
        await this.#write(this.#pending.subarray(0, at))
        await this.#endPart()
        this.#pending = this.#pending.subarray(at + this.#delimiter.length)
        this.#state = 'boundary'
      } else {
        // The epilogue, after the closing delimiter, is read and dropped.
        this.#pending = EMPTY
        return
      }
    }
  }

  /** The last bytes of `buffer` that could begin a delimiter, copied so the chunk they came in can be freed. */
  #tail(buffer: Buffer): Buffer {
    const keep = Math.min(buffer.length, this.#delimiter.length - 1)
    return Buffer.from(buffer.subarray(buffer.length - keep))
  }

  async #startPart(block: Buffer): Promise<void> {
    this.#parts += 1
    if (this.#parts > this.#options.maxParts) {
      throw new MultipartRefusal('too-many-parts', `the body has more than ${this.#options.maxParts} parts`)
    }
    const headers = partHeaders(block)
    const params = dispositionParams(headers.get('content-disposition') ?? '')
    const name = params.get('name') ?? extendedParam(params.get('name*'))
    const filename = extendedParam(params.get('filename*')) ?? params.get('filename')
    if (name === undefined) {
      // A part with no name belongs to no field: it is read and dropped.
      this.#part = { kind: 'field', name: '', keep: false, size: 0, chunks: [] }
      return
    }
    if (this.#wanted.has(name) && !this.#firstKinds.has(name)) this.#firstKinds.set(name, filename === undefined ? 'text' : 'file')
    if (filename === undefined) {
      // Only the first value of a kept field is kept, as FormData.get gives it, so a body that repeats one holds no more.
      const keep = this.#wanted.has(name) && !this.#fields.has(name)
      this.#part = { kind: 'field', name, keep, size: 0, chunks: [] }
      return
    }
    const start: FilePartStart = { field: name, filename, contentType: headers.get('content-type') ?? '' }
    const cap = this.#options.memoryTarget?.(start) ?? null
    if (cap !== null) {
      this.#part = { kind: 'memory', start, cap, size: 0, chunks: [] }
      return
    }
    const path = this.#options.fileTarget(start)
    let handle: fs.FileHandle | null = null
    if (path !== null) {
      handle = await fs.open(path, 'w')
      this.#written.add(path)
    }
    this.#part = { kind: 'file', start, path, handle, size: 0 }
  }

  async #write(bytes: Buffer): Promise<void> {
    if (bytes.length === 0) return
    const part = this.#part
    if (part.kind === 'field') {
      part.size += bytes.length
      if (!part.keep) return
      if (part.size > this.#maxFieldBytes) {
        throw new MultipartRefusal('field-too-large', `the ${part.name} field is over ${this.#maxFieldBytes} bytes`)
      }
      part.chunks.push(Buffer.from(bytes))
    } else if (part.kind === 'memory') {
      part.size += bytes.length
      if (!part.chunks) return
      // Past its cap the part keeps nothing, and the rest of it is only counted.
      if (part.size > part.cap) part.chunks = null
      else part.chunks.push(Buffer.from(bytes))
    } else if (part.kind === 'file') {
      part.size += bytes.length
      if (!part.handle) return
      const max = this.#options.maxFileBytes
      if (max !== undefined && part.size > max) {
        // Cut off at the cap: the file goes, and the rest of the part is only counted.
        await part.handle.close()
        part.handle = null
        if (part.path !== null) {
          await fs.rm(part.path, { force: true })
          this.#written.delete(part.path)
          part.path = null
        }
        return
      }
      await writeAll(part.handle, bytes)
    }
  }

  async #endPart(): Promise<void> {
    const part = this.#part
    this.#part = { kind: 'none' }
    if (part.kind === 'file' || part.kind === 'memory') {
      const field = kept(part.start.field)
      const tally = this.#tallies.get(field) ?? { count: 0, largest: 0 }
      tally.count += 1
      tally.largest = Math.max(tally.largest, part.size)
      this.#tallies.set(field, tally)
    }
    if (part.kind === 'file') {
      if (part.handle) await part.handle.close()
      const field = kept(part.start.field)
      if (part.path !== null) {
        this.#files.push({
          field,
          filename: kept(part.start.filename),
          contentType: kept(part.start.contentType),
          path: part.path,
          size: part.size,
        })
      }
    } else if (part.kind === 'memory') {
      this.#inMemory.push({
        field: kept(part.start.field),
        filename: kept(part.start.filename),
        contentType: kept(part.start.contentType),
        size: part.size,
        bytes: part.chunks ? new Uint8Array(Buffer.concat(part.chunks)) : null,
      })
    } else if (part.kind === 'field' && part.keep) {
      this.#fields.set(part.name, Buffer.concat(part.chunks).toString('utf8'))
    }
  }
}

/** The next piece of the body, or `timedOut()` thrown once `ms` pass without one. */
async function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
  timedOut: () => MultipartRefusal,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = !Number.isFinite(ms) ? null : new Promise<never>((_, reject) => {
    // Node rounds fractional timer delays down. A timer can wake before the
    // grace period has elapsed. Keep the same read and verify the deadline.
    const deadline = performance.now() + ms
    const check = () => {
      const remaining = deadline - performance.now()
      if (remaining > 0) timer = setTimeout(check, Math.ceil(remaining))
      else reject(timedOut())
    }
    timer = setTimeout(check, Math.ceil(ms))
  })
  try {
    return await (timeout ? Promise.race([reader.read(), timeout]) : reader.read())
  } catch (err) {
    if (err instanceof MultipartRefusal) throw err
    // The sender went away, or the connection failed, partway through.
    throw new MultipartRefusal('malformed', 'the body could not be read to its end')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Reads a multipart/form-data request under `options`, writing each file part where `fileTarget` says as it arrives.
 * Throws MultipartRefusal for a body it refuses, and a write's own error for a write that fails, having removed every
 * file it wrote either way.
 */
export async function streamFormToDisk(req: Request, options: StreamFormOptions): Promise<StreamedForm> {
  const boundary = multipartBoundary(req.headers.get('content-type'))
  if (boundary === null) throw new MultipartRefusal('not-multipart', 'the body is not multipart/form-data with a boundary')
  if (declaredLengthExceeds(req.headers, options.maxBytes)) {
    throw new MultipartRefusal('too-large', `the body is over ${options.maxBytes} bytes`)
  }
  if (!req.body) throw new MultipartRefusal('malformed', 'the body is empty')
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS
  const minRate = options.minBytesPerSecond ?? DEFAULT_MIN_BYTES_PER_SECOND
  const graceMs = options.rateGraceMs ?? DEFAULT_RATE_GRACE_MS
  const idle = () => new MultipartRefusal('idle', `the upload stopped: nothing arrived for ${Math.round(idleMs / 1000)} s`)
  const tooSlow = () =>
    new MultipartRefusal('too-slow', `the upload arrived slower than ${minRate} bytes a second on average`)
  const reader = req.body.getReader()
  const writer = new PartWriter(boundary, options)
  const started = performance.now()
  try {
    let seen = 0
    for (;;) {
      // The next piece is due within idleMs, and before the average since the start falls below the floor: with
      // `seen` bytes in, that is `seen / minRate` seconds after the start, and never before graceMs.
      const slowAt = minRate > 0 ? Math.max(graceMs, (seen / minRate) * 1000) : Number.POSITIVE_INFINITY
      const untilSlow = slowAt - (performance.now() - started)
      if (untilSlow <= 0) throw tooSlow()
      const { done, value } = untilSlow < idleMs
        ? await readWithin(reader, untilSlow, tooSlow)
        : await readWithin(reader, idleMs, idle)
      if (done) break
      seen += value.byteLength
      if (seen > options.maxBytes) throw new MultipartRefusal('too-large', `the body is over ${options.maxBytes} bytes`)
      await writer.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
    return await writer.finish()
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    await writer.abandon()
    throw err
  }
}
