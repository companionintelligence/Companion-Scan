import test from 'node:test'
import { PointCloud } from '../../../src/scene/pointcloud.ts'
import assert from 'node:assert/strict'
import { RescanGuide, type GuideSample } from '../../../src/capture/rescan-guide.ts'

const chair = { key: 'chair-1', kind: 'chair', observedIndex: 10, unsure: true }
const sample: GuideSample = { scope: 'walk-1', captureIndex: 20, tracking: true, tags: [chair], gap: 'left', seen: 4 }

test('camera timeout cancels the request for another photo, but Find can still use an existing tag', () => {
  const guide = new RescanGuide(sample.scope)
  assert.deepEqual(guide.update(sample)?.keys, [chair.key])
  const timedOut = { ...sample, cameraTimedOut: true }
  const paused = guide.update(timedOut)!
  assert.deepEqual(paused.keys, [])
  assert.match(paused.detail, /Save this walk/)
  assert.deepEqual(new RescanGuide(sample.scope, 'chair').update(timedOut)?.keys, [chair.key])
})

test('only a general guide resumes in the same walk after a tracking reset, with no old targets', () => {
  const first = { ...sample, walkKey: 'home' }
  const guide = new RescanGuide(first.scope, undefined, first.walkKey)
  assert.deepEqual(guide.update(first)?.keys, [chair.key])
  const next = { ...first, scope: 'epoch-2', tags: [], seen: 1 }
  assert.deepEqual(guide.update(next)?.keys, [])
  assert.match(guide.update(next)!.detail, /1 → 1/)
  assert.equal(guide.update({ ...next, scope: 'other-walk', walkKey: 'office' }), null)
  const find = new RescanGuide(first.scope, 'chair', first.walkKey)
  assert.equal(find.update(next), null)
})

test('a rescan of one target that a tracking reset ends says so; other ends say nothing (#969)', () => {
  const first = { ...sample, walkKey: 'home' }
  const reset = { ...first, scope: 'epoch-2', tags: [], seen: 1 }
  const pinned = RescanGuide.pin(first, chair)
  assert.equal(pinned.endedBy(first), undefined, 'still in the view it began in')
  assert.equal(pinned.update(reset), null)
  assert.equal(pinned.endedBy(reset), 'Tracking started over, so the rescan of the chair stopped. Start it again when you’re ready.')
  const find = new RescanGuide(first.scope, 'chair', first.walkKey)
  assert.equal(find.update(reset), null)
  assert.match(find.endedBy(reset)!, /^Tracking started over, so the search for the chair stopped\./)
  // Another walk, a guide with no walk to belong to, and a general guide that carries on are not this case.
  assert.equal(pinned.endedBy({ ...reset, walkKey: 'office' }), undefined)
  assert.equal(new RescanGuide(sample.scope, 'chair').endedBy(reset), undefined)
  const general = new RescanGuide(first.scope, undefined, first.walkKey)
  assert.match(general.update(reset)!.title, /Tracking changed/)
  assert.equal(general.endedBy(reset), undefined)
})

test('a photo with a confident label and fallback depth gets a side view, then a measured update', () => {
  const guide = new RescanGuide(sample.scope)
  const photo = { ...chair, unsure: false, unplaced: true }
  const walk = { ...sample, tags: [photo] }
  assert.match(guide.update(walk)!.detail, /Depth unknown/)
  const find = new RescanGuide(sample.scope, 'chair')
  assert.match(find.update(walk)!.detail, /Depth unknown for 1 of 1/)
  assert.deepEqual(find.update(walk)!.target, { mode: 'find', kind: 'chair', unplaced: 1, keys: ['chair-1'] })
  assert.equal(find.update({ ...walk, tracking: false })!.target, undefined)
  assert.match(guide.update({ ...walk, tags: [{ ...photo, observedIndex: 21 }] })!.detail, /still unknown/)
  const unresolved = guide.update({ ...walk, tags: [{ ...photo, observedIndex: 21 }] })!
  assert.equal(unresolved.done, false)
  assert.equal(unresolved.canSkip, true)
  const placed = { ...walk, tags: [{ ...photo, observedIndex: 22, unplaced: false }] }
  assert.equal(guide.update(placed)!.done, true)
  assert.match(guide.update(placed)!.detail, /Depth now available/)
  assert.doesNotMatch(find.update(placed)!.detail, /unknown/)
  assert.equal(find.update(placed)!.target?.unplaced, 0)
  guide.next()
  assert.match(guide.update(walk)!.title, /tile/)
})

test('skip defers an unreachable surface for this guide without inventing measurements', () => {
  const guide = new RescanGuide(sample.scope)
  const walk = { ...sample, planes: Object.freeze({ floors: 1, ceilings: 0, walls: 0 }) }
  assert.equal(guide.update(walk)!.canSkip, true)
  assert.equal(guide.update({ ...walk, tracking: false })!.canSkip, false)
  assert.match(guide.update(walk)!.title, /ceiling/)
  guide.next(true)
  assert.match(guide.update(walk)!.detail, /Wall not detected yet/)
  guide.next(true)
  assert.deepEqual(guide.update(walk)!.keys, [chair.key])
  assert.equal(guide.update(walk)!.canSkip, false)
  const restarted = new RescanGuide(sample.scope)
  assert.match(restarted.update(walk)!.detail, /Ceiling not detected yet/)
  const measured = restarted.update({ ...walk, planes: { ...walk.planes, ceilings: 1 } })!
  assert.equal(measured.done, true)
  assert.equal(measured.canSkip, false)
})

test('measured surfaces take priority, never inferred from pose, tiles or an unavailable map', () => {
  const guide = new RescanGuide(sample.scope)
  const empty = { floors: 0, ceilings: 0, walls: 0 }
  assert.match(guide.update({ ...sample, planes: empty })!.detail, /Floor not detected yet/)
  assert.equal(guide.update({ ...sample, seen: 9 })!.done, false)
  const floor = { ...sample, planes: { ...empty, floors: 1 } }
  assert.equal(guide.update({ ...floor, tracking: false })!.done, false)
  assert.match(guide.update(floor)!.detail, /Floor planes · 0 → 1/)
  const next = new RescanGuide(sample.scope)
  assert.match(next.update(floor)!.detail, /Ceiling not detected yet/)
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
  assert.equal(confirmed.done, false)
  assert.match(guide.update({ ...sample, tags: [nearby] })!.title, /Tag changed/)
  const rechecked = guide.update({ ...sample, tags: [{ ...chair, observedIndex: 24 }] })!
  assert.match(rechecked.detail, /still unsure/)
  assert.equal(rechecked.done, false)
  assert.equal(rechecked.canSkip, true)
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

test('Find only promises a ring if one of the requested tags actually drew', () => {
  const guide = new RescanGuide(sample.scope, 'chair')
  const request = { ...sample, visibleFocus: new Set<string>(), focusDirection: 'Turn left slowly' }
  const away = guide.update(request)!
  assert.match(away.title, /Turn left slowly/)
  assert.match(away.detail, /List/)
  assert.deepEqual(away.keys, [chair.key])
  assert.equal(away.done, false)
  const visible = guide.update({ ...request, visibleFocus: new Set([chair.key]) })!
  assert.match(visible.title, /Follow the rings/)
  assert.equal(visible.detail, 'Tags · 1 → 1')
  const obscured = guide.update({ ...sample, visibleFocus: new Set(['lamp']) })!
  assert.doesNotMatch(obscured.title, /Follow|Turn/)
  assert.match(obscured.detail, /List/)
  assert.deepEqual(guide.update({ ...request, tracking: false })!.keys, [])
  assert.match(guide.update({ ...request, tags: [] })!.title, /No matches/)
})

test('an offscreen tag keeps its list and original evidence clock until a fresh sighting', () => {
  const guide = new RescanGuide(sample.scope)
  const request = { ...sample, visibleFocus: new Set<string>() }
  const waiting = guide.update(request)!
  assert.deepEqual(waiting.keys, [chair.key])
  assert.deepEqual(waiting.target, { mode: 'check', kind: 'chair', unplaced: 0, keys: [chair.key] })
  assert.match(waiting.detail, /List/)
  const tilt = guide.update({ ...request, focusDirection: 'Tilt up slowly' })!
  assert.match(tilt.title, /Tilt up slowly/)
  const shown = { ...sample, visibleFocus: new Set([chair.key]) }
  assert.match(guide.update(shown)!.title, /Try another angle/)
  const fresh = guide.update({ ...shown, tags: [{ ...chair, observedIndex: 21, unsure: false }] })!
  assert.equal(fresh.detail, 'Unsure → clearer')
  assert.equal(fresh.done, true)
})

test('tracking preview rehearses without inventing tile progress or asking for a new photo', () => {
  const guide = new RescanGuide(sample.scope)
  const preview = { ...sample, trackingOnly: true, seen: 0, gap: null }
  const first = guide.update(preview)!
  assert.deepEqual(new RescanGuide(sample.scope).update({ ...preview, planes: { floors: 0, walls: 0, ceilings: 0 } }), first)
  assert.match(first.title, /floor/)
  assert.match(first.detail, /Practice 1 of 3.*No camera images/)
  assert.equal(first.nextTip, true)
  assert.equal(first.done, false)
  assert.equal(guide.update({ ...preview, tracking: false })!.nextTip, false)
  guide.update(preview)
  guide.next()
  assert.match(guide.update(preview)!.title, /ceiling/)
  guide.next()
  const last = guide.update({ ...preview, seen: 5 })!
  assert.match(last.title, /wall/)
  assert.equal(last.nextTip, false)
  assert.equal(last.done, false)
  assert.match(guide.update({ ...preview, planes: { floors: 1, ceilings: 0, walls: 1 } })!.detail, /Ceiling not detected/)
  const find = new RescanGuide(sample.scope, 'chair')
  assert.deepEqual(find.update(preview)!.keys, ['chair-1'])
  const resumed = new RescanGuide(sample.scope)
  resumed.update(preview)
  assert.deepEqual(resumed.update(sample)!.keys, ['chair-1'])
})

test('preview resumes the same practice tip if the entire plane map goes away', () => {
  const guide = new RescanGuide(sample.scope)
  const preview = { ...sample, trackingOnly: true, planes: { floors: 0, ceilings: 0, walls: 0 } }
  assert.match(guide.update(preview)!.detail, /Practice 1/)
  guide.next()
  const second = guide.update(preview)!
  assert.match(second.detail, /Practice 2/)
  for (const planes of [undefined, preview.planes]) {
    const partial = { ...preview, planes: { floors: 1, ceilings: 0, walls: 1 } }
    assert.match(guide.update(partial)!.detail, /Ceiling not detected/)
    assert.deepEqual(guide.update({ ...preview, planes }), second)
  }
})

test('an unlocated gap stays open through a heading change or an unrelated count increase', () => {
  const guide = new RescanGuide(sample.scope)
  const empty = { ...sample, tags: [] }
  assert.match(guide.update(empty)!.title, /on the left/)
  assert.equal(guide.update({ ...empty, gap: 'right' })!.done, false)
  assert.equal(guide.update({ ...empty, seen: 5 })!.done, false)
  const general = new RescanGuide(sample.scope)
  assert.equal(general.update({ ...empty, gap: null })!.done, false)
  assert.equal(general.update({ ...empty, gap: null, seen: 5 })!.done, true)
})

test('Next advances past a tag with inconclusive new evidence', () => {
  const guide = new RescanGuide(sample.scope)
  guide.update(sample)
  const tags = [{ ...chair, observedIndex: 26 }, { ...chair, key: 'chair-2' }]
  assert.match(guide.update({ ...sample, tags })!.detail, /still unsure/)
  guide.next()
  assert.deepEqual(guide.update({ ...sample, tags })!.keys, ['chair-2'])
})

test('XR8 guide waits for current-segment map points and clears Skip on a tracking reset', () => {
  const cloud = new PointCloud()
  cloud.add([{ x: 1, y: .2, z: -1 }], 0)
  const walk = { ...sample, walkKey: 'current', webMapPoints: cloud.pointsInEpoch(1) }
  const guide = new RescanGuide(sample.scope, undefined, walk.walkKey)
  assert.match(guide.update(walk)!.title, /sideways/)
  assert.equal(guide.update({ ...walk, seen: 100, captureIndex: 90 })!.done, false)
  assert.equal(guide.update({ ...walk, tracking: false })!.canSkip, false)
  assert.deepEqual(new RescanGuide(walk.scope, 'chair').update(walk)!.keys, [chair.key])
  guide.next(true)
  assert.deepEqual(guide.update(walk)!.keys, [chair.key])
  const reset = { ...walk, scope: 'new-segment' }
  assert.match(guide.update(reset)!.title, /Tracking changed/)
  assert.equal(guide.update(reset)!.done, false)
  cloud.add([{ x: 1, y: .2, z: -1 }], 2)
  const gained = guide.update({ ...reset, webMapPoints: cloud.pointsInEpoch(2) })!
  assert.equal(gained.done, true)
  assert.equal(gained.detail, 'Current view · 0 → 1')
  assert.doesNotMatch(gained.title, /floor|complete/i)
  cloud.clear()
  assert.equal(cloud.pointsInEpoch(2), 0)
})
