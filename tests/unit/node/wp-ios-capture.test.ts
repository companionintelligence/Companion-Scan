/**
 * iPhone capture for reconstruction: the native keyframe path (one JPEG pass, the measured lens, exposure and motion
 * blur), the motion-blur gate and the denser cadence in the keyframe streamer, and what the Swift plugin promises
 * about them. The web runtimes and the Android plugin keep the old path.
 *
 * The plugin is the fake one (./support/fake-scan-ar.ts) and the camera is a stand-in. NOTHING HERE HAS RUN ON A DEVICE.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-ios-capture.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NativeARProvider } from '../../../src/ar/native.ts'
import { exposureFromNative, intrinsicsFromNative, motionBlurFromNative } from '../../../src/ar/native-codec.ts'
import type { NativeFrame } from '../../../src/ar/native-bridge.ts'
import type { ARProvider, EncodedKeyframe, KeyframeRequest, Pose, RawFrame } from '../../../src/ar/provider.ts'
import {
  DENSE_CAPTURE_MAX_MS,
  DENSE_KEYFRAME_CADENCE,
  DENSE_KEYFRAMES_PER_SESSION,
  KeyframeStreamer,
  MAX_MOTION_BLUR_PX,
  NATIVE_KEYFRAME_JPEG_QUALITY,
  NATIVE_KEYFRAME_LONG_EDGE_PX,
  NATIVE_MAX_MOTION_BLUR_PX,
  MOTION_BLUR_TRIES,
  MOTION_BLUR_WAIT_MS,
  type KeyframeStreamerOptions,
} from '../../../src/capture/keyframes.ts'
import { fakeCanvas, fakeJpegFrame, fakePlugin, providerOptions } from './support/fake-scan-ar.ts'

console.log = () => undefined
console.warn = () => undefined

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

// ─── Browser globals the streamer and the provider touch ───────────────────

;(globalThis as { document?: unknown }).document = {
  visibilityState: 'visible',
  addEventListener(): void {},
  // The native provider makes the page transparent while its session runs; this page already has the style.
  documentElement: { classList: { add(): void {}, remove(): void {} } },
  getElementById: () => ({}),
}

/** The page's encoder, for the runtimes with none of their own. */
let pageEncodes = 0
;(globalThis as { ImageData?: unknown }).ImageData = class {}
;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })
;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
  getContext(): { drawImage(): void } {
    return { drawImage(): void {} }
  }
  async convertToBlob(): Promise<Blob> {
    pageEncodes++
    return new Blob(['page jpeg'], { type: 'image/jpeg' })
  }
}

const uploads: Array<{ meta: Record<string, unknown>; image: Blob }> = []
;(globalThis as { fetch?: unknown }).fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url === '/sessions') return new Response(JSON.stringify({ sessionId: 'sess-ios' }), { status: 200 })
  if (url.endsWith('/keyframes')) {
    const form = init!.body as FormData
    uploads.push({ meta: JSON.parse(form.get('meta') as string) as Record<string, unknown>, image: form.get('image') as Blob })
  }
  return new Response('{}', { status: 200 })
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 10))
const tick = async (streamer: KeyframeStreamer): Promise<void> => {
  await (streamer as unknown as { _tick(): Promise<void> })._tick()
  await settle()
}

/** A phone standing at x metres, turned `yawDeg`. */
function phone() {
  const at = { x: 0, yawDeg: 0 }
  const pose = (): Pose => {
    const half = (at.yawDeg * Math.PI) / 360
    return { position: { x: at.x, y: 1.4, z: 0 }, rotation: { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) } }
  }
  const base = {
    isTracking: () => true,
    trackingStatus: () => 'NORMAL' as const,
    getPose: pose,
    getCameraFovY: () => 67,
    getCameraAspect: () => 0.75,
  }
  return { at, pose, base }
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])

/** A runtime that encodes its own keyframes; `blurs` gives each capture's estimate in turn (the last one repeats). */
function encodingRuntime(blurs: Array<number | undefined> = [0.5], height = 1280) {
  const p = phone()
  const width = .75 * height, scale = height / 1280
  const requests: KeyframeRequest[] = []
  const provider = {
    ...p.base,
    captureFrame: async (): Promise<RawFrame> => assert.fail('the page decodes no frame for a keyframe'),
    captureKeyframe: async (request: KeyframeRequest): Promise<EncodedKeyframe> => {
      requests.push(request)
      const motionBlurPx = blurs[Math.min(requests.length - 1, blurs.length - 1)]
      return {
        jpeg: JPEG,
        width,
        height,
        sourceWidth: 1440,
        sourceHeight: 1920,
        pose: p.pose(),
        timestamp: requests.length,
        epoch: 0,
        intrinsics: { fx: 965 * scale, fy: 966 * scale, cx: 481 * scale, cy: 639 * scale, width, height },
        exposure: { durationS: 0.004, iso: 800, offsetEv: 0, locked: true, whiteBalanceLocked: true },
        ...(motionBlurPx !== undefined ? { motionBlurPx } : {}),
      }
    },
  }
  return { ...p, provider: provider as unknown as ARProvider, requests }
}

/** A web runtime: pixels, which the page encodes. */
function webRuntime() {
  const p = phone()
  let captures = 0
  const provider = {
    ...p.base,
    captureFrame: async (): Promise<RawFrame> => {
      captures++
      return { pixels: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4, pose: p.pose(), timestamp: captures }
    },
  }
  return { ...p, provider: provider as unknown as ARProvider, captures: () => captures }
}

async function streaming(provider: ARProvider, options: KeyframeStreamerOptions = {}) {
  uploads.length = 0
  const streamer = new KeyframeStreamer(provider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, ...options })
  await streamer.start()
  return streamer
}

// ─── The upload ────────────────────────────────────────────────────────────

test("the runtime's JPEG is uploaded as it came, with its lens, exposure and motion blur, and the page encodes nothing", async (t) => {
  const rt = encodingRuntime([1.5])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  const before = pageEncodes
  await tick(s)

  assert.equal(pageEncodes, before)
  assert.deepEqual(rt.requests, [{ maxLongEdgePx: NATIVE_KEYFRAME_LONG_EDGE_PX, quality: NATIVE_KEYFRAME_JPEG_QUALITY, depth: false }], 'the camera\'s full frame')
  assert.equal(uploads.length, 1)
  const { meta, image } = uploads[0]!
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), JPEG)
  assert.equal(image.type, 'image/jpeg')
  assert.deepEqual(meta['intrinsics'], {
    fovYDeg: 67, aspect: 0.75, width: 960, height: 1280, sourceWidth: 1440, sourceHeight: 1920,
    fx: 965, fy: 966, cx: 481, cy: 639, perFrame: true,
  })
  assert.deepEqual(meta['exposure'], { durationS: 0.004, iso: 800, offsetEv: 0, locked: true, whiteBalanceLocked: true })
  assert.equal(meta['motionBlurPx'], 1.5)
  assert.equal(meta['index'], 0)
})

test("a web runtime's frame is encoded by the page as before, and its meta names no lens, exposure or blur", async (t) => {
  const web = webRuntime()
  const s = await streaming(web.provider)
  t.after(() => s.stop())
  const before = pageEncodes
  await tick(s)

  assert.equal(pageEncodes, before + 1)
  const { meta } = uploads[0]!
  assert.deepEqual(Object.keys(meta['intrinsics'] as object), ['fovYDeg', 'aspect', 'width', 'height', 'sourceWidth', 'sourceHeight'])
  assert.equal('exposure' in meta, false)
  assert.equal('motionBlurPx' in meta, false)
})

// ─── The motion-blur gate ──────────────────────────────────────────────────

test('a blurred frame is not sent and the move is not spent: the next poll takes another, and the sharp one goes first', async (t) => {
  const rt = encodingRuntime([MAX_MOTION_BLUR_PX + 5, MAX_MOTION_BLUR_PX])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  assert.deepEqual([rt.requests.length, uploads.length], [1, 0])
  // The phone has not moved since: the move that opened the keyframe is still owed.
  await tick(s)
  assert.deepEqual([rt.requests.length, uploads.length], [2, 1])
  assert.equal(uploads[0]!.meta['motionBlurPx'], MAX_MOTION_BLUR_PX)
  assert.equal(uploads[0]!.meta['index'], 0, 'a frame held back takes no index')
  // Spent now: standing still takes nothing more.
  await tick(s)
  assert.equal(rt.requests.length, 2)
})

test('the iOS app\'s larger frames keep the same blur allowance on the camera: up to 4.5 px of 1920 go at once', async (t) => {
  assert.equal(NATIVE_MAX_MOTION_BLUR_PX, 4.5)
  const rt = encodingRuntime([NATIVE_MAX_MOTION_BLUR_PX], 1920)
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  assert.deepEqual([rt.requests.length, uploads.length], [1, 1], 'sent at once')
})

test('a smaller native JPEG uses its actual size for the blur gate, unless explicitly overridden', async () => {
  for (const options of [{}, { maxMotionBlurPx: 4 }]) {
    const rt = encodingRuntime([4, 3], 1280)
    const s = await streaming(rt.provider, options)
    try {
      await tick(s)
      await tick(s)
      assert.deepEqual(uploads.map(u => u.meta['motionBlurPx']), 'maxMotionBlurPx' in options ? [4] : [3])
    } finally {
      await s.stop()
    }
  }
})

test(`a dim room cannot stop the stream: after ${MOTION_BLUR_TRIES} blurred frames the least blurred of them goes`, async (t) => {
  const rt = encodingRuntime([9, 5, 7, 8])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  for (let i = 0; i < MOTION_BLUR_TRIES; i++) await tick(s)
  assert.equal(rt.requests.length, MOTION_BLUR_TRIES)
  assert.deepEqual(uploads.map((u) => u.meta['motionBlurPx']), [5])
  assert.equal(uploads[0]!.meta['timestamp'], 2, 'the frame itself, with the pose it was taken at')
})

test('a blurry fallback gets just one stationary retry and only a clear improvement uploads', async () => {
  for (const retry of [7, undefined, .5]) {
    const rt = encodingRuntime([9, 5, 7, 8, retry])
    const s = await streaming(rt.provider)
    try {
      for (let i = 0; i < MOTION_BLUR_TRIES + 3; i++) await tick(s)
      assert.equal(rt.requests.length, MOTION_BLUR_TRIES + 1)
      assert.deepEqual(uploads.map(u => u.meta['motionBlurPx']), retry === .5 ? [5, .5] : [5])
    } finally {
      await s.stop()
    }
  }
})

test('an earlier fallback does not consume the later side view even if the user stops moving', async (t) => {
  const rt = encodingRuntime([5, 9, 7, 8, .5])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  rt.at.x = .4
  for (let i = 0; i < MOTION_BLUR_TRIES; i++) await tick(s)
  assert.deepEqual(uploads.map(u => (u.meta['pose'] as Pose).position.x), [0, .4])
})

test('a stale web camera frame cannot consume a move or duplicate the previous upload', async (t) => {
  const rt = webRuntime()
  const initial = rt.pose()
  const capture = rt.provider.captureFrame
  rt.provider.captureFrame = async () => {
    const frame = await capture()
    return rt.captures() === 2 ? { ...frame, pose: initial } : frame
  }
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  rt.at.x = .4
  await tick(s)
  await tick(s)
  await tick(s)
  assert.equal(rt.captures(), 3)
  assert.deepEqual(uploads.map(u => (u.meta['pose'] as Pose).position.x), [0, .4])
})

test(`nor can it wait past ${MOTION_BLUR_WAIT_MS} ms`, async (t) => {
  let now = 10_000
  mock.method(performance, 'now', () => now)
  t.after(() => mock.restoreAll())
  const rt = encodingRuntime([9, 6])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  now += MOTION_BLUR_WAIT_MS
  await tick(s)
  assert.deepEqual(uploads.map((u) => u.meta['motionBlurPx']), [6])
})

test('a wait whose move is undone is dropped, and a later move starts a new one', async (t) => {
  const rt = encodingRuntime([0.5, 9, 9, 9, 9, 9])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  rt.at.x = 1
  await tick(s)
  await tick(s)
  rt.at.x = 0
  await tick(s)
  assert.equal(rt.requests.length, 3, 'back where the last keyframe was: nothing is taken')
  rt.at.x = 1
  for (let i = 0; i < MOTION_BLUR_TRIES - 1; i++) await tick(s)
  assert.equal(uploads.length, 1, 'the tries count from the new wait')
  await tick(s)
  assert.equal(uploads.length, 2)
})

test('a held recording drops the frame waiting for a sharper one', async (t) => {
  let held = false
  const rt = encodingRuntime([2 * MAX_MOTION_BLUR_PX])
  const s = await streaming(rt.provider, { hold: () => held })
  t.after(() => s.stop())
  for (let i = 0; i < MOTION_BLUR_TRIES - 1; i++) await tick(s)
  held = true
  await tick(s)
  held = false
  await tick(s)
  assert.equal(uploads.length, 0, 'a new wait, not the end of the old one')
})

test('a frame with no estimate is not gated', async (t) => {
  const rt = encodingRuntime([undefined])
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  assert.equal(uploads.length, 1)
  assert.equal('motionBlurPx' in uploads[0]!.meta, false)
})

// ─── The cadence ───────────────────────────────────────────────────────────

/** How many keyframes follow a first one when the phone then moves `dx` metres or turns `dYaw` degrees. */
async function takenAfter(runtime: ReturnType<typeof webRuntime> | ReturnType<typeof encodingRuntime>, dx: number, dYaw: number) {
  const s = await streaming(runtime.provider)
  await tick(s)
  runtime.at.x += dx
  runtime.at.yawDeg += dYaw
  await tick(s)
  await s.stop()
  return uploads.length - 1
}

test('keyframes are 0.15 m or 10° apart, whoever encodes them', async () => {
  assert.deepEqual([DENSE_KEYFRAME_CADENCE.minDistanceM, DENSE_KEYFRAME_CADENCE.minRotationDeg], [0.15, 10])
  for (const runtime of [encodingRuntime, webRuntime]) {
    assert.equal(await takenAfter(runtime(), 0.16, 0), 1)
    assert.equal(await takenAfter(runtime(), 0, 11), 1)
    assert.equal(await takenAfter(runtime(), 0.1, 5), 0)
  }
})

test('a page too slow to encode that often keeps the standard spacing until it is faster, and a runtime that encodes its own does not', async (t) => {
  for (const [runtime, taken] of [[webRuntime, 1], [encodingRuntime, 2]] as const) {
    const rt = runtime()
    const s = await streaming(rt.provider)
    t.after(() => s.stop())
    await tick(s)
    ;(s as unknown as { _captureMs: number })._captureMs = DENSE_CAPTURE_MAX_MS + 1
    rt.at.x += 0.16
    await tick(s)
    assert.equal(uploads.length, taken)
    // The next frame at the standard spacing is quick, and so is the average again.
    rt.at.x += 0.15
    await tick(s)
    assert.equal(uploads.length, taken + 1)
    rt.at.x += 0.16
    await tick(s)
    assert.equal(uploads.length, taken + 2)
  }
})

test('a walk of 25 minutes at the fastest rate stays within the 2000 frames the server takes of a session', () => {
  const dense = DENSE_KEYFRAMES_PER_SESSION * DENSE_KEYFRAME_CADENCE.minIntervalMs
  assert.ok(DENSE_KEYFRAMES_PER_SESSION + (25 * 60_000 - dense) / 1200 <= 2000)
})

test(`after ${DENSE_KEYFRAMES_PER_SESSION} keyframes a session goes back to the standard spacing`, async (t) => {
  const rt = encodingRuntime()
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  ;(s as unknown as { _index: number })._index = DENSE_KEYFRAMES_PER_SESSION
  rt.at.x += 0.16
  await tick(s)
  assert.equal(uploads.length, 1)
  rt.at.x += 0.15
  await tick(s)
  assert.equal(uploads.length, 2)
})

test('the poll keeps up with it, and a given option wins over the dense cadence', async (t) => {
  const real = globalThis.setInterval
  const polls: number[] = []
  globalThis.setInterval = ((handler: () => void, ms: number) => {
    polls.push(ms)
    return real(handler, 3_600_000)
  }) as typeof setInterval
  t.after(() => { globalThis.setInterval = real })
  for (const provider of [encodingRuntime().provider, webRuntime().provider]) {
    const s = new KeyframeStreamer(provider)
    await s.start()
    await s.stop()
  }
  assert.deepEqual(polls, [DENSE_KEYFRAME_CADENCE.pollIntervalMs, DENSE_KEYFRAME_CADENCE.pollIntervalMs])

  const rt = encodingRuntime()
  const s = await streaming(rt.provider, { minDistanceM: 1 })
  t.after(() => s.stop())
  await tick(s)
  rt.at.x += 0.5
  await tick(s)
  assert.equal(uploads.length, 1)
})

// ─── The native provider ───────────────────────────────────────────────────

/** A fake iOS plugin that announces the keyframe encoder, and answers it as ScanARPlugin.swift does. */
function iosPlugin() {
  const plugin = fakePlugin()
  const ios = plugin.capabilities
  plugin.capabilities = async () => ({ ...(await ios()), keyframeJpeg: true })
  plugin.nextFrame = async (): Promise<NativeFrame> => ({
    ...fakeJpegFrame(),
    width: 960,
    height: 1280,
    sourceWidth: 1440,
    sourceHeight: 1920,
    intrinsics: { fx: 965, fy: 966, cx: 481, cy: 639 },
    exposure: { durationS: 0.004, iso: 640, locked: true, whiteBalanceLocked: true },
    motionBlurPx: 1.25,
  })
  return plugin
}

test('captureKeyframe asks the plugin for the upload size and hands its JPEG on without decoding it', async () => {
  const plugin = iosPlugin()
  const provider = new NativeARProvider(providerOptions(plugin, { decodeJpeg: async () => assert.fail('no decode') }))
  assert.equal(provider.captureKeyframe, undefined, 'not before the session runs')
  await provider.start(fakeCanvas())
  const frame = await provider.captureKeyframe!({ maxLongEdgePx: 1280, quality: 0.8 })
  assert.deepEqual(plugin.captureOptions, [{ depth: false, maxLongEdge: 1280, jpegQuality: 0.8 }])
  assert.deepEqual(frame.jpeg, new Uint8Array([0xff, 0xd8, 0xff]))
  assert.deepEqual([frame.width, frame.height, frame.sourceWidth, frame.sourceHeight], [960, 1280, 1440, 1920])
  assert.deepEqual(frame.intrinsics, { fx: 965, fy: 966, cx: 481, cy: 639, width: 960, height: 1280 })
  assert.deepEqual(frame.exposure, { durationS: 0.004, iso: 640, locked: true, whiteBalanceLocked: true })
  assert.equal(frame.motionBlurPx, 1.25)
  assert.deepEqual(frame.pose.position, { x: 0, y: 1.5, z: 0 })
  assert.equal(frame.epoch, 0)
  provider.stop()
  await settle()
  assert.equal(provider.captureKeyframe, undefined)
})

test('a keyframe is refused with ARKit\'s reason once ARKit has failed the session, while the provider is still stopping', async () => {
  const plugin = iosPlugin()
  // The plugin answers stop() only when the test lets it, so the provider still holds its session meanwhile.
  let release: () => void = () => undefined
  const stopped = new Promise<void>((done) => { release = done })
  const stop = plugin.stop.bind(plugin)
  plugin.stop = async () => {
    await stopped
    return stop()
  }
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  const capture = provider.captureKeyframe
  assert.ok(capture, 'offered while the session runs')
  plugin.emit('failed', { code: 102, domain: 'com.apple.arkit.error', message: 'A sensor failed.' })
  await assert.rejects(capture({ maxLongEdgePx: 1280, quality: 0.8 }), /AR stopped: A sensor failed\./)
  assert.deepEqual(plugin.captureOptions, [], 'nothing is asked of a session that failed')
  release()
  await settle()
  assert.equal(provider.captureKeyframe, undefined, 'and none is offered once the provider has stopped')
})

test('a keyframe in flight does not refuse the shutter, and a plugin without the encoder keeps the old path', async () => {
  const plugin = iosPlugin()
  const answer = plugin.nextFrame
  let release: () => void = () => undefined
  const held = new Promise<void>((done) => { release = done })
  plugin.nextFrame = async () => {
    await held
    return answer()
  }
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  const keyframe = provider.captureKeyframe!({ maxLongEdgePx: 1280, quality: 0.8 })
  await assert.rejects(provider.captureKeyframe!({ maxLongEdgePx: 1280, quality: 0.8 }), /already pending/)
  const shot = provider.captureFrame()
  release()
  await Promise.all([keyframe, shot])
  assert.deepEqual(plugin.captureOptions[1], { depth: false }, "the shutter's frame is asked for whole")

  const android = fakePlugin()
  const old = new NativeARProvider(providerOptions(android))
  await old.start(fakeCanvas())
  assert.equal(old.captureKeyframe, undefined)
})

test('what the plugin says of a frame is kept only where it reads as what it is', () => {
  const lens = { fx: 965, fy: 966, cx: 481, cy: 639 }
  assert.deepEqual(intrinsicsFromNative(lens, 960, 1280), { ...lens, width: 960, height: 1280 })
  for (const bad of [undefined, {}, { ...lens, fx: 0 }, { ...lens, fy: Number.NaN }, { ...lens, cx: 961 }, { ...lens, cy: -1 }]) {
    assert.equal(intrinsicsFromNative(bad, 960, 1280), undefined)
  }
  assert.deepEqual(exposureFromNative({ durationS: 0.004, iso: 'high', offsetEv: -0.5, locked: 1 }), { durationS: 0.004, offsetEv: -0.5 })
  assert.equal(exposureFromNative({ iso: 100 }), undefined)
  assert.equal(motionBlurFromNative(0), 0)
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '2', undefined]) assert.equal(motionBlurFromNative(bad), undefined)
})

// ─── The Swift plugin ──────────────────────────────────────────────────────

const swift = read('mobile/ios/App/App/ScanARPlugin.swift')
/** One method's body, to the closing brace the source indents by four spaces. */
function body(declaration: string): string {
  const from = swift.indexOf(declaration)
  assert.notEqual(from, -1, `ScanARPlugin.swift declares ${declaration}`)
  return swift.slice(from, swift.indexOf('\n    }\n', from))
}

test('the iOS plugin announces the keyframe encoder and sends the fields the page reads', () => {
  assert.match(swift, /"keyframeJpeg": supported/)
  const capture = body('@objc func captureFrame(')
  for (const key of ['maxLongEdge', 'jpegQuality']) assert.ok(capture.includes(`"${key}"`), `reads ${key}`)
  for (const key of ['width', 'height', 'sourceWidth', 'sourceHeight', 'intrinsics', 'exposure', 'motionBlurPx', 'jpegBase64']) {
    assert.ok(capture.includes(`"${key}"`), `sends ${key}`)
  }
  const exposure = body('private func exposure(')
  for (const key of ['durationS', 'iso', 'offsetEv', 'locked', 'whiteBalanceLocked']) assert.ok(exposure.includes(`"${key}"`), `sends ${key}`)
  // One resize and one encode, rounded as the page rounds (fitLongEdge).
  assert.equal([...swift.matchAll(/jpegData\(/g)].length, 1)
})

test('exposure and white balance go back to automatic on stop, on an error and on an interruption', () => {
  for (const declaration of ['private func tearDown()', 'public func session(_ session: ARSession, didFailWithError', 'public func sessionWasInterrupted(']) {
    assert.match(body(declaration), /unlockCamera\(\)/, declaration)
  }
  assert.match(body('private func unlockCamera()'), /continuousAutoExposure[\s\S]*continuousAutoWhiteBalance/)
  assert.match(swift, /lockedShutter: Double = 1\.0 \/ 250\.0/)
})

test('a less blurred image from a lost coordinate frame cannot replace the next native view', async (t) => {
  const rt = encodingRuntime([5, 8, 9])
  const capture = rt.provider.captureKeyframe!
  let epoch = 0
  rt.provider.captureKeyframe = async request => ({ ...await capture(request), epoch })
  const s = await streaming(rt.provider)
  t.after(() => s.stop())
  await tick(s)
  epoch++
  for (let i = 0; i < MOTION_BLUR_TRIES; i++) await tick(s)
  assert.deepEqual(uploads.map(u => u.meta['epoch']), [1])
  assert.equal(uploads[0]!.meta['motionBlurPx'], 8)
})
