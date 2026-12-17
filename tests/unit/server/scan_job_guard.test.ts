/**
 * Keeping a scan's deletion and the jobs that work on it apart (server/scan_job_guard.ts).
 *
 * What these hold: which jobs a deletion waits for (the ones running on the scan, by the id it goes by, by its
 * filename for the optimizer's job which carries no id, and an export of a world that holds it), which it cancels (the
 * ones still waiting), which finished SenseNova jobs left a folder to remove, and that nothing else is touched; and the mark
 * the pump looks at before it starts a job: raised for a scan being deleted, counted, lifted exactly once. A deletion's own job
 * (`scan-delete`, `session-delete`) is never one the deletion waits for, cancels or keeps from starting. A session whose frames
 * are being deleted has a mark of its own, which keeps the jobs that would read them from starting; a deletion kept for
 * later holds its marks until it has run, once however often it is asked for; and a reader that reads the files itself is
 * told what of a scan the marks hide (C-01).
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import type { ScanManifest, WorldJob, WorldJobStatus, WorldJobType, WorldProject } from '../../../src/world/types.ts'
import { legacyScanId, scanIdFor } from '../../../server/scan_id.ts'
import {
  holdDeletion,
  jobIsForScanBeingDeleted,
  jobIsForSessionBeingDeleted,
  markEveryScanBeingDeleted,
  markScansBeingDeleted,
  markSessionsBeingDeleted,
  releaseDeletion,
  runningScanJobs,
  scanFilesBeingDeleted,
  scanIdsInWorld,
  scanIsBeingDeleted,
  scanJobsInWorld,
  sessionIsBeingDeleted,
  sessionJobsInWorld,
  StoppedForDeletion,
  whatOfScanIsBeingDeleted,
} from '../../../server/scan_job_guard.ts'
import { jobReadsSession, WORLD_JOB_RULES } from '../../../server/world/job_request.ts'
import { test } from 'node:test'

const MINE = '100_room.glb'
const OTHER = '200_other.glb'
const SESSION = 'sess-11111111-1111-4111-8111-111111111111'

function scan(filename: string, sessionId: string | null = null): ScanManifest {
  return { filename, scanId: scanIdFor(filename), sessionId } as unknown as ScanManifest
}

let counter = 0
function job(type: WorldJobType, status: WorldJobStatus, extras: Partial<WorldJob> = {}): WorldJob {
  counter += 1
  return { jobId: `job-${counter}`, worldId: 'world-x', type, status, capabilities: [], createdAt: '', updatedAt: '', ...extras }
}

function world(scans: ScanManifest[], jobs: WorldJob[]): Pick<WorldProject, 'scans' | 'jobs'> {
  return { scans, jobs }
}

// ── Which jobs bear on a deletion ───────────────────────────────────────────────

test('a job running on the scan is one the deletion waits for, whichever way it names the scan', () => {
  const byId = job('lingbot-map-reconstruct', 'processing', { scanId: scanIdFor(MINE) })
  const byFilename = job('optimize-scan', 'processing', { payload: { filename: MINE } })
  const legacy = job('splat-train', 'processing', { scanId: legacyScanId({ filename: MINE, sessionId: SESSION }) })
  const w = world([scan(MINE, SESSION)], [byId, byFilename, legacy])
  const found = scanJobsInWorld(w, MINE)
  assertEquals(found.running.map((item) => item.jobId).sort(), [byId.jobId, byFilename.jobId, legacy.jobId].sort())
  assertEquals(found.running.find((item) => item.jobId === byFilename.jobId)?.type, 'optimize-scan')
  assertEquals(found.waiting, [])
})

test('a reply names a running job by its id and type and nothing from its payload', () => {
  const running = job('optimize-scan', 'processing', { payload: { filename: MINE, secret: 'x' } })
  const found = scanJobsInWorld(world([scan(MINE)], [running]), MINE)
  assertEquals(found.running, [{ jobId: running.jobId, type: 'optimize-scan' }])
})

test('a job waiting for its turn is cancelled, and a finished or another scan\'s job is left alone', () => {
  const waiting = job('splat-train', 'queued', { scanId: scanIdFor(MINE) })
  const waitingOptimize = job('optimize-scan', 'queued', { payload: { filename: MINE } })
  const done = job('lingbot-map-reconstruct', 'completed', { scanId: scanIdFor(MINE) })
  const failed = job('colmap-poses', 'failed', { scanId: scanIdFor(MINE) })
  const others = job('optimize-scan', 'processing', { payload: { filename: OTHER } })
  const othersWaiting = job('splat-train', 'queued', { scanId: scanIdFor(OTHER) })
  const worldless = job('memory-push', 'processing')
  const w = world([scan(MINE), scan(OTHER)], [waiting, waitingOptimize, done, failed, others, othersWaiting, worldless])
  const found = scanJobsInWorld(w, MINE)
  assertEquals(found.waiting.sort(), [waiting.jobId, waitingOptimize.jobId].sort())
  assertEquals(found.running, [], 'no job is running on this scan, so the deletion goes ahead')
})

test('an export of a world that holds the scan is waited for, and an export elsewhere is not', () => {
  const exporting = job('export-world', 'processing')
  const queued = job('export-world', 'queued')
  assertEquals(scanJobsInWorld(world([scan(MINE)], [exporting, queued]), MINE).running, [{ jobId: exporting.jobId, type: 'export-world' }])
  assertEquals(scanJobsInWorld(world([scan(MINE)], [exporting, queued]), MINE).waiting, [], 'a queued export is not cancelled: it reads the scans left')
  assertEquals(scanJobsInWorld(world([scan(OTHER)], [exporting]), MINE).running, [], 'a world that does not hold the scan is not exported from it')
})

test('a finished SenseNova job for the scan leaves a folder to remove, and no other job does', () => {
  const finished = job('sensenova-vision', 'completed', { scanId: scanIdFor(MINE) })
  const skipped = job('sensenova-vision', 'failed', { scanId: scanIdFor(MINE) })
  const elsewhere = job('sensenova-vision', 'completed', { scanId: scanIdFor(OTHER) })
  const lingbot = job('lingbot-map-reconstruct', 'completed', { scanId: scanIdFor(MINE) })
  const found = scanJobsInWorld(world([scan(MINE), scan(OTHER)], [finished, skipped, elsewhere, lingbot]), MINE)
  assertEquals(found.senseNovaJobIds.sort(), [finished.jobId, skipped.jobId].sort())
})

test('a scan is known by the id its filename gives, the one its row carries, and the one it carried before', () => {
  const row = scan(MINE, SESSION)
  const ids = scanIdsInWorld({ scans: [row] }, MINE)
  assertEquals([...ids].sort(), [...new Set([scanIdFor(MINE), row.scanId, legacyScanId(row)])].sort())
  assert(ids.has(legacyScanId({ filename: MINE, sessionId: SESSION })))
  assertEquals([...scanIdsInWorld({ scans: [] }, MINE)], [scanIdFor(MINE)], 'a world that does not hold the scan still knows its derived id')
})

test('the jobs running on any scan are the ones that name a scan, the optimizer\'s by its filename', () => {
  const jobs = [
    job('lingbot-map-reconstruct', 'processing', { scanId: scanIdFor(MINE) }),
    job('optimize-scan', 'processing', { payload: { filename: OTHER } }),
    job('optimize-scan', 'queued', { payload: { filename: OTHER } }),
    job('keyframe-purge', 'processing'),
    job('memory-push', 'processing'),
    job('export-world', 'processing'),
    job('splat-train', 'completed', { scanId: scanIdFor(MINE) }),
  ]
  assertEquals(runningScanJobs(jobs).map((item) => item.type).sort(), ['lingbot-map-reconstruct', 'optimize-scan'])
})

// ── The mark the pump looks at ──────────────────────────────────────────────────

test('a scan being deleted is marked by its id and its filename, and the mark is lifted exactly once', () => {
  const byId = { scanId: scanIdFor(MINE) }
  const byFilename = { payload: { filename: MINE } }
  assertFalse(jobIsForScanBeingDeleted(byId))
  const lift = markScansBeingDeleted([scanIdFor(MINE), MINE])
  assert(jobIsForScanBeingDeleted(byId), 'a job that names the scan by its id must not start')
  assert(jobIsForScanBeingDeleted(byFilename), 'nor one that names it by its filename (the optimizer\'s)')
  assertFalse(jobIsForScanBeingDeleted({ scanId: scanIdFor(OTHER), payload: { filename: OTHER } }), 'another scan\'s job is not held up')
  assertFalse(jobIsForScanBeingDeleted({}), 'a job that names no scan is never held up')
  lift()
  assertFalse(jobIsForScanBeingDeleted(byId))
  assertFalse(jobIsForScanBeingDeleted(byFilename))
  lift() // a second lift is harmless and does not go below nothing
  assertFalse(jobIsForScanBeingDeleted(byId))
})

test('two deletions of one scan at once do not lift each other\'s mark', () => {
  const byId = { scanId: scanIdFor(MINE) }
  const first = markScansBeingDeleted([scanIdFor(MINE)])
  const second = markScansBeingDeleted([scanIdFor(MINE)])
  first()
  first()
  assert(jobIsForScanBeingDeleted(byId), 'the second deletion is still under way')
  second()
  assertFalse(jobIsForScanBeingDeleted(byId))
})

test('clearing every scan marks every job that names a scan, and no job that names none', () => {
  const lift = markEveryScanBeingDeleted()
  assert(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }))
  assert(jobIsForScanBeingDeleted({ payload: { filename: OTHER } }))
  assertFalse(jobIsForScanBeingDeleted({}), 'a purge or an export names no scan and is not held up')
  assertFalse(jobIsForScanBeingDeleted({ payload: { dryRun: true } }))
  lift()
  assertFalse(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }))
})

// ── A deletion's own job, a session's frames, and a deletion kept for later (C-01) ─────

test('a deletion\'s own job names its scan and is none of the scan\'s jobs: not waited for, not cancelled, never kept from starting', () => {
  const finishing = job('scan-delete', 'processing', { payload: { filename: MINE } })
  const kept = job('scan-delete', 'queued', { payload: { filename: MINE } })
  const found = scanJobsInWorld(world([scan(MINE)], [finishing, kept]), MINE)
  assertEquals([found.running, found.waiting], [[], []])
  assertEquals(runningScanJobs([finishing]), [], 'clearing every scan does not wait for it either')
  const lift = markScansBeingDeleted([scanIdFor(MINE), MINE])
  const everything = markEveryScanBeingDeleted()
  try {
    assertFalse(jobIsForScanBeingDeleted(kept), 'the job that finishes the deletion starts while the scan is marked')
    assertFalse(jobIsForScanBeingDeleted(job('session-delete', 'queued', { payload: { sessionId: SESSION } })))
    assert(jobIsForScanBeingDeleted(job('optimize-scan', 'queued', { payload: { filename: MINE } })), 'and every other job on it is kept from starting')
  } finally {
    everything()
    lift()
  }
})

test('the jobs that read a session\'s frames are the jobs on a scan whose row names the session, or that name it themselves, and no whole-world job', () => {
  const OTHER_SESSION = 'sess-22222222-2222-4222-8222-222222222222'
  const rows = [scan(MINE, SESSION), scan(OTHER, OTHER_SESSION)]
  const reading = job('splat-train', 'processing', { scanId: scanIdFor(MINE) })
  const byLegacyId = job('colmap-poses', 'queued', { scanId: legacyScanId({ filename: MINE, sessionId: SESSION }) })
  const byPayload = job('thing-interactive-asset', 'queued', { payload: { sessionId: SESSION } })
  const other = job('splat-train', 'processing', { scanId: scanIdFor(OTHER) })
  const wholeWorld = job('thing-correspondence', 'processing', { scanId: scanIdFor(MINE) })
  const own = job('session-delete', 'queued', { payload: { sessionId: SESSION } })
  const found = sessionJobsInWorld(world(rows, [reading, byLegacyId, byPayload, other, wholeWorld, own]), SESSION)
  assertEquals(found.running, [{ jobId: reading.jobId, type: 'splat-train' }])
  assertEquals(found.waiting.sort(), [byLegacyId.jobId, byPayload.jobId].sort())

  assertFalse(jobIsForSessionBeingDeleted(world(rows, []), reading), 'nothing is marked yet')
  const lift = markSessionsBeingDeleted([SESSION])
  try {
    assert(sessionIsBeingDeleted(SESSION))
    assert(jobIsForSessionBeingDeleted(world(rows, []), job('splat-train', 'queued', { scanId: scanIdFor(MINE) })), 'a job that would read the frames does not start')
    assert(jobIsForSessionBeingDeleted(world(rows, []), byPayload))
    assertFalse(jobIsForSessionBeingDeleted(world(rows, []), other), 'another session\'s job does')
    assertFalse(jobIsForSessionBeingDeleted(world(rows, []), wholeWorld))
    assertFalse(jobIsForSessionBeingDeleted(world(rows, []), own), 'and so does the deletion\'s own job')
  } finally {
    lift()
  }
  assertFalse(sessionIsBeingDeleted(SESSION))
})

test('a job that reads only its scan\'s own files is not a reader of the session its scan names: a session\'s deletion neither stops, cancels nor holds it', () => {
  const rows = [scan(MINE, SESSION)]
  // splat-finish reads the scan's `.splat.ply` beside it, memory-push the scan's GLB: neither opens the session's folder.
  const finishing = job('splat-finish', 'processing', { scanId: scanIdFor(MINE) })
  const pushing = job('memory-push', 'queued', { scanId: scanIdFor(MINE) })
  // A payload naming the session does not make one a reader either: what it reads is its type's (job_request.ts).
  const pushingNamed = job('memory-push', 'queued', { scanId: scanIdFor(MINE), payload: { sessionId: SESSION } })
  const reading = job('lingbot-map-reconstruct', 'processing', { scanId: scanIdFor(MINE) })
  const found = sessionJobsInWorld(world(rows, [finishing, pushing, pushingNamed, reading]), SESSION)
  assertEquals(found.running, [{ jobId: reading.jobId, type: 'lingbot-map-reconstruct' }])
  assertEquals(found.waiting, [])
  const lift = markSessionsBeingDeleted([SESSION])
  try {
    assertFalse(jobIsForSessionBeingDeleted(world(rows, []), job('splat-finish', 'queued', { scanId: scanIdFor(MINE) })), 'a splat-finish starts')
    assertFalse(jobIsForSessionBeingDeleted(world(rows, []), pushingNamed), 'and so does a memory-push')
    assert(jobIsForSessionBeingDeleted(world(rows, []), job('floor-plan', 'queued', { scanId: scanIdFor(MINE) })), 'a floor plan, which reads the frames, does not')
  } finally {
    lift()
  }
  // Every type says, and the readers are the runners that open a session's folder (main.ts KEYFRAME_JOB_TYPES and the rest).
  const readers = (Object.keys(WORLD_JOB_RULES) as WorldJobType[]).filter((type) => jobReadsSession(type)).sort()
  assertEquals(readers, [
    'colmap-poses', 'depth-reconstruct', 'floor-plan', 'grounded-sam2', 'lingbot-map-reconstruct', 'object-mesh', 'panoptic-lift', 'panoptic-scan',
    'person-4d-reconstruct', 'place-register', 'pose-refine', 'room-reconstruct', 'sensenova-vision', 'splat-align', 'splat-detect', 'splat-train',
    'thing-interactive-asset',
  ])
  assertFalse(jobReadsSession('no-such-type'), 'a type the table does not know reads nothing')
})

test('a deletion kept for later holds its marks until it has run, once however often it is asked for', () => {
  const key = 'scan:100_room.glb'
  holdDeletion(key, markScansBeingDeleted([scanIdFor(MINE), MINE]))
  // Asked again while it waits: the second marks are lifted at once, so one release is the end of it.
  holdDeletion(key, markScansBeingDeleted([scanIdFor(MINE), MINE]))
  assert(scanIsBeingDeleted(MINE))
  assertEquals(scanFilesBeingDeleted(), [MINE], 'the file is named, the id is not')
  assert(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }))
  releaseDeletion(key)
  assertFalse(scanIsBeingDeleted(MINE))
  assertFalse(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }))
  releaseDeletion(key) // a second release is harmless
  assertEquals(scanFilesBeingDeleted(), [])
})

test('clearing every scan holds nothing up for a reader: only a scan\'s own deletion hides it', () => {
  const everything = markEveryScanBeingDeleted()
  try {
    assertFalse(scanIsBeingDeleted(MINE))
    assertEquals(whatOfScanIsBeingDeleted({ filename: MINE, sessionId: SESSION }), null)
  } finally {
    everything()
  }
})

test('a reader that reads the files itself is told whether the scan is being deleted, or only its session\'s frames', () => {
  const mine = { filename: MINE, sessionId: SESSION }
  assertEquals(whatOfScanIsBeingDeleted(mine), null)
  const frames = markSessionsBeingDeleted([SESSION])
  try {
    assertEquals(whatOfScanIsBeingDeleted(mine), 'frames')
    assertEquals(whatOfScanIsBeingDeleted({ filename: MINE }), null, 'a scan that names no session keeps everything')
    assertEquals(whatOfScanIsBeingDeleted({ filename: OTHER, sessionId: null }), null)
    // As a scan's deletion marks it with its sessions: the scan answers first.
    const scan = markScansBeingDeleted([scanIdFor(MINE), MINE])
    assertEquals(whatOfScanIsBeingDeleted(mine), 'scan')
    assertEquals(whatOfScanIsBeingDeleted({ filename: MINE }), 'scan')
    assertEquals(whatOfScanIsBeingDeleted({ filename: OTHER, sessionId: SESSION }), 'frames', 'another scan of the session keeps its own files')
    scan()
  } finally {
    frames()
  }
  assertEquals(whatOfScanIsBeingDeleted(mine), null)
})

test('the reason a deletion stops a job says what is being deleted', () => {
  assertEquals(new StoppedForDeletion('scan').message, 'Stopped because the scan it was working on is being deleted.')
  assertEquals(new StoppedForDeletion('session').message, 'Stopped because the camera frames it was working on are being deleted.')
})
