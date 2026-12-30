// Synthetic metadata only. Time the largest walk without decoding or requesting any photos.
import assert from 'node:assert/strict'
import { keyframePath, SESSION_MAX_FRAMES } from '../../../src/viewer/mac-splat-plan.ts'
import { photoEvidence } from '../../../src/viewer/walk-evidence.ts'
import { reviewInput } from '../../../src/viewer/walk-model.ts'

const sessionId = 'sess-scale', scanId = 'scale'
const indices = Array.from({ length: SESSION_MAX_FRAMES }, (_, i) => i)
const rows = indices.map(index => ({
  scanId, rgbUrl: keyframePath(sessionId, index), epoch: Math.floor(index / 100),
  poseSource: 'device', posed: true,
  pose: { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
}))
const frameTags = indices.map(index => ({
  index,
  detections: ['chair', 'bed', 'sink', 'clock', 'cup', 'TV', 'vase', 'book'].map((label, i) => ({
    label, confidence: 0.9, bbox: [i / 8, 0, (i + 1) / 8, 1],
  })),
}))
const { frames } = reviewInput(scanId, sessionId, {
  sessionId, registeredScanId: scanId, glbFilename: sessionId + '.glb', keyframeIndices: indices, frameTags,
}, rows)
const start = performance.now()
const lookup = photoEvidence(frames)
const indexMs = performance.now() - start
assert.equal(lookup('chair', frames.at(-1)).photos.length, SESSION_MAX_FRAMES)
assert.equal(lookup('bicycle', frames.at(-1)).state, 'none')
const ms = Array.from({ length: 1000 }, (_, i) => {
  const start = performance.now()
  const result = lookup(i % 2 ? 'chair' : 'bicycle', frames.at(-1))
  const duration = performance.now() - start
  assert.equal(result.photos.length, i % 2 ? SESSION_MAX_FRAMES : 0)
  return duration
}).sort((a, b) => a - b)
console.log(JSON.stringify({ frames: frames.length, indexMs, p50Ms: (ms[499] + ms[500]) / 2, p95Ms: ms[949] }))
