import assert from 'node:assert/strict'
import { test } from 'node:test'
import { samMask, samPixels, samShape, validGraph } from '../../../src/inference/slimsam.ts'

test('SlimSAM preserves aspect ratio in either orientation and normalizes before padding', () => {
  assert.deepEqual(samShape(640, 480), { width: 1024, height: 768 })
  assert.deepEqual(samShape(480, 640), { width: 768, height: 1024 })
  const values = samPixels(Uint8ClampedArray.from([255, 0, 0, 255, 0, 0, 255, 255]), 1, 2)
  assert.ok(Math.abs(values[0] - 0.515 / 0.229) < 0.001)
  assert.equal(values[1], 0)
  assert.ok(values[1024] < 0)
  assert.ok(values[2 * 1024 ** 2 + 1024] > 0)
})

test('the highest scoring mask uses the original photo bounds without stretching into padding', () => {
  const logits = new Float32Array(3 * 256 ** 2).fill(-10)
  const offset = 256 ** 2
  for (let row = 0; row < 128; row++) logits.fill(10, offset + row * 256, offset + row * 256 + 128)
  const scores = Float32Array.of(0.1, 0.9, 0.2)
  assert.deepEqual([...samMask(logits, scores, 4, 2)], [1, 1, 0, 0, 1, 1, 0, 0])
  assert.deepEqual([...samMask(logits, scores, 2, 4)], [1, 1, 1, 1, 0, 0, 0, 0])
  assert.throws(() => samMask(logits, Float32Array.of(NaN, 0.8, 0.4), 2, 4))
  assert.throws(() => samMask(logits.subarray(1), scores, 2, 4))
})

test('a missing or truncated graph is rejected before ORT loads it', async () => {
  assert.equal(await validGraph('vision_encoder', new ArrayBuffer(8)), false)
  assert.equal(await validGraph('prompt_encoder_mask_decoder', new ArrayBuffer(0)), false)
})
