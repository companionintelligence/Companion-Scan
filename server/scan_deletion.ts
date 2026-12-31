/**
 * Deleting a scan, so that nothing made from it is left behind: the camera frames it was built from, every file the
 * pipelines wrote beside it, and its place in the worlds. `DELETE /scans/:filename` and `DELETE /scans?confirm=delete-all`
 * are a few lines each in server/main.ts and call this, so that the order, the refusals and the failures are one thing
 * that a test can run against real directories (main.ts serves at import and cannot be imported).
 *
 * ## What a deletion takes
 *
 *   - the scan's GLB and its sidecar;
 *   - what the optimizer wrote: `.opt.glb`, `.lod1.glb`, `.lod2.glb`, `.manifest.json`;
 *   - what LingBot-Map wrote: `.lingbot.glb`, a point cloud coloured from the session's photographs, which for a scan made
 *     from an upload is the only real geometry it has;
 *   - what the splat and person jobs wrote (the suffixes main.ts serves as splat artifacts) and a person scan's `.4d/` folder;
 *   - what panoptic-lift wrote: `.panoptic.detections.json` and `.panoptic-lift.manifest.json`;
 *   - the RoomPlan room the iOS app sent with it, `.roomplan.json` (server/room_plan.ts);
 *   - its detections' photo crops, the `.crops/` folder the upload wrote (server/scan_crops.ts): cut from its camera frames;
 *   - its interactive assets' `.interactive/` folder: the GLBs and delivery reports, and the PhysAg3D case folders that hold
 *     a copy of the keyframe each was made from (server/physag3d/asset_files.ts); a case folder under PHYSAG3D_RUNS_DIR goes
 *     with the session whose frame it copied (`removeSessionCopies`);
 *   - what SenseNova wrote for it: `.sensenova/<jobId>/`, found through the scan's finished jobs;
 *   - the camera-frame sessions only this scan names (server/session_deletion.ts), and the summaries uploaded for them
 *     (server/scan_summaries.ts), which main.ts removes in the same hook as the PhysAg3D copies;
 *   - the world exports that hold a copy of its geometry, and the scan's row, its jobs and its patches in every world.
 *
 * ## The order, and what a failure leaves
 *
 * 1. Mark the scan as being deleted, cancel the jobs waiting for it, and ask the ones running on it to stop
 *    (server/scan_job_guard.ts). A deletion is never refused because a job is running (C-01: the phone that withdraws its
 *    consent was told 409 and the frames and the model stayed). It waits a short while (`STOP_WAIT_MS`) for those jobs to
 *    end. When one has not, the deletion is kept: a `scan-delete` WorldJob, which the pump runs as soon as the last of them
 *    has ended and before any other job, and which a restart runs first (main.ts). The reply is then a 202 that says so,
 *    and until the job has run the scan stays marked: no job starts on it, and none of it is listed or served. The world
 *    exports that hold a copy of it are removed before that reply. Asked again, the delete answers 202 while it waits and
 *    404 once it is gone.
 * 2. The sessions, then the scan's own files, then the worlds. A scan that stays because something could not be removed
 *    keeps every link to what is left, so deleting it again finishes the job: the reply is a 500 with counts, never a
 *    200 over a file that is still there. A file that is already gone counts as removed, so a repeated delete succeeds.
 *
 * A job that ends after it was asked to stop has written nothing that stays: the deletion runs after it, and takes what it
 * wrote. `DELETE /scans?confirm=delete-all` is the exception, as it always was: it refuses (409) while a job runs on any scan,
 * and removes nothing, because it is not a withdrawal of one scan but a person clearing the server.
 *
 * Replies name no path. A reason, if there is one, is an error's name.
 */
import { INTERACTIVE_ASSET_DIR_SUFFIX } from './physag3d/asset_files.ts'
import { within } from './run_with_deadline.ts'
import { CROPS_DIR_SUFFIX } from './scan_crops.ts'
import { safeSlug, scanIdFor } from './scan_id.ts'
import {
  holdDeletion,
  type RunningScanJob,
  markEveryScanBeingDeleted,
  markScansBeingDeleted,
  markSessionsBeingDeleted,
  releaseDeletion,
  scanDeletionKey,
  scanFilesBeingDeleted,
  stopWaitMs,
} from './scan_job_guard.ts'
import {
  deleteAllSessions,
  deleteScanSessions,
  type RemoveSessionCopies,
  scanSessionDeletionBody,
  scanSessionsToDelete,
  UNPUBLISHED_UPLOAD_MAX_AGE_MS,
} from './session_deletion.ts'
import { PART_SUFFIX } from './world/scan_store.ts'
import { ROOM_PLAN_SUFFIX } from './room_plan.ts'
import { DEPTH_RECONSTRUCT_MANIFEST_SUFFIX, LAYERS_INDEX_SUFFIX, LIDAR_LAYER_SUFFIX, SPLAT_LAYER_SUFFIX } from '../src/shared/scan-layers.ts'
import * as fs from 'node:fs/promises'
import { errorKind, isNotFound } from './fs_util.ts'


/** What the optimizer writes beside a scan, by suffix. */
export const OPTIMIZER_SUFFIXES = ['.opt.glb', '.lod1.glb', '.lod2.glb', '.manifest.json'] as const

/** LingBot-Map's point cloud for a scan, written beside it. */
const LINGBOT_GLB_SUFFIX = '.lingbot.glb'

/**
 * What panoptic-lift writes beside a scan (server/panoptic/panoptic_lift.ts): its placed objects and its run index.
 * Taken here whatever main.ts serves, because a lift's objects describe the scan's room (F-22). main.ts serves the same
 * two names (SPLAT_ARTIFACT_MIME) and passes them in `splatSuffixes` too; a name in both lists is removed once.
 */
const PANOPTIC_LIFT_SUFFIXES = ['.panoptic.detections.json', '.panoptic-lift.manifest.json'] as const

/**
 * The RoomPlan room the upload kept beside the scan (server/room_plan.ts). Taken here whatever main.ts serves, for the reason
 * panoptic-lift's files are: it describes the scan's room. main.ts serves it too, so it is in `splatSuffixes` as well.
 */
const ROOM_SUFFIXES = [ROOM_PLAN_SUFFIX] as const
/** Revision receipts are local scan data. Deleting a scan does not recall previously sent Memory events. */
const MEMORY_SUFFIXES = ['.memory-push.json', '.memory-summary.json'] as const

/**
 * The scan's layers (src/shared/scan-layers.ts): the lidar and splat GLBs, their index, and the depth-reconstruct run
 * record. A layer is in the scan's frame and means nothing without it. main.ts serves the run record too, so it is in
 * `splatSuffixes` as well.
 */
const LAYER_SUFFIXES = [LIDAR_LAYER_SUFFIX, SPLAT_LAYER_SUFFIX, LAYERS_INDEX_SUFFIX, DEPTH_RECONSTRUCT_MANIFEST_SUFFIX] as const

/** The folder under the scans directory that SenseNova jobs write into, one folder per job. */
const SENSENOVA_DIR = '.sensenova'

/** The reply a route sends: a status and a body, so the route is a few lines. */
export interface ScanDeleteReply {
  status: 200 | 202 | 400 | 404 | 409 | 500 | 503
  body: Record<string, unknown>
}

/** What the world side of a deletion is asked to do. main.ts implements it over the world files. */
export interface ScanDeletionDeps {
  scansDir: string
  sessionsDir: string
  /** The suffixes, with their dot, of the files the splat and person jobs write beside a scan (main.ts SPLAT_ARTIFACT_MIME). */
  splatSuffixes: readonly string[]
  /**
   * Cancels the jobs waiting for the scan in every world, and says which are running on it and which finished
   * SenseNova jobs wrote a folder for it.
   */
  claimJobs(filename: string): Promise<{ running: RunningScanJob[]; senseNovaJobIds: string[] }>
  /**
   * Asks the jobs `jobIds` to stop, and resolves when every one of them has ended, however it ended (main.ts: the pump's
   * `stop`, with `StoppedForDeletion`). A job that is not running has ended.
   */
  stopJobs(jobIds: readonly string[]): Promise<void>
  /**
   * Keeps the deletion for later: records a `scan-delete` job for the scan, to run as soon as the jobs `after` have ended,
   * before any other job (main.ts, the pump's `enqueueFirst`). One per scan: asked again, it is the job already there. The
   * marks that keep the scan from being worked on, listed or served are held by the caller until that job has run.
   */
  finishLater(filename: string, after: readonly string[]): Promise<void>
  /**
   * How long to wait for the running jobs to end before the deletion is kept for later. When left out, `STOP_WAIT_MS` or
   * the environment's `DELETE_STOP_WAIT_MS` (scan_job_guard.ts `stopWaitMs`).
   */
  stopWaitMs?: number
  /**
   * Removes the world exports that hold a copy of the scan's geometry (`<world>.world.glb`, built on demand by a job), whether or
   * not the world they came from still lists the scan (a scan that was moved to another Place leaves the export of the world it
   * left holding it), and resolves how many it removed. An export that cannot be read as an export cannot be shown not to hold
   * the scan, and is removed with a scan that was found: `scanFound` says the deletion found its files or the frames only it
   * names, and the world side finds it too through a world that lists it or an export that names it. It is never the evidence
   * itself, so a request for a scan that is not there removes nothing. Throws when one cannot be read or removed.
   */
  dropWorldExports(filename: string, scanFound: boolean): Promise<number>
  /**
   * Takes the scan, its jobs, its comments and its patches (a placement a move kept in the world the scan left among them) out of
   * every world, and resolves how many worlds held anything of it. Throws when a world cannot be changed.
   */
  removeFromWorlds(filename: string): Promise<number>
  /**
   * Removes the copies of a session's frames that live outside its folder, before each of the scan's sessions goes:
   * the PhysAg3D case folders under PHYSAG3D_RUNS_DIR, which the scan's own `.interactive/` folder does not hold.
   */
  removeSessionCopies?: RemoveSessionCopies
}

export interface ScanFilesRemoved {
  glb: boolean
  metadata: boolean
  /** Derived files and folders removed. */
  derived: number
  /** Could not be removed (not counting what was already gone). */
  failed: number
}

type Outcome = 'removed' | 'absent' | 'failed'

/** Removes one path. A path that is already gone is `absent`, which is as good as removed. A link is removed as a link. */
async function removeEntry(path: string, recursive: boolean): Promise<Outcome> {
  try {
    await fs.rm(path, { recursive })
    return 'removed'
  } catch (error) {
    if (isNotFound(error)) return 'absent'
    // A name the file system cannot hold names no file: the derived names are longer than the GLB's (".splat-finish.manifest.json"),
    // so a scan with a very long file name asks for one that cannot exist, and that is as good as absent, not a failure to remove.
    if ((error as { code?: string }).code === 'ENAMETOOLONG') return 'absent'
    console.error(`[scan delete] could not remove a file (${errorKind(error)})`)
    return 'failed'
  }
}

/** Whether `filename` is a name this module may build paths from: a plain GLB name, no separators, no control characters. */
export function isPlainScanFilename(filename: string): boolean {
  return filename.length > 0 &&
    filename.endsWith('.glb') &&
    !filename.startsWith('.') &&
    !/[\\/\u0000-\u001f\u007f]/.test(filename)
}

/**
 * Removes what was made from the scan, and then the scan: the files the pipelines wrote beside it, its `.4d/` folder and
 * the folders SenseNova wrote for `senseNovaJobIds` first, attempting every one so that one that cannot be removed does not
 * hide the others; then its GLB and its sidecar, and only when nothing above failed. A scan that stays because something
 * could not be removed is still the scan: it is listed, it names its sessions, and deleting it again finishes the job. Never
 * throws: each outcome is counted.
 */
export async function removeScanFiles(opts: {
  scansDir: string
  filename: string
  splatSuffixes: readonly string[]
  senseNovaJobIds?: readonly string[]
}): Promise<ScanFilesRemoved> {
  const { scansDir, filename } = opts
  const base = filename.replace(/\.glb$/, '')
  const result: ScanFilesRemoved = { glb: false, metadata: false, derived: 0, failed: 0 }
  const count = (outcome: Outcome, onRemoved: () => void): void => {
    if (outcome === 'removed') onRemoved()
    else if (outcome === 'failed') result.failed += 1
  }

  const derivedFiles = [...new Set([
    ...OPTIMIZER_SUFFIXES,
    LINGBOT_GLB_SUFFIX,
    ...PANOPTIC_LIFT_SUFFIXES,
    ...ROOM_SUFFIXES,
    ...MEMORY_SUFFIXES,
    ...LAYER_SUFFIXES,
    ...opts.splatSuffixes,
  ])].map((suffix) => `${scansDir}/${base}${suffix}`)
  for (const path of derivedFiles) count(await removeEntry(path, false), () => (result.derived += 1))
  const derivedFolders = [
    `${scansDir}/${base}.4d`,
    `${scansDir}/${base}${INTERACTIVE_ASSET_DIR_SUFFIX}`,
    `${scansDir}/${base}${CROPS_DIR_SUFFIX}`,
    ...(opts.senseNovaJobIds ?? []).map((jobId) => `${scansDir}/${SENSENOVA_DIR}/${safeSlug(jobId)}`),
  ]
  for (const path of derivedFolders) count(await removeEntry(path, true), () => (result.derived += 1))
  if (result.failed > 0) return result

  // The scan itself goes last. Its GLB first: the sidecar is what names its sessions and its Place, so it stays while the GLB does.
  const glb = await removeEntry(`${scansDir}/${filename}`, false)
  count(glb, () => {
    result.glb = true
  })
  if (glb !== 'failed') {
    count(await removeEntry(`${scansDir}/${base}.json`, false), () => {
      result.metadata = true
    })
  }
  return result
}

/**
 * `DELETE /scans/:filename`. Never throws: whatever goes wrong is a 500 with a fixed message, logged by the error's name.
 */
export async function deleteScan(filename: string, deps: ScanDeletionDeps): Promise<ScanDeleteReply> {
  if (!isPlainScanFilename(filename)) return { status: 400, body: { error: 'Invalid filename' } }
  // The mark goes up before anything is looked at, so a job that starts now sees it (scan_job_guard.ts).
  const lift = markScansBeingDeleted([scanIdFor(filename), filename])
  try {
    let claim = await deps.claimJobs(filename)
    if (claim.running.length > 0) {
      // Every upload starts an optimize-scan job at once, so a withdrawal right after a scan was sent meets one; a splat or
      // a COLMAP run can take hours. Each is asked to stop, and waited for a short while.
      const asked = claim.running
      const ended = await within(deps.stopJobs(asked.map((job) => job.jobId)).then(() => true), deps.stopWaitMs ?? stopWaitMs(), false)
      // Looked at again whether or not they ended: a job queued meanwhile is cancelled, and a SenseNova job that stopped is a
      // finished one now, whose folder goes with the scan.
      claim = await deps.claimJobs(filename)
      if (!ended || claim.running.length > 0) {
        const running = [...new Map([...asked, ...claim.running].map((job) => [job.jobId, job])).values()]
        await keepForLater(filename, running, deps)
        return {
          status: 202,
          body: {
            ok: true,
            pending: true,
            filename,
            message: 'A job was still working on this scan. It has been asked to stop, and the scan, everything made from it ' +
              'and its camera frames will be deleted as soon as it has ended. Until then none of it is listed or served. ' +
              'Ask again to see when it is gone: the answer is then 404.',
            running,
          },
        }
      }
    }
    const keyframes = await deleteScanSessions({
      scansDir: deps.scansDir,
      sessionsDir: deps.sessionsDir,
      filename,
      removeCopies: deps.removeSessionCopies,
    })
    if (keyframes.report.failed.length > 0) {
      return {
        status: 500,
        body: {
          error: 'Could not remove all of this scan\'s camera frames, so the scan was kept. Try again.',
          keyframes: scanSessionDeletionBody(keyframes),
        },
      }
    }
    const files = await removeScanFiles({
      scansDir: deps.scansDir,
      filename,
      splatSuffixes: deps.splatSuffixes,
      senseNovaJobIds: claim.senseNovaJobIds,
    })
    if (files.failed > 0) {
      return {
        status: 500,
        body: {
          error: 'Could not remove all of this scan\'s files, so the scan was kept. Try again.',
          files: { failed: files.failed },
          keyframes: scanSessionDeletionBody(keyframes),
        },
      }
    }
    // Before the worlds: a failure here is a 500 that leaves the scan in its worlds, so deleting it again removes the export.
    // Whether anything of the scan itself was found is told to the world side first, which decides what an export that cannot
    // be read is: a part of a scan that was there, or something that nothing says is a scan's (the 404 below).
    const keyframeSessions = keyframes.report.deleted.length
    const worldExports = await deps.dropWorldExports(filename, files.glb || files.metadata || files.derived > 0 || keyframeSessions > 0)
    // The worlds last, and always: a scan whose files are already gone (an earlier try that stopped after them, or a file
    // deleted by hand) may still have a row, jobs and patches in a world, and what a person asked for is the scan gone.
    const worlds = await deps.removeFromWorlds(filename)
    if (!files.glb && !files.metadata && files.derived === 0 && keyframeSessions === 0 && worldExports === 0 && worlds === 0) {
      return { status: 404, body: { error: 'Scan not found' } }
    }
    return {
      status: 200,
      body: {
        ok: true,
        filename,
        deleted: { glb: files.glb, metadata: files.metadata, sidecars: files.derived, keyframeSessions, worldExports, worlds },
        keyframes: scanSessionDeletionBody(keyframes),
      },
    }
  } catch (error) {
    console.error(`[scan delete] stopped on an error (${errorKind(error)})`)
    return { status: 500, body: { error: 'Could not delete the scan. Nothing was reported as removed that was not.' } }
  } finally {
    lift()
  }
}

/**
 * Holds the marks of a scan whose deletion is kept for later, until `releaseScanDeletion`: the scan's own, and those of the
 * sessions its deletion will take, so that from now on no job starts on it and none of it, frames included, is listed or
 * served. The route calls it when it answers 202, and main.ts at boot for each `scan-delete` job a restart found. Holding
 * one that is held already changes nothing.
 */
export async function holdScanDeletion(filename: string, dirs: { scansDir: string; sessionsDir: string }): Promise<void> {
  const liftScan = markScansBeingDeleted([scanIdFor(filename), filename])
  let sessions: string[] = []
  try {
    sessions = await scanSessionsToDelete({ ...dirs, filename })
  } catch (error) {
    // The frames are hidden only as a courtesy until the deletion runs, and the deletion finds them itself.
    console.error(`[scan delete] could not read which sessions go with a scan (${errorKind(error)})`)
  }
  const liftSessions = markSessionsBeingDeleted(sessions)
  holdDeletion(scanDeletionKey(filename), () => {
    liftScan()
    liftSessions()
  })
}

/** Lifts what `holdScanDeletion` held, once the deletion it was kept for has run, whatever it came to. */
export function releaseScanDeletion(filename: string): void {
  releaseDeletion(scanDeletionKey(filename))
}

/**
 * Records the deletion as a job to finish once `running` have ended, holding the scan's marks till then. The world exports
 * that hold a copy of the scan go now: an export is a file anyone who can see its world may fetch, and it is built again on
 * request. The scan was found, since a job is working on it.
 */
async function keepForLater(filename: string, running: readonly RunningScanJob[], deps: ScanDeletionDeps): Promise<void> {
  await holdScanDeletion(filename, deps)
  try {
    await deps.dropWorldExports(filename, true)
    await deps.finishLater(filename, running.map((job) => job.jobId))
  } catch (error) {
    // Nothing will run to lift them, so they are lifted here, and the 500 says the scan was not deleted.
    releaseScanDeletion(filename)
    throw error
  }
}

/**
 * Whether a file name under `/scans` is the scan being deleted or one of the files made from it: its GLB, the optimizer's,
 * LingBot-Map's, panoptic-lift's, its RoomPlan room, the splat and person files (`splatSuffixes`), the scan's base name, and the folders
 * served under `/scans/<folder>/<file>`: a person sequence's frames (`.4d`) and the interactive assets. main.ts answers 404
 * for it, as for a scan that is gone.
 */
export function isServedFileOfScanBeingDeleted(name: string, splatSuffixes: readonly string[]): boolean {
  for (const filename of scanFilesBeingDeleted()) {
    const base = filename.replace(/\.glb$/, '')
    if (name === filename || name === base || name === `${base}.json`) return true
    if (name === `${base}.4d` || name === `${base}${INTERACTIVE_ASSET_DIR_SUFFIX}`) return true
    const suffixes = [...OPTIMIZER_SUFFIXES, LINGBOT_GLB_SUFFIX, ...PANOPTIC_LIFT_SUFFIXES, ...ROOM_SUFFIXES, ...MEMORY_SUFFIXES, ...LAYER_SUFFIXES, ...splatSuffixes]
    if (suffixes.some((suffix) => name === `${base}${suffix}`)) return true
  }
  return false
}

/** What `DELETE /scans?confirm=delete-all` is asked to do in the worlds. */
export interface DeleteAllDeps extends LeftoverDirs {
  scansDir: string
  sessionsDir: string
  splatSuffixes: readonly string[]
  /** The jobs running on any scan, in every world. */
  runningJobs(): Promise<RunningScanJob[]>
  /**
   * Erases every account's Quick captures, with the links and tasks made from them (server/observations/store.ts), and
   * answers how many. Throws when it cannot.
   */
  forgetObservations?(): number
  /**
   * Removes every uploaded session summary (server/scan_summaries.ts), the ones whose session has no folder left among
   * them, which no session removal would find. Counts what could not be removed.
   */
  removeAllSummaries?(): Promise<{ removed: number; failed: number }>
  /** Removes every world export (each is a copy of scan geometry). Throws when one cannot be removed. */
  dropAllWorldExports(): Promise<number>
  /** Empties every world of scans, scan jobs and scan patches. */
  removeAllFromWorlds(): Promise<unknown>
  /** As `ScanDeletionDeps.removeSessionCopies`, for every session. */
  removeSessionCopies?: RemoveSessionCopies
  /**
   * Removes what a run of the photo method of place-register left in a Place's own folder if it was killed (the database and the
   * model COLMAP made from camera frames: server/register/sfm_workspace.ts). Called once the sessions are gone and
   * before anything else is removed, so a failure here keeps the worlds as they were. It answers how many Places it could not
   * clear, and any is a refusal to say everything is gone: camera data is what this route is for. Optional: a caller with none is
   * unchanged.
   */
  dropDerivedWork?(): Promise<{ failed: number } | void>
}

/** Names directly under `scansDir`, read once, so that removing them does not disturb the listing. */
async function topLevelEntries(scansDir: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>> {
  const entries: Array<{ name: string; isFile: boolean; isDirectory: boolean }> = []
  for (const entry of await fs.readdir(scansDir, { withFileTypes: true })) entries.push({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() })
  return entries
}

/** Where /ingest-video and /ingest-photos write an upload while it arrives and their script reads it, in the scans folder. */
export const INGEST_TMP_DIR = 'tmp'

/** The temporary copy a write makes beside its target before renaming it into place: `<target>.<uuid>.tmp`. */
const WRITE_TEMP_RE = /\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/

export interface LeftoverDirs {
  scansDir: string
  /** The worlds folder, whose world and export writes leave such copies too. */
  worldsDir?: string
  /** Whether a name in the ingest folder belongs to an upload being taken now. */
  ingestInFlight?: (name: string) => boolean
}

/**
 * Removes what a stop of the server left of an upload or a write that it cut short: an ingest's video or photos in the
 * scans folder's tmp/, which no scan or session names, and the temporary copies of sidecar, room and world writes. An
 * upload being taken now is left alone, and so is a copy written within `quietMs`. `tmpUnread` says that tmp/ is there and
 * could not be listed, so what it holds is not known. Never throws.
 */
export async function removeUploadLeftovers(dirs: LeftoverDirs, quietMs: number, now: number = Date.now()): Promise<{ removed: number; failed: number; tmpUnread: boolean }> {
  const outcomes: Outcome[] = []
  const tmp = `${dirs.scansDir}/${INGEST_TMP_DIR}`
  const inTmp = await namesIn(tmp)
  for (const name of inTmp ?? []) {
    if (!dirs.ingestInFlight?.(name)) outcomes.push(await removeEntry(`${tmp}/${name}`, true))
  }
  for (const dir of [dirs.scansDir, dirs.worldsDir]) {
    if (dir === undefined) continue
    for (const name of await namesIn(dir) ?? []) {
      if (!WRITE_TEMP_RE.test(name)) continue
      const info = await fs.stat(`${dir}/${name}`).catch(() => null)
      if (info && now - info.mtimeMs >= quietMs) outcomes.push(await removeEntry(`${dir}/${name}`, false))
    }
  }
  return { ...tally(outcomes), tmpUnread: inTmp === null }
}

/**
 * Removes the scan uploads cut short longer ago than any upload takes, with what was written beside each: a `.part`
 * that never became its `.glb` leaves a sidecar, a room and crops that no scan names. Never throws.
 */
export async function removeUnpublishedUploads(scansDir: string, now: number = Date.now()): Promise<{ removed: number; failed: number }> {
  const outcomes: Outcome[] = []
  const names = await namesIn(scansDir) ?? []
  for (const name of names) {
    if (!name.endsWith(`.glb${PART_SUFFIX}`)) continue
    const info = await fs.stat(`${scansDir}/${name}`).catch(() => null)
    if (!info || now - info.mtimeMs <= UNPUBLISHED_UPLOAD_MAX_AGE_MS) continue
    const glb = name.slice(0, -PART_SUFFIX.length)
    const base = glb.slice(0, -'.glb'.length)
    // A `.part` beside its `.glb` is one whose claim lost to an upload that had just finished (scan_store.ts): the
    // files beside it are that scan's.
    if (!names.includes(glb)) {
      for (const file of [`${base}.json`, `${base}${ROOM_PLAN_SUFFIX}`]) outcomes.push(await removeEntry(`${scansDir}/${file}`, false))
      outcomes.push(await removeEntry(`${scansDir}/${base}${CROPS_DIR_SUFFIX}`, true))
    }
    // Last, so that a removal that failed is tried again at the next start.
    outcomes.push(await removeEntry(`${scansDir}/${name}`, false))
  }
  return tally(outcomes)
}

/** The names in `dir`: none when it is not there, and null, which is logged, when it cannot be read. */
async function namesIn(dir: string): Promise<string[] | null> {
  try {
    return await fs.readdir(dir)
  } catch (error) {
    if (isNotFound(error)) return []
    console.error(`[scan delete] could not look for files left in a folder (${errorKind(error)})`)
    return null
  }
}

function tally(outcomes: Outcome[]): { removed: number; failed: number } {
  return { removed: outcomes.filter((o) => o === 'removed').length, failed: outcomes.filter((o) => o === 'failed').length }
}

/**
 * `DELETE /scans?confirm=delete-all`: every scan, every file made from one, every camera-frame session and every account's
 * Quick captures, with what an interrupted upload or write left. Places and their reference photos stay. A scan being written right now (a `.part`
 * younger than an upload can take) is left alone, and so is an upload being taken (`ingestInFlight`).
 * Refuses (409) while a job runs on any scan, for the reason a single delete does. Answers 503, not done, while the folder
 * of interrupted uploads cannot be listed. Never throws.
 */
export async function deleteAllScans(deps: DeleteAllDeps, now: number = Date.now()): Promise<ScanDeleteReply> {
  const lift = markEveryScanBeingDeleted()
  try {
    const running = await deps.runningJobs()
    if (running.length > 0) {
      return {
        status: 409,
        body: {
          error: 'Scans are still being processed, so nothing was deleted. Try again when the jobs have finished.',
          running,
        },
      }
    }
    // No scan names these, so a store that cannot be written stops this before anything else goes.
    const observations = deps.forgetObservations?.() ?? 0
    // The camera frames go first, for the reason a single delete takes them first: a failure must leave the scans that name them.
    const sessions = await deleteAllSessions(deps.sessionsDir, { removeCopies: deps.removeSessionCopies })
    if (sessions.failed.length > 0) {
      return {
        status: 500,
        body: {
          error: 'Could not remove all camera frames, so the scans were kept. Try again.',
          keyframeSessions: { deleted: sessions.deleted.length, failed: sessions.failed.length },
        },
      }
    }
    const derived = await deps.dropDerivedWork?.()
    if (derived && derived.failed > 0) {
      return {
        status: 500,
        body: {
          error: 'Could not remove everything made from the camera frames, so the scans were kept. Try again.',
          derivedWork: { failed: derived.failed },
        },
      }
    }
    let deleted = 0
    let failed = 0
    for (const entry of await topLevelEntries(deps.scansDir)) {
      let outcome: Outcome | null = null
      if (
        entry.isDirectory &&
        (entry.name.endsWith('.4d') || entry.name.endsWith(INTERACTIVE_ASSET_DIR_SUFFIX) || entry.name.endsWith(CROPS_DIR_SUFFIX) ||
          entry.name === SENSENOVA_DIR)
      ) {
        outcome = await removeEntry(`${deps.scansDir}/${entry.name}`, true)
      } else if (entry.isFile && entry.name.endsWith(`.glb${PART_SUFFIX}`)) {
        // An upload that is still arriving keeps its file. One that was cut short will never be published, and is camera data.
        const info = await fs.stat(`${deps.scansDir}/${entry.name}`).catch(() => null)
        if (info?.mtime && now - info.mtime.getTime() > UNPUBLISHED_UPLOAD_MAX_AGE_MS) {
          outcome = await removeEntry(`${deps.scansDir}/${entry.name}`, false)
        }
      } else if (
        entry.isFile &&
        (entry.name.endsWith('.glb') || entry.name.endsWith('.json') || deps.splatSuffixes.some((suffix) => entry.name.endsWith(suffix)))
      ) {
        outcome = await removeEntry(`${deps.scansDir}/${entry.name}`, false)
      }
      if (outcome === 'removed') deleted += 1
      else if (outcome === 'failed') failed += 1
    }
    const leftovers = await removeUploadLeftovers(deps, UNPUBLISHED_UPLOAD_MAX_AGE_MS, now)
    deleted += leftovers.removed
    failed += leftovers.failed
    // The summaries describe the sessions and scans just removed (F-08). Before the worlds, like everything else here.
    const summaries = deps.removeAllSummaries ? await deps.removeAllSummaries() : { removed: 0, failed: 0 }
    failed += summaries.failed
    if (failed > 0) {
      return {
        status: 500,
        body: { error: 'Could not remove everything, so the worlds were left as they were. Try again.', deleted, failed },
      }
    }
    // Raw video and photos of an upload cut short may still be there.
    if (leftovers.tmpUnread) {
      return {
        status: 503,
        body: { error: 'Could not look for what an interrupted upload left, so the worlds were left as they were. Try again.', deleted },
      }
    }
    await deps.dropAllWorldExports()
    await deps.removeAllFromWorlds()
    return { status: 200, body: { ok: true, deleted, keyframeSessions: sessions.deleted.length, summaries: summaries.removed, observations } }
  } catch (error) {
    console.error(`[scans clear] stopped on an error (${errorKind(error)})`)
    return { status: 500, body: { error: 'Could not clear the scans. Nothing was reported as removed that was not.' } }
  } finally {
    lift()
  }
}
