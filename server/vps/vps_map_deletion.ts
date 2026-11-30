/**
 * Deleting a Place's visual map wherever it lives (ADR 0018 decision 10, wave 22 ticket 0004, and the OpenVPS pilot's
 * deletion test, docs/pipelines/openvps.md stage 4): its record on the Place, its files and derived features beside the Place,
 * its queued jobs, and the copy loaded on the VPS worker. A map is made from camera frames, so it keeps their retention: it goes
 * when the Place's owner deletes it, when a session it was built from is deleted or purged, and with its Place.
 *
 * ## One revision, in this order (`deleteVpsMapRevision`)
 *
 * Nothing is reported done that is not, and the same request finishes what a failed one left.
 *
 *  1. In the registry's one-writer step: the version is checked, the revision is set `revoked` with its `revokedAt`, and the
 *     version is raised (`revokeVpsMapForDeletion`, ./vps_map_write.ts). Queries stop here: only an active revision answers. An
 *     already revoked revision is deleted whatever version is named, so a retry is one write.
 *  2. Under the lock of the Place's own world (`project-<projectId>`): a job working on the revision that is running, other than
 *     the caller's own (`ownJobId`: a build that failed removes what it made), refuses the deletion, 409 with its id and type, and
 *     the revision stays revoked. Otherwise its queued jobs are taken out of the world. The revocation is written before the jobs
 *     are read, as server/scan_job_guard.ts writes its mark first, so a job that starts in between finds its revision revoked
 *     and skips. A job works on a revision when it names it (`payload.revisionId`) or is the build that minted it
 *     (`vpsRevisionIdForJob`).
 *  3. The worker: `removeMap` stops a build of the map, unloads it and removes the worker's folder for it.
 *  4. Both of its folders, recursively: `<Place data directory>/vps-maps/<revisionId>/` and the build's download,
 *     `vps-maps/.<revisionId>.partial/`. One already gone counts as removed.
 *  5. In the registry's one-writer step: the record goes, and the version is raised again.
 *
 * A failure at 3 or 4 is a 500 that keeps the revoked record. A reply names no path, and a log line only an error's kind.
 *
 * ## The other two ways a map goes
 *
 *  - `deleteVpsMapsOfSession` runs in the hook every removal of a session runs first (`removeSessionDataElsewhere`,
 *    server/main.ts: DELETE /scans/:filename, DELETE /scans?confirm=delete-all, DELETE /sessions/:id and the retention purge). It
 *    deletes every revision whose `sources` name the session, naming no version, and throws while a job runs on one, so the
 *    session is kept, and a removal of it asked again finishes.
 *  - `releaseVpsMapsOfPlace` runs in the registry step of DELETE /projects/:id and of the merge, before the Place's data folder,
 *    which holds the map files, goes (`removePlaceMedia`): it refuses while a job runs on one of the Place's maps, takes their
 *    queued jobs out and removes each map from the worker. The records go with the Place.
 *
 * ## Locks
 *
 * The session's write queue, then the registry, then the world lock, and never the other way round: the session hook runs
 * inside the first, `releaseVpsMapsOfPlace` inside the second, and each step above holds one at a time.
 *
 * Pure of the server: server/main.ts hands in the registry's step, the world file primitive and the worker client
 * (`VpsMapDeletionDeps`), so a test runs every step on real folders.
 */
import type { Project, WorldJob, WorldProject } from '../../src/world/types.ts'
import { isVpsRevisionId, vpsMapsOf, vpsRevisionIdForJob } from '../../src/world/vps-maps.ts'
import { projectMediaDirPath } from '../project_media_meta.ts'
import { errorKind, isNotFound } from '../fs_util.ts'
import {
  NO_SUCH_VPS_MAP,
  removeVpsMapRecord,
  revokeVpsMapForDeletion,
  VPS_MAPS_CHANGED,
  type VpsMapsCurrent,
} from './vps_map_write.ts'
import * as fs from 'node:fs/promises'

/**
 * The VPS worker's map store, as a deletion needs it. `removeMap` stops a build of the map, unloads it and removes the
 * worker's folder for it, and resolves `removed` when the worker held it, `absent` when it did not, and `unconfigured` when no
 * worker is set up. It throws when the worker could not be asked or refused, a timeout included.
 */
export interface VpsWorkerMaps {
  removeMap(mapId: string): Promise<'removed' | 'absent' | 'unconfigured'>
}

/**
 * A worker that is not configured: no map has been loaded on one, and a deletion says `worker: 'unconfigured'`. The server
 * hands `vpsMapDeletion` the real client (`createVpsWorkerClient`, `DELETE /maps/:rev` in server/vps/vps_worker.ts), which
 * answers the same with `VPS_WORKER_URL` unset; tests use this one.
 */
export const UNCONFIGURED_VPS_WORKER: VpsWorkerMaps = {
  removeMap: () => Promise.resolve('unconfigured'),
}

/** What a deletion needs from the server. */
export interface VpsMapDeletionDeps {
  /** The Places registry's one-writer step (`mutateProjects`, server/main.ts): the mutator's read and write are one step. */
  mutateProjects<T>(
    mutator: (projects: Project[]) => { result: T; save: boolean } | Promise<{ result: T; save: boolean }>,
  ): Promise<T>
  /** The Places the registry holds, read now. Throws when the registry cannot be read. */
  loadProjects(): Promise<Project[]>
  /**
   * Runs `mutator` on the Place's own world (`project-<projectId>`) as its file holds it, under that world's lock, and writes the
   * world back when the mutator says it changed it. A Place whose world has no file has no jobs, and the mutator is not called.
   * The lock is the one the job pump takes to start a job, so a job taken out here cannot start, and one that has started is
   * seen as running.
   */
  mutatePlaceWorld(projectId: string, mutator: (world: WorldProject) => boolean): Promise<void>
  /** The folder the Places' data folders are in (`PROJECT_MEDIA_DIR`). */
  mediaDir: string
  worker: VpsWorkerMaps
  /** The clock, in ms since the epoch. Default: now. */
  now?(): number
}

/** A job working on a map, as a refusal names it: its id and what it is. Nothing from its payload. */
export interface RunningVpsMapJob {
  jobId: string
  type: string
}

/** A deletion that cannot go on while a job works on the map. The map stays revoked. */
export class VpsMapJobRunningError extends Error {
  override name = 'VpsMapJobRunningError'
  readonly jobs: RunningVpsMapJob[]

  constructor(jobs: RunningVpsMapJob[]) {
    super('A job is working on a visual map made from these frames, so it was kept')
    this.jobs = jobs
  }
}

/** A map that could not be removed from the worker or from its folders. Its record is kept, revoked. */
export class VpsMapDeletionError extends Error {
  override name = 'VpsMapDeletionError'

  constructor() {
    super('A visual map made from these frames could not be removed, so it was kept, revoked')
  }
}

/** The folder of a Place's data directory that holds its maps. */
export const VPS_MAPS_DIR = 'vps-maps'

/**
 * Where a revision's files live: `<Place data directory>/vps-maps/<revisionId>/`, the Place's own folder, which
 * `removePlaceMedia` (server/place_deletion.ts) removes with the Place. null for a Place id or a revision id that is not one.
 */
export function vpsMapDirPath(mediaDir: string, projectId: string, revisionId: string): string | null {
  const placeDir = projectMediaDirPath(mediaDir, projectId)
  return placeDir === null || !isVpsRevisionId(revisionId) ? null : `${placeDir}/${VPS_MAPS_DIR}/${revisionId}`
}

/** Where a build downloads a revision's files before it publishes them: `<Place data directory>/vps-maps/.<revisionId>.partial/`. */
export function vpsMapPartialDirPath(mediaDir: string, projectId: string, revisionId: string): string | null {
  const placeDir = projectMediaDirPath(mediaDir, projectId)
  return placeDir === null || !isVpsRevisionId(revisionId) ? null : `${placeDir}/${VPS_MAPS_DIR}/.${revisionId}.partial`
}

/** Whether `job` works on one of `revisionIds`: it names it in its payload, or it is the build that minted it. */
export function jobWorksOnRevision(job: Pick<WorldJob, 'jobId' | 'payload'>, revisionIds: ReadonlySet<string>): boolean {
  const named = job.payload?.['revisionId']
  if (typeof named === 'string' && revisionIds.has(named)) return true
  const minted = typeof job.jobId === 'string' ? vpsRevisionIdForJob(job.jobId) : null
  return minted !== null && revisionIds.has(minted)
}

/** What a deletion of one revision did. Counts and the worker's word: no path. */
export interface VpsMapRemoved {
  revisionId: string
  /** The queued jobs taken out of the Place's world. */
  jobsCancelled: number
  /** What the worker said: it removed the map, it did not hold it, or there is no worker. */
  worker: 'removed' | 'absent' | 'unconfigured'
  /** The folders removed: the map's and its partial download's. One that was already gone is not counted. */
  files: number
}

/** What `DELETE /projects/:id/vps-maps/:revisionId` answers. */
export type VpsMapDeletionReply =
  | { status: 200; body: { vpsMapsVersion: number; removed: VpsMapRemoved } }
  | { status: 404; body: { error: string } }
  | { status: 409; body: { error: string; current: VpsMapsCurrent } }
  | { status: 409; body: { error: string; code: 'job-running'; jobs: RunningVpsMapJob[] } }
  | { status: 500; body: { error: string } }

const JOB_RUNNING = 'A job is working on this map, so it was revoked and kept. It answers no query. Try again when the job has finished.'
const KEPT_REVOKED = 'Could not remove all of this map, so it was revoked and kept. It answers no query. Try again.'

/**
 * Under the Place's world lock: the running jobs that work on `revisionIds`, other than `ownJobId`, and, when there are none,
 * the queued ones taken out of the world.
 */
async function claimMapJobs(
  deps: VpsMapDeletionDeps,
  projectId: string,
  revisionIds: ReadonlySet<string>,
  ownJobId?: string,
): Promise<{ running: RunningVpsMapJob[]; cancelled: number }> {
  const claim: { running: RunningVpsMapJob[]; cancelled: number } = { running: [], cancelled: 0 }
  await deps.mutatePlaceWorld(projectId, (world) => {
    if (!Array.isArray(world.jobs)) return false
    const named = world.jobs.filter((job) => job.jobId !== ownJobId && jobWorksOnRevision(job, revisionIds))
    claim.running = named.filter((job) => job.status === 'processing').map(({ jobId, type }) => ({ jobId, type }))
    if (claim.running.length > 0) return false
    const waiting = new Set(named.filter((job) => job.status === 'queued').map((job) => job.jobId))
    if (waiting.size === 0) return false
    world.jobs = world.jobs.filter((job) => !waiting.has(job.jobId))
    claim.cancelled = waiting.size
    return true
  })
  return claim
}

/** Removes `path` with what it holds, a link as a link. Resolves whether it was there. */
async function removeFolder(path: string): Promise<boolean> {
  try {
    await fs.rm(path, { recursive: true })
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

/** Removes a revision's two folders. Resolves how many were there. Throws when one cannot be removed. */
async function removeMapFolders(mediaDir: string, projectId: string, revisionId: string): Promise<number> {
  let removed = 0
  for (const dir of [vpsMapDirPath(mediaDir, projectId, revisionId), vpsMapPartialDirPath(mediaDir, projectId, revisionId)]) {
    if (dir !== null && await removeFolder(dir)) removed += 1
  }
  return removed
}

/**
 * Deletes one revision of a Place, in the order the header gives. `expectedVersion` is the `vpsMapsVersion` the owner read, or
 * null for a deletion that names none (a session's). Never throws: a failure is the 500, and the record stays revoked.
 */
export async function deleteVpsMapRevision(
  deps: VpsMapDeletionDeps,
  projectId: string,
  revisionId: string,
  opts: { expectedVersion: number | null; ownJobId?: string },
): Promise<VpsMapDeletionReply> {
  const now = () => (deps.now ? deps.now() : Date.now())
  if (!isVpsRevisionId(revisionId)) return { status: 404, body: { error: NO_SUCH_VPS_MAP } }
  try {
    // 1. Revoked: no query reaches it from here on.
    const revoked = await deps.mutateProjects((projects) => revokeVpsMapForDeletion(projects, projectId, revisionId, opts.expectedVersion, now()))
    if (revoked.kind === 'absent') return { status: 404, body: { error: NO_SUCH_VPS_MAP } }
    if (revoked.kind === 'conflict') return { status: 409, body: { error: VPS_MAPS_CHANGED, current: revoked.current } }
  } catch (error) {
    console.error(`[vps-maps] could not revoke a map to delete it (${errorKind(error)})`)
    return { status: 500, body: { error: 'Could not delete this map. Nothing was changed.' } }
  }
  try {
    // 2. Its jobs: a running one keeps it, revoked; the queued ones go.
    const claim = await claimMapJobs(deps, projectId, new Set([revisionId]), opts.ownJobId)
    if (claim.running.length > 0) return { status: 409, body: { error: JOB_RUNNING, code: 'job-running', jobs: claim.running } }
    // 3. The worker's copy, and 4. its files and derived features here, the partial download included.
    const worker = await deps.worker.removeMap(revisionId)
    const files = await removeMapFolders(deps.mediaDir, projectId, revisionId)
    // 5. The record.
    const removed = await deps.mutateProjects((projects) => removeVpsMapRecord(projects, projectId, revisionId, now()))
    if (removed.kind === 'place-gone') return { status: 404, body: { error: 'Not found' } }
    return {
      status: 200,
      body: { vpsMapsVersion: removed.vpsMapsVersion, removed: { revisionId, jobsCancelled: claim.cancelled, worker, files } },
    }
  } catch (error) {
    console.error(`[vps-maps] could not delete a map revision; it is kept, revoked (${errorKind(error)})`)
    return { status: 500, body: { error: KEPT_REVOKED } }
  }
}

/**
 * Deletes every revision, of any Place, whose `sources` name `sessionId`, naming no version: a map is made from the session's
 * frames, so it goes when they go. Resolves how many were deleted. Throws `VpsMapJobRunningError` while a job works on one,
 * and `VpsMapDeletionError` when one could not be removed, after trying every one: the caller keeps the session, and asking
 * for its removal again finishes. Throws, too, when the registry cannot be read: it cannot be shown that no map was made from
 * the session.
 */
export async function deleteVpsMapsOfSession(deps: VpsMapDeletionDeps, sessionId: string): Promise<number> {
  const made: Array<{ projectId: string; revisionId: string }> = []
  for (const place of await deps.loadProjects()) {
    for (const revision of vpsMapsOf(place)) {
      const sources: unknown[] = Array.isArray(revision.sources) ? revision.sources : []
      if (sources.some((source) => (source as { sessionId?: unknown } | null)?.sessionId === sessionId)) {
        made.push({ projectId: place.projectId, revisionId: revision.revisionId })
      }
    }
  }
  let deleted = 0
  let failed = 0
  const running: RunningVpsMapJob[] = []
  for (const { projectId, revisionId } of made) {
    const reply = await deleteVpsMapRevision(deps, projectId, revisionId, { expectedVersion: null })
    if (reply.status === 200) deleted += 1
    else if (reply.status === 409 && 'jobs' in reply.body) running.push(...reply.body.jobs)
    // A 404 is a map, or a Place, gone since the registry was read: what was asked for.
    else if (reply.status !== 404) failed += 1
  }
  if (running.length > 0) throw new VpsMapJobRunningError(running)
  if (failed > 0) throw new VpsMapDeletionError()
  return deleted
}

/**
 * Releases the maps of a Place that is about to go (DELETE /projects/:id, or a merge that takes it out), inside the registry step
 * that removes it and before its data folder, which holds the map files, is removed. Throws `VpsMapJobRunningError`, having
 * changed nothing, while a job works on one of its maps; otherwise takes their queued jobs out of the Place's world and removes
 * each map from the worker, and throws when the worker fails, so the caller keeps the Place and the same request finishes the
 * job. The records go with the Place. A Place with no maps is not looked at further.
 */
export async function releaseVpsMapsOfPlace(deps: VpsMapDeletionDeps, place: Project): Promise<{ maps: number; jobsCancelled: number }> {
  const revisionIds = vpsMapsOf(place).map((revision) => revision.revisionId).filter(isVpsRevisionId)
  if (revisionIds.length === 0) return { maps: 0, jobsCancelled: 0 }
  const claim = await claimMapJobs(deps, place.projectId, new Set(revisionIds))
  if (claim.running.length > 0) throw new VpsMapJobRunningError(claim.running)
  for (const revisionId of revisionIds) await deps.worker.removeMap(revisionId)
  return { maps: revisionIds.length, jobsCancelled: claim.cancelled }
}
