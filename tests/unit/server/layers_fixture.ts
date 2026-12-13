/**
 * Small synthetic inputs for the layer tests: a splat GLB laid out as splat-transform 2.7.1 writes one, a scan GLB with
 * a point cloud, a 16-bit greyscale PNG, and a keyframe session with depth.
 */
import { Document, NodeIO, Primitive, VertexLayout, type Node as GltfNode } from '@gltf-transform/core'
import { deflateSync, crc32 } from 'node:zlib'
import * as fs from 'node:fs/promises'
import { KHR_GAUSSIAN_SPLATTING, KHRGaussianSplatting, SCAN_GLTF_EXTENSIONS } from '../../../server/layers/khr_gaussian_splatting.ts'
import { parseGlb } from '../../../server/layers/layer_contract.ts'

export const SPLAT = KHR_GAUSSIAN_SPLATTING
/** The SPZ compression extension's name (khr-spec spz-2 draft): the nested extension the tests give a splat. */
export const SPZ = 'KHR_gaussian_splatting_compression_spz_2'

export interface SplatFixture {
  count: number
  positions: Float32Array<ArrayBuffer>
  rotations: Float32Array<ArrayBuffer>
  scales: Float32Array<ArrayBuffer>
  opacities: Float32Array<ArrayBuffer>
  sh0: Float32Array<ArrayBuffer>
  sh1: Float32Array<ArrayBuffer>[]
}

/** A handful of gaussians with every value distinct, and rotations deliberately not unit length, as splat-transform leaves them. */
export function splatFixture(count = 5): SplatFixture {
  const positions = new Float32Array(count * 3)
  const rotations = new Float32Array(count * 4)
  const scales = new Float32Array(count * 3)
  const opacities = new Float32Array(count)
  const sh0 = new Float32Array(count * 3)
  const sh1 = [0, 1, 2].map(() => new Float32Array(count * 3))
  for (let i = 0; i < count; i++) {
    positions.set([0.1 * i - 0.2, 0.3 - 0.05 * i, 1 + 0.07 * i], i * 3)
    const angle = 0.3 * (i + 1)
    // A rotation about Y, times 2: a unit quaternion's direction, not its length.
    rotations.set([0, 2 * Math.sin(angle / 2), 0, 2 * Math.cos(angle / 2)], i * 4)
    scales.set([0.01 * (i + 1), 0.02 * (i + 1), 0.005 * (i + 1)], i * 3)
    opacities[i] = 0.2 + 0.15 * i
    sh0.set([0.4 - 0.3 * i, 0.1 * i, -0.5 + 0.25 * i], i * 3)
    for (const [k, coef] of sh1.entries()) coef.set([0.01 * k, -0.02 * i, 0.03], i * 3)
  }
  return { count, positions, rotations, scales, opacities, sh0, sh1 }
}

/** The fixture as splat-transform writes it: COLOR_0 as sRGB bytes with opacity in alpha, one node, no transform. */
export function splatDocument(fixture = splatFixture(), opts: { nodeName?: string; withExtension?: boolean } = {}): Document {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const accessor = (name: string, type: 'SCALAR' | 'VEC3' | 'VEC4', array: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>, normalized = false) =>
    doc.createAccessor(name).setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer)
  const colour = new Uint8Array(fixture.count * 4)
  for (let i = 0; i < fixture.count; i++) {
    for (let c = 0; c < 3; c++) colour[i * 4 + c] = Math.round(Math.min(1, Math.max(0, fixture.sh0[i * 3 + c] * 0.28209479177387814 + 0.5)) * 255)
    colour[i * 4 + 3] = Math.round(fixture.opacities[i] * 255)
  }
  const prim = doc.createPrimitive()
    .setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', accessor('POSITION', 'VEC3', fixture.positions))
    .setAttribute('COLOR_0', accessor('COLOR_0', 'VEC4', colour, true))
    .setAttribute(`${SPLAT}:ROTATION`, accessor('ROTATION', 'VEC4', fixture.rotations))
    .setAttribute(`${SPLAT}:SCALE`, accessor('SCALE', 'VEC3', fixture.scales))
    .setAttribute(`${SPLAT}:OPACITY`, accessor('OPACITY', 'SCALAR', fixture.opacities))
    .setAttribute(`${SPLAT}:SH_DEGREE_0_COEF_0`, accessor('SH0', 'VEC3', fixture.sh0))
  for (const [k, coef] of fixture.sh1.entries()) prim.setAttribute(`${SPLAT}:SH_DEGREE_1_COEF_${k}`, accessor(`SH1_${k}`, 'VEC3', coef))
  if (opts.withExtension !== false) {
    const ext = doc.createExtension(KHRGaussianSplatting)
    prim.setExtension(SPLAT, ext.createGaussianSplatting().setDefinition({
      kernel: 'ellipse',
      colorSpace: 'srgb_rec709_display',
      projection: 'perspective',
      sortingMethod: 'cameraDistance',
    }))
  }
  const node = doc.createNode(opts.nodeName ?? 'splat').setMesh(doc.createMesh('splat').addPrimitive(prim))
  doc.getRoot().setDefaultScene(doc.createScene('scene').addChild(node))
  return doc
}

export async function writeGlb(doc: Document): Promise<Uint8Array> {
  return new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)
}

/**
 * The GLB with an extension nested in each splat's KHR_gaussian_splatting object, as an SPZ-compressed splat has, and
 * its name in `extensionsUsed`. The server's writers refuse to make such a file, so the JSON chunk is edited and the
 * binary chunk kept. Its `bufferView` is 0 whatever that view holds: these tests need the extension there, not an SPZ
 * payload.
 */
export function withNestedSplatExtension(glb: Uint8Array, name = SPZ): Uint8Array {
  const { json, bin } = parseGlb(glb)
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const splat = prim.extensions?.[SPLAT]
      if (splat) splat.extensions = { ...(splat.extensions ?? {}), [name]: { bufferView: 0 } }
    }
  }
  json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), name])]
  return encodeGlb(json, bin)
}

/** A GLB of a JSON document and a binary chunk, each padded to four bytes as the container asks. */
function encodeGlb(json: unknown, bin: Uint8Array | null): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = Math.ceil(text.length / 4) * 4
  const binLength = bin ? Math.ceil(bin.length / 4) * 4 : 0
  const total = 20 + jsonLength + (bin ? 8 + binLength : 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + jsonLength)
  out.set(text, 20)
  if (bin) {
    view.setUint32(20 + jsonLength, binLength, true)
    view.setUint32(24 + jsonLength, 0x004e4942, true)
    out.set(bin, 28 + jsonLength)
  }
  return out
}

/** The scan point cloud with the fixture splat merged in beside it, on its own node: a scan that carries a splat. */
export async function scanWithSplatDocument(points = 64, fixture = splatFixture()): Promise<Document> {
  const doc = pointsScanDocument(points)
  const splat = splatDocument(fixture)
  const { mergeDocuments, unpartition } = await import('@gltf-transform/functions')
  const map = mergeDocuments(doc, splat)
  for (const scene of splat.getRoot().listScenes()) map.get(scene)?.dispose()
  doc.getRoot().getDefaultScene()!.addChild(map.get(splat.getRoot().listNodes()[0]) as GltfNode)
  await doc.transform(unpartition())
  return doc
}

/** A scan-like GLB: a labelled node with provenance holding a point cloud on a 0.05 m grid. */
export function pointsScanDocument(count = 64): Document {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const positions = new Float32Array(count * 3)
  const colours = new Uint8Array(count * 3)
  for (let i = 0; i < count; i++) {
    positions.set([(i % 8) * 0.05, Math.floor(i / 8) * 0.05, -1 - (i % 3) * 0.02], i * 3)
    colours.set([i % 256, (i * 3) % 256, 200], i * 3)
  }
  const prim = doc.createPrimitive().setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', doc.createAccessor('P').setType('VEC3').setArray(positions).setBuffer(buffer))
    .setAttribute('COLOR_0', doc.createAccessor('C').setType('VEC3').setArray(colours).setNormalized(true).setBuffer(buffer))
  const node = doc.createNode('Points').setMesh(doc.createMesh('points').addPrimitive(prim)).setExtras({ sessionId: 'session-a', capturedAt: '2026-12-01T10:00:00.000Z' })
  doc.getRoot().setDefaultScene(doc.createScene('scan').addChild(node))
  return doc
}

/** PNG's Paeth predictor. */
function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft
  const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft)
  return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
}

/** A 16-bit greyscale PNG, big-endian samples, rows filtered in turn with each of PNG's five filters so the decoder meets each. */
export function gray16Png(width: number, height: number, samples: number[]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width)
  ihdrView.setUint32(4, height)
  ihdr[8] = 16
  ihdr[9] = 0
  const stride = width * 2
  const raw = new Uint8Array(height * (stride + 1))
  let previous = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(stride)
    for (let x = 0; x < width; x++) {
      row[x * 2] = samples[y * width + x] >> 8
      row[x * 2 + 1] = samples[y * width + x] & 0xff
    }
    const filter = y % 5
    raw[y * (stride + 1)] = filter
    for (let x = 0; x < stride; x++) {
      const left = x >= 2 ? row[x - 2] : 0
      const up = previous[x]
      const upLeft = x >= 2 ? previous[x - 2] : 0
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]
      raw[y * (stride + 1) + 1 + x] = (row[x] - predicted) & 0xff
    }
    previous = row
  }
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** A phone depth grid as kf-NNNNN.depth stores it: uint16 little-endian millimetres, deflated. */
export function phoneDepth(samplesMm: number[]): Uint8Array {
  const raw = new Uint8Array(samplesMm.length * 2)
  const view = new DataView(raw.buffer)
  samplesMm.forEach((mm, i) => view.setUint16(i * 2, mm, true))
  return deflateSync(raw)
}

/** Writes keyframes.jsonl and each frame's files into `dir`. */
export async function writeSession(dir: string, frames: Array<{ line: Record<string, unknown>; files: Record<string, Uint8Array> }>): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  for (const frame of frames) {
    for (const [name, bytes] of Object.entries(frame.files)) await fs.writeFile(`${dir}/${name}`, bytes)
  }
  await fs.writeFile(`${dir}/keyframes.jsonl`, frames.map((frame) => JSON.stringify(frame.line)).join('\n') + '\n')
}

// ── A splat as SplatKit writes its PLY (mobile/ios/SplatKit) ─────────────────────────────────────────────────────────

/** A Gaussian in ARKit's world (metres, Y up), as SplatKit trains one. */
export interface ArkitGaussian {
  position: [number, number, number]
  /** w, x, y, z. */
  rotation: [number, number, number, number]
  /** Linear. */
  scale: [number, number, number]
  /** 0 to 1. */
  opacity: number
  dc: [number, number, number]
  /** rest[ch][c]: channel ch's coefficient c (0 is degree 1, order −1), in ARKit's world. Missing ones are 0. */
  rest?: number[][]
}

/** PLYAxes.swift, written out again here so the reader is tested against SplatKit's own turn, not against itself. */
export const PLY_AXES = {
  turnedComment: 'comment splatelier: turned 180 degrees about z from a y-up world',
  /** A unit quaternion (w, x, y, z) after the 180° turn about Z: r·q = (−z, −y, x, w). */
  turnedQuat: (w: number, x: number, y: number, z: number): [number, number, number, number] => [-z, -y, x, w],
  /** (−1)^m for f_rest coefficient c. */
  restSign: (c: number): number => {
    const l = Math.floor(Math.sqrt(c + 1))
    const m = c + 1 - l * l - l
    return m % 2 === 0 ? 1 : -1
  },
  /** SplatTable.turnedAboutZ for a position: x and y change sign. */
  turnedPosition: (p: readonly number[]): [number, number, number] => [-p[0]!, -p[1]!, p[2]!],
}

/** SplatGeometry.swift: where a point of ARKit's world, and one of the PLY, are in SplatKit's SPZ. */
export const SPLAT_GEOMETRY = {
  spzFromARKit: (p: readonly number[]): [number, number, number] => [-p[0]!, p[1]!, -p[2]!],
  spzFromPLY: (p: readonly number[]): [number, number, number] => [p[0]!, -p[1]!, -p[2]!],
}

export interface SplatKitPlyOptions {
  /** The SH degree its f_rest properties make room for. SplatKit writes 3. */
  degree?: 0 | 1 | 2 | 3
  /** The header's comment lines, whole. Default SplatKit's turned line. */
  comments?: string[]
  /** Background shell rows written after the Gaussians, as SplatKit bakes them. */
  background?: number
  /** Lines put in the header as they are, just before end_header. */
  extraHeader?: string[]
}

/** The property names of SplatKit's PLY for an SH degree: 62 floats at degree 3, normals included. */
export function splatKitPlyProperties(degree: 0 | 1 | 2 | 3 = 3): string[] {
  const rest = [0, 9, 24, 45][degree]!
  return ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...Array.from({ length: rest }, (_, k) => `f_rest_${k}`),
    'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
}

/**
 * The PLY SplatKit writes for these Gaussians (PLYWriter.writeGaussianPLY with yUpWorld): turned 180° about Z, log
 * scales, logit opacity, f_rest channel by channel, the turned comment in the header, and `background` rows at the end.
 */
export function splatKitPly(gaussians: readonly ArkitGaussian[], opts: SplatKitPlyOptions = {}): Uint8Array<ArrayBuffer> {
  const degree = opts.degree ?? 3
  const names = splatKitPlyProperties(degree)
  const perChannel = [0, 3, 8, 15][degree]!
  const rows = gaussians.length + (opts.background ?? 0)
  const header = ['ply', 'format binary_little_endian 1.0', ...(opts.comments ?? [PLY_AXES.turnedComment]), `element vertex ${rows}`,
    ...names.map((name) => `property float ${name}`), ...(opts.extraHeader ?? []), 'end_header', ''].join('\n')
  const head = new TextEncoder().encode(header)
  const out = new Uint8Array(head.length + rows * names.length * 4)
  out.set(head)
  const view = new DataView(out.buffer)
  const put = (row: number, name: string, value: number) => view.setFloat32(head.length + (row * names.length + names.indexOf(name)) * 4, value, true)
  gaussians.forEach((g, row) => {
    const [x, y, z] = PLY_AXES.turnedPosition(g.position)
    put(row, 'x', x)
    put(row, 'y', y)
    put(row, 'z', z)
    g.dc.forEach((value, ch) => put(row, `f_dc_${ch}`, value))
    for (let ch = 0; ch < 3; ch++) {
      for (let c = 0; c < perChannel; c++) put(row, `f_rest_${ch * perChannel + c}`, PLY_AXES.restSign(c) * (g.rest?.[ch]?.[c] ?? 0))
    }
    put(row, 'opacity', Math.log(g.opacity / (1 - g.opacity)))
    g.scale.forEach((value, k) => put(row, `scale_${k}`, Math.log(value)))
    PLY_AXES.turnedQuat(...g.rotation).forEach((value, k) => put(row, `rot_${k}`, value))
  })
  for (let row = gaussians.length; row < rows; row++) {
    // A shell far out, as SplatKit's environment sphere is.
    put(row, 'x', 50)
    put(row, 'scale_0', Math.log(5))
    put(row, 'scale_1', Math.log(5))
    put(row, 'scale_2', Math.log(5))
    put(row, 'rot_0', 1)
  }
  return out
}

/** Gaussians with every value distinct and some SH of degree 1 only, in ARKit's world. */
export function arkitGaussians(count = 4): ArkitGaussian[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = 0.4 * (i + 1)
    return {
      position: [0.5 * i - 0.7, 1.2 + 0.1 * i, -2 + 0.3 * i],
      rotation: [Math.cos(angle / 2), 0, Math.sin(angle / 2), 0],
      scale: [0.01 * (i + 1), 0.02 * (i + 1), 0.005 * (i + 1)],
      // Between 0 and 1 for any count: an opacity of 1 or more has no logit.
      opacity: 0.15 + (0.7 * (i + 1)) / (count + 1),
      dc: [0.4 - 0.2 * i, 0.1 * i, -0.3 + 0.2 * i],
      rest: [[0.05, -0.02 * i, 0.03], [0.01, 0.02, -0.04], [-0.06, 0.01 * i, 0.02]],
    } satisfies ArkitGaussian
  })
}
