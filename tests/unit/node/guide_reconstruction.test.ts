import { PlaneGeometry } from 'three'
import { prepareReconstruction, createCapture } from '../../../src/viewer/guide/reconstruction.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { roomFile } from '../../support/guide-room.ts'
import { importRoom } from '../../../src/viewer/guide/reconstruction-import.ts'
import {
  builder,
  floorAt,
  meshQuality,
  readMesh,
  roomSurface,
} from '../../../src/viewer/guide/reconstruction-geometry.ts'

test('metric Build room round trip preserves the frame and measured height without carrying metadata or media', async () => {
  const room = importRoom(await roomFile())
  assert.deepEqual(Object.keys(room).sort(), ['indices', 'origin', 'source', 'xyz'])
  assert.equal(room.source, 'mesh')
  assert.equal(room.origin, 'import')
  assert(!JSON.stringify(room).includes('private marker'))
  assert.deepEqual(readMesh(JSON.parse(JSON.stringify(room))), room)
  const q = meshQuality(room)
  assert.equal(q.triangles, 36)
  assert.equal(q.vertices, 24)
  assert.equal(q.heightM, 2.6)
  assert.ok(q.floorM2 >= 20 && q.verticalM2 >= 46)
  const surface = roomSurface(room)
  assert.deepEqual(surface.geometry.boundingBox!.min.toArray(), [-2, 0, -3.5])
  assert.equal(surface.geometry.boundingBox!.max.z, 1.5)
  assert.ok(floorAt(room, 0, -1))
  assert.ok(floorAt(room, -2, -3.5))
  assert.ok(!floorAt(room, 0, 1.6))
  assert.ok(!floorAt(room, NaN, -1))
  const at = surface.geometry.getAttribute('position')
  const normals = surface.geometry.getAttribute('normal')
  for (let i = 0; i < at.count; i += 3) {
    if (at.getY(i) > 2.5 && at.getY(i + 1) > 2.5 && at.getY(i + 2) > 2.5)
      assert.ok(normals.getY(i) < -0.99, 'see into the room through its ceiling')
    if (at.getY(i) === 0 && at.getY(i + 1) === 0 && at.getY(i + 2) === 0)
      assert.ok(normals.getY(i) > 0.99, 'floor faces up')
  }
  surface.geometry.dispose()
  for (const m of [surface.material].flat()) m.dispose()
})

test('reject relative, untracked, incomplete or damaged inputs instead of fitting the plan', async () => {
  for (const metadata of [
    { scale: 'relative' },
    { scale: 'estimated-metric' },
    { poseSource: 'colmap' },
    { epoch: null },
    { epoch: -1 },
    { epoch: 1.5 },
    { version: 2 },
  ]) {
    const bytes = await roomFile(metadata)
    assert.throws(() => importRoom(bytes), /metric Build room/)
  }
  for (const floor of [
    null,
    { center: [0, 1.3, -1] },
    { boundary: 'extent' },
    {
      corners: [
        [0, 1.25, 0],
        [1, 1.25, 1],
        [2, 1.25, 2],
      ],
    },
  ]) {
    const bytes = await roomFile({}, floor)
    assert.throws(() => importRoom(bytes), /floor contour/)
  }
  const bad = await roomFile({ triangles: 48 })
  assert.throws(() => importRoom(bad), /damaged/)
  const data = await roomFile()
  assert.throws(() => importRoom(data.slice(0, -4)), /GLB/)
  const view = new DataView(data)
  view.setFloat32(28 + view.getUint32(12, true), NaN, true)
  assert.throws(() => importRoom(data), /geometry/)
})

test('registered fused depth can add measured relief to a plan; native meshes take precedence', async () => {
  const fused = importRoom(await roomFile({ source: 'planes' }, {}, true))
  assert.equal(fused.source, 'depth')
  assert.equal(fused.origin, 'import')
  assert.equal(meshQuality(fused).heightM, 2.6)
  assert.ok(floorAt(fused, 0, -1))
  const invalid = await roomFile({ source: 'planes', fusedDepth: { frames: 1, triangles: 12 } }, {}, true)
  assert.throws(() => importRoom(invalid), /damaged/)
  assert.equal(importRoom(await roomFile({ source: 'mesh' }, {}, true)).source, 'mesh')
})

test('bounded Memory mesh validation rejects invalid coordinates, shapes and degenerate triangles', () => {
  const valid = { origin: 'headset', source: 'planes', xyz: [0, 0, 0, 1000, 0, 0, 0, 0, 1000], indices: [0, 1, 2] }
  assert.deepEqual(readMesh(valid), valid)
  for (const input of [
    null,
    {},
    [],
    { origin: 'import' },
    { ...valid, extra: 'private' },
    { ...valid, origin: 'unknown' },
    { ...valid, source: 'unknown' },
    { ...valid, xyz: [0, 0, 0, 1000, 0, 0, 2000, 0, 0] },
    { ...valid, xyz: [...valid.xyz, 0] },
    ...[NaN, Infinity, '0', null, undefined, 1.1, 100001, -100001].map((x) => ({
      ...valid,
      xyz: [x, ...valid.xyz.slice(1)],
    })),
    ...[[], [1], [1, 2, 3], [-1, 0, 1], [1, 1, 2], [0, 1, 2.5], [0, , 2], Array(90003).fill(0)].map((indices) => ({
      ...valid,
      indices,
    })),
    { ...valid, xyz: Array(60003).fill(0) },
  ])
    assert.throws(() => readMesh(input), /geometry/)
})

test('partial reconstructions fail and unsupported parts of a floor stay empty', () => {
  const walls = [0, 0, 0, 2, 0, 0, 2, 2, 0]
  const floor = [0, 0, 0, 2, 0, 0, 0, 0, 2]
  const build = builder('headset', 'planes', 0)
  build.add(walls)
  assert.throws(() => build.finish(), /floor/)
  const ground = builder('headset', 'planes', 0)
  ground.add(floor)
  assert.throws(() => ground.finish(), /partial/)
  const combined = builder('headset', 'planes', 0)
  combined.add([...floor, ...walls, ...floor, 50, 0, 0, 50.00001, 0, 0, 51, 0, 0])
  const room = combined.finish()
  assert.equal(room.indices.length, 6)
  assert.equal(room.xyz.length, 12, 'discard isolated points when triangles collapse')
  assert.equal(floorAt(room, 1, 1), true)
  assert.equal(floorAt(room, 1.1, 1.1), false)
  assert.equal(floorAt(room, 2, 1), false)
  assert.throws(() => builder('import', 'mesh', 0).add(floor, [0, 1, 3]), /geometry/)
  assert.throws(() => builder('import', 'mesh', 0).add(floor, [0, 1, 1 / 3]), /geometry/)
})

test('dense walls simplify without moving the floor, borders or a disconnected feature', async () => {
  await prepareReconstruction()
  const wall = new PlaneGeometry(4, 2.6, 160, 128).translate(0, 1.3, -2)
  const room = builder('headset', 'mesh', 0)
  const floor = [-2, 0, -2, 2, 0, -2, 2, 0, 2, -2, 0, 2]
  room.add(floor, [0, 1, 2, 0, 2, 3])
  room.add(wall.getAttribute('position').array, wall.getIndex()!.array)
  room.add([1, 0.75, 1, 1, 0.75, 1.1, 1.1, 0.75, 1])
  const result = room.finish()
  const q = meshQuality(result)
  assert.ok(q.triangles <= 30000 && q.vertices <= 20000)
  assert.equal(q.floorM2, 16)
  assert.equal(q.heightM, 2.6)
  assert.ok(floorAt(result, 2, 2))
  assert.ok(!floorAt(result, 2.001, 2))
  const keys = new Set<string>()
  for (let i = 0; i < result.xyz.length; i += 3) keys.add(result.xyz.slice(i, i + 3).join(','))
  assert.ok(keys.has('1000,750,1000'))
  for (let i = 0; i <= 160; i++) assert.ok(keys.has(-2000 + 25 * i + ',2600,-2000'))
  const denseFloor = builder('headset', 'mesh', 0)
  denseFloor.add(wall.getAttribute('position').array, wall.getIndex()!.array)
  wall.translate(0, -1.3, 2).rotateX(-Math.PI / 2)
  denseFloor.add(wall.getAttribute('position').array, wall.getIndex()!.array)
  assert.throws(() => denseFloor.finish(), /too detailed/)
  wall.dispose()
})

test('a refused or reset scene cannot return a stale map', () => {
  const frame = { session: {} } as XRFrame
  const floor = {} as XRReferenceSpace
  const capture = createCapture()
  assert.match(capture.frame(frame, floor), /unavailable/)
  assert.throws(() => capture.finish(), /No mapped geometry/)
  const reset = createCapture()
  reset.frame(frame, floor)
  assert.match(reset.frame(frame, {} as XRReferenceSpace), /Tracking changed/)
  assert.throws(() => reset.finish(), /Tracking changed/)
})
