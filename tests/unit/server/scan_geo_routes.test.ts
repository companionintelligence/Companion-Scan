/**
 * A scan's pose on Earth through its routes (server/world/scan_geo_routes.ts), and what a later georeference does to a scan a
 * person put on the map (`applyPlaceGeoreference`, server/world/world_origin.ts).
 *
 * The routes run in process on a Hono app of the test's own, with a world held in memory and a lock that is a plain queue, the way
 * server/main.ts hands them its world store (no server is started). The re-solve runs `applyPlaceGeoreference` itself, with a
 * placement host that answers from canned sidecars.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { Hono, type Context } from 'hono'
import { registerScanGeoRoutes, type ScanGeoPoseReply, type ScanGeoRouteDeps } from '../../../server/world/scan_geo_routes.ts'
import { newerConflicts } from '../../../src/world/patch-revision.ts'
import { applyPlaceGeoreference, GEOREFERENCE_ACTOR, type PlaceFacts, type PlacementHost } from '../../../server/world/world_origin.ts'
import { enuToGeodetic } from '../../../src/world/enu.ts'
import {
  groundDistanceM,
  headingDifferenceDeg,
  placementFromEarthAnchor,
  placementHeadingDeg,
  sceneEarthFrame,
  sceneToEarth,
  scanEarthPose,
} from '../../../src/world/scan-geo.ts'
import { replayedScanPlacement } from '../../../src/world/scan-hand-placement.ts'
import type { EditPatch, GeoPose, ProjectGeoreference, ScanManifest, Thing, WorldProject } from '../../../src/world/types.ts'

const LONDON = { lat: 51.5007, lng: -0.1246 }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function pose(lat: number | null, lng: number | null): GeoPose {
  return { lat, lng, altitudeM: null, bearing: null, accuracyM: null }
}

function georef(over: Partial<ProjectGeoreference> = {}): ProjectGeoreference {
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
    ...over,
  } as ProjectGeoreference
}

function row(name: string, matrix: number[], extra: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId: `scan-${name}`,
    projectId: 'proj-1',
    sessionId: null,
    filename: `${name}.glb`,
    name,
    glbUrl: `/scans/${name}.glb`,
    geoPose: pose(null, null),
    localToWorld: matrix,
    calibratedLocalToWorld: matrix,
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: null,
    pointCount: null,
    detectionCount: null,
    layerIndex: [],
    status: 'ready',
    ...extra,
  }
}

/** A world of the right-handed scene, placed under `record` at version 1 when one is given. */
function world(record: ProjectGeoreference | null): WorldProject {
  const origin = record ? { lat: record.origin.lat, lng: record.origin.lng, altitudeM: 11, bearing: null, accuracyM: 3.5 } : pose(LONDON.lat, LONDON.lng)
  return {
    worldId: 'world-1',
    name: 'Kitchen',
    shareSlug: 'kitchen',
    projectId: 'proj-1',
    originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    ...(record ? { georeference: record, georefVersion: 1 } : {}),
    scans: [row('a', IDENTITY, { placementSource: record ? 'georeference' : 'place-frame', placementUncertaintyM: record ? 3.5 : null })],
    things: [],
    thingObservations: [],
    members: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

/** The routes on an app of their own, over one world in memory. `role` is what the caller may do; `extra` adds or swaps deps. */
function routes(held: { world: WorldProject | null }, role: 'viewer' | 'editor' = 'editor', extra: Partial<ScanGeoRouteDeps> = {}) {
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  let ids = 0
  registerScanGeoRoutes(app, {
    findWorld: async () => (held.world ? structuredClone(held.world) : null),
    access: async (c: Context, _world, wanted) => ({
      denied: wanted === 'editor' && role !== 'editor' ? c.json({ error: 'Editor access required' }, 403) : null,
      actorId: 'member-1',
    }),
    updateWorld: (_slug, mutate) => {
      const run = queue.then(() => {
        const copy = structuredClone(held.world!)
        const value = mutate(copy)
        held.world = copy
        return { world: copy, value }
      })
      queue = run.catch(() => undefined)
      return run
    },
    readTextCapped: async (request, maxBytes) => {
      const text = await request.text()
      return text.length > maxBytes ? null : text
    },
    maxBodyBytes: 64 * 1024,
    maxRadiusM: 250,
    now: () => '2026-12-05T12:00:00.000Z',
    newPatchId: () => `patch-${++ids}`,
    ...extra,
  })
  return app
}

const URL = '/worlds/kitchen/scans/scan-a/geo-pose'

function put(app: Hono, body: unknown): Promise<Response> {
  return Promise.resolve(app.request(URL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
}

/** A position `east` and `north` metres from London, on the ground. */
function offset(east: number, north: number) {
  const g = enuToGeodetic({ ...LONDON, altitudeM: 11 }, { east, north, up: 0 })
  return { lat: g.lat, lng: g.lng }
}

test('GET answers where the scan is on Earth, what that is read from, and the revision a save names', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const response = await routes(held).request(URL)
  assertEquals(response.status, 200)
  const reply = await response.json() as ScanGeoPoseReply
  assertEquals(reply.revision, 0)
  assertEquals(reply.frame?.registered, true)
  assertEquals(reply.frame?.georefVersion, 1)
  assertEquals(reply.pose?.source, 'georeference')
  assertAlmostEquals(reply.pose!.lat, LONDON.lat, 1e-12)
  assertEquals(reply.anchor, null)
  assertEquals(reply.placement, IDENTITY)

  const missing = await routes(held).request('/worlds/kitchen/scans/scan-nope/geo-pose')
  assertEquals(missing.status, 404)
  // A scan with no position on Earth still answers, with the reason, so the editor can offer the map.
  held.world!.scans[0]!.placementSource = 'grid'
  const grid = await (await routes(held).request(URL)).json() as ScanGeoPoseReply
  assertEquals(grid.pose, null)
  assertEquals(grid.poseProblem?.reason, 'on-grid')
})

test('PUT solves the placement from the anchor, records it as a scan patch carrying the anchor, and reads back as the anchor', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const app = routes(held)
  const target = offset(12, 30)
  const anchor = { ...target, height: null, headingDeg: 75, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' }
  const response = await put(app, { expectedRevision: 0, anchor })
  assertEquals(response.status, 200)
  const reply = await response.json() as ScanGeoPoseReply & { patch: EditPatch }
  assertEquals(reply.revision, 1)
  assertEquals(reply.pose?.source, 'earth-anchor')
  assertEquals(reply.anchorHeld, true)
  assert(groundDistanceM(reply.pose!, target) < 1e-6, 'the scan is where the anchor says')
  assertAlmostEquals(headingDifferenceDeg(reply.pose!.headingDeg!, 75), 0, 1e-9)

  // The log is the record: the patch is an ordinary scan placement patch, so a replay of the log lands the scan there.
  const stored = held.world!
  assertEquals(stored.editPatches.length, 1)
  const patch = stored.editPatches[0]!
  assertEquals(patch.scope, 'scan')
  assertEquals(patch.actorId, 'member-1')
  assertEquals(patch.geoAnchor?.headingDeg, 75)
  assertEquals(replayedScanPlacement(stored.editPatches, stored.scans[0]!), stored.scans[0]!.localToWorld)
  // About 32 m from the origin, at the scene's height: a level scan stays level.
  assertAlmostEquals(Math.hypot(stored.scans[0]!.localToWorld[12]!, stored.scans[0]!.localToWorld[14]!), Math.hypot(12, 30), 1e-3)
  assertEquals(stored.scans[0]!.localToWorld[13], 0)
})

test('PUT names the revision it read: a stale one is 409 with where the scan is now, and the same save again is not a conflict', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const app = routes(held)
  const anchor = { ...offset(5, 5), height: null, headingDeg: 10, accuracyM: 4, headingAccuracyDeg: 2, source: 'map-click' }
  assertEquals((await put(app, { expectedRevision: 0, anchor })).status, 200)
  // A replay of the same save (a reply that never arrived) names the old revision, and is answered as done.
  const again = await put(app, { expectedRevision: 0, anchor })
  assertEquals(again.status, 200)
  assertEquals((await again.json() as { unchanged?: boolean }).unchanged, true)
  assertEquals(held.world!.editPatches.length, 1)

  // Someone else's save, read at revision 0, after the first: refused, and nothing changes.
  const other = { ...anchor, headingDeg: 200 }
  const conflict = await put(app, { expectedRevision: 0, anchor: other })
  assertEquals(conflict.status, 409)
  const body = await conflict.json() as { current: ScanGeoPoseReply }
  assertEquals(body.current.revision, 1)
  assertEquals(body.current.anchor?.headingDeg, 10)
  assertEquals(held.world!.editPatches.length, 1)
  // Read again and saved at the revision it now has: taken.
  assertEquals((await put(app, { expectedRevision: 1, anchor: other })).status, 200)
  assertEquals(held.world!.editPatches.length, 2)
})

test('PUT refuses what it cannot place: a bad anchor, a viewer, a scan too far, a world with no origin, a mirrored world', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const anchor = { ...offset(5, 5), height: null, headingDeg: 10, accuracyM: 4, headingAccuracyDeg: 2, source: 'map-click' }

  const bad = await put(routes(held), { expectedRevision: 0, anchor: { ...anchor, lat: 'north' } })
  assertEquals(bad.status, 400)
  assert(((await bad.json()) as { errors: string[] }).errors.some((e) => e.includes('lat')))
  assertEquals((await put(routes(held), { anchor })).status, 400, 'no revision named')
  assertEquals((await put(routes(held, 'viewer'), { expectedRevision: 0, anchor })).status, 403)

  const far = await put(routes(held), { expectedRevision: 0, anchor: { ...anchor, ...offset(300, 0) } })
  assertEquals(far.status, 422)
  assertEquals(((await far.json()) as { reason: string }).reason, 'too-far')

  const unplaced = { world: { ...world(null), originGeoPose: pose(null, null) } as WorldProject | null }
  const noOrigin = await put(routes(unplaced), { expectedRevision: 0, anchor })
  assertEquals(noOrigin.status, 422)
  assertEquals(((await noOrigin.json()) as { reason: string }).reason, 'no-origin')

  const mirrored = world(null)
  mirrored.localFrame = { ...mirrored.localFrame, axes: { x: 'east', y: 'up', z: 'north' } }
  const legacy = await put(routes({ world: mirrored }), { expectedRevision: 0, anchor })
  assertEquals(legacy.status, 422)
  assertEquals(((await legacy.json()) as { reason: string }).reason, 'legacy-world')
  // Nothing was written by any of them.
  assertEquals(held.world!.editPatches.length, 0)
})

test('a stored save is announced once, with the world as written and the patch it holds; nothing else is announced', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const announced: Array<{ world: WorldProject; patch: EditPatch }> = []
  const app = routes(held, 'editor', { announcePatch: (written, patch) => announced.push({ world: written, patch }) })
  const anchor = { ...offset(5, 5), height: null, headingDeg: 10, accuracyM: 4, headingAccuracyDeg: 2, source: 'map-click' }
  const saved = await put(app, { expectedRevision: 0, anchor })
  assertEquals(saved.status, 200)
  assertEquals(announced.length, 1)
  // The very patch stored in the world handed over: what tag-crud's stampPatchRevision puts on it before the push is announced.
  assert(announced[0]!.world.editPatches.includes(announced[0]!.patch), 'the announced patch is the one stored in the world')
  assertEquals(announced[0]!.patch.patchId, ((await saved.json()) as { patch: EditPatch }).patch.patchId)
  assertEquals(announced[0]!.world.editPatches.length, 1)

  // The same save again changed nothing, a stale one lost, and one too far was refused: no editor needs to read the world again.
  assertEquals((await put(app, { expectedRevision: 0, anchor })).status, 200)
  assertEquals((await put(app, { expectedRevision: 0, anchor: { ...anchor, headingDeg: 200 } })).status, 409)
  assertEquals((await put(app, { expectedRevision: 1, anchor: { ...anchor, ...offset(300, 0) } })).status, 422)
  assertEquals(announced.length, 1)
})

test('a scan whose deletion has been asked for is not found: GET and PUT are 404 and nothing is written (C-01)', async () => {
  const held = { world: world(georef()) as WorldProject | null }
  const deleting = new Set<string>()
  const announced: EditPatch[] = []
  const app = routes(held, 'editor', { scanIsBeingDeleted: (filename) => deleting.has(filename), announcePatch: (_w, patch) => announced.push(patch) })
  const anchor = { ...offset(5, 5), height: null, headingDeg: 10, accuracyM: 4, headingAccuracyDeg: 2, source: 'map-click' }
  assertEquals((await app.request(URL)).status, 200)

  deleting.add('a.glb')
  assertEquals((await app.request(URL)).status, 404)
  // By file name too, the other name a route takes a scan by.
  assertEquals((await app.request('/worlds/kitchen/scans/a.glb/geo-pose')).status, 404)
  const refused = await put(app, { expectedRevision: 0, anchor })
  assertEquals(refused.status, 404)
  assertEquals(((await refused.json()) as { error: string }).error, 'Scan not found in this Place.')
  assertEquals(held.world!.editPatches.length, 0)
  assertEquals(held.world!.scans[0]!.localToWorld, IDENTITY)
  assertEquals(announced.length, 0)

  // The deletion ended without removing the scan (it failed): the scan is there again.
  deleting.clear()
  assertEquals((await put(app, { expectedRevision: 0, anchor })).status, 200)
})

test('server/main.ts hands both scan routes the deletion check (C-01) and the announcer of saved patches (TAM-7)', async () => {
  const { readFile } = await import('node:fs/promises')
  const main = await readFile(new globalThis.URL('../../../server/main.ts', import.meta.url), 'utf8')
  for (const register of ['registerScanGeoRoutes(app, {', 'registerScanDetailsRoutes(app, {']) {
    const at = main.indexOf(register)
    assert(at >= 0, `${register} is in server/main.ts`)
    const deps = main.slice(at, main.indexOf('\n})', at))
    assert(/\n  scanIsBeingDeleted,/.test(deps), `${register} is handed scanIsBeingDeleted`)
    assert(/\n  announcePatch,/.test(deps), `${register} is handed announcePatch`)
  }
})

// ─── A later georeference (G5) ───────────────────────────────────────────────

function host(): PlacementHost {
  const metas: Record<string, Record<string, unknown>> = {
    'a.glb': { projectTransform: IDENTITY, calibrationMethod: 'two-point-ground' },
    'b.glb': { projectTransform: IDENTITY, calibrationMethod: 'two-point-ground' },
  }
  return {
    maxRadiusM: 250,
    metaFor: (filename) => metas[filename],
    geoPoseFor: () => pose(null, null),
    matrixFor: (value) => (Array.isArray(value) && value.length === 16 ? [...value] as number[] : null),
    now: () => '2026-12-05T13:00:00.000Z',
  }
}

const facts = (record: ProjectGeoreference, version: number): PlaceFacts => ({ georeference: record, georefVersion: version, frameMethod: 'two-point-ground' })

test('a scan put on the map stays where it is on Earth when the Place\'s location moves, and one moved by hand is flagged', async () => {
  const first = georef()
  const w = world(first)
  // Scan b was moved by hand (no anchor): 2 m east of its calibrated placement.
  const moved = [...IDENTITY]
  moved[12] = 2
  w.scans.push(row('b', moved, { calibratedLocalToWorld: IDENTITY, placementSource: 'georeference', placementUncertaintyM: 3.5 }))
  w.editPatches.push({ patchId: 'p-b', worldId: 'world-1', scanId: 'scan-b', targetId: 'b.glb', scope: 'scan', transform: { matrix: moved }, createdAt: '2026-12-02T00:00:00.000Z' })
  // Scan a was put on the map, through the route.
  const held = { world: w as WorldProject | null }
  const target = offset(20, -15)
  const anchor = { ...target, height: null, headingDeg: 300, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' }
  assertEquals((await put(routes(held), { expectedRevision: 0, anchor })).status, 200)
  const placed = held.world!
  // A Thing the anchored scan saw first moves with it.
  const thing = { thingId: 'thing-1', canonicalLabel: 'chair', position: { x: 21, y: 0.4, z: 15 }, firstSeenScanId: 'scan-a' } as unknown as Thing
  placed.things.push(thing)
  const framedBefore = sceneEarthFrame(placed)
  assert(framedBefore.ok)
  const thingBefore = sceneToEarth(framedBefore.frame, thing.position)

  // The Place's location is saved again 10 m further east (a corrected origin), as version 2.
  const second = georef({ origin: { ...offset(10, 0), altitudeM: 11, accuracyM: 3.5 }, registeredAt: '2026-12-05T12:30:00.000Z' })
  assertEquals(applyPlaceGeoreference(placed, facts(second, 2), host()), true)

  const a = placed.scans.find((scan) => scan.scanId === 'scan-a')!
  const framed = sceneEarthFrame(placed)
  assert(framed.ok)
  // Same place on Earth, so 10 m further west in the scene, and the same heading.
  const at = sceneToEarth(framed.frame, { x: a.localToWorld[12]!, y: a.localToWorld[13]!, z: a.localToWorld[14]! })
  assert(groundDistanceM(at, target) < 1e-6, `${groundDistanceM(at, target)} m from where it was put`)
  assertAlmostEquals(headingDifferenceDeg(placementHeadingDeg(framed.frame, a.localToWorld)!, 300), 0, 1e-9)
  assertEquals(a.placementStale, undefined)
  // Recorded in the log as the server's, carrying the same anchor, so the log replayed lands it there and it is still anchored.
  const last = placed.editPatches.at(-1)!
  assertEquals(last.actorId, GEOREFERENCE_ACTOR)
  assertEquals(last.patchId, 'patch-1-earth-v2')
  assertEquals(last.geoAnchor, held.world!.editPatches[1]!.geoAnchor)
  assertEquals(replayedScanPlacement(placed.editPatches, a), a.localToWorld)
  const read = scanEarthPose(placed, a)
  assert(read.ok)
  assertEquals(read.pose.source, 'earth-anchor')
  assertEquals(read.anchorHeld, true)
  // The Thing moved with its scan: it is where it was on Earth.
  const thingAfter = sceneToEarth(framed.frame, placed.things[0]!.position)
  assert(groundDistanceM(thingAfter, thingBefore) < 1e-6, 'the Thing kept its place on Earth')

  // The scan moved by hand keeps its matrix and is flagged, as before.
  const b = placed.scans.find((scan) => scan.scanId === 'scan-b')!
  assertEquals(b.localToWorld, moved)
  assertEquals(b.placementStale, true)

  // The same version again changes nothing.
  const patches = placed.editPatches.length
  assertEquals(applyPlaceGeoreference(placed, facts(second, 2), host()), false)
  assertEquals(placed.editPatches.length, patches)
})

test('the map\'s saves take the world\'s next patch revision, so a drag made on a view from before them is refused (TAM-7)', async () => {
  const w = world(georef())
  w.patchRevision = 4
  const held = { world: w as WorldProject | null }
  const anchor = { ...offset(5, 5), height: null, headingDeg: 90, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' }
  assertEquals((await put(routes(held), { expectedRevision: 0, anchor })).status, 200)
  const saved = held.world!.editPatches.at(-1)!
  assertEquals([saved.revision, held.world!.patchRevision], [5, 5])
  /** The patches the editor's drag of the scan, made on revision `base`, would write over (the patches route's check). */
  const missed = (base: number) => newerConflicts(held.world!.editPatches, { scope: 'scan', targetId: 'a.glb', transform: { matrix: IDENTITY } }, base).map((patch) => patch.patchId)
  assertEquals(missed(4), [saved.patchId])
  assertEquals(missed(5), [], 'a drag made after the save is not refused')

  // The Place's location is saved again: the anchored scan is solved anew, and that move counts too.
  const second = georef({ origin: { ...offset(10, 0), altitudeM: 11, accuracyM: 3.5 }, registeredAt: '2026-12-05T12:30:00.000Z' })
  assertEquals(applyPlaceGeoreference(held.world!, facts(second, 2), host()), true)
  const resolved = held.world!.editPatches.at(-1)!
  assertEquals([resolved.actorId, resolved.revision, held.world!.patchRevision], [GEOREFERENCE_ACTOR, 6, 6])
  assertEquals(missed(5), [resolved.patchId])
})

test('an anchor solved under an earlier origin, read after an undo past the re-solve, is reported as not holding the scan', () => {
  const first = georef()
  const w = world(first)
  const framed = sceneEarthFrame(w)
  assert(framed.ok)
  const anchor = { datum: 'WGS84' as const, ...offset(8, 8), height: null, headingDeg: 45, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' as const }
  const solved = placementFromEarthAnchor(framed.frame, IDENTITY, anchor)!
  w.editPatches.push({ patchId: 'p1', worldId: 'world-1', scanId: 'scan-a', targetId: 'a.glb', scope: 'scan', transform: { matrix: solved }, geoAnchor: anchor, createdAt: '2026-12-02T00:00:00.000Z' })
  w.scans[0]!.localToWorld = solved
  // The origin moved under it without a re-solve (what an undo of the re-solve leaves): the matrix is the old solve.
  w.georeference = georef({ origin: { ...offset(10, 0), altitudeM: 11, accuracyM: 3.5 } })
  const read = scanEarthPose(w, w.scans[0]!)
  assert(read.ok)
  assertEquals(read.anchorHeld, false)
  assertEquals(read.pose.source, 'hand-placed')
})
