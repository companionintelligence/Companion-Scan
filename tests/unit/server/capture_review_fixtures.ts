/**
 * Fixtures of the capture review tests. The quality verdicts come from the functions that write them on a real server,
 * so a change to a producer's shape reaches these tests.
 */
import { assessColmapQuality } from '../../../server/colmap/colmap_poses.ts'
import { assessLingBotQuality } from '../../../server/lingbot-map/lingbot_map.ts'

export const COLMAP_THRESHOLDS = { minRegistrationRatio: 0.6, minPoints3D: 100, minStationSeparationRatio: 1 }

export function colmapManifest(counts: { registeredImages: number; frameCount: number; pointCount: number }) {
  return { schemaVersion: 1, tool: 'colmap', status: 'ok', ...counts, quality: assessColmapQuality(counts, COLMAP_THRESHOLDS) }
}

export const GOOD_COLMAP = colmapManifest({ registeredImages: 32, frameCount: 32, pointCount: 9362 })
export const BAD_COLMAP = colmapManifest({ registeredImages: 3, frameCount: 17, pointCount: 1 })

export function lingBotManifest(input: { pointCount: number; frameCount: number; cloudExtent: number; cameraBaseline: number | null }) {
  const quality = assessLingBotQuality(input)
  // As the runner records it: a degenerate cloud turns the envelope to 'error'.
  return { schemaVersion: 1, tool: 'lingbot-map', status: quality.degenerate ? 'error' : 'ok', quality }
}

export const GOOD_LINGBOT = lingBotManifest({ pointCount: 2_000_000, frameCount: 16, cloudExtent: 8, cameraBaseline: 4 })
export const BAD_LINGBOT = lingBotManifest({ pointCount: 40, frameCount: 16, cloudExtent: 0.04, cameraBaseline: 4 })

export function splatManifest(reasons: string[]) {
  const degenerate = reasons.length > 0
  return {
    schemaVersion: 1,
    tool: 'brush',
    status: 'ok',
    gaussianCount: 250_000,
    quality: { gaussianCount: 250_000, degenerate, status: degenerate ? 'needs-rescan' : 'ready', reasons },
  }
}

export const GOOD_SPLAT = splatManifest([])

export const GOOD_SUMMARY = {
  coverageScore: 0.92,
  coverageText: 'Excellent',
  pointCount: 4200,
  detectionCount: 12,
  poseCount: 300,
  keyframeCount: 3,
  lowLightFrames: 0,
  driftEvents: 0,
  reflectiveWarnings: 0,
  missingAreas: 0,
  trackingLost: false,
  status: 'ready',
  recommendations: [] as string[],
  capturedAt: '2026-11-20T10:00:00.000Z',
}
