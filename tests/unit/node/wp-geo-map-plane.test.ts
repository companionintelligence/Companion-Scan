/**
 * The map at true scale under the scans (G26, WP-13) without a page or a GPU: what src/viewer/map-plane-model.ts decides, and
 * the thin three.js plane of src/viewer/map-plane.ts run on images that are not fetched. A nudge's save runs against the real
 * route (server/world/scan_geo_routes.ts) in process, so the body the 3D view sends is the one the server takes, and the map
 * placement dialog then reads what the nudge saved. The positions are the placeholder Place of the other map tests.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-plane.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { Hono, type Context } from 'hono'
import { registerScanGeoRoutes } from '../../../server/world/scan_geo_routes.ts'
import { applyPlaceGeoreference, placeCalibratedScan } from '../../../server/world/world_origin.ts'
import { MapPlane, type MapPlaneTileSource, type MapPlaneView, type TileImageLoad } from '../../../src/viewer/map-plane.ts'
import {
  gridStepM,
  MAP_PLANE_CONCURRENT_TILES,
  MAP_PLANE_DEFAULT_OPACITY,
  MAP_PLANE_DROP_M,
  MAP_PLANE_MIN_NEAR_M,
  MAP_PLANE_MIN_OPACITY,
  MAP_PLANE_RADIUS_M,
  MapNudge,
  mapPlaneSetup,
  mapPlaneToggle,
  ROUGH_MAP,
  metricGridLines,
  northArrow,
  northDirection,
  PlaneBasemap,
  planeBasemapActions,
  planeBasemapWords,
  planeCreditText,
  planeOpacity,
  pressStarted,
  samePlacement,
  SELECT_MAX_WAIT_MS,
  SELECT_SETTLE_MS,
  SelectionClock,
  selectPlaneTiles,
  staleToKeep,
  TILE_QUAD_INDEX,
  TILE_QUAD_UVS,
  tileKey,
  TileLru,
  tileOfKey,
  TileQueue,
  tileQuad,
  tilesOverlap,
  viewMoved,
  XR_MAP_BUTTON,
  type MapPlaneSetup,
  type PlaneBasemapDeps,
  type ViewPose,
} from '../../../src/viewer/map-plane-model.ts'
import {
  latLngToScene,
  latLngToTile,
  MAP_PLANE_COARSEST_ZOOM,
  MAP_PLANE_MAX_TILES,
  SCENE_Z_BEARING_DEG,
  tileCornersScene,
  type MapPlaneFrame,
  type TileId,
} from '../../../src/viewer/map-plane-math.ts'
import { createEditorMapPlane, sourceOf } from '../../../src/viewer/map-plane-panel.ts'
import { compassNeedleRad } from '../../../src/world/enu.ts'
import { georeferenceOriginAsGeoPose } from '../../../src/world/georef.ts'
import { anchorOfDraft, GeoPlacementEditor } from '../../../src/viewer/geo-placement-model.ts'
import { fetchScanGeoPose, saveScanGeoPose, type ScanGeoClientEnv } from '../../../src/world/scan-geo-client.ts'
import {
  boundsFootprint,
  groundDistanceM,
  groundOffsetM,
  headingDifferenceDeg,
  offsetOnGround,
  type FootprintShape,
} from '../../../src/world/scan-geo.ts'
import { BASEMAP_CONSENT_KEY } from '../../../src/shared/storage-keys.ts'
import { readConsent, writeConsent, type ConsentStorage } from '../../../src/geo/consent.ts'
import type { TileAccess } from '../../../src/geo/tile-access.ts'
import type { BasemapConfig, TileSample } from '../../../src/geo/tile-source.ts'
import type { RayCamera } from '../../../src/ar/ground-gate.ts'
import type { ProjectGeoreference, ScanEarthAnchor, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const DEG = Math.PI / 180
const LONDON = { lat: 51.5007, lng: -0.1246 }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** A room 10 m east-west and 4 m north-south in the scan's own frame, its origin in one corner. */
const ROOM: FootprintShape[] = [boundsFootprint({ min: { x: 0, y: 0, z: -4 }, max: { x: 10, y: 2.5, z: 0 } })!]
const DAY = new Date('2026-12-05T12:00:00Z')

// ── A Place ──────────────────────────────────────────────────────────────────────────────────────────────────

function georef(bearingDeg: number): ProjectGeoreference {
  return {
    origin: { lat: LONDON.lat, lng: LONDON.lng, altitudeM: 11, accuracyM: 3.5 },
    heightDatum: 'ellipsoid',
    bearingDeg,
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
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, localToWorld: matrix,
    calibratedLocalToWorld: matrix, accuracyM: null, geoDistanceM: null, capturedAt: null, pointCount: null, detectionCount: null,
    layerIndex: [], status: 'ready', placementSource: 'georeference', placementUncertaintyM: 3.5,
  } as unknown as ScanManifest
}

/**
 * A Place at the placeholder position. `bearingDeg` is its georeference's (null: none, only a phone's fix for its origin);
 * `zAxis` is what its frame declares (a Place written before the map axes were fixed says 'north').
 */
function worldOf(options: { bearingDeg?: number | null; zAxis?: 'south' | 'north'; matrix?: number[]; originLat?: number | null } = {}): WorldProject {
  const lat = options.originLat === undefined ? LONDON.lat : options.originLat
  const origin = { lat, lng: lat === null ? null : LONDON.lng, altitudeM: 11, bearing: null, accuracyM: 3.5 }
  const bearing = options.bearingDeg === undefined ? 30 : options.bearingDeg
  return {
    worldId: 'world-1', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1', originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: options.zAxis ?? 'south' } },
    georeference: bearing === null ? null : georef(bearing), georefVersion: bearing === null ? 0 : 1,
    // An origin that is a phone's fix is its scan's own (resolveWorldOrigin, server/world/world_origin.ts).
    scans: [{ ...scanRow(options.matrix ?? IDENTITY), ...(bearing === null ? { geoPose: { ...origin } } : {}) }], things: [], thingObservations: [], members: [], jobs: [], editPatches: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  } as unknown as WorldProject
}

function setupOf(world: WorldProject, display: 'scene' | 'place' = 'scene'): MapPlaneSetup {
  const got = mapPlaneSetup(world, display)
  assert.ok(got.ok, 'the Place has a frame on Earth')
  return got.setup
}

/** The scan route on an app of its own over one world in memory; every PUT the client sends is kept as it was sent. */
function server(held: { world: WorldProject }) {
  const app = new Hono()
  let queue: Promise<unknown> = Promise.resolve()
  let ids = 0
  registerScanGeoRoutes(app, {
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
    maxRadiusM: 250,
  })
  const sent: Array<{ url: string; body: { expectedRevision: number; anchor: ScanEarthAnchor } }> = []
  const env: ScanGeoClientEnv = {
    fetchFn: async (url, init) => {
      if (init?.method === 'PUT') sent.push({ url, body: JSON.parse(String(init.body)) })
      return app.request(url, init)
    },
    url: (path) => `${path}?token=editor-token`,
  }
  const send = (expectedRevision: number, anchor: ScanEarthAnchor) => saveScanGeoPose('kitchen', 'scan-a', expectedRevision, anchor, env)
  return { env, sent, send }
}

// ── Cameras ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A camera as the AR providers publish one: pitch negative looks down, yaw positive turns left, degrees. */
function cameraAt(position: { x: number; y: number; z: number }, pitchDeg: number, yawDeg: number, fovYDeg = 50, aspect = 1): RayCamera {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitchDeg * DEG, yawDeg * DEG, 0, 'YXZ'))
  return { position, rotation: { x: q.x, y: q.y, z: q.z, w: q.w }, fovYDeg, aspect }
}

const looksDown = (position: { x: number; y: number; z: number }): RayCamera => cameraAt(position, -90, 0)

/** A tile's extent in a frame, from its four exact corners. */
function extentOf(tile: TileId, frame: MapPlaneFrame) {
  const corners = tileCornersScene(tile, frame)
  return {
    minX: Math.min(...corners.map((c) => c.x)), maxX: Math.max(...corners.map((c) => c.x)),
    minZ: Math.min(...corners.map((c) => c.z)), maxZ: Math.max(...corners.map((c) => c.z)),
  }
}

// ── The frame ────────────────────────────────────────────────────────────────────────────────────────────────

test('the plane is laid out at the georeference origin, at the floor\'s height, in the scene of the editors; the toggle is on there', () => {
  const got = mapPlaneSetup(worldOf())
  assert.ok(got.ok)
  assert.equal(got.setup.kind, 'registered')
  assert.equal(got.setup.bearingDeg, 30)
  assert.deepEqual(got.setup.frame.origin, { lat: LONDON.lat, lng: LONDON.lng, altitudeM: 11 })
  assert.equal(got.setup.frame.zAxisBearingDeg, SCENE_Z_BEARING_DEG, 'the editors draw the scene, whose +Z is south')
  assert.equal(setupOf(worldOf(), 'place').frame.zAxisBearingDeg, 30, 'a view of the Place frame turns it by the bearing')

  const on = mapPlaneToggle(got, null)
  assert.equal(on.enabled, true)
  assert.equal(on.on, true, 'on by default where the georeference places the map')
  assert.match(on.title, /faces 30\.0° true/)
  assert.equal(mapPlaneToggle(got, false).on, false, 'the person\'s own choice wins')
})

/** The toggle's words for a Place with no georeference: only what is known, whatever the origin came from. */
const NO_GEOREFERENCE_TITLE = 'Off until you turn it on: this Place has no georeference, so nothing says the map lines up with its scans. Set the Place location to line it up.'

test('a Place with no georeference gets the plane off until it is turned on, and says why; one with no location, or written before the map axes, gets none', () => {
  const approximate = mapPlaneSetup(worldOf({ bearingDeg: null }), 'place')
  assert.ok(approximate.ok)
  assert.equal(approximate.setup.kind, 'approximate')
  assert.equal(approximate.setup.bearingDeg, null)
  assert.equal(approximate.setup.frame.zAxisBearingDeg, SCENE_Z_BEARING_DEG, 'no Place frame on Earth to turn to')
  assert.equal(approximate.setup.frame.origin.altitudeM, 0, 'a fix\'s altitude is never the floor')
  const off = mapPlaneToggle(approximate, null)
  assert.deepEqual([off.enabled, off.on], [true, false])
  assert.equal(off.title, NO_GEOREFERENCE_TITLE)
  assert.equal(mapPlaneToggle(approximate, true).on, true)

  // The desktop editor has it on there too, and its panel says what it is worth. A person's own choice still wins.
  const rough = mapPlaneToggle(approximate, null, true)
  assert.deepEqual([rough.enabled, rough.on, rough.title], [true, true, ROUGH_MAP])
  assert.equal(mapPlaneToggle(approximate, false, true).on, false)

  // After Clear location the origin is the cleared georeference's, where a person put it, and no phone's fix: the world keeps it
  // and its placements (applyPlaceGeoreference). The toggle claims no GPS fix either way.
  const cleared = worldOf()
  // The scan has a fix of its own at the very spot, from another moment.
  cleared.scans[0]!.geoPose = { ...cleared.originGeoPose, fixedAt: '2026-11-30T09:00:00.000Z' }
  cleared.originGeoPose = georeferenceOriginAsGeoPose(cleared.georeference!)
  const host = { maxRadiusM: 200, metaFor: () => undefined, geoPoseFor: () => assert.fail('nothing is placed again'), matrixFor: () => null }
  assert.equal(applyPlaceGeoreference(cleared, { georeference: null, georefVersion: 0, frameMethod: 'ground-tap-compass' }, host), true)
  assert.equal(cleared.georeference, undefined)
  assert.deepEqual([cleared.originGeoPose.lat, cleared.originGeoPose.lng], [LONDON.lat, LONDON.lng], 'the origin the georeference set stays')
  const afterClear = mapPlaneToggle(mapPlaneSetup(cleared), null)
  assert.deepEqual([afterClear.enabled, afterClear.on, afterClear.title], [true, false, NO_GEOREFERENCE_TITLE])
  assert.doesNotMatch(afterClear.title, /GPS|phone|tens of metres/)
  // Clear location says the scans are no longer on the map, so the desktop editor does not go on drawing them on it.
  const deskAfterClear = mapPlaneToggle(mapPlaneSetup(cleared), null, true)
  assert.deepEqual([deskAfterClear.enabled, deskAfterClear.on], [true, false])
  assert.equal(mapPlaneToggle(mapPlaneSetup(cleared), true, true).on, true, 'until it is asked for')

  const legacy = mapPlaneSetup(worldOf({ zAxis: 'north' }))
  assert.equal(legacy.ok, false)
  const legacyToggle = mapPlaneToggle(legacy, true)
  assert.deepEqual([legacyToggle.enabled, legacyToggle.on], [false, false])
  assert.match(legacyToggle.title, /^No map under the scans: This Place was made before the map axes were fixed/)

  const nowhere = mapPlaneToggle(mapPlaneSetup(worldOf({ bearingDeg: null, originLat: null })), null)
  assert.deepEqual([nowhere.enabled, nowhere.on], [false, false])
  assert.match(nowhere.title, /no location yet/)
  assert.match(nowhere.why ?? '', /^This Place has no location yet/, 'Show says why in a line of its own')
  assert.deepEqual(mapPlaneToggle(null, true), { enabled: false, on: false, title: 'Open a Place to show the map under its scans.' })
})

test('turned by the bearing: a point of a Place-frame scan, placed in the scene by the server\'s georeference transform, stands over the map where the georeference says it is', () => {
  // Place-frame points, metres: +Z has the georeference's bearing, +X is a quarter turn anticlockwise of it seen from above.
  const points = [{ x: 10, z: 0 }, { x: 0, z: 10 }, { x: -7, z: 25 }, { x: 30, z: -12 }]
  for (const bearingDeg of [0, 30, 135, 250]) {
    const world = worldOf({ bearingDeg })
    const scene = setupOf(world)
    const place = setupOf(world, 'place')
    const b = bearingDeg * DEG
    for (const p of points) {
      // Where the georeference puts the point on Earth.
      const at = offsetOnGround(LONDON, p.z * Math.sin(b) - p.x * Math.cos(b), p.z * Math.cos(b) + p.x * Math.sin(b))
      // Where the server puts it in the scene: T x Ry(180 - bearing) x the scan's own placement in the Place frame.
      const g = georef(bearingDeg)
      const placed = placeCalibratedScan(g, g.origin, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p.x, 0, p.z, 1])
      const onMap = latLngToScene(scene.frame, at.lat, at.lng)
      assert.ok(Math.hypot(onMap.x - placed[12]!, onMap.z - placed[14]!) < 1e-4,
        `bearing ${bearingDeg}: (${p.x}, ${p.z}) is on the map at (${onMap.x}, ${onMap.z}), the scene has it at (${placed[12]}, ${placed[14]})`)
      // A view of the Place frame itself shows the same ground under the same point.
      const inPlace = latLngToScene(place.frame, at.lat, at.lng)
      assert.ok(Math.hypot(inPlace.x - p.x, inPlace.z - p.z) < 1e-4, `bearing ${bearingDeg}: the Place-frame plane has (${p.x}, ${p.z}) at (${inPlace.x}, ${inPlace.z})`)
    }
    // The same tile in the two displays: the Place frame's corners turned by Ry(180 - bearing) are the scene's.
    const tile = latLngToTile(LONDON.lat, LONDON.lng, 19)!
    const turn = new THREE.Matrix4().makeRotationY((180 - bearingDeg) * DEG)
    const placeQuad = tileQuad(tile, place.frame).positions
    const sceneQuad = tileQuad(tile, scene.frame).positions
    for (let i = 0; i < 4; i++) {
      const v = new THREE.Vector3(placeQuad[3 * i]!, placeQuad[3 * i + 1]!, placeQuad[3 * i + 2]!).applyMatrix4(turn)
      assert.ok(Math.hypot(v.x - sceneQuad[3 * i]!, v.y - sceneQuad[3 * i + 1]!, v.z - sceneQuad[3 * i + 2]!) < 1e-6, `bearing ${bearingDeg}, corner ${i}`)
    }
    // Map north in the Place frame has bearing 0: a direction (dx, dz) there has bearing b + atan2(-dx, dz).
    const north = { x: placeQuad[0]! - placeQuad[9]!, z: placeQuad[2]! - placeQuad[11]! }
    const northBearing = bearingDeg + Math.atan2(-north.x, north.z) / DEG
    assert.ok(Math.abs(headingDifferenceDeg(northBearing, 0)) < 0.002, `bearing ${bearingDeg}: map north is at ${northBearing}° in the Place frame`)
    const gridNorth = northDirection(place.frame)
    assert.ok(Math.abs(headingDifferenceDeg(bearingDeg + Math.atan2(-gridNorth.x, gridNorth.z) / DEG, 0)) < 1e-6, 'and so is the grid\'s')
  }
})

test('map north lies where the editor\'s compass needle points, whichever way the camera looks', () => {
  const setup = setupOf(worldOf())
  const quad = tileQuad(latLngToTile(LONDON.lat, LONDON.lng, 19)!, setup.frame).positions
  // The tile's west edge, south-west corner to north-west corner: a meridian, so true north.
  const n = { x: quad[0]! - quad[9]!, z: quad[2]! - quad[11]! }
  const length = Math.hypot(n.x, n.z)
  for (const headingDeg of [0, 40, 100, 220, 300]) {
    const forward = { x: Math.sin(headingDeg * DEG), z: -Math.cos(headingDeg * DEG) }
    // Screen right for a camera heading (dx, dz) is (-dz, dx) (src/world/enu.ts); the needle is north's angle from the heading.
    const right = { x: -forward.z, z: forward.x }
    const onScreen = Math.atan2((n.x * right.x + n.z * right.z) / length, (n.x * forward.x + n.z * forward.z) / length)
    const needle = compassNeedleRad(forward, 'south')
    assert.ok(Math.abs(Math.atan2(Math.sin(onScreen - needle), Math.cos(onScreen - needle))) < 2e-5, `heading ${headingDeg}: map north ${onScreen}, needle ${needle}`)
  }
})

// ── A tile's quad ────────────────────────────────────────────────────────────────────────────────────────────

test('a tile\'s quad is its four exact corners, faces up, and has its picture\'s top left at the north-west corner', () => {
  const setup = setupOf(worldOf())
  const tile = latLngToTile(LONDON.lat, LONDON.lng, 19)!
  const quad = tileQuad(tile, setup.frame)
  assert.equal(quad.key, `19/${tile.x}/${tile.y}`)
  assert.deepEqual(tileOfKey(quad.key), tile)
  assert.deepEqual(quad.positions, tileCornersScene(tile, setup.frame).flatMap((c) => [c.x, c.y, c.z]))
  const corner = (i: number) => ({ x: quad.positions[3 * i]!, z: quad.positions[3 * i + 2]! })
  // The tile under the origin holds it: west of it and north of it are the north-west corner, and so on.
  assert.ok(corner(0).x <= 0 && corner(0).z <= 0 && corner(2).x >= 0 && corner(2).z >= 0)
  assert.ok(corner(1).x - corner(0).x > 47 && corner(1).x - corner(0).x < 48, 'a z19 tile at 51.5 N is 47.6 m wide')
  for (let t = 0; t < quad.index.length; t += 3) {
    const [a, b, c] = [corner(quad.index[t]!), corner(quad.index[t + 1]!), corner(quad.index[t + 2]!)]
    // y of (b - a) x (c - a): positive for a face that looks up, the one a one-sided material draws from above.
    assert.ok((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) > 0, `triangle ${t / 3} faces up`)
  }
  const uv = (i: number) => [quad.uvs[2 * i]!, quad.uvs[2 * i + 1]!]
  assert.deepEqual(uv(0), [0, 1], 'north-west is the image\'s top left (v = 1 after the texture\'s flip)')
  assert.deepEqual([uv(1)[0]! - uv(0)[0]!, uv(1)[1]! - uv(0)[1]!], [1, 0], 'the image\'s left to right runs east')
  assert.deepEqual([uv(0)[0]! - uv(3)[0]!, uv(0)[1]! - uv(3)[1]!], [0, 1], 'its bottom to top runs north')
  assert.deepEqual([...TILE_QUAD_INDEX], [0, 2, 1, 0, 3, 2])
  assert.deepEqual([...TILE_QUAD_UVS], [0, 1, 1, 1, 1, 0, 0, 0])
  assert.equal(tileOfKey('19/5'), null)
  assert.equal(tileOfKey('19/5/7.5'), null)
})

// ── Which tiles, at which zoom ───────────────────────────────────────────────────────────────────────────────

test('the zoom: tile pixels about the size of screen pixels, one zoom coarser for twice the height, and never finer than the provider serves', () => {
  const setup = setupOf(worldOf())
  const zoomAt = (heightM: number, heightPx = 800, maxZoom = 22) =>
    selectPlaneTiles(setup, { camera: looksDown({ x: 0, y: heightM, z: 0 }), viewportHeightPx: heightPx }, { maxZoom }).zoom
  // 30 m up with a 50 degree lens on 800 px: 3.5 cm of ground a pixel, and a z21 tile pixel is 3.0 cm at 51.5 N.
  assert.deepEqual([30, 60, 120, 240].map((h) => zoomAt(h)), [21, 20, 19, 18])
  assert.equal(zoomAt(60, 1600), 21, 'a picture twice as tall asks for tiles one zoom finer')
  assert.equal(zoomAt(30, 800, 19), 19, 'held to the provider\'s deepest zoom')
  const high = selectPlaneTiles(setup, { camera: looksDown({ x: 0, y: 20_000, z: 0 }), viewportHeightPx: 800 }, { maxZoom: 19 })
  assert.equal(high.zoom, MAP_PLANE_COARSEST_ZOOM, 'never coarser than z14, however high the camera')
  assert.ok(high.tiles.length >= 1 && high.tiles.length <= 4, 'and only the tiles of the plane\'s own 800 m square')
})

test('the tiles for a view: those the camera sees and no others, the one under it first, never more than 64 and nothing past 400 m from the origin', () => {
  const setup = setupOf(worldOf())
  const down = selectPlaneTiles(setup, { camera: looksDown({ x: 0, y: 30, z: 0 }), viewportHeightPx: 800 }, { maxZoom: 19 })
  assert.equal(down.zoom, 19)
  assert.deepEqual(down.tiles[0], latLngToTile(LONDON.lat, LONDON.lng, 19), 'the tile under the camera first')
  // The camera sees a square 2 x 30.03 x tan(25°) = 28.0 m a side about the origin, on the plane 3 cm under the floor.
  for (const tile of down.tiles) {
    const e = extentOf(tile, setup.frame)
    assert.ok(e.minX < 14.01 && e.maxX > -14.01 && e.minZ < 14.01 && e.maxZ > -14.01, `${tileKey(tile)} is in view`)
  }

  const horizon = selectPlaneTiles(setup, { camera: cameraAt({ x: 0, y: 2, z: 0 }, -5, 0, 60, 2), viewportHeightPx: 1000, farM: 800 }, { maxZoom: 19 })
  assert.ok(horizon.tiles.length > 0 && horizon.tiles.length <= MAP_PLANE_MAX_TILES, `${horizon.tiles.length} tiles`)
  for (const tile of horizon.tiles) {
    const e = extentOf(tile, setup.frame)
    const r = MAP_PLANE_RADIUS_M
    assert.ok(e.minX <= r && e.maxX >= -r && e.minZ <= r && e.maxZ >= -r, `${tileKey(tile)} touches the plane's square`)
    assert.ok(e.minZ < 0, `${tileKey(tile)} is ahead of a camera looking north, not behind it`)
  }

  const sky = selectPlaneTiles(setup, { camera: cameraAt({ x: 0, y: 2, z: 0 }, 40, 0), viewportHeightPx: 800 }, { maxZoom: 19 })
  assert.deepEqual(sky.tiles, [])
  assert.equal(sky.emptyReason, 'nothing-in-view')
})

// ── When to choose, what to keep, what to ask for ────────────────────────────────────────────────────────────

const yaw = (deg: number) => ({ x: 0, y: Math.sin((deg * DEG) / 2), z: 0, w: Math.cos((deg * DEG) / 2) })
const poseAt = (x: number, yawDeg = 0): ViewPose => ({ position: { x, y: 30, z: 0 }, rotation: yaw(yawDeg), fovYDeg: 50, aspect: 1, heightPx: 800 })

test('when to choose tiles: at once, then once the view has held still for 200 ms, or once a second while it keeps moving; a headset\'s drift is not a move', () => {
  assert.deepEqual([SELECT_SETTLE_MS, SELECT_MAX_WAIT_MS], [200, 1000])
  const clock = new SelectionClock()
  assert.equal(clock.due(0, poseAt(0)), true, 'the first view')
  assert.equal(clock.due(16, poseAt(0)), false, 'the same view')
  assert.equal(clock.due(32, poseAt(0.04)), false, 'a drift of 4 cm')
  assert.equal(clock.due(48, poseAt(0, 0.5)), false, 'a turn of half a degree')
  assert.equal(clock.due(100, poseAt(5)), false, 'moved: wait for it to settle')
  assert.equal(clock.due(250, poseAt(5)), false)
  assert.equal(clock.due(300, poseAt(5)), true, 'held still for 200 ms')
  assert.equal(clock.due(320, poseAt(5)), false)
  const chosen: number[] = []
  for (let t = 400, x = 6; t <= 1400; t += 16, x += 0.5) if (clock.due(t, poseAt(x))) chosen.push(t)
  assert.deepEqual(chosen, [1312], 'a walk is followed once a second')
  clock.invalidate()
  assert.equal(clock.due(1416, poseAt(70)), true, 'a new basemap, a Place, or the plane shown again: at once')
  assert.equal(viewMoved(poseAt(0), { ...poseAt(0), heightPx: 801 }), true, 'a picture of another shape is another view')
  assert.equal(viewMoved(poseAt(0), poseAt(0, 2)), true, 'a turn of two degrees')
})

test('the textures: never more than 64, the least recently used go first, never one the view shows, and a tile used again is kept', () => {
  const lru = new TileLru<string>()
  assert.equal(lru.capacity, MAP_PLANE_MAX_TILES)
  for (let i = 0; i < 64; i++) assert.deepEqual(lru.set(`k${i}`, `v${i}`), [])
  assert.equal(lru.get('k0'), 'v0', 'used again: now the most recent')
  assert.deepEqual(lru.set('k64', 'v64'), [['k1', 'v1']], 'the least recently used goes')
  assert.deepEqual(lru.set('k65', 'v65', new Set(['k2', 'k3'])), [['k4', 'v4']], 'never one the view shows')
  assert.equal(lru.peek('k5'), 'v5', 'a look is not a use')
  assert.deepEqual(lru.set('k66', 'v66'), [['k2', 'v2']])
  assert.equal(lru.size, 64)
  assert.deepEqual(lru.keys().slice(0, 2), ['k3', 'k5'])

  const small = new TileLru<string>(2)
  small.set('a', 'a')
  small.set('b', 'b')
  assert.deepEqual(small.set('c', 'c', new Set(['a', 'b'])), [['c', 'c']], 'when every texture held is in view, the newcomer is the one that goes')
  assert.deepEqual(small.set('a', 'a2'), [], 'storing a tile again replaces it')
  assert.equal(small.delete('a'), 'a2')
  assert.deepEqual(small.clear(), [['b', 'b']])
  assert.equal(small.size, 0)
})

test('the requests: four at a time, nearest first, none for a tile held; a new view drops what it no longer names, and the answer for one dropped is not wanted', () => {
  const t = (x: number): TileId => ({ z: 19, x, y: 100 })
  const queue = new TileQueue()
  assert.equal(queue.concurrency, MAP_PLANE_CONCURRENT_TILES)
  assert.equal(MAP_PLANE_CONCURRENT_TILES, 4)
  assert.deepEqual(queue.want([t(1), t(2), t(3), t(4), t(5), t(6)], (key) => key === tileKey(t(2))), [])
  assert.deepEqual([queue.next(), queue.next(), queue.next(), queue.next(), queue.next()], [t(1), t(3), t(4), t(5), null])
  assert.equal(queue.pending, 5)
  assert.deepEqual(queue.want([t(7), t(4), t(6)], () => false).sort(), ['19/1/100', '19/3/100', '19/5/100'])
  assert.equal(queue.done('19/1/100'), false, 'dropped while it loaded')
  assert.equal(queue.done('19/4/100'), true)
  assert.deepEqual([queue.next(), queue.next(), queue.next()], [t(7), t(6), null])
  queue.again(t(7))
  assert.equal(queue.next(), null, 'a tile on its way is not asked for twice')
  queue.done('19/7/100')
  queue.again(t(7))
  assert.deepEqual(queue.next(), t(7), 'a retry goes first in line')
  assert.deepEqual(queue.clear().sort(), ['19/6/100', '19/7/100'])
  assert.equal(queue.pending, 0)
})

test('while a view\'s tiles load, the older tiles that cover the same ground stay drawn, and no others', () => {
  const parent: TileId = { z: 18, x: 130_980, y: 87_160 }
  const children: TileId[] = [0, 1].flatMap((dx) => [0, 1].map((dy) => ({ z: 19, x: 2 * parent.x + dx, y: 2 * parent.y + dy })))
  const elsewhere: TileId = { z: 18, x: 130_982, y: 87_160 }
  assert.deepEqual(staleToKeep(children, () => false, [parent, elsewhere]), [tileKey(parent)], 'zooming in: the coarser tile fills in')
  assert.deepEqual(staleToKeep(children, (key) => key !== tileKey(children[0]!), [parent]), [tileKey(parent)], 'until the last finer one is there')
  assert.deepEqual(staleToKeep(children, () => true, [parent, elsewhere]), [], 'and then it goes')
  assert.deepEqual(staleToKeep([parent], () => false, [...children, elsewhere]), children.map(tileKey), 'zooming out: the finer tiles fill in')
  assert.equal(tilesOverlap(children[3]!, parent), true)
  assert.equal(tilesOverlap(parent, children[3]!), true)
  assert.equal(tilesOverlap(children[0]!, elsewhere), false)
  assert.equal(tilesOverlap(children[0]!, children[1]!), false)
})

// ── No basemap ───────────────────────────────────────────────────────────────────────────────────────────────

test('no basemap: a grid in round metres along true north and east through the origin, and a north arrow pointing north', () => {
  assert.deepEqual([1, 2, 10, 30, 200, 1000, Number.NaN].map(gridStepM), [1, 1, 5, 10, 50, 500, 1], 'about a quarter of the camera\'s height')
  const setup = setupOf(worldOf())
  const north = northDirection(setup.frame)
  assert.ok(Math.abs(north.x) < 1e-9 && Math.abs(north.z + 1) < 1e-9, 'north is the scene\'s -z at the origin')

  const lines = metricGridLines(setup.frame, 20, 5)
  assert.equal(lines.length, 18, 'nine lines each way, 5 m apart out to 20 m')
  const meridians = lines.filter(([a, b]) => Math.abs(a.x - b.x) < 1e-9)
  const parallels = lines.filter(([a, b]) => Math.abs(a.z - b.z) < 1e-9)
  assert.equal(meridians.length, 9)
  assert.equal(parallels.length, 9)
  const eastings = meridians.map(([a]) => a.x).sort((p, q) => p - q)
  eastings.forEach((x, i) => assert.ok(Math.abs(x - (i * 5 - 20)) < 1e-9, `meridian ${i} at ${x} m east`))
  for (const [a, b] of lines) assert.ok(Math.abs(Math.hypot(b.x - a.x, b.z - a.z) - 40) < 1e-9)

  assert.equal(metricGridLines(setup.frame, 400, 1).length, 2 * 201, 'never more than 100 lines either side of the origin')
  assert.deepEqual(metricGridLines(setup.frame, 3, 5), [], 'a step wider than the half-width draws no lines')
  assert.deepEqual(metricGridLines(setup.frame, 20, 0), [])

  const arrow = northArrow(setup.frame, 4)
  assert.deepEqual(arrow.tail, { x: 0, z: 0 })
  assert.ok(Math.abs(arrow.tip.x) < 1e-9 && Math.abs(arrow.tip.z + 4) < 1e-9, 'its tip 4 m north of the origin')
  assert.ok(arrow.left.z > arrow.tip.z && arrow.right.z > arrow.tip.z, 'the head\'s strokes run back from the tip')
  assert.ok(arrow.left.x < 0 && arrow.right.x > 0, 'one each side')
})

test('opacity: what the slider gives, held between 0.1 and 1; the near plane while the plane shows; the thumbstick press in a headset', () => {
  assert.equal(planeOpacity('0.5'), 0.5)
  assert.equal(planeOpacity(0), MAP_PLANE_MIN_OPACITY, 'a plane that is on shows something')
  assert.equal(planeOpacity(2), 1)
  assert.equal(planeOpacity('north'), MAP_PLANE_DEFAULT_OPACITY)
  assert.equal(planeOpacity(''), MAP_PLANE_DEFAULT_OPACITY)
  assert.equal(MAP_PLANE_MIN_NEAR_M, 0.1)
  assert.equal(MAP_PLANE_DROP_M, 0.03)

  assert.equal(XR_MAP_BUTTON, 3, 'the thumbstick press: the scan layers have A/X and B/Y')
  let held: boolean[] = []
  const press = (down: boolean[]) => {
    const got = pressStarted(down, held)
    held = got.held
    return got.fired
  }
  assert.equal(press([false, false]), false)
  assert.equal(press([true, false]), true)
  assert.equal(press([true, false]), false, 'one press, however long it is held')
  assert.equal(press([true, true]), true, 'the other hand')
  assert.equal(press([false, false]), false)
  assert.equal(press([false, true]), true)
})

// ── The basemap ──────────────────────────────────────────────────────────────────────────────────────────────

/** A map tile: a different picture for each address. */
const mapTile = (url: string): TileSample => ({ status: 200, contentType: 'image/png', byteLength: 18_000, sha256: url.padEnd(64, '0').slice(0, 64), format: 'png', flat: false })

const EXAMPLE_CREDIT = [{ text: 'Example Maps', href: 'https://maps.example.com/terms' }]
const PROXIED = { kind: 'raster', urlTemplate: '/map-tiles/{z}/{x}/{y}{r}', attribution: EXAMPLE_CREDIT, maxZoom: 19, requiresKey: true, proxiedFrom: 'tiles.example.com' }
const THIRD_PARTY = { kind: 'raster', urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png', attribution: EXAMPLE_CREDIT, maxZoom: 19 }

/** A tile access as src/geo/tile-access.ts makes one in a shell: the server's own tiles carry a URL token. Counts its ends. */
function fakeAccess(config: BasemapConfig): TileAccess & { disposed: number } {
  const proxied = config.proxiedFrom !== undefined
  const access = {
    template: config.urlTemplate,
    crossOrigin: proxied ? 'use-credentials' as const : 'anonymous' as const,
    credentials: proxied ? 'include' as const : 'same-origin' as const,
    tokened: proxied,
    tokenQuery: () => (proxied ? '?token=tok-1' : ''),
    sign: (url: string) => (proxied ? `${url}?token=tok-1` : url),
    ready: () => Promise.resolve(),
    disposed: 0,
    dispose: () => { access.disposed += 1 },
  }
  return access
}

function memoryStorage(): ConsentStorage & { saved: Map<string, string> } {
  const saved = new Map<string, string>()
  return { saved, getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => { saved.set(key, value) } }
}

function basemapRig(settings: () => Promise<unknown>, options: { storage?: ConsentStorage | null; tile?: (url: string) => TileSample | null } = {}) {
  const fetched: Array<{ url: string; credentials: RequestCredentials }> = []
  const accesses: Array<ReturnType<typeof fakeAccess>> = []
  const storage = options.storage === undefined ? memoryStorage() : options.storage
  const deps: PlaneBasemapDeps = {
    loadSettings: settings,
    fetchTile: async (url, credentials) => {
      fetched.push({ url, credentials })
      return (options.tile ?? mapTile)(url)
    },
    storage,
    ownOrigins: () => ['https://scan.example.org'],
    serverUrl: (path) => `https://scan.example.org${path}`,
    tileAccess: (config) => {
      const access = fakeAccess(config)
      accesses.push(access)
      return access
    },
  }
  const basemap = new PlaneBasemap(deps)
  let changes = 0
  basemap.onChange = () => { changes += 1 }
  return { basemap, fetched, accesses, storage, changes: () => changes }
}

test('the Scan server\'s own tiles: checked at the Place\'s origin with plain tiles, signed as the plane will ask for them, and no question about the provider', async () => {
  const rig = basemapRig(async () => ({ basemap: PROXIED }))
  const at = await rig.basemap.start(LONDON)
  assert.deepEqual(at, { state: 'ready', host: 'tiles.example.com', checked: true })
  const { x, y } = latLngToTile(LONDON.lat, LONDON.lng, 18)!
  assert.deepEqual(rig.fetched, [
    { url: `https://scan.example.org/map-tiles/18/${x}/${y}?token=tok-1`, credentials: 'include' },
    { url: `https://scan.example.org/map-tiles/18/${x + 1}/${y}?token=tok-1`, credentials: 'include' },
  ], 'the tile under the origin and the one beside it, never @2x')
  assert.equal(rig.basemap.tiles?.config.urlTemplate, 'https://scan.example.org/map-tiles/{z}/{x}/{y}{r}')
  assert.equal(rig.basemap.tiles?.access, rig.accesses[0])
  assert.equal(rig.accesses[0]!.disposed, 0, 'the access the plane will use is kept')
  assert.equal(rig.basemap.revocable, false)
  assert.deepEqual(planeBasemapActions(rig.basemap.status, rig.basemap.revocable), [], 'nothing to take back: the provider never sees this device')
  assert.equal((rig.storage as ReturnType<typeof memoryStorage>).saved.size, 0, 'nothing asked, nothing kept')
  assert.ok(rig.changes() >= 2)
  assert.equal(planeCreditText(rig.basemap.tiles!.config.attribution), 'Map: Example Maps')
  assert.equal(planeCreditText([{ text: 'A' }, { text: 'B' }]), 'Map: A · B')
  assert.equal(planeCreditText([]), '')
})

test('a third-party host is asked about once for the device, under the 2D maps\' own key; no, and a later Turn off, end its tiles', async () => {
  const rig = basemapRig(async () => ({ basemap: THIRD_PARTY }))
  assert.deepEqual(await rig.basemap.start(LONDON), { state: 'needs-consent', host: 'tiles.example.com' })
  // A length, not deepEqual with []: the assertion would narrow the list's type to never[] for the lines after it.
  assert.equal(rig.fetched.length, 0, 'nothing is fetched before the answer')
  assert.deepEqual(planeBasemapActions(rig.basemap.status, rig.basemap.revocable).map((a) => a.label), ['Show map', 'Keep blank'])
  const words = planeBasemapWords(rig.basemap.status)
  assert.equal(words.headline, 'Show map tiles from tiles.example.com?')
  assert.match(words.detail, /metric grid shows instead/)

  assert.deepEqual(await rig.basemap.allow(), { state: 'ready', host: 'tiles.example.com', checked: true })
  const saved = (rig.storage as ReturnType<typeof memoryStorage>).saved
  assert.deepEqual(JSON.parse(saved.get(BASEMAP_CONSENT_KEY)!), { host: 'tiles.example.com', allowed: true })
  const { x, y } = latLngToTile(LONDON.lat, LONDON.lng, 18)!
  assert.deepEqual(rig.fetched.map((f) => [f.url, f.credentials]), [
    [`https://tiles.example.com/18/${x}/${y}.png`, 'same-origin'],
    [`https://tiles.example.com/18/${x + 1}/${y}.png`, 'same-origin'],
  ], 'no cookie goes to a third-party host')
  assert.deepEqual(planeBasemapActions(rig.basemap.status, rig.basemap.revocable).map((a) => a.label), ['Turn off'])

  rig.basemap.decline()
  assert.deepEqual(rig.basemap.status, { state: 'declined', host: 'tiles.example.com' })
  assert.equal(rig.basemap.tiles, null)
  assert.equal(rig.accesses[0]!.disposed, 1)
  assert.deepEqual(JSON.parse(saved.get(BASEMAP_CONSENT_KEY)!), { host: 'tiles.example.com', allowed: false })
  assert.deepEqual(planeBasemapActions(rig.basemap.status, rig.basemap.revocable).map((a) => a.label), ['Show map'])
  assert.equal(planeBasemapWords(rig.basemap.status).headline, 'Map tiles are off on this device')

  // Another page on the device reads the same answer and asks nothing.
  const next = basemapRig(async () => ({ basemap: THIRD_PARTY }), { storage: rig.storage })
  assert.deepEqual(await next.basemap.start(LONDON), { state: 'declined', host: 'tiles.example.com' })
  assert.deepEqual(next.fetched, [])
})

test('storage that refuses the answer (a private window) does not ask again on the same page', async () => {
  const blocked: ConsentStorage = {
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
  }
  const rig = basemapRig(async () => ({ basemap: THIRD_PARTY }), { storage: blocked })
  assert.equal((await rig.basemap.start(LONDON)).state, 'needs-consent')
  assert.equal((await rig.basemap.allow()).state, 'ready', 'the yes is kept for the page')
  assert.equal((await rig.basemap.retry()).state, 'ready')
})

test('a no on another map ends the plane\'s tiles at once and holds in the next Place, also where storage keeps the earlier yes', async () => {
  const YES = { host: 'tiles.example.com', allowed: true }
  const NO = { host: 'tiles.example.com', allowed: false }
  for (const full of [false, true]) {
    const storage = memoryStorage()
    const rig = basemapRig(async () => ({ basemap: THIRD_PARTY }), { storage })
    await rig.basemap.start(LONDON)
    await rig.basemap.allow()
    if (full) storage.setItem = () => { throw new Error('full') }
    writeConsent(storage, BASEMAP_CONSENT_KEY, { host: 'other.example.com', allowed: false })
    assert.equal(rig.basemap.status.state, 'ready', 'a no to another host is not about this one')
    writeConsent(storage, BASEMAP_CONSENT_KEY, NO)
    assert.deepEqual(rig.basemap.status, { state: 'declined', host: 'tiles.example.com' })
    assert.equal(rig.basemap.tiles, null, 'the plane has no source to ask with')
    assert.equal(rig.accesses[0]!.disposed, 1)
    const asked = rig.fetched.length
    if (full) assert.deepEqual(JSON.parse(storage.saved.get(BASEMAP_CONSENT_KEY)!), YES, 'the no could not be saved over it')
    assert.equal((await rig.basemap.start(LONDON)).state, 'declined', 'another Place')
    assert.equal(rig.fetched.length, asked, 'and the host is asked for nothing more')
  }

  // A no that comes while the tiles are being checked: the check that then passes draws nothing.
  const storage = memoryStorage()
  storage.setItem(BASEMAP_CONSENT_KEY, JSON.stringify(YES))
  const rig = basemapRig(async () => ({ basemap: THIRD_PARTY }), {
    storage,
    tile: (url) => { writeConsent(storage, BASEMAP_CONSENT_KEY, NO); return mapTile(url) },
  })
  assert.equal((await rig.basemap.start(LONDON)).state, 'declined')
  assert.equal(rig.basemap.tiles, null)
})

test('a no given in another tab ends the plane\'s tiles too', async () => {
  const heard = new Set<(event: { key: string }) => void>()
  const page = globalThis as unknown as Record<string, unknown>
  page['addEventListener'] = (_type: string, listener: (event: { key: string }) => void) => heard.add(listener)
  page['removeEventListener'] = (_type: string, listener: (event: { key: string }) => void) => heard.delete(listener)
  try {
    const storage = memoryStorage()
    const rig = basemapRig(async () => ({ basemap: THIRD_PARTY }), { storage })
    await rig.basemap.start(LONDON)
    await rig.basemap.allow()
    storage.setItem(BASEMAP_CONSENT_KEY, JSON.stringify({ host: 'tiles.example.com', allowed: false }))
    for (const listener of heard) listener({ key: BASEMAP_CONSENT_KEY })
    assert.equal(rig.basemap.status.state, 'declined')
    assert.equal(rig.basemap.tiles, null)
    assert.equal(readConsent(storage, BASEMAP_CONSENT_KEY)?.allowed, false)
    rig.basemap.dispose()
    assert.equal(heard.size, 0)
  } finally {
    delete page['addEventListener']
    delete page['removeEventListener']
  }
})

test('a basemap that fails its check, or stops loading, is reported with its way back, and the access of a failed check is ended', async () => {
  const refused = basemapRig(async () => ({ basemap: PROXIED }), { tile: () => ({ ...mapTile('x'), status: 403 }) })
  const at = await refused.basemap.start(LONDON)
  assert.deepEqual(at, { state: 'provider-problem', host: 'tiles.example.com', problem: 'refused', httpStatus: 403, requiresKey: true })
  assert.equal(refused.basemap.tiles, null)
  assert.equal(refused.accesses[0]!.disposed, 1, 'no token is renewed for tiles nobody draws')
  assert.deepEqual(planeBasemapActions(refused.basemap.status, refused.basemap.revocable).map((a) => a.label), ['Check again'])

  const rig = basemapRig(async () => ({ basemap: PROXIED }))
  await rig.basemap.start(LONDON)
  rig.basemap.tileFailed()
  rig.basemap.tileFailed()
  assert.equal(rig.basemap.status.state, 'ready', 'two failures are not a stall')
  rig.basemap.tileFailed()
  assert.deepEqual(rig.basemap.status, { state: 'provider-problem', host: 'tiles.example.com', problem: 'stalled', requiresKey: true })
  assert.notEqual(rig.basemap.tiles, null, 'the tiles held still draw')
  rig.basemap.tileLoaded()
  assert.deepEqual(rig.basemap.status, { state: 'ready', host: 'tiles.example.com', checked: true }, 'a tile that loads clears it')
  rig.basemap.tileFailed()
  rig.basemap.tileFailed()
  assert.equal(rig.basemap.status.state, 'ready', 'the count starts again')
  rig.basemap.dispose()
  assert.equal(rig.accesses[0]!.disposed, 1)
  const before = rig.changes()
  rig.basemap.tileFailed()
  assert.equal(rig.changes(), before, 'a plane that is gone says nothing more')
})

test('no basemap, a setting that is not valid, or a server that does not answer: the grid, and words that say so', async () => {
  const none = basemapRig(async () => ({}))
  assert.deepEqual(await none.basemap.start(LONDON), { state: 'none' })
  assert.deepEqual(planeBasemapWords(none.basemap.status), { headline: 'No basemap configured', detail: 'A metric grid and a north arrow show instead.' })
  assert.deepEqual([none.fetched, none.accesses], [[], []])

  const invalid = basemapRig(async () => ({ basemap: { ...THIRD_PARTY, urlTemplate: 'http://tiles.example.com/{z}/{x}/{y}.png' } }))
  assert.equal((await invalid.basemap.start(LONDON)).state, 'misconfigured')
  assert.match(planeBasemapWords(invalid.basemap.status).detail, /A metric grid and a north arrow show instead\.$/)

  const silent = basemapRig(async () => { throw new Error('offline') })
  assert.deepEqual(await silent.basemap.start(LONDON), { state: 'unavailable' })
  assert.deepEqual(planeBasemapActions(silent.basemap.status, false).map((a) => a.label), ['Check again'])
  assert.match(planeBasemapWords(silent.basemap.status).detail, /metric grid/)
})

// ── Nudging a scan against the map ───────────────────────────────────────────────────────────────────────────

async function openNudge(env: ScanGeoClientEnv) {
  const reply = await fetchScanGeoPose('kitchen', 'scan-a', env)
  assert.ok(reply, 'the scan\'s place on Earth was read')
  const nudge = new MapNudge('scan-a')
  assert.equal(nudge.start(reply, ROOM, reply.placement, () => DAY), true)
  return { reply, nudge, start: { ...nudge.editor!.draft } }
}

test('a nudge moves the scan along the floor in true metres and turns it about its middle, on screen at once and not saved until Save', async () => {
  const { env, sent } = server({ world: worldOf() })
  const { reply, nudge, start } = await openNudge(env)
  assert.equal(nudge.open, true)
  assert.equal(nudge.changed(), false, 'nothing to save until it moves')
  assert.match(nudge.words.text, /Not anchored on the map yet/)

  const east = nudge.move(1, 0)!
  assert.ok(Math.abs(east[12]! - reply.placement[12]! - 1) < 1e-4 && Math.abs(east[14]! - reply.placement[14]!) < 1e-4, '1 m east is 1 m along the scene\'s x')
  const offset = groundOffsetM(start, nudge.editor!.draft)
  assert.ok(Math.abs(offset.east - 1) < 1e-6 && Math.abs(offset.north) < 1e-6)
  assert.equal(nudge.changed(), true)
  assert.deepEqual(nudge.words, { tone: '', text: 'Moved on the map. Not saved yet.' })
  assert.deepEqual(nudge.applied, east, 'what it put on the scan, to tell its own move from another')
  const north = nudge.move(0, 2)!
  assert.ok(Math.abs(north[14]! - east[14]! + 2) < 1e-4 && Math.abs(north[12]! - east[12]!) < 1e-4, '2 m north is 2 m along the scene\'s -z')

  const middle = nudge.editor!.centre()
  const turned = nudge.turn(5)!
  assert.ok(Math.abs(headingDifferenceDeg(nudge.editor!.draft.headingDeg, start.headingDeg + 5)) < 1e-9)
  assert.ok(groundDistanceM(middle, nudge.editor!.centre()) < 0.005, 'about the middle of its footprint')
  // The scan's -Z, where it faces, is turned 5 degrees clockwise seen from above, and stays level.
  const facing = Math.atan2(-turned[8]!, turned[10]!) / DEG
  assert.ok(Math.abs(headingDifferenceDeg(facing, 5)) < 0.01, `faces ${facing}°`)
  assert.ok(Math.abs(turned[9]!) < 1e-9 && Math.abs(turned[5]! - 1) < 1e-9, 'turned about the vertical only')
  assert.equal(sent.length, 0, 'nothing is sent before Save')

  const back = nudge.undo()!
  assert.ok(samePlacement(back, north), 'Undo takes back one step')
  const reverted = nudge.revert()!
  assert.ok(samePlacement(reverted, reply.placement), 'Revert puts it back where the server has it')
  assert.equal(nudge.changed(), false)
  assert.equal(nudge.words.text, 'Where the server has it.')
  assert.ok(samePlacement(nudge.undo(), north), 'and is one step to undo')
})

test('Save sends the map dialog\'s own body, { expectedRevision, anchor }, to the scan\'s geo-pose route; the scan goes where the server put it, and the dialog reads the same', async () => {
  const held = { world: worldOf() }
  const { env, sent, send } = server(held)
  const { reply, nudge, start } = await openNudge(env)
  nudge.move(1, 0)
  nudge.move(0, 2)
  const placed: number[][] = []
  const outcome = await nudge.save(send, (placement) => {
    placed.push(placement)
    // What the page does: scanPlacedOnMap (src/viewer/viewer.ts) hands the placement back to the plane's nudges.
    nudge.placed(placement)
  })
  assert.equal(outcome?.status, 'saved')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.url, '/worlds/kitchen/scans/scan-a/geo-pose?token=editor-token')
  const at = offsetOnGround(offsetOnGround(start, 1, 0), 0, 2)
  assert.deepEqual(sent[0]!.body, {
    expectedRevision: reply.revision,
    anchor: {
      datum: 'WGS84',
      lat: at.lat,
      lng: at.lng,
      height: null,
      headingDeg: start.headingDeg,
      accuracyM: start.accuracyM,
      headingAccuracyDeg: start.headingAccuracyDeg,
      source: 'map-click',
    },
  })
  const moved = groundOffsetM(start, at)
  assert.ok(Math.abs(moved.east - 1) < 1e-6 && Math.abs(moved.north - 2) < 1e-6, '1 m east and 2 m north of where it was')
  assert.ok(start.accuracyM >= 3.5 && start.headingAccuracyDeg >= 1, 'no better than a map click can claim')
  assert.equal(start.height, null, 'no height: the scan keeps its height in the scene')

  const onServer = held.world.scans[0]!.localToWorld
  assert.equal(placed.length, 1)
  assert.ok(samePlacement(placed[0], onServer), 'the scan is put where the server put it')
  assert.ok(Math.abs(onServer[12]! - reply.placement[12]! - 1) < 1e-4 && Math.abs(onServer[14]! - reply.placement[14]! + 2) < 1e-4)
  assert.ok(samePlacement(nudge.applied, onServer))
  assert.equal(nudge.open, true, 'the nudge goes on from the saved place')
  assert.equal(nudge.changed(), false)
  assert.deepEqual(nudge.words, { tone: 'ok', text: 'Saved. The scan is placed on the map.' })

  const dialog = await fetchScanGeoPose('kitchen', 'scan-a', env)
  assert.ok(dialog)
  assert.equal(dialog.revision, reply.revision + 1)
  assert.equal(dialog.anchorHeld, true)
  assert.ok(samePlacement(dialog.placement, onServer))
  const opened = GeoPlacementEditor.open(dialog, ROOM, () => DAY)
  assert.ok(opened.ok)
  assert.ok(groundDistanceM(opened.editor.draft, at) < 1e-9, 'the map dialog opens where the nudge saved it')
  assert.equal(opened.editor.unsaved(), false)
})

test('a nudge saved after someone else moved the scan shows theirs and keeps the person\'s one Undo away; a second Save puts it over theirs', async () => {
  const held = { world: worldOf() }
  const { env, sent, send } = server(held)
  const { reply, nudge } = await openNudge(env)
  nudge.move(3, 0)
  const mine = { ...nudge.editor!.draft }

  const other = GeoPlacementEditor.open(reply, ROOM, () => DAY)
  assert.ok(other.ok)
  other.editor.moveBy(0, -4)
  assert.equal((await send(reply.revision, anchorOfDraft(other.editor.draft))).status, 'saved')

  const placed: number[][] = []
  const lost = await nudge.save(send, (placement) => {
    placed.push(placement)
    nudge.placed(placement)
  })
  assert.equal(lost?.status, 'conflict')
  assert.equal(nudge.words.tone, 'warn')
  assert.match(nudge.words.text, /Someone else moved this scan first/)
  assert.ok(samePlacement(placed[0], held.world.scans[0]!.localToWorld), 'the scan is shown where the server has it now')
  assert.equal(nudge.open, true)
  assert.ok(nudge.undo(), 'one Undo')
  assert.ok(groundDistanceM(nudge.editor!.draft, mine) < 1e-9, 'brings the person\'s move back')
  assert.equal((await nudge.save(send, (placement) => nudge.placed(placement)))?.status, 'saved')
  assert.equal(sent.length, 3)
  assert.equal(sent[2]!.body.expectedRevision, reply.revision + 1, 'at the revision just read')
  assert.ok(groundDistanceM(sent[2]!.body.anchor, mine) < 1e-9)
})

test('a nudge starts only from where the server has the scan, ends when the scan is moved another way or the dialog saves another place, and sends nothing it cannot save', async () => {
  const { env, sent, send } = server({ world: worldOf() })
  const reply = await fetchScanGeoPose('kitchen', 'scan-a', env)
  assert.ok(reply)
  const shifted = [...reply.placement]
  shifted[12] = shifted[12]! + 0.5
  const nudge = new MapNudge('scan-a')
  assert.equal(nudge.start(reply, ROOM, shifted, () => DAY), false, 'a move in the 3D view that is not saved')
  assert.equal(nudge.open, false)
  assert.equal(nudge.words.text, 'This scan has a move that is not saved. Save or discard it first, then nudge it on the map.')
  assert.equal(nudge.start(reply, ROOM, null, () => DAY), false, 'a scan that is not drawn')

  assert.equal(nudge.start(reply, ROOM, reply.placement, () => DAY), true)
  assert.equal(await nudge.save(send, () => undefined), null, 'nothing moved, nothing sent')
  const moved = nudge.move(0.25, 0)!
  assert.equal(nudge.follow(moved), true, 'the placement it put there')
  assert.equal(nudge.follow(shifted), false, 'a gizmo drag, Discard, or an undo of the Edit panel')
  assert.equal(nudge.open, false)
  assert.match(nudge.words.text, /moved another way/)
  assert.equal(nudge.move(1, 0), null, 'a nudge that ended moves nothing')
  assert.equal(await nudge.save(send, () => undefined), null)

  assert.equal(nudge.start(reply, ROOM, reply.placement, () => DAY), true)
  nudge.move(1, 0)
  const elsewhere = [...reply.placement]
  elsewhere[14] = elsewhere[14]! - 3
  nudge.placed(elsewhere)
  assert.equal(nudge.open, false, 'its draft was made against what the server held before')
  assert.equal(nudge.words.text, 'Saved on the map. The nudge starts again from there.')

  assert.equal(nudge.start(reply, ROOM, reply.placement, () => DAY), true)
  nudge.move(300, 0)
  assert.equal(nudge.words.tone, 'warn')
  assert.match(nudge.words.text, /at most 250 m/)
  assert.equal(await nudge.save(send, () => undefined), null, 'too far from the origin: not sent')
  assert.equal(nudge.words.tone, 'error')
  assert.equal(sent.length, 0)
})

test('the dialog\'s editor takes the nudge\'s steps: a move in true metres as one step, changed only once moved, and Revert as one more step', async () => {
  const { env } = server({ world: worldOf() })
  const reply = await fetchScanGeoPose('kitchen', 'scan-a', env)
  assert.ok(reply)
  const opened = GeoPlacementEditor.open(reply, ROOM, () => DAY)
  assert.ok(opened.ok)
  const editor = opened.editor
  assert.equal(editor.unsaved(), true, 'no anchor holds the scan yet, so the dialog offers to save it as it is')
  assert.equal(editor.changed(), false, 'but it has not been moved')
  const start = { ...editor.draft }
  editor.moveBy(Number.NaN, 1)
  assert.equal(editor.canUndo(), false, 'a step that is not a number does nothing')
  editor.moveBy(-2, 0.5)
  const { east, north } = groundOffsetM(start, editor.draft)
  assert.ok(Math.abs(east + 2) < 1e-6 && Math.abs(north - 0.5) < 1e-6)
  assert.equal(editor.draft.source, 'map-click')
  assert.equal(editor.changed(), true)
  editor.revert()
  assert.equal(editor.changed(), false)
  assert.ok(groundDistanceM(editor.draft, start) < 1e-12)
  editor.undo()
  assert.equal(editor.changed(), true, 'Revert is one step to undo')
})

// ── The three.js plane, on images that are not fetched ───────────────────────────────────────────────────────

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Image requests the test answers by hand. */
function imageLoader() {
  const asked: Array<{ url: string; crossOrigin: string; cancelled: boolean; settled: boolean; resolve: (image: TexImageSource) => void; reject: (error: Error) => void }> = []
  const load = (url: string, crossOrigin: 'anonymous' | 'use-credentials'): TileImageLoad => {
    let resolve!: (image: TexImageSource) => void
    let reject!: (error: Error) => void
    const image = new Promise<TexImageSource>((yes, no) => { resolve = yes; reject = no })
    const entry = { url, crossOrigin, cancelled: false, settled: false, resolve, reject }
    asked.push(entry)
    return { image, cancel: () => { entry.cancelled = true } }
  }
  const pending = () => asked.filter((entry) => !entry.cancelled && !entry.settled)
  /** Answers every request on its way, and the ones those answers start, until none is left. */
  const answerAll = async (after: () => void = () => undefined) => {
    for (let round = 0; round < 100 && pending().length > 0; round++) {
      for (const entry of pending()) {
        entry.settled = true
        entry.resolve(PICTURE)
      }
      await settle()
      after()
    }
  }
  return { load, asked, pending, answerAll }
}

const PICTURE = { width: 256, height: 256 } as unknown as TexImageSource

function tileSource(retry = false) {
  const counts = { loaded: 0, failed: 0 }
  const source: MapPlaneTileSource = {
    url: (tile) => `https://tiles.example.com/${tile.z}/${tile.x}/${tile.y}.png`,
    crossOrigin: 'anonymous',
    maxZoom: 19,
    retry,
    loaded: () => { counts.loaded += 1 },
    failed: () => { counts.failed += 1 },
  }
  return { source, counts }
}

/** The editor's camera looking straight down from `heightM`, north at the top of the picture. */
function downView(heightM: number, x = 0, z = 0): MapPlaneView & { camera: THREE.PerspectiveCamera } {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 800)
  camera.position.set(x, heightM, z)
  camera.rotation.set(-Math.PI / 2, 0, 0)
  camera.updateMatrixWorld(true)
  return { camera, fovYDeg: 50, aspect: 1, heightPx: 800, farM: 800 }
}

const tilesOf = (plane: MapPlane) => plane.group.getObjectByName('Map tiles')!.children as Array<THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>

test('the plane is hidden until shown, 3 cm under the floor; with no basemap it is a grid and a north arrow, fetches nothing, and is never picked', () => {
  const loader = imageLoader()
  const plane = new MapPlane({ loadImage: loader.load })
  assert.equal(plane.group.position.y, -MAP_PLANE_DROP_M)
  assert.equal(plane.visible, false)
  plane.setSetup(setupOf(worldOf()))
  plane.update(downView(30), 0)
  assert.equal(plane.group.getObjectByName('Map metric grid'), undefined, 'nothing is drawn while it is hidden')
  plane.setVisible(true)
  plane.update(downView(30), 0)
  const grid = plane.group.getObjectByName('Map metric grid') as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>
  assert.ok(grid)
  assert.ok(plane.group.getObjectByName('Map north arrow'))
  // 30 m up: lines 10 m apart. The first meridian is 400 m west of the origin, the last 400 m east.
  const xs = grid.geometry.getAttribute('position').array as Float32Array
  assert.equal(xs.length, 2 * 81 * 2 * 3)
  assert.equal(loader.asked.length, 0)
  assert.equal(plane.drawingTiles, false, 'no credit is owed for a grid')

  const scene = new THREE.Scene()
  scene.add(plane.group)
  scene.updateMatrixWorld(true)
  const ray = new THREE.Raycaster(new THREE.Vector3(0.2, 10, 0.2), new THREE.Vector3(0, -1, 0))
  assert.deepEqual(ray.intersectObjects(scene.children, true), [], 'a pick goes through the plane to what is under it')
  const ordinary = new THREE.LineSegments(grid.geometry, new THREE.LineBasicMaterial())
  ordinary.position.y = -MAP_PLANE_DROP_M
  ordinary.updateMatrixWorld(true)
  assert.ok(ray.intersectObject(ordinary).length > 0, 'where the same lines, pickable, would be hit')

  plane.setOpacity(0.4)
  assert.ok(Math.abs(grid.material.opacity - 0.4 * 0.45) < 1e-9)
  plane.dispose()
  assert.equal(plane.group.parent, null)
})

test('the desktop editor darkens tiles that come as pictures, and leaves the street map, drawn dark already, as it is', async () => {
  const counters = { tileLoaded: () => undefined, tileFailed: () => undefined }
  const colourOf = async (kind: 'raster' | 'vector', desk: boolean) => {
    const config = { ...(kind === 'vector' ? { ...PROXIED, requiresKey: false } : THIRD_PARTY), kind } as unknown as BasemapConfig
    const source = sourceOf({ config, access: fakeAccess(config) }, counters, desk)
    const plane = new MapPlane({ loadImage: () => ({ image: Promise.resolve(PICTURE), cancel: () => undefined }) })
    plane.setSetup(setupOf(worldOf()))
    plane.setVisible(true)
    plane.setSource(source.draw ? { ...source, draw: async () => PICTURE } : source)
    plane.update(downView(120), 0)
    await settle()
    return tilesOf(plane)[0]!.material.color.getHex()
  }
  assert.equal(await colourOf('raster', true), 0x6a7280)
  assert.equal(await colourOf('vector', true), 0xffffff, 'its roads stay as far from the land as its palette puts them')
  assert.equal(await colourOf('raster', false), 0xffffff, 'the headset editor shows them as they are')
})

test('with no basemap the desktop editor\'s map draws no second metre grid, only the north arrow, and stays off after Clear location', () => {
  const frame = (desk: boolean, world: WorldProject) => {
    const scene = new THREE.Scene()
    const renderer = { capabilities: { getMaxAnisotropy: () => 1 }, domElement: { parentElement: null, clientHeight: 600 } } as unknown as THREE.WebGLRenderer
    const camera = downView(30).camera
    const editor = createEditorMapPlane({
      scene: () => scene, world: () => world, camera: () => camera, renderer: () => renderer, selectedScanId: () => null, scanRoot: () => null,
      nudged: () => undefined, placed: () => undefined, worldSlug: () => world.shareSlug, env: () => ({}) as ScanGeoClientEnv, footprintOf: () => [], desk,
    }, { getElementById: () => null } as unknown as Document)
    editor.frame()
    return { on: editor.toggle().on, grid: !!scene.getObjectByName('Map metric grid'), arrow: !!scene.getObjectByName('Map north arrow') }
  }
  // Floor has the desktop editor's metre grid, and turning Floor off leaves none.
  assert.deepEqual(frame(true, worldOf({ bearingDeg: null })), { on: true, grid: false, arrow: true })
  assert.deepEqual(frame(false, worldOf()), { on: true, grid: true, arrow: true }, 'another view has the plane\'s own')
  const cleared = worldOf()
  cleared.originGeoPose = georeferenceOriginAsGeoPose(cleared.georeference!)
  cleared.georeference = null
  assert.equal(frame(true, cleared).on, false)

  assert.equal(planeBasemapWords({ state: 'none' }, false).detail, 'A north arrow shows instead.')
  assert.match(planeBasemapWords({ state: 'needs-consent', host: 'tiles.example.com' }, false).detail, /Say no and a north arrow shows instead\.$/)
})

test('tiles: one textured quad per tile the view shows, at its exact corners, asked for four at a time, nearest first', async () => {
  const loader = imageLoader()
  const plane = new MapPlane({ loadImage: loader.load })
  const setup = setupOf(worldOf())
  plane.setSetup(setup)
  plane.setVisible(true)
  const { source, counts } = tileSource()
  plane.setSource(source)
  const view = downView(120)
  plane.update(view, 0)
  const selected = [...plane.selected]
  assert.ok(selected.length > MAP_PLANE_CONCURRENT_TILES, `${selected.length} tiles in view`)
  const under = latLngToTile(LONDON.lat, LONDON.lng, 19)!
  assert.deepEqual(selected[0], under)
  assert.equal(loader.asked.length, 4, 'four at a time')
  assert.equal(loader.asked[0]!.url, `https://tiles.example.com/19/${under.x}/${under.y}.png`, 'the nearest first')
  assert.equal(loader.asked[0]!.crossOrigin, 'anonymous')
  assert.equal(plane.drawingTiles, false)

  loader.asked[0]!.settled = true
  loader.asked[0]!.resolve(PICTURE)
  await settle()
  assert.equal(counts.loaded, 1)
  assert.equal(loader.asked.length, 5, 'the next goes when one comes back')
  const mesh = plane.group.getObjectByName(`Map tile 19/${under.x}/${under.y}`) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  assert.ok(mesh)
  const quad = tileQuad(under, setup.frame)
  const drawn = [...(mesh.geometry.getAttribute('position').array as Float32Array)]
  drawn.forEach((v, i) => assert.ok(Math.abs(v - quad.positions[i]!) < 1e-4, `coordinate ${i}`))
  assert.deepEqual(Array.from(mesh.geometry.getIndex()!.array), [...TILE_QUAD_INDEX])
  assert.equal(mesh.material.map?.image, PICTURE)
  assert.equal(mesh.material.map?.colorSpace, THREE.SRGBColorSpace)
  assert.equal(mesh.material.toneMapped, false)
  assert.equal(mesh.material.opacity, MAP_PLANE_DEFAULT_OPACITY)
  assert.equal(mesh.material.transparent, true)
  assert.equal(plane.drawingTiles, true, 'the credit is owed from now on')

  plane.setOpacity(1)
  assert.equal(mesh.material.transparent, false, 'a plane at full opacity is drawn opaque')
  await loader.answerAll()
  assert.equal(tilesOf(plane).length, selected.length)
  assert.ok(tilesOf(plane).every((tile) => tile.visible))
})

test('the textures held never pass 64 however far the view goes, and each one let go gives its GPU memory back', async () => {
  const loader = imageLoader()
  const plane = new MapPlane({ loadImage: loader.load })
  plane.setSetup(setupOf(worldOf()))
  plane.setVisible(true)
  plane.setSource(tileSource().source)
  const seen = new Map<THREE.Texture, { texture: boolean; geometry: boolean; material: boolean }>()
  const watch = () => {
    const held = tilesOf(plane)
    assert.ok(held.length <= MAP_PLANE_MAX_TILES, `${held.length} textures held`)
    for (const mesh of held) {
      const texture = mesh.material.map!
      if (seen.has(texture)) continue
      const freed = { texture: false, geometry: false, material: false }
      seen.set(texture, freed)
      texture.addEventListener('dispose', () => { freed.texture = true })
      mesh.geometry.addEventListener('dispose', () => { freed.geometry = true })
      mesh.material.addEventListener('dispose', () => { freed.material = true })
    }
  }
  const view = downView(120)
  let now = 0
  for (const x of [-300, -200, -100, 0, 100, 200, 300]) {
    for (const z of [-300, -200, -100, 0, 100, 200, 300]) {
      view.camera.position.set(x, 120, z)
      view.camera.updateMatrixWorld(true)
      plane.update(view, (now += 16))
      plane.update(view, (now += SELECT_SETTLE_MS + 50))
      await loader.answerAll(() => plane.update(view, (now += 16)))
      watch()
    }
  }
  const held = new Set(tilesOf(plane).map((mesh) => mesh.material.map!))
  assert.ok(seen.size > 2 * MAP_PLANE_MAX_TILES, `${seen.size} tiles were drawn over the flight`)
  for (const [texture, freed] of seen) {
    if (held.has(texture)) assert.deepEqual(freed, { texture: false, geometry: false, material: false })
    else assert.deepEqual(freed, { texture: true, geometry: true, material: true }, 'a tile let go frees its texture, geometry and material')
  }
  plane.setSetup(null)
  assert.equal(tilesOf(plane).length, 0, 'a new Place lets every tile go')
  for (const freed of seen.values()) assert.equal(freed.texture, true)
})

test('a new basemap, or the plane hidden, stops what is on its way, and an image that arrives late makes no texture', async () => {
  const loader = imageLoader()
  const plane = new MapPlane({ loadImage: loader.load })
  plane.setSetup(setupOf(worldOf()))
  plane.setVisible(true)
  plane.setSource(tileSource().source)
  const view = downView(120)
  plane.update(view, 0)
  const first = [...loader.asked]
  assert.equal(first.length, 4)
  plane.setSource(tileSource().source)
  assert.ok(first.every((entry) => entry.cancelled), 'every request for the old basemap is stopped')
  first[0]!.resolve(PICTURE)
  await settle()
  assert.equal(tilesOf(plane).length, 0, 'its late image makes no texture')

  plane.update(view, 16)
  const second = loader.asked.slice(4)
  assert.equal(second.length, 4, 'chosen again at once for the new basemap')
  plane.setVisible(false)
  assert.ok(second.every((entry) => entry.cancelled), 'hidden, nothing is fetched')
  plane.update(view, 32)
  assert.equal(loader.asked.length, 8)
})

test('a failed tile of the Scan server\'s own route is asked for once more after the 2D maps\' delay, and counted only if that fails too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const loader = imageLoader()
  const plane = new MapPlane({ loadImage: loader.load })
  plane.setSetup(setupOf(worldOf()))
  plane.setVisible(true)
  const { source, counts } = tileSource(true)
  plane.setSource(source)
  plane.update(downView(120), 0)
  const url = loader.asked[0]!.url
  loader.asked[0]!.settled = true
  loader.asked[0]!.reject(new Error('busy'))
  await settle()
  assert.equal(counts.failed, 0, 'not counted yet')
  const again = () => loader.asked.filter((entry) => entry.url === url).length
  t.mock.timers.tick(2_999)
  await settle()
  // Four are in flight, so the retry waits first in line for the next free place.
  const next = loader.pending()[0]!
  next.settled = true
  next.resolve(PICTURE)
  await settle()
  assert.equal(again(), 1, 'not before 3 s')
  t.mock.timers.tick(1)
  await settle()
  const another = loader.pending()[0]!
  another.settled = true
  another.resolve(PICTURE)
  await settle()
  assert.equal(again(), 2, 'asked once more')
  const retry = loader.asked.filter((entry) => entry.url === url)[1]!
  retry.settled = true
  retry.reject(new Error('busy'))
  await settle()
  assert.equal(counts.failed, 1, 'then counted')
  t.mock.timers.tick(10_000)
  await settle()
  assert.equal(again(), 2, 'and never asked for a third time')
  plane.dispose()
})
