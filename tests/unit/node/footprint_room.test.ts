/**
 * The Room page (wave 29's 0011, the design's A18): its words, what it says about a room from the place's world, its
 * inventory and the server's report, and the rows it draws in a stand-in document.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NO_ROOM_ID } from '../../../src/project/home-model.ts'
import { readInventory, roomModel, rowObjectId, thingIsUnsure, type InventoryThing } from '../../../src/project/room-model.ts'
import { readServerStages, type ServerStages } from '../../../src/shared/server-capabilities.ts'
import {
  buildingNews,
  removeRoomBody,
  removeRoomTitle,
  deleteScanBody,
  isThisA,
  notesNudge,
  notLinedUpNews,
  notOnServer,
  ROOM_COPY,
  roomMeta,
  scanLine,
  scanWhen,
  showAllThings,
  waitingNews,
} from '../../../src/ui/fp/room-copy.ts'
import type { Project, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function place(areas: [string, string, string?][]): Project {
  return {
    projectId: 'home',
    name: 'Home',
    floors: [],
    areas: areas.map(([areaId, name, kind]) => ({ areaId, name, kind: kind ?? 'room' })),
    createdAt: 1,
    updatedAt: 1,
  } as unknown as Project
}

function scan(scanId: string, areaId: string | null, capturedAt: string, extra: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId,
    filename: `${scanId}.glb`,
    areaId,
    capturedAt,
    calibrationStatus: 'verified',
    localToWorld: IDENTITY,
    calibratedLocalToWorld: IDENTITY,
    detectionCount: 18,
    sessionId: 'sess-1',
    ...extra,
  } as unknown as ScanManifest
}

function world(scans: ScanManifest[], extra: Partial<WorldProject> = {}): WorldProject {
  return {
    worldId: 'w',
    projectId: 'home',
    scans,
    things: Array.from({ length: 18 }, (_, i) => ({ thingId: `t${i}`, areaId: 'living' })),
    jobs: [],
    editPatches: [],
    comments: [],
    ...extra,
  } as unknown as WorldProject
}

const HOME = place([['site', 'Whole place', 'site'], ['living', 'Living room'], ['kitchen', 'Kitchen']])

const ALL: ServerStages = { things: true, models: true, floorPlans: true, photoReal: true, deeper: false, deeperJob: null, tripods: true }

function job(type: WorldJob['type'], scanId: string, status: WorldJob['status'], outcome?: 'skipped'): WorldJob {
  return { jobId: `${type}-${scanId}`, worldId: 'w', type, status, scanId, capabilities: [], createdAt: '', updatedAt: '', ...(outcome ? { outcome } : {}) } as WorldJob
}

function row(id: string, label: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `s-new:${id}:lod`,
    label,
    labelSource: 'scan',
    description: null,
    confidence: 0.9,
    position: { x: 0, y: 0, z: 0 },
    scanId: 's-new',
    scanIds: ['s-new'],
    photos: [{ url: `/sessions/a/keyframes/${id}.jpg`, u: 100, v: 80, width: 640, height: 480, frameId: 'f', scanId: 's-new', depthM: 2 }],
    ...extra,
  }
}

// ── The words ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('A18\'s words, as the design writes them', () => {
  const now = new Date(2026, 11, 14, 22, 0).getTime()
  assert.equal(roomMeta(new Date(2026, 11, 14, 21, 20).getTime(), 18, now), 'Scanned today at 21:20. 18 things.')
  assert.equal(roomMeta(null, 18, now), '18 things.', 'a room with no capture time gives its things alone')
  assert.equal(roomMeta(new Date(2026, 11, 9, 18, 5).getTime(), null, now), 'Scanned 9 Dec at 18:05.')
  assert.equal(scanWhen(new Date(2026, 11, 14, 21, 20).getTime(), now), 'Today at 21:20')
  assert.equal(scanWhen(new Date(2026, 11, 9, 18, 5).getTime(), now), '9 Dec at 18:05')
  assert.equal(scanLine(18), '18 things.')
  assert.equal(scanLine(1), '1 thing.')
  assert.equal(buildingNews('beta-red'), 'Building the 3D model on beta-red.')
  assert.equal(waitingNews('beta-red'), 'Saved on this phone. Waiting to send to beta-red.')
  assert.equal(notLinedUpNews('Home'), 'Not lined up with Home\'s other rooms.')
  assert.equal(isThisA('toy'), 'Is this a toy?')
  assert.equal(isThisA('umbrella'), 'Is this an umbrella?')
  assert.equal(showAllThings(18), 'Show all 18 things')
  assert.equal(notOnServer('beta-red'), 'Not on beta-red. Whoever set up beta-red can add it.')
  assert.equal(notesNudge('Home'), 'Notes are for you and the people you share Home with.')
  assert.equal(removeRoomTitle('Living room'), 'Remove Living room?')
  assert.equal(removeRoomBody('Home'), 'This removes the room from Home. Its scans and photos stay in Home under “No room set”.')
  assert.equal(deleteScanBody('walk.glb', 18, 'beta-red'), "This permanently deletes walk.glb, its photos and its 18 things from beta-red, even if the scan moves to another room or place. Companion Memory keeps any copy sent to it. Delete that there too, on its Memory page.")
  assert.equal(ROOM_COPY.notFound, 'Named from a photo. Its place in the room wasn\'t found.')
  assert.equal(ROOM_COPY.noNotes, 'No notes yet.')
  assert.equal(ROOM_COPY.planCaption, 'Rough plan from your walk')
})

// ── What the page says about a room ────────────────────────────────────────────────────────────────────────────────

test('the head is Home\'s row: the name, the newest scan\'s time, the room\'s things and its scans newest first', () => {
  const model = roomModel({
    place: HOME,
    world: world([scan('s-old', 'living', '2026-12-09T18:05:00Z', { detectionCount: null }), scan('s-new', 'living', '2026-12-14T21:20:00Z')]),
    roomId: 'living',
  })!
  assert.equal(model.room.name, 'Living room')
  assert.equal(model.room.things, 18)
  assert.equal(model.room.scannedAt, Date.parse('2026-12-14T21:20:00Z'))
  assert.deepEqual(model.scans.map((s) => [s.scanId, s.things]), [['s-new', 18], ['s-old', null]])
  assert.equal(model.lead?.scanId, 's-new')
  assert.equal(model.lineUp, 'lined-up')
  assert.equal(model.lineUpNews, false)
})

test('the pill: lined up by the marks, placed by hand in the editor, or not lined up, with Line up beside another room', () => {
  const scans = [scan('s-new', 'living', '2026-12-14T21:20:00Z', { calibrationStatus: 'none' as ScanManifest['calibrationStatus'] }), scan('s-k', 'kitchen', '2026-12-13T10:00:00Z')]
  const notLined = roomModel({ place: HOME, world: world(scans), roomId: 'living' })!
  assert.equal(notLined.lineUp, 'not')
  assert.equal(notLined.lineUpNews, true, 'Kitchen is there to line up with')
  const alone = roomModel({ place: HOME, world: world([scans[0]!]), roomId: 'living' })!
  assert.equal(alone.lineUpNews, false, 'one room has nothing to line up with')
  const provisional = roomModel({ place: HOME, world: world([scan('s-new', 'living', '2026-12-14T21:20:00Z', { calibrationStatus: 'provisional' as ScanManifest['calibrationStatus'] })]), roomId: 'living' })!
  assert.equal(provisional.lineUp, 'lined-up', 'as Home counts it, so the two agree')
})

test('news: Building while one of the room\'s scans builds its model, Waiting while this phone keeps one unsent', () => {
  const scans = [scan('s-new', 'living', '2026-12-14T21:20:00Z')]
  const building = roomModel({ place: HOME, world: world(scans, { jobs: [job('lingbot-map-reconstruct', 's-new', 'processing')] }), roomId: 'living' })!
  assert.equal(building.room.building, true)
  const waiting = roomModel({ place: HOME, world: world(scans), roomId: 'living', waiting: [{ projectId: 'home', areaId: 'living' }] })!
  assert.equal(waiting.room.waiting, 1)
})

test('offline, the room is its name: no scans, no things, nothing to make', () => {
  const model = roomModel({ place: HOME, world: null, roomId: 'living' })!
  assert.equal(model.room.name, 'Living room')
  assert.deepEqual(model.scans, [])
  assert.equal(model.things, null)
  assert.equal(model.make, null)
  assert.equal(roomModel({ place: HOME, world: null, roomId: 'nowhere' }), null, 'a room that is gone has no page')
})

test('things: the inventory\'s rows the room\'s scans saw, split into Things, Check these and Spot not found', () => {
  const inventory = readInventory([
    row('tv', 'TV', { description: 'Wall-mounted, black' }),
    row('toy', 'toy', { confidence: 0.54 }),
    row('named', 'Gran\'s chair', { confidence: 0.4, labelSource: 'person' }),
    row('curtain', 'curtain', { position: null }),
    row('elsewhere', 'oven', { scanId: 's-k', scanIds: ['s-k'], id: 's-k:oven:lod' }),
    { id: 'broken' },
  ])!
  assert.equal(inventory.length, 5, 'a row with no name or scan is not read')
  const model = roomModel({ place: HOME, world: world([scan('s-new', 'living', '2026-12-14T21:20:00Z')]), roomId: 'living', inventory })!
  assert.deepEqual(model.things!.sure.map((t) => t.label), ['TV', 'Gran\'s chair'], 'a find a person named is sure')
  assert.deepEqual(model.things!.unsure.map((t) => t.label), ['toy'])
  assert.deepEqual(model.things!.notFound.map((t) => t.label), ['curtain'])
  const toy = model.things!.unsure[0]!
  assert.equal(toy.objectId, 'toy')
  assert.equal(toy.filename, 's-new.glb', 'the tag edit goes to the scan that holds it')
  assert.deepEqual(toy.photo, { url: '/sessions/a/keyframes/toy.jpg', u: 100, v: 80, width: 640, height: 480, scanId: 's-new', frameId: 'f' })
  assert.equal(model.things!.sure[0]!.description, 'Wall-mounted, black')
})

test('a row\'s tag is the middle of a scan object\'s id; a hand-placed or Thing row has none', () => {
  assert.equal(rowObjectId('s-new:obj-12:lod', 's-new'), 'obj-12')
  assert.equal(rowObjectId('s-new:user-3:lod', 's-new'), null)
  assert.equal(rowObjectId('thing-9', 's-new'), null)
  assert.equal(thingIsUnsure({ confidence: 0.59, labelSource: 'scan' }), true)
  assert.equal(thingIsUnsure({ confidence: 0.6, labelSource: 'scan' }), false)
  assert.equal(thingIsUnsure({ confidence: null, labelSource: 'scan' }), false)
  assert.equal(readInventory({ error: 'nope' }), null)
})

test('Make more: what the server reports, Building while its job runs, Ready once made, the floor plan after the model', () => {
  const scans = [scan('s-new', 'living', '2026-12-14T21:20:00Z')]
  const fresh = roomModel({ place: HOME, world: world(scans), roomId: 'living', stages: ALL })!
  assert.deepEqual(fresh.make!.map((r) => [r.kind, r.state, r.job]), [
    ['model', 'make', 'lingbot-map-reconstruct'],
    ['photoReal', 'make', 'splat-train'],
    ['floorPlan', 'needs-model', 'floor-plan'],
    ['deeper', 'not-here', 'panoptic-scan'],
  ])
  const made = roomModel({
    place: HOME,
    world: world(scans, { jobs: [job('lingbot-map-reconstruct', 's-new', 'completed'), job('splat-train', 's-new', 'queued')] }),
    roomId: 'living',
    stages: { ...ALL, deeper: true, deeperJob: 'splat-detect' },
  })!
  assert.deepEqual(made.make!.map((r) => [r.kind, r.state]), [['model', 'ready'], ['photoReal', 'building'], ['floorPlan', 'make'], ['deeper', 'make']])
  assert.equal(made.make![3]!.job, 'splat-detect', 'deeper analysis is queued as the job the server has')
  const skipped = roomModel({ place: HOME, world: world(scans, { jobs: [job('lingbot-map-reconstruct', 's-new', 'completed', 'skipped')] }), roomId: 'living', stages: ALL })!
  assert.equal(skipped.make![0]!.state, 'make', 'a job the runner skipped made nothing')
  assert.equal(roomModel({ place: HOME, world: world(scans), roomId: 'living' })!.make, null, 'no report, no rows')
  const report = readServerStages({ pipelines: [{ id: 'panoptic-scan', status: 'ready' }, { id: 'splat-detect', status: 'ready' }] })!
  assert.equal(report.deeperJob, 'panoptic-scan')
})

test('Make more: what a server makes by itself says so for a walk it still means to build, and not for another or a server that waits to be asked', () => {
  const soon = (extra: Partial<ScanManifest>, stages: ServerStages) => roomModel({
    place: HOME, world: world([scan('s-new', 'living', new Date().toISOString(), extra)]), roomId: 'living', stages,
  })!.make!.filter((row) => row.soon).map((row) => row.kind)
  assert.deepEqual(soon({ buildsSoon: true }, { ...ALL, buildsAfterMin: 5 }), ['model', 'photoReal'])
  assert.deepEqual(soon({ buildsSoon: true }, ALL), [])
  // Just saved, with fewer photos than a build needs.
  assert.deepEqual(soon({}, { ...ALL, buildsAfterMin: 5 }), [])
  assert.equal(readServerStages({ pipelines: [], buildsAfterMin: 5 })!.buildsAfterMin, 5)
  assert.equal(readServerStages({ pipelines: [], buildsAfterMin: null })!.buildsAfterMin, undefined)
})

test('Make more: a floor plan the upload drew from the phone\'s planes is Ready where the server has no floor-plan stage', () => {
  const scans = [scan('s-new', 'living', '2026-12-14T21:20:00Z')]
  // The store image: no LingBot-Map, so no 3D model and no floor-plan stage, and nothing else to make either.
  const store: ServerStages = { ...ALL, models: false, floorPlans: false, photoReal: false }
  const rows = (jobs: WorldJob[]) => roomModel({ place: HOME, world: world(scans, { jobs }), roomId: 'living', stages: store })!.make!
    .map((r) => [r.kind, r.state])
  assert.deepEqual(rows([job('floor-plan', 's-new', 'completed')]), [
    ['model', 'not-here'],
    ['photoReal', 'not-here'],
    ['floorPlan', 'ready'],
    ['deeper', 'not-here'],
  ], 'the plan the upload drew is there to open')
  assert.equal(rows([job('floor-plan', 's-new', 'processing')])[2]![1], 'building', 'and says so while it is drawn')
  assert.equal(rows([job('floor-plan', 's-new', 'completed', 'skipped')])[2]![1], 'not-here', 'a skipped job drew nothing')
  assert.equal(rows([job('floor-plan', 's-new', 'failed')])[2]![1], 'not-here', 'one that failed cannot be asked for again here')
  assert.equal(rows([])[2]![1], 'not-here')
  assert.equal(rows([job('floor-plan', 'other-scan', 'completed')])[2]![1], 'not-here', 'another scan\'s plan is not this one\'s')
})

test('a walk that sent no photos for 3D: no Make it on what is made from them and the page says what to do', () => {
  assert.equal(ROOM_COPY.noPhotos, 'This scan didn\'t send photos for 3D. Turn on Photos for 3D, then scan the room again.')
  assert.equal(ROOM_COPY.turnOn, 'Turn on')
  const states = (scans: ScanManifest[], extra: Partial<WorldProject> = {}) => {
    const model = roomModel({ place: HOME, world: world(scans, extra), roomId: 'living', stages: ALL })!
    return { noPhotos: model.noPhotos, make: Object.fromEntries(model.make!.map((row) => [row.kind, row.state])) }
  }
  const without = scan('s-new', 'living', '2026-12-14T20:20:00Z', { sessionId: null })
  assert.deepEqual(states([without]), { noPhotos: true, make: { model: 'needs-photos', photoReal: 'needs-photos', floorPlan: 'needs-model', deeper: states([scan('s', 'living', '2026-12-14T20:20:00Z')]).make['deeper'] } })
  assert.equal(states([scan('s-new', 'living', '2026-12-14T20:20:00Z')]).noPhotos, false)
  // Photos counted on a scan whose session isn't linked yet, or one made from pictures: nothing to say.
  assert.equal(states([{ ...without, qualitySummary: { keyframeCount: 40 } } as unknown as ScanManifest]).noPhotos, false)
  assert.equal(states([{ ...without, source: 'video-ingest' }]).noPhotos, false)
  // A job that failed says why on its own row.
  const failed = states([without], { jobs: [job('lingbot-map-reconstruct', 's-new', 'failed'), job('splat-train', 's-new', 'failed')] })
  assert.equal(failed.make['model'], 'failed')
  assert.equal(failed.noPhotos, false)
})

test('notes: the place\'s comments on this room, newest first', () => {
  const comments = [
    { commentId: 'c1', worldId: 'w', body: 'Paint is chipped', areaId: 'living', actorId: 'a', actorRole: 'owner', createdAt: '2026-12-10T10:00:00Z' },
    { commentId: 'c2', worldId: 'w', body: 'New lamp', areaId: 'living', actorId: 'a', actorRole: 'owner', createdAt: '2026-12-12T10:00:00Z' },
    { commentId: 'c3', worldId: 'w', body: 'Kitchen note', areaId: 'kitchen', actorId: 'a', actorRole: 'owner', createdAt: '2026-12-13T10:00:00Z' },
  ]
  const model = roomModel({ place: HOME, world: world([scan('s-new', 'living', '2026-12-14T21:20:00Z')], { comments } as Partial<WorldProject>), roomId: 'living' })!
  assert.deepEqual(model.notes.map((n) => n.body), ['New lamp', 'Paint is chipped'])
})

test('notes: a note on one of the room\'s walks is that room\'s alone, as the editor lists it', () => {
  const note = (commentId: string, body: string, at: { scanId?: string, areaId?: string }) =>
    ({ commentId, worldId: 'w', body, ...at, actorId: 'a', actorRole: 'owner', createdAt: `2026-12-1${commentId.slice(1)}T10:00:00Z` })
  const comments = [
    note('c1', 'The sofa is new', { areaId: 'living' }),
    note('c2', 'On the living room walk', { scanId: 's-living' }),
    note('c3', 'On the kitchen walk', { scanId: 's-kitchen' }),
    note('c4', 'Check the windows before winter', {}),
    note('c5', 'On the walk with no room', { scanId: 'loose' }),
  ]
  const scans = [scan('s-living', 'living', '2026-12-14T21:20:00Z'), scan('s-kitchen', 'kitchen', '2026-12-14T21:30:00Z'), scan('loose', null, '2026-12-14T21:40:00Z')]
  const notesOf = (roomId: string): string[] =>
    roomModel({ place: HOME, world: world(scans, { comments } as Partial<WorldProject>), roomId })!.notes.map((n) => n.body)
  assert.deepEqual(notesOf('living'), ['On the living room walk', 'The sofa is new'])
  assert.deepEqual(notesOf('kitchen'), ['On the kitchen walk'])
  // No room set keeps the notes that name no room, but not one whose walk is in a room: that one is the room's.
  assert.deepEqual(notesOf(NO_ROOM_ID), ['On the walk with no room', 'Check the windows before winter'])
})

test('the scans with no room are one row\'s page, as Home files them', () => {
  const model = roomModel({ place: HOME, world: world([scan('loose', null, '2026-12-14T21:20:00Z')]), roomId: NO_ROOM_ID })!
  assert.equal(model.room.name, null)
  assert.deepEqual(model.scans.map((s) => s.scanId), ['loose'])
})

// ── Wiring ───────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a room on Home opens its Room page, not the editor; Look around in 3D and Line up still open the editor', () => {
  const main = read('src/main.ts')
  assert.match(main, /openRoom: \(room\) => homeScreen\?\.openRoom\(room\)/)
  assert.doesNotMatch(main, /openRoom: \(room\) => openEditorOn/)
  assert.match(main, /lineUp: \(room\) => openEditorOn\(homePlaceId\(\), room\.latestScanId, true\)/)
  const screen = read('src/ui/fp/home-screen.ts')
  assert.match(screen, /`\/worlds\/\$\{encodeURIComponent\(`project-\$\{place\.projectId\}`\)\}\$\{rest\}`/, 'jobs and notes go to the place\'s world')
  assert.match(screen, /\/tag-edits`/, 'Check these goes through the scan\'s tag edit')
})

test('Scan again starts a walk whose Finish names the room; any other walk names none', () => {
  const main = read('src/main.ts')
  assert.match(main, /scanAgain: \(name\) => \{\s*walkKind = 'room'\s*walkRoomName = name/)
  assert.match(main, /roomName: finishDraft\?\.name \?\? walkRoomName,/)
  // A rejected capture must leave a pending room name alone. Every allowed mode resets it.
  assert.match(main, /const runWay = \(id: WayId\): void => \{\s*if \(id === 'person' && !PERSON_CAPTURE_ENABLED\) return\s*walkRoomName = null/)
  const finish = read('src/ui/fp/finish-sheet.ts')
  assert.match(finish, /facts\.roomName && facts\.kind !== 'object' \? \{ name: facts\.roomName, suggested: false \}/)
})

test('the inventory\'s row is the server\'s InventoryRow: the fields the page reads are the ones it writes', () => {
  const server = read('server/inventory.ts')
  for (const field of ['id: string', 'label: string', 'labelSource:', 'description: string | null', 'confidence: number | null', 'position: Vec3 | null', 'scanId: string', 'scanIds: string[]', 'photos: InventoryPhoto[]']) {
    assert.ok(server.includes(field), `InventoryRow has ${field}`)
  }
  const sample: InventoryThing[] = readInventory([row('tv', 'TV')])!
  assert.ok(sample[0]!.position)
})
