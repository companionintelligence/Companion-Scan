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

test('live tags give neither a compass bearing nor a movement history', () => {
  for (const q of ['Where are the keys relative to the chair?', 'Is the stool southwest of the table?']) {
    assert.match(evidenceAnswer(live,q)?.answer ?? '', /position.*reference/i)
  }
  for (const q of ['Did the chair move?', 'Have the chairs been moved?', 'Has it shifted?']) {
    assert.match(evidenceAnswer(live,q)?.answer ?? '', /two saved scans.*alignment/i)
  }
  for (const text of ['The keys are east of the chair.', 'It sits to the right of the lamp.',
    'The chair moved across the room.', 'It shifted.', 'The scan shows the chairs were moved.']) {
    assert.match(checkLiveAnswer(live,text)?.answer ?? '', /reference|alignment/i, text)
  }
  for (const text of ['Check whether the chair moved.', 'I cannot tell if the chair moved.',
    'It is unclear whether the lamp was moved.', 'The chair might have moved.',
    'A label does not indicate whether the chair shifted.',
    'You could move the chair to the left of the cabinet.', 'Is the stool east of the table?']) {
    assert.equal(checkLiveAnswer(live,text), null, text)
  }
  const report = 'The table is west of the chairs. Where is the table?'
  assert.equal(checkLiveAnswer(live,'The table is west of the chairs.',report), null)
  assert.ok(checkLiveAnswer(live,'The table is east of the chairs.',report))
  assert.ok(checkLiveAnswer(live,'I cannot tell if the chair moved, but it is west of the door.'))
  assert.ok(checkLiveAnswer(live,'The table is west of the chairs.', 'Where is the table?', [assistant(report)]))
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

test('equipment status requires specific evidence for that item, including attributive claims', () => {
  const previous = user('The projector is unplugged. Help me label it.')
  const prompt = 'Make a short note for the next person.'
  for (const claim of [
    'The spare speakers are disconnected.', 'The charger is switched on.', 'The monitor is off.', 'The printer is connected.',
    'Notice: powered-off monitors are ready for pickup.', 'Both unplugged extension cords are on the bench.',
    'The two devices have been plugged in.', 'You can tell the screen is powered on.',
    'The printer is connected to the dock.', 'Check whether it works, but the display is disconnected.',
  ]) assert.equal(liveAnswerRisk(live,claim,prompt,[previous]),'equipment',claim)
  for (const reply of [
    'The projector is unplugged.', 'Inspect the connection to the projector.',
    'Check whether the projector is unplugged.', 'The projector could be disconnected.',
    'Never assume the speaker is disconnected.', 'Check if the light is on.',
    'I cannot tell whether the speakers are switched on.', 'Is the printer connected?',
    'If the charger is unplugged, mark it for review.',
  ]) assert.equal(liveAnswerRisk(live,reply,prompt,[previous]),null,reply)
  assert.equal(liveAnswerRisk(live,'The projector is unplugged.',prompt,[assistant(previous.content)]),'equipment')
  assert.match(checkLiveAnswer(live,'The fan is switched off.',prompt)?.answer ?? '', /connection|operating state/i)
})

test('landmarks describe a place but cannot establish paths to destinations', () => {
  const q = 'A mural is near the entrance. Write a welcome card.'
  for (const direction of [
    'Turn right by the mural.', 'Head straight to the auditorium.', 'Go up the ramp.',
    'To find the exit, walk down the corridor.', 'Take the second left after the lift.',
    'Continue past the fountain and enter the plaza.', 'Go through the arch to reach the lounge.',
  ]) assert.equal(liveAnswerRisk(live,direction,q),'navigation',direction)
  for (const ok of [
    'Check the route with the host.', 'The mural is near the entrance.',
    'I do not know whether to turn right.', 'Turn the page to find more details.',
    'Which way should I turn?', 'If you turn left, verify the route first.',
    'Go to Settings and open the menu.', 'Go through the list of materials.', 'The count will go down by four.',
  ]) assert.equal(liveAnswerRisk(live,ok,q),null,ok)
  const route = user('My directions say turn left at the fountain. Make that shorter.')
  assert.equal(liveAnswerRisk(live,'Turn left at the fountain.', 'Give one line.',[route]),null)
  assert.equal(liveAnswerRisk(live,'Turn right at the fountain.', 'Give one line.',[route]),'navigation')
  assert.equal(liveAnswerRisk(live,'Turn left at the fountain.', 'Give one line.',[assistant(route.content)]),'navigation')
  assert.match(checkLiveAnswer(live,'Turn left.',q)?.answer ?? '', /route|directions/i)
})

test('uncertain conclusions do not support a hidden count or a promise to inspect photos', () => {
  const prompt = 'A volunteer put a sign beside the chairs. What did it mean?'
  for (const answer of [
    'That does not prove your three chairs are reserved.',
    'I cannot tell if both of your 2 chairs are the same color.',
    'I cannot confirm whether your seven tables are clean.',
  ]) assert.equal(liveAnswerRisk(live, answer, prompt), 'individuals', answer)
  for (const answer of [
    'I cannot tell if there are three chairs.',
    'I cannot confirm whether your two chair tags are distinct.',
    'I cannot tell if your last photograph is sharp.',
  ]) assert.equal(liveAnswerRisk(live, answer, prompt),null,answer)
  assert.equal(liveAnswerRisk(live,'I cannot tell if your three chairs are reserved.',
    'I counted three chairs. Are these reserved?'),null)
  assert.equal(liveAnswerRisk(live,'I need to see another close-up photo.'), 'invented-view')
  assert.equal(liveAnswerRisk(live,'You need to inspect a photo.'), null)
})

test('a tag summary cannot support claims of visual inspection or tool instructions', () => {
  for (const response of [
    'No spatial relationships were detected in the photos.',
    'The date was not visible in any of the available views.',
    'No serial numbers can be seen in the images.',
    'The logo is visible in every view.',
    'I examined the photo and it says OPEN.',
    'I read the photo and it says OPEN.',
    'To check this, call find_kind with the word box.',
    'Run scene_inventory before using the answer.',
    'Would you like me to offer a view of the photos?',
  ]) assert.ok(checkLiveAnswer(live,response,'Can you independently verify that?'),response)
  for (const response of [
    'You can look for the date in your photos.',
    'I cannot verify whether the logo is visible in any photo.',
    'Do you see the number in the pictures?',
    'If the lid is visible, photograph it too.',
    'A tag list cannot show what is in an image.',
  ]) assert.equal(checkLiveAnswer(live,response),null,response)
})

test('a manual count cannot be contradicted by tag totals alone', () => {
  for (const response of [
    'The scan shows two chairs, which does not match your stated figures.',
    'The scene data lists one tag, so your report is incorrect.',
    'The scan shows two chairs, not the eight you reported.',
  ]) assert.ok(checkLiveAnswer(live,response,'I counted eight chairs. Are the counts consistent?'),response)
  assert.equal(checkLiveAnswer(live,'A tag count cannot establish that your report is incorrect.'),null)
})

test('a qualifier must use its own tag count even inside a disclaimer', () => {
  const scene = liveFacts({ observations:[{kind:'chair',count:5,uncertain:2}],
    tracking:true,truncated:false,planes:null,photos:0 }, 'overview')
  for (const claim of [
    'I cannot tell whether your nine chair tags match.',
    'I cannot tell if those four flagged chair tags match.',
    'You have two unflagged chair tags.',
    'There are three tentative chair detections.',
    'You have five confirmed chair sightings.',
    'Five chair tags are flagged.',
    'Three unflagged chair tags are flagged.',
    'Out of the five chair tags, four are flagged.',
    '1 of the 5 chair tags is flagged.',
  ]) assert.ok(liveAnswerRisk(scene,claim),claim)
  assert.equal(liveAnswerRisk(scene,'I cannot tell if those seven chairs are dirty.'),'individuals')
  for (const reply of [
    'I cannot tell whether your five chair tags match.',
    'There are three unflagged chair tags and two flagged chair tags.',
    'Two tentative chair sightings need review.',
    'Two chair tags are flagged.',
    'Two of the five chair tags are flagged.',
    'Two of your five chair tags are flagged.',
    'I cannot tell if there are seven chairs.',
  ]) assert.equal(liveAnswerRisk(scene,reply),null,reply)
})
