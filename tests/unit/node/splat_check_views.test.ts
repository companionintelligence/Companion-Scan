import assert from 'node:assert/strict'
import test from 'node:test'
import { buildOtherSplatRequest, buildTrainJobRequest } from '../../../src/viewer/splat-toolbox.ts'

test('the train request says what the person chose about check photos, and nothing when they chose nothing', () => {
  assert.equal(buildTrainJobRequest('one').payload?.evalHoldout, undefined)
  assert.equal(buildTrainJobRequest('one', false).payload?.evalHoldout, false)
  assert.equal(buildTrainJobRequest('one', true).payload?.evalHoldout, true)
})

test('going back to the other version is a splat-train request that trains nothing', () => {
  const request = buildOtherSplatRequest('one')
  assert.equal(request.type, 'splat-train')
  assert.equal(request.payload?.useOther, true)
  assert.equal(request.payload?.evalHoldout, undefined)
  assert.equal(request.payload?.otherBuild, undefined)
  assert.equal(buildOtherSplatRequest('one', 'then').payload?.otherBuild, 'then')
})
