// NOTE: this is a classic (non-module) service worker, so it cannot import
// src/shared/storage-keys.ts. CACHE_VERSION, QUEUE_DB (below), and the
// 'companion-scan-flush' sync tag (self.addEventListener('sync', ...) and
// registerFlushSync() below) are hand-kept in sync with SW_CACHE_NAME,
// OFFLINE_QUEUE_DB_NAME, and SW_SYNC_TAG in that file; sync.test.ts
// (repo root) asserts they haven't drifted. Do not rename any of them —
// see CLAUDE.md's "Do not rename" registry.
const CACHE_VERSION = 'companion-scan-v3'
// The one stylesheet every page links. The pages are precached below, and a page with no stylesheet is the bare document, so it is
// precached with them. It is also the one file of the app that is the same address in every release (the bundle's files are hashed),
// so the fetch handler asks the network for it first, as it does for a page.
const STYLESHEET_PATH = '/styles/app.css'
const APP_SHELL = [
  '/',
  '/index.html',
  '/scanner.html',
  '/viewer.html',
  '/room-proposal.html',
  '/styles/room-proposal.css',
  '/room-compare.html',
  '/styles/room-compare.css',
  STYLESHEET_PATH,
  // The typeface the stylesheet's @font-face loads, so a page opened offline before any visit has fetched it is still
  // set in Manrope.
  '/fonts/manrope-latin-var.woff2',
  // The app's mark in Home's top bar.
  '/brand-mark.svg',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-web-192.png',
  '/icon-web-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/webxr.html',
  '/smoke.html',
  '/xr.js',
  '/xr-slam.js',
  // index.html loads it before the engine, so a scanner opened offline still keeps other origins out of the engine.
  '/engine-message-guard.js',
]

// BUILD_SCANNER_SHELL

// Every server path a page reads with GET. A path missing here falls through to
// staleWhileRevalidate, which answers from the cache first and only overwrites an
// entry on a 2xx, so one bad 200 is served for good.
const API_PREFIXES = [
  '/health',
  '/capabilities', // GET /capabilities?versions=0: the maps read their tile source from it, and a stale one would outlive a change
  '/memory',
  '/authenticate',
  '/project-locations',
  '/map-tiles', // the server's tile proxy: the browser's HTTP cache keeps its tiles for as long as it says, and this worker keeps none
  '/api/scan',
  '/capture',
  '/api/mcp', // whether agents are let in (Ask an AI, /agents.html): a cached answer would outlive the setting
  // CI-Portal's return after pairing (server/portal_pairing.ts): a page the server makes for one state, which says whether
  // that pairing landed. A copy kept would tell a later return that never reached the server it had.
  '/api/portal-registration',
  '/infer',
  '/upload-scan',
  '/upload-summary',
  '/process-scan',
  '/projects',
  '/worlds',
  '/scans',
  '/scan-locations',
  '/rtc-signal',
  '/sessions',
  '/jobs',
  '/events',
  '/client-logs',
]

// wave 05 ticket 0002 (docs/factory/05-on-device-inference/0002-browser-model-provisioning.md):
// src/inference/model-provisioning.ts fetches the ~2.2 GB LFM2.5-VL model
// files from here with resumable `Range` requests. Excluded from this
// worker's fetch handling entirely (not routed into staleWhileRevalidate,
// not added to any cache below) for two reasons: (1) the Cache API's
// `put()` rejects a 206 Partial Content response — every resumed chunk
// would throw — and (2) `cache.match()` doesn't distinguish a plain GET
// from a ranged one, so a stale whole-file hit could be served back for a
// request that asked for a specific byte range. Model requests fall through
// to the browser's normal networking untouched; model-provisioning.ts keeps
// its own verified copy in IndexedDB. Additive only, per CLAUDE.md's "Do not
// rename" — CACHE_VERSION and QUEUE_DB above are unchanged.
const MODEL_PATH_PREFIX = '/models/'
// Where Vite writes the bundle's hashed files. Mirrors BUNDLE_PATH_PREFIX in src/shared/first-visit-files.ts.
const BUNDLE_PATH_PREFIX = '/assets/'

// Mirrors OFFLINE_QUEUE_DB_NAME in src/shared/storage-keys.ts — see the
// note above CACHE_VERSION.
const QUEUE_DB = 'companion-scan-offline-queue'
const QUEUE_STORE = 'requests'
// Offline-queue bounds. Without these the queue grew without limit: autosave
// exports a full GLB 1.2s after every capture and auto-capture fires every
// 2.5s, so ten minutes offline meant hundreds of multi-MB bodies in IndexedDB.
// When that finally hit quota the write rejected inside networkOrQueue() and
// the page saw a bare network error with nothing to explain it.
//
// Eviction is one of the two things left that delete a queued write without an answer from the person (the other is the
// server refusing it for good). It is oldest-first and it is real data loss, so it is announced to
// clients rather than done quietly. Oldest-first is the right side to lose:
// repeated autosaves of a scan supersede each other, so the newest body is
// the one worth keeping.
//
// Oldest-first alone dropped the wrong thing. A Place write (the frame a
// calibration just made, a rename) is the oldest write of an offline session and
// every capture after it is one more autosaved scan, so about 22 captures pushed
// the calibration out first. Writes to /projects are therefore marked durable
// (see DURABLE_QUEUE_KINDS) and are evicted only when nothing else is left to.
//
// The bound is a count, not bytes. Measuring bytes means reading every
// queued body into memory to add them up, which is the allocation this cap
// exists to prevent; the item cap is deliberately low enough to stand in for
// it. See the ticket note in the PR for a size-indexed alternative.
const MAX_QUEUE_ITEMS = 24
// The age after which a row is asked about, not deleted (see STALLED_SUFFIX): the page puts the question to the person.
const MAX_QUEUE_AGE_MS = 24 * 60 * 60 * 1000
/** Failed replays before a request is set aside, kept, until the person answers for it. */
const MAX_FLUSH_ATTEMPTS = 5

/**
 * Statuses below 500 a later replay could still answer differently, so the
 * queued body is kept and the failure counted as an attempt (a sign-in
 * refusal is held instead, below).
 *
 * The flush used to delete on any status under 500, which meant an expired
 * world token (401), a token the client re-mints on its next load (403), a
 * request timeout (408) or a rate limit (429) permanently destroyed a scan the
 * user had been told was saved and would sync. Everything else under 500 is a
 * genuine rejection — replaying the same bytes gets the same answer — including
 * 413, which no retry can shrink. The one exception is a 404 or 405 that a proxy
 * gave (isProxyRefusal).
 */
const RETRIABLE_FLUSH_STATUSES = [401, 403, 408, 429]

/**
 * Whether a proxy in front of the Scan server gave this refusal and not the server. A Companion Hub's proxy answers 404
 * itself while the Scan app restarts, and that says nothing about the write. The server says why in JSON with every 404 it
 * gives to a write queued here, so a 404 or 405 without an `error` is a proxy's: it is counted as a 502 is. The same rule as
 * isProxyRefusal in src/shared/offline-queue.ts, which this classic script cannot import.
 */
async function isProxyRefusal(response) {
  if (response.status !== 404 && response.status !== 405) return false
  const body = await response.json().catch(() => null)
  return typeof body?.error !== 'string'
}

// Answers that mean the server wants a sign-in. Such a write is held, not given up on: it is not counted toward
// MAX_FLUSH_ATTEMPTS, it is kept for MAX_HELD_AGE_MS in place of MAX_QUEUE_AGE_MS, and a held scan upload is never
// dropped to make room (the new write is refused in its place). HELD_SUFFIX ends its id, so pruneQueue reads that from
// the keys, as it reads the kind. Only the sign-in holds a write: one carrying its own token is counted as before.
// src/page-upload-queue.ts runs the same rules, and tests/unit/node/wp-14-scanner-ui-page-queue.test.ts holds these
// equal to its constants.
const SIGN_IN_STATUSES = [401, 403]
const MAX_HELD_AGE_MS = 30 * 24 * 60 * 60 * 1000
const HELD_SUFFIX = '_held'
// Ends the id of a row that failed MAX_FLUSH_ATTEMPTS sends. Nothing is deleted for its age or its tries: such a row is
// kept, not sent again by itself, and the person is asked what to do with it (the page does: src/ui/queue-notice.ts). Only
// an answer of Delete removes it. Neither is a scan upload in that state dropped to make room.
const STALLED_SUFFIX = '_stalled'
const QUEUE_FULL_MESSAGE = 'Could not save this upload for later — the queue is full of scans waiting to be sent, and none is deleted until you say so.'

// The multipart field each object's photo travels in on a scan upload. Mirrors CROP_FIELD_PREFIX in src/shared/scan-crops.ts;
// tests/unit/server/sync.test.ts asserts the two agree.
const CROP_FIELD_PREFIX = 'crop:'

const QUEUEABLE_WRITE_PREFIXES = [
  '/upload-scan',
  '/sessions',
  '/worlds',
  '/projects',
  '/process-scan',
  '/upload-summary',
]

// What a queued write is, by the path it went to. The kind is written into the queue id
// (`<ms>-<kind>-<random>`), so pruneQueue can tell a Place change from a scan upload from the keys
// alone, without loading a body (see pruneQueue). An id made before kinds were recorded is
// `<ms>-<random>`: it reads as 'other' and is not durable, and it is still flushed like any other.
// The queue database, its store and its version are unchanged (CLAUDE.md, "Do not rename"): an older
// worker that still holds a queue opened at version 1 keeps working on a queue this one wrote to.
const QUEUE_KIND_PREFIXES = [
  ['/projects', 'place'],
  ['/upload-scan', 'scan'],
  ['/upload-summary', 'summary'],
  ['/sessions', 'session'],
  ['/worlds', 'world'],
  ['/process-scan', 'process'],
]

// How a kind reads in the notice that says it was dropped: [one, many].
// QUEUE_KIND_PREFIXES, QUEUE_KIND_NAMES, MAX_QUEUE_ITEMS, MAX_QUEUE_AGE_MS, MAX_FLUSH_ATTEMPTS and
// RETRIABLE_FLUSH_STATUSES are mirrored by src/page-upload-queue.ts, the same queue run by the page in a
// native shell, which has no worker. tests/unit/node/wp-14-scanner-ui-page-queue.test.ts holds them equal.
const QUEUE_KIND_NAMES = {
  place: ['Place change', 'Place changes'],
  scan: ['scan upload', 'scan uploads'],
  summary: ['scan summary', 'scan summaries'],
  session: ['camera session', 'camera sessions'],
  world: ['editor change', 'editor changes'],
  process: ['processing request', 'processing requests'],
  other: ['queued upload', 'queued uploads'],
}

// The kinds pruneQueue evicts last. Only a write to a Place qualifies: it carries the one reference
// a Place keeps (its frame), and a later scan upload does not supersede it.
const DURABLE_QUEUE_KINDS = ['place']

// A page that must be told "not now" when it is offline, rather than have a write kept and replayed
// later, sends this header with the value '1'. Two kinds of write do: creating a Place or an Area, where a
// queued write would make the Place after the person was told it was not made; and what the page keeps and
// sends again itself, a Place's frame (src/project/frame-sync.ts) and the editor's edits and Place settings
// (src/viewer/viewer.ts), so that a second calibration or edit replaces the first instead of both being
// replayed in the order they were queued, and the same write is not queued again each time the page
// retries. Mirrors NO_QUEUE_HEADER in
// src/shared/offline-queue.ts, and tests/unit/node/sw_offline_queue.test.ts asserts the two agree.
const NO_QUEUE_HEADER = 'X-Companion-No-Queue'

// The query parameters that carry a credential: a world's share token (`?token=`) above all, then the one-time values of a
// sign-in or a pairing. The cache keeps none of them. A page is kept under its address without them (pageCacheKey). Any
// other file asked for with one is left to the network. The cache outlives a sign-out and a cleared history, so a token
// kept there could be read by anyone using the same browser profile. These are TOKEN_PARAMETERS in server/wp-a-log.ts, the
// names redactTokens blanks in logged text, compared without case as it does; tests/unit/node/sw_offline_queue.test.ts holds
// the two equal.
const CREDENTIAL_PARAMETERS = ['access_token', 'token', 'code', 'state', 'session']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key !== CACHE_VERSION)
        .map((key) => caches.delete(key))))
      // A clean-up that fails must not keep this worker from taking over the open pages.
      .then(() => forgetCredentialEntries().catch(() => {}))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith(MODEL_PATH_PREFIX)) return  // see MODEL_PATH_PREFIX above

  if (request.method !== 'GET') {
    if (isQueueableWrite(request, url)) {
      event.respondWith(networkOrQueue(request))
    }
    return
  }
  if (isServerPath(url)) return

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, pageFallback(url.pathname)))
    return
  }

  // A cached copy of an address that holds a different file in each release is not known to be this release's, as a cached copy of
  // a hashed file is: the page is new from the network, and a stylesheet from last release would draw it wrong for a load.
  if (url.pathname === STYLESHEET_PATH) {
    event.respondWith(networkFirst(request, STYLESHEET_PATH))
    return
  }

  // Kept, the file would keep its credential in the cache with it. Today every file the app asks for with a token is on a
  // server path above, so this passes nothing new to the network.
  if (carriesCredential(url)) return

  event.respondWith(staleWhileRevalidate(request))
})

self.addEventListener('sync', (event) => {
  // 'companion-scan-flush' mirrors SW_SYNC_TAG in src/shared/storage-keys.ts
  // and src/pwa.ts's registration call — see the note above CACHE_VERSION.
  if (event.tag === 'companion-scan-flush') {
    event.waitUntil(flushQueuedRequests())
  }
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'flushQueue') {
    event.waitUntil?.(flushQueuedRequests())
  } else if (event.data?.type === 'keepFiles') {
    // Mirrors KEEP_FILES_MESSAGE in src/shared/first-visit-files.ts: the bundle's files a first visit fetched before this
    // worker served the page.
    event.waitUntil?.(keepFiles(event.data.urls))
  } else if (event.data?.type === 'dropQueuedKeyframes') {
    // Mirrors DROP_QUEUED_KEYFRAMES_MESSAGE in src/capture/keyframe-consent.ts. The page waits for the count on the
    // port it sends, and treats no answer as "this worker does not know the message".
    const reply = event.ports?.[0]
    event.waitUntil?.(dropQueuedKeyframes().then(
      (count) => reply?.postMessage({ count }),
      () => reply?.postMessage({ count: null }),
    ))
  }
})

/**
 * The precached page a page load gets offline when no copy of its own address is kept. `/editor` is the editor's address:
 * the server answers it, and `/editor/`, with viewer.html (rewriteEditorPath in server/wp-a-static.ts), so offline it is
 * the editor's copy too. Any other page is the scanner's.
 */
function pageFallback(pathname) {
  if (pathname.endsWith('/viewer.html') || pathname === '/editor' || pathname === '/editor/') return '/viewer.html'
  if (pathname === '/room-proposal.html' || pathname === '/room-proposal') return '/room-proposal.html'
  if (pathname === '/room-compare.html' || pathname === '/room-compare') return '/room-compare.html'
  if (pathname.endsWith('/webxr.html')) return '/webxr.html'
  return '/index.html'
}

async function networkFirst(request, fallbackPath) {
  const cache = await caches.open(CACHE_VERSION)
  const key = pageCacheKey(request.url)
  try {
    const response = await fetch(request)
    if (response.ok) cache.put(key, withoutAddress(response.clone()))
    return response
  } catch {
    const saved = (await cache.match(key)) ?? (await cache.match(fallbackPath))
    if (!saved) return Response.error()
    // Static hosts redirect /index.html to /. The final response from that
    // redirect cannot be returned as-is for a manual-redirect navigation.
    return saved.redirected ? withoutAddress(saved) : saved
  }
}

/** True for a path under API_PREFIXES, which the worker leaves to the network and keeps nothing of. */
function isServerPath(url) {
  return API_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
}

/** True when the URL's query has one of CREDENTIAL_PARAMETERS. */
function carriesCredential(url) {
  return [...url.searchParams.keys()].some((name) => CREDENTIAL_PARAMETERS.includes(name.toLowerCase()))
}

/**
 * The address a page is kept and found under: its own, without its CREDENTIAL_PARAMETERS and without a fragment (the
 * sign-in QR page carries its one-time invite in one, /pair.html#<invite>). The page still loads with its whole address and
 * reads its token from that. A page is the same file whatever its token, so an offline load of a share link finds the copy
 * kept by any earlier load of that page. A query with nothing to take out is left exactly as written.
 */
function pageCacheKey(href) {
  const url = new URL(href)
  url.hash = ''
  for (const name of [...url.searchParams.keys()]) {
    if (CREDENTIAL_PARAMETERS.includes(name.toLowerCase())) url.searchParams.delete(name)
  }
  return url.href
}

/**
 * A copy of a response that has no address of its own. The cache keeps the address a response came from beside it (it is
 * the `url` of the copy read back), so a page kept under pageCacheKey would otherwise still hold the token in its URL.
 */
function withoutAddress(response) {
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

/**
 * Deletes the entries an earlier worker kept under an address with a credential or a fragment in it. Those workers kept a
 * page under its whole address, so every share link opened in this browser left its token in the cache (and the sign-in QR
 * page its one-time invite). A page among them that this worker answers is put back under pageCacheKey, without its
 * address, unless a copy is kept there already, so it still opens offline. Anything else is only deleted: a file that is
 * not a page, and a page under a server path, which an earlier worker kept before the path was added to API_PREFIXES.
 */
async function forgetCredentialEntries() {
  const cache = await caches.open(CACHE_VERSION)
  for (const request of await cache.keys()) {
    const key = pageCacheKey(request.url)
    if (key === request.url) continue
    // A damaged response may still have a readable key. Remove that key even when the offline page cannot be
    // recovered, then keep processing the other entries if this entry cannot be deleted or rewritten.
    try {
      let response
      try {
        response = await cache.match(request)
      } finally {
        await cache.delete(request)
      }
      const page = response?.headers.get('Content-Type')?.startsWith('text/html') && !isServerPath(new URL(key))
      if (page && !(await cache.match(key))) await cache.put(key, withoutAddress(response))
    } catch {
      // On to the next entry.
    }
  }
}

/**
 * Keeps the bundle's files a page fetched before this worker served it (src/shared/first-visit-files.ts), as
 * staleWhileRevalidate keeps one it answers. Only a hashed file of the bundle on this origin, with no credential in its
 * address and not kept yet in a copy the page's request matches. The browser's own cache answers most of these fetches:
 * the page has just made them.
 */
async function keepFiles(urls) {
  if (!Array.isArray(urls)) return
  const cache = await caches.open(CACHE_VERSION)
  await Promise.all(urls.map(async (address) => {
    if (typeof address !== 'string') return
    let url
    try {
      url = new URL(address, self.location.origin)
    } catch {
      return
    }
    if (url.origin !== self.location.origin || !url.pathname.startsWith(BUNDLE_PATH_PREFIX) || carriesCredential(url)) return
    url.hash = ''
    // A first visit names its files twice (src/pwa.ts): as the worker activates and once it is in charge. A file the first
    // message is still fetching is not fetched again for the second.
    if (filesBeingKept.has(url.href)) return
    filesBeingKept.add(url.href)
    try {
      await keepFile(cache, url.href)
    } finally {
      filesBeingKept.delete(url.href)
    }
  }))
}

/** The addresses keepFiles is fetching now. */
const filesBeingKept = new Set()

async function keepFile(cache, href) {
  // Install keeps the scanner's entry files as the server answered them (BUILD_SCANNER_SHELL), so a copy there can still
  // carry `Vary: Origin`. That copy never matches the page's request (below). It is kept again without it, from itself.
  const kept = await cache.match(href)
  if (kept && !kept.headers.has('Vary')) return
  const response = kept ?? await fetch(href).catch(() => null)
  if (!response?.ok) return
  // A login in front of the app (a Companion Hub's) can answer with its own page after a redirect. A bundle file is
  // never a page. One kept under the file's address would be answered from the cache first on every later load.
  if (response.redirected || response.headers.get('Content-Type')?.startsWith('text/html')) return
  // The page asks for a bundle file with an Origin header, which this fetch does not send. A Scan server answers with
  // `Vary: Origin`, so a copy kept with that header would never match the page's request. The file is the same for both.
  const headers = new Headers(response.headers)
  headers.delete('Vary')
  const body = await response.blob().catch(() => null)
  if (body) await cache.put(href, new Response(body, { status: response.status, statusText: response.statusText, headers })).catch(() => {})
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_VERSION)
  const cached = await cache.match(request)
  const fresh = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone())
    return response
  }).catch(() => null)

  return cached ?? (await fresh) ?? Response.error()
}

function isQueueableWrite(request, url) {
  if (!['POST', 'PUT', 'PATCH'].includes(request.method)) return false
  if (url.pathname === '/infer') return false
  // A question is private and applies only to the scene on screen at send time.
  if (url.pathname === '/capture/ask' || /^\/worlds\/[^/]+\/ask$/.test(url.pathname)) return false
  if (request.headers.get(NO_QUEUE_HEADER) === '1') return false
  // A camera frame is never queued, whatever the page's build asks: a queue sends from a worker, after the app may
  // have been closed. The page keeps frames itself, for its own run (src/capture/held-frames.ts).
  if (isKeyframeUpload(request)) return false
  // Nor a Place's reference photo: a photograph of the inside of a home, which the page keeps itself, for the run of the app
  // that took it (src/project/frame-sync.ts). A queue sends from a worker, after the app may have been closed and opened again.
  if (isReferencePhotoUpload(request)) return false
  return QUEUEABLE_WRITE_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
}

async function networkOrQueue(request) {
  try {
    return await fetch(request.clone())
  } catch {
    let queueId
    try {
      queueId = await queueRequest(request)
    } catch (error) {
      // Storage refused the write — quota, a broken IndexedDB, or a queue full of scans waiting for sign-in.
      // Letting this reject would reject event.respondWith() too, and the page would see a bare network error
      // indistinguishable from being offline, having in fact just lost the scan. 507 is not 2xx and carries no
      // queued header, so every caller reads it as the failure it is.
      const full = error?.name === 'QueueFullError'
      const message = full ? QUEUE_FULL_MESSAGE : 'Could not save this upload for later — device storage is full.'
      await notifyClients({
        type: 'offline-queue-failed',
        url: request.url,
        message,
        ...(full ? { reason: 'queue-full' } : {}),
      })
      return new Response(JSON.stringify({
        ok: false,
        queuedOffline: false,
        error: 'queue-write-failed',
        message,
        detail: error instanceof Error ? error.message : String(error),
      }), { status: 507, headers: { 'Content-Type': 'application/json' } })
    }
    await registerFlushSync()
    // `kind` names what was queued, so the page can say so (src/ui/queue-notice.ts): a keyframe or a Place
    // change is not "a scan queued for sync". It is also the middle part of queueId, which a page reads
    // from a worker that predates this field.
    await notifyClients({
      type: 'offline-queued',
      queueId,
      url: request.url,
      method: request.method,
      kind: queueKindOfPath(new URL(request.url).pathname),
    })
    return new Response(JSON.stringify({
      ok: false,
      queuedOffline: true,
      queueId,
      message: 'Saved offline and will retry when the network returns.',
    }), {
      status: 202,
      // 'X-Companion-Queued-Offline' mirrors QUEUED_OFFLINE_HEADER in
      // src/shared/offline-queue.ts. It is the ONLY thing that distinguishes a
      // queued write from a delivered one: this response is 202, so resp.ok is
      // true for it. sync.test.ts asserts the two literals agree.
      headers: { 'Content-Type': 'application/json', 'X-Companion-Queued-Offline': '1' },
    })
  }
}

async function queueRequest(request) {
  const kind = queueKindOfPath(new URL(request.url).pathname)
  const id = `${Date.now()}-${kind}-${Math.random().toString(36).slice(2)}`
  let body = await request.clone().arrayBuffer()
  let headers = Array.from(request.headers.entries())
    .filter(([name]) => !['content-length', 'host'].includes(name.toLowerCase()))
  // The object photos of a scan that has to wait are not kept with it: they would outlive the run of the app that took them,
  // and a worker may send them with no page open. The scan, its objects and their positions are all kept.
  let withoutPictures = false
  if (kind === 'scan') {
    const stripped = await withoutObjectPhotos(body, request.headers.get('content-type'))
    if (stripped) {
      if (stripped.removed > 0) {
        body = stripped.body
        headers = [...headers.filter(([name]) => name.toLowerCase() !== 'content-type'), ['content-type', stripped.contentType]]
      }
      withoutPictures = true
    }
  }
  const db = await openQueueDb()
  try {
    await pruneQueue(db)
    await idbPut(db, {
      id,
      url: request.url,
      method: request.method,
      headers,
      body,
      createdAt: Date.now(),
      attempts: 0,
      ...(withoutPictures ? { withoutPictures: true } : {}),
    })
  } finally {
    db.close()
  }
  return id
}

/** The kind of write a path is: see QUEUE_KIND_PREFIXES. */
function queueKindOfPath(pathname) {
  for (const [prefix, kind] of QUEUE_KIND_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return kind
  }
  return 'other'
}

/**
 * The kind recorded in a queue id. Ids are `<ms>-<kind>-<random>`; one made before kinds were
 * recorded is `<ms>-<random>` and is 'other', as is any id whose middle part is not a kind.
 */
function queueKindOfId(id) {
  const parts = String(id).split('-')
  const kind = parts.length === 3 ? parts[1] : 'other'
  return Object.prototype.hasOwnProperty.call(QUEUE_KIND_NAMES, kind) ? kind : 'other'
}

function isDurableQueueId(id) {
  return DURABLE_QUEUE_KINDS.includes(queueKindOfId(id))
}

/** "2 scan uploads and 1 Place change", for the notice that names what was dropped. */
function describeQueueKinds(keys) {
  const counts = new Map()
  for (const key of keys) {
    const kind = queueKindOfId(key)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const parts = [...counts].map(([kind, count]) => `${count} ${QUEUE_KIND_NAMES[kind][count === 1 ? 0 : 1]}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
}

function isHeldQueueId(id) {
  return String(id).endsWith(HELD_SUFFIX)
}

function isStalledQueueId(id) {
  return String(id).endsWith(STALLED_SUFFIX)
}

/**
 * The ids the person must answer for: a row older than its bound (a day, or MAX_HELD_AGE_MS once held), or one that failed
 * MAX_FLUSH_ATTEMPTS sends. Read from the ids alone. A row that is merely old is still sent whenever the queue is flushed
 * and the server takes it. src/page-upload-queue.ts `overdueQueueIds` is the same rule.
 */
function overdueQueueIds(ids, now) {
  return ids.filter((id) => {
    if (isStalledQueueId(id)) return true
    const createdAt = Number(String(id).split('-')[0])
    return Number.isFinite(createdAt) && now - createdAt > (isHeldQueueId(id) ? MAX_HELD_AGE_MS : MAX_QUEUE_AGE_MS)
  }).sort()
}

/** A scan upload waiting on the person (held for a sign-in, or overdue): never dropped to make room. */
function isKeptForPerson(id, now) {
  return queueKindOfId(id) === 'scan' && (isHeldQueueId(id) || overdueQueueIds([id], now).length > 0)
}

/** The id a row is kept under once held: its own time and random part, so it keeps its place in the order. */
function heldQueueId(id, url) {
  if (isHeldQueueId(id)) return id
  const parts = String(id).split('-')
  return `${parts[0]}-${queueKindOfPath(new URL(url).pathname)}-${parts[parts.length - 1]}${HELD_SUFFIX}`
}

/**
 * Whether a write is refused on the page's sign-in. One carrying its own Authorization is refused on that. So is a write
 * to one world (/worlds/<slug>/…): the server's sign-in guard covers /worlds alone (server/main.ts), and a world's writes
 * need that world's token, so their refusal says nothing about the other writes. A `?token=` on any other write changes
 * nothing: the server takes a token in the address for reading only, and the sign-in decides.
 */
function reliesOnSignIn(item) {
  if ((item.headers ?? []).some(([name]) => name.toLowerCase() === 'authorization')) return false
  try {
    return !new URL(item.url).pathname.startsWith('/worlds/')
  } catch {
    return true
  }
}

/**
 * Make room for the request about to be written: over the item cap, the oldest go first. Nothing is dropped for its age.
 *
 * Reads keys only. Ids are `${Date.now()}-${kind}-${random}`, with HELD_SUFFIX once held, so they sort
 * chronologically and carry their own timestamp, kind and hold, which means age, order and durability come
 * for free without deserializing a single body. Loading the bodies to decide what to evict would allocate
 * exactly the memory the cap is here to avoid, and that is what the cap is: a count that stands in for bytes.
 *
 * Over the cap, writes that are not durable go first, oldest first, and a durable write (a Place
 * change) goes only when nothing else is left. A scan upload that is held, overdue or stalled does not go at all:
 * with nothing else to drop, the new write is refused (a QueueFullError). The notice names what was dropped by kind for
 * the person, and by id for the page that wrote it: the editor gives a note's words back (src/viewer/notes-not-sent.ts).
 */
async function pruneQueue(db) {
  const keys = await idbGetAllKeys(db)
  const now = Date.now()

  // Leave room for the request about to be written.
  const overflow = keys.length - (MAX_QUEUE_ITEMS - 1)
  const evictable = keys.filter((key) => !isKeptForPerson(key, now))
  const full = overflow > evictable.length
  const evicted = overflow > 0 && !full
    ? [...evictable.filter((key) => !isDurableQueueId(key)), ...evictable.filter(isDurableQueueId)].slice(0, overflow)
    : []

  for (const key of evicted) await idbDelete(db, key)

  if (evicted.length > 0) {
    await notifyClients({
      type: 'offline-dropped',
      count: evicted.length,
      expired: 0,
      evicted: evicted.length,
      ids: evicted,
      message: `Dropped ${describeQueueKinds(evicted)} — the offline queue is full.`,
    })
  }
  // Something that was waiting has gone, so what the pages say about it is out of date.
  // A notice that fails must not refuse the write about to be stored.
  if (evicted.some(isHeldQueueId)) await notifyHeld(db, false).catch(() => {})
  if (full) {
    const error = new Error(QUEUE_FULL_MESSAGE)
    error.name = 'QueueFullError'
    throw error
  }
  await notifyOverdue(db).catch(() => {})
  return evicted.length
}

/**
 * Tells the pages what waits for the person's answer, for the question they ask (src/ui/queue-notice.ts). From the keys,
 * so no body is read. Silent while nothing did and nothing does.
 */
let toldOverdue = false
async function notifyOverdue(db) {
  const ids = overdueQueueIds(await idbGetAllKeys(db), Date.now())
  if (ids.length === 0 && !toldOverdue) return
  toldOverdue = ids.length > 0
  await notifyClients({ type: 'offline-overdue', ids, count: ids.length, what: ids.length > 0 ? describeQueueKinds(ids) : '' })
}

/** Held autosaves of the same scan, older than the one just held: it takes their place. An export the person made stays. */
async function dropOlderAutosaves(db, held) {
  if (!held.scanKey) return
  for (const key of await idbGetAllKeys(db)) {
    if (!(key < held.id) || !isHeldQueueId(key) || queueKindOfId(key) !== 'scan') continue
    const row = await idbGet(db, key)
    if (row?.autoSaved && row.scanKey === held.scanKey) await idbDelete(db, key)
  }
}

/**
 * Keeps a row the server refused for sign-in, under its held id, and only while it is still there: a row dropped
 * meanwhile (pruneQueue, a newer autosave) is not written back. False when it has gone, or could not be rewritten:
 * it then stays as it was, for the next pass, and no attempt is counted against it.
 */
async function holdForSignIn(db, item, lastError) {
  const id = heldQueueId(item.id, item.url)
  try {
    const held = await idbModify(db, item.id, (row) => ({ ...row, id, lastError }))
    if (!held) return false
    await dropOlderAutosaves(db, held)
    return true
  } catch {
    return false
  }
}

/** Tells the pages what is held, for their banner. From the keys, so no body is read. */
async function notifyHeld(db, added) {
  const keys = (await idbGetAllKeys(db)).filter(isHeldQueueId)
  await notifyClients({
    type: 'offline-held',
    count: keys.length,
    scans: keys.filter((key) => queueKindOfId(key) === 'scan').length,
    what: keys.length > 0 ? describeQueueKinds(keys) : '',
    here: keys.length,
    elsewhere: [],
    added,
  })
}

/**
 * Serializes flushes. Both the `sync` event and the `flushQueue` message can
 * fire for the same reconnect — src/pwa.ts sends the message and registers the
 * sync on every `online` event and on load — and two concurrent passes read
 * the same rows and replay the same request twice, uploading a scan twice.
 */
let flushInFlight = null

function flushQueuedRequests() {
  flushInFlight ??= runQueueFlush().finally(() => { flushInFlight = null })
  return flushInFlight
}

async function runQueueFlush() {
  const db = await openQueueDb()
  const items = await idbGetAll(db)
  // The origins that refused the sign-in during this pass: what else relies on it is held without being sent.
  const refused = new Set()
  let holding = false // this pass saw a held write or made one, so the pages are told what waits
  let added = false
  let frames = 0 // camera frames an earlier build queued here, deleted unsent
  for (const item of items) {
    // Failed its tries: it waits for the person's answer, and is not sent again until it has one.
    if (isStalledQueueId(item.id)) continue
    // A camera frame, or the request that opened a session for some: this queue sends neither (see isQueueableWrite),
    // so one found here is an earlier build's, and from before the app was last opened.
    if (isKeyframeUpload(item)) {
      await idbDelete(db, item.id)
      holding ||= isHeldQueueId(item.id)
      if (new URL(item.url).pathname !== '/sessions') frames++
      continue
    }
    // A reference photo an earlier build queued, deleted unsent too: the page still holds the picture, and sends it only
    // if the app has not been opened again since (src/project/frame-sync.ts).
    if (isReferencePhotoUpload(item)) {
      await idbDelete(db, item.id)
      holding ||= isHeldQueueId(item.id)
      continue
    }
    const waiting = isHeldQueueId(item.id)
    const signIn = reliesOnSignIn(item)
    holding ||= waiting
    if (signIn && refused.size > 0 && refused.has(new URL(item.url).origin)) {
      if (!waiting && await holdForSignIn(db, item, '401')) holding = added = true
      continue
    }
    // A scan upload an earlier build stored with its object photos is sent without them.
    // The row as it is stored now is the one counted against and written back on a failure.
    Object.assign(item, await takeOutPhotos(db, item))
    let response
    try {
      response = await fetch(item.url, {
        method: item.method,
        headers: new Headers(item.headers),
        body: item.body,
      })
    } catch {
      // Still offline, or the server is not answering: this pass ends, and nothing is counted against the rest, as in
      // src/page-upload-queue.ts. The network being down says nothing about the request.
      break
    }
    try {
      if (response.ok) {
        await idbDelete(db, item.id)
        await notifyClients({ type: 'offline-flushed', queueId: item.id, ok: true, status: response.status })
      } else if (signIn && SIGN_IN_STATUSES.includes(response.status)) {
        // A 401 is the session's: the rest would hear it too. A 403 may be about this write alone.
        if (response.status === 401) refused.add(new URL(item.url).origin)
        if (await holdForSignIn(db, item, `${response.status}`)) {
          holding = true
          added ||= !waiting
        }
      } else if (response.status >= 500 || RETRIABLE_FLUSH_STATUSES.includes(response.status) || await isProxyRefusal(response)) {
        // A held write is not counted: it is kept until it is sent, or refused for good, or the person answers for it.
        if (!waiting) await recordFailedAttempt(db, item, `${response.status}`)
      } else {
        // Permanent, so the body does go — but under its own message type.
        // 'offline-flushed' reads as a delivered upload everywhere it lands, so
        // reporting a dropped body through it is indistinguishable from success;
        // this notice is the only sign the user gets that the scan is gone.
        await idbDelete(db, item.id)
        await notifyClients({
          type: 'offline-rejected',
          queueId: item.id,
          url: item.url,
          status: response.status,
          message: response.status === 413
            ? 'A queued upload was too large for the server and could not be saved.'
            : `The server rejected a queued upload (${response.status}) — it could not be saved.`,
        })
      }
    } catch (error) {
      if (!waiting) await recordFailedAttempt(db, item, error instanceof Error ? error.message : String(error))
    }
  }
  if (frames > 0) {
    await notifyClients({ type: 'frames-dropped', message: `Deleted ${frames} camera ${frames === 1 ? 'frame' : 'frames'} not sent before the app closed.` })
  }
  if (holding) await notifyHeld(db, added)
  await notifyOverdue(db).catch(() => {})
  db.close()
}

/** Whether a queued request is a camera frame (POST /sessions/<id>/keyframes) or the request that opens a session for them. */
function isKeyframeUpload(item) {
  if (item?.method !== 'POST') return false
  let path
  try {
    path = new URL(item.url).pathname
  } catch {
    return false
  }
  return path === '/sessions' || /^\/sessions\/[^/]+\/keyframes$/.test(path)
}

/**
 * A scan upload's body without its object photos (the `crop:<objectId>` parts), the Content-Type that names its new boundary,
 * and how many photos were taken out; with none to take out they come back as they were. Null when the body cannot be read as
 * the multipart form it says it is: the row is then left as it is. src/shared/queued-pictures.ts `withoutObjectPhotos` is the
 * same rule, and the tests hold the two to the same answers.
 */
async function withoutObjectPhotos(body, contentType) {
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) return null
  try {
    const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData()
    const photos = new Set([...form.keys()].filter((name) => name.startsWith(CROP_FIELD_PREFIX)))
    if (photos.size === 0) return { body, contentType, removed: 0 }
    let removed = 0
    for (const name of photos) {
      removed += form.getAll(name).length
      form.delete(name)
    }
    const out = new Response(form)
    const next = out.headers.get('Content-Type')
    if (!next) return null
    return { body: await out.arrayBuffer(), contentType: next, removed }
  } catch {
    return null
  }
}

/**
 * Takes the object photos out of a stored scan upload that still has them (a row an earlier build stored whole), writing the
 * row back, and returns the row as it is stored now. Never deletes a row; one that is clean, not a scan upload, or cannot be
 * read comes back as it was.
 */
async function takeOutPhotos(db, item) {
  if (item.withoutPictures || queueKindOfId(item.id) !== 'scan') return item
  const contentType = (item.headers ?? []).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? null
  const stripped = await withoutObjectPhotos(item.body, contentType)
  if (!stripped) return item
  try {
    const written = await idbModify(db, item.id, (row) => {
      if (row.withoutPictures) return row
      if (stripped.removed === 0) return { ...row, withoutPictures: true }
      return {
        ...row,
        body: stripped.body,
        headers: [...(row.headers ?? []).filter(([name]) => name.toLowerCase() !== 'content-type'), ['content-type', stripped.contentType]],
        withoutPictures: true,
      }
    })
    return written ?? item
  } catch {
    return item
  }
}

/** Whether a queued request, or a request, is a Place's reference photo (POST /projects/<id>[/frames/<frame>]/reference-photos). */
function isReferencePhotoUpload(item) {
  if (item?.method !== 'POST') return false
  let path
  try {
    path = new URL(item.url).pathname
  } catch {
    return false
  }
  return /^\/projects\/[^/]+(\/frames\/[^/]+)?\/reference-photos$/.test(path)
}

/**
 * Removes the keyframe uploads from the queue, and resolves with how many there were. Called when a person withdraws
 * consent to send camera frames (src/capture/keyframe-consent.ts). No flush sends one, so this only brings forward, for
 * an earlier build's rows, what the next flush does. Nothing else is touched: the finalize that closes a session carries
 * counts and a filename, not a picture.
 *
 * Only rows that can be a session write are read: a row made since kinds were recorded names its kind in its id, and
 * one made before is 'other', so both are looked at. A scan upload, whose body is the large one, never is.
 */
async function dropQueuedKeyframes() {
  const db = await openQueueDb()
  try {
    let dropped = 0
    for (const key of await idbGetAllKeys(db)) {
      const kind = queueKindOfId(key)
      if (kind !== 'session' && kind !== 'other') continue
      if (!isKeyframeUpload(await idbGet(db, key))) continue
      await idbDelete(db, key)
      dropped += 1
    }
    return dropped
  } finally {
    db.close()
  }
}

async function registerFlushSync() {
  try {
    if ('sync' in self.registration) {
      // 'companion-scan-flush' mirrors SW_SYNC_TAG in
      // src/shared/storage-keys.ts — see the note above CACHE_VERSION.
      await self.registration.sync.register('companion-scan-flush')
    }
  } catch {
    // Background Sync is optional on Safari; the page also asks us to flush on online.
  }
}

async function notifyClients(message) {
  const clientsList = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })
  for (const client of clientsList) client.postMessage(message)
}

/**
 * Count a failed replay. Once it has failed MAX_FLUSH_ATTEMPTS times the row is not deleted: it is renamed with
 * STALLED_SUFFIX, which keeps it out of every later pass, and the person is asked (notifyOverdue).
 *
 * `attempts` was incremented here and never read by anything, so a request the server will never accept was retried on
 * every reconnect forever, holding a slot and its bytes against the queue for the life of the install. Then it was given
 * up on, and deleted, with a notice: a scan the person had been told was saved, gone without being asked.
 */
async function recordFailedAttempt(db, item, lastError) {
  const attempts = (item.attempts ?? 0) + 1
  if (attempts >= MAX_FLUSH_ATTEMPTS) {
    const id = `${item.id}${STALLED_SUFFIX}`
    await idbModify(db, item.id, (row) => ({ ...row, id, attempts, lastError }))
    return
  }
  await idbPut(db, { ...item, attempts, lastError })
}

/** Keys only — no bodies deserialized. See pruneQueue(). */
function idbGetAllKeys(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readonly')
    const req = tx.objectStore(QUEUE_STORE).getAllKeys()
    req.onsuccess = () => resolve(req.result ?? [])
    req.onerror = () => reject(req.error)
  })
}

function openQueueDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(QUEUE_DB, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbPut(db, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite')
    tx.objectStore(QUEUE_STORE).put(value)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

function idbGet(db, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readonly')
    const req = tx.objectStore(QUEUE_STORE).get(id)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbGetAll(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readonly')
    const req = tx.objectStore(QUEUE_STORE).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** Reads a row and writes what `change` makes of it, in one transaction; a new id takes the old one's place. Null when gone. */
function idbModify(db, id, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite')
    const store = tx.objectStore(QUEUE_STORE)
    let written = null
    const req = store.get(id)
    req.onsuccess = () => {
      if (!req.result) return resolve(null)
      written = change(req.result)
      store.put(written)
      if (written.id !== id) store.delete(id)
    }
    tx.oncomplete = () => resolve(written)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function idbDelete(db, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite')
    tx.objectStore(QUEUE_STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}
