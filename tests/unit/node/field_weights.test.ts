import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { decodeField } from '../../../src/explore/weights.ts'

function npy(shape: number[], dtype = '<f4', version = 1) {
  const offset = version === 1 ? 10 : 12
  const dims = shape.join(', ') + (shape.length === 1 ? ',' : '')
  const header = "{'descr': '" + dtype + "', 'fortran_order': False, 'shape': (" + dims + '), }'
  const bytes = new Uint8Array(128 + shape.reduce((a, b) => a * b) * (dtype === '<f2' ? 2 : 4))
  bytes.set([0x93, 78, 85, 77, 80, 89, version, 0, 128 - offset])
  bytes.set(new TextEncoder().encode(header.padEnd(127 - offset) + '\n'), offset)
  return bytes
}

function fixture(size: number) {
  const files: Record<string, Uint8Array> = {
    'planes.npy': npy([3, 8, size, size], '<f2'),
    'coarse.npy': npy([3, 8, size / 4, size / 4], '<f2', 2),
    'bg.npy': npy([3]),
    'center.npy': npy([3]),
    'radius.npy': npy([3]),
    'body.0.weight.npy': npy([32, 24]),
    'body.0.bias.npy': npy([32]),
    'body.2.weight.npy': npy([16, 32]),
    'body.2.bias.npy': npy([16]),
    'color.0.weight.npy': npy([3, 16], '<f4', 3),
    'reflect.weight.npy': npy([15, 3]),
  }
  for (const [name, bytes] of Object.entries(files)) {
    const payload = new DataView(bytes.buffer, 128)
    if (name === 'planes.npy' || name === 'coarse.npy') {
      const width = name === 'planes.npy' ? size : size / 4
      for (let channel = 0; channel < 24; channel++) {
        const start = channel * width * width
        payload.setUint16(2 * (start + 2 * width + 5), 0x8001 + channel, true)
        payload.setUint16(2 * (start + width * width - 1), 0x3c00 + channel, true)
      }
    } else {
      for (let j = 0; j < payload.byteLength / 4; j++) payload.setFloat32(4 * j, j + 0.25, true)
    }
  }
  return files
}

function archive(files: Record<string, Uint8Array>, level: 0 | 1 = 0) {
  const bytes = zipSync(files, { level })
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer
}

for (const size of [384, 448]) {
  test('decodes ' + size + ' field with exact RGBA16F packing and row-major weights', async () => {
    const files = fixture(size)
    const model = await decodeField(archive(files, size === 384 ? 0 : 1))
    assert.equal(model.size, size)
    for (const [width, tex] of [[size, model.planes], [size / 4, model.coarse]] as const) {
      assert.ok(tex instanceof Uint16Array)
      assert.equal(tex.length, 6 * width * width * 4)
      for (let layer = 0; layer < 6; layer++) {
        for (let c = 0; c < 4; c++) {
          const base = layer * width * width
          assert.equal(tex[4 * (base + 2 * width + 5) + c], 0x8001 + 4 * layer + c)
          assert.equal(tex[4 * (base + 5 * width + 2) + c], 0)
          assert.equal(tex[4 * (base + width * width - 1) + c], 0x3c00 + 4 * layer + c)
        }
      }
    }
    assert.equal(Object.keys(model.weights).length, 9)
    for (const [name, value] of Object.entries(model.weights)) {
      assert.ok(value instanceof Float32Array)
      assert.equal(value.length, (files[name + '.npy'].length - 128) / 4)
      for (let i = 0; i < value.length; i++) assert.equal(value[i], i + 0.25)
    }
  })
}

test('rejects unexpected entries, duplicate tensors, truncated input and oversized allocations', async () => {
  await assert.rejects(decodeField(new ArrayBuffer(3)), /archive size/)
  await assert.rejects(decodeField(new ArrayBuffer(12 * 1024 * 1024 + 1)), /archive size/)
  await assert.rejects(decodeField(archive({ 'bg.npy': npy([3]) })), /Missing/)
  await assert.rejects(decodeField(archive({ '../bg.npy': npy([3]) })), /Unexpected/)
  const oversized = archive({ 'planes.npy': npy([1]) }, 1)
  // Rewrite the central-directory uncompressed size. Reject before inflating.
  const directory = new DataView(oversized).getUint32(oversized.byteLength - 6, true)
  new DataView(oversized).setUint32(directory + 24, 0x7fffffff, true)
  await assert.rejects(decodeField(oversized), /tensor size/)
  const duplicate = archive({ 'center.npy': npy([3]), 'radius.npy': npy([3]) })
  const raw = Buffer.from(duplicate)
  for (const at of [raw.indexOf('radius.npy'), raw.lastIndexOf('radius.npy')]) raw.write('center.npy', at)
  await assert.rejects(decodeField(duplicate), /duplicate/)
  await assert.rejects(decodeField(duplicate.slice(0, -12)))
})

test('rejects wrong dtypes, tensor layouts, invalid numeric data and inconsistent lengths', async () => {
  const base = fixture(384)
  const bad = (key: string, bytes: Uint8Array) =>
    decodeField(archive({ ...base, [key + '.npy']: bytes }))
  await assert.rejects(bad('planes', npy([3, 8, 16, 16], '<f2')), /resolution/)
  await assert.rejects(bad('coarse', npy([3, 8, 112, 112], '<f2')), /shape/)
  await assert.rejects(bad('body.0.weight', npy([24, 32])), /shape/)
  await assert.rejects(bad('center', npy([3], '>f4')), /tensor/)
  await assert.rejects(bad('bg', npy([3]).subarray(0, 139)), /tensor/)
  const fortran = npy([3])
  Buffer.from(fortran.buffer).write('True ', Buffer.from(fortran).indexOf('False'))
  await assert.rejects(bad('bg', fortran), /tensor/)
  const nonFinite = npy([3])
  new DataView(nonFinite.buffer).setFloat32(128, Infinity, true)
  await assert.rejects(bad('bg', nonFinite), /weight/)
  await assert.rejects(bad('radius', npy([3])), /weight/)
  const half = base['coarse.npy']
  new DataView(half.buffer).setUint16(128, 0x7e01, true)
  await assert.rejects(bad('coarse', half), /Non-finite/)
})
