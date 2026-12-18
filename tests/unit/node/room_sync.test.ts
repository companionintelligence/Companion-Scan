import test from 'node:test'
import assert from 'node:assert/strict'
import { fitRooms, readSyncAnchor, placePoint, type SyncAnchor } from '../../../src/shared/room-sync.ts'
import { combinePoints, combinedLayers } from '../../../src/viewer/walk-fusion.ts'
import * as THREE from 'three'
import type { FloorPlanFile } from '../../../src/world/types.ts'
const anchor: SyncAnchor = {
  label: 'Sync point',
  epoch: 2,
  position: { x: 0.5, y: 0, z: -1 },
  forward: { x: 1, y: 0, z: 0 },
}
type Pair = [number, number]
const rect: Pair[] = [
  [0, 0],
  [5, 0],
  [5, 3],
  [0, 3],
]
function map(polygon: Pair[], mark?: SyncAnchor, floor = 0): FloorPlanFile {
  const walls = polygon.map(([x1, y1], i) => {
    const [x2, y2] = polygon[(i + 1) % polygon.length]!
    return { x1, y1, x2, y2, lengthM: Math.hypot(x2 - x1, y2 - y1) }
  })
  return {
    schemaVersion: 1,
    tool: 'scene-planes',
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    floorZ: floor,
    ceilingZ: floor + 3,
    ceilingHeightM: 3,
    wallCount: walls.length,
    disclaimer: 'test',
    walls,
    rooms: [{ polygon, areaM2: 15, method: 'scene-plane' }],
    areaM2: 15,
    perimeterM: 16,
    syncAnchor: mark,
  }
}
test('a sync mark cannot smuggle extra fields or cross a floor or tracking reset', () => {
  const floors: Pair[][] = [rect.map(([x, v]) => [x, -v])]
  assert.deepEqual(readSyncAnchor({ ...anchor, serial: 'redact' }, 2, 0, floors), anchor)
  for (const patch of [
    { epoch: 1 },
    { label: 'desk' },
    { forward: { x: 0, y: 1, z: 0 } },
    { position: { x: 10, y: 0, z: -1 } },
    { position: { x: 0, y: 1, z: 0 } },
  ])
    assert.equal(readSyncAnchor({ ...anchor, ...patch }, 2, 0, floors), undefined)
})
test('a rectangle is ambiguous until both walks agree on a directed floor mark', () => {
  const base = map(rect, anchor)
  assert.equal(fitRooms(map(rect), map(rect)), null)
  assert.equal(fitRooms(base, map(rect)), null)
  const moving = map(
    rect.map(([x, v]) => [v + 2, 5 - x]),
    { ...anchor, epoch: 7, position: { x: 3, y: 1, z: -4.5 }, forward: { x: 0, y: 0, z: 1 } },
    1,
  )
  const fit = fitRooms(base, moving)!
  assert.ok(fit && fit.errorM < 1e-8)
  const p = placePoint(fit, { x: 5, y: 1, z: 0 })
  assert.ok(Math.hypot(p.x - 5, p.z + 3, p.y) < 1e-7)
  assert.equal(fitRooms(base, { ...moving, units: 'unknown' as never }), null)
  assert.equal(fitRooms(base, { ...moving, ceilingHeightM: 5 }), null)
  assert.equal(
    fitRooms(base, { ...moving, syncAnchor: { ...moving.syncAnchor!, forward: anchor.forward } }),
    null,
  )
})
test('unequal legs determine a unique turn, missing walls fail closed', () => {
  const L: Pair[] = [
    [0, 0],
    [5, 0],
    [5, 1],
    [2, 1],
    [2, 3],
    [0, 3],
  ]
  const b = map(L.map(([x, v]) => [v + 2, 5 - x]).reverse())
  assert.equal(fitRooms(map(L), b)?.method, 'floor and walls')
  assert.equal(fitRooms(map(L), { ...b, walls: b.walls.slice(1) }), null)
})
test('one exportable model, no double density or original pose changes', () => {
  function cloud(arr: number[]) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3))
    g.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(
        arr.map(() => 1),
        3,
      ),
    )
    return new THREE.Points(g)
  }
  const a = cloud([0, 0, 0, 1, 0, 1]),
    b = cloud([1, 0, 0, 2, 0, 0])
  const depth = cloud([8, 0, 0])
  depth.userData.type = 'lidar_depth_points'
  b.add(depth)
  const out = combinePoints(a, b, { yaw: 0, x: -1, y: 0, z: 0, errorM: 0, method: 'sync point' }, anchor)
  assert.equal(out.geometry.attributes.position!.count, 3)
  assert.equal(out.children[0]?.name, 'Sync point')
  assert.equal(b.geometry.attributes.position!.getX(0), 1)
})

test('measured walls correct a small pinch error without accepting an unrelated mark', () => {
  const base = map(rect, anchor)
  function drift(angle: number, offset: number) {
    return map(rect, {
      ...anchor,
      position: { ...anchor.position, x: anchor.position.x + offset },
      forward: { x: Math.cos(angle), y: 0, z: Math.sin(angle) },
    })
  }
  const fit = fitRooms(base, drift(0.06, 0.02))
  assert.equal(fit?.method, 'sync point')
  assert.ok(fit?.refinedByWalls)
  assert.ok(fit.errorM < 1e-7)
  assert.ok(Math.abs(fit.x) < 1e-7 && Math.cos(fit.yaw) > 0.99999)
  assert.equal(fitRooms(base, drift(0, 0.6)), null)
  assert.equal(fitRooms(base, drift(0.17, 0)), null)
  assert.equal(fitRooms(base, { ...drift(0.06, 0.02), walls: base.walls.slice(1) }), null)
  assert.equal(fitRooms(base, drift(0, 0))?.refinedByWalls, undefined)
})

test('a partial native floor needs both marks and independent matching wall spans in either order', () => {
  const quest = { ...map(rect, anchor), source: 'meta-openxr' as const }
  // x' = z + 1, z' = -x + 1, floor offset = 1
  const phoneAnchor = { ...anchor, position: { x: 2, y: -1, z: -0.5 }, forward: { x: 0, y: 0, z: 1 } }
  const patch = map(
    [
      [1, 1],
      [3, 1],
      [3, -1],
      [1, -1],
    ],
    phoneAnchor,
    -1,
  )
  const walls = [patch.walls[0]!, patch.walls[3]!]
  const phone = { ...patch, source: 'arkit' as const, walls, wallCount: 2, areaM2: 4 }
  const fit = fitRooms(quest, phone)
  const back = fitRooms(phone, quest)
  assert.ok(fit?.partial && back?.partial)
  const pt = placePoint(fit, { x: 1, y: -1, z: 0 })
  assert.ok(Math.hypot(pt.x - 1, pt.y, pt.z) < 1e-6)
  const other = placePoint(back, pt)
  assert.ok(Math.hypot(other.x - 1, other.y + 1, other.z) < 1e-6)
  for (const change of [
    { syncAnchor: undefined },
    { source: 'webxr' as const },
    { ceilingHeightM: 5 },
    { walls: [walls[0]!, walls[0]!] },
    { walls: [walls[0]!, patch.walls[1]!] },
    { rooms: [...phone.rooms, map(rect).rooms[0]!] },
    { syncAnchor: { ...phoneAnchor, forward: { x: 0, y: 0, z: -1 } } },
  ])
    assert.equal(fitRooms(quest, { ...phone, ...change }), null)
})

test('combined export snapshots the visible surface without moving either source or exposing hidden depth', () => {
  const base = new THREE.Group()
  const surface = new THREE.Mesh(new THREE.BoxGeometry())
  const hidden = new THREE.Points()
  hidden.visible = false
  const camera = new THREE.PerspectiveCamera()
  base.add(surface, hidden, camera)
  const points = new THREE.Points()
  const model = combinedLayers(points, base)
  base.visible = false
  const types: string[] = []
  model.traverseVisible((o) => types.push(o.type))
  assert.deepEqual(types, ['Group', 'Points', 'Group', 'Mesh'])
  assert.equal(points.parent, null)
  assert.equal(surface.parent, base)
  assert.equal(camera.visible, true)
  assert.equal(combinedLayers(points).children.length, 1)
})
