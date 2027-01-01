import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import { RoomCheckpoints } from '../../../src/capture/room-checkpoint.ts'
import { createHomeStitch } from '../../../src/capture/home-stitch.ts'
import { photoDetail, type DetailSample } from '../../../src/capture/photo-detail.ts'
import { roomArchive, roomBatches } from '../../../src/capture/room-archive.ts'
import { DetectionStore } from '../../../src/scene/store.ts'
import type { ScenePlane } from '../../../src/world/types.ts'
import { fakeScanIdb } from './support/fake-scan-idb.ts'

const pose = (x: number, z = 0) => ({ position: { x, y: 1.5, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
const planes = [
  {
    id: 'opening',
    orientation: 'vertical',
    semanticLabel: 'door',
    outline: [
      [-0.5, 0, 0],
      [0.5, 0, 0],
      [0.5, 2, 0],
      [-0.5, 2, 0],
    ],
  },
  {
    id: 'floor',
    orientation: 'horizontal',
    semanticLabel: 'floor',
    outline: [
      [-3, 0, -3],
      [3, 0, -3],
      [3, 0, 3],
      [-3, 0, 3],
    ],
  },
] as ScenePlane[]
const step = (timestampMs: number, z: number, x = 0) => ({ planes, pose: pose(x, z), epoch: 0, timestampMs })
test('a measured, unobstructed doorway advances one segment, and a manual checkpoint works without planes', () => {
  const c = new RoomCheckpoints()
  const stitch = createHomeStitch()
  for (const s of [step(0, 0.6), step(750, -0.6), step(1500, -0.65)]) {
    const doorId = c.observe(s)
    stitch.push({ ...s, doorId, room: c.room })
  }
  assert.equal(c.room, 2)
  assert.equal(stitch.report().doors.length, 1)
  c.advance(2100)
  assert.equal(c.room, 3)
  c.reset()
  assert.equal(c.room, 1)
})

test('missing floor, jamb, blocked, stationary, tracking gap and epoch changes cannot checkpoint', () => {
  for (const last of [
    step(750, -0.6, 1),
    step(750, 0.7),
    step(3500, -0.6),
    { ...step(750, -0.6), epoch: 1 },
    { ...step(750, -0.6), planes: planes.slice(0, 1) },
    { ...step(750, -0.6), points: [{ x: 0, y: 1, z: 0 }] },
  ]) {
    const c = new RoomCheckpoints()
    c.observe(step(0, 0.6))
    assert.equal(c.observe(last), undefined)
    assert.equal(c.room, 1)
  }
  const interrupted = new RoomCheckpoints()
  interrupted.observe(step(0, 0.6))
  interrupted.interrupt()
  interrupted.observe(step(750, -0.6))
  assert.equal(interrupted.room, 1)
})

function image(x = 0): DetailSample {
  let seed = 8
  const luma = Uint8Array.from(
    { length: 128 * 96 },
    () => 32 + ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 25),
  )
  return { luma, view: { pose: pose(x), epoch: 3, arRunId: 'local', scaleMode: 'native-metric' } }
}

test('the missing-detail map finds clipping and flat regions without any depth sensor', () => {
  const sample = image()
  for (const [value, problem] of [
    [2, 'dark'],
    [251, 'glare'],
    [97, 'soft'],
  ] as const) {
    for (let y = 0; y < 32; y++) sample.luma.fill(value, y * 128, y * 128 + 32)
    const detail = photoDetail(sample)
    assert.equal(detail.tiles[0], problem)
    assert.equal(detail.tiles[1], 'detail')
    assert.match(detail.advice, /Upper left/)
  }
})

test('a shifted textured view has overlap only with a lateral move in the same run and epoch', () => {
  const prev = image(),
    current = image(0.15)
  assert.equal(photoDetail(current, prev).pairs, 0, 'duplicate image')
  current.luma.copyWithin(0, 4)
  assert.equal(photoDetail(current, prev).pairs, 12)
  current.view.pose = pose(0)
  assert.equal(photoDetail(current, prev).pairs, 0)
  current.view.pose = pose(0.15)
  current.view.epoch = 4
  assert.equal(photoDetail(current, prev).pairs, 0)
  current.view.epoch = 3
  current.view.arRunId = 'other'
  assert.equal(photoDetail(current, prev).pairs, 0)
})

const jpeg = new Blob([new Uint8Array([255, 216, 255, 224, 255, 217])], { type: 'image/jpeg' })
test('retained room photos survive restart and export in capture order, separated by epoch and room', async (t) => {
  const idb = fakeScanIdb()
  Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true, writable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'indexedDB'))
  let allowed = true
  function session() {
    const s = new DetectionStore()
    s.guardHistory(
      async () => {},
      () => false,
      () => allowed,
    )
    return s
  }
  const store = session()
  await store.open()
  store.startArRun('do-not-leak')
  for (const i of [2, 1, 3, 4]) {
    await store.putCapture({
      captureIndex: i,
      blob: jpeg,
      pose: pose(i),
      timestamp: i,
      checkpoint: { room: i < 3 ? 1 : 2, epoch: i === 4 ? 1 : 0 },
    })
  }
  await store.saveSnapshot()
  const id = store.sessionId
  const again = session()
  await again.open()
  assert.ok(await again.standaloneRoom(id))
  const rows = again.localRoomPhotos(id)
  assert.equal(rows.length, 4)
  const packs = roomBatches(rows, jpeg.size * 2)
  assert.deepEqual(
    packs.map((pack) => pack.map((row) => row.captureIndex)),
    [
      [1, 2],
      [3, 4],
    ],
  )
  assert.throws(() => roomBatches(rows, jpeg.size - 1))
  const archive = await roomArchive(rows, () => allowed)
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()))
  assert.equal(Object.keys(files).length, 7)
  const json = strFromU8(files['walk-1/room-1-epoch-0/poses.json'])
  assert.deepEqual(
    JSON.parse(json).frames.map((f: { file: string }) => f.file),
    ['part-1/frame-000001.jpg', 'part-1/frame-000002.jpg'],
  )
  assert.ok(!json.includes('do-not-leak') && !json.includes(id))
  assert.ok(files['walk-1/room-2-epoch-1/part-1/frame-000004.jpg'])
  const moving = roomArchive(rows, () => allowed)
  allowed = false
  await assert.rejects(moving)
  assert.deepEqual(again.localRoomPhotos(id), [])
  assert.equal(await again.standaloneRoom(id), false)
  allowed = true
  await again.deleteSession(id)
  assert.deepEqual(again.localRoomPhotos(id), [])
})

test('an account-bound frame cannot become a device-local export', async () => {
  const store = new DetectionStore()
  store.guardHistory(
    async () => {},
    () => true,
    () => true,
  )
  store.startArRun('private')
  store.bindWalk({ server: 'https://invalid.test', subject: 'not-for-export' }, Promise.resolve(null))
  const row = await store.putCapture({
    captureIndex: 1,
    timestamp: 42,
    blob: jpeg,
    pose: pose(1),
    checkpoint: { epoch: 0, room: 1 },
  })
  assert.ok(row && !row.checkpoint)
  assert.deepEqual(store.localRoomPhotos(store.sessionId), [])
})
