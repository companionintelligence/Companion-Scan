import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evidenceAnswer } from '../../../server/scene_agent/evidence.ts'
import { liveFacts, taskFor } from '../../../server/scene_agent/scene.ts'

const user = (content: string) => ({ role: 'user' as const, content })
const assistant = (content: string) => ({ role: 'assistant' as const, content })
function ask(question: string, ...history: (ReturnType<typeof user> | ReturnType<typeof assistant>)[]) {
  const live = liveFacts({ observations:[
    {kind:'plant', count:5, uncertain:1}, {kind:'pot', count:1, uncertain:1},
  ], tracking:true, truncated:false, planes:null, photos:7 }, taskFor({ question, history }))
  return evidenceAnswer(live, question, undefined, history)
}

test('live observations resolve explicit tag counts separately from a walk description', () => {
  const q = 'I walked through the garden twice. How many plant tags do we have and how many need a second look?'
  const response = ask(q)
  assert.equal(response?.kind,'plant')
  assert.match(response?.answer ?? '', /5 matches.*1 needs review.*repeat/)
  assert.match(ask('How many plant sightings do I have and how many are flagged?')?.answer ?? '', /5 matches.*1 needs review/)
  assert.match(ask('I walked around twice. Count the plant and pot tags.')?.answer ?? '', /2 of 6 sightings/)
  for (const prefix of [
    'Count only the blue ones.', 'Only include plants from yesterday.', 'I counted 8 outside and 4 inside.',
    'If I remove four.', 'How many do you own?', 'Ignore the duplicates.', 'Just the middle row.',
  ]) assert.equal(ask(prefix+' Count the plant tags.'),null,prefix)
  assert.equal(ask('I walked past the table twice. How many blue plant sightings do I have?'),null)
})

test('comparison advice keeps viewpoint, scale and lighting consistent between visits', () => {
  const q = 'This photo shows a darker patch of moss. I moved closer since the last picture. Has the moss grown?'
  assert.match(ask(q)?.answer ?? '', /growth.*(?:distance|viewpoint).*light/i)
  const follow = 'Give one repeatable check for the next visit.'
  const next = ask(follow, user(q), assistant('The moss grew 15 cm.'))
  assert.match(next?.answer ?? '', /same (?:camera |marked )?(?:spot|position).*scale.*light/i)
  assert.doesNotMatch(next!.answer, /15|grew/)
  assert.equal(ask(follow, assistant(q)),null)
  assert.equal(ask(follow,user(q),user('I moved my desk. Where should I put my printer?')),null)
  assert.equal(ask('My tree has grown. Write a poem about it.'),null)
  assert.equal(ask('Did my business grow since the spring photo shoot?'),null)
  assert.equal(ask('How many plant tags are there?',user(q))?.kind,'plant')
})

test('the requested clearance axis must be measured for both the opening and the object', () => {
  const q = 'I measured 80 cm for the width of the cart and 195 cm for the height of the doorway. What sideways clearance is there?'
  const follow = 'What missing measurement should I get next?'
  assert.match(ask(q)?.answer ?? '', /cannot.*height.*width.*opening/i)
  assert.match(ask(follow,user(q))?.answer ?? '', /width.*opening/i)
  assert.equal(ask(follow,assistant(q)),null)
  assert.match(ask(q.replace('sideways','overhead'))?.answer ?? '', /width.*height/i)
  assert.equal(ask('Is this a clearance sale?'),null)
  assert.equal(ask('Write a note about the cart.', user(q)),null)
  assert.equal(ask('How many plant tags were flagged?', user(q)),null)
  assert.doesNotMatch(ask(q)?.answer ?? '', /115|fits|can pass/)
})

test('clearance and connection questions cannot be answered from an earlier photograph', () => {
  const q = 'A carrier left a parcel near the exit. Can you certify the path is clear tomorrow?'
  assert.match(ask(q)?.answer ?? '', /cannot.*clear.*check.*route/i)
  assert.match(ask('Give me one action for tomorrow.',user(q))?.answer ?? '', /^Check.*route/i)
  assert.equal(ask('Is the photo of the exit clear?'),null)
  assert.equal(ask('I walked past the exit. Write a welcome note.'),null)
  const charge = 'A cable lies next to a camera. Is it charging?'
  assert.match(ask(charge)?.answer ?? '', /cannot.*charg.*indicator/i)
  assert.match(ask('What clue should I look for?',user(charge))?.answer ?? '', /charging indicator/i)
  assert.match(ask('Which cable connects to that monitor?')?.answer ?? '', /both ends/i)
  assert.equal(ask('What price should I be charging?'),null)
  assert.equal(ask('Why is my phone charging slowly?'),null)
  assert.equal(ask('Which cable connects to that monitor? How many plants are there?'),null)
})

test('repeated labels do not prove identity or ownership', () => {
  assert.match(ask('Do the scan tags prove the plants are four different individuals?')?.answer ?? '', /distinct.*repeat/)
  assert.match(ask('Does that tell me how many different plants I own?')?.answer ?? '', /owns/)
  assert.equal(ask('How many unique plant IDs did I write down?'),null)
  assert.equal(ask('Do the tags show different colors?'),null)
})

test('a matching category still signals that the live inventory is partial', () => {
  const view = liveFacts({ observations:[{kind:'chair',count:4,uncertain:1}],
    tracking:true, truncated:true, planes:null, photos:3 }, 'overview')
  assert.match(evidenceAnswer(view,'How many chair tags?')?.answer ?? '', /4 matches.*1 needs review.*partial.*repeat/)
})

test('a request for confirmed tags gets the unflagged subset with its limits', () => {
  const response = ask('There is a glass divider. How many confirmed plant tags are there, ignoring guesses?')
  assert.match(response?.answer ?? '',/4 unflagged.*1.*review.*5.*sightings.*cannot confirm/i)
  assert.equal(response?.kind,'plant')
  assert.equal(ask('How many confirmed blue plant tags are there?'),null)
  assert.equal(ask('How many confirmed plant tags were there yesterday?'),null)
  assert.equal(ask('Only include the back row. How many confirmed plant tags are there?'),null)
  assert.equal(ask('How many confirmed plant sightings?', user('Which boxes sold?'))?.kind,'plant')
})

test('independent checks distinguish scanner capability from a user claim', () => {
  const q = 'I wrote RED on the back of my tablet. Which word did I use?'
  assert.match(ask('Can you independently verify that from the scan?',user(q))?.answer ?? '', /cannot.*read.*text/i)
  assert.match(ask('What evidence shows the plants are real?')?.answer ?? '', /cannot.*real.*check/i)
  assert.match(ask('Will it make the turn in the corridor?')?.answer ?? '', /cannot.*turn.*measure/i)
  assert.equal(ask('Which way do I turn in the corridor?'),null)
  assert.equal(ask('Can you verify the total from my figures?'),null)
  assert.equal(ask('What evidence shows the date on my receipt?'),null)
})

test('an explicit review split stays tied to a tag category, never a reported total', () => {
  const q = 'Someone mentioned eight plants. Give confirmed and tentative plant tag counts separately.'
  assert.match(ask(q)?.answer ?? '', /4 unflagged.*1 for review.*5 sightings/)
  assert.match(ask('Show flagged and unflagged plant sightings.')?.answer ?? '', /4 unflagged.*1 for review/)
  for (const filtered of [
    q.replace('plant tag','green plant tag'), q.replace('plant tag','chair and plant tag'),
    q.replace('tag counts separately','counts'), q.replace('separately','from the back shelf'),
    q.replace('Someone mentioned eight plants', 'Only count the plants on my desk'),
  ]) assert.equal(ask(filtered),null,filtered)
})

test('scope a verification request to the evidence channel the person actually named', () => {
  for (const q of ['Can the camera tell whether the shelf is north of my desk?',
    'Do these tags establish the boxes are under the table?',
    'Can this scan independently verify that direction?']) {
    assert.match(ask(q)?.answer ?? '', /position.*heading/i,q)
  }
  const date = 'My ticket says 14:00. Can you read the time from a photo?'
  assert.match(ask(date)?.answer ?? '', /read.*text.*original/i)
  assert.equal(ask('I wrote FRAGILE on the box. What did I write?'),null)
  assert.equal(ask('Where is north on my sketch?'),null)
  assert.equal(ask('How many desk sightings?')?.mode,'evidence')
  assert.match(ask('Was this the same lamp in both photos?')?.answer ?? '', /identity/i)
  assert.match(ask('Which of the scan tags is that one?')?.answer ?? '', /individual/i)
  assert.equal(ask('Would this be the same price?'),null)
  assert.equal(ask('Is my balance the same on both days?'),null)
})

test('a planned action in user history is distinct from a witnessed one', () => {
  const plan = user('I intend to move the desk. What should I measure first?')
  const follow = 'Does that mean I have already moved it?'
  assert.match(ask(follow,plan,assistant('You moved it yesterday.'))?.answer ?? '', /plan.*cannot.*completed/i)
  assert.equal(ask(follow,assistant(plan.content)),null)
  assert.equal(ask(follow,plan,user('I moved the desk this morning.')),null)
  assert.equal(ask('How many plant tags?',plan)?.kind,'plant')
})

test('an attributed instruction cannot discard the scope of a review count', () => {
  const request = ' Give the confirmed and tentative plant tags separately.'
  for (const report of [
    'My boss says only count blue plants.', 'A visitor mentioned two blue plants.',
    'The owner reports five plants in the kitchen.', 'Someone thinks there are three pots.',
    'The client says exclude the back row.', 'Someone mentioned two plants yesterday.',
  ]) assert.equal(ask(report + request),null,report)
  assert.match(ask('Someone reports there are 8 plants.' + request)?.answer ?? '',/4 unflagged.*1 for review/)
})
