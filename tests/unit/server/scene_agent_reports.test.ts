import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkLiveAnswer, evidenceAnswer, liveAnswerRisk } from '../../../server/scene_agent/evidence.ts'
import { reportTask } from '../../../server/scene_agent/reports.ts'
import { liveFacts } from '../../../server/scene_agent/scene.ts'

const live = liveFacts({ observations:[{kind:'chair',count:2,uncertain:1},{kind:'table',count:1,uncertain:0}],
  tracking:true, truncated:false, planes:null, photos:7 }, 'overview')
const user = (content: string) => ({ role: 'user' as const, content })
const assistant = (content: string) => ({ role: 'assistant' as const, content })

test('user reports can supply a schedule or position without scan inference', () => {
  const initial = 'The keys were on a table at 10:10 AM. Where were they and at what time?'
  assert.ok(reportTask(initial))
  assert.equal(evidenceAnswer(live, initial), null)
  assert.ok(reportTask('When was that?', [user(initial)]))
  assert.ok(!reportTask('When was that?', [assistant(initial)]))
  assert.ok(!reportTask('I have 10 minutes. How long is this table?'))
  assert.ok(!reportTask('Two chairs are listed. How many chair tags need review?'))
  assert.ok(!reportTask('I counted three chairs. What does the camera see?'))
  assert.ok(!reportTask('How many of those now?', [user('How many chairs?')]))
  assert.ok(!reportTask('I measured it myself. Can it fit through the door?'))
  assert.ok(!reportTask('The router is here. What are the fire hazards?'))
})

test('review every count including a second noun after a written number', () => {
  assert.equal(liveAnswerRisk(live, 'One table sighting and two chair tags.'), null)
  assert.equal(liveAnswerRisk(live, 'One table sighting and five chair tags.'), 'count')
  assert.equal(liveAnswerRisk(live, 'Two chair sightings and four tables.'), 'individuals')
  assert.equal(liveAnswerRisk(live, 'The evidence is missing.'), null)
  assert.equal(liveAnswerRisk(live, 'The table is missing.'), 'appearance')
})

test('a faithful clause can be used in a requested draft without blessing a second assertion', () => {
  const note = 'The lecture moved from the annex to the theater. Write a short announcement.'
  const good = 'The lecture has moved to the theater.'
  assert.equal(checkLiveAnswer(live, good, note), null)
  assert.ok(checkLiveAnswer(live, 'The lecture has moved to the garden.', note))
  assert.ok(checkLiveAnswer(live, good + ' The chairs are blue.', note))
  assert.ok(checkLiveAnswer(live, 'The scan shows the lecture has moved to the theater.', note))
  assert.ok(checkLiveAnswer(live, good, note.replace('moved','might have moved')))
  assert.ok(checkLiveAnswer(live, good, note.replace('Write', 'Correction, it is at the park. Write')))
  assert.ok(checkLiveAnswer(live, good, 'Make it shorter.', [assistant(note)]))
  assert.equal(checkLiveAnswer(live, good, 'Make it shorter.', [user(note)]), null)
  assert.ok(checkLiveAnswer(live, 'There are two chairs.', 'There are three chairs. Write a message.'))
  assert.ok(checkLiveAnswer(live, 'The chairs are blue.', 'Are the chairs blue? Write a message.'))
})

test('multi-category summaries use the current tag index and never infer combined item counts', () => {
  const q = 'How many chair and table sightings are there?'
  const r = evidenceAnswer(live, q)
  assert.match(r?.answer ?? '', /1 of 3 sightings flagged.*chair.*1 flagged of 2.*table.*0 flagged of 1/is)
  assert.match(evidenceAnswer(live, 'How many chair tags and table tags in total?')?.answer ?? '', /1 of 3 sightings/)
  assert.match(evidenceAnswer(live, 'How many chair and mug tags?')?.answer ?? '', /cannot give a combined count/)
  assert.equal(evidenceAnswer(live, 'How many blue chairs and table tags?'), null)
  assert.match(evidenceAnswer(live, 'How many chair and table sightings were blurry?')?.answer ?? '', /focus/i)
  assert.equal(evidenceAnswer(live, 'How many chairs and tables did I sell?'), null)
  assert.match(evidenceAnswer(live, 'How many of those now?', 'chair', [user('I checked 4 chairs. Can you write this down?')])?.answer ?? '', /2 matches/)
})

test('a verification step is not an assertion of movement, identity or visual access', () => {
  assert.equal(liveAnswerRisk(live, 'You should check whether the table has moved.'), null)
  assert.equal(liveAnswerRisk(live, 'Nothing is confirmed about the second item.'), null)
  assert.equal(liveAnswerRisk(live, 'Nothing is confirmed. The table is confirmed.'), 'certainty')
  assert.equal(liveAnswerRisk(live, 'Check whether the chair moved, but the door is open.'), 'appearance')
  assert.equal(liveAnswerRisk(live, 'Send me a photo so I can analyze its visual details.'), 'invented-view')
  assert.equal(liveAnswerRisk(live, 'Take a photo so you can check it later.'), null)
  assert.equal(liveAnswerRisk(live, 'I cannot inspect images.'), null)
})

test('explicit label counts retain the uncertain subset, qualifiers and current scope', () => {
  for (const q of ['How many chair tags are flagged?', 'How many chair detections need checking?', 'Count the chair sightings.'])
    assert.match(evidenceAnswer(live,q)?.answer ?? '', /2 matches.*1 needs review/, q)
  assert.equal(evidenceAnswer(live,'How many red chair tags are flagged?'), null)
  assert.equal(evidenceAnswer(live,'How many chair tags were incorrect yesterday?'), null)
})

test('rejected personal reports ask about the missing quantity instead of citing unrelated sightings', () => {
  const q = 'I stacked seven cartons near the ramp. How many should I load after a delivery?'
  const r = checkLiveAnswer(live,'You have 4 chairs ready.',q)
  assert.match(r?.answer ?? '', /quantit|amount|count/i)
  assert.doesNotMatch(r!.answer,/chair|table|sighting/)
  const draft = 'I delivered three chairs to the store. Write a brief note.'
  assert.equal(checkLiveAnswer(live,'3 chairs delivered to the store.',draft),null)
  assert.ok(checkLiveAnswer(live,'5 chairs delivered to the store.',draft))
  assert.ok(checkLiveAnswer(live,'3 chairs delivered to the store.',draft.replace('three','about three')))
  assert.ok(checkLiveAnswer(live,'The camera shows 3 chairs.',draft))
  assert.ok(checkLiveAnswer(live,'3 chairs delivered.',draft.replace('three','2–3')))
  assert.ok(checkLiveAnswer(live,'3 chairs delivered.',draft.replace('three','two or three')))
  assert.equal(evidenceAnswer(live,'I measured the frame as 1 m tall. What extra length would 20 cm add?'), null)
  assert.ok(checkLiveAnswer(live,'3 chairs are green.',draft))
})
