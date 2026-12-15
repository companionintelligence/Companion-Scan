/**
 * One send of a video, a photo set or a tripod capture to the server's ingest routes (`POST /ingest-video`,
 * `POST /ingest-photos`): the multipart body, the request's own byte progress, a Cancel and what the answer means for
 * the page (docs/factory/29-footprint-redesign/0014). The routes, their fields and their limits are the server's as
 * they are (server/main.ts); this only reads them.
 *
 * An XMLHttpRequest, not fetch: fetch can't report the bytes of a body as they go, and the Sending line (A27e2, A28c)
 * says them. The request is made by the caller (`open`), so a test passes a fake one in.
 */

import type { Project } from '../world/types.ts'

export type IngestRoute = '/ingest-video' | '/ingest-photos'

/**
 * Where an upload is filed: the place and its room of the name given. No place on a page whose boot gave up before the
 * places were read (an insecure one): the server files the scan without one.
 */
export interface SaveTarget {
  place: Project | null
  areaId: string | null
}

/** What one send carries: one video, or photos in order, with the form's other fields. */
export interface IngestRequest {
  route: IngestRoute
  /** `video` for the one video, `files` for each photo, as the routes read them. */
  files: ReadonlyArray<{ field: 'video' | 'files', file: Blob, name: string }>
  fields: Readonly<Record<string, string>>
}

/** What the answer means. */
export type IngestAnswer =
  /** 2xx: the server holds it and its job is queued. */
  | { kind: 'sent', scanId: string | null, sessionId: string | null, frameCount: number | null, droppedBlurry: number, warning?: string }
  /** 413: more than the server takes. `maxBytes` when it said. */
  | { kind: 'too-big', maxBytes: number | null }
  /** 503 with Retry-After: its one ingest at a time is busy. */
  | { kind: 'busy' }
  /** Any other 4xx: it read the request and won't build from it (a 422 for a tripod capture it can't use). */
  | { kind: 'refused', status: number, error: string | null }
  /**
   * No answer, or a gateway's 502 to 504. `reached` says whether any byte of the body was taken before it failed: a
   * request that never reached the server can be sent again with nothing made twice.
   */
  | { kind: 'not-answering', status: number, reached: boolean, error: string | null }
  /** Cancel. */
  | { kind: 'cancelled' }

/** The bytes of the body so far, and its total. */
export type IngestProgress = (sent: number, total: number) => void

/** The part of XMLHttpRequest a send uses. */
export interface IngestXhr {
  open(method: 'POST', url: string): void
  send(body: FormData): void
  abort(): void
  readonly status: number
  readonly responseText: string
  readonly upload: { addEventListener(type: 'progress', listener: (event: { loaded: number, total: number, lengthComputable: boolean }) => void): void }
  addEventListener(type: 'load' | 'error' | 'abort' | 'timeout', listener: () => void): void
}

/** The multipart body, in the order the routes read it. */
export function ingestBody(request: IngestRequest): FormData {
  const form = new FormData()
  for (const part of request.files) form.append(part.field, part.file, part.name)
  for (const [key, value] of Object.entries(request.fields)) form.append(key, value)
  return form
}

/** The answer for a status and the text the server sent with it. */
export function readIngestAnswer(status: number, text: string, reached = true): IngestAnswer {
  let body: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
  } catch {
    // Not JSON: a proxy's page. The status says enough.
  }
  const said = (key: string): string | null => (typeof body[key] === 'string' ? body[key] as string : null)
  const count = (key: string): number | null => (typeof body[key] === 'number' && Number.isFinite(body[key]) ? body[key] as number : null)
  if (status >= 200 && status < 300) {
    const droppedBlurry = count('droppedBlurry') ?? 0
    const reason = Array.isArray(body['warnings'])
      ? body['warnings'].find((item): item is string => typeof item === 'string' && item.trim().length > 0)?.trim()
      : undefined
    const skipped = droppedBlurry > 0 ? `${droppedBlurry} blurry ${droppedBlurry === 1 ? 'photo' : 'photos'} skipped.` : ''
    const warning = [skipped, reason].filter(Boolean).join(' ')
    return {
      kind: 'sent', scanId: said('scanId'), sessionId: said('sessionId'), frameCount: count('frameCount'),
      droppedBlurry, ...(warning ? { warning } : {}),
    }
  }
  if (status === 413) return { kind: 'too-big', maxBytes: count('maxBytes') }
  if (status === 503) return { kind: 'busy' }
  if (status === 0 || status === 502 || status === 504 || (status === 500 && !reached)) {
    return { kind: 'not-answering', status, reached, error: said('error') }
  }
  return { kind: 'refused', status, error: said('error') }
}

export interface IngestSend {
  readonly answer: Promise<IngestAnswer>
  /** Stops the request. Its answer is `cancelled`. */
  cancel(): void
}

/** Sends `request` to `url` on the request `open` makes, reporting its bytes as they go. */
export function sendIngest(open: () => IngestXhr, url: string, request: IngestRequest, onProgress?: IngestProgress): IngestSend {
  const xhr = open()
  let reached = false
  let cancelled = false
  const answer = new Promise<IngestAnswer>((resolve) => {
    xhr.open('POST', url)
    xhr.upload.addEventListener('progress', (event) => {
      if (event.loaded > 0) reached = true
      if (event.lengthComputable) onProgress?.(event.loaded, event.total)
    })
    xhr.addEventListener('load', () => resolve(readIngestAnswer(xhr.status, xhr.responseText, reached)))
    xhr.addEventListener('error', () => resolve(cancelled ? { kind: 'cancelled' } : { kind: 'not-answering', status: 0, reached, error: null }))
    xhr.addEventListener('timeout', () => resolve({ kind: 'not-answering', status: 0, reached, error: null }))
    xhr.addEventListener('abort', () => resolve({ kind: 'cancelled' }))
    xhr.send(ingestBody(request))
  })
  return {
    answer,
    cancel() {
      cancelled = true
      xhr.abort()
    },
  }
}

/** The body's size in bytes, for the Sending line before the first progress event. */
export function ingestBytes(request: IngestRequest): number {
  return request.files.reduce((sum, part) => sum + part.file.size, 0)
}
