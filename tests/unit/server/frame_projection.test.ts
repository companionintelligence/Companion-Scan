/**
 * Which keyframe photos see a point (src/shared/frame-projection.ts, wave 25 ticket 0002): the projection is checked
 * against three.js's own camera, against a real keyframe whose objects were checked by eye, and round-tripped through
 * frameRay.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import * as THREE from 'three'
import {
  frameImageCorners,
  framePinhole,
  frameRay,
  framesSeeing,
  projectToFrame,
  type ProjectableFrame,
} from '../../../src/shared/frame-projection.ts'
import { test } from 'node:test'

/** A frame whose camera stands at `position` turned by `rotation`, 720 × 1280 portrait, with or without a recorded pinhole. */
function frame(position: THREE.Vector3, rotation: THREE.Quaternion, pinhole = true): ProjectableFrame {
  return {
    pose: {
      position: { x: position.x, y: position.y, z: position.z },
      rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    },
    intrinsics: pinhole
      ? { width: 720, height: 1280, fovYDeg: 67.7, fx: 956.9, fy: 953.9, cx: 363.7, cy: 654.9 }
      : { width: 720, height: 1280, fovYDeg: 67.7 },
  }
}

test('a point straight ahead lands on the principal point, at its distance', () => {
  const f = frame(new THREE.Vector3(1, 1.5, 2), new THREE.Quaternion())
  const pixel = projectToFrame(f, { x: 1, y: 1.5, z: 0 })
  assert(pixel)
  assertAlmostEquals(pixel.u, 363.7, 1e-9)
  assertAlmostEquals(pixel.v, 654.9, 1e-9)
  assertAlmostEquals(pixel.depthM, 2, 1e-9)
})

test('without a recorded pinhole, the projection is three.js camera\'s for the same field of view', () => {
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.8, 0.1, 'YXZ'))
  const position = new THREE.Vector3(0.4, 1.2, -0.7)
  const f = frame(position, rotation, false)
  const camera = new THREE.PerspectiveCamera(67.7, 720 / 1280, 0.05, 10)
  camera.position.copy(position)
  camera.quaternion.copy(rotation)
  camera.updateMatrixWorld(true)
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(rotation)
  for (const [right, up, ahead] of [[0, 0, 1.5], [0.3, -0.4, 2], [-0.2, 0.5, 1.1]] as const) {
    const point = position.clone()
      .addScaledVector(forward, ahead)
      .addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(rotation), right)
      .addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(rotation), up)
    const ndc = point.clone().project(camera)
    const pixel = projectToFrame(f, point)
    assert(pixel, `point ${right},${up},${ahead} is in view`)
    assertAlmostEquals(pixel.u, (ndc.x + 1) / 2 * 720, 1e-6)
    assertAlmostEquals(pixel.v, (1 - ndc.y) / 2 * 1280, 1e-6)
  }
})

test('behind the camera, nearer than near, beyond far or off the image: not seen', () => {
  const f = frame(new THREE.Vector3(), new THREE.Quaternion())
  assertEquals(projectToFrame(f, { x: 0, y: 0, z: 1 }), null)
  assertEquals(projectToFrame(f, { x: 0, y: 0, z: -0.01 }), null)
  assertEquals(projectToFrame(f, { x: 0, y: 0, z: -7 }), null)
  assert(projectToFrame(f, { x: 0, y: 0, z: -7 }, { farM: 8 }))
  // 0.5 m right at 1 m ahead is ~478 px right of centre: off a 720 px wide image, on it with a wide margin.
  assertEquals(projectToFrame(f, { x: 0.5, y: 0, z: -1 }), null)
  assert(projectToFrame(f, { x: 0.5, y: 0, z: -1 }, { marginPx: 200 }))
})

test('a frame without a whole pose sees nothing', () => {
  const f = { ...frame(new THREE.Vector3(), new THREE.Quaternion()), posed: false }
  assertEquals(projectToFrame(f, { x: 0, y: 0, z: -1 }), null)
  const zero = frame(new THREE.Vector3(), new THREE.Quaternion(0, 0, 0, 0))
  assertEquals(projectToFrame(zero, { x: 0, y: 0, z: -1 }), null)
  assertEquals(frameRay(zero, 10, 10), null)
})

test('an image with no size has no pinhole', () => {
  assertEquals(framePinhole({ pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, intrinsics: { width: 1, height: 1 } }), null)
})

/**
 * The first keyframe of a real session (sess-0dd09841…, kf-00000.jpg, an Android capture of a desk) and three of its
 * detections, as uploaded. Looked at by eye: the monitor's screen, the mouse and the lamp's shade are at these pixels,
 * give or take the size of the object.
 */
const DESK_FRAME: ProjectableFrame = {
  pose: {
    position: { x: 0.08078794181346893, y: -0.6070066094398499, z: 0.46185386180877686 },
    rotation: { x: 0.3481478989124298, y: 0.3315173089504242, z: 0.08868914842605591, w: -0.8723666071891785 },
  },
  intrinsics: { width: 720, height: 1280, fovYDeg: 67.71822357177734, fx: 956.90234375, fy: 953.8902587890625, cx: 363.7237243652344, cy: 654.94580078125 },
}

test('a real keyframe: each detection lands on its object', () => {
  const expected: Array<[string, { x: number; y: number; z: number }, number, number]> = [
    ['monitor', { x: 0.3702, y: -0.905, z: 0.0782 }, 282, 481],
    ['mouse', { x: 0.2467, y: -1.1105, z: 0.3751 }, 431, 1189],
    ['lamp', { x: 0.4156, y: -1.1037, z: 0.3405 }, 599, 944],
  ]
  for (const [label, point, u, v] of expected) {
    const pixel = projectToFrame(DESK_FRAME, point)
    assert(pixel, `${label} is in the photo`)
    assertAlmostEquals(pixel.u, u, 40, `${label} u`)
    assertAlmostEquals(pixel.v, v, 40, `${label} v`)
  }
})

test('frameRay is the inverse of the projection', () => {
  for (const [u, v] of [[0, 0], [363.7, 654.9], [700, 1200], [100, 900]] as const) {
    const ray = frameRay(DESK_FRAME, u, v)
    assert(ray)
    assertAlmostEquals(Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z), 1, 1e-9)
    const point = { x: ray.origin.x + ray.direction.x * 1.3, y: ray.origin.y + ray.direction.y * 1.3, z: ray.origin.z + ray.direction.z * 1.3 }
    const pixel = projectToFrame(DESK_FRAME, point, { marginPx: 1 })
    assert(pixel, `pixel ${u},${v} round-trips`)
    assertAlmostEquals(pixel.u, u, 1e-6)
    assertAlmostEquals(pixel.v, v, 1e-6)
  }
})

test('framesSeeing puts the nearer, more central view first, and keeps only frames that see it', () => {
  const point = { x: 0, y: 0, z: 0 }
  const near = { ...frame(new THREE.Vector3(0, 0, 1), new THREE.Quaternion()), id: 'near' }
  const far = { ...frame(new THREE.Vector3(0, 0, 3), new THREE.Quaternion()), id: 'far' }
  const away = { ...frame(new THREE.Vector3(0, 0, -1), new THREE.Quaternion()), id: 'away' }
  const sightings = framesSeeing([far, away, near], point)
  assertEquals(sightings.map((s) => s.frame.id), ['near', 'far'])
  assertEquals(framesSeeing([far, away, near], point, { limit: 1 }).map((s) => s.frame.id), ['near'])
})

test('the image corners at a distance project back onto the image corners', () => {
  const corners = frameImageCorners(DESK_FRAME, 0.5)
  assert(corners)
  const rotation = new THREE.Quaternion(DESK_FRAME.pose.rotation.x, DESK_FRAME.pose.rotation.y, DESK_FRAME.pose.rotation.z, DESK_FRAME.pose.rotation.w).normalize()
  const origin = new THREE.Vector3(DESK_FRAME.pose.position.x, DESK_FRAME.pose.position.y, DESK_FRAME.pose.position.z)
  const expected = [[0, 0], [720, 0], [720, 1280], [0, 1280]]
  corners.forEach((corner, i) => {
    const world = new THREE.Vector3(corner.x, corner.y, corner.z).applyQuaternion(rotation).add(origin)
    const pixel = projectToFrame(DESK_FRAME, world, { marginPx: 1 })
    assert(pixel)
    assertAlmostEquals(pixel.u, expected[i]![0]!, 1e-4)
    assertAlmostEquals(pixel.v, expected[i]![1]!, 1e-4)
    assertAlmostEquals(pixel.depthM, 0.5, 1e-6)
  })
})
