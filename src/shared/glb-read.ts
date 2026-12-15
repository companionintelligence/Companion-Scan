/**
 * Reads a GLB's own bytes: its JSON, its binary chunk and an accessor's values, with no loader and no three.js. For what
 * needs a few numbers out of a model: the layer contract's checks (server/layers/layer_contract.ts) and the Room page's
 * rough plan (src/project/room-plan.ts). A Draco or meshopt compressed accessor is not read; a point cloud is never one.
 */

export const FLOAT = 5126
export const BYTE = 5120
export const UNSIGNED_BYTE = 5121
export const SHORT = 5122
export const UNSIGNED_SHORT = 5123
export const UNSIGNED_INT = 5125
const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
const BYTES: Record<number, number> = { [BYTE]: 1, [UNSIGNED_BYTE]: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2, [UNSIGNED_INT]: 4, [FLOAT]: 4 }

// A GLB's JSON, read field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

export interface ParsedGlb {
  json: Json
  bin: Uint8Array | null
}

export function parseGlb(bytes: Uint8Array): ParsedGlb {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB')
  const jsonLength = view.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  const binStart = 20 + jsonLength
  const bin = binStart + 8 <= bytes.byteLength && view.getUint32(binStart + 4, true) === 0x004e4942
    ? bytes.subarray(binStart + 8, binStart + 8 + view.getUint32(binStart, true))
    : null
  return { json, bin }
}

/** Every value of an accessor, denormalized as glTF says, in element order. */
export function readAccessor(glb: ParsedGlb, index: number): number[][] {
  return Array.from(accessorValues(glb, index))
}

/** Visit one element at a time when checking a room with millions of points. */
export function* accessorValues(glb: ParsedGlb, index: number): Generator<number[]> {
  const accessor = glb.json.accessors[index]
  const view = glb.json.bufferViews?.[accessor.bufferView]
  const components = COMPONENTS[accessor.type]
  const size = BYTES[accessor.componentType]
  if (!view || !glb.bin || !components || !size) return
  const stride = view.byteStride ?? components * size
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  const data = new DataView(glb.bin.buffer, glb.bin.byteOffset, glb.bin.byteLength)
  for (let i = 0; i < accessor.count; i++) {
    const element: number[] = []
    for (let c = 0; c < components; c++) {
      const at = start + i * stride + c * size
      let value: number
      switch (accessor.componentType) {
        case FLOAT: value = data.getFloat32(at, true); break
        case BYTE: value = data.getInt8(at); break
        case UNSIGNED_BYTE: value = data.getUint8(at); break
        case SHORT: value = data.getInt16(at, true); break
        case UNSIGNED_SHORT: value = data.getUint16(at, true); break
        default: value = data.getUint32(at, true)
      }
      if (accessor.normalized) {
        value = accessor.componentType === UNSIGNED_BYTE ? value / 255
          : accessor.componentType === UNSIGNED_SHORT ? value / 65535
            : accessor.componentType === BYTE ? Math.max(value / 127, -1)
              : accessor.componentType === SHORT ? Math.max(value / 32767, -1) : value
      }
      element.push(value)
    }
    yield element
  }
}
