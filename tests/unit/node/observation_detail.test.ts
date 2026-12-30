import assert from 'node:assert/strict'
import test from 'node:test'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import { detailHint, photoHint } from '../../../src/ui/fp/observation-detail.ts'
import { visitChecklist } from '../../../src/ui/fp/observation-checklist.ts'
import type { FieldObservation } from '../../../src/shared/field-observation.ts'

test('an advisory hint is limited to small photos and narrow global contrast', () => {
  const pixels = (...levels: number[]) => new Uint8ClampedArray(levels.flatMap(n => [n,n,n,255]))
  assert.match(detailHint(160, 820), /Small photo/)
  assert.match(detailHint(820, 160), /Small photo/)
  assert.match(detailHint(640, 480, pixels(121, 132, 120, 139)), /Low contrast/)
  assert.equal(detailHint(640, 480, pixels(0, 255, 128, 48)), '')
  assert.equal(detailHint(640, 480), '')
  assert.equal(detailHint(0, 0), '')
})

test('a video, external URL and failed local decode do not block review or trigger any request', async () => {
  const doc = asDocument(new FakeDocument())
  assert.equal(await photoHint(doc, 'https://example.invalid/photo.jpg'), '')
  assert.equal(await photoHint(doc, 'data:video/mp4;base64,xxx'), '')
  assert.equal(await photoHint(doc, 'data:image/jpeg;base64,xxx'), '')
})

test('a replaced photo cannot receive an earlier quality hint or have its review state changed by a decode', async () => {
  const fake = new FakeDocument()
  const create = fake.createElement.bind(fake)
  let complete!: () => void, reads = 0
  fake.createElement = tag => tag === 'img' ? Object.assign(create(tag), {
    naturalWidth: 100, naturalHeight: 100,
    decode() { reads++; return new Promise<void>(resolve => { complete = resolve }) },
  }) : create(tag)
  const row: FieldObservation = {
    id: 'test', capturedAt: 1, updatedAt: 1, title: 'Sink', media: 'data:image/jpeg;base64,xx',
    checklist: [{ id: 'one', text: 'See valve', review: 'needed' }],
  }
  const view = visitChecklist(asDocument(fake), () => row, () => assert.fail('Photo review must be explicit'))
  view.refresh()
  assert.equal(reads, 1)
  row.media = 'data:video/mp4;base64,x'
  view.refresh()
  complete()
  await new Promise(resolve => setImmediate(resolve))
  assert.doesNotMatch(view.element.textContent!, /Small photo/)
  row.media = 'data:image/jpeg;base64,xy'
  view.refresh()
  complete()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(view.element.textContent!, /Small photo/)
  assert.equal(row.checklist[0].review, 'needed')
})
