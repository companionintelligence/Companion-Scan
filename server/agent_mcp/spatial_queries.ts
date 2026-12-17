import { lowestConfidence, pageOf, weakestBasis, type Figure } from './answer_contract.ts'
import { kindOf } from './place_facts.ts'
import {
  boxGap,
  distance,
  edges,
  inside,
  lengthValue,
  pointSegmentDistance,
  segmentGap,
  xz,
  type Point,
  type Segment,
} from './spatial_geometry.ts'
import {
  boundaryFacts,
  findThing,
  objectFacts,
  roomFacts,
  type Boundary,
  type SpatialFrame,
  type SpatialObject,
} from './spatial_map.ts'
import { unknown } from './spatial_planning.ts'

const label = (item: SpatialObject) => ({ id: item.object.id, label: item.object.label, lastSeen: item.last })
const observed = (item: SpatialObject) =>
  item.object.observations.length ? item.object.observations.slice(-1) : item.object.position.evidence
const center = (item: SpatialObject) => item.box?.center ?? item.object.position.value
const basis = (item: SpatialObject) => (item.box ? (item.box.measured ? 'measured' : 'estimated') : item.object.position.basis)

function between(frame: SpatialFrame, a: SpatialObject, b: SpatialObject) {
  const p = center(a),
    q = center(b)
  const source = weakestBasis([basis(a), basis(b)])
  const confidence =
    a.object.needsReview || b.object.needsReview || source !== 'measured'
      ? 'low'
      : lowestConfidence([a.object.position.confidence, b.object.position.confidence, 'medium'])
  const len = (v: number) => lengthValue(frame.units, v, source, 'spatial-distance', [...observed(a), ...observed(b)], confidence)
  return {
    other: label(b),
    centreDistance: len(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)),
    gap: a.box && b.box ? len(boxGap(a.box, b.box)) : null,
  }
}

function wallDistance(frame: SpatialFrame, a: SpatialObject, wall: Boundary) {
  const gap = a.box
    ? Math.min(...edges(a.box.polygon).map((e) => segmentGap(e, wall.edge)))
    : pointSegmentDistance(xz(center(a)), wall.edge)
  const source = weakestBasis([basis(a), wall.basis])
  return lengthValue(
    frame.units,
    gap,
    source,
    'spatial-distance',
    [...observed(a), wall.scan],
    a.object.needsReview || source !== 'measured' ? 'low' : 'medium',
  )
}

const unresolved = 'No unique positioned match in this frame. Use an ID from get_spatial_map, or search_sightings for photo evidence.'
const distanceNote =
  'Uses the most recent visible observations. Without two measured boxes a centre distance can refer to surface points. It is not a clearance.'

export function measured(frame: SpatialFrame, kind: 'between' | 'size' | 'room', object?: string, other?: string, room?: string) {
  if (kind === 'room') {
    const r = selectRoom(frame, room)
    return r
      ? { status: 'available', room: roomFacts(frame, r), notes: ['Perimeter follows the measured or reconstructed outline.'] }
      : unknown('Select a single mapped room ID. An Area or a camera path alone has no verified boundary.')
  }
  const a = object ? findThing(frame, object) : null
  if (!a) return unknown(unresolved)
  if (kind === 'size') {
    const item = objectFacts(frame, a)
    return item.size
      ? { status: 'available', object: item, notes: ['A vision model size is a guess.'] }
      : unknown('No size or measured box was recorded for this object.')
  }
  if (!other) return unknown('Choose another positioned object, wall, door or window.')
  const b = findThing(frame, other)
  if (b && b !== a) return { status: 'available', object: objectFacts(frame, a), between: between(frame, a, b), notes: [distanceNote] }
  const wall =
    frame.boundaries.find((w) => w.id === other) ??
    frame.boundaries
      .filter((w) => w.kind === other && w.scan === a.last.scan)
      .sort((u, v) => wallDistance(frame, a, u).value - wallDistance(frame, a, v).value)[0]
  if (!wall) return unknown(unresolved)
  return {
    status: 'available',
    object: objectFacts(frame, a),
    boundary: boundaryFacts(frame, wall),
    horizontalDistance: wallDistance(frame, a, wall),
    notes: ['Horizontal distance to the projected segment from the box edge or, without a box, the recorded point.'],
  }
}

export function selectRoom(frame: SpatialFrame, ref?: string) {
  const matches = ref ? frame.rooms.filter((r) => r.id === ref || r.area?.name.toLowerCase() === ref.toLowerCase()) : frame.rooms
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Both endpoints must lie near one finite side of the outline. Reuse the route
 * query's 10 cm wall margin and floor_plan.ts's 15 cm / 15° opening limits.
 * Require actual overlap along that side too: a segment beyond a corner, or a
 * short perpendicular stub near it, cannot establish room membership.
 */
function outlineDeviation(boundary: Boundary, side: Segment, session: boolean): number | null {
  const [a, b] = boundary.edge
  const [p, q] = side
  const dx = q[0] - p[0],
    dz = q[1] - p[1]
  const project = ([x, z]: Point) => (x - p[0]) * dx + (z - p[1]) * dz
  const first = project(a),
    last = project(b)
  if (Math.max(first, last) <= 0 || Math.min(first, last) >= dx * dx + dz * dz) return null
  if (Math.abs(first - last) < Math.cos(Math.PI / 12) * distance(a, b) * distance(p, q)) return null
  const gap = Math.max(pointSegmentDistance(a, side), pointSegmentDistance(b, side))
  // Session units have no metric tolerance. Only allow roundoff.
  const threshold = session ? 1e-6 : boundary.kind === 'wall' ? 0.1 : 0.15
  return gap <= threshold ? gap : null
}

export function roomBoundaries(frame: SpatialFrame, ref?: string, offset = 0, limit = 25) {
  const room = selectRoom(frame, ref)
  if (!room) return unknown('Select a single mapped room ID from get_spatial_map.')
  const sides = edges(room.polygon)
  const neighbours = frame.rooms.filter((r) => r !== room && r.scan === room.scan).flatMap((r) => edges(r.polygon))
  const records = frame.boundaries.filter((b) => b.scan === room.scan)
  // The same CPU ceiling as spatial_planning.ts. Fail the whole query before dropping any competing rooms.
  if ((sides.length + neighbours.length) * records.length > 8_000_000)
    return unknown('Split the large floor plan into smaller scans before querying its boundaries.')
  const segments = []
  for (const boundary of records) {
    const gap = (side: Segment) => outlineDeviation(boundary, side, frame.units === 'session')
    const matches = sides.map(gap)
    const index = matches.findIndex((value) => value !== null)
    if (index < 0 || matches.some((value, i) => i !== index && value !== null)) continue
    // Never assign a shared wall or opening to one room by iteration order.
    if (neighbours.some((side) => gap(side) !== null)) continue
    segments.push({
      ...boundaryFacts(frame, boundary),
      outlineEdge: index,
      outlineDeviation: lengthValue(frame.units, matches[index]!, 'estimated', 'floor-plan', [room.scan], 'low'),
      measurementUncertainty: null,
    })
  }
  if (!segments.length) return unknown('No wall or opening matched only this room. Inspect the scan and room outline.')
  const listed = pageOf(segments, offset, limit, 24_000)
  return {
    status: 'estimated',
    room: roomFacts(frame, room),
    segments: listed,
    nextOffset: offset + listed.length < segments.length ? offset + listed.length : null,
    notes: [
      'Room membership is inferred from the same scan. Shared, ambiguous and unmatched segments are omitted. Missing records do not prove an absence.',
      'Endpoints use floor coordinates X and Z. outlineEdge starts at zero in room.outline and wraps to the first point.',
      'outlineDeviation is the larger endpoint distance to that edge. Sensor uncertainty is unknown.',
    ],
  }
}

export function near(frame: SpatialFrame, ref: string, radiusM?: number, limit = 10) {
  if (radiusM !== undefined && frame.units === 'session')
    return unknown('The scale is unknown. Omit radiusM to compare nearest observations within this frame.')
  const a = findThing(frame, ref)
  if (!a) return unknown(unresolved)
  const radius = radiusM ?? (frame.units === 'session' ? Infinity : 1)
  const items = frame.objects.filter((b) => b !== a).map((b) => between(frame, a, b))
  const metric = (b: (typeof items)[number]) => (b.gap ?? b.centreDistance).value
  const neighbors = items.filter((b) => metric(b) <= radius).sort((b, c) => metric(b) - metric(c))
  return {
    status: 'available',
    object: objectFacts(frame, a),
    neighbors: neighbors.slice(0, limit),
    omitted: Math.max(0, neighbors.length - limit),
    notes: [distanceNote, 'Proximity ignores intervening walls. It does not imply a direct path.'],
  }
}

export const relations = ['on', 'under', 'inside_box', 'next_to', 'against_wall', 'in_room', 'reaches_ceiling'] as const
const surfaces = new Set([
  'table',
  'desk',
  'shelf',
  'counter',
  'bed',
  'bench',
  'cabinet',
  'chair',
  'sofa',
  'couch',
  'stool',
  'nightstand',
  'dresser',
])
type Relation = { relation: (typeof relations)[number]; id: string; label: string; gap?: Figure; evidence: string[] }

/** Spatial relations are hypotheses about boxes and plane boundaries, never verified physical contact. */
export function relationsOf(frame: SpatialFrame, ref: string, other?: string) {
  const a = findThing(frame, ref)
  if (!a) return unknown(unresolved)
  const matches: Relation[] = []
  if (a.room && !other)
    matches.push({ relation: 'in_room', id: a.room.id, label: 'mapped room', evidence: [...observed(a), a.room.scan] })
  if (a.box && frame.units !== 'session' && !a.object.needsReview) {
    const box = a.box
    const allowed = box.measured ? 0.05 : 0.15
    const b = other ? findThing(frame, other) : null
    if (other && !b) return unknown(unresolved)
    for (const target of b ? [b] : frame.objects) {
      const t = target.box
      if (target === a || !t || target.object.needsReview || target.last.scan !== a.last.scan) continue
      const gap = between(frame, a, target).gap!
      const add = (relation: Relation['relation']) =>
        matches.push({ relation, id: target.object.id, label: target.object.label, gap, evidence: gap.evidence })
      const tolerance = t.measured ? allowed : 0.15
      const inFootprint = inside(xz(box.center), t.polygon)
      if (inFootprint && Math.abs(box.bottom - t.top) <= tolerance && surfaces.has(kindOf(target.object))) add('on')
      else if (inFootprint && box.top < t.top - 0.05 && ['table', 'desk', 'bench'].includes(kindOf(target.object))) add('under')
      else if (box.bottom >= t.bottom && box.top <= t.top && box.polygon.every((p) => inside(p, t.polygon))) add('inside_box')
      else if (!inFootprint && gap.value <= 0.5 && Math.max(box.bottom, t.bottom) < Math.min(box.top, t.top)) add('next_to')
    }
    if (!other) {
      const r = a.room
      if (r && r.floorY !== null && r.height !== null && Math.abs(box.top - r.floorY - r.height) <= 0.1) {
        matches.push({ relation: 'reaches_ceiling', id: r.id, label: 'ceiling', evidence: [...observed(a), r.scan] })
      }
      for (const wall of frame.boundaries) {
        if (wall.kind !== 'wall' || wall.scan !== a.last.scan) continue
        const gap = wallDistance(frame, a, wall)
        if (gap.value > 0.15) continue
        // Require an actual side near this wall rather than just one corner.
        if (!edges(box.polygon).some((edge) => edge.every((p) => pointSegmentDistance(p, wall.edge) <= 0.15))) continue
        matches.push({ relation: 'against_wall', id: wall.id, label: 'wall', gap, evidence: gap.evidence })
      }
    }
  }
  return {
    status: matches.length ? 'estimated' : 'unknown',
    object: objectFacts(frame, a),
    relations: matches.slice(0, 50),
    omitted: Math.max(0, matches.length - 50),
    notes: [
      'Room membership tests the projected centre. Other relations need reliable boxes seen together. Overlap or contact in a model does not prove physical support or containment.',
    ],
  }
}
