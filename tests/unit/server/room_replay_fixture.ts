import type { PlaceArea, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { compareVisits } from '../../../server/agent_mcp/compare_visits.ts'
import type { ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import { runThingCorrespondence, thingLikesForScan } from '../../../server/thing_match.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'

export function kitchen() {
  const area: PlaceArea = { areaId: 'kitchen', name: 'Kitchen', kind: 'room', parentAreaId: null }
  const matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
  const seen = (label: string, x: number, z: number) => ({
    label, worldPos: {x, y: 0.45, z}, placement: 'depth', confidence: 0.97,
  })
  const inputs: ScanInput[] = [1, 2].map(n => ({
    scan: {
      scanId: 'scan-' + n, sessionId: 'walk-' + n, filename: n + '.glb', name: 'Visit ' + n,
      projectId: 'place', areaId: area.areaId, localToWorld: matrix, calibratedLocalToWorld: matrix,
      status: 'ready', scaleKind: 'metric', calibrationMethod: 'two-point-ground',
      calibrationStatus: 'verified', calibrationFrameId: 'frame-1', capturedAt: '2026-12-0' + n + 'T09:00:00.000Z',
    } as ScanManifest,
    meta: {projectId:'place', simulated:true, address:'Private address', areaId:area.areaId,
      sessionId: 'walk-' + n, capturedAt: '2026-12-0' + n + 'T09:00:00.000Z',
      scaleKind: 'metric', calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
      calibrationFrameId: 'frame-1', projectTransform: matrix, detections:[
      seen('chair', n === 1 ? 1 : 1.4, 1), seen('table', 2, 2), seen(n === 1 ? 'lamp' : 'book', 3, 0),
    ]},
  }))
  const match = runThingCorrespondence({worldId:'kitchen-world', things:[], thingObservations:[]},
    inputs.flatMap(i => thingLikesForScan(i.scan, readSidecarDetections(i.meta['detections']))))
  const world = {
    worldId:'kitchen-world', projectId:'place', shareSlug:'kitchen', scans:inputs.map(i=>i.scan),
    localFrame:{type:'ENU_Y_UP',units:'meters',axes:{x:'east',y:'up',z:'south'}},
    editPatches:[], things:match.things, thingObservations:match.observations,
  } as unknown as WorldProject
  const pair = { earlierScan:'scan-1', laterScan:'scan-2' }
  const comparison = compareVisits(world, inputs, pair, true)
  if (!('revision' in comparison)) throw Error('Comparison unavailable')
  return {world, inputs, area, selection:{ ...pair, revision:comparison.revision }}
}
