/**
 * What could be done next about one scan: proposals made from its capture review (src/shared/capture-review.ts) and
 * its job history. A pure function: it queues nothing, calls no model and reads no file. Every proposal is either a
 * rescan or an existing `WorldJobType` (ADR 0001, ADR 0003), and a person decides whether any of it happens.
 *
 * `WORLD_JOB_ASSIST` says, for every job type, whether it may be proposed, whether it sends data off this server and
 * where, and what it needs. It is a `Record` over `WorldJobType`, so a new type does not compile until it says so.
 * It is not `jobNeedsCredential` (server/world/job_request.ts): that one decides who may queue a job on an open
 * install, and it does not name every job whose data leaves the box.
 *
 * No Node references (ADR 0002).
 */
import type { WorldJob, WorldJobType } from '../world/types.ts'
import { jobSkip, type CaptureReview, type CaptureReviewFinding, type ReviewJob } from './capture-review.ts'
import { isPlaceholderJobType } from './placeholder-jobs.ts'

export const CAPTURE_SUGGESTIONS_SCHEMA_VERSION = 1

/**
 * `'yes'`: running it sends data of this scan to another host. `'if-configured'`: only when the owner has pointed a
 * model host somewhere else. `'no'`: the server runs it itself, with the tools as they are documented. An owner who
 * points one of those tool variables at a wrapper that calls out is not something this table can see.
 */
export type SendsOffServer = 'yes' | 'if-configured' | 'no'

/** Something a job reads. */
export type JobInput = 'keyframes' | 'splat' | 'point-cloud' | 'person-capture'

export interface JobAssistFacts {
  /** Whether this type may ever appear in a proposal. */
  proposable: boolean
  sendsDataOffServer: SendsOffServer
  /** What goes where, in words a person approving it can act on. */
  dataDestination: string
  needs: readonly JobInput[]
}

const STAYS = 'Runs on this Scan server; nothing of the scan is sent elsewhere.'

const local = (needs: readonly JobInput[] = [], proposable = true): JobAssistFacts =>
  ({ proposable, sendsDataOffServer: 'no', dataDestination: STAYS, needs })

/** A type with no worker (src/shared/placeholder-jobs.ts): proposing it would promise work that never happens. */
const placeholder = (): JobAssistFacts => local([], false)

export const WORLD_JOB_ASSIST: Record<WorldJobType, JobAssistFacts> = {
  'ingest': placeholder(),
  'extract-layers': placeholder(),
  // Not a placeholder since it got a runner (server/register/align_scan.ts), but it queues a check for every unplaced
  // scan of the Place, which is more than a suggestion about one scan should start. That scan's own check is place-register.
  'align-scan': local([], false),
  'merge-points': placeholder(),
  'semantic-pass': placeholder(),
  // Explore offers an explicit build on a saved scan. Geometry alone can be sufficient.
  'room-reconstruct': local([], false),
  // Fuses the session's depth maps into the scan's lidar layer (server/layers/lidar_layer.ts). Not proposed: a finalize
  // whose session has depth it can place queues it, and what a skipped run lacks is depth in the capture, which running
  // it again does not add.
  'depth-reconstruct': local(['keyframes'], false),
  'thing-correspondence': local(),
  'lingbot-map-reconstruct': local(['keyframes']),
  'colmap-poses': local(['keyframes']),
  // COLMAP on this server, solving from the recorded poses (docs/pipelines/pose-refine.md).
  'pose-refine': local(['keyframes']),
  'splat-train': local(['keyframes']),
  'splat-align': local(['keyframes', 'splat']),
  'splat-detect': local(),
  'splat-finish': local(['splat']),
  'sensenova-vision': local(['keyframes']),
  'panoptic-scan': local(['keyframes']),
  'grounded-sam2': local(['keyframes']),
  'object-mesh': local(['keyframes'], false),
  'panoptic-lift': local(),
  'floor-plan': local(['point-cloud']),
  'person-4d-reconstruct': {
    proposable: true,
    sendsDataOffServer: 'yes',
    dataDestination: 'Every clip of the take (one per phone that recorded it), each clip\'s pose track and timing, and where its camera stood in the Place, go to the 4D capture service on the host named by FDANYONE_HOST.',
    needs: ['person-capture'],
  },
  'thing-interactive-asset': {
    proposable: true,
    sendsDataOffServer: 'yes',
    dataDestination: 'One camera frame is sent to the PhysAg3D agent service, which uses a hosted model, and to its GPU host.',
    needs: ['keyframes'],
  },
  'memory-push': {
    proposable: true,
    sendsDataOffServer: 'yes',
    // What pushScanToMemory (server/memory_push.ts) sends; capture_suggestions.test.ts holds this text to it.
    dataDestination: 'Companion Memory is sent the scan\'s GLB and splat, its detected objects and their positions, the scan name and ids, notes, edited labels, custom fields and values, the capture time, the GPS position, accuracy and compass heading, the street address and display address, and the Place\'s georeference. The original GLB can still include hidden labels. Choose Send summary in the editor for label counts without files or location.',
    needs: [],
  },
  // Queued by an upload whose phone said yes, never proposed: the phone's answer is the consent, not an approval here.
  'scan-address': {
    proposable: false,
    sendsDataOffServer: 'yes',
    // What lookUpAddress (server/gis/scan_address.ts) sends.
    dataDestination: 'When neither its Place nor a scan beside it has an address, the scan\'s GPS position rounded to four decimals (about 11 m) is sent to OpenCage, through Companion Hub and Companion Portal on a Hub, or directly with this server\'s OPENCAGE_API_KEY.',
    needs: [],
  },
  'export-world': local(),
  'optimize-scan': local(),
  'place-register': local(),
  // Deletes camera frames. Never proposed.
  'keyframe-purge': local([], false),
  // Finish a withdrawal: they delete a scan or a session's frames, and only a DELETE route queues them. Never proposed.
  'scan-delete': local([], false),
  'session-delete': local([], false),
}

/** What a rescan sends: the walk goes to this server, and each capture photo to whatever INFERENCE_MODE detects with. */
const RESCAN_FACTS = {
  sendsDataOffServer: 'if-configured' as SendsOffServer,
  dataDestination: 'The new capture goes to this Scan server. Capture photos also go to the object detection host if that is another machine: GDINO_URL when INFERENCE_MODE is grounding-dino, OLLAMA_HOST (or the Companion Hub of a Hub link) in the default ollama mode.',
}

// ── Job outcomes ────────────────────────────────────────────────────────────

/**
 * What a job came to. There is no skipped `WorldJobStatus`: a skip and a placeholder both read `completed`, so a
 * reader of the status alone would take them for success.
 */
export type JobOutcome = 'queued' | 'processing' | 'failed' | 'skipped' | 'no-op' | 'completed'

export function jobOutcome(job: ReviewJob): { outcome: JobOutcome; skipReason?: string; remediation?: string } {
  if (job.status !== 'completed') return { outcome: job.status }
  if (isPlaceholderJobType(job.type)) return { outcome: 'no-op' }
  const skip = jobSkip(job)
  if (!skip) return { outcome: 'completed' }
  return {
    outcome: 'skipped',
    ...(skip.reason ? { skipReason: skip.reason } : {}),
    ...(skip.remediation ? { remediation: skip.remediation } : {}),
  }
}

// ── Proposals ───────────────────────────────────────────────────────────────

export interface UnmetPrecondition {
  code: string
  detail: string
}

export interface CaptureSuggestion {
  action: 'rescan' | 'queue-job'
  /** The `WorldJobType` to queue. Absent on a rescan. */
  jobType?: WorldJobType
  /** `'optional'`: nothing is recorded as wrong; the result is only missing or weak. */
  priority: 'recommended' | 'optional'
  /** Capture review finding codes the proposal rests on. */
  reasonCodes: string[]
  /** What is not shown to be in place. A proposal with any of these is not ready to run. */
  unmetPreconditions: UnmetPrecondition[]
  sendsDataOffServer: SendsOffServer
  dataDestination: string
  /** The server runs one job at a time, so a queued job makes every other one wait. */
  occupiesJobSlot: boolean
}

export interface CaptureSuggestions {
  schemaVersion: typeof CAPTURE_SUGGESTIONS_SCHEMA_VERSION
  /** Nothing here has been run or queued. */
  proposalsOnly: true
  suggestions: CaptureSuggestion[]
  /** Jobs of this scan already waiting or running; their types are not proposed again. */
  alreadyPending: Array<{ jobId: string; type: WorldJobType; status: WorldJob['status'] }>
}

export interface SuggestInput {
  review: CaptureReview
  /** The jobs recorded for this scan. */
  jobs: readonly ReviewJob[]
  /** A clip of a person is not a walk through a room, and room reconstruction has nothing to say about it. */
  captureKind: 'room' | 'person'
}

type StageId = 'colmap' | 'lingbot' | 'splat'

const STAGE_JOB: Record<StageId, WorldJobType> = {
  colmap: 'colmap-poses',
  lingbot: 'lingbot-map-reconstruct',
  splat: 'splat-train',
}

/** Verdicts on the capture itself: running the same stage on the same frames would judge them the same. */
const STAGE_UNUSABLE: Record<string, StageId> = {
  'colmap-low-registration': 'colmap',
  'colmap-too-few-points': 'colmap',
  'colmap-no-station-baseline': 'colmap',
  'colmap-tracking-path-mismatch': 'colmap',
  'colmap-degenerate': 'colmap',
  'lingbot-too-few-points': 'lingbot',
  'lingbot-collapsed-extent': 'lingbot',
  'lingbot-degenerate': 'lingbot',
}

/** Findings a new capture answers. */
const RESCAN_RECOMMENDED: ReadonlySet<string> = new Set([
  'quality-needs-rescan',
  'scale-arbitrary',
  'keyframes-none',
  'keyframes-session-missing',
  ...Object.keys(STAGE_UNUSABLE),
  'splat-too-few-gaussians',
  'splat-sprawls-beyond-seed',
  'splat-mass-outside-seed',
  'splat-implausible-room-size',
  'splat-degenerate-poses',
  'splat-degenerate',
])

/** Splat findings that training again can answer. */
const SPLAT_RETRAIN: ReadonlySet<string> = new Set(['splat-no-gaussians', 'splat-truncated-ply', 'splat-too-few-gaussians'])

function evidenceText(finding: CaptureReviewFinding, key: string): string | undefined {
  const value = finding.evidence[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function suggestNextActions(input: SuggestInput): CaptureSuggestions {
  const { review, jobs, captureKind } = input
  const person = captureKind === 'person'
  const findings = review.findings
  const codes = new Set(findings.map((finding) => finding.code))

  const pending = jobs.filter((job) => job.status === 'queued' || job.status === 'processing')
  const pendingTypes = new Set(pending.map((job) => job.type))
  const unusable = new Set(findings.map((finding) => STAGE_UNUSABLE[finding.code]).filter((stage): stage is StageId => !!stage))
  const absent = (stage: StageId): boolean => findings.some((finding) =>
    finding.code === `${stage}-verdict-unavailable` && ['not-recorded', 'skipped'].includes(String(finding.evidence['reason'])))

  const proposals = new Map<WorldJobType, CaptureSuggestion>()
  const rescan: { reasons: Set<string>; recommended: boolean } = { reasons: new Set(), recommended: false }

  function unmetFor(type: WorldJobType): UnmetPrecondition[] {
    const out: UnmetPrecondition[] = []
    for (const need of WORLD_JOB_ASSIST[type].needs) {
      if (need === 'keyframes') {
        if (codes.has('keyframes-session-missing')) out.push({ code: 'keyframes-missing', detail: 'The capture session\'s camera frames are not on this server.' })
        else if (review.keyframeCount === 0) out.push({ code: 'no-keyframes', detail: 'No camera frames reached the server for this scan.' })
        else if (review.keyframeCount === null) out.push({ code: 'keyframes-unknown', detail: 'The server cannot tell how many camera frames this scan has.' })
      } else if (need === 'splat' && absent('splat')) {
        out.push({ code: 'no-splat', detail: 'No trained splat is recorded for this scan.' })
      } else if (need === 'point-cloud' && (absent('lingbot') || unusable.has('lingbot'))) {
        out.push({ code: 'no-point-cloud', detail: 'There is no usable LingBot-Map point cloud for this scan.' })
      } else if (need === 'person-capture' && !person) {
        out.push({ code: 'not-a-person-capture', detail: 'This job reads a clip of a person, and this scan is not one.' })
      }
    }
    if ((type === 'splat-train' || type === 'splat-align') && unusable.has('colmap')) {
      out.push({ code: 'camera-positions-unusable', detail: 'The camera positions were judged unusable. Fix the capture they came from first.' })
    }
    if (type === 'thing-interactive-asset') {
      out.push({ code: 'thing-and-keyframe-not-chosen', detail: 'A person has to choose the Thing and the camera frame to send.' })
    }
    return out
  }

  function propose(type: WorldJobType, reason: string, priority: CaptureSuggestion['priority'], extra: UnmetPrecondition[] = []): void {
    const facts = WORLD_JOB_ASSIST[type]
    if (!facts || !facts.proposable || pendingTypes.has(type)) return
    // A stage whose verdict is on the capture is answered by a rescan, not by the same run again.
    if ((type === 'colmap-poses' && unusable.has('colmap')) || (type === 'lingbot-map-reconstruct' && unusable.has('lingbot'))) return
    // Room reconstruction does not apply to a clip of a person.
    if (person && ['colmap-poses', 'lingbot-map-reconstruct', 'splat-train'].includes(type)) return
    let proposal = proposals.get(type)
    if (!proposal) {
      proposal = {
        action: 'queue-job',
        jobType: type,
        priority,
        reasonCodes: [],
        unmetPreconditions: unmetFor(type),
        sendsDataOffServer: facts.sendsDataOffServer,
        dataDestination: facts.dataDestination,
        occupiesJobSlot: true,
      }
      proposals.set(type, proposal)
    }
    if (priority === 'recommended') proposal.priority = 'recommended'
    if (!proposal.reasonCodes.includes(reason)) proposal.reasonCodes.push(reason)
    for (const unmet of extra) {
      if (!proposal.unmetPreconditions.some((item) => item.code === unmet.code)) proposal.unmetPreconditions.push(unmet)
    }
  }

  function proposeRescan(reason: string, recommended: boolean): void {
    rescan.reasons.add(reason)
    if (recommended) rescan.recommended = true
  }

  for (const finding of findings) {
    const code = finding.code
    if (code === 'job-failed' || code === 'job-skipped') {
      const type = evidenceText(finding, 'type') as WorldJobType | undefined
      if (!type || !Object.hasOwn(WORLD_JOB_ASSIST, type)) continue
      const detail = code === 'job-failed'
        ? { code: 'recorded-failure-not-fixed', detail: evidenceText(finding, 'error') ?? 'The latest run failed and recorded no reason.' }
        : { code: 'setup-required', detail: evidenceText(finding, 'reason') ?? finding.suggestion }
      propose(type, code, 'recommended', [detail])
      continue
    }
    // A person clip is judged by none of the room measures.
    if (person) continue
    if (RESCAN_RECOMMENDED.has(code)) proposeRescan(code, true)
    if (code === 'quality-needs-review') proposeRescan(code, false)
    if (code === 'quality-summary-unavailable' && finding.evidence['reason'] !== 'unreadable') proposeRescan(code, false)
    if (SPLAT_RETRAIN.has(code)) propose('splat-train', code, 'recommended')

    const stage = (Object.keys(STAGE_JOB) as StageId[]).find((id) => code.startsWith(`${id}-`))
    if (!stage) continue
    if (code === `${stage}-failed`) {
      propose(STAGE_JOB[stage], code, 'recommended', [{ code: 'recorded-failure-not-fixed', detail: evidenceText(finding, 'error') ?? finding.suggestion }])
    } else if (code === `${stage}-verdict-unavailable`) {
      const reason = finding.evidence['reason']
      // An unreadable manifest is a storage fault, which running the stage again does not answer.
      if (reason === 'unreadable') continue
      propose(STAGE_JOB[stage], code, 'optional', reason === 'skipped'
        ? [{ code: 'setup-required', detail: evidenceText(finding, 'skippedReason') ?? finding.suggestion }]
        : [])
    }
  }

  // A person capture with no 4D run yet: that run is the one thing made from it.
  if (person && !jobs.some((job) => job.type === 'person-4d-reconstruct')) {
    propose('person-4d-reconstruct', 'person-4d-not-run', 'optional')
  }

  const suggestions: CaptureSuggestion[] = [...proposals.values()]
  if (rescan.reasons.size > 0) {
    suggestions.unshift({
      action: 'rescan',
      priority: rescan.recommended ? 'recommended' : 'optional',
      reasonCodes: [...rescan.reasons],
      unmetPreconditions: [],
      sendsDataOffServer: RESCAN_FACTS.sendsDataOffServer,
      dataDestination: RESCAN_FACTS.dataDestination,
      occupiesJobSlot: false,
    })
  }
  suggestions.sort((a, b) => Number(a.priority === 'optional') - Number(b.priority === 'optional'))

  return {
    schemaVersion: CAPTURE_SUGGESTIONS_SCHEMA_VERSION,
    proposalsOnly: true,
    suggestions,
    alreadyPending: pending.map((job) => ({ jobId: job.jobId, type: job.type, status: job.status })),
  }
}
