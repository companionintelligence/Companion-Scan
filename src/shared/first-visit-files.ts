/**
 * The bundle's files a page fetched before any service worker served it. On a first visit the worker is registered once
 * the page has loaded (src/pwa.ts), so none of the files that page fetched passed through it. Its cache kept only the app
 * shell it precaches. With the browser's own cache gone too, the next visit opened offline had no code to draw Home. The
 * page sends the worker these files' addresses and public/sw.js keeps each one (`keepFiles` there).
 */

/** The message public/sw.js answers by keeping the files it names. Mirrors the literal there. */
export const KEEP_FILES_MESSAGE = 'keepFiles'

/** Where Vite writes the bundle's hashed files: each address holds one version of a file for good. */
export const BUNDLE_PATH_PREFIX = '/assets/'

/**
 * The Resource Timing entries a page keeps. A browser keeps 250 by default and drops every later one. A first visit that
 * draws thumbnails, map tiles or a scan can fetch more than that before the worker is active. A bundle file fetched
 * after the 250th would never be named to the worker.
 */
export const RESOURCE_TIMING_ROOM = 5000

/** Makes room for every file this page fetches in its Resource Timing entries (RESOURCE_TIMING_ROOM). */
export function keepRoomForFirstVisitFiles(entries: Partial<Pick<Performance, 'setResourceTimingBufferSize'>> = performance): void {
  entries.setResourceTimingBufferSize?.(RESOURCE_TIMING_ROOM)
}

/** The bundle's files on `origin` among `addresses` (the page's Resource Timing entries), each once, in order. */
export function bundleFiles(addresses: Iterable<string>, origin: string): string[] {
  const files = new Set<string>()
  for (const address of addresses) {
    let url: URL
    try {
      url = new URL(address)
    } catch {
      continue
    }
    if (url.origin !== origin || !url.pathname.startsWith(BUNDLE_PATH_PREFIX)) continue
    url.hash = ''
    files.add(url.href)
  }
  return [...files]
}

/** Asks `worker` to keep the bundle's files this page fetched. Nothing to send, or no worker: nothing is sent. */
export function keepFirstVisitFiles(
  worker: Pick<ServiceWorker, 'postMessage'> | null | undefined,
  entries: Pick<Performance, 'getEntriesByType'> = performance,
  origin = location.origin,
): void {
  const urls = bundleFiles(entries.getEntriesByType('resource').map((entry) => entry.name), origin)
  if (worker && urls.length > 0) worker.postMessage({ type: KEEP_FILES_MESSAGE, urls })
}
