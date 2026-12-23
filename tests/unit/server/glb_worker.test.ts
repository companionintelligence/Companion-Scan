/**
 * The optimizer run on a worker thread (server/glb_worker.ts) gives what it gives on the caller's. It says why when it
 * fails and stops when its caller's signal aborts. tests/unit/server/optimize_off_thread.test.ts shows the job using it.
 *
 * Run: node --test tests/unit/server/glb_worker.test.ts
 */
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { assert, assertEquals, assertRejects } from './assert.ts'
import { GlbWorkerStopped, optimizeScanOnWorker, transferable } from '../../../server/glb_worker.ts'
import { optimizeScan } from '../../../server/pipeline.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'

/** A cloud of `count` points on a 1 m grid, enough for the optimizer's previews from 5,000 up. */
async function cloud(count: number): Promise<Uint8Array> {
  const positions: number[] = []
  for (let i = 0; i < count; i++) positions.push(i % 100, Math.floor(i / 100) % 100, Math.floor(i / 10_000))
  return await pointCloudGlb(positions)
}

test('optimizeScanOnWorker gives the files and stats optimizeScan gives and takes the bytes it was handed', async () => {
  const source = await cloud(6000)
  const here = await optimizeScan(source.slice(), { provenance: { scanId: 'scan-worker' } })
  const handed = source.slice()
  const there = await optimizeScanOnWorker(handed, { provenance: { scanId: 'scan-worker' } })
  assertEquals(handed.byteLength, 0, 'the worker took the bytes rather than a copy')
  assertEquals(there.stats, here.stats)
  assertEquals(there.stages.map((stage) => [stage.name, stage.ok]), here.stages.map((stage) => [stage.name, stage.ok]))
  assertEquals(there.optimized.bytes, here.optimized.bytes)
  assertEquals(there.lods.length, 2)
  assertEquals(there.lods.map((lod) => [lod.voxelM, lod.points, lod.bytes]), here.lods.map((lod) => [lod.voxelM, lod.points, lod.bytes]))
})

test('a failure in the worker comes back with the message the optimizer gave', async () => {
  const notGlb = new TextEncoder().encode('{"asset":{"version":"2.0"}}')
  const here = await assertRejects(() => optimizeScan(notGlb.slice()), Error) as Error
  const there = await assertRejects(() => optimizeScanOnWorker(notGlb.slice(), {}), Error) as Error
  assertEquals(there.message, here.message)
})

test('the signal ends the worker: the call rejects at once, or before it starts one when the signal has already aborted', async () => {
  const big = await cloud(300_000)
  const controller = new AbortController()
  const pending = optimizeScanOnWorker(big, {}, controller.signal)
  setTimeout(() => controller.abort(), 50)
  const startedAt = Date.now()
  await assertRejects(() => pending, GlbWorkerStopped)
  assert(Date.now() - startedAt < 2000, `stopped after ${Date.now() - startedAt} ms`)
  const small = await cloud(10)
  await assertRejects(() => optimizeScanOnWorker(small, {}, controller.signal), GlbWorkerStopped)
})

test('under node --watch, as npm run server runs the server, each task answers with its result', async () => {
  // Watch mode reports each module a worker loads as a message on the worker's port, before the task has run. Taken for the
  // reply, it failed every optimize job with an empty message and left the Memory push without its tag frames.
  const probe = fileURLToPath(new URL('./glb_worker_watch_probe.ts', import.meta.url))
  const env = { ...process.env }
  delete env['NODE_TEST_CONTEXT']
  const child = spawn(process.execPath, ['--watch', probe], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  try {
    const answers = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answers within 60 s:\n${out}`)), 60_000)
      const read = (chunk: Buffer) => {
        out += chunk.toString()
        const line = /GLB_WORKER_ANSWERS (.*)\n/.exec(out)
        if (!line) return
        clearTimeout(timer)
        resolve(JSON.parse(line[1]!))
      }
      child.stdout.on('data', read)
      child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString() })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`node --watch ended (exit code ${code}) before the probe answered:\n${out}`))
      })
    })
    assertEquals(answers, { tagFrames: 'Lamp_003', optimize: 'quantized' }, out)
  } finally {
    child.kill()
  }
})

test('transferable hands over each buffer a view covers whole just once and copies a view of part of one', () => {
  const whole = new Uint8Array(8)
  const part = new Uint8Array(new ArrayBuffer(16), 4, 8)
  assertEquals(transferable([whole, whole, part]), [whole.buffer])
})
