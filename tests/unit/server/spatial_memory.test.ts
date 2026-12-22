import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exactSpatialSearch, type SpatialQuery, type SpatialRecord } from '../../../server/spatial_memory.ts'

const query: SpatialQuery = {
  xyz: [0, 0, 0], scope: 'owner|shop|bench|generation-7|model-1', radiusM: 0.15,
  sinceMs: 100, untilMs: 120, embedding: [1, 0], limit: 1,
}
const candidate = (id: string, patch: Partial<SpatialRecord> = {}): SpatialRecord => ({
  id, xyz: [0, 0, 0], timeMs: 110, scope: query.scope, embedding: [1, 0], ...patch,
})

test('rank after matching partition, time, exact metric ball and feature space', () => {
  const candidates = [
    candidate('other', { scope: 'owner|shop|office|generation-7|model-1' }),
    candidate('old-model', { scope: query.scope + '-old' }),
    candidate('expired', { timeMs: 99 }), candidate('end', { timeMs: 120 }),
    candidate('outside', { xyz: [0.14, 0, 0.14] }), candidate('far', { xyz: [0, 1, 0] }),
    candidate('inside', { xyz: [0, 0, 0.05], embedding: [3, 4] }),
    candidate('boundary', { xyz: [0.15, 0, 0], timeMs: 100, embedding: [9, 0] }),
  ]
  assert.deepEqual(exactSpatialSearch(candidates, query), [{ id: 'boundary', distanceM: .15, cosine: 1 }])
  assert.deepEqual(exactSpatialSearch(candidates, { ...query, limit: 3 }).at(-1), { id: 'inside', distanceM: .05, cosine: .6 })
  assert.deepEqual(exactSpatialSearch(candidates, { ...query, embedding: undefined }), [{ id: 'inside', distanceM: .05, cosine: null }])
})

test('ties use nearest, newest, then stable ID, with deterministic output regardless of insertion order', () => {
  const records = [
    candidate('far', { xyz: [0, 0, .05] }), candidate('old', { timeMs: 109 }), candidate('b'), candidate('a'),
  ]
  for (const values of [records, [...records].reverse()]) {
    assert.deepEqual(exactSpatialSearch(values, { ...query, limit: 10 }).map(hit => hit.id), ['a', 'b', 'old', 'far'])
  }
})

test('invalid geometry, missing vectors, mismatched dimensions and unsupported queries fail closed', () => {
  const bad = [
    candidate('missing', { embedding: undefined }), candidate('zero', { embedding: [0, 0] }),
    candidate('invalid', { embedding: [NaN, 0] }), candidate('dim', { embedding: [1, 0, 0] }),
    candidate('invalid pose', { xyz: [0, Infinity, 0] }), candidate('no date', { timeMs: NaN }),
  ]
  assert.deepEqual(exactSpatialSearch(bad, query), [])
  for (const patch of [{ radiusM: Infinity }, { radiusM: 0 }, { scope: '' }, { untilMs: 100 }, { limit: -1 }, { embedding: [NaN] }])
    assert.deepEqual(exactSpatialSearch([candidate('a')], { ...query, ...patch }), [])
})
