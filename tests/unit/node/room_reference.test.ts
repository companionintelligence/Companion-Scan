import assert from 'node:assert/strict'
import test from 'node:test'
import { referenceScale, offsetText } from '../../../src/viewer/proposal/reference.ts'
import type { Offset } from '../../../src/viewer/proposal/model.ts'

test('a known 3D distance scales signed display offsets without mutating model coordinates', () => {
  const points: Offset[] = [[1, 2, -3], [4, 6, 9]]
  const source = structuredClone(points)
  const scale = referenceScale(points, 2.6, 50)
  assert.equal(scale, 0.2)
  assert.equal(offsetText(-0.5, scale), '≈ -0.1 m')
  assert.equal(offsetText(0.5, scale), '≈ 0.1 m')
  assert.equal(offsetText(-0.5), '-0.5')
  assert.deepEqual(points, source)
})

test('invalid lengths, missing points and short or non-finite baselines yield no scale', () => {
  const a: Offset = [0, 0, 0]
  const b: Offset = [1, 0, 0]
  for (const length of [0, -5, 0.0001, NaN, Infinity, 1001])
    assert.equal(referenceScale([a, b], length, 20), undefined)
  for (const bad of [[], [a], [a, a], [a, b, a], [a, [NaN, 0, 1]], [a, [0, 0.009, 0]]] as Offset[][])
    assert.equal(referenceScale(bad, 1, 10), undefined)
  assert.equal(referenceScale([a, b], 1, 0), undefined)
})
