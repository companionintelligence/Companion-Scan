/**
 * What a `WorldJob` type needs, who starts it, and what a request to queue one may carry.
 *
 * ## The rules table
 *
 * `WORLD_JOB_RULES` is a `Record` over `WorldJobType`, so a new type does not compile until it says whether it reads a
 * scan or a session's frames and who queues it (ADR 0003: one job system; ADR 0001: one place that says this, not three
 * lists in main.ts).
 *
 *   - `needsScan`: the job reads one scan. Queued without a `scanId` that names one, it fails at once with
 *     "<type> requires a selected scan.", never with a TypeError from deep in a runner (F-24).
 *   - `startedBy`: who queues it.
 *       `jobs-api`      POST /worlds/:slug/jobs: the editor's buttons, or a direct API call
 *       `upload`        an upload or ingest route queues it on arrival
 *       `scan-route`    POST /scans/:filename/optimize
 *       `chain`         another job's success queues it
 *       `timer`         the keyframe retention timer
 *       `process-scan`  the legacy POST /process-scan bridge (a placeholder per action)
 *       `delete-route`  DELETE /scans/:filename or DELETE /sessions/:id, when a job working on what it deletes has not
 *                       stopped yet: the deletion is finished by a job that runs as soon as that one has ended
 *     A type whose only starter is `jobs-api` is **request-only**: nothing in the server queues it on its own (F-28).
 *     That is deliberate for the ones that send data off the box or run for hours (thing-interactive-asset,
 *     memory-push, person-4d-reconstruct), and for the rest it is what the editor or a script must do.
 *   - `dedupe`: what makes two waiting jobs the same job. `target` is the scan or the file (ADR 0003 "Dedupe");
 *     `world` is one per world, for the jobs that work on the whole world whatever scan the editor had selected
 *     (FN-148).
 *   - `readsSession`: the job reads the camera frames of a capture session: the one its scan's row names, or the one its
 *     payload names (keyframes, clips, the frames a reconstruction or a photo registration works from). Deleting those
 *     frames (DELETE /sessions/:id, a withdrawal) cancels such a job while it waits, asks it to stop while it runs, and
 *     keeps it from starting (server/scan_job_guard.ts). A job that reads only the scan's files beside it (splat-finish,
 *     memory-push, the optimizer), a whole-world job, and the keyframe purge, which removes frames itself, go on.
 *
 * ## A request
 *
 * `parseJobRequest` checks the body of POST /worlds/:slug/jobs before anything is stored: the payload is kept in the
 * world file, which every read of the world parses, so it is a small flat object of plain values and nothing else.
 *
 * ## Jobs that need a credential on an open install
 *
 * With strict world auth off, a request with no token may queue a job, as it always could. The jobs that send data
 * off this server or delete it are the exception (F-04): `jobNeedsCredential`.
 */
import type { WorldJob, WorldJobType } from '../../src/world/types.ts'
import { worldJobTarget } from './world_job_pump.ts'
import { maskRequestProblem } from '../grounded_sam2.ts'
import { meshRequestProblem } from '../../src/shared/object-mesh.ts'
import { requestsPhotoMethod } from '../../src/world/register-proposal.ts'

export type JobStarter = 'jobs-api' | 'upload' | 'scan-route' | 'chain' | 'timer' | 'process-scan' | 'delete-route'

export interface JobRule {
  needsScan: boolean
  startedBy: readonly JobStarter[]
  dedupe: 'target' | 'world'
  readsSession: boolean
}

export const WORLD_JOB_RULES: Record<WorldJobType, JobRule> = {
  // The four placeholders (src/shared/placeholder-jobs.ts): they compute nothing and report "No-op:".
  'ingest': { needsScan: false, startedBy: ['jobs-api'], dedupe: 'target', readsSession: false },
  'extract-layers': { needsScan: true, startedBy: ['jobs-api', 'process-scan'], dedupe: 'target', readsSession: false },
  // A whole-Place job: it queues a place-register check for each unplaced scan (server/register/align_scan.ts), whatever
  // scan the editor had selected, and reads no frames itself. /process-scan's room-segment no longer queues it.
  'align-scan': { needsScan: false, startedBy: ['jobs-api'], dedupe: 'world', readsSession: false },
  'merge-points': { needsScan: false, startedBy: ['jobs-api', 'process-scan'], dedupe: 'target', readsSession: false },
  'semantic-pass': { needsScan: true, startedBy: ['jobs-api', 'process-scan'], dedupe: 'target', readsSession: false },
  // The session's depth maps fused into the scan's lidar layer. A finalize whose session has depth queues it
  // (`upload`: the session route that links the scan); the editor's job menu re-runs it.
  'depth-reconstruct': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: true },
  // Whole-world jobs: the editor sends its selected scan with them, which says nothing about what they work on.
  'thing-correspondence': { needsScan: false, startedBy: ['jobs-api'], dedupe: 'world', readsSession: false },
  'export-world': { needsScan: false, startedBy: ['jobs-api'], dedupe: 'world', readsSession: false },
  // Reconstruction. An ingest queues the first stage; each stage's success queues the next where there is one.
  'lingbot-map-reconstruct': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: true },
  'colmap-poses': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: true },
  // Request-only: refined poses are used only by a trainer that is asked for them, so nothing queues it unasked.
  'pose-refine': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'room-reconstruct': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'splat-train': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'splat-align': { needsScan: true, startedBy: ['jobs-api', 'chain'], dedupe: 'target', readsSession: true },
  'splat-detect': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'splat-finish': { needsScan: true, startedBy: ['jobs-api', 'chain'], dedupe: 'target', readsSession: false },
  'sensenova-vision': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'panoptic-scan': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  'grounded-sam2': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: true },
  'object-mesh': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  // After a panoptic-scan that found objects, and after a splat-align when segments are on disk.
  'panoptic-lift': { needsScan: true, startedBy: ['jobs-api', 'chain'], dedupe: 'target', readsSession: true },
  // After a lingbot-map-reconstruct that succeeded, on an upload whose sidecar has floor or wall planes (FLOORPLAN_AUTO=0
  // turns both off), and the editor's Generate button.
  'floor-plan': { needsScan: true, startedBy: ['jobs-api', 'chain', 'upload'], dedupe: 'target', readsSession: true },
  // Delegates to the off-box 4d-capture service (ADR 0006). Request-only: a take is complete when a person says so.
  'person-4d-reconstruct': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  // Sends a keyframe to the PhysAg3D agent service. Request-only, and needs a credential on an open install.
  'thing-interactive-asset': { needsScan: true, startedBy: ['jobs-api'], dedupe: 'target', readsSession: true },
  // Sends the scan to Companion Memory. It needs a credential on an open install. The server queues it unasked only in a
  // Place where a person with that credential said yes to it (server/memory_keep.ts), once other work on the scan has ended.
  'memory-push': { needsScan: true, startedBy: ['jobs-api', 'chain'], dedupe: 'target', readsSession: false },
  'place-register': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: true },
  // An upload from a phone that said yes to address lookups queues it. The jobs API queues it again after a failed
  // lookup. It can send the scan's 11 m square off this server, so it needs a credential on an open install.
  'scan-address': { needsScan: true, startedBy: ['jobs-api', 'upload'], dedupe: 'target', readsSession: false },
  // The whole server's camera frames, queued in the default world. A real one needs a credential on an open install.
  'keyframe-purge': { needsScan: false, startedBy: ['jobs-api', 'timer'], dedupe: 'world', readsSession: false },
  // Not requestable through the jobs API: an upload queues it, and POST /scans/:filename/optimize queues it again.
  'optimize-scan': { needsScan: false, startedBy: ['upload', 'scan-route'], dedupe: 'target', readsSession: false },
  // A withdrawal that had to wait for a job (server/scan_deletion.ts, server/session_deletion.ts). Queued in the default
  // world by the route alone: one per scan file, and one per session.
  'scan-delete': { needsScan: false, startedBy: ['delete-route'], dedupe: 'target', readsSession: false },
  'session-delete': { needsScan: false, startedBy: ['delete-route'], dedupe: 'target', readsSession: false },
}

const ALL_JOB_TYPES = Object.keys(WORLD_JOB_RULES) as WorldJobType[]

/** The types POST /worlds/:slug/jobs accepts, in the table's order. */
export const REQUESTABLE_JOB_TYPES: ReadonlySet<WorldJobType> = new Set(
  ALL_JOB_TYPES.filter((type) => WORLD_JOB_RULES[type].startedBy.includes('jobs-api')),
)

/** The types nothing in the server queues on its own (F-28). */
export const REQUEST_ONLY_JOB_TYPES: readonly WorldJobType[] = ALL_JOB_TYPES.filter((type) => {
  const startedBy = WORLD_JOB_RULES[type].startedBy
  return startedBy.length === 1 && startedBy[0] === 'jobs-api'
})

/** Whether a job of this type reads one scan, and so cannot run without one (F-24). */
export function jobNeedsScan(type: WorldJobType): boolean {
  return WORLD_JOB_RULES[type]?.needsScan ?? false
}

/** Whether a job of this type reads a capture session's camera frames. A type the table does not know reads none. */
export function jobReadsSession(type: string): boolean {
  return WORLD_JOB_RULES[type as WorldJobType]?.readsSession ?? false
}

/**
 * Whether the `scanId` a request carries is what the job works on, so that it must name a scan of the world: every
 * type but the whole-world ones, which the editor sends with its selected scan whatever they work on (FN-148).
 */
export function scanIdIsTarget(type: WorldJobType): boolean {
  return WORLD_JOB_RULES[type].dedupe === 'target'
}

// ── What makes two requests the same job ─────────────────────────────────────

/**
 * Reads one payload value the way the runner does: the text it stands for, or undefined when the runner would take it
 * for no value at all. Two requests whose fields all read the same are the same work.
 */
type Reading = (value: unknown) => string | undefined

/** A string that is not empty, as main.ts's `asString` reads one. */
const nonEmptyText: Reading = (value) => (typeof value === 'string' && value.length > 0 ? value : undefined)
/** A string with its edges trimmed, blank counting as nothing: a detection prompt. */
const trimmedText: Reading = (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined)
/** A tuning knob the runner passes on as text, so `2` and `"2"` are one request. */
const knob: Reading = (value) => (typeof value === 'number' ? String(value) : trimmedText(value))
/** A number, and only a number. */
const numeric: Reading = (value) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined)
/** A number from 0 up: the shortest wall the floor-plan driver keeps. Anything else leaves its default. */
const fromZero: Reading = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value) : undefined)

/**
 * The payload fields that make a request of one type different work from another request of the same type and target.
 * A job asked for with another prompt, model, task or keyframe is not the job that is already waiting, and answering
 * with that one drops what was asked without a word (ADR 0003 "Dedupe"). Only a field the runner reads and a request may
 * set is listed. What only says where a job came from (`source`, the ids of the job that queued it, `sessionId`) is not:
 * a click and a chain that ask for the same work are one job. A type not listed here is the same for every payload.
 *
 * Kept apart from `WORLD_JOB_RULES`: that table is a rule per type, and a test pins its rows. Each runner reads its
 * fields in main.ts; a field added there is added here, and the cost of forgetting is only that two requests that
 * differ are taken for one, as they always were.
 */
/** `method: 'sfm'` asks a `place-register` job to use the camera photos too, read with the runner's own test. */
const photoMethod: Reading = (value) => (requestsPhotoMethod({ method: value }) ? 'sfm' : undefined)

const REQUEST_FLAGS: Partial<Record<WorldJobType, ReadonlyArray<readonly [field: string, suffix: string]>>> = {
  // Refined poses, every 8th frame held out and scored, and the build kept beside the one shown: none of them is the
  // plain training that may be waiting.
  'splat-train': [['useRefinedPoses', ':refined'], ['evalHoldout', ':holdout'], ['useOther', ':other']],
  'grounded-sam2': [['preferForward', ':forward'], ['species', ':species']],
  // A GeoPose in the export is off unless the job asks for it.
  'export-world': [['includeGeoPose', ':geopose']],
}

const REQUEST_VALUES: Partial<Record<WorldJobType, ReadonlyArray<readonly [field: string, reading: Reading]>>> = {
  // The defaults correct the positions first and check photos where there are enough. Turning either off is asked for by name.
  'splat-train': [
    ['useRefinedPoses', (value) => value === false ? 'recorded' : undefined],
    ['evalHoldout', (value) => value === false ? 'false' : undefined],
    ['otherBuild', nonEmptyText],
  ],
  'room-reconstruct': [['mapAnything', (value) => typeof value === 'boolean' ? String(value) : undefined]],
  'splat-detect': [
    ['prompt', trimmedText],
    ['quality', knob],
    ['scoreThreshold', knob],
    ['minVotes', knob],
    ['minPeakScore', knob],
  ],
  // No model: the runner takes the operator's (PANOPTIC_MODEL), whatever a request names.
  'panoptic-scan': [['maxFrames', numeric]],
  'grounded-sam2': [
    ['engine', nonEmptyText], ['bioclip', (v) => v === true ? 'on' : undefined], ['prompt', trimmedText],
    ['maxFrames', numeric], ['threshold', numeric],
    // Preserve the order. It decides which focused proposal gets the last available slot.
    ['focusLabels', (v) => typeof v === 'string' ? v.split(',').map(s => s.trim().toLowerCase().replace(/\s+/gu, ' ')).join(',') : undefined],
  ],
  'object-mesh': [['engine', nonEmptyText], ['objectId', nonEmptyText]],
  'panoptic-lift': [['minSegmentPixels', numeric]],
  'sensenova-vision': [['task', nonEmptyText], ['query', nonEmptyText]],
  'floor-plan': [['minWallM', fromZero]],
  // A label summary and a full media export have different consent and must never reuse one another.
  'memory-push': [['memoryMode', nonEmptyText], ['roomReview', nonEmptyText]],
  'place-register': [['method', photoMethod]],
  // One keyframe goes to the service, and the Thing it shows is named in the report: another of either is another asset.
  'thing-interactive-asset': [['keyframe', nonEmptyText], ['thingId', nonEmptyText]],
}

/**
 * What a request adds to its key: a tag for each flag it sets, then the values it carries, joined as JSON so that no
 * value can be spelled to read as the next field. Empty for a request that sets none, so its key is the one it had before.
 */
function requestSuffix(type: WorldJobType, payload: WorldJob['payload']): string {
  let suffix = ''
  for (const [field, tag] of REQUEST_FLAGS[type] ?? []) if (payload?.[field] === true) suffix += tag
  const values: Record<string, string> = {}
  for (const [field, reading] of REQUEST_VALUES[type] ?? []) {
    const value = reading(payload?.[field])
    if (value !== undefined) values[field] = value
  }
  return Object.keys(values).length > 0 ? `${suffix}?${JSON.stringify(values)}` : suffix
}

/** The whole days a keyframe-purge dry run previews (any whole number of days from 1: the runner takes it in a range). */
function previewDays(payload: WorldJob['payload']): number | undefined {
  const days = payload?.['days']
  return typeof days === 'number' && Number.isInteger(days) && days >= 1 ? days : undefined
}

/**
 * The key two waiting jobs share when they are the same job, or undefined when a job has nothing to be the same as
 * (ADR 0003: a job with no target is never deduped). The key names the type's target, and then what the request asks for
 * (`requestSuffix`): a detection of another prompt is not the one that is waiting. A whole-world type is one per world;
 * a keyframe purge is one per world for a real pass and one for each period a dry run previews, so a dry run never
 * stands in for the purge that deletes, nor for the preview of another period (FN-148). A `splat-train` that asks for
 * refined poses, or to hold frames out and score them, is likewise not the one that does not.
 */
export function dedupeKeyFor(job: Pick<WorldJob, 'type' | 'scanId' | 'payload'>): string | undefined {
  // A session's deletion names its session, which is neither a scan nor a file.
  if (job.type === 'session-delete') {
    const sessionId = job.payload?.['sessionId']
    return typeof sessionId === 'string' && sessionId !== '' ? `session:${sessionId}` : undefined
  }
  const rule = WORLD_JOB_RULES[job.type]
  if (!rule || rule.dedupe === 'target') {
    // The scan, or the file for a job with no scan (worldJobTarget, ADR 0003 "Dedupe").
    const target = worldJobTarget(job)
    if (target === undefined) return undefined
    return `target:${target}${requestSuffix(job.type, job.payload)}`
  }
  if (job.type === 'keyframe-purge') {
    // Only `dryRun: false` deletes. A real pass judges by the server's setting alone, so a period means nothing to it.
    if (job.payload?.['dryRun'] === false) return 'world:purge'
    const days = previewDays(job.payload)
    return days === undefined ? 'world:purge-dry-run' : `world:purge-dry-run:${days}d`
  }
  return `world${requestSuffix(job.type, job.payload)}`
}

/**
 * How the waiting jobs are read when looking for one that already does `request`: each by its own key, with one exception.
 * A `place-register` job that uses the photos compares the walls first, so it also does a request without them: for such a
 * request a waiting job is read without its `method`. Not the other way round, which would drop what was asked.
 */
export function waitingKeyFor(request: Pick<WorldJob, 'type' | 'payload'>): typeof dedupeKeyFor {
  if (request.type !== 'place-register' || requestsPhotoMethod(request.payload)) return dedupeKeyFor
  return (waiting) => dedupeKeyFor({ ...waiting, payload: { ...waiting.payload, method: undefined } })
}

/**
 * The payload flags that ask a job for more than it makes unasked, by type: an export-world's scans' layers (G16), off
 * unless asked for. A job that was not asked for one does not make it. Its GeoPose is not here: a request for one is
 * another job (REQUEST_FLAGS above), so that nobody who asked for a plain export is handed one with a position in it.
 */
const ASKS_FOR_MORE: Partial<Record<WorldJobType, readonly string[]>> = {
  'export-world': ['includeLayers'],
}

/** The flags of ASKS_FOR_MORE that `payload` sets and `job` was not asked for. */
function flagsNotAskedOf(job: Pick<WorldJob, 'type' | 'payload'>, payload: Record<string, unknown> | undefined): string[] {
  return (ASKS_FOR_MORE[job.type] ?? []).filter((flag) => payload?.[flag] === true && job.payload?.[flag] !== true)
}

/**
 * The job a request to queue one is, when one of its kind is waiting or running (ADR 0003 "Dedupe": two requests for
 * the same work are one job), or undefined when a new one is to be queued. The waiting jobs are read by
 * {@link waitingKeyFor}. A job that `isLost` says nothing will run is never the one handed back.
 *
 * A job that makes everything the request asks for is that job. One still queued that was not asked for a flag the
 * request sets (an export's layers, say) is asked for it now: the flags only add to what it makes, so its one run gives
 * both requests what they asked for. One already running cannot be asked for more, so a new job is queued, which the
 * single-flight pump runs after it (server/world/world_job_pump.ts), and which a later request finds waiting.
 */
export function reuseWorldJob(
  jobs: readonly WorldJob[],
  request: Pick<WorldJob, 'type' | 'scanId' | 'payload'>,
  isLost: (job: WorldJob) => boolean = () => false,
): WorldJob | undefined {
  const key = dedupeKeyFor(request)
  if (key === undefined) return undefined
  const keyOfWaiting = waitingKeyFor(request)
  const same = jobs.filter((job) =>
    job.type === request.type && (job.status === 'queued' || job.status === 'processing') && keyOfWaiting(job) === key &&
    !isLost(job))
  const serving = same.find((job) => flagsNotAskedOf(job, request.payload).length === 0)
  if (serving) return serving
  const waiting = same.find((job) => job.status === 'queued')
  if (!waiting) return undefined
  const added = Object.fromEntries(flagsNotAskedOf(waiting, request.payload).map((flag) => [flag, true]))
  waiting.payload = { ...waiting.payload, ...added }
  return waiting
}

// ── Chains ───────────────────────────────────────────────────────────────────

/**
 * Whether a finished panoptic-scan queues a panoptic-lift (F-28): when it succeeded and found at least one object
 * segment. The lift places object segments, so a scan that found only surfaces, or none, has nothing to lift.
 */
export function panopticLiftFollowsScan(result: { status: string; thingCount?: number | null }): boolean {
  return result.status === 'ok' && (result.thingCount ?? 0) > 0
}

/**
 * Whether a finished lingbot-map-reconstruct queues a floor-plan: when it succeeded and the operator has not turned the
 * chain off (`FLOORPLAN_AUTO=0`). The plan is drawn from the cloud that run wrote. A run that skipped wrote none, and
 * one whose cloud was judged degenerate reports `error`, so neither queues one.
 */
export function floorPlanFollowsReconstruct(result: { status: string }, auto: boolean): boolean {
  return auto && result.status === 'ok'
}

export const MASK_SAVE_SOURCE = 'scan-save'

// ── A request to queue a job ─────────────────────────────────────────────────

/** The largest payload kept, as JSON. A real one is a few hundred bytes (a source, a time, a prompt). */
export const JOB_PAYLOAD_MAX_BYTES = 16 * 1024
/** Keys one payload may carry. */
export const JOB_PAYLOAD_MAX_KEYS = 32
/** Characters one payload string may carry. A detection prompt is the longest real one. */
export const JOB_PAYLOAD_MAX_STRING = 4000
const KEY_SHAPE = /^[A-Za-z0-9_.-]{1,64}$/
const CONTROL = /[\u0000-\u001f\u007f]/

export type JobPayloadValue = string | number | boolean | null

export type ParsedJobRequest =
  | { ok: true; type: WorldJobType; scanId: string | undefined; payload: Record<string, JobPayloadValue> | undefined }
  | { ok: false; status: 400; error: string }

function refuse(error: string): ParsedJobRequest {
  return { ok: false, status: 400, error }
}

/**
 * Checks the body of POST /worlds/:slug/jobs. `type` must be one the route accepts; `scanId`, when present, a short
 * string; `payload`, when present, a flat object of at most `JOB_PAYLOAD_MAX_KEYS` plain values (strings, finite
 * numbers, booleans, null), no larger than `JOB_PAYLOAD_MAX_BYTES` as JSON. Nested objects and arrays are refused: no
 * job type reads one, and the world file keeps whatever is stored here.
 */
export function parseJobRequest(body: unknown): ParsedJobRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('The request must be a JSON object.')
  const record = body as Record<string, unknown>
  // Use a distinct request name from the editor. A server predating summaries would silently ignore an
  // unfamiliar payload field on memory-push and send the full scan. It refuses this name instead.
  const summary = record['type'] === 'memory-summary'
  const type = summary ? 'memory-push' : record['type']
  if (typeof type !== 'string' || !REQUESTABLE_JOB_TYPES.has(type as WorldJobType)) {
    return refuse(`type must be one of ${[...REQUESTABLE_JOB_TYPES].join(', ')}`)
  }
  const scanIdRaw = record['scanId']
  let scanId: string | undefined
  if (scanIdRaw !== undefined && scanIdRaw !== null) {
    if (typeof scanIdRaw !== 'string' || scanIdRaw.length === 0 || scanIdRaw.length > 256 || CONTROL.test(scanIdRaw)) {
      return refuse('scanId must be a scan id of at most 256 characters.')
    }
    scanId = scanIdRaw
  }
  if (type === 'memory-push' && 'memoryMode' in record) return refuse('Use payload.memoryMode for a Memory summary.')
  const payloadRaw = summary ? record['payload'] ?? {} : record['payload']
  if (type === 'object-mesh' && payloadRaw == null) return refuse('object-mesh requires an engine and objectId.')
  if (payloadRaw === undefined || payloadRaw === null) return { ok: true, type: type as WorldJobType, scanId, payload: undefined }
  if (typeof payloadRaw !== 'object' || Array.isArray(payloadRaw)) return refuse('payload must be a JSON object.')
  const entries = Object.entries(payloadRaw as Record<string, unknown>)
  if (summary && !entries.some(([key]) => key === 'memoryMode')) entries.push(['memoryMode', 'summary'])
  if (entries.length > JOB_PAYLOAD_MAX_KEYS) return refuse(`payload may carry at most ${JOB_PAYLOAD_MAX_KEYS} keys.`)
  const payload: Record<string, JobPayloadValue> = {}
  for (const [key, value] of entries) {
    if (!KEY_SHAPE.test(key)) return refuse('payload keys are letters, digits, ".", "_" or "-", at most 64 characters.')
    if (value === null || typeof value === 'boolean') payload[key] = value
    else if (typeof value === 'number' && Number.isFinite(value)) payload[key] = value
    else if (typeof value === 'string' && value.length <= JOB_PAYLOAD_MAX_STRING) payload[key] = value
    else {
      return refuse(
        `payload.${key} must be a string of at most ${JOB_PAYLOAD_MAX_STRING} characters, a finite number, true, false or null.`,
      )
    }
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > JOB_PAYLOAD_MAX_BYTES) {
    return refuse(`payload is over ${JOB_PAYLOAD_MAX_BYTES} bytes.`)
  }
  if (type === 'room-reconstruct' && payload.mapAnything !== undefined && typeof payload.mapAnything !== 'boolean') {
    return refuse('Choose true or false for the optional MapAnything estimate.')
  }
  if (type === 'grounded-sam2') {
    if (payload.source === MASK_SAVE_SOURCE) return refuse('The scan-save source is reserved for automatic masks.')
    const problem = maskRequestProblem(payload)
    if (problem) return refuse(problem)
  }
  if (type === 'object-mesh') {
    const problem = meshRequestProblem(payload)
    if (problem) return refuse(problem)
  }
  // A reviewed pair is created only by the comparison endpoint, never this generic jobs API.
  if (type === 'memory-push' && 'roomReview' in payload) return refuse('Review both visits in the editor first.')
  // The server's own mark on a push it queued by itself (server/memory_keep.ts).
  if (type === 'memory-push' && 'keepVersion' in payload) return refuse('keepVersion is set by the server.')
  if (type === 'memory-push' && payload['memoryMode'] !== undefined && payload['memoryMode'] !== 'summary') {
    return refuse('Use payload.memoryMode = "summary" for label counts or omit it for a full push.')
  }
  return { ok: true, type: type as WorldJobType, scanId, payload }
}

// ── How many may wait ────────────────────────────────────────────────────────

/**
 * Jobs a world may hold waiting before POST /worlds/:slug/jobs refuses a new one. Each waiting job keeps its payload in
 * the world file, which every read parses and every job change rewrites. The bounded history keeps every waiting job
 * (trimWorldJobHistory) and the pump runs one job at a time, so before this bound a request with a new scanId, prompt
 * or file each time added one more behind a job of hours, without end. The bound is the history's own because the
 * Memory send queues one job for each scan of a Place at once (src/ui/fp/share.ts). A request that a waiting job
 * already does is answered with that job however many wait. A job the server queues itself (an upload's, a chain's)
 * is queued whatever the count. It still counts toward it.
 *
 * Written out rather than read from world_job_pump.ts, which a test holds it equal to. The pump imports
 * scan_job_guard.ts, which imports this module, so when the pump is loaded first this line runs before the pump has
 * set its constant, and reading it there throws.
 */
export const JOB_REQUEST_MAX_WAITING = 200

/**
 * Whether `jobs` already holds as many waiting jobs as a request may add to (`JOB_REQUEST_MAX_WAITING`). A queued job
 * that `isLost` says nothing will run (isLostWorldJob) waits for nothing and is not counted: it is failed only after the
 * next job of its world has run, so counting it could leave a world refusing every request until a restart.
 */
export function jobQueueIsFull<J extends Pick<WorldJob, 'status'>>(
  jobs: readonly J[],
  isLost: (job: J) => boolean = () => false,
): boolean {
  let waiting = 0
  for (const job of jobs) if (job.status === 'queued' && !isLost(job)) waiting += 1
  return waiting >= JOB_REQUEST_MAX_WAITING
}

// ── F-04 ─────────────────────────────────────────────────────────────────────

/**
 * Whether a request for this job sends data off this server or deletes it: a PhysAg3D asset (a keyframe goes to the
 * agent service), a memory push (the scan goes to Companion Memory), an address lookup (the scan's 11 m square goes to
 * OpenCage, through the Hub or directly) and a keyframe purge that is not a dry run (only an
 * explicit `dryRun: false` deletes, server/keyframe_retention.ts). On an install without strict world auth these need
 * an editor-or-better member token or a Companion session; every other type keeps the open default.
 */
export function jobNeedsCredential(type: WorldJobType, payload: Record<string, unknown> | undefined): boolean {
  if (type === 'thing-interactive-asset' || type === 'memory-push' || type === 'scan-address') return true
  return type === 'keyframe-purge' && payload?.['dryRun'] === false
}

/** The 401 such a request gets without one, in words that say what to do. */
export function credentialRequiredMessage(type: WorldJobType): string {
  const what = type === 'keyframe-purge'
    ? 'deletes camera frames'
    : type === 'memory-push'
    ? 'sends this scan to Companion Memory, off this server'
    : type === 'scan-address'
    ? 'can send this scan\'s position, rounded to about 11 m, to an address lookup off this server'
    : 'sends a keyframe to the PhysAg3D service, off this server'
  return `${type} ${what}, so it needs an editor token (open the editor from its share link) or a Companion sign-in.`
}
