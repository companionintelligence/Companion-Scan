import { test } from 'node:test'
import assert from 'node:assert/strict'
import { depthPoints, WebXRDepth } from '../../../src/ar/xr-depth-points.ts'
import { depthFitsPhoto } from '../../../src/capture/coverage-depth.ts'
import { WebXRProvider } from '../../../src/ar/webxr.ts'
import {
  ChromeWorld,
  IDENTITY,
  canvasWithGl,
  installBrowserGlobals,
  installNavigator,
} from './support/chrome-xr-session.ts'

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const projectionMatrix = [1, 0, 0, 0, 0, 2, 0, 0, 0.1, 0.2, -1.001, -1, 0, 0, -0.02, 0]
const view = { projectionMatrix, transform: { matrix: [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 5, 2, 1, 1] } }
const flat = {
  width: 256,
  height: 192,
  rawValueToMeters: 0.001,
  normDepthBufferFromNormView: { matrix: identity },
  getDepthInMeters: (_u: number, _v: number) => 2,
}

test('off-centre rays recover the same metric plane through a rotated and translated eye', () => {
  const points = depthPoints(view, flat, 4)
  assert.equal(points.length, 108)
  for (const [i, p] of points.entries()) {
    const u = ((i % 12) + 0.5) / 12,
      v = (Math.floor(i / 12) + 0.5) / 9
    assert.ok(Math.abs(p.x - 3) < 1e-6)
    assert.ok(Math.abs(p.y - (2 + 1 - 2 * v + 0.2)) < 1e-6)
    assert.ok(Math.abs(p.z - (1 - 2 * (2 * u - 1 + 0.1))) < 1e-6)
  }
})

test('registered view coordinates are transformed once by the API, never clamped to an off-image edge', () => {
  const m = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 0.5, 0, 1]
  const points = depthPoints(
    view,
    {
      ...flat,
      normDepthBufferFromNormView: { matrix: m },
      getDepthInMeters(u, v) {
        assert.ok(u + 0.5 <= 1 && u >= 0 && v >= 0 && v <= 1)
        return 2 + u * 0.1
      },
    },
    4,
  )
  assert.equal(points.length, 54)
  assert.ok(Math.abs(points[0].x - (3 - (0.5 / 12) * 0.1)) < 1e-6)
})

test('no points from missing data, discontinuities, invalid pose, sensor mismatch or bad calibration', () => {
  for (const z of [0, -2, NaN, Infinity, 0.04, 15])
    assert.deepEqual(depthPoints(view, { ...flat, getDepthInMeters: () => z }, 4), [])
  let n = 0
  assert.deepEqual(depthPoints(view, { ...flat, getDepthInMeters: () => (++n % 5 ? 1 : 4) }, 4), [])
  assert.deepEqual(depthPoints(view, { ...flat, rawValueToMeters: NaN }, 4), [])
  assert.deepEqual(depthPoints(view, { ...flat, projectionMatrix, transform: { matrix: identity } }, 4), [])
  assert.deepEqual(
    depthPoints(view, { ...flat, normDepthBufferFromNormView: { matrix: identity.map(() => 0) } }, 4),
    [],
  )
  assert.deepEqual(depthPoints({ ...view, projectionMatrix: identity }, flat, 4), [])
  for (const x of [-1, NaN, 1.5]) {
    assert.deepEqual(depthPoints({ ...view, transform: { matrix: [x, ...identity.slice(1)] } }, flat, 4), [])
  }
})

test('CPU grant and live tracked frames only, bounded sampling, interrupted reads cannot leave a partial batch', () => {
  let calls = 0
  const frame = {
    getDepthInformation() {
      calls++
      return flat
    },
  } as unknown as XRFrame
  const pose = { views: [view, view] as unknown as XRView[], emulatedPosition: false }
  for (const session of [
    { depthUsage: 'gpu-optimized' },
    { depthUsage: 'cpu-optimized', enabledFeatures: [] },
    {
      get depthUsage(): string {
        throw Error('denied')
      },
    },
  ]) {
    const denied = new WebXRDepth(session)
    denied.onFrame(frame, pose, 100)
    assert.equal(denied.state, 'unavailable')
  }
  assert.equal(calls, 0)
  const depth = new WebXRDepth({ depthUsage: 'cpu-optimized' })
  depth.onFrame(frame, pose, 0)
  depth.onFrame(frame, pose, 1)
  assert.equal(calls, 1)
  depth.onFrame(frame, { ...pose, emulatedPosition: true }, 2)
  assert.deepEqual(depth.drain(), [])
  for (let i = 0; i < 100; i++) depth.onFrame(frame, pose, 3 + i * 125)
  assert.equal(depth.drain().length, 648)
  let reads = 0
  depth.onFrame(
    {
      getDepthInformation: () => ({
        ...flat,
        getDepthInMeters: () => {
          if (++reads > 50) throw Error('lost')
          return 1
        },
      }),
    } as unknown as XRFrame,
    pose,
    13000,
  )
  assert.equal(depth.state, 'uncertain')
  assert.deepEqual(depth.drain(), [])
})

test('registered native depth follows resized JPEG intrinsics and rejects cropped, changed or ARCore lenses', () => {
  const lens = { width: 640, height: 480, fx: 490, fy: 490, cx: 321, cy: 239 }
  const map = {
    width: 160,
    height: 120,
    meters: new Float32Array(160 * 120),
    registration: 'color-frame' as const,
    intrinsics: lens,
  }
  assert.ok(depthFitsPhoto(map, { width: 320, height: 240, fx: 245, fy: 245, cx: 160.5, cy: 119.5 }))
  assert.ok(!depthFitsPhoto(map, { ...lens, cx: 331 }))
  assert.ok(!depthFitsPhoto(map, { ...lens, fy: 450 }))
  assert.ok(!depthFitsPhoto({ ...map, source: 'arcore' }, lens))
  assert.ok(!depthFitsPhoto({ ...map, width: 125 }, lens))
})

installBrowserGlobals()
for (const allowed of [false, true])
  test('WebXR survey samples only during an opted-in, unpaused walk ' + allowed, async () => {
    const world = new ChromeWorld({ features: ['local-floor', 'depth-sensing'] })
    world.syncClockToPage()
    let reads = 0
    const base = world.frame.bind(world)
    world.frame = (options) => {
      const frame = base(options)
      const pose = frame.getViewerPose
      frame.getViewerPose = (ref: unknown) => ({ ...pose(ref), views: [view] })
      frame.getDepthInformation = () => {
        reads++
        return flat
      }
      return frame
    }
    Object.assign(globalThis, { location: { search: '?xrscene=on&xrdepth=on' } })
    installNavigator({ ...world.session(), depthUsage: 'cpu-optimized' })
    const provider = new WebXRProvider()
    provider.takeDepthChoice = () => allowed
    let held = false
    provider.depthHeld = () => held
    await provider.start(canvasWithGl())
    ;(provider as unknown as { renderer: { render: () => void } }).renderer.render = () => {}
    try {
      world.tick({ dtMs: 150 })
      assert.equal(reads, Number(allowed))
      const epoch = provider.getFrameEpoch()
      assert.equal(provider.takeDepthPoints(epoch).length, allowed ? 108 : 0)
      // A short review opens and closes between scanner polls. Clear the old
      // batch, avoid reading the held frame and sample afresh after resuming.
      world.tick({ dtMs: 150 })
      held = true
      world.tick({ dtMs: 150 })
      held = false
      assert.equal(reads, allowed ? 2 : 0)
      assert.deepEqual(provider.takeDepthPoints(epoch), [])
      world.tick({ dtMs: 150 })
      assert.equal(provider.takeDepthPoints(epoch).length, allowed ? 108 : 0)
      // A review can also open just before a poll, ahead of the next XR frame.
      world.tick({ dtMs: 150 })
      held = true
      assert.deepEqual(provider.takeDepthPoints(epoch), [])
      held = false
      world.tick({ dtMs: 150 })
      world.reset({ position: { x: 2, y: 0, z: 0 }, orientation: IDENTITY })
      assert.deepEqual(provider.takeDepthPoints(provider.getFrameEpoch()), [])
      world.tick({ dtMs: 150 })
      assert.deepEqual(provider.takeDepthPoints(epoch), [])
    } finally {
      provider.stop()
    }
    assert.equal(provider.depthState, undefined)
  })
