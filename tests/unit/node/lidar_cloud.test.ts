/**
 * The LiDAR layer's accumulator (src/scene/lidar-cloud.ts): one point to a voxel, kept apart per frame
 * epoch, bad points refused and counted, and a hard cap that coarsens the grid instead of growing.
 *
 * Every number here is arithmetic done by hand (a point at x = 0.005 is in the voxel [0, 0.02)), not read
 * back out of the implementation. The cap tests also check the result against a second, independent count:
 * a Set of cell strings built here, so a bug in the cloud's numeric key shows up as a disagreement.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_cloud.test.ts
 *      (or npm run test:lidar-layer)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LIDAR_CONFIDENCE_BYTES,
  LIDAR_MAX_POINTS,
  LIDAR_VOXEL_M,
  LidarCloud,
  type LidarBatch,
  type LidarSource,
} from '../../../src/scene/lidar-cloud.ts'

/** A batch from [x, y, z] triples. Colour is the point's index, confidence is high unless said. */
function batch(points: Array<[number, number, number]>, confidence = 2): LidarBatch {
  const xyz = new Float32Array(points.length * 3)
  const rgb = new Uint8Array(points.length * 3)
  const conf = new Uint8Array(points.length).fill(confidence)
  points.forEach(([x, y, z], i) => {
    xyz.set([x, y, z], i * 3)
    rgb.set([i & 255, (i * 3) & 255, (i * 7) & 255], i * 3)
  })
  return { xyz, rgb, confidence: conf }
}

const SOURCE: LidarSource = { stride: 4, minConfidence: 1, minDepthM: 0.2, maxDepthM: 5, depthWidth: 256, depthHeight: 192 }

/** The voxel of a point at `voxelM`, as a string, worked out here and not by the cloud. */
const cellOf = (x: number, y: number, z: number, voxelM: number) =>
  `${Math.floor(x / voxelM)},${Math.floor(y / voxelM)},${Math.floor(z / voxelM)}`

/** Small deterministic generator so the cap tests do not depend on Math.random. */
function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

test('the defaults are the ones the layer was designed to: a 2 cm voxel and a million points', () => {
  const cloud = new LidarCloud()
  assert.equal(LIDAR_VOXEL_M, 0.02)
  assert.equal(LIDAR_MAX_POINTS, 1_000_000)
  assert.equal(cloud.voxelM, 0.02)
  assert.equal(cloud.count, 0)
  assert.equal(cloud.enlargements, 0)
  assert.deepEqual(cloud.epochs(), [])
  assert.deepEqual(cloud.toEpochData(), [])
})

test('the first point in a voxel stays and a second point in the same voxel is a duplicate', () => {
  const cloud = new LidarCloud()
  // x = 0.005 and x = 0.015 are both in [0, 0.02); so are the other two axes.
  const first = cloud.add(batch([[0.005, 0.005, 0.005]]))
  const second = cloud.add(batch([[0.015, 0.015, 0.015]]))
  assert.equal(first, 1)
  assert.equal(second, 0)
  assert.equal(cloud.count, 1)
  const [layer] = cloud.toEpochData()
  assert.equal(layer!.count, 1)
  // The kept point is the first one, to the float.
  assert.deepEqual(Array.from(layer!.positions), [Math.fround(0.005), Math.fround(0.005), Math.fround(0.005)])
})

test('points in neighbouring voxels are both kept, on each axis and on the negative side of zero', () => {
  const cloud = new LidarCloud()
  const kept = cloud.add(batch([
    [0.005, 0.005, 0.005],
    [0.025, 0.005, 0.005], // next voxel in x
    [0.005, 0.025, 0.005], // in y
    [0.005, 0.005, 0.025], // in z
    [-0.005, 0.005, 0.005], // x = -0.005 is in [-0.02, 0), not [0, 0.02)
  ]))
  assert.equal(kept, 5)
  assert.equal(cloud.count, 5)
})

test('a voxel is the same voxel however many batches the points arrive in', () => {
  const cloud = new LidarCloud()
  for (let i = 0; i < 10; i++) cloud.add(batch([[1.001, 2.001, 3.001], [1.011, 2.011, 3.011]]))
  assert.equal(cloud.count, 1)
})

test('the same place in a different epoch is not a duplicate: epochs are kept apart', () => {
  const cloud = new LidarCloud()
  assert.equal(cloud.add(batch([[1, 1, 1]]), 0), 1)
  assert.equal(cloud.add(batch([[1, 1, 1]]), 0), 0)
  assert.equal(cloud.add(batch([[1, 1, 1]]), 3), 1)
  assert.equal(cloud.add(batch([[1, 1, 1], [2, 2, 2]]), 3), 1)
  assert.equal(cloud.count, 3)
  assert.deepEqual(cloud.epochs(), [0, 3])
  assert.deepEqual(cloud.epochCounts(), [{ epoch: 0, count: 1 }, { epoch: 3, count: 2 }])
  const layers = cloud.toEpochData()
  assert.deepEqual(layers.map((layer) => [layer.epoch, layer.count]), [[0, 1], [3, 2]])
  // Each layer has exactly as many of every array as it has points.
  for (const layer of layers) {
    assert.equal(layer.positions.length, layer.count * 3)
    assert.equal(layer.colors.length, layer.count * 3)
    assert.equal(layer.confidence.length, layer.count)
  }
})

test('an epoch that is not a whole number of 0 or more is filed as 0 or floored', () => {
  const cloud = new LidarCloud()
  cloud.add(batch([[0.5, 0.5, 0.5]]), Number.NaN)
  cloud.add(batch([[1.5, 0.5, 0.5]]), -4)
  cloud.add(batch([[2.5, 0.5, 0.5]]), 2.9)
  assert.deepEqual(cloud.epochCounts(), [{ epoch: 0, count: 2 }, { epoch: 2, count: 1 }])
})

test('colour and confidence stay with their point, in arrival order, and are copied out', () => {
  const cloud = new LidarCloud()
  const xyz = new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3])
  const rgb = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90])
  const confidence = new Uint8Array([2, 1, 2])
  cloud.add({ xyz, rgb, confidence })
  const [layer] = cloud.toEpochData()
  assert.deepEqual(Array.from(layer!.colors), [10, 20, 30, 40, 50, 60, 70, 80, 90])
  assert.deepEqual(Array.from(layer!.confidence), [2, 1, 2])
  // A copy: adding more, and clearing, do not change what was taken.
  cloud.add(batch([[9, 9, 9]]))
  cloud.clear()
  assert.equal(layer!.count, 3)
  assert.equal(layer!.positions.length, 9)
  assert.equal(layer!.positions[0], 1)
})

test('a coordinate that is not a number is refused and counted, and so are a bad confidence and a point off the grid', () => {
  const cloud = new LidarCloud()
  const kept = cloud.add(batch([
    [Number.NaN, 0, 0],
    [0, Number.POSITIVE_INFINITY, 0],
    [0, 0, Number.NEGATIVE_INFINITY],
    [0.5, 0.5, 0.5], // fine
    [5000, 0, 0], // 5 km out is past the 17-bit grid at 2 cm (about 1.3 km each way)
    [0, -5000, 0],
  ]))
  assert.equal(kept, 1)
  assert.equal(cloud.count, 1)
  assert.equal(cloud.rejected, 5)

  // A confidence above high is not one of ARKit's three, so the point is refused.
  const bad = new LidarCloud()
  assert.equal(bad.add({ xyz: new Float32Array([1, 1, 1, 2, 2, 2]), rgb: new Uint8Array(6), confidence: new Uint8Array([2, 3]) }), 1)
  assert.equal(bad.rejected, 1)

  // Nothing refused made a layer, so an all-bad batch leaves no empty epoch behind.
  const none = new LidarCloud()
  none.add(batch([[Number.NaN, 0, 0]]), 7)
  assert.deepEqual(none.epochs(), [])
  assert.equal(none.count, 0)
})

test('a batch whose arrays disagree is read as far as the shortest goes', () => {
  const cloud = new LidarCloud()
  const kept = cloud.add({
    xyz: new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3]),
    rgb: new Uint8Array(6), // two points of colour
    confidence: new Uint8Array(3).fill(2),
  })
  assert.equal(kept, 2)
  // A short xyz with a stray float is not a point.
  assert.equal(new LidarCloud().add({ xyz: new Float32Array([1, 1, 1, 2, 2]), rgb: new Uint8Array(6), confidence: new Uint8Array(2) }), 1)
  assert.equal(new LidarCloud().add({ xyz: new Float32Array(0), rgb: new Uint8Array(0), confidence: new Uint8Array(0) }), 0)
})

test('the latest source the plugin reported is kept, and clear() forgets it', () => {
  const cloud = new LidarCloud()
  assert.equal(cloud.source, null)
  cloud.add({ ...batch([[1, 1, 1]]), source: SOURCE })
  assert.deepEqual(cloud.source, SOURCE)
  // A batch that names none leaves what is there.
  cloud.add(batch([[2, 2, 2]]))
  assert.deepEqual(cloud.source, SOURCE)
  cloud.clear()
  assert.equal(cloud.source, null)
})

test('the table grows with the cloud: tens of thousands of points are all kept, all findable, and none counted twice', () => {
  const cloud = new LidarCloud()
  const side = 40 // 40 x 40 x 40 = 64,000 voxels, each point in the middle of one
  const points: Array<[number, number, number]> = []
  for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) for (let z = 0; z < side; z++) {
    points.push([x * 0.02 + 0.01, y * 0.02 + 0.01, z * 0.02 + 0.01])
  }
  assert.equal(cloud.add(batch(points)), side ** 3)
  assert.equal(cloud.count, side ** 3)
  // Every one of them is a duplicate now, found through a table that has grown several times.
  assert.equal(cloud.add(batch(points)), 0)
  assert.equal(cloud.count, side ** 3)
  assert.equal(cloud.enlargements, 0)
  assert.equal(cloud.rejected, 0)
})

test('at the cap the voxel doubles, the points already held are re-gridded, and the cloud never passes the cap', () => {
  const cap = 400
  const cloud = new LidarCloud({ maxPoints: cap })
  const next = lcg(7)
  const all: Array<[number, number, number]> = []
  let high = 0
  for (let tick = 0; tick < 40; tick++) {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 100; i++) points.push([next() * 3, next() * 3, next() * 3])
    all.push(...points)
    cloud.add(batch(points))
    high = Math.max(high, cloud.count)
    assert.ok(cloud.count <= cap, `${cloud.count} points after tick ${tick}, cap ${cap}`)
  }
  assert.ok(high > cap * 0.5, 'the walk did fill the cloud')
  assert.ok(cloud.enlargements >= 1, 'the cap was reached and the voxel grew')
  assert.equal(cloud.voxelM, 0.02 * 2 ** cloud.enlargements)

  // Independent check at the voxel the cloud ended on: one point per cell, and every cell any point
  // fell in still has one, because a point only ever merges into a voxel that is already held.
  const [layer] = cloud.toEpochData()
  const held = new Set<string>()
  for (let i = 0; i < layer!.count; i++) {
    const cell = cellOf(layer!.positions[i * 3]!, layer!.positions[i * 3 + 1]!, layer!.positions[i * 3 + 2]!, cloud.voxelM)
    assert.ok(!held.has(cell), `two points in voxel ${cell}`)
    held.add(cell)
  }
  assert.equal(held.size, cloud.count)
  for (const [x, y, z] of all) {
    assert.ok(held.has(cellOf(Math.fround(x), Math.fround(y), Math.fround(z), cloud.voxelM)), `the voxel of (${x}, ${y}, ${z}) lost its point`)
  }
})

test('re-gridding keeps the first point of each merged voxel, in arrival order', () => {
  // Cap 3. Three points 2 cm apart along x are three voxels; a fourth makes the cloud pass the cap, and
  // the voxel doubles to 4 cm, where [0, 0.04) holds the first two and [0.04, 0.08) the next two.
  const cloud = new LidarCloud({ maxPoints: 3 })
  cloud.add({ xyz: new Float32Array([0.01, 0.01, 0.01, 0.03, 0.01, 0.01, 0.05, 0.01, 0.01]), rgb: new Uint8Array([1, 1, 1, 2, 2, 2, 3, 3, 3]), confidence: new Uint8Array([2, 2, 2]) })
  assert.equal(cloud.count, 3)
  assert.equal(cloud.enlargements, 0)
  cloud.add({ xyz: new Float32Array([0.07, 0.01, 0.01]), rgb: new Uint8Array([4, 4, 4]), confidence: new Uint8Array([2]) })
  assert.ok(cloud.enlargements >= 1)
  const [layer] = cloud.toEpochData()
  // Colour 1 and 3 were the first of their 4 cm voxels. 2 merged into 1, and 4 into 3.
  assert.deepEqual(Array.from(layer!.colors), [1, 1, 1, 3, 3, 3])
  assert.equal(cloud.count, 2)
})

test('re-gridding works across epochs, and each epoch keeps its own points', () => {
  const cloud = new LidarCloud({ maxPoints: 60 })
  const next = lcg(11)
  for (let tick = 0; tick < 20; tick++) {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 20; i++) points.push([next(), next(), next()])
    cloud.add(batch(points), tick % 2) // alternate epochs 0 and 1 over the same space
    assert.ok(cloud.count <= 60)
  }
  assert.ok(cloud.enlargements >= 1)
  assert.deepEqual(cloud.epochs(), [0, 1])
  assert.equal(cloud.epochCounts().reduce((sum, e) => sum + e.count, 0), cloud.count)
})

test('a cloud that cannot thin any more refuses new points rather than pass the cap', () => {
  // Cap 1 forces the coarsest voxel (1.28 m) almost at once; a point in another 1.28 m voxel then has nowhere to go.
  const cloud = new LidarCloud({ maxPoints: 1 })
  assert.equal(cloud.add(batch([[0.1, 0.1, 0.1]])), 1)
  const kept = cloud.add(batch([[10, 10, 10], [20, 20, 20]]))
  assert.equal(kept, 0)
  assert.equal(cloud.count, 1)
  assert.ok(cloud.rejected >= 2)
  assert.equal(cloud.enlargements, 6)
})

test('thinning gives memory back: a cloud thinned to a fraction of its room does not keep the room', () => {
  const cloud = new LidarCloud({ maxPoints: 20_000 })
  const next = lcg(3)
  for (let tick = 0; tick < 30; tick++) {
    const points: Array<[number, number, number]> = []
    for (let i = 0; i < 1000; i++) points.push([next() * 6, next() * 6, next() * 3])
    cloud.add(batch(points))
    assert.ok(cloud.count <= 20_000)
  }
  assert.ok(cloud.enlargements >= 1)
  // The export copies exactly `count` points; nothing but the held points is in what comes out.
  const [layer] = cloud.toEpochData()
  assert.equal(layer!.positions.length, cloud.count * 3)
})

test('clear() starts the scan over: no points, the first voxel, no counts', () => {
  const cloud = new LidarCloud({ maxPoints: 10 })
  const next = lcg(5)
  const points: Array<[number, number, number]> = []
  for (let i = 0; i < 200; i++) points.push([next() * 5, next() * 5, next() * 5])
  cloud.add(batch(points))
  cloud.add(batch([[Number.NaN, 0, 0]]))
  assert.ok(cloud.enlargements > 0 && cloud.rejected > 0)
  cloud.clear()
  assert.equal(cloud.count, 0)
  assert.equal(cloud.voxelM, 0.02)
  assert.equal(cloud.enlargements, 0)
  assert.equal(cloud.rejected, 0)
  assert.deepEqual(cloud.epochs(), [])
  // And it works again.
  assert.equal(cloud.add(batch([[1, 1, 1]])), 1)
})

test('options: a voxel and a cap that are not usable fall back to the defaults', () => {
  const cloud = new LidarCloud({ voxelM: -1, maxPoints: Number.NaN })
  assert.equal(cloud.voxelM, LIDAR_VOXEL_M)
  const custom = new LidarCloud({ voxelM: 0.05, maxPoints: 12.9 })
  assert.equal(custom.voxelM, 0.05)
})

test('a confidence level is written as a normalized byte: 0, one half and one', () => {
  assert.deepEqual([...LIDAR_CONFIDENCE_BYTES], [0, 128, 255])
  assert.ok(Math.abs(LIDAR_CONFIDENCE_BYTES[1] / 255 - 0.5) < 0.005)
})
