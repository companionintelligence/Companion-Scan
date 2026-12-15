/**
 * Place settings and Home's More (wave 29, docs/factory/29-footprint-redesign/0005): the words, the marks and the
 * suggested fixes read from a place and its world, Delete place's requests in their order and the pages drawn on the
 * fake DOM (tests/support/fake-dom.ts). tests/mock-footprint-settings.spec.ts walks the same in Chromium.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { placeMarks, suggestedFixes } from '../../../src/project/home-model.ts'
import { DELETE_PLACE_TRIES, DELETE_PLACE_WAIT_MS, deletePlace } from '../../../src/project/place-list.ts'
import { mountHome, type HomeHandlers, type HomeState } from '../../../src/ui/fp/home.ts'
import { openMenu } from '../../../src/ui/fp/menu.ts'
import { openPlaceNameSheet, openPlaceSettings, openPlaceTypeSheet, type PlaceSettingsHandlers, type PlaceSettingsView } from '../../../src/ui/fp/place-settings.ts'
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

test('Delete place\'s confirm, as the design words it for 4 rooms and 44 things, then for less', () => {
  assert.equal(deletePlaceTitle('Home'), 'Delete Home?')
  assert.equal(
    deletePlaceBody(4, 6, 44, 'beta-red'),
    'Its 4 rooms with their scans and photos and its 44 things are deleted from beta-red. This can\'t be undone.',
  )
  assert.equal(deletePlaceBody(1, 1, null, 'beta-red'), 'Its 1 room with its scans and photos is deleted from beta-red. This can\'t be undone.')
  assert.equal(deletePlaceBody(1, 2, 1, 'beta-red'), 'Its 1 room with its scans and photos and its 1 thing are deleted from beta-red. This can\'t be undone.')
  assert.equal(deletePlaceBody(0, 2, 0, 'beta-red'), 'Its 2 scans with their photos are deleted from beta-red. This can\'t be undone.')
  assert.equal(deletePlaceBody(0, 0, null, 'beta-red'), 'It\'s deleted from beta-red. This can\'t be undone.')
  assert.equal(placeDeletedText('Home'), 'Home deleted.')
  assert.equal(placeNotDeletedText('Home', 'has-places'), 'Home has places inside it. Take them out of it in the editor first.')
  assert.equal(placeNotDeletedText('Home', 'still-deleting'), 'Some of Home\'s scans are still being deleted. Try again in a moment.')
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
  const waits: number[] = []
  const wait = async (ms: number) => { waits.push(ms) }
  return { sent, send, waits, wait }
}

test('Delete place: each scan, then the place; a scan already gone is deleted', async () => {
  const api = server({ '/scans/a.glb': [{ status: 200 }], '/scans/b%201.glb': [{ status: 404 }], '/projects/home': [{ status: 200, body: { ok: true } }] })
  assert.deepEqual(await deletePlace('home', ['a.glb', 'b 1.glb'], api.send, api.wait), { ok: true })
  assert.deepEqual(api.sent, ['DELETE /scans/a.glb', 'DELETE /scans/b%201.glb', 'DELETE /projects/home'])
  // A place the server no longer has is gone.
  const gone = server({ '/projects/home': [{ status: 404 }] })
  assert.deepEqual(await deletePlace('home', [], gone.send, gone.wait), { ok: true })
})

test('Delete place waits for a scan a job is still ending, then stops asking', async () => {
  const counted = { status: 409, body: { error: 'project has scans', scanCount: 1 } }
  const api = server({ '/scans/a.glb': [{ status: 202 }], '/projects/home': [counted, counted, { status: 200 }] })
  assert.deepEqual(await deletePlace('home', ['a.glb'], api.send, api.wait), { ok: true })
  assert.deepEqual(api.waits, [DELETE_PLACE_WAIT_MS, DELETE_PLACE_WAIT_MS])
  const stuck = server({ '/scans/a.glb': [{ status: 202 }], '/projects/home': [counted] })
  assert.deepEqual(await deletePlace('home', ['a.glb'], stuck.send, stuck.wait), { ok: false, reason: 'still-deleting' })
  assert.equal(stuck.sent.filter((line) => line === 'DELETE /projects/home').length, DELETE_PLACE_TRIES)
})

test('Delete place stops where the server says no', async () => {
  // A scan it kept: the place isn't asked for.
  const kept = server({ '/scans/a.glb': [{ status: 409, body: { error: 'restored' } }] })
  assert.deepEqual(await deletePlace('home', ['a.glb', 'b.glb'], kept.send, kept.wait), { ok: false, reason: 'refused' })
  assert.deepEqual(kept.sent, ['DELETE /scans/a.glb'])
  // Places inside it.
  const parent = server({ '/projects/home': [{ status: 409, body: { error: 'project has linked child Places', childCount: 2 } }] })
  assert.deepEqual(await deletePlace('home', [], parent.send, parent.wait), { ok: false, reason: 'has-places' })
  // A scan its world didn't list: asking again changes nothing.
  const unlisted = server({ '/projects/home': [{ status: 409, body: { error: 'project has scans', scanCount: 1 } }] })
  assert.deepEqual(await deletePlace('home', [], unlisted.send, unlisted.wait), { ok: false, reason: 'refused' })
  assert.deepEqual(unlisted.waits, [])
  // No connection.
  const offline = server({ '/scans/a.glb': [null] })
  assert.deepEqual(await deletePlace('home', ['a.glb'], offline.send, offline.wait), { ok: false, reason: 'needs-connection' })
  const failed = server({ '/projects/home': [{ status: 500 }] })
  assert.deepEqual(await deletePlace('home', [], failed.send, failed.wait), { ok: false, reason: 'refused' })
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

const VIEW: PlaceSettingsView = {
  name: 'Home',
  type: 'Home',
  address: null,
  onMap: false,
  parent: null,
  rooms: 4,
  marks: { count: 2, room: 'Kitchen' },
  fixes: 1,
  canEdit: true,
  canDelete: true,
  deleting: false,
}

function handlers(answers: { rename?: string | null, setType?: string | null } = {}): { calls: string[], handlers: PlaceSettingsHandlers } {
  const calls: string[] = []
  return {
    calls,
    handlers: {
      rename: async (name) => { calls.push(`rename:${name}`); return answers.rename ?? null },
      setType: async (word) => { calls.push(`setType:${word}`); return answers.setType ?? null },
      openEditor: () => { calls.push('openEditor') },
      deletePlace: () => { calls.push('deletePlace') },
    },
  }
}

const rows = (doc: FakeDocument) => doc.body.querySelectorAll('.fp-place-settings .fp-row')
const rowTitled = (doc: FakeDocument, title: string) => rows(doc).find((row) => text(row.querySelector('.fp-row-title')) === title)
const chevron = (row: FakeElement | undefined) => !!row?.querySelector('.fp-row-trail')

test('A31 Place settings: every row with its value, Lining up, then Delete place', () => {
  const doc = pageWithHistory()
  openPlaceSettings(asDocument(doc), VIEW, handlers().handlers)
  assert.equal(text(doc.body.querySelector('.fp-place-settings h1')), 'Place settings')
  assert.equal(text(doc.body.querySelector('.fp-place-settings .fp-bar-btn.is-back')), 'Home')
  assert.deepEqual(rows(doc).map((row) => [text(row.querySelector('.fp-row-title')), text(row.querySelector('.fp-row-value'))]), [
    ['Name', 'Home'],
    ['Type', 'Home'],
    ['Address', 'Not set'],
    ['On the map', 'Not on the map'],
    ['Part of a bigger place', 'None'],
    ['Rooms and floors', '4 rooms'],
    ['Marks', '2, left in Kitchen'],
    ['Suggested fixes', '1'],
    ['Delete place', ''],
  ])
  assert.equal(text(doc.body.querySelector('.fp-place-settings .fp-h-section')), 'Lining up')
  // Marks is a fact: no chevron, its value lined up with the others.
  assert.equal(chevron(rowTitled(doc, 'Marks')), false)
  assert.ok(rowTitled(doc, 'Marks')!.querySelector('.fp-row-value.no-trail'))
  assert.equal(chevron(rowTitled(doc, 'Suggested fixes')), true)
  assert.ok(rowTitled(doc, 'Delete place')!.classList.contains('is-danger'))
})

test('the rows Place settings doesn\'t edit open the editor; Delete place asks the screen', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openPlaceSettings(asDocument(doc), VIEW, h)
  for (const title of ['Address', 'On the map', 'Part of a bigger place', 'Rooms and floors', 'Suggested fixes']) rowTitled(doc, title)!.click()
  rowTitled(doc, 'Delete place')!.click()
  assert.deepEqual(calls, ['openEditor', 'openEditor', 'openEditor', 'openEditor', 'openEditor', 'deletePlace'])
})

test('a place it can\'t edit shows its name and type as facts and has no Delete place', () => {
  const doc = pageWithHistory()
  const page = openPlaceSettings(asDocument(doc), { ...VIEW, canEdit: false, canDelete: false, fixes: 0, marks: null, address: '1 Example Street', onMap: true, parent: 'Example Building' }, handlers().handlers)
  assert.equal(chevron(rowTitled(doc, 'Name')), false)
  assert.equal(chevron(rowTitled(doc, 'Type')), false)
  assert.equal(rowTitled(doc, 'Delete place'), undefined)
  assert.equal(text(rowTitled(doc, 'Address')!.querySelector('.fp-row-value')), '1 Example Street')
  assert.equal(text(rowTitled(doc, 'On the map')!.querySelector('.fp-row-value')), 'Placed')
  assert.equal(text(rowTitled(doc, 'Part of a bigger place')!.querySelector('.fp-row-value')), 'Example Building')
  assert.equal(text(rowTitled(doc, 'Marks')!.querySelector('.fp-row-value')), 'None')
  // No fixes to look at: nothing to open.
  assert.equal(text(rowTitled(doc, 'Suggested fixes')!.querySelector('.fp-row-value')), 'None')
  assert.equal(chevron(rowTitled(doc, 'Suggested fixes')), false)
  // Unread, the row isn't drawn; a type never set reads Not set.
  page.update({ ...VIEW, fixes: null, type: null })
  assert.equal(rowTitled(doc, 'Suggested fixes'), undefined)
  assert.equal(text(rowTitled(doc, 'Type')!.querySelector('.fp-row-value')), 'Not set')
  // While it is deleted, Delete place says it is busy.
  page.update({ ...VIEW, deleting: true })
  assert.equal(rowTitled(doc, 'Delete place')!.getAttribute('aria-busy'), 'true')
})

test('Name: the field holds the name; an empty one says so. Save saves the new one', async () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openPlaceSettings(asDocument(doc), VIEW, h)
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

// ── More ──────────────────────────────────────────────────────────────────────────────────────────────────────────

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
    settings: ignore, connect: ignore, signIn: ignore, tryServer: () => Promise.resolve(), sendNow: () => Promise.resolve(), switchPlace: ignore, lookAround: ignore, openRoom: ignore, lineUp: ignore, way: ignore,
    share: () => {},
    placeSettings: ignore, deletePlace: ignore, openThing: ignore, checkThese: ignore, thingPhoto: () => Promise.resolve(null),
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

test('A07: More beside the place\'s name opens Place settings and Delete place, once the place is on the server', () => {
  const ran: string[] = []
  const { doc, home } = drawHome({ placeSettings: () => ran.push('settings'), deletePlace: () => ran.push('delete') })
  const more = doc.getElementById('home-more')!
  const hidden = () => (more as unknown as { hidden: boolean }).hidden
  home.update(HOME_STATE)
  assert.equal(hidden(), true)
  home.update({ ...HOME_STATE, placeActions: true, canDelete: true })
  assert.equal(hidden(), false)
  assert.equal(text(more), 'More')
  assert.equal(more.getAttribute('aria-haspopup'), 'menu')
  assert.equal(more.parentElement, doc.body.querySelector('.fp-place-head'))
  more.click()
  assert.deepEqual(doc.body.querySelectorAll('[role="menuitem"]').map((item) => text(item)), ['Place settings', 'Delete place'])
  doc.body.querySelectorAll('[role="menuitem"]')[1]!.click()
  more.click()
  doc.body.querySelectorAll('[role="menuitem"]')[0]!.click()
  assert.deepEqual(ran, ['delete', 'settings'])
  // A place shared with this account: no Delete place.
  home.update({ ...HOME_STATE, placeActions: true, canDelete: false })
  more.click()
  assert.deepEqual(doc.body.querySelectorAll('[role="menuitem"]').map((item) => text(item)), ['Place settings'])
})
