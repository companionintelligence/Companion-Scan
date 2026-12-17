import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { cameraOverlayLayer, scanGeometryBounds } from '../../../src/viewer/scan-geometry-bounds.ts'

function box(width: number, height: number, depth: number): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(width, height, depth))
}

test('frustums, trail, photos and guide geometry never enlarge a room, even when shown', () => {
  const root = new THREE.Group()
  root.position.set(20, 0, 5)
  const room = box(8, 3, 10)
  room.position.y = 1.5
  root.add(room)
  for (const layerType of ['cameraFrustums', 'cameraPath', 'rgbFrames', 'anchor', 'detections']) {
    const group = new THREE.Group()
    group.userData['layerType'] = layerType
    group.add(box(60, 70, 80))
    root.add(group)
  }
  root.add(new THREE.CameraHelper(new THREE.PerspectiveCamera(60, 1, .01, 500)))
  const bounds = scanGeometryBounds(root)
  assert.deepEqual(bounds.getSize(new THREE.Vector3()).toArray(), [8, 3, 10])
  assert.deepEqual(bounds.getCenter(new THREE.Vector3()).toArray(), [20, 1.5, 5])
  for (const node of root.children) node.visible = false
  assert.deepEqual(scanGeometryBounds(root, 'local').min.toArray(), [-4, 0, -5])
  assert.deepEqual(scanGeometryBounds(root).max.toArray(), [24, 3, 10])
})

test('the original detection mesh defines the bounds, independently of camera distance and stand-in assets', () => {
  const root = new THREE.Group()
  const lod = new THREE.LOD()
  const measured = box(2, 1, 4)
  lod.addLevel(measured, 8)
  lod.userData['boxExtent'] = { min: { x: -1, y: -.5, z: -2 }, max: { x: 1, y: .5, z: 2 } }
  lod.addLevel(box(12, 10, 15), 4)
  lod.addLevel(box(100, 120, 140), 0)
  lod.scale.setScalar(2)
  root.add(lod)
  assert.deepEqual(scanGeometryBounds(root).getSize(new THREE.Vector3()).toArray(), [4, 2, 8])
})

test('camera helpers use the frustum switch while an ordinary scanned camera stays geometry', () => {
  const frustum = new THREE.LineSegments()
  frustum.name = 'Camera_frustum_3'
  assert.equal(cameraOverlayLayer(frustum), 'cameraFrustums')
  assert.equal(cameraOverlayLayer(new THREE.CameraHelper(new THREE.PerspectiveCamera())), 'cameraFrustums')
  const camera = box(1, 2, 3)
  camera.name = 'Camera'
  assert.equal(cameraOverlayLayer(camera), null)
  assert.deepEqual(scanGeometryBounds(camera).getSize(new THREE.Vector3()).toArray(), [1, 2, 3])
  assert.equal(scanGeometryBounds(frustum).isEmpty(), true)
})
