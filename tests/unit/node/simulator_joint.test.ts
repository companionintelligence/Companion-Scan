import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { withField } from '../../../scripts/lib/embedded-field.mjs'
import { coverOcclusions } from '../../../scripts/lib/mesh-inpaint.mjs'
import { embeddedField, verifiedField } from '../../../src/explore/embedded.ts'

function fixture() {
  const json = JSON.stringify({
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteLength: 4 }],
    extras: { title: 'test' },
  })
  const bytes = Math.ceil(json.length / 4) * 4
  const doc = Buffer.alloc(bytes + 32, 32)
  const chunk = (offset: number, n: number) => doc.writeUInt32LE(n, offset)
  chunk(0, 0x46546c67)
  chunk(4, 2)
  chunk(8, doc.length)
  chunk(12, bytes)
  chunk(16, 0x4e4f534a)
  doc.write(json, 20)
  chunk(20 + bytes, 4)
  chunk(24 + bytes, 0x004e4942)
  chunk(28 + bytes, 42)
  const weights = Buffer.from(Array.from({ length: 55 }, (_, i) => i))
  const cameras = { frames: [{ yaw: 0 }, { yaw: 20 }, { yaw: 40 }, { yaw: 60 }] }
  const glb = Buffer.from(withField(doc, weights, cameras))
  const asFile = () => Uint8Array.from(glb).buffer
  return { glb, cameras, weights, asFile }
}

test('one GLB retains original binary, camera sequence and exact unpadded field bytes', async () => {
  const { glb, asFile, cameras, weights } = fixture()
  const binary = 28 + glb.readUInt32LE(12)
  assert.equal(glb.readUInt32LE(binary), 42)
  const out = await verifiedField(asFile())
  assert.deepEqual(out.cameras, cameras)
  assert.deepEqual(Buffer.from(out.weights), weights)
  assert.throws(() => withField(glb, weights, cameras))
  glb[binary + 8] ^= 1
  await assert.rejects(verifiedField(asFile()), /checksum/)
})
test('field reader rejects truncated chunks, external extents and unaligned offsets', () => {
  const { asFile, glb } = fixture()
  assert.throws(() => embeddedField(asFile().slice(0, -1)), /binary room/)
  const i = glb.indexOf('"byteOffset":4')
  assert(i > 0)
  for (const v of [2, 8]) {
    glb.write('"byteOffset":' + v, i)
    assert.throws(() => embeddedField(asFile()), /extent/)
  }
})
test('colour continuation follows shared edges, preserves observed texels and stops at folds and disconnected faces', () => {
  const faces = [
    [0, 1, 2],
    [2, 1, 3],
    [2, 3, 4],
    [4, 3, 5],
    [6, 7, 8],
    [1, 0, 9],
  ].map((ids, i) => ({
    ids,
    normal: new Vector3(0, i === 5 ? -1 : 1, 0),
    center: new Vector3(0.2 * i, 0, 0),
    rows: [[i, i]],
    area: 1,
    estimated: 0,
    reverse: false,
  }))
  const rgb = new Uint8Array(faces.length * 3)
  rgb.set([7, 114, 211])
  const pos = Float32Array.from(faces.flatMap((f) => f.center.toArray()))
  const missing = Uint8Array.from([0, 1, 1, 1, 1, 1])
  const result = coverOcclusions(faces, { rgb, pos }, missing, 0.45)
  assert.deepEqual(result, { total: 2, area: 2 })
  assert.deepEqual(Array.from(rgb.slice(0, 9)), [7, 114, 211, 7, 114, 211, 7, 114, 211])
  assert(rgb.slice(9).every((x) => x === 0))
  assert.deepEqual(
    faces.map((f) => f.estimated),
    [0, 1, 1, 0, 0, 0],
  )
})
