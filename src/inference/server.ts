/**
 * Server inference client — POST to the inference server.
 *
 * The default path everywhere, not only where navigator.gpu is missing:
 * `InferenceRouter.init()` (./router.ts) uses on-device WebGPU only when the
 * person chose it before and the browser supports it, and sends every other
 * request here. Requests are proxied same-origin through Vite.
 */
// Explicit .ts extension: see src/scene/store.ts's identical note — this
// module is now reachable from tests/unit/node/inference_router.test.ts via
// router.ts's import of inferViaServer, and Node's ESM loader needs the real
// specifier.
import { normalizeDetections, parseDetections } from './prompt.ts'
import type { CaptureProfile, RawDetection } from './prompt'
import { apiBase, apiUrl, appHasNoServer, isNativeShell, staticScanSite } from '../shared/api-base.ts'
import { missingScanRoute } from '../project/server-problem.ts'

const MAX_ATTEMPTS = 3
// Client deadline exceeds the server's 60s budget so the server 504 arrives first.
const REQUEST_TIMEOUT_MS = 70_000

export type InferServerErrorCode =
  | 'no-server'
  | 'timeout'
  | 'unavailable'
  | 'model-loading'
  | 'model-failed'
  | 'invalid-reply'
  | 'network'
  | 'http'

/** Typed failure from the server inference path, with a stable error code. */
export class InferServerError extends Error {
  code: InferServerErrorCode
  status?: number

  constructor(message: string, code: InferServerErrorCode, status?: number) {
    super(message)
    this.name = 'InferServerError'
    this.code = code
    this.status = status
  }
}

/** Best-effort JSON parse of an error body to read { error, code }. */
function parseErrorBody(text: string): { error?: string; code?: string } {
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed === 'object' && parsed !== null) return parsed as { error?: string; code?: string }
  } catch {
    // Not JSON — plain-text error body
  }
  return {}
}

/** Map a non-ok /infer response to a typed error plus whether a retry is worthwhile. */
function classifyHttpError(status: number, bodyText: string, retryAfter: string | null): {
  error: InferServerError; retry: boolean; busyDelayMs?: number
} {
  const body = parseErrorBody(bodyText)
  const message = body.error ?? bodyText
  if (status === 503) {
    if (body.code === 'busy') {
      // Scan advertises seconds. A shell may not be able to read Retry-After across origins.
      const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 5
      return {
        error: new InferServerError('Recognition is busy', 'unavailable', status),
        retry: true,
        busyDelayMs: Math.max(1, Math.min(10, seconds)) * 1000,
      }
    }
    if (body.code === 'model-loading') {
      return { error: new InferServerError(`Inference server 503: ${message}`, 'model-loading', status), retry: true }
    }
    if (body.code === 'model-failed') {
      return { error: new InferServerError(`Inference server 503: ${message}`, 'model-failed', status), retry: false }
    }
    return { error: new InferServerError(`Inference server 503: ${message}`, 'unavailable', status), retry: false }
  }
  if (status === 504) {
    return { error: new InferServerError(`Inference server 504: ${message}`, 'timeout', status), retry: false }
  }
  // 404: a Scan server always has this route, so nothing here is one. The static public site answers every path so.
  // 405: the route takes POST on every Scan server. Cloudflare Pages, which serves the public site, refuses a POST so.
  // The same two answers Home and the first run read as a site with no Scan server (missingScanRoute), unless a Scan
  // server has answered at this address before: the walk then says the server is away (captureFailed in src/main.ts).
  if (missingScanRoute(status)) {
    return { error: new InferServerError('No Scan server answers at this address', 'no-server', status), retry: false }
  }
  // The Scan route answered. Do not re-submit a photo repeatedly at Finish or blame the connection.
  if (status === 502 && body.code === 'invalid-reply') {
    return { error: new InferServerError('Recognition returned no usable answer', 'invalid-reply', status), retry: false }
  }
  // A bare 502 can come from a proxy that could not reach the server.
  // To the person that is a network failure, so it gets the network message and a retry.
  if (status === 502) {
    return { error: new InferServerError(`Inference server 502: ${message}`, 'network', status), retry: true }
  }
  return {
    error: new InferServerError(`Inference server returned ${status}: ${message}`, 'http', status),
    retry: false,
  }
}

export async function inferViaServer(imageBlob: Blob, profile: CaptureProfile = 'home'): Promise<RawDetection[]> {
  try {
    return await postForDetections(imageBlob, profile)
  } catch (error) {
    // An app's pages come out of the app itself, so with no Scan server saved it was the app that was asked, and
    // what came back says less than that. A shell run against a dev server gets its answer and never lands here.
    if (isNativeShell() && !apiBase()) throw new InferServerError('No Scan server is set on this device', 'no-server')
    throw error
  }
}

async function postForDetections(imageBlob: Blob, profile: CaptureProfile): Promise<RawDetection[]> {
  const form = new FormData()
  form.append('image', imageBlob, 'capture.jpg')
  // Keep the original wire format for the default. The server validates the other built-in names.
  if (profile !== 'home') form.append('profile', profile)

  // A settings change during backoff must never redirect an earlier photo to a new server.
  const destination = apiUrl('/infer')
  let retriedBusy = false
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (staticScanSite() || appHasNoServer()) throw new InferServerError('No Scan server here', 'no-server')
    if (apiUrl('/infer') !== destination) throw new InferServerError('Scan server changed', 'unavailable')
    let failure: ReturnType<typeof classifyHttpError>

    try {
      const response = await fetch(destination, {
        redirect: 'error',
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })

      if (response.ok) {
        const json = (await response.json()) as unknown
        if (Array.isArray(json)) return normalizeDetections(json)

        // Some responses wrap in { detections: [...] }
        if (typeof json === 'object' && json !== null && 'detections' in json) {
          const { detections } = json as { detections: unknown }
          if (Array.isArray(detections)) return normalizeDetections(detections)
        }

        // Fallback: try parsing as raw text
        if (typeof json === 'string') return parseDetections(json)

        return []
      }

      failure = classifyHttpError(response.status, await response.text(), response.headers.get('Retry-After'))
    } catch (err) {
      if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        // AbortSignal.timeout fired before the server answered
        failure = { error: new InferServerError('Inference request timed out', 'timeout'), retry: true }
      } else if (err instanceof TypeError) {
        // fetch network failure (server unreachable, connection dropped)
        failure = { error: new InferServerError(`Inference network error: ${err.message}`, 'network'), retry: true }
      } else {
        throw err
      }
    }

    if (!failure.retry || attempt === MAX_ATTEMPTS - 1) throw failure.error

    // A busy pool gets at most one retry inside the existing total attempt budget.
    if (failure.busyDelayMs !== undefined) {
      if (retriedBusy) throw failure.error
      retriedBusy = true
    }
    const delay = failure.busyDelayMs ?? (800 * 2 ** attempt + Math.random() * 400)
    await new Promise((resolve) => setTimeout(resolve, delay))
  }

  // Unreachable — the loop always returns or throws
  throw new InferServerError('Inference server unavailable', 'unavailable')
}
