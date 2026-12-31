import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { nearOverheadCameras, nearOverheadPlan, rescanNearOverhead, selectNearOverhead, supportedLowerTilts } from '../../support/near-overhead.mjs'
import { recoverFirstPass } from '../../support/recover-floor-returns.mjs'

const sample = (n: number, mm: number) => Buffer.alloc(n * 2, Buffer.from([mm & 255, mm >> 8]))
const region = (n: number, start = 0) => new Set(Array.from({ length: n }, (_, i) => start + i))

test('close returns require a clipped upper tilt and a substantial nearby ceiling measurement', async () => {
  const frames = Array.from({ length: 48 }, () => ({ depth: sample(32, 0) }))
  frames[45].depth = sample(32, 500)
  frames[29].depth = sample(32, 170)
  frames[32].depth = sample(32, 250)
  assert.equal(nearOverheadPlan(frames), null)
  frames[32].depth = sample(32, 249)
  frames[34].depth = sample(32, 160)
  frames[40].depth = sample(32, 100)
  frames[47].depth = sample(32, 800)
  assert.deepEqual(nearOverheadPlan(frames), { anchor: 45 })
  frames[45].depth = Buffer.concat([sample(3, 700), sample(29, 0)])
  assert.equal(nearOverheadPlan(frames), null)
  await assert.rejects(recoverFirstPass('', '', '', '', false, true), /requires --rebalance/)
})

test('the three candidates keep independent baselines relative to the anchor heading', () => {
  const intrinsics = { width: 480, height: 360 }
  const row = { intrinsics, pose: { position: { x: 1, y: 1.5, z: 2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }
  const [a, b, c] = nearOverheadCameras(row)
  assert.deepEqual(a.camera.position, [1.1, 1.5, 2.18])
  assert.deepEqual(b.camera.position, [.9, 1.5, 2.18])
  assert.deepEqual(c.camera.position, [1, 1.5, 2.26])
  for (const step of [a, b]) assert(step.pose.position.distanceTo(c.pose.position) >= .12)
  assert(a.camera.transform[1][2] < -.9)
  assert.equal(b.camera.transform[0][3], b.pose.position.x)
  row.pose.rotation = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }
  assert.deepEqual(nearOverheadCameras(row), [])
})

test('a lower tilt needs at least 98% support from sufficiently separated cameras', () => {
  const cells = Array.from({ length: 48 }, () => region(0))
  const positions = cells.map(() => ({ x: 0, y: 1, z: 0 }))
  cells[18] = region(100)
  cells[29] = region(100)
  cells[30] = region(98)
  cells[17] = region(100)
  positions[30].x = .119
  assert.deepEqual(supportedLowerTilts(cells, positions), [])
  positions[30].x = .12
  assert.deepEqual(supportedLowerTilts(cells, positions), [18, 29])
  cells[30].delete(0)
  assert.deepEqual(supportedLowerTilts(cells, positions), [])
})

test('original overhead coverage must remain at least 99% across both passes', () => {
  const cells = Array.from({ length: 48 }, () => region(100))
  const options = [region(25, 200), region(10, 300), region(0)]
  const original = region(101)
  assert.equal(selectNearOverhead(cells, original, [18], options)?.after.lost, 1)
  original.add(101)
  assert.equal(selectNearOverhead(cells, original, [18], options), null)
  options[1].add(101)
  assert.equal(selectNearOverhead(cells, original, [18], options)?.candidate, 1)
})

test('even a large gain cannot cost more than 1% of the multi-view cell count', () => {
  const cells = Array.from({ length: 48 }, () => region(100))
  const options = [region(200, 200), region(0), region(0)]
  cells[18].add(105)
  cells[42].add(105)
  assert.equal(selectNearOverhead(cells, region(100), [18], options)?.after.confirmed, 100)
  cells[18].add(106)
  cells[42].add(106)
  assert.equal(selectNearOverhead(cells, region(100), [18], options), null)
})

test('pick one lower tilt and one best new exposure, never a redundant or masked one', () => {
  const cells = Array.from({ length: 48 }, () => region(100))
  const options = [region(25, 200), region(10, 300), region(35, 400)]
  const result = selectNearOverhead(cells, region(100), [18, 29], options)
  assert.equal(result?.slot, 18)
  assert.equal(result?.candidate, 2)
  assert.equal(result?.gain, 175)
  assert.equal(selectNearOverhead(cells, region(100), [18], [region(0), region(100), region(99)]), null)
  for (const slot of [17, 30, 45]) assert.throws(() => selectNearOverhead(cells, region(100), [slot], options))
})

test('rescan commits complete photo, masked depth and pose records only for accepted exchanges', async () => {
  const width = 480, height = 360, n = width * height, mid = 180 * width + 240
  const intrinsics = { width, height, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const clipped = sample(n, 200), far = sample(n, 1400), near = sample(n, 550)
  const sparse = sample(n, 0)
  sparse.writeUInt16LE(200, mid * 2)
  const frames = Array.from({ length: 48 }, (_, i) => {
    const pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    let depth = far
    if (i === 46) depth = near
    if (i === 18) depth = sparse
    if (i === 19) depth = sample(n, 0)
    if (i === 32) depth = clipped
    if (i === 33) {
      pose.position.z = .2
      depth = sample(n, 400)
    }
    const photo = Buffer.from('prior')
    const row = { index: i, intrinsics, pose, depth: { width, height, intrinsics, unit: 'millimetre',
      encoding: 'raw', registration: 'color-frame' }, bytes: photo.length, sha256: hash(photo), depthSha256: hash(depth) }
    return { row, depth, photo }
  })
  const initial = frames.slice()
  const mask = new Uint8Array(n)
  let calls = 0
  const render = async (_camera: unknown, mode: string) => {
    calls++
    assert.equal(mode, 'wide-return')
    return { bytes: Buffer.from('fresh'), depth: new Float32Array(n).fill(.7), mask }
  }
  assert.equal(await rescanNearOverhead(frames, initial, render), null)
  assert.equal(calls, 3)
  assert.deepEqual(frames, initial)
  mask.fill(1)
  mask[mid] = 0
  const result = await rescanNearOverhead(frames, initial, render)
  assert.equal(calls, 7)
  assert.equal(result?.anchor, 46)
  assert.equal(result?.slot, 18)
  assert.deepEqual(result?.refill, { slot: 19, added: n - 1 })
  assert.deepEqual(frames[19].row.pose, initial[19].row.pose)
  assert.deepEqual(frames.flatMap((f, i) => f !== initial[i] ? [i] : []), [18, 19])
  const { row, photo, depth } = frames[18]
  assert.equal(row.index, 18)
  assert.notDeepEqual(row.pose, initial[18].row.pose)
  assert.equal(row.sha256, hash(photo))
  assert.equal(row.bytes, photo.length)
  assert.equal(row.depthSha256, hash(depth))
  assert.equal(depth.readUInt16LE(2 * mid), 0)
  assert.equal(depth.readUInt16LE(0), 700)
})
