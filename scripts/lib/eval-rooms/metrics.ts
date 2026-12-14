/**
 * The metrics of the room evaluation harness. Definitions are in docs/testing/EVALUATION_ROOMS.md; in short:
 *
 *  - Overlap F1: boxes are matched one to one by an optimal assignment (assignment.ts) among the pairs whose
 *    label-aware 3D overlap is at least the threshold. A matched pair is a true positive, an unmatched prediction a false
 *    positive, an unmatched truth box a false negative. Precision, recall and F1 follow; counts are pooled over scans and
 *    rooms, not averaged. A prediction with no size has no box to overlap and is counted apart.
 *  - AP: the area under the interpolated precision-recall curve, per label, with predictions ranked by score and matched
 *    greedily to the best free truth box at or above the threshold (the COCO way); the mean over the labels the truth
 *    has. Skipped when a scored prediction set has a box with no score.
 *  - Layout: the same F1 over planes, each turned into a thin box of a fixed thickness, matched by kind.
 *  - Identity: two or more scans of one room go through Scan's own matcher (`runThingCorrespondence`,
 *    server/thing_match.ts). A pair of sightings from different scans is a true pair when both depict the same truth
 *    object, and a predicted pair when the matcher filed both under one Thing. Precision and recall are over those pairs.
 *  - Scale: the relative error of the distance a prediction gives between two named points against the distance
 *    somebody measured.
 *  - Relations: the share of the truth's relations that the matched predicted boxes still satisfy.
 *
 * A ratio with nothing to divide by is null, not 0 or 1.
 */
import { runThingCorrespondence, thingLikesForScan, type DetectionLike } from '../../../server/thing_match.ts'
import type { ObjectBox } from '../../../src/world/types.ts'
import { bestOneToOne } from './assignment.ts'
import type { Measurement, Plane, PredictionSet, Relation, ScalePair, TruthRoom } from './format.ts'
import { distance3, intersectionVolume, iou3d, isSized, labelAwareIou, volume, type Box3, type SizedBox, type Vec3 } from './geometry.ts'

export type LabelMode = 'aware' | 'ignore'

export interface EvalOptions {
  /** Overlap thresholds, each in (0, 1]. */
  ious: number[]
  labels: LabelMode
  /** The thickness a plane is given for the layout overlap, metres. */
  layoutThicknessM: number
  /** The overlap at or above which a sighting is taken to depict a truth object. */
  identityIou: number
  /** Give the Thing matcher each sighting's box (its size and turn), as a scan's sidecar does, and not only its position. Off by default. */
  thingSizes?: boolean
}

export const DEFAULT_IOUS = [0.25, 0.5]
export const DEFAULT_LAYOUT_THICKNESS_M = 0.3
/** How far a supported box may sit from the top of its support, and from the support's footprint, metres. */
export const RELATION_TOLERANCE_M = 0.1
/** How far outside a truth box a point prediction may be and still depict it, metres. */
export const POINT_MARGIN_M = 0.1
/** The time the matcher is given, so a run does not depend on the clock. */
const MATCH_TIME = '2000-01-01T00:00:00.000Z'

export function defaultOptions(overrides: Partial<EvalOptions> = {}): EvalOptions {
  const ious = overrides.ious ?? DEFAULT_IOUS
  return { ious, labels: 'aware', layoutThicknessM: DEFAULT_LAYOUT_THICKNESS_M, identityIou: Math.min(...ious), ...overrides }
}

// ── Rates ───────────────────────────────────────────────────────────────────────────────────────

export interface Counts {
  tp: number
  fp: number
  fn: number
}

export interface Rates {
  precision: number | null
  recall: number | null
  f1: number | null
}

const ratio = (numerator: number, denominator: number): number | null => (denominator > 0 ? numerator / denominator : null)

export function rates({ tp, fp, fn }: Counts): Rates {
  return { precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), f1: ratio(2 * tp, 2 * tp + fp + fn) }
}

// ── Overlap F1 and AP ───────────────────────────────────────────────────────────────────────────

/** One scan's truth and prediction, the unit the overlap metrics are pooled over. */
export interface ImageSet {
  truth: SizedBox[]
  predicted: Box3[]
}

export interface Matched {
  truthIndex: number
  predictedIndex: number
  iou: number
}

const overlapOf = (labels: LabelMode) => (labels === 'aware' ? labelAwareIou : iou3d)

/** The optimal one-to-one matches between truth boxes and sized predictions at one threshold. */
export function matchBoxes(truth: readonly SizedBox[], predicted: readonly SizedBox[], threshold: number, labels: LabelMode): Matched[] {
  const overlap = overlapOf(labels)
  const matrix = truth.map((t) => predicted.map((p) => overlap(t, p)))
  return bestOneToOne(matrix, threshold).map(({ row, column, overlap: iou }) => ({ truthIndex: row, predictedIndex: column, iou }))
}

export interface ThresholdScore extends Counts, Rates {
  threshold: number
  /** The mean overlap of the matched pairs. */
  meanIou: number | null
}

export interface ApScore {
  /** False when the predictions carry no scores for it. */
  available: boolean
  reason?: string
  byIou: Array<{ threshold: number; ap: number | null; perLabel: Record<string, number> }>
}

export interface DetectionScore {
  truthObjects: number
  /** Predictions with a size, the ones the overlap is computed for. */
  predictedObjects: number
  /** Predictions with no size, left out of the overlap metrics. */
  unsizedPredictions: number
  /** Predictions that were turned into their axis-aligned bound because they lean (see geometry.ts). */
  tiltedPredictions: number
  byIou: ThresholdScore[]
  ap: ApScore
}

function countsAt(images: readonly ImageSet[], threshold: number, labels: LabelMode): ThresholdScore {
  let tp = 0
  let fp = 0
  let fn = 0
  let overlapSum = 0
  for (const image of images) {
    const predicted = image.predicted.filter(isSized)
    const pairs = matchBoxes(image.truth, predicted, threshold, labels)
    tp += pairs.length
    fp += predicted.length - pairs.length
    fn += image.truth.length - pairs.length
    overlapSum += pairs.reduce((sum, pair) => sum + pair.iou, 0)
  }
  return { threshold, tp, fp, fn, ...rates({ tp, fp, fn }), meanIou: ratio(overlapSum, tp) }
}

interface Ranked {
  score: number
  hit: boolean
  order: number
}

/** The area under the precision-recall curve with the precision made monotone (the all-points interpolation). */
function areaUnderCurve(ranked: Ranked[], truthTotal: number): number {
  const ordered = [...ranked].sort((a, b) => b.score - a.score || a.order - b.order)
  let hits = 0
  const precision: number[] = []
  const recall: number[] = []
  ordered.forEach((item, index) => {
    if (item.hit) hits++
    precision.push(hits / (index + 1))
    recall.push(hits / truthTotal)
  })
  for (let i = precision.length - 2; i >= 0; i--) precision[i] = Math.max(precision[i]!, precision[i + 1]!)
  let area = 0
  let previousRecall = 0
  precision.forEach((value, i) => {
    area += (recall[i]! - previousRecall) * value
    previousRecall = recall[i]!
  })
  return area
}

function averagePrecisionAt(images: readonly ImageSet[], threshold: number, labels: LabelMode): { ap: number | null; perLabel: Record<string, number> } {
  const groupOf = (box: Box3): string => (labels === 'aware' ? box.label : '*')
  const ranked = new Map<string, Ranked[]>()
  const truthTotal = new Map<string, number>()
  let order = 0
  for (const image of images) {
    for (const t of image.truth) truthTotal.set(groupOf(t), (truthTotal.get(groupOf(t)) ?? 0) + 1)
    const groups = new Map<string, SizedBox[]>()
    for (const p of image.predicted.filter(isSized)) groups.set(groupOf(p), [...(groups.get(groupOf(p)) ?? []), p])
    for (const [group, predictions] of groups) {
      const truths = image.truth.filter((t) => groupOf(t) === group)
      const taken = new Set<number>()
      const list = ranked.get(group) ?? []
      for (const p of [...predictions].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))) {
        let best = -1
        let bestOverlap = 0
        truths.forEach((t, index) => {
          if (taken.has(index)) return
          const overlap = iou3d(t, p)
          if (overlap >= threshold && overlap > bestOverlap) {
            best = index
            bestOverlap = overlap
          }
        })
        if (best >= 0) taken.add(best)
        list.push({ score: p.score ?? 0, hit: best >= 0, order: order++ })
      }
      ranked.set(group, list)
    }
  }
  const perLabel: Record<string, number> = {}
  for (const [group, total] of [...truthTotal].sort(([a], [b]) => a.localeCompare(b))) perLabel[group] = areaUnderCurve(ranked.get(group) ?? [], total)
  const values = Object.values(perLabel)
  return { ap: values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length, perLabel }
}

export function scoreDetections(images: readonly ImageSet[], options: Pick<EvalOptions, 'ious' | 'labels'>): DetectionScore {
  const all = images.flatMap((image) => image.predicted)
  const sized = all.filter(isSized)
  const unscored = sized.some((box) => box.score === undefined)
  return {
    truthObjects: images.reduce((sum, image) => sum + image.truth.length, 0),
    predictedObjects: sized.length,
    unsizedPredictions: all.length - sized.length,
    tiltedPredictions: all.filter((box) => box.tilted === true).length,
    byIou: options.ious.map((threshold) => countsAt(images, threshold, options.labels)),
    ap: unscored
      ? { available: false, reason: 'some predictions have no score', byIou: [] }
      : { available: true, byIou: options.ious.map((threshold) => ({ threshold, ...averagePrecisionAt(images, threshold, options.labels) })) },
  }
}

// ── Layout ──────────────────────────────────────────────────────────────────────────────────────

/** A plane as the thin box the layout overlap is computed on: the plane's own extents, and `thickness` through it. */
export function planeToBox(plane: Plane, thickness: number): SizedBox {
  const [a, b] = plane.size
  const horizontal = plane.kind === 'floor' || plane.kind === 'ceiling'
  return {
    id: plane.id,
    label: plane.kind,
    center: plane.center,
    size: horizontal ? [a, thickness, b] : [a, b, thickness],
    yaw: plane.yaw,
    ...(plane.score === undefined ? {} : { score: plane.score }),
  }
}

// ── Scale ───────────────────────────────────────────────────────────────────────────────────────

export interface ScaleRow {
  scanId: string
  name: string
  truthM: number
  predictedM: number
  /** (predicted - truth) / truth, as a percentage. */
  errorPct: number
}

export interface ScaleScore {
  /** Truth pairs times scans. */
  expected: number
  /** Of those, the ones the prediction gave a distance for. */
  measured: number
  /** The mean of the absolute relative errors, percent. */
  meanAbsErrorPct: number | null
  /** The mean of the signed relative errors, percent: positive when predictions are too large. */
  meanSignedErrorPct: number | null
  rows: ScaleRow[]
}

function distanceOf(set: PredictionSet, pair: ScalePair): number | null {
  const direct = set.measurements.find((m: Measurement) => (m.a === pair.a && m.b === pair.b) || (m.a === pair.b && m.b === pair.a))
  if (direct) return direct.distanceM
  const a = set.points[pair.a]
  const b = set.points[pair.b]
  return a && b ? distance3(a, b) : null
}

export function scaleRows(truth: TruthRoom, scans: readonly PredictionSet[]): { rows: ScaleRow[]; expected: number } {
  const rows: ScaleRow[] = []
  for (const set of scans) {
    for (const pair of truth.scale) {
      const predictedM = distanceOf(set, pair)
      if (predictedM === null) continue
      rows.push({ scanId: set.scanId, name: pair.name ?? `${pair.a} to ${pair.b}`, truthM: pair.distanceM, predictedM, errorPct: ((predictedM - pair.distanceM) / pair.distanceM) * 100 })
    }
  }
  return { rows, expected: truth.scale.length * scans.length }
}

export function summarizeScale(rows: readonly ScaleRow[], expected: number): ScaleScore {
  return {
    expected,
    measured: rows.length,
    meanAbsErrorPct: ratio(rows.reduce((sum, row) => sum + Math.abs(row.errorPct), 0), rows.length),
    meanSignedErrorPct: ratio(rows.reduce((sum, row) => sum + row.errorPct, 0), rows.length),
    rows: [...rows],
  }
}

// ── Identity ────────────────────────────────────────────────────────────────────────────────────

export interface IdentityCounts {
  scans: number
  sightings: number
  /** Sightings that depict a truth object. */
  attributed: number
  /** Pairs of sightings from different scans that depict one truth object. */
  truePairs: number
  /** Pairs of sightings from different scans that the matcher filed under one Thing. */
  predictedPairs: number
  /** Pairs that are both. */
  correctPairs: number
  /** Things the matcher made. */
  things: number
}

export interface IdentityScore extends IdentityCounts {
  precision: number | null
  recall: number | null
  f1: number | null
}

/** Pairs of items from different groups, given each item's group. */
function crossGroupPairs(groups: readonly string[]): number {
  const sizes = new Map<string, number>()
  for (const group of groups) sizes.set(group, (sizes.get(group) ?? 0) + 1)
  let squares = 0
  for (const size of sizes.values()) squares += size * size
  return (groups.length * groups.length - squares) / 2
}

/** Whether the point's (x, z) is over the box's footprint, grown by `margin` on every side. */
function overFootprint(box: SizedBox, point: Vec3, margin: number): boolean {
  const dx = point[0] - box.center[0]
  const dz = point[2] - box.center[2]
  const cos = Math.cos(box.yaw)
  const sin = Math.sin(box.yaw)
  return Math.abs(dx * cos - dz * sin) <= box.size[0] / 2 + margin && Math.abs(dx * sin + dz * cos) <= box.size[2] / 2 + margin
}

/** Whether a point is in the box, grown by `margin` on every side. */
function containsPoint(box: SizedBox, point: Vec3, margin: number): boolean {
  return overFootprint(box, point, margin) && Math.abs(point[1] - box.center[1]) <= box.size[1] / 2 + margin
}

/**
 * The truth object a sighting depicts: the one its box overlaps most, when that overlap is at least `minIou`, whatever the
 * labels say (the question is which physical object, so a label that differs between two scans is for the matcher to
 * cope with, not for the truth to hide). A sighting with no size depicts the truth box that holds its centre, the nearest
 * when several do. Null when there is none.
 */
export function depicts(truth: readonly SizedBox[], box: Box3, minIou: number): string | null {
  let best: string | null = null
  if (isSized(box)) {
    let bestOverlap = 0
    for (const t of truth) {
      const overlap = iou3d(t, box)
      if (overlap >= minIou && overlap > bestOverlap) {
        bestOverlap = overlap
        best = t.id
      }
    }
    return best
  }
  let nearest = Infinity
  for (const t of truth) {
    const d = distance3(t.center, box.center)
    if (containsPoint(t, box.center, POINT_MARGIN_M) && d < nearest) {
      nearest = d
      best = t.id
    }
  }
  return best
}

/** A box with a size as the oriented box (`obb`) a scan's sidecar would carry for it; null for a point. A turn is about +Y. */
function sidecarBox(box: Box3): ObjectBox | null {
  if (!isSized(box)) return null
  return {
    center: { x: box.center[0], y: box.center[1], z: box.center[2] },
    rotation: { x: 0, y: Math.sin(box.yaw / 2), z: 0, w: Math.cos(box.yaw / 2) },
    size: { x: box.size[0], y: box.size[1], z: box.size[2] },
    basis: 'bbox-at-distance',
  }
}

/** One scan's boxes as the sightings Scan's matcher takes (`thingLikesForScan`): with their size and turn when `thingSizes`. */
export function sightingsForMatcher(set: PredictionSet, index: number, thingSizes = false): DetectionLike[] {
  return thingLikesForScan(
    { scanId: set.scanId, sessionId: null, capturedAt: set.capturedAt ?? new Date(Date.UTC(2000, 0, 1, 0, 0, index)).toISOString(), localToWorld: null },
    set.boxes.map((item) => {
      const box = thingSizes ? sidecarBox(item) : null
      return { label: item.label, confidence: item.score ?? null, worldPos: { x: item.center[0], y: item.center[1], z: item.center[2] }, objectId: item.id, ...(box ? { box } : {}) }
    }),
  )
}

/** The Things Scan's matcher makes of a room's scans, oldest first, from a world with no Things. */
export function thingsFromScans(roomId: string, scans: readonly PredictionSet[], thingSizes = false): ReturnType<typeof runThingCorrespondence> {
  return runThingCorrespondence({ worldId: roomId, things: [], thingObservations: [] }, scans.flatMap((set, index) => sightingsForMatcher(set, index, thingSizes)), MATCH_TIME)
}

/**
 * Identity across the scans of one room, with Scan's matcher as it is: the sightings of every scan go in one run of
 * `runThingCorrespondence`, from a world with no Things, the scans oldest first. Needs two scans; null otherwise.
 */
export function identityCounts(truth: TruthRoom, scans: readonly PredictionSet[], options: Pick<EvalOptions, 'identityIou' | 'thingSizes'>): IdentityCounts | null {
  if (scans.length < 2) return null
  const sightings: Array<{ scanId: string; key: string; truthId: string | null }> = []
  const likes: DetectionLike[] = []
  scans.forEach((set, index) => {
    const found = sightingsForMatcher(set, index, options.thingSizes)
    found.forEach((like, i) => {
      sightings.push({ scanId: set.scanId, key: `${like.scanId}:${like.targetId}`, truthId: depicts(truth.boxes, set.boxes[i]!, options.identityIou) })
      likes.push(like)
    })
  })
  const { things, observations } = runThingCorrespondence({ worldId: truth.roomId, things: [], thingObservations: [] }, likes, MATCH_TIME)

  const truthOf = new Map(sightings.map((sighting) => [sighting.key, sighting.truthId]))
  const membersOfThing = new Map<string, Array<{ scanId: string; truthId: string | null }>>()
  for (const observation of observations) {
    const truthId = truthOf.get(`${observation.scanId}:${observation.targetId}`) ?? null
    membersOfThing.set(observation.thingId, [...(membersOfThing.get(observation.thingId) ?? []), { scanId: observation.scanId, truthId }])
  }
  let predictedPairs = 0
  let correctPairs = 0
  for (const group of membersOfThing.values()) {
    predictedPairs += crossGroupPairs(group.map((member) => member.scanId))
    correctPairs += pairsWithinTruthObjects(group)
  }
  return {
    scans: scans.length,
    sightings: sightings.length,
    attributed: sightings.filter((sighting) => sighting.truthId !== null).length,
    truePairs: pairsWithinTruthObjects(sightings),
    predictedPairs,
    correctPairs,
    things: things.length,
  }
}

/** Pairs of sightings from different scans that depict the same truth object. */
function pairsWithinTruthObjects(group: ReadonlyArray<{ scanId: string; truthId: string | null }>): number {
  const byTruth = new Map<string, string[]>()
  for (const member of group) if (member.truthId !== null) byTruth.set(member.truthId, [...(byTruth.get(member.truthId) ?? []), member.scanId])
  let pairs = 0
  for (const scanIds of byTruth.values()) pairs += crossGroupPairs(scanIds)
  return pairs
}

export function summarizeIdentity(parts: readonly IdentityCounts[]): IdentityScore | null {
  if (parts.length === 0) return null
  const sum = (key: keyof IdentityCounts): number => parts.reduce((total, part) => total + part[key], 0)
  const counts: IdentityCounts = {
    scans: sum('scans'), sightings: sum('sightings'), attributed: sum('attributed'), truePairs: sum('truePairs'),
    predictedPairs: sum('predictedPairs'), correctPairs: sum('correctPairs'), things: sum('things'),
  }
  const precision = ratio(counts.correctPairs, counts.predictedPairs)
  const recall = ratio(counts.correctPairs, counts.truePairs)
  return {
    ...counts,
    precision,
    recall,
    f1: ratio(2 * counts.correctPairs, counts.predictedPairs + counts.truePairs),
  }
}

// ── Relations ───────────────────────────────────────────────────────────────────────────────────

export interface RelationCounts {
  /** Relations in the truth. */
  truth: number
  /** Of those, the ones whose two boxes both have a matched, sized prediction. */
  checkable: number
  /** Of those, the ones the predicted boxes satisfy. */
  held: number
}

/**
 * Whether the relation holds between two boxes. `supported-by`: the subject's bottom is within RELATION_TOLERANCE_M of the
 * object's top, and its centre is over the object's footprint (grown by the same tolerance). `inside`: at least half of the
 * subject's volume is within the object.
 */
export function relationHolds(kind: Relation['kind'], subject: SizedBox, object: SizedBox): boolean {
  if (kind === 'inside') return intersectionVolume(subject, object) >= 0.5 * volume(subject)
  const gap = Math.abs(subject.center[1] - subject.size[1] / 2 - (object.center[1] + object.size[1] / 2))
  return gap <= RELATION_TOLERANCE_M && overFootprint(object, subject.center, RELATION_TOLERANCE_M)
}

export function relationCounts(truth: TruthRoom, scans: readonly PredictionSet[], options: Pick<EvalOptions, 'ious' | 'labels'>): RelationCounts {
  const counts: RelationCounts = { truth: truth.relations.length * scans.length, checkable: 0, held: 0 }
  if (truth.relations.length === 0) return counts
  const threshold = Math.min(...options.ious)
  for (const set of scans) {
    const predicted = set.boxes.filter(isSized)
    const matchOf = new Map(matchBoxes(truth.boxes, predicted, threshold, options.labels).map((match) => [truth.boxes[match.truthIndex]!.id, predicted[match.predictedIndex]!]))
    for (const relation of truth.relations) {
      const subject = matchOf.get(relation.subject)
      const object = matchOf.get(relation.object)
      if (!subject || !object) continue
      counts.checkable++
      if (relationHolds(relation.kind, subject, object)) counts.held++
    }
  }
  return counts
}

// ── A room, and everything ──────────────────────────────────────────────────────────────────────

/** What one room contributes before anything is divided, so rooms can be pooled. */
export interface RoomParts {
  roomId: string
  scanIds: string[]
  images: ImageSet[]
  /** Scans whose prediction has planes, when the truth has planes. */
  layoutImages: ImageSet[]
  scaleRows: ScaleRow[]
  scaleExpected: number
  identity: IdentityCounts | null
  relations: RelationCounts
  notes: string[]
}

export function collectRoom(truth: TruthRoom, scans: readonly PredictionSet[], options: EvalOptions): RoomParts {
  const planeBoxes = (planes: readonly Plane[]): SizedBox[] => planes.map((plane) => planeToBox(plane, options.layoutThicknessM))
  const notes = scans.flatMap((set) => set.notes.map((note) => `${set.scanId}: ${note}`))
  const withoutPlanes = truth.planes.length > 0 ? scans.filter((set) => set.planes.length === 0) : []
  if (withoutPlanes.length > 0) notes.push(`no planes in ${withoutPlanes.map((set) => set.scanId).join(', ')}: left out of the layout metric`)
  const scale = scaleRows(truth, scans)
  return {
    roomId: truth.roomId,
    scanIds: scans.map((set) => set.scanId),
    images: scans.map((set) => ({ truth: truth.boxes, predicted: set.boxes })),
    layoutImages: truth.planes.length === 0 ? [] : scans.filter((set) => set.planes.length > 0).map((set) => ({ truth: planeBoxes(truth.planes), predicted: planeBoxes(set.planes) })),
    scaleRows: scale.rows,
    scaleExpected: scale.expected,
    identity: identityCounts(truth, scans, options),
    relations: relationCounts(truth, scans, options),
    notes,
  }
}

export interface RoomResult {
  roomId: string
  scans: string[]
  detection: DetectionScore
  /** Null when the truth has no planes or no prediction has any. */
  layout: DetectionScore | null
  /** Null with fewer than two scans. */
  identity: IdentityScore | null
  /** Null when the truth has no scale pairs. */
  scale: ScaleScore | null
  /** Null when the truth has no relations. */
  relations: (RelationCounts & { recall: number | null }) | null
  notes: string[]
}

export function summarizeRooms(roomId: string, parts: readonly RoomParts[], options: EvalOptions): RoomResult {
  const layoutImages = parts.flatMap((part) => part.layoutImages)
  const identity = summarizeIdentity(parts.flatMap((part) => (part.identity ? [part.identity] : [])))
  const expected = parts.reduce((sum, part) => sum + part.scaleExpected, 0)
  const relations = parts.reduce((sum, part) => ({ truth: sum.truth + part.relations.truth, checkable: sum.checkable + part.relations.checkable, held: sum.held + part.relations.held }), { truth: 0, checkable: 0, held: 0 })
  return {
    roomId,
    scans: parts.flatMap((part) => part.scanIds),
    detection: scoreDetections(parts.flatMap((part) => part.images), options),
    layout: layoutImages.length === 0 ? null : scoreDetections(layoutImages, { ious: options.ious, labels: 'aware' }),
    identity,
    scale: expected === 0 ? null : summarizeScale(parts.flatMap((part) => part.scaleRows), expected),
    relations: relations.truth === 0 ? null : { ...relations, recall: ratio(relations.held, relations.truth) },
    notes: parts.flatMap((part) => part.notes),
  }
}

export interface Evaluation {
  rooms: RoomResult[]
  overall: RoomResult
  /** Truth rooms no prediction was given for. */
  roomsWithoutPredictions: string[]
  /** Prediction rooms no truth was given for. */
  predictionsWithoutTruth: string[]
}

/** Scores every truth room that has predictions, and pools them. */
export function evaluate(truths: readonly TruthRoom[], sets: readonly PredictionSet[], options: EvalOptions): Evaluation {
  const parts: RoomParts[] = []
  const roomsWithoutPredictions: string[] = []
  for (const truth of truths) {
    const scans = sets.filter((set) => set.roomId === truth.roomId)
    if (scans.length === 0) roomsWithoutPredictions.push(truth.roomId)
    else parts.push(collectRoom(truth, scans, options))
  }
  const known = new Set(truths.map((truth) => truth.roomId))
  return {
    rooms: parts.map((part) => summarizeRooms(part.roomId, [part], options)),
    overall: summarizeRooms('overall', parts, options),
    roomsWithoutPredictions,
    predictionsWithoutTruth: [...new Set(sets.filter((set) => !known.has(set.roomId)).map((set) => set.roomId))].sort(),
  }
}
