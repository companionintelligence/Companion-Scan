/**
 * Inference router — selects server or WebGPU path.
 *
 * Server path (default):
 *   POSTs the image to the inference server (localhost:8000, proxied by Vite).
 *   Faster in practice since the server runs multi-threaded ONNX on all machine cores.
 *
 * WebGPU path (opt-in via settings):
 *   Spawns a Web Worker running LFM2.5-VL-1.6B-ONNX on-device
 *   (./lfm-driver-web.ts, wave 05 ticket 0003), gated in the web app only by
 *   the browser's actual WebGPU support — see `hasWebGPU` below. Wave 04 ticket 0004
 *   gated this behind a build-time flag while the driver could not run at
 *   all; wave 05 ticket 0004
 *   (docs/factory/05-on-device-inference/0004-ungate-toggle-and-fallback-policy.md)
 *   lifts that gate now that it genuinely does, and replaces this file's
 *   fallback logic — both branches used to fall back to the server
 *   *silently*, which contradicts the panel's "On-device — no data leaves
 *   your phone" claim the moment it happens on a path that actually runs.
 *   Failure is now reported to the caller as a typed WebGpuInferenceError
 *   instead: no image crosses the network on a capture the UI says stayed
 *   on-device.
 *
 * The apps leave the WebGPU path out (ON_DEVICE_IN_BUILD below): no app
 * carries the model weights it runs, so `hasWebGPU` is false in an app build
 * whatever the WebView offers, and the panel never offers the path there. It
 * says why in the app's own words (`onDeviceUnavailableReason`), not the
 * browser's.
 *
 * User preference persists in localStorage key 'infer-mode' ('server' | 'webgpu').
 * A stored 'webgpu' is resolved to server at read time (never overwritten)
 * when `hasWebGPU` is false, so a user who opted in on a capable device still
 * gets it back if they open the app somewhere that cannot run it.
 * Both paths expose the same async interface:
 *   router.infer(blob) → Promise<RawDetection[]>
 */
// Explicit .ts extensions on these two: see src/scene/store.ts's identical
// note — tests/unit/node/inference_router.test.ts imports this module
// directly, and Node's ESM loader needs the real specifier, not Vite's
// bundler resolution. RawDetection stays extension-less below; it's
// type-only, so it's erased before Node's loader ever sees it.
import { inferViaServer } from './server.ts'
import type { CaptureProfile, RawDetection } from './prompt'
import { INFER_MODE_KEY } from '../shared/storage-keys.ts'
import { blobToDataUrl } from '../capture/frame-image.ts'

export type InferMode = 'server' | 'webgpu'

type ProgressCallback = (stage: string, pct: number) => void
type ModeChangeCallback = (mode: InferMode) => void

interface PendingRequest {
  resolve: (detections: RawDetection[]) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type WebGpuInferenceErrorCode = 'timeout' | 'not-provisioned' | 'worker-error'

/**
 * Typed failure from the on-device path, with a stable code so the HUD
 * (src/main.ts's capture catch block) can tell the user specifically what
 * happened instead of a generic "capture failed".
 *
 * Never caught here and turned into a server request on the caller's
 * behalf — see this file's header and
 * docs/factory/05-on-device-inference/0004-ungate-toggle-and-fallback-policy.md's
 * "the naive fix is actively harmful". A capture that fails on-device fails;
 * the image is never sent anywhere the UI didn't say it would go.
 */
export class WebGpuInferenceError extends Error {
  code: WebGpuInferenceErrorCode

  constructor(message: string, code: WebGpuInferenceErrorCode) {
    super(message)
    this.name = 'WebGpuInferenceError'
    this.code = code
  }
}

// Worker request budgets: generous while the model is still downloading/compiling,
// tight once it has reported ready (progress pct === 1).
const WORKER_TIMEOUT_LOADING_MS = 150_000
const WORKER_TIMEOUT_READY_MS = 45_000

/** How long the WebGPU probe waits for requestAdapter(). Past this, the browser counts as having no adapter. */
const WEBGPU_PROBE_TIMEOUT_MS = 2_000

/**
 * Whether this build carries the on-device path. The app builds, and the scanner the desktop app serves to phones
 * (scripts/native/build-web.mjs, the only builds that set VITE_DISABLE_PWA), do not. The worker runs on model weights that no app carries (NATIVE_EXCLUDED there), so it
 * could never load in an app, and that script leaves the worker and its onnxruntime-web WebAssembly out of the bundle
 * (ON_DEVICE_RUNTIME there, about 55 MB). The bundler folds this to a constant, so an app's main chunk does not
 * name the worker either. The hosted web app and the dev server keep the path.
 */
export const ON_DEVICE_IN_BUILD = !import.meta.env?.VITE_DISABLE_PWA

export interface InferenceRouterOptions {
  /**
   * Whether the on-device path may be offered at all. Default: ON_DEVICE_IN_BUILD. False makes the router of an
   * app build: the browser is not asked for an adapter, and `hasWebGPU` stays false.
   */
  onDeviceInBuild?: boolean
}

/**
 * Why an app build offers no on-device path. The side panel shows it on the disabled toggle and, in place of the
 * mode's own line, under it (src/ui/panel.ts, _aiNoteText), so it also says where the photos go, as that line does.
 */
export const ON_DEVICE_NOT_IN_APP_REASON = 'On-device detection is only in the web app. This app sends photos to your Scan server for analysis.'

/** Why the web build offers no on-device path in a browser that has no WebGPU adapter. */
export const NO_WEBGPU_REASON = 'This browser has no WebGPU support'

/**
 * Ask the browser for a WebGPU adapter. `navigator.gpu` on its own is not enough:
 * a browser can expose it with no usable adapter, and the on-device path would
 * then fail on every capture. A probe that rejects, or runs past the timeout,
 * counts as no adapter, and so does one that resolves to nothing (undefined too).
 */
async function probeWebGpuAdapter(): Promise<unknown | null> {
  const gpu = typeof navigator !== 'undefined'
    ? (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
    : undefined
  if (!gpu) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), WEBGPU_PROBE_TIMEOUT_MS)
  })
  try {
    const adapter = await Promise.race([
      Promise.resolve().then(() => gpu.requestAdapter()).catch(() => null),
      timedOut,
    ])
    return adapter ?? null
  } finally {
    clearTimeout(timer)
  }
}

export class InferenceRouter {
  private worker: Worker | null = null
  private useWorker = false
  private pending = new Map<string, PendingRequest>()
  private modelReady = false
  private onProgress: ProgressCallback | null = null
  private onModeChange: ModeChangeCallback | null = null
  /** The adapter the probe found, or null. Set once by probeWebGPU(). */
  private _webGpuAdapter: unknown | null = null
  /** The one probe, shared by every caller, so requestAdapter() is asked once. */
  private _webGpuProbe: Promise<boolean> | null = null
  /** False in an app build, which has no on-device path (ON_DEVICE_IN_BUILD). */
  private readonly onDeviceInBuild: boolean

  constructor(options: InferenceRouterOptions = {}) {
    this.onDeviceInBuild = options.onDeviceInBuild ?? ON_DEVICE_IN_BUILD
  }

  /**
   * True if this browser exposes a WebGPU adapter, as found by probeWebGPU(),
   * in a build that carries the on-device path. Always false in an app build.
   *
   * Where the build carries the path, this is a device-capability check, not
   * a feature flag — every route into the worker funnels through this getter (init(), setMode(), the panel's
   * toggle state, and the HUD failure copy in main.ts), so a device that
   * cannot run the on-device path never gets offered it, and never silently
   * re-gains it later (docs/factory/05-on-device-inference/
   * 0004-ungate-toggle-and-fallback-policy.md's Non-goals).
   *
   * False until probeWebGPU() has resolved, so anything that builds UI from it
   * must await that first (src/main.ts does, before it builds the side panel).
   */
  get hasWebGPU(): boolean {
    return this._webGpuAdapter != null
  }

  /**
   * Why the panel's On-device toggle is disabled, or null when `hasWebGPU` is true: in an app build, that the app
   * has no on-device path; in the web build, that the browser has no WebGPU. src/main.ts hands it to the side panel.
   * Like `hasWebGPU`, read it once probeWebGPU() has resolved.
   */
  get onDeviceUnavailableReason(): string | null {
    if (this.hasWebGPU) return null
    return this.onDeviceInBuild ? NO_WEBGPU_REASON : ON_DEVICE_NOT_IN_APP_REASON
  }

  /**
   * Find out once whether this browser has a WebGPU adapter, and cache the
   * answer. Resolves to what `hasWebGPU` reports from then on. Safe to call
   * more than once: the browser is asked only the first time, and init()
   * reuses the same result.
   */
  probeWebGPU(): Promise<boolean> {
    if (!this._webGpuProbe) {
      // An app build has no on-device path to offer, so the browser is not asked.
      const probe = this.onDeviceInBuild ? probeWebGpuAdapter() : Promise.resolve(null)
      this._webGpuProbe = probe.then((adapter) => {
        this._webGpuAdapter = adapter
        return this.hasWebGPU
      })
    }
    return this._webGpuProbe
  }

  /** Currently active inference path. */
  get path(): InferMode {
    return this.useWorker ? 'webgpu' : 'server'
  }

  /**
   * Call once at startup.
   * Defaults to server-side inference; switches to WebGPU only if the user
   * previously saved that preference and the browser supports it.
   */
  async init(onProgress?: ProgressCallback, onModeChange?: ModeChangeCallback): Promise<void> {
    this.onProgress = onProgress ?? null
    this.onModeChange = onModeChange ?? null
    // Reuses the probe if probeWebGPU() already ran (src/main.ts runs it first).
    await this.probeWebGPU()

    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(INFER_MODE_KEY) as InferMode | null : null
    const wantsWebGPU = saved === 'webgpu' && this.hasWebGPU
    this.useWorker = wantsWebGPU

    if (this.useWorker) this._spawnWorker()
  }

  /**
   * Switch inference mode at runtime and persist the choice.
   * Spawns the WebGPU worker on first switch to 'webgpu'.
   */
  setMode(mode: InferMode): void {
    if (typeof localStorage !== 'undefined') localStorage.setItem(INFER_MODE_KEY, mode)
    const want = mode === 'webgpu' && this.hasWebGPU
    if (want === this.useWorker) return
    this.useWorker = want
    if (this.useWorker && !this.worker) this._spawnWorker()
    this.onModeChange?.(this.path)
  }

  private _spawnWorker(): void {
    // Never reached in an app build, where hasWebGPU is false. Returning on the build constant as well lets the
    // bundler drop the worker's URL from an app's main chunk, so the bundle names no file the app build leaves out.
    if (!ON_DEVICE_IN_BUILD) return
    this.modelReady = false
    this.worker = new Worker(new URL('./webgpu.worker.ts', import.meta.url), { type: 'module' })
    this.worker.addEventListener('message', this.handleWorkerMessage.bind(this))
    this.worker.addEventListener('error', (e) => this._onWorkerFailure(e))
  }

  /**
   * Worker crashed or failed to load — reject in-flight requests and revert
   * *future* captures to the server path. The requests that were in flight
   * are rejected, not silently reissued to the server: whatever image they
   * carried never leaves the device. Does not touch the saved localStorage
   * preference, so the user's WebGPU choice survives a reload — only the
   * live `useWorker`/`path` state (and the panel it drives, via
   * `onModeChange`) reverts, so the UI stops claiming a capability that just
   * broke instead of quietly using the server while still showing "WebGPU".
   */
  private _onWorkerFailure(err: unknown): void {
    console.error('[worker]', err)
    const message = err instanceof ErrorEvent && err.message ? err.message : 'WebGPU worker failed'
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new WebGpuInferenceError(message, 'worker-error'))
    }
    this.pending.clear()
    this.worker?.terminate()
    this.worker = null
    this.useWorker = false
    this.modelReady = false
    this.onModeChange?.('server')
    this.onProgress?.('On-device inference crashed — switched to Server', 1)
  }

  async infer(imageBlob: Blob, profile: CaptureProfile = 'home'): Promise<RawDetection[]> {
    if (!this.useWorker) {
      return inferViaServer(imageBlob, profile)
    }

    // The on-device model has a fixed token sequence. A server profile never reroutes a local frame.
    // Convert blob → data URL to send to the worker
    // (Workers can't receive Blobs directly via postMessage in all browsers)
    const dataUrl = await blobToDataUrl(imageBlob)
    const id = crypto.randomUUID()

    return new Promise<RawDetection[]>((resolve, reject) => {
      const timeoutMs = this.modelReady ? WORKER_TIMEOUT_READY_MS : WORKER_TIMEOUT_LOADING_MS
      const timer = setTimeout(() => {
        // On-device inference genuinely works now (wave 05 ticket 0003), so a
        // request stuck this long is a real failure to report — not a reason
        // to quietly hand the same image to the server while the UI still
        // says "On-device — no data leaves your phone" for this capture. See
        // docs/factory/05-on-device-inference/0004-ungate-toggle-and-fallback-policy.md.
        // The worker itself stays alive; only this one request fails, and the
        // caller (src/main.ts) decides what the user sees and whether the
        // frame is kept.
        this.pending.delete(id)
        reject(new WebGpuInferenceError('On-device inference timed out', 'timeout'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.worker!.postMessage({ type: 'infer', id, imageDataUrl: dataUrl })
    })
  }

  private handleWorkerMessage(
    evt: MessageEvent<
      | { type: 'result'; id: string; detections: RawDetection[] }
      | { type: 'error'; id: string; message: string }
      | { type: 'progress'; stage: string; pct: number }
    >,
  ): void {
    const { type } = evt.data
    if (type === 'progress') {
      const { stage, pct } = evt.data as { type: 'progress'; stage: string; pct: number }
      if (pct === 1) this.modelReady = true
      this.onProgress?.(stage, pct)
      return
    }
    if (type === 'result') {
      const { id, detections } = evt.data as { type: 'result'; id: string; detections: RawDetection[] }
      const entry = this.pending.get(id)
      if (entry) {
        clearTimeout(entry.timer)
        entry.resolve(detections)
        this.pending.delete(id)
      }
      return
    }
    if (type === 'error') {
      const { id, message } = evt.data as { type: 'error'; id: string; message: string }
      const entry = this.pending.get(id)
      if (entry) {
        clearTimeout(entry.timer)
        // lfm-driver-web.ts's readCachedFile() throws this exact substring
        // (see its header) when ticket 0002's provisioning cache is missing
        // the requested file — the one on-device failure the user can fix
        // from the panel rather than by retrying or switching engines.
        const code: WebGpuInferenceErrorCode = message.includes('not cached') ? 'not-provisioned' : 'worker-error'
        entry.reject(new WebGpuInferenceError(message, code))
        this.pending.delete(id)
      }
    }
  }
}

