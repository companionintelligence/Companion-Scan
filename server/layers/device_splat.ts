/**
 * A Gaussian splat made on a device, made into its scan's splat layer (G18). The input is the PLY SplatKit writes
 * (mobile/ios/SplatKit) at the end of the iPhone's own splat solve or of "Solve on this Mac". It is read as it arrives
 * and written through the splat layer writer (./splat_layer.ts `splatLayerFromDocument`), so the file is the one a
 * splat-finish makes: one node `gaussian-splat`, KHR_gaussian_splatting used and never required, a linear COLOR_0, and
 * its record in `<base>.layers.json` (src/shared/scan-layers.ts). The route is ./device_splat_route.ts.
 *
 * ## The frame
 *
 * SplatKit trains in ARKit's world (metres, gravity aligned, Y up) and writes its PLY turned 180° about Z, to the usual
 * 3DGS axes, with the header line `comment splatelier: turned 180 degrees about z from a y-up world`
 * (Trainer/Export/PLYAxes.swift). The same turn takes it back, as PLYAxes says: x and y change sign, a quaternion
 * q = (w, x, y, z) becomes r·q = (−z, −y, x, w) with r = (0, 0, 0, 1), and each real SH coefficient of order m is
 * multiplied by (−1)^m. A PLY without that line says nothing of which way up it is (one SplatKit wrote before it turned
 * them is Y up, one from COLMAP's world Y down), so it is refused rather than placed upside down.
 *
 * SplatKit's SPZ is the same splat turned 180° about Y instead (SplatSolve/Core/SplatGeometry.swift `spzFromARKit`).
 * This server has no SPZ reader: the only one in the repo is splat-transform's WASM module, which loads the PlayCanvas
 * engine with it and is run only as a command (server/splat/splat_finish.ts). So an SPZ is refused, and both apps send
 * the PLY they keep beside it.
 *
 * Where the splat then goes in the scan is its placement (./splat_layer.ts):
 *
 *  - `scan-session`: solved from this scan's own camera frames, as the Mac's solve is, so ARKit's world of the capture
 *    is the scan's frame. The `capture` placement, the identity, which a SplatKit splat-train gets too.
 *  - `own-session`: made from a capture of its own, as the iPhone's splat solve is (it runs an ARKit session of its own).
 *    Nothing places that in this scan, so it is `unaligned`: it stands upright at the scan's origin, as its own world
 *    has it, and the record's `placementNote` says so.
 *
 * ## What is refused
 *
 * Each refusal is a {@link DeviceSplatRefusal}: an HTTP status, a code and a sentence for the person who sent it. In the
 * order they can be found, so a bad upload is refused before its body is read wherever that can be told:
 *
 *  - from the header: an SPZ (415), a PLY that is ASCII, compressed (a `chunk` element) or not all float (415), a header
 *    that cannot be read or lacks a property a splat needs (400), no SplatKit turn line (422), more Gaussians than the
 *    budget or more bytes (413), no Gaussians (422), a background that leaves none (400), and a Content-Length that is
 *    not the header plus its rows (400);
 *  - from the body: more bytes than the rows take, or fewer (400), and a value that is not finite, a scale that would
 *    be infinite included (422).
 *
 * Mirrored data cannot come from a 3DGS PLY: its scales are logarithms, whose exponentials are positive, and its
 * rotations are quaternions, which hold no reflection. The turn above is a rotation, and the writer refuses a placement
 * that is a reflection (./splat_layer.ts `decomposeSimilarity`), so no layer made here is mirrored.
 *
 * ## Memory
 *
 * The rows are decoded into the layer's arrays as they arrive, and the upload is never held whole. The arrays are about
 * the size of the layer file, and the write makes the file once more, so a conversion needs about twice to three times
 * the layer's size. The route runs one at a time.
 */
import { Document, Primitive } from '@gltf-transform/core'
import { parsePlyHeader } from '../splat/splat_ply_stats.ts'
import { EXPORT_SPLAT_BUDGET, type ExportSplatBudget } from './export_layers.ts'
import { KHR_GAUSSIAN_SPLATTING, KHRGaussianSplatting, SPLAT_ATTRIBUTE_PREFIX } from './khr_gaussian_splatting.ts'
import { splatLayerFromDocument, splatLayerPlacement, type SplatPlacement } from './splat_layer.ts'
import { layerFileName, type ScanLayerRecord } from '../../src/shared/scan-layers.ts'

/** The header line, after the word `comment`, of a PLY SplatKit turned from ARKit's world (PLYAxes.turnedComment). */
export const SPLATKIT_TURNED_COMMENT = 'splatelier: turned 180 degrees about z from a y-up world'

/**
 * The most a device's splat may be: the desktop's splat budget, which the whole-Place export holds its splats to as
 * well. A layer is one splat artifact that an editor downloads and draws, and a desktop is the largest editor there is.
 * tests/unit/node/export_splat_budget.test.ts holds it to src/viewer/splat-budget.ts `SPLAT_BUDGETS.desktop`.
 */
export const DEVICE_SPLAT_BUDGET: Readonly<ExportSplatBudget> = EXPORT_SPLAT_BUDGET

/** What the record says wrote the layer file. */
export const DEVICE_SPLAT_PRODUCER = 'companion-scan device-splat'

/** Where a device's splat was trained: from this scan's own frames, or from a capture of its own. */
export type DeviceSplatTrained = 'scan-session' | 'own-session'

/** The placement note of a splat made from a capture of its own. */
export const OWN_SESSION_NOTE = 'it was made from a capture of its own, so nothing places it in this scan: it stands upright at the scan\'s origin'

/** The longest PLY header read, as server/splat/splat_ply_stats.ts reads one. A degree-3 3DGS header is about 2 KiB. */
const HEADER_MAX_BYTES = 64 * 1024

/** The properties a splat cannot do without. f_rest_* come on top, and nx, ny, nz and any other float are passed over. */
const REQUIRED_PROPERTIES = [
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
] as const

/** f_rest coefficients per colour channel for SH degree 0 to 3. */
const REST_PER_CHANNEL = [0, 3, 8, 15] as const

export type DeviceSplatRefusalStatus = 400 | 408 | 413 | 415 | 422

/** Why a device's splat is not taken, as the route answers it. */
export class DeviceSplatRefusal extends Error {
  readonly status: DeviceSplatRefusalStatus
  readonly code: string

  constructor(status: DeviceSplatRefusalStatus, code: string, message: string) {
    super(message)
    this.name = 'DeviceSplatRefusal'
    this.status = status
    this.code = code
  }
}

/** What a SplatKit PLY's header says, once it is one this reader takes. */
export interface DeviceSplatHeader {
  /** Bytes before the first row. */
  headerBytes: number
  /** Rows the header declares. */
  rows: number
  /** Bytes a row takes. */
  stride: number
  /** The SH degree its f_rest properties make room for: SplatKit always makes room for 3. */
  shDegree: number
  /** Where in a row each property is, by name. */
  offsets: ReadonlyMap<string, number>
}

/** A device's splat, read and turned into the scan frame: what the layer holds. */
export interface DeviceSplat {
  /** Gaussians the layer holds: the file's rows less the background shell at their end. */
  count: number
  /** Rows in the file. */
  rows: number
  /** Rows at the end of the file left out: the background shell SplatKit bakes around a capture. */
  backgroundLeftOut: number
  /** The SH degree its coefficients use: the file's, less degrees whose coefficients are all zero (SplatKit pads to 3). */
  shDegree: number
  /** Metres, in the scan frame. */
  positions: Float32Array<ArrayBuffer>
  /** x, y, z, w, as read and turned; the writer makes them unit length. */
  rotations: Float32Array<ArrayBuffer>
  /** Linear. */
  scales: Float32Array<ArrayBuffer>
  /** 0 to 1. */
  opacities: Float32Array<ArrayBuffer>
  /** The DC coefficients, R G B. */
  sh0: Float32Array<ArrayBuffer>
  /** Degrees 1 to `shDegree`, coefficient by coefficient: degree l's k-th at l² − 1 + k, R G B per Gaussian. */
  shRest: Float32Array<ArrayBuffer>[]
}

/** A point of SplatKit's PLY in ARKit's world: the half turn about Z. */
export function turnedPosition(x: number, y: number, z: number): [number, number, number] {
  return [-x, -y, z]
}

/** A PLY quaternion (rot_0..3 = w, x, y, z) after the half turn about Z, as KHR_gaussian_splatting stores it: x, y, z, w. */
export function turnedRotation(w: number, x: number, y: number, z: number): [number, number, number, number] {
  // r·q = (−z, −y, x, w) as w, x, y, z.
  return [-y, x, w, -z]
}

/** The sign the half turn about Z gives f_rest coefficient `c` of a channel (0 is degree 1, order −1): (−1)^m. */
export function restSign(c: number): 1 | -1 {
  const l = Math.floor(Math.sqrt(c + 1))
  const m = c + 1 - l * l - l
  return m % 2 === 0 ? 1 : -1
}

/** Whether these bytes start an SPZ: gzip, as SPZ files are, or an uncompressed SPZ's NGSP magic. */
export function looksLikeSpz(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return true
  return bytes.length >= 4 && bytes[0] === 0x4e && bytes[1] === 0x47 && bytes[2] === 0x53 && bytes[3] === 0x50
}

const SPZ_REFUSAL = 'This is an SPZ file, and the server cannot read SPZ. Send the splat\'s .ply: the app keeps one beside the .spz.'

/** The byte after the `end_header` line, or -1 when the first {@link HEADER_MAX_BYTES} bytes hold none. */
function headerEnd(bytes: Uint8Array): number {
  // Latin-1 makes one character of each byte, so where the match is in the string is where it is in the bytes.
  const probe = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, HEADER_MAX_BYTES)).toString('latin1')
  const match = /end_header\r?\n/.exec(probe)
  return match ? match.index + match[0].length : -1
}

function badHeader(message: string): DeviceSplatRefusal {
  return new DeviceSplatRefusal(400, 'bad-header', message)
}

/** The header of a SplatKit PLY, from its bytes up to and including the `end_header` line. Throws a refusal. */
export function readDeviceSplatHeader(head: Uint8Array, budget: ExportSplatBudget = DEVICE_SPLAT_BUDGET): DeviceSplatHeader {
  if (looksLikeSpz(head)) throw new DeviceSplatRefusal(415, 'spz-not-taken', SPZ_REFUSAL)
  const end = headerEnd(head)
  if (end < 0) throw badHeader(`This is not a PLY file the server can read: it has no end_header line in its first ${HEADER_MAX_BYTES} bytes.`)
  // A PLY header is ASCII, and the offsets below count bytes and characters alike only if it is.
  if (head.subarray(0, end).some((byte) => byte >= 0x80)) throw badHeader('Its PLY header holds characters that are not ASCII.')
  if (!/^ply\r?\n/.test(String.fromCharCode(...head.subarray(0, 5)))) throw badHeader('This is not a PLY file: it does not start with "ply".')
  const header = parsePlyHeader(head.subarray(0, end))
  if (!header || header.dataOffset !== end) {
    throw badHeader('Its PLY header cannot be read: a property type PLY does not have, a list, big-endian data, or no x, y and z.')
  }
  if (header.format !== 'binary_little_endian') {
    throw new DeviceSplatRefusal(415, 'ply-format-not-taken', 'Its PLY is ASCII. The server takes the binary PLY SplatKit writes.')
  }
  if (header.elements.length !== 1 || header.elements[0]!.name !== 'vertex') {
    const compressed = header.elements.some((element) => element.name === 'chunk')
    throw new DeviceSplatRefusal(415, 'ply-format-not-taken', compressed
      ? 'Its PLY is a compressed one (it has a chunk element), which the server cannot read. Send the PLY the app saved.'
      : `Its PLY has the elements ${header.elements.map((element) => element.name).join(', ')}; the server takes one element of vertices, as SplatKit writes.`)
  }
  const rows = header.vertexCount
  if (!Number.isSafeInteger(rows) || rows < 0) throw badHeader('Its PLY header does not say how many Gaussians it holds.')
  const offsets = new Map<string, number>()
  for (const [index, name] of header.propertyNames.entries()) {
    const type = header.propertyTypes[index]
    if (type !== 'float' && type !== 'float32') {
      throw new DeviceSplatRefusal(415, 'ply-format-not-taken', `Its property ${name} is ${type}. The server reads a PLY of float properties, as SplatKit writes.`)
    }
    if (offsets.has(name)) throw badHeader(`Its PLY header names the property ${name} twice.`)
    offsets.set(name, index * 4)
  }
  const missing = REQUIRED_PROPERTIES.filter((name) => !offsets.has(name))
  if (missing.length > 0) throw badHeader(`Its PLY has no ${missing.join(', ')}: it is not a Gaussian splat as SplatKit writes one.`)
  const rest = header.propertyNames.filter((name) => name.startsWith('f_rest_'))
  const shDegree = REST_PER_CHANNEL.findIndex((perChannel) => perChannel * 3 === rest.length)
  if (shDegree < 0 || rest.some((name, k) => !offsets.has(`f_rest_${k}`) || name.length === 0)) {
    throw badHeader(`Its PLY has ${rest.length} f_rest properties; a splat has 0, 9, 24 or 45, named f_rest_0 onwards.`)
  }
  if (!header.comments.includes(SPLATKIT_TURNED_COMMENT)) {
    throw new DeviceSplatRefusal(422, 'unknown-frame', 'Its PLY does not say which way up it is (SplatKit marks its PLYs "turned 180 degrees about z '
      + 'from a y-up world"), so the server cannot place it in the scan. Make the splat again with this version of the app.')
  }
  if (rows > budget.maxSplats) {
    throw new DeviceSplatRefusal(413, 'too-many-gaussians', `It holds ${rows} Gaussians, more than the ${budget.maxSplats} the server takes for one splat.`)
  }
  const stride = header.stride
  const size = end + rows * stride
  if (size > budget.maxBytes) {
    throw new DeviceSplatRefusal(413, 'too-large', `It is ${size} bytes, more than the ${budget.maxBytes} the server takes for one splat.`)
  }
  return { headerBytes: end, rows, stride, shDegree, offsets }
}

export interface DeviceSplatReadOptions {
  budget?: ExportSplatBudget
  /** Rows at the end of the file that are the background shell, which the layer leaves out. */
  background?: number
  /** The upload's Content-Length, when it gave one: the header and its rows must be exactly that. */
  declaredBytes?: number | null
}

/**
 * Everything that can be told of a SplatKit PLY from its header (`head`, its bytes up to the `end_header` line or
 * further): {@link readDeviceSplatHeader}'s refusals, a background that leaves no Gaussian, and a declared size that is
 * not the header and its rows. Throws a refusal. The route asks this alone of a header sent to be checked before the
 * splat is (./device_splat_route.ts, `check=1`).
 */
export function checkDeviceSplatHeader(head: Uint8Array, opts: DeviceSplatReadOptions = {}): DeviceSplatHeader {
  const background = opts.background ?? 0
  const end = headerEnd(head)
  const header = readDeviceSplatHeader(end < 0 ? head : head.subarray(0, end), opts.budget ?? DEVICE_SPLAT_BUDGET)
  if (header.rows === 0) throw new DeviceSplatRefusal(422, 'no-gaussians', 'Its PLY holds no Gaussians.')
  if (!Number.isSafeInteger(background) || background < 0 || background >= header.rows) {
    throw new DeviceSplatRefusal(400, 'bad-background', `The background (${background} rows) leaves none of its ${header.rows} Gaussians.`)
  }
  const expected = header.headerBytes + header.rows * header.stride
  if (opts.declaredBytes !== null && opts.declaredBytes !== undefined && opts.declaredBytes !== expected) {
    throw new DeviceSplatRefusal(400, 'size-mismatch', `Its header declares ${header.rows} Gaussians, which take ${expected} bytes with the header, `
      + `but the upload is ${opts.declaredBytes} bytes.`)
  }
  return header
}

/** Where in a row each property a splat needs is. */
type RowOffsets = Record<(typeof REQUIRED_PROPERTIES)[number], number>

/** Rows decoded into the layer's arrays, turned into the scan frame as they come. */
class RowWriter {
  readonly splat: DeviceSplat
  private next = 0
  private readonly o: RowOffsets
  private readonly rest: number[]
  private readonly perChannel: number
  private readonly signs: number[]
  private readonly degreeOf: number[]
  /** Whether any coefficient of each degree is not zero. */
  private readonly used = [true, false, false, false]

  constructor(header: DeviceSplatHeader, count: number, background: number) {
    const at = (name: string) => header.offsets.get(name)!
    this.o = Object.fromEntries(REQUIRED_PROPERTIES.map((name) => [name, at(name)])) as RowOffsets
    this.perChannel = REST_PER_CHANNEL[header.shDegree]!
    this.rest = Array.from({ length: this.perChannel * 3 }, (_, k) => at(`f_rest_${k}`))
    this.signs = Array.from({ length: this.perChannel }, (_, c) => restSign(c))
    this.degreeOf = Array.from({ length: this.perChannel }, (_, c) => Math.floor(Math.sqrt(c + 1)))
    this.splat = {
      count,
      rows: header.rows,
      backgroundLeftOut: background,
      shDegree: header.shDegree,
      positions: new Float32Array(count * 3),
      rotations: new Float32Array(count * 4),
      scales: new Float32Array(count * 3),
      opacities: new Float32Array(count),
      sh0: new Float32Array(count * 3),
      // Zero-filled, and only the coefficients that are not zero are written: degrees SplatKit only pads cost no pages.
      shRest: Array.from({ length: this.perChannel }, () => new Float32Array(count * 3)),
    }
  }

  /** The row at `offset` of `view`. The background shell's rows are counted and passed over. */
  row(view: DataView, offset: number): void {
    const i = this.next++
    if (i >= this.splat.count) return
    const o = this.o
    const f = (at: number) => view.getFloat32(offset + at, true)
    const x = f(o.x), y = f(o.y), z = f(o.z)
    const d0 = f(o.f_dc_0), d1 = f(o.f_dc_1), d2 = f(o.f_dc_2)
    const logit = f(o.opacity)
    const s0 = f(o.scale_0), s1 = f(o.scale_1), s2 = f(o.scale_2)
    const w = f(o.rot_0), qx = f(o.rot_1), qy = f(o.rot_2), qz = f(o.rot_3)
    const finite = Number.isFinite
    if (!(finite(x) && finite(y) && finite(z) && finite(d0) && finite(d1) && finite(d2) && finite(logit)
      && finite(s0) && finite(s1) && finite(s2) && finite(w) && finite(qx) && finite(qy) && finite(qz))) {
      throw notFinite(i)
    }
    const { positions, rotations, scales, opacities, sh0, shRest } = this.splat
    const [px, py, pz] = turnedPosition(x, y, z)
    positions[i * 3] = px
    positions[i * 3 + 1] = py
    positions[i * 3 + 2] = pz
    const [rx, ry, rz, rw] = turnedRotation(w, qx, qy, qz)
    rotations[i * 4] = rx
    rotations[i * 4 + 1] = ry
    rotations[i * 4 + 2] = rz
    rotations[i * 4 + 3] = rw
    scales[i * 3] = Math.exp(s0)
    scales[i * 3 + 1] = Math.exp(s1)
    scales[i * 3 + 2] = Math.exp(s2)
    // A logarithm past about 88 is a scale no float holds.
    if (!(finite(scales[i * 3]!) && finite(scales[i * 3 + 1]!) && finite(scales[i * 3 + 2]!))) throw notFinite(i, 'a scale too large to hold')
    opacities[i] = 1 / (1 + Math.exp(-logit))
    sh0[i * 3] = d0
    sh0[i * 3 + 1] = d1
    sh0[i * 3 + 2] = d2
    const perChannel = this.perChannel
    for (let ch = 0; ch < 3; ch++) {
      for (let c = 0; c < perChannel; c++) {
        const value = f(this.rest[ch * perChannel + c]!)
        if (value === 0) continue
        if (!finite(value)) throw notFinite(i)
        shRest[c]![i * 3 + ch] = this.signs[c]! * value
        this.used[this.degreeOf[c]!] = true
      }
    }
  }

  /** The splat, once every row has come, without the SH degrees at the top whose coefficients are all zero. */
  finish(): DeviceSplat {
    let degree = this.splat.shDegree
    while (degree > 0 && !this.used[degree]) degree -= 1
    return { ...this.splat, shDegree: degree, shRest: this.splat.shRest.slice(0, (degree + 1) ** 2 - 1) }
  }
}

function notFinite(row: number, what = 'a value that is not a finite number'): DeviceSplatRefusal {
  return new DeviceSplatRefusal(422, 'not-finite', `Gaussian ${row + 1} of the splat has ${what}, so the splat cannot be drawn.`)
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

/**
 * Reads a SplatKit PLY as its chunks arrive, refusing it as soon as it can tell ({@link DeviceSplatRefusal}): the
 * header before any row is read, and a row as it comes. Leaves the last `background` rows out.
 */
export async function readDeviceSplatPly(chunks: AsyncIterable<Uint8Array>, opts: DeviceSplatReadOptions = {}): Promise<DeviceSplat> {
  const budget = opts.budget ?? DEVICE_SPLAT_BUDGET
  const background = opts.background ?? 0
  let head: Uint8Array = new Uint8Array(0)
  let header: DeviceSplatHeader | null = null
  let writer: RowWriter | null = null
  let carry: Uint8Array = new Uint8Array(0)
  let bodyBytes = 0

  const feed = (bytes: Uint8Array): void => {
    const h = header!
    bodyBytes += bytes.length
    if (bodyBytes > h.rows * h.stride) {
      throw new DeviceSplatRefusal(400, 'size-mismatch', `It has more bytes than the ${h.rows} Gaussians its header declares take.`)
    }
    let at = 0
    if (carry.length > 0) {
      const need = h.stride - carry.length
      if (bytes.length < need) {
        carry = concat(carry, bytes)
        return
      }
      const row = concat(carry, bytes.subarray(0, need))
      writer!.row(new DataView(row.buffer, row.byteOffset, row.byteLength), 0)
      carry = new Uint8Array(0)
      at = need
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (; at + h.stride <= bytes.length; at += h.stride) writer!.row(view, at)
    // A copy: the chunk's buffer is not this reader's to keep.
    if (at < bytes.length) carry = bytes.slice(at)
  }

  for await (const chunk of chunks) {
    if (header) {
      feed(chunk)
      continue
    }
    head = concat(head, chunk)
    if (looksLikeSpz(head)) throw new DeviceSplatRefusal(415, 'spz-not-taken', SPZ_REFUSAL)
    const end = headerEnd(head)
    if (end < 0) {
      if (head.length >= HEADER_MAX_BYTES) readDeviceSplatHeader(head, budget)
      continue
    }
    header = checkDeviceSplatHeader(head.subarray(0, end), { ...opts, budget })
    writer = new RowWriter(header, header.rows - background, background)
    if (head.length > end) feed(head.subarray(end))
  }
  if (!header || !writer) {
    if (looksLikeSpz(head)) throw new DeviceSplatRefusal(415, 'spz-not-taken', SPZ_REFUSAL)
    throw head.length === 0
      ? new DeviceSplatRefusal(400, 'bad-header', 'The upload is empty.')
      : badHeader('This is not a PLY file the server can read: it ends before its header does.')
  }
  if (bodyBytes !== header.rows * header.stride) {
    throw new DeviceSplatRefusal(400, 'size-mismatch',
      `It ends after ${Math.floor(bodyBytes / header.stride)} of the ${header.rows} Gaussians its header declares.`)
  }
  return writer.finish()
}

/**
 * The splat as a glTF document laid out as splat-transform writes one (one POINTS primitive with KHR_gaussian_splatting's
 * attributes, float32, and its extension object), in the frame it was turned to. The writer adds COLOR_0.
 */
export function deviceSplatDocument(splat: DeviceSplat): Document {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const accessor = (name: string, type: 'SCALAR' | 'VEC3' | 'VEC4', array: Float32Array<ArrayBuffer>) =>
    doc.createAccessor(name).setType(type).setArray(array).setBuffer(buffer)
  const prim = doc.createPrimitive()
    .setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', accessor('POSITION', 'VEC3', splat.positions))
    .setAttribute(`${SPLAT_ATTRIBUTE_PREFIX}ROTATION`, accessor('ROTATION', 'VEC4', splat.rotations))
    .setAttribute(`${SPLAT_ATTRIBUTE_PREFIX}SCALE`, accessor('SCALE', 'VEC3', splat.scales))
    .setAttribute(`${SPLAT_ATTRIBUTE_PREFIX}OPACITY`, accessor('OPACITY', 'SCALAR', splat.opacities))
    .setAttribute(`${SPLAT_ATTRIBUTE_PREFIX}SH_DEGREE_0_COEF_0`, accessor('SH_DEGREE_0_COEF_0', 'VEC3', splat.sh0))
  for (let degree = 1; degree <= splat.shDegree; degree++) {
    for (let k = 0; k <= 2 * degree; k++) {
      const name = `SH_DEGREE_${degree}_COEF_${k}`
      prim.setAttribute(`${SPLAT_ATTRIBUTE_PREFIX}${name}`, accessor(name, 'VEC3', splat.shRest[degree * degree - 1 + k]!))
    }
  }
  // splat-transform's object: the SH are display sRGB, which the writer's COLOR_0 decodes to linear.
  prim.setExtension(KHR_GAUSSIAN_SPLATTING, doc.createExtension(KHRGaussianSplatting).createGaussianSplatting().setDefinition({
    kernel: 'ellipse',
    colorSpace: 'srgb_rec709_display',
    sortingMethod: 'cameraDistance',
    projection: 'perspective',
  }))
  const node = doc.createNode('splat').setMesh(doc.createMesh('splat').addPrimitive(prim))
  doc.getRoot().setDefaultScene(doc.createScene('scene').addChild(node))
  return doc
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** Where a device's splat goes in its scan (see the header). */
export function deviceSplatPlacement(trained: DeviceSplatTrained): SplatPlacement {
  if (trained === 'scan-session') return splatLayerPlacement({ trainTool: 'splatkit' })
  return { state: 'unaligned', matrix: [...IDENTITY], note: OWN_SESSION_NOTE }
}

export interface DeviceSplatBuild {
  /** The scan's file name, `<base>.glb`. */
  scanFile: string
  trained: DeviceSplatTrained
  createdAt: string
  /** The capture session it was solved from, when the sender says: the Mac's solve does. Kept in the record only. */
  sessionId?: string
}

/** The layer file and its record. Throws as ./splat_layer.ts `splatLayerFromDocument` does. */
export async function buildDeviceSplatLayer(splat: DeviceSplat, build: DeviceSplatBuild): Promise<{ bytes: Uint8Array; record: ScanLayerRecord }> {
  return splatLayerFromDocument(deviceSplatDocument(splat), {
    scanFile: build.scanFile,
    file: layerFileName(build.scanFile, 'gaussian-splat'),
    placement: deviceSplatPlacement(build.trained),
    producer: DEVICE_SPLAT_PRODUCER,
    createdAt: build.createdAt,
    job: 'device-upload',
    source: {
      trainer: 'splatkit',
      trained: build.trained,
      format: 'ply',
      ...(build.sessionId ? { sessionId: build.sessionId } : {}),
      rows: splat.rows,
      backgroundLeftOut: splat.backgroundLeftOut,
      shDegree: splat.shDegree,
    },
  })
}
