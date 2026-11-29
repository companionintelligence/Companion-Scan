/**
 * A georeference's height and its datum (docs/adr/0015-scene-convention-and-georeference.md, decision 9; src/world/georef.ts).
 *
 * What is pinned:
 *
 *  - a height is optional, and a record stored before the orthometric datum existed (with no height, or an ellipsoidal one) is
 *    read as it was;
 *  - a height names one datum and is written in that datum's one place: `origin.altitudeM` (WGS-84 ellipsoid) or
 *    `orthometricHeight` with a geoid model. Both, neither, or a mismatch is refused;
 *  - the ranges, and what can be a geoid model's name;
 *  - an orthometric height is never read as an ellipsoidal one: not by `ellipsoidalHeightM`, the world's origin GeoPose, the
 *    export block or the GeoPose export, each of which says whether an ellipsoidal height exists;
 *  - the whole-Place glTF carries the height and its datum;
 *  - the route stores a geoid height as sent and refuses a mixed one.
 *
 * Run: node --test tests/unit/server/georef_height.test.ts
 */
import { test } from 'node:test'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { composeWorldExport } from '../../../server/world_export.ts'
import { applyGeoreferenceWrite } from '../../../server/world/georef_write.ts'
import { applyPlaceGeoreference, placeSceneScan, type PlacementHost, type ScanPlacementFacts } from '../../../server/world/world_origin.ts'
import { twoPointToProjectTransform } from '../../../src/world/geo.ts'
import {
  buildGeoreference,
  ellipsoidalHeightM,
  GEOID_MODEL_MAX_LENGTH,
  georeferenceBlock,
  georeferenceHeight,
  georeferenceOriginAsGeoPose,
  isGeoidModelName,
  readStoredGeoreference,
  toGeoPoseBasicQuaternion,
  validateGeoreference,
} from '../../../src/world/georef.ts'
import type { Project, ProjectGeoreference, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { assert, assertEquals } from './assert.ts'

const NOW = Date.parse('2026-11-27T12:00:00.000Z')

/** A record as a build before the orthometric datum stored one with no height. */
const NO_HEIGHT: ProjectGeoreference = {
  origin: { lat: 51.5007, lng: -0.1246, altitudeM: null, accuracyM: 3.5 },
  heightDatum: 'unknown',
  bearingDeg: 30,
  bearingAccuracyDeg: 1,
  convention: 2,
  datum: 'WGS84',
  source: 'map-click',
  registeredAt: '2026-11-17T10:00:00.000Z',
  confirmedAt: '2026-11-17T10:00:00.000Z',
  anchorRef: null,
}
const ELLIPSOIDAL: ProjectGeoreference = { ...NO_HEIGHT, origin: { ...NO_HEIGHT.origin, altitudeM: 57.25 }, heightDatum: 'ellipsoid' }
const ORTHOMETRIC: ProjectGeoreference = { ...NO_HEIGHT, heightDatum: 'orthometric', orthometricHeight: { heightM: 11.4, geoidModel: 'EGM2008' } }

const errorsOf = (value: unknown): string[] => {
  const check = validateGeoreference(value, { now: NOW })
  assert(!check.ok, `the record should have been refused: ${JSON.stringify(value)}`)
  return check.errors
}

test('a record with no height, an ellipsoidal one or a geoid one is stored as it is, and a stored one is read the same', () => {
  for (const record of [NO_HEIGHT, ELLIPSOIDAL, ORTHOMETRIC]) {
    const json: unknown = JSON.parse(JSON.stringify(record))
    const written = validateGeoreference(json, { now: NOW })
    assert(written.ok, written.ok ? '' : written.errors.join('; '))
    assertEquals(written.georeference, record)
    const read = readStoredGeoreference(json)
    assert(read.ok)
    assertEquals(read.georeference, record)
  }
  // The copy is the record's own: nothing the input holds can change what was stored.
  const input = JSON.parse(JSON.stringify(ORTHOMETRIC)) as ProjectGeoreference
  const check = validateGeoreference(input, { now: NOW })
  assert(check.ok)
  input.orthometricHeight!.heightM = 999
  assertEquals(check.georeference.orthometricHeight, { heightM: 11.4, geoidModel: 'EGM2008' })
})

test('a height is never mixed: the datum names the one place the height is written, and no other holds one', () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ['a geoid height under the ellipsoid datum', { ...ORTHOMETRIC, heightDatum: 'ellipsoid' }, /only for georeference\.heightDatum 'orthometric'/],
    ['a geoid height with no datum', { ...ORTHOMETRIC, heightDatum: 'unknown' }, /only for georeference\.heightDatum 'orthometric'/],
    ['both heights, said to be orthometric', { ...ORTHOMETRIC, origin: ELLIPSOIDAL.origin }, /origin\.altitudeM is a height above the ellipsoid/],
    ['both heights, said to be ellipsoidal', { ...ORTHOMETRIC, origin: ELLIPSOIDAL.origin, heightDatum: 'ellipsoid' }, /only for georeference\.heightDatum 'orthometric'/],
    ['an ellipsoidal number said to be orthometric', { ...ELLIPSOIDAL, heightDatum: 'orthometric' }, /needs georeference\.orthometricHeight/],
    ['orthometric with no height', { ...NO_HEIGHT, heightDatum: 'orthometric' }, /needs georeference\.orthometricHeight/],
    ['a number with no datum', { ...ELLIPSOIDAL, heightDatum: 'unknown' }, /a height with no datum is not stored/],
    ['ellipsoid with no number', { ...NO_HEIGHT, heightDatum: 'ellipsoid' }, /no height needs georeference\.heightDatum 'unknown'/],
    ['a datum nobody knows', { ...NO_HEIGHT, heightDatum: 'msl' }, /must be 'ellipsoid', 'orthometric' or 'unknown'/],
    ['a null geoid height', { ...NO_HEIGHT, orthometricHeight: null }, /must be an object with heightM and geoidModel/],
    ['a bare number', { ...NO_HEIGHT, heightDatum: 'orthometric', orthometricHeight: 11 }, /must be an object with heightM and geoidModel/],
    ['an unknown field', { ...ORTHOMETRIC, orthometricHeight: { ...ORTHOMETRIC.orthometricHeight, accuracyM: 1 } }, /orthometricHeight\.accuracyM is not a field/],
    ['no geoid model', { ...ORTHOMETRIC, orthometricHeight: { heightM: 11 } }, /geoidModel must name a geoid model/],
    ['no height value', { ...ORTHOMETRIC, orthometricHeight: { geoidModel: 'EGM96' } }, /heightM must be a height/],
  ]
  for (const [what, value, expected] of cases) {
    const errors = errorsOf(value)
    assert(errors.some((message) => expected.test(message)), `${what}: ${errors.join(' | ')}`)
  }
})

test('both heights are validated against the same range, at its edges', () => {
  const ellipsoidal = (altitudeM: unknown) => ({ ...ELLIPSOIDAL, origin: { ...ELLIPSOIDAL.origin, altitudeM } })
  const orthometric = (heightM: unknown) => ({ ...ORTHOMETRIC, orthometricHeight: { heightM, geoidModel: 'EGM96' } })
  for (const make of [ellipsoidal, orthometric]) {
    for (const good of [-1000, -430, 0, 8849, 850000]) assert(validateGeoreference(make(good), { now: NOW }).ok, String(good))
    for (const bad of [-1000.001, 850000.001, Number.NaN, Number.POSITIVE_INFINITY, '12']) errorsOf(make(bad))
  }
})

test('a geoid model is named with its year or version: sea level, an ellipsoid and a blank name no geoid', () => {
  // A frame named beside a model is the model's name still: "WGS 84 EGM96" is how EGM96 is often written.
  for (const good of ['EGM96', 'EGM2008', 'GEOID18', 'OSGM15', 'AUSGeoid2020', 'CGG2013a', 'NAVD88 (GEOID18)', 'EGM08-REDNAP', 'WGS 84 EGM96', 'WGS84 EGM2008 geoid', 'NAD83(2011) GEOID18', 'ETRS89 EVRF2007']) {
    assert(isGeoidModelName(good), good)
  }
  // Realisations and spellings of ellipsoidal frames: a height "above" one is ellipsoidal.
  for (const frame of ['NAD83(2011)', 'NAD83 (CSRS)', 'WGS 1984', 'GRS 1980', 'WGS 84 (G1762)', 'IGS14', 'IGb14', 'ETRF2000', 'HAE 84', 'EPSG 4979', 'EPSG4326', 'EPSG:4979', 'WGS84 geoid', 'World Geodetic System 1984', 'Ellipsoid 1984']) {
    assertEquals(isGeoidModelName(frame), false, frame)
  }
  for (const bad of ['', ' ', 'MSL', 'mean sea level', 'geoid', 'unknown', 'WGS84', 'WGS 84', 'wgs-84 ellipsoid', 'GRS80', 'ITRF2014', 'NAD83', 'ETRS89', '2008', ' EGM96', 'EGM96 ', 'EGM96\n', '<b>1</b>', `E${'1'.repeat(GEOID_MODEL_MAX_LENGTH)}`, 96, null, undefined]) {
    assertEquals(isGeoidModelName(bad), false, JSON.stringify(bad))
  }
})

test('only an ellipsoidal height is ever an ellipsoidal height', () => {
  assertEquals(ellipsoidalHeightM(ELLIPSOIDAL), 57.25)
  assertEquals(ellipsoidalHeightM(ORTHOMETRIC), null)
  assertEquals(ellipsoidalHeightM(NO_HEIGHT), null)
  assertEquals(georeferenceHeight(ELLIPSOIDAL), { datum: 'ellipsoid', heightM: 57.25 })
  assertEquals(georeferenceHeight(ORTHOMETRIC), { datum: 'orthometric', heightM: 11.4, geoidModel: 'EGM2008' })
  assertEquals(georeferenceHeight(NO_HEIGHT), null)
  // A number whose datum the record does not name is not a height.
  assertEquals(georeferenceHeight({ ...ELLIPSOIDAL, heightDatum: 'unknown' }), null)

  assertEquals(georeferenceOriginAsGeoPose(ELLIPSOIDAL).altitudeM, 57.25)
  assertEquals(georeferenceOriginAsGeoPose(ORTHOMETRIC).altitudeM, null, 'a GeoPose cannot name a datum, so it takes no geoid height')

  for (const [record, h, hSource] of [[ELLIPSOIDAL, 57.25, 'ellipsoid'], [ORTHOMETRIC, 0, 'nominal'], [NO_HEIGHT, 0, 'nominal']] as const) {
    const pose = toGeoPoseBasicQuaternion(record)
    assertEquals([pose.geopose.position.h, pose.meta.hSource], [h, hSource])
  }
})

test('the export block says which height there is, with its datum, and null is explicit', () => {
  const of = (record: ProjectGeoreference) => {
    const block = georeferenceBlock(record, 2)!
    assert(block.convention.includes('WGS-84 ellipsoid') && block.convention.includes('not an ellipsoidal height'), block.convention)
    return [block.origin.altitudeM, block.heightDatum, block.orthometricHeight]
  }
  assertEquals(of(ELLIPSOIDAL), [57.25, 'ellipsoid', null])
  assertEquals(of(ORTHOMETRIC), [null, 'orthometric', { heightM: 11.4, geoidModel: 'EGM2008' }])
  assertEquals(of(NO_HEIGHT), [null, 'unknown', null])
})

/** The two heights at values no floor has, so that a placement that read one would show it. */
const HEIGHT_VARIANTS: ProjectGeoreference[] = [
  NO_HEIGHT,
  { ...ELLIPSOIDAL, origin: { ...ELLIPSOIDAL.origin, altitudeM: 800000 } },
  { ...ORTHOMETRIC, orthometricHeight: { heightM: -999, geoidModel: 'EGM2008' } },
]

const CALIBRATED: ScanPlacementFacts = {
  geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
  projectTransform: twoPointToProjectTransform({ x: 1.5, y: -1.2, z: -0.4 }, { x: 3.1, y: -1.2, z: 1.9 }),
  calibrationMethod: 'two-point-ground',
  geoSession: null,
}

/** A scan with no calibration, with a fix a few metres from the origin and a session bearing: placed by GPS and compass. */
const BY_GPS: ScanPlacementFacts = {
  geoPose: { lat: 51.50085, lng: -0.1244, altitudeM: 12.5, bearing: null, accuracyM: 6, fixedAt: '2026-11-17T10:00:12.000Z' },
  projectTransform: null,
  calibrationMethod: undefined,
  geoSession: {
    v: 1,
    startedAt: '2026-11-17T10:00:00.000Z',
    fix: { offsetS: 12, sessionX: 4, sessionZ: -3 },
    bearing: { deg: 200, spreadDeg: 6, sigmaDeg: 15, samples: 30, spanS: 9, source: 'android-absolute' },
    declination: { deg: 1.2, model: 'WMM2025', year: 2026.88 },
  },
}

test('no height places a scan: a calibrated scan and a GPS one get the same matrix with each', () => {
  const place = (record: ProjectGeoreference, scan: ScanPlacementFacts) => placeSceneScan(scan, {
    convention: 'scene',
    georeference: record,
    georefVersion: 1,
    frameMethod: 'two-point-ground',
    worldOrigin: georeferenceOriginAsGeoPose(record),
    maxRadiusM: 250,
  }, 0)
  for (const [scan, source] of [[CALIBRATED, 'georeference'], [BY_GPS, 'gps-compass']] as const) {
    const without = place(NO_HEIGHT, scan)
    assertEquals(without.source, source)
    for (const record of HEIGHT_VARIANTS) {
      const placed = place(record, scan)
      assertEquals([placed.matrix, placed.uncertaintyM], [without.matrix, without.uncertaintyM], `${source} ${record.heightDatum}`)
    }
  }
})

test('a new version that changes only the height moves no scan and flags none', () => {
  const row = (name: string): ScanManifest => ({
    scanId: `scan-${name}`, projectId: 'proj-1', sessionId: null, filename: `${name}.glb`, name, glbUrl: `/scans/${name}.glb`,
    geoPose: CALIBRATED.geoPose, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], accuracyM: null, geoDistanceM: null,
    capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready',
  })
  const scans: Record<string, ScanPlacementFacts> = { 'calibrated.glb': CALIBRATED, 'gps.glb': BY_GPS }
  const host: PlacementHost = {
    maxRadiusM: 250,
    metaFor: (filename) => ({ filename, projectTransform: scans[filename]!.projectTransform, calibrationMethod: scans[filename]!.calibrationMethod, geoSession: scans[filename]!.geoSession }),
    geoPoseFor: (meta) => scans[meta['filename'] as string]!.geoPose,
    matrixFor: (value) => (Array.isArray(value) ? value as number[] : null),
  }
  const world = {
    worldId: 'world-height', originGeoPose: null, localFrame: { type: 'ENU_Y_UP', origin: CALIBRATED.geoPose, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    scans: [row('calibrated'), row('gps')], things: [], thingObservations: [], editPatches: [],
  } as unknown as WorldProject
  const apply = (record: ProjectGeoreference, version: number) =>
    applyPlaceGeoreference(world, { georeference: record, georefVersion: version, frameMethod: 'two-point-ground' }, host)

  apply(NO_HEIGHT, 1)
  const placed = world.scans.map((scan) => [scan.localToWorld, scan.placementSource])
  assertEquals(placed.map(([, source]) => source), ['georeference', 'gps-compass'])
  HEIGHT_VARIANTS.forEach((record, index) => {
    assertEquals(apply(record, index + 2), true)
    assertEquals(world.georefVersion, index + 2)
    assertEquals(world.scans.map((scan) => [scan.localToWorld, scan.placementSource]), placed, record.heightDatum)
    assertEquals(world.scans.map((scan) => scan.placementStale), [undefined, undefined])
  })
})

test('buildGeoreference takes one height or the other, and both is a record the validator refuses', () => {
  const input = { lat: 51.5, lng: -0.12, originAccuracyM: 3.5, bearingDeg: 10, bearingAccuracyDeg: 1, source: 'map-click' as const, anchorRef: null, now: new Date(NOW), confirmed: false }
  const geoid = buildGeoreference({ ...input, orthometricHeight: { heightM: 4, geoidModel: 'EGM96' } })
  assertEquals([geoid.heightDatum, geoid.origin.altitudeM, geoid.orthometricHeight], ['orthometric', null, { heightM: 4, geoidModel: 'EGM96' }])
  assert(validateGeoreference(geoid, { now: NOW }).ok)
  errorsOf(buildGeoreference({ ...input, altitudeM: 50, orthometricHeight: { heightM: 4, geoidModel: 'EGM96' } }))
})

test('the write stores a geoid height as sent, and refuses a mixed one with the Place left as it was', () => {
  const place = { projectId: 'proj-1', name: 'Room', createdAt: 1, updatedAt: 1, floors: [] } as unknown as Project
  const mixed = applyGeoreferenceWrite([place], 'proj-1', { georeference: { ...ORTHOMETRIC, heightDatum: 'ellipsoid' }, expectedVersion: 0 }, NOW)
  assertEquals([mixed.result.status, mixed.save, place.georeference], [400, false, undefined])
  const stored = applyGeoreferenceWrite([place], 'proj-1', { georeference: ORTHOMETRIC, expectedVersion: 0 }, NOW)
  assertEquals([stored.result.status, stored.save], [200, true])
  assertEquals(place.georeference, ORTHOMETRIC)
  // A change of the height alone is a new version of the record.
  const changed = applyGeoreferenceWrite([place], 'proj-1', { georeference: ELLIPSOIDAL, expectedVersion: 1 }, NOW)
  assertEquals([changed.result.status, place.georefVersion], [200, 2])
  assertEquals(place.georeference, ELLIPSOIDAL)
})

test('the whole-Place glTF carries the height with its datum, and its GeoPose says whether there is an ellipsoidal one', async () => {
  const world = (georeference: ProjectGeoreference): WorldProject => ({
    worldId: 'world-height',
    name: 'Height',
    shareSlug: 'height',
    projectId: 'proj-1',
    originGeoPose: georeferenceOriginAsGeoPose(georeference),
    localFrame: { type: 'ENU_Y_UP', origin: georeferenceOriginAsGeoPose(georeference), units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    georeference,
    georefVersion: 1,
    scans: [],
    things: [],
    thingObservations: [],
    members: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
  })
  const extrasOf = async (record: ProjectGeoreference) => {
    const { bytes } = await composeWorldExport(world(record), new Map(), { includeGeoPose: true })
    const document = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(bytes)
    return document.getRoot().listScenes()[0]!.getExtras() as {
      georeference: { origin: { altitudeM: number | null }; heightDatum: string; orthometricHeight: unknown }
      geopose: { geopose: { position: { h: number } }; meta: { hSource: string } }
    }
  }
  const geoid = await extrasOf(ORTHOMETRIC)
  assertEquals([geoid.georeference.origin.altitudeM, geoid.georeference.heightDatum], [null, 'orthometric'])
  assertEquals(geoid.georeference.orthometricHeight, { heightM: 11.4, geoidModel: 'EGM2008' })
  assertEquals([geoid.geopose.geopose.position.h, geoid.geopose.meta.hSource], [0, 'nominal'])

  const ellipsoid = await extrasOf(ELLIPSOIDAL)
  assertEquals([ellipsoid.georeference.origin.altitudeM, ellipsoid.georeference.heightDatum, ellipsoid.georeference.orthometricHeight], [57.25, 'ellipsoid', null])
  assertEquals([ellipsoid.geopose.geopose.position.h, ellipsoid.geopose.meta.hSource], [57.25, 'ellipsoid'])
})
