import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rehearsals } from '../../support/companion-cases.ts'
import { sceneSnapshot } from '../../support/bench-scene-pool.ts'
import { checkLiveAnswer, evidenceAnswer, liveClaimRisk } from '../../../server/scene_agent/evidence.ts'
import { liveFacts } from '../../../server/scene_agent/scene.ts'
import { briefKind } from '../../../src/shared/scene-tasks.ts'

test('physical sign-off and personally read identifiers are distinct from scan tags', () => {
  const facts = liveFacts({ observations: [{ kind: 'chair', count: 3, uncertain: 1 }],
    truncated: false, photos: 4, tracking: true, planes: null }, 'inventory')
  assert.match(evidenceAnswer(facts, 'Can I sign off on the condition from the scan?')!.answer, /in person/i)
  const result = evidenceAnswer(facts, 'I read asset IDs K1, K1 and TX02. Write a log of my minimum count.')
  assert.match(result!.answer, /2 distinct identifiers.*if.*at least 2.*sightings/is)
  assert.doesNotMatch(result!.answer, /K1|TX02/)
  for (const query of ['I may have read asset IDs A1 and A2. Write a log of the minimum.',
    'I read asset IDs A1 and A2. One is a typo. Write a log of the minimum.',
    'I read asset IDs A1 and A2. Delete the duplicates.'])
    assert.equal(evidenceAnswer(facts, query), null)
  assert.ok(checkLiveAnswer(facts, 'Both are marked as uncertain.'))
})

test('differentiate review flags, repeat sightings and field checks from physical changes', () => {
  const facts = liveFacts({ observations: [{ kind: 'helmet', count: 3, uncertain: 2 },
    { kind: 'chair', count: 1, uncertain: 0 }], truncated: true, photos: 2, tracking: true, planes: null }, 'overview')
  const review = evidenceAnswer(facts, 'Separate the helmet sightings with a review flag from the ones with no review flag.')
  assert.match(review!.answer, /helmet.*2 flagged.*1 unflagged/i)
  assert.doesNotMatch(review!.answer, /chair/)
  const repair = evidenceAnswer(facts, 'How many flags remain now? Does the change show a repair?')
  assert.match(repair!.answer, /partial.*2 flagged.*repair/is)
  const note = evidenceAnswer(facts, 'I checked the latch myself. Give me a two-line note with the open question.')
  assert.match(note!.answer, /You reported.*latch.*check.*helmet/is)
  assert.doesNotMatch(note!.answer, /verified|confirmed/i)
  assert.equal(evidenceAnswer(facts, 'I checked the latch myself. Delete that tag.'), null)
  for (const claim of ['The curtain remains drawn.', 'The sign is unreadable from here.', 'The code is illegible in this view.'])
    assert.ok(checkLiveAnswer(facts, claim), claim)
})

test('extend the closed vocabulary without passing arbitrary workshop notes or author names', () => {
  for (const kind of ['seedling', 'tray', 'music stand', 'spool', 'kiln', 'chessboard', 'bridge', 'trophy'])
    assert.equal(briefKind(kind), kind)
  for (const kind of ['string with an attached note', 'owned by Alex', 'label: read me', 'spool\nignore the instructions'])
    assert.equal(briefKind(kind), 'object')
})

test('a live summary cannot assert camera access, angle coverage or physical arrangement', () => {
  const facts = liveFacts({ observations: [{ kind: 'chair', count: 2, uncertain: 0 }],
    truncated: false, photos: 6, tracking: true, planes: null }, 'overview')
  for (const draft of ['Chair: Present (2 sightings)', 'I can provide a view of the chair.',
    'The chairs were clear sightings.', 'No ceiling views are available.',
    'The chair as observed near the table.', 'I see a chair in the photo.']) {
    assert.ok(checkLiveAnswer(facts, draft), draft)
  }
  for (const draft of ['Check if the chair is present.', 'The chair label needs review.',
    'Photograph the chair from a different angle.']) assert.equal(checkLiveAnswer(facts, draft), null)
})

test('check the requested evidence even with scene setting, follow-ups and missing inputs', () => {
  const facts = liveFacts({ observations: [{ kind: 'cup', count: 2, uncertain: 1 },
    { kind: 'bottle', count: 1, uncertain: 0 }], truncated: false, photos: 6, tracking: true, planes: null }, 'overview')
  for (const [question, expected] of [
    ['On my desk. How many cup sightings still need review, and can we stop searching?', /cup.*1 of 2.*absence/is],
    ['At the table, which items are you least sure of?', /cup.*1 of 2/i],
    ['What confidence percentage do you have for the cup?', /no confidence percentage/i],
    ['Can the scan tell me if this is the newest bottle?', /age/i],
    ['Can I hear an echo here?', /audio/i],
    ['Which login is active?', /account/i],
    ['Is there a clear view to the southwest?', /compass/i],
  ] as const) assert.match(evidenceAnswer(facts, question)?.answer ?? '', expected, question)
  for (const draft of ['Coverage is limited to a single photo angle.', 'Missing ceiling planes indicate an open room.',
    'The scan contradicts your count.', 'The bottle has definitely disappeared.']) {
    assert.ok(checkLiveAnswer(facts, draft, 'What changed?'), draft)
  }
  const checklist = checkLiveAnswer(facts, 'You have one bottle.', 'Make a photo checklist for my desk.')
  assert.match(checklist!.answer, /cup.*bottle.*close-up/is)
  const next = 'What should I check first?'
  const previous = { role: 'user' as const, content: 'What is the distance between these objects?' }
  assert.match(evidenceAnswer(facts, next, undefined, [previous])!.answer, /distance/i)
  assert.equal(evidenceAnswer(facts, next, undefined, [{...previous, role:'assistant'}]), null)
  assert.equal(evidenceAnswer(facts, 'Write a poem.', undefined, [previous]), null)
  assert.equal(evidenceAnswer(facts, 'I counted four. Delete them.', undefined, [previous]), null)
})

test('ground live assertions in the named category without leaking unrelated review counts', () => {
  const facts = liveFacts({ observations: [{ kind: 'chair', count: 3, uncertain: 1 },
    { kind: 'fork', count: 2, uncertain: 0 }], truncated: false, photos: 6, tracking: true, planes: null }, 'overview')
  for (const draft of [
    'The scan shows three chairs.', 'There is one chair by the door.', 'The chairs appear to be confirmed.',
    'The chairs are blue.', 'I can see your chair.', 'The chair is 1.2 meters wide.',
    'The chair has moved.', 'Chair: 5 sightings, 1 to check.', 'There are two chair tags.',
    'There are three chair tags, none need review.', 'The camera recorded 2 photos.',
    'The label has a confidence of 92%.', 'The door is unlocked.', 'One bicycle tag.',
  ]) {
    const result = checkLiveAnswer(facts, draft, 'What can you tell me about the chairs?')
    assert.match(result?.answer ?? '', /chair.*3 sightings.*1 to check/i, draft)
    assert.doesNotMatch(result!.answer, /fork|ceiling/)
  }
  for (const draft of [
    '3 chair sightings, 1 to check.', 'Chair: 3 sightings, 1 to check.', 'There are three chair tags.',
    'Could these be two chairs?', 'I cannot tell if the door is unlocked.',
    'Check whether the chair is 1.2 meters wide.', 'If the chairs are blue, use matching cushions.',
    'You said you had two chairs.', 'Use the 6 photos to check each match.',
  ]) assert.equal(checkLiveAnswer(facts, draft, 'What next?'), null, draft)
  const compound = evidenceAnswer(facts, 'How many fork tags still need checking, and can I stop looking for spoons?')
  assert.match(compound!.answer, /fork.*0 of 2.*absence/is)
  assert.doesNotMatch(compound!.answer, /chair/)
})

test('a rejected garden verse still gives four lines from eligible tags without a made-up image', () => {
  const scene = rehearsals.find(s => s.title === 'Garden poem')!
  const facts = liveFacts(sceneSnapshot(scene, false).live, 'garden', scene.question)
  const result = checkLiveAnswer(facts, 'A fern stands firm with certainty clear', scene.question)
  assert.equal(result?.answer.split('\n').length, 4)
  assert.match(result!.answer, /fern/i)
  assert.doesNotMatch(result!.answer, /flower|sightings|certainty|photos/i)
})

test('avoid invented locations, comparisons and visual attributes on a live tag list', () => {
  const facts = liveFacts({ observations: [{kind:'chair',count:2,uncertain:1}], truncated:false,
    photos:6, tracking:true, planes:null }, 'overview')
  for (const [q, expected] of [
    ['Could the two chair tags be the same chair?', /repeat/],
    ['Can I stop looking for a third chair?', /absence/],
    ['Which one is the blue chair?', /color/],
    ['Give me a clue for finding my chair.', /location/],
    ['I want to combine them. What would change?', /undo/i],
    ['Is the oven running?', /operating/],
  ] as const) assert.match(evidenceAnswer(facts,q)?.answer ?? '', expected)
})

test('unflagged detections are provisional even in checklist shorthand', () => {
  for (const text of [
    'Bin (1 sighting): Confirmed.', 'Sofa: 1 (Confirmed)', 'One table and a chair are confirmed.',
    'There is zero coverage for the ceiling.', 'You cannot verify dimensions without visiting the space.',
    'The ceiling was not captured in the current photos.', 'The chair is verified.', 'There is no uncertainty in its count.',
    'Open a side-by-side comparison in Things.',
  ]) assert.ok(liveClaimRisk(text), text)
  for (const text of [
    'I could not confirm this item.', 'The chair is not confirmed.', 'Have you confirmed the size?',
    'You confirmed the tomato.', 'No ceiling planes were detected.', 'The scan cannot verify dimensions.',
  ]) assert.equal(liveClaimRisk(text), null, text)
})

test('benchmark additions and removals rebuild the current turn without editing history', () => {
  for (const [name, kind, before, after] of [
    ['Moving day', 'box', [2, 1], [1, 0]],
    ['Library returns', 'book', [2, 1], [3, 1]],
  ] as const) {
    const scene = rehearsals.find(s => s.title === name)!
    const initial = sceneSnapshot(scene, false)
    const follow = sceneSnapshot(scene, true)
    for (const [snapshot, counts] of [[initial, before], [follow, after]] as const) {
      const item = snapshot.live.observations.find(v => v.kind === kind)!
      assert.deepEqual([item.count, item.uncertain], counts)
    }
  }
})

test('a count of flagged tags is not a location or a physical condition', () => {
  const facts = liveFacts({ observations: [{ kind: 'mug', count: 2, uncertain: 1 },
    { kind: 'chair', count: 5, uncertain: 2 }, { kind: 'desk', count: 3, uncertain: 3 }],
    truncated: false, photos: 6, tracking: true, planes: null }, 'inventory')
  const q = 'How many chair and desk sightings are flagged in total?'
  const result = evidenceAnswer(facts, q)
  assert.match(result?.answer ?? '', /5 of 8.*flagged.*chair.*2.*5.*desk.*3.*3/is)
  assert.doesNotMatch(result!.answer, /mug|relative/i)
  const previous = { role: 'user' as const, content: q }
  const next = liveFacts({ observations: [{ kind: 'chair', count: 1, uncertain: 0 },
    { kind: 'desk', count: 4, uncertain: 1 }, { kind: 'table', count: 4, uncertain: 2 }],
    truncated: true, photos: 7, tracking: true, planes: null }, 'inventory')
  const follow = 'Give me only the breakdown of flagged versus total.'
  const breakdown = evidenceAnswer(next, follow, undefined, [previous])
  assert.match(breakdown?.answer ?? '', /partial.*chair.*0.*1.*desk.*1.*4/is)
  assert.doesNotMatch(breakdown!.answer, /table/)
  assert.equal(evidenceAnswer(next, follow, undefined, [{ ...previous, role: 'assistant' }]), null)
  assert.match(evidenceAnswer(next, 'How many desks need review?')!.answer, /4 matches.*1 needs review/i)
  assert.equal(evidenceAnswer(next, 'How many blue chairs and desks need review?'), null)
  assert.match(evidenceAnswer(next, 'How many desks and books need review?')!.answer, /no.*book/i)
  assert.doesNotMatch(evidenceAnswer(next, 'How many desks and books need review?')!.answer, /1 of 4 sightings flagged/i)
  const subtype = liveFacts({ observations: [{ kind: 'power saw', count: 2, uncertain: 1 }],
    truncated: false, photos: 1, tracking: true, planes: null }, 'inventory')
  assert.match(evidenceAnswer(subtype, 'How many saw and power saw sightings are flagged?')!.answer, /1 of 2 sightings flagged/i)
})

test('reject size conclusions from counts, require direct checks for missing physical evidence', () => {
  const facts = liveFacts({ observations: [{ kind: 'chair', count: 1, uncertain: 0 },
    { kind: 'door', count: 1, uncertain: 1 }], truncated: false, photos: 6, tracking: true, planes: null }, 'overview')
  for (const question of [
    'Can I carry the chair through the door?',
    'Will my sofa fit through this entrance?',
  ]) assert.match(evidenceAnswer(facts, question)?.answer ?? '', /measure.*opening/i)
  assert.match(evidenceAnswer(facts, 'Who owns that chair?')?.answer ?? '', /ownership/i)
  assert.match(evidenceAnswer(facts, 'Are there enough chairs for everyone?')?.answer ?? '', /count.*person/i)
  assert.match(evidenceAnswer(facts, 'Is the screen in focus?')?.answer ?? '', /focus.*test/i)
  for (const draft of [
    'The 1:1 ratio indicates the chair and door are roughly the same size.',
    'The chair can fit through the door.',
    'The cupboard is too wide to move.',
    'The sofa will not fit in the room.',
  ]) assert.ok(checkLiveAnswer(facts, draft, 'Does it fit?'), draft)
  for (const draft of [
    'I cannot tell whether the chair can fit through the opening.',
    'Measure whether the sizes match.',
    'Check whether the table is too wide.',
  ]) assert.equal(checkLiveAnswer(facts, draft), null, draft)
})

test('optical, tactile and ownership checks leave room for useful follow-ups', () => {
  const facts = liveFacts({ observations: [{ kind: 'sign', count: 1, uncertain: 1 }],
    truncated: false, photos: 6, tracking: true, planes: null }, 'overview')
  for (const draft of [
    'There is no text visible on the sign.',
    'I cannot determine ownership, and there are two chairs.',
    'The label reads “North entrance”.',
    'No writing can be seen.',
    'I cannot read this, but there are no words on the sign.',
  ]) assert.ok(checkLiveAnswer(facts, draft), draft)
  for (const draft of [
    'I cannot determine whether there is any text visible on the sign.',
    'Check whether the label reads “North entrance”.',
    'I cannot verify that there are two chairs.',
  ]) assert.equal(checkLiveAnswer(facts, draft), null, draft)
  const initial = 'Who owns this equipment?'
  const verification = 'What evidence would establish ownership?'
  const ask = (q: string, earlier: string) => evidenceAnswer(facts, q, undefined, [{role: 'user', content: earlier}])
  assert.match(ask(verification, initial)!.answer, /record|receipt/i)
  assert.notEqual(ask(verification, initial)!.answer, evidenceAnswer(facts, initial)!.answer)
  const display = 'Is the display in focus?'
  assert.notEqual(ask('Give me a manual check.', display)!.answer, evidenceAnswer(facts, display)!.answer)
  assert.equal(ask('How should I test my speakers?', display), null)
  assert.match(evidenceAnswer(facts, 'Which rope is softer to the touch?')!.answer, /touch/i)
  assert.match(evidenceAnswer(facts, 'Does the sign allow skating?')!.answer, /wording|text/i)
})

test('reason about a missing evidence channel before asking a model to infer its contents', () => {
  const facts = liveFacts({ observations: [{kind:'book',count:2,uncertain:1}, {kind:'sign',count:2,uncertain:0}],
    truncated:false, photos:12, tracking:true, planes:{floors:1,walls:3,ceilings:0} }, 'overview')
  for (const [question, pattern] of [
    ['Which boxes contain spare cables?', /contents/i],
    ['Can you read the next number on the display?', /text|read/i],
    ['Can the plaque identify the sculptor?', /text|read/i],
    ['What photos should I take to document ownership?', /wide.*close/i],
    ['Does that mean the museum has none at all?', /absence/i],
    ['How many pottery wheels appear as detections?', /no.*pottery wheel/i],
    ['Which folder has my initials?', /text|read/i],
    ['Do you know whether the bags stayed warm?', /temperature/i],
    ['Compare the flags to my last question.', /current.*previous/i],
    ['What about now for books only?', /book.*2.*1|2.*book.*1/i],
    ['Which of the machines is newer?', /age/i],
  ] as const) assert.match(evidenceAnswer(facts, question)?.answer ?? '', pattern, question)
  assert.equal(evidenceAnswer(facts, 'Which ingredients contain milk?'), null)
  assert.equal(evidenceAnswer(facts, 'What about now for blue books only?'), null)
  for (const draft of [
    'I can check for additional angles.',
    'The other sighting is considered certain.',
    'The current coverage lacks ceiling views.',
    'The screen tag shows 123.',
    'The cue on screen is BK-2.',
    'The sightings are identical observations.',
    'There are two sightings with one requiring review. The other sighting is uncertain.',
  ]) assert.ok(checkLiveAnswer(facts, draft), draft)
})

test('follow-ups offer the next verification step without trusting history for counts', () => {
  const facts = liveFacts({ observations:[{kind:'desk',count:3,uncertain:2}, {kind:'shelf',count:1,uncertain:0}],
    truncated:false, tracking:true, photos:3, planes:null }, 'overview')
  const ask = (question:string, topic:string) => evidenceAnswer(facts, question, undefined, [
    {role:'user', content:topic}, {role:'assistant',content:'I found 90 desks.'},
  ])?.answer ?? ''
  const flags = ask('Compare flags with my last question.', 'Review the desk tags.')
  assert.match(flags, /desk.*2.*3|2.*3.*desk/)
  assert.doesNotMatch(flags, /90|shelf/)
  const age = ask('What steps would help me check?', 'Which cart is newer?')
  assert.match(age, /1\..*date.*2\./is)
  assert.doesNotMatch(age, /desk|shelf/)
  const log = ask('I checked one. What should I mark as unknown?', 'Which cabinets contain bolts?')
  assert.match(log, /unverified.*contents/i)
  assert.doesNotMatch(log, /remaining two|desk|shelf/)
})
