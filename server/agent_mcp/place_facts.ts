/**
 * What an AI agent can be told about a Place: its objects, roughly how much floor it has, how many people it seats, and
 * its colours and materials. The read side of the agent MCP server (./mcp_server.ts); pure, so
 * tests/unit/server/agent_mcp_place_facts.test.ts runs it on fixtures.
 *
 * Nothing here invents a new domain record (ADR 0001). Objects are Things: the world's stored ones when thing
 * correspondence has run, and otherwise the same `runThingCorrespondence` (server/thing_match.ts) run in memory and
 * never written back, so an agent's question can never change a world. Facts are the vision model's `ObjectFacts`
 * (src/shared/object-facts.ts) as the scan sidecars carry them.
 *
 * Every figure says how it was reached and how far to trust it. A Quest or phone scan measures where objects are but
 * not walls, so a floor area from the walked path is a rough number, and the answer says so instead of rounding a
 * guess into a fact.
 *
 * Nothing here decides what may leave the server: ./mcp_server.ts passes every answer through the scan assist
 * redaction (server/assist/assist_redaction.ts) before an agent sees it.
 */
import { defaultCategoryForTag } from '../../src/shared/scene-labels.ts'
import type { ObjectFacts, ScanManifest, Thing, ThingObservation, Vec3, WorldProject } from '../../src/world/types.ts'
import { normalizeThingLabel, runThingCorrespondence, scanTakesPartInThingMatching, thingLikesForScan } from '../thing_match.ts'
import { readSidecarDetections } from '../world/sidecar_detections.ts'

export const SQFT_PER_M2 = 10.7639

/** One scan as the agent tools read it: the world's entry, its upload sidecar, and what else the server has on disk. */
export interface ScanInput {
  scan: ScanManifest
  /** The upload sidecar (`<base>.json`), or `{}` when there is none. */
  meta: Record<string, unknown>
  /** The floor-plan job's headline numbers (`<base>.floor-plan.json`), when it has run. */
  floorPlan?: { areaM2: number; roomCount: number; disclaimer?: string } | null
  /** Where the camera went, on the floor plane (x, z), in the scan's own frame. */
  cameraPath?: ReadonlyArray<{ x: number; z: number }>
}

export type PositionFrame = 'place' | 'scan'

export interface PlaceObject {
  id: string
  /** The label the object is filed under (normalizeThingLabel). */
  label: string
  /** What the vision model called this particular one, when it named it. */
  name?: string
  category: string
  /** How many times scans saw it, after sightings of one object were merged. */
  sightings: number
  scanIds: string[]
  /** Metres. In the Place frame when its scan is placed in the Place, else in its scan's own frame. */
  position: Vec3
  frame: PositionFrame
  colors: string[]
  materials: string[]
  /** The vision model's size estimate, metres. Not measured. */
  sizeM?: { length?: number; width?: number; height?: number }
}

export interface PlaceObjects {
  objects: PlaceObject[]
  /** Sightings left out because their scan had no measured position for them (placement 'fallback'), by label. */
  unplacedSightings: Record<string, number>
  /** Scans that are not in the Place frame: their objects are counted per scan, so one object seen by two of them counts twice. */
  scansOutsidePlaceFrame: string[]
  notes: string[]
}

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits

function isFiniteVec3(p: Vec3 | undefined): p is Vec3 {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
}

function sizeFromFacts(facts: ObjectFacts | undefined): PlaceObject['sizeM'] {
  if (!facts) return undefined
  const m = (mm: number | undefined) => (typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? round(mm / 1000) : undefined)
  const size: NonNullable<PlaceObject['sizeM']> = {}
  const length = m(facts.lengthMm), width = m(facts.widthMm), height = m(facts.heightMm)
  if (length) size.length = length
  if (width) size.width = width
  if (height) size.height = height
  return Object.keys(size).length > 0 ? size : undefined
}

function lowerList(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean))]
}

function toPlaceObject(thing: Thing, observations: readonly ThingObservation[], frame: PositionFrame): PlaceObject {
  const mine = observations.filter((o) => o.thingId === thing.thingId)
  const facts = thing.facts
  return {
    id: thing.thingId,
    label: thing.canonicalLabel,
    ...(facts?.name ? { name: facts.name } : {}),
    category: facts?.category || defaultCategoryForTag(thing.canonicalLabel) || 'object',
    // No free-text description: like the scan assist reads (server/assist/assist_routes.ts), a vision model's prose can
    // quote what it read in a frame, and an agent's answers go on to its model provider.
    sightings: Math.max(1, mine.length),
    scanIds: [...new Set(mine.length ? mine.map((o) => o.scanId) : [thing.firstSeenScanId, thing.lastSeenScanId])],
    position: { x: round(thing.position.x), y: round(thing.position.y), z: round(thing.position.z) },
    frame,
    colors: lowerList(facts?.colors),
    materials: lowerList(facts?.materials),
    ...(sizeFromFacts(facts) ? { sizeM: sizeFromFacts(facts) } : {}),
  }
}

/** Labels for people, not for what is in a Place: the scanner's own hand turns up in its frames. */
export const NOT_PLACE_CONTENTS: ReadonlySet<string> = new Set(['person', 'people', 'man', 'woman', 'child', 'hand', 'arm', 'finger', 'face'])

/**
 * The scan's sightings that have a measured position. A 'fallback' placement is a position the capture guessed when
 * nothing was hit (on the floor, at a set distance), so it is counted apart instead of being placed as an object.
 * People and hands are left out: they are not contents of the Place.
 */
function measuredSightings(meta: Record<string, unknown>, unplaced: Record<string, number>, people: { count: number }) {
  const out = []
  for (const detection of readSidecarDetections(meta['detections'])) {
    if (!isFiniteVec3(detection.worldPos)) continue
    if (NOT_PLACE_CONTENTS.has(normalizeThingLabel(detection.aiLabel || detection.label))) {
      people.count += 1
      continue
    }
    if (detection.placement === 'fallback') {
      const label = normalizeThingLabel(detection.aiLabel || detection.label) || detection.label
      unplaced[label] = (unplaced[label] ?? 0) + 1
      continue
    }
    out.push({
      label: detection.label,
      confidence: detection.confidence,
      worldPos: detection.worldPos,
      ...(detection.objectId ? { objectId: detection.objectId } : {}),
      ...(detection.aiLabel ? { aiLabel: detection.aiLabel } : {}),
      ...(detection.description ? { description: detection.description } : {}),
      ...(detection.facts ? { facts: detection.facts, factSources: detection.factSources } : {}),
    })
  }
  return out
}

/**
 * The Place's objects, one per Thing. Scans placed in the Place are matched together (the world's stored Things when it
 * has any, else the matcher in memory); each scan that is not placed is matched on its own, in its own frame.
 */
export function placeObjects(world: Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'>, scans: readonly ScanInput[]): PlaceObjects {
  const unplacedSightings: Record<string, number> = {}
  const people = { count: 0 }
  const objects: PlaceObject[] = []
  const notes: string[] = []
  const placed = scans.filter((input) => scanTakesPartInThingMatching(input.scan))
  const outside = scans.filter((input) => !scanTakesPartInThingMatching(input.scan))

  if (placed.length > 0) {
    if (world.things.length > 0) {
      objects.push(...world.things
        .filter((thing) => !NOT_PLACE_CONTENTS.has(thing.canonicalLabel))
        .map((thing) => toPlaceObject(thing, world.thingObservations, 'place')))
      for (const input of placed) measuredSightings(input.meta, unplacedSightings, people)
    } else {
      const likes = placed.flatMap((input) => thingLikesForScan(input.scan, measuredSightings(input.meta, unplacedSightings, people)))
      const result = runThingCorrespondence({ worldId: world.worldId, things: [], thingObservations: [] }, likes)
      objects.push(...result.things.map((thing) => toPlaceObject(thing, result.observations, 'place')))
    }
  }
  for (const input of outside) {
    // Its own frame: the scan's grid slot or GPS guess is not a place, so its positions stay as the capture measured them.
    const likes = thingLikesForScan({ ...input.scan, localToWorld: null }, measuredSightings(input.meta, unplacedSightings, people))
    const result = runThingCorrespondence({ worldId: world.worldId, things: [], thingObservations: [] }, likes)
    objects.push(...result.things.map((thing) => toPlaceObject(thing, result.observations, 'scan')))
  }
  if (outside.length > 1) {
    notes.push(`${outside.length} scans are not placed in this Place, so each is counted on its own: an object two of them saw is counted twice.`)
  }
  const leftOut = Object.values(unplacedSightings).reduce((sum, n) => sum + n, 0)
  if (leftOut > 0) {
    notes.push(`${leftOut} sighting${leftOut === 1 ? ' was' : 's were'} left out because the scan could not measure where ${leftOut === 1 ? 'it' : 'they'} stood.`)
  }
  if (people.count > 0) notes.push(`${people.count} sighting${people.count === 1 ? ' of a person or a hand was' : 's of people or hands were'} left out: they are not contents of the Place.`)
  if (objects.length > 0) {
    notes.push('Objects come from a small vision model run on the scan\'s frames: it sometimes names one object twice or sees one that is not there, and repeat sightings merge only within 0.75 m, so treat counts as approximate and more likely high than low.')
  }
  objects.sort((a, b) => a.label.localeCompare(b.label) || b.sightings - a.sightings)
  return { objects, unplacedSightings, scansOutsidePlaceFrame: outside.map((input) => input.scan.scanId), notes }
}

// ── Floor area ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type AreaMethod = 'floor-plan' | 'room-planes' | 'scan-footprint'

export interface ScanArea {
  scanId: string
  name: string
  areaM2: number
  method: AreaMethod
}

export interface FloorAreaEstimate {
  areaM2: number | null
  areaFt2: number | null
  method: AreaMethod | 'none'
  confidence: 'high' | 'medium' | 'low' | 'none'
  perScan: ScanArea[]
  notes: string[]
}

/** Floor planes the runtime reported (Space Setup, WebXR plane detection), summed. */
function roomPlaneArea(meta: Record<string, unknown>): number {
  const graph = meta['sceneGraph']
  if (!graph || typeof graph !== 'object') return 0
  const planes = (graph as { planes?: unknown }).planes
  if (!Array.isArray(planes)) return 0
  let area = 0
  for (const plane of planes) {
    if (!plane || typeof plane !== 'object') continue
    const p = plane as { semanticLabel?: unknown; areaM2?: unknown }
    if (p.semanticLabel === 'floor' && typeof p.areaM2 === 'number' && Number.isFinite(p.areaM2) && p.areaM2 > 0) area += p.areaM2
  }
  return area
}

/** Cell size of the footprint grid, metres. */
const FOOTPRINT_CELL_M = 0.25
/** Floor counted around the walked path: where the person stood, and an arm's length either side. */
const PATH_RADIUS_M = 1.0
/** Floor counted around an object that was placed by a depth hit. */
const OBJECT_RADIUS_M = 0.5
/** Objects further than this from the path are left out of the footprint: they are likely in a room nobody walked into. */
const OBJECT_REACH_M = 4.0

/**
 * The floor a scan saw, roughly: grid cells near the walked path, near the objects it placed by depth, and along the
 * line of sight from the path to each such object. It is no floor plan: walls are not measured, a room seen only from
 * its doorway counts partly, and furniture-free corners nobody looked at count not at all.
 */
export function scanFootprintM2(path: ReadonlyArray<{ x: number; z: number }>, objects: ReadonlyArray<{ x: number; z: number }>): number {
  if (path.length === 0) return 0
  const cells = new Set<string>()
  const mark = (x: number, z: number, radius: number) => {
    const r = Math.ceil(radius / FOOTPRINT_CELL_M)
    const cx = Math.round(x / FOOTPRINT_CELL_M), cz = Math.round(z / FOOTPRINT_CELL_M)
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) {
        if ((i * i + j * j) * FOOTPRINT_CELL_M * FOOTPRINT_CELL_M <= radius * radius) cells.add(`${cx + i},${cz + j}`)
      }
    }
  }
  for (const p of path) mark(p.x, p.z, PATH_RADIUS_M)
  for (const o of objects) {
    let nearest = path[0]!
    let best = Infinity
    for (const p of path) {
      const d = (p.x - o.x) ** 2 + (p.z - o.z) ** 2
      if (d < best) { best = d; nearest = p }
    }
    const reach = Math.sqrt(best)
    if (reach > OBJECT_REACH_M) continue
    mark(o.x, o.z, OBJECT_RADIUS_M)
    const steps = Math.ceil(reach / (FOOTPRINT_CELL_M / 2))
    for (let s = 1; s < steps; s++) mark(nearest.x + (o.x - nearest.x) * (s / steps), nearest.z + (o.z - nearest.z) * (s / steps), OBJECT_RADIUS_M)
  }
  return cells.size * FOOTPRINT_CELL_M * FOOTPRINT_CELL_M
}

function scanLabel(scan: ScanManifest): string {
  return scan.name || scan.filename
}

/**
 * How much floor the Place has. Per scan, the best source it has: a floor plan, then the runtime's floor planes, then
 * the footprint of the walk. The Place's figure is the sum only when every scan is placed in the Place and none came
 * from the footprint; otherwise scans may cover the same rooms, so it is the largest single scan, said as such.
 */
export function estimateFloorArea(scans: readonly ScanInput[]): FloorAreaEstimate {
  const perScan: ScanArea[] = []
  const notes: string[] = []
  for (const input of scans) {
    const name = scanLabel(input.scan)
    if (input.floorPlan && input.floorPlan.areaM2 > 0) {
      perScan.push({ scanId: input.scan.scanId, name, areaM2: round(input.floorPlan.areaM2, 1), method: 'floor-plan' })
      if (input.floorPlan.disclaimer) notes.push(input.floorPlan.disclaimer)
      continue
    }
    const planes = roomPlaneArea(input.meta)
    if (planes > 0) {
      perScan.push({ scanId: input.scan.scanId, name, areaM2: round(planes, 1), method: 'room-planes' })
      continue
    }
    if (input.cameraPath && input.cameraPath.length > 0) {
      const placedObjects = readSidecarDetections(input.meta['detections'])
        .filter((d) => d.placement !== 'fallback' && isFiniteVec3(d.worldPos))
        .map((d) => ({ x: d.worldPos.x, z: d.worldPos.z }))
      const area = scanFootprintM2(input.cameraPath, placedObjects)
      if (area > 0) perScan.push({ scanId: input.scan.scanId, name, areaM2: round(area, 1), method: 'scan-footprint' })
    }
  }
  if (perScan.length === 0) {
    return { areaM2: null, areaFt2: null, method: 'none', confidence: 'none', perScan, notes: ['No scan has a floor plan, floor planes or a recorded walk to measure.'] }
  }
  const allPlaced = scans.every((input) => scanTakesPartInThingMatching(input.scan))
  const anyFootprint = perScan.some((s) => s.method === 'scan-footprint')
  let chosen: { areaM2: number; method: AreaMethod }
  if (allPlaced && !anyFootprint && perScan.length > 1) {
    chosen = { areaM2: round(perScan.reduce((sum, s) => sum + s.areaM2, 0), 1), method: perScan.every((s) => s.method === 'room-planes') ? 'room-planes' : 'floor-plan' }
    notes.push(`The sum of ${perScan.length} scans placed in this Place; rooms scanned twice would count twice.`)
  } else {
    const largest = perScan.reduce((a, b) => (b.areaM2 > a.areaM2 ? b : a))
    chosen = { areaM2: largest.areaM2, method: largest.method }
    if (perScan.length > 1) notes.push(`The largest single scan ("${largest.name}"). The scans are not all placed in this Place, so they may cover the same rooms and are not added up.`)
  }
  if (chosen.method === 'scan-footprint') {
    notes.push('Rough: the floor the scan saw around the walked path and the objects it placed. Walls were not measured, so rooms only glimpsed count partly and the true area is usually larger.')
  }
  const confidence = chosen.method === 'room-planes' ? 'high' : chosen.method === 'floor-plan' ? 'medium' : 'low'
  return { areaM2: chosen.areaM2, areaFt2: Math.round(chosen.areaM2 * SQFT_PER_M2), method: chosen.method, confidence, perScan, notes }
}

// ── Seating ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Width one seated adult takes on a sofa or a bench, metres. */
export const SEAT_WIDTH_M = 0.6

interface SeatRule {
  seats: number
  /** Seats from the object's longest side, when the vision model gave one. */
  byLength?: { min: number; max: number }
}

/** What counts as seating, by filed label (normalizeThingLabel folds stools, seats and armchairs onto chair). */
const SEAT_RULES: Record<string, SeatRule> = {
  chair: { seats: 1 },
  sofa: { seats: 3, byLength: { min: 2, max: 6 } },
  bench: { seats: 2, byLength: { min: 2, max: 5 } },
  ottoman: { seats: 1 },
}

export interface SeatingLine {
  label: string
  objects: number
  seats: number
  rule: string
}

export interface SeatingEstimate {
  seats: number
  byType: SeatingLine[]
  /** Beds are not counted, but they can seat people in a pinch. */
  beds: number
  guests?: number
  enough?: boolean
  shortBy?: number
  assumptions: string[]
}

function seatsFor(rule: SeatRule, object: PlaceObject): number {
  if (!rule.byLength) return rule.seats
  const longest = Math.max(object.sizeM?.length ?? 0, object.sizeM?.width ?? 0)
  if (!(longest >= 0.8 && longest <= 6)) return rule.seats
  return Math.min(rule.byLength.max, Math.max(rule.byLength.min, Math.floor(longest / SEAT_WIDTH_M)))
}

/** How many people the Place seats, from its chairs, sofas, benches and ottomans. */
export function estimateSeating(objects: readonly PlaceObject[], guests?: number): SeatingEstimate {
  const lines = new Map<string, SeatingLine>()
  let beds = 0
  for (const object of objects) {
    if (object.label === 'bed') beds += 1
    const rule = SEAT_RULES[object.label]
    if (!rule) continue
    const line = lines.get(object.label) ?? {
      label: object.label,
      objects: 0,
      seats: 0,
      rule: rule.byLength ? `${rule.seats} each, or one per ${SEAT_WIDTH_M} m of length when its size is known` : `${rule.seats} each`,
    }
    line.objects += 1
    line.seats += seatsFor(rule, object)
    lines.set(object.label, line)
  }
  const byType = [...lines.values()].sort((a, b) => b.seats - a.seats)
  const seats = byType.reduce((sum, line) => sum + line.seats, 0)
  const assumptions = [
    'Counts seating objects the scans found after merging repeat sightings; furniture the scan never saw is missing, and one object seen by two unplaced scans counts twice.',
    `A sofa seats one adult per ${SEAT_WIDTH_M} m of its length when the vision model estimated its size, else 3; a bench likewise, else 2.`,
    'Beds, the floor and standing room are not counted.',
  ]
  const result: SeatingEstimate = { seats, byType, beds, assumptions }
  if (guests !== undefined && Number.isFinite(guests) && guests > 0) {
    result.guests = Math.round(guests)
    result.enough = seats >= result.guests
    if (!result.enough) result.shortBy = result.guests - seats
  }
  return result
}

// ── Colours and materials ──────────────────────────────────────────────────────────────────────────────────────────

export interface CountedValue {
  value: string
  objects: number
  examples: string[]
}

function countValues(objects: readonly PlaceObject[], pick: (o: PlaceObject) => readonly string[]): CountedValue[] {
  const byValue = new Map<string, { objects: number; examples: Set<string> }>()
  for (const object of objects) {
    for (const value of pick(object)) {
      const entry = byValue.get(value) ?? { objects: 0, examples: new Set<string>() }
      entry.objects += 1
      if (entry.examples.size < 6) entry.examples.add(object.name || object.label)
      byValue.set(value, entry)
    }
  }
  return [...byValue.entries()]
    .map(([value, entry]) => ({ value, objects: entry.objects, examples: [...entry.examples] }))
    .sort((a, b) => b.objects - a.objects || a.value.localeCompare(b.value))
}

/** Object colours as the vision model named them, overall and per category. */
export function objectColors(objects: readonly PlaceObject[]): { overall: CountedValue[]; byCategory: Record<string, CountedValue[]> } {
  const byCategory: Record<string, CountedValue[]> = {}
  for (const category of new Set(objects.map((o) => o.category))) {
    byCategory[category] = countValues(objects.filter((o) => o.category === category), (o) => o.colors).slice(0, 8)
  }
  return { overall: countValues(objects, (o) => o.colors).slice(0, 12), byCategory }
}

/** Object materials as the vision model named them, with the objects made of each. */
export function objectMaterials(objects: readonly PlaceObject[]): CountedValue[] {
  return countValues(objects, (o) => o.materials)
}

export interface ColorSwatch {
  name: string
  hex: string
  /** Share of the sampled pixels, 0 to 1. */
  share: number
}

const NAMED_COLORS: ReadonlyArray<[string, number, number, number]> = [
  ['white', 245, 245, 245], ['off-white', 232, 226, 212], ['cream', 240, 228, 196], ['beige', 214, 196, 160],
  ['tan', 196, 160, 116], ['light brown', 166, 123, 84], ['brown', 120, 80, 50], ['dark brown', 70, 45, 30],
  ['black', 20, 20, 20], ['charcoal', 55, 55, 58], ['dark grey', 90, 90, 92], ['grey', 140, 140, 140],
  ['light grey', 195, 195, 195], ['red', 190, 40, 40], ['dark red', 120, 25, 30], ['orange', 225, 130, 40],
  ['amber', 200, 150, 60], ['yellow', 230, 210, 70], ['olive', 120, 120, 50], ['green', 70, 140, 70],
  ['dark green', 35, 80, 45], ['teal', 40, 130, 130], ['light blue', 150, 190, 225], ['blue', 50, 90, 180],
  ['navy', 30, 40, 90], ['purple', 120, 70, 150], ['pink', 225, 150, 170], ['gold', 190, 160, 80],
]

/** The nearest everyday colour name for an sRGB colour. */
export function colorName(r: number, g: number, b: number): string {
  let best = NAMED_COLORS[0]!
  let bestD = Infinity
  for (const named of NAMED_COLORS) {
    // A weighted RGB distance ("redmean"): cheap and closer to what eyes see than plain RGB.
    const rm = (r + named[1]) / 2
    const d = (2 + rm / 256) * (r - named[1]) ** 2 + 4 * (g - named[2]) ** 2 + (2 + (255 - rm) / 256) * (b - named[3]) ** 2
    if (d < bestD) { bestD = d; best = named }
  }
  return best[0]
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')

/** The brightness a frame's bright end is lifted to (of 255), and the most it is lifted by. */
const TARGET_BRIGHT = 215
const MAX_GAIN = 3

/**
 * One frame's pixels brightened so its brightest tenth reaches TARGET_BRIGHT, at most MAX_GAIN times: a room filmed at
 * night under warm lamps otherwise reads as brown and black. Lifts all three channels alike, and never so far that the
 * brightest tenth's strongest channel clips, so hues keep. Never darkens a frame. Returns a new array.
 */
export function brightenFrame(rgb: Uint8Array): Uint8Array {
  const n = Math.floor(rgb.length / 3)
  if (n === 0) return new Uint8Array(0)
  const luma = new Float32Array(n)
  const peak = new Float32Array(n)
  for (let p = 0; p < n; p++) {
    const r = rgb[p * 3]!, g = rgb[p * 3 + 1]!, b = rgb[p * 3 + 2]!
    luma[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b
    peak[p] = Math.max(r, g, b)
  }
  const at90 = (values: Float32Array) => Float32Array.from(values).sort()[Math.min(n - 1, Math.floor(n * 0.9))]!
  const bright = at90(luma)
  const ceiling = at90(peak)
  const gain = bright > 1 && ceiling > 1 ? Math.min(MAX_GAIN, 255 / ceiling, Math.max(1, TARGET_BRIGHT / bright)) : 1
  const out = new Uint8Array(n * 3)
  for (let i = 0; i < n * 3; i++) out[i] = Math.min(255, Math.round(rgb[i]! * gain))
  return out
}

/**
 * The main colours of a set of pixels (RGB triples), by k-means with a fixed start, so the same frames always give the
 * same answer. Neighbouring clusters with the same name are merged. Camera frames of a room are mostly wall, floor and
 * ceiling, so this is the room's palette rather than any one object's.
 */
export function dominantColors(rgb: Uint8Array, k = 6, iterations = 12): ColorSwatch[] {
  const n = Math.floor(rgb.length / 3)
  if (n === 0) return []
  k = Math.min(k, n)
  const centers: number[][] = []
  for (let c = 0; c < k; c++) {
    const i = Math.floor(((c + 0.5) / k) * n) * 3
    centers.push([rgb[i]!, rgb[i + 1]!, rgb[i + 2]!])
  }
  const assign = new Int32Array(n)
  for (let it = 0; it < iterations; it++) {
    const sums = centers.map(() => [0, 0, 0, 0])
    for (let p = 0; p < n; p++) {
      const r = rgb[p * 3]!, g = rgb[p * 3 + 1]!, b = rgb[p * 3 + 2]!
      let best = 0, bestD = Infinity
      for (let c = 0; c < k; c++) {
        const cc = centers[c]!
        const d = (r - cc[0]!) ** 2 + (g - cc[1]!) ** 2 + (b - cc[2]!) ** 2
        if (d < bestD) { bestD = d; best = c }
      }
      assign[p] = best
      const s = sums[best]!
      s[0]! += r; s[1]! += g; s[2]! += b; s[3]! += 1
    }
    for (let c = 0; c < k; c++) {
      const s = sums[c]!
      if (s[3]! > 0) centers[c] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]
    }
  }
  const counts = new Array(k).fill(0)
  for (let p = 0; p < n; p++) counts[assign[p]!] += 1
  const byName = new Map<string, { share: number; r: number; g: number; b: number }>()
  centers.forEach((c, i) => {
    const share = counts[i] / n
    if (share === 0) return
    const name = colorName(c[0]!, c[1]!, c[2]!)
    const e = byName.get(name) ?? { share: 0, r: 0, g: 0, b: 0 }
    e.r = (e.r * e.share + c[0]! * share) / (e.share + share)
    e.g = (e.g * e.share + c[1]! * share) / (e.share + share)
    e.b = (e.b * e.share + c[2]! * share) / (e.share + share)
    e.share += share
    byName.set(name, e)
  })
  return [...byName.entries()]
    .map(([name, e]) => ({ name, hex: `#${hex2(e.r)}${hex2(e.g)}${hex2(e.b)}`, share: round(e.share, 3) }))
    .sort((a, b) => b.share - a.share)
}

/** A short inventory: how many objects of each label, most first. */
export function labelCounts(objects: readonly PlaceObject[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>()
  for (const object of objects) counts.set(object.label, (counts.get(object.label) ?? 0) + 1)
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/** Objects matching every filter given: label (filed or named), category, material and colour, each a case-insensitive substring. */
export function filterObjects(
  objects: readonly PlaceObject[],
  filter: { label?: string; category?: string; material?: string; color?: string },
): PlaceObject[] {
  const has = (value: string | undefined, needle: string | undefined) => !needle || (value ?? '').toLowerCase().includes(needle.trim().toLowerCase())
  return objects.filter((o) =>
    (has(o.label, filter.label) || has(o.name, filter.label))
    && has(o.category, filter.category)
    && (!filter.material || o.materials.some((m) => has(m, filter.material)))
    && (!filter.color || o.colors.some((c) => has(c, filter.color))))
}
