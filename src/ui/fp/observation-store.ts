/** Quick capture is useful before a Place exists. Keep a draft independent of room
 * reconstruction and never infer its owner or permission to upload from a room name. */
import { OBSERVATIONS_PATH, type FieldObservation, type ObservationReceipt } from '../../shared/field-observation.ts'
import { SCAN_SERVER_CHANGE_EVENT, apiCredentials, capturePlaceRequest, isNativeShell, sendNativeQueueRequest } from '../../shared/api-base.ts'
import { stopNativeDeliveries } from '../../shared/field-dispatch.ts'
import { PLACE_ACCESS_ENDED, hubLoginScope } from '../../shared/place-access.ts'
import { FIELD_OBSERVATIONS_DB_NAME } from '../../shared/storage-keys.ts'
import { captureDestination, destinationServer, placeOwnerHeaders, startDestination, verifyDestination, type ScanDestination } from '../../shared/scan-destination.ts'

export type Draft = {
  data: FieldObservation
  /** Only a deliberate Send adds this field. Subsequent changes always require a fresh Send. */
  queued?: boolean
  /** Explicit native dispatch. Never replay the body from a second queue. */
  delivery?: string
  /** Exact server revision these local edits started from. */
  baseUpdatedAt?: number
  receivedAt?: number
  conflict?: boolean
}

export type DraftSummary = Omit<Draft, 'data'> & {
  id: string
  title: string
  updatedAt: number
  room?: string
  project?: string
  remaining: number
  total: number
}

export function summary({ data, ...status }: Draft): DraftSummary {
  const { id, title, updatedAt, room, project, checklist } = data
  return { id, title, updatedAt, room, project, ...status, total: checklist.length, remaining: checklist.filter(t => t.review !== 'verified').length }
}

export function fileKey(owner: ScanDestination | null, server: string | null, scope: string | null): string {
  if (owner?.subject && owner.server === server) return JSON.stringify(['account', owner.server, owner.subject])
  if (!scope) throw Error('This device cannot keep a private draft.')
  return JSON.stringify(['local', server, scope])
}

export async function observationScope() {
  const live = capturePlaceRequest()
  const server = destinationServer()
  const destination = server ? await startDestination() : null
  if (!live()) throw Error('Sign-in changed. Open Quick capture again.')
  // A failed whoami is not a guest login. It must never expose a previous
  // unbound inbox to a different signed-in user of the same browser.
  if (server && !destination) throw Error('Reconnect to confirm the account for this inbox.')
  const owner = destination?.subject ? destination : null
  const local = owner ? null : hubLoginScope()
  const key = fileKey(owner, server, local)
  const invalid = new AbortController()
  const current = () => {
    if (invalid.signal.aborted || !live() || destinationServer() !== server) return false
    if (!owner) return !captureDestination()?.subject && hubLoginScope() === local
    return captureDestination()?.subject === owner.subject
  }
  return { key, owner, current, invalid }
}
export type ObservationScope = Awaited<ReturnType<typeof observationScope>>

export function bindObservationScope(doc: Document, scope: ObservationScope, close: () => void): () => void {
  const win = doc.defaultView!
  const guard = async () => {
    if (doc.hidden) return
    if (scope.owner && win.navigator.onLine) await verifyDestination(scope.owner)
    if (!scope.current()) scope.invalid.abort()
  }
  const end = () => scope.invalid.abort()
  doc.addEventListener('visibilitychange', guard)
  win.addEventListener('online', guard)
  win.addEventListener(PLACE_ACCESS_ENDED, end)
  win.addEventListener(SCAN_SERVER_CHANGE_EVENT, end)
  scope.invalid.signal.addEventListener('abort', close)
  return () => {
    doc.removeEventListener('visibilitychange', guard)
    win.removeEventListener('online', guard)
    win.removeEventListener(PLACE_ACCESS_ENDED, end)
    win.removeEventListener(SCAN_SERVER_CHANGE_EVENT, end)
    scope.invalid.signal.removeEventListener('abort', close)
  }
}

let database: Promise<IDBDatabase> | undefined
function db(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(FIELD_OBSERVATIONS_DB_NAME, 1)
      open.onupgradeneeded = () => {
        open.result.createObjectStore('drafts')
        // Listing an inbox must never load a visit's videos into memory.
        open.result.createObjectStore('index')
      }
      open.onsuccess = () => {
        open.result.onversionchange = () => { open.result.close(); database = undefined }
        resolve(open.result)
      }
      open.onerror = () => reject(open.error)
    }).catch(err => { database = undefined; throw err })
  }
  return database
}

export async function listDrafts(key: string): Promise<DraftSummary[]> {
  const database = await db()
  return new Promise((resolve, reject) => {
    const request = database.transaction('index').objectStore('index').getAll(IDBKeyRange.bound([key], [key, []]))
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve((request.result as DraftSummary[]).sort((a, b) => b.updatedAt - a.updatedAt))
  })
}

export async function readDraft(key: string, id: string): Promise<Draft | undefined> {
  const database = await db()
  return new Promise((resolve, reject) => {
    const request = database.transaction('drafts').objectStore('drafts').get([key, id])
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

/** Conditional replacement inside one transaction. A late receipt cannot overwrite
 * a newer draft or resurrect a discarded one. Undefined previous means insert only. */
export async function replaceDraft(key: string, id: string, previous: number | undefined, next?: Draft, delivery?: string): Promise<boolean> {
  const database = await db()
  return new Promise((resolve, reject) => {
    let changed = false
    const tx = database.transaction(['drafts', 'index'], 'readwrite')
    const store = tx.objectStore('drafts')
    const index = tx.objectStore('index')
    const request = index.get([key, id])
    tx.oncomplete = () => resolve(changed)
    tx.onabort = () => reject(tx.error)
    request.onsuccess = () => {
      // Dispatch changes do not advance the content timestamp. Another open
      // editor must not replace a native job or start a second dispatch.
      if (request.result?.updatedAt !== previous || request.result?.delivery !== delivery) return
      if (next?.delivery && !delivery && (request.result?.queued || request.result?.receivedAt)) return
      if (next && next.data.id !== id) {
        // Keep both sides of a conflict. Move just this local draft into a
        // new key atomically, freeing the original key for a server pull.
        if (!request.result?.conflict) return
        store.add(next, [key, next.data.id])
        index.add(summary(next), [key, next.data.id])
        store.delete([key, id])
        index.delete([key, id])
      } else if (next) {
        store.put(next, [key, id])
        index.put(summary(next), [key, id])
      } else {
        store.delete([key, id])
        index.delete([key, id])
      }
      changed = true
    }
  })
}

export async function privateRequest(scope: ObservationScope, suffix: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown, pending?: FieldObservation): Promise<Response> {
  const { owner, current } = scope
  if (!owner?.subject || !current() || !await verifyDestination(owner) || !current()) {
    if (!current()) scope.invalid.abort()
    throw Error('Account unavailable.')
  }
  if (pending) {
    const latest = await readDraft(scope.key, pending.id)
    if (!current() || !latest?.queued || latest.data.updatedAt !== pending.updatedAt) throw Error('Draft changed.')
  }
  const headers = new Headers(placeOwnerHeaders(owner))
  if (body) headers.set('Content-Type', 'application/json')
  const url = owner.server + OBSERVATIONS_PATH + suffix
  const init: RequestInit = {
    method, headers, cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(30_000), body: body ? JSON.stringify(body) : undefined,
  }
  // Keep the bearer inside api-base and require the checked server's current
  // signed session. Never fall back to a cookie or an anonymous native send.
  const request = isNativeShell()
    ? sendNativeQueueRequest(fetch, url, init, true)
    : fetch(url, { ...init, credentials: apiCredentials() })
  if (!request) throw Error('Sign in to send.')
  const response = await request
  if (!current() || response.status === 401 || response.status === 403) {
    scope.invalid.abort()
    throw Error('Account changed.')
  }
  return response
}

export function matchesReceipt(data: FieldObservation, receipt: ObservationReceipt | null): boolean {
  return !!receipt && receipt.id === data.id && receipt.updatedAt === data.updatedAt && Number.isSafeInteger(receipt.receivedAt) && receipt.receivedAt > 0
}

export async function sendDraft(scope: ObservationScope, id: string): Promise<void> {
  const record = await readDraft(scope.key, id)
  if (!record?.queued || !scope.current()) return
  if (record.delivery) return
  const { data, baseUpdatedAt } = record
  const query = baseUpdatedAt === undefined ? '' : '?baseUpdatedAt=' + baseUpdatedAt
  const response = await privateRequest(scope, query, 'POST', data, data)
  const receipt = response.ok ? await response.json() : null
  if (!scope.current()) return
  if (response.status === 409) await replaceDraft(scope.key, id, data.updatedAt, { data, baseUpdatedAt, conflict: true })
  else if (matchesReceipt(data, receipt)) await replaceDraft(scope.key, id, data.updatedAt, { data, receivedAt: receipt.receivedAt })
  else if (response.status === 400 || response.status === 413) await replaceDraft(scope.key, id, data.updatedAt, { data, baseUpdatedAt })
}

/** Drain only on the active page, on returning online, resume or a fresh start. */
let installed = false
export function watchDrafts(win: Window): void {
  if (installed || !win.document || typeof win.setInterval !== 'function') return
  try { if (!win.indexedDB) return } catch { return }
  installed = true
  const cancel = () => { void stopNativeDeliveries() }
  win.addEventListener(PLACE_ACCESS_ENDED, cancel)
  win.addEventListener(SCAN_SERVER_CHANGE_EVENT, cancel)
  let busy = false
  async function drain() {
    if (busy || !win.navigator.onLine || win.document.hidden) return
    busy = true
    try {
      // Don't make a login request on every app launch. Only check for work
      // when the authenticated account is already known.
      const destination = captureDestination()
      if (!destination?.subject) return
      const key = fileKey(destination, destination.server, null)
      const pending = (await listDrafts(key)).filter(d => d.queued && !d.delivery)
      if (!pending.length) return
      const scope = await observationScope()
      if (scope.key !== key || !scope.owner) return
      for (const row of pending) await sendDraft(scope, row.id)
    } catch { /* The original record stays queued. */ }
    finally { busy = false }
  }
  win.addEventListener('online', drain)
  win.document.addEventListener('visibilitychange', drain)
  win.setTimeout(drain, 5000)
  win.setInterval(drain, 60_000)
}
