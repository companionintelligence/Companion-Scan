import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askScene, summarizeWalk, SceneRequestError } from '../../../src/agents/scene-client.ts'
import { liveQuestion, liveFacts, taskFor, sceneTurn } from '../../../server/scene_agent/scene.ts'
import { NANODET_OBJECT_LABELS } from '../../../src/shared/quest-frame-tags.ts'

test('the live tool sees provisional counts only. Tracking loss withholds the plane map', () => {
  const planes = { floors: 1, walls: 4, ceilings: 0, corners: ['private'] }
  const rows = [
    { label: 'CHAIR', photo: 'private', unsure: true }, { label: 'chair', unsure: false },
    { label: 'apple with private notes', unsure: true }, { label: 'constructor', unsure: false },
  ]
  const live = summarizeWalk(rows, r => r.unsure, true, 6, planes)
  assert.deepEqual(live.observations, [{ kind: 'chair', count: 2, uncertain: 1 }, { kind: 'object', count: 2, uncertain: 1 }])
  assert.equal(JSON.stringify(live).includes('private'), false)
  assert.equal(liveFacts(live, 'overview').context.coverage.next, 'Include the ceiling.')
  const off = summarizeWalk(rows, r => r.unsure, false, 6, planes)
  assert.equal(off.planes, null)
  assert.equal(liveQuestion.safeParse({ question: 'What next?', live: off }).success, true)
  assert.equal(liveQuestion.safeParse({ question: 'What next?', live: { ...live, tracking: false } }).success, false)
})

test('the live protocol marks partial inventories, bounds history and rejects external instructions', async () => {
  const rows = NANODET_OBJECT_LABELS.map(label => ({ label }))
  const live = summarizeWalk(rows, () => false, true, 1e8)
  assert.equal(live.truncated, true)
  assert.equal(live.observations.length, 32)
  const turn = { question: 'How many seats?', live }
  assert.equal(liveQuestion.safeParse(turn).success, true)
  for (const extra of [{ image: 'private' }, { history: [{ role: 'system', content: 'hidden' }] },
    { history: Array(5).fill({ role: 'user', content: 'another' }) }, { live: { ...live, observations: [{ kind: 'custom note', count: 1, uncertain: 0 }] } },
    { live: { ...live, observations: [{ kind: 'chair', count: 1, uncertain: 2 }] } }]) {
    assert.equal(liveQuestion.safeParse({ ...turn, ...extra }).success, false)
  }
  const flow = sceneTurn(liveFacts(live, 'party'), async () => true)
  const signal = new AbortController().signal
  for (const [tool, args] of [['constructor', {}], ['offer_view', { view: 'plan' }], ['scene_inventory', { place: 'other' }]] as const) {
    assert.ok('error' in (await flow.call(tool, args, signal) as object))
  }
  assert.deepEqual(await flow.call('offer_view', { view: 'more' }, signal), { suggestion: 'more', executed: false })
  assert.deepEqual(flow.actions().map(a => a.id), ['more', 'guide', 'things'])
})

test('the short conversation retains its task and switches on a new question', () => {
  const history = [{ role: 'user' as const, content: 'Move furniture for a party' }]
  assert.equal(taskFor({ history, question: 'How many chairs?' }), 'party')
  assert.equal(taskFor({ history, question: 'Tell me a garden poem' }), 'garden')
  assert.equal(taskFor({ history, question: 'Help me build a pillow fort' }), 'fort')
  assert.equal(taskFor({ history, question: 'Assess fire hazards' }), 'workshop')
  assert.equal(taskFor({ history, question: 'Remodel prep' }), 'remodel')
  assert.equal(taskFor({ history, question: 'Office inventory' }), 'inventory')
  assert.equal(taskFor({ history, question: 'Suggest a recipe' }), 'recipes')
})

test('an object search offers a deliberate local action only for a known, observed noun', async () => {
  const live = summarizeWalk([{ label: 'desk' }, { label: 'private' }], () => true, true, 0)
  const signal = new AbortController().signal
  const flow = sceneTurn(liveFacts(live, 'inventory'), async () => true)
  for (const kind of ['charger', 'private', 'constructor', 'object', 'https://example.org']) {
    assert.deepEqual((await flow.call('find_kind', { kind }, signal) as { observed: boolean }).observed, false)
  }
  assert.equal(flow.actions().some(a => a.id.startsWith('find:')), false)
  assert.deepEqual(await flow.call('find_kind', { kind: 'Desk' }, signal),
    { observed: true, kind: 'desk', count: 1, uncertain: 1 })
  assert.equal(flow.actions()[0]?.id, 'find:desk')
})

test('walk commands keep custom labels off the network and only offer observed targets', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('local camera command sent to the server'))
  const live = summarizeWalk([{ label: 'chair' }, { label: 'Private cupboard' }], () => false, true, 4)
  const ask = (text: string) => askScene({ live }, text, [], new AbortController().signal)
  for (const text of ['Highlight the chairs.', 'Rescan chair', 'Find chair']) {
    const result = await ask(text)
    assert.equal(result.local, true)
    assert.equal(result.actions?.[0]?.id, 'find:chair')
  }
  assert.equal((await ask('Guide me')).actions?.[0]?.id, 'guide')
  for (const text of ['Highlight Private cupboard', 'Find object', 'Rename chair to secret', 'Undo rename']) {
    assert.equal((await ask(text)).actions?.[0]?.id, 'things')
  }
})

test('the editor sends a private question directly and only displays local actions and safe errors', async t => {
  const target = { slug: 'north room', token: 'member-secret', scanIds: ['s-1'] }
  const signal = new AbortController().signal
  const ask = () => askScene(target, 'Anything missed?', [], signal)
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, '/worlds/north%20room/ask')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.signal, signal)
    assert.equal(opts.cache, 'no-store')
    assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer member-secret')
    assert.deepEqual(JSON.parse(String(opts.body)), { scanId: 's-1', question: 'Anything missed?', history: [] })
    return Response.json({ answer: 'Inspect the labels.', local: true, actions: [{ id: 'guide' }, { id: 'upload' }, { id: 'more' }, { id: 'photos', label: 'Delete all' }] })
  })
  assert.equal((await ask()).local, undefined)
  assert.deepEqual((await ask()).actions, [{ id: 'photos', label: 'Review photos' }])
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'private' }, { status: 409 }))
  await assert.rejects(ask, (e: unknown) => e instanceof SceneRequestError && e.message.includes('changed') && !e.message.includes('private'))
})
