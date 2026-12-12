/**
 * Which frame a trained splat stands in.
 *
 * splat-train builds its dataset from the pose the phone recorded for each frame, and takes a pose solver's pose only for
 * a frame that has none (server/splat/splat_train_dataset.ts); SplatKit trains on the phone's ARKit poses. So most
 * splats are already in the phone's session frame, where the scan itself is, and stand right with no fit at all.
 * splat-align's transform goes from the solver's frame to the Place, so only a splat trained on solver poses may take it.
 *
 * Kept in `src/world` with no Node, DOM or THREE reference (ADR 0002): the editor, the server and the tests import it.
 */

/** `'capture'` is the phone's session frame, `'solver'` the pose solver's own, `'mixed'` pictures of both. */
export type SplatPoseFrame = 'capture' | 'solver' | 'mixed'

export function poseFrameOfDataset(posed: { fromCapture: number; fromSolver: number }): SplatPoseFrame {
  if (posed.fromSolver === 0) return 'capture'
  return posed.fromCapture === 0 ? 'solver' : 'mixed'
}

/** The fields of a train manifest that say which frame its splat is in, however old the run that wrote it. */
export interface SplatTrainFacts {
  tool?: string
  poseFrame?: unknown
  frameCount?: number
  poseCoverage?: { posed?: number }
  quality?: { scaleFrame?: unknown }
}

/**
 * The frame of the splat a train manifest describes, or undefined when nothing says: a run from before any of this was
 * recorded, with no camera-path fit to go by.
 */
export function splatPoseFrame(train: SplatTrainFacts, align?: { tool?: string; status?: string } | null): SplatPoseFrame | undefined {
  if (train.poseFrame === 'capture' || train.poseFrame === 'solver' || train.poseFrame === 'mixed') return train.poseFrame
  if (train.tool === 'splatkit') return 'capture'
  // Before `poseFrame`: the quality verdict called a splat metric when no frame was posed by a solver.
  if (train.quality?.scaleFrame === 'metric') return 'capture'
  const solverFrames = train.poseCoverage?.posed ?? 0
  if (solverFrames > 0 || train.quality?.scaleFrame === 'sfm-relative') {
    return solverFrames > 0 && (train.frameCount ?? 0) > solverFrames ? 'mixed' : 'solver'
  }
  // Older still: a camera-path fit that succeeded paired solver cameras with poses the phone recorded, and the trainer
  // takes the phone's pose wherever there is one.
  return align?.tool === 'umeyama' && align.status === 'ok' ? 'capture' : undefined
}
