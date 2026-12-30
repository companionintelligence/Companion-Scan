import test from 'node:test'
import assert from 'node:assert/strict'
import {
  atlasPath,
  planWall,
  datedScans,
  outline,
  dimensions,
  footprint,
  matches,
  libraryNote,
  directoryNote,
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
test('"No matches" waits for a search: an empty list with nothing typed says nothing was saved instead', () => {
  assert.equal(libraryNote(0, ''), null, 'a server with no spaces, before anything is typed')
  assert.equal(libraryNote(0, '   '), null, 'spaces typed into the box are not a search')
  assert.equal(libraryNote(0, 'sofa'), 'No matches. Try a room name, wall or table.')
  assert.equal(libraryNote(2, 'kitchen'), null, 'a search that found spaces')
  assert.equal(libraryNote(2, ''), null)
  assert.equal(directoryNote('objects', 0, ''), 'No saved spaces found.')
  assert.equal(directoryNote('surfaces', 3, ''), 'No surfaces in these spaces.')
  assert.equal(directoryNote('objects', 3, ' sofa '), 'No matches. Try another search or choose a space.')
  assert.equal(directoryNote('objects', 0, 'sofa'), 'No matches. Try another search or choose a space.')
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

test('plan walls preserve both endpoints and only outline a measured height range', () => {
  const line = { x1: 1, y1: 1, x2: 4, y2: 5 }
  const measured = planWall({ ...line, bottomZ: 0.25, topZ: 3.25 }, 1, 1)
  assert.deepEqual(measured.center, [2.5, 1.75, -3])
  assert.deepEqual(measured.size, [5, 3])
  assert.equal(dimensions(measured), '5.00 × 3.00 m')
  assert.equal(dimensions(planWall({ ...line, bottomZ: 1, topZ: 7 }, 0, 1)), '5.00 × 6.00 m')
  assert.deepEqual(measured.corners, [[1, 0.25, -1], [4, 0.25, -5], [4, 3.25, -5], [1, 3.25, -1]])
  for (const range of [{}, { bottomZ: 3, topZ: 1 }, { bottomZ: 0, topZ: Infinity }]) {
    const trace = planWall({ ...line, ...range }, 0, 1)
    assert.deepEqual(trace.center, [2.5, 1, -3])
    assert.deepEqual(trace.size, [5])
    assert.deepEqual(trace.corners, [[1, 1, -1], [4, 1, -5]])
  }
})
