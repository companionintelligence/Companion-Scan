/**
 * Place settings' "Rooms and floors" counts the rooms the editor's left panel lists, a room added and not scanned yet
 * included, in the editor and on the phone. Home on the phone lists only the rooms that hold a scan (homeModel), which
 * is where both counts came from before. On the phone a room a walk waits to bring is counted once when the place has
 * since got a room of that name.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. This takes placePage from the source and runs it
 * with what it calls standing in, as picked_panel_wiring.test.ts does. The phone's detailsView is inside
 * createHomeScreen, so it is taken from home-screen.ts the same way.
 *
 * Run: node --no-warnings --test tests/unit/node/place_settings_rooms.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeModel, NO_ROOM_ID, placeMarks, suggestedFixes, type WaitingScan } from '../../../src/project/home-model.ts'
import { type NewRoom, waitingRoomsNamedTwice, withWaitingRooms } from '../../../src/project/new-room.ts'
import { PLACE_SETTINGS_COPY, roomsText } from '../../../src/ui/fp/settings-copy.ts'
import * as panelModel from '../../../src/viewer/home-panel-model.ts'
import type { Project, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
const HOME_SCREEN = readFileSync(new URL('../../../src/ui/fp/home-screen.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** Every element placePage reaches for: text, hidden, a select's options and value. */
function stubDocument(): { document: unknown, text: (id: string) => string } {
  const els = new Map<string, Record<string, unknown>>()
  const el = (id: string): Record<string, unknown> => {
    let found = els.get(id)
    if (!found) {
      found = { id, textContent: '', hidden: false, value: '', replaceChildren: () => {} }
      found['closest'] = () => found
      els.set(id, found)
    }
    return found
  }
  return {
    document: { getElementById: el, querySelectorAll: () => [] },
    text: (id) => String(el(id)['textContent']),
  }
}

function runPlacePage(rooms: { panel: string[], home: string[] }): { words: string, page: { top: unknown[] } } {
  const NO_ROOM_ID = '__no_room__'
  const { document, text } = stubDocument()
  const place = { projectId: 'p1', name: 'Test flat', areas: [] }
  const names = [
    'document', 'currentProject', 'world', 'knownProjects', 'NO_ROOM_ID', 'homeRooms', 'panelState', 'placeMarks',
    'suggestedFixes', 'PLACE_SETTINGS_COPY', 'roomsText', 'marksText', 'typeWord', 'PLACE_KIND_BY_WORD', 'Option',
    'canEdit', 'canDeletePlace', 'removePlace',
  ]
  const page = new Function(...names, `${viewerFunction('placePage')}\nreturn placePage()`)(
    document, place, { scans: [] }, [], NO_ROOM_ID,
    () => [...rooms.home, NO_ROOM_ID].map((id) => ({ id })),
    () => ({ rooms: [...rooms.panel, NO_ROOM_ID].map((id) => ({ id })) }),
    () => null, () => 0, PLACE_SETTINGS_COPY, roomsText, () => '', () => 'Home', { Home: 'home' },
    function Option(this: unknown, text: string) { return { text } }, () => false, () => false, () => {},
  ) as { top: unknown[] }
  return { words: text('place-rooms-now'), page }
}

test('Rooms and floors counts a room added in the editor that has no scan yet', () => {
  const { words, page } = runPlacePage({ panel: ['living', 'kitchen', 'hall'], home: ['living', 'kitchen'] })
  assert.equal(words, '3 rooms')
  // A link that can only look reads the same count in the facts at the top.
  const facts = page.top[0] as { rows: Array<{ label: string, value: string }> }
  assert.equal(facts.rows.find((row) => row.label === PLACE_SETTINGS_COPY.rooms)?.value, '3 rooms')
})

test('the scans with no room are not counted as a room', () => {
  assert.equal(runPlacePage({ panel: ['living'], home: ['living'] }).words, '1 room')
  assert.equal(runPlacePage({ panel: [], home: [] }).words, PLACE_SETTINGS_COPY.noRooms)
})

/**
 * The phone's Place settings, detailsView in home-screen.ts, over one place and its world. `waiting` is the phone's
 * scans not sent yet and `owed` the rooms they bring, as Home's last read of the places left them.
 */
function phoneSettings(place: Project, world: WorldProject, phone: { waiting?: WaitingScan[], owed?: NewRoom[] } = {}): { rooms: number } {
  const from = HOME_SCREEN.indexOf('\n  const detailsView = (')
  assert.notEqual(from, -1, 'home-screen.ts has detailsView')
  const source = stripTypeScriptTypes(HOME_SCREEN.slice(from + 1, HOME_SCREEN.indexOf('\n  }\n', from) + 4))
  const names = [
    'worlds', 'homeModel', 'waiting', 'filed', 'places', 'typeWord', 'NO_ROOM_ID', 'panelRoomCount', 'placeMarks',
    'suggestedFixes', 'canEditPlace', 'canDeletePlace', 'deleting', 'waitingRoomsNamedTwice', 'owedRooms',
    'sharedRole', 'newestOf', 'hasGeoPose', 'options', 'offline',
  ]
  const view = new Function(...names, `${source}\nreturn detailsView`)(
    new Map([[place.projectId, world]]), homeModel, phone.waiting ?? [], () => null, [place], () => 'Home', NO_ROOM_ID,
    (panelModel as Record<string, unknown>)['panelRoomCount'], placeMarks, suggestedFixes, () => true, () => false, null,
    waitingRoomsNamedTwice, phone.owed ?? [], () => null, () => null, () => false, {}, false,
  ) as (place: Project) => { rooms: number }
  return view(place)
}

test('the phone\'s Place settings counts the same rooms as the editor\'s', () => {
  const place = {
    projectId: 'p1', name: 'Test flat', floors: [], createdAt: 1, updatedAt: 1,
    areas: [
      { areaId: 'site', name: 'Test flat', kind: 'site' },
      { areaId: 'living', name: 'Living room', kind: 'room' },
      { areaId: 'kitchen', name: 'Kitchen', kind: 'room' },
      { areaId: 'hall', name: 'Hall', kind: 'room' },
    ],
  } as unknown as Project
  const scan = (areaId: string) => ({
    scanId: `scan-${areaId}`, filename: `scan-${areaId}.glb`, areaId, capturedAt: '2026-12-25T01:57:00Z', status: 'ready',
    calibrationStatus: 'provisional',
  }) as unknown as ScanManifest
  const world = {
    worldId: 'w', projectId: 'p1', scans: [scan('living'), scan('kitchen')], things: [], jobs: [], editPatches: [], comments: [],
  } as unknown as WorldProject
  // Home on the phone lists the two rooms with a scan; the Hall has none yet.
  assert.deepEqual(homeModel(place, world).rooms.map((room) => room.id).sort(), ['kitchen', 'living'])
  // The editor's left panel as panelState builds it, then its Place settings.
  const panel = panelModel.panelRooms(place, homeModel(place, world), { things: () => 0, scans: () => 1 })
    .map((room) => room.id)
  const editor = runPlacePage({ panel, home: ['living', 'kitchen'] }).words
  assert.equal(editor, '3 rooms')
  assert.equal(roomsText(phoneSettings(place, world).rooms), editor)
})

/** Test flat on the server: Living room and Kitchen scanned, and a Hall added in the editor with no scan yet. */
function testFlat(hall: boolean): { place: Project, world: WorldProject } {
  const place = {
    projectId: 'p1', name: 'Test flat', floors: [], createdAt: 1, updatedAt: 1,
    areas: [
      { areaId: 'site', name: 'Test flat', kind: 'site', parentAreaId: null },
      { areaId: 'living', name: 'Living room', kind: 'room', parentAreaId: 'site' },
      { areaId: 'kitchen', name: 'Kitchen', kind: 'room', parentAreaId: 'site' },
      ...(hall ? [{ areaId: 'hall-server', name: 'Hall', kind: 'room', parentAreaId: 'site' }] : []),
    ],
  } as unknown as Project
  const scan = (areaId: string) => ({
    scanId: `scan-${areaId}`, filename: `scan-${areaId}.glb`, areaId, capturedAt: '2026-12-25T01:57:00Z', status: 'ready',
    calibrationStatus: 'provisional',
  }) as unknown as ScanManifest
  const world = {
    worldId: 'w', projectId: 'p1', scans: [scan('living'), scan('kitchen')], things: [], jobs: [], editPatches: [], comments: [],
  } as unknown as WorldProject
  return { place, world }
}

// The phone saved a walk offline into a new Hall of its own. It waits on the phone and brings the room.
const PHONE_HALL: NewRoom = { projectId: 'p1', area: { areaId: 'area-phone', name: 'hall', kind: 'room', parentAreaId: null } }
const HALL_WALK: WaitingScan[] = [{ projectId: 'p1', areaId: 'area-phone', waits: true }]

test('the phone counts a waiting room once when the place has since got a room of that name', () => {
  const { place, world } = testFlat(true)
  // Home draws the place with the waiting room in it, under the phone's id, and files the walk there.
  const phone = withWaitingRooms(place, [PHONE_HALL])
  assert.deepEqual(homeModel(phone, world, HALL_WALK).rooms.map((room) => room.id), ['living', 'kitchen', 'area-phone'])
  // Not knowing which room waits, both Halls were counted.
  assert.equal(roomsText(phoneSettings(phone, world, { waiting: HALL_WALK }).rooms), '4 rooms')
  const counted = roomsText(phoneSettings(phone, world, { waiting: HALL_WALK, owed: [PHONE_HALL] }).rooms)
  assert.equal(counted, '3 rooms')
  // The editor reads the server's place, which the walk goes into once it is sent.
  const panel = panelModel.panelRooms(place, homeModel(place, world), { things: () => 0, scans: () => 1 }).map((room) => room.id)
  assert.equal(runPlacePage({ panel, home: ['living', 'kitchen'] }).words, counted)
})

test('a waiting room the place has no room of that name for is counted', () => {
  const { place, world } = testFlat(false)
  const phone = withWaitingRooms(place, [PHONE_HALL])
  assert.equal(roomsText(phoneSettings(phone, world, { waiting: HALL_WALK, owed: [PHONE_HALL] }).rooms), '3 rooms')
})

test('a floor of the waiting room\'s name leaves it counted, as the panel lists no floor nobody has scanned', () => {
  const { place: flat, world } = testFlat(false)
  const place = { ...flat, areas: [...(flat.areas ?? []), { areaId: 'hall-floor', name: 'Hall', kind: 'floor', parentAreaId: 'site' }] } as Project
  const phone = withWaitingRooms(place, [PHONE_HALL])
  const counted = roomsText(phoneSettings(phone, world, { waiting: HALL_WALK, owed: [PHONE_HALL] }).rooms)
  assert.equal(counted, '3 rooms')
  // Sent, the walk is filed in the floor of that name (addRoomToPlace), which the panel then lists with its scan.
  const sent = { ...world, scans: [...world.scans, { ...world.scans[0]!, scanId: 'scan-hall', areaId: 'hall-floor' }] } as WorldProject
  assert.equal(roomsText(panelModel.panelRoomCount(place, homeModel(place, sent))), counted)
})

test('two waiting rooms of one name are counted once, as the second walk sent is filed in the first one\'s room', () => {
  const { place, world } = testFlat(false)
  const again: NewRoom = { projectId: 'p1', area: { areaId: 'area-phone-2', name: 'Hall', kind: 'room', parentAreaId: null } }
  const walks: WaitingScan[] = [...HALL_WALK, { projectId: 'p1', areaId: 'area-phone-2', waits: true }]
  const phone = withWaitingRooms(place, [PHONE_HALL, again])
  assert.equal(roomsText(phoneSettings(phone, world, { waiting: walks, owed: [PHONE_HALL, again, PHONE_HALL] }).rooms), '3 rooms')
  assert.deepEqual([...waitingRoomsNamedTwice(phone, [PHONE_HALL, again])], ['area-phone-2'])
})

test('Home keeps the waiting rooms it read the places with, for Place settings', () => {
  // refresh() hands listPlaces the reader and keeps what it read once the run is still the latest; signing out clears it.
  assert.match(HOME_SCREEN, /const listing = await listPlaces\(store, undefined, readRooms && \(async \(\) => \(owed = await readRooms\(\)\)\)\)\n\s*if \(run !== reading\) return\n/)
  assert.match(HOME_SCREEN, /\n\s*places = listing\.places\n\s*owedRooms = owed\n/)
  assert.match(HOME_SCREEN, /\n\s*waiting = \[\]\n\s*owedRooms = \[\]\n/)
})
