import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, LineSegments, Matrix4, Mesh, Scene, Vector3 } from 'three'
import { panelPointToWorld } from '../../../src/ar/xr-panel-layout.ts'
import { guidePanelHit } from '../../../src/viewer/guide-ar-panel.ts'
import { fitGuideRoom, type GuideARRoom } from '../../../src/viewer/guide-ar-room.ts'
import { footprint, newItem, type Proposal } from '../../../src/viewer/guide/design.ts'
import { proposalLayer } from '../../../src/viewer/guide/proposalLayer.ts'

function proposal(): Proposal {
  const item = newItem('dishwasher', [3.3, 2])
  item.open = true
  item.width = 0.7
  return { items: [item], report: { conflicts: [], warnings: [], gap: null, front: null } }
}

test('one calibrated transform aligns every body and opened panel at original scale in all four orientations', () => {
  const marks: GuideARRoom['marks'] = [
    [2, 1],
    [5, 1],
    [3, 4],
  ]
  const frame = fitGuideRoom(
    marks,
    marks.map(([x, z]) => ({ x: z - 6, y: -1.6, z: 1 - x })),
  )!
  const scene = new Scene()
  const layer = proposalLayer(scene, 'passthrough')
  const content = scene.getObjectByName('What if · proposed layout')!
  const draft = proposal()
  for (const rotation of [0, 90, 180, 270] as const) {
    const item = draft.items[0]
    item.rotation = rotation
    const { left, right, top, bottom } = footprint(item)
    layer.replace(draft)
    assert.equal(content.visible, false)
    layer.place(frame.toXR)
    scene.updateMatrixWorld()
    assert.equal(content.visible, true)
    assert.equal(content.children.length, 1)
    const group = content.children[0]
    const body = group.children[0] as Mesh
    assert.ok(!Array.isArray(body.material) && body.material.transparent && body.material.opacity <= 0.35)
    const origin = group.getWorldPosition(new Vector3())
    assert.ok(origin.distanceTo(new Vector3(item.z - 6, -1.6, 1 - item.x)) < 1e-6)
    const box = new Box3().setFromObject(group, true)
    assert.ok(Math.abs(box.min.x - (top - 6)) < 1e-6)
    assert.ok(Math.abs(box.max.x - (bottom - 6)) < 1e-6)
    assert.ok(Math.abs(box.min.z - (1 - right)) < 1e-6)
    assert.ok(Math.abs(box.max.z - (1 - left)) < 1e-6)
    assert.ok(Math.abs(box.min.y + 1.6) < 1e-6)
    assert.ok(
      Math.abs(new Box3().setFromObject(group.children[0]).getSize(new Vector3()).y - item.height) < 1e-6,
    )
    layer.place(null)
    assert.equal(content.visible, false)
  }
  layer.dispose()
  assert.equal(scene.children.length, 0)
})

test('hiding, replacing and closing one view release just its own proposal resources', () => {
  const scene = new Scene()
  const xr = new Scene()
  const editor = proposalLayer(scene, 'editor')
  const overlay = proposalLayer(xr, 'passthrough')
  const snapshot = proposal()
  editor.replace(snapshot)
  overlay.replace(snapshot)
  const offset = new Matrix4().makeTranslation(-3, 0, -2).elements
  editor.place(offset)
  overlay.place(null)
  assert.ok(scene.children[0].visible)
  assert.equal(xr.children[0].visible, false)
  let materials = 0,
    geometries = 0
  xr.traverse((node) => {
    if (node instanceof Mesh || node instanceof LineSegments) {
      node.geometry.addEventListener('dispose', () => geometries++)
      node.material.addEventListener('dispose', () => materials++)
    }
  })
  overlay.replace()
  assert.equal(geometries, 6)
  assert.equal(materials, 6)
  overlay.place(offset)
  assert.equal(xr.children[0].visible, false)
  overlay.dispose()
  assert.equal(xr.children.length, 0)
  assert.equal(scene.children[0].children.length, 1)
  editor.dispose()
  assert.equal(scene.children.length, 0)
})

test('layout toggle, voice and anchor cleanup use distinct controller targets', () => {
  const card = { position: { x: 0, y: 0, z: -0.85 }, yaw: 0 }
  function hit(x: number, y: number, forget: boolean, layout: boolean) {
    const position = { ...panelPointToWorld(x, y, card), z: 0 }
    const ray = { position, matrix: new Matrix4().elements } as unknown as XRRigidTransform
    return guidePanelHit(ray, card, forget, layout)?.action
  }
  for (const forget of [false, true]) {
    assert.equal(hit(255, 364, forget, true), 'talk')
    assert.equal(hit(480, 364, forget, true), 'stop')
    assert.equal(hit(711, 364, forget, true), 'layout')
    assert.equal(hit(711, 364, forget, false), 'stop')
    assert.equal(hit(150, 494, forget, true), 'move')
    assert.equal(hit(730, 494, forget, true), 'exit')
  }
  assert.equal(hit(450, 494, true, true), 'forget')
})
