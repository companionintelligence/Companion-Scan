import test from 'node:test'
import assert from 'node:assert/strict'
import { focusAnswer, liveFacts, liveQuestion, sceneTurn } from '../../../server/scene_agent/scene.ts'
import { startSceneFixture } from './scene_agent_fixture.ts'

const focus = { token: '8abeda0c'.repeat(4), kind: 'chair', ordinal: 2 }
const live = { tracking: true, observations: [{ kind: 'chair', count: 3, uncertain: 1 }], photos: 5,
  planes: null, truncated: false, spatial: { selected: 'chair' }, focus }
const question = 'Which one did I select?'
test('a selection can bind exactly one observed tag within a tracking period', async () => {
  const parsed = liveQuestion.parse({ question, live })
  assert.match(focusAnswer(parsed.live, question)!.answer, /chair tag 2 of 3/)
  assert.equal(focusAnswer(parsed.live, 'Can I move the selected chair?'), null)
  for (const patch of [{ tracking: false }, { spatial: {} }, { spatial: { lookingAt: 'chair' } },
    { capture: { epoch: 2, state: 'changed', acceptedPhotos: 0, poseAgeMs: 5, lastAcceptedAgeMs: null, target: null } },
    ...[{ token: 'private identifier' }, { ordinal: 0 }, { ordinal: 4 }, { ordinal: 1.5 },
      { kind: 'table' }, { id: 'device-1' }].map(extra => ({ focus: { ...focus, ...extra } }))]) {
    assert.equal(liveQuestion.safeParse({ question, live: { ...live, ...patch } }).success, false)
  }
  const facts = liveFacts(parsed.live, 'inventory')
  assert.match(JSON.stringify(facts.context), /chair tag 2 of 3/)
  assert.ok(!JSON.stringify(facts).includes(focus.token))
  const turn = sceneTurn(facts, async () => true)
  for (const name of ['capture_gaps', 'scene_examples', 'scene_inventory'])
    assert.ok(!JSON.stringify(await turn.call(name, {}, new AbortController().signal)).includes(focus.token))
  assert.ok(!JSON.stringify(liveFacts(parsed.live, 'garden', 'Write a poem').context).includes('chair'))
})

test('production Ask correlates both local evidence and model replies without forwarding the selection token', async t => {
  const { server, bearer, stop, requests } = await startSceneFixture()
  t.after(stop)
  const ask = (q: string) => server.post('/capture/ask', { question: q, live }, { bearer })
  const reply = await ask(question)
  assert.equal(reply.status, 200, reply.text)
  assert.deepEqual(reply.json<{ focus: unknown }>().focus, focus)
  assert.match(reply.text, /chair tag 2 of 3/)
  assert.equal(requests.length, 0)
  const next = await ask('Suggest a theme for a birthday party.')
  assert.equal(next.status, 200, next.text)
  assert.deepEqual(next.json<{ focus: unknown }>().focus, focus)
  assert.ok(requests.length > 0)
  assert.ok(!JSON.stringify(requests).includes(focus.token))
  assert.match(JSON.stringify(requests), /chair tag 2 of 3/)
})
