import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4 } from 'three'
import { designNormal, designSurfaces, draftObj, offsetDesign } from '../../../src/viewer/fit-design.ts'

const vertices = 'v 0 0 0\nv 2 0 0\nv 2 2 0\nv 0 2 0\nv 0 0 1\n'
const draft = vertices + 'o private\nf 1 2 3\nf 1 3 4\ng other\nf 1 4 5\n'

test('a signed adjustment moves one group from the imported baseline, leaving shared vertices in place', () => {
  const surfaces = designSurfaces(draft, new Matrix4())
  const before = structuredClone(surfaces)
  const left = offsetDesign(surfaces, 0, -50)
  const right = offsetDesign(surfaces, 0, 30)
  assert.deepEqual(left[0]!.triangles[0]![0], [0, 0, -.05])
  assert.deepEqual(right[0]!.triangles[0]![0], [0, 0, .03])
  assert.deepEqual(left[1], before[1])
  assert.deepEqual(surfaces, before)
  for (const n of [-1001, 1.1, NaN, Infinity]) assert.throws(() => offsetDesign(surfaces, 0, n))
  assert.throws(() => offsetDesign(surfaces, 2, 1))
})

test('bent, parallel but separate and inconsistently wound groups refuse a preview', () => {
  for (const faces of ['f 1 4 5', 'f 1 4 3', 'v 2 0 1\nv 2 2 1\nf 5 6 7']) {
    const surfaces = designSurfaces(vertices + 'f 1 2 3\n' + faces, new Matrix4())
    assert.equal(designNormal(surfaces[0]!), null)
    assert.throws(() => offsetDesign(surfaces, 0, 10))
  }
})

test('local OBJ restores original Place axes and units without copying file metadata', () => {
  const pose = new Matrix4().makeRotationY(Math.PI / 2).setPosition(5, 6, 7)
  const surfaces = designSurfaces('mtllib private.mtl\n' + draft, pose.clone().invert())
  const output = draftObj(offsetDesign(surfaces, 0, 250), pose)
  assert.doesNotMatch(output, /private|other|mtllib/)
  const restored = designSurfaces(output, new Matrix4())
  assert.equal(restored.length, 2)
  assert.ok(Math.abs(restored[0]!.triangles[0]![0][2] - .25) < 1e-9)
  assert.ok(Math.abs(restored[1]!.triangles[0]![0][2]) < 1e-9)
})
