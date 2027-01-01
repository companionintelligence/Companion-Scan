/**
 * WP-C / F47 and F48: keyframes gate on live tracking, and the streamer's session
 * lifecycle cannot open a second session during a start, a stop or a rotation.
 *
 * F47: isTracking() latches on the first pose, so a LIMITED session kept
 * keyframing. The keyframe gate now also asks trackingStatus(), and fails open
 * for UNKNOWN (WebXR).
 * F48: start, stop and rotate are one at a time, a frame queued for a closed
 * session is never uploaded into the next one, and the poll handle is cleared
 * before it is replaced.
 * CAR-3: a throw after the session is active does not roll the streamer back to idle.
 * CAR3-6 to CAR3-8: a throwing listener is logged, not thrown; a failed transition is
 * logged even when the caller drops the promise; isTransitioning reports a start or a
 * stop in flight.
 * WP-09: each keyframe's meta carries the frame epoch its pose was read in
 * (src/ar/frame-epoch.ts), so a session whose frames span a frame shift says so.
 * Scale mode: each keyframe's meta names the unit of the runtime that posed it
 * (`scaleMode`, src/world/scale-mode.ts), read as the frame is taken, which the
 * floor plan of a scan with no calibration reads (server/floor_plan.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-c-keyframes.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeyframeStreamer } from '../../../src/capture/keyframes.ts'
import type { ARProvider, Pose, RawFrame } from '../../../src/ar/provider.ts'
import type { TrackingStatus } from '../../../src/ar/tracking-quality.ts'

// ─── Browser globals the streamer touches ──────────────────────────────────

const doc = {
  visibilityState: 'visible' as 'visible' | 'hidden',
  addEventListener(): void {},
}
;(globalThis as { document?: unknown }).document = doc

class FakeImageData {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
}
;(globalThis as { ImageData?: unknown }).ImageData = FakeImageData
;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })

class FakeOffscreenCanvas {
  width: number
  height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }
  getContext(): { drawImage(): void } {
    return { drawImage(): void {} }
  }
  async convertToBlob(): Promise<Blob> {
    return new Blob(['jpeg'], { type: 'image/jpeg' })
  }
}
;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = FakeOffscreenCanvas

interface Call {
  url: string
  method: string
}

const calls: Call[] = []
/** The `meta` field of every keyframe upload, parsed the way the server reads it. */
const uploadedMeta: Array<Record<string, unknown>> = []
let sessionCounter = 0
/** While true, keyframe uploads wait here until a test releases them. */
let holdingUploads = false
const heldUploads: Array<() => void> = []

;(globalThis as { fetch?: unknown }).fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  calls.push({ url, method })
  if (url === '/sessions' && method === 'POST') {
    sessionCounter++
    return new Response(JSON.stringify({ sessionId: `sess-${sessionCounter}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  if (url.endsWith('/keyframes')) {
    const meta = (init?.body as FormData | undefined)?.get('meta')
    if (typeof meta === 'string') uploadedMeta.push(JSON.parse(meta) as Record<string, unknown>)
  }
  if (url.endsWith('/keyframes') && holdingUploads) {
    await new Promise<void>((resolve) => heldUploads.push(resolve))
  }
  return new Response('{}', { status: 200 })
}

function reset(): void {
  calls.length = 0
  uploadedMeta.length = 0
  sessionCounter = 0
  holdingUploads = false
  heldUploads.length = 0
  doc.visibilityState = 'visible'
}

function releaseHeldUploads(): void {
  holdingUploads = false
  heldUploads.splice(0).forEach((release) => release())
}

const postsTo = (suffix: string): number =>
  calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix)).length

const uploadsTo = (sessionId: string): number =>
  calls.filter((c) => c.url === `/sessions/${sessionId}/keyframes`).length

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

// ─── A stub provider with the tracking signals under test ──────────────────

interface StubProvider {
  tracking: boolean
  status: TrackingStatus
  captures: number
  /** Camera x position in metres. Moving it by more than 0.3 m makes the next tick keyframe. */
  x: number
  moveTo(x: number): void
  isTracking(): boolean
  trackingStatus(): TrackingStatus
  getPose(): Pose
  captureFrame(): Promise<RawFrame>
  getCameraFovY(): number
  getCameraAspect(): number
}

function stubProvider(tracking: boolean, status: TrackingStatus): StubProvider {
  const p: StubProvider = {
    tracking,
    status,
    captures: 0,
    x: 0,
    moveTo(x: number): void {
      p.x = x
    },
    isTracking: () => p.tracking,
    trackingStatus: () => p.status,
    getPose: () => ({ position: { x: p.x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    captureFrame: async () => {
      p.captures++
      return { pixels: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4, pose: p.getPose(), timestamp: 1 }
    },
    getCameraFovY: () => 60,
    getCameraAspect: () => 1,
  }
  return p
}

/** Keyframes are on a 1.2 s cadence and the poll runs every 350 ms. Tests drive one tick at a time. */
function streamerFor(p: StubProvider, runId?: () => string | null): KeyframeStreamer {
  return new KeyframeStreamer(p as unknown as ARProvider, {
    ...(runId ? { runId } : {}),
    minIntervalMs: 0,
    pollIntervalMs: 3_600_000,
  })
}

function tick(s: KeyframeStreamer): Promise<void> {
  return (s as unknown as { _tick(): Promise<void> })._tick()
}

// ─── F47: keyframes gate on the live tracking status ───────────────────────

test('F47: a LIMITED session is not keyframed, even though isTracking() has latched', async (t) => {
  reset()
  const p = stubProvider(true, 'LIMITED')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 0)
})

test('F47: an INITIALIZING session is not keyframed', async (t) => {
  reset()
  const p = stubProvider(true, 'INITIALIZING')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 0)
})

test('F47: NORMAL tracking is keyframed', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 1)
})

test('F47: UNKNOWN fails open, so a WebXR-style runtime keeps keyframing', async (t) => {
  reset()
  const p = stubProvider(true, 'UNKNOWN')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 1)
})

test('F47: before the first pose, keyframes wait, even when the status reads UNKNOWN', async (t) => {
  // The 8th Wall status reads UNKNOWN until the first reality frame, so
  // isTracking() must still gate the first keyframe.
  reset()
  const p = stubProvider(false, 'UNKNOWN')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 0)
})

test('F47: before the first pose, keyframes wait, even when the status reads NORMAL', async (t) => {
  reset()
  const p = stubProvider(false, 'NORMAL')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  assert.equal(p.captures, 0)
})

// ─── F48: start, stop and rotate cannot open a second session ──────────────

test('F48: two start() calls at once open one session', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  await Promise.all([s.start(), s.start()])
  assert.equal(postsTo('/sessions'), 1)
  assert.equal(s.sessionId, 'sess-1')
  assert.equal(s.active, true)
})

test('F48: a stream is not reported active while its session is still starting', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  const starting = s.start()
  assert.equal(s.active, false)
  await starting
  assert.equal(s.active, true)
})

test('F48: a rotation with a start() racing it leaves exactly one session open', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  await s.start()
  const rotation = s.rotate({})
  const racing = s.start()
  await Promise.all([rotation, racing])
  assert.equal(postsTo('/sessions'), 2, 'the rotation opened one new session, and the racing start opened none')
  assert.equal(postsTo('/sess-1/finalize'), 1, 'the old session was finalised once')
  assert.equal(s.sessionId, 'sess-2')
  assert.equal(s.active, true)
})

test('F48: a stop() that lands during start() closes the session it opened', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  await Promise.all([s.start(), s.stop({})])
  assert.equal(postsTo('/sess-1/finalize'), 1)
  assert.equal(s.active, false)
  assert.equal(s.sessionId, null)
})

test('F48: a frame captured for a closed session is never uploaded into the next one', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  const s = streamerFor(p)
  t.after(() => s.stop())

  await s.start() // sess-1
  holdingUploads = true
  await tick(s) // frame A for sess-1; its upload is now held in flight
  p.moveTo(1)
  await tick(s) // frame B for sess-1; it waits in the queue behind A
  assert.equal(p.captures, 2)
  assert.equal(uploadsTo('sess-1'), 1)

  // Close without draining, as a page going away does, and open a new session.
  doc.visibilityState = 'hidden'
  await s.stop({})
  doc.visibilityState = 'visible'
  await s.start() // sess-2
  assert.equal(s.sessionId, 'sess-2')

  // A completes now, and B was still queued. Neither may reach sess-2.
  releaseHeldUploads()
  await settle()
  assert.equal(uploadsTo('sess-2'), 0, 'a sess-1 frame reached sess-2')
  assert.equal(uploadsTo('sess-1'), 1)
})

test('F48: starting again clears the poll handle before it is replaced', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  // A poll handle left from an earlier session. unref() keeps a failing run from waiting on it.
  const stale = setInterval(() => {}, 3_600_000)
  stale.unref()
  ;(s as unknown as { _pollHandle: unknown })._pollHandle = stale
  const cleared: unknown[] = []
  const realClearInterval = globalThis.clearInterval
  t.mock.method(globalThis, 'clearInterval', (handle: unknown) => {
    cleared.push(handle)
    realClearInterval(handle as ReturnType<typeof setInterval>)
  })
  await s.start()
  assert.ok(cleared.includes(stale), 'the old poll handle was replaced without being cleared')
  assert.notEqual((s as unknown as { _pollHandle: unknown })._pollHandle, stale)
})

// ─── CAR-3: a failure after activation does not undo the activation ────────

test('CAR-3, CAR3-6: a listener that throws after activation is logged, and start() still resolves', async (t) => {
  reset()
  const warnings = t.mock.method(console, 'warn', () => {})
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  s.onStatus = () => {
    throw new Error('listener failed')
  }
  t.after(() => {
    s.onStatus = null
    return s.stop()
  })
  await s.start()
  assert.equal(s.active, true, 'the streamer went back to idle while its session was live')
  assert.equal(s.sessionId, 'sess-1')
  assert.ok(
    warnings.mock.calls.some((c) => String(c.arguments[0]).includes('listener threw')),
    'the listener error was not logged',
  )
})

test('CAR3-6: a listener that throws on the session id does not fail start() or the finalize', async (t) => {
  reset()
  t.mock.method(console, 'warn', () => {})
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  s.onSessionId = () => {
    throw new Error('listener failed')
  }
  t.after(() => s.stop())
  await s.start()
  assert.equal(s.active, true)
  assert.equal(s.sessionId, 'sess-1')
  await s.stop({})
  assert.equal(postsTo('/sess-1/finalize'), 1, 'the session was not finalised after the listener threw')
  assert.equal(s.active, false)
})

test('CAR3-7: a failed start is logged even when the caller drops the promise', async (t) => {
  reset()
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 500 }))
  const warnings = t.mock.method(console, 'warn', () => {})
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  // The caller drops the promise, as src/main.ts does for stop() and rotate().
  void s.start()
  await settle()
  assert.equal(s.active, false)
  assert.ok(
    warnings.mock.calls.some((c) => String(c.arguments[0]).includes('transition failed')),
    'the failed start was not logged',
  )
})

test('CAR3-8: isTransitioning is true only while a start or a stop is in flight', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  assert.equal(s.isTransitioning, false)
  const starting = s.start()
  assert.equal(s.isTransitioning, true, 'starting')
  await starting
  await settle()
  assert.equal(s.isTransitioning, false, 'started')

  // A stop drains the frame that is still uploading, so it stays in flight until the upload lands.
  holdingUploads = true
  await tick(s)
  const stopping = s.stop({})
  assert.equal(s.isTransitioning, true, 'stopping')
  releaseHeldUploads()
  await stopping
  assert.equal(s.isTransitioning, false, 'stopped')
})

// ─── WP-09: the epoch in each keyframe's meta ──────────────────────────────

/** A stub provider that reports a frame epoch, and stamps it on the frames it hands out. */
function epochProvider(epoch: number, stampsFrames: boolean): StubProvider & { epoch: number; getFrameEpoch(): number } {
  const p = Object.assign(stubProvider(true, 'NORMAL'), {
    epoch,
    getFrameEpoch(): number {
      return p.epoch
    },
  })
  const plain = p.captureFrame
  p.captureFrame = async () => {
    const frame = await plain()
    return stampsFrames ? { ...frame, epoch: p.epoch } : frame
  }
  return p
}

test('WP-09: a keyframe\'s meta carries the epoch the provider stamped on the frame', async (t) => {
  reset()
  const p = epochProvider(3, true)
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta.length, 1)
  assert.equal(uploadedMeta[0]['epoch'], 3)
})

test('WP-09: a frame stamped with an earlier epoch than the provider is in now keeps its own', async (t) => {
  // A frame the provider handed over after the next epoch began, as one that waited in a
  // camera queue would be. The stamp says which frame its pose is in; the provider's epoch
  // now says only where the provider has got to.
  reset()
  const p = epochProvider(2, false)
  const plain = p.captureFrame
  p.captureFrame = async () => ({ ...(await plain()), epoch: 1 })
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta[0]['epoch'], 1)
})

test('WP-09: a frame with no stamp is labelled with the provider\'s epoch', async (t) => {
  reset()
  const p = epochProvider(2, false)
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta[0]['epoch'], 2)
})

test('WP-09: a provider with no epoch signal writes epoch 0', async (t) => {
  reset()
  const s = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta[0]['epoch'], 0)
})

test('WP-09: the epoch is the frame\'s own, not the one the provider has moved on to while the JPEG was encoded', async (t) => {
  reset()
  const p = epochProvider(1, true)
  // A frame shift lands between the capture and the end of the encode.
  ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => {
    p.epoch = 2
    return { close(): void {} }
  }
  t.after(() => {
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })
  })
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(p.epoch, 2, 'the shift happened')
  assert.equal(uploadedMeta[0]['epoch'], 1, 'a frame from before the shift was labelled with the epoch after it')
})

test('WP-09: frames across a shift in one session carry their own epochs', async (t) => {
  reset()
  const p = epochProvider(0, true)
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  p.epoch = 1
  p.moveTo(1)
  await tick(s)
  await settle()
  assert.deepEqual(uploadedMeta.map((m) => m['epoch']), [0, 1])
})

test('WP-09: an epoch that is not a number is not trusted: the provider\'s is used', async (t) => {
  reset()
  const p = epochProvider(4, false)
  const plain = p.captureFrame
  p.captureFrame = async () => ({ ...(await plain()), epoch: Number.NaN })
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta[0]['epoch'], 4)
})

// ─── WP-09b: the run in each keyframe's meta, and recording held while a re-anchor is asked ─────────────

test('WP-09b: a keyframe\'s meta carries the AR run the scan store was in, with the epoch a re-anchored scan began in, read as the frame is taken', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  let run: string | null = 'run-a'
  const s = new KeyframeStreamer(p as unknown as ARProvider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, runId: () => run })
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  // A re-anchor changes the run the store is in: the next frame is the next scan's.
  run = 'run-a.2'
  p.moveTo(1)
  await tick(s)
  await settle()
  assert.deepEqual(uploadedMeta.map((m) => m['arRunId']), ['run-a', 'run-a.2'])
})

test('WP-09b: with no run to name the meta has no arRunId key, so a page that stamps none writes the meta it always did', async (t) => {
  reset()
  const plain = streamerFor(stubProvider(true, 'NORMAL'))
  t.after(() => plain.stop())
  await plain.start()
  await tick(plain)
  await settle()
  assert.equal('arRunId' in uploadedMeta[0]!, false, 'no option')

  reset()
  const none = new KeyframeStreamer(stubProvider(true, 'NORMAL') as unknown as ARProvider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, runId: () => null })
  t.after(() => none.stop())
  await none.start()
  await tick(none)
  await settle()
  assert.equal('arRunId' in uploadedMeta[0]!, false, 'a run that has not started')
})

test('WP-09b: no keyframe is taken while recording is held, and the stream carries on when it is let go', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  let held = true
  const s = new KeyframeStreamer(p as unknown as ARProvider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, hold: () => held })
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  p.moveTo(1)
  await tick(s)
  assert.equal(p.captures, 0, 'nothing is added to the scan while the choice about its frame is open')
  assert.equal(s.active, true, 'the stream itself is not ended: the scan may go on')
  held = false
  await tick(s)
  await settle()
  assert.equal(p.captures, 1)
})

// ─── The unit each keyframe's pose is in: the provider's scale mode ────────────────────────────

/** A stub provider that names its unit the way the providers do (`scaleMode()`, src/world/scale-mode.ts). */
function scaleProvider(mode: unknown): StubProvider & { mode: unknown; scaleMode(): unknown } {
  const p = Object.assign(stubProvider(true, 'NORMAL'), {
    mode,
    scaleMode(): unknown {
      return p.mode
    },
  })
  return p
}

test('scale mode: a keyframe\'s meta names the unit of the runtime that posed it, WebXR, native or 8th Wall', async (t) => {
  for (const mode of ['webxr-metric', 'native-metric', 'responsive-unconfigured', 'responsive-originY:1.4', 'absolute-ready']) {
    reset()
    const s = streamerFor(scaleProvider(mode))
    t.after(() => s.stop())
    await s.start()
    await tick(s)
    await settle()
    assert.equal(uploadedMeta.length, 1, mode)
    assert.equal(uploadedMeta[0]!['scaleMode'], mode)
    await s.stop()
  }
})

test('scale mode: the native provider\'s getter form is read as the method form is', async (t) => {
  reset()
  // NativeARProvider (src/ar/native.ts) exposes `scaleMode` as a getter that returns the function to call.
  const p = Object.assign(stubProvider(true, 'NORMAL'), {})
  Object.defineProperty(p, 'scaleMode', { get: () => () => 'native-metric' })
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(uploadedMeta[0]!['scaleMode'], 'native-metric')
})

test('scale mode: frames in one session carry the mode each was taken in, as 8th Wall absolute scale settles', async (t) => {
  reset()
  const p = scaleProvider('absolute-notready')
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  p.mode = 'absolute-ready'
  p.moveTo(1)
  await tick(s)
  await settle()
  assert.deepEqual(uploadedMeta.map((m) => m['scaleMode']), ['absolute-notready', 'absolute-ready'])
})

test('scale mode: the mode is the one the frame was taken in, not the one the provider has moved to while the JPEG was encoded', async (t) => {
  reset()
  const p = scaleProvider('absolute-notready')
  ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => {
    p.mode = 'absolute-ready'
    return { close(): void {} }
  }
  t.after(() => {
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })
  })
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  assert.equal(p.mode, 'absolute-ready', 'the scale settled during the encode')
  assert.equal(uploadedMeta[0]!['scaleMode'], 'absolute-notready')
})

test('scale mode: a provider that names none, throws, or answers with something that is not a mode sends its frame with no scaleMode key', async (t) => {
  const throwing = Object.assign(stubProvider(true, 'NORMAL'), {
    scaleMode(): never {
      throw new Error('engine gone')
    },
  })
  const cases: Array<[string, StubProvider]> = [
    ['no scaleMode', stubProvider(true, 'NORMAL')],
    ['undefined', scaleProvider(undefined)],
    ['throws', throwing],
    ['a kind, not a mode', scaleProvider('metric')],
    ['a word that is no mode', scaleProvider('webxr')],
    ['a number', scaleProvider(1)],
  ]
  for (const [what, p] of cases) {
    reset()
    const s = streamerFor(p)
    t.after(() => s.stop())
    await s.start()
    await tick(s)
    await settle()
    assert.equal(uploadedMeta.length, 1, `${what}: the frame is still sent`)
    assert.equal('scaleMode' in uploadedMeta[0]!, false, what)
    await s.stop()
  }
})

test('a frame whose runtime gives its lens (WebXR camera access) is sent with it, in the uploaded pixels', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  const plain = p.captureFrame
  p.captureFrame = async () => ({ ...(await plain()), intrinsics: { fx: 3, fy: 3, cx: 2, cy: 2, width: 4, height: 4 } })
  const s = new KeyframeStreamer(p as unknown as ARProvider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, maxLongEdgePx: 2 })
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  const intrinsics = uploadedMeta[0]!['intrinsics'] as Record<string, unknown>
  assert.deepEqual(
    [intrinsics['width'], intrinsics['height'], intrinsics['fx'], intrinsics['fy'], intrinsics['cx'], intrinsics['cy'], intrinsics['perFrame']],
    [2, 2, 1.5, 1.5, 1, 1, true],
  )
  assert.equal(intrinsics['sourceWidth'], 4)
})

test('a camera picture is kept at the native apps\' size, and a video frame at the web size', async (t) => {
  const widthSent = async (lens: boolean): Promise<unknown> => {
    reset()
    const p = stubProvider(true, 'NORMAL')
    p.captureFrame = async () => ({
      pixels: new Uint8ClampedArray(2400 * 1200 * 4),
      width: 2400,
      height: 1200,
      pose: p.getPose(),
      timestamp: 1,
      ...(lens ? { intrinsics: { fx: 1800, fy: 1800, cx: 1200, cy: 600, width: 2400, height: 1200 } } : {}),
    })
    const s = streamerFor(p)
    t.after(() => s.stop())
    await s.start()
    await tick(s)
    await settle()
    await s.stop()
    return (uploadedMeta[0]!['intrinsics'] as Record<string, unknown>)['width']
  }
  assert.equal(await widthSent(true), 1920)
  assert.equal(await widthSent(false), 1280)
})

test('photo guidance receives the acknowledged image pose and its original lens, even if the camera moved during encoding', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  const live = p.getPose()
  p.getPose = () => live
  const s = streamerFor(p)
  const accepted: Pose[] = []
  const acceptedImages: Blob[] = []
  s.onAcceptedImage = (_,jpeg) => { acceptedImages.push(jpeg) }
  const requests: Array<number | undefined> = []
  s.onAcceptedView = view => { accepted.push(view.pose); requests.push(view.requested) }
  t.after(() => { releaseHeldUploads(); return s.stop() })
  t.mock.method(FakeOffscreenCanvas.prototype, 'convertToBlob', async () => {
    live.position.x = 1
    live.rotation.x = 0.6
    p.getCameraFovY = () => 90
    p.getCameraAspect = () => 2
    return new Blob(['jpeg'], { type: 'image/jpeg' })
  })
  holdingUploads = true
  await s.start()
  await tick(s)
  assert.equal(heldUploads.length, 1)
  assert.equal(accepted.length, 0)
  assert.equal(acceptedImages.length, 0)
  const intrinsics = uploadedMeta[0]!.intrinsics as { fovYDeg: number, aspect: number }
  assert.equal(s.requestsStarted, 1)
  assert.ok(!('requested' in uploadedMeta[0]!))
  assert.equal(intrinsics.fovYDeg, 60)
  assert.equal(intrinsics.aspect, 1)
  releaseHeldUploads()
  await settle()
  assert.deepEqual(accepted, [uploadedMeta[0]!.pose])
  assert.equal(acceptedImages.length, 1)
  assert.equal(await acceptedImages[0].text(), 'jpeg')
  assert.deepEqual(requests, [1])
  assert.equal(accepted[0]!.position.x, 0)
  assert.equal(accepted[0]!.rotation.x, 0)
  await tick(s)
  assert.equal(p.captures, 2, 'the reused pose object did not move the previous trigger')
})

test('identical camera coordinates after a tracking shift need a new image', async (t) => {
  reset()
  const p = epochProvider(1, true)
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await tick(s)
  assert.equal(p.captures, 1)
  p.epoch++
  await tick(s)
  await settle()
  assert.deepEqual(uploadedMeta.map(meta => meta.epoch), [1, 2])
})

test('a temporary camera error does not spend the only view of a corner', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  const capture = p.captureFrame
  p.captureFrame = async () => { throw Error('camera busy') }
  const s = streamerFor(p)
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  p.captureFrame = capture
  await tick(s)
  await settle()
  assert.equal(uploadedMeta.length, 1)
})

test('web object walks and room walks both use the denser overlapping views', async (t) => {
  reset()
  const p = stubProvider(true, 'NORMAL')
  let object = true
  const s = new KeyframeStreamer(p as unknown as ARProvider, {
    objectWalk: () => object, minIntervalMs: 0, pollIntervalMs: 3_600_000,
  })
  t.after(() => s.stop())
  await s.start()
  await tick(s)
  await settle()
  p.moveTo(.18)
  await tick(s)
  await settle()
  assert.equal(uploadedMeta.length, 2)
  object = false
  p.moveTo(.36)
  await tick(s)
  await settle()
  assert.equal(uploadedMeta.length, 3)
})

/** A native JPEG was requested on the last tracking tick. Release it after Finish. */
async function lastPicture(runId?: () => string | null) {
  reset()
  const provider = stubProvider(true, 'NORMAL')
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  const s = streamerFor(Object.assign(provider, {
    async captureKeyframe() {
      provider.captures++
      await ready
      return {
        jpeg: new Uint8Array([1, 2, 3]), width: 4, height: 4, sourceWidth: 4, sourceHeight: 4,
        pose: provider.getPose(), timestamp: 10, epoch: 3,
      }
    },
  }), runId)
  await s.start()
  const pending = tick(s)
  assert.equal(provider.captures, 1)
  return { s, release, pending, provider }
}

test('Finish waits for the already requested JPEG and its upload before finalizing', async (t) => {
  const { s, release, pending, provider } = await lastPicture()
  t.after(() => { releaseHeldUploads(); release(); return s.abandon() })
  holdingUploads = true
  const stopping = s.stop({ glbFilename: 'walk.glb' })
  assert.equal(s.active, false)
  assert.equal(postsTo('/finalize'), 0)
  release()
  await pending
  await tick(s)
  assert.equal(provider.captures, 1)
  assert.equal(uploadsTo('sess-1'), 1)
  assert.equal(uploadedMeta[0].epoch, 3)
  assert.equal(postsTo('/finalize'), 0)
  releaseHeldUploads()
  await stopping
  assert.deepEqual(calls.map(c => c.url), ['/sessions', '/sessions/sess-1/keyframes', '/sessions/sess-1/finalize'])
})

test('a hidden page finalizes immediately and cannot attach its late JPEG to the next session', async (t) => {
  const { s, release, pending } = await lastPicture()
  t.after(() => { doc.visibilityState = 'visible'; release(); return s.abandon() })
  doc.visibilityState = 'hidden'
  const stopping = s.stop()
  assert.equal(postsTo('/finalize'), 1)
  await stopping
  doc.visibilityState = 'visible'
  await s.start()
  release()
  await pending
  assert.equal(postsTo('/keyframes'), 0)
})

test('hiding the page during Finish ends the drain before the JPEG returns', { timeout: 1500 }, async (t) => {
  let visibilityChanged!: () => void
  t.mock.method(doc, 'addEventListener', (event: string, listener: () => void) => {
    if (event === 'visibilitychange') visibilityChanged = listener
  })
  const { s, release, pending } = await lastPicture()
  t.after(() => { doc.visibilityState = 'visible'; release(); return s.abandon() })
  const stopping = s.stop()
  assert.equal(postsTo('/finalize'), 0)
  doc.visibilityState = 'hidden'
  visibilityChanged()
  await stopping
  assert.equal(postsTo('/finalize'), 1)
  release()
  await pending
  assert.equal(postsTo('/keyframes'), 0)
})

test('withdrawal during Finish revokes the pending JPEG without waiting for its encoder', { timeout: 1500 }, async (t) => {
  const { s, release, pending } = await lastPicture()
  t.after(() => { release(); return s.abandon() })
  const stopping = s.stop()
  const cancelled = s.abandon()
  await Promise.all([stopping, cancelled])
  assert.equal(postsTo('/finalize'), 1)
  release()
  await pending
  assert.equal(postsTo('/keyframes'), 0)
})

test('a late encoder shares the five-second upload deadline and cannot add a frame after it', async (t) => {
  const { s, release, pending } = await lastPicture()
  t.after(() => { release(); return s.abandon() })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const stopping = s.stop()
  assert.equal(postsTo('/finalize'), 0)
  now += 5000
  release()
  await pending
  await stopping
  assert.equal(postsTo('/finalize'), 1)
  assert.equal(postsTo('/keyframes'), 0)
})

test('a stuck encoder cannot delay Finish beyond the upload budget', async (t) => {
  const { s, release, pending } = await lastPicture()
  t.after(() => { release(); return s.abandon() })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const stopping = s.stop()
  t.mock.timers.tick(4999)
  await Promise.resolve()
  assert.equal(postsTo('/finalize'), 0)
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(postsTo('/finalize'), 1)
  await stopping
  release()
  await pending
  assert.equal(postsTo('/keyframes'), 0)
})

test('a stop caused by switching scans cannot stamp the late JPEG with the next run', async (t) => {
  let run = 'kitchen'
  const { s, release, pending } = await lastPicture(() => run)
  t.after(() => { release(); return s.abandon() })
  run = 'hall'
  const stopping = s.stop()
  release()
  await Promise.all([stopping, pending])
  assert.equal(postsTo('/keyframes'), 0)
  assert.equal(postsTo('/finalize'), 1)
})
