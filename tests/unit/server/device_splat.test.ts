/**
 * A splat made on a device, made into its scan's splat layer (G18): server/layers/device_splat.ts reading SplatKit's PLY,
 * and POST /scans/:filename/splat-layer (server/layers/device_splat_route.ts) on an app of its own. The owner check of
 * the real server is tests/unit/server/server_core_device_splat.test.ts.
 *
 * The PLYs are written as SplatKit writes them (layers_fixture.ts splatKitPly, after PLYAxes.swift), so the turn back
 * to ARKit's world is held to SplatKit's own turn, not to the reader's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/device_splat.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Hono } from 'hono'
import { assert, assertAlmostEquals, assertEquals, assertFalse, assertRejects } from './assert.ts'
import { checkLayerContract, parseGlb, readAccessor } from '../../../server/layers/layer_contract.ts'
import {
  buildDeviceSplatLayer,
  DEVICE_SPLAT_BUDGET,
  DEVICE_SPLAT_PRODUCER,
  deviceSplatDocument,
  DeviceSplatRefusal,
  OWN_SESSION_NOTE,
  readDeviceSplatPly,
  restSign,
  turnedPosition,
  turnedRotation,
  type DeviceSplatReadOptions,
} from '../../../server/layers/device_splat.ts'
import {
  DEVICE_SPLAT_IDLE_MS,
  DEVICE_SPLAT_MIN_BYTES_PER_SECOND,
  registerDeviceSplatRoute,
  type DeviceSplatRouteDeps,
} from '../../../server/layers/device_splat_route.ts'
import { buildSplatLayerGlb, placeSplatLayer, splatLayerFromDocument, splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { presentScanLayers, readScanLayers, upsertScanLayer } from '../../../server/layers/scan_layers.ts'
import { isDerivedScanFile, type ScanLayerRecord } from '../../../src/shared/scan-layers.ts'
import { sendRefusalText } from '../../../src/viewer/device-splat-send.ts'
import { EXPORT_SPLAT_BUDGET } from '../../../server/layers/export_layers.ts'
import {
  arkitGaussians,
  PLY_AXES,
  SPLAT_GEOMETRY,
  splatDocument,
  splatKitPly,
  splatKitPlyProperties,
  writeGlb,
  pointsScanDocument,
  type ArkitGaussian,
} from './layers_fixture.ts'

const SCAN = '1700000000001_room.glb'
const LAYER = '1700000000001_room.splat.glb'

/** Bytes of a PLY's header, its end_header line included. */
function headerBytes(ply: Uint8Array): number {
  return new TextDecoder('latin1').decode(ply.subarray(0, 64 * 1024)).indexOf('end_header\n') + 'end_header\n'.length
}

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size)
}

function read(bytes: Uint8Array, opts: DeviceSplatReadOptions = {}, size = 4096) {
  return readDeviceSplatPly(chunked(bytes, size), opts)
}

/** The layer's splat primitive's attributes, by name, as numbers. */
function layerAttributes(bytes: Uint8Array): Map<string, number[][]> {
  const glb = parseGlb(bytes)
  const attributes = glb.json.meshes[0].primitives[0].attributes as Record<string, number>
  return new Map(Object.entries(attributes).map(([name, index]) => [name, readAccessor(glb, index)]))
}

/** The rotation matrix of a unit quaternion given as x, y, z, w. */
function matrix([x, y, z, w]: number[]): number[][] {
  return [
    [1 - 2 * (y! * y! + z! * z!), 2 * (x! * y! - z! * w!), 2 * (x! * z! + y! * w!)],
    [2 * (x! * y! + z! * w!), 1 - 2 * (x! * x! + z! * z!), 2 * (y! * z! - x! * w!)],
    [2 * (x! * z! - y! * w!), 2 * (y! * z! + x! * w!), 1 - 2 * (x! * x! + y! * y!)],
  ]
}

const apply = (m: number[][], v: number[]) => m.map((row) => row[0]! * v[0]! + row[1]! * v[1]! + row[2]! * v[2]!)

/** A Gaussian's covariance, R·S·Sᵀ·Rᵀ, from its quaternion (x, y, z, w) and linear scale. */
function covariance(q: number[], scale: number[]): number[][] {
  const r = matrix(q)
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => r[i]!.reduce((sum, _, k) => sum + r[i]![k]! * scale[k]! ** 2 * r[j]![k]!, 0)))
}

const xyzw = (q: ArkitGaussian['rotation']) => [q[1], q[2], q[3], q[0]]

function det3(m: number[][]): number {
  return m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!)
    - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!)
    + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
}

async function layerOf(gaussians: ArkitGaussian[], trained: 'scan-session' | 'own-session' = 'scan-session', opts: DeviceSplatReadOptions = {}, ply = splatKitPly(gaussians)) {
  const splat = await read(ply, opts)
  return { splat, ...(await buildDeviceSplatLayer(splat, { scanFile: SCAN, trained, createdAt: '2026-12-06T10:00:00.000Z' })) }
}

// ── The frame turn ──────────────────────────────────────────────────────────────────────────────────────────────────

test('the frame turn: a known point and a known quaternion come back in ARKit\'s world', async () => {
  // 90° about ARKit's Y: x turns to −z, z to x, and y stays.
  const quarter: ArkitGaussian = {
    position: [1, 2, 3], rotation: [Math.SQRT1_2, 0, Math.SQRT1_2, 0], scale: [0.1, 0.2, 0.3], opacity: 0.5, dc: [0, 0, 0],
  }
  const ply = splatKitPly([quarter])
  // As SplatKit writes it: (1, 2, 3) is (−1, −2, 3) in the PLY.
  const headerLength = headerBytes(ply)
  const plyPoint = [0, 1, 2].map((k) => new DataView(ply.buffer).getFloat32(headerLength + k * 4, true))
  assertEquals(plyPoint, [-1, -2, 3])

  const { bytes } = await layerOf([quarter])
  const attributes = layerAttributes(bytes)
  assertEquals(attributes.get('POSITION'), [[1, 2, 3]])
  const rotation = attributes.get('KHR_gaussian_splatting:ROTATION')![0]!
  // Every axis: the half turn about Z leaves z where it was, so where x goes alone cannot tell a turned quaternion from one
  // read as it lies in the PLY; where y goes can.
  const axes: Array<[number[], number[]]> = [[[1, 0, 0], [0, 0, -1]], [[0, 1, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 0]]]
  for (const [axis, expected] of axes) {
    const turned = apply(matrix(rotation), axis)
    for (const [k, value] of expected.entries()) assertAlmostEquals(turned[k]!, value, 1e-6, `${axis} goes to ${turned}`)
  }
  // The same point in SplatKit's SPZ, which is ARKit's world turned 180° about Y (SplatGeometry.swift).
  assertEquals(SPLAT_GEOMETRY.spzFromPLY(plyPoint), SPLAT_GEOMETRY.spzFromARKit(attributes.get('POSITION')![0]!))
  assertEquals(SPLAT_GEOMETRY.spzFromARKit([1, 2, 3]), [-1, 2, -3])
})

test('the frame turn: the half turn about Z undoes itself, and each covariance is the one trained', async () => {
  assertEquals(turnedPosition(...PLY_AXES.turnedPosition([0.3, -1.5, 2])), [0.3, -1.5, 2])
  const gaussians = arkitGaussians(4)
  const { bytes } = await layerOf(gaussians)
  const attributes = layerAttributes(bytes)
  const rotations = attributes.get('KHR_gaussian_splatting:ROTATION')!
  const scales = attributes.get('KHR_gaussian_splatting:SCALE')!
  gaussians.forEach((g, i) => {
    for (let k = 0; k < 3; k++) assertAlmostEquals(attributes.get('POSITION')![i]![k]!, g.position[k], 1e-6)
    const trained = covariance(xyzw(g.rotation), g.scale)
    const layer = covariance(rotations[i]!, scales[i]!)
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) assertAlmostEquals(layer[r]![c]!, trained[r]![c]!, 1e-7)
    // q and −q are one rotation: the layer's is the trained one, up to sign.
    const dot = rotations[i]!.reduce((sum, v, k) => sum + v * xyzw(g.rotation)[k]!, 0)
    assertAlmostEquals(Math.abs(dot), 1, 1e-6)
  })
  // r·q for q = identity is r itself, stored x, y, z, w.
  assertEquals(turnedRotation(1, 0, 0, 0), [-0, 0, 1, -0])
})

test('the frame turn: each SH coefficient takes (−1)^m, as PLYAxes.restSign, and comes back as trained', async () => {
  const signs = Array.from({ length: 15 }, (_, c) => restSign(c))
  assertEquals(signs, [-1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1])
  assertEquals(signs, Array.from({ length: 15 }, (_, c) => PLY_AXES.restSign(c)))
  const gaussians = arkitGaussians(3)
  const { bytes, record } = await layerOf(gaussians)
  const attributes = layerAttributes(bytes)
  assertEquals(record.source['shDegree'], 1)
  gaussians.forEach((g, i) => {
    for (let k = 0; k < 3; k++) {
      const coefficient = attributes.get(`KHR_gaussian_splatting:SH_DEGREE_1_COEF_${k}`)![i]!
      for (let ch = 0; ch < 3; ch++) assertAlmostEquals(coefficient[ch]!, g.rest![ch]![k]!, 1e-7)
    }
    for (let ch = 0; ch < 3; ch++) assertAlmostEquals(attributes.get('KHR_gaussian_splatting:SH_DEGREE_0_COEF_0')![i]![ch]!, g.dc[ch], 1e-6)
  })
})

// ── The layer ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('the layer: the splat layer writer\'s file, under the contract, with the device\'s record', async () => {
  const { bytes, record, splat } = await layerOf(arkitGaussians(5), 'scan-session')
  assertEquals(checkLayerContract(bytes), [])
  const { json } = parseGlb(bytes)
  assert(json.extensionsUsed.includes('KHR_gaussian_splatting'))
  assertFalse((json.extensionsRequired ?? []).includes('KHR_gaussian_splatting'))
  assert('COLOR_0' in json.meshes[0].primitives[0].attributes)
  const node = json.nodes.find((candidate: { name?: string }) => candidate.name === 'gaussian-splat')
  // The capture placement: the scan frame already, so the node moves nothing.
  assertEquals([node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1]], [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]])
  assertEquals(node.extras.layer, JSON.parse(JSON.stringify(record)))
  assertEquals(record.id, 'gaussian-splat')
  assertEquals(record.file, LAYER)
  assertEquals(record.count, 5)
  assertEquals(record.producer, DEVICE_SPLAT_PRODUCER)
  assertEquals(record.updatedAt, undefined)
  assertEquals(record.source, {
    job: 'device-upload', trainer: 'splatkit', trained: 'scan-session', format: 'ply', rows: 5, backgroundLeftOut: 0, shDegree: 1,
    placement: 'capture',
  })
  assertEquals(splat.shRest.length, 3)
})

test('the layer: a splat from a capture of its own is unaligned, upright at the scan\'s origin, and says so', async () => {
  const { record, bytes } = await layerOf(arkitGaussians(2), 'own-session')
  assertEquals(record.source['placement'], 'unaligned')
  assertEquals(record.source['placementNote'], OWN_SESSION_NOTE)
  assertEquals(layerAttributes(bytes).get('POSITION')![0], arkitGaussians(2)[0]!.position.map((v) => Math.fround(v)))
})

test('the layer: the background shell at the end of the PLY is left out', async () => {
  const gaussians = arkitGaussians(3)
  const { bytes, record } = await layerOf(gaussians, 'scan-session', { background: 2 }, splatKitPly(gaussians, { background: 2 }))
  assertEquals(record.count, 3)
  assertEquals(record.source['rows'], 5)
  assertEquals(record.source['backgroundLeftOut'], 2)
  assertEquals(layerAttributes(bytes).get('POSITION')!.length, 3)
})

test('the layer: SH degrees that are all zero are dropped, and one in use is kept with those below it', async () => {
  const flat = arkitGaussians(2).map((g) => ({ ...g, rest: undefined }))
  assertEquals((await read(splatKitPly(flat))).shDegree, 0)
  const third = arkitGaussians(2).map((g) => ({ ...g, rest: [Array.from({ length: 15 }, (_, c) => (c === 9 ? 0.25 : 0)), [], []] }))
  const { bytes, record } = await layerOf(third)
  assertEquals(record.source['shDegree'], 3)
  const names = [...layerAttributes(bytes).keys()].filter((name) => name.includes('SH_DEGREE_'))
  assertEquals(names.length, 1 + 3 + 5 + 7)
  // Coefficient 9 is degree 3, order −2: (−1)^m is +1, and the reader's sign undoes the writer's.
  assertEquals(layerAttributes(bytes).get('KHR_gaussian_splatting:SH_DEGREE_3_COEF_1')!.map((v) => v[0]), [0.25, 0.25])
})

test('the reader: chunks that cut rows anywhere read as one piece does', async () => {
  const ply = splatKitPly(arkitGaussians(6), { background: 1 })
  const whole = await read(ply, { background: 1 }, ply.length)
  for (const size of [1, 7, 61, 248, 249, 1000]) {
    const piecewise = await read(ply, { background: 1 }, size)
    assertEquals(Array.from(piecewise.positions), Array.from(whole.positions), `chunks of ${size}`)
    assertEquals(Array.from(piecewise.shRest[2]!), Array.from(whole.shRest[2]!), `chunks of ${size}`)
  }
})

test('no layer is mirrored: scales are positive, the turn is a rotation, and a mirrored placement is refused', async () => {
  // Log scales below zero are scales below one, never below zero.
  const tiny = arkitGaussians(2).map((g) => ({ ...g, scale: [1e-6, 1e-4, 0.5] as [number, number, number] }))
  const { bytes, splat } = await layerOf(tiny)
  assert(layerAttributes(bytes).get('KHR_gaussian_splatting:SCALE')!.flat().every((value) => value > 0))
  // The half turn about Z keeps handedness, and so does every quaternion's rotation.
  assertEquals(det3([[-1, 0, 0], [0, -1, 0], [0, 0, 1]]), 1)
  for (const q of layerAttributes(bytes).get('KHR_gaussian_splatting:ROTATION')!) assertAlmostEquals(det3(matrix(q)), 1, 1e-6)
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  await assertRejects(() => splatLayerFromDocument(deviceSplatDocument(splat), {
    scanFile: SCAN, file: LAYER, placement: { state: 'capture', matrix: mirror }, producer: DEVICE_SPLAT_PRODUCER,
    createdAt: '2026-12-06T10:00:00.000Z', job: 'device-upload', source: {},
  }), Error, 'not a rotation')
})

test('the budget is the whole-Place export\'s, the desktop\'s', () => {
  assertEquals(DEVICE_SPLAT_BUDGET, EXPORT_SPLAT_BUDGET)
})

// ── Refusals ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `ply` with the float `name` of row `row` set to `value`. */
function withValue(ply: Uint8Array, row: number, name: string, value: number, degree: 0 | 1 | 2 | 3 = 3): Uint8Array {
  const out = ply.slice()
  const headerLength = headerBytes(out)
  const names = splatKitPlyProperties(degree)
  new DataView(out.buffer).setFloat32(headerLength + (row * names.length + names.indexOf(name)) * 4, value, true)
  return out
}

function withHeader(ply: Uint8Array, from: string, to: string): Uint8Array {
  const text = new TextDecoder('latin1').decode(ply)
  const end = text.indexOf('end_header\n') + 'end_header\n'.length
  const head = new TextEncoder().encode(text.slice(0, end).replace(from, to))
  const out = new Uint8Array(head.length + ply.length - end)
  out.set(head)
  out.set(ply.subarray(end), head.length)
  return out
}

async function refusedFor(ply: Uint8Array, opts: DeviceSplatReadOptions = {}): Promise<{ status: number; code: string; message: string }> {
  const err = await assertRejects(() => read(ply, opts, 997), DeviceSplatRefusal)
  return { status: err.status, code: err.code, message: err.message }
}

test('refusals: what the header says, before a row is read', async () => {
  const ply = splatKitPly(arkitGaussians(3))
  const cases: Array<[string, Uint8Array, DeviceSplatReadOptions, number, string]> = [
    ['an SPZ (gzip)', new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0]), {}, 415, 'spz-not-taken'],
    ['an uncompressed SPZ', new TextEncoder().encode('NGSP\u0002\u0000\u0000\u0000'), {}, 415, 'spz-not-taken'],
    ['an ASCII PLY', withHeader(ply, 'binary_little_endian', 'ascii'), {}, 415, 'ply-format-not-taken'],
    ['a compressed PLY', withHeader(ply, 'element vertex 3', 'element chunk 1\nproperty float min_x\nelement vertex 3'), {}, 415, 'ply-format-not-taken'],
    ['a double property', withHeader(ply, 'property float nx', 'property double nx'), {}, 415, 'ply-format-not-taken'],
    ['no rot_3', withHeader(ply, 'property float rot_3', 'property float rot_x'), {}, 400, 'bad-header'],
    ['a property named twice', withHeader(ply, 'property float nx', 'property float x'), {}, 400, 'bad-header'],
    ['ten f_rest', withHeader(splatKitPly(arkitGaussians(1), { degree: 1 }), 'property float opacity', 'property float f_rest_9\nproperty float opacity'), {}, 400, 'bad-header'],
    ['not a PLY', new TextEncoder().encode('glTF and more\nend_header\n'), {}, 400, 'bad-header'],
    ['no end_header in 64 KiB', new Uint8Array(70 * 1024).fill(0x20), {}, 400, 'bad-header'],
    ['a header that is not ASCII', withHeader(ply, 'comment splatelier', 'comment splätelier'), {}, 400, 'bad-header'],
    ['an empty upload', new Uint8Array(0), {}, 400, 'bad-header'],
    ['no turned comment', splatKitPly(arkitGaussians(3), { comments: [] }), {}, 422, 'unknown-frame'],
    ['another comment only', splatKitPly(arkitGaussians(3), { comments: ['comment made elsewhere'] }), {}, 422, 'unknown-frame'],
    ['no Gaussians', splatKitPly([]), {}, 422, 'no-gaussians'],
    ['more Gaussians than the budget', ply, { budget: { maxBytes: 1 << 30, maxSplats: 2 } }, 413, 'too-many-gaussians'],
    ['more bytes than the budget', ply, { budget: { maxBytes: ply.length - 1, maxSplats: 100 } }, 413, 'too-large'],
    ['a background that leaves none', ply, { background: 3 }, 400, 'bad-background'],
    ['a Content-Length that is not the header and its rows', ply, { declaredBytes: ply.length + 4 }, 400, 'size-mismatch'],
  ]
  for (const [what, bytes, opts, status, code] of cases) {
    const refused = await refusedFor(bytes, opts)
    assertEquals([refused.status, refused.code], [status, code], `${what}: ${refused.message}`)
  }
})

test('refusals: what the rows hold, as they arrive', async () => {
  const ply = splatKitPly(arkitGaussians(3))
  const cases: Array<[string, Uint8Array, number, string]> = [
    ['a row cut short', ply.subarray(0, ply.length - 1), 400, 'size-mismatch'],
    ['a byte more than the rows', new Uint8Array([...ply, 0]), 400, 'size-mismatch'],
    ['a position that is NaN', withValue(ply, 1, 'x', Number.NaN), 422, 'not-finite'],
    ['an opacity that is infinite', withValue(ply, 2, 'opacity', Number.POSITIVE_INFINITY), 422, 'not-finite'],
    ['an SH coefficient that is NaN', withValue(ply, 0, 'f_rest_44', Number.NaN), 422, 'not-finite'],
    ['a quaternion that is NaN', withValue(ply, 0, 'rot_2', Number.NaN), 422, 'not-finite'],
    ['a scale too large for a float', withValue(ply, 1, 'scale_1', 100), 422, 'not-finite'],
  ]
  for (const [what, bytes, status, code] of cases) {
    const refused = await refusedFor(bytes)
    assertEquals([refused.status, refused.code], [status, code], `${what}: ${refused.message}`)
  }
  assertEquals((await refusedFor(withValue(ply, 1, 'x', Number.NaN))).message, 'Gaussian 2 of the splat has a value that is not a finite number, so the splat cannot be drawn.')
  // A background row's values are not the layer's, and are not read.
  const shell = splatKitPly(arkitGaussians(2), { background: 1 })
  assertEquals((await read(withValue(shell, 2, 'x', Number.NaN), { background: 1 })).count, 2)
})

// ── The route ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface RouteHarness {
  app: Hono
  scansDir: string
  /** Bytes of request bodies read so far. */
  pulled: () => number
}

async function routeHarness(opts: Partial<DeviceSplatRouteDeps> & { deleting?: () => boolean } = {}): Promise<RouteHarness> {
  const scansDir = await fs.mkdtemp(`${tmpdir()}/device-splat-route-`)
  await fs.writeFile(`${scansDir}/${SCAN}`, await writeGlb(pointsScanDocument(8)))
  const app = new Hono()
  const { deleting, ...deps } = opts
  registerDeviceSplatRoute(app, {
    scansDir,
    safeScanName: (raw) => (raw && !raw.includes('/') && !raw.startsWith('.') ? raw : null),
    isDerivedScanFile: (name) => isDerivedScanFile(name, (scan) => existsSync(`${scansDir}/${scan}`)),
    // The owner gate's answers are main.ts's (server_core_device_splat.test.ts); here a header stands in for them.
    ownerGate: async (c) => (c.req.header('x-test-owner') === 'yes' ? null : c.json({ error: 'Not the owner', code: 'needs-owner-token' }, 401)),
    scanIsBeingDeleted: deleting ?? (() => false),
    ...deps,
  })
  return { app, scansDir, pulled: () => pulledBytes }
}

let pulledBytes = 0

/** A request body that hands out `bytes` in pieces as it is read, and counts what was read. */
function countedBody(bytes: Uint8Array, piece = 4096, hold?: Promise<void>): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (hold && at > 0) await hold
      if (at >= bytes.length) {
        controller.close()
        return
      }
      const next = bytes.slice(at, at + piece)
      at += next.length
      pulledBytes += next.length
      controller.enqueue(next)
    },
  }, { highWaterMark: 0 })
}

/**
 * A request body that hands out `bytes` in pieces, moving `clock` on by `stepMs(i)` before piece i: a sender at any pace
 * on the route's own clock (`readClock`), with no real time passing, so a pace is tested exactly.
 */
function pacedBody(bytes: Uint8Array, piece: number, clock: { now: number }, stepMs: (i: number) => number): ReadableStream<Uint8Array> {
  let at = 0
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close()
        return
      }
      clock.now += stepMs(i++)
      const next = bytes.slice(at, at + piece)
      at += next.length
      pulledBytes += next.length
      controller.enqueue(next)
    },
  }, { highWaterMark: 0 })
}

function upload(h: RouteHarness, query: string, body: Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = {}): Promise<Response> {
  const stream = body instanceof Uint8Array ? countedBody(body) : body
  const length = body instanceof Uint8Array ? { 'content-length': String(body.length) } : {}
  return Promise.resolve(h.app.request(`/scans/${SCAN}/splat-layer?${query}`, {
    method: 'POST',
    body: stream,
    headers: { 'content-type': 'application/octet-stream', 'x-test-owner': 'yes', ...length, ...headers },
    duplex: 'half',
  } as RequestInit))
}

test('the route: an upload becomes the layer and its record; a second one replaces it and is drawn again', async () => {
  let clock = Date.parse('2026-12-06T10:00:00.000Z')
  const h = await routeHarness({ now: () => new Date(clock) })
  const first = await upload(h, 'trained=scan-session&background=1&session=sess-abc-123', splatKitPly(arkitGaussians(4), { background: 1 }))
  assertEquals(first.status, 201)
  const answer = await first.json() as { layer: ScanLayerRecord; replaced: boolean; bytes: number }
  assertEquals(answer.replaced, false)
  assertEquals([answer.layer.count, answer.layer.source['backgroundLeftOut'], answer.layer.createdAt, answer.layer.source['sessionId']], [4, 1, '2026-12-06T10:00:00.000Z', 'sess-abc-123'])
  const stored = await fs.readFile(`${h.scansDir}/${LAYER}`)
  assertEquals(answer.bytes, stored.length)
  assertEquals(checkLayerContract(new Uint8Array(stored)), [])
  assertEquals((await presentScanLayers(h.scansDir, SCAN)).layers, [answer.layer])

  // The same millisecond: the record it replaces is still older, so an editor comparing createdAt loads the new one.
  const second = await upload(h, 'trained=own-session', splatKitPly(arkitGaussians(6)))
  assertEquals(second.status, 200)
  const again = await second.json() as { layer: ScanLayerRecord; replaced: boolean }
  assertEquals([again.replaced, again.layer.id, again.layer.count], [true, 'gaussian-splat', 6])
  assertEquals(again.layer.createdAt, '2026-12-06T10:00:00.001Z')
  assertEquals(again.layer.updatedAt, undefined)
  const index = await readScanLayers(h.scansDir, SCAN)
  assertEquals(index.layers, [again.layer])
  assertEquals(parseGlb(new Uint8Array(await fs.readFile(`${h.scansDir}/${LAYER}`))).json.accessors[0].count, 6)
  clock += 60_000
  const third = await (await upload(h, 'trained=own-session', splatKitPly(arkitGaussians(2)))).json() as { layer: ScanLayerRecord }
  assertEquals(third.layer.createdAt, '2026-12-06T10:01:00.000Z')
})

test('the route: refusals before the body, which is then never read', async () => {
  const h = await routeHarness({ budget: { maxBytes: 4096, maxSplats: 100 } })
  const ply = splatKitPly(arkitGaussians(2))
  const cases: Array<[string, string, Record<string, string>, Uint8Array, number, string]> = [
    ['not the owner', 'trained=scan-session', { 'x-test-owner': 'no' }, ply, 401, 'needs-owner-token'],
    ['no trained', '', {}, ply, 400, 'bad-trained'],
    ['a trained it does not know', 'trained=cloud', {}, ply, 400, 'bad-trained'],
    ['a background that is not a number', 'trained=scan-session&background=-1', {}, ply, 400, 'bad-background'],
    ['a session that is not a session id', 'trained=scan-session&session=..%2Fetc', {}, ply, 400, 'bad-session'],
    ['a form post', 'trained=scan-session', { 'content-type': 'multipart/form-data; boundary=x' }, ply, 415, 'bad-content-type'],
    ['plain text', 'trained=scan-session', { 'content-type': 'text/plain' }, ply, 415, 'bad-content-type'],
    ['a Content-Length over the budget', 'trained=scan-session', { 'content-length': '4097' }, ply, 413, 'too-large'],
  ]
  for (const [what, query, headers, body, status, code] of cases) {
    const before = h.pulled()
    const reply = await upload(h, query, body, headers)
    const answer = await reply.json() as { code: string; error: string }
    assertEquals([reply.status, answer.code], [status, code], `${what}: ${answer.error}`)
    assertEquals(h.pulled(), before, `${what}: the body was read`)
  }
  const elsewhere = await h.app.request(`/scans/1700000000009_gone.glb/splat-layer?trained=scan-session`, {
    method: 'POST', body: ply, headers: { 'content-type': 'application/octet-stream', 'x-test-owner': 'yes' },
  })
  assertEquals(elsewhere.status, 404)
  assertFalse(existsSync(`${h.scansDir}/${LAYER}`))
})

test('the route: a refusal in the PLY is answered in words, and leaves no layer', async () => {
  const h = await routeHarness({ budget: { maxBytes: 1 << 20, maxSplats: 4 } })
  const cases: Array<[string, Uint8Array, number, string]> = [
    ['too many Gaussians', splatKitPly(arkitGaussians(5)), 413, 'too-many-gaussians'],
    ['no turned comment', splatKitPly(arkitGaussians(2), { comments: [] }), 422, 'unknown-frame'],
    ['a NaN', withValue(splatKitPly(arkitGaussians(2)), 1, 'z', Number.NaN), 422, 'not-finite'],
    ['an SPZ', new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3, 4]), 415, 'spz-not-taken'],
  ]
  for (const [what, body, status, code] of cases) {
    const reply = await upload(h, 'trained=scan-session', body)
    const answer = await reply.json() as { code: string; error: string }
    assertEquals([reply.status, answer.code], [status, code], `${what}: ${answer.error}`)
  }
  // Content-Length one byte short of the header and its rows.
  const ply = splatKitPly(arkitGaussians(2))
  const short = await upload(h, 'trained=scan-session', countedBody(ply.subarray(0, ply.length - 1)), { 'content-length': String(ply.length - 1) })
  assertEquals(((await short.json()) as { code: string }).code, 'size-mismatch')
  assertFalse(existsSync(`${h.scansDir}/${LAYER}`))
  assertEquals((await readScanLayers(h.scansDir, SCAN)).layers, [])
})

test('the route: check=1 says from the header alone what the whole PLY would be refused for', async () => {
  const h = await routeHarness()
  const ply = splatKitPly(arkitGaussians(3), { background: 1 })
  const headerLength = headerBytes(ply)
  const ok = await upload(h, 'trained=scan-session&background=1&check=1', ply.subarray(0, headerLength))
  assertEquals([ok.status, await ok.json()], [200, { ok: true, gaussians: 3, bytes: ply.length }])
  const legacy = splatKitPly(arkitGaussians(3), { comments: [] })
  const old = await upload(h, 'trained=scan-session&check=1', legacy.subarray(0, headerBytes(legacy)))
  assertEquals([old.status, ((await old.json()) as { code: string }).code], [422, 'unknown-frame'])
  const notOwner = await upload(h, 'trained=scan-session&check=1', ply.subarray(0, headerLength), { 'x-test-owner': 'no' })
  assertEquals(notOwner.status, 401)
  assertFalse(existsSync(`${h.scansDir}/${LAYER}`))
})

test('the route: one conversion at a time; the next is asked to come back', async () => {
  const h = await routeHarness()
  const ply = splatKitPly(arkitGaussians(3))
  let release!: () => void
  const hold = new Promise<void>((resolve) => { release = resolve })
  const before = h.pulled()
  const slow = upload(h, 'trained=scan-session', countedBody(ply, 64, hold), { 'content-length': String(ply.length) })
  // Once its body is being read, the slow one has the slot.
  while (h.pulled() === before) await new Promise((resolve) => setTimeout(resolve, 2))
  const busy = await upload(h, 'trained=scan-session', ply)
  assertEquals([busy.status, busy.headers.get('retry-after'), ((await busy.json()) as { code: string }).code], [503, '5', 'busy'])
  release()
  assertEquals((await slow).status, 201)
  assertEquals((await upload(h, 'trained=scan-session', ply)).status, 200)
})

test('the route: an upload that stops arriving is refused with 408, and frees the slot', async () => {
  const h = await routeHarness({ idleMs: 50 })
  const ply = splatKitPly(arkitGaussians(3))
  const never = new Promise<void>(() => {})
  const stalled = await upload(h, 'trained=scan-session', countedBody(ply, 64, never), { 'content-length': String(ply.length) })
  const answer = await stalled.json() as { code: string }
  assertEquals([stalled.status, answer.code], [408, 'timeout'])
  // A pause may pass on another try.
  assertEquals(sendRefusalText(stalled.status, answer), 'The upload stopped before it ended. Try again.')
  assertEquals((await upload(h, 'trained=scan-session', ply)).status, 201)
})

/** What the apps say to a sender the route stopped for its rate (src/viewer/device-splat-send.ts sendRefusalText). */
const SLOW_WORDS = 'The upload was too slow for the server, which makes one splat at a time. Send it again over a faster connection.'

test('the route: a sender that keeps sending too little is refused once the idle time has passed, and frees the slot', async () => {
  // The defaults: two minutes to get going, then 128 KiB a second on average, counted from the start.
  assertEquals([DEVICE_SPLAT_IDLE_MS, DEVICE_SPLAT_MIN_BYTES_PER_SECOND], [120_000, 128 * 1024])
  const clock = { now: 0 }
  const h = await routeHarness({ readClock: () => clock.now })
  const ply = splatKitPly(arkitGaussians(3))
  // One byte every 119 s, under the idle limit each time, behind a Content-Length of the whole PLY: without the floor
  // it would hold the one conversion for hours.
  const before = h.pulled()
  const trickle = await upload(h, 'trained=scan-session', pacedBody(ply, 1, clock, () => 119_000), { 'content-length': String(ply.length) })
  const answer = await trickle.json() as { code: string; error: string }
  assertEquals([trickle.status, answer.code], [408, 'too-slow'], answer.error)
  assert(answer.error.includes('128 KiB a second'), answer.error)
  // The apps ask for a faster connection, not the same one again.
  assertEquals(sendRefusalText(trickle.status, answer), SLOW_WORDS)
  assertEquals(h.pulled() - before, 2, 'refused at its first byte after the grace')
  assert(clock.now <= 4 * 60_000, `held the slot ${clock.now} ms`)
  assertFalse(existsSync(`${h.scansDir}/${LAYER}`))
  assertEquals((await upload(h, 'trained=scan-session', ply)).status, 201)
})

test('the route: a slow start is no refusal while the average from the start keeps up', async () => {
  const clock = { now: 0 }
  const h = await routeHarness({ readClock: () => clock.now })
  const ply = splatKitPly(arkitGaussians(1300))
  // Its first piece after almost two minutes, then 64 KiB every 0.4 s, 160 KiB a second, on past the grace.
  const reply = await upload(h, 'trained=scan-session', pacedBody(ply, 64 * 1024, clock, (i) => (i === 0 ? 119_000 : 400)), { 'content-length': String(ply.length) })
  assertEquals(reply.status, 201, await reply.clone().text())
  assertEquals(((await reply.json()) as { layer: ScanLayerRecord }).layer.count, 1300)
  assert(clock.now > DEVICE_SPLAT_IDLE_MS, `the read ended at ${clock.now} ms, inside the grace`)
})

test('the route: an upload that goes on longer than the limit is refused, whatever its rate, and frees the slot', async () => {
  const clock = { now: 0 }
  const h = await routeHarness({ readClock: () => clock.now, maxReadMs: 10_000 })
  const ply = splatKitPly(arkitGaussians(200))
  // 4 KiB a second, inside the idle time, so no floor yet: only the limit on the whole read stops it.
  const before = h.pulled()
  const long = await upload(h, 'trained=scan-session', pacedBody(ply, 4096, clock, () => 1000), { 'content-length': String(ply.length) })
  const answer = await long.json() as { code: string; error: string }
  assertEquals([long.status, answer.code], [408, 'too-long'], answer.error)
  assert(answer.error.includes('longer than 10 s'), answer.error)
  assertEquals(sendRefusalText(long.status, answer), SLOW_WORDS)
  assertEquals(h.pulled() - before, 11 * 4096, 'refused at its first piece past the limit')
  assert(ply.length > 11 * 4096, 'the PLY had more to send')
  assertEquals((await upload(h, 'trained=scan-session', ply)).status, 201)
})

test('the route and splat-align: a splat sent while the splat-finish layer is being moved is written after the move, and stays', async () => {
  let nowCalls = 0
  const h = await routeHarness({ now: () => { nowCalls += 1; return new Date('2026-12-06T12:00:00.000Z') } })
  const { bytes, record } = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: SCAN, file: LAYER, placement: splatLayerPlacement({}), producer: 'splat-transform', createdAt: '2026-12-06T11:00:00.000Z', source: {},
  })
  await fs.writeFile(`${h.scansDir}/${LAYER}`, bytes)
  await upsertScanLayer(h.scansDir, SCAN, record)
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const aligned = splatLayerPlacement({
    trainTool: 'brush',
    align: { status: 'ok', projectTransform: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1], residualM: 0.01, sessionToProject: identity },
  })

  // The move has read the splat-finish layer, and holds it there, between its read and its write.
  let hasRead!: () => void
  const read = new Promise<void>((resolve) => { hasRead = resolve })
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const moving = placeSplatLayer(h.scansDir, SCAN, aligned, '2026-12-06T11:30:00.000Z', async () => { hasRead(); await held })
  await read

  // A device's splat arrives meanwhile. Its body is read whole; then it waits for the move's turn, making and writing
  // nothing: what it would replace is only known once the move has written.
  const ply = splatKitPly(arkitGaussians(4))
  const before = h.pulled()
  let answered = false
  const sending = upload(h, 'trained=scan-session', ply).then((reply) => { answered = true; return reply })
  while (h.pulled() - before < ply.length) await new Promise((resolve) => setTimeout(resolve, 2))
  await Promise.race([sending, new Promise((resolve) => setTimeout(resolve, 300))])
  assertFalse(answered, 'the device\'s splat was written while the move held the layer it had read')
  assertEquals(nowCalls, 0, 'its record was made while the move held the layer')
  release()

  const moved = await moving
  assertEquals([moved?.source.job, moved?.updatedAt], ['splat-finish', '2026-12-06T11:30:00.000Z'])
  const sent = await sending
  assertEquals(sent.status, 200, await sent.clone().text())
  const { layer, replaced } = await sent.json() as { layer: ScanLayerRecord; replaced: boolean }
  assert(replaced)
  assertEquals([layer.source.job, layer.count], ['device-upload', 4])
  // What is left is the device's splat, in the file and in the index, made after the layer it replaced.
  assertEquals((await readScanLayers(h.scansDir, SCAN)).layers, [layer])
  const glb = parseGlb(new Uint8Array(await fs.readFile(`${h.scansDir}/${LAYER}`)))
  assertEquals(glb.json.nodes.find((node: { name?: string }) => node.name === 'gaussian-splat').extras.layer, layer)
  assert(Date.parse(layer.createdAt) > Date.parse(moved!.createdAt))
  // A move asked for now finds the device's splat, and leaves it.
  assertEquals(await placeSplatLayer(h.scansDir, SCAN, aligned, '2026-12-06T12:30:00.000Z'), layer)
})

test('the route: a scan deleted while its layer is made keeps no layer', async () => {
  // The deletion is asked for after the PLY was read: refused before anything is written.
  let asks = 0
  const before = await routeHarness({ deleting: () => ++asks >= 1 })
  assertEquals((await upload(before, 'trained=scan-session', splatKitPly(arkitGaussians(2)))).status, 404)
  assertFalse(existsSync(`${before.scansDir}/${LAYER}`))

  // Asked for while the file was written, and done before it was looked at again: the layer and the index go.
  let calls = 0
  const during = await routeHarness({
    deleting: () => {
      calls += 1
      if (calls === 2) rmSync(`${during.scansDir}/${SCAN}`)
      return false
    },
  })
  assertEquals((await upload(during, 'trained=scan-session', splatKitPly(arkitGaussians(2)))).status, 404)
  assertFalse(existsSync(`${during.scansDir}/${LAYER}`))
  assertFalse(existsSync(`${during.scansDir}/1700000000001_room.layers.json`))

  // Still being deleted when looked at again (the deletion waits for a job): the layer file goes, the scan's index
  // stays for the deletion to remove, and lists nothing.
  let looks = 0
  const pending = await routeHarness({ deleting: () => ++looks >= 2 })
  assertEquals((await upload(pending, 'trained=scan-session', splatKitPly(arkitGaussians(2)))).status, 404)
  assertFalse(existsSync(`${pending.scansDir}/${LAYER}`))
  assertEquals((await presentScanLayers(pending.scansDir, SCAN)).layers, [])
})
