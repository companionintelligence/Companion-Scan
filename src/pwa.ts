import { SW_SYNC_TAG } from './shared/storage-keys'
import { forgetFramesFromBeforeLaunch } from './capture/held-frames.ts'
import { whenPageLoaded } from './shared/page-load'
import { keepFilesStillLoading, keepFirstVisitFiles, keepRoomForFirstVisitFiles } from './shared/first-visit-files.ts'
import { showQueueNotice, type QueueMessage } from './ui/queue-notice.ts'

export function registerPWA(options: { flushQueue?: boolean, withoutWorker?: () => void } = {}): void {
  // Only a page that owns the scan store flushes the offline queue. A read-only
  // scanner tab passes flushQueue: false, so it cannot resend a writer's uploads.
  const flushQueue = options.flushQueue !== false
  // The native shell is built with VITE_DISABLE_PWA set; see pwaSwitch() in vite.config.ts.
  if (import.meta.env.VITE_DISABLE_PWA) return
  if (typeof window === 'undefined') return
  // With no worker nothing else would send a queued upload, so `withoutWorker` lets the page run the queue itself:
  // no support, a page that is not secure, or a registration that failed (a self-signed certificate is enough).
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    options.withoutWorker?.()
    return
  }

  // A page no worker serves names its files to the worker later from its Resource Timing entries, so none may be dropped
  // before then (src/shared/first-visit-files.ts).
  if (!navigator.serviceWorker.controller) keepRoomForFirstVisitFiles()

  // A worker an earlier visit registered may still run the queue.
  const checkFallback = () => {
    void navigator.serviceWorker.getRegistration().catch(() => undefined).then((existing) => {
      if (!existing) options.withoutWorker?.()
    })
  }

  // Not a bare 'load' listener: the scanner awaits its writer-role check before it calls this, so the
  // page may already have loaded, and a listener added after `load` never runs (see shared/page-load.ts).
  whenPageLoaded(window, document, () => {
    // Read before the worker can take the page over: none served a first visit, so none kept the files it fetched.
    const unserved = !navigator.serviceWorker.controller
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then((registration) => {
        // Some browsers resolve with no registration when workers are blocked.
        // Check before installing any listeners that would run on reconnect.
        if (!registration) return checkFallback()
        // Once the worker is active, it is told those files (src/shared/first-visit-files.ts). Home then opens offline.
        // `ready` settles as the worker starts to activate. It takes the page over only once its activate handler has
        // run, so a file fetched in between passed through no worker. The page tells it again once it is in charge.
        // A file asked for before then and still loading has no entry yet, so each of those is named as it ends.
        // A page it never takes over (a hard reload) has only the first.
        if (unserved) {
          const tell = () => {
            void navigator.serviceWorker.ready.then((ready) => keepFirstVisitFiles(ready.active)).catch(() => {})
          }
          tell()
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            tell()
            keepFilesStillLoading(navigator.serviceWorker.controller)
          }, { once: true })
        }
        const flush = () => {
          const syncRegistration = registration as ServiceWorkerRegistration & {
            sync?: { register(tag: string): Promise<void> }
          }
          const worker = registration.active
          // The camera frames an earlier build queued are deleted first, by this page: the worker in charge may still be
          // that build's, which would send them. (This runs once a page, and never throws.)
          void forgetFramesFromBeforeLaunch().then(() => {
            ;(registration.active ?? worker)?.postMessage({ type: 'flushQueue' })
            syncRegistration.sync?.register(SW_SYNC_TAG).catch(() => {
              // Background Sync is not available in every browser, especially iOS.
            })
          })
        }
        if (flushQueue) {
          window.addEventListener('online', flush)
          flush()
        }
      })
      .catch((error) => {
        console.warn('[pwa] Service worker registration failed:', error)
        checkFallback()
      })
  })

  // registerPWA() runs in two documents — scanner (index.html) and the editor (viewer.html, via
  // src/viewer.ts) — and only the scanner has #autosave-status and #status-text, so showQueueNotice()
  // writes what a document has and nothing else. Its words are the ones the page's own queue uses in a
  // native shell (src/page-upload-queue.ts), so the two cannot drift (FN-011), and the status line is
  // written through its hold (FN-010).
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as QueueMessage | undefined
    if (!data?.type) return
    showQueueNotice(data)
  })
}
