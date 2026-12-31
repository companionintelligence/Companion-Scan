/** Read-only, per-request graph. Geometry may be compared within a frame only. */
import { frameTagRevision } from '../../src/shared/quest-frame-tags.ts'
import { cleanPolygon, isFiniteVec3, polygonArea } from '../../src/ar/scene-geometry.ts'
import { identityMatrix, transformPoint } from '../../src/world/geo.ts'
import type { FloorPlanFile, PlaceArea, WorldProject } from '../../src/world/types.ts'
import { buildScenePlan, hasQuestFloorExtent, scenePlanSource } from '../floor_plan.ts'
import { scanTakesPartInThingMatching } from '../thing_match.ts'
import { areaFigure, figure, newestIds, round, type Basis, type Figure } from './answer_contract.ts'
import {
  frameUnits,
  lengthFigure,
  objectsCalled,
  placeObjects,
  type FrameUnits,
  type PlaceObject,
  type ScanInput,
} from './place_facts.ts'
import { areaRef, placeIndex, scanArea, type AreaRef, type LastSeen } from './place_queries.ts'
import {
  distance,
  edges,
  inside,
  lengthValue,
  levelBox,
  validOutline,
  xz,
  type Point,
  type Segment,
  type SpatialBox,
} from './spatial_geometry.ts'

export interface Boundary {
  id: string
  kind: 'wall' | 'door' | 'window'
  edge: Segment
  /** Signed distance from floor to the boundary bottom in frame units. */
  floorOffset?: number | null
  height: number | null
  basis: Basis
  scan: string
}
export interface Room {
  id: string
  scan: string
  area: AreaRef | null
  polygon: Point[]
  floorY: number | null
  height: number | null
  source: 'floor-plan' | 'scene-planes'
  basis: Basis
  cameraTooLow: boolean
}
export interface SpatialObject {
  object: PlaceObject
  box: SpatialBox | null
  last: LastSeen
  area: AreaRef | null
  room: Room | null
}
export interface SpatialFrame {
  id: string
  units: FrameUnits
  scans: ScanInput[]
  rooms: Room[]
  boundaries: Boundary[]
  objects: SpatialObject[]
  issues: Set<string>
  reviewedTargets: ReadonlySet<string>
}
export interface SpatialMap {
  frames: SpatialFrame[]
  notes: string[]
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 100_000
const positive = (v: unknown): v is number => finite(v) && v > 0

/** A planar projection is meaningful only for a y-up, rigid, uniformly scaled transform. */
function yScale(m: number[]): number | null {
  if (!Array.isArray(m) || m.length !== 16 || !m.every(finite) || !positive(m[5]) || m[15] !== 1) return null
  const s = m[5]!
  const epsilon = s * 1e-5
  if ([1, 3, 4, 6, 7, 9, 11].some((i) => Math.abs(m[i]!) > epsilon)) return null
  if (Math.abs(Math.hypot(m[0]!, m[2]!) - s) > epsilon || Math.abs(m[0]! - m[10]!) > epsilon || Math.abs(m[2]! + m[8]!) > epsilon)
    return null
  return s
}

function addRooms(frame: SpatialFrame, input: ScanInput, areas: readonly PlaceArea[]) {
  const { scan, floorPlan } = input
  let plan: Partial<FloorPlanFile> | undefined = floorPlan?.plan
  if (plan?.tool === 'scene-planes' && hasQuestFloorExtent(input.meta)) plan = undefined
  if (!plan?.rooms?.length) {
    const scene = scenePlanSource(input.meta)
    if (scene) plan = buildScenePlan(scene)
  }
  if (!plan || plan.frame !== 'scan' || plan.upAxis !== 'y' || plan.units === 'cloud') return
  const matrix = scanTakesPartInThingMatching(scan) ? scan.localToWorld : identityMatrix()
  const scale = yScale(matrix)
  if (scale === null) {
    frame.issues.add('This scan needs a level, rigid placement before querying its floor plan.')
    return
  }
  if (plan.poseSupport || plan.possibleMultipleLevels || input.registrationStale)
    frame.issues.add('Confirm the tracking alignment and a single floor level before planning.')
  const missing = Array.isArray(plan.missingCoverage) ? plan.missingCoverage : []
  if (missing.includes('walls') || missing.includes('floor'))
    frame.issues.add('Rescan the missing room boundaries and floor before planning.')
  if (plan.units !== 'm' && plan.units !== 'm-estimated') frame.units = 'session'
  if (plan.units === 'm-estimated' && frame.units === 'm') frame.units = 'm-estimated'
  const toFrame = (u: number, v: number): Point => xz(transformPoint(matrix, { x: u, y: 0, z: -v }))
  const floorY = finite(plan.floorZ) ? plan.floorZ * scale + matrix[13]! : null
  const ceilingHeight =
    finite(plan.floorZ) && finite(plan.ceilingZ) && !missing.includes('ceiling') ? plan.ceilingZ - plan.floorZ : null
  const area = scanArea(input, areas)
  const measured = plan.tool === 'scene-planes'
  const rooms = Array.isArray(plan.rooms) ? plan.rooms : []
  if (rooms.length > 100 || (plan.walls?.length ?? 0) > 512 || (plan.openings?.length ?? 0) > 256) {
    frame.issues.add('Split the large floor plan into smaller scans for spatial queries.')
    return
  }
  if (Array.isArray(plan.objects) && plan.objects.some((o) => !o?.objectId && o?.sceneObjectId)) {
    frame.issues.add('There are scene volumes without an inventory match. Review the obstacles first.')
  }
  for (const [i, r] of rooms.entries()) {
    if (
      !Array.isArray(r?.polygon) ||
      r.polygon.length > 257 ||
      !r.polygon.every((p) => Array.isArray(p) && finite(p[0]) && finite(p[1]))
    )
      continue
    const polygon = cleanPolygon(
      r.polygon.map(([u, v]) => toFrame(u, v)),
      257,
    )
    if (!validOutline(polygon)) {
      frame.issues.add('Recheck the open or invalid room outline.')
      continue
    }
    if (r.meshFit?.rescanEdge !== undefined) frame.issues.add('Rescan the unverified edge of the room before planning.')
    frame.rooms.push({
      id: `${scan.scanId}:room:${i + 1}`,
      scan: scan.scanId,
      area: area ? areaRef(area) : null,
      polygon,
      floorY,
      height: positive(ceilingHeight) ? ceilingHeight * scale : null,
      source: measured ? 'scene-planes' : 'floor-plan',
      basis: measured && r.method === 'scene-plane' ? 'measured' : 'estimated',
      cameraTooLow: finite(input.minimumCameraY) && finite(plan.floorZ) && input.minimumCameraY < plan.floorZ + 0.5,
    })
  }
  for (const [kind, lines] of [
    ['wall', plan.walls],
    ['opening', plan.openings],
  ] as const) {
    if (!Array.isArray(lines)) continue
    for (const [i, line] of lines.entries()) {
      if (!line || ![line.x1, line.y1, line.x2, line.y2].every(finite)) {
        frame.issues.add('Some boundary segments are missing coordinates.')
        continue
      }
      const name = kind === 'wall' ? 'wall' : 'kind' in line ? line.kind : null
      if (name !== 'wall' && name !== 'door' && name !== 'window') continue
      const edge: Segment = [toFrame(line.x1, line.y1), toFrame(line.x2, line.y2)]
      if (distance(...edge) < 0.01) continue
      const h = finite(line.bottomZ) && finite(line.topZ) ? line.topZ - line.bottomZ : null
      frame.boundaries.push({
        id: `${scan.scanId}:${name}:${i + 1}`,
        scan: scan.scanId,
        kind: name,
        edge,
        floorOffset: finite(line.bottomZ) && finite(plan.floorZ) ? (line.bottomZ - plan.floorZ) * scale : null,
        height: positive(h) ? h * scale : null,
        basis: measured && line.planeId ? 'measured' : 'estimated',
      })
    }
  }
}

export function spatialMap(world: WorldProject, inputs: ScanInput[], areas: PlaceArea[]): SpatialMap {
  // A provisional or rejected placement can still be useful as a local room.
  // Match again in scan coordinates so a transform and a stored Place Thing
  // from the disputed frame cannot leak into cross-visit measurements.
  const placed = inputs.filter((s) => scanTakesPartInThingMatching(s.scan))
  const generations = new Set(placed.map((s) => s.scan.calibrationFrameId).filter(Boolean))
  const scans = inputs.map((input) => {
    const { scan } = input
    if (
      !scanTakesPartInThingMatching(scan) ||
      (generations.size <= 1 &&
        scan.calibrationStatus === 'verified' &&
        !scan.projectTransformRejected &&
        yScale(scan.localToWorld) !== null)
    )
      return input
    return { ...input, scan: { ...scan, calibrationOutsidePlaceFrame: true as const, localToWorld: identityMatrix() } }
  })
  // Hidden/deleted proposals stay hidden, even if no inventory row remains.
  const reviewedTargets = new Set((world.editPatches ?? []).filter((p) => p.scope === 'object' && p.create).map((p) => p.targetId))
  const byId = new Map<string, SpatialFrame>()
  const perScan = new Map<string, SpatialFrame>()
  for (const input of scans) {
    const id = scanTakesPartInThingMatching(input.scan) ? 'place' : input.scan.scanId
    const frame = byId.get(id) ?? {
      reviewedTargets,
      id,
      scans: [] as ScanInput[],
      units: 'm' as FrameUnits,
      rooms: [],
      objects: [],
      boundaries: [],
      issues: new Set<string>(),
    }
    frame.scans.push(input)
    byId.set(id, frame)
    perScan.set(input.scan.scanId, frame)
  }
  const frames = [...byId.values()]
  const index = placeIndex(scans, areas)
  const matched = placeObjects(world, scans)
  for (const frame of frames) {
    frame.units = frameUnits(frame.scans)
    for (const input of frame.scans) addRooms(frame, input, areas)
    if (frame.units !== 'm') frame.issues.add('Record a metric calibration before using clearance, fit or route estimates.')
    if (frame.scans.some((s) => matched.scansNotMatched.includes(s.scan.scanId)))
      frame.issues.add('Run object matching for the new scans first.')
    if (Object.keys(matched.unplacedSightings).length) frame.issues.add('Review unplaced observations before estimating clear space.')
  }
  for (const thing of matched.things) {
    const last = index.lastSeen(thing)
    const frame = perScan.get(last.scan)
    const { object } = thing
    if (!frame || !isFiniteVec3(object.position.value)) continue
    // A location edited after capture invalidates the old box's centre. Older boxes
    // may describe a different position after a move, so use the newest evidence only.
    const box = object.position.method === 'manual' ? null : levelBox(thing.sightings.at(-1)?.box)
    const center = box?.center ?? object.position.value
    const rooms = frame.rooms.filter(
      (r) =>
        r.scan === last.scan &&
        inside(xz(center), r.polygon) &&
        (r.floorY === null || (center.y >= r.floorY && (r.height === null || center.y <= r.floorY + r.height))),
    )
    const area = index.area(thing)
    frame.objects.push({ object, last, box, area: area ? areaRef(area) : null, room: rooms.length === 1 ? rooms[0]! : null })
  }
  const notes = [...matched.notes, ...matched.unitNotes]
  if (scans.some((s, i) => s !== inputs[i]))
    notes.unshift('Unverified or conflicting placements are shown in their scan frames. Verify alignment before comparing visits.')
  return { frames, notes }
}

const pointOf = ([x, z]: Point) => ({ x: round(x, 3), z: round(z, 3) })

export function roomFacts(frame: SpatialFrame, r: Room) {
  const { units } = frame
  const evidence = [r.scan]
  const basis = units === 'm' ? r.basis : 'estimated'
  const area = polygonArea(r.polygon)
  const confidence = basis === 'measured' ? 'medium' : 'low'
  const length = (v: number) => lengthValue(units, v, basis, 'floor-plan', evidence, confidence)
  return {
    id: r.id,
    scan: r.scan,
    filedArea: r.area,
    source: r.source,
    outline: r.polygon.map(pointOf),
    area:
      units === 'session'
        ? figure(round(area), 'session', basis, 'floor-plan', confidence, evidence)
        : areaFigure(area, basis, 'floor-plan', confidence, evidence),
    perimeter: length(edges(r.polygon).reduce((sum, edge) => sum + distance(...edge), 0)),
    ceilingHeight: r.height === null ? null : length(r.height),
  }
}

export function boundaryFacts(frame: SpatialFrame, b: Boundary) {
  const length = (v: number) => lengthValue(frame.units, v, b.basis, 'floor-plan', [b.scan], b.basis === 'measured' ? 'medium' : 'low')
  return {
    id: b.id,
    kind: b.kind,
    scan: b.scan,
    start: pointOf(b.edge[0]),
    end: pointOf(b.edge[1]),
    length: length(distance(...b.edge)),
    height: b.height === null ? null : length(b.height),
  }
}

export function objectFacts(frame: SpatialFrame, o: SpatialObject) {
  const { object, box } = o
  const evidence = newestIds(object.observations)
  const size: Figure<{ length?: number; width?: number; height?: number }> | null = box
    ? figure(
        { length: round(box.size.length, 3), width: round(box.size.width, 3), height: round(box.size.height, 3) },
        frame.units === 'session' ? 'session' : 'm',
        box.measured && frame.units === 'm' ? 'measured' : 'estimated',
        'scene-box',
        box.measured && !object.needsReview && frame.units === 'm' ? 'medium' : 'low',
        evidence.ids.slice(-1),
      )
    : frame.units === 'session'
      ? null
      : (object.size ?? null)
  return {
    id: object.id,
    label: object.label,
    labelSource: object.labelSource,
    lastSeen: o.last,
    room: o.room?.id ?? null,
    filedArea: o.area,
    position: object.position,
    size,
    boxBasis: box?.source ?? null,
    needsReview: object.needsReview,
    observations: evidence.ids,
  }
}

export function findThing(frame: SpatialFrame, ref: string) {
  const exact = frame.objects.filter((o) => o.object.id === ref)
  if (exact.length) return exact.length === 1 ? exact[0] : undefined
  const { matched } = objectsCalled(
    frame.objects.map((o) => o.object),
    ref,
  )
  return matched.length === 1 ? frame.objects.find((o) => o.object === matched[0]) : undefined
}

/** Candidate proposals are kept separate from Thing ids, object counts,
 * distance queries and planning. Apply a placement once, just as for rooms.
 * Return references to retained evidence without exposing image bytes. */
export async function photoProposals(place: string, frame: SpatialFrame) {
  const items = []
  for (const input of frame.scans) {
    const { scan, photoTags, loadPhotoCandidates } = input
    const { scanId, sessionId } = scan
    if (!sessionId || !photoTags || !loadPhotoCandidates) continue
    const placed = scanTakesPartInThingMatching(scan)
    const transform = placed ? scan.localToWorld : identityMatrix()
    const scale = yScale(transform)
    if (scale === null) continue
    const byIndex = new Map(photoTags.map((t) => [t.index, t]))
    for (const p of await loadPhotoCandidates()) {
      if (frame.reviewedTargets.has(scanId + ':user-' + p.id)) continue
      if (
        p.scanId !== scanId ||
        !p.observations.every(
          ({ frameIndex, detectionIndex }) => byIndex.get(frameIndex)?.detections[detectionIndex]?.label === p.label,
        )
      )
        continue
      const observations = await Promise.all(
        p.observations.slice(0, 12).map(async ({ frameIndex, detectionIndex }) => {
          const revision = await frameTagRevision(sessionId, byIndex.get(frameIndex)!)
          const query = new URLSearchParams({
            world: place,
            scan: scanId,
            frame: String(frameIndex),
            detection: String(detectionIndex),
            revision,
          })
          return { frameIndex, detectionIndex, path: `/viewer.html?${query}` }
        }),
      )
      const evidence = observations.map((o) => `${scanId}:${o.frameIndex}:${o.detectionIndex}`)
      const point = transformPoint(transform, p.position)
      const value = { x: round(point.x, 3), y: round(point.y, 3), z: round(point.z, 3) }
      const position = {
        ...lengthFigure(frame.units, value, 'estimated', 'photo-triangulation', 'low', evidence),
        frame: placed ? ('place' as const) : ('scan' as const),
      }
      items.push({
        frameId: frame.id,
        candidate: {
          id: p.id,
          scan: scanId,
          label: p.label,
          position,
          status: 'needs-review' as const,
          uncertainty: lengthValue(
            frame.units,
            Math.ceil(p.uncertaintyM * scale * 1000) / 1000,
            'estimated',
            'photo-triangulation',
            evidence,
            'low',
          ),
          reprojectionErrorPx: round(p.reprojectionErrorPx, 2),
          observations,
          observationsOmitted: p.observations.length - observations.length,
        },
      })
    }
  }
  return items
}
