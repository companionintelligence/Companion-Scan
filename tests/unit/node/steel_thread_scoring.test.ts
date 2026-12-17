/**
 * Scoring what the server built against the synthetic truth (scripts/lib/steel-thread/scoring.ts): the ceiling of a Thing,
 * the server's world file read by the harness, the identity counted from the server's grouping, and the calibration pair.
 * The identity counts are checked against the harness's own identityCounts on the same scans: the same definitions, the
 * same numbers. No network.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/steel_thread_scoring.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { runThingCorrespondence, thingLikesForScan } from '../../../server/thing_match.ts'
import type { TruthRoom } from '../../../scripts/lib/eval-rooms/format.ts'
import { defaultOptions, evaluate, identityCounts } from '../../../scripts/lib/eval-rooms/metrics.ts'
import { generateSynthetic, NOISE_PRESETS, syntheticRooms } from '../../../scripts/lib/eval-rooms/synthetic.ts'
import {
  calibrationPair, identityFromServer, measuredSeparation, serverReconstruction, sidecarSightings, thingCeiling,
} from '../../../scripts/lib/steel-thread/scoring.ts'
import { buildSidecar } from '../../../scripts/lib/steel-thread/sidecar.ts'

const MATCH_TIME = '2000-01-01T00:00:00.000Z'

test('a Thing can say a box with no turn exactly: a room with no turned boxes is scored perfectly against its ceiling', () => {
  const living = syntheticRooms(1)[0]!
  const flat: TruthRoom = { ...living, boxes: living.boxes.map((box) => ({ ...box, yaw: 0 })) }
  const result = evaluate([flat], [thingCeiling(flat)], defaultOptions()).rooms[0]!
  for (const row of result.detection.byIou) assert.equal(row.f1, 1)
})

test('the oriented control is exact and detects a loss of yaw', () => {
  const living = syntheticRooms(1)[0]!
  const reference = thingCeiling(living)
  const rows = evaluate([living], [reference], defaultOptions()).rooms[0]!.detection.byIou
  for (const row of rows) assert.equal(row.f1, 1)
  const unturned = { ...reference, boxes: reference.boxes.map((box) => ({ ...box, yaw: 0 })) }
  const degraded = evaluate([living], [unturned], defaultOptions()).rooms[0]!.detection.byIou
  assert.ok(degraded.some((row) => row.f1 !== null && row.f1 < 1))
})

test('the server\'s Things are read as boxes sized by their facts, scored by their best sighting, and say which have no size', () => {
  const world = {
    worldId: 'world-test',
    things: [
      { thingId: 't1', canonicalLabel: 'sofa', position: { x: 1, y: 0.4, z: -2 }, facts: { lengthMm: 2000, widthMm: 900, heightMm: 850 } },
      { thingId: 't2', canonicalLabel: 'lamp', position: { x: 0, y: 1, z: 0 } },
    ],
    thingObservations: [
      { thingId: 't1', scanId: 's1', targetId: 's1:a:lod', confidence: 0.9 },
      { thingId: 't1', scanId: 's2', targetId: 's2:a:lod', confidence: 0.7 },
    ],
  }
  const set = serverReconstruction(world, 'living-rect')
  assert.equal(set.boxes.length, 2)
  assert.deepEqual(set.boxes[0]!.size, [2, 0.85, 0.9])
  assert.deepEqual(set.boxes[0]!.center, [1, 0.4, -2])
  assert.equal(set.boxes[0]!.score, 0.9)
  assert.equal(set.boxes[1]!.size, null)
  assert.ok(set.notes.some((note) => note.includes('no size in its facts')), set.notes.join('; '))
})

test('the identity the steel thread counts from the server\'s grouping equals the harness\'s own count on the same scans', () => {
  const options = defaultOptions()
  const run = generateSynthetic({ seed: 1, noise: NOISE_PRESETS.medium, scans: 2 })
  for (const roomId of ['living-rect', 'bedroom-narrow']) {
    const truth = run.truths.find((room) => room.roomId === roomId)!
    const sets = run.sets.filter((set) => set.roomId === roomId)
    const likes = sets.flatMap((set) => thingLikesForScan(
      { scanId: set.scanId, sessionId: null, capturedAt: set.capturedAt ?? null, localToWorld: null },
      set.boxes.map((box) => ({
        label: box.label,
        confidence: box.score ?? null,
        worldPos: { x: box.center[0], y: box.center[1], z: box.center[2] },
        objectId: box.id,
      })),
    ))
    const { things, observations } = runThingCorrespondence({ worldId: roomId, things: [], thingObservations: [] }, likes, MATCH_TIME)
    const mine = identityFromServer({
      truth,
      scans: sets.map((set) => ({ serverScanId: set.scanId, sightings: set })),
      observations: observations.map((observation) => ({ thingId: observation.thingId, scanId: observation.scanId, targetId: observation.targetId })),
      identityIou: options.identityIou,
    })
    const harness = identityCounts(truth, sets, options)!
    assert.equal(mine.sightings, harness.sightings, `${roomId}: sightings`)
    assert.equal(mine.attributed, harness.attributed, `${roomId}: attributed`)
    assert.equal(mine.truePairs, harness.truePairs, `${roomId}: true pairs`)
    assert.equal(mine.predictedPairs, harness.predictedPairs, `${roomId}: predicted pairs`)
    assert.equal(mine.correctPairs, harness.correctPairs, `${roomId}: correct pairs`)
    assert.equal(mine.things, things.length, `${roomId}: Things`)
  }
})

test('the uploaded sidecar is read back as the scan\'s own boxes, with the ids and sizes they were sent with', () => {
  const run = generateSynthetic({ seed: 2, noise: NOISE_PRESETS.medium, scans: 2 })
  const set = run.sets[0]!
  const sidecar = buildSidecar({
    set, sessionId: 'sess-read', projectId: 'proj-read', scanName: 'read back', capturedAt: set.capturedAt!, keyframeCount: 6, pointCount: 600, separationM: 1,
  })
  const read = sidecarSightings(sidecar, set.roomId, set.scanId)
  assert.equal(read.boxes.length, set.boxes.length)
  assert.deepEqual(read.boxes.map((box) => box.id), set.boxes.map((box) => box.id))
  for (let i = 0; i < set.boxes.length; i++) {
    const sent = set.boxes[i]!
    const got = read.boxes[i]!
    assert.ok(got.size, 'the box has a size')
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(got.size![axis]! - sent.size![axis]!) < 1e-9, `${sent.id} side ${axis}`)
  }
})

test('the calibration measures the distance the truth gives between its two points, exactly with no noise', () => {
  const truth = syntheticRooms(1)[0]!
  const set = generateSynthetic({ seed: 1, noise: NOISE_PRESETS.none, scans: 2 }).sets[0]!
  const pair = calibrationPair(truth)
  assert.ok(Math.abs(measuredSeparation(set, pair) - pair.distanceM) < 1e-9)
  assert.ok(pair.distanceM > 0)
})
