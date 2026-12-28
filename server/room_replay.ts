/** Evidence shared by the editor's review and the two explicit Memory deliveries. */
import { createHash } from 'node:crypto'
import type { PlaceArea, WorldProject } from '../src/world/types.ts'
import { z } from 'zod'
import { ellipsoidalHeightM, isConfirmedGeoreference, placeGeorefVersion, readStoredGeoreference,
  PLACEMENT_MAX_BEARING_SPREAD_DEG, PLACEMENT_MAX_FIX_ACCURACY_M } from '../src/world/georef.ts'
import { sameMatrix } from '../src/world/scan-hand-placement.ts'
import { placeCalibratedScan } from './world/world_origin.ts'
import { compareVisits, editorComparison } from './agent_mcp/compare_visits.ts'
import { measuredMemory } from './agent_mcp/nearby_memory.ts'
import { placeObjects, walkEnds, type ScanInput } from './agent_mcp/place_facts.ts'

export interface RoomVisit {
  schema: 'companion.room-visit/1'
  worldId: string
  areaId: string
  room: string
  frame: string
  axes: 'east-up-south'
  scanId: string
  sessionId: string
  revision: string
  capturedAt: string
  simulated: boolean
  origin?: { lat: number; lon: number; heightM?: number; accuracyM: number }
  objects: { thingId: string; observationId: string; label: string; position: [number, number, number] }[]
}

export interface VisitSelection {
  includeOrigin?: boolean
  earlierScan: string
  laterScan: string
  revision: string
}

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w.:-]{1,256}$/.test(id)
const validName = (name: string) => !!name?.trim() && name.length <= 160 && !/[\u0000-\u001f]|:\/\//.test(name)

// A Place can use an arbitrary baseline even though the renderer is right handed. Only
// expose cardinal placement for a confirmed registration that actually placed BOTH scans.
function registeredOrigin(world: WorldProject, inputs: ScanInput[]) {
  const checked = readStoredGeoreference(world.georeference)
  if (!checked.ok || !placeGeorefVersion(world)) return undefined
  const record = checked.georeference
  const { lat, lng, accuracyM } = record.origin
  if (!isConfirmedGeoreference(record) || !record.anchorRef || record.source === 'gps-compass' ||
      accuracyM > PLACEMENT_MAX_FIX_ACCURACY_M || record.bearingAccuracyDeg > PLACEMENT_MAX_BEARING_SPREAD_DEG ||
      lat !== world.localFrame.origin?.lat || lng !== world.localFrame.origin?.lng) return undefined
  for (const { scan, meta } of inputs) {
    const transform = meta['projectTransform']
    if (meta['simulated'] === true || scan.placementSource !== 'georeference' ||
        scan.calibrationFrameId !== record.anchorRef || !Array.isArray(transform) || transform.length !== 16 ||
        !transform.every(Number.isFinite) ||
        !sameMatrix(placeCalibratedScan(record, record.origin, transform), scan.localToWorld)) return undefined
  }
  const heightM = ellipsoidalHeightM(record)
  return { lat, lon: lng, accuracyM, ...(heightM !== null ? { heightM } : {}) }
}

/** Always use the individual observation, never the Thing's last known position.
 * Hidden or ambiguous links are withheld on both sides so they cannot look like changes. */
export function reviewedVisits(world: WorldProject, inputs: ScanInput[], areas: PlaceArea[], selection: VisitSelection) {
  const frame = world.localFrame
  if (!world.projectId || !validId(world.worldId) || frame?.units !== 'meters' || frame.axes?.x !== 'east' ||
      frame.axes.y !== 'up' || frame.axes.z !== 'south' || !world.things.length) return null
  const comparison = compareVisits(world, inputs, selection, true)
  if (!('revision' in comparison) || comparison.revision !== selection.revision) return null
  const first = inputs.find(i => i.scan.scanId === selection.earlierScan)
  const second = inputs.find(i => i.scan.scanId === selection.laterScan)
  if (!first || !second) return null
  const { areaId, calibrationFrameId } = first.scan
  if (!validId(areaId) || !validId(calibrationFrameId)) return null
  const area = areas.find(a => a.areaId === areaId && a.kind === 'room')
  if (!area || !validName(area.name)) return null
  const origin = registeredOrigin(world, [first, second])
  if (selection.includeOrigin && !origin) return null
  const ids = new Set([selection.earlierScan, selection.laterScan])
  const inventory = placeObjects(world, inputs)
  const points = measuredMemory(world.worldId, inventory, inputs, walkEnds(inputs), ids)
  const byObservation = new Map(points.map(p => [p.id, p]))
  const stored = new Map(world.things.map(t => [t.thingId, t]))
  const objects = new Map<string, RoomVisit['objects']>()
  for (const { object, sightings, hidden } of inventory.things) {
    const thing = stored.get(object.id)
    if (!thing || !validId(thing.thingId) || !validName(object.label) || thing.worldId !== world.worldId ||
        object.needsReview || hidden?.some(s => ids.has(s.scanId))) continue
    const observations = sightings.filter(s => ids.has(s.scanId))
    if (observations.some(s => {
      const point = byObservation.get(s.observationId)
      return !point || s.scanId !== point.scan || !validId(s.observationId) || point.objectId !== thing.thingId ||
        !thing.observationIds.includes(s.observationId) || s.sessionId !== point.session
    })) continue
    for (const observation of observations) {
      const point = byObservation.get(observation.observationId)!
      const list = objects.get(point.scan) ?? []
      list.push({ thingId: thing.thingId, observationId: point.id, label: object.label, position: [...point.xyz] })
      objects.set(point.scan, list)
    }
  }
  // The fingerprint distinguishes generations, map edits and coordinate conventions, without exporting a street address.
  const frameId = digest([world.worldId, world.projectId, calibrationFrameId, frame.type, frame.units, frame.axes,
    frame.origin?.lat, frame.origin?.lng, world.georefVersion ?? 0, world.georeference?.anchorRef])
  function visit({ scan, meta }: ScanInput): RoomVisit | null {
    const observed = objects.get(scan.scanId)
    if (meta['sessionId'] !== scan.sessionId || meta['capturedAt'] !== scan.capturedAt ||
        !observed?.length || observed.length > 500 || !validId(scan.sessionId) || !validId(scan.scanId) ||
        !scan.capturedAt || scan.projectId !== world.projectId || !area || !areaId ||
        new Set(observed.map(o => o.thingId)).size !== observed.length) return null
    observed.sort((a, b) => a.thingId < b.thingId ? -1 : 1)
    const value = {
      schema: 'companion.room-visit/1' as const, worldId: world.worldId, areaId, frame: frameId,
      room: area.name.trim(), axes: 'east-up-south' as const, scanId: scan.scanId, sessionId: scan.sessionId,
      ...(selection.includeOrigin ? { origin } : {}),
      capturedAt: new Date(scan.capturedAt).toISOString(), simulated: meta['simulated'] === true, objects: observed,
    }
    return { ...value, revision: digest(value) }
  }
  const earlier = visit(first), later = visit(second)
  if (!earlier || !later || earlier.simulated !== later.simulated) return null
  const before = new Set(earlier.objects.map(o => o.thingId))
  const shared = later.objects.filter(o => before.has(o.thingId)).length
  if (!shared) return null
  // Also bind the full exports being consented to. Never persist the sidecars in the job payload.
  const review = digest([earlier, later, first.scan, second.scan, first.meta, second.meta, world.editPatches, world.georeference])
  return { earlier, later, shared, review, originAccuracyM: origin?.accuracyM, pairId: digest([earlier.revision, later.revision]) }
}

export const roomReviewRequest = editorComparison.pick({ earlierScan: true, laterScan: true, revision: true })
  .required().extend({ includeOrigin: z.boolean().optional(), roomReview: z.string().regex(/^[a-f0-9]{64}$/).optional() })
