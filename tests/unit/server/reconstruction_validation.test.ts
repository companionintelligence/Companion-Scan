import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildPosesJson, meanReprojectionError, parseCamerasBin, parseImagesBin, parsePoints3DBin,
} from '../../../server/colmap/colmap_model.ts'
import { openCvC2wToOpenGl, openCvW2cToC2w } from '../../../server/splat/splat_train_dataset.ts'
import { encodeCamerasBin, encodeImagesBin, encodePoints3DBin } from './colmap_model_fixtures.ts'

test('one unknown reprojection error cannot hide in a plausible average', () => {
  const valid = parsePoints3DBin(encodePoints3DBin(3, 1))
  assert.equal(meanReprojectionError([]), null)
  assert.equal(meanReprojectionError(valid), 1)
  for (const error of [-1, -Infinity, Infinity, NaN]) {
    assert.equal(meanReprojectionError([...valid, { ...valid[0]!, error }]), null)
  }
})

test('both pose readers require a proper rigid transform in row-major [R | t] order', () => {
  const valid = [0, -1, 0, 1, 1, 0, 0, 2, 0, 0, 1, 3]
  const packed = [0, -1, 0, 1, 0, 0, 0, 0, 1, 1, 2, 3] // R then C
  for (const read of [openCvW2cToC2w, openCvC2wToOpenGl]) {
    assert.ok(read(valid))
    assert.ok(read([...valid, 0, 0, 0, 1]))
    assert.equal(read(packed), null)
    assert.equal(read([...valid, 0, 0, 1, 0]), null)
    assert.equal(read([[1,0,0,0], [0,1,0,0], [0,0,-1,0]]), null)
    assert.equal(read([[1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,NaN,1]]), null)
    assert.equal(read([[1,0,0,0], [0,1,0,0], [0,0,1.5,0]]), null)
    assert.equal(read([[1,0,0,0], [1,0,0,0], [0,0,1,0]]), null)
  }
})

test('binary readers reject incomplete final tracks, nonfinite geometry and ambiguous image identity', () => {
  const points = encodePoints3DBin(1)
  const bytes = new DataView(points.buffer)
  bytes.setBigUint64(points.length - 8, 1n, true)
  assert.throws(() => parsePoints3DBin(points))
  bytes.setBigUint64(points.length - 8, 0n, true)
  bytes.setFloat64(16, Infinity, true)
  assert.throws(() => parsePoints3DBin(points))
  const image = { id: 1, name: 'a/frame.jpg', q: [1,0,0,0], t: [0,0,0], cam: 1 }
  assert.throws(() => parseImagesBin(encodeImagesBin([{ ...image, q: [0,0,0,0] }])))
  assert.throws(() => parseImagesBin(encodeImagesBin([{ ...image, t: [0,0,NaN] }])))
  assert.throws(() => parseImagesBin(encodeImagesBin([image, { ...image, id: 2 }])))
  const images = parseImagesBin(encodeImagesBin([image, { ...image, id: 2, name: 'b/frame.jpg' }]))
  assert.throws(() => buildPosesJson(images))
  const lens = { id: 1, w: 640, h: 480, params: [500,320,240,0] }
  assert.throws(() => parseCamerasBin(encodeCamerasBin([{ ...lens, params: [500,320,240,NaN] }])))
  assert.throws(() => parseCamerasBin(encodeCamerasBin([lens, lens])))
})
