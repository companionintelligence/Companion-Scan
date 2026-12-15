/** Drawn object centres and localized cameras use exactly the placement and Earth frame of the selected scan. */
import { scanEarthPose, sceneEarthFrame, sceneToEarth } from './scan-geo.ts'
import { accuracyAt, placeGeorefVersion } from './georef.ts'
import { transformPoint } from './geo.ts'
import { scaleKindOfScan } from './scale-mode.ts'
import type { WorldProject, ScanManifest, Vec3 } from './types.ts'

export function objectEarthFrame(world: WorldProject, scan: ScanManifest) {
  if (scan.placementStale || scaleKindOfScan(scan) === 'arbitrary') return null
  const source = scanEarthPose(world, scan)
  const frame = sceneEarthFrame(world)
  if (!frame.ok || !source.ok) return null
  if (scan.geoOutlier && !source.anchorHeld) return null
  if (
    source.pose.source === 'georeference' &&
    (scan.calibrationOutsidePlaceFrame ||
      (scan.calibrationFrameId &&
        world.georeference?.anchorRef &&
        scan.calibrationFrameId !== world.georeference.anchorRef))
  )
    return null
  const matrix = scan.localToWorld
  const [a, b, c, , d, e, f, , g, h, i] = matrix
  if (!(a! * (e! * i! - f! * h!) - d! * (b! * i! - c! * h!) + g! * (b! * f! - c! * e!) > 0)) return null
  const atScene = (point: Vec3) => {
    const position = sceneToEarth(frame.frame, point)
    const accuracy =
      world.georeference && (source.pose.source === 'georeference' || source.pose.source === 'hand-placed')
        ? accuracyAt(world.georeference, Math.hypot(point.x, point.z))
        : source.pose.accuracyM
    return {
      ...position,
      crs: 'WGS84',
      placementSource: source.pose.source,
      georefVersion: placeGeorefVersion(world),
      placementAccuracyM: accuracy === null ? null : Math.max(source.pose.accuracyM ?? 0, accuracy),
      registered: source.pose.registered,
      approximate:
        !world.georeference?.confirmedAt ||
        source.pose.source === 'gps-compass' ||
        world.georeference.source === 'gps-compass' ||
        scaleKindOfScan(scan) === 'estimated-metric',
    }
  }
  return { frame: frame.frame, atScene, atScan: (p: Vec3) => atScene(transformPoint(matrix, p)) }
}
