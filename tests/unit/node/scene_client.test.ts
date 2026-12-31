import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askScene, summarizeMaskFrame, summarizeWalk, SceneRequestError, REVIEW_QUESTION, PLAN_QUESTION, walkReview, observationSummary } from '../../../src/agents/scene-client.ts'
import { briefKind, GUIDE_QUESTION, requestedKind } from '../../../src/shared/scene-tasks.ts'
import { wantsPreviousLive } from '../../../src/shared/previous-live.ts'
import { liveQuestion, liveFacts, taskFor, sceneTurn } from '../../../server/scene_agent/scene.ts'
import { NANODET_OBJECT_LABELS } from '../../../src/shared/quest-frame-tags.ts'

test('a repeat scan question keeps an obstructed guide pinned, including when offline', async t => {
  const live = summarizeWalk([], () => false, true, 2)
  const capture = { epoch: 3, poseAgeMs: 41, acceptedPhotos: 2, lastAcceptedAgeMs: 550,
    target: 'wall', state: 'pending', repeatedBlock:true } as const
  const net = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request') })
  for (const question of ['What should I scan next?', 'What should I scan next? What detail is missing from my walk?']) {
    const ask = (poseAgeMs: number) => askScene({ live, capture: { ...capture, poseAgeMs } },
      question, [], new AbortController().signal)
    const response = await ask(25)
    assert.match(response.answer, /still blocked.*skip/)
    assert.equal(response.cameraAction, undefined)
    assert.match((await ask(201)).answer, /tracking to recover/)
  }
  assert.equal(net.mock.callCount(), 0)
})

test('Ask keeps only bounded capture diagnostics and retries a pre-diagnostic server once', async t => {
  const live = summarizeWalk([], () => false, true, 2)
  const capture = { epoch: 3, poseAgeMs: 41, acceptedPhotos: 2, lastAcceptedAgeMs: 550,
    target: 'wall', state: 'angles' } as const
  const target = { live, capture: { ...capture, pose: [1, 2, 3], run: 'private-run' } }
  const question = 'Did I get the wall beside the second door?'
  const signal = new AbortController().signal
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_: string, opts: RequestInit) => {
    const body = liveQuestion.parse(JSON.parse(String(opts.body)))
    assert.doesNotMatch(String(opts.body), /private-run|"pose"/)
    assert.deepEqual(body.live.capture, calls++ === 0 ? capture : undefined)
    return Response.json({ code: 'invalid' }, { status: 400 })
  })
  await assert.rejects(askScene(target, question, [], signal), SceneRequestError)
  assert.equal(calls, 2)
  const withTelemetry = { ...live, capture }
  assert.deepEqual(observationSummary(withTelemetry), { observations: [], truncated: false })
})

test('the café and lounge labels are whole categories, never arbitrary notes or identifying text', () => {
  for (const label of ['coat rack', 'coffee table']) {
    assert.equal(briefKind('  ' + label.toUpperCase() + ' '), label)
    assert.equal(requestedKind(label + 's'), label)
    assert.equal(briefKind(label + ' belonging to Ana'), 'object')
    assert.equal(briefKind('private ' + label), 'object')
  }
})

test('a held mask cannot inflate a count or create an Ask target, even with a stronger score', async () => {
  const instances = [
    { label: 'coat rack', detectorScore: .582, review: ['needs-another-view'] },
    { label: 'coat rack', detectorScore: .5282, review: [] },
    { label: 'lamp', review: [] },
    { label: 'coffee table', review: ['needs-another-view'] },
    { label: 'private note', review: 'not a list' },
    { label: 'shirt' },
  ]
  const live = summarizeMaskFrame(instances)
  assert.deepEqual(live.observations, [
    { kind: 'coat rack', count: 1, uncertain: 1 },
    { kind: 'lamp', count: 1, uncertain: 1 },
  ])
  assert.equal(live.tracking, false)
  assert.equal(live.planes, null)
  assert.equal(live.photos, 1)
  assert(liveQuestion.safeParse({ question: 'Count the coat racks.', live }).success)
  assert(!liveQuestion.safeParse({ question: 'Count.', live: { ...live,
    observations: [{ kind: 'private coat rack', count: 1, uncertain: 1 }] } }).success)
  assert.deepEqual(summarizeMaskFrame([instances[0]!]).observations, [])
  assert.deepEqual(summarizeMaskFrame([null, 0, {}, { label: 1, review: [] }, { label: ' ', review: [] },
    { label: 'lamp', review: null }, { label: 'coffee table', review: { length: 0 } }]).observations, [])
  assert.deepEqual(summarizeMaskFrame([{ label: 'Ana’s coat rack', review: [] }]).observations,
    [{ kind: 'object', count: 1, uncertain: 1 }])
  assert.deepEqual(instances[0]!.review, ['needs-another-view'])
  const reply = await askScene({ live }, 'Find coffee table', [], new AbortController().signal)
  assert(!reply.actions?.some(a => a.id.startsWith('find:')))
})

test('only explicit live comparisons authorize a second view', () => {
  for (const q of ['What changed since the previous view?', 'What changed in these counts?',
    'How do these counts compare to the previous view?', 'Compare this view with the last view.',
    'Please compare these sightings to my last pass.', 'Which tags changed since then?'])
    assert.equal(wantsPreviousLive(q), true, q)
  for (const q of ['Compare the two chairs.', 'Tell me more.', 'What moved since my last question?',
    'What changed since the previous visit?', 'What changed in the other room?', 'What changed between these two scans?',
    'What changed since the previous view? Include my private labels.', 'How many now?', 'Do not compare to the last view.'])
    assert.equal(wantsPreviousLive(q), false, q)
})

test('the previous view is bounded and sent only after a reply on a tracked live comparison', async t => {
  const history = [{ role: 'user', content: 'Count tags.' }, { role: 'assistant', content: 'One cup.' }] as const
  const live = summarizeWalk([{ label: 'chair' }], () => false, true, 2)
  const previous = {
    observations: [{ kind: 'cup', count: 2, uncertain: 1, id: 'private-key', xyz: [1, 2, 3] },
      { kind: 'private note', count: 1, uncertain: 0 }],
    truncated: false, photos: 27, spatial: { held: 'cup' },
  }
  const expected = { observations: [{ kind: 'cup', count: 2, uncertain: 1 },
    { kind: 'object', count: 1, uncertain: 0 }], truncated: false }
  assert.deepEqual(observationSummary(previous), expected)
  const large = observationSummary({ ...previous, observations: Array(40).fill(previous.observations[0]) })
  assert.equal(large.observations.length, 32)
  assert.equal(large.truncated, true)
  let body: Record<string, unknown> = {}
  t.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => {
    body = JSON.parse(String(options.body))
    assert.doesNotMatch(String(options.body), /private|xyz|held|27/)
    return Response.json({ answer: 'One chair.' })
  })
  const compare = 'What changed since the previous view?'
  const signal = new AbortController().signal
  await askScene({ live }, compare, history, signal, previous)
  assert.deepEqual(body, { question: compare, history, live, previousLive: expected })
  for (const past of [[], history.slice(1), history.slice(0, 1)]) {
    await askScene({ live }, compare, past, signal, previous)
    assert(!('previousLive' in body))
  }
  await askScene({ live }, 'Count tags.', history, signal, previous)
  assert(!('previousLive' in body))
  await askScene({ live: { ...live, tracking: false } }, compare, history, signal, previous)
  assert(!('previousLive' in body))
  await askScene({ slug: 'home', token: '', scanIds: null }, compare, history, signal, previous)
  assert(!('previousLive' in body))
})

test('a tentative sighting remains available for review but cannot leak through a poetry tool', () => {
  const live = { ...summarizeWalk([{label:'fern'},{label:'flower'}], r => r.label === 'flower', true, 2),
    spatial:{ lookingAt:'flower' } }
  const poem = liveFacts(live, 'garden','Write me a four-line poem about this garden')
  assert.match(poem.evidence.join(' '), /flower × 1 · check/)
  assert.match(JSON.stringify(poem.context), /fern/)
  assert.doesNotMatch(JSON.stringify([poem.context,poem.reads,poem.index]), /flower/)
  assert.match(JSON.stringify(liveFacts(live,'garden','What needs a close-up?').context), /flower/)
})

test('focus is scoped to the tracked turn, limited to observed kinds and never implies a grip', async t => {
  const live = summarizeWalk([{label:'cup'}, {label:'my private tag'}], () => false, true, 1)
  const signal = new AbortController().signal
  const target = { live, spatial:{ lookingAt:'cup', selected:'my private tag', held:'chair' } }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_: string, opts: RequestInit) => {
    calls++
    const body = liveQuestion.parse(JSON.parse(String(opts.body)))
    assert.deepEqual(body.live.spatial, { lookingAt:'cup' })
    assert.doesNotMatch(String(opts.body), /private|chair/)
    assert.deepEqual(liveFacts(body.live,'overview').context.spatial, { lookingAt:'cup' })
    return Response.json({ answer:'Check the rim.' })
  })
  const ask = (text:string) => askScene(target, text, [], signal)
  assert.match((await ask('What am I looking at?')).answer, /cup/)
  assert.match((await ask('What am I holding?')).answer, /no confirmed/)
  assert.match((await ask('What have I selected?')).answer, /no matching/)
  assert.equal(calls, 0)
  await ask('How can I check it?')
  assert.equal(calls, 1)
  for (const spatial of [{ held:'chair' }, { selected:'object' }, { lookingAt:'private' }, { grip:[1,2,3] }])
    assert(!liveQuestion.safeParse({question:'Describe',live:{...live,spatial}}).success)
  live.tracking = false
  assert.match((await ask('What am I looking at?')).answer, /Tracking paused/)
  assert(!liveQuestion.safeParse({question:'Describe',live:{...live,spatial:{lookingAt:'cup'}}}).success)
})

test('a pre-save question uses current Finish facts locally, without saving or leaking them to a later turn', async t => {
  const review = walkReview([{ label: 'my locker', placement: 'fallback' }], () => false, true, 0)
  let checks = 0
  const target = { ...review, beforeSave: () => {
    checks++
    return { verdict: 'Keep scanning to include the ceiling.', pending: 2, resets: 1, preview: false, pathOnly: false }
  } }
  t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    const body = JSON.parse(String(opts.body))
    assert.equal(body.question, 'Describe this room')
    assert.deepEqual(body.live, review.live)
    assert.doesNotMatch(String(opts.body), /my locker|beforeSave|pending|resets|verdict/)
    return Response.json({ answer: 'A room.' })
  })
  const signal = new AbortController().signal
  const answer = await askScene(target, 'Am I ready to save?', [], signal)
  assert.equal(answer.local, true)
  assert.equal(answer.cameraAction, undefined)
  assert.match(answer.answer, /ceiling/)
  assert.match(answer.answer, /2 photos/)
  assert.match(answer.answer, /no measured position/)
  assert.match(answer.answer, /Tracking changed/)
  assert.doesNotMatch(answer.answer, /my locker/)
  assert.deepEqual(answer.actions?.map(a => a.id), ['things', 'guide'])
  await askScene(target, 'Describe this room', [], signal)
  assert.equal(checks, 1)
})

test('a path-only preview never promises room imagery or an accurate model', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('preview must stay local'))
  const target = { live: summarizeWalk([], () => false, true, 0),
    beforeSave: () => ({ verdict: 'Review tracking preview', pending: 0, resets: 0, preview: true, pathOnly: true }) }
  for (const question of ['Can I finish?', 'Check before saving', 'Can I save this scan?']) {
    const answer = await askScene(target, question, [], new AbortController().signal)
    assert.match(answer.answer, /Only the headset path/)
    assert.doesNotMatch(answer.answer, /Looks complete|photos sent/)
    assert.equal(answer.cameraAction, undefined)
  }
  const partial = { ...target, unplaced: 1, live: summarizeWalk([{ label: 'table' }], () => true, true, 0),
    beforeSave: () => ({ ...target.beforeSave(), pathOnly: false, verdict: 'Check the room edges.' }) }
  const detail = await askScene(partial, 'Can I finish?', [], new AbortController().signal)
  assert.match(detail.answer, /Review these tags after saving/)
  assert.doesNotMatch(detail.answer, /side view|Only the headset path/)
  const interrupted = { ...partial, live: summarizeWalk([{ label: 'table' }], () => false, true, 4),
    beforeSave: () => ({ ...partial.beforeSave(), verdict: 'Camera timed out.', preview: false, cameraTimedOut: true }) }
  const recovery = await askScene(interrupted, 'Can I finish?', [], new AbortController().signal)
  assert.match(recovery.answer, /4 3D photos sent/)
  assert.match(recovery.answer, /restarting the scan/)
  assert.doesNotMatch(recovery.answer, /side view|Tracking preview/)
  assert.deepEqual(recovery.actions?.map(a => a.id), ['things'])
})

test('walking review prioritizes uncertain sightings and never treats unknowns as a highlight target', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Local walk review sent to a server'))
  const labels = ['private item 25', 'chair', 'lamp', 'chair', 'chair', 'lamp', 'chair', 'table']
  const ask = (question: string, names: string[], tracking = true) => {
    const live = summarizeWalk(names.map((label, i) => ({ label, i })), row => row.i < 6, tracking, 0)
    return askScene({ live }, question, [], new AbortController().signal)
  }
  const review = await ask(REVIEW_QUESTION, labels)
  assert.equal(review.local, true)
  assert.equal(review.cameraAction, undefined)
  assert.match(review.answer, /chair · 3 of 4/)
  assert.doesNotMatch(JSON.stringify(review), /private item|find:object/)
  assert.deepEqual(review.actions?.map(a => a.id), ['find:chair', 'find:lamp', 'things', 'guide'])
  const lost = await ask('Check my tags', labels, false)
  assert.match(lost.answer, /Recover tracking/)
  assert.equal(lost.actions?.some(a => a.id.startsWith('find:')), false)
  const empty = await ask(REVIEW_QUESTION, [])
  assert.deepEqual(empty.actions?.map(a => a.id), ['guide'])
  const plan = await ask(PLAN_QUESTION, [])
  assert.equal(plan.local, true)
  assert.match(plan.answer, /floor.*ceiling/)
  assert.match(plan.answer, /camera access/)
})

test('Ask counts unplaced sightings once, even with a confident name, and keeps placement out of the network payload', async () => {
  const tags = [
    { label: 'table', placement: 'fallback', unsure: false },
    { label: 'table', placement: 'fallback', unsure: true },
    { label: 'table', placement: 'measured', unsure: false },
  ]
  const review = walkReview(tags.values(), row => row.unsure, true, 3)
  const reply = await askScene(review, REVIEW_QUESTION, [], new AbortController().signal)
  assert.match(reply.answer, /table · 2 of 3/)
  assert.match(reply.answer, /2 sightings have no measured position/)
  assert.doesNotMatch(JSON.stringify(review.live), /placement|fallback|unplaced/)
  assert.equal(reply.local, true)
})

test('workshop Find prefers literal tags, then named subtypes, without matching private notes', async () => {
  const names = ['power saw', 'hanging bag', 'shelving unit', 'fluorescent light', 'borrowed saw from garage']
  const live = summarizeWalk(names.map(label => ({ label })), () => false, true, 1)
  const find = (name: string) => askScene({ live, walkLabels: () => names }, 'Find the ' + name, [], new AbortController().signal)
  for (const [i, phrase] of ['saws', 'bags', 'shelves', 'lights'].entries())
    assert.equal((await find(phrase)).cameraAction, 'find:' + names[i])
  assert.equal((await find('red saw')).cameraAction, undefined)
  names.push('saw')
  assert.equal((await find('saw')).cameraAction, 'find:saw')
  names.shift()
  assert.equal((await find('power saw')).cameraAction, undefined)
})

test('room anchors stay specific and local Find prioritizes the literal tag over a user phrase', async () => {
  const names = ['wall art', 'screen', 'storage', 'couch', 'artwork in private notes', 'other']
  const live = summarizeWalk(names.map(label => ({ label })), () => false, true, 1)
  assert.deepEqual(live.observations.map(row => row.kind), ['wall art', 'screen', 'storage', 'couch', 'object'])
  const find = (phrase: string) => askScene({ live, walkLabels: () => names }, 'Find the ' + phrase, [], new AbortController().signal)
  for (const [phrase, tag] of [['artwork', 'wall art'], ['storage units', 'storage'], ['couches', 'couch']] as const)
    assert.equal((await find(phrase)).cameraAction, 'find:' + tag)
  assert.equal((await find('red couches')).cameraAction, undefined)
  assert.equal((await find('tv')).cameraAction, undefined)
  names.push('artwork')
  assert.equal((await find('artwork')).cameraAction, 'find:artwork')
})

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

test('live camera intent comes from the local request, including private tags outside the summary', async t => {
  const live = summarizeWalk([{ label: 'sink' }], () => false, true, 2)
  let sends = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    sends++
    assert.doesNotMatch(String(opts.body), /private|walkLabels/)
    return Response.json({ answer: 'Answer', cameraAction: 'find:sink', actions: [{ id: 'find:sink' }] })
  })
  const ask = (q: string) => askScene({ live, walkLabels: () => ['sink', 'private cupboard'] }, q, [], new AbortController().signal)
  for (const q of ['Please highlight all the sinks', 'Can you find my sink?', 'Where is the sink?', 'Find sink, please.']) {
    assert.equal((await ask(q)).cameraAction, 'find:sink')
  }
  assert.equal((await ask('Highlight private cupboard')).cameraAction, 'find:private cupboard')
  const tagged = (q: string) => askScene({
    live, walkLabels: () => ['desk', 'my desk', 'the beatles', 'all stars', 'r&d!', 'code  red'],
  }, q, [], new AbortController().signal)
  assert.equal((await tagged('Highlight my desk')).cameraAction, 'find:my desk')
  assert.equal((await tagged('Where is The Beatles?')).cameraAction, 'find:the beatles')
  assert.equal((await tagged('Where is “The Beatles”?')).cameraAction, 'find:the beatles')
  assert.equal((await tagged('Where is R&D!')).cameraAction, 'find:r&d!')
  assert.equal((await tagged('Where is R&D!?')).cameraAction, 'find:r&d!')
  assert.equal((await tagged('Can   you  find   code red?')).cameraAction, 'find:code  red')
  assert.equal((await tagged('Where are all my desks?')).cameraAction, 'find:my desk')
  assert.equal((await tagged('Show me all stars')).cameraAction, 'find:all stars')
  assert.equal((await tagged('Please find all the desks.')).cameraAction, 'find:desk')
  assert.equal((await ask('What should I scan next?')).cameraAction, 'guide')
  assert.equal((await ask('Highlight unknown')).cameraAction, undefined)
  assert.equal((await ask('Delete the sink')).cameraAction, undefined)
  assert.equal(sends, 0)
  assert.equal((await ask('Describe my kitchen')).cameraAction, undefined)
  assert.equal(sends, 1)
})

test('scan-next works locally on a disconnected phone and still honors cancellation', async t => {
  const { GUIDE_QUESTION } = await import('../../../src/agents/scene-client.ts')
  const live = summarizeWalk([], () => false, true, 1)
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Offline') })
  const ctrl = new AbortController()
  const ask = (q: string) => askScene({ live }, q, [], ctrl.signal)
  const result = await ask(GUIDE_QUESTION)
  assert.equal(result.cameraAction, 'guide')
  assert.equal(result.local, true)
  await assert.rejects(ask('What is in the room?'), /Offline/)
  ctrl.abort()
  await assert.rejects(ask(GUIDE_QUESTION), { name: 'AbortError' })
})

test('local change summary compares sightings only to the previous snapshot in this walk', async () => {
  const { walkChange, tagCounts } = await import('../../../src/agents/walk-context.ts')
  const prior = tagCounts(['sink', 'chair'])
  const current = tagCounts(['desk', 'chair', 'chair'])
  assert.match(walkChange('What changed?', undefined, prior)!.answer, /first look/)
  const delta = walkChange('What changed since my last question?', prior, current)!
  assert.match(delta.answer, /sink · 1 → 0/)
  assert.match(delta.answer, /chair · 1 → 2/)
  assert.match(delta.answer, /desk · 0 → 1/)
  assert.deepEqual(delta.matches, ['desk', 'chair'])
  assert.deepEqual(walkChange('What changed?', prior, prior)!.matches, [])
  const large = tagCounts(['object', 'private cabinet', 'oven', 'sink', 'fern', 'cabinet', 'desk'])
  assert.deepEqual(walkChange('What changed?', prior, large)!.matches, ['private cabinet', 'oven'])
  assert.equal(walkChange('What changed in the other room?', prior, current), undefined)
})

test('XR8 local readiness flags a missing map instead of declaring an empty view complete', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('local readiness must stay local'))
  const signal = new AbortController().signal
  const question = async (webMapPoints: number, tracking = true) => askScene({
    live: summarizeWalk([], () => false, tracking, 0),
    beforeSave: () => ({ verdict: 'Review room', webMapPoints, pending: 0, resets: 0, preview: false, pathOnly: false }),
  }, 'Can I save?', [], signal)
  assert.match((await question(0)).answer, /sideways/)
  assert.match((await question(1)).answer, /Review room/)
  assert.doesNotMatch((await question(0, false)).answer, /sideways/)
})

test('with sign-in off, a walk question says Hub answers need sign-in on and Guide rescan still guides', async t => {
  const live = summarizeWalk([{ label: 'sofa' }, { label: 'chair' }], () => false, true, 2)
  const signal = new AbortController().signal
  const question = 'What furniture have I scanned so far?'
  // server/scene_agent/routes.ts refuses a walk's question without an account; whoami is a 404 with sign-in off.
  const refuse = (whoami: number) => async (url: string) => String(url).endsWith('/authenticate/whoami')
    ? new Response('', { status: whoami })
    : Response.json({ error: 'Sign in or open the Place with editor access.' }, { status: 401 })
  t.mock.method(globalThis, 'fetch', refuse(404))
  await assert.rejects(askScene({ live }, question, [], signal), (e: unknown) => e instanceof SceneRequestError &&
    e.message === 'Hub answers need a server with sign-in on. Find a tag and Guide rescan still work on this walk.')
  const guide = await askScene({ live }, GUIDE_QUESTION, [], signal)
  assert.equal(guide.cameraAction, 'guide')
  assert.equal(guide.local, true)
  t.mock.restoreAll()
  // With sign-in on, nobody signed in is still asked to sign in.
  t.mock.method(globalThis, 'fetch', refuse(401))
  await assert.rejects(askScene({ live }, question, [], signal), { message: 'Sign in to Scan to ask Companion.' })
})

test('an answer in the words people wrote of their things is marked to stay out of the next question', async t => {
  const reply = { answer: 'I have 1 label for “chair”.\nred, by the door', mode: 'evidence', savedText: true, references: ['chair'], actions: [], evidence: [] }
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  const target = { slug: 'default', token: 'synthetic', scanIds: ['scan-1'] }
  const ask = () => askScene(target, 'Where is the chair?', [], new AbortController().signal)
  assert.equal((await ask()).savedEvidence, true)
  reply.savedText = false
  assert.equal((await ask()).savedEvidence, undefined)
})
