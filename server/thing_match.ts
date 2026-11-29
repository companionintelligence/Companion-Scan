import { identityMatrix, transformPoint } from '../src/world/geo.ts'
import { isInPlaceFrame, type PlaceFrameFacts } from '../src/world/frame-generations.ts'
import { type FactsWithSources, isFactsEmpty, mergeFacts, OBJECT_FACT_KEYS, sourcesFor } from '../src/shared/object-facts.ts'
import type {
  ObjectFacts, ObjectFactSources, ScanManifest, Thing, ThingObservation, Vec3, WorldProject,
} from '../src/world/types.ts'
import { CORE_LABELS, normalizeDetections } from './prompt.ts'

export const THING_MATCH_RADIUS_M = 0.75
export const THING_MOVED_MIN_M = 0.15
export const THING_COVERAGE_RADIUS_M = 3.0
export const MAX_THINGS_PER_WORLD = 5000

/**
 * Folds the capture canon in server/prompt.ts does not make, applied only to a
 * label that canon left alone. Never a key the canon already maps, and always
 * onto one of its CORE_LABELS, so the two can never disagree again: they did,
 * when this file folded tv and television onto monitor while the canon folds
 * television onto tv and keeps tv and monitor apart (FN-139). These belong in
 * prompt.ts's LABEL_SYNONYMS (and its twin in src/inference/prompt.ts); this
 * list goes when they move there.
 */
export const THING_ONLY_FOLDS: ReadonlyMap<string, string> = new Map([
  ['seat', 'chair'],
  ['stool', 'chair'],
  ['settee', 'sofa'],
  ['screen', 'monitor'],
  ['bookcase', 'shelf'],
])

/**
 * This file's normaliser before wave 14: the first word, through its own map.
 * Kept only to recognise a Thing stored under it (a tv stored as `monitor`, an
 * office chair stored as `office`), so a new sighting still matches it. It
 * never names a new Thing. One cost, the old behaviour kept for compatibility:
 * a Thing filed as `monitor` still takes a `tv` sighting inside the match
 * radius, however new the Thing is, since a label cannot say when it was
 * stored. Relabelling stored Things once would let this map go.
 */
const LEGACY_SYNONYMS = new Map<string, string>([
  ['armchair', 'chair'],
  ['seat', 'chair'],
  ['stool', 'chair'],
  ['couch', 'sofa'],
  ['settee', 'sofa'],
  ['tv', 'monitor'],
  ['television', 'monitor'],
  ['screen', 'monitor'],
  ['bookcase', 'shelf'],
])

export interface DetectionLike {
  targetId: string
  scanId: string
  sessionId: string | null
  label: string
  confidence?: number | null
  worldPos: Vec3
  observedAt?: string | null
  /**
   * The vision model's label when a person relabelled the object on the phone. Matching uses it, so a relabel ("Gran's
   * chair") does not file the object as a new kind of Thing; the observation keeps `label`, the name the person gave.
   */
  aiLabel?: string
  description?: string
  facts?: ObjectFacts
  factSources?: ObjectFactSources
}

export interface ThingMatchResult {
  things: Thing[]
  observations: ThingObservation[]
  artifacts: Array<{ type: string; label: string; metadata: Record<string, unknown> }>
}

/**
 * Whether a scan's detections may be matched to the Place's Things (D6). Only a scan measured in the Place frame
 * may: its detections are positions in that frame, so two of them are comparable. One that was never calibrated, or
 * calibrated with the one-point method, stands where its GPS fix and compass, or its own tapped point, put it, and
 * a position there cannot be told from a position in the Place frame: matched, it would merge Things that are
 * metres apart and duplicate Things that are one. It joins the matching when it is calibrated. Things already
 * made from such a scan are not taken away.
 *
 * So does a scan calibrated with two points whose commit wrote no Place frame and matched none (the floor check was bypassed): it
 * is placed by its own pair, and its positions are in no frame the Things' are in.
 */
export function scanTakesPartInThingMatching(scan: Pick<ScanManifest, 'calibrationMethod' | 'calibrationStatus'> & PlaceFrameFacts): boolean {
  return isInPlaceFrame(scan)
}

/**
 * The sentence a Thing-matching job adds to its result when it left scans out (D6), for the job list, which prints a
 * job's result: a Place whose scans are all uncalibrated has no Things made from them, and the list says why instead of
 * showing a job that did nothing. Nothing at all when no scan was left out.
 */
export function scansLeftOutNote(count: number): string {
  if (!Number.isInteger(count) || count < 1) return ''
  return count === 1
    ? ' 1 scan was left out: it is not in the Place frame.'
    : ` ${count} scans were left out: they are not in the Place frame.`
}

/**
 * The capture canon: `canonicalizeLabel` in server/prompt.ts (its synonyms, then
 * a last word that is a CORE_LABEL), lowercased and trimmed the way it is there.
 * It is private to that module, so it is reached through `normalizeDetections`,
 * which applies it to every label it keeps. Empty when the label is.
 */
export function captureCanon(label: string): string {
  const [det] = normalizeDetections([{ label, bbox: [0, 0, 1, 1], confidence: 1, description: '' }])
  return det?.label ?? ''
}

/**
 * The label a Thing is filed under. One canon for capture and for Things:
 *
 *  1. the leading name of a comma list (ADE20K's convention: `painting, picture`
 *     is a painting), lowercased;
 *  2. the capture canon, so `office chair`, `coffee table` and `couch` land
 *     where the VLM's own detections do;
 *  3. a fold the canon does not make (THING_ONLY_FOLDS);
 *  4. for a label still not a CORE_LABEL, its first word when that word is one
 *     through 2 or 3, so another producer's `television receiver` meets the
 *     VLM's `tv`, as it did when this took the first word;
 *  5. else the label as the canon left it.
 */
export function normalizeThingLabel(label: string): string {
  const lead = (label.split(',')[0] ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!lead) return 'object'
  const canon = captureCanon(lead) || lead
  if (CORE_LABELS.includes(canon)) return canon
  const folded = THING_ONLY_FOLDS.get(canon)
  if (folded) return folded
  const first = canon.split(' ')[0] ?? ''
  if (first && first !== canon) {
    const viaFirst = THING_ONLY_FOLDS.get(first) ?? captureCanon(first)
    if (CORE_LABELS.includes(viaFirst)) return viaFirst
  }
  return canon
}

/** What this file named a label before wave 14. Only for matching Things stored then; see LEGACY_SYNONYMS. */
export function legacyThingLabel(label: string): string {
  const token = label.toLowerCase().trim().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter(Boolean)[0] ?? 'object'
  return LEGACY_SYNONYMS.get(token) ?? token
}

/**
 * Whether a Thing filed under `thingLabel` is the same kind of thing as a
 * sighting of `label`: the same canon, or the name the old normaliser gave that
 * sighting, which is what a Thing stored before wave 14 carries.
 */
export function sameThingKind(thingLabel: string, label: string): boolean {
  return thingLabel === normalizeThingLabel(label) || thingLabel === legacyThingLabel(label)
}

/**
 * The Things near `pos` that a sighting of `label` could be. Those filed under
 * its canon, when there are any; only when there are none, those filed under
 * the old normaliser's name. The legacy name is a fallback, never a peer: a
 * stored `swivel` (the old first word) beside a `chair` would otherwise be two
 * candidates for every `swivel chair` sighting, and each rescan would mint
 * another Thing.
 */
export function thingCandidates<T extends Pick<Thing, 'canonicalLabel' | 'position'>>(
  things: readonly T[],
  label: string,
  pos: Vec3,
): T[] {
  const near = things.filter(thing => distance(thing.position, pos) <= THING_MATCH_RADIUS_M)
  const canonical = normalizeThingLabel(label)
  const byCanon = near.filter(thing => thing.canonicalLabel === canonical)
  if (byCanon.length > 0) return byCanon
  const legacy = legacyThingLabel(label)
  return legacy === canonical ? [] : near.filter(thing => thing.canonicalLabel === legacy)
}

/** One sidecar detection as thingLikesForScan takes it (server/world/sidecar_detections.ts reads them). */
export interface ScanDetectionInput {
  label: string
  confidence?: number | null
  worldPos: Vec3
  /** The GLB node's objectId, when the sidecar names it. */
  objectId?: string
  aiLabel?: string
  description?: string
  facts?: ObjectFacts
  factSources?: ObjectFactSources
}

/**
 * One scan's detections, ready for correspondence. Each position arrives in the scan's own
 * session frame, so it goes through the scan's localToWorld into the Place frame. Without
 * this, two sessions with different origins compared raw coordinates: the same object could
 * duplicate and unrelated objects could merge. A scan with no localToWorld (an older world)
 * keeps its session frame, the same as before.
 *
 * The targetId is the editor's id for the GLB node, `${scanId}:<node name>:lod`. A sidecar from 0.2.2 on names the node
 * (`objectId`); an older one does not, and the name is rebuilt as src/export/gltf.ts numbers its boxes, which holds only
 * while the sidecar lists every box in the GLB's order.
 */
export function thingLikesForScan(
  scan: { scanId: string; sessionId: string | null; capturedAt?: string | null; localToWorld?: number[] | null },
  withPositions: ReadonlyArray<ScanDetectionInput>,
): DetectionLike[] {
  const matrix = scan.localToWorld && scan.localToWorld.length === 16 ? scan.localToWorld : identityMatrix()
  return withPositions.map((detection, index) => {
    const safeName = detection.label.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '') || 'Object'
    const name = detection.objectId ?? `${safeName}_${String(index + 1).padStart(3, '0')}`
    return {
      scanId: scan.scanId,
      sessionId: scan.sessionId,
      targetId: `${scan.scanId}:${name}:lod`,
      label: detection.label,
      confidence: detection.confidence,
      worldPos: transformPoint(matrix, detection.worldPos),
      observedAt: scan.capturedAt,
      ...(detection.aiLabel ? { aiLabel: detection.aiLabel } : {}),
      ...(detection.description ? { description: detection.description } : {}),
      ...(detection.facts && !isFactsEmpty(detection.facts)
        ? { facts: detection.facts, factSources: detection.factSources ?? sourcesFor(detection.facts, 'vision') }
        : {}),
    }
  })
}

/** Only the facts a person gave (source 'user'), with their sources. */
function userFactsOf(facts: ObjectFacts | undefined, sources: ObjectFactSources | undefined): FactsWithSources {
  const out: FactsWithSources = { facts: {}, sources: {} }
  if (!facts || !sources) return out
  for (const key of OBJECT_FACT_KEYS) {
    if (sources[key] !== 'user' || facts[key] === undefined) continue
    ;(out.facts as Record<string, unknown>)[key] = facts[key]
    out.sources[key] = 'user'
  }
  return out
}

/**
 * A Thing's facts from its observations: mergeFacts over them from the least confident to the most, so at equal rank
 * the more confident observation's value replaces (a later sighting at equal confidence replaces an earlier one), and
 * a measured or a person's value is never replaced by a vision estimate. Then what a person gave the Thing before
 * (`previous`, its 'user' facts) is laid under them: a re-run never loses it, and a person's value an observation
 * carries now wins over it. Undefined when there are no facts at all.
 */
export function mergeThingFacts(
  observations: ReadonlyArray<Pick<ThingObservation, 'facts' | 'factSources' | 'confidence' | 'observedAt' | 'observationId'>>,
  previous?: Pick<Thing, 'facts' | 'factSources'>,
): FactsWithSources | undefined {
  const ordered = [...observations].sort((a, b) =>
    (a.confidence ?? 0) - (b.confidence ?? 0)
    || (a.observedAt ?? '').localeCompare(b.observedAt ?? '')
    || a.observationId.localeCompare(b.observationId))
  let merged: FactsWithSources = { facts: {}, sources: {} }
  for (const observation of ordered) {
    if (!observation.facts || isFactsEmpty(observation.facts)) continue
    const incoming = { facts: observation.facts, sources: observation.factSources ?? sourcesFor(observation.facts, 'vision') }
    merged = mergeFacts(merged, incoming, true)
  }
  merged = mergeFacts(merged, userFactsOf(previous?.facts, previous?.factSources), false)
  return isFactsEmpty(merged.facts) ? undefined : merged
}

/** The description of the most confident observation that has one (the latest, at equal confidence). */
function bestDescription(
  observations: ReadonlyArray<Pick<ThingObservation, 'description' | 'confidence' | 'observedAt'>>,
): string | undefined {
  let best: Pick<ThingObservation, 'description' | 'confidence' | 'observedAt'> | undefined
  for (const observation of observations) {
    if (!observation.description) continue
    if (!best
      || (observation.confidence ?? 0) > (best.confidence ?? 0)
      || ((observation.confidence ?? 0) === (best.confidence ?? 0) && (observation.observedAt ?? '') >= (best.observedAt ?? ''))) {
      best = observation
    }
  }
  return best?.description
}

export function runThingCorrespondence(
  world: Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'>,
  detections: DetectionLike[],
  now = new Date().toISOString(),
): ThingMatchResult {
  const things = new Map(world.things.map(thing => [thing.thingId, { ...thing, observationIds: [...thing.observationIds] }]))
  const observations = new Map(world.thingObservations.map(obs => [`${obs.scanId}:${obs.targetId}`, { ...obs }]))
  const artifacts: ThingMatchResult['artifacts'] = []

  for (const detection of detections) {
    // What kind of thing it is: the vision model's label when a person relabelled it, so the relabel does not split it.
    const kindLabel = detection.aiLabel || detection.label
    const canonical = normalizeThingLabel(kindLabel)
    const naturalKey = `${detection.scanId}:${detection.targetId}`
    const existingObservation = observations.get(naturalKey)
    const existingThing = existingObservation ? things.get(existingObservation.thingId) : null
    let thing = existingThing ?? uniqueCandidate([...things.values()], kindLabel, detection.worldPos)

    if (!thing) {
      if (things.size >= MAX_THINGS_PER_WORLD) throw new Error(`World has more than ${MAX_THINGS_PER_WORLD} things`)
      thing = {
        thingId: `thing-${crypto.randomUUID()}`,
        worldId: world.worldId,
        canonicalLabel: canonical,
        representativeTargetId: detection.targetId,
        position: detection.worldPos,
        firstSeenScanId: detection.scanId,
        lastSeenScanId: detection.scanId,
        observationIds: [],
        createdAt: now,
        updatedAt: now,
        origin: 'matcher',
        changeKind: 'new',
      }
      things.set(thing.thingId, thing)
    } else if (!existingThing) {
      const moved = distance(thing.position, detection.worldPos) >= THING_MOVED_MIN_M
      thing.lastSeenScanId = detection.scanId
      thing.updatedAt = now
      thing.changeKind = moved ? 'moved' : 'matched'
    }

    const observationId = existingObservation?.observationId ?? `thing-obs-${crypto.randomUUID()}`
    // The sighting's facts as its scan's sidecar gives them, with what a person gave the old row laid under them, so a
    // re-run against a sidecar that lost a person's value (an older export of the same walk) does not lose it.
    const facts = mergeFacts(
      { facts: detection.facts ?? {}, sources: detection.factSources ?? {} },
      userFactsOf(existingObservation?.facts, existingObservation?.factSources),
    )
    const description = detection.description ?? existingObservation?.description
    const observation: ThingObservation = {
      observationId,
      thingId: thing.thingId,
      scanId: detection.scanId,
      sessionId: detection.sessionId,
      targetId: detection.targetId,
      label: detection.label,
      canonicalLabel: canonical,
      confidence: detection.confidence ?? null,
      worldPos: detection.worldPos,
      observedAt: detection.observedAt ?? null,
      origin: existingObservation?.origin ?? 'matcher',
      ...(description ? { description } : {}),
      ...(!isFactsEmpty(facts.facts) ? { facts: facts.facts, factSources: facts.sources } : {}),
    }
    observations.set(naturalKey, observation)
    if (!thing.observationIds.includes(observationId)) thing.observationIds.push(observationId)
  }

  // Each Thing's facts and description, from all of its observations (this run's and the ones kept from before).
  const byThing = new Map<string, ThingObservation[]>()
  for (const observation of observations.values()) {
    const bucket = byThing.get(observation.thingId)
    if (bucket) bucket.push(observation)
    else byThing.set(observation.thingId, [observation])
  }
  for (const thing of things.values()) {
    const seen = byThing.get(thing.thingId) ?? []
    const merged = mergeThingFacts(seen, thing)
    if (merged) {
      thing.facts = merged.facts
      thing.factSources = merged.sources
    }
    const description = bestDescription(seen)
    if (description) thing.description = description
  }

  for (const detection of detections) {
    const kindLabel = detection.aiLabel || detection.label
    const canonical = normalizeThingLabel(kindLabel)
    const matches = thingCandidates([...things.values()], kindLabel, detection.worldPos)
    if (matches.length > 1) {
      artifacts.push({
        type: 'thing-ambiguity',
        label: `Ambiguous ${canonical}`,
        metadata: { scanId: detection.scanId, targetId: detection.targetId, candidates: matches.map(t => t.thingId) },
      })
    }
  }

  return { things: [...things.values()], observations: [...observations.values()], artifacts }
}

/** The one Thing near `pos` of the same kind as a sighting labelled `label`, or null when there is none or several. */
function uniqueCandidate(things: Thing[], label: string, pos: Vec3): Thing | null {
  const candidates = thingCandidates(things, label, pos)
  return candidates.length === 1 ? candidates[0] : null
}

function distance(a: Vec3, b: Vec3): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)
}

