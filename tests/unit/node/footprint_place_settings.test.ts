/**
 * A place's Details tab (wave 29's Place settings, docs/factory/29-footprint-redesign/0005) and the menu: the words, the marks and the
 * suggested fixes read from a place and its world, Delete place's requests in their order and the pages drawn on the
 * fake DOM (tests/support/fake-dom.ts). tests/mock-footprint-settings.spec.ts walks the same in Chromium.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { placeMarks, suggestedFixes } from '../../../src/project/home-model.ts'
import { deletePlace } from '../../../src/project/place-list.ts'
import { mountHome, type HomeHandlers, type HomeState } from '../../../src/ui/fp/home.ts'
import { openMenu } from '../../../src/ui/fp/menu.ts'
import { openPlaceNameSheet, openPlaceTypeSheet, placeDetails, type PlaceDetailsHandlers, type PlaceDetailsView } from '../../../src/ui/fp/place-details.ts'
import { deletePlaceBody, deletePlaceTitle, marksText, placeDeletedText, placeNotDeletedText, roomsText } from '../../../src/ui/fp/settings-copy.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { PLACE_REGISTER_PROPOSAL_ARTIFACT } from '../../../src/world/register-proposal.ts'
import type { Project, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const text = (element: FakeElement | null | undefined) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('Place settings\' values: 4 rooms, Marks 2, left in Kitchen', () => {
  assert.equal(roomsText(4), '4 rooms')
  assert.equal(roomsText(1), '1 room')
  assert.equal(roomsText(0), 'No rooms yet')
  assert.equal(marksText(2, 'Kitchen'), '2, left in Kitchen')
  assert.equal(marksText(3, null), '3')
})

test('Delete place explains what must be moved or removed separately', () => {
  assert.equal(deletePlaceTitle('Home'), 'Delete Home?')
  assert.equal(deletePlaceBody('beta-red'), "This deletes the place, its rooms and reference photos from beta-red. Move or delete its scans and linked places first. This can't be undone. If it was published to Companion Memory, that copy and its shares stay until you remove it there, under Scanned Places.")
  assert.equal(placeDeletedText('Home'), 'Home deleted.')
  assert.equal(placeNotDeletedText('Home', 'has-places'), 'Home has places inside it. Take them out of it in the editor first.')
  assert.equal(placeNotDeletedText('Home', 'has-scans'), 'Home still has scans. Move or delete them individually first.')
})

// ── What a place says ─────────────────────────────────────────────────────────────────────────────────────────────

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 1, 1]

function place(overrides: Partial<Project> = {}): Project {
  return {
    projectId: 'home',
    name: 'Home',
    floors: [],
    areas: [
      { areaId: 'site', name: 'Whole place', kind: 'site' },
      { areaId: 'living', name: 'Living room', kind: 'room' },
      { areaId: 'kitchen', name: 'Kitchen', kind: 'room' },
    ],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as unknown as Project
}

function scan(scanId: string, areaId: string | null, capturedAt: string, frameId?: string): ScanManifest {
  return { scanId, filename: `${scanId}.glb`, areaId, capturedAt, localToWorld: IDENTITY, ...(frameId ? { calibrationFrameId: frameId } : {}) } as unknown as ScanManifest
}

const TWO_POINT = {
  version: 1,
  createdAt: '2026-12-01T10:00:00Z',
  method: 'two-point-ground',
  landmark: [0, 0, 0],
  headingMarker: [0, 0, 1],
  separationM: 1,
  toleranceM: 0.05,
  anchorBearingDeg: 0,
  frameId: 'f1',
}

test('Marks: two, left in the room of the first scan lined up against the frame', () => {
  const scans = [
    scan('s3', 'living', '2026-12-09T10:00:00Z', 'f1'),
    scan('s1', 'kitchen', '2026-12-01T10:05:00Z', 'f1'),
    scan('s0', 'living', '2026-11-30T10:00:00Z'),
  ]
  assert.deepEqual(placeMarks(place({ spatialFrame: TWO_POINT } as Partial<Project>), { scans }), { count: 2, room: 'Kitchen' })
  // A check point is a third mark.
  const checked = { ...TWO_POINT, checkPoints: [{ position: [1, 0, 1] }] }
  assert.deepEqual(placeMarks(place({ spatialFrame: checked } as Partial<Project>), { scans }), { count: 3, room: 'Kitchen' })
  // A frame from before frame ids, no world or no scan in a room: the count alone.
  const { frameId: _id, ...unnamed } = TWO_POINT
  assert.deepEqual(placeMarks(place({ spatialFrame: unnamed } as Partial<Project>), { scans }), { count: 2, room: null })
  assert.deepEqual(placeMarks(place({ spatialFrame: TWO_POINT } as Partial<Project>), null), { count: 2, room: null })
  assert.deepEqual(placeMarks(place({ spatialFrame: TWO_POINT } as Partial<Project>), { scans: [scan('s1', null, '2026-12-01T10:05:00Z', 'f1')] }), { count: 2, room: null })
  // The one-point tier has one mark; a place with no frame has none.
  const onePoint = { version: 1, createdAt: 'x', method: 'ground-tap-compass', anchorBearingDeg: 90 }
  assert.deepEqual(placeMarks(place({ spatialFrame: onePoint } as Partial<Project>), { scans }), { count: 1, room: null })
  assert.equal(placeMarks(place(), { scans }), null)
})

function registerJob(jobId: string, scanId: string, movingAt: number[], status: 'proposed' | 'refused' = 'proposed'): WorldJob {
  return {
    jobId,
    type: 'place-register',
    status: 'completed',
    scanId,
    artifacts: [{
      type: PLACE_REGISTER_PROPOSAL_ARTIFACT,
      label: 'Alignment check',
      metadata: {
        proposal: status === 'proposed'
          ? { status, transform: MOVED, score: 0.8, overlapFraction: 0.9, inlierResidualM: 0.03 }
          : { status, transform: null, score: 0.2, overlapFraction: 0.1, inlierResidualM: null },
        moving: { scanId, filename: `${scanId}.glb`, name: 'Kitchen', localToWorld: movingAt },
        reference: { scanId: 'ref', filename: 'ref.glb', name: 'Living room', localToWorld: IDENTITY },
      },
    }],
  } as unknown as WorldJob
}

test('Suggested fixes: the newest check of each scan that can still be applied', () => {
  const scans = [scan('ref', 'living', '2026-12-01T10:00:00Z'), scan('a', 'kitchen', '2026-12-02T10:00:00Z'), scan('b', 'kitchen', '2026-12-03T10:00:00Z')]
  const world = (jobs: WorldJob[], editPatches: unknown[] = []) => ({ scans, jobs, editPatches } as unknown as WorldProject)
  assert.equal(suggestedFixes(world([registerJob('j1', 'a', IDENTITY), registerJob('j2', 'b', IDENTITY)])), 2)
  // Newest first: a refusal after a proposal for the same scan leaves nothing to apply.
  assert.equal(suggestedFixes(world([registerJob('j3', 'a', IDENTITY, 'refused'), registerJob('j1', 'a', IDENTITY)])), 0)
  // A scan that moved since the check is not a fix to look at. Neither is a check already applied.
  assert.equal(suggestedFixes(world([registerJob('j1', 'a', MOVED)])), 0)
  const applied = { scope: 'scan', provenance: { source: 'place-register', jobId: 'j1' } }
  assert.equal(suggestedFixes(world([registerJob('j1', 'a', IDENTITY)], [applied])), 0)
  assert.equal(suggestedFixes(world([])), 0)
})

// ── Delete place's requests ───────────────────────────────────────────────────────────────────────────────────────

function server(answers: Record<string, Array<{ status: number, body?: unknown } | null>>) {
  const sent: string[] = []
  const send = async (method: 'DELETE', path: string): Promise<Response | null> => {
    sent.push(`${method} ${path}`)
    const queue = answers[path] ?? []
    const answer = queue.length > 1 ? queue.shift()! : queue[0]
    if (answer === null) return null
    const reply = answer ?? { status: 200 }
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status })
  }
  return { sent, send }
}

test('Delete place only asks the server to remove the place, even when its cached scans have moved', async () => {
  const api = server({ '/projects/home%201': [{ status: 200, body: { ok: true } }] })
  assert.deepEqual(await deletePlace('home 1', api.send, async () => false), { ok: true })
  assert.deepEqual(api.sent, ['DELETE /projects/home%201'])
})

test('Delete place does not cascade or retry after the server reports a conflict', async () => {
  for (const [body, reason] of [
    [{ childCount: 2 }, 'has-places'],
    [{ scanCount: 1 }, 'has-scans'],
    [{ code: 'job-running' }, 'refused'],
    [{ error: 'transfer pending' }, 'refused'],
  ] as const) {
    const api = server({ '/projects/home': [{ status: 409, body }, { status: 200, body: { ok: true } }] })
    assert.deepEqual(await deletePlace('home', api.send, async () => false), { ok: false, reason })
    assert.deepEqual(api.sent, ['DELETE /projects/home'])
  }
})

test('Delete place requires an explicit acknowledgement before discarding the local mirror', async () => {
  const offline = server({ '/projects/home': [null] })
  assert.deepEqual(await deletePlace('home', offline.send, async () => false), { ok: false, reason: 'needs-connection' })
  for (const status of [200, 202, 404, 500]) {
    const failed = server({ '/projects/home': [{ status }] })
    assert.deepEqual(await deletePlace('home', failed.send, async () => false), { ok: false, reason: 'refused' })
  }
})

test('Delete place leaves the place intact if local work is pending or the outbox could not be checked', async () => {
  const api = server({})
  for (const pending of [async () => true, async () => { throw new Error('outbox unavailable') }]) {
    assert.deepEqual(await deletePlace('home', api.send, pending), { ok: false, reason: 'pending' })
  }
  assert.deepEqual(api.sent, [])
})

// ── The pages ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pages and sheets open on the page's back stack, which is window.history's. */
function pageWithHistory() {
  const history = new FakeHistory()
  Object.assign(globalThis, {
    window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} },
  })
  return new FakeDocument()
}

const VIEW: PlaceDetailsView = {
  name: 'Home',
  type: 'Home',
  address: null,
  notes: null,
  onMap: false,
  scanOnMap: false,
  parent: null,
  rooms: 4,
  things: 12,
  scans: 5,
  lastScanned: Date.now(),
  added: new Date(2025, 11, 9).getTime(),
  role: null,
  marks: { count: 2, room: 'Kitchen' },
  fixes: 1,
  canEdit: true,
  canDelete: true,
  canShareWithAi: true,
  deleting: false,
}

/** Details drawn in the page, as Home's tab holds it. */
function drawDetails(doc: FakeDocument, view: PlaceDetailsView, does: PlaceDetailsHandlers) {
  const pane = placeDetails(asDocument(doc), does)
  doc.body.append(pane.element as unknown as FakeElement)
  pane.update(view)
  return pane
}

function handlers(answers: { rename?: string | null, setType?: string | null } = {}): { calls: string[], handlers: PlaceDetailsHandlers } {
  const calls: string[] = []
  return {
    calls,
    handlers: {
      rename: async (name) => { calls.push(`rename:${name}`); return answers.rename ?? null },
      setType: async (word) => { calls.push(`setType:${word}`); return answers.setType ?? null },
      setAddress: async (address) => { calls.push(`setAddress:${address}`); return null },
      setNotes: async (notes) => { calls.push(`setNotes:${notes}`); return null },
      show: (list) => { calls.push(`show:${list}`) },
      openEditor: () => { calls.push('openEditor') },
      ownAi: () => { calls.push('ownAi') },
      deletePlace: () => { calls.push('deletePlace') },
    },
  }
}

const rows = (doc: FakeDocument) => doc.body.querySelectorAll('.fp-place-settings .fp-row')
const rowTitled = (doc: FakeDocument, title: string) => rows(doc).find((row) => text(row.querySelector('.fp-row-title')) === title)
const chevron = (row: FakeElement | undefined) => !!row?.querySelector('.fp-row-trail')

test('Details: everything the place says of itself in one pane, each row with its value, then Delete place', () => {
  const doc = pageWithHistory()
  drawDetails(doc, VIEW, handlers().handlers)
  assert.deepEqual(rows(doc).map((row) => [text(row.querySelector('.fp-row-title')), text(row.querySelector('.fp-row-value'))]), [
    ['Name', 'Home'],
    ['Type', 'Home'],
    ['Address', 'Not set'],
    ['Notes', 'Add'],
    ['Rooms and floors', '4 rooms'],
    ['Things', '12'],
    ['Scans', '5'],
    ['Last scanned', 'Today'],
    ['Added', '9 Dec 2025'],
    ['On the map', 'Not on the map'],
    ['Part of a bigger place', 'None'],
    ['Marks', '2, left in Kitchen'],
    ['Suggested fixes', '1'],
    ['Use your own AI', ''],
    ['Delete place', ''],
  ])
  assert.deepEqual(doc.body.querySelectorAll('.fp-place-settings .fp-h-section').map((heading) => text(heading)), ['What\'s here', 'Location', 'Lining up'])
  // Marks is a fact: no chevron, its value lined up with the others.
  assert.equal(chevron(rowTitled(doc, 'Marks')), false)
  assert.ok(rowTitled(doc, 'Marks')!.querySelector('.fp-row-value.no-trail'))
  assert.equal(chevron(rowTitled(doc, 'Suggested fixes')), true)
  assert.ok(rowTitled(doc, 'Delete place')!.classList.contains('is-danger'))
})

test('Rooms and Things open their tab, the rows the phone doesn\'t edit open the editor, Delete place asks the screen', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  drawDetails(doc, VIEW, h)
  for (const title of ['Rooms and floors', 'Things', 'On the map', 'Part of a bigger place', 'Suggested fixes', 'Use your own AI', 'Delete place']) rowTitled(doc, title)!.click()
  assert.deepEqual(calls, ['show:rooms', 'show:things', 'openEditor', 'openEditor', 'openEditor', 'ownAi', 'deletePlace'])
  // The rest are facts.
  for (const title of ['Scans', 'Last scanned', 'Added', 'Marks']) assert.equal(chevron(rowTitled(doc, title)), false, title)
})

test('Address and Notes: a sheet with the words there now; Save saves them, and an emptied field takes them away', async () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  drawDetails(doc, { ...VIEW, notes: 'Key under the mat' }, h)
  const field = (sheet: string) => doc.body.querySelector(`.fp-place-${sheet} textarea`) as unknown as { value: string }
  assert.equal(text(rowTitled(doc, 'Notes')!.querySelector('.fp-row-meta')), 'Key under the mat')
  rowTitled(doc, 'Notes')!.click()
  assert.equal(field('notes').value, 'Key under the mat')
  field('notes').value = ' '
  doc.getElementById('place-notes-save')!.click()
  await settle()
  rowTitled(doc, 'Address')!.click()
  field('address').value = ' 1 Example Street '
  doc.getElementById('place-address-save')!.click()
  await settle()
  assert.deepEqual(calls, ['setNotes:', 'setAddress:1 Example Street'])
})

test('a place it can\'t edit shows its name and type as facts and has no Delete place', () => {
  const doc = pageWithHistory()
  const page = drawDetails(doc, { ...VIEW, canEdit: false, canDelete: false, canShareWithAi: false, fixes: 0, marks: null, address: '1 Example Street', onMap: true, parent: 'Example Building', role: 'Can look', lastScanned: null }, handlers().handlers)
  assert.equal(chevron(rowTitled(doc, 'Name')), false)
  assert.equal(chevron(rowTitled(doc, 'Type')), false)
  assert.equal(rowTitled(doc, 'Delete place'), undefined)
  assert.equal(rowTitled(doc, 'Use your own AI'), undefined)
  assert.equal(text(rowTitled(doc, 'Address')!.querySelector('.fp-row-meta')), '1 Example Street')
  assert.equal(chevron(rowTitled(doc, 'Address')), false)
  assert.equal(text(rowTitled(doc, 'Notes')!.querySelector('.fp-row-value')), 'None')
  assert.equal(text(rowTitled(doc, 'Shared with you')!.querySelector('.fp-row-value')), 'Can look')
  assert.equal(text(rowTitled(doc, 'Last scanned')!.querySelector('.fp-row-value')), 'Not yet')
  assert.equal(text(rowTitled(doc, 'On the map')!.querySelector('.fp-row-value')), 'Placed')
  assert.equal(text(rowTitled(doc, 'Part of a bigger place')!.querySelector('.fp-row-value')), 'Example Building')
  assert.equal(text(rowTitled(doc, 'Marks')!.querySelector('.fp-row-value')), 'None')
  // No fixes to look at: nothing to open.
  assert.equal(text(rowTitled(doc, 'Suggested fixes')!.querySelector('.fp-row-value')), 'None')
  assert.equal(chevron(rowTitled(doc, 'Suggested fixes')), false)
  // Unread, the row isn't drawn; a type never set reads Not set.
  page.update({ ...VIEW, fixes: null, type: null, things: null, scans: null, added: null, scanOnMap: true })
  for (const title of ['Suggested fixes', 'Things', 'Scans', 'Last scanned', 'Added']) assert.equal(rowTitled(doc, title), undefined, title)
  assert.equal(text(rowTitled(doc, 'On the map')!.querySelector('.fp-row-value')), 'From a scan')
  assert.equal(text(rowTitled(doc, 'Type')!.querySelector('.fp-row-value')), 'Not set')
  // While it is deleted, Delete place says it is busy.
  page.update({ ...VIEW, deleting: true })
  assert.equal(rowTitled(doc, 'Delete place')!.getAttribute('aria-busy'), 'true')
})

test('Name: the field holds the name; an empty one says so. Save saves the new one', async () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  drawDetails(doc, VIEW, h)
  rowTitled(doc, 'Name')!.click()
  const sheet = doc.body.querySelector('.fp-place-name')!
  const input = sheet.querySelector('input')!
  assert.equal(text(sheet.querySelector('.fp-sheet-title')), 'Name')
  assert.equal((input as unknown as { value: string }).value, 'Home')
  ;(input as unknown as { value: string }).value = '  '
  doc.getElementById('place-name-save')!.click()
  await settle()
  assert.match(text(sheet), /Give the place a name\./)
  assert.deepEqual(calls, [])
  ;(input as unknown as { value: string }).value = 'Cottage'
  doc.getElementById('place-name-save')!.click()
  await settle()
  assert.deepEqual(calls, ['rename:Cottage'])
})

test('Name and Type say why a save failed and stay open', async () => {
  const doc = pageWithHistory()
  let renamed = 0
  const sheet = openPlaceNameSheet(asDocument(doc), 'Home', async () => { renamed += 1; return 'Could not save this place. Try again.' })
  const input = doc.body.querySelector('.fp-place-name input')!
  ;(input as unknown as { value: string }).value = 'Cottage'
  doc.getElementById('place-name-save')!.click()
  await settle()
  assert.equal(renamed, 1)
  assert.equal(sheet.open, true)
  assert.match(text(doc.body.querySelector('.fp-place-name')), /Could not save this place\. Try again\./)

  const words: string[] = []
  const types = openPlaceTypeSheet(asDocument(doc), 'Home', async (word) => { words.push(word); return 'Could not save this place. Try again.' })
  const chips = doc.body.querySelectorAll('.fp-place-type .fp-chip')
  assert.deepEqual(chips.map((chip) => text(chip)), ['Home', 'Workshop', 'Shop', 'Rental', 'Office', 'Other'])
  assert.equal(chips[0]!.getAttribute('aria-pressed'), 'true')
  chips[1]!.click()
  doc.getElementById('place-type-save')!.click()
  await settle()
  assert.deepEqual(words, ['Workshop'])
  assert.equal(types.open, true)
  assert.match(text(doc.body.querySelector('.fp-place-type')), /Could not save this place\. Try again\./)
})

test('Type: the chosen word is saved and the sheet closes; the same type closes it with nothing sent', async () => {
  const doc = pageWithHistory()
  const words: string[] = []
  const sheet = openPlaceTypeSheet(asDocument(doc), 'Home', async (word) => { words.push(word); return null })
  doc.body.querySelectorAll('.fp-place-type .fp-chip')[4]!.click()
  doc.getElementById('place-type-save')!.click()
  await settle()
  assert.deepEqual(words, ['Office'])
  assert.equal(sheet.open, false)
  const same = openPlaceTypeSheet(asDocument(doc), 'Home', async (word) => { words.push(word); return null })
  // The first sheet is still on its way out, with a button of the same id.
  ;(same.element as unknown as FakeElement).querySelector('#place-type-save')!.click()
  await settle()
  assert.equal(same.open, false)
  assert.deepEqual(words, ['Office'])
})

// ── The menu ──────────────────────────────────────────────────────────────────────────────────────────────────────────

test('the menu: its items with a hairline before the destructive one, arrows move, a choice closes it first', () => {
  const doc = pageWithHistory()
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const anchor = doc.createElement('button')
  anchor.textContent = 'More'
  doc.body.append(anchor)
  const ran: string[] = []
  const menu = openMenu(asDocument(doc), anchor as unknown as HTMLElement, [
    { label: 'Place settings', icon: 'settings', run: () => { ran.push(`settings:${String(menu.open)}`) } },
    { label: 'Delete place', icon: 'trash-2', danger: true, separated: true, run: () => { ran.push('delete') } },
  ], stack)
  const list = doc.body.querySelector('[role="menu"]')!
  const items = list.querySelectorAll('[role="menuitem"]')
  assert.deepEqual(items.map((item) => text(item)), ['Place settings', 'Delete place'])
  assert.ok(list.querySelector('.fp-menu-sep'))
  assert.ok(items[1]!.classList.contains('is-danger'))
  assert.equal(list.getAttribute('aria-label'), 'More')
  assert.equal(anchor.getAttribute('aria-expanded'), 'true')
  assert.equal(doc.activeElement, items[0])
  list.dispatchEvent(new FakeEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
  assert.equal(doc.activeElement, items[1])
  list.dispatchEvent(new FakeEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
  assert.equal(doc.activeElement, items[0])
  items[0]!.click()
  assert.deepEqual(ran, ['settings:false'])
  assert.equal(menu.open, false)
  assert.equal(doc.body.querySelector('[role="menu"]'), null)
  assert.equal(anchor.getAttribute('aria-expanded'), 'false')
})

function drawHome(more: Partial<HomeHandlers> = {}) {
  const doc = pageWithHistory()
  const container = doc.createElement('div')
  const start = doc.createElement('button')
  container.append(start)
  doc.body.append(container)
  const ignore = () => {}
  const home = mountHome(asDocument(doc), container as unknown as HTMLElement, start as unknown as HTMLButtonElement, {
    settings: ignore, connect: ignore, setUpServer: ignore, signIn: ignore, tryServer: () => Promise.resolve(), sendNow: () => Promise.resolve(), switchPlace: ignore, lookAround: ignore, openRoom: ignore, lineUp: ignore, way: ignore,
    share: () => {},
    openThing: ignore, checkThese: ignore, thingPhoto: () => Promise.resolve(null),
    ...more,
  })
  return { doc, home }
}

const HOME_STATE: HomeState = {
  placeName: 'Home',
  model: { projectId: 'home', rooms: [], things: 0, tray: [] },
  offline: false,
  noServer: false,
  problem: null,
  serverAddress: 'https://beta-red.example',
  live: true,
  rebuilds: 'unknown',
  serverName: 'beta-red',
}

test('Home: Details is the first tab, drawn once the place is on the server, and another place opens on its rooms', () => {
  const { handlers: h } = handlers()
  const { doc, home } = drawHome({ details: () => h })
  const tab = () => doc.getElementById('home-switch')!.querySelectorAll('[role="radio"]')[0]!
  const hidden = (id: string) => (doc.getElementById(id) as unknown as { hidden: boolean }).hidden
  home.update(HOME_STATE)
  assert.equal((tab() as unknown as { hidden: boolean }).hidden, true, 'the Home a first save makes has nothing to say yet')
  assert.equal(hidden('home-switch'), true)
  home.update({ ...HOME_STATE, details: VIEW })
  assert.equal(hidden('home-switch'), false)
  assert.equal(text(tab()), 'Details')
  assert.equal(hidden('home-tab-rooms'), false, 'Rooms shows first')
  assert.equal(doc.getElementById('home-details'), null, 'and Details is not drawn until it is pressed')
  tab().click()
  assert.equal(hidden('home-tab-details'), false)
  assert.equal(hidden('home-tab-rooms'), true)
  assert.equal(text(rowTitled(doc, 'Rooms and floors')!.querySelector('.fp-row-value')), '4 rooms')
  home.update({ ...HOME_STATE, details: { ...VIEW, rooms: 5 } })
  assert.equal(text(rowTitled(doc, 'Rooms and floors')!.querySelector('.fp-row-value')), '5 rooms', 'it keeps up with the place')
  home.update({ ...HOME_STATE, model: { projectId: 'shop', rooms: [], things: 0, tray: [] }, details: VIEW })
  assert.equal(hidden('home-tab-rooms'), false)
  home.showList('details')
  assert.equal(hidden('home-tab-details'), false)
})

// ── Back from the editor ──────────────────────────────────────────────────────────────────────────────────────────────

test('Back from the editor that Details opened shows Details again once and only for that place', () => {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  const main = read('src/main.ts')
  const fn = (name: string) => {
    const from = main.indexOf(`\nfunction ${name}(`)
    assert.ok(from > 0, `main.ts declares ${name}`)
    return stripTypeScriptTypes(main.slice(from + 1, main.indexOf('\n}\n', from) + 3))
  }
  // The page's address and history: Home with a place settings layer's entry on top.
  const page = { href: 'https://scan.example/?mock=xr8', state: { layer: 1 } as unknown, replaced: 0 }
  const location = { get href() { return page.href } }
  const history = {
    get state() { return page.state },
    replaceState(state: unknown, _unused: string, url: URL) { page.state = state; page.href = String(url); page.replaced += 1 },
  }
  // The page's pageshow listeners: a page that comes back from the back-forward cache runs them and nothing else.
  const shown: Array<(event: { persisted: boolean }) => void> = []
  const addEventListener = (type: string, listener: (event: { persisted: boolean }) => void, options?: { once?: boolean }) => {
    assert.equal(type, 'pageshow')
    assert.equal(options?.once, true)
    shown.push(listener)
  }
  const run = new Function('location', 'history', 'addEventListener', `${fn('markPlaceSettingsBack')}\n${fn('takePlaceSettingsFirst')}\nreturn { markPlaceSettingsBack, takePlaceSettingsFirst }`)(location, history, addEventListener) as {
    markPlaceSettingsBack(projectId: string): void
    takePlaceSettingsFirst(): { projectId: string } | null
  }
  assert.equal(run.takePlaceSettingsFirst(), null, 'Home loaded any other way opens nothing')
  page.href = 'https://scan.example/?mock=xr8&settings=1'
  assert.equal(run.takePlaceSettingsFirst(), null, 'nor does Settings\' own address')
  page.href = 'https://scan.example/?mock=xr8'
  run.markPlaceSettingsBack('proj-flat')
  assert.equal(page.href, 'https://scan.example/?mock=xr8&project=proj-flat&placeSettings=1', 'the entry the editor leaves from names the place and the page')
  assert.deepEqual(page.state, { layer: 1 }, 'and keeps its place in the back stack')
  // Back from the editor loads that address: Home takes it off once.
  assert.deepEqual(run.takePlaceSettingsFirst(), { projectId: 'proj-flat' })
  // `project=` goes too: left on, a later reload (a walk's Finish, Try again) would open this place over the one chosen since.
  assert.equal(page.href, 'https://scan.example/?mock=xr8', 'a reload shows Home')
  assert.equal(run.takePlaceSettingsFirst(), null)
  // A browser that keeps Home in its back-forward cache shows it again as it was left and loads nothing. The mark comes
  // off on that pageshow, so a reload after a switch opens the place switched to.
  shown.length = 0
  run.markPlaceSettingsBack('proj-flat')
  assert.equal(shown.length, 1, 'the mark waits for the page to be shown again')
  shown[0]?.({ persisted: true })
  assert.equal(page.href, 'https://scan.example/?mock=xr8', 'Home back from the cache takes the mark off')

  // main.ts marks the entry for every row of Place settings that opens the editor and hands Home what it took off.
  assert.match(main, /openEditor: \(projectId\) => \{\n\s+markPlaceSettingsBack\(projectId\)\n\s+openEditorOn\(projectId\)\n\s+\}/)
  assert.match(main, /placeSettingsFirst: takePlaceSettingsFirst\(\),/)
  // Home opens it after the place's read, beside the room the 3D view's Back names and only for the place it names.
  const home = read('src/ui/fp/home-screen.ts')
  assert.match(home, /openRoomFirst\(\)\n\s+openPlaceSettingsFirst\(\)\n/)
  assert.match(home, /placeSettingsFirst = null\n\s+if \(current\.projectId === owed\.projectId\) options\.home\.showList\('details'\)/)
})
