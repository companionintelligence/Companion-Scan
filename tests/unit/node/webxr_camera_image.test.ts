/**
 * The photos a WebXR session takes from its own camera (WebXR Raw Camera Access), and the phone session that is given up
 * for another runtime when it has no camera picture to give.
 *
 * The frame loop is the real one: the fake session hands out the callback three.js registers with `requestAnimationFrame`,
 * three.js fetches the frame's camera texture from the stand-in XRWebGLBinding as it does on a device, and the provider
 * reads it. The one stand-in inside the app is the GPU readback (CameraImageReader.read), which no node process can do.
 *
 * UNVERIFIED on hardware: the row order of the texture, and that the view's pose and projection are the picture's
 * (docs/testing/DEVICE_TESTING.md).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/webxr_camera_image.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { NO_CAMERA_IMAGE_MESSAGE, WebXRProvider, type WebXRProviderOptions } from '../../../src/ar/webxr.ts'
import { CameraImageReader, flipRows } from '../../../src/ar/webxr-camera-image.ts'

// ─── Browser globals the provider and three.js touch ───────────────────────

const video = {
  srcObject: null as unknown,
  playsInline: false,
  muted: false,
  readyState: 4,
  currentTime: 0,
  videoWidth: 4,
  videoHeight: 4,
  play: async (): Promise<void> => {},
}

;(globalThis as { document?: unknown }).document = {
  body: {},
  visibilityState: 'visible',
  addEventListener(): void {},
  createElement: () => video,
}
;(globalThis as { self?: unknown }).self = { requestAnimationFrame: () => 0, cancelAnimationFrame(): void {} }
;(globalThis as { XRWebGLLayer?: unknown }).XRWebGLLayer = class {
  framebufferWidth = 640
  framebufferHeight = 480
  ignoreDepthValues = false
  getViewport(): object {
    return { x: 0, y: 0, width: 640, height: 480 }
  }
}
;(globalThis as { XRRay?: unknown }).XRRay = class {}

/** The texture each frame's camera has, and every camera the binding was asked about. */
const binding = { texture: { name: 'frame 1' }, asked: [] as unknown[] }
;(globalThis as { XRWebGLBinding?: unknown }).XRWebGLBinding = class {
  getCameraImage(camera: unknown): object {
    binding.asked.push(camera)
    return binding.texture
  }
}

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

function canvas(): HTMLCanvasElement {
  return {
    width: 360,
    height: 640,
    style: {},
    getContext: () => glStandIn(),
    addEventListener(): void {},
    removeEventListener(): void {},
  } as unknown as HTMLCanvasElement
}

// ─── A fake session ────────────────────────────────────────────────────────

class FakeSpace {
  addEventListener(): void {}
  removeEventListener(): void {}
}

interface SessionSpec {
  /** What `enabledFeatures` says. Left out for a browser that cannot say. */
  features?: string[]
  /** 'screen-space' is a phone or tablet; 'world-space' a headset. */
  interaction?: 'screen-space' | 'world-space'
}

class FakeSession {
  visibilityState = 'visible'
  renderState = {}
  endCalls = 0
  frameCallback: ((time: number, frame: unknown) => void) | null = null
  enabledFeatures?: string[]
  interactionMode: string
  constructor(spec: SessionSpec) {
    this.enabledFeatures = spec.features
    this.interactionMode = spec.interaction ?? 'screen-space'
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  async end(): Promise<void> {
    this.endCalls++
  }
  requestAnimationFrame(callback: (time: number, frame: unknown) => void): number {
    this.frameCallback = callback
    return 1
  }
  updateRenderState(): void {}
  async requestReferenceSpace(): Promise<FakeSpace> {
    return new FakeSpace()
  }
}

const CAMERA = { width: 4, height: 2 }

/** A projection whose focal lengths agree on a 4 x 2 camera image: fx = fy = 2. */
const SQUARE_PIXELS = [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0]
/** One whose do not: what a camera image cropped differently from its view would give. */
const SKEWED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0]

interface FrameSpec {
  emulated?: boolean
  projection?: number[]
  x?: number
}

/** An XRFrame with one view that has a camera, the view at `x` along the floor. */
function frameOf(spec: FrameSpec = {}): object {
  const x = spec.x ?? 1.25
  const transform = {
    position: { x, y: 1.4, z: -0.5 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1.4, -0.5, 1]),
  }
  const view = { camera: CAMERA, projectionMatrix: new Float32Array(spec.projection ?? SQUARE_PIXELS), transform, eye: 'none' }
  return {
    getViewerPose: () => ({ transform, emulatedPosition: spec.emulated ?? false, views: [view] }),
    getHitTestResults: () => [],
  }
}

interface Started {
  provider: WebXRProvider
  fake: FakeSession
  /** How many times the page asked for a camera stream of its own. */
  streams: () => number
  /** What the provider asked the GPU readback for. */
  reads: Array<{ texture: unknown; width: number; height: number }>
  frame: (timeMs: number, spec?: FrameSpec) => void
}

function stands(t: TestContext, spec: SessionSpec): { fake: FakeSession; streams: () => number; reads: Started['reads'] } {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'warn', () => {})
  t.mock.method(console, 'info', () => {})
  const reads: Started['reads'] = []
  t.mock.method(CameraImageReader.prototype, 'read', (texture: unknown, width: number, height: number) => {
    reads.push({ texture, width, height })
    return new Uint8ClampedArray(width * height * 4).fill(7)
  })
  const fake = new FakeSession(spec)
  let streams = 0
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      xr: { requestSession: async () => fake },
      mediaDevices: {
        getUserMedia: async () => {
          streams++
          return { getTracks: () => [{ stop(): void {} }] }
        },
      },
    },
  })
  return { fake, streams: () => streams, reads }
}

async function started(t: TestContext, spec: SessionSpec, options: WebXRProviderOptions = {}): Promise<Started> {
  const { fake, streams, reads } = stands(t, spec)
  const provider = new WebXRProvider(options)
  await provider.start(canvas())
  t.after(() => provider.stop())
  assert.ok(fake.frameCallback, 'the session did not reach its frame loop')
  return { provider, fake, streams, reads, frame: (timeMs, frame) => fake.frameCallback?.(timeMs, frameOf(frame)) }
}

const GRANTED: SessionSpec = { features: ['hit-test', 'dom-overlay', 'local-floor', 'camera-access'] }
const REFUSED: SessionSpec = { features: ['hit-test', 'dom-overlay', 'local-floor'] }

// ─── Photos from the session's own camera ──────────────────────────────────

test('a session granted camera access photographs through it: the frame\'s own picture, pose and lens, and no second camera stream', async (t) => {
  const s = await started(t, GRANTED)
  const pending = s.provider.captureFrame()
  s.frame(1000)
  const frame = await pending
  assert.equal(s.streams(), 0, 'no getUserMedia stream beside the session')
  assert.deepEqual(s.reads, [{ texture: binding.texture, width: 4, height: 2 }])
  assert.equal(frame.width, 4)
  assert.equal(frame.height, 2)
  assert.ok('pixels' in frame && frame.pixels[0] === 7)
  assert.deepEqual(frame.pose.position, { x: 1.25, y: 1.4, z: -0.5 })
  assert.deepEqual(frame.intrinsics, { fx: 2, fy: 2, cx: 2, cy: 1, width: 4, height: 2 })
})

test('a projection that does not fit the camera image gives the frame no lens, rather than a wrong one', async (t) => {
  const s = await started(t, GRANTED)
  const pending = s.provider.captureFrame()
  s.frame(1000, { projection: SKEWED })
  const frame = await pending
  assert.equal(frame.intrinsics, undefined)
  assert.equal(frame.width, 4)
})

test('a picture is not paired with an emulated position: the capture waits for a tracked frame', async (t) => {
  const s = await started(t, GRANTED)
  s.frame(1000, { x: 1 })
  let settled = false
  const pending = s.provider.captureFrame().then((frame) => {
    settled = true
    return frame
  })
  s.frame(1016, { emulated: true, x: 1 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(s.reads.length, 0)
  s.frame(1032, { x: 1.5 })
  assert.equal((await pending).pose.position.x, 1.5)
})

test('a frame nobody is waiting for is not read back', async (t) => {
  const s = await started(t, GRANTED)
  s.frame(1000)
  s.frame(1016)
  assert.equal(s.reads.length, 0)
})

test('the camera feed runs on the session\'s picture, and only there', async (t) => {
  const own = await started(t, GRANTED)
  const seen: number[] = []
  const subscription = own.provider.onCameraFrame((frame) => seen.push(frame.width), { maxHz: 30 })
  assert.equal(subscription.status, 'active')
  own.frame(1000)
  assert.deepEqual(seen, [4])
  assert.equal(own.reads.length, 1)

  const beside = await started(t, REFUSED)
  assert.equal(beside.provider.onCameraFrame(() => {}, { maxHz: 30 }).status, 'unsupported')
})

// ─── A session with no camera picture ──────────────────────────────────────

test('a phone session refused camera access is given up where another runtime can photograph', async (t) => {
  const { fake, streams } = stands(t, REFUSED)
  const provider = new WebXRProvider({ requireCameraImage: () => true })
  await assert.rejects(provider.start(canvas()), { message: NO_CAMERA_IMAGE_MESSAGE })
  assert.equal(fake.endCalls, 1, 'the session is ended before the other runtime asks for the camera')
  assert.equal(streams(), 0)
})

test('with nothing to give it up for, the same session runs on a camera stream beside it', async (t) => {
  const s = await started(t, REFUSED, { requireCameraImage: () => false })
  assert.equal(s.streams(), 1)
  assert.equal(s.fake.endCalls, 0)
})

test('a headset, and a browser that cannot say what it granted, are never given up', async (t) => {
  const headset = await started(t, { ...REFUSED, interaction: 'world-space' }, { requireCameraImage: () => true })
  assert.equal(headset.fake.endCalls, 0)
  const silent = await started(t, {}, { requireCameraImage: () => true })
  assert.equal(silent.fake.endCalls, 0)
  assert.equal(silent.streams(), 1)
})

// ─── Row order ─────────────────────────────────────────────────────────────

test('flipRows turns the picture over, row by row, and keeps each row\'s pixels in order', () => {
  const rows = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, /* second row */ 9, 10, 11, 12, 13, 14, 15, 16])
  assert.deepEqual([...flipRows(rows, 2, 2)], [9, 10, 11, 12, 13, 14, 15, 16, 1, 2, 3, 4, 5, 6, 7, 8])
})
