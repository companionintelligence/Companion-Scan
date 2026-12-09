/**
 * Where a tag placed by pointing at a photo lands (wave 25, ticket 0007): `scanMeshAlong` in
 * src/viewer/add-object-tool.ts follows a ray given in the scan's own frame through the scan's placement to the first
 * drawn mesh of that scan, and refuses anything further than 6 m from the camera.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/photo_tag_ray.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { PHOTO_TAG_MAX_M, scanMeshAlong } from '../../../src/viewer/add-object-tool.ts'

/** A 4 × 4 m wall facing +Z, centred on (0, 0, z) of its parent. */
function wall(z: number, name = 'wall'): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial())
  mesh.name = name
  mesh.position.set(0, 0, z)
  return mesh
}

const AHEAD = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }

test('the first mesh along the ray, in the scan frame, with its distance from the camera', () => {
  const root = new THREE.Group()
  root.add(wall(-3, 'near'), wall(-5, 'far'))
  const hit = scanMeshAlong(root, AHEAD)
  assert.ok(hit)
  assert.equal(hit.object.name, 'near')
  assert.ok(Math.abs(hit.distanceM - 3) < 1e-9)
  assert.deepEqual([hit.point.x, hit.point.y, hit.point.z].map((v) => Math.round(v * 1e6) / 1e6), [0, 0, -3])
})

test('nothing within 6 m is a refusal, not a guess', () => {
  assert.equal(PHOTO_TAG_MAX_M, 6)
  const root = new THREE.Group()
  root.add(wall(-7))
  assert.equal(scanMeshAlong(root, AHEAD), null)
  assert.ok(scanMeshAlong(root, AHEAD, [], 8), 'the limit is the only reason')
  // Two meshes, both past the limit: still nothing.
  const both = new THREE.Group()
  both.add(wall(-7, 'far'), wall(-9, 'further'))
  assert.equal(scanMeshAlong(both, AHEAD), null)
  assert.equal(scanMeshAlong(new THREE.Group(), AHEAD), null, 'no mesh at all')
})

test('the ray is in the scan frame: a placed scan is followed through its placement, and the hit comes back in its frame', () => {
  const root = new THREE.Group()
  root.add(wall(-2))
  root.position.set(10, 0, 4)
  root.rotation.y = Math.PI / 2
  const hit = scanMeshAlong(root, AHEAD)
  assert.ok(hit)
  assert.ok(Math.abs(hit.distanceM - 2) < 1e-9)
  assert.ok(Math.abs(hit.point.z + 2) < 1e-9 && Math.abs(hit.point.x) < 1e-9)
})

test('points, hidden meshes, measurements and the excluded (the photos\' own frustums) are passed through', () => {
  const root = new THREE.Group()
  const cloud = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -1], 3)))
  const hidden = wall(-1.5, 'hidden')
  hidden.visible = false
  const measure = wall(-2, 'measure-line')
  const frustums = new THREE.Group()
  frustums.add(wall(-2.5, 'frustum-plane'))
  root.add(cloud, hidden, measure, frustums, wall(-4, 'mesh'))
  assert.equal(scanMeshAlong(root, AHEAD, [frustums])?.object.name, 'mesh')
  assert.equal(scanMeshAlong(root, AHEAD)?.object.name, 'frustum-plane', 'only what is excluded is passed')
})

test('only the scan\'s own meshes count: another scan in front of it is not tagged through', () => {
  const scene = new THREE.Scene()
  const other = new THREE.Group()
  other.add(wall(-1, 'other scan'))
  const root = new THREE.Group()
  root.add(wall(-3, 'this scan'))
  scene.add(other, root)
  assert.equal(scanMeshAlong(root, AHEAD)?.object.name, 'this scan')
})
