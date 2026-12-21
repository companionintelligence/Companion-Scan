import assert from 'node:assert/strict'
import { test } from 'node:test'
import { briefKind } from '../../../src/shared/scene-tasks.ts'
import { checkLiveAnswer, evidenceAnswer, liveAnswerRisk } from '../../../server/scene_agent/evidence.ts'
import { liveFacts, taskFor } from '../../../server/scene_agent/scene.ts'

function view(question:string) {
  return liveFacts({ observations: [{ kind: 'poster', count: 3, uncertain: 2 }, {kind:'calendar',count:1,uncertain:0}],
    photos:2, tracking:true, truncated:false, planes:null },taskFor({question,history:[]}),question)
}

test('preserve exact common display and packaging labels without forwarding arbitrary text', () => {
  for (const name of ['poster','calendar','envelope','jar','display case','picture frame']) assert.equal(briefKind(name),name)
  for (const name of ['jar of something','poster: call me','private calendar','an envelope','framed picture of Alex']) {
    assert.equal(briefKind(name),'object')
  }
})

test('answer both sides of a review-status question using the named category only', () => {
  for (const question of [
    'How many poster sightings are flagged and how many are unflagged?',
    'We revisited the display twice. How many poster detections are marked for review and how many are unflagged?',
  ]) {
    const reply = evidenceAnswer(view(question), question)
    assert.equal(reply?.kind,'poster')
    assert.match(reply!.answer,/1 unflagged and 2 for review out of 3 sightings/)
  }
  for (const prefix of ['Only count the top row.', 'We skipped a wall.', 'Yesterday, we went twice.']) {
    const question=prefix + ' How many poster tags are flagged and how many are unflagged?'
    assert.doesNotMatch(evidenceAnswer(view(question),question)?.answer ?? '',/1 unflagged and 2 for review/)
  }
})

test('a reported title does not give the assistant license to invent an item type', () => {
  const question='My two editions are called Lake and Sea. Sea has a blue border. What did I say about Sea?'
  const reply='You reported that the book titled Sea has a blue border.'
  assert.ok(checkLiveAnswer(view(question),reply,question))
  assert.equal(liveAnswerRisk(view(question),reply,question.replace('editions','books')),null)
  assert.equal(liveAnswerRisk(view(question),'You said Sea has a blue border.',question),null)
  assert.equal(liveAnswerRisk(view(question),reply,question,[{role:'assistant',content:'It is a book.'}]),'attribution')
})

test('a source noun must positively identify the named item in a user statement', () => {
  const ask = ' What did I report?'
  const text = 'You said the novel called Fern has a blue spine.'
  for (const report of ['It is not a novel.', 'My novel is called Dew. Fern is a painting.',
    'Neither is a novel called Fern.', 'Is it a novel called Fern?', 'Maybe a novel called Fern.',
    'My novel is called Fern. Correction, I meant Lake.',
    'I have a calendar called Fern.', 'The novel called Fern Valley has a green cover.']) {
    assert.equal(liveAnswerRisk(view(report),text,report+ask),'attribution',report)
  }
  assert.equal(liveAnswerRisk(view(ask), text, 'My novel is titled “Fern”.'+ask),null)
})
