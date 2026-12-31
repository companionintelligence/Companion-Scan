/**
 * What an AI agent can be told about a Place: its objects, roughly how much floor it has, how many people it seats, and
 * its colours and materials. The read side of the agent MCP server (./mcp_server.ts); pure, so
 * tests/unit/server/agent_mcp_place_facts.test.ts runs it on fixtures.
 *
 * Nothing here invents a new domain record (ADR 0001). Objects are Things: the world's stored ones when thing
 * correspondence has run, and otherwise the same `runThingCorrespondence` (server/thing_match.ts) run in memory and
 * never written back, so an agent's question can never change a world. Their rows come from the Place's inventory
 * (server/inventory.ts, the rows `GET /worlds/:slug/inventory` serves), so an agent sees what a person named and filed
 * them as in the editor, and not an object they deleted. Facts are the vision model's `ObjectFacts`
 * (src/shared/object-facts.ts) as the scan sidecars carry them, with a person's over them.
 *
 * Every figure is a `Figure` of the answer contract (./answer_contract.ts): a value with its unit, its basis, the method
 * that reached it, a confidence, and the ids it rests on. A Quest or phone scan measures where objects are but not
 * walls, so a floor area from the walked path is a rough number, and the figure says so instead of rounding a guess
 * into a fact.
 *
 * Ids an agent is given stay the same from one request to the next. A stored Thing keeps its own; a Thing matched in
 * memory is named from the sighting it was made from (`withStableIds`), since the matcher names new ones at random.
 *
 * Nothing here decides what may leave the server: ./mcp_server.ts passes every answer through the scan assist
 * redaction (server/assist/assist_redaction.ts) before an agent sees it.
 */
import type { QuestFrameTags } from '../../src/shared/quest-frame-tags.ts'
import { reviewedThings } from '../scene_graph/reviewed_things.ts'
import { createHash } from 'node:crypto'
import { pointInPolygon } from '../../src/ar/scene-geometry.ts'
import { defaultCategoryForTag } from '../../src/shared/scene-labels.ts'
import { earliestSighting, objectKey, resolveEdits, type ResolvedObject, type ResolvedThing } from '../../src/shared/thing_tags.ts'
import { identityMatrix, transformPoint } from '../../src/world/geo.ts'
import type { ScaleKind } from '../../src/world/scale-mode.ts'
import { shownScanName, type ScanNameAbout } from '../../src/world/scan-name.ts'
import type {
  FloorPlanFile, FloorPlanUnits, ObjectFacts, ObjectFactSources, ObjectPlacement, ScanManifest, Thing, ThingObservation, WorldProject,
} from '../../src/world/types.ts'
import { buildScenePlan, floorPlanUnitsFor, hasQuestFloorExtent, scenePlanSource } from '../floor_plan.ts'
import { buildInventory, type InventoryCategorySource, type InventoryRow, type InventoryScan } from '../inventory.ts'
import { legacyScanId } from '../scan_id.ts'
import { CORE_LABELS } from '../prompt.ts'
import {
  captureCanon, type DetectionLike, MERGE_CENTER_FRACTION, normalizeThingLabel, pruneThingsToScans, reviewOf, runThingCorrespondence, scanTakesPartInThingMatching,
  THING_MATCH_RADIUS_M, THING_ONLY_FOLDS, THING_SAME_SCAN_RADIUS_M, thingLikesForScan,
} from '../thing_match.ts'
import { readSidecarDetections } from '../world/sidecar_detections.ts'
import {
  areaFigure, type Basis, basisOfFactSource, type Confidence, type Figure, figure, oneLine, lowestConfidence, type Method,
  placementBasis, type PositionFigure, round, type SizeValue, weakestBasis,
} from './answer_contract.ts'

import type { ReviewedPhotoCandidate } from './spatial_candidates.ts'

export { SQFT_PER_M2 } from './answer_contract.ts'

/** One scan as the agent tools read it: the world's entry, its upload sidecar, and what else the server has on disk. */
export interface ScanInput {
  scan: ScanManifest
  /** Receipt and tracking summary restricted to the photos this session still retains. */
  receipts?: import('./capture_diagnostics.ts').ReceiptSummary
  /** The live Place registry no longer backs this world's calibration or map registration. */
  registrationStale?: true
  /** The upload sidecar (`<base>.json`), or `{}` when there is none. */
  meta: Record<string, unknown>
  /**
   * The floor-plan job's headline numbers (`<base>.floor-plan.json`), when it has run, with the units the plan is in.
   * `outlines` are its rooms' floor outlines as (x, z) in the scan's frame, when the plan is drawn in that frame.
   */
  floorPlan?: { areaM2: number; roomCount: number; disclaimer?: string; units?: FloorPlanUnits; outlines?: FloorOutlines; plan?: Partial<FloorPlanFile> } | null
  /** Where the camera went, on the floor plane (x, z), in the scan's own frame. */
  cameraPath?: ReadonlyArray<{ x: number; z: number }>
  /** Lowest camera centre along a path in the same coordinate frame, when recorded. */
  minimumCameraY?: number
  /** How many camera frames the scan's session keeps: get_scan_photo's `frame` runs from 0 to one less. */
  frameCount?: number
  /** Only validated detections on retained photos, never the unfiltered sidecar. */
  photoTags?: QuestFrameTags[]
  /** Loaded only for a geometry grant's explicit request to include provisional 3D centres. */
  loadPhotoCandidates?: () => Promise<ReviewedPhotoCandidate[]>
  /** What one unit of the scan's session is worth, resolved as its floor plan resolves it; absent: the manifest's. */
  scaleKind?: ScaleKind
  /**
   * The room the scan is filed in and whether a person saved its name (aboutScanName, src/world/scan-name.ts), so an answer
   * names a scan with no name of its own after its room. Absent, by what it is stored under.
   */
  nameAbout?: ScanNameAbout
}

/** Floor outlines, each a polygon of (x, z) points on the floor. */
export type FloorOutlines = ReadonlyArray<ReadonlyArray<readonly [number, number]>>

// ── units ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What one unit of a frame is worth, as the floor plan names it: a metre, the runtime's estimate of one, or neither. */
export type FrameUnits = Exclude<FloorPlanUnits, 'cloud'>
const UNITS_STRENGTH: Record<FrameUnits, number> = { session: 0, 'm-estimated': 1, m: 2 }

const scaleKindOfInput = (input: ScanInput) => input.scaleKind ?? input.scan.scaleKind
export const scanUnits = (input: ScanInput): FrameUnits => floorPlanUnitsFor(scaleKindOfInput(input))

/** A frame of several scans takes the weakest of their units. */
export const frameUnits = (inputs: readonly ScanInput[]): FrameUnits =>
  inputs.map(scanUnits).reduce<FrameUnits>((a, b) => (UNITS_STRENGTH[b] < UNITS_STRENGTH[a] ? b : a), 'm')

/** A length in a frame of these units: in metres only where they are, measured only where the metre is the runtime's. */
export function lengthFigure<V>(units: FrameUnits, value: V, basis: Basis, method: Method, confidence: Confidence, evidence: Iterable<string>): Figure<V> {
  return figure(value, units === 'session' ? 'session' : 'm', units !== 'm' && basis === 'measured' ? 'estimated' : basis, method, confidence, evidence)
}

/** An area in a frame of these units: square metres with square feet beside them, else square session units. */
function areaIn(units: FrameUnits, value: number, basis: Basis, method: Method, confidence: Confidence, evidence: Iterable<string>): Figure {
  if (units === 'session') return figure(round(value, 1), 'session', basis === 'measured' ? 'estimated' : basis, method, 'low', evidence)
  return areaFigure(value, units !== 'm' && basis === 'measured' ? 'estimated' : basis, method, confidence, evidence)
}

/** Why lengths from these scans are in session units, for an answer that gives them. */
export function sessionUnitNotes(inSession: readonly ScanInput[]): string[] {
  const note = (inputs: readonly ScanInput[], one: string, several: string) => {
    if (inputs.length === 0) return []
    const names = someNames(inputs.map((input) => scanLabel(input)))
    return [`${names} ${inputs.length === 1 ? one : several}, so lengths and areas from ${inputs.length === 1 ? 'it' : 'them'} are in session units: compare them within one frame, and do not call them metres.`]
  }
  const arbitrary = inSession.filter((input) => scaleKindOfInput(input) === 'arbitrary')
  return [
    ...note(arbitrary, 'recorded that its unit is not a metre', 'recorded that their units are not metres'),
    ...note(inSession.filter((input) => !arbitrary.includes(input)), 'records no unit known to be a metre', 'record no unit known to be a metre'),
  ]
}

export type PositionFrame = 'place' | 'scan'

export interface PlaceObject {
  id: string
  /** Published scene identity when every visible observation has the same explicit binding. */
  sceneId?: string
  /** What it is called: the name a person gave it in the editor, else the label it is filed under. */
  label: string
  /** Whose `label` is: a person's, or the scan's. */
  labelSource?: 'person' | 'scan'
  /**
   * The label it is filed under (normalizeThingLabel of the scan's label): what kind of thing it is, the same after a
   * person renames it. Counts and seats go by it. Absent, `label` is the kind.
   */
  kind?: string
  /** What the vision model called this particular one, when it named it. */
  name?: string
  /** Its Companion Memory category (a person's, else the scan's, else one its name suggests); else the room word below, else 'object'. */
  category: string
  /** Whose `category` is (server/inventory.ts); absent when none is known. */
  categorySource?: InventoryCategorySource
  /** The editor's room word for it (furniture, lighting, decor, plant…): a person's tag, else its kind's. */
  sceneCategory?: string
  /** How many times scans saw it, after sightings of one object were merged. */
  sightings: number
  /** Its sightings are spread wider than one object of its size allows (`Thing.review`): it may be several objects merged into one. */
  needsReview: boolean
  /** The ids of those sightings (thing observations), oldest first: the evidence its figures cite. */
  observations: string[]
  scanIds: string[]
  /** Where it was last seen: in the Place frame when its scan is placed in the Place, else in its scan's own frame. */
  position: PositionFigure
  colors: string[]
  materials: string[]
  /** Its size, from its facts: the vision model's estimate unless a scene box or a person gave it. */
  size?: Figure<SizeValue>
}

/** An object with what the tools that look further need: its sightings and its facts. Never sent as it is. */
export interface PlaceThing {
  object: PlaceObject
  /** Its sightings that a person has not hidden or deleted, oldest first (`byObservedAt`). */
  sightings: ThingObservation[]
  /** The ones a person did: no evidence of the object, but their walks did see it (`changesSince`). */
  hidden?: ThingObservation[]
  facts?: ObjectFacts
  factSources?: ObjectFactSources
  /**
   * What a person wrote of it, on one line. Never the vision model's words, one a person kept with Fill with AI among
   * them (see taggedAs). Not on `object`, so no agent's answer has it: only the editor's own Ask reads it (scene_agent/described.ts).
   */
  said?: string
}

export interface PlaceObjects {
  objects: PlaceObject[]
  /** The same objects, each with its sightings and facts, in the same order. */
  things: PlaceThing[]
  /** How the capture placed a sighting, as a basis (`placementBasis`). */
  placementOf(sighting: ThingObservation): ReturnType<typeof placementBasis>
  /** Sightings left out because their scan had no measured position for them (placement 'fallback'), by label. */
  unplacedSightings: Record<string, number>
  /** Scans that are not in the Place frame: their objects are counted per walk, so one object seen by two walks counts twice. */
  scansOutsidePlaceFrame: string[]
  /**
   * Placed scans with sightings that the world's stored Things do not hold yet: placed after the Understand step last
   * matched the Place's objects, so nothing they saw is in an object until it runs again. None when the matcher ran in
   * memory, which takes every placed scan.
   */
  scansNotMatched: string[]
  notes: string[]
  /** Which lengths are not metres and why, for an answer that gives positions. */
  unitNotes: string[]
}

function lowerList(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean))]
}

/** Labels for people, not for what is in a Place: the scanner's own hand turns up in its frames. */
export const NOT_PLACE_CONTENTS: ReadonlySet<string> = new Set(['person', 'people', 'man', 'woman', 'child', 'hand', 'arm', 'finger', 'face'])

/** One sidecar detection as thing correspondence files it, with how the capture placed it. */
interface Sighting {
  like: DetectionLike
  placement?: ObjectPlacement
  /** A person or a hand: not contents of the Place. */
  person: boolean
}

/**
 * A scan's sidecar detections as thing correspondence takes them: the same `DetectionLike` main.ts's stored job makes
 * of each (`detectionLikesForWorld`), so a stored observation's `targetId` finds its sighting again here, and with it how
 * the capture placed it, which no stored record keeps.
 */
function sightingsOf(scan: Parameters<typeof thingLikesForScan>[0], meta: Record<string, unknown>): Sighting[] {
  const detections = readSidecarDetections(meta['detections'])
  const likes = thingLikesForScan(scan, detections.map((d) => ({
    label: d.label,
    confidence: d.confidence,
    worldPos: d.worldPos,
    ...(d.objectId ? { objectId: d.objectId } : {}),
    ...(d.obb ? { box: d.obb } : {}),
    ...(d.placement ? { placement: d.placement } : {}),
    ...(d.aiLabel ? { aiLabel: d.aiLabel } : {}),
    ...(d.description ? { description: d.description } : {}),
    ...(d.facts ? { facts: d.facts, factSources: d.factSources } : {}),
  })))
  return likes.map((like, i) => {
    const detection = detections[i]!
    return {
      like,
      ...(detection.placement ? { placement: detection.placement } : {}),
      person: NOT_PLACE_CONTENTS.has(normalizeThingLabel(detection.aiLabel || detection.label)),
    }
  })
}

/**
 * The sightings thing matching may file as objects: those with a measured position. A 'fallback' placement is a
 * position the capture guessed when nothing was hit (on the floor, at a set distance), so it is counted apart instead,
 * unless a person has moved the object (`edited`): then it is filed where they put it. People and hands are left out:
 * they are not contents of the Place.
 */
function measuredOnly(
  sightings: readonly Sighting[],
  edited: ReadonlyMap<string, ResolvedObject>,
  unplaced: Record<string, number>,
  people: { count: number },
  seenBefore: (like: DetectionLike) => boolean,
): DetectionLike[] {
  const out: DetectionLike[] = []
  for (const sighting of sightings) {
    if (sighting.person) {
      if (!seenBefore(sighting.like)) people.count += 1
      continue
    }
    if (sighting.placement === 'fallback') {
      const put = edited.get(objectKey(sighting.like.scanId, sighting.like.targetId))?.position
      if (put) out.push({ ...sighting.like, worldPos: put })
      else if (!seenBefore(sighting.like)) {
        const label = oneLine(normalizeThingLabel(sighting.like.aiLabel || sighting.like.label) || sighting.like.label)
        unplaced[label] = (unplaced[label] ?? 0) + 1
      }
      continue
    }
    out.push(sighting.like)
  }
  return out
}

const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * A run of the matcher in memory, with ids that stay the same from one request to the next. The matcher names new
 * Things and observations at random, and a run in memory is made again for every request, so each id is replaced by
 * one made from what it stands for: an observation from its sighting (its scan and GLB node), a Thing from the sighting
 * it was first made from.
 */
function withStableIds(result: { things: Thing[]; observations: ThingObservation[] }): { things: Thing[]; observations: ThingObservation[] } {
  const taken = new Set<string>()
  const unique = (id: string) => {
    let out = id
    for (let n = 2; taken.has(out); n++) out = `${id}-${n}`
    taken.add(out)
    return out
  }
  const observationIds = new Map(result.observations.map((o) => [o.observationId, unique(`obs-${shortHash(`${o.scanId}\n${o.targetId}`)}`)]))
  const thingIds = new Map(result.things.map((t) => [t.thingId, unique(`thing-${shortHash(t.representativeTargetId)}`)]))
  return {
    things: result.things.map((t) => ({ ...t, thingId: thingIds.get(t.thingId)!, observationIds: t.observationIds.map((id) => observationIds.get(id) ?? id) })),
    observations: result.observations.map((o) => ({ ...o, observationId: observationIds.get(o.observationId)!, thingId: thingIds.get(o.thingId) ?? o.thingId })),
  }
}

/** Oldest first; within one scan, the least confident first, so the last is the best sighting of the newest scan. */
function byObservedAt(a: ThingObservation, b: ThingObservation): number {
  return (a.observedAt ?? '').localeCompare(b.observedAt ?? '')
    || (a.confidence ?? 0) - (b.confidence ?? 0)
    || a.observationId.localeCompare(b.observationId)
}

const SIZE_KEYS = [['length', 'lengthMm'], ['width', 'widthMm'], ['height', 'heightMm']] as const

/** The size its facts give, in metres, with the weakest source of its sides as the basis. */
export function sizeFigure(facts: ObjectFacts | undefined, sources: ObjectFactSources | undefined, evidence: readonly string[]): Figure<SizeValue> | undefined {
  if (!facts) return undefined
  const value: SizeValue = {}
  const bases: Basis[] = []
  for (const [side, key] of SIZE_KEYS) {
    const mm = facts[key]
    const m = typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? round(mm / 1000) : 0
    if (!m) continue
    value[side] = m
    bases.push(basisOfFactSource(sources?.[key]))
  }
  if (bases.length === 0) return undefined
  const basis = weakestBasis(bases)
  const how: { method: Method; confidence: Confidence } = basis === 'measured'
    ? { method: 'scene-box', confidence: 'high' }
    : basis === 'user' ? { method: 'entered', confidence: 'medium' } : { method: 'vision-model', confidence: 'low' }
  return figure(value, 'm', basis, how.method, how.confidence, evidence)
}

/**
 * What an inventory row (server/inventory.ts) says of an object: the name and category a person set over the scan's, what
 * kind of thing it is, and its facts with a person's over the scan's (a fact a person set has the source 'user'). No
 * free-text description or notes: like the scan assist reads (server/assist/assist_routes.ts), a vision model's prose
 * can quote what it read in a frame, and an agent's answers go on to its model provider.
 */
function taggedAs(row: InventoryRow): {
  fields: Pick<PlaceObject, 'label' | 'labelSource' | 'kind' | 'name' | 'category' | 'categorySource' | 'sceneCategory' | 'colors' | 'materials'>
  facts?: ObjectFacts
  factSources?: ObjectFactSources
} {
  const facts = row.facts ?? undefined
  const sceneCategory = row.tag ?? defaultCategoryForTag(row.kind) ?? undefined
  return {
    fields: {
      label: oneLine(row.label),
      labelSource: row.labelSource,
      kind: oneLine(row.kind),
      ...(facts?.name ? { name: oneLine(facts.name) } : {}),
      category: oneLine(row.category ?? row.categoryAsWritten ?? sceneCategory ?? 'object'),
      ...(row.categorySource ? { categorySource: row.categorySource } : {}),
      ...(sceneCategory ? { sceneCategory: oneLine(sceneCategory) } : {}),
      colors: lowerList(facts?.colors).map(oneLine),
      materials: lowerList(facts?.materials).map(oneLine),
    },
    ...(facts ? { facts } : {}),
    ...(row.factSources ? { factSources: row.factSources } : {}),
  }
}

/** The description a person wrote (InventoryRow `said`), for PlaceThing `said`. */
function saidOf(row: InventoryRow): { said?: string } {
  const said = oneLine(row.said ?? '')
  return said ? { said } : {}
}

/** An edit or a guessed position can remove evidence after matching. Use the same representative rule as pruning. */
function visibleNeedsReview({ thing, sightings, hidden }: ResolvedThing): boolean {
  if (!hidden.length && sightings.length === thing.observationIds.length) return thing.review !== undefined
  if (sightings.length < 2) return false
  const representativeTargetId = sightings.some((s) => s.targetId === thing.representativeTargetId)
    ? thing.representativeTargetId
    : earliestSighting(sightings)!.targetId
  return reviewOf({ representativeTargetId }, sightings) !== undefined
}

function toPlaceThing(
  row: InventoryRow,
  edit: ResolvedThing,
  frame: PositionFrame,
  placements: ReadonlyMap<string, ObjectPlacement | undefined>,
  units: FrameUnits,
): PlaceThing {
  const { thing, hidden } = edit
  const mine = [...edit.sightings].sort(byObservedAt)
  const ids = mine.map((o) => o.observationId)
  const { fields, facts, factSources } = taggedAs(row)
  // Where a person put it; else where it was seen last.
  const last = mine.at(-1)
  const put = edit.position
  const at = put ?? last?.worldPos ?? thing.position
  const how = placementBasis(put ? 'manual' : last ? placements.get(last.targetId) : undefined)
  const size = sizeFigure(facts, factSources, ids)
  const object: PlaceObject = {
    id: thing.thingId,
    ...fields,
    sightings: Math.max(1, mine.length),
    needsReview: visibleNeedsReview(edit),
    observations: ids,
    scanIds: [...new Set(mine.length ? mine.map((o) => o.scanId) : [thing.firstSeenScanId, thing.lastSeenScanId])],
    position: { ...lengthFigure(units, { x: round(at.x), y: round(at.y), z: round(at.z) }, how.basis, how.method, how.confidence, !put && last ? [last.observationId] : []), frame },
    ...(size ? { size } : {}),
  }
  return { object, sightings: mine, ...(hidden.length > 0 ? { hidden } : {}), ...(facts ? { facts } : {}), ...(factSources ? { factSources } : {}) }
}

/** Oldest scan first, so the matcher's first and last sightings are the first and last in time. */
const byCapturedAt = (a: ScanInput, b: ScanInput) => (a.scan.capturedAt ?? '').localeCompare(b.scan.capturedAt ?? '')

/** A scan as the inventory reads it: in the Place frame, or in its own (`scan`), with no photos. */
function inventoryScan(input: ScanInput, frame: PositionFrame): InventoryScan {
  return {
    // Its own frame: the scan's grid slot or GPS guess is not a place, so its positions stay as the capture measured them.
    scan: frame === 'scan' ? { ...input.scan, localToWorld: identityMatrix() } : input.scan,
    detections: readSidecarDetections(input.meta['detections']),
    frames: [],
  }
}

/**
 * An object a person added to the inventory. A reviewed photo proposal cites its
 * revision-bound candidate and keeps low confidence until the person moves it.
 */
function addedThing(row: InventoryRow, frame: PositionFrame, units: FrameUnits, photoIds: ReadonlyMap<string,string>): PlaceThing | null {
  if (!row.position) return null
  const { fields, facts, factSources } = taggedAs(row)
  const proposal = !row.moved ? photoIds.get(row.id) : undefined
  const how = proposal ? { basis: 'user', confidence: 'low', method: 'photo-triangulation' } as const : placementBasis('manual')
  const size = sizeFigure(facts, factSources, [])
  const { x, y, z } = row.position
  const object: PlaceObject = {
    id: row.id,
    ...fields,
    sightings: row.sightings,
    needsReview: false,
    observations: [],
    scanIds: [row.scanId],
    position: { ...lengthFigure(units, { x: round(x), y: round(y), z: round(z) }, how.basis, how.method, how.confidence, proposal ? [proposal] : []), frame },
    ...(size ? { size } : {}),
  }
  return { object, sightings: [], ...(facts ? { facts } : {}), ...(factSources ? { factSources } : {}) }
}

/** The walk whose frame an object that is not in the Place frame stands in (`placeObjects`). */
const walkFrames = new WeakMap<PlaceObject, string>()

/** Where a sighting stands, exactly as the capture measured it. */
const spotOf = (at: { x: number; y: number; z: number }) => `${at.x} ${at.y} ${at.z}`

/**
 * The autosaves a later save of the same walk holds: each one's scan id, with the id of the last save that holds it.
 *
 * A later save holds an autosave when the two are of one camera-frame session, or when more than half of the autosave's
 * sightings stand at the very same measured spot in it, which only the same records saved again do. The second is the
 * usual case: each save of a streamed walk closes its camera-frame session and opens another. The saves of one walk
 * share one frame, that of its AR run.
 */
export function walkEnds(scans: readonly ScanInput[]): Map<string, string> {
  const inOrder = scans.filter((input) => Number.isFinite(Date.parse(input.scan.capturedAt ?? ''))).sort(byCapturedAt)
  const spots = inOrder.map((input) => readSidecarDetections(input.meta['detections']).map((d) => spotOf(d.worldPos)))
  const held = spots.map((list) => new Set(list))
  const ends = new Map<string, string>()
  // Newest first, so a save that is itself held by a later one is resolved before an earlier one asks.
  for (let i = inOrder.length - 2; i >= 0; i--) {
    const { scan, meta } = inOrder[i]!
    if (meta['autoSaved'] !== true) continue
    for (let j = inOrder.length - 1; j > i; j--) {
      const later = inOrder[j]!.scan
      if ((later.capturedAt ?? '') <= (scan.capturedAt ?? '')) break
      const sameSession = !!scan.sessionId && later.sessionId === scan.sessionId
      if (!sameSession && spots[i]!.filter((spot) => held[j]!.has(spot)).length * 2 <= spots[i]!.length) continue
      ends.set(scan.scanId, ends.get(later.scanId) ?? later.scanId)
      break
    }
  }
  return ends
}

/**
 * The Place's objects, one per Thing. Scans placed in the Place are matched together (the world's stored Things when it
 * has any, else the matcher in memory). Scans that are not placed are matched a walk at a time (`walkEnds`), in the
 * walk's own frame. Either way the rows are the inventory's, so a person's names, categories and deletions in the editor
 * hold.
 */
export function placeObjects(
  world: Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'> & Partial<Pick<WorldProject, 'editPatches' | 'projectId' | 'sceneGraph'>>,
  scans: readonly ScanInput[],
): PlaceObjects {
  // Only what the Place's scans saw: a world file can still hold the sightings of a scan since deleted or filed under
  // another Place, and with them its positions, date and facts (pruneThingsToScans in server/thing_match.ts).
  const held = new Set(scans.flatMap(({ scan }) => [scan.scanId, legacyScanId(scan)]))
  const kept = pruneThingsToScans(world, held)
  world = { ...world, things: kept.things, thingObservations: kept.observations }
  const unplacedSightings: Record<string, number> = {}
  const people = { count: 0 }
  const things: PlaceThing[] = []
  const notes: string[] = []
  const placed = scans.filter((input) => scanTakesPartInThingMatching(input.scan)).sort(byCapturedAt)
  const outside = scans.filter((input) => !scanTakesPartInThingMatching(input.scan)).sort(byCapturedAt)
  const placements = new Map<string, ObjectPlacement | undefined>()
  const remember = (sightings: readonly Sighting[]) => {
    for (const s of sightings) placements.set(s.like.targetId, s.placement)
    return sightings
  }
  const scansNotMatched: string[] = []
  const editPatches = world.editPatches ?? []
  const photoIds = new Map<string, string>()
  for (const patch of editPatches) {
    if (patch.scope !== 'object' || !patch.scanId || patch.create?.placedFrom !== 'editor-photo') continue
    const prefix = patch.scanId + ':user-'
    if (patch.targetId.startsWith(prefix) && /^pc-[a-f0-9]{32}$/.test(patch.targetId.slice(prefix.length))) {
      photoIds.set(patch.targetId, patch.targetId.slice(prefix.length))
    }
  }
  const ends = walkEnds(scans)
  const walkOf = (scanId: string) => ends.get(scanId) ?? scanId
  // The saves of one walk hold the same sightings: one that is left out is counted for the first of them only.
  const inScan = new Map<string, number>()
  const inWalk = new Map<string, number>()
  const seenBefore = (like: DetectionLike) => {
    const sighting = `${walkOf(like.scanId)} ${like.aiLabel || like.label} ${spotOf(like.worldPos)}`
    const nth = (inScan.get(`${like.scanId} ${sighting}`) ?? 0) + 1
    inScan.set(`${like.scanId} ${sighting}`, nth)
    if (nth <= (inWalk.get(sighting) ?? 0)) return true
    inWalk.set(sighting, nth)
    return false
  }
  /**
   * The objects of these Things and scans as the Place's inventory has them (server/inventory.ts): with what a person set
   * in the editor, and without what they deleted, whose Thing has no row. An object a person placed by hand that no
   * Thing holds is one too.
   */
  const add = (matched: { things: readonly Thing[]; observations: readonly ThingObservation[] }, inputs: readonly ScanInput[], frame: PositionFrame) => {
    matched = reviewedThings(world.sceneGraph, matched)
    const units = frameUnits(inputs)
    const read = { projectId: world.projectId ?? null, editPatches, things: [...matched.things], thingObservations: [...matched.observations] }
    const asRead = inputs.map((input) => inventoryScan(input, frame))
    const rows = buildInventory(read, asRead, { photosPerRow: 0, byThing: true })
    const edits = resolveEdits(read, asRead.map((input) => input.scan))
    const byThing = new Map(rows.flatMap((row) => (row.thingId ? [[row.thingId, row] as const] : [])))
    for (const thing of matched.things) {
      const row = byThing.get(thing.thingId)
      if (!row) continue
      things.push({ ...toPlaceThing(row, edits.things.get(thing.thingId)!, frame, placements, units), ...saidOf(row) })
    }
    for (const row of rows) {
      const added = row.thingId === null ? addedThing(row, frame, units, photoIds) : null
      if (added) things.push({ ...added, ...saidOf(row) })
    }
  }

  /**
   * What a person did to the objects of these scans, by `objectKey`, before any matching. With `stored`, the Things the
   * world holds, a move of a Thing alone (the headset's) is its objects' too.
   */
  const editedObjects = (inputs: readonly ScanInput[], frame: PositionFrame, stored?: Pick<WorldProject, 'things' | 'thingObservations'>) =>
    resolveEdits({ ...stored, editPatches }, inputs.map((input) => inventoryScan(input, frame).scan)).objects

  if (placed.length > 0) {
    const put = editedObjects(placed, 'place', world.things.length > 0 ? world : undefined)
    const measured = placed.map((input) => ({ input, likes: measuredOnly(remember(sightingsOf(input.scan, input.meta)), put, unplacedSightings, people, seenBefore) }))
    if (world.things.length > 0) {
      // The stored job files every sighting that has a position, those the capture placed by guess too (main.ts
      // `detectionLikesForWorld`). Here a guess is counted apart, as in the run in memory below, which never sees one: its
      // observation is left out, and with it a Thing that has no other, so that no object stands where only a guess put it.
      // One a person has moved stands where they put it.
      const guessed = (o: ThingObservation) => placements.get(o.targetId) === 'fallback' && !put.get(objectKey(o.scanId, o.targetId))?.position
      const observations = world.thingObservations.filter((o) => !guessed(o))
      const guessedOnly = new Set(world.thingObservations.filter(guessed).map((o) => o.thingId))
      for (const o of observations) guessedOnly.delete(o.thingId)
      add({ things: world.things.filter((thing) => !NOT_PLACE_CONTENTS.has(thing.canonicalLabel) && !guessedOnly.has(thing.thingId)), observations }, placed, 'place')
      // A scan placed since the stored job last ran has sightings that no stored Thing holds yet.
      const matchedScans = new Set(world.thingObservations.map((o) => o.scanId))
      for (const { input, likes } of measured) if (likes.length > 0 && !matchedScans.has(input.scan.scanId)) scansNotMatched.push(input.scan.scanId)
      const unmatched = scansNotMatched.length
      if (unmatched > 0) {
        notes.push(`${unmatched} placed scan${unmatched === 1 ? ' was' : 's were'} added after this Place's objects were last matched, so ${unmatched === 1 ? 'its objects are' : 'their objects are'} not counted yet: the editor's Understand step matches them.`)
      }
    } else {
      const result = withStableIds(runThingCorrespondence({ worldId: world.worldId, things: [], thingObservations: [] }, measured.flatMap((m) => m.likes)))
      add(result, placed, 'place')
    }
  }
  // An autosave that is not placed, of a walk whose later save is placed, adds nothing to that save, once the save's
  // sightings are what the Place's objects are made of: in the stored Things when there are any, else in its sidecar.
  const filed = world.things.length > 0
    ? new Set(world.thingObservations.map((o) => o.scanId))
    : new Set(placed.filter((input) => readSidecarDetections(input.meta['detections']).length > 0).map((input) => input.scan.scanId))
  const placedIds = new Set(placed.map((input) => input.scan.scanId))
  const inPlacedSave = (scanId: string) => {
    const end = ends.get(scanId)
    return end !== undefined && placedIds.has(end) && filed.has(end)
  }
  const walks = new Map<string, ScanInput[]>()
  for (const input of outside) {
    const walk = walkOf(input.scan.scanId)
    if (!inPlacedSave(input.scan.scanId)) walks.set(walk, [...(walks.get(walk) ?? []), input])
  }
  for (const [walk, saves] of walks) {
    // Its own frame: the scan's grid slot or GPS guess is not a place, so its positions stay as the capture measured them.
    const put = editedObjects(saves, 'scan')
    const likes = saves.flatMap((input) => measuredOnly(remember(sightingsOf({ ...input.scan, localToWorld: null }, input.meta)), put, unplacedSightings, people, seenBefore))
    const result = withStableIds(runThingCorrespondence({ worldId: world.worldId, things: [], thingObservations: [] }, likes))
    const from = things.length
    add(result, saves, 'scan')
    for (const { object } of things.slice(from)) walkFrames.set(object, walk)
  }
  if (ends.size > 0) {
    notes.push(`${ends.size} autosave${ends.size === 1 ? ' was' : 's were'} saved again by a later save of the same walk, so what ${ends.size === 1 ? 'it' : 'they'} saw is counted once.`)
  }
  if (walks.size > 1 || (walks.size > 0 && placed.length > 0)) {
    const unit = [...walks.values()].every((saves) => saves.length === 1) ? 'scan' : 'walk'
    notes.push(placed.length > 0
      ? `${walks.size} ${unit}${walks.size === 1 ? ' is' : 's are'} not placed in this Place, so ${walks.size === 1 ? 'it is' : 'each is'} counted on its own, apart from the placed ones: an object seen by two of them is counted twice.`
      : `${walks.size} ${unit}s are not placed in this Place, so each is counted on its own: an object two of them saw is counted twice.`)
  }
  const leftOut = Object.values(unplacedSightings).reduce((sum, n) => sum + n, 0)
  if (leftOut > 0) {
    notes.push(`${leftOut} sighting${leftOut === 1 ? ' was' : 's were'} left out because the scan could not measure where ${leftOut === 1 ? 'it' : 'they'} stood.`)
  }
  if (things.some(t => t.object.position.method === 'photo-triangulation')) {
    notes.push('The inventory includes photo estimates approved by a person. Their position evidence identifies the proposal. No object size was inferred from it.')
  }
  if (scans.some(input => input.photoTags?.length)) {
    notes.push('These counts cover positioned objects only. Search unreviewed 2D photo tags with search_sightings. Repeated sightings can show the same item. A zero count cannot establish absence.')
  }
  if (people.count > 0) notes.push(`${people.count} sighting${people.count === 1 ? ' of a person or a hand was' : 's of people or hands were'} left out: they are not contents of the Place.`)
  if (things.length > 0) {
    notes.push(`Objects come from a small vision model run on the scan's frames: it sometimes names one object twice or sees one that is not there, so treat counts as approximate. Across scans, repeat sightings merge when their centres are within ${MERGE_CENTER_FRACTION} of their boxes' mean longest side (at least ${THING_MATCH_RADIUS_M} m for an estimated box) or their boxes overlap, and within ${THING_MATCH_RADIUS_M} m when either has no box. Within one scan, the estimated floor and the fallback radius are ${THING_SAME_SCAN_RADIUS_M} m.`)
    const review = things.filter(({ object }) => object.needsReview).length
    if (review > 0) {
      notes.push(`${review} object${review === 1 ? ' needs' : 's need'} review: ${review === 1 ? 'its sightings are' : 'their sightings are'} spread wider than ${review === 1 ? 'its' : 'their'} size allows, so ${review === 1 ? 'it may be' : 'each may be'} more than one object merged into one, and a count that includes ${review === 1 ? 'it' : 'them'} is low confidence.`)
    }
  }
  if (things.some(({ object }) => object.labelSource === 'person' || object.categorySource === 'person')) {
    notes.push('A label or category marked "person" was set by someone in the editor; it stands over what the scan said.')
  }
  // Never guess a reviewed identity by object label, spatial proximity or row order.
  if (world.sceneGraph?.bindings.length) {
    const identity = new Map<string,string | null>()
    for (const b of world.sceneGraph.bindings) {
      const target = b.objectId.startsWith(b.scanId + ':') ? b.objectId : b.scanId + ':' + b.objectId + ':lod'
      const key = JSON.stringify([b.scanId,target])
      identity.set(key,identity.has(key) ? null : b.thingId)
    }
    for (const { object, sightings } of things) {
      const ids = sightings.map(o=>identity.get(JSON.stringify([o.scanId,o.targetId])))
      if (ids[0] && ids.every(id=>id===ids[0])) object.sceneId = ids[0]
    }
  }
  things.sort((a, b) => a.object.label.localeCompare(b.object.label) || b.object.sightings - a.object.sightings || a.object.id.localeCompare(b.object.id))
  return {
    objects: things.map((thing) => thing.object),
    things,
    placementOf: (sighting) => placementBasis(placements.get(sighting.targetId)),
    unplacedSightings,
    scansOutsidePlaceFrame: outside.map((input) => input.scan.scanId),
    scansNotMatched,
    notes,
    unitNotes: [
      ...sessionUnitNotes(scans.filter((input) => scanUnits(input) === 'session')),
      ...(frameUnits(placed) === 'session' && placed.some((input) => scanUnits(input) !== 'session')
        ? ['The Place frame takes the weakest unit of its scans, so every position in it is in session units.'] : []),
    ],
  }
}

/** The frame an object was found in: the Place's, or one walk's own. */
const frameOf = (object: PlaceObject) =>
  object.position.frame === 'place' ? 'place' : `walk:${walkFrames.get(object) ?? object.scanIds[0] ?? object.id}`

/**
 * How many objects, as a figure. Its evidence is the objects' sightings. Objects from more than one frame (the Place
 * frame and a walk not placed in it, or two such walks) may be one object counted twice, so such a count is low
 * confidence. So is a count of any object that needs review: its sightings are spread wider than its size allows, so it may
 * be several objects merged into one.
 */
export function countFigure(objects: readonly PlaceObject[]): Figure {
  const frames = new Set(objects.map(frameOf))
  const doubtful = frames.size > 1 || objects.some((object) => object.needsReview || object.position.method === 'photo-triangulation')
  const evidence = objects.flatMap((o) => o.position.method === 'photo-triangulation' ? o.position.evidence : o.observations)
  return figure(objects.length, 'objects', 'estimated', 'thing-count', doubtful ? 'low' : 'medium', evidence)
}

// ── Floor area ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type AreaMethod = 'floor-plan' | 'room-planes' | 'scan-footprint'

export interface ScanArea {
  scan: string
  name: string
  area: Figure
}

export interface FloorAreaEstimate {
  /** The Place's floor area, or null when no scan can be measured. */
  area: Figure | null
  /** How the Place's figure was made from its scans' figures. */
  combined: 'one-scan' | 'sum' | 'largest' | 'none'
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

/** Names quoted for a note: the first five, and how many more there are. */
export function someNames(names: readonly string[]): string {
  return names.slice(0, 5).map((name) => `"${name}"`).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '')
}

/** A scan's name as an answer carries it: the name it goes by (shownScanName), its own, else its room's, else what it is stored under. */
export function scanLabel(input: Pick<ScanInput, 'scan' | 'nameAbout'>): string {
  return oneLine(shownScanName(input.scan, input.nameAbout))
}

/**
 * An id or file identifies a scan even if someone gave that name to another scan. Otherwise count each scan once
 * across both names. Phone uploads can store the room's name, which other scans can also show as their label.
 */
export function resolveScanName<T extends Pick<ScanInput, 'scan' | 'nameAbout'>>(inputs: readonly T[], asked: string): T | 'ambiguous' | null {
  const ids = inputs.filter(({ scan }) => scan.scanId === asked)
  const exact = ids.length ? ids : inputs.filter(({ scan }) => scan.filename === asked)
  const matches = exact.length ? exact : inputs.filter((input) => input.scan.name === asked || scanLabel(input) === asked)
  return matches.length > 1 ? 'ambiguous' : matches[0] ?? null
}

/** A named request may read frames from one scan only, even when just one of several matches has photos. */
export function scansNamed<T extends Pick<ScanInput, 'scan' | 'nameAbout'>>(inputs: readonly T[], asked: string): T[] {
  const match = resolveScanName(inputs, asked)
  return match === null || match === 'ambiguous' ? [] : [match]
}

/**
 * A floor plan's area as a figure, in the units the plan is in (FloorPlanUnits), else its scan's. A plan in the point
 * cloud's own units is no area at all. The plan is derived, not surveyed, so it is never high.
 */
function floorPlanFigure(input: ScanInput, notes: string[]): Figure | null {
  const plan = input.floorPlan
  if (!plan || !(plan.areaM2 > 0)) return null
  const name = scanLabel(input)
  if (plan.units === 'cloud') {
    notes.push(`The floor plan of "${name}" is in its point cloud's own units, not metres, so it is left out.`)
    return null
  }
  if (plan.units === 'session' && scanUnits(input) !== 'session') {
    notes.push(`The floor plan of "${name}" is in session units, though the scan records metres: it may be older than the scan's calibration.`)
  }
  // A plan that names no unit is in its scan's, and is not taken as measured.
  const units = plan.units ?? (scanUnits(input) === 'session' ? 'session' : 'm-estimated')
  const wallFit = Array.isArray(plan.plan?.rooms) && plan.plan.rooms.some(room => room?.method === 'wall-loop')
  if (wallFit) return areaIn(units, plan.areaM2, 'estimated', 'floor-plan', 'low', [input.scan.scanId])
  return areaIn(units, plan.areaM2, 'measured', 'floor-plan', 'medium', [input.scan.scanId])
}

/** Cell size for comparing the floor two scans cover, metres. */
const OUTLINE_CELL_M = 0.1
/** Cells one outline's bounding box may hold before outlines are not compared: 100 m square. */
const OUTLINE_CELLS_MAX = 1_000_000

/** A scan's floor outlines in the Place frame: its plan's rooms, else the runtime's floor planes. Null when not recorded. */
function outlinesInPlace(input: ScanInput, method: Method): FloorOutlines | null {
  let outlines: FloorOutlines = []
  if (method === 'floor-plan') outlines = input.floorPlan?.outlines ?? []
  else if (method === 'room-planes') {
    const floors = scenePlanSource(input.meta)?.planes.filter((plane) => plane.label === 'floor') ?? []
    // Every plane the area counts must have its outline, else some floor would be compared with nothing.
    const counted = (input.meta['sceneGraph'] as { planes: Array<{ semanticLabel?: unknown }> }).planes.filter((plane) => plane?.semanticLabel === 'floor')
    if (floors.length >= counted.length) outlines = floors.map((plane) => plane.outline.map((p): [number, number] => [p.x, p.z]))
  }
  if (outlines.length === 0) return null
  const matrix = input.scan.localToWorld && input.scan.localToWorld.length === 16 ? input.scan.localToWorld : identityMatrix()
  return outlines.map((polygon) => polygon.map(([x, z]): [number, number] => {
    const at = transformPoint(matrix, { x, y: 0, z })
    return [at.x, at.z]
  }))
}

/** The grid cells whose middle one of the outlines holds. Null when an outline is too large to compare. */
function outlineCells(outlines: FloorOutlines): Set<string> | null {
  const cells = new Set<string>()
  for (const polygon of outlines) {
    const xs = polygon.map(([x]) => Math.floor(x / OUTLINE_CELL_M))
    const zs = polygon.map(([, z]) => Math.floor(z / OUTLINE_CELL_M))
    const [left, right, near, far] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    if (!((right - left + 1) * (far - near + 1) <= OUTLINE_CELLS_MAX)) return null
    for (let i = left; i <= right; i++) {
      for (let j = near; j <= far; j++) {
        if (pointInPolygon((i + 0.5) * OUTLINE_CELL_M, (j + 0.5) * OUTLINE_CELL_M, polygon)) cells.add(`${i},${j}`)
      }
    }
  }
  return cells
}

/** How much of the scans' floor adding them up would count more than once, in m². Null when they cannot be compared. */
function floorCountedTwice(scans: readonly FloorOutlines[]): number | null {
  const all = new Set<string>()
  let summed = 0
  for (const outlines of scans) {
    const cells = outlineCells(outlines)
    if (!cells) return null
    summed += cells.size
    for (const cell of cells) all.add(cell)
  }
  return (summed - all.size) * OUTLINE_CELL_M * OUTLINE_CELL_M
}

/**
 * How much floor the Place has. Per scan, the best source it has: a floor plan, then the runtime's floor planes, then
 * the footprint of the walk. The Place's figure adds the scans up only when every scan is placed in the Place, none
 * came from the footprint and each records its floor outline; floor that two outlines both cover is counted once. Else,
 * and when the others add no floor to it, it is the largest single scan, said as such, with the reason.
 */
export function estimateFloorArea(scans: readonly ScanInput[]): FloorAreaEstimate {
  const perScan: ScanArea[] = []
  const notes: string[] = []
  for (const input of scans) {
    const name = scanLabel(input)
    const scan = input.scan.scanId
    // A stored scene plan may predate the extent guard. Only use an independent, usable
    // cloud measurement in preference to a fresh outline from the walls.
    const extent = hasQuestFloorExtent(input.meta)
    const fromPlan = !extent || input.floorPlan?.plan?.tool === 'floor-plan-worker' ? floorPlanFigure(input, notes) : null
    if (fromPlan) {
      perScan.push({ scan, name, area: fromPlan })
      if (input.floorPlan?.disclaimer) notes.push(input.floorPlan.disclaimer)
      continue
    }
    if (extent) {
      const scene = scenePlanSource(input.meta)
      if (scene) {
        const plan = buildScenePlan(scene)
        notes.push(plan.disclaimer)
        if (plan.areaM2) perScan.push({ scan, name, area: areaFigure(plan.areaM2, 'estimated', 'room-planes', 'low', [scan]) })
      }
      continue
    }
    const planes = roomPlaneArea(input.meta)
    if (planes > 0) {
      perScan.push({ scan, name, area: areaFigure(planes, 'measured', 'room-planes', 'high', [scan]) })
      continue
    }
    if (input.cameraPath && input.cameraPath.length > 0) {
      const placedObjects = readSidecarDetections(input.meta['detections'])
        .filter((d) => d.placement !== 'fallback')
        .map((d) => ({ x: d.worldPos.x, z: d.worldPos.z }))
      const area = scanFootprintM2(input.cameraPath, placedObjects)
      if (area > 0) perScan.push({ scan, name, area: areaIn(scanUnits(input), area, 'estimated', 'scan-footprint', 'low', [scan]) })
    }
  }
  if (perScan.length === 0) {
    return { area: null, combined: 'none', perScan, notes: [...notes, 'No scan has a floor plan, floor planes or a recorded walk to measure.'] }
  }
  // Areas in session units cannot be set against square metres, so the largest is taken among the metres when any are.
  const inMetres = perScan.filter((s) => s.area.unit === 'm2')
  const largest = (inMetres.length > 0 ? inMetres : perScan).reduce((a, b) => (b.area.value > a.area.value ? b : a))
  const notMetres = perScan.filter((s) => s.area.unit !== 'm2').map((s) => s.name)
  notes.push(...sessionUnitNotes(scans.filter((input) => scanUnits(input) === 'session' && perScan.some((s) => s.scan === input.scan.scanId && s.area.unit === 'session'))))
  let area: Figure = largest.area
  let combined: FloorAreaEstimate['combined'] = perScan.length > 1 ? 'largest' : 'one-scan'
  if (perScan.length > 1) {
    const allPlaced = scans.every((input) => scanTakesPartInThingMatching(input.scan))
    const footprints = perScan.filter((s) => s.area.method === 'scan-footprint').map((s) => s.name)
    // The reasons not to add up, each only when it holds: one used to be given for the other.
    const reasons = [
      ...(allPlaced ? [] : ['they are not all placed in this Place, so they may cover the same rooms']),
      ...(footprints.length === 0 ? [] : [footprints.length === 1
        ? `${someNames(footprints)} has only the rough footprint of its walk, which may take in rooms the others cover`
        : `${someNames(footprints)} have only the rough footprints of their walks, which may take in rooms the others cover`]),
      ...(notMetres.length === 0 ? [] : [`the area of ${someNames(notMetres)} is not known to be in square metres, so it cannot be added`]),
    ]
    let twice: number | null = null
    if (reasons.length === 0) {
      const outlines = perScan.map((s) => outlinesInPlace(scans.find((input) => input.scan.scanId === s.scan)!, s.area.method))
      const without = perScan.filter((_, i) => outlines[i] === null).map((s) => s.name)
      twice = without.length === 0 ? floorCountedTwice(outlines as FloorOutlines[]) : null
      if (twice === null) {
        reasons.push(without.length === 0
          ? 'their floor outlines are too large to compare'
          : `${someNames(without)} ${without.length === 1 ? 'records' : 'record'} no floor outline, so whether they cover the same floor cannot be told`)
      }
    }
    const total = twice === null ? null : perScan.reduce((sum, s) => sum + s.area.value, 0) - twice
    if (total !== null && total - largest.area.value >= 1) {
      const parts = perScan.map((s) => s.area)
      // Under a square metre is the grid's own error where two rooms meet, not a room scanned twice.
      const shared = twice! >= 1
      area = areaFigure(
        total,
        shared ? 'estimated' : weakestBasis(parts.map((part) => part.basis)),
        'sum-of-scans',
        shared ? 'low' : lowestConfidence(parts.map((part) => part.confidence)),
        perScan.map((s) => s.scan),
      )
      combined = 'sum'
      notes.push(shared
        ? `The sum of ${perScan.length} scans placed in this Place, less the ${round(twice!, 1)} m² that more than one of them covers, as far as their placement is right.`
        : `The sum of ${perScan.length} scans placed in this Place. Their floor outlines do not overlap, as far as their placement is right.`)
    } else if (total !== null) {
      notes.push(`The largest single scan ("${largest.name}"): the others add less than 1 m² of floor it does not have, so they are not added to it.`)
    } else {
      notes.push(`The largest single scan ("${largest.name}"). The scans are not added up because ${reasons.join(', and because ')}.`)
    }
  }
  if (area.method === 'scan-footprint') {
    notes.push('Rough: the floor the scan saw around the walked path and the objects it placed. Walls were not measured, so rooms only glimpsed count partly and the true area is usually larger.')
  }
  return { area, combined, perScan, notes }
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
  objects: Figure
  seats: Figure
  rule: string
}

export interface SeatingEstimate {
  seats: Figure
  byType: SeatingLine[]
  /** Beds are not counted, but they can seat people in a pinch. */
  beds: Figure
  /**
   * The seats of the one frame that has the most: the Place frame, or one walk not placed in it. Given when the total
   * adds up more than one frame, since a seat two of them saw is then in `seats` twice.
   */
  seatsAtLeast?: Figure
  guests?: number
  /** `yes` when one frame seats them all, `no` when every seat counted still does not, else `unsure`. */
  enough?: 'yes' | 'no' | 'unsure'
  shortBy?: Figure
  assumptions: string[]
}

function seatsFor(rule: SeatRule, object: PlaceObject): number {
  if (!rule.byLength) return rule.seats
  const longest = Math.max(object.size?.value.length ?? 0, object.size?.value.width ?? 0)
  if (!(longest >= 0.8 && longest <= 6)) return rule.seats
  return Math.min(rule.byLength.max, Math.max(rule.byLength.min, Math.floor(longest / SEAT_WIDTH_M)))
}

/** Seats as a figure: a rule over objects the vision model found, so an estimate, as sure as the count it rests on. */
function seatFigure(seats: number, objects: readonly PlaceObject[]): Figure {
  const count = countFigure(objects)
  return figure(seats, 'seats', 'estimated', 'seat-rule', count.confidence, objects.flatMap((o) => o.observations))
}

/** How many people the Place seats, from its chairs, sofas, benches and ottomans. */
export function estimateSeating(objects: readonly PlaceObject[], guests?: number): SeatingEstimate {
  const lines = new Map<string, { objects: PlaceObject[]; seats: number; rule: string }>()
  const beds: PlaceObject[] = []
  for (const object of objects) {
    // By kind: a chair a person renamed "Gran's chair" still seats one.
    const kind = kindOf(object)
    if (kind === 'bed') beds.push(object)
    if (!Object.hasOwn(SEAT_RULES, kind)) continue
    const rule = SEAT_RULES[kind]
    if (!rule) continue
    const line = lines.get(kind) ?? {
      objects: [],
      seats: 0,
      rule: rule.byLength ? `${rule.seats} each, or one per ${SEAT_WIDTH_M} m of length when its size is known` : `${rule.seats} each`,
    }
    line.objects.push(object)
    line.seats += seatsFor(rule, object)
    lines.set(kind, line)
  }
  const byType: SeatingLine[] = [...lines.entries()]
    .map(([label, line]) => ({ label, objects: countFigure(line.objects), seats: seatFigure(line.seats, line.objects), rule: line.rule }))
    .sort((a, b) => b.seats.value - a.seats.value || a.label.localeCompare(b.label))
  const seating = [...lines.values()].flatMap((line) => line.objects)
  const seats = byType.reduce((sum, line) => sum + line.seats.value, 0)
  const byFrame = new Map<string, PlaceObject[]>()
  for (const object of seating) byFrame.set(frameOf(object), [...(byFrame.get(frameOf(object)) ?? []), object])
  const mostInOneFrame = [...byFrame.values()]
    .map((list) => ({ list, seats: list.reduce((sum, object) => sum + seatsFor(SEAT_RULES[kindOf(object)]!, object), 0) }))
    .reduce((best, frame) => (frame.seats > best.seats ? frame : best), { list: [] as PlaceObject[], seats: 0 })
  const assumptions = [
    'Counts seating objects the scans found after merging repeat sightings; furniture the scan never saw is missing, and one object seen by two walks that are not placed counts twice.',
    `A sofa seats one adult per ${SEAT_WIDTH_M} m of its length when the vision model estimated its size, else 3; a bench likewise, else 2.`,
    'Beds, the floor and standing room are not counted.',
  ]
  const review = seating.filter((object) => object.needsReview).length
  if (review > 0) {
    assumptions.push(`${review} of the seating objects ${review === 1 ? 'needs' : 'need'} review: ${review === 1 ? 'its sightings are' : 'their sightings are'} spread wider than ${review === 1 ? 'its' : 'their'} size allows, so ${review === 1 ? 'it may be' : 'each may be'} more than one object merged into one, and the seat counts are low confidence.`)
  }
  const result: SeatingEstimate = { seats: seatFigure(seats, seating), byType, beds: countFigure(beds), assumptions }
  if (byFrame.size > 1) result.seatsAtLeast = seatFigure(mostInOneFrame.seats, mostInOneFrame.list)
  if (guests !== undefined && Number.isFinite(guests) && guests > 0) {
    result.guests = Math.round(guests)
    result.enough = mostInOneFrame.seats >= result.guests ? 'yes' : seats < result.guests ? 'no' : 'unsure'
    if (result.enough === 'no') result.shortBy = seatFigure(result.guests - seats, seating)
  }
  return result
}

// ── Colours and materials ──────────────────────────────────────────────────────────────────────────────────────────

export interface CountedValue {
  value: string
  /** How many objects have it. */
  objects: Figure
  examples: string[]
}

function countValues(objects: readonly PlaceObject[], pick: (o: PlaceObject) => readonly string[]): CountedValue[] {
  const byValue = new Map<string, PlaceObject[]>()
  for (const object of objects) {
    for (const value of pick(object)) {
      const list = byValue.get(value) ?? []
      list.push(object)
      byValue.set(value, list)
    }
  }
  return [...byValue.entries()]
    .map(([value, list]) => ({ value, objects: countFigure(list), examples: [...new Set(list.map((o) => o.name || o.label))].slice(0, 6) }))
    .sort((a, b) => b.objects.value - a.objects.value || a.value.localeCompare(b.value))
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

/** What kind of thing an object is: the label it is filed under, which a person's rename does not change. */
export function kindOf(object: Pick<PlaceObject, 'label' | 'kind'>): string {
  return object.kind ?? object.label
}

/** A short inventory: how many objects of each kind (not a person's name for one), most first, each count a figure. */
export function labelCounts(objects: readonly PlaceObject[]): Array<{ label: string; count: Figure }> {
  const byKind = new Map<string, PlaceObject[]>()
  for (const object of objects) {
    const list = byKind.get(kindOf(object)) ?? []
    list.push(object)
    byKind.set(kindOf(object), list)
  }
  return [...byKind.entries()]
    .map(([label, list]) => ({ label, count: countFigure(list) }))
    .sort((a, b) => b.count.value - a.count.value || a.label.localeCompare(b.label))
}

// ── matching a label ───────────────────────────────────────────────────────────────────────────────────────────────

/** Plurals that dropping an "s" or "es" gets wrong, and singulars that look like plurals. */
const PLURALS: ReadonlyMap<string, string> = new Map([
  ['shelves', 'shelf'], ['bookshelves', 'bookshelf'], ['knives', 'knife'], ['leaves', 'leaf'], ['mice', 'mouse'],
  ['people', 'person'], ['buses', 'bus'], ['lens', 'lens'], ['lenses', 'lens'], ['tvs', 'tv'], ['pcs', 'pc'], ['cds', 'cd'],
])

function singular(word: string): string {
  const known = PLURALS.get(word)
  if (known) return known
  if (word.length <= 3 || !word.endsWith('s') || word.endsWith('ss')) return word
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  return word.slice(0, /(?:ch|sh|ss|x)es$/.test(word) ? -2 : -1)
}

/** The words of a label or a question as they are compared: lower case, no possessive, singular. */
export function labelWords(text: string | undefined): string[] {
  return ((text ?? '').toLowerCase().replace(/['’]s\b/g, '').match(/[\p{L}\p{N}]+/gu) ?? []).map(singular)
}

/** Words after which a name no longer says what the thing is: "fern in white pot" is a fern. */
const AFTER_THE_NOUN = new Set(['in', 'with', 'on', 'of', 'and', 'for', 'by', 'under', 'near', 'beside', 'inside', 'holding'])

/** The noun a label or a name is about: the last word of "table lamp", the first of "chair with armrests". */
function headNoun(words: readonly string[]): string {
  const cut = words.findIndex((word, i) => i > 0 && AFTER_THE_NOUN.has(word))
  return words[(cut < 0 ? words.length : cut) - 1] ?? ''
}

/** The kind a noun names: what capture and Things fold it to (a couch is a sofa, a stool a chair), else itself. */
export function nounKind(noun: string): string {
  const canon = captureCanon(noun) || noun
  return THING_ONLY_FOLDS.get(canon) ?? canon
}

/**
 * The one rule for which objects a label query names, used to list, count and find. An object is a "<words> <noun>" when
 * its kind, label or name is about that noun (so "bin" is a trash bin but not a cabinet, "table" not a table lamp) and
 * the other words stand somewhere in its label, name, kind, colours or materials. Words match whole, singular or plural.
 * A query that names no usual kind of thing and no noun here ("dining") is looked for as whole words in label and name.
 *
 * `sameNoun` is every object that is the query's noun, whatever the other words say.
 */
export function objectsCalled(objects: readonly PlaceObject[], query: string): { matched: PlaceObject[]; sameNoun: PlaceObject[] } {
  const words = labelWords(query)
  const noun = words.at(-1)
  if (!noun) return { matched: [], sameNoun: [] }
  const kind = nounKind(noun)
  const others = words.slice(0, -1)
  const told = (o: PlaceObject) => new Set([o.label, kindOf(o), o.name].flatMap(labelWords))
  const sameNoun = objects.filter((o) => [kindOf(o), o.label, o.name].some((text) => {
    const head = headNoun(labelWords(text))
    return !!head && nounKind(head) === kind
  }))
  const matched = sameNoun.filter((o) => {
    const has = told(o)
    for (const word of [...o.colors, ...o.materials].flatMap(labelWords)) has.add(word)
    return others.every((word) => has.has(word))
  })
  if (matched.length || CORE_LABELS.includes(kind)) return { matched, sameNoun }
  return { matched: objects.filter((o) => { const has = told(o); return words.every((word) => has.has(word)) }), sameNoun }
}

/**
 * Objects matching every filter given: label (`objectsCalled`: a person's name, the label it is filed under, or the
 * vision model's name), then category (Companion Memory's or the editor's room word), material and colour, each a
 * case-insensitive substring.
 */
export function filterObjects(
  objects: readonly PlaceObject[],
  filter: { label?: string; category?: string; material?: string; color?: string },
): PlaceObject[] {
  const has = (value: string | undefined, needle: string | undefined) => !needle || (value ?? '').toLowerCase().includes(needle.trim().toLowerCase())
  const called = filter.label?.trim() ? objectsCalled(objects, filter.label).matched : objects
  return called.filter((o) =>
    (has(o.category, filter.category) || (!!o.sceneCategory && has(o.sceneCategory, filter.category)))
    && (!filter.material || o.materials.some((m) => has(m, filter.material)))
    && (!filter.color || o.colors.some((c) => has(c, filter.color))))
}
