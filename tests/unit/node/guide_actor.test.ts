import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Box3, Group, Matrix4, Mesh, Scene, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { bindGuideActor, GuideMouth, type GuideName } from '../../../src/viewer/guide-actor.ts'
import { borrowGuide, canPlaceGuide, guideFooting, startGuideAR, type GuideARHost } from '../../../src/viewer/guide-ar.ts'
import { arKeys, guidePanelHit } from '../../../src/viewer/guide-ar-panel.ts'
import { panelPointToWorld } from '../../../src/ar/xr-panel-layout.ts'

// Exercise the shipped mesh, skeleton, morph targets and channels in Node.
// There is no image decoder here. Only material/texture references are elided.
async function readGuide(guide: GuideName) {
  const bytes = readFileSync(new URL('../../../public/guides/' + guide + '.glb', import.meta.url))
  const end = 20 + bytes.readUInt32LE(12)
  const json = JSON.parse(bytes.toString('utf8', 20, end))
  assert.match(json.asset.copyright, /Microsoft/)
  for (const item of [...json.buffers, ...json.images]) assert.equal(item.uri, undefined)
  for (const mesh of json.meshes) for (const part of mesh.primitives) delete part.material
  json.images = json.materials = json.textures = []
  const text = Buffer.from(JSON.stringify(json))
  const aligned = Buffer.alloc(Math.ceil(text.length / 4) * 4, 32)
  text.copy(aligned)
  const data = Buffer.concat([bytes.subarray(0, 20), aligned, bytes.subarray(end)])
  data.writeUInt32LE(data.length, 8)
  data.writeUInt32LE(aligned.length, 12)
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(new Uint8Array(data).buffer, '')
}

for (const guide of ['oscar', 'june', 'iris'] as const) {
  test(guide + ' stands at true scale, gestures, closes the lips and can return from AR', async () => {
    const { scene, animations } = await readGuide(guide)
    const actor = bindGuideActor(guide, scene, animations)
    const editor = new Group()
    editor.add(actor.root)
    actor.root.updateMatrixWorld(true)
    const box = new Box3().setFromObject(actor.root, true)
    assert.ok(Math.abs(box.min.y) < 0.04 && box.max.y > 1.6 && box.max.y < 1.9)
    const hand = actor.root.getObjectByName('Bip01_L_Hand')!
    const initial = hand.getWorldPosition(new Vector3())
    for (let i = 0; i < 30; i++) actor.update(i * 40, 0.04, { listening: true, thinking: false })
    assert.ok(initial.distanceTo(hand.getWorldPosition(new Vector3())) > 0.004)
    actor.root.position.set(8, 2, 5)
    actor.root.rotation.y = 0.73
    actor.root.scale.setScalar(0.2)
    const ar = new Scene()
    const restore = borrowGuide(actor.root, ar)
    assert.equal(actor.root.parent, ar)
    assert.equal(actor.root.visible, false)
    assert.equal(actor.root.scale.x, 1)
    const value = (key: string) => {
      const levels: number[] = []
      actor.root.traverse(node => {
        if (!(node instanceof Mesh)) return
        const index = node.morphTargetDictionary?.[key]
        if (index !== undefined) levels.push(node.morphTargetInfluences![index])
      })
      return Math.max(...levels)
    }
    const audio = { speech: 'A “paper” plate', rate: 1 }
    actor.update(1500, 0.04, { listening: false, thinking: false, audio })
    assert.ok(value('AA_VI_10_aa') > 0)
    actor.update(2700, 0.04, { listening: false, thinking: false, audio: { ...audio, word: 3 } })
    assert.equal(value('AA_VI_10_aa'), 0)
    assert.equal(value('AA_VI_01_PP'), 1)
    actor.update(2750, 0.04, { listening: false, thinking: true })
    assert.equal(value('AA_VI_01_PP'), 0)
    restore()
    assert.equal(actor.root.parent, editor)
    assert.equal(actor.root.visible, true)
    assert.deepEqual(actor.root.position.toArray(), [8, 2, 5])
    assert.ok(Math.abs(actor.root.rotation.y - 0.73) < 1e-6)
    assert.equal(actor.root.scale.x, 0.2)
    actor.dispose()
    actor.dispose()
    assert.equal(editor.children.length, 0)
  })
}

test('mouth follows the playback clock and falls silent during pauses or stop', () => {
  const mouth = new GuideMouth()
  let energy = 1
  let elapsed = 0.1
  const audio = { speech: 'A paper.', duration: 2, rate: 1.7, position: () => elapsed, energy: () => energy }
  assert.ok(mouth.sample(audio, 900, 'june')[10] > 0)
  elapsed = 0.76
  assert.equal(mouth.sample(audio, 7500, 'june')[1], 1)
  energy = 0
  assert.ok(mouth.sample(audio, 7600, 'june').every(v => v === 0))
  assert.ok(mouth.sample(undefined, 7700, 'june').every(v => v === 0))
})

test('placement requires a plausible floor, a safe distance and a valid current pose', () => {
  const viewer = new Matrix4().makeRotationX(-Math.PI / 4).setPosition(0, 1.6, 0).elements
  const hit = (y: number, z: number) => new Matrix4().makeTranslation(0, y, z).elements
  assert.deepEqual(guideFooting(viewer, hit(0, -2), 0)?.toArray(), [0, 0, -2])
  assert.equal(guideFooting(viewer, hit(0.8, -2), 0), null)
  assert.equal(guideFooting(viewer, hit(0, -0.3), 0), null)
  assert.equal(guideFooting(viewer, hit(NaN, -2), 0), null)
  assert.equal(guideFooting(viewer, hit(0, -9), 0), null)
  const wall = new Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0, -2)
  assert.equal(guideFooting(viewer, wall.elements, 0), null)
  assert.equal(guideFooting(viewer, undefined, undefined), null)
  assert.ok(Math.abs(guideFooting(viewer, undefined, 0)!.z + 1.6) < 1e-6)
})

test('all four headset buttons respond to a controller ray only on the front face', () => {
  const card = { position: { x: 0, y: 0, z: -0.8 }, yaw: 0 }
  for (const key of arKeys) {
    const point = panelPointToWorld(key.x + key.w / 2, key.y + key.h / 2, card)
    const ray = { position: { ...point, z: 0 }, matrix: new Matrix4().elements } as unknown as XRRigidTransform
    assert.equal(guidePanelHit(ray, card)?.action, key.action)
    const behind = { ...ray, position: { ...point, z: -1 } } as XRRigidTransform
    assert.equal(guidePanelHit(behind, card), null)
  }
})

test('AR asks only for runtime placement capabilities and never falls back to camera capture', async () => {
  const requests: Array<[string, XRSessionInit]> = []
  const previous = Object.getOwnPropertyDescriptor(navigator, 'xr')
  Object.defineProperty(navigator, 'xr', { configurable: true, value: {
    isSessionSupported: async (mode: string) => mode === 'immersive-ar',
    requestSession: async (mode: string, options: XRSessionInit) => {
      requests.push([mode, options])
      throw new Error('Access denied')
    },
  } })
  try {
    assert.equal(await canPlaceGuide(), true)
    const host = { current: () => false, overlay: {} } as GuideARHost
    await assert.rejects(() => startGuideAR(host), /unavailable/)
    assert.equal(requests.length, 0)
    host.current = () => true
    const opening = startGuideAR(host)
    // No async preparation between the button's trusted click and requestSession.
    assert.deepEqual(requests, [['immersive-ar', {
      optionalFeatures: ['hit-test', 'local-floor', 'dom-overlay'],
      domOverlay: { root: host.overlay },
    }]])
    await assert.rejects(opening, /Access denied/)
    assert.equal(requests.length, 1)
  } finally {
    if (previous) Object.defineProperty(navigator, 'xr', previous)
    else Reflect.deleteProperty(navigator, 'xr')
  }
})
