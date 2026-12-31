/**
 * The service worker's queued-offline response contract.
 *
 * When the network is unreachable, `public/sw.js` does not fail a queueable
 * write — it stores the request in the offline queue and synthesizes a
 * response so the page can carry on. That response is `202 Accepted`, and 202
 * is inside the 2xx range, so `resp.ok` is **true** for it.
 *
 * Every caller in this app checked exactly `resp.ok`, and a grep for `202` or
 * `queuedOffline` across `src/` returned nothing — so a request that had only
 * been *queued* was read as *delivered*, everywhere:
 *
 *   - `KeyframeStreamer` counted queued frames as sent and never set
 *     `_offlineUntil`, so the offline path switched off its own backpressure
 *     and kept encoding a full-resolution JPEG every 1.2 s into an
 *     ever-growing IndexedDB queue.
 *   - `exportToGLB`'s uploader took the success branch and destructured a
 *     `filename` that isn't in a queued response, so an upload that queued
 *     perfectly well was reported to the user as a failed server sync.
 *   - `KeyframeStreamer.start()` accepted a queued `POST /sessions`, read
 *     `sessionId` as `undefined`, and reported "streaming" while discarding
 *     every frame it then encoded.
 *
 * The service worker has always set the header below (`sw.js`, in
 * `networkOrQueue()`); nothing read it. This module is the one declaration of
 * that contract, per ADR 0001. `public/sw.js` is a classic script and cannot
 * import it, so it keeps its own literal plus a pointer comment, and
 * `sync.test.ts` asserts the two have not drifted — the same arrangement used
 * for the cache name, queue DB name, and Background Sync tag in
 * `./storage-keys.ts`.
 */

/**
 * Response header the service worker sets, with the value `'1'`, when it has
 * queued a write instead of delivering it. Must stay byte-identical to the
 * literal in `public/sw.js`.
 */
export const QUEUED_OFFLINE_HEADER = 'X-Companion-Queued-Offline'

/**
 * Request header that asks the service worker not to queue this write. With the value `'1'` the
 * worker lets the request through as an ordinary fetch, so offline it fails at once instead of
 * answering 202 and replaying later. Must stay byte-identical to the literal in `public/sw.js`.
 *
 * For a write whose person is told "needs a connection" and is then free to try again: creating a
 * Place or an Area. A queued one would make the Place after they were told it was not made, and
 * the second try would make another. And for a write the page keeps and sends again itself: a Place's
 * frame, which waits in the page's own database, and the editor's edits and Place settings, which wait
 * in the editor. The worker's queue replays in the order things were queued and cannot replace a write,
 * so a second calibration or edit would be replayed after the first and lose to it, and each try would
 * queue one more copy.
 * A page sends it only where a worker can queue the request at all: same origin, with a controlling
 * worker (see `noQueueHeaders` in src/project/frame-sync.ts).
 */
export const NO_QUEUE_HEADER = 'X-Companion-No-Queue'

/**
 * True when this response came from the offline queue rather than the server.
 *
 * Treat it as "not delivered yet": the request is durably stored and will be
 * replayed when connectivity returns, but nothing has reached the server, so
 * no server-assigned value (a `sessionId`, a saved `filename`) exists to read.
 */
export function isQueuedOffline(resp: Response): boolean {
  return resp.headers.get(QUEUED_OFFLINE_HEADER) === '1'
}

/**
 * Whether a proxy in front of the Scan server gave this refusal and not the server. A Companion Hub's proxy answers 404
 * itself while the Scan app restarts (docs/operations/DEPLOY.md), and that says nothing about the write. The server says why
 * in JSON with every 404 it gives to a write these pages keep and send again, so a 404 or 405 without an `error` is a
 * proxy's, and the write is sent again as after a 502. `public/sw.js` keeps its own copy of the rule.
 */
export async function isProxyRefusal(resp: Response): Promise<boolean> {
  if (resp.status !== 404 && resp.status !== 405) return false
  const body = await resp.clone().json().catch(() => null) as { error?: unknown } | null
  return typeof body?.error !== 'string'
}

// ── Camera frames in the queue ──────────────────────────────────────────────

/** The message public/sw.js answers by removing every queued keyframe upload. Mirrors the literal there. */
export const DROP_QUEUED_KEYFRAMES_MESSAGE = 'dropQueuedKeyframes'

/**
 * How long a withdrawal waits for the worker to say how many it removed, in ms. Adopted, not measured (ADR 0005 rule 5):
 * the worker's work is a few small reads from its own database, and an older worker that does not know the message never
 * answers, so this is what a withdrawal costs there.
 */
const DROP_QUEUED_TIMEOUT_MS = 1500

/**
 * Tells the service worker to delete the keyframe uploads it is holding, and resolves with how many it removed.
 * Resolves null when no worker answers in time (no worker controls this page, or an older worker that does not know the
 * message).
 *
 * The queue takes no camera frame now (public/sw.js), but an earlier build's did, while the server could not be reached.
 * Such rows are removed on a withdrawal, and before the first flush of a page (src/pwa.ts), while that build's worker may
 * still be the one in charge.
 */
export async function dropQueuedKeyframeUploads(
  container: Pick<ServiceWorkerContainer, 'controller'> | undefined = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker,
  timeoutMs = DROP_QUEUED_TIMEOUT_MS,
): Promise<number | null> {
  const worker = container?.controller
  if (!worker || typeof MessageChannel === 'undefined') return null
  return await new Promise<number | null>((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => {
      channel.port1.close()
      resolve(null)
    }, timeoutMs)
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer)
      channel.port1.close()
      const count = (event.data as { count?: unknown } | null)?.count
      resolve(typeof count === 'number' ? count : null)
    }
    worker.postMessage({ type: DROP_QUEUED_KEYFRAMES_MESSAGE }, [channel.port2])
  })
}
