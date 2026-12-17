import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { embeddedField } from '../../src/explore/embedded.ts'

export function withField(room, weights, cameras) {
  room = Buffer.from(room)
  const end = 20 + room.readUInt32LE(12)
  assert.equal(room.readUInt32LE(end + 4), 0x004e4942)
  const gltf = JSON.parse(room.toString('utf8', 20, end))
  assert.equal(gltf.buffers.length, 1)
  assert(!gltf.extras?.companionField)
  const bin = room.subarray(end + 8)
  const bufferView =
    gltf.bufferViews.push({
      buffer: 0,
      byteOffset: bin.length,
      byteLength: weights.length,
      name: 'Companion Scan · joint field',
    }) - 1
  gltf.extras = {
    ...gltf.extras,
    companionField: {
      version: 1,
      encoding: 'numpy-npz',
      bufferView,
      sha256: createHash('sha256').update(weights).digest('hex'),
      cameras,
    },
  }
  gltf.buffers[0].byteLength = bin.length + weights.length
  const json = Buffer.from(JSON.stringify(gltf))
  const padded = (n) => Math.ceil(n / 4) * 4
  const start = 20 + padded(json.length),
    size = bin.length + padded(weights.length)
  const buf = Buffer.alloc(start + 8 + size)
  room.copy(buf, 0, 0, 20)
  buf.writeUInt32LE(buf.length, 8)
  buf.writeUInt32LE(padded(json.length), 12)
  json.copy(buf, 20)
  buf.fill(0x20, 20 + json.length, start)
  buf.writeUInt32LE(size, start)
  buf.writeUInt32LE(0x004e4942, start + 4)
  bin.copy(buf, start + 8)
  weights.copy(buf, start + 8 + bin.length)
  const roundTrip = embeddedField(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))
  assert.deepEqual(Buffer.from(roundTrip.weights), weights)
  assert.deepEqual(roundTrip.cameras, cameras)
  return buf
}
