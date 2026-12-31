/**
 * GET /scan-locations from the world rows (G28, server/world/scan_locations.ts): a location or heading corrected on the map
 * reaches the phone's history map, with a TRUE heading labelled true, the scan's GeoPose and its folded name; a scan no world
 * places on Earth keeps its capture fix, its compass bearing labelled with its north (G31); and the scans listed are the ones
 * the route always listed.
 *
 * The routes run in process on a Hono app of the test's own: the scan geo-pose route (server/world/scan_geo_routes.ts) puts a
 * scan on the map in a world held in memory, and the location route reads that world, the way server/main.ts hands both its
 * world store. The last two tests are server/main.ts's: the real server, spawned, shows that a GET writes no world while its
 * listing still has the rows placed again under a newer georeference, and its source is read for the wiring.
 */
import { assert, assertAlmostEquals, assertEquals, assertNotEquals } from './assert.ts'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { Hono, type Context } from 'hono'
import { registerScanGeoRoutes } from '../../../server/world/scan_geo_routes.ts'
import { captureBearingReference, registerScanLocationsRoute, scanLocations, type ScanLocation, type StoredScanSidecar } from '../../../server/world/scan_locations.ts'
import { settleScanDetails } from '../../../server/world/scan_details.ts'
import { enuToGeodetic } from '../../../src/world/enu.ts'
import { buildGeoreference } from '../../../src/world/georef.ts'
import { groundDistanceM, headingDifferenceDeg, scanGeoPoseOf } from '../../../src/world/scan-geo.ts'
import type { EditPatch, GeoPose, ProjectGeoreference, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { readWorld, startServer, writeScan } from './georef_server_support.ts'
import { FIRST_SCANS } from './world_placement_fixtures.ts'

// The placeholder Place the repo's tests use.
const LONDON = { lat: 51.5007, lng: -0.1246 }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function pose(lat: number | null, lng: number | null): GeoPose {
  return { lat, lng, altitudeM: null, bearing: null, accuracyM: null }
}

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

function row(name: string, extra: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId: `scan-${name}`,
    projectId: 'proj-1',
    sessionId: null,
    filename: `${name}.glb`,
    name,
    glbUrl: `/scans/${name}.glb`,
    geoPose: pose(null, null),
    localToWorld: IDENTITY,
    calibratedLocalToWorld: IDENTITY,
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

/** A world of the right-handed scene: the Place's (`proj-1`, registered at London) by default. */
function world(slug: string, scans: ScanManifest[], over: Partial<WorldProject> & { registered?: boolean } = {}): WorldProject {
  const registered = over.registered ?? true
  const origin = { lat: LONDON.lat, lng: LONDON.lng, altitudeM: 11, bearing: null, accuracyM: 3.5 }
  const { registered: _drop, ...rest } = over
  return {
    worldId: `world-${slug}`,
    name: slug,
    shareSlug: slug,
    projectId: 'proj-1',
    originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    ...(registered ? { georeference: georef(), georefVersion: 1 } : {}),
    scans,
    things: [],
    thingObservations: [],
    members: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...rest,
  }
}

/** A sidecar with a capture fix, a magnetic compass bearing and an address, as the phone writes one. */
function sidecar(name: string, extra: Record<string, unknown> = {}): StoredScanSidecar {
  return {
    filename: `${name}.glb`,
    meta: {
      geoLat: 51.5014, geoLng: -0.1419, geoBearing: 77, geoAddress: '12 Example Road', geoAccuracy: 6,
      capturedAt: `2026-12-0${name.length}T10:00:00.000Z`, pointCount: 1200, detectionCount: 3, scanName: `${name} upload`, projectId: 'proj-1',
      ...extra,
    },
  }
}

/** A position `east` and `north` metres from London, on the ground. */
function offset(east: number, north: number) {
  const g = enuToGeodetic({ ...LONDON, altitudeM: 11 }, { east, north, up: 0 })
  return { lat: g.lat, lng: g.lng }
}

/** The geo-pose route and the location route over one world held in memory, as server/main.ts wires them. */
function routes(held: { world: WorldProject }, scans: StoredScanSidecar[]) {
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  let ids = 0
  registerScanGeoRoutes(app, {
    findWorld: async () => structuredClone(held.world),
    access: async (_c: Context) => ({ denied: null, actorId: 'member-1' }),
    updateWorld: (_slug, mutate) => {
      const run = queue.then(() => {
        const copy = structuredClone(held.world)
        const value = mutate(copy)
        held.world = copy
        return { world: copy, value }
      })
      queue = run.catch(() => undefined)
      return run
    },
    readTextCapped: async (request) => request.text(),
    maxBodyBytes: 64 * 1024,
    maxRadiusM: 250,
    now: () => '2026-12-06T12:00:00.000Z',
    newPatchId: () => `patch-${++ids}`,
  })
  registerScanLocationsRoute(app, {
    scanFiles: async () => scans.map((scan) => scan.filename),
    readSidecar: async (filename) => scans.find((scan) => scan.filename === filename)?.meta ?? null,
    // As server/main.ts reads a world: its names folded.
    worlds: async () => {
      const copy = structuredClone(held.world)
      settleScanDetails(copy)
      return [copy]
    },
  })
  return app
}

async function locations(app: Hono): Promise<ScanLocation[]> {
  const response = await app.request('/scan-locations')
  assertEquals(response.status, 200)
  return await response.json() as ScanLocation[]
}

test('a scan put on the map is served where the map put it, with its true heading labelled true, its GeoPose and its new name', async () => {
  const held = { world: world('place-1', [row('a', { placementSource: 'georeference', placementUncertaintyM: 3.5 })]) }
  const scans = [sidecar('a')]
  const app = routes(held, scans)

  // Before: the scan is where the Place's georeference puts it, not where the phone was (the sidecar's fix and its magnetic 77
  // degrees), and its heading is its placement's, from true north: at the origin, facing the scene's -Z, which is north.
  const before = (await locations(app))[0]!
  assertEquals([before.source, before.placedBy, before.bearingReference, before.world], ['world', 'georeference', 'true', 'place-1'])
  assertAlmostEquals(before.lat, LONDON.lat, 1e-9)
  assertAlmostEquals(before.lng, LONDON.lng, 1e-9)
  assertAlmostEquals(headingDifferenceDeg(before.bearing!, 0), 0, 1e-6)

  // A person drags it 30 m north and turns it to face 75 degrees true, and names it.
  const target = offset(12, 30)
  const anchor = { ...target, height: null, headingDeg: 75, accuracyM: 3.5, headingAccuracyDeg: 1, source: 'map-click' }
  const put = await app.request('/worlds/place-1/scans/scan-a/geo-pose', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: 0, anchor }) })
  assertEquals(put.status, 200)
  held.world.editPatches.push({ patchId: 'details-1', scope: 'scan', scanId: 'scan-a', targetId: 'a.glb', scanDetails: { name: 'Kitchen, east wall' }, actorId: 'member-1', createdAt: '2026-12-06T12:01:00.000Z' } as unknown as EditPatch)

  const after = (await locations(app))[0]!
  assertEquals([after.filename, after.source, after.placedBy, after.bearingReference], ['a.glb', 'world', 'earth-anchor', 'true'])
  assert(groundDistanceM(after, target) < 1e-6, 'the scan is where the map put it')
  assertAlmostEquals(headingDifferenceDeg(after.bearing!, 75), 0, 1e-9)
  assertEquals(after.accuracyM, 3.5)
  assertEquals(after.scanName, 'Kitchen, east wall', 'the name a person gave it, folded from the log')
  // The GeoPose is the one the world export writes for the scan, so the Memory push can send the same.
  const expected = scanGeoPoseOf(held.world, held.world.scans[0]!)
  assert(expected.ok)
  assertEquals(after.geopose, expected.geopose)
  assertEquals(after.geopose?.meta.source, 'earth-anchor')
  // What the route always answered stays: the sidecar's address, time and counts.
  assertEquals([after.address, after.capturedAt, after.pointCount, after.detectionCount], ['12 Example Road', '2026-12-01T10:00:00.000Z', 1200, 3])
})

test('a scan no world places on Earth keeps its capture fix, with its compass bearing labelled by the north the sidecar names', () => {
  const grid = world('place-1', [row('a', { placementSource: 'grid', name: 'Renamed in the editor' })])
  const [onGrid, noRow, shell, bare] = scanLocations(
    [sidecar('a'), sidecar('bb', { projectId: null }), sidecar('ccc', { geoBearing: 120, geoBearingReference: 'true' }), sidecar('dddd', { geoBearing: null })],
    [grid],
  ).sort((x, y) => x.filename.localeCompare(y.filename))
  assertEquals([onGrid!.source, onGrid!.lat, onGrid!.lng, onGrid!.bearing, onGrid!.bearingReference], ['capture', 51.5014, -0.1419, 77, 'magnetic'])
  assertEquals([onGrid!.world, onGrid!.placedBy, onGrid!.geopose, onGrid!.accuracyM], [null, null, null, 6])
  assertEquals(onGrid!.scanName, 'Renamed in the editor', 'the row\'s name, even when the row has no place on Earth')
  assertEquals([noRow!.source, noRow!.bearingReference, noRow!.scanName], ['capture', 'magnetic', 'bb upload'])
  assertEquals([shell!.bearing, shell!.bearingReference], [120, 'true'])
  assertEquals([bare!.bearing, bare!.bearingReference], [null, null])
  assertEquals(captureBearingReference({ geoBearing: 5, geoBearingReference: 'magnetic' }), 'magnetic')
  assertEquals(captureBearingReference({ geoBearing: 5, geoBearingReference: 'grid' }), 'magnetic', 'a north it does not know is not taken for true')
})

test('which row: a person\'s anchor anywhere, else the scan\'s own Place world, else the first world that places it', async () => {
  const placed = (slug: string, projectId: string | null, extra: Partial<ScanManifest> = {}) =>
    world(slug, [row('a', { placementSource: 'georeference', placementUncertaintyM: 3.5, ...extra })], { projectId })
  const other = placed('aaa-other', 'proj-2', { name: 'Other' })
  const own = placed('place-1', 'proj-1', { name: 'Own' })
  const [first] = scanLocations([sidecar('a')], [other, own])
  assertEquals([first!.world, first!.scanName], ['place-1', 'Own'], 'the own Place world before one that comes first by slug')
  const [none] = scanLocations([sidecar('a', { projectId: null })], [other, own])
  assertEquals(none!.world, 'aaa-other', 'with no Place named, the first world that places it')

  // An anchor in the other world wins over the own Place's georeference reading.
  const held = { world: other }
  const app = routes(held, [sidecar('a')])
  const anchor = { ...offset(-20, 8), height: null, headingDeg: 300, accuracyM: 5, headingAccuracyDeg: 2, source: 'map-click' }
  const put = await app.request('/worlds/aaa-other/scans/scan-a/geo-pose', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: 0, anchor }) })
  assertEquals(put.status, 200)
  const [anchored] = scanLocations([sidecar('a')], [own, held.world])
  assertEquals([anchored!.world, anchored!.placedBy], ['aaa-other', 'earth-anchor'])
  assertAlmostEquals(headingDifferenceDeg(anchored!.bearing!, 300), 0, 1e-9)
})

test('the scans listed are the ones the route always looked at: a row never brings one in, and 0, 0 and no position are left out', () => {
  const rows = world('place-1', [
    row('a', { placementSource: 'georeference', placementUncertaintyM: 3.5 }),
    // A row of a file that is not stored (or is being deleted, which the listing leaves out): never listed.
    row('gone', { placementSource: 'georeference', placementUncertaintyM: 3.5 }),
  ])
  const listed = scanLocations([sidecar('a'), sidecar('zz', { geoLat: 0, geoLng: 0 }), sidecar('nofix', { geoLat: undefined, geoLng: undefined })], [rows])
  assertEquals(listed.map((item) => item.filename), ['a.glb'])
  // A scan with no phone fix that a world does place is drawn now: it was always one of the scans looked at.
  const placedNoFix = scanLocations([sidecar('a', { geoLat: undefined, geoLng: undefined })], [rows])
  assertEquals(placedNoFix.map((item) => [item.filename, item.source]), [['a.glb', 'world']])
  // Newest first, as before.
  const order = scanLocations([sidecar('a'), sidecar('bbbb'), sidecar('cc')], []).map((item) => item.filename)
  assertEquals(order, ['bbbb.glb', 'cc.glb', 'a.glb'])
})

test('worlds that cannot be read leave the capture fixes, and a listing that fails answers an empty list, as before', async () => {
  const app = new Hono()
  registerScanLocationsRoute(app, {
    scanFiles: async () => ['a.glb'],
    readSidecar: async () => sidecar('a').meta,
    worlds: async () => { throw new Error('disk') },
  })
  const original = console.warn
  console.warn = () => {}
  try {
    const listed = await locations(app)
    assertEquals(listed.map((item) => [item.filename, item.source, item.bearingReference]), [['a.glb', 'capture', 'magnetic']])
  } finally {
    console.warn = original
  }
  const broken = new Hono()
  registerScanLocationsRoute(broken, { scanFiles: async () => { throw new Error('gone') }, readSidecar: async () => null, worlds: async () => [] })
  const error = console.error
  console.error = () => {}
  try {
    assertEquals(await locations(broken), [])
  } finally {
    console.error = error
  }
})

// ── server/main.ts ───────────────────────────────────────────────────────────

/** A Place of the registry with a two-point frame and no georeference yet, as tests/unit/server/georef_world.test.ts has it. */
const SERVER_PLACE: Record<string, unknown> = {
  projectId: 'proj-1',
  name: 'Kitchen',
  placeType: 'room',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_500,
  areas: [{ areaId: 'area-site', name: 'Kitchen', kind: 'site', parentAreaId: null }],
  floors: [],
  spatialFrame: {
    version: 1,
    createdAt: '2026-10-31T09:00:00.000Z',
    method: 'two-point-ground',
    landmark: { x: 0, y: 0, z: 0 },
    headingMarker: { x: 0, y: 0, z: 2 },
    separationM: 2,
    toleranceM: 0.15,
    anchorBearingDeg: null,
  },
  spatialFrameRevision: 1,
}

/** Every file of a folder, with its text and its modification time: what a request that writes nothing leaves as it was. */
async function folderState(dir: string): Promise<Array<{ name: string; mtimeMs: number; text: string }>> {
  const names = (await fs.readdir(dir)).sort()
  return await Promise.all(names.map(async (name) => ({
    name,
    mtimeMs: (await fs.stat(`${dir}/${name}`)).mtimeMs,
    text: await fs.readFile(`${dir}/${name}`, 'utf8'),
  })))
}

test('the real server: GET /scan-locations writes no world, and still lists the rows a newer georeference places again, where the world\'s own read then puts them', async () => {
  // A calibrated scan of the Place, in its frame, with a phone fix at the placeholder Place.
  const calibrated = FIRST_SCANS.find((scan) => scan.name === 'cal-two')!
  const server = await startServer({}, {
    seed: [SERVER_PLACE],
    scans: async (dir) => await writeScan(dir, 'cal-two', { ...calibrated.meta, projectId: 'proj-1' }, calibrated.mtimeMs),
  })
  try {
    // The Place's world, as its first read builds and writes it: the scan in the Place's frame, which nothing puts on Earth yet.
    await readWorld(server, '/projects/proj-1/world')
    const slug = 'project-proj-1'
    // A georeference saved: the registry has version 1, and the world file is placed again on its next read, not now.
    const record = buildGeoreference({ ...LONDON, originAccuracyM: 3.5, bearingDeg: 75, bearingAccuracyDeg: 1, source: 'map-click', anchorRef: null, now: new Date('2026-11-17T10:00:00Z'), confirmed: true })
    const put = await server.send('PUT', '/projects/proj-1/georeference', { georeference: record, expectedVersion: 0 })
    assertEquals(put.status, 200, put.text)
    assertEquals((await server.worldFile(slug)).georefVersion, undefined, 'the world file is the one made before the georeference')
    const before = await folderState(server.worldsDir)
    assert(before.some((file) => file.name === `${slug}.json`), JSON.stringify(before.map((file) => file.name)))

    const listed = await server.send('GET', '/scan-locations')
    assertEquals(listed.status, 200, listed.text)
    const again = await server.send('GET', '/scan-locations')
    assertEquals(again.text, listed.text, 'a second phone gets the same answer')
    assertEquals(await folderState(server.worldsDir), before, 'every world file as it was: no file added or gone, and the same text and time')

    // Read without the refresh, but placed again in memory: on the map through the georeference, as the world's read will have it.
    const entry = (listed.json as ScanLocation[]).find((location) => location.filename === 'cal-two.glb')
    assert(entry, listed.text)
    assertEquals([entry.source, entry.placedBy, entry.world, entry.bearingReference], ['world', 'georeference', slug, 'true'])

    // The control: the world's own read of the same file does write it, and puts the scan exactly where the listing did.
    await readWorld(server, '/projects/proj-1/world')
    const refreshed = await server.worldFile(slug)
    assertEquals(refreshed.georefVersion, 1, 'GET /projects/:id/world placed the world again and wrote it')
    assertNotEquals(await folderState(server.worldsDir), before)
    const row = refreshed.scans.find((scan) => scan.filename === 'cal-two.glb')
    assert(row, JSON.stringify(refreshed.scans.map((scan) => scan.filename)))
    const read = scanGeoPoseOf(refreshed, row)
    assert(read.ok, JSON.stringify(read))
    assertAlmostEquals(entry.lat, read.pose.lat, 1e-12)
    assertAlmostEquals(entry.lng, read.pose.lng, 1e-12)
    assertAlmostEquals(entry.bearing!, read.pose.headingDeg!, 1e-9)
    assertEquals(entry.placedBy, read.pose.source)
  } finally {
    await server.stop()
  }
})

test('server/main.ts serves /scan-locations from the module, behind the session guard, over the scans it always listed and the worlds as stored, read and never written', () => {
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assertEquals((main.match(/app\.get\('\/scan-locations'/g) ?? []).length, 0, 'no second route of its own')
  const hook = main.slice(main.indexOf('registerScanLocationsRoute(app, {'), main.indexOf('\n})\n', main.indexOf('registerScanLocationsRoute(app, {')))
  // The listing it always had (C-01): the files in the scans folder that are .glb and no derived file and not being deleted.
  // A layer is derived only beside its scan, so the rule is told which files that listing holds (src/shared/scan-layers.ts).
  assert(hook.includes('entry.isFile()') && hook.includes("name.endsWith('.glb')") && hook.includes('!isDerivedScanFile(name, files)') && hook.includes('!scanIsBeingDeleted(name)'), 'the listing it always had (C-01)')
  assert(hook.includes('readSidecar: readScanSidecar'), 'each scan\'s own sidecar')
  assert(hook.includes('worlds: () => worldsForScanLocations()'), 'the worlds as stored')
  const reader = main.slice(main.indexOf('async function worldsForScanLocations('), main.indexOf('\n}\n', main.indexOf('async function worldsForScanLocations(')))
  assert(reader.length > 0, 'server/main.ts has worldsForScanLocations')
  // Not the read of GET /worlds/:slug, whose refresh writes the world and hands rows to others; nothing that writes at all.
  for (const writes of ['findWorld(', 'loadWorld(', 'readWorldUnlocked(', 'refreshWorldScans(', 'updateWorld(', 'withWorldLock(', 'writeWorldUnlocked(', 'mutateWorldFiles(', 'fs.writeFile', 'fs.rename', 'replaceFile(', 'handOver(']) {
    assert(!reader.includes(writes), `the scan locations' world reader calls ${writes}`)
  }
  // What the listing reads that a refresh brings up to date, worked out in memory on the copy read.
  assert(reader.includes('worldOrigin.applyPlaceGeoreference(world, place, placement)'), 'the rows placed again under the Place\'s georeference')
  assert(reader.includes('settleScanDetails(world)'), 'the names folded')
  const guarded = main.slice(main.indexOf('const SESSION_GUARDED_PATHS'), main.indexOf(']', main.indexOf('const SESSION_GUARDED_PATHS')))
  assert(guarded.includes("'/scan-locations'"), 'the route stays behind the session guard')
})

test('a scan sent into a room with no name of its own is named on the map by its room, not by its session id', async () => {
  const session = 'sess-photo-20261228-055717-bf16d82f'
  const kitchen = { projectId: 'proj-1', areas: [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' as const }, { areaId: 'site', name: 'Test flat site', kind: 'site' as const }] }
  const rows = world('place-1', [
    row('a', { placementSource: 'georeference', placementUncertaintyM: 3.5, name: session, source: 'photo-ingest', areaId: 'kitchen' }),
    row('bb', { placementSource: 'grid', name: 'room-scan-2026-12-28T05-55-02', areaId: 'kitchen' }),
    row('ccc', { placementSource: 'georeference', placementUncertaintyM: 3.5, name: 'Kitchen corner walk', areaId: 'kitchen' }),
    row('dddd', { placementSource: 'georeference', placementUncertaintyM: 3.5, name: session, source: 'photo-ingest', areaId: null }),
    row('eeeee', { placementSource: 'georeference', placementUncertaintyM: 3.5, name: session, source: 'photo-ingest', areaId: 'site' }),
  ])
  const files = [sidecar('a'), sidecar('bb'), sidecar('ccc'), sidecar('dddd'), sidecar('eeeee')]
  const names = (listed: ScanLocation[]) => Object.fromEntries(listed.map((item) => [item.filename, item.scanName]))
  const areas = new Map([[kitchen.projectId, kitchen.areas]])
  assertEquals(names(scanLocations(files, [rows], (projectId) => areas.get(projectId))), {
    'a.glb': 'Kitchen',
    'bb.glb': 'Kitchen',
    'ccc.glb': 'Kitchen corner walk',
    // In no room it is what it is stored under. The Place's own area is no room either.
    'dddd.glb': session,
    'eeeee.glb': session,
  })
  // With no Places to read, no scan is named by its room.
  assertEquals(names(scanLocations(files, [rows]))['a.glb'], session)

  // The route reads the Places for it; a Place list that can't be read names no room and still answers.
  const app = (places?: () => Promise<typeof kitchen[]>) => {
    const routed = new Hono()
    registerScanLocationsRoute(routed, {
      scanFiles: async () => files.map((file) => file.filename),
      readSidecar: async (filename) => files.find((file) => file.filename === filename)?.meta ?? null,
      worlds: async () => [structuredClone(rows)],
      ...(places ? { places } : {}),
    })
    return routed
  }
  assertEquals(names(await locations(app(async () => [kitchen])))['a.glb'], 'Kitchen')
  const original = console.warn
  console.warn = () => {}
  try {
    assertEquals(names(await locations(app(async () => { throw new Error('registry') })))['a.glb'], session)
  } finally {
    console.warn = original
  }
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const hook = main.slice(main.indexOf('registerScanLocationsRoute(app, {'), main.indexOf('\n})\n', main.indexOf('registerScanLocationsRoute(app, {')))
  assert(hook.includes('places: () => loadProjects()'), 'server/main.ts hands the route the Places')
})
