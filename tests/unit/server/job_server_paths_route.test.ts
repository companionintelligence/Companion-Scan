/**
 * #911: a skipped job names no server path to whoever reads it.
 *
 * A runner that cannot find its tool completes its job with a note that says where it looked ("COLMAP binary not found
 * on PATH or at /home/First Last/.local/micromamba/envs/colmap/bin/colmap"). The job is served to anyone who can read the
 * world: a view link, any signed-in account, and with sign-in off anyone at all. The server cut the paths out of failed
 * jobs only (FN-118). It now cuts them where every job is written, and again where jobs are served, for the ones a server
 * stored before.
 *
 * Run: node --test tests/unit/server/job_server_paths_route.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import { scanIdFor } from '../../../server/scan_id.ts'
import type { WorldJob, WorldProject } from '../../../src/world/types.ts'
import { builtWorldTokens, SIGN_IN_ON, startServer, type RunningServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const SESSION = 'sess-skip-paths'
const BASE = '1700000000002_skip'
/** Where the tools are looked for: absolute paths that are not there, so each runner skips on any machine. */
const NO_TOOLS = '/nonexistent/First Last/scan-tools'
const COLMAP_BIN = `${NO_TOOLS}/micromamba/envs/colmap/bin/colmap`
const DETECT_PYTHON = `${NO_TOOLS}/.venvs/splat-analyzer/bin/python`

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

async function seedScan({ scansDir, sessionsDir }: { scansDir: string; sessionsDir: string }): Promise<void> {
  await fs.mkdir(`${sessionsDir}/${SESSION}`, { recursive: true })
  await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
  await fs.writeFile(`${scansDir}/${BASE}.glb`, glb())
  await fs.writeFile(`${scansDir}/${BASE}.json`, JSON.stringify({ sessionId: SESSION }))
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

/** Every server folder a reply could name: the tools' and the server's own data folders. */
function namesAFolder(server: RunningServer, text: string): string | null {
  for (const folder of [NO_TOOLS, server.root, server.scansDir, './scans/']) if (text.includes(folder)) return folder
  return null
}

test('a job the server skips says where it looked by file name only, on every read and in the world file', async () => {
  const server = await startServer({ COLMAP_BIN, SPLAT_DETECT_PYTHON: DETECT_PYTHON }, seedScan)
  try {
    const scanId = scanIdFor(`${BASE}.glb`)
    const want: Record<string, string> = {
      'colmap-poses': 'COLMAP skipped: COLMAP binary not found: colmap',
      'splat-detect': 'Splat detect skipped: splat-analyzer python not found or not executable: python',
      'splat-finish': `Splat finish skipped: no trained splat: ${BASE}.splat.ply does not exist`,
    }
    for (const [type, result] of Object.entries(want)) {
      const queued = await server.post('/worlds/default/jobs', { type, scanId })
      assertEquals(queued.status, 202, `${type}\n${queued.text}\n${server.log()}`)
      const job = await settled(server, queued.json<WorldJob>().jobId)
      assertEquals(job.outcome, 'skipped', `${type}\n${JSON.stringify(job)}\n${server.log()}`)
      assertEquals(job.result, result, type)
      const reason = job.artifacts?.[0]?.metadata?.['skippedReason']
      assertEquals(reason, result.slice(result.indexOf('skipped: ') + 'skipped: '.length), `${type}: the artifact's note`)
      // The manifest stays linked by its address.
      assert(job.artifacts?.[0]?.url?.startsWith('/'), `${type}: ${job.artifacts?.[0]?.url}`)
    }

    const jobs = (await server.get('/worlds/default/jobs')).text
    const world = (await server.get('/worlds/default')).text
    const stored = await fs.readFile(`${server.worldsDir}/default.json`, 'utf8')
    assertEquals(namesAFolder(server, jobs), null, `GET /worlds/default/jobs\n${jobs}`)
    assertEquals(namesAFolder(server, world), null, `GET /worlds/default\n${world}`)
    assertEquals(namesAFolder(server, stored), null, 'the world file: the job is cut where it is written')

    // The runner's manifest on disk keeps the whole path for whoever runs the server.
    const manifest = await fs.readFile(`${server.sessionsDir}/${SESSION}/colmap-poses.manifest.json`, 'utf8')
    assertStringIncludes(manifest, COLMAP_BIN)
  } finally {
    await server.stop()
  }
})

/** A skip as a server before #911 stored it: the paths in its result and in its artifact's metadata. */
function storedBefore(worldId: string): WorldJob[] {
  const at = '2026-12-28T16:50:00.000Z'
  const base = { worldId, status: 'completed' as const, outcome: 'skipped' as const, scanId: 'scan-old', capabilities: [], createdAt: at, updatedAt: at }
  const colmap = 'COLMAP binary not found on PATH or at /home/First Last/.local/micromamba/envs/colmap/bin/colmap'
  return [
    {
      ...base, jobId: 'job-old-colmap', type: 'colmap-poses', result: `COLMAP skipped: ${colmap}`,
      artifacts: [{ type: 'colmap-poses-skip', label: 'COLMAP run skipped', url: '/sessions/sess-old/colmap-poses.manifest.json', metadata: { sessionId: 'sess-old', skippedReason: colmap } }],
    },
    {
      ...base, jobId: 'job-old-lift', type: 'panoptic-lift', result: 'Object placement skipped: run a panoptic scan first',
      artifacts: [{ type: 'panoptic-lift-skip', label: 'Object placement needs a panoptic scan first', metadata: { remediation: 'run a panoptic scan first', reason: 'no readable panoptic segments at /app/scans/sessions/sess-old/panoptic.segments.json' } }],
    },
  ]
}

test('a skip stored before the fix is served without its paths, to a view link with sign-in on', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const tokens = await builtWorldTokens(server, 'default')
    const file = `${server.worldsDir}/default.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
    world.jobs = [...storedBefore(world.worldId), ...world.jobs]
    await fs.writeFile(file, JSON.stringify(world, null, 2))

    const jobs = await server.get('/worlds/default/jobs', { token: tokens['viewer'] })
    assertEquals(jobs.status, 200, jobs.text)
    const read = await server.get('/worlds/default', { token: tokens['viewer'] })
    assertEquals(read.status, 200, read.text)
    for (const [where, served] of [['GET /worlds/default/jobs', jobs.json<WorldJob[]>()], ['GET /worlds/default', read.json<WorldProject>().jobs]] as const) {
      const colmap = served.find((job) => job.jobId === 'job-old-colmap')
      assertEquals(colmap?.result, 'COLMAP skipped: COLMAP binary not found on PATH or at colmap', where)
      assertEquals(colmap?.artifacts?.[0]?.metadata, { sessionId: 'sess-old', skippedReason: 'COLMAP binary not found on PATH or at colmap' }, where)
      assertEquals(colmap?.artifacts?.[0]?.url, '/sessions/sess-old/colmap-poses.manifest.json', where)
      const lift = served.find((job) => job.jobId === 'job-old-lift')
      assertEquals(lift?.artifacts?.[0]?.metadata?.['reason'], 'no readable panoptic segments at panoptic.segments.json', where)
      assertFalse(JSON.stringify(served).includes('First Last'), where)
      assertFalse(JSON.stringify(served).includes('/app/scans'), where)
    }
    // A read changes nothing on disk: the stored job keeps what it was written with.
    assertStringIncludes(await fs.readFile(file, 'utf8'), '/home/First Last/.local/micromamba/envs/colmap/bin/colmap')
  } finally {
    await server.stop()
  }
})
