/**
 * Where things are and what changed, for the agent MCP server (./mcp_server.ts): find an object, what changed since a
 * date, an inventory of object facts and counts, both by Area. Pure, over what ./place_facts.ts reads, so
 * tests/unit/server/agent_mcp_place_queries.test.ts runs it on fixtures. Lookups and geometry only: no model runs here.
 *
 * **Areas** are the Place's own hierarchy, which people set (`Project.areas`, or the floors and rooms of a Place saved
 * before Areas existed, as `withDerivedAreas` in server/wp-a-projects.ts surfaces them). An object's Area is the Area
 * the scan that saw it last is filed under: the scan's `areaId`, else the room or floor it was filed under before. Room
 * membership from the floor plan is a later step (the Spatial roadmap's build order), so an object is "in the kitchen"
 * because a person filed the scan that saw it under the kitchen, and every answer says so.
 *
 * **Changes** compare sightings in the Place frame only: a scan not placed in the Place has positions no other scan's
 * compare with. They are worked out from the sightings and their dates, with the matcher's own thresholds
 * (server/thing_match.ts): moved when two sightings are at least THING_MOVED_MIN_M apart; gone when a scan walked after
 * it was last seen passed within THING_COVERAGE_RADIUS_M of where it stood and did not see it, even if it had moved or
 * appeared since the date asked about (one gone before that date did not change since); new when an earlier scan's walk
 * passed that close and did not see it. A Thing's stored `changeKind` says only what the last matching run did, so it is not used
 * for a question about a date, and nothing sets `removed` yet. A placed scan the stored Things do not hold yet (placed
 * after the Understand step last ran) is left out until the step runs again, and the answer names it.
 */
import { identityMatrix, transformPoint } from '../../src/world/geo.ts'
import type { AreaKind, PlaceArea, ThingObservation, Vec3 } from '../../src/world/types.ts'
import { scanTakesPartInThingMatching, THING_COVERAGE_RADIUS_M, THING_MOVED_MIN_M } from '../thing_match.ts'
import {
  type Basis, basisOfFactSource, type Confidence, type Figure, figure, oneLine, lowestConfidence, type Method, placementBasis,
  type PositionFigure, round, type SizeValue, weakestBasis,
} from './answer_contract.ts'
import { countFigure, frameUnits, kindOf, labelWords, lengthFigure, nounKind, objectsCalled, type PlaceObject, type PlaceThing, scanLabel, type ScanInput, someNames } from './place_facts.ts'

export interface AreaRef {
  area: string
  name: string
  kind: AreaKind
}

/** An Area's name, or '' for one stored without a name it can be read by (`withTextNames`, server/wp-a-projects.ts, leaves those out). */
const nameOf = (area: PlaceArea): string => (typeof area.name === 'string' ? area.name : '')

export const areaRef = (area: PlaceArea): AreaRef => ({ area: area.areaId, name: oneLine(nameOf(area)), kind: area.kind })

/** The Place's Areas as describe_place lists them: their ids, which the other tools take as `area`. */
export function areaList(areas: readonly PlaceArea[]): Array<AreaRef & { parent: string | null }> {
  return areas.map((area) => ({ ...areaRef(area), parent: area.parentAreaId ?? null }))
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** The Area a scan is filed under: its Area, else the room, else the floor it was filed under before Areas existed. */
export function scanArea(input: ScanInput, areas: readonly PlaceArea[]): PlaceArea | null {
  const byId = (id: string | null) => (id ? areas.find((area) => area.areaId === id) ?? null : null)
  const fromArea = byId(text(input.scan.areaId) ?? text(input.meta['areaId']))
  if (fromArea) return fromArea
  const roomId = text(input.meta['roomId'])
  const fromRoom = roomId ? areas.find((area) => area.roomId === roomId) ?? byId(`area-${roomId}`) : null
  if (fromRoom) return fromRoom
  const floorId = text(input.meta['floorId'])
  return floorId ? areas.find((area) => area.kind === 'floor' && area.floorId === floorId) ?? byId(`area-${floorId}`) : null
}

/** The Area `needle` names: by its id, its name, or part of its name; case does not matter. */
export function findArea(areas: readonly PlaceArea[], needle: string): PlaceArea | null {
  const n = needle.trim().toLowerCase()
  if (!n) return null
  return areas.find((area) => area.areaId.toLowerCase() === n)
    ?? areas.find((area) => nameOf(area).trim().toLowerCase() === n)
    ?? areas.find((area) => nameOf(area).toLowerCase().includes(n))
    ?? null
}

/** An Area and every Area under it: a floor holds its rooms. */
export function areaAndBelow(areas: readonly PlaceArea[], root: PlaceArea): Set<string> {
  const inside = new Set([root.areaId])
  for (let grew = true; grew;) {
    grew = false
    for (const area of areas) {
      if (!inside.has(area.areaId) && area.parentAreaId && inside.has(area.parentAreaId)) {
        inside.add(area.areaId)
        grew = true
      }
    }
  }
  return inside
}

/** Where an object was last seen: the scan, its date and its Area. */
export interface LastSeen {
  scan: string
  name: string
  capturedAt: string | null
}

/** Each object's Area and the scan it was last seen in, from the Place's scans and Areas. */
export interface PlaceIndex {
  scans: ReadonlyMap<string, ScanInput>
  areas: readonly PlaceArea[]
  lastSeen(thing: PlaceThing): LastSeen
  area(thing: PlaceThing): PlaceArea | null
}

export function placeIndex(scans: readonly ScanInput[], areas: readonly PlaceArea[]): PlaceIndex {
  const byId = new Map(scans.map((input) => [input.scan.scanId, input]))
  const areaOfScan = new Map(scans.map((input) => [input.scan.scanId, scanArea(input, areas)]))
  const lastSeen = (thing: PlaceThing): LastSeen => {
    const last = thing.sightings.at(-1)
    const scanId = last?.scanId ?? thing.object.scanIds.at(-1) ?? ''
    const scan = byId.get(scanId)?.scan
    return { scan: scanId, name: scan ? scanLabel(scan) : scanId, capturedAt: scan?.capturedAt ?? last?.observedAt ?? null }
  }
  return {
    scans: byId,
    areas,
    lastSeen,
    area: (thing) => areaOfScan.get(lastSeen(thing).scan) ?? null,
  }
}

// ── find_object ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FoundObject {
  id: string
  label: string
  name?: string
  category: string
  /** Its brand, model, subcategory and condition, as inventory gives them; absent when it has none. */
  facts?: TextFacts
  area: AreaRef | null
  lastSeen: LastSeen
  position: PositionFigure
  sightings: number
  /** Its sightings are spread wider than one object of its size allows: it may be several objects merged into one. */
  needsReview: boolean
  observations: string[]
  /** Which of its fields the question matched. */
  matchedOn: string[]
}

/** Marks a find that only holds the question as the end of a longer word ("phone" in "smartphone"). */
export const PART_OF_A_WORD = ' (part of a word)'

/**
 * The objects a question names, best first: the ones it is the name of (`objectsCalled`: a couch is a sofa, "bin" is not
 * a cabinet), then any that have every word of it somewhere among its label, name, kind, category, brand, model, colours
 * and materials ("dewalt drill"), then others of the same kind ("red chair" where no chair is red). Newest sighting
 * first within each. When nothing is found, a word that ends a longer one counts, and `matchedOn` says so.
 */
export function findObjects(things: readonly PlaceThing[], query: string, index: PlaceIndex): FoundObject[] {
  const words = labelWords(query)
  if (!words.length) return []
  const { matched, sameNoun } = objectsCalled(things.map((thing) => thing.object), query)
  const called = new Set(matched.map((o) => o.id))
  const ofNoun = new Set(sameNoun.map((o) => o.id))

  const fieldsOf = (thing: PlaceThing): Array<readonly [string, ReadonlySet<string>]> => {
    const o = thing.object
    const facts = thing.facts ?? {}
    return ([
      ['label', o.label], ['name', o.name ?? ''], ['kind', kindOf(o)], ['category', o.category],
      ['subcategory', facts.subcategory ?? ''], ['brand', facts.brand ?? ''], ['model', facts.model ?? ''],
      ...o.colors.map((c): [string, string] => ['color', c]), ...o.materials.map((m): [string, string] => ['material', m]),
    ] as Array<[string, string]>).map(([field, value]) => [field, new Set(labelWords(value))] as const)
  }
  const found: Array<{ score: number; thing: PlaceThing; matchedOn: string[] }> = []
  for (const thing of things) {
    const o = thing.object
    const fields = fieldsOf(thing)
    const whole = fields.find(([, held]) => words.every((word) => held.has(word)))?.[0]
    const matchedOn = new Set<string>(whole ? [whole] : [])
    let everyWord = true
    for (const word of words) {
      const field = fields.find(([, held]) => held.has(word))?.[0]
        ?? (nounKind(word) === kindOf(o) ? 'kind' : undefined)
      if (!field) everyWord = false
      else if (!whole) matchedOn.add(field)
    }
    const score = called.has(o.id) ? 3 : everyWord ? 2 : ofNoun.has(o.id) ? 1 : 0
    if (score) found.push({ score, thing, matchedOn: [...matchedOn] })
  }
  if (!found.length) {
    const ends = (held: ReadonlySet<string>, word: string) => [...held].some((h) => h.length >= word.length + 3 && h.endsWith(word))
    for (const thing of things) {
      const fields = fieldsOf(thing)
      const hits = words.map((word) => fields.find(([, held]) => held.has(word) || (word.length >= 3 && ends(held, word)))?.[0])
      if (hits.every((hit) => hit !== undefined)) found.push({ score: 1, thing, matchedOn: [...new Set(hits.map((hit) => `${hit}${PART_OF_A_WORD}`))] })
    }
  }
  return found
    .map(({ score, thing, matchedOn }) => {
      const o = thing.object
      const area = index.area(thing)
      return {
        score,
        object: {
          id: o.id,
          label: o.label,
          ...(o.name ? { name: o.name } : {}),
          category: o.category,
          ...factsField(thing),
          area: area ? areaRef(area) : null,
          lastSeen: index.lastSeen(thing),
          position: o.position,
          sightings: o.sightings,
          needsReview: o.needsReview,
          observations: o.observations,
          matchedOn,
        },
      }
    })
    .sort((a, b) => b.score - a.score
      || (b.object.lastSeen.capturedAt ?? '').localeCompare(a.object.lastSeen.capturedAt ?? '')
      || a.object.id.localeCompare(b.object.id))
    .map((entry) => entry.object)
}

// ── what_changed ───────────────────────────────────────────────────────────────────────────────────────────────────

export type ChangeKind = 'new' | 'moved' | 'removed'

export interface Change {
  id: string
  label: string
  name?: string
  change: ChangeKind
  /** The scan that showed the change. */
  at: LastSeen
  area: AreaRef | null
  /** Where it is now; for one gone, where it was last seen. */
  position: PositionFigure
  /** How far it moved, for one that moved. */
  movedBy?: Figure
  confidence: Confidence
  /** The sightings and scans that show it. */
  evidence: string[]
}

export interface ChangesSince {
  since: string
  scansSince: LastSeen[]
  scansBefore: number
  changes: Change[]
  notes: string[]
}

const timeOf = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN)
const floorDistance = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z)
const distance3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/** The scan's walk on the floor, in the Place frame. */
function walkInPlace(input: ScanInput): Array<{ x: number; z: number }> {
  const matrix = input.scan.localToWorld && input.scan.localToWorld.length === 16 ? input.scan.localToWorld : identityMatrix()
  return (input.cameraPath ?? []).map((p) => {
    const at = transformPoint(matrix, { x: p.x, y: 0, z: p.z })
    return { x: at.x, z: at.z }
  })
}

/** Whether a scan's walk passed close enough to `at` for its camera to have seen what stood there. */
function walkedNear(walk: ReadonlyArray<{ x: number; z: number }>, at: Vec3): boolean {
  return walk.some((p) => floorDistance(p, at) <= THING_COVERAGE_RADIUS_M)
}

/**
 * What changed in the Place frame from `since` on: objects that moved, went missing or appeared, judged from the
 * sightings of the placed scans made before it and from it on.
 *
 * `notMatched` are placed scans whose sightings `things` does not hold yet (`PlaceObjects.scansNotMatched`): placed
 * after the Understand step last matched the stored Things. They are left out, on both sides of the date, until the step
 * runs again: in a comparison, a walk whose sightings are missing has passed every object near it without seeing it.
 */
export function changesSince(
  things: readonly PlaceThing[],
  scans: readonly ScanInput[],
  since: number,
  index: PlaceIndex,
  placementOf: (sighting: ThingObservation) => ReturnType<typeof placementBasis>,
  notMatched: readonly string[] = [],
): ChangesSince {
  const notes: string[] = []
  const waiting = new Set(notMatched)
  const placed = scans.filter((input) => scanTakesPartInThingMatching(input.scan))
    .filter((input) => Number.isFinite(timeOf(input.scan.capturedAt)))
    .sort((a, b) => timeOf(a.scan.capturedAt) - timeOf(b.scan.capturedAt))
  const before = placed.filter((input) => timeOf(input.scan.capturedAt) < since)
  const after = placed.filter((input) => timeOf(input.scan.capturedAt) >= since)
  // The Place frame's units, as the positions are given in.
  const units = frameUnits(scans.filter((input) => scanTakesPartInThingMatching(input.scan)))
  const scanRef = (input: ScanInput): LastSeen => ({ scan: input.scan.scanId, name: scanLabel(input.scan), capturedAt: input.scan.capturedAt ?? null })
  // Every placed scan on each side is listed, and only the matched ones are compared.
  const result: ChangesSince = { since: new Date(since).toISOString(), scansSince: after.map(scanRef), scansBefore: before.length, changes: [], notes }
  const matched = (input: ScanInput) => !waiting.has(input.scan.scanId)
  const leftOut = placed.filter((input) => !matched(input))
  if (leftOut.length > 0) {
    const names = someNames(leftOut.map((input) => scanLabel(input.scan)))
    notes.push(leftOut.length === 1
      ? `${names} is left out until the editor's Understand step has matched its sightings: it was placed in this Place after the objects were last matched, so nothing it saw is in an object yet, and comparing it would call everything its walk passed gone.`
      : `${names} are left out until the editor's Understand step has matched their sightings: they were placed in this Place after the objects were last matched, so nothing they saw is in an object yet, and comparing them would call everything their walks passed gone.`)
  }
  const comparedBefore = before.filter(matched)
  const comparedAfter = after.filter(matched)
  if (comparedAfter.length === 0) {
    notes.push(after.length > 0
      ? 'No scan placed in this Place since then has been matched yet, so there is nothing to compare.'
      : 'No scan placed in this Place was made since then, so there is nothing to compare.')
    return result
  }
  if (comparedBefore.length === 0) {
    notes.push(before.length > 0
      ? 'No scan placed in this Place before then has been matched yet, so there is nothing to compare the later scans with.'
      : 'No scan placed in this Place was made before then, so there is nothing to compare the later scans with.')
    return result
  }
  const walksBefore = comparedBefore.map((input) => ({ input, walk: walkInPlace(input) }))
  // Every compared walk, oldest first.
  const walks = [...walksBefore, ...comparedAfter.map((input) => ({ input, walk: walkInPlace(input) }))]
  let firstSeenUnwalked = 0
  for (const thing of things) {
    const o = thing.object
    if (o.position.frame !== 'place') continue
    const dated = thing.sightings.filter((s) => Number.isFinite(timeOf(s.observedAt)))
    const earlier = dated.filter((s) => timeOf(s.observedAt) < since)
    const later = dated.filter((s) => timeOf(s.observedAt) >= since)
    const area = index.area(thing)
    const base = { id: o.id, label: o.label, ...(o.name ? { name: o.name } : {}), area: area ? areaRef(area) : null }
    const last = dated.at(-1)
    if (!last) continue
    /** How far it went from where it was at `since`, or nothing under the matcher's threshold. */
    const movement = () => {
      const was = earlier.at(-1), now = later.at(-1)
      if (!was || !now) return null
      const moved = distance3(was.worldPos, now.worldPos)
      if (moved < THING_MOVED_MIN_M) return null
      const a = placementOf(was), b = placementOf(now)
      return lengthFigure(units, round(moved), weakestBasis([a.basis, b.basis]), 'between-sightings', lowestConfidence([a.confidence, b.confidence]), [was.observationId, now.observationId])
    }
    // Gone: a walk made after anything last saw it (a sighting a person hid included) passed where it stood.
    const seenAt = Math.max(...[...dated, ...(thing.hidden ?? [])].map((s) => timeOf(s.observedAt)).filter(Number.isFinite))
    const passer = walks.find(({ input, walk }) => timeOf(input.scan.capturedAt) > seenAt && walkedNear(walk, last.worldPos))
    if (passer) {
      // Gone before the date already: nothing about it changed since.
      if (timeOf(passer.input.scan.capturedAt) < since) continue
      const movedBy = movement()
      result.changes.push({
        ...base, change: 'removed', at: scanRef(passer.input), position: o.position, ...(movedBy ? { movedBy } : {}), confidence: 'low',
        evidence: [...(movedBy ? [movedBy.evidence[0]!] : []), last.observationId, passer.input.scan.scanId],
      })
    } else if (earlier.length > 0 && later.length > 0) {
      const movedBy = movement()
      if (!movedBy) continue
      const now = later.at(-1)!
      const scan = index.scans.get(now.scanId)
      result.changes.push({ ...base, change: 'moved', at: scan ? scanRef(scan) : index.lastSeen(thing), position: o.position, movedBy, confidence: movedBy.confidence, evidence: movedBy.evidence })
    } else if (later.length > 0) {
      // An earlier walk saw it, and a person hid that sighting: it is not new.
      if (thing.hidden?.some((s) => timeOf(s.observedAt) < since)) continue
      const first = later[0]!
      const looker = walksBefore.find(({ walk }) => walkedNear(walk, first.worldPos))
      if (!looker) {
        firstSeenUnwalked += 1
        continue
      }
      const scan = index.scans.get(first.scanId)
      result.changes.push({ ...base, change: 'new', at: scan ? scanRef(scan) : index.lastSeen(thing), position: o.position, confidence: 'low', evidence: [first.observationId, looker.input.scan.scanId] })
    }
  }
  result.changes.sort((a, b) => (b.at.capturedAt ?? '').localeCompare(a.at.capturedAt ?? '') || a.change.localeCompare(b.change) || a.label.localeCompare(b.label))
  if (result.changes.some((c) => c.change !== 'moved')) {
    notes.push(`An object is called gone when a later scan's walk passed within ${THING_COVERAGE_RADIUS_M} m of where it stood without the vision model seeing it, even if it had moved or appeared since that date first, and new when an earlier walk passed that close without seeing it. The vision model misses things, so both are guesses to check, not facts.`)
  }
  if (result.changes.some((c) => c.change === 'moved')) {
    notes.push(`An object moved when two sightings of it are at least ${THING_MOVED_MIN_M} ${units === 'session' ? 'session units' : 'm'} apart; a position from a depth reading or a hit test is a point on its surface, so a short move can be the sightings, not the object.`)
  }
  if (firstSeenUnwalked > 0) {
    notes.push(`${firstSeenUnwalked} object${firstSeenUnwalked === 1 ? ' was' : 's were'} seen for the first time in parts of the Place no earlier scan walked near, so ${firstSeenUnwalked === 1 ? 'it is' : 'they are'} not called new.`)
  }
  return result
}

// ── inventory and counts ───────────────────────────────────────────────────────────────────────────────────────────

export interface Fact {
  value: string
  basis: Basis
}

/** The facts an object states in words, each with its basis: what inventory, find_object and list_objects give. */
export type TextFacts = Partial<Record<'subcategory' | 'brand' | 'model' | 'condition', Fact>>

/** An object's text facts, on one line each, with where each came from as a basis; the ones it has none of are left out. */
export function textFactsOf(thing: PlaceThing): TextFacts {
  const facts = thing.facts ?? {}
  const sources = thing.factSources ?? {}
  const out: TextFacts = {}
  for (const key of ['subcategory', 'brand', 'model', 'condition'] as const) {
    const value = facts[key]
    if (typeof value === 'string' && value.trim()) out[key] = { value: oneLine(value), basis: basisOfFactSource(sources[key]) }
  }
  return out
}

/** `{ facts }` for an object that has any text facts, else nothing: a list does not carry an empty `facts` for each one without. */
export function factsField(thing: PlaceThing): { facts?: TextFacts } {
  const facts = textFactsOf(thing)
  return Object.keys(facts).length > 0 ? { facts } : {}
}

/** `objects` with each one's text facts from the things they were made from (`placeObjects` gives both), and no `facts` where it has none. */
export function withTextFacts<T extends { id: string }>(objects: readonly T[], things: readonly PlaceThing[]): Array<T & { facts?: TextFacts }> {
  const byId = new Map(things.map((thing) => [thing.object.id, thing]))
  return objects.map((object) => {
    const thing = byId.get(object.id)
    return thing ? { ...object, ...factsField(thing) } : object
  })
}

export interface InventoryItem {
  id: string
  label: string
  name?: string
  category: string
  facts: TextFacts
  colors: string[]
  materials: string[]
  size?: Figure<SizeValue>
  mass?: Figure
  capacity?: Figure
  value?: Figure
  sightings: number
  observations: string[]
}

export interface InventoryArea {
  area: AreaRef | null
  count: Figure
  /** The objects' values added up, one figure per currency; only when values are shared. */
  value?: Figure[]
  objects: InventoryItem[]
}

/** How a fact's number was reached, from where it came from. */
function factHow(basis: Basis): { method: Method; confidence: Confidence } {
  return basis === 'measured' ? { method: 'measured-fact', confidence: 'high' }
    : basis === 'user' ? { method: 'entered', confidence: 'medium' } : { method: 'vision-model', confidence: 'low' }
}

function factFigure(value: number | undefined, unit: string, basis: Basis, evidence: readonly string[], digits = 2): Figure | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const how = factHow(basis)
  return figure(round(value, digits), unit, basis, how.method, how.confidence, evidence)
}

function inventoryItem(thing: PlaceThing, values: boolean): InventoryItem {
  const o = thing.object
  const facts = thing.facts ?? {}
  const sources = thing.factSources ?? {}
  const mass = factFigure(facts.massG !== undefined ? facts.massG / 1000 : undefined, 'kg', basisOfFactSource(sources.massG), o.observations)
  const capacity = factFigure(facts.volumeMl !== undefined ? facts.volumeMl / 1000 : undefined, 'l', basisOfFactSource(sources.volumeMl), o.observations)
  // A currency is an ISO 4217 code; anything else a device wrote there is not one, and gives no figure.
  const currency = (facts.currency || 'USD').toUpperCase()
  const value = values && /^[A-Z]{3}$/.test(currency) ? factFigure(facts.estimatedValue, currency, basisOfFactSource(sources.estimatedValue), o.observations, 0) : undefined
  return {
    id: o.id,
    label: o.label,
    ...(o.name ? { name: o.name } : {}),
    category: o.category,
    facts: textFactsOf(thing),
    colors: o.colors,
    materials: o.materials,
    ...(o.size ? { size: o.size } : {}),
    ...(mass ? { mass } : {}),
    ...(capacity ? { capacity } : {}),
    ...(value ? { value } : {}),
    sightings: o.sightings,
    observations: o.observations,
  }
}

/** Objects grouped by the Area they were last seen in, in the order the Place lists its Areas; those in none last. */
function byArea<T>(things: readonly PlaceThing[], index: PlaceIndex, make: (area: PlaceArea | null, group: PlaceThing[]) => T): T[] {
  const groups = new Map<string | null, PlaceThing[]>()
  for (const thing of things) {
    const key = index.area(thing)?.areaId ?? null
    const group = groups.get(key) ?? []
    group.push(thing)
    groups.set(key, group)
  }
  const out: T[] = []
  for (const area of index.areas) {
    const group = groups.get(area.areaId)
    if (group) out.push(make(area, group))
  }
  const none = groups.get(null)
  if (none) out.push(make(null, none))
  return out
}

/** The objects' facts by Area. Values only when `values`: an inventory with values is a list of what is worth taking. */
export function inventoryByArea(things: readonly PlaceThing[], index: PlaceIndex, values: boolean): InventoryArea[] {
  return byArea(things, index, (area, group) => {
    const objects = group.map((thing) => inventoryItem(thing, values))
    const entry: InventoryArea = { area: area ? areaRef(area) : null, count: countFigure(group.map((t) => t.object)), objects }
    if (values) {
      const byCurrency = new Map<string, Figure[]>()
      for (const item of objects) if (item.value) byCurrency.set(item.value.unit, [...(byCurrency.get(item.value.unit) ?? []), item.value])
      entry.value = [...byCurrency.entries()].map(([currency, parts]) => figure(
        round(parts.reduce((sum, part) => sum + part.value, 0), 0),
        currency,
        weakestBasis(parts.map((part) => part.basis)),
        'sum-of-values',
        lowestConfidence(parts.map((part) => part.confidence)),
        parts.flatMap((part) => part.evidence),
      ))
    }
    return entry
  })
}

export interface AreaCount {
  area: AreaRef | null
  count: Figure
  byLabel: Array<{ label: string; count: Figure }>
}

/** How many objects each Area holds, by label. */
export function countsByArea(things: readonly PlaceThing[], index: PlaceIndex): AreaCount[] {
  return byArea(things, index, (area, group) => {
    const labels = new Map<string, PlaceObject[]>()
    for (const thing of group) labels.set(thing.object.label, [...(labels.get(thing.object.label) ?? []), thing.object])
    return {
      area: area ? areaRef(area) : null,
      count: countFigure(group.map((t) => t.object)),
      byLabel: [...labels.entries()]
        .map(([label, objects]) => ({ label, count: countFigure(objects) }))
        .sort((a, b) => b.count.value - a.count.value || a.label.localeCompare(b.label)),
    }
  })
}
