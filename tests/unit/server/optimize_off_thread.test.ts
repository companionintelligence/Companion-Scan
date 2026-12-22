/**
 * The optimize job reads a scan's GLB on a worker thread (server/glb_worker.ts), never on the server's own. The optimizer
 * gives the GLB's whole JSON chunk to JSON.parse more than once, and a parse holds the thread it runs on for as long as it
 * takes: about 2 s for a 60 MB chunk, during which the server answered nothing, /health included. The chunk is the
 * phone's and may be most of the upload cap, so the job now runs the optimizer on a worker and only the files it made
 * come back.
 *
 * The server runs with record_parses_by_thread.mjs loaded, which writes down every long text JSON.parse is given and
 * on which thread.
 *
 * Run: node --test tests/unit/server/optimize_off_thread.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import type { WorldJob } from '../../../src/world/types.ts'

const RECORD_PARSES = new URL('./record_parses_by_thread.mjs', import.meta.url).href
/** Longer than any other text this flow parses: the sidecar, the world and the job records are a few kilobytes. */
const LONG = 1_000_000

/** `glb` with its JSON chunk made `extra` characters longer by a note in its asset's extras. Its binary chunk is kept. */
function withLongJson(glb: Uint8Array, extra: number): Uint8Array<ArrayBuffer> {
  const jsonLength = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as { asset: Record<string, unknown> }
  json.asset['extras'] = { note: 'x'.repeat(extra) }
  let text = JSON.stringify(json)
  text = text.padEnd(Math.ceil(text.length / 4) * 4)
  const chunk = new TextEncoder().encode(text)
  const rest = glb.subarray(20 + jsonLength)
  const out = new Uint8Array(20 + chunk.length + rest.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, out.length, true)
  view.setUint32(12, chunk.length, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  out.set(chunk, 20)
  out.set(rest, 20 + chunk.length)
  return out
}

/** The long parses the server has made so far, oldest first: `main <length>` or `worker <length>`. */
async function parses(server: RunningServer): Promise<string[]> {
  const text = await fs.readFile(`${server.root}/parses-by-thread.txt`, 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean)
}

async function jobEnded(server: RunningServer, jobId: string): Promise<WorldJob> {
  let job: WorldJob | undefined
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    job = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((entry) => entry.jobId === jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`job ${jobId} did not end: ${JSON.stringify(job)}\n${server.log()}`)
}

test('the optimize job parses a scan\'s JSON chunk on a worker, not on the server\'s thread, and writes the files it wrote before', async () => {
  const server = await startServer({ NODE_OPTIONS: `--import=${RECORD_PARSES}`, LONG_PARSE_OVER: String(LONG) })
  try {
    const glb = withLongJson(await pointCloudGlb([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1]), 2 * LONG)
    const form = new FormData()
    form.append('file', new Blob([glb], { type: 'model/gltf-binary' }), 'long-json.glb')
    form.append('metadata', JSON.stringify({}))
    const reply = await server.request('POST', '/upload-scan', { body: form })
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    const { filename, job: uploadJob } = reply.json<{ filename: string; job: string }>()
    assertEquals((await jobEnded(server, uploadJob)).status, 'completed')

    // The upload route reads the chunk itself, for the crops it names (server/scan_crops.ts). Optimizing the stored scan
    // again leaves that out: what is parsed from here on is the job's.
    const before = (await parses(server)).length
    const again = await server.request('POST', `/scans/${encodeURIComponent(filename)}/optimize`)
    assertEquals(again.status, 202, again.text)
    const job = await jobEnded(server, again.json<WorldJob>().jobId)
    assertEquals(job.status, 'completed', `${job.error}\n${server.log()}`)
    const during = (await parses(server)).slice(before)
    assertEquals(during.filter((line) => line.startsWith('main ')), [], 'nothing that long was parsed on the server\'s thread')
    assert(during.some((line) => line.startsWith('worker ') && Number(line.split(' ')[1]) > 2 * LONG), `the chunk was parsed, on a worker: ${during.join(', ')}`)

    // What the job wrote, and its note, are as before: the note gives the size of the scan it read.
    const base = filename.replace(/\.glb$/, '')
    assertStringIncludes(job.result ?? '', `${(glb.byteLength / 1024).toFixed(0)} KB → `)
    const manifest = JSON.parse(await fs.readFile(`${server.scansDir}/${base}.manifest.json`, 'utf8')) as {
      source: string
      artifacts: { optimized: { filename: string; bytes: number; quantized: boolean } }
    }
    assertEquals(manifest.source, filename)
    assertEquals(manifest.artifacts.optimized.filename, `${base}.opt.glb`)
    assertEquals(manifest.artifacts.optimized.quantized, true)
    assertEquals((await fs.stat(`${server.scansDir}/${base}.opt.glb`)).size, manifest.artifacts.optimized.bytes)
  } finally {
    await server.stop()
  }
})
