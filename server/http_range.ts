/**
 * HTTP range requests — the first ranged serving in this codebase.
 *
 * Every artifact route here reads a whole file into memory and returns it
 * (`readBytes` → `new Response(bytes)`). That is fine for a manifest and
 * tolerable for a GLB; it is not fine for video. A person clip is the durable
 * artifact of a capture, the editor will want to scrub it, and a handful of
 * concurrent full-buffer reads of a 1080p clip is a straightforward way to
 * exhaust the box.
 *
 * Deliberately its own module, unit-tested, rather than inlined into one route:
 * range parsing is easy to get subtly wrong (inclusive ends, suffix ranges, the
 * unsatisfiable case) and those mistakes are invisible until a player behaves
 * strangely. Existing full-buffer routes are intentionally left alone — this is
 * for the routes that need it, not an opportunistic migration.
 *
 * Multi-range requests are answered with the whole body rather than a
 * `multipart/byteranges` response. Real players do not use them, and a wrong
 * multipart implementation is worse than not offering one.
 *
 * See docs/factory/10-4d-person-capture/0004-durable-clip-storage.md.
 */
import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { Readable } from 'node:stream'

export interface ParsedRange {
  /** First byte, inclusive. */
  start: number
  /** Last byte, **inclusive** — as HTTP specifies, not an exclusive end. */
  end: number
}

export type RangeParse =
  | { kind: 'none' }
  | { kind: 'ok'; range: ParsedRange }
  /** Syntactically valid but unsatisfiable against this size ⇒ 416. */
  | { kind: 'unsatisfiable' }

/**
 * The most one 206 response carries. A player that asks for more (`bytes=0-` on a
 * long clip) gets this much, with a `Content-Range` that says so, and asks again
 * for the rest. Without the cap, one open-ended request allocated the whole file.
 */
export const MAX_RANGE_BYTES = 8 * 1024 * 1024

/**
 * Parse a `Range` header against a known content size.
 *
 * A malformed or non-`bytes` header is `'none'`, not an error: the spec says an
 * unparseable Range must be ignored and the full representation served. Only a
 * *well-formed but unsatisfiable* range earns a 416. A satisfiable span is capped
 * at MAX_RANGE_BYTES, and the returned range is the capped one.
 */
export function parseRange(header: string | null | undefined, size: number): RangeParse {
  if (!header || typeof header !== 'string') return { kind: 'none' }
  const match = /^bytes=(.*)$/i.exec(header.trim())
  if (!match) return { kind: 'none' }

  const specs = match[1].split(',').map(s => s.trim()).filter(s => s.length > 0)
  if (specs.length === 0) return { kind: 'none' }
  // Multi-range: serve the whole body instead (see the module header).
  if (specs.length > 1) return { kind: 'none' }

  const spec = specs[0]
  const dash = spec.indexOf('-')
  if (dash < 0) return { kind: 'none' }

  const rawStart = spec.slice(0, dash).trim()
  const rawEnd = spec.slice(dash + 1).trim()

  // An empty file cannot satisfy any range.
  if (size <= 0) return { kind: 'unsatisfiable' }

  if (rawStart === '') {
    // Suffix range: `bytes=-N` means the LAST N bytes, not "from 0 to N".
    if (rawEnd === '') return { kind: 'none' }
    const n = Number(rawEnd)
    if (!Number.isInteger(n) || n < 0) return { kind: 'none' }
    if (n === 0) return { kind: 'unsatisfiable' }
    // A suffix longer than the file is satisfied by the whole file, not refused.
    // The tail kept is capped like every other span.
    const span = Math.min(n, size, MAX_RANGE_BYTES)
    return { kind: 'ok', range: { start: size - span, end: size - 1 } }
  }

  const start = Number(rawStart)
  if (!Number.isInteger(start) || start < 0) return { kind: 'none' }
  if (start >= size) return { kind: 'unsatisfiable' }

  if (rawEnd === '') return { kind: 'ok', range: { start, end: Math.min(size - 1, start + MAX_RANGE_BYTES - 1) } }

  const end = Number(rawEnd)
  if (!Number.isInteger(end) || end < 0) return { kind: 'none' }
  if (end < start) return { kind: 'unsatisfiable' }
  // An end past the file is clamped, per spec — not an error.
  return { kind: 'ok', range: { start, end: Math.min(end, size - 1, start + MAX_RANGE_BYTES - 1) } }
}

/** Bytes covered by a parsed range. */
export function rangeLength(range: ParsedRange): number {
  return range.end - range.start + 1
}

/** `Content-Range` value for a satisfied range. */
export function contentRangeHeader(range: ParsedRange, size: number): string {
  return `bytes ${range.start}-${range.end}/${size}`
}

/** `Content-Range` value for a 416, which reports only the size. */
export function unsatisfiedRangeHeader(size: number): string {
  return `bytes */${size}`
}

/**
 * Build a response for a possibly-ranged read.
 *
 * `readRange` is injected so this stays testable without a filesystem, and so
 * the caller decides how to read — a seeking read for a large clip, a slice of
 * an already-buffered file for a small one.
 */
export async function rangedResponse(opts: {
  rangeHeader: string | null | undefined
  size: number
  contentType: string
  readRange: (start: number, length: number) => Promise<Uint8Array<ArrayBuffer>>
  /** The whole file held in memory. Used when no `streamAll` is given. */
  readAll?: () => Promise<Uint8Array<ArrayBuffer>>
  /**
   * The whole file as a stream, for a file too large to hold in memory. Preferred over `readAll` for an unranged
   * request: the bytes go out as they are read, so the server never holds the whole file at once.
   */
  streamAll?: () => ReadableStream<Uint8Array>
  cacheControl?: string
  /** Further headers for every response, such as ETag, Last-Modified or a CORS allow. */
  extraHeaders?: Record<string, string>
}): Promise<Response> {
  const baseHeaders: Record<string, string> = {
    'Content-Type': opts.contentType,
    // Advertised on every response, including the unranged one — a player asks
    // for a range only if it knows ranges are available.
    'Accept-Ranges': 'bytes',
    ...(opts.cacheControl ? { 'Cache-Control': opts.cacheControl } : {}),
    ...(opts.extraHeaders ?? {}),
  }

  const parsed = parseRange(opts.rangeHeader, opts.size)

  if (parsed.kind === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, 'Content-Range': unsatisfiedRangeHeader(opts.size) },
    })
  }

  if (parsed.kind === 'none') {
    if (opts.streamAll) {
      return new Response(opts.streamAll(), {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(opts.size) },
      })
    }
    if (!opts.readAll) throw new Error('rangedResponse needs readAll or streamAll for an unranged request')
    const bytes = await opts.readAll()
    return new Response(bytes, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(bytes.byteLength) },
    })
  }

  const length = rangeLength(parsed.range)
  const bytes = await opts.readRange(parsed.range.start, length)
  return new Response(bytes, {
    status: 206,
    headers: {
      ...baseHeaders,
      'Content-Length': String(bytes.byteLength),
      'Content-Range': contentRangeHeader(parsed.range, opts.size),
    },
  })
}

/**
 * Whether an `If-None-Match` request header names the current ETag, so the answer is 304 and no body. The comparison is
 * weak, as RFC 9110 has it for GET: a `W/` prefix does not matter, and `*` matches any.
 */
export function notModified(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false
  if (ifNoneMatch.trim() === '*') return true
  const weak = (tag: string) => tag.trim().replace(/^W\//, '')
  return ifNoneMatch.split(',').some(tag => weak(tag) === weak(etag))
}

/** A file to send whole: see fileBody. */
export interface FileBody {
  /** The file as fileBody found it. Its size is the body's Content-Length. */
  readonly stat: Stats
  /** The file's bytes, read from disk as they are sent. Each call reads it again from the start. */
  stream(): ReadableStream<Uint8Array>
}

/**
 * The file at `path` as a response body that is read from disk as it is sent, so a slow download holds a few chunks
 * of it and never the whole file. Null when there is no file there.
 *
 * The file is opened at the first read, not before. Hono answers a HEAD by running the GET and dropping its body unread,
 * and a body that opened its file at once would keep it open, one descriptor per HEAD. A body cancelled by a client
 * that went away closes its file. The body is the size `stat` gives and no more: a file that is no longer the one this
 * call found when it is opened (replaced, or written to), that runs short while it is read or that is written to while
 * it is sent fails the read rather than sending bytes its Content-Length does not describe.
 */
export async function fileBody(path: string): Promise<FileBody | null> {
  const stat = await fs.stat(path).catch(() => null)
  if (!stat?.isFile()) return null
  return { stat, stream: () => openedAtFirstRead(path, stat) }
}

function openedAtFirstRead(path: string, expected: Stats): ReadableStream<Uint8Array> {
  let file: fs.FileHandle | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let cancelled = false
  let sent = 0
  /** Whether `found` is the file as fileBody found it: the same file, the same size, last written at the same time. */
  const unchanged = (found: Stats | null) => found !== null && found.dev === expected.dev && found.ino === expected.ino &&
    found.size === expected.size && found.mtimeMs === expected.mtimeMs
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (expected.size === 0) return controller.close()
      try {
        if (!reader) {
          file = await fs.open(path, 'r')
          if (cancelled || !unchanged(await file.stat().catch(() => null))) {
            await file.close()
            if (!cancelled) controller.error(new Error('The file changed after its headers were made.'))
            return
          }
          // Ends at the size the headers state, even if the file grows. The file stays open until its last bytes have
          // been checked below, or the body is cancelled.
          reader = (Readable.toWeb(file.createReadStream({ start: 0, end: expected.size - 1, autoClose: false })) as ReadableStream<Uint8Array>).getReader()
        }
        const { done, value } = await reader.read()
        if (cancelled) return
        // The read stops at the stated size, so it ends early only when the file has run short.
        if (done) {
          await file?.close()
          controller.error(new Error('The file ended before the length its headers state.'))
          return
        }
        sent += value.byteLength
        if (sent < expected.size) return controller.enqueue(value)
        // The last bytes wait for a look at the file. One written in place while it was sent (the LingBot worker rewrites
        // its cloud so) has sent bytes of two versions. Holding these back fails the transfer.
        const found = await file?.stat().catch(() => null) ?? null
        await file?.close()
        if (cancelled) return
        if (!unchanged(found)) {
          controller.error(new Error('The file changed while it was sent.'))
          return
        }
        controller.enqueue(value)
        controller.close()
      } catch (error) {
        await file?.close()
        throw error
      }
    },
    async cancel(reason) {
      cancelled = true
      await reader?.cancel(reason)
      await file?.close()
    },
    // Nothing is pulled, so nothing is opened, until a read asks.
  }, { highWaterMark: 0 })
}

/**
 * Read `length` bytes from `path` starting at `start`, without buffering the
 * whole file — the point of the exercise.
 */
export async function readFileRange(path: string, start: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const file = await fs.open(path, 'r')
  try {
    const buf = new Uint8Array(length)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await file.read(buf, filled, length - filled, start + filled)
      // Short read: the file ended early. Return what exists rather than
      // padding with zeros, which would silently corrupt the response body.
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return filled === length ? buf : buf.subarray(0, filled)
  } finally {
    await file.close()
  }
}
