/**
 * memory_push.ts — push a finished scan into Companion Memory (CI-Server).
 *
 * A scan is spatial memory: a room, when it was captured, where it is on Earth,
 * and what was found in it. This module ships that to the user's Companion
 * Memory appliance so it is recallable alongside the rest of their digital life.
 *
 * Wiring (CI-Hub marketplace install): the app declares
 *   "hub_integration": { "memory": { "url_env": "CI_SERVER_URL",
 *                                    "token_env": "CI_SERVER_TOKEN",
 *                                    "url_style": "api_base" } }
 * and the Hub injects the resolved Companion Memory API base plus a minted,
 * memory-scoped API key once the user connects the app. Inert until both are
 * present, so a stock install (and every existing deployment) is unaffected.
 *
 * Why an API key and not our Portal token: CI-Server's PORTAL_OIDC_AUDIENCE
 * allowlist is `ci-server,ci-hub,ci-import-tools,ci-browser-extension` — a
 * Portal JWT minted for `aud: ci-web-xr-scan` is rejected at jwtVerify. The
 * brokered key (sent as `x-api-key`) is the supported path for a third-party
 * app, matching how CI-Import-Tools pushes.
 *
 * URL shape: CI_SERVER_URL is the **API base** (`http://gateway:8642/api`).
 * The gateway rewrites `^/api/(.*)$ → /$1` and CI-Server sets no global route
 * prefix, so `${base}/v1/events` lands on the events controller. Do not "fix"
 * this by stripping /api — an operator-supplied external URL is passed through
 * verbatim and only the Hub knows whether a value is the brokered address.
 *
 * Wire contract (CI-Server main):
 *   POST {base}/files/upload   multipart field `files` → 200 [{ id }]
 *   POST {base}/v1/events      { events: [CaptureEvent] } → { ingested, duplicate, rejected }
 *   POST {base}/v1/ingest/finish  { stages: ['promote_observation'] } → promotes this scan's
 *                              sightings now, instead of at Memory's nightly run. Best effort:
 *                              the event is already recorded, so a failure here is logged and
 *                              the push still succeeds.
 * Idempotency is (source_system, source_id); re-pushing an unedited scan counts as
 * `duplicate` rather than erroring, so a retried job is safe. A changed scan (its Tags, a
 * resave of its capture, or an edit of it in the editor) goes under a new source_id, so
 * the change arrives as a new event (see `memorySourceId` and `nextSourceId`).
 *
 * Each detected object travels as a full oriented box — centre, orientation,
 * 3D extent (metres and whole millimetres), detector confidence and vote count
 * — qualified by a sibling `object_extents` block naming its frame of
 * reference and the detector's parameters. See "Detected objects" below for why
 * both halves are mandatory.
 *
 * What a scan ships as, in one place — a Place with Things in it:
 *   glb_file_id / glb_filename   the mesh, uploaded as an attachment
 *   splat                        the trained Gaussian splat: one uploaded
 *                                artifact plus a reference to every encoding
 *                                that exists on disk (see "Splat artifacts")
 *   spatial_frame                what makes any of the above metric — the
 *                                Umeyama fit out of SfM space into the Place's
 *                                project frame (see "Spatial frame")
 *   objects / object_extents     splat_analyzer's oriented boxes, in the splat
 *                                frame, plus that same box's pose and size in
 *                                the project frame when the frame above says a
 *                                length can be converted at all
 *   mesh_objects                 the detections gltf.ts recorded during
 *                                capture: label, world position, confidence,
 *                                and each object's facts in ci.objects names
 *                                (see "Capture-time detections"), with what a
 *                                person did to them in the editor laid over
 *                                (TAM-2); Memory promotes them to sightings
 *   location                     where on Earth the whole thing sits, as
 *                                the phone fixed it at capture
 *   geo_pose                     where the scan sits now that people placed
 *                                it, heading from true north
 *                                (./memory_geo_pose.ts), when given one
 *   notes                        what a person wrote about the scan
 *   room                         the room of its Place the scan is filed
 *                                under, its area id and name, when it is in
 *                                one; the title goes by that name for a walk
 *                                (memoryScanName)
 */
import type { Context, Hono } from 'hono'
import type {
  GeoPose,
  ProjectGeoreference,
  Quat,
  ScanManifest,
  SplatAlignManifest,
  SplatDetectManifest,
  SplatFinishManifest,
  SplatTrainManifest,
  Vec3,
} from '../src/world/types.ts'
import { type DetectObjectRecord, parseDetectRecords } from '../src/world/detect-objects.ts'
import { asScaleKind, type ScaleKind, scaleKindOfScan } from '../src/world/scale-mode.ts'
import { floorPlanLine, memoryFloorPlan } from './memory_floor_plan.ts'
import { splatPoseFrame } from '../src/world/splat-frame.ts'
import { georeferenceBlock } from '../src/world/georef.ts'
import { shownScanName, type ScanNameAbout } from '../src/world/scan-name.ts'
import { factSourcesToMemory, factsToMemoryProperties } from '../src/shared/object-facts.ts'
import { createHash, createHmac } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { isNotFound, readBytes } from './fs_util.ts'
import { MEASURED_BOX_BASES, readSidecarDetections, type SidecarDetection } from './world/sidecar_detections.ts'
import { legacyObjectName } from '../src/shared/object-id.ts'
import { noObjectEdits, type ObjectEdit, type ScanObjectEdits } from '../src/shared/scan-object-edits.ts'
import { capText, MAX_CATEGORY_CHARS, MAX_LABEL_CHARS, MAX_NOTES_CHARS } from '../src/shared/tag-limits.ts'
import { applyFactsPatch, isFactsEmpty } from '../src/shared/object-facts.ts'
import { applyTagFieldsPatch } from '../src/shared/tag-fields.ts'
import { multiplyQuat, tagMotion } from '../src/shared/object-move.ts'
import { hasGeoPose, transformPoint } from '../src/world/geo.ts'
import { readScanTagFrames, type ScanTagFrames } from './world/scan_tag_frames.ts'
import { isFileBackedScan } from './world/world_prune.ts'
import { memoryLabelSummary } from './memory_summary.ts'
import { HUB_ALLOWED_HOSTS_VARIABLE, HUB_APP_HOST_VARIABLES } from './host_check.ts'
import type { QuestFrameTags } from '../src/shared/quest-frame-tags.ts'
import { memoryGeoPose, type ScanGeoPoseInput } from './memory_geo_pose.ts'

// ── Config ────────────────────────────────────────────────────────────────────

export interface MemoryPushConfig {
  /** True only when both a base URL and a token are present. */
  enabled: boolean
  /** Companion Memory API base, e.g. http://gateway:8642/api (no trailing slash). */
  baseUrl: string
  /** Memory-scoped API key, sent as `x-api-key`. */
  token: string
  /** `source_system` on every ingested event — the idempotency namespace. */
  sourceSystem: string
  /** Per-request timeout in ms. */
  timeoutMs: number
  /**
   * Refuse to upload any attachment larger than this (bytes) — the GLB and the
   * splat artifacts share the one cap. The event still goes, carrying the
   * filename and size of whatever was too big to send.
   */
  maxUploadBytes: number
  /**
   * The app runs on a Companion Hub: one of the names a Hub sets for every app is there (server/host_check.ts). There
   * the Hub connects Memory (its Connect Memory button), so GET /memory/status says so to a phone with none.
   */
  onHub?: boolean
}

export function configFromEnv(env: (k: string) => string | undefined = (k) => process.env[k]): MemoryPushConfig {
  const baseUrl = (env('CI_SERVER_URL') ?? '').trim().replace(/\/+$/, '')
  const token = (env('CI_SERVER_TOKEN') ?? '').trim()
  const maxRaw = Number(env('MEMORY_PUSH_MAX_UPLOAD_BYTES') ?? '')
  const timeoutRaw = Number(env('MEMORY_PUSH_TIMEOUT_MS') ?? '')
  return {
    enabled: baseUrl.length > 0 && token.length > 0,
    baseUrl,
    token,
    sourceSystem: (env('MEMORY_PUSH_SOURCE_SYSTEM') ?? 'companion-scan').trim() || 'companion-scan',
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 120_000,
    // CI-Server accepts up to 10 GiB; cap far lower by default — a room scan is
    // megabytes, and a runaway file would otherwise stall the job for minutes.
    maxUploadBytes: Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 512 * 1024 * 1024,
    onHub: [HUB_ALLOWED_HOSTS_VARIABLE, ...HUB_APP_HOST_VARIABLES].some((name) => (env(name) ?? '').trim() !== ''),
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MemoryPushResult {
  /** CI-Server file id for the uploaded GLB, or null when it was skipped. */
  glbFileId: string | null
  /** Why the GLB upload was skipped, when it was. */
  glbSkippedReason?: string
  eventIngested: number
  eventDuplicate: number
  detectionCount: number
  /** How many of those detections shipped a 3D extent (the rest are label + position only). */
  extentCount: number
  /** Splat artifacts referenced in the payload (found on disk), uploaded or not. */
  splatArtifactCount: number
  /** CI-Server file ids for the splat artifacts that were uploaded — at most one per push. */
  splatFileIds: string[]
  /** The 3D files Memory's event of this version is without: `glb`, `splat`, or none of them. */
  leftOut: string[]
  /** At least one missing file failed temporarily. Local limits and permanent refusals need a person's intervention. */
  retryFiles: boolean
  /** True only when a splat→project fit shipped that is trustworthy enough to convert lengths. */
  spatialFrameMetric: boolean
  /** Capture-time VLM detections shipped with a real world position. */
  meshObjectCount: number
  /**
   * The `source_id` used: the scan's version (memorySourceId: the scan id until a resave or an editor patch changes it),
   * with a revision once the scan has had Tags (see `nextSourceId`). Re-pushing the same scan with the same Tags gives the
   * same id, so it dedupes; a new version of the scan, or Tags that change or come back, get a new one.
   */
  sourceId: string
  /** Whether Memory was asked to promote the scan's sightings now. Never fails the push. */
  observationPromotion: ObservationPromotion
  /** False means Memory acknowledged this event but a later revision may need manual verification. */
  revisionSaved: boolean
}

/** The outcome of asking Memory to promote a scan's sightings now. */
export interface ObservationPromotion {
  ok: boolean
  /** Why it was not requested or did not succeed. Absent when it did. */
  reason?: string
}

export interface PushDeps {
  /** Only scheduled jobs may defer a previously refused file. A person can always ask to try it again. */
  automatic?: boolean
  /** Identity of the scan's owner, used only in the private receipt digest. */
  ownerSub?: string
  /** Only set by the explicit pair workflow after permission and alignment checks on both scans. */
  replay?: { visit: import('./room_replay.ts').RoomVisit; pairId: string }
  /** Use the same reviewed snapshot for tag edits and for each outbound request. */
  capture?: Record<string, unknown>
  assertCurrent?: () => Promise<void>
  scansDir: string
  readFile?: (path: string) => Promise<Uint8Array>
  readTextFile?: (path: string) => Promise<string>
  /** Writes this scan's push record, `<base>.memory-push.json`. */
  writeTextFile?: (path: string, text: string) => Promise<void>
  /**
   * Size of a file without reading it. Splat artifacts run to hundreds of
   * megabytes and most of them are only ever *referenced*, so the size that
   * decides upload-or-reference must not cost a full read first.
   */
  statFile?: (path: string) => Promise<{ size: number }>
  fetch?: typeof fetch
  /**
   * The job pump's deadline (server/world/world_job_pump.ts). Every request the push makes ends when it aborts, as
   * well as at its own timeout (F-27).
   */
  signal?: AbortSignal
  /**
   * The Place the scan belongs to, as far as where it is on Earth: its georeference (null when it has none) and the version it was
   * stored at. When given, an event that has a `spatial_frame` carries a `georeference` block in it, or an explicit null; a
   * georeference gives every scan one. An uncalibrated scan with no fit in a Place with none ships no `spatial_frame` at all, as
   * before. Absent, `spatial_frame` is exactly what it was before a Place could be georeferenced.
   */
  place?: { georeference: ProjectGeoreference | null; georefVersion: number }
  /**
   * Whether a person saved the scan's name, and the room it is filed in when `room` names none (ScanNameAbout,
   * src/world/scan-name.ts). The event's title names a scan with no name of its own after its room (memoryScanName). Absent,
   * a saved name that reads like its room's is not kept.
   */
  nameAbout?: ScanNameAbout
  /**
   * What people did to the scan's tags in the editor (src/shared/scan-object-edits.ts, TAM-2): applied to the capture's
   * detections before they are sent, and the objects added by hand sent with them. Absent, the capture is sent as uploaded.
   * Its `scanRevision` names the version sent: the last patch to the tags or to the scan itself (G23).
   */
  edits?: ScanObjectEdits
  /**
   * Where the scan is on Earth now that people placed it (G23): `scanGeoPoseOf(world, scan)` (src/world/scan-geo.ts), or the
   * geo-pose route's reply, read by ./memory_geo_pose.ts and sent as `geo_pose`, heading from true north. Absent or with no
   * pose, the event has no `geo_pose`: the capture's own fix still goes as `location`.
   */
  geoPose?: ScanGeoPoseInput | null
  /**
   * The room of its Place the scan is filed under (its `areaId`), as ./memory_snapshot.ts reads it from the Place. A walk's
   * scan is named after its file ("room-scan-<time>"), so the event goes by this name instead. Its payload names the room.
   * Absent or null for a scan in no room, whose event is what it was.
   */
  room?: { areaId: string; name: string } | null
}

/**
 * The version of a scan its event's `source_id` starts with: its scanId while the capture is as uploaded and unedited. A
 * scan stored over by a resave of its capture (`replacements` in its sidecar, server/world/scan_replace.ts) and one people
 * edited (`revision`, the last patch to its tags or to the scan itself: ScanObjectEdits.scanRevision, so a rename, new
 * notes, a move or a place on the map count) carries what changed after it, so the changed scan reaches Memory as a new
 * event of the same scan instead of being skipped as the one it already has. A scan with Tags has their revision after
 * it (nextSourceId).
 */
export function memorySourceId(scanId: string, replacements: number, revision: string | null): string {
  return scanId + (replacements > 0 ? `#r${replacements}` : '') + (revision ? `#${revision}` : '')
}

// ── Core push ─────────────────────────────────────────────────────────────────

function authHeaders(cfg: MemoryPushConfig): Record<string, string> {
  return { 'x-api-key': cfg.token }
}

/** Strip the token out of anything we log or return to a client. */
function redact(text: string, cfg: MemoryPushConfig): string {
  if (!cfg.token) return text
  return text.split(cfg.token).join('«redacted»')
}

// ── Uploads ───────────────────────────────────────────────────────────────────
//
// Every attachment — the GLB, and the splat artifact below it — goes through
// this one function against POST {base}/files/upload. One mechanism on purpose
// (ADR 0001): a second would carry its own size cap, its own auth header, and
// its own way of being wrong, and MEMORY_PUSH_MAX_UPLOAD_BYTES would then mean
// two different things depending on which artifact you asked about.

interface UploadOutcome {
  temporary?: boolean
  refused?: number
  /** CI-Server file id, or null when the upload did not happen or produced none. */
  id: string | null
  /** Why there is no id. Never thrown: an attachment must not cost the memory. */
  skippedReason?: string
}

/** One wording for "too big", whichever artifact hit the cap. */
function overLimitReason(label: string, bytes: number, cfg: MemoryPushConfig): string {
  return `${label} is ${bytes} bytes, over the ${cfg.maxUploadBytes} limit`
}

type Attachment = { name: string; label: string; bytes: Uint8Array; mime: string }
type FileReceipt = { digest: string; id: string | null; refused?: number }
type FileReceipts = Partial<Record<'glb' | 'splat', FileReceipt>>

/** Keep confirmed uploads of an incomplete event. Never reuse a file id for different bytes, a different scan or a
 * different Memory. A permanent refusal is remembered only while retrying its sibling in the background. */
function attachmentSender(cfg: MemoryPushConfig, doFetch: typeof fetch, scope: string, prior: FileReceipts | undefined, automatic: boolean) {
  const receipts: FileReceipts = {}
  const temporary = new Set<string>()
  async function send(file: Attachment): Promise<UploadOutcome> {
    const kind = file.mime === SPLAT_MIME ? 'splat' : 'glb'
    const previous = prior?.[kind]
    const bytes = createHash('sha256').update(file.bytes).digest('hex')
    // Bind the returned id too. Editing an on-disk receipt must never substitute another file.
    const digest = (id: string | null, refused?: number) => createHmac('sha256', cfg.token)
      .update(JSON.stringify([scope, file.name, file.mime, bytes, id, refused])).digest('hex')
    if (previous && previous.digest === digest(previous.id, previous.refused) && file.bytes.byteLength <= cfg.maxUploadBytes) {
      if (typeof previous.id === 'string' && previous.id.trim()) {
        receipts[kind] = previous
        return { id: previous.id }
      }
      if (automatic && previous.refused && Number.isInteger(previous.refused)) {
        receipts[kind] = previous
        return { id: null, skippedReason: `upload failed (HTTP ${previous.refused})` }
      }
    }
    let result: UploadOutcome
    try {
      result = await uploadFile(cfg, doFetch, file)
    } catch (error) {
      temporary.add(kind)
      throw error
    }
    if (result.temporary) temporary.add(kind)
    else if (result.id || result.refused) {
      receipts[kind] = { digest: digest(result.id, result.refused), id: result.id, ...(result.refused ? { refused: result.refused } : {}) }
    }
    return result
  }
  return { send, receipts, temporary }
}

async function uploadFile(
  cfg: MemoryPushConfig,
  doFetch: typeof fetch,
  file: Attachment,
): Promise<UploadOutcome> {
  if (file.bytes.byteLength > cfg.maxUploadBytes) {
    return { id: null, skippedReason: overLimitReason(file.label, file.bytes.byteLength, cfg) }
  }
  const form = new FormData()
  // readBytes hands back an ArrayBuffer-backed view, but a caller's type may
  // be widened to ArrayBufferLike (which a Blob part rejects). Cast rather than
  // copy — a re-alloc would double peak memory on a large mesh or splat.
  const part = file.bytes as unknown as NodeJS.BufferSource
  form.append('files', new File([part], file.name, { type: file.mime }))
  // Binary geometry has no text for the vision model to describe; skip that work.
  form.append('skipDescription', 'true')
  const resp = await doFetch(`${cfg.baseUrl}/files/upload`, {
    method: 'POST',
    headers: authHeaders(cfg),
    body: form,
    signal: AbortSignal.timeout(cfg.timeoutMs),
  })
  if (!resp.ok) {
    const body = redact(await resp.text().catch(() => ''), cfg).slice(0, 300)
    console.error(`[memory-push] ${file.label} upload failed: ${resp.status} ${body}`)
    const temporary = [408, 425, 429].includes(resp.status) || (resp.status >= 500 && ![501, 505].includes(resp.status))
    return { id: null, skippedReason: `upload failed (HTTP ${resp.status})`, ...(temporary ? { temporary } : { refused: resp.status }) }
  }
  const uploaded = await resp.json().catch(() => null) as Array<{ id?: string }> | null
  const id = uploaded?.[0]?.id ?? null
  return typeof id === 'string' && id.trim() ? { id } : { id: null, temporary: true, skippedReason: 'upload returned no file id' }
}

/** Read a pipeline-stage manifest sidecar, or null when it is absent or unreadable. */
async function readManifest<T>(
  readTextFile: (path: string) => Promise<string>,
  path: string,
): Promise<T | null> {
  try {
    const parsed = JSON.parse(await readTextFile(path)) as T | null
    // `typeof [] === 'object'`, so an array would sail through and be read as a
    // manifest whose every field is undefined — indistinguishable downstream
    // from a stage that ran and recorded nothing. A sidecar holding `[]` is a
    // sidecar this module cannot read, which is what `null` means here.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    // No such stage ran, or the sidecar predates/postdates this shape. Either
    // way the scan is still a memory — nothing here is required.
    return null
  }
}

// ── Splat artifacts ───────────────────────────────────────────────────────────
//
// A trained splat is the richest thing a scan produces — the mesh is a
// simplification of it — and it lands beside the scan in three encodings of the
// *same* radiance field:
//
//   <base>.splat.ply        raw INRIA 3DGS export from Brush (hundreds of MB)
//   <base>.compressed.ply   SuperSplat compressed PLY   (splat-finish)
//   <base>.sog              web-deliverable SOG bundle  (splat-finish, smallest)
//
// So exactly one is uploaded — the first that fits the cap in that reverse
// order, smallest first — and the others travel as filename + size, still
// served by the appliance from /scans/<filename>. Uploading all three would
// triple the transfer to say the same thing three times, and the raw PLY can
// outrun the request timeout on its own.

type SplatArtifactKind = 'sog' | 'compressed_ply' | 'splat_ply'

interface SplatArtifact {
  kind: SplatArtifactKind
  filename: string
  /** Size on disk, from stat. Null only if stat reported something non-numeric. */
  bytes: number | null
  fileId: string | null
  skippedReason?: string
}

/** Splats are opaque binaries to CI-Server's uploader, same as every non-glTF blob. */
const SPLAT_MIME = 'application/octet-stream'

/**
 * Which splat artifacts actually exist for this scan, in delivery-preference
 * order.
 *
 * Names come from the train/finish manifests when those ran, and from the
 * conventional `<base>.<suffix>` names when they did not (a hand-placed splat,
 * or a manifest written before this module existed) — but an artifact is only
 * referenced once `stat` says the file is there. A manifest records what a run
 * *produced*; only the filesystem knows what survived, and shipping a filename
 * the disk does not have hands the consumer a 404 dressed as a reference.
 */
async function discoverSplatArtifacts(
  base: string,
  scansDir: string,
  statFile: (path: string) => Promise<{ size: number }>,
  train: SplatTrainManifest | null,
  finish: SplatFinishManifest | null,
): Promise<SplatArtifact[]> {
  const candidates: Array<{ kind: SplatArtifactKind; filename: string }> = []
  const add = (kind: SplatArtifactKind, value: string | null | undefined) => {
    if (!value) return
    // Manifests store basenames relative to SCANS_DIR; take the last segment
    // anyway so a manifest that recorded a path cannot walk out of the dir.
    const filename = value.split(/[\\/]/).pop() ?? ''
    if (!filename || filename.startsWith('.') || candidates.some((c) => c.filename === filename)) return
    candidates.push({ kind, filename })
  }
  add('sog', finish?.sogPath)
  add('sog', `${base}.sog`)
  add('compressed_ply', finish?.compressedPlyPath)
  add('compressed_ply', train?.compressedPlyPath)
  add('compressed_ply', `${base}.compressed.ply`)
  add('splat_ply', train?.plyPath)
  add('splat_ply', `${base}.splat.ply`)

  const found: SplatArtifact[] = []
  for (const c of candidates) {
    let bytes: number | null = null
    try {
      const info = await statFile(`${scansDir}/${c.filename}`)
      bytes = typeof info?.size === 'number' ? info.size : null
    } catch {
      continue // not on disk
    }
    found.push({ kind: c.kind, filename: c.filename, bytes, fileId: null })
  }
  return found
}

/**
 * Attach the best splat we have, mutating the chosen artifact in place with its
 * file id or the reason there isn't one.
 *
 * Best-effort exactly like the GLB: an oversized, missing or rejected splat
 * leaves a reason on the reference and nothing else — the event still records
 * the capture.
 */
async function attachSplatArtifact(
  cfg: MemoryPushConfig,
  send: (file: Attachment) => Promise<UploadOutcome>,
  readFile: (path: string) => Promise<Uint8Array>,
  scansDir: string,
  artifacts: SplatArtifact[],
): Promise<void> {
  for (const artifact of artifacts) {
    if (artifact.bytes !== null && artifact.bytes > cfg.maxUploadBytes) {
      // Too big to send, but still worth naming — try the next encoding, which
      // is the reason the preference order runs smallest-first.
      artifact.skippedReason = overLimitReason(artifact.filename, artifact.bytes, cfg)
      continue
    }
    try {
      const bytes = await readFile(`${scansDir}/${artifact.filename}`)
      const out = await send({
        name: artifact.filename,
        label: artifact.filename,
        bytes,
        mime: SPLAT_MIME,
      })
      artifact.fileId = out.id
      if (out.skippedReason) artifact.skippedReason = out.skippedReason
    } catch (err) {
      artifact.skippedReason = `upload error: ${redact(String(err), cfg).slice(0, 200)}`
      console.warn(`[memory-push] splat ${artifact.filename}: ${artifact.skippedReason}`)
    }
    // One attempt, whatever came of it. A server that refused the smallest
    // encoding will not be talked into the 400 MB one.
    return
  }
}

/** One artifact on the wire. A null `file_id` means "on the appliance, not attached here". */
function splatArtifactWire(a: SplatArtifact) {
  return {
    kind: a.kind,
    filename: a.filename,
    ...(a.bytes !== null ? { bytes: a.bytes } : {}),
    file_id: a.fileId,
    ...(a.skippedReason ? { skipped_reason: a.skippedReason } : {}),
  }
}

/**
 * The splat block: what was trained, what it was finished into, and where each
 * encoding is. Counts come off the manifests rather than being recomputed —
 * nothing here opens a PLY.
 */
function splatBlock(
  train: SplatTrainManifest | null,
  finish: SplatFinishManifest | null,
  artifacts: SplatArtifact[],
) {
  return {
    artifacts: artifacts.map(splatArtifactWire),
    /** Gaussians in the trained PLY — the splat's own "point count". */
    gaussian_count: train?.gaussianCount ?? null,
    /** Keyframes the trainer was fed. */
    frame_count: train?.frameCount ?? null,
    train_tool: train?.tool ?? null,
    train_status: train?.status ?? null,
    trained_at: train?.createdAt ?? null,
    finish_tool: finish?.tool ?? null,
    finish_status: finish?.status ?? null,
    finished_at: finish?.createdAt ?? null,
  }
}

// ── Spatial frame ─────────────────────────────────────────────────────────────
//
// Structure-from-motion reconstructs only up to an unknown scale: the splat's
// own numbers have no metres in them, sit at an arbitrary origin, and point an
// arbitrary way. The `splat-align` job's Umeyama fit (SplatAlignManifest) is
// what supplies the missing seven degrees of freedom, and its `scale` is the
// single field that makes any downstream distance real.
//
// Per ADR 0005 rule 3 a status claiming verification must be backed by a
// measurement, so nothing here is converted into metres unless the fit reports
// a residual *and* that residual is inside the tolerance the fit itself was run
// with. A fit that converged badly is a wrong answer, not a rounded one.

interface MetricFit {
  scale: number
  /**
   * Row-major 4x4 splat→project, or null when the manifest carried none — or
   * carried one whose 3x3 block is not a uniform scale times a *proper*
   * rotation. A sheared, non-uniform or reflected block can still move a point,
   * but it has no single rotation to hand an orientation, and a position that
   * made the trip beside a quaternion that did not is one pose in two frames.
   * So the whole transform is dropped rather than half-applied.
   */
  transform: number[] | null
  /**
   * That transform's rotation as an xyzw quaternion. Non-null exactly when
   * `transform` is — they are extracted together or not at all.
   */
  rotationQuat: Quat | null
  residualM: number
}

/** A 16-number row-major matrix, or null. Anything else is not a transform. */
function matrix16(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 16) return null
  return value.every((n) => typeof n === 'number' && Number.isFinite(n)) ? value as number[] : null
}

/**
 * The transform a fit may put boxes in the Place's frame by: its `projectTransform` when it determined where the scan sits in the
 * Place (its heading and origin), and none when it did not. A fit that did not (a scan the commit left outside the Place's frame,
 * whose calibration is its own pair's, or the known-distance tier) sizes the scan and says nothing in the Place's frame, so no
 * position is claimed in it. A manifest with no `determined` block is an older whole-path fit and is taken as it always was.
 */
function placementTransform(align: SplatAlignManifest | null): number[] | null {
  if (!align) return null
  const placed = !align.determined || (align.determined.heading === true && align.determined.origin === true)
  return placed ? matrix16(align.projectTransform) : null
}

/**
 * A scan calibrated in the AR runtime's own unit (src/world/scale-mode.ts). Nothing measured in that unit is sent as metres
 * or millimetres. A scan that records no unit is labelled as it always was.
 */
function inRuntimeUnit(scan: ScanManifest): boolean {
  return scaleKindOfScan(scan) === 'arbitrary'
}

/**
 * The unit a splat-align fit gives the numbers in this push, or null when it says nothing about them. The fit carries the
 * pose solver's frame into the Place, so it is not for a splat trained on the phone's poses (src/world/splat-frame.ts), and
 * a fit to a session in the AR runtime's own unit is not metres (src/world/scale-mode.ts). A tape measure sizes any session.
 */
function fitUnit(
  align: SplatAlignManifest | null,
  scan: ScanManifest,
  train: SplatTrainManifest | null,
  detect: SplatDetectManifest | null,
): ScaleKind | null {
  if (!align) return null
  // With no trained splat, or detections made on LingBot's cloud for want of one, the numbers are the solver's own.
  const solversOwn = train?.status !== 'ok' || detect?.input === 'lingbot-point-cloud'
  const frame = solversOwn ? 'solver' : splatPoseFrame(train, align)
  if (frame === 'capture' || frame === 'mixed') return null
  const unit = align.tool === 'known-distance' ? 'metric' : asScaleKind(align.scaleKind) ?? scaleKindOfScan(scan)
  return unit === 'metric' || unit === 'estimated-metric' ? unit : null
}

/**
 * The fit, only if it may be trusted to convert a length. Every gate here is a
 * number the aligner itself recorded — none of them is a default standing in
 * for a measurement that was never made.
 */
function metricFit(align: SplatAlignManifest | null): MetricFit | null {
  if (!align || align.status !== 'ok') return null
  const params = align.params ?? ({} as SplatAlignManifest['params'])
  const scale = align.scale
  const residualM = align.residualM
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return null
  // No residual means the fit never reported how wrong it is; that is not a
  // pass, so it does not become metres.
  if (typeof residualM !== 'number' || !Number.isFinite(residualM)) return null
  if (typeof params.maxResidualM === 'number' && residualM > params.maxResidualM) return null
  if (typeof params.minCorrespondences === 'number' && (align.correspondenceCount ?? 0) < params.minCorrespondences) {
    return null
  }
  const transform = placementTransform(align)
  const rotationQuat = transform ? similarityRotationQuat(transform) : null
  return { scale, transform: rotationQuat ? transform : null, rotationQuat, residualM }
}

/**
 * The rotation inside a similarity's 3x3 block, as an xyzw quaternion, or null
 * when the block is not one.
 *
 * `projectTransform` is s·R — splat-align folds the Umeyama scale into the
 * rotation — so each row has length s and R is the block with its rows
 * normalised. Every step of that is checked rather than assumed, because this
 * matrix arrives as sixteen numbers from a sidecar on disk: the row lengths
 * must agree (a non-uniform scale has no single s), the rows must be mutually
 * orthogonal (a shear has no rotation to extract), and the determinant must be
 * positive (no quaternion represents a reflection). Failing any of them the
 * caller ships no project-frame pose at all, which is the honest answer;
 * shipping a quaternion derived from a matrix that is not a rotation would be
 * a plausible-looking wrong orientation.
 */
function similarityRotationQuat(m: number[]): Quat | null {
  const rows: Vec3[] = [
    { x: m[0], y: m[1], z: m[2] },
    { x: m[4], y: m[5], z: m[6] },
    { x: m[8], y: m[9], z: m[10] },
  ]
  const lengths = rows.map((r) => Math.hypot(r.x, r.y, r.z))
  const min = Math.min(...lengths)
  const max = Math.max(...lengths)
  // 1e-6 relative: far tighter than any non-uniform scale worth the name, far
  // looser than the rounding in a matrix that was built as s·R.
  if (!(min > 0) || (max - min) / max > 1e-6) return null

  const [a, b, c] = rows.map((r, i) => ({ x: r.x / lengths[i], y: r.y / lengths[i], z: r.z / lengths[i] }))
  const dot = (p: Vec3, q: Vec3) => p.x * q.x + p.y * q.y + p.z * q.z
  if (Math.abs(dot(a, b)) > 1e-6 || Math.abs(dot(a, c)) > 1e-6 || Math.abs(dot(b, c)) > 1e-6) return null
  // det = a · (b × c) for a row-major matrix with these rows.
  const det = a.x * (b.y * c.z - b.z * c.y) - a.y * (b.x * c.z - b.z * c.x) + a.z * (b.x * c.y - b.y * c.x)
  if (!(det > 0)) return null

  // Shepperd's method: pick the branch whose denominator is largest, so the
  // division never happens near zero.
  const trace = a.x + b.y + c.z
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2
    return { x: (c.y - b.z) / s, y: (a.z - c.x) / s, z: (b.x - a.y) / s, w: 0.25 * s }
  }
  if (a.x > b.y && a.x > c.z) {
    const s = Math.sqrt(1 + a.x - b.y - c.z) * 2
    return { x: 0.25 * s, y: (a.y + b.x) / s, z: (a.z + c.x) / s, w: (c.y - b.z) / s }
  }
  if (b.y > c.z) {
    const s = Math.sqrt(1 + b.y - a.x - c.z) * 2
    return { x: (a.y + b.x) / s, y: 0.25 * s, z: (b.z + c.y) / s, w: (a.z - c.x) / s }
  }
  const s = Math.sqrt(1 + c.z - a.x - b.y) * 2
  return { x: (a.z + c.x) / s, y: (b.z + c.y) / s, z: 0.25 * s, w: (b.x - a.y) / s }
}

/** Hamilton product (xyzw): rotation `a` applied on top of rotation `b`. */
function quatMul(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  }
}

/**
 * A unit quaternion, or null when there is no orientation in there to
 * normalise. The sidecar's quaternions are the analyzer's own and are not
 * guaranteed normalised; composing an unnormalised one would scale the result.
 */
function unitQuat(q: Quat): Quat | null {
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return n > 0 ? { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n } : null
}

/** Uniform scale: a side length in SfM units × scale is that side length in metres. */
function scaleVec(v: Vec3, scale: number): Vec3 {
  return { x: v.x * scale, y: v.y * scale, z: v.z * scale }
}

/**
 * Row-major 4x4 × point. Row-major because SplatAlignManifest.projectTransform
 * pins that convention — reading it column-major silently transposes, which
 * looks like a plausible pose rather than an error.
 */
function applyTransform(m: number[], p: Vec3): Vec3 {
  return {
    x: m[0] * p.x + m[1] * p.y + m[2] * p.z + m[3],
    y: m[4] * p.x + m[5] * p.y + m[6] * p.z + m[7],
    z: m[8] * p.x + m[9] * p.y + m[10] * p.z + m[11],
  }
}

/**
 * How this scan sits in metres, and how much that claim is worth.
 *
 * `metric` is the field to branch on: false means nothing in this event
 * converts a splat-space length into a real one, whatever `scale` happens to
 * say. The project frame is the Place's own metric frame — *not* the ENU frame
 * `location` is expressed in; relating the two is the geo-anchoring work, not
 * this fit.
 */
function spatialFrame(
  align: SplatAlignManifest | null,
  scan: ScanManifest,
  fit: MetricFit | null,
  unit: ScaleKind | null,
  place: PushDeps['place'],
) {
  const params = align?.params ?? ({} as SplatAlignManifest['params'])
  // A fit of another frame than the numbers here, or in a unit that is not metres, converts nothing (`fitUnit`).
  const numbers = unit ? align : null
  return {
    // A fit is metres. Without one the project frame is in the scan's own unit.
    units: !fit && inRuntimeUnit(scan) ? 'arbitrary' : 'm',
    frame: 'project',
    /** Only true when the fit converged, scaled positively, and measured itself inside tolerance. */
    metric: fit !== null,
    /** Multiply a splat/SfM-space length by this to get metres. */
    scale: numbers?.scale ?? null,
    /** RMS of the fitted correspondence, in metres. Large = the fit is wrong, not imprecise. */
    residual_m: numbers?.residualM ?? null,
    /** `estimated-metric` when the metres are the AR runtime's estimate of them (8th Wall absolute scale). */
    ...(fit ? { scale_kind: unit } : {}),
    max_residual_m: params.maxResidualM ?? null,
    correspondence_count: align?.correspondenceCount ?? null,
    min_correspondences: params.minCorrespondences ?? null,
    project_transform: placementTransform(numbers),
    transform_convention:
      'row-major 4x4 mapping the splat/SfM frame into the Place project frame, scale already folded in',
    /** Which calibration tier supplied the metric side of the fit. */
    calibration_method: align?.calibrationMethod ?? null,
    /** The scan's own calibration, which is what that tier refers to. */
    scan_calibration_method: scan.calibrationMethod ?? null,
    scan_calibration_status: scan.calibrationStatus ?? null,
    fit_tool: align?.tool ?? null,
    fit_status: align?.status ?? null,
    fit_at: align?.createdAt ?? null,
    splat_path: align?.plyPath ?? null,
    // Where the Place's frame is on Earth: the origin (the Place frame's landmark), the TRUE bearing of the frame's +Z axis, how sure
    // each is and who set it, or an explicit null when the Place has none. Only when the caller says which Place this is.
    ...(place ? { georeference: georeferenceBlock(place.georeference, place.georefVersion) } : {}),
    caveat:
      'The project frame is the Place metric frame, not the ENU frame `location` uses — this fit '
      + 'does not place the splat on Earth. `georeference`, when present and not null, relates the Place '
      + 'metric frame to the Earth (its origin and the true bearing of its +Z axis, approximate to the '
      + 'accuracy it states); null means the Place has none. When `metric` is false nothing in this event '
      + 'converts a splat-space length to metres, and `scale` must not be used to try.',
  }
}

// ── Capture-time detections (the mesh side) ───────────────────────────────────
//
// A second, older population of Things: the detections the capture session
// resolved into world space, which src/export/gltf.ts writes into the upload
// sidecar `<base>.json` as `detections: [{ label, confidence, worldPos, ... }]`.
// They are deliberately NOT merged into `objects` above — that is
// splat_analyzer's output in the splat frame, a different producer with a
// different contract (see src/world/detect-objects.ts), and fusing the two
// would produce one list whose entries mean two different things.
//
// Companion Memory's `promote.observation` stage reads `mesh_objects` too, as
// sightings of the same shape as `objects`, in the frame `mesh_object_frame` names.
// Everything below is carried in full, so Memory can use every field it is sent.
//
// From 0.2.2 a sidecar entry also carries the object's facts in Memory's names
// (src/shared/object-facts.ts): each entry ships them snake_case, as ci.objects
// names its columns (factsToMemoryProperties), with `facts_source` saying which
// came from the vision model ('vision': an estimate), a scene box ('measured') or
// a person ('user'). It also carries who made it (`origin`) and who chose its
// label (`label_source`), so Memory can rank a person's answer over the model's.
//
// The GLB's detection boxes are not read here and must not be: gltf.ts sizes an
// estimated box from a 2D bbox fraction or from the box at the hit distance, and
// those sizes are invented. The one extent that is forwarded is a measured one: an
// `obb` whose basis is a scene volume or a scene mesh (a Space Setup table, a
// labelled room mesh), which the AR runtime measured. Its full side lengths go as
// `extent_m` and its orientation as `rotation`; an estimated `obb` is never sent.
//
// The sidecar is read by server/world/sidecar_detections.ts, the reader thing
// correspondence uses too, so the two can no longer disagree on what an entry is.

/**
 * JSON with object keys sorted at every depth and undefined members dropped, so the same
 * data always encodes to the same bytes, whatever order it was built in.
 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const members = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`)
    return `{${members.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * The revision of a scan's Tags: a short hash of exactly the entries sent for them. The same Tags
 * give the same revision, so a re-push dedupes; a changed Tag (label, position, facts, box) gives a
 * new one, so the edit arrives as its own event instead of being dropped as a duplicate.
 */
function meshRevision(meshObjects: readonly unknown[]): string {
  return createHash('sha256').update(stableJson(meshObjects)).digest('hex').slice(0, 12)
}

/**
 * What a scan's last successful push sent for its Tags, kept beside the GLB as `<base>.memory-push.json`.
 * `scanId` says which scan wrote it, so a record left by a deleted scan is not taken for a new upload's.
 */
interface MemoryPushRecord {
  scanId: string
  /** The `source_id` that push sent. */
  sourceId: string
  /** The scan's version that push sent (`memorySourceId`); a record without one was written for the plain scan id. */
  version?: string
  /** `meshRevision` of the Tags that push sent: the revision of `[]` when it sent none. */
  meshRevision: string
  /** Whether that push sent any Tags. */
  hadTags: boolean
  /** Also distinguish changes to the scan's georeference, trained assets or resolved detector results. */
  contextRevision?: string
  /** The 3D files that event is without (`glb`, `splat`). Absent when it has them all, and on an older record. */
  leftOut?: string[]
  /** Private to Scan. An upload receipt only applies to this destination and scan owner. */
  scope?: string
  receipts?: FileReceipts
}

/** The record as this scan wrote it, or null when the file is absent, malformed, or another scan's. */
function recordOf(value: unknown, scanId: string): MemoryPushRecord | null {
  if (value == null || typeof value !== 'object') return null
  const record = value as Partial<MemoryPushRecord>
  if (
    record.scanId !== scanId ||
    typeof record.sourceId !== 'string' ||
    typeof record.meshRevision !== 'string' ||
    typeof record.hadTags !== 'boolean'
  ) {
    return null
  }
  return {
    scanId,
    sourceId: record.sourceId,
    ...(typeof record.version === 'string' ? { version: record.version } : {}),
    meshRevision: record.meshRevision,
    hadTags: record.hadTags,
    ...(typeof record.contextRevision === 'string' ? { contextRevision: record.contextRevision } : {}),
    ...(Array.isArray(record.leftOut) ? { leftOut: record.leftOut } : {}),
    ...(typeof record.scope === 'string' ? { scope: record.scope, receipts: record.receipts } : {}),
  }
}

/**
 * The `source_id` for this push of the scan's `version` (memorySourceId). Memory dedupes on (source_system, source_id),
 * so the id must change when the scan or its Tags change, and must not come back when the Tags return to an earlier
 * state: that return would be dropped as a duplicate of the first push.
 *
 * With no record of an earlier push, the id is the version, with the Tags' revision added when the scan has Tags: for a
 * scan nobody changed, the id every scan has always had. With a record, the same version and Tags as the last push keep
 * its id, so a re-push dedupes, unless it brings a 3D file that push went without. Anything else gets an id that hashes the
 * last push's id with the Tags' revision.
 */
function nextSourceId(
  scanId: string,
  version: string,
  previous: MemoryPushRecord | null,
  meshObjects: readonly unknown[],
  contextRevision?: string,
  without: readonly string[] = [],
): string {
  const revision = meshRevision(meshObjects)
  if (previous == null) return meshObjects.length ? `${version}:${revision}` : version
  if (previous.meshRevision === revision && (previous.version ?? scanId) === version &&
    (!previous.contextRevision || previous.contextRevision === contextRevision) &&
    (previous.leftOut ?? []).every((file) => without.includes(file))) return previous.sourceId
  const chained = createHash('sha256').update(`${previous.sourceId}|${revision}`).digest('hex').slice(0, 12)
  return `${version}:${chained}`
}

/**
 * Asks Memory to promote this scan's sightings now, through `POST /v1/ingest/finish`, instead of
 * at its nightly run. Best effort: the event is already recorded when this runs, so every failure
 * is logged and reported in the result, and none of them fails the push.
 */
async function requestObservationPromotion(cfg: MemoryPushConfig, doFetch: typeof fetch): Promise<ObservationPromotion> {
  try {
    const resp = await doFetch(`${cfg.baseUrl}/v1/ingest/finish`, {
      method: 'POST',
      headers: { ...authHeaders(cfg), 'Content-Type': 'application/json' },
      body: JSON.stringify({ stages: ['promote_observation'] }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    })
    if (!resp.ok) {
      const reason = `HTTP ${resp.status}: ${redact(await resp.text().catch(() => ''), cfg).slice(0, 300)}`
      console.warn(`[memory-push] observation promotion not requested (${reason})`)
      return { ok: false, reason }
    }
    return { ok: true }
  } catch (err) {
    const reason = `error: ${redact(String(err), cfg).slice(0, 200)}`
    console.warn(`[memory-push] observation promotion not requested (${reason})`)
    return { ok: false, reason }
  }
}

/**
 * One capture-time detection on the wire, with what a person set on it in the editor (`edit`, TAM-2) laid over what the
 * sidecar carried: their label, description, facts (each marked theirs in `facts_source`), category, notes, own fields
 * and where they moved it. Nothing is defaulted. The label is held to the length every client keeps (TAM-11).
 *
 * A move is placed with the tag node's frames in the scan's GLB (`frames`, server/world/scan_tag_frames.ts): its point
 * goes where the move took the node, and a measured box turns and stretches with it (tagMotion, src/shared/object-move.ts).
 * Without the frames nobody can say where the move put it, and it goes where the capture put it, not marked moved.
 * A sighting of a Thing a person put somewhere, in this scan or another or from the headset, goes where its Thing stands
 * (`edit.position`, in this scan's frame), as the editor and the world export stand it, with or without the frames.
 */
function meshObjectWire(d: SidecarDetection, edit: ObjectEdit = {}, frames?: ScanTagFrames) {
  const measured = d.obb && MEASURED_BOX_BASES.has(d.obb.basis) ? d.obb : null
  const motion = edit.move && frames ? tagMotion(frames, edit.move) : null
  const applied = edit.facts ? applyFactsPatch({ facts: d.facts ?? {}, sources: d.factSources ?? {} }, edit.facts, edit.factSources) : null
  const facts = applied ? (isFactsEmpty(applied.facts) ? undefined : applied.facts) : d.facts
  const factSources = applied ? applied.sources : d.factSources
  // A person's fields go over the scan's key by key, as the editor shows them (src/viewer/object-edits.ts): a key they
  // set replaces the scan's value of it, and the scan's other keys are still sent (TAM-6).
  const fields = edit.fields ? applyTagFieldsPatch(d.fields, edit.fields) : d.fields
  const at = edit.position ?? (motion ? transformPoint(motion.matrix, d.worldPos) : d.worldPos)
  const moved = motion !== null || edit.position !== undefined
  return {
    label: capText((edit.label ?? d.label).trim(), MAX_LABEL_CHARS),
    world_pos: at,
    ...(d.confidence !== null ? { confidence: d.confidence } : {}),
    ...(d.objectId ? { object_id: d.objectId } : {}),
    ...(edit.description ?? d.description ? { description: edit.description ?? d.description } : {}),
    // name, category, brand, ..., length_mm, mass_g: Memory's column names (`name` is facts.name).
    ...(facts ? factsToMemoryProperties(facts) : {}),
    ...(facts && factSources ? { facts_source: factSourcesToMemory(factSources) } : {}),
    ...(edit.label ? { label_source: 'user' } : d.labelSource ? { label_source: d.labelSource } : {}),
    ...(d.origin ? { origin: d.origin } : {}),
    ...(edit.category ? { tag_category: capText(edit.category, MAX_CATEGORY_CHARS) } : {}),
    ...(edit.notes ? { notes: capText(edit.notes, MAX_NOTES_CHARS) } : {}),
    // A person's own typed fields, in the Quest's wire form ({key: {type, value}}): their keys are never Memory's names.
    ...(fields ? { fields } : {}),
    ...(moved ? { moved_by_hand: true } : {}),
    ...(measured
      ? motion
        ? {
          extent_m: { x: measured.size.x * Math.abs(motion.stretch.x), y: measured.size.y * Math.abs(motion.stretch.y), z: measured.size.z * Math.abs(motion.stretch.z) },
          rotation: multiplyQuat(motion.turn, measured.rotation),
        }
        : { extent_m: measured.size, rotation: measured.rotation }
      : {}),
  }
}

/** An object a person added to the scan by hand in the editor, on the wire as a capture-time detection is. */
function addedObjectWire(object: ScanObjectEdits['added'][number]) {
  const edit = object.edit
  return {
    label: capText(object.label.trim(), MAX_LABEL_CHARS),
    world_pos: object.position,
    object_id: object.targetId,
    ...(edit.description ? { description: edit.description } : {}),
    ...(edit.facts ? factsToMemoryProperties(edit.facts) : {}),
    ...(edit.facts ? { facts_source: factSourcesToMemory(applyFactsPatch({ facts: {}, sources: {} }, edit.facts, edit.factSources).sources) } : {}),
    label_source: 'user',
    origin: 'user',
    ...(edit.category ? { tag_category: capText(edit.category, MAX_CATEGORY_CHARS) } : {}),
    ...(edit.notes ? { notes: capText(edit.notes, MAX_NOTES_CHARS) } : {}),
    ...(edit.fields ? { fields: edit.fields } : {}),
    added_by_hand: true,
  }
}

/** Frame of reference for `mesh_objects`, on the same terms as `object_extents`. */
function meshObjectProvenance(scan: ScanManifest, hasExtents: boolean) {
  return {
    source: 'capture sidecar <base>.json (detections resolved to world space during the walkthrough)',
    frame: 'scan_world',
    units: inRuntimeUnit(scan) ? 'arbitrary' : 'm',
    convention:
      'world_pos is the detection centroid in the scan world frame — the same frame localToWorld '
      + 'places on Earth. Most entries are points, not volumes. extent_m (full side lengths along the '
      + 'box\'s own axes, metres) and rotation (xyzw, scan world frame) appear only on an object whose '
      + 'box the AR runtime measured (a scene volume or mesh); the GLB\'s estimated boxes are sized from '
      + 'a 2D bounding box and are never forwarded. length_mm, width_mm, height_mm, mass_g and the other '
      + 'facts are in ci.objects units; facts_source says whether each is a vision estimate, measured, '
      + 'or a person\'s. confidence is the detector score.',
    has_extents: hasExtents,
    calibration_method: scan.calibrationMethod ?? null,
    calibration_status: scan.calibrationStatus ?? null,
  }
}

// ── Detected objects ──────────────────────────────────────────────────────────
//
// The `<base>.interactions.json` sidecar carries an oriented 3D box per object,
// not just a point: centre, orientation, and full extent, plus the per-view
// scores the analyzer clustered. All of it ships, because CI-Server's
// `ci.inventory` has canonical SI columns (length_mm/width_mm/height_mm, CHECK
// > 0) that a real extent maps onto — and nothing can populate them from a scan
// if the wire drops the numbers.
//
// The one place these numbers may NOT come from is the GLB exporter:
// src/export/gltf.ts sizes its placeholder boxes from a 2D bbox fraction times
// hard-coded constants (bw = max((x2-x1)*3.5, 0.25), and friends) and writes no
// `dimensions` for them. Those sizes are invented, and they look exactly as
// plausible as a measurement. Only interactions.json extents are the detector's
// own 3D output.

/** Non-negative, non-degenerate extent, or null. `ci.inventory` CHECKs > 0. */
function positiveExtent(scale: Vec3 | undefined): Vec3 | null {
  if (!scale) return null
  const x = Math.abs(scale.x), y = Math.abs(scale.y), z = Math.abs(scale.z)
  return x > 0 && y > 0 && z > 0 ? { x, y, z } : null
}

/** The same extent in whole millimetres, or null when an axis is sub-millimetre. */
function wholeMillimetres(extent: Vec3): Vec3 | null {
  const x = Math.round(extent.x * 1000)
  const y = Math.round(extent.y * 1000)
  const z = Math.round(extent.z * 1000)
  return x >= 1 && y >= 1 && z >= 1 ? { x, y, z } : null
}

/**
 * One object as it goes on the wire. Fields the sidecar did not carry are
 * omitted rather than defaulted — an absent extent means "the detector did not
 * give us one", which is not the same as a zero.
 *
 * `extent_metric_m`, `position_project` and `rotation_project` appear only when
 * `spatial_frame` reports a trustworthy fit: they are this same box carried
 * into the Place's metric frame by that fit, not a second measurement. Without
 * the fit the splat's units are SfM units of unknown size, so there is nothing
 * to convert and the fields stay absent rather than repeating `extent_m` under
 * a name that would promise metres.
 *
 * `position`/`rotation` stay exactly as the sidecar wrote them, in the splat
 * frame (`object_extents.frame`), and the `_project` pair is emitted *together*
 * — the orientation makes the same trip as the position or neither goes. A
 * transformed position beside an untransformed quaternion reads as one pose
 * while being two, and nothing in the payload would say so.
 */
function eventObject(d: DetectObjectRecord, fit: MetricFit | null, runtimeUnit: boolean) {
  const extentM = positiveExtent(d.scale)
  const extentMm = extentM && !runtimeUnit ? wholeMillimetres(extentM) : null
  const extentMetric = fit && extentM ? scaleVec(extentM, fit.scale) : null
  const positionProject = fit?.transform ? applyTransform(fit.transform, d.position) : null
  // A box with no rotation has no orientation in either frame, so
  // `position_project` alone is unambiguous there; `fit.rotationQuat` is
  // non-null whenever `fit.transform` is, so the two never disagree.
  const boxQuat = d.rotation ? unitQuat(d.rotation) : null
  const rotationProject = fit?.rotationQuat && boxQuat ? quatMul(fit.rotationQuat, boxQuat) : null
  return {
    label: d.label,
    position: d.position,
    ...(d.rotation ? { rotation: d.rotation } : {}),
    ...(extentM ? { extent_m: extentM } : {}),
    ...(extentMm ? { extent_mm: extentMm } : {}),
    ...(extentMetric ? { extent_metric_m: extentMetric } : {}),
    ...(positionProject ? { position_project: positionProject } : {}),
    ...(rotationProject ? { rotation_project: rotationProject } : {}),
    ...(d.score !== undefined ? { confidence: d.score } : {}),
    ...(d.frameVotes !== undefined ? { frame_votes: d.frameVotes } : {}),
  }
}

/**
 * What the detector was actually told to do, read off the `splat-detect`
 * manifest that sits beside the sidecar. A null threshold means the run used
 * splat_analyzer's own default — that number belongs to the tool, so we record
 * the absence rather than guessing it here.
 *
 * `params.python` / `params.detectDir` are deliberately not forwarded: they are
 * appliance filesystem paths, not detector semantics.
 */
function detectorProvenance(manifest: SplatDetectManifest | null) {
  if (!manifest) return null
  const p = manifest.params ?? ({} as SplatDetectManifest['params'])
  return {
    tool: manifest.tool ?? null,
    prompt: manifest.prompt ?? null,
    run_at: manifest.createdAt ?? null,
    object_count: manifest.objectCount ?? null,
    quality: p.quality ?? null,
    renderer: p.renderer ?? null,
    point_splat_size: p.pointSplatSize ?? null,
    score_threshold: p.scoreThreshold ?? null,
    min_votes: p.minVotes ?? null,
    min_peak_score: p.minPeakScore ?? null,
  }
}

/**
 * Frame of reference + provenance for the per-object geometry. This travels
 * with the numbers because the numbers are not measured truth: splat-detect has
 * never been validated on a furnished room, and the splat frame's alignment to
 * the world frame is unvalidated (docs/pipelines/SPLAT_DETECT_ROADMAP.md, phases 1 and 3).
 * A consumer that reads an extent without reading this block would be treating
 * an uncalibrated detector's bounding box as a tape-measure reading.
 */
function extentProvenance(manifest: SplatDetectManifest | null, fit: MetricFit | null, runtimeUnit: boolean) {
  return {
    source: 'splat-analyzer interactions.json (oriented 3D bounding boxes)',
    frame: 'splat_local',
    units: runtimeUnit ? 'arbitrary' : 'm',
    convention:
      'position = box centre; rotation = xyzw quaternion; extent_m = full side lengths '
      + "along the box's own axes, so x/y/z carry no length/width/height meaning. "
      + 'extent_mm is extent_m × 1000 rounded to whole millimetres — the same measurement '
      + 'in SI units, not a second one. confidence is the peak per-view detector score '
      + '(what min_peak_score gates on); frame_votes is how many rendered views the object '
      + 'appeared in (what min_votes gates on). extent_metric_m, position_project and '
      + 'rotation_project are this same box carried into the Place project frame by '
      + 'spatial_frame — size, centre and orientation, all three in that frame — and are '
      + 'present only when spatial_frame.metric is true. rotation_project additionally '
      + 'requires the box to have carried a rotation at all; position and rotation without '
      + 'the suffix are always the splat-frame originals.',
    world_frame_aligned: false,
    calibrated: false,
    /** Whether spatial_frame's fit was good enough to express these boxes in metres. */
    project_frame_aligned: fit !== null,
    metric: fit
      ? {
        source: 'splat-align (Umeyama fit; see the event payload spatial_frame block)',
        scale: fit.scale,
        residual_m: fit.residualM,
        // The pose fields are all-or-nothing: `fit.transform` is only non-null
        // when a rotation could be extracted from it too, so a consumer never
        // has to wonder whether an object's orientation made the same trip its
        // centre did.
        applied_to: fit.transform
          ? ['extent_metric_m', 'position_project', 'rotation_project']
          : ['extent_metric_m'],
      }
      : null,
    caveat:
      'Detector output under the parameters below, not measured dimensions. The splat '
      + "frame's alignment to the world/ENU frame this event's `location` uses is "
      + 'unvalidated, and splat-detect has never been validated on a furnished room '
      + '(docs/pipelines/SPLAT_DETECT_ROADMAP.md, phases 1 and 3). An extent is a bounding volume, '
      + "not the object's own volume."
      + (runtimeUnit
        ? " This scan is in the AR runtime's own unit: extent_m is not metres here, and no extent_mm is sent."
        : ''),
    detector: detectorProvenance(manifest),
  }
}

/** What a person wrote about the scan, or null: the row's `notes`, its scan details patches folded (server/world/scan_details.ts). */
function scanNotesOf(scan: ScanManifest): string | null {
  const notes = scan.notes
  return typeof notes === 'string' && notes.trim() !== '' ? notes : null
}

/**
 * Whether the capture says where the scan was: a fix, an address or a compass heading. A walk made with no location still has
 * a geoPose, with every field null (server/main.ts geoPoseFromMeta). That is no location to send: as a block of nulls it
 * reads as a located scan to anyone checking `location !== null`, with a "magnetic" north for a heading nobody took. A fix is
 * what `hasGeoPose` says it is everywhere else: both coordinates, never a literal 0,0. An address of only spaces is none.
 */
function hasLocation(geo: GeoPose): boolean {
  return hasGeoPose(geo)
    || [geo.address, geo.displayAddress].some((text) => typeof text === 'string' && text.trim() !== '')
    || geo.bearing != null
}

/**
 * What Memory calls a scan: the name it goes by (shownScanName, src/world/scan-name.ts). That is the name a person gave it,
 * else the room it is filed under (`room`, else `about.room`), else its own name, file or id. A walk's file name, a
 * session's id and a video, photos or tripod scan named after its room are no name a person gave it, so the room's name
 * comes first. One a person saved in Name and notes (`about.saved`) is kept even when it reads as its room's.
 */
export function memoryScanName(scan: Pick<ScanManifest, 'name' | 'source' | 'scanId'>, room: { name: string } | null | undefined, about: ScanNameAbout = {}): string {
  const roomName = typeof room?.name === 'string' ? room.name.trim() : ''
  return shownScanName(scan, { ...about, room: roomName || about.room || null }).trim() || roomName || scan.scanId
}

/** Human-readable one-liner for the memory event title: the name the scan goes by (memoryScanName) and where it is. */
function scanTitle(scan: Pick<ScanManifest, 'name' | 'source' | 'scanId'>, geo: GeoPose | null | undefined, room: { name: string } | null | undefined, about: ScanNameAbout | undefined): string {
  const place = geo?.address ?? geo?.displayAddress
  const base = memoryScanName(scan, room, about)
  return place ? `Scanned ${base} — ${place}` : `Scanned ${base}`
}

/**
 * Upload the scan's GLB and its best splat encoding, then record a
 * `capture.scan` event describing the room, what it measures in, and what was
 * found in it.
 *
 * Failure policy, unchanged as attachments were added: the event is the memory;
 * every file is an attachment. A missing, oversized or rejected GLB *or splat*
 * still records the event, carrying the reason it was skipped, rather than
 * losing the capture entirely. Only the event POST itself may fail the push.
 */
export async function pushScanToMemory(
  cfg: MemoryPushConfig,
  scan: ScanManifest,
  deps: PushDeps,
): Promise<MemoryPushResult> {
  if (!cfg.enabled) throw new Error('Companion Memory is not configured (CI_SERVER_URL / CI_SERVER_TOKEN)')

  const replay = deps.replay
  if (replay && (!deps.assertCurrent || !/^[a-f0-9]{64}$/.test(replay.pairId) ||
    replay.visit.scanId !== scan.scanId || replay.visit.sessionId !== scan.sessionId ||
    replay.visit.areaId !== scan.areaId || replay.visit.areaId !== deps.room?.areaId ||
    replay.visit.room !== deps.room?.name.trim() || !scan.capturedAt ||
    Date.parse(replay.visit.capturedAt) !== Date.parse(scan.capturedAt))) {
    throw new Error('Room visit no longer matches the approved scan.')
  }
  const doFetch = memoryFetch(deps)
  const readFile = deps.readFile ?? ((path: string) => readBytes(path))
  const readTextFile = deps.readTextFile ?? ((path: string) => fs.readFile(path, 'utf8'))
  const writeTextFile = deps.writeTextFile ?? ((path: string, text: string) => fs.writeFile(path, text, 'utf8'))
  const statFile = deps.statFile ?? ((path: string) => fs.stat(path))
  const edits = deps.edits ?? noObjectEdits()
  const base = scan.filename.replace(/\.glb$/i, '')

  const recordPath = `${deps.scansDir}/${base}.memory-push.json`
  const record = recordOf(await readManifest<unknown>(readTextFile, recordPath), scan.scanId)
  const scope = createHash('sha256').update(JSON.stringify([
    cfg.baseUrl, cfg.token, cfg.sourceSystem, scan.scanId, deps.ownerSub,
  ])).digest('hex')
  // A legacy record can name the preceding event, but cannot authorize reuse of a file.
  const previous = record?.scope && record.scope !== scope ? null : record
  // Different reviewed permissions must remain in one event history (including a later return to the old permission).
  // The corresponding files are narrower: use a receipt only within the same reviewed pair and visit.
  const fileScope = JSON.stringify([scope, replay?.pairId, replay?.visit.revision])
  const files = attachmentSender(cfg, doFetch, fileScope, previous?.scope === scope ? previous.receipts : undefined, !!deps.automatic)

  // 1. GLB → POST {base}/files/upload (multipart field `files`).
  let glbFileId: string | null = null
  let glbSkippedReason: string | undefined
  const glbPath = `${deps.scansDir}/${scan.filename}`
  try {
    // A file over the cap is not read for the upload. A scan can be gigabytes. Its size alone says it stays here.
    // A moved tag still has readScanTagFrames (below) read the GLB the editor draws: the optimized copy when there is one.
    const size = (await statFile(glbPath)).size
    if (size > cfg.maxUploadBytes) {
      glbSkippedReason = overLimitReason('glb', size, cfg)
    } else {
      const uploaded = await files.send({
        name: scan.filename,
        label: 'glb',
        bytes: await readFile(glbPath),
        mime: 'model/gltf-binary',
      })
      glbFileId = uploaded.id
      glbSkippedReason = uploaded.skippedReason
    }
  } catch (err) {
    glbSkippedReason = isNotFound(err)
      ? 'glb not found on disk'
      : `upload error: ${redact(String(err), cfg).slice(0, 200)}`
    console.warn(`[memory-push] ${glbSkippedReason} (${glbPath})`)
  }

  // 2. Splat artifacts (written by splat-train / splat-finish) — the richest
  //    representation of the space. One is attached, all are referenced; a scan
  //    that never trained a splat simply has none of this.
  const trainManifest = await readManifest<SplatTrainManifest>(
    readTextFile,
    `${deps.scansDir}/${base}.splat-train.manifest.json`,
  )
  const finishManifest = await readManifest<SplatFinishManifest>(
    readTextFile,
    `${deps.scansDir}/${base}.splat-finish.manifest.json`,
  )
  const splatArtifacts = await discoverSplatArtifacts(base, deps.scansDir, statFile, trainManifest, finishManifest)
  if (splatArtifacts.length) {
    await attachSplatArtifact(cfg, files.send, readFile, deps.scansDir, splatArtifacts)
  }
  const splatFileIds = splatArtifacts.map((a) => a.fileId).filter((id): id is string => !!id)

  // 3. The metric frame (written by splat-align). Everything spatial in this
  //    event is either expressed in it or explicitly not; read before the
  //    objects because it decides whether their lengths can be converted.
  const alignManifest = await readManifest<SplatAlignManifest>(
    readTextFile,
    `${deps.scansDir}/${base}.splat-align.manifest.json`,
  )

  // 4. Detections sidecar (written by the splat-detect job) — optional, and its
  //    manifest alongside it, which records how the detector was parameterised.
  let detections: DetectObjectRecord[] = []
  try {
    const raw = await readTextFile(`${deps.scansDir}/${base}.interactions.json`)
    detections = parseDetectRecords(JSON.parse(raw))
  } catch { /* no detections yet — a scan is still a memory without them */ }

  let detectManifest: SplatDetectManifest | null = null
  if (detections.length) {
    detectManifest = await readManifest<SplatDetectManifest>(
      readTextFile,
      `${deps.scansDir}/${base}.splat-detect.manifest.json`,
    )
  }

  const labels = [...new Set(
    detections.map((d) => (d.label ?? '').trim()).filter(Boolean),
  )].sort()

  const unit = fitUnit(alignManifest, scan, trainManifest, detectManifest)
  const fit = unit ? metricFit(alignManifest) : null
  const runtimeUnit = inRuntimeUnit(scan)
  const objects = detections.filter((d) => d.label).map((d) => eventObject(d, fit, runtimeUnit))
  const extentCount = objects.filter((o) => 'extent_m' in o).length

  // 5. The capture-time detections from the upload sidecar — the other
  //    population of Things, each with a real world position and its own
  //    confidence, which until now reached Memory only as a count. A label
  //    that is only spaces is no label here.
  //    Each goes with what people did to it in the editor (TAM-2): a tag they deleted (hid) is not sent, and the objects
  //    they added by hand are sent with the rest. A tag is keyed as the exporter keyed its node: its objectId, or its
  //    label and place among the entries for a sidecar older than objectIds (thingLikesForScan does the same).
  let meshDetections: Array<{ detection: SidecarDetection; edit: ObjectEdit; key: string }> = []
  let replacements = 0
  try {
    const meta = deps.capture ?? JSON.parse(await readTextFile(`${deps.scansDir}/${base}.json`)) as Record<string, unknown>
    const count = meta?.['replacements']
    replacements = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0
    meshDetections = readSidecarDetections(meta?.['detections'])
      .map((detection, index) => {
        const key = detection.objectId ?? legacyObjectName(detection.label, index + 1)
        return { detection, edit: edits.byKey.get(key) ?? {}, key }
      })
      .filter(({ detection, edit }) => !edit.hidden && (edit.label ?? detection.label).trim() !== '')
  } catch { /* no upload sidecar (or an older one without positions) */ }
  // Where a moved tag's node sits in the GLB the editor drew, read only when a tag was moved.
  const frames = meshDetections.some(({ edit }) => edit.move)
    ? await readScanTagFrames(deps.scansDir, scan.filename, { readFile, readTextFile })
    : new Map<string, ScanTagFrames>()
  const meshObjects = [
    ...meshDetections.map(({ detection, edit, key }) => meshObjectWire(detection, edit, frames.get(key))),
    ...edits.added.map(addedObjectWire),
  ]
  // Where the scan is now, as people placed it (G23), and what they wrote about it: the name is the title's, read off the
  // row as the notes are (a scan's details patches are folded onto its row).
  const geoPose = memoryGeoPose(deps.geoPose)
  const scanNotes = scanNotesOf(scan)
  // The room the scan is filed under, as it goes in the payload. Absent for a scan in no room, or a room with no name.
  const roomName = typeof deps.room?.name === 'string' ? deps.room.name.trim() : ''
  const room = deps.room && roomName ? { area_id: deps.room.areaId, name: roomName } : null

  // The source_id (see `nextSourceId`), and whether the Tags go out. They go out when there are some, and when the
  // last push sent some and now there are none: `mesh_objects: []` is how Memory learns every Tag was removed.
  // Distinguish an approved replay from a prior full export, even on installations
  // with legacy push receipts that predate contextRevision.
  const version = memorySourceId(scan.scanId, replacements, edits.scanRevision) +
    (replay ? '#visit-' + replay.visit.revision.slice(0, 16) : '')
  // The room goes in only when there is one, so the revision of a scan in no room is what it was: a room renamed, or the
  // scan filed under another, is a new event instead of a duplicate of the one Memory has.
  // A reviewed visit goes as it was reviewed, without the plan.
  const floorPlan = replay ? null : memoryFloorPlan(await readTextFile(`${deps.scansDir}/${base}.floor-plan.json`).catch(() => null))
  const contextRevision = meshRevision([
    deps.place, geoPose, scan.geoPose, objects, alignManifest, trainManifest, finishManifest,
    splatArtifacts.map(({ filename, bytes }) => [filename, bytes]),
    ...(room ? [room] : []),
    ...(floorPlan ? [floorPlan] : []),
    ...(replay ? [replay] : []),
  ])
  // The 3D files this push goes without.
  const without = [...(glbFileId ? [] : ['glb']), ...(splatArtifacts.length > 0 && splatFileIds.length === 0 ? ['splat'] : [])]
  const sourceId = nextSourceId(scan.scanId, version, previous, meshObjects, contextRevision, without)
  // Under the id it had, Memory keeps the event of the push before.
  const lacks = sourceId === previous?.sourceId ? previous.leftOut ?? [] : without
  // A walk no solve has made a file of has none to leave out. Its receipt still says so: the push that brings the file is a new event.
  const noModel = glbSkippedReason === 'glb not found on disk' && !isFileBackedScan(scan)
  const leftOut = lacks.filter((file) => file !== 'glb' || !noModel)
  const sendMesh = meshObjects.length > 0 || previous?.hadTags === true

  // 6. The event. CaptureEvent has no top-level geo column on this endpoint —
  // the controller folds `payload` into event.metadata — so location travels in
  // the payload and is queryable as metadata JSON.
  const geo = scan.geoPose ?? null
  const occurredAt = scan.capturedAt ?? new Date().toISOString()
  const descriptionParts = [
    geo?.address ? `Location: ${geo.address}.` : null,
    typeof scan.pointCount === 'number' ? `${scan.pointCount.toLocaleString()} points.` : null,
    labels.length ? `Detected: ${labels.join(', ')}.` : null,
    floorPlanLine(floorPlan),
    // Only claim a splat, or metres, when there is one — the description is the
    // line a human reads back, so it must not describe a scan that never trained.
    typeof trainManifest?.gaussianCount === 'number'
      ? `Gaussian splat: ${trainManifest.gaussianCount.toLocaleString()} gaussians.`
      : null,
    fit
      ? `${unit === 'estimated-metric' ? 'Estimated metric' : 'Metric'} scale solved (RMS ${fit.residualM.toFixed(3)} m).`
      : null,
  ].filter(Boolean)

  const event = {
    source_system: cfg.sourceSystem,
    source_id: sourceId,
    kind: 'capture.scan',
    occurred_at: occurredAt,
    title: scanTitle(scan, geo, deps.room, deps.nameAbout),
    description: descriptionParts.join(' ') || 'A 3D room scan.',
    payload: {
      scan_id: scan.scanId,
      ...(replay ? { room_visit: replay.visit, room_pair_id: replay.pairId } : {}),
      // What the scan's content is as of, only when it changed after the upload: how many times a resave of its capture
      // replaced it, and the last editor patch laid over it or over the scan itself (a move, a rename, its notes, its place
      // on the map). `source_id` carries both, so each version is its own event (memorySourceId). Absent for a scan as
      // uploaded, whose payload stays what it always was.
      ...(replacements > 0 ? { scan_replacements: replacements } : {}),
      ...(edits.scanRevision ? { edit_revision: edits.scanRevision } : {}),
      ...(scanNotes ? { notes: scanNotes } : {}),
      // The room of its Place the scan is filed under. Absent for a scan in no room, whose payload stays what it was.
      ...(room ? { room } : {}),
      // The scan's floor plan in metres, when it has one (./memory_floor_plan.ts).
      ...(floorPlan ? { floor_plan: floorPlan } : {}),
      session_id: scan.sessionId ?? null,
      glb_filename: scan.filename,
      glb_file_id: glbFileId,
      // Every attachment on this event, in one list a consumer can walk without
      // knowing which pipeline produced which file.
      file_ids: [glbFileId, ...splatFileIds].filter((id): id is string => !!id),
      point_count: scan.pointCount ?? null,
      detection_count: detections.length || scan.detectionCount || 0,
      detected_labels: labels,
      objects,
      // Only when there is geometry to qualify — a label-and-position-only
      // sidecar ships exactly as it did before.
      ...(extentCount ? { object_extents: extentProvenance(detectManifest, fit, runtimeUnit) } : {}),
      // The trained splat. Omitted entirely when neither pipeline stage ran, so
      // a mesh-only scan's payload is byte-for-byte what it always was.
      ...(splatArtifacts.length || trainManifest || finishManifest
        ? { splat: splatBlock(trainManifest, finishManifest, splatArtifacts) }
        : {}),
      // What this scan measures in. Present whenever there is something real to
      // say about scale — an alignment fit, or the scan's own calibration tier.
      ...(alignManifest || scan.calibrationMethod || deps.place?.georeference
        ? { spatial_frame: spatialFrame(alignManifest, scan, fit, unit, deps.place) }
        : {}),
      // Capture-time detections: label + world position + confidence per Thing,
      // qualified by their own frame block for the same reason the splat boxes are.
      ...(sendMesh
        ? {
          mesh_objects: meshObjects,
          mesh_object_frame: meshObjectProvenance(scan, meshObjects.some((o) => 'extent_m' in o)),
        }
        : {}),
      // Flat lat/lon mirrors the shape the (draft) unified capture spec uses,
      // so this payload can be promoted to real geo columns without a migration. Null when the capture has no location at all.
      location: geo && hasLocation(geo)
        ? {
          lat: geo.lat ?? null,
          lon: geo.lng ?? null,
          address: geo.address ?? null,
          display_address: geo.displayAddress ?? null,
          // The phone's compass heading when the scan was exported: where the phone happened to point. It is not the heading of the
          // scan or of its frame, which is what the old name `bearing` was read as; the heading of the Place frame is
          // `spatial_frame.georeference.bearingDeg`, true north. `northReference` is the north it counts from, as the capture's
          // sidecar says (`geoBearingReference`, which the scan's geoPose carries as `bearingReference`): 'true' only when it says
          // so, as the iOS shell's Core Location heading does. Anything else is 'magnetic': a web compass's reading, a sidecar that
          // names no north, and one that names a north this does not know.
          device_heading_at_export: geo.bearing ?? null,
          northReference: geo.bearingReference === 'true' ? 'true' : 'magnetic',
          // DEPRECATED, kept so a consumer that still reads it does not break: the same number as `device_heading_at_export`, with the
          // meaning it always had and never said. It will be removed.
          bearing: geo.bearing ?? null,
          deprecated_keys: { bearing: 'device_heading_at_export' },
          accuracy_m: geo.accuracyM ?? null,
        }
        : null,
      // Where the scan sits now, which a move or a place on the map changed since the capture: heading from TRUE north
      // (./memory_geo_pose.ts). Absent when the caller has no pose, so such a payload is what it was.
      ...(geoPose ? { geo_pose: geoPose } : {}),
      ...(glbSkippedReason ? { glb_skipped_reason: glbSkippedReason } : {}),
    },
  }

  // The accepted event is immutable. With no additional file or new context, a retry has nothing to publish.
  const unchanged = deps.automatic && previous?.scope === scope && previous.sourceId === sourceId && !!previous.leftOut?.length
  if (unchanged) await deps.assertCurrent?.()
  const ingest = unchanged ? { eventIngested: 0, eventDuplicate: 0 }
    : await sendMemoryEvent(cfg, doFetch, event).catch(async error => {
      // A recovered file may be accepted just before the event endpoint disconnects. Retain only its upload receipt.
      // The acknowledged event and its missing files stay exactly as they were until Memory confirms the revision.
      if (deps.automatic && previous?.scope === scope && previous.leftOut?.length && !deps.signal?.aborted) {
        await deps.assertCurrent?.()
        await saveRevision(writeTextFile, recordPath, { ...previous, receipts: files.receipts })
      }
      throw error
    })
  const revisionSaved = await saveRevision(writeTextFile, recordPath, {
    scanId: scan.scanId,
    sourceId,
    version,
    meshRevision: meshRevision(meshObjects),
    hadTags: meshObjects.length > 0,
    contextRevision,
    scope,
    ...(lacks.length > 0 ? { leftOut: lacks, receipts: files.receipts } : {}),
  })

  // 7. Only now, with the event recorded (new or duplicate), ask for the sightings to be promoted.
  //    Never throws: a failure here leaves the scan in Memory and the promotion to its nightly run.
  const observationPromotion = unchanged ? { ok: false, reason: 'No change to the recorded event.' }
    : await requestObservationPromotion(cfg, doFetch)

  return {
    glbFileId,
    ...(glbSkippedReason ? { glbSkippedReason } : {}),
    ...ingest,
    revisionSaved,
    detectionCount: detections.length,
    extentCount,
    splatArtifactCount: splatArtifacts.length,
    splatFileIds,
    leftOut,
    retryFiles: leftOut.some(file => files.temporary.has(file)),
    spatialFrameMetric: fit !== null,
    meshObjectCount: meshObjects.length,
    sourceId,
    observationPromotion,
  }
}

/** A changed or withdrawn scan stops the next request, even if the first upload already finished. */
function memoryFetch(deps: PushDeps): typeof fetch {
  const base = deps.fetch ?? fetch
  const signal = deps.signal
  let stopped = false
  return async (input, init) => {
    if (stopped) throw new Error('Memory push stopped because the scan changed. Review it before sending again.')
    try {
      await deps.assertCurrent?.()
    } catch (err) {
      stopped = true
      throw err
    }
    return base(input, signal ? { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal } : init)
  }
}

/** A proxy's 2xx page, invalid JSON or a zero count cannot advance a revision or trigger promotion. */
async function sendMemoryEvent(cfg: MemoryPushConfig, doFetch: typeof fetch, event: object) {
  const response = await doFetch(`${cfg.baseUrl}/v1/events`, {
    method: 'POST',
    headers: { ...authHeaders(cfg), 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: [event] }),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  })
  if (!response.ok) {
    const body = redact(await response.text().catch(() => ''), cfg).slice(0, 300)
    throw new Error(`Companion Memory rejected the scan event (HTTP ${response.status}): ${body}`)
  }
  const ingest = await response.json().catch(() => null) as
    | { ingested?: number; duplicate?: number; rejected?: Array<{ reason?: string }> }
    | null
  if (ingest?.rejected?.length) {
    const reason = redact(String(ingest.rejected[0]?.reason ?? 'unknown reason'), cfg).slice(0, 300)
    throw new Error(`Companion Memory rejected the scan event: ${reason}`)
  }
  const eventIngested = ingest?.ingested ?? 0
  const eventDuplicate = ingest?.duplicate ?? 0
  if ((ingest?.rejected !== undefined && !Array.isArray(ingest.rejected)) ||
    !((eventIngested === 1 && eventDuplicate === 0) || (eventIngested === 0 && eventDuplicate === 1))) {
    throw new Error('Companion Memory did not acknowledge one scan event. Check Memory before retrying.')
  }
  return { eventIngested, eventDuplicate }
}

async function saveRevision(write: NonNullable<PushDeps['writeTextFile']>, path: string, record: MemoryPushRecord) {
  try {
    await write(path, JSON.stringify(record))
    return true
  } catch {
    return false // The event was acknowledged. Report the local write failure separately.
  }
}

/**
 * Explicit opt-in label counts. Separate event and local revision chain so a summary cannot replace a full scan,
 * clear existing Things, or be mistaken for a requested media export. No file uploads or observation promotion.
 */
export async function pushMemorySummary(
  cfg: MemoryPushConfig,
  scan: ScanManifest,
  deps: PushDeps & { capture: Record<string, unknown>; edits: ScanObjectEdits; photos: QuestFrameTags[] },
) {
  if (!cfg.enabled) throw new Error('Companion Memory is not configured')
  const read = deps.readTextFile ?? ((path: string) => fs.readFile(path, 'utf8'))
  const write = deps.writeTextFile ?? ((path: string, text: string) => fs.writeFile(path, text, 'utf8'))
  const path = `${deps.scansDir}/${scan.filename.replace(/\.glb$/i, '')}.memory-summary.json`
  const id = 'summary-' + createHash('sha256').update(scan.scanId).digest('hex').slice(0, 32)
  const receipt = recordOf(await readManifest<unknown>(read, path), id)
  // Never echo a malformed on-disk id through a summary's free-text source field.
  const previous = receipt && new RegExp(`^${id}(?::[a-f0-9]{12})?$`).test(receipt.sourceId) ? receipt : null
  const { labels, description } = memoryLabelSummary(deps.capture, deps.edits, deps.photos)
  const sourceId = nextSourceId(id, id, previous, labels)
  const result = await sendMemoryEvent(cfg, memoryFetch(deps), {
    source_system: cfg.sourceSystem,
    source_id: sourceId,
    kind: 'capture.scan',
    occurred_at: new Date().toISOString(),
    title: 'Scan label summary',
    description,
    payload: { scan_id: id, mode: 'summary', labels, unique_object_count: null, photo_review: 'unreviewed' },
  })
  const revisionSaved = await saveRevision(write, path, { scanId: id, sourceId, meshRevision: meshRevision(labels), hadTags: labels.length > 0 })
  return { ...result, revisionSaved, sourceId, labelCount: labels.length }
}

// ── Routes ────────────────────────────────────────────────────────────────────

/**
 * Whether Companion Memory answers at `cfg.baseUrl` and takes the token: `reachable` in GET /memory/status, which Settings
 * shows as Connected. It posts an empty event batch, which Memory's schema refuses (at least one event) without writing
 * anything: a 400 with a JSON body, after the token was taken (401 or 403 if not). A wrong address answers too, with a web
 * server's 404 page or a JSON API's 404 for a route it doesn't have, so only an answer Memory's API gives counts: JSON, from
 * a route that is there, with no server error.
 */
export async function probeMemory(cfg: Pick<MemoryPushConfig, 'baseUrl' | 'token'>): Promise<boolean> {
  try {
    const resp = await fetch(`${cfg.baseUrl}/v1/events`, {
      method: 'POST',
      headers: { 'x-api-key': cfg.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [] }),
      signal: AbortSignal.timeout(5_000),
    })
    await resp.body?.cancel()
    if (resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status >= 500) return false
    return /\bjson\b/i.test(resp.headers.get('content-type') ?? '')
  } catch {
    return false
  }
}

export interface MemoryPushDeps {
  /** Reachability probe against the configured Companion Memory. */
  probe?: (cfg: MemoryPushConfig) => Promise<boolean>
}

/**
 * Registers `GET /memory/status` so the editor (and a human debugging an
 * install) can tell whether Companion Memory is wired up, without exposing the
 * token. Always registered — a disabled install must be able to say so. Its
 * `hub` says where Memory is connected there: in the Hub, or with the two settings.
 */
export function registerMemoryPush(app: Hono, cfg: MemoryPushConfig, deps: MemoryPushDeps = {}) {
  if (cfg.enabled) {
    console.log(`[memory-push] Companion Memory push enabled (${cfg.baseUrl}, source_system=${cfg.sourceSystem})`)
  }

  app.get('/memory/status', async (c: Context) => {
    if (!cfg.enabled) {
      return c.json({
        enabled: false,
        hub: cfg.onHub === true,
        reason: 'Set CI_SERVER_URL and CI_SERVER_TOKEN, or connect Companion Memory from the Hub.',
      })
    }
    let reachable: boolean | null = null
    if (deps.probe) reachable = await deps.probe(cfg).catch(() => false)
    return c.json({
      enabled: true,
      labelSummary: true,
      baseUrl: cfg.baseUrl,
      sourceSystem: cfg.sourceSystem,
      ...(reachable === null ? {} : { reachable }),
    })
  })
}
