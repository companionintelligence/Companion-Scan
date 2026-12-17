/**
 * What the steel thread sends for one synthetic scan: the keyframes' poses and records, the sidecar and its detections, the
 * finalize body, the Idempotency-Key and the GLB (scripts/lib/steel-thread/frames.ts, sidecar.ts, glb.ts). Each record is
 * checked against the Scan contract fixtures, and the sidecar is read back with the server's own reader. No network.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/steel_thread_upload.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Jimp } from 'jimp'
import { NodeIO } from '@gltf-transform/core'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { factsFromBox } from '../../../src/shared/object-facts.ts'
import { mulberry32 } from '../../../src/shared/test-homes.ts'
import { rotateY, yawQuat, type Quat, type Vec3 } from '../../../scripts/lib/eval-rooms/geometry.ts'
import { generateSynthetic, NOISE_PRESETS, syntheticRooms } from '../../../scripts/lib/eval-rooms/synthetic.ts'
import { contractProblems, type Fields, type Values } from '../../../scripts/lib/steel-thread/contract.ts'
import { keyframeMeta, lookRotation, orbitPose, placeholderJpeg, quatOfColumns } from '../../../scripts/lib/steel-thread/frames.ts'
import { buildScanGlb, floorExtent, roomSurfacePoints } from '../../../scripts/lib/steel-thread/glb.ts'
import { buildSidecar, detectionOf, finalizeBody, IDENTITY_TRANSFORM, uploadKeyOf } from '../../../scripts/lib/steel-thread/sidecar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FIXTURES = join(ROOT, 'tests', 'fixtures', 'scan-contract')
const read = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))

const sidecarContract = read('scan-sidecar.json') as unknown as { fields: Fields; values: Values }
const keyframeContract = read('keyframe-meta.json') as unknown as { fields: Fields; values: Values }
const finalizeContract = read('session-finalize.json') as unknown as { request: { fields: Fields } }

function near(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`)
}

/** A vector turned by a unit quaternion, v' = q v q*, with the quaternion given as x, y, z, w. */
function turn(v: Vec3, q: Quat): Vec3 {
  const [x, y, z, w] = q
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const u: Vec3 = [x, y, z]
  const uv = cross(u, v)
  const uuv = cross(u, uv)
  return [v[0] + 2 * (w * uv[0] + uuv[0]), v[1] + 2 * (w * uv[1] + uuv[1]), v[2] + 2 * (w * uv[2] + uuv[2])]
}

const quatOf = (q: { x: number; y: number; z: number; w: number }): Quat => [q.x, q.y, q.z, q.w]

test('a camera looks down its own -z: the rotation turns -z to the direction from the camera to its target', () => {
  const cases: Array<[Vec3, Vec3]> = [
    [[0, 1.4, 0], [2, 0.9, -1]],
    [[-1.5, 1.4, 2], [0, 0.9, 0]],
    [[0.3, 1.6, 0.3], [0.3, 0.9, -2]],
  ]
  for (const [position, target] of cases) {
    const direction = [target[0] - position[0], target[1] - position[1], target[2] - position[2]]
    const length = Math.hypot(...(direction as Vec3))
    const looked = turn([0, 0, -1], quatOf(lookRotation(position, target)))
    for (let i = 0; i < 3; i++) near(looked[i]!, direction[i]! / length, 1e-9)
  }
})

test('the rotations the steel thread writes are unit quaternions, and a rotation from columns is the one its columns say', () => {
  const pose = orbitPose({ centre: [0, 0, 0], index: 3, count: 6, radiusM: 1.2, eyeHeightM: 1.4, targetHeightM: 0.9 })
  near(Math.hypot(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w), 1, 1e-9)
  const identity = quatOfColumns([1, 0, 0], [0, 1, 0], [0, 0, 1])
  near(identity.w, 1)
  near(identity.x + identity.y + identity.z, 0)
})

test('an orbit keyframe stands on its circle and looks at the middle of the room', () => {
  const count = 8
  for (let index = 0; index < count; index++) {
    const pose = orbitPose({ centre: [0.5, 0, -0.5], index, count, radiusM: 1.5, eyeHeightM: 1.4, targetHeightM: 0.9 })
    near(Math.hypot(pose.position.x - 0.5, pose.position.z + 0.5), 1.5)
    near(pose.position.y, 1.4)
    const looked = turn([0, 0, -1], quatOf(pose.rotation))
    const toCentre = [0.5 - pose.position.x, 0.9 - pose.position.y, -0.5 - pose.position.z]
    const length = Math.hypot(...(toCentre as Vec3))
    for (let i = 0; i < 3; i++) near(looked[i]!, toCentre[i]! / length, 1e-9)
  }
})

test('a keyframe record fits the contract, with the intrinsics of its picture', () => {
  const pose = orbitPose({ centre: [0, 0, 0], index: 1, count: 4, radiusM: 1, eyeHeightM: 1.4, targetHeightM: 0.9 })
  const meta = keyframeMeta({ index: 1, capturedAtMs: 1_767_225_600_000, pose, width: 160, height: 120, fovYDeg: 60 })
  assert.deepEqual(contractProblems(meta, keyframeContract.fields, true, keyframeContract.values), [])
  const intrinsics = meta['intrinsics'] as Record<string, number>
  near(intrinsics['fy']!, 120 / 2 / Math.tan((60 * Math.PI) / 360), 1e-9)
  near(intrinsics['cx']!, 80)
  near(intrinsics['aspect']!, 160 / 120, 1e-12)
})

test('a placeholder keyframe is a JPEG of the size asked for', async () => {
  const bytes = await placeholderJpeg(4, 160, 120)
  assert.deepEqual([...bytes.slice(0, 3)], [0xff, 0xd8, 0xff])
  const image = await Jimp.read(Buffer.from(bytes))
  assert.equal(image.bitmap.width, 160)
  assert.equal(image.bitmap.height, 120)
})

test('a detection turns the way the harness turns a box: its local +x points to (cos yaw, 0, -sin yaw)', () => {
  const yaw = 0.6
  const pointed = turn([1, 0, 0], yawQuat(yaw))
  const expected = rotateY([1, 0, 0], yaw)
  for (let i = 0; i < 3; i++) near(pointed[i]!, expected[i]!, 1e-9)
})

test('a detection carries its position, its turn, its size as facts in millimetres, and its box', () => {
  const detection = detectionOf({ id: 'scan-a-box-1', label: 'sofa', center: [1, 0.425, -2], size: [2, 0.85, 0.9], yaw: 0.2, score: 0.8 })
  assert.equal(detection['objectId'], 'scan-a-box-1')
  assert.deepEqual(detection['worldPos'], { x: 1, y: 0.425, z: -2 })
  assert.deepEqual(detection['facts'], { lengthMm: 2000, widthMm: 900, heightMm: 850 })
  assert.deepEqual(detection['factSources'], { lengthMm: 'vision', widthMm: 'vision', heightMm: 'vision' })
  const box = detection['obb'] as { size: Vec3; basis: string }
  assert.deepEqual(box.size, { x: 2, y: 0.85, z: 0.9 })
  assert.equal(box.basis, 'bbox-at-distance')
})

test('a box with no confidence cannot be a detection, and the error says which', () => {
  assert.throws(
    () => detectionOf({ id: 'x-box-1', label: 'lamp', center: [0, 0, 0], size: [0.2, 0.4, 0.2], yaw: 0, score: undefined }),
    /x-box-1: a detection needs a confidence/,
  )
})

test('the sidecar of a synthetic scan fits the contract, names its Place and session, and is read back by the server', () => {
  const run = generateSynthetic({ seed: 1, noise: NOISE_PRESETS.medium, scans: 2 })
  const set = run.sets[0]!
  const sidecar = buildSidecar({
    set, sessionId: 'sess-test-1', projectId: 'proj-test-1', scanName: 'living-rect scan-a seed 1', capturedAt: set.capturedAt!,
    keyframeCount: 6, pointCount: 600, separationM: 5,
  })
  assert.deepEqual(contractProblems(sidecar, sidecarContract.fields, true, sidecarContract.values), [])
  assert.equal(sidecar['detectionCount'], set.boxes.length)
  assert.equal(sidecar['projectId'], 'proj-test-1')
  assert.equal(sidecar['sessionId'], 'sess-test-1')
  assert.deepEqual(sidecar['projectTransform'], IDENTITY_TRANSFORM)
  assert.equal(sidecar['calibrationMethod'], 'two-point-ground')
  assert.equal(sidecar['calibrationStatus'], 'provisional')
  const calibration = sidecar['calibration'] as Record<string, unknown>
  assert.equal(calibration['separationM'], 5)
  assert.equal(calibration['residualM'], 0)

  const read = readSidecarDetections(sidecar['detections'])
  assert.equal(read.length, set.boxes.length, 'every detection is kept by the server reader')
  assert.deepEqual(read.map((detection) => detection.label), set.boxes.map((box) => box.label))
  assert.deepEqual(read.map((detection) => detection.objectId), set.boxes.map((box) => box.id))
  const first = read[0]!
  assert.deepEqual(first.facts, factsFromBox({ x: set.boxes[0]!.size![0], y: set.boxes[0]!.size![1], z: set.boxes[0]!.size![2] }))
  assert.ok(first.obb, 'the server reads the oriented box')
})

test('the finalize body and the Idempotency-Key are what the contract asks for', () => {
  const body = finalizeBody({ glbFilename: 'steel-thread-living-rect-scan-a.glb', pointCount: 600, detectionCount: 9, poseCount: 6 })
  assert.deepEqual(contractProblems(body, finalizeContract.request.fields, true), [])
  const glb = new Uint8Array([97, 98, 99])
  assert.equal(uploadKeyOf('sess-abc', glb), 'sess-abc:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('the GLB holds the room, its points, its camera path and one node per detection, named and tagged as the scanner names them', async () => {
  const truth = syntheticRooms(1)[0]!
  const set = generateSynthetic({ seed: 1, noise: NOISE_PRESETS.none, scans: 1 }).sets[0]!
  const detections = set.boxes.map((box) => ({
    objectId: box.id, label: box.label, confidence: box.score!, center: box.center, yaw: box.yaw, size: box.size!, description: `synthetic ${box.label}`,
  }))
  const points = roomSurfacePoints(truth, 120, mulberry32(9))
  const cameraPath: Vec3[] = [[0, 1.4, 1], [1, 1.4, 0], [0, 1.4, -1]]
  const bytes = await buildScanGlb({
    roomId: truth.roomId, scanName: 'test', sessionId: 'sess-glb', capturedAt: set.capturedAt!, detections, points, cameraPath, floor: floorExtent(truth),
  })
  const document = await new NodeIO().readBinary(bytes)
  const nodes = document.getRoot().listNodes()
  const byName = new Map(nodes.map((node) => [node.getName(), node]))
  const scene = document.getRoot().listScenes()[0]!
  assert.equal(scene.getExtras()['sessionId'], 'sess-glb')
  assert.equal(scene.getExtras()['detectionCount'], detections.length)
  for (const detection of detections) {
    const node = byName.get(detection.objectId)
    assert.ok(node, `the node ${detection.objectId} is in the GLB`)
    const extras = node.getExtras() as Record<string, unknown>
    assert.equal(extras['objectId'], detection.objectId)
    assert.equal(extras['label'], detection.label)
    assert.equal(extras['sessionId'], 'sess-glb')
    const translation = node.getTranslation()
    for (let i = 0; i < 3; i++) near(translation[i]!, detection.center[i]!, 1e-6)
  }
  const cloud = byName.get('point-cloud')!
  const primitive = cloud.getMesh()!.listPrimitives()[0]!
  assert.equal(primitive.getAttribute('POSITION')!.getCount(), 120)
  assert.equal(byName.get('camera-path')!.getMesh()!.listPrimitives()[0]!.getAttribute('POSITION')!.getCount(), cameraPath.length)
})

test('the points of a synthetic room lie on its surfaces, inside its walls and between its floor and ceiling', () => {
  const truth = syntheticRooms(2)[0]!
  const points = roomSurfacePoints(truth, 300, mulberry32(4))
  assert.equal(points.length, 900)
  const extent = floorExtent(truth)
  for (let i = 0; i < points.length; i += 3) {
    assert.ok(Math.abs(points[i]!) <= extent.widthM / 2 + 0.5, 'x is inside the room')
    assert.ok(points[i + 1]! >= -1e-6 && points[i + 1]! <= truth.planes.find((plane) => plane.kind === 'ceiling')!.center[1] + 1e-6, 'y is between floor and ceiling')
  }
})

test('the floor extent of a turned room is the bounding box of its turned floor', () => {
  const bedroom = syntheticRooms(1)[2]!
  const extent = floorExtent(bedroom)
  const angle = (25 * Math.PI) / 180
  near(extent.widthM, 2.8 * Math.cos(angle) + 6.4 * Math.sin(angle), 1e-6)
  near(extent.depthM, 2.8 * Math.sin(angle) + 6.4 * Math.cos(angle), 1e-6)
})
