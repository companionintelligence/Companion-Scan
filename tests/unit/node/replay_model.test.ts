import assert from 'node:assert/strict'
import test from 'node:test'
import { replayRows, type Pair, type Visit } from '../../../src/viewer/replay-model.ts'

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
