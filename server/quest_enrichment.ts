/**
 * Enrich newly registered Quest walks through the existing private recognition
 * pool. Keyframes remain the source of truth. The queue holds only session ids,
 * never photos, prompts, credentials, or user-supplied URLs.
 */
import { createHash } from 'node:crypto'
import { lstat, opendir } from 'node:fs/promises'
import { InferenceBusyError, type RawDetection } from './inference.ts'
import { frameDetections, questFrameSnapshot, questResults, readQuestFile, QUEST_RESULTS, type QuestResults } from './quest_frame_tags.ts'
import { scanIdFor } from './scan_id.ts'
import { scanIsBeingDeleted, sessionIsBeingDeleted } from './scan_job_guard.ts'
import { ownerFromRecord } from './scan_owner.ts'
import { withSessionRecordLock } from './session_deletion.ts'
import { sessionDirPath } from './session_id.ts'
import { withWorldLock } from './world/world_lock.ts'

type Fields = Record<string, unknown>
type Options = {
  sessionsDir: string
  guarded: boolean
  maxFrames: number
  maxBytes: number
  scanMetaPath: (filename: string) => string
  projectWorldSlug: (id: string) => string
  writeJsonAtomic: (path: string, value: unknown) => Promise<void>
  available: () => number
  infer: (bytes: Uint8Array) => Promise<RawDetection[]>
}
type Frame = { index: number; digest: string }
type Result = Frame & { tags: QuestResults['results'][string] }

export function questDigest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Even coverage across a long walk. Sample each unique JPEG at most once per pass. */
export function sampleQuestFrames(digests: Map<number, string>, cap: number): Frame[] {
  const unique = new Map<string, Frame>()
  for (const [index, digest] of [...digests].sort(([a], [b]) => a - b)) {
    if (!unique.has(digest)) unique.set(digest, { index, digest })
  }
  const frames = [...unique.values()]
  if (frames.length <= cap) return frames
  return Array.from({ length: cap }, (_, i) => frames[Math.round(i * (frames.length - 1) / Math.max(cap - 1, 1))])
}

/** Use raw pixel axes, as in the headset. Always re-encode, even below the cap,
 * to remove GPS, EXIF, comments and appended bytes before either Hub sees it. */
async function prepareFrame(dir: string, frame: Frame, maxBytes: number) {
  const bytes = await readQuestFile(`${dir}/kf-${String(frame.index).padStart(5, '0')}.jpg`, maxBytes)
  if (questDigest(bytes) !== frame.digest || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Invalid Quest image')
  const { default: sharp } = await import('sharp')
  return sharp(bytes, { limitInputPixels: 32_000_000 }).resize(960, 960, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 }).toBuffer()
}

function matches(record: Fields, state: QuestResults) {
  const owner = ownerFromRecord(record)
  return record.sessionId === state.sessionId && record.source === 'quest-passthrough' &&
    (owner ? owner.sub === state.ownerSub : state.ownerSub === null && record.owner === undefined)
}

export class QuestEnrichment {
  private readonly opts: Options
  private readonly ready = new Set<string>()
  private running = false
  private readonly cap: number

  constructor(opts: Options, setting?: string) {
    this.opts = opts
    this.cap = /^[1-9]\d*$/.test(setting ?? '') && Number(setting) <= opts.maxFrames ? Number(setting) : 32
  }

  /** Called under the session lock after a successful owner-controlled registration. */
  async queue(dir: string, sessionId: string, ownerSub: string | null) {
    try {
      const prior = await questResults(dir)
      if (prior && prior.ownerSub !== ownerSub) return
      const state: QuestResults = { sessionId, ownerSub, pending: true, results: prior?.results ?? {} }
      // Only an explicit Save retries failures. Resume keeps the checkpoint, including
      // failures, and [] is a successful recognition with no additional labels.
      for (const [digest, tags] of Object.entries(state.results)) {
        if (tags === null) delete state.results[digest]
      }
      await this.opts.writeJsonAtomic(`${dir}/${QUEST_RESULTS}`, state)
      this.schedule(sessionId)
    } catch { console.warn('[quest] Could not queue background recognition') }
  }

  /** No history sweep. Only work explicitly queued before interruption can resume. */
  async resume() {
    try {
      for await (const entry of await opendir(this.opts.sessionsDir)) {
        const dir = sessionDirPath(this.opts.sessionsDir, entry.name)
        if (dir && entry.isDirectory() && (await questResults(dir).catch(() => null))?.pending) this.schedule(entry.name)
      }
    } catch { console.warn('[quest] Background queue recovery unavailable') }
  }

  private schedule(id: string) {
    this.ready.add(id)
    if (!this.running) void this.drain()
  }

  private async drain() {
    this.running = true
    try {
      // Round-robin over walks, limited by the live pool and its interactive reserve.
      for (const id of this.ready) {
        this.ready.delete(id)
        try {
          if (!this.opts.available()) {
            await new Promise(resolve => setTimeout(resolve, 500))
            this.ready.add(id)
            continue
          }
          const frames = await this.step(id)
          if (!frames?.length) continue
          const results = await Promise.all(frames.map(frame => this.process(id, frame)))
          const settled = results.filter((item): item is Result => item !== undefined)
          if (!settled.length) await new Promise(resolve => setTimeout(resolve, 500))
          if (!settled.length || (await this.step(id, settled))?.length) this.ready.add(id)
        } catch { console.warn('[quest] Background recognition paused. Retry Save to resume.') }
      }
    } finally { this.running = false }
  }

  /** Order locks as finalize does. Reload session and scan every time, including
   * after inference. An edit, filing, retry or deletion can happen while a Hub works. */
  private async locked<T>(id: string, run: (dir: string, state: QuestResults, record: Fields, scan: Fields) => Promise<T>) {
    const { sessionsDir, scanMetaPath, projectWorldSlug, guarded } = this.opts
    const filename = `${id}.glb`
    const deleted = () => sessionIsBeingDeleted(id) || scanIsBeingDeleted(filename)
    return withSessionRecordLock(id, async () => {
      const dir = sessionDirPath(sessionsDir, id)
      if (!dir || deleted() || !await lstat(dir).then(stat => stat.isDirectory(), () => false)) return
      const state = await questResults(dir)
      if (!state?.pending || (guarded && state.ownerSub === null)) return
      const record: Fields = JSON.parse((await readQuestFile(`${dir}/session.json`, 16 * 1024 * 1024)).toString())
      if (record.questEnrichmentEligible !== true || !matches(record, state) ||
          record.glbFilename !== filename || record.registeredScanId !== scanIdFor(filename)) return
      const slug = typeof record.projectId === 'string' ? projectWorldSlug(record.projectId) : 'default'
      return withWorldLock(slug, async () => {
        const scan: Fields = JSON.parse((await readQuestFile(scanMetaPath(filename), 64 * 1024 * 1024)).toString())
        if (deleted() || !matches(scan, state) || (scan.projectId ?? null) !== (record.projectId ?? null)) return
        return run(dir, state, record, scan)
      })
    })
  }

  private async process(id: string, frame: Frame): Promise<Result | undefined> {
    try {
      const dir = sessionDirPath(this.opts.sessionsDir, id)!
      const bytes = await prepareFrame(dir, frame, this.opts.maxBytes)
      // Recheck after decoding. Start the request under the lock but do not
      // await inference inside it, so deletion and Save remain responsive.
      const started = await this.locked(id, async (path, state) => {
        const digests = new Map<number, string>()
        if (!await questFrameSnapshot(path, this.opts.maxFrames, false, digests) ||
            digests.get(frame.index) !== frame.digest || Object.hasOwn(state.results, frame.digest) ||
            scanIsBeingDeleted(`${id}.glb`) || sessionIsBeingDeleted(id)) return
        return { request: this.opts.infer(bytes) }
      })
      if (!started) return
      const tags = frameDetections(await started.request)
      return { ...frame, tags }
    } catch (error) {
      if (error instanceof InferenceBusyError) return
      return { ...frame, tags: null }
    }
  }

  private step(id: string, completed: Result[] = []) {
    return this.locked(id, async (dir, state, record, scan) => {
      const { maxFrames, scanMetaPath, writeJsonAtomic } = this.opts
      const digests = new Map<number, string>()
      let snapshot = await questFrameSnapshot(dir, maxFrames, false, digests)
      if (!snapshot) return
      const retained = new Set(digests.values())
      for (const digest of Object.keys(state.results)) if (!retained.has(digest)) delete state.results[digest]
      for (const frame of completed) {
        if (digests.get(frame.index) === frame.digest) state.results[frame.digest] = frame.tags
      }
      const frames = sampleQuestFrames(digests, this.cap)
      const pending = frames.filter(frame => !Object.hasOwn(state.results, frame.digest))
      const jobs = pending.slice(0, Math.max(1, this.opts.available()))
      if (!completed.length && pending.length) return jobs
      if (scanIsBeingDeleted(`${id}.glb`) || sessionIsBeingDeleted(id)) return
      // Checkpoint results before publishing. An interrupted write resumes
      // from these digests and re-publishes without a second model call.
      const cachePath = `${dir}/${QUEST_RESULTS}`
      await writeJsonAtomic(cachePath, state)
      snapshot = await questFrameSnapshot(dir, maxFrames)
      if (!snapshot || scanIsBeingDeleted(`${id}.glb`) || sessionIsBeingDeleted(id)) return
      const failed = frames.filter(frame => state.results[frame.digest] === null).length
      const questEnrichment = {
        status: pending.length ? 'processing' : failed ? 'partial' : 'complete',
        total: frames.length, processed: frames.length - pending.length - failed, failed,
      }
      const frameTags = snapshot.frameTags.length ? snapshot.frameTags : undefined
      await writeJsonAtomic(scanMetaPath(`${id}.glb`), { ...scan, frameTags, questEnrichment })
      await writeJsonAtomic(`${dir}/session.json`, { ...record, frameTags, questEnrichment })
      if (!pending.length) {
        await writeJsonAtomic(cachePath, { ...state, pending: false })
        console.log(`[quest] Recognition processed ${questEnrichment.processed} of ${frames.length} unique images (${failed} failed)`)
      }
      return jobs
    })
  }
}
