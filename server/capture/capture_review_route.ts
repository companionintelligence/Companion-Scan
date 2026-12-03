/**
 * `GET /scans/:filename/capture-review`: reads what is already on disk about one scan and hands it to `reviewCapture`
 * (src/shared/capture-review.ts), which makes every judgement.
 *
 * **It only reads.** Nothing here calls the world loaders of server/main.ts: `findWorld`, `loadWorld` and the world
 * refresh build and save worlds, with new member tokens, on a first read, and heal what they find. The world files are
 * read as they lie (a save is a temp file and a rename, so a read sees a whole file), and the sidecar, the session and
 * the manifests are opened and never written.
 *
 * **Who may ask.** The path is under `/scans`, so the Companion session guard server/main.ts puts on
 * `SESSION_GUARDED_PATHS` covers it, as it covers the rest of a scan's data. No world member token opens it when the
 * guard is on.
 *
 * **What is being deleted.** A scan whose deletion has been asked for is answered 404 before it gets here, as every
 * `/scans` path of it is (main.ts). A capture session whose frames are being deleted, also while that deletion waits for
 * a job to stop (C-01), is not read at all: the scan is reviewed as it will be once they are gone.
 *
 * Text a runner or a job recorded is cut of server paths before it is judged, as the other routes that serve it do
 * (server/wp-a-log.ts).
 */
import type { Hono } from 'hono'
import * as fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import {
  reviewCapture,
  type CaptureReview,
  type ReviewJob,
  type ReviewKeyframes,
  type ReviewSessionOrigin,
  type ReviewSource,
} from '../../src/shared/capture-review.ts'
import { calibrationScaleFromMeta } from '../calibration_fields.ts'
import { frameEpochFieldsFromMeta } from '../frame_epoch_fields.ts'
import { isNotFound } from '../fs_util.ts'
import { scanIdFor } from '../scan_id.ts'
import { loadSessionIndex, type SessionIndex } from '../scan_index.ts'
import { SESSION_ID_RE, sessionDirPath } from '../session_id.ts'
import { jsonWithoutServerPaths } from '../wp-a-log.ts'

export interface CaptureReviewRouteDeps {
  scansDir: string
  sessionsDir: string
  worldsDir: string
  /** The server's own filename rules, so a scan is named here as everywhere else. */
  safeScanName(raw: string): string | null
  isDerivedScanFile(name: string): boolean
  /** Whether a capture session's frames are being deleted (server/scan_job_guard.ts): such a session is not read. */
  sessionIsBeingDeleted(sessionId: string): boolean
}

type Fields = Record<string, unknown>

function fields(source: ReviewSource): Fields | null {
  return source.state === 'read' && source.value && typeof source.value === 'object' && !Array.isArray(source.value)
    ? source.value as Fields
    : null
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

async function readJson(path: string): Promise<ReviewSource> {
  try {
    return { state: 'read', value: JSON.parse(await fs.readFile(path, 'utf8')) }
  } catch (error) {
    return { state: isNotFound(error) ? 'missing' : 'unreadable' }
  }
}

/**
 * The sidecar or the session record. One that is not a JSON object cannot be read: what it names or records is unknown,
 * which is not the same as its saying nothing.
 */
async function readRecord(path: string): Promise<ReviewSource> {
  const source = await readJson(path)
  return source.state === 'read' && !fields(source) ? { state: 'unreadable' } : source
}

/** A manifest as it may be shown: the same JSON with every server path cut to its file name. */
async function readManifest(path: string): Promise<ReviewSource> {
  const source = await readJson(path)
  return source.state === 'read' ? { state: 'read', value: jsonWithoutServerPaths(source.value).value } : source
}

async function statOrNull(path: string): Promise<Stats | null> {
  try {
    return await fs.stat(path)
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

/** Whether anything is at `path`. A name the file system refuses is a name nothing is at. */
async function exists(path: string): Promise<boolean> {
  return await fs.stat(path).then(() => true, () => false)
}

/**
 * The scan's capture session, resolved as `sessionForScan` (server/scan_index.ts) does: the one the sidecar names, else
 * the first whose record names the scan. A session-backed scan (`<sessionId>.glb`) is its own session. The id is
 * checked before it becomes a path: a sidecar is what a client uploaded.
 */
export async function sessionIdOf(
  deps: CaptureReviewReadDeps,
  filename: string,
  sidecar: Fields | null,
  /** For a caller that asks about many scans, so that the sessions are swept once (server/scan_index.ts). */
  loaded?: SessionIndex,
  /**
   * Sessions to pass over as if they were already gone, as a session whose frames are being deleted will be. One the
   * sidecar names is still the scan's session, as it is once its folder has gone.
   */
  passOver: (sessionId: string) => boolean = () => false,
): Promise<string | null> {
  const named = sidecar?.['sessionId']
  if (typeof named === 'string' && named !== '') return SESSION_ID_RE.test(named) ? named : null
  const index = loaded ?? await loadSessionIndex(deps.sessionsDir)
  for (const [id, session] of index.bySessionId) {
    if (session['glbFilename'] === filename && SESSION_ID_RE.test(id) && !passOver(id)) return id
  }
  const base = filename.replace(/\.glb$/, '')
  const dir = sessionDirPath(deps.sessionsDir, base)
  return dir && !passOver(base) && await exists(dir) ? base : null
}

function originOf(session: ReviewSource): ReviewSessionOrigin {
  if (session.state === 'unreadable') return { recordUnreadable: true }
  const record = fields(session)
  return {
    ...(typeof record?.['source'] === 'string' ? { source: record['source'] } : {}),
    ...(typeof record?.['captureKind'] === 'string' ? { captureKind: record['captureKind'] } : {}),
    ...(record?.['thumbnailsUnavailable'] === true ? { thumbnailsUnavailable: true } : {}),
  }
}

async function keyframesOf(
  dir: string | null,
  sessionId: string | null,
  session: ReviewSource,
  recordedCount: number | undefined,
  /** The session's frames are being deleted: its folder is not looked at, and reads as gone. */
  going = false,
): Promise<ReviewKeyframes> {
  const recorded = recordedCount === undefined ? {} : { recordedCount }
  if (!dir || !sessionId) return { state: 'no-session', ...recorded }
  try {
    if (going || !(await statOrNull(dir))?.isDirectory()) return { state: 'session-missing', sessionId, ...recorded }
    const log = await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8').catch((error) => {
      // A session that has had no frame has no log.
      if (isNotFound(error)) return ''
      throw error
    })
    return { state: 'present', sessionId, count: log.split('\n').filter(Boolean).length, origin: originOf(session) }
  } catch {
    return { state: 'unreadable', sessionId, ...recorded }
  }
}

/**
 * The summary as it was stored: the sidecar's, else the session's (as `readScanMeta` merges them), else the flat
 * `quality*` keys an upload also writes. Unlike `qualitySummaryFromMeta` in server/main.ts this fills in no status.
 */
function qualitySummaryOf(sidecar: ReviewSource, session: ReviewSource): ReviewSource {
  const meta: Fields = { ...fields(session), ...fields(sidecar) }
  const embedded = fields(sidecar)?.['qualitySummary'] ?? fields(session)?.['qualitySummary']
  if (embedded !== undefined && embedded !== null) {
    return typeof embedded === 'object' && !Array.isArray(embedded)
      ? { state: 'read', value: { ...embedded, ...frameEpochFieldsFromMeta(meta) } }
      : { state: 'unreadable' }
  }
  // An upload with no summary writes these keys as null.
  if ((meta['qualityStatus'] ?? meta['qualityCoverageScore'] ?? null) !== null) {
    return {
      state: 'read',
      value: {
        status: meta['qualityStatus'],
        recommendations: meta['qualityRecommendations'],
        coverageScore: meta['qualityCoverageScore'],
        lowLightFrames: meta['qualityLowLightFrames'],
        driftEvents: meta['qualityDriftEvents'],
        reflectiveWarnings: meta['qualityReflectiveWarnings'],
        missingAreas: meta['qualityMissingAreas'],
        ...frameEpochFieldsFromMeta(meta),
      },
    }
  }
  return sidecar.state === 'unreadable' || session.state === 'unreadable' ? { state: 'unreadable' } : { state: 'missing' }
}

/** The jobs every world file records for this scan, read without loading a world. */
async function jobsOf(worldsDir: string, filename: string): Promise<{ jobs: ReviewJob[]; complete: boolean }> {
  const scanId = scanIdFor(filename)
  const jobs: ReviewJob[] = []
  let complete = true
  let names: string[] = []
  try {
    names = (await fs.readdir(worldsDir)).filter((name) => name.endsWith('.json')).sort()
  } catch (error) {
    if (!isNotFound(error)) complete = false
  }
  for (const name of names) {
    const world = await readJson(`${worldsDir}/${name}`)
    if (world.state === 'missing') continue
    const content = fields(world)
    if (!content) {
      complete = false
      continue
    }
    const stored = Array.isArray(content['jobs']) ? content['jobs'] as Array<ReviewJob & { scanId?: unknown } | null> : []
    for (const job of stored) {
      if (!job || typeof job !== 'object') continue
      const forScan = job.scanId ? job.scanId === scanId || job.scanId === filename : job.payload?.['filename'] === filename
      if (!forScan) continue
      const { jobId, type, status, result, error, artifacts, payload, createdAt } = job
      jobs.push(jsonWithoutServerPaths({ jobId, type, status, result, error, artifacts, payload, createdAt }).value as ReviewJob)
    }
  }
  return { jobs, complete }
}

export type CaptureReviewReadDeps = Pick<CaptureReviewRouteDeps, 'scansDir' | 'sessionsDir'>

/**
 * The review of one scan from what is on disk, or null when no file, sidecar or capture session holds it. `filename` is
 * a checked scan filename. `jobs` says which job history the caller may read. `withholdSession` is for a caller that
 * may not see the capture session the scan names: nothing of that session is read. `sessionBeingDeleted` says which
 * sessions are having their frames deleted (C-01): nothing of such a session is read either, and the scan is reviewed as
 * it will be once they are gone, its stages not recorded and its frames not on this server.
 */
export async function readCaptureReview(
  deps: CaptureReviewReadDeps,
  filename: string,
  jobs: () => Promise<{ jobs: ReviewJob[]; complete: boolean }>,
  { withholdSession = false, sessionBeingDeleted = () => false }: {
    withholdSession?: boolean
    sessionBeingDeleted?: (sessionId: string) => boolean
  } = {},
): Promise<CaptureReview | null> {
  const base = filename.replace(/\.glb$/, '')
  const sidecar = await readRecord(`${deps.scansDir}/${base}.json`)
  const sessionId = withholdSession ? null : await sessionIdOf(deps, filename, fields(sidecar), undefined, sessionBeingDeleted)
  // Only a session the sidecar names can be one being deleted here, `sessionIdOf` passing over the others, so the scan
  // is still known by its sidecar.
  const going = sessionId !== null && sessionBeingDeleted(sessionId)
  const dir = sessionId ? sessionDirPath(deps.sessionsDir, sessionId) : null
  const session: ReviewSource = dir && !going ? await readRecord(`${dir}/session.json`) : { state: 'missing' }
  // A scan is its file, its sidecar or its capture session; a session-backed scan may have no file yet.
  const known = session.state === 'read' ||
    await exists(`${deps.scansDir}/${base}.json`) ||
    await exists(`${deps.scansDir}/${filename}`) ||
    (dir !== null && sessionId === base && await exists(dir))
  if (!known) return null

  const meta: Fields = { ...fields(session), ...fields(sidecar) }
  // With the sidecar unreadable and no other tie to a session, what the session holds is unknown, not absent.
  const sidecarHidesSession = sidecar.state === 'unreadable' && sessionId === null
  const inSession = async (file: string): Promise<ReviewSource> => {
    if (withholdSession) return { state: 'unreadable', file: 'other-place' }
    if (sidecarHidesSession) return { state: 'unreadable', file: 'sidecar' }
    return dir && !going ? await readManifest(`${dir}/${file}`) : { state: 'missing' }
  }
  return reviewCapture({
    qualitySummary: qualitySummaryOf(sidecar, session),
    colmap: await inSession('colmap-poses.manifest.json'),
    lingbot: await inSession('lingbot-map.manifest.json'),
    splat: await readManifest(`${deps.scansDir}/${base}.splat-train.manifest.json`),
    scale: { ...calibrationScaleFromMeta(meta), unreadable: sidecar.state === 'unreadable' || session.state === 'unreadable' },
    keyframes: withholdSession
      ? { state: 'unreadable', file: 'other-place' }
      : sidecarHidesSession
      ? { state: 'unreadable', file: 'sidecar' }
      : await keyframesOf(dir, sessionId, session, finite(fields(sidecar)?.['keyframeCount']) ?? finite(fields(session)?.['keyframeCount']), going),
    jobs: await jobs(),
  })
}

export function registerCaptureReviewRoute(app: Hono, deps: CaptureReviewRouteDeps): void {
  app.get('/scans/:filename/capture-review', async (c) => {
    const filename = deps.safeScanName(c.req.param('filename'))
    if (!filename || !filename.endsWith('.glb') || deps.isDerivedScanFile(filename)) {
      return c.json({ error: 'Invalid filename' }, 400)
    }
    const review = await readCaptureReview(deps, filename, () => jobsOf(deps.worldsDir, filename), {
      sessionBeingDeleted: (sessionId) => deps.sessionIsBeingDeleted(sessionId),
    })
    if (!review) return c.json({ error: 'Scan not found' }, 404)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ filename, scanId: scanIdFor(filename), ...review })
  })
}
