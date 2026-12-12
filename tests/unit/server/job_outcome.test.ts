/**
 * What a settled job came to: the rule that says a completed job did nothing (server/world/job_outcome.ts).
 *
 * The route that stores it is tests/unit/server/job_outcome_route.test.ts.
 *
 * Run: node --test tests/unit/server/job_outcome.test.ts
 */
import { assertEquals, assertFalse } from './assert.ts'

import { isSkipArtifact, jobOutcomeOf, stampJobOutcome } from '../../../server/world/job_outcome.ts'
import { jobSkip } from '../../../src/shared/capture-review.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { test } from 'node:test'

function job(over: Partial<WorldJob> = {}): WorldJob {
  return {
    jobId: 'job-1',
    worldId: 'default',
    type: 'splat-detect',
    status: 'completed',
    capabilities: [],
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...over,
  }
}

const skipArtifact = { type: 'splat-detect-skip', label: 'Splat detect skipped', metadata: { skippedReason: 'splat-analyzer python not found' } }

test('a completed job with a skip artifact is skipped, by type or by recorded reason', () => {
  assertEquals(jobOutcomeOf(job({ artifacts: [skipArtifact] })), 'skipped')
  // The type alone: several runners write `skippedReason: null` when the tool gave none.
  assertEquals(jobOutcomeOf(job({ artifacts: [{ type: 'colmap-poses-skip', label: 'x', metadata: { skippedReason: null } }] })), 'skipped')
  // The reason alone, on an artifact whose type does not say it.
  assertEquals(jobOutcomeOf(job({ artifacts: [{ type: 'report', label: 'x', metadata: { skippedReason: 'no GPU' } }] })), 'skipped')
})

test('a job that did its work, failed, or has not finished is not skipped', () => {
  assertEquals(jobOutcomeOf(job({ artifacts: [{ type: 'splat-detect', label: 'x', metadata: { count: 3 } }] })), undefined)
  assertEquals(jobOutcomeOf(job()), undefined, 'no artifacts')
  assertEquals(jobOutcomeOf(job({ artifacts: undefined })), undefined)
  for (const status of ['queued', 'processing', 'failed'] as const) {
    assertEquals(jobOutcomeOf(job({ status, artifacts: [skipArtifact] })), undefined, status)
  }
  // An empty reason is no reason.
  assertEquals(jobOutcomeOf(job({ artifacts: [{ type: 'report', label: 'x', metadata: { skippedReason: '' } }] })), undefined)
})

test('the words of the result do not decide it', () => {
  // A result is free text: "3 skipped: duplicates" is a job that ran. The shared reader's wording fallback is for jobs
  // written before there was a marker to read.
  assertEquals(jobOutcomeOf(job({ result: 'Ingested 12 frames; 3 skipped: duplicates', artifacts: [{ type: 'ingest', label: 'x' }] })), undefined)
})

test('isSkipArtifact tolerates what a hand-edited world can hold', () => {
  assertFalse(isSkipArtifact(undefined))
  assertFalse(isSkipArtifact(null))
  assertFalse(isSkipArtifact({ label: 'no type' } as never))
  assertFalse(isSkipArtifact({ type: 7, label: 'x' } as never))
  assertFalse(isSkipArtifact({ type: 'splat', label: 'x', metadata: { skippedReason: 7 } }))
})

test('stampJobOutcome sets it, clears it, and may run on every write', () => {
  const skipped = job({ artifacts: [skipArtifact] })
  stampJobOutcome(skipped)
  stampJobOutcome(skipped)
  assertEquals(skipped.outcome, 'skipped')

  // The job is written again without the artifact (a rewrite, a requeue): the outcome goes with its reason.
  skipped.artifacts = []
  stampJobOutcome(skipped)
  assertFalse('outcome' in skipped, 'the key is removed, not left undefined')

  const requeued = job({ status: 'queued', outcome: 'skipped', artifacts: [skipArtifact] })
  stampJobOutcome(requeued)
  assertFalse('outcome' in requeued)

  const plain = job({ artifacts: [{ type: 'splat', label: 'x' }] })
  stampJobOutcome(plain)
  assertFalse('outcome' in plain)
})

test('it names the same jobs the shared reader names, for every way a runner marks a skip', () => {
  // src/shared/capture-review.ts derives a skip from the artifacts (and, for older jobs, the words). Where a job carries
  // a marker the two must agree, or the editor and the API would say different things about one job.
  const marked = [
    job({ artifacts: [skipArtifact] }),
    job({ type: 'colmap-poses', artifacts: [{ type: 'colmap-poses-skip', label: 'x', metadata: { skippedReason: null } }] }),
    job({ type: 'floor-plan', result: 'Floor plan skipped: no point cloud', artifacts: [{ type: 'floor-plan-skip', label: 'x' }] }),
  ]
  for (const entry of marked) {
    assertEquals(jobOutcomeOf(entry) === 'skipped', jobSkip(entry as never) !== null, entry.type)
  }
  const worked = job({ artifacts: [{ type: 'splat', label: 'x' }], result: 'Splat trained' })
  assertEquals(jobOutcomeOf(worked) === 'skipped', jobSkip(worked as never) !== null)
})
