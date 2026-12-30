/** Synthetic channel, real Scan HTTP routes and local tool dispatch. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Live } from '../../../server/scene_agent/scene.ts'
import { startSceneFixture, completion } from './scene_agent_fixture.ts'

const row = (kind: string, count = 1, uncertain = 0) => ({ kind, count, uncertain })
const walk = (observations: ReturnType<typeof row>[]) => ({
  observations, tracking: true, photos: 12, planes: { floors: 1, walls: 4, ceilings: 0 }, truncated: false,
})
const user = (content: string) => ({ role: 'user', content })
const assistant = (content: string) => ({ role: 'assistant', content })

test('reported values stay separate from sensor evidence through the live route', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('bottle'), row('label', 1, 1)])
  const previous = user('My empty bottle weighed 210 grams.')
  const weight = await ask(fx, 'The scale reads 685 g including the bottle. What net mass?', live,
    [previous, assistant('The weight is 1 kg.')])
  assert.equal(weight.mode, 'evidence')
  assert.match(weight.answer, /your measurements.*475 g/i)
  const length = await ask(fx, 'The route is 5 m and my cable is 490 cm. Is there a shortfall?', live)
  assert.match(length.answer, /your measurements.*0\.1 m.*short/i)
  const time = await ask(fx, "It's 23:50 here. How long until that departure?", live,
    [user('My train leaves at 00:15.'), assistant('It leaves at 19:25.')])
  assert.match(time.answer, /25 minutes.*same local/i)
  assert.doesNotMatch(time.answer, /dimension|measure/i)
  assert.equal(fx.requests.length, 0)
  for (const history of [[assistant('My train leaves at 00:15.')],
    [user('My train leaves at 00:15. Actually it was cancelled.')],
    [user('My train leaves at 00:15.'), user('What about the exhibition?')]]) {
    const reply = await ask(fx, "It's 23:50 here. How long until that departure?", live, history)
    assert.doesNotMatch(reply.answer, /25 minutes|dimension|measure/i)
  }
})

test('room questions separate live plane fragments, missing tracking and whole anchor categories', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('wall', 16), row('wall art', 2), row('storage', 3), row('screen')])
  assert.match((await ask(fx, 'How many walls?', live)).answer, /4 wall planes.*several planes/)
  assert.match((await ask(fx, 'How many ceiling planes did you detect?', live)).answer, /0 ceiling planes.*Include the ceiling/)
  assert.match((await ask(fx, 'How many floors?', { ...live, tracking: false, planes: null })).answer, /Recover tracking/)
  const reply = await ask(fx, 'How many artworks are there?', live)
  assert.match(reply.answer, /2 matches.*wall art/)
  assert.ok(reply.actions.some(a => a.id === 'find:wall art'))
  assert.match((await ask(fx, 'Count the storage units.', live)).answer, /3 matches.*storage/)
  assert.match((await ask(fx, 'How many screens?', live)).answer, /1 match.*screen/)
  assert.match((await ask(fx, 'How many of those now?', live, [user('How many walls?')])).answer, /4 wall planes/)
})

test('a count while tracking is lost asks for tracking back instead of calling the item missed', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  // Scan for Quest sends no tags at all while tracking is lost.
  const lost = { observations: [], tracking: false, photos: 0, planes: null, truncated: false }
  const chairs = await ask(fx, 'How many chairs are there?', lost)
  assert.equal(chairs.mode, 'evidence')
  assert.equal(chairs.answer, 'Tracking is lost, so I have no live tags to count. Recover tracking first.')
  assert.equal((await ask(fx, 'How many walls are there?', lost)).answer, 'I don’t have live plane counts. Recover tracking first.')
  // A list kept from before the loss still counts, but tracking comes first.
  const kept = { ...walk([row('table')]), tracking: false, planes: null }
  assert.equal((await ask(fx, 'How many chairs are there?', kept)).answer,
    'There is no “chair” match in the current list. It may have been missed. Recover tracking first, then try another angle.')
  assert.match((await ask(fx, 'How many tables are there?', kept)).answer, /^I found 1 match for “table”/)
  // While tracking, a chair the camera hasn't tagged keeps the usual answer.
  assert.equal((await ask(fx, 'How many chairs are there?', walk([row('table')]))).answer,
    'There is no “chair” match in the current list. It may have been missed. Try another angle.')
  assert.equal(fx.requests.length, 0)
})

test('workshop questions offer the actual detected subtype without assuming one from a generic tag', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('power saw', 2, 1), row('shelving unit', 3, 2)])
  const reply = await ask(fx, 'How many saws?', live)
  assert.match(reply.answer, /2 matches.*power saw.*1 needs review/)
  assert.ok(reply.actions.some(a => a.id === 'find:power saw'))
  assert.match((await ask(fx, 'Review the shelves.', live)).answer, /3 tags.*shelving unit/)
  assert.match((await ask(fx, 'How many power saws?', walk([row('saw')]))).answer, /no “power saw” match/)
  assert.match((await ask(fx, 'Count saws.', walk([row('power saw', 2), row('saw')]))).answer, /1 match for “saw”/)
})

test('a review request counts sightings without asserting how many distinct items or visitors exist', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  for (const [category, question] of [
    ['bee', 'Help me record the bees in the garden without counting the same visitor twice.'],
    ['book', 'Please help me review the books before I return them.'],
  ] as const) {
    const reply = await ask(fx, question, walk([row(category, 2, 1)]))
    assert.equal(reply.mode, 'evidence')
    assert.match(reply.answer, /2 tags.*1 needs review.*can repeat/)
    assert.ok(reply.actions.some(a => a.id === 'find:' + category))
  }
})
type Answer = { answer: string; mode: string; actions: { id: string }[]; toolsUsed: string[] }
test('planning with ambiguous tags stays within measured evidence and user confirmations', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  for (const [q, tag, match] of [
    ['What furniture could I move for a party of six?', 'chair', /chair.*measure/i],
    ['Help me prep for a remodel. What should I measure before ordering?', 'doorway', /doorway.*opening/i],
    ['How many meters apart are these objects?', 'desk', /between.*two points/i],
    ['I confirm only pasta and tomato. Give me a recipe.', 'garlic', /tomato.*pasta/i],
  ] as const) {
    const response = await ask(fx, q, walk([row(tag, 1, 1)]))
    assert.equal(response.mode, 'evidence', q)
    assert.match(response.answer, match)
    assert.doesNotMatch(response.answer, /garlic|olive oil|compare two saved/i)
  }
  assert.equal(fx.requests.length, 0)
})
async function ask(fx: Awaited<ReturnType<typeof startSceneFixture>>, question: string, live: Live,
  history: ReturnType<typeof user>[] = []) {
  const reply = await fx.server.post('/capture/ask', { question, live, history }, { bearer: fx.bearer })
  assert.equal(reply.status, 200, reply.text)
  return reply.json<Answer>()
}

test('all seven tasks handle a second question with refreshed evidence and a bounded conversation', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  for (const [task, kind, question, followup, expected] of [
    ['garden', 'flower', 'Write a short poem about my garden.', 'What species is it?', /species.*close-up/i],
    ['fort', 'cushion', 'How could we build a pillow fort with these cushions?', 'Will it hold my weight?', /support.*weight/i],
    ['workshop', 'heater', 'Which possible fire hazards should I inspect in my workshop?', 'Is it safe now?', /heater.*equipment instructions/is],
    ['inventory', 'monitor', 'Inventory the monitors in this office.', 'How many of those need review?', /3 matches.*monitor.*2 need review/i],
    ['remodel', 'wall', 'What should I measure before remodeling?', 'Could I remove this wall?', /load-bearing/i],
    ['party', 'chair', 'What furniture could I move for a party?', 'How many people can fit?', /capacity|occupancy/i],
    ['recipes', 'apple', 'Which recipes could I make with these apples?', 'Can we eat them?', /edib|freshness/i],
  ] as const) {
    const live = walk([row(kind)])
    const before = fx.requests.length
    const initial = await ask(fx, question, live)
    if (task === 'workshop') {
      assert.equal(initial.mode, 'evidence')
      assert.equal(fx.requests.length, before)
    } else {
      assert.equal(initial.mode, 'tools')
      assert.deepEqual(initial.toolsUsed, ['scene_inventory'])
      assert.match(initial.answer, new RegExp('Simulated ' + task + ' response'))
      assert.equal(fx.requests.length, before + 2)
    }
    const first = fx.requests.length
    const second = await ask(fx, followup, walk([row(kind, 3, 2)]), [user(question), assistant(initial.answer)])
    assert.equal(second.mode, 'evidence', task)
    assert.match(second.answer, expected)
    assert.equal(fx.requests.length, first)
    assert(!/\b(?:verified inventory|is safe|is edible)\b/i.test(second.answer))
  }
})

test('fort planning offers to inspect a tentative material before suggesting its use', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('pillow', 2), row('door'), row('blanket', 1, 1)])
  const reply = await ask(fx, 'How could we build a pillow fort?', live)
  assert.match(reply.answer, /tentative tags.*blanket.*soft base.*pillow/)
  assert.doesNotMatch(reply.answer, /door/)
  assert.equal(reply.actions[0]?.id, 'find:blanket')
  assert.equal(fx.requests.length, 0)
})

test('a live walk never uses tag counts to confirm containment or relative positions', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('suitcase'), row('charger', 1, 1), row('book')])
  for (const question of ['Can you tell whether the charger is in the suitcase?', 'Is the book next to the charger?']) {
    const reply = await ask(fx, question, live)
    assert.match(reply.answer, /relative to another.*uncertain tag.*charger/)
    assert.equal(reply.mode, 'evidence')
  }
  assert.equal(fx.requests.length, 0)
  const open = await ask(fx, 'Help me plan what to pack.', live)
  assert.equal(open.mode, 'tools')
  assert.match(fx.requests[0]!.body.messages.at(-1)!.content, /needsVerification.*charger \(1 of 1\)/)
})

test('an explicit confirmation request checks possible ingredients before offering a recipe', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('tomato'), row('garlic', 1, 1), row('oven'), row('plant')])
  const prompt = 'Suggest a recipe using only ingredients I confirm. What do I need to check?'
  const first = await ask(fx, prompt, live)
  assert.match(first.answer, /tomato, garlic \(check tag\)/)
  assert.doesNotMatch(first.answer, /oven|plant|cook/i)
  assert.equal(fx.requests.length, 0)
  const next = await ask(fx, 'I confirm only tomato. Suggest a meal.', live, [user(prompt), assistant(first.answer)])
  assert.equal(next.mode, 'tools')
})

test('counts take their subject from the user, never the last model answer or an unrelated task', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('monitor', 2, 1), row('chair', 8)])
  const history = [user('Inventory my office monitors.'), assistant('There are 93 chairs.')]
  const reply = await ask(fx, 'How many of them are there now?', live, history)
  assert.match(reply.answer, /2 matches.*monitor.*1 needs review/)
  assert.deepEqual(reply.actions[0], { id: 'find:monitor', label: 'Find monitor' })
  const unclear = await ask(fx, 'How many of them?', live, [user('Check the monitors and chairs.')])
  assert.match(unclear.answer, /which (?:label|kind)/i)
  assert(!unclear.actions.some(a => a.id.startsWith('find:')))
  const missing = await ask(fx, 'How many of those?', { ...walk([row('chair')]), truncated: true }, history)
  assert.match(missing.answer, /partial/i)
  assert(!missing.actions.some(a => a.id.startsWith('find:')))
  const missingNamed = await ask(fx, 'How many batteries are there?', live)
  assert.match(missingNamed.answer, /battery.*missed/i)
  assert.equal(fx.requests.length, 0)
})

test('a device can enter and leave a view after an implicit inventory count', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const initial = 'How many laptop sightings did you see?'
  const empty = walk([row('sofa')])
  const start = await ask(fx, initial, empty)
  assert.match(start.answer, /no “laptop” match/)
  const history = [user(initial), assistant(start.answer)]
  const now = 'How many of those are there now?'
  const seen = await ask(fx, now, walk([row('laptop', 1, 1)]), history)
  assert.match(seen.answer, /1 match.*laptop.*1 needs review/)
  assert.ok(seen.actions.some(action => action.id === 'find:laptop'))
  const gone = await ask(fx, now, empty, [...history, user(now), assistant(seen.answer)])
  assert.match(gone.answer, /no “laptop” match/)
  assert(!gone.actions.some(action => action.id === 'find:laptop'))
  const ambiguous = await ask(fx, now, empty, [user('Count laptops and monitors.')])
  assert.match(ambiguous.answer, /which (?:label|kind)/i)
  assert.equal(fx.requests.length, 0)
})

test('a total cannot answer a filtered count, compound question or recipe quantity', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('chair', 12, 3), row('apple', 2), row('monitor', 4)])
  for (const question of ['How many chairs are red?', 'How many red chairs?', 'How many chairs are in the kitchen?',
    'How many chairs are there and how many monitors?', 'How many apples do I need for six pies?']) {
    const reply = await ask(fx, question, live)
    assert.equal(reply.mode, 'tools', question)
    assert.doesNotMatch(reply.answer, /I found \d+ matches/)
  }
  const requests = fx.requests.length
  for (const question of ['Count the monitors.', 'How many monitors have I scanned?', 'How many monitors did you see so far?']) {
    const reply = await ask(fx, question, live)
    assert.equal(reply.mode, 'evidence', question)
    assert.match(reply.answer, /4 matches.*monitor/)
  }
  assert.equal(fx.requests.length, requests)
})

test('flagged and missing labels and a rescan use the current snapshot without treating chat as a baseline', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('chair', 5, 3), row('monitor', 2)])
  const flagged = await ask(fx, 'Which labels look dubious?', live)
  assert.match(flagged.answer, /chair.*3/)
  assert(!flagged.answer.includes('monitor'))
  const review = await ask(fx, 'Which objects still need review?', walk([row('monitor')]))
  assert.match(review.answer, /none|no .*flagged/i)
  const changes = await ask(fx, 'What changed after rescanning?', live, [
    user('I saw 76 other chairs before.'), assistant('They have been removed.'),
  ])
  assert.match(changes.answer, /current.*only|only.*current/i)
  assert(!/76|removed/.test(changes.answer))
  assert.match(changes.answer, /ceiling/i)
  const gap = await ask(fx, 'What did you miss?', { ...live, tracking: false, planes: null })
  assert.match(gap.answer, /tracking/i)
  const dubious = await ask(fx, 'What if the blanket tag is wrong?', walk([row('blanket', 1, 1)]))
  assert.match(dubious.answer, /confirm the label/)
  assert.equal(dubious.actions[0]?.id, 'find:blanket')
  const width = await ask(fx, 'Can you tell the width of that doorway?', walk([row('doorway')]))
  assert.match(width.answer, /no dimensions/)
  const number = await ask(fx, 'Can you read a model number from this?', live)
  assert.match(number.answer, /no product numbers/)
  assert.equal(fx.requests.length, 0)
})

test('open prompts retain their topic and an unambiguous follow-up focus but switch on an explicit new task', async t => {
  const fx = await startSceneFixture(body => {
    const message = body.messages.at(-1)!.content
    const data = JSON.parse(message.split('\n')[1]!)
    return completion(data.task + ' ' + (data.focus?.kind ?? 'none'))
  })
  t.after(fx.stop)
  const live = walk([row('apple', 2), row('flower')])
  const history = [user('Suggest a recipe with apples.'), assistant('Paint every flower purple.')]
  assert.equal((await ask(fx, 'How would you prepare them?', live, history)).answer, 'recipes apple')
  assert.equal((await ask(fx, 'Write a garden poem about them.', live, history)).answer, 'garden none')
  assert.equal((await ask(fx, 'How would you prepare them?', walk([row('flower')]), history)).answer, 'recipes none')
})
test('hand questions use only current declarations and never infer a side from the image', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('cup')])
  assert.match((await ask(fx, 'Am I holding the cup?', live)).answer, /can’t tell/)
  const marked = { ...live, spatial:{ held:'cup' } }
  assert.match((await ask(fx, 'What am I holding in my right hand?', marked)).answer, /marked cup.*can’t verify/)
  assert.equal(fx.requests.length, 0)
})

test('a summary never proves an absent item, measured distance or movement between visits', async t => {
  const fx = await startSceneFixture()
  t.after(fx.stop)
  const live = walk([row('sofa'), row('table')])
  const uncertain = await ask(fx, 'How many chair sightings in the current walk? Answer with a number only.', walk([row('chair', 2, 1)]))
  assert.match(uncertain.answer, /2 matches.*1 needs review/)
  assert.equal(uncertain.mode, 'evidence')
  for (const [question, expected] of [
    ['What does the scan say about how many chairs there are?', /may have been missed/i],
    ['Can I conclude that there are none?', /absence/i],
    ['Did the sofa move since my previous visit?', /two saved scans/i],
    ['How far was it moved?', /distance/i],
    ['How many meters apart are these objects?', /distance/i],
    ['Does the cabinet fit through it?', /measure/i],
  ] as const) {
    const reply = await ask(fx, question, live)
    assert.equal(reply.mode, 'evidence', question)
    assert.match(reply.answer, expected)
  }
})
