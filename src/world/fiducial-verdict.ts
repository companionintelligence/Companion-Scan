/** Marker quality is judged by the same gates on capture and on a VPS cross-check. */
import type { FiducialEvidence } from './fiducial-evidence.ts'

/** Minimum baseline of a tag-derived scale estimate, in metres. */
export const MIN_SCALE_BASELINE_M = 0.3

/**
 * Every threshold a marker calibration is judged by. Adopted, not measured (ADR 0005 rule 5), all of them: the WP-14b spec's
 * list, taken from R1. Each says what it guards, so that DX8's data can be read against it.
 */
export interface FiducialGates {
  /** Observations needed before a pose is offered. A few frames at 5-10 Hz cannot average down a flipped or blurred one. */
  minFrames: number
  /** First to last observation, milliseconds: fixes the span of the average in time, so one burst of near-identical frames is not twelve readings. */
  minDurationMs: number
  /** The camera must have moved this far, metres... */
  minTravelM: number
  /** ...or turned this many degrees: the tag's two mirror solutions are told apart by the camera moving relative to it. */
  minTurnDeg: number
  /** A frame taken while the camera turned this fast or faster is not used (blur, and a mismatch between pixels and pose). Degrees per second. */
  maxAngularSpeedDegPerS: number
  /** A frame whose quad is smaller than this, pixels, is not used for a pose. The same as `POSE_GRADE_MIN_SIDE_PX`. */
  minPoseSidePx: number
  /** A frame smaller than this, pixels, is not read at all: the detector is told, and it is not counted for identity. */
  minIdentitySidePx: number
  /** A frame whose tag normal is more than this from the consensus is dropped after fusion. Degrees. */
  maxNormalDeviationDeg: number
  /** The robust RMS scatter of the tag's position across frames may not exceed this. Metres. */
  maxPoseSpreadM: number
  /**
   * The same for its HEADING, degrees: the bearing of the axis the Place frame is built on (`tagHeadingAxis`), the one rotation a tag fixes for the frame
   * (roll and pitch come from gravity). R1's "robust spread of the heading at most 1 degree" is this number.
   */
  maxHeadingSpreadDeg: number
  /**
   * The same for the whole orientation, degrees: tilt and spin as well as heading. R1 sets no limit on it. The tilt of one frame's pose is the least certain
   * thing a few pixels of corner noise gives (about 1 degree at 3 m and 40 degrees, R1), and the frame does not use it, so this limit is wider than the
   * heading's and is there to refuse a fit whose tilt jumps from frame to frame. It is the fusion's own default. Adopted, not measured (ADR 0005 rule 5):
   * DX8 sets it from `fuseRotDeg` against `fuseHeadDeg`.
   */
  maxRotationSpreadDeg: number
  /** A frame whose corners disagree with its own best pose by more than this is dropped, and the median of those kept may not exceed it. Pixels. */
  maxReprojectionRmsPx: number
  /** A frame whose best solution reads the tag nearer than this, metres, is not used: it is the printed size entered too small, or a tag that fills the frame. */
  minRangeM: number
  /** A frame whose best solution reads the tag farther than this, metres, is not used. The pixel gates are what really limit range; this only stops a misread size from producing a pose at 50 m. */
  maxRangeM: number
  /** A frame whose tag is seen more than this off its face, degrees, is not used: its corners say little about the tilt. */
  maxViewAngleDeg: number
  /** A frame whose corners scatter about their fitted edge lines by more than this, pixels, is not used: the fit is not an edge. */
  maxEdgeRmsPx: number
  /** A frame in which fewer than this share of an edge's samples lay on its fitted line is not used. */
  minEdgeInlierFraction: number
  /** A median reprojection error at or under this, with every other gate met, is a `'good'` read. Pixels. */
  goodReprojectionRmsPx: number
  /** Of the last `identityWindowFrames` frames at least this many must read the tag. */
  identityMinFrames: number
  /** How many frames identity is judged over. */
  identityWindowFrames: number
  /** On a metric runtime, the unit the tag implies may differ from the metre by this fraction before the print, the lens or the tracking is called into question. */
  maxScaleOffFraction: number
}

/**
 * The default gates. Adopted, not measured (ADR 0005 rule 5): DX8 sets them. `Object.freeze`n: a caller that wants other
 * numbers passes its own, and does not change these for everyone.
 */
export const DEFAULT_FIDUCIAL_GATES: Readonly<FiducialGates> = Object.freeze({
  minFrames: 12,
  minDurationMs: 1000,
  minTravelM: 0.2,
  minTurnDeg: 15,
  maxAngularSpeedDegPerS: 10,
  minPoseSidePx: 40,
  minIdentitySidePx: 24,
  maxNormalDeviationDeg: 8,
  maxPoseSpreadM: 0.02,
  maxHeadingSpreadDeg: 1,
  maxRotationSpreadDeg: 3,
  maxReprojectionRmsPx: 0.8,
  minRangeM: 0.3,
  maxRangeM: 10,
  maxViewAngleDeg: 70,
  maxEdgeRmsPx: 1,
  minEdgeInlierFraction: 0.6,
  goodReprojectionRmsPx: 0.5,
  identityMinFrames: 5,
  identityWindowFrames: 8,
  maxScaleOffFraction: 0.03,
})

/** Why a marker calibration is `'provisional'`. Each names one measured thing; `'first-calibration'` names the absence of one. */
export type FiducialVerdictReason =
  /** The Place had no marker registered: nothing to match. Not a failure. */
  | 'first-calibration'
  /** The tag read is not the one the Place registered. */
  | 'identity-mismatch'
  /** The registered tag was read in fewer than the required share of the last frames. */
  | 'identity-unconfirmed'
  | 'too-few-frames'
  | 'too-short'
  | 'too-little-motion'
  | 'too-fast'
  | 'spread'
  /** The heading (the one angle the Place frame takes from the tag) scatters more than the gate between frames. */
  | 'heading-spread'
  /** The whole orientation, tilt and spin as well as heading, scatters more than its own, wider, gate. */
  | 'rotation-spread'
  | 'reprojection'
  /** On a metric runtime, the unit the tag implies is off the metre by more than the gate. */
  | 'scale-mismatch'
  /** On a metric runtime, the camera did not move enough to check the print's scale. */
  | 'scale-unchecked'

export type FiducialQuality = 'good' | 'fair' | 'poor'

export interface FiducialVerdict {
  status: 'verified' | 'provisional'
  /** Empty exactly when the status is `'verified'`. */
  reasons: FiducialVerdictReason[]
  /**
   * How well the marker was read, whatever the status: `'good'` every pose gate met and the median reprojection error at or under
   * `goodReprojectionRmsPx`, `'fair'` every pose gate met, `'poor'` at least one not.
   */
  quality: FiducialQuality
}

/**
 * Judge a marker calibration by the numbers in its evidence and the gates, and by nothing else. `'verified'` only when the
 * identity matched and every gate holds; otherwise `'provisional'` with the reasons. Pure and total: any evidence gives a
 * verdict, and stricter gates can be applied to evidence stored long ago.
 */
export function fiducialVerdict(evidence: FiducialEvidence, gates: Readonly<FiducialGates> = DEFAULT_FIDUCIAL_GATES): FiducialVerdict {
  const identity: FiducialVerdictReason[] = []
  if (evidence.expectedTagId === null) identity.push('first-calibration')
  else if (evidence.expectedTagId !== evidence.tagId) identity.push('identity-mismatch')
  else if (evidence.identityFrames < gates.identityMinFrames) identity.push('identity-unconfirmed')

  const pose: FiducialVerdictReason[] = []
  if (evidence.nFrames < gates.minFrames) pose.push('too-few-frames')
  if (evidence.durationMs < gates.minDurationMs) pose.push('too-short')
  if (evidence.cameraTravelM < gates.minTravelM && evidence.cameraTurnDeg < gates.minTurnDeg) pose.push('too-little-motion')
  if (!(evidence.maxAngularSpeedDegPerS < gates.maxAngularSpeedDegPerS)) pose.push('too-fast')
  if (!(evidence.poseSpreadM <= gates.maxPoseSpreadM)) pose.push('spread')
  if (!(evidence.headingSpreadDeg <= gates.maxHeadingSpreadDeg)) pose.push('heading-spread')
  if (!(evidence.rotationSpreadDeg <= gates.maxRotationSpreadDeg)) pose.push('rotation-spread')
  if (!(evidence.reprojectionRmsPx <= gates.maxReprojectionRmsPx)) pose.push('reprojection')

  const scale: FiducialVerdictReason[] = []
  if (evidence.scaleSource === 'runtime-metric') {
    if (evidence.scaleOffFraction === null) scale.push('scale-unchecked')
    else if (!(Math.abs(evidence.scaleOffFraction) <= gates.maxScaleOffFraction)) scale.push('scale-mismatch')
  }

  const reasons = [...identity, ...pose, ...scale]
  const quality: FiducialQuality = pose.length > 0 ? 'poor' : evidence.reprojectionRmsPx <= gates.goodReprojectionRmsPx ? 'good' : 'fair'
  return { status: reasons.length === 0 ? 'verified' : 'provisional', reasons, quality }
}
