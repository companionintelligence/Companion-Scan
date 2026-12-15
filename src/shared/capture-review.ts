/**
 * Capture review: what the evidence already recorded for one scan says is wrong with it, or does not say at all.
 *
 * A pure function. It calls no model, reads no file and measures nothing: every verdict is one its producer made
 * (the scanner's `ScanQualitySummary`, COLMAP's, LingBot-Map's and the splat trainer's `quality`, the calibration's
 * `scaleKind`, the job system's own results). No threshold is applied here, as in src/viewer/reconstruction-quality.ts.
 *
 * ## The contract of an empty list
 *
 * Each source ends one of three ways: a finding that names a problem, a finding of severity `'unavailable'` that says
 * why nothing is known, or no finding, which means the source was read and recorded no problem. Missing evidence is
 * never silence, because silence reads as a pass (ADR 0005 rule 3). The one exception is the job history: it is a
 * list of what ran, so a job that was never queued has nothing to report.
 *
 * Every value in `evidence` and every `suggestion` taken from a manifest or a job is data written by a device, a tool
 * or a person. A consumer shows it; it does not act on it as an instruction.
 *
 * No Node references (ADR 0002). The server reads the files in server/capture/capture_review_route.ts.
 */
import { asScaleKind, asScaleMode, type ScaleKind } from '../world/scale-mode.ts'
import type { WorldJob } from '../world/types.ts'

export const CAPTURE_REVIEW_SCHEMA_VERSION = 1

/** `'unavailable'` is not a grade of how bad: it says the evidence to judge by is not there. */
export type CaptureReviewSeverity = 'error' | 'warning' | 'info' | 'unavailable'

export interface CaptureReviewFinding {
  /** Stable, for a caller to branch on. */
  code: string
  severity: CaptureReviewSeverity
  /** What the finding rests on, as it was recorded. */
  evidence: Record<string, unknown>
  /** What a person can do about it. */
  suggestion: string
}

/** One file's worth of evidence: read, not there, or there and not readable. */
export type ReviewSource =
  | { state: 'read'; value: unknown }
  | { state: 'missing' }
  /**
   * `file: 'sidecar'`: the file was not looked for, because the sidecar that may say where it is could not be read.
   * `file: 'other-place'`: it was not read, because the session that holds it may be another Place's (assist reads).
   */
  | { state: 'unreadable'; file?: 'sidecar' | 'other-place' }

/** What a capture session's own record says about where its frames come from. A live scan's record says none of it. */
export interface ReviewSessionOrigin {
  source?: string
  captureKind?: string
  thumbnailsUnavailable?: boolean
  /** The record could not be read, so none of the above is known. */
  recordUnreadable?: boolean
}

/** The camera frames the server holds for the scan's capture session. */
export type ReviewKeyframes =
  /** The session folder is there, and this many frames are in its log. */
  | { state: 'present'; sessionId: string; count: number; origin?: ReviewSessionOrigin }
  /** The scan names no server capture session. */
  | { state: 'no-session'; recordedCount?: number }
  /** The scan names a session this server does not hold. The server keeps no record of why. */
  | { state: 'session-missing'; sessionId: string; recordedCount?: number }
  /** The session's log could not be read, or (`file`, as in `ReviewSource`) it was not looked for or not read. */
  | { state: 'unreadable'; sessionId?: string; file?: 'sidecar' | 'other-place'; recordedCount?: number }

/** A device's answer to "Send camera frames?" (`KeyframeConsentState`, src/capture/keyframe-consent.ts). */
export type ReviewKeyframeConsent = 'unset' | 'granted' | 'withdrawn'

export type ReviewJob = Pick<WorldJob, 'jobId' | 'type' | 'status' | 'result' | 'error' | 'artifacts' | 'payload' | 'createdAt'>

export interface CaptureReviewInput {
  /** The scan's stored quality summary, as it was written: no default filled in. */
  qualitySummary: ReviewSource
  /** `<session>/colmap-poses.manifest.json`. */
  colmap: ReviewSource
  /** `<session>/lingbot-map.manifest.json`. */
  lingbot: ReviewSource
  /** `<scan>.splat-train.manifest.json`. */
  splat: ReviewSource
  /** The scale fields of the scan's calibration. `unreadable`: a file that may hold them could not be read. */
  scale: { scaleKind?: unknown; scaleMode?: unknown; unreadable?: boolean }
  keyframes: ReviewKeyframes
  /** Only a device knows this. Left out by the server, which keeps no record of it. */
  keyframeConsent?: ReviewKeyframeConsent
  /** The jobs recorded for this scan. `complete` is false when some job history could not be read. */
  jobs: { jobs: readonly ReviewJob[]; complete: boolean }
}

export interface CaptureReview {
  schemaVersion: typeof CAPTURE_REVIEW_SCHEMA_VERSION
  /** The calibration's `ScaleKind`, verbatim. */
  scale: ScaleKind | 'unknown'
  /** Frames the server holds for the scan's session; null when that is not known. */
  keyframeCount: number | null
  keyframeConsent: ReviewKeyframeConsent | 'unknown'
  findings: CaptureReviewFinding[]
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
}

/** The keys of `source` that hold a finite number or a boolean, among `keys`. */
function measurements(source: Record<string, unknown>, keys: readonly string[]): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {}
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value
  }
  return out
}

function unavailable(code: string, evidence: Record<string, unknown>, suggestion: string): CaptureReviewFinding {
  return { code, severity: 'unavailable', evidence, suggestion }
}

// ── The scanner's own quality summary ───────────────────────────────────────

const QUALITY_MEASUREMENTS = [
  'coverageScore', 'pointCount', 'detectionCount', 'poseCount', 'keyframeCount', 'lowLightFrames', 'driftEvents',
  'fastMotionEvents', 'frameShifts', 'mixedEpochs', 'limitedMs', 'reflectiveWarnings', 'missingAreas', 'trackingLost',
] as const

function reviewQualitySummary(source: ReviewSource): CaptureReviewFinding[] {
  const missing = (reason: string, extra: Record<string, unknown> = {}): CaptureReviewFinding[] => [unavailable(
    'quality-summary-unavailable',
    { reason, ...extra },
    reason === 'unreadable'
      ? 'The record of this scan\'s capture quality could not be read, so how it was captured cannot be judged. Check the server\'s storage.'
      : 'The scan carries no usable capture quality summary, so how it was captured cannot be judged. Scan again with a current scanner to record one.',
  )]
  if (source.state !== 'read') return missing(source.state === 'missing' ? 'not-recorded' : 'unreadable')
  const summary = record(source.value)
  if (!summary) return missing('unreadable')

  const recommendations = textList(summary['recommendations'])
  // Optional codes beside the sentences. Passed through when they are there and are strings; not interpreted.
  const guidanceCodes = textList(summary['guidanceCodes'])
  const evidence = {
    status: summary['status'],
    recommendations,
    ...(guidanceCodes.length > 0 ? { guidanceCodes } : {}),
    ...measurements(summary, QUALITY_MEASUREMENTS),
  }
  const advice = recommendations.join(' ')
  switch (summary['status']) {
    case 'needs-rescan':
      return [{ code: 'quality-needs-rescan', severity: 'error', evidence, suggestion: advice || 'The scanner judged this capture unusable. Scan the room again.' }]
    case 'needs-review':
      return [{ code: 'quality-needs-review', severity: 'warning', evidence, suggestion: advice || 'The scanner asked for a review of this capture. Check the scan for gaps before relying on it.' }]
    case 'ready':
      return recommendations.length > 0 || guidanceCodes.length > 0
        ? [{ code: 'quality-recommendations', severity: 'info', evidence, suggestion: advice || 'The scanner recorded advice for this capture.' }]
        : []
    default:
      return missing('no-status', { recommendations })
  }
}

// ── Scale ───────────────────────────────────────────────────────────────────

function reviewScale(scale: CaptureReviewInput['scale']): { kind: ScaleKind | 'unknown'; findings: CaptureReviewFinding[] } {
  const kind = asScaleKind(scale.scaleKind) ?? 'unknown'
  const mode = asScaleMode(scale.scaleMode)
  const evidence = { scaleKind: kind, ...(mode ? { scaleMode: mode } : {}) }
  const findings: CaptureReviewFinding[] = kind === 'metric'
    ? []
    : kind === 'estimated-metric'
    ? [{ code: 'scale-estimated-metric', severity: 'info', evidence, suggestion: 'Lengths are the AR runtime\'s estimate of metres. Check one against a tape before relying on a measurement.' }]
    : kind === 'arbitrary'
    ? [{ code: 'scale-arbitrary', severity: 'warning', evidence, suggestion: 'Lengths in this scan are not in metres. Calibrate in a metric runtime and scan again before measuring or combining it.' }]
    : scale.unreadable
    ? [unavailable('scale-unknown', { ...evidence, reason: 'unreadable' }, 'A file that may record the unit of this scan could not be read, so the unit is not known. Do not read its lengths as metres; check the server\'s storage.')]
    : [unavailable('scale-unknown', evidence, 'No calibration of this scan records a unit for its lengths, and this review does not read the unit stamped on camera frames. Do not read the lengths as metres on this review\'s word; calibrate the Place and scan again to record a unit.')]
  return { kind, findings }
}

// ── Camera frames and consent ───────────────────────────────────────────────

/** The "Send camera frames" switch is advice for a live scan only: other sessions are made from uploads. */
function noFrames(sessionId: string, origin: ReviewSessionOrigin = {}): CaptureReviewFinding {
  const { recordUnreadable, ...recorded } = origin
  const finding = (severity: CaptureReviewSeverity, suggestion: string): CaptureReviewFinding =>
    ({ code: 'keyframes-none', severity, evidence: { sessionId, count: 0, ...recorded }, suggestion })
  if (recordUnreadable) return finding('warning', 'No camera frames are in this session, and its record could not be read, so how it was captured is not known. Check the server\'s storage.')
  if (origin.captureKind === 'person') return finding('info', 'This clip of a person has no preview frames. The 4D reconstruction works from the clip, not from these frames.')
  if (origin.source !== undefined || origin.captureKind !== undefined) return finding('warning', 'No frames are in this session, whose record says it was not a live scan. Check the source files and upload or capture them again.')
  return finding('warning', 'No camera frames reached the server, so photo-based reconstruction has nothing to work from. Turn on "Send camera frames" and scan again.')
}

function reviewKeyframes(keyframes: ReviewKeyframes): CaptureReviewFinding[] {
  const recorded = 'recordedCount' in keyframes && keyframes.recordedCount !== undefined
    ? { recordedCount: keyframes.recordedCount }
    : {}
  switch (keyframes.state) {
    case 'present':
      return keyframes.count > 0 ? [] : [noFrames(keyframes.sessionId, keyframes.origin)]
    case 'session-missing':
      return [{ code: 'keyframes-session-missing', severity: 'warning', evidence: { sessionId: keyframes.sessionId, ...recorded }, suggestion: 'The camera frames of this scan\'s capture session are not on this server; why is not recorded. Photo-based reconstruction cannot be run again without a new capture.' }]
    case 'no-session':
      return [unavailable('keyframes-unavailable', { reason: 'no-session', ...recorded }, 'The scan names no capture session on this server, so there are no camera frames to count.')]
    case 'unreadable':
      return [unavailable(
        'keyframes-unavailable',
        { reason: 'unreadable', ...(keyframes.sessionId ? { sessionId: keyframes.sessionId } : {}), ...(keyframes.file ? { file: keyframes.file } : {}), ...recorded },
        keyframes.file === 'sidecar'
          ? 'The scan\'s sidecar, which may name its capture session, could not be read, so its camera frames cannot be found. Check the server\'s storage.'
          : keyframes.file === 'other-place'
          ? 'The capture session this scan names is also tied to another Place, so its camera frames are not read here.'
          : 'The session\'s frame log could not be read. Check the server\'s storage.',
      )]
  }
}

function reviewConsent(consent: ReviewKeyframeConsent | undefined): CaptureReviewFinding[] {
  if (consent === 'granted') return []
  if (consent === 'withdrawn') {
    return [{ code: 'keyframe-consent-withdrawn', severity: 'info', evidence: { state: consent }, suggestion: 'This device stopped sending camera frames. Frames already sent stay on the server until deleted. Turn sending on again before a new capture that needs reconstruction.' }]
  }
  if (consent === 'unset') {
    return [{ code: 'keyframe-consent-not-given', severity: 'info', evidence: { state: consent }, suggestion: 'This device has not agreed to send camera frames, so photo-based reconstruction will have nothing new to work from.' }]
  }
  return [unavailable('keyframe-consent-unavailable', { reason: 'not-recorded-by-server' }, 'Whether a device withdrew consent to send camera frames is kept on that device only. Check the "Send camera frames" switch there.')]
}

// ── Reconstruction verdicts (COLMAP, LingBot-Map, splat) ────────────────────

interface Stage {
  id: 'colmap' | 'lingbot' | 'splat'
  name: string
  /** Fields of the manifest and of its `quality` block that are the measurements. */
  manifestMeasurements: readonly string[]
  qualityMeasurements: readonly string[]
  /** The reason codes this stage's producer writes: the finding code and what to do. */
  reasons: Record<string, { code: string; suggestion: string }>
}

const STAGES: Record<Stage['id'], Stage> = {
  colmap: {
    id: 'colmap',
    name: 'COLMAP camera positions',
    manifestMeasurements: ['registeredImages', 'frameCount', 'pointCount'],
    qualityMeasurements: ['registrationRatio', 'degenerate'],
    reasons: {
      'low-registration-ratio': { code: 'colmap-low-registration', suggestion: 'Too few photos could be placed in 3D. Light the room, aim at detailed surfaces and walk sideways while scanning.' },
      'too-few-points': { code: 'colmap-too-few-points', suggestion: 'The photos share too little detail. Light the room and keep patterned things in view rather than bare walls.' },
      'no-station-baseline': { code: 'colmap-no-station-baseline', suggestion: 'The photos were all taken from one point. Move the tripod to a second spot and capture again.' },
      'tracking-path-mismatch': { code: 'colmap-tracking-path-mismatch', suggestion: 'The reconstructed path disagrees with tracking. Move sideways slowly and keep the same corners in view across photos. Scan the floor and ceiling along each wall.' },
    },
  },
  lingbot: {
    id: 'lingbot',
    name: 'LingBot-Map reconstruction',
    manifestMeasurements: [],
    qualityMeasurements: ['degenerate', 'pointCount', 'frameCount', 'pointsPerFrame', 'cloudExtent', 'cameraBaseline', 'extentRatio'],
    reasons: {
      'too-few-points': { code: 'lingbot-too-few-points', suggestion: 'The point cloud is too sparse. Scan again with more light and detail in view.' },
      'collapsed-extent': { code: 'lingbot-collapsed-extent', suggestion: 'The point cloud collapsed to a fraction of the walk. Scan again, walking through the room rather than turning on the spot.' },
    },
  },
  splat: {
    id: 'splat',
    name: 'Gaussian splat',
    manifestMeasurements: ['gaussianCount', 'frameCount'],
    qualityMeasurements: ['degenerate', 'gaussianCount', 'extentRatio', 'outsideSeedFraction', 'outlierSpread'],
    reasons: {
      'no-gaussians': { code: 'splat-no-gaussians', suggestion: 'The trainer produced nothing. Check the capture\'s camera positions, then train again.' },
      'too-few-gaussians': { code: 'splat-too-few-gaussians', suggestion: 'The splat holds almost no detail. Capture more of the room, then train again.' },
      'truncated-ply': { code: 'splat-truncated-ply', suggestion: 'The splat file is incomplete. Check disk space and the trainer\'s log, then train again.' },
      'sprawls-beyond-seed': { code: 'splat-sprawls-beyond-seed', suggestion: 'The splat spreads far beyond the reconstructed room. Scan again, slowly, and pass somewhere already scanned before finishing.' },
      'mass-outside-seed': { code: 'splat-mass-outside-seed', suggestion: 'Much of the splat lies outside the reconstructed room. Scan again, slowly, keeping detail in view.' },
      'implausible-room-size': { code: 'splat-implausible-room-size', suggestion: 'The splat is larger than a room, which points to tracking drift. Scan again.' },
      'degenerate-poses': { code: 'splat-degenerate-poses', suggestion: 'The splat was trained on camera positions already judged unusable. Fix the capture those came from first.' },
    },
  },
}

function reviewStage(stage: Stage, source: ReviewSource): CaptureReviewFinding[] {
  const code = (suffix: string) => `${stage.id}-${suffix}`
  const noVerdict = (reason: string, extra: Record<string, unknown>, suggestion: string): CaptureReviewFinding[] =>
    [unavailable(code('verdict-unavailable'), { reason, ...extra }, suggestion)]
  if (source.state === 'missing') {
    return noVerdict('not-recorded', {}, `No ${stage.name} run is recorded for this scan. Run it if the result is needed.`)
  }
  if (source.state === 'unreadable' && source.file === 'sidecar') {
    return noVerdict('unreadable', { file: source.file }, `The scan's sidecar, which may name its capture session, could not be read, so whether a ${stage.name} result is recorded is not known. Check the server's storage.`)
  }
  if (source.state === 'unreadable' && source.file === 'other-place') {
    return noVerdict('unreadable', { file: source.file }, `The capture session this scan names is also tied to another Place, so its ${stage.name} result is not read here.`)
  }
  const manifest = source.state === 'read' ? record(source.value) : null
  if (!manifest) return noVerdict('unreadable', {}, `The ${stage.name} manifest could not be read. Run the stage again.`)

  const quality = record(manifest['quality'])
  const runStatus = text(manifest['status'])
  const error = text(manifest['error'])
  const remediation = text(manifest['remediation'])
  const reasons = textList(quality?.['reasons'])
  const evidence = {
    ...(runStatus ? { runStatus } : {}),
    ...measurements(manifest, stage.manifestMeasurements),
    ...(quality ? { verdict: quality['status'], reasons, ...measurements(quality, stage.qualityMeasurements) } : {}),
    ...(record(quality?.['thresholds']) ? { thresholds: quality!['thresholds'] } : {}),
    ...(record(quality?.['baseline']) ? { baseline: quality!['baseline'] } : {}),
    ...(error ? { error } : {}),
  }

  // The verdict comes first: a LingBot run judged degenerate is also recorded as `status: 'error'`.
  if (quality && (quality['degenerate'] === true || quality['status'] === 'needs-rescan')) {
    const known = reasons.filter((reason) => Object.hasOwn(stage.reasons, reason))
    if (known.length === 0) {
      return [{ code: code('degenerate'), severity: 'error', evidence, suggestion: remediation ?? `The ${stage.name} result was judged unusable. Scan the room again.` }]
    }
    return known.map((reason) => ({
      code: stage.reasons[reason]!.code,
      severity: 'error' as const,
      evidence,
      suggestion: stage.reasons[reason]!.suggestion,
    }))
  }
  if (runStatus === 'error') {
    return [{ code: code('failed'), severity: 'error', evidence, suggestion: remediation ?? `The ${stage.name} run failed. Fix what its error names and run it again.` }]
  }
  if (runStatus === 'skipped') {
    const skippedReason = text(manifest['skippedReason'])
    return noVerdict('skipped', skippedReason ? { skippedReason } : {}, remediation ?? `The ${stage.name} run was skipped, so there is no result to judge.`)
  }
  if (quality?.['status'] === 'needs-review') {
    return [{ code: code('needs-review'), severity: 'warning', evidence, suggestion: remediation ?? `Check the ${stage.name} result before relying on it.` }]
  }
  if (runStatus === 'ok' && quality?.['degenerate'] === false && quality['status'] === 'ready') return []
  const qualityError = text(manifest['qualityError'])
  return noVerdict(
    'no-verdict',
    { ...evidence, ...(qualityError ? { qualityError } : {}) },
    `The ${stage.name} result carries no quality verdict, so it is neither passed nor failed. Run the stage again to judge it.`,
  )
}

// ── Jobs ────────────────────────────────────────────────────────────────────

/** "Splat train skipped: no GPU": how every runner words a skip (`_run*Job` in server/main.ts). */
const SKIP_RESULT_RE = /^[^:\n]{1,80}\bskipped:\s*/i

/**
 * Why a job did nothing, or null when it was not a skip. There is no skipped `WorldJobStatus`: a skip is a completed
 * job with a `…-skip` artifact (or a `skippedReason` in an artifact's metadata), and a result that says "skipped:".
 */
export function jobSkip(job: ReviewJob): { reason: string | null; remediation: string | null } | null {
  if (job.status !== 'completed') return null
  const artifacts = Array.isArray(job.artifacts) ? job.artifacts : []
  const marker = artifacts.find((artifact) =>
    (typeof artifact?.type === 'string' && artifact.type.endsWith('-skip')) || text(artifact?.metadata?.['skippedReason']) !== undefined)
  const result = typeof job.result === 'string' ? job.result : ''
  const worded = SKIP_RESULT_RE.exec(result)
  if (!marker && !worded) return null
  const metadata = marker?.metadata ?? {}
  return {
    reason: text(metadata['skippedReason']) ?? text(metadata['reason']) ?? (worded ? text(result.slice(worded[0].length)) ?? null : null),
    remediation: text(metadata['remediation']) ?? null,
  }
}

/** SenseNova's tasks, and the Things an interactive asset is made of, are separate pieces of work under one job type. */
function jobSubject(job: ReviewJob): { work: string; evidence: Record<string, string> } {
  const named = (key: string): Record<string, string> => {
    const value = text(job.payload?.[key])
    return value ? { [key]: value } : {}
  }
  if (job.type === 'thing-interactive-asset') {
    const evidence = { ...named('thingId'), ...named('keyframe') }
    // The Thing, so a later keyframe of it can put an earlier one right; the keyframe for a request that names none.
    return { work: evidence['thingId'] ? `thing:${evidence['thingId']}` : `keyframe:${evidence['keyframe'] ?? ''}`, evidence }
  }
  const evidence = named('task')
  // A SenseNova request that names no task runs 'recon3d' (`senseNovaTask`, server/sensenova_vision.ts).
  return { work: evidence['task'] ?? (job.type === 'sensenova-vision' ? 'recon3d' : ''), evidence }
}

/**
 * The latest settled job of each kind of work, within what `within` names (the scan, for jobs of several). An earlier
 * skip or failure that a later run put right is history. A queued or running job has no outcome yet and hides nothing.
 */
export function latestSettledJobs<Job extends ReviewJob>(jobs: readonly Job[], within: (job: Job) => string = () => ''): Job[] {
  const latest = new Map<string, Job>()
  const newestFirst = [...jobs].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)) || String(a.jobId).localeCompare(String(b.jobId)))
  for (const job of newestFirst) {
    if (job.status !== 'completed' && job.status !== 'failed') continue
    const key = `${within(job)}\n${job.type}\n${jobSubject(job).work}`
    if (!latest.has(key)) latest.set(key, job)
  }
  return [...latest.values()]
}

/** What the jobs add to a review: only the latest settled job of each kind speaks. */
function reviewJobs(history: CaptureReviewInput['jobs']): CaptureReviewFinding[] {
  const findings: CaptureReviewFinding[] = []
  for (const job of latestSettledJobs(history.jobs).sort((a, b) => String(a.type).localeCompare(String(b.type)))) {
    const about = { jobId: job.jobId, type: job.type, ...jobSubject(job).evidence, createdAt: job.createdAt }
    if (job.status === 'failed') {
      const error = text(job.error) ?? text(job.result)
      findings.push({ code: 'job-failed', severity: 'error', evidence: { ...about, ...(error ? { error } : {}) }, suggestion: `The latest ${job.type} job failed. Fix what its error names and queue it again.` })
      continue
    }
    const skip = jobSkip(job)
    if (!skip) continue
    findings.push({
      code: 'job-skipped',
      severity: 'warning',
      evidence: { ...about, ...(skip.reason ? { reason: skip.reason } : {}) },
      suggestion: skip.remediation ?? `The latest ${job.type} job did nothing, although it shows as completed. Set up what it needs and queue it again.`,
    })
  }
  if (!history.complete) {
    findings.push(unavailable('job-history-unavailable', { reason: 'unreadable' }, 'Some job history could not be read, so skipped or failed jobs may be missing from this review.'))
  }
  return findings
}

export function reviewCapture(input: CaptureReviewInput): CaptureReview {
  const scale = reviewScale(input.scale)
  return {
    schemaVersion: CAPTURE_REVIEW_SCHEMA_VERSION,
    scale: scale.kind,
    keyframeCount: input.keyframes.state === 'present' ? input.keyframes.count : null,
    keyframeConsent: input.keyframeConsent ?? 'unknown',
    findings: [
      ...reviewQualitySummary(input.qualitySummary),
      ...scale.findings,
      ...reviewKeyframes(input.keyframes),
      ...reviewConsent(input.keyframeConsent),
      ...reviewStage(STAGES.colmap, input.colmap),
      ...reviewStage(STAGES.lingbot, input.lingbot),
      ...reviewStage(STAGES.splat, input.splat),
      ...reviewJobs(input.jobs),
    ],
  }
}
