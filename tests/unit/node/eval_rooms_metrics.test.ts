/**
 * The metrics of the room evaluation harness (scripts/lib/eval-rooms/metrics.ts; docs/testing/EVALUATION_ROOMS.md), each on
 * a case small enough to work out by hand: overlap F1 at two thresholds, one-to-one matching, label awareness, AP, layout,
 * scale error, identity across two scans through Scan's own matcher (server/thing_match.ts), and relations. Nothing here
 * depends on the clock, the network or an unseeded random draw.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_metrics.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Plane, PredictionSet, TruthRoom } from '../../../scripts/lib/eval-rooms/format.ts'
import { degToRad, type Box3, type SizedBox, type Vec3 } from '../../../scripts/lib/eval-rooms/geometry.ts'
import {
  defaultOptions, evaluate, identityCounts, matchBoxes, planeToBox, rates, relationHolds, scoreDetections, summarizeIdentity, thingsFromScans,
  type ImageSet,
} from '../../../scripts/lib/eval-rooms/metrics.ts'
import { adaptPredictions, fromScanWorld } from '../../../scripts/lib/eval-rooms/adapters.ts'
import { NOISE_PRESETS, generateSynthetic } from '../../../scripts/lib/eval-rooms/synthetic.ts'

const OPTIONS = defaultOptions()

function near(actual: number | null | undefined, expected: number, tolerance = 1e-9): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${String(actual)} is not within ${tolerance} of ${expected}`)
}

/** A box with its base on the floor. */
const box = (id: string, label: string, x: number, z: number, size: Vec3 = [1, 1, 1], yawDeg = 0, score?: number): SizedBox & { score?: number } => ({
  id, label, center: [x, size[1] / 2, z], size, yaw: degToRad(yawDeg), ...(score === undefined ? {} : { score }),
})

const room = (boxes: SizedBox[], extra: Partial<TruthRoom> = {}): TruthRoom => ({ roomId: 'r', boxes, planes: [], relations: [], points: {}, scale: [], ...extra })
const scan = (boxes: Box3[], extra: Partial<PredictionSet> = {}): PredictionSet => ({ roomId: 'r', scanId: 'scan-a', boxes, planes: [], points: {}, measurements: [], notes: [], ...extra })

function detection(truth: SizedBox[], predicted: Box3[], ious = [0.25, 0.5]) {
  return scoreDetections([{ truth, predicted }], { ious, labels: 'aware' })
}

test('rates: precision, recall and F1 from counts, and null where there is nothing to divide by', () => {
  assert.deepEqual(rates({ tp: 3, fp: 1, fn: 2 }), { precision: 0.75, recall: 0.6, f1: 6 / 9 })
  assert.deepEqual(rates({ tp: 0, fp: 0, fn: 0 }), { precision: null, recall: null, f1: null })
  assert.deepEqual(rates({ tp: 0, fp: 0, fn: 4 }), { precision: null, recall: 0, f1: 0 })
  assert.deepEqual(rates({ tp: 0, fp: 4, fn: 0 }), { precision: 0, recall: null, f1: 0 })
})

test('a prediction that is the truth scores 1 at both thresholds; no prediction scores recall 0 and no precision', () => {
  const truth = [box('a', 'chair', 0, 0), box('b', 'table', 3, 0, [1.2, 0.7, 0.8], 30)]
  const perfect = detection(truth, truth.map((t) => ({ ...t })))
  for (const at of perfect.byIou) {
    assert.deepEqual([at.tp, at.fp, at.fn], [2, 0, 0])
    near(at.f1, 1)
    near(at.meanIou, 1)
  }
  const none = detection(truth, [])
  assert.deepEqual(none.byIou.map((at) => [at.precision, at.recall, at.f1]), [[null, 0, 0], [null, 0, 0]])
})

test('one missing object lowers recall only; one extra object lowers precision only', () => {
  const truth = [box('a', 'chair', 0, 0), box('b', 'chair', 3, 0), box('c', 'chair', 6, 0)]
  const missing = detection(truth, [box('p1', 'chair', 0, 0), box('p2', 'chair', 3, 0)]).byIou[0]!
  assert.deepEqual([missing.precision, missing.recall], [1, 2 / 3])
  const extra = detection(truth, [...truth.map((t) => ({ ...t })), box('x', 'chair', 9, 0)]).byIou[0]!
  assert.deepEqual([extra.precision, extra.recall], [0.75, 1])
})

test('the same prediction is a match at 0.25 and not at 0.5 when its overlap is a third', () => {
  const result = detection([box('t', 'table', 0, 0)], [box('p', 'table', 0.5, 0)])
  assert.deepEqual(result.byIou.map((at) => at.threshold), [0.25, 0.5])
  near(result.byIou[0]!.f1, 1)
  near(result.byIou[0]!.meanIou, 1 / 3)
  assert.deepEqual(result.byIou[1], { threshold: 0.5, tp: 0, fp: 1, fn: 1, precision: 0, recall: 0, f1: 0, meanIou: null })
})

test('a prediction with the wrong label is no match when labels count, and one when they are ignored', () => {
  const truth = [box('t', 'chair', 0, 0)]
  const predicted = [box('p', 'sofa', 0, 0)]
  assert.deepEqual(scoreDetections([{ truth, predicted }], { ious: [0.5], labels: 'aware' }).byIou[0]!.tp, 0)
  assert.deepEqual(scoreDetections([{ truth, predicted }], { ious: [0.5], labels: 'ignore' }).byIou[0]!.tp, 1)
})

test('matching is one to one: two predictions on one object are one hit and one false positive', () => {
  const result = detection([box('t', 'chair', 0, 0)], [box('p1', 'chair', 0, 0), box('p2', 'chair', 0.05, 0)]).byIou[0]!
  assert.deepEqual([result.tp, result.fp, result.fn], [1, 1, 0])
  near(result.f1, 2 / 3)
})

test('the matching is optimal, not greedy: the best pair first would lose a hit', () => {
  // T1 = [0, 1] and T2 = [0.6, 1.6] on x. PA = [0.2, 1.2] overlaps T1 at 0.667 and T2 at 0.43; PB = [-0.4, 0.6] overlaps T1 only, at 0.43.
  const truth = [box('T1', 'chair', 0.5, 0), box('T2', 'chair', 1.1, 0)]
  const predicted = [box('PA', 'chair', 0.7, 0), box('PB', 'chair', 0.1, 0)] as SizedBox[]
  const pairs = matchBoxes(truth, predicted, 0.25, 'aware')
  assert.deepEqual(pairs.map((pair) => [truth[pair.truthIndex]!.id, predicted[pair.predictedIndex]!.id]).sort(), [['T1', 'PB'], ['T2', 'PA']])
  assert.equal(detection(truth, predicted).byIou[0]!.tp, 2)
  assert.equal(detection(truth, predicted).byIou[1]!.tp, 1, 'at 0.5 only the strong pair clears it')
})

test('counts are pooled over scans, not averaged: one scan with 2 of 2 and one with 1 of 4 give 3 of 6 hits', () => {
  const four = [0, 3, 6, 9].map((x, i) => box(`t${i}`, 'chair', x, 0))
  const images: ImageSet[] = [
    { truth: four.slice(0, 2), predicted: four.slice(0, 2) },
    { truth: four, predicted: [four[0]!] },
  ]
  const result = scoreDetections(images, { ious: [0.5], labels: 'aware' }).byIou[0]!
  assert.deepEqual([result.tp, result.fp, result.fn], [3, 0, 3])
})

test('predictions with no size are counted apart and are not in the overlap metrics', () => {
  const unsized: Box3 = { id: 'u', label: 'chair', center: [0, 0.5, 0], size: null, yaw: 0 }
  const result = detection([box('t', 'chair', 0, 0)], [unsized])
  assert.equal(result.unsizedPredictions, 1)
  assert.equal(result.predictedObjects, 0)
  assert.deepEqual([result.byIou[0]!.tp, result.byIou[0]!.fp, result.byIou[0]!.fn], [0, 0, 1])
})

// ── AP ──────────────────────────────────────────────────────────────────────────────────────────

test('AP is worked out from the ranking: a false positive above a hit costs more than one below it', () => {
  const truth = [box('A', 'chair', 0, 0), box('B', 'chair', 3, 0)]
  // Ranked 0.9 hit, 0.8 miss, 0.7 hit: precision 1, 1/2, 2/3, recall 1/2, 1/2, 1; envelope 1, 2/3, 2/3; area 0.5 + 0.5 * 2/3.
  const lowFalsePositive = detection(truth, [box('p1', 'chair', 0, 0, [1, 1, 1], 0, 0.9), box('p2', 'chair', 6, 0, [1, 1, 1], 0, 0.8), box('p3', 'chair', 3, 0, [1, 1, 1], 0, 0.7)])
  assert.equal(lowFalsePositive.ap.available, true)
  near(lowFalsePositive.ap.byIou[0]!.ap, 0.5 + 0.5 * (2 / 3))
  // Ranked miss first: precision 0, 1/2, 2/3, recall 0, 1/2, 1; envelope 2/3, 2/3, 2/3; area 2/3.
  const highFalsePositive = detection(truth, [box('p1', 'chair', 0, 0, [1, 1, 1], 0, 0.8), box('p2', 'chair', 6, 0, [1, 1, 1], 0, 0.95), box('p3', 'chair', 3, 0, [1, 1, 1], 0, 0.7)])
  near(highFalsePositive.ap.byIou[0]!.ap, 2 / 3)
  assert.ok(highFalsePositive.ap.byIou[0]!.ap! < lowFalsePositive.ap.byIou[0]!.ap!)
})

test('AP is the mean over the labels the truth has, and a label only the prediction has does not count', () => {
  const truth = [box('A', 'chair', 0, 0), box('B', 'table', 3, 0)]
  const result = detection(truth, [box('p1', 'chair', 0, 0, [1, 1, 1], 0, 0.9), box('p2', 'table', 9, 0, [1, 1, 1], 0, 0.9), box('p3', 'lamp', 12, 0, [1, 1, 1], 0, 0.9)])
  assert.deepEqual(result.ap.byIou[0]!.perLabel, { chair: 1, table: 0 })
  near(result.ap.byIou[0]!.ap, 0.5)
})

test('AP is skipped, with a reason, when any prediction has no score', () => {
  const result = detection([box('A', 'chair', 0, 0)], [box('p1', 'chair', 0, 0)])
  assert.equal(result.ap.available, false)
  assert.match(result.ap.reason ?? '', /no score/)
  assert.deepEqual(result.ap.byIou, [])
})

// ── Layout ──────────────────────────────────────────────────────────────────────────────────────

const wall = (id: string, z: number, extra: Partial<Plane> = {}): Plane => ({ id, kind: 'wall', center: [0, 1.3, z], size: [4, 2.6], yaw: 0, ...extra })
const floor = (id: string): Plane => ({ id, kind: 'floor', center: [0, 0, 0], size: [4, 4], yaw: 0 })

test('a plane is a thin box of the given thickness, flat for a wall and lying for a floor', () => {
  assert.deepEqual(planeToBox(wall('w', -2), 0.3).size, [4, 2.6, 0.3])
  assert.deepEqual(planeToBox(floor('f'), 0.3).size, [4, 0.3, 4])
  assert.equal(planeToBox(floor('f'), 0.3).label, 'floor')
})

test('layout: planes of the right kind in the right place match, a wall shifted by more than its thickness does not', () => {
  const truth = room([], { planes: [wall('w1', -2), floor('f1')] })
  const exact = evaluate([truth], [scan([], { planes: [wall('p1', -2), floor('p2')] })], OPTIONS).overall.layout!
  assert.deepEqual(exact.byIou.map((at) => at.f1), [1, 1])
  const shifted = evaluate([truth], [scan([], { planes: [wall('p1', -1.5), floor('p2')] })], OPTIONS).overall.layout!
  assert.deepEqual([shifted.byIou[0]!.tp, shifted.byIou[0]!.fp, shifted.byIou[0]!.fn], [1, 1, 1])
  const thick = evaluate([truth], [scan([], { planes: [wall('p1', -1.5), floor('p2')] })], defaultOptions({ layoutThicknessM: 1 })).overall.layout!
  assert.deepEqual([thick.byIou[0]!.tp, thick.byIou[1]!.tp], [2, 1], 'a third at 0.5 m of 1 m thickness: a match at 0.25, none at 0.5, the floor always')
  const wrongKind = evaluate([truth], [scan([], { planes: [{ ...wall('p1', -2), kind: 'window' }, floor('p2')] })], OPTIONS).overall.layout!
  assert.equal(wrongKind.byIou[0]!.tp, 1)
})

test('layout is left out when the truth has no planes or the prediction has none', () => {
  assert.equal(evaluate([room([])], [scan([], { planes: [wall('p', 0)] })], OPTIONS).overall.layout, null)
  const result = evaluate([room([], { planes: [wall('w', 0)] })], [scan([])], OPTIONS)
  assert.equal(result.overall.layout, null)
  assert.match(result.overall.notes.join('\n'), /no planes in scan-a: left out of the layout metric/)
})

// ── Scale ───────────────────────────────────────────────────────────────────────────────────────

const pair = { name: 'north wall', a: 'p', b: 'q', distanceM: 5 }

test('scale error: 5.3 m measured as 5 m is +6 percent, and under-reading gives a negative signed error', () => {
  const truth = room([], { scale: [pair] })
  const over = evaluate([truth], [scan([], { points: { p: [0, 0, 0], q: [5.3, 0, 0] } })], OPTIONS).overall.scale!
  near(over.meanAbsErrorPct, 6)
  near(over.meanSignedErrorPct, 6)
  assert.deepEqual([over.expected, over.measured], [1, 1])
  const under = evaluate([truth], [scan([], { points: { p: [0, 0, 0], q: [0, 0, 4.5] } })], OPTIONS).overall.scale!
  near(under.meanAbsErrorPct, 10)
  near(under.meanSignedErrorPct, -10)
})

test('a distance read straight off a prediction is used before the points; a pair nobody answered is counted as not measured', () => {
  const truth = room([], { scale: [pair, { name: 'other', a: 'q', b: 'r', distanceM: 2 }] })
  const result = evaluate([truth], [scan([], { points: { p: [0, 0, 0], q: [9, 0, 0] }, measurements: [{ a: 'q', b: 'p', distanceM: 5.5 }] })], OPTIONS).overall.scale!
  assert.deepEqual([result.expected, result.measured], [2, 1])
  near(result.rows[0]!.errorPct, 10)
})

test('scale is null when the truth names no pair, and the error is the mean over scans', () => {
  assert.equal(evaluate([room([])], [scan([])], OPTIONS).overall.scale, null)
  const truth = room([], { scale: [pair] })
  const two = evaluate([truth], [
    scan([], { scanId: 'a', points: { p: [0, 0, 0], q: [5.5, 0, 0] } }),
    scan([], { scanId: 'b', points: { p: [0, 0, 0], q: [4.5, 0, 0] } }),
  ], OPTIONS).overall.scale!
  near(two.meanAbsErrorPct, 10)
  near(two.meanSignedErrorPct, 0)
})

// ── Identity, with Scan's matcher ───────────────────────────────────────────────────────────────

const stamp = (n: number): string => new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString()

test('identity: two scans that see the same two chairs the same way are paired perfectly by the matcher', () => {
  const truth = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5]), box('c2', 'chair', 0.6, 0, [0.5, 0.9, 0.5])])
  const a = scan(truth.boxes.map((b) => ({ ...b, id: `a-${b.id}` })), { scanId: 'a', capturedAt: stamp(0) })
  const b = scan(truth.boxes.map((b2) => ({ ...b2, id: `b-${b2.id}` })), { scanId: 'b', capturedAt: stamp(1) })
  const counts = identityCounts(truth, [a, b], OPTIONS)!
  assert.deepEqual(counts, { scans: 2, sightings: 4, attributed: 4, truePairs: 2, predictedPairs: 2, correctPairs: 2, things: 2 })
  const score = summarizeIdentity([counts])!
  assert.deepEqual([score.precision, score.recall, score.f1], [1, 1, 1])
})

test('identity recall drops when an object moved further than the matcher will follow, and precision does not', () => {
  const truth = room([box('sofa', 'sofa', 0, 0, [2, 0.85, 0.9]), box('chair', 'chair', 3, 0, [0.6, 0.9, 0.6])])
  const first = scan(truth.boxes.map((b) => ({ ...b, id: `a-${b.id}` })), { scanId: 'a', capturedAt: stamp(0) })
  // The sofa is seen 0.8 m away from where it is in the truth: its box still overlaps the truth sofa at 0.43, but 0.8 m is past
  // the 0.75 m the matcher follows an object, so it files a new Thing.
  const second = scan([{ ...box('sofa', 'sofa', 0.8, 0, [2, 0.85, 0.9]), id: 'b-sofa' }, { ...box('chair', 'chair', 3, 0, [0.6, 0.9, 0.6]), id: 'b-chair' }], { scanId: 'b', capturedAt: stamp(1) })
  const counts = identityCounts(truth, [first, second], OPTIONS)!
  assert.deepEqual([counts.truePairs, counts.predictedPairs, counts.correctPairs, counts.things], [2, 1, 1, 3])
  const score = summarizeIdentity([counts])!
  assert.deepEqual([score.precision, score.recall], [1, 0.5])
})

test('identity precision drops when two different objects of one kind are filed as one Thing', () => {
  // Two chairs 0.6 m apart in the room: one scan saw the first, the other the second. They are within the 0.75 m of one another.
  const truth = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5]), box('c2', 'chair', 0.6, 0, [0.5, 0.9, 0.5])])
  const a = scan([{ ...truth.boxes[0]!, id: 'a-c1' }], { scanId: 'a', capturedAt: stamp(0) })
  const b = scan([{ ...truth.boxes[1]!, id: 'b-c2' }], { scanId: 'b', capturedAt: stamp(1) })
  const counts = identityCounts(truth, [a, b], OPTIONS)!
  assert.deepEqual([counts.truePairs, counts.predictedPairs, counts.correctPairs], [0, 1, 0])
  const score = summarizeIdentity([counts])!
  assert.deepEqual([score.precision, score.recall], [0, null])
})

test('identity needs two scans, a sighting with no size depicts the box that holds it, and a spurious one depicts nothing', () => {
  const truth = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5])])
  assert.equal(identityCounts(truth, [scan([])], OPTIONS), null)
  const a = scan([{ id: 'a1', label: 'chair', center: [0.1, 0.45, 0.05], size: null, yaw: 0 }], { scanId: 'a', capturedAt: stamp(0) })
  const b = scan([{ id: 'b1', label: 'chair', center: [0, 0.45, 0], size: null, yaw: 0 }, { id: 'b2', label: 'lamp', center: [5, 0.5, 5], size: null, yaw: 0 }], { scanId: 'b', capturedAt: stamp(1) })
  const counts = identityCounts(truth, [a, b], OPTIONS)!
  assert.deepEqual([counts.sightings, counts.attributed, counts.truePairs, counts.correctPairs], [3, 2, 1, 1])
})

// ── Relations ───────────────────────────────────────────────────────────────────────────────────

test('supported-by holds while the lamp rests on the table, and not when it floats 0.3 m above it or sits off its edge', () => {
  const table = box('table', 'table', 0, 0, [1, 0.75, 0.6])
  const resting: SizedBox = { id: 'lamp', label: 'lamp', center: [0.1, 0.75 + 0.25, 0], size: [0.3, 0.5, 0.3], yaw: 0 }
  assert.equal(relationHolds('supported-by', resting, table), true)
  assert.equal(relationHolds('supported-by', { ...resting, center: [0.1, 1.3, 0] }, table), false)
  assert.equal(relationHolds('supported-by', { ...resting, center: [1.5, 1, 0] }, table), false)
  assert.equal(relationHolds('supported-by', { ...resting, center: [0.6, 1, 0] }, table), true, 'within the tolerance of the edge')
})

test('inside holds when at least half of the subject is within the object', () => {
  const cabinet = box('cabinet', 'cabinet', 0, 0, [1, 1, 1])
  assert.equal(relationHolds('inside', box('item', 'cup', 0, 0, [0.2, 0.2, 0.2]), cabinet), true)
  assert.equal(relationHolds('inside', box('item', 'cup', 0.6, 0, [0.4, 0.4, 0.4]), cabinet), false)
})

test('relations are counted per scan: a relation whose boxes were not both matched is not checkable, and one that holds is held', () => {
  const table = box('table', 'table', 0, 0, [1, 0.75, 0.6])
  const lamp: SizedBox = { id: 'lamp', label: 'lamp', center: [0, 1, 0], size: [0.3, 0.5, 0.3], yaw: 0 }
  const truth = room([table, lamp], { relations: [{ kind: 'supported-by', subject: 'lamp', object: 'table' }] })
  const held = evaluate([truth], [scan([{ ...table, id: 'p-table' }, { ...lamp, id: 'p-lamp' }])], OPTIONS).overall.relations!
  assert.deepEqual([held.truth, held.checkable, held.held, held.recall], [1, 1, 1, 1])
  const floating = evaluate([truth], [scan([{ ...table, id: 'p-table' }, { ...lamp, id: 'p-lamp', center: [0, 1.2, 0] }])], OPTIONS).overall.relations!
  assert.deepEqual([floating.checkable, floating.held, floating.recall], [1, 0, 0])
  const dropped = evaluate([truth], [scan([{ ...table, id: 'p-table' }])], OPTIONS).overall.relations!
  assert.deepEqual([dropped.truth, dropped.checkable, dropped.held, dropped.recall], [1, 0, 0, 0])
  assert.equal(evaluate([room([table])], [scan([])], OPTIONS).overall.relations, null)
})

// ── Rooms together ──────────────────────────────────────────────────────────────────────────────

test('rooms are pooled by counts, rooms without predictions and predictions without truth are named, not scored', () => {
  const one = { ...room([box('a', 'chair', 0, 0), box('b', 'chair', 3, 0)]), roomId: 'one' }
  const two = { ...room([box('c', 'chair', 0, 0)]), roomId: 'two' }
  const three = { ...room([box('d', 'chair', 0, 0)]), roomId: 'three' }
  const result = evaluate([one, two, three], [
    scan([box('p1', 'chair', 0, 0)], { roomId: 'one' }),
    scan([box('p2', 'chair', 0, 0), box('p3', 'chair', 6, 0)], { roomId: 'two' }),
    scan([box('p4', 'chair', 0, 0)], { roomId: 'unknown' }),
  ], OPTIONS)
  assert.deepEqual(result.rooms.map((r) => r.roomId), ['one', 'two'])
  assert.deepEqual(result.roomsWithoutPredictions, ['three'])
  assert.deepEqual(result.predictionsWithoutTruth, ['unknown'])
  const pooled = result.overall.detection.byIou[0]!
  assert.deepEqual([pooled.tp, pooled.fp, pooled.fn], [2, 1, 1])
  assert.deepEqual(result.overall.scans, ['scan-a', 'scan-a'])
})

test('the same inputs give the same evaluation twice, whatever ids the matcher makes along the way', () => {
  const truth = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5]), box('c2', 'chair', 0.6, 0, [0.5, 0.9, 0.5])])
  const make = (id: string, n: number): PredictionSet => scan(truth.boxes.map((b) => ({ ...b, id: `${id}-${b.id}` })), { scanId: id, capturedAt: stamp(n) })
  const first = evaluate([truth], [make('a', 0), make('b', 1)], OPTIONS)
  const second = evaluate([truth], [make('a', 0), make('b', 1)], OPTIONS)
  assert.deepEqual(first, second)
})

// ── Things with sizes ───────────────────────────────────────────────────────────────────────────

const SIZED = defaultOptions({ thingSizes: true })

test('identity with sizes: a big object seen from the other side is one Thing, and an estimated box is no nearer than the fixed radius', () => {
  // The sofa as in the test above: seen 0.8 m from the truth. With its box the matcher follows it (0.6 of 2 m is 1.2 m).
  const truth = room([box('sofa', 'sofa', 0, 0, [2, 0.85, 0.9]), box('chair', 'chair', 3, 0, [0.6, 0.9, 0.6])])
  const first = scan(truth.boxes.map((b) => ({ ...b, id: `a-${b.id}` })), { scanId: 'a', capturedAt: stamp(0) })
  const second = scan([{ ...box('sofa', 'sofa', 0.8, 0, [2, 0.85, 0.9]), id: 'b-sofa' }, { ...box('chair', 'chair', 3, 0, [0.6, 0.9, 0.6]), id: 'b-chair' }], { scanId: 'b', capturedAt: stamp(1) })
  assert.deepEqual(Object.values(identityCounts(truth, [first, second], OPTIONS)!).slice(3), [2, 1, 1, 3], 'points only: truePairs, predictedPairs, correctPairs, things')
  const counts = identityCounts(truth, [first, second], SIZED)!
  assert.deepEqual([counts.truePairs, counts.predictedPairs, counts.correctPairs, counts.things], [2, 2, 2, 2])

  // Three chairs in a row, 0.6 m apart. One scan saw the first two, the other only the third: no object is seen twice. The
  // synthetic boxes are estimates, and an estimated box is never matched nearer than the fixed 0.75 m, so the third chair is
  // still called the second, moved, with or without its box: the rule only makes big objects merge more readily.
  const row = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5]), box('c2', 'chair', 0.6, 0, [0.5, 0.9, 0.5]), box('c3', 'chair', 1.2, 0, [0.5, 0.9, 0.5])])
  const a = scan([{ ...row.boxes[0]!, id: 'a-c1' }, { ...row.boxes[1]!, id: 'a-c2' }], { scanId: 'a', capturedAt: stamp(0) })
  const b = scan([{ ...row.boxes[2]!, id: 'b-c3' }], { scanId: 'b', capturedAt: stamp(1) })
  for (const options of [OPTIONS, SIZED]) {
    const result = identityCounts(row, [a, b], options)!
    assert.deepEqual([result.truePairs, result.predictedPairs, result.correctPairs], [0, 1, 0])
  }
})

test('identity with sizes leaves a prediction with no size as a point, and changes nothing when no box has a size', () => {
  const truth = room([box('c1', 'chair', 0, 0, [0.5, 0.9, 0.5]), box('c2', 'chair', 0.6, 0, [0.5, 0.9, 0.5])])
  const point = (b: SizedBox, scanId: string): Box3 => ({ id: `${scanId}-${b.id}`, label: b.label, center: b.center, size: null, yaw: 0 })
  const a = scan(truth.boxes.map((b) => point(b, 'a')), { scanId: 'a', capturedAt: stamp(0) })
  const b = scan(truth.boxes.map((b2) => point(b2, 'b')), { scanId: 'b', capturedAt: stamp(1) })
  assert.deepEqual(identityCounts(truth, [a, b], SIZED), identityCounts(truth, [a, b], OPTIONS))
})

test('Things made with no size cannot be scored for overlap; made with sizes they can, and clean rooms score 1', () => {
  const { truths, sets } = generateSynthetic({ seed: 1, noise: NOISE_PRESETS.none, scans: 2 })
  const world = (roomId: string, thingSizes: boolean): unknown => {
    const made = thingsFromScans(roomId, sets.filter((set) => set.roomId === roomId), thingSizes)
    return JSON.parse(JSON.stringify({ worldId: roomId, things: made.things, thingObservations: made.observations }))
  }
  for (const truth of truths) {
    const bare = adaptPredictions(world(truth.roomId, false), `${truth.roomId}.json`, { roomId: truth.roomId })
    assert.ok(bare.boxes.length > 0 && bare.boxes.every((b) => b.size === null), 'with no size every Thing is a point: nothing to overlap')

    const sized = adaptPredictions(world(truth.roomId, true), `${truth.roomId}.json`, { roomId: truth.roomId })
    assert.equal(sized.boxes.length, truth.boxes.length, 'one Thing for each object of the truth')
    assert.ok(sized.boxes.every((b) => b.size !== null))
    const detection = evaluate([truth], [sized], defaultOptions()).rooms[0]!.detection
    assert.equal(detection.unsizedPredictions, 0)
    assert.deepEqual(detection.byIou.map((row) => row.f1), [1, 1], `${truth.roomId}: F1 at .25 and .5`)
    const left = evaluate([truth], [bare], defaultOptions()).rooms[0]!.detection
    assert.equal(left.unsizedPredictions, bare.boxes.length, 'before: every Thing was left out of the overlap metrics')
    assert.deepEqual(left.byIou.map((row) => [row.tp, row.fp]), [[0, 0], [0, 0]], 'and there was nothing to match')
  }
})
