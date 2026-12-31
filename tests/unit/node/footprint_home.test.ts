/**
 * Home and the place switcher (wave 29, docs/factory/29-footprint-redesign/0004): A06, A06b1, A07 and A08. The words of
 * each, word for word; what Home says about a place (its rooms, their things, which are lined up, building or waiting to
 * be sent, and the tray); the place list as the scanner sees it (the server's copy, mirrored on the phone, with a frame
 * calibrated here standing in for it); New place's body; Move; and Home, the switcher, New place and Move drawn in a
 * fake DOM (tests/support/fake-dom.ts). tests/mock-footprint-home.spec.ts walks the same in Chromium.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_home.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homeModel, leadScan, MODEL_BUILD_JOBS, NO_ROOM_ID, scanLinedUp, type HomeModel, type HomeRoom } from '../../../src/project/home-model.ts'
import { createPlace, listPlaces, moveScans, PLACE_KIND_BY_WORD, placeOfThisPhone, UNASSIGNED_PLACE_ID } from '../../../src/project/place-list.ts'
import type { PendingFrameRecord } from '../../../src/project/project-store.ts'
import { mountHome, type HomeHandlers, type HomeState } from '../../../src/ui/fp/home.ts'
import { probeVerdict } from '../../../src/ar/preflight.ts'
import { cantStartWords } from '../../../src/ui/fp/problem-copy.ts'
import {
  cantRebuildLine,
  EDIT_IN_VR,
  emptyPlanLabel,
  HOME_COPY,
  HOME_NOTICE_COPY,
  MOVE_COPY,
  moveTitle,
  NEW_PLACE_COPY,
  NEW_PLACE_FIRST_TYPE,
  olderScans,
  placeMeta,
  PLACES_COPY,
  roomMeta,
  scannedWhen,
  scansWaiting,
  SHARED_ROLE_WORDS,
  WAYS,
  type WayId,
} from '../../../src/ui/fp/home-copy.ts'
import type { HomeThing } from '../../../src/project/home-things.ts'
import type { HomeFloors } from '../../../src/project/home-plan.ts'
import { openMoveOlder, openNewPlace, openPlaceSwitcher, placesPane, type PlaceCard, type PlacesHandlers, type PlacesView } from '../../../src/ui/fp/places.ts'
import { QUEUED_OFFLINE_HEADER } from '../../../src/shared/offline-queue.ts'
import { PLACE_KINDS, type Project, type ScanManifest, type WorldJob, type WorldProject } from '../../../src/world/types.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'
import { sayWhereSeen, storageNotice } from '../../../src/ui/seen-notice.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Lets promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('Home says what A06 and A07 say', () => {
  assert.deepEqual({ ...HOME_COPY }, {
    settings: 'Settings',
    noServer: 'No server yet. Scans stay on this phone and nothing gets named.',
    connect: 'Connect',
    noRooms: 'No rooms yet',
    choosePlace: 'Choose a place',
    also: 'More',
    quick: 'Quick capture',
    quickLine: 'Photo, voice or text',
    sharedRoom: 'Start or join a room',
    sharedRoomLine: 'Scan with a second device',
    emptyPlan: 'Each room you scan joins this plan.',
    thisPlace: 'This place',
    see3d: 'See in 3D',
    viewAndEdit: 'View and edit',
    askAi: 'Ask AI',
    edit: 'Edit',
    ownAi: 'Use your own AI',
    moreWays: 'More ways to scan',
    trayHeading: 'Not lined up yet',
    trayLine: 'Line them up to add them to your plan.',
    lineUp: 'Line up',
    rooms: 'Rooms',
    ways: 'Ways to scan',
    scanRoom: 'Scan a room',
    noLiveScanning: 'This phone can\'t scan as you walk',
    noLiveHere: 'Live scanning isn’t available here',
    needsHttps: 'Camera and AR need HTTPS. Ask for the https:// link.',
    building: 'Building 3D model',
    waiting: 'Waiting to send',
    sending: 'Sending',
    noRoom: 'No room set',
  })
  assert.equal(cantRebuildLine('beta-red'), 'beta-red can\'t build rooms from these yet.')
  assert.equal(emptyPlanLabel('Home'), 'Home\'s plan, empty. Each room you scan joins this plan.')
})

test('the ways to scan are in the design\'s order, and only Whole home and Object need live scanning', () => {
  assert.deepEqual(WAYS.map((way) => [way.title, way.line]), [
    ['Whole home', ''],
    ['Object', 'Circle one thing'],
    ['Tripod control', '3 to 5 spots, no walking'],
    ['Photos', ''],
    ['Video', ''],
    ['Photo-real on this iPhone', 'Made on this iPhone. Nothing is sent.'],
  ])
  assert.deepEqual(WAYS.filter((way) => way.live).map((way) => way.id), ['whole-home', 'object'])
  assert.deepEqual(WAYS.filter((way) => way.rebuilds).map((way) => way.id), ['tripod', 'photos', 'video'])
})

test('a place\'s line and a room\'s line are short sentences', () => {
  assert.equal(placeMeta(0, 0), 'No rooms yet')
  assert.equal(placeMeta(0, null), 'No rooms yet')
  assert.equal(placeMeta(4, 44), '4 rooms. 44 things.')
  assert.equal(placeMeta(1, 40), '1 room. 40 things.')
  assert.equal(placeMeta(1, 1), '1 room. 1 thing.')
  assert.equal(placeMeta(2, null), '2 rooms', 'things not known leave the count out')

  const now = new Date(2026, 11, 14, 21, 20).getTime()
  assert.equal(scannedWhen(new Date(2026, 11, 14, 8, 0).getTime(), now), 'Scanned today.')
  assert.equal(scannedWhen(new Date(2026, 11, 9, 8, 0).getTime(), now), 'Scanned 9 Dec.')
  assert.equal(scannedWhen(new Date(2025, 10, 30, 8, 0).getTime(), now), 'Scanned 30 Nov 2025.')

  assert.equal(roomMeta(18, 'Scanned today.', true), '18 things. Scanned today.')
  assert.equal(roomMeta(9, 'Scanned today.', false), '9 things. Not lined up.')
  assert.equal(roomMeta(13, null, true), '13 things.')
  assert.equal(roomMeta(null, null, true), '')
})

test('the switcher, New place and Move say what A08 says', () => {
  assert.deepEqual({ ...PLACES_COPY }, {
    title: 'Places',
    open: 'Open',
    notInPlace: 'Not in a place',
    moveToPlace: 'Move to a place',
    newPlace: 'New place',
    shared: 'Shared with you',
    list: 'List',
    map: 'Map',
    noneOnMap: PLACES_COPY.noneOnMap,
    notOnMap: 'Not on the map',
    more: 'More',
    rename: 'Rename',
    details: 'Details',
    remove: 'Delete',
    allPlaces: 'places',
    backToPlace: 'back to your place',
  })
  assert.equal(scansWaiting(1), '1 scan waiting to send')
  assert.equal(scansWaiting(2), '2 scans waiting to send')
  assert.equal(olderScans(3), '3 older scans')
  assert.equal(olderScans(1), '1 older scan')
  assert.deepEqual({ ...NEW_PLACE_COPY, types: [...NEW_PLACE_COPY.types] }, {
    title: 'New place',
    name: 'Name',
    placeholder: 'Workshop',
    type: 'Type',
    types: ['Home', 'Workshop', 'Shop', 'Rental', 'Office', 'Other'],
    save: 'Save place',
    nameMissing: 'Give the place a name.',
  })
  assert.equal(NEW_PLACE_FIRST_TYPE, 'Home')
  assert.equal(moveTitle(3), 'Move 3 older scans')
  assert.deepEqual({ ...MOVE_COPY }, { body: 'Choose the place they belong to.', move: 'Move' })
})

test('the pinned button in index.html says Scan a room and keeps its id and boot state', () => {
  const index = read('index.html')
  const button = /<button[^>]*id="start-ar-btn"[^>]*>[\s\S]*?<\/button>/.exec(index)?.[0] ?? ''
  assert.ok(button, '#start-ar-btn is in index.html')
  assert.match(button, /\bdisabled\b/)
  assert.match(button, /aria-busy="true"/)
  assert.match(button, new RegExp(`<span class="fp-btn-label">${HOME_COPY.scanRoom}</span>`))
  assert.match(index, /<div id="start-screen" class="fp-page fp-home">/)
})

test('each word New place shows is a kind of place', () => {
  for (const word of NEW_PLACE_COPY.types) assert.ok(PLACE_KIND_BY_WORD[word], word)
  assert.deepEqual(NEW_PLACE_COPY.types.map((word) => PLACE_KIND_BY_WORD[word]), [...PLACE_KINDS])
})

// ── What Home says about a place ──────────────────────────────────────────────────────────────────────────────────

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 1, 1]

function place(id: string, name: string, areas: [string, string, string?][] = []): Project {
  return {
    projectId: id,
    name,
    floors: [],
    areas: areas.map(([areaId, areaName, kind]) => ({ areaId, name: areaName, kind: kind ?? 'room' })),
    createdAt: 1,
    updatedAt: 1,
  } as unknown as Project
}

function scan(scanId: string, areaId: string | null, capturedAt: string | null, calibrationStatus: string = 'verified'): ScanManifest {
  return {
    scanId,
    filename: `${scanId}.glb`,
    areaId,
    capturedAt,
    calibrationStatus,
    localToWorld: IDENTITY,
    calibratedLocalToWorld: IDENTITY,
  } as unknown as ScanManifest
}

function world(scans: ScanManifest[], things: (string | null)[] = [], jobs: Partial<WorldJob>[] = [], editPatches: unknown[] = []): WorldProject {
  return {
    worldId: 'w',
    projectId: 'home',
    scans,
    things: things.map((areaId, i) => ({ thingId: `t${i}`, areaId })),
    jobs,
    editPatches,
  } as unknown as WorldProject
}

const HOME = place('home', 'Home', [
  ['site', 'Whole place', 'site'],
  ['living', 'Living room'],
  ['kitchen', 'Kitchen'],
  ['hall', 'Hall'],
  ['bedroom', 'Bedroom'],
])

test('a room is an area other than the site that holds a scan, in the place\'s order, with its things and newest scan', () => {
  const model = homeModel(HOME, world([
    scan('s-living-old', 'living', '2026-12-01T10:00:00Z'),
    scan('s-living', 'living', '2026-12-14T08:00:00Z'),
    scan('s-kitchen', 'kitchen', '2026-12-13T08:00:00Z'),
    scan('s-loose', null, '2026-12-12T08:00:00Z'),
    scan('s-site', 'site', '2026-12-11T08:00:00Z'),
  ], ['living', 'living', 'kitchen', null, 'site', 'gone']))
  assert.deepEqual(model.rooms.map((room) => [room.id, room.name, room.things, room.latestScanId]), [
    ['living', 'Living room', 2, 's-living'],
    ['kitchen', 'Kitchen', 1, 's-kitchen'],
    [NO_ROOM_ID, null, 3, 's-loose'],
  ], 'Hall and Bedroom hold no scan; a scan or thing in the site, no area or a gone area is No room set')
  assert.equal(model.rooms[0]!.scannedAt, Date.parse('2026-12-14T08:00:00Z'))
  assert.equal(model.things, 6)
  assert.equal(model.projectId, 'home')
})

test('things are counted from the inventory once it is read and a world no job has matched says no count', () => {
  const scans = [scan('s-l', 'living', '2026-12-14T08:00:00Z'), scan('s-k', 'kitchen', '2026-12-13T08:00:00Z')]
  const unread = homeModel(HOME, world(scans))
  assert.deepEqual([unread.things, ...unread.rooms.map((room) => room.things)], [null, null, null], 'not 0: nobody has counted')
  const filed = ['living', 'living', 'living', NO_ROOM_ID].map((roomId) => ({ roomId }))
  const read = homeModel(HOME, world(scans, ['living']), [], filed)
  assert.deepEqual([read.things, ...read.rooms.map((room) => room.things)], [4, 3, 0], 'the inventory, not the one thing a job matched')
})

test('a room is lined up when its newest scan is verified, provisional or placed by hand', () => {
  const patch = { patchId: 'p1', scope: 'scan', scanId: 's-hand', transform: { matrix: MOVED } }
  const hand = { ...scan('s-hand', 'hall', '2026-12-10T08:00:00Z', 'uncalibrated'), localToWorld: MOVED }
  const w = world([], [], [], [patch])
  assert.equal(scanLinedUp(scan('a', 'x', null, 'verified'), w), true)
  assert.equal(scanLinedUp(scan('a', 'x', null, 'provisional'), w), true)
  assert.equal(scanLinedUp(scan('a', 'x', null, 'uncalibrated'), w), false)
  assert.equal(scanLinedUp(scan('a', 'x', null, 'previous-run'), w), false)
  assert.equal(scanLinedUp({ ...scan('a', 'x', null), calibrationStatus: undefined } as unknown as ScanManifest, w), false)
  assert.equal(scanLinedUp(hand, w), true, 'placed by hand')
  assert.equal(scanLinedUp({ ...hand, localToWorld: IDENTITY }, w), false, 'moved back to its calibration: nobody placed it')
  assert.equal(scanLinedUp(hand, null), false, 'no world, no patches')

  // The newest scan decides.
  const model = homeModel(HOME, world([
    scan('old', 'kitchen', '2026-12-01T08:00:00Z', 'verified'),
    scan('new', 'kitchen', '2026-12-14T08:00:00Z', 'uncalibrated'),
  ]))
  assert.equal(model.rooms[0]!.linedUp, false)
})

test('a room stands on its newest scan with a known size, so a video sent to it later does not undo its line-up (0014)', () => {
  const job = (scanId: string, status: string) => ({ jobId: 'j', scanId, type: 'lingbot-map-reconstruct', status }) as unknown as WorldJob
  const at = (scanId: string, hour: number, extra: Partial<ScanManifest>) => ({ scanId, capturedAt: `2026-12-14T${hour}:00:00Z`, status: 'processing', ...extra }) as unknown as ScanManifest
  const walk = at('walk', 10, { status: 'ready', calibrationStatus: 'verified' })
  const tripod = at('tripod', 11, { source: 'station-dome', measured: true })
  const oldVideo = at('old-video', 12, { source: 'video-ingest' })
  const photos = at('photos', 13, { source: 'photo-ingest' })
  assert.equal(leadScan([photos, oldVideo, walk], [])!.scanId, 'walk')
  assert.equal(leadScan([photos, tripod, walk], [])!.scanId, 'tripod', 'a distance gives it its size')
  assert.equal(leadScan([photos, oldVideo], [job('old-video', 'completed')])!.scanId, 'old-video', 'the one there is something to look at in')
  assert.equal(leadScan([photos, oldVideo], [])!.scanId, 'photos')
  assert.equal(leadScan([], []), undefined)

  const place = { projectId: 'home', name: 'Home', areas: [{ areaId: 'a', name: 'Kitchen', kind: 'room' }, { areaId: 'b', name: 'Hall', kind: 'room' }] } as unknown as Project
  const inRoom = (scan: ScanManifest, areaId: string) => ({ ...scan, areaId })
  const world = { scans: [inRoom(walk, 'a'), inRoom(photos, 'a'), inRoom(oldVideo, 'b')], things: [], jobs: [], editPatches: [] } as unknown as WorldProject
  const model = homeModel(place, world, [])
  assert.deepEqual(model.rooms.map((room) => [room.name, room.latestScanId, room.linedUp]), [['Kitchen', 'walk', true], ['Hall', 'old-video', true]])
  assert.equal(model.rooms[0]!.scannedAt, Date.parse('2026-12-14T13:00:00Z'), 'when it was last scanned')
  assert.deepEqual(model.tray, [], "a room whose size isn't known has nothing to line up yet")
})

test('a room is building while one of its scans has a 3D-model job queued or running', () => {
  for (const type of ['splat-detect', 'semantic-pass', 'thing-correspondence', 'memory-push'] as const) {
    assert.equal(MODEL_BUILD_JOBS.has(type as never), false, `${type} doesn't build the model`)
  }
  const scans = [scan('s-k', 'kitchen', '2026-12-13T08:00:00Z'), scan('s-h', 'hall', '2026-12-09T08:00:00Z'), scan('s-l', 'living', '2026-12-14T08:00:00Z')]
  const model = homeModel(HOME, world(scans, [], [
    { jobId: 'j1', type: 'splat-train', scanId: 's-k', status: 'processing' },
    { jobId: 'j2', type: 'ingest', scanId: 's-h', status: 'completed' },
    { jobId: 'j3', type: 'semantic-pass', scanId: 's-l', status: 'queued' },
  ]))
  const building = Object.fromEntries(model.rooms.map((room) => [room.id, room.building]))
  assert.deepEqual(building, { living: false, kitchen: true, hall: false })
})

test('scans this phone hasn\'t sent count against their room, and a room known only from them has its row', () => {
  const model = homeModel(HOME, world([scan('s-l', 'living', '2026-12-14T08:00:00Z')]), [
    { projectId: 'home', areaId: 'living' },
    { projectId: 'home', areaId: 'bedroom' },
    { projectId: 'home', areaId: 'bedroom' },
    { projectId: 'home', areaId: null },
    { projectId: 'workshop', areaId: 'living' },
  ])
  assert.deepEqual(model.rooms.map((room) => [room.id, room.waiting, room.things]), [
    ['living', 1, null],
    ['bedroom', 2, null],
    [NO_ROOM_ID, 1, null],
  ])
})

test('a scan being sent now counts as sending in its room, and still as not sent (wave 29, 0009)', () => {
  const model = homeModel(HOME, world([scan('s-l', 'living', '2026-12-14T08:00:00Z')]), [
    { projectId: 'home', areaId: 'living', sending: true },
    { projectId: 'home', areaId: 'bedroom' },
    { projectId: 'home', areaId: 'bedroom', sending: true },
  ])
  assert.deepEqual(model.rooms.map((room) => [room.id, room.waiting, room.sending]), [
    ['living', 1, 1],
    ['bedroom', 2, 1],
  ])
})

test('the tray holds the rooms not lined up, only with two rooms or more', () => {
  const one = homeModel(HOME, world([scan('s-b', 'bedroom', '2026-12-14T08:00:00Z', 'uncalibrated')]))
  assert.equal(one.rooms.length, 1)
  assert.deepEqual(one.tray, [], 'one room has nothing to line up with')
  const two = homeModel(HOME, world([
    scan('s-b', 'bedroom', '2026-12-14T08:00:00Z', 'uncalibrated'),
    scan('s-l', 'living', '2026-12-14T09:00:00Z'),
  ]))
  assert.deepEqual(two.tray.map((room) => room.id), ['bedroom'])
})

test('with no world, the rooms are the place\'s areas by name with nothing known about them', () => {
  const model = homeModel(HOME, null, [{ projectId: 'home', areaId: 'hall' }])
  assert.deepEqual(model.rooms.map((room) => [room.name, room.things, room.linedUp, room.waiting]), [
    ['Living room', null, true, 0],
    ['Kitchen', null, true, 0],
    ['Hall', null, true, 1],
    ['Bedroom', null, true, 0],
  ])
  assert.equal(model.things, null)
  assert.deepEqual(model.tray, [])
  const first = homeModel(null, null)
  assert.deepEqual(first, { projectId: null, rooms: [], things: null, tray: [] })
})

// ── The place list ────────────────────────────────────────────────────────────────────────────────────────────────

const FRAME_OLD = { createdAt: 'old', origin: [0, 0, 0] }
const FRAME_HERE = { createdAt: 'here', origin: [1, 0, 0] }

/** The phone's store of places, as `listPlaces` and `createPlace` use it. It stamps what it is given, as ProjectStore does. */
function memoryStore(kept: Project[] = [], pending: PendingFrameRecord[] = []) {
  const rows = new Map(kept.map((project) => [project.projectId, project]))
  const written: Project[] = []
  return {
    written,
    rows,
    listProjects: async () => [...rows.values()],
    getProject: async (id: string) => rows.get(id) ?? null,
    listPendingFrames: async () => pending,
    updateProject: async (project: Project) => {
      project.updatedAt = 999
      written.push(project)
      rows.set(project.projectId, project)
    },
  }
}

test('the list leaves out where unplaced scans are filed, and keeps a copy on the phone without stamping the server\'s', async () => {
  const fromServer = [place('home', 'Home'), place(UNASSIGNED_PLACE_ID, 'Default'), place('workshop', 'Workshop')]
  const store = memoryStore()
  const listing = await listPlaces(store as never, async () => ({ ok: true, places: fromServer }))
  assert.equal(listing.offline, false)
  assert.deepEqual(listing.places.map((p) => p.projectId), ['home', 'workshop'])
  assert.deepEqual(store.written.map((p) => p.projectId), ['home', 'workshop'])
  assert.equal(fromServer[0]!.updatedAt, 1, 'the server\'s updatedAt is what a later write names (TAM-7)')
  assert.equal(listing.places[0]!.updatedAt, 1)
  assert.notEqual(store.written[0], fromServer[0], 'the store gets a copy')
})

test('a place in the list carries the higher revision\'s frame, and a frame calibrated here stands for it', async () => {
  const server = { ...place('home', 'Home'), spatialFrame: FRAME_OLD, spatialFrameRevision: 2 } as unknown as Project
  const workshop = { ...place('workshop', 'Workshop'), spatialFrame: FRAME_OLD, spatialFrameRevision: 1 } as unknown as Project
  const mirror = { ...place('workshop', 'Workshop'), spatialFrame: FRAME_HERE, spatialFrameRevision: 3 } as unknown as Project
  const pending = [{ projectId: 'home', frame: FRAME_HERE, expectedRevision: 2, syncState: 'queued', recordedAt: 1, updatedAt: 1, attempts: 1 }] as unknown as PendingFrameRecord[]
  const listing = await listPlaces(memoryStore([mirror], pending) as never, async () => ({ ok: true, places: [server, workshop] }))
  assert.deepEqual(listing.places.map((p) => [p.projectId, (p.spatialFrame as unknown as typeof FRAME_HERE).createdAt]), [
    ['home', 'here'],
    ['workshop', 'here'],
  ])
  assert.equal(listing.places[1]!.spatialFrameRevision, 3)

  const lost = [{ ...pending[0], syncState: 'conflict' }] as unknown as PendingFrameRecord[]
  const again = await listPlaces(memoryStore([], lost) as never, async () => ({ ok: true, places: [server] }))
  assert.equal((again.places[0]!.spatialFrame as unknown as typeof FRAME_OLD).createdAt, 'old', 'a frame that lost never stands')
})

test('offline, the list is the phone\'s copy, with the frame calibrated here', async () => {
  const kept = [{ ...place('home', 'Home'), spatialFrame: FRAME_OLD, spatialFrameRevision: 2 } as unknown as Project, place(UNASSIGNED_PLACE_ID, 'Default')]
  const pending = [{ projectId: 'home', frame: FRAME_HERE, expectedRevision: 2, syncState: 'pending', recordedAt: 1, updatedAt: 1, attempts: 0 }] as unknown as PendingFrameRecord[]
  const listing = await listPlaces(memoryStore(kept, pending) as never, async () => ({ ok: false, places: [] }))
  assert.equal(listing.offline, true)
  assert.deepEqual(listing.places.map((p) => p.projectId), ['home'])
  assert.equal((listing.places[0]!.spatialFrame as unknown as typeof FRAME_HERE).createdAt, 'here')
  const none = await listPlaces(null, async () => ({ ok: false, places: [] }))
  assert.deepEqual(none, { places: [], offline: true, failure: { status: null } }, 'nothing that reads as an answer came')
  const refused = await listPlaces(null, async () => ({ ok: false, places: [], failure: { status: 401 } }))
  assert.deepEqual(refused.failure, { status: 401 }, 'a status the server gave is kept, so Home can say it asks for a sign-in')
})

test('with no place kept, the phone opens the one its latest scan is in, else the account\'s only place', async () => {
  const shared = (id: string, role: string) => ({ ...place(id, id), access: { owned: false, role } }) as unknown as Project
  /** The phone's scans by place, newest first, as `ProjectStore.listScans` gives them. */
  const scans = (kept: Record<string, number[]>) => ({
    listScans: async (id: string) => (kept[id] ?? []).map((capturedAt) => ({ capturedAt })),
  }) as never
  const opens = async (kept: Record<string, number[]>, places: Project[]) => (await placeOfThisPhone(scans(kept), places))?.projectId ?? null
  const both = [place('home', 'Home'), place('workshop', 'Workshop')]

  assert.equal(await opens({ home: [30, 10], workshop: [40, 5] }, both), 'workshop')
  assert.equal(await opens({ home: [50, 10], workshop: [40, 5], gone: [90] }, both), 'home', 'a place the server no longer lists is not one to open')
  assert.equal(await opens({}, both), null, 'the list\'s order says nothing of which is meant')
  assert.equal(await opens({}, [place('home', 'Home')]), 'home')
  assert.equal(await opens({ [UNASSIGNED_PLACE_ID]: [90] }, [place(UNASSIGNED_PLACE_ID, 'Default'), place('home', 'Home')]), 'home', 'where unplaced scans are filed is not a place')
  assert.equal(await opens({}, [place(UNASSIGNED_PLACE_ID, 'Default')]), null)

  assert.equal(await opens({}, [shared('corner', 'editor')]), null, 'a place someone shared is opened by hand the first time')
  assert.equal(await opens({ corner: [1] }, [shared('corner', 'editor'), place('home', 'Home')]), 'corner', 'and by itself once this phone scanned in it')
  assert.equal(await opens({ corner: [1] }, [shared('corner', 'viewer')]), null, 'never one this account can only look at')
  assert.equal(await opens({}, [shared('corner', 'editor'), place('home', 'Home')]), 'home')

  const broken = { listScans: () => Promise.reject(new Error('no storage')) } as never
  assert.equal((await placeOfThisPhone(broken, [place('home', 'Home')]))?.projectId, 'home', 'storage that can\'t be read leaves the only place')
  assert.equal((await placeOfThisPhone(null, [place('home', 'Home')]))?.projectId, 'home')
})

test('a room that goes to the server with a scan is in its place, online and offline and not in the phone\'s copy', async () => {
  const study = { projectId: 'home', area: { areaId: 'area-study', name: 'Study', kind: 'room' as const, parentAreaId: null } }
  const site = { areaId: 'home-site', name: 'Home', kind: 'site' as const, parentAreaId: null }
  const home = { ...place('home', 'Home'), areas: [site] } as unknown as Project
  const order: string[] = []
  const store = memoryStore()
  const online = await listPlaces(store as never, async () => {
    order.push('list')
    return { ok: true, places: [home, place('workshop', 'Workshop')] }
  }, async () => {
    order.push('rooms')
    return [study]
  })
  const names = (project: Project | undefined) => (project?.areas ?? []).map((area) => area.name)
  assert.deepEqual(names(online.places[0]), ['Home', 'Study'])
  assert.ok(!names(online.places[1]).includes('Study'))
  assert.ok(!store.written.some((written) => names(written).includes('Study')), 'a scan deleted before it is sent leaves no room behind')
  assert.deepEqual(order, ['rooms', 'list'], 'a room sent between the two is in the list')

  const offline = await listPlaces(memoryStore([home]) as never, async () => ({ ok: false, places: [] }), async () => [study])
  assert.deepEqual(names(offline.places[0]), ['Home', 'Study'])
  const waiting = [{ projectId: 'home', areaId: 'area-study', waits: true }]
  assert.deepEqual(homeModel(offline.places[0]!, null, waiting).rooms.map((room) => [room.name, room.waiting]), [['Study', 1]])
  const unread = await listPlaces(memoryStore([home]) as never, async () => ({ ok: false, places: [] }), async () => { throw new Error('no outbox') })
  assert.deepEqual(names(unread.places[0]), ['Home'])
})

test('New place sends a name, what the place is used as and where the phone is, as a building, and is never queued', async () => {
  const bodies: string[] = []
  const store = memoryStore()
  const made = { ...place('new', 'Workshop'), floors: [] }
  const ok = await createPlace('  Workshop ', 'workshop', async (body) => {
    bodies.push(body)
    return new Response(JSON.stringify(made), { status: 201 })
  }, store as never)
  assert.deepEqual(JSON.parse(bodies[0]!), { name: 'Workshop', placeType: 'building', placeKind: 'workshop' }, 'no fix, no position')
  assert.equal(ok.ok, true)
  assert.deepEqual(store.written.map((p) => p.projectId), ['new'])

  // With a fix, the place is made where the phone is, with the north of its bearing (G31), as the Place sheet made it.
  const pose = { lat: 47.6062, lng: -122.3321, altitudeM: null, bearing: 211, bearingReference: 'magnetic', accuracyM: 6, fixedAt: '2026-12-06T10:00:00.000Z', address: null, displayAddress: null } as const
  await createPlace('Shop', 'shop', async (body) => {
    bodies.push(body)
    return new Response(JSON.stringify(made), { status: 201 })
  }, store as never, pose as never)
  assert.deepEqual(JSON.parse(bodies[1]!), { name: 'Shop', placeType: 'building', placeKind: 'shop', geoPose: pose })

  assert.deepEqual(await createPlace('Shop', 'shop', async () => null, store as never), { ok: false, reason: 'needs-connection' })
  const queued = new Response('{}', { status: 202, headers: { [QUEUED_OFFLINE_HEADER]: '1' } })
  assert.deepEqual(await createPlace('Shop', 'shop', async () => queued, store as never), { ok: false, reason: 'needs-connection' })
  assert.deepEqual(await createPlace('Shop', 'shop', async () => new Response('no', { status: 400 }), store as never), { ok: false, reason: 'rejected' })
})

test('Move sends one PATCH a scan to the place, and counts the ones the server took', async () => {
  const paths: string[] = []
  const moved = await moveScans(['a', 'b c', 'd'], 'home/1', async (path) => {
    paths.push(path)
    if (path.endsWith('/d')) return new Response('', { status: 409 })
    return new Response('{}', { status: 200 })
  })
  assert.equal(moved, 2)
  assert.deepEqual(paths, ['/projects/home%2F1/scans/a', '/projects/home%2F1/scans/b%20c', '/projects/home%2F1/scans/d'])
  assert.equal(await moveScans(['a'], 'home', async () => null), 0)
})

// ── Home drawn ────────────────────────────────────────────────────────────────────────────────────────────────────

const ignore = () => {}

/**
 * Whether an element is hidden: the fake DOM keeps the `hidden` property apart from the attribute, so the property wins
 * once code has set it.
 */
function isHidden(element: FakeElement): boolean {
  const set = (element as unknown as { hidden?: unknown }).hidden
  return typeof set === 'boolean' ? set : element.getAttribute('hidden') !== null
}

function drawHome(handlers: Partial<HomeHandlers> = {}) {
  const doc = new FakeDocument()
  const container = doc.createElement('div')
  container.id = 'start-screen'
  const start = doc.createElement('button')
  start.id = 'start-ar-btn'
  container.append(start)
  doc.body.append(container)
  const home = mountHome(asDocument(doc), container as unknown as HTMLElement, start as unknown as HTMLButtonElement, {
    settings: ignore, connect: ignore, setUpServer: ignore, signIn: ignore, tryServer: () => Promise.resolve(), sendNow: () => Promise.resolve(), switchPlace: ignore, lookAround: ignore, openRoom: ignore, lineUp: ignore, way: ignore,
    share: () => {},
    openThing: ignore, checkThese: ignore, thingPhoto: () => Promise.resolve(null),
    ...handlers,
  })
  const byId = (id: string) => doc.getElementById(id)!
  const shown = (element: FakeElement | null) => !!element && !isHidden(element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  return { doc, container, start, home, byId, shown, text }
}

function state(overrides: Partial<HomeState> = {}): HomeState {
  return {
    placeName: 'Home',
    model: { projectId: null, rooms: [], things: null, tray: [] },
    offline: false,
    noServer: false,
    problem: null,
    serverAddress: 'https://beta-red.example',
    live: true,
    rebuilds: 'unknown',
    serverName: 'beta-red',
    now: new Date(2026, 11, 14, 21, 20).getTime(),
    ...overrides,
  }
}

const wayIds = (list: FakeElement) => list.querySelectorAll('[data-way]').map((row) => row.dataset['way'])

test('A06: an empty place shows its dots and the ways to scan, and the banner only with no server', () => {
  const { home, byId, shown, text, container } = drawHome()
  home.update(state({ noServer: true, problem: { kind: 'no-server' } }))
  assert.ok(container.classList.contains('fp-page') && container.classList.contains('fp-home'))
  assert.equal(text(byId('home-place-name')), 'Home')
  assert.equal(text(byId('home-place-meta')), 'No rooms yet')
  const banner = fake(byId('home-connect')).closest('.fp-home-banner')!
  assert.ok(shown(banner))
  assert.ok(text(banner).includes(HOME_COPY.noServer))
  assert.equal(text(byId('home-connect')), 'Connect')
  const plan = byId('home-plan')
  assert.ok(shown(plan))
  assert.equal(plan.getAttribute('aria-label'), 'Home\'s plan, empty. Each room you scan joins this plan.')
  assert.equal(text(plan), HOME_COPY.emptyPlan)
  assert.equal(shown(byId('home-look-around')), false, 'nothing to look around in')
  assert.equal(shown(byId('home-rooms')), false)
  assert.equal(text(byId('home-ways-heading')), 'Ways to scan')
  assert.deepEqual(wayIds(byId('home-ways')), ['whole-home', 'object', 'tripod', 'photos', 'video'])
  assert.deepEqual(wayIds(byId('home-more-ways')), ['iphone'], 'the iPhone\'s own way is a row of the page')
  assert.equal(shown(byId('home-ways-panel')), false, 'closed until More ways to scan is pressed')
  assert.equal(shown(byId('home-look-around').parentElement), false, 'nothing to see, ask about or edit yet')
  assert.equal(shown(byId('home-ways-off')), false)
  assert.equal(shown(byId('start-ar-btn')), true)
  assert.equal(byId('home-way-tripod').classList.contains('is-lead'), false)
  assert.equal(byId('home-topbar').querySelector('button.fp-bar-btn[aria-label="Settings"]') !== null, true, 'the gear alone, named for a screen reader')

  home.update(state())
  assert.equal(shown(banner.closest('.fp-home-banner')), false, 'a server is set: no banner')
  assert.equal(doc(byId('home-connect')), null)
})

test('A27f: a tripod capture kept on the phone shows one row with Carry on, which opens Tripod', () => {
  const ways: string[] = []
  const { home, byId, shown, text } = drawHome({ way: (id) => { ways.push(id) } })
  home.update(state())
  assert.equal(shown(byId('home-tripod-kept')), false, 'nothing kept, no row')
  home.update(state({ tripodKept: 2 }))
  assert.equal(shown(byId('home-tripod-kept')), true)
  assert.equal(text(byId('home-tripod-kept').querySelector('.fp-row-title')), 'Tripod scan, 2 of 3 spots')
  assert.equal(text(byId('home-carry-on')), 'Carry on')
  fake(byId('home-carry-on')).click()
  assert.deepEqual(ways, ['tripod'])
  home.update(state({ tripodKept: 2, noServer: true, problem: { kind: 'no-server' } }))
  assert.equal(shown(byId('home-tripod-kept')), false, 'with no server Tripod has nowhere to send')
  home.update(state({ tripodKept: 0 }))
  assert.equal(shown(byId('home-tripod-kept')), false)
})

/** An element that has left the page reads as gone. */
function doc(element: FakeElement | null) {
  return element?.isConnected ? element : null
}

test('A06b1: a phone that can\'t scan as you walk puts Tripod control first and sets Whole home and Object apart', () => {
  const ways: WayId[] = []
  const { home, byId, shown, text } = drawHome({ way: (id) => ways.push(id) })
  home.update(state({ live: false }))
  assert.deepEqual(wayIds(byId('home-ways')), ['photos', 'video'])
  assert.equal(byId('home-way-tripod').parentElement, byId('start-ar-btn').parentElement, 'Tripod control has Scan a room\'s place in the bar')
  const off = byId('home-ways-off')
  assert.ok(shown(off))
  assert.equal(off.getAttribute('role'), 'group')
  assert.deepEqual(wayIds(off), ['whole-home', 'object'])
  assert.equal(text(byId('home-ways-off-why')), 'This phone can\'t scan as you walk')
  for (const id of ['home-way-whole-home', 'home-way-object']) {
    assert.equal(byId(id).getAttribute('aria-disabled'), 'true', id)
    byId(id).click()
  }
  assert.deepEqual(ways, [], 'a way that can\'t run here does nothing')
  assert.equal(shown(byId('start-ar-btn')), false)
  assert.ok(byId('home-way-tripod').classList.contains('is-lead'), 'Tripod control is the one to press first')
  byId('home-way-tripod').click()
  byId('home-way-video').click()
  assert.deepEqual(ways, ['tripod', 'video'])

  home.update(state({ live: true }))
  assert.equal(byId('home-way-object').getAttribute('aria-disabled'), null)
  assert.deepEqual(wayIds(byId('home-ways')), ['whole-home', 'object', 'tripod', 'photos', 'video'])
  assert.equal(shown(byId('home-ways-off')), false)
  assert.equal(shown(byId('start-ar-btn')), true)
})

test('on any headset Scan knows, Home says headset where it would say phone, and only a PICO gets Other ways to scan', () => {
  for (const [name, userAgent, headset] of [
    ['PICO Browser', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) PicoBrowser/4.0.6 Chrome/147.0.7727.15 VR Safari/537.36', true],
    ['Quest Browser', 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0 Chrome/147.0.7727.15 VR Safari/537.36', true],
    ['XREAL Aura', 'Mozilla/5.0 (Linux; Android 14; XREAL Aura) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.15 Mobile Safari/537.36', true],
    ['an Android phone', 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.15 Mobile Safari/537.36', false],
  ] as const) {
    // As src/main.ts does: the PICO action is for PICO Browser alone.
    const pico = name === 'PICO Browser'
    const { doc, home, byId, text, container } = drawHome(pico ? { picoOptions: ignore } : {})
    Object.assign(doc.defaultView!, { navigator: { userAgent } })
    home.update(state({ offline: true, problem: { kind: 'offline' } }))
    const device = headset ? 'headset' : 'phone'
    assert.equal(text(container.querySelector('.fp-home-banner')), `You're offline. Scans save on this ${device} and send when you're back online.`, name)
    home.update(state({ offline: true, problem: { kind: 'offline' }, sendsLater: false }))
    assert.equal(text(container.querySelector('.fp-home-banner')), `You're offline. Scans made now stay on this ${device}.`, name)
    home.update(state({ problem: { kind: 'site-without-server' } }))
    assert.ok(text(container.querySelector('.fp-home-banner')).startsWith(`No server here. Scans stay on this ${device} and nothing gets named.`), name)
    home.update(state({ live: false }))
    assert.equal(text(byId('home-ways-off-why')), headset ? 'Live tracking unavailable' : HOME_COPY.noLiveScanning, name)
    assert.equal(!!doc.getElementById('home-pico-options'), pico, name)
  }
})

test('over a plain http link Home says the link is why, in the start screen\'s words, not that the phone can\'t scan', (t) => {
  const { doc, home, byId, shown, text } = drawHome()
  const page = doc.defaultView as unknown as { isSecureContext?: boolean }
  page.isSecureContext = false
  home.update(state({ live: false }))
  assert.ok(shown(byId('home-ways-off')))
  assert.equal(text(byId('home-ways-off-why')), 'Camera and AR need HTTPS. Ask for the https:// link.')
  const insecure = probeVerdict({ secureContext: false, xr8Loaded: true, webxrApi: true, immersiveArAdvertised: true })
  assert.equal(HOME_COPY.needsHttps, insecure.detail, 'the words the start screen has for that page')

  // The same page once secure: a phone that still can't scan as you walk is told so.
  page.isSecureContext = true
  home.update(state({ live: false, placeName: 'Garden' }))
  assert.equal(text(byId('home-ways-off-why')), 'This phone can\'t scan as you walk')

  // A headset over plain http is told about the link too.
  const headset = drawHome({ picoOptions: () => {} })
  ;(headset.doc.defaultView as unknown as { isSecureContext?: boolean }).isSecureContext = false
  headset.home.update(state({ live: false }))
  assert.equal(headset.text(headset.byId('home-ways-off-why')), 'Camera and AR need HTTPS. Ask for the https:// link.')

  // The desktop app keeps its own words, a computer's: no https:// link would make it scan as you walk.
  const shell = globalThis as unknown as { __TAURI_INTERNALS__?: unknown }
  shell.__TAURI_INTERNALS__ = {}
  t.after(() => { delete shell.__TAURI_INTERNALS__ })
  const desktop = drawHome()
  ;(desktop.doc.defaultView as unknown as { isSecureContext?: boolean }).isSecureContext = false
  desktop.home.update(state({ live: false }))
  assert.equal(desktop.text(desktop.byId('home-ways-off-why')), 'Live scanning isn’t available here')
})

test('on a computer, Home with no live scanning says so in the words of the page that sent it back, not "This phone"', () => {
  // As src/ui/fp/problem-copy.ts words that page in a browser and in the desktop app.
  assert.equal(HOME_COPY.noLiveHere, cantStartWords('no-live', null).title)
  assert.equal(HOME_COPY.noLiveHere, cantStartWords('no-live', 'desktop').title)
  for (const [name, userAgent, maxTouchPoints, computer] of [
    ['Chromium on Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36', 0, true],
    ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36', 0, true],
    ['Safari on a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 0, true],
    // Safari on an iPad reads as a Mac but for its touch screen.
    ['Safari on an iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 5, false],
    ['an Android phone', 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.15 Mobile Safari/537.36', 5, false],
  ] as const) {
    const ways: WayId[] = []
    const { doc, home, byId, shown, text } = drawHome({ way: (id) => ways.push(id) })
    Object.assign(doc.defaultView!, { navigator: { userAgent, maxTouchPoints } })
    home.update(state({ live: false }))
    assert.equal(text(byId('home-ways-off-why')), computer ? HOME_COPY.noLiveHere : HOME_COPY.noLiveScanning, name)
    // What a phone whose walk failed gets: Tripod control in the bar, then Photos and Video, Whole home and Object set apart.
    assert.deepEqual(wayIds(byId('home-ways')), ['photos', 'video'], name)
    assert.deepEqual(wayIds(byId('home-ways-off')), ['whole-home', 'object'], name)
    for (const id of ['home-way-whole-home', 'home-way-object']) byId(id).click()
    assert.deepEqual(ways, [], name)
    assert.equal(shown(byId('start-ar-btn')), false, name)
    assert.ok(byId('home-way-tripod').classList.contains('is-lead'), name)
    // While live scanning is on the table, the heading is not drawn.
    home.update(state({ live: true }))
    assert.equal(shown(byId('home-ways-off')), false, name)
    assert.equal(shown(byId('start-ar-btn')), true, name)
  }
})

test('a server that can\'t build rooms from Tripod, Video and Photos says so with the ways that need it', () => {
  const { home, byId, shown, text } = drawHome()
  home.update(state({ rebuilds: 'no' }))
  assert.equal(shown(byId('home-ways-rebuild')), true)
  assert.equal(text(byId('home-ways-rebuild')), 'beta-red can\'t build rooms from these yet.')
  assert.ok(byId('home-ways-rebuild').closest('.fp-ways-panel'), 'under More ways to scan')
  home.update(state({ live: false, rebuilds: 'no' }))
  assert.equal(byId('home-ways-rebuild').closest('.fp-ways-panel'), null, 'and in the open where Tripod control leads')
  home.update(state({ rebuilds: 'yes' }))
  assert.equal(shown(byId('home-ways-rebuild')), false)
  assert.equal(text(byId('home-ways-rebuild')), '')
})

function room(overrides: Partial<HomeRoom> & Pick<HomeRoom, 'id'>): HomeRoom {
  return { name: overrides.id, things: 0, scannedAt: null, linedUp: true, building: false, waiting: 0, sending: 0, latestScanId: null, ...overrides }
}

const A07: HomeModel = (() => {
  const rooms = [
    room({ id: 'living', name: 'Living room', things: 18, scannedAt: new Date(2026, 11, 14, 8).getTime() }),
    room({ id: 'kitchen', name: 'Kitchen', things: 13, building: true, scannedAt: new Date(2026, 11, 13, 8).getTime() }),
    room({ id: 'hall', name: 'Hall', things: 4, scannedAt: new Date(2026, 11, 9, 8).getTime() }),
    room({ id: 'bedroom', name: 'Bedroom', things: 9, linedUp: false, waiting: 1 }),
    room({ id: NO_ROOM_ID, name: null, things: 0, scannedAt: new Date(2026, 11, 14, 9).getTime() }),
  ]
  return { projectId: 'home', rooms, things: 44, tray: [rooms[3]!] }
})()

test('A07: a place with rooms lists them with their lines and pills, and the tray with Line up', () => {
  const opened: string[] = []
  const lined: string[] = []
  let looked = 0
  const { home, byId, shown, text } = drawHome({
    openRoom: (r) => opened.push(r.id),
    lineUp: (r) => lined.push(r.id),
    lookAround: () => { looked += 1 },
  })
  home.update(state({ model: A07 }))
  assert.equal(text(byId('home-place-meta')), '5 rooms. 44 things.')
  assert.equal(shown(byId('home-plan')), false, 'no empty dots once there are rooms and no plan with no floor read')
  assert.ok(shown(byId('home-look-around')))
  // One of the two shows: See in 3D on a phone or a tablet, View and edit on a computer (app.css).
  assert.deepEqual(byId('home-look-around').querySelectorAll('.fp-go-label span').map((label) => [label.className, text(label)]), [['is-narrow', 'See in 3D'], ['is-wide', 'View and edit']])
  byId('home-look-around').click()
  assert.equal(looked, 1)

  const tray = fake(byId('home-tray-heading')).closest('.fp-home-tray')!
  assert.ok(shown(tray))
  assert.equal(text(byId('home-tray-heading')), 'Not lined up yet')
  const trayRow = tray.querySelector('.fp-row')!
  assert.equal(text(trayRow.querySelector('.fp-row-title')), 'Bedroom')
  assert.equal(text(byId('home-tray-line')), 'Line them up to add them to your plan.')
  assert.equal(tray.querySelectorAll('.fp-row').length, 1)
  const lineUp = tray.querySelector('button.fp-btn')!
  assert.equal(text(lineUp), 'Line up')
  lineUp.click()
  assert.deepEqual(lined, ['bedroom'])
  assert.deepEqual(opened, [], 'Line up is beside the row, not in it')

  const rows = byId('home-rooms').querySelectorAll('.fp-row')
  assert.deepEqual(rows.map((row) => [
    text(row.querySelector('.fp-row-title')),
    text(row.querySelector('.fp-row-meta')),
    row.querySelectorAll('.fp-pill').map((pill) => text(pill)),
  ]), [
    ['Living room', '18 things. Scanned today.', []],
    ['Kitchen', '13 things.', ['Building 3D model']],
    ['Hall', '4 things. Scanned 9 Dec.', []],
    ['No room set', 'Scanned today.', []],
    ['Bedroom', '9 things.', ['Waiting to send']],
  ])
  assert.ok(rows[1]!.querySelector('.fp-pill.is-info'))
  assert.ok(rows[4]!.querySelector('.fp-pill.is-warning'))
  rows[2]!.click()
  rows[4]!.click()
  assert.deepEqual(opened, ['hall', 'bedroom'], 'each room is listed once and opens from there')
})

/** Floors as src/project/home-plan.ts gives them, with these rooms side by side on the plan. */
function floors(onPlan: string[], alone: string[] = [], reading = false): HomeFloors {
  const floorOf = (id: string, i: number) => ({ id, name: id, cols: 4, rows: 3, tiles: new Array(12).fill('seen'), things: [{ id: `${id}-tv`, name: 'TV', x: 1, y: 1 + i / 10, size: 1 }] })
  return {
    plan: reading ? [] : onPlan.map((id, i) => ({ x: i * 5, y: 0, room: floorOf(id, i) })),
    reading,
    rooms: new Map([...onPlan, ...alone].map((id, i) => [id, floorOf(id, i)])),
  }
}

test('A07: the plan draws the lined-up rooms with their names and each row has its footprint', () => {
  const opened: string[] = []
  const { home, byId, shown } = drawHome({ openRoom: (r) => opened.push(r.id) })
  const plan = byId('home-plan')
  ;(plan as unknown as { clientWidth: number }).clientWidth = 377
  const drawing = () => plan.querySelector('.fp-footprint')!
  const thumbOf = (row: FakeElement) => row.querySelector('.fp-thumb-room')!
  const rowOf = (id: string) => byId('home-rooms').querySelectorAll('.fp-row').find((row) => row.dataset['room'] === id)!

  // While the floors are read the frame holds its place: dots, without the sentence that says the place is empty.
  home.update(state({ model: A07, floors: floors(['living'], [], true) }))
  assert.equal(shown(plan), true)
  assert.equal(shown(plan.querySelector('.fp-plan-say')), false)
  assert.equal(shown(drawing()), false)
  assert.equal(plan.getAttribute('aria-label'), null)
  assert.equal(thumbOf(rowOf('living')).querySelectorAll('.fp-seen').length, 12, 'a footprint shows as it is read')
  assert.ok(thumbOf(rowOf('hall')).querySelector('.fp-icon'), 'a room without a floor uses a symbolic icon')
  assert.equal(thumbOf(rowOf('hall')).querySelectorAll('.fp-seen').length, 0)

  const living = rowOf('living')
  home.drawFloors(floors(['living', 'kitchen', 'hall'], ['bedroom']))
  assert.equal(rowOf('living'), living, 'the rows are not drawn again')
  assert.equal(shown(drawing()), true)
  assert.equal(shown(plan.querySelector('.fp-plan-dots')), false)
  assert.equal(plan.classList.contains('is-empty'), false)
  const svg = drawing().querySelector('svg')!
  assert.equal(svg.getAttribute('aria-label'), 'Plan of Home: living, kitchen and hall. 3 things marked.')
  assert.equal(svg.querySelectorAll('.fp-seen').length, 36)
  assert.equal(svg.querySelectorAll('.fp-dot').length, 0, 'pins in place of a room plan\'s dots')
  assert.deepEqual(svg.querySelectorAll('.fp-pin').map((pin) => pin.dataset['thing']).sort(), ['hall-tv', 'kitchen-tv', 'living-tv'])
  assert.deepEqual(svg.querySelectorAll('.fp-room').map((name) => name.textContent), ['living', 'kitchen', 'hall'], 'rooms are named and things are not, until one is picked')
  // The bedroom isn't lined up: its footprint has the dashed edge, on its row and in the tray.
  assert.equal(thumbOf(rowOf('hall')).querySelectorAll('.fp-dash').length, 0)
  assert.equal(thumbOf(rowOf('bedroom')).querySelectorAll('.fp-dash').length, 1)
  const tray = fake(byId('home-tray-heading')).closest('.fp-home-tray')!
  assert.equal(thumbOf(tray).querySelectorAll('.fp-dash').length, 1)
  assert.equal(thumbOf(tray).getAttribute('aria-hidden'), 'true')

  // Another place with nothing to draw: the plan gives way to its rooms.
  home.update(state({ model: A07, floors: floors([], ['bedroom']) }))
  assert.equal(shown(plan), false)
  // An emptied place is back to the empty plan, named as one.
  home.update(state({ floors: null }))
  assert.equal(shown(plan), true)
  assert.equal(shown(plan.querySelector('.fp-plan-say')), true)
  assert.equal(plan.getAttribute('role'), 'img')
  assert.equal(plan.getAttribute('aria-label'), emptyPlanLabel('Home'))
  assert.deepEqual(opened, [])
})

test('a room whose scan is being sent shows Sending (info), and Waiting to send only for another still waiting (0009)', () => {
  const { home, byId, text } = drawHome()
  const pills = () => byId('home-rooms').querySelectorAll('.fp-row').map((row) => row.querySelectorAll('.fp-pill').map((pill) => [text(pill), pill.className.includes('is-info') ? 'info' : 'warning']))
  home.update(state({ model: { projectId: 'home', things: 3, tray: [], rooms: [
    room({ id: 'living', name: 'Living room', things: 1, waiting: 1, sending: 1 }),
    room({ id: 'office', name: 'Office', things: 1, waiting: 2, sending: 1 }),
    room({ id: 'hall', name: 'Hall', things: 1, waiting: 1 }),
  ] } }))
  assert.deepEqual(pills(), [
    [['Sending', 'info']],
    [['Sending', 'info'], ['Waiting to send', 'warning']],
    [['Waiting to send', 'warning']],
  ])
})

test('with no place chosen the page lists the places, and the simulated room is offered to an empty home alone', () => {
  const opened: string[] = []
  const shownPlaces: boolean[] = []
  const { home, byId, shown, text, container } = drawHome({ places: () => placesDo((what) => opened.push(what)), placesShown: (on) => shownPlaces.push(on) })
  const card = (projectId: string, name: string) => ({ projectId, name, meta: '1 room. 2 things.', waiting: 0, empty: false })
  const places = { cards: [card('home', 'Home'), card('workshop', 'Workshop')], current: null, older: 0 }
  home.update(state({ placeName: HOME_COPY.choosePlace, model: null, places }))
  assert.equal(text(byId('home-place-name')), 'Choose a place')
  assert.ok(shown(byId('home-places')))
  assert.deepEqual(byId('home-places').querySelectorAll('[data-place]').map((row) => row.dataset['place']), ['home', 'workshop'])
  assert.equal(shown(byId('start-simulation')), false)
  byId('home-places').querySelectorAll('[data-place]')[1]!.click()
  assert.deepEqual(opened, ['open:workshop'])

  // One chosen and still being read is not a place to choose again.
  home.update(state({ model: null, places: { ...places, current: 'home' } }))
  assert.equal(shown(byId('home-places')), false)
  assert.deepEqual(shownPlaces, [true, false])
  home.update(state())
  assert.ok(shown(byId('start-simulation')))
  assert.equal(container.classList.contains('has-rooms'), false)
  home.update(state({ model: A07 }))
  assert.equal(shown(byId('start-simulation')), false)
  assert.ok(container.classList.contains('has-rooms'))
})

test('Quick capture and Start or join a room are under More ways to scan', () => {
  let joined = 0
  const { home, byId, shown, text } = drawHome({ sharedRoom: () => { joined += 1 } })
  home.update(state({ model: A07 }))
  assert.equal(shown(byId('home-ways-panel')), false, 'the menu is closed')
  assert.deepEqual(byId('home-ways-also').querySelectorAll('.fp-way-title').map((title) => text(title)), ['Quick capture', 'Start or join a room'])
  byId('home-shared-room').click()
  assert.equal(joined, 1)
})

test('one room has no tray, and Look around in 3D stays hidden offline or with no server', () => {
  const { home, byId, shown, text } = drawHome()
  const one = { projectId: 'home', rooms: [room({ id: 'bedroom', linedUp: false })], things: 0, tray: [] }
  home.update(state({ model: one }))
  assert.equal(shown(fake(byId('home-rooms'))), true)
  assert.equal(byId('home-tray-heading'), null)
  assert.doesNotMatch(text(byId('home-rooms')), /Not lined up/, 'there is no other room to line it up with')
  assert.ok(shown(byId('home-look-around')))
  home.update(state({ model: one, offline: true }))
  assert.equal(shown(byId('home-look-around')), false)
  home.update(state({ model: one, noServer: true, problem: { kind: 'no-server' } }))
  assert.equal(shown(byId('home-look-around')), false)
})

test('on a headset\'s browser, Edit this place in VR opens the place\'s headset editor, under the plan', () => {
  const { home, byId, shown, text } = drawHome()
  const one = { projectId: 'home', rooms: [room({ id: 'bedroom', linedUp: false })], things: 0, tray: [] }
  home.update(state({ model: one }))
  assert.equal(shown(byId('home-vr-editor')), false, 'off a headset there is no link')
  home.update(state({ model: one, vrEditor: '/xr-world.html?world=project-home' }))
  const vr = byId('home-vr-editor')
  assert.ok(shown(vr))
  assert.equal(vr.tagName.toLowerCase(), 'a')
  assert.equal(vr.getAttribute('href'), '/xr-world.html?world=project-home')
  assert.equal(EDIT_IN_VR, 'Edit this place in VR')
  assert.equal(text(vr), EDIT_IN_VR)
  const siblings = vr.parentElement!.children
  assert.equal(siblings[siblings.indexOf(vr) - 1]?.id, 'home-plan-thing', 'it sits under the plan and its picked thing')
  home.update(state({ model: one, vrEditor: '/xr-world.html?world=project-home', offline: true }))
  assert.equal(shown(byId('home-vr-editor')), false, 'offline, as the 3D view')
  home.update(state({ model: { ...one, rooms: [] }, vrEditor: '/xr-world.html?world=project-home' }))
  assert.equal(shown(byId('home-vr-editor')), false, 'with no rooms there is nothing to edit')
  home.update(state({ model: one, vrEditor: null }))
  assert.equal(shown(byId('home-vr-editor')), false)
  assert.equal(byId('home-vr-editor').getAttribute('href'), null)
})

test('Home asks once whether it runs in a headset\'s browser, then gives Home the place\'s headset editor', () => {
  const screen = read('src/ui/fp/home-screen.ts')
  assert.match(screen, /const onHeadset = \(options\.headset \?\? headsetBrowser\)\(\)\.catch\(\(\) => false\)/)
  assert.match(screen, /vrEditor: placeVrEditor\(place, headset\),/)
  assert.match(screen, /headset = vr\n/)
})

test('while the place is read, Home says nothing about it', () => {
  const { home, byId, shown } = drawHome()
  home.update(state({ model: null, placeName: 'Workshop' }))
  assert.equal(shown(byId('home-place-meta')), false)
  assert.equal(shown(byId('home-plan')), false)
  assert.equal(shown(byId('home-rooms')), false)
})

test('the place\'s name opens the switcher, and Settings opens Settings', () => {
  let switched = 0
  let settings = 0
  const { home, byId } = drawHome({ switchPlace: () => { switched += 1 }, settings: () => { settings += 1 } })
  home.update(state())
  const name = fake(byId('home-place-name')).closest('button')!
  assert.equal(name.getAttribute('aria-haspopup'), 'dialog')
  name.click()
  byId('home-topbar').querySelector('button.fp-bar-btn')!.click()
  assert.deepEqual([switched, settings], [1, 1])
})

// ── The switcher, New place and Move drawn ────────────────────────────────────────────────────────────────────────

/** The sheets open on the page's back stack, which is window.history's. */
function pageWithHistory() {
  const history = new FakeHistory()
  Object.assign(globalThis, {
    window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} },
  })
  return new FakeDocument()
}

const VIEW: PlacesView = {
  cards: [
    { projectId: 'home', name: 'Home', meta: '4 rooms. 44 things.', waiting: 0, empty: false },
    { projectId: 'workshop', name: 'Workshop', meta: '1 room. 40 things.', waiting: 1, empty: false },
    { projectId: 'shop', name: 'Shop', meta: 'No rooms yet', waiting: 0, empty: true },
  ],
  current: 'home',
  older: 3,
}

test('A08: Places lists each place, marks the open one, and offers the older scans and New place', () => {
  const doc = pageWithHistory()
  const chosen: string[] = []
  let made = 0
  let moved = 0
  const switcher = openPlaceSwitcher({
    doc: asDocument(doc),
    view: VIEW,
    onOpen: (id) => chosen.push(id),
    onNewPlace: () => { made += 1 },
    onMove: () => { moved += 1 },
  })
  const sheet = fake(switcher.sheet.element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  assert.equal(text(sheet.querySelector('.fp-sheet-title')), 'Places')
  const cards = sheet.querySelectorAll('.fp-place')
  assert.deepEqual(cards.map((card) => [
    text(card.querySelector('.fp-place-name')),
    text(card.querySelector('.fp-place-meta')),
    text(card.querySelector('.fp-pill')),
    card.getAttribute('aria-current'),
  ]), [
    ['Home', '4 rooms. 44 things.', '', 'true'],
    ['Workshop', '1 room. 40 things.', '1 scan waiting to send', null],
    ['Shop', 'No rooms yet', '', null],
  ])
  assert.equal(text(cards[0]!.querySelector('.fp-row-check')), 'Open')
  assert.ok(cards[2]!.classList.contains('is-empty'))
  assert.equal(text(sheet.querySelector('.fp-places-older .fp-row-title')), '3 older scans')
  assert.ok(text(sheet).includes('Not in a place'))
  assert.equal(text(doc.getElementById('places-move')), 'Move to a place')
  assert.equal(text(doc.getElementById('places-new')), 'New place')
  cards[1]!.click()
  doc.getElementById('places-move')!.click()
  doc.getElementById('places-new')!.click()
  assert.deepEqual([chosen, moved, made], [['workshop'], 1, 1])

  switcher.update({ ...VIEW, older: 0 })
  assert.equal(doc.getElementById('places-move'), null, 'no older scans, no Move')
  switcher.sheet.close()
})

test('A08: a place shared with this account is listed under Shared with you, with its role in words', () => {
  const doc = pageWithHistory()
  const chosen: string[] = []
  const switcher = openPlaceSwitcher({
    doc: asDocument(doc),
    view: { ...VIEW, cards: [...VIEW.cards, { projectId: 'corner', name: 'Corner shop', meta: '2 rooms', waiting: 0, empty: false, role: 'Can look' }] },
    onOpen: (id) => chosen.push(id),
    onNewPlace: () => {},
    onMove: () => {},
  })
  const sheet = fake(switcher.sheet.element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  const lists = sheet.querySelectorAll('.fp-place-list')
  assert.deepEqual(lists.map((list) => list.getAttribute('aria-label')), ['Places', 'Shared with you'])
  assert.deepEqual(lists[0]!.querySelectorAll('.fp-place-name').map(text), ['Home', 'Workshop', 'Shop'])
  const shared = lists[1]!.querySelectorAll('.fp-place')
  assert.deepEqual(shared.map((card) => [text(card.querySelector('.fp-place-name')), text(card.querySelector('.fp-place-name .fp-pill')), text(card.querySelector('.fp-place-meta'))]),
    [['Corner shop Can look', 'Can look', '2 rooms']])
  assert.ok(text(sheet).indexOf('Shared with you') < text(sheet).indexOf('Not in a place'), 'Shared with you sits above Not in a place')
  shared[0]!.click()
  assert.deepEqual(chosen, ['corner'])
  switcher.update(VIEW)
  assert.equal(sheet.querySelectorAll('.fp-place-list').length, 1, 'nothing shared, no section')
  switcher.sheet.close()
})

test('the roles a shared place can be listed with use the share control\'s words', () => {
  assert.equal(PLACES_COPY.shared, 'Shared with you')
  assert.deepEqual(SHARED_ROLE_WORDS, { viewer: 'Can look', commenter: 'Can comment', editor: 'Can edit' })
})

test('A08 with no place yet lists the Home a first save makes, open, and a tap on it closes the sheet', () => {
  // A new phone: Home's page says Home / No rooms yet, so Places does too, and isn't an empty sheet.
  const doc = pageWithHistory()
  const chosen: string[] = []
  const switcher = openPlaceSwitcher({
    doc: asDocument(doc),
    view: { cards: [], current: null, firstPlace: 'Home', older: 0 },
    onOpen: (id) => chosen.push(id),
    onNewPlace: () => {},
    onMove: () => {},
  })
  const sheet = fake(switcher.sheet.element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  const cards = sheet.querySelectorAll('.fp-place')
  assert.deepEqual(cards.map((card) => [text(card.querySelector('.fp-place-name')), text(card.querySelector('.fp-place-meta')), card.getAttribute('aria-current')]),
    [['Home', 'No rooms yet', 'true']])
  assert.equal(text(cards[0]!.querySelector('.fp-row-check')), 'Open')
  assert.ok(cards[0]!.classList.contains('is-empty'))
  cards[0]!.click()
  assert.deepEqual(chosen, [], 'it opens nothing new')
  assert.equal(switcher.sheet.open, false, 'the sheet closes on the place already open')

  const listed = openPlaceSwitcher({ doc: asDocument(pageWithHistory()), view: { ...VIEW, firstPlace: 'Home' }, onOpen: () => {}, onNewPlace: () => {}, onMove: () => {} })
  assert.equal(fake(listed.sheet.element).querySelectorAll('.fp-place').length, 3, 'with a place open, no first place is added')
  listed.sheet.close()
})

test('New place asks for a name and a type, and says when the name is missing or the place couldn\'t be made', async () => {
  const doc = pageWithHistory()
  const saved: [string, string][] = []
  let answer: string | null = 'Creating a Place needs a connection'
  const sheet = openNewPlace({
    doc: asDocument(doc),
    save: async (name, type) => {
      saved.push([name, type])
      return answer
    },
  })
  const dialog = fake(sheet.element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  assert.equal(text(dialog.querySelector('.fp-sheet-title')), 'New place')
  const input = dialog.querySelector('input')!
  assert.equal((input as unknown as HTMLInputElement).placeholder, 'Workshop')
  assert.equal(input.getAttribute('autocapitalize'), 'words')
  const chips = dialog.querySelectorAll('.fp-chip')
  assert.deepEqual(chips.map((chip) => text(chip)), ['Home', 'Workshop', 'Shop', 'Rental', 'Office', 'Other'])
  assert.equal(dialog.querySelectorAll('input').length, 1, 'no latitude, longitude or address')
  const save = doc.getElementById('new-place-save')!
  assert.equal(text(save), 'Save place')

  save.click()
  await settle()
  assert.deepEqual(saved, [])
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.ok(text(dialog).includes('Give the place a name.'))

  input.value = '  Workshop '
  chips[1]!.click()
  save.click()
  await settle()
  assert.deepEqual(saved, [['Workshop', 'Workshop']])
  assert.ok(sheet.open, 'a place not made keeps the sheet open')
  assert.ok(text(dialog).includes('Creating a Place needs a connection'))

  answer = null
  save.click()
  await settle()
  assert.equal(sheet.open, false)
})

test('Move N older scans picks the place Home shows first and moves them there', async () => {
  const doc = pageWithHistory()
  const into: string[] = []
  const sheet = openMoveOlder({
    doc: asDocument(doc),
    count: 3,
    cards: VIEW.cards,
    current: 'home',
    move: async (id) => { into.push(id) },
  })
  const dialog = fake(sheet.element)
  const text = (element: FakeElement | null) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  assert.equal(text(dialog.querySelector('.fp-sheet-title')), 'Move 3 older scans')
  assert.ok(text(dialog).includes('Choose the place they belong to.'))
  const choices = dialog.querySelectorAll('.fp-move-choice')
  assert.deepEqual(choices.map((choice) => [text(choice), choice.getAttribute('aria-checked')]), [
    ['Home', 'true'],
    ['Workshop', 'false'],
    ['Shop', 'false'],
  ])
  choices[1]!.click()
  assert.equal(choices[1]!.getAttribute('aria-checked'), 'true')
  assert.equal(choices[0]!.getAttribute('aria-checked'), 'false')
  const move = doc.getElementById('move-older')!
  assert.equal(text(move), 'Move')
  move.click()
  await settle()
  assert.deepEqual(into, ['workshop'])
  assert.equal(sheet.open, false)
})

// ── Notices (CI-Engineering#614): what the phone kept or couldn't send, which `#status-text` alone never showed ──────

test('a notice is a card under the server\'s card with its action and Not now: the action runs and closes it', () => {
  const ran: string[] = []
  const { home, byId, shown, text } = drawHome()
  home.update(state({ noServer: true, problem: { kind: 'no-server' } }))
  const notices = byId('home-notices')
  assert.equal(shown(notices), false, 'nothing to say: no cards')
  home.notice({
    id: 'kept-walk',
    message: 'Earlier scan kept in Past scans',
    note: '3 objects, not shown or exported',
    tone: 'neutral',
    action: { label: HOME_NOTICE_COPY.pastScans, run: () => { ran.push('past scans') } },
  })
  assert.ok(shown(notices))
  const parts = byId('home-body').children
  const banner = parts.findIndex((part) => part.classList.contains('fp-home-banner'))
  assert.equal(parts[banner + 1], notices, 'right under the server\'s card')
  const card = byId('home-notice-kept-walk')
  assert.equal(text(card.querySelector('.fp-error-msg')), 'Earlier scan kept in Past scans')
  assert.equal(text(card.querySelector('.fp-error-note')), '3 objects, not shown or exported')
  assert.ok(card.classList.contains('is-neutral'))
  assert.equal(card.getAttribute('role'), 'status')
  assert.deepEqual(card.querySelectorAll('button').map((button) => text(button)), ['Past scans', 'Not now'])
  fake(byId('home-notice-kept-walk-action')).click()
  assert.deepEqual(ran, ['past scans'])
  assert.equal(doc(card), null, 'the action closes it')
  assert.equal(shown(notices), false)
})

test('Not now closes a card alone, a newer notice of the same id takes its place on top and Home\'s redraws keep them', () => {
  const { home, byId, shown, text } = drawHome()
  home.update(state())
  const refused = (message: string) => ({ id: 'scan-refused', message, tone: 'error' as const, action: { label: 'Scans on this phone', run: () => {} } })
  home.notice({ id: 'storage', message: 'Storage nearly full', note: 'Old sessions may not save', tone: 'warn' })
  home.notice(refused('The server refused a scan (500).'))
  const notices = byId('home-notices')
  assert.deepEqual(notices.children.map((card) => card.id), ['home-notice-scan-refused', 'home-notice-storage'], 'newest first')
  assert.ok(byId('home-notice-storage').classList.contains('is-warn'))
  assert.deepEqual(byId('home-notice-storage').querySelectorAll('button').map((button) => text(button)), ['Not now'], 'no action: Not now alone')
  assert.equal(byId('home-notice-scan-refused').getAttribute('role'), 'alert', 'a scan the server refused is an error')

  home.notice(refused('A scan is too large for the server.'))
  assert.deepEqual(notices.children.map((card) => card.id), ['home-notice-scan-refused', 'home-notice-storage'], 'one card for one thing')
  assert.equal(text(byId('home-notice-scan-refused').querySelector('.fp-error-msg')), 'A scan is too large for the server.')

  home.update(state({ problem: { kind: 'offline' }, offline: true }))
  home.update(state())
  assert.equal(notices.children.length, 2, 'Home\'s redraws leave the cards alone')

  fake(byId('home-notice-storage-close')).click()
  assert.deepEqual(notices.children.map((card) => card.id), ['home-notice-scan-refused'])
  assert.ok(shown(notices))
  fake(byId('home-notice-scan-refused-close')).click()
  assert.equal(shown(notices), false, 'the last card gone: the slot goes too')
})

test('a warning said while no walk shows the camera is a card on Home; over a shown camera it is a toast and no card', () => {
  const { home, byId, shown, text } = drawHome()
  home.update(state())
  const said: Array<[string, string | undefined]> = []
  const camera = { element: { hidden: true }, say: (words: string, kind?: string) => { said.push([words, kind]) } }
  const settings: string[] = []
  assert.equal(sayWhereSeen(storageNotice(true, () => { settings.push('open') }), { camera, home }), 'home')
  assert.deepEqual(said, [], 'no camera: no toast')
  const card = byId('home-notice-storage')
  assert.equal(text(card.querySelector('.fp-error-msg')), 'Storage nearly full')
  assert.equal(text(card.querySelector('.fp-error-note')), 'Remove the AI model in Settings to free space')
  assert.deepEqual(card.querySelectorAll('button').map((button) => text(button)), ['Open Settings', 'Not now'])
  fake(byId('home-notice-storage-action')).click()
  assert.deepEqual(settings, ['open'])

  camera.element.hidden = false
  assert.equal(sayWhereSeen(storageNotice(false, () => {}), { camera, home }), 'camera')
  assert.deepEqual(said, [['Storage nearly full. Old sessions may not save', 'warn']])
  assert.equal(shown(byId('home-notices')), false, 'the walk is under way: Home has no card for it')
})

// ── Home at a glance: the bar, the markers and the lists ──────────────────────────────────────────────────────────

const placed = (id: string, label: string, roomId: string): HomeThing =>
  ({ id, label, roomId, description: null, confidence: 0.9, seenAt: null, scanIds: [], photo: null, position: { x: 0, y: 0, z: 0 } } as unknown as HomeThing)

const ONE_ROOM: HomeModel = { projectId: 'home', rooms: [room({ id: NO_ROOM_ID, name: null, things: 2 })], things: 2, tray: [] }

test('the bar asks and edits only for someone who may, and shows, asks and edits only what has been scanned', () => {
  const went: string[] = []
  const { home, byId, shown } = drawHome({ lookAround: () => went.push('3d'), askAi: () => went.push('ask'), edit: () => went.push('edit') })
  home.update(state({ model: ONE_ROOM, canAsk: true, canEdit: true, placeActions: true }))
  for (const id of ['home-look-around', 'home-ask-ai', 'home-edit']) {
    assert.equal(shown(byId(id)), true, id)
    byId(id).click()
  }
  assert.deepEqual(went, ['3d', 'ask', 'edit'])
  home.update(state({ model: ONE_ROOM, canAsk: false, canEdit: false, placeActions: true }))
  assert.deepEqual(['home-look-around', 'home-ask-ai', 'home-edit'].map((id) => shown(byId(id))), [true, false, false], 'a place somebody shares to look at')
  home.update(state({ canAsk: true, canEdit: true, placeActions: true }))
  assert.equal(shown(byId('home-look-around').parentElement), false, 'an empty place')
})

test('a tap on a marker names the thing under the plan, its row opens it, and a tap beside it puts it down', () => {
  const opened: string[] = []
  const rooms: string[] = []
  const { home, byId, shown, text } = drawHome({ openThing: (thing) => opened.push(thing.id), openRoom: (r) => rooms.push(r.id) })
  const plan = byId('home-plan')
  ;(plan as unknown as { clientWidth: number }).clientWidth = 377
  const three = floors(['living', 'kitchen', 'hall'])
  const things = [placed('living-tv', 'tv', 'living'), placed('kitchen-tv', 'tv', 'kitchen'), placed('hall-tv', 'tv', 'hall'), placed('mug', 'mug', 'hall')]
  home.update(state({ model: A07, floors: three, things: { things, fromPhone: false } }))
  const card = byId('home-plan-thing')
  assert.equal(text(card), 'Tap a marker to see what it is. 1 more under Things.')

  const tap = (x: number, y: number) => plan.querySelector('.fp-footprint')!.dispatchEvent(new FakeEvent('click', { clientX: x, clientY: y, bubbles: true }))
  const at = (id: string) => {
    const back = plan.querySelectorAll('.fp-pin').find((pin) => pin.dataset['thing'] === id)!.querySelector('.fp-pin-back')!
    return [Number(back.getAttribute('cx')), Number(back.getAttribute('cy'))] as const
  }
  tap(...at('kitchen-tv'))
  assert.equal(plan.querySelectorAll('.fp-pin.is-picked').length, 1)
  assert.deepEqual(plan.querySelectorAll('.fp-name').map((name) => name.textContent), ['TV'], 'the picked one has its name')
  card.querySelector('.fp-row')!.click()
  assert.deepEqual(opened, ['kitchen-tv'])

  const [x, y] = at('kitchen-tv')
  tap(x + 40, y + 20)
  assert.equal(plan.querySelectorAll('.fp-pin.is-picked').length, 0)
  assert.deepEqual(rooms, [], 'the tap that puts a thing down opens no room')
  tap(x + 40, y + 20)
  assert.deepEqual(rooms, ['kitchen'], 'the next one does')
  assert.ok(shown(card))
})

test('one room nobody named has the place\'s name, and its things no heading over them', () => {
  const { home, byId, text } = drawHome()
  home.update(state({ placeName: 'Workshop', model: ONE_ROOM, things: { things: [placed('b', 'vise', NO_ROOM_ID), placed('a', 'drill', NO_ROOM_ID)], fromPhone: false } }))
  assert.deepEqual(byId('home-rooms').querySelectorAll('.fp-row-title').map((title) => text(title)), ['Workshop'])
  byId('home-switch').querySelectorAll('[role="radio"]')[2]!.click()
  assert.equal(byId('home-things').querySelector('.fp-things-head'), null)
  assert.deepEqual(byId('home-things').querySelectorAll('.fp-row-title').map((title) => text(title)), ['Drill', 'Vise'], 'by name')
})

/** What Places does with a place, as words. */
function placesDo(did: (what: string) => void, locations: PlacesHandlers['locations'] = async () => []): PlacesHandlers {
  return {
    open: (id) => did(`open:${id}`),
    details: (id) => did(`details:${id}`),
    rename: (id) => did(`rename:${id}`),
    remove: (id) => did(`remove:${id}`),
    move: () => did('move'),
    locations,
  }
}

const placeCardOf = (projectId: string, name: string, extra: Partial<PlaceCard> = {}): PlaceCard =>
  ({ projectId, name, meta: '1 room', waiting: 0, empty: false, canEdit: true, canDelete: true, ...extra })

test('Home\'s mark and the place\'s name open Places; a place that is open lists no others', () => {
  let opened = 0
  const { home, byId, shown, container } = drawHome({ switchPlace: () => { opened += 1 } })
  const cards = [placeCardOf('home', 'Home'), placeCardOf('shop', 'Shop')]
  home.update(state({ places: { cards, current: 'home', older: 0 } }))
  assert.equal(shown(byId('home-places')), false, 'nor does an empty one')
  const mark = container.querySelector('.fp-brand')!
  assert.equal(mark.getAttribute('aria-label'), 'Companion Scan, places')
  mark.click()
  container.querySelector('.fp-place-switch')!.click()
  assert.equal(opened, 2)
})

test('Places: a press opens a place; More beside it renames it, opens its Details or deletes it, as the account may', () => {
  const doc = new FakeDocument()
  const history = new FakeHistory()
  Object.assign(globalThis, { window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} } })
  const did: string[] = []
  const pane = placesPane(asDocument(doc), placesDo((what) => did.push(what)))
  const element = pane.element as unknown as FakeElement
  doc.body.append(element)
  pane.update({ cards: [placeCardOf('home', 'Home'), placeCardOf('flat', 'Flat', { role: 'Can look', canEdit: false, canDelete: false })], current: 'home', older: 2 })
  const words = (at: FakeElement) => at.textContent.replace(/\s+/g, ' ').trim()
  element.querySelectorAll('[data-place]')[1]!.click()
  const more = element.querySelectorAll('.fp-place-more')
  assert.deepEqual(more.map((button) => button.getAttribute('aria-label')), ['More, Home', 'More, Flat'])
  const menu = () => doc.body.querySelectorAll('[role="menuitem"]')
  for (const [index, name] of ['Rename', 'Details', 'Delete'].entries()) {
    more[0]!.click()
    assert.equal(words(menu()[index]!), name)
    menu()[index]!.click()
  }
  more[1]!.click()
  assert.deepEqual(menu().map(words), ['Details'], 'a place shared to look at is not this account\'s to change')
  menu()[0]!.click()
  doc.getElementById('places-move')!.click()
  assert.deepEqual(did, ['open:flat', 'rename:home', 'details:home', 'remove:home', 'details:flat', 'move'])
})
