/**
 * GLBs built in the test, for the editor's layer tests (editor_khr_splat.test.ts, editor_scan_layers.test.ts and the
 * panels'): POINTS primitives with the attributes the layer contract writes, packed the way glTF requires (every element
 * 4-byte aligned, a 1-byte scalar given a stride of 4), and read back with three.js's GLTFLoader as the editor reads them.
 * Most are tiny; a test of the device limits builds one of real size from typed arrays.
 *
 * Not a test file: the server suite runs `*.test.ts` only.
 */
import type { Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { khrSplatSourcePlugin } from '../../../src/viewer/khr-splat.ts'

export const FLOAT = 5126
export const BYTE = 5120
export const UNSIGNED_BYTE = 5121
export const SHORT = 5122
export const UNSIGNED_SHORT = 5123

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const
const BYTES: Record<number, number> = { [FLOAT]: 4, [BYTE]: 1, [UNSIGNED_BYTE]: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2 }

/** One attribute: its semantic, its accessor type and its values, already in the component type (ints for ints). */
export interface AttributeSpec {
  semantic: string
  type: keyof typeof COMPONENTS
  componentType?: number
  normalized?: boolean
  /** A typed array keeps a large splat's values out of a JS array of numbers. */
  values: ArrayLike<number>
  /**
   * An accessor with no buffer view, as the drafts that compress a splat write theirs (SPZ_2, L-GSC): the values only
   * count the splats and bound POSITION, and GLTFLoader fills the attribute with zeros.
   */
  noData?: boolean
}

/** One node with one POINTS primitive. */
export interface PointsNodeSpec {
  name: string
  attributes: readonly AttributeSpec[]
  /** The primitive's extensions object, e.g. { KHR_gaussian_splatting: {...} }. */
  extensions?: Record<string, unknown>
  /** The node's extras (GLTFLoader puts them in userData). */
  extras?: Record<string, unknown>
  translation?: [number, number, number]
  rotation?: [number, number, number, number]
  scale?: [number, number, number]
  /** Put the primitive's node under a parent node of this name and extras instead of at the scene root. */
  parent?: { name: string; extras?: Record<string, unknown> }
}

function write(view: DataView, offset: number, componentType: number, value: number): void {
  switch (componentType) {
    case FLOAT: view.setFloat32(offset, value, true); break
    case BYTE: view.setInt8(offset, value); break
    case UNSIGNED_BYTE: view.setUint8(offset, value); break
    case SHORT: view.setInt16(offset, value, true); break
    case UNSIGNED_SHORT: view.setUint16(offset, value, true); break
    default: throw new Error(`component type ${componentType}`)
  }
}

/** The GLB of `nodes`, every node at the scene's root (or under its `parent`). */
export function buildGlb(nodes: readonly PointsNodeSpec[], extensionsUsed: readonly string[] = [], extensionsRequired: readonly string[] = []): ArrayBuffer {
  const chunks: Uint8Array[] = []
  let binLength = 0
  const bufferViews: Array<Record<string, unknown>> = []
  const accessors: Array<Record<string, unknown>> = []
  const meshes: Array<Record<string, unknown>> = []
  const gltfNodes: Array<Record<string, unknown>> = []
  const sceneNodes: number[] = []

  for (const node of nodes) {
    const attributes: Record<string, number> = {}
    for (const spec of node.attributes) {
      const componentType = spec.componentType ?? FLOAT
      const components = COMPONENTS[spec.type]
      const count = spec.values.length / components
      const accessor: Record<string, unknown> = { componentType, count, type: spec.type }
      if (!spec.noData) {
        const elementBytes = components * BYTES[componentType]!
        // Vertex attributes are 4-byte aligned: a smaller element gets a stride of 4 (the core spec's alignment rule).
        const stride = Math.ceil(elementBytes / 4) * 4
        const bytes = new Uint8Array(count * stride)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < count; i++) {
          for (let c = 0; c < components; c++) write(view, i * stride + c * BYTES[componentType]!, componentType, spec.values[i * components + c]!)
        }
        bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: bytes.length, ...(stride !== elementBytes ? { byteStride: stride } : {}), target: 34962 })
        chunks.push(bytes)
        binLength += bytes.length
        accessor['bufferView'] = bufferViews.length - 1
      }
      if (spec.normalized) accessor['normalized'] = true
      if (spec.semantic === 'POSITION') {
        const min = [Infinity, Infinity, Infinity]
        const max = [-Infinity, -Infinity, -Infinity]
        for (let i = 0; i < count; i++) {
          for (let c = 0; c < 3; c++) {
            min[c] = Math.min(min[c]!, spec.values[i * 3 + c]!)
            max[c] = Math.max(max[c]!, spec.values[i * 3 + c]!)
          }
        }
        accessor['min'] = min
        accessor['max'] = max
      }
      accessors.push(accessor)
      attributes[spec.semantic] = accessors.length - 1
    }
    meshes.push({ name: node.name, primitives: [{ mode: 0, attributes, ...(node.extensions ? { extensions: node.extensions } : {}) }] })
    const gltfNode: Record<string, unknown> = { name: node.name, mesh: meshes.length - 1 }
    if (node.extras) gltfNode['extras'] = node.extras
    if (node.translation) gltfNode['translation'] = node.translation
    if (node.rotation) gltfNode['rotation'] = node.rotation
    if (node.scale) gltfNode['scale'] = node.scale
    gltfNodes.push(gltfNode)
    if (node.parent) {
      gltfNodes.push({ name: node.parent.name, children: [gltfNodes.length - 1], ...(node.parent.extras ? { extras: node.parent.extras } : {}) })
    }
    sceneNodes.push(gltfNodes.length - 1)
  }

  const json = {
    asset: { version: '2.0' },
    ...(extensionsUsed.length > 0 ? { extensionsUsed } : {}),
    ...(extensionsRequired.length > 0 ? { extensionsRequired } : {}),
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes: gltfNodes,
    meshes,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = Math.ceil(jsonBytes.length / 4) * 4
  const binPadded = Math.ceil(binLength / 4) * 4
  const total = 12 + 8 + jsonLength + 8 + binPadded
  const glb = new Uint8Array(total)
  const view = new DataView(glb.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, 0x4e4f534a, true)
  glb.fill(0x20, 20, 20 + jsonLength)
  glb.set(jsonBytes, 20)
  view.setUint32(20 + jsonLength, binPadded, true)
  view.setUint32(24 + jsonLength, 0x004e4942, true)
  let offset = 28 + jsonLength
  for (const chunk of chunks) {
    glb.set(chunk, offset)
    offset += chunk.length
  }
  return glb.buffer
}

/**
 * The scene three.js's GLTFLoader makes of a GLB, as the editor's loader gets it: with khrSplatSourcePlugin registered,
 * as src/viewer/viewer.ts registers it, unless `sourcePlugin` is false (a loader without it).
 */
export function loadGlb(glb: ArrayBuffer, { sourcePlugin = true }: { sourcePlugin?: boolean } = {}): Promise<Object3D> {
  const loader = new GLTFLoader()
  if (sourcePlugin) loader.register(khrSplatSourcePlugin)
  return new Promise((resolve, reject) => {
    loader.parse(glb, '', (gltf) => resolve(gltf.scene), reject)
  })
}

/** A binary little-endian PLY of float properties, read back: its property names and its rows. */
export function readPly(bytes: ArrayBuffer): { properties: string[]; comments: string[]; rows: number[][] } {
  const all = new Uint8Array(bytes)
  const marker = new TextEncoder().encode('end_header\n')
  let end = -1
  for (let i = 0; i + marker.length <= all.length && end < 0; i++) {
    if (marker.every((byte, j) => all[i + j] === byte)) end = i + marker.length
  }
  if (end < 0) throw new Error('no end_header')
  const header = new TextDecoder().decode(all.subarray(0, end)).split('\n')
  if (header[0] !== 'ply' || header[1] !== 'format binary_little_endian 1.0') throw new Error(`header ${header.slice(0, 2).join(' / ')}`)
  const count = Number(header.find((line) => line.startsWith('element vertex '))!.split(' ')[2])
  const properties = header.filter((line) => line.startsWith('property ')).map((line) => {
    const [, type, name] = line.split(' ')
    if (type !== 'float') throw new Error(`property ${name} is ${type}`)
    return name!
  })
  const comments = header.filter((line) => line.startsWith('comment ')).map((line) => line.slice('comment '.length))
  const view = new DataView(bytes, end)
  if (view.byteLength !== count * properties.length * 4) throw new Error(`body is ${view.byteLength} bytes for ${count} rows`)
  const rows = Array.from({ length: count }, (_, i) => properties.map((_, p) => view.getFloat32((i * properties.length + p) * 4, true)))
  return { properties, comments, rows }
}
