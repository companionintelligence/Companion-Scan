/**
 * The editor's client for a scan's place on Earth and its name and notes: `GET`/`PUT /worlds/:slug/scans/:scanId/geo-pose`
 * (server/world/scan_geo_routes.ts) and `GET`/`PUT /worlds/:slug/scans/:scanId/details` (server/world/scan_details.ts).
 *
 * Both saves are a compare-and-swap on the revision the editor read, as `saveGeoreference` (./georef-client.ts) is for a
 * Place's location, and for the same reason they are never queued: a save is a deliberate act, and a replay of a stale revision
 * would lose to whatever was saved meanwhile after the person had been told it had worked. So each save carries the no-queue
 * header where a worker could queue it (`env.noQueue`), a save that cannot reach the server fails at once ("needs a
 * connection"), and a 202 from a service worker that queued it anyway is read as not delivered. So is a proxy's own 404 while
 * the Scan app behind it restarts (isProxyRefusal): it is no word on whether the scan is there.
 *
 * The caller hands in `url`: the editor's world routes carry its access token (`withAccessToken`, src/viewer/viewer.ts),
 * which this module never sees. Nothing here throws.
 */
import { isProxyRefusal, isQueuedOffline } from '../shared/offline-queue.ts'
import type { ScanGeoPoseReply } from './scan-geo.ts'
import type { ScanEarthAnchor } from './types.ts'

export type { ScanGeoPoseReply }

/** What the editor says when a save could not reach the server. */
export const SCAN_SAVE_NEEDS_CONNECTION = 'Saving needs a connection to the Scan server.'

export interface ScanGeoClientEnv {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>
  /** A server path as the address to request, with whatever the page adds to it (its access token). */
  url: (path: string) => string
  /**
   * Headers that keep a service worker from queueing a save: `noQueueHeaders` (src/project/frame-sync.ts), which sends the
   * no-queue header only where a worker could queue the request at all, so a cross-origin request needs no preflight for it.
   */
  noQueue?: () => Record<string, string>
  /** Longest one request may take, ms. */
  requestTimeoutMs?: number
}

/** The longest a read or save may take before the editor says it failed. Adopted, not measured (ADR 0005 rule 5). */
export const SCAN_GEO_REQUEST_TIMEOUT_MS = 15_000

/** What happened to one save of a scan's place on Earth. */
export type ScanGeoSaveOutcome =
  | { status: 'saved'; reply: ScanGeoPoseReply; unchanged: boolean }
  | { status: 'conflict'; current: ScanGeoPoseReply }
  | { status: 'invalid'; reasons: string[] }
  | { status: 'refused'; reason: string; message: string }
  | { status: 'failed'; reason: string; offline: boolean }

/** A scan's name and notes as the details route answers them. Mirrors `ScanDetailsReply` in server/world/scan_details.ts. */
export interface ScanDetailsAnswer {
  scanId: string
  filename: string
  revision: number
  name: string
  notes: string | null
  /**
   * Whether the name is one a person saved (nameSaved, src/world/scan-name.ts). Absent from a server older than it, which
   * takes no `own` in a save either.
   */
  own?: boolean
}

export type ScanDetailsSaveOutcome =
  | { status: 'saved'; details: ScanDetailsAnswer; unchanged: boolean }
  | { status: 'conflict'; current: ScanDetailsAnswer }
  | { status: 'invalid'; reasons: string[] }
  /** `httpStatus` is the server's answer, absent when there was none: whether trying again can help. */
  | { status: 'failed'; reason: string; offline: boolean; httpStatus?: number }

function geoPosePath(slug: string, scanId: string): string {
  return `/worlds/${encodeURIComponent(slug)}/scans/${encodeURIComponent(scanId)}/geo-pose`
}

function detailsPath(slug: string, scanId: string): string {
  return `/worlds/${encodeURIComponent(slug)}/scans/${encodeURIComponent(scanId)}/details`
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await response.json()
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
  } catch {
    return null
  }
}

async function fetchWithin(env: ScanGeoClientEnv, path: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), env.requestTimeoutMs ?? SCAN_GEO_REQUEST_TIMEOUT_MS)
  try {
    return await env.fetchFn(env.url(path), { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/** A reply that has what the editor reads: the scan's ids, its revision and its placement. Anything else is not one. */
export function readScanGeoPoseReply(body: unknown): ScanGeoPoseReply | null {
  if (!body || typeof body !== 'object') return null
  const reply = body as Partial<ScanGeoPoseReply>
  if (typeof reply.scanId !== 'string' || typeof reply.filename !== 'string' || typeof reply.revision !== 'number') return null
  if (!Array.isArray(reply.placement) || reply.placement.length !== 16 || !reply.placement.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (typeof reply.maxRadiusM !== 'number') return null
  return {
    scanId: reply.scanId,
    filename: reply.filename,
    name: typeof reply.name === 'string' ? reply.name : reply.filename,
    revision: reply.revision,
    frame: reply.frame ?? null,
    frameProblem: reply.frameProblem ?? null,
    pose: reply.pose ?? null,
    poseProblem: reply.poseProblem ?? null,
    anchor: reply.anchor ?? null,
    anchorHeld: typeof reply.anchorHeld === 'boolean' ? reply.anchorHeld : null,
    placement: [...reply.placement],
    calibratedPlacement: Array.isArray(reply.calibratedPlacement) ? [...reply.calibratedPlacement] : null,
    maxRadiusM: reply.maxRadiusM,
  }
}

function readDetails(body: unknown): ScanDetailsAnswer | null {
  if (!body || typeof body !== 'object') return null
  const d = body as Partial<ScanDetailsAnswer>
  if (typeof d.scanId !== 'string' || typeof d.filename !== 'string' || typeof d.revision !== 'number' || typeof d.name !== 'string') return null
  return {
    scanId: d.scanId, filename: d.filename, revision: d.revision, name: d.name, notes: typeof d.notes === 'string' ? d.notes : null,
    ...(typeof d.own === 'boolean' ? { own: d.own } : {}),
  }
}

const offline = <T extends { status: 'failed'; reason: string; offline: boolean }>(): T =>
  ({ status: 'failed', reason: SCAN_SAVE_NEEDS_CONNECTION, offline: true }) as T

function failureReason(response: Response, body: Record<string, unknown> | null, missing: string): string {
  if (response.status === 404) return missing
  if (response.status === 401 || response.status === 403) return typeof body?.['error'] === 'string' ? body['error'] : 'This editor may not change this Place.'
  return typeof body?.['error'] === 'string' ? body['error'] : `HTTP ${response.status}`
}

/** Where the scan is on Earth now, as the server reads it. Null when it could not be read. */
export async function fetchScanGeoPose(slug: string, scanId: string, env: ScanGeoClientEnv): Promise<ScanGeoPoseReply | null> {
  try {
    const response = await fetchWithin(env, geoPosePath(slug, scanId), {})
    if (!response.ok || isQueuedOffline(response)) return null
    return readScanGeoPoseReply(await readJson(response))
  } catch {
    return null
  }
}

/** Saves `anchor` for the scan, naming the revision the editor read. Never throws, and never queues. */
export async function saveScanGeoPose(
  slug: string,
  scanId: string,
  expectedRevision: number,
  anchor: ScanEarthAnchor,
  env: ScanGeoClientEnv,
): Promise<ScanGeoSaveOutcome> {
  let response: Response
  try {
    response = await fetchWithin(env, geoPosePath(slug, scanId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...env.noQueue?.() },
      body: JSON.stringify({ expectedRevision, anchor }),
    })
  } catch {
    return offline()
  }
  if (isQueuedOffline(response) || await isProxyRefusal(response)) return offline()
  const body = await readJson(response)
  if (response.status === 200) {
    const reply = readScanGeoPoseReply(body)
    if (reply) return { status: 'saved', reply, unchanged: body?.['unchanged'] === true }
  }
  if (response.status === 409) {
    const current = readScanGeoPoseReply(body?.['current'])
    if (current) return { status: 'conflict', current }
  }
  if (response.status === 400) {
    const errors = body?.['errors']
    const reasons = Array.isArray(errors) ? errors.filter((e): e is string => typeof e === 'string') : []
    if (reasons.length === 0 && typeof body?.['error'] === 'string') reasons.push(body['error'])
    return { status: 'invalid', reasons: reasons.length > 0 ? reasons : ['The server did not accept this position.'] }
  }
  if (response.status === 422) {
    return {
      status: 'refused',
      reason: typeof body?.['reason'] === 'string' ? body['reason'] : 'refused',
      message: typeof body?.['error'] === 'string' ? body['error'] : 'The server cannot place this scan there.',
    }
  }
  return { status: 'failed', reason: failureReason(response, body, 'This scan or its Place was not found. It may have been deleted.'), offline: false }
}

/** The scan's name and notes as the server holds them, with the revision a save names. Null when they could not be read. */
export async function fetchScanDetails(slug: string, scanId: string, env: ScanGeoClientEnv): Promise<ScanDetailsAnswer | null> {
  try {
    const response = await fetchWithin(env, detailsPath(slug, scanId), {})
    if (!response.ok || isQueuedOffline(response)) return null
    return readDetails(await readJson(response))
  } catch {
    return null
  }
}

/**
 * Saves a name, notes (null or empty clears them), or both, naming the revision the editor read. A name with `own: false` is
 * not one a person gave the scan (Undo of its first name). Never throws, never queues.
 */
export async function saveScanDetails(
  slug: string,
  scanId: string,
  expectedRevision: number,
  change: { name?: string; notes?: string | null; own?: false },
  env: ScanGeoClientEnv,
): Promise<ScanDetailsSaveOutcome> {
  let response: Response
  try {
    response = await fetchWithin(env, detailsPath(slug, scanId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...env.noQueue?.() },
      body: JSON.stringify({ expectedRevision, ...change }),
    })
  } catch {
    return offline()
  }
  if (isQueuedOffline(response) || await isProxyRefusal(response)) return offline()
  const body = await readJson(response)
  if (response.status === 200) {
    const details = readDetails(body)
    if (details) return { status: 'saved', details, unchanged: body?.['unchanged'] === true }
  }
  if (response.status === 409) {
    const current = readDetails(body?.['current'])
    if (current) return { status: 'conflict', current }
  }
  if (response.status === 400) return { status: 'invalid', reasons: [typeof body?.['error'] === 'string' ? body['error'] : 'The server did not accept these details.'] }
  return { status: 'failed', reason: failureReason(response, body, 'This scan or its Place was not found. It may have been deleted.'), offline: false, httpStatus: response.status }
}
