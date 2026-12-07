/**
 * The `align-scan` WorldJob (G22): an alignment check for every scan of a Place that nothing has placed yet, each
 * against its best neighbour.
 *
 * It matches nothing itself. For each scan it picks out it queues a `place-register` job (place_register.ts), the
 * alignment check that compares one scan with the Place's other calibrated scans, best candidate first, and leaves a
 * proposal on its card for a person to apply. So "align every scan" is a handful of ordinary checks, each its own job
 * in the one job system (ADR 0003): deduped per scan by `createWorldJob`, run one at a time by the pump, and each with
 * its own proposal and its own Apply. This job's artifact says which scans it queued checks for and which it left out,
 * and why. Until this module align-scan was a placeholder that computed nothing (src/shared/placeholder-jobs.ts).
 *
 * ## Which scans
 *
 * A scan gets a check when all of these hold, in this order (the first that fails is the reason it is left out):
 *
 *  1. It has a Place calibration. Without one its placement says nothing about where it is in the Place, and
 *     place-register will not compare it; the editor's Match to neighbour, which starts from where the person has
 *     dragged it, is the way to place it.
 *  2. No saved move has placed it (`patchedScanIds`): a scan someone has moved by hand, or for whom someone applied a
 *     check, has been placed by a person, and a check would offer to move it again.
 *  3. A calibrated scan of its area arrived before it. The first calibrated scan of an area is the one the others are
 *     checked against, as on upload (`queuePlaceRegisterForScan`); the check of a later scan compares it with every
 *     other calibrated scan of the area, later ones included, and offers the best.
 *  4. Its latest check did not propose a move that is still waiting to be applied and still describes where the two
 *     scans are (`registerApplyState` is `'ready'`, by either method a check proposes by): running it again would
 *     propose the same move.
 *
 * At most {@link MAX_ALIGN_SCAN_CHECKS} checks are queued by one run, the scans never checked before first; the rest are
 * named as not reached, for the next run.
 *
 * ## What it will not do
 *
 * It never moves a scan and never sets `scan.status`: it queues checks, and a check only proposes. With fewer than two
 * scans in the Place it fails with the sentence the placeholder used (ALIGN_SCAN_NEEDS_TWO_SCANS), which the job list
 * and older worlds already show.
 */
import type { ScanManifest, WorldJob, WorldProject } from '../../src/world/types.ts'
import { readPlaceRegisterResult, registerApplyState, type RegistrationMethod } from '../../src/world/register-proposal.ts'
import { ALIGN_SCAN_NEEDS_TWO_SCANS } from '../../src/shared/placeholder-jobs.ts'
import { arrivedBefore, isPlaceCalibrated, patchedScanIds, planPlaceRegister } from './place_register.ts'

/** The artifact a run that queued checks leaves. Its metadata is `{ checks, skipped }`. */
export const ALIGN_SCAN_PLAN_ARTIFACT = 'align-scan-plan'
/** The artifact a run that queued none leaves, read as a skip by src/shared/capture-review.ts (`jobSkip`). */
export const ALIGN_SCAN_SKIP_ARTIFACT = 'align-scan-skip'

/**
 * Most checks one run queues. Each check searches up to four pairs (MAX_REFERENCE_SCANS), a fraction of a second to a
 * few seconds each, and the pump runs one job at a time, so a Place of fifty scans would hold every other job behind its
 * checks for minutes.
 *
 * **Adopted, not measured (ADR 0005 rule 5).** **Revisit when** DX9 gives the time per comparison on real scans.
 */
export const MAX_ALIGN_SCAN_CHECKS = 12

export type AlignScanSkipReason = 'not-calibrated' | 'placed' | 'first-in-area' | 'no-other-scan' | 'proposal-waiting' | 'not-reached'

/** A scan a check is queued for. `referenceScanIds` is what it would be compared with now; the check plans again when it runs. */
export interface AlignScanTarget {
  scanId: string
  name: string
  referenceScanIds: string[]
}

export interface AlignScanSkip {
  scanId: string
  name: string
  reason: AlignScanSkipReason
  message: string
}

export interface AlignScanPlan {
  checks: AlignScanTarget[]
  skipped: AlignScanSkip[]
}

/** A check queued by a run, with the job that runs it. */
export interface AlignScanCheck extends AlignScanTarget {
  jobId: string
}

const SKIP_MESSAGE: Record<Exclude<AlignScanSkipReason, 'no-other-scan'>, string> = {
  'not-calibrated': 'It has no Place calibration, so its placement says nothing to check against the Place. Drag it near its place in the editor, then use Match to neighbour.',
  'placed': 'A saved move has placed it, by hand or from a check someone applied.',
  'first-in-area': 'It is the first calibrated scan of its area: the others are checked against it.',
  'proposal-waiting': 'An earlier check proposed a move for it that is still waiting to be applied.',
  'not-reached': `Not reached: one run queues at most ${MAX_ALIGN_SCAN_CHECKS} checks. Run it again when these are done.`,
}

/** How each reason is counted in the job's one-line result. */
const SKIP_PHRASE: Record<AlignScanSkipReason, string> = {
  'first-in-area': 'first in its area (the others are checked against it)',
  'not-calibrated': 'without a Place calibration',
  'placed': 'already placed by a saved move',
  'no-other-scan': 'with no other calibrated scan to compare',
  'proposal-waiting': 'with a proposed move waiting to be applied',
  'not-reached': `not reached (at most ${MAX_ALIGN_SCAN_CHECKS} at a time)`,
}

const nameOf = (scan: Pick<ScanManifest, 'name' | 'filename'>): string => scan.name || scan.filename

/** The two ways a check proposes a move: the wall match, and the photo method when PLACE_REGISTER_SFM is on. */
const CHECK_METHODS: readonly RegistrationMethod[] = ['scan-match', 'sfm']

/** The newest finished place-register job of a scan, or undefined. `world.jobs` is newest first (`createWorldJob`). */
function latestCheck(jobs: readonly WorldJob[], scanId: string): WorldJob | undefined {
  return jobs.find((job) => job.type === 'place-register' && job.scanId === scanId && (job.status === 'completed' || job.status === 'failed'))
}

/**
 * Which scans get a check, and why each of the others does not. Pure: it reads the world and queues nothing. The scans
 * are taken in the order they arrived, which is the order `queuePlaceRegisterForScan` gives them on upload.
 */
export function planAlignScan(
  world: Pick<WorldProject, 'scans' | 'editPatches' | 'jobs'>,
  limit = MAX_ALIGN_SCAN_CHECKS,
): AlignScanPlan {
  const patched = patchedScanIds(world.editPatches)
  const jobs = world.jobs ?? []
  const skipped: AlignScanSkip[] = []
  const candidates: Array<{ target: AlignScanTarget; checkedAt: string | null }> = []
  const skip = (scan: ScanManifest, reason: AlignScanSkipReason, message?: string): void => {
    skipped.push({ scanId: scan.scanId, name: nameOf(scan), reason, message: message ?? SKIP_MESSAGE[reason as Exclude<AlignScanSkipReason, 'no-other-scan'>] })
  }
  const arrived = [...world.scans].sort((a, b) => (arrivedBefore(a, b) ? -1 : arrivedBefore(b, a) ? 1 : 0))

  for (const scan of arrived) {
    if (!isPlaceCalibrated(scan)) {
      skip(scan, 'not-calibrated')
      continue
    }
    if (patched.has(scan.scanId)) {
      skip(scan, 'placed')
      continue
    }
    const everything = planPlaceRegister(world, scan.scanId)
    if (!everything.ok) {
      skip(scan, 'no-other-scan', everything.message)
      continue
    }
    const earlier = { scans: world.scans.filter((other) => other.scanId === scan.scanId || arrivedBefore(other, scan)) }
    if (!planPlaceRegister(earlier, scan.scanId).ok) {
      skip(scan, 'first-in-area')
      continue
    }
    const last = latestCheck(jobs, scan.scanId)
    const result = last ? readPlaceRegisterResult(last) : null
    if (last && result && CHECK_METHODS.some((method) => registerApplyState(result, last.jobId, world.scans, world.editPatches ?? [], method) === 'ready')) {
      skip(scan, 'proposal-waiting')
      continue
    }
    candidates.push({
      target: { scanId: scan.scanId, name: nameOf(scan), referenceScanIds: everything.references.map((reference) => reference.scanId) },
      checkedAt: last?.updatedAt ?? null,
    })
  }

  // Never checked first, in the order they arrived; then the longest since their last check. The sort is stable.
  const ordered = [...candidates].sort((a, b) =>
    a.checkedAt === b.checkedAt ? 0 : a.checkedAt === null ? -1 : b.checkedAt === null ? 1 : a.checkedAt.localeCompare(b.checkedAt))
  const checks = ordered.slice(0, limit).map((candidate) => candidate.target)
  for (const { target } of ordered.slice(limit)) {
    skipped.push({ scanId: target.scanId, name: target.name, reason: 'not-reached', message: SKIP_MESSAGE['not-reached'] })
  }
  return { checks, skipped }
}

/** "first in its area (the others are checked against it): 1; without a Place calibration: 2", in the order the reasons were met. */
function skippedSummary(skipped: readonly AlignScanSkip[]): string {
  const counts = new Map<AlignScanSkipReason, number>()
  for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
  return [...counts].map(([reason, count]) => `${count} ${SKIP_PHRASE[reason]}`).join('; ')
}

/** Up to three names in quotes, then how many more. */
function someNames(names: readonly string[]): string {
  const shown = names.slice(0, 3).map((name) => `"${name}"`)
  const more = names.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('')
}

/**
 * The job's result line. Says what was queued and what was not, never that anything is aligned: a check proposes, and
 * nothing moves until a person applies it. A run that queued nothing says "skipped:", the way every runner words a skip.
 */
export function alignScanResultText(checks: readonly AlignScanTarget[], skipped: readonly AlignScanSkip[]): string {
  const rest = skipped.length > 0 ? ` Not checked: ${skippedSummary(skipped)}.` : ''
  if (checks.length === 0) return `Alignment check skipped: no scan needs a new check.${rest}`
  const count = checks.length === 1 ? 'an alignment check for 1 scan' : `alignment checks for ${checks.length} scans`
  return `Queued ${count} (${someNames(checks.map((check) => check.name))}). Each proposes a move against its best neighbour, ` +
    `and nothing moves until you apply it in the editor.${rest}`
}

/** What the job needs from server/main.ts. main.ts passes its own functions; a test passes fakes. */
export interface AlignScanHost {
  /** Records the outcome in a fresh locked snapshot, then broadcasts it: main.ts's `commitWorldJob`. */
  commit<T>(slug: string, jobId: string, mutate: (job: WorldJob, world: WorldProject) => T): Promise<T | null>
  /** Marks the job failed: main.ts's `failWorldJob`. */
  fail(slug: string, jobId: string, reason: string): Promise<void>
  /** Queues a job in the world being committed, or returns the one already waiting: main.ts's `createWorldJob`. */
  create(world: WorldProject, type: 'place-register', scanId: string, payload: Record<string, unknown>): WorldJob
  /** Hands a queued job to the pump once the world is written: main.ts's `completeJobSoon`. */
  enqueue(slug: string, jobId: string): Promise<void>
  /** Throws once the pump has stopped this job (main.ts's `stopIfOverdue` with the pump's signal). */
  stopIfOverdue?(): void
  now?(): string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Runs one `align-scan` job to a terminal state. Never throws: a failure is recorded on the job. The checks are created
 * in the same locked write that completes this job, so a reader never sees the job done without its checks, and are
 * handed to the pump after that write, as every route that queues a job does.
 */
export async function runAlignScanJob(host: AlignScanHost, slug: string, jobId: string): Promise<void> {
  const now = host.now ?? (() => new Date().toISOString())
  try {
    host.stopIfOverdue?.()
    const queued = await host.commit(slug, jobId, (job, world) => {
      job.progress = 1
      job.updatedAt = now()
      if (world.scans.length < 2) {
        job.status = 'failed'
        job.error = ALIGN_SCAN_NEEDS_TWO_SCANS
        job.result = ALIGN_SCAN_NEEDS_TWO_SCANS
        return []
      }
      const plan = planAlignScan(world)
      const checks: AlignScanCheck[] = plan.checks.map((target) => ({
        ...target,
        jobId: host.create(world, 'place-register', target.scanId, {
          source: 'align-scan',
          alignJobId: job.jobId,
          referenceScanIds: target.referenceScanIds,
        }).jobId,
      }))
      job.status = 'completed'
      job.result = alignScanResultText(checks, plan.skipped)
      job.artifacts = [checks.length > 0
        ? {
          type: ALIGN_SCAN_PLAN_ARTIFACT,
          label: `Alignment checks for ${checks.length} ${checks.length === 1 ? 'scan' : 'scans'}`,
          metadata: { checks, skipped: plan.skipped } as unknown as Record<string, unknown>,
        }
        : {
          type: ALIGN_SCAN_SKIP_ARTIFACT,
          label: 'Alignment check skipped',
          metadata: { skippedReason: 'no scan needs a new check', skipped: plan.skipped } as unknown as Record<string, unknown>,
        }]
      return checks.map((check) => check.jobId)
    })
    for (const checkId of queued ?? []) await host.enqueue(slug, checkId)
  } catch (err) {
    console.error('[align-scan] job failed:', err)
    await host.fail(slug, jobId, errorText(err))
  }
}
