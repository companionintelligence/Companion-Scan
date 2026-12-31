/**
 * One photo goes to one model at a time. The existing Hub is always first. A second
 * operator-configured Hub can handle overlapping photos, using its own peer router
 * and inference-only key. No discovery and no transfer of a primary Hub credential.
 */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { InferenceBusyError, InferenceEngine, InvalidDetectionReply, isCloudModel, type InferRequest, type RawDetection } from './inference.ts'
import { loadPreviewDetector, previewDetections } from './nanodet.ts'
import { isPrivateOnWindows } from './private_file.ts'
import { PREVIEW_HINT_MIN_SCORE } from '../src/shared/quest-frame-tags.ts'

type Env = (name: string) => string | undefined
type Worker = Pick<InferenceEngine, 'infer' | 'inFlight'>
const RETRY_AFTER_MS = 30_000
const MAX_FALLBACK_DELAY_MS = 4_000

/** Only explicit, whole slot counts change the one-photo default. */
export function recognitionSlots(value?: string): number {
  return /^[2-8]$/.test(value?.trim() ?? '') ? Number(value) : 1
}

function validEdge(edge: number) {
  return Number.isInteger(edge) && edge >= 640 && edge <= 2048
}

/**
 * Only the photo sent to an additional Hub can be reduced. Keep pixel axes and
 * the full aspect ratio so normalized boxes still refer to the original photo.
 */
export async function burstImage(bytes: Uint8Array, maxEdge: number): Promise<Uint8Array> {
  if (!validEdge(maxEdge)) return bytes
  const { default: sharp } = await import('sharp')
  const image = sharp(bytes, { limitInputPixels: 32_000_000 })
  const { width, height } = await image.metadata()
  if (Math.max(width, height) <= maxEdge) return bytes
  return image.resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer()
}

async function keyFromFile(file: string) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await handle.stat()
    if (!st.isFile() || st.size > 4096 ||
        (process.platform === 'win32' ? !(await isPrivateOnWindows(file, handle)) : (st.mode & 0o077))) {
      console.warn('[infer] SCAN_BURST_KEY_FILE refused. It must be a private file with only the key in it (docs/operations/HUB_POOL.md).')
      throw new Error('Expected a private key file')
    }
    const key = (await handle.readFile('utf8')).trim()
    if (!/^[!-~]+$/.test(key)) throw new Error('Invalid Hub key')
    return key
  } finally { await handle.close() }
}

/** Built separately so an offline second Hub never holds up startup or the first photo. */
export async function burstEngine(env: Env, fetchImpl: typeof fetch = fetch) {
  const url = new URL(env('SCAN_BURST_HUB_URL') ?? '')
  const model = env('SCAN_BURST_MODEL')?.trim()
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname.replace(/\/$/, '') !== '/api/inference/pool' || !model || isCloudModel(model)) {
    throw new Error('Expected a private HTTPS Hub pool and a local vision model')
  }
  const budget = env('OLLAMA_NUM_PREDICT')
  const settings: Record<string, string> = {
    INFERENCE_MODE: 'ollama',
    OLLAMA_HOST: url.href.replace(/\/$/, ''),
    OLLAMA_API_KEY: await keyFromFile(env('SCAN_BURST_KEY_FILE') ?? ''),
    OLLAMA_MODEL: model,
    // Model, address and credentials remain independent. Match the primary
    // output budget, including an operator's recovery from a clipped reply.
    ...(budget ? { OLLAMA_NUM_PREDICT: budget } : {}),
  }
  const engine = new InferenceEngine({
    env: (name) => settings[name], exactModel: true,
    // The tags probe has no deadline on the primary engine. Bound it here.
    fetch: (input, init) => fetchImpl(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(5000) }),
  })
  await engine.load()
  // The tag was checked above; the pool's own listing may still say the model runs elsewhere.
  if (engine.usesCloudModel) throw new Error('Expected a private HTTPS Hub pool and a local vision model')
  return engine
}

import { StageWindow, detectionReplies } from './stage_metrics.ts'

export class RecognitionPool {
  private readonly liveStats = new StageWindow()
  private readonly backgroundStats = new StageWindow()
  private readonly burstStats = new StageWindow()

  status() {
    return { slots: this.capabilities().inferenceConcurrency, backgroundAvailable:this.backgroundAvailable,
      burst: !this.connect ? 'off' : this.worker ? 'ready' : this.retryAt > Date.now() ? 'cooldown' : 'pending',
      live:this.liveStats.stats(), background:this.backgroundStats.stats(), extra:this.burstStats.stats(),
      replies: { ...detectionReplies } }
  }
  private worker?: Worker
  private loading?: Promise<void>
  private retryAt = 0
  private readonly burstMaxEdge: number
  private readonly questBurstMaxEdge: number
  private readonly primary: Worker
  private readonly slots: number
  private readonly connect?: () => Promise<Worker>
  private previewReady = false
  private previews = 0
  private active = 0
  private saved = 0

  constructor(engine: Pick<InferenceEngine, 'infer' | 'mode' | 'compact' | 'inFlight'>, env: Env,
    connect: () => Promise<Worker> = () => burstEngine(env)) {
    this.primary = engine
    this.burstMaxEdge = Number(env('SCAN_BURST_MAX_EDGE'))
    // A saved Quest frame can use a smaller inference copy. Never raise
    // the operator's global cap or change a live phone request.
    const questEdge = Number(env('SCAN_QUEST_BURST_MAX_EDGE'))
    this.questBurstMaxEdge = validEdge(questEdge) && (!validEdge(this.burstMaxEdge) || questEdge < this.burstMaxEdge)
      ? questEdge : this.burstMaxEdge
    this.slots = engine.mode === 'ollama' && !engine.compact ? recognitionSlots(env('SCAN_INFERENCE_CONCURRENCY')) : 1
    if (this.slots > 1 && ['SCAN_BURST_HUB_URL', 'SCAN_BURST_KEY_FILE', 'SCAN_BURST_MODEL'].some((k) => env(k))) {
      this.connect = connect
    }
    if (env('SCAN_PREVIEW') === 'nanodet') {
      void loadPreviewDetector().then(() => { this.previewReady = true }).catch(() => {
        console.warn('[infer] NanoDet unavailable. Check SCAN_NANODET_PATH and the CPU runtime.')
      })
    }
  }

  /** A failed probe gets another chance on a later capture, never a tight retry loop. */
  warm(): Promise<void> | undefined {
    if (!this.connect || this.worker || this.retryAt > Date.now()) return
    return this.loading ??= this.connect().then((worker) => {
      this.worker = worker
      console.log('[infer] Extra Hub ready for overlapping photos')
    }).catch(() => this.coolDown()).finally(() => { this.loading = undefined })
  }

  private coolDown() {
    this.worker = undefined
    this.retryAt = Date.now() + RETRY_AFTER_MS
    console.warn('[infer] Extra Hub unavailable. Keeping recognition on the primary model.')
  }

  capabilities() {
    return {
      inferenceConcurrency: this.connect && !this.worker ? 1 : this.slots,
      ...(this.previewReady ? { inferencePreview: 'nanodet' } : {}),
    }
  }

  get previewEnabled() { return this.previewReady }

  async preview(bytes: Uint8Array, includeMatchingCandidates = false) {
    if (!this.previewReady || this.previews >= 2) throw new InferenceBusyError('Preview unavailable')
    this.previews++
    try {
      // Stateless. Only a client doing second-pass association gets weak
      // candidates. Older clients show every returned label immediately.
      const boxes = await previewDetections(bytes)
      return includeMatchingCandidates ? boxes : boxes.filter((item) => item.confidence >= PREVIEW_HINT_MIN_SCORE)
    } finally { this.previews-- }
  }

  /** Reserve two slots for live requests in pools of four or more, one in
   * smaller pools, and defer to ongoing work on a single-engine install. */
  get backgroundAvailable(): number {
    const capacity = this.capabilities().inferenceConcurrency
    if (capacity === 1) return this.primary.inFlight || this.active ? 0 : 1
    // A phone already using a live slot doesn't consume a second slot from
    // the saved-frame quota. Extra live requests still reduce total capacity.
    const quota = capacity - (capacity >= 4 ? 2 : 1)
    return Math.max(0, Math.min(capacity - this.active, quota - this.saved))
  }

  /** Recheck at dispatch. Never queue photos in memory behind a phone. */
  async inferBackground(bytes: Uint8Array): Promise<RawDetection[]> {
    void this.warm()
    if (!this.backgroundAvailable) throw new InferenceBusyError('Recognition reserved for interactive requests')
    return this.infer(bytes, { questFrame: true })
  }

  async infer(bytes: Uint8Array, request: InferRequest): Promise<RawDetection[]> {
    const timer = request.questFrame ? this.backgroundStats : this.liveStats
    return timer.measure(() => this.run(bytes, request))
  }

  private async run(bytes: Uint8Array, request: InferRequest): Promise<RawDetection[]> {
    // Preserve the legacy multi-client behavior unless the operator has opted into a bound.
    if (this.slots === 1) return this.primary.infer(bytes, request)
    if (this.active >= this.slots) throw new InferenceBusyError('Recognition is busy')
    this.active++
    const saved = request.questFrame === true
    if (saved) this.saved++
    try {
      void this.warm()
      const worker = this.worker
      if (!worker || !this.primary.inFlight || request.mode === 'describe' || worker.inFlight >= this.slots - 1) {
        return await this.primary.infer(bytes, request)
      }
      const started = Date.now()
      // A corrupt photo must not mark a healthy Hub unavailable.
      const image = await burstImage(bytes, request.questFrame ? this.questBurstMaxEdge : this.burstMaxEdge)
      try {
        return await this.burstStats.measure(() => worker.infer(image, request))
      } catch (error) {
        // The Hub answered. A clipped frame is retriable on Save, not an
        // outage that should strand the rest of the walk on one machine.
        if (error instanceof InvalidDetectionReply) throw error
        if (this.worker === worker) this.coolDown()
        // Only a fast rejection leaves the primary a full 55 s inside /infer's 60 s deadline.
        if (Date.now() - started >= MAX_FALLBACK_DELAY_MS) throw error
        return await this.primary.infer(bytes, request)
      }
    } finally {
      this.active--
      if (saved) this.saved--
    }
  }
}
