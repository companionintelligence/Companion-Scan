/**
 * What a settled job came to, when "completed" is not the whole answer.
 *
 * A runner that cannot run its tool (no GPU, no model, no interpreter) does not fail the job: it completes it with a
 * `…-skip` artifact, and a result that begins "X skipped:", so that a poller waiting for `completed` or `failed` finishes
 * and the reason is on the record. `status` therefore reads `completed` for a job that did nothing, and a reader of it
 * alone, a list of jobs or a client counting done work, takes the skip for success.
 *
 * `WorldJobStatus` stays as it is: a new terminal status would hang every poller that waits for these two, including
 * the clients already on people's phones. The job carries `outcome: 'skipped'` beside it, written where every job is
 * written (`commitWorldJob`), from the marker the runner already leaves, so no runner has to remember to set it.
 *
 * The marker is the artifact, not the words: a result is free text and a job may legitimately say "3 skipped:
 * duplicates". Readers that predate the field (`jobSkip` in src/shared/capture-review.ts) derive the same thing from the
 * same artifacts, and still do for jobs written before it.
 */
import type { WorldJob } from '../../src/world/types.ts'

type JobArtifact = NonNullable<WorldJob['artifacts']>[number]

/**
 * Whether an artifact is a runner's "I did nothing": its type ends in `-skip` (`splat-detect-skip`, `colmap-poses-skip`),
 * or it carries the reason as `metadata.skippedReason`.
 */
export function isSkipArtifact(artifact: JobArtifact | null | undefined): boolean {
  if (!artifact || typeof artifact !== 'object') return false
  if (typeof artifact.type === 'string' && artifact.type.endsWith('-skip')) return true
  const reason = artifact.metadata?.['skippedReason']
  return typeof reason === 'string' && reason.length > 0
}

/** What a job came to beyond its status: `'skipped'` for a completed job whose runner did nothing, else nothing. */
export function jobOutcomeOf(job: Pick<WorldJob, 'status' | 'artifacts'>): 'skipped' | undefined {
  if (job.status !== 'completed') return undefined
  const artifacts = Array.isArray(job.artifacts) ? job.artifacts : []
  return artifacts.some(isSkipArtifact) ? 'skipped' : undefined
}

/**
 * Set `job.outcome` from the job as it now stands, or take it away. Derived from the job's own status and artifacts, so
 * calling it on every write is safe, and a job that is written again after a skip (requeued, say) loses the outcome
 * with the artifact that justified it.
 */
export function stampJobOutcome(job: WorldJob): void {
  const outcome = jobOutcomeOf(job)
  if (outcome) job.outcome = outcome
  else delete job.outcome
}
