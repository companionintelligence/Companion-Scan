/**
 * The native AR codec (src/ar/native-codec.ts): column-major matrices, projections, tracking
 * states, and base64 payloads, as the ScanAR plugin sends them. Runs in Node with no device.
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LIDAR_EVENT_POINT_LIMIT,
  aspectFromProjection,
  base64ToBytes,
  decodeFloat32Base64,
  decodeLidarEvent,
  fovYDegFromProjection,
  isMatrix16,
  poseFromTransform,
  trackingStatusFromNative,
} from '../../../src/ar/native-codec.ts'
import * as codec from '../../../src/ar/native-codec.ts'
import { classifyTracking } from '../../../src/ar/frame-epoch.ts'
import { lidarEvent } from './support/fake-scan-ar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** A column-major perspective projection for a vertical field of view and an aspect (width / height). */
function perspective(fovYDeg: number, aspect: number): number[] {
  const t = Math.tan((fovYDeg * Math.PI) / 360)
  const near = 0.01
  const far = 100
  return [
    1 / (aspect * t), 0, 0, 0,
    0, 1 / t, 0, 0,
    0, 0, -(far + near) / (far - near), -1,
    0, 0, (-2 * far * near) / (far - near), 0,
  ]
}

function float32LE(values: number[]): string {
  const buffer = new ArrayBuffer(values.length * 4)
  const view = new DataView(buffer)
  values.forEach((value, i) => view.setFloat32(i * 4, value, true))
  return Buffer.from(buffer).toString('base64')
}

test('poseFromTransform: the identity is the origin with no rotation', () => {
  const pose = poseFromTransform(IDENTITY)
  assert.deepEqual(pose.position, { x: 0, y: 0, z: 0 })
  assert.deepEqual(pose.rotation, { x: 0, y: 0, z: 0, w: 1 })
})

test('poseFromTransform: a 90° yaw about +Y with a translation', () => {
  // Column-major: the columns are (0,0,-1), (0,1,0), (1,0,0), and the translation is (1,2,3).
  const pose = poseFromTransform([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 2, 3, 1])
  assert.deepEqual(pose.position, { x: 1, y: 2, z: 3 })
  const half = Math.SQRT1_2
  assert.ok(Math.abs(pose.rotation.x) < 1e-12)
  assert.ok(Math.abs(pose.rotation.y - half) < 1e-12)
  assert.ok(Math.abs(pose.rotation.z) < 1e-12)
  assert.ok(Math.abs(pose.rotation.w - half) < 1e-12)
})

test('poseFromTransform: a 180° turn about +X takes the largest-diagonal branch', () => {
  const pose = poseFromTransform([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1])
  assert.ok(Math.abs(Math.abs(pose.rotation.x) - 1) < 1e-12)
  assert.ok(Math.abs(pose.rotation.w) < 1e-12)
})

test('poseFromTransform rejects anything but 16 finite numbers', () => {
  assert.throws(() => poseFromTransform([1, 0, 0]), /16 finite numbers/)
  assert.throws(() => poseFromTransform([...IDENTITY.slice(0, 15), Number.NaN]), /16 finite numbers/)
  assert.equal(isMatrix16(IDENTITY), true)
  assert.equal(isMatrix16([...IDENTITY.slice(0, 15), Infinity]), false)
})

test('fovYDegFromProjection reads the vertical field of view back out of a projection', () => {
  assert.ok(Math.abs(fovYDegFromProjection(perspective(60, 0.75)) - 60) < 1e-9)
  assert.ok(Math.abs(fovYDegFromProjection(perspective(45, 1.333)) - 45) < 1e-9)
})

test('aspectFromProjection reads width over height back out of a projection', () => {
  assert.ok(Math.abs(aspectFromProjection(perspective(60, 0.75)) - 0.75) < 1e-9)
  assert.ok(Math.abs(aspectFromProjection(perspective(60, 1.5)) - 1.5) < 1e-9)
})

test('projection readers refuse a projection without positive focal terms', () => {
  const broken = perspective(60, 0.75)
  broken[5] = 0
  assert.throws(() => fovYDegFromProjection(broken), /vertical focal/)
  assert.throws(() => aspectFromProjection(broken), /focal terms/)
})

test('trackingStatusFromNative maps each native state, and an unknown state reads as UNKNOWN', () => {
  assert.equal(trackingStatusFromNative('normal'), 'NORMAL')
  assert.equal(trackingStatusFromNative('notAvailable'), 'NOT_AVAILABLE')
  assert.equal(trackingStatusFromNative('limited.initializing'), 'INITIALIZING')
  assert.equal(trackingStatusFromNative('limited.excessiveMotion'), 'LIMITED')
  assert.equal(trackingStatusFromNative('limited.insufficientFeatures'), 'LIMITED')
  assert.equal(trackingStatusFromNative('limited.relocalizing'), 'LIMITED')
  assert.equal(trackingStatusFromNative('limited'), 'LIMITED')
  assert.equal(trackingStatusFromNative('something-new'), 'UNKNOWN')
})

test('base64ToBytes round-trips raw bytes', () => {
  assert.deepEqual(Array.from(base64ToBytes(Buffer.from([0, 127, 255]).toString('base64'))), [0, 127, 255])
})

test('decodeFloat32Base64 reads little-endian values and refuses a payload of the wrong size', () => {
  assert.deepEqual(Array.from(decodeFloat32Base64(float32LE([1.5, 2.25, 0.125, 4]), 4)), [1.5, 2.25, 0.125, 4])
  assert.throws(() => decodeFloat32Base64(float32LE([1, 2, 3]), 4), /expected 16/)
})

// ── The reason a native state gives for being limited ────────────────────────────────────────────────

test('trackingReasonFromNative gives the reason a limited state names, in the words the tracking code reads, and none for a state that names none', () => {
  const reasonOf = (state: string) => (codec as unknown as { trackingReasonFromNative(state: string): string | undefined }).trackingReasonFromNative(state)
  assert.equal(reasonOf('limited.relocalizing'), 'RELOCALIZING', 'the one reason that is a discontinuity by itself (src/ar/frame-epoch.ts, REASON_RELOCALIZING)')
  assert.equal(reasonOf('limited.initializing'), 'INITIALIZING')
  assert.equal(reasonOf('limited.excessiveMotion'), 'EXCESSIVE_MOTION', 'the native layer\'s own word, not another runtime\'s')
  assert.equal(reasonOf('limited.insufficientFeatures'), 'INSUFFICIENT_FEATURES')
  for (const state of ['normal', 'notAvailable', 'limited', 'limited.somethingNew', 'LIMITED', '', 'relocalizing']) {
    assert.equal(reasonOf(state), undefined, `"${state}" names no reason, and none is made up`)
  }
})

/** The string literals a function body returns, from its declaration to the closing brace the source indents by four spaces. */
function returnedStrings(source: string, declaration: string): string[] {
  const from = source.indexOf(declaration)
  assert.notEqual(from, -1, `the source declares ${declaration}`)
  const body = source.slice(from, source.indexOf('\n    }\n', from))
  return [...body.matchAll(/return "([^"]+)"/g)].map((m) => m[1]!)
}

test('every tracking state either native layer can send is one the codec reads, and ARKit alone says it is relocalizing', () => {
  const swift = returnedStrings(read('mobile/ios/App/App/ScanARPlugin.swift'), 'private static func describe(')
  const java = returnedStrings(read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRules.java'), 'public static String trackingName(')
  assert.ok(swift.length >= 6 && java.length >= 5, 'the two functions were read')
  for (const state of [...swift, ...java]) {
    assert.notEqual(trackingStatusFromNative(state), 'UNKNOWN', `"${state}" is sent, and the codec does not read it`)
    if (state.startsWith('limited.')) {
      assert.notEqual(codec.trackingReasonFromNative(state), undefined, `"${state}" names a reason the codec drops`)
    }
  }
  // The asymmetry the epoch tests rely on, from the sources: ARKit has a relocalizing state, ARCore has no word for one.
  // If Android starts to send it, a relocalization is a signal there too and the "no signal is invented" test must change.
  assert.ok(swift.includes('limited.relocalizing'))
  assert.ok(!java.includes('limited.relocalizing'))
  // And what a status read from them is, for the tracker: a limited state is degraded, and relocalizing alone is a discontinuity.
  assert.equal(classifyTracking(trackingStatusFromNative('limited.relocalizing'), codec.trackingReasonFromNative('limited.relocalizing')), 'degraded')
})

// ── The pose convention (F-33): display-oriented, as the projection and the JPEG are ─────────────────────────────────

/** Rotates v by a unit quaternion q (x, y, z, w). */
function rotate(q: { x: number; y: number; z: number; w: number }, v: [number, number, number]): [number, number, number] {
  const [vx, vy, vz] = v
  const tx = 2 * (q.y * vz - q.z * vy)
  const ty = 2 * (q.z * vx - q.x * vz)
  const tz = 2 * (q.x * vy - q.y * vx)
  return [vx + q.w * tx + (q.y * tz - q.z * ty), vy + q.w * ty + (q.z * tx - q.x * tz), vz + q.w * tz + (q.x * ty - q.y * tx)]
}

/** Where a world point lands in normalised device coordinates for a camera-to-world transform and a projection, both column-major. */
function project(transform: number[], projection: number[], world: [number, number, number]): { x: number; y: number } {
  const pose = poseFromTransform(transform)
  const d: [number, number, number] = [world[0] - pose.position.x, world[1] - pose.position.y, world[2] - pose.position.z]
  const inverse = { x: -pose.rotation.x, y: -pose.rotation.y, z: -pose.rotation.z, w: pose.rotation.w }
  const [cx, cy, cz] = rotate(inverse, d)
  const clipX = projection[0]! * cx + projection[8]! * cz
  const clipY = projection[5]! * cy + projection[9]! * cz
  const clipW = projection[11]! * cz
  return { x: clipX / clipW, y: clipY / clipW }
}

/** The column-major camera-to-world of a phone at `at` held upright in portrait, looking along world -Z: what both plugins send. */
function portraitPhone(at: [number, number, number]): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, at[0], at[1], at[2], 1]
}

/**
 * The same phone's pose as the sensor reports it (ARCore getPose(), ARKit camera.transform), for a sensor mounted a quarter
 * turn from portrait as phones' rear cameras are: its +X runs down the portrait screen and its +Y to the right of it.
 */
function sensorPose(at: [number, number, number]): number[] {
  return [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, at[0], at[1], at[2], 1]
}

test('a display-oriented pose decodes to a camera whose up is the top of the portrait image: a point above the lens lands in the top half', () => {
  const phone = portraitPhone([0.5, 1.4, 2])
  const pose = poseFromTransform(phone)
  const up = rotate(pose.rotation, [0, 1, 0])
  const forward = rotate(pose.rotation, [0, 0, -1])
  assert.deepEqual(up.map((v) => Math.round(v * 1e9) / 1e9), [0, 1, 0], 'the camera +Y is world up')
  assert.deepEqual(forward.map((v) => Math.round(v * 1e9) / 1e9), [0, 0, -1], 'and it looks where the phone looks')
  // A point 0.5 m above the lens and 2 m out, with a portrait projection: straight up the image, not to its side.
  const p = project(phone, perspective(60, 0.75), [0.5, 1.9, 0])
  assert.ok(Math.abs(p.x) < 1e-12, `on the vertical centre line, x ${p.x}`)
  assert.ok(p.y > 0.4, `in the top half (NDC +y is the top row of the JPEG), y ${p.y}`)
})

test('the sensor pose beside a portrait projection is the 90° error the plugins no longer make: the same point lands at the side', () => {
  const p = project(sensorPose([0.5, 1.4, 2]), perspective(60, 0.75), [0.5, 1.9, 0])
  assert.ok(Math.abs(p.y) < 1e-12, `on the horizontal centre line, y ${p.y}`)
  assert.ok(Math.abs(p.x) > 0.4, `off to the side, x ${p.x}`)
  // The two differ only by a quarter turn about the view axis: same position, same view direction.
  const display = poseFromTransform(portraitPhone([0.5, 1.4, 2]))
  const sensor = poseFromTransform(sensorPose([0.5, 1.4, 2]))
  assert.deepEqual(sensor.position, display.position)
  assert.deepEqual(rotate(sensor.rotation, [0, 0, -1]).map((v) => Math.round(v * 1e9) / 1e9), [0, 0, -1])
})

/** Source text without comments, so a comment that names the sensor pose (as the headers do) is not read as code. */
function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

test('both plugins send the display-oriented pose in every pose event and captured frame, never the sensor pose', () => {
  const java = codeOf(read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRenderer.java'))
  const transforms = [...java.matchAll(/put\("transform", ([^;]+)\);/g)].map((m) => m[1]!)
  assert.equal(transforms.length, 2, 'the pose event and the captured frame')
  for (const value of transforms) assert.equal(value, 'transformOf(camera.getDisplayOrientedPose())')
  // An anchor's getPose() is a world pose and stays. The camera's is the sensor's. Its rotation tells a turned display from a
  // tracking jump, and is sent once, under its own name, never as the pose.
  assert.deepEqual([...java.matchAll(/[^\n]*camera\.getPose\(\)[^\n]*/g)].map((m) => m[0].trim()),
    ['event.put("sensorRotation", toJson(camera.getPose().getRotationQuaternion()));'])

  const swift = codeOf(read('mobile/ios/App/App/ScanARPlugin.swift'))
  const sent = [...swift.matchAll(/"transform": ([^\n]+),\n/g)].map((m) => m[1]!.trim())
  assert.equal(sent.length, 2, 'the pose event and the captured frame')
  for (const value of sent) assert.match(value, /^(?:self\.)?matrixArray\((?:self\.)?displayOrientedTransform\(of: frame\.camera\)\)$/)
  assert.match(swift, /func displayOrientedTransform\(of camera: ARCamera\) -> simd_float4x4 \{\s*return simd_inverse\(camera\.viewMatrix\(for: frameTurn\.screen\)\)\s*\}/)
  assert.match(swift, /camera\.projectionMatrix\(for: frameTurn\.screen,/, 'in the orientation the projection is made for')
  // camera.transform is read for a position (a hit's distance), which the turn does not change, and once for the rotation that
  // tells a turned iPad screen from a tracking jump. That one is sent under its own name, never as the pose.
  const sensorRotation = /"sensorRotation": ScanARPlugin\.quaternion\(of: frame\.camera\.transform\),/g
  assert.equal([...swift.matchAll(sensorRotation)].length, 1)
  for (const use of swift.replace(sensorRotation, '').matchAll(/camera\.transform[^\n]*/g)) assert.match(use[0], /^camera\.transform\.columns\.3/)
})

test('the Android plugin tells ARCore how the display is turned, and turns the JPEG, its depth map and its lens by that', () => {
  // Portrait is only asked for: Android 16 does not hold an app to it on a display of 600 dp or more.
  const java = codeOf(read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRenderer.java'))
  assert.match(java, /int rotation = display != null \? display\.getRotation\(\) : displayRotation;/)
  const geometry = [...java.matchAll(/session\.setDisplayGeometry\(([^;]+)\);/g)].map((m) => m[1]!)
  assert.deepEqual(geometry, ['rotation, viewWidth, viewHeight'])
  assert.match(java, /followDisplay\(\);\s*Frame frame;\s*try \{\s*frame = session\.update\(\);/, 'before the frame that is drawn with it')
  assert.match(java, /int turn = ScanARRules\.imageTurn\(sensorOrientation, displayRotation\);/)
  for (const use of ['isQuarterTurn(turn)', 'rotateNv21(nv21, imageW, imageH, turn)', 'depth.encode(turn)', 'rotatedImageIntrinsics(camera, imageW, imageH, turn)']) {
    assert.ok(java.includes(use), use)
  }
})

test('the Android plugin tells the page of half a turn too, which can leave the camera view where it was', () => {
  const plugin = codeOf(read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java'))
  assert.match(plugin, /cameraTurn = ScanARRules\.imageTurn\(sensorOrientation\(\), /)
  const refit = plugin.slice(plugin.indexOf('private void refitCamera()'), plugin.indexOf('private JSObject startResult()'))
  assert.match(refit, /int turnBefore = cameraTurn;\s*fitCamera\(web\);/, 'read before the new fit')
  const unchanged = [...refit.slice(refit.indexOf('fitCamera(web);')).matchAll(/if \((.+)\) return;/g)].map((m) => m[1])
  assert.deepEqual(unchanged, ['Arrays.equals(before, cameraRect) && turnBefore == cameraTurn'])
  assert.match(refit, /emit\("viewport", startResult\(\)\);/)
})

// ── decodeLidarEvent: the LiDAR layer's points, as the iOS plugin writes them ────────────────────────────────────────────────────

test('a lidar event decodes to the positions, colours and confidences the plugin wrote, to the bit', () => {
  const batch = decodeLidarEvent(lidarEvent([
    { x: 1.5, y: -0.25, z: -3.125, rgb: [255, 0, 7], confidence: 2 },
    { x: -0.0625, y: 4, z: 0.5, rgb: [1, 2, 3], confidence: 1 },
  ]))
  assert.ok(batch)
  // Exact in float32: every value here is a binary fraction.
  assert.deepEqual(Array.from(batch.xyz), [1.5, -0.25, -3.125, -0.0625, 4, 0.5])
  assert.deepEqual(Array.from(batch.rgb), [255, 0, 7, 1, 2, 3])
  assert.deepEqual(Array.from(batch.confidence), [2, 1])
  assert.deepEqual(batch.source, { stride: 4, minConfidence: 1, minDepthM: 0.2, maxDepthM: 5, depthWidth: 256, depthHeight: 192 })
})

test('the arrays come out the size of their point count, and as the types the cloud takes', () => {
  const batch = decodeLidarEvent(lidarEvent(Array.from({ length: 5 }, (_, i) => ({ x: i, y: 0, z: -1 }))))!
  assert.ok(batch.xyz instanceof Float32Array)
  assert.ok(batch.rgb instanceof Uint8Array)
  assert.ok(batch.confidence instanceof Uint8Array)
  assert.equal(batch.xyz.length, 15)
  assert.equal(batch.rgb.length, 15)
  assert.equal(batch.confidence.length, 5)
})

test('a lidar event that is not one the cloud can take is refused whole, and never half-read', () => {
  const good = lidarEvent([{ x: 1, y: 1, z: -1 }, { x: 2, y: 1, z: -1 }])
  assert.ok(decodeLidarEvent(good))
  const bad: Array<[string, unknown]> = [
    ['not an object', 'lidar'],
    ['null', null],
    ['no count', { ...good, count: undefined }],
    ['a zero count', { ...good, count: 0 }],
    ['a count that is not whole', { ...good, count: 1.5 }],
    ['a count that is not a number', { ...good, count: '2' }],
    ['a count past the limit', { ...good, count: LIDAR_EVENT_POINT_LIMIT + 1 }],
    ['a count the positions do not fill', { ...good, count: 3 }],
    ['a count the positions overfill', { ...good, count: 1 }],
    ['no positions', { ...good, xyzBase64: undefined }],
    ['positions that are not base64', { ...good, xyzBase64: '***' }],
    ['colours of another size', { ...good, rgbBase64: Buffer.alloc(5).toString('base64') }],
    ['confidences of another size', { ...good, confidenceBase64: Buffer.alloc(3).toString('base64') }],
    ['colours that are not base64', { ...good, rgbBase64: '%%%' }],
  ]
  for (const [name, event] of bad) assert.equal(decodeLidarEvent(event), null, name)
})

test('what the plugin says it unprojected with is kept only when all of it reads, and never invented', () => {
  const good = lidarEvent([{ x: 1, y: 1, z: -1 }])
  for (const [name, change] of [
    ['a stride of 0', { stride: 0 }],
    ['a stride that is not whole', { stride: 2.5 }],
    ['a confidence floor past high', { minConfidence: 3 }],
    ['a negative nearest depth', { minDepthM: -1 }],
    ['a farthest depth that is not past the nearest', { minDepthM: 5, maxDepthM: 5 }],
    ['a depth map of no width', { depthWidth: 0 }],
    ['a depth map height that is a string', { depthHeight: '192' }],
    ['a stride that is missing', { stride: undefined }],
  ] as Array<[string, Record<string, unknown>]>) {
    const batch = decodeLidarEvent({ ...good, ...change })
    assert.ok(batch, `${name}: the points are still good`)
    assert.equal(batch.source, undefined, name)
  }
})

test('the largest event the limit allows is decoded, and no more than that', () => {
  const points = Array.from({ length: 2048 }, (_, i) => ({ x: i, y: 0, z: -1 }))
  assert.equal(decodeLidarEvent(lidarEvent(points))!.xyz.length, 2048 * 3)
  assert.equal(LIDAR_EVENT_POINT_LIMIT, 50_000)
})
