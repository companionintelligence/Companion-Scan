// Seeded client replay with synthetic tags, poses, observations and response
// envelopes. This tests reference binding, not detector or model accuracy,
// physical tracking, network transport, speech, or actual headset input.
import assert from 'node:assert/strict'
import test from 'node:test'
import { askScene, SceneRequestError, summarizeWalk } from '../../../src/agents/scene-client.ts'
import { walkFocus, type WalkSelection } from '../../../src/ar/walk-focus.ts'
import { prepareRescan } from '../../../src/capture/rescan-conversation.ts'
import type { GuideSample, RescanGuide } from '../../../src/capture/rescan-guide.ts'

test('100 counterbalanced live twin cases separate valid controls from safe abstentions', async t => {
  const seed = 0x51ca2027
  let state = seed
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32
  const pick = (...values: string[]) => values[Math.floor(random() * values.length)]!
  const controls = ['fresh', 'reordered', 'explicit center', 'valid echo']
  const refusals: Record<string, RegExp> = {
    'wrong twin': /waiting for a new sighting/i, switched: /different tag is pinned/i,
    replaced: /tag changed/i, reset: /no active rescan/i, 'missing view': /current tracked view/i,
    'stale echo': /clear the selection/i,
  }
  let positives = 0, abstentions = 0
  let echo: WalkSelection | undefined
  const network = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(echo, 'local guide sent a question to the server')
    return Response.json({ answer: 'Fixture reply', focus: echo, actions: [{ id: 'find:camera' }] })
  })
  for (const scenario of [...controls, ...Object.keys(refusals)]) {
    for (let i = 0; i < 10; i++) {
      // Each scenario chooses each side five times and each list position
      // five times. Vary poses, frame timing, utterances and bucket IDs.
      const id = scenario + ' #' + i
      const frame = 5 + Math.floor(random() * 100)
      const tag = (side: number) => ({
        key: 'bucket-' + Math.floor(random() * 1e6), identity: 'track-' + side,
        kind: 'camera', name: 'Camera', unsure: false, pinned: false, observedIndex: frame,
        point: { x: side * (.65 + random()), y: 1, z: -2 - random() * 2 },
      })
      const left = tag(-1), right = tag(1)
      const selected = i % 2 === 0 ? left : right, twin = selected === left ? right : left
      const tags = i < 5 ? [selected, twin] : [twin, selected]
      const sample: GuideSample = {
        scope: 'walk-1', walkKey: 'walk', tracking: true, tags, captureIndex: frame, seen: 2, gap: null,
        poseAgeMs: 1 + Math.floor(random() * 40), visibleFocus: new Set(tags.map(tag => tag.key)),
      }
      let aim: typeof left | undefined = selected
      const focus = walkFocus(() => sample.scope, () => tags, () => aim ? {
        position: { x: aim.point.x, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
      } : null)
      const first = focus.snapshot().centered!
      assert.equal(first.key, selected.key, id)
      assert.ok(focus.selectCentered(first), id)
      const original = focus.snapshot().focus!
      assert.equal(original.ordinal, i < 5 ? 1 : 2, id)
      aim = twin
      assert.equal(focus.snapshot().centeredKey, twin.key, id)
      assert.deepEqual(focus.snapshot().focus, original, id)
      let guide: RescanGuide | undefined
      const view = () => guide?.update(sample)
      const ask = (question: string) => {
        const point = focus.snapshot()
        return askScene({
          live: summarizeWalk(tags.map(row => ({ label: row.name })), () => false, sample.tracking, sample.captureIndex),
          spatial: point.spatial, focus: point.focus, guiding: !!guide?.subject(), walkLabels: () => tags.map(row => row.kind),
          rescan: intent => prepareRescan(intent, point, () => sample, () => guide, next => { guide = next }),
        }, question, [], new AbortController().signal)
      }
      if (scenario.endsWith('echo')) {
        // After switching twice, the label and ordinal match an old request.
        // Its correlation token must still be rejected.
        focus.select(twin.key)
        focus.select(selected.key)
        const current = focus.snapshot().focus!
        assert.notEqual(current.token, original.token, id)
        echo = scenario === 'valid echo' ? current : original
        const reply = ask('What should I check on this one?')
        if (scenario === 'valid echo') {
          assert.deepEqual((await reply).actions?.map(action => action.id), ['show-selected'], id)
          positives++
        } else {
          await assert.rejects(reply, e => e instanceof SceneRequestError && refusals[scenario]!.test(e.message), id)
          abstentions++
        }
        echo = undefined
        continue
      }
      const center = scenario === 'explicit center'
      const pin = await ask(center ? pick('Rescan center', 'Rescan what I’m pointing at')
        : pick('Rescan this camera', 'Rescan this one', 'Please rescan the selected object.'))
      assert.ok(pin.applyGuide?.(), id)
      const pinned = center ? twin : selected
      assert.deepEqual(view()?.keys, [pinned.key], id)
      if (center) focus.select() // preserve guide, clear conflicting selection
      if (scenario === 'reordered') {
        tags.reverse()
        assert.equal(focus.snapshot().focus?.token, original.token, id)
        assert.equal(focus.snapshot().focus?.ordinal, 3 - original.ordinal, id)
      }
      if (scenario === 'replaced') selected.identity = 'new-track-same-bucket'
      if (scenario === 'reset') {
        focus.trackingLost()
        sample.scope = 'walk-2'
      }
      if (scenario === 'reset' || scenario === 'replaced') assert.equal(focus.snapshot().focus, undefined, id)
      if (scenario === 'missing view') {
        aim = undefined
        sample.poseAgeMs = null
        assert.equal(focus.snapshot().centeredKey, undefined, id)
      }
      if (scenario === 'switched') focus.select(twin.key)
      sample.captureIndex += 1 + Math.floor(random() * 6)
      const newSighting = scenario === 'wrong twin' ? twin : pinned
      newSighting.observedIndex = sample.captureIndex
      const reply = await ask(pick('Did you get it?', 'Is the camera confirmed?', 'Did we capture it?'))
      if (controls.includes(scenario)) {
        assert.match(reply.answer, /tag is confirmed.*dimensions are still unverified/i, id)
        assert.deepEqual(view()?.keys, [pinned.key], id)
        assert.equal(view()?.evidence, 'object', id)
        positives++
      } else {
        assert.match(reply.answer, refusals[scenario]!, id)
        assert.doesNotMatch(reply.answer, /tag is confirmed/i, id)
        assert.equal(reply.applyGuide, undefined, id)
        abstentions++
      }
    }
  }
  assert.equal(network.mock.callCount(), 20)
  assert.equal(positives, 40)
  assert.equal(abstentions, 60)
  t.diagnostic('Seed ' + seed + ' · ' + positives + '/40 positive controls · ' + abstentions + '/60 expected abstentions')
})
