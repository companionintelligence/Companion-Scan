/**
 * The capture review itself (src/shared/capture-review.ts): what it says of recorded evidence, and that evidence which
 * is not there is said to be unavailable and never read as a pass.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import type { ColmapQualityReason } from '../../../server/colmap/colmap_poses.ts'
import type { LingBotQualityReason } from '../../../server/lingbot-map/lingbot_map.ts'
import type { SplatQualityReason } from '../../../server/splat/splat_quality.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import {
  latestSettledJobs,
  type CaptureReview,
  type CaptureReviewInput,
  jobSkip,
  reviewCapture,
  type ReviewJob,
  type ReviewSource,
} from '../../../src/shared/capture-review.ts'
import {
  BAD_COLMAP,
  BAD_LINGBOT,
  colmapManifest,
  GOOD_COLMAP,
  GOOD_LINGBOT,
  GOOD_SPLAT,
  GOOD_SUMMARY,
  splatManifest,
} from './capture_review_fixtures.ts'

const read = (value: unknown): ReviewSource => ({ state: 'read', value })
const MISSING: ReviewSource = { state: 'missing' }
const UNREADABLE: ReviewSource = { state: 'unreadable' }

function clean(overrides: Partial<CaptureReviewInput> = {}): CaptureReviewInput {
  return {
    qualitySummary: read(GOOD_SUMMARY),
    colmap: read(GOOD_COLMAP),
    lingbot: read(GOOD_LINGBOT),
    splat: read(GOOD_SPLAT),
    scale: { scaleKind: 'metric', scaleMode: 'webxr-metric' },
    keyframes: { state: 'present', sessionId: 'sess-a', count: 3 },
    keyframeConsent: 'granted',
    jobs: { jobs: [], complete: true },
    ...overrides,
  }
}

const codes = (review: CaptureReview) => review.findings.map((finding) => finding.code)

function only(review: CaptureReview, code: string) {
  assertEquals(codes(review), [code])
  return review.findings[0]!
}

function job(overrides: Partial<ReviewJob>): ReviewJob {
  return { jobId: 'job-1', type: 'splat-train', status: 'completed', createdAt: '2026-11-20T10:00:00.000Z', ...overrides }
}

test('a clean scan has no findings, and says what it holds', () => {
  const review = reviewCapture(clean())
  assertEquals(review, { schemaVersion: 1, scale: 'metric', keyframeCount: 3, keyframeConsent: 'granted', findings: [] })
})

test('with nothing recorded, every source is unavailable and none passes', () => {
  const review = reviewCapture({
    qualitySummary: MISSING,
    colmap: MISSING,
    lingbot: MISSING,
    splat: MISSING,
    scale: {},
    keyframes: { state: 'no-session' },
    jobs: { jobs: [], complete: true },
  })
  assertEquals(codes(review), [
    'quality-summary-unavailable',
    'scale-unknown',
    'keyframes-unavailable',
    'keyframe-consent-unavailable',
    'colmap-verdict-unavailable',
    'lingbot-verdict-unavailable',
    'splat-verdict-unavailable',
  ])
  assert(review.findings.every((finding) => finding.severity === 'unavailable' && finding.suggestion.length > 0))
  assertEquals([review.scale, review.keyframeCount, review.keyframeConsent], ['unknown', null, 'unknown'])
})

test('evidence that is there and cannot be read is unavailable', () => {
  const review = reviewCapture(clean({
    qualitySummary: UNREADABLE,
    colmap: UNREADABLE,
    lingbot: read(null),
    splat: read([1]),
    keyframes: { state: 'unreadable', sessionId: 'sess-a' },
    jobs: { jobs: [], complete: false },
  }))
  assertEquals(codes(review), [
    'quality-summary-unavailable',
    'keyframes-unavailable',
    'colmap-verdict-unavailable',
    'lingbot-verdict-unavailable',
    'splat-verdict-unavailable',
    'job-history-unavailable',
  ])
  assert(review.findings.every((finding) => finding.severity === 'unavailable'))
  assert(review.findings.every((finding) => finding.evidence['reason'] === 'unreadable'))
})

test('the scanner\'s verdict is passed on with its sentences, metrics and any guidance codes', () => {
  const recommendations = ['Scan the north wall again.', 'Turn on more light.']
  const bad = only(reviewCapture(clean({
    qualitySummary: read({ ...GOOD_SUMMARY, status: 'needs-rescan', coverageScore: 0.1, trackingLost: true, recommendations, guidanceCodes: ['low-light', 7, ''] }),
  })), 'quality-needs-rescan')
  assertEquals(bad.severity, 'error')
  assertEquals(bad.suggestion, recommendations.join(' '))
  assertEquals([bad.evidence['coverageScore'], bad.evidence['trackingLost'], bad.evidence['guidanceCodes']], [0.1, true, ['low-light']])

  const review = only(reviewCapture(clean({ qualitySummary: read({ status: 'needs-review', recommendations: [] }) })), 'quality-needs-review')
  assertEquals(review.severity, 'warning')
  assert(!('guidanceCodes' in review.evidence), 'absent codes are not invented')
  assert(!('coverageScore' in review.evidence), 'absent metrics are not defaulted')

  const advised = only(reviewCapture(clean({ qualitySummary: read({ ...GOOD_SUMMARY, recommendations: ['Fine, but dim.'] }) })), 'quality-recommendations')
  assertEquals(advised.severity, 'info')

  for (const status of [undefined, 'great']) {
    const unknown = only(reviewCapture(clean({ qualitySummary: read({ coverageScore: 1, status }) })), 'quality-summary-unavailable')
    assertEquals(unknown.evidence['reason'], 'no-status')
  }
})

test('scale is the ScaleKind as recorded, or unknown', () => {
  for (const [scaleKind, code, severity] of [
    ['estimated-metric', 'scale-estimated-metric', 'info'],
    ['arbitrary', 'scale-arbitrary', 'warning'],
    ['meters', 'scale-unknown', 'unavailable'],
  ] as const) {
    const review = reviewCapture(clean({ scale: { scaleKind } }))
    assertEquals(only(review, code).severity, severity)
    assertEquals(review.scale, severity === 'unavailable' ? 'unknown' : scaleKind)
  }
  // A mode without a kind is not turned into one here.
  assertEquals(reviewCapture(clean({ scale: { scaleMode: 'webxr-metric' } })).scale, 'unknown')
})

test('camera frames: none sent, and a session that is gone', () => {
  assertEquals(only(reviewCapture(clean({ keyframes: { state: 'present', sessionId: 'sess-a', count: 0 } })), 'keyframes-none').severity, 'warning')
  const gone = reviewCapture(clean({ keyframes: { state: 'session-missing', sessionId: 'sess-a', recordedCount: 40 } }))
  assertEquals(only(gone, 'keyframes-session-missing').evidence, { sessionId: 'sess-a', recordedCount: 40 })
  assertEquals(gone.keyframeCount, null, 'a count recorded once is not a count of frames held')
})

test('a session with no frames is told to use the scanner switch only when it was a live scan', () => {
  const none = (origin: Extract<CaptureReviewInput['keyframes'], { state: 'present' }>['origin']) =>
    only(reviewCapture(clean({ keyframes: { state: 'present', sessionId: 'sess-a', count: 0, origin } })), 'keyframes-none')
  assert(none({}).suggestion.includes('Send camera frames'))

  const person = none({ captureKind: 'person', thumbnailsUnavailable: true })
  assertEquals([person.severity, person.evidence['captureKind'], person.evidence['thumbnailsUnavailable']], ['info', 'person', true])
  for (const origin of [{ captureKind: 'person' }, { source: 'video-ingest' }, { source: 'photo-ingest' }, { recordUnreadable: true }]) {
    assert(!none(origin).suggestion.includes('Send camera frames'), JSON.stringify(origin))
  }
})

test('a scale that could not be read is unavailable for that reason, and one that was read stands', () => {
  const lost = only(reviewCapture(clean({ scale: { unreadable: true } })), 'scale-unknown')
  assertEquals([lost.severity, lost.evidence['reason']], ['unavailable', 'unreadable'])
  assertEquals(codes(reviewCapture(clean({ scale: { scaleKind: 'metric', unreadable: true } }))), [])
  // With every file read, the sentence claims no more than the calibration.
  const silent = only(reviewCapture(clean({ scale: {} })), 'scale-unknown')
  assert(silent.suggestion.startsWith('No calibration of this scan records a unit'), silent.suggestion)
})

test('an interactive asset of one Thing does not answer for another', () => {
  const asset = (jobId: string, hour: number, payload: Record<string, unknown>, status: ReviewJob['status'] = 'completed') =>
    job({ jobId, type: 'thing-interactive-asset', createdAt: `2026-11-20T${hour}:00:00.000Z`, payload, status })
  const jobs = (...list: ReviewJob[]) => reviewCapture(clean({ jobs: { jobs: list, complete: true } }))

  const failedA = asset('a-failed', 10, { thingId: 'thing-a', keyframe: 'kf-00001.jpg' }, 'failed')
  const doneB = asset('b-done', 11, { thingId: 'thing-b', keyframe: 'kf-00001.jpg' })
  const finding = only(jobs(failedA, doneB), 'job-failed')
  assertEquals([finding.evidence['jobId'], finding.evidence['thingId'], finding.evidence['keyframe']], ['a-failed', 'thing-a', 'kf-00001.jpg'])
  // Another keyframe of the same Thing puts it right.
  assertEquals(codes(jobs(failedA, asset('a-done', 12, { thingId: 'thing-a', keyframe: 'kf-00002.jpg' }))), [])

  // A request that names no Thing is told apart by its keyframe.
  const failedKeyframe = asset('k-failed', 10, { keyframe: 'kf-00003.jpg' }, 'failed')
  only(jobs(failedKeyframe, asset('k-other', 11, { keyframe: 'kf-00004.jpg' })), 'job-failed')
  assertEquals(codes(jobs(failedKeyframe, asset('k-same', 11, { keyframe: 'kf-00003.jpg' }))), [])
})

test('withdrawal state is what the device says, and unavailable when no device said', () => {
  assertEquals(only(reviewCapture(clean({ keyframeConsent: 'withdrawn' })), 'keyframe-consent-withdrawn').severity, 'info')
  assertEquals(only(reviewCapture(clean({ keyframeConsent: 'unset' })), 'keyframe-consent-not-given').severity, 'info')
  assertEquals(only(reviewCapture(clean({ keyframeConsent: undefined })), 'keyframe-consent-unavailable').severity, 'unavailable')
})

// A reason added to a producer's union stops these tables compiling, so the review cannot fall behind it silently.
const COLMAP_CODES: Record<ColmapQualityReason, string> = {
  'low-registration-ratio': 'colmap-low-registration',
  'too-few-points': 'colmap-too-few-points',
  'no-station-baseline': 'colmap-no-station-baseline',
  'tracking-path-mismatch': 'colmap-tracking-path-mismatch',
}
const LINGBOT_CODES: Record<LingBotQualityReason, string> = {
  'too-few-points': 'lingbot-too-few-points',
  'collapsed-extent': 'lingbot-collapsed-extent',
}
const SPLAT_CODES: Record<SplatQualityReason, string> = {
  'no-gaussians': 'splat-no-gaussians',
  'too-few-gaussians': 'splat-too-few-gaussians',
  'truncated-ply': 'splat-truncated-ply',
  'sprawls-beyond-seed': 'splat-sprawls-beyond-seed',
  'mass-outside-seed': 'splat-mass-outside-seed',
  'implausible-room-size': 'splat-implausible-room-size',
  'degenerate-poses': 'splat-degenerate-poses',
}

test('every reason a quality verdict can carry is its own error finding', () => {
  const stages = [
    ['colmap', COLMAP_CODES],
    ['lingbot', LINGBOT_CODES],
    ['splat', SPLAT_CODES],
  ] as const
  for (const [stage, table] of stages) {
    for (const [reason, code] of Object.entries(table)) {
      const manifest = { status: 'ok', quality: { degenerate: true, status: 'needs-rescan', reasons: [reason] } }
      const finding = only(reviewCapture(clean({ [stage]: read(manifest) })), code)
      assertEquals(finding.severity, 'error', code)
      assertEquals(finding.evidence['reasons'], [reason])
      assert(finding.suggestion.length > 0)
    }
  }
})

test('a thin COLMAP solve names both reasons with the registration ratio it measured', () => {
  const review = reviewCapture(clean({ colmap: read(BAD_COLMAP) }))
  assertEquals(codes(review), ['colmap-low-registration', 'colmap-too-few-points'])
  const evidence = review.findings[0]!.evidence
  assertEquals([evidence['registrationRatio'], evidence['registeredImages'], evidence['frameCount'], evidence['degenerate']], [0.176, 3, 17, true])
})

test('a station capture with no baseline is its own finding', () => {
  const manifest = colmapManifest({ registeredImages: 12, frameCount: 12, pointCount: 4410 })
  manifest.quality = { ...manifest.quality, degenerate: true, status: 'needs-rescan', reasons: ['no-station-baseline'] }
  only(reviewCapture(clean({ colmap: read(manifest) })), 'colmap-no-station-baseline')
})

test('a degenerate LingBot cloud is judged by its verdict, not only by the error envelope', () => {
  const review = reviewCapture(clean({ lingbot: read(BAD_LINGBOT) }))
  assertEquals(codes(review), ['lingbot-too-few-points', 'lingbot-collapsed-extent'])
  assertEquals(review.findings[0]!.evidence['verdict'], 'needs-rescan')
  // needs-rescan with no reason it knows still says the result is unusable.
  const unknownReason = { status: 'ok', quality: { degenerate: true, status: 'needs-rescan', reasons: ['something-new'] } }
  assertEquals(only(reviewCapture(clean({ lingbot: read(unknownReason) })), 'lingbot-degenerate').severity, 'error')
  only(reviewCapture(clean({ splat: read(splatManifest(['not-a-known-reason'])) })), 'splat-degenerate')
  only(reviewCapture(clean({ splat: read(splatManifest(['constructor'])) })), 'splat-degenerate')
})

test('a run that failed, was skipped, or carries no verdict is never a pass', () => {
  const failed = only(reviewCapture(clean({ colmap: read({ status: 'error', error: 'mapper crashed' }) })), 'colmap-failed')
  assertEquals([failed.severity, failed.evidence['error']], ['error', 'mapper crashed'])

  const skipped = only(reviewCapture(clean({ splat: read({ status: 'skipped', skippedReason: 'no trainer', remediation: 'Install Brush.' }) })), 'splat-verdict-unavailable')
  assertEquals([skipped.severity, skipped.evidence['reason'], skipped.evidence['skippedReason'], skipped.suggestion], ['unavailable', 'skipped', 'no trainer', 'Install Brush.'])

  for (const manifest of [
    { status: 'ok', registeredImages: 32, frameCount: 32 },
    { status: 'ok', qualityError: 'unreadable PLY' },
    { status: 'ok', quality: {} },
    { quality: { degenerate: false, status: 'ready' } },
  ]) {
    const finding = only(reviewCapture(clean({ lingbot: read(manifest) })), 'lingbot-verdict-unavailable')
    assertEquals(finding.evidence['reason'], 'no-verdict', JSON.stringify(manifest))
  }

  const look = { status: 'ok', quality: { degenerate: false, status: 'needs-review', reasons: [] } }
  assertEquals(only(reviewCapture(clean({ colmap: read(look) })), 'colmap-needs-review').severity, 'warning')
})

test('a skipped job is read from its artifact or its result text, since no job status says it', () => {
  const marked = job({
    result: 'Splat train skipped: no trainer',
    artifacts: [{ type: 'splat-skip', label: 'Splat training skipped', metadata: { skippedReason: 'BRUSH_BIN is not set', remediation: 'Install Brush.' } }],
  })
  const finding = only(reviewCapture(clean({ jobs: { jobs: [marked], complete: true } })), 'job-skipped')
  assertEquals([finding.severity, finding.evidence['reason'], finding.evidence['type'], finding.suggestion], ['warning', 'BRUSH_BIN is not set', 'splat-train', 'Install Brush.'])

  assertEquals(jobSkip(job({ result: 'SenseNova depth skipped: runtime unavailable' })), { reason: 'runtime unavailable', remediation: null })
  assertEquals(jobSkip(job({ artifacts: [{ type: 'panoptic-skip', label: 'x', metadata: { reason: 'no GPU' } }] })), { reason: 'no GPU', remediation: null })
  assertEquals(jobSkip(job({ result: 'Splat training complete.', artifacts: [{ type: 'splat-ply', label: 'x' }] })), null)
  assertEquals(jobSkip(job({ result: 'Scan pushed to Companion Memory as a capture.scan event, without the GLB: it was skipped.' })), null)
  assertEquals(jobSkip(job({ status: 'failed', result: 'Splat train skipped: x' })), null)
})

test('every skip sentence server/main.ts writes is recognised from the text alone', async () => {
  const main = await fs.readFile(new URL('server/main.ts', REPO_ROOT), 'utf8')
  const templates = [...main.matchAll(/currentJob\.result = `([^`]*? skipped: )/g)].map((match) => match[1]!.replace(/\$\{[^}]+\}/g, 'x'))
  assert(templates.length >= 10, `found ${templates.length} skip sentences`)
  for (const template of templates) assert(jobSkip(job({ result: `${template}why` })) !== null, template)
})

test('only the latest settled job of a kind speaks, and a failed one is reported', () => {
  const at = (hour: number) => `2026-11-20T${hour}:00:00.000Z`
  const skip = job({ jobId: 'job-skip', createdAt: at(10), result: 'Splat train skipped: no trainer' })
  const success = job({ jobId: 'job-ok', createdAt: at(11), result: 'Splat training complete.' })
  assertEquals(codes(reviewCapture(clean({ jobs: { jobs: [skip, success], complete: true } }))), [])
  // A queued retry has no outcome yet, so the skip still stands.
  const queued = job({ jobId: 'job-queued', createdAt: at(12), status: 'queued' })
  only(reviewCapture(clean({ jobs: { jobs: [queued, skip], complete: true } })), 'job-skipped')

  const failed = job({ jobId: 'job-failed', createdAt: at(13), type: 'colmap-poses', status: 'failed', error: 'no keyframes' })
  const finding = only(reviewCapture(clean({ jobs: { jobs: [failed], complete: true } })), 'job-failed')
  assertEquals([finding.severity, finding.evidence['error']], ['error', 'no keyframes'])

  const tasks = ['depth', 'segment'].map((task) => job({ jobId: task, type: 'sensenova-vision', payload: { task }, result: `SenseNova ${task} skipped: no runtime` }))
  assertEquals(codes(reviewCapture(clean({ jobs: { jobs: tasks, complete: true } }))), ['job-skipped', 'job-skipped'])
  // No task named is the 'recon3d' task, so a later run of either puts the other right.
  const unnamed = job({ jobId: 'unnamed', createdAt: at(10), type: 'sensenova-vision', status: 'failed' })
  const rerun = job({ jobId: 'rerun', createdAt: at(11), type: 'sensenova-vision', payload: { task: 'recon3d' } })
  assertEquals(codes(reviewCapture(clean({ jobs: { jobs: [unnamed, rerun], complete: true } }))), [])
})

test('a failure that a later run put right is history, scan by scan', () => {
  const job = (jobId: string, scanId: string, status: 'completed' | 'failed' | 'queued', createdAt: string) =>
    ({ jobId, scanId, type: 'splat-train' as const, status, createdAt })
  const jobs = [
    job('1', 'a', 'failed', '2026-12-01T00:00:00Z'),
    job('2', 'b', 'failed', '2026-12-01T00:00:00Z'),
    job('3', 'a', 'completed', '2026-12-02T00:00:00Z'),
    job('4', 'b', 'queued', '2026-12-02T00:00:00Z'),
  ]
  assertEquals(latestSettledJobs(jobs, (each) => each.scanId).filter((each) => each.status === 'failed').map((each) => each.jobId), ['2'])
})
