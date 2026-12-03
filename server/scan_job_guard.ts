/**
 * Keeping a scan's deletion and the jobs that work on it from writing at the same time.
 *
 * Every upload gets an optimize job, and the splat, LingBot-Map, COLMAP and SenseNova jobs run for minutes to hours.
 * Each reads the scan and writes its outputs beside it when it finishes. A scan deleted while one of them runs
 * answered 200, and the job then wrote its files after the delete: `.opt.glb`, `.lod1.glb`, a manifest, a splat, a
 * dataset inside a session folder that had just been removed. Measured on the real server: 7 of 12 deletes during an
 * upload's own optimize job left the optimizer's files behind, and the server went on serving them.
 *
 * The rule is the simplest one that holds: a scan is deleted only while no job is running on it, and a deletion that was
 * asked for is never refused for that reason (C-01: a phone that withdraws its consent must not be told to try again later).
 *
 *   - A job still waiting for its turn is cancelled by the deletion. It is taken out of its world under that world's
 *     lock, and the pump starts a job only after finding it there in the same lock, so a cancelled job cannot start.
 *   - A job that is running is asked to stop (the pump aborts its signal with `StoppedForDeletion`), and the deletion waits
 *     for it a short while. One that has not ended by then (a runner that cannot stop, or one still writing) is left to end
 *     on its own: the deletion is kept as a `scan-delete` WorldJob that the pump runs as soon as the job has ended, before
 *     anything else, and the delete answers 202 (server/scan_deletion.ts).
 *   - A job that is queued or created after the check, in the few milliseconds before the files go, meets the second
 *     half: the deletion marks the scan as being deleted (below) before it looks, and the pump's dispatch looks at the
 *     mark after it has found its job and before it starts it. Each side writes its flag and then reads the other's,
 *     so at least one sees the other, whichever goes first. A deletion kept for later holds its mark until it has run
 *     (`holdDeletion`), so nothing new starts on the scan in between; and while the mark is up nothing of the scan is
 *     listed or served (main.ts asks `scanIsBeingDeleted`).
 *
 * A capture session's camera frames are deleted the same way (`DELETE /sessions/:id`, server/session_deletion.ts): the jobs
 * that read them are the jobs of a type that reads frames on a scan whose row names the session, and a session has a mark
 * of its own.
 *
 * Pure of the world's storage and of the server, so main.ts calls it and a test can too (main.ts serves at import).
 */
import type { WorldJob, WorldJobType, WorldProject } from '../src/world/types.ts'
import { budgetFromEnv } from './run_with_deadline.ts'
import { legacyScanId, scanIdFor } from './scan_id.ts'
import { jobReadsSession } from './world/job_request.ts'

/** A job running on a scan, as a reply names it: its id and what it is. Nothing from its payload. */
export interface RunningScanJob {
  jobId: string
  type: string
}

/**
 * The jobs that finish a deletion. They name a scan by its file or a session by its id, like the jobs that work on them,
 * and are none of those jobs: a deletion does not wait for them, cancel them or refuse to start them.
 */
export const DELETION_JOB_TYPES: ReadonlySet<string> = new Set<WorldJobType>(['scan-delete', 'session-delete'])

/** Whether `job` is one that finishes a deletion. */
export function isDeletionJob(job: { type?: string }): boolean {
  return job.type !== undefined && DELETION_JOB_TYPES.has(job.type)
}

/**
 * How long a delete waits for the jobs working on what it deletes to end, once it has asked them to stop, before it
 * answers 202 and leaves the deletion to a job that runs as soon as they have (server/scan_deletion.ts,
 * server/session_deletion.ts). Adopted, not measured (ADR 0005 rule 5): a job that takes the pump's signal stops at its
 * next check, which for the optimizer of a room scan, the job every upload starts, is the end of its pass, a few seconds on
 * this server; and the request stays well inside the time a phone gives a withdrawal (15 s in the web app,
 * src/capture/keyframe-consent.ts; 30 s in the Scan app), with the removal itself still to do.
 */
export const STOP_WAIT_MS = 5_000

/** `STOP_WAIT_MS`, or `DELETE_STOP_WAIT_MS` from the environment (.env.example), read each time a deletion asks. */
export function stopWaitMs(): number {
  return budgetFromEnv('DELETE_STOP_WAIT_MS', STOP_WAIT_MS)
}

/**
 * Why the pump stopped a job: what it was working on is being deleted. The abort reason a deletion passes to the pump's
 * `stop`, and the note a runner that stops at its next check records (main.ts `stopIfOverdue`).
 */
export class StoppedForDeletion extends Error {
  constructor(what: 'scan' | 'session') {
    super(what === 'scan'
      ? 'Stopped because the scan it was working on is being deleted.'
      : 'Stopped because the camera frames it was working on are being deleted.')
    this.name = 'StoppedForDeletion'
  }
}

/** What a world holds that bears on deleting one scan. */
export interface ScanJobsInWorld {
  /** Running on the scan now, or an export of a world that holds it: the deletion must wait for them. */
  running: RunningScanJob[]
  /** Waiting for their turn on the scan: the deletion cancels them. */
  waiting: string[]
  /** The finished SenseNova jobs for the scan: each wrote a folder of camera-derived files named by its job id. */
  senseNovaJobIds: string[]
}

/**
 * The ids a scan goes by in `world`: the one derived from its filename, the one its row carries, and the one it carried
 * before scan ids were made per upload (a job written then can still name that one).
 */
export function scanIdsInWorld(world: Pick<WorldProject, 'scans'>, filename: string): Set<string> {
  const ids = new Set<string>([scanIdFor(filename)])
  const row = world.scans.find((scan) => scan.filename === filename)
  if (row) {
    ids.add(row.scanId)
    ids.add(legacyScanId(row))
  }
  return ids
}

/**
 * The filename a job names its scan by in its payload, or null. The optimizer's job (`optimize-scan`, queued for every
 * upload and parked in the default world) carries no `scanId`: only `payload.filename`.
 */
function payloadFilename(job: Pick<WorldJob, 'payload'>): string | null {
  const value = job.payload?.['filename']
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Sorts the jobs of `world` that bear on deleting the scan `filename`. A job names the scan by its `scanId` or, for the
 * optimizer's, by `payload.filename`. A world that does not hold the scan can still hold jobs that name it (a row pruned
 * while its job was kept), so the jobs are matched by name, not by the row.
 */
export function scanJobsInWorld(world: Pick<WorldProject, 'scans' | 'jobs'>, filename: string): ScanJobsInWorld {
  const ids = scanIdsInWorld(world, filename)
  const holdsScan = world.scans.some((scan) => scan.filename === filename)
  const found: ScanJobsInWorld = { running: [], waiting: [], senseNovaJobIds: [] }
  for (const job of world.jobs) {
    if (isDeletionJob(job)) continue
    const names = (job.scanId !== undefined && ids.has(job.scanId)) || payloadFilename(job) === filename
    // An export reads every scan's file into one world file. One running now may have read this scan, and writes
    // that file when it finishes, so the deletion waits for it as it would for a job on the scan itself.
    const exportsThisWorld = job.type === 'export-world' && holdsScan
    if (job.status === 'processing' && (names || exportsThisWorld)) found.running.push({ jobId: job.jobId, type: job.type })
    else if (job.status === 'queued' && names) found.waiting.push(job.jobId)
    else if (names && job.type === 'sensenova-vision') found.senseNovaJobIds.push(job.jobId)
  }
  return found
}

/** The jobs running on any scan, for the call that clears every scan. A deletion's own job is not one. */
export function runningScanJobs(jobs: readonly Pick<WorldJob, 'jobId' | 'type' | 'status' | 'scanId' | 'payload'>[]): RunningScanJob[] {
  return jobs
    .filter((job) => job.status === 'processing' && !isDeletionJob(job) && (job.scanId !== undefined || payloadFilename(job) !== null))
    .map((job) => ({ jobId: job.jobId, type: job.type }))
}

/**
 * Whether `job` reads the camera frames of a session in `sessionIds`: a job of a type that reads frames
 * (server/world/job_request.ts `readsSession`) on a scan whose row in `world` names the session (the runners find a scan's
 * frames through `scan.sessionId`), or one whose payload names it. A job that reads only the scan's own files (a
 * splat-finish, a memory-push), a whole-world job, whose `scanId` is only the editor's selection (FN-148), and a
 * deletion's own job do not: a session's deletion neither stops them nor keeps them from starting.
 */
function readsSession(world: Pick<WorldProject, 'scans'>, job: Pick<WorldJob, 'type' | 'scanId' | 'payload'>, isOne: (id: string) => boolean): boolean {
  if (isDeletionJob(job) || !jobReadsSession(job.type)) return false
  const named = job.payload?.['sessionId']
  if (typeof named === 'string' && isOne(named)) return true
  if (job.scanId === undefined) return false
  return world.scans.some((scan) =>
    typeof scan.sessionId === 'string' && isOne(scan.sessionId) &&
    (scan.scanId === job.scanId || legacyScanId(scan) === job.scanId))
}

/** What a world holds that bears on deleting one session's frames: the jobs that read them, running and waiting. */
export function sessionJobsInWorld(world: Pick<WorldProject, 'scans' | 'jobs'>, sessionId: string): Omit<ScanJobsInWorld, 'senseNovaJobIds'> {
  const found: Omit<ScanJobsInWorld, 'senseNovaJobIds'> = { running: [], waiting: [] }
  for (const job of world.jobs) {
    if (job.status !== 'processing' && job.status !== 'queued') continue
    if (!readsSession(world, job, (id) => id === sessionId)) continue
    if (job.status === 'processing') found.running.push({ jobId: job.jobId, type: job.type })
    else found.waiting.push(job.jobId)
  }
  return found
}

// ── The mark the pump looks at ──────────────────────────────────────────────

const beingDeleted = new Map<string, number>()
const sessionsBeingDeleted = new Map<string, number>()
let everyScanBeingDeleted = 0

function countDown(marks: Map<string, number>, ids: readonly string[]): void {
  for (const id of ids) {
    const left = (marks.get(id) ?? 0) - 1
    if (left > 0) marks.set(id, left)
    else marks.delete(id)
  }
}

/** Raises a counted mark on `ids` in `marks`, and returns what lifts it, once. */
function mark(marks: Map<string, number>, ids: Iterable<string>): () => void {
  const marked = [...ids]
  for (const id of marked) marks.set(id, (marks.get(id) ?? 0) + 1)
  let lifted = false
  return () => {
    if (lifted) return
    lifted = true
    countDown(marks, marked)
  }
}

/**
 * Marks scans as being deleted, by the ids and filenames a job can name one by. Returns what lifts the mark: call it when
 * the deletion is over, whatever it came to. Counted, so two deletions of one scan at once do not lift each other's mark.
 */
export function markScansBeingDeleted(ids: Iterable<string>): () => void {
  return mark(beingDeleted, ids)
}

/** Marks capture sessions as having their frames deleted, by id. As `markScansBeingDeleted`. */
export function markSessionsBeingDeleted(ids: Iterable<string>): () => void {
  return mark(sessionsBeingDeleted, ids)
}

/**
 * Whether the scan `filename` is being deleted by a deletion of that scan, running or kept for later: nothing of it is
 * listed or served meanwhile (main.ts). Clearing every scan does not count: it answers at once, and holds nothing.
 */
export function scanIsBeingDeleted(filename: string): boolean {
  return beingDeleted.has(filename)
}

/** The scan files being deleted now, for a reader that must not serve what is made from one of them. */
export function scanFilesBeingDeleted(): string[] {
  return [...beingDeleted.keys()].filter((id) => id.endsWith('.glb'))
}

/** Whether the capture session `sessionId` is having its frames deleted, now or by a deletion kept for later. */
export function sessionIsBeingDeleted(sessionId: string): boolean {
  return sessionsBeingDeleted.has(sessionId)
}

/**
 * What of a scan is being deleted, for the readers that read the files themselves rather than through the `/scans` and
 * `/sessions` routes main.ts guards: the agent's reads (server/agent_mcp/place_source.ts) and the assist reads
 * (server/assist/assist_routes.ts). `scan` when the scan is: nothing of it is read or named. `frames` when only the
 * camera frames of the session it names are: it is read without that session, as it will be once they are gone. Null
 * when neither.
 */
export function whatOfScanIsBeingDeleted(scan: { filename: string; sessionId?: string | null }): 'scan' | 'frames' | null {
  if (scanIsBeingDeleted(scan.filename)) return 'scan'
  return scan.sessionId && sessionIsBeingDeleted(scan.sessionId) ? 'frames' : null
}

// ── A deletion kept for later ───────────────────────────────────────────────

const held = new Map<string, () => void>()

/**
 * Keeps a deletion's marks up past the request that raised them, until `releaseDeletion(key)`: the deletion is finished
 * by a job (`scan-delete`, `session-delete`) that runs once the jobs working on what it deletes have ended, and until it
 * has, nothing new may start on it and nothing of it is served. `lift` lifts the marks. A key that is held already keeps
 * its first marks, and this `lift` is called at once.
 */
export function holdDeletion(key: string, lift: () => void): void {
  if (held.has(key)) {
    lift()
    return
  }
  held.set(key, lift)
}

/** Lifts the marks a deletion kept for later holds, once it has run, whatever it came to. */
export function releaseDeletion(key: string): void {
  const lift = held.get(key)
  held.delete(key)
  lift?.()
}

/** The key a scan's deletion is held by. */
export function scanDeletionKey(filename: string): string {
  return `scan:${filename}`
}

/** The key a session's deletion is held by. */
export function sessionDeletionKey(sessionId: string): string {
  return `session:${sessionId}`
}

/** Marks every scan as being deleted, for the call that clears them all. */
export function markEveryScanBeingDeleted(): () => void {
  everyScanBeingDeleted += 1
  let lifted = false
  return () => {
    if (lifted) return
    lifted = true
    everyScanBeingDeleted -= 1
  }
}

/** Whether `job` must not start now, because the scan it names is being deleted. A deletion's own job always may. */
export function jobIsForScanBeingDeleted(job: Pick<WorldJob, 'scanId' | 'payload'> & { type?: string }): boolean {
  if (isDeletionJob(job)) return false
  const filename = payloadFilename(job)
  if (everyScanBeingDeleted > 0) return job.scanId !== undefined || filename !== null
  return (job.scanId !== undefined && beingDeleted.has(job.scanId)) || (filename !== null && beingDeleted.has(filename))
}

/** Whether `job`, found in `world`, must not start now, because the camera frames it would read are being deleted. */
export function jobIsForSessionBeingDeleted(world: Pick<WorldProject, 'scans'>, job: Pick<WorldJob, 'type' | 'scanId' | 'payload'>): boolean {
  if (sessionsBeingDeleted.size === 0) return false
  return readsSession(world, job, (id) => sessionsBeingDeleted.has(id))
}

/** What the pump records on a job it did not start because its scan is being deleted. */
export const SCAN_BEING_DELETED_NOTE = 'The scan is being deleted, so this job did not start.'

/** What the pump records on a job it did not start because the camera frames it would read are being deleted. */
export const SESSION_BEING_DELETED_NOTE = 'The camera frames it would read are being deleted, so this job did not start.'
