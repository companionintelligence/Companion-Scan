/**
 * Things in Home (A23, docs/factory/29-footprint-redesign/0013): the words against the design, the things by room, the
 * search, the phone's copy and Home's search field, Rooms | Things and answers drawn in the fake DOM.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NO_ROOM_ID, type HomeModel, type HomeRoom } from '../../../src/project/home-model.ts'
import {
  homeThings,
  readThingsCopy,
  searchThings,
  searchWords,
  thingMatches,
  thingsByRoom,
  thingToCheck,
  typedWords,
  type HomeThing,
} from '../../../src/project/home-things.ts'
import type { InventoryThing } from '../../../src/project/room-model.ts'
import {
  checkTheseCount,
  dayWords,
  findThingIn,
  nothingCalled,
  scannedWhen,
  seenIn,
  seenInScans,
  THINGS_COPY,
  thingsCalled,
} from '../../../src/ui/fp/home-copy.ts'
import { mountHome, type HomeHandlers, type HomeState } from '../../../src/ui/fp/home.ts'
import type { Project, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeEvent, type FakeElement } from '../../support/fake-dom.ts'

const NOW = new Date(2026, 11, 14, 21, 20).getTime()
const DEC_9 = new Date(2026, 11, 9, 10, 0).getTime()

test('the words are the design\'s (A23, A23b to A23d)', () => {
  assert.deepEqual({ ...THINGS_COPY }, {
    rooms: 'Rooms',
    things: 'Things',
    details: 'Details',
    clear: 'Clear',
    empty: 'No things yet. Things appear as you scan rooms.',
    offline: 'Searching what\'s on this phone.',
    checkThese: 'Check these',
  })
  assert.equal(findThingIn('Home'), 'Find a thing in Home')
  assert.equal(thingsCalled(2, 'lamp'), '2 things called lamp')
  assert.equal(thingsCalled(1, 'lamp'), '1 thing called lamp')
  assert.equal(nothingCalled('drill', 'Home'), 'Nothing called drill in Home. Try another word, or look in another place.')
  // With no place open the search names none.
  assert.equal(findThingIn(''), 'Find a thing')
  assert.equal(nothingCalled('drill', ''), 'Nothing called drill. Open a place to look in it.')
  assert.equal(checkTheseCount(3), 'Check these (3)')
  assert.equal(seenIn('Living room', NOW, NOW), 'Living room. Seen today.')
  assert.equal(seenIn('Bedroom', DEC_9, NOW), 'Bedroom. Seen 9 Dec.')
  assert.equal(seenIn('Bedroom', null, NOW), 'Bedroom.')
  assert.equal(seenInScans(2, NOW, NOW), 'Seen in 2 scans, last today.')
})

test('a day is today, the day and month, or with the year when it isn\'t this one; a room\'s row says it as before', () => {
  assert.equal(dayWords(NOW, NOW), 'today')
  assert.equal(dayWords(DEC_9, NOW), '9 Dec')
  assert.equal(dayWords(new Date(2025, 11, 9).getTime(), NOW), '9 Dec 2025')
  assert.equal(scannedWhen(NOW, NOW), 'Scanned today.')
  assert.equal(scannedWhen(DEC_9, NOW), 'Scanned 9 Dec.')
})

// ── The model ────────────────────────────────────────────────────────────────────────────────────

const PLACE: Pick<Project, 'areas'> = {
  areas: [
    { areaId: 'site', name: 'Home', kind: 'site', parentAreaId: null },
    { areaId: 'area-living', name: 'Living room', kind: 'room', parentAreaId: 'site' },
    { areaId: 'area-bed', name: 'Bedroom', kind: 'room', parentAreaId: 'site' },
  ],
}

const scan = (scanId: string, areaId: string | null, capturedAt: number): ScanManifest =>
  ({ scanId, filename: `${scanId}.glb`, areaId, capturedAt: new Date(capturedAt).toISOString() }) as unknown as ScanManifest

const WORLD: Pick<WorldProject, 'scans'> = {
  scans: [scan('s-living', 'area-living', NOW), scan('s-living-old', 'area-living', DEC_9), scan('s-bed', 'area-bed', DEC_9), scan('s-loose', null, DEC_9)],
}

const row = (id: string, label: string, scanIds: string[], extra: Partial<InventoryThing> = {}): InventoryThing => ({
  id,
  label,
  labelSource: 'scan',
  description: null,
  confidence: 0.9,
  position: { x: 0, y: 0, z: 0 },
  size: 0,
  scanId: scanIds[0]!,
  scanIds,
  photo: null,
  ...extra,
})

test('each thing is in the room of the newest scan that saw it, with when that scan was made and its tag in the scan', () => {
  const things = homeThings(PLACE, WORLD, [
    row('s-living-old:lamp_001:lod', 'lamp', ['s-living-old', 's-living'], { description: 'Small brass lamp' }),
    row('s-bed:lamp_002:lod', 'lamp', ['s-bed']),
    row('s-loose:chair_001:lod', 'chair', ['s-loose']),
    row('thing-gone', 'ghost', ['s-deleted']),
    row('s-living:user-abc', 'toy box', ['s-living']),
  ])
  assert.deepEqual(things.map((thing) => [thing.label, thing.roomId, thing.seenAt, thing.objectId, thing.filename]), [
    ['lamp', 'area-living', NOW, 'lamp_001', 's-living-old.glb'],
    ['lamp', 'area-bed', DEC_9, 'lamp_002', 's-bed.glb'],
    ['chair', NO_ROOM_ID, DEC_9, 'chair_001', 's-loose.glb'],
    ['toy box', 'area-living', NOW, null, null],
  ], 'a row whose scans have gone from the place is left out; a hand-placed one has no tag to edit')
})

const thing = (label: string, roomId: string, extra: Partial<HomeThing> = {}): HomeThing => ({
  ...row(`s:${label}:lod`, label, ['s']),
  roomId,
  seenAt: NOW,
  objectId: label,
  filename: 's.glb',
  ...extra,
})

test('Things: Check these holds the unsure finds and the spots not found; each room\'s sure things follow in Home\'s order', () => {
  const unsure = thing('toy', 'area-living', { confidence: 0.54 })
  const named = thing('box', 'area-living', { confidence: 0.4, labelSource: 'person' })
  const lost = thing('rug', 'area-bed', { position: null })
  const view = thingsByRoom([
    thing('lamp', 'area-bed'),
    unsure,
    thing('tv', 'area-living'),
    named,
    lost,
    thing('chair', NO_ROOM_ID),
  ], ['area-living', 'area-bed'])
  assert.deepEqual(view.check.map((item) => item.label), ['toy', 'rug'])
  assert.deepEqual(view.rooms.map((group) => [group.roomId, group.things.map((item) => item.label)]), [
    ['area-living', ['tv', 'box']],
    ['area-bed', ['lamp']],
    [NO_ROOM_ID, ['chair']],
  ], 'a thing a person named is sure, whatever the scan said; a room Home has no row for goes last')
  assert.equal(thingToCheck(unsure), true)
  assert.equal(thingToCheck(named), false)
})

test('the search matches the start of a word in the name or the description, every word, in any case, newest first', () => {
  const things = [
    thing('Lamp', 'area-bed', { seenAt: DEC_9 }),
    thing('Floor lamp', 'area-living', { seenAt: NOW }),
    thing('Desk', 'area-living', { description: 'Wood, with a lamp clamped on' }),
    thing('Clamp', 'area-living'),
    thing('Bookshelf', 'area-living', { description: 'Three shelves, full of books' }),
  ]
  assert.deepEqual(searchThings(things, 'lamp').map((item) => item.label), ['Floor lamp', 'Desk', 'Lamp'], 'not Clamp: "lamp" starts no word of it')
  assert.deepEqual(searchThings(things, 'LA').map((item) => item.label), ['Floor lamp', 'Desk', 'Lamp'])
  assert.deepEqual(searchThings(things, 'floor la').map((item) => item.label), ['Floor lamp'])
  assert.deepEqual(searchThings(things, 'shelves books').map((item) => item.label), ['Bookshelf'])
  assert.deepEqual(searchThings(things, 'drill'), [])
  assert.deepEqual(searchThings(things, '  '), [], 'nothing typed is no search')
  assert.deepEqual(searchWords('Wood, with a lamp!'), ['wood', 'with', 'a', 'lamp'])
  assert.equal(thingMatches({ label: 'Lamp', description: null }, []), false)
  assert.equal(typedWords('  floor   lamp '), 'floor lamp')
})

test('a stored copy is read back with what a copy holds, and anything else is no copy', () => {
  const lamp = thing('lamp', 'area-living')
  assert.deepEqual(readThingsCopy({ projectId: 'p', savedAt: 3, things: [lamp, { id: 7 }] }), { projectId: 'p', savedAt: 3, things: [lamp] })
  assert.equal(readThingsCopy(null), null)
  assert.equal(readThingsCopy({ projectId: 'p', things: [] }), null)
})

// ── Home, in the fake DOM ───────────────────────────────────────────────────────────────────────

function isHidden(element: FakeElement): boolean {
  let at: FakeElement | null = element
  while (at) {
    const set = (at as unknown as { hidden?: unknown }).hidden
    if (typeof set === 'boolean' ? set : at.getAttribute('hidden') !== null) return true
    at = at.parentElement as FakeElement | null
  }
  return false
}

const ROOMS: HomeRoom[] = [
  { id: 'area-living', name: 'Living room', things: 18, scannedAt: NOW, linedUp: true, building: false, waiting: 0, sending: 0, latestScanId: 's-living' },
  { id: 'area-bed', name: 'Bedroom', things: 9, scannedAt: DEC_9, linedUp: true, building: false, waiting: 0, sending: 0, latestScanId: 's-bed' },
]
const MODEL: HomeModel = { projectId: 'p', rooms: ROOMS, things: 27, tray: [] }

function drawHome(handlers: Partial<HomeHandlers> = {}) {
  const doc = new FakeDocument()
  const container = doc.createElement('div')
  container.id = 'start-screen'
  const start = doc.createElement('button')
  start.id = 'start-ar-btn'
  container.append(start)
  doc.body.append(container)
  const ignore = () => {}
  const home = mountHome(asDocument(doc), container as unknown as HTMLElement, start as unknown as HTMLButtonElement, {
    settings: ignore, connect: ignore, setUpServer: ignore, signIn: ignore, tryServer: () => Promise.resolve(), sendNow: () => Promise.resolve(), switchPlace: ignore, lookAround: ignore, openRoom: ignore, lineUp: ignore, way: ignore,
    share: () => {},
    openThing: ignore, checkThese: ignore, thingPhoto: () => Promise.resolve(null),
    ...handlers,
  })
  const byId = (id: string) => doc.getElementById(id)!
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  /** A row or a header as it reads: its parts with a space between them. */
  const reads = (element: FakeElement) =>
    element.querySelectorAll('.fp-row-title, .fp-row-meta, .fp-things-room, .fp-things-count').map((part) => text(part)).join(' ')
  const tab = (name: string) => byId('home-switch').querySelectorAll('[role="radio"]').find((radio) => text(radio) === name)!
  /** Types in the search, which is on Things. */
  const type = (words: string) => {
    tab('Things').click()
    const input = byId('home-search-input')
    input.value = words
    input.dispatchEvent(new FakeEvent('input'))
  }
  return { doc, container, home, byId, text, reads, type, tab }
}

const state = (overrides: Partial<HomeState> = {}): HomeState => ({
  placeName: 'Home',
  model: MODEL,
  offline: false,
  noServer: false,
  problem: null,
  serverAddress: 'https://beta-red.example',
  live: true,
  rebuilds: 'unknown',
  serverName: 'beta-red',
  now: NOW,
  ...overrides,
})

const THINGS: HomeThing[] = [
  thing('lamp', 'area-living', { id: 'a', description: 'Small brass lamp', scanIds: ['s-living', 's-living-old'] }),
  thing('lamp', 'area-bed', { id: 'b', seenAt: DEC_9 }),
  thing('tv', 'area-living', { id: 'c', description: 'Wall-mounted, black' }),
  thing('toy', 'area-living', { id: 'd', confidence: 0.5 }),
]

test('Home: the search is on Things, and Rooms | Things stay hidden until there is a room', () => {
  const { home, byId, tab } = drawHome()
  home.update(state({ model: { projectId: null, rooms: [], things: null, tray: [] } }))
  assert.ok(isHidden(byId('home-search')))
  assert.ok(isHidden(byId('home-switch')))
  home.update(state())
  assert.ok(!isHidden(byId('home-switch')))
  assert.ok(!isHidden(byId('home-rooms')), 'Rooms is chosen first')
  assert.ok(isHidden(byId('home-things')))
  assert.ok(isHidden(byId('home-search')), 'and has no search')
  tab('Things').click()
  assert.ok(!isHidden(byId('home-search')))
  assert.ok(isHidden(byId('home-rooms')))
  assert.equal(byId('home-search-input').placeholder, 'Find a thing in Home')
})

test('Home: typing answers with the count, the room and the day; the list steps aside; Clear brings it back', () => {
  const opened: string[] = []
  const { home, byId, text, reads, type, tab, container } = drawHome({ openThing: (item) => opened.push(item.id) })
  home.update(state({ things: { things: THINGS, fromPhone: false } }))
  type('lamp')
  assert.ok(container.classList.contains('is-searching'))
  assert.ok(!isHidden(byId('home-search-answers')))
  assert.ok(!isHidden(byId('home-search-clear')))
  assert.ok(isHidden(byId('home-search-offline')))
  assert.equal(text(byId('home-search-say')), '2 things called lamp')
  const rows = byId('home-search-list').querySelectorAll('[data-thing]')
  assert.deepEqual(rows.map((item) => reads(item)), ['Lamp Living room. Seen today.', 'Lamp Bedroom. Seen 9 Dec.'])
  rows[1]!.click()
  assert.deepEqual(opened, ['b'])

  // Another tab is as it was, and the search is still there on the way back.
  tab('Rooms').click()
  assert.ok(!container.classList.contains('is-searching'))
  tab('Things').click()
  assert.ok(container.classList.contains('is-searching'))

  type('drill')
  assert.equal(text(byId('home-search-say')), 'Nothing called drill in Home. Try another word, or look in another place.')
  assert.equal(byId('home-search-list').querySelectorAll('[data-thing]').length, 0)

  byId('home-search-clear').click()
  assert.equal(byId('home-search-input').value, '')
  assert.ok(!container.classList.contains('is-searching'))
  assert.ok(isHidden(byId('home-search-answers')))
})

test('Home: offline, the answers come from the phone\'s copy and say so', () => {
  const { home, byId, text, type } = drawHome()
  home.update(state({ offline: true, things: { things: THINGS, fromPhone: true } }))
  type('lamp')
  assert.ok(!isHidden(byId('home-search-offline')))
  assert.equal(text(byId('home-search-offline')), 'Searching what\'s on this phone.')
  assert.equal(text(byId('home-search-say')), '2 things called lamp')
})

test('Home: Things lists Check these, then each room under its header with its count; two scans add Seen in 2 scans', () => {
  let checked = 0
  const { home, byId, text, reads, doc, tab } = drawHome({ checkThese: () => { checked += 1 } })
  home.update(state({ things: { things: THINGS, fromPhone: false } }))
  tab('Things').click()
  assert.ok(isHidden(byId('home-rooms')))
  assert.ok(!isHidden(byId('home-things')))
  assert.equal(text(byId('home-things-check')), 'Check these (1)')
  byId('home-things-check').click()
  assert.equal(checked, 1)
  const heads = doc.querySelectorAll('.fp-things-head')
  assert.deepEqual(heads.map((head) => reads(head)), ['Living room 2', 'Bedroom 1'])
  const living = byId('home-things').querySelectorAll('[data-thing]').map((item) => reads(item))
  assert.deepEqual(living, ['Lamp Small brass lamp Seen in 2 scans, last today.', 'Tv Wall-mounted, black', 'Lamp'])
})

test('Home: a place with no things yet says so on Things', () => {
  const { home, byId, text, tab } = drawHome()
  home.update(state({ things: { things: [], fromPhone: false } }))
  tab('Things').click()
  assert.equal(text(byId('home-things-empty')), 'No things yet. Things appear as you scan rooms.')
})
