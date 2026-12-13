/**
 * A Gaussian-splat GLB (KHR_gaussian_splatting) uploaded as a scan does not crash the optimizer.
 *
 * Splat tools write a GLB whose points carry the splat's rotation, scale and opacity as vendor attributes
 * (`KHR_gaussian_splatting:ROTATION`, `:SCALE`, `:OPACITY`), declared in `extensionsUsed`. The optimizer quantizes every
 * primitive, and `quantize()` throws on a vertex semantic it does not know: the upload's optimize job failed with
 * `quantize: Unexpected semantic`, and nothing said that the file was a splat. Quantizing it, had it not thrown, would
 * have changed what the attributes mean, and the voxel LODs would have dropped most of the Gaussians.
 *
 * So the optimizer leaves such a file as it was uploaded and says why, and the job completes as skipped with that
 * reason. Importing the splat is not here: the splat-transform this repo locks reads no GLB.
 *
 * Run: node --test tests/unit/server/pipeline_splat_glb.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import { optimizeScan } from '../../../server/pipeline.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const GAUSSIANS = 64

interface Column {
  semantic: string
  type: 'SCALAR' | 'VEC3' | 'VEC4'
  size: number
  fill: (i: number, c: number) => number
}

/** One GLB of `count` points as a splat tool writes it: position, rotation, scale and opacity, in one binary chunk. */
function splatGlb(count = GAUSSIANS, opts: { declared?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const columns: Column[] = [
    { semantic: 'POSITION', type: 'VEC3', size: 3, fill: (i, c) => (c === 0 ? i / 10 : c === 1 ? (i % 7) / 10 : (i % 5) / 10) },
    { semantic: 'KHR_gaussian_splatting:ROTATION', type: 'VEC4', size: 4, fill: (_i, c) => (c === 3 ? 1 : 0) },
    { semantic: 'KHR_gaussian_splatting:SCALE', type: 'VEC3', size: 3, fill: () => -3 },
    { semantic: 'KHR_gaussian_splatting:OPACITY', type: 'SCALAR', size: 1, fill: () => 0.9 },
  ]
  const chunks: Float32Array[] = []
  const bufferViews: unknown[] = []
  const accessors: unknown[] = []
  const attributes: Record<string, number> = {}
  let offset = 0
  for (const column of columns) {
    const data = new Float32Array(count * column.size)
    for (let i = 0; i < count; i++) for (let c = 0; c < column.size; c++) data[i * column.size + c] = column.fill(i, c)
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength })
    const accessor: Record<string, unknown> = { bufferView: bufferViews.length - 1, componentType: 5126, count, type: column.type }
    if (column.semantic === 'POSITION') {
      accessor['min'] = [0, 0, 0]
      accessor['max'] = [count / 10, 0.6, 0.4]
    }
    accessors.push(accessor)
    attributes[column.semantic] = accessors.length - 1
    chunks.push(data)
    offset += data.byteLength
  }
  const bin = new Uint8Array(offset)
  let at = 0
  for (const chunk of chunks) {
    bin.set(new Uint8Array(chunk.buffer), at)
    at += chunk.byteLength
  }
  const json = {
    asset: { version: '2.0', generator: 'a splat tool' },
    ...(opts.declared === false ? {} : { extensionsUsed: ['KHR_gaussian_splatting'] }),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{
      primitives: [{
        mode: 0,
        attributes,
        extensions: { KHR_gaussian_splatting: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', sortingMethod: 'cameraDistance', projection: 'perspective' } },
      }],
    }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPadded = new Uint8Array(jsonBytes.length + ((4 - (jsonBytes.length % 4)) % 4)).fill(0x20)
  jsonPadded.set(jsonBytes)
  const total = 12 + 8 + jsonPadded.length + 8 + bin.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonPadded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  out.set(jsonPadded, 20)
  const binAt = 20 + jsonPadded.length
  view.setUint32(binAt, bin.length, true)
  view.setUint32(binAt + 4, 0x004E4942, true)
  out.set(bin, binAt + 8)
  return out
}

/** A plain point cloud in the shape the exporter writes, which the optimizer is for. */
function plainCloudGlb(points = 400): Uint8Array<ArrayBuffer> {
  const positions = new Float32Array(points * 3)
  for (let i = 0; i < positions.length; i++) positions[i] = (i % 97) / 97
  const bin = new Uint8Array(positions.buffer)
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: points, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPadded = new Uint8Array(jsonBytes.length + ((4 - (jsonBytes.length % 4)) % 4)).fill(0x20)
  jsonPadded.set(jsonBytes)
  const total = 12 + 8 + jsonPadded.length + 8 + bin.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonPadded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  out.set(jsonPadded, 20)
  const binAt = 20 + jsonPadded.length
  view.setUint32(binAt, bin.length, true)
  view.setUint32(binAt + 4, 0x004E4942, true)
  out.set(bin, binAt + 8)
  return out
}

test('a splat GLB is left as it was uploaded, with the reason, and is not quantized or thinned', async () => {
  const input = splatGlb()
  const result = await optimizeScan(input, { lodMinPoints: 10 })
  assertEquals(result.optimized.bytes, input, 'the file is returned as it was uploaded')
  assertEquals(result.optimized.quantized, false)
  assertEquals(result.optimized.draco, false)
  assertEquals(result.lods, [], 'a splat thinned by voxels is a different splat')
  assertEquals(result.stats.splats, GAUSSIANS, 'gaussians are counted as splats')
  assertEquals(result.stats.points, 0, 'and not as points')
  assertStringIncludes(result.skipped ?? '', 'Gaussian splat')
  assertStringIncludes(result.skipped ?? '', 'KHR_gaussian_splatting')
  assert(result.stages.every((stage) => stage.ok), JSON.stringify(result.stages))
})

test('a file whose primitives carry the splat attributes is one even when it forgot to declare the extension', async () => {
  const input = splatGlb(GAUSSIANS, { declared: false })
  const result = await optimizeScan(input, { lodMinPoints: 10 })
  assertEquals(result.optimized.bytes, input)
  assertStringIncludes(result.skipped ?? '', 'KHR_gaussian_splatting')
})

test('an ordinary point cloud is optimized as before', async () => {
  const input = plainCloudGlb()
  const result = await optimizeScan(input, { lodMinPoints: 10 })
  assertEquals(result.skipped, undefined)
  assertEquals(result.optimized.quantized, true)
  assert(result.lods.length > 0, 'a cloud of 400 points over the threshold gets its previews')
})

test('uploading a splat GLB completes its optimize job as skipped, writes nothing beside the scan, and says why', async () => {
  const server = await startServer({})
  try {
    const input = splatGlb()
    const form = new FormData()
    form.append('file', new Blob([input], { type: 'model/gltf-binary' }), 'splat.glb')
    form.append('metadata', JSON.stringify({}))
    const reply = await server.request('POST', '/upload-scan', { body: form })
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    const { filename, job: jobId } = reply.json<{ filename: string; job: string }>()

    let job: WorldJob | undefined
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      job = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((entry) => entry.jobId === jobId)
      if (job && (job.status === 'completed' || job.status === 'failed')) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert(job, `the optimize job is on the world\n${server.log()}`)
    assertEquals(job.status, 'completed', `${job.error}\n${server.log()}`)
    assertEquals(job.outcome, 'skipped')
    assert(job.result?.startsWith('Optimize skipped:'), job.result)
    assertStringIncludes(job.result ?? '', 'Gaussian splat')
    assertEquals(job.artifacts?.map((artifact) => artifact.type), ['optimize-scan-skip'])

    // Nothing was written but the upload: not a copy of the file as its optimized form, and no manifest of an optimization.
    const base = filename.replace(/\.glb$/, '')
    const names = await fs.readdir(server.scansDir)
    assertFalse(names.some((name) => name.startsWith(base) && name !== filename && name !== `${base}.json`), `beside the scan: ${names.join(', ')}`)
    assertEquals(new Uint8Array(await fs.readFile(`${server.scansDir}/${filename}`)), input, 'the scan is as it was uploaded')

    // The older view of the same job still says it finished, with the reason as its note.
    const legacy = (await server.request('GET', `/jobs/${jobId}`)).json<{ status: string; note?: string }>()
    assertEquals(legacy.status, 'done')
    assertStringIncludes(legacy.note ?? '', 'Gaussian splat')
  } finally {
    await server.stop()
  }
})
