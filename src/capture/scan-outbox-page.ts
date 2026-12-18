/**
 * The scan outbox in the page: its rows and bodies in IndexedDB (companion-scan-outbox), one try's upload, and the
 * triggers that send what is due. The queue itself is scan-outbox.ts, which this file only wires up.
 *
 * Only the writer page opens it (src/main.ts), since only the writer page captures: a read-only tab keeps the way it
 * always had, and nothing it does reaches this file. Its upload is the page's own fetch, from before the page queue
 * (src/page-upload-queue.ts) is put in front of it, so a native shell's page queue never holds a scan as well.
 */
import { apiUrl } from '../shared/api-base.ts'
import { CROP_FIELD_PREFIX } from '../shared/scan-crops.ts'
import { SCAN_OUTBOX_DB_NAME } from '../shared/storage-keys.ts'
import { ROOM_PLAN_PART } from '../world/room-plan.ts'
import { browserFrameSyncEnv, noQueueHeaders } from '../project/frame-sync.ts'
import { addRoomToPlace } from '../project/new-room.ts'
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
      const request = work(tx)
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
    add: async (record, body) => {
      await transact(factory, [SCANS, BODIES], 'readwrite', (tx) => {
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
 * One try: POST /upload-scan with the scan's key. A same-origin page with a worker asks the worker not to queue it
 * (noQueueHeaders): the outbox holds the scan, so a second copy in the worker's queue would send it twice.
 */
export function sendScan(send: typeof fetch, body: ScanBody, filename: string, uploadKey: string): Promise<Response> {
  return send(apiUrl(UPLOAD_PATH), {
    method: 'POST',
    headers: { [UPLOAD_KEY_HEADER]: uploadKey, ...noQueueHeaders() },
    body: scanForm(body, filename),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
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

/** The parts of XMLHttpRequest the progress send uses: the page's, or a test's. */
export interface ProgressRequest {
  open(method: string, url: string): void
  setRequestHeader(name: string, value: string): void
  send(body: FormData): void
  getAllResponseHeaders(): string
  timeout: number
  responseType: XMLHttpRequestResponseType
  readonly status: number
  readonly statusText: string
  readonly response: unknown
  readonly upload: { addEventListener(type: 'progress', listener: (event: { loaded: number; total: number; lengthComputable: boolean }) => void): void }
  addEventListener(type: 'load' | 'error' | 'timeout' | 'abort', listener: () => void): void
}

/** Statuses whose Response can have no body. */
const NULL_BODY_STATUSES = [101, 103, 204, 205, 304]

/** A Response from an answered XMLHttpRequest, as fetch would have given it: its status, its headers and its body. */
function responseOf(xhr: ProgressRequest): Response {
  const headers = new Headers()
  for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
    const at = line.indexOf(':')
    if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim())
  }
  const body = NULL_BODY_STATUSES.includes(xhr.status) ? null : (xhr.response as ArrayBuffer | null)
  return new Response(body, { status: xhr.status, statusText: xhr.statusText, headers })
}

/**
 * sendScan's request, made with XMLHttpRequest so its bytes can be reported as they go (fetch has no upload progress):
 * the same method, address, headers, body and time limit, so the server and the worker see the same request. It
 * resolves with the answer as a Response and rejects when none came, as fetch does. In a shell the session's Bearer is
 * added as it opens (installShellSession, src/shared/shell-sign-in.ts), as fetch adds it.
 */
export function sendScanWithProgress(
  body: ScanBody,
  filename: string,
  uploadKey: string,
  onProgress: UploadProgress,
  request: () => ProgressRequest = () => new XMLHttpRequest(),
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const xhr = request()
    xhr.open('POST', apiUrl(UPLOAD_PATH))
    const headers: Record<string, string> = { [UPLOAD_KEY_HEADER]: uploadKey, ...noQueueHeaders() }
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    xhr.timeout = UPLOAD_TIMEOUT_MS
    xhr.responseType = 'arraybuffer'
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total)
    })
    xhr.addEventListener('load', () => {
      try {
        resolve(responseOf(xhr))
      } catch (error) {
        reject(error instanceof Error ? error : new TypeError(String(error)))
      }
    })
    xhr.addEventListener('error', () => reject(new TypeError('Failed to fetch')))
    xhr.addEventListener('timeout', () => reject(new DOMException('The upload took too long', 'TimeoutError')))
    xhr.addEventListener('abort', () => reject(new DOMException('The upload was stopped', 'AbortError')))
    xhr.send(scanForm(body, filename))
  })
}

export interface ScanOutboxPageOptions {
  /** The page's fetch, as it was before the page queue was put in front of it (src/main.ts). */
  fetch: typeof fetch
  notify: (notice: QueueNotice) => void
  /** A scan the server took in the background: its file name and tags (src/export/gltf.ts). */
  synced: (filename: string, objectIds: readonly string[], sync?: 'saved' | 'rejected' | 'unconfirmed') => void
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
    add: (record, body) => {
      if (!asked) {
        asked = true
        const persist = typeof navigator === 'undefined' ? undefined : navigator.storage?.persist
        if (persist) void persist.call(navigator.storage).catch(() => false)
      }
      return store.add(record, body)
    },
  }
}

/**
 * Opens the outbox in this page, and sends what it holds. Resolves with the outbox, or null when its database cannot be
 * read: the export then keeps its one upload and the worker's queue, as it always did.
 */
export async function openScanOutbox(options: ScanOutboxPageOptions): Promise<ScanOutbox | null> {
  if (current) return current
  if (typeof indexedDB === 'undefined') return null
  const store = indexedDbOutboxStore(indexedDB)
  try {
    await store.list()
  } catch (error) {
    console.warn('[scan-outbox] the outbox could not be opened; scans are sent as they were before it:', error)
    return null
  }
  const outbox = createScanOutbox({
    store: askingForPersistence(store),
    send: (body, filename, uploadKey, onProgress) =>
      onProgress ? sendScanWithProgress(body, filename, uploadKey, onProgress) : sendScan(options.fetch, body, filename, uploadKey),
    // With the fetch the scan is sent with, so no queue keeps the write of a room its scan has yet to follow.
    addRoom: (room) => addRoomToPlace(room, { ...browserFrameSyncEnv(), fetchFn: options.fetch, requestTimeoutMs: ROOM_ANSWER_MS }),
    online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    serverAnswers: () => scanServerAnswers(options.fetch),
    now: () => Date.now(),
    random: () => Math.random(),
    notify: options.notify,
    synced: (record) => {
      if (record.serverFilename !== null) options.synced(record.serverFilename, record.objectIds,
        record.syncPointRequested ? record.syncPointStatus ?? 'unconfirmed' : undefined)
    },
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
