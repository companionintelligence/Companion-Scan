/**
 * The scene tier on ARCore's planes alone (review C1): the Android app's scene (src/ar/native-scene.ts) holds planes and
 * nothing else, so the capture's rays (src/spatial/scene-raycast.ts) cannot see the object itself. Past a cup on a desk
 * ARCore has not made a plane of, they meet the floor behind it, and the estimate stands a box there, a metre and a half
 * behind the cup and sized for that distance. ARCore's hit test and its feature points (the point cloud) can land on the
 * cup, so on such a scene they go first, and the plane estimate is taken only when all of them miss, before the 2 m
 * fallback (src/spatial/resolver.ts sceneEstimateWaits).
 *
 * Everything here is real: the NativeScene fed a `planes` event in the plugin's shape, placeDetectionOnScene and the
 * resolver's tiers. tests/unit/node/wp-2a-scanner-tags-resolver.test.ts pins the same order with a faked scene tier.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-2a-scanner-tags-planes-only.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { resolveDetections } from '../../../src/spatial/resolver.ts'
import { NativeScene } from '../../../src/ar/native-scene.ts'
import type { ARProvider, HitResult, Pose } from '../../../src/ar/provider.ts'
import type { RawDetection } from '../../../src/inference/prompt.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { Vec3 } from '../../../src/world/types.ts'

/** The phone 1.4 m up, looking down at a cup whose centre is 1.2 m ahead on a desk 0.8 m high. */
const EYE: Vec3 = { x: 0, y: 1.4, z: 0 }
const CUP: Vec3 = { x: 0, y: 0.8, z: -1.2 }
const PITCH = -Math.atan2(EYE.y - CUP.y, -CUP.z)
const POSE: Pose = { position: EYE, rotation: { x: Math.sin(PITCH / 2), y: 0, z: 0, w: Math.cos(PITCH / 2) } }

function captureCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 0.75, 0.01, 1000)
  cam.position.set(EYE.x, EYE.y, EYE.z)
  cam.quaternion.set(POSE.rotation.x, POSE.rotation.y, POSE.rotation.z, POSE.rotation.w)
  cam.updateMatrixWorld(true)
  return cam
}

/** The cup, about 8 cm across and 9 cm tall at 1.34 m, in the middle of the picture. */
const CUP_SEEN: RawDetection = { label: 'cup', bbox: [0.465, 0.471, 0.535, 0.529], confidence: 0.8, description: 'a white cup' }

/**
 * ARCore's planes: the floor, 6 m square; and, where asked, the desk's top at 0.75 m, 1.2 m wide, from its back edge at
 * z = -1.8 to `nearZ`. The cup stands at z = -1.2, so a desk tracked to -0.6 is under it, and one tracked to -1.45 has
 * not grown as far as the cup yet.
 */
function phoneScene(desk?: { nearZ: number }, engine: 'arcore' | 'arkit' = 'arcore'): NativeScene {
  const scene = new NativeScene(engine)
  const planes = [{ id: 'arplane-1', type: 'HORIZONTAL_UPWARD_FACING', position: [0, 0, -2], rotation: [0, 0, 0, 1], polygon: [-3, -3, 3, -3, 3, 3, -3, 3] }]
  if (desk) {
    const centre = (-1.8 + desk.nearZ) / 2
    const half = (desk.nearZ + 1.8) / 2
    planes.push({ id: 'arplane-2', type: 'HORIZONTAL_UPWARD_FACING', position: [0, 0.75, centre], rotation: [0, 0, 0, 1], polygon: [-0.6, -half, 0.6, -half, 0.6, half, -0.6, half] })
  }
  scene.onPlanes({ timestamp: 1, planes: engine === 'arkit'
    ? planes.map((p, i) => ({ ...p, semantic: i ? 'table' : 'floor' })) : planes }, 0)
  return scene
}

/** The native provider as the resolver sees it: hit test, pose and planes. */
function provider(scene: NativeScene, hit: HitResult | null = null): ARProvider & { hitCalls: number } {
  const p = {
    hitCalls: 0,
    start: () => Promise.resolve(),
    stop: () => {},
    captureFrame: () => Promise.reject(new Error('not used')),
    hitTest(): HitResult | null {
      p.hitCalls++
      return hit
    },
    featurePoints: () => [],
    getPose: () => POSE,
    isTracking: () => true,
    trackingStatus: () => 'NORMAL' as const,
    getCameraFovY: () => 60,
    getCameraAspect: () => 0.75,
    sceneGraph: scene,
  }
  return p
}

/** A point cloud of ARCore's feature points. */
function cloud(points: Vec3[]): PointCloud {
  const flat = new Float32Array(points.flatMap((p) => [p.x, p.y, p.z]))
  return { count: points.length, toFloat32Array: () => flat } as unknown as PointCloud
}

/** Feature points on the cup's front, and two on the floor well off the ray. */
const CUP_POINTS: Vec3[] = [
  { x: 0, y: 0.81, z: -1.17 },
  { x: 0.03, y: 0.78, z: -1.17 },
  { x: -1.2, y: 0, z: -2 },
  { x: 1.4, y: 0, z: -2.6 },
]

const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

const quiet = <T>(run: () => Promise<T>): Promise<T> => {
  const saved = { log: console.log, warn: console.warn }
  console.log = () => {}
  console.warn = () => {}
  return run().finally(() => {
    console.log = saved.log
    console.warn = saved.warn
  })
}

test('with the floor tracked and the desk not, a feature point on the cup places it, not the floor behind it', async () => {
  const p = provider(phoneScene())
  const [det] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: p, cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud(CUP_POINTS) }))
  assert.ok(det)
  assert.equal(det.placement, 'point-cloud')
  assert.deepEqual(det.worldPos, { x: 0, y: Math.fround(0.81), z: Math.fround(-1.17) })
  assert.equal(det.obb, undefined, 'no box sized for the floor\'s distance')
  assert.equal(det.sceneObjectId, undefined)
  assert.equal(p.hitCalls, 1, 'ARCore\'s hit test was asked, and found nothing')
})

test('ARCore\'s hit test on the cup places it, whatever the planes say', async () => {
  const onCup: HitResult = { position: { x: 0, y: 0.84, z: -1.16 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, distance: 1.29 }
  const [det] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: provider(phoneScene(), onCup), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud(CUP_POINTS) }))
  assert.equal(det?.placement, 'hit-test')
  assert.deepEqual(det?.worldPos, onCup.position)
  assert.equal(det?.obb, undefined)
})

test('when the hit test and the point cloud both miss, the plane estimate is taken before the 2 m fallback', async () => {
  const [floor] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: provider(phoneScene()), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud([]) }))
  assert.equal(floor?.placement, 'scene-plane', 'a surface the rays met, not 2 m along the ray')
  assert.equal(floor?.obb?.basis, 'bbox-at-distance')
  assert.ok(dist(floor!.worldPos, CUP) > 1, `the floor estimate is the one the review measured: ${JSON.stringify(floor!.worldPos)}`)
  // With the desk tracked under the cup, the same estimate stands on the desk, at the cup.
  const [desk] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: provider(phoneScene({ nearZ: -0.6 })), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud([]) }))
  assert.equal(desk?.placement, 'scene-plane')
  assert.ok(dist(desk!.worldPos, CUP) < 0.15, JSON.stringify(desk!.worldPos))
})

test('a desk polygon that has not grown as far as the cup still loses to the feature point on the cup', async () => {
  // ARCore's polygons grow over time: here the desk's top stops short of the cup, so the rays go on to the floor.
  const scene = phoneScene({ nearZ: -1.45 })
  const [alone] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: provider(scene), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud([]) }))
  assert.ok(dist(alone!.worldPos, CUP) > 1, `the planes alone put it on the floor: ${JSON.stringify(alone!.worldPos)}`)
  const [det] = await quiet(() => resolveDetections([CUP_SEEN], 1000, { provider: provider(scene), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud(CUP_POINTS) }))
  assert.equal(det?.placement, 'point-cloud')
  assert.ok(dist(det!.worldPos, CUP) < 0.1)
})

for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' keeps the previous desk for export without placing live tags on it after a reset', async () => {
    const scene = phoneScene({ nearZ: -0.6 }, engine)
    scene.onPlanes({ timestamp: 2, planes: [{
      id: 'new-floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, 0, -2], rotation: [0, 0, 0, 1],
      polygon: [-3, -3, 3, -3, 3, 3, -3, 3], ...(engine === 'arkit' ? { semantic: 'floor' } : {}),
    }] }, 1)
    const p = provider(scene)
    p.getFrameEpoch = () => 1
    const [current] = await quiet(() => resolveDetections([CUP_SEEN], 1000, {
      provider: p, cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud([]),
    }))
    assert.equal(current?.placement, 'scene-plane')
    assert.ok(current.worldPos.y < 0.2, 'the old desk cannot support a cup in the new frame')
    assert.equal(scene.snapshot().planes.length, 3, 'retain both frames for export')
  })

  test(engine + ' drops a mug enlarged onto the floor, keeps a real hit, point or supporting table', async () => {
    // A foreground mug near the camera fills a quarter of the frame. Projecting
    // those pixels onto the distant measured floor produces a room-sized mug.
    const mug: RawDetection = { ...CUP_SEEN, label: 'mug', bbox: [0.36, 0.37, 0.64, 0.63] }
    const read = (scene: NativeScene, points: Vec3[], hit: HitResult | null = null) =>
      quiet(() => resolveDetections([mug], 1000, {
        provider: provider(scene, hit), cameraPose: POSE, captureCamera: captureCamera(), pointCloud: cloud(points),
      }))
    const floor = phoneScene(undefined, engine)
    assert.deepEqual(await read(floor, []), [], 'do not fall through to a guessed depth after a size conflict')
    const [native] = await read(floor, [], { position: CUP, rotation: { x: 0, y: 0, z: 0, w: 1 }, distance: 1.34 })
    assert.equal(native?.placement, 'hit-test')
    assert.deepEqual(native?.worldPos, CUP)
    assert.equal(native.obb, undefined)
    const [point] = await read(floor, CUP_POINTS)
    assert.equal(point?.placement, 'point-cloud')
    assert.ok(dist(point.worldPos, CUP) < 0.1)
    const [supported] = await read(phoneScene({ nearZ: -0.6 }, engine), [])
    assert.equal(supported?.placement, 'scene-plane')
    assert.ok(supported.obb && supported.obb.size.y < 0.6)
  })
}
