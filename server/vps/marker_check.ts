/** Optional veto on an independently solved pose. A caller's marker never grants access or supplies a fix. */
import type { MarkerCheck, MarkerDestination } from '../../src/world/marker-check.ts'
import { DEFAULT_FIDUCIAL_GATES, fiducialVerdict, MIN_SCALE_BASELINE_M } from '../../src/world/fiducial-verdict.ts'
import { quatFromRotationMatrix, rotationAngleDeg } from '../../src/shared/pose-math.ts'
import { applySim3, sim3FromColumnMajor } from '../register/sim3_chain.ts'
import type { Query } from './position.ts'

function metricEvidence(e: MarkerCheck['evidence']) {
  const g = DEFAULT_FIDUCIAL_GATES
  if (
    !e ||
    typeof e.family !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(e.family) ||
    ![e.identityFrames, e.identityWindow, e.nFrames, e.tagId, e.expectedTagId].every(Number.isSafeInteger) ||
    ![
      e.tagId,
      e.identityFrames,
      e.identityWindow,
      e.printedSizeMm,
      e.poseSpreadM,
      e.headingSpreadDeg,
      e.rotationSpreadDeg,
      e.reprojectionRmsPx,
      e.rangeM,
      e.nFrames,
      e.durationMs,
      e.cameraTravelM,
      e.cameraTurnDeg,
      e.ambiguityRatio,
      e.viewAngleDeg,
      e.sidePx,
      e.maxAngularSpeedDegPerS,
      e.scaleResidualM,
      e.scaleBaselineM,
    ].every((n) => n !== null && Number.isFinite(n) && n >= 0) ||
    !Number.isFinite(e.scaleOffFraction) ||
    e.scaleSource !== 'runtime-metric' ||
    e.sessionUnitsPerMetre !== 1 ||
    !['wall', 'horizontal'].includes(e.mount) ||
    !['qr', 'measured'].includes(e.sizeSource) ||
    e.printedSizeMm <= 0 ||
    e.identityFrames > e.identityWindow ||
    e.identityWindow > g.identityWindowFrames ||
    e.sidePx < g.minPoseSidePx ||
    e.rangeM < g.minRangeM ||
    e.rangeM > g.maxRangeM ||
    e.viewAngleDeg > g.maxViewAngleDeg ||
    e.ambiguityRatio < 1 ||
    e.ambiguityRatio > 10 ||
    e.scaleBaselineM === null ||
    e.scaleBaselineM < MIN_SCALE_BASELINE_M
  )
    return false
  return fiducialVerdict(e).status === 'verified'
}

function rigid(matrix: number[] | undefined) {
  const m = matrix && sim3FromColumnMajor(matrix)
  return m && Math.abs(m.scale - 1) <= 1e-5 ? m : null
}

export function checkMarker(q: Query, destination: MarkerDestination, trackingToReference?: number[]) {
  const m = q.markerCheck
  if (m === undefined) return { reason: null, agreement: undefined }
  const last = q.frames.at(-1)!
  if (
    !m ||
    !Number.isFinite(m.timestampMs) ||
    m.timestampMs < 0 ||
    Math.abs(last.timestampMs - m.timestampMs) > 10000 ||
    m.epoch !== q.epoch ||
    (destination.frame === 'scene'
      ? m.frame !== 'scene' || m.scanId !== destination.scanId || m.georefVersion !== destination.georefVersion
      : m.frame !== 'place' ||
        m.projectId !== destination.projectId ||
        m.frameId !== destination.frameId ||
        m.revisionId !== destination.revisionId)
  )
    return { reason: 'marker-stale' } as const
  if (!metricEvidence(m.evidence)) return { reason: 'marker-weak' } as const
  const vps = rigid(trackingToReference)
  const marker = rigid(m.frame === 'scene' ? m.trackingToScene : m.trackingToPlace)
  if (!vps || !marker) return { reason: 'marker-frame' } as const
  // Compare at the camera, since a tiny yaw error at a distant tracking origin can be misleading.
  const { x, y, z } = last.devicePose.position
  const a = applySim3(vps, [x, y, z]),
    b = applySim3(marker, [x, y, z])
  const distanceM = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const angleDeg = rotationAngleDeg(
    quatFromRotationMatrix(vps.rotation.flat()),
    quatFromRotationMatrix(marker.rotation.flat()),
  )
  if (!(distanceM <= 0.25 && angleDeg <= 5)) return { reason: 'marker-disagreement' } as const
  return { reason: null, agreement: { distanceM, angleDeg } } as const
}
