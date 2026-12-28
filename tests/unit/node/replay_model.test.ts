import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewReplay, replayRows, type Pair, type Point, type Visit } from '../../../src/viewer/replay-model.ts'

function pair(x = 0.5): Pair {
  const visit = (n: number): Visit => ({
    visitId: String(n), placeId: 'home', placeName: 'Home', revision: 1,
    roomId: 'a', roomName: 'Studio', frameId: 'fixed', aligned: true, observedAt: '2026-01-0' + n + 'T10:00:00Z',
    objects: [{ objectId: 'light', label: 'Lamp', confirmed: true, positionM: [n === 1 ? 0 : x, 0, 0],
      accuracyM: 0.07, evidenceId: 'e' + n, earth: null }],
  })
  return { schema: 'companion.visits.v1', visits: [visit(1), visit(2)] }
}
test('replay follows the Memory threshold including overlapping error radii', () => {
  assert.equal(replayRows(pair())[0]?.distance, 0.5)
  assert.equal(replayRows(pair(0.15))[0]?.status, 'moved')
  assert.equal(replayRows(pair(0.149))[0]?.status, 'within_error')
  const sample = pair()
  for (const visit of sample.visits) visit.objects[0]!.accuracyM = 0.25
  assert.equal(replayRows(sample)[0]?.status, 'within_error')
  sample.visits[1].objects[0]!.accuracyM = null
  assert.equal(replayRows(sample)[0]?.status, 'unverified')
  sample.visits[1].objects[0]!.accuracyM = 0.01
  sample.visits[0].objects[0]!.confirmed = false
  assert.equal(replayRows(sample)[0]?.distance, null)
})
test('labels alone never join sightings', () => {
  const sample = pair()
  sample.visits[0].objects[0]!.objectId = 'different'
  assert.deepEqual(replayRows(sample).map(row => row.status), ['only_before', 'only_after'])
  for (const row of replayRows(sample)) assert.match(row.answer, /may have missed/)
})
test('unrelated, out-of-order or corrupt observations cannot form a scene', () => {
  for (const patch of [{ visitId: '1' }, { aligned: false }, { placeId: 'different' }, { roomId: 'different' },
    { frameId: null }, { frameId: 'other' }, { observedAt: '2026-01-01T10:00:00Z' }, { observedAt: 'unknown' }]) {
    const sample = pair()
    Object.assign(sample.visits[1], patch)
    assert.deepEqual(replayRows(sample), [])
  }
  const sample = pair()
  sample.visits[1].objects.push(sample.visits[1].objects[0]!)
  assert.deepEqual(replayRows(sample), [])
  assert.deepEqual(replayRows(pair(Number.NaN)), [])
})

function rotatedRoom(): Pair {
  const sample = pair(0.6)
  const anchors: Point[] = [[-1, 1, 0], [2, 0, 2], [2, 0, -2], [0, 2, -1]]
  for (const v of sample.visits) {
    v.frameId = null
    v.aligned = false
    v.objects[0]!.accuracyM = 0.01
    v.objects.push(...anchors.map((positionM, i) => ({
      ...v.objects[0]!, objectId: 'anchor-' + i, label: 'Anchor ' + i, positionM,
    })))
  }
  for (const o of sample.visits[1].objects) {
    const [x, y, z] = o.positionM!
    o.positionM = [4 - y, z - 1, 2 - x]
  }
  return sample
}

test('independent fits estimate differences in the earlier frame, without changing source evidence', () => {
  const sample = rotatedRoom()
  const original = structuredClone(sample)
  const result = reviewReplay(sample)
  assert.equal(result.mode, 'automatic')
  assert.equal(result.transferable, false)
  assert.match(result.note, /4 of 5/)
  const lamp = result.rows[0]!
  assert.equal(lamp.id, 'light')
  assert.equal(lamp.status, 'estimated')
  assert.equal(lamp.moved, false)
  assert.match(lamp.answer, /estimate/i)
  assert.ok(Math.abs(lamp.distance! - 0.6) < 1e-8)
  assert.ok(Math.abs(lamp.after!.positionM![0] - 0.6) < 1e-8)
  assert.ok(result.rows.slice(1).every(r => r.status === 'unverified'))
  assert.deepEqual(sample, original)
})

test('shared frames stay fixed and missing accuracy is never treated as zero', () => {
  const sample = pair()
  sample.visits[0].objects[0]!.accuracyM = null
  const result = reviewReplay(sample)
  assert.equal(result.mode, 'shared')
  assert.equal(result.transferable, true)
  assert.equal(result.rows[0]?.status, 'unverified')
  assert.match(result.rows[0]!.summary, /0.50 m.*accuracy unknown/i)
  assert.match(result.rows[0]!.answer, /cannot verify/i)
  const automatic = rotatedRoom()
  automatic.visits[0].objects[1]!.accuracyM = null
  assert.ok(replayRows(automatic).every(row => row.status === 'unverified'))
})

test('a weak fit, missing identity or unrelated visits cannot unlock replay or export', () => {
  for (const modify of [
    (v: Visit) => v.objects.pop(),
    (v: Visit) => { v.objects[1]!.objectId = 'other' },
    (v: Visit) => { v.objects[1]!.confirmed = false },
    (v: Visit) => { v.objects[1]!.positionM = null },
    (v: Visit) => { v.objects[1]!.positionM = [Infinity, 1, 2] },
    (v: Visit) => { v.roomId = 'other' },
    (v: Visit) => { v.placeId = 'other' },
    (v: Visit) => { v.observedAt = '1900-01-01T01:01:01Z' },
  ]) {
    const sample = rotatedRoom()
    modify(sample.visits[1])
    const result = reviewReplay(sample)
    assert.equal(result.transferable, false)
    assert.deepEqual(result.rows, [])
  }
})

test('mirror images, rescaling and competing fits cannot support a comparison', () => {
  const review = (a: Point[], b: Point[]) => {
    const sample = rotatedRoom()
    for (const [i, v] of sample.visits.entries()) {
      v.objects = (i ? b : a).map((positionM, j) => ({ ...v.objects[0]!, objectId: String(j), positionM }))
    }
    const result = reviewReplay(sample)
    assert.equal(result.transferable, false)
    assert.deepEqual(result.rows, [])
    return result.mode
  }
  const block: Point[] = [[0,0,0], [2,0,0], [0,3,0], [0,0,4], [2,3,4], [2,3,0], [0,3,4], [2,0,4]]
  review(block, block.map(([x,y,z]) => [-x, y, z]))
  review(block, block.map(([x,y,z]) => [x * 1.2, y * 1.2, z * 1.2]))
  const line: Point[] = Array.from({ length: 6 }, (_, i) => [i, 0, 0])
  review(line, line)
  const base: Point[] = [...line, [2,1,1], [1,0,2]]
  assert.equal(review([...base, [0,2,1], [4,1,2]], [...base, [0,-1,2], [4,-2,1]]), 'ambiguous')
})
