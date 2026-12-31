/**
 * The narrow local video-room GLB contract. No general-purpose loader, URI resolution or graph traversal.
 * Editing changes only the movable nodes' translations, never the image, source geometry or evidence status.
 */
export const MAX_ROOM_BYTES = 18 * 1024 * 1024
export type Offset = [number, number, number]
export interface Part {
  name: string
  editable: boolean
  position: Offset
  vertices: Float32Array
  uv: Float32Array
}
interface Framing {
  eye: Offset
  target: Offset
  up: Offset
  fov: number
  aspect: number
}
export interface Proposal {
  view?: Framing
  parts: Part[]
  texture: Blob
  copy(offsets: Offset[]): Blob
}
type Json = Record<string, unknown>
const invalid = 'Choose a valid room.glb from the Scan video or photo command.'
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error(invalid)
}
function object(value: unknown, keys: string): Json {
  check(value && typeof value === 'object' && !Array.isArray(value))
  const fields = keys.split(' ')
  check(Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key)))
  return value as Json
}
function list(value: unknown, length: number) {
  check(Array.isArray(value) && value.length === length)
  return value as unknown[]
}
function equals(value: unknown, expected: unknown): void {
  if (Array.isArray(expected)) {
    const values = list(value, expected.length)
    expected.forEach((item, i) => equals(values[i], item))
  } else if (expected && typeof expected === 'object') {
    check(value && typeof value === 'object' && !Array.isArray(value))
    const fields = Object.keys(expected)
    check(Object.keys(value).length === fields.length)
    for (const key of fields) equals((value as Json)[key], (expected as Json)[key])
  } else check(value === expected)
}
function framing(value: unknown): Framing {
  const view = object(value, 'eye target up fov aspect')
  const eye = vector(view.eye)
  const target = vector(view.target)
  const up = vector(view.up)
  const { fov, aspect } = view
  check(typeof fov === 'number' && fov >= 1 && fov <= 175)
  check(typeof aspect === 'number' && aspect >= 0.05 && aspect <= 20)
  const forward = target.map((v, i) => v - eye[i])
  check(Math.hypot(...forward) > 1e-6 && Math.abs(Math.hypot(...up) - 1) < 0.001)
  const dot = forward.reduce((sum, v, i) => sum + v * up[i], 0)
  check(Math.abs(dot) < 0.001 * Math.hypot(...forward))
  return { eye, target, up, fov, aspect }
}

const coordinate = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 10_000
function vector(value: unknown): Offset {
  const v = list(value, 3)
  check(v.every(coordinate))
  return v as Offset
}
function align(n: number) {
  return Math.ceil(n / 4) * 4
}

// Bound decoded memory as well as file size. Only the RGB atlas emitted by the builder, without metadata.
function texture(bytes: Uint8Array<ArrayBuffer>): Blob {
  check(bytes.length >= 57 && bytes.length <= 14 * 1024 * 1024)
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  check(data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a)
  check(data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452)
  for (const at of [16, 20]) check(data.getUint32(at) > 0 && data.getUint32(at) <= 2048)
  check(bytes[24] === 8 && bytes[25] === 2 && bytes[26] === 0 && bytes[27] === 0 && bytes[28] === 0)
  let cursor = 33
  while (cursor + 12 <= bytes.length && data.getUint32(cursor + 4) === 0x49444154) {
    cursor += 12 + data.getUint32(cursor)
  }
  check(
    cursor > 33 &&
      cursor + 12 === bytes.length &&
      data.getUint32(cursor) === 0 &&
      data.getUint32(cursor + 4) === 0x49454e44,
  )
  return new Blob([bytes], { type: 'image/png' })
}

function encode(json: Json, bin: Uint8Array): Blob {
  const text = new TextEncoder().encode(JSON.stringify(json))
  const size = align(text.length)
  const out = new Uint8Array(28 + size + bin.byteLength)
  const header = new DataView(out.buffer)
  const set = (index: number, value: number) => header.setUint32(index, value, true)
  set(0, 0x46546c67)
  set(4, 2)
  set(8, out.byteLength)
  set(12, size)
  set(16, 0x4e4f534a)
  out.set(text, 20)
  out.fill(32, 20 + text.length, 20 + size)
  set(20 + size, bin.byteLength)
  set(24 + size, 0x004e4942)
  out.set(bin, 28 + size)
  return new Blob([out], { type: 'model/gltf-binary' })
}

export function readProposal(file: ArrayBuffer): Proposal {
  check(file.byteLength >= 32 && file.byteLength <= MAX_ROOM_BYTES && file.byteLength % 4 === 0)
  const data = new DataView(file)
  const u32 = (at: number) => data.getUint32(at, true)
  check(u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === file.byteLength)
  const size = u32(12)
  check(u32(16) === 0x4e4f534a && size % 4 === 0 && size <= 512 * 1024 && 28 + size < file.byteLength)
  check(u32(24 + size) === 0x004e4942 && u32(20 + size) === file.byteLength - 28 - size)
  const bin = new Uint8Array(file, 28 + size)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(file, 20, size))
  const doc = object(
    JSON.parse(text),
    'asset scene scenes nodes meshes materials extensionsUsed textures samplers images buffers bufferViews accessors',
  )
  equals(doc.asset, { version: '2.0', generator: 'Companion Scan' })
  check(doc.scene === 0 && Array.isArray(doc.nodes) && doc.nodes.length >= 1 && doc.nodes.length <= 128)
  const n = doc.nodes.length
  const scene = object(list(doc.scenes, 1)[0], 'nodes extras')
  equals(
    scene.nodes,
    Array.from({ length: n }, (_, i) => i),
  )
  const extras = scene.extras as Json
  const view = extras && Object.hasOwn(extras, 'view') ? framing(extras.view) : undefined
  equals(extras, { schema: 'companion.video-room.v1', measured: false, ...(view ? { view } : {}) })
  equals(doc.extensionsUsed, ['KHR_materials_unlit'])
  equals(doc.materials, [
    {
      doubleSided: true,
      extensions: { KHR_materials_unlit: {} },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 },
    },
  ])
  equals(doc.samplers, [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }])
  equals(doc.textures, [{ source: 0, sampler: 0 }])
  const meshes = list(doc.meshes, n)
  const views = list(doc.bufferViews, 2 * n + 1)
  const accessors = list(doc.accessors, 2 * n)
  const range = (raw: unknown, length: number) => {
    const view = object(raw, 'buffer byteOffset byteLength target')
    check(
      view.target === 34962 && view.buffer === 0 && view.byteLength === length && view.byteOffset === cursor,
    )
    check(cursor + length <= bin.length)
    cursor += length
    return new Float32Array(file, bin.byteOffset + cursor - length, length / 4)
  }
  let cursor = 0
  let total = 0
  const ids = new Set<string>()
  const nodes = doc.nodes.map((raw, i) => {
    const node = object(raw, 'name mesh translation extras')
    const extras = object(node.extras, 'kind id editable')
    check(extras.kind === 'surface' || extras.kind === 'component')
    const editable = extras.kind === 'component'
    check(extras.editable === editable && typeof extras.id === 'string' && !ids.has(extras.id))
    const id = /^(surface|component)-([1-9][0-9]{0,2})$/.exec(extras.id)
    check(
      id &&
        id[1] === extras.kind &&
        node.name === (editable ? 'Component ' : 'Surface ') + id[2] &&
        node.mesh === i,
    )
    ids.add(extras.id)
    const position = vector(node.translation)
    const index = 2 * i
    equals(meshes[i], {
      primitives: [{ attributes: { POSITION: index, TEXCOORD_0: index + 1 }, mode: 4, material: 0 }],
    })
    const accessor = object(accessors[index], 'bufferView byteOffset componentType count type min max')
    const count = accessor.count
    check(typeof count === 'number' && Number.isInteger(count) && count > 0 && count % 3 === 0)
    total += count
    check(total <= 120_000)
    const base = { byteOffset: 0, componentType: 5126, count }
    const low = vector(accessor.min)
    const high = vector(accessor.max)
    equals(accessor, { ...base, bufferView: index, type: 'VEC3', min: low, max: high })
    equals(accessors[index + 1], { ...base, bufferView: index + 1, type: 'VEC2' })
    const vertices = range(views[index], 12 * count)
    const uv = range(views[index + 1], 8 * count)
    check(uv.every((value) => value >= 0 && value <= 1))
    check(
      vertices.every(
        (value, j) => coordinate(value) && value >= low[j % 3] - 1e-5 && value <= high[j % 3] + 1e-5,
      ),
    )
    return { name: String(node.name), editable, position, vertices, uv }
  })
  const image = object(views[2 * n], 'buffer byteOffset byteLength')
  check(
    image.buffer === 0 &&
      image.byteOffset === cursor &&
      typeof image.byteLength === 'number' &&
      Number.isInteger(image.byteLength),
  )
  const end = cursor + image.byteLength
  check(image.byteLength > 0 && align(end) === bin.length && bin.subarray(end).every((byte) => byte === 0))
  equals(doc.images, [{ mimeType: 'image/png', bufferView: 2 * n }])
  equals(doc.buffers, [{ byteLength: bin.length }])
  const atlas = texture(bin.subarray(cursor, end))
  return {
    view,
    parts: nodes,
    texture: atlas,
    copy(offsets) {
      check(offsets.length === n)
      const edited = (doc.nodes as Json[]).map((node, i) => {
        const delta = vector(offsets[i])
        if (!nodes[i].editable) check(delta.every((x) => x === 0))
        const translation = vector(nodes[i].position.map((x, axis) => x + delta[axis]))
        return { ...node, translation }
      })
      return encode({ ...doc, nodes: edited }, bin)
    },
  }
}
