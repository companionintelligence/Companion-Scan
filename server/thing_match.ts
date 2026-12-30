/*
 * The size-relative rule that decides whether a sighting is a Thing already on file (`sameObjectBySize`, MERGE_CENTER_FRACTION)
 * and the review flag on a Thing whose sightings spread too wide (`reviewOf`, REVIEW_SPREAD_FACTOR) are translated from
 * `deduplicate_detections` and the functions around it in openreality's core/vggt_slam/object_detector.py, at commit 86f545d
 * (lines 50 to 252 and 395 to 472): https://github.com/reality-opened/openreality. The rest of this file is not.
 *
 * What the translation changes: the candidate is a Thing and its representative is the sighting that made it
 * (`Thing.representativeTargetId`), not the most confident member of a cluster; two measured boxes may be as near as
 * THING_MOVED_MIN_M, and other pairs use the within-scan or cross-scan floor, where openreality has no metre threshold at all;
 * boxes that only touch are two objects (the overlap test is strict, openreality's is not); no fused box is made, since a Thing
 * keeps its sightings and its position as the matcher always set them; and there is no switch to turn the rule off.
 *
 * openreality's licence, which applies to what is translated:
 *
 * BSD 2-Clause License
 *
 * Copyright (c) 2026, Open Reality (reality-opened)
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 *
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the documentation
 *    and/or other materials provided with the distribution.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
import { identityMatrix, transformPoint } from '../src/world/geo.ts'
import { isInPlaceFrame, type PlaceFrameFacts } from '../src/world/frame-generations.ts'
import { decomposeMat4, isMatrix16 } from '../src/world/mat4.ts'
import { type FactsWithSources, isFactsEmpty, mergeFacts, OBJECT_FACT_KEYS, sourcesFor } from '../src/shared/object-facts.ts'
import { multiplyQuat } from '../src/shared/object-move.ts'
import { earliestSighting, latestSighting } from '../src/shared/thing_tags.ts'
import type {
  ObjectBox, ObjectFacts, ObjectFactSources, ObjectPlacement, ScanManifest, Thing, ThingChangeKind, ThingObservation, ThingReview, Vec3,
  WorldProject,
} from '../src/world/types.ts'
import { CORE_LABELS, normalizeDetections } from './prompt.ts'
import { MEASURED_BOX_BASES } from './world/sidecar_detections.ts'

export { earliestSighting, latestSighting }
export const THING_MATCH_RADIUS_M = 0.75
export const THING_MOVED_MIN_M = 0.15
export const THING_COVERAGE_RADIUS_M = 3.0
/**
 * The capture's own merge radius (DEDUP_RADIUS_M in src/spatial/resolver.ts, which imports three.js). This is the
 * within-scan fallback and the floor for estimated boxes. Across scans THING_MATCH_RADIUS_M also allows for alignment
 * error and objects that have moved.
 */
export const THING_SAME_SCAN_RADIUS_M = 0.4
export const MAX_THINGS_PER_WORLD = 5000
/**
 * Two sightings of one kind are one object when their boxes' centres are closer than this fraction of the mean of the two
 * boxes' longest sides (`sameObjectBySize`): the rule is size-relative, so a sofa seen from two sides is one object and two
 * chairs side by side are two.
 */
export const MERGE_CENTER_FRACTION = 0.6
/**
 * A Thing whose sightings spread over more than this many times the longest side of its representative's box is flagged for
 * review (`reviewOf`): that spread is the shape an over-merge takes, so it is shown rather than hidden.
 */
export const REVIEW_SPREAD_FACTOR = 1.5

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
  /** The sighting's box in the same frame as `worldPos` (the Place frame once `thingLikesForScan` has carried it), when it has one. */
  box?: ObjectBox
  /** How the capture found `worldPos`, when the sidecar says (`isGuessedPlacement`). */
  placement?: ObjectPlacement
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
 * The sentence a Thing-matching job adds to its result when sightings were left out because the capture could not
 * measure where the object stood (a guess is no position), so the job list says why a Place has fewer Things than a scan
 * has objects. Nothing at all when none was.
 */
export function guessedSightingsNote(count: number): string {
  if (!Number.isInteger(count) || count < 1) return ''
  return count === 1
    ? ' 1 sighting was left out: the scan could not measure where it stood.'
    : ` ${count} sightings were left out: the scan could not measure where they stood.`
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
  if (/^flower[- ]?beds?$/.test(lead)) return 'flower bed'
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

/** The longest of a box's three sides, metres. */
export function longestSide(box: Pick<ObjectBox, 'size'>): number {
  return Math.max(box.size.x, box.size.y, box.size.z)
}

/**
 * Whether a sighting with box `a` is the same object as a Thing whose representative has box `b`. Their centres are closer than
 * the larger of MERGE_CENTER_FRACTION of the mean of their longest sides and a floor (THING_MOVED_MIN_M when both boxes were
 * measured by the runtime, else the estimated floor for this scan or across scans),
 * or their boxes overlap: the distance between the centres is under half the sum of the sizes on every axis, each box taken
 * as axis-aligned whatever its rotation. Both comparisons are strict. Face contact alone does not count as overlap.
 */
export function sameObjectBySize(a: ObjectBox, b: ObjectBox, estimatedFloorM = THING_MATCH_RADIUS_M): boolean {
  const measured = MEASURED_BOX_BASES.has(a.basis) && MEASURED_BOX_BASES.has(b.basis)
  const reach = Math.max(MERGE_CENTER_FRACTION * (longestSide(a) + longestSide(b)) / 2, measured ? THING_MOVED_MIN_M : estimatedFloorM)
  const dx = Math.abs(a.center.x - b.center.x)
  const dy = Math.abs(a.center.y - b.center.y)
  const dz = Math.abs(a.center.z - b.center.z)
  if (Math.hypot(dx, dy, dz) < reach) return true
  return dx < (a.size.x + b.size.x) / 2 && dy < (a.size.y + b.size.y) / 2 && dz < (a.size.z + b.size.z) / 2
}

/**
 * The Things near `pos` that a sighting of `label` could be. Near is `sameObjectBySize` when the sighting has a box
 * (`bySize.box`) and the Thing's representative has one (`bySize.representativeBox`, the box of the sighting that made it):
 * each candidate is tested on its own representative, never on a box grown from several sightings, so Things cannot chain across
 * a room. Otherwise it is today's rule: the Thing's position within THING_MATCH_RADIUS_M of `pos`. Those filed under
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
  bySize?: { box: ObjectBox; representativeBox: (thing: T) => ObjectBox | undefined },
): T[] {
  const near = things.filter(thing => {
    const representative = bySize?.representativeBox(thing)
    return bySize && representative ? sameObjectBySize(bySize.box, representative) : distance(thing.position, pos) <= THING_MATCH_RADIUS_M
  })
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
  /** How the capture found `worldPos`, when the sidecar says (`isGuessedPlacement`). */
  placement?: ObjectPlacement
  /** The sidecar's oriented box (`obb`), in the scan's own frame like `worldPos`. */
  box?: ObjectBox
  aiLabel?: string
  description?: string
  facts?: ObjectFacts
  factSources?: ObjectFactSources
}

/**
 * A position the capture guessed. A capture that hit nothing (no depth, no scene, no surface under the tap) puts an
 * object a set distance along its camera's ray, at the camera's height: that is a bearing, not a place, and filed as
 * one it is a chair floating 1.4 m up, 2 m ahead. Only the 'fallback' placement is one.
 */
export function isGuessedPlacement(placement: ObjectPlacement | undefined): boolean {
  return placement === 'fallback'
}

/** How far apart the three axis scales of a placement may be, as a fraction of the first, and still be one scale. */
const SCALE_TOLERANCE = 1e-3

/**
 * A box in a scan's frame as the Place frame has it: the centre through the scan's `localToWorld`, the rotation turned by the
 * matrix's rotation, the sides scaled by the matrix's one scale. Undefined when the matrix is not a rotation with one positive
 * scale (a mirror, a skew or a scale that differs by axis would turn a box into something that is not one), or when a number
 * comes out that is not finite.
 */
export function boxInPlaceFrame(matrix: number[], box: ObjectBox): ObjectBox | undefined {
  if (!isMatrix16(matrix) || matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) return undefined
  const { rotation: turn, scale } = decomposeMat4(matrix)
  const s = scale.x
  if (!(s > 0) || Math.abs(scale.y - s) > SCALE_TOLERANCE * s || Math.abs(scale.z - s) > SCALE_TOLERANCE * s) return undefined
  // Equal lengths alone still allow shear. Test each column pair in units of the squared scale.
  const dot = (i: number, j: number) => matrix[i]! * matrix[j]! + matrix[i + 1]! * matrix[j + 1]! + matrix[i + 2]! * matrix[j + 2]!
  if (Math.max(Math.abs(dot(0, 4)), Math.abs(dot(0, 8)), Math.abs(dot(4, 8))) > 1e-6 * s * s) return undefined
  const turned = multiplyQuat(turn, box.rotation)
  const length = Math.hypot(turned.x, turned.y, turned.z, turned.w)
  const carried: ObjectBox = {
    center: transformPoint(matrix, box.center),
    rotation: { x: turned.x / length, y: turned.y / length, z: turned.z / length, w: turned.w / length },
    size: { x: box.size.x * s, y: box.size.y * s, z: box.size.z * s },
    basis: box.basis,
  }
  const numbers = [...Object.values(carried.center), ...Object.values(carried.rotation), ...Object.values(carried.size)]
  return numbers.every(Number.isFinite) && carried.size.x > 0 && carried.size.y > 0 && carried.size.z > 0 ? carried : undefined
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
 *
 * A detection's box goes through the same matrix (`boxInPlaceFrame`): its centre is moved, its rotation turned and its sides
 * scaled with the scan. One that cannot be carried is left off, and the sighting is matched as one with no box.
 */
export function thingLikesForScan(
  scan: { scanId: string; sessionId: string | null; capturedAt?: string | null; localToWorld?: number[] | null },
  withPositions: ReadonlyArray<ScanDetectionInput>,
): DetectionLike[] {
  const matrix = scan.localToWorld && scan.localToWorld.length === 16 ? scan.localToWorld : identityMatrix()
  return withPositions.map((detection, index) => {
    const safeName = detection.label.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '') || 'Object'
    const name = detection.objectId ?? `${safeName}_${String(index + 1).padStart(3, '0')}`
    const box = detection.box ? boxInPlaceFrame(matrix, detection.box) : undefined
    return {
      scanId: scan.scanId,
      sessionId: scan.sessionId,
      targetId: `${scan.scanId}:${name}:lod`,
      label: detection.label,
      confidence: detection.confidence,
      worldPos: transformPoint(matrix, detection.worldPos),
      observedAt: scan.capturedAt,
      ...(box ? { box } : {}),
      ...(detection.placement ? { placement: detection.placement } : {}),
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

/**
 * Where a Thing is: where the latest scan that saw it saw it, and the middle of those sightings when that scan saw it
 * more than once (the same object, seen from several sides). Undefined when there are no sightings.
 */
export function thingPositionFrom(
  sightings: ReadonlyArray<Pick<ThingObservation, 'scanId' | 'worldPos' | 'observedAt'>>,
): Vec3 | undefined {
  const latest = latestSighting(sightings)
  if (!latest) return undefined
  const there = sightings.filter(sighting => sighting.scanId === latest.scanId)
  const sum = there.reduce((total, sighting) => ({
    x: total.x + sighting.worldPos.x, y: total.y + sighting.worldPos.y, z: total.z + sighting.worldPos.z,
  }), { x: 0, y: 0, z: 0 })
  return { x: sum.x / there.length, y: sum.y / there.length, z: sum.z / there.length }
}

/**
 * What a Thing's sightings say of it now: where it is (`thingPositionFrom`), the scan that saw it last, and what changed
 * between the last two scans that saw it. 'new' when one scan has seen it, 'moved' when it is THING_MOVED_MIN_M or more
 * from where the scan before saw it (not from where it was first seen: an object that drifts a few centimetres a scan has
 * not moved at every scan), 'matched' when it is not. Undefined when there are no sightings.
 */
export function thingStateFrom(
  sightings: ReadonlyArray<Pick<ThingObservation, 'scanId' | 'worldPos' | 'observedAt'>>,
): { position: Vec3; lastSeenScanId: string; changeKind: ThingChangeKind } | undefined {
  const last = latestSighting(sightings)
  if (!last) return undefined
  const position = thingPositionFrom(sightings)!
  const before = thingPositionFrom(sightings.filter(sighting => sighting.scanId !== last.scanId))
  return {
    position,
    lastSeenScanId: last.scanId,
    changeKind: !before ? 'new' : distance(before, position) >= THING_MOVED_MIN_M ? 'moved' : 'matched',
  }
}

/**
 * Whether a Thing's sightings spread wider than one object of its size allows: the largest distance between any two of them
 * (the middle of its box when it has one, else its position) over REVIEW_SPREAD_FACTOR times the longest side of its
 * representative's box, or times THING_MATCH_RADIUS_M when the representative has none. Undefined for a Thing with fewer than two
 * sightings, and for one that is within its limit.
 */
export function reviewOf(
  thing: Pick<Thing, 'representativeTargetId'>,
  seen: ReadonlyArray<Pick<ThingObservation, 'targetId' | 'worldPos' | 'box'>>,
): ThingReview | undefined {
  if (seen.length < 2) return undefined
  const centres = seen.map(sighting => sighting.box?.center ?? sighting.worldPos)
  let spreadM = 0
  for (let i = 0; i < centres.length; i++) {
    for (let j = i + 1; j < centres.length; j++) spreadM = Math.max(spreadM, distance(centres[i]!, centres[j]!))
  }
  const representative = seen.find(sighting => sighting.targetId === thing.representativeTargetId)
  const limitM = REVIEW_SPREAD_FACTOR * (representative?.box ? longestSide(representative.box) : THING_MATCH_RADIUS_M)
  return spreadM > limitM ? { reason: 'member-spread', spreadM, limitM } : undefined
}

/** Sets or takes off a Thing's review flag as its sightings now say (`reviewOf`). */
export function settleReview(thing: Thing, seen: readonly ThingObservation[]): void {
  const review = reviewOf(thing, seen)
  if (review) thing.review = review
  else delete thing.review
}

export interface ThingPruneResult {
  things: Thing[]
  observations: ThingObservation[]
  /** The Things taken out, because no sighting of them was left. */
  droppedThingIds: string[]
  changed: boolean
}

/**
 * A Thing as the sightings that are left of it make it. Everything the matcher derives from sightings is derived again:
 * where it was first and last seen, where it is, whether it moved, its facts and its description. What a person gave it
 * stays (`mergeThingFacts` lays the Thing's own 'user' facts back under the sightings'), and what only a sighting that
 * is gone said does not.
 */
export function thingFromSightings(thing: Thing, seen: readonly ThingObservation[], now: string): Thing {
  const present = new Set(seen.map(sighting => sighting.observationId))
  const next: Thing = { ...thing, observationIds: thing.observationIds.filter(id => present.has(id)), updatedAt: now }
  for (const sighting of seen) {
    if (!next.observationIds.includes(sighting.observationId)) next.observationIds.push(sighting.observationId)
  }
  const merged = mergeThingFacts(seen, thing)
  delete next.facts
  delete next.factSources
  if (merged) {
    next.facts = merged.facts
    next.factSources = merged.sources
  }
  const first = earliestSighting(seen)
  const last = latestSighting(seen)
  if (!first || !last) {
    // A Thing a person placed, with no sighting left: its own words stay.
    delete next.review
    return next
  }
  const description = bestDescription(seen)
  if (description) next.description = description
  else delete next.description
  next.firstSeenScanId = first.scanId
  if (!seen.some(sighting => sighting.targetId === thing.representativeTargetId)) next.representativeTargetId = first.targetId
  settleReview(next, seen)
  Object.assign(next, thingStateFrom(seen)!)
  return next
}

/**
 * The Things of a world with some of their sightings taken out: those `keep` says no to. Each Thing that lost one is made
 * again from the sightings it has left (`thingFromSightings`), and a Thing none is left of goes, unless a person made it
 * (`origin: 'user'`). Pure: the arguments are not changed, and nothing is returned changed when there was nothing to
 * take out, so running it again is a no-op.
 */
export function pruneThingSightings(
  world: { things?: Thing[]; thingObservations?: ThingObservation[] },
  keep: (sighting: ThingObservation) => boolean,
  now = new Date().toISOString(),
): ThingPruneResult {
  const things = world.things ?? []
  const stored = world.thingObservations ?? []
  const observations = stored.filter(keep)
  if (observations.length === stored.length) return { things, observations: stored, droppedThingIds: [], changed: false }

  const lost = new Set(stored.filter(observation => !keep(observation)).map(observation => observation.thingId))
  const left = new Map<string, ThingObservation[]>()
  for (const observation of observations) {
    const bucket = left.get(observation.thingId)
    if (bucket) bucket.push(observation)
    else left.set(observation.thingId, [observation])
  }
  const kept: Thing[] = []
  const droppedThingIds: string[] = []
  for (const thing of things) {
    if (!lost.has(thing.thingId)) {
      kept.push(thing)
      continue
    }
    const seen = left.get(thing.thingId) ?? []
    if (seen.length === 0 && thing.origin !== 'user') droppedThingIds.push(thing.thingId)
    else kept.push(thingFromSightings(thing, seen, now))
  }
  return { things: kept, observations, droppedThingIds, changed: true }
}

/**
 * What a world keeps of the scans it no longer holds: nothing. The sightings of a scan that has been deleted, or filed
 * under another Place, go, and each Thing that lost one is made again from the sightings it has left, so the scan's
 * positions, capture date, facts and description stop being the Thing's. A Thing no remaining scan saw goes with them,
 * unless a person made it. `heldScanIds` are the ids the world's scans have and had (both `scanId` and `legacyScanId`).
 */
export function pruneThingsToScans(
  world: { things?: Thing[]; thingObservations?: ThingObservation[] },
  heldScanIds: ReadonlySet<string>,
  now = new Date().toISOString(),
): ThingPruneResult {
  return pruneThingSightings(world, observation => heldScanIds.has(observation.scanId), now)
}

export interface MeasuredSightings {
  things: Thing[]
  observations: ThingObservation[]
  /** The detections that may be matched: those whose position the capture measured. */
  detections: DetectionLike[]
  /** The Things taken out, because only a guess had put them anywhere. */
  droppedThingIds: string[]
}

/**
 * Sets aside the sightings whose position the capture only guessed (`isGuessedPlacement`): they are not matched to a
 * Thing, they do not make one, and an earlier run's sighting of the same object (an observation of the same scan and
 * target) is taken out of the world with each Thing that only it held, unless a person made it, so a world filed before the
 * placement was read is made right by the next run. What stays is matched as before. Nothing about a guess is lost
 * from the scan: its sidecar still lists the object, and the inventory lists it with no position. Pure; the arguments
 * come back as they went in when no detection is a guess.
 */
export function withoutGuessedSightings(
  world: { things: Thing[]; thingObservations: ThingObservation[] },
  detections: readonly DetectionLike[],
  now = new Date().toISOString(),
): MeasuredSightings {
  const guessed = new Set(detections.filter(detection => isGuessedPlacement(detection.placement)).map(naturalKey))
  if (guessed.size === 0) return { things: world.things, observations: world.thingObservations, detections: [...detections], droppedThingIds: [] }
  const pruned = pruneThingSightings(world, observation => !guessed.has(`${observation.scanId}:${observation.targetId}`), now)
  return {
    things: pruned.things,
    observations: pruned.observations,
    detections: detections.filter(detection => !isGuessedPlacement(detection.placement)),
    droppedThingIds: pruned.droppedThingIds,
  }
}

/** What one run of the matcher works on: the Things and sightings it started with, and what it adds. */
interface MatchRun {
  worldId: string
  things: Map<string, Thing>
  observations: Map<string, ThingObservation>
  /** Each Thing's sightings (by observationId, in the order they were filed): what its position is made from. */
  sightings: Map<string, Map<string, ThingObservation>>
  artifacts: ThingMatchResult['artifacts']
  now: string
}

const naturalKey = (detection: Pick<DetectionLike, 'scanId' | 'targetId'>): string => `${detection.scanId}:${detection.targetId}`

/**
 * Files a detection as an observation of `thing`, under the id its natural key already has. The sighting's facts are the
 * scan sidecar's, with what a person gave the old row laid under them, so a re-run against a sidecar that lost a person's
 * value (an older export of the same walk) does not lose it.
 */
function writeObservation(run: MatchRun, detection: DetectionLike, thing: Thing): void {
  const key = naturalKey(detection)
  const existing = run.observations.get(key)
  const observationId = existing?.observationId ?? `thing-obs-${crypto.randomUUID()}`
  const facts = mergeFacts(
    { facts: detection.facts ?? {}, sources: detection.factSources ?? {} },
    userFactsOf(existing?.facts, existing?.factSources),
  )
  const description = detection.description ?? existing?.description
  const observation: ThingObservation = {
    observationId,
    thingId: thing.thingId,
    scanId: detection.scanId,
    sessionId: detection.sessionId,
    targetId: detection.targetId,
    label: detection.label,
    canonicalLabel: normalizeThingLabel(detection.aiLabel || detection.label),
    confidence: detection.confidence ?? null,
    worldPos: detection.worldPos,
    observedAt: detection.observedAt ?? null,
    origin: existing?.origin ?? 'matcher',
    ...(detection.box ? { box: detection.box } : {}),
    ...(detection.placement ? { placement: detection.placement } : {}),
    ...(description ? { description } : {}),
    ...(!isFactsEmpty(facts.facts) ? { facts: facts.facts, factSources: facts.sources } : {}),
  }
  // A sighting that changes Thing leaves the first one's list.
  if (existing && existing.thingId !== thing.thingId) {
    const previous = run.things.get(existing.thingId)
    if (previous) previous.observationIds = previous.observationIds.filter(id => id !== observationId)
    run.sightings.get(existing.thingId)?.delete(observationId)
  }
  run.observations.set(key, observation)
  const held = run.sightings.get(thing.thingId)
  if (held) held.set(observationId, observation)
  else run.sightings.set(thing.thingId, new Map([[observationId, observation]]))
  if (!thing.observationIds.includes(observationId)) thing.observationIds.push(observationId)
}

/**
 * Puts a Thing where its sightings say it is, for the matching that comes next. A Thing a person made is where the person
 * put it, and one with no sighting is where it was.
 */
function settlePosition(run: MatchRun, thing: Thing): void {
  if (thing.origin === 'user') return
  const seen = run.sightings.get(thing.thingId)
  const position = seen ? thingPositionFrom([...seen.values()]) : undefined
  if (position) thing.position = position
}

/**
 * One scan's detections, matched to the Things on file.
 *
 *  1. Retain filed sightings with their Thing, splitting old over-merges under the same rule used for fresh sightings.
 *     Keep the representative first and never move a pinned sighting.
 *  2. Assign new sightings to free Things of their kind, nearest candidate pair first. Record ambiguous choices.
 *  3. Match remaining sightings against this scan's anchors (`sameScanDistance`), else make new Things.
 */
function matchScan(run: MatchRun, scanId: string, group: DetectionLike[], retained: readonly ThingObservation[]): void {
  const { things, observations } = run
  const kindOf = (detection: DetectionLike): string => detection.aiLabel || detection.label

  // 1. Sightings on file. `anchors` is where each Thing's sightings of this scan stand, for rule 3.
  const onFile = new Map<string, DetectionLike[]>()
  const filed = new Set<DetectionLike>()
  for (const detection of group) {
    const existing = observations.get(naturalKey(detection))
    if (!existing || !things.has(existing.thingId)) continue
    filed.add(detection)
    const list = onFile.get(existing.thingId)
    if (list) list.push(detection)
    else onFile.set(existing.thingId, [detection])
  }
  const anchors = new Map<string, DetectionLike[]>()
  const released = new Set<DetectionLike>()
  for (const [thingId, sightings] of onFile) {
    const thing = things.get(thingId)!
    const ordered = [...sightings].sort((a, b) => Number(b.targetId === thing.representativeTargetId) - Number(a.targetId === thing.representativeTargetId))
    const kept: DetectionLike[] = []
    for (const detection of ordered) {
      const pinned = observations.get(naturalKey(detection))!.origin === 'user'
      // Adding box metadata must not split an existing assignment that passed the capture radius.
      if (kept.length > 0 && !pinned && sameScanDistance(detection, kept, true) === Infinity) {
        released.add(detection)
        continue
      }
      kept.push(detection)
      writeObservation(run, detection, thing)
    }
    anchors.set(thingId, kept)
  }
  const claim = (thing: Thing, at: DetectionLike): void => {
    const held = anchors.get(thing.thingId)
    if (held) held.push(at)
    else anchors.set(thing.thingId, [at])
  }
  // A partial rerun can omit a sighting that is still on file. That Thing
  // already belongs to this scan and is only available at same-scan range.
  // Keep its original box first and never rewrite the omitted sighting.
  for (const sighting of retained) {
    const thing = things.get(sighting.thingId)
    if (!thing) continue
    if (thing.representativeTargetId === sighting.targetId) {
      anchors.set(thing.thingId, [sighting, ...(anchors.get(thing.thingId) ?? [])])
    } else if (!onFile.has(sighting.thingId)) claim(thing, sighting)
  }
  const fresh = group.filter(detection => !filed.has(detection) || released.has(detection))

  // 2. The nearest pairs of new sighting and free Thing first.
  const order = new Map([...things.keys()].map((id, index) => [id, index]))
  const free = [...things.values()].filter(thing => !anchors.has(thing.thingId))
  // The box of each free Thing's representative: the sighting that made it. A free Thing has no sighting of this scan, so these
  // do not change while the scan is matched.
  const representativeBoxes = new Map<string, ObjectBox | undefined>()
  const representativeBox = (thing: Thing): ObjectBox | undefined => {
    if (!representativeBoxes.has(thing.thingId)) {
      const held = run.sightings.get(thing.thingId)?.values() ?? []
      representativeBoxes.set(thing.thingId, [...held].find(sighting => sighting.targetId === thing.representativeTargetId)?.box)
    }
    return representativeBoxes.get(thing.thingId)
  }
  const pairs: Array<{ index: number; thing: Thing; d: number }> = []
  const candidates = new Map<number, Thing[]>()
  fresh.forEach((detection, index) => {
    const found = thingCandidates(free, kindOf(detection), detection.worldPos, detection.box ? { box: detection.box, representativeBox } : undefined)
    if (found.length > 1) candidates.set(index, found)
    for (const thing of found) pairs.push({ index, thing, d: distance(thing.position, detection.worldPos) })
  })
  pairs.sort((a, b) => a.d - b.d || a.index - b.index || order.get(a.thing.thingId)! - order.get(b.thing.thingId)!)
  const matched = new Map<number, Thing>()
  const taken = new Set<string>()
  for (const pair of pairs) {
    if (matched.has(pair.index) || taken.has(pair.thing.thingId)) continue
    matched.set(pair.index, pair.thing)
    taken.add(pair.thing.thingId)
  }

  // Reserve all winning sightings before checking repeats. Otherwise a
  // crop that precedes its nearer, winning view can create a duplicate.
  // Keep the actual writes in sidecar order for the existing facts rules.
  for (const [index, thing] of matched) claim(thing, fresh[index]!)

  // Each new sighting in turn: its match, else the same object seen again (3), else a Thing of its own.
  fresh.forEach((detection, index) => {
    let thing = matched.get(index)
    if (thing) {
      // From where the sightings so far put the Thing (the last scan to see it), not from where it was first seen.
      const moved = distance(thing.position, detection.worldPos) >= THING_MOVED_MIN_M
      thing.updatedAt = run.now
      thing.changeKind = moved ? 'moved' : 'matched'
    } else {
      let nearest = Infinity
      for (const [thingId, sights] of anchors) {
        const held = things.get(thingId)!
        if (!sameThingKind(held.canonicalLabel, kindOf(detection))) continue
        const d = sameScanDistance(detection, sights)
        if (d < nearest) {
          nearest = d
          thing = held
        }
      }
    }
    if (!thing) {
      if (things.size >= MAX_THINGS_PER_WORLD) throw new Error(`World has more than ${MAX_THINGS_PER_WORLD} things`)
      thing = {
        thingId: `thing-${crypto.randomUUID()}`,
        worldId: run.worldId,
        canonicalLabel: normalizeThingLabel(kindOf(detection)),
        representativeTargetId: detection.targetId,
        position: detection.worldPos,
        firstSeenScanId: detection.scanId,
        lastSeenScanId: detection.scanId,
        observationIds: [],
        createdAt: run.now,
        updatedAt: run.now,
        origin: 'matcher',
        changeKind: 'new',
      }
      things.set(thing.thingId, thing)
    }
    if (!matched.has(index)) claim(thing, detection)
    writeObservation(run, detection, thing)

    const found = candidates.get(index)
    if (found) {
      run.artifacts.push({
        type: 'thing-ambiguity',
        label: `Ambiguous ${normalizeThingLabel(kindOf(detection))}`,
        metadata: {
          scanId,
          targetId: detection.targetId,
          candidates: [...found]
            .sort((a, b) => distance(a.position, detection.worldPos) - distance(b.position, detection.worldPos) || order.get(a.thingId)! - order.get(b.thingId)!)
            .map(candidate => candidate.thingId),
          chosen: thing.thingId,
        },
      })
    }
  })

  // Each Thing this scan saw is where its sightings put it now, for the scans that come after.
  for (const thingId of anchors.keys()) settlePosition(run, things.get(thingId)!)
}

export function runThingCorrespondence(
  world: Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'>,
  detections: DetectionLike[],
  now = new Date().toISOString(),
): ThingMatchResult {
  const things = new Map(world.things.map(thing => [thing.thingId, { ...thing, observationIds: [...thing.observationIds] }]))
  const observations = new Map(world.thingObservations.map(obs => [`${obs.scanId}:${obs.targetId}`, { ...obs }]))
  const sightings = new Map<string, Map<string, ThingObservation>>()
  for (const observation of observations.values()) {
    const held = sightings.get(observation.thingId)
    if (held) held.set(observation.observationId, observation)
    else sightings.set(observation.thingId, new Map([[observation.observationId, observation]]))
  }
  const artifacts: ThingMatchResult['artifacts'] = []
  const run: MatchRun = { worldId: world.worldId, things, observations, sightings, artifacts, now }

  // A Thing is where it was last seen, so what is matched next is matched against that, not against where it was first seen.
  for (const thing of things.values()) settlePosition(run, thing)

  // One scan at a time, the oldest first: an object that drifts from scan to scan is followed in the order it drifted, whatever
  // order the world lists its scans in (newest first, as the server lists files). Scans with no time, or the same time, keep
  // the order they came in.
  const byScan = new Map<string, DetectionLike[]>()
  for (const detection of detections) {
    const group = byScan.get(detection.scanId)
    if (group) group.push(detection)
    else byScan.set(detection.scanId, [detection])
  }
  const capturedAt = (group: readonly DetectionLike[]): number => {
    const time = Date.parse(group[0]?.observedAt ?? '')
    return Number.isNaN(time) ? -Infinity : time
  }
  const inOrder = [...byScan].sort(([, a], [, b]) => (capturedAt(a) < capturedAt(b) ? -1 : capturedAt(a) > capturedAt(b) ? 1 : 0))
  const incoming = new Set(detections.map(naturalKey))
  const retained = new Map<string, ThingObservation[]>()
  for (const [key, sighting] of observations) {
    if (!byScan.has(sighting.scanId) || incoming.has(key)) continue
    const bucket = retained.get(sighting.scanId)
    if (bucket) bucket.push(sighting)
    else retained.set(sighting.scanId, [sighting])
  }
  for (const [scanId, group] of inOrder) matchScan(run, scanId, group, retained.get(scanId) ?? [])

  // Each Thing as its sightings (this run's and the ones kept from before) make it: its facts and description, and, for one the
  // matcher made, where it is and the scan that saw it last.
  for (const thing of things.values()) {
    const seen = [...(sightings.get(thing.thingId)?.values() ?? [])]
    const merged = mergeThingFacts(seen, thing)
    if (merged) {
      thing.facts = merged.facts
      thing.factSources = merged.sources
    }
    const description = bestDescription(seen)
    if (description) thing.description = description
    settleReview(thing, seen)
    const state = thing.origin === 'user' ? undefined : thingStateFrom(seen)
    if (state) {
      thing.position = state.position
      thing.lastSeenScanId = state.lastSeenScanId
      // Once two scans have seen it, whether it moved is what the sightings say: a scan placed again since the last run moves
      // its sightings, and so the Thing, which is a change a run over the same sightings has to report too.
      if (new Set(seen.map(sighting => sighting.scanId)).size > 1) thing.changeKind = state.changeKind
    }
  }

  return { things: [...things.values()], observations: [...observations.values()], artifacts }
}

function distance(a: Vec3, b: Vec3): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)
}

/** Distance for repeat views in a single scan, or Infinity if they cannot match. Use the first box so a series
 * of overlapping views cannot bridge the room. Without both boxes keep the original nearest-position test. */
function sameScanDistance(detection: DetectionLike, held: readonly DetectionLike[], alreadyFiled = false): number {
  const anchor = held[0]?.box
  if (anchor && detection.box) {
    if (sameObjectBySize(detection.box, anchor, THING_SAME_SCAN_RADIUS_M)) return distance(detection.box.center, anchor.center)
    if (!alreadyFiled) return Infinity
  }
  let best = Infinity
  for (const other of held) best = Math.min(best, distance(detection.worldPos, other.worldPos))
  return best <= THING_SAME_SCAN_RADIUS_M ? best : Infinity
}

