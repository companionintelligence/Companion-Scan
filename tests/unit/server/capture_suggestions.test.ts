/**
 * The proposals of src/shared/capture-suggestions.ts and its per-job-type table. The module calls nothing: what these
 * hold it to is which types may be proposed, which send data off the server, and that a skip is not a success.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { reviewCapture, type CaptureReviewInput, type ReviewJob } from '../../../src/shared/capture-review.ts'
import { jobOutcome, suggestNextActions, WORLD_JOB_ASSIST, type CaptureSuggestions } from '../../../src/shared/capture-suggestions.ts'
import { PLACEHOLDER_JOB_TYPES } from '../../../src/shared/placeholder-jobs.ts'
import type { WorldJobType } from '../../../src/world/types.ts'
import { jobNeedsCredential, WORLD_JOB_RULES } from '../../../server/world/job_request.ts'
import { BAD_COLMAP, BAD_LINGBOT, GOOD_COLMAP, GOOD_LINGBOT, GOOD_SPLAT, GOOD_SUMMARY, splatManifest } from './capture_review_fixtures.ts'

const ALL_TYPES = Object.keys(WORLD_JOB_RULES) as WorldJobType[]
const read = (value: unknown) => ({ state: 'read' as const, value })
const missing = { state: 'missing' as const }

const GOOD: CaptureReviewInput = {
  qualitySummary: read(GOOD_SUMMARY),
  colmap: read(GOOD_COLMAP),
  lingbot: read(GOOD_LINGBOT),
  splat: read(GOOD_SPLAT),
  scale: { scaleKind: 'metric' },
  keyframes: { state: 'present', sessionId: 'sess-1', count: 12 },
  jobs: { jobs: [], complete: true },
}

const job = (type: WorldJobType, status: ReviewJob['status'], extra: Partial<ReviewJob> = {}): ReviewJob =>
  ({ jobId: `job-${type}`, type, status, createdAt: '2026-11-20T10:00:00.000Z', ...extra })

function next(input: Partial<CaptureReviewInput> = {}, captureKind: 'room' | 'person' = 'room'): CaptureSuggestions {
  const jobs = input.jobs ?? GOOD.jobs
  return suggestNextActions({ review: reviewCapture({ ...GOOD, ...input }), jobs: jobs.jobs, captureKind })
}

const named = (out: CaptureSuggestions) => out.suggestions.map((item) => item.jobType ?? item.action)
const unmet = (out: CaptureSuggestions, name: string) =>
  out.suggestions.find((item) => (item.jobType ?? item.action) === name)!.unmetPreconditions.map((item) => item.code)

test('the table speaks for every job type', () => {
  assertEquals(Object.keys(WORLD_JOB_ASSIST).sort(), [...ALL_TYPES].sort())
  for (const type of PLACEHOLDER_JOB_TYPES) assertEquals(WORLD_JOB_ASSIST[type].proposable, false, type)
  assertEquals(WORLD_JOB_ASSIST['keyframe-purge'].proposable, false)
  for (const type of ALL_TYPES) assert(WORLD_JOB_ASSIST[type].dataDestination.length > 0, type)
})

test('the table names every job that sends data off the server, person-4d-reconstruct among them', () => {
  assertEquals(
    ALL_TYPES.filter((type) => WORLD_JOB_ASSIST[type].sendsDataOffServer !== 'no').sort(),
    ['memory-push', 'person-4d-reconstruct', 'thing-interactive-asset'],
  )
  // jobNeedsCredential is not an off-box test: it does not name the person clip. What it names that sends data is here.
  assertEquals(jobNeedsCredential('person-4d-reconstruct', undefined), false)
  for (const type of ALL_TYPES) {
    if (jobNeedsCredential(type, undefined)) assertEquals(WORLD_JOB_ASSIST[type].sendsDataOffServer, 'yes', type)
  }
})

test('a skip and a placeholder read completed and are neither', () => {
  assertEquals(jobOutcome(job('panoptic-scan', 'completed', { result: 'Panoptic scan skipped: no venv' })), { outcome: 'skipped', skipReason: 'no venv' })
  assertEquals(jobOutcome(job('floor-plan', 'completed', { artifacts: [{ type: 'floor-plan-skip', label: 'x', metadata: { skippedReason: 'no cloud' } }] })), { outcome: 'skipped', skipReason: 'no cloud' })
  assertEquals(jobOutcome(job('merge-points', 'completed', { result: 'No-op: no points were merged.' })), { outcome: 'no-op' })
  assertEquals(jobOutcome(job('export-world', 'completed', { result: 'World export written.' })), { outcome: 'completed' })
  assertEquals(jobOutcome(job('splat-train', 'failed')), { outcome: 'failed' })
  assertEquals(jobOutcome(job('splat-train', 'processing')), { outcome: 'processing' })
})

test('a clean capture proposes nothing', () => {
  assertEquals(next(), { schemaVersion: 1, proposalsOnly: true, suggestions: [], alreadyPending: [] })
})

test('a capture judged unusable is answered by a rescan, not by the same run again', () => {
  const out = next({
    colmap: read(BAD_COLMAP),
    lingbot: read(BAD_LINGBOT),
    jobs: { complete: true, jobs: [job('lingbot-map-reconstruct', 'failed', { error: 'degenerate' }), job('colmap-poses', 'completed', { result: 'ok' })] },
  })
  assertEquals(named(out), ['rescan'])
  assertEquals(out.suggestions[0]!.priority, 'recommended')
  for (const code of ['colmap-low-registration', 'lingbot-too-few-points']) assert(out.suggestions[0]!.reasonCodes.includes(code), code)
})

test('runs that never happened are optional, and say what they lack', () => {
  const out = next({ colmap: missing, lingbot: missing, splat: missing, keyframes: { state: 'present', sessionId: 's', count: 0 } })
  assertEquals(named(out), ['rescan', 'colmap-poses', 'lingbot-map-reconstruct', 'splat-train'])
  assertEquals(out.suggestions.slice(1).map((item) => item.priority), ['optional', 'optional', 'optional'])
  assertEquals(unmet(out, 'colmap-poses'), ['no-keyframes'])
  assertEquals(unmet(next({ colmap: missing, keyframes: { state: 'no-session' } }), 'colmap-poses'), ['keyframes-unknown'])
  assertEquals(unmet(next({ colmap: missing, keyframes: { state: 'session-missing', sessionId: 's' } }), 'colmap-poses'), ['keyframes-missing'])
})

test('a trainer fault is answered by training again', () => {
  const out = next({ splat: read(splatManifest(['truncated-ply'])) })
  assertEquals(named(out), ['splat-train'])
  assertEquals([out.suggestions[0]!.priority, out.suggestions[0]!.reasonCodes, unmet(out, 'splat-train')], ['recommended', ['splat-truncated-ply'], []])
})

test('a skipped job asks for setup, and an off-box one says so', () => {
  const out = next({ jobs: { complete: true, jobs: [
    job('person-4d-reconstruct', 'completed', { result: '4D reconstruction skipped: FDANYONE_HOST unset' }),
    job('memory-push', 'failed', { error: 'refused' }),
  ] } })
  assertEquals(named(out), ['memory-push', 'person-4d-reconstruct'])
  assertEquals(out.suggestions.map((item) => [item.sendsDataOffServer, item.occupiesJobSlot]), [['yes', true], ['yes', true]])
  assertEquals(unmet(out, 'memory-push'), ['recorded-failure-not-fixed'])
  assertEquals(unmet(out, 'person-4d-reconstruct'), ['not-a-person-capture', 'setup-required'])
})

test('a placeholder or a purge is never proposed, however it ended', () => {
  const out = next({ jobs: { complete: true, jobs: [job('semantic-pass', 'failed'), job('keyframe-purge', 'failed')] } })
  assertEquals(out.suggestions, [])
})

test('a job already waiting or running is not proposed again', () => {
  const out = next({ colmap: missing, jobs: { complete: true, jobs: [job('colmap-poses', 'queued')] } })
  assertEquals(out.suggestions, [])
  assertEquals(out.alreadyPending, [{ jobId: 'job-colmap-poses', type: 'colmap-poses', status: 'queued' }])
})

test('a clip of a person is proposed the 4D reconstruction and no room work', () => {
  const clip = { qualitySummary: missing, colmap: missing, lingbot: missing, splat: missing, scale: {}, keyframes: { state: 'present' as const, sessionId: 's', count: 0, origin: { captureKind: 'person' } } }
  const out = next(clip, 'person')
  assertEquals(named(out), ['person-4d-reconstruct'])
  assertEquals([out.suggestions[0]!.sendsDataOffServer, unmet(out, 'person-4d-reconstruct')], ['yes', []])
  // Once it has run, it is not proposed on that ground again.
  assertEquals(next({ ...clip, jobs: { complete: true, jobs: [job('person-4d-reconstruct', 'completed', { result: 'done' })] } }, 'person').suggestions, [])
})
