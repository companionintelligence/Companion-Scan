/**
 * server unit tests for world_job_pump.ts — the WorldJob single-flight pump,
 * dedupe predicate, bounded-history trim, and boot-recovery decision logic
 * ticket docs/factory/01-merge-jobs/0002-worldjob-runner-hardening.md adds.
 *
 * Extracted to its own file (rather than living as bare module-level state
 * in main.ts) specifically so these can run as real server unit tests without
 * pulling in main.ts's unconditional top-level side effects (hostname
 * resolution, VLM engine load, serve()) — see world_job_pump.ts's header.
 */
import { assert } from './assert.ts'
import { assertEquals } from './assert.ts'

import {
  findDuplicateWorldJob,
  INTERRUPTED_JOB_NOTE,
  MAX_INTERRUPTED_RUNS,
  MAX_WORLD_JOB_HISTORY,
  recoverStuckWorldJobs,
  trimWorldJobHistory,
  WorldJobPump,
} from '../../../server/world/world_job_pump.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { mock, test } from 'node:test'

function makeJob(overrides: Partial<WorldJob> = {}): WorldJob {
  return {
    jobId: overrides.jobId ?? `job-${Math.random().toString(36).slice(2, 8)}`,
    worldId: 'world-default',
    type: 'splat-train',
    status: 'queued',
    capabilities: [],
    progress: 0,
    createdAt: '2026-08-15T00:00:00.000Z',
    updatedAt: '2026-08-15T00:00:00.000Z',
    ...overrides,
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ── Required test 1: single-flight ordering ───────────────────────────────────
// "enqueue two WorldJobs back to back; assert the second doesn't start
// processing until the first reaches a terminal state" (ticket 0002 Tests).

test('WorldJobPump: single-flight — second job does not start until the first settles', async () => {
  const events: string[] = []
  let resolveFirst: (() => void) | null = null
  const firstStarted = Promise.withResolvers<void>()

  const pump = new WorldJobPump(async (_slug, jobId) => {
    events.push(`start:${jobId}`)
    if (jobId === 'job-a') {
      firstStarted.resolve()
      // Held open until the test explicitly releases it, so we can assert
      // job-b has NOT started while job-a is still "processing".
      await new Promise<void>((resolve) => { resolveFirst = resolve })
    }
    events.push(`end:${jobId}`)
  })

  pump.enqueue('default', 'job-a')
  pump.enqueue('default', 'job-b') // enqueued back-to-back, before job-a settles

  await firstStarted.promise
  // job-a is "processing" (its dispatch call is in flight) — job-b must not
  // have started yet.
  assertEquals(events, ['start:job-a'])
  assert(pump.isWorking)
  assertEquals(pump.pendingCount, 1, 'job-b should still be waiting in the pending queue')

  resolveFirst!()
  // Let the pump drain: job-a finishes, then (and only then) job-b starts+finishes.
  await sleep(10)

  assertEquals(events, ['start:job-a', 'end:job-a', 'start:job-b', 'end:job-b'])
  assertEquals(pump.pendingCount, 0)
  assert(!pump.isWorking)
})

test('WorldJobPump: a slow first dispatch does not block enqueue() itself, only execution order', async () => {
  // Dispatches that never settle, with short budgets, so the pump gives up on each in turn and no deadline timer
  // outlives the test (the default deadline is 12 h). The pump's deadline messages are expected here, so they are muted.
  const pump = new WorldJobPump(() => new Promise(() => {}), { deadlineMs: 5, graceMs: 5 }) // never resolves
  const muted = mock.method(console, 'error', () => {})
  try {
    pump.enqueue('default', 'job-a')
    pump.enqueue('default', 'job-b')
    pump.enqueue('default', 'job-c')
    // enqueue() itself is synchronous/non-blocking — this assertion running at
    // all (without awaiting anything) proves it didn't wait on job-a.
    assertEquals(pump.pendingCount, 2) // job-a is being dispatched; b, c still queued
    while (pump.isWorking) await sleep(5)
  } finally {
    muted.mock.restore()
  }
})

// ── Stopping a job for a deletion, and the deletion that runs after it ─────────
// A withdrawal asks the job working on a scan to stop and queues the scan's deletion to run as soon as that job has
// ended (server/scan_deletion.ts). The pump is what knows which dispatch is running, so these are its part.

test('WorldJobPump: stop() aborts the running dispatch with its reason and resolves once that dispatch has ended', async () => {
  const seen: unknown[] = []
  const started = Promise.withResolvers<void>()
  const pump = new WorldJobPump(async (_slug, jobId, signal) => {
    if (jobId !== 'job-a') return
    started.resolve()
    // A runner that takes the signal: it stops on it, a moment later, the way stopIfOverdue does at its next check.
    await new Promise<void>((resolve) => signal!.addEventListener('abort', () => setTimeout(resolve, 20), { once: true }))
    seen.push(signal!.reason)
  })
  pump.enqueue('default', 'job-a')
  await started.promise
  assert(pump.isRunning('job-a'))
  assertEquals(pump.isRunning('job-b'), false)
  const reason = new Error('the scan is being deleted')
  await pump.stop('job-a', reason)
  assertEquals(seen, [reason], 'the runner saw the reason it was given, and had ended when stop() resolved')
  assertEquals(pump.isRunning('job-a'), false)
  // A job that is not running has nothing to stop: resolved at once, nothing thrown.
  await pump.stop('job-a', reason)
  await pump.stop('never-queued', reason)
  while (pump.isWorking) await sleep(5)
})

test('WorldJobPump: enqueueFirst() runs a job as soon as the dispatches it names have ended, before the jobs already waiting', async () => {
  const events: string[] = []
  const releaseA = Promise.withResolvers<void>()
  const startedA = Promise.withResolvers<void>()
  const pump = new WorldJobPump(async (_slug, jobId) => {
    events.push(`start:${jobId}`)
    if (jobId === 'job-a') {
      startedA.resolve()
      await releaseA.promise
    }
    events.push(`end:${jobId}`)
  })
  pump.enqueue('default', 'job-a')
  pump.enqueue('default', 'job-b')
  await startedA.promise
  pump.enqueueFirst('default', 'delete', ['job-a', 'not-running'])
  await sleep(10)
  assertEquals(events, ['start:job-a'], 'nothing else starts while job-a runs')
  assertEquals(pump.pendingCount, 1, 'the deletion is held aside, not in the queue, until job-a has ended')
  releaseA.resolve()
  while (pump.isWorking) await sleep(5)
  assertEquals(events, ['start:job-a', 'end:job-a', 'start:delete', 'end:delete', 'start:job-b', 'end:job-b'])
})

test('WorldJobPump: enqueueFirst() with nothing to wait for goes to the front of the queue at once', async () => {
  const events: string[] = []
  const releaseA = Promise.withResolvers<void>()
  const startedA = Promise.withResolvers<void>()
  const pump = new WorldJobPump(async (_slug, jobId) => {
    events.push(`start:${jobId}`)
    if (jobId === 'job-a') {
      startedA.resolve()
      await releaseA.promise
    }
  })
  pump.enqueue('default', 'job-a')
  pump.enqueue('default', 'job-b')
  await startedA.promise
  pump.enqueueFirst('default', 'delete')
  assertEquals(pump.pendingCount, 2)
  releaseA.resolve()
  while (pump.isWorking) await sleep(5)
  assertEquals(events, ['start:job-a', 'start:delete', 'start:job-b'])
})

test('WorldJobPump: a job waiting for a dispatch that ran on past its grace period starts when that dispatch ends, not before', async () => {
  const events: string[] = []
  const releaseA = Promise.withResolvers<void>()
  const startedA = Promise.withResolvers<void>()
  // The pump's deadline messages are expected here, so they are muted.
  const muted = mock.method(console, 'error', () => {})
  try {
    // job-a is a runner that cannot stop (one of RUNNERS_WITHOUT_SIGNAL): it ignores its signal.
    const pump = new WorldJobPump(async (_slug, jobId) => {
      events.push(`start:${jobId}`)
      if (jobId === 'job-a') {
        startedA.resolve()
        await releaseA.promise
      }
      events.push(`end:${jobId}`)
    }, { deadlineMs: 5, graceMs: 5 })
    pump.enqueue('default', 'job-a')
    await startedA.promise
    pump.enqueueFirst('default', 'delete', ['job-a'])
    pump.enqueue('default', 'job-b')
    // The queue gives up on job-a after its deadline and grace period and moves on; the deletion goes on waiting for job-a.
    while (pump.isWorking) await sleep(5)
    assertEquals(events, ['start:job-a', 'start:job-b', 'end:job-b'])
    assert(pump.isRunning('job-a'), 'job-a is still running past its grace period')
    let stopped = false
    const stopping = pump.stop('job-a', new Error('asked')).then(() => {
      stopped = true
    })
    await sleep(10)
    assertEquals(stopped, false, 'a runner that cannot stop is not reported stopped while it runs')
    releaseA.resolve()
    await stopping
    const until = Date.now() + 2000
    while (events.at(-1) !== 'end:delete' && Date.now() < until) await sleep(5)
    assertEquals(events, ['start:job-a', 'start:job-b', 'end:job-b', 'end:job-a', 'start:delete', 'end:delete'])
  } finally {
    muted.mock.restore()
  }
})

// ── Required test 2: boot-time recovery ───────────────────────────────────────
// "kill the process mid-job (simulate by writing a world JSON with a job
// stuck in processing and an old updatedAt), restart, confirm recovery
// fires per ADR 0003" (ticket 0002 Tests). recoverStuckWorldJobs() is the
// pure decision step main.ts's recoverWorldJobsOnBoot() calls after reading
// each world JSON off disk — see that function's doc comment in main.ts for
// the filesystem-scanning half (mirrors GET /worlds's readdir loop,
// intentionally left untested here per the ticket's "or documented manual
// repro" allowance; manual repro: write a world JSON under WORLDS_DIR with a
// job at status:'processing' and a stale updatedAt, start the server, then
// GET /worlds/:slug/jobs and confirm that job is 'queued' with
// result:'requeued after restart' and progressing again).

test('recoverStuckWorldJobs: requeues a job stuck "processing" from a killed process', () => {
  const staleUpdatedAt = '2020-01-01T00:00:00.000Z' // ancient — simulates a killed process
  const stuck = makeJob({ jobId: 'job-stuck', status: 'processing', updatedAt: staleUpdatedAt, progress: 0.35 })
  const healthy = makeJob({ jobId: 'job-done', status: 'completed', updatedAt: staleUpdatedAt })
  const jobs = [stuck, healthy]

  const recovered = recoverStuckWorldJobs(jobs, () => '2026-08-15T12:00:00.000Z')

  assertEquals(recovered.length, 1)
  assertEquals(recovered[0].jobId, 'job-stuck')
  assertEquals(stuck.status, 'queued')
  assertEquals(stuck.result, 'requeued after restart')
  assertEquals(stuck.updatedAt, '2026-08-15T12:00:00.000Z')
  // Untouched: a completed job is never "stuck" and must not be reopened.
  assertEquals(healthy.status, 'completed')
  assertEquals(healthy.updatedAt, staleUpdatedAt)
})

test('recoverStuckWorldJobs: also requeues a job still "queued" (no poller ever picked it up)', () => {
  // ADR 0003: a queued job that never got its completeJobSoon setTimeout to
  // fire (or, pre-restart, its pending-array entry) has no other path back
  // to execution — must be recovered exactly like a processing job.
  const neverStarted = makeJob({ jobId: 'job-never-started', status: 'queued' })
  const recovered = recoverStuckWorldJobs([neverStarted])
  assertEquals(recovered.length, 1)
  assertEquals(neverStarted.status, 'queued')
  assertEquals(neverStarted.result, 'requeued after restart')
})

/** One boot: recovery, then the pump starts every job recovery queued, as `_dispatchWorldJob` marks it before running it. */
function bootAndStart(jobs: WorldJob[], at: string): WorldJob[] {
  const recovered = recoverStuckWorldJobs(jobs, () => at)
  for (const job of recovered) if (job.status === 'queued') job.status = 'processing'
  return recovered
}

test(`recoverStuckWorldJobs: a job the server stopped in ${MAX_INTERRUPTED_RUNS} times is failed instead of requeued and no later boot runs it`, () => {
  // An upload that runs the server out of memory as it is optimized: every start finds its job processing again.
  const killer = makeJob({ jobId: 'job-killer', type: 'optimize-scan', status: 'processing', payload: { filename: 'scan.glb' } })
  for (let boot = 1; boot < MAX_INTERRUPTED_RUNS; boot++) {
    assertEquals(bootAndStart([killer], `2026-12-21T10:0${boot}:00.000Z`).map((job) => job.jobId), ['job-killer'])
    assertEquals(killer.interruptedRuns, boot)
    assertEquals(killer.result, 'requeued after restart', `boot ${boot} still runs it`)
  }

  const [failed] = bootAndStart([killer], '2026-12-21T10:09:00.000Z')
  assertEquals(failed, killer)
  assertEquals(killer.status, 'failed')
  assertEquals(killer.interruptedRuns, MAX_INTERRUPTED_RUNS)
  assertEquals(killer.error, INTERRUPTED_JOB_NOTE)
  assertEquals(killer.result, INTERRUPTED_JOB_NOTE)
  assertEquals(killer.progress, 1)
  assertEquals(killer.updatedAt, '2026-12-21T10:09:00.000Z')
  assertEquals(INTERRUPTED_JOB_NOTE, `The server stopped ${MAX_INTERRUPTED_RUNS} times while this job was running, so it was not run again.`)

  // The next boot finds nothing to do: the job stays failed, untouched.
  assertEquals(recoverStuckWorldJobs([killer], () => '2026-12-21T10:10:00.000Z'), [])
  assertEquals(killer.status, 'failed')
  assertEquals(killer.updatedAt, '2026-12-21T10:09:00.000Z')
})

test('recoverStuckWorldJobs: the limit holds for every job type but a deletion and only a processing job counts', () => {
  for (const type of ['optimize-scan', 'splat-train', 'memory-push', 'export-world', 'place-register'] as const) {
    const job = makeJob({ jobId: `job-${type}`, type, status: 'processing', interruptedRuns: MAX_INTERRUPTED_RUNS - 1 })
    recoverStuckWorldJobs([job])
    assertEquals(job.status, 'failed', type)
  }
  // A deletion kept for later was promised to a person when the server answered 202. It runs alone and is over in
  // seconds, so it is requeued however often the server stopped while it ran. Its count is left as it was.
  for (const type of ['scan-delete', 'session-delete'] as const) {
    const job = makeJob({ jobId: `job-${type}`, type, status: 'processing', interruptedRuns: MAX_INTERRUPTED_RUNS - 1 })
    for (let boot = 0; boot < MAX_INTERRUPTED_RUNS + 1; boot++) {
      assertEquals(recoverStuckWorldJobs([job]), [job], type)
      assertEquals(job.status, 'queued', type)
      assertEquals(job.result, 'requeued after restart', type)
      job.status = 'processing'
    }
    assertEquals(job.interruptedRuns, MAX_INTERRUPTED_RUNS - 1, type)
  }
  // A job still queued never started, so it cannot be what stopped the server: requeued, with its count as it was.
  const waiting = makeJob({ jobId: 'job-waiting', status: 'queued', interruptedRuns: MAX_INTERRUPTED_RUNS - 1 })
  const fresh = makeJob({ jobId: 'job-fresh', status: 'queued' })
  assertEquals(recoverStuckWorldJobs([waiting, fresh]).map((job) => job.status), ['queued', 'queued'])
  assertEquals(waiting.interruptedRuns, MAX_INTERRUPTED_RUNS - 1)
  assertEquals(fresh.interruptedRuns, undefined)
  // A count a person edited into the file that is not one starts again from none.
  const edited = makeJob({ jobId: 'job-edited', status: 'processing', interruptedRuns: 'many' as unknown as number })
  recoverStuckWorldJobs([edited])
  assertEquals(edited.status, 'queued')
  assertEquals(edited.interruptedRuns, 1)
})

test('recoverStuckWorldJobs: a failed job is left alone (not stuck, not re-run)', () => {
  const failed = makeJob({ jobId: 'job-failed', status: 'failed', error: 'boom' })
  const recovered = recoverStuckWorldJobs([failed])
  assertEquals(recovered.length, 0)
  assertEquals(failed.status, 'failed')
  assertEquals(failed.result, undefined)
})

// ── Supporting coverage: dedupe (ADR 0003 "Dedupe") ────────────────────────────

test('findDuplicateWorldJob: reuses an existing queued/processing job for the same type+scanId', () => {
  const existing = makeJob({ jobId: 'job-existing', type: 'splat-train', scanId: 'scan-1', status: 'processing' })
  const jobs = [existing]
  assertEquals(findDuplicateWorldJob(jobs, 'splat-train', 'scan-1'), existing)
})

test('findDuplicateWorldJob: falls back to payload.filename when scanId is unset (optimize-scan / legacy shape)', () => {
  const existing = makeJob({
    jobId: 'job-existing',
    type: 'extract-layers',
    scanId: undefined,
    payload: { filename: 'a.glb' },
    status: 'queued',
  })
  assertEquals(findDuplicateWorldJob([existing], 'extract-layers', 'a.glb'), existing)
  assertEquals(findDuplicateWorldJob([existing], 'extract-layers', 'b.glb'), undefined)
})

test('findDuplicateWorldJob: a completed/failed job of the same type+target is not a duplicate', () => {
  const done = makeJob({ type: 'splat-train', scanId: 'scan-1', status: 'completed' })
  assertEquals(findDuplicateWorldJob([done], 'splat-train', 'scan-1'), undefined)
})

test('findDuplicateWorldJob: an undefined target never dedupes, even against another untargeted job of the same type', () => {
  // Neither scanId nor payload.filename set — e.g. a placeholder type like
  // 'export-world'/'ingest' posted via POST /worlds/:slug/jobs with no
  // scanId and no payload.filename. worldJobTarget() returns undefined for
  // both this queued job and any lookup with no target; without the
  // target-undefined guard, two unrelated untargeted jobs of the same type
  // would incorrectly collapse into "duplicates".
  const untargeted = makeJob({ type: 'export-world', scanId: undefined, payload: undefined, status: 'queued' })
  assertEquals(findDuplicateWorldJob([untargeted], 'export-world', undefined), undefined)
})

// ── Supporting coverage: bounded history (ADR 0003 "Bounded history") ─────────

test('trimWorldJobHistory: no-op under the cap', () => {
  const jobs = [makeJob(), makeJob()]
  assertEquals(trimWorldJobHistory(jobs), jobs)
})

test('trimWorldJobHistory: keeps all active jobs, trims completed/failed to the most recent 100', () => {
  const active = Array.from({ length: 5 }, (_, i) => makeJob({ jobId: `active-${i}`, status: 'queued' }))
  // Newest-first (unshift order), 200 settled jobs — well past the 100 keep-limit,
  // and 5 + 200 = 205 exceeds MAX_WORLD_JOB_HISTORY so the trim actually triggers.
  const settled = Array.from({ length: 200 }, (_, i) => makeJob({ jobId: `settled-${i}`, status: 'completed' }))
  const jobs = [...active, ...settled]
  assert(jobs.length > MAX_WORLD_JOB_HISTORY)

  const trimmed = trimWorldJobHistory(jobs)

  assertEquals(trimmed.length, 5 + 100)
  for (const j of active) assert(trimmed.includes(j))
  // The 100 most recent (first, since newest-first) settled jobs survive…
  for (let i = 0; i < 100; i++) assert(trimmed.includes(settled[i]))
  // …and the oldest 100 are dropped.
  for (let i = 100; i < 200; i++) assert(!trimmed.includes(settled[i]))
})

test('trimWorldJobHistory: failed pushes that the server makes again by itself never push out what a scan was built into', () => {
  const built = makeJob({ jobId: 'built', type: 'splat-train', status: 'completed' })
  const asked = makeJob({ jobId: 'asked', type: 'memory-push', status: 'failed' })
  let jobs = [asked, built]
  for (let i = 0; i < 250; i++) {
    const again = makeJob({ jobId: `again-${i}`, type: 'memory-push', status: 'failed', payload: { keepVersion: 'one' } })
    jobs = trimWorldJobHistory([again, ...jobs])
  }
  assert(jobs.length <= MAX_WORLD_JOB_HISTORY)
  // The list stays newest first, and the push a person asked for stays too.
  assertEquals(jobs[0]!.jobId, 'again-249')
  assertEquals(jobs.slice(-2).map((job) => job.jobId), ['asked', 'built'])
})
