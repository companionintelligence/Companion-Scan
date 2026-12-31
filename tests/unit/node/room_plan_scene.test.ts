/**
 * RoomPlan's room in the scan's room scene (src/ar/room-plan-scene.ts), and through it in the floor plan the server draws,
 * on the Room page and in what Companion Memory gets. The room is written by hand in the shape the Swift writes, turned 30°
 * in the scan's frame. NOTHING HERE HAS RUN ON A DEVICE: RoomPlan's own axes and accuracy are Checklist D row 23's.
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { sceneWithRoomPlan } from '../../../src/ar/room-plan-scene.ts'
import { phoneFloorHit } from '../../../src/ar/floor-mark.ts'
import { planeNormal } from '../../../src/ar/scene-geometry.ts'
import { volumesStillInScan } from '../../../src/export/gltf.ts'
import { isSceneObjectVolume, sceneVolumeDetection, startSceneObjectSync } from '../../../src/scene/scene-objects.ts'
import { DetectionStore } from '../../../src/scene/store.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import { planRoom, roomFloorOf, roomShapeOf } from '../../../src/project/room-plan.ts'
import { sceneTagMatchesLabel } from '../../../src/spatial/scene-raycast.ts'
import { planCaptionOf } from '../../../src/ui/fp/room-copy.ts'
import { readFloorPlanFile } from '../../../src/viewer/schematic-map.ts'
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
      { id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', semantic: 'floor', position: [0, -1.21, 0], rotation: FLAT, polygon: square(2) },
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

/** What a photo of the walk found at `at`, under a key and an id of its own. */
function photographed(label: string, at: V3): [string, WorldDetection] {
  const [x, y, z] = at
  const seen = { label, confidence: 0.8, description: '', bbox: [0.2, 0.2, 0.8, 0.8] as [number, number, number, number], worldPos: { x, y, z }, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1 }
  return [`${label}:${at}`, {
    ...seen, detectionId: `det-${label}-${at}`, observations: [{ ...seen, observationId: `obs-${label}-${at}`, sessionId: 's' }],
    lastSeenAt: 1, aiLabel: label, labelSource: 'vision', origin: 'vision', placement: 'hit-test',
  }]
}
/** A piece of furniture as RoomPlan sends it, square to the scan's axes. */
const piece = (n: number, category: string, at: V3, dimensions: V3 = [1, 1, 1]) =>
  ({ id: id(n), category, dimensions, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1], confidence: 'high' })

/**
 * The scan as it is saved: what the photos found, less what the person `removed` before Save room, and then RoomPlan's
 * `objects`, followed as src/main.ts follows them. Each thing as its label and the volume it is, and the plan's labels.
 */
async function saved(photos: Array<[string, WorldDetection]>, objects: object[], removed: string[] = []) {
  const store = new DetectionStore()
  store.startArRun('run')
  const scene = new NativeScene('arkit')
  const sync = startSceneObjectSync(store, scene, { schedule: () => {} })
  await store.upsert(new Map(photos), new Map())
  for (const key of removed) assert.equal(await store.removeDetection(key), true, key)
  scene.setRoomPlan(read(sent({ objects })), 0)
  await sync.syncNow()
  await sync.syncNow()
  sync.stop()
  const things = [...store.currentRunDetections().values()]
  const source = scenePlanSource(JSON.parse(JSON.stringify({ sceneGraph: volumesStillInScan(scene.snapshot(), things), detections: things })) as Record<string, unknown>)
  return {
    things: things.map((thing) => [thing.label, thing.sceneObjectId ?? null]).sort(),
    plan: buildScenePlan(source!).objects!.map((object) => object.label).sort(),
  }
}
const volumeId = (n: number) => `roomplan-${id(n).toLowerCase()}`

test('what a photo named and RoomPlan measured is one thing, and one piece of the plan, also where each has its own word for it', async () => {
  for (const [category, word] of [
    ['sofa', 'sofa'], ['table', 'desk'], ['storage', 'bookshelf'], ['storage', 'shelf'], ['storage', 'wardrobe'], ['storage', 'dresser'],
    ['television', 'monitor'], ['refrigerator', 'fridge'], ['bathtub', 'bathtub'], ['washerDryer', 'washing machine'],
  ] as const) {
    assert.deepEqual(await saved([photographed(word, [0.1, 0, 0.1])], [piece(30, category, [0, 0, 0])]),
      { things: [[word, volumeId(30)]], plan: [word] }, `a ${word} and RoomPlan's ${category}`)
  }
  // The person put the model's word right before Save room.
  const [key, chair] = photographed('chair', [0.1, 0, 0.1])
  assert.deepEqual(await saved([[key, { ...chair, label: 'sofa', labelSource: 'user' }]], [piece(30, 'sofa', [0, 0, 0])]),
    { things: [['sofa', volumeId(30)]], plan: ['sofa'] }, 'a chair renamed to sofa')
  assert.deepEqual((await saved([[key, { ...chair, label: 'sofa', labelSource: 'user' }]],
    [piece(30, 'chair', [0.2, 0, 0.2]), piece(31, 'sofa', [0, 0, 0])])).things,
  [['chair', volumeId(30)], ['sofa', volumeId(31)]], 'it is the sofa, also with a chair closer by')
  // Another kind at that place is another thing, and so is the same kind elsewhere.
  assert.deepEqual((await saved([photographed('lamp', [0, 0, 0])], [piece(30, 'table', [0, 0, 0])])).things, [['lamp', null], ['table', volumeId(30)]])
  assert.deepEqual((await saved([photographed('desk', [3, 0, 0])], [piece(30, 'table', [0, 0, 0])])).things, [['desk', null], ['table', volumeId(30)]])
})

test('of two pieces that touch, a photo is the one with its own word, and then the nearer one', async () => {
  // The top of the oven's door, 5 cm under the stove.
  const range = [piece(30, 'stove', [0, 0.9, 0], [0.6, 0.1, 0.6]), piece(31, 'oven', [0, 0.5, 0], [0.6, 0.7, 0.6])]
  assert.deepEqual((await saved([photographed('oven', [0, 0.8, 0.3])], range)).things, [['oven', volumeId(31)], ['stove', volumeId(30)]])
  const row = [piece(30, 'storage', [1, 0, 0]), piece(31, 'storage', [0, 0, 0])]
  assert.deepEqual((await saved([photographed('bookshelf', [0.4, 0, 0])], row)).things, [['bookshelf', volumeId(31)], ['cabinet', volumeId(30)]])
})

test('a thing the person removed does not come back as RoomPlan\'s furniture, on the list or on the plan', async () => {
  const [key, sofa] = photographed('couch', [0.1, 0, 0.1])
  assert.deepEqual(await saved([[key, sofa]], [piece(30, 'sofa', [0, 0, 0])], [key]), { things: [], plan: [] })
  // Only that one: a sofa across the room and a table at that place are other things.
  assert.deepEqual((await saved([[key, sofa]], [piece(30, 'sofa', [3, 0, 0]), piece(31, 'table', [0, 0, 0])], [key])).things,
    [['sofa', volumeId(30)], ['table', volumeId(31)]])
  // One chair of two that touch.
  const [gone, chair] = photographed('chair', [0.2, 0, 0])
  assert.deepEqual((await saved([[gone, chair]], [piece(30, 'chair', [0.5, 0, 0], [0.5, 1, 0.5]), piece(31, 'chair', [0, 0, 0], [0.5, 1, 0.5])], [gone])).things,
    [['chair', volumeId(30)]])
  // A tag they placed and took back says that the tag was wrong, not that no sofa stands there.
  assert.deepEqual(await saved([[key, { ...sofa, origin: 'user', labelSource: 'user' }]], [piece(30, 'sofa', [0, 0, 0])], [key]),
    { things: [['sofa', volumeId(30)]], plan: ['sofa'] })
  // The sofa was on the list twice, and the person removed one of them.
  assert.deepEqual((await saved([[key, sofa], photographed('sofa', [0.7, 0, 0])], [piece(30, 'sofa', [0, 0, 0], [2, 1, 1])], [key])).things,
    [['sofa', volumeId(30)]])
})

test('a thing removed from an earlier scan says nothing about this room', async () => {
  const store = new DetectionStore()
  store.startArRun('earlier')
  const [key, sofa] = photographed('sofa', [0, 0, 0])
  await store.upsert(new Map([[key, sofa]]), new Map())
  store.startArRun('run')
  const scene = new NativeScene('arkit')
  const sync = startSceneObjectSync(store, scene, { schedule: () => {} })
  assert.equal(await store.removeDetection(key), true)
  scene.setRoomPlan(read(sent({ objects: [piece(30, 'sofa', [0, 0, 0])] })), 0)
  await sync.syncNow()
  sync.stop()
  assert.deepEqual([...store.currentRunDetections().values()].map((thing) => thing.label), ['sofa'])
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

/** ARKit's floors, each [x, z, width, depth] and flat, as the phone alone would have them. */
function floorsOnly(floors: Array<[number, number, number, number]>, extra: object[] = []): NativeScene {
  const scene = new NativeScene('arkit')
  scene.onPlanes({
    timestamp: 1,
    planes: [...floors.map(([x, z, w, d], n) => ({
      id: `floor-${n}`, type: 'HORIZONTAL_UPWARD_FACING', semantic: 'floor', position: [x, -1.21, z], rotation: FLAT,
      polygon: [-w / 2, -d / 2, w / 2, -d / 2, w / 2, d / 2, -w / 2, d / 2],
    })), ...extra],
  } as never, 0)
  return scene
}

test('a phone\'s floor that lies under other rooms too stays whole: RoomPlan measures one room, and no other loses its area', () => {
  // A hall round two sides of the room. Its corners' middle is in the room, and it is not under it.
  const hall = {
    id: 'hall', type: 'HORIZONTAL_UPWARD_FACING', semantic: 'floor', position: [0, -1.21, 0], rotation: FLAT,
    polygon: [-5, -5, 5, -5, 5, -3, -3, -3, -3, 5, -5, 5],
  }
  // One floor under the whole home, 10 by 8 m, with a bed 1.6 m wide from its edge to past the middle of this room.
  const roundBed = { ...hall, id: 'round-bed', polygon: [-5, -4, -0.8, -4, -0.8, 0.6, 0.8, 0.6, 0.8, -4, 5, -4, 5, 4, -5, 4] }
  for (const [what, scene, before, after] of [
    ['one floor under the whole home', floorsOnly([[0, 0, 10, 8]]), 80, 80],
    ['the same with a bed over the middle of this room', floorsOnly([], [roundBed]), 72.64, 72.64],
    ['one under this room, the hall and the kitchen, and the bedroom\'s', floorsOnly([[1, 1, 8, 6], [-4.5, -2.5, 3, 3]]), 57, 57],
    ['one for this room, and the bedroom\'s', floorsOnly([[0, 0, 4.4, 3.4], [-4.5, -2.5, 3, 3]]), 23.96, 12 + 9],
    ['none under this room, and a hall round it', floorsOnly([], [hall]), 36, 36 + 12],
  ] as const) {
    near(planOf(scene).areaM2!, before)
    scene.setRoomPlan(read(sent()), 0)
    const plan = planOf(scene)
    assert.ok(Math.abs(plan.areaM2! - after) <= 0.011, `${what}: ${plan.areaM2} m² and not ${after}`)
    assert.equal(plan.walls.length, 4, what)
  }
  // RoomPlan was walked through three rooms in a row. The phone's own floor ends in the third, or goes on into a fourth.
  const [floor] = sent().floors
  const three = [0, 4, 8].map((x, n) => ({
    ...floor!, id: `a1b2c3d4-0000-4000-8000-0000000009${n}0`, transform: floor!.transform.map((v, i) => (i === 12 ? v + x : v)),
  }))
  for (const [phone, after] of [[[2.5, 0, 9, 3], 36], [[6, 0, 16, 3], 48]] as const) {
    const scene = floorsOnly([[...phone]])
    scene.setRoomPlan(read(sent({ floors: three })), 0)
    near(planOf(scene).areaM2!, after)
  }
})

test('with RoomPlan\'s walls and no floor, the phone\'s floor stays', () => {
  for (const walls of [sent().walls, sent().walls.slice(0, 1)]) {
    const scene = floorsOnly([[0, 0, 3.8, 2.8]])
    scene.setRoomPlan(read(sent({ walls, floors: [] })), 0)
    const plan = planOf(scene)
    near(plan.areaM2!, 10.64)
    assert.equal(plan.walls.length, walls.length)
    near(scene.snapshot().floorY!, -1.21)
    assert.match(floorPlanLine(memoryFloorPlan(JSON.stringify(plan))!), /^Floor plan: 10\.6 m² of floor/)
  }
})

test('the Room page says a room was drawn from RoomPlan\'s walls, and its area; a walk through more rooms is a rough plan', () => {
  const dots: number[] = []
  for (let x = -2; x <= 2; x += 0.1) for (let z = -1.5; z <= 1.5; z += 0.1) dots.push(...turned([x, -1.2, z]), ...turned([x, -1.1, z]))
  const caption = (scene: NativeScene, over: Record<string, unknown> = {}): string => {
    scene.setRoomPlan(read(sent(over)), 0)
    const tiles = roomFloorOf(dots, roomShapeOf(readFloorPlanFile(JSON.parse(JSON.stringify(planOf(scene))))!, null))!
    return planCaptionOf(planRoom('Kitchen', tiles, []).measured === true, tiles.shape!.areaM2)
  }
  assert.equal(caption(new NativeScene('arkit')), 'Drawn from the measured walls. 12.0 m².')
  assert.equal(caption(floorsOnly([[0, 0, 3.8, 2.8]])), 'Drawn from the measured walls. 12.0 m².')
  const rough = 'Rough plan from your walk'
  assert.equal(caption(floorsOnly([[0, 0, 10, 8]])), rough, 'one floor under the whole home')
  assert.equal(caption(floorsOnly([[0, 0, 4.4, 3.4], [-4.5, -2.5, 3, 3]])), rough, 'and the bedroom\'s')
  assert.equal(caption(new NativeScene('arkit'), { walls: sent().walls.slice(0, 2) }), rough, 'two walls do not go round a floor')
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
