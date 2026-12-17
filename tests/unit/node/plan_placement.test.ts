import assert from 'node:assert/strict'
import test from 'node:test'
import { coversFloorTile, placementScanId, type RoomTiles } from '../../../src/viewer/room-view-model.ts'

const hall: RoomTiles = {
  originX: -2, originZ: 3, floorY: 0, cols: 2, rows: 2,
  tiles: ['seen', 'seen', 'little', null],
}

test('a second scan in the bend of an L owns its floor even when the hall is picked', () => {
  const office: RoomTiles = { ...hall, originX: -1.5, originZ: 3.5, cols: 1, rows: 1, tiles: ['seen'] }
  const scans = new Map([['hall', hall], ['office', office]])
  const drawn = [...scans.keys()]
  const under = drawn.filter((id) => coversFloorTile(scans.get(id)!, -1.25, 3.75))
  assert.deepEqual(under, ['office'])
  assert.equal(placementScanId(drawn, 'hall', under), 'office')
})

test('a lightly seen tile counts and a point beyond the last column cannot wrap to the next row', () => {
  assert.equal(coversFloorTile(hall, -2, 3.5), true)
  assert.equal(coversFloorTile(hall, -1, 3.25), false)
  assert.equal(coversFloorTile(hall, -2.01, 3.75), false)
  assert.equal(coversFloorTile(null, 0, 0), false)
})

test('overlapping scans need a selection on one of the hit floors', () => {
  const drawn = ['a', 'b', 'c']
  assert.equal(placementScanId(drawn, 'b', ['a', 'b']), 'b')
  assert.equal(placementScanId(drawn, 'c', ['a', 'b']), null)
  assert.equal(placementScanId(drawn, null, ['a', 'b']), null)
})

test('a sparse floor falls back to a visible selection or the only drawn scan, never a hidden floor', () => {
  assert.equal(placementScanId(['a', 'b'], 'b', []), 'b')
  assert.equal(placementScanId(['a', 'b'], 'hidden', []), null)
  assert.equal(placementScanId(['a'], 'hidden', []), 'a')
  assert.equal(placementScanId([], 'hidden', []), null)
})
