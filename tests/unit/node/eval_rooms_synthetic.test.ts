/**
 * The synthetic rooms and the noise model of the room evaluation harness (scripts/lib/eval-rooms/synthetic.ts;
 * docs/testing/EVALUATION_ROOMS.md), and what they are for: showing that the metrics move the right way. A prediction made
 * with no noise scores 1; more noise scores lower; a scale factor shows in the scale error; dropping objects lowers recall
 * and not precision. Everything is seeded: the same seed gives the same rooms, scans and numbers.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_synthetic.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTruthRoom, truthToJson, type TruthRoom } from '../../../scripts/lib/eval-rooms/format.ts'
import { iou3d, radToDeg } from '../../../scripts/lib/eval-rooms/geometry.ts'
import { defaultOptions, evaluate, relationHolds, type RoomResult } from '../../../scripts/lib/eval-rooms/metrics.ts'
import {
  LAYOUT_JITTER_DEG, LAYOUT_JITTER_M, NOISE_NONE, NOISE_PRESETS, NOISE_PRESET_NAMES, SYNTHETIC_ROOM_IDS, degrade, generateSynthetic, syntheticRooms,
  type NoiseModel,
} from '../../../scripts/lib/eval-rooms/synthetic.ts'

const OPTIONS = defaultOptions()
const SEEDS = [1, 2, 3]

function near(actual: number | null | undefined, expected: number, tolerance = 1e-9): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${String(actual)} is not within ${tolerance} of ${expected}`)
}

const pooled = (noise: NoiseModel, seed: number, scans = 2): RoomResult => {
  const run = generateSynthetic({ seed, noise, scans })
  return evaluate(run.truths, run.sets, OPTIONS).overall
}

/** The mean over the seeds of a number a run gives. */
const meanOver = (noise: NoiseModel, pick: (overall: RoomResult) => number | null): number => {
  const values = SEEDS.map((seed) => pick(pooled(noise, seed)))
  assert.ok(values.every((value): value is number => value !== null), 'every seed gives a number')
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

// ── The rooms ───────────────────────────────────────────────────────────────────────────────────

test('there are three rooms of different shape, each with walls, a floor, a ceiling, furniture, relations and named distances', () => {
  const rooms = syntheticRooms(1)
  assert.deepEqual(rooms.map((room) => room.roomId), [...SYNTHETIC_ROOM_IDS])
  for (const room of rooms) {
    const kinds = new Set(room.planes.map((plane) => plane.kind))
    for (const kind of ['wall', 'floor', 'ceiling', 'door', 'window']) assert.ok(kinds.has(kind as never), `${room.roomId} has a ${kind}`)
    assert.ok(room.boxes.length >= 8, `${room.roomId} has furniture`)
    assert.ok(room.relations.length >= 2, `${room.roomId} has relations`)
    assert.ok(room.scale.length >= 2, `${room.roomId} has named distances`)
  }
  const walls = (room: TruthRoom): number => room.planes.filter((plane) => plane.kind === 'wall').length
  assert.deepEqual(rooms.map(walls), [4, 6, 4], 'a rectangle, an L and a narrow room turned off the axes')
  const floors = (room: TruthRoom): number => room.planes.filter((plane) => plane.kind === 'floor').length
  assert.deepEqual(rooms.map(floors), [1, 2, 1], 'the L has its floor in two rectangles')
  assert.notEqual(rooms[2]!.planes.find((plane) => plane.id === 'wall-1')!.yaw, 0, 'the narrow bedroom is turned about the vertical axis')
})

test('the truth of every room is valid: unique ids, boxes on the floor or on their support, relations that hold, distances that match the points', () => {
  for (const seed of [0, 1, 7, 2026]) {
    for (const room of syntheticRooms(seed)) {
      assert.equal(new Set(room.boxes.map((box) => box.id)).size, room.boxes.length)
      for (const box of room.boxes) assert.ok(box.center[1] - box.size[1] / 2 >= -1e-9, `${room.roomId}/${box.id} is not under the floor`)
      for (const relation of room.relations) {
        const subject = room.boxes.find((box) => box.id === relation.subject)!
        const object = room.boxes.find((box) => box.id === relation.object)!
        assert.equal(relationHolds(relation.kind, subject, object), true, `${room.roomId}: ${relation.subject} on ${relation.object}`)
      }
      for (const pair of room.scale) {
        const a = room.points[pair.a]!
        const b = room.points[pair.b]!
        near(pair.distanceM, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), 1e-9)
      }
      const reparsed = parseTruthRoom(JSON.parse(JSON.stringify(truthToJson(room))), room.roomId)
      assert.equal(reparsed.boxes.length, room.boxes.length)
      assert.equal(reparsed.planes.length, room.planes.length)
      assert.deepEqual(reparsed.relations, room.relations)
    }
  }
})

test('objects do not overlap one another unless one rests on the other', () => {
  for (const room of syntheticRooms(1)) {
    const supports = new Set(room.relations.flatMap((relation) => [relation.subject, relation.object]))
    for (let i = 0; i < room.boxes.length; i++) {
      for (let j = i + 1; j < room.boxes.length; j++) {
        const a = room.boxes[i]!
        const b = room.boxes[j]!
        if (supports.has(a.id) && supports.has(b.id)) continue
        assert.equal(iou3d(a, b), 0, `${room.roomId}: ${a.id} and ${b.id} overlap`)
      }
    }
  }
})

test('the seed moves objects by at most the stated jitter, and one seed is always the same layout', () => {
  assert.deepEqual(syntheticRooms(5), syntheticRooms(5))
  const [a, b] = [syntheticRooms(1)[0]!, syntheticRooms(2)[0]!]
  assert.notDeepEqual(a.boxes.map((box) => box.center), b.boxes.map((box) => box.center))
  for (const [first, second] of a.boxes.map((box, index) => [box, b.boxes[index]!] as const)) {
    if (first.center[1] - first.size[1] / 2 > 1e-6) continue // resting on another object: moves with it
    assert.ok(Math.abs(first.center[0] - second.center[0]) <= 2 * LAYOUT_JITTER_M + 1e-9)
    assert.ok(Math.abs(radToDeg(first.yaw - second.yaw)) <= 2 * LAYOUT_JITTER_DEG + 1e-9)
  }
})

// ── The noise model ─────────────────────────────────────────────────────────────────────────────

test('a scan with no noise is the truth: every metric is perfect, with and without scores', () => {
  for (const scores of [true, false]) {
    const overall = pooled({ ...NOISE_NONE, scores }, 1)
    assert.deepEqual(overall.detection.byIou.map((at) => at.f1), [1, 1])
    assert.deepEqual(overall.layout!.byIou.map((at) => at.f1), [1, 1])
    assert.deepEqual([overall.identity!.precision, overall.identity!.recall], [1, 1])
    near(overall.scale!.meanAbsErrorPct, 0, 1e-9)
    assert.deepEqual([overall.relations!.held, overall.relations!.truth], [12, 12])
    assert.equal(overall.detection.ap.available, scores)
    if (scores) assert.deepEqual(overall.detection.ap.byIou.map((at) => at.ap), [1, 1])
  }
})

test('the same seed, noise and scan give the same scan, a different seed or scan a different one', () => {
  const truth = syntheticRooms(1)[0]!
  const first = degrade(truth, NOISE_PRESETS.medium, 1, 0)
  assert.deepEqual(first, degrade(truth, NOISE_PRESETS.medium, 1, 0))
  assert.notDeepEqual(first.set.boxes, degrade(truth, NOISE_PRESETS.medium, 2, 0).set.boxes)
  assert.notDeepEqual(first.set.boxes, degrade(truth, NOISE_PRESETS.medium, 1, 1).set.boxes)
  assert.deepEqual(generateSynthetic({ seed: 4, noise: NOISE_PRESETS.high }), generateSynthetic({ seed: 4, noise: NOISE_PRESETS.high }))
})

test('more noise scores lower: F1, AP and the overlap of the matches never rise from none to high, and fall over each of the last two steps', () => {
  const steps = NOISE_PRESET_NAMES.map((name) => NOISE_PRESETS[name])
  assert.deepEqual(NOISE_PRESET_NAMES, ['none', 'low', 'medium', 'high'])
  for (const index of [0, 1]) {
    const f1 = steps.map((noise) => meanOver(noise, (overall) => overall.detection.byIou[index]!.f1))
    const ap = steps.map((noise) => meanOver(noise, (overall) => (overall.detection.ap.available ? overall.detection.ap.byIou[index]!.ap : null)))
    const overlap = steps.map((noise) => meanOver(noise, (overall) => overall.detection.byIou[index]!.meanIou))
    for (const series of [f1, ap]) {
      // A thresholded score can stay at 1 while small errors grow (low noise at 0.25), so it is only required not to rise.
      for (let step = 1; step < series.length; step++) assert.ok(series[step]! <= series[step - 1]! + 1e-12, `step ${step}: ${series.join(', ')}`)
      assert.ok(series[2]! < series[1]! && series[3]! < series[2]!, `the last two steps fall: ${series.join(', ')}`)
      assert.ok(series[3]! < series[0]!)
    }
    for (let step = 1; step < overlap.length; step++) assert.ok(overlap[step]! < overlap[step - 1]!, `overlap of the matches at step ${step}: ${overlap.join(', ')}`)
    near(f1[0], 1)
    near(overlap[0], 1)
  }
  const identity = steps.map((noise) => meanOver(noise, (overall) => overall.identity!.f1))
  assert.ok(identity[3]! < identity[2]! && identity[2]! < identity[0]!, `identity F1: ${identity.join(', ')}`)
  const layout = steps.map((noise) => meanOver(noise, (overall) => overall.layout!.byIou[1]!.f1))
  for (let step = 1; step < layout.length; step++) assert.ok(layout[step]! <= layout[step - 1]! + 1e-12, `layout F1 at 0.5: ${layout.join(', ')}`)
  assert.ok(layout[3]! < layout[0]!)
})

test('a harder threshold scores lower than an easier one under noise, and they agree on none', () => {
  for (const name of ['low', 'medium', 'high'] as const) {
    const [easy, hard] = [0, 1].map((index) => meanOver(NOISE_PRESETS[name], (overall) => overall.detection.byIou[index]!.f1))
    assert.ok(hard! < easy!, `${name}: ${hard} is not below ${easy}`)
  }
})

test('a scale factor shows in the scale error, and in nothing it should not: 1.1 reads as +10 percent', () => {
  const noise: NoiseModel = { ...NOISE_NONE, scaleFactor: 1.1 }
  for (const seed of SEEDS) {
    const scale = pooled(noise, seed).scale!
    near(scale.meanSignedErrorPct, 10, 1e-7)
    near(scale.meanAbsErrorPct, 10, 1e-7)
  }
  const small = pooled({ ...NOISE_NONE, scaleFactor: 0.9 }, 1).scale!
  near(small.meanSignedErrorPct, -10, 1e-7)
  near(pooled({ ...NOISE_NONE, scaleFactor: 1.02 }, 1).scale!.meanAbsErrorPct, 2, 1e-7)
  assert.ok(pooled(noise, 1).detection.byIou[1]!.f1! < 1, 'a wrong scale also spoils the overlap at 0.5')
})

test('dropping objects lowers recall and leaves precision at 1; the rooms and the rest of the scan are as they were', () => {
  for (const seed of SEEDS) {
    const clean = pooled(NOISE_NONE, seed).detection.byIou[1]!
    const dropped = pooled({ ...NOISE_NONE, dropRate: 0.3 }, seed).detection.byIou[1]!
    assert.equal(dropped.precision, 1)
    assert.ok(dropped.recall! < clean.recall!, `seed ${seed}: recall ${dropped.recall}`)
    assert.equal(dropped.fp, 0)
  }
  const heavy = pooled({ ...NOISE_NONE, dropRate: 0.6 }, 1).detection.byIou[1]!
  const light = pooled({ ...NOISE_NONE, dropRate: 0.2 }, 1).detection.byIou[1]!
  assert.ok(heavy.recall! < light.recall!)
})

test('duplicates, splits and spurious boxes lower precision and leave recall at 1; label confusion lowers both', () => {
  const cases: Array<[string, Partial<NoiseModel>]> = [
    ['duplicates', { duplicateRate: 0.5 }],
    ['splits', { splitRate: 0.5 }],
    ['clutter', { clutterRate: 0.5 }],
  ]
  for (const [name, change] of cases) {
    const result = pooled({ ...NOISE_NONE, ...change }, 1).detection.byIou[0]!
    assert.ok(result.precision! < 1, `${name}: precision ${result.precision}`)
    assert.equal(result.recall, 1, `${name}: recall`)
  }
  const confused = pooled({ ...NOISE_NONE, labelConfusionRate: 0.4 }, 1).detection.byIou[0]!
  assert.ok(confused.precision! < 1 && confused.recall! < 1)
  const ignored = evaluate(...(() => {
    const run = generateSynthetic({ seed: 1, noise: { ...NOISE_NONE, labelConfusionRate: 0.4 } })
    return [run.truths, run.sets, defaultOptions({ labels: 'ignore' })] as const
  })()).overall.detection.byIou[0]!
  assert.equal(ignored.f1, 1, 'with labels ignored a confused label costs nothing')
})

test('position, size and yaw errors each lower the overlap on their own', () => {
  const base = pooled(NOISE_NONE, 1).detection.byIou[1]!
  for (const change of [{ positionSigmaM: 0.15 }, { sizeSigmaFraction: 0.25 }, { yawSigmaDeg: 25 }, { scanOffsetM: 0.3 }] as Partial<NoiseModel>[]) {
    const result = pooled({ ...NOISE_NONE, ...change }, 1).detection.byIou[1]!
    assert.ok(result.meanIou! < base.meanIou!, JSON.stringify(change))
  }
})

test('a scan registered a little off the truth frame costs identity precision: a sighting that overlaps no truth object is a wrong pair', () => {
  // Identity is scored against the truth frame, so a scan that is not registered to it is scored as it stands: at 0.1 m some
  // small objects no longer overlap their truth box at 0.25, and the matcher, which follows an object over 0.75 m, still pairs them.
  const none = meanOver(NOISE_NONE, (overall) => overall.identity!.precision)
  const shifted = meanOver({ ...NOISE_NONE, scanOffsetM: 0.1 }, (overall) => overall.identity!.precision)
  near(none, 1)
  assert.ok(shifted < 1, `precision ${shifted}`)
  const sightings = pooled({ ...NOISE_NONE, scanOffsetM: 0.1 }, 1).identity!
  assert.ok(sightings.attributed < sightings.sightings, 'some sightings depict no truth object')
  assert.equal(pooled(NOISE_NONE, 1).identity!.attributed, pooled(NOISE_NONE, 1).identity!.sightings)
})

test('changing one rate leaves the errors of the others, and of the objects it did not touch, as they were', () => {
  const truth = syntheticRooms(1)[0]!
  const base: NoiseModel = { ...NOISE_PRESETS.medium, dropRate: 0, splitRate: 0, duplicateRate: 0, labelConfusionRate: 0, clutterRate: 0 }
  const clean = degrade(truth, base, 1, 0)
  const dropping = degrade(truth, { ...base, dropRate: 0.5 }, 1, 0)
  assert.ok(Object.values(dropping.sources).length < Object.values(clean.sources).length)
  const centerOf = (run: ReturnType<typeof degrade>, source: string): number[] | undefined => {
    const id = Object.entries(run.sources).find(([, from]) => from === source)?.[0]
    return run.set.boxes.find((candidate) => candidate.id === id)?.center
  }
  for (const box of truth.boxes) {
    const kept = centerOf(dropping, box.id)
    if (kept) assert.deepEqual(kept, centerOf(clean, box.id), `${box.id} keeps its error when another object is dropped`)
  }
  assert.ok(dropping.set.planes.length < clean.set.planes.length, 'the drop rate applies to planes too')
  for (const plane of dropping.set.planes) assert.deepEqual(plane, clean.set.planes.find((other) => other.id === plane.id), `${plane.id} keeps its error when another plane is dropped`)
  const moreClutter = degrade(truth, { ...base, clutterRate: 0.5 }, 1, 0)
  assert.deepEqual(moreClutter.set.planes, clean.set.planes, 'spurious boxes do not move the planes')
  assert.deepEqual(moreClutter.set.points, clean.set.points, 'nor the named points')
  assert.deepEqual(moreClutter.set.boxes.filter((_, index) => moreClutter.sources[moreClutter.set.boxes[index]!.id] !== null), clean.set.boxes, 'nor the objects')
})

test('scores rank the boxes: a box that is right scores above a spurious one, and scores: false leaves them out', () => {
  const run = generateSynthetic({ seed: 1, noise: { ...NOISE_PRESETS.high } })
  for (const set of run.sets) {
    const sources = run.sources[`${set.roomId}/${set.scanId}`]!
    const right = set.boxes.filter((box) => sources[box.id] !== null)
    const spurious = set.boxes.filter((box) => sources[box.id] === null)
    for (const box of [...right, ...spurious]) assert.ok(box.score! >= 0 && box.score! <= 1)
    for (const box of spurious) assert.ok(box.score! <= 0.5)
  }
  const unscored = generateSynthetic({ seed: 1, noise: { ...NOISE_NONE, scores: false } })
  assert.ok(unscored.sets.every((set) => set.boxes.every((box) => box.score === undefined)))
})

test('every preset states what it does: the numbers are ordered from none to high', () => {
  const keys: Array<keyof NoiseModel> = ['positionSigmaM', 'sizeSigmaFraction', 'yawSigmaDeg', 'dropRate', 'labelConfusionRate', 'splitRate', 'duplicateRate', 'clutterRate', 'scanOffsetM', 'scanYawSigmaDeg', 'pointSigmaM']
  for (const key of keys) {
    const series = NOISE_PRESET_NAMES.map((name) => NOISE_PRESETS[name][key] as number)
    for (let step = 1; step < series.length; step++) assert.ok(series[step]! >= series[step - 1]!, `${key}: ${series.join(', ')}`)
  }
  assert.deepEqual(NOISE_PRESET_NAMES.map((name) => NOISE_PRESETS[name].scaleFactor), [1, 1, 1.02, 1.06])
})
