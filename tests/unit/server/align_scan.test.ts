/**
 * The align-scan job (server/register/align_scan.ts, G22): an alignment check for every scan of a Place that nothing has
 * placed yet, each against its best neighbour.
 *
 * What is pinned here:
 *
 *  - which scans get a check, and the reason each of the others is left out: no Place calibration, already placed by a
 *    saved move, the first of its area, nothing to compare, a proposal still waiting, past the cap;
 *  - that each check is an ordinary place-register job, compared with the scans place-register itself would choose;
 *  - that the job never moves a scan, never sets a status, and never says anything is aligned;
 *  - that a run with nothing to check reads as a skip, and one with one scan fails with the sentence the placeholder used.
 *
 * The real server runs it through POST /worlds/:slug/jobs in scan_manifest_calibration_server.test.ts.
 *
 * Run: node --test tests/unit/server/align_scan.test.ts
 */
import { assert, assertEquals, assertMatch } from './assert.ts'

import type { EditPatch, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { PLACE_REGISTER_PROPOSAL_ARTIFACT, type PlaceRegisterResult } from '../../../src/world/register-proposal.ts'
import { ALIGN_SCAN_NEEDS_TWO_SCANS } from '../../../src/shared/placeholder-jobs.ts'
import { jobOutcome } from '../../../src/shared/capture-suggestions.ts'
import {
  ALIGN_SCAN_PLAN_ARTIFACT,
  ALIGN_SCAN_SKIP_ARTIFACT,
  type AlignScanCheck,
  type AlignScanHost,
  type AlignScanSkip,
  alignScanResultText,
  MAX_ALIGN_SCAN_CHECKS,
  planAlignScan,
  runAlignScanJob,
} from '../../../server/register/align_scan.ts'
import { planPlaceRegister } from '../../../server/register/place_register.ts'
import { test } from 'node:test'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const shifted = (x: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]

/** A scan that arrived at `arrivedMs`: the upload names the file `<ms>_<stem>.glb`, which is what orders arrivals. */
function scan(scanId: string, arrivedMs: number, overrides: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId,
    projectId: 'proj-1',
    sessionId: null,
    filename: `${arrivedMs}_${scanId}.glb`,
    name: `Scan ${scanId}`,
    glbUrl: `/scans/${arrivedMs}_${scanId}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localToWorld: [...IDENTITY],
    accuracyM: null,
    geoDistanceM: null,
    calibrationMethod: 'two-point-ground',
    calibrationStatus: 'provisional',
    capturedAt: new Date(arrivedMs).toISOString(),
    pointCount: 1000,
    detectionCount: 0,
    layerIndex: [],
    status: 'ready',
    ...overrides,
  }
}

type Place = Pick<WorldProject, 'scans' | 'editPatches' | 'jobs'>

const place = (scans: ScanManifest[], extra: Partial<Place> = {}): Place => ({ scans, editPatches: [], jobs: [], ...extra })

/** A saved move of a scan, as the editor's Save Transform writes it. */
function moved(scanId: string): EditPatch {
  return { patchId: `patch-${scanId}`, scope: 'scan', scanId, transform: { matrix: shifted(0.5) }, createdAt: '2026-11-20T10:00:00.000Z' } as EditPatch
}

/** A finished place-register check of `moving` against `reference`, as the job stores it (src/world/register-proposal.ts). */
function check(
  jobId: string,
  moving: ScanManifest,
  reference: ScanManifest,
  outcome: 'proposed' | 'refused',
  updatedAt: string,
): WorldJob {
  const result: PlaceRegisterResult = {
    proposal: {
      status: outcome,
      transform: outcome === 'proposed' ? shifted(0.1) : null,
      overlapFraction: outcome === 'proposed' ? 0.9 : 0.3,
      inlierResidualM: 0.03,
      score: outcome === 'proposed' ? 0.86 : 0.2,
      boundedCorrection: null,
      reason: outcome === 'proposed' ? null : 'low-overlap',
      details: {
        movingCells: 500,
        referenceCells: 800,
        movingMatchedFraction: outcome === 'proposed' ? 0.9 : 0.3,
        referenceMatchedFraction: 0.6,
        distinctiveness: 1,
        fit: 1,
        peakRatio: 0.2,
        nearBestReachM: 0.3,
        verticalChecked: true,
        searchedTranslationM: 2.2,
        searchedYawDeg: 20,
      },
    },
    moving: { scanId: moving.scanId, filename: moving.filename, name: moving.name, localToWorld: [...moving.localToWorld] },
    reference: { scanId: reference.scanId, filename: reference.filename, name: reference.name, localToWorld: [...reference.localToWorld] },
    comparisons: [],
    params: {},
    comparedAt: updatedAt,
    elapsedMs: 40,
  }
  return {
    jobId,
    worldId: 'world-1',
    type: 'place-register',
    status: 'completed',
    scanId: moving.scanId,
    capabilities: [],
    artifacts: [{ type: PLACE_REGISTER_PROPOSAL_ARTIFACT, label: 'Alignment check', metadata: JSON.parse(JSON.stringify(result)) }],
    createdAt: updatedAt,
    updatedAt,
  }
}

const reasons = (skipped: readonly AlignScanSkip[]) => Object.fromEntries(skipped.map((item) => [item.scanId, item.reason]))

// ─── Which scans ─────────────────────────────────────────────────────────────

test('every unplaced calibrated scan after the first of its area gets a check, against the scans place-register would choose', () => {
  const world = place([
    scan('a', 100, { areaId: 'kitchen' }),
    scan('b', 200, { areaId: 'kitchen' }),
    scan('c', 300, { calibrationMethod: undefined, calibrationStatus: 'uncalibrated' }),
    scan('d', 400, { areaId: 'hall' }),
    scan('e', 500, { areaId: 'kitchen' }),
    scan('f', 600, { areaId: 'kitchen' }),
  ], { editPatches: [moved('e')] })
  const plan = planAlignScan(world)

  assertEquals(plan.checks.map((target) => target.scanId), ['b', 'f'])
  for (const target of plan.checks) {
    const own = planPlaceRegister(world, target.scanId)
    assert(own.ok)
    assertEquals(target.referenceScanIds, own.references.map((reference) => reference.scanId), `${target.scanId}: the job's own choice`)
    assertEquals(target.name, `Scan ${target.scanId}`)
  }
  assertEquals(reasons(plan.skipped), {
    a: 'first-in-area',
    c: 'not-calibrated',
    d: 'no-other-scan',
    e: 'placed',
  })
  // In the order they arrived, each with a sentence that says why.
  assertEquals(plan.skipped.map((item) => item.scanId), ['a', 'c', 'd', 'e'])
  assertEquals(plan.skipped.find((item) => item.scanId === 'd')!.message, (planPlaceRegister(world, 'd') as { message: string }).message)
  for (const item of plan.skipped) assert(item.message.length > 20, `${item.scanId}: ${item.message}`)
})

test('the first calibrated scan of an area is the anchor, however the list is ordered: arrival decides, not position', () => {
  const later = scan('later', 900)
  const first = scan('first', 100)
  const plan = planAlignScan(place([later, first]))
  assertEquals(plan.checks.map((target) => target.scanId), ['later'])
  assertEquals(reasons(plan.skipped), { first: 'first-in-area' })
})

test('a scan whose latest check proposed a move still waiting is not checked again; a stale, refused or applied one is', () => {
  const a = scan('a', 100)
  const b = scan('b', 200, { localToWorld: shifted(2) })
  const waiting = check('job-waiting', b, a, 'proposed', '2026-11-20T10:00:00.000Z')

  assertEquals(reasons(planAlignScan(place([a, b], { jobs: [waiting] })).skipped), { a: 'first-in-area', b: 'proposal-waiting' })

  // The scan has moved since: the proposal described another arrangement, so it is checked again.
  const draggedB = { ...b, localToWorld: shifted(2.4) }
  assertEquals(planAlignScan(place([a, draggedB], { jobs: [waiting] })).checks.map((target) => target.scanId), ['b'])
  // So has its reference.
  const draggedA = { ...a, localToWorld: shifted(0.2) }
  assertEquals(planAlignScan(place([draggedA, b], { jobs: [waiting] })).checks.map((target) => target.scanId), ['b'])
  // A refusal proposes nothing to wait for.
  const refusedCheck = check('job-refused', b, a, 'refused', '2026-11-20T10:00:00.000Z')
  assertEquals(planAlignScan(place([a, b], { jobs: [refusedCheck] })).checks.map((target) => target.scanId), ['b'])
  // Only the latest check speaks: a newer refusal stands over an older proposal.
  const newerRefusal = check('job-newer', b, a, 'refused', '2026-11-21T10:00:00.000Z')
  assertEquals(planAlignScan(place([a, b], { jobs: [newerRefusal, waiting] })).checks.map((target) => target.scanId), ['b'])
  // An applied proposal is a saved move: the scan has been placed by a person.
  const applied = { ...moved('b'), provenance: { source: 'place-register', jobId: 'job-waiting' } } as EditPatch
  assertEquals(reasons(planAlignScan(place([a, b], { jobs: [waiting], editPatches: [applied] })).skipped), { a: 'first-in-area', b: 'placed' })
})

test('the cap: never-checked scans first in the order they arrived, then the longest since a check; the rest are not reached', () => {
  const a = scan('a', 100)
  const b = scan('b', 200)
  const c = scan('c', 300)
  const d = scan('d', 400)
  const e = scan('e', 500)
  const jobs = [
    check('job-b', b, a, 'refused', '2026-11-02T10:00:00.000Z'),
    check('job-c', c, a, 'refused', '2026-11-01T10:00:00.000Z'),
  ]
  const plan = planAlignScan(place([a, b, c, d, e], { jobs }), 2)
  assertEquals(plan.checks.map((target) => target.scanId), ['d', 'e'])
  assertEquals(plan.skipped.filter((item) => item.reason === 'not-reached').map((item) => item.scanId), ['c', 'b'])
  assertEquals(planAlignScan(place([a, b, c, d, e], { jobs }), 3).checks.map((target) => target.scanId), ['d', 'e', 'c'])

  // The default cap.
  const many = Array.from({ length: MAX_ALIGN_SCAN_CHECKS + 3 }, (_, i) => scan(`s${String(i).padStart(2, '0')}`, 100 + i))
  const capped = planAlignScan(place(many))
  assertEquals(capped.checks.length, MAX_ALIGN_SCAN_CHECKS)
  assertEquals(capped.skipped.filter((item) => item.reason === 'not-reached').length, 2, 'the first is the anchor, the last two wait')
  assertMatch(capped.skipped.at(-1)!.message, new RegExp(`at most ${MAX_ALIGN_SCAN_CHECKS} checks`))
})

// ─── What it says ────────────────────────────────────────────────────────────

test('the result line says what was queued and what was not, and never that anything is aligned', () => {
  const target = (name: string) => ({ scanId: name, name, referenceScanIds: ['a'] })
  const skipped: AlignScanSkip[] = [
    { scanId: 'a', name: 'A', reason: 'first-in-area', message: '' },
    { scanId: 'u', name: 'U', reason: 'not-calibrated', message: '' },
    { scanId: 'v', name: 'V', reason: 'not-calibrated', message: '' },
  ]
  assertEquals(
    alignScanResultText([target('Kitchen 2')], skipped),
    'Queued an alignment check for 1 scan ("Kitchen 2"). Each proposes a move against its best neighbour, and nothing moves ' +
      'until you apply it in the editor. Not checked: 1 first in its area (the others are checked against it); 2 without a Place calibration.',
  )
  assertMatch(alignScanResultText([target('B'), target('C')], []), /^Queued alignment checks for 2 scans \("B" and "C"\)\. /)
  assertMatch(alignScanResultText(['B', 'C', 'D'].map(target), []), /\("B", "C" and "D"\)/)
  assertMatch(alignScanResultText(['B', 'C', 'D', 'E', 'F'].map(target), []), /for 5 scans \("B", "C", "D" and 2 more\)/)
  assertEquals(alignScanResultText([], skipped.slice(0, 1)), 'Alignment check skipped: no scan needs a new check. Not checked: 1 first in its area (the others are checked against it).')
  for (const text of [alignScanResultText([target('B')], skipped), alignScanResultText([], skipped)]) {
    assert(!/\baligned\b/i.test(text), text)
  }
})

// ─── The job ─────────────────────────────────────────────────────────────────

interface Harness {
  host: AlignScanHost
  world: WorldProject
  events: string[]
  created: WorldJob[]
}

/** A world in memory with main.ts's job plumbing played by plain functions, which log what they did and in what order. */
function harness(scans: ScanManifest[], extra: Partial<WorldProject> = {}): Harness {
  const align: WorldJob = {
    jobId: 'job-align',
    worldId: 'world-1',
    type: 'align-scan',
    status: 'processing',
    capabilities: [],
    progress: 0.35,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
  }
  const world = { worldId: 'world-1', scans, editPatches: [], jobs: [align], ...extra } as unknown as WorldProject
  const events: string[] = []
  const created: WorldJob[] = []
  let n = 0
  const host: AlignScanHost = {
    async commit(_slug, jobId, mutate) {
      const job = world.jobs.find((candidate) => candidate.jobId === jobId)
      if (!job) return null
      const out = mutate(job, world)
      events.push('commit')
      return out
    },
    async fail(_slug, jobId, reason) {
      const job = world.jobs.find((candidate) => candidate.jobId === jobId)!
      job.status = 'failed'
      job.error = reason
      events.push(`fail:${reason}`)
    },
    create(into, type, scanId, payload) {
      const job: WorldJob = {
        jobId: `job-check-${++n}`, worldId: into.worldId, type, status: 'queued', scanId, payload, capabilities: [],
        createdAt: '2026-11-20T10:00:01.000Z', updatedAt: '2026-11-20T10:00:01.000Z',
      }
      into.jobs.unshift(job)
      created.push(job)
      events.push(`create:${scanId}`)
      return job
    },
    async enqueue(_slug, jobId) {
      events.push(`enqueue:${jobId}`)
    },
    now: () => '2026-11-20T10:00:02.000Z',
  }
  return { host, world, events, created }
}

const alignJob = (world: WorldProject) => world.jobs.find((job) => job.jobId === 'job-align')!

test('the job queues one place-register check per scan, hands them to the pump after the write, and moves nothing', async () => {
  const scans = [scan('a', 100), scan('b', 200, { localToWorld: shifted(1) }), scan('c', 300, { calibrationMethod: undefined })]
  const { host, world, events, created } = harness(scans)
  const before = structuredClone(world.scans)
  await runAlignScanJob(host, 'place', 'job-align')

  const job = alignJob(world)
  assertEquals(job.status, 'completed', job.error)
  assertEquals(job.progress, 1)
  assertEquals(created.map((check) => [check.type, check.scanId]), [['place-register', 'b']])
  assertEquals(created[0]!.payload, { source: 'align-scan', alignJobId: 'job-align', referenceScanIds: ['a'] })
  assertEquals(events, ['create:b', 'commit', 'enqueue:job-check-1'], 'created in the write that completes the job, queued after it')

  const plan = planAlignScan({ ...world, jobs: [] })
  assertEquals(job.result, alignScanResultText(plan.checks, plan.skipped))
  const artifact = job.artifacts![0]!
  assertEquals(artifact.type, ALIGN_SCAN_PLAN_ARTIFACT)
  const checks = artifact.metadata!['checks'] as AlignScanCheck[]
  assertEquals(checks.map((item) => [item.scanId, item.jobId]), [['b', 'job-check-1']])
  assertEquals(reasons(artifact.metadata!['skipped'] as AlignScanSkip[]), { a: 'first-in-area', c: 'not-calibrated' })

  assertEquals(world.scans, before, 'no scan moved and no status changed: a check proposes, a person applies')
  assertEquals(jobOutcome(job).outcome, 'completed', 'and it is no longer read as a no-op')
})

test('with nothing to check the job is a skip, which the capture review reads as one', async () => {
  const { host, world, events } = harness([scan('a', 100), scan('b', 200, { calibrationMethod: undefined })])
  await runAlignScanJob(host, 'place', 'job-align')
  const job = alignJob(world)
  assertEquals(job.status, 'completed')
  assertEquals(job.artifacts![0]!.type, ALIGN_SCAN_SKIP_ARTIFACT)
  assertMatch(job.result!, /^Alignment check skipped: no scan needs a new check\./)
  assertEquals(jobOutcome(job), { outcome: 'skipped', skipReason: 'no scan needs a new check' })
  assertEquals(events, ['commit'], 'nothing created, nothing queued')
})

test('with fewer than two scans the job fails with the sentence the placeholder used', async () => {
  const { host, world, events } = harness([scan('a', 100)])
  await runAlignScanJob(host, 'place', 'job-align')
  const job = alignJob(world)
  assertEquals(job.status, 'failed')
  assertEquals(job.error, ALIGN_SCAN_NEEDS_TWO_SCANS)
  assertEquals(job.result, ALIGN_SCAN_NEEDS_TWO_SCANS)
  assertEquals(events, ['commit'])
})

test('a job stopped before it starts, or whose write fails, is failed with the reason, and queues nothing', async () => {
  const stopped = harness([scan('a', 100), scan('b', 200)])
  stopped.host.stopIfOverdue = () => {
    throw new Error('Stopped after it ran past its time limit.')
  }
  await runAlignScanJob(stopped.host, 'place', 'job-align')
  assertEquals(stopped.events, ['fail:Stopped after it ran past its time limit.'])

  const broken = harness([scan('a', 100), scan('b', 200)])
  broken.host.commit = async () => {
    throw new Error('disk full')
  }
  await runAlignScanJob(broken.host, 'place', 'job-align')
  assertEquals(broken.events, ['fail:disk full'], 'the write never happened, so nothing reached the pump')
})
