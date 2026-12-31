import type { Context, Hono } from 'hono'
import * as fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { withSessionRecordLock } from './session_deletion.ts'
import { FRAME_RECEIPTS_ENABLED, KEYFRAME_LOG_MAX_BYTES } from './wp-a-keyframes.ts'
import type { WorldProject, WorldJob } from '../src/world/types.ts'
import { computeStatus } from './compute/pool.ts'
import type { RecognitionPool } from './recognition_pool.ts'
import { sessionIsBeingDeleted, scanIsBeingDeleted } from './scan_job_guard.ts'
import { isOwnedBy, ownerFromRecord, type ScanOwner } from './scan_owner.ts'
import { parseKeyframeRetentionDays, KEYFRAME_RETENTION_ENV } from './keyframe_retention.ts'
import { isServerSessionId } from '../src/shared/session-id.ts'
import { isJsonContentType, readTextCapped } from './wp-a-body.ts'
import { scenePlanSource } from './floor_plan.ts'
import { consoleHtml, consoleJs } from './capture_console.ts'

type Row = Record<string, unknown>
type Details = {
  owner(c: Context): Promise<ScanOwner | null>
  ownerRole(owner: ScanOwner): boolean
  modelReady(): boolean
  recognition: RecognitionPool
  list(): Promise<Map<string, Row>>
  sessionDir(id: string): string | null
  scanPath(filename: string): string
  safeFile(filename: string): string | null
  metadata(filename: string): Promise<Row | null>
  worldSlug(id: string): string
  worldPath(slug: string): string
  count(dir: string): Promise<number>
  retry(c: Context, slug: string, filename: string, session: string, job: string): Promise<boolean>
}
const row = (x: unknown): Row => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : {})
const count = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : 0)
const dateValue = (x: unknown) =>
  typeof x === 'string' && Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : null
async function readSmall(file: string, max: number) {
  try {
    const st = await fs.lstat(file)
    if (st.isFile() && st.size <= max) return row(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch {
    /* Not generated or no longer present. */
  }
  return {}
}
/** Read only after checking ownership, under the same lock as upload and finalize.
 * A retry replaces the line and JPEG. An old hashless line, interrupted write,
 * duplicate index or changed photo cannot certify the named frame. */
async function acceptedFrameAt(dir: string, index: number) {
  const name = 'kf-' + String(index).padStart(5, '0') + '.jpg'
  try {
    const log = dir + '/keyframes.jsonl'
    const stat = await fs.lstat(log)
    if (!stat.isFile() || stat.size > KEYFRAME_LOG_MAX_BYTES) return null
    let found: Row | undefined
    for (const line of (await fs.readFile(log, 'utf8')).split('\n')) {
      if (!line) continue
      const record = row(JSON.parse(line))
      if (record.index !== index && record.file !== name) continue
      if (found || record.index !== index || record.file !== name) return null
      found = record
    }
    if (!found || typeof found.imageSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(found.imageSha256)) return null
    const image = dir + '/' + name
    const photo = await fs.lstat(image)
    if (!photo.isFile() || !photo.size || photo.size !== found.bytes) return null
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(image)) digest.update(chunk)
    if (digest.digest('hex') !== found.imageSha256) return null
    const epoch = found.epoch
    return {
      index,
      epoch: typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : null,
      imageSha256: found.imageSha256,
      arRunSha256: typeof found.arRunId === 'string' && found.arRunId
        ? createHash('sha256').update(found.arRunId).digest('hex') : null,
    }
  } catch {
    return null
  }
}

export function canRetry(job: WorldJob, jobs: WorldJob[]) {
  return (
    !!job.scanId &&
    job.status === 'failed' &&
    ['floor-plan', 'optimize-scan', 'colmap-poses', 'depth-reconstruct', 'splat-train'].includes(job.type) &&
    !jobs.some(
      (other) =>
        other !== job &&
        other.type === job.type &&
        other.scanId === job.scanId &&
        (other.status === 'queued' || other.status === 'processing' || other.createdAt >= job.createdAt),
    )
  )
}

export function registerCaptureReceipts(app: Hono, d: Details) {
  const absent = (c: Context) => c.json({ error: 'Capture unavailable.' }, 404)
  const login = (c: Context) => c.json({ error: 'Sign in to read your captures.' }, 401)
  const valid = (id: string) => isServerSessionId(id) && !sessionIsBeingDeleted(id)
  const owned = (r: Row, user: ScanOwner) => isOwnedBy(ownerFromRecord(r), user)
  app.use('/capture/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.get('/capture/status', async (c) => {
    const owner = await d.owner(c)
    if (!owner) return login(c)
    const retention = parseKeyframeRetentionDays(process.env[KEYFRAME_RETENTION_ENV])
    return c.json({
      signedIn: true,
      admin: d.ownerRole(owner),
      roomInvites: true,
      receipt: true,
      retentionDays: retention.days,
      retentionValid: !retention.problem,
      modelReady: d.modelReady(),
      compute: { recognitionPool: d.recognition.status().burst !== 'off', solvePool: !!process.env.SCAN_COMPUTE_DIR },
    })
  })
  app.get('/capture/admin', async (c) => {
    const user = await d.owner(c)
    if (!user) return login(c)
    if (!d.ownerRole(user)) return c.json({ error: 'Server owner access required.' }, 403)
    return c.json({ recognition: d.recognition.status(), solve: await computeStatus() })
  })
  app.get('/capture/console', async (c) => {
    if (!(await d.owner(c))) return login(c)
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    )
    return c.html(consoleHtml)
  })
  app.get('/capture/console.js', (c) => c.body(consoleJs, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }))

  // Only server-owned session IDs can reach disk. A phone can send a GLB
  // association, so require a reciprocal link and matching actual owner too.
  async function session(owner: ScanOwner, id: string) {
    if (!valid(id)) return null
    const dir = d.sessionDir(id)
    if (!dir) return null
    const record = await readSmall(dir + '/session.json', 32 << 20)
    if (record.sessionId !== id || !owned(record, owner)) return null
    const filename =
      typeof record.glbFilename === 'string' && record.glbFilename.endsWith('.glb')
        ? d.safeFile(record.glbFilename)
        : null
    if (!filename) return { record, dir, link: null }
    if (scanIsBeingDeleted(filename)) return null
    const meta = await d.metadata(filename)
    if (!meta || meta.sessionId !== id || !owned(meta, owner)) return null
    const slug = typeof meta.projectId === 'string' && meta.projectId ? d.worldSlug(meta.projectId) : 'default'
    return { record, dir, link: { filename, slug, meta } }
  }
  function summary(id: string, r: Row) {
    return {
      id,
      source: r.source === 'quest-passthrough' ? 'Quest' : 'Capture',
      startedAt: dateValue(r.startedAt),
      finishedAt: dateValue(r.finalizedAt),
      photos: count(r.keyframeCount),
    }
  }
  app.get('/capture/receipts', async (c) => {
    const owner = await d.owner(c)
    if (!owner) return login(c)
    const entries = await d.list()
    return c.json(
      [...entries]
        .filter(
          ([id, r]) =>
            valid(id) &&
            r.sessionId === id &&
            owned(r, owner) &&
            !(typeof r.glbFilename === 'string' && scanIsBeingDeleted(r.glbFilename)),
        )
        .map(([id, r]) => summary(id, r))
        .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
        .slice(0, 30),
    )
  })
  app.get('/capture/receipts/:id', async (c) => {
    const owner = await d.owner(c)
    if (!owner) return login(c)
    const id = c.req.param('id')
    const indices = c.req.queries('frameIndex')
    if (!indices) return details(c, owner, id)
    if (!FRAME_RECEIPTS_ENABLED || !valid(id)) return absent(c)
    if (indices.length !== 1 || !/^(0|[1-9][0-9]{0,4})$/.test(indices[0]!)) {
      return c.json({ error: 'Specify a single frame index.' }, 400)
    }
    return withSessionRecordLock(id, () => details(c, owner, id, Number(indices[0])))
  })

  async function details(c: Context, owner: ScanOwner, id: string, index?: number) {
    const capture = await session(owner, id)
    if (!capture) return absent(c)
    const { record, dir, link } = capture
    const acceptedFrame = index === undefined ? null : await acceptedFrameAt(dir, index)
    if (index !== undefined && !acceptedFrame) return absent(c)
    const photos = await d.count(dir)
    const meta = link?.meta ?? {}
    const graph = row(meta.sceneGraph)
    const measured = scenePlanSource(meta)
    const enrichment = row(record.questEnrichment)
    const plan = link ? await readSmall(d.scanPath(link.filename).replace(/\.json$/, '.floor-plan.json'), 8 << 20) : {}
    const world = link ? ((await readSmall(d.worldPath(link.slug), 64 << 20)) as Partial<WorldProject>) : {}
    const scan = world.scans?.find((s) => s.filename === link?.filename && s.sessionId === id)
    const jobs = scan && Array.isArray(world.jobs) ? world.jobs.filter((j) => j.scanId === scan.scanId) : []
    if (!valid(id) || (link && scanIsBeingDeleted(link.filename))) return absent(c)
    const anchor = measured?.syncAnchor
    const stored = row(plan.syncAnchor)
    const matches =
      !!anchor &&
      measured.measuredEpoch === anchor.epoch &&
      plan.measuredEpoch === anchor.epoch &&
      stored.epoch === anchor.epoch &&
      (['position', 'forward'] as const).every((key) =>
        (['x', 'y', 'z'] as const).every((axis) => row(stored[key])[axis] === anchor[key][axis]),
      )
    const isPlan = !!link && Array.isArray(plan.walls) && Array.isArray(plan.rooms)
    // Keep the latest attempt visible even after several retries or a long solve history.
    const stages = jobs
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 40)
      .map((j) => ({
        jobId: j.jobId,
        type: j.type,
        status: j.outcome === 'skipped' ? 'skipped' : j.status,
        retryable: canRetry(j, jobs),
        updatedAt: dateValue(j.updatedAt),
        waitingMs:
          j.status === 'queued' && dateValue(j.createdAt) ? Math.max(0, Date.now() - Date.parse(j.createdAt)) : null,
      }))
    return c.json({
      ...summary(id, record),
      ...(acceptedFrame ? { acceptedFrame } : {}),
      photos,
      registered: !!scan,
      planes: Array.isArray(graph.planes) ? graph.planes.length : 0,
      measuredEpoch: measured?.measuredEpoch ?? null,
      syncPoint: anchor
        ? 'saved'
        : record.syncPointStatus === 'rejected' || meta.syncPointStatus === 'rejected'
          ? 'rejected'
          : 'absent',
      direction: !!anchor,
      plan: isPlan ? 'saved' : (stages.find((j) => j.type === 'floor-plan')?.status ?? 'absent'),
      planMark: isPlan && matches,
      recognition: {
        status: ['processing', 'partial', 'complete'].includes(String(enrichment.status))
          ? String(enrichment.status)
          : 'unknown',
        total: count(enrichment.total),
        processed: count(enrichment.processed),
        failed: count(enrichment.failed),
      },
      stages,
    })
  }
  app.post('/capture/receipts/:id/retry', async (c) => {
    const owner = await d.owner(c)
    if (!owner) return login(c)
    if (!isJsonContentType(c.req.header('Content-Type'))) return c.json({ error: 'Send JSON.' }, 415)
    const text = await readTextCapped(c.req.raw, 1024).catch(() => '')
    if (text === null) return c.json({ error: 'Request too large.' }, 413)
    let job: unknown
    try {
      job = row(JSON.parse(text)).jobId
    } catch {
      /* invalid below */
    }
    if (typeof job !== 'string' || !/^job-[a-z0-9-]{1,96}$/i.test(job))
      return c.json({ error: 'Check the job ID.' }, 400)
    const id = c.req.param('id')
    const captured = await session(owner, id)
    if (!captured?.link) return absent(c)
    const { slug, filename } = captured.link
    if (!(await d.retry(c, slug, filename, id, job)))
      return c.json({ error: 'Stage unavailable, access denied or already retried.' }, 409)
    return c.json({ queued: true }, 202)
  })
}
