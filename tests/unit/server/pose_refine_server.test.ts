/**
 * The pose-refine job on the real server: queued through POST /worlds/:slug/jobs, run by the pump, skipped without
 * COLMAP, and with a stand-in COLMAP accepted and served. The recorded keyframes are the same bytes afterwards, and a
 * splat-train asks for the refined poses only through its payload.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { makeTempDir, readBytes } from '../../../server/fs_util.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { truthRing, writePosedSession } from './pose_refine_fixtures.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'

const SESSION = 'sess-pose-refine-server'
const BASE = '1700000000000_refine'
const JOB_TIMEOUT_MS = 60_000

async function storeScan(scansDir: string, sessionsDir: string): Promise<void> {
  await writePosedSession(`${sessionsDir}/${SESSION}`, truthRing())
  await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
  await fs.writeFile(`${scansDir}/${BASE}.glb`, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]))
  await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
}

async function runJob(server: RunningServer, type = 'pose-refine', payload?: Record<string, unknown>): Promise<WorldJob> {
  const reply = await server.post('/worlds/default/jobs', { type, scanId: scanIdFor(`${BASE}.glb`), ...(payload ? { payload } : {}) })
  assertEquals(reply.status, 202, server.log())
  const { jobId } = reply.json<WorldJob>()
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const job = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((j) => j.jobId === jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`job ${jobId} did not settle\n${server.log()}`)
}

test('pose-refine on a server with no COLMAP completes as skipped, with the reason', async () => {
  let sessionDir = ''
  // The harness points COLMAP_BIN at a file that is not there.
  const server = await startServer({}, async ({ scansDir, sessionsDir }) => {
    sessionDir = `${sessionsDir}/${SESSION}`
    await storeScan(scansDir, sessionsDir)
  })
  try {
    const job = await runJob(server)
    assertEquals(job.status, 'completed', server.log())
    assert(job.result?.startsWith('Pose refinement skipped: COLMAP'), job.result)
    assertEquals(job.artifacts?.[0]?.type, 'pose-refine-skip')
    const manifest = await server.get(`/sessions/${SESSION}/pose-refine.manifest.json`)
    assertEquals(manifest.status, 200)
    assertEquals(manifest.json<{ status: string }>().status, 'skipped')
    assertFalse(manifest.text.includes(sessionDir), 'no server path')
    assertEquals((await server.get(`/sessions/${SESSION}/pose-refine.poses.json`)).status, 404)
  } finally {
    await server.stop()
  }
})

test('pose-refine on the server: accepted poses are served beside the recorded ones, which do not change', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'pose-refine-colmap-' })
  const world = `${tools}/world.json`
  await fs.writeFile(world, JSON.stringify({ truth: [...truthRing()] }))
  const cli = fileURLToPath(new URL('./fake_refine_cli.ts', import.meta.url))
  await fs.writeFile(`${tools}/colmap`, `#!/bin/sh\nFAKE_REFINE_WORLD='${world}' exec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o755 })
  // A trainer that fails at once: the manifest it leaves says what dataset it was given.
  await fs.writeFile(`${tools}/brush`, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  let sessionDir = ''
  const server = await startServer({ COLMAP_BIN: `${tools}/colmap`, BRUSH_BIN: `${tools}/brush` }, async ({ scansDir, sessionsDir }) => {
    sessionDir = `${sessionsDir}/${SESSION}`
    await storeScan(scansDir, sessionsDir)
  })
  try {
    const before = await readBytes(`${sessionDir}/keyframes.jsonl`)
    const job = await runJob(server)
    assertEquals(job.status, 'completed', `${job.error}\n${server.log()}`)
    assertStringIncludes(job.result!, 'Refined 24 of 24')
    assertEquals(job.artifacts?.[0]?.type, 'pose-refine')
    const poses = await server.get(job.artifacts![0]!.url!)
    assertEquals(poses.status, 200)
    assertEquals(poses.json<{ frame: string; frames: unknown[] }>().frames.length, 24)
    assertEquals(await readBytes(`${sessionDir}/keyframes.jsonl`), before)

    const used = async (payload?: Record<string, unknown>) => {
      await runJob(server, 'splat-train', payload)
      const manifest = await server.get(`/scans/${BASE}.splat-train.manifest.json`)
      assertEquals(manifest.status, 200, server.log())
      return manifest.json<{ refinedPoses?: unknown }>().refinedPoses
    }
    assertEquals(await used({ useRefinedPoses: false }), undefined, 'the recorded poses, asked for by name')
    assertEquals(await used({ useRefinedPoses: true }), { used: true, frames: 24 })
    assertEquals(await used(), { used: true, frames: 24 }, 'and the refined ones without asking')
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true })
  }
})
