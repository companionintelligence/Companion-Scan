/**
 * The layer contract, checked on a GLB's own bytes (src/shared/scan-layers.ts has the contract; the tests run this on
 * every layer file and bundle they make).
 *
 * glTF-Validator is not a dependency here, and it would not settle this anyway: it does not know the layer record, and
 * until it learns KHR_gaussian_splatting it reports every `KHR_gaussian_splatting:*` attribute as an invalid attribute
 * name (KhronosGroup/glTF-Validator#252), which {@link withoutKnownValidatorFalsePositives} takes out of a report when
 * one is run. So this reads what the contract says and what core glTF asks of a POINTS primitive: accessor types and
 * counts, POSITION min/max against the data, `_CONFIDENCE` and COLOR_0 in 0..1 (glTF 2.0, Meshes, Vertex Attributes:
 * every COLOR_0 component), no unsigned-int vertex attribute, strides, the extension in `extensionsUsed` and never
 * `extensionsRequired`, unit quaternions, a TRS node with a positive scale, an `updatedAt` that is a date not before
 * `createdAt`. Of a splat, what the KHR_gaussian_splatting attribute table and its text ask: every SH coefficient float32
 * VEC3, no negative SCALE value, OPACITY in 0..1.
 */

const FLOAT = 5126
const BYTE = 5120
const UNSIGNED_BYTE = 5121
const SHORT = 5122
const UNSIGNED_SHORT = 5123
const UNSIGNED_INT = 5125
const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
const BYTES: Record<number, number> = { [BYTE]: 1, [UNSIGNED_BYTE]: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2, [UNSIGNED_INT]: 4, [FLOAT]: 4 }
const SPLAT = 'KHR_gaussian_splatting'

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
  const accessor = glb.json.accessors[index]
  const view = glb.json.bufferViews?.[accessor.bufferView]
  const components = COMPONENTS[accessor.type]
  const size = BYTES[accessor.componentType]
  if (!view || !glb.bin || !components || !size) return []
  const stride = view.byteStride ?? components * size
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  const data = new DataView(glb.bin.buffer, glb.bin.byteOffset, glb.bin.byteLength)
  const out: number[][] = []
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
    out.push(element)
  }
  return out
}

/** The contract's problems with a layer file or a bundle; empty when there are none. */
export function checkLayerContract(bytes: Uint8Array): string[] {
  const problems: string[] = []
  let glb: ParsedGlb
  try {
    glb = parseGlb(bytes)
  } catch (err) {
    return [`not readable: ${err instanceof Error ? err.message : String(err)}`]
  }
  const { json } = glb
  const used: string[] = json.extensionsUsed ?? []
  const required: string[] = json.extensionsRequired ?? []
  if (required.includes(SPLAT)) problems.push(`${SPLAT} is in extensionsRequired; the spec allows extensionsUsed only`)

  // Vertex attribute views: a stride is a multiple of 4 and at most 252.
  for (const [i, view] of (json.bufferViews ?? []).entries()) {
    if (view.byteStride !== undefined && (view.byteStride % 4 !== 0 || view.byteStride > 252 || view.byteStride < 4)) {
      problems.push(`bufferViews[${i}].byteStride ${view.byteStride} is not a multiple of 4 in 4..252`)
    }
  }

  const layerNodes = (json.nodes ?? []).map((node: Json, index: number) => ({ node, index })).filter(({ node }: Json) => node.extras?.layer)
  if (layerNodes.length === 0) problems.push('no node carries extras.layer')
  for (const { node, index } of layerNodes) {
    const at = `nodes[${index}]`
    const layer = node.extras.layer
    for (const key of ['id', 'type', 'file', 'node', 'encoding', 'frame', 'units', 'producer', 'count', 'createdAt', 'source']) {
      if (layer[key] === undefined) problems.push(`${at}.extras.layer has no ${key}`)
    }
    if (layer.type !== 'lidar-points' && layer.type !== 'gaussian-splat') problems.push(`${at}.extras.layer.type is ${layer.type}`)
    if (layer.frame !== 'scan') problems.push(`${at}.extras.layer.frame is ${layer.frame}, not scan`)
    if (layer.units !== 'm') problems.push(`${at}.extras.layer.units is ${layer.units}, not m`)
    if (typeof layer.createdAt !== 'string' || Number.isNaN(Date.parse(layer.createdAt))) problems.push(`${at}.extras.layer.createdAt is not a date`)
    // A layer moved without being made again says when (src/shared/scan-layers.ts); an editor reloads it on a change.
    if (layer.updatedAt !== undefined) {
      if (typeof layer.updatedAt !== 'string' || Number.isNaN(Date.parse(layer.updatedAt))) problems.push(`${at}.extras.layer.updatedAt is not a date`)
      else if (Date.parse(layer.updatedAt) < Date.parse(layer.createdAt)) problems.push(`${at}.extras.layer.updatedAt is before its createdAt`)
    }
    if (!layer.source || typeof layer.source !== 'object') problems.push(`${at}.extras.layer.source is not an object`)
    if (node.name !== layer.node) problems.push(`${at} is named ${node.name}, its record says ${layer.node}`)
    if (node.matrix) problems.push(`${at} has a matrix; a layer node is TRS`)
    if (node.rotation && Math.abs(Math.hypot(...node.rotation) - 1) > 1e-5) problems.push(`${at}.rotation is not a unit quaternion`)
    if (node.scale && !node.scale.every((s: number) => s > 0)) problems.push(`${at}.scale is not positive`)

    const mesh = json.meshes?.[node.mesh]
    if (!mesh) {
      problems.push(`${at} has no mesh`)
      continue
    }
    if (mesh.primitives.length !== 1) problems.push(`${at}'s mesh has ${mesh.primitives.length} primitives, not one`)
    const prim = mesh.primitives[0]
    if ((prim.mode ?? 4) !== 0) problems.push(`${at}'s primitive is mode ${prim.mode ?? 4}, not POINTS`)
    const attributes: Record<string, number> = prim.attributes ?? {}
    for (const [semantic, accessorIndex] of Object.entries(attributes)) {
      const accessor = json.accessors[accessorIndex]
      if (accessor.count !== layer.count) problems.push(`${semantic} has ${accessor.count} elements, the layer says ${layer.count}`)
      if (accessor.componentType === UNSIGNED_INT) problems.push(`${semantic} is unsigned int, which a vertex attribute should not be`)
    }
    const expect = (semantic: string, types: string[], componentTypes: number[], normalized: boolean | null) => {
      const index = attributes[semantic]
      if (index === undefined) {
        problems.push(`${at} has no ${semantic}`)
        return null
      }
      const accessor = json.accessors[index]
      if (!types.includes(accessor.type)) problems.push(`${semantic} is ${accessor.type}, not ${types.join(' or ')}`)
      if (!componentTypes.includes(accessor.componentType)) problems.push(`${semantic} has componentType ${accessor.componentType}`)
      if (normalized !== null && accessor.componentType !== FLOAT && Boolean(accessor.normalized) !== normalized) {
        problems.push(`${semantic} is ${accessor.normalized ? '' : 'not '}normalized`)
      }
      return index
    }
    /** Notes the first element of an accessor with a component outside lo..hi, or one that is not a number. */
    const expectRange = (index: number | null, lo: number, hi: number, semantic: string, problem: string) => {
      if (index === null) return
      const off = readAccessor(glb, index).findIndex((v) => !v.every((c) => c >= lo && c <= hi))
      if (off !== -1) problems.push(`${semantic}[${off}] ${problem}`)
    }

    const position = expect('POSITION', ['VEC3'], [FLOAT], null)
    if (position !== null) {
      const accessor = json.accessors[position]
      if (!Array.isArray(accessor.min) || !Array.isArray(accessor.max)) problems.push('POSITION has no min/max')
      else {
        const values = readAccessor(glb, position)
        for (let c = 0; c < 3; c++) {
          const lo = Math.min(...values.map((v) => v[c]))
          const hi = Math.max(...values.map((v) => v[c]))
          if (Math.abs(lo - accessor.min[c]) > 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(hi - accessor.max[c]) > 1e-6 * Math.max(1, Math.abs(hi))) {
            problems.push(`POSITION min/max do not bound the data on axis ${c}`)
          }
        }
      }
    }

    if (layer.type === 'lidar-points') {
      expectRange(expect('COLOR_0', ['VEC3'], [FLOAT, UNSIGNED_BYTE], true), 0, 1, 'COLOR_0', 'is outside 0..1')
      const confidence = expect('_CONFIDENCE', ['SCALAR'], [FLOAT, UNSIGNED_BYTE], true)
      if (confidence !== null && readAccessor(glb, confidence).some(([v]) => !(v >= 0 && v <= 1))) problems.push('_CONFIDENCE is outside 0..1')
      if (attributes['_KEYFRAME'] !== undefined) expect('_KEYFRAME', ['SCALAR'], [UNSIGNED_BYTE, UNSIGNED_SHORT, FLOAT], false)
      if (layer.encoding !== 'gltf-points') problems.push(`a lidar layer's encoding is ${layer.encoding}`)
    } else if (layer.type === 'gaussian-splat') {
      if (!used.includes(SPLAT)) problems.push(`${SPLAT} is not in extensionsUsed`)
      const ext = prim.extensions?.[SPLAT]
      if (!ext) problems.push(`${at}'s primitive has no ${SPLAT} object`)
      else {
        if (ext.kernel !== 'ellipse') problems.push(`${SPLAT}.kernel is ${ext.kernel}`)
        if (ext.colorSpace !== 'srgb_rec709_display' && ext.colorSpace !== 'lin_rec709_display') problems.push(`${SPLAT}.colorSpace is ${ext.colorSpace}`)
      }
      const rotation = expect(`${SPLAT}:ROTATION`, ['VEC4'], [FLOAT, BYTE, SHORT], true)
      // "Scale values are linear and MUST NOT be negative": a writer that dropped exp() on log-scales fails here.
      expectRange(expect(`${SPLAT}:SCALE`, ['VEC3'], [FLOAT, UNSIGNED_BYTE, UNSIGNED_SHORT], null), 0, Infinity, `${SPLAT}:SCALE`, 'is negative')
      // A float opacity is the one encoding that can leave 0..1, where the spec calls it invalid; a sigmoid keeps it in.
      expectRange(expect(`${SPLAT}:OPACITY`, ['SCALAR'], [FLOAT, UNSIGNED_BYTE, UNSIGNED_SHORT], true), 0, 1, `${SPLAT}:OPACITY`, 'is outside 0..1')
      expect(`${SPLAT}:SH_DEGREE_0_COEF_0`, ['VEC3'], [FLOAT], null)
      // Degrees 1 to 3 are float32 VEC3 too, every coefficient: the attribute table allows no other encoding.
      for (const semantic of Object.keys(attributes).filter((name) => /^KHR_gaussian_splatting:SH_DEGREE_[1-3]_COEF_\d+$/.test(name))) {
        expect(semantic, ['VEC3'], [FLOAT], null)
      }
      expectRange(expect('COLOR_0', ['VEC3', 'VEC4'], [FLOAT, UNSIGNED_BYTE, UNSIGNED_SHORT], true), 0, 1, 'COLOR_0', 'is outside 0..1')
      // A degree's coefficients come all together, and only after every lower degree's.
      let complete = true
      for (let degree = 1; degree <= 3; degree++) {
        const present = Array.from({ length: 2 * degree + 1 }, (_, k) => attributes[`${SPLAT}:SH_DEGREE_${degree}_COEF_${k}`] !== undefined)
        if (present.some(Boolean) && (!present.every(Boolean) || !complete)) problems.push(`SH degree ${degree} is incomplete or follows a missing degree`)
        complete = complete && present.every(Boolean)
      }
      if (rotation !== null && json.accessors[rotation].componentType === FLOAT) {
        const off = readAccessor(glb, rotation).findIndex((q) => Math.abs(Math.hypot(...q) - 1) > 1e-4)
        if (off !== -1) problems.push(`${SPLAT}:ROTATION[${off}] is not a unit quaternion`)
      }
      if (layer.encoding !== SPLAT) problems.push(`a splat layer's encoding is ${layer.encoding}`)
    }
  }
  return problems
}

/** One message of a glTF-Validator report. */
export interface ValidatorMessage {
  code?: string
  message?: string
  severity?: number
  pointer?: string
}

const SPLAT_ATTRIBUTE_POINTER = /^\/meshes\/\d+\/primitives\/\d+\/attributes\/KHR_gaussian_splatting:[A-Z0-9_]+$/

/**
 * glTF-Validator's error for a `KHR_gaussian_splatting:*` attribute name, which the extension defines and the validator
 * does not yet know (KhronosGroup/glTF-Validator#252). Exactly that code at exactly that kind of pointer; an invalid
 * attribute anywhere else is still an error.
 */
export function isKnownValidatorFalsePositive(message: ValidatorMessage): boolean {
  return message.code === 'MESH_PRIMITIVE_INVALID_ATTRIBUTE' && SPLAT_ATTRIBUTE_POINTER.test(message.pointer ?? '')
}

/** A validator report's errors (severity 0), less the known false positive above. */
export function withoutKnownValidatorFalsePositives(report: { issues?: { messages?: ValidatorMessage[] } }): ValidatorMessage[] {
  return (report.issues?.messages ?? []).filter((message) => message.severity === 0 && !isKnownValidatorFalsePositive(message))
}
