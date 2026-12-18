/**
 * The header, upload receipt, persisted sidecar and generated floor plan must describe
 * the same reviewed frame, even when tracking changes while the last photo is read.
 * Run `node --test tests/unit/node/phone_sync_roundtrip.test.ts` from the repository.
 * Synthetic planes and the Kotlin Quest fixture only. No headset, credentials or GPU.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { startServer, type RunningServer } from '../server/server_core_harness.ts'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { ScanFrameEpochLog } from '../../../src/ar/frame-epoch.ts'
import { reviewPhoneSync } from '../../../src/ar/floor-mark.ts'
import { exportToGLB } from '../../../src/export/gltf.ts'
import { manualTagDetection } from '../../../src/scene/manual-tag.ts'
import { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import { fitRooms, placePoint } from '../../../src/shared/room-sync.ts'
import { mountPhoneSync } from '../../../src/ui/phone-sync.ts'
import type { FloorPlanFile } from '../../../src/world/types.ts'

async function readPlan(server: RunningServer, stem: string): Promise<FloorPlanFile> {
  const until = Date.now() + 30_000
  while (Date.now() < until) {
    const response = await server.get('/scans/' + stem + '.floor-plan.json')
    if (response.status === 200) return response.json<FloorPlanFile>()
    assert.equal(response.status, 404)
    await wait(100)
  }
  assert.fail('The floor plan job did not finish')
}

async function questPlan(server: RunningServer) {
  const { meta, finalize } = JSON.parse(await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))
  const session = await server.post('/sessions', {})
  assert.equal(session.status, 201)
  const { sessionId } = session.json<{ sessionId: string }>()
  const body = new FormData()
  body.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'fixture.jpg')
  body.append('meta', JSON.stringify(meta))
  assert.equal((await server.request('POST', '/sessions/' + sessionId + '/keyframes', { body })).status, 200)
  finalize.room.syncAnchor = {
    label: 'Sync point', epoch: 7, position: { x: 0.5, y: 0, z: -0.5 }, forward: { x: 1, y: 0, z: 0 },
  }
  const saved = await server.post('/sessions/' + sessionId + '/finalize', finalize)
  assert.equal(saved.status, 200)
  assert.equal(saved.json<{ syncPointStatus: string }>().syncPointStatus, 'saved')
  const plan = await readPlan(server, sessionId)
  assert.deepEqual(plan.syncAnchor, finalize.room.syncAnchor)
  return plan
}

// The Quest fixture is 4 by 3 m. The phone's axes are rotated 90° and its origin is above the floor.
async function savePhone(engine: 'arkit' | 'arcore') {
  const scene = new NativeScene(engine)
  const epochs = new ScanFrameEpochLog()
  let epoch = 1
  epochs.attach({ getFrameEpoch: () => epoch })
  const plane = (id: string, position: number[], rotation: number[], w: number, h: number) => ({
    id, type: id === 'floor' ? 'HORIZONTAL_UPWARD_FACING' : 'VERTICAL', position, rotation,
    polygon: [-w, -h, w, -h, w, h, -w, h],
    ...(engine === 'arkit' ? { semantic: id === 'floor' ? 'floor' : 'wall' } : {}),
  })
  const s = Math.SQRT1_2
  const measure = (y: number) => scene.onPlanes({ timestamp: epoch, planes: [
    plane('floor', [1.2, y, -0.4], [0, 0, 0, 1], 1.5, 2),
    ...[-1, 1].flatMap(n => [
      plane('A' + n, [1.2, y + 1.25, -0.4 + 2 * n], [s, 0, 0, s], 1.5, 1.25),
      plane('B' + n, [1.2 + 1.5 * n, y + 1.25, -0.4], [0, 0, s, s], 1.25, 2),
    ]),
  ] }, epoch)
  measure(-1.6)
  const tags = new Map<string, StoredDetection>()
  const store = { sessionId: 'local', serverSessionOfThisRun: null, currentRunDetections: () => tags }
  const spots = [-1.9, 0.1]
  const flow = mountPhoneSync({
    scene: () => scene, run: () => 'walk', epoch: () => epoch, blocked: () => null,
    sample: async () => ({ x: 0.2, y: -1.6, z: spots.shift()! }),
    store: async (worldPos, label) => {
      const tag = manualTagDetection({ worldPos, label, now: 123, sessionId: store.sessionId })!
      tags.set('point', { ...tag, arRunId: 'walk' })
      return { key: 'point' }
    },
    hasTag: key => tags.has(key), remove: async key => tags.delete(key), hint() {}, toast() {},
  })
  flow.arm()
  await flow.place()
  await flow.place()
  const pointCloud = new PointCloud()
  const reviewedSync = reviewPhoneSync(scene, epochs.snapshot(pointCloud), tags, flow.key)
  assert.ok(reviewedSync)
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    epoch++
    flow.reset()
    measure(-2.05)
  }
  assert.equal(flow.lost, true)
  assert.equal(epochs.currentEpoch, 5)
  const result = await exportToGLB({
    store, pointCloud, poseHistory: [], reviewedSync, frameEpochs: epochs.snapshot(pointCloud), sceneGraph: scene,
  }, { download: false, upload: true })
  assert.equal(result.upload, 'uploaded')
  assert.equal(result.syncPointStatus, 'saved')
  assert.ok(result.uploadedFilename)
  return { stem: result.uploadedFilename.slice(0, -4), mark: reviewedSync.mark }
}

test('the editor fits the reviewed phone floor to a marked Quest plan after four tracking resets during Finish', async (t) => {
  const server = await startServer({ LISTEN_HOST: '127.0.0.1' })
  t.after(() => server.stop())
  const reference = await questPlan(server)
  const originalReader = globalThis.FileReader
  class Reader {
    result: ArrayBuffer | null = null
    onloadend?: () => void
    async readAsArrayBuffer(blob: Blob) { this.result = await blob.arrayBuffer(); this.onloadend?.() }
  }
  Reflect.set(globalThis, 'FileReader', Reader)
  t.after(() => { Reflect.set(globalThis, 'FileReader', originalReader) })
  const fetch = globalThis.fetch
  const base = 'http://127.0.0.1:' + server.port
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    assert.ok(url === '/upload-scan' || url.startsWith(base + '/'))
    return fetch(new URL(url, base), { ...init, redirect: 'error' })
  })
  for (const engine of ['arkit', 'arcore'] as const) {
    const { stem, mark } = await savePhone(engine)
    const file = server.scansDir + '/' + stem
    const side = JSON.parse(await readFile(file + '.json', 'utf8'))
    assert.equal(side.frameEpochs.currentEpoch, 1)
    assert.equal(side.sceneGraph.epoch, 1)
    assert.deepEqual(side.sceneGraph.syncAnchor, mark)
    const glb = await readFile(file + '.glb')
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString())
    assert.equal(gltf.scenes[0].extras.frameEpochs.currentEpoch, 1)
    assert.deepEqual(gltf.scenes[0].extras.syncAnchor, mark)
    const moving = await readPlan(server, stem)
    assert.deepEqual(moving.syncAnchor, mark)
    assert.equal(moving.areaM2, 12)
    assert.equal(moving.wallCount, 4)
    const fit = fitRooms(reference, moving)
    assert.ok(fit)
    assert.equal(fit.method, 'sync point')
    assert.ok(Math.abs(fit.yaw - Math.PI / 2) < 1e-5)
    const actual = placePoint(fit, mark.position), expected = reference.syncAnchor!.position
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z) < 1e-5)
    assert.ok(fit.errorM < 0.001)
  }
})
