import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewInput } from '../../../src/viewer/walk-model.ts'
import { photoEvidence } from '../../../src/viewer/walk-evidence.ts'
import { keyframePath } from '../../../src/viewer/mac-splat-plan.ts'

const sessionId = 'sess-photos'
const scanId = 'hall'
const tag = (label = 'chair', confidence = 0.6) => ({ label, confidence, bbox: [0.2, 0.2, 0.3, 0.5] })
function row(index: number, epoch: unknown = 0, poseSource = 'device') {
  return { scanId, index, epoch, poseSource, rgbUrl: keyframePath(sessionId, index), posed: true,
    pose: { position: { x: index / 4, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }
}
function retained(rows: ReturnType<typeof row>[], tags = rows.map(() => [tag()])) {
  const record = {
    sessionId, registeredScanId: scanId, glbFilename: sessionId + '.glb',
    keyframeIndices: rows.map(f => f.index),
    frameTags: rows.map(({ index }, i) => ({ index, detections: tags[i] })),
  }
  return reviewInput(scanId, sessionId, record, rows).frames
}

test('only strong, retained tags up to the current photo count, once per source photo', () => {
  const frames = retained([row(23), row(4), row(4), { ...row(5), scanId: 'elsewhere' }, row(7), row(24)],
    [[tag()], [tag()], [tag(), tag()], [tag()], [tag('chair', 0.599)], [tag()]])
  const ask = photoEvidence(frames)
  assert.deepEqual(frames.map(f => f.index), [4, 7, 23, 24])
  assert.deepEqual(frames.map(f => ask('chair', f).state), ['single', 'single', 'supported', 'supported'])
  assert.deepEqual(ask('Chair', frames[3]!).photos.map(f => f.index), [4, 23, 24])
  assert.deepEqual(ask('chair', frames[1]!).photos, [])
  assert.equal(ask('chair', { ...frames[3]! }).state, 'unavailable')
  assert.equal(ask('my chair', frames[3]!).state, 'unavailable')
  assert.equal(ask('person', frames[3]!).state, 'unavailable')
  assert.equal(ask('door', frames[3]!).state, 'none')
})

test('a tracking gap on any intervening photo breaks support, even if the epoch repeats', () => {
  for (const gap of [row(5, 1), row(5, null), row(5, -1), row(5, 0, 'solved'), { ...row(5), posed: false }]) {
    const frames = retained([row(1), gap, row(8)], [[tag()], [], [tag()]])
    assert.deepEqual(photoEvidence(frames)('chair', frames[2]!), { state: 'single', photos: [] })
  }
})

test('multiple segments support their own photos without borrowing a sighting', () => {
  const frames = retained([row(0), row(1), row(2, 1), row(3, 2), row(4, 2), row(5, 2)])
  const ask = photoEvidence(frames)
  assert.deepEqual(ask('chair', frames[3]!).photos.map(f => f.index), [0, 1])
  assert.deepEqual(ask('chair', frames[5]!).photos.map(f => f.index), [0, 1, 3, 4, 5])
  assert.equal(photoEvidence([frames[0]!, frames[0]!, frames[1]!])('chair', frames[1]!).state, 'unavailable')
})

test('a conflicting, weak or untracked sighting is never a citation', () => {
  const frames = retained([row(1), row(7), row(11, null)], [[tag(), tag('door')], [tag('chair', 0.59)], [tag()]])
  assert.deepEqual(photoEvidence(frames)('chair', frames[2]!), { state: 'uncertain', photos: [] })
})
