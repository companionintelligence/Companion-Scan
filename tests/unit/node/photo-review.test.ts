import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { offsetPoint, recoveredPose, reviewFrames } from '../../../src/viewer/photo-review-render.ts'
import type { PhotoCamera } from '../../../src/viewer/photo-review-types.ts'
import type { FrameObservation } from '../../../src/world/types.ts'

const frame: FrameObservation = {
  frameId: 'one',
  scanId: 'room',
  timestamp: 10,
  rgbUrl: 'photo.jpg',
  epoch: 5,
  poseSource: 'device',
  intrinsics: { width: 640, height: 480, fx: 400, fy: 400, cx: 315, cy: 244 },
  pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  frustum: { nearM: 0.05, farM: 50, fovYDeg: 62, aspect: 4 / 3 },
}
const match: PhotoCamera = {
  mode: 'rotation',
  reason: '',
  inliers: 20,
  heldOut: 6,
  errorPx: 0.2,
  rotation: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  translation: null,
}

test('an unposed photo borrows a nearby seed without crossing tracking epochs, source or scan', () => {
  const selected = { ...frame, posed: false, poseSource: undefined, frameId: 'untracked' }
  const frames = [
    selected,
    { ...frame, timestamp: 11, frameId: 'seed' },
    { ...frame, timestamp: 12, frameId: 'otherSource', poseSource: 'colmap' as const },
    { ...frame, frameId: 'wrong room', scanId: 'elsewhere' },
    { ...frame, frameId: 'wrong epoch', epoch: 3 },
  ]
  const result = reviewFrames(selected, frames)
  assert.deepEqual(
    result.map((f) => f.frameId),
    ['untracked', 'seed'],
  )
  assert.equal(selected.posed, false)
  assert.equal(result[0].pose, result[1].pose)
  assert.deepEqual(reviewFrames(selected, [selected, frames[4]]), [])
})
test('camera-to-scan applies the inverse of the CV transform and keeps scale unknown for pans', () => {
  const lens = [400, 400, 314.5, 243.5]
  assert.equal(recoveredPose(frame, match, lens)?.position, null)
  assert.equal(recoveredPose(frame, { ...match, mode: 'unresolved' }, lens), undefined)
  const pose = recoveredPose(
    frame,
    {
      ...match,
      mode: 'pose',
      rotation: [
        [0, 0, 1],
        [0, 1, 0],
        [-1, 0, 0],
      ],
      translation: [1, 2, 3],
    },
    lens,
  )!
  assert.ok(new THREE.Vector3().fromArray(pose.position!).distanceTo(new THREE.Vector3(3, 2, 1)) < 1e-6)
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().fromArray(pose.rotation))
  assert.ok(forward.distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6)
})
test('down and right in an image map to a bounded transverse move in scan space', () => {
  const p = new THREE.Vector3(0, 0, -2)
  assert.ok(
    offsetPoint(frame, match, p, 20 / 640, 10 / 480)!.distanceTo(new THREE.Vector3(0.1, -0.05, -2)) < 1e-7,
  )
  assert.equal(offsetPoint(frame, match, p, 0.3, 0), null)
  assert.equal(offsetPoint(frame, match, new THREE.Vector3(0, 0, -32), 0.1, 0), null)
  assert.equal(offsetPoint(frame, { ...match, mode: 'unresolved' }, p, 0.1, 0), null)
  assert.deepEqual(p.toArray(), [0, 0, -2])
})
test('axis translation changes the working depth and rotation changes the direction', () => {
  const p = new THREE.Vector3(0, 0, -2)
  const shifted = offsetPoint(
    frame,
    {
      ...match,
      mode: 'pose',
      translation: [0, 0, 0.5],
      rotation: [
        [0, -1, 0],
        [1, 0, 0],
        [0, 0, 1],
      ],
    },
    p,
    20 / 640,
    0,
  )
  assert.ok(shifted!.distanceTo(new THREE.Vector3(0, 0.125, -2)) < 1e-7)
})
