/**
 * Tests for server/world_export.ts — the whole-Place glTF composer behind the
 * `export-world` WorldJob.
 *
 * What these pin:
 *  1. The output is one scene in the Place frame: each scan root's matrix is
 *     that scan's localToWorld, each Thing node sits at thing.position, and
 *     the scene extras carry the export's identity and counts.
 *  2. A scan with no GLB is listed in missingScans and reported, never dropped
 *     silently, and a world with no GLBs still completes, with a warning.
 *  3. The composer does not modify its source documents.
 *  4. The optimizer's real output shape (quantized + Draco) composes too.
 */
import { assert } from './assert.ts'
import { assertEquals } from './assert.ts'

import { Document, type Node as GltfNode, NodeIO, Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'

import { collectSceneTags, projectSceneGraph } from '../../../server/scene_graph/integration.ts'
import { composeWorldDocument, composeWorldExport, readScanGlb } from '../../../server/world_export.ts'
import { optimizeScan } from '../../../server/pipeline.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import { geodeticToEnu } from '../../../src/world/enu.ts'
import type { EditPatch, ProjectGeoreference, ScanManifest, Thing, ThingObservation, WorldProject } from '../../../src/world/types.ts'
import { test } from 'node:test'

const EXPORTED_AT = '2026-11-13T12:00:00.000Z'

function io(): NodeIO {
  return new NodeIO().registerExtensions(ALL_EXTENSIONS)
}

/** A one-triangle scan GLB whose only node is named `name`. */
async function triangleGlb(name: string, positions: number[]): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const acc = doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer)
  const prim = doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES).setAttribute('POSITION', acc)
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim))
  doc.createScene(name).addChild(node)
  return io().writeBinary(doc)
}

function scanManifest(overrides: Partial<ScanManifest> & Pick<ScanManifest, 'scanId' | 'name' | 'filename' | 'localToWorld'>): ScanManifest {
  return {
    projectId: 'project-test',
    sessionId: `sess-${overrides.scanId}`,
    glbUrl: `/scans/${overrides.filename}`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: '2026-11-01T09:00:00.000Z',
    pointCount: null,
    detectionCount: null,
    layerIndex: [],
    status: 'ready',
    ...overrides,
  }
}

function thing(thingId: string, canonicalLabel: string, position: { x: number; y: number; z: number }, firstSeen: string, lastSeen: string): Thing {
  return {
    thingId,
    worldId: 'world-test',
    canonicalLabel,
    representativeTargetId: `${firstSeen}/${canonicalLabel}`,
    position,
    firstSeenScanId: firstSeen,
    lastSeenScanId: lastSeen,
    observationIds: [],
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
    origin: 'matcher',
  }
}

function observation(thingId: string, scanId: string, observationId: string): ThingObservation {
  return {
    observationId,
    thingId,
    scanId,
    sessionId: `sess-${scanId}`,
    targetId: `${scanId}/chair`,
    label: 'armchair',
    canonicalLabel: 'chair',
    confidence: 0.9,
    worldPos: { x: 0, y: 0, z: 0 },
    observedAt: null,
    origin: 'matcher',
  }
}

// Two scans, placed by the same composer the server uses for scan roots:
// scan A is yawed 90° and offset; scan B is unrotated and offset elsewhere.
const LOCAL_TO_WORLD_A = composeYUpTransform({ x: 10, y: 0, z: -4 }, 90)
const LOCAL_TO_WORLD_B = composeYUpTransform({ x: -3, y: 1.5, z: 2 }, 0)

// Node names take the last six characters of the thingId: chair-d4e5f6, table-3c4b5a.
const THING_CHAIR = thing('thing-8c1e4a0d-6b2f-4f0a-9d7e-a1b2c3d4e5f6', 'chair', { x: 9.25, y: 0.4, z: -2.5 }, 'scan-a', 'scan-b')
const THING_TABLE = thing('thing-fedcba98-7654-4321-8a9b-0f1e2d3c4b5a', 'table', { x: -3.5, y: 0.75, z: 2.2 }, 'scan-b', 'scan-b')

function makeWorld(overrides: Partial<WorldProject> = {}): WorldProject {
  const scanA = scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: LOCAL_TO_WORLD_A })
  const scanB = scanManifest({ scanId: 'scan-b', name: 'Kitchen', filename: 'kitchen.glb', localToWorld: LOCAL_TO_WORLD_B })
  return {
    worldId: 'world-test',
    name: 'Test Place',
    shareSlug: 'test-place',
    projectId: 'project-test',
    originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localFrame: {
      type: 'ENU_Y_UP',
      origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
      units: 'meters',
      axes: { x: 'east', y: 'up', z: 'north' },
    },
    scans: [scanA, scanB],
    things: [THING_CHAIR, THING_TABLE],
    thingObservations: [
      observation(THING_CHAIR.thingId, 'scan-a', 'obs-1'),
      observation(THING_CHAIR.thingId, 'scan-b', 'obs-2'),
      observation(THING_TABLE.thingId, 'scan-b', 'obs-3'),
    ],
    members: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
    ...overrides,
  }
}

async function readOutput(bytes: Uint8Array): Promise<Document> {
  return io().readBinary(bytes)
}

function nodeNamed(doc: Document, name: string): GltfNode {
  const found = doc.getRoot().listNodes().filter((node) => node.getName() === name)
  assertEquals(found.length, 1, `expected one node named ${name}`)
  return found[0]
}

function assertMatrixClose(actual: number[], expected: number[], message: string): void {
  assertEquals(actual.length, 16, `${message}: matrix length`)
  for (let i = 0; i < 16; i++) {
    assert(Math.abs(actual[i] - expected[i]) < 1e-9, `${message}: element ${i} is ${actual[i]}, want ${expected[i]}`)
  }
}

function assertVec3Close(actual: number[], expected: number[], message: string, eps = 1e-9): void {
  for (let i = 0; i < 3; i++) {
    assert(Math.abs(actual[i] - expected[i]) < eps, `${message}: component ${i} is ${actual[i]}, want ${expected[i]}`)
  }
}

/** Positions of the (single) POSITION accessor under a node's mesh, in the node's own space. */
function localPositions(node: GltfNode): number[] {
  const mesh = node.getMesh()
  assert(mesh, `node ${node.getName()} has no mesh`)
  const prim = mesh.listPrimitives()[0]
  const acc = prim.getAttribute('POSITION')
  assert(acc, `node ${node.getName()} has no POSITION`)
  return Array.from(acc.getArray()!).map(Number)
}

/**
 * The POSITION values a renderer sees, in the node's own space. A normalized
 * integer accessor is scaled to [-1, 1] first (the glTF rule), so quantized
 * positions come out in the same units as the node transform that undoes them.
 * Only the SHORT case is needed here: quantize() writes 14-bit positions as
 * normalized SHORTs (componentType 5122).
 */
function decodedPositions(node: GltfNode): number[] {
  const acc = node.getMesh()!.listPrimitives()[0].getAttribute('POSITION')!
  const values = localPositions(node)
  if (!acc.getNormalized()) return values
  assert(acc.getComponentType() === 5122, `unexpected normalized componentType ${acc.getComponentType()}`)
  return values.map((v) => Math.max(v / 32767, -1))
}

// ── Placement and structure ──────────────────────────────────────────────────

test('composeWorldExport: each scan root carries its localToWorld, and its geometry is unchanged under it', async () => {
  const scanGlbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-b', await readScanGlb(await triangleGlb('floor-b', [0, 0, 0, 0, 0, 1, 1, 0, 0]))],
  ])
  const result = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT })

  assertEquals(result.scanCount, 2)
  assertEquals(result.missingScans, [])
  const doc = await readOutput(result.bytes)

  const rootA = nodeNamed(doc, 'Living room')
  const rootB = nodeNamed(doc, 'Kitchen')
  assertMatrixClose(rootA.getMatrix(), LOCAL_TO_WORLD_A, 'scan A root')
  assertMatrixClose(rootB.getMatrix(), LOCAL_TO_WORLD_B, 'scan B root')

  // The scan's own geometry is under its root, not flattened into the scene.
  const floorA = nodeNamed(doc, 'floor-a')
  assertEquals(floorA.getParentNode(), rootA)
  assertEquals([...localPositions(floorA)], [0, 0, 0, 1, 0, 0, 0, 1, 0])
  assertEquals(nodeNamed(doc, 'floor-b').getParentNode(), rootB)
})

test('composeWorldExport: a Thing node sits at thing.position and carries its identity in extras', async () => {
  const scanGlbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-b', await readScanGlb(await triangleGlb('floor-b', [0, 0, 0, 0, 0, 1, 1, 0, 0]))],
  ])
  const result = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT })
  assertEquals(result.thingCount, 2)
  const doc = await readOutput(result.bytes)

  const chair = nodeNamed(doc, 'chair-d4e5f6')
  assertVec3Close(chair.getTranslation(), [9.25, 0.4, -2.5], 'chair translation')
  const chairExtras = chair.getExtras()
  assertEquals(chairExtras['tagId'], THING_CHAIR.thingId)
  assertEquals(chairExtras['thingId'], THING_CHAIR.thingId)
  assertEquals(chairExtras['label'], 'chair')
  assertEquals(chairExtras['observationCount'], 2)
  assertEquals(chairExtras['scanIds'], ['scan-a', 'scan-b'])

  const table = nodeNamed(doc, 'table-3c4b5a')
  assertVec3Close(table.getTranslation(), [-3.5, 0.75, 2.2], 'table translation')
  assertEquals(table.getExtras()['tagId'], THING_TABLE.thingId)
  assertEquals(table.getExtras()['observationCount'], 1)
  assertEquals(table.getExtras()['scanIds'], ['scan-b'])
  const placed = georeferencedWorld()
  for (const scan of placed.scans) scan.placementSource = 'georeference'
  const locate = async () => readOutput((await composeWorldExport(placed, scanGlbs, { includeGeoPose:true })).bytes)
  const registered = await locate()
  const point = nodeNamed(registered, 'chair-d4e5f6').getExtras().earthPosition as { lat:number; lng:number; height:{heightM:number} }
  const enu = geodeticToEnu({lat:51.5007,lng:-0.1246,altitudeM:11},{lat:point.lat,lng:point.lng,altitudeM:point.height.heightM})
  assert(Math.abs(enu.east-9.25)<.001 && Math.abs(enu.north-2.5)<.001 && Math.abs(enu.up-.4)<.001)
  placed.scans[0]!.placementStale = true
  const partial = await locate()
  assertEquals(nodeNamed(partial,'chair-d4e5f6').getExtras().earthPosition,undefined)
  assert(nodeNamed(partial,'table-3c4b5a').getExtras().earthPosition)
})

test('composeWorldExport: the scene carries one timestamp, the frame, and the export counts', async () => {
  const scanGlbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-b', await readScanGlb(await triangleGlb('floor-b', [0, 0, 0, 0, 0, 1, 1, 0, 0]))],
  ])
  const result = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT })
  const doc = await readOutput(result.bytes)

  const scenes = doc.getRoot().listScenes()
  assertEquals(scenes.length, 1, 'one scene graph for the whole Place')
  assertEquals(doc.getRoot().getDefaultScene(), scenes[0])
  assertEquals(scenes[0].getExtras(), {
    worldId: 'world-test',
    frame: 'place',
    exportedAt: EXPORTED_AT,
    scanCount: 2,
    thingCount: 2,
    missingScans: [],
    // What the world declares its axes to be, and an explicit null where the Place has no georeference.
    axes: { x: 'east', y: 'up', z: 'north' },
    georeference: null,
  })
  assertEquals(scenes[0].listChildren().length, 4, 'two scan roots and two Thing nodes')
})

/** A georeference as a map click makes one: London, a long wall, imagery-limited accuracy, confirmed. */
const GEOREFERENCE: ProjectGeoreference = {
  origin: { lat: 51.5007, lng: -0.1246, altitudeM: 11, accuracyM: 3.5 },
  heightDatum: 'ellipsoid',
  bearingDeg: 30,
  bearingAccuracyDeg: 1,
  convention: 2,
  datum: 'WGS84',
  source: 'map-click',
  registeredAt: '2026-11-17T10:00:00.000Z',
  confirmedAt: '2026-11-17T10:00:00.000Z',
  anchorRef: 'frame-1',
}

/** The world the server writes for a georeferenced Place: the right-handed scene, and the record it was placed under. */
function georeferencedWorld(): WorldProject {
  const world = makeWorld()
  return { ...world, localFrame: { ...world.localFrame, axes: { x: 'east', y: 'up', z: 'south' } }, georeference: GEOREFERENCE, georefVersion: 3 }
}

test('composeWorldExport: a georeferenced Place says where it is on Earth in the scene extras, and what its axes and bearing are', async () => {
  const scanGlbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-b', await readScanGlb(await triangleGlb('floor-b', [0, 0, 0, 0, 0, 1, 1, 0, 0]))],
  ])
  const result = await composeWorldExport(georeferencedWorld(), scanGlbs, { exportedAt: EXPORTED_AT })
  const extras = (await readOutput(result.bytes)).getRoot().listScenes()[0].getExtras()

  assertEquals(extras['frame'], 'place', 'it is still the Place frame')
  assertEquals(extras['axes'], { x: 'east', y: 'up', z: 'south' })
  const block = extras['georeference'] as Record<string, unknown>
  assertEquals(block['crs'], 'WGS84')
  assertEquals(block['origin'], { lat: 51.5007, lng: -0.1246, altitudeM: 11 })
  assertEquals(block['heightDatum'], 'ellipsoid')
  assertEquals(block['bearingDeg'], 30)
  assertEquals(block['accuracy'], { positionM: 3.5, bearingDeg: 1 })
  assertEquals(block['source'], 'map-click')
  assertEquals(block['confirmedAt'], '2026-11-17T10:00:00.000Z')
  assertEquals(block['georefVersion'], 3)
  assertEquals(block['anchorRef'], 'frame-1')
  // The convention is stated in words, exactly: which bearing, which axes, where the origin is.
  const convention = String(block['convention'])
  assert(convention.includes('true bearing'), convention)
  assert(convention.includes('Place frame +Z'), convention)
  assert(convention.includes('x east, y up, z south'), convention)
  assert(convention.includes('scene origin'), convention)
  // A GeoPose is not in it unless asked for.
  assertEquals('geopose' in extras, false)
})

test('composeWorldExport: a Place with no georeference writes the key as an explicit null, which survives the file', async () => {
  const scanGlbs = new Map([['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))]])
  const result = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT })
  const extras = (await readOutput(result.bytes)).getRoot().listScenes()[0].getExtras()
  assertEquals('georeference' in extras, true, 'the key is there')
  assertEquals(extras['georeference'], null, 'and says none')
  // An unconfirmed seed says so rather than leaving out the field.
  const seed: ProjectGeoreference = { ...GEOREFERENCE, source: 'gps-compass', bearingAccuracyDeg: 25, origin: { ...GEOREFERENCE.origin, accuracyM: 25 }, confirmedAt: undefined }
  const seeded = await composeWorldExport({ ...georeferencedWorld(), georeference: seed }, scanGlbs, { exportedAt: EXPORTED_AT })
  const block = (await readOutput(seeded.bytes)).getRoot().listScenes()[0].getExtras()['georeference'] as Record<string, unknown>
  assertEquals(block['confirmedAt'], null)
  assertEquals(block['source'], 'gps-compass')
})

test('composeWorldExport: a GeoPose is written only when asked, as a Basic-Quaternion pose with its accuracy beside it', async () => {
  const scanGlbs = new Map([['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))]])
  const asked = await composeWorldExport(georeferencedWorld(), scanGlbs, { exportedAt: EXPORTED_AT, includeGeoPose: true })
  const extras = (await readOutput(asked.bytes)).getRoot().listScenes()[0].getExtras()
  const pose = extras['geopose'] as { geopose: { position: Record<string, number>; quaternion: Record<string, number> }; meta: Record<string, unknown> }
  // The pose is exactly the fields GeoPose.Basic.Quaternion requires, so it validates against it and against its strict variant.
  assertEquals(Object.keys(pose.geopose).sort(), ['position', 'quaternion'])
  assertEquals(Object.keys(pose.geopose.position).sort(), ['h', 'lat', 'lon'])
  assertEquals(Object.keys(pose.geopose.quaternion).sort(), ['w', 'x', 'y', 'z'])
  assertEquals(pose.geopose.position, { lat: 51.5007, lon: -0.1246, h: 11 })
  assertEquals(pose.geopose.quaternion['z'], 0.9659258262890683, 'sin of half 150 degrees: yaw = 180 - 30')
  assertEquals(pose.meta['horizontalM68'], 3.5)
  assertEquals(pose.meta['hSource'], 'ellipsoid')
  // A Place with no georeference has no pose to give, whatever is asked.
  const none = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT, includeGeoPose: true })
  assertEquals('geopose' in (await readOutput(none.bytes)).getRoot().listScenes()[0].getExtras(), false)
  // Not asked: not written, even for a georeferenced Place (checked above), and the option's default is off.
  const defaulted = await composeWorldExport(georeferencedWorld(), scanGlbs, { exportedAt: EXPORTED_AT })
  assertEquals('geopose' in (await readOutput(defaulted.bytes)).getRoot().listScenes()[0].getExtras(), false)
})

test('composeWorldExport: the source documents are left as they were', async () => {
  const docA = await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))
  const docB = await readScanGlb(await triangleGlb('floor-b', [0, 0, 0, 0, 0, 1, 1, 0, 0]))
  const before = [docA, docB].map((d) => ({ scenes: d.getRoot().listScenes().length, nodes: d.getRoot().listNodes().length }))

  await composeWorldExport(makeWorld(), new Map([['scan-a', docA], ['scan-b', docB]]))
  await composeWorldExport(makeWorld(), new Map([['scan-a', docA], ['scan-b', docB]]))

  const after = [docA, docB].map((d) => ({ scenes: d.getRoot().listScenes().length, nodes: d.getRoot().listNodes().length }))
  assertEquals(after, before)
  assertEquals(docA.getRoot().listScenes()[0].listChildren()[0].getName(), 'floor-a')
})

// ── Missing scans and empty worlds ───────────────────────────────────────────

test('composeWorldExport: a scan with no GLB is reported in missingScans and warned, not dropped silently', async () => {
  const scanGlbs = new Map([
    ['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
  ])
  const result = await composeWorldExport(makeWorld(), scanGlbs, { exportedAt: EXPORTED_AT })

  assertEquals(result.scanCount, 1)
  assertEquals(result.missingScans, ['scan-b'])
  assertEquals(result.thingCount, 2, 'Things are still exported when a scan is missing')
  assert(result.warnings.some((w) => w.includes('scan-b')), `warnings should name the missing scan: ${result.warnings}`)

  const doc = await readOutput(result.bytes)
  assertEquals(doc.getRoot().getDefaultScene()!.getExtras()['missingScans'], ['scan-b'])
  assertEquals(doc.getRoot().listNodes().some((node) => node.getName() === 'Kitchen'), false)
})

test('composeWorldExport: a world with no GLBs still completes, with an explicit warning', async () => {
  const result = await composeWorldExport(makeWorld(), new Map(), { exportedAt: EXPORTED_AT })

  assertEquals(result.scanCount, 0)
  assertEquals(result.missingScans, ['scan-a', 'scan-b'])
  assertEquals(result.thingCount, 2)
  assert(result.warnings.some((w) => w.includes('No scan GLB was available')), `missing explicit warning: ${result.warnings}`)

  const doc = await readOutput(result.bytes)
  assertEquals(doc.getRoot().listNodes().length, 2, 'only the two Thing nodes')
  assertEquals(doc.getRoot().getDefaultScene()!.getExtras()['scanCount'], 0)
})

test('composeWorldExport: a world with no scans at all exports its Things and says there are no scans', async () => {
  const result = await composeWorldExport(makeWorld({ scans: [] }), new Map(), { exportedAt: EXPORTED_AT })
  assertEquals(result.scanCount, 0)
  assertEquals(result.missingScans, [])
  assertEquals(result.thingCount, 2)
  assert(result.warnings.some((w) => w.includes('has no scans')), `missing no-scans warning: ${result.warnings}`)
})

test('composeWorldExport: a world with nothing in it still writes a scene with a node, not an empty node list', async () => {
  const result = await composeWorldExport(makeWorld({ scans: [], things: [] }), new Map(), { exportedAt: EXPORTED_AT })
  assertEquals(result.scanCount, 0)
  assertEquals(result.thingCount, 0)
  const doc = await readOutput(result.bytes)
  const scene = doc.getRoot().getDefaultScene()!
  assertEquals(scene.listChildren().map((node) => node.getName()), ['Test Place'])
  assertEquals(scene.listChildren()[0].getExtras(), { worldId: 'world-test', placeholder: true })
})

test('composeWorldExport: a scan whose GLB has no scene is included, warned, and contributes no geometry', async () => {
  const sceneless = new Document()
  sceneless.createNode('orphan-geometry')
  const bytes = await io().writeBinary(sceneless)
  const scanGlbs = new Map([['scan-a', await readScanGlb(bytes)]])
  const result = await composeWorldExport(makeWorld({ things: [] }), scanGlbs, { exportedAt: EXPORTED_AT })

  assertEquals(result.scanCount, 1)
  assert(result.warnings.some((w) => w.includes('has no scene')), `missing no-scene warning: ${result.warnings}`)
  const doc = await readOutput(result.bytes)
  assertEquals(doc.getRoot().listNodes().map((n) => n.getName()), ['Living room'])
})

test('composeWorldExport: only the default scene of a multi-scene scan is exported, with no stray nodes left behind', async () => {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const mesh = (name: string) => {
    const acc = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)
    const prim = doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES).setAttribute('POSITION', acc)
    return doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim))
  }
  doc.createScene('main').addChild(mesh('floor-a'))
  doc.createScene('spare').addChild(mesh('stray'))
  const scanGlbs = new Map([['scan-a', await readScanGlb(await io().writeBinary(doc))]])

  const result = await composeWorldExport(makeWorld({ things: [] }), scanGlbs, { exportedAt: EXPORTED_AT })
  assert(result.warnings.some((w) => w.includes('2 scenes')), `missing multi-scene warning: ${result.warnings}`)

  const out = await readOutput(result.bytes)
  const names = out.getRoot().listNodes().map((n) => n.getName()).sort()
  assertEquals(names, ['Living room', 'floor-a'], 'the spare scene\'s node is not in the file')
})

test('composeWorldExport: a scan with an unusable localToWorld is placed at the Place origin and warned', async () => {
  const world = makeWorld({
    scans: [scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: [] })],
    things: [],
  })
  const scanGlbs = new Map([['scan-a', await readScanGlb(await triangleGlb('floor-a', [0, 0, 0, 1, 0, 0, 0, 1, 0]))]])
  const result = await composeWorldExport(world, scanGlbs, { exportedAt: EXPORTED_AT })
  assert(result.warnings.some((w) => w.includes('no usable localToWorld')), `missing matrix warning: ${result.warnings}`)
  const root = nodeNamed(await readOutput(result.bytes), 'Living room')
  assertMatrixClose(root.getMatrix(), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'identity fallback')
})

test('composeWorldExport: a Thing with no finite position is left out, warned, and not counted', async () => {
  const bad = thing('thing-badbadbadbad', 'lamp', { x: Number.NaN, y: 0, z: 0 }, 'scan-a', 'scan-a')
  const world = makeWorld({ things: [THING_TABLE, bad], scans: [] })
  const result = await composeWorldExport(world, new Map(), { exportedAt: EXPORTED_AT })
  assertEquals(result.thingCount, 1)
  assert(result.warnings.some((w) => w.includes('thing-badbadbadbad')), `missing Thing warning: ${result.warnings}`)
})

test('composeWorldExport: a Thing with no observation rows falls back to its first and last seen scans', async () => {
  const lonely = thing('thing-aaaaaaaaaaaa', 'lamp', { x: 1, y: 0, z: 1 }, 'scan-a', 'scan-b')
  const world = makeWorld({ things: [lonely], thingObservations: [], scans: [] })
  const result = await composeWorldExport(world, new Map(), { exportedAt: EXPORTED_AT })
  const node = nodeNamed(await readOutput(result.bytes), 'lamp-aaaaaa')
  assertEquals(node.getExtras()['observationCount'], 0)
  assertEquals(node.getExtras()['scanIds'], ['scan-a', 'scan-b'])
  assertEquals('facts' in node.getExtras(), false, 'a Thing with no facts carries none')
})

test('composeWorldExport: Thing-scoped editPatches relabel and move Thing nodes, and null clears back to canonicalLabel', async () => {
  const world = makeWorld({
    things: [THING_CHAIR, THING_TABLE],
    scans: [],
    editPatches: [
      {
        patchId: 'p-1',
        worldId: 'world-test',
        scope: 'thing',
        targetId: THING_CHAIR.thingId,
        label: 'reading chair',
        transform: { position: { x: 1, y: 2, z: 3 } },
        createdAt: '2026-12-09T10:00:00Z',
      },
      {
        patchId: 'p-2',
        worldId: 'world-test',
        scope: 'thing',
        targetId: THING_TABLE.thingId,
        label: 'coffee table',
        createdAt: '2026-12-09T10:01:00Z',
      },
      {
        patchId: 'p-3',
        worldId: 'world-test',
        scope: 'thing',
        targetId: THING_TABLE.thingId,
        label: null,
        createdAt: '2026-12-09T10:02:00Z',
      },
    ],
  })

  const out = await readOutput((await composeWorldExport(world, new Map(), { exportedAt: EXPORTED_AT })).bytes)
  const renamed = nodeNamed(out, 'reading chair-d4e5f6')
  assertEquals(renamed.getExtras()['label'], 'reading chair')
  assertEquals(renamed.getExtras()['tagId'], THING_CHAIR.thingId)
  assertEquals(renamed.getTranslation(), [1, 2, 3])

  const cleared = nodeNamed(out, 'table-3c4b5a')
  assertEquals(cleared.getExtras()['label'], 'table')
})

test('composeWorldExport: a Thing carries the description and facts its observations gave it, with their sources', async () => {
  const lamp = {
    ...thing('thing-bbbbbbbbbbbb', 'lamp', { x: 1, y: 0, z: 1 }, 'scan-a', 'scan-a'),
    description: 'brass floor lamp',
    facts: { name: 'reading lamp', heightMm: 1500, materials: ['brass'] },
    factSources: { name: 'user' as const, heightMm: 'measured' as const, materials: 'vision' as const },
  }
  const result = await composeWorldExport(makeWorld({ things: [lamp], thingObservations: [], scans: [] }), new Map(), { exportedAt: EXPORTED_AT })
  const extras = nodeNamed(await readOutput(result.bytes), 'lamp-bbbbbb').getExtras()
  assertEquals(extras['description'], 'brass floor lamp')
  assertEquals(extras['facts'], { name: 'reading lamp', heightMm: 1500, materials: ['brass'] })
  assertEquals(extras['factSources'], { name: 'user', heightMm: 'measured', materials: 'vision' })
})

// ── The optimizer's real output shape ───────────────────────────────────────

/** Vertices of a gridSize×gridSize height-field, flattened. */
function gridPositions(gridSize: number): number[] {
  const out: number[] = []
  for (let j = 0; j < gridSize; j++) {
    for (let i = 0; i < gridSize; i++) out.push(i * 0.02, j * 0.02, 0.1 * Math.sin(i * 0.3) * Math.cos(j * 0.3))
  }
  return out
}

/**
 * An indexed height-field scan GLB. Big enough that Draco beats quantized-only
 * bytes; pipeline.ts keeps the Draco output only when it is smaller.
 */
async function gridGlb(name: string, gridSize: number): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const indices: number[] = []
  for (let j = 0; j < gridSize - 1; j++) {
    for (let i = 0; i < gridSize - 1; i++) {
      const a = j * gridSize + i
      const c = a + gridSize
      indices.push(a, c, a + 1, a + 1, c, c + 1)
    }
  }
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array(gridPositions(gridSize))).setBuffer(buffer)
  const index = doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer)
  const prim = doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES).setAttribute('POSITION', position).setIndices(index)
  doc.createScene(name).addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)))
  return io().writeBinary(doc)
}

test('composeWorldExport: a quantized, Draco-compressed scan (the optimize-scan output) composes and keeps its placement', async () => {
  // optimizeScan is what the optimize-scan job writes to disk as `<base>.opt.glb`.
  const optimized = await optimizeScan(await gridGlb('floor-a', 40))
  assert(optimized.optimized.draco, 'the optimizer should Draco-compress a mesh this size')
  assert(optimized.optimized.quantized, 'the optimizer should quantize its output')

  const placement = LOCAL_TO_WORLD_B // unrotated, so Place-frame extents are the local extents shifted
  const world = makeWorld({
    scans: [scanManifest({ scanId: 'scan-a', name: 'Kitchen', filename: 'kitchen.glb', localToWorld: placement })],
    things: [],
  })
  const result = await composeWorldExport(world, new Map([['scan-a', await readScanGlb(optimized.optimized.bytes)]]), { exportedAt: EXPORTED_AT })
  assertEquals(result.scanCount, 1)

  const out = await readOutput(result.bytes)
  assertMatrixClose(nodeNamed(out, 'Kitchen').getMatrix(), placement, 'optimized scan root')

  // Quantization puts the dequantization on the mesh's own node, so the
  // vertices in the Place frame come from that node's world matrix.
  const meshNode = out.getRoot().listNodes().find((n) => n.getMesh() !== null && n.getParentNode() !== null)
  assert(meshNode, 'the optimized mesh should sit under the scan root')
  const toPlace = meshNode.getWorldMatrix()
  const vertices = decodedPositions(meshNode)
  const placed: number[][] = []
  for (let v = 0; v < vertices.length; v += 3) {
    const [x, y, z] = [vertices[v], vertices[v + 1], vertices[v + 2]]
    placed.push([
      toPlace[0] * x + toPlace[4] * y + toPlace[8] * z + toPlace[12],
      toPlace[1] * x + toPlace[5] * y + toPlace[9] * z + toPlace[13],
      toPlace[2] * x + toPlace[6] * y + toPlace[10] * z + toPlace[14],
    ])
  }

  // Draco may reorder vertices, so compare per-axis extents. Quantization keeps
  // each extent to within a step. The expectation is the grid, shifted by the placement.
  const grid = gridPositions(40)
  for (let axis = 0; axis < 3; axis++) {
    const got = placed.map((p) => p[axis])
    const want: number[] = []
    for (let v = axis; v < grid.length; v += 3) want.push(grid[v] + placement[12 + axis])
    assert(Math.abs(Math.min(...got) - Math.min(...want)) < 2e-3, `axis ${axis} min ${Math.min(...got)} should be ${Math.min(...want)}`)
    assert(Math.abs(Math.max(...got) - Math.max(...want)) < 2e-3, `axis ${axis} max ${Math.max(...got)} should be ${Math.max(...want)}`)
  }

  // The composer never calls draco(), so the file it writes is not Draco-compressed.
  const extensionsUsed = out.getRoot().listExtensionsUsed().map((extension) => extension.extensionName)
  assertEquals(extensionsUsed.includes('KHR_draco_mesh_compression'), false)
})

// ── A person's edits, over two walks ────────────────────────────────────────

/**
 * A scan GLB as the scanner writes one: detection nodes under identity groups, each at its box's centre in the scan
 * frame, named by the object's id. `hoisted` is the optimizer's shape, where the mesh sits in a child of the node.
 */
async function detectionsGlb(items: ReadonlyArray<readonly [string, [number, number, number]]>, hoisted = false): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const group = doc.createNode('detections')
  for (const [label, at] of items) {
    const acc = doc.createAccessor().setType('VEC3').setArray(new Float32Array([-0.1, -0.1, 0, 0.1, -0.1, 0, 0, 0.1, 0])).setBuffer(buffer)
    const mesh = doc.createMesh(label).addPrimitive(doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES).setAttribute('POSITION', acc))
    const node = doc.createNode(`${label}_001`).setTranslation(at).setExtras({ label, objectId: `${label}_001` })
    if (hoisted) node.addChild(doc.createNode().setMesh(mesh).setScale([2, 2, 2]))
    else node.setMesh(mesh)
    group.addChild(node)
  }
  doc.createScene('scan').addChild(doc.createNode('floor').addChild(group))
  return io().writeBinary(doc)
}

/** The nodes of one scan's copy in the export, by name. */
function underRoot(doc: Document, rootName: string): Map<string, GltfNode> {
  const found = new Map<string, GltfNode>()
  const walk = (node: GltfNode): void => {
    for (const child of node.listChildren()) {
      found.set(child.getName(), child)
      walk(child)
    }
  }
  walk(nodeNamed(doc, rootName))
  return found
}

test('composeWorldExport: a person\'s edits from every walk are in the file, on the Things and on the scans\' own nodes', async () => {
  const walkA = scanManifest({ scanId: 'walk-a', name: 'First walk', filename: 'a.glb', localToWorld: composeYUpTransform({ x: 10, y: 0, z: 0 }, 0), capturedAt: '2026-12-08T08:00:00.000Z' })
  const walkB = scanManifest({ scanId: 'walk-b', name: 'Second walk', filename: 'b.glb', localToWorld: composeYUpTransform({ x: 0, y: 0, z: 5 }, 0), capturedAt: '2026-12-09T08:00:00.000Z' })
  const things = ['chair', 'dog', 'tv'].map((item) => thing(`thing-${item}-000000`, item, { x: 10, y: 0.5, z: -1 }, 'walk-a', 'walk-b'))
  const sighting = (item: string, scanId: string, observedAt: string): ThingObservation => ({
    ...observation(`thing-${item}-000000`, scanId, `obs-${item}-${scanId}`),
    targetId: `${scanId}:${item}_001:lod`, label: item, canonicalLabel: item, observedAt,
  })
  const patch = (fields: Partial<EditPatch> & Pick<EditPatch, 'patchId' | 'targetId'>): EditPatch =>
    ({ worldId: 'world-test', scope: 'object', createdAt: '2026-12-10T08:00:00Z', ...fields })
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0.5, -3, 1]
  const bookshelf = 'walk-b:user-0001'
  const world = makeWorld({
    scans: [walkA, walkB],
    things,
    thingObservations: ['chair', 'dog', 'tv'].flatMap((item) => [sighting(item, 'walk-a', walkA.capturedAt!), sighting(item, 'walk-b', walkB.capturedAt!)]),
    editPatches: [
      patch({ patchId: 'p1', scanId: 'walk-a', targetId: 'walk-a:chair_001:lod', label: 'Reading chair', facts: { brand: 'Ercol' } }),
      patch({ patchId: 'p2', scanId: 'walk-a', targetId: 'walk-a:dog_001:lod', visible: false }),
      patch({ patchId: 'p3', scanId: 'walk-b', targetId: 'walk-b:dog_001:lod', visible: false }),
      patch({ patchId: 'p4', scanId: 'walk-a', targetId: 'walk-a:tv_001:lod', transform: { matrix, scanPosition: { x: 2, y: 0.5, z: -3 } } }),
      patch({ patchId: 'p5', scanId: 'walk-b', targetId: bookshelf, label: 'Bookshelf', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0.5, z: -2 } } }),
    ],
  })
  const walkGlb = async (hoisted: boolean) => readScanGlb(await detectionsGlb([['chair', [0, 0.5, -1]], ['dog', [1, 0.5, -1]], ['tv', [0, 0.5, -1]]], hoisted))
  const result = await composeWorldExport(world, new Map([['walk-a', await walkGlb(false)], ['walk-b', await walkGlb(true)]]), { exportedAt: EXPORTED_AT })
  const out = await readOutput(result.bytes)

  // The Things: the name and brand from the first walk, the dog gone, the tv where it was put.
  assertEquals(result.thingCount, 2)
  const chair = nodeNamed(out, 'Reading chair-000000')
  assertEquals(chair.getExtras()['label'], 'Reading chair')
  assertEquals([chair.getExtras()['facts'], chair.getExtras()['factSources']], [{ brand: 'Ercol' }, { brand: 'user' }])
  assertEquals(out.getRoot().listNodes().filter((node) => node.getName().startsWith('dog-')), [])
  assertVec3Close(nodeNamed(out, 'tv-000000').getTranslation(), [12, 0.5, -3], 'the tv Thing')

  // The scans' own nodes say the same, in both walks and in either GLB shape.
  const first = underRoot(out, 'First walk'), second = underRoot(out, 'Second walk')
  assertEquals([first.has('dog_001'), second.has('dog_001')], [false, false])
  for (const nodes of [first, second]) {
    assertEquals([nodes.get('chair_001')!.getExtras()['label'], nodes.get('chair_001')!.getExtras()['labelSource']], ['Reading chair', 'user'])
  }
  assertVec3Close(first.get('tv_001')!.getTranslation(), [2, 0.5, -3], 'the tv in the walk it was moved in')
  assertVec3Close(second.get('tv_001')!.getTranslation(), [12, 0.5, -8], 'the tv in the other walk, in that walk\'s frame')

  // The object added by hand is a node of its own, in its walk's frame.
  const added = second.get('Bookshelf')!
  assertVec3Close(added.getTranslation(), [1, 0.5, -2], 'the bookshelf')
  assertEquals([added.getExtras()['label'], added.getExtras()['objectId'], added.getExtras()['origin']], ['Bookshelf', bookshelf, 'user'])
})

// ── What people did in the editor (TAM-2) ────────────────────────────────────

const SOFA_ID = '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'

/**
 * A scan GLB as src/export/gltf.ts writes one: a floor, and its tags as labelled nodes under a group, each named by its
 * label and place, with its stable objectId in its extras. The lamp is from an exporter older than objectIds, keyed by
 * its node name.
 */
async function taggedGlb(sofaExtras: Record<string, unknown> = {}): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const acc = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)
  const floor = doc.createNode('floor').setMesh(doc.createMesh('floor').addPrimitive(doc.createPrimitive().setAttribute('POSITION', acc)))
  const group = doc.createNode('Detections')
    .addChild(doc.createNode('sofa_001').setTranslation([1, 0, 2]).setExtras({ label: 'sofa', objectId: SOFA_ID, objectType: 'detection', ...sofaExtras }))
    .addChild(doc.createNode('lamp_002').setTranslation([3, 0, 1]).setExtras({ label: 'lamp', objectId: 'lamp_002', objectType: 'detection' }))
  doc.createScene('scan').addChild(floor).addChild(group)
  return io().writeBinary(doc)
}

function editedWorld(): WorldProject {
  const object = (n: number, targetId: string, over: Partial<EditPatch>): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-test', scanId: 'scan-a', targetId, scope: 'object', createdAt: EXPORTED_AT, ...over,
  })
  return makeWorld({
    scans: [scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: LOCAL_TO_WORLD_A })],
    editPatches: [
      object(1, `scan-a:${SOFA_ID}:lod`, { label: 'Couch', notes: 'by the window', fields: { seats: { type: 'integer', value: 3 } } }),
      object(2, `scan-a:${SOFA_ID}:lod`, { transform: { position: { x: 1.5, y: 0, z: 2 } } }),
      object(3, 'scan-a:lamp_002:lod', { visible: false }),
      object(4, 'scan-a:user-plant', {
        label: 'Plant', create: { kind: 'object', origin: 'user', placedFrom: 'editor-3d' }, transform: { position: { x: 0.5, y: 0, z: 0.5 } },
      }),
      { patchId: 'patch-5', worldId: 'world-test', targetId: THING_CHAIR.thingId, scope: 'thing', label: 'Armchair', createdAt: EXPORTED_AT },
    ],
  })
}

test('composeWorldExport: a scan\'s tags are exported as people left them: renamed, moved, deleted, added by hand', async () => {
  const source = await readScanGlb(await taggedGlb())
  const result = await composeWorldExport(editedWorld(), new Map([['scan-a', source]]), { exportedAt: EXPORTED_AT })
  const doc = await readOutput(result.bytes)

  const sofa = nodeNamed(doc, 'sofa_001')
  assertEquals(sofa.getExtras()['label'], 'Couch')
  assertEquals(sofa.getExtras()['labelSource'], 'user')
  assertEquals(sofa.getExtras()['notes'], 'by the window')
  assertEquals(sofa.getExtras()['fields'], { seats: { type: 'integer', value: 3 } })
  assertEquals(sofa.getExtras()['objectId'], SOFA_ID)
  assertEquals(sofa.getExtras()['movedByHand'], true)
  assertVec3Close(sofa.getTranslation(), [1.5, 0, 2], 'the sofa sits where it was moved, in its scan')

  assertEquals(doc.getRoot().listNodes().filter((node) => node.getName() === 'lamp_002').length, 0, 'the deleted lamp is not exported')

  const plant = nodeNamed(doc, 'Plant')
  assertEquals(plant.getParentNode()?.getName(), 'Living room', 'an added object hangs off its scan, in the scan frame')
  assertVec3Close(plant.getTranslation(), [0.5, 0, 0.5], 'the plant sits where it was placed')
  assertEquals(plant.getExtras()['addedByHand'], true)
  assertEquals(plant.getExtras()['objectId'], 'scan-a:user-plant')
  assertEquals(plant.getExtras()['placedFrom'], 'editor-3d')

  // The last patch that reached the scan: the Things tab's relabel of a Thing seen in it counts too.
  assertEquals(nodeNamed(doc, 'Living room').getExtras()['editRevision'], 'patch-5')
  // The Things tab's relabel names the Thing's node.
  assertEquals(nodeNamed(doc, 'Armchair-d4e5f6').getExtras()['label'], 'Armchair')

  // Only the copy was changed.
  const sourceSofa = source.getRoot().listNodes().find((node) => node.getName() === 'sofa_001')
  assertEquals(sourceSofa?.getExtras()['label'], 'sofa')
  assertEquals(source.getRoot().listNodes().filter((node) => node.getName() === 'lamp_002').length, 1)
})

test('WGS84 tag centres follow a saved edit and the scan transform exactly once in either GLB', async () => {
  const world=editedWorld()
  const placed=georeferencedWorld()
  Object.assign(world,{localFrame:placed.localFrame,georeference:GEOREFERENCE,georefVersion:3})
  const scan=world.scans[0]!
  scan.placementSource='georeference'
  const source=await readScanGlb(await taggedGlb({earthPosition:{lat:-55,lng:-33}}))
  async function sofa(includeGeoPose:boolean, single=false) {
    const result=await composeWorldExport(world,new Map([['scan-a',source]]),{
      tags:new Map([['scan-a',{capture:[],candidates:[],warnings:[],summary:{}}]]),
      includeGeoPose,onlyScanId:single?'scan-a':undefined,
    })
    const doc=await readOutput(result.bytes)
    assert(!doc.getRoot().listNodes().some(n=>n.getExtras().label==='lamp'))
    return nodeNamed(doc,'sofa_001').getExtras().earthPosition as {lat:number;lng:number;height:{heightM:number}}|undefined
  }
  assertEquals(await sofa(false),undefined)
  const point=await sofa(true)
  assert(point)
  assertEquals(await sofa(true,true),point)
  const m=geodeticToEnu({lat:51.5007,lng:-0.1246,altitudeM:11},{lat:point.lat,lng:point.lng,altitudeM:point.height.heightM})
  assert(Math.abs(m.east-12)<.001 && Math.abs(m.north-5.5)<.001 && Math.abs(m.up)<.001,JSON.stringify(m))
  scan.placementStale=true
  assertEquals(await sofa(true),undefined)
  scan.placementStale=false
  scan.placementSource='grid'
  assertEquals(await sofa(true),undefined)
})

test('a tagged export keeps reviewed fields and live coordinates and drops old point bindings on a move or hide', async () => {
  const world = editedWorld()
  const source = await readScanGlb(await taggedGlb({
    worldPos: { x: 1, y: 0, z: 2 }, facts: { brand: 'Test' }, factSources: { brand: 'user' },
  }))
  const scene = source.getRoot().listScenes()[0]!
  const points = source.createAccessor().setType('VEC3').setArray(new Float32Array([1.01,0,2,3,0,1,4,0,0]))
    .setBuffer(source.getRoot().listBuffers()[0])
  scene.addChild(source.createNode('point-cloud').setMesh(source.createMesh().addPrimitive(
    source.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', points))))
  const candidate = (label: string, x: number, z: number) => ({
    label, objectId: label + '-evidence', worldPos: { x, y: 0, z }, confidence: 0.8,
    evidence: { source: 'grounded-sam2', basis: 'visible-depth' }, cells5cm: [[x*20, 0, z*20, 2]],
  })
  const tags = new Map([['scan-a', {
    capture: [{ label: 'lamp', objectId: 'lamp_002', worldPos: {x:3,y:0,z:1}, confidence: 0.8 }],
    candidates: [candidate('sofa',1,2),candidate('lamp',3,1),candidate('chair',4,0)], warnings: [], summary: {},
  }]])
  const out = await composeWorldExport(world, new Map([['scan-a',source]]), { tags })
  const result = await readOutput(out.bytes)
  const sofa = nodeNamed(result, 'sofa_001').getExtras()
  assertEquals(sofa.label, 'Couch')
  assertEquals(sofa.facts, {brand:'Test'})
  assertEquals(sofa.fields, { seats: { type: 'integer', value: 3 } })
  assertEquals(sofa.captureWorldPos, {x:1,y:0,z:2})
  assertEquals(sofa.worldPos, sofa.scanPosition)
  assertEquals(sofa.reviewedByUser, true)
  assertEquals((sofa.observations3D as unknown[]).length, 1)
  assert(!result.getRoot().listNodes().some(n => n.getExtras().label === 'lamp'))
  const indices = nodeNamed(result, 'point-cloud').getMesh()!.listPrimitives()[0]!.getAttribute('_SCAN_TAG')!
  const ids = Array.from(indices.getArray()!)
  assertEquals(ids.slice(0,2), [0,0])
  assert(ids[2] > 0)
})

test('composeWorldExport: a person\'s fields go over the scan\'s key by key, and null brings the scan\'s value back (TAM-6)', async () => {
  // The Quest's own typed fields on the sofa, in its node's extras.
  const captured = { serial: { type: 'string', value: 'SN-1' }, bought: { type: 'date', value: '2024-05-01' } }
  const patch = (n: number, fields: EditPatch['fields']): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-test', scanId: 'scan-a', targetId: `scan-a:${SOFA_ID}:lod`, scope: 'object', createdAt: EXPORTED_AT, fields,
  })
  const exported = async (editPatches: EditPatch[]): Promise<unknown> => {
    const source = await readScanGlb(await taggedGlb({ fields: captured }))
    const world = makeWorld({ scans: [scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: LOCAL_TO_WORLD_A })], editPatches })
    const doc = await readOutput((await composeWorldExport(world, new Map([['scan-a', source]]), { exportedAt: EXPORTED_AT })).bytes)
    return nodeNamed(doc, 'sofa_001').getExtras()['fields']
  }
  const renumbered = [patch(1, { Serial: { type: 'string', value: 'SN-9' }, colour: { type: 'string', value: 'teal' } })]
  assertEquals(await exported(renumbered), {
    bought: { type: 'date', value: '2024-05-01' },
    Serial: { type: 'string', value: 'SN-9' },
    colour: { type: 'string', value: 'teal' },
  })
  assertEquals(await exported([...renumbered, patch(2, { Serial: null })]), {
    serial: { type: 'string', value: 'SN-1' },
    bought: { type: 'date', value: '2024-05-01' },
    colour: { type: 'string', value: 'teal' },
  })
})

/** A quarter turn about +Y, as the box of a detection the runtime saw sideways is turned. */
const QUARTER_TURN: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2]

/**
 * A scan GLB shaped as src/export/gltf.ts writes one: the sofa's node is its box (a centred 1.6 x 0.75 x 0.9 m mesh) at
 * the box's centre, turned as the box is, with the wireframe overlay (lines) under it. A point cloud beside it.
 */
async function exporterShapedGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const [hx, hy, hz] = [0.8, 0.375, 0.45]
  const corners = [-hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz, -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz]
  const triangles = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]
  const box = (mode: number) => doc.createPrimitive().setMode(mode as 1 | 4)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(corners)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(triangles)).setBuffer(buffer))
  const sofa = doc.createNode('sofa_001')
    .setMesh(doc.createMesh('sofa').addPrimitive(box(4)))
    .setTranslation([1, 0.375, 2])
    .setRotation(QUARTER_TURN)
    .setExtras({ label: 'sofa', objectId: SOFA_ID, objectType: 'detection' })
    .addChild(doc.createNode().setMesh(doc.createMesh('sofa-wire').addPrimitive(box(1))))
  const cloud = new Float32Array(3000)
  for (let i = 0; i < cloud.length; i++) cloud[i] = (i % 97) / 97
  const points = doc.createNode('point-cloud').setMesh(doc.createMesh('cloud').addPrimitive(
    doc.createPrimitive().setMode(0).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(cloud).setBuffer(buffer))))
  doc.createScene('scan').addChild(points).addChild(doc.createNode('Detections').addChild(sofa))
  return io().writeBinary(doc)
}

/** The child of `node` holding a triangle mesh: the hoisted box of an optimized scan, which the editor's LOD replaced. */
function hoistedBox(node: GltfNode): GltfNode {
  const found = node.listChildren().filter((child) => child.getMesh()?.listPrimitives().every((primitive) => primitive.getMode() === 4))
  assertEquals(found.length, 1, 'one hoisted box')
  return found[0]
}

/** `a · b`, column-major 4x4. */
function times(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = []
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    let sum = 0
    for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k]
    out.push(sum)
  }
  return out
}

/** A half-metre slide along x, an eighth of a turn about y, and half again as long, in the frame of the node moved. */
function gizmoMove(from: readonly number[]): number[] {
  const c = Math.cos(Math.PI / 4)
  const turn = [c, 0, -c, 0, 0, 1, 0, 0, c, 0, c, 0, 0.5, 0, 0, 1]
  const stretch = [1.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  return times(turn, times(from, stretch))
}

test('composeWorldExport: a moved tag keeps its turn and scale, in an upload\'s GLB and in the optimizer\'s (TAM-2)', async () => {
  const exportOf = async (bytes: Uint8Array, editPatches: EditPatch[]) => {
    const world = makeWorld({ scans: [scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: LOCAL_TO_WORLD_A })], editPatches })
    return readOutput((await composeWorldExport(world, new Map([['scan-a', await readScanGlb(bytes)]]), { exportedAt: EXPORTED_AT })).bytes)
  }
  const move = (n: number, matrix: number[], revertsPatchId?: string): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-test', scanId: 'scan-a', targetId: `scan-a:${SOFA_ID}:lod`, scope: 'object', createdAt: EXPORTED_AT,
    transform: { matrix }, ...(revertsPatchId ? { revertsPatchId } : {}),
  })

  // An upload's GLB: the editor's LOD took the sofa node's place, so the move is the node's own new matrix.
  const upload = await exporterShapedGlb()
  const captured = [...nodeNamed(await readScanGlb(upload), 'sofa_001').getMatrix()]
  const moved = gizmoMove(captured)
  let sofa = nodeNamed(await exportOf(upload, [move(1, moved)]), 'sofa_001')
  assertMatrixClose([...sofa.getMatrix()], moved, 'the sofa is turned, stretched and slid as the person left it')
  assertEquals(sofa.getExtras()['movedByHand'], true)

  // The optimizer's GLB, which the editor prefers: quantize hoisted the box into a child with its dequantization
  // transform, the editor's LOD took that child's place inside the sofa node, and the move is in the sofa's frame.
  const optimized = (await optimizeScan(upload)).optimized.bytes
  const source = nodeNamed(await readScanGlb(optimized), 'sofa_001')
  const node = [...source.getMatrix()]
  const lod = [...hoistedBox(source).getMatrix()]
  const lodMoved = gizmoMove(lod)
  sofa = nodeNamed(await exportOf(optimized, [move(1, lodMoved)]), 'sofa_001')
  // Where the editor drew the box: the sofa node, then the LOD as moved.
  assertMatrixClose(times([...sofa.getMatrix()], [...hoistedBox(sofa).getMatrix()]), times(node, lodMoved), 'the box is where the editor drew it')
  assertVec3Close([...sofa.getTranslation()], times(node, lodMoved).slice(12, 15), 'the sofa node sits at the box\'s new centre', 1e-6)
  assertEquals(sofa.getExtras()['movedByHand'], true)

  // Undoing the first move puts it back where the scan put it: not moved (the editor's undo sends that place).
  sofa = nodeNamed(await exportOf(optimized, [move(1, lodMoved), move(2, lod, 'patch-1')]), 'sofa_001')
  assertMatrixClose([...sofa.getMatrix()], node, 'the sofa is where the capture put it')
  assertEquals('movedByHand' in sofa.getExtras(), false)
})

test('composeWorldExport: a scan nobody edited is exported exactly as it was, with no edit revision', async () => {
  const source = await readScanGlb(await taggedGlb())
  const world = makeWorld({ scans: [scanManifest({ scanId: 'scan-a', name: 'Living room', filename: 'living.glb', localToWorld: LOCAL_TO_WORLD_A })] })
  const doc = await readOutput((await composeWorldExport(world, new Map([['scan-a', source]]), { exportedAt: EXPORTED_AT })).bytes)
  assertEquals(nodeNamed(doc, 'sofa_001').getExtras(), { label: 'sofa', objectId: SOFA_ID, objectType: 'detection' })
  assertEquals(nodeNamed(doc, 'lamp_002').getExtras()['label'], 'lamp')
  assertEquals('editRevision' in nodeNamed(doc, 'Living room').getExtras(), false)
})

test('a split removes the detached chair from the old Thing count, position and scans', async () => {
  const id = THING_CHAIR.thingId
  const world = makeWorld({
    things:[THING_CHAIR],
    thingObservations:['scan-a','scan-b'].map((s,i)=>({...observation(id,s,'obs-'+i),targetId:s+':chair:lod',
      worldPos:{x:i+1,y:1,z:1}})),
    sceneGraph:{revision:1,bindings:[],events:[],relations:[],annotations:[],separated:[{scanId:'scan-b',objectId:'chair'}]},
  })
  const before = JSON.stringify(world)
  const {doc} = await composeWorldDocument(world,new Map())
  const nodes = doc.getRoot().listNodes()
  const original = nodes.find(n=>n.getExtras().thingId===id)!
  assertEquals(original.getExtras().scanIds,['scan-a'])
  assertEquals(original.getExtras().observationCount,1)
  assertEquals(original.getTranslation(),[1,1,1])
  assertEquals(JSON.stringify(world),before)
})

test('a capture that absorbs a verified mask keeps its camera evidence without trusting GLB extras', async () => {
  const world = makeWorld({things:[],thingObservations:[]})
  const scan = world.scans[0]!
  const source = new Document()
  source.getRoot().setDefaultScene(source.createScene().addChild(source.createNode('decoy').setExtras({
    label:'other',objectId:'decoy',maskInputId:'rgbd_1',observations3D:[{meshInputId:'rgbd_1'}],
  })))
  const tags = {
    capture:[{objectId:'capture_1',label:'chair',worldPos:{x:1,y:.4,z:1},confidence:.8}],
    candidates:[{objectId:'rgbd_1',label:'chair',worldPos:{x:1.01,y:.4,z:1},confidence:.8,
      evidence:{source:'grounded-sam2',basis:'visible-depth',meshInputId:'rgbd_1',observations:[{
        maskSha256:'a'.repeat(64),imageSha256:'b'.repeat(64),index:1,file:'kf-00001.jpg',bboxPx:[1,1,99,99],
        width:100,height:100,depthCoverage:.8,depthSamples:120,detectorScore:.8,areaPx:900,
      }]}}],
    warnings:[],summary:{},
  }
  const {doc} = await composeWorldDocument(world,new Map([[scan.scanId,source]]),{
    onlyScanId:scan.scanId,tags:new Map([[scan.scanId,tags]]),graphInputOnly:true,
  })
  const graph = projectSceneGraph(world,collectSceneTags(doc,world,tags),true)
  const observations = graph.nodes.flatMap(n=>n.observations)
  assertEquals(observations.length,2)
  assertEquals(observations.find(o=>o.objectId==='decoy')?.sourceView,undefined)
  const chair = observations.find(o=>o.objectId==='capture_1')!
  assertEquals(chair.sourceView?.file,'kf-00001.jpg')
  assertEquals(chair.sourceView?.support?.maskSha256,'a'.repeat(64))
  assertEquals(chair.sourceView?.support?.source,'grounded-sam2')
  assertEquals(chair.source,'scan')
})

test('composeWorldExport: a scan with no name of its own is named by its room, in its node and in what the export warns', async () => {
  const session = 'sess-photo-20261228-055717-bf16d82f'
  const areas = [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' as const }]
  const sent = scanManifest({ scanId: 'scan-p', name: session, filename: `${session}.glb`, localToWorld: LOCAL_TO_WORLD_A, source: 'photo-ingest', areaId: 'kitchen' })
  const walk = scanManifest({ scanId: 'scan-w', name: 'room-scan-2026-12-28T05-55-02', filename: 'walk.glb', localToWorld: LOCAL_TO_WORLD_B, areaId: 'kitchen' })
  const named = scanManifest({ scanId: 'scan-n', name: 'Kitchen corner walk', filename: 'corner.glb', localToWorld: LOCAL_TO_WORLD_B, areaId: 'kitchen' })
  const missing = scanManifest({ scanId: 'scan-m', name: session, filename: 'missing.glb', localToWorld: LOCAL_TO_WORLD_B, source: 'photo-ingest', areaId: 'kitchen' })
  const world = makeWorld({ scans: [sent, walk, named, missing], things: [], thingObservations: [] })
  const scanGlbs = new Map([
    ['scan-p', await readScanGlb(await triangleGlb('floor-p', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-w', await readScanGlb(await triangleGlb('floor-w', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
    ['scan-n', await readScanGlb(await triangleGlb('floor-n', [0, 0, 0, 1, 0, 0, 0, 1, 0]))],
  ])
  const roots = async (options: Parameters<typeof composeWorldDocument>[2]) => {
    const { doc, warnings } = await composeWorldDocument(world, scanGlbs, { exportedAt: EXPORTED_AT, ...options })
    return { names: doc.getRoot().getDefaultScene()!.listChildren().map((node) => node.getName()), warnings }
  }
  const inRoom = await roots({ areas })
  assertEquals(inRoom.names, ['Kitchen', 'Kitchen', 'Kitchen corner walk'])
  assert(inRoom.warnings.some((warning) => warning.startsWith('No GLB for scan "Kitchen" (scan-m)')), inRoom.warnings.join('\n'))
  // With no rooms to read (or in none), each goes by what it is stored under, as before.
  assertEquals((await roots({})).names, [session, 'room-scan-2026-12-28T05-55-02', 'Kitchen corner walk'])
})
