import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareRescan, type Pointing, type RescanIntent } from '../../../src/capture/rescan-conversation.ts'
import { type GuideSample, type RescanGuide } from '../../../src/capture/rescan-guide.ts'
import type { RescanPatch } from '../../../src/capture/rescan-patches.ts'

function kitchen() {
  const row = (key: string) => ({ key, kind: 'cabinet', unsure: false, observedIndex: 8, unplaced: false })
  const left = row('a-private-source'), right = row('another-private-source')
  const sample: GuideSample = { scope: 'one', walkKey: 'kitchen', tags: [left, right], captureIndex: 10, poseAgeMs: 2,
    visibleFocus: new Set([left.key, right.key]), tracking: true, gap: null, seen: 0 }
  let guide: RescanGuide | undefined
  const ask = (intent: RescanIntent, focus: Pointing = {}) =>
    prepareRescan(intent, focus, () => sample, () => guide, g => { guide = g })
  return { ask, sample, left, right, view: () => guide?.update(sample), status: () => ask({action:'status'}).answer }
}

test('choose one cabinet, turn, then reject a pending shot and a clearer sighting of its neighbour', () => {
  const { ask, sample, left, right, view, status } = kitchen()
  const start = {action:'pin', name:'cabinet'} as const
  const ambiguous = ask(start, {centeredKey:left.key})
  assert.match(ambiguous.answer, /2 matching/)
  assert.equal(ambiguous.applyGuide, undefined)
  const focus = {selectedKey:right.key}
  const command = ask(start, focus)
  focus.selectedKey = left.key
  assert(!JSON.stringify(command).includes('private-source'))
  assert.equal(command.applyGuide?.(), true)
  assert.equal(command.applyGuide?.(), false)
  sample.tags.reverse()
  left.observedIndex = 11
  right.observedIndex = 10
  assert.deepEqual(view()?.keys, [right.key])
  assert.match(status(), /waiting for a new sighting/i)
  right.observedIndex = 12
  right.unplaced = true
  assert.match(status(), /Depth still unknown/)
  right.unplaced = false
  right.unsure = true
  assert.match(status(), /Still unsure/)
  right.unsure = false
  assert.match(status(), /tag is confirmed.*unverified/)
  assert.match(ask({action:'status',name:'wall'}).answer, /isn’t the current/)
  assert.equal(ask({action:'stop'}).applyGuide?.(), true)
  assert.match(status(), /no active/)
})

test('stale aim, interruption, camera outage and tracking change never substitute a cabinet', () => {
  const { ask, sample, left, view, status } = kitchen()
  const start = () => ask({action:'pin',point:'center'}, {centeredKey:left.key})
  sample.poseAgeMs = 201
  assert(!start().applyGuide)
  sample.poseAgeMs = 8
  const late = start()
  sample.scope = 'new frame'
  assert.equal(late.applyGuide?.(), false)
  assert(start().applyGuide?.())
  const replaced = start()
  assert(ask({action:'stop'}).applyGuide?.())
  assert(!replaced.applyGuide?.())
  assert(start().applyGuide?.())
  sample.trackingOnly = true
  assert.match(status(), /unavailable/)
  sample.trackingOnly = false
  left.kind = 'cup'
  assert.match(status(), /Tag changed/)
  sample.scope = 'third frame'
  assert.equal(view(), null)
})

test('did you get this wall checks the original point, reports photo versus depth and never follows a later ray', () => {
  const { ask, sample, status, view } = kitchen()
  let aim = 'west'
  let mapped = true
  let quality: 'image'|'depth' = 'image'
  sample.requested = 12
  sample.patches = {
    choose: () => { throw new Error('No fallback') },
    aim: (label,since) => ({ key:aim, label, point:{x:1,y:0,z:-1}, planeId:aim, epoch:0, run:'k', since, need:'frame' }),
    check(patch:RescanPatch) {
      assert.equal(patch.since, 12)
      assert.equal(patch.planeId, 'west')
      if (!mapped) return { changed:true, title:'Map changed',detail:'Select again' }
      return { done:quality === 'depth', evidence:quality, photo:13, title:'Wall', detail:'show marked wall' }
    },
  }
  const start = ask({action:'pin', name:'wall'})
  aim = 'east'
  assert(start.applyGuide?.())
  assert.match(status(), /Photo only.*Photo 13/)
  assert(!ask({action:'next'}).applyGuide)
  quality = 'depth'
  assert.match(status(), /Depth matches.*Photo 13/)
  mapped = false
  assert.equal(view()?.done, false)
  assert.match(status(), /Map changed/)
})

test('a recycled position key cannot impersonate the object or revive a retired guide', () => {
  const { ask, sample, left, status } = kitchen()
  const pin = () => ask({action:'pin',point:'selection'}, {selectedKey:left.key})
  sample.tags[0]!.identity = 'first'
  const pending = pin()
  sample.tags[0]!.identity = 'second'
  assert(!pending.applyGuide?.())
  assert(pin().applyGuide?.())
  sample.tags[0] = {...left, identity:'third',observedIndex:30}
  assert.match(status(), /Tag changed/)
  sample.tags[0]!.identity = 'second'
  assert.match(status(), /Tag changed/)
})

test('this wall requires a live match to the actual point, even after the reticle closes', () => {
  const { ask, sample, status, view } = kitchen()
  let x = 1, mapped = true
  sample.requested = 20
  sample.patches = {
    choose: () => undefined,
    aim: (label, since) => ({ key: 'wall-' + x, planeId: 'west', label, epoch: 1, run: 'walk',
      point:{x, y:1, z:-4}, since, need:'frame' }),
    check(patch) {
      assert.equal(patch.point.x, 1)
      return !mapped ? { title:'Room map changed', detail:'Select again', changed:true }
        : patch.since < 21 ? { title:'Photo saved', detail:'wall', evidence:'depth', done:true }
        : { title:'Hold still', detail:'need photo' }
    },
  }
  assert(ask({action:'pin',name:'wall'}).applyGuide?.())
  sample.requested = 21
  assert(view()?.done)
  assert(!view()?.patch)
  const pointed = () => ask({action:'status',name:'wall',pointed:true}).answer
  x = 1.04
  assert.match(pointed(), /Depth matches/)
  x = 1.5
  assert.match(pointed(), /isn’t the marked spot/)
  assert.match(status(), /Depth matches/)
  const pending = ask({action:'retry'})
  sample.requested = 22
  assert(pending.applyGuide?.())
  assert.equal(view()?.patch?.since, 22)
  assert.equal(view()?.patch?.key, 'wall-1')
  assert.match(status(), /need photo/i)
  assert(!ask({action:'skip', name:'wall',pointed:true}).applyGuide)
  const stale = ask({action:'retry'})
  mapped = false
  assert.equal(stale.applyGuide?.(), false)
  assert.match(status(), /map changed/)
})

test('a second pending skip cannot advance the next target', () => {
  const { ask, sample, left } = kitchen()
  sample.planes = {floors:0, ceilings:0, walls:0}
  assert(ask({action:'pin',point:'center'}, {centeredKey:left.key}).applyGuide?.())
  const stale = ask({action:'skip'})
  assert(ask({action:'skip'}).applyGuide?.())
  assert(!stale.applyGuide?.())
})

test('pointing at a different tag overrides a former guide ring, an explicit selection still works', () => {
  const { ask, left, right, view } = kitchen()
  const aim = { centeredKey:left.key, selectedKey:right.key }
  assert(ask({action:'pin',point:'either'}, aim).applyGuide?.())
  assert.deepEqual(view()?.keys,[left.key])
  assert(ask({action:'pin',point:'selection'}, aim).applyGuide?.())
  assert.deepEqual(view()?.keys,[right.key])
})

test('pointed checks and skips require a target even after confirming the pinned cabinet', () => {
  const {ask, sample, left, status} = kitchen()
  assert(ask({action:'pin', name:'cabinet'}, {selectedKey:left.key}).applyGuide?.())
  left.observedIndex = 12
  assert.match(status(), /tag is confirmed/)
  sample.visibleFocus = new Set()
  assert.match(ask({action:'status', pointed:true}).answer, /isn’t the pinned tag/)
  assert(!ask({action:'skip', pointed:true, name:'cabinet'}).applyGuide)
  assert.match(status(), /tag is confirmed/)
})
