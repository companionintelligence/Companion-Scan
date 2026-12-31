/** "Where are the chairs?" from what people wrote of them, through the production route. The Hub is a loopback fixture. */
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { completion, startQueuedSceneFixture } from './scene_agent_fixture.ts'
import { defaultWorldTokens } from './server_core_harness.ts'
import { describedAnswer } from '../../../server/scene_agent/described.ts'

const CHAIRS = [
  'wooden patio chair with green scarf, patio table, nearer the steps',
  'wooden patio chair, patio table, nearer the gate',
  'red camp chair, garage, against the wall',
  'white rocking chair, attic, by the wooden trunk',
]
type Reply = { answer: string; mode: string; savedText?: boolean; references?: string[]; citations?: unknown[]; actions: { id: string }[] }

async function place(t: { after(stop: () => unknown): void }) {
  const fixture = await startQueuedSceneFixture({}, async ({ scansDir }) => {
    const base = scansDir + '/1800000000000_floor'
    await fs.writeFile(base + '.glb', new Uint8Array(2048))
    await fs.writeFile(base + '.json', JSON.stringify({
      capturedAt: '2026-11-10T18:00:00.000Z',
      detections: [['lamp', 1], ['sofa', 5]].map(([label, x]) => ({
        label, confidence: 0.95, worldPos: { x, y: 0.4, z: 2 }, placement: 'depth', description: 'a note reads PIN 4417',
      })),
    }))
  })
  t.after(fixture.stop)
  const { server } = fixture
  const { editor } = await defaultWorldTokens(server)
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scanId: string = world.scans[0].scanId
  let next = 0
  const patch = async (fields: object) => {
    const saved = await server.post('/worlds/default/patches', { scope: 'object', scanId, ...fields }, { bearer: editor })
    assert.ok(saved.status < 300, saved.text)
  }
  const add = (label: string, fields: object) => {
    const x = next++
    return patch({ targetId: scanId + ':user-00000000-0000-4000-8000-00000000000' + x, label, ...fields,
      transform: { position: { x, y: 0, z: 9 } }, create: { kind: 'object', origin: 'user', placedFrom: 'editor-photo' } })
  }
  for (const description of CHAIRS) await add('chair', { description })
  const ask = async (question: string, history: unknown[] = []): Promise<Reply> => {
    const result = await server.post('/worlds/default/ask', { question, scanId, history }, { bearer: editor })
    assert.equal(result.status, 200, result.text)
    return result.json<Reply>()
  }
  return { ...fixture, ask, add, patch, scanId }
}
const listed = (reply: Reply) => CHAIRS.map((text) => reply.answer.includes(text))

test('where the chairs are and what they look like is answered in the words people wrote, without the Hub', async t => {
  const { ask, requests } = await place(t)
  for (const question of ['Where are the chairs?', 'Where are the chairs and what do they look like?', 'What do my chairs look like?',
    'Can you describe all the chairs?', 'Tell me about the chairs.', 'Tell me where the chairs are', 'What kinds of chairs are there?', 'where are all of the chairs in my house']) {
    const reply = await ask(question)
    assert.equal(reply.mode, 'evidence', question)
    assert.deepEqual(listed(reply), [true, true, true, true], question)
    assert.match(reply.answer, /^I have 4 labels for “chair”\./)
    assert.deepEqual([reply.savedText, reply.references, reply.citations], [true, ['chair'], undefined], question)
    assert.equal(reply.actions[0]!.id, 'find:chair')
  }
  const follow = await ask('Where are they?', [{ role: 'user', content: 'How many chairs are there?' }, { role: 'assistant', content: '4' }])
  assert.deepEqual(listed(follow), [true, true, true, true])
  // The house is where they are, not a second thing "they" could be.
  for (const question of ['Where are they?', 'What do they look like?', 'Where are they in my house?'])
    assert.deepEqual(listed(await ask(question, [{ role: 'user', content: 'How many chairs are in my house?' }, { role: 'assistant', content: '4' }])), [true, true, true, true], question)
  assert.equal(requests.length, 0)
})

test('a question about some of them lists the descriptions with those words, and says to read each one', async t => {
  const { ask, requests } = await place(t)
  for (const [question, expected] of [
    ['Where is the red chair?', [false, false, true, false]],
    ['Which chair has the green scarf?', [true, false, false, false]],
    ['Where is the chair with the scarf?', [true, false, false, false]],
    ['How many chairs are in the patio?', [true, true, false, false]],
    ['Which chairs are in the attic?', [false, false, false, true]],
    // The attic chair stands by a wooden trunk. Its words are there to see, and nothing calls it a wooden chair.
    ['How many wooden chairs are there?', [true, true, false, true]],
    ['Which chairs are wooden?', [true, true, false, true]],
    ['Which chair is by the trunk?', [false, false, false, true]],
  ] as const) {
    const reply = await ask(question)
    assert.deepEqual(listed(reply), expected, question)
    assert.match(reply.answer, new RegExp('^' + expected.filter(Boolean).length + ' of 4 labels for “chair” ha(s|ve) “.*read each one\\.'), question)
  }
  assert.equal(requests.length, 0)
})

test('what nobody wrote is no answer: counts, exclusions and unknown details go on as before', async t => {
  const { ask, replies, requests } = await place(t)
  assert.match((await ask('How many chairs are there?')).answer, /4 matches/)
  for (const question of ['Which chair is not in the patio?', 'Which chair is broken?', 'What does the sofa look like?',
    'Which chair is under the table?', 'Which chair is left of the table?', 'Which chair is nearest the steps?']) {
    replies.push(async () => ({ data: completion('From the Hub.') }))
    const reply = await ask(question)
    assert.equal(reply.answer, 'From the Hub.', question)
    assert.equal(reply.savedText, undefined)
  }
  assert.equal(requests.length, 6)
  // The Hub hears which kinds can be asked about, and none of the words, a person's or the vision model's.
  const sent = JSON.stringify(requests)
  assert.match(sent, /People described these kinds: chair\./)
  assert.doesNotMatch(sent, /scarf|rocking chair|PIN 4417/)
})

test('the vision model\'s words are never given as a person\'s, and one dated thing keeps its last sighting', async t => {
  const { ask, add, patch, scanId, requests } = await place(t)
  await add('lamp', { description: 'copied from a frame: PIN 4417', descriptionSource: 'vision' })
  assert.doesNotMatch((await ask('Where are the lamps?')).answer, /PIN|frame/)
  await patch({ targetId: scanId + ':sofa_002:lod', description: 'green, under the window' })
  const sofa = await ask('Where is the sofa?')
  assert.match(sofa.answer, /2026-11-10 18:00 UTC\.\nIts saved description: green, under the window/)
  assert.equal(sofa.citations?.length, 1)
  assert.match((await ask('What does the sofa look like?')).answer, /^I have 1 label for “sofa”\.\ngreen, under the window\n/)
  assert.equal(requests.length, 0)
})

test('a long list stops at whole lines and says how many are left, and a link in a description is taken out', async t => {
  const { ask, add } = await place(t)
  await add('chair', { description: 'x '.repeat(200) })
  await add('chair', { description: 'folding chair, see https://example.com/private?token=abcdefgh12345678' })
  for (let i = 0; i < 4; i++) await add('chair', { description: 'stacked chair ' + i + ' ' + 'in the garage '.repeat(12) })
  const { answer } = await ask('Where are the chairs?')
  assert.ok(answer.length <= 1000, String(answer.length))
  assert.match(answer, /^I have 10 labels for “chair”\./)
  assert.match(answer, /\nAnd \d more\.\n/)
  assert.doesNotMatch(answer, /example\.com|abcdefgh/)
})

test('one dated thing is described however its place is asked for', async t => {
  const { ask, patch, scanId, requests } = await place(t)
  await patch({ targetId: scanId + ':sofa_002:lod', description: 'green, under the window' })
  const history = [{ role: 'user', content: 'How many sofas are there?' }, { role: 'assistant', content: '1' }]
  for (const question of ['Where is the sofa and what does it look like?', 'Where are the sofas and what do they look like?', 'Where’s the sofa?',
    'Tell me where the sofa is', 'Where is that sofa?', 'Where is my sofa in the house?', 'Where is it and what does it look like?']) {
    const reply = await ask(question, history)
    assert.match(reply.answer, /2026-11-10 18:00 UTC\.\nIts saved description: green, under the window/, question)
    assert.equal(reply.savedText, true)
  }
  assert.equal(requests.length, 0)
})

test('descriptions sent back as recent chat stop at the server, whatever the client kept', async t => {
  const { ask, patch, scanId, replies, requests } = await place(t)
  await patch({ targetId: scanId + ':sofa_002:lod', description: 'green, under the window' })
  for (const first of ['Where are the chairs?', 'Where is the sofa?']) {
    const { answer } = await ask(first)
    replies.push(async () => ({ data: completion('From the Hub.') }))
    assert.equal((await ask('Which one suits a party?', [{ role: 'user', content: first }, { role: 'assistant', content: answer }])).answer, 'From the Hub.')
  }
  assert.equal(requests.length, 2)
  assert.doesNotMatch(JSON.stringify(requests), /scarf|rocking chair|under the window/)
})

/** The matching alone, over made-up descriptions. */
function asked(kind: string, texts: readonly string[], question: string): number[] | null {
  const things = texts.map((said, i) => ({ object: { id: 'o' + i, label: kind, kind, needsReview: false }, sightings: [], said }))
  const memory = { inventory: { things }, rows: [], points: [], undated: new Set() } as unknown as Parameters<typeof describedAnswer>[0]
  const reply = describedAnswer(memory, texts, question)
  return reply && texts.flatMap((text, i) => reply.answer.includes(text) ? [i] : [])
}

test('every word asked has to be in a description, a side and an "under" among them', () => {
  const lamps = ['brass lamp, bedroom, left side of the bed', 'white lamp, bedroom, right side of the bed', 'floor lamp, across from the tv', 'black lamp, next to the tv']
  assert.deepEqual(asked('lamp', lamps, 'Which lamp is to the left of the bed?'), [0])
  assert.deepEqual(asked('lamp', lamps, 'What does the lamp on the left of the bed look like?'), [0])
  assert.deepEqual(asked('lamp', lamps, 'Which lamp is across from the tv?'), [2])
  assert.equal(asked('lamp', lamps, 'Which lamp is in the corner of the bedroom?'), null)
  // One that is said of what is beside it is listed too, in its own words.
  const chairs = ['red chair on the patio', 'white chair, patio', 'black chair, patio door side']
  assert.deepEqual(asked('chair', chairs, 'How many chairs are on the patio?'), [0, 1, 2])
  assert.deepEqual(asked('book', ['blue atlas, on the desk', 'red cookbook, under the desk'], 'Which book is under the desk?'), [1])
  assert.deepEqual(asked('table', ['table with three drawers', 'table with one drawer'], 'Which table has one drawer?'), [1])
  assert.deepEqual(asked('chair', ['black and white chair'], 'Which chair is the white one?'), [0])
  for (const question of ['Where are the chair and the table?', 'List the missing chairs', 'Which chair can’t move?', 'Which chair is red or white?'])
    assert.equal(asked('chair', chairs, question), null, question)
  // A count these words can't narrow is the inventory's.
  for (const question of ['How many chairs are there?', 'How many chairs are in the room?', 'How many chairs are in my house?'])
    assert.equal(asked('chair', chairs, question), null, question)
})

test('the thing counted is the subject, and a count or "this" narrows nothing', () => {
  const chairs = ['red chair, one of the rooms by the tables', 'the other chair, this side of the door', 'stool-like chair, garage']
  for (const question of ['How many rooms have a chair?', 'How many tables have chairs?', 'List the rooms that have chairs', 'Where are the other chairs?'])
    assert.equal(asked('chair', chairs, question), null, question)
  for (const question of ['Where are the chairs in this house?', 'Where are the three chairs?', 'Where are those chairs?'])
    assert.deepEqual(asked('chair', chairs, question), [0, 1, 2], question)
})

test('a number that says which one is kept', () => {
  assert.deepEqual(asked('calendar', ['2026 calendar, patio wall', '2024 calendar, garage'], 'Where is the 2026 calendar?'), [0])
  assert.equal(asked('calendar', ['2024 calendar, garage'], 'Where is the 2026 calendar?'), null)
  assert.deepEqual(asked('sofa', ['two seat sofa, den', 'three seat sofa, living room'], 'Where is the two seat sofa?'), [0])
  assert.deepEqual(asked('sofa', ['three seat sofa, den'], 'Where is the two seat sofa?'), null)
  // A count of what has another word is let go of.
  assert.deepEqual(asked('chair', ['red chair, den', 'red chair, hall', 'blue chair'], 'Where are the two red chairs?'), [0, 1])
})

test('a word finds its plural and the other way round, and what was found is shown to its end', () => {
  const shelves = ['white shelf, two vases', 'oak shelf with a blue vase', 'pine shelf with cookie tins', 'a shelf for boxes and glasses', 'shelf with a box']
  assert.deepEqual(asked('shelf', shelves, 'Which shelves have vases?'), [0, 1])
  assert.deepEqual(asked('shelf', shelves, 'Which shelf has a vase?'), [0, 1])
  assert.deepEqual(asked('shelf', shelves, 'Which shelf has cookies?'), [2])
  assert.deepEqual(asked('shelf', shelves, 'Which shelf has a box?'), [3, 4])
  assert.deepEqual(asked('shelf', shelves, 'Which shelf has a glass?'), [3])
  // "Notes" is not "not", and "tapes" are not a "tap".
  assert.deepEqual(asked('desk', ['old desk, not used', 'desk with sticky notes'], 'Which desk has notes?'), [1])
  for (const question of ['Which shelf has the canes?', 'Which shelf has tapes?', 'Which shelf has clothes?'])
    assert.equal(asked('shelf', ['shelf with a watering can, tap washers and a cloth'], question), null, question)
  // Too many long ones to show whole: all are listed, each cut around the word asked for.
  const chairs = [1, 2, 3, 4].map(i => 'chair ' + i + ', ' + 'spare paper and old maps, '.repeat(16) + 'it is not wooden')
  const things = chairs.map((said, i) => ({ object: { id: 'o' + i, label: 'chair', kind: 'chair', needsReview: false }, sightings: [], said }))
  const memory = { inventory: { things }, rows: [], points: [], undated: new Set() } as unknown as Parameters<typeof describedAnswer>[0]
  const { answer } = describedAnswer(memory, chairs, 'Which chairs are wooden?')!
  assert.equal(answer.match(/it is not wooden/g)?.length, 4)
  assert.ok(answer.length <= 1000)
  const long = 'tall bookcase, ' + 'spare paper and old maps, '.repeat(8) + 'and it is nowhere near the shutoff valve'
  assert.deepEqual(asked('bookcase', [long, 'low bookcase'], 'Which bookcase is by the shutoff valve?'), [0])
})

test('a very long question is refused quickly', () => {
  const started = performance.now()
  for (const question of ['where is ' + 'the '.repeat(245), 'where is the ' + 'chair '.repeat(160) + 'with', 'how many ' + 'a in '.repeat(195)]) asked('chair', ['red chair'], question)
  assert.ok(performance.now() - started < 500)
})

test('a note about a wall never stands in for the check that a scan cannot make', async t => {
  const { ask, add } = await place(t)
  await add('wall', { description: 'brick wall, load bearing I think' })
  const reply = await ask('Which wall is load-bearing?')
  assert.match(reply.answer, /cannot identify load-bearing walls/)
  assert.doesNotMatch(reply.answer, /brick wall/)
  // Where it was said to be is still an answer, after the limit.
  const where = await ask('Where is the load-bearing wall?')
  assert.match(where.answer, /^A scan cannot identify load-bearing walls[^]*brick wall/)
})

test('"they" is the last thing asked about, and the house is one', async t => {
  const { ask, replies } = await place(t)
  const turns = (...asked: string[]) => asked.flatMap(content => [{ role: 'user', content }, { role: 'assistant', content: 'ok' }])
  for (const middle of ['What is in my house?', 'How many rooms are in my house?', 'What rooms did I scan?', 'What is in my home?']) {
    replies.push(async () => ({ data: completion('From the Hub.') }))
    assert.equal((await ask('Where are they?', turns('How many chairs are there?', middle))).answer, 'From the Hub.', middle)
  }
  for (const middle of ['Where are they in my house?', 'How many are in my house?', 'And in the whole house?'])
    assert.deepEqual(listed(await ask('What do they look like?', turns('How many chairs are there?', middle))), [true, true, true, true], middle)
})

/** Asks the last of `questions` after the others. */
const after = (ask: (question: string, history: unknown[]) => Promise<Reply>, questions: readonly string[]) =>
  ask(questions.at(-1)!, questions.slice(0, -1).flatMap(content => [{ role: 'user', content }, { role: 'assistant', content: 'ok' }]))

test('"it" and "they" are the ones that were asked for, not every one of that kind', async t => {
  const { ask, requests } = await place(t)
  const [scarf, red, attic, all] = [[true, false, false, false], [false, false, true, false], [false, false, false, true], [true, true, true, true]]
  for (const [expected, ...questions] of [
    [red, 'Where is the red chair?', 'What does it look like?'],
    [red, 'Which chair is red?', 'Where is it?'],
    [red, 'Where is the red chair?', 'What does it look like?', 'And where is it?'],
    [red, 'Where is the red chair?', 'Is it heavy?', 'Where is it?'],
    [red, 'Where are the two red chairs?', 'What do they look like?'],
    [attic, 'Which chairs are in the attic?', 'Where are they?'],
    // A word in the follow-up is added.
    [attic, 'How many chairs are there?', 'Where are they in the attic?', 'What do they look like?'],
    [scarf, 'How many chairs are on the patio?', 'Where are they in green?'],
    // A scarf is a kind of thing too, and here only says which chair.
    [scarf, 'Which chair has a scarf?', 'Where is it?'],
    [scarf, 'Which chair has a scarf?', 'What does it look like?', 'And where is it?'],
    [scarf, 'Where is the chair with the green scarf?', 'What does it look like?'],
    [scarf, 'How many chairs are on the patio?', 'Where are they with a scarf?'],
    [scarf, 'Where are the chairs?', 'Where are they with a scarf?', 'What do they look like?'],
    [[true, true, false, false], 'Which chairs are at the patio table?', 'Where are they?'],
    // The same ones, and the same warning, as the first question gets by itself.
    [[true, true, false, false], 'Which chair has a table on it?', 'What does it look like?'],
    // Nothing told them apart.
    [all, 'Where are the chairs?', 'What do they look like?'],
    [all, 'How many chairs did I scan?', 'Where are they?'],
    [all, 'Are there any chairs?', 'Where are they?'],
    [all, 'Where is the red chair?', 'What about the chairs?', 'Where are they?'],
  ] as [boolean[], ...string[]][]) assert.deepEqual(listed(await after(ask, questions)), expected, questions.join(' '))
  assert.equal(requests.length, 0)
})

test('where the ones meant can\'t be told, "it" and "they" go on as before', async t => {
  const { ask, add, replies } = await place(t)
  await add('table', { description: 'pine table, kitchen' })
  for (const questions of [
    ['Which chair is not red?', 'What does it look like?'],
    ['Which chair is broken?', 'What does it look like?'],
    ['Is there a red chair?', 'What does it look like?'],
    ['Where are the chair and the table?', 'What do they look like?'],
    ['Where are the chairs?', 'Which ones are red?', 'What do they look like?'],
    ['Where are the chairs?', 'And the other one?', 'What does it look like?'],
    ['Where are the chairs?', 'Which ones have a scarf?', 'What do they look like?'],
    ['Which chair has a lamp on it?', 'What does it look like?'],
    ['Where is the red chair?', 'Where are they in the kitchen?'],
  ]) {
    replies.push(async () => ({ data: completion('From the Hub.') }))
    assert.equal((await after(ask, questions)).answer, 'From the Hub.', questions.join(' '))
  }
  assert.match((await after(ask, ['Which chair is not red?', 'Where is it?'])).answer, /matches need a closer look/)
  // A kind named in the follow-up is a new subject.
  assert.match((await after(ask, ['Where is the red chair?', 'What does the table look like?'])).answer, /^I have 1 label for “table”\.\npine table/)
})

test('"it" keeps the limit of the question it goes back to, and one dated thing its last sighting', async t => {
  const { ask, add, patch, scanId } = await place(t)
  await add('wall', { description: 'brick wall, load bearing I think' })
  assert.match((await after(ask, ['Which wall is load-bearing?', 'What does it look like?'])).answer, /^A scan cannot identify load-bearing walls[^]*brick wall/)
  await patch({ targetId: scanId + ':sofa_002:lod', description: 'green, under the window' })
  assert.match((await after(ask, ['Where is the green sofa?', 'Where is it?'])).answer, /2026-11-10 18:00 UTC\.\nIts saved description: green, under the window/)
})
