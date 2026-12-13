/**
 * Where a person's move in the editor puts a tag in its scan (TAM-2, src/shared/object-move.ts), checked against three.js
 * doing what the editor does: upgradeSemanticMeshes (src/viewer/viewer.ts) puts an LOD in place of the tag's mesh, the
 * gizmo changes the LOD's local transform, and the move patch holds that (serializeTransform).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/object_move.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { composeMat4, movedEditNodeMatrix, movedTagMatrix, multiplyQuat, tagMotion } from '../../../src/shared/object-move.ts'
import { mat4Close } from '../../../src/world/mat4.ts'

const IDENTITY = new THREE.Matrix4().toArray()

/** The tag node as the exporter writes it: at its box's centre, turned as its box is (src/export/gltf.ts). */
function tagNode(): THREE.Object3D {
  const node = new THREE.Object3D()
  node.position.set(2, 0.375, -1)
  node.quaternion.setFromEuler(new THREE.Euler(0, Math.PI / 2, 0))
  node.updateMatrix()
  return node
}

/** What the gizmo does to the LOD: a turn about Y, a stretch and a slide, in the LOD's own parent's frame. */
function gizmo(lod: THREE.Object3D): number[] {
  lod.position.add(new THREE.Vector3(0.5, 0, -0.25))
  lod.quaternion.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 6, 0)))
  lod.scale.multiply(new THREE.Vector3(1.5, 1, 1))
  lod.updateMatrix()
  return lod.matrix.toArray()
}

test('composeMat4 builds the matrix THREE.Matrix4.compose does', () => {
  const position = new THREE.Vector3(1, -2, 3)
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -1.1, 0.7))
  const scale = new THREE.Vector3(0.5, 2, 1.25)
  const want = new THREE.Matrix4().compose(position, rotation, scale).toArray()
  assert.ok(mat4Close(composeMat4(position.toArray(), rotation.toArray(), scale.toArray()), want, 1e-12))
})

test('an upload\'s GLB: the editor moved the tag node itself, so its new matrix is the move', () => {
  // The LOD took the tag node's place under its parent, with its transform.
  const lod = tagNode()
  const captured = lod.matrix.toArray()
  const move = gizmo(lod)
  assert.deepEqual(movedTagMatrix({ node: captured, geometry: null }, { matrix: move }), move)
  // A move saved with only a position keeps the node's turn and scale.
  const slid = movedTagMatrix({ node: captured, geometry: null }, { position: { x: 3, y: 0.375, z: -1 } })!
  assert.ok(mat4Close(slid, [...captured.slice(0, 12), 3, 0.375, -1, 1], 1e-12))
})

test('an optimized GLB: the tag node is placed so the mesh under it sits where the editor drew it', () => {
  // The scan as the editor holds it: the tag node under a group, the hoisted mesh inside it with quantize's
  // dequantization transform (a uniform scale, measured: server/pipeline.ts output for a centred box), then the LOD in
  // that mesh's place.
  const group = new THREE.Group()
  const node = tagNode()
  group.add(node)
  const lod = new THREE.LOD()
  lod.scale.setScalar(0.8)
  lod.updateMatrix()
  node.add(lod)
  const frames = { node: node.matrix.toArray(), geometry: lod.matrix.toArray() }
  const move = gizmo(lod)
  group.updateMatrixWorld(true)
  const drawn = lod.matrixWorld.toArray()

  const moved = movedTagMatrix(frames, { matrix: move })!
  // The export's tag node with the hoisted mesh under it, unchanged.
  const exported = new THREE.Matrix4().fromArray(moved).multiply(new THREE.Matrix4().fromArray(frames.geometry)).toArray()
  assert.ok(mat4Close(exported, drawn, 1e-9), 'the exported mesh is where the editor drew it')
  // Not the move itself: that is in the tag node's frame, a slide of under a metre from its centre.
  assert.ok(!mat4Close(moved, move, 1e-3))
  // The tag node's origin, the box's centre, is where the person put the box.
  const centre = new THREE.Vector3().setFromMatrixPosition(lod.matrixWorld)
  assert.ok(Math.abs(moved[12]! - centre.x) < 1e-9 && Math.abs(moved[13]! - centre.y) < 1e-9 && Math.abs(moved[14]! - centre.z) < 1e-9)
})

test('a move with no place, or a mesh squashed flat, leaves the tag where it is', () => {
  assert.equal(movedEditNodeMatrix(IDENTITY, {}), null)
  assert.equal(movedTagMatrix({ node: IDENTITY, geometry: null }, { position: { x: Number.NaN, y: 0, z: 0 } }), null)
  const flat = composeMat4([0, 0, 0], [0, 0, 0, 1], [1, 0, 1])
  assert.equal(movedTagMatrix({ node: IDENTITY, geometry: flat }, { matrix: IDENTITY }), null)
})

test('tagMotion: what the move did, for the sidecar\'s numbers', () => {
  const lod = tagNode()
  const captured = lod.matrix.toArray()
  const before = lod.quaternion.clone()
  const move = gizmo(lod)
  const motion = tagMotion({ parent: IDENTITY, node: captured, geometry: null }, { matrix: move })!
  // A point that moves with the tag: the box's centre goes where the LOD went.
  const centre = new THREE.Vector3(2, 0.375, -1).applyMatrix4(new THREE.Matrix4().fromArray(motion.matrix))
  assert.ok(centre.distanceTo(lod.position) < 1e-9)
  // The turn added: the box's orientation then the turn is the LOD's.
  const turned = multiplyQuat(motion.turn, { x: before.x, y: before.y, z: before.z, w: before.w })
  assert.ok(Math.abs(Math.abs(new THREE.Quaternion(turned.x, turned.y, turned.z, turned.w).dot(lod.quaternion)) - 1) < 1e-9)
  // The stretch along the tag's own axes.
  assert.ok(Math.abs(motion.stretch.x - 1.5) < 1e-9 && Math.abs(motion.stretch.y - 1) < 1e-9 && Math.abs(motion.stretch.z - 1) < 1e-9)
  // A slide alone: no turn, no stretch.
  const slide = tagMotion({ parent: IDENTITY, node: captured, geometry: null }, { position: { x: 2.5, y: 0.375, z: -1 } })!
  assert.ok(mat4Close(slide.matrix, composeMat4([0.5, 0, 0], [0, 0, 0, 1], [1, 1, 1]), 1e-12))
  assert.ok(Math.abs(slide.turn.w) > 1 - 1e-12)
  assert.deepEqual(slide.stretch, { x: 1, y: 1, z: 1 })
})
