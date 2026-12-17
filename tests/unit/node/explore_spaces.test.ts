import test from 'node:test'
import assert from 'node:assert/strict'
import {
  atlasPath,
  datedScans,
  outline,
  dimensions,
  footprint,
  matches,
  label,
  type Space,
  type Anchor,
} from '../../../src/explore/model.ts'
const chair: Anchor = {
  role: 'object',
  tag: 'CHAIR',
  nodeName: 'Chair 2',
  id: 'seat',
  size: [0.6, 0.9, 0.5],
  rotation: [0, 0, 0, 1],
  center: [1, 0.45, -3],
  boundary: 'extent',
}
const item: Anchor = { ...chair, nodeName: 'Other 1', tag: 'OTHER', id: 'unknown', center: [1, 0.2, -2] }
const data: Space = {
  key: 'Office',
  name: 'Front Office',
  slug: 'abc',
  scanId: 's',
  objects: 2,
  surfaces: 0,
  height: 3,
  area: 4,
  anchors: [chair, item],
  plan: {
    floorZ: 0,
    rooms: [
      {
        polygon: [
          [1, 2],
          [1, 4],
          [2, 4],
          [2, 2],
        ],
      },
    ],
    walls: [],
    objects: [
      {
        objectId: 'seat',
        label: 'Chair',
        u: 1,
        v: 3,
        z: 0.45,
        footprint: [
          [0.5, 3],
          [1, 3],
          [1, 2],
        ],
      },
    ],
  },
}
test('floor coordinates and object footprints share the same map basis', () => {
  assert.deepEqual(outline(data), [
    [1, -2],
    [1, -4],
    [2, -4],
    [2, -2],
  ])
  assert.deepEqual(footprint(data, chair), [
    [0.5, -3],
    [1, -3],
    [1, -2],
  ])
  assert.deepEqual(footprint(data, item), [[1, -2]])
})
test('search works across spaces, object names and original native categories', () => {
  assert.equal(matches(data, ' FRONT ').whole, true)
  assert.deepEqual(matches(data, 'CHAIR').hits, [chair])
  assert.deepEqual(matches(data, 'other').hits, [item])
  assert.deepEqual(matches(data, 'unidentified').hits, [item])
  assert.equal(label(item), 'Unidentified object 1')
  assert.equal(matches(data, 'counter').visible, false)
})
test('dimensions preserve original axes and a point is not assigned a size', () => {
  assert.equal(dimensions(chair), '0.90 × 0.60 × 0.50 m')
  assert.deepEqual(chair.size, [0.6, 0.9, 0.5])
  assert.equal(dimensions({ ...chair, boundary: 'point' }), 'Position only')
})
test('atlas data stays inside the opt-in origin and room folder', () => {
  assert.equal(atlasPath('High-ceilingRoom'), '/atlas/rooms/High-ceilingRoom/')
  for (const value of ['', '//external', '%2e%2e', '../../', 'app?id=3', 'x#y', 'a/b', 'x\\y'])
    assert.throws(() => atlasPath(value))
})

test('the capture picker orders real dates in the selected space without mutating the library', () => {
  const first = { ...data, captured: '2026-06-14T12:00:00Z' }
  const last = { ...data, key: 'second', captured: '2026-06-14T10:30:00-04:00' }
  const list = [first, { ...last, slug: 'another' }, data, { ...last, captured: 'unknown' }, last]
  assert.deepEqual(datedScans(list, first), [last, first])
  assert.equal(list[0], first)
})
