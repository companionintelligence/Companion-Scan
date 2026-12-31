/**
 * Home in 3D counts a place's things as Home does: the ones its inventory files in each room. The world's own things come
 * from a matching job most places have never run, so with those alone it said "2 rooms." and "Kitchen." with no count.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { homeModel } from '../../../src/project/home-model.ts'
import { homeThings } from '../../../src/project/home-things.ts'
import type { InventoryThing } from '../../../src/project/room-model.ts'
import { openingPlace, roomThings } from '../../../src/ui/fp/view-copy.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string, prefix = 'function'): string {
  const from = VIEWER.indexOf(`\n${prefix} ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const PLACE = {
  projectId: 'duo',
  name: 'Test duo',
  areas: [
    { areaId: 'living', name: 'Living room', kind: 'room', parentAreaId: null },
    { areaId: 'kitchen', name: 'Kitchen', kind: 'room', parentAreaId: null },
  ],
}
const scan = (scanId: string, areaId: string) =>
  ({ scanId, filename: `${scanId}.glb`, areaId, capturedAt: '2026-12-24T13:06:09Z', calibrationStatus: 'verified' })
// No matching job has run: the world has no things of its own.
const WORLD = { scans: [scan('s-living', 'living'), scan('s-kitchen', 'kitchen')], things: [], jobs: [], editPatches: [] }
const row = (id: string, scanId: string): InventoryThing => ({
  id, label: id, labelSource: 'scan', description: null, confidence: 0.9, position: { x: 0, y: 0, z: 0 }, size: 0, scanId, scanIds: [scanId], photo: null,
})
const INVENTORY = [
  ...Array.from({ length: 31 }, (_, index) => row(`lamp-${index}`, 's-living')),
  ...Array.from({ length: 28 }, (_, index) => row(`cup-${index}`, 's-kitchen')),
]

/** Home in 3D's rooms and its count of things, with the inventory read (`placeInventory`) or not yet (null). */
function homeView(placeInventory: InventoryThing[] | null, HOME_VIEW_ON = true) {
  return new Function('homeModel', 'homeThings', 'currentProject', 'world', 'placeInventory', 'HOME_VIEW_ON', `
    const HOME_COPY = { noRoom: 'No room' }
    const homeHidden = new Set(), homePicked = null, homePlanView = () => null
    const scanLinedUp = (scan) => scan.calibrationStatus === 'verified'
    const homeRoomOf = (scan, ids) => (ids.has(scan.areaId) ? scan.areaId : 'no-room')
    ${viewerFunction('placeModel')}
    ${viewerFunction('homeRooms')}
    ${viewerFunction('homeViewRoom')}
    ${viewerFunction('homeRoomsApart')}
    ${viewerFunction('homeViewRooms')}
    ${viewerFunction('homeViewHost')}
    const host = homeViewHost()
    return { rooms: host.rooms(), things: host.things() }`,
  )(homeModel, homeThings, PLACE, WORLD, placeInventory, HOME_VIEW_ON) as { rooms: Array<{ id: string, name: string, things: number | null }>, things: number | null }
}

test('Home in 3D counts the things the inventory files in each room, as Home does', () => {
  const view = homeView(INVENTORY)
  assert.equal(openingPlace('Test duo', view.rooms.length, view.things), 'Opening Test duo in 3D. 2 rooms, 59 things.')
  const kitchen = view.rooms.find((room) => room.id === 'kitchen')!
  assert.equal(roomThings(kitchen.name, kitchen.things), 'Kitchen. 28 things.')
})

test('until the inventory is read, Home in 3D leaves the count out', () => {
  const view = homeView(null)
  assert.equal(openingPlace('Test duo', view.rooms.length, view.things), 'Opening Test duo in 3D. 2 rooms.')
})

test('the editor on a computer leaves the inventory out of the rooms it asks for again and again', () => {
  // Its panel counts the rooms' things itself (panelState).
  assert.deepEqual(homeView(INVENTORY, false).rooms.map((room) => room.things), [null, null])
})

type CountedRooms = Array<{ room: { id: string, things: number | null } }>

/** One room that counts every row of the inventory. */
const oneRoom = (inventory: InventoryThing[] | null): CountedRooms => [{ room: { id: 'kitchen', things: inventory ? inventory.length : null } }]

/**
 * viewer.ts's readThingPhotos over a stand-in inventory read, with the inventory it keeps after each call. `rooms` stands
 * in for homeViewRooms: the rooms the world files the inventory's things in.
 */
function inventoryReader(readPlaceInventory: () => Promise<InventoryThing[] | null>, said: string[] = [], rooms = oneRoom) {
  return new Function('readPlaceInventory', 'roomView', 'rooms', `
    const homePanel = null, HOME_VIEW_ON = true, activeProjectId = 'duo', worldGen = 1, homePicked = 'kitchen'
    let thingPhotos = new Map(), placeInventory = null, inventoryReads = 0, inventoryTaken = 0, countsSaid = null
    const withAccessToken = String, refreshPanel = () => {}
    const homeViewRooms = () => rooms(placeInventory)
    ${viewerFunction('readThingPhotos', 'async function')}
    return async (again) => { await readThingPhotos(again); return placeInventory }`,
  )(readPlaceInventory, { named: () => said.push('named'), picked: (id: string | null) => said.push(`picked ${id}`) }, rooms) as
    (again?: boolean) => Promise<InventoryThing[] | null>
}

test('Home in 3D reads the inventory with the place and says the count once it comes', async () => {
  const said: string[] = []
  const read = inventoryReader(async () => INVENTORY, said)
  assert.equal((await read())?.length, 59)
  assert.deepEqual(said, ['named', 'picked kitchen'], 'the opening line and the open room card say the count')
})

test('a thing removed in Home in 3D comes off the count: the inventory is read again', async () => {
  const said: string[] = []
  const answers: Array<InventoryThing[] | null> = [INVENTORY, INVENTORY.slice(1), null]
  const read = inventoryReader(async () => answers.shift() ?? null, said)
  assert.equal((await read())?.length, 59)
  said.length = 0
  assert.equal((await read(true))?.length, 58)
  assert.deepEqual(said, ['named', 'picked kitchen'], 'the open room card says the new count')
  said.length = 0
  assert.equal((await read(true))?.length, 58, 'a read again that gets no answer keeps the count it had')
  assert.deepEqual(said, [])
})

test('a read again that changes no count leaves the open room card as it was', async () => {
  // The card is a live region: setting its words again reads them out again, after every rename or move.
  const said: string[] = []
  const read = inventoryReader(async () => INVENTORY, said)
  await read()
  said.length = 0
  await read(true)
  assert.deepEqual(said, [])
})

test('only the newest read of the inventory is kept', async () => {
  const pending: Array<(rows: InventoryThing[]) => void> = []
  const read = inventoryReader(() => new Promise((resolve) => pending.push(resolve)))
  const first = read()
  const second = read(true)
  pending[1]!(INVENTORY.slice(1))
  assert.equal((await second)?.length, 58)
  pending[0]!(INVENTORY)
  assert.equal((await first)?.length, 58, 'the older answer, come later, is not drawn over the newer one')
})

test('a newer read that gets no answer leaves the older read to be kept', async () => {
  // A world taken while the place's first read is still out. The read again it starts fails.
  const pending: Array<(rows: InventoryThing[] | null) => void> = []
  const read = inventoryReader(() => new Promise((resolve) => pending.push(resolve)))
  const first = read()
  const second = read(true)
  pending[1]!(null)
  assert.equal(await second, null)
  pending[0]!(INVENTORY)
  assert.equal((await first)?.length, 59, 'the place still gets its count')
})

test('a count the new world moved by itself is said, though the inventory read again is the same', async () => {
  // A scan filed in another room takes its things with it. The inventory's rows stay as they were.
  const said: string[] = []
  let moved = false
  const read = inventoryReader(async () => INVENTORY, said, (inventory) =>
    inventory && moved ? [{ room: { id: 'kitchen', things: 28 } }, { room: { id: 'living', things: 31 } }] : oneRoom(inventory))
  await read()
  said.length = 0
  moved = true
  await read(true)
  assert.deepEqual(said, ['named', 'picked kitchen'])
})

test('a world taken while Home in 3D is open reads the inventory again', () => {
  const draw = VIEWER.slice(VIEWER.indexOf('\nfunction drawTakenWorld('), VIEWER.indexOf('\n}\n', VIEWER.indexOf('\nfunction drawTakenWorld(')))
  assert.match(draw, /if \(HOME_VIEW_ON\) void readThingPhotos\(true\)/)
})
