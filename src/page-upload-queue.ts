/**
 * The offline upload queue for a page that has no service worker: the phone and desktop apps (F-15), and
 * the scanner the desktop app serves to phones.
 *
 * The apps are built with VITE_DISABLE_PWA (scripts/native/build-web.mjs), and could not use a worker
 * anyway: their page is on the app's own origin and the Scan server is on another, and a worker sees
 * only its own origin's requests. So in an app, an export made offline used to fail outright, and the
 * scanner said "server rejected it". On a phone, the GLB of a failed upload exists only in memory.
 *
 * This is the worker's queue, run by the page. It answers in the worker's contract (SM-056,
 * src/shared/offline-queue.ts): a queued write gets `202` with `X-Companion-Queued-Offline: 1` and
 * `{ ok: false, queuedOffline: true, queueId, message }`, and `X-Companion-No-Queue: 1` keeps a write
 * out. So the callers that already read that contract work unchanged: exportToGLB reports
 * 'queued-offline' and the scanner says the scan is saved on the phone. The records are the worker's
 * too (public/sw.js `queueRequest`), in the same database and store, with the same id format, kinds,
 * bounds and notices. tests/unit/node/wp-14-scanner-ui-page-queue.test.ts holds the shared constants
 * equal to sw.js's literals.
 *
 * It queues less than the worker does, on purpose (docs/factory/14-inventory-fixes/0003-scanner-ui.md):
 *  - POST /upload-scan, POST /upload-summary and POST /sessions/<id>/finalize: writes whose callers
 *    already read a queued answer, and whose bodies are a scan, a summary or a few counts;
 *  - not /projects. A shell cannot send the no-queue header (noQueueHeaders() needs a worker), a Place
 *    that is created must be refused while offline, and a Place's frame has its own pending store;
 *  - not keyframe images or POST /sessions. The worker queues neither: a frame that cannot be sent is kept
 *    by the page, for its own run of the app (src/capture/held-frames.ts);
 *  - not a Place's reference photos either: the page keeps those itself, until the app is next opened
 *    (src/project/frame-sync.ts);
 *  - not /process-scan, whose answer the person is waiting for.
 *
 * One difference in replay: a network error while replaying ends the pass and counts nothing, because
 * the network is still down and that says nothing about the request. The age bound still ends a request
 * that never gets through. A status is counted exactly as the worker counts it.
 *
 * Native records also keep the verified Scan origin and account subject from the original write.
 * Replay requires the same account, even after a token refresh or switch on the same server.
 * An older or unverified record stays on the device. No sign-in can claim it automatically.
 * `Authorization` is never stored. Replay pins the verified credential in memory for that request.
 *
 * Held uploads. A 401 or 403 says the server wants a sign-in, and nothing against the upload, so the
 * upload is held: not counted toward MAX_FLUSH_ATTEMPTS, its age bound MAX_HELD_AGE_MS in place of a day,
 * and a held scan upload is never dropped to make room (a new write is refused in its place, and its
 * caller keeps what it has).
 *
 * Nothing is deleted for its age or its tries. A record past its age bound is kept, and one that failed
 * MAX_FLUSH_ATTEMPTS sends is kept too, marked stalled (STALLED_SUFFIX) and not sent again by itself; the page asks
 * the person what to do with them (Send now, Keep waiting, Delete: src/ui/queue-notice.ts, answerOverdueUploads), and
 * only Delete removes one. They are not dropped to make room either, if they are scan uploads. What still deletes
 * without a question: the item cap (MAX_QUEUE_ITEMS), announced by an 'offline-dropped' notice, and an answer
 * from the server that the same bytes will never be taken (a 4xx that is not retriable, and not a proxy's 404 or
 * 405: isProxyRefusal), announced by 'offline-rejected'. At capacity a shell reads candidates one at a time to
 * preserve other accounts' records.
 * An export refused while the page is online is held the same way (holdScanUpload),
 * in an app and in a browser with a worker alike. The worker's flush holds by the same rules.
 *
 * Only the page's own sign-in holds a write: one carrying its own `Authorization`, or to one world, is
 * counted as before. And this queue has one thing the worker's has not, a Scan server that can be
 * changed under it: the token goes only to the server set now, so a held upload for another server waits until that
 * server is set again.
 *
 * Takes its server and its token from the caller, so plain node tests the queue against fakes.
 */
import { NO_QUEUE_HEADER, QUEUED_OFFLINE_HEADER, dropQueuedKeyframeUploads, isProxyRefusal, isQueuedOffline } from './shared/offline-queue.ts'
import { OFFLINE_QUEUE_DB_NAME } from './shared/storage-keys.ts'
import { withoutObjectPhotos } from './shared/queued-pictures.ts'
import { SCAN_SERVER_CHANGE_EVENT, apiBase, capturePlaceRequest, captureSession, isNativeShell, sendNativeQueueRequest, shellSessionToken } from './shared/api-base.ts'
import { captureDestination, destinationCurrent, pendingDestination, primeDestination, sameDestination, type ScanDestination } from './shared/scan-destination.ts'

// ── The worker's constants. public/sw.js keeps its own literals; the test holds them equal. ──────

/** The object store inside OFFLINE_QUEUE_DB_NAME, at version 1 (public/sw.js QUEUE_STORE). */
export const QUEUE_STORE = 'requests'
export const MAX_QUEUE_ITEMS = 24
export const MAX_QUEUE_AGE_MS = 24 * 60 * 60 * 1000
export const MAX_FLUSH_ATTEMPTS = 5
/** Statuses below 500 that a later replay could answer differently, so the body is kept. */
export const RETRIABLE_FLUSH_STATUSES: readonly number[] = [401, 403, 408, 429]
/** Answers that mean the server wants a sign-in: the upload is held (see the file header). */
export const SIGN_IN_STATUSES: readonly number[] = [401, 403]
/** How long a held upload is kept. */
export const MAX_HELD_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** How long a server that refused the sign-in is left alone, when nothing says that anything has changed. */
export const HELD_RETRY_MS = 15 * 60_000
/** Ends a held record's id. */
export const HELD_SUFFIX = '_held'
/** Ends the id of a record that failed MAX_FLUSH_ATTEMPTS sends: it is not sent again until the person answers (see overdueQueueIds). */
export const STALLED_SUFFIX = '_stalled'

export type QueueKind = 'place' | 'scan' | 'summary' | 'session' | 'world' | 'process' | 'other'

/** The kind of a queued write, by the path it went to (public/sw.js QUEUE_KIND_PREFIXES). */
export const QUEUE_KIND_PREFIXES: ReadonlyArray<readonly [string, QueueKind]> = [
  ['/projects', 'place'],
  ['/upload-scan', 'scan'],
  ['/upload-summary', 'summary'],
  ['/sessions', 'session'],
  ['/worlds', 'world'],
  ['/process-scan', 'process'],
]

/** How a kind reads in a notice: [one, many] (public/sw.js QUEUE_KIND_NAMES). */
export const QUEUE_KIND_NAMES: Readonly<Record<QueueKind, readonly [string, string]>> = {
  place: ['Place change', 'Place changes'],
  scan: ['scan upload', 'scan uploads'],
  summary: ['scan summary', 'scan summaries'],
  session: ['camera session', 'camera sessions'],
  world: ['editor change', 'editor changes'],
  process: ['processing request', 'processing requests'],
  other: ['queued upload', 'queued uploads'],
}

export function queueKindOfPath(pathname: string): QueueKind {
  for (const [prefix, kind] of QUEUE_KIND_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return kind
  }
  return 'other'
}

/** The kind written into a queue id, `<ms>-<kind>-<random>`. An id from before kinds were recorded is 'other'. */
export function queueKindOfId(id: string): QueueKind {
  const parts = String(id).split('-')
  const kind = parts.length === 3 ? parts[1]! : 'other'
  return Object.prototype.hasOwnProperty.call(QUEUE_KIND_NAMES, kind) ? kind as QueueKind : 'other'
}

export function isHeldQueueId(id: string): boolean {
  return String(id).endsWith(HELD_SUFFIX)
}

export function isStalledQueueId(id: string): boolean {
  return String(id).endsWith(STALLED_SUFFIX)
}

/** The age a record may reach before the person is asked about it, read from its id: a day, or 30 days once it is held. */
function ageBoundOf(id: string): number {
  return isHeldQueueId(id) ? MAX_HELD_AGE_MS : MAX_QUEUE_AGE_MS
}

/**
 * The ids the queue has stopped acting on and the person must answer for: a record older than its bound, or one that failed
 * MAX_FLUSH_ATTEMPTS sends. It used to delete them. Nothing is deleted without an answer now (answerOverdueUploads), and
 * these are never dropped to make room. A record that is merely old is still sent whenever the queue is flushed and the
 * server takes it. Read from the ids alone: no body is loaded.
 */
export function overdueQueueIds(ids: readonly string[], now: number): string[] {
  return ids.filter((id) => {
    if (isStalledQueueId(id)) return true
    const createdAt = Number(String(id).split('-')[0])
    return Number.isFinite(createdAt) && now - createdAt > ageBoundOf(id)
  }).sort()
}

/** A scan upload that is waiting on the person (held for a sign-in, or overdue): never dropped to make room. */
function isKeptForPerson(id: string, now: number): boolean {
  return queueKindOfId(id) === 'scan' && (isHeldQueueId(id) || overdueQueueIds([id], now).length > 0)
}

function belongsTo(row: QueuedRequest | undefined, owner: ScanDestination): boolean {
  return !!row?.destination && row.destination.server === originOf(row.url) && sameDestination(row.destination, owner)
}

/** Neither a stale banner nor a queue key proves ownership on a shared device.
 * Read one item at a time, then recheck the login after the asynchronous reads. */
export async function visibleQueueIds(store: QueueStore, ids: readonly string[]): Promise<string[]> {
  if (!isNativeShell() || !ids.length) return [...ids]
  const owner = captureDestination() ?? await primeDestination()
  if (!owner) return []
  const visible: string[] = []
  for (const id of ids) {
    const item = store.get ? await store.get(id) : (await store.getAll()).find(row => row.id === id)
    if (belongsTo(item, owner)) visible.push(id)
  }
  return destinationCurrent(owner) ? visible : []
}

/**
 * Carries out the person's answer for records the queue asked about: 'delete' removes them; 'revive' lets a stalled one
 * be sent again, with its tries counted from none. Returns how many were changed. A record that has gone meanwhile is
 * skipped, and nothing is ever deleted except by 'delete'.
 */
export async function answerOverdueUploads(store: QueueStore, ids: readonly string[], answer: 'delete' | 'revive'): Promise<number> {
  const owner = isNativeShell() ? captureDestination() : undefined
  if (owner === null) return 0
  let changed = 0
  for (const id of ids) {
    if (answer === 'revive' && !isStalledQueueId(id)) continue
    if (owner) {
      const allowed = (row: QueuedRequest) => belongsTo(row, owner) && destinationCurrent(owner)
      if (store.answerIf) {
        if (await store.answerIf(id, answer, allowed)) changed++
        continue
      }
      const row = store.get ? await store.get(id) : (await store.getAll()).find(item => item.id === id)
      if (!row || !allowed(row)) continue
    }
    if (answer === 'delete') {
      await store.delete(id)
      changed += 1
      continue
    }
    const next = id.slice(0, -STALLED_SUFFIX.length)
    if (await modifyRow(store, id, (record) => ({ ...record, id: next, attempts: 0 }))) changed += 1
  }
  return changed
}

/** Writes what `change` makes of a record, in one step where the store can, and only while it is still there. Null when it is not. */
async function modifyRow(store: QueueStore, id: string, change: (record: QueuedRequest) => QueuedRequest): Promise<QueuedRequest | null> {
  if (store.modify) return store.modify(id, change)
  const record = store.get ? await store.get(id) : (await store.getAll()).find((item) => item.id === id)
  if (!record) return null
  const next = change(record)
  await store.put(next)
  if (next.id !== id) await store.delete(id)
  return next
}

const contentTypeOf = (item: QueuedRequest): string | null => item.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? null

/**
 * Takes the object photos out of a stored scan upload, when it still has them (see src/shared/queued-pictures.ts), and
 * returns the row as it is now stored. A row already clean, one that is not a scan upload, and one that cannot be read
 * as a form come back as they were. Never deletes a row.
 */
async function takeOutPhotos(store: QueueStore, item: QueuedRequest): Promise<QueuedRequest> {
  if (item.withoutPictures || queueKindOfId(item.id) !== 'scan') return item
  const stripped = await withoutObjectPhotos(item.body, contentTypeOf(item))
  if (!stripped) return item
  const written = await modifyRow(store, item.id, (current) => {
    if (current.withoutPictures) return current
    if (stripped.removed === 0) return { ...current, withoutPictures: true }
    return {
      ...current,
      body: stripped.body,
      headers: [...current.headers.filter(([name]) => name.toLowerCase() !== 'content-type'), ['content-type', stripped.contentType]],
      withoutPictures: true,
    }
  })
  return written ?? item
}

/**
 * Takes the object photos out of every scan upload the queue holds that still has them: the rows an earlier build stored with
 * them. Called as the app is opened (src/capture/held-frames.ts), because a row held for a sign-in is not read by a flush that
 * has nothing to send it to. Says how many rows had photos. Never throws, and never deletes a row.
 */
export async function forgetQueuedPictures(store: QueueStore = indexedDbQueueStore()): Promise<number> {
  let cleaned = 0
  for (const id of await store.keys()) {
    if (queueKindOfId(id) !== 'scan') continue
    const item = store.get ? await store.get(id) : (await store.getAll()).find((record) => record.id === id)
    if (!item || item.withoutPictures) continue
    const before = item.body
    const after = await takeOutPhotos(store, item)
    if (after.body !== before) cleaned += 1
  }
  return cleaned
}

/** Whether a queued request is a camera frame, or the request that opened a session for some (public/sw.js). */
export function isKeyframeUpload(item: Pick<QueuedRequest, 'method' | 'url'>): boolean {
  if (item.method !== 'POST') return false
  const path = pathOf(item.url)
  return path === '/sessions' || /^\/sessions\/[^/]+\/keyframes$/.test(path ?? '')
}

/** The id a record is kept under once held: its own time and random part, so it keeps its place in the order. */
function heldQueueId(id: string, pathname: string): string {
  if (isHeldQueueId(id)) return id
  const parts = id.split('-')
  return `${parts[0]}-${queueKindOfPath(pathname)}-${parts[parts.length - 1]}${HELD_SUFFIX}`
}

/**
 * Whether a write is refused on the page's sign-in. One carrying its own Authorization is refused on that. So is a write
 * to one world (/worlds/<slug>/…): the server's sign-in guard covers /worlds alone (server/main.ts), and a world's writes
 * need that world's token, so their refusal says nothing about the other writes. A `?token=` on any other write changes
 * nothing: the server takes a token in the address for reading only, and the sign-in decides.
 */
function reliesOnSignIn(item: QueuedRequest): boolean {
  if ((item.headers ?? []).some(([name]) => name.toLowerCase() === 'authorization')) return false
  return pathOf(item.url)?.startsWith('/worlds/') !== true
}

/** Whether a queued request is a Place's reference photo: POST /projects/<id>[/frames/<frame>]/reference-photos (public/sw.js). */
export function isReferencePhotoUpload(item: Pick<QueuedRequest, 'method' | 'url'>): boolean {
  if (item.method !== 'POST') return false
  return /^\/projects\/[^/]+(\/frames\/[^/]+)?\/reference-photos$/.test(pathOf(item.url) ?? '')
}

/**
 * Deletes, unsent, the camera frames an earlier build queued (this one queues none), and says how many there were. The
 * page does it itself, before anything is told to send the queue: the worker in charge may be an earlier build's that
 * knows no way to be asked. One that does is asked too, and stops what it is sending.
 */
export async function dropQueuedFrames(
  store: QueueStore = indexedDbQueueStore(),
  askWorker: () => Promise<unknown> = dropQueuedKeyframeUploads,
): Promise<number> {
  const found: QueuedRequest[] = []
  for (const id of await store.keys()) {
    // By its id first: a scan upload, whose body is the large one, is never read. A Place's reference photo is a 'place'
    // write, a small one beside it, and is deleted the same way and not counted.
    const kind = queueKindOfId(id)
    if (kind !== 'session' && kind !== 'other' && kind !== 'place') continue
    const item = store.get ? await store.get(id) : (await store.getAll()).find((record) => record.id === id)
    if (item && (isKeyframeUpload(item) || isReferencePhotoUpload(item))) found.push(item)
  }
  if (found.length === 0) return 0
  await askWorker().catch(() => undefined)
  for (const item of found) await store.delete(item.id)
  return found.filter((item) => isKeyframeUpload(item) && pathOf(item.url) !== '/sessions').length
}

/** "2 scan uploads and 1 scan summary", for the notice that names what was dropped. */
export function describeQueueKinds(ids: readonly string[]): string {
  const counts = new Map<QueueKind, number>()
  for (const id of ids) counts.set(queueKindOfId(id), (counts.get(queueKindOfId(id)) ?? 0) + 1)
  const parts = [...counts].map(([kind, count]) => `${count} ${QUEUE_KIND_NAMES[kind][count === 1 ? 0 : 1]}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}

// ── What this page queues ─────────────────────────────────────────────────────────────────────────

/** Whether a page with no worker queues this write when it cannot be sent. See the file header for why so few. */
export function pageQueues(method: string, pathname: string, headers: Headers): boolean {
  if (method.toUpperCase() !== 'POST') return false
  if (headers.get(NO_QUEUE_HEADER) === '1') return false
  return pathname === '/upload-scan' || pathname === '/upload-summary' || /^\/sessions\/[^/]+\/finalize$/.test(pathname)
}

// ── The record and its store ──────────────────────────────────────────────────────────────────────

/** A queued request, as public/sw.js `queueRequest` writes it. */
export interface QueuedRequest {
  id: string
  url: string
  method: string
  headers: Array<[string, string]>
  body: ArrayBuffer
  createdAt: number
  attempts: number
  lastError?: string
  /** Native queues bind to the confirmed account before the first send. Never store a token. */
  destination?: ScanDestination
  /** The scan an upload is of (its ScanEntry's scanId), so a newer save of it takes a held autosave's place. */
  scanKey?: string
  autoSaved?: boolean
  /**
   * Set once the object photos of a scan upload were taken out of the body (src/shared/queued-pictures.ts). A row from an
   * earlier build has none, and is looked at when the queue is next flushed and when the app is opened.
   */
  withoutPictures?: true
}

/** What exportToGLB says about an upload beyond the request itself. */
export type ScanTag = Pick<QueuedRequest, 'scanKey' | 'autoSaved'>

/** The calls the queue makes on its IndexedDB store. A test passes an in-memory one. */
export interface QueueStore {
  keys(): Promise<string[]>
  getAll(): Promise<QueuedRequest[]>
  /** One record. A store without it is asked for all of them. */
  get?(id: string): Promise<QueuedRequest | undefined>
  put(record: QueuedRequest): Promise<void>
  delete(id: string): Promise<void>
  /** A native store rechecks ownership inside the write transaction. */
  answerIf?(id: string, answer: 'delete' | 'revive', allowed: (record: QueuedRequest) => boolean): Promise<boolean>
  /**
   * Writes what `change` makes of a record, in one step and only while it is still there; a new id takes the old
   * record's place. Resolves with what was written, or null. A store without it is read and written in turn.
   */
  modify?(id: string, change: (record: QueuedRequest) => QueuedRequest): Promise<QueuedRequest | null>
}

/** The messages public/sw.js posts to its pages, which src/pwa.ts shows. This queue says the same things. */
export type QueueNotice =
  | { type: 'offline-queued', queueId: string, url: string, method: string, kind: QueueKind }
  | { type: 'offline-flushed', queueId: string, ok: true, status: number }
  | { type: 'offline-queue-failed', url: string, message: string, reason?: 'queue-full' }
  | { type: 'offline-dropped', count: number, expired: number, evicted: number, ids: string[], message: string }
  | { type: 'offline-gave-up', queueId: string, url: string, attempts: number, lastError: string, message: string }
  /**
   * What waits for the person's answer: the ids of records past their age bound or past their tries (overdueQueueIds), for
   * the question the page asks (src/ui/queue-notice.ts). A count of 0 says nothing does any longer.
   */
  | { type: 'offline-overdue', ids: string[], count: number, what: string }
  | { type: 'offline-rejected', queueId: string, url: string, status: number, message: string }
  /**
   * What is held for a sign-in, `what` naming it: `here` of them for the server set now, the rest for the hosts in
   * `elsewhere`. `added` when something new is held. A count of 0 says nothing is any longer.
   */
  | { type: 'offline-held', count: number, scans: number, what: string, here: number, elsewhere: string[], added: boolean }

export interface PageUploadQueueOptions {
  store: QueueStore
  /** The fetch the page had: a request is sent, and replayed, through this. */
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  notify: (notice: QueueNotice) => void
  now?: () => number
  /** The random part of a queue id. */
  random?: () => string
  /** The Scan server this page talks to now, or '' for the page's own origin. */
  server?: () => string
  /** The sign-in token that goes to it, compared in memory only, so that a new sign-in is noticed. */
  credential?: () => string | null
}

export interface PageUploadQueue {
  /** A fetch that queues a write it may queue when that write cannot be sent, and passes everything else through. */
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  /**
   * Send what is queued, oldest first. One pass at a time; a call during a pass waits for it. A held upload that
   * was refused less than HELD_RETRY_MS ago waits, unless `retryHeld` says something has changed.
   */
  flush: (how?: { retryHeld?: boolean }) => Promise<void>
  /** Keep a write the server refused for sign-in. False when it could not be stored. */
  hold: (request: Request, status: number, tag?: ScanTag, destination?: ScanDestination | null) => Promise<boolean>
  /** Tells the page what waits for the person's answer (an 'offline-overdue' notice): the question is asked from it. */
  reportOverdue: () => Promise<void>
}

const QUEUED_MESSAGE = 'Saved offline and will retry when the network returns.'
const STORAGE_FULL_MESSAGE = 'Could not save this upload for later — device storage is full.'
const QUEUE_FULL_MESSAGE = 'Could not save this upload for later — the queue is full of scans waiting to be sent, and none is deleted until you say so.'

/** The queue holds as many scans waiting for the person (a sign-in, or an answer to a question) as it may hold anything, and none of them is given up. */
class QueueFullError extends Error {}

/** The path of a request URL, resolved against the page when it is relative. Null when it is not a URL. */
function pathOf(url: string): string | null {
  try {
    return new URL(url, globalThis.location?.href).pathname
  } catch {
    return null
  }
}

/** The origin of a URL, resolved against the page when it is relative; '' when it is not a URL. */
function originOf(url: string): string {
  try {
    return new URL(url, globalThis.location?.href).origin
  } catch {
    return ''
  }
}

/** A rejection that means the request could not be sent: a network failure, or the caller's timeout. Not a cancel. */
function couldNotSend(error: unknown): boolean {
  if (error instanceof TypeError) return true
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'TimeoutError'
}

export function createPageUploadQueue(options: PageUploadQueueOptions): PageUploadQueue {
  const { store, notify } = options
  const native = isNativeShell()
  function sameOwner(a: QueuedRequest, b: QueuedRequest): boolean {
    return !native || (!!a.destination && !!b.destination && sameDestination(a.destination, b.destination))
  }
  const send = options.fetch
  const now = options.now ?? (() => Date.now())
  const random = options.random ?? (() => Math.random().toString(36).slice(2))
  const server = options.server ?? (() => '')
  const credential = options.credential ?? (() => null)
  /**
   * What was refused sign-in (an origin, or one upload), and what the server and the token were then, so that the same
   * bytes are not sent again a minute later to hear the same answer.
   */
  const refused = new Map<string, { at: number, server: string, credential: string | null }>()
  /** Where each held record goes, remembered so that passing over one does not read its body every minute. */
  const heldUrls = new Map<string, string>()

  function noteRefusal(status: number, id: string, url: string): void {
    // A 401 is the session's, so it stands for everything sent to that origin. A 403 may be about this upload alone.
    refused.set(status === 401 ? originOf(url) : id, { at: now(), server: server(), credential: credential() })
  }

  function recentlyRefused(id: string, url: string): boolean {
    return [originOf(url), id].some((key) => {
      const last = refused.get(key)
      return last !== undefined && now() - last.at < HELD_RETRY_MS && last.server === server() && last.credential === credential()
    })
  }

  async function read(id: string): Promise<QueuedRequest | undefined> {
    if (store.get) return store.get(id)
    return (await store.getAll()).find((item) => item.id === id)
  }

  /** Whether a request goes to a server other than the one this page talks to now. */
  function isElsewhere(url: string): boolean {
    const here = originOf(server() || (globalThis.location?.origin ?? ''))
    return here !== '' && originOf(url) !== here
  }

  /**
   * The held autosaves a held save takes the place of: older ones of the same scan, for the same server. An export the
   * person made is not one.
   */
  async function replacedBy(record: QueuedRequest): Promise<string[]> {
    if (!record.scanKey || !isHeldQueueId(record.id)) return []
    const replaced: string[] = []
    for (const key of await store.keys()) {
      if (!(key < record.id) || !isHeldQueueId(key) || queueKindOfId(key) !== 'scan') continue
      const older = await read(key)
      if (older?.autoSaved && older.scanKey === record.scanKey && originOf(older.url) === originOf(record.url) &&
        sameOwner(older, record)) replaced.push(key)
    }
    return replaced
  }

  /**
   * Makes room for `incoming`, about to be written. Returns the held autosaves it takes the place of, and whether
   * anything held was dropped. Nothing is dropped for its age: a record past its bound is kept, and asked about
   * (reportOverdue).
   */
  async function prune(incoming: QueuedRequest): Promise<{ replaced: string[], lostHeld: boolean }> {
    const keys = [...await store.keys()].sort()
    const replaced = await replacedBy(incoming)
    const at = now()
    const live = keys.filter((key) => !replaced.includes(key))
    // Room for the request about to be written. Oldest first: a newer autosave of a scan supersedes an older one.
    // A scan upload that is held, or waits for the person's answer, is never given up for room: with nothing else to
    // drop, the new write is refused.
    const overflow = live.length - (MAX_QUEUE_ITEMS - 1)
    const evictable: string[] = []
    for (const key of live) {
      if (evictable.length >= overflow) break
      if (isKeptForPerson(key, at)) continue
      if (native) {
        const older = await read(key)
        if (!older || !sameOwner(older, incoming)) continue
      }
      evictable.push(key)
    }
    const full = overflow > evictable.length
    const evicted = overflow > 0 && !full ? evictable.slice(0, overflow) : []
    for (const key of evicted) await store.delete(key)
    if (evicted.length > 0) {
      notify({
        type: 'offline-dropped',
        count: evicted.length,
        expired: 0,
        evicted: evicted.length,
        ids: evicted,
        message: `Dropped ${describeQueueKinds(evicted)} — the offline queue is full.`,
      })
    }
    if (full) throw new QueueFullError(QUEUE_FULL_MESSAGE)
    return { replaced, lostHeld: evicted.some(isHeldQueueId) }
  }

  let toldOverdue = false

  /** Tells the page what waits for the person's answer, for the question it asks. Silent while nothing did and nothing does. */
  async function reportOverdue(): Promise<void> {
    const ids = await visibleQueueIds(store, overdueQueueIds(await store.keys(), now()))
    if (ids.length === 0 && !toldOverdue) return
    toldOverdue = ids.length > 0
    notify({ type: 'offline-overdue', ids, count: ids.length, what: describeQueueKinds(ids) })
  }

  /** Stores a request that could not be sent or, with `held`, one the server refused for sign-in. */
  async function enqueue(request: Request, pathname: string, destination: ScanDestination | null,
    held?: { status: number, tag: ScanTag }): Promise<string> {
    const id = `${now()}-${queueKindOfPath(pathname)}-${random()}${held ? HELD_SUFFIX : ''}`
    let body = await request.arrayBuffer()
    let headers = [...request.headers.entries()]
      .filter(([name]) => !['content-length', 'host', 'authorization'].includes(name.toLowerCase()))
    // The object photos of a scan that has to wait are not kept with it: they would outlive the run of the app that took them.
    let withoutPictures = false
    if (queueKindOfPath(pathname) === 'scan') {
      const stripped = await withoutObjectPhotos(body, request.headers.get('content-type'))
      if (stripped) {
        if (stripped.removed > 0) {
          body = stripped.body
          headers = [...headers.filter(([name]) => name.toLowerCase() !== 'content-type'), ['content-type', stripped.contentType]]
        }
        // A body that cannot be read is kept as it is and not marked: a later pass looks again.
        withoutPictures = true
      }
    }
    const record: QueuedRequest = {
      id, url: request.url, method: request.method, headers, body, createdAt: now(), attempts: 0,
      ...(destination && destination.server === originOf(request.url) ? { destination } : {}),
      ...(withoutPictures ? { withoutPictures: true as const } : {}),
      ...(held ? { ...held.tag, lastError: `${held.status}` } : {}),
    }
    const { replaced, lostHeld } = await prune(record)
    await store.put(record)
    // Only once the newer save is stored.
    for (const key of replaced) await store.delete(key)
    // Something that was waiting has gone, so what the page says about it is out of date.
    if (lostHeld) await reportHeld(false).catch((error: unknown) => console.warn('[page-queue] could not say what is held:', error))
    await reportOverdue().catch((error: unknown) => console.warn('[page-queue] could not say what is overdue:', error))
    return id
  }

  /** Says that a write could not be stored, and returns the words for it. */
  function notStored(url: string, error: unknown): string {
    const full = error instanceof QueueFullError
    const message = full ? QUEUE_FULL_MESSAGE : STORAGE_FULL_MESSAGE
    notify({ type: 'offline-queue-failed', url, message, ...(full ? { reason: 'queue-full' as const } : {}) })
    return message
  }

  /** Tells the page what is held, for its banner; `added` when something new is, for its status line. */
  async function reportHeld(added: boolean): Promise<void> {
    const held = await visibleQueueIds(store, (await store.keys()).filter(isHeldQueueId).sort())
    const hosts = new Set<string>()
    let elsewhere = 0
    // Native rows were already checked against this server and login.
    for (const id of native ? [] : held) {
      const url = heldUrls.get(id) ?? (await read(id))?.url
      if (url === undefined) continue
      heldUrls.set(id, url)
      if (!isElsewhere(url)) continue
      elsewhere += 1
      hosts.add(new URL(url).host)
    }
    notify({
      type: 'offline-held',
      count: held.length,
      scans: held.filter((id) => queueKindOfId(id) === 'scan').length,
      what: describeQueueKinds(held),
      here: held.length - elsewhere,
      elsewhere: [...hosts],
      added,
    })
  }

  async function queueingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Decided from the arguments, without building a Request: every other request passes through as it came,
    // and a body is never read for one that is not queued.
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const pathname = pathOf(input instanceof Request ? input.url : String(input))
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (pathname === null || !pageQueues(method, pathname, headers)) return send(input, init)
    const request = new Request(input, init)
    // An account switch can finish before the first network attempt fails.
    let destination = native ? captureDestination() : null
    // A request can fail before the signed shell's initial account check finishes.
    // Join only that lookup. A later sign-in must not acquire an unassigned upload.
    const pending = native && !destination && captureSession().signed ? pendingDestination() : null
    const sameLogin = pending ? capturePlaceRequest() : null
    // The copy is taken before the request is sent, because sending consumes its body.
    const copy = request.clone()
    try {
      return await send(request)
    } catch (error) {
      if (!couldNotSend(error)) throw error
      let queueId: string
      try {
        if (pending && sameLogin) {
          const owner = await pending
          if (owner && owner.subject !== null && sameLogin() && destinationCurrent(owner)) destination = owner
        }
        queueId = await enqueue(copy, pathname, destination)
      } catch (storeError) {
        // Not stored: say so, and answer as the worker does (507, no queued header), so the caller reads a failure.
        const message = notStored(request.url, storeError)
        return new Response(JSON.stringify({
          ok: false,
          queuedOffline: false,
          error: 'queue-write-failed',
          message,
          detail: storeError instanceof Error ? storeError.message : String(storeError),
        }), { status: 507, headers: { 'Content-Type': 'application/json' } })
      }
      notify({ type: 'offline-queued', queueId, url: request.url, method: request.method, kind: queueKindOfPath(pathname) })
      return new Response(JSON.stringify({ ok: false, queuedOffline: true, queueId, message: QUEUED_MESSAGE }), {
        status: 202,
        headers: { 'Content-Type': 'application/json', [QUEUED_OFFLINE_HEADER]: '1' },
      })
    }
  }

  async function hold(request: Request, status: number, tag: ScanTag = {}, destination = captureDestination()): Promise<boolean> {
    let id: string
    try {
      id = await enqueue(request, pathOf(request.url) ?? '', native ? destination : null, { status, tag })
    } catch (error) {
      console.warn('[page-queue] an upload refused for sign-in could not be kept:', error)
      notStored(request.url, error)
      return false
    }
    noteRefusal(status, id, request.url)
    // It is stored: a notice that fails must not tell the caller otherwise.
    await reportHeld(true).catch((error: unknown) => console.warn('[page-queue] could not say what is held:', error))
    return true
  }

  const modify = (id: string, change: (record: QueuedRequest) => QueuedRequest): Promise<QueuedRequest | null> => modifyRow(store, id, change)

  /** Holds a queued record the server refused for sign-in. False when it has gone meanwhile. */
  async function markHeld(item: QueuedRequest, status: number): Promise<boolean> {
    const id = heldQueueId(item.id, pathOf(item.url) ?? '')
    const record = await modify(item.id, (current) => ({ ...current, id, lastError: `${status}` }))
    if (!record) return false
    for (const key of await replacedBy(record)) await store.delete(key)
    return true
  }

  /**
   * Counts a failed send. At MAX_FLUSH_ATTEMPTS the record is not deleted: it is marked stalled, is not sent again by itself,
   * and the person is asked (reportOverdue at the end of the pass).
   */
  async function recordFailedAttempt(item: QueuedRequest, lastError: string): Promise<void> {
    const attempts = (item.attempts ?? 0) + 1
    if (attempts >= MAX_FLUSH_ATTEMPTS) {
      const id = `${item.id}${STALLED_SUFFIX}`
      await modify(item.id, (current) => ({ ...current, id, attempts, lastError }))
      return
    }
    await store.put({ ...item, attempts, lastError })
  }

  async function runFlush(): Promise<void> {
    const ids = (await store.keys()).sort()
    let verified: ScanDestination | null | undefined
    let holding = ids.some(isHeldQueueId) // something is held, or comes to be, so the page is told what waits
    let added = false
    try {
      // One record is read at a time: held scans can be many, and large.
      for (const id of ids) {
        // Failed its tries: it waits for the person's answer, and is not sent again until it has one.
        if (isStalledQueueId(id)) continue
        const waiting = isHeldQueueId(id)
        let item: QueuedRequest | undefined
        if (waiting) {
          let url = heldUrls.get(id)
          if (url === undefined) {
            item = await read(id)
            if (!item) continue
            url = item.url
            heldUrls.set(id, url)
          }
          // A held upload for another server waits until that server is set again: there is no token for it here.
          // One refused a moment ago would be refused again.
          if (isElsewhere(url) || recentlyRefused(id, url)) continue
        }
        item ??= await read(id)
        if (!item) continue
        // An earlier build's camera frame, left in a queue the worker no longer runs: never sent (dropQueuedFrames).
        if (isKeyframeUpload(item) || isReferencePhotoUpload(item)) {
          await store.delete(id)
          continue
        }
        // A recently refused sign-in must not even mark another account's records held.
        if (native) {
          if (!item.destination || item.destination.server !== originOf(item.url) || isElsewhere(item.url)) continue
          if (verified === undefined) verified = await primeDestination()
          if (!verified || !destinationCurrent(item.destination)) continue
        }
        const signIn = reliesOnSignIn(item)
        // This sign-in was refused a moment ago: held, without sending the body to hear it again.
        if (!waiting && signIn && recentlyRefused(id, item.url)) {
          if (await markHeld(item, 401)) holding = added = true
          continue
        }
        // A scan upload an earlier build stored with its object photos is sent without them.
        item = await takeOutPhotos(store, item)
        const init: RequestInit = { method: item.method, headers: new Headers(item.headers), body: item.body }
        let response: Response
        try {
          if (native) {
            // Check the original owner again after asynchronous photo cleanup.
            if (!item.destination || item.destination.server !== originOf(item.url) || !destinationCurrent(item.destination)) continue
            const replay = sendNativeQueueRequest(send, item.url, init, item.destination.subject !== null || !!item.destination.hubScope)
            if (!replay) continue
            response = await replay
          } else {
            response = await send(item.url, init)
          }
        } catch {
          // A server this page has left says nothing about the one it talks to now.
          if (isElsewhere(item.url)) continue
          // Still offline, or the server is not answering: this pass ends, and nothing is counted against the rest.
          return
        }
        if (response.ok && !isQueuedOffline(response)) {
          refused.delete(originOf(item.url))
          await store.delete(item.id)
          notify({ type: 'offline-flushed', queueId: item.id, ok: true, status: response.status })
        } else if (signIn && SIGN_IN_STATUSES.includes(response.status)) {
          noteRefusal(response.status, heldQueueId(item.id, pathOf(item.url) ?? ''), item.url)
          if (await markHeld(item, response.status)) {
            holding = true
            added ||= !waiting
          }
        } else if (response.status >= 500 || RETRIABLE_FLUSH_STATUSES.includes(response.status) || await isProxyRefusal(response)) {
          // A held upload is not counted: it is kept until it is sent, refused for good, or MAX_HELD_AGE_MS old.
          if (!waiting) await recordFailedAttempt(item, `${response.status}`)
        } else {
          // Permanent: the same bytes get the same answer. The body goes, under its own notice.
          await store.delete(item.id)
          notify({
            type: 'offline-rejected',
            queueId: item.id,
            url: item.url,
            status: response.status,
            message: response.status === 413
              ? 'A queued upload was too large for the server and could not be saved.'
              : `The server rejected a queued upload (${response.status}) — it could not be saved.`,
          })
        }
      }
    } finally {
      if (holding) await reportHeld(added)
      await reportOverdue().catch((error: unknown) => console.warn('[page-queue] could not say what is overdue:', error))
    }
  }

  let flushing: Promise<void> | null = null
  function flush(how: { retryHeld?: boolean } = {}): Promise<void> {
    if (how.retryHeld) refused.clear()
    flushing ??= runFlush().catch((error: unknown) => {
      console.warn('[page-queue] flush failed:', error)
    }).finally(() => { flushing = null })
    return flushing
  }

  return { fetch: queueingFetch, flush, hold, reportOverdue }
}

// ── The browser's store and the install ───────────────────────────────────────────────────────────

/** The worker's database, opened as public/sw.js `openQueueDb` opens it. */
export function indexedDbQueueStore(factory: IDBFactory = indexedDB): QueueStore {
  const open = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
    const req = factory.open(OFFLINE_QUEUE_DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(QUEUE_STORE)) req.result.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const run = async <T>(mode: IDBTransactionMode, call: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(QUEUE_STORE, mode)
        const req = call(tx.objectStore(QUEUE_STORE))
        tx.oncomplete = () => resolve(req.result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    keys: async () => (await run('readonly', (s) => s.getAllKeys())).map(String),
    getAll: () => run('readonly', (s) => s.getAll() as IDBRequest<QueuedRequest[]>),
    get: (id) => run('readonly', (s) => s.get(id) as IDBRequest<QueuedRequest | undefined>),
    put: async (record) => { await run('readwrite', (s) => s.put(record)) },
    delete: async (id) => { await run('readwrite', (s) => s.delete(id)) },
    answerIf: async (id, answer, allowed) => {
      let changed = false
      await run('readwrite', records => {
        const read = records.get(id) as IDBRequest<QueuedRequest | undefined>
        read.onsuccess = () => {
          if (!read.result || !allowed(read.result)) return
          if (answer === 'revive') {
            if (!isStalledQueueId(id)) return
            records.add({ ...read.result, id: id.slice(0, -STALLED_SUFFIX.length), attempts: 0 })
          }
          records.delete(id)
          changed = true
        }
        return read
      })
      return changed
    },
    modify: async (id, change) => {
      let written: QueuedRequest | null = null
      await run('readwrite', (records) => {
        const read = records.get(id) as IDBRequest<QueuedRequest | undefined>
        read.onsuccess = () => {
          if (!read.result) return
          written = change(read.result)
          records.put(written)
          if (written.id !== id) records.delete(id)
        }
        return read
      })
      return written
    },
  }
}

/** How often a page with something queued tries again, besides the `online` event and the page load. */
export const PAGE_QUEUE_RETRY_MS = 60_000
/** Fired on globalThis to have the page's queue try its held uploads now (src/ui/queue-notice.ts). */
export const RETRY_HELD_EVENT = 'companion-scan-retry-held'

/**
 * Shell timers can be frozen while another app is in front. On return, catch
 * up a missed retry once, including when the OS never sent an online event.
 * A resume is an ordinary timer pass, never a request to bypass an account
 * hold. Gate the timer through the same clock to avoid a second immediate try.
 */
export function schedulePageQueue(
  page: Pick<Document, 'addEventListener' | 'visibilityState'> | undefined, flush: () => void, clock = Date.now,
): void {
  let last = clock()
  const tick = () => {
    last = clock()
    flush()
  }
  let interval = setInterval(tick, PAGE_QUEUE_RETRY_MS)
  page?.addEventListener('visibilitychange', () => {
    if (page.visibilityState !== 'visible') return
    const now = clock()
    if (now >= last && now - last < PAGE_QUEUE_RETRY_MS) return
    clearInterval(interval)
    interval = setInterval(tick, PAGE_QUEUE_RETRY_MS)
    tick()
  })
  tick()
}

let installed = false
let installedQueue: PageUploadQueue | null = null

/**
 * Put the queue in front of the page's fetch. Called by the scanner in a native shell only. With
 * `flush`, this page also sends what is queued: at once, on every `online` event, and every
 * PAGE_QUEUE_RETRY_MS while it is not known to be offline. A read-only scanner tab passes false, as it
 * does to registerPWA(), so it cannot resend the writer's uploads.
 */
export function installPageUploadQueue(options: { flush: boolean, notify: (notice: QueueNotice) => void }): void {
  if (installed || typeof globalThis.fetch !== 'function' || typeof indexedDB === 'undefined') return
  installed = true
  const queue = createPageUploadQueue({
    store: indexedDbQueueStore(),
    fetch: globalThis.fetch.bind(globalThis),
    notify: options.notify,
    server: apiBase,
    credential: shellSessionToken,
  })
  installedQueue = queue
  globalThis.fetch = queue.fetch as typeof fetch
  if (!options.flush) return
  const flushIfOnline = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    void queue.flush()
  }
  // The network is back, the person is back from signing in, or another Scan server is set: held uploads go now.
  for (const event of ['online', RETRY_HELD_EVENT, SCAN_SERVER_CHANGE_EVENT]) {
    globalThis.addEventListener?.(event, () => { void queue.flush({ retryHeld: true }) })
  }
  // Asked even when the page starts offline, where no pass runs: what waited past its bound is still owed an answer.
  void queue.reportOverdue().catch((error: unknown) => console.warn('[page-queue] could not say what is overdue:', error))
  schedulePageQueue(typeof document === 'undefined' ? undefined : document, flushIfOnline)
}

// ── An export the server refused while the page was online ──────────────────────────────────────

/**
 * Keeps a scan upload the server refused for sign-in, to send once the person has signed in. It goes to this page's
 * queue where one is installed, and otherwise straight into the database the worker flushes. False when it could not
 * be kept, so the caller must treat the scan as not saved.
 */
export async function holdScanUpload(
  url: string,
  body: FormData,
  status: number,
  tag: ScanTag,
  notify: (notice: QueueNotice) => void,
  destination = captureDestination(),
): Promise<boolean> {
  if (!installedQueue) {
    if (typeof indexedDB === 'undefined') return false
    // Kept only where something will send it: with no queue on this page and no worker, the caller keeps the scan.
    if (typeof window !== 'undefined' && !(await navigator.serviceWorker?.getRegistration().catch(() => undefined))) return false
  }
  try {
    const queue = installedQueue ?? createPageUploadQueue({
      store: indexedDbQueueStore(),
      fetch: (input, init) => globalThis.fetch(input, init),
      notify,
      server: apiBase,
      credential: shellSessionToken,
    })
    return await queue.hold(new Request(new URL(url, globalThis.location?.href), { method: 'POST', body }), status, tag, destination)
  } catch (error) {
    console.warn('[page-queue] an upload refused for sign-in could not be kept:', error)
    return false
  }
}

/**
 * Notes which scan a queued upload is of, from the queue's own 202 answer, so that a newer save of it can take its
 * place if it is held. It never throws: without the note the upload is queued and held all the same.
 */
export async function tagQueuedScan(queued: Response, tag: ScanTag): Promise<void> {
  if (!tag.scanKey || typeof indexedDB === 'undefined') return
  try {
    const { queueId } = await queued.clone().json() as { queueId?: string }
    if (queueId) await indexedDbQueueStore().modify?.(queueId, (record) => ({ ...record, ...tag }))
  } catch (error) {
    console.warn('[page-queue] could not note which scan a queued upload is of:', error)
  }
}
