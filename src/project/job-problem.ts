/**
 * Why a job didn't build, read from the message it failed with (A33c, docs/factory/29-footprint-redesign/0016). The
 * message is a tool's or the server's own and is shown only under Details. What the row says is a short reason,
 * because each has another thing to do about it: the walk sent too few photos, so scan again; the server stopped while
 * it worked, or it failed for a reason of its own, so try again.
 *
 * DOM-free: tests/unit/node/footprint_problems.test.ts holds each pattern to the message the server writes.
 */
export type JobProblemReason = 'few-photos' | 'unclear-views' | 'no-baseline' | 'stopped' | 'failed'

export interface JobProblem {
  reason: JobProblemReason
  /** The tool's own message, or null when the job kept none. */
  message: string | null
}

/**
 * Messages that mean the walk sent too few photos: none the server can read (preflightWorldJob in server/main.ts,
 * server/splat/splat_train_dataset.ts) or fewer than the photo-real 3D needs (SplatKit's CaptureSummary and SessionFolder).
 * COLMAP and LingBot-Map skip such a walk instead of failing on it, so nothing of theirs is here.
 */
const FEW_PHOTOS = /requires RGB keyframe observations|no keyframes found in session|no usable keyframes|only \d+ usable frames|only \d+ frames were captured|capture at least \d+ frames\./i
/**
 * Messages that mean the server stopped, not the work: a job it lost track of or one past its time (server/main.ts), one
 * its job deadline stopped (`WorldJob <id> exceeded its <budget> deadline`, which the runners report inside `aborted by
 * its job (…) and was stopped`, server/world/world_job_pump.ts) and one the server was stopped during too many times
 * (INTERRUPTED_JOB_NOTE, the same file).
 */
const STOPPED = /could not record how this job ended|ran past its time limit|exceeded its [^)]* deadline|server stopped \d+ times while this job was running/i

export function jobProblem(error: string | null | undefined): JobProblem {
  const message = error?.trim() || null
  const reason = !message ? 'failed'
    : /aim for \d+ clear views\./i.test(message) ? 'unclear-views'
    : /aim for \d+ different positions\./i.test(message) ? 'no-baseline'
    : FEW_PHOTOS.test(message) ? 'few-photos'
    : STOPPED.test(message) ? 'stopped' : 'failed'
  return { reason, message }
}

/** An unchanged set of pictures cannot repair capture quality or parallax. */
export function needsNewWalk(reason?: JobProblemReason): boolean {
  return reason === 'few-photos' || reason === 'unclear-views' || reason === 'no-baseline'
}

/**
 * The reason a row that didn't build gives and acts on, wherever it is drawn: the room page, a scan's panel and the
 * editor's jobs line. Scan again is for a walk: what came from a video or photos has none to do over, so it tries again.
 */
export function rowReason(reason: JobProblemReason | undefined, fromPictures: boolean): JobProblemReason {
  return needsNewWalk(reason) && fromPictures ? 'failed' : reason ?? 'failed'
}
