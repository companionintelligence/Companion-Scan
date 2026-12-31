/**
 * RoomPlan's room in the scan's room scene (src/ar/room-plan-scene.ts), and through it in the floor plan the server draws
 * and in what Companion Memory gets. The room is written by hand in the shape the Swift writes, turned 30° in the scan's
 * frame. NOTHING HERE HAS RUN ON A DEVICE: RoomPlan's own axes and accuracy are Checklist D row 23's.
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { sceneWithRoomPlan } from '../../../src/ar/room-plan-scene.ts'
import { phoneFloorHit } from '../../../src/ar/floor-mark.ts'
import { planeNormal } from '../../../src/ar/scene-geometry.ts'
import { isSceneObjectVolume, sceneVolumeDetection } from '../../../src/scene/scene-objects.ts'
import { sceneTagMatchesLabel } from '../../../src/spatial/scene-raycast.ts'
import { readRoomPlanRoom } from '../../../src/world/room-plan.ts'
import type { RoomPlanRoom } from '../../../src/world/types.ts'
import { buildScenePlan, scenePlanSource } from '../../../server/floor_plan.ts'
import { renderFloorPlanSvg } from '../../../server/floor_plan_svg.ts'
import { floorPlanLine, memoryFloorPlan } from '../../../server/memory_floor_plan.ts'

type V3 = [number, number, number]
const TURN = Math.PI / 6
/** A point or direction of the room, turned about up. */
const turned = ([x, y, z]: V3): V3 => [x * Math.cos(TURN) + z * Math.sin(TURN), y, -x * Math.sin(TURN) + z * Math.cos(TURN)]
const matrix = (x: V3, y: V3, z: V3, at: V3): number[] => [...turned(x), 0, ...turned(y), 0, ...turned(z), 0, ...turned(at), 1]
const id = (n: number): string => `A1B2C3D4-0000-4000-8000-${String(n).padStart(12, '0')}`
const UP: V3 = [0, 1, 0]

/** A standing surface from its centre: `along` is its width, its own y is up and its own z is its normal. */
function standing(n: number, along: V3, at: V3, width: number, height: number, extra: object = {}) {
  const normal: V3 = [-along[2], 0, along[0]]
  return { id: id(n), dimensions: [width, height, 0], transform: matrix(along, UP, normal, at), confidence: 'high', ...extra }
}

/** 4 m by 3 m and 2.5 m high, its floor at -1.2: a door, an open doorway, a window, a sofa and a refrigerator. */
function sent(over: Record<string, unknown> = {}) {
  const X: V3 = [1, 0, 0]
  const Z: V3 = [0, 0, 1]
  return {
    version: 1, source: 'roomplan', roomPlanVersion: 2, osVersion: '27.3.0', capturedAt: '2026-12-30T10:00:00Z', frame: 'scan',
    walls: [
      standing(1, X, [0, 0.05, -1.5], 4, 2.5), standing(2, X, [0, 0.05, 1.5], 4, 2.5),
      standing(3, Z, [-2, 0.05, 0], 3, 2.5), standing(4, Z, [2, 0.05, 0], 3, 2.5),
    ],
    doors: [standing(5, X, [1, -0.15, -1.5], 0.9, 2.1, { isOpen: true, parentId: id(1) })],
    openings: [standing(6, X, [-1, -0.15, 1.5], 1.2, 2.1, { parentId: id(2) })],
    windows: [standing(7, Z, [-2, 0.3, 0], 1.4, 1, { parentId: id(3) })],
    floors: [{
      id: id(8), dimensions: [4, 3, 0], transform: matrix(X, [0, 0, -1], UP, [0, -1.2, 0]), confidence: 'high',
      polygonCorners: [[-2, -1.5, 0], [2, -1.5, 0], [2, 1.5, 0], [-2, 1.5, 0]],
    }],
    objects: [
      { id: id(9), category: 'sofa', dimensions: [2, 0.8, 0.9], transform: matrix(X, UP, Z, [0, -0.8, 1]), confidence: 'medium' },
      { id: id(10), category: 'refrigerator', dimensions: [0.7, 1.8, 0.7], transform: matrix(X, UP, Z, [1.6, -0.3, 0]), confidence: 'high' },
    ],
    ...over,
  }
}
function read(value: unknown): RoomPlanRoom {
  const result = readRoomPlanRoom(value)
  assert.ok('room' in result)
  assert.equal(result.dropped, 0)
  return result.room
}

const FLAT = [0, 0, 0, 1]
/** ARKit's own planes: patches of this room, its ceiling, and a wall and floor of the room next door. */
function arkit(epoch = 0): NativeScene {
  const scene = new NativeScene('arkit')
  const square = (half: number) => [-half, -half, half, -half, half, half, -half, half]
  const wall = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]
  scene.onPlanes({
    timestamp: 1,
    planes: [
      { id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', semantic: 'floor', position: [0, -1.21, 0], rotation: FLAT, polygon: square(6) },
      { id: 'patch', type: 'VERTICAL', semantic: 'wall', position: turned([0.5, 0, -1.6]), rotation: wall, polygon: square(0.4) },
      { id: 'ceiling', type: 'HORIZONTAL_DOWNWARD_FACING', semantic: 'ceiling', position: [0, 1.32, 0], rotation: [1, 0, 0, 0], polygon: square(1) },
      { id: 'next-door', type: 'VERTICAL', semantic: 'wall', position: [9, 0, 0], rotation: wall, polygon: square(1) },
      { id: 'next-floor', type: 'HORIZONTAL_UPWARD_FACING', semantic: 'floor', position: [9, -1.2, 0], rotation: FLAT, polygon: square(1) },
    ],
  } as never, epoch)
  return scene
}
const planOf = (scene: NativeScene, detections: unknown[] = []) => {
  const source = scenePlanSource(JSON.parse(JSON.stringify({ sceneGraph: scene.snapshot(), detections })) as Record<string, unknown>)
  assert.ok(source)
  return buildScenePlan(source)
}
const near = (a: number, b: number, within = 0.011) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`)

test('RoomPlan\'s walls, doors, windows, floor and furniture reach the floor plan and Companion Memory, measured', () => {
  const scene = new NativeScene('arkit')
  scene.setRoomPlan(read(sent()), 0)
  const plan = planOf(scene)
  assert.equal(plan.walls.length, 4)
  assert.deepEqual(plan.walls.map((wall) => Math.round(wall.lengthM * 100) / 100).sort(), [3, 3, 4, 4])
  near(plan.areaM2!, 12)
  near(plan.ceilingHeightM!, 2.5)
  assert.equal(plan.missingCoverage, undefined)
  assert.deepEqual(plan.openings!.map((o) => [o.kind, o.doorless ?? false, Math.round(o.widthM * 100) / 100, o.wallIndex]),
    [['door', false, 0.9, 0], ['door', true, 1.2, 1], ['window', false, 1.4, 2]])
  // The first wall is where the room has it, 30° round, with plan v = -z.
  const [x, , z] = turned([-2, 0, -1.5])
  const wall = plan.walls[0]!
  assert.ok([[wall.x1, wall.y1], [wall.x2, wall.y2]].some(([u, v]) => Math.hypot(u! - x, v! + z) < 0.01), JSON.stringify(wall))
  assert.deepEqual(plan.objects!.map((object) => object.label), ['sofa', 'refrigerator'])
  const sofa = plan.objects![0]!
  const corner = turned([-1, 0, 0.55])
  assert.ok(sofa.footprint!.some(([u, v]) => Math.hypot(u - corner[0], v + corner[2]) < 0.01), 'the sofa lies as it stands')

  const memory = memoryFloorPlan(JSON.stringify(plan))!
  assert.deepEqual([memory.unit, memory.area_m2, memory.ceiling_height_m, memory.wall_count], ['metric', 12, 2.5, 4])
  assert.deepEqual([memory.doors, memory.open_doorways, memory.windows], [1, 1, 1])
  assert.equal(floorPlanLine(memory), 'Floor plan: 12.0 m² of floor, ceiling 2.50 m high, 1 door, 1 open doorway, 1 window.')

  const svg = renderFloorPlanSvg(plan)
  assert.equal(svg.match(/class="opening-gap"/g)?.length, 3)
  assert.equal(svg.match(/class="door"/g)?.length, 1, 'an open doorway is a gap with no door in it')
  assert.equal(svg.match(/class="window"/g)?.length, 1)
})

test('the furniture becomes the scan\'s things, by what it is, with measured sizes, and a photo of it is the same thing', () => {
  const scene = new NativeScene('arkit')
  let told = 0
  scene.onChange(() => { told += 1 })
  scene.setRoomPlan(read(sent()), 0)
  assert.equal(told, 1, 'the things follow the scene')
  assert.deepEqual(scene.counts(), { planes: 8, meshes: 0, volumes: 2 })
  const { volumes } = scene.snapshot()
  assert.ok(volumes.every(isSceneObjectVolume))
  const fridge = sceneVolumeDetection(volumes[1]!, 1, 'session')
  assert.deepEqual([fridge.label, fridge.facts?.category, fridge.origin, fridge.obb?.basis], ['refrigerator', 'appliance', 'scene', 'scene-volume'])
  assert.deepEqual(fridge.obb?.size, { x: 0.7, y: 1.8, z: 0.7 })
  for (const [tag, label] of [['refrigerator', 'fridge'], ['refrigerator', 'refrigerator'], ['tv', 'television'], ['sofa', 'couch'], ['appliance', 'oven']] as const) {
    assert.ok(sceneTagMatchesLabel(tag, label), `${label} is the ${tag}`)
  }
  assert.equal(sceneTagMatchesLabel('refrigerator', 'chair'), false)
  const words = ['storage', 'washerDryer', 'bathtub', 'television', 'fireplace', 'stairs', 'dishwasher'].map((category, n) => ({
    id: id(20 + n), category, dimensions: [1, 1, 1], transform: matrix([1, 0, 0], UP, [0, 0, 1], [0, 0, 0]), confidence: 'low',
  }))
  const other = sceneWithRoomPlan(new NativeScene('arkit').snapshot(), read(sent({ objects: words })), 0).volumes
  assert.deepEqual(other.map((v) => v.semanticLabel), ['cabinet', 'washer dryer', 'tub', 'tv', 'fireplace', 'stairs', 'dishwasher'])
  assert.ok(other.every(isSceneObjectVolume), 'a fireplace and stairs are things here, not dropped as structure')
})

test('inside the room RoomPlan takes ARKit\'s place; the ceiling and the room next door stay', () => {
  const scene = arkit()
  scene.setRoomPlan(read(sent()), 0)
  const room = scene.snapshot()
  assert.deepEqual(room.planes.filter((p) => p.source === 'arkit').map((p) => p.id), ['ceiling', 'next-door', 'next-floor'])
  assert.equal(room.source, 'arkit', 'the scene is still the phone\'s, which the sync point and paired plans go by')
  near(room.floorY!, -1.2)
  near(room.ceilingY!, 1.32)
  near(planOf(scene).areaM2!, 16, 0.02)
  scene.clear()
  assert.deepEqual([scene.snapshot().planes.length, scene.snapshot().volumes.length], [0, 0], 'a new session has neither')
})

test('planes of an earlier tracking segment, in another frame, are not drawn over the measured room', () => {
  const scene = arkit(0)
  scene.setRoomPlan(read(sent()), 1)
  assert.ok(scene.snapshot().planes.every((p) => p.source === 'roomplan' && p.epoch === 1))
})

test('a reviewed sync point keeps the floor it was reviewed on', () => {
  const before = arkit().snapshot()
  const spot = { x: 1, y: -1.21, z: 0.5 }
  assert.ok(phoneFloorHit(before, 0, spot))
  const after = sceneWithRoomPlan(before, read(sent({ floors: [] })), 0, { keepFloor: true })
  assert.deepEqual(phoneFloorHit(after, 0, spot), phoneFloorHit(before, 0, spot))
  assert.equal(after.planes.filter((p) => p.source === 'roomplan' && p.semanticLabel === 'wall').length, 4)
  assert.equal(after.volumes.length, 2)
})

test('a room in no known frame, or with no standing wall, never replaces what the phone saw', () => {
  const scene = arkit()
  const before = scene.snapshot()
  scene.setRoomPlan(read(sent({ frame: 'unverified' })), 0)
  assert.deepEqual(scene.snapshot(), before)
  const lying = (sent().walls as Array<{ transform: number[] }>).map((wall) => ({ ...wall, transform: matrix([1, 0, 0], [0, 0, -1], UP, [0, 0, 0]) }))
  for (const walls of [[], lying]) {
    const only = sceneWithRoomPlan(before, read(sent({ walls })), 0)
    assert.deepEqual(only.planes, before.planes)
    assert.equal(only.volumes.length, 2)
  }
})

test('the surface says which of its axes is its normal, and a corner list in another frame is not believed', () => {
  // A floor whose own y is its normal, and one whose corners are the scan's and not its own.
  const flat = { id: id(8), confidence: 'high', dimensions: [4, 0, 3], transform: matrix([1, 0, 0], UP, [0, 0, 1], [0, -1.2, 0]) }
  const far = { ...flat, polygonCorners: [[8, 0, 8], [12, 0, 8], [12, 0, 11], [8, 0, 11]] }
  // An L: the corners are RoomPlan's, not the rectangle around them.
  const bend = { ...flat, polygonCorners: [[-2, 0, -1.5], [2, 0, -1.5], [2, 0, 0], [0, 0, 0], [0, 0, 1.5], [-2, 0, 1.5]] }
  for (const [floor, area] of [[flat, 12], [far, 12], [bend, 9]] as const) {
    const [plane] = sceneWithRoomPlan(new NativeScene('arkit').snapshot(), read(sent({ floors: [floor] })), 0).planes
      .filter((p) => p.semanticLabel === 'floor')
    near(plane!.areaM2, area)
    near(planeNormal(plane!.pose).y, 1)
    for (const [, y] of plane!.outline) near(y, -1.2)
  }
  const mirrored = { ...flat, transform: matrix([1, 0, 0], UP, [0, 0, -1], [0, -1.2, 0]) }
  const planes = sceneWithRoomPlan(new NativeScene('arkit').snapshot(), read(sent({ floors: [mirrored] })), 0)
  assert.equal(planes.planes.some((p) => p.semanticLabel === 'floor'), false, 'a transform that is not a rigid pose is left out')
  near(planes.floorY!, -1.2)
})
