/**
 * The web scanner's one client: which web runtime it starts (webRuntimeOrder), and the hand-over from the first to the
 * second when the first does not start (FallbackARProvider).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/web_runtime_fallback.test.ts
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { FallbackARProvider } from '../../../src/ar/fallback-provider.ts'
import type { ARProvider } from '../../../src/ar/provider.ts'
import { webRuntimeOrder } from '../../../src/ar/runtime-select.ts'

test('WebXR first where the browser has an immersive AR session, else 8th Wall; a forced choice leads', () => {
  assert.deepEqual(webRuntimeOrder(null, true), ['webxr', '8thwall'])
  assert.deepEqual(webRuntimeOrder(null, false), ['8thwall', 'webxr'])
  assert.deepEqual(webRuntimeOrder('webxr', false), ['webxr'], '?ar=webxr is WebXR alone, whatever the browser says')
  assert.deepEqual(webRuntimeOrder('webxr', true), ['webxr'])
  assert.deepEqual(webRuntimeOrder('8thwall', true), ['8thwall', 'webxr'])
})

/** A runtime that records what it was asked, with the members given added. */
function runtime(name: string, extra: Record<string, unknown> = {}): ARProvider & { log: string[] } {
  const log: string[] = []
  return {
    log,
    start: async () => { log.push(`${name}:start`) },
    stop: () => { log.push(`${name}:stop`) },
    getPose: () => ({ position: { x: name === 'first' ? 1 : 2, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    isTracking: () => true,
    trackingStatus: () => 'NORMAL',
    hitTest: () => null,
    featurePoints: () => [],
    getCameraFovY: () => 60,
    getCameraAspect: () => 1,
    captureFrame: async () => { throw new Error('not asked here') },
    ...extra,
  } as unknown as ARProvider & { log: string[] }
}

const failing = (name: string, message: string, extra: Record<string, unknown> = {}) => {
  const provider = runtime(name, extra)
  provider.start = async () => { provider.log.push(`${name}:start`); throw new Error(message) }
  return provider
}

const quiet = (t: TestContext) => t.mock.method(console, 'warn', () => {})
const canvas = {} as HTMLCanvasElement

test('a first runtime that starts is the one used, and the other is never built', async (t) => {
  quiet(t)
  let built = 0
  const first = runtime('first')
  const provider = new FallbackARProvider(first, async () => { built++; return runtime('second') })
  await provider.start(canvas)
  assert.equal(provider.runtime(), first)
  assert.equal(provider.getPose().position.x, 1)
  assert.equal(built, 0)
})

test('a first runtime that does not start is replaced, and what was registered before the start follows', async (t) => {
  quiet(t)
  const heard: string[] = []
  const listening = (name: string) => ({
    onFrameDiscontinuity: (listener: (e: unknown) => void) => {
      heard.push(`${name}:on`)
      void listener
      return () => { heard.push(`${name}:off`) }
    },
    onPreflightVerdict: () => { heard.push(`${name}:verdict`) },
  })
  const second = runtime('second', listening('second'))
  const provider = new FallbackARProvider(failing('first', 'no session', listening('first')), async () => second)
  provider.onPreflightVerdict(() => {})
  const off = provider.onFrameDiscontinuity(() => {})
  await provider.start(canvas)
  assert.equal(provider.runtime(), second)
  assert.deepEqual(second.log, ['second:start'])
  assert.equal(provider.getPose().position.x, 2)
  assert.deepEqual(heard, ['first:verdict', 'first:on', 'first:off', 'second:verdict', 'second:on'])
  off()
  assert.equal(heard.at(-1), 'second:off', 'the listener comes off the runtime it is on now')
})

test('when neither starts, the first failure is the one reported, unless only the second was refused the camera', async (t) => {
  quiet(t)
  const both = new FallbackARProvider(failing('first', 'immersive-ar refused'), async () => failing('second', 'no gyroscope'))
  await assert.rejects(both.start(canvas), (e: Error) => e.message === 'immersive-ar refused' && (e.cause as Error).message === 'no gyroscope')
  const camera = new FallbackARProvider(failing('first', 'immersive-ar refused'), async () => failing('second', 'Camera permission was denied'))
  await assert.rejects(camera.start(canvas), { message: 'Camera permission was denied' })
  const unbuilt = new FallbackARProvider(failing('first', 'immersive-ar refused'), async () => { throw new Error('the AR engine did not load') })
  await assert.rejects(unbuilt.start(canvas), { message: 'immersive-ar refused' })
})

test('a stop while the start is under way means nothing takes over', async (t) => {
  quiet(t)
  let built = 0
  let refuse: (e: Error) => void = () => {}
  const first = runtime('first')
  first.start = () => new Promise<void>((_resolve, reject) => { refuse = reject })
  const provider = new FallbackARProvider(first, async () => { built++; return runtime('second') })
  const starting = provider.start(canvas)
  provider.stop()
  refuse(new Error('the session was ended'))
  await starting
  assert.equal(built, 0)
  assert.equal(provider.runtime(), first)
})

test('the optional members are the running runtime\'s: absent where it has none, its own where it does', async (t) => {
  quiet(t)
  const second = runtime('second', { onCameraFrame: () => 'second feed', scaleKind: () => 'metric' })
  const provider = new FallbackARProvider(failing('first', 'no', { captureKeyframe: async () => 'first keyframe' }), async () => second)
  assert.equal(typeof provider.captureKeyframe, 'function')
  assert.equal(provider.onCameraFrame, undefined)
  assert.equal(provider.scaleKind, undefined)
  assert.equal(provider.getFrameEpoch, undefined)
  await provider.start(canvas)
  assert.equal(provider.captureKeyframe, undefined)
  assert.equal(provider.onCameraFrame?.(() => {}, { maxHz: 1 }) as unknown, 'second feed')
  assert.equal(provider.scaleKind?.(), 'metric')
})

test('the picture-to-hit-test mapping is the running runtime\'s own when it has one', () => {
  const identity = runtime('first', { imagePointToHitTestPoint: (x: number, y: number) => ({ x, y }) })
  assert.deepEqual(new FallbackARProvider(identity, async () => identity).imagePointToHitTestPoint(0.2, 0.3, { width: 4, height: 2 }, { width: 2, height: 4 }), { x: 0.2, y: 0.3 })
  const plain = runtime('first')
  const cropped = new FallbackARProvider(plain, async () => plain).imagePointToHitTestPoint(0.2, 0.3, { width: 400, height: 200 }, { width: 200, height: 400 })
  assert.notDeepEqual(cropped, { x: 0.2, y: 0.3 }, 'the cover crop of a landscape picture on a portrait screen')
})
