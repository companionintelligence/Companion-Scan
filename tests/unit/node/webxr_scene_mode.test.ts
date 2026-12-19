/**
 * The WebXR provider in scene mode (`?xrscene=on`, which /quest.html sets), through its own frame loop on the runtime
 * stand-in of support/chrome-xr-session.ts, with planes added to its frames in the shape of the Plane Detection draft:
 * what the session asks for in each mode, that the room it reads becomes `sceneGraph`, that a session with no hit-test
 * fills the point cloud from the room, that the room outlives the session, and the headset's capture aspect and image
 * points (src/ar/webxr.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/webxr_scene_mode.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWebXRProvider, WebXRProvider } from '../../../src/ar/webxr.ts'
import { ChromeSpace, ChromeWorld, IDENTITY, canvasWithGl, installBrowserGlobals, installNavigator, video, xr } from './support/chrome-xr-session.ts'

installBrowserGlobals()

type Context = { mock: { method: (o: object, m: string, i: (...args: never[]) => void) => unknown } }

/** The page address the provider reads its mode and camera model from. */
function address(search: string): void {
  ;(globalThis as { location?: unknown }).location = { search }
}

/** A floor 4 × 4 m around the origin, as the runtime would list it, and the frames that carry it. */
function withFloor(world: ChromeWorld, options: { label?: string; views?: number } = {}): { space: ChromeSpace; plane: Record<string, unknown> } {
  const space = new ChromeSpace('plane')
  const plane: Record<string, unknown> = {
    planeSpace: space,
    polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]].map(([x, z]) => ({ x, y: 0, z, w: 1 })),
    orientation: 'horizontal',
    lastChangedTime: 5,
    semanticLabel: options.label ?? 'floor',
  }
  const base = world.frame.bind(world)
  world.frame = (frameOptions) => {
    const frame = base(frameOptions)
    const getPose = frame.getPose
    frame.getPose = (target: unknown, ref: unknown) =>
      target === space ? { transform: { position: { x: 0, y: 0, z: 0 }, orientation: { ...IDENTITY } } } : getPose(target, ref)
    frame.detectedPlanes = new Set([plane])
    frame.detectedMeshes = new Set()
    if (options.views) {
      // A headset: two views, each with a symmetric 90° projection, at the viewer.
      const getViewerPose = frame.getViewerPose
      frame.getViewerPose = (ref: unknown) => {
        const pose = getViewerPose(ref)
        if (!pose) return pose
        const projectionMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0])
        const matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1])
        return { ...pose, views: Array.from({ length: options.views! }, () => ({ projectionMatrix, transform: { matrix } })) }
      }
    }
    return frame
  }
  return { space, plane }
}

async function started(t: Context, world: ChromeWorld, search: string, session: unknown = world.session()): Promise<{ provider: WebXRProvider; logs: string[]; warnings: string[] }> {
  const logs: string[] = []
  const warnings: string[] = []
  t.mock.method(console, 'log', (...args: unknown[]) => { logs.push(args.join(' ')) })
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.join(' ')) })
  t.mock.method(console, 'info', () => {})
  address(search)
  world.syncClockToPage()
  installNavigator(session)
  const provider = new WebXRProvider()
  await provider.start(canvasWithGl())
  // The frame loop draws through three.js on a GL stand-in; what is drawn is not what this file is about.
  ;(provider as unknown as { renderer: { render: () => void } }).renderer.render = () => {}
  return { provider, logs, warnings }
}

const SCENE_FEATURES = ['local-floor', 'plane-detection', 'mesh-detection', 'anchors']

for (const granted of [false, true]) {
  test(`session controls follow the actual DOM overlay grant (${granted}) and reset on stop`, async (t) => {
    const world = new ChromeWorld({ features: SCENE_FEATURES })
    const session = { ...world.session(), domOverlayState: granted ? { type: 'screen' } : null }
    const { provider } = await started(t, world, '?ar=webxr&xrscene=on', session)
    assert.ok(xr.requests[0]!.options.optionalFeatures?.includes('dom-overlay'))
    assert.equal(provider.requiresImmersiveControls, !granted)
    provider.stop()
    assert.equal(provider.requiresImmersiveControls, false)
  })
}

function browserWithModes(session: unknown, supports: (mode: string) => boolean): string[] {
  installNavigator(session)
  const probes: string[] = []
  Object.assign(navigator.xr!, {
    isSessionSupported: async (mode: string) => {
      probes.push(mode)
      return supports(mode)
    },
  })
  return probes
}

test('a headset opening Scan directly asks for optional hit-test in one AR request on the tap', async (t) => {
  const world = new ChromeWorld({ features: ['viewer', 'local', 'local-floor', 'anchors'] })
  world.syncClockToPage()
  address('?ar=webxr&xrdepth=on&xrcam=on')
  const logs: string[] = []
  t.mock.method(console, 'log', (...args: unknown[]) => { logs.push(args.join(' ')) })
  const probes = browserWithModes({ ...world.session(), environmentBlendMode: 'alpha-blend' }, () => true)
  const provider = await createWebXRProvider()
  assert.deepEqual(probes, ['immersive-ar', 'immersive-vr'])
  assert.equal(xr.requests.length, 0, 'the support probe opens no session')
  const starting = provider.start(canvasWithGl())
  assert.equal(xr.requests.length, 1, 'the session request runs before yielding user activation')
  await starting
  assert.deepEqual(xr.requests.map(r => r.mode), ['immersive-ar'])
  assert.deepEqual(xr.requests[0]!.options.requiredFeatures, [])
  assert.deepEqual(xr.requests[0]!.options.optionalFeatures, ['local-floor', 'hit-test', 'anchors', 'plane-detection', 'mesh-detection', 'dom-overlay', 'hand-tracking'])
  assert.ok(logs.some(l => l.includes('mode scene;') && l.includes('blend alpha-blend')))
  provider.stop()
})

test('AR only, a refused headset probe and an explicit opt-out keep the phone requirements', async () => {
  for (const choice of ['AR only', 'VR probe failed', 'explicit off']) {
    address(choice === 'explicit off' ? '?xrscene=off' : '')
    const probes = browserWithModes(new ChromeWorld().session(), mode => {
      if (mode === 'immersive-ar') return true
      if (choice === 'VR probe failed') throw new Error('No answer')
      return choice === 'explicit off'
    })
    const provider = await createWebXRProvider()
    await provider.start(canvasWithGl())
    assert.deepEqual(xr.requests[0]!.options.requiredFeatures, ['hit-test'], choice)
    if (choice === 'explicit off') assert.deepEqual(probes, ['immersive-ar'])
    provider.stop()
  }
})

test('VR alone never opens a capture session, and an opaque AR session ends before the camera opens', async () => {
  address('')
  browserWithModes(null, mode => mode === 'immersive-vr')
  await assert.rejects(createWebXRProvider(), /immersive-ar session not supported/)
  assert.deepEqual(xr.requests, [])
  let ends = 0
  let cameras = 0
  browserWithModes({ environmentBlendMode: 'opaque', end: async () => { ends++ } }, () => true)
  Object.assign(navigator.mediaDevices, { getUserMedia: async () => { cameras++ } })
  const provider = await createWebXRProvider()
  await assert.rejects(provider.start(canvasWithGl()), { name: 'NotSupportedError' })
  assert.deepEqual(xr.requests.map(r => r.mode), ['immersive-ar'])
  assert.equal(ends, 1)
  assert.equal(cameras, 0)
  assert.equal(provider.isTracking(), false)
})

test('phone mode asks for its features, logs what was granted, and has no scene', async (t) => {
  const world = new ChromeWorld({ features: ['local-floor', 'anchors', 'plane-detection'] })
  const { provider, logs } = await started(t, world, '')
  assert.deepEqual(xr.requests[0]!.options.requiredFeatures, ['hit-test'])
  assert.deepEqual(xr.requests[0]!.options.optionalFeatures, ['dom-overlay', 'local-floor', 'anchors', 'camera-access'])
  assert.equal(provider.sceneGraph, undefined, 'phone mode never reads planes, whatever the browser granted')
  const line = logs.filter((l) => l.startsWith('[webxr] session:'))
  assert.equal(line.length, 1, 'logged once')
  assert.match(line[0]!, /mode phone; asked required \[hit-test\] optional \[dom-overlay, local-floor, anchors, camera-access\]; granted \[local-floor, anchors, plane-detection\]/)
  provider.stop()
})

test('scene mode requires nothing, asks for the room, and logs what the browser granted', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  const { provider, logs } = await started(t, world, '?ar=webxr&xrscene=on')
  const options = xr.requests[0]!.options
  assert.deepEqual(options.requiredFeatures, [])
  assert.deepEqual(options.optionalFeatures, ['local-floor', 'hit-test', 'anchors', 'plane-detection', 'mesh-detection', 'dom-overlay', 'hand-tracking'])
  assert.ok(options.domOverlay, 'the overlay root is still given')
  assert.equal(options.depthSensing, undefined)
  assert.ok(logs.some((l) => l.startsWith('[webxr] session: mode scene;') && l.includes('granted [local-floor, plane-detection, mesh-detection, anchors]')))
  provider.stop()
})

test('?xrdepth=on and ?xrcam=on add depth sensing, with its preferences, and camera access', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  const { provider } = await started(t, world, '?xrscene=on&xrdepth=on&xrcam=on')
  const options = xr.requests[0]!.options
  assert.deepEqual((options.optionalFeatures as string[]).slice(-2), ['depth-sensing', 'camera-access'])
  assert.deepEqual(options.depthSensing, { usagePreference: ['cpu-optimized', 'gpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32', 'unsigned-short'] })
  provider.stop()
})

test('the planes the frames carry become sceneGraph, in the local-floor frame, and feed the point cloud when there is no hit-test', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  withFloor(world)
  const { provider, warnings } = await started(t, world, '?xrscene=on')
  const scene = provider.sceneGraph
  assert.ok(scene, 'granted plane-detection: there is a scene')
  for (let i = 0; i < 3; i++) world.tick({ dtMs: 120 })
  assert.deepEqual(scene.counts(), { planes: 1, meshes: 0, volumes: 0 })
  const snap = scene.snapshot()
  assert.equal(snap.referenceSpace, 'local-floor')
  assert.equal(snap.planes[0]!.semanticLabel, 'floor')
  assert.equal(snap.floorY, 0)
  assert.deepEqual(snap.enabledFeatures, SCENE_FEATURES)
  // The stand-in session has no requestHitTestSource: the probe grid is off, and the floor's points take its place.
  assert.ok(warnings.some((w) => w.includes('hit-test unavailable')))
  const points = provider.featurePoints()
  assert.ok(points.length > 50, `${points.length} points from the floor`)
  assert.ok(points.every((p) => p.y === 0 && Math.abs(p.x) <= 2 && Math.abs(p.z) <= 2))
  world.tick({ dtMs: 120 })
  assert.equal(provider.featurePoints().length, 0, 'each change gives its points once')
  provider.stop()
})

test('a session whose browser grants hit-test but not here: no probe is asked for', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  const session = world.session()
  let probes = 0
  session.requestHitTestSource = () => {
    probes++
    return Promise.reject(Object.assign(new Error('not granted'), { name: 'NotSupportedError' }))
  }
  withFloor(world)
  const { provider, warnings } = await started(t, world, '?xrscene=on', session)
  for (let i = 0; i < 3; i++) world.tick({ dtMs: 120 })
  assert.equal(probes, 0)
  assert.ok(warnings.some((w) => w.includes('hit-test not granted')))
  assert.ok(provider.featurePoints().length > 0, 'and the room fills the point cloud instead')
  provider.stop()
})

test('a scene-mode session granted neither detection has no scene', async (t) => {
  const world = new ChromeWorld({ features: ['local-floor', 'anchors'] })
  const { provider } = await started(t, world, '?xrscene=on')
  assert.equal(provider.sceneGraph, undefined)
  provider.stop()
})

test('the room outlives its session, for an export made after AR, and the next session has its own', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  withFloor(world)
  const { provider } = await started(t, world, '?xrscene=on')
  world.tick({ dtMs: 120 })
  const first = provider.sceneGraph
  assert.equal(first?.counts().planes, 1)
  provider.stop()
  assert.equal(provider.sceneGraph, first, 'still there after stop()')
  assert.equal(first?.snapshot().referenceSpace, 'local-floor', 'and still says which frame it is in')
  assert.equal(first?.roomSetupAvailable, false, 'but no room setup without a session')
  const next = new ChromeWorld({ features: SCENE_FEATURES })
  installNavigator(next.session())
  await provider.start(canvasWithGl())
  assert.notEqual(provider.sceneGraph, first)
  assert.equal(provider.sceneGraph?.counts().planes, 0)
  provider.stop()
})

test('on a headset, a capture\'s aspect is the video\'s, and with a camera model an image point is its own', async (t) => {
  const FRAME = { width: 640, height: 480 }
  const PORTRAIT = { width: 360, height: 640 }
  video.videoWidth = 1280
  video.videoHeight = 720
  try {
    const world = new ChromeWorld({ features: SCENE_FEATURES })
    withFloor(world, { views: 2 })
    const { provider } = await started(t, world, '?xrscene=on&camfov=64')
    world.tick({ dtMs: 120 })
    assert.equal(provider.getCameraAspect(), 1280 / 720, 'the companion video\'s')
    assert.equal(provider.getCameraFovY(), 64, 'the model\'s')
    assert.deepEqual(provider.imagePointToHitTestPoint(0.25, 0.5, FRAME, PORTRAIT), { x: 0.25, y: 0.5 }, 'no window cover-crop')
    provider.stop()

    // Without a model the frame is posed by the eyes: the window mapping stays, and the aspect is still the video's.
    const bare = new ChromeWorld({ features: SCENE_FEATURES })
    withFloor(bare, { views: 2 })
    const plain = await started(t, bare, '?xrscene=on')
    bare.tick({ dtMs: 120 })
    assert.equal(plain.provider.getCameraAspect(), 1280 / 720)
    assert.equal(plain.provider.getCameraFovY(), 90, 'the eyes\' projection')
    const mapped = plain.provider.imagePointToHitTestPoint(0.25, 0.5, FRAME, PORTRAIT)
    assert.ok(Math.abs(mapped.x - -1 / 10.8) < 1e-9, 'the window cover-crop, as before')
    plain.provider.stop()

    // A phone (one view) keeps the view's aspect.
    const phone = new ChromeWorld({ features: SCENE_FEATURES })
    withFloor(phone, { views: 1 })
    const one = await started(t, phone, '?xrscene=on&camfov=64')
    phone.tick({ dtMs: 120 })
    assert.equal(one.provider.getCameraAspect(), 1)
    one.provider.stop()
  } finally {
    video.videoWidth = 4
    video.videoHeight = 4
  }
})

test('the panel\'s camera line reads the companion stream: live while it moves, stalled once frozen, off without one', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  const { provider } = await started(t, world, '?xrscene=on')
  const state = (ms: number) => (provider as unknown as { companionCameraState(ms: number): string }).companionCameraState(ms)
  world.tick()
  world.tick()
  assert.equal(state(world.time), 'live')
  // The video stops: its currentTime stands still while the frames go on, for 600 ms.
  const frozen = video.currentTime
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => frozen, set: () => {} })
  try {
    world.tick({ dtMs: 16 })
    world.tick({ dtMs: 300 })
    assert.equal(state(world.time), 'live', 'under the 500 ms margin')
    world.tick({ dtMs: 300 })
    assert.equal(state(world.time), 'stalled')
  } finally {
    Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, enumerable: true, value: frozen })
  }
  provider.stop()
  assert.equal(state(world.time), 'off')
})

test('a reference space reset immediately clears the exported scene until a fresh frame locates it', async (t) => {
  const world = new ChromeWorld({ features: SCENE_FEATURES })
  withFloor(world)
  const { provider } = await started(t, world, '?xrscene=on')
  try {
    const scene = provider.sceneGraph!
    world.tick({ dtMs: 120 })
    const epoch = scene.snapshot().planes[0]!.epoch
    world.reset({ position: { x: 5, y: 0, z: 0 }, orientation: IDENTITY })
    assert.deepEqual(scene.snapshot().planes, [], 'an immediate export cannot use the old origin')
    world.tick({ dtMs: 10 })
    assert.equal(scene.snapshot().planes.length, 1)
    assert.notEqual(scene.snapshot().planes[0]!.epoch, epoch)
  } finally {
    provider.stop()
  }
})
