// Offline development scenarios, with synthetic tags, poses and photo receipts.
// From the repository root, run node --test tests/unit/node/rescan_command_scenarios.test.ts
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { askScene, summarizeWalk } from '../../../src/agents/scene-client.ts'
import { planeOutline } from '../../../src/ar/scene-geometry.ts'
import { coverageDepth } from '../../../src/capture/coverage-depth.ts'
import { prepareRescan, type Pointing } from '../../../src/capture/rescan-conversation.ts'
import type { GuideSample, GuideTag, RescanGuide } from '../../../src/capture/rescan-guide.ts'
import { RoomPhotoViews } from '../../../src/capture/room-photo-views.ts'
import type { ScenePlane } from '../../../src/world/types.ts'

// Exercise the actual parser, prepared command and guide together. A test that
// accidentally dispatches to the Hub fails even if the client catches the error.
function walk(t: TestContext) {
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected request'))
  t.after(() => assert.equal(network.mock.callCount(), 0))
  const tag = (kind: string, id: string): GuideTag => ({
    kind, key: 'fixture-key-' + id, identity: 'fixture-track-' + id, observedIndex: 7, unsure: false,
  })
  const left = tag('cabinet', 'left'), right = tag('cabinet', 'right'), chair = tag('chair', 'chair')
  const tags = [left, right, chair]
  const sample: GuideSample = {
    scope: 'fixture-scope-1', walkKey: 'fixture-walk-1', tracking: true, poseAgeMs: 8,
    tags, captureIndex: 10, seen: 3, gap: null, visibleFocus: new Set(tags.map(row => row.key)),
  }
  let guide: RescanGuide | undefined
  async function ask(question: string, pointing: Pointing = {}, signal = new AbortController().signal) {
    const live = summarizeWalk(tags.map(row => ({ ...row, label: row.kind })), row => row.unsure,
      sample.tracking, sample.captureIndex)
    const reply = await askScene({
      live, guiding: !!guide?.subject(), walkLabels: () => tags.map(row => row.kind),
      rescan: intent => prepareRescan(intent, pointing, () => sample, () => guide, next => { guide = next }),
    }, question, [], signal)
    assert.equal(reply.local, true, question)
    assert.equal(reply.cameraAction, undefined, question)
    assert.doesNotMatch(JSON.stringify(reply), /fixture-/, question)
    return reply
  }
  async function read(question: string, answer: RegExp, pointing?: Pointing) {
    const before = guide
    const reply = await ask(question, pointing)
    assert.equal(reply.applyGuide, undefined, question)
    assert.equal(guide, before, question)
    assert.match(reply.answer, answer, question + ' → ' + reply.answer)
    return reply
  }
  async function apply(question: string, pointing?: Pointing) {
    const reply = await ask(question, pointing)
    assert.equal(reply.applyGuide?.(), true, question)
    assert.equal(reply.applyGuide?.(), false, 'Command replayed: ' + question)
    return reply.answer
  }
  return { ask, read, apply, left, right, chair, sample, view: () => guide?.update(sample) }
}

for (const question of ['Could you please rescan the cabinet?', 'Re-scan my cabinets', 'Take another look at the cabinet']) {
  test('two matches require an explicit choice even with a centered tag · ' + question, async t => {
    const { read, left, view } = walk(t)
    const choice = await read(question, /2 matching tags/i, { centeredKey: left.key })
    assert.ok(choice.actions?.some(action => action.id === 'find:cabinet'))
    assert.equal(view(), undefined)
  })
}

for (const question of ['Rescan the crate', 'Check again my fixture-missing-name',
  'Please, rescan my fixture-name', 'Can you, please rescan my fixture-name?', 'Please could you rescan my fixture-name?',
  'Rescan: my fixture-name', 'Rescan, please, my fixture-name',
  'Rescan the other cabinet', 'Rescan the chair and cabinet', 'Rescan the chair with the red cushion']) {
  test('missing or unresolved subject preserves the pin · ' + question, async t => {
    const { apply, read, left, right, view } = walk(t)
    await apply('Rescan selected', { selectedKey: left.key })
    await read(question, /can’t match|select one/i, { selectedKey: right.key })
    assert.deepEqual(view()?.keys, [left.key])
  })
}

test('explicit aim and selection can differ, and an absent pointer cannot pick the only chair', async t => {
  const { apply, read, left, right, view } = walk(t)
  const pointing = { selectedKey: right.key, centeredKey: left.key }
  await apply('Re-scan what I’m pointing at!', pointing)
  assert.deepEqual(view()?.keys, [left.key])
  await apply('Please rescan the selected object.', pointing)
  await read('Rescan this chair', /center one tag/i)
  await read('Did you get the chair?', /isn’t the current target/i)
  assert.deepEqual(view()?.keys, [right.key])
})

test('manual label and unobserved surface cannot confirm a target', async t => {
  const { read, chair, view } = walk(t)
  chair.manual = true
  await read('Rescan the chair', /named by hand/i)
  await read('Rescan this wall', /mapped wall/i)
  await read('Did you get it?', /no active rescan/i)
  assert.equal(view(), undefined)
})

test('another cabinet, pre-pin frame, unknown depth and weak sighting cannot finish the selected cabinet', async t => {
  const { apply, read, left, right, sample } = walk(t)
  await apply('Guide me to rescan this one', { centeredKey: right.key })
  sample.tags.reverse()
  left.observedIndex = ++sample.captureIndex
  right.observedIndex = 10
  await read('Did we get this one yet?', /isn’t the pinned tag/)
  await read('Did we get this one yet?', /waiting for a new sighting/i, { centeredKey:right.key })
  await read('Next spot', /skip this spot/i)
  right.observedIndex = ++sample.captureIndex
  right.unplaced = true
  await read('How about now?', /depth still unknown/i)
  right.observedIndex = ++sample.captureIndex
  right.unplaced = false
  right.unsure = true
  await read('Is it verified?', /still unsure/i)
  right.observedIndex = ++sample.captureIndex
  right.unsure = false
  await read('Did you capture my cabinet?', /tag is confirmed.*dimensions.*unverified/i)
})

test('retry keeps the original cabinet and requires a fresh sighting, even after a turn', async t => {
  const { apply, read, left, right, sample, view } = walk(t)
  await apply('Rescan selected', { selectedKey:left.key })
  left.observedIndex = ++sample.captureIndex
  await read('Did you get it?', /tag is confirmed/i)
  await read('Why?', /dimensions are still unverified/i)
  const other = { centeredKey:right.key }
  await apply('Could you rescan it?', other)
  assert.deepEqual(view()?.keys,[left.key])
  right.observedIndex = ++sample.captureIndex
  await read('Where should I point?', /waiting for a new sighting/i, other)
  await read('Why isn’t it confirmed?', /same tag/i, other)
  left.observedIndex = ++sample.captureIndex
  await read('Did that work?', /tag is confirmed/i)
  await apply('Try the same spot again', other)
  assert.equal(view()?.done, false)
  await apply('Stop guiding')
  await read('Rescan it', /no active rescan/i, other)
})

test('a pending retry cannot follow a recycled key, a new walk or a replaced guide', async t => {
  const { ask, apply, read, left, view } = walk(t)
  await apply('Rescan selected', { selectedKey:left.key })
  const retry = await ask('Try that again')
  assert.ok(retry.applyGuide)
  left.identity = 'fixture-new-track'
  assert.equal(retry.applyGuide(),false)
  await read('Rescan it', /tag changed/i)
  await apply('Rescan selected', { selectedKey:left.key })
  const previous = await ask('Rescan the same one')
  assert.ok(previous.applyGuide)
  await apply('Rescan the chair')
  assert.equal(previous.applyGuide(),false)
  assert.match(view()!.title,/chair/i)
})

test('pointing at another cabinet cannot confirm it or skip a different target', async t => {
  const { apply, read, left, right, sample, view } = walk(t)
  await apply('Rescan selected', { selectedKey: left.key })
  await read('Skip this wall', /isn’t the current target/i)
  await read('Skip this cabinet', /isn’t the pinned tag/i, { centeredKey: right.key })
  left.observedIndex = ++sample.captureIndex
  const pointing = { selectedKey: left.key, centeredKey: right.key }
  await read('Did you get this cabinet?', /isn’t the pinned tag/i, pointing)
  await read('Did you get this one?', /isn’t the pinned tag/i, pointing)
  await read('Did you get it?', /tag is confirmed/i, pointing)
  assert.deepEqual(view()?.keys, [left.key])
})

for (const question of ['How wide is this one?', 'How wide is the cabinet?', 'What is the width of that chair?',
  'How wide is cabinet 2?', 'Will cabinet 2 fit through this door?',
  'Will it fit through the doorway?', 'Can the chair fit into the car?']) {
  test('confirmed tag supplies no size or clearance · ' + question, async t => {
    const { apply, read, chair, left, sample, view } = walk(t)
    const item = question.includes('cabinet') ? left : chair
    await apply('Rescan selected', { selectedKey: item.key })
    item.observedIndex = ++sample.captureIndex
    await read('Did you get it?', /tag is confirmed.*unverified/i)
    const reply = await read(question, question.includes('fit') ? /can’t confirm a fit/i : /can’t verify the width/i)
    assert.doesNotMatch(reply.answer, /\d|will fit|won’t fit/i)
    assert.deepEqual(view()?.keys, [item.key])
  })
}

for (const question of ['Stop guiding', 'Cancel the rescan, please.', 'Stop guide', 'Stop rescan']) {
  test('stop with lost tracking also retires an outstanding replacement · ' + question, async t => {
    const { ask, apply, read, left, sample, view } = walk(t)
    await apply('Rescan the chair')
    const pending = await ask('Rescan selected', { selectedKey: left.key })
    assert.ok(pending.applyGuide)
    sample.tracking = false
    assert.match(await apply(question), /scan is still running/i)
    sample.tracking = true
    assert.equal(pending.applyGuide(), false)
    await read('Rescan status', /no active rescan/i)
    assert.equal(view(), undefined)
  })
}

test('stale pose, lost camera and tracking reset withhold even a later matching tag', async t => {
  const { apply, read, sample, chair } = walk(t)
  await apply('Rescan my chair')
  chair.observedIndex = ++sample.captureIndex
  sample.poseAgeMs = 201
  await read('Did that work?', /current tracked view/i)
  sample.poseAgeMs = 10
  sample.cameraTimedOut = true
  await read('Did you get the chair?', /photos are unavailable/i)
  sample.cameraTimedOut = false
  sample.scope = 'fixture-scope-2'
  await read('Is the chair confirmed?', /no active rescan/i)
})

test('an aborted turn cannot stop the guide, and a pending pin cannot cross into the next walk', async t => {
  const { apply, ask, left, sample, view } = walk(t)
  await apply('Rescan this one', { centeredKey: left.key })
  const cancel = new AbortController()
  cancel.abort()
  await assert.rejects(ask('Stop guiding', {}, cancel.signal), { name: 'AbortError' })
  assert.deepEqual(view()?.keys, [left.key])
  const pending = await ask('Rescan the chair')
  sample.walkKey = 'fixture-walk-2'
  sample.scope = 'fixture-scope-2'
  assert.equal(pending.applyGuide?.(), false)
  assert.equal(view(), null)
})

test('skip does not verify the target and cannot be replayed on a second spot', async t => {
  const { apply, ask, read, sample } = walk(t)
  sample.planes = { walls: 1, floors: 0, ceilings: 0 }
  await apply('Rescan the chair')
  const pending = await ask('Skip this spot')
  assert.match(await apply('Skip that one'), /without confirming/i)
  assert.equal(pending.applyGuide?.(), false)
  await read('Did you get the chair?', /isn’t the current target/i)
  await read('Rescan status', /floor not detected/i)
})

test('wall progress distinguishes an in-flight photo, a fresh photo and registered depth for that exact spot', async t => {
  const { apply, read, sample, view } = walk(t)
  const pose = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const wallPose = { position: { x: 0, y: 0, z: -4 }, rotation: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } }
  const polygon: Array<[number, number]> = [[-1,-1], [1,-1], [1,1], [-1,1]]
  const plane: ScenePlane = { id: 'fixture-wall', epoch: 1, pose: wallPose, semanticLabel: 'wall',
    orientation: 'vertical', areaM2: 4, polygon, rawSemanticLabel: 'wall', source: 'webxr',
    outline: planeOutline(wallPose, polygon) }
  const photos = new RoomPhotoViews()
  const refresh = (requested: number) => {
    sample.requested = requested
    sample.patches = photos.patches([plane], 1, 'fixture-run', requested, pose)
  }
  const intrinsics = { width: 640, height: 480, fx: 480, fy: 480, cx: 320, cy: 240, fovYDeg: 53 }
  const receipt = (requested: number, focusKey?: string) => {
    const grid = focusKey ? coverageDepth({
      width: 128, height: 96, meters: new Float32Array(128 * 96).fill(4), registration: 'color-frame', intrinsics,
    }, intrinsics, { u: 320, v: 240, depthM: 4, key: focusKey }) : undefined
    if (focusKey) assert.equal(grid?.focus?.key, focusKey)
    photos.accept({ pose, requested, index: requested - 1, scaleMode: 'webxr-metric', epoch: 1, arRunId: 'fixture-run',
      intrinsics, coverageDepth: grid }, 1, 'fixture-run')
    refresh(requested)
  }
  // One earlier photo provides calibration. Frame 10 is already in flight when we ask.
  receipt(9)
  refresh(10)
  await apply('Rescan this wall')
  receipt(10)
  const late = await read('Did you get the wall?', /need photo/i)
  assert.doesNotMatch(late.answer, /photo only|depth matches|photo 10/i)
  receipt(11)
  await read('Did we capture that wall?', /photo only.*photo 11/i)
  assert.equal(view()?.done, false)
  const patch = view()?.patch
  assert.ok(patch)
  receipt(12, 'fixture-unrelated-focus')
  await read('Did you get this wall?', /photo only.*photo 11/i)
  receipt(13, patch.key)
  await read('Did you verify the wall?', /depth matches.*photo 13/i)
  assert.equal(view()?.done, true)
  await read('How wide is this wall?', /can’t verify the width/i)
})
