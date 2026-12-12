/**
 * A job the world file calls queued or processing that nothing will run.
 *
 * A runner records how its job ended in the world file. When that last write throws (the disk is full, the folder is
 * read-only), the job stays `processing` for good: the pump has moved on, a new request for the same work was answered
 * with the dead job and started nothing, and "delete all scans" refused for as long as the server ran. The pump now says
 * which jobs it holds (`holds`), tells the caller when a dispatch has ended (`afterDispatch`), and the server fails what
 * is left, plainly, and again after a delay if the file could not be written.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import {
  findDuplicateWorldJob,
  isLostWorldJob,
  lostWorldJobs,
  QUEUED_JOB_GRACE_MS,
  WorldJobPump,
  worldJobTarget,
} from '../../../server/world/world_job_pump.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { defaultWorldTokens, type JobRecord, type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { mock, test } from 'node:test'

function makeJob(overrides: Partial<WorldJob> = {}): WorldJob {
  return {
    jobId: overrides.jobId ?? `job-${Math.random().toString(36).slice(2, 8)}`,
    worldId: 'world-default',
    type: 'splat-train',
    status: 'queued',
    capabilities: [],
    progress: 0,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function idle(pump: WorldJobPump): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (!pump.isWorking && pump.pendingCount === 0) return
    await sleep(5)
  }
  throw new Error('the pump did not go idle')
}

// ── The pump ─────────────────────────────────────────────────────────────────

test('the pump says which jobs it holds: running, waiting, or kept for a dispatch to end', async () => {
  const release = Promise.withResolvers<void>()
  const pump = new WorldJobPump(async (_slug, jobId) => {
    if (jobId === 'a') await release.promise
  })
  pump.enqueue('w', 'a')
  pump.enqueue('w', 'b')
  pump.enqueueFirst('w', 'c', ['a'])
  await sleep(5)
  assert(pump.holds('a'), 'running')
  assert(pump.isRunning('a'))
  assert(pump.holds('b'), 'waiting its turn')
  assertFalse(pump.isRunning('b'))
  assert(pump.holds('c'), 'kept until a has ended')
  assertFalse(pump.holds('d'), 'never queued')
  release.resolve()
  await idle(pump)
  for (const id of ['a', 'b', 'c']) assertFalse(pump.holds(id), `${id} has run, so the pump holds nothing for it`)
})

test('afterDispatch is told once each dispatch has ended, however it ended, with the job no longer held', async () => {
  const events: string[] = []
  const told: Array<[string, boolean, boolean]> = []
  const pump: WorldJobPump = new WorldJobPump(
    async (_slug, jobId) => {
      events.push(`run:${jobId}`)
      if (jobId === 'boom') throw new Error('the runner threw')
    },
    {
      afterDispatch: (_slug, jobId) => {
        told.push([jobId, pump.holds(jobId), pump.isRunning(jobId)])
        events.push(`after:${jobId}`)
      },
    },
  )
  mock.method(console, 'error', () => {})
  try {
    pump.enqueue('w', 'ok')
    pump.enqueue('w', 'boom')
    pump.enqueue('w', 'last')
    await idle(pump)
  } finally {
    mock.restoreAll()
  }
  assertEquals(events, ['run:ok', 'after:ok', 'run:boom', 'after:boom', 'run:last', 'after:last'], 'before the next job starts')
  assertEquals(told, [['ok', false, false], ['boom', false, false], ['last', false, false]])
})

test('a dispatch that queued its job again is still held when afterDispatch is told', async () => {
  // A deletion that had to wait for a running job ends its own dispatch and is queued first (enqueueFirst).
  const held: boolean[] = []
  let again = true
  const pump: WorldJobPump = new WorldJobPump(
    async (_slug, jobId) => {
      if (again) {
        again = false
        pump.enqueueFirst('w', jobId)
      }
    },
    { afterDispatch: (_slug, jobId) => void held.push(pump.holds(jobId)) },
  )
  pump.enqueue('w', 'del')
  await idle(pump)
  assertEquals(held, [true, false], 'held the first time, and not once it has run')
})

test('afterDispatch that throws, or never answers, does not stall the queue', async () => {
  const ran: string[] = []
  const pump = new WorldJobPump(async (_slug, jobId) => void ran.push(jobId), {
    graceMs: 30,
    afterDispatch: (_slug, jobId) => {
      if (jobId === 'a') throw new Error('the hook failed')
      if (jobId === 'b') return new Promise<void>(() => {})
    },
  })
  const errors = mock.method(console, 'error', () => {})
  try {
    pump.enqueue('w', 'a')
    pump.enqueue('w', 'b')
    pump.enqueue('w', 'c')
    await idle(pump)
    assertEquals(ran, ['a', 'b', 'c'])
    assert(errors.mock.calls.some((call) => String(call.arguments[0]).includes('afterDispatch failed for a')), 'the throw is logged')
  } finally {
    mock.restoreAll()
  }
})

// ── What is lost ─────────────────────────────────────────────────────────────

test('a job is lost when it is queued or processing and the pump holds nothing for it', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z')
  const at = (msAgo: number) => new Date(now - msAgo).toISOString()
  const held = new Set<string>()
  const pump = { holds: (jobId: string) => held.has(jobId) }
  const processing = makeJob({ jobId: 'p', status: 'processing', updatedAt: at(1000) })
  const waiting = makeJob({ jobId: 'q', status: 'queued', updatedAt: at(QUEUED_JOB_GRACE_MS + 1) })
  const fresh = makeJob({ jobId: 'f', status: 'queued', updatedAt: at(1000) })
  const completed = makeJob({ jobId: 'c', status: 'completed', updatedAt: at(10 * QUEUED_JOB_GRACE_MS) })
  const failed = makeJob({ jobId: 'x', status: 'failed', updatedAt: at(10 * QUEUED_JOB_GRACE_MS) })

  assert(isLostWorldJob(processing, pump, now), 'processing, and no dispatch is running it')
  assert(isLostWorldJob(waiting, pump, now), 'queued for a while and never handed to the pump')
  assertFalse(isLostWorldJob(fresh, pump, now), 'queued a moment ago: it is about to be handed to the pump')
  assertFalse(isLostWorldJob(completed, pump, now), 'settled')
  assertFalse(isLostWorldJob(failed, pump, now), 'settled')
  assertEquals(lostWorldJobs([processing, waiting, fresh, completed, failed], pump, now).map((job) => job.jobId), ['p', 'q'])
  // The job whose dispatch has just ended was handed to the pump: a young one that the pump does not hold is lost too.
  assertEquals(lostWorldJobs([processing, waiting, fresh], pump, now, 'f').map((job) => job.jobId), ['p', 'q', 'f'])

  held.add('p')
  held.add('q')
  assertFalse(isLostWorldJob(processing, pump, now), 'the pump is running it')
  assertFalse(isLostWorldJob(waiting, pump, now), 'the pump has it waiting')
  assertEquals(lostWorldJobs([processing, waiting, fresh], pump, now), [])
  assertFalse(isLostWorldJob(makeJob({ status: 'queued', updatedAt: 'not a time' }), { holds: () => false }, now), 'an unreadable time is not proof')
})

test('findDuplicateWorldJob: a lost job is not the job a request is handed back to', () => {
  const lost = makeJob({ jobId: 'lost', scanId: 'scan-1', status: 'processing' })
  const live = makeJob({ jobId: 'live', scanId: 'scan-1', status: 'queued' })
  const isLost = (job: WorldJob) => job.jobId === 'lost'
  assertEquals(findDuplicateWorldJob([lost], 'splat-train', 'scan-1', worldJobTarget, isLost), undefined)
  assertEquals(findDuplicateWorldJob([lost, live], 'splat-train', 'scan-1', worldJobTarget, isLost)?.jobId, 'live')
  assertEquals(findDuplicateWorldJob([lost], 'splat-train', 'scan-1')?.jobId, 'lost', 'with no say in it, as before')
})

// ── Over HTTP: the world folder turns read-only while a job runs ────────────

const SCAN = '1700000000003_lost.glb'
const SESSION = 'sess-lost-0001'
const LOST_NOTE = /could not record how this job ended/

// A folder's permission bits do not stop root, and Windows has none to speak of.
const cannotMakeReadOnly = process.platform === 'win32' || process.getuid?.() === 0 ? 'permission bits do not apply here' : false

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

async function waitFor(what: string, server: RunningServer, check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(25)
  }
  throw new Error(`timed out waiting for ${what}\n${server.log()}`)
}

async function jobsOf(server: RunningServer): Promise<JobRecord[]> {
  return (await server.get('/worlds/default/jobs')).json<JobRecord[]>()
}

/**
 * Queues a placeholder job on the scan (it sleeps 650 ms, then writes how it ended), makes the world folder read-only
 * while it sleeps, and returns once the runner has given up on that write. The file still says `processing`.
 */
async function strandAJob(server: RunningServer): Promise<{ scanId: string; stranded: JobRecord }> {
  await defaultWorldTokens(server)
  const rows = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
  const scan = rows.find((row) => row.filename === SCAN)
  assert(scan, `the seeded scan is a row: ${JSON.stringify(rows)}\n${server.log()}`)
  const reply = await server.post('/worlds/default/jobs', { type: 'extract-layers', scanId: scan.scanId })
  assertEquals(reply.status, 202, reply.text)
  const stranded = reply.json<JobRecord>()
  await waitFor('the job to start', server, async () => (await jobsOf(server)).find((job) => job.jobId === stranded.jobId)?.status === 'processing')
  await fs.chmod(server.worldsDir, 0o555)
  await waitFor('the runner to give up on its write', server, () => server.log().includes('[world-job complete error]'))
  // The server's own first attempt to mark the job failed meets the same folder. Only then can it be written again.
  await waitFor('the server to fail to mark the job', server, () => server.log().includes('could not mark the lost jobs of default as failed'))
  await fs.chmod(server.worldsDir, 0o755)
  const still = (await jobsOf(server)).find((job) => job.jobId === stranded.jobId)
  assertEquals(still?.status, 'processing', `the file still says the job is processing\n${server.log()}`)
  return { scanId: scan.scanId, stranded }
}

const seed = async (dirs: { scansDir: string; sessionsDir: string }) => {
  await fs.mkdir(`${dirs.sessionsDir}/${SESSION}`, { recursive: true })
  await fs.writeFile(`${dirs.sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION }))
  await fs.writeFile(`${dirs.scansDir}/${SCAN}`, glb())
  await fs.writeFile(`${dirs.scansDir}/${SCAN.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: SESSION, name: 'Lost' }))
}

test('a request is not handed back a job whose last write failed, and the dead job is shown as failed', { skip: cannotMakeReadOnly }, async () => {
  const server = await startServer({}, seed)
  try {
    const { scanId, stranded } = await strandAJob(server)
    const reply = await server.post('/worlds/default/jobs', { type: 'extract-layers', scanId })
    assertEquals(reply.status, 202, `${reply.text}\n${server.log()}`)
    const asked = reply.json<JobRecord & { deduped?: boolean }>()
    assert(asked.jobId !== stranded.jobId, 'a request is not answered with a job that will never finish')
    assertFalse(asked.deduped, 'it is a new job')
    await waitFor('the new job to run', server, async () => (await jobsOf(server)).find((job) => job.jobId === asked.jobId)?.status === 'completed')
    await waitFor('the dead job to be shown as failed', server, async () => (await jobsOf(server)).find((job) => job.jobId === stranded.jobId)?.status === 'failed')
    const dead = (await jobsOf(server)).find((job) => job.jobId === stranded.jobId)
    assertMatch(dead?.error ?? '', LOST_NOTE, 'in words a person can act on')
  } finally {
    await fs.chmod(server.worldsDir, 0o755).catch(() => undefined)
    await server.stop()
  }
})

test('delete all scans does not wait for a job that nothing is running', { skip: cannotMakeReadOnly }, async () => {
  const server = await startServer({}, seed)
  try {
    await strandAJob(server)
    const reply = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(reply.status, 200, `the dead job is not a running one: ${reply.text}\n${server.log()}`)
  } finally {
    await fs.chmod(server.worldsDir, 0o755).catch(() => undefined)
    await server.stop()
  }
})

test('a failure that could not be written is written again once the folder can be', { skip: cannotMakeReadOnly }, async () => {
  const server = await startServer({}, seed)
  try {
    const { stranded } = await strandAJob(server)
    // No request, no other job: the server finds the dead job itself.
    await waitFor('the dead job to be shown as failed', server, async () => (await jobsOf(server)).find((job) => job.jobId === stranded.jobId)?.status === 'failed', 30_000)
    assertMatch((await jobsOf(server)).find((job) => job.jobId === stranded.jobId)?.error ?? '', LOST_NOTE)
  } finally {
    await fs.chmod(server.worldsDir, 0o755).catch(() => undefined)
    await server.stop()
  }
})
