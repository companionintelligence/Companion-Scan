// Exercise the real tag writer and optimizer, including an LOD whose last
// surviving object index is 1. The quantizer treats 0/1 as continuous data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { getGltfReadIO, optimizeScan } from '../../../server/pipeline.ts'
import { markSupportedPoints } from '../../../server/scan_tags.ts'

async function taggedCloud(indexed: boolean) {
  const doc = new Document()
  const root = doc.createNode('Room')
  doc.createScene('Scan').addChild(root)
  const buffer = doc.createBuffer()
  const position = doc
    .createAccessor()
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([0.01, 0, 0, 0.06, 0, 0, 1.01, 0, 0, 1.06, 0, 0]))
  const primitive = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', position)
  if (indexed)
    primitive.setIndices(
      doc
        .createAccessor()
        .setBuffer(buffer)
        .setArray(new Uint16Array([1, 0, 3, 2])),
    )
  root.addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(primitive)))
  const identity = {
    objectId: 'chair-a',
    targetId: 'scan-a:chair-a',
    thingId: 'memory-a',
    label: 'Chair',
    evidence: { score: 0.9271, depth: null, views: [{ frame: 1 }, { frame: 3 }] },
  }
  const chair = doc.createNode('Chair').setExtras(identity)
  root.addChild(chair)
  markSupportedPoints(
    doc,
    root,
    new Map([
      [
        chair,
        [
          [0, 0, 0, 2],
          [21, 0, 0, 4],
        ],
      ],
    ]),
  )
  const tags = primitive.getAttribute('_SCAN_TAG')!
  tags.setExtras({ schemaVersion: 1 })
  assert.deepEqual(tags.getArray(), new Uint16Array([1, 0, 0, 1]))
  return { bytes: await new NodeIO().writeBinary(doc), identity, dictionary: root.getExtras().pointTags }
}

for (const indexed of [false, true]) {
  test(
    'optimizeScan preserves exact point memberships, identity and metadata in full and preview GLBs (indexed=' +
      indexed +
      ')',
    async () => {
      const { bytes, identity, dictionary } = await taggedCloud(indexed)
      const result = await optimizeScan(bytes, {
        lodMinPoints: 1,
        lodVoxelsM: [0.25],
        provenance: { scanId: 'scan-a' },
      })
      assert.equal(result.lods.length, 1, JSON.stringify(result.stages))
      const io = await getGltfReadIO()
      for (const artifact of [result.optimized, ...result.lods]) {
        const doc = await io.readBinary(artifact.bytes)
        const nodes = doc.getRoot().listNodes()
        assert.deepEqual(nodes.find((n) => n.getName() === 'Chair')!.getExtras(), { ...identity, scanId: 'scan-a' })
        assert.deepEqual(nodes.find((n) => n.getName() === 'Room')!.getExtras().pointTags, dictionary)
        const primitive = doc.getRoot().listMeshes()[0].listPrimitives()[0]
        assert.equal(primitive.getAttribute('POSITION')!.getComponentType(), 5122, 'positions still quantized')
        const tags = primitive.getAttribute('_SCAN_TAG')!
        assert.equal(tags.getNormalized(), false, 'categorical indices cannot be normalized')
        assert.equal(tags.getComponentType(), 5123)
        assert.deepEqual(tags.getExtras(), { schemaVersion: 1 })
        const values = artifact === result.optimized ? [1, 0, 0, 1] : indexed ? [0, 1] : [1, 0]
        assert.deepEqual(tags.getArray(), new Uint16Array(values))
        const position = primitive.getAttribute('POSITION')!
        assert.equal(tags.getCount(), position.getCount())
        const world = nodes.find((n) => n.getMesh())!.getWorldMatrix()
        for (let i = 0; i < position.getCount(); ++i) {
          const x = position.getElement(i, [])[0] * world[0] + world[12]
          assert.equal(tags.getScalar(i), x < 0.05 || x > 1.05 ? 1 : 0, 'the ID belongs to its physical point')
        }
        if (artifact !== result.optimized)
          assert.equal(primitive.getIndices(), null, 'preview uses compact point order')
      }
    },
  )
}
