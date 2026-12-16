/**
 * Home's plan of the lined-up rooms and the rooms' 48 px footprints (wave 29's 0009, src/project/home-plan.ts): which
 * rooms are drawn and where, what is read for them and when, and the drawing on Home.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_home_plan.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FloorReader, floorScans, homeFloors, homePlanHeight, roomAt, type FloorScan } from '../../../src/project/home-plan.ts'
import { homeModel } from '../../../src/project/home-model.ts'
import { modelPoints } from '../../../src/project/room-plan.ts'
import { readInventory } from '../../../src/project/room-model.ts'
import { roomsApart, tilesFromPoints, type RoomTiles } from '../../../src/viewer/room-view-model.ts'
import type { Project, WorldProject } from '../../../src/world/types.ts'
import { roomGlb } from '../../support/room-glb.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const at = (x: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]
/** Turned half round, then stood at (x, z). */
const turned = (x: number, z: number): number[] => [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, x, 0, z, 1]

const PLACE = {
  projectId: 'home', name: 'Home', floors: [], createdAt: 1, updatedAt: 1,
  areas: [['living', 'Living room'], ['kitchen', 'Kitchen'], ['bedroom', 'Bedroom']].map(([areaId, name]) => ({ areaId, name, kind: 'room' })),
} as unknown as Project

const scan = (scanId: string, areaId: string, extra: Record<string, unknown> = {}) =>
  ({ scanId, filename: `${scanId}.glb`, areaId, capturedAt: '2026-12-10T10:00:00Z', calibrationStatus: 'verified', localToWorld: IDENTITY, calibratedLocalToWorld: IDENTITY, ...extra })
const world = (scans: unknown[], editPatches: unknown[] = []): WorldProject => ({ scans, things: [], jobs: [], editPatches }) as unknown as WorldProject
const walks = (of: WorldProject): FloorScan[] => floorScans(homeModel(PLACE, of), of)

/** The model's floor where the walk stands, as the app reads it from the server. */
const tilesOf = (across: number, deep: number) => (walk: FloorScan): RoomTiles | null =>
  tilesFromPoints(modelPoints(new Uint8Array(roomGlb([], across, deep)), walk.placement))

test('the plan is of the lined-up rooms; one that isn\'t sits apart with its own footprint', () => {
  const found = walks(world([
    scan('a', 'living'), scan('b', 'kitchen', { localToWorld: at(5, 0) }), scan('c', 'bedroom', { calibrationStatus: 'uncalibrated', localToWorld: at(90, 90), calibratedLocalToWorld: at(90, 90) }),
  ]))
  assert.deepEqual(found.map((walk) => [walk.name, walk.onPlan, walk.placement]), [
    ['Living room', true, IDENTITY],
    ['Kitchen', true, at(5, 0)],
    ['Bedroom', false, null],
  ])
  const floors = homeFloors(found, tilesOf(4, 3), [], false)
  // Two 4 x 3 m rooms with a metre between their walls: the second starts 10 half metre tiles along.
  assert.deepEqual(floors.plan.map((placed) => [placed.room.id, Math.round(placed.x), Math.round(placed.y), placed.room.cols, placed.room.rows]), [
    ['living', 0, 0, 8, 6], ['kitchen', 10, 0, 8, 6],
  ])
  assert.deepEqual([...floors.rooms.keys()], ['living', 'kitchen', 'bedroom'])
})

test('a place with one room draws it, lined up or not', () => {
  const found = walks(world([scan('a', 'living', { calibrationStatus: 'uncalibrated', localToWorld: at(90, 90), calibratedLocalToWorld: at(90, 90) })]))
  assert.deepEqual(found.map((walk) => [walk.onPlan, walk.placement]), [[true, null]])
  assert.equal(homeFloors(found, tilesOf(4, 3), [], false).plan.length, 1)
})

test('a room moved by hand is drawn where the person put it', () => {
  const patch = { patchId: 'p', scope: 'scan', scanId: 'b', transform: { matrix: at(0, 7) } }
  const of = world([scan('a', 'living'), scan('b', 'kitchen', { localToWorld: at(0, 7), calibrationStatus: 'uncalibrated' })], [patch])
  assert.deepEqual(walks(of).map((walk) => [walk.name, walk.onPlan, walk.placement]), [['Living room', true, IDENTITY], ['Kitchen', true, at(0, 7)]])
})

test('a room made from a video, photos or a tripod has no floor to draw', () => {
  for (const source of ['video-ingest', 'photo-ingest', 'station-dome']) {
    assert.deepEqual(walks(world([scan('a', 'living'), scan('b', 'kitchen', { source })])).map((walk) => walk.name), ['Living room'], source)
  }
})

test('things stand on the plan where the room does, however the walk was turned', () => {
  // The kitchen's walk is turned half round: what stands at (5.5, -1) in the place is half a metre left of its middle.
  const of = world([scan('a', 'living'), scan('b', 'kitchen', { localToWorld: turned(5, 0) })])
  const things = readInventory([{ id: 'b:sink:lod', label: 'sink', scanId: 'b', scanIds: ['b'], position: { x: 5.5, y: 0.9, z: -1 }, confidence: 0.9 }])!
  const floors = homeFloors(walks(of), tilesOf(4, 3), things, false)
  const kitchen = floors.plan.find((placed) => placed.room.id === 'kitchen')!
  const sink = kitchen.room.things![0]!
  // The room's corner is at (3, -1.5), so it is 2.5 m along and half a metre down.
  assert.deepEqual([Math.round(sink.x * 10) / 10, Math.round(sink.y * 10) / 10], [5, 1])
  assert.equal(floors.plan.find((placed) => placed.room.id === 'living')!.room.things!.length, 0)
})

test('while the floors are read the plan is empty and the footprints that are in show', () => {
  const found = walks(world([scan('a', 'living'), scan('b', 'kitchen')]))
  const floors = homeFloors(found, (walk) => (walk.roomId === 'living' ? tilesOf(4, 3)(walk) : undefined), [], true)
  assert.deepEqual([floors.reading, floors.plan.length, [...floors.rooms.keys()]], [true, 0, ['living']])
})

// ── Reading them ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Answers when the test says so. */
function server() {
  const asked: Array<{ filename: string, placement: number[] | null, answer(tiles: RoomTiles | null): Promise<void>, fail(): Promise<void> }> = []
  let changes = 0
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const reader = new FloorReader((filename, placement) => new Promise((resolve, reject) => {
    asked.push({
      filename, placement,
      answer: async (tiles) => { resolve(tiles); await settle() },
      fail: async () => { reject(new Error('offline')); await settle() },
    })
  }), () => { changes += 1 })
  return { reader, asked, changes: () => changes }
}

const FLOOR: RoomTiles = { cols: 1, rows: 1, tiles: ['seen'], floorY: 0, originX: 0, originZ: 0 }
const many = (n: number): FloorScan[] => Array.from({ length: n }, (_, i) =>
  ({ roomId: `r${i}`, name: `Room ${i}`, scan: scan(`s${i}`, `r${i}`) as unknown as FloorScan['scan'], placement: null, onPlan: true }))

test('each floor is read once, three at a time', async () => {
  const { reader, asked, changes } = server()
  const rooms = many(5)
  reader.want(rooms)
  reader.want(rooms)
  assert.deepEqual(asked.map((one) => one.filename), ['s0.glb', 's1.glb', 's2.glb'])
  assert.equal(reader.of(rooms[0]!), undefined)
  await asked[1]!.answer(FLOOR)
  assert.equal(reader.of(rooms[1]!), FLOOR)
  assert.equal(changes(), 1)
  assert.equal(asked.length, 4, 'the next one starts as one ends')
  for (const one of asked.slice()) await one.answer(FLOOR)
  await asked[4]!.answer(FLOOR)
  reader.want(rooms)
  assert.equal(asked.length, 5)
})

test('another place\'s rooms go ahead of the ones still waiting for this one', async () => {
  const { reader, asked } = server()
  const rooms = many(6)
  reader.want(rooms.slice(0, 5))
  reader.want([rooms[5]!])
  await asked[0]!.answer(FLOOR)
  assert.deepEqual(asked.map((one) => one.filename), ['s0.glb', 's1.glb', 's2.glb', 's5.glb'])
})

test('a floor that couldn\'t be read is asked for again only when the place is, and counts as read meanwhile', async () => {
  const { reader, asked } = server()
  const rooms = many(1)
  reader.want(rooms)
  await asked[0]!.fail()
  assert.equal(reader.of(rooms[0]!), null)
  reader.want(rooms)
  assert.equal(asked.length, 1)
  reader.want(rooms, true)
  assert.equal(asked.length, 2)
  assert.equal(reader.of(rooms[0]!), null)
  await asked[1]!.answer(FLOOR)
  assert.equal(reader.of(rooms[0]!), FLOOR)
})

test('a walk that is moved is read again where it stands now', async () => {
  const { reader, asked } = server()
  const [room] = many(1)
  reader.want([{ ...room!, placement: at(0, 0) }])
  await asked[0]!.answer(FLOOR)
  reader.want([{ ...room!, placement: at(2, 0) }])
  assert.deepEqual(asked.map((one) => one.placement), [at(0, 0), at(2, 0)])
})

// ── Drawing them ──────────────────────────────────────────────────────────────────────────────────────────────────

const placed = (id: string, x: number, y: number, cols: number, rows: number) =>
  ({ x, y, room: { id, name: id, cols, rows, tiles: new Array(cols * rows).fill('seen') as RoomTiles['tiles'] } })

test('the plan is as tall as the rooms need, with one small room not blown up and a long place held back', () => {
  // A07: 17.3 x 9.3 tiles at the page's width.
  assert.equal(homePlanHeight([placed('a', 0, 0, 10, 8), placed('b', 10.3, 6.3, 7, 3)], 377), 216)
  assert.equal(homePlanHeight([placed('a', 0, 0, 8, 6)], 377), 6 * 28 + 28, 'one 4 x 3 m room')
  assert.equal(homePlanHeight([placed('a', 0, 0, 8, 60)], 377), 302)
  assert.equal(homePlanHeight([placed('a', 0, 0, 40, 2)], 377), 136)
})

test('a tap picks the room whose floor is under it, then the one round it', () => {
  const kitchen = placed('kitchen', 4, 0, 4, 4)
  const rooms = [placed('living', 0, 0, 5, 4), kitchen]
  assert.equal(roomAt(rooms, 1, 1), 'living')
  assert.equal(roomAt(rooms, 7, 1), 'kitchen')
  // They overlap over x 4 to 5. Where the living room saw no floor, the kitchen's is under the finger.
  rooms[0]!.room.tiles[4] = null
  assert.equal(roomAt(rooms, 4.5, 0.5), 'kitchen')
  assert.equal(roomAt(rooms, 4.5, 1.5), 'living')
  kitchen.room.tiles.fill(null)
  assert.equal(roomAt(rooms, 7, 1), 'kitchen', 'floor the walk didn\'t see is still the room\'s')
  assert.equal(roomAt(rooms, 9, 1), null)
})

test('floor two rooms both saw is drawn once: in the room that saw it well, then in the first', () => {
  const drawn = (rooms: ReturnType<typeof placed>[]) => roomsApart(rooms).map(({ x, y, room }) =>
    [x, y, room.tiles.map((tile) => (tile === 'seen' ? 'S' : tile ? 'l' : '.')).join('')])
  // Side by side, with a wall's width or less between them: they stay where they are with all their tiles.
  assert.deepEqual(drawn([placed('a', 0, 0, 3, 1), placed('b', 3.3, 0, 3, 1)]), [[0, 0, 'SSS'], [3.3, 0, 'SSS']])
  assert.deepEqual(drawn([placed('a', 0, 0, 3, 1), placed('b', 2.95, 0, 3, 1)]), [[0, 0, 'SSS'], [2.95, 0, 'SSS']])
  // The second room runs into the first: it goes onto the first's grid and the floor they share is the first's, with no
  // gap left between them.
  assert.deepEqual(drawn([placed('a', 0, 0, 3, 1), placed('b', 1.6, 0.2, 4, 1)]), [[0, 0, 'SSS'], [2, 0, '.SSS']])
  // Seen a little through the door by the first and seen well by the second, it is the second's.
  const glimpse = placed('a', 0, 0, 3, 1)
  glimpse.room.tiles[2] = 'little'
  assert.deepEqual(drawn([glimpse, placed('b', 2.2, 0, 3, 1)]), [[0, 0, 'SS.'], [2, 0, 'SSS']])
  assert.equal(glimpse.room.tiles[2], 'little', 'the room as given is left alone')
  // One room walked twice under two names.
  assert.deepEqual(drawn([placed('a', 0, 0, 2, 2), placed('b', 0.4, -0.4, 2, 2)]), [[0, 0, 'SSSS'], [0, 0, '....']])
  // A third room that shares with neither keeps its own place.
  assert.deepEqual(drawn([placed('a', 0, 0, 2, 1), placed('b', 1.3, 0, 2, 1), placed('c', 8.4, 0, 1, 1)]).map(([x]) => x), [0, 1, 8.4])
})
