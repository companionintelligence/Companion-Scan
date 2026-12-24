import test from 'node:test'
import assert from 'node:assert/strict'
import type { Anchor } from '../../../src/explore/model.ts'
import { frameAt, resolveTour, stopsFor } from '../../../src/explore/tour-plan.ts'

const chair: Anchor = { id: 'seat', role: 'object', center: [1, 2, 3], nodeName: 'Blue chair', tag: 'CHAIR',
  boundary: 'point', size: [], rotation: [0, 0, 0, 1] }
const table = { ...chair, id: 'oak', nodeName: 'Oak table', tag: 'Table' }
const space = { slug: 'office', scanId: 'desk', anchors: [chair, table],
  source: { primary: '/scans/demo.glb', model: '', jobs: '', built: true, downloads: [] } }
const plan = { version: 1, place: 'office', scan: 'desk', seconds: 18, kinds: ['table', 'chair'] }
test('a tour uses local 3D anchors in proposed order and never imports media or coordinates', () => {
  const result = resolveTour(JSON.stringify(plan), space)
  assert.equal(result.seconds, 18)
  assert.deepEqual(result.stops.map(s => s.anchor), [table, chair])
  assert.equal(result.stops[0].title, table.nodeName)
  for (const change of [{ version: 2 }, { place: 'other' }, { scan: 'other' }, { seconds: 7 }, { seconds: 61 },
    { seconds: 8.5 }, { kinds: [] }, { kinds: ['chair', 'chair'] }, { kinds: ['object'] }, { kinds: ['lamp'] },
    { kinds: ['chair', '<script>'] }, { kinds: ['blue chair'] }, { url: 'https://example.com' }, { center: [0, 0, 0] }]) {
    assert.throws(() => resolveTour(JSON.stringify({ ...plan, ...change }), space))
  }
  assert.throws(() => resolveTour(JSON.stringify(plan), { ...space, source: undefined }))
  assert.throws(() => resolveTour(JSON.stringify(plan), { ...space, anchors: [table, { ...chair, center: [0, NaN, 0] }] }))
  assert.throws(() => resolveTour(' '.repeat(4100) + JSON.stringify(plan), space))
  assert.throws(() => resolveTour('not json', space))
})
test('a tour begins and ends wide, rests on each stop, and supports a room without 3D anchors', () => {
  const stops = stopsFor([chair, table])
  assert.equal(frameAt(stops, 0).from, undefined)
  assert.equal(frameAt(stops, .3).to, chair)
  assert.equal(frameAt(stops, .3).blend, 1)
  assert.equal(frameAt(stops, .6).to, table)
  assert.equal(frameAt(stops, .6).active, 1)
  assert.equal(frameAt(stops, 1).to, undefined)
  assert.equal(frameAt(stops, 1).blend, 1)
  assert.equal(frameAt([], .5).to, undefined)
})
test('a wall stop matches floor plan WALL_FACE geometry without confusing wall art', () => {
  const wall = { ...chair, id: 'east', role: 'surface' as const, tag: 'WALL_FACE', nodeName: 'East wall' }
  const art = { ...chair, tag: 'WALL_ART' }
  const proposal = JSON.stringify({ ...plan, kinds: ['wall'] })
  assert.throws(() => resolveTour(proposal, { ...space, anchors: [art] }), /No 3D position/)
  assert.equal(resolveTour(proposal, { ...space, anchors: [art, wall] }).stops[0].anchor, wall)
})
