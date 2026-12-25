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

test('Home in 3D reads the inventory with the place and says the count once it comes', async () => {
  const said: string[] = []
  const read = new Function('readPlaceInventory', 'roomView', `
    const homePanel = null, HOME_VIEW_ON = true, activeProjectId = 'duo', worldGen = 1, homePicked = 'kitchen'
    let thingPhotos = new Map(), placeInventory = null
    const withAccessToken = String, refreshPanel = () => {}
    ${viewerFunction('readThingPhotos', 'async function')}
    return async () => { await readThingPhotos(); return placeInventory }`,
  )(async () => INVENTORY, { named: () => said.push('named'), picked: (id: string | null) => said.push(`picked ${id}`) }) as () => Promise<InventoryThing[] | null>
  assert.equal((await read())?.length, 59)
  assert.deepEqual(said, ['named', 'picked kitchen'], 'the opening line and the open room card say the count')
})
