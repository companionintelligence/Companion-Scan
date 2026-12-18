import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { roomWithMark } from '../../../src/ar/floor-mark.ts'
import { readSyncAnchor } from '../../../src/shared/room-sync.ts'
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
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 } as DOMRect),
  })
  const tags = new Map<string, StoredDetection>()
  const messages: string[] = []
  let hit: Vec3 | null = first
  let epoch = 3
  let count = 0
  const flow = mountPhoneSync({
    canvas, scene: () => scene, run: () => 'run', epoch: () => epoch, blocked: () => null,
    sample: async (x, y) => {
      assert.deepEqual([x, y], [0.2, 0.7])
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
    canvas.dispatchEvent(Object.assign(new Event('touchstart'), { targetTouches: [{ clientX: 20, clientY: 70 }] }))
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch', clientX: 20, clientY: 70 }))
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const room = () => roomWithMark(scene, scene.snapshot(), [...tags.values()])
  return { flow, tap, tags, messages, room, shift: () => { epoch++ } }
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
