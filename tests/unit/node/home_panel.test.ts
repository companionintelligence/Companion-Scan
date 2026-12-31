/**
 * What the editor's left panel lists (src/viewer/home-panel-model.ts, docs/factory/30-editor-redesign/0004): the rooms with
 * the ones nobody has scanned, the floors, the things by room with the ones to check first, the words of each row and
 * where each room goes on the small plan.
 *
 * Run: node --no-warnings --test tests/unit/node/home_panel.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { homeModel, NO_ROOM_ID } from '../../../src/project/home-model.ts'
import {
  apartLine, floorOf, noRoomsLine, notScannedLine, panelRooms, placeFloors, roomNamesByFloor, planBlocks, roomHereLine, roomRowLine, thingGroups, thingLine,
  type PanelRoom, type PanelThing,
} from '../../../src/viewer/home-panel-model.ts'
import type { PlacedRoom } from '../../../src/ui/fp/footprint.ts'
import type { PlaceArea, Project, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const NOW = Date.UTC(2026, 11, 17, 12)
const area = (areaId: string, name: string, more: Partial<PlaceArea> = {}) => ({ areaId, name, kind: 'room', ...more }) as PlaceArea
const scan = (scanId: string, areaId: string | null, more: Partial<ScanManifest> = {}) =>
  ({ scanId, filename: `${scanId}.glb`, areaId, capturedAt: '2026-12-15T10:00:00Z', objects: [], ...more }) as unknown as ScanManifest
const place = (areas: PlaceArea[], floors: Project['floors'] = []) => ({ projectId: 'p', name: 'Home', areas, floors, scanIds: [] }) as unknown as Project
const world = (scans: ScanManifest[]) => ({ worldId: 'w', name: 'Home', scans, jobs: [], things: [], chains: [] }) as unknown as WorldProject

function rooms(of: Project, scans: ScanManifest[], things: Record<string, number> = {}): PanelRoom[] {
  return panelRooms(of, homeModel(of, world(scans)), {
    things: (id) => things[id] ?? 0,
    scans: (id) => scans.filter((each) => (each.areaId ?? NO_ROOM_ID) === id).length,
  })
}

test('every room is listed, one with no scan too, and the scans in no room come last', () => {
  const home = place([area('a', 'Kids room'), area('b', 'Kitchen')])
  const listed = rooms(home, [scan('one', 'b'), scan('two', null)], { b: 4 })
  assert.deepEqual(listed.map((room) => [room.name, room.scans, room.things]), [['Kids room', 0, null], ['Kitchen', 1, 4], ['No room set', 1, 0]])
  assert.equal(roomRowLine(listed[0]!, NOW), 'No scan yet.')
  assert.equal(roomHereLine(listed[0]!, NOW), 'No scan yet.')
  const apart = { ...listed[1]!, linedUp: false }
  assert.match(roomRowLine(apart, NOW), /Not lined up/)
  assert.doesNotMatch(roomRowLine(apart, NOW, true), /Not lined up/, 'a place with one scanned room has none to line it up with')
})

test('a place that has only just been made lists nothing', () => {
  assert.deepEqual(panelRooms(null, homeModel(null, null), { things: () => null, scans: () => 0 }), [])
  assert.deepEqual(placeFloors(null), [])
})

test('the floor switch is there for two floors with rooms on them and not for one', () => {
  const one = place([area('g', 'Ground floor', { kind: 'floor' }), area('k', 'Kitchen', { parentAreaId: 'g' })])
  assert.deepEqual(placeFloors(one), [])
  const two = place([
    area('u', 'Upstairs', { kind: 'floor' }), area('g', 'Ground floor', { kind: 'floor' }),
    area('k', 'Kitchen', { parentAreaId: 'g' }), area('n', 'Pantry', { parentAreaId: 'k' }), area('b', 'Bedroom', { parentAreaId: 'u' }),
    area('e', 'Attic', { kind: 'floor' }),
  ])
  assert.deepEqual(placeFloors(two).map((floor) => floor.name), ['Upstairs', 'Ground floor'], 'a floor with no rooms has nothing to show')
  assert.equal(floorOf(two, 'n'), 'g', 'through the room it is in')
  assert.deepEqual(rooms(two, []).map((room) => [room.name, room.floor]), [['Kitchen', 'g'], ['Pantry', 'g'], ['Bedroom', 'u']])
})

test('areas that name each other as parent end the search', () => {
  assert.equal(floorOf(place([area('a', 'A', { parentAreaId: 'b' }), area('b', 'B', { parentAreaId: 'a' })]), 'a'), null)
})

test('two rooms that share no frame are not lined up; one room alone has nothing to line up with', () => {
  const home = place([area('a', 'Kitchen'), area('b', 'Bedroom')])
  assert.deepEqual(rooms(home, [scan('one', 'a'), scan('two', 'b')]).map((room) => room.linedUp), [false, false])
  assert.deepEqual(rooms(home, [scan('one', 'a')]).map((room) => room.linedUp), [true, true])
  assert.equal(apartLine('Home'), "Not lined up with Home's other rooms, so it's shown on its own.")
})

const thing = (id: string, roomId: string, more: Partial<PanelThing> = {}): PanelThing =>
  ({ id, roomId, name: id, description: null, confidence: 0.9, unsure: false, photo: null, ...more })

test('the things to check come first for somebody who can answer, then each room\'s', () => {
  const home = place([area('a', 'Kitchen'), area('b', 'Bedroom')])
  const list = rooms(home, [scan('one', 'a'), scan('two', 'b')])
  const things = [thing('table', 'a'), thing('lamp', 'b', { unsure: true, confidence: 0.42 }), thing('bed', 'b')]
  const all = thingGroups(things, list, null, true)
  assert.deepEqual(all.map((group) => [group.title, group.count, group.things.map((each) => each.id)]), [
    ['Check these (1)', '', ['lamp']], ['Kitchen', '1', ['table']], ['Bedroom', '1', ['bed']],
  ])
  assert.deepEqual(thingGroups(things, list, 'b', true).map((group) => group.title), ['Check these (1)', 'Sure'])
  assert.deepEqual(thingGroups(things, list, 'a', true).map((group) => group.title), [null], 'no heading over a list that is all sure')
  assert.deepEqual(thingGroups(things, list, 'b', false).map((group) => group.things.length), [2], 'a person who can only look is asked nothing')
  assert.match(thingLine(things[1]!), /42/)
  assert.equal(thingLine(thing('x', 'a', { description: 'A red chair' })), 'A red chair')
})

const placed = (id: string, x: number, y: number, cols: number, rows: number) =>
  ({ room: { id, name: id, cols, rows, tiles: [] }, x, y }) as unknown as PlacedRoom

test('rooms that are lined up keep their places as one block and the others go beside it without touching', () => {
  const blocks = planBlocks([placed('a', 3, 2, 6, 4), placed('b', 9, 2, 4, 4)], [placed('c', 0, 0, 5, 5)], { width: 304, height: 160 })
  const at = Object.fromEntries(blocks.map((room) => [room.room.id, room]))
  assert.deepEqual([at['b']!.x - at['a']!.x, at['b']!.y - at['a']!.y], [6, 0])
  assert.ok(at['c']!.x >= 10 + 1.5 || at['c']!.y >= 4 + 1.5)
  assert.deepEqual(planBlocks([], [], { width: 304, height: 160 }), [])
})

test('the blocks go in as many rows as draw them biggest', () => {
  const squares = [1, 2, 3, 4].map((id) => placed(String(id), 0, 0, 10, 10))
  assert.equal(new Set(planBlocks([], squares, { width: 400, height: 100 }).map((room) => room.y)).size, 1, 'one row in a wide box')
  assert.equal(new Set(planBlocks([], squares, { width: 200, height: 200 }).map((room) => room.y)).size, 2, 'two in a square one')
  assert.equal(new Set(planBlocks([], squares, { width: 60, height: 300 }).map((room) => room.y)).size, 4, 'a column in a tall one')
})

test('an empty place and a room nobody has scanned ask to be scanned only by somebody who may', () => {
  assert.equal(noRoomsLine(true), 'Each room you scan joins this plan.')
  assert.equal(noRoomsLine(false), 'Each room scanned here joins this plan.')
  assert.equal(notScannedLine(true), 'Scan it and its things appear here.')
  assert.equal(notScannedLine(false), 'Its things appear here once it is scanned.')
})

test('basement first, legacy floor aliases together, unknown and orphan scans separate', () => {
  const levels = place([
    area('f', 'Ground', { kind: 'floor', floorId: 'g' }),
    area('room', 'Desk', { parentAreaId: 'f' }),
    area('storage', 'Storage', { floorId: 'b' }),
    area('unlinked', 'Garage', { floorId: 'gone' }),
  ], [{ floorId: 'g', name: 'Ground', level: 0, rooms: [] }, { floorId: 'b', name: 'Basement', level: -1, rooms: [] }])
  assert.deepEqual(placeFloors(levels).map((f) => f.name), ['Basement', 'Ground', 'No floor set'])
  assert.deepEqual(rooms(levels, [scan('old', null)]).map((r) => r.floor), ['g', 'b', '', ''])
  const one = place([area('f', 'Entry', { kind: 'floor', floorId: 'alias' }), area('k', 'Kitchen', { parentAreaId: 'f' })])
  assert.deepEqual(rooms(one, [scan('old', null)]).map((r) => r.floor), ['alias', ''])
})

test('Find disambiguates matching room and level names across buildings without changing the Place', () => {
  const buildings = place(['East','West'].flatMap((id) => [
    area(id, id, { kind: 'building' }), area(id+'-1', 'Lobby', { kind: 'floor', parentAreaId: id }),
    area(id+'-room', 'Desk', { parentAreaId: id+'-1' }),
  ]))
  const labels = roomNamesByFloor(rooms(buildings, []), placeFloors(buildings))
  assert.deepEqual([...labels.values()], ['Desk · East · Lobby', 'Desk · West · Lobby'])
  assert.equal(buildings.areas?.[1]?.name, 'Lobby')
})
