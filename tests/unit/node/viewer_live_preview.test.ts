import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { LivePoints, setLivePose } from '../../../src/viewer/live-preview.ts'

function attributes(cloud: LivePoints) {
  return ['position', 'color'].map(name => cloud.geometry.getAttribute(name) as THREE.BufferAttribute)
}

test('upload only the appended xyz and colors, even across multiple batches before a paint', () => {
  const cloud = new LivePoints()
  cloud.append([1, -1, 3, 4, 2.5, 6])
  const [xyz, rgb] = attributes(cloud)
  assert.deepEqual([...rgb.array.slice(0, 6)], [0, 0, 1, 1, 0, 0])
  for (const channel of [xyz, rgb]) channel.onUploadCallback()
  cloud.append([2, 0.75, 0])
  cloud.append([6, 1, 1, 9, 1, 4])
  assert.deepEqual([...xyz.array.slice(0, 9)], [1, -1, 3, 4, 2.5, 6, 2, 0.75, 0])
  assert.deepEqual([...rgb.array.slice(6, 9)], [0.5, 1, 0.5])
  for (const channel of [xyz, rgb]) {
    assert.deepEqual(channel.updateRanges, [{ start: 6, count: 9 }])
    channel.onUploadCallback()
  }
  cloud.append([8, 1, 1])
  assert.equal(cloud.geometry.drawRange.count, 6)
  for (const channel of [xyz, rgb]) assert.deepEqual(channel.updateRanges, [{ start: 15, count: 3 }])
})

test('no full-cloud bounds rescan, no padded or stale points after reset, malformed input is skipped', () => {
  const cloud = new LivePoints()
  cloud.geometry.computeBoundingSphere = () => assert.fail('scanned every slot')
  cloud.append([1, 2, 3, 5, 2, 3, 4, 2, 3])
  const sphere = cloud.geometry.boundingSphere!
  assert.ok(sphere.containsPoint(new THREE.Vector3(5, 2, 3)))
  assert.ok(!sphere.containsPoint(new THREE.Vector3()))
  cloud.reset()
  assert.equal(cloud.geometry.drawRange.count, 0)
  assert.ok(cloud.geometry.boundingSphere!.isEmpty())
  cloud.append([NaN, 1, 1, 1, Infinity, 1, 1, 1, 1e100, 7, 8, 9, 1, 2])
  assert.equal(cloud.geometry.drawRange.count, 1)
  assert.deepEqual(cloud.geometry.boundingSphere!.center.toArray(), [7, 8, 9])
  for (const channel of attributes(cloud)) assert.deepEqual(channel.updateRanges, [{ start: 0, count: 3 }])
})

test('growing a live cloud reuses its material, releases old buffers and respects the point cap', () => {
  const cloud = new LivePoints()
  const initial = cloud.geometry
  const material = cloud.material
  let disposed = false
  initial.addEventListener('dispose', () => { disposed = true })
  cloud.append([3, 2, 1])
  cloud.append(new Array(500_000 * 3).fill(5))
  assert.ok(disposed)
  assert.equal(cloud.material, material)
  assert.equal(cloud.geometry.drawRange.count, 500_000)
  assert.equal(cloud.geometry.getAttribute('position').count, 500_000)
  assert.deepEqual([...attributes(cloud)[0].array.slice(0, 6)], [3, 2, 1, 5, 5, 5])
  assert.ok(cloud.geometry.boundingSphere!.distanceToPoint(new THREE.Vector3(3, 2, 1)) < 1e-10)
  cloud.append([9, 9, 9])
  assert.equal(cloud.geometry.drawRange.count, 500_000)
  assert.deepEqual([...attributes(cloud)[0].array.slice(-3)], [5, 5, 5])
})

test('the live camera turns as the phone turns and never applies half a bad pose', () => {
  const frustum = new THREE.Group()
  assert.ok(setLivePose(frustum, [1, 2, 3], [0, 2, 0, 0]))
  assert.deepEqual(frustum.position.toArray(), [1, 2, 3])
  assert.deepEqual(frustum.quaternion.toArray(), [0, 1, 0, 0])
  assert.ok(!setLivePose(frustum, [4, 5, 6], [0, 0, 0, 0]))
  assert.ok(!setLivePose(frustum, [4, 5, NaN], [1, 0, 0, 0]))
  assert.ok(!setLivePose(frustum, [4, 5, 6], [0, Infinity, 0, 1]))
  assert.deepEqual(frustum.position.toArray(), [1, 2, 3])
  assert.ok(setLivePose(frustum, { x: 7, y: 8, z: 9 }))
  assert.deepEqual(frustum.position.toArray(), [7, 8, 9])
  assert.deepEqual(frustum.quaternion.toArray(), [0, 1, 0, 0])
})
