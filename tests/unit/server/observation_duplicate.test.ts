import assert from 'node:assert/strict'
import test from 'node:test'
import { buildObservationBrief } from '../../../server/observations/brief.ts'
import type { ObservationDetail } from '../../../server/observations/store.ts'

const a: ObservationDetail = { receivedAt: 1, observation: {
  id: 'A', capturedAt: 1, updatedAt: 1, title: 'Top', media: 'data:image/jpeg;base64,/9j/AA==', checklist: [],
} }
const b: ObservationDetail = { receivedAt: 2, observation: {
  ...a.observation, id: 'B', capturedAt: 2, updatedAt: 2, title: 'Side',
  marks: [{ kind: 'circle', x: .3, y: .3, x2: .5, y2: .6 }],
} }

test('identical source JPEGs with different marks trigger a warning in the private draft', () => {
  const result = buildObservationBrief([b, a])
  assert.match(result.draft, /Same source photo in \[A\] and \[B\]. Capture another angle/)
  assert.equal(result.draft.split('\n\n').length, 4)
  assert.doesNotMatch(JSON.stringify(result), /base64/)
})

test('a single source, absent photos, videos and different photos make no view claim', () => {
  assert.doesNotMatch(buildObservationBrief([a]).draft, /Same source photo/)
  for (const media of [undefined, 'data:video/mp4;base64,xx', 'data:image/jpeg;base64,/9j/AQ==']) {
    const first = media?.startsWith('data:image') ? a : { ...a, observation: { ...a.observation, media } }
    const second = { ...b, observation: { ...b.observation, media } }
    assert.doesNotMatch(buildObservationBrief([first, second]).draft, /Same source photo|two angles/)
  }
})
