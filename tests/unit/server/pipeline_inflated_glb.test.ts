/**
 * A GLB that declares far more accessor data than it holds is refused before anything is decoded.
 *
 * glTF-Transform gives an accessor with no buffer view `count` zeros. A 268-byte upload whose POSITION accessor declared
 * 400,000,000 points read as 4.8 GB; the optimize job then walked all of it inside the server until the box ran out of
 * memory. The job was requeued at every start and killed it again. The IOs of server/pipeline.ts now read only the header
 * and JSON chunk first and refuse a file whose accessors declare more than GLB_MAX_DECODED_BYTES_PER_BYTE times its
 * size. Accessors the Draco decoder fills are left out of that sum, so a Draco-compressed scan still reads.
 *
 * Run: node --test tests/unit/server/pipeline_inflated_glb.test.ts
 */
import { assert, assertEquals, assertFalse, assertGreater, assertRejects, assertStringIncludes } from './assert.ts'

import { Accessor, Document, Primitive, type GLTF } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

import { UncarriedSplatExtensionError } from '../../../server/layers/khr_gaussian_splatting.ts'
import { GLB_MAX_DECODED_BYTES_PER_BYTE, getGltfReadIO, optimizeScan } from '../../../server/pipeline.ts'
import { parseGlb } from '../../../src/shared/glb-read.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { pointsScanDocument, writeGlb } from './layers_fixture.ts'
import { startServer } from './server_core_harness.ts'

const FLOAT = 5126
const UNSIGNED_BYTE = 5121
const UNSIGNED_INT = 5125
/** The count of the report: 400,000,000 VEC3 floats, 4.8 GB. */
const REPORTED_COUNT = 400_000_000

/** A GLB container around `json`, its JSON chunk padded to at least `jsonBytes` and `bin` as its binary chunk. */
function container(json: unknown, bin: Uint8Array | null = null, jsonBytes = 0): Uint8Array<ArrayBuffer> {
  let text = JSON.stringify(json)
  text = text.padEnd(Math.max(jsonBytes, text.length))
  text = text.padEnd(Math.ceil(text.length / 4) * 4)
  const chunk = new TextEncoder().encode(text)
  const binBytes = bin ? 8 + Math.ceil(bin.length / 4) * 4 : 0
  const bytes = new Uint8Array(20 + chunk.length + binBytes)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, chunk.length, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  bytes.set(chunk, 20)
  if (bin) {
    const at = 20 + chunk.length
    view.setUint32(at, binBytes - 8, true)
    view.setUint32(at + 4, 0x004e4942, true) // 'BIN'
    bytes.set(bin, at + 8)
  }
  return bytes
}

/** One point cloud whose POSITION is `accessor`, with whatever buffer views and binary chunk it names. */
function cloudGlb(accessor: Record<string, unknown>, extra: Record<string, unknown> = {}, bin: Uint8Array | null = null, jsonBytes = 0) {
  return container({
    asset: { version: '2.0', generator: 'inflated' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'point-cloud', mesh: 0 }],
    meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
    accessors: [accessor],
    ...extra,
  }, bin, jsonBytes)
}

/** The file of the report: POSITION declares REPORTED_COUNT points and has no buffer view, so it reads as zeros. */
function reportedGlb(): Uint8Array<ArrayBuffer> {
  return cloudGlb({ componentType: FLOAT, type: 'VEC3', count: REPORTED_COUNT, min: [0, 0, 0], max: [1, 1, 1] })
}

test('the optimizer refuses the reported 268-byte GLB that declares 400,000,000 points and allocates nothing for it', async () => {
  const glb = reportedGlb()
  assert(glb.byteLength < 600, `${glb.byteLength} bytes`)

  // The read comes first. Unguarded, it returns at once with 4.8 GB of zeros no page of which is touched yet, so it is
  // safe to make; the optimizer would then walk every byte of them, which is the crash, so it is only reached once the
  // read refuses.
  await assertRejects(async () => (await getGltfReadIO()).readBinary(glb), Error, 'was not opened')

  const before = process.memoryUsage().arrayBuffers
  const error = await assertRejects(() => optimizeScan(glb), Error) as Error
  const grew = process.memoryUsage().arrayBuffers - before
  assertStringIncludes(error.message, 'The GLB was not opened')
  assertStringIncludes(error.message, '4,800,000,000 bytes')
  assertStringIncludes(error.message, `${glb.byteLength} bytes`)
  assert(grew < 16 * 1024 * 1024, `the refusal allocated ${grew} bytes of array buffers`)
})

test('every way of sizing an accessor by its count is counted: a sparse one, the base of a sparse one and an interleaved one', async () => {
  const io = await getGltfReadIO()
  const files = {
    // Indices and values with nothing behind them, as the LAS export's own check is tested.
    sparse: cloudGlb({ componentType: FLOAT, type: 'VEC3', count: 3, sparse: { count: REPORTED_COUNT, indices: { componentType: UNSIGNED_INT }, values: {} } }),
    'sparse base': cloudGlb({ componentType: FLOAT, type: 'VEC3', count: REPORTED_COUNT, sparse: { count: 1, indices: { bufferView: 0, componentType: UNSIGNED_INT }, values: { bufferView: 1 } } }, {
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }, { buffer: 0, byteOffset: 4, byteLength: 12 }],
      buffers: [{ byteLength: 16 }],
    }, new Uint8Array(16)),
    // A stride other than the element's own is read element by element into an array sized from `count` first.
    interleaved: cloudGlb({ bufferView: 0, componentType: FLOAT, type: 'VEC3', count: REPORTED_COUNT }, {
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 32, byteStride: 16 }],
      buffers: [{ byteLength: 32 }],
    }, new Uint8Array(32)),
  }
  for (const [name, glb] of Object.entries(files)) {
    assert(glb.byteLength < 600, `${name}: ${glb.byteLength} bytes`)
    await assertRejects(() => io.readBinary(glb), Error, 'was not opened', name)
  }
})

test(`a GLB is read up to ${GLB_MAX_DECODED_BYTES_PER_BYTE} times its own size and refused one byte past it`, async () => {
  const io = await getGltfReadIO()
  // A zero-filled accessor of single bytes, so the declared size moves a byte at a time, in a file of fixed size.
  const glbOf = (count: number) => cloudGlb({ componentType: UNSIGNED_BYTE, type: 'SCALAR', count }, {}, new Uint8Array(4096), 512)
  const size = glbOf(1).byteLength
  const limit = GLB_MAX_DECODED_BYTES_PER_BYTE * size
  assertEquals(glbOf(limit).byteLength, size)
  assertEquals(glbOf(limit + 1).byteLength, size)

  const read = await io.readBinary(glbOf(limit))
  assertEquals(read.getRoot().listAccessors()[0]!.getCount(), limit)
  await assertRejects(() => io.readBinary(glbOf(limit + 1)), Error, `declare ${(limit + 1).toLocaleString('en-US')} bytes`)
})

const SPZ_2 = 'KHR_gaussian_splatting_compression_spz_2'

/**
 * A GLB holding a splat compressed as KHR_gaussian_splatting_compression_spz_2 has it: every splat attribute is an
 * accessor with a `count` and no buffer view. The gaussians are in the SPZ stream the nested extension names
 * (khr-spec spz-2 README "Accessors"). The stream here is `bytesPerGaussian` bytes a gaussian of nothing in particular:
 * this server never decodes it. With `points`, the file also holds a plain point cloud, as a scan with a splat in it does.
 */
function spzSplatGlb(gaussians: number, bytesPerGaussian: number, shDegree: number, points = 0): Uint8Array<ArrayBuffer> {
  const pointBytes = points * 12
  const stream = gaussians * bytesPerGaussian
  const accessors: Array<Record<string, unknown>> = []
  const attributes: Record<string, number> = {}
  const add = (semantic: string, type: string, componentType = FLOAT, extra: Record<string, unknown> = {}) => {
    attributes[semantic] = accessors.length
    accessors.push({ componentType, type, count: gaussians, ...extra })
  }
  add('POSITION', 'VEC3', FLOAT, { min: [0, 0, 0], max: [1, 1, 1] })
  add('COLOR_0', 'VEC4', UNSIGNED_BYTE, { normalized: true })
  add('KHR_gaussian_splatting:ROTATION', 'VEC4')
  add('KHR_gaussian_splatting:SCALE', 'VEC3')
  add('KHR_gaussian_splatting:OPACITY', 'SCALAR')
  add('KHR_gaussian_splatting:SH_DEGREE_0_COEF_0', 'VEC3')
  for (let degree = 1; degree <= shDegree; degree++) {
    for (let k = 0; k < 2 * degree + 1; k++) add(`KHR_gaussian_splatting:SH_DEGREE_${degree}_COEF_${k}`, 'VEC3')
  }
  const meshes: unknown[] = [{
    primitives: [{
      mode: 0,
      attributes,
      extensions: { KHR_gaussian_splatting: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', extensions: { [SPZ_2]: { bufferView: 0 } } } },
    }],
  }]
  const bufferViews: unknown[] = [{ buffer: 0, byteOffset: 0, byteLength: stream }]
  const nodes: unknown[] = [{ name: 'splat', mesh: 0 }]
  if (points > 0) {
    accessors.push({ bufferView: 1, componentType: FLOAT, type: 'VEC3', count: points, min: [0, 0, 0], max: [1, 1, 1] })
    bufferViews.push({ buffer: 0, byteOffset: stream, byteLength: pointBytes })
    meshes.push({ primitives: [{ mode: 0, attributes: { POSITION: accessors.length - 1 } }] })
    nodes.push({ name: 'Points', mesh: 1 })
  }
  return container({
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_gaussian_splatting', SPZ_2],
    buffers: [{ byteLength: stream + pointBytes }],
    bufferViews,
    accessors,
    meshes,
    nodes,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    scene: 0,
  }, new Uint8Array(stream + pointBytes))
}

test('a splat compressed as SPZ is skipped as a splat whatever it declares while the reported GLB is still refused', async () => {
  // 50,000 gaussians at 14, 25 and 40 bytes each in the stream. Their accessors declare 60 bytes a gaussian at SH degree 0
  // and 240 at degree 3, about 4 to 10 times the file. That is no inflation: the accessors are not read from the file.
  for (const [bytesPerGaussian, shDegree] of [[14, 0], [25, 3], [40, 3]] as const) {
    const glb = spzSplatGlb(50_000, bytesPerGaussian, shDegree)
    const result = await optimizeScan(glb)
    assertStringIncludes(result.skipped ?? '', 'Gaussian splat', `${bytesPerGaussian} bytes a gaussian`)
    assertEquals(result.optimized.bytes, glb, 'left as it was uploaded')
  }
  // The reader leaves a compressed splat's accessors empty rather than `count` zeros, so its count cannot ask for memory.
  const claimed = spzSplatGlb(REPORTED_COUNT, 0, 3)
  assert(claimed.byteLength < 4096, `${claimed.byteLength} bytes`)
  const before = process.memoryUsage().arrayBuffers
  const doc = await (await getGltfReadIO()).readBinary(claimed)
  assert(process.memoryUsage().arrayBuffers - before < 16 * 1024 * 1024, 'nothing was allocated for the declared gaussians')
  assertEquals(doc.getRoot().listAccessors().map((accessor) => accessor.getCount()), doc.getRoot().listAccessors().map(() => 0))
  assertStringIncludes((await optimizeScan(claimed)).skipped ?? '', 'Gaussian splat')
  // The guard is still there for everything else.
  await assertRejects(() => optimizeScan(reportedGlb()), Error, 'The GLB was not opened')
})

test('a scan with an SPZ splat in it is refused by the optimizer for the splat as before while its points still read', async () => {
  const glb = spzSplatGlb(50_000, 25, 3, 2_000)
  const error = await assertRejects(() => optimizeScan(glb), UncarriedSplatExtensionError, SPZ_2)
  assertStringIncludes((error as Error).message, 'served as it was uploaded')
  const doc = await (await getGltfReadIO()).readBinary(glb)
  const points = doc.getRoot().listNodes().find((node) => node.getName() === 'Points')!.getMesh()!.listPrimitives()[0]!
  assertEquals(points.getAttribute('POSITION')!.getCount(), 2_000)
})

test('a small scan GLB as the phone writes it still optimizes', async () => {
  const glb = await writeGlb(pointsScanDocument(400))
  const result = await optimizeScan(glb, { lodMinPoints: 10 })
  assertEquals(result.skipped, undefined)
  assertEquals(result.optimized.quantized, true)
  assertEquals(result.stats.points, 400)
  assert(result.lods.length > 0, 'a cloud of 400 points over the threshold gets its previews')
  assert(result.stages.every((stage) => stage.ok), JSON.stringify(result.stages))
})

test('a Draco-compressed scan that decodes to many times its size is still read', async () => {
  // A flat 200 x 200 grid: Draco's best case and the shape of a floor.
  const n = 200
  const doc = new Document()
  const buffer = doc.createBuffer()
  const positions = new Float32Array(n * n * 3)
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) positions.set([i * 0.01, 0, j * 0.01], (i * n + j) * 3)
  const indices = new Uint32Array((n - 1) * (n - 1) * 6)
  let at = 0
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < n - 1; j++) {
      const a = i * n + j
      indices.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], at)
      at += 6
    }
  }
  const prim = doc.createPrimitive().setMode(Primitive.Mode.TRIANGLES)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer))
  doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('floor').setMesh(doc.createMesh().addPrimitive(prim))))

  const optimized = (await optimizeScan(await writeGlb(doc))).optimized
  assert(optimized.draco, 'the optimizer chose Draco')
  const accessors = (parseGlb(optimized.bytes).json as GLTF.IGLTF).accessors ?? []
  const declared = accessors.reduce((sum, a) => sum + a.count * Accessor.getElementSize(a.type) * Accessor.getComponentSize(a.componentType), 0)
  assertGreater(declared, GLB_MAX_DECODED_BYTES_PER_BYTE * optimized.bytes.byteLength, 'counted whole, it would be refused')

  const read = await (await getGltfReadIO()).readBinary(optimized.bytes)
  assertEquals(read.getRoot().listAccessors().find((a) => a.getType() === 'VEC3')!.getCount(), n * n)
})

test('an upload that declares more than it holds fails its optimize job with the reason, writes nothing and leaves the server up', async () => {
  const server = await startServer({})
  try {
    // 2,000,000 points in a few hundred bytes: small enough that a server without the check optimizes it without harm.
    const glb = cloudGlb({ componentType: FLOAT, type: 'VEC3', count: 2_000_000, min: [0, 0, 0], max: [1, 1, 1] })
    const form = new FormData()
    form.append('file', new Blob([glb], { type: 'model/gltf-binary' }), 'inflated.glb')
    form.append('metadata', JSON.stringify({}))
    const reply = await server.request('POST', '/upload-scan', { body: form })
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    const { filename, job: jobId } = reply.json<{ filename: string; job: string }>()

    let job: WorldJob | undefined
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      job = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((entry) => entry.jobId === jobId)
      if (job && (job.status === 'completed' || job.status === 'failed')) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert(job, `the optimize job is on the world\n${server.log()}`)
    assertEquals(job.status, 'failed', `${job.result}\n${server.log()}`)
    assertStringIncludes(job.error ?? '', 'The GLB was not opened: its accessors declare 24,000,000 bytes of data')

    const base = filename.replace(/\.glb$/, '')
    const names = await fs.readdir(server.scansDir)
    assertFalse(names.some((name) => name.startsWith(`${base}.opt`) || name.startsWith(`${base}.lod`) || name === `${base}.manifest.json`), names.join(', '))
    assertEquals((await server.get('/worlds/default/jobs')).status, 200, 'the server still answers')
  } finally {
    await server.stop()
  }
})
