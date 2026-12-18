import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { roomWithMark } from '../../../src/ar/floor-mark.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import { finishMarkReady, placeSync } from '../../../src/ui/place-sync.ts'

const pair = { landmark: { x: 1, y: -1.6, z: 1 }, headingMarker: { x: 1, y: -1.6, z: -1 } }

function rig(engine: 'arcore' | 'arkit' = 'arkit') {
  const scene = new NativeScene(engine)
  const state = { run: 'a', epoch: 4, placed: false, blocked: false, invokes: 0 }
  const tags = new Map<string, StoredDetection>()
  const floor = (y = -1.6) => scene.onPlanes({ timestamp: 44, planes: [{
    id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, y, 0], rotation: [0, 0, 0, 1],
    polygon: [-4, -4, 4, -4, 4, 4, -4, 4], ...(engine === 'arkit' ? { semantic: 'floor' } : {}),
  }] }, 4)
  const sync = placeSync({
    scene: () => scene, run: () => state.run, epoch: () => state.epoch, placed: () => state.placed,
    blocked: () => state.blocked,
    store: async (worldPos, label) => {
      const key = 'mark' + ++state.invokes
      tags.set(key, { origin: 'user', label, worldPos } as StoredDetection)
      return { key }
    },
    remove: async (key) => tags.delete(key),
    adopt: (owner, key, mark) => {
      assert.equal(owner, scene)
      assert.equal(tags.has(key), true)
      assert.deepEqual(mark.forward, { x: 0, y: 0, z: -1 })
      state.placed = true
    },
    notify: () => {},
  })
  return { scene, sync, floor, state, tags }
}
for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' startup pair becomes a saved directional mark once the measured floor arrives', async () => {
    const { scene, sync, floor, state, tags } = rig(engine)
    sync.offer(pair, 4)
    await sync.check(0)
    assert.equal(state.invokes, 0)
    floor()
    await Promise.all([sync.check(600), sync.check(620)])
    assert.equal(state.invokes, 1)
    assert.equal(finishMarkReady(scene, 4, [...tags.values()]), true)
    assert.equal(finishMarkReady(scene, 5, [...tags.values()]), false)
    const saved = roomWithMark(scene, scene.snapshot(), [...tags.values()])
    assert.equal(saved.syncAnchor?.epoch, 4)
    assert.equal(roomWithMark(scene, scene.snapshot(), [...tags.values()], 5).syncAnchor, undefined)
    assert.equal(saved.syncAnchor?.position.x, pair.landmark.x)
    tags.clear()
    state.placed = false
    await sync.check(1200)
    assert.equal(state.invokes, 1)
    assert.equal(finishMarkReady(scene, 4, []), false)
  })
}
test('unconfirmed marks above the final floor are not silently flattened onto it', async () => {
  const { sync, floor, state } = rig()
  floor(-1.731)
  sync.offer(pair, 4)
  await sync.check(0)
  assert.equal(state.invokes, 0)
})
test('replacement, tracking loss and changing walks invalidate an outstanding write', async () => {
  for (const action of ['manual', 'reset', 'walk', 'finish']) {
    const { sync, floor, state, tags } = rig()
    floor()
    sync.offer(pair, 4)
    const write = sync.check(0)
    if (action === 'manual') sync.cancel()
    if (action === 'reset') state.epoch++
    if (action === 'walk') state.run = 'other'
    if (action === 'finish') state.blocked = true
    await write
    assert.equal(state.placed, false)
    assert.equal(tags.size, 0)
  }
})
