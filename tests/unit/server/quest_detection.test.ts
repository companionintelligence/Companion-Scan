import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseQuestTags, questTagPrompt } from '../../../server/quest_detection.ts'
import { frameDetections, NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS, savedFrameTags } from '../../../src/shared/quest-frame-tags.ts'

const box = { label: 'cabinet', bbox: [0.1, 0.2, 0.7, 0.6], confidence: 0.9 }

test('Hub fixtures survive saved-record validation without adding classes to native uploads or previews', () => {
  assert.equal(NANODET_OBJECT_LABELS.length, 79)
  for (const label of ROOM_OBJECT_LABELS) {
    const tag = { ...box, label }
    assert.deepEqual(frameDetections([tag]), [])
    assert.deepEqual(savedFrameTags([{ index: 0, detections: [tag] }], 1), [{ index: 0, detections: [tag] }])
  }
})

test('a room observation stores only the whole approved noun and geometric fields', () => {
  const reply = JSON.stringify([{ ...box, description: 'private detail', attributes: { name: 'private' } }])
  assert.deepEqual(parseQuestTags(reply, 'x-first'), [{ ...box, description: 'cabinet' }])
  for (const label of ['person', 'face', 'Ada', 'Ada cabinet', '/private/cabinet', 'cabinet\0', 'constructor', '__proto__']) {
    const tag = { ...box, label }
    assert.deepEqual(parseQuestTags(JSON.stringify([tag]), 'x-first'), [])
    assert.deepEqual(savedFrameTags([{ index: 0, detections: [tag] }], 1), [])
  }
})

test('the two Hub grounding conventions produce identical normalized labels and coordinates', () => {
  assert.match(questTagPrompt('x-first'), /bbox_2d.*left,top,right,bottom/)
  assert.match(questTagPrompt('y-first'), /box_2d.*top,left,bottom,right/)
  assert.doesNotMatch(questTagPrompt('x-first'), /"attributes"|"dimensions"|"name"/)
  const fromQwen = parseQuestTags(JSON.stringify([
    { label: 'sofa', bbox_2d: [100, 200, 700, 600], confidence: 0.8 },
  ]), 'x-first')
  // A Gemma result can omit confidence. Keep the ordinary parser default.
  const fromGemma = parseQuestTags(JSON.stringify([
    { label: 'couch', box_2d: [200, 100, 600, 700] },
  ]), 'y-first')
  assert.deepEqual(fromQwen, [{ ...box, label: 'couch', confidence: 0.8, description: 'couch' }])
  assert.deepEqual(fromGemma, fromQwen)
  const variants = JSON.stringify([{ ...box, label: 'plant' }, { ...box, label: 'Potted plant' }])
  assert.deepEqual(parseQuestTags(variants, 'x-first')?.map(d => d.label), ['potted plant'])
})

test('complete zero-hit answers are distinct from truncated, unsupported response shapes and malformed boxes', () => {
  assert.deepEqual(parseQuestTags('[]', 'x-first'), [])
  assert.deepEqual(parseQuestTags('```json\n[]\n```', 'x-first'), [])
  assert.deepEqual(parseQuestTags(JSON.stringify([{ ...box, confidence: 0.01 }]), 'x-first'), [])
  for (const text of ['{}', 'No objects', '[null]', '[{}]', JSON.stringify([box]).slice(0, -1),
    JSON.stringify([{ ...box, bbox: [1, 1, 0, 0] }]), JSON.stringify([{ ...box, bbox: [1, 1, 2000, 2000] }]),
    JSON.stringify([{ ...box, confidence: null }])]) {
    assert.equal(parseQuestTags(text, 'x-first'), null)
  }
})
