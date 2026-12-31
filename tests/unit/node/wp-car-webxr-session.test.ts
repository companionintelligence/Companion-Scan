/**
 * CAR-5 and CAR-6: a WebXR session that ends while setup is still waiting is not
 * used after the end, and a capture after the end fails at once.
 *
 * setUpSession() waits on the companion camera prompt before it touches the
 * session. If the browser ends the session while that prompt is open, stop() has
 * already run, so setup must throw and start() must reject. It must not resolve
 * or dereference a null session. A camera stream that arrives after the teardown
 * must be released, because stop() never saw it.
 *
 * CAR3-9: a session that ends while renderer.xr.setSession() is pending is handled the
 * same way. The waits that depend on a fix are bounded by settledWithin(), so a
 * regression fails the test instead of hanging the run.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-car-webxr-session.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebXRProvider } from '../../../src/ar/webxr.ts'

// ─── Browser globals the provider touches ──────────────────────────────────

;(globalThis as { document?: unknown }).document = {
  body: {},
  visibilityState: 'visible',
  addEventListener(): void {},
  createElement: () => ({ play: async () => {} }),
}

interface FakeSession {
  endCalls: number
  listeners: Record<string, Array<() => void>>
  addEventListener(type: string, listener: () => void): void
  removeEventListener(): void
  end(): Promise<void>
  requestAnimationFrame(callback: (time: number, frame: unknown) => void): number
  updateRenderState(): void
  requestReferenceSpace(kind: string): Promise<object>
}

function fakeSession(): FakeSession {
  const s: FakeSession = {
    endCalls: 0,
    listeners: {},
    addEventListener(type, listener) {
      ;(s.listeners[type] ??= []).push(listener)
    },
    removeEventListener(): void {},
    end: async () => {
      s.endCalls++
    },
    requestAnimationFrame: () => 0,
    updateRenderState(): void {},
    requestReferenceSpace: async () => ({}),
  }
  return s
}

interface CameraPrompt {
  resolve: (stream: unknown) => void
  reject: (error: unknown) => void
}

/** The session a start() will be handed, and the camera prompt setup is waiting on. */
const world: { session: FakeSession; cameraAsked: number; prompt: CameraPrompt | null } = {
  session: fakeSession(),
  cameraAsked: 0,
  prompt: null,
}

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  writable: true,
  value: {
    xr: { requestSession: async () => world.session },
    mediaDevices: {
      // The prompt stays open until the test answers it.
      getUserMedia: () => {
        world.cameraAsked++
        return new Promise<unknown>((resolve, reject) => {
          world.prompt = { resolve, reject }
        })
      },
    },
  },
})

function canvas(): HTMLCanvasElement {
  return {
    width: 360,
    height: 640,
    style: {},
    getContext: () => null,
    addEventListener(): void {},
    removeEventListener(): void {},
  } as unknown as HTMLCanvasElement
}

type Internals = {
  session: FakeSession | null
  videoStream: MediaStream | null
  videoEl: HTMLVideoElement | null
  companionCameraState(ms: number): string
  attemptStreamRecovery(): Promise<void>
  captureQueue: Array<{ resolve: (f: unknown) => void; reject: (e: Error) => void; timeout: ReturnType<typeof setTimeout> }>
}
const internals = (p: WebXRProvider): Internals => p as unknown as Internals

function reset(): void {
  world.session = fakeSession()
  world.cameraAsked = 0
  world.prompt = null
}

/** Lets the queued promise callbacks run until setup has asked for the camera. */
async function untilCameraAsked(): Promise<CameraPrompt> {
  for (let i = 0; i < 200 && world.cameraAsked === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.ok(world.prompt, 'setup never asked for the camera')
  return world.prompt
}

// Real timers, read before any test mocks setTimeout, so the bound below cannot be mocked away.
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

/**
 * Waits for the promise, or fails the test after about 2 s. Without the bound, a
 * regression that never settles the promise would hang the whole run.
 */
async function settledWithin<T>(promise: Promise<T>, what: string, ms = 2_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = realSetTimeout(() => reject(new Error(`${what} did not settle within ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([promise, expired])
  } finally {
    realClearTimeout(timer)
  }
}

// three.js builds an XRWebGLLayer for the session when the browser has no XR binding, as Node has not.
;(globalThis as { XRWebGLLayer?: unknown }).XRWebGLLayer = class {
  framebufferWidth = 640
  framebufferHeight = 480
  ignoreDepthValues = false
}

/** Values three.js reads back when it builds a renderer. Everything else is a stand-in. */
const glValues: Record<string, unknown> = {
  getParameter: (p: unknown) => (p === 'VERSION' ? 'WebGL 2.0 (test stub)' : 0),
  getSupportedExtensions: () => [],
  getContextAttributes: () => ({ xrCompatible: true, antialias: false, depth: true, stencil: false, alpha: true }),
  getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
  getExtension: () => null,
  getError: () => 0,
  checkFramebufferStatus: () => 0x8cd5,
}

/** A WebGL2 stand-in: any call returns another stand-in, and a GL constant reads back as its own name. */
function glStandIn(): unknown {
  const target = function (): void {}
  const stand: unknown = new Proxy(target, {
    get(_target, prop) {
      if (typeof prop === 'symbol') {
        if (prop === Symbol.toPrimitive) return () => 0
        if (prop === Symbol.iterator) return function* () {}
        return undefined
      }
      if (prop === 'then') return undefined
      if (Object.hasOwn(glValues, prop)) return glValues[prop]
      if (/^[A-Z0-9_]+$/.test(prop)) return prop
      return stand
    },
    apply: () => stand,
    construct: () => stand as object,
  })
  return stand
}

/** A canvas whose WebGL context is good enough for setUpSession() to reach renderer.xr.setSession(). */
function canvasWithGl(): HTMLCanvasElement {
  return {
    width: 360,
    height: 640,
    style: {},
    getContext: () => glStandIn(),
    addEventListener(): void {},
    removeEventListener(): void {},
  } as unknown as HTMLCanvasElement
}

// ─── CAR-5: the session ends while the camera prompt is open ───────────────

test('CAR-5: a session that ends while the camera prompt is open makes start() reject, not resolve', async () => {
  reset()
  const session = world.session
  const provider = new WebXRProvider()
  const starting = provider.start(canvas())
  const prompt = await untilCameraAsked()

  // The browser ends the session while the prompt is still on screen.
  session.listeners.end[0]()
  assert.equal(internals(provider).session, null)

  // The prompt is answered after the teardown, with a stream that stop() never saw.
  let released = false
  prompt.resolve({ getTracks: () => [{ stop: () => { released = true } }] })

  await assert.rejects(settledWithin(starting, 'start()'), /AR session ended during setup/)
  assert.equal(released, true, 'the camera stream that arrived after teardown was left running')
})

test('CAR-5: a session that ends while the prompt is open still rejects when the camera is then refused', async () => {
  reset()
  const session = world.session
  const provider = new WebXRProvider()
  const starting = provider.start(canvas())
  const prompt = await untilCameraAsked()

  session.listeners.end[0]()
  // A refused camera is non-fatal on a live session, so what fails start() here
  // is the session having ended.
  prompt.reject(new Error('NotAllowedError'))

  await assert.rejects(settledWithin(starting, 'start()'), /AR session ended during setup/)
  assert.equal(internals(provider).session, null)
})

test('CAR3-9: a session that ends during renderer.xr.setSession() makes start() reject with the setup error', async () => {
  reset()
  const session = fakeSession()
  let refused = false
  session.requestReferenceSpace = async () => {
    // The first reference-space request is three.js's, made inside renderer.xr.setSession().
    // The browser ends the session as it refuses that request.
    if (refused) return {}
    refused = true
    for (const listener of session.listeners.end ?? []) listener()
    throw new Error('session ended')
  }
  world.session = session
  const provider = new WebXRProvider()
  const starting = provider.start(canvasWithGl())
  const prompt = await untilCameraAsked()

  let released = false
  prompt.resolve({ getTracks: () => [{ stop: () => { released = true } }] })

  // setUpSession() retries setSession() after the refusal. The liveSession() guard
  // throws the setup error there, so setSession() is never handed a null session.
  await assert.rejects(settledWithin(starting, 'start()'), /AR session ended during setup/)
  assert.equal(internals(provider).session, null)
  assert.equal(session.endCalls, 1, 'the session was not ended once, by the teardown')
  assert.equal(released, true, 'the camera stream was left running')
})

// ─── The headset or the browser ends a running session ─────────

for (const [mode, handheld] of [['world-space', false], ['screen-space', true]] as const) {
  test(`a running ${mode} session that ends without being asked is reported once, and one the page stops is not`, async () => {
    const run = async (end: (session: FakeSession, provider: WebXRProvider) => void): Promise<unknown[]> => {
      reset()
      const session = world.session
      Object.assign(session, { interactionMode: mode })
      const provider = new WebXRProvider()
      const starting = provider.start(canvasWithGl())
      ;(await untilCameraAsked()).reject(new DOMException('no camera', 'NotFoundError'))
      await settledWithin(starting, 'renderer')
      const told: unknown[] = []
      provider.onSessionLost((phone) => {
        assert.equal(internals(provider).session, null, 'the page hears of it once the session is torn down')
        told.push(phone)
      })
      end(session, provider)
      return told
    }
    // Home or Back on a headset, Back on a phone.
    assert.deepEqual(await run((session) => session.listeners.end![0]!()), [handheld])
    // Finish and Discard stop the provider themselves, and the browser's 'end' comes after.
    assert.deepEqual(await run((session, provider) => {
      provider.stop()
      session.listeners.end![0]!()
    }), [])
  })
}

test("the in-headset panel's own Finish is not a lost session", async () => {
  reset()
  const session = world.session
  Object.assign(session, { interactionMode: 'world-space' })
  const provider = new WebXRProvider()
  const starting = provider.start(canvasWithGl())
  ;(await untilCameraAsked()).reject(new DOMException('no camera', 'NotFoundError'))
  await settledWithin(starting, 'renderer')
  let told = 0
  provider.onSessionLost(() => { told++ })
  Object.assign(provider, { xrPanel: { finishing: true, dispose() {} } })
  session.listeners.end![0]!()
  assert.equal(told, 0, 'Finish & exit opens the review itself')
})

// ─── CAR-6: captures after the session has ended ───────────────────────────

test('CAR-6: captureFrame fails at once when there is no live session', async (t) => {
  reset()
  const provider = new WebXRProvider()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // No timer is ticked. A capture that waited for its timeout could not settle.
  await assert.rejects(settledWithin(provider.captureFrame(8_000), 'captureFrame'), /No AR session/)
  assert.equal(internals(provider).captureQueue.length, 0)
})

test('CAR-6: stop() fails a capture that is still waiting, without waiting out its timeout', async (t) => {
  reset()
  const provider = new WebXRProvider()
  internals(provider).session = world.session
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const waiting = provider.captureFrame(8_000)
  provider.stop()
  // No timer is ticked, so only the teardown can settle this capture.
  await assert.rejects(settledWithin(waiting, 'the capture waiting on stop()'), /AR session ended/)
  assert.equal(internals(provider).captureQueue.length, 0)
})

test('an unanswered headset prompt cannot block XR controls or silently become a path-only preview', async (t) => {
  reset()
  Object.assign(world.session, { interactionMode: 'world-space' })
  const provider = new WebXRProvider()
  let rendered = false
  world.session.updateRenderState = () => { rendered = true }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const starting = provider.start(canvasWithGl())
    const prompt = await untilCameraAsked()
    t.mock.timers.tick(10_000)
    await settledWithin(starting, 'headset renderer')
    assert.equal(rendered, true)
    assert.equal(provider.trackingOnly, false)
    assert.equal(provider.cameraTimedOut, true)
    assert.equal(internals(provider).companionCameraState(10_000), 'timeout')
    await assert.rejects(settledWithin(provider.captureFrame(), 'unavailable camera'), /timed out/i)
    let released = 0
    prompt.resolve({ getTracks: () => [{ stop: () => { released++ } }] })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(released, 1)
    assert.equal(internals(provider).videoStream, null)
    assert.equal(internals(provider).videoEl, null)
  } finally {
    provider.stop()
  }
  assert.equal(provider.cameraTimedOut, false)
})

test('stop releases a pending setup immediately and an old camera grant cannot replace a new stream', async (t) => {
  reset()
  Object.assign(world.session, { interactionMode: 'world-space' })
  const provider = new WebXRProvider()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const starting = provider.start(canvasWithGl())
  const abandoned = await untilCameraAsked()
  provider.stop()
  await assert.rejects(settledWithin(starting, 'cancelled prompt'), /AR session ended during setup/)
  reset()
  Object.assign(world.session, { interactionMode: 'world-space' })
  let oldStops = 0
  let newStops = 0
  try {
    const next = provider.start(canvasWithGl())
    const prompt = await untilCameraAsked()
    const fresh = { getTracks: () => [{ stop: () => { newStops++ } }] }
    prompt.resolve(fresh)
    await settledWithin(next, 'next renderer')
    abandoned.resolve({ getTracks: () => [{ stop: () => { oldStops++ } }] })
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(20_000)
    assert.equal(oldStops, 1)
    assert.equal(newStops, 0)
    assert.equal(internals(provider).videoStream, fresh)
    assert.equal(internals(provider).videoEl?.srcObject, fresh)
  } finally {
    provider.stop()
  }
  assert.equal(newStops, 1)
  assert.equal(internals(provider).videoEl, null)
})

test('a headset with a granted stream but stalled playback releases the camera before rendering', async (t) => {
  reset()
  Object.assign(world.session, { interactionMode: 'world-space' })
  const provider = new WebXRProvider()
  let released = 0
  let playing = false
  const create = document.createElement
  t.mock.method(document, 'createElement', (tag: string) => tag === 'video'
    ? { play: () => { playing = true; return new Promise(() => {}) } } : create(tag))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const starting = provider.start(canvasWithGl())
    const prompt = await untilCameraAsked()
    prompt.resolve({ getTracks: () => [{ stop: () => { released++ } }] })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(playing, true)
    t.mock.timers.tick(10_000)
    await settledWithin(starting, 'headset playback')
    assert.equal(released, 1)
    assert.equal(provider.trackingOnly, false)
    assert.equal(internals(provider).videoStream, null)
    assert.equal(internals(provider).videoEl, null)
  } finally {
    provider.stop()
  }
})

test('a screen-space permission prompt still accepts a slow grant', async (t) => {
  reset()
  Object.assign(world.session, { interactionMode: 'screen-space' })
  const provider = new WebXRProvider()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stream = { getTracks: () => [{ stop() {} }] }
  try {
    const starting = provider.start(canvasWithGl())
    const prompt = await untilCameraAsked()
    t.mock.timers.tick(60_000)
    await new Promise(resolve => setImmediate(resolve))
    prompt.resolve(stream)
    await settledWithin(starting, 'phone renderer')
    assert.equal(internals(provider).videoStream, stream)
    assert.equal(provider.trackingOnly, false)
  } finally {
    provider.stop()
  }
})

test('a stalled stream recovery cannot install a stream after the walk stops', async () => {
  reset()
  Object.assign(world.session, { interactionMode: 'world-space' })
  const provider = new WebXRProvider()
  let released = 0
  const stream = { getTracks: () => [{ stop: () => { released++ } }] }
  const starting = provider.start(canvasWithGl())
  const initial = await untilCameraAsked()
  initial.resolve(stream)
  await settledWithin(starting, 'renderer')
  const recovery = internals(provider).attemptStreamRecovery()
  const late = await untilCameraAsked()
  assert.notEqual(late, initial)
  assert.equal(released, 1)
  assert.equal(internals(provider).videoEl, null)
  provider.stop()
  await settledWithin(recovery, 'cancelled recovery')
  late.resolve(stream)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(released, 2)
  assert.equal(internals(provider).videoStream, null)
})

test('PICO world-space sessions reach the renderer without waiting for a second camera prompt', async () => {
  reset()
  Object.assign(navigator, { userAgent: 'Mozilla/5.0 PicoBrowser/5.0.0 VR' })
  Object.assign(world.session, { interactionMode: 'world-space', enabledFeatures: ['local', 'viewer', 'local-floor', 'anchors'] })
  const provider = new WebXRProvider()
  let rendered = false
  world.session.updateRenderState = () => { rendered = true }
  try {
    await settledWithin(provider.start(canvasWithGl()), 'PICO renderer')
    assert.equal(world.cameraAsked, 0)
    assert.equal(rendered, true)
    assert.equal(provider.trackingOnly, true)
    await assert.rejects(provider.captureFrame(), /Camera images unavailable/)
    assert.equal(internals(provider).captureQueue.length, 0)
  } finally {
    provider.stop()
    Reflect.deleteProperty(navigator, 'userAgent')
  }
  assert.equal(provider.trackingOnly, false)
})

test('generic Android WebXR APK starts a pose preview without a separate camera prompt', async () => {
  reset()
  Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } })
  Object.assign(document, {
    querySelector: (name: string) => name === 'meta[name="scan-ar-runtime"]' ? { getAttribute: () => 'webxr' } : null,
  })
  Object.assign(world.session, { interactionMode: 'world-space', enabledFeatures: ['local', 'viewer'] })
  const provider = new WebXRProvider()
  try {
    await settledWithin(provider.start(canvasWithGl()), 'headset renderer')
    assert.equal(world.cameraAsked, 0)
    assert.equal(provider.trackingOnly, true)
    await assert.rejects(provider.captureFrame(), /Camera images unavailable/)
  } finally {
    provider.stop()
    Reflect.deleteProperty(document, 'querySelector')
    Reflect.deleteProperty(globalThis, 'Capacitor')
  }
})

for (const [mode, failure, preview] of [
  ['world-space', 'NotFoundError', true],
  ['world-space', 'NotAllowedError', false],
  ['world-space', 'NotReadableError', false],
  ['screen-space', 'NotFoundError', false],
] as const) {
  test(mode + ' with ' + failure + ' uses tracking preview only when a headset has no image source', async () => {
    reset()
    Object.assign(world.session, { interactionMode: mode })
    const provider = new WebXRProvider()
    try {
      const started = provider.start(canvasWithGl())
      const prompt = await untilCameraAsked()
      prompt.reject(new DOMException('camera test', failure))
      await settledWithin(started, 'renderer')
      assert.equal(world.cameraAsked, 1)
      assert.equal(provider.trackingOnly, preview)
      assert.equal(provider.cameraTimedOut, false)
      if (preview) {
        await assert.rejects(provider.captureFrame(), /Camera images unavailable/)
        assert.equal(internals(provider).captureQueue.length, 0)
      }
    } finally {
      provider.stop()
    }
    assert.equal(provider.trackingOnly, false)
  })
}
