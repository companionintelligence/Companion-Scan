/**
 * The scan outbox: a captured scan stays on the device until the Scan server holds it.
 *
 * A scan used to leave the page as one upload. When that upload could not be sent, the scan survived only where a
 * worker could queue it: public/sw.js keeps 24 writes, drops the oldest, and gives up on a write after five tries,
 * deleting its bytes. A native shell has no worker, so there the GLB existed only in memory. Now a scan's bytes are
 * written to IndexedDB (companion-scan-outbox) before anything is sent, and each row is sent until the server holds
 * it, as a Place's frame waits in its own row (src/project/frame-sync.ts). The outbox deletes no scan the server
 * refused (but for one whose walk the person deleted with its scans): the person keeps the only copy and decides, in the list, between Retry and Delete. Deleting what this phone sent,
 * with the scans made from it, takes the scans of those walks that still wait here too (discardSessions).
 *
 * Every try names its upload with the Idempotency-Key the server answers a repeat from (server/scan_upload_replay.ts):
 * the session (or `no-session`), a colon and the row's id, fixed when the scan is captured. The server keys a repeat by
 * that header and by a hash of the bytes, so a try whose reply was lost is answered with the first reply, and nothing is
 * stored twice, within the server's 15-minute window. companion-unity sends its session and the GLB's SHA-256 instead;
 * the row id stands in for the hash here, because SubtleCrypto is not there in an insecure page.
 *
 * The photos of the objects in a scan belong to the run of the app that took them (src/shared/app-launch.ts), as the camera
 * frames it holds do: once the app has been opened again they are deleted (forgetOutboxPictures) and the scan is sent
 * without them. The server answers a repeat without them from the same reply.
 *
 * States:
 *   local      saved, and the device had no connection when the scan was captured
 *   queued     saved, and the next try is due: after a failed try, a wait for a connection or a sign-in, or an interrupted send
 *   uploading  a try is in flight
 *   synced     the server holds it. Its bytes are dropped; the row is kept for a while
 *   failed     the server refused it, or the tries ran out. The bytes stay, and a retry starts it again
 *
 * The rules are one reducer, nextRecord, and the queue runs every change through it, so the rules' tests read the
 * function the queue runs. Only the writer page runs an outbox (src/shared/scanner-lock.ts): its rows are kept in
 * memory and written in order, so one page writes them.
 *
 * A scan saved into a room its place doesn't have yet brings the room with it (`newRoom`, src/project/new-room.ts). The
 * place is asked for the room just before the scan's first send, so a walk is on the phone before anything waits for the
 * server and the name typed offline goes with it.
 *
 * A scan can be held (`hold`): it is kept and this page does not send it, since the scan's next save takes its place in one
 * write. Nothing on the row says so. A page that starts with one sends it, because the page that held it has ended.
 *
 * Imports only the upload contract and types, so plain node tests run the queue against fakes.
 */
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { HELD_RETRY_MS, RETRIABLE_FLUSH_STATUSES, SIGN_IN_STATUSES, type QueueNotice } from '../page-upload-queue.ts'
import { sameDestination, type ScanDestination } from '../shared/scan-destination.ts'
import type { NewRoom, RoomAnswer } from '../project/new-room.ts'

/** The header an upload is named with. Must match UPLOAD_KEY_HEADER in server/scan_upload_replay.ts (a test holds them equal). */
export const UPLOAD_KEY_HEADER = 'Idempotency-Key'
/** The route a scan is sent to. */
export const UPLOAD_PATH = '/upload-scan'
/** The session part of a key that names no session (tests/fixtures/scan-contract/scan-upload.json). */
export const NO_SESSION = 'no-session'
/** The largest GLB a client sends: uploadScanMaxGlbBytes in tests/fixtures/scan-contract/limits.json. */
export const UPLOAD_MAX_GLB_BYTES = 290_000_000
/** The largest whole upload the server takes: uploadScanMaxBytes in the same file. */
export const UPLOAD_MAX_BYTES = 300_000_000
/** A try that is not answered in this long is a failed try. A 290 MB upload on a slow link takes a long time. */
export const UPLOAD_TIMEOUT_MS = 30 * 60_000
/** The wait after the first failed try. It doubles after each one, up to BACKOFF_MAX_MS. */
export const BACKOFF_FIRST_MS = 15_000
export const BACKOFF_MAX_MS = 30 * 60_000
/** Failed tries counted before a scan is marked failed. Its bytes stay, and a retry starts it again. */
export const MAX_SYNC_TRIES = 24
/** Synced scans kept in the rows, newest first. Their bytes are gone. */
export const SYNCED_KEPT = 20
/**
 * How often a writer page tries what is due, besides the `online` event, the page load and its return to view. Short,
 * since `online` can't be relied on: a phone with a VPN such as Tailscale up says it is online with Wi-Fi and data off.
 */
export const OUTBOX_RETRY_MS = 15_000
/** How long the server has to answer that it is there. */
export const SERVER_ANSWER_MS = 5_000

/** How long the place has to take a scan's new room. With no answer by then the scan waits, as for a server it can't reach. */
export const ROOM_ANSWER_MS = 10_000
/**
 * How many times a server that reads the place and fails to write it is asked for the room. The scan then goes without
 * one, so a place that can't be written never holds a scan back.
 */
export const MAX_ROOM_TRIES = 3

/** How long a capture waits for the outbox to be read before it sends the scan without keeping it. */
const READ_WAIT_MS = 15_000
export const DESTINATION_WAIT = 'Return to the original Scan server and account to send this scan.'
export const UNBOUND_WAIT = 'Original server or account unknown. This scan stays on this device.'
const WAITING = 'waiting for a connection'
const INTERRUPTED = 'the app stopped while sending it'
/** The reason of a scan the server wants a sign-in for. Held until the person signs in: not a failed try, so not counted. */
export const SIGN_IN_WAIT = 'the server wants a sign-in'
const NOT_KEPT = 'Could not keep this scan on the phone, because device storage is full. It is sent now, and is lost if that fails.'

export type SyncPointStatus = 'saved' | 'rejected'

/** Optional on a legacy server. A successful file upload alone never verifies its mark. */
export function syncReceipt(value: unknown): { syncPointStatus?: SyncPointStatus } {
  return value === 'saved' || value === 'rejected' ? { syncPointStatus: value } : {}
}

export type ScanOutboxState = 'local' | 'queued' | 'uploading' | 'synced' | 'failed'

/** One scan's row, as the list shows it. Its bytes are kept beside it, in a store of their own (ScanBody). */
export interface ScanOutboxRecord {
  /** No binding on a legacy row. Never infer one from a later sign-in. */
  destination?: ScanDestination
  /** The row's key: `scan-<ms>-<random>`, made when the scan is captured and never reused. */
  localId: string
  /** The GLB's file name, as the upload names it. */
  filename: string
  createdAt: number
  updatedAt: number
  /** The run of the app that kept it (AppLaunch.run). Absent on a row an older build wrote, which counts as an earlier run's. */
  run?: string
  /** The GLB's size. Kept here so the list and the size check need no body. */
  sizeBytes: number
  /** The tags the scan holds: the server's copy is told of them when the outbox sends it in the background. */
  objectIds: string[]
  /** The scan's identity on this device (the Place's scan entry), and whether it was an autosave: see supersedeOlder. */
  scanKey: string | null
  autoSaved: boolean
  /** The walk this scan is the whole of (CapturedScan.walk). Absent on any other scan and on a row an older build wrote. */
  walk?: FinishedWalk
  syncPointRequested?: boolean
  /** The room this scan brings (CapturedScan.newRoom). Absent on a scan with none to add and on a row an older build wrote. */
  newRoom?: NewRoom
  /** The Place the scan is saved into (CapturedScan.projectId). Absent for none and on a row an older build wrote. */
  projectId?: string
  /** The room the scan is saved into (CapturedScan.areaId). Absent for none and on a row an older build wrote. */
  areaId?: string
  /**
   * The room the scan is filed in, once the place has answered for `newRoom`: that one, the place's own room of the same
   * name, or null for none. Absent until then. Set before the scan is first sent, so every try sends the same bytes.
   */
  filedIn?: string | null
  /** Times the server read the place and failed to write the room (MAX_ROOM_TRIES). */
  roomTries?: number
  /** The Idempotency-Key every try of this scan sends (uploadKeyOf). Fixed at capture. */
  uploadKey: string
  state: ScanOutboxState
  /** Counted tries that failed while the server could be reached. A wait for the server or a sign-in is not counted. */
  attempts: number
  /** When the next try is due, in ms since the epoch. Zero: as soon as the page can send. */
  nextAttemptAt: number
  /** Why the scan is not on the server, for queued and failed rows. */
  reason: string | null
  /** The file name the server gave the scan, once it holds it. */
  serverFilename: string | null
  syncPointStatus?: SyncPointStatus
  syncedAt: number | null
}

/**
 * A finished walk, as the scanner's store names it (src/scene/store.ts): its record and the AR run the save carries. Once
 * the server holds the scan, the record can go (./walk-records.ts).
 */
export interface FinishedWalk {
  sessionId: string
  arRunId: string
}

/** A scan's bytes, as the upload sends them. The sidecar text and the RoomPlan JSON are frozen at capture. */
export interface ScanBody {
  glb: Uint8Array
  /** The sidecar, as JSON text. Every try sends these same bytes, so the server's replay key matches. */
  metadata: string
  /** The RoomPlan room as JSON text, or null for a scan with none. */
  roomPlan: string | null
  crops: Array<{ objectId: string; jpeg: Uint8Array }>
}

export type ScanOutboxEvent =
  | { type: 'sending'; at: number }
  | { type: 'filed'; areaId: string | null; at: number }
  | { type: 'synced'; filename: string; at: number; syncPointStatus?: SyncPointStatus }
  | { type: 'destination'; at: number }
  | { type: 'waiting'; at: number }
  | { type: 'tried-again'; reason: string; delayMs: number; room?: boolean; at: number }
  | { type: 'held'; at: number; destination?: boolean }
  | { type: 'refused'; reason: string; at: number }
  | { type: 'retry'; at: number }
  | { type: 'interrupted'; at: number }

/** What one try came to. `status` is the answer's, 0 when none came. */
export type SendVerdict =
  | { kind: 'synced'; filename: string; syncPointStatus?: SyncPointStatus }
  | { kind: 'waiting' }
  | { kind: 'tried-again'; reason: string; status: number }
  | { kind: 'refused'; reason: string; status: number }
  /** The person deleted the scan's walk together with its scans, so this copy goes too. */
  | { kind: 'withdrawn'; reason: string }

function illegal(row: ScanOutboxRecord, event: ScanOutboxEvent): Error {
  return new Error(`scan outbox: ${event.type} is not a change from ${row.state} (${row.localId})`)
}

/**
 * The row after `event`. The one place the rules are written: a change the rules do not allow throws, so a queue bug
 * cannot quietly move a scan to a state it was never in.
 */
export function nextRecord(row: ScanOutboxRecord, event: ScanOutboxEvent): ScanOutboxRecord {
  const at = event.at
  switch (event.type) {
    case 'sending':
      if (row.state !== 'local' && row.state !== 'queued') throw illegal(row, event)
      return { ...row, state: 'uploading', updatedAt: at }
    case 'filed':
      // Once: the room a scan was first sent with is the one every later try sends.
      if (row.state !== 'uploading' || !row.newRoom || row.filedIn !== undefined) throw illegal(row, event)
      return { ...row, filedIn: event.areaId, updatedAt: at }
    case 'synced':
      if (row.state !== 'uploading') throw illegal(row, event)
      return { ...row, state: 'synced', attempts: 0, nextAttemptAt: 0, reason: null, serverFilename: event.filename, ...syncReceipt(event.syncPointStatus), syncedAt: at, updatedAt: at }
    case 'destination':
      if (!['local', 'queued', 'uploading'].includes(row.state)) throw illegal(row, event)
      return { ...row, state: 'queued', nextAttemptAt: 0, reason: row.destination ? DESTINATION_WAIT : UNBOUND_WAIT, updatedAt: at }
    case 'waiting':
      // No answer to a try, or none to the check of the scan's server and account that comes before one.
      if (!['local', 'queued', 'uploading'].includes(row.state)) throw illegal(row, event)
      return { ...row, state: 'queued', nextAttemptAt: 0, reason: WAITING, updatedAt: at }
    case 'tried-again': {
      if (row.state !== 'uploading') throw illegal(row, event)
      const attempts = row.attempts + 1
      const tried = event.room ? { ...row, roomTries: (row.roomTries ?? 0) + 1 } : row
      if (attempts >= MAX_SYNC_TRIES) {
        return { ...tried, state: 'failed', attempts, nextAttemptAt: 0, reason: `gave up after ${attempts} tries: ${event.reason}`, updatedAt: at }
      }
      return { ...tried, state: 'queued', attempts, nextAttemptAt: at + event.delayMs, reason: event.reason, updatedAt: at }
    }
    case 'held':
      // A sign-in is not a failed try: the scan waits for the person, and is not counted (the page queue's rule, src/page-upload-queue.ts).
      if (row.state !== 'uploading') throw illegal(row, event)
      return { ...row, state: 'queued', nextAttemptAt: at + HELD_RETRY_MS, reason: event.destination ? DESTINATION_WAIT : SIGN_IN_WAIT, updatedAt: at }
    case 'refused':
      // Refused by the server while uploading, or before any try: a scan too large to send is never sent.
      if (row.state !== 'uploading' && row.state !== 'local' && row.state !== 'queued') throw illegal(row, event)
      return { ...row, state: 'failed', nextAttemptAt: 0, reason: event.reason, updatedAt: at }
    case 'retry':
      if (row.state === 'failed') return { ...row, state: 'queued', attempts: 0, nextAttemptAt: 0, reason: null, updatedAt: at }
      if (row.state === 'queued' || row.state === 'local') return { ...row, nextAttemptAt: 0, updatedAt: at }
      throw illegal(row, event)
    case 'interrupted':
      if (row.state !== 'uploading') throw illegal(row, event)
      return { ...row, state: 'queued', nextAttemptAt: 0, reason: INTERRUPTED, updatedAt: at }
  }
}

/** The wait before the try after `attempts` counted failures: 15 s, 30 s, 1 min, … up to 30 min, give or take a fifth. */
export function backoffMs(attempts: number, random: number): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, attempts - 1))
  return Math.round(base * (0.8 + 0.4 * random))
}

/** The Idempotency-Key of a scan: its session, or `no-session`, a colon, and the row's id. */
export function uploadKeyOf(sessionId: string | null, localId: string): string {
  const session = sessionId !== null && /^[\x21-\x7e]{1,100}$/.test(sessionId) ? sessionId : NO_SESSION
  return `${session}:${localId}`
}

/** A row id: when it was made, and eight random characters. */
export function newLocalId(at: number, random: number): string {
  return `scan-${at}-${Math.floor(random * 36 ** 8).toString(36).padStart(8, '0')}`
}

const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000)

/** The answer of `work`, or a refusal once `ms` have passed without one. */
function withinTime<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * What the server's answer means for the row. A 2xx that names the file is the server holding the scan (a replayed
 * reply too). A queued-offline answer is not a send. 401, 403, 408, 429 and 5xx are tried again, as public/sw.js retries
 * them; sendOne holds a 401 or 403 for the sign-in instead of counting it. Any other refusal is kept as failed, and its
 * bytes stay: the same bytes get the same answer.
 */
export async function verdictOf(response: Response): Promise<SendVerdict> {
  if (isQueuedOffline(response)) return { kind: 'waiting' }
  const { status } = response
  if (response.ok) {
    const body = await response.json().catch(() => null) as { filename?: unknown; syncPointStatus?: unknown } | null
    return typeof body?.filename === 'string' && body.filename !== ''
      ? { kind: 'synced', filename: body.filename, ...syncReceipt(body.syncPointStatus) }
      : { kind: 'tried-again', reason: 'the server answered without a file name', status }
  }
  if (RETRIABLE_FLUSH_STATUSES.includes(status) || status >= 500) {
    return { kind: 'tried-again', reason: `the server did not take it (${status})`, status }
  }
  if (status === 413) {
    const body = await response.json().catch(() => null) as { maxBytes?: unknown } | null
    const limit = typeof body?.maxBytes === 'number' ? body.maxBytes : UPLOAD_MAX_BYTES
    return { kind: 'refused', reason: `too large for the server (it takes up to ${megabytes(limit)} MB)`, status }
  }
  // Only in the server's own words: a proxy can answer 410 as well, and that scan is kept.
  if (status === 410 && (await response.json().catch(() => null) as { withdrawn?: unknown } | null)?.withdrawn === true) {
    return { kind: 'withdrawn', reason: 'its walk was deleted together with its scans' }
  }
  return { kind: 'refused', reason: `the server refused it (${status})`, status }
}

/**
 * The room a scan on this phone is in: the one its place answered with, else the one it brings. Undefined when it brings
 * none: its scan entry says then.
 */
export function rowRoom(row: Pick<ScanOutboxRecord, 'newRoom' | 'filedIn'>): string | null | undefined {
  return row.filedIn !== undefined ? row.filedIn : row.newRoom?.area.areaId
}

/**
 * The Place a kept scan is saved into: its scan entry's when the phone kept one, else the one the row was captured with.
 * A row an older build wrote names its Place only when it brings a room. Null for none.
 */
export function rowPlace(row: Pick<ScanOutboxRecord, 'projectId' | 'newRoom'>, entry: { projectId?: string | null } | null): string | null {
  if (entry) return entry.projectId ?? null
  return row.projectId ?? row.newRoom?.projectId ?? null
}

/**
 * The room a kept scan is in: the one its place answered with or the one it brings (rowRoom), else its scan entry's when
 * the phone kept one, else the one the row was captured with. Null for none.
 */
export function rowArea(row: Pick<ScanOutboxRecord, 'newRoom' | 'filedIn' | 'areaId'>, entry: { areaId?: string | null } | null): string | null {
  const room = rowRoom(row)
  if (room !== undefined) return room
  if (entry) return entry.areaId ?? null
  return row.areaId ?? null
}

/** The rooms that go to the server with a scan this phone still holds. */
export function waitingRoomsOf(rows: readonly ScanOutboxRecord[]): NewRoom[] {
  return rows.flatMap((row) => (row.newRoom && row.state !== 'synced' && rowRoom(row) === row.newRoom.area.areaId ? [row.newRoom] : []))
}

/** The body as it is sent for a scan that brought a room: its sidecar names the room the place answered with. */
function bodyFiledIn(body: ScanBody, areaId: string | null): ScanBody {
  const metadata = JSON.parse(body.metadata) as Record<string, unknown>
  return metadata['areaId'] === areaId ? body : { ...body, metadata: JSON.stringify({ ...metadata, areaId }) }
}

/** What the list says of a row, in plain words. */
export function scanOutboxStateText(row: ScanOutboxRecord): string {
  if (row.state !== 'synced' && !row.destination) return UNBOUND_WAIT
  if (row.reason === DESTINATION_WAIT || row.reason === UNBOUND_WAIT) return row.reason
  switch (row.state) {
    case 'local':
      return 'Saved on this phone. It is sent when the phone is online.'
    case 'queued':
      if (row.reason === SIGN_IN_WAIT) return 'Saved on this phone. It is sent after you sign in.'
      return row.reason === null || row.reason === WAITING
        ? 'Saved on this phone. It is sent when the phone is online.'
        : `Saved on this phone. It is sent again: ${row.reason}.`
    case 'uploading':
      return 'Sending to the server.'
    case 'synced':
      return 'On the server.'
    case 'failed':
      return `Not sent: ${row.reason ?? 'the server refused it'}. It is kept on this phone.`
  }
}

/** A scan the page captured, and what the outbox needs to keep and send it. */
export interface CapturedScan {
  destination: ScanDestination | null
  filename: string
  /** The server session the scan was streamed to, or null when it has none. */
  sessionId: string | null
  /** The Place's scan entry (src/main.ts): every autosave of one walk carries the same key. */
  scanKey: string | null
  autoSaved: boolean
  objectIds: readonly string[]
  /** Set by the save that ends a walk, never by an autosave or an export the walk goes on after. */
  walk?: FinishedWalk
  /**
   * Kept and not sent: the walk as it is just before Apple's room screen opens, where the app can end (captureRoomForScan in
   * src/main.ts). The scan's next save takes its place. This page sends it only on a retry, and the next page as any other.
   */
  hold?: boolean
  syncPointRequested?: boolean
  /** The room the scan is saved into, when its place may not have it yet. The sidecar names its id. */
  newRoom?: NewRoom
  /**
   * The Place the scan is saved into, as its sidecar names it. Kept on the row, so the scan counts for its Place while it
   * waits even when the phone kept no scan entry for it (a Places store that couldn't be opened keeps none).
   */
  projectId?: string
  /** The room the scan is saved into, as its sidecar names it. Kept on the row for the same reason as `projectId`. */
  areaId?: string
  body: ScanBody
  /**
   * The bytes of this capture's own upload as they go (Finish's progress bar, src/ui/fp/finish-sheet.ts): only the try
   * the capture makes after the phone has kept a copy. Finish uses this as permission to leave a slow upload.
   * A try with no copy on the phone, or a later try from `flush`, reports nothing.
   */
  onProgress?: UploadProgress
}

/** The bytes of one upload so far, and its total. */
export type UploadProgress = (sent: number, total: number) => void

/** What became of a captured scan, as the export reports it. `heldForSignIn`: a queued scan the server wants a sign-in for. */
export type CaptureResult =
  | { outcome: 'uploaded'; filename: string; syncPointStatus?: SyncPointStatus }
  | { outcome: 'queued'; localId: string; heldForSignIn?: boolean }
  | { outcome: 'failed'; reason: string; localId: string | null }

export type FlushTrigger = 'load' | 'online' | 'timer' | 'visible' | 'retry'

/** The store the outbox writes through. The page's is IndexedDB (scan-outbox-page.ts); a test passes one in memory. */
export interface ScanOutboxStore {
  list(): Promise<ScanOutboxRecord[]>
  /**
   * Stores a new scan and its body in one step. Refuses a localId already stored: a captured scan is never overwritten.
   * The same step removes `replaces`, the copy of this walk held until now, so a phone never sends both.
   */
  add(record: ScanOutboxRecord, body: ScanBody, replaces?: string): Promise<void>
  body(localId: string): Promise<ScanBody | null>
  put(record: ScanOutboxRecord): Promise<void>
  /** Takes the object photos out of a body. Resolves false when it holds none. */
  dropCrops(localId: string): Promise<boolean>
  dropBody(localId: string): Promise<void>
  remove(localId: string): Promise<void>
}

export interface ScanOutboxEnv {
  store: ScanOutboxStore
  verifyDestination(target: ScanDestination): Promise<boolean>
  /** Join a concurrent identity read without authorizing from a cached subject. */
  pendingDestination?(): Promise<ScanDestination | null> | null
  destinationCurrent(target: ScanDestination): boolean
  /**
   * One try: the upload of `body`, named with `uploadKey`. Resolves with the answer, or rejects when none came. With
   * `onProgress`, the same request reports its bytes as they go. `stop` ends it.
   */
  send(body: ScanBody, filename: string, uploadKey: string, onProgress: UploadProgress | undefined, target: ScanDestination, stop: AbortSignal): Promise<Response>
  /** Adds a scan's room to its place, or finds it there. Asking twice adds one room. */
  addRoom(room: NewRoom, target: ScanDestination): Promise<RoomAnswer>
  online(): boolean
  /** Whether the server is there to take a scan. Asked just before each try of a scan the phone has kept. */
  serverAnswers(): Promise<boolean>
  /**
   * The origin of the server the app uses now, which `serverAnswers` asks. A scan for another server is held for its own,
   * whatever this one answers. Without it, each scan's own server is taken to be the app's.
   */
  server?(): string | null
  now(): number
  /** The run of the app there is now (AppLaunch.run). */
  run?(): string
  /** A number in [0, 1): for the jitter of a wait, and for the row ids unless `newId` gives them. */
  random(): number
  /** A row's id, made from the capture's time. Defaults to a random id. */
  newId?: (at: number) => string
  notify(notice: QueueNotice): void
  /** A scan the server took in the background (not one whose export was waiting for it): its file name and tags. */
  synced(record: ScanOutboxRecord): void
  /** A scan that left this phone unsent, because the server said that the person deleted its walk. */
  withdrawn?(record: ScanOutboxRecord): void
  /** The largest GLB this outbox sends. Defaults to UPLOAD_MAX_GLB_BYTES. */
  maxGlbBytes?: number
}

export interface ScanOutbox {
  /** Keeps a captured scan, then tries to send it now. Resolves with what became of that try. */
  capture(scan: CapturedScan): Promise<CaptureResult>
  /** Cancels this walk's pending autosaves and its held copy, and resolves once their records and bodies have been deleted. */
  discardAutosaves(scanKey: string): Promise<void>
  /**
   * Deletes each scan of these server sessions that the server doesn't hold yet, because the person deleted the walks'
   * photos and the scans made from them. The one being sent is stopped, and one still being saved isn't kept. A session is
   * one account's, so one with a scan another account saved on this phone is left alone. Resolves with the rows that went.
   */
  discardSessions(sessionIds: readonly string[]): Promise<ScanOutboxRecord[]>
  /** Sends what is due. Overlapping calls share one pass. */
  flush(trigger: FlushTrigger): Promise<void>
  /** At the page's start: reads the rows, makes an interrupted send due again, and sends what is due. */
  start(): Promise<void>
  /** The rows, newest first. Bodies are not read. */
  list(): Promise<ScanOutboxRecord[]>
  /** Sends a scan the server does not hold yet, now: a failed one again, or a waiting one without its wait. Resolves false otherwise. */
  retry(localId: string): Promise<boolean>
  /** Forgets a scan and its bytes. Refused while its upload is in flight. */
  remove(localId: string): Promise<'removed' | 'busy' | 'missing'>
  subscribe(listener: () => void): () => void
}

/** The session part of an upload key (uploadKeyOf). */
const sessionOfKey = (uploadKey: string): string => uploadKey.slice(0, uploadKey.lastIndexOf(':'))

const byCreatedOldestFirst = (a: ScanOutboxRecord, b: ScanOutboxRecord): number => a.createdAt - b.createdAt
const byCreatedNewestFirst = (a: ScanOutboxRecord, b: ScanOutboxRecord): number => b.createdAt - a.createdAt
const bySyncedNewestFirst = (a: ScanOutboxRecord, b: ScanOutboxRecord): number => (b.syncedAt ?? 0) - (a.syncedAt ?? 0)

function refusedNotice(localId: string, status: number): QueueNotice {
  return {
    type: 'offline-rejected',
    queueId: localId,
    url: UPLOAD_PATH,
    status,
    message: status === 413
      ? 'A scan is too large for the server. It is kept on this phone: open Scans on this phone to delete it.'
      : `The server refused a scan (${status}). It is kept on this phone: open Scans on this phone to retry it or delete it.`,
  }
}

export function createScanOutbox(env: ScanOutboxEnv): ScanOutbox {
  const maxGlbBytes = env.maxGlbBytes ?? UPLOAD_MAX_GLB_BYTES
  const rows = new Map<string, ScanOutboxRecord>()
  const listeners = new Set<() => void>()
  /** Rows whose upload is being sent right now, from the moment a send starts until its answer is applied. */
  const inFlight = new Set<string>()
  // Discard ends the walk. An export still building its GLB can reach capture even after the deletion finishes.
  const discardedWalks = new Set<string>()
  /** The same for the sessions of `discardSessions`, whose exports go whether they were autosaves or not. */
  const discardedSessions = new Set<string>()
  const discarded = (scan: Pick<CapturedScan, 'scanKey' | 'autoSaved'> & (Pick<CapturedScan, 'sessionId'> | Pick<ScanOutboxRecord, 'uploadKey'>)): boolean =>
    (scan.autoSaved && scan.scanKey !== null && discardedWalks.has(scan.scanKey))
    || discardedSessions.has('uploadKey' in scan ? sessionOfKey(scan.uploadKey) : scan.sessionId ?? NO_SESSION)
  const cancelled: CaptureResult = { outcome: 'failed', reason: 'the walk was discarded', localId: null }
  /** The row held for each scan (CapturedScan.hold), by its scan key. In memory only, so the next page sends what this one left. */
  const held = new Map<string, string>()
  const isHeld = (row: ScanOutboxRecord): boolean => row.scanKey !== null && held.get(row.scanKey) === row.localId
  let writes: Promise<unknown> = Promise.resolve()
  /** One send at a time: a scan's upload never overlaps another's. */
  let lane: Promise<unknown> = Promise.resolve()
  /** The upload being sent, by its key, to stop it with. */
  const sending = new Map<string, AbortController>()
  let running: Promise<void> | null = null
  let rerun: { force: boolean } | null = null

  const notify = (notice: QueueNotice): void => {
    try {
      env.notify(notice)
    } catch (error) {
      console.warn('[scan-outbox] a notice could not be shown:', error)
    }
  }

  /** Writes run in the order their changes were made, one after another. A failed write is logged, and the next still runs. */
  const write = (work: () => Promise<unknown>): Promise<unknown> => {
    const done = writes.then(work)
    writes = done.catch((error: unknown) => {
      console.warn('[scan-outbox] a change could not be written:', error)
    })
    return done
  }

  const announce = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.warn('[scan-outbox] a listener failed:', error)
      }
    }
  }

  const persist = (row: ScanOutboxRecord): void => {
    rows.set(row.localId, row)
    void write(() => env.store.put(row))
    announce()
  }

  const absorb = (listed: ScanOutboxRecord[]): void => {
    for (const row of listed) rows.set(row.localId, row)
    const at = env.now()
    for (const row of listed) {
      // A page that stopped during a send left the row uploading. Nothing is sending now, so it is due again.
      if (row.state === 'uploading') persist(nextRecord(row, { type: 'interrupted', at }))
      // A body a page left behind after its scan was synced is dropped now.
      else if (row.state === 'synced') void write(() => env.store.dropBody(row.localId))
    }
  }

  let loaded: Promise<void> | null = null
  const load = (): Promise<void> => {
    loaded ??= env.store.list().then(absorb, (error: unknown) => {
      loaded = null
      throw error
    })
    return loaded
  }

  const sendable = (row: ScanOutboxRecord, at: number, force: boolean): boolean =>
    !discarded(row) && !isHeld(row) && (row.state === 'local' || row.state === 'queued') && (force || row.nextAttemptAt <= at)

  const inLane = <T>(work: () => Promise<T>): Promise<T> => {
    const run = lane.then(work)
    lane = run.catch(() => undefined)
    return run
  }

  const pruneSynced = (): void => {
    const synced = [...rows.values()].filter((row) => row.state === 'synced').sort(bySyncedNewestFirst)
    const old = synced.slice(SYNCED_KEPT)
    for (const row of old) {
      rows.delete(row.localId)
      void write(() => env.store.remove(row.localId))
    }
    if (old.length > 0) announce()
  }

  /** Applies a change to a row, and what the person is told of it when the change came from the background. */
  const apply = (localId: string, event: ScanOutboxEvent, background: boolean, status = 0): ScanOutboxRecord | null => {
    const row = rows.get(localId)
    if (!row || discarded(row)) return null
    const next = nextRecord(row, event)
    persist(next)
    if (event.type === 'synced') {
      void write(() => env.store.dropBody(localId))
      pruneSynced()
      if (background) {
        notify({ type: 'offline-flushed', queueId: localId, ok: true, status: 200 })
        try {
          env.synced(next)
        } catch (error) {
          console.warn('[scan-outbox] a synced scan could not be told on:', error)
        }
      }
    } else if (background && event.type === 'refused') {
      notify(refusedNotice(localId, status))
    } else if (background && event.type === 'tried-again' && next.state === 'failed') {
      notify({
        type: 'offline-gave-up',
        queueId: localId,
        url: UPLOAD_PATH,
        attempts: next.attempts,
        lastError: event.reason,
        message: `Gave up sending a scan after ${next.attempts} tries. It is kept on this phone: open Scans on this phone to try again.`,
      })
    }
    return next
  }

  const attempt = async (target: ScanDestination, body: ScanBody, filename: string, uploadKey: string, onProgress?: UploadProgress): Promise<SendVerdict> => {
    const stop = new AbortController()
    sending.set(uploadKey, stop)
    try {
      return await verdictOf(await env.send(body, filename, uploadKey, onProgress, target, stop.signal))
    } catch {
      return env.online() ? { kind: 'tried-again', reason: 'could not reach the server', status: 0 } : { kind: 'waiting' }
    } finally {
      sending.delete(uploadKey)
    }
  }

  /** Asks the place for the room a scan brings. An answer that takes longer than ROOM_ANSWER_MS is none. */
  const askForRoom = (room: NewRoom, target: ScanDestination): Promise<RoomAnswer> =>
    withinTime(env.addRoom(room, target), ROOM_ANSWER_MS).catch((): RoomAnswer => ({ kind: 'not-now', status: 0 }))

  /**
   * With the server away a scan waits, as with no connection: nothing is sent or counted and it goes as soon as the server
   * answers. A try that fails after the server answered is counted (an upload a proxy cuts off every time).
   */
  const serverAnswers = (): Promise<boolean> => env.serverAnswers().catch(() => false)

  /**
   * The row after a check of its server and account that didn't pass. A server that doesn't answer can't say whose the
   * scan is, so the scan waits for it, as with no connection, and is checked again once it answers. Otherwise the scan
   * is held for its own server and account.
   */
  const notVerified = async (localId: string, target: ScanDestination, background: boolean): Promise<ScanOutboxRecord | null> => {
    const away = (env.server?.() ?? target.server) === target.server && !(await serverAnswers())
    const row = rows.get(localId)
    if (!row) return null
    const kept = row.state !== 'uploading' && row.reason === (away ? WAITING : DESTINATION_WAIT)
    return kept ? row : apply(localId, { type: away ? 'waiting' : 'destination', at: env.now() }, background)
  }

  /** Why a scan waits for its room, as a try's verdict. */
  const roomVerdict = (status: number): SendVerdict => {
    if (status > 0) return { kind: 'tried-again', reason: `the server could not add its room (${status})`, status }
    return env.online() ? { kind: 'tried-again', reason: 'could not reach the server', status } : { kind: 'waiting' }
  }

  /** The row after a try that didn't hand the scan over, or did. `room` counts a failed write of the room. */
  const settle = (localId: string, verdict: SendVerdict, background: boolean, room = false): ScanOutboxRecord | null => {
    if (verdict.kind === 'synced') return apply(localId, { type: 'synced', filename: verdict.filename, ...syncReceipt(verdict.syncPointStatus), at: env.now() }, background)
    if (verdict.kind === 'waiting') return apply(localId, { type: 'waiting', at: env.now() }, background)
    // The deletion did not find it here (discardSessions): the phone could not read its scans then, say. It was said to go too.
    if (verdict.kind === 'withdrawn') {
      const row = rows.get(localId)
      rows.delete(localId)
      void write(() => env.store.remove(localId))
      announce()
      if (row) env.withdrawn?.(row)
      return null
    }
    if (verdict.kind === 'tried-again') {
      if (verdict.status === 403) return apply(localId, { type: 'held', destination: true, at: env.now() }, background)
      if (SIGN_IN_STATUSES.includes(verdict.status)) return apply(localId, { type: 'held', at: env.now() }, background)
      const delayMs = backoffMs((rows.get(localId)?.attempts ?? 0) + 1, env.random())
      return apply(localId, { type: 'tried-again', reason: verdict.reason, delayMs, ...(room ? { room } : {}), at: env.now() }, background, verdict.status)
    }
    return apply(localId, { type: 'refused', reason: verdict.reason, at: env.now() }, background, verdict.status)
  }

  /** One try for a row. Runs in the lane. Returns the row as the try left it, or null when the row is gone. */
  const sendOne = async (localId: string, background: boolean, force: boolean, onProgress?: UploadProgress): Promise<ScanOutboxRecord | null> => {
    inFlight.add(localId)
    try {
      const row = rows.get(localId)
      if (!row || !sendable(row, env.now(), force)) return row ?? null
      const target = row.destination
      const hold = () => apply(localId, { type: 'destination', at: env.now() }, background)
      if (!target) return row.reason === UNBOUND_WAIT ? row : hold()
      if (row.sizeBytes > maxGlbBytes) {
        return apply(localId, {
          type: 'refused',
          reason: `too large to send: ${megabytes(row.sizeBytes)} MB, and the largest scan the app sends is ${megabytes(maxGlbBytes)} MB`,
          at: env.now(),
        }, background, 413)
      }
      if (!await env.verifyDestination(target).catch(() => false) || !env.destinationCurrent(target)) {
        return notVerified(localId, target, background)
      }
      if (discarded(row)) return null
      apply(localId, { type: 'sending', at: env.now() }, background)
      const kept = await env.store.body(localId).catch(() => null)
      if (discarded(row)) return null
      if (kept === null) return settle(localId, { kind: 'tried-again', reason: 'its copy on this phone could not be read', status: 0 }, background)
      // Whether or not an earlier run's photos could be deleted, they are not sent.
      const body = row.run === env.run?.() ? kept : { ...kept, crops: [] }
      // A pass on the timer asked before this, so that a scan which waits doesn't change its state every 15 s.
      if (force && !(await serverAnswers())) return settle(localId, { kind: 'waiting' }, background)
      if (discarded(row)) return null
      // Home or autosave can renew the identity while /health is pending.
      // During parsing the old subject is deliberately unavailable. Wait for
      // that check, then compare the original target again before dispatch.
      const checking = env.pendingDestination?.()
      if (checking && !await checking.catch(() => null)) return notVerified(localId, target, background)
      if (discarded(row)) return null
      if (!env.destinationCurrent(target)) return hold()
      if (!row.newRoom && (!await env.verifyDestination(target).catch(() => false) || !env.destinationCurrent(target))) {
        return notVerified(localId, target, background)
      }
      if (discarded(row)) return null
      if (!row.newRoom) return settle(localId, await attempt(target, body, row.filename, row.uploadKey, onProgress), background)
      let areaId = row.filedIn
      if (areaId === undefined) {
        const answer = await askForRoom(row.newRoom, target)
        const renewing = env.pendingDestination?.()
        if (renewing && !await renewing.catch(() => null)) return notVerified(localId, target, background)
        if (discarded(row)) return null
        if (!env.destinationCurrent(target)) return hold()
        if (answer.kind === 'not-now') return settle(localId, roomVerdict(answer.status), background)
        if (answer.kind === 'not-written' && (row.roomTries ?? 0) + 1 < MAX_ROOM_TRIES) {
          return settle(localId, roomVerdict(answer.status), background, true)
        }
        areaId = answer.kind === 'room' ? answer.areaId : null
        apply(localId, { type: 'filed', areaId, at: env.now() }, background)
      }
      if (!await env.verifyDestination(target).catch(() => false) || !env.destinationCurrent(target)) {
        return notVerified(localId, target, background)
      }
      if (discarded(row)) return null
      return settle(localId, await attempt(target, bodyFiledIn(body, areaId), row.filename, row.uploadKey, onProgress), background)
    } finally {
      inFlight.delete(localId)
    }
  }

  /**
   * An autosave is the whole walk so far, so a newer autosave of a scan makes an older one out of date. Every older
   * autosave of the scan the server does not hold goes, waiting or refused, and never one being sent. So a walk the server
   * keeps refusing holds one copy on the phone, not one per autosave. A manual export is never superseded.
   */
  const supersedeOlder = (record: ScanOutboxRecord): void => {
    if (!record.autoSaved || record.scanKey === null) return
    for (const older of [...rows.values()]) {
      if (older.localId === record.localId || older.scanKey !== record.scanKey || !older.autoSaved) continue
      if (!older.destination || !record.destination || !sameDestination(older.destination, record.destination)) continue
      if (older.state === 'uploading' || older.state === 'synced') continue
      if (inFlight.has(older.localId)) continue
      rows.delete(older.localId)
      void write(() => env.store.remove(older.localId))
    }
  }

  const sendUnkept = async (scan: CapturedScan, uploadKey: string): Promise<CaptureResult> => {
    if (!env.online()) return { outcome: 'failed', reason: 'it could not be kept on this phone, and the phone is offline', localId: null }
    if (discarded(scan)) return cancelled
    const target = scan.destination
    if (!target) return { outcome: 'failed', reason: UNBOUND_WAIT, localId: null }
    const changed: CaptureResult = { outcome: 'failed', reason: DESTINATION_WAIT, localId: null }
    if (!await env.verifyDestination(target).catch(() => false) || !env.destinationCurrent(target)) return changed
    if (discarded(scan)) return cancelled
    let { body } = scan
    if (scan.newRoom) {
      const answer = await askForRoom(scan.newRoom, target)
      const renewing = env.pendingDestination?.()
      if (renewing && !await renewing.catch(() => null)) return changed
      if (discarded(scan)) return cancelled
      if (!env.destinationCurrent(target)) return changed
      // No answer, or a sign-in first: the upload would end the same way. The walk is still open, so it can be saved again.
      if (answer.kind === 'not-now') {
        const wait = roomVerdict(answer.status)
        return { outcome: 'failed', reason: wait.kind === 'tried-again' ? wait.reason : 'the phone lost its connection', localId: null }
      }
      body = bodyFiledIn(body, answer.kind === 'room' ? answer.areaId : null)
      if (!await env.verifyDestination(target).catch(() => false) || !env.destinationCurrent(target)) return changed
      if (discarded(scan)) return cancelled
    }
    // This is the only copy. Finish must wait for the result, even if the upload takes more than 20 seconds.
    const verdict = await attempt(target, body, scan.filename, uploadKey)
    if (verdict.kind === 'synced') return { outcome: 'uploaded', filename: verdict.filename, ...syncReceipt(verdict.syncPointStatus) }
    return { outcome: 'failed', reason: verdict.kind === 'waiting' ? 'the phone lost its connection' : verdict.reason, localId: null }
  }

  const capture = async (scan: CapturedScan): Promise<CaptureResult> => {
    const at = env.now()
    const online = env.online()
    const localId = env.newId ? env.newId(at) : newLocalId(at, env.random())
    const uploadKey = uploadKeyOf(scan.sessionId, localId)
    const run = env.run?.()
    // Copy only the identity fields, before even waiting for IndexedDB.
    const destination = scan.destination ? {
      server: scan.destination.server,
      subject: scan.destination.subject,
      ...(scan.destination.hubScope ? { hubScope: scan.destination.hubScope } : {}),
    } : null
    const readable = await withinTime(load(), READ_WAIT_MS).then(() => true, (error: unknown) => {
      console.warn('[scan-outbox] the outbox could not be read:', error)
      return false
    })
    if (discarded(scan)) return cancelled
    const { scanKey } = scan
    const before = scanKey === null ? undefined : held.get(scanKey)
    const record: ScanOutboxRecord = {
      localId,
      ...(destination ? { destination } : {}),
      filename: scan.filename,
      createdAt: at,
      updatedAt: at,
      ...(run !== undefined ? { run } : {}),
      sizeBytes: scan.body.glb.byteLength,
      objectIds: [...scan.objectIds],
      scanKey: scan.scanKey,
      autoSaved: scan.autoSaved,
      ...(scan.walk ? { walk: { ...scan.walk } } : {}),
      ...(scan.syncPointRequested ? { syncPointRequested: true } : {}),
      ...(scan.newRoom ? { newRoom: { projectId: scan.newRoom.projectId, area: { ...scan.newRoom.area } } } : {}),
      ...(scan.projectId ? { projectId: scan.projectId } : {}),
      ...(scan.areaId ? { areaId: scan.areaId } : {}),
      uploadKey,
      state: online ? 'queued' : 'local',
      attempts: 0,
      nextAttemptAt: 0,
      reason: destination ? null : UNBOUND_WAIT,
      serverFilename: null,
      syncedAt: null,
    }
    try {
      if (!readable) throw new Error('the outbox is not readable')
      // Kept before anything is sent: a page that dies mid-upload leaves the scan here, not in memory.
      await write(() => env.store.add(record, scan.body, before))
    } catch (error) {
      console.warn('[scan-outbox] the scan could not be kept on this phone:', error)
      if (scan.hold) return { outcome: 'failed', reason: 'it could not be kept on this phone', localId: null }
      // With a held copy the walk is not lost if this send fails.
      if (before === undefined) notify({ type: 'offline-queue-failed', url: UPLOAD_PATH, message: NOT_KEPT })
      const sent = await inLane(() => sendUnkept({ ...scan, destination }, uploadKey))
      if (before !== undefined && sent.outcome === 'uploaded') {
        await remove(before)
        // Deleted before the page hears that the scan is up and starts again: the next page would send this copy too.
        await writes
      }
      return sent
    }
    if (discarded(scan)) return cancelled
    rows.set(localId, record)
    if (before !== undefined) rows.delete(before)
    if (scanKey !== null) {
      if (scan.hold) held.set(scanKey, localId)
      else held.delete(scanKey)
    }
    supersedeOlder(record)
    announce()
    if (scan.hold) return { outcome: 'queued', localId }
    if (!online) {
      notify({ type: 'offline-queued', queueId: localId, url: UPLOAD_PATH, method: 'POST', kind: 'scan' })
      return { outcome: 'queued', localId }
    }
    const after = await inLane(() => sendOne(localId, false, true, scan.onProgress))
    if (discarded(scan) || !after) return cancelled
    if (after.state === 'synced' && after.serverFilename !== null) return { outcome: 'uploaded', filename: after.serverFilename, ...syncReceipt(after.syncPointStatus) }
    if (after.state === 'failed') return { outcome: 'failed', reason: after.reason ?? 'the server refused it', localId }
    if (after.reason === SIGN_IN_WAIT || after.reason === DESTINATION_WAIT) return { outcome: 'queued', localId, heldForSignIn: true }
    return { outcome: 'queued', localId }
  }

  const pass = async (force: boolean): Promise<void> => {
    await load()
    for (const listed of [...rows.values()].sort(byCreatedOldestFirst)) {
      if (!env.online()) return
      const row = rows.get(listed.localId)
      if (!row || !sendable(row, env.now(), force)) continue
      const away = await inLane(async () => {
        if (!force && !(await serverAnswers())) return true
        return (await sendOne(row.localId, true, force))?.reason === WAITING
      })
      // The other scans would wait for the same server.
      if (away) return
    }
  }

  const flush = (trigger: FlushTrigger): Promise<void> => {
    // A request from the online event or a retry skips the waits: the connection is what has changed, or the person asked.
    const force = trigger === 'online' || trigger === 'retry'
    if (running) {
      rerun = { force: (rerun?.force ?? false) || force }
      return running
    }
    running = (async () => {
      let next: { force: boolean } | null = { force }
      try {
        while (next) {
          rerun = null
          try {
            await pass(next.force)
          } catch (error) {
            console.warn('[scan-outbox] a pass failed:', error)
          }
          next = rerun
        }
      } finally {
        running = null
      }
    })()
    return running
  }

  const start = async (): Promise<void> => {
    await load()
    await flush('load')
  }

  const list = async (): Promise<ScanOutboxRecord[]> => {
    await load()
    return [...rows.values()].sort(byCreatedNewestFirst)
  }

  const retry = async (localId: string): Promise<boolean> => {
    await load()
    const row = rows.get(localId)
    if (!row || discarded(row) || (row.state !== 'failed' && row.state !== 'queued' && row.state !== 'local')) return false
    if (row.scanKey !== null && isHeld(row)) held.delete(row.scanKey)
    persist(nextRecord(row, { type: 'retry', at: env.now() }))
    void flush('retry')
    return true
  }

  const discardAutosaves = async (scanKey: string): Promise<void> => {
    // Stop new sends immediately. An upload already sent cannot be recalled, but its reply must not schedule a retry.
    discardedWalks.add(scanKey)
    await load()
    // Read behind any add already under way, including one whose capture never made it into the in-memory map.
    // Await the actual deletion before Home can reload and start another pass.
    await write(async () => {
      for (const row of await env.store.list()) {
        if (row.scanKey !== scanKey || !(row.autoSaved || isHeld(row)) || row.state === 'synced') continue
        await env.store.remove(row.localId)
        rows.delete(row.localId)
      }
    })
    held.delete(scanKey)
    announce()
  }

  const discardSessions = async (sessionIds: readonly string[]): Promise<ScanOutboxRecord[]> => {
    await load()
    // While an account check runs no row matches the account signed in now.
    await env.pendingDestination?.()?.catch(() => null)
    const sessions = new Set(sessionIds)
    const isOne = (row: ScanOutboxRecord): boolean => row.state !== 'synced' && sessions.has(sessionOfKey(row.uploadKey))
    // Nor once the app has a new token, until the server is asked again.
    const unsure = [...rows.values()].find((row) => isOne(row) && row.destination && !env.destinationCurrent(row.destination))
    if (unsure?.destination) await env.verifyDestination(unsure.destination).catch(() => false)
    for (const row of rows.values()) {
      if (isOne(row) && row.destination && !env.destinationCurrent(row.destination)) sessions.delete(sessionOfKey(row.uploadKey))
    }
    for (const id of sessions) discardedSessions.add(id)
    for (const [uploadKey, stop] of sending) if (sessions.has(sessionOfKey(uploadKey))) stop.abort()
    const gone: ScanOutboxRecord[] = []
    // Read behind any add already under way, as discardAutosaves does.
    await write(async () => {
      for (const row of await env.store.list()) {
        if (!isOne(row)) continue
        await env.store.remove(row.localId)
        rows.delete(row.localId)
        gone.push(row)
      }
    })
    if (gone.length > 0) announce()
    return gone
  }

  const remove = async (localId: string): Promise<'removed' | 'busy' | 'missing'> => {
    await load()
    if (inFlight.has(localId)) return 'busy'
    const row = rows.get(localId)
    if (!row) return 'missing'
    if (row.state === 'uploading') return 'busy'
    rows.delete(localId)
    void write(() => env.store.remove(localId))
    announce()
    return 'removed'
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { capture, discardAutosaves, discardSessions, flush, start, list, retry, remove, subscribe }
}
