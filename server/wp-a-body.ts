/**
 * Byte caps for request bodies, counted as the body arrives.
 *
 * A Content-Length check on its own is not a cap. A chunked body has no
 * Content-Length, so the check passes and the whole body is buffered before
 * anything looks at its size. These helpers refuse a declared length over the
 * cap before reading, and count bytes while reading so a body without a length
 * is cut off at the same point.
 *
 * A body over the cap comes back as `null`, not as an exception, so each route
 * can answer 413 in its own words. Any other failure is thrown as before.
 */

/** Thrown inside a counted body once the cap is passed. Callers see `null` instead. */
export class BodyTooLargeError extends Error {
  readonly maxBytes: number

  constructor(maxBytes: number) {
    super(`request body exceeds ${maxBytes} bytes`)
    this.name = 'BodyTooLargeError'
    this.maxBytes = maxBytes
  }
}

/** True when the Content-Length header declares more than `maxBytes`. A missing or non-numeric header declares nothing. */
export function declaredLengthExceeds(headers: Headers, maxBytes: number): boolean {
  const raw = headers.get('content-length')
  if (raw === null || raw.trim() === '') return false
  const declared = Number(raw)
  return Number.isFinite(declared) && declared > maxBytes
}

/**
 * The body, passed through a counter that errors once more than `maxBytes` have
 * arrived. `onExceeded` runs first, so the caller can tell a cap apart from any
 * other read failure.
 */
function countedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onExceeded: () => void,
): ReadableStream<Uint8Array> | null {
  if (!body) return null
  let seen = 0
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength
      if (seen > maxBytes) {
        onExceeded()
        controller.error(new BodyTooLargeError(maxBytes))
        return
      }
      controller.enqueue(chunk)
    },
  }))
}

/**
 * Parse a multipart or urlencoded request body under `maxBytes`. Resolves to
 * `null` when the body is over the cap. A body that is not form data throws, as
 * `formData()` does. `Response.formData()` holds the whole upload in memory, so
 * the byte cap is what bounds that memory. The video and photo ingests, whose
 * caps are 1.5 GB, write their uploads to disk as they arrive instead
 * (server/multipart_stream.ts).
 */
export async function readFormDataCapped(req: Request, maxBytes: number): Promise<FormData | null> {
  if (declaredLengthExceeds(req.headers, maxBytes)) return null
  let exceeded = false
  const body = countedBody(req.body, maxBytes, () => {
    exceeded = true
  })
  const contentType = req.headers.get('content-type')
  try {
    return await new Response(body, contentType ? { headers: { 'Content-Type': contentType } } : undefined).formData()
  } catch (err) {
    if (exceeded) return null
    throw err
  }
}

/** The body as text under `maxBytes`, or `null` when it is over the cap. */
export async function readTextCapped(req: Request, maxBytes: number): Promise<string | null> {
  if (declaredLengthExceeds(req.headers, maxBytes)) return null
  let exceeded = false
  const body = countedBody(req.body, maxBytes, () => {
    exceeded = true
  })
  try {
    return await new Response(body).text()
  } catch (err) {
    if (exceeded) return null
    throw err
  }
}

/**
 * Whether a Content-Type header names JSON: `application/json`, with any parameters (a charset).
 *
 * A web page on another site may send a form or `text/plain` here with no CORS preflight, and
 * with sign-in off the server took such a body for the JSON it spelled (S-06 of the 2026-12-02 iOS
 * review). `application/json` is not one of the types a page may send that way, so a JSON route
 * that requires it puts a request from another site to the CORS preflight first.
 */
export function isJsonContentType(value: string | null | undefined): boolean {
  return (value ?? '').split(';')[0]!.trim().toLowerCase() === 'application/json'
}

/**
 * Why a photo upload is refused, or `null` when it may be kept.
 *
 * The total bytes of an upload are capped, but that does not bound the number of parts. A large
 * body of tiny parts would write one file per part, so the count and the size of each part are
 * capped too. POST /ingest-photos writes no photo past the count and cuts a photo off at the size
 * cap as it arrives (server/multipart_stream.ts), then asks this of the tally of every photo part
 * it was sent, written or not: how many, and the bytes of the largest. It removes the photos it
 * wrote when this refuses. Each limit is a whole number: a count above `maxCount` is refused, and
 * so is a largest part above `maxPartBytes`.
 */
export function photoUploadRefusal(
  photos: { count: number; largest: number },
  limits: { maxCount: number; maxPartBytes: number },
): string | null {
  if (photos.count > limits.maxCount) {
    return `too many photos: ${photos.count} sent, at most ${limits.maxCount} per upload`
  }
  if (photos.largest > limits.maxPartBytes) {
    return `a photo is ${photos.largest} bytes; the limit is ${limits.maxPartBytes} bytes per photo`
  }
  return null
}
