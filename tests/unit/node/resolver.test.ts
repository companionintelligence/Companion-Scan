/**
 * resolveDetections() — a non-finite hit-test/fallback position must never reach
 * a persisted WorldDetection.
 *
 * Rotation went through ensureValidRotation() on every tier; position did not — a
 * NaN/Infinity worldPos (a bogus SLAM pose, a degenerate ray) got pushed straight
 * into results and from there into dedup bucketing. bucket()/dist() both go quietly
 * wrong on non-finite input: `NaN.toFixed(1)` buckets every bad detection under the
 * same "NaN,NaN,NaN" key, and `dist(a, b) < DEDUP_RADIUS_M` is always false for NaN
 * operands, so those NaN-bucketed entries can never merge with each other either —
 * an ever-growing pile of unmergeable ghosts, plus NaN leaking into any downstream
 * Box3 built over the scan.
 *
 * isFiniteVec3() now gates every tier's acceptance: an invalid candidate is treated
 * as "this tier found nothing" and the cascade falls through to the next one, same
 * as a real miss. If every tier is exhausted with nothing finite, the detection is
 * dropped — same as the pre-existing "no camera pose at all" skip.
 *
 * Run: npm run test:resolver
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { imagePointToViewportPoint, mergeDetections, resolveDetections } from '../../../src/spatial/resolver.ts'
import type { ARProvider, Pose, HitResult } from '../../../src/ar/provider.ts'
import type { RawDetection } from '../../../src/inference/prompt.ts'
import { PointCloud } from '../../../src/scene/pointcloud.ts'

const NAN_HIT: HitResult = {
  position: { x: NaN, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  distance: 1.0,
}

const FINITE_HIT: HitResult = {
  position: { x: 1, y: 2, z: -3 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  distance: 1.0,
}

const FINITE_POSE: Pose = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
}

/** Only hitTest varies per test; everything else is an unused stub. */
function providerReturning(hit: HitResult | null): ARProvider {
  return {
    start: () => Promise.resolve(),
    stop: () => {},
    captureFrame: () => Promise.reject(new Error('not used in this test')),
    hitTest: () => hit,
    featurePoints: () => [],
    getPose: () => FINITE_POSE,
    isTracking: () => true,
    getCameraFovY: () => 60,
    getCameraAspect: () => 1,
  }
}

const detection: RawDetection = {
  label: 'chair',
  bbox: [0.4, 0.4, 0.6, 0.6],
  confidence: 0.9,
  description: 'a chair',
}

test('resolveDetections: a mask can select a foreground pixel without changing the crop', async () => {
  for (const [maskPoint, expected] of [
    [[.43, .56], [.43, .56]], [[.9, .43], [.5, .5]], [[NaN, .46], [.5, .5]],
  ] as Array<[[number, number], [number, number]]>) {
    const provider = providerReturning(FINITE_HIT)
    const hits: number[][] = []
    provider.hitTest = (x, y) => { hits.push([x, y]); return FINITE_HIT }
    const [obj] = await resolveDetections([{ ...detection, maskPoint }], 1000, { provider })
    assert.deepEqual(hits[0], expected)
    assert.deepEqual(obj.bbox, detection.bbox)
  }
})

test('resolveDetections: a finite hitTest position resolves normally', async () => {
  const results = await resolveDetections([detection], 1000, {
    provider: providerReturning(FINITE_HIT),
  })

  assert.equal(results.length, 1)
  assert.deepEqual(results[0].worldPos, FINITE_HIT.position)
})

test('resolveDetections: a photo\'s finds keep the camera\'s time and are found at the time of day the photo was taken (#912)', async () => {
  // 15 s after the page opened on the camera's clock; 17:09:36 on the wall clock.
  const takenAt = Date.parse('2026-12-28T17:09:36Z')
  const results = await resolveDetections([detection, { ...detection, label: 'table' }], 15_010, {
    provider: providerReturning(FINITE_HIT),
    foundAt: takenAt,
  })
  assert.deepEqual(results.map((det) => det.captureTimestamp), [15_010, 15_010], 'the camera\'s time, which tells this photo from another')
  assert.deepEqual(results.map((det) => det.observations[0]?.captureTimestamp), [15_010, 15_010])
  assert.deepEqual(results.map((det) => det.foundAt), [takenAt, takenAt])

  const before = Date.now()
  const [unstamped] = await resolveDetections([detection], 15_010, { provider: providerReturning(FINITE_HIT) })
  assert.ok(unstamped!.foundAt! >= before && unstamped!.foundAt! <= Date.now(), 'no time given: found when it was resolved')
})

test('mergeDetections: a thing is found when its first photo was taken, whichever reply lands first (#912)', async () => {
  // Two photos of one sofa, 3 s apart. The second photo's reply lands first and makes the record.
  const first = Date.parse('2026-12-28T17:00:00Z')
  const second = first + 3_000
  const provider = providerReturning(FINITE_HIT)
  const [later] = await resolveDetections([detection], 3_000, { provider, foundAt: second })
  const [earlier] = await resolveDetections([detection], 0, { provider, foundAt: first })
  const merged = [...mergeDetections(new Map([['sofa', later!]]), [earlier!]).values()]
  assert.equal(merged.length, 1, 'one sofa')
  assert.equal(merged[0]!.foundAt, first, 'the slow reply to the older photo moves it back')

  const again = [...mergeDetections(new Map([['sofa', earlier!]]), [later!]).values()]
  assert.equal(again[0]!.foundAt, first, 'a later photo does not move it forward')

  const { foundAt: _, ...saved } = later!
  const kept = [...mergeDetections(new Map([['sofa', saved]]), [earlier!]).values()]
  assert.equal(kept[0]!.foundAt, undefined, 'a record an earlier build saved keeps no time of its own')
})

test('imagePointToViewportPoint: cover-crops image coordinates into a narrower viewport', () => {
  const mapped = imagePointToViewportPoint(
    0.25,
    0.5,
    { width: 16, height: 9 },
    { width: 4, height: 3 },
  )

  assert.equal(mapped.y, 0.5)
  assert.equal(+mapped.x.toFixed(6), 0.166667)
})

test('resolveDetections: hitTest receives viewport coordinates, not raw image coordinates', async () => {
  let received: { x: number; y: number } | null = null
  const provider = {
    ...providerReturning(FINITE_HIT),
    hitTest: (x: number, y: number) => {
      received = { x, y }
      return FINITE_HIT
    },
  }

  const results = await resolveDetections([{
    ...detection,
    bbox: [0.2, 0.4, 0.3, 0.6],
  }], 1000, {
    provider,
    imageSize: { width: 16, height: 9 },
    viewportSize: { width: 4, height: 3 },
  })

  assert.equal(results.length, 1)
  assert.deepEqual(received && {
    x: +received.x.toFixed(6),
    y: +received.y.toFixed(6),
  }, { x: 0.166667, y: 0.5 })
})

test('resolveDetections: a non-finite hitTest position falls through to the camera-pose fallback', async () => {
  const results = await resolveDetections([detection], 1000, {
    provider: providerReturning(NAN_HIT),
    cameraPose: FINITE_POSE,
  })

  assert.equal(results.length, 1, 'the fallback tier must still produce a detection')
  const { x, y, z } = results[0].worldPos
  assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), 'worldPos must be finite')
  assert.ok(Number.isNaN(NAN_HIT.position.x), 'sanity: the rejected candidate really was NaN')
})

test('resolveDetections: a non-finite hitTest position with no fallback available is dropped, not persisted as NaN', async () => {
  const results = await resolveDetections([detection], 1000, {
    provider: providerReturning(NAN_HIT),
    // No cameraPose, captureCamera, asyncHitTest, or pointCloud — every tier is exhausted.
  })

  assert.equal(results.length, 0, 'a detection with no usable position must be skipped, never pushed with NaN')
})

test('resolveDetections: a non-finite captureCamera bbox-ray fallback is also rejected, not persisted', async () => {
  // A camera built from a bad SLAM pose can itself produce a degenerate ray. The bbox-ray
  // fallback (tier 4) must be validated exactly like every other tier.
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
  camera.position.set(NaN, 0, 0)
  camera.updateMatrixWorld(true)

  const results = await resolveDetections([detection], 1000, {
    provider: providerReturning(null),
    captureCamera: camera,
  })

  assert.equal(results.length, 0, 'a non-finite bbox-ray fallback must not be persisted')
})

test('resolveDetections: a non-finite captureCamera bbox-ray falls through to a finite cameraPose fallback', async () => {
  // Regression for a review comment on this same fix: 4a (bbox-ray) and 4b (cameraPose)
  // used to be an if/else-if keyed on which inputs were present, not two independent
  // attempts — so a non-finite 4a candidate never got a chance to try 4b even when a
  // perfectly good cameraPose was sitting right there. Both being available at once,
  // with only the camera producing a degenerate ray, must still resolve via cameraPose.
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
  camera.position.set(NaN, 0, 0)
  camera.updateMatrixWorld(true)

  const results = await resolveDetections([detection], 1000, {
    provider: providerReturning(null),
    captureCamera: camera,
    cameraPose: FINITE_POSE,
  })

  assert.equal(results.length, 1, 'the cameraPose fallback must still run after the bbox-ray candidate is rejected')
  const { x, y, z } = results[0].worldPos
  assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), 'worldPos must be finite')
})

test('a name placed from the point cloud stays on the thing it was seen on, not on the point beside it (#960)', async () => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
  camera.updateMatrixWorld()
  // Nothing was tracked on the chair itself. The nearest point is on the wall, 20 cm beside the line of sight.
  const cloud = new PointCloud()
  cloud.add([{ x: 0.2, y: 0, z: -1 }])
  const [det] = await resolveDetections([detection], 1000, { provider: providerReturning(null), cameraPose: FINITE_POSE, captureCamera: camera, pointCloud: cloud })
  assert.equal(det!.placement, 'point-cloud')
  const drawn = new THREE.Vector3(det!.worldPos.x, det!.worldPos.y, det!.worldPos.z).project(camera)
  const [x, y] = [(drawn.x + 1) / 2, (1 - drawn.y) / 2]
  assert.ok(Math.hypot(x - 0.5, y - 0.5) < 1e-6, `the name is drawn where the chair was seen, not at ${x.toFixed(2)}, ${y.toFixed(2)}`)
  assert.ok(Math.abs(det!.worldPos.z + 1) < 1e-6, 'and as far away as the point is')
})

test('a name is never placed on points from before tracking started over (#960)', async () => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 100)
  camera.updateMatrixWorld()
  const cloud = new PointCloud()
  cloud.add([{ x: 0, y: 0, z: -1 }], 0) // on the line of sight, by the coordinates of the frame before
  cloud.add([{ x: 0.1, y: 0, z: -3 }], 1)
  const at = async (frameEpoch: number) => {
    const provider = { ...providerReturning(null), getFrameEpoch: () => 1 }
    const [det] = await resolveDetections([detection], 1000, { provider, cameraPose: FINITE_POSE, captureCamera: camera, pointCloud: cloud, frameEpoch })
    return -det!.worldPos.z
  }
  assert.ok(Math.abs(await at(1) - 3) < 1e-6, 'only a point of the frame the photo was taken in places its things')
  assert.ok(Math.abs(await at(0) - 1) < 1e-6, 'a photo from before the restart, read after it, is placed in its own frame')
})
