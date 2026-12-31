import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Euler, Matrix4, Quaternion } from 'three'
import { aimReturn } from '../../support/aim-floor-return.mjs'
import { captureViews } from '../../support/geometry-views.mjs'
import { nearOverheadCameras, nearOverheadPlan, recoverTilt, rescanNearOverhead, retainFloor, selectNearOverhead, supportedLowerTilts } from '../../support/near-overhead.mjs'
import { recoverFirstPass } from '../../support/recover-floor-returns.mjs'
import { observedCells } from '../../support/select-return-views.mjs'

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

test('tilt retries reproduce the original matrix only for an exact recorded orientation', async () => {
  const intrinsics = { width: 2, height: 1 }
  const ring = Array.from({ length: 240 }, () => ({ position: [1, 1.5, 2] }))
  const views = captureViews(ring, 0, '--tilt')
  const position = { x: 1, y: 1.5, z: 2 }
  for (let index = 18; index < 42; index++) {
    const transform = views[index].transform
    const { x, y, z, w } = new Quaternion().setFromRotationMatrix(new Matrix4().fromArray(transform.flat()).transpose())
    const pose = { position, rotation: { x, y, z, w } }
    const frame = { row: { index, intrinsics, pose }, depth: Buffer.concat([sample(1, 1000), sample(1, 0)]) }
    const render = async (camera: { transform: number[][] }, mode: string) => {
      assert.equal(mode, 'wide-return')
      assert.deepEqual(camera.transform, transform)
      return { bytes: Buffer.from('fresh'), depth: new Float32Array([1, 2]), mask: new Uint8Array([1, 1]) }
    }
    assert.equal((await recoverTilt(frame, render))?.added, 1)
    pose.rotation = { x: 0, y: 0, z: 0, w: 1 }
    assert.equal(await recoverTilt(frame, async (camera: { transform: number[][] }) => {
      assert.deepEqual(camera.transform[1], [0, 1, 0, 1.5])
      return { bytes: Buffer.from('conflict'), depth: new Float32Array([1.001, 2]), mask: new Uint8Array([1, 1]) }
    }), null)
  }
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

test('a floor trade must retain both the sampled grid and every native-resolution cell', async () => {
  const width = 480, height = 360, n = width * height, mid = 180 * width + 240
  const intrinsics = { width, height, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }
  const pose = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const row = { intrinsics, pose, depth: { width, height, intrinsics, unit: 'millimetre',
    encoding: 'raw', registration: 'color-frame' } }
  const empty = { row, depth: sample(n, 0) }
  const frames = Array.from({ length: 48 }, () => empty)
  const source = sample(n, 0)
  source.writeUInt16LE(1000, mid * 2)
  frames[18] = { row, depth: source }
  const captured = frames.map(frame => observedCells(frame.row, frame.depth))
  const attempt = async (pixel: number, mm: number, valid: boolean) => {
    let calls = 0
    const render = async () => {
      const mask = new Uint8Array(n), depth = new Float32Array(n)
      if (++calls === 2) {
        mask[pixel] = Number(valid)
        depth[pixel] = mm / 1000
      }
      return { bytes: Buffer.from('wider'), depth, mask }
    }
    const result = await retainFloor(frames, captured, 18, empty, render)
    assert.equal(calls, 2)
    assert.equal(frames[18].depth, source)
    assert.equal(frames[29], empty)
    return result
  }
  assert.equal(await attempt(mid, 1000, false), null)
  assert.equal(await attempt(mid + 1, 1300, true), null)
  assert.equal(await attempt(mid + 1, 6001, true), null)
  assert.equal(await attempt(mid + 1, 1000, true), null)
  const measured = await attempt(mid, 1000, true)
  assert.deepEqual(measured?.floor, { original: 1, sampledLost: 0, measuredOriginal: 1, measuredLost: 0 })
  assert.deepEqual(measured?.refills, [{ slot: 29, added: 1 }])
  assert.equal(measured?.proposed[29].depth.readUInt16LE(2 * mid), 1000)
  assert.throws(() => observedCells(row, source, 0))
  // A perfect stride-four score still fails if the removed tilt carried
  // a unique native-resolution measurement between those samples.
  source.writeUInt16LE(1500, 2 * (mid + 1))
  assert.equal(await attempt(mid, 1000, true), null)
})

test('aiming a return needs a fresh image that sees every target on the original grid', async () => {
  const width = 480, height = 360, n = width * height
  const intrinsics = { width, height, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }
  const position = { x: -.02, y: 1.02, z: -.02 }
  const row = { index: 44, intrinsics, pose: { position, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    depth: { width, height, intrinsics, unit: 'millimetre', encoding: 'raw', registration: 'color-frame' } }
  const below = new Set([-1 - 65536 ** 2])
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const depth = new Float32Array(n).fill(1)
  const mask = new Uint8Array(n)
  let calls = 0, accept = false
  const inverseBase = new Matrix4()
  const render = async (camera: { position: number[], transform: number[][] }, mode: string) => {
    assert.equal(mode, 'wide-return')
    assert.deepEqual(camera.position, [-.02, 1.02, -.02])
    calls++
    const m = new Matrix4().fromArray(camera.transform.flat()).transpose()
    if (calls === 1) inverseBase.copy(m).invert()
    if (calls > 4) {
      // This single-ray fixture used to refine a boundary roll to .30125.
      const rotation = new Euler().setFromRotationMatrix(inverseBase.clone().multiply(m), 'YXZ')
      assert(Math.abs(rotation.x) <= .1 + 1e-12)
      assert(Math.abs(rotation.y) <= .1 + 1e-12)
      assert(Math.abs(rotation.z) <= .3 + 1e-12)
    }
    if (accept && calls > 4) mask.fill(1)
    return { bytes: Buffer.from('fresh-' + calls), depth, mask }
  }
  assert.equal(await aimReturn(row, region(9), render), null)
  assert.equal(await aimReturn(row, new Set([30 * 65536]), render), null)
  assert.equal(calls, 0)
  assert.equal(await aimReturn(row, below, render), null)
  assert.equal(calls, 4)
  // A ray between samples can guide a correction. The corrected exposure
  // itself must still supply a valid sampled measurement.
  mask[180 * width + 241] = 1
  calls = 0
  assert.equal(await aimReturn(row, below, render), null)
  assert.equal(calls, 12)
  calls = 0
  accept = true
  const frame = await aimReturn(row, below, render)
  assert(frame)
  assert.equal(calls, 5)
  assert.equal(frame.row.index, 44)
  assert.equal(frame.row.sha256, hash(Buffer.from('fresh-5')))
  assert.equal(frame.row.depthSha256, hash(frame.depth))
  assert.notDeepEqual(frame.row.pose.rotation, row.pose.rotation)
  assert(observedCells(frame.row, frame.depth).has(-1 - 65536 ** 2))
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
  const overhead = new Set(initial.flatMap((f, i) => (i >= 30 && i < 42) || i >= 45
    ? [...observedCells(f.row, f.depth)] : []))
  const seen = new Set<number>(), confirmed = new Set<number>()
  for (const frame of frames) for (const cell of observedCells(frame.row, frame.depth)) {
    if (seen.has(cell)) confirmed.add(cell)
    seen.add(cell)
  }
  assert.deepEqual(result?.postRepair, {
    distinct: seen.size, confirmed: confirmed.size, original: overhead.size,
    lost: [...overhead].filter(key => !seen.has(key)).length,
  })
  assert.notDeepEqual(result?.after, result?.postRepair)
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
