import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3, Matrix4 } from 'three'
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
