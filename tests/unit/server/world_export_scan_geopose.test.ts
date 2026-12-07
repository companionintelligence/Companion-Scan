/**
 * Each scan's pose on Earth in a whole-Place export (G4): `composeWorldExport` (server/world_export.ts) writes a scan node's
 * `geopose` beside the scene's when `includeGeoPose` asks, from `scanEarthPose` and `toScanGeoPose` (src/world/scan-geo.ts), and
 * writes none for a scan with no pose on Earth, or when it is not asked.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { composeWorldExport, readScanGlb } from '../../../server/world_export.ts'
import { sceneYawForBearingDeg } from '../../../src/world/enu.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import { toGeoPoseBasicQuaternion } from '../../../src/world/georef.ts'
import type { ProjectGeoreference, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const io = () => new NodeIO().registerExtensions(ALL_EXTENSIONS)

async function triangleGlb(name: string): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const acc = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)
  const prim = doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES).setAttribute('POSITION', acc)
  doc.createScene(name).addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)))
  return io().writeBinary(doc)
}

const GEOREFERENCE = {
  origin: { lat: 51.5007, lng: -0.1246, altitudeM: 11, accuracyM: 3.5 },
  heightDatum: 'ellipsoid',
  bearingDeg: 30,
  bearingAccuracyDeg: 1,
  convention: 2,
  datum: 'WGS84',
  source: 'map-click',
  registeredAt: '2026-11-17T10:00:00.000Z',
  confirmedAt: '2026-11-17T10:00:00.000Z',
  anchorRef: null,
} as ProjectGeoreference

function scan(scanId: string, name: string, localToWorld: number[], extra: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId, name, filename: `${name}.glb`, localToWorld, projectId: 'proj-1', sessionId: null, glbUrl: `/scans/${name}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, accuracyM: null, geoDistanceM: null,
    capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready', ...extra,
  }
}

function world(): WorldProject {
  const origin = { lat: 51.5007, lng: -0.1246, altitudeM: 11, bearing: null, accuracyM: 3.5 }
  const placeFrame = composeYUpTransform({ x: 0, y: 0, z: 0 }, sceneYawForBearingDeg(30), 1)
  return {
    worldId: 'world-1', name: 'Kitchen', shareSlug: 'kitchen', projectId: 'proj-1', originGeoPose: origin,
    localFrame: { type: 'ENU_Y_UP', origin, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    georeference: GEOREFERENCE, georefVersion: 2,
    scans: [
      scan('scan-a', 'calibrated', placeFrame, { calibratedLocalToWorld: placeFrame, placementSource: 'georeference', placementUncertaintyM: 3.5 }),
      scan('scan-b', 'grid', composeYUpTransform({ x: 3, y: 0, z: 0 }, 0, 1), { placementSource: 'grid', placementUncertaintyM: null }),
    ],
    things: [], thingObservations: [], members: [], jobs: [], editPatches: [],
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  }
}

async function nodeExtras(includeGeoPose: boolean): Promise<Map<string, Record<string, unknown>>> {
  const glbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('a'))],
    ['scan-b', await readScanGlb(await triangleGlb('b'))],
  ])
  const result = await composeWorldExport(world(), glbs, { exportedAt: '2026-12-05T12:00:00.000Z', includeGeoPose })
  const doc = await io().readBinary(result.bytes)
  return new Map(doc.getRoot().listScenes()[0]!.listChildren().map((node) => [node.getName(), node.getExtras() as Record<string, unknown>]))
}

test('composeWorldExport: when asked, a scan with a pose on Earth carries its GeoPose, and a scan calibrated at the Place origin has the Place\'s', async () => {
  const extras = await nodeExtras(true)
  const calibrated = extras.get('calibrated')!['geopose'] as { geopose: { position: Record<string, number>; quaternion: Record<string, number> }; meta: Record<string, unknown> }
  assert(calibrated, 'the calibrated scan has a pose')
  // Exactly the fields the Basic-Quaternion schema requires, so it validates against its strict variant too.
  assertEquals(Object.keys(calibrated.geopose).sort(), ['position', 'quaternion'])
  assertEquals(Object.keys(calibrated.geopose.position).sort(), ['h', 'lat', 'lon'])
  const place = toGeoPoseBasicQuaternion(GEOREFERENCE).geopose
  const q = calibrated.geopose.quaternion
  assertAlmostEquals(Math.abs(q['x']! * place.quaternion.x + q['y']! * place.quaternion.y + q['z']! * place.quaternion.z + q['w']! * place.quaternion.w), 1, 1e-12)
  assertAlmostEquals(calibrated.geopose.position['lat']!, 51.5007, 1e-12)
  assertEquals(calibrated.geopose.position['h'], 11)
  assertEquals(calibrated.meta['source'], 'georeference')
  assertEquals(calibrated.meta['registered'], true)
  assertEquals(calibrated.meta['horizontalM68'], 3.5)
  assertEquals(calibrated.meta['hSource'], 'ellipsoid')
  // A scan on the grid has no position on Earth, and says nothing rather than something wrong.
  assertEquals('geopose' in extras.get('grid')!, false)
})

test('composeWorldExport: not asked, no scan carries a GeoPose', async () => {
  const extras = await nodeExtras(false)
  assertEquals('geopose' in extras.get('calibrated')!, false)
  assertEquals('geopose' in extras.get('grid')!, false)
})
