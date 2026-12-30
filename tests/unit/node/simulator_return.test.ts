import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3, Matrix4 } from 'three'
import { mergeReturnSupport } from '../../support/render-continuous-walk.mjs'
import { captureViews } from '../../support/geometry-views.mjs'

const cameras = Array.from({ length: 240 }, (_, i) => ({
  position: [3 + Math.sin((i-6) * Math.PI / 90), 1.6, 7 + Math.cos((i-6) * Math.PI / 90)],
  transform: new Matrix4().identity().toArray(),
}))

test('a return sweep preserves the full tilt set and both independent 18-view checks', () => {
  for (const offset of [0, 1, 2]) {
    const level = captureViews(cameras, offset)
    const swept = captureViews(cameras, offset, '--tilt')
    const returned = captureViews(cameras, offset, '--return')
    assert.equal(level.length, 18)
    assert.equal(swept.length, offset === 2 ? 18 : 42)
    assert.equal(returned.length, offset === 2 ? 18 : 48)
    assert.deepEqual(returned.slice(0, swept.length), swept)
    assert.deepEqual(returned.slice(0, 18), level)
    for (const [index, camera] of returned.slice(42).entries()) {
      const axis = new Vector3(0,0,-1).transformDirection(new Matrix4().fromArray(camera.transform.flat()).transpose())
      const target = new Vector3(3, 1.6, 7).sub(new Vector3(...camera.position))
      assert.ok(axis.dot(target) > 0, 'the original outward sweep leaves a blind spot inside the walk')
      assert.ok(index < 3 ? axis.y < -.7 : axis.y > .7)
      assert.ok(level.some(v => v.position === camera.position), 'retain a position on this tracking path')
    }
  }
})

test('ceiling step changes only three upward inputs and keeps the matching view matrices and held-out cameras', () => {
  const original = structuredClone(cameras)
  for (const offset of [0, 1, 2]) {
    const regular = captureViews(cameras, offset, '--return')
    const stepped = captureViews(cameras, offset, '--ceiling-step')
    assert.equal(stepped.length, offset === 2 ? 18 : 48)
    assert.deepEqual(stepped.slice(0, 45), regular.slice(0, 45))
    for (const camera of stepped.slice(45)) {
      const matrix = new Matrix4().fromArray(camera.transform.flat()).transpose()
      const position = new Vector3().setFromMatrixPosition(matrix)
      assert.deepEqual(position.toArray(), camera.position)
      assert.ok(Math.abs(position.distanceTo(new Vector3(3, 1.6, 7)) - 0.5) < 1e-6)
      assert.ok(new Vector3(0, 0, -1).transformDirection(matrix).y > 0.9)
    }
  }
  assert.deepEqual(cameras, original)
})

test('floor step spends three first-pass angles only, with fresh oblique camera poses', () => {
  const original = structuredClone(cameras)
  for (const offset of [0, 1, 2]) {
    const baseline = captureViews(cameras, offset, '--ceiling-step')
    const stepped = captureViews(cameras, offset, '--floor-step')
    if (offset !== 0) {
      assert.deepEqual(stepped, baseline)
      continue
    }
    assert.equal(stepped.length, 48)
    assert.deepEqual(stepped.slice(0, 42), baseline.slice(0, 42))
    assert.deepEqual(stepped.slice(45), baseline.slice(45))
    for (const camera of stepped.slice(42, 45)) {
      const matrix = new Matrix4().fromArray(camera.transform.flat()).transpose()
      const position = new Vector3().setFromMatrixPosition(matrix)
      const inward = new Vector3(3, 1.6, 7).sub(position)
      const axis = new Vector3(0, 0, -1).transformDirection(matrix)
      assert.deepEqual(position.toArray(), camera.position)
      assert.ok(Math.abs(inward.length() - .3) < 1e-6)
      assert.ok(axis.dot(inward) > 0 && axis.y < -.95)
    }
  }
  assert.deepEqual(cameras, original)
})

test('return support preserves camera poses, genuine black and unobserved pixels', () => {
  for (const offset of [0, 1, 2]) {
    assert.deepEqual(captureViews(cameras, offset, '--return-support'), captureViews(cameras, offset, '--ceiling-step'))
  }
  const first = { rgb: Buffer.alloc(9), mask: Uint8Array.of(1, 0, 0) }
  const repair = { rgb: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]), mask: Uint8Array.of(1, 1, 0) }
  mergeReturnSupport(first, repair)
  assert.deepEqual([...first.mask], [1, 1, 0])
  assert.deepEqual([...first.rgb], [0, 0, 0, 4, 5, 6, 0, 0, 0])
  assert.throws(() => mergeReturnSupport(first, { ...repair, mask: Uint8Array.of(1) }))
})
