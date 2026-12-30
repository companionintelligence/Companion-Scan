/**
 * The reads of the Scan assist MCP server (subsystems/scan-assist/). Mounted only with `SCAN_ASSIST=1`.
 *
 *   GET /worlds/:slug/assist               one Place: its scans, Things and jobs
 *   GET /worlds/:slug/assist/scans/:scanId one scan: its capture review and what could be done next
 *
 * They exist because no other read can serve an assistant. `GET /worlds/:slug` answers a request with no token while
 * sign-in is off, builds a `default` or `project-<id>` world that has no file, with new member tokens, and rewrites the
 * one it reads.
 * `GET /scans/:filename/capture-review` needs a Companion session once sign-in is on, and a session is not tied to a
 * Place.
 *
 * **Who may ask.** The viewer member token of that world, as `Authorization: Bearer`, on every install, strict world
 * auth or not. No token, `?token=`, a Companion session, another world's token and every other role are refused. The
 * world must be a Place's own (`project-<projectId>`). A world that does not exist is refused as a wrong token is.
 *
 * **They only read.** World files are read as they lie, never through `findWorld` or `loadWorld`, so nothing is built,
 * refreshed or healed. A Place's list of scans is therefore as of the world's last save (`worldUpdatedAt`).
 *
 * **What leaves.** Each reply is built field by field, then cut by server/assist/assist_redaction.ts. No member token,
 * member, comment, geo pose, georeference, address field, image or file URL, or detection description is copied into
 * it. The Place's name is not sent either: the scanner saves it as `<street address>-<name>` (composeProjectName,
 * src/main.ts). Each Place's stored address, and those recorded for this Place's scans, are cut wherever else they
 * stand. A scan is listed only while its sidecar or session still files it under this Place, and a capture session also
 * tied to another Place is not read.
 *
 * **What is being deleted.** A scan whose deletion has been asked for is gone to these reads from that moment, also while
 * the deletion waits for a job to stop (C-01, server/scan_deletion.ts): it is not listed, its jobs and its sightings of
 * Things go with it, and asking for it is a 404, as the `/scans` routes answer. A scan whose session's camera frames are
 * being deleted is read without that session, as it will be once they are gone (`beingDeleted`).
 */
import type { Hono, Context } from 'hono'
import * as fs from 'node:fs/promises'
import type { ReviewJob } from '../../src/shared/capture-review.ts'
import { jobOutcome, suggestNextActions } from '../../src/shared/capture-suggestions.ts'
import { jobOutcomeText } from '../../src/shared/placeholder-jobs.ts'
import { objectKey, patchesForScan, resolveEdits, userObjectsForScan, type ResolvedEdits } from '../../src/shared/thing_tags.ts'
import { identityMatrix, transformPoint } from '../../src/world/geo.ts'
import { asScaleKind, type ScaleKind } from '../../src/world/scale-mode.ts'
import type { Project, ScanManifest, Thing, Vec3, WorldJob, WorldProject } from '../../src/world/types.ts'
import { calibrationScaleFromMeta } from '../calibration_fields.ts'
import { readCaptureReview, sessionIdOf } from '../capture/capture_review_route.ts'
import { isNotFound } from '../fs_util.ts'
import { safeSlug } from '../scan_id.ts'
import { SESSION_ID_RE } from '../session_id.ts'
import { loadSessionIndex, type SessionIndex } from '../scan_index.ts'
import { thingLikesForScan } from '../thing_match.ts'
import { readSidecarDetections } from '../world/sidecar_detections.ts'
import { agentMemberForToken, PRIVATE_KEYS_ONLY, worldRequestTokens } from '../world/world_access.ts'
import { isLinkMember } from '../world/world_members.ts'
import { scanProjectId } from '../world/world_membership.ts'
import { redactForAssist } from './assist_redaction.ts'

export const ASSIST_SCHEMA_VERSION = 1

/** The most jobs and Things one reply lists, newest first. A reply says when it holds fewer than there are. */
export const ASSIST_MAX_JOBS = 100
export const ASSIST_MAX_THINGS = 500

export interface AssistRouteDeps {
  scansDir: string
  sessionsDir: string
  worldsDir: string
  /** The slug of a Place's own world, as main.ts names it. */
  projectWorldSlug(projectId: string): string
  /** A scan's sidecar over its session record, as main.ts merges them. It only reads. */
  readScanMeta(filename: string, index: SessionIndex): Promise<Record<string, unknown>>
  isDerivedScanFile(name: string): boolean
  /** The Places registry as it lies, or null when there is none yet. It only reads, and throws when it cannot. */
  readPlaces(): Promise<Project[] | null>
  /**
   * What of a scan is being deleted (`whatOfScanIsBeingDeleted`, server/scan_job_guard.ts), asked with the session the
   * scan's review would read: `scan`, `frames` (that session's), or null.
   */
  beingDeleted(scan: { filename: string; sessionId?: string | null }): 'scan' | 'frames' | null
  /** AGENT_MCP_PRIVATE=1, as main.ts reads it: the agent MCP server then takes private keys only, so these take no legacy key. */
  privateAgentMcp: boolean
}

type PlaceWorld = WorldProject & { projectId: string }

interface PlaceScan {
  row: ScanManifest
  meta: Record<string, unknown>
  /** The capture session the scan names may be another Place's: `meta` is the sidecar alone, and the session is not read. */
  sessionWithheld: boolean
}

interface Opened {
  world: PlaceWorld
  slug: string
  /** The scans of this world that are still filed under its Place. */
  scans: PlaceScan[]
  /** Every credential string in the world files read for this reply. */
  secrets: string[]
  /** Every street address this server stores that could stand in a name or a message of this reply. */
  addresses: string[]
}

/** One refusal for a missing world and a wrong token, so a caller cannot ask which worlds exist. */
const REFUSED = 'This token does not view an existing Place world of that name. Use the viewer token of a project world that has already been built.'

async function readWorldFile(path: string): Promise<{ state: 'read'; world: WorldProject } | { state: 'missing' | 'unreadable' }> {
  try {
    const world = JSON.parse(await fs.readFile(path, 'utf8')) as WorldProject
    return world && Array.isArray(world.members) && Array.isArray(world.scans) ? { state: 'read', world } : { state: 'unreadable' }
  } catch (error) {
    return { state: isNotFound(error) ? 'missing' : 'unreadable' }
  }
}

const secretsOf = (world: WorldProject): string[] => world.members.map((member) => member.token).filter((token) => typeof token === 'string')

type Fields = Record<string, unknown>
const asFields = (value: unknown): Fields | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null

async function readFields(path: string): Promise<Fields | null> {
  try {
    return asFields(JSON.parse(await fs.readFile(path, 'utf8')))
  } catch {
    return null
  }
}

/** The two address strings a geo pose may hold. */
const poseAddresses = (pose: unknown): unknown[] => [asFields(pose)?.['address'], asFields(pose)?.['displayAddress']]

/**
 * The capture sessions that a sidecar filed under another Place names, itself or by being that session's own sidecar.
 * A session record does not say which Place it is of, and the sidecar naming it is what a client uploaded.
 */
async function sessionsOfOtherPlaces(scansDir: string, projectId: string): Promise<Set<string>> {
  const out = new Set<string>()
  const names = await fs.readdir(scansDir).catch((error) => {
    if (isNotFound(error)) return [] as string[]
    throw error
  })
  for (const name of names) {
    if (!name.endsWith('.json') || name.endsWith('.manifest.json') || name.endsWith('.interactions.json')) continue
    const sidecar = await readFields(`${scansDir}/${name}`)
    const other = sidecar?.['projectId']
    if (typeof other !== 'string' || other === '' || other === projectId) continue
    out.add(name.slice(0, -'.json'.length))
    if (typeof sidecar?.['sessionId'] === 'string') out.add(sidecar['sessionId'])
  }
  return out
}

async function open(c: Context, deps: AssistRouteDeps): Promise<Opened | Response> {
  c.header('Cache-Control', 'private, no-store')
  // The header only: a token in a query string is written into proxy logs and browser histories.
  const [token] = worldRequestTokens(null, c.req.header('authorization'))
  if (!token) return c.json({ error: 'An assist read needs the viewer token of a Place, as Authorization: Bearer.' }, 401)
  const slug = c.req.param('slug') ?? ''
  if (slug !== safeSlug(slug)) return c.json({ error: REFUSED }, 403)
  const file = await readWorldFile(`${deps.worldsDir}/${slug}.json`)
  if (file.state !== 'read') return c.json({ error: REFUSED }, 403)
  // The view link's token or a legacy agent key: these reads are an agent surface, as the agent MCP server is.
  const member = agentMemberForToken(file.world, token)
  if (!member) return c.json({ error: REFUSED }, 403)
  // In private mode the agent MCP server refuses a legacy agent key (main.ts `agentReads`), so these reads do too. The view
  // link's token still opens them.
  if (deps.privateAgentMcp && !isLinkMember(member)) return c.json({ error: PRIVATE_KEYS_ONLY }, 401)
  if (member.role !== 'viewer') {
    return c.json({ error: 'An assist read takes a viewer token only, never one that can write or share.' }, 403)
  }
  const projectId = file.world.projectId
  // Unassigned (`proj-default`, DEFAULT_PROJECT in main.ts) holds the walks nobody filed in a Place, so it is not one
  // either, as the agent MCP server's private keys refuse it (main.ts, POST /worlds/:slug/members).
  if (!projectId || projectId === 'proj-default' || slug !== deps.projectWorldSlug(projectId)) {
    return c.json({ error: 'This world is not one Place\'s own project world, so an assist read cannot be limited to a Place.' }, 403)
  }
  const world = { ...file.world, projectId }
  let places: Project[]
  try {
    places = await deps.readPlaces() ?? []
  } catch {
    // Without the registry the stored addresses are not known, so they cannot be cut: nothing is answered.
    return c.json({ error: 'The Places registry on this server cannot be read, so an assist read cannot be answered.' }, 503)
  }
  const addresses: unknown[] = [
    ...places.flatMap((place) => [place?.address, ...poseAddresses(place?.geoPose)]),
    ...poseAddresses(world.originGeoPose),
  ]
  const index = await loadSessionIndex(deps.sessionsDir)
  const elsewhere = await sessionsOfOtherPlaces(deps.scansDir, projectId)
  const scans: PlaceScan[] = []
  for (const row of world.scans) {
    // A row is taken at its word only while the scan's own record agrees: a scan moved to another Place stays in this
    // world's file until something refreshes it.
    if (typeof row?.filename !== 'string' || row.filename.includes('/') || row.filename.includes('\\') || row.filename.startsWith('.')) continue
    if (deps.isDerivedScanFile(row.filename)) continue
    const sidecar = await readFields(`${deps.scansDir}/${row.filename.replace(/\.glb$/, '')}.json`)
    const named = sidecar?.['sessionId']
    const sessionId = await sessionIdOf(deps, row.filename, sidecar, index)
    const deleting = deps.beingDeleted({ filename: row.filename, sessionId })
    if (deleting === 'scan') {
      // Not listed, and so neither are its jobs nor its sightings of Things. What it recorded of an address is still cut
      // wherever else it stands, as it was before the deletion was asked for.
      addresses.push(sidecar?.['geoAddress'], ...poseAddresses(row.geoPose))
      continue
    }
    const owner = sessionId ? index.bySessionId.get(sessionId)?.['projectId'] : undefined
    // An id that is not a session id's shape is not followed at all.
    const sessionWithheld = (typeof named === 'string' && named !== '' && !SESSION_ID_RE.test(named)) ||
      (sessionId !== null && (elsewhere.has(sessionId) || (typeof owner === 'string' && owner !== '' && owner !== projectId)))
    // A session whose frames are being deleted is not read either: the sidecar alone, as once the session has gone.
    const meta = sessionWithheld || deleting === 'frames' ? sidecar ?? {} : await deps.readScanMeta(row.filename, index)
    if (scanProjectId(meta) !== projectId) continue
    addresses.push(meta['geoAddress'], ...poseAddresses(row.geoPose))
    scans.push({ row, meta, sessionWithheld })
  }
  return {
    world,
    slug,
    scans,
    secrets: [token, ...secretsOf(world)],
    addresses: [...new Set(addresses.filter((address): address is string => typeof address === 'string'))],
  }
}

function placeOf({ world, slug }: Opened) {
  // Not `world.name`: it begins with the street address, and may carry one the Place no longer stores.
  return { projectId: world.projectId, worldSlug: slug, worldUpdatedAt: world.updatedAt }
}

function captureKindOf(scan: PlaceScan): 'room' | 'person' {
  return scan.meta['captureKind'] === 'person' || scan.meta['source'] === 'person-capture' ? 'person' : 'room'
}

// A row the world built may hold what a withheld session recorded, so for such a scan the sidecar answers instead.
const scaleKindOf = (scan: PlaceScan | undefined): ScaleKind | 'unknown' =>
  asScaleKind(scan?.sessionWithheld ? calibrationScaleFromMeta(scan.meta).scaleKind : scan?.row.scaleKind) ?? 'unknown'

const count = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null

function scanSummary(scan: PlaceScan) {
  const { row, meta, sessionWithheld } = scan
  const text = (value: unknown): string | null => typeof value === 'string' ? value : null
  return {
    scanId: row.scanId,
    name: row.name,
    captureKind: captureKindOf(scan),
    status: sessionWithheld ? 'unknown' : row.status,
    capturedAt: sessionWithheld ? text(meta['capturedAt']) : row.capturedAt ?? null,
    scaleKind: scaleKindOf(scan),
    calibrationStatus: row.calibrationStatus ?? 'unknown',
    qualityStatus: (sessionWithheld ? text(asFields(meta['qualitySummary'])?.['status']) : row.qualitySummary?.status) ?? 'unknown',
    pointCount: count(sessionWithheld ? meta['pointCount'] : row.pointCount),
    detectionCount: count(sessionWithheld ? meta['detectionCount'] : row.detectionCount),
  }
}

// ── Jobs ────────────────────────────────────────────────────────────────────

/** The scan of this Place a job is about; `null` for a job about none; `undefined` for one about a scan that is not here. */
function scanOfJob(job: WorldJob, scans: readonly PlaceScan[]): PlaceScan | null | undefined {
  const filename = job.payload?.['filename']
  if (!job.scanId && typeof filename !== 'string') return null
  return scans.find(({ row }) => job.scanId
    ? row.scanId === job.scanId || row.filename === job.scanId
    : row.filename === filename)
}

interface PlaceJobs {
  jobs: Array<{ job: WorldJob; scan: PlaceScan | null }>
  complete: boolean
  secrets: string[]
}

/**
 * The jobs recorded for this Place: its own world's, and the optimize jobs the server parks in the default world for a
 * scan of it (ADR 0003). No other Place's world is read.
 */
async function placeJobs(opened: Opened, deps: AssistRouteDeps): Promise<PlaceJobs> {
  const out: PlaceJobs = { jobs: [], complete: true, secrets: [] }
  const add = (stored: unknown, fromDefault: boolean) => {
    for (const job of Array.isArray(stored) ? stored as Array<WorldJob | null> : []) {
      if (!job || typeof job !== 'object' || typeof job.jobId !== 'string') continue
      const scan = scanOfJob(job, opened.scans)
      if (scan === undefined || (fromDefault && (scan === null || job.type !== 'optimize-scan'))) continue
      out.jobs.push({ job, scan })
    }
  }
  add(opened.world.jobs, false)
  const fallback = await readWorldFile(`${deps.worldsDir}/default.json`)
  if (fallback.state === 'read') {
    out.secrets = secretsOf(fallback.world)
    add(fallback.world.jobs, true)
  } else if (fallback.state === 'unreadable') {
    out.complete = false
  }
  out.jobs.sort((a, b) => String(b.job.createdAt).localeCompare(String(a.job.createdAt)))
  return out
}

function jobSummary({ job, scan }: PlaceJobs['jobs'][number]) {
  const artifacts = Array.isArray(job.artifacts) ? job.artifacts : []
  const reviewStatus = artifacts.map((artifact) => artifact?.metadata?.['reviewStatus']).find((value) => typeof value === 'string')
  const named = (key: string) => typeof job.payload?.[key] === 'string' ? { [key]: job.payload[key] as string } : {}
  return {
    jobId: job.jobId,
    type: job.type,
    status: job.status,
    // What the job came to. `status` alone reads 'completed' for a skip and for a placeholder.
    ...jobOutcome(job),
    scanId: scan?.row.scanId ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    progress: count(job.progress),
    message: jobOutcomeText(job),
    ...(reviewStatus ? { reviewStatus } : {}),
    artifactTypes: artifacts.map((artifact) => artifact?.type).filter((type) => typeof type === 'string'),
    ...named('task'),
    ...named('thingId'),
  }
}

// ── Things ──────────────────────────────────────────────────────────────────

const round = (value: number): number => Math.round(value * 1000) / 1000

/** What a person did to the things and objects of the listed scans (resolveEdits, src/shared/thing_tags.ts). */
function editsOf({ world, scans }: Opened): ResolvedEdits {
  return resolveEdits({
    things: Array.isArray(world.things) ? world.things : [],
    thingObservations: Array.isArray(world.thingObservations) ? world.thingObservations : [],
    editPatches: Array.isArray(world.editPatches) ? world.editPatches : [],
  }, scans.map(({ row }) => row))
}

/**
 * The Things of this Place that a scan still in it observed, or that a person made, and the objects a person added by hand
 * that no Thing holds, with the person's own names, tags, moves and deletions applied. Their notes and descriptions are
 * not sent.
 */
function thingsOf({ world, scans }: Opened, edits: ResolvedEdits) {
  const byScanId = new Map(scans.map((scan) => [scan.row.scanId, scan]))
  const things: Thing[] = Array.isArray(world.things) ? world.things : []

  const listed = (at: Vec3 | undefined, scanIds: readonly string[]) => {
    const kinds = [...new Set(scanIds.map((scanId) => scaleKindOf(byScanId.get(scanId))))]
    // In the Place's own frame, not on Earth. `scaleKind` says what its unit is worth; scans that disagree, or none,
    // make it unknown.
    return at
      ? { x: round(at.x), y: round(at.y), z: round(at.z), frame: 'place' as const, scaleKind: kinds.length === 1 ? kinds[0]! : 'unknown' as const }
      : null
  }

  const out = []
  for (const thing of things) {
    if (thing.projectId && thing.projectId !== world.projectId) continue
    const edit = edits.things.get(thing.thingId)!
    // A sighting a person hid or deleted no longer counts, and a Thing whose every sighting is gone is not listed.
    const seen = edit.sightings
    if (edit.gone || (seen.length === 0 && thing.origin !== 'user')) continue
    const scanIds = [...new Set(seen.map((observation) => observation.scanId))]
    const confidences = seen.map((observation) => observation.confidence).filter((value): value is number => typeof value === 'number')
    out.push({
      thingId: thing.thingId as string | null,
      label: edit.tag.label ?? thing.canonicalLabel,
      labelSource: edit.tag.label ? 'user' : 'detector',
      category: edit.tag.category ?? null,
      origin: thing.origin,
      changeKind: thing.changeKind ?? null,
      position: listed(edit.position ?? thing.position, scanIds),
      scanIds,
      observationCount: seen.length,
      maxConfidence: confidences.length > 0 ? Math.max(...confidences) : null,
    })
  }

  const claimed = new Set((Array.isArray(world.thingObservations) ? world.thingObservations : [])
    .map((observation) => objectKey(observation.scanId, observation.targetId)))
  const patches = Array.isArray(world.editPatches) ? world.editPatches : []
  for (const { row } of scans) {
    const matrix = row.localToWorld?.length === 16 ? row.localToWorld : identityMatrix()
    for (const added of userObjectsForScan(patchesForScan(patches, row), row.scanId)) {
      const key = objectKey(row.scanId, added.targetId)
      const edit = edits.objects.get(key)
      if (claimed.has(key) || edit?.hidden) continue
      out.push({
        thingId: null,
        objectId: added.targetId,
        label: edit?.tag.label ?? added.label,
        labelSource: 'user',
        category: edit?.tag.category ?? null,
        origin: 'user' as const,
        changeKind: null,
        position: listed(edit?.position ?? transformPoint(matrix, added.position), [row.scanId]),
        scanIds: [row.scanId],
        observationCount: 1,
        maxConfidence: null,
      })
    }
  }
  return out
}

/**
 * The labels the scanner itself recorded for one scan, counted, without those a person hid or deleted. No position: it is
 * in that scan's session frame.
 */
function detectionsOf(scan: PlaceScan, edits: ResolvedEdits) {
  const stored = scan.meta['detections']
  // The ids thing matching and the editor give the recorded detections, so a deleted one is left out.
  const recorded = thingLikesForScan({ scanId: scan.row.scanId, sessionId: scan.row.sessionId }, readSidecarDetections(stored))
  let next = 0
  const labels = new Map<string, { count: number; maxConfidence: number | null }>()
  for (const item of Array.isArray(stored) ? stored : []) {
    const like = readSidecarDetections([item]).length > 0 ? recorded[next++] : undefined
    if (like && edits.objects.get(objectKey(scan.row.scanId, like.targetId))?.hidden) continue
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : null
    const label = record?.['label']
    if (typeof label !== 'string' || !label) continue
    const entry = labels.get(label) ?? { count: 0, maxConfidence: null }
    entry.count += 1
    const confidence = count(record['confidence'])
    if (confidence !== null) entry.maxConfidence = Math.max(entry.maxConfidence ?? 0, confidence)
    labels.set(label, entry)
  }
  return {
    scanId: scan.row.scanId,
    // `null` records nothing either way; an empty list says the scan recorded no detection.
    labels: Array.isArray(stored) ? [...labels].map(([label, entry]) => ({ label, ...entry })) : null,
  }
}

// ── Routes ──────────────────────────────────────────────────────────────────

export function registerAssistRoutes(app: Hono, deps: AssistRouteDeps): void {
  app.get('/worlds/:slug/assist', async (c) => {
    const opened = await open(c, deps)
    if (opened instanceof Response) return opened
    const jobs = await placeJobs(opened, deps)
    const edits = editsOf(opened)
    const things = thingsOf(opened, edits)
    return c.json(redactForAssist({
      schemaVersion: ASSIST_SCHEMA_VERSION,
      observedAt: new Date().toISOString(),
      place: placeOf(opened),
      scans: opened.scans.map(scanSummary),
      things: things.slice(0, ASSIST_MAX_THINGS),
      thingsTruncated: things.length > ASSIST_MAX_THINGS,
      detections: opened.scans.map((scan) => detectionsOf(scan, edits)),
      jobs: jobs.jobs.slice(0, ASSIST_MAX_JOBS).map(jobSummary),
      jobsTruncated: jobs.jobs.length > ASSIST_MAX_JOBS,
      jobHistoryComplete: jobs.complete,
    }, [...opened.secrets, ...jobs.secrets], opened.addresses))
  })

  app.get('/worlds/:slug/assist/scans/:scanId', async (c) => {
    const opened = await open(c, deps)
    if (opened instanceof Response) return opened
    const scan = opened.scans.find(({ row }) => row.scanId === c.req.param('scanId'))
    if (!scan) return c.json({ error: 'Scan not found in this Place' }, 404)
    const jobs = await placeJobs(opened, deps)
    const mine: ReviewJob[] = jobs.jobs.filter((entry) => entry.scan === scan).map(({ job }) => {
      const { jobId, type, status, result, error, artifacts, payload, createdAt } = job
      return { jobId, type, status, result, error, artifacts, payload, createdAt }
    })
    // Redacted before it is judged, so a suggestion that quotes an error quotes the cut one.
    const secrets = [...opened.secrets, ...jobs.secrets]
    const safeJobs = redactForAssist(mine, secrets, opened.addresses)
    const review = await readCaptureReview(deps, scan.row.filename, async () => ({ jobs: safeJobs, complete: jobs.complete }), {
      withholdSession: scan.sessionWithheld,
      // Asked of each session the review would read, as the review reads it.
      sessionBeingDeleted: (sessionId) => deps.beingDeleted({ filename: scan.row.filename, sessionId }) !== null,
    })
    if (!review) return c.json({ error: 'Nothing on this server records that scan any more' }, 404)
    return c.json(redactForAssist({
      schemaVersion: ASSIST_SCHEMA_VERSION,
      observedAt: new Date().toISOString(),
      place: placeOf(opened),
      scan: scanSummary(scan),
      review,
      next: suggestNextActions({ review, jobs: safeJobs, captureKind: captureKindOf(scan) }),
    }, secrets, opened.addresses))
  })
}
