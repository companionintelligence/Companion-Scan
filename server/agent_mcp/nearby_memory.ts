/** A short-lived view over the caller's visible, reviewed Thing observations.
 * No cache survives an edit, frame replacement, selection change or grant revocation. */
import { isFiniteVec3 } from '../../src/ar/scene-geometry.ts'
import { registrationAccuracyM } from '../../src/shared/displacement.ts'
import { replayedScanPlacement, sameMatrix } from '../../src/world/scan-hand-placement.ts'
import { checkPlacementMatrix, liveScanPlacementPatches, PLACEMENT_TOLERANCE } from '../../src/world/scan-placement.ts'
import type { WorldProject } from '../../src/world/types.ts'
import { scanTakesPartInThingMatching } from '../thing_match.ts'
import { exactSpatialSearch, type SpatialRecord } from '../spatial_memory.ts'
import { lowestConfidence, round, type Confidence } from './answer_contract.ts'
import { lengthFigure, scanUnits, type PlaceObjects, type ScanInput } from './place_facts.ts'

/** Rigid translations and yaw preserve distances inside a scan, even if its Place registration
 * is out of date. A skew, resize or estimated scale must not become a measured distance. */
function locallyMetric(input: ScanInput) {
  const scan = input.scan
  const m = scan.localToWorld
  const matrix = checkPlacementMatrix(m)
  return scanTakesPartInThingMatching(scan) && scan.calibrationStatus === 'verified' && !scan.projectTransformRejected &&
    scanUnits(input) === 'm' && matrix.ok && Math.abs(matrix.scale - 1) <= PLACEMENT_TOLERANCE &&
    [1, 4, 6, 9].every(i => Math.abs(m[i]!) < 0.001) && Math.abs(m[5]! - 1) < 0.001
}

/** A valid rigid transform is insufficient across visits. It must still be the calibrated
 * placement in the active Place frame, including after move, undo and reset. */
export function comparable(input: ScanInput, world: Pick<WorldProject, 'editPatches' | 'georeference'>) {
  const { scan } = input
  if (!locallyMetric(input) || input.registrationStale || scan.placementStale || scan.geoOutlier ||
      scan.placementSource === 'grid' || scan.placementSource === 'gps-compass') return false
  const reference = world.georeference?.anchorRef
  if (reference && reference !== scan.calibrationFrameId) return false
  const patches = world.editPatches ?? []
  // A moved legacy scan without its initial placement cannot establish a return to calibration.
  if (!scan.calibratedLocalToWorld) return !liveScanPlacementPatches(patches, scan).length
  return sameMatrix(scan.localToWorld, scan.calibratedLocalToWorld) &&
    sameMatrix(replayedScanPlacement(patches, scan), scan.calibratedLocalToWorld)
}

interface MemoryPoint extends SpatialRecord {
  accuracyM: number | null
  objectId: string
  scan: string
  session: string | null
  confidence: Confidence
}

/** Only accept inventory rows produced from these same authorized inputs. Never use the
 * current object's representative position for a sighting from an earlier visit. */
export function measuredMemory(worldId: string, inventory: PlaceObjects, inputs: readonly ScanInput[],
  superseded: ReadonlyMap<string, string>, shared?: ReadonlySet<string>) {
  const scans = new Map(inputs.map(input => [input.scan.scanId, input]))
  const points: MemoryPoint[] = []
  if (scans.size !== inputs.length) return points
  const unmatched = new Set(inventory.scansNotMatched)
  const ids = new Set<string>()
  for (const { object, sightings, hidden } of inventory.things) {
    if (object.position.frame !== 'place' || object.position.method === 'manual' || object.needsReview) continue
    const count = new Map<string, number>()
    for (const s of sightings) count.set(s.scanId, 1 + (count.get(s.scanId) ?? 0))
    const concealed = new Set(hidden?.map(s => s.observationId))
    for (const s of sightings) {
      if (count.get(s.scanId) !== 1 || concealed.has(s.observationId) ||
          superseded.has(s.scanId) || unmatched.has(s.scanId) || !isFiniteVec3(s.worldPos)) continue
      const input = scans.get(s.scanId)
      if (!input || !locallyMetric(input)) continue
      const placement = inventory.placementOf(s)
      if (placement.basis !== 'measured') continue
      const { areaId, calibrationFrameId, capturedAt, sessionId } = input.scan
      const timeMs = Date.parse(capturedAt ?? '')
      if (!Number.isSafeInteger(timeMs)) continue
      // A Place can contain two unrelated rooms at identical coordinates. Older captures
      // missing a generation or a filed area can only be compared inside the same scan.
      const scope = JSON.stringify(shared?.has(s.scanId) && areaId && calibrationFrameId
        ? [worldId, 'area', areaId, calibrationFrameId] : [worldId, 'scan', s.scanId])
      if (ids.has(s.observationId)) return [] // ambiguous evidence cannot be a distance endpoint
      ids.add(s.observationId)
      points.push({ id: s.observationId, objectId: object.id, scan: s.scanId, session: sessionId, scope, timeMs,
        xyz: [s.worldPos.x, s.worldPos.y, s.worldPos.z], confidence: placement.confidence,
        accuracyM: registrationAccuracyM(input.scan) })
    }
  }
  return points
}

export function nearbySightings(points: readonly MemoryPoint[], anchor: MemoryPoint, radiusM: number,
  sinceMs = -Infinity, untilMs = Infinity) {
  const candidates = points.filter(p => p.objectId !== anchor.objectId &&
    (p.scan === anchor.scan || !anchor.session || p.session !== anchor.session))
  const byId = new Map(candidates.map(p => [p.id, p]))
  const hits = exactSpatialSearch(candidates, {
    scope: anchor.scope, xyz: anchor.xyz, radiusM, sinceMs, untilMs, limit: candidates.length,
  })
  return hits.map(hit => {
    const point = byId.get(hit.id)!
    return {
      point, distance: lengthFigure('m', round(hit.distanceM, 3), 'measured', 'spatial-distance',
        lowestConfidence([anchor.confidence, point.confidence]), [anchor.id, point.id]),
    }
  })
}
