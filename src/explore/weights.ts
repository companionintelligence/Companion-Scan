import { unzipSync } from 'fflate'

export interface DecodedField {
  size: number
  planes: Uint16Array
  coarse: Uint16Array
  weights: Record<string, Float32Array>
}

// NumPy state_dict keys. Matrix rows are output channels, as in the saved model.
const weights = {
  bg: [3],
  center: [3],
  radius: [3],
  'body.0.weight': [32, 24],
  'body.0.bias': [32],
  'body.2.weight': [16, 32],
  'body.2.bias': [16],
  'color.0.weight': [3, 16],
  'reflect.weight': [15, 3],
}
const count = (shape: number[]) => shape.reduce((a, b) => a * b, 1)
const maxHeader = 1024
const npyMagic = [0x93, ...new TextEncoder().encode('NUMPY')]
const limits = new Map([
  ['planes.npy', 3 * 8 * 448 * 448 * 2],
  ['coarse.npy', 3 * 8 * 112 * 112 * 2],
  ...Object.entries(weights).map(([key, shape]): [string, number] => [key + '.npy', 4 * count(shape)]),
])

function unpack(buffer: ArrayBuffer) {
  if (buffer.byteLength < 22 || buffer.byteLength > 12 * 1024 * 1024) {
    throw new Error('Unsupported field archive size')
  }
  // Check each entry BEFORE fflate allocates its uncompressed buffer. The fixed
  // member set and per-tensor caps bound total inflated data even for ZIP64.
  const seen = new Set<string>()
  const files = unzipSync(new Uint8Array(buffer), {
    filter({ name, originalSize, size, compression }) {
      const limit = limits.get(name)
      if (!limit || seen.has(name)) throw new Error('Unexpected or duplicate field tensor')
      const stored = compression === 0 && size === originalSize
      if (
        originalSize < 10 ||
        originalSize > limit + maxHeader + 12 ||
        size < 1 ||
        size > buffer.byteLength ||
        (compression !== 8 && !stored)
      ) {
        throw new Error('Invalid field tensor size or compression')
      }
      seen.add(name)
      return true
    },
  })
  if (seen.size !== limits.size) throw new Error('Missing field tensor')
  return files
}

// Parse only the scalar, little-endian, C-order .npy headers emitted by
// numpy.savez_compressed. A header is a Python literal, never executable code.
function tensor(bytes: Uint8Array, key: string, dtype: '<f2' | '<f4') {
  const fail = () => new Error('Invalid field tensor: ' + key)
  if (bytes.length < 10 || npyMagic.some((v, i) => bytes[i] !== v) || bytes[7] !== 0) {
    throw fail()
  }
  const version = bytes[6]
  const prefix = version === 1 ? 10 : 12
  if (version < 1 || version > 3 || bytes.length < prefix) throw fail()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const length = version === 1 ? view.getUint16(8, true) : view.getUint32(8, true)
  const offset = prefix + length
  if (!length || length > maxHeader || offset > bytes.length || bytes[offset - 1] !== 10) throw fail()
  const header = new TextDecoder().decode(bytes.subarray(prefix, offset))
  const match = /^\{\s*'descr'\s*:\s*'(<f[24])'\s*,\s*'fortran_order'\s*:\s*False\s*,\s*'shape'\s*:\s*\(\s*(\d+(?:\s*,\s*\d+){0,3})\s*,?\s*\)\s*,?\s*\}\s*$/.exec(header)
  if (!match || match[1] !== dtype) throw fail()
  const shape = match[2].split(',').map(Number)
  const bytesPerElement = dtype === '<f2' ? 2 : 4
  if (count(shape) * bytesPerElement !== bytes.length - offset) throw fail()
  return { shape, data: new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset) }
}

function requireShape(actual: number[], expected: number[], key: string) {
  if (actual.length !== expected.length || actual.some((n, i) => n !== expected[i])) {
    throw new Error('Invalid field shape: ' + key)
  }
}

// The saved layout is [XY/YZ/XZ, 8, y, x]. Grouping each four adjacent
// channels yields XY0, XY1, YZ0, YZ1, XZ0, XZ1 without rounding half floats.
function texture(data: DataView, size: number) {
  const pixels = size * size
  const output = new Uint16Array(6 * pixels * 4)
  for (let channel = 0; channel < 24; channel++) {
    const start = (channel >> 2) * pixels * 4 + (channel & 3)
    for (let i = 0; i < pixels; i++) {
      const bits = data.getUint16(2 * (channel * pixels + i), true)
      if ((bits & 0x7c00) === 0x7c00) throw new Error('Non-finite field texture')
      output[start + 4 * i] = bits
    }
  }
  return output
}

export async function decodeField(buffer: ArrayBuffer): Promise<DecodedField> {
  const files = unpack(buffer)
  const fine = tensor(files['planes.npy'], 'planes', '<f2')
  const coarse = tensor(files['coarse.npy'], 'coarse', '<f2')
  const size = fine.shape[2]
  if (size !== 384 && size !== 448) throw new Error('Unsupported field resolution')
  requireShape(fine.shape, [3, 8, size, size], 'planes')
  requireShape(coarse.shape, [3, 8, size / 4, size / 4], 'coarse')
  const values: Record<string, Float32Array> = {}
  for (const [key, shape] of Object.entries(weights)) {
    const w = tensor(files[key + '.npy'], key, '<f4')
    requireShape(w.shape, shape, key)
    const value = new Float32Array(count(shape))
    for (let i = 0; i < value.length; i++) {
      const v = w.data.getFloat32(4 * i, true)
      if (!Number.isFinite(v) || (key === 'radius' && v <= 0)) {
        throw new Error('Invalid field weight: ' + key)
      }
      value[i] = v
    }
    values[key] = value
  }
  return { size, planes: texture(fine.data, size), coarse: texture(coarse.data, size / 4), weights: values }
}
