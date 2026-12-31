/**
 * Removing a scan's camera frames, so that deleting a scan deletes what the scan was made from.
 *
 * `DELETE /scans/:filename` used to remove the GLB, its sidecar and the optimizer's files, and nothing else:
 * the keyframe JPEGs, their poses and every file a job wrote beside them stayed under
 * `scans/sessions/<id>/` with nothing pointing at them. Those are photographs of the inside of a person's
 * home. This module is the one place that knows how a scan finds its sessions and how a session directory
 * is taken away. It lives apart from main.ts, which a test cannot import (it serves at import), so that
 * both can be tested against real temporary directories.
 *
 * ## How a scan finds its sessions
 *
 * A capture session is a directory of keyframes (`session.json`, `keyframes.jsonl`, `kf-NNNNN.jpg`, and
 * whatever a reconstruction job wrote beside them). It is tied to a scan two ways, and a scan may have
 * several sessions, because the scanner closes a session and opens another after every export (audit
 * W4-4: about twenty short sessions for one room):
 *
 *   1. the scan's own sidecar names one: `<scan>.json` has `sessionId`;
 *   2. a session names the scan: `session.json` has `glbFilename`, set when the session is finalized.
 *      Several sessions can name one scan, so every one is taken, not the first (`SessionIndex.byGlb`
 *      keeps only the first);
 *   3. a session follows the scan: `session.json` has `followsGlbFilename`. The scanner rotates its session after
 *      every export, so the session that is open when the walk ends holds the frames taken after the last export and
 *      never had a scan of its own to be finalized against. The streamer finalizes it against the scan its stream last
 *      exported, in this separate field (`glbFilename` keeps its one meaning: the scan made from this session), so that
 *      deleting that scan takes the trailing frames of the same walk with it. A walk that never exported has no scan to
 *      follow: its frames go with the retention setting or "Delete frames this phone sent".
 *
 * A scan made from an upload (a video, photos, a tripod sweep, a person clip) has no GLB until a job
 * writes one. Its filename is the synthetic `<sessionId>.glb`, and the session is the scan's data.
 * A capture that `finalize` registered as a scan (a headset's) is the same shape, but its frames were
 * streamed here, so a withdrawal takes it, scan and all (`deleteSessionWithScans`), and the retention
 * period takes its frames and leaves the scan (keyframe_retention.ts). A withdrawal and a `finalize` of
 * one session take turns (`withSessionRecordLock`), so a withdrawal sent while a capture is being
 * registered takes the scan too.
 *
 * ## What is not taken
 *
 * A session that another scan still names is kept, and said to be kept, with the scans that hold it: the
 * frames are that scan's data too, and deleting one scan must not take another one's source. It goes when
 * the last scan that names it is deleted.
 *
 * ## Copies of the frames
 *
 * A PhysAg3D case folder holds a copy of one frame (server/physag3d/asset_files.ts). Every caller in main.ts passes
 * `removeCopies`, and the copies of a session's frames go before the session does, in its write queue; a session whose
 * copies cannot go yet (a run is using them) is kept and reported failed.
 *
 * ## Order, and what a failure leaves
 *
 * The sessions go before the scan's own files. A scan that stays because a session could not be removed
 * can be deleted again; a scan that went first would have taken the only link to the frames it left.
 * Inside a session directory the frames go first and `session.json` goes with the directory itself, for the same
 * reason: it is what the `glbFilename` link is read from, so a removal that stopped half way still leaves the session
 * findable. A file that appears while the removal runs (a reconstruction job writing beside the frames) is taken with the
 * directory, not left in a folder nothing points to. A repeated delete finds nothing to do and succeeds.
 */
import { within } from './run_with_deadline.ts'
import { isDerivedScanFile } from '../src/shared/scan-layers.ts'
import { loadSessionIndex, type SessionIndex } from './scan_index.ts'
import { isAnotherAccounts, OWNER_KEY, ownerFromRecord } from './scan_owner.ts'
import {
  holdDeletion,
  markSessionsBeingDeleted,
  releaseDeletion,
  type RunningScanJob,
  sessionDeletionKey,
  stopWaitMs,
} from './scan_job_guard.ts'
import { SESSION_ID_RE, sessionDirPath } from './session_id.ts'
import { PART_SUFFIX } from './world/scan_store.ts'
import { withWorldLock } from './world/world_lock.ts'
import { queueKeyframeWrite } from './wp-a-keyframes.ts'
import * as fs from 'node:fs/promises'
import { errorKind, isNotFound } from './fs_util.ts'
import type { Stats } from 'node:fs'

/** What became of each session a call was asked to remove. Session ids and nothing from inside a session. */
export interface SessionDeletionReport {
  /** Removed by this call. */
  deleted: string[]
  /** Already gone, which counts as done: a repeated delete is a success. */
  missing: string[]
  /** Could not be removed, with the error's name. What was removed before the failure stays removed. */
  failed: Array<{ sessionId: string; reason: string }>
  /** Bytes the removed sessions held, measured before removal. */
  bytes: number
}

/** A scan's sessions split by what happens to them. */
export interface ScanSessionPlan {
  /** Sessions only this scan names. */
  delete: string[]
  /** Sessions another scan still names, with those scans. */
  retained: Array<{ sessionId: string; usedBy: string[] }>
}

/**
 * Whether `name`, in a scans folder whose files are `files`, is a scan's GLB: the scan listing's rule
 * (src/shared/scan-layers.ts), so a layer is not a scan while its scan is beside it, and an upload stored under a
 * layer-like name before uploads were renamed still is.
 */
function isScanGlbAmong(name: string, files: ReadonlySet<string>): boolean {
  return name.endsWith('.glb') && !isDerivedScanFile(name, (scan) => files.has(scan))
}

/**
 * Files read at once when a directory is measured or its scans' sidecars are read. Adopted, not measured (ADR 0005
 * rule 5): the scan listing reads sidecars 64 at a time (main.ts SCAN_LIST_CONCURRENCY), and a delete is rare, so half of it.
 */
const READ_CONCURRENCY = 32

/** Whether `value` is a server-minted capture-session id, the only kind that names a directory here. */
function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_RE.test(value)
}

/**
 * The sessions a scan names: the one its sidecar says, every session finalized against it, every session that
 * follows it (the frames taken after its export), and, for a scan made from an upload, its own synthetic id.
 * Ids only; says nothing about whether a directory exists.
 *
 * Not a session that records another account than the scan's (scan_owner.ts isAnotherAccounts): a scan an account
 * uploaded naming another account's walk, or a walk finalized against another account's scan, does not make the walk
 * that scan's, so deleting the scan leaves it. The scan's account is the one its sidecar records, else the one the walk
 * it was made from records (a walk's model): the walk its sidecar names, else the first finalized naming it, as main.ts
 * readScanMeta reads it. A scan no account is found for (made before accounts were recorded) names only the sessions
 * that record none either: it is any allowlisted account's to delete. Their walks are not.
 */
export function sessionIdsLinkedToScan(
  index: SessionIndex,
  filename: string,
  meta: Record<string, unknown>,
): string[] {
  const ids = new Set<string>()
  if (isSessionId(meta['sessionId'])) ids.add(meta['sessionId'])
  for (const [sessionId, record] of index.bySessionId) {
    if (!isSessionId(sessionId)) continue
    if (record['glbFilename'] === filename || record['followsGlbFilename'] === filename) ids.add(sessionId)
  }
  const synthetic = filename.endsWith('.glb') ? filename.slice(0, -'.glb'.length) : ''
  if (isSessionId(synthetic)) ids.add(synthetic)
  const named = typeof meta['sessionId'] === 'string' && meta['sessionId'] !== '' ? meta['sessionId'] : null
  const madeFrom = named !== null ? index.bySessionId.get(named) : index.byGlb.get(filename)
  const owner = ownerFromRecord(meta) ?? ownerFromRecord(madeFrom)
  return [...ids].filter((id) => {
    const walk = index.bySessionId.get(id)
    return owner ? !isAnotherAccounts(walk, owner) : walk?.[OWNER_KEY] === undefined
  })
}

/** Runs `work` over `items`, at most `READ_CONCURRENCY` at a time, and returns the results in order. */
async function mapBounded<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  for (let i = 0; i < items.length; i += READ_CONCURRENCY) {
    const batch = items.slice(i, i + READ_CONCURRENCY)
    const results = await Promise.all(batch.map(work))
    results.forEach((result, offset) => {
      out[i + offset] = result
    })
  }
  return out
}

/** The JSON object the file at `path` holds. Throws when it cannot be read or holds none. */
async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await fs.readFile(path, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('not a JSON object')
  return parsed as Record<string, unknown>
}

async function readSidecar(path: string): Promise<Record<string, unknown>> {
  return await readJsonObject(path).catch((): Record<string, unknown> => ({}))
}

/**
 * How long a scan that is still being written (`<name>.glb.part`, scan_store.ts) counts as a user of the sessions its
 * sidecar names. An upload takes seconds; one older than this was cut short by a crash and will never be published, and
 * must not keep a session alive for good. Adopted, not measured (ADR 0005 rule 5): an hour is far past any upload this
 * server accepts, and the cost of being wrong is a session kept until the next delete or the retention purge.
 */
export const UNPUBLISHED_UPLOAD_MAX_AGE_MS = 60 * 60 * 1000

/**
 * The sessions every scan in `scansDir` names, by the scan's filename: each GLB with its sidecar, each scan
 * made from an upload, which has a sidecar `<sessionId>.json` and no GLB, and each scan that is being written right
 * now: its sidecar is in place before its `.part` is renamed to `.glb`, so for a moment it names sessions and is
 * not listed. Deleting another scan that shares one of them must not take the frames of a scan a moment from being
 * published. Only the files at the top of the directory are read, so nothing under `sessions/` or `projects/` is.
 *
 * Throws while a sidecar is there and cannot be read, as while another program holds it: it may name a session, and what a
 * deletion takes is gone for good. A damaged one names none: it never mends by itself, and must not keep every other scan
 * with frames. The sidecar of the scan `leaving`, the one being deleted, never throws: what it does not say is no reason to
 * keep its scan. With `unreadable` set to `names-none`, one that cannot be read names none either and is logged. That is
 * for a deletion that can take no frames, as when every session it would take is gone already (`planForScan`).
 */
export async function collectScanSessionLinks(
  scansDir: string,
  index: SessionIndex,
  now: number = Date.now(),
  leaving?: string,
  unreadable: 'throw' | 'names-none' = 'throw',
): Promise<Map<string, string[]>> {
  const glbs = new Set<string>()
  const uploadSidecars: string[] = []
  const parts: string[] = []
  const entries = (await fs.readdir(scansDir, { withFileTypes: true })).filter((entry) => entry.isFile())
  const files = new Set(entries.map((entry) => entry.name))
  for (const entry of entries) {
    if (isScanGlbAmong(entry.name, files)) glbs.add(entry.name)
    else if (entry.name.endsWith(`.glb${PART_SUFFIX}`)) parts.push(entry.name)
    else if (entry.name.endsWith('.json') && isSessionId(entry.name.slice(0, -'.json'.length))) uploadSidecars.push(entry.name)
  }
  const filenames = [...glbs]
  for (const sidecar of uploadSidecars) {
    const synthetic = `${sidecar.slice(0, -'.json'.length)}.glb`
    if (!glbs.has(synthetic)) filenames.push(synthetic)
  }
  for (const part of parts) {
    const future = part.slice(0, -PART_SUFFIX.length)
    if (glbs.has(future) || filenames.includes(future)) continue
    try {
      const info = await fs.stat(`${scansDir}/${part}`)
      if (info.mtime && now - info.mtime.getTime() <= UNPUBLISHED_UPLOAD_MAX_AGE_MS) filenames.push(future)
    } catch { /* gone since the listing: published or abandoned, either way not a user */ }
  }
  const links = new Map<string, string[]>()
  await mapBounded(filenames, async (filename) => {
    const path = `${scansDir}/${filename.replace(/\.glb$/, '.json')}`
    const meta = await readJsonObject(path).catch(async (error: unknown): Promise<Record<string, unknown>> => {
      if (isNotFound(error) || filename === leaving) return {}
      const damaged = error instanceof SyntaxError
      console.warn(`[scan delete] the sidecar of ${filename} ${damaged ? 'is damaged' : `cannot be read (${errorKind(error)})`}, so it is not known which sessions it names`)
      if (damaged || unreadable === 'names-none') return {}
      throw error
    })
    links.set(filename, sessionIdsLinkedToScan(index, filename, meta))
  })
  return links
}

/**
 * Which of `ownIds` go with the scan `filename` and which stay because another scan in `links` still names
 * them. `links` may include `filename` itself, which is ignored: a scan is not its own other user.
 */
export function planScanSessionDeletion(
  ownIds: readonly string[],
  links: ReadonlyMap<string, readonly string[]>,
  filename: string,
): ScanSessionPlan {
  const plan: ScanSessionPlan = { delete: [], retained: [] }
  for (const sessionId of new Set(ownIds)) {
    const usedBy = [...links]
      .filter(([other, ids]) => other !== filename && ids.includes(sessionId))
      .map(([other]) => other)
    if (usedBy.length === 0) plan.delete.push(sessionId)
    else plan.retained.push({ sessionId, usedBy })
  }
  return plan
}

/** Total size of the files under `dir`, not following links. A file that cannot be read counts for nothing. */
export async function directoryBytes(dir: string): Promise<number> {
  let total = 0
  const names: Array<{ name: string; isDirectory: boolean }> = []
  try {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) names.push({ name: entry.name, isDirectory: entry.isDirectory() })
  } catch {
    return 0
  }
  const sizes = await mapBounded(names, async ({ name, isDirectory }) => {
    if (isDirectory) return await directoryBytes(`${dir}/${name}`)
    try {
      const info = await fs.lstat(`${dir}/${name}`)
      return info.isFile() ? info.size : 0
    } catch {
      return 0
    }
  })
  for (const size of sizes) total += size
  return total
}

/** The name of an error, for a report that must not carry a path. */
function reasonOf(error: unknown): string {
  return errorKind(error)
}

/** Removes `path` (a directory with its contents, or a file or link on its own). A path that is already gone is done. */
async function removeIfPresent(path: string): Promise<void> {
  try {
    await fs.rm(path, { recursive: true })
  } catch (error) {
    if (!(isNotFound(error))) throw error
  }
}

/**
 * How many times the removal lists a session's folder again before it gives up waiting for it to go quiet. Adopted, not
 * measured (ADR 0005 rule 5): a writer that adds files faster than they can be removed is not one this can outrun, and
 * the folder is then removed whole, with what it holds, by the last step.
 */
const MAX_QUIET_PASSES = 4

/** What a test may do while a removal runs, to be a writer that adds a file late. Never set in production. */
export interface RemoveSessionHooks {
  /**
   * Called after each listing's files have been removed, `quiet` when that listing held nothing but `session.json`. A file
   * written from here arrived after the listing it follows.
   */
  afterPass?: (dir: string, info: { pass: number; quiet: boolean }) => Promise<void>
}

/**
 * Removes the copies of one session's frames that live outside its folder: a PhysAg3D case folder holds one
 * (server/physag3d/asset_files.ts, `removeSessionCaseCopies`). Throws to keep the session: a copy that could not be
 * removed, or a run still using the frames, must not be left with no source to delete it with.
 */
export type RemoveSessionCopies = (sessionId: string) => Promise<unknown>

/**
 * Removes one session directory: everything but `session.json` first, listing again until nothing else is left, then
 * the folder itself with `session.json` in it. A half-removed session keeps its record, so it can be found and the
 * scan that names it deleted again. A file that appears after the last listing (a reconstruction job writing beside the
 * frames) is the session's too and goes with the folder: removing it non-recursively would fail on it with the record
 * already gone, and leave a folder with the pictures' neighbours in it and nothing pointing to it.
 * Runs behind the session's keyframe write queue (server/wp-a-keyframes.ts), so a frame being written
 * is finished before the removal starts and cannot land in a directory that is being emptied.
 * `removeCopies`, when given, runs first, in the same queue, which is where a copy of a frame is made too: when it
 * throws, nothing of the session is removed. Resolves false when the directory was already gone.
 */
export function removeSessionDirectory(
  dir: string,
  hooks: RemoveSessionHooks = {},
  removeCopies?: () => Promise<unknown>,
): Promise<boolean> {
  return queueKeyframeWrite(dir, async () => {
    await removeCopies?.()
    for (let pass = 0; pass < MAX_QUIET_PASSES; pass++) {
      const names: string[] = []
      try {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) names.push(entry.name)
      } catch (error) {
        if (isNotFound(error)) return pass > 0
        throw error
      }
      const others = names.filter((item) => item !== 'session.json')
      // A link inside a session is removed as a link: removal does not follow it.
      for (const name of others) await removeIfPresent(`${dir}/${name}`)
      await hooks.afterPass?.(dir, { pass, quiet: others.length === 0 })
      if (others.length === 0) break
    }
    // Recursive on purpose: what arrived after the last listing is taken with the folder (see above).
    await removeIfPresent(dir)
    return true
  })
}

/**
 * Removes the sessions `ids` name under `sessionsDir`. An id that is not a session id is refused without
 * touching the filesystem. A directory that is a link, or not a directory, is refused too: only a real
 * directory directly under `sessionsDir` is ever removed. Never throws for one session: each outcome is in
 * the report. With `removeCopies`, the copies of a session's frames elsewhere go before the session does (see
 * `RemoveSessionCopies`), and those of a session that is already gone go too, so a second try finishes what a
 * first left. A session whose copies could not be removed is reported failed and kept.
 */
export async function deleteSessionDirectories(
  sessionsDir: string,
  ids: readonly string[],
  /**
   * `signal`, when it aborts, stops the call before the next session (the retention purge passes the job pump's
   * deadline, F-27): the sessions already removed stay removed, and the rest are not in the report.
   */
  opts: { removeCopies?: RemoveSessionCopies; signal?: AbortSignal } = {},
): Promise<SessionDeletionReport> {
  const report: SessionDeletionReport = { deleted: [], missing: [], failed: [], bytes: 0 }
  for (const sessionId of new Set(ids)) {
    if (opts.signal?.aborted) break
    const dir = sessionDirPath(sessionsDir, sessionId)
    if (!dir) {
      report.failed.push({ sessionId, reason: 'InvalidSessionId' })
      continue
    }
    const removeCopies = opts.removeCopies ? () => opts.removeCopies!(sessionId) : undefined
    let info: Stats
    try {
      info = await fs.lstat(dir)
    } catch (error) {
      if (!(isNotFound(error))) {
        report.failed.push({ sessionId, reason: reasonOf(error) })
        continue
      }
      try {
        await removeCopies?.()
        report.missing.push(sessionId)
      } catch (copyError) {
        report.failed.push({ sessionId, reason: reasonOf(copyError) })
      }
      continue
    }
    if (!info.isDirectory()) {
      report.failed.push({ sessionId, reason: 'NotADirectory' })
      continue
    }
    const bytes = await directoryBytes(dir)
    try {
      if (await removeSessionDirectory(dir, {}, removeCopies)) {
        report.deleted.push(sessionId)
        report.bytes += bytes
      } else {
        report.missing.push(sessionId)
      }
    } catch (error) {
      report.failed.push({ sessionId, reason: reasonOf(error) })
    }
  }
  return report
}

/** What deleting a scan did to its sessions: what was decided, and what happened. */
export interface ScanSessionDeletion {
  plan: ScanSessionPlan
  report: SessionDeletionReport
}

/** Which sessions deleting the scan `filename` takes and which it keeps, read from its sidecar and every session's record. */
async function planForScan(opts: { scansDir: string; sessionsDir: string; filename: string }): Promise<ScanSessionPlan> {
  const { scansDir, sessionsDir, filename } = opts
  const index = await loadSessionIndex(sessionsDir)
  const meta = await readSidecar(`${scansDir}/${filename.replace(/\.glb$/, '.json')}`)
  const own = sessionIdsLinkedToScan(index, filename, meta)
  if (own.length === 0) return planScanSessionDeletion(own, new Map<string, string[]>(), filename)
  // Another scan's sidecar that cannot be read keeps the scan while one of its sessions is still here: it may name that
  // session, whose frames would go for good. Once every one of them is gone, it has no frames left to keep. Refusing then
  // would fail each try while it cannot be read (a withdrawal deletes `<sessionId>.glb` by name once the frames are gone,
  // deleteSessionWithScans).
  const unreadable = await anySessionHere(sessionsDir, own) ? 'throw' : 'names-none'
  const links = await collectScanSessionLinks(scansDir, index, Date.now(), filename, unreadable)
  return planScanSessionDeletion(own, links, filename)
}

/** Whether the folder of one of the sessions `ids` is still under `sessionsDir`. One that cannot be looked at counts as here. */
async function anySessionHere(sessionsDir: string, ids: readonly string[]): Promise<boolean> {
  const here = await mapBounded(ids, async (id) => {
    const dir = sessionDirPath(sessionsDir, id)
    return dir !== null && await fs.lstat(dir).then(() => true, (error: unknown) => !isNotFound(error))
  })
  return here.includes(true)
}

/**
 * Removes the sessions that only the scan `filename` names. Reads the scan's sidecar itself (missing or
 * unreadable counts as empty, so a scan whose sidecar is already gone still finds the sessions that name it).
 * Throws, and removes nothing, while one of those sessions is still here and it cannot be told what another scan uses
 * (`collectScanSessionLinks`).
 */
export async function deleteScanSessions(opts: {
  scansDir: string
  sessionsDir: string
  filename: string
  removeCopies?: RemoveSessionCopies
}): Promise<ScanSessionDeletion> {
  const plan = await planForScan(opts)
  return { plan, report: await deleteSessionDirectories(opts.sessionsDir, plan.delete, { removeCopies: opts.removeCopies }) }
}

/** The sessions deleting the scan `filename` would take now: the ones no other scan names. Removes nothing. */
export async function scanSessionsToDelete(opts: { scansDir: string; sessionsDir: string; filename: string }): Promise<string[]> {
  return (await planForScan(opts)).delete
}

/** The part of a deletion a client is told: counts, and the ids it can act on. No paths. */
export function scanSessionDeletionBody(deletion: ScanSessionDeletion): {
  sessions: number
  missing: number
  failed: number
  bytes: number
  retained: ScanSessionPlan['retained']
} {
  return {
    sessions: deletion.report.deleted.length,
    missing: deletion.report.missing.length,
    failed: deletion.report.failed.length,
    bytes: deletion.report.bytes,
    retained: deletion.plan.retained,
  }
}

/**
 * Removes every session directory under `sessionsDir`, for the call that clears all scan storage. A
 * session is a scan's source, and no scan is left to name it.
 */
export async function deleteAllSessions(
  sessionsDir: string,
  opts: { removeCopies?: RemoveSessionCopies } = {},
): Promise<SessionDeletionReport> {
  const ids: string[] = []
  try {
    for (const entry of await fs.readdir(sessionsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && isSessionId(entry.name)) ids.push(entry.name)
    }
  } catch (error) {
    if (!(isNotFound(error))) throw error
  }
  return await deleteSessionDirectories(sessionsDir, ids, opts)
}

/** Whether a session's record says its frames are a scan's data: an upload made them, or `finalize` registered them as one. */
function isUploadSource(record: Record<string, unknown>): boolean {
  return (typeof record['source'] === 'string' && record['source'] !== '') ||
    (typeof record['captureKind'] === 'string' && record['captureKind'] !== '')
}

/**
 * Whether a session is a capture streamed here that `finalize` registered as a scan (`registerScan`, main.ts: a headset's,
 * which exports no model). It has a `source` as an upload does, but nothing was uploaded, so a withdrawal takes it, scan
 * and all. A person clip (`captureKind`) is an upload whatever else its record says.
 */
function isRegisteredCapture(record: Record<string, unknown>): boolean {
  return (record['source'] === 'quest-passthrough' || record['source'] === 'session-stream') && !record['captureKind']
}

/**
 * Whether a session's record says something was uploaded to make it: a video, photos, a tripod sweep or a person clip.
 * The upload is the scan, so the retention period does not take it (server/keyframe_retention.ts). A capture registered as
 * a scan is not one, `source` or not: its frames were streamed here, and the period takes them like any others.
 */
export function isUploadedSource(record: Record<string, unknown>): boolean {
  return isUploadSource(record) && !isRegisteredCapture(record)
}

/**
 * Runs `work` with the session's record to itself. main.ts takes it for `finalize`, which writes there what the capture
 * became and may register it as a scan, and for `DELETE /sessions/:id`, which decides from it what to delete. Side by side,
 * a withdrawal read a record that did not name the scan yet, took the frames and answered 200, and the scan was registered
 * after it. A lock of its own: both take the session's keyframe queue (`queueKeyframeWrite`) inside it.
 */
export function withSessionRecordLock<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  return withWorldLock(`session-record:${sessionId}`, work)
}

/**
 * The reply to `DELETE /sessions/:id`: a status and a body, so the route is a few lines. 422 only with `?withScans=1`, when a
 * scan made from the frames was kept because the caller may not delete it (`deleteSessionWithScans`).
 */
export interface SessionDeleteReply {
  status: 200 | 202 | 400 | 404 | 409 | 422 | 500 | 503
  body: Record<string, unknown>
}

/**
 * What deleting one session's frames needs from the jobs, as deleting a scan does (server/scan_deletion.ts): main.ts
 * implements it over the worlds and the pump.
 */
export interface SessionDeletionJobs {
  /** Fails the jobs waiting to read the session's frames, in every world, and says which are running on them. */
  claimJobs(sessionId: string): Promise<RunningScanJob[]>
  /** Asks the jobs `jobIds` to stop, and resolves when every one has ended. A job that is not running has ended. */
  stopJobs(jobIds: readonly string[]): Promise<void>
  /** Records a `session-delete` job for the session, to run as soon as the jobs `after` have ended, before any other. */
  finishLater(sessionId: string, after: readonly string[]): Promise<void>
  /** How long to wait for the running jobs to end before the deletion is kept for later. As for a scan when left out. */
  stopWaitMs?: number
}

/**
 * Holds the mark of a session whose deletion is kept for later, until `releaseSessionDeletion`: no job that would read its
 * frames starts, nothing more is added to it, and nothing of it is listed or served (main.ts). The route calls it when it
 * answers 202, and main.ts at boot for each `session-delete` job a restart found.
 */
export function holdSessionDeletion(sessionId: string): void {
  holdDeletion(sessionDeletionKey(sessionId), markSessionsBeingDeleted([sessionId]))
}

/** Lifts what `holdSessionDeletion` held, once the deletion has run, whatever it came to. */
export function releaseSessionDeletion(sessionId: string): void {
  releaseDeletion(sessionDeletionKey(sessionId))
}

/**
 * `DELETE /sessions/:id`: removes one session's camera frames. A phone that withdraws its consent to send frames
 * uses it to delete the ones it sent. A session that is the source of a scan made from an upload, or that was
 * registered as a scan (its record says `source` or `captureKind`) is refused: its frames are that scan's data, and
 * they go when the scan is deleted.
 * A session of a scanner's own export is not refused even when a scan names it: the scan is the GLB, and what
 * is removed is the camera frames beside it. A session that is gone answers 404, which a caller reads as done.
 * With `removeCopies`, the copies of its frames in PhysAg3D case folders go first. While a run is using them the
 * session is kept and the answer is a 500 that says so: a phone keeps a session it got a 500 for and asks again,
 * and drops one it got a 409 for (src/capture/keyframe-consent.ts), so a 409 here would lose the request.
 *
 * With `jobs`, a job reading the frames does not keep them (C-01), as for a scan: the jobs waiting to read them fail, the
 * ones running are asked to stop and waited for a short while, and when one has not ended the deletion is kept as a
 * `session-delete` job that runs as soon as it has. The answer is then a 202 that says so; asked again, 202 while it waits
 * and 404 once the frames are gone. Without `jobs` (a caller that has no job system) the frames are removed at once.
 */
export async function deleteStreamedSession(
  sessionsDir: string,
  id: string,
  opts: { removeCopies?: RemoveSessionCopies; jobs?: SessionDeletionJobs } = {},
): Promise<SessionDeleteReply> {
  const dir = sessionDirPath(sessionsDir, id)
  if (!dir) return { status: 400, body: { error: 'Invalid session id' } }
  if (isUploadSource(await readSidecar(`${dir}/session.json`))) {
    return {
      status: 409,
      body: { error: 'This session is the source of a scan. Delete the scan to remove it.', sessionId: id },
    }
  }
  // The mark goes up before the jobs are looked at, so one that would start now on these frames sees it (scan_job_guard.ts).
  const lift = markSessionsBeingDeleted([id])
  try {
    // A session that is not there has no frames to protect: it is a 404 below, and no job is stopped for it.
    const present = await fs.lstat(dir).then(() => true, () => false)
    if (opts.jobs && present) {
      const asked = await opts.jobs.claimJobs(id)
      if (asked.length > 0) {
        const ended = await within(opts.jobs.stopJobs(asked.map((job) => job.jobId)).then(() => true), opts.jobs.stopWaitMs ?? stopWaitMs(), false)
        const still = await opts.jobs.claimJobs(id)
        if (!ended || still.length > 0) {
          const running = [...new Map([...asked, ...still].map((job) => [job.jobId, job])).values()]
          holdSessionDeletion(id)
          try {
            await opts.jobs.finishLater(id, running.map((job) => job.jobId))
          } catch (error) {
            // Nothing will run to lift the mark, so it is lifted here, and the 500 says the frames were not deleted.
            releaseSessionDeletion(id)
            throw error
          }
          return {
            status: 202,
            body: {
              ok: true,
              pending: true,
              sessionId: id,
              message: 'A job was still reading these camera frames. It has been asked to stop, and the frames will be ' +
                'deleted as soon as it has ended. Until then they are not served, and no more are taken. Ask again to see ' +
                'when they are gone: the answer is then 404.',
              running,
            },
          }
        }
      }
    }
    const report = await deleteSessionDirectories(sessionsDir, [id], opts)
    if (report.failed.length > 0) {
      const reason = report.failed[0]!.reason
      const error = reason === 'SessionFramesInUseError'
        ? 'A job is making an interactive asset from this session\'s frames, so they were kept. Try again when it has finished.'
        : 'Could not remove this session'
      return { status: 500, body: { error, sessionId: id, reason } }
    }
    if (report.deleted.length === 0) return { status: 404, body: { error: 'Session not found' } }
    return { status: 200, body: { ok: true, sessionId: id, bytes: report.bytes } }
  } catch (error) {
    // The jobs could not be looked at or the deletion kept: nothing of the session was removed.
    console.error(`[session delete] stopped on an error (${errorKind(error)})`)
    return { status: 500, body: { error: 'Could not remove this session', sessionId: id, reason: errorKind(error) } }
  } finally {
    lift()
  }
}

/** The scans made from one session, and whether one more may be on its way (`scansMadeFromSession`). */
export interface ScansFromSession {
  filenames: string[]
  /**
   * A scan that may be one of them is being written now: a `.part` written to within `PART_WRITE_QUIET_MS` whose sidecar
   * names the session, or that has no sidecar yet and so may. It is listed once it is published, so a caller asks again.
   */
  arriving: boolean
  /** Set when the session is a capture `finalize` registered as a scan: the deletion of its scan takes its frames. */
  registeredCapture?: true
  /**
   * Set when the session's record is there and cannot be read, to the kind of the error. What was made from the frames is
   * then not all known: `filenames` holds only the scans whose sidecar names the session.
   */
  unreadRecord?: string
  /**
   * The scans whose sidecar cannot be read, and so may name the session: each stored since the session began, or at a time
   * that cannot be compared with it. Not set when there is none.
   */
  unreadSidecars?: string[]
  /** Set when the scans folder is not there: what is in it is not known. */
  noScansFolder?: boolean
}

/**
 * How long before a session began a scan has to have been stored for an unreadable sidecar of it to say nothing about the
 * session: what is made from a session is stored after it begins, by this machine's clock or the clock of the disk that
 * holds the scans. Adopted, not measured (ADR 0005 rule 5): an hour is far past any difference between the two, and a
 * scan counted that need not be only holds a confirmation back.
 */
const STORED_BEFORE_MARGIN_MS = 60 * 60 * 1000

/**
 * How long after its last write a scan's `.part` counts as one still being written. Its bytes are written in one go and its
 * sidecar and the rename follow at once (server/world/scan_store.ts), so one that has not changed for this long was cut off
 * by a crash and will never be published. Adopted, not measured (ADR 0005 rule 5): a minute is far longer than writing the
 * largest scan the server takes.
 */
export const PART_WRITE_QUIET_MS = 60 * 1000

/**
 * The scans made from the session `sessionId`, for `DELETE /sessions/:id?withScans=1`: each scan in `scansDir` whose sidecar
 * names the session, and the scan the session's record says was made from it (`glbFilename`). Not a scan the session follows
 * (`followsGlbFilename`): that one was made from other frames. A capture registered as a scan also has `<sessionId>.glb`, which
 * has no file until a job writes one. None for an id that is not a session id, nor for a session that is the source of a
 * scan made from an upload: that deletion is refused, and the scan is deleted by its own name.
 */
export async function scansMadeFromSession(
  scansDir: string,
  sessionsDir: string,
  sessionId: string,
  now: number = Date.now(),
): Promise<ScansFromSession> {
  const found: ScansFromSession = { filenames: [], arriving: false }
  const dir = sessionDirPath(sessionsDir, sessionId)
  if (!dir) return found
  const record = await readJsonObject(`${dir}/session.json`).catch((error: unknown): Record<string, unknown> => {
    if (!isNotFound(error)) found.unreadRecord = errorKind(error)
    return {}
  })
  if (isUploadedSource(record)) return found
  const names = new Set<string>()
  const entries: Array<{ name: string; isFile: boolean }> = []
  try {
    for (const entry of await fs.readdir(scansDir, { withFileTypes: true })) entries.push({ name: entry.name, isFile: entry.isFile() })
  } catch (error) {
    if (!isNotFound(error)) throw error
    // The server makes this folder when it starts, so one that is not there was taken away (its disk, say).
    found.noScansFolder = true
  }
  const files = new Set(entries.filter((entry) => entry.isFile).map((entry) => entry.name))
  // After the listing: whether a layer-like name is a layer depends on what is beside it.
  const made = record['glbFilename']
  if (typeof made === 'string' && isPlainGlbName(made, files)) names.add(made)
  if (isRegisteredCapture(record)) {
    found.registeredCapture = true
    names.add(`${sessionId}.glb`) // as `registerSessionScan` (main.ts) names it
  }
  const published = [...files].filter((name) => isScanGlbAmong(name, files))
  // A `.part` beside its `.glb` is one whose claim lost to an upload that had just finished (scan_store.ts): not a scan.
  const parts = [...files].filter((name) => name.endsWith(`.glb${PART_SUFFIX}`) && !files.has(name.slice(0, -PART_SUFFIX.length)))
  const began = typeof record['startedAt'] === 'string' ? Date.parse(record['startedAt']) : NaN
  const unread: string[] = []
  await mapBounded(published, async (filename) => {
    let meta: Record<string, unknown>
    try {
      meta = await readJsonObject(`${scansDir}/${filename.replace(/\.glb$/, '.json')}`)
    } catch (error) {
      // A scan with no sidecar names no session.
      if (isNotFound(error) || names.has(filename)) return
      // A damaged one (read, and not a JSON object) never mends by itself: held back for it, every later withdrawal would
      // be, for good. So it names no session here, and is logged for someone to look at.
      if (error instanceof SyntaxError) {
        console.warn(`[session delete] the sidecar of ${filename} is damaged, so it is not known whether it was made from ${sessionId}`)
        return
      }
      // One that cannot be read for now may name this session.
      const stored = await fs.stat(`${scansDir}/${filename}`).catch(() => null)
      if (!(stored && stored.mtimeMs < began - STORED_BEFORE_MARGIN_MS)) unread.push(filename)
      return
    }
    if (meta['sessionId'] === sessionId) names.add(filename)
  })
  const arriving = await mapBounded(parts, async (part) => {
    const info = await fs.stat(`${scansDir}/${part}`).catch(() => null)
    if (!info || now - info.mtime.getTime() > PART_WRITE_QUIET_MS) return false
    let meta: unknown = null
    try {
      meta = JSON.parse(await fs.readFile(`${scansDir}/${part.slice(0, -`.glb${PART_SUFFIX}`.length)}.json`, 'utf8'))
    } catch {
      return true // no sidecar yet: it may be this session's
    }
    return !!meta && typeof meta === 'object' && (meta as Record<string, unknown>)['sessionId'] === sessionId
  })
  found.filenames = [...names].sort()
  found.arriving = arriving.some(Boolean)
  if (unread.length > 0) found.unreadSidecars = unread.sort()
  return found
}

/** Whether `name` is a plain scan file name: a `.glb` with no separators, not hidden, not one of the derived files beside `files`. */
function isPlainGlbName(name: string, files: ReadonlySet<string>): boolean {
  return !name.startsWith('.') && !/[\\/\u0000-\u001f\u007f]/.test(name) && isScanGlbAmong(name, files)
}

/** One scan's deletion, as `deleteScan` (server/scan_deletion.ts) answers it. */
export interface ScanDeletionOutcome {
  status: number
  body: Record<string, unknown>
}

/**
 * What `DELETE /sessions/:id?withScans=1` needs: the session's own deletion (`deleteStreamedSession`, with the route's jobs)
 * and one scan's (`deleteScan`, server/scan_deletion.ts, which this module cannot import: it imports this one).
 */
export interface SessionWithScansDeps {
  scansDir: string
  sessionsDir: string
  deleteSession(): Promise<SessionDeleteReply>
  deleteScan(filename: string): Promise<ScanDeletionOutcome>
  /**
   * Why the caller may not delete the scan `filename`, as `DELETE /scans/:filename` would refuse it (main.ts asks for an editor
   * of the scan's world), or null when it may. Asked of every scan this deletion would delete, before anything is deleted.
   */
  refusal(filename: string): Promise<ScanRefusal | null>
  /** Whether a scan that may be this session's is still being received (server/withdrawn_sessions.ts). Asked last. */
  arriving?(): boolean
}

/** A scan `DELETE /sessions/:id?withScans=1` keeps: the status and the words `DELETE /scans/:filename` would refuse it with. */
export interface ScanRefusal {
  status: 401 | 403
  reason?: 'scan-owner'
  error: string
}

/**
 * `DELETE /sessions/:id?withScans=1`: the session's camera frames and every scan made from them (`scansMadeFromSession`),
 * each deleted as its own route deletes it. A phone that withdraws its consent asks for this, so that a scan it uploaded and
 * never learnt the name of (the reply was lost) goes too. The deletions run together, so a job working on the scan and on
 * the frames is waited for once. The answer is the worst of them: 500 when one could not be done, 202 while one waits for a
 * job or a scan made from the frames is still being received or stored (asked again, it is gone then), 200 when something was
 * deleted, and 404 when nothing was there. An invalid id is a 400, and the session of an upload a 409, as without it.
 *
 * A scan the caller may not delete (`refusal`) is kept while the rest goes on. The frames are deleted, as `DELETE /sessions/:id`
 * deletes them for an authorized caller, as is every scan the caller may delete. Only a registered capture's frames stay with its scan when
 * that is kept: they are the scan's data, which that route does not delete either (its 409). Once nothing is left to wait for
 * or to try again, the answer is a 422 that lists what was kept (`kept`, each with its 401 or 403) and says what became of the
 * frames (`frames`: `deleted`, `gone` or `kept`). It is not a 401 or 403, after which the phone and the headsets ask again
 * (a headset once signed in), though the caller may never get the role. Nor is it a 200 or a 404, which tell them the scans
 * are gone. They stop asking after a 422 and say that it was refused.
 *
 * A capture registered as a scan, which is a 409 without it, goes with that scan, and its frames wait while the scan does.
 * With the session's record gone, `<sessionId>.glb` is deleted by name too, after the rest, and listed when anything of it was
 * there. With the record there and unreadable, what would be a 200 or a 404 is a 503, as what was made from the frames is
 * not known. The session's own deletion still runs, so asked again the record is gone and `<sessionId>.glb` goes by name.
 * It is a 503 too while a scan that may have been made from the frames has a sidecar that cannot be read
 * (`scansMadeFromSession`), however often it is asked.
 * The body lists each scan with what its deletion answered.
 */
export async function deleteSessionWithScans(id: string, deps: SessionWithScansDeps): Promise<SessionDeleteReply> {
  let found: ScansFromSession
  try {
    found = await scansMadeFromSession(deps.scansDir, deps.sessionsDir, id)
  } catch (error) {
    console.error(`[session delete] could not read which scans were made from a session (${errorKind(error)})`)
    return { status: 500, body: { error: 'Could not remove this session', sessionId: id, reason: errorKind(error) } }
  }
  // A capture is registered as `<id>.glb`, and its record is what says so. Deleting that scan takes the record with the
  // frames, first, so a try that then failed, or that a restart cut short, leaves a scan that only its name still finds, and
  // the 404 for a session that is gone would tell a headset the scan is deleted. Looked for after the read above, so that a
  // record a deletion still running took in between counts as gone, and before the deletions below take it themselves.
  const dir = sessionDirPath(deps.sessionsDir, id)
  const recordGone = dir !== null && await fs.lstat(`${dir}/session.json`).then(() => false, isNotFound)
  const byName = recordGone && !found.filenames.includes(`${id}.glb`) ? `${id}.glb` : null
  // Every scan deleted below is asked about first, `byName` too when its GLB or sidecar is here. With neither, no scan of that
  // name is left to keep: a session that is gone stays the 404 it was, not a refusal.
  const asked = [...found.filenames]
  if (byName !== null) {
    const held = await Promise.all([byName, byName.replace(/\.glb$/, '.json')]
      .map((name) => fs.lstat(`${deps.scansDir}/${name}`).then(() => true, () => false)))
    if (held.includes(true)) asked.push(byName)
  }
  const kept: Array<{ filename: string } & ScanRefusal> = []
  for (const filename of asked) {
    const refusal = await deps.refusal(filename)
    if (refusal) kept.push({ filename, ...refusal })
  }
  const isKept = (filename: string) => kept.some((scan) => scan.filename === filename)
  const deleting = found.filenames.filter((filename) => !isKept(filename))
  // The scans one after another (each changes the worlds and the exports), and beside the session's own deletion.
  const scanReplies = (async (): Promise<ScanDeletionOutcome[]> => {
    const out: ScanDeletionOutcome[] = []
    for (const filename of deleting) out.push(await deps.deleteScan(filename))
    return out
  })()
  // A registered capture is not deleted on its own: its scan's deletion takes the frames, once no job works on the scan.
  // Until then they are held and the record stays, so that asking again still finds the scan. A kept scan keeps them.
  const ownDeletion = found.registeredCapture
    ? Promise.resolve<SessionDeleteReply>({ status: 404, body: {} }) // nothing to report beyond the scans
    : deps.deleteSession()
  const [session, replies] = await Promise.all([ownDeletion, scanReplies])
  if (session.status === 400 || session.status === 409) return session
  const scans = deleting.map((filename, i) => ({ filename, status: replies[i]!.status }))
  // Not beside the deletions above: its own cleans up after the same gone session, and two at once can fail on each other.
  // A 404 says nothing of that name was there, so it is not a scan made from the session.
  // With no file of that name, defer the cleanup probe until the other scans can be identified.
  // A missing scans folder or unreadable sidecar can make that probe fail and mask the retryable 503 below.
  const deferProbe = byName !== null && !asked.includes(byName) &&
    (found.noScansFolder || !!found.unreadSidecars?.length)
  if (byName && !isKept(byName) && !deferProbe) {
    const { status } = await deps.deleteScan(byName)
    if (status !== 404) scans.push({ filename: byName, status })
  }
  const keptBody = kept.length > 0 ? { kept } : {}
  const statuses = [session.status, ...scans.map((scan) => scan.status)]
  if (statuses.includes(500)) {
    return session.status === 500
      ? { status: 500, body: { ...session.body, scans, ...keptBody } }
      : { status: 500, body: { error: 'Could not delete every scan made from this session. Try again.', sessionId: id, scans, ...keptBody } }
  }
  if (statuses.includes(202) || found.arriving || deps.arriving?.()) {
    return {
      status: 202,
      body: {
        ok: true,
        pending: true,
        sessionId: id,
        message: 'Not all of it could be deleted yet: a job was still working on these camera frames or a scan made from ' +
          'them, or a scan made from them was still being stored. What a job works on is deleted as soon as it has ended, and ' +
          'until then none of it is listed or served. Ask again to see when it is all gone: the answer is then 404.',
        scans,
        ...keptBody,
      },
    }
  }
  // Not answered as done: a walk registered as a scan has only its record to name the scan until a job writes a model, and a
  // scan whose sidecar cannot be read may be one made from the frames. `byName` was deleted above whatever its sidecar says.
  const unread = [
    ...(found.noScansFolder ? ['the scans folder'] : []),
    ...(found.unreadRecord ? [`its record (${found.unreadRecord})`] : []),
    ...(found.unreadSidecars ?? []).filter((filename) => filename !== byName).map((filename) => `the sidecar of ${filename}`),
  ]
  if (unread.length > 0) {
    console.error(`[session delete] ${id} is answered 503: what was made from it is not known, as this cannot be read: ${unread.join(', ')}`)
    return {
      status: 503,
      body: {
        error: 'The server could not read what was made from these camera frames, so it cannot say that all of it is deleted. Ask again.',
        sessionId: id,
        scans,
        ...keptBody,
      },
    }
  }
  if (kept.length > 0) {
    // A registered capture's frames go with its scan's deletion. They stay with it when it is kept.
    const capture = scans.find((scan) => scan.filename === `${id}.glb`)
    const deleted = found.registeredCapture ? capture?.status === 200 : session.status === 200
    const frames = found.registeredCapture && isKept(`${id}.glb`) ? 'kept' : deleted ? 'deleted' : 'gone'
    const one = kept.length === 1
    const error = frames === 'kept'
      ? `The camera frames are kept with ${one ? 'the scan' : `the ${kept.length} scans`} made from them`
      : `The camera frames are ${frames}, but ${one ? '1 scan' : `${kept.length} scans`} made from them ${one ? 'is' : 'are'} kept`
    const permission = kept.some((scan) => scan.reason === 'scan-owner')
      ? 'only the owning account with permission to edit the Place can delete a scan.'
      : 'deleting a scan needs an editor of its Place.'
    return {
      status: 422,
      body: {
        error: `${error}: ${permission}`,
        sessionId: id,
        frames,
        ...(session.status === 200 ? { bytes: session.body['bytes'] } : {}),
        scans,
        kept,
      },
    }
  }
  if (statuses.includes(200)) {
    return { status: 200, body: { ok: true, sessionId: id, ...(session.status === 200 ? { bytes: session.body['bytes'] } : {}), scans } }
  }
  return { status: 404, body: { error: 'Session not found' } }
}
