/**
 * InferenceRouter — capability gating and the on-device fallback policy.
 *
 * Wave 05 ticket 0004 (docs/factory/05-on-device-inference/
 * 0004-ungate-toggle-and-fallback-policy.md) replaces a build-time
 * `WEBGPU_INFERENCE_ENABLED` flag with a pure `navigator.gpu` capability
 * check, and replaces two silent server fallbacks (a stuck on-device
 * request, and a crashed worker's in-flight requests) with a typed
 * `WebGpuInferenceError` the caller must handle explicitly. These tests
 * stub the browser globals router.ts expects (`Worker`, `navigator`,
 * `FileReader`, `localStorage`) so that fallback logic — the actual bug
 * this ticket fixes — runs against the real router.ts, not a re-description
 * of it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/inference_router.test.ts
 */
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  InferenceRouter,
  NO_WEBGPU_REASON,
  ON_DEVICE_IN_BUILD,
  ON_DEVICE_NOT_IN_APP_REASON,
  WebGpuInferenceError,
} from '../../../src/inference/router.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

// ─── Browser-global stubs ──────────────────────────────────────────────────
// router.ts assumes a browser: a Worker constructor, navigator.gpu for
// capability detection, FileReader for the blob → data URL conversion
// infer() does before posting to the worker, and localStorage for the
// persisted preference. None of these exist in Node by default.

type Listener = (evt: unknown) => void

class FakeWorker {
  static instances: FakeWorker[] = []
  private listeners: Record<string, Listener[]> = { message: [], error: [] }
  posted: unknown[] = []
  constructor(_url: unknown, _opts: unknown) {
    FakeWorker.instances.push(this)
  }
  addEventListener(type: string, cb: Listener): void {
    ;(this.listeners[type] ??= []).push(cb)
  }
  postMessage(msg: unknown): void {
    this.posted.push(msg)
  }
  terminate(): void {}
  /** Test helper: deliver a fake message/error event to every listener. */
  emit(type: 'message' | 'error', data: unknown): void {
    for (const cb of this.listeners[type] ?? []) cb(data)
  }
}

class FakeFileReader {
  result: string | null = null
  onload: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsDataURL(_blob: Blob): void {
    queueMicrotask(() => {
      this.result = 'data:image/jpeg;base64,ZmFrZQ=='
      this.onload?.()
    })
  }
}

class FakeStorage {
  private store = new Map<string, string>()
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }
}

;(globalThis as unknown as { Worker: unknown }).Worker = FakeWorker
;(globalThis as unknown as { FileReader: unknown }).FileReader = FakeFileReader

function setGpuSupported(supported: boolean): void {
  // Node >=21 ships its own read-only `navigator` global (Node's
  // NavigatorConcurrentHardware, unrelated to a browser's), so a plain
  // assignment throws — redefine the property instead. A supporting browser
  // hands out an adapter from requestAdapter(), which is what the probe asks.
  Object.defineProperty(globalThis, 'navigator', {
    value: supported ? { gpu: { requestAdapter: async () => ({ limits: {} }) } } : {},
    configurable: true,
    writable: true,
  })
}

function frame(): Blob {
  return new Blob([new Uint8Array(8)], { type: 'image/jpeg' })
}

/**
 * infer()'s blob→dataURL conversion resolves through FakeFileReader's queued
 * microtask before the worker.postMessage() call happens, so a test that
 * needs to inspect what was posted has to let a few microtask turns pass
 * first. Several ticks rather than a hand-counted exact number, so this
 * doesn't silently start failing on an unrelated internal reshuffle.
 */
async function flushMicrotasks(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve()
}

// ─── Capability check ───────────────────────────────────────────────────────

test('hasWebGPU: in the web build, an adapter check after probeWebGPU()', async () => {
  setGpuSupported(true)
  const router = new InferenceRouter()
  assert.equal(router.hasWebGPU, false, 'nothing is claimed before the probe has run')
  assert.equal(await router.probeWebGPU(), true)
  assert.equal(router.hasWebGPU, true)

  setGpuSupported(false)
  const withoutGpu = new InferenceRouter()
  assert.equal(await withoutGpu.probeWebGPU(), false)
  assert.equal(withoutGpu.hasWebGPU, false)
})

// ─── The apps: no on-device path in the build ──────────────────────────────

test('an app build offers no on-device path: no adapter is asked for, a stored "webgpu" resolves to server, and no worker starts', async () => {
  let asked = 0
  Object.defineProperty(globalThis, 'navigator', {
    value: { gpu: { requestAdapter: async () => { asked++; return { limits: {} } } } },
    configurable: true,
    writable: true,
  })
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()
  const storage = globalThis.localStorage as unknown as FakeStorage
  storage.setItem('infer-mode', 'webgpu')
  const workers = FakeWorker.instances.length

  // The app builds leave the runtime out (scripts/native/build-web.mjs, ON_DEVICE_RUNTIME), with a WebView that has WebGPU.
  const app = new InferenceRouter({ onDeviceInBuild: false })
  assert.equal(await app.probeWebGPU(), false)
  assert.equal(app.hasWebGPU, false, 'so the panel shows no model row and the toggle disabled')
  assert.equal(asked, 0, 'the WebView is not asked for an adapter')
  await app.init()
  assert.equal(app.path, 'server')
  app.setMode('webgpu')
  assert.equal(app.path, 'server', 'the toggle cannot turn it on')
  assert.equal(FakeWorker.instances.length, workers, 'no worker is started')
  assert.equal(storage.getItem('infer-mode'), 'webgpu', 'the preference is kept, as on a device without WebGPU')

  // Control: Node runs router.ts as the web build does (no VITE_DISABLE_PWA), and the same device and preference get the path.
  assert.equal(ON_DEVICE_IN_BUILD, true)
  const web = new InferenceRouter()
  await web.init()
  assert.equal(web.path, 'webgpu')
  assert.equal(asked, 1)
  assert.equal(FakeWorker.instances.length, workers + 1)
})

test('the reason the panel gives for its disabled On-device toggle fits the build, and an app\'s says where photos go', async () => {
  // An app build, in a WebView that has WebGPU: what is missing is the app's on-device path, not the WebView's WebGPU.
  setGpuSupported(true)
  const app = new InferenceRouter({ onDeviceInBuild: false })
  await app.probeWebGPU()
  assert.equal(app.onDeviceUnavailableReason, 'On-device detection is only in the web app. This app sends photos to your Scan server for analysis.')
  assert.equal(app.onDeviceUnavailableReason, ON_DEVICE_NOT_IN_APP_REASON)
  assert.doesNotMatch(ON_DEVICE_NOT_IN_APP_REASON, /WebGPU|browser/, 'it does not blame the WebView')

  // The web build in a browser with no adapter: the browser's WebGPU is what is missing.
  setGpuSupported(false)
  const web = new InferenceRouter({ onDeviceInBuild: true })
  await web.probeWebGPU()
  assert.equal(web.onDeviceUnavailableReason, 'This browser has no WebGPU support')
  assert.equal(web.onDeviceUnavailableReason, NO_WEBGPU_REASON)
  // With an adapter there is nothing to explain, and the toggle is enabled.
  setGpuSupported(true)
  const capable = new InferenceRouter()
  await capable.probeWebGPU()
  assert.equal(capable.onDeviceUnavailableReason, null)

  // The scanner hands the router's reason to the side panel, as its webGPUUnavailableReason, and words none of its own.
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(main, /\n {4}router\.onDeviceUnavailableReason,\n {4}resetScanner,\n {2}\)\n {2}panel\.mount\(\)/)
  assert.doesNotMatch(main, /no WebGPU support/)
  // The panel puts it on the disabled toggle, and under it in place of the mode's own line, whose server words
  // ("Sends photos to your Scan server for analysis.") an app would otherwise lose: so the app's reason keeps them.
  const panel = readFileSync(join(ROOT, 'src/ui/panel.ts'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(panel, /this\._aiWebGPUBtn\.title = this\.webGPUUnavailableReason\n/)
  assert.match(panel, /return this\.webGPUUnavailableReason\n\s*\?\? \(mode === 'server'\n\s*\? 'Sends photos to your Scan server for analysis\.'/)
  assert.match(ON_DEVICE_NOT_IN_APP_REASON, /sends photos to your Scan server for analysis\.$/)
})

// ─── Un-gating: the stored preference wave 04 preserved is honoured ────────

test('init: a pre-gate "webgpu" preference resolves to on-device on a capable device', async () => {
  setGpuSupported(true)
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()
  ;(globalThis.localStorage as unknown as FakeStorage).setItem('infer-mode', 'webgpu')

  const router = new InferenceRouter()
  await router.init()
  assert.equal(router.path, 'webgpu', 'the choice made before wave 04 gated the toggle is honoured now that it is lifted')
})

test('init: a stored "webgpu" preference still resolves to server without a WebGPU device', async () => {
  setGpuSupported(false)
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()
  ;(globalThis.localStorage as unknown as FakeStorage).setItem('infer-mode', 'webgpu')

  const router = new InferenceRouter()
  await router.init()
  assert.equal(router.path, 'server', 'resolved at read time, never overwritten — the preference survives for a capable device later')
})

// ─── Fallback policy: no path silently sends an image to the server ───────

test('infer: a stuck on-device request rejects instead of silently falling back to the server', async () => {
  setGpuSupported(true)
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()

  const router = new InferenceRouter()
  await router.probeWebGPU()
  router.setMode('webgpu')
  assert.equal(router.path, 'webgpu')

  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const pending = router.infer(frame())
    // infer()'s setTimeout() call is registered only after the blob→dataURL
    // conversion's queued microtask resolves — let that settle before
    // advancing the (mocked) clock, or there is no timer yet to fire.
    await flushMicrotasks()
    // Nothing has resolved the worker's 'infer' message, so the request is
    // stuck. WORKER_TIMEOUT_LOADING_MS applies before the model has reported
    // ready (150_000ms) — advance past it.
    mock.timers.tick(150_001)

    await assert.rejects(pending, (err: unknown) => {
      assert.ok(err instanceof WebGpuInferenceError, `expected WebGpuInferenceError, got ${String(err)}`)
      assert.equal((err as InstanceType<typeof WebGpuInferenceError>).code, 'timeout')
      return true
    })
    // The defect this ticket fixes: router.path must still read 'webgpu' —
    // a silent per-request fallback used to leave this true while the image
    // had actually gone to the server, which is exactly the lie the panel's
    // "On-device — no data leaves your phone" copy must not tell.
    assert.equal(router.path, 'webgpu', 'a single stuck request must not flip the router to server behind the UI\'s back')
  } finally {
    mock.timers.reset()
  }
})

test('only an explicit server profile adds a form field and no profile can move an on-device frame', async (t) => {
  const forms: FormData[] = []
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(url, '/infer')
    assert(init.body instanceof FormData)
    forms.push(init.body)
    return Response.json([])
  })
  const router = new InferenceRouter()
  await router.infer(frame())
  await router.infer(frame(), 'home')
  await router.infer(frame(), 'warehouse')
  assert.deepEqual(forms.map((f) => f.get('profile')), [null, null, 'warehouse'])
  assert(forms.every((f) => f.has('image')))
  setGpuSupported(true)
  await router.probeWebGPU()
  router.setMode('webgpu')
  const worker = FakeWorker.instances.at(-1)!
  const result = router.infer(frame(), 'office')
  await flushMicrotasks()
  const posted = worker.posted[0] as { id: string }
  assert.equal('profile' in posted, false)
  worker.emit('message', { data: { type: 'result', id: posted.id, detections: [] } })
  assert.deepEqual(await result, [])
  assert.equal(router.path, 'webgpu')
  assert.equal(forms.length, 3)
})

test('infer: a worker-reported error rejects with a typed, distinguishable code', async () => {
  setGpuSupported(true)
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()

  const router = new InferenceRouter()
  await router.probeWebGPU()
  router.setMode('webgpu')
  const worker = FakeWorker.instances.at(-1)!

  const pending = router.infer(frame())
  await flushMicrotasks()
  assert.equal(worker.posted.length, 1, 'infer() must have posted the request to the worker by now')
  const posted = worker.posted[0] as { id: string }
  worker.emit('message', {
    data: { type: 'error', id: posted.id, message: 'on-device model file not cached: onnx/decoder_q4.onnx' },
  })

  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof WebGpuInferenceError)
    assert.equal((err as InstanceType<typeof WebGpuInferenceError>).code, 'not-provisioned')
    return true
  })
})

test('setMode: persists the preference and restores its original (pre-gate) meaning', async () => {
  setGpuSupported(true)
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = new FakeStorage()
  const storage = globalThis.localStorage as unknown as FakeStorage

  const router = new InferenceRouter()
  await router.probeWebGPU()
  router.setMode('webgpu')
  assert.equal(storage.getItem('infer-mode'), 'webgpu')
  router.setMode('server')
  assert.equal(storage.getItem('infer-mode'), 'server')
})
