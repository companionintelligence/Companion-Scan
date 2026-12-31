/** Plan uses Spark's own world-space edit. Run its mesh update without a canvas or a GPU. */
import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import * as spark from '@sparkjsdev/spark'
import { createPlanView, PLAN_CUT_M } from '../../../src/viewer/plan-view.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { attachSparkRenderer } from '../../../src/viewer/splat-viewer.ts'

function setup() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const renderer = { clippingPlanes: [] } as unknown as THREE.WebGLRenderer
  const plan = createPlanView({ renderer: () => renderer, camera: () => camera })
  const show = (floorY: number) => plan.show(scene, [{
    root: new THREE.Group(), floorY, plan: { walls: [], floors: [], openings: [], refused: false },
  }], 5)
  const attach = () => attachSparkRenderer(renderer, scene, spark)
  const edits = () => scene.children.filter((obj) => obj instanceof spark.SplatEdit)
  const dispose = () => {
    plan.hide()
    for (const child of scene.children) if (child instanceof spark.SparkRenderer) child.dispose()
  }
  return { scene, renderer, plan, show, attach, edits, dispose }
}

test('a late splat and subsequent frames use the current Plan height, then return to 3D', async (t) => {
  const { scene, renderer, plan, show, attach, edits, dispose } = setup()
  t.after(dispose)
  show(0)
  show(0.75)
  await spark.SplatMesh.staticInitialized
  attach()
  const mesh = new spark.SplatMesh({
    constructSplats: (s) => {
      for (const y of [1, 3]) s.pushSplat(new THREE.Vector3(0, y, 0), new THREE.Vector3().setScalar(0.1),
        new THREE.Quaternion(), 1, new THREE.Color(1, 0, 0))
    },
  })
  await mesh.initialized
  t.after(() => mesh.dispose())
  scene.add(mesh)
  const update = () => {
    scene.updateMatrixWorld(true)
    mesh.update({ renderer, object: mesh, time: 0, deltaTime: 0, viewToWorld: new THREE.Matrix4(), globalEdits: edits() })
    return mesh.rgbaDisplaceEdits?.numEdits
  }
  assert.equal(update(), 1)
  const plane = edits()[0]!.children[0]
  assert.ok(plane instanceof spark.SplatEditSdf)
  assert.equal(plane.type, spark.SplatEditSdfType.PLANE)
  assert.equal(plane.opacity, 0)
  assert.equal(plane.position.y, renderer.clippingPlanes[0]!.constant)
  // Spark applies this edit on the negative side of local Z.
  assert.ok(plane.worldToLocal(new THREE.Vector3(0, 3, 0)).z < 0)
  assert.ok(plane.worldToLocal(new THREE.Vector3(0, 1, 0)).z > 0)
  assert.ok(mesh.visible, 'a splat-only floor stays visible')
  show(2)
  attach()
  assert.equal(update(), 1)
  assert.equal(plane.position.y, 2 + PLAN_CUT_M)
  assert.ok(plane.worldToLocal(new THREE.Vector3(0, 3, 0)).z > 0)
  plan.hide()
  assert.equal(update(), 0)
  assert.equal(edits().length, 0)
  assert.ok(mesh.visible)
})

test('no view mode draws the splat compositor as a surface', async (t) => {
  const { scene, attach, dispose } = setup()
  t.after(dispose)
  await spark.SplatMesh.staticInitialized
  attach()
  const compositor = scene.children.find((obj) => obj instanceof spark.SparkRenderer)!
  const own = compositor.material
  const editor = new SceneEditor()
  editor.setScene(scene)
  for (const mode of ['wireframe', 'semantic'] as const) {
    editor.setMode(mode)
    assert.equal(compositor.material, own, mode)
    assert.equal(compositor.children.length, 0, 'and no edges round its quad')
  }
})

test('leaving Plan before decode cancels the pending cut, and no floor means no cut', async (t) => {
  const { scene, plan, show, attach, edits, dispose } = setup()
  t.after(dispose)
  show(1)
  plan.hide()
  await spark.SplatMesh.staticInitialized
  attach()
  assert.equal(edits().length, 0)
  show(0)
  assert.equal(edits().length, 1)
  plan.show(scene, [], 5)
  assert.equal(edits().length, 0)
})
