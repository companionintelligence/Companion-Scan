import type { FiducialEvidence } from './fiducial-evidence.ts'

/** Device-supplied cross-check. A registered sheet must be tied to this destination independently of VPS. */
export type MarkerDestination =
  | { frame: 'scene'; scanId: string; georefVersion: number }
  | { frame: 'place'; projectId: string; frameId: string; revisionId: string }

export type MarkerCheck = {
  epoch: number
  /** Time of the last marker observation, on the camera clock. */
  timestampMs: number
  evidence: FiducialEvidence
} & (
  | (Extract<MarkerDestination, { frame: 'scene' }> & { trackingToScene: number[] })
  | (Extract<MarkerDestination, { frame: 'place' }> & { trackingToPlace: number[] })
)
