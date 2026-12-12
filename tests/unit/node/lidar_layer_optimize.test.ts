/**
 * What the server's optimize pass leaves of the LiDAR layer.
 *
 * `optimizeScan` (server/pipeline.ts) quantizes, prunes and makes LODs of every POINTS primitive in a file, and it counts the
 * layer's points with the feature cloud's. After it the layer's positions are within the quantizer's step, its colours and
 * confidence bytes are the bytes that were written, in the full file and in each LOD, and its epochs are still the nodes they
 * were. The file under test is the one the real exporter writes (./support/lidar-fixture.ts), not a hand-built one.
 *
 * The 16-bit rule is the reason for the last test. `quantize()` rewrites a 16-bit custom attribute as a normalized 16-bit one,
 * so an epoch of 0 or 1 comes out as 0 or 65535 (the last test shows it happen); 8-bit attributes, normalized or not, are left
 * alone. The layer's per-point data is therefore 8-bit, and its epoch is the node it is in.
 *
 * This file is not in `tsconfig.tests.json`: it imports the server's modules, which that project's stricter rules do not
 * accept (the same reason `pipeline_detection_graph.test.ts` is not in it).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_optimize.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Accessor, Document, NodeIO, Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { cloneDocument, dedup, draco, prune, quantize } from '@gltf-transform/functions'
import draco3d from 'draco3dgltf'
import { LIDAR_CONFIDENCE_BYTES } from '../../../src/scene/lidar-cloud.ts'
import { LIDAR_GROUP_NAME, LIDAR_NODE_TYPE, lidarNodeName } from '../../../src/shared/lidar-glb.ts'
import { getGltfReadIO, optimizeScan } from '../../../server/pipeline.ts'
import { sanitiseUploadMetadata } from '../../../server/world/patch_validate.ts'
import {
  FEATURE_POINTS,
  exportScan,
  extrasOf,
  levelAt,
  lidarPoints,
  quietly,
  redAt,
  twoEpochCloud,
  worldPositions,
} from './support/lidar-fixture.ts'

test('the server keeps the sidecar\'s LiDAR keys when it stores an upload', async () => {
  const { sidecar, sidecarText } = await exportScan(twoEpochCloud())
  const stored = JSON.parse(sanitiseUploadMetadata(sidecarText).metadata) as Record<string, unknown>
  assert.equal(stored['lidarPointCount'], 2000)
  assert.deepEqual(stored['lidar'], sidecar['lidar'])
})

// ─── 4. Through the optimize pass ──────────────────────────────────────────

/** Where the quantizer may put a position: its 14-bit step across a few metres is about 0.0003; this is a few of those. */
const POSITION_TOLERANCE_M = 0.001

async function optimizedLayer() {
  const cloud = twoEpochCloud()
  const { glb } = await exportScan(cloud)
  const result = await quietly(() => optimizeScan(glb, { lodMinPoints: 100, lodVoxelsM: [0.5, 0.25], provenance: { scanId: 'scan-lidar-glb' } }))
  const io = await getGltfReadIO()
  return { cloud, result, io }
}

test('after optimizeScan the layer\'s epochs are the nodes they were, and the optimizer\'s stamp is on them', async () => {
  const { result, io } = await optimizedLayer()
  const doc = await io.readBinary(result.optimized.bytes)
  const layers = lidarPoints(doc)
  assert.deepEqual(layers.map((layer) => layer.epoch), [0, 1])
  assert.deepEqual(layers.map((layer) => layer.node.getName()), [lidarNodeName(0), lidarNodeName(1)])
  for (const { node } of layers) assert.equal(extrasOf(node)['scanId'], 'scan-lidar-glb', `${node.getName()}: the stamp`)
  const group = doc.getRoot().listNodes().find((node) => node.getName() === LIDAR_GROUP_NAME)!
  assert.equal(extrasOf(group)['type'], LIDAR_NODE_TYPE)
  assert.equal(extrasOf(group)['pointCount'], 2000)
  assert.equal(result.stats.points, FEATURE_POINTS + 2000, 'the optimizer counts the layer\'s points with the cloud\'s')
})

test('after optimizeScan every position is where it was, to the quantizer\'s step, and every colour and confidence byte is the byte written', async () => {
  const { cloud, result, io } = await optimizedLayer()
  const doc = await io.readBinary(result.optimized.bytes)
  const expected = cloud.toEpochData()
  lidarPoints(doc).forEach(({ node, primitive, epoch }, k) => {
    const label = `epoch ${epoch}`
    const position = primitive.getAttribute('POSITION')!
    const colour = primitive.getAttribute('COLOR_0')!
    const confidence = primitive.getAttribute('_CONFIDENCE')!
    assert.equal(position.getCount(), expected[k]!.count, `${label}: no point dropped from the full file`)
    // Positions are the quantized ones: 16-bit normalized, with the offset in the node. That is the quantizer's doing, and fine.
    assert.deepEqual([position.getComponentType(), position.getNormalized()], [Accessor.ComponentType.SHORT, true], `${label}: POSITION`)
    worldPositions(node, position).forEach((at, i) => {
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(Math.abs(at[axis]! - expected[k]!.positions[i * 3 + axis]!) < POSITION_TOLERANCE_M, `${label}: point ${i}, axis ${axis}`)
      }
    })
    // The colours and the confidence are not touched by it: the same 8-bit normalized bytes, in the same order.
    assert.deepEqual([colour.getComponentType(), colour.getNormalized()], [Accessor.ComponentType.UNSIGNED_BYTE, true], `${label}: COLOR_0`)
    assert.deepEqual([confidence.getComponentType(), confidence.getNormalized()], [Accessor.ComponentType.UNSIGNED_BYTE, true], `${label}: _CONFIDENCE`)
    assert.deepEqual(Array.from(colour.getArray()!), Array.from(expected[k]!.colors), `${label}: colours`)
    assert.deepEqual(
      Array.from(confidence.getArray()!),
      Array.from(expected[k]!.confidence, (level) => LIDAR_CONFIDENCE_BYTES[level]!),
      `${label}: confidence bytes`,
    )
  })
})

test('each LOD thins the layer and leaves every point\'s confidence and colour with the point they were written for', async () => {
  const { result, io } = await optimizedLayer()
  assert.equal(result.lods.length, 2, 'the fixture is past the LOD threshold, so both LODs are made')
  // The LODs come coarsest first (0.5 m, then 0.25 m), so each keeps more of the layer than the one before it, and less than all of it.
  let previous = 0
  for (const lod of result.lods) {
    const doc = await io.readBinary(lod.bytes)
    const layers = lidarPoints(doc)
    assert.deepEqual(layers.map((layer) => layer.epoch), [0, 1], `LOD ${lod.voxelM} m: both epochs are still there`)
    let total = 0
    for (const { node, primitive, epoch } of layers) {
      const label = `LOD ${lod.voxelM} m, epoch ${epoch}`
      const position = primitive.getAttribute('POSITION')!
      const colour = primitive.getAttribute('COLOR_0')!
      const confidence = primitive.getAttribute('_CONFIDENCE')!
      assert.ok(position.getCount() > 0 && position.getCount() < 1000, `${label}: thinned, not emptied (${position.getCount()})`)
      assert.equal(colour.getCount(), position.getCount(), `${label}: colours kept in step`)
      assert.equal(confidence.getCount(), position.getCount(), `${label}: confidence kept in step`)
      assert.equal(confidence.getComponentType(), Accessor.ComponentType.UNSIGNED_BYTE, `${label}: still 8-bit`)
      assert.equal(confidence.getNormalized(), true, `${label}: still normalized`)
      worldPositions(node, position).forEach(([x], i) => {
        // The fixture decided this point's confidence and red by where it is: a LOD that kept them aligned keeps that true.
        assert.equal(Math.round(confidence.getScalar(i) * 2), levelAt(x!), `${label}: point ${i} (x ${x!.toFixed(3)}) confidence`)
        assert.equal(Math.round(colour.getScalar(i) * 255), redAt(x!), `${label}: point ${i} (x ${x!.toFixed(3)}) red`)
      })
      total += position.getCount()
    }
    assert.ok(total > previous && total < 2000, `LOD ${lod.voxelM} m kept ${total} of 2000 points, after ${previous} in the one before it`)
    previous = total
  }
})

test('a 16-bit custom attribute does not survive optimizeScan: 0 and 1 come out as 0 and 65535, which is why the layer has none', async () => {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const count = 40
  const positions = new Float32Array(count * 3)
  const epochs = new Uint16Array(count)
  const flags = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = i * 0.05
    positions[i * 3 + 1] = (i % 5) * 0.1
    positions[i * 3 + 2] = -1
    epochs[i] = i < count / 2 ? 0 : 1
    flags[i] = i % 2
  }
  const attribute = (name: string, array: Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>) => doc.createAccessor(name).setType('SCALAR').setArray(array).setBuffer(buffer)
  const primitive = doc.createPrimitive().setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', doc.createAccessor('p').setType('VEC3').setArray(positions).setBuffer(buffer))
    .setAttribute('_EPOCH', attribute('epoch', epochs))
    .setAttribute('_FLAG', attribute('flag', flags))
  doc.createScene('Scene').addChild(doc.createNode('points').setMesh(doc.createMesh('points').addPrimitive(primitive)).setExtras({ type: 'trap' }))

  const glb = await new NodeIO().writeBinary(doc)
  const result = await quietly(() => optimizeScan(glb))
  const back = (await (await getGltfReadIO()).readBinary(result.optimized.bytes)).getRoot().listMeshes()[0]!.listPrimitives()[0]!
  const epoch = back.getAttribute('_EPOCH')!
  const flag = back.getAttribute('_FLAG')!
  // The 16-bit attribute is rewritten as a normalized one, which is read as 0 for 0 and 65535 (1.0) for 1.
  assert.deepEqual([epoch.getComponentType(), epoch.getNormalized()], [Accessor.ComponentType.UNSIGNED_SHORT, true])
  assert.deepEqual([epoch.getArray()![0], epoch.getArray()![count - 1]], [0, 65535])
  // The 8-bit one is left as it was.
  assert.deepEqual([flag.getComponentType(), flag.getNormalized()], [Accessor.ComponentType.UNSIGNED_BYTE, false])
  assert.deepEqual([flag.getArray()![0], flag.getArray()![1]], [0, 1])
})

test('the optimize pass\'s Draco stage leaves the layer\'s points as the quantizer made them', async () => {
  // optimizeScan runs quantize, then Draco when the file has triangles and Draco is smaller (the usual scan; the small fixture
  // does not take it). This is those two calls over the file the exporter writes, so the layer meets the encoder either way: a
  // point primitive has no indices and is not TRIANGLES, which the extension does not compress, and it comes out byte for byte.
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.encoder': await draco3d.createEncoderModule({}),
    'draco3d.decoder': await draco3d.createDecoderModule({}),
  })
  const { glb } = await exportScan(twoEpochCloud())
  const doc = await io.readBinary(glb)
  await doc.transform(dedup(), prune({ keepExtras: true }))
  await doc.transform(quantize({ quantizePosition: 14, quantizeColor: 8, quantizeNormal: 8 }))
  const quantized = await io.readBinary(await io.writeBinary(doc))
  const compressed = cloneDocument(doc)
  // The extension says what it skipped on the console.
  await quietly(() => compressed.transform(draco({ method: 'edgebreaker' })))
  const after = await io.readBinary(await io.writeBinary(compressed))

  const layersBefore = lidarPoints(quantized)
  const layersAfter = lidarPoints(after)
  assert.deepEqual(layersAfter.map((layer) => layer.epoch), [0, 1])
  for (const [index, { primitive }] of layersAfter.entries()) {
    const was = layersBefore[index]!.primitive
    assert.equal(primitive.getMode(), Primitive.Mode.POINTS)
    assert.equal(primitive.getExtension('KHR_draco_mesh_compression'), null, 'not Draco-compressed')
    for (const semantic of ['POSITION', 'COLOR_0', '_CONFIDENCE']) {
      const a = was.getAttribute(semantic)!
      const b = primitive.getAttribute(semantic)!
      assert.equal(b.getComponentType(), a.getComponentType(), `${semantic}: same type`)
      assert.equal(b.getNormalized(), a.getNormalized(), `${semantic}: same normalization`)
      assert.deepEqual(Array.from(b.getArray()!), Array.from(a.getArray()!), `${semantic}: the same values`)
    }
  }
})
