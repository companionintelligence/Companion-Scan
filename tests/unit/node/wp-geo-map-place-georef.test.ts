/**
 * Place on map, Clear location and History (G29): the Place's own location and heading set on the map, cleared after a question,
 * and taken back to an earlier record.
 *
 *  - The editor (src/viewer/place-georef-model.ts): where it starts, what a drag, a turn and a typed field do, what a save sends
 *    (the floors, the provenance a record keeps while its numbers are unchanged, the height left behind by a moved origin), and the
 *    preview of the scans checked against what the server does with the same record (`applyPlaceGeoreference`).
 *  - Clear and History (src/viewer/place-georef-history.ts): the question comes before any request, the version named is the one
 *    read, the rows say what each record was and whether it can be restored, and a revert sends the record unchanged.
 *  - Who may: every new call path is a `/projects` route through the georeference client, so behind the session guard
 *    server/main.ts puts on every `/projects` path and under the compare-and-swap. The routes are run in process behind a guard
 *    applied the way server/main.ts applies it, with the client's own requests.
 *  - The hooks in the hub files (viewer.ts, viewer.html, the panel), which a merge could drop.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-place-georef.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono, type MiddlewareHandler } from 'hono'
import { registerGeoreferenceRoutes } from '../../../server/world/georef_routes.ts'
import { applyPlaceGeoreference, placeCalibratedScan, placeFactsFor, type PlacementHost } from '../../../server/world/world_origin.ts'
import { NO_QUEUE_HEADER } from '../../../src/shared/offline-queue.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import {
  ACCURACY_FLOORS,
  georeferenceOriginAsGeoPose,
  sameGeoreference,
} from '../../../src/world/georef.ts'
import {
  adoptGeoreferenceOutcome,
  clearGeoreference,
  fetchGeoreferenceHistory,
  saveGeoreference,
  type GeoreferenceClientEnv,
  type GeoreferenceSeedReply,
} from '../../../src/world/georef-client.ts'
import {
  bearingBetweenDeg,
  footprintOnEarth,
  groundDistanceM,
  offsetOnGround,
  placementFromEarthAnchor,
  sceneEarthFrame,
  type FootprintShape,
} from '../../../src/world/scan-geo.ts'
import { placementTransform } from '../../../src/world/scan-placement.ts'
import type { EditPatch, Project, ProjectGeoreference, ScanEarthAnchor, WorldProject } from '../../../src/world/types.ts'
import { HEIGHT_LEFT_BEHIND_NOTE, SAVED_APPROXIMATE_MESSAGE } from '../../../src/viewer/georeference-form.ts'
import {
  CLEAR_CONFLICT_TEXT,
  CLEARED_MESSAGE,
  clearConfirmText,
  clearPlaceLocation,
  CURRENT_ROW_TEXT,
  DRAFT_PUT_AWAY_TEXT,
  EARLIER_ALIGNMENT_ROW_TEXT,
  historyRows,
  mountPlaceLocationHistory,
  NOTHING_TO_CLEAR_TEXT,
  revertConfirmText,
  revertPlaceLocation,
  type PlaceLocationHistoryElements,
} from '../../../src/viewer/place-georef-history.ts'
import {
  NO_START_TEXT,
  NO_TURN_BEARING_DEG,
  PlaceGeorefEditor,
  scansOnDraft,
  startingDraft,
  turnRadiusM,
  UNSET_START_TEXT,
  type PlaceWorld,
} from '../../../src/viewer/place-georef-model.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const FRAME_ID = 'frame-1700000000000'
const NOW = new Date('2026-12-06T10:00:00.000Z')

/** A record at the placeholder location the repo's tests use (Westminster), made against the Place's frame. */
function record(over: Partial<ProjectGeoreference> = {}): ProjectGeoreference {
  return {
    origin: { lat: 51.5007, lng: -0.1246, altitudeM: null, accuracyM: 3.5 },
    heightDatum: 'unknown',
    bearingDeg: 30,
    bearingAccuracyDeg: 1,
    convention: 2,
    datum: 'WGS84',
    source: 'map-click',
    registeredAt: '2026-12-01T10:00:00.000Z',
    anchorRef: FRAME_ID,
    ...over,
  }
}

function place(over: Partial<Project> = {}): Project {
  return {
    projectId: 'proj-1',
    name: 'Kitchen',
    spatialFrame: { method: 'ground-tap-compass', frameId: FRAME_ID } as unknown as Project['spatialFrame'],
    createdAt: NOW.getTime() - 1000,
    updatedAt: NOW.getTime() - 1000,
    ...over,
  } as Project
}

const SCENE_AXES = { x: 'east', y: 'up', z: 'south' } as const

/** A world placed under `georef` (or a phone's fix at the same spot when it is null), holding `scans`. */
function worldOf(georef: ProjectGeoreference | null, scans: WorldProject['scans'], editPatches: EditPatch[] = []): WorldProject {
  const origin = georef ? georeferenceOriginAsGeoPose(georef) : { lat: 51.5007, lng: -0.1246, altitudeM: null, bearing: null, accuracyM: 12 }
  return {
    worldId: 'world-1', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1', originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: SCENE_AXES },
    ...(georef ? { georeference: georef, georefVersion: 1 } : {}),
    scans, things: [], thingObservations: [], members: [], jobs: [], editPatches, createdAt: '', updatedAt: '',
  } as unknown as WorldProject
}

const SHAPES: FootprintShape[] = [{ kind: 'ring', points: [{ x: -1, z: -2 }, { x: 4, z: -2 }, { x: 4, z: 3 }, { x: -1, z: 3 }] }]
const close = (a: number, b: number, tolerance = 1e-9) => Math.abs(a - b) <= tolerance

function samePoints(a: Array<{ lat: number; lng: number }>, b: Array<{ lat: number; lng: number }>, what: string): void {
  assert.equal(a.length, b.length, what)
  a.forEach((p, i) => assert.ok(groundDistanceM(p, b[i]!) < 1e-6, `${what}: point ${i} is ${groundDistanceM(p, b[i]!)} m off`))
}

// ─── Where the editor starts ─────────────────────────────────────────────────

test('the editor starts from the saved record, else the compass estimate with a location, else the world\'s origin unturned, else nowhere', () => {
  const saved = startingDraft({ place: place({ georeference: record() }), world: null, estimate: null })
  assert.ok(saved.ok)
  assert.equal(saved.start, 'saved')
  assert.deepEqual(saved.draft, { lat: 51.5007, lng: -0.1246, bearingDeg: 30, accuracyM: 3.5, bearingAccuracyDeg: 1, source: 'map-click' })

  const estimate: GeoreferenceSeedReply = {
    bearing: { deg: 77.4, spreadDeg: 6.2, sigmaDeg: 4, scans: 3, lowConfidence: false },
    origin: { lat: 51.5009, lng: -0.1243, accuracyM: 6 },
    declination: { deg: 1.2, model: 'WMM2025', year: 2026.9 },
    considered: 4,
    used: 3,
  }
  const fromEstimate = startingDraft({ place: place(), world: worldOf(null, []), estimate })
  assert.ok(fromEstimate.ok)
  assert.equal(fromEstimate.start, 'estimate')
  // A compass seed claims no better than its floors.
  assert.equal(fromEstimate.draft.source, 'gps-compass')
  assert.equal(fromEstimate.draft.accuracyM, Math.max(6, ACCURACY_FLOORS['gps-compass'].originM))
  assert.equal(fromEstimate.draft.bearingAccuracyDeg, Math.max(4, ACCURACY_FLOORS['gps-compass'].bearingDeg))

  const fromFix = startingDraft({ place: place(), world: worldOf(null, []), estimate: null })
  assert.ok(fromFix.ok)
  assert.equal(fromFix.start, 'fix')
  assert.equal(fromFix.draft.bearingDeg, NO_TURN_BEARING_DEG, 'no heading: the scans as the scene holds them')
  assert.equal(fromFix.draft.accuracyM, 12, 'the phone fix\'s own accuracy')

  const nowhere = startingDraft({ place: place(), world: null, estimate: null })
  assert.deepEqual(nowhere, { ok: false, message: NO_START_TEXT })
})

test('a start from a phone\'s fix is not a location anyone set: it cannot be saved until it is moved or turned', () => {
  const opened = PlaceGeorefEditor.open({ place: place(), world: worldOf(null, []), estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  assert.deepEqual(editor.problems(), [UNSET_START_TEXT])
  editor.turnBy(-90)
  assert.deepEqual(editor.problems(), [])
  const built = editor.buildRecord(false, NOW)
  assert.ok(built.ok)
  assert.equal(built.georeference.bearingDeg, 90)
  assert.equal(built.georeference.source, 'map-click')
  assert.equal(built.georeference.anchorRef, FRAME_ID, 'made against the Place frame it holds now')
  assert.equal(built.georeference.confirmedAt, undefined, 'approximate until confirmed')
  const confirmed = editor.buildRecord(true, NOW)
  assert.ok(confirmed.ok)
  assert.equal(confirmed.georeference.confirmedAt, NOW.toISOString())
})

// ─── The edits ───────────────────────────────────────────────────────────────

test('a drag moves the origin, a drag of the turn handle turns the Place about it, and each drag is one Undo', () => {
  const opened = PlaceGeorefEditor.open({ place: place({ georeference: record({ source: 'typed' }) }), world: null, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  const start = { ...editor.draft }

  editor.beginGesture()
  const to = offsetOnGround(start, 6, -2)
  editor.moveOriginTo({ lat: to.lat + 0.00001, lng: to.lng })
  editor.moveOriginTo(to)
  editor.endGesture()
  assert.equal(editor.draft.lat, to.lat)
  assert.equal(editor.draft.lng, to.lng)
  assert.equal(editor.draft.source, 'map-click', 'a position from the map')
  assert.equal(editor.draft.bearingDeg, 30, 'a move does not turn')

  // The turn handle stands along the Place's +Z; dragged due east of the origin, the Place faces east.
  const handle = editor.turnHandle(20)
  assert.ok(close(bearingBetweenDeg(editor.draft, handle)!, 30, 1e-6))
  editor.beginGesture()
  editor.turnHandleTo(offsetOnGround(editor.draft, 15, 0))
  editor.endGesture()
  assert.ok(close(editor.draft.bearingDeg, 90, 1e-6))
  assert.equal(editor.draft.lat, to.lat, 'a turn is about the origin: it does not move')

  editor.undo()
  assert.equal(editor.draft.bearingDeg, 30)
  editor.undo()
  assert.deepEqual(editor.draft, start)
  assert.equal(editor.canUndo(), false)
  editor.redo()
  assert.equal(editor.draft.lat, to.lat)

  editor.turnBy(-45)
  assert.ok(close(editor.draft.bearingDeg, 345))
  editor.moveBy(0, 1)
  assert.ok(close(groundDistanceM(to, editor.draft), 1, 1e-6))
})

test('typed fields: a pasted pair, a heading folded into [0, 360), and accuracies held to the floor of where the numbers came from', () => {
  const opened = PlaceGeorefEditor.open({ place: place({ georeference: record() }), world: null, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  assert.equal(editor.setField('lat', '51.50081, -0.12447'), null)
  assert.equal(editor.draft.lat, 51.50081)
  assert.equal(editor.draft.lng, -0.12447)
  assert.equal(editor.draft.source, 'typed')
  assert.equal(editor.setField('bearing', '-90'), null)
  assert.equal(editor.draft.bearingDeg, 270)
  assert.equal(editor.setField('bearing', 'north'), 'Type a number.')
  assert.match(editor.setField('accuracy', '0.5')!, /no better than 3\.5 m, so 3\.5 m is kept/)
  assert.equal(editor.draft.accuracyM, ACCURACY_FLOORS.typed.originM)
  assert.match(editor.setField('bearingAccuracy', '0.2')!, /no better than 1°/)
  assert.equal(editor.draft.bearingAccuracyDeg, ACCURACY_FLOORS.typed.bearingDeg)
  assert.match(editor.setField('lat', '91')!, /between/)
})

test('numbers still the saved record\'s keep what it was made from; a moved origin leaves the saved height behind and says so', () => {
  const seed = { scans: 3, spreadDeg: 6.2, lowConfidence: false, fromSeed: true }
  const declination = { deg: 1.2, model: 'WMM2025' as const, year: 2026.9 }
  const saved = record({
    source: 'gps-compass', origin: { lat: 51.5007, lng: -0.1246, altitudeM: 21.5, accuracyM: 12 }, heightDatum: 'ellipsoid',
    bearingAccuracyDeg: 18, declination, seed,
  })
  const opened = PlaceGeorefEditor.open({ place: place({ georeference: saved, georefVersion: 4 }), world: null, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor

  // Confirm on the unedited seed confirms a seed: the same source, declination, seed and height.
  const again = editor.buildRecord(true, NOW)
  assert.ok(again.ok)
  assert.equal(again.georeference.source, 'gps-compass')
  assert.deepEqual(again.georeference.declination, declination)
  assert.deepEqual(again.georeference.seed, seed)
  assert.equal(again.georeference.origin.altitudeM, 21.5)
  assert.equal(again.georeference.heightDatum, 'ellipsoid')
  assert.equal(editor.heightNote(), '')

  // Turned: the heading is the person's now, the height stays with the unmoved origin.
  editor.turnBy(2)
  const turned = editor.buildRecord(false, NOW)
  assert.ok(turned.ok)
  assert.equal(turned.georeference.source, 'map-click')
  assert.equal(turned.georeference.declination, undefined)
  assert.equal(turned.georeference.seed, undefined)
  assert.equal(turned.georeference.origin.altitudeM, 21.5)

  // Moved: the height belonged to the earlier spot.
  editor.moveBy(3, 0)
  assert.equal(editor.heightNote(), HEIGHT_LEFT_BEHIND_NOTE)
  const moved = editor.buildRecord(false, NOW)
  assert.ok(moved.ok)
  assert.equal(moved.georeference.origin.altitudeM, null)
  assert.equal(moved.georeference.heightDatum, 'unknown')

  // Typing the saved numbers back makes them the saved record's again: its floors, which a typed accuracy cannot slip under.
  editor.undo()
  editor.undo()
  editor.setField('lat', String(saved.origin.lat))
  editor.setField('accuracy', '4')
  const under = editor.buildRecord(false, NOW)
  assert.equal(under.ok, false)
  assert.match((under as { reasons: string[] }).reasons.join(' '), /Location accuracy cannot be better than 10 m for a location from a phone's GPS and compass/)
})

test('a start from the compass estimate saves a compass seed while untouched, and the person\'s numbers once moved', () => {
  const estimate: GeoreferenceSeedReply = {
    bearing: { deg: 77.4, spreadDeg: 6.234, sigmaDeg: 16, scans: 3, lowConfidence: false },
    origin: { lat: 51.5009, lng: -0.1243, accuracyM: 14 },
    declination: { deg: 1.2, model: 'WMM2025', year: 2026.9 },
    considered: 4,
    used: 3,
  }
  const opened = PlaceGeorefEditor.open({ place: place(), world: worldOf(null, []), estimate }, () => NOW)
  assert.ok(opened.ok)
  const seedRecord = opened.editor.buildRecord(false, NOW)
  assert.ok(seedRecord.ok)
  assert.equal(seedRecord.georeference.source, 'gps-compass')
  assert.deepEqual(seedRecord.georeference.declination, estimate.declination)
  assert.deepEqual(seedRecord.georeference.seed, { scans: 3, spreadDeg: 6.23, lowConfidence: false, fromSeed: true })
  opened.editor.moveBy(-4, 1)
  const mine = opened.editor.buildRecord(false, NOW)
  assert.ok(mine.ok)
  assert.equal(mine.georeference.source, 'map-click')
  assert.equal(mine.georeference.declination, undefined, 'no compass reading was turned into this heading')
  assert.equal((mine.georeference.seed as { fromSeed: boolean }).fromSeed, false)
})

// ─── The scans on the map ────────────────────────────────────────────────────

test('the map shows each scan where the server will put it under the draft: the same footprints as applyPlaceGeoreference gives', () => {
  const before = record({ bearingDeg: 30 })
  const origin = { lat: before.origin.lat, lng: before.origin.lng }
  // A: calibrated in the Place frame, nobody moved it. B: moved by hand. C: put on the map by a person (an Earth anchor).
  const pA = composeYUpTransform({ x: 2, y: 0, z: -5 }, 25, 1)
  const pB = composeYUpTransform({ x: -3, y: 0, z: 4 }, 140, 1)
  const pC = composeYUpTransform({ x: 6, y: 0, z: 1 }, 300, 1)
  const placed = (p: number[]) => placeCalibratedScan(before, origin, p)
  const hand = composeYUpTransform({ x: -8, y: 0, z: 2 }, 95, 1)
  const frame0 = sceneEarthFrame(worldOf(before, []))
  assert.ok(frame0.ok)
  const anchor: ScanEarthAnchor = { datum: 'WGS84', ...offsetOnGround(origin, 9, 7), height: null, headingDeg: 212, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' }
  const anchored = placementFromEarthAnchor(frame0.frame, placed(pC), anchor)!
  const patch = (scanId: string, matrix: number[], extra: Partial<EditPatch> = {}): EditPatch => ({
    patchId: `move-${scanId}`, worldId: 'world-1', scanId, targetId: `${scanId}.glb`, scope: 'scan', transform: placementTransform(matrix),
    actorId: 'person', createdAt: '2026-12-02T10:00:00.000Z', ...extra,
  } as EditPatch)
  const scan = (id: string, p: number[], at: number[]) => ({
    scanId: id, filename: `${id}.glb`, name: id, localToWorld: at, calibratedLocalToWorld: placed(p), placementSource: 'georeference', placementUncertaintyM: 3.6,
  })
  const world = worldOf(before, [scan('a', pA, placed(pA)), scan('b', pB, hand), scan('c', pC, anchored)] as WorldProject['scans'],
    [patch('b', hand), patch('c', anchored, { geoAnchor: anchor })])

  // The person drags the origin 14 m east and 5 m south and turns the Place to 101.5 degrees.
  const opened = PlaceGeorefEditor.open({ place: place({ georeference: before, georefVersion: 1 }), world, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  editor.moveOriginTo(offsetOnGround(origin, 14, -5))
  editor.setField('bearing', '101.5')
  const preview = scansOnDraft(world, editor.draft, () => SHAPES)
  assert.equal(preview.notDrawn, 0)
  assert.deepEqual(preview.scans.map((s) => [s.scanId, s.role]), [['a', 'follows'], ['b', 'by-hand'], ['c', 'stays']])

  // The server, given the record the editor saves, places the world again.
  const built = editor.buildRecord(false, NOW)
  assert.ok(built.ok)
  const after = structuredClone(world)
  const meta = (p: number[]) => ({ projectTransform: p, calibrationMethod: 'ground-tap-compass' })
  const metas: Record<string, Record<string, unknown>> = { 'a.glb': meta(pA), 'b.glb': meta(pB), 'c.glb': meta(pC) }
  const host: PlacementHost = {
    maxRadiusM: 250,
    metaFor: (filename) => metas[filename],
    geoPoseFor: () => ({ lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }),
    matrixFor: (value) => (Array.isArray(value) ? value as number[] : null),
    now: () => NOW.toISOString(),
  }
  assert.equal(applyPlaceGeoreference(after, placeFactsFor(place({ georeference: built.georeference, georefVersion: 2 })), host), true)
  const frame1 = sceneEarthFrame(after)
  assert.ok(frame1.ok)
  for (const shown of preview.scans) {
    const served = after.scans.find((s) => s.scanId === shown.scanId)!
    samePoints(shown.shapes[0]!.points, footprintOnEarth(frame1.frame, served.localToWorld, SHAPES)[0]!.points, `scan ${shown.scanId}`)
  }
  // The anchored scan is where the person put it on the map; the one moved by hand kept its matrix in the scene.
  const c = preview.scans.find((s) => s.scanId === 'c')!
  assert.ok(groundDistanceM(c.origin, anchor) < 1e-6)
  assert.deepEqual(after.scans.find((s) => s.scanId === 'b')!.localToWorld, hand)
  assert.ok(turnRadiusM(editor.draft, preview.scans) >= 8)
})

test('a Place with no location: its scans in the Place frame turn under the draft; a scan by its own GPS stays; the grid is not drawn', () => {
  const pA = composeYUpTransform({ x: 1, y: 0, z: -3 }, 10, 1)
  const gps = composeYUpTransform({ x: 30, y: 0, z: -12 }, 200, 1)
  const world = worldOf(null, [
    { scanId: 'a', filename: 'a.glb', name: 'a', localToWorld: pA, calibratedLocalToWorld: pA, placementSource: 'place-frame' },
    { scanId: 'g', filename: 'g.glb', name: 'g', localToWorld: gps, calibratedLocalToWorld: gps, placementSource: 'gps-compass' },
    { scanId: 'x', filename: 'x.glb', name: 'x', localToWorld: gps, calibratedLocalToWorld: gps, placementSource: 'grid' },
  ] as WorldProject['scans'])
  const unturned = scansOnDraft(world, { lat: 51.5007, lng: -0.1246, bearingDeg: NO_TURN_BEARING_DEG }, () => SHAPES)
  const turned = scansOnDraft(world, { lat: 51.5008, lng: -0.1245, bearingDeg: 75 }, () => SHAPES)
  assert.equal(unturned.notDrawn, 1, 'the grid scan')
  const frame = sceneEarthFrame(world)
  assert.ok(frame.ok)
  // Unturned at the world's origin, the Place-frame scan is where the scene has it.
  samePoints(unturned.scans[0]!.shapes[0]!.points, footprintOnEarth(frame.frame, pA, SHAPES)[0]!.points, 'unturned')
  assert.ok(groundDistanceM(turned.scans[0]!.origin, unturned.scans[0]!.origin) > 1, 'it moves with the draft')
  // The GPS scan is on Earth whatever the draft says.
  samePoints(turned.scans[1]!.shapes[0]!.points, unturned.scans[1]!.shapes[0]!.points, 'gps')
  assert.equal(turned.scans[1]!.role, 'stays')

  const legacy = { ...world, localFrame: { ...world.localFrame, axes: { x: 'east', y: 'up', z: 'north' } } } as unknown as PlaceWorld
  assert.deepEqual(scansOnDraft(legacy, { lat: 51.5, lng: -0.12, bearingDeg: 0 }, () => SHAPES), { scans: [], notDrawn: 3, legacy: true })
})

test('a save that lost to someone else\'s shows theirs and keeps the draft one Undo away; a save that went through starts from it', () => {
  const copy = place({ georeference: record(), georefVersion: 2 })
  const opened = PlaceGeorefEditor.open({ place: copy, world: null, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  editor.turnBy(10)
  const mine = { ...editor.draft }
  const theirs = record({ bearingDeg: 55, registeredAt: '2026-12-05T10:00:00.000Z' })
  const conflict = { status: 'conflict', current: { georeference: theirs, georefVersion: 3 } } as const
  adoptGeoreferenceOutcome(copy, conflict)
  const words = editor.afterSave(conflict, false, copy, null)
  assert.equal(words.tone, 'warn')
  assert.equal(editor.draft.bearingDeg, 55)
  editor.undo()
  assert.deepEqual(editor.draft, mine)

  const built = editor.buildRecord(false, NOW)
  assert.ok(built.ok)
  const saved = { status: 'saved', georefVersion: 4, georeference: built.georeference, unchanged: false } as const
  adoptGeoreferenceOutcome(copy, saved)
  assert.deepEqual(editor.afterSave(saved, false, copy, null), { tone: 'ok', text: SAVED_APPROXIMATE_MESSAGE })
  assert.equal(editor.start, 'saved')
  assert.equal(editor.changed(), false)
  assert.equal(editor.canUndo(), false)
})

// ─── Clear and History ───────────────────────────────────────────────────────

test('Clear location asks first: a "no" sends nothing, a "yes" clears the version the person was looking at', async () => {
  const copy = place({ georeference: record(), georefVersion: 3 })
  const asked: string[] = []
  const sent: Array<[string, number]> = []
  const clear = async (projectId: string, expectedVersion: number) => {
    sent.push([projectId, expectedVersion])
    return { status: 'cleared', georefVersion: expectedVersion + 1, unchanged: false } as const
  }
  const declined = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: (text) => { asked.push(text); return false }, clear })
  assert.deepEqual(declined, { status: 'declined' })
  assert.equal(asked.length, 1)
  assert.equal(asked[0], clearConfirmText(false))
  assert.equal(sent.length, 0, 'nothing is sent without a yes')

  const done = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: () => true, clear, draftDiscarded: true })
  assert.deepEqual(done, { status: 'done', georefVersion: 4, text: CLEARED_MESSAGE })
  assert.deepEqual(sent, [['proj-1', 3]])
  assert.match(clearConfirmText(true), /numbers you have not saved are put away/)

  // Nothing to clear: no question, no request.
  const none = await clearPlaceLocation({ projectId: 'proj-1', place: place(), confirm: () => assert.fail('not asked'), clear })
  assert.deepEqual(none, { status: 'refused', text: NOTHING_TO_CLEAR_TEXT })
  const conflict = await clearPlaceLocation({
    projectId: 'proj-1', place: copy, confirm: () => true,
    clear: async () => ({ status: 'conflict', current: { georeference: record({ bearingDeg: 50 }), georefVersion: 5 } }),
  })
  assert.equal(conflict.status, 'conflict')
  assert.equal((conflict as { text: string }).text, CLEAR_CONFLICT_TEXT)
  const failed = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: () => true, clear: async () => ({ status: 'failed', reason: 'Saving a location needs a connection', offline: true }) })
  assert.deepEqual(failed, { status: 'failed', text: 'Saving a location needs a connection' })
})

test('History lists the records newest first with their true heading, and marks the one the Place holds and one of an earlier alignment', () => {
  const v1 = record({ registeredAt: '2026-12-01T10:00:00.000Z' })
  const v2 = record({ bearingDeg: 44.25, confirmedAt: '2026-12-02T09:00:00.000Z', registeredAt: '2026-12-02T08:00:00.000Z' })
  const old = record({ anchorRef: 'frame-1600000000000', registeredAt: '2026-11-01T10:00:00.000Z' })
  const rows = historyRows({
    projectId: 'proj-1',
    georefVersion: 4,
    georeference: v1,
    history: [
      { georeference: old, georefVersion: 1, supersededAt: '2026-11-20T10:00:00.000Z', reason: 'replaced' },
      { georeference: v1, georefVersion: 2, supersededAt: '2026-12-02T08:00:00.000Z', reason: 'replaced' },
      { georeference: v2, georefVersion: 3, supersededAt: '2026-12-03T10:00:00.000Z', reason: 'cleared' },
    ],
  }, { frameId: FRAME_ID })
  assert.deepEqual(rows.map((row) => row.georefVersion), [3, 2, 1])
  assert.equal(rows[0]!.title, 'Confirmed location, saved 2026-12-02 08:00 UTC')
  assert.equal(rows[0]!.line, '51.500700, -0.124600 · heading 44.3° true · ±3.5 m, ±1°')
  assert.equal(rows[0]!.ended, 'Cleared 2026-12-03 10:00 UTC')
  assert.equal(rows[0]!.restorable, true)
  assert.deepEqual([rows[1]!.restorable, rows[1]!.note], [false, CURRENT_ROW_TEXT])
  assert.deepEqual([rows[2]!.restorable, rows[2]!.note], [false, EARLIER_ALIGNMENT_ROW_TEXT])
})

test('Go back asks first, and sends the record unchanged at the version the list was read at; a row that cannot be restored is not sent', async () => {
  const v2 = record({ bearingDeg: 44.25, confirmedAt: '2026-12-02T09:00:00.000Z', registeredAt: '2026-12-02T08:00:00.000Z' })
  const [row, other] = historyRows({
    projectId: 'proj-1', georefVersion: 4, georeference: null,
    history: [
      { georeference: record({ anchorRef: 'frame-old' }), georefVersion: 1, supersededAt: '2026-11-20T10:00:00.000Z', reason: 'replaced' },
      { georeference: v2, georefVersion: 3, supersededAt: '2026-12-03T10:00:00.000Z', reason: 'cleared' },
    ],
  }, { frameId: FRAME_ID })
  const sent: Array<[string, ProjectGeoreference, number]> = []
  const save = async (projectId: string, georeference: ProjectGeoreference, expectedVersion: number) => {
    sent.push([projectId, georeference, expectedVersion])
    return { status: 'saved', georefVersion: expectedVersion + 1, georeference, unchanged: false } as const
  }
  const declined = await revertPlaceLocation({ projectId: 'proj-1', row: row!, expectedVersion: 4, hasLocation: false, confirm: () => false, save })
  assert.deepEqual(declined, { status: 'declined' })
  assert.equal(sent.length, 0)
  assert.doesNotMatch(revertConfirmText(row!, false), /kept in History/)
  assert.match(revertConfirmText(row!, true), /heading 44\.3° true.*kept in History/)

  const done = await revertPlaceLocation({ projectId: 'proj-1', row: row!, expectedVersion: 4, hasLocation: false, confirm: () => true, save })
  assert.equal(done.status, 'done')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]![2], 4)
  assert.equal(sent[0]![1], v2, 'the record as it was: its times, its confirmation and its source')

  const refused = await revertPlaceLocation({ projectId: 'proj-1', row: other!, expectedVersion: 4, hasLocation: false, confirm: () => assert.fail('not asked'), save })
  assert.deepEqual(refused, { status: 'refused', text: EARLIER_ALIGNMENT_ROW_TEXT })
  assert.equal(sent.length, 1)

  // Going back reads the Place again, as a clear does, and that puts away numbers the panel or the dialog has not saved: the
  // question says so, as the one before a clear does.
  assert.doesNotMatch(revertConfirmText(row!, true), /not saved/)
  assert.ok(revertConfirmText(row!, true, true).endsWith(`kept in History. ${DRAFT_PUT_AWAY_TEXT}`))
  assert.ok(clearConfirmText(true).endsWith(` ${DRAFT_PUT_AWAY_TEXT}`), 'the same words as Clear')
  const asked: string[] = []
  await revertPlaceLocation({ projectId: 'proj-1', row: row!, expectedVersion: 4, hasLocation: true, confirm: (text) => { asked.push(text); return false }, save, draftDiscarded: true })
  await revertPlaceLocation({ projectId: 'proj-1', row: row!, expectedVersion: 4, hasLocation: true, confirm: (text) => { asked.push(text); return false }, save })
  assert.deepEqual(asked, [revertConfirmText(row!, true, true), revertConfirmText(row!, true)])
  assert.equal(sent.length, 1, 'a "no" sends nothing')
})

/** The few DOM nodes Clear location and History use, enough to click through them (no DOM library is installed). */
class FakeNode {
  textContent = ''
  className = ''
  type = ''
  hidden = false
  disabled = false
  open = false
  dataset: Record<string, string> = {}
  children: FakeNode[] = []
  private readonly listeners = new Map<string, Array<() => void>>()
  readonly ownerDocument: { createElement(tag: string): FakeNode }
  readonly tagName: string
  constructor(ownerDocument: { createElement(tag: string): FakeNode }, tagName: string) {
    this.ownerDocument = ownerDocument
    this.tagName = tagName
  }
  addEventListener(type: string, listener: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]) }
  dispatch(type: string): void { for (const listener of this.listeners.get(type) ?? []) listener() }
  append(...nodes: FakeNode[]): void { this.children.push(...nodes) }
  replaceChildren(...nodes: FakeNode[]): void { this.children = [...nodes] }
  querySelectorAll(selector: string): FakeNode[] {
    assert.equal(selector, 'button[data-version]', 'the one query the history makes')
    const found: FakeNode[] = []
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (child.tagName === 'button' && child.dataset['version'] !== undefined) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
}

/** Waits for the history's requests and handlers to settle, until `done` holds. */
async function settled(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(done(), 'it settled')
}

test('on the page, Go back is asked with the panel\'s or the dialog\'s draft flag, as Clear is: the question says the unsaved numbers are put away', async () => {
  const doc = { createElement: (tag: string): FakeNode => new FakeNode(doc, tag) }
  const [clear, history, list, note] = ['button', 'details', 'ul', 'p'].map((tag) => doc.createElement(tag)) as [FakeNode, FakeNode, FakeNode, FakeNode]
  const now = record()
  const earlier = record({ bearingDeg: 44.25, registeredAt: '2026-12-02T08:00:00.000Z' })
  const reply = {
    projectId: 'proj-1', georefVersion: 4, georeference: now,
    history: [{ georeference: earlier, georefVersion: 3, supersededAt: '2026-12-03T10:00:00.000Z', reason: 'replaced' }],
  }
  const requests: string[] = []
  const asked: string[] = []
  let draft = true
  mountPlaceLocationHistory({
    projectId: () => 'proj-1',
    place: () => place({ georeference: now, georefVersion: 4 }),
    busy: () => false,
    hasDraft: () => draft,
    changed: () => assert.fail('nothing reached the server'),
    say: () => {},
    // "No" each time: the question is what is looked at, and nothing is sent.
    confirm: (text) => { asked.push(text); return false },
    env: {
      fetchFn: async (url, init) => {
        requests.push(`${init?.method ?? 'GET'} ${String(url)}`)
        return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } })
      },
      url: (path) => path,
      noQueue: () => ({ [NO_QUEUE_HEADER]: '1' }),
    },
  }, { clear, history, list, note } as unknown as PlaceLocationHistoryElements)

  history.open = true
  history.dispatch('toggle')
  await settled(() => list.querySelectorAll('button[data-version]').length === 1)
  const [goBack] = list.querySelectorAll('button[data-version]')
  assert.equal(goBack!.disabled, false, 'the earlier record can be restored')
  assert.equal(goBack!.dataset['edit'], '', 'it saves, so the editor leaves it out for a link that can\'t change the Place')
  const [row] = historyRows(reply as Parameters<typeof historyRows>[0], { frameId: FRAME_ID })

  goBack!.dispatch('click')
  await settled(() => asked.length === 1 && !goBack!.disabled)
  assert.equal(asked[0], revertConfirmText(row!, true, true), 'a draft held: the question says it is put away')
  draft = false
  goBack!.dispatch('click')
  await settled(() => asked.length === 2 && !goBack!.disabled)
  assert.equal(asked[1], revertConfirmText(row!, true), 'no draft: nothing about one')
  // Clear, as before.
  draft = true
  clear.dispatch('click')
  await settled(() => asked.length === 3 && !clear.disabled)
  assert.equal(asked[2], clearConfirmText(true))
  assert.deepEqual(requests, ['GET /projects/proj-1/georeference/history'], 'the list was read, and nothing else was sent')
})

test('on the page, what a Go back did is said under History where it was pressed, not in the On the map section above', async () => {
  const doc = { createElement: (tag: string): FakeNode => new FakeNode(doc, tag) }
  const [clear, history, list, note, message] = ['button', 'details', 'ul', 'p', 'p'].map((tag) => doc.createElement(tag)) as [FakeNode, FakeNode, FakeNode, FakeNode, FakeNode]
  message.hidden = true
  const scrolled: unknown[] = []
  Object.assign(message, { scrollIntoView: (options: unknown) => scrolled.push(options) })
  const now = record()
  const earlier = record({ bearingDeg: 44.25, registeredAt: '2026-12-02T08:00:00.000Z' })
  let held = { georeference: now, georefVersion: 4 }
  const history_ = [{ georeference: earlier, georefVersion: 3, supersededAt: '2026-12-03T10:00:00.000Z', reason: 'replaced' }]
  const said: string[] = []
  let projectId = 'proj-1'
  mountPlaceLocationHistory({
    projectId: () => projectId,
    place: () => place({ ...held }),
    busy: () => false,
    changed: () => {},
    say: (text) => said.push(text),
    confirm: () => true,
    env: {
      fetchFn: async (url, init) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          const body = JSON.parse(String(init!.body)) as { georeference: ProjectGeoreference }
          // As the server does: the record it replaces goes into History.
          history_.push({ georeference: held.georeference, georefVersion: held.georefVersion, supersededAt: '2026-12-06T09:00:00.000Z', reason: 'replaced' })
          held = { georeference: body.georeference, georefVersion: held.georefVersion + 1 }
          return Response.json({ georefVersion: held.georefVersion, georeference: held.georeference })
        }
        return Response.json({ projectId: 'proj-1', ...held, history: history_ })
      },
      url: (path) => path,
      noQueue: () => ({ [NO_QUEUE_HEADER]: '1' }),
    },
  }, { clear, history, list, note, message } as unknown as PlaceLocationHistoryElements)

  history.open = true
  history.dispatch('toggle')
  await settled(() => list.querySelectorAll('button[data-version]').length === 1)
  list.querySelectorAll('button[data-version]')[0]!.dispatch('click')
  await settled(() => held.georefVersion === 5 && message.textContent !== '')
  assert.equal(message.textContent, 'Back to the location saved 2026-12-02 08:00 UTC. Scans you have not moved by hand follow it.')
  assert.equal(message.hidden, false, 'shown')
  assert.equal(message.dataset['tone'], 'plain')
  assert.deepEqual(scrolled, [{ block: 'nearest' }], 'brought into sight, as from a row far down the list it is not')
  // Its line spoke of the Place before the Go back (an earlier save, a "Location cleared"): it goes. Nothing is said there.
  assert.deepEqual(said, [''], 'the section above only lost its line')

  // Clear says what it did beside it, above. The line under History goes, as does a line about another Place.
  clear.dispatch('click')
  await settled(() => said.length === 2)
  assert.equal(message.textContent, '')
  assert.equal(message.hidden, true)
  await settled(() => list.querySelectorAll('button[data-version]').some((button) => !button.disabled))
  list.querySelectorAll('button[data-version]').find((button) => !button.disabled)!.dispatch('click')
  await settled(() => held.georefVersion === 6 && message.textContent !== '')
  projectId = 'proj-2'
  history.dispatch('toggle')
  await settled(() => message.hidden)
  assert.equal(message.textContent, '')
})

test('on the page, the line under History goes once the Place was saved since or another Place is read, even when the Go back was answered after it opened', async () => {
  const doc = { createElement: (tag: string): FakeNode => new FakeNode(doc, tag) }
  const [clear, history, list, note, message] = ['button', 'details', 'ul', 'p', 'p'].map((tag) => doc.createElement(tag)) as [FakeNode, FakeNode, FakeNode, FakeNode, FakeNode]
  const now = record()
  const earlier = record({ bearingDeg: 44.25, registeredAt: '2026-12-02T08:00:00.000Z' })
  let held = { georeference: now, georefVersion: 4 }
  const history_ = [{ georeference: earlier, georefVersion: 3, supersededAt: '2026-12-03T10:00:00.000Z', reason: 'replaced' }]
  let projectId = 'proj-1'
  /** Holds the next PUT's answer until `answer` is called. */
  const gate: { hold: boolean; answer?: () => void } = { hold: false }
  const ui = mountPlaceLocationHistory({
    projectId: () => projectId,
    place: () => place({ ...held }),
    busy: () => false,
    changed: () => {},
    say: () => {},
    confirm: () => true,
    env: {
      fetchFn: async (url, init) => {
        if ((init?.method ?? 'GET') === 'PUT') {
          const body = JSON.parse(String(init!.body)) as { georeference: ProjectGeoreference }
          if (gate.hold) await new Promise<void>((resolve) => { gate.answer = resolve })
          history_.push({ georeference: held.georeference, georefVersion: held.georefVersion, supersededAt: '2026-12-06T09:00:00.000Z', reason: 'replaced' })
          held = { georeference: body.georeference, georefVersion: held.georefVersion + 1 }
          return Response.json({ georefVersion: held.georefVersion, georeference: held.georeference })
        }
        return Response.json({ projectId, ...held, history: history_ })
      },
      url: (path) => path,
      noQueue: () => ({ [NO_QUEUE_HEADER]: '1' }),
    },
  }, { clear, history, list, note, message } as unknown as PlaceLocationHistoryElements)

  history.open = true
  history.dispatch('toggle')
  await settled(() => list.querySelectorAll('button[data-version]').length === 1)
  list.querySelectorAll('button[data-version]')[0]!.dispatch('click')
  await settled(() => held.georefVersion === 5 && message.textContent !== '')

  // Saved since (the panel's Save reads History again): the Place is not where the line says any more.
  held = { ...held, georefVersion: 6 }
  await ui.reload()
  assert.equal(message.textContent, '')

  // The answer to a Go back on proj-1 comes once proj-2 is open: its line is about proj-1, so reading proj-2 takes it away.
  await settled(() => list.querySelectorAll('button[data-version]').some((button) => !button.disabled))
  gate.hold = true
  list.querySelectorAll('button[data-version]').find((button) => !button.disabled)!.dispatch('click')
  await settled(() => gate.answer !== undefined)
  projectId = 'proj-2'
  gate.answer!()
  await settled(() => held.georefVersion === 7 && !ui.working())
  await ui.reload()
  assert.equal(message.textContent, '')
})

// ─── Who may ─────────────────────────────────────────────────────────────────

/** The paths server/main.ts puts its session guard on, read from its source: it cannot be imported by a test. */
function sessionGuardedPaths(): string[] {
  const main = read('server/main.ts')
  const start = main.indexOf('const SESSION_GUARDED_PATHS = [')
  assert.notEqual(start, -1)
  const list = main.slice(start, main.indexOf(']', start))
  assert.match(main, /for \(const path of SESSION_GUARDED_PATHS\) \{\s*app\.use\(path, sessionGuard\)\s*app\.use\(`\$\{path\}\/\*`, sessionGuard\)/)
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]!)
}

/** The georeference routes over a registry in memory, behind a session guard put on as server/main.ts puts its own. */
function guardedRoutes(projects: Project[]) {
  const app = new Hono()
  const guard: MiddlewareHandler = async (c, next) => (c.req.header('Authorization') === 'Bearer session-ok' ? next() : c.json({ error: 'Sign in to the Scan' }, 401))
  for (const path of sessionGuardedPaths()) {
    app.use(path, guard)
    app.use(`${path}/*`, guard)
  }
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
    seedHost: { geoPoseFor: () => ({ lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }), matrixFor: () => null },
  })
  const env = (signedIn: boolean): GeoreferenceClientEnv => ({
    fetchFn: async (url, init) => app.request(String(url), {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), ...(signedIn ? { Authorization: 'Bearer session-ok' } : {}) },
    }),
    url: (path) => path,
    noQueue: () => ({ [NO_QUEUE_HEADER]: '1' }),
  })
  return { env }
}

test('Place on map saved with nothing changed sends the record the Place holds: no new version, no row in History, "Already saved"', async () => {
  const v1 = record()
  const projects = [place({ georeference: v1, georefVersion: 1 })]
  const { env } = guardedRoutes(projects)
  const copy = structuredClone(projects[0]!)
  const opened = PlaceGeorefEditor.open({ place: copy, world: null, estimate: null }, () => NOW)
  assert.ok(opened.ok)
  const editor = opened.editor
  assert.equal(editor.changed(), false)
  const again = editor.buildRecord(false, NOW)
  assert.ok(again.ok)
  assert.ok(sameGeoreference(again.georeference, v1), 'the record the Place holds, its time included')
  for (const press of [1, 2]) {
    const outcome = await saveGeoreference('proj-1', again.georeference, 1, env(true))
    assert.equal(outcome.status, 'saved', `press ${press}`)
    assert.equal((outcome as { unchanged?: boolean }).unchanged, true, `press ${press}`)
    assert.equal(projects[0]!.georefVersion, 1, `press ${press}: no new version`)
    assert.equal(projects[0]!.georeferenceHistory, undefined, `press ${press}: and no row in History`)
    adoptGeoreferenceOutcome(copy, outcome)
    assert.deepEqual(editor.afterSave(outcome, false, copy, null), { tone: 'ok', text: 'Already saved: the Place is where this says.' })
  }

  // Confirm is a change. So is a turn: each is a record of now, stored as the next version.
  const confirmed = editor.buildRecord(true, NOW)
  assert.ok(confirmed.ok)
  assert.equal(confirmed.georeference.confirmedAt, NOW.toISOString())
  editor.turnBy(1)
  const turned = editor.buildRecord(false, NOW)
  assert.ok(turned.ok)
  assert.equal(turned.georeference.registeredAt, NOW.toISOString())
  const stored = await saveGeoreference('proj-1', turned.georeference, 1, env(true))
  assert.equal((stored as { unchanged?: boolean }).unchanged, false)
  assert.equal(projects[0]!.georefVersion, 2)
})

test('Place on map, Clear and Go back reach the Place only through the guarded /projects routes and their compare-and-swap', async () => {
  assert.ok(sessionGuardedPaths().includes('/projects'), 'every /projects route is behind the session guard')
  const v1 = record()
  const projects = [place({ georeference: v1, georefVersion: 1 })]
  const { env } = guardedRoutes(projects)
  const copy = structuredClone(projects[0]!)

  // Signed out: each of the three is refused, and the Place is as it was.
  const editor = PlaceGeorefEditor.open({ place: copy, world: null, estimate: null }, () => NOW)
  assert.ok(editor.ok)
  editor.editor.turnBy(10)
  const built = editor.editor.buildRecord(true, NOW)
  assert.ok(built.ok)
  const outSave = await saveGeoreference('proj-1', built.georeference, 1, env(false))
  assert.deepEqual(outSave, { status: 'failed', reason: 'Sign in to the Scan', offline: false })
  const outClear = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: () => true, clear: (id, v) => clearGeoreference(id, v, env(false)) })
  assert.deepEqual(outClear, { status: 'failed', text: 'Sign in to the Scan' })
  assert.equal(await fetchGeoreferenceHistory('proj-1', env(false)), null)
  assert.equal(projects[0]!.georefVersion, 1)
  assert.ok(sameGeoreference(projects[0]!.georeference, v1))

  // Signed in: the map's save goes through and names the version it read.
  const saved = await saveGeoreference('proj-1', built.georeference, 1, env(true))
  assert.equal(saved.status, 'saved')
  assert.equal(projects[0]!.georefVersion, 2)
  assert.equal(projects[0]!.georeference!.bearingDeg, 40)

  // A clear from the copy read before that save loses, and clears nothing.
  const stale = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: () => true, clear: (id, v) => clearGeoreference(id, v, env(true)) })
  assert.equal(stale.status, 'conflict')
  assert.ok(projects[0]!.georeference)
  adoptGeoreferenceOutcome(copy, saved)
  const cleared = await clearPlaceLocation({ projectId: 'proj-1', place: copy, confirm: () => true, clear: (id, v) => clearGeoreference(id, v, env(true)) })
  assert.deepEqual(cleared, { status: 'done', georefVersion: 3, text: CLEARED_MESSAGE })
  assert.equal(projects[0]!.georeference, undefined)

  // Going back to the first record: the list read signed in, the record sent as it was.
  const reply = await fetchGeoreferenceHistory('proj-1', env(true))
  assert.ok(reply)
  const rows = historyRows(reply, projects[0]!.spatialFrame as { frameId?: unknown })
  assert.deepEqual(rows.map((row) => row.georefVersion), [2, 1])
  const signedOut = await revertPlaceLocation({ projectId: 'proj-1', row: rows[1]!, expectedVersion: reply.georefVersion, hasLocation: false, confirm: () => true, save: (id, g, v) => saveGeoreference(id, g, v, env(false)) })
  assert.equal(signedOut.status, 'failed')
  assert.equal(projects[0]!.georeference, undefined)
  const back = await revertPlaceLocation({ projectId: 'proj-1', row: rows[1]!, expectedVersion: reply.georefVersion, hasLocation: false, confirm: () => true, save: (id, g, v) => saveGeoreference(id, g, v, env(true)) })
  assert.equal(back.status, 'done')
  assert.equal(projects[0]!.georefVersion, 4)
  assert.ok(sameGeoreference(projects[0]!.georeference, v1), 'the first record, exactly')
})

/** A module's code without its comments, which name the routes they explain. */
const codeOf = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

test('the new modules send nothing of their own: every request is the georeference client\'s', () => {
  for (const path of ['src/viewer/place-georef-model.ts', 'src/viewer/place-georef-history.ts', 'src/viewer/place-georef-map.ts']) {
    const code = codeOf(read(path))
    assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon/.test(code), `${path} makes no request itself`)
    assert.ok(!/['`]\/projects/.test(code), `${path} names no route`)
  }
  const history = read('src/viewer/place-georef-history.ts')
  assert.match(history, /clear: \(projectId, expectedVersion\) => clearGeoreference\(projectId, expectedVersion, host\.env\)/)
  assert.match(history, /save: \(projectId, georeference, expectedVersion\) => saveGeoreference\(projectId, georeference, expectedVersion, host\.env\)/)
  const dialog = read('src/viewer/place-georef-map.ts')
  assert.match(dialog, /saveGeoreference\(projectId, built\.georeference, savedVersionOf\(copy\), host\.env\)/)
})

// ─── The hooks ───────────────────────────────────────────────────────────────

/** One function declared inside a factory, from its declaration to its closing brace at two spaces. */
function inner(source: string, name: string): string {
  const start = source.search(new RegExp('\\n  (?:async )?function ' + name + '\\('))
  assert.notEqual(start, -1, name + ' is declared')
  const end = source.indexOf('\n  }\n', start + 1)
  assert.notEqual(end, -1, name + ' closes at two spaces')
  return source.slice(start, end)
}

test('the dialog: a save reaches the 3D view even after Close, and a Close asks before it drops a draft', () => {
  const dialog = read('src/viewer/place-georef-map.ts')
  const save = inner(dialog, 'save')
  const told = save.indexOf("if (outcome.status === 'saved' || outcome.status === 'conflict') host.changed()")
  assert.notEqual(told, -1)
  assert.ok(told < save.indexOf('if (mine !== generation || editor !== sent) return'), 'before the dialog checks it is still open')
  assert.match(save, /const built = editor\.buildRecord\(confirmed\)\s*if \(!built\.ok\)/)
  assert.match(inner(dialog, 'close'), /editor\?\.canUndo\(\) && editor\.changed\(\) && !globalThis\.confirm\?\.\(/)
  // Names and messages are text.
  assert.match(dialog, /titleEl!\.textContent = `\$\{PLACE_ON_MAP_LABEL\}: \$\{record\.name\}`/)
  assert.doesNotMatch(inner(dialog, 'render'), /innerHTML = (?!compassRoseSvg)/)
})

test('the panel and the editor: Place on map, Clear location and History are on the page and wired to the Place the panel holds', () => {
  const panel = read('src/viewer/georeference-panel.ts')
  assert.match(panel, /mountPlaceLocationHistory\(\{\s*projectId: host\.projectId,\s*place: \(\) => place,\s*busy: \(\) => busy,\s*hasDraft: \(\) => dirty,/)
  assert.match(panel, /changed: \(\) => \{\s*void reload\(true, true\)\s*host\.worldChanged\(\)/)
  assert.match(panel, /placeOnMapButton\.addEventListener\('click', \(\) => host\.placeOnMap\?\.\(\)\)/)

  const viewer = read('src/viewer/viewer.ts')
  assert.match(viewer, /const placeGeorefMap = createPlaceGeorefMap\(\{\s*projectId: \(\) => activeProjectId,\s*world: \(\) => world,\s*footprintOf: scanFootprint,\s*changed: \(\) => void loadWorldProject\(\),\s*env: placeLocationEnv\(\),\s*\}\)/)
  const flag = viewer.slice(viewer.indexOf('function renderPlacementFlag('), viewer.indexOf('\n}\n', viewer.indexOf('function renderPlacementFlag(')))
  assert.match(flag, /placeOnMap: \(\) => void placeGeorefMap\.open\(\),/)
  // A save, a clear and a revert ask for an editor of the Place's world, so they carry the page's access token (server/main.ts worldEditorDenial).
  assert.match(flag, /env: placeLocationEnv\(\),/)
  assert.match(viewer, /function placeLocationEnv\(\): GeoreferenceClientEnv \{\s*return \{ \.\.\.browserGeoreferenceEnv\(\), url: withAccessToken \}/)
  assert.match(panel, /saveGeoreference\(projectId, built\.georeference, savedVersionOf\(place\), host\.env\)/)
  // A save of the location the Place holds says so in the panel too, as Place on map does.
  assert.match(panel, /say\(outcome\.unchanged \? ALREADY_SAVED_MESSAGE : confirmed \? CONFIRMED_MESSAGE : SAVED_APPROXIMATE_MESSAGE\)/)
  assert.match(panel, /say,\s*env: host\.env,\s*\}, \{ clear: clearButton/)
  // History says what a Go back did on its own line: the panel's is in On the map, which may be closed.
  assert.match(panel, /const historyMessage = byId\('georef-history-message'\)/)
  assert.match(panel, /note: historyNote, \.\.\.\(historyMessage \? \{ message: historyMessage \} : \{\}\) \}\)/)

  const page = read('viewer.html')
  const section = page.slice(page.indexOf('id="picked-place"'), page.indexOf('id="picked-foot"'))
  for (const id of ['georef-place-on-map', 'georef-clear', 'georef-history', 'georef-history-list', 'georef-history-note', 'georef-history-message']) {
    assert.match(section, new RegExp(`id="${id}"`), `${id} is in Place settings`)
  }
  const fold = page.slice(page.indexOf('id="georef-history"'), page.indexOf('</details>', page.indexOf('id="georef-history"')))
  assert.match(fold, /id="georef-history-message" class="ed-say" aria-live="polite" hidden/, 'the line is inside the History section')
})

test('the headset map panel has no text under 12px', () => {
  const styles = read('public/styles/app.css')
  const at = styles.indexOf('COMPONENT: xr-map')
  assert.ok(at >= 0, 'app.css has the xr-map rules')
  const sizes = [...styles.slice(at, styles.indexOf('\n/*', at)).matchAll(/font(?:-size)?:\s*(\d+)px/g)].map((m) => Number(m[1]))
  assert.ok(sizes.length > 0, 'sizes read')
  assert.deepEqual(sizes.filter((size) => size < 12), [])
})
