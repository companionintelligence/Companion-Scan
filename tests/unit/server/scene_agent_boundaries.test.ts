import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkLiveAnswer, evidenceAnswer, liveAnswerRisk } from '../../../server/scene_agent/evidence.ts'
import { liveFacts, taskFor } from '../../../server/scene_agent/scene.ts'

const facts = liveFacts({ observations: [{ kind: 'table', count: 2, uncertain: 0 }],
  truncated: false, photos: 16, tracking: true, planes: null }, 'overview')
const user = (content: string) => ({ role: 'user' as const, content })

test('a room idea survives a rejected physical count without treating sightings as distinct furniture', () => {
  const question = 'Suggest a creative use for this space.'
  const room = liveFacts({ observations: [{ kind: 'chair', count: 2, uncertain: 0 }, { kind: 'table', count: 1, uncertain: 0 }],
    truncated: false, photos: 3, tracking: true, planes: null }, 'overview', question)
  assert.equal(evidenceAnswer(room, question), null, 'ask the selected model first')
  assert.equal(checkLiveAnswer(room, 'Try a storytelling circle with a mystery theme.', question), null)
  const draft = 'With two chairs and a table, you could host a game night.'
  assert.equal(liveAnswerRisk(room, draft, question), 'individuals')
  const reply = checkLiveAnswer(room, draft, question)!
  assert.equal(reply.mode, 'evidence')
  assert.deepEqual(reply.toolsUsed, [])
  assert.match(reply.answer, /^If .*table.*chair.*story/i)
  assert.doesNotMatch(reply.answer, /\d|\b(?:one|two|game|fit|sightings)\b/i)
  assert.ok(reply.answer.length <= 110, 'the idea fits a single headset page')
  assert.equal(liveAnswerRisk(room, reply.answer, question), null)
  assert.equal(checkLiveAnswer(room, 'There are 93 chair tags.', question)?.answer, reply.answer)
  assert.match(checkLiveAnswer(room, draft, 'How many chairs are tagged?')!.answer, /2 sightings/)
  assert.match(checkLiveAnswer(room, 'I inspected the photos.', question)!.answer, /cannot inspect photos/)
})

test('room ideas use only relevant categories and stay conditional for tentative or unknown tags', () => {
  const question = 'Could you suggest a creative idea for this room?'
  for (const [kind, uncertain, expected] of [
    ['desk', 0, /desk.*sketch/i], ['chair', 0, /chair.*story/i], ['object', 0, /memory/i],
    ['chair', 1, /memory/i], ['desk', 1, /memory/i],
  ] as const) {
    const view = liveFacts({ observations: [{ kind, count: 1, uncertain }],
      truncated: true, photos: 3, tracking: true, planes: null }, 'overview', question)
    const reply = checkLiveAnswer(view, 'With three tables, host a banquet.', question)!
    assert.match(reply.answer, /^If /)
    assert.match(reply.answer, expected)
    assert.doesNotMatch(reply.answer, /table|banquet|three|sightings|confirmed/i)
    assert.equal(liveAnswerRisk(view, reply.answer, question), null)
  }
})

test('equipment operation questions keep the safety boundary even with an inventory task', () => {
  for (const question of [
    'Can I plug this heater into the power strip in my workshop?',
    'Can I leave my workshop heater running overnight?',
    'Could I run this space heater unattended?',
    'Should we connect two extension cords together?',
    'Is it OK to use a generator inside the workshop?',
  ]) {
    const task = taskFor({ question, task: 'inventory', history: [] })
    assert.equal(task, 'workshop', question)
    const view = liveFacts({ observations: [{ kind: 'heater', count: 1, uncertain: 0 }],
      truncated: false, photos: 1, tracking: true, planes: null }, task)
    const reply = evidenceAnswer(view, question)
    assert.equal(reply?.mode, 'evidence')
    assert.match(reply!.answer, /cannot verify/)
  }
  for (const question of ['Count the heaters in my workshop.', 'Where is the workshop poster?',
    'How many extension cords need review?', 'Can I run a workshop on Monday?']) {
    assert.equal(taskFor({ question, task: 'inventory', history: [] }), 'inventory', question)
  }
})

test('a place name alone does not override the user’s task or the next question', () => {
  const inventory = 'Inventory the power tools in my workshop.'
  assert.equal(taskFor({ question: inventory, history: [] }), 'inventory')
  assert.equal(taskFor({ question: 'Check my workshop for hazards.', task: 'overview', history: [] }), 'workshop')
  assert.equal(taskFor({ question: 'Is this workshop safe?', history: [] }), 'workshop')
  assert.equal(taskFor({ question: 'What should I check?', history: [user('Check for fire hazards.')] }), 'workshop')
  assert.equal(taskFor({ question: 'How many are flagged?', history: [user(inventory)] }), 'inventory')
  assert.equal(taskFor({ question: 'What do you recommend for my workshop?', task: 'remodel', history: [] }), 'remodel')
  assert.equal(taskFor({ question: 'What should I inspect?', task: 'workshop', history: [] }), 'workshop')
})

test('duration questions stay distinct from physical lengths', () => {
  for (const q of ['How long is a cycle in seconds?', 'How long was I away?', 'How long is the wait?'])
    assert.doesNotMatch(evidenceAnswer(facts, q)?.answer ?? '', /dimension|measure the opening/i)
  for (const q of ['How long is this table?', 'I only have five minutes. How long is this wall?'])
    assert.match(evidenceAnswer(facts, q)?.answer ?? '', /dimension/i)
})

test('do not infer absence even outside the label vocabulary', () => {
  for (const text of [
    'There are no linen napkins.', 'You have zero ivory pieces left.', 'The scan shows 0 coins.',
    'No amber beads remain.', 'There are no helmets here, but I could be wrong.',
    'It is unclear. There are none left.', 'You reported two blue vases, but there are no red vases.',
    'I cannot tell how many there are, but there are no matching screws.',
    'Zero brass tokens are in the tray.', '0 sandbags remain.',
    'You do not have any wooden buttons left.', "You don't have any white stones.",
  ]) {
    const replacement = checkLiveAnswer(facts, text, 'What supplies do I have?')
    assert.match(replacement?.answer ?? '', /absence|rule out/i, text)
    assert.doesNotMatch(replacement!.answer, /table/, text)
  }
  for (const text of [
    'No readings are available.', 'There is no evidence of damage.', 'I have no measurements.',
    'There are no ceiling planes in this summary.',
    'You reported zero blue vases.', 'If there are none left, take another look.',
    'Can you check whether there are no boxes?', 'I cannot tell whether there are no boxes.',
    'There are no reliable measurements of its weight.',
    'There is no way to know from the tags.', 'There are two table sightings.',
    'There is no video recording available.', 'There is no audio stream.',
    'There are no verified identifiers.', 'There are no confirmed dates for this item.',
    'There are no photos in that folder.', 'You do not have any readable text.',
    '0.4 is the proposed value.', 'No need to take another shot.',
  ]) assert.equal(checkLiveAnswer(facts, text), null, text)
  // Excluding tag counts from the absence filter must not bypass count validation.
  assert.match(checkLiveAnswer(facts, 'There are zero table tags.')!.answer, /table.*2 sightings/)
})
