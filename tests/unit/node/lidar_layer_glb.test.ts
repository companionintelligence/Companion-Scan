/**
 * The LiDAR layer as `exportToGLB` writes it into a scan's GLB.
 *
 * Three things are held here, each against the real exporter and a real glTF reader, and not against a fixture that says what
 * the exporter should have made:
 *
 *  1. The layer is off unless a walk kept points. An export with no LiDAR cloud, a null one, or an empty one has the nodes,
 *     the scene extras and the upload sidecar it had before the layer existed: the shipped app's file does not change. The
 *     node list pinned below is what `src/export/gltf.ts` wrote on origin/main before the layer, for this scan.
 *  2. With points, the file gains one group, `lidar-points`, with one THREE.Points child for each tracking epoch, whose
 *     attributes are the ones src/shared/lidar-glb.ts names and none of them 16-bit.
 *  3. The scene extras and the sidecar both say what the layer is, from the one reading of the cloud the group was built from.
 *
 * What the server's optimize pass leaves of the layer is lidar_layer_optimize.test.ts's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_glb.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Accessor, Primitive } from '@gltf-transform/core'
import { LIDAR_CONFIDENCE_BYTES, LidarCloud } from '../../../src/scene/lidar-cloud.ts'
import { LIDAR_GROUP_NAME, LIDAR_NODE_TYPE, LIDAR_SOURCE_ID, lidarNodeName } from '../../../src/shared/lidar-glb.ts'
import {
  FEATURE_POINTS,
  SESSION_ID,
  exportIo,
  exportScan,
  extrasOf,
  glbJson,
  keysOf,
  lidarPoints,
  nodeOutline,
  twoEpochCloud,
  typeOf,
} from './support/lidar-fixture.ts'

// ─── 1. Off unless a walk kept points ──────────────────────────────────────

/** The nodes of a scan with the detections and the cloud and a path, as `src/export/gltf.ts` wrote them before the layer existed. */
const NODES_WITHOUT_THE_LAYER = [
  'Floor_Ground >1',
  'Room_Unknown >4',
  'point-cloud*',
  'camera-path*',
  'floor-plane*',
  'detections >2',
  'chair_001* >1',
  '(unnamed)*',
  'lamp_002* >1',
  '(unnamed)*',
]

test('an export with no LiDAR cloud has exactly the nodes it had before the layer existed', async () => {
  const without = await exportScan()
  assert.deepEqual(nodeOutline(without.glb), NODES_WITHOUT_THE_LAYER)
  const json = glbJson(without.glb)
  assert.deepEqual([json.meshes.length, json.accessors.length, (json.materials ?? []).length], [7, 23, 7])
})

test('a null cloud and an empty one export the same file structure, scene extras and sidecar as no cloud', async () => {
  const without = await exportScan()
  for (const [name, cloud] of [['null', null], ['an empty cloud', new LidarCloud()]] as const) {
    const other = await exportScan(cloud)
    assert.deepEqual(nodeOutline(other.glb), nodeOutline(without.glb), `${name}: the nodes`)
    assert.deepEqual(keysOf(other.scene), keysOf(without.scene), `${name}: the scene extras' keys`)
    assert.deepEqual(keysOf(other.sidecar), keysOf(without.sidecar), `${name}: the sidecar's keys`)
    assert.equal(other.glb.byteLength, without.glb.byteLength, `${name}: the size of the file`)
  }
})

test('with the layer off, neither the scene extras nor the sidecar says anything of it, and no node is of it', async () => {
  const without = await exportScan()
  for (const record of [without.scene, without.sidecar]) {
    assert.deepEqual(Object.keys(record).filter((key) => /lidar/i.test(key)), [])
  }
  assert.equal(/lidar/i.test(JSON.stringify(glbJson(without.glb))), false, 'the word is nowhere in the file')
})

// ─── 2. With points ────────────────────────────────────────────────────────

test('with points the file gains one `lidar-points` group in the room, beside `point-cloud`, with a Points child for each epoch', async () => {
  const cloud = twoEpochCloud()
  const { glb } = await exportScan(cloud)
  assert.deepEqual(nodeOutline(glb), [
    'Floor_Ground >1',
    'Room_Unknown >5',
    'point-cloud*',
    `${LIDAR_GROUP_NAME} >2`,
    `${lidarNodeName(0)}*`,
    `${lidarNodeName(1)}*`,
    'camera-path*',
    'floor-plane*',
    'detections >2',
    'chair_001* >1',
    '(unnamed)*',
    'lamp_002* >1',
    '(unnamed)*',
  ])
  const doc = await exportIo.readBinary(glb)
  const group = doc.getRoot().listNodes().find((node) => node.getName() === LIDAR_GROUP_NAME)!
  assert.equal(group.getParentNode()?.getName(), 'Room_Unknown')
  assert.equal(group.getParentNode()?.getParentNode()?.getName(), 'Floor_Ground')
  assert.deepEqual(group.listChildren().map((child) => child.getName()), [lidarNodeName(0), lidarNodeName(1)])
})

test('each epoch is a POINTS primitive of float32 positions, normalized 8-bit colours and normalized 8-bit confidence, and no 16-bit attribute', async () => {
  const cloud = twoEpochCloud()
  const { glb } = await exportScan(cloud)
  const doc = await exportIo.readBinary(glb)
  const layers = lidarPoints(doc)
  assert.deepEqual(layers.map((layer) => layer.epoch), [0, 1])
  const expected = cloud.toEpochData()
  layers.forEach(({ primitive, epoch }, k) => {
    const label = `epoch ${epoch}`
    assert.equal(primitive.getMode(), Primitive.Mode.POINTS, label)
    assert.deepEqual(primitive.listSemantics().sort(), ['COLOR_0', 'POSITION', '_CONFIDENCE'], label)
    const position = primitive.getAttribute('POSITION')!
    const colour = primitive.getAttribute('COLOR_0')!
    const confidence = primitive.getAttribute('_CONFIDENCE')!
    assert.deepEqual([position.getType(), position.getComponentType(), position.getNormalized()], ['VEC3', Accessor.ComponentType.FLOAT, false], `${label}: POSITION`)
    assert.deepEqual([colour.getType(), colour.getComponentType(), colour.getNormalized()], ['VEC3', Accessor.ComponentType.UNSIGNED_BYTE, true], `${label}: COLOR_0`)
    assert.deepEqual([confidence.getType(), confidence.getComponentType(), confidence.getNormalized()], ['SCALAR', Accessor.ComponentType.UNSIGNED_BYTE, true], `${label}: _CONFIDENCE`)
    for (const accessor of [position, colour, confidence]) {
      assert.notEqual(accessor.getComponentType(), Accessor.ComponentType.UNSIGNED_SHORT, `${label}: a 16-bit attribute is the quantizer's trap`)
      assert.notEqual(accessor.getComponentType(), Accessor.ComponentType.SHORT, `${label}: a 16-bit attribute is the quantizer's trap`)
    }
    // To the bit: what the cloud holds is what the file holds.
    assert.deepEqual(Array.from(position.getArray()!), Array.from(expected[k]!.positions), `${label}: positions`)
    assert.deepEqual(Array.from(colour.getArray()!), Array.from(expected[k]!.colors), `${label}: colours`)
    assert.deepEqual(
      Array.from(confidence.getArray()!),
      Array.from(expected[k]!.confidence, (level) => LIDAR_CONFIDENCE_BYTES[level]!),
      `${label}: confidence bytes`,
    )
  })
})

test('the confidence bytes are 0, 128 and 255 for low, medium and high, which read back as 0, about a half and 1', async () => {
  assert.deepEqual([...LIDAR_CONFIDENCE_BYTES], [0, 128, 255])
  const cloud = new LidarCloud()
  cloud.add({ xyz: new Float32Array([0, 0, -1, 1, 0, -1, 2, 0, -1]), rgb: new Uint8Array(9), confidence: new Uint8Array([0, 1, 2]) }, 0)
  const doc = await exportIo.readBinary((await exportScan(cloud)).glb)
  const confidence = lidarPoints(doc)[0]!.primitive.getAttribute('_CONFIDENCE')!
  assert.deepEqual(Array.from(confidence.getArray()!), [0, 128, 255])
  assert.deepEqual([0, 1, 2].map((i) => Math.round(confidence.getScalar(i) * 1000) / 1000), [0, 0.502, 1])
})

test('the group says what the layer is, and every node of it carries the scan\'s stamp and the room\'s names', async () => {
  const cloud = twoEpochCloud()
  const { glb, scene } = await exportScan(cloud)
  const doc = await exportIo.readBinary(glb)
  const group = doc.getRoot().listNodes().find((node) => node.getName() === LIDAR_GROUP_NAME)!
  assert.deepEqual(
    {
      type: extrasOf(group)['type'], source: extrasOf(group)['source'], unit: extrasOf(group)['unit'], frame: extrasOf(group)['frame'],
      colour: extrasOf(group)['colour'], confidenceBytes: extrasOf(group)['confidenceBytes'], pointCount: extrasOf(group)['pointCount'],
      voxelM: extrasOf(group)['voxelM'], enlargements: extrasOf(group)['enlargements'], epochs: extrasOf(group)['epochs'],
      stride: extrasOf(group)['stride'], confidenceMin: extrasOf(group)['confidenceMin'], rangeM: extrasOf(group)['rangeM'], depthSize: extrasOf(group)['depthSize'],
    },
    {
      type: LIDAR_NODE_TYPE, source: LIDAR_SOURCE_ID, unit: 'm', frame: 'arkit_world', colour: 'camera_rgb', confidenceBytes: [0, 128, 255],
      pointCount: 2000, voxelM: 0.02, enlargements: 0, epochs: [{ epoch: 0, count: 1000 }, { epoch: 1, count: 1000 }],
      stride: 4, confidenceMin: 'medium', rangeM: [0.2, 5], depthSize: [256, 192],
    },
  )
  const stamp = { sessionId: SESSION_ID, capturedAt: scene['capturedAt'], roomName: 'Room_Unknown', floorName: 'Floor_Ground' }
  for (const node of [group, ...group.listChildren()]) {
    const extras = extrasOf(node)
    assert.equal(extras['type'], LIDAR_NODE_TYPE, `${node.getName()}: type`)
    for (const [key, value] of Object.entries(stamp)) assert.equal(extras[key], value, `${node.getName()}: ${key}`)
  }
  group.listChildren().forEach((child, k) => {
    assert.equal(extrasOf(child)['epoch'], k, `${child.getName()}: epoch`)
    assert.equal(extrasOf(child)['count'], 1000, `${child.getName()}: count`)
  })
})

test('a cloud that reached its cap says the voxel it was thinned to, so the file says how dense it is', async () => {
  const cloud = twoEpochCloud(new LidarCloud({ maxPoints: 1000 }))
  assert.ok(cloud.enlargements > 0 && cloud.voxelM > 0.02 && cloud.count <= 1000, 'the fixture must reach the cap')
  const { glb, scene } = await exportScan(cloud)
  const doc = await exportIo.readBinary(glb)
  const group = doc.getRoot().listNodes().find((node) => node.getName() === LIDAR_GROUP_NAME)!
  assert.equal(extrasOf(group)['voxelM'], cloud.voxelM)
  assert.equal(extrasOf(group)['enlargements'], cloud.enlargements)
  assert.equal(extrasOf(group)['pointCount'], cloud.count)
  assert.equal(scene['lidarPointCount'], cloud.count)
  const written = lidarPoints(doc).reduce((sum, layer) => sum + layer.primitive.getAttribute('POSITION')!.getCount(), 0)
  assert.equal(written, cloud.count, 'every point the cloud kept is in the file, and no other')
})

test('the feature cloud and the nodes beside the layer are what they were', async () => {
  const without = await exportScan()
  const withLayer = await exportScan(twoEpochCloud())
  const doc = await exportIo.readBinary(withLayer.glb)
  const featureNode = doc.getRoot().listNodes().find((node) => node.getName() === 'point-cloud')!
  assert.equal(extrasOf(featureNode)['type'], 'slam_feature_points')
  assert.equal(extrasOf(featureNode)['count'], FEATURE_POINTS)
  assert.equal(featureNode.getMesh()!.listPrimitives()[0]!.getAttribute('POSITION')!.getCount(), FEATURE_POINTS)
  // The feature cloud's own count is still the feature cloud's: the layer is not added to it.
  assert.equal(withLayer.scene['pointCount'], FEATURE_POINTS)
  assert.equal(withLayer.sidecar['pointCount'], FEATURE_POINTS)
  assert.deepEqual(
    nodeOutline(withLayer.glb).filter((name) => !name.startsWith('lidar-points')),
    nodeOutline(without.glb).map((name) => (name === 'Room_Unknown >4' ? 'Room_Unknown >5' : name)),
  )
})

// ─── 3. The record ─────────────────────────────────────────────────────────

test('the scene extras and the sidecar both carry the count and the one record the group was built from', async () => {
  const { glb, scene, sidecar } = await exportScan(twoEpochCloud())
  assert.equal(scene['lidarPointCount'], 2000)
  assert.equal(sidecar['lidarPointCount'], 2000)
  assert.deepEqual(sidecar['lidar'], scene['lidar'])
  const doc = await exportIo.readBinary(glb)
  const group = extrasOf(doc.getRoot().listNodes().find((node) => node.getName() === LIDAR_GROUP_NAME)!)
  for (const [key, value] of Object.entries(scene['lidar'] as Record<string, unknown>)) {
    assert.deepEqual(group[key], value, `the group's ${key}`)
  }
  // Nothing else is added to either: only the two keys.
  const without = await exportScan()
  assert.deepEqual(keysOf(scene).filter((key) => !keysOf(without.scene).includes(key)), ['lidar', 'lidarPointCount'])
  assert.deepEqual(keysOf(sidecar).filter((key) => !keysOf(without.sidecar).includes(key)), ['lidar', 'lidarPointCount'])
})

test('a record whose depth source was never reported leaves out what the plugin did not say', async () => {
  const cloud = new LidarCloud()
  cloud.add({ xyz: new Float32Array([0, 0, -1]), rgb: new Uint8Array(3), confidence: new Uint8Array([2]) }, 0)
  const { scene } = await exportScan(cloud)
  const record = scene['lidar'] as Record<string, unknown>
  for (const key of ['stride', 'confidenceMin', 'rangeM', 'depthSize']) assert.equal(key in record, false, key)
  assert.equal(record['pointCount'], 1)
})

test('the layer shares nothing with the place a scan was made: no coordinates or address are written into it', async () => {
  const { glb, scene } = await exportScan(twoEpochCloud())
  const doc = await exportIo.readBinary(glb)
  const layer = doc.getRoot().listNodes().filter((node) => typeOf(node) === LIDAR_NODE_TYPE)
  const written = JSON.stringify([scene['lidar'], ...layer.map(extrasOf)])
  assert.equal(/geo|address|\blat\b|\blng\b|latitude|longitude/i.test(written), false, written.slice(0, 200))
})
