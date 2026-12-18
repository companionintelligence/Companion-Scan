/**
 * The native apps' planes (src/ar/native-scene.ts), and how the native provider (src/ar/native.ts) listens for them: only
 * where the plugin's capabilities say it sends them. The events are in the shape ScanARRenderer.java and
 * ScanARPlugin.swift send: an id, the plane type, the centre pose and the outline in the plane's x, z, and from ARKit what
 * the surface is, when it says.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/native_scene.test.ts
 */
import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { MAX_NATIVE_POLYGON_VERTICES, NativeScene } from '../../../src/ar/native-scene.ts'
import { phoneFloorHit } from '../../../src/ar/floor-mark.ts'
import { NativeARProvider } from '../../../src/ar/native.ts'
import type { NativePlane, NativePlanesEvent } from '../../../src/ar/native-bridge.ts'
import { fakeCanvas, fakePlugin, providerOptions, ScriptedPhone } from './support/fake-scan-ar.ts'

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps
const S = Math.SQRT1_2
const SQUARE = [-1, -1, 1, -1, 1, 1, -1, 1]

function planeOf(id: string, type: string, position: number[], rotation: number[] = [0, 0, 0, 1], polygon: number[] = SQUARE): NativePlane {
  return { id, type, position, rotation, polygon }
}

function event(planes: NativePlane[], subsumed?: string[], timestamp = 101): NativePlanesEvent {
  return { timestamp, planes, ...(subsumed ? { subsumed } : {}) }
}

/** A floor at 0, a desk top at 0.75 m, a wall facing the room, and a ceiling. */
const ROOM = [
  planeOf('arplane-1', 'HORIZONTAL_UPWARD_FACING', [0, 0.02, -1]),
  planeOf('arplane-2', 'HORIZONTAL_UPWARD_FACING', [0.5, 0.75, -1.5], [0, 0, 0, 1], [-0.4, -0.3, 0.4, -0.3, 0.4, 0.3, -0.4, 0.3]),
  planeOf('arplane-3', 'VERTICAL', [0, 1.2, -3], [S, 0, 0, S]),
  planeOf('arplane-4', 'HORIZONTAL_DOWNWARD_FACING', [0, 2.5, -1], [1, 0, 0, 0]),
]

test('ARCore planes as scene planes: tags from the type and the height above the lowest upward plane, the type kept raw', () => {
  const scene = new NativeScene()
  scene.onPlanes(event(ROOM), 4)
  const snap = scene.snapshot()
  assert.equal(snap.source, 'arcore')
  assert.deepEqual(snap.planes.map((p) => [p.id, p.semanticLabel, p.orientation]), [
    ['arplane-1', 'floor', 'horizontal'],
    ['arplane-2', null, 'horizontal'],
    ['arplane-3', 'wall', 'vertical'],
    ['arplane-4', 'ceiling', 'horizontal'],
  ])
  assert.equal(snap.planes[1]!.rawSemanticLabel, 'HORIZONTAL_UPWARD_FACING', 'a raised surface is not guessed to be a table')
  assert.ok(near(snap.floorY!, 0.02))
  assert.ok(near(snap.ceilingY!, 2.5))
  assert.ok(near(snap.planes[0]!.areaM2, 4))
  assert.equal(snap.planes[0]!.epoch, 4)
  // The wall's local (x, 0, z) is world (x, 1.2 - z, -3).
  const [x, y, z] = snap.planes[2]!.outline[0]!
  assert.ok(near(x, -1) && near(y, 2.2) && near(z, -3), JSON.stringify(snap.planes[2]!.outline[0]))
  assert.deepEqual(snap.meshes, [])
  assert.deepEqual(snap.volumes, [])
  assert.deepEqual(scene.counts(), { planes: 4, meshes: 0, volumes: 0 })
  assert.equal(scene.roomSetupAvailable, false)
  assert.equal(scene.meshGeometry('arplane-1'), null)
})

test('the floor follows the lowest upward plane as the room is walked', () => {
  const scene = new NativeScene()
  scene.onPlanes(event([planeOf('arplane-2', 'HORIZONTAL_UPWARD_FACING', [0, 0.75, -1])]), 0)
  assert.equal(scene.snapshot().planes[0]!.semanticLabel, 'floor', 'the only upward plane is taken for the floor')
  scene.onPlanes(event([planeOf('arplane-5', 'HORIZONTAL_UPWARD_FACING', [0, 0, -2])]), 0)
  const tags = Object.fromEntries(scene.snapshot().planes.map((p) => [p.id, p.semanticLabel]))
  assert.deepEqual(tags, { 'arplane-2': null, 'arplane-5': 'floor' }, 'a lower one arrives: the first is a raised surface now')
})

test('a plane the plugin stops sending stays; one it names as subsumed goes', () => {
  const scene = new NativeScene()
  scene.onPlanes(event(ROOM), 0)
  scene.onPlanes(event([ROOM[0]!]), 0)
  assert.equal(scene.counts().planes, 4, 'paused or stopped planes are kept: the scan keeps what was seen')
  scene.onPlanes(event([ROOM[0]!], ['arplane-2', 'arplane-unknown']), 0)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.id), ['arplane-1', 'arplane-3', 'arplane-4'])
})

test('listeners hear of a change, and not of an event that changed nothing past a centimetre', () => {
  const scene = new NativeScene()
  let heard = 0
  const off = scene.onChange(() => { heard++ })
  scene.onPlanes(event(ROOM), 0)
  assert.equal(heard, 1)
  scene.onPlanes(event(ROOM), 0)
  assert.equal(heard, 1, 'the same planes again are not news')
  scene.onPlanes(event([planeOf('arplane-1', 'HORIZONTAL_UPWARD_FACING', [0, 0.025, -1])]), 0)
  assert.equal(heard, 1, '5 mm is jitter')
  scene.onPlanes(event([planeOf('arplane-1', 'HORIZONTAL_UPWARD_FACING', [0, 0.02, -1], [0, 0, 0, 1], [-1.5, -1, 1, -1, 1, 1, -1, 1])]), 0)
  assert.equal(heard, 2, 'a grown outline is')
  scene.onPlanes(event([], ['arplane-4']), 0)
  assert.equal(heard, 3, 'a subsumed plane is')
  off()
  scene.clear()
  assert.equal(heard, 3)
  assert.equal(scene.counts().planes, 0)
})

for (const source of ['arkit', 'arcore'] as const) {
  test(source + ' refreshes even a stationary floor in a new epoch and ignores late old plane batches', () => {
    for (const shift of [0, 0.002]) {
      const scene = new NativeScene(source)
      let updates = 0
      scene.onChange(() => { updates++ })
      const plane = (y: number) => planeOf('floor', 'HORIZONTAL_UPWARD_FACING', [0, y, -1])
      scene.onPlanes(event([plane(0)]), 3)
      scene.onPlanes(event([plane(shift)]), 4)
      assert.equal(updates, 2)
      const current = scene.snapshot()
      assert.equal(current.planes[0]!.epoch, 4)
      assert.equal(current.floorY, shift)
      assert.ok(phoneFloorHit(current, 4, { x: 0, y: shift, z: -1 }))
      assert.equal(phoneFloorHit(current, 3, { x: 0, y: shift, z: -1 }), null)
      scene.onPlanes(event([plane(shift + 0.002)]), 4)
      scene.onPlanes(event([plane(-1), ROOM[2]!]), 3)
      scene.onPlanes(event([], ['floor']), 3)
      assert.equal(updates, 2)
      assert.deepEqual(scene.snapshot(), current)
      scene.clear()
      scene.onPlanes(event([plane(-1)]), 0)
      assert.equal(scene.snapshot().floorY, -1)
    }
  })
}

test('a plane not in the plugin\'s shape is dropped, said once, and the rest are kept', (t) => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.join(' ')) })
  const scene = new NativeScene()
  scene.onPlanes(event([
    planeOf('', 'VERTICAL', [0, 1, -2]),
    planeOf('arplane-9', 'SIDEWAYS', [0, 1, -2]),
    planeOf('arplane-10', 'VERTICAL', [0, Number.NaN, -2]),
    planeOf('arplane-11', 'VERTICAL', [0, 1, -2], [0, 0, 0, 0]),
    planeOf('arplane-12', 'VERTICAL', [0, 1, -2], [0, 0, 0, 1], [0, 0, 1, 0]),
    planeOf('arplane-13', 'VERTICAL', [0, 1, -2], [0, 0, 0, 1], [0, 0, 1, 0, 1]),
    ROOM[0]!,
  ]), 0)
  assert.deepEqual(scene.snapshot().planes.map((p) => p.id), ['arplane-1'])
  assert.equal(warnings.length, 1)
  scene.onPlanes(null, 0)
  scene.onPlanes({ timestamp: 1, planes: 'nope' } as unknown as NativePlanesEvent, 0)
  assert.equal(scene.counts().planes, 1)
})

test('a polygon past the cap is thinned, and the closing vertex is not kept twice', () => {
  const ring: number[] = []
  for (let i = 0; i < 300; i++) ring.push(Math.cos((2 * Math.PI * i) / 300), Math.sin((2 * Math.PI * i) / 300))
  const scene = new NativeScene()
  scene.onPlanes(event([planeOf('arplane-1', 'HORIZONTAL_UPWARD_FACING', [0, 0, 0], [0, 0, 0, 1], ring)]), 0)
  assert.equal(scene.snapshot().planes[0]!.polygon.length, MAX_NATIVE_POLYGON_VERTICES)
  scene.onPlanes(event([planeOf('arplane-2', 'HORIZONTAL_UPWARD_FACING', [0, 0, 0], [0, 0, 0, 1], [...SQUARE, -1, -1])]), 0)
  assert.equal(scene.snapshot().planes[1]!.polygon.length, 4)
})

// ─── The provider ───────────────────────────────────────────────────────────

/** The fake plugin answering as the Android plugin does: ARCore, with planes. */
function androidPlugin() {
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ platform: 'android', engine: 'arcore', supported: true, depth: false, planes: true })
  return plugin
}

test('the Android plugin\'s planes reach the provider\'s sceneGraph, in the epoch of their frame', async () => {
  const plugin = androidPlugin()
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  assert.equal(plugin.listenerCount('planes'), 1)
  const scene = provider.sceneGraph
  assert.ok(scene, 'a native session with planes has a scene')
  const phone = new ScriptedPhone(plugin)
  phone.walk(3)
  plugin.emit('planes', event(ROOM, undefined, phone.t))
  assert.equal(scene.counts().planes, 4)
  assert.equal(scene.snapshot().planes[0]!.epoch, provider.getFrameEpoch!())
  provider.stop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(plugin.removed, 8, 'the planes listener goes with the other seven')
  assert.equal(provider.sceneGraph, scene, 'kept after the session, for an export made after it')
  plugin.emit('planes', event([planeOf('arplane-7', 'VERTICAL', [2, 1, 0], [S, 0, 0, S])]))
  assert.equal(scene.counts().planes, 4, 'nothing is read once the session has stopped')
  await provider.start(fakeCanvas())
  assert.notEqual(provider.sceneGraph, scene, 'a new session has a new scene')
  assert.equal(provider.sceneGraph?.counts().planes, 0)
  provider.stop()
})

test('ARKit\'s planes: its own name for a surface is the tag, and the scene says ARKit', () => {
  const scene = new NativeScene('arkit')
  scene.onPlanes(event([
    { ...ROOM[0]!, semantic: 'floor' },
    { ...ROOM[1]!, semantic: 'table' },
    { ...ROOM[2]!, semantic: 'window' },
    { ...ROOM[3]!, semantic: 'sofa' },
  ]), 0)
  const snap = scene.snapshot()
  assert.equal(snap.source, 'arkit')
  assert.equal(snap.referenceSpace, 'arkit-world')
  assert.deepEqual(snap.planes.map((p) => [p.semanticLabel, p.rawSemanticLabel, p.source]), [
    ['floor', 'floor', 'arkit'],
    ['table', 'table', 'arkit'],
    ['window', 'window', 'arkit'],
    // A name the page does not take is left to the type and height rule.
    ['ceiling', 'HORIZONTAL_DOWNWARD_FACING', 'arkit'],
  ])
  // ARKit naming a plane later is news, even when it has not moved.
  scene.onPlanes(event([{ ...ROOM[2]!, semantic: 'wall' }]), 0)
  assert.equal(scene.snapshot().planes[2]!.semanticLabel, 'wall')
})

test('an iPhone plugin that says it sends planes: ARKit\'s scene', async () => {
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, planes: true })
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  assert.equal(plugin.listenerCount('planes'), 1)
  plugin.emit('planes', event(ROOM))
  assert.equal(provider.sceneGraph?.snapshot().source, 'arkit')
  provider.stop()
})

test('ARKit relocalization requires a new floor observation, then accepts an unchanged floor in the new frame', async () => {
  const plugin = fakePlugin()
  plugin.capabilities = async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, planes: true })
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  try {
    const phone = new ScriptedPhone(plugin)
    phone.walk(60)
    const oldTime = phone.t
    const floor = { ...ROOM[0]!, semantic: 'floor' }
    const scene = provider.sceneGraph!
    const aim = () => phoneFloorHit(scene.snapshot(), provider.getFrameEpoch!(), { x: 0, y: 0.02, z: -1 })
    plugin.emit('planes', event([floor], undefined, oldTime))
    assert.equal(aim()?.epoch, 0)
    phone.walk(5, 0, 'limited.relocalizing')
    phone.frameAfter(1 / 30)
    assert.equal(provider.getFrameEpoch!(), 1)
    assert.equal(aim(), null)
    // Bridge delivery can lag behind the pose that established the current epoch.
    plugin.emit('planes', event([], [floor.id], oldTime))
    assert.equal(scene.counts().planes, 1)
    plugin.emit('planes', event([floor, ROOM[2]!], undefined, phone.t))
    assert.equal(aim()?.epoch, 1)
    plugin.emit('planes', event([], [floor.id], oldTime))
    assert.equal(aim()?.epoch, 1)
  } finally {
    provider.stop()
  }
})

test('a plugin that says nothing of planes: no listener and no scene', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  assert.equal(plugin.listenerCount('planes'), 0)
  assert.equal(provider.sceneGraph, undefined)
  provider.stop()
})

test('after a hand-over the scene is the web runtime\'s', async (t) => {
  // The hand-over logs why the native session did not start; that line is not what this test is about.
  t.mock.method(console, 'warn', () => {})
  const plugin = androidPlugin()
  plugin.startFails = 'ARCore session could not be created'
  const webScene = { counts: () => ({ planes: 1, meshes: 0, volumes: 0 }) }
  const web = {
    start: async () => undefined,
    stop: () => undefined,
    captureFrame: async () => { throw new Error('unused') },
    hitTest: () => null,
    featurePoints: () => [],
    getPose: () => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    isTracking: () => true,
    trackingStatus: () => 'NORMAL',
    getCameraFovY: () => 60,
    getCameraAspect: () => 1,
    sceneGraph: webScene,
  }
  const provider = new NativeARProvider(providerOptions(plugin, { fallback: async () => web }))
  await provider.start(fakeCanvas())
  assert.equal(provider.sceneGraph, webScene as unknown)
})

test('a retained native floor cannot stand in for a current observation during recovery', () => {
  for (const source of ['arkit', 'arcore'] as const) {
    const scene = new NativeScene(source)
    const floor = ROOM[0]!
    scene.onPlanes(event([floor]), 3)
    scene.onPlanes(event([ROOM[2]!]), 4)
    const snapshot = scene.snapshot()
    assert.deepEqual(snapshot.planes.map(p => p.epoch), [3, 4])
    assert.equal(phoneFloorHit(snapshot, 4, { x: 0, y: 0.02, z: -1 }), null)
    scene.onPlanes(event([floor], undefined, 105), 4)
    assert.ok(phoneFloorHit(scene.snapshot(), 4, { x: 0, y: 0.02, z: -1 }))
  }
})

test('native bridges re-emit stationary planes on recovery after a good pose for the same frame', () => {
  const ios = readFileSync(new URL('../../../mobile/ios/App/App/ScanARPlugin.swift', import.meta.url), 'utf8')
  // Both the ARKit transition callback and a frame arriving ahead of it refresh the next normal pose.
  assert.match(ios, /let state = ScanARPlugin\.describe\(camera\.trackingState\)\s*observeTracking\(state\)/)
  assert.match(ios, /let state = ScanARPlugin\.describe\(frame\.camera\.trackingState\)\s*observeTracking\(state\)/)
  assert.match(ios, /guard recovery\.transition\(state\) else \{ return \}[^]*if state == "normal" \{\s*refreshPlanes = true\s*lastPlanesAt = 0\s*\} else \{[^}]*unlockCamera\(\)/)
  // A page-side jump can change the epoch without a tracking-state transition.
  assert.match(ios, /if !entries\.isEmpty && recovery\.refreshDue\(at: timestamp\) \{ refreshPlanes = true \}/)
  assert.match(ios, /refreshPlanes = false\s*recovery\.sent\(at: timestamp\)/)
  const update = ios.slice(ios.indexOf('didUpdate frame: ARFrame'), ios.indexOf('// MARK: - Planes'))
  assert.match(update, /notifyListeners\("pose"[^]*guard case \.normal = frame\.camera\.trackingState else \{ return \}[^]*castHitGrid\(from: frame, in: session\)/)
  assert.match(update, /worldMapState == "loaded"[^]*case \.limited\(\.relocalizing\) = current\.camera\.trackingState,\s*recovery\.startupTimedOut\(at: now\)/)
  assert.match(update, /stopAutosave\(\)\s*unmatchedMap = currentWorldRequest\s*autosaveName = nil\s*restartWithoutMap\(session, configuration\)\s*return/)
  assert.match(ios, /if let unmatchedMap, name\.caseInsensitiveCompare\(unmatchedMap\) == \.orderedSame \{[^}]*return\s*\}/)
  assert.match(ios, /if sentPose, now - lastPlanesAt >= planesInterval, case \.normal = frame\.camera\.trackingState \{\s*lastPlanesAt = now\s*sendPlanes/)
  assert.match(ios, /sendPlanes\(frame\.anchors, timestamp: now\)/)
  assert.match(ios, /let planes = anchors\.compactMap[^]*for plane in planes\.prefix[^]*planeEntry\(plane\)[^]*entries\.append\(entry\)/)
  assert.match(ios, /if gone\.isEmpty && !changed && !refreshPlanes \{ return \}\s*refreshPlanes = false/)
  const android = readFileSync(new URL('../../../mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRenderer.java', import.meta.url), 'utf8')
  assert.match(android, /state == TrackingState\.TRACKING && state != lastTrackingState\) \{[^}]*planesDirty = true;/)
  assert.match(android, /session\.getAllTrackables\(Plane\.class\)[^]*plane\.getSubsumedBy\(\) != null[^]*plane\.getTrackingState\(\) != TrackingState\.TRACKING[^]*plane\.getPolygon\(\)[^]*plane\.getCenterPose\(\)/)
  assert.match(android, /if \(sentPose\) \{[^}]*plugin\.emit\("pose"/)
  assert.match(android, /if \(sentPose && state == TrackingState\.TRACKING && ScanARPlanes\.due\(planesDirty, now, lastPlanesMs\)\) \{[^}]*plugin\.emit\("planes"/)
})
