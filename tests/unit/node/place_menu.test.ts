/**
 * The editor's place menu (src/viewer/place-menu.ts) and the history it leaves (src/viewer/place-history.ts).
 *
 * Run: node --test tests/unit/node/place_menu.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { drawPlaceMenu, placeMenuView, PLACES_UNREAD } from '../../../src/viewer/place-menu.ts'
import { createPlaceHistory, placeAddress, roomAddress } from '../../../src/viewer/place-history.ts'
import type { Project } from '../../../src/world/types.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'

const at = (projectId: string, name: string, more: Partial<{ lat: number; lng: number; address: string; scanCount: number }> = {}) =>
  ({ projectId, name, lat: null, lng: null, address: null, scanCount: 1, ...more })
const project = (projectId: string, rooms: number, more: Partial<Project> = {}) =>
  ({ projectId, areas: [{ areaId: 'ground', name: 'Ground', kind: 'floor' }, ...Array.from({ length: rooms }, (_, n) => ({ areaId: `r${n}`, name: `Room ${n}`, kind: 'room' }))], ...more }) as unknown as Project

test('the open place is first, then the ones at its address and the ones near it, then the rest by name', () => {
  const view = placeMenuView(
    [
      at('z', 'Zoo'),
      at('far', 'Attic', { lat: 51.6, lng: -0.1 }),
      at('near', 'Shed', { lat: 51.5001, lng: -0.1 }),
      at('same', 'Workshop', { address: ' 1 Maple Row ' }),
      at('home', 'Home', { lat: 51.5, lng: -0.1, address: '1 maple row' }),
    ],
    [project('home', 5), project('same', 0), project('near', 1), project('far', 2), project('z', 1)],
    'home',
  )
  assert.deepEqual(view.own.map((row) => [row.name, row.meta, row.current]), [
    ['Home', '5 rooms.', true],
    ['Workshop', 'No rooms yet. Same address.', false],
    ['Shed', '1 room. 11 m away.', false],
    ['Attic', '2 rooms.', false],
    ['Zoo', '1 room.', false],
  ])
  assert.deepEqual([view.shared, view.older], [[], null])
})

test('an address that is not text, from a pin saved before the server took only text, is read as text and stops nothing', () => {
  // GET /project-locations answers a Place's pin address as it was stored (server/world/project_locations.ts).
  const pin = (projectId: string, name: string, address: unknown) => ({ ...at(projectId, name), address }) as unknown as ReturnType<typeof at>
  const view = placeMenuView(
    [pin('home', 'Home', 12), pin('shed', 'Shed', ' 12 '), pin('attic', 'Attic', 7), pin('barn', 'Barn', null)],
    [project('home', 1), project('shed', 0), project('attic', 0), project('barn', 0)],
    'home',
  )
  assert.deepEqual(view.own.map((row) => [row.name, row.meta]), [
    ['Home', '1 room.'],
    ['Shed', 'No rooms yet. Same address.'],
    ['Attic', 'No rooms yet'],
    ['Barn', 'No rooms yet'],
  ])
  // And an open place whose own address is the number: the others are still listed.
  assert.deepEqual(placeMenuView([pin('attic', 'Attic', 7), pin('home', 'Home', null)], [], 'attic').own.map((row) => row.name), ['Attic', 'Home'])
})

test('a place with no rooms says so in a sentence of its own, before how near it is', () => {
  const view = placeMenuView(
    [at('home', 'Home', { lat: 51.5, lng: -0.1 }), at('near', 'Shed', { lat: 51.5001, lng: -0.1 }), at('far', 'Attic')],
    [project('home', 1), project('near', 0), project('far', 0)],
    'home',
  )
  assert.deepEqual(view.own.map((row) => row.meta), ['1 room.', 'No rooms yet. 11 m away.', 'No rooms yet'])
})

test('places shared with the account are apart, with what it may do there', () => {
  const view = placeMenuView(
    [at('mine', 'Home'), at('shop', 'Corner shop')],
    [project('mine', 1, { access: { owned: true, role: 'owner' } }), project('shop', 2, { access: { owned: false, role: 'viewer' } })],
    'mine',
  )
  assert.deepEqual(view.own.map((row) => row.name), ['Home'])
  assert.deepEqual(view.shared.map((row) => [row.name, row.meta, row.role]), [['Corner shop', '2 rooms.', 'Can look']])
})

test('a place renamed in the editor is listed under its new name, at its new place in the order', () => {
  // The locations are read when a place opens; a rename updates the projects alone.
  const view = placeMenuView(
    [at('home', 'Home'), at('a', 'Attic'), at('b', 'Basement')],
    [project('home', 1), project('a', 1, { name: 'Workshop' }), project('b', 1)],
    'home',
  )
  assert.deepEqual(view.own.map((row) => row.name), ['Home', 'Basement', 'Workshop'])
})

test('scans no place holds are one row, there only when there are some or it is open', () => {
  const places = (scanCount: number) => [at('proj-default', 'Unassigned', { scanCount }), at('home', 'Home')]
  assert.equal(placeMenuView(places(0), [], 'home').older, null)
  assert.equal(placeMenuView(places(1), [], 'home').older?.name, '1 older scan not in a place')
  assert.deepEqual(placeMenuView(places(0), [], 'proj-default').older, { projectId: 'proj-default', name: 'Scans not in a place', meta: '', current: true })
})

test('the open place is listed, ticked, when the list of places couldn\'t be read, and the menu says the others couldn\'t be', () => {
  const open = at('home', 'Home', { scanCount: 3 })
  const view = placeMenuView(null, [], 'home', open)
  assert.deepEqual([view.own, view.shared, view.older, view.unread], [[{ projectId: 'home', name: 'Home', meta: '', current: true }], [], null, true])
  // The scans no place holds, open from a link, are their row.
  const loose = placeMenuView(null, [], 'proj-default', at('proj-default', 'Unassigned', { scanCount: 3 }))
  assert.deepEqual([loose.own, loose.older?.name, loose.older?.current], [[], '3 older scans not in a place', true])
  // A list that was read and has no row for the open place gets it first, as the phone's switcher does.
  const read = placeMenuView([at('a', 'Attic')], [project('home', 2)], 'home', open)
  assert.deepEqual([read.own.map((row) => [row.name, row.meta, row.current]), read.unread], [[['Home', '2 rooms.', true], ['Attic', '', false]], false])
  // The world of a place left behind isn't the open one.
  assert.deepEqual(placeMenuView(null, [], 'other', open).own, [])
  assert.equal(placeMenuView([open], [], 'home', open).own.length, 1)

  const doc = new FakeDocument()
  const list = doc.createElement('ul')
  drawPlaceMenu(list as unknown as HTMLElement, view, () => {})
  assert.deepEqual(list.children.map((item) => item.textContent), ['HomeOpen', PLACES_UNREAD])
  assert.equal(PLACES_UNREAD, 'Other places couldn\'t be listed.')
})

test('the editor tells the menu when the list of places couldn\'t be read, and which place is open', () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert.match(viewer, /fetchJson<ProjectLocationEntry\[\]>\('\/project-locations'\)\.catch\(\(\) => null\),\n[^\n]*\n\s*\]\)\n\s*if \(gen !== worldGen\) return\n\s*projectLocations = locations \?\? \[\]\n\s*placesListed = locations !== null\n/)
  assert.match(viewer, /placeMenuView\(placesListed \? projectLocations : null, knownProjects, activeProjectId, open\)/)
  assert.match(viewer, /const open = world && activeProjectId && world\.projectId === activeProjectId\n\s*\? \{ projectId: activeProjectId, name: world\.name, lat: null, lng: null, address: null, scanCount: world\.scans\.length \}/)
})

test('an address names one place, and keeps the link\'s token', () => {
  assert.equal(
    placeAddress('https://scan.local/editor?world=project-old&token=t&scan=s&frame=f&edit=1&debug=1', 'new'),
    'https://scan.local/editor?token=t&debug=1&project=new',
  )
})

/** A browser's history of one page, with Back and Forward as a person presses them. */
function browser(href: string) {
  const entries: Array<{ state: unknown; href: string }> = [{ state: null, href }]
  let index = 0
  let listener: (event: unknown) => void = () => {}
  const win = {
    location: { get href() { return entries[index]!.href } },
    history: {
      get state() { return entries[index]!.state },
      pushState(state: unknown, _title: string, next: string) { entries.splice(index + 1, Infinity, { state, href: next }); index += 1 },
      replaceState(state: unknown, _title: string, next?: string) { entries[index] = { state, href: next ?? entries[index]!.href } },
      go(delta: number) { index += delta; listener({ state: entries[index]!.state }) },
    },
    addEventListener(_type: string, handler: (event: unknown) => void) { listener = handler },
  }
  return { win: win as unknown as Parameters<typeof createPlaceHistory>[1], go: (delta: number) => win.history.go(delta), href: () => entries[index]!.href }
}

function editor(page: ReturnType<typeof browser>, first: string) {
  const state = { place: first, room: null as string | null, opened: [] as string[], mayLeave: true, asked: 0 }
  const open = (place: string, room: string | null = null) => { state.place = place; state.room = room; state.opened.push(place) }
  const openRoom = (room: string | null) => { state.room = room }
  const history = createPlaceHistory({ current: () => state.place, currentRoom: () => state.room, mayLeave: () => { state.asked += 1; return state.mayLeave }, open, openRoom }, page.win)
  return {
    state,
    pick: (place: string) => { history.visit(place); open(place) },
    go: (room: string | null) => { history.visitRoom(room); openRoom(room) },
    // Delete place: the next place opens in the deleted one's entry (viewer.ts removePlace).
    gone: (next: string) => { history.replace(next); open(next) },
  }
}

test('Back returns to the place before, under the address it was opened with, and Forward goes on', () => {
  const page = browser('https://scan.local/editor?world=project-a')
  const { state, pick } = editor(page, 'a')
  pick('b')
  pick('c')
  assert.equal(page.href(), 'https://scan.local/editor?project=c')
  page.go(-1)
  assert.deepEqual([state.place, page.href()], ['b', 'https://scan.local/editor?project=b'])
  page.go(-1)
  assert.deepEqual([state.place, page.href()], ['a', 'https://scan.local/editor?world=project-a'])
  page.go(2)
  assert.equal(state.place, 'c')
})

test('Back asks about unsaved changes, and Cancel keeps the place and its address', () => {
  const page = browser('https://scan.local/editor?project=a')
  const { state, pick } = editor(page, 'a')
  pick('b')
  pick('c')
  state.mayLeave = false
  page.go(-2)
  assert.deepEqual([state.place, page.href(), state.asked], ['c', 'https://scan.local/editor?project=c', 1])
  state.mayLeave = true
  page.go(-1)
  assert.equal(state.place, 'b')
})

test('Back returns to the room before without asking, and to the room a place was left on', () => {
  const page = browser('https://scan.local/editor?project=a')
  const { state, pick, go } = editor(page, 'a')
  go('kitchen')
  assert.equal(page.href(), 'https://scan.local/editor?project=a&room=kitchen')
  go('bedroom')
  pick('b')
  assert.equal(page.href(), 'https://scan.local/editor?project=b')
  page.go(-1)
  assert.deepEqual([state.place, state.room, state.asked], ['a', 'bedroom', 1])
  page.go(-1)
  assert.deepEqual([state.place, state.room, state.asked], ['a', 'kitchen', 1])
  page.go(-1)
  assert.deepEqual([state.room, page.href()], [null, 'https://scan.local/editor?project=a'])
})

test('after Delete place the address names the next place, and Back doesn\'t return to the deleted one', () => {
  const page = browser('https://scan.local/editor?project=a&token=t')
  const { state, pick, gone } = editor(page, 'a')
  pick('b')
  gone('c')
  assert.deepEqual([state.place, page.href()], ['c', 'https://scan.local/editor?project=c&token=t'])
  page.go(-1)
  assert.deepEqual([state.place, page.href()], ['a', 'https://scan.local/editor?project=a&token=t'])
  page.go(1)
  assert.deepEqual([state.place, page.href()], ['c', 'https://scan.local/editor?project=c&token=t'])
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert.match(viewer, /if \(next\) \{\n(?:\s*\/\/[^\n]*\n)*\s*placeHistory\.replace\(next\.projectId\)\n\s*openPlace\(next\.projectId\)\n/)
})

test('the whole place has no room in its address', () => {
  assert.equal(roomAddress('https://scan.local/editor?project=a&room=hall&token=t', null), 'https://scan.local/editor?project=a&token=t')
  assert.equal(roomAddress('https://scan.local/editor?project=a', 'no-room'), 'https://scan.local/editor?project=a&room=no-room')
  assert.equal(placeAddress('https://scan.local/editor?project=a&room=hall', 'b'), 'https://scan.local/editor?project=b')
})
