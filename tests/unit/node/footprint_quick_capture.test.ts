import test from 'node:test'
import assert from 'node:assert/strict'
import type { FieldObservation } from '../../../src/shared/field-observation.ts'
import { editObservation, reviewTask } from '../../../src/ui/fp/observation-checklist.ts'
import { asData, pointInImage } from '../../../src/ui/fp/observation-media.ts'
import { fileKey, matchesReceipt, summary } from '../../../src/ui/fp/observation-store.ts'

const capture: FieldObservation = {
  id: 'capture', capturedAt: 5, updatedAt: 8, title: 'Sink', media: 'original', note: 'private', audio: 'voice',
  marks: [{ kind: 'circle', x: .4, y: .6, x2: .5, y2: .7 }],
  checklist: [{ id: '1', text: 'Valve', review: 'verified' }],
}

test('a replacement or removal clears stale evidence even when the clock rolls back', () => {
  const note = editObservation(capture, { note: 'More detail' }, 1)
  assert.equal(note.updatedAt, 9)
  assert.equal(note.checklist[0].review, 'verified')
  assert.equal(note.marks?.length, 1)
  for (const media of ['new photo', undefined]) {
    const next = editObservation(note, { media }, 9)
    assert.equal(next.updatedAt, 10)
    assert.equal(next.capturedAt, capture.capturedAt)
    assert.deepEqual(next.marks, [])
    assert.equal(next.checklist[0].review, 'needed')
  }
})

test('evidence and human review are separate actions and both need media', () => {
  const task = reviewTask(capture.checklist[0])
  assert.equal(reviewTask(task).review, 'needed')
  const attached = reviewTask(task, 'photo')
  assert.equal(attached.review, 'attached')
  assert.equal(reviewTask(attached).review, 'needed')
  const verified = reviewTask(attached, 'photo')
  assert.equal(verified.review, 'verified')
  assert.equal(reviewTask(verified, 'photo').review, 'needed')
})

test('the inbox index omits marks, raw notes and attachments', () => {
  const index = summary({ data: capture, queued: true })
  assert.equal(index.queued, true)
  assert.equal(index.remaining, 0)
  for (const key of ['media', 'audio', 'marks', 'note', 'checklist', 'data']) assert.equal(key in index, false)
})

test('servers, login subjects and local accounts never share a file key', () => {
  const server = 'https://one.example'
  const other = 'https://two.example'
  const owner = { server, subject: 'alice' }
  const keys = [fileKey(owner, server, null), fileKey({ ...owner, server: other }, other, null),
    fileKey({ server, subject: 'bob' }, server, null), fileKey(null, server, 'alice'), fileKey(null, server, 'bob')]
  assert.equal(new Set(keys).size, 5)
  assert.throws(() => fileKey(owner, other, null))
  assert.throws(() => fileKey(null, server, null))
})

test('a receipt acknowledges only the exact capture revision', () => {
  const receipt = { id: capture.id, updatedAt: capture.updatedAt, receivedAt: 100 }
  assert.equal(matchesReceipt(capture, receipt), true)
  for (const patch of [{ id: 'other' }, { updatedAt: 7 }, { receivedAt: 0 }, { receivedAt: NaN }]) {
    assert.equal(matchesReceipt(capture, { ...receipt, ...patch }), false)
  }
  assert.equal(matchesReceipt(capture, null), false)
})

test('markup follows the original image and clamps drags outside its bounds', () => {
  const box = { left: 12, top: 32, width: 300, height: 200 }
  assert.deepEqual(pointInImage(box, 162, 82), { x: .5, y: .25 })
  assert.deepEqual(pointInImage(box, 10, 340), { x: 0, y: 1 })
})

test('unsupported and oversized attachments are rejected before copying their bytes', () => {
  assert.throws(() => asData(new Blob(['bad'], { type: 'text/plain' }), 'audio'))
  assert.throws(() => asData(new Blob([], { type: 'video/webm' }), 'video'))
  assert.throws(() => asData({ type: 'audio/mp4', size: 2 * 1024 ** 2 + 1 } as Blob, 'audio'))
  assert.throws(() => asData({ type: 'video/mp4', size: 12 * 1024 ** 2 + 1 } as Blob, 'video'))
})

test('a late microphone permission releases every track without starting a recording', async () => {
  const { recordVoice } = await import('../../../src/ui/fp/observation-media.ts')
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  let released = 0
  const track = { stop() { released++ } }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true,
    value: { async getUserMedia() { return { getTracks: () => [track, track] } } },
  })
  try {
    await assert.rejects(recordVoice(() => false, () => assert.fail('Unexpected recording'), () => assert.fail('Unexpected start')), /Capture closed/)
    assert.equal(released, 2)
  } finally {
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous)
    else Reflect.deleteProperty(navigator, 'mediaDevices')
  }
})
