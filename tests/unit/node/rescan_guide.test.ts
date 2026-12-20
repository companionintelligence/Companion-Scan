import test from 'node:test'
import assert from 'node:assert/strict'
import { RescanGuide, type GuideSample } from '../../../src/capture/rescan-guide.ts'

const chair = { key: 'chair-1', kind: 'chair', observedIndex: 10, unsure: true }
const sample: GuideSample = { scope: 'walk-1', captureIndex: 20, tracking: true, tags: [chair], gap: 'left', seen: 4 }

test('measured surfaces take priority, never inferred from pose, tiles or an unavailable map', () => {
  const guide = new RescanGuide(sample.scope)
  const empty = { floors: 0, ceilings: 0, walls: 0 }
  assert.match(guide.update({ ...sample, planes: empty })!.detail, /Floor planes · 0 → 0/)
  assert.equal(guide.update({ ...sample, seen: 9 })!.done, false)
  const floor = { ...sample, planes: { ...empty, floors: 1 } }
  assert.equal(guide.update({ ...floor, tracking: false })!.done, false)
  assert.match(guide.update(floor)!.detail, /Floor planes · 0 → 1/)
  const next = new RescanGuide(sample.scope)
  assert.match(next.update(floor)!.detail, /Ceiling planes/)
  assert.equal(next.update({ ...sample, planes: { ...floor.planes, ceilings: 2 } })!.done, true)
  assert.equal(next.update({ ...sample, scope: 'walk-2' }), null)
})

test('a late camera result, neighbor or manual confirmation cannot stand in for new evidence', () => {
  const guide = new RescanGuide(sample.scope)
  assert.deepEqual(guide.update(sample)!.keys, [chair.key])
  const nearby = { ...chair, key: 'chair-2', unsure: false, observedIndex: 22 }
  assert.equal(guide.update({ ...sample, tags: [nearby, { ...chair, observedIndex: 19 }] })!.done, false)
  assert.equal(guide.update({ ...sample, tracking: false })!.keys.length, 0)
  const confirmed = guide.update({ ...sample, tags: [{ ...chair, unsure: false, observedIndex: 0 }] })!
  assert.match(confirmed.detail, /No new sighting/)
  assert.match(guide.update({ ...sample, tags: [nearby] })!.title, /Tag changed/)
  const rechecked = guide.update({ ...sample, tags: [{ ...chair, observedIndex: 24 }] })!
  assert.match(rechecked.detail, /still unsure/)
  const better = guide.update({ ...sample, tags: [{ ...chair, observedIndex: 30, unsure: false }] })!
  assert.match(better.detail, /clearer/)
})

test('category highlights follow the current walk and expire at the tracking boundary', () => {
  const guide = new RescanGuide(sample.scope, 'chair')
  assert.deepEqual(guide.update(sample)!.keys, [chair.key])
  const tags = [chair, { ...chair, key: 'other', kind: 'armchair' }, { ...chair, key: 'second' }]
  assert.deepEqual(guide.update({ ...sample, tags })!.keys, ['chair-1', 'second'])
  assert.match(guide.update({ ...sample, tags: [] })!.detail, /1 → 0/)
  assert.equal(guide.update({ ...sample, scope: 'new-epoch' }), null)
})

test('coverage waits for new measured tile coverage, not a change of heading', () => {
  const guide = new RescanGuide(sample.scope)
  const empty = { ...sample, tags: [] }
  assert.match(guide.update(empty)!.title, /on the left/)
  assert.equal(guide.update({ ...empty, gap: 'right' })!.done, false)
  assert.equal(guide.update({ ...empty, seen: 5 })!.done, true)
})

test('Next advances past a tag with inconclusive new evidence', () => {
  const guide = new RescanGuide(sample.scope)
  guide.update(sample)
  const tags = [{ ...chair, observedIndex: 26 }, { ...chair, key: 'chair-2' }]
  assert.match(guide.update({ ...sample, tags })!.detail, /still unsure/)
  guide.next()
  assert.deepEqual(guide.update({ ...sample, tags })!.keys, ['chair-2'])
})
