/**
 * The native AR provider (src/ar/native.ts) driven by a fake ScanAR plugin: the session
 * lifecycle, events into the ARProvider shapes, capture and hit tests, the verdicts, and the
 * fallback to the web runtime. No WebGL, no device, and no real timers.
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeARProvider, worldMapNameFor, type NativeSessionFailure } from '../../../src/ar/native.ts'
import type { ARProvider, RawFrame } from '../../../src/ar/provider.ts'
import type { NativeFrame, NativeHitSample } from '../../../src/ar/native-bridge.ts'
import type { FrameDiscontinuity } from '../../../src/ar/frame-epoch.ts'
import { startFailureVerdict } from '../../../src/ar/preflight.ts'
import { imagePointToViewportPoint, resolveDetections } from '../../../src/spatial/resolver.ts'
import type { RawDetection } from '../../../src/inference/prompt.ts'
import * as THREE from 'three'
import {
  FRAME_S,
  IDENTITY,
  LIDAR_PHONE_CAPABILITIES,
  ScriptedPhone,
  fakeCanvas,
  fakeJpegFrame,
  fakePlugin,
  fakeRenderer,
  lidarEvent,
  perspective,
  providerOptions as options,
  translation,
} from './support/fake-scan-ar.ts'

// The provider logs its tracking status when it changes (a device run reads that); not output of these tests.
console.log = () => undefined

test('start subscribes first, starts the native session, and places the canvas over the camera rect', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  const canvas = fakeCanvas()
  await provider.start(canvas)
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal(plugin.started, 1)
  assert.equal(plugin.listenerCount('pose'), 1)
  assert.equal(plugin.listenerCount('hits'), 1)
  assert.equal(canvas.classList.contains('ar-native-canvas'), true)
  assert.equal((canvas.style as unknown as Record<string, string>)['--ar-native-x'], '10px')
  assert.equal((canvas.style as unknown as Record<string, string>)['--ar-native-y'], '20px')
  assert.equal((canvas.style as unknown as Record<string, string>)['--ar-native-w'], '300px')
  assert.equal((canvas.style as unknown as Record<string, string>)['--ar-native-h'], '400px')
  assert.equal(provider.getCameraAspect(), 0.75)
  assert.equal(provider.nativeFailure(), null)
})

test('pose events feed the ARProvider getters: pose, tracking, field of view, and aspect', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  assert.equal(provider.isTracking(), false)
  assert.equal(provider.trackingStatus(), 'UNKNOWN')
  plugin.emit('pose', { timestamp: 1, transform: translation(1, 2, 3), projection: perspective(60, 0.75), tracking: 'normal' })
  assert.equal(provider.isTracking(), true)
  assert.deepEqual(provider.getPose().position, { x: 1, y: 2, z: 3 })
  assert.equal(provider.trackingStatus(), 'NORMAL')
  assert.ok(Math.abs(provider.getCameraFovY() - 60) < 1e-9)
  assert.ok(Math.abs(provider.getCameraAspect() - 0.75) < 1e-9)
})

test('a camera the native layer cannot open is told to the person as a camera that was refused, at once, and not as a tracker that has not locked on', async () => {
  // The refusal arrives as an `error` event after start() has resolved (iOS has no rejection for it, and Android's camera-in-use
  // case is the same), so the preflight verdicts were 'Starting AR…' and then 'AR cannot lock on yet' over a black camera.
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  const verdicts: Array<{ outcome: string; headline: string; routeToUpload?: boolean }> = []
  provider.onPreflightVerdict((verdict) => verdicts.push(verdict))
  await provider.start(fakeCanvas())
  const before = verdicts.length
  plugin.emit('error', { message: 'Camera access not authorized.' })
  assert.equal(verdicts.length, before + 1, 'the verdict is given when the error arrives, not after the first-pose timeout')
  const verdict = verdicts[verdicts.length - 1]!
  assert.equal(verdict.outcome, 'unavailable')
  assert.equal(verdict.headline, 'Camera access is blocked')
  assert.equal(verdict.routeToUpload, true)
  // A second error is not a second announcement, and a pose that comes after does not unsay the first (there will be none in practice).
  plugin.emit('error', { message: 'Camera access not authorized.' })
  assert.equal(verdicts.length, before + 1)
})

test('an error event after the first pose is only logged: the session was running', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  const verdicts: string[] = []
  provider.onPreflightVerdict((verdict) => verdicts.push(verdict.headline))
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 1, transform: translation(1, 2, 3), projection: perspective(60, 0.75), tracking: 'normal' })
  const before = verdicts.length
  plugin.emit('error', { message: 'Camera access not authorized.' })
  assert.equal(verdicts.length, before)
})

test('a malformed pose event is dropped, not believed', async () => {
  const plugin = fakePlugin()
  const warnings: unknown[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args)
  try {
    const provider = new NativeARProvider(options(plugin))
    await provider.start(fakeCanvas())
    plugin.emit('pose', { timestamp: 1, transform: [1, 2, 3], projection: IDENTITY, tracking: 'normal' })
    assert.equal(provider.isTracking(), false)
    assert.equal(warnings.length, 1)
  } finally {
    console.warn = warn
  }
})

test('a pose that steps further than a hand can between two frames is counted as a jump', async () => {
  // Frames 33 ms apart, the rate both plugins send poses at. The camera moved 5 cm a frame, so a smooth continuation puts the
  // third pose 10 cm from the first, and it is at 1 m: 0.90 m that nothing explains, which is what `lastJumpM` reports (the
  // unexplained part of the step, src/ar/frame-epoch.ts, and not the 0.95 m step itself).
  // This test used to emit its poses a second apart and expect the 0.95 m step: the flat 0.30 m per-event rule, which the
  // epoch tracker retired because it read a held-back bridge as the map moving. A step of 0.95 m in one second is a walk, and
  // wp-09b-native-provider.test.ts holds that case.
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const at = (n: number) => 1 + n * FRAME_S
  plugin.emit('pose', { timestamp: at(0), transform: translation(0, 0, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  plugin.emit('pose', { timestamp: at(1), transform: translation(0, 0, 0.05), projection: perspective(60, 0.75), tracking: 'normal' })
  assert.equal(provider.getTrackingDiagnostics().poseJumps, 0)
  plugin.emit('pose', { timestamp: at(2), transform: translation(0, 0, 1), projection: perspective(60, 0.75), tracking: 'normal' })
  const diagnostics = provider.getTrackingDiagnostics()
  assert.equal(diagnostics.poseJumps, 1)
  assert.ok(Math.abs(diagnostics.lastJumpM - 0.9) < 1e-9, `lastJumpM ${diagnostics.lastJumpM}`)
})

test('a turned iPad screen is not a jump, and a map that turns under a still camera still is', async () => {
  // Looking straight down, where a turn of the screen is a turn about the vertical: the pose's axes go round 90 degrees between two
  // frames and the sensor's stay.
  const down = (deg: number) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
    // Columns: right, up, back (straight up, since the camera looks down).
    return [c, 0, -s, 0, -s, 0, -c, 0, 0, 1, 0, 0, 0, 0, 0, 1]
  }
  const jumps = async (sensors: (number[] | undefined)[]) => {
    const plugin = fakePlugin()
    const provider = new NativeARProvider(options(plugin))
    await provider.start(fakeCanvas())
    ;[0, 0, 90].forEach((deg, n) => {
      const sensorRotation = sensors[n]
      plugin.emit('pose', {
        timestamp: 1 + n * FRAME_S, transform: down(deg), projection: perspective(60, 0.75), tracking: 'normal',
        ...(sensorRotation ? { sensorRotation } : {}),
      })
    })
    return provider.getTrackingDiagnostics().poseJumps
  }
  const still = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]
  const turned = [-0.5, 0.5, 0.5, 0.5]
  assert.equal(await jumps([still, still, still]), 0, 'only the screen turned')
  assert.equal(await jumps([still, still, turned]), 1, 'the world turned under the sensor')
  assert.equal(await jumps([undefined, undefined, undefined]), 1, 'with no sensor rotation the pose itself is watched')
  assert.equal(await jumps([still, still, [Number.NaN, 0, 0, 1]]), 1, 'and a rotation that does not read is not used')
})

test('featurePoints returns each point once, kept only inside the distance band', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 1, transform: IDENTITY, projection: perspective(60, 0.75), tracking: 'normal' })
  // (0,0,-2) is kept; (0,0,-0.01) is too close to the camera; (0,0,-20) is past the 12 m ceiling.
  plugin.emit('points', { timestamp: 1, points: [0, 0, -2, 0, 0, -0.01, 0, 0, -20, 1, 0, -3] })
  assert.deepEqual(provider.featurePoints(), [{ x: 0, y: 0, z: -2 }, { x: 1, y: 0, z: -3 }])
  assert.deepEqual(provider.featurePoints(), [])
})

test('the synchronous hitTest answers from the latest grid, looking one cell out for a hit', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  assert.equal(provider.hitTest(0.5, 0.5), null)
  // A 2×2 grid. Only the top-right cell (centre 0.75, 0.25) hits.
  const miss: NativeHitSample = { hit: false }
  plugin.emit('hits', {
    timestamp: 1,
    cols: 2,
    rows: 2,
    samples: [miss, { hit: true, position: [0, 1, -2], rotation: [0, 0, 0, 1], distance: 2.24 }, miss, miss],
  })
  const near = provider.hitTest(0.8, 0.2)
  assert.deepEqual(near?.position, { x: 0, y: 1, z: -2 })
  assert.equal(near?.distance, 2.24)
  // The nearest cell (top-left) misses, but its neighbour hits.
  assert.deepEqual(provider.hitTest(0.2, 0.2)?.position, { x: 0, y: 1, z: -2 })
})

test('when the camera view moved, a tap waits for hits read over the new one, and a move after the scan moves nothing', async () => {
  const plugin = fakePlugin()
  const renderer = fakeRenderer()
  const provider = new NativeARProvider(options(plugin, { createRenderer: () => renderer }))
  await provider.start(fakeCanvas())
  const hits = { timestamp: 1, cols: 1, rows: 1, samples: [{ hit: true, position: [0, 1, -2], rotation: [0, 0, 0, 1], distance: 2.24 }] }
  plugin.emit('hits', hits)
  assert.ok(provider.hitTest(0.5, 0.5))
  plugin.emit('viewport', { rect: { x: 40, y: 0, width: 800, height: 600 }, cameraAspect: 4 / 3 })
  assert.equal(provider.hitTest(0.5, 0.5), null)
  plugin.emit('hits', { ...hits, timestamp: 2 })
  assert.ok(provider.hitTest(0.5, 0.5))
  // Half a turn can leave the view where it was, and the hits it has are for the display the other way up.
  plugin.emit('viewport', { rect: { x: 40, y: 0, width: 800, height: 600 }, cameraAspect: 4 / 3 })
  assert.equal(provider.hitTest(0.5, 0.5), null)

  // One that is still on its way when the scan ends.
  provider.stop()
  plugin.emit('viewport', { rect: { x: 0, y: 0, width: 1, height: 1 }, cameraAspect: 1 })
  assert.deepEqual(renderer.sizes.at(-1), [800, 600])
})

test('hitTestAsync asks the native session for an exact hit', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const hit = await provider.hitTestAsync(0.4, 0.6)
  assert.deepEqual(plugin.hitCalls, [{ x: 0.4, y: 0.6 }])
  assert.deepEqual(hit?.position, { x: 0, y: 1, z: -2 })
  plugin.nextHit = { hit: false }
  assert.equal(await provider.hitTestAsync(0.1, 0.1), null)
})

test('captureFrame returns the full frame as RGBA with the pose it was taken at', async () => {
  const plugin = fakePlugin()
  const seen: Array<{ bytes: number; width: number; height: number }> = []
  const provider = new NativeARProvider(options(plugin, {
    decodeJpeg: async (jpeg: Uint8Array, width: number, height: number) => {
      seen.push({ bytes: jpeg.length, width, height })
      return new Uint8ClampedArray(width * height * 4)
    },
  }))
  await provider.start(fakeCanvas())
  const frame: RawFrame = await provider.captureFrame(1000)
  assert.deepEqual(seen, [{ bytes: 3, width: 4, height: 2 }])
  assert.equal(frame.width, 4)
  assert.equal(frame.height, 2)
  assert.equal(frame.pixels.length, 4 * 2 * 4)
  assert.deepEqual(frame.pose.position, { x: 0, y: 1.5, z: 0 })
})

test('a second captureFrame while one is pending is refused, as the 8th Wall provider refuses it', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const first = provider.captureFrame(1000)
  await assert.rejects(provider.captureFrame(1000), /Capture already pending/)
  await first
})

test('captureFrame times out when the native layer never answers', async () => {
  const plugin = fakePlugin()
  plugin.nextFrame = () => new Promise<NativeFrame>(() => undefined)
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  await assert.rejects(provider.captureFrame(5), /Timed out waiting for camera frame/)
})

test('a failed start without a fallback rejects, and removes every listener it added', async () => {
  const plugin = fakePlugin()
  plugin.startFails = 'camera permission denied'
  const provider = new NativeARProvider(options(plugin))
  await assert.rejects(provider.start(fakeCanvas()), /camera permission denied/)
  // pose, points, hits, tracking, error, failed and reset.
  assert.equal(plugin.removed, 8)
  assert.equal(provider.activeRuntime(), 'idle')
  assert.equal(plugin.stopped, 0, 'a session that never started is not stopped')
})

test('with no plugin at all, start rejects and the fallback takes the same canvas', async () => {
  const canvas = fakeCanvas()
  const webStarts: HTMLCanvasElement[] = []
  const web = webProvider({ pose: 7 })
  web.start = async (c) => {
    webStarts.push(c)
  }
  const provider = new NativeARProvider({ plugin: null, fallback: async () => web, createRenderer: () => fakeRenderer(), schedule: () => 1, cancel: () => undefined })
  await provider.start(canvas)
  assert.deepEqual(webStarts, [canvas])
  assert.equal(provider.activeRuntime(), 'fallback')
  assert.match(provider.nativeFailure() ?? '', /ScanAR plugin is not available/)
})

/** A web runtime stand-in for the fallback. */
function webProvider(values: { pose: number }): ARProvider {
  return {
    start: async () => undefined,
    stop: () => undefined,
    captureFrame: async () => ({ pixels: new Uint8ClampedArray(4), width: 1, height: 1, pose: { position: { x: values.pose, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, timestamp: 0 }),
    hitTest: () => null,
    featurePoints: () => [{ x: 9, y: 9, z: 9 }],
    getPose: () => ({ position: { x: values.pose, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    isTracking: () => true,
    trackingStatus: () => 'LIMITED',
    getCameraFovY: () => 42,
    getCameraAspect: () => 0.5,
  }
}

test('when the native session fails to start, the web runtime takes over and answers every call', async () => {
  const plugin = fakePlugin()
  plugin.startFails = 'ARCore session could not be created'
  const web = webProvider({ pose: 4 })
  let fallbackBuilt = 0
  const provider = new NativeARProvider(options(plugin, {
    fallback: async () => {
      fallbackBuilt += 1
      return web
    },
  }))
  const canvas = fakeCanvas()
  await provider.start(canvas)
  assert.equal(fallbackBuilt, 1)
  assert.equal(provider.activeRuntime(), 'fallback')
  assert.equal(provider.nativeFailure(), 'ARCore session could not be created')
  assert.equal(plugin.removed, 8, 'the native listeners are removed before the fallback starts')
  assert.equal(provider.getPose().position.x, 4)
  assert.equal(provider.trackingStatus(), 'LIMITED')
  assert.equal(provider.getCameraFovY(), 42)
  assert.deepEqual(provider.featurePoints(), [{ x: 9, y: 9, z: 9 }])
  assert.equal(provider.hitTest(0.5, 0.5), null)
  assert.equal((await provider.captureFrame(100)).width, 1)
})

test('the preflight callback is told the verdict at start and again on the first pose', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  const verdicts: string[] = []
  provider.onPreflightVerdict((verdict) => verdicts.push(verdict.outcome))
  await provider.start(fakeCanvas())
  assert.equal(verdicts[0], 'warming-up')
  plugin.emit('pose', { timestamp: 1, transform: IDENTITY, projection: perspective(60, 0.75), tracking: 'normal' })
  assert.equal(verdicts.at(-1), 'ready')
})

test('an iPad that turns moves the overlay to where the camera went, and a rect that is no rect is ignored', async () => {
  const plugin = fakePlugin()
  const renderer = fakeRenderer()
  const { sizes } = renderer
  const provider = new NativeARProvider(options(plugin, { createRenderer: () => renderer }))
  const canvas = fakeCanvas()
  const style = canvas.style as unknown as Record<string, string>
  await provider.start(canvas)
  plugin.emit('viewport', { rect: { x: 0, y: 5, width: 800, height: 600 }, cameraAspect: 4 / 3 })
  assert.deepEqual(['x', 'y', 'w', 'h'].map((side) => style[`--ar-native-${side}`]), ['0px', '5px', '800px', '600px'])
  assert.deepEqual(sizes.at(-1), [800, 600])
  assert.equal(provider.getCameraAspect(), 4 / 3)
  const before = sizes.length
  plugin.emit('viewport', { rect: { x: 0, y: 0, width: 0, height: 600 }, cameraAspect: 1 })
  plugin.emit('viewport', { rect: { x: Number.NaN, y: 0, width: 10, height: 10 }, cameraAspect: 1 })
  assert.equal(sizes.length, before)
  assert.equal(provider.getCameraAspect(), 4 / 3)
})

test('stop ends the native session, removes the listeners, and disposes the renderer', async () => {
  const plugin = fakePlugin()
  const renderer = fakeRenderer()
  const provider = new NativeARProvider(options(plugin, { createRenderer: () => renderer }))
  await provider.start(fakeCanvas())
  provider.stop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(plugin.stopped, 1)
  assert.equal(plugin.removed, 8)
  assert.equal(renderer.disposed, 1)
  assert.equal(provider.activeRuntime(), 'idle')
})

/** The fake plugin with a stop() that answers only when the test lets it, as the iOS plugin answers after a Place's map is saved. */
function slowStop(plugin: ReturnType<typeof fakePlugin>): { calls: string[]; release: () => void } {
  const calls: string[] = []
  let release = () => {}
  const start = plugin.start.bind(plugin)
  plugin.start = async (options) => {
    calls.push('start')
    return start(options)
  }
  plugin.stop = () => {
    calls.push('stop')
    plugin.stopped += 1
    return new Promise<void>((resolve) => {
      release = () => {
        calls.push('stopped')
        resolve()
      }
    })
  }
  return { calls, release: () => release() }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('a start right after a stop waits for the plugin to finish stopping, so the old session is never handed back and torn down (FN-157)', async () => {
  const plugin = fakePlugin()
  const { calls, release } = slowStop(plugin)
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  provider.stop()
  let started = false
  const again = provider.start(fakeCanvas()).then(() => { started = true })
  await settle()
  assert.deepEqual(calls, ['start', 'stop'], 'the second start has not reached the plugin while the stop is pending')
  assert.equal(started, false)
  release()
  await again
  assert.deepEqual(calls, ['start', 'stop', 'stopped', 'start'], 'it reaches the plugin once the stop has landed')
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal(plugin.listenerCount('pose'), 1, 'and the new session listens once, with the old listeners gone')
})

test('a second stop while the first is on its way asks the plugin to stop once', async () => {
  const plugin = fakePlugin()
  const { calls, release } = slowStop(plugin)
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  provider.stop()
  provider.stop()
  await settle()
  release()
  await settle()
  assert.deepEqual(calls, ['start', 'stop', 'stopped'])
  assert.equal(plugin.stopped, 1)
  assert.equal(provider.activeRuntime(), 'idle')
  // And the next stop, of the next session, is not swallowed by the first.
  await provider.start(fakeCanvas())
  provider.stop()
  await settle()
  release()
  await settle()
  assert.equal(plugin.stopped, 2)
})

test('stop asks the plugin to stop before it removes a listener, and removes them once the plugin has answered', async () => {
  // The iOS plugin's listener list is changed on Capacitor's bridge queue while the plugin walks it on the main queue to send an
  // event, with no lock (CAPPlugin.m), so a removal while events still flow can fail natively. And a page that is going away
  // calls stop() from its pagehide teardown (src/capture/scan-teardown.ts) and may run nothing after it, so the plugin is asked
  // before stop() returns.
  const plugin = fakePlugin()
  const { calls, release } = slowStop(plugin)
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  provider.stop()
  assert.deepEqual(calls, ['start', 'stop'], 'the plugin is asked before stop() returns')
  await settle()
  assert.equal(plugin.removed, 0, 'no listener is removed while the plugin may still be sending')
  assert.equal(plugin.listenerCount('pose'), 1)
  release()
  await settle()
  assert.equal(plugin.removed, 8, 'every listener goes once the plugin has answered')
  assert.equal(plugin.listenerCount('pose'), 0)
  assert.equal(provider.activeRuntime(), 'idle')
})

test('an event that reaches the listeners after stop() began is dropped: the session it is from is ending', async () => {
  const plugin = fakePlugin()
  const { release } = slowStop(plugin)
  const warnings: unknown[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args)
  try {
    const provider = new NativeARProvider(options(plugin))
    const verdicts: string[] = []
    provider.onPreflightVerdict((verdict) => verdicts.push(verdict.headline))
    await provider.start(fakeCanvas())
    plugin.emit('pose', { timestamp: 1, transform: translation(1, 2, 3), projection: perspective(60, 0.75), tracking: 'normal' })
    const told = verdicts.length
    provider.stop()
    // What the plugin sent before it stopped, still on its way over the bridge, arrives while it stops.
    const later = 1 + FRAME_S
    plugin.emit('pose', { timestamp: later, transform: translation(1, 2, 3.05), projection: perspective(40, 0.75), tracking: 'limited.excessiveMotion' })
    plugin.emit('points', { timestamp: later, points: [0, 0, -2] })
    plugin.emit('hits', { timestamp: later, cols: 1, rows: 1, samples: [{ hit: true, position: [0, 1, -2], rotation: [0, 0, 0, 1], distance: 2.24 }] })
    plugin.emit('tracking', { state: 'notAvailable' })
    plugin.emit('error', { message: 'Camera access not authorized.' })
    assert.equal(provider.activeRuntime(), 'native', 'the plugin has not answered yet')
    assert.deepEqual(provider.getPose().position, { x: 1, y: 2, z: 3 }, 'the pose is the last one read before stop()')
    assert.equal(provider.trackingStatus(), 'NORMAL')
    assert.ok(Math.abs(provider.getCameraFovY() - 60) < 1e-9)
    assert.deepEqual(provider.featurePoints(), [])
    assert.equal(provider.hitTest(0.5, 0.5), null)
    assert.equal(verdicts.length, told, 'the error is not told to the person')
    assert.deepEqual(warnings, [], 'nor logged')
    release()
    await settle()
    assert.equal(provider.activeRuntime(), 'idle')
  } finally {
    console.warn = warn
  }
})

test('a planes event that reaches its listener after stop() began is dropped, and the scene kept for the export stays as it was', async () => {
  // The planes listener stays up until the plugin answers, as the other seven do, and the scene outlives the stop for an export made
  // after it (tests/unit/node/native_scene.test.ts), so a plane the ending session sent late would otherwise be written into it.
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, worldMap: true, planes: true })
  const { release } = slowStop(plugin)
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const floor = (id: string, y: number) => ({
    id,
    type: 'HORIZONTAL_UPWARD_FACING',
    position: [0, y, -1],
    rotation: [0, 0, 0, 1],
    polygon: [-1, -1, 1, -1, 1, 1, -1, 1],
  })
  plugin.emit('planes', { timestamp: 1, planes: [floor('arplane-1', 0.02)] })
  const scene = provider.sceneGraph
  assert.ok(scene, 'a session with planes has a scene')
  assert.equal(scene.counts().planes, 1)
  provider.stop()
  plugin.emit('planes', { timestamp: 1 + FRAME_S, planes: [floor('arplane-1', 0.02), floor('arplane-2', 0.75)] })
  assert.equal(plugin.listenerCount('planes'), 1, 'the event reached the listener: the plugin has not answered yet')
  assert.equal(scene.counts().planes, 1, 'and the plane it brought is not in the scene')
  release()
  await settle()
  assert.equal(provider.activeRuntime(), 'idle')
  assert.equal(plugin.listenerCount('planes'), 0)
  assert.equal(provider.sceneGraph, scene, 'the scene is kept for the export')
  assert.deepEqual(scene.snapshot().planes.map((plane) => plane.id), ['arplane-1'])
})

test('the next session reads its events again', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  provider.stop()
  await settle()
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 5, transform: translation(2, 1, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  assert.deepEqual(provider.getPose().position, { x: 2, y: 1, z: 0 })
  plugin.emit('tracking', { state: 'notAvailable' })
  assert.equal(provider.trackingStatus(), 'NOT_AVAILABLE')
})

test('start sends the saved world map name and reports whether the map was found', async () => {
  const plugin = fakePlugin()
  plugin.worldMapResult = 'loaded'
  const provider = new NativeARProvider(options(plugin, { worldMap: 'room-7' }))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20, worldMap: 'room-7' }])
  assert.equal(provider.worldMapState(), 'loaded')
  provider.stop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(provider.worldMapState(), null, 'the state is forgotten once the session stops')
})

test('a world map name given as a function is read at each start, so a Place chosen later is the one used', async () => {
  const plugin = fakePlugin()
  plugin.worldMapResult = 'loaded'
  let place: string | null = null
  const provider = new NativeARProvider(options(plugin, { worldMap: () => place }))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }], 'no Place yet: no map')
  provider.stop()
  await new Promise((resolve) => setImmediate(resolve))
  place = 'project-abc123'
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions[1], { depth: false, hitGrid: 20, worldMap: 'project-abc123' })
  assert.equal(provider.worldMapState(), 'loaded')
})

test('a saved world map that is not on the phone starts a fresh session, and the state says so', async () => {
  const plugin = fakePlugin()
  plugin.worldMapResult = 'missing'
  const provider = new NativeARProvider(options(plugin, { worldMap: 'room-9' }))
  await provider.start(fakeCanvas())
  assert.equal(provider.activeRuntime(), 'native', 'a missing map is not a failed start, so the web runtime stays out')
  assert.equal(provider.worldMapState(), 'missing')
})

test('without a world map name, start asks for none and reports none', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }])
  assert.equal(provider.worldMapState(), null)
})

test('saveWorldMap saves through the native session, and refuses when it is not running', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await assert.rejects(provider.saveWorldMap('room-7'), /not running/)
  await provider.start(fakeCanvas())
  assert.deepEqual(await provider.saveWorldMap('room-7'), { name: 'room-7', bytes: 123 })
  assert.deepEqual(plugin.saves, ['room-7'])
})

test('saveWorldMap is refused on a platform without world maps', async () => {
  const plugin = fakePlugin()
  delete plugin.saveWorldMap
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  await assert.rejects(provider.saveWorldMap('room-7'), /not available on this platform/)
})

test('an ARKit interruption reads as not available, and the next pose restores the tracking state', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 1, transform: IDENTITY, projection: perspective(60, 0.75), tracking: 'normal' })
  assert.equal(provider.trackingStatus(), 'NORMAL')
  plugin.emit('tracking', { state: 'notAvailable' })
  assert.equal(provider.trackingStatus(), 'NOT_AVAILABLE')
  plugin.emit('pose', { timestamp: 2, transform: IDENTITY, projection: perspective(60, 0.75), tracking: 'limited.relocalizing' })
  assert.equal(provider.trackingStatus(), 'LIMITED')
})

test('a platform without world maps gets no map, and the state says unsupported', async () => {
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ platform: 'android', engine: 'arcore', supported: true, depth: false, worldMap: false })
  const provider = new NativeARProvider(options(plugin, { worldMap: 'room-7' }))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 10 }], 'the native side is not asked for a map it cannot keep')
  await provider.hitTestAsync(0.54, 0.68)
  assert.deepEqual(plugin.hitCalls, [{ x: 0.54, y: 0.68 }], 'ARCore tap still reaches the precise requested position')
  assert.equal(provider.worldMapState(), 'unsupported')
  await assert.rejects(provider.saveWorldMap('room-7'), /not available on this platform/)
})

test('a saved map that will not decode is reported as unreadable, and the session still runs', async () => {
  const plugin = fakePlugin()
  plugin.worldMapResult = 'unreadable'
  const provider = new NativeARProvider(options(plugin, { worldMap: 'room-9' }))
  await provider.start(fakeCanvas())
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal(provider.worldMapState(), 'unreadable')
})

test('worldMapNameFor sends only names the native side can use as a file name', () => {
  assert.equal(worldMapNameFor('room-7'), 'room-7')
  assert.equal(worldMapNameFor('Room_7'), 'Room_7')
  assert.equal(worldMapNameFor('default'), undefined, 'the default world is shared, so it never gets a map')
  assert.equal(worldMapNameFor(null), undefined)
  assert.equal(worldMapNameFor(''), undefined)
  assert.equal(worldMapNameFor('../etc'), undefined)
  assert.equal(worldMapNameFor('room 7'), undefined)
  assert.equal(worldMapNameFor('x'.repeat(64))?.length, 64)
  assert.equal(worldMapNameFor('x'.repeat(65)), undefined)
})

test('a Place in the page address names its map', async () => {
  const scope = globalThis as { location?: unknown }
  const before = scope.location
  scope.location = { search: '?world=room-7' }
  try {
    const plugin = fakePlugin()
    plugin.worldMapResult = 'loaded'
    const provider = new NativeARProvider(options(plugin))
    await provider.start(fakeCanvas())
    assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20, worldMap: 'room-7' }])
  } finally {
    scope.location = before
  }
})

test('a hit keeps the surface rotation the native layer reports', async () => {
  const plugin = fakePlugin()
  plugin.nextHit = { hit: true, position: [1, 2, 3], rotation: [0, 0.7071068, 0, 0.7071068], distance: 2 }
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const hit = await provider.hitTestAsync(0.5, 0.5)
  assert.deepEqual(hit?.rotation, { x: 0, y: 0.7071068, z: 0, w: 0.7071068 })
})

// ── When the web runtime cannot start either ─────────────────────────────────────────────────────────

/** A native start that fails with `nativeMessage`, a fallback that fails with `fallbackError`: what the page's catch ladder is handed. */
async function startFailureOf(nativeMessage: string, fallbackError: Error): Promise<{ thrown: Error; provider: NativeARProvider }> {
  const plugin = fakePlugin()
  plugin.startFails = nativeMessage
  const provider = new NativeARProvider(options(plugin, { fallback: async () => { throw fallbackError } }))
  const warn = console.warn
  console.warn = () => undefined
  try {
    const thrown = await provider.start(fakeCanvas()).then(() => null, (e: unknown) => e as Error)
    assert.ok(thrown, 'the start rejects: nothing runs')
    return { thrown, provider }
  } finally {
    console.warn = warn
  }
}

/** The Android plugin's own message for a refused camera (ScanARPlugin.java, cameraPermissionCallback). */
const NATIVE_REFUSED = 'Camera permission was not granted, so AR cannot start.'

test('a camera the Android plugin was refused ends the start there: the web runtime, which needs the camera too, is not tried', async () => {
  // Trying it would put Android's camera question to the person a second time, straight after their "Don't allow".
  const plugin = fakePlugin()
  plugin.startFails = NATIVE_REFUSED
  let fallbackBuilt = 0
  const provider = new NativeARProvider(options(plugin, {
    fallback: async () => {
      fallbackBuilt += 1
      return webProvider({ pose: 1 })
    },
  }))
  const thrown = await provider.start(fakeCanvas()).then(() => null, (e: unknown) => e as Error)
  assert.equal(thrown?.message, NATIVE_REFUSED)
  assert.equal(fallbackBuilt, 0)
  assert.equal(provider.activeRuntime(), 'idle')
  assert.equal(provider.webRuntime(), null)
  assert.equal(provider.nativeFailure(), null, 'no web runtime took over')
  assert.equal(plugin.removed, 8, 'the native listeners are removed')
  assert.equal(startFailureVerdict(thrown, { appShell: true }).headline, 'Camera access is blocked', 'the page says what happened')

  // Allowed in Settings afterwards, the next start runs natively: nothing of the refusal is kept.
  plugin.startFails = null
  await provider.start(fakeCanvas())
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal(fallbackBuilt, 0)
})

test('nativeFailure() is about the latest start: what an earlier one said is dropped when native is tried again', async () => {
  const plugin = fakePlugin()
  plugin.startFails = 'ARCore could not create a session: the session could not be created'
  let fallbacks = 0
  const provider = new NativeARProvider(options(plugin, {
    fallback: async () => {
      fallbacks += 1
      throw new Error('WebXR not supported on this device')
    },
  }))
  const warn = console.warn
  console.warn = () => undefined
  try {
    await provider.start(fakeCanvas()).catch(() => undefined)
  } finally {
    console.warn = warn
  }
  assert.equal(fallbacks, 1)
  assert.match(provider.nativeFailure() ?? '', /ARCore could not create a session/)
  plugin.startFails = NATIVE_REFUSED
  await assert.rejects(provider.start(fakeCanvas()), /Camera permission was not granted/)
  assert.equal(provider.nativeFailure(), null, 'the refusal is not reported as the earlier failure')
  plugin.startFails = null
  await provider.start(fakeCanvas())
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal(provider.nativeFailure(), null)
})

test('a native failure that only mentions permission still hands over to the web runtime', async () => {
  // Only the plugin's own refusal ends the start. Anything else, however worded, is something the web runtime may get past.
  const plugin = fakePlugin()
  plugin.startFails = 'ARCore could not create a session: permission to the camera HAL was lost'
  const web = webProvider({ pose: 3 })
  const provider = new NativeARProvider(options(plugin, { fallback: async () => web }))
  const warn = console.warn
  console.warn = () => undefined
  try {
    await provider.start(fakeCanvas())
  } finally {
    console.warn = warn
  }
  assert.equal(provider.webRuntime(), web)
})

test('when the web runtime cannot start either, a refused camera is what the person is told', async () => {
  const verdictOf = (e: unknown) => startFailureVerdict(e).headline
  // Native fails for a reason the person cannot fix. Then the web runtime is refused the camera. The refusal is the one thing
  // they can do something about, so it is the one reported.
  const nativeBroken = 'ARCore could not create a session: the session could not be created'
  const webRefused = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
  assert.notEqual(verdictOf(new Error(nativeBroken)), verdictOf(webRefused))
  const web = await startFailureOf(nativeBroken, webRefused)
  assert.equal(verdictOf(web.thrown), verdictOf(webRefused))
  assert.equal(web.thrown.name, 'NotAllowedError', 'the name carries, because that is what the verdict reads for a refusal that has no word for it in its message')
  assert.equal(web.thrown.cause instanceof Error && web.thrown.cause.message, nativeBroken, 'and the native failure is the cause')
  assert.equal(web.provider.nativeFailure(), nativeBroken)
})

test('when neither runtime failed on the camera, the native runtime\'s failure is the one reported: it is the runtime this shell is built for', async () => {
  const { thrown } = await startFailureOf('ARCore could not create a session: the session could not be created', new Error('WebXR not supported on this device'))
  assert.match(thrown.message, /ARCore could not create a session/)
})

// ── The web runtime that took over is nameable ───────────────────────────────────────────────────────

test('webRuntime() is null while the native session runs and the runtime itself once it has taken over', async () => {
  const plugin = fakePlugin()
  const web = webProvider({ pose: 1 })
  const provider = new NativeARProvider(options(plugin, { fallback: async () => web }))
  assert.equal(provider.webRuntime(), null)
  await provider.start(fakeCanvas())
  assert.equal(provider.webRuntime(), null, 'native runs')
  const failing = fakePlugin()
  failing.startFails = 'no'
  const handedOver = new NativeARProvider(options(failing, { fallback: async () => web }))
  await handedOver.start(fakeCanvas())
  assert.equal(handedOver.webRuntime(), web)
})

// ── Where an image point is hit-tested ───────────────────────────────────────────────────────────────

const DETECTION: RawDetection = { label: 'chair', bbox: [0.1, 0.2, 0.3, 0.4], confidence: 0.9, description: 'a chair' }
/** The frame the native layer captures (the whole camera image, portrait) and the window of a phone around its overlay rect. */
const FRAME = { width: 3024, height: 4032 }
const WINDOW = { width: 390, height: 844 }

test('the native layer fits the whole camera image, so an image point is the same point of its overlay rect, whatever window surrounds it', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  // The contract: image (0.2, 0.3) is the overlay rect's (0.2, 0.3), because the rect IS the image (native-bridge.ts, NativeStartResult.rect).
  assert.deepEqual(provider.imagePointToHitTestPoint(0.2, 0.3, FRAME, WINDOW), { x: 0.2, y: 0.3 })
  assert.deepEqual(provider.imagePointToHitTestPoint(0.9, 0.7, FRAME, WINDOW), { x: 0.9, y: 0.7 }, 'an edge the window cover-crop would push past 1')
  // And what the cover-crop it used to be given does to it, worked by hand: the image is 3024 x 4032 and the window 390 x 844, so
  // scale = max(390 / 3024, 844 / 4032) = 0.2093, the image is shown 633 px wide and 121.5 px of each side is cropped.
  // x = (0.2 * 633.0 - 121.5) / 390 = 0.013.
  const cropped = imagePointToViewportPoint(0.2, 0.3, FRAME, WINDOW)
  assert.ok(Math.abs(cropped.x - 0.0131) < 1e-3, 'the window mapping moves a point at a fifth of the width to 1.3% of it')
})

test('a detection is hit-tested, by every tier of the resolver, at the point of the native overlay rect it is at in the image', async () => {
  const plugin = fakePlugin()
  plugin.nextHit = { hit: false }
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const camera = new THREE.PerspectiveCamera(60, 0.75, 0.01, 1000)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  const results = await resolveDetections([DETECTION], 1000, {
    provider,
    asyncHitTest: (x, y) => provider.hitTestAsync(x, y),
    imageSize: FRAME,
    viewportSize: WINDOW,
    captureCamera: camera,
  })
  // The bbox centre is (0.2, 0.3). The exact hit test is asked there, and nowhere else.
  assert.equal(plugin.hitCalls.length, 1)
  assert.ok(Math.abs(plugin.hitCalls[0]!.x - 0.2) < 1e-9 && Math.abs(plugin.hitCalls[0]!.y - 0.3) < 1e-9, JSON.stringify(plugin.hitCalls[0]))
  // Nothing was hit, so the bbox ray runs: the capture camera is built for the whole image (main.ts builds it from
  // getCameraAspect(), the overlay rect's aspect), so the ray goes through NDC (2 * 0.2 - 1, -(2 * 0.3 - 1)) = (-0.6, 0.4), 2 m out.
  const t = Math.tan(THREE.MathUtils.degToRad(60) / 2)
  const dirX = -0.6 * 0.75 * t
  const dirY = 0.4 * t
  const norm = Math.hypot(dirX, dirY, 1)
  assert.equal(results.length, 1)
  assert.ok(Math.abs(results[0]!.worldPos.x - (2 * dirX) / norm) < 1e-6, `x was ${results[0]!.worldPos.x}`)
  assert.ok(Math.abs(results[0]!.worldPos.y - (2 * dirY) / norm) < 1e-6, `y was ${results[0]!.worldPos.y}`)
})

test('after a hand-over the web runtime\'s own mapping is the wrapper\'s; one with none gets the window cover-crop, as the resolver gives any provider', async () => {
  const failing = () => {
    const plugin = fakePlugin()
    plugin.startFails = 'no native session'
    return plugin
  }
  const covering = webProvider({ pose: 1 }) as ARProvider & { imagePointToHitTestPoint?: unknown }
  covering.imagePointToHitTestPoint = (x: number, y: number) => ({ x: x / 2, y: y / 2 })
  const withContract = new NativeARProvider(options(failing(), { fallback: async () => covering }))
  await withContract.start(fakeCanvas())
  assert.deepEqual(withContract.imagePointToHitTestPoint(0.2, 0.3, FRAME, WINDOW), { x: 0.1, y: 0.15 }, 'its mapping, not the native identity')

  const bare = new NativeARProvider(options(failing(), { fallback: async () => webProvider({ pose: 1 }) }))
  await bare.start(fakeCanvas())
  const mapped = bare.imagePointToHitTestPoint(0.2, 0.3, FRAME, WINDOW)
  assert.ok(Math.abs(mapped.x - 0.0131) < 1e-3 && Math.abs(mapped.y - 0.3) < 1e-9, `no contract, so the window cover-crop: ${JSON.stringify(mapped)}`)
})

// ── ARKit failing the session, starting it again in a new frame, and a stop during a start ─────────────────────────────

/** What the iOS plugin sends when ARKit fails the session (ScanARPlugin.swift, tellFailure): no more poses, then why. */
function failSession(plugin: ReturnType<typeof fakePlugin>, code: number, message: string): void {
  plugin.emit('tracking', { state: 'notAvailable' })
  plugin.emit('failed', { code, domain: 'com.apple.arkit.error', message })
}

test('a session ARKit fails while it runs ends: the provider stops, refuses captures with the reason, and tells the page once', async () => {
  const plugin = fakePlugin()
  // The plugin answers stop() only when the test lets it, so every check below runs while the provider is still stopping.
  const { calls, release } = slowStop(plugin)
  const provider = new NativeARProvider(options(plugin))
  const verdicts: string[] = []
  provider.onPreflightVerdict((verdict) => verdicts.push(verdict.headline))
  const failures: NativeSessionFailure[] = []
  provider.onSessionFailed((failure) => failures.push(failure))
  await provider.start(fakeCanvas())
  plugin.emit('pose', { timestamp: 1, transform: translation(1, 2, 3), projection: perspective(60, 0.75), tracking: 'normal' })
  plugin.emit('hits', { timestamp: 1, cols: 1, rows: 1, samples: [{ hit: true, position: [0, 1, -2], rotation: [0, 0, 0, 1], distance: 2.24 }] })
  plugin.emit('points', { timestamp: 1, points: [0, 0, -2] })
  const told = verdicts.length
  failSession(plugin, 200, 'World tracking has encountered a fatal error.')
  assert.deepEqual(failures, [{ message: 'World tracking has encountered a fatal error.', code: 200, domain: 'com.apple.arkit.error', beforeFirstPose: false }])
  assert.deepEqual(calls, ['start', 'stop'], 'the provider stops at once: the plugin has ended the session, and this ends the page side')
  assert.equal(verdicts.length, told, 'a session that ran is not a start that failed')
  assert.equal(provider.trackingStatus(), 'NOT_AVAILABLE')
  assert.equal(provider.hitTest(0.5, 0.5), null, 'the hit grid of the failed session is gone')
  assert.deepEqual(provider.featurePoints(), [], 'and so are its points')
  await assert.rejects(provider.captureFrame(100), /AR stopped: World tracking has encountered a fatal error\./)
  assert.equal(await provider.hitTestAsync(0.5, 0.5), null)
  assert.equal(await provider.captureDepth(), null)
  await assert.rejects(provider.saveWorldMap('room-7'), /AR stopped/)
  assert.equal(plugin.captures, 0, 'nothing is asked of a session that failed')
  assert.equal(plugin.hitCalls.length, 0)
  assert.deepEqual(plugin.saves, [])
  // Anything more of that session is not heard: its events are dropped, and its listeners go once the plugin has answered.
  plugin.emit('failed', { code: 200, domain: 'com.apple.arkit.error', message: 'again' })
  assert.equal(failures.length, 1)
  release()
  await settle()
  assert.equal(provider.activeRuntime(), 'idle')
  assert.equal(plugin.listenerCount('failed'), 0)
})

test('a failure before the first pose is a start that failed: a camera ARKit was not allowed reads as one, in any language', async () => {
  const startWith = async (code: number, message: string) => {
    const plugin = fakePlugin()
    const provider = new NativeARProvider(options(plugin))
    const verdicts: Array<{ outcome: string; headline: string; routeToUpload?: boolean }> = []
    provider.onPreflightVerdict((verdict) => verdicts.push(verdict))
    const failures: NativeSessionFailure[] = []
    provider.onSessionFailed((failure) => failures.push(failure))
    await provider.start(fakeCanvas())
    const before = verdicts.length
    failSession(plugin, code, message)
    assert.equal(verdicts.length, before + 1, 'told when the failure arrives, not after the first-pose timeout')
    assert.deepEqual(failures.map((failure) => failure.beforeFirstPose), [true], 'and the page is told there is no scan to end')
    assert.equal(plugin.stopped, 1)
    return verdicts.at(-1)!
  }
  // ARError.Code.cameraUnauthorized, in words startFailureVerdict() has no pattern for (a phone set to German).
  const refused = await startWith(103, 'Kamerazugriff wurde verweigert.')
  assert.equal(refused.outcome, 'unavailable')
  assert.equal(refused.headline, startFailureVerdict(new Error('camera permission denied')).headline)
  assert.equal(refused.routeToUpload, true)
  // Any other failure is AR that could not start.
  const sensor = await startWith(102, 'Ein Sensor ist ausgefallen.')
  assert.equal(sensor.headline, startFailureVerdict(new Error('Ein Sensor ist ausgefallen.')).headline)
  assert.notEqual(sensor.headline, refused.headline)
})

test('the next start is a new session: what the failed one refused is answered again', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  failSession(plugin, 102, 'A sensor failed.')
  await settle()
  assert.equal(provider.activeRuntime(), 'idle')
  await provider.start(fakeCanvas())
  assert.equal(provider.activeRuntime(), 'native')
  assert.equal((await provider.captureFrame(100)).width, 4)
  assert.equal(plugin.captures, 1)
})

test('a reset from the iOS plugin is one new epoch, before the first pose of the new frame, and each run is counted once', async () => {
  const run = async (reset: boolean) => {
    const plugin = fakePlugin()
    const provider = new NativeARProvider(options(plugin))
    const shifts: FrameDiscontinuity[] = []
    provider.onFrameDiscontinuity((shift) => shifts.push(shift))
    await provider.start(fakeCanvas())
    const phone = new ScriptedPhone(plugin)
    phone.walk(30)
    plugin.emit('points', { timestamp: phone.t, points: [0, 0, -2] })
    plugin.emit('hits', { timestamp: phone.t, cols: 1, rows: 1, samples: [{ hit: true, position: [0, 1, -2], rotation: [0, 0, 0, 1], distance: 2.24 }] })
    const epoch = provider.getFrameEpoch!()
    // Half a second away (the app in the background), and ARKit starts the session again: the new frame's origin is where the
    // phone is now, 1.4 m from the old one's.
    phone.track('notAvailable')
    phone.t += 0.5
    if (reset) plugin.emit('reset', { timestamp: phone.t, session: 2, reason: 'interruption' })
    const afterReset = provider.getFrameEpoch!()
    const grid = provider.hitTest(0.5, 0.5)
    const points = provider.featurePoints()
    phone.x = 0
    phone.send()
    phone.walk(10)
    // The same reset again, as a repeated event would bring it, and a reset of a run already counted.
    if (reset) {
      plugin.emit('reset', { timestamp: phone.t, session: 2, reason: 'interruption' })
      plugin.emit('reset', { timestamp: phone.t, session: 1, reason: 'interruption' })
    }
    return { epoch, afterReset, grid, points, end: provider.getFrameEpoch!(), shifts }
  }
  // Without the event the poses alone do not show this restart: a 1.4 m step over a half-second gap is one a hand could make.
  const unseen = await run(false)
  assert.equal(unseen.end, unseen.epoch)
  const seen = await run(true)
  assert.equal(seen.afterReset, seen.epoch + 1, 'the new epoch begins with the reset, before the new frame has a pose')
  assert.equal(seen.shifts.at(-1)!.cause, 'reset')
  assert.equal(seen.grid, null, 'the hit grid read in the old frame is dropped')
  assert.deepEqual(seen.points, [], 'and so are the points')
  assert.equal(seen.end, seen.epoch + 1, "the new frame's own poses, and the repeated events, start nothing more")
})

test('a saved map ARKit refused reads `rejected`: from the start, or from a reset when the refusal came after the start answered', async () => {
  const plugin = fakePlugin()
  plugin.worldMapResult = 'rejected'
  const provider = new NativeARProvider(options(plugin, { worldMap: 'room-7' }))
  await provider.start(fakeCanvas())
  assert.equal(provider.worldMapState(), 'rejected')

  const later = fakePlugin()
  later.worldMapResult = 'loaded'
  const second = new NativeARProvider(options(later, { worldMap: 'room-7' }))
  await second.start(fakeCanvas())
  assert.equal(second.worldMapState(), 'loaded')
  later.emit('reset', { timestamp: 5, session: 2, reason: 'worldMapRejected', worldMap: 'rejected' })
  assert.equal(second.worldMapState(), 'rejected')
})

test('a refused map starts a new epoch only when tracking had read NORMAL before it: until then nothing was recorded in its frame', async () => {
  // Checklist D row 17 expects what this shows. A session started from a saved map reads limited.relocalizing until ARKit has
  // matched the map, so the usual refusal comes before tracking has read NORMAL, and FrameEpochTracker.noteReset ignores a reset
  // before that.
  const run = async (before: 'no pose' | 'relocalizing' | 'normal') => {
    const plugin = fakePlugin()
    plugin.worldMapResult = 'loaded'
    const provider = new NativeARProvider(options(plugin, { worldMap: 'room-7' }))
    const shifts: FrameDiscontinuity[] = []
    provider.onFrameDiscontinuity((shift) => shifts.push(shift))
    const lines: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    try {
      await provider.start(fakeCanvas())
      const phone = new ScriptedPhone(plugin)
      if (before === 'relocalizing') phone.walk(20, 0.3, 'limited.relocalizing')
      if (before === 'normal') phone.walk(20, 0.3, 'normal')
      const epoch = provider.getFrameEpoch!()
      phone.t += FRAME_S
      plugin.emit('reset', { timestamp: phone.t, session: 2, reason: 'worldMapRejected', worldMap: 'rejected' })
      const afterReset = provider.getFrameEpoch!()
      // The new run tracks from a fresh frame, whose origin is where the phone is now.
      phone.x = 0
      phone.send()
      phone.walk(20, 0.3)
      return { epoch, afterReset, end: provider.getFrameEpoch!(), shifts, lines, worldMap: provider.worldMapState() }
    } finally {
      console.warn = warn
    }
  }
  for (const before of ['no pose', 'relocalizing'] as const) {
    const early = await run(before)
    assert.equal(early.worldMap, 'rejected', `${before}: the refusal is still read`)
    assert.ok(early.lines.some((line) => line.includes('[native-ar] the native session started again in a new frame: worldMapRejected')), `${before}: and logged`)
    assert.equal(early.afterReset, early.epoch, `${before}: no new epoch at the reset`)
    assert.equal(early.end, early.epoch, `${before}: nor when the new run tracks: the scan stays in its first epoch`)
    assert.deepEqual(early.shifts, [], `${before}: no discontinuity`)
    assert.ok(!early.lines.some((line) => line.includes('frame discontinuity')), `${before}: and no discontinuity line`)
  }
  const late = await run('normal')
  assert.equal(late.worldMap, 'rejected')
  assert.equal(late.afterReset, late.epoch + 1, 'after NORMAL, the refusal starts one new epoch, at the reset')
  assert.deepEqual(late.shifts.map((shift) => shift.cause), ['reset'])
  assert.ok(late.lines.some((line) => /^\[native-ar\] frame discontinuity \d+: reset/.test(line)), 'and logs the discontinuity line')
  assert.equal(late.end, late.epoch + 1, 'and only the one')
})

/**
 * The fake plugin with a start() that answers only when the test lets it, as the iOS plugin answers a start with a saved map
 * once ARKit has taken the map or refused it. `refuse` makes it reject, as the iOS plugin rejects a start a stop overtook.
 */
function heldStart(plugin: ReturnType<typeof fakePlugin>): { calls: string[]; answer: (refuse?: string) => void } {
  const calls: string[] = []
  let answer: (refuse?: string) => void = () => {}
  const start = plugin.start.bind(plugin)
  plugin.start = (options) => {
    calls.push('start')
    return new Promise((resolve, reject) => {
      answer = (refuse) => (refuse ? reject(new Error(refuse)) : start(options).then(resolve, reject))
    })
  }
  const stop = plugin.stop.bind(plugin)
  plugin.stop = () => {
    calls.push('stop')
    return stop()
  }
  return { calls, answer: (refuse) => answer(refuse) }
}

const SESSION_EVENTS = ['pose', 'points', 'hits', 'tracking', 'error', 'failed', 'reset', 'viewport']

test('a stop while the plugin is starting reaches the plugin after the start, and the session the start answers with is not run', async () => {
  const plugin = fakePlugin()
  const { calls, answer } = heldStart(plugin)
  let renderers = 0
  let fallbacks = 0
  const canvas = fakeCanvas()
  const provider = new NativeARProvider(options(plugin, {
    createRenderer: () => {
      renderers += 1
      return fakeRenderer()
    },
    fallback: async () => {
      fallbacks += 1
      return webProvider({ pose: 1 })
    },
  }))
  const started = provider.start(canvas)
  await settle()
  assert.deepEqual(calls, ['start'])
  provider.stop()
  assert.deepEqual(calls, ['start', 'stop'], 'the plugin is asked to stop, after the start it is still answering')
  answer()
  await started
  await settle()
  assert.equal(provider.activeRuntime(), 'idle', 'the session the start answered with is not run')
  assert.equal(renderers, 0)
  assert.equal(canvas.classList.contains('ar-native-canvas'), false, 'and the canvas is not placed over it')
  assert.equal(fallbacks, 0, 'nothing failed, so the web runtime does not take over')
  for (const event of SESSION_EVENTS) assert.equal(plugin.listenerCount(event), 0, `the ${event} listener is gone`)
})

test('a start the plugin refuses because a stop overtook it is not a failure: nothing takes over', async () => {
  const plugin = fakePlugin()
  const { calls, answer } = heldStart(plugin)
  let fallbacks = 0
  const provider = new NativeARProvider(options(plugin, {
    fallback: async () => {
      fallbacks += 1
      return webProvider({ pose: 1 })
    },
  }))
  const started = provider.start(fakeCanvas())
  await settle()
  provider.stop()
  answer('The scan was stopped before it started.')
  await started
  await settle()
  assert.deepEqual(calls, ['start', 'stop'])
  assert.equal(fallbacks, 0)
  assert.equal(provider.nativeFailure(), null)
  assert.equal(provider.activeRuntime(), 'idle')
  for (const event of SESSION_EVENTS) assert.equal(plugin.listenerCount(event), 0, `the ${event} listener is gone`)
})

test('a stop before the start has reached the plugin means the start never does', async () => {
  const plugin = fakePlugin()
  let answer = () => {}
  plugin.capabilities = () => new Promise((resolve) => {
    answer = () => resolve({ platform: 'ios', engine: 'arkit', supported: true, depth: false, worldMap: true, planes: true })
  })
  const provider = new NativeARProvider(options(plugin))
  const started = provider.start(fakeCanvas())
  await settle()
  provider.stop()
  answer()
  await started
  await settle()
  assert.equal(plugin.started, 0, 'no session is started for a page that has stopped')
  assert.equal(provider.activeRuntime(), 'idle')
  for (const event of [...SESSION_EVENTS, 'planes']) assert.equal(plugin.listenerCount(event), 0, `the ${event} listener is gone`)
})

test('captureFrame passes native portrait intrinsics onto RawFrame when provided', async () => {
  const plugin = fakePlugin()
  plugin.nextFrame = async () => ({ ...fakeJpegFrame(), intrinsics: { fx: 1400, fy: 1400, cx: 2, cy: 1 } })
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  const raw = await provider.captureFrame(100)
  assert.deepEqual(raw.intrinsics, { fx: 1400, fy: 1400, cx: 2, cy: 1, width: raw.width, height: raw.height })
})

// ── The LiDAR depth layer (src/ar/native.ts, NativeLidarEvent in src/ar/native-bridge.ts) ───────────────────────────────────────

/** A plugin whose phone has a LiDAR scanner. */
function lidarPlugin() {
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ ...LIDAR_PHONE_CAPABILITIES })
  return plugin
}

test('the LiDAR layer is off unless asked for: the start is the one it always was, and nothing listens for a lidar event', async () => {
  // Even on a phone that says it has the scanner, and even when a lidar event comes anyway.
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }], 'no lidar key at all, not lidar: false')
  assert.equal(plugin.listenerCount('lidar'), 0)
  assert.equal(provider.lidarActive(), false)
  plugin.emit('pose', { timestamp: 1, transform: IDENTITY, projection: perspective(60, 0.75), tracking: 'normal' })
  plugin.emit('lidar', lidarEvent([{ x: 0, y: 0, z: -2 }]))
  assert.deepEqual(provider.lidarPoints(), [])
})

test('asked for on a phone that has the scanner, the start carries lidar: true, and one listener takes the events', async () => {
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin, { lidar: true }))
  await provider.start(fakeCanvas())
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20, lidar: true }])
  assert.equal(plugin.listenerCount('lidar'), 1)
  assert.equal(provider.lidarActive(), true)
})

test('asked for on a phone without the scanner, or on one that does not say, nothing is asked of the plugin', async () => {
  for (const capabilities of [
    { platform: 'ios', engine: 'arkit', supported: true, depth: false, worldMap: true },
    { platform: 'ios', engine: 'arkit', supported: true, depth: false, worldMap: true, lidar: false },
    { platform: 'android', engine: 'arcore', supported: true, depth: true },
    { ...LIDAR_PHONE_CAPABILITIES, supported: false },
  ] as const) {
    const plugin = fakePlugin()
    plugin.capabilities = async () => ({ ...capabilities })
    const provider = new NativeARProvider(options(plugin, { lidar: true }))
    await provider.start(fakeCanvas())
    assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: capabilities.engine === 'arcore' ? 10 : 20 }], JSON.stringify(capabilities))
    assert.equal(plugin.listenerCount('lidar'), 0, JSON.stringify(capabilities))
    assert.equal(provider.lidarActive(), false)
  }
})

test('the LiDAR choice can be a function, and is read at each start: the person may change it between scans', async () => {
  let wanted = false
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin, { lidar: () => wanted }))
  await provider.start(fakeCanvas())
  assert.equal(provider.lidarActive(), false)
  provider.stop()
  await settle()
  wanted = true
  await provider.start(fakeCanvas())
  assert.equal(provider.lidarActive(), true)
  assert.deepEqual(plugin.startOptions, [{ depth: false, hitGrid: 20 }, { depth: false, hitGrid: 20, lidar: true }])
  provider.stop()
  await settle()
  wanted = false
  await provider.start(fakeCanvas())
  assert.equal(provider.lidarActive(), false)
  assert.equal(plugin.startOptions[2]!.lidar, undefined)
})

test('lidarPoints hands each batch over once, decoded, in the order it arrived, with the settings the plugin named', async () => {
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin, { lidar: true }))
  await provider.start(fakeCanvas())
  const phone = new ScriptedPhone(plugin)
  phone.walk(3)
  plugin.emit('lidar', lidarEvent([{ x: 1, y: 2, z: -3, rgb: [10, 20, 30], confidence: 1 }, { x: 0.5, y: 0.25, z: -1, rgb: [40, 50, 60], confidence: 2 }], phone.t))
  phone.walk(1)
  plugin.emit('lidar', lidarEvent([{ x: -1, y: 0, z: -2 }], phone.t, { depthWidth: 640, depthHeight: 480 }))
  const frames = provider.lidarPoints()
  assert.equal(frames.length, 2)
  assert.deepEqual(Array.from(frames[0]!.batch.xyz), [1, 2, -3, 0.5, 0.25, -1])
  assert.deepEqual(Array.from(frames[0]!.batch.rgb), [10, 20, 30, 40, 50, 60])
  assert.deepEqual(Array.from(frames[0]!.batch.confidence), [1, 2])
  assert.deepEqual(frames[0]!.batch.source, { stride: 4, minConfidence: 1, minDepthM: 0.2, maxDepthM: 5, depthWidth: 256, depthHeight: 192 })
  assert.equal(frames[1]!.batch.source!.depthWidth, 640)
  assert.deepEqual(provider.lidarPoints(), [], 'each is returned once')
})

test('a batch is filed under the epoch of the frame it was captured in, not the one the page is in when it reads it', async () => {
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin, { lidar: true }))
  await provider.start(fakeCanvas())
  const phone = new ScriptedPhone(plugin)
  phone.walk(30)
  const first = provider.getFrameEpoch!()
  const before = phone.t
  plugin.emit('lidar', lidarEvent([{ x: 0, y: 0, z: -2 }], before))
  // ARKit starts the session again in a new frame half a second on; the old frame's batch is still waiting to be read.
  phone.track('notAvailable')
  phone.t += 0.5
  plugin.emit('reset', { timestamp: phone.t, session: 2, reason: 'interruption' })
  assert.equal(provider.getFrameEpoch!(), first + 1)
  phone.send()
  phone.walk(5)
  plugin.emit('lidar', lidarEvent([{ x: 0, y: 0, z: -2 }], phone.t))
  const frames = provider.lidarPoints()
  assert.deepEqual(frames.map((frame) => frame.epoch), [first, first + 1], 'the batch read in the old frame is not moved into the new one')
  assert.equal(frames[0]!.timestampMs, before * 1000)
})

test('an event that does not read is dropped, with one line in the log a session, and the good ones after it still arrive', async () => {
  const warnings: unknown[][] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    const plugin = lidarPlugin()
    const provider = new NativeARProvider(options(plugin, { lidar: true }))
    await provider.start(fakeCanvas())
    const good = lidarEvent([{ x: 1, y: 1, z: -1 }])
    plugin.emit('lidar', { ...good, count: 2 }) // the arrays are one point
    plugin.emit('lidar', { ...good, xyzBase64: '!!!not base64!!!' })
    plugin.emit('lidar', null)
    plugin.emit('lidar', { ...good, count: 1_000_000 })
    assert.deepEqual(provider.lidarPoints(), [])
    assert.equal(warnings.filter((args) => String(args[0]).includes('lidar')).length, 1)
    plugin.emit('lidar', good)
    assert.equal(provider.lidarPoints().length, 1)
  } finally {
    console.warn = warn
  }
})

test('batches a page leaves unread are bounded: past the limit the newest are dropped', async () => {
  const plugin = lidarPlugin()
  const provider = new NativeARProvider(options(plugin, { lidar: true }))
  await provider.start(fakeCanvas())
  for (let i = 0; i < 30; i++) plugin.emit('lidar', lidarEvent([{ x: i, y: 0, z: -1 }], 1 + i))
  const frames = provider.lidarPoints()
  assert.equal(frames.length, 8)
  assert.equal(frames[0]!.batch.xyz[0], 0, 'the oldest are the ones kept')
})

test('a stop takes the listener away and the pending batches with it, and a session that failed drops what it had gathered', async () => {
  const stopped = lidarPlugin()
  const provider = new NativeARProvider(options(stopped, { lidar: true }))
  await provider.start(fakeCanvas())
  stopped.emit('lidar', lidarEvent([{ x: 1, y: 1, z: -1 }]))
  provider.stop()
  await settle()
  assert.equal(stopped.listenerCount('lidar'), 0, 'the lidar listener is gone')
  assert.equal(provider.lidarActive(), false)
  assert.deepEqual(provider.lidarPoints(), [])
  stopped.emit('lidar', lidarEvent([{ x: 2, y: 2, z: -1 }]))
  assert.deepEqual(provider.lidarPoints(), [], 'and an event sent after the stop is not kept')

  const failed = lidarPlugin()
  const second = new NativeARProvider(options(failed, { lidar: true }))
  await second.start(fakeCanvas())
  failed.emit('lidar', lidarEvent([{ x: 1, y: 1, z: -1 }]))
  failed.emit('failed', { code: 200, domain: 'com.apple.arkit.error', message: 'world tracking failed' })
  await settle()
  assert.deepEqual(second.lidarPoints(), [])
})

test('the floor reticle needs a fresh normal pose after an interruption, timeout or late bridge event', async () => {
  const plugin = fakePlugin()
  let now = 0
  const provider = new NativeARProvider(options(plugin, { now: () => now }))
  await provider.start(fakeCanvas())
  try {
    const pose = (timestamp: number, tracking = 'normal') => plugin.emit('pose', {
      timestamp, tracking, projection: perspective(60, 0.75), transform: IDENTITY,
    })
    pose(1)
    assert.ok(provider.floorView?.())
    now = 250
    assert.equal(provider.floorView?.(), null)
    pose(1)
    assert.equal(provider.floorView?.(), null)
    pose(2, 'limited.relocalizing')
    pose(1.5)
    assert.equal(provider.trackingStatus(), 'LIMITED')
    assert.equal(provider.floorView?.(), null)
    pose(3)
    assert.ok(provider.floorView?.())
    plugin.emit('tracking', { state: 'notAvailable' })
    plugin.emit('tracking', { state: 'normal' })
    assert.equal(provider.floorView?.(), null)
    pose(4)
    assert.ok(provider.floorView?.())
  } finally {
    provider.stop()
  }
})

test('native decals render the latest pose and clear once when lost or removed, without an idle WebGL pass', async () => {
  const plugin = fakePlugin()
  let now = 0
  let next!: () => void
  const seen: number[] = []
  let clears = 0
  const renderer = {
    ...fakeRenderer(),
    render(_scene: THREE.Scene, camera: THREE.Camera) {
      camera.updateMatrixWorld()
      seen.push(camera.matrixWorld.elements[12]!)
    },
    clear() { clears++ },
  }
  const provider = new NativeARProvider(options(plugin, {
    now: () => now, createRenderer: () => renderer,
    schedule: (fn: () => void) => { next = fn; return 1 },
  }))
  await provider.start(fakeCanvas())
  const pose = (timestamp: number, x: number) => plugin.emit('pose', {
    timestamp, transform: translation(x, 1.5, 0), projection: perspective(60, 0.75), tracking: 'normal',
  })
  pose(1, 0)
  next()
  assert.deepEqual(seen, [], 'no WebGL work while the scene is empty')
  const decal = new THREE.Mesh()
  const scene = provider.getScene()!
  scene.add(decal)
  pose(1.02, 0.1)
  pose(1.04, 0.2)
  next()
  assert.deepEqual(seen, [0.2], 'render only the latest pose')
  next()
  assert.deepEqual(seen, [0.2], 'a faster display does not redraw a duplicate camera sample')
  now = 250
  next()
  next()
  assert.deepEqual(seen, [0.2], 'never render stale poses')
  assert.equal(clears, 1)
  pose(1.3, 0.3)
  next()
  assert.deepEqual(seen, [0.2, 0.3])
  scene.remove(decal)
  next()
  next()
  assert.equal(clears, 2, 'clear removed decals once')
  provider.stop()
})

test('bridge latency consumes pose freshness without removing the event from native tracking history', async () => {
  const plugin = fakePlugin()
  let now = 50
  const provider = new NativeARProvider(options(plugin, { now: () => now }))
  await provider.start(fakeCanvas())
  try {
    const pose = (timestamp: number, ageMs?: unknown) => plugin.emit('pose', {
      timestamp, ageMs, tracking: 'normal', projection: perspective(60, 0.75), transform: translation(timestamp / 10, 1.5, 0),
    })
    pose(1, 205)
    assert.equal(provider.floorView?.(), null, 'already stale when received')
    assert.equal(provider.getPose().position.x, 0.1, 'the native tracker still saw the frame')
    pose(2, 175)
    assert.ok(provider.floorView?.(), 'a fresh sample can predate the page clock origin')
    now += 26
    assert.equal(provider.floorView?.(), null, 'native queue delay and local waiting both count')
    pose(2, 0)
    assert.equal(provider.floorView?.(), null, 'duplicate delivery cannot extend the lease')
    let t = 3
    for (const age of [-1, NaN, Infinity, null, '0']) {
      pose(t++, age)
      assert.equal(provider.floorView?.(), null, 'invalid age cannot authorize placement')
    }
    pose(t)
    assert.ok(provider.floorView?.(), 'older plugins without timing metadata still work')
  } finally {
    provider.stop()
  }
})
