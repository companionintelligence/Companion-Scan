import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTrainJobRequest } from '../../../src/viewer/splat-toolbox.ts'

test('the train request reserves photos only for an explicit choice', () => {
  assert.equal(buildTrainJobRequest('one').payload?.evalHoldout, undefined)
  assert.equal(buildTrainJobRequest('one', false).payload?.evalHoldout, undefined)
  assert.equal(buildTrainJobRequest('one', true).payload?.evalHoldout, true)
})
