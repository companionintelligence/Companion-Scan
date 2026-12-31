import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4 } from 'three'
import { splitScore } from '../../../src/viewer/proposal/compare-framing.ts'
import type { Part } from '../../../src/viewer/proposal/model.ts'

const part = (...values: number[]): Part => ({
  position: [0, 0, 0],
  vertices: new Float32Array(values),
  editable: false,
  uv: new Float32Array(),
  name: 'Surface 1',
})
const both = part(-0.2, 0.2, 0, 0.3, 0.3, 0, 0.4, 0.1, 0)
const identity = new Matrix4()

test('a camera with a blank comparison half loses even when the visible half is densely sampled', () => {
  const a = [both],
    b = [both]
  const onlyLeft = new Matrix4().makeTranslation(-0.6, 0, 0)
  const visible = splitScore(a, b, identity, identity)
  assert.ok(visible > 0)
  assert.equal(splitScore(a, b, identity, onlyLeft), 0)
  assert.equal(splitScore(a, b, identity, new Matrix4().makeTranslation(0, 0, -2)), 0)
  assert.equal(splitScore(a, [both, both, both], identity, identity), visible)
  assert.equal(splitScore(a, [{ ...both, position: [-0.6, 0, 0] }], identity, identity), 0)
})
