/**
 * A scan sent again for the capture session it was made in, stored over the scan it replaces (TAM-1).
 *
 * A scan's id is its filename's (server/scan_id.ts), and everything people do to a scan hangs off that id or that
 * filename: editor patches, comments, the Place it was moved to (its sidecar), jobs, and the files made from it (the
 * optimizer's LODs, splats, LingBot, the floor plan, layer files). The Quest app sends a scan again when a tag is edited
 * after Stop (ScanCapture.Resave in the Unity capture package): it uploads the scan anew, finalizes the session naming the
 * filename the upload answered with, and deletes the earlier copy when that name is not the earlier one. Stored under a new
 * name, the resave was a new scan, and the delete took the old one's patches, comments and outputs with it.
 *
 * So an upload whose sidecar names a capture session that was finalized naming a scan that is still here, and whose own
 * sidecar names the same session, is stored over that scan: same filename, same id. The upload answers with that filename,
 * the app sees the name it already had and deletes nothing. The capture's content comes from the new copy (its GLB and its
 * sidecar's detections); what the server or a person set on the scan (its Place, its calibration, its name and capture
 * time) is kept from the earlier sidecar (mergeReplacementSidecar). The optimizer's outputs are removed, because they copy
 * the tags the new copy changed, and the caller optimizes it again. Everything else made from the scan is kept: a resave
 * carries the same geometry.
 *
 * The scan's GLB is never missing while this happens: a world read that found no GLB would drop the scan's row, and the
 * hand-over would drop its patches with it. The earlier GLB and sidecar are hard-linked aside first, then the new sidecar
 * and the new GLB are renamed over them, each an atomic rename.
 *
 * The earlier copy is kept aside for a while (REPLACED_KEEP_MS), hidden under the scans directory, because the app takes a
 * resave back by deleting it: when the finalize after the upload fails, it deletes "the new copy" so that "the earlier copy
 * stays as it was". A delete of the scan in that window puts the earlier copy back instead (`restore`). Every real deletion
 * removes the copy kept aside (`forget`), and so does the end of the window, so nothing of a deleted or withdrawn capture
 * stays behind. The window outlives a restart: a record beside the copy (`<filename>.kept`) says which replacement it
 * belongs to and when its window ends, it is written before the scan changes, and the next process takes it up (`resume`).
 * The app's take-back is one delete naming the scan's own filename, so a server that forgot the copy would delete the scan.
 *
 * Only an upload of the same capture is stored over a scan (`scanReplacedByUpload`): the same geometry (`sameGeometry`,
 * since the jobs that read it are not run again) and tags whose objectIds are stable (`stableDetectionIds`, since the
 * editor's patches are keyed by them and are kept).
 */
import * as fs from 'node:fs/promises'
import { isStableObjectId } from '../../src/shared/object-id.ts'
import { isNotFound } from '../fs_util.ts'
import { sessionDirPath } from '../session_id.ts'
import { ROOM_PLAN_SUFFIX } from '../room_plan.ts'
import { OPTIMIZER_SUFFIXES } from '../scan_deletion.ts'
import { PART_SUFFIX, writeAll } from './scan_store.ts'

/** The hidden folder under the scans directory where the copy an upload replaced waits. Nothing lists or serves a name starting with a dot. */
export const REPLACED_DIR = '.replaced'

/** How long the copy an upload replaced is kept for a client that takes the upload back. The app's finalize follows its upload at once. */
export const REPLACED_KEEP_MS = 10 * 60_000

/** The record beside a copy kept aside, named for the scan (`<filename>.kept`), so the copy's window outlives a restart. */
export const KEPT_RECORD_SUFFIX = '.kept'

/**
 * Where the scan is: which Place, floor, room and area. Set by the upload, and then by the server when a person moves the scan
 * (rewriteScanProject) or merges Places (rewriteProjectReferences). The earlier sidecar's value is the current one even when
 * it is null (moved out of every Place), so it is kept whenever the earlier sidecar has the key.
 */
const PLACE_FIELDS = ['projectId', 'floorId', 'roomId', 'areaId'] as const

/**
 * What the capture was placed and named with, and when it was captured: kept from the earlier sidecar when it has a value.
 * The calibration may have been replaced by a job since (splat-align, withReplacedCalibration), the scan's first placement
 * was stamped from it (ScanManifest.calibratedLocalToWorld), and the app stamps `capturedAt` with the export time, which a
 * resave moves on.
 */
const KEPT_FIELDS = [
  'projectTransform',
  'calibration',
  'calibrationMethod',
  'calibrationStatus',
  'calibrationFrameId',
  'calibrationGroundY',
  'calibrationOutsidePlaceFrame',
  'scaleMode',
  'scaleKind',
  'scanName',
  'capturedAt',
] as const

/**
 * What only the server writes into a scan's sidecar, never taken from an upload: who made the scan (`owner`, LOGIN-08 of
 * the sign-in review, written by the upload route). The merge keeps the earlier sidecar's value as it is; the route then
 * sets it by its own rule (server/main.ts, at the call of mergeReplacementSidecar).
 */
const SERVER_FIELDS: ReadonlySet<string> = new Set(['owner', 'replacedAt', 'replacements'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The sidecar of a scan stored over an earlier copy of the same capture: the new copy's content, with the Place and the
 * placement the earlier sidecar holds, and the earlier value of any field the new copy leaves out or sends as null.
 * `replacedAt` says when, and `replacements` how many times, so a reader can tell the content changed under the same id.
 * A field only the server writes (SERVER_FIELDS) is never the new copy's.
 */
export function mergeReplacementSidecar(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  replacedAt: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...previous }
  for (const [key, value] of Object.entries(next)) {
    if (SERVER_FIELDS.has(key)) continue
    if (value !== null && value !== undefined) merged[key] = value
  }
  for (const key of PLACE_FIELDS) {
    if (Object.hasOwn(previous, key)) merged[key] = previous[key]
  }
  for (const key of KEPT_FIELDS) {
    if (previous[key] !== null && previous[key] !== undefined) merged[key] = previous[key]
  }
  merged['replacedAt'] = replacedAt
  const earlier = previous['replacements']
  merged['replacements'] = (typeof earlier === 'number' && Number.isInteger(earlier) && earlier > 0 ? earlier : 0) + 1
  return merged
}

async function readJsonRecord(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path, 'utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

export interface ReplacedScan {
  filename: string
  /** The earlier copy's sidecar, as stored. */
  previous: Record<string, unknown>
}

export interface ReplaceTargetQuery {
  scansDir: string
  sessionsDir: string
  /** The sidecar the upload carried, parsed, or null when it carried none. */
  sidecar: Record<string, unknown> | null
  /** Whether `filename` is a file made from a scan (the optimizer's, LingBot's) rather than a scan. */
  isDerived(filename: string): boolean
  /** Whether a deletion of `filename` has started (scan_job_guard.ts). A scan on its way out is not stored over. */
  beingDeleted(filename: string): boolean
}

/**
 * Whether two sidecars describe the same geometry: the same number of camera poses and of points, as both exporters count
 * them (`poseCount`, `pointCount`, whole numbers the sidecar contract requires; the Quest's pointCount is 0). A resave after
 * a tag edit exports again the capture it already sent, so its counts are the earlier copy's. A phone whose next capture
 * session could not be opened (keyframes.rotate) goes on naming the finalized one, and its later autosaves carry more of
 * the room: each is a scan of its own, aligned and given a floor plan as any upload is.
 */
export function sameGeometry(previous: Record<string, unknown>, next: Record<string, unknown>): boolean {
  for (const key of ['poseCount', 'pointCount']) {
    const earlier = previous[key]
    if (typeof earlier !== 'number' || !Number.isInteger(earlier) || earlier < 0 || next[key] !== earlier) return false
  }
  return true
}

/**
 * Whether every tag a sidecar lists carries an objectId minted for it (isStableObjectId), not its label and its place
 * among the boxes. The editor's patches are keyed by the objectId and stay with a replaced scan, so a numbered id would
 * move them onto another tag once a tag listed before it was deleted: a Quest built before stable ids numbers the boxes
 * it lists (ScanExport.ObjectId). A sidecar listing no tags has none to move.
 */
export function stableDetectionIds(sidecar: Record<string, unknown>): boolean {
  const detections = sidecar['detections']
  if (detections === undefined || detections === null) return true
  return Array.isArray(detections) && detections.every((detection) => isRecord(detection) && isStableObjectId(detection['objectId']))
}

/**
 * The stored scan an upload replaces, or null when it is a scan of its own: the scan its sidecar's session was finalized
 * naming, when that scan is still here, is not being deleted, names the same session, has the same geometry
 * (`sameGeometry`), and both copies key their tags by stable objectIds (`stableDetectionIds`). A session still streaming
 * (the phone's autosave rotates to a new one for every upload) and an upload naming no session replace nothing.
 */
export async function scanReplacedByUpload(query: ReplaceTargetQuery): Promise<ReplacedScan | null> {
  const sidecar = query.sidecar
  const sessionId = sidecar?.['sessionId']
  const dir = sessionDirPath(query.sessionsDir, typeof sessionId === 'string' ? sessionId : null)
  if (!sidecar || !dir) return null
  const session = await readJsonRecord(`${dir}/session.json`)
  if (!session || typeof session['finalizedAt'] !== 'string') return null
  const filename = session['glbFilename']
  if (
    typeof filename !== 'string' ||
    !filename.endsWith('.glb') ||
    filename.startsWith('.') ||
    /[\\/\u0000-\u001f\u007f]/.test(filename) ||
    query.isDerived(filename) ||
    query.beingDeleted(filename)
  ) return null
  if (!(await isFile(`${query.scansDir}/${filename}`))) return null
  const previous = await readJsonRecord(`${query.scansDir}/${filename.replace(/\.glb$/, '.json')}`)
  if (!previous || previous['sessionId'] !== sessionId) return null
  if (!sameGeometry(previous, sidecar) || !stableDetectionIds(previous) || !stableDetectionIds(sidecar)) return null
  return { filename, previous }
}

/** Where `replace` has got to, for a test that looks at the scans directory between two steps. */
export type ReplaceStep = 'bytes-written' | 'kept-aside' | 'sidecar-written' | 'published'

export interface ReplaceRequest {
  filename: string
  bytes: Uint8Array
  /** The sidecar to store, already merged (mergeReplacementSidecar), as text. */
  sidecar: string
  /** The RoomPlan room the upload carried, as text, or null to keep the earlier one. */
  room: string | null
  /** Asked once the scan is held: false when it is no longer one to store over (deleted or deleting meanwhile). */
  stillTarget(): Promise<boolean>
  observe?: (step: ReplaceStep) => void | Promise<void>
}

export interface ReplacementsOptions {
  scansDir: string
  keepMs?: number
}

interface Kept {
  replacementId: string
  /** The room file before the replacement: kept aside, absent (so a restore removes the new one), or not touched. */
  room: 'kept' | 'absent' | 'untouched'
  timer: ReturnType<typeof setTimeout>
}

/** What `<filename>.kept` in REPLACED_DIR holds: enough to take the replacement back after a restart. */
interface KeptRecord {
  filename: string
  replacementId: string
  room: Kept['room']
  /** When the window ends, in milliseconds since 1970. */
  keptUntil: number
}

const ROOM_STATES: ReadonlySet<unknown> = new Set(['kept', 'absent', 'untouched'])

/** A record read back, when it is one and is the record of the scan its name says. */
function keptRecordOf(value: Record<string, unknown> | null, recordName: string): KeptRecord | null {
  if (!value) return null
  const { filename, replacementId, room, keptUntil } = value
  if (typeof filename !== 'string' || `${filename}${KEPT_RECORD_SUFFIX}` !== recordName) return null
  if (!filename.endsWith('.glb') || filename.startsWith('.') || /[\\/\u0000-\u001f\u007f]/.test(filename)) return null
  if (typeof replacementId !== 'string' || replacementId === '' || !ROOM_STATES.has(room)) return null
  if (typeof keptUntil !== 'number' || !Number.isFinite(keptUntil)) return null
  return { filename, replacementId, room: room as Kept['room'], keptUntil }
}

/** The copies uploads replaced lately, by scan filename, and the scans whose optimizer must run again. One per server. */
export class ScanReplacements {
  private readonly scansDir: string
  private readonly keepMs: number
  private readonly kept = new Map<string, Kept>()
  private readonly undone = new Set<string>()
  private readonly reoptimize = new Set<string>()
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(options: ReplacementsOptions) {
    this.scansDir = options.scansDir
    this.keepMs = options.keepMs ?? REPLACED_KEEP_MS
  }

  /**
   * Runs `work` while nothing else replaces, restores or deletes `filename`: a deletion that starts while a replacement
   * is writing waits for it, and a replacement that comes after a deletion finds no scan to store over. The scan delete
   * routes run their deletion through here.
   */
  exclusive<T>(filename: string, work: () => Promise<T>): Promise<T> {
    const before = this.queues.get(filename) ?? Promise.resolve()
    const run = before.then(work, work)
    const settled = run.then(() => undefined, () => undefined)
    this.queues.set(filename, settled)
    void settled.then(() => {
      if (this.queues.get(filename) === settled) this.queues.delete(filename)
    })
    return run
  }

  private aside(name: string): string {
    return `${this.scansDir}/${REPLACED_DIR}/${name}`
  }

  private recordName(filename: string): string {
    return `${filename}${KEPT_RECORD_SUFFIX}`
  }

  /** The timer that ends `filename`'s window, never longer than one window (a clock set back since it was recorded). */
  private windowTimer(filename: string, replacementId: string, ms: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => void this.forget(filename, replacementId), Math.min(Math.max(0, ms), this.keepMs))
    timer.unref?.()
    return timer
  }

  /** Links (or copies, where links are refused) `name` aside, over an earlier copy kept there. False when there is none. */
  private async keepAside(name: string): Promise<boolean> {
    const from = `${this.scansDir}/${name}`
    const to = this.aside(name)
    await fs.rm(to, { force: true })
    try {
      await fs.link(from, to)
      return true
    } catch (error) {
      if (isNotFound(error)) return false
    }
    try {
      await fs.copyFile(from, to)
      return true
    } catch (error) {
      if (isNotFound(error)) return false
      throw error
    }
  }

  private async writeOver(name: string, text: string): Promise<void> {
    const path = `${this.scansDir}/${name}`
    const temp = `${path}.${crypto.randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, text)
      await fs.rename(temp, path)
    } catch (error) {
      await fs.rm(temp, { force: true })
      throw error
    }
  }

  private async removeOptimizerOutputs(base: string): Promise<void> {
    for (const suffix of OPTIMIZER_SUFFIXES) await fs.rm(`${this.scansDir}/${base}${suffix}`, { force: true })
  }

  /**
   * Stores the upload over `filename`, keeping the earlier copy aside. Resolves the replacement's id, or null when the scan
   * is no longer one to store over (the caller stores the upload as a scan of its own). The GLB is listed at every moment.
   */
  replace(request: ReplaceRequest): Promise<{ replacementId: string } | null> {
    return this.exclusive(request.filename, async () => {
      if (!(await request.stillTarget())) return null
      const { filename } = request
      const base = filename.replace(/\.glb$/, '')
      const sidecarName = `${base}.json`
      const roomName = `${base}${ROOM_PLAN_SUFFIX}`
      const part = `${this.scansDir}/${filename}${PART_SUFFIX}`
      await fs.mkdir(`${this.scansDir}/${REPLACED_DIR}`, { recursive: true })

      let sidecarWritten = false
      let roomWritten = false
      let room: Kept['room'] = 'untouched'
      const replacementId = crypto.randomUUID()
      let keptUntil = 0
      try {
        const handle = await fs.open(part, 'w')
        try {
          await writeAll(handle, request.bytes)
        } finally {
          await handle.close()
        }
        await request.observe?.('bytes-written')
        // An earlier replacement's record goes before its copies are taken over, so no record names copies it did not keep.
        await fs.rm(this.aside(this.recordName(filename)), { force: true })
        if (!(await this.keepAside(filename))) throw new Error(`${filename} went before it could be replaced`)
        await this.keepAside(sidecarName)
        if (request.room !== null) room = (await this.keepAside(roomName)) ? 'kept' : 'absent'
        // Recorded before the scan changes: a server that stops from here on takes the replacement back after its restart.
        keptUntil = Date.now() + this.keepMs
        const record: KeptRecord = { filename, replacementId, room, keptUntil }
        await this.writeOver(`${REPLACED_DIR}/${this.recordName(filename)}`, JSON.stringify(record))
        await request.observe?.('kept-aside')
        await this.writeOver(sidecarName, request.sidecar)
        sidecarWritten = true
        if (request.room !== null) {
          await this.writeOver(roomName, request.room)
          roomWritten = true
        }
        await request.observe?.('sidecar-written')
        await fs.rename(part, `${this.scansDir}/${filename}`)
      } catch (error) {
        // Nothing of an upload that did not land is left over the earlier copy.
        await fs.rm(part, { force: true })
        if (sidecarWritten) await fs.rename(this.aside(sidecarName), `${this.scansDir}/${sidecarName}`).catch(() => undefined)
        if (roomWritten && room === 'kept') await fs.rename(this.aside(roomName), `${this.scansDir}/${roomName}`).catch(() => undefined)
        if (roomWritten && room === 'absent') await fs.rm(`${this.scansDir}/${roomName}`, { force: true })
        // The copies aside were taken from the scan as it is now, so an earlier replacement's take-back has nothing left to put back.
        const earlier = this.kept.get(filename)
        if (earlier) clearTimeout(earlier.timer)
        this.kept.delete(filename)
        await this.dropAside(base)
        throw error
      }
      await this.removeOptimizerOutputs(base)
      await request.observe?.('published')

      const earlier = this.kept.get(filename)
      if (earlier) clearTimeout(earlier.timer)
      // A second resave inside the window keeps aside the copy the first one stored: the state its own take-back restores.
      this.kept.set(filename, { replacementId, room, timer: this.windowTimer(filename, replacementId, keptUntil - Date.now()) })
      return { replacementId }
    })
  }

  /**
   * Puts back the copy an upload replaced in the last REPLACED_KEEP_MS: what a client deleting the scan then means. Resolves
   * the size in bytes of the scan put back, or null when there is none, and the caller deletes the scan. The optimizer's
   * outputs of the replaced copy are removed; the caller optimizes it again. Where the scan is (PLACE_FIELDS) is the
   * scan's, not the copy's: a move made while the replacement was in (PATCH /projects/:id/scans/:scanId rewrites the
   * sidecar) stays, as mergeReplacementSidecar keeps the earlier sidecar's on the way in.
   */
  restore(filename: string): Promise<number | null> {
    return this.exclusive(filename, async () => {
      const kept = this.kept.get(filename)
      if (!kept) return null
      const base = filename.replace(/\.glb$/, '')
      const sidecarName = `${base}.json`
      const roomName = `${base}${ROOM_PLAN_SUFFIX}`
      if (await isFile(this.aside(sidecarName))) await this.restoreSidecar(sidecarName)
      if (kept.room === 'kept') await fs.rename(this.aside(roomName), `${this.scansDir}/${roomName}`)
      if (kept.room === 'absent') await fs.rm(`${this.scansDir}/${roomName}`, { force: true })
      await fs.rename(this.aside(filename), `${this.scansDir}/${filename}`)
      await fs.rm(this.aside(this.recordName(filename)), { force: true })
      await this.removeOptimizerOutputs(base)
      clearTimeout(kept.timer)
      this.kept.delete(filename)
      this.undone.add(kept.replacementId)
      return (await fs.stat(`${this.scansDir}/${filename}`)).size
    })
  }

  /**
   * Puts the sidecar kept aside back over the scan's, with the scan's Place fields (PLACE_FIELDS) where the sidecar it
   * replaces has them and they differ. Either side unreadable, or nothing moved, it goes back byte for byte.
   */
  private async restoreSidecar(sidecarName: string): Promise<void> {
    const restored = await readJsonRecord(this.aside(sidecarName))
    const current = await readJsonRecord(`${this.scansDir}/${sidecarName}`)
    const moved = restored && current
      ? PLACE_FIELDS.filter((key) => Object.hasOwn(current, key) && (!Object.hasOwn(restored, key) || restored[key] !== current[key]))
      : []
    if (!restored || !current || moved.length === 0) {
      await fs.rename(this.aside(sidecarName), `${this.scansDir}/${sidecarName}`)
      return
    }
    for (const key of moved) restored[key] = current[key]
    await this.writeOver(sidecarName, JSON.stringify(restored, null, 2))
    await fs.rm(this.aside(sidecarName), { force: true })
  }

  /** Whether the replacement `replacementId` was taken back, so a repeat of its upload is not answered as stored. */
  wasUndone(replacementId: string): boolean {
    return this.undone.has(replacementId)
  }

  /** Whether a copy `filename` replaced is kept aside now. */
  isKept(filename: string): boolean {
    return this.kept.has(filename)
  }

  /** Removes the copies kept aside for scan `base`, the record first, so a record never names a copy that went. */
  private async dropAside(base: string): Promise<void> {
    for (const name of [this.recordName(`${base}.glb`), `${base}.glb`, `${base}.json`, `${base}${ROOM_PLAN_SUFFIX}`]) {
      await fs.rm(this.aside(name), { force: true })
    }
  }

  /**
   * Removes the copy kept aside for `filename`: at the end of the window, and whenever the scan is deleted for real. With
   * `replacementId`, only when that is still the replacement kept (a later one has its own window).
   */
  forget(filename: string, replacementId?: string): Promise<void> {
    return this.exclusive(filename, () => this.forgetHeld(filename, replacementId))
  }

  /** `forget`, for a caller already inside `exclusive(filename)`. */
  async forgetHeld(filename: string, replacementId?: string): Promise<void> {
    const kept = this.kept.get(filename)
    if (replacementId !== undefined && kept?.replacementId !== replacementId) return
    if (kept) clearTimeout(kept.timer)
    this.kept.delete(filename)
    await this.dropAside(filename.replace(/\.glb$/, ''))
  }

  /** Removes every copy kept aside, their records, and the folder: when every scan is cleared. */
  async forgetAll(): Promise<void> {
    for (const kept of this.kept.values()) clearTimeout(kept.timer)
    this.kept.clear()
    await fs.rm(`${this.scansDir}/${REPLACED_DIR}`, { recursive: true, force: true })
  }

  /**
   * Takes up, at start, the copies an earlier process kept aside whose window has not ended, each for the rest of its
   * window, so a take-back that reaches the server after a restart still puts the earlier copy back: the Quest app sends
   * one delete naming the scan's own filename, and without the record that delete would remove the scan for good. A
   * record is taken up when it holds (keptRecordOf), its window is open at `now`, and both its copy aside and the scan
   * are there. Everything else in REPLACED_DIR is removed: a window that ended, a record that does not hold, a copy without
   * a record, a half-written record. Resolves the scans taken up and the names removed.
   */
  async resume(now: number = Date.now()): Promise<{ resumed: string[]; removed: string[] }> {
    const dir = `${this.scansDir}/${REPLACED_DIR}`
    let names: string[]
    try {
      names = await fs.readdir(dir)
    } catch (error) {
      if (isNotFound(error)) return { resumed: [], removed: [] }
      throw error
    }
    const keep = new Set<string>()
    const resumed: string[] = []
    for (const name of names.filter((entry) => entry.endsWith(KEPT_RECORD_SUFFIX)).sort()) {
      const record = keptRecordOf(await readJsonRecord(`${dir}/${name}`), name)
      if (!record || record.keptUntil <= now || this.kept.has(record.filename)) continue
      const base = record.filename.replace(/\.glb$/, '')
      const roomName = `${base}${ROOM_PLAN_SUFFIX}`
      if (!(await isFile(this.aside(record.filename))) || !(await isFile(`${this.scansDir}/${record.filename}`))) continue
      if (record.room === 'kept' && !(await isFile(this.aside(roomName)))) continue
      for (const held of [name, record.filename, `${base}.json`, ...(record.room === 'kept' ? [roomName] : [])]) keep.add(held)
      this.kept.set(record.filename, {
        replacementId: record.replacementId,
        room: record.room,
        timer: this.windowTimer(record.filename, record.replacementId, record.keptUntil - now),
      })
      resumed.push(record.filename)
    }
    const removed: string[] = []
    for (const name of names) {
      if (keep.has(name)) continue
      await fs.rm(`${dir}/${name}`, { recursive: true, force: true })
      removed.push(name)
    }
    return { resumed, removed }
  }

  /** The optimizer was already reading `filename` when it was replaced: run it again once that job has ended. */
  reoptimizeAfter(filename: string): void {
    this.reoptimize.add(filename)
  }

  /** Whether `filename` must be optimized again now that its job has ended, forgetting that it had to. */
  takeReoptimize(filename: string): boolean {
    return this.reoptimize.delete(filename)
  }
}
