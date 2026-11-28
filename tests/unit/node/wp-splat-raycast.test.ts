/**
 * Trained and 4D splat meshes are not raycast.
 *
 * The editor's pick and measure taps raycast the whole scene, and Spark's
 * ray-splat test is synchronous over every gaussian of every SplatMesh, hidden
 * ones included. The layers that create those meshes switch it off.
 *
 * Real SplatMeshes and Spark's real ray test (its WASM runs under Node); only
 * the fetch and the decode are faked.
 *
 * Run: npm run test:wave
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { SplatMesh } from '@sparkjsdev/spark'
import { fetchScanSplatLayer } from '../../../src/viewer/splat-layer.ts'
import { createSplat4DLayer } from '../../../src/viewer/splat4d-layer.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import type { LoadedSplat } from '../../../src/viewer/splat-viewer.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

let made = 0

/** One opaque gaussian at the origin, ready for Spark's ray test without a renderer. */
async function oneSplat(): Promise<LoadedSplat> {
  await SplatMesh.staticInitialized
  const mesh = new SplatMesh({
    constructSplats: (splats) => {
      splats.pushSplat(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0.5, 0.5, 0.5),
        new THREE.Quaternion(),
        1,
        new THREE.Color(1, 0, 0),
      )
    },
  })
  await mesh.initialized
  // The renderer's first update sets this; the ray test reads its splat count from it.
  mesh.context.numSplats.value = 1
  const id = `test-splat-${made++}`
  return { id, label: id, mesh }
}

/** A labelled box behind the splat, seen from +Z. */
function sceneWithBoxBehind(splat: SplatMesh) {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
  box.name = 'bed'
  box.userData = { label: 'bed', objectId: 'scan-1:bed' }
  box.position.z = -3
  const scene = new THREE.Scene()
  scene.add(box, splat)
  scene.updateMatrixWorld(true)
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
  camera.position.set(0, 0, 5)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const raycaster = new THREE.Raycaster()
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera)
  const hits = () => raycaster.intersectObjects(scene.children, true).map((hit) => hit.object)
  return { scene, camera, box, hits }
}

const manifests = async (url: string): Promise<Response> =>
  url.endsWith('.splat-train.manifest.json')
    ? Response.json({ status: 'ok', gaussianCount: 1 })
    : new Response('no', { status: 404 })

test('the probe is real: an untouched SplatMesh is hit by the ray', async () => {
  const { mesh } = await oneSplat()
  const { hits } = sceneWithBoxBehind(mesh)
  assert.ok(hits().includes(mesh))
})

test('a trained splat is returned unraycastable, and an editor pick goes through to the geometry', async () => {
  const splat = await oneSplat()
  const layer = await fetchScanSplatLayer(
    { scanId: 'scan-1', filename: 'home.glb' } as ScanManifest,
    manifests,
    (path) => path,
    { deviceClass: 'desktop', load: async () => splat },
  )
  assert.equal(layer?.loaded, splat)
  assert.equal(splat.mesh.raycastable, false)

  const { scene, camera, box, hits } = sceneWithBoxBehind(splat.mesh)
  assert.ok(!hits().includes(splat.mesh))
  const editor = new SceneEditor()
  editor.setScene(scene)
  assert.equal(editor.pick(0, 0, camera), box)
})

test('every 4D frame is unraycastable', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok', frameCount: 3, fps: 5 }))
  const frames: LoadedSplat[] = []
  let shown: LoadedSplat | null = null
  const layer = await createSplat4DLayer(
    'scan-1',
    'person.glb',
    { onFrame: (mesh) => { shown = mesh } },
    (path) => path,
    async () => {
      const frame = await oneSplat()
      frames.push(frame)
      return frame
    },
  )
  assert.ok(layer)
  assert.equal(frames.length, 3)
  assert.ok(shown)
  assert.deepEqual(frames.map((frame) => frame.mesh.raycastable), [false, false, false])
  layer.dispose()
})
