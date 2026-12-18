/**
 * WP-2A scanner tags, the export: what a scan's GLB and its upload sidecar carry about each object and about the room.
 *
 *  - each detection node's extras gain facts, factSources, aiLabel, labelSource, origin, placement, sceneObjectId, obb and
 *    reviewedByUser; a node with a measured box is that box (not a placeholder), one with an estimated box is sized from
 *    it and still says it is an estimate;
 *  - each sidecar entry names its node (objectId) and carries the same fields, and the sidecar gains `sceneGraph`;
 *  - the room's planes and meshes are the `scene-planes` and `scene-meshes` groups, and no node in them has a `label`;
 *  - `floorY` is the floor plane's when the scene has one;
 *  - the Markdown summary lists each object's facts.
 *
 * exportToGLB runs for real, against stand-ins for FileReader, fetch and the store, as in wp-car5-sidecar-snapshot.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-2a-scanner-tags-export.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { exportToGLB, reviewedByUser } from '../../../src/export/gltf.ts'
import { ScanFrameEpochLog } from '../../../src/ar/frame-epoch.ts'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import { floorMark, rememberFloorMark, forgetFloorMark, reviewPhoneSync, SyncReviewChanged } from '../../../src/ar/floor-mark.ts'
import { phoneFloorHit } from '../../../src/ui/phone-sync.ts'
import { manualTagDetection } from '../../../src/scene/manual-tag.ts'
import { exportSessionSummary } from '../../../src/export/summary.ts'
import {
  MAX_SCENE_MESH_VERTICES, floorYOfScene, nodeNamePart, sceneGraphForSidecar, sceneMeshesGroup, triangulatePolygon,
} from '../../../src/export/scene-gltf.ts'
import type { DetectionStore } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { Pose, SceneCapability, SceneMeshGeometry } from '../../../src/ar/provider.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import type { ObjectBox, SceneGraphSummary, SceneMesh, ScenePlane } from '../../../src/world/types.ts'

// ── Shims and readers ──────────────────────────────────────────────────────────────────────────────

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then((buf) => { this.result = buf; this.onloadend?.() }, (err) => this.onerror?.(err))
  }
}
;(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader

interface Upload { glb: Uint8Array; metadata: Record<string, unknown> }
let lastUpload: Upload | null = null
;(globalThis as unknown as { fetch: unknown }).fetch = async (_url: string, init?: RequestInit) => {
  const body = init?.body as FormData | undefined
  const file = body?.get('file')
  const metadata = body?.get('metadata')
  if (file instanceof Blob && typeof metadata === 'string') {
    lastUpload = { glb: new Uint8Array(await file.arrayBuffer()), metadata: JSON.parse(metadata) as Record<string, unknown> }
  }
  return new Response(JSON.stringify({ filename: 'stored.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

interface GltfNode {
  name?: string
  extras?: Record<string, unknown>
  translation?: number[]
  rotation?: number[]
  matrix?: number[]
  mesh?: number
  children?: number[]
}

/** A node's position and rotation, from its matrix (GLTFExporter's default) or its TRS. Identity when it has neither. */
function poseOf(n: GltfNode): { t: number[]; q: number[] } {
  if (n.matrix) {
    const t = new THREE.Vector3()
    const q = new THREE.Quaternion()
    new THREE.Matrix4().fromArray(n.matrix).decompose(t, q, new THREE.Vector3())
    return { t: t.toArray(), q: q.toArray() }
  }
  return { t: n.translation ?? [0, 0, 0], q: n.rotation ?? [0, 0, 0, 1] }
}

const closeAll = (a: number[], b: number[], eps = 1e-5) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps)
interface Gltf {
  nodes?: GltfNode[]
  meshes?: Array<{ primitives: Array<{ attributes: Record<string, number>; indices?: number }> }>
  accessors?: Array<{ count: number; min?: number[]; max?: number[] }>
  scenes?: Array<{ extras?: Record<string, unknown> }>
}

function gltfOf(glb: Uint8Array): Gltf {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  const jsonLength = view.getUint32(12, true)
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Gltf
}

function node(gltf: Gltf, name: string): GltfNode {
  const found = (gltf.nodes ?? []).find((n) => n.name === name)
  assert.ok(found, `node ${name} is in the GLB`)
  return found
}

function positionsOf(gltf: Gltf, n: GltfNode): { count: number; min: number[]; max: number[]; indices: number | null } {
  assert.notEqual(n.mesh, undefined, `${n.name} has a mesh`)
  const primitive = gltf.meshes![n.mesh!]!.primitives[0]!
  const accessor = gltf.accessors![primitive.attributes['POSITION']!]!
  return {
    count: accessor.count,
    min: accessor.min ?? [],
    max: accessor.max ?? [],
    indices: primitive.indices === undefined ? null : gltf.accessors![primitive.indices]!.count,
  }
}

const close = (a: number, b: number, eps = 1e-5) => Math.abs(a - b) <= eps

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────────

function detection(label: string, extra: Partial<WorldDetection> = {}): WorldDetection {
  return {
    label,
    confidence: 0.9,
    description: `a ${label}`,
    bbox: [0.1, 0.1, 0.4, 0.4],
    detectionId: `det-${label}`,
    observations: [],
    lastSeenAt: 1,
    worldPos: { x: 0, y: 0.5, z: -2 },
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    captureTimestamp: 1_787_174_311_700,
    captureIndex: 3,
    ...extra,
  }
}

function storeOf(entries: Array<[string, WorldDetection]>): DetectionStore {
  const detections = new Map(entries)
  return { sessionId: 'sess-x', serverSessionOfThisRun: null, detections, currentRunDetections: () => detections } as unknown as DetectionStore
}

function cloud(): PointCloud {
  const positions = new Float32Array(30).map((_, i) => (i % 3 === 1 ? 0.5 : i * 0.02))
  return {
    count: 10,
    toFloat32Array: () => positions,
    boundingBox: () => ({ min: { x: 0, y: 0.5, z: -1 }, max: { x: 1, y: 0.5, z: 0 } }),
    estimateFloorY: () => 0.5,
  } as unknown as PointCloud
}

const POSES: Pose[] = [0, -0.5].map((z) => ({ position: { x: 0, y: 1.5, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } }))

const FLOOR: ScenePlane = {
  id: 'plane-1', semanticLabel: 'floor', rawSemanticLabel: 'floor', orientation: 'horizontal',
  pose: { position: { x: 0.5, y: -0.02, z: -1.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  polygon: [[-2, -1.5], [2, -1.5], [2, 1.5], [-2, 1.5]],
  outline: [[-1.5, -0.02, -3], [2.5, -0.02, -3], [2.5, -0.02, 0], [-1.5, -0.02, 0]],
  areaM2: 12, source: 'webxr',
}

const HALF_TURN_X = { x: Math.sin(Math.PI / 4), y: 0, z: 0, w: Math.cos(Math.PI / 4) }

const WALL: ScenePlane = {
  id: 'plane-2', semanticLabel: 'wall', rawSemanticLabel: 'WALL_FACE', orientation: 'vertical',
  pose: { position: { x: 0, y: 1.2, z: -3 }, rotation: HALF_TURN_X },
  polygon: [[-2, -1.2], [2, -1.2], [2, 1.2], [-2, 1.2]],
  outline: [[-2, 0, -3], [2, 0, -3], [2, 2.4, -3], [-2, 2.4, -3]],
  areaM2: 9.6, source: 'webxr',
}

const ROOM_MESH: SceneMesh = {
  id: 'mesh-9', semanticLabel: null, rawSemanticLabel: 'global mesh',
  pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  boundsLocal: { min: { x: 0, y: 0, z: -1 }, max: { x: 1, y: 1, z: 0 } }, vertexCount: 4, triangleCount: 2, source: 'webxr',
}

const ROOM_GEOMETRY: SceneMeshGeometry = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, -1, 0, 1, -1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
}

function sceneOf(parts: Partial<SceneGraphSummary>, geometry: Record<string, SceneMeshGeometry> = {}): SceneCapability {
  const summary: SceneGraphSummary = { version: 1, source: 'webxr', floorY: null, ceilingY: null, planes: [], meshes: [], volumes: [], ...parts }
  return {
    snapshot: () => structuredClone(summary),
    meshGeometry: (id) => geometry[id] ?? null,
    counts: () => ({ planes: summary.planes.length, meshes: summary.meshes.length, volumes: summary.volumes.length }),
    roomSetupAvailable: false,
    startRoomSetup: async () => false,
    onChange: () => () => {},
  }
}

async function exported(entries: Array<[string, WorldDetection]>, sceneGraph?: SceneCapability): Promise<{ gltf: Gltf; metadata: Record<string, unknown> }> {
  lastUpload = null
  const log = console.log
  console.log = () => {}
  try {
    await exportToGLB({ store: storeOf(entries), pointCloud: cloud(), poseHistory: POSES, ...(sceneGraph ? { sceneGraph } : {}) }, { download: false, upload: true })
  } finally {
    console.log = log
  }
  assert.ok(lastUpload, 'the export reached the upload')
  const upload = lastUpload as Upload
  return { gltf: gltfOf(upload.glb), metadata: upload.metadata }
}

const MEASURED: ObjectBox = {
  center: { x: 1, y: 0.37, z: -2 },
  rotation: { x: 0, y: Math.sin(Math.PI / 8), z: 0, w: Math.cos(Math.PI / 8) },
  size: { x: 1.2, y: 0.74, z: 0.6 },
  basis: 'scene-volume',
}

// ── Detection nodes ────────────────────────────────────────────────────────────────────────────────

test('a model\'s detection carries its facts with every source spelled out, its labels\' provenance and its placement', async () => {
  const lamp = detection('lamp', {
    aiLabel: 'lamp', labelSource: 'vision', origin: 'vision', placement: 'hit-test',
    facts: { heightMm: 1500, colors: ['black'] }, factSources: { heightMm: 'vision' },
  })
  const { gltf } = await exported([['lamp:k', lamp]])
  const extras = node(gltf, 'lamp_001').extras!
  assert.deepEqual(extras['facts'], { heightMm: 1500, colors: ['black'] })
  assert.deepEqual(extras['factSources'], { heightMm: 'vision', colors: 'vision' }, 'a fact with no recorded source is the model\'s')
  assert.equal(extras['aiLabel'], 'lamp')
  assert.equal(extras['labelSource'], 'vision')
  assert.equal(extras['origin'], 'vision')
  assert.equal(extras['placement'], 'hit-test')
  assert.equal(extras['reviewedByUser'], false)
  assert.equal('obb' in extras, false)
  assert.equal(extras['dimensionsEstimated'], true)
  assert.equal(extras['dimensionsBasis'], 'placeholder')
  assert.equal(extras['placeholder'], true)
})

test('a detection from before these fields existed is written as the model\'s, and its first sighting names the AI label', async () => {
  const legacy = detection('chair', {
    label: 'armchair',
    observations: [{ observationId: 'o', sessionId: 's', label: 'chair', confidence: 0.8, description: '', bbox: [0, 0, 1, 1], worldPos: { x: 0, y: 0, z: 0 }, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1 }],
  })
  const { gltf } = await exported([['k', legacy]])
  const extras = node(gltf, 'armchair_001').extras!
  assert.equal(extras['aiLabel'], 'chair')
  assert.equal(extras['labelSource'], 'vision')
  assert.equal(extras['origin'], 'vision')
  assert.equal('facts' in extras, false)
})

test('reviewedByUser is true once any field came from a person', async () => {
  assert.equal(reviewedByUser({ origin: 'user' }), true)
  assert.equal(reviewedByUser({ labelSource: 'user' }), true)
  assert.equal(reviewedByUser({ descriptionSource: 'user' }), true)
  assert.equal(reviewedByUser({ factSources: { massG: 'user' } }), true)
  assert.equal(reviewedByUser({ origin: 'scene', labelSource: 'scene', factSources: { lengthMm: 'measured' } }), false)
  const { gltf } = await exported([['k', detection('lamp', { description: 'grandma\'s', descriptionSource: 'user' })]])
  assert.equal(node(gltf, 'lamp_001').extras!['reviewedByUser'], true)
  assert.equal(node(gltf, 'lamp_001').extras!['descriptionSource'], 'user')
})

test('a node with a measured box is that box: placed, turned and sized by it, and no placeholder', async () => {
  const table = detection('table', {
    origin: 'scene', labelSource: 'scene', placement: 'scene-volume', sceneObjectId: 'vol-table', obb: MEASURED,
    worldPos: { ...MEASURED.center }, confidence: 1,
  })
  const { gltf } = await exported([['scene:vol-table', table]])
  const n = node(gltf, 'table_001')
  const { t, q } = poseOf(n)
  assert.ok(closeAll(t, [1, 0.37, -2]), `placed at the box's centre: ${t}`)
  assert.ok(closeAll(q, [0, MEASURED.rotation.y, 0, MEASURED.rotation.w]), `turned by the box's rotation: ${q}`)
  const span = positionsOf(gltf, n)
  assert.ok(close(span.max[0]! - span.min[0]!, 1.2) && close(span.max[1]! - span.min[1]!, 0.74) && close(span.max[2]! - span.min[2]!, 0.6))
  const extras = n.extras!
  assert.equal(extras['dimensionsEstimated'], false)
  assert.equal(extras['dimensionsBasis'], 'scene-volume')
  assert.equal(extras['placeholder'], false)
  assert.deepEqual(extras['obb'], MEASURED)
  assert.equal(extras['origin'], 'scene')
  assert.equal(extras['sceneObjectId'], 'vol-table')
  assert.equal('aiLabel' in extras, false, 'no model named the room setup\'s table')
})

test('a node with a box estimated from the 2D box is sized by it, and still says it is an estimate', async () => {
  const estimate: ObjectBox = { center: { x: 0, y: 1, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 0.4, y: 0.5, z: 0.4 }, basis: 'bbox-at-distance' }
  const { gltf } = await exported([['k', detection('lamp', { placement: 'scene-plane', obb: estimate })]])
  const n = node(gltf, 'lamp_001')
  const span = positionsOf(gltf, n)
  assert.ok(close(span.max[1]! - span.min[1]!, 0.5))
  assert.equal(n.extras!['dimensionsEstimated'], true)
  assert.equal(n.extras!['dimensionsBasis'], 'bbox-at-distance')
  assert.equal(n.extras!['placeholder'], true)
})

test('a box that is not usable is ignored and the placeholder is drawn', async () => {
  const broken: ObjectBox = { center: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 0 }, size: { x: 1, y: 1, z: 1 }, basis: 'scene-volume' }
  const { gltf } = await exported([['k', detection('lamp', { obb: broken })]])
  const extras = node(gltf, 'lamp_001').extras!
  assert.equal(extras['placeholder'], true)
  assert.equal('obb' in extras, false)
})

// ── The sidecar ────────────────────────────────────────────────────────────────────────────────────

test('each sidecar entry names its GLB node and carries the same facts, provenance, placement and box', async () => {
  const lamp = detection('lamp', {
    aiLabel: 'lamp', labelSource: 'user', label: 'reading lamp', origin: 'vision', placement: 'point-cloud',
    facts: { heightMm: 1500 }, factSources: { heightMm: 'user' }, captureIndex: 7,
  })
  const table = detection('table', { origin: 'scene', labelSource: 'scene', placement: 'scene-volume', sceneObjectId: 'vol-table', obb: MEASURED, captureIndex: undefined })
  const { gltf, metadata } = await exported([['a', lamp], ['b', table]])
  const entries = metadata['detections'] as Array<Record<string, unknown>>
  assert.equal(entries.length, 2)
  const names = entries.map((e) => e['objectId'])
  assert.deepEqual(names, ['reading_lamp_001', 'table_002'])
  for (const entry of entries) {
    const extras = node(gltf, String(entry['objectId'])).extras!
    for (const key of ['facts', 'factSources', 'aiLabel', 'labelSource', 'origin', 'placement', 'sceneObjectId', 'obb']) {
      assert.deepEqual(entry[key], extras[key], `${String(entry['objectId'])}.${key}`)
    }
  }
  const first = entries[0]!
  assert.equal(first['description'], 'a lamp')
  assert.deepEqual(first['worldRot'], { x: 0, y: 0, z: 0, w: 1 })
  assert.equal(first['captureIndex'], 7)
  assert.equal('captureIndex' in entries[1]!, false, 'omitted, not null, when there is none')
})

test('a room volume a person deleted from the scan stays out of the sidecar\'s sceneGraph, so the floor plan does not draw it again', async () => {
  const volume = (id: string, label: string, x: number) => ({
    id, semanticLabel: label, rawSemanticLabel: label.toUpperCase(), source: 'webxr' as const,
    center: { x, y: 0.4, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1, y: 0.8, z: 0.6 },
  })
  const kept = volume('vol-table', 'table', 1)
  const deleted = volume('vol-couch', 'sofa', -1)
  const structure = volume('vol-wall', 'wall', 0)
  const flat = { ...volume('vol-flat', 'table', 2), size: { x: 1, y: 0, z: 1 } }
  // The table is still an object in the scan (its scene record); the couch's record was deleted by a person.
  const table = detection('table', { origin: 'scene', labelSource: 'scene', placement: 'scene-volume', sceneObjectId: 'vol-table', obb: MEASURED })
  const { metadata } = await exported([['scene:vol-table', table]], sceneOf({ volumes: [kept, deleted, structure, flat], planes: [FLOOR] }))
  const scene = metadata['sceneGraph'] as SceneGraphSummary
  assert.deepEqual(scene.volumes.map((v) => v.id), ['vol-table', 'vol-wall', 'vol-flat'],
    'the deleted couch is gone; a volume that is never an object (structure, a flat box) is kept as it was')
  assert.equal(scene.planes.length, 1, 'planes are untouched')
})

test('a scan with no scene writes no scene groups and no sceneGraph key, as before', async () => {
  const { gltf, metadata } = await exported([['k', detection('lamp')]])
  assert.equal('sceneGraph' in metadata, false)
  assert.equal((gltf.nodes ?? []).some((n) => n.name === 'scene-planes' || n.name === 'scene-meshes'), false)
  assert.equal(gltf.scenes?.[0]?.extras?.['floorY'], 0.5, 'the cloud\'s floor')
})

// ── The room's planes and meshes ───────────────────────────────────────────────────────────────────

test('each plane is a node of scene-planes: named by its tag, posed by its pose, its polygon triangulated, no label', async () => {
  const { gltf, metadata } = await exported([['k', detection('lamp')]], sceneOf({ planes: [FLOOR, WALL] }))
  const floor = node(gltf, 'plane-floor-1')
  const floorPose = poseOf(floor)
  assert.ok(closeAll(floorPose.t, [0.5, -0.02, -1.5]), `the floor's pose: ${floorPose.t}`)
  assert.ok(closeAll(floorPose.q, [0, 0, 0, 1]), 'no turn for a floor in the scan frame')
  const geometry = positionsOf(gltf, floor)
  assert.equal(geometry.count, 4)
  assert.equal(geometry.indices, 6, 'two triangles')
  assert.ok(close(geometry.min[1]!, 0) && close(geometry.max[1]!, 0), 'flat in the plane\'s own x, z')
  assert.deepEqual(floor.extras, {
    type: 'xr_plane', planeId: 'plane-1', semanticLabel: 'floor', rawSemanticLabel: 'floor', orientation: 'horizontal',
    polygon: FLOOR.polygon, outline: FLOOR.outline, areaM2: 12, source: 'webxr', sessionId: null, capturedAt: floor.extras!['capturedAt'],
  })
  const wallPose = poseOf(node(gltf, 'plane-wall-2'))
  assert.ok(closeAll(wallPose.t, [0, 1.2, -3]))
  assert.ok(closeAll(wallPose.q, [HALF_TURN_X.x, 0, 0, HALF_TURN_X.w]), `the wall's turn: ${wallPose.q}`)
  for (const n of gltf.nodes ?? []) {
    const type = n.extras?.['type']
    if (type === 'xr_plane' || type === 'xr_mesh' || type === 'scene_planes' || type === 'scene_meshes') {
      assert.equal('label' in (n.extras ?? {}), false, `${n.name} has no label key`)
    }
  }
  const sidecar = metadata['sceneGraph'] as SceneGraphSummary
  assert.deepEqual(sidecar.planes.map((p) => p.id), ['plane-1', 'plane-2'])
  assert.equal(gltf.scenes?.[0]?.extras?.['floorY'], -0.02, 'the floor plane is the floor, not the cloud\'s fit')
})

test('a kept mesh is a node of scene-meshes in the scan frame, named in the sidecar; one with no geometry is listed only', async () => {
  const sofaMesh: SceneMesh = { ...ROOM_MESH, id: 'mesh-10', semanticLabel: 'sofa', rawSemanticLabel: 'couch' }
  const { gltf, metadata } = await exported([], sceneOf({ meshes: [ROOM_MESH, sofaMesh] }, { 'mesh-9': ROOM_GEOMETRY }))
  const room = node(gltf, 'mesh-room-1')
  const roomPose = poseOf(room)
  assert.ok(closeAll(roomPose.t, [0, 0, 0]) && closeAll(roomPose.q, [0, 0, 0, 1]), 'the identity: its vertices are already in the scan frame')
  const geometry = positionsOf(gltf, room)
  assert.equal(geometry.count, 4)
  assert.equal(geometry.indices, 6)
  assert.deepEqual(room.extras, {
    type: 'xr_mesh', meshId: 'mesh-9', semanticLabel: null, rawSemanticLabel: 'global mesh', vertexCount: 4, triangleCount: 2,
    source: 'webxr', sessionId: null, capturedAt: room.extras!['capturedAt'],
  })
  const sidecar = metadata['sceneGraph'] as SceneGraphSummary
  assert.equal(sidecar.meshes.find((m) => m.id === 'mesh-9')?.glbNode, 'mesh-room-1')
  assert.equal('glbNode' in (sidecar.meshes.find((m) => m.id === 'mesh-10') ?? {}), false)
  assert.equal(JSON.stringify(sidecar).includes('positions'), false, 'no vertices in the sidecar')
})

test('the meshes kept stop at the vertex cap, and a mesh with indices past its vertices is not kept', () => {
  const mesh = (id: string): SceneMesh => ({ ...ROOM_MESH, id })
  const geometry: Record<string, SceneMeshGeometry> = {
    a: ROOM_GEOMETRY,
    b: ROOM_GEOMETRY,
    c: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    bad: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]), indices: new Uint32Array([0, 1, 5]) },
  }
  const log = console.log
  console.log = () => {}
  try {
    const { group, kept } = sceneMeshesGroup([mesh('bad'), mesh('a'), mesh('b'), mesh('c')], (id) => geometry[id] ?? null, { sessionId: null, capturedAt: 'now' }, 7)
    assert.deepEqual([...kept.keys()], ['a', 'c'], 'b would pass 7 vertices; c still fits after it')
    assert.equal(group?.children.length, 2)
    assert.equal(MAX_SCENE_MESH_VERTICES, 200_000)
  } finally {
    console.log = log
  }
})

test('triangulatePolygon winds every triangle to face +Y, whichever way the polygon runs, and refuses one with no area', () => {
  const faceUp = (t: { positions: Float32Array; indices: Uint32Array }) => {
    for (let i = 0; i < t.indices.length; i += 3) {
      const [a, b, c] = [t.indices[i]!, t.indices[i + 1]!, t.indices[i + 2]!].map((k) => [t.positions[k * 3]!, t.positions[k * 3 + 2]!])
      const ny = (b![1]! - a![1]!) * (c![0]! - a![0]!) - (b![0]! - a![0]!) * (c![1]! - a![1]!)
      if (!(ny > 0)) return false
    }
    return true
  }
  const ccw = triangulatePolygon([[0, 0], [1, 0], [1, 1], [0.5, 1.5], [0, 1]])
  const cw = triangulatePolygon([[0, 1], [0.5, 1.5], [1, 1], [1, 0], [0, 0]])
  assert.ok(ccw && cw)
  assert.equal(ccw.indices.length, 9)
  assert.ok(faceUp(ccw) && faceUp(cw))
  const closed = triangulatePolygon([[0, 0], [1, 0], [1, 1], [0, 0]])
  assert.equal(closed?.positions.length, 9, 'a closing point equal to the first is dropped')
  assert.equal(triangulatePolygon([[0, 0], [1, 1], [2, 2]]), null)
  assert.equal(triangulatePolygon([[0, 0], [1, 0]]), null)
  assert.equal(triangulatePolygon([[0, 0], [1, NaN], [1, 1]]), null)
})

test('the sidecar\'s scene stays under its size: outlines go first, then the records past what fits', () => {
  const planes = Array.from({ length: 40 }, (_, i) => ({ ...FLOOR, id: `p${i}` }))
  const summary: SceneGraphSummary = { version: 1, source: 'webxr', floorY: 0, ceilingY: null, planes, meshes: [ROOM_MESH], volumes: [] }
  const warn = console.warn
  console.warn = () => {}
  try {
    const full = JSON.stringify(sceneGraphForSidecar(summary, new Map())).length
    const noOutlines = sceneGraphForSidecar(summary, new Map(), full - 1)
    assert.ok(noOutlines.planes.every((p) => p.outline.length === 0))
    assert.equal(noOutlines.planes.length, 40)
    const trimmed = sceneGraphForSidecar(summary, new Map(), 2000)
    assert.ok(JSON.stringify(trimmed).length <= 2000)
    assert.ok(trimmed.planes.length < 40)
  } finally {
    console.warn = warn
  }
})

test('floorYOfScene takes the summary\'s floor, else the lowest floor plane, else none', () => {
  const base: SceneGraphSummary = { version: 1, source: 'webxr', floorY: null, ceilingY: null, planes: [], meshes: [], volumes: [] }
  assert.equal(floorYOfScene({ ...base, floorY: 0.01, planes: [FLOOR] }), 0.01)
  assert.equal(floorYOfScene({ ...base, planes: [WALL, FLOOR, { ...FLOOR, id: 'f2', pose: { ...FLOOR.pose, position: { x: 0, y: -0.1, z: 0 } } }] }), -0.1)
  assert.equal(floorYOfScene({ ...base, planes: [WALL] }), null)
  assert.equal(floorYOfScene(null), null)
  assert.equal(nodeNamePart('light-fixture', 'x'), 'light_fixture')
  assert.equal(nodeNamePart(null, 'unlabelled'), 'unlabelled')
})

// ── The Markdown summary ───────────────────────────────────────────────────────────────────────────

test('the summary lists each object\'s facts, and where a tag came from instead of a confidence', async () => {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = { document: g['document'], create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  let markdown: Blob | null = null
  g['document'] = { createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) }
  URL.createObjectURL = (blob: Blob | MediaSource) => { markdown = blob as Blob; return 'blob:summary' }
  URL.revokeObjectURL = () => {}
  try {
    const store = {
      ...storeOf([
        ['a', detection('sofa', { facts: { name: 'grey sofa', lengthMm: 2000, widthMm: 900, heightMm: 800, massG: 40000, colors: ['grey'] } })],
        ['b', detection('lamp', { origin: 'user', labelSource: 'user' })],
      ]),
      startedAt: Date.now(),
      captureCounts: () => ({ total: 1, pending: 0, inferred: 1, failed: 0, unusable: 0, retained: 1 }),
    } as unknown as DetectionStore
    await exportSessionSummary({ store, pointCloud: cloud(), poseHistory: POSES, captureCount: 1 })
  } finally {
    g['document'] = saved.document
    URL.createObjectURL = saved.create
    URL.revokeObjectURL = saved.revoke
  }
  assert.ok(markdown)
  const text = await (markdown as Blob).text()
  assert.match(text, /\| Description \| Facts \|/)
  assert.match(text, /grey sofa · 2 × 0\.9 × 0\.8 m · 40 kg · grey/)
  assert.match(text, /\*\*lamp\*\* \| tagged \|/)
})

test('Finish uploads the measured native phone direction and frame with its user tag, until deleted', async () => {
  for (const engine of ['arkit', 'arcore'] as const) {
    const scene = new NativeScene(engine)
    scene.onPlanes({ timestamp: 10, planes: [{
      id: 'f', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1.5, -1], rotation: [0, 0, 0, 1],
      polygon: [-2, -2, 2, -2, 2, 2, -2, 2],
    }] }, 4)
    const first = phoneFloorHit(scene.snapshot(), 4, { x: 0, y: -1.48, z: 0 })!
    const second = phoneFloorHit(scene.snapshot(), 4, { x: 0, y: -1.5, z: -2 })!
    const mark = floorMark(first, second)!
    rememberFloorMark(scene, mark)
    const tag = manualTagDetection({ worldPos: mark.position, label: mark.label, now: 123, sessionId: 'sess-x' })!
    const { gltf, metadata } = await exported([['point', tag]], scene)
    const room = metadata.sceneGraph as SceneGraphSummary & { syncAnchor?: unknown; epoch?: number }
    assert.equal(room.floorY, -1.5)
    assert.equal(room.epoch, 4)
    assert.deepEqual(room.syncAnchor, {
      position: { x: 0, y: -1.5, z: 0 }, forward: { x: 0, y: 0, z: -1 }, epoch: 4, label: 'Sync point',
    })
    assert.ok(gltf.nodes!.some((n) => n.extras?.label === 'Sync point' && n.extras.origin === 'user'))
    const deleted = await exported([], scene)
    assert.equal('syncAnchor' in (deleted.metadata.sceneGraph as object), false)
    for (const [x, y, valid] of [[0, -1.40, false], [2.04, -1.50, false], [0, -1.45, true]] as const) {
      scene.onPlanes({ timestamp: 20, planes: [{
        id: 'f', type: 'HORIZONTAL_UPWARD_FACING', position: [x, y, -1], rotation: [0, 0, 0, 1],
        polygon: [-2, -2, 2, -2, 2, 2, -2, 2],
      }] }, 4)
      const saved = await exported([['point', tag]], scene)
      const graph = saved.metadata.sceneGraph as object
      assert.equal('syncAnchor' in graph, valid)
      assert.equal('epoch' in graph, valid)
      assert.ok(saved.gltf.nodes!.some((n) => n.extras?.label === 'Sync point' && n.extras.origin === 'user'))
    }
  }
})

for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' Finish pins the reviewed floor and tag through four tracking changes and late photo results', async () => {
    const scene = new NativeScene(engine)
    const floor = (epoch: number, y: number) => scene.onPlanes({ timestamp: epoch + 10, planes: [{
      id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, y, -1], rotation: [0, 0, 0, 1],
      polygon: [-2, -2, 2, -2, 2, 2, -2, 2],
    }] }, epoch)
    floor(1, -1.5)
    const origin = { x: 0, y: -1.5, z: 0 }
    const mark = floorMark({ epoch: 1, position: origin }, { epoch: 1, position: { ...origin, z: -1 } })!
    rememberFloorMark(scene, mark)
    const tag = manualTagDetection({ worldPos: origin, label: mark.label, now: 123, sessionId: 'sess-x' })!
    const store = storeOf([['point', tag]])
    const frames = { ...new ScanFrameEpochLog().snapshot(), currentEpoch: 1 }
    const reviewedSync = reviewPhoneSync(scene, frames, store.currentRunDetections(), 'point')!
    assert.ok(reviewedSync)
    assert.equal(reviewPhoneSync(scene, frames, store.currentRunDetections(), 'removed'), null)
    assert.equal(reviewPhoneSync(scene, { ...frames, currentEpoch: 2 }, store.currentRunDetections(), 'point'), null)
    floor(1, -1.72)
    assert.equal(reviewPhoneSync(scene, frames, store.currentRunDetections(), 'point'), null)
    forgetFloorMark(scene)
    for (const epoch of [2, 3, 4, 5]) {
      await Promise.resolve()
      floor(epoch, -1.8)
    }
    store.currentRunDetections().set('later', detection('oven'))
    const data = { store, pointCloud: cloud(), poseHistory: POSES, sceneGraph: scene, reviewedSync, frameEpochs: { ...frames, currentEpoch: 5 } }
    const options = { download: false, upload: true }
    await exportToGLB(data, options)
    const upload = lastUpload as Upload
    const gltf = gltfOf(upload.glb)
    assert.deepEqual(gltf.scenes![0]!.extras!.syncAnchor, mark)
    assert.deepEqual(gltf.scenes![0]!.extras!.frameEpochs, frames)
    const graph = upload.metadata.sceneGraph as Record<string, unknown>
    assert.deepEqual(graph.syncAnchor, mark)
    assert.equal(graph.epoch, 1)
    assert.equal(graph.floorY, -1.5)
    assert.deepEqual(upload.metadata.frameEpochs, frames)
    assert.deepEqual(upload.metadata.labels, ['Sync point', 'oven'])
    assert.ok(gltf.nodes!.some(n => n.extras?.label === 'Sync point' && n.extras.origin === 'user'))
    assert.deepEqual((upload.metadata.detections as WorldDetection[])[0]!.worldPos, origin)
    store.currentRunDetections().delete('point')
    await assert.rejects(exportToGLB(data, options), SyncReviewChanged)
    store.currentRunDetections().set('point', { ...tag, worldPos: { ...origin, x: 0.5 } })
    await assert.rejects(exportToGLB(data, options), SyncReviewChanged)
    assert.equal(lastUpload, upload)
  })
}
