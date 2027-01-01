/**
 * Depth in streamed keyframes, the phone's half: the opt-in is off by default and changes nothing; where it is on and
 * the device reports depth, the native provider asks for it in the same captureFrame as the JPEG; the map is sent as
 * little-endian uint16 millimetres, deflated or as it is; the intrinsics are the portrait projection's. The server's
 * half is tests/unit/server/keyframe_depth.test.ts, whose `inflateDepth` reads back here what the phone wrote.
 *
 * The plugin is the fake one (./support/fake-scan-ar.ts). NOTHING HERE HAS RUN ON A DEVICE.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-keyframe-depth.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { NativeARProvider } from '../../../src/ar/native.ts'
import { intrinsicsFromProjection, intrinsicsProblem } from '../../../src/ar/fiducial/tag-pose.ts'
import type { ARProvider, CaptureRequest, RawDepth, RawFrame } from '../../../src/ar/provider.ts'
import type { NativeFrame } from '../../../src/ar/native-bridge.ts'
import { deflateDepth, depthToMillimetreBytes, encodeKeyframeDepth } from '../../../src/capture/keyframe-depth.ts'
import { KEYFRAME_DEPTH_ENABLED, keyframeDepthWanted } from '../../../src/capture/keyframe-depth-feature.ts'
import { KeyframeStreamer, type KeyframeStreamerOptions, type StreamerStatus } from '../../../src/capture/keyframes.ts'
import type { KeyframeDepthMeta } from '../../../src/shared/keyframe-depth.ts'
import { inflateDepth } from '../../../server/keyframe_depth.ts'
import { IDENTITY, fakeCanvas, fakeJpegFrame, fakePlugin, providerOptions } from './support/fake-scan-ar.ts'

console.log = () => undefined
console.warn = () => undefined

/** A column-major projection of a pinhole (fx, fy, cx, cy) over a width x height image, written from the OpenGL matrix. */
function projectionFor(fx: number, fy: number, cx: number, cy: number, width: number, height: number): number[] {
  return [
    (2 * fx) / width, 0, 0, 0,
    0, (2 * fy) / height, 0, 0,
    1 - (2 * cx) / width, (2 * cy) / height - 1, -1.0002, -1,
    0, 0, -0.02, 0,
  ]
}

/** The samples of a stored part, read back the way the server inflates it. */
async function samples(bytes: Uint8Array, meta: Pick<KeyframeDepthMeta, 'encoding' | 'width' | 'height'>): Promise<number[]> {
  const raw = await inflateDepth(bytes, meta.encoding, meta.width * meta.height * 2)
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  return Array.from({ length: raw.byteLength / 2 }, (_, i) => view.getUint16(i * 2, true))
}

const blobBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())

// ── Encoding ─────────────────────────────────────────────────────────────────────────────────────

test('metres become little-endian millimetres, and what was not measured is 0, never a clamped distance', () => {
  const bytes = depthToMillimetreBytes([1.234, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 65.535, 65.6, 0.0004])
  const view = new DataView(bytes.buffer)
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => view.getUint16(i * 2, true)), [1234, 0, 0, 0, 0, 65535, 0, 0])
  assert.deepEqual([bytes[0], bytes[1]], [1234 & 0xff, 1234 >> 8], 'low byte first')
})

/** A depth map of a floor falling away, with a column of holes. */
function ramp(width: number, height: number): RawDepth {
  const meters = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) meters[y * width + x] = x === 3 ? 0 : (500 + y * 7 + x) / 1000
  }
  return {
    width,
    height,
    meters,
    intrinsics: { fx: 1500, fy: 1500, cx: 700, cy: 980, width: 1440, height: 1920 },
    registration: 'color-frame',
    source: 'arkit',
  }
}

test('a depth map comes back sample for sample from a deflated part, which is smaller than its grid', async () => {
  const depth = ramp(192, 256)
  const encoded = await encodeKeyframeDepth(depth, { width: 960, height: 1280 })
  assert.equal(encoded.meta.encoding, 'deflate')
  const bytes = await blobBytes(encoded.blob)
  assert.ok(bytes.byteLength < 192 * 256 * 2, `${bytes.byteLength} bytes`)
  assert.deepEqual(await samples(bytes, encoded.meta), Array.from(depth.meters, (m) => Math.round(m * 1000)))
  assert.deepEqual(
    { ...encoded.meta, intrinsics: undefined },
    { schema: 1, width: 192, height: 256, unit: 'millimetre', type: 'uint16le', encoding: 'deflate', invalid: 0, intrinsics: undefined, registration: 'color-frame', source: 'arkit' },
  )
  // The intrinsics are the uploaded JPEG's: the frame was 1440 x 1920 and is sent at two thirds of that.
  assert.deepEqual(encoded.meta.intrinsics, { fx: 1000, fy: 1000, cx: 700 * (2 / 3), cy: 980 * (2 / 3), width: 960, height: 1280 })
})

test('with no CompressionStream, or one that throws, the part is sent raw and still reads back', async () => {
  const depth = ramp(16, 12)
  const throwing = class {
    constructor() {
      throw new TypeError('unsupported format')
    }
  } as unknown as typeof CompressionStream
  for (const compressor of [null, throwing]) {
    const encoded = await encodeKeyframeDepth(depth, { width: 1440, height: 1920 }, compressor)
    assert.equal(encoded.meta.encoding, 'raw')
    const bytes = await blobBytes(encoded.blob)
    assert.equal(bytes.byteLength, 16 * 12 * 2)
    assert.deepEqual(await samples(bytes, encoded.meta), Array.from(depth.meters, (m) => Math.round(m * 1000)))
  }
})

test('a deflate that would be no smaller than the samples is not used', async () => {
  const raw = depthToMillimetreBytes([1.5, 2.5])
  assert.deepEqual(await deflateDepth(raw), { bytes: raw, encoding: 'raw' })
})

test('a map whose samples do not fill its grid, or whose grid is too large, is not encoded', async () => {
  const image = { width: 1440, height: 1920 }
  await assert.rejects(encodeKeyframeDepth({ ...ramp(4, 4), meters: new Float32Array(15) }, image))
  await assert.rejects(encodeKeyframeDepth({ ...ramp(4, 4), width: 8192, height: 1, meters: new Float32Array(8192) }, image))
})

// ── Intrinsics and orientation ───────────────────────────────────────────────────────────────────

test('intrinsics read from a portrait projection land a 3D point on the pixel three.js projects it to', () => {
  // Portrait, as both plugins' JPEG and projection are: taller than wide, with an off-centre principal point.
  const width = 1440
  const height = 1920
  const projection = projectionFor(1500, 1500, 700, 980, width, height)
  const intrinsics = intrinsicsFromProjection(projection, { width, height })
  assert.equal(intrinsicsProblem(intrinsics), null)
  for (const [key, value] of Object.entries({ fx: 1500, fy: 1500, cx: 700, cy: 980, width, height })) {
    assert.ok(Math.abs(intrinsics[key as keyof typeof intrinsics] - value) < 1e-9, `${key} ${intrinsics[key as keyof typeof intrinsics]}`)
  }
  const matrix = new THREE.Matrix4().fromArray(projection)
  for (const point of [new THREE.Vector3(0.4, 0.7, -2), new THREE.Vector3(-0.8, -0.3, -1.5)]) {
    const ndc = point.clone().applyMatrix4(matrix)
    // Normalised device coordinates to image pixels, v down.
    const u = ((ndc.x + 1) / 2) * width
    const v = ((1 - ndc.y) / 2) * height
    const d = -point.z
    assert.ok(Math.abs(u - (intrinsics.fx * point.x / d + intrinsics.cx)) < 1e-6, 'u')
    assert.ok(Math.abs(v - (intrinsics.fy * -point.y / d + intrinsics.cy)) < 1e-6, 'v')
  }
})

// ── The native provider ──────────────────────────────────────────────────────────────────────────

function float32Base64(values: number[]): string {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => bytes.writeFloatLE(value, i * 4))
  return bytes.toString('base64')
}

/** A 6 x 8 portrait frame with a depth map of `dw` x `dh`, as a plugin answers captureFrame({ depth: true }). */
function depthFrame(dw = 3, dh = 4, meters = Array.from({ length: dw * dh }, (_, i) => 1 + i / 4)): NativeFrame {
  return {
    ...fakeJpegFrame(),
    width: 6,
    height: 8,
    projection: projectionFor(7, 7, 3, 4, 6, 8),
    depth: { width: dw, height: dh, metersBase64: float32Base64(meters) },
  }
}

/** An uncropped 12 x 16 portrait sensor image resized to a 6 x 8 JPEG. */
function alignedFrame(): NativeFrame {
  const frame = depthFrame()
  frame.sourceWidth = 12
  frame.sourceHeight = 16
  frame.quarterTurns = 1
  frame.intrinsics = { fx: 7, fy: 7, cx: 3, cy: 4 }
  frame.depth!.alignment = {
    fullFrame: true, sensorWidth: 16, sensorHeight: 12, timestamp: frame.timestamp, quarterTurns: 1,
  }
  return frame
}

async function native(options: { depth?: boolean; deviceDepth?: boolean; engine?: 'arkit' | 'arcore'; keyframeJpeg?: boolean; frame?: NativeFrame } = {}) {
  const plugin = fakePlugin()
  const engine = options.engine ?? 'arkit'
  plugin.capabilities = async () => ({ platform: engine === 'arkit' ? 'ios' : 'android', engine, supported: true, depth: options.deviceDepth ?? true, keyframeJpeg: options.keyframeJpeg })
  // As both plugins answer: depth is in the reply only when the call asked for it.
  plugin.nextFrame = async () => {
    const frame = options.frame ?? depthFrame()
    if (plugin.captureOptions.at(-1)?.depth) return frame
    const { depth: _depth, ...colour } = frame
    return colour
  }
  const provider = new NativeARProvider(providerOptions(plugin, options.depth === undefined ? {} : { depth: options.depth }))
  await provider.start(fakeCanvas())
  return { plugin, provider }
}

test('depth is off by default: a device that has it starts without it, and no capture asks for it', async () => {
  assert.equal(KEYFRAME_DEPTH_ENABLED, false, 'only a build with VITE_ENABLE_KEYFRAME_DEPTH=true turns it on')
  const { plugin, provider } = await native()
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }])
  const frame = await provider.captureFrame(1000, { depth: true })
  assert.deepEqual(plugin.captureOptions, [{ depth: false }])
  assert.equal('depth' in frame, false)
})

test('a build that sends depth sends an iPhone\'s and not ARCore\'s, unless a session is asked for it by name', () => {
  assert.equal(keyframeDepthWanted(undefined, 'arkit', true), true)
  assert.equal(keyframeDepthWanted(undefined, 'arcore', true), false, 'the server can place none of it')
  assert.equal(keyframeDepthWanted(undefined, 'arkit', false), false)
  assert.equal(keyframeDepthWanted(true, 'arcore', false), true)
  assert.equal(keyframeDepthWanted(false, 'arkit', true), false)
})

test('turned on, the session starts with depth and one captureFrame returns the JPEG and its depth together', async () => {
  const { plugin, provider } = await native({ depth: true, frame: alignedFrame() })
  assert.deepEqual(plugin.startOptions, [{ depth: true, hitGrid: 20 }])
  const frame = await provider.captureFrame(1000, { depth: true })
  assert.equal(plugin.captures, 1, 'one call: the depth is of the frame the JPEG is')
  assert.deepEqual(plugin.captureOptions, [{ depth: true }])
  assert.equal(frame.depth?.width, 3)
  assert.equal(frame.depth?.height, 4)
  assert.deepEqual(Array.from(frame.depth!.meters), Array.from({ length: 12 }, (_, i) => 1 + i / 4))
  assert.deepEqual(frame.depth?.intrinsics, { fx: 7, fy: 7, cx: 3, cy: 4, width: 6, height: 8 })
  assert.equal(frame.depth?.registration, 'color-frame')
  assert.equal(frame.depth?.source, 'arkit')
})

test('a capture that does not ask for depth (a detection capture, say) does not pay for it', async () => {
  const { plugin, provider } = await native({ depth: true })
  const frame = await provider.captureFrame()
  assert.deepEqual(plugin.captureOptions, [{ depth: false }])
  assert.equal(frame.depth, undefined)
})

test('a device that reports no depth keeps its native session: depth is neither started nor asked for', async () => {
  const { plugin, provider } = await native({ depth: true, deviceDepth: false })
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }])
  assert.equal(provider.activeRuntime(), 'native')
  await provider.captureFrame(1000, { depth: true })
  assert.deepEqual(plugin.captureOptions, [{ depth: false }])
})

/**
 * An Android plugin before the camera is granted: its depth probe needs the camera, so capabilities() reports no depth
 * until `answer` has been given. After that it reports what the phone has. Records each permission call it gets.
 */
function androidBeforeGrant(
  answer: 'granted' | 'denied' | 'prompt-with-rationale' | 'fails',
  { initially = 'prompt', installed = true }: { initially?: string; installed?: boolean } = {},
) {
  const plugin = fakePlugin()
  let camera: string = initially
  const calls: string[] = []
  plugin.capabilities = async () => ({
    platform: 'android',
    engine: 'arcore',
    supported: installed,
    depth: installed && camera === 'granted',
  })
  Object.assign(plugin, {
    async checkPermissions() {
      calls.push('check')
      return { camera }
    },
    async requestPermissions(options: { permissions: string[] }) {
      calls.push(`request ${options.permissions.join(',')}`)
      if (answer === 'fails') throw new Error('the bridge has no such method')
      camera = answer
      return { camera }
    },
  })
  return { plugin, calls }
}

test('on Android, depth wanted before the first camera grant: the camera is asked for first, then the session starts with depth', async () => {
  const { plugin, calls } = androidBeforeGrant('granted')
  const provider = new NativeARProvider(providerOptions(plugin, { depth: true }))
  await provider.start(fakeCanvas())
  assert.deepEqual(calls, ['check', 'request camera'])
  assert.deepEqual(plugin.startOptions, [{ depth: true, hitGrid: 10 }])
})

for (const refusal of ['denied', 'prompt-with-rationale'] as const) {
  test(`a camera refused there (${refusal}) ends the start with the plugin's own words, without asking a second time`, async () => {
    // Capacitor reports a first refusal as 'prompt-with-rationale'. start() would ask again for that, so it is a refusal here.
    const { plugin, calls } = androidBeforeGrant(refusal)
    // The app's provider has the web runtime behind it. It is not tried: its getUserMedia would ask a second time too.
    let fallbackBuilt = 0
    const fallback = async () => {
      fallbackBuilt += 1
      throw new Error('the web runtime was started')
    }
    const provider = new NativeARProvider(providerOptions(plugin, { depth: true, fallback }))
    await assert.rejects(provider.start(fakeCanvas()), /Camera permission was not granted, so AR cannot start\./)
    assert.deepEqual(calls, ['check', 'request camera'])
    assert.equal(plugin.started, 0)
    assert.equal(fallbackBuilt, 0)
  })
}

test("those words are the Android plugin's own, so both refusals read the same", () => {
  const java = readFileSync(
    new URL('../../../mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java', import.meta.url),
    'utf8',
  )
  assert.ok(java.includes('call.reject("Camera permission was not granted, so AR cannot start.")'))
})

test('a camera Capacitor has down as denied is asked for too: a prompt dismissed with Back leaves that record', async () => {
  const dismissed = androidBeforeGrant('granted', { initially: 'denied' })
  await new NativeARProvider(providerOptions(dismissed.plugin, { depth: true })).start(fakeCanvas())
  assert.deepEqual(dismissed.calls, ['check', 'request camera'])
  assert.deepEqual(dismissed.plugin.startOptions, [{ depth: true, hitGrid: 10 }])

  // Refused for good: Android answers at once, without a dialog. The start ends as start() would have ended it.
  const forGood = androidBeforeGrant('denied', { initially: 'denied' })
  const provider = new NativeARProvider(providerOptions(forGood.plugin, { depth: true }))
  await assert.rejects(provider.start(fakeCanvas()), /Camera permission was not granted, so AR cannot start\./)
  assert.equal(forGood.plugin.started, 0)
})

test('a request that fails leaves the start as it was: start() asks for the camera, without depth', async () => {
  const { plugin, calls } = androidBeforeGrant('fails')
  const provider = new NativeARProvider(providerOptions(plugin, { depth: true }))
  await provider.start(fakeCanvas())
  assert.deepEqual(calls, ['check', 'request camera'])
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 10 }])
})

test('nobody is asked for the camera early: not with depth off, a camera already granted, ARCore not installed, nor on iOS', async () => {
  const off = androidBeforeGrant('granted')
  await new NativeARProvider(providerOptions(off.plugin, { depth: false })).start(fakeCanvas())
  assert.deepEqual(off.calls, [])
  assert.deepEqual(off.plugin.startOptions, [{ depth: false, hitGrid: 10 }])

  const granted = androidBeforeGrant('granted', { initially: 'granted' })
  await new NativeARProvider(providerOptions(granted.plugin, { depth: true })).start(fakeCanvas())
  assert.deepEqual(granted.calls, [], 'depth already reads true')
  assert.deepEqual(granted.plugin.startOptions, [{ depth: true, hitGrid: 10 }])

  const notInstalled = androidBeforeGrant('granted', { installed: false })
  await new NativeARProvider(providerOptions(notInstalled.plugin, { depth: true })).start(fakeCanvas())
  assert.deepEqual(notInstalled.calls, [], 'start() installs ARCore before it asks for the camera')

  // A plugin with Capacitor's permission methods that answers as ARKit: ARKit asks for the camera itself.
  const ios = androidBeforeGrant('granted')
  ios.plugin.capabilities = async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false })
  await new NativeARProvider(providerOptions(ios.plugin, { depth: true })).start(fakeCanvas())
  assert.deepEqual(ios.calls, [], 'ARKit asks for the camera itself')
  assert.deepEqual(ios.plugin.startOptions, [{ depth: false, hitGrid: 20 }])
})

test('registration is not claimed for ARCore, nor for a depth grid of another shape than the frame', async () => {
  const arcore = await native({ depth: true, engine: 'arcore' })
  const fromArcore = await arcore.provider.captureFrame(1000, { depth: true })
  assert.equal(fromArcore.depth?.registration, 'unverified')
  assert.equal(fromArcore.depth?.source, 'arcore')
  const wide = await native({ depth: true, frame: depthFrame(16, 9) })
  assert.equal((await wide.provider.captureFrame(1000, { depth: true })).depth?.registration, 'unverified')
})

test('ARKit registration needs evidence from the same uncropped camera frame and the same quarter turn', async () => {
  const bad: Array<(frame: NativeFrame) => void> = [
    f => { f.depth!.alignment!.timestamp += .0001 },
    f => { f.depth!.alignment!.timestamp = f.timestamp = NaN },
    f => { f.depth!.alignment!.quarterTurns = 3 },
    f => { f.depth!.alignment!.quarterTurns = f.quarterTurns = 0 },
    f => { f.depth!.alignment!.fullFrame = false },
    f => { f.depth!.alignment!.sensorHeight = 15 },
    f => { f.sourceWidth = 11 },
    f => { f.intrinsics!.fx = 8 },
    f => { f.intrinsics!.cy = 3 },
    f => { delete f.intrinsics },
    f => { delete f.depth!.alignment },
    f => { f.depth!.alignment!.confidenceBase64 = Buffer.alloc(12).toString('base64') },
    f => { f.depth!.alignment!.confidenceBase64 = Buffer.alloc(11).toString('base64') },
    f => { f.depth!.alignment!.confidenceBase64 = Buffer.alloc(12, 3).toString('base64') },
  ]
  for (const alter of bad) {
    const frame = alignedFrame()
    alter(frame)
    const { provider } = await native({ depth: true, frame, keyframeJpeg: true })
    const raw = await provider.captureFrame(1000, {depth:true})
    assert.equal(raw.depth, undefined, String(alter))
    assert.equal(raw.pixels.length, 6*8*4)
    const encoded = await provider.captureKeyframe!({depth:true, maxLongEdgePx:8, quality:.8})
    assert.equal(encoded.depth, undefined, String(alter))
    assert.ok(encoded.jpeg.length)
  }
})

test('legacy ARKit and unverified ARCore images cannot establish a registered colour map', async () => {
  for (const engine of ['arkit','arcore'] as const) {
    const frame=engine==='arkit' ? depthFrame() : alignedFrame()
    const {provider}=await native({depth:true,frame,engine})
    assert.equal((await provider.captureFrame(1000,{depth:true})).depth?.registration,'unverified')
    assert.equal(await provider.captureDepth(),null)
  }
})

test('the turn applies equally to depth and confidence. Low-confidence pixels become holes before encoding', async () => {
  for (const turns of [0,1,2,3]) {
    const frame=alignedFrame()
    const depth=frame.depth!
    const grid=depth.alignment!
    frame.quarterTurns=grid.quarterTurns=turns
    if (turns%2===0) {
      frame.width=8; frame.height=6; frame.sourceWidth=16; frame.sourceHeight=12
      frame.intrinsics={fx:7,fy:7,cx:4,cy:3}
      frame.projection=projectionFor(7,7,4,3,8,6)
      depth.width=4; depth.height=3
    }
    grid.confidenceBase64=Buffer.from([0,1,2,0,1,2,1,2,1,2,1,2]).toString('base64')
    const {provider}=await native({depth:true,frame,keyframeJpeg:true})
    const encoded=await provider.captureKeyframe!({depth:true,maxLongEdgePx:8,quality:.8})
    assert.equal(encoded.depth?.registration,'color-frame')
    assert.deepEqual(Array.from(encoded.depth!.meters.slice(0,5)),[0,1.25,1.5,0,2])
    assert.equal((await provider.captureDepth())!.meters[3],0)
    const wire=await encodeKeyframeDepth(encoded.depth!,{width:frame.width,height:frame.height})
    assert.ok(!JSON.stringify(wire.meta).includes('confidence'))
  }
})

test('the native camera snapshots ARFrame evidence before dispatch and turns confidence with the depth grid',()=>{
  const swift=readFileSync(new URL('../../../mobile/ios/App/App/ScanARPlugin.swift',import.meta.url),'utf8')
  const capture=swift.slice(swift.indexOf('@objc func captureFrame('),swift.indexOf('    private func displayDepth('))
  assert.match(capture,/wantDepth && self.depthRequested \? frame.sceneDepth : nil/)
  assert.match(capture,/sceneDepth\?\.confidenceMap[\s\S]*let depthTimestamp = frame.timestamp[\s\S]*self.encodeQueue.async/)
  const payload=swift.slice(swift.indexOf('    private func displayDepth('),swift.indexOf('    /// A raycast from a normalised point'))
  assert.equal(payload.split('turn.index(ofColumn: column, row: row, width: width, height: height)').length,3)
  assert.match(payload,/CVPixelBufferGetWidth\(confidence\) == width, CVPixelBufferGetHeight\(confidence\) == height/)
  assert.match(payload,/"alignment": match/)
})

test('a depth payload of the wrong size, or a projection that cannot be read, costs the depth and never the frame', async () => {
  // The frame is 6 x 8. In turn: too few samples; not 16 numbers; no focal terms; a principal point that is not a
  // number; the projection of an 8 x 6 landscape image; a principal point off the image.
  const nanCentre = projectionFor(7, 7, 3, 4, 6, 8)
  nanCentre[8] = Number.NaN
  const frames = [
    depthFrame(3, 4, [1, 2]),
    { ...depthFrame(), projection: [1, 2, 3] },
    { ...depthFrame(), projection: IDENTITY.map(() => 0) },
    { ...depthFrame(), projection: nanCentre },
    { ...depthFrame(), projection: projectionFor(7, 7, 4, 3, 8, 6) },
    { ...depthFrame(), projection: projectionFor(7, 7, 9, 4, 6, 8) },
  ]
  for (const bad of frames) {
    const { provider } = await native({ depth: true, frame: bad })
    const frame = await provider.captureFrame(1000, { depth: true })
    assert.equal(frame.pixels.length, 6 * 8 * 4)
    assert.equal(frame.depth, undefined)
  }
})

// ── The upload ───────────────────────────────────────────────────────────────────────────────────

;(globalThis as { ImageData?: unknown }).ImageData = class {}
;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })
;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
  getContext() {
    return { drawImage(): void {} }
  }
  async convertToBlob() {
    return new Blob(['jpeg'], { type: 'image/jpeg' })
  }
}

const uploads: FormData[] = []
/** Statuses the next keyframe uploads are answered with. 200 once they run out. */
const answers: number[] = []
;(globalThis as { fetch?: unknown }).fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url === '/sessions') return new Response(JSON.stringify({ sessionId: 'sess-1' }), { status: 200 })
  if (!url.endsWith('/keyframes')) return new Response('{}', { status: 200 })
  uploads.push(init!.body as FormData)
  return new Response('{}', { status: answers.shift() ?? 200 })
}

/** Streams exactly one keyframe (the pose never moves) and returns how captureFrame was called. */
async function streamOne(
  frame: RawFrame,
  options: KeyframeStreamerOptions,
  expectedUploads = 1,
  onStatus?: (status: StreamerStatus) => void,
  onView?: KeyframeStreamer['onAcceptedView'],
  target?: KeyframeStreamer['coverageTarget'],
): Promise<unknown[][]> {
  uploads.length = 0
  const calls: unknown[][] = []
  const provider = {
    isTracking: () => true,
    trackingStatus: () => 'NORMAL',
    getPose: () => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    getCameraFovY: () => 60,
    getCameraAspect: () => 0.75,
    captureFrame: async (...args: [number?, CaptureRequest?]) => {
      calls.push(args)
      return frame
    },
  } as unknown as ARProvider
  // The streamer's `document`, only while it runs: the native provider above reads a missing document as "no page".
  const globals = globalThis as { document?: unknown }
  globals.document = { visibilityState: 'visible', addEventListener(): void {} }
  try {
    const streamer = new KeyframeStreamer(provider, { pollIntervalMs: 5, minIntervalMs: 0, ...options })
    streamer.onStatus = onStatus ?? null
    streamer.onAcceptedView = onView ?? null
    if (target) streamer.coverageTarget = target
    await streamer.start()
    // Longer than the back-off before a third attempt (500 ms and 1 s), which one test waits through.
    const deadline = Date.now() + 5000
    while (uploads.length < expectedUploads && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    await streamer.stop()
  } finally {
    delete globals.document
  }
  assert.equal(uploads.length, expectedUploads)
  return calls
}

function frameWith(depth?: RawDepth): RawFrame {
  return {
    pixels: new Uint8ClampedArray(4),
    width: 1440,
    height: 1920,
    pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    timestamp: 12.5,
    ...(depth ? { depth } : {}),
  }
}

const fields = (form: FormData) => [...form.keys()]

test('by default the upload is what it was: captureFrame takes no arguments and the form is image and meta', async () => {
  const calls = await streamOne(frameWith(ramp(3, 4)), {})
  assert.deepEqual(calls, [[]])
  assert.deepEqual(fields(uploads[0]!), ['image', 'meta'])
  assert.deepEqual(Object.keys(JSON.parse(uploads[0]!.get('meta') as string)), ['index', 'timestamp', 'capturedAt', 'pose', 'epoch', 'intrinsics'])
})

test('turned on, the keyframe carries its depth as two extra fields, and meta is as it was', async () => {
  const calls = await streamOne(frameWith(ramp(3, 4)), { depth: true })
  assert.deepEqual(calls, [[undefined, { depth: true }]])
  const form = uploads[0]!
  assert.deepEqual(fields(form), ['image', 'meta', 'depth', 'depthMeta'])
  assert.deepEqual(Object.keys(JSON.parse(form.get('meta') as string)), ['index', 'timestamp', 'capturedAt', 'pose', 'epoch', 'intrinsics'])
  const meta = JSON.parse(form.get('depthMeta') as string) as KeyframeDepthMeta
  // 1440 x 1920 is uploaded at 960 x 1280, and the depth intrinsics name that grid, as meta.intrinsics does.
  assert.deepEqual([meta.intrinsics.width, meta.intrinsics.height], [960, 1280])
  const part = form.get('depth') as File
  assert.equal(part.name, 'kf-0.depth')
  assert.deepEqual(await samples(await blobBytes(part), meta), Array.from(ramp(3, 4).meters, (m) => Math.round(m * 1000)))
})

test('turned on, a frame with no depth, or with a map that cannot be encoded, is sent as a colour keyframe', async () => {
  await streamOne(frameWith(), { depth: true })
  assert.deepEqual(fields(uploads[0]!), ['image', 'meta'])
  await streamOne(frameWith({ ...ramp(3, 4), meters: new Float32Array(1) }), { depth: true })
  assert.deepEqual(fields(uploads[0]!), ['image', 'meta'])
})

test('a server that finds the request too large with its depth is sent the colour frame alone', async () => {
  answers.push(413)
  await streamOne(frameWith(ramp(3, 4)), { depth: true }, 2)
  assert.deepEqual(fields(uploads[0]!), ['image', 'meta', 'depth', 'depthMeta'])
  assert.deepEqual(fields(uploads[1]!), ['image', 'meta'])
})

test('a 413 on the last attempt still gets the colour frame sent: dropping depth is not a spent attempt', async () => {
  answers.push(500, 500, 413)
  let last: StreamerStatus | undefined
  await streamOne(frameWith(ramp(3, 4)), { depth: true }, 4, (status) => { last = status })
  assert.deepEqual(uploads.map(fields), [
    ['image', 'meta', 'depth', 'depthMeta'],
    ['image', 'meta', 'depth', 'depthMeta'],
    ['image', 'meta', 'depth', 'depthMeta'],
    ['image', 'meta'],
  ])
  assert.equal(last?.sent, 1)
  assert.equal(last?.failed, 0)
})

test('a local visibility grid follows the acknowledged depth part, never the wire or a JPEG-only retry', async () => {
  const observed: boolean[] = []
  for (const drop of [false, true]) {
    if (drop) answers.push(413)
    await streamOne(frameWith(ramp(48,64)), { depth: true }, drop ? 2 : 1, undefined,
      view => observed.push(!!view.coverageDepth))
    for (const body of uploads) assert.ok(!String(body.get('meta')).includes('coverageDepth'))
  }
  assert.deepEqual(observed, [true, false])
})

test('only a fresh guided photo keeps a local 5 × 5 crop through its depth acknowledgement', async () => {
  const observed: Array<number | undefined> = []
  for (const [run,epoch,since,drop] of [
    ['scan',0,0,false], ['other',0,0,false], ['scan',1,0,false], ['scan',0,5,false], ['scan',0,0,true],
  ] as const) {
    if (drop) answers.push(413)
    await streamOne(frameWith(ramp(48,64)), {depth:true, runId:() => 'scan'}, drop ? 2 : 1, undefined,
      view => observed.push(view.coverageDepth?.focus?.mm.length),
      () => ({run,epoch,since,point:{x:0,y:0,z:-1},label:'wall',planeId:'wall-a',key:'patch',need:'frame'}))
    for (const body of uploads) for (const field of ['meta','depthMeta']) {
      assert.doesNotMatch(String(body.get(field)), /focus|coverageDepth|wall-a/)
    }
  }
  assert.deepEqual(observed, [25,undefined,undefined,undefined,undefined])
})

test('a depth grid calibrated for another lens is omitted from the uploaded photo', async () => {
  const depth = ramp(48,64)
  await streamOne({...frameWith(depth), intrinsics:{...depth.intrinsics, cx:500}}, { depth:true })
  assert.deepEqual(fields(uploads[0]!), ['image', 'meta'])
})
