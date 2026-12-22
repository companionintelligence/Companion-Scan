/**
 * What a request may leave in a world file. Every job keeps its payload there. Every read of the world parses the file
 * and every job change rewrites it, so what a request stores is bounded before it is stored:
 *
 *   - POST /process-scan answers only the actions it knows and only for a scan this server stores. Anything else is
 *     refused before a world is read or written, so its text is never kept in a job.
 *   - POST /worlds/:slug/jobs refuses a scan job whose scanId names no scan of the world. It refuses a new job once
 *     JOB_REQUEST_MAX_WAITING jobs are waiting there. A request a waiting job already does is still answered with it.
 *     A queued job that nothing will run is not waiting, so a world full of them still takes a job.
 *   - The jobs both routes queued before keep queueing.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import { JOB_REQUEST_MAX_WAITING, jobQueueIsFull, scanIdIsTarget } from '../../../server/world/job_request.ts'
import { isLostWorldJob, MAX_WORLD_JOB_HISTORY, QUEUED_JOB_GRACE_MS } from '../../../server/world/world_job_pump.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { defaultWorldTokens, type JobRecord, type RunningServer, startServer, waitForJob, writeWorldLike } from './server_core_harness.ts'
import { writeScan } from './georef_server_support.ts'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

// ── Units ────────────────────────────────────────────────────────────────────

test('the waiting bound counts queued jobs only and is the history\'s own', () => {
  assertEquals(JOB_REQUEST_MAX_WAITING, MAX_WORLD_JOB_HISTORY)
  const jobs = (status: WorldJob['status'], count: number) => Array.from({ length: count }, () => ({ status }))
  assertFalse(jobQueueIsFull(jobs('queued', JOB_REQUEST_MAX_WAITING - 1)), 'one short of the bound')
  assert(jobQueueIsFull(jobs('queued', JOB_REQUEST_MAX_WAITING)), 'at the bound')
  // Running and finished jobs wait for nothing.
  assertFalse(jobQueueIsFull([
    ...jobs('queued', JOB_REQUEST_MAX_WAITING - 1),
    ...jobs('processing', 1),
    ...jobs('completed', 500),
    ...jobs('failed', 500),
  ]))
})

// The pump imports scan_job_guard.ts, which imports job_request.ts, which imports the pump. Whichever a process loads
// first, the others must load: the test files here load job_request.ts first, which hides a top-level read of the pump.
test('the job modules load whichever of them a process imports first', () => {
  for (const module of ['world/world_job_pump.ts', 'scan_job_guard.ts', 'world/job_request.ts']) {
    const url = new URL(`../../../server/${module}`, import.meta.url).href
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`], { encoding: 'utf8' })
    assertEquals(run.status, 0, `${module} first: ${run.stderr.trim().split('\n').slice(0, 4).join(' | ')}`)
  }
})

test('a queued job that nothing will run is not counted as waiting', () => {
  const now = Date.now()
  const old = new Date(now - QUEUED_JOB_GRACE_MS - 1000).toISOString()
  const jobs = Array.from({ length: JOB_REQUEST_MAX_WAITING }, (_, i) => ({ jobId: `job-${i}`, status: 'queued' as const, updatedAt: old }))
  // The pump holds every one: they will run, so they wait.
  assert(jobQueueIsFull(jobs, (job) => isLostWorldJob(job, { holds: () => true }, now)))
  // The pump holds none of them: a claim that could not be written used each entry up. They wait for nothing.
  assertFalse(jobQueueIsFull(jobs, (job) => isLostWorldJob(job, { holds: () => false }, now)))
  // One the pump lost among ones it holds leaves the world one short of the bound.
  assertFalse(jobQueueIsFull(jobs, (job) => isLostWorldJob(job, { holds: (id) => id !== 'job-0' }, now)))
})

test('a scan job\'s scanId is its target; a whole-world job\'s is only the editor\'s selection', () => {
  for (const type of ['splat-train', 'memory-push', 'extract-layers', 'ingest', 'merge-points', 'grounded-sam2'] as const) {
    assert(scanIdIsTarget(type), type)
  }
  for (const type of ['export-world', 'thing-correspondence', 'keyframe-purge', 'align-scan'] as const) {
    assertFalse(scanIdIsTarget(type), type)
  }
})

// ── Over HTTP ────────────────────────────────────────────────────────────────

const SCAN = '1700000000001_kept'
const SESSION_SCAN = 'sess-only-a-sidecar'
/** Under the 1 MB JSON body cap and far over anything a real request carries. */
const HUGE = 'x'.repeat(900_000)

const worldFile = (server: RunningServer, slug = 'default') => fs.readFile(`${server.worldsDir}/${slug}.json`, 'utf8')

test('POST /process-scan and POST /worlds/:slug/jobs refuse what names no action or scan and store nothing for it', async (t) => {
  const server = await startServer({}, async ({ scansDir }) => {
    // A point count, so the world's membership rule takes this tiny GLB for a scan (shouldIncludeInWorld).
    await writeScan(scansDir, SCAN, { name: 'Kept', pointCount: 10 }, Date.now() - 60_000)
    // A scan made from a capture session: its sidecar alone, with no GLB until a reconstruction writes one (registerSessionScan).
    await fs.writeFile(`${scansDir}/${SESSION_SCAN}.json`, JSON.stringify({ sessionId: SESSION_SCAN, source: 'video-ingest' }))
  })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    await defaultWorldTokens(server)
    const scan = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>()
      .scans.find((row) => row.filename === `${SCAN}.glb`)
    assert(scan, why('the seeded scan is a row of the default world'))

    await t.test('/process-scan: an unknown action is refused and not echoed. Nothing is written', async () => {
      const before = await worldFile(server)
      const reply = await server.post('/process-scan', { filename: `${SCAN}.glb`, action: HUGE })
      assertEquals(reply.status, 400, why('unknown action'))
      assertMatch(reply.json<{ error: string }>().error, /^Unknown action\. Supported actions: object-count, scene-description, floor-plan, mesh-cleanup, room-segment\.$/)
      assert(reply.text.length < 500, 'the action is not sent back')
      // A name every object has is no action either. It was read from a plain object and queued a job with no type.
      for (const action of ['constructor', 'toString', '__proto__']) {
        assertEquals((await server.post('/process-scan', { filename: `${SCAN}.glb`, action })).status, 400, why(action))
      }
      assertEquals(await worldFile(server), before, 'the world file was not written')
    })

    await t.test('/process-scan: a name that is no stored scan is refused and nothing is written', async () => {
      const before = await worldFile(server)
      for (const [filename, status] of [
        [`${HUGE}.glb`, 404],
        ['not-stored.glb', 404],
        ['../outside.glb', 400],
        [`${SCAN}.json`, 400],
        [`${SCAN}.opt.glb`, 400],
      ] as const) {
        const reply = await server.post('/process-scan', { filename, action: 'object-count' })
        assertEquals(reply.status, status, why(filename.slice(0, 40)))
        assert(reply.text.length < 500, 'the name is not sent back')
      }
      assertEquals(await worldFile(server), before, 'the world file was not written')
    })

    await t.test('/worlds/:slug/jobs: a scan job naming no scan of the world is refused and nothing is written', async () => {
      const before = await worldFile(server)
      for (const scanId of ['scan-invented-1', 'scan-invented-2']) {
        const reply = await server.post('/worlds/default/jobs', { type: 'splat-detect', scanId, payload: { prompt: 'p'.repeat(4000) } })
        assertEquals(reply.status, 404, why(scanId))
        assertEquals(reply.json<{ error: string }>().error, 'Scan not found')
      }
      assertEquals(await worldFile(server), before, 'the world file was not written')
    })

    await t.test('the routes still queue a real scan\'s jobs and a whole-world job whatever scan is selected', async () => {
      const processed = await server.post('/process-scan', { filename: `${SCAN}.glb`, action: 'object-count' })
      assertEquals(processed.status, 200, why('process-scan of the stored scan'))
      const legacy = await waitForJob(server, 'default', processed.json<{ jobId: string }>().jobId)
      assertEquals(legacy.status, 'completed', why(JSON.stringify(legacy)))
      assertEquals(legacy.payload, { legacyAction: 'object-count', filename: `${SCAN}.glb` })
      // A scan made from a session has only its sidecar. It is still a scan.
      const bySession = await server.post('/process-scan', { sessionId: SESSION_SCAN, action: 'room-segment' })
      assertEquals(bySession.status, 200, why('process-scan of a session scan'))
      assertMatch(bySession.json<{ result: string }>().result, /^Room Segmentation/)

      const byId = await server.post('/worlds/default/jobs', { type: 'extract-layers', scanId: scan.scanId })
      assertEquals(byId.status, 202, why('a job on the scan, by id'))
      const byFile = await server.post('/worlds/default/jobs', { type: 'merge-points', scanId: scan.filename })
      assertEquals(byFile.status, 202, why('a job on the scan, by its file name, as scanForJob reads one'))
      const world = await server.post('/worlds/default/jobs', { type: 'thing-correspondence', scanId: 'scan-not-selected-any-more' })
      assertEquals(world.status, 202, why('a whole-world job does not read the scan it is sent with'))
      for (const reply of [byId, byFile, world]) await waitForJob(server, 'default', reply.json<JobRecord>().jobId)
    })
  } finally {
    await server.stop()
  }
})

test(`POST /worlds/:slug/jobs refuses a new job once ${JOB_REQUEST_MAX_WAITING} are waiting but still answers one that is`, async () => {
  const at = new Date().toISOString()
  const job = (jobId: string, type: string) => ({
    jobId, worldId: 'world-default', type, status: 'queued', capabilities: [], progress: 0, createdAt: at, updatedAt: at,
  })
  // The pump runs a placeholder in about 650 ms, one at a time, so 60 over the bound stay over it for half a minute.
  const waiting = Array.from({ length: JOB_REQUEST_MAX_WAITING + 60 }, (_, i) => job(`job-waiting-${i}`, 'ingest'))
  const server = await startServer({}, async ({ worldsDir }) => {
    // The default world as a previous run left it, which boot recovery queues again in this order: the export last.
    await fs.writeFile(`${worldsDir}/default.json`, JSON.stringify({
      worldId: 'world-default',
      name: 'Default World Scan',
      shareSlug: 'default',
      projectId: null,
      originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
      localFrame: { type: 'ENU_Y_UP', origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
      scans: [],
      things: [],
      thingObservations: [],
      members: ['owner', 'editor', 'commenter', 'viewer', 'scanner'].map((role) => ({ memberId: `${role}-m`, role, token: `${role}-t`, createdAt: at, expiresAt: null })),
      comments: [],
      editPatches: [],
      jobs: [...waiting, job('job-export-waiting', 'export-world')],
      createdAt: at,
      updatedAt: at,
    }, null, 2))
  })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const jobs = async () => (await server.get('/worlds/default/jobs')).json<JobRecord[]>()
    const queued = (await jobs()).filter((item) => item.status === 'queued').length
    assert(queued >= JOB_REQUEST_MAX_WAITING, why(`the seeded queue is still full (${queued} waiting)`))

    const refused = await server.post('/worlds/default/jobs', { type: 'ingest', payload: { source: 'over-the-bound' } })
    assertEquals(refused.status, 503, why('a new job past the bound'))
    assertEquals(refused.headers.get('Retry-After'), '60')
    assertEquals(refused.json<{ error: string; code: string }>(), {
      error: `${JOB_REQUEST_MAX_WAITING} jobs are already waiting in this world. Try again when some have finished.`,
      code: 'queue-full',
    })
    assertFalse((await jobs()).some((item) => item.payload?.['source'] === 'over-the-bound'), 'the refused job was not stored')

    // The waiting export does what this asks, so the request is answered with it, full or not.
    const same = await server.post('/worlds/default/jobs', { type: 'export-world' })
    assertEquals(same.status, 202, why('a request the waiting export already does'))
    const answered = same.json<JobRecord & { deduped?: boolean }>()
    assertEquals([answered.jobId, answered.deduped], ['job-export-waiting', true])
  } finally {
    await server.stop()
  }
})

test('POST /worlds/:slug/jobs does not count queued jobs nothing will run and fails them after its next job', async () => {
  const server = await startServer()
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    // A world whose queued jobs the pump does not hold, as a claim that could not be written leaves them, past the
    // grace a job just created gets. Written while the server runs, so boot recovery never queued them again.
    await writeWorldLike(server, 'stale')
    const file = `${server.worldsDir}/stale.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as { worldId: string; jobs: unknown[] }
    const old = new Date(Date.now() - 5 * 60_000).toISOString()
    world.jobs = Array.from({ length: JOB_REQUEST_MAX_WAITING }, (_, i) => ({
      jobId: `job-lost-${i}`, worldId: world.worldId, type: 'ingest', status: 'queued', capabilities: [], progress: 0,
      createdAt: old, updatedAt: old,
    }))
    await fs.writeFile(file, JSON.stringify(world, null, 2))

    const reply = await server.post('/worlds/stale/jobs', { type: 'ingest' })
    assertEquals(reply.status, 202, why('a world whose waiting jobs nothing will run still takes a new one'))
    const ran = await waitForJob(server, 'stale', reply.json<JobRecord>().jobId)
    assertEquals(ran.status, 'completed', why(JSON.stringify(ran)))
    // The jobs nothing held are failed once a job of their world has run (failLostWorldJobs), so the world is not full.
    const deadline = Date.now() + 10_000
    let waiting = Infinity
    while (Date.now() < deadline) {
      const jobs = (await server.get('/worlds/stale/jobs')).json<JobRecord[]>()
      waiting = jobs.filter((job) => job.status === 'queued').length
      if (waiting === 0) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assertEquals(waiting, 0, why('the lost jobs were failed'))
  } finally {
    await server.stop()
  }
})
