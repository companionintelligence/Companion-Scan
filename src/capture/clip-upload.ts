/**
 * Uploads a recorded person clip and its pose track.
 *
 * Posts to `/ingest-video` in `person` mode — the same route walkthrough video
 * already uses, extended rather than duplicated (ADR 0001). The two modes
 * diverge on the server: a walkthrough's video is scratch and is deleted once
 * keyframes are extracted, while a person clip *is* the durable artifact,
 * because 4DAnyone consumes the video itself rather than frames.
 *
 * ## Why XHR and not fetch
 *
 * `xhr.upload.onprogress` is the only way to report upload progress, and a
 * 1080p clip is large enough that a silent multi-second wait reads as a hang.
 * `wireContentUpload()` in `src/main.ts` uses XHR for the same reason.
 *
 * ## Why not the offline queue
 *
 * The service worker's queue (`public/sw.js`) is bounded by item count and age
 * rather than bytes, deliberately: measuring bytes would mean reading every
 * queued body into memory, which is the allocation the cap exists to prevent.
 * `queueRequest()` does `await request.clone().arrayBuffer()` into IndexedDB, so
 * a clip through it is exactly the failure it guards against. `/ingest-video`
 * is correctly absent from `QUEUEABLE_WRITE_PREFIXES` and must stay absent —
 * an interrupted clip upload is retried from the device instead.
 *
 * ## Trying again
 *
 * A take cannot be shot again, so a try that fails for a reason that may pass
 * is made again from the same Blob, still in memory, up to
 * CLIP_UPLOAD_ATTEMPTS tries in all. The rule is the keyframe uploader's
 * (keyframeUploadRetryable in keyframes.ts): a network error, 408, 429 or a
 * 5xx is tried again, and any other 4xx, such as 413 for a clip over the cap,
 * is not. A server already taking INGEST_MAX_CONCURRENT uploads answers 503
 * with Retry-After (server/ingest_slots.ts), and the next try waits that long.
 * The wait is read from the header, or from the body's retryAfterSeconds when
 * the header cannot be read, as on a shell's request to another origin. Any
 * other failure waits 5 s, then 10, 20 and 40. `onRetry` is told each wait,
 * so the page can say why nothing is moving.
 * tests/unit/node/wp-clip-upload-retry.test.ts covers it.
 *
 * See docs/factory/10-4d-person-capture/0004-durable-clip-storage.md.
 */
import type { RecordedClip } from './clip-recorder'
import { apiUrl } from '../shared/api-base.ts'
import { keyframeUploadRetryable } from './keyframes.ts'

export interface ClipUploadResult {
  sessionId: string
  scanId: string
  jobId: string | null
  clipUrl: string | null
}

/** A wait before the next try, as `onRetry` is told it. */
export interface ClipUploadRetry {
  /** The try about to be made: 2 for the first one again. */
  attempt: number
  /** How many tries there are in all (CLIP_UPLOAD_ATTEMPTS). */
  attempts: number
  /** How long until it is made. */
  waitSeconds: number
  /** Why the last try failed, in the server's words where it gave some. */
  reason: string
}

export interface ClipUploadOptions {
  projectId?: string | null
  areaId?: string | null
  takeId?: string | null
  clientId?: string | null
  onProgress?: (percent: number) => void
  /** Called before each wait for another try. */
  onRetry?: (retry: ClipUploadRetry) => void
  /** How a wait is waited out. A test passes one that returns at once. */
  sleep?: (ms: number) => Promise<void>
}

/** Tries in all, the first included. */
export const CLIP_UPLOAD_ATTEMPTS = 5
/** The wait a 503 or 429 is given when it names none, as long as the server's own Retry-After. */
export const CLIP_BUSY_WAIT_S = 30
/** The longest wait between two tries, whatever the server asks. */
export const CLIP_MAX_WAIT_S = 120
/** The first wait after any other failure, doubled for each try after. */
const CLIP_BACKOFF_FIRST_S = 5

/** How one try failed: the status (0 when no answer came), what the server said about waiting, and why. */
export interface ClipTryFailure {
  status: number
  /** The Retry-After header, when it could be read. */
  retryAfter: string | null
  /** The body's retryAfterSeconds, when it had one. */
  retryAfterSeconds: unknown
  reason: string
}

/** A whole number of seconds from a Retry-After header or a retryAfterSeconds value, or null when it names none. */
function secondsFrom(value: unknown): number | null {
  const seconds = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null
}

/**
 * The seconds to wait before trying again after the try numbered `tried` failed (1 for the first), or null when it is
 * not tried again: the failure is the request's own, or the tries are used up.
 */
export function clipRetryWaitSeconds(failure: ClipTryFailure, tried: number): number | null {
  if (tried >= CLIP_UPLOAD_ATTEMPTS) return null
  if (failure.status !== 0 && !keyframeUploadRetryable(failure.status)) return null
  if (failure.status === 503 || failure.status === 429) {
    const asked = secondsFrom(failure.retryAfter) ?? secondsFrom(failure.retryAfterSeconds) ?? CLIP_BUSY_WAIT_S
    return Math.min(Math.max(asked, 1), CLIP_MAX_WAIT_S)
  }
  return Math.min(CLIP_BACKOFF_FIRST_S * 2 ** (tried - 1), CLIP_MAX_WAIT_S)
}

/** The result of one try: the server's answer, a failure that may be tried again, or one that ends the upload. */
type TryOutcome =
  | { kind: 'done'; result: ClipUploadResult }
  | { kind: 'failed'; failure: ClipTryFailure }
  | { kind: 'final'; error: Error }

function tryUpload(form: FormData, onProgress: ((percent: number) => void) | undefined): Promise<TryOutcome> {
  return new Promise<TryOutcome>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', apiUrl('/ingest-video'))

    xhr.upload.addEventListener('progress', ev => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.round((ev.loaded / ev.total) * 100))
      }
    })

    xhr.addEventListener('load', () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        // Surface the server's own message where there is one — the size and
        // format rejections are worth reading verbatim.
        let reason = `HTTP ${xhr.status}`
        let retryAfterSeconds: unknown = null
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string; retryAfterSeconds?: unknown }
          if (body.error) reason = body.error
          retryAfterSeconds = body.retryAfterSeconds
        } catch { /* non-JSON error body */ }
        resolve({ kind: 'failed', failure: { status: xhr.status, retryAfter: xhr.getResponseHeader('Retry-After'), retryAfterSeconds, reason } })
        return
      }
      try {
        resolve({ kind: 'done', result: JSON.parse(xhr.responseText) as ClipUploadResult })
      } catch {
        // The server has the clip: another try would store it twice.
        resolve({ kind: 'final', error: new Error('Upload succeeded but the response could not be read') })
      }
    })

    xhr.addEventListener('error', () => {
      resolve({ kind: 'failed', failure: { status: 0, retryAfter: null, retryAfterSeconds: null, reason: 'Network error during upload' } })
    })
    xhr.addEventListener('abort', () => resolve({ kind: 'final', error: new Error('Upload cancelled') }))
    xhr.send(form)
  })
}

export async function uploadPersonClip(clip: RecordedClip, opts: ClipUploadOptions = {}): Promise<ClipUploadResult> {
  const form = new FormData()
  form.append('video', clip.blob, clip.fileName)
  form.append('mode', 'person')
  // The negotiated container differs per device, and the server must not guess
  // it from the extension — Safari and Chrome disagree on both.
  form.append('mimeType', clip.mimeType)
  form.append(
    'poseTrack',
    new Blob([JSON.stringify(clip.poseTrack)], { type: 'application/json' }),
    'pose-track.json',
  )
  if (opts.projectId) form.append('projectId', opts.projectId)
  if (opts.areaId) form.append('areaId', opts.areaId)
  if (opts.takeId) form.append('takeId', opts.takeId)
  if (opts.clientId) form.append('clientId', opts.clientId)

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let tried = 1; ; tried++) {
    const outcome = await tryUpload(form, opts.onProgress)
    if (outcome.kind === 'done') return outcome.result
    if (outcome.kind === 'final') throw outcome.error
    const waitSeconds = clipRetryWaitSeconds(outcome.failure, tried)
    if (waitSeconds === null) throw new Error(outcome.failure.reason)
    opts.onRetry?.({ attempt: tried + 1, attempts: CLIP_UPLOAD_ATTEMPTS, waitSeconds, reason: outcome.failure.reason })
    await sleep(waitSeconds * 1000)
  }
}
