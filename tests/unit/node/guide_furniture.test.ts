import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  auditLayout,
  defaults,
  footprint,
  newDesign,
  newItem,
  type DesignItem,
} from '../../../src/viewer/guide/design.ts'
import { furniture, releaseFurniture } from '../../../src/viewer/guide/furniture.ts'
import { furnitureFile } from '../../../src/viewer/guide/furniture-file.ts'
import { proposalLayer } from '../../../src/viewer/guide/proposalLayer.ts'

for (const kind of Object.keys(defaults) as DesignItem['kind'][]) {
  test(kind + ' stays inside the audited footprint with an independent floor pivot', () => {
    const item = newItem(kind, [1.7, -0.35])
    for (const rotation of [0, 90, 180, 270] as const) {
      item.rotation = rotation
      for (const open of [false, true]) {
        item.open = open
        item.projection = 0.53
        const group = furniture(item, 0)
        const box = new THREE.Box3().setFromObject(group, true)
        const { left, right, top, bottom } = footprint(item)
        const epsilon = 0.000001
        assert.equal(group.position.y, 0)
        assert.ok(Math.abs(box.min.x - left) < epsilon && Math.abs(box.max.x - right) < epsilon)
        assert.ok(Math.abs(box.min.z - top) < epsilon && Math.abs(box.max.z - bottom) < epsilon)
        assert.ok(Math.abs(box.min.y) < epsilon && Math.abs(box.max.y - item.height) < epsilon)
        const panel = group.children.find((part) => part.userData.role === 'proposed clearance envelope')
        assert.equal(!!panel, open)
        if (panel) {
          const reach = new THREE.Box3().setFromObject(panel, true)
          const error =
            rotation === 90
              ? reach.max.x - right
              : rotation === 180
                ? reach.min.z - top
                : rotation === 270
                  ? reach.min.x - left
                  : reach.max.z - bottom
          assert.ok(Math.abs(error) < epsilon)
        }
        releaseFurniture(group)
      }
    }
  })
}

test('exporting an empty, unvalidated or metadata-bearing layout is refused', async () => {
  await assert.rejects(furnitureFile([]))
  const chair = newItem('chair', [1.7, 0])
  await assert.rejects(furnitureFile([chair, { ...chair }]))
  await assert.rejects(furnitureFile([{ ...chair, width: NaN }]))
  await assert.rejects(furnitureFile([Object.assign(chair, { scope: 'private' })]))
})

test('proposals are disposable and hidden until placed, with a bounded number of draws per item', () => {
  const scene = new THREE.Scene()
  const draft = newDesign()
  const items = draft.layouts[0].items
  items.push({ ...newItem('island', [0, 0]), width: 6 })
  const report = auditLayout(draft, {
    outlines: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
    walls: [],
    openings: [],
  })
  for (const view of ['editor', 'passthrough'] as const) {
    const layer = proposalLayer(scene, view)
    const root = scene.children[0]
    layer.replace({ items, report, furnished: true })
    assert.equal(root.visible, false)
    layer.place(new THREE.Matrix4().makeTranslation(1, 2, 3).elements)
    assert.equal(root.visible, true)
    assert.equal(root.matrix.elements[14], 3)
    const parts = root.children[0].children
    assert.ok(parts.some((p) => p instanceof THREE.LineSegments))
    const meshes = parts.filter((p): p is THREE.Mesh => p instanceof THREE.Mesh)
    assert.ok(meshes.length > 0 && meshes.length <= 4)
    let dispose = 0
    for (const mesh of meshes) {
      mesh.geometry.addEventListener('dispose', () => dispose++)
      assert.equal(mesh.material.transparent, view === 'passthrough')
      assert.equal(mesh.castShadow, view === 'editor')
    }
    layer.place(null)
    assert.equal(root.visible, false)
    layer.replace()
    assert.equal(dispose, meshes.length)
    layer.dispose()
    assert.equal(scene.children.length, 0)
  }
})
