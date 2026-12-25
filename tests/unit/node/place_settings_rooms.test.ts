/**
 * Place settings' "Rooms and floors" counts the rooms the editor's left panel lists, a room added and not scanned yet
 * included, in the editor and on the phone. Home on the phone lists only the rooms that hold a scan (homeModel), which
 * is where both counts came from before.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. This takes placePage from the source and runs it
 * with what it calls standing in, as picked_panel_wiring.test.ts does. The phone's settingsView is inside
 * createHomeScreen, so it is taken from home-screen.ts the same way.
 *
 * Run: node --no-warnings --test tests/unit/node/place_settings_rooms.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeModel, NO_ROOM_ID, placeMarks, suggestedFixes } from '../../../src/project/home-model.ts'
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

/** The phone's Place settings, settingsView in home-screen.ts, over one place and its world. */
function phoneSettings(place: Project, world: WorldProject): { rooms: number } {
  const from = HOME_SCREEN.indexOf('\n  const settingsView = (')
  assert.notEqual(from, -1, 'home-screen.ts has settingsView')
  const source = stripTypeScriptTypes(HOME_SCREEN.slice(from + 1, HOME_SCREEN.indexOf('\n  }\n', from) + 4))
  const names = [
    'worlds', 'homeModel', 'waiting', 'filed', 'places', 'typeWord', 'NO_ROOM_ID', 'panelRoomCount', 'placeMarks',
    'suggestedFixes', 'canEditPlace', 'canDeletePlace', 'deleting',
  ]
  const view = new Function(...names, `${source}\nreturn settingsView`)(
    new Map([[place.projectId, world]]), homeModel, [], () => null, [place], () => 'Home', NO_ROOM_ID,
    (panelModel as Record<string, unknown>)['panelRoomCount'], placeMarks, suggestedFixes, () => true, () => false, false,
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
