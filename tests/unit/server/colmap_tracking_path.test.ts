import test from 'node:test'
import assert from 'node:assert/strict'
import { assessColmapQuality, degenerateRemediation, measureTrackingPath } from '../../../server/colmap/colmap_poses.ts'
import type { Vec3Tuple } from '../../../server/splat/splat_align.ts'

const walk = Array.from({ length: 12 }, (_, i) => ({
  file: 'kf-' + i + '.jpg', epoch: 0,
  pose: { position: { x: Math.cos(i/2), y: 1.6, z: Math.sin(i/2) }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
}))
const solved = new Map<string, Vec3Tuple>()
for (const {file, pose: {position: p}} of walk.slice().reverse()) solved.set(file, [2*p.z+3, 2*p.y, -2*p.x])
const counts = { frameCount: 12, registeredImages: 12, pointCount: 12900 }

test('matching filename pairs survive a scale change, rotation and partial registration', () => {
  const fit = measureTrackingPath(walk.slice(1), solved)
  assert.ok(fit && fit.rmsError < 1e-6)
  assert.equal(fit.pairs, 11)
  assert.equal(assessColmapQuality({ ...counts, trackingPath: fit }).status, 'ready')
})

test('a dense reconstruction with irreconcilable positions requests a new walk', () => {
  const wrong = new Map<string, Vec3Tuple>()
  walk.forEach(({ file }, i) => wrong.set(file, [0.03*Math.cos(i*2), 1, 0.03*Math.sin(i*2)]))
  const trackingPath = measureTrackingPath(walk, wrong)
  const quality = assessColmapQuality({ ...counts, trackingPath })
  assert.equal(quality.degenerate, true)
  assert.deepEqual(quality.reasons, ['tracking-path-mismatch'])
  assert.match(degenerateRemediation(quality, counts), /tracking.*floor and ceiling/)
})

test('untracked, short, stationary and re-anchored captures have no path verdict', () => {
  assert.equal(measureTrackingPath([], solved), null)
  assert.equal(measureTrackingPath(walk.slice(0, 5), solved), null)
  assert.equal(measureTrackingPath(walk.map(r => ({ ...r, pose: walk[0].pose })), solved), null)
  assert.equal(measureTrackingPath(walk.map((r,i) => ({ ...r, epoch: i%2 })), solved), null)
})
