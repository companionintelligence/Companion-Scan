/**
 * The map placement editor without a browser: its state (src/viewer/geo-placement-model.ts) and its client
 * (src/world/scan-geo-client.ts, and the Place location's clear and history in src/world/georef-client.ts), the client run
 * against the real routes in process (server/world/scan_geo_routes.ts, scan_details.ts, georef_routes.ts), so what the editor
 * reads is what the server writes.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-editor.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono, type Context } from 'hono'
import { registerScanGeoRoutes } from '../../../server/world/scan_geo_routes.ts'
import { registerScanDetailsRoutes } from '../../../server/world/scan_details.ts'
import { registerGeoreferenceRoutes } from '../../../server/world/georef_routes.ts'
import {
  GeoPlacementEditor,
  groundGrid,
  headingWords,
  initialDraft,
  niceStepM,
  parseLatLngPair,
  parseNumber,
  saveDraft,
} from '../../../src/viewer/geo-placement-model.ts'
import {
  fetchScanDetails,
  fetchScanGeoPose,
  saveScanDetails,
  saveScanGeoPose,
  SCAN_SAVE_NEEDS_CONNECTION,
  type ScanGeoClientEnv,
  type ScanGeoPoseReply,
} from '../../../src/world/scan-geo-client.ts'
import { clearGeoreference, fetchGeoreferenceHistory, saveGeoreference } from '../../../src/world/georef-client.ts'
import { boundsFootprint, groundDistanceM, headingDifferenceDeg, type FootprintShape } from '../../../src/world/scan-geo.ts'
import type { GeoPose, Project, ProjectGeoreference, ScanEarthAnchor, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const LONDON = { lat: 51.5007, lng: -0.1246 }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** A room 10 m east-west and 4 m north-south in the scan's own frame, its origin in one corner. */
const ROOM: FootprintShape[] = [boundsFootprint({ min: { x: 0, y: 0, z: -4 }, max: { x: 10, y: 2.5, z: 0 } })!]
const DAY = new Date('2026-12-05T12:00:00Z')

const pose = (lat: number | null, lng: number | null): GeoPose => ({ lat, lng, altitudeM: null, bearing: null, accuracyM: null })

function georef(): ProjectGeoreference {
  return {
    origin: { lat: LONDON.lat, lng: LONDON.lng, altitudeM: 11, accuracyM: 3.5 },
    heightDatum: 'ellipsoid',
    bearingDeg: 30,
    bearingAccuracyDeg: 1,
    convention: 2,
    datum: 'WGS84',
    source: 'map-click',
    registeredAt: '2026-12-01T10:00:00.000Z',
    anchorRef: null,
  } as ProjectGeoreference
}

function scanRow(matrix: number[]): ScanManifest {
  return {
    scanId: 'scan-a', projectId: 'proj-1', sessionId: null, filename: 'a.glb', name: 'Kitchen scan', glbUrl: '/scans/a.glb',
    geoPose: pose(null, null), localToWorld: matrix, calibratedLocalToWorld: matrix, accuracyM: null, geoDistanceM: null,
    capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready',
    placementSource: 'georeference', placementUncertaintyM: 3.5,
  } as ScanManifest
}

function worldOf(matrix = IDENTITY): WorldProject {
  const origin = { lat: LONDON.lat, lng: LONDON.lng, altitudeM: 11, bearing: null, accuracyM: 3.5 }
  return {
    worldId: 'world-1', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1', originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    georeference: georef(), georefVersion: 1,
    scans: [scanRow(matrix)], things: [], thingObservations: [], members: [], jobs: [], editPatches: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  } as unknown as WorldProject
}

/** The scan routes on an app of their own over one world in memory, and a client env that calls them in process. */
function server(held: { world: WorldProject }) {
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  let ids = 0
  const deps = {
    findWorld: async () => structuredClone(held.world),
    access: async (_c: Context) => ({ denied: null, actorId: 'member-1' }),
    updateWorld: <T>(_slug: string, mutate: (world: WorldProject) => T) => {
      const run = queue.then(() => {
        const copy = structuredClone(held.world)
        const value = mutate(copy)
        held.world = copy
        return { world: copy, value }
      })
      queue = run.catch(() => undefined)
      return run
    },
    readTextCapped: async (request: Request) => request.text(),
    maxBodyBytes: 64 * 1024,
    now: () => '2026-12-05T12:00:00.000Z',
    newPatchId: () => `patch-${++ids}`,
  }
  registerScanGeoRoutes(app, { ...deps, maxRadiusM: 250 })
  registerScanDetailsRoutes(app, deps)
  const env: ScanGeoClientEnv = {
    fetchFn: async (url, init) => app.request(url, init),
    // The editor's own access token rides here; the client never sees it.
    url: (path) => `${path}?token=editor-token`,
  }
  return { app, env }
}

async function openEditor(env: ScanGeoClientEnv, shapes = ROOM) {
  const reply = await fetchScanGeoPose('kitchen', 'scan-a', env)
  assert.ok(reply, 'the editor read the scan')
  const opened = GeoPlacementEditor.open(reply, shapes, () => DAY)
  assert.ok(opened.ok)
  return opened.editor
}

test('the footprint on the map is at true scale and north-up: a 10 m by 4 m room measures 10 m by 4 m on the ground', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  // The identity placement in the right-handed scene: the scan faces north (its -Z), its +X is east.
  assert.ok(Math.abs(headingDifferenceDeg(editor.draft.headingDeg, 0)) < 1e-6)
  const [ring] = editor.footprint()
  const [a, b, c] = ring!.points
  assert.ok(Math.abs(groundDistanceM(a!, b!) - 10) < 1e-3, 'the +X edge is 10 m long')
  assert.ok(Math.abs(groundDistanceM(b!, c!) - 4) < 1e-3, 'the depth is 4 m')
  assert.ok(b!.lng > a!.lng && Math.abs(b!.lat - a!.lat) < 1e-9, '+X runs due east on a north-up map')
  // a and b are at z = -4, c at z = 0: the scan's -Z, where it faces, is north on the map.
  assert.ok(b!.lat > c!.lat, 'local -Z runs north')
  // The scan's origin is the Place's origin under the identity placement.
  assert.ok(groundDistanceM(editor.draft, LONDON) < 1e-6)
})

test('a drag moves the scan by the same ground offset, a turn turns it about its middle, and each is one step to undo', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  const start = { ...editor.draft }
  const middle = editor.centre()

  editor.beginGesture()
  // Several pointer moves in one drag, ending 6 m east and 3 m north of where it began.
  for (const [east, north] of [[2, 1], [4, 2], [6, 3]] as const) {
    const to = { lat: middle.lat + north / 111_250, lng: middle.lng + east / (111_250 * Math.cos(middle.lat * Math.PI / 180)) }
    editor.moveCentreTo(to)
  }
  editor.endGesture()
  const moved = groundDistanceM(start, editor.draft)
  assert.ok(Math.abs(moved - Math.hypot(6, 3)) < 0.05, `moved ${moved} m`)
  assert.equal(editor.draft.source, 'map-click')

  const before = editor.centre()
  editor.beginGesture()
  const east = { lat: before.lat, lng: before.lng + 20 / (111_320 * Math.cos(before.lat * Math.PI / 180)) }
  editor.turnHandleTo(east)
  editor.endGesture()
  assert.ok(Math.abs(headingDifferenceDeg(editor.draft.headingDeg, 90)) < 0.01, 'it faces the handle: east')
  assert.ok(groundDistanceM(before, editor.centre()) < 0.005, 'and turned in place, about its middle')

  editor.undo()
  assert.ok(Math.abs(headingDifferenceDeg(editor.draft.headingDeg, 0)) < 1e-6, 'one undo takes back the whole turn')
  editor.undo()
  assert.ok(groundDistanceM(start, editor.draft) < 1e-6, 'and one more the whole drag')
  assert.equal(editor.canUndo(), false)
  editor.redo()
  assert.ok(Math.abs(groundDistanceM(start, editor.draft) - Math.hypot(6, 3)) < 0.05)
})

test('typed numbers: a pasted pair, a heading folded into a circle, and accuracies held to their source\'s floor', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  assert.equal(editor.setField('lat', '51.50075, -0.12455'), null)
  assert.equal(editor.draft.lat, 51.50075)
  assert.equal(editor.draft.lng, -0.12455)
  assert.equal(editor.draft.source, 'typed')
  assert.equal(editor.setField('heading', '370°'), null)
  assert.equal(editor.draft.headingDeg, 10)
  assert.equal(editor.setField('lat', 'north'), 'Type a number.')
  assert.match(editor.setField('lat', '95') ?? '', /between/)
  assert.match(editor.setField('accuracy', '0,5 m') ?? '', /no better than 3.5 m/)
  assert.equal(editor.draft.accuracyM, 3.5, 'typed numbers cannot claim better than a map')
  editor.setSource('survey')
  assert.equal(editor.setField('accuracy', '0.05'), null)
  assert.equal(editor.draft.accuracyM, 0.05)
  // A typed height is in the datum of the Place floor's height (here the ellipsoid); none keeps the scan's height in the scene.
  assert.equal(editor.setField('height', '14.2'), null)
  assert.deepEqual(editor.draft.height, { datum: 'ellipsoid', heightM: 14.2 })
  assert.equal(editor.setField('height', ''), null)
  assert.equal(editor.draft.height, null)

  assert.equal(parseNumber('-0.1246'), -0.1246)
  assert.equal(parseNumber('12,5'), 12.5)
  assert.equal(parseNumber('1e5'), null, 'no exponent: a slip of the keyboard is not a number')
  assert.equal(parseLatLngPair('51.5 -0.12')?.lng, -0.12)
  assert.equal(parseLatLngPair('91, 0'), null)
})

test('the heading is true, and the magnetic reading is shown beside it', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  editor.setField('heading', '72.4')
  const magnetic = editor.magnetic()
  assert.ok(magnetic.ok, 'WMM2025 covers London in 2026')
  // magnetic = true - declination, east positive
  assert.ok(Math.abs(magnetic.magneticDeg - ((72.4 - magnetic.declinationDeg + 360) % 360)) < 1e-9)
  const words = headingWords(editor.draft.headingDeg, magnetic)
  assert.match(words, /^Heading 72\.4° true · \d+\.\d° magnetic \(declination \d+\.\d° [EW], WMM2025\)$/)
  assert.match(headingWords(10, { ok: false, status: 'no-place' }), /no magnetic reading here/)
})

test('a save names the revision it read: saved, then a stale save is a conflict that shows where the scan is now', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const first = await openEditor(env)
  const second = await openEditor(env)
  assert.equal(first.unsaved(), true, 'a scan no person has anchored yet is unsaved')
  first.setField('lat', '51.50080, -0.12450')
  first.setField('heading', '45')
  assert.deepEqual(first.problems(), [])

  const saved = await saveScanGeoPose('kitchen', 'scan-a', first.reply.revision, { datum: 'WGS84', ...first.draft }, env)
  assert.equal(saved.status, 'saved')
  const words = first.afterSave(saved)
  assert.equal(words.tone, 'ok')
  assert.equal(first.unsaved(), false)
  assert.equal(first.reply.revision, 1)
  assert.equal(first.reply.anchorHeld, true)
  assert.ok(Math.abs(first.draft.headingDeg - 45) < 1e-9)
  assert.equal(held.world.editPatches.length, 1, 'one placement record in the log')

  // The second editor read the scan before the save.
  second.setField('heading', '90')
  const stale = await saveScanGeoPose('kitchen', 'scan-a', second.reply.revision, { datum: 'WGS84', ...second.draft }, env)
  assert.equal(stale.status, 'conflict')
  const told = second.afterSave(stale)
  assert.equal(told.tone, 'warn')
  assert.match(told.text, /Undo brings yours back/)
  assert.ok(Math.abs(second.draft.headingDeg - 45) < 1e-9, 'it now shows the first editor\'s save')
  assert.equal(second.reply.revision, 1, 'at the revision that save made')
  assert.equal(second.unsaved(), false, 'what it shows is what the server holds')
  assert.equal(held.world.editPatches.length, 1, 'and nothing was written')

  // Saving what the scan already holds is not a conflict, whatever revision it names: a retry after a lost reply.
  const retry = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...first.draft }, env)
  assert.equal(retry.status, 'saved')
  assert.equal(retry.status === 'saved' && retry.unchanged, true)

  // The person's own placement is not thrown away: one Undo brings it back, and it saves over the other at the new revision.
  assert.equal(second.canUndo(), true)
  second.undo()
  assert.ok(Math.abs(second.draft.headingDeg - 90) < 1e-9, 'Undo brings back the heading this person gave')
  assert.equal(second.unsaved(), true)
  const over = await saveScanGeoPose('kitchen', 'scan-a', second.reply.revision, { datum: 'WGS84', ...second.draft }, env)
  assert.equal(over.status, 'saved')
  assert.equal(second.afterSave(over).tone, 'ok')
  assert.equal(second.reply.revision, 2)
  assert.ok(Math.abs(second.draft.headingDeg - 90) < 1e-9)
  assert.equal(held.world.editPatches.length, 2)

  // A conflict whose winner put the scan exactly where this person did leaves nothing to undo, and says so.
  const same = first.afterSave({ status: 'conflict', current: first.reply })
  assert.equal(first.canUndo(), false)
  assert.match(same.text, /to where you put it/)
})

test('what the server refuses, and a save that never reached it, come back as words and change nothing', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  editor.setField('lat', '51.6, -0.1246')
  assert.match(editor.problems().join(' '), /at most 250 m/, 'the editor says so before it sends')
  const far = await saveScanGeoPose('kitchen', 'scan-a', editor.reply.revision, { datum: 'WGS84', ...editor.draft }, env)
  assert.equal(far.status, 'refused')
  assert.equal(editor.afterSave(far).tone, 'error')

  const invalid = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...editor.draft, accuracyM: -1 }, env)
  assert.equal(invalid.status, 'invalid')

  const offlineEnv: ScanGeoClientEnv = { ...env, fetchFn: async () => { throw new TypeError('Failed to fetch') } }
  const offline = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...editor.draft }, offlineEnv)
  assert.deepEqual(offline, { status: 'failed', reason: SCAN_SAVE_NEEDS_CONNECTION, offline: true })
  // A service worker that queued it anyway answers 202 with its header: not delivered.
  const queuedEnv: ScanGeoClientEnv = { ...env, fetchFn: async () => new Response('{}', { status: 202, headers: { 'X-Companion-Queued-Offline': '1' } }) }
  assert.equal((await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...editor.draft }, queuedEnv)).status, 'failed')
  // A Hub's proxy answers for itself while the Scan app restarts: not delivered either, and no word that the scan is gone.
  for (const status of [404, 405]) {
    const proxyEnv: ScanGeoClientEnv = { ...env, fetchFn: async () => new Response('404 page not found\n', { status }) }
    assert.deepEqual(await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...editor.draft }, proxyEnv), offline)
    assert.deepEqual(await saveScanDetails('kitchen', 'scan-a', 0, { name: 'Pantry' }, proxyEnv), offline)
  }
  assert.equal(held.world.editPatches.length, 0)

  // The no-queue header goes only where the page says a worker could queue the save.
  const sent: Array<Record<string, string>> = []
  const recording: ScanGeoClientEnv = {
    ...env,
    noQueue: () => ({ 'X-Companion-No-Queue': '1' }),
    fetchFn: async (url, init) => { sent.push(Object.fromEntries(new Headers(init?.headers))); return env.fetchFn(url, init) },
  }
  await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...initialDraftOf(editor.reply) }, recording)
  assert.equal(sent[0]!['x-companion-no-queue'], '1')
})

test('a decimal comma is a decimal comma: "51,5" in Latitude is 51.5 and the longitude is kept; a pair needs a space or a semicolon', async () => {
  for (const text of ['48,85', '51,5', '-33,45', '48,123', '48,8566']) {
    assert.equal(parseLatLngPair(text), null, `${text} is one number`)
    assert.equal(parseNumber(text), Number(text.replace(',', '.')))
  }
  assert.deepEqual(parseLatLngPair('51.50071, -0.12462'), { lat: 51.50071, lng: -0.12462 }, 'as maps copy a pair')
  assert.deepEqual(parseLatLngPair('51.50071,-0.12462'), { lat: 51.50071, lng: -0.12462 }, 'a bare comma between decimal points')
  assert.deepEqual(parseLatLngPair('51,50071 -0,12462'), { lat: 51.50071, lng: -0.12462 }, 'decimal commas parted by a space')
  assert.deepEqual(parseLatLngPair('51,50071; -0,12462'), { lat: 51.50071, lng: -0.12462 }, 'or by a semicolon')
  assert.deepEqual(parseLatLngPair('51,50071, -0,12462'), { lat: 51.50071, lng: -0.12462 }, 'or by a comma and a space')
  assert.equal(parseLatLngPair('51,5,-0,1'), null, 'commas alone cannot be told apart: not a pair')

  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  const lng = editor.draft.lng
  assert.equal(editor.setField('lat', '51,5005'), null)
  assert.equal(editor.draft.lat, 51.5005)
  assert.equal(editor.draft.lng, lng, 'the longitude is not touched')
  assert.deepEqual(editor.problems(), [], 'and the scan stays near the Place')
})

test('a height is used only in the datum of the Place floor\'s height: the editor offers no other, and the server refuses one', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  assert.deepEqual(editor.frame.originHeight, { datum: 'ellipsoid', heightM: 11 })
  assert.deepEqual(editor.heightDatumChoices().map((choice) => [choice.value, choice.usable]), [['scene', true], ['ellipsoid', true]])
  assert.match(editor.setHeightDatum('orthometric') ?? '', /floor height is measured from the WGS84 ellipsoid/)
  assert.equal(editor.draft.height, null, 'a datum refused changes nothing')
  assert.equal(editor.setHeightDatum('ellipsoid'), null)
  assert.deepEqual(editor.draft.height, { datum: 'ellipsoid', heightM: 11 }, 'starting from the floor\'s height')

  // A height in another datum, as another client could still send one: refused with the reason, and nothing is written.
  const sea = { datum: 'orthometric', heightM: 30, geoidModel: 'EGM2008' } as const
  const refused = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...editor.draft, height: sea }, env)
  assert.equal(refused.status, 'refused')
  assert.equal(refused.status === 'refused' && refused.reason, 'height-datum')
  assert.equal(held.world.editPatches.length, 0)

  // An anchor that has one anyway (saved before the server refused them) is shown as it is, and the editor says why it
  // cannot be saved so.
  const shown = GeoPlacementEditor.open({ ...editor.reply, anchor: { datum: 'WGS84', ...editor.draft, height: sea }, anchorHeld: true }, ROOM, () => DAY)
  assert.ok(shown.ok)
  assert.deepEqual(shown.editor.heightDatumChoices().map((choice) => [choice.value, choice.usable]), [['scene', true], ['ellipsoid', true], ['orthometric', false]])
  assert.match(shown.editor.problems().join(' '), /a height measured from sea level \(EGM2008\) cannot be used/)

  // An unregistered Place: its floor has no height on Earth, so no height can be given at all.
  const bare = { world: { ...worldOf(), georeference: null, georefVersion: 0 } as unknown as WorldProject }
  const { env: bareEnv } = server(bare)
  const plain = await openEditor(bareEnv)
  assert.equal(plain.frame.originHeight, null)
  assert.deepEqual(plain.heightDatumChoices().map((choice) => choice.value), ['scene'])
  assert.match(plain.setField('height', '120') ?? '', /floor has no height on Earth yet/)
  assert.equal(plain.draft.height, null)
  assert.match(plain.setHeightDatum('ellipsoid') ?? '', /floor has no height on Earth yet/)
  const noHeight = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...plain.draft, height: { datum: 'ellipsoid', heightM: 120 } }, bareEnv)
  assert.equal(noHeight.status === 'refused' && noHeight.reason, 'height-datum')
  // Without one it saves, and the pose names no height the scene did not use.
  const saved = await saveScanGeoPose('kitchen', 'scan-a', 0, { datum: 'WGS84', ...plain.draft }, bareEnv)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.status === 'saved' && saved.reply.pose?.height, null)
})

test('saveDraft moves the scan in the 3D view on every answer that placed it, whatever became of the editor', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const editor = await openEditor(env)
  const other = await openEditor(env)
  const send = (expectedRevision: number, anchor: ScanEarthAnchor) => saveScanGeoPose('kitchen', 'scan-a', expectedRevision, anchor, env)
  // The dialog that sent a save may be closed by the time it is answered: saveDraft tells the 3D view without asking.
  const placed: number[][] = []
  editor.setField('heading', '45')
  const first = await saveDraft(editor, send, (placement) => placed.push(placement))
  assert.equal(first.outcome.status, 'saved')
  assert.equal(first.words.tone, 'ok')
  assert.deepEqual(placed, [held.world.scans[0]!.localToWorld], 'the scan is moved where the server put it')

  other.setField('heading', '90')
  const lost = await saveDraft(other, send, (placement) => placed.push(placement))
  assert.equal(lost.outcome.status, 'conflict')
  assert.equal(placed.length, 2, 'a conflict too: the server holds a placement this view may not show yet')
  assert.deepEqual(placed[1], held.world.scans[0]!.localToWorld)

  other.setField('lat', '51.6, -0.1246')
  const refused = await saveDraft(other, send, (placement) => placed.push(placement))
  assert.equal(refused.outcome.status, 'refused')
  assert.equal(refused.words.tone, 'error')
  assert.equal(placed.length, 2, 'a refusal moved nothing')
})

function initialDraftOf(reply: ScanGeoPoseReply) {
  const start = initialDraft(reply)
  assert.ok(start.ok)
  return start.draft
}

test('a Place with no location cannot be edited on the map, and says why', () => {
  const reply = {
    scanId: 'scan-a', filename: 'a.glb', name: 'a', revision: 0, frame: null,
    frameProblem: { reason: 'no-origin', message: 'This Place has no location yet: set one in Place location first.' },
    pose: null, poseProblem: null, anchor: null, anchorHeld: null, placement: IDENTITY, calibratedPlacement: null, maxRadiusM: 250,
  } satisfies ScanGeoPoseReply
  const opened = GeoPlacementEditor.open(reply, ROOM)
  assert.deepEqual(opened, { ok: false, message: 'This Place has no location yet: set one in Place location first.' })
})

test('with no basemap the editor draws a ground grid in round steps, true north-south and east-west', () => {
  assert.equal(niceStepM(37), 50)
  assert.equal(niceStepM(0.7), 1)
  assert.equal(niceStepM(180), 200)
  const lines = groundGrid(LONDON, 100, 60, 50)
  // -100..100 in steps of 50 east-west (5 lines) and -60..60 rounded out to -100..100 north-south (5 lines).
  assert.equal(lines.length, 10)
  const northSouth = lines.slice(0, 5)
  assert.ok(Math.abs(groundDistanceM(northSouth[0]![0], northSouth[1]![0]) - 50) < 1e-3, 'neighbouring lines are 50 m apart')
  assert.ok(Math.abs(northSouth[2]![0].lng - northSouth[2]![1].lng) < 1e-12, 'a north-south line keeps its longitude')
})

test('a scan\'s name and notes: read, saved with the revision read, and a stale save shows what is there now', async () => {
  const held = { world: worldOf() }
  const { env } = server(held)
  const read = await fetchScanDetails('kitchen', 'scan-a', env)
  assert.deepEqual(read, { scanId: 'scan-a', filename: 'a.glb', revision: 0, name: 'Kitchen scan', notes: null, own: false })
  const saved = await saveScanDetails('kitchen', 'scan-a', 0, { name: 'Kitchen, east wall', notes: 'Taken before the cupboards went in.' }, env)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.status === 'saved' && saved.details.name, 'Kitchen, east wall')
  assert.equal(saved.status === 'saved' && saved.details.own, true, 'the server says the name is saved')
  assert.equal(held.world.scans[0]!.name, 'Kitchen, east wall', 'the row carries it')
  const stale = await saveScanDetails('kitchen', 'scan-a', 0, { notes: 'Another note' }, env)
  assert.equal(stale.status, 'conflict')
  assert.equal(stale.status === 'conflict' && stale.current.notes, 'Taken before the cupboards went in.')
  const empty = await saveScanDetails('kitchen', 'scan-a', 1, { name: '   ' }, env)
  assert.equal(empty.status, 'invalid')
})

test('the Place location panel\'s client clears a location by version and reads its history', async () => {
  const projects: Project[] = [{ projectId: 'proj-1', name: 'Kitchen', createdAt: 0, updatedAt: 0 } as Project]
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  registerGeoreferenceRoutes(app, {
    readTextCapped: async (request) => request.text(),
    maxBodyBytes: 64 * 1024,
    mutateProjects: (mutator) => {
      const run = queue.then(() => mutator(projects)).then((outcome) => outcome.result)
      queue = run.catch(() => undefined)
      return run
    },
    loadProjects: async () => projects,
    // main.ts's editor gate (worldEditorDenial), which tests/unit/server/place_write_roles.test.ts holds: every caller passes here.
    editorDenial: async () => null,
    scansOfPlace: async () => [],
    seedHost: { geoPoseFor: () => pose(null, null), matrixFor: () => null },
  })
  const env = { fetchFn: (async (url: string, init?: RequestInit) => app.request(url, init)) as typeof fetch, url: (path: string) => path }
  assert.equal((await saveGeoreference('proj-1', georef(), 0, env)).status, 'saved')
  const stale = await clearGeoreference('proj-1', 0, env)
  assert.equal(stale.status, 'conflict')
  const cleared = await clearGeoreference('proj-1', 1, env)
  assert.deepEqual(cleared, { status: 'cleared', georefVersion: 2, unchanged: false })
  const history = await fetchGeoreferenceHistory('proj-1', env)
  assert.equal(history?.georeference, null)
  assert.deepEqual(history?.history.map((entry) => [entry.georefVersion, entry.reason]), [[1, 'cleared']])
  assert.equal(await fetchGeoreferenceHistory('proj-x', env), null)
})
