import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { MIN_SYNC_DISTANCE_M, roomWithMark } from '../../../src/ar/floor-mark.ts'
import { readSyncAnchor } from '../../../src/shared/room-sync.ts'
import { floorDrawing, floorRecoveryHint, floorTarget } from '../../../src/ui/fp/floor-guide.ts'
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

test('the phone guide and the saved heading agree on the headset minimum, including a rounded 55 cm', async () => {
  const r = rig('arcore')
  assert.equal(MIN_SYNC_DISTANCE_M, 0.6)
  r.flow.arm()
  await r.tap({ x: 0, y: -1.6, z: 0 })
  const target = (x: number) => floorTarget({
    ...display, pose: { ...display.pose, position: { ...display.pose.position, x } },
  }, r.scene.snapshot(), 3, r.flow.preview()!)
  assert.match(r.messages.at(-1)!, /at least 60 cm away, ideally 2 m/)
  assert.equal(target(0.55).signal, 'blocked')
  assert.match(target(0.55).label, /5 cm farther/)
  await r.tap({ x: 0.55, y: -1.6, z: 0 })
  assert.equal(r.tags.size, 0)
  assert.match(r.messages.at(-1)!, /60 cm/)
  assert.equal(target(0.60).signal, 'ready')
  await r.tap({ x: 0.60, y: -1.6, z: 0 })
  assert.equal(r.room().syncAnchor?.forward.x, 1)
})

test('Redo 1 stays in Finish, ignores an in-flight tap, and never loses the saved pair on Cancel', async () => {
  const r = rig('arkit')
  r.flow.arm()
  await r.tap(first)
  await r.tap(next)
  const original = r.room().syncAnchor
  let reviews = 0
  r.flow.fromFinish(() => { reviews++ })
  await r.tap(next)
  const pending = r.tap(null)
  r.flow.retake()
  await pending
  assert.deepEqual(r.flow.preview()?.first, next)
  r.flow.retake()
  assert.equal(r.flow.preview()?.first, null)
  assert.equal(reviews, 0)
  await r.tap({ ...first, x: 1 })
  r.flow.disarm()
  assert.equal(reviews, 1)
  assert.deepEqual(r.room().syncAnchor, original)
  assert.equal(r.tags.size, 1)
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

for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' uses only the current floor after a frame change, without a ghost table in the way', () => {
    const s = nativeRoom(engine)
    const plane = { type: 'HORIZONTAL_UPWARD_FACING' as const, rotation: [0, 0, 0, 1], polygon }
    const aiming = { first: null, second: null, aiming: true, waiting: false }
    s.onPlanes({ timestamp: 13, planes: [
      { ...plane, id: 'table', position: [0, -0.7, 0], semantic: 'table' },
      { ...plane, id: 'lower', position: [0, -1.85, 0] },
    ] }, 3)
    s.onPlanes({ timestamp: 14, planes: [{ ...plane, id: 'new', position: [0, -1.5, 0] }] }, 4)
    const current = s.snapshot()
    assert.equal(current.planes.length, 4)
    assert.equal(current.floorY, -1.5)
    assert.equal(floorTarget(display, current, 4, aiming).signal, 'ready')
    assert.equal(phoneFloorHit(current, 4, { x: 0, y: -1.5, z: 0 })?.epoch, 4)
    s.onPlanes({ timestamp: 15, planes: [{ ...plane, id: 'table', position: [0, -0.7, 0], semantic: 'table' }] }, 4)
    assert.equal(floorTarget(display, s.snapshot(), 4, aiming).signal, 'blocked')
  })
}

test('an explicit ARKit floor wins over a low fragment, and a table never establishes a floor', () => {
  const plane = { type: 'HORIZONTAL_UPWARD_FACING' as const, rotation: [0, 0, 0, 1], polygon }
  const scene = nativeRoom('arkit')
  scene.onPlanes({ timestamp: 13, planes: [{ ...plane, id: 'stray', position: [0, -1.9, 0] }] }, 3)
  assert.equal(scene.snapshot().floorY, -1.6)
  assert.equal(scene.snapshot().planes[1]!.semanticLabel, null)
  scene.onPlanes({ timestamp: 14, planes: [{ ...plane, id: 'table', position: [0, -0.8, 0], semantic: 'table' }] }, 4)
  assert.equal(scene.snapshot().floorY, null)
})

test('a map reset during startup keeps the first aim open but requires new measurements', async () => {
  const r = rig('arkit')
  let returns = 0
  r.flow.fromFinish(() => { returns++ })
  r.shift()
  r.flow.reset()
  assert.equal(returns, 0)
  assert.equal(r.flow.preview()?.aiming, true)
  await r.tap(first)
  assert.equal(r.flow.preview()?.first, null)
  r.scene.onPlanes({ timestamp: 18, planes: [{
    id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.6, 0], rotation: [0, 0, 0, 1], polygon, semantic: 'floor',
  }] }, 4)
  await r.tap(first)
  await r.tap(next)
  assert.equal(returns, 1)
  assert.equal(r.room().syncAnchor?.epoch, 4)
})

test('the floor guide explains the camera state without calling warm-up a tracking loss', () => {
  assert.match(floorRecoveryHint('INITIALIZING'), /Starting/)
  assert.match(floorRecoveryHint('LIMITED', 'RELOCALIZING'), /where you started/)
  assert.match(floorRecoveryHint('LIMITED', 'EXCESSIVE_MOTION'), /Hold still/)
  assert.match(floorRecoveryHint('LIMITED', 'INSUFFICIENT_FEATURES'), /well-lit/)
  assert.match(floorRecoveryHint('NOT_AVAILABLE'), /paused/)
  assert.match(floorRecoveryHint('NORMAL'), /fresh/)
})

test('a tiny or unclassified patch does not open the measured floor shortcut', () => {
  const s = nativeRoom('arkit')
  assert.equal(s.classifiedFloorY(3), -1.6)
  assert.equal(s.classifiedFloorY(4), null)
  const base = { id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.6, 0], rotation: [0, 0, 0, 1], polygon }
  s.onPlanes({ timestamp: 15, planes: [{ ...base, semantic: 'floor', polygon: [0,0,0,0.1,0.1,0.1] }] }, 4)
  assert.equal(s.classifiedFloorY(4), null)
  s.onPlanes({ timestamp: 16, planes: [base] }, 4)
  assert.equal(s.classifiedFloorY(4), null)
})
