/**
 * A job that did nothing is stored as one that did nothing.
 *
 * Every runner that cannot run its tool (no GPU, no model, no interpreter) completes its job with a `…-skip` artifact
 * and a result that begins "X skipped:". The status read `completed`, so a reader of the status alone, a poller or a
 * list of jobs, counted the skip as done. The job now also carries `outcome: 'skipped'`, set where every job is
 * written, so that "completed" and "did the work" can be told apart without reading the artifacts.
 *
 * Run: node --test tests/unit/server/job_outcome_route.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import { scanIdFor } from '../../../server/scan_id.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { startServer, type RunningServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const SESSION = 'sess-outcome-bare'
const BASE = '1700000000001_bare'

/** The smallest valid GLB: a header and an asset-only JSON chunk. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

async function queue(server: RunningServer, body: Record<string, unknown>): Promise<WorldJob> {
  const reply = await server.post('/worlds/default/jobs', body)
  assertEquals(reply.status, 202, `${JSON.stringify(body)}\n${reply.text}\n${server.log()}`)
  return reply.json<WorldJob>()
}

async function settled(server: RunningServer, jobId: string): Promise<WorldJob> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
    const seen = jobs.find((job) => job.jobId === jobId)
    if (seen && (seen.status === 'completed' || seen.status === 'failed')) return seen
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`job ${jobId} did not settle\n${server.log()}`)
}

test('a skipped job says so in the job, and no other job does', async () => {
  const server = await startServer({}, async ({ scansDir, sessionsDir }) => {
    await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
    await fs.writeFile(`${scansDir}/${BASE}.glb`, glb())
    await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
  })
  try {
    const scanId = scanIdFor(`${BASE}.glb`)

    // A session with no LingBot-Map cloud: the floor-plan runner skips, with the fix in its words.
    const skipped = await settled(server, (await queue(server, { type: 'floor-plan', scanId })).jobId)
    assertEquals(skipped.status, 'completed', server.log())
    assert(skipped.result?.startsWith('Floor plan skipped:'), skipped.result)
    assertEquals(skipped.artifacts?.[0]?.type, 'floor-plan-skip')
    assertEquals(skipped.outcome, 'skipped', 'the skip is in the job, not only in its artifact and its words')

    // The same on every read of it, not only the one the runner returned.
    const listed = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((job) => job.jobId === skipped.jobId)
    assertEquals(listed?.outcome, 'skipped')
    const inWorld = (await server.get('/worlds/default')).json<{ jobs: WorldJob[] }>().jobs.find((job) => job.jobId === skipped.jobId)
    assertEquals(inWorld?.outcome, 'skipped')

    // A job that failed did not skip.
    const failed = await settled(server, (await queue(server, { type: 'floor-plan' })).jobId)
    assertEquals(failed.status, 'failed')
    assertFalse('outcome' in failed, 'a failure is not a skip')

    // A job that did its work did not skip. extract-layers only waits, and says so.
    const done = await settled(server, (await queue(server, { type: 'extract-layers', scanId })).jobId)
    assertEquals(done.status, 'completed', server.log())
    assertFalse('outcome' in done, 'a completion is not a skip')
  } finally {
    await server.stop()
  }
})

test('a job that needs camera frames the server does not have says what to do about a scan that already exists', async () => {
  const server = await startServer({}, async ({ scansDir, sessionsDir }) => {
    await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
    await fs.writeFile(`${scansDir}/${BASE}.glb`, glb())
    await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
  })
  try {
    const scanId = scanIdFor(`${BASE}.glb`)
    // The scan is a row of the world, and its session folder is gone: a capture whose frames were never sent, or purged.
    const rows = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string }> }>().scans
    assert(rows.some((row) => row.scanId === scanId), `the seeded scan is a row\n${server.log()}`)
    await fs.rm(`${server.sessionsDir}/${SESSION}`, { recursive: true })

    for (const type of ['lingbot-map-reconstruct', 'splat-train', 'colmap-poses']) {
      const failed = await settled(server, (await queue(server, { type, scanId })).jobId)
      assertEquals(failed.status, 'failed', `${type}\n${server.log()}`)
      const words = failed.error ?? ''
      // What stays: which input is missing, in the words other places quote.
      assertStringIncludes(words, `${type} requires RGB keyframe observations`)
      // What was advice for a capture in progress, and cannot be followed for a scan that is already a row.
      assertFalse(words.includes('Start keyframe streaming before export'), words)
      assertStringIncludes(words, 'has none for this scan')
      assertStringIncludes(words, 'Camera frames')
    }
  } finally {
    await server.stop()
  }
})

/** Stands in for the node that runs splat-transform: lists no adapter, and writes whatever output it is asked for. */
const NO_GPU_NODE = `#!/bin/sh
for last; do :; done
[ "$last" = "-L" ] && exit 0
printf x > "$last"
`

test('a finish that leaves the .sog out completes, says why, and links the compressed PLY', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'no-gpu-node-' })
  await fs.writeFile(`${tools}/node.sh`, NO_GPU_NODE, { mode: 0o755 })
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`), 'opacity']
  const server = await startServer({ SPLAT_FINISH_NODE: `${tools}/node.sh`, SPLAT_FINISH_GPU: '' }, async ({ scansDir, sessionsDir }) => {
    await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
    await fs.writeFile(`${scansDir}/${BASE}.glb`, glb())
    await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
    await fs.writeFile(`${scansDir}/${BASE}.splat.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 400000\n' +
      names.map((name) => `property float ${name}\n`).join('') + 'end_header\n')
  })
  try {
    const done = await settled(server, (await queue(server, { type: 'splat-finish', scanId: scanIdFor(`${BASE}.glb`) })).jobId)
    assertEquals(done.status, 'completed', `${done.error}\n${server.log()}`)
    assertStringIncludes(done.result ?? '', 'no .sog was written: no GPU adapter was found, and 400,000 splats')
    assertFalse('outcome' in done, 'it made the compressed PLY, so it is not a skipped job')
    const file = done.artifacts?.find((artifact) => artifact.type.startsWith('splat-c') || artifact.type === 'splat-sog')
    assertEquals(file?.type, 'splat-compressed')
    assertEquals(file?.url, `/scans/${BASE}.compressed.ply`)
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true })
  }
})
