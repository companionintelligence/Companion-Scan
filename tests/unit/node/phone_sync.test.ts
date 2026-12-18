import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { roomWithMark } from '../../../src/ar/floor-mark.ts'
import { readSyncAnchor } from '../../../src/shared/room-sync.ts'
import { floorDrawing, floorTarget } from '../../../src/ui/fp/floor-guide.ts'
import { mountPhoneSync, phoneFloorHit } from '../../../src/ui/phone-sync.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import type { Vec3 } from '../../../src/world/types.ts'

const polygon = [-4, -4, 4, -4, 4, 4, -4, 4]
function nativeRoom(engine: 'arcore' | 'arkit') {
  const scene = new NativeScene(engine)
  scene.onPlanes({ timestamp: 12, planes: [{
    id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.6, 0], rotation: [0, 0, 0, 1], polygon,
    ...(engine === 'arkit' ? { semantic: 'floor' } : {}),
  }] }, 3)
  return scene
}

const first = { x: 0, y: -1.59, z: 1 }
const next = { x: 2, y: -1.6, z: 1 }
function rig(engine: 'arcore' | 'arkit') {
  const scene = nativeRoom(engine)
  const tags = new Map<string, StoredDetection>()
  const messages: string[] = []
  let hit: Vec3 | null = first
  let epoch = 3
  let count = 0
  const flow = mountPhoneSync({
    scene: () => scene, run: () => 'run', epoch: () => epoch, blocked: () => null,
    sample: async (x, y) => {
      assert.deepEqual([x, y], [0.5, 0.5])
      return hit
    },
    store: async (worldPos, label) => {
      const key = String(++count)
      tags.set(key, { origin: 'user', label, worldPos } as StoredDetection)
      return { key }
    },
    hasTag: (key) => tags.has(key),
    remove: async (key) => tags.delete(key),
    hint: (text, title) => { if (text) messages.push(title + ' ' + text) },
    toast: (text) => messages.push(text),
  })
  async function tap(point: Vec3 | null) {
    hit = point
    await flow.place()
  }
  const room = () => roomWithMark(scene, scene.snapshot(), [...tags.values()])
  return { flow, tap, tags, messages, room, scene, shift: () => { epoch++ } }
}

for (const engine of ['arcore', 'arkit'] as const) {
  test(engine + ' saves a directed point in the measured floor frame beside the editable tag', async () => {
    const r = rig(engine)
    r.flow.arm()
    assert.match(r.messages.at(-1)!, /1 \/ 2 · Sync point/)
    await r.tap(first)
    assert.match(r.messages.at(-1)!, /2 \/ 2 · Direction/)
    await r.tap({ ...next, x: 0.1 })
    assert.equal(r.tags.size, 0)
    await r.tap(next)
    assert.equal(r.messages.at(-1), 'Sync point set')
    assert.equal(r.flow.placed(), true)
    const room = r.room()
    assert.deepEqual(readSyncAnchor(room.syncAnchor, room.epoch, room.floorY, [[[-4, -4], [4, -4], [4, 4], [-4, 4]]]), {
      label: 'Sync point', position: { ...first, y: -1.6 }, forward: { x: 1, y: 0, z: 0 }, epoch: 3,
    })
    r.flow.arm()
    await r.tap(next)
    r.flow.disarm()
    assert.deepEqual(r.room().syncAnchor, room.syncAnchor)
    r.flow.arm()
    await r.tap(next)
    await r.tap(first)
    assert.equal(r.tags.size, 1)
    assert.equal(r.room().syncAnchor?.forward.x, -1)
    r.tags.clear()
    assert.equal(r.room().syncAnchor, undefined)
    assert.equal(r.flow.placed(), false)
  })
}

test('only measured floor samples within the current polygon and tracking epoch qualify', () => {
  const room = nativeRoom('arkit').snapshot()
  assert.equal(phoneFloorHit(room, 2, first), null)
  assert.equal(phoneFloorHit(room, 3, { ...first, y: -0.9 }), null)
  assert.equal(phoneFloorHit(room, 3, { ...first, x: 7 }), null)
  assert.equal(phoneFloorHit({ ...room, planes: [] }, 3, first), null)
  room.planes[0]!.semanticLabel = 'table'
  assert.equal(phoneFloorHit(room, 3, first), null)
})

test('late samples after cancellation, tracking resets and misses cannot place anchors', async () => {
  const r = rig('arkit')
  r.flow.arm()
  const pending = r.tap(first)
  r.flow.disarm()
  r.flow.arm()
  await pending
  await r.tap(null)
  await r.tap(next)
  assert.equal(r.tags.size, 0)
  r.shift()
  await r.tap(first)
  assert.equal(r.tags.size, 0)
  const ready = rig('arcore')
  ready.flow.arm()
  await ready.tap(first)
  await ready.tap(next)
  ready.flow.reset()
  assert.equal(ready.room().syncAnchor, undefined)
})

const display = {
  pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } },
  intrinsics: { width: 1000, height: 1000, fx: 800, fy: 600, cx: 500, cy: 500 },
}

test('the ring follows the measured floor, blocks a reset, a short direction and foreground furniture', () => {
  const room = nativeRoom('arkit').snapshot()
  const first = { first: null, second: null, aiming: true, waiting: false }
  const target = floorTarget(display, room, 3, first)
  assert.equal(target.signal, 'ready')
  assert.equal(target.point!.y, -1.6)
  assert.equal(floorTarget(null, room, 3, first).signal, 'blocked')
  assert.equal(floorTarget(display, room, 4, first).signal, 'blocked')
  assert.equal(floorTarget(display, room, 3, { ...first, first: target.point }).signal, 'blocked')
  assert.equal(floorTarget(display, room, 3, { ...first, waiting: true }).signal, 'pending')
  const table = structuredClone(room.planes[0]!)
  table.id = 'table'
  table.pose.position.y = -0.7
  table.semanticLabel = 'table'
  const occluded = { ...room, planes: [...room.planes, table] }
  assert.equal(floorTarget(display, occluded, 3, first).signal, 'blocked')
})

test('a floor ring and arrow move on screen as the camera moves, preserving the world anchor', () => {
  const start = { x: 0, y: -1.6, z: 0 }
  const shape = floorDrawing(display, start, next)
  assert.ok(shape.origin.startsWith('M'))
  assert.ok(shape.arrow.includes('L'))
  assert.equal(Math.round(shape.first!.u), 500)
  const moved = structuredClone(display)
  moved.pose.position.x = 0.3
  assert.equal(Math.round(floorDrawing(moved, start, next).first!.u), 350)
})

test('a startup pair persists through Cancel and is replaced only after confirming a valid direction', async () => {
  const r = rig('arkit')
  r.tags.set('startup', { label: 'Sync point', origin: 'user', worldPos: first } as StoredDetection)
  r.flow.adopt(r.scene, 'startup')
  r.flow.arm()
  await r.tap(first)
  r.flow.disarm()
  assert.equal(r.flow.placed(), true)
  assert.equal(r.tags.has('startup'), true)
  r.flow.arm()
  await r.tap(first)
  await r.tap(next)
  assert.equal(r.tags.has('startup'), false)
  assert.equal(r.tags.size, 1)
})

test('a refitted floor prompts a check but never drops a previously saved tag on Cancel', async () => {
  const r = rig('arkit')
  r.flow.arm()
  await r.tap(first)
  await r.tap(next)
  assert.equal(r.flow.needsCheck(), false)
  r.scene.onPlanes({ timestamp: 15, planes: [{
    id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.45, 0],
    rotation: [0, 0, 0, 1], semantic: 'floor', polygon,
  }] }, 3)
  assert.equal(r.flow.needsCheck(), true)
  r.flow.arm()
  r.flow.disarm()
  assert.equal(r.flow.placed(), true)
  assert.equal(r.tags.size, 1)
})

for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' keeps a lost tag editable through Cancel and replaces only that tag after a new direction', async () => {
    const r = rig(engine)
    r.flow.arm()
    await r.tap(first)
    await r.tap(next)
    const oldKey = [...r.tags.keys()][0]!
    r.shift()
    r.flow.reset()
    r.flow.reset()
    r.scene.onPlanes({ timestamp: 17, planes: [{
      id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.6, 0], rotation: [0, 0, 0, 1], polygon,
    }] }, 4)
    assert.equal(r.flow.placed(), false)
    assert.equal(r.flow.preview(), null)
    assert.equal(r.room().syncAnchor, undefined)
    r.flow.arm()
    await r.tap(next)
    r.flow.disarm()
    assert.equal(r.tags.has(oldKey), true)
    assert.equal(r.flow.lost, true)
    r.flow.arm()
    await r.tap(next)
    await r.tap(first)
    assert.equal(r.tags.has(oldKey), false)
    assert.equal(r.tags.size, 1)
    assert.equal(r.room().syncAnchor?.epoch, 4)
    assert.equal(r.room().syncAnchor?.forward.x, -1)
  })
}

test('Finish returns to review once after a successful pair, cancel, or reset, never while waiting for point B', async () => {
  for (const action of ['confirm', 'cancel', 'reset']) {
    const r = rig('arkit')
    let returned = 0
    r.flow.fromFinish(() => { returned++ })
    await r.tap(first)
    assert.equal(returned, 0)
    if (action === 'confirm') await r.tap(next)
    else if (action === 'cancel') r.flow.disarm()
    else { r.shift(); r.flow.reset() }
    r.flow.disarm()
    assert.equal(returned, 1)
    assert.equal(r.flow.placed(), action === 'confirm')
  }
})

test('only two measured taps in one frame can be reused after the Place prompt opened during warmup', async () => {
  const { measuredTapEpoch } = await import('../../../src/ar/calibration-epoch.ts')
  const anchorEpoch = (a: number, b: number, c: number, d: number) =>
    measuredTapEpoch(measuredTapEpoch(a, b), measuredTapEpoch(c, d))
  assert.equal(anchorEpoch(3, 3, 3, 3), 3)
  assert.equal(anchorEpoch(0, 0, 0, 0), 0)
  assert.equal(anchorEpoch(2, 3, 3, 3), undefined)
  assert.equal(anchorEpoch(2, 2, 3, 3), undefined)
  assert.equal(anchorEpoch(2, 2, 2, 3), undefined)
  assert.equal(measuredTapEpoch(undefined, undefined), undefined)
})
