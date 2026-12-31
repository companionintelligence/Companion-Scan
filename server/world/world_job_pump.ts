/**
 * WorldJob scheduling primitives: serial by default, dedupe, bounded
 * history, and boot-time recovery decisions.
 *
 * Implements docs/adr/0003-merged-job-system.md's "Single-flight execution",
 * "Dedupe", "Bounded history", and "Crash recovery" sections, with one change
 * to the order: a deletion that had to wait for the jobs working on what it
 * deletes runs as soon as they have ended, before any job waiting
 * (`enqueueFirst`, `stop`; C-01, server/scan_deletion.ts). Mirrors
 * jobs.ts's `_jobs`/`_pump()`/`_working` pattern (jobs.ts:47, 115-143) — the
 * reference implementation docs/factory/01-merge-jobs/0002's Pinned
 * conventions point at — but WorldJobs live inside potentially many
 * per-world JSON files (persisted via main.ts's `updateWorld()`, which
 * serializes each world's read-modify-write cycle through `world_lock.ts`)
 * instead of one `jobs.json`, so this module owns only the in-process
 * scheduling primitive and the pure predicates; main.ts owns persistence,
 * dispatch to
 * the per-type `_run*Job` functions, and the boot-time `WORLDS_DIR` scan
 * (reusing `GET /worlds`'s directory-scan shape, per ADR 0001).
 *
 * Pulled out of main.ts (rather than living as bare module-level state
 * there) purely so it's importable — and unit-testable — without pulling in
 * main.ts's unconditional top-level side effects (hostname resolution, VLM
 * engine load, `serve(...)`), which no existing test in this repo does.
 */
import { isServerSessionId } from '../../src/shared/session-id.ts'
import type { ScanManifest, WorldJob, WorldJobType } from '../../src/world/types.ts'
import { budgetFromEnv, describeBudget, within } from '../run_with_deadline.ts'
import { safeSlug } from '../scan_id.ts'
import { isDeletionJob } from '../scan_job_guard.ts'

// ── Single-flight pump (ADR 0003 "Single-flight execution") ──────────────────

/**
 * Runs one job to a terminal state. `signal` aborts when the pump's deadline
 * passes, or earlier when `stop` asks: a deletion of the scan or the camera
 * frames the job works on (server/scan_deletion.ts), whose reason the runner's
 * note says. main.ts's dispatch forwards it to every runner except the three in
 * RUNNERS_WITHOUT_SIGNAL (tests/unit/server/wp-runners-signal-callsites.test.ts,
 * tests/unit/server/server_core_jobs.test.ts). A runner whose driver spawns a
 * child or calls a service has that child killed or those requests cut short
 * (tests/unit/server/wp-runners-signal.test.ts,
 * tests/unit/server/wp-runners-signal-pump.test.ts). optimize-scan runs on a
 * worker thread, which is ended (server/glb_worker.ts). One that computes in
 * this process (export-world, thing-correspondence, keyframe-purge, the
 * placeholder types) stops at its next check: stopIfOverdue in main.ts, or the
 * purge's own check between sessions. The three in RUNNERS_WITHOUT_SIGNAL
 * wait on drivers that take no signal, so an overrunning dispatch of one of
 * those is only waited for, up to the grace period.
 */
export type PumpDispatch = (slug: string, jobId: string, signal?: AbortSignal) => Promise<void>

export interface ParallelWorldJob {
  type: WorldJobType
  scanId: string
  filename: string
  sessionId: string
}

export interface WorldJobPumpOptions {
  /** Independent workers only. Requires parallelJob and an integer from 2 through 4, otherwise serial. */
  maxConcurrent?: number
  /** Read the queued job's assets. The dispatcher must recheck them with matchesClaim before using them. */
  parallelJob?: (slug: string, jobId: string) => ParallelWorldJob | null | Promise<ParallelWorldJob | null>
  /** Wall-clock ceiling for one dispatch. Default: WORLD_JOB_DEADLINE_MS, then 12 h. */
  deadlineMs?: number
  /** How long a timed-out dispatch gets to settle before the queue moves on. Default 60 s. */
  graceMs?: number
  /**
   * Told when a dispatch is still running one grace period after its deadline,
   * so the caller can mark the job failed. Not told when the dispatch settles
   * inside the grace period: its own outcome stands, and a second write from
   * here would race it. Awaited before the queue moves on, and bounded by the
   * grace period too, so a callback that never settles cannot stall the queue.
   * A rejection is logged, never thrown into the pump.
   */
  onDeadline?: (slug: string, jobId: string) => void | Promise<void>
  /**
   * Told once each dispatch has ended, however it ended, after the pump has let go of the job: `holds(jobId)` is false
   * by now, unless the dispatch queued the job again (a deletion that had to wait for another job). A runner that could
   * not record how its job ended, because its last write to the world file threw, leaves the job `processing` in that
   * file with nothing running it, and this is where the caller finds out and says so. Awaited before the queue moves on
   * and bounded by the grace period, as `onDeadline` is, so a callback that never settles cannot stall the queue. A
   * rejection is logged, never thrown into the pump.
   */
  afterDispatch?: (slug: string, jobId: string) => void | Promise<void>
}

/**
 * Longer than any one stage's own budget (see run_with_deadline.ts). The pump
 * deadline is the backstop for a job that stalls outside a child process, not
 * the first line of defence against a hung stage.
 */
const DEFAULT_JOB_DEADLINE_MS = 12 * 60 * 60 * 1000
const DEFAULT_GRACE_MS = 60_000

type Pending = { slug: string; jobId: string; first?: boolean }
type Reservation = { slug: string; assets: ParallelWorldJob | null }

/** Reject ambiguous names. On case-insensitive filesystems distinct strings can still share files. */
function independent(a: Reservation, b: Reservation): boolean {
  if (!a.assets || !b.assets) return false
  return safeSlug(a.slug) !== safeSlug(b.slug) &&
    a.assets.scanId.toLowerCase() !== b.assets.scanId.toLowerCase() &&
    a.assets.filename.toLowerCase() !== b.assets.filename.toLowerCase() &&
    a.assets.sessionId !== b.assets.sessionId
}

/** Global FIFO with one slot unless explicitly configured for independent workers (ADR 0003). */
export class WorldJobPump {
  private _pending: Pending[] = []
  private _working = false
  private readonly maxConcurrent: number
  /** In pool mode a slot spans the dispatch and bounded hooks, including a runner still winding down after abort. */
  private readonly _reserved = new Map<string, Reservation>()
  /**
   * The dispatches running now, by job id: the one the queue is waiting for, and any that ran on past their grace
   * period (see _runWithDeadline). Each has the controller of its signal and a promise that settles with it.
   */
  private readonly _running = new Map<string, { controller: AbortController; settled: Promise<void> }>()
  /** Jobs to run first once the dispatches they wait for have ended (enqueueFirst). */
  private _deferred: Array<{ slug: string; jobId: string; after: Set<string> }> = []
  private readonly dispatch: PumpDispatch
  private readonly options: WorldJobPumpOptions

  constructor(dispatch: PumpDispatch, options: WorldJobPumpOptions = {}) {
    this.dispatch = dispatch
    this.options = options
    const limit = options.maxConcurrent ?? 1
    this.maxConcurrent = options.parallelJob && Number.isInteger(limit) && limit >= 2 && limit <= 4 ? limit : 1
  }

  /** Compare the locked claim against the admission snapshot. An exclusive dispatch has no asset restrictions. */
  matchesClaim(
    slug: string,
    jobId: string,
    type: WorldJobType,
    scan: Pick<ScanManifest, 'scanId' | 'filename' | 'sessionId'> | null,
  ): boolean {
    const slot = this._reserved.get(jobId)
    if (!slot?.assets) return true
    return !!scan && slot.slug === slug && slot.assets.type === type &&
      slot.assets.scanId === scan.scanId && slot.assets.filename === scan.filename && slot.assets.sessionId === scan.sessionId
  }

  /** Push a job onto the queue and kick the pump if it isn't already running. */
  enqueue(slug: string, jobId: string): void {
    this._pending.push({ slug, jobId })
    void this._pump()
  }

  /**
   * Puts a job at the front of the queue, to run before every job that is waiting, once none of the dispatches in
   * `after` is running. A deletion that had to wait for the jobs working on what it deletes is queued this way
   * (server/scan_deletion.ts), so it runs as soon as the last of them has ended and before anything else can start. A job
   * id in `after` that is not being dispatched now counts as ended.
   */
  enqueueFirst(slug: string, jobId: string, after: readonly string[] = []): void {
    const waitingFor = new Set(after.filter((id) => this._running.has(id)))
    if (waitingFor.size > 0) {
      this._deferred.push({ slug, jobId, after: waitingFor })
      return
    }
    this._pending.unshift({ slug, jobId, first: true })
    void this._pump()
  }

  /** Whether nothing runs and nothing waits. What can wait for that is queued then (server/auto_build.ts). */
  get idle(): boolean {
    return this._pending.length === 0 && this._deferred.length === 0 && this._running.size === 0
  }

  /** Whether the dispatch of `jobId` is running now. */
  isRunning(jobId: string): boolean {
    return this._running.has(jobId)
  }

  /**
   * Whether the pump still has `jobId`: its dispatch is running, it waits in the queue, or it is kept until a dispatch it
   * waits for has ended (`enqueueFirst`). A job the world file calls queued or processing that the pump does not hold
   * will never run: nothing is running it and nothing will start it (`isLostWorldJob`).
   */
  holds(jobId: string): boolean {
    return this._running.has(jobId) ||
      this._pending.some((entry) => entry.jobId === jobId) ||
      this._deferred.some((entry) => entry.jobId === jobId)
  }

  /**
   * Asks the running dispatch of `jobId` to stop: its signal aborts with `reason`, which a runner that takes the signal
   * stops on as it does at the deadline (see PumpDispatch above). Resolves when that dispatch has ended, however it
   * ended, and at once when it is not running. The queue waits for it as it waits for any dispatch: a runner that cannot
   * stop is not killed, and the next job starts when it ends.
   */
  stop(jobId: string, reason: unknown): Promise<void> {
    const running = this._running.get(jobId)
    if (!running) return Promise.resolve()
    running.controller.abort(reason)
    return running.settled
  }

  get pendingCount(): number {
    return this._pending.length
  }

  get isWorking(): boolean {
    return this._working || this._reserved.size > 0
  }

  /** A dispatch has ended: the jobs that were waiting only for it go to the front of the queue, in the order they came. */
  private _ended(jobId: string, entry: { controller: AbortController; settled: Promise<void> }): void {
    if (this._running.get(jobId) === entry) this._running.delete(jobId)
    const ready: Pending[] = []
    this._deferred = this._deferred.filter((deferred) => {
      deferred.after.delete(jobId)
      if (deferred.after.size > 0) return true
      ready.push({ slug: deferred.slug, jobId: deferred.jobId, first: true })
      return false
    })
    if (ready.length === 0) return
    this._pending.unshift(...ready)
    void this._pump()
  }

  /** A failed or slow lookup, a non-session task or a priority deletion is an exclusive barrier. */
  private async _lookup({ slug, jobId, first }: Pending): Promise<ParallelWorldJob | null> {
    const lookup = this.options.parallelJob
    if (!lookup || first || !slug) return null
    try {
      const read = Promise.resolve().then(() => lookup(slug, jobId))
      const job = await within(read, Math.min(this.options.deadlineMs ?? 5_000, 5_000), null)
      if (!job || (job.type !== 'colmap-poses' && job.type !== 'splat-train') ||
        !isServerSessionId(job.sessionId) || !job.scanId?.trim() ||
        !/^[a-z0-9_-][a-z0-9_. -]*\.glb$/i.test(job.filename)) return null
      return { ...job }
    } catch {
      return null
    }
  }

  private async _pump(): Promise<void> {
    if (this._working) return
    this._working = true
    try {
      while (this._pending.length && this._reserved.size < this.maxConcurrent) {
        if (this.maxConcurrent > 1) {
          const next = this._pending[0]!
          if (this._reserved.has(next.jobId) || [...this._reserved.values()].some((slot) => !slot.assets)) break
          const assets = await this._lookup(next)
          // A newly ready deletion may have moved ahead of this job while we read its world.
          if (this._pending[0] !== next) continue
          const slot = { slug: next.slug, assets }
          if ([...this._reserved.values()].some((other) => !independent(slot, other))) break
          this._pending.shift()
          this._reserved.set(next.jobId, slot)
          void this._runWithDeadline(next.slug, next.jobId)
            .catch((err) => console.error(`[world-jobs] pump dispatch failed for ${next.jobId}:`, err))
            .finally(() => {
              this._reserved.delete(next.jobId)
              void this._pump()
            })
          continue
        }
        const next = this._pending.shift()
        if (!next) break
        try {
          // Awaited before the loop dequeues the next entry, so at most one
          // WorldJob is `processing` at a time. The exception is a dispatch still
          // running after its grace period (see _runWithDeadline): the loop starts
          // the next job while that one winds down. The pump never kills a child
          // itself. It aborts the signal, and a runner with a child that it was
          // forwarded to kills the child on it (see PumpDispatch above); a child also
          // dies at its runner's own stage deadline (run_with_deadline.ts).
          await this._runWithDeadline(next.slug, next.jobId)
        } catch (err) {
          console.error(`[world-jobs] pump dispatch failed for ${next.jobId}:`, err)
        }
      }
    } finally {
      this._working = false
    }
  }

  /** Tells `afterDispatch` that the dispatch of `jobId` has ended. Bounded by the grace period; a failure is logged. */
  private async _afterDispatch(slug: string, jobId: string): Promise<void> {
    const hook = this.options.afterDispatch
    if (!hook) return
    const told = Promise.resolve()
      .then(() => hook(slug, jobId))
      .catch((err: unknown) => console.error(`[world-jobs] afterDispatch failed for ${jobId}:`, err))
    await within(told, this.options.graceMs ?? DEFAULT_GRACE_MS, undefined)
  }

  /**
   * One dispatch under the pump's deadline (F29, F36).
   *
   * Past the deadline the dispatch's signal aborts. A runner that main.ts forwards
   * it to kills its child, cuts its requests short or stops at its next check, and
   * records its own failure; one of RUNNERS_WITHOUT_SIGNAL runs on (see PumpDispatch
   * above). The queue waits up to the grace period for the dispatch to settle, and
   * then moves on whether or not it has.
   *
   * `onDeadline` is told only when the dispatch is still running after the grace
   * period. That is a deliberate choice. Told at the deadline, the caller would
   * mark the job failed while a cooperating runner was still winding down, and
   * the two writes would race. A dispatch that settles inside the grace period
   * keeps its own outcome. A dispatch still running after the grace period is
   * left alone and the queue moves on, so one stuck job does not hold every job
   * behind it. That case is logged, because the single-flight guarantee no longer
   * holds for it. In pool mode that job retains its reservation until it ends,
   * so a late write can never race a new dispatch using the same assets.
   */
  private async _runWithDeadline(slug: string, jobId: string): Promise<void> {
    const deadlineMs = this.options.deadlineMs ?? budgetFromEnv('WORLD_JOB_DEADLINE_MS', DEFAULT_JOB_DEADLINE_MS)
    const graceMs = this.options.graceMs ?? DEFAULT_GRACE_MS
    const controller = new AbortController()
    // Known as running before the dispatch is called, so a job that a deletion sees `processing` is one it can stop.
    const { promise: settled, resolve: settle } = Promise.withResolvers<void>()
    const entry = { controller, settled }
    this._running.set(jobId, entry)
    let run: Promise<void>
    try {
      run = this.dispatch(slug, jobId, controller.signal)
    } catch (err) {
      run = Promise.reject(err)
    }
    // Whatever the dispatch comes to, the jobs waiting for it are released before the loop takes the next one.
    const ended = run.then(() => undefined, () => undefined).then(async () => {
      this._ended(jobId, entry)
      settle()
      await this._afterDispatch(slug, jobId)
    })
    let finished: boolean
    try {
      finished = await within(run.then(() => true), deadlineMs, false)
    } catch (err) {
      await ended
      throw err
    }
    if (finished) {
      await ended
      return
    }

    console.error(`[world-jobs] ${jobId} ran past its ${describeBudget(deadlineMs)} deadline; aborting it`)
    controller.abort(new Error(`WorldJob ${jobId} exceeded its ${describeBudget(deadlineMs)} deadline`))
    const settledInGrace = await within(
      run.then(() => true, (err) => {
        console.error(`[world-jobs] pump dispatch failed for ${jobId} after its deadline:`, err)
        return true
      }),
      graceMs,
      false,
    )
    if (settledInGrace) {
      await ended
      return
    }

    console.error(
      `[world-jobs] ${jobId} is still running ${describeBudget(graceMs)} after its deadline; ` +
        (this.maxConcurrent > 1 ? 'keeping its pool slot until it ends' : 'telling the caller and starting the next job anyway'),
    )
    // Awaited, and bounded by the grace period, so a callback that never settles
    // cannot hold the queue. A sync throw becomes a rejection here. Every rejection
    // is logged in the chain, including one that arrives after the bound has passed.
    const told = Promise.resolve()
      .then(() => this.options.onDeadline?.(slug, jobId))
      .catch((err: unknown) => console.error(`[world-jobs] onDeadline failed for ${jobId}:`, err))
    await within(told, graceMs, undefined)
    if (this.maxConcurrent > 1) await ended
  }
}

// ── Dedupe (ADR 0003 "Dedupe") ────────────────────────────────────────────────

/** Same target concept as jobs.ts's `Job.target`: `scanId` if set, else `payload.filename`. */
export function worldJobTarget(job: Pick<WorldJob, 'scanId' | 'payload'>): string | undefined {
  if (job.scanId) return job.scanId
  const filename = job.payload?.['filename']
  return typeof filename === 'string' ? filename : undefined
}

/**
 * Find an existing queued/processing job with the same type and target —
 * the exact predicate shape jobs.ts's `enqueue()` uses (jobs.ts:88-93),
 * applied per-world (call with `world.jobs`) instead of globally.
 *
 * `target === undefined` never dedupes: in jobs.ts, `Job.target` was a
 * mandatory string, so "same target" was always a meaningful comparison. A
 * `WorldJob` with neither `scanId` nor `payload.filename` has no target at
 * all — treating two such jobs as "the same target" would collapse two
 * unrelated jobs of the same placeholder type into one. Without a real
 * target to compare, the safe behavior is "don't dedupe", not "dedupe
 * everything untargeted together".
 */
export function findDuplicateWorldJob(
  jobs: WorldJob[],
  type: WorldJobType,
  target: string | undefined,
  /**
   * How a job's target is read, for comparing with `target`. Defaults to `worldJobTarget`; `dedupeKeyFor` also makes the
   * whole-world types one per world (FN-148). main.ts's createWorldJob uses `reuseWorldJob` instead, which compares by
   * `dedupeKeyFor` and can also ask a waiting export for its scans' layers (both server/world/job_request.ts).
   */
  targetOf: (job: WorldJob) => string | undefined = worldJobTarget,
  /**
   * Whether nothing will run `job` (`isLostWorldJob`). Such a job is not the one to hand a request back to: the request
   * would be answered with a job that never finishes, and start nothing. main.ts passes it to `reuseWorldJob`; the
   * default keeps every queued or processing job a candidate.
   */
  isLost: (job: WorldJob) => boolean = () => false,
): WorldJob | undefined {
  if (target === undefined) return undefined
  return jobs.find((j) =>
    j.type === type &&
    (j.status === 'queued' || j.status === 'processing') &&
    targetOf(j) === target &&
    !isLost(j)
  )
}

// ── Jobs nothing will run ─────────────────────────────────────────────────────

/**
 * How long a queued job may go unheld by the pump before it counts as lost. A job is created and handed to the pump a
 * moment later (a world write sits between the two), so a job queued a few seconds ago that the pump does not hold yet
 * is on its way, not lost.
 */
export const QUEUED_JOB_GRACE_MS = 60_000

/**
 * Whether `job` is queued or processing in the world file while nothing will run it: the pump neither runs it, nor has it
 * waiting, nor keeps it for a dispatch to end (`holds`). A runner whose last write to the world file threw leaves its job
 * `processing`; a claim that could not be written leaves it `queued` with the pump's entry used up. Either would stand in
 * the way of the next request for the same work, and of a deletion that waits for running jobs, until the server restarted.
 * A queued job that was created a moment ago is not lost yet (`QUEUED_JOB_GRACE_MS`).
 */
export function isLostWorldJob(
  job: Pick<WorldJob, 'jobId' | 'status' | 'updatedAt'>,
  pump: Pick<WorldJobPump, 'holds'>,
  now: number = Date.now(),
  graceMs: number = QUEUED_JOB_GRACE_MS,
): boolean {
  if (job.status !== 'queued' && job.status !== 'processing') return false
  if (pump.holds(job.jobId)) return false
  if (job.status === 'processing') return true
  const since = Date.parse(job.updatedAt)
  return Number.isFinite(since) && now - since >= graceMs
}

/**
 * The jobs in `jobs` that nothing will run (`isLostWorldJob`). `endedJobId` is the job whose dispatch has just ended, if
 * the caller is looking because of one: it was handed to the pump, so the moment between creating a job and queueing it
 * cannot be why the pump does not hold it, and it is lost however young.
 */
export function lostWorldJobs(
  jobs: readonly WorldJob[],
  pump: Pick<WorldJobPump, 'holds'>,
  now: number = Date.now(),
  endedJobId?: string,
): WorldJob[] {
  return jobs.filter((job) => isLostWorldJob(job, pump, now, job.jobId === endedJobId ? 0 : QUEUED_JOB_GRACE_MS))
}

// ── Bounded history (ADR 0003 "Bounded history") ──────────────────────────────

export const MAX_WORLD_JOB_HISTORY = 200
const COMPLETED_HISTORY_KEEP = 100

/**
 * Cap `jobs` at `MAX_WORLD_JOB_HISTORY` once exceeded: keep every
 * queued/processing job, trim completed/failed jobs to the most recent 100.
 * Mirrors jobs.ts:103-106's filter-and-slice exactly, in `WorldJobStatus`
 * terms. `jobs` is assumed newest-first (world.jobs is built with
 * `unshift()`), so "most recent" is the front of the array — returns the
 * same array reference unchanged when no trim is needed.
 *
 * A failed push to Companion Memory that the server makes again by itself (`keepVersion`, server/memory_keep.ts) goes
 * before any other. A Memory that is away adds one for each scan at every try, and a finished build's entry is all that
 * says the scan has its 3D model.
 */
export function trimWorldJobHistory(jobs: WorldJob[]): WorldJob[] {
  if (jobs.length <= MAX_WORLD_JOB_HISTORY) return jobs
  const active = jobs.filter((j) => j.status === 'queued' || j.status === 'processing')
  const settled = jobs.filter((j) => j.status === 'completed' || j.status === 'failed')
  const madeAgain = (j: WorldJob): boolean => j.type === 'memory-push' && j.status === 'failed' && j.payload?.['keepVersion'] !== undefined
  const kept = new Set([...settled.filter((j) => !madeAgain(j)), ...settled.filter(madeAgain)].slice(0, COMPLETED_HISTORY_KEEP))
  return active.concat(settled.filter((j) => kept.has(j)))
}

// ── Boot-time recovery (ADR 0003 "Crash recovery") ─────────────────────────────

/** Mark a job failed in place: the status, error, result, progress and updatedAt every runner writes. */
export function markJobFailed(job: WorldJob, reason: string, now: string = new Date().toISOString()): WorldJob {
  job.status = 'failed'
  job.error = reason
  job.result = reason
  job.progress = 1
  job.updatedAt = now
  return job
}

/**
 * How many server starts may find one job still `processing` (`WorldJob.interruptedRuns`) before it is failed instead of
 * run again. A job that kills the server, as an upload that runs it out of memory does, would otherwise be requeued at
 * every start and kill it again, for as long as the server is restarted. Three, not two: a restart for an update or a
 * reboot during a multi-hour splat-train or LingBot-Map run is ordinary. Two of those in one run should not lose
 * it. A job that was running at three deaths is the likeliest cause of them. Every job running at the time counts, so
 * with a worker pool (SCAN_COMPUTE_SLOTS) a job running beside the cause counts too.
 *
 * A deletion kept for later (isDeletionJob) is left out. The server answered 202 for it, which tells a person that what
 * they withdrew will go. Failing it would list and serve that again. It runs alone and is over in seconds, so it is not
 * what keeps killing the server.
 */
export const MAX_INTERRUPTED_RUNS = 3

/** What a job failed by recoverStuckWorldJobs says. */
export const INTERRUPTED_JOB_NOTE =
  `The server stopped ${MAX_INTERRUPTED_RUNS} times while this job was running, so it was not run again.`

/**
 * Pure decision step of boot-time recovery, not type-dependent (ADR 0003:
 * the single-process-server assumption means any `processing`/`queued` job
 * found at boot has no live worker; no active `_run*Job` has a
 * non-idempotent side effect a requeue would corrupt). A `queued` job is
 * requeued. A `processing` job was running when the process stopped: its
 * `interruptedRuns` goes up by one and it is requeued until that reaches
 * MAX_INTERRUPTED_RUNS, when it is failed instead (markJobFailed) and so is
 * never picked up at a later boot. A deletion is not counted and is always
 * requeued (see MAX_INTERRUPTED_RUNS). Requeued means `status` becomes
 * `'queued'` and `result` the recovery note, with `updatedAt` bumped.
 * Returns every job it touched, requeued or failed, so the caller can
 * persist and broadcast them and seed the pump with the queued ones. No I/O
 * here: it is kept pure so it's unit-testable without a filesystem.
 */
export function recoverStuckWorldJobs(
  jobs: WorldJob[],
  now: () => string = () => new Date().toISOString(),
): WorldJob[] {
  const recovered: WorldJob[] = []
  for (const job of jobs) {
    if (job.status !== 'processing' && job.status !== 'queued') continue
    if (job.status === 'processing' && !isDeletionJob(job)) {
      // A value a person edited into the file that is not a count counts as none.
      const before = Number.isInteger(job.interruptedRuns) && job.interruptedRuns! > 0 ? job.interruptedRuns! : 0
      job.interruptedRuns = before + 1
      if (job.interruptedRuns >= MAX_INTERRUPTED_RUNS) {
        recovered.push(markJobFailed(job, INTERRUPTED_JOB_NOTE, now()))
        continue
      }
    }
    job.status = 'queued'
    job.result = 'requeued after restart'
    job.updatedAt = now()
    recovered.push(job)
  }
  return recovered
}
