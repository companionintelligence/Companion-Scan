/**
 * Session → Nerfstudio dataset, solving the poses with COLMAP first when the
 * session has none.
 *
 * Shared by both trainers (splat_train.ts for Brush, spirula_train.ts for
 * Spirula), which carried this block twice, identical but for the dataset
 * options (ADR 0001).
 *
 * A pose-less session is recoverable, not terminal: COLMAP can solve the poses
 * on CPU. Chaining it here is what makes `splat-train` a pipeline rather than a
 * stage that needs a human to notice the dependency and queue it by hand, which
 * is how every photo-ingest session once ended up stuck at "no camera poses".
 * Opt out with SPLAT_TRAIN_AUTO_POSES=0 (or `autoSolvePoses: false`) when a
 * caller wants the failure surfaced instead of repaired.
 *
 * A LingBot-Map pose file that covers too few frames (`PartialPosesError`: LingBot
 * reconstructs a capped number of frames, 16 by default) is repaired the same
 * way: COLMAP poses every frame and its file is read first. When COLMAP cannot
 * (not installed, no parallax, or a solve it judged unusable itself) or
 * auto-solving is off, the run trains on LingBot's share as it always did, and
 * the manifest's `poseCoverage.partial` says so instead of the run passing as a
 * splat of the whole walk.
 */
import { type BuildDatasetOptions, buildBrushDataset, isPartialPosesError, readKeyframes, recordHasPose } from './splat_train_dataset.ts'
import { runColmapPoses } from '../colmap/colmap_poses.ts'
import {
  DEFAULT_MIN_REFINE_FRAMES,
  type LoadedRefinedPoses,
  loadRefinedPoses,
  runPoseRefine,
  whyNotRefined,
} from '../colmap/pose_refine.ts'

type Dataset = Awaited<ReturnType<typeof buildBrushDataset>>

/** The manifest fields a failed build adds, and the exit code and log the runner reports with them. */
export interface DatasetFailure {
  manifest: { status: 'skipped' | 'error'; skippedReason?: string; error?: string; remediation?: string }
  exitCode: number
  log: string
}

export type DatasetOutcome = { ok: true; dataset: Dataset } | { ok: false; failure: DatasetFailure }

/** Injection seams, so the policy is testable without a session or COLMAP on disk. */
export interface AutoPosesDeps {
  build?: (opts: BuildDatasetOptions) => Promise<Dataset>
  solve?: (opts: { sessionDir: string; signal?: AbortSignal }) => ReturnType<typeof runColmapPoses>
  /** The trainer job's signal, handed to the COLMAP solve so it stops with the job. */
  signal?: AbortSignal
}

/**
 * `true`: the accepted refinement and no other, so the manifest says when there is none. `false`: the recorded poses.
 * `'auto'`: the accepted refinement, made first when the walk has none.
 */
export type RefinedPosesChoice = boolean | 'auto'

export interface RefinedPosesDeps {
  refine?: (opts: { sessionDir: string; signal?: AbortSignal }) => Promise<unknown>
  /** The trainer job's signal, handed to COLMAP so it stops with the job. */
  signal?: AbortSignal
}

/**
 * The refined poses a training is to use (server/colmap/pose_refine.ts), or null for the recorded ones with nothing to
 * say about it.
 *
 * A walk's poses come from the phone's own tracking, which drifts by centimetres over a room, and a splat trained on
 * them is soft where two passes disagree. `'auto'` has COLMAP correct them once, before the first training, for the
 * same reason a session with no poses is solved here: nobody should have to know the step exists. An answer COLMAP
 * already gave for these photos is not asked for again, a refusal included. SPLAT_TRAIN_AUTO_POSES=0 (or
 * `autoSolvePoses: false`) turns it off with the other one. Whatever goes wrong, the training goes on with the recorded
 * poses and its manifest says why.
 */
export async function refinedPosesForTraining(
  sessionDir: string,
  choice: RefinedPosesChoice | undefined,
  autoSolvePoses?: boolean,
  deps: RefinedPosesDeps = {},
): Promise<LoadedRefinedPoses | null> {
  if (!choice) return null
  const found = await loadRefinedPoses(sessionDir)
  if (found.ok || choice === true) return found
  // A session with no poses of its own is the solver's to pose, below: there is nothing to correct.
  const posed = (await readKeyframes(sessionDir)).filter(recordHasPose).length
  if (posed < DEFAULT_MIN_REFINE_FRAMES || !(autoSolvePoses ?? process.env.SPLAT_TRAIN_AUTO_POSES !== '0')) return null
  const refused = await whyNotRefined(sessionDir, { settledOnly: true })
  if (refused) return { ok: false, reason: refused }
  try {
    await (deps.refine ?? runPoseRefine)({ sessionDir, ...(deps.signal ? { signal: deps.signal } : {}) })
  } catch (err) {
    deps.signal?.throwIfAborted()
    return { ok: false, reason: `the refinement failed: ${messageOf(err)}` }
  }
  deps.signal?.throwIfAborted()
  const made = await loadRefinedPoses(sessionDir)
  return made.ok ? made : { ok: false, reason: await whyNotRefined(sessionDir) ?? made.reason }
}

export async function buildDatasetWithAutoPoses(
  datasetOpts: BuildDatasetOptions,
  autoSolvePoses?: boolean,
  deps: AutoPosesDeps = {},
): Promise<DatasetOutcome> {
  const build = deps.build ?? buildBrushDataset
  const solve = deps.solve ?? runColmapPoses
  const autoSolve = autoSolvePoses ?? process.env.SPLAT_TRAIN_AUTO_POSES !== '0'

  let partialFirst = false
  try {
    return { ok: true, dataset: await build(datasetOpts) }
  } catch (first) {
    partialFirst = isPartialPosesError(first)
    if (partialFirst && !autoSolve) {
      return await buildPartial(build, datasetOpts, 'automatic pose solving is off (SPLAT_TRAIN_AUTO_POSES=0)')
    }
    if (!(autoSolve && (partialFirst || /no camera poses/.test(messageOf(first))))) return { ok: false, failure: classify(first) }
  }

  const solved = await solve({ sessionDir: datasetOpts.sessionDir, ...(deps.signal ? { signal: deps.signal } : {}) })
  if (solved.status !== 'ok' && partialFirst && !deps.signal?.aborted) {
    // The run still has LingBot's share: train on it, as before COLMAP was asked, and say why the rest is missing.
    // A job stopped during the solve takes the failure below instead.
    const reason = solved.manifest.skippedReason ?? solved.manifest.error ?? 'pose solve failed'
    return await buildPartial(build, datasetOpts, `COLMAP could not pose the other frames: ${reason}`)
  }
  if (solved.status !== 'ok') {
    // Surface COLMAP's own diagnosis: it tells "not installed" from "this
    // capture has no parallax", and those need different fixes.
    const reason = solved.manifest.skippedReason ?? solved.manifest.error ?? 'pose solve failed'
    const skipped = solved.status === 'skipped'
    return {
      ok: false,
      failure: {
        manifest: {
          status: skipped ? 'skipped' : 'error',
          ...(skipped ? { skippedReason: reason } : { error: reason }),
          remediation: solved.manifest.remediation,
        },
        exitCode: skipped ? 0 : 2,
        log: solved.log,
      },
    }
  }

  try {
    return { ok: true, dataset: await build(datasetOpts) }
  } catch (second) {
    // COLMAP finished, judged its own solve unusable, and so is read after LingBot's file, which is still too short.
    if (isPartialPosesError(second)) {
      return await buildPartial(build, datasetOpts, 'COLMAP could not pose the other frames: it judged its own solve unusable')
    }
    return { ok: false, failure: classify(second) }
  }
}

/** Build again, accepting LingBot's short pose file, with `reason` recorded as `poseCoverage.partial`. */
async function buildPartial(
  build: (opts: BuildDatasetOptions) => Promise<Dataset>,
  datasetOpts: BuildDatasetOptions,
  reason: string,
): Promise<DatasetOutcome> {
  try {
    return { ok: true, dataset: await build({ ...datasetOpts, partialPosesReason: reason }) }
  } catch (err) {
    return { ok: false, failure: classify(err) }
  }
}

/** "No keyframes" is a graceful skip; any other conversion failure is an error. */
function classify(err: unknown): DatasetFailure {
  const msg = messageOf(err)
  if (/no keyframes|no usable keyframes/.test(msg)) {
    return {
      manifest: { status: 'skipped', skippedReason: msg, remediation: 'Stream keyframes for this scan before training a splat.' },
      exitCode: 0,
      log: msg,
    }
  }
  return { manifest: { status: 'error', error: `dataset build failed: ${msg}` }, exitCode: 2, log: msg }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
