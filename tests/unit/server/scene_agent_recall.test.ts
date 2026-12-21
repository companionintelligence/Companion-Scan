import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evidenceAnswer } from '../../../server/scene_agent/evidence.ts'
import { liveFacts, taskFor } from '../../../server/scene_agent/scene.ts'
import { missingInput } from '../../../server/scene_agent/live_limits.ts'

type Message = { role: 'user' | 'assistant', content: string }
const user = (content: string): Message => ({role:'user',content})
const assistant = (content: string): Message => ({role:'assistant',content})
const ask = (question:string, ...history:Message[]) => {
  const facts = liveFacts({ observations:[{kind:'chair',count:4,uncertain:2},{kind:'table',count:1,uncertain:0}],
    photos:7, tracking:true, planes:null, truncated:false }, taskFor({question,history}),question)
  return evidenceAnswer(facts,question,undefined,history)?.answer
}

test('a narrated account and accounting are different from a sign-in request', () => {
  assert.equal(missingInput('based on that account, how many chairs are left?'),null)
  assert.equal(missingInput('what did her account of the meeting say?'),null)
  for (const request of ['which account is active?', 'my login', 'how do i switch accounts?', 'which account am i signed in to?'])
    assert.match(missingInput(request) ?? '',/profile/)
})

test('a personal description can locate an item without claiming a live match', () => {
  const note = 'I left the spare batteries in a tin under the red bench.'
  const q = 'Where should I look for the spare batteries?'
  assert.match(ask(note+' '+q) ?? '',/reported.*in a tin under the red bench.*check/i)
  assert.match(ask('Where did I put them?',user(note+' Have I tagged them?'),assistant('Inside a box.')) ?? '',/reported.*under the red bench/i)
  assert.match(ask('My last visit was Tuesday. The coat was beside the door then. Where did I say it was on Tuesday?') ?? '',/reported.*coat was beside the door/i)
  for (const r of [
    ask(q,assistant(note)), ask(q,user(note),user('What does the camera see?')),
    ask(note+' Where should I look for the bolts?'),
    ask(note+' Where is the bench?'),
    ask(note+' I put them away later. '+q),
    ask(note+' Actually, scratch that. '+q),
    ask('I left the badges there. '+q),
    ask(note.replace('left','might have left')+' '+q),
    ask('I left the password under the red bench. Where did I put the password?'),
    ask('I left the spare batteries in a box and took them out. '+q),
  ]) assert.doesNotMatch(r ?? '', /you reported|red bench|inside a box/i)
})

test('typed recall binds the last user report to the requested property only', () => {
  const log = 'I wrote BIRCH on the lid. Which marker should I use?'
  assert.match(ask('What word did I write on it?',user(log)) ?? '',/reported.*BIRCH/i)
  assert.match(ask('What date did I tell you?',user('I wrote 5 June on the label. Can you read it?')) ?? '',/reported.*5 June/i)
  assert.match(ask('Which colors did I mention?',user('We ordered a mauve and a silver cushion. What did the tags show?')) ?? '',/reported.*mauve.*silver/i)
  assert.doesNotMatch(ask('What color did I mention?',user(log)) ?? '', /BIRCH/)
  assert.doesNotMatch(ask('What word did I write on it?',user(log.replace('lid','password list'))) ?? '', /BIRCH/)
  assert.doesNotMatch(ask('What date did I tell you?',assistant('5 June')) ?? '', /June/)
  assert.doesNotMatch(ask('What date did I tell you?',user('I wrote 5 June on the label. It should be 13 May. Is it right?')) ?? '', /June/)
})

test('live tags cannot link a visual attribute, unseen content, or origin to a single sighting', () => {
  assert.match(ask('I own a wood and a steel chair. Which finish belongs to the flagged chair tag?') ?? '',/tag.*finish.*compar/i)
  assert.match(ask('Which artist made this table?') ?? '',/maker|artist/i)
  assert.match(ask('The drawer was closed throughout. Does the scan prove that the charger is inside?') ?? '',/cannot.*inside.*check/i)
  assert.match(ask('Can those tags tell which wire runs to the monitor?') ?? '',/endpoint|both ends/i)
  assert.match(ask('Did that vase move after that?') ?? '',/move.*scan|scan.*movement/i)
  assert.match(ask('I need a photo to tell two coats apart. What could I include?') ?? '',/distinguish|distinctive/i)
  assert.match(ask('I saw a box by the exit. Does that prove the box would fit through it?') ?? '',/measure/i)
  assert.doesNotMatch(ask('Which label did I write on the wood chair?') ?? '', /finish/)
})

test('an explicit first-person observation can supply evidence without identifying the photographer', () => {
  const q = 'I opened the drawer and saw the folder. Who provided that observation?'
  assert.match(ask(q) ?? '',/you.*reported.*scan/i)
  for(const r of [q.replace('I opened','I might have opened'), q.replace('I opened','My friend opened'),
    q.replace('I opened','I never opened'),q.replace('the drawer','a picture if possible'),
    q.replace('provided that observation','took that picture')]) assert.doesNotMatch(ask(r) ?? '',/you.*reported.*scan/i)
})

test('splitting a tag count by status includes both portions and no verification claim', () => {
  const q = 'We tagged furniture. Split the chair sightings by review status.'
  assert.match(ask(q) ?? '',/chair.*2 flagged.*2 unflagged.*4 total/)
  assert.doesNotMatch(ask(q.replace('chair','blue chair')) ?? '',/2 flagged/)
  assert.doesNotMatch(ask(q.replace('status','status yesterday')) ?? '',/2 flagged/)
})
