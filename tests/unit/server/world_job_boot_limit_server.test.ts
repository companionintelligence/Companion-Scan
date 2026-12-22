/**
 * A job the server keeps dying in is failed at boot instead of being run again. It stays failed.
 *
 * Boot recovery used to requeue every job it found `processing`, with no limit, so an upload whose optimize job ran
 * the server out of memory was optimized again at every start and killed it again. A job found `processing` at its
 * MAX_INTERRUPTED_RUNS-th start is now failed (server/world/world_job_pump.ts). This checks that main.ts does not hand
 * it to the pump all the same. It also checks that a job beside it still runs and that the next start leaves it alone.
 *
 * Run: node --test tests/unit/server/world_job_boot_limit_server.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import * as fs from 'node:fs/promises'
import { test } from 'node:test'

import { makeTempDir } from '../../../server/fs_util.ts'
import { INTERRUPTED_JOB_NOTE, MAX_INTERRUPTED_RUNS } from '../../../server/world/world_job_pump.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { pointsScanDocument, writeGlb } from './layers_fixture.ts'
import { startServer, type RunningServer } from './server_core_harness.ts'

interface SavedState {
  scans: string
  worlds: string
}

async function jobsOf(server: RunningServer): Promise<WorldJob[]> {
  return (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
}

async function settled(server: RunningServer, jobId: string): Promise<WorldJob> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const job = (await jobsOf(server)).find((entry) => entry.jobId === jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`${jobId} did not settle\n${server.log()}`)
}

/** Copies what the server wrote, so a later boot can start from it. */
async function save(server: RunningServer, into: string): Promise<SavedState> {
  const state = { scans: `${into}/scans`, worlds: `${into}/worlds` }
  await fs.rm(into, { recursive: true, force: true })
  await fs.cp(server.scansDir, state.scans, { recursive: true })
  await fs.cp(server.worldsDir, state.worlds, { recursive: true })
  return state
}

function bootFrom(state: SavedState): Promise<RunningServer> {
  return startServer({}, async (dirs) => {
    await fs.cp(state.scans, dirs.scansDir, { recursive: true, force: true })
    await fs.cp(state.worlds, dirs.worldsDir, { recursive: true, force: true })
  })
}

const optimizedFiles = (names: string[], filename: string) => {
  const base = filename.replace(/\.glb$/, '')
  return names.filter((name) => name.startsWith(`${base}.opt`) || name.startsWith(`${base}.lod`) || name === `${base}.manifest.json`)
}

test(`a deletion kept for later that the server stopped in ${MAX_INTERRUPTED_RUNS} times is still requeued at boot: it runs and its scan is never served again`, async () => {
  // The server answered 202 for this deletion, a promise to a person that what they withdrew goes. The interrupted-run
  // limit leaves deletions out: one runs alone and is over in seconds. Failed instead, it would lift its marks and the
  // scan would be listed and served again.
  const filename = '1700000000000_kept.glb'
  const at = new Date().toISOString()
  const server = await startServer({}, async (dirs) => {
    await fs.mkdir(dirs.worldsDir, { recursive: true })
    await fs.writeFile(`${dirs.scansDir}/${filename}`, await writeGlb(pointsScanDocument(50)))
    await fs.writeFile(`${dirs.scansDir}/${filename.replace(/\.glb$/, '.json')}`, JSON.stringify({ name: 'Kept' }))
    const nowhere = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
    await fs.writeFile(`${dirs.worldsDir}/default.json`, JSON.stringify({
      worldId: 'world-default',
      name: 'Default World Scan',
      shareSlug: 'default',
      projectId: null,
      originGeoPose: nowhere,
      localFrame: { type: 'ENU_Y_UP', origin: nowhere, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
      scans: [],
      things: [],
      thingObservations: [],
      members: [],
      comments: [],
      editPatches: [],
      jobs: [{
        jobId: 'job-delete-interrupted', worldId: 'world-default', type: 'scan-delete', status: 'processing', payload: { filename },
        capabilities: [], progress: 0.35, interruptedRuns: MAX_INTERRUPTED_RUNS - 1, createdAt: at, updatedAt: at,
      }],
      createdAt: at,
      updatedAt: at,
    }, null, 2))
  })
  try {
    assertEquals((await server.get(`/scans/${filename}`)).status, 404, 'from boot on the scan is not served')
    const deletion = await settled(server, 'job-delete-interrupted')
    assertEquals(deletion.status, 'completed', `${JSON.stringify(deletion)}\n${server.log()}`)
    assertEquals(deletion.interruptedRuns, MAX_INTERRUPTED_RUNS - 1, 'a deletion is not counted')
    assertFalse(server.log().includes('job-delete-interrupted (scan-delete) in world \'default\' was not requeued'), server.log())
    assertEquals((await server.get(`/scans/${filename}`)).status, 404)
    assertFalse((await server.get('/scans')).json<Array<{ filename: string }>>().some((scan) => scan.filename === filename), 'nor listed')
    assertFalse((await fs.readdir(server.scansDir)).includes(filename), 'and its file is gone')
  } finally {
    await server.stop()
  }
})

test(`a job found processing at boot ${MAX_INTERRUPTED_RUNS} times is failed and not run while the job beside it runs, then stays failed at the next boot`, async () => {
  const scratch = await makeTempDir({ prefix: 'boot-limit-' })
  try {
    // Two scans, each optimized once, as any upload is.
    const uploaded: Array<{ filename: string; jobId: string }> = []
    let state: SavedState
    const first = await startServer({})
    try {
      for (const name of ['killer.glb', 'innocent.glb']) {
        const form = new FormData()
        form.append('file', new Blob([new Uint8Array(await writeGlb(pointsScanDocument(400)))], { type: 'model/gltf-binary' }), name)
        form.append('metadata', JSON.stringify({}))
        const reply = await first.request('POST', '/upload-scan', { body: form })
        assertEquals(reply.status, 200, `${reply.text}\n${first.log()}`)
        const { filename, job } = reply.json<{ filename: string; job: string }>()
        uploaded.push({ filename, jobId: job })
      }
      for (const { jobId } of uploaded) assertEquals((await settled(first, jobId)).status, 'completed')
      state = await save(first, `${scratch}/first`)
    } finally {
      await first.stop()
    }
    const killer = uploaded[0]!
    const innocent = uploaded[1]!

    // The files as they would be had the server died running both: each job processing, its outputs not yet written.
    // Every start before this one found the killer so too.
    const worldFile = `${state.worlds}/default.json`
    const world = JSON.parse(await fs.readFile(worldFile, 'utf8')) as { jobs: WorldJob[] }
    for (const job of world.jobs) {
      if (job.jobId !== killer.jobId && job.jobId !== innocent.jobId) continue
      job.status = 'processing'
      job.progress = 0.35
      delete job.result
      delete job.artifacts
      if (job.jobId === killer.jobId) job.interruptedRuns = MAX_INTERRUPTED_RUNS - 1
    }
    await fs.writeFile(worldFile, JSON.stringify(world, null, 2))
    for (const { filename } of uploaded) {
      for (const name of optimizedFiles(await fs.readdir(state.scans), filename)) await fs.rm(`${state.scans}/${name}`)
    }

    let failedAt = ''
    const second = await bootFrom(state)
    try {
      const ran = await settled(second, innocent.jobId)
      assertEquals(ran.status, 'completed', `the job beside it is requeued and run\n${second.log()}`)
      assertEquals(ran.interruptedRuns, 1)

      const failed = (await jobsOf(second)).find((job) => job.jobId === killer.jobId)!
      assertEquals(failed.status, 'failed', second.log())
      assertEquals(failed.error, INTERRUPTED_JOB_NOTE)
      assertEquals(failed.interruptedRuns, MAX_INTERRUPTED_RUNS)
      failedAt = failed.updatedAt
      const names = await fs.readdir(second.scansDir)
      assertEquals(optimizedFiles(names, killer.filename), [], 'it was not run')
      assert(optimizedFiles(names, innocent.filename).length > 0, names.join(', '))
      assertStringIncludes(second.log(), `${killer.jobId} (optimize-scan) in world 'default' was not requeued`)
      state = await save(second, `${scratch}/second`)
    } finally {
      await second.stop()
    }

    // The next start finds it failed and does nothing with it.
    const third = await bootFrom(state)
    try {
      const jobs = await jobsOf(third)
      const failed = jobs.find((job) => job.jobId === killer.jobId)!
      assertEquals(failed.status, 'failed')
      assertEquals(failed.updatedAt, failedAt, 'untouched')
      assertEquals(failed.interruptedRuns, MAX_INTERRUPTED_RUNS)
      assertEquals(jobs.find((job) => job.jobId === innocent.jobId)!.status, 'completed')
      assertFalse(third.log().includes(killer.jobId), third.log())
      assertEquals(optimizedFiles(await fs.readdir(third.scansDir), killer.filename), [])
    } finally {
      await third.stop()
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
})
