/**
 * The scan outbox in the page: its rows and bodies in IndexedDB (companion-scan-outbox), one try's upload, and the
 * triggers that send what is due. The queue itself is scan-outbox.ts, which this file only wires up.
 *
 * Only the writer page opens it (src/main.ts), since only the writer page captures: a read-only tab keeps the way it
 * always had, and nothing it does reaches this file. Its upload is the page's own fetch, from before the page queue
 * (src/page-upload-queue.ts) is put in front of it, so a native shell's page queue never holds a scan as well.
 */
import { apiUrl, sendWalkRequest } from '../shared/api-base.ts'
import { destinationCurrent, destinationServer, pendingDestination, primeDestination, verifyDestination, type ScanDestination } from '../shared/scan-destination.ts'
import { appLaunch } from '../shared/app-launch.ts'
import { boundedSignal } from '../shared/bounded-signal.ts'
import { CROP_FIELD_PREFIX } from '../shared/scan-crops.ts'
import { SCAN_OUTBOX_DB_NAME } from '../shared/storage-keys.ts'
import { ROOM_PLAN_PART } from '../world/room-plan.ts'
import { browserFrameSyncEnv, noQueueHeaders } from '../project/frame-sync.ts'
import { addRoomToPlace, type NewRoom } from '../project/new-room.ts'
import { RETRY_HELD_EVENT, type QueueNotice } from '../page-upload-queue.ts'
import {
  createScanOutbox,
  OUTBOX_RETRY_MS,
  ROOM_ANSWER_MS,
  SERVER_ANSWER_MS,
  UPLOAD_KEY_HEADER,
  UPLOAD_PATH,
  UPLOAD_TIMEOUT_MS,
  type FlushTrigger,
  type ScanBody,
  type ScanOutbox,
  type ScanOutboxRecord,
  type ScanOutboxStore,
  type UploadProgress,
} from './scan-outbox.ts'

const SCANS = 'scans'
const BODIES = 'bodies'

/** A stored body: the scan's bytes, keyed by the row it belongs to. */
type StoredBody = ScanBody & { localId: string }

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(SCAN_OUTBOX_DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(SCANS)) db.createObjectStore(SCANS, { keyPath: 'localId' })
      if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES, { keyPath: 'localId' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/**
 * One transaction over the named stores. `work` issues the requests; the transaction's completion resolves with the
 * result of the request it returns, if any. An error in any request aborts the whole transaction, so a scan and its
 * body are stored together or not at all.
 */
async function transact<T>(
  factory: IDBFactory,
  names: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => IDBRequest<T> | null,
): Promise<T | undefined> {
  const db = await openDatabase(factory)
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(names, mode)
      let request: IDBRequest<T> | null
      try {
        request = work(tx)
      } catch (error) {
        // A synchronous failure (e.g. cloning the model) creates no failed
        // request. Without an explicit abort, earlier writes can still commit.
        try { tx.abort() } catch { /* Already finished. Keep the original error. */ }
        throw error
      }
      tx.oncomplete = () => resolve(request?.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('the scan outbox transaction was aborted'))
    })
  } finally {
    db.close()
  }
}

/** The outbox's store in IndexedDB. Each call opens the database, does its work and closes it again. */
export function indexedDbOutboxStore(factory: IDBFactory): ScanOutboxStore {
  return {
    list: async () => {
      const rows = await transact<ScanOutboxRecord[]>(factory, [SCANS], 'readonly', (tx) => tx.objectStore(SCANS).getAll())
      return [...(rows ?? [])]
    },
    add: async (record, body, replaces) => {
      await transact(factory, [SCANS, BODIES], 'readwrite', (tx) => {
        if (replaces !== undefined) {
          tx.objectStore(SCANS).delete(replaces)
          tx.objectStore(BODIES).delete(replaces)
        }
        tx.objectStore(SCANS).add(record)
        const stored: StoredBody = { ...body, localId: record.localId }
        tx.objectStore(BODIES).add(stored)
        return null
      })
    },
    body: async (localId) => {
      const stored = await transact<StoredBody>(factory, [BODIES], 'readonly', (tx) => tx.objectStore(BODIES).get(localId))
      if (!stored) return null
      return { glb: stored.glb, metadata: stored.metadata, roomPlan: stored.roomPlan, crops: stored.crops }
    },
    put: async (record) => {
      await transact(factory, [SCANS], 'readwrite', (tx) => tx.objectStore(SCANS).put(record))
    },
    dropCrops: async (localId) => {
      let dropped = false
      await transact(factory, [BODIES], 'readwrite', (tx) => {
        const bodies = tx.objectStore(BODIES)
        const read = bodies.get(localId) as IDBRequest<StoredBody | undefined>
        read.onsuccess = () => {
          if (!read.result?.crops.length) return
          dropped = true
          bodies.put({ ...read.result, crops: [] })
        }
        return null
      })
      return dropped
    },
    dropBody: async (localId) => {
      await transact(factory, [BODIES], 'readwrite', (tx) => tx.objectStore(BODIES).delete(localId))
    },
    remove: async (localId) => {
      await transact(factory, [SCANS, BODIES], 'readwrite', (tx) => {
        tx.objectStore(SCANS).delete(localId)
        tx.objectStore(BODIES).delete(localId)
        return null
      })
    },
  }
}

/**
 * Takes the object photos out of the scans a run of the app other than `run` kept, and says how many scans had some. The
 * scans stay and are sent without them. One at a time: a body is read whole, and may be hundreds of megabytes. Called as
 * the app is opened (./held-frames.ts), also by an app that has no server and so no outbox: none is made for this.
 */
export async function forgetOutboxPictures(run: string, store: Pick<ScanOutboxStore, 'list' | 'dropCrops'> = indexedDbOutboxStore(indexedDB)): Promise<number> {
  const known = await globalThis.indexedDB?.databases?.().catch(() => null)
  if (known && !known.some(({ name }) => name === SCAN_OUTBOX_DB_NAME)) return 0
  let cleaned = 0
  for (const row of await store.list()) {
    if (row.run !== run && await store.dropCrops(row.localId)) cleaned += 1
  }
  return cleaned
}

/** The multipart body of one try: the GLB, the sidecar, the RoomPlan room and each photo crop, as the server reads them. */
export function scanForm(body: ScanBody, filename: string): FormData {
  const form = new FormData()
  form.append('file', new Blob([body.glb as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), filename)
  form.append('metadata', body.metadata)
  if (body.roomPlan !== null) form.append(ROOM_PLAN_PART, body.roomPlan)
  for (const crop of body.crops) {
    form.append(`${CROP_FIELD_PREFIX}${crop.objectId}`, new Blob([crop.jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), `${crop.objectId}.jpg`)
  }
  return form
}

/**
 * Use the original origin and the credential just checked, even if a shell renews its session
 * before the fetch wrapper runs. Cookies can change in another tab, so ask the server to check
 * the expected subject against the request too. The header is a precondition, never a grant.
 */
export function destinationFetch(send: typeof fetch, target: ScanDestination): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), target.server)
    if (url.origin !== target.server || !destinationCurrent(target)) return new Response(null, { status: 403 })
    const headers = new Headers(init?.headers)
    const owner = target.subject
    headers.set('X-Scan-Owner', owner === null ? 'none' : owner === 'none' ? '%6Eone' : encodeURIComponent(owner))
    return sendWalkRequest(send, url, { ...init, headers })
  }
}

/** An XHR can follow a redirect with the entire model. Fetch keeps redirects off.
 * Mark the send as started for Finish's slow-upload action, without guessing a byte count. */
export async function sendScan(
  send: typeof fetch, body: ScanBody, filename: string, uploadKey: string, onProgress?: UploadProgress, stop?: AbortSignal,
): Promise<Response> {
  const sending = send(UPLOAD_PATH, {
    method: 'POST',
    headers: { [UPLOAD_KEY_HEADER]: uploadKey, ...noQueueHeaders() },
    body: scanForm(body, filename),
    redirect: 'error',
    signal: boundedSignal(UPLOAD_TIMEOUT_MS, stop),
  })
  onProgress?.(0, 0)
  const reply = await sending
  if (reply.ok) onProgress?.(body.glb.byteLength, body.glb.byteLength)
  return reply
}

/** A room can require a GET, a PUT and a retry. Validate every step, including after
 * a conflict response. The PUT contains private room names even without the scan. */
export async function addBoundRoom(send: typeof fetch, target: ScanDestination, room: NewRoom) {
  const guarded = destinationFetch(send, target)
  let denied = false
  const answer = await addRoomToPlace(room, {
    ...browserFrameSyncEnv(),
    url: path => new URL(path, target.server).href,
    requestTimeoutMs: ROOM_ANSWER_MS,
    fetchFn: async (url, init) => {
      if (!await verifyDestination(target)) {
        denied = true
        return new Response(null, { status: 401 })
      }
      const reply = await guarded(url, init)
      denied = reply.status === 403
      return reply
    },
  })
  // A refused identity must hold the upload, never file a scan without this room.
  return denied ? { kind: 'not-now' as const, status: 403 } : answer
}

/**
 * Whether a Scan server is there to take a scan: its GET /health, asked the way the scan is sent, so a sign-in in front
 * of the server answers here as it would there. A 404 or a 5xx is a proxy's, with the server behind it away (a Hub's
 * answers 404 while the app restarts).
 */
export async function scanServerAnswers(send: typeof fetch): Promise<boolean> {
  try {
    const { status } = await send(apiUrl('/health'), { cache: 'no-store', signal: AbortSignal.timeout(SERVER_ANSWER_MS) })
    return status !== 404 && status < 500
  } catch {
    return false
  }
}

export interface ScanOutboxPageOptions {
  /** The page's fetch, as it was before the page queue was put in front of it (src/main.ts). */
  fetch: typeof fetch
  notify: (notice: QueueNotice) => void
  /** A scan the server took in the background: its file name and tags (src/export/gltf.ts). */
  synced: (filename: string, objectIds: readonly string[], sync?: 'saved' | 'rejected' | 'unconfirmed') => void
  /** A scan that left this phone unsent, because the server said that the person deleted its walk. */
  withdrawn?: (record: ScanOutboxRecord) => void
}

let current: ScanOutbox | null = null

/** The writer page's outbox once it is open. Null before that, and where IndexedDB is not there. */
export function scanOutboxForCapture(): ScanOutbox | null {
  return current
}

/**
 * The first scan kept in the page asks the browser to keep this origin's storage, so the browser does not clear the
 * scans on the phone under pressure. Asked then, and not when the page opens: a page that keeps no scan has nothing to
 * protect, and a browser may ask the person about the request.
 */
function askingForPersistence(store: ScanOutboxStore): ScanOutboxStore {
  let asked = false
  return {
    ...store,
    add: (record, body, replaces) => {
      if (!asked) {
        asked = true
        const persist = typeof navigator === 'undefined' ? undefined : navigator.storage?.persist
        if (persist) void persist.call(navigator.storage).catch(() => false)
      }
      return store.add(record, body, replaces)
    },
  }
}

/**
 * Opens the outbox in this page, and sends what it holds. Resolves with the outbox, or null when its database cannot be
 * read: the export then keeps its one upload and the worker's queue, as it always did.
 */
export async function openScanOutbox(options: ScanOutboxPageOptions): Promise<ScanOutbox | null> {
  void primeDestination()
  if (current) return current
  if (typeof indexedDB === 'undefined') return null
  const store = indexedDbOutboxStore(indexedDB)
  try {
    await store.list()
  } catch (error) {
    console.warn('[scan-outbox] the outbox could not be opened; scans are sent as they were before it:', error)
    return null
  }
  const { run } = await appLaunch()
  const outbox = createScanOutbox({
    store: askingForPersistence(store),
    verifyDestination,
    pendingDestination,
    destinationCurrent,
    send: (body, filename, uploadKey, onProgress, target, stop) =>
      sendScan(destinationFetch(options.fetch, target), body, filename, uploadKey, onProgress, stop),
    addRoom: (room, target) => addBoundRoom(options.fetch, target, room),
    online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    serverAnswers: () => scanServerAnswers(options.fetch),
    server: destinationServer,
    run,
    now: () => Date.now(),
    random: () => Math.random(),
    notify: options.notify,
    synced: (record) => {
      if (record.serverFilename !== null) options.synced(record.serverFilename, record.objectIds,
        record.syncPointRequested ? record.syncPointStatus ?? 'unconfirmed' : undefined)
    },
    ...(options.withdrawn ? { withdrawn: options.withdrawn } : {}),
  })
  current = outbox
  const sendDue = (trigger: FlushTrigger) => () => {
    void outbox.flush(trigger)
  }
  globalThis.addEventListener?.('online', sendDue('online'))
  // The person is back from a sign-in: a scan the server held for it goes now, as the page queue's held uploads do.
  globalThis.addEventListener?.(RETRY_HELD_EVENT, sendDue('retry'))
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void outbox.flush('visible')
    })
  }
  setInterval(sendDue('timer'), OUTBOX_RETRY_MS)
  void outbox.start()
  return outbox
}
