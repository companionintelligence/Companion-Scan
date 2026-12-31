import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { ceilingGain, wideReturn, widenCeiling } from '../../support/wide-ceiling.mjs'
import { observedCells } from '../../support/select-return-views.mjs'

const width = 480, height = 360, pixels = width * height, mid = 180 * width + 240
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const cells = (count: number) => new Set(Array.from({ length: count }, (_, i) => i))
const blank = Buffer.alloc(pixels * 2)

function frame(index: number, depth = blank, yaw = 0, pitch = .95, x = .02) {
  const matrix = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(pitch))
  const q = new Quaternion().setFromRotationMatrix(matrix)
  const pose = { position: { x, y: 1.52, z: .02 }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
  const intrinsics = { width, height, fx: 350, fy: 320, cx: 240.5, cy: 180.5, perFrame: true }
  const photo = Buffer.from('prior')
  const row = { index, pose, intrinsics, file: index + '.jpg', bytes: photo.length, sha256: hash(photo),
    depthSha256: hash(depth), depth: { file: index + '.depth', width, height, intrinsics,
      unit: 'millimetre', registration: 'color-frame', encoding: 'raw' } }
  return { row, depth, photo }
}

function exposure(...offsets: number[]) {
  const mask = new Uint8Array(pixels)
  for (const offset of offsets) mask[mid + offset] = 1
  return { bytes: Buffer.from('fresh'), depth: new Float32Array(pixels).fill(1), mask }
}

test('wide return moves right along the heading and records a matched lens, pose, photo and masked depth', async () => {
  const { row } = frame(47, blank, Math.PI / 2)
  const prior = structuredClone(row)
  const lens = { ...row.intrinsics, fx: 210, fy: 192 }
  const fresh = exposure(0, 40)
  fresh.depth[mid] = .712
  let calls = 0
  const result = await wideReturn(row, async (camera: { position: number[], transform: number[][] }, mode: string) => {
    calls++
    assert.equal(mode, 'wide-return')
    const { position, transform, ...calibration } = camera
    assert.deepEqual(calibration, { ...lens, w: width, h: height })
    assert(new Vector3(...position).distanceTo(new Vector3(.02, 1.52, -.08)) < 1e-10)
    const expected = new Matrix4().makeRotationY(Math.PI / 2).multiply(new Matrix4().makeRotationX(1.35))
      .setPosition(.02, 1.52, -.08).transpose().elements
    assert.equal(transform.flat().length, 16)
    transform.flat().forEach((value, i) => assert(Math.abs(value - expected[i]!) < 1e-10))
    return fresh
  })
  assert(result)
  assert.equal(calls, 1)
  assert.deepEqual(row, prior)
  assert.notEqual(result.row, row)
  assert.deepEqual(result.row.intrinsics, lens)
  assert.deepEqual(result.row.depth, { ...prior.depth, intrinsics: lens })
  assert.equal(result.row.index, row.index)
  assert.equal(result.row.file, row.file)
  assert(result.row.pose.position.distanceTo(new Vector3(.02, 1.52, -.08)) < 1e-10)
  const forward = new Vector3(0, 0, -1).applyQuaternion(result.row.pose.rotation)
  assert(forward.distanceTo(new Vector3(-Math.cos(1.35), Math.sin(1.35), 0)) < 1e-10)
  const packed = Buffer.alloc(pixels * 2)
  packed.writeUInt16LE(712, mid * 2)
  packed.writeUInt16LE(1000, (mid + 40) * 2)
  assert.deepEqual(result.photo, fresh.bytes)
  assert.deepEqual(result.depth, packed)
  assert.equal(result.row.bytes, fresh.bytes.length)
  assert.equal(result.row.sha256, hash(fresh.bytes))
  assert.equal(result.row.depthSha256, hash(packed))
  assert.equal(observedCells(result.row, result.depth).size, 2)
})

test('invalid return slots, a vertical heading and focal lengths at either lower limit cannot trigger an exposure', async () => {
  let calls = 0
  const render = async () => { calls++; return exposure() }
  for (const index of [44, 45.5, 48]) await assert.rejects(wideReturn(frame(index).row, render), assert.AssertionError)
  const { row } = frame(46)
  for (const lens of [{ fx: 200 }, { fy: 150 }]) {
    assert.equal(await wideReturn({ ...row, intrinsics: { ...row.intrinsics, ...lens } }, render), null)
  }
  assert.equal(await wideReturn(frame(45, blank, 0, Math.PI / 2).row, render), null)
  assert.equal(calls, 0)
})

test('an empty image, truncated raster or mismatched mask cannot be paired with the new pose', async () => {
  const { row } = frame(45)
  const prior = structuredClone(row)
  const fresh = exposure(0)
  for (const invalid of [{ bytes: Buffer.alloc(0) }, { mask: new Uint8Array(1) },
    { depth: new Float32Array(1), mask: new Uint8Array(1) }]) {
    await assert.rejects(wideReturn(row, async () => ({ ...fresh, ...invalid })), assert.AssertionError)
    assert.deepEqual(row, prior)
  }
})

test('ceiling gain allows exactly 1% overhead loss and refuses even one missing floor cell', () => {
  const original = cells(100), floor = new Set([101])
  const before = [original, floor]
  const trial = [cells(99), new Set([0, 101, 102, 103])]
  assert.deepEqual(ceilingGain(original, floor, before, trial), { original: 100, lost: 1, distinct: 102, confirmed: 1 })
  assert.equal(ceilingGain(original, new Set([99, 101]), before, trial), null)
  assert.equal(ceilingGain(original, floor, before, [cells(98), new Set([0, 101, 102, 103, 104])]), null)
  assert.equal(ceilingGain(new Set(), floor, before, trial), null)
})

test('distinct and confirmed cell counts must both increase, even when another view repeats a confirmation', () => {
  const original = cells(3), floor = new Set([0])
  const before = [original, cells(1)]
  assert.equal(ceilingGain(original, floor, before, [original, cells(2)]), null)
  assert.equal(ceilingGain(original, floor, before, [cells(4), cells(1), cells(1)]), null)
  assert.deepEqual(ceilingGain(original, floor, before, [cells(4), cells(2), cells(1)]),
    { original: 3, lost: 0, distinct: 4, confirmed: 2 })
})

test('ceiling widening commits only the accepted pair and refills, and rolls all of them back on native floor loss', async () => {
  const sparse = (...offsets: number[]) => {
    const depth = Buffer.alloc(pixels * 2)
    for (const offset of offsets) depth.writeUInt16LE(1000, (mid + offset) * 2)
    return depth
  }
  const frames = Array.from({ length: 48 }, (_, i) => frame(i))
  // The wide lens will confirm the center ray seen from frame 0.
  frames[0] = frame(0, sparse(0), 0, 1.35, .12)
  frames[30] = frame(30, sparse(40))
  frames[36] = frame(36, sparse(0), Math.PI)
  frames[45] = frame(45, sparse(0, 1))
  frames[45].depth.writeUInt16LE(2500, (mid + 1) * 2)
  frames[45].row.depthSha256 = hash(frames[45].depth)
  const before = frames.slice()
  let calls = 0
  const render = async () => { calls++; return exposure(0, 40) }
  // Only the old anchor sees this floor cell between the stride-four rays.
  const initial = frames.slice()
  initial[18] = frame(18, sparse(1))
  initial[18].depth.writeUInt16LE(2500, (mid + 1) * 2)
  initial[18].row.depthSha256 = hash(initial[18].depth)
  assert.equal(await widenCeiling(frames, initial, 45, render), null)
  assert.equal(calls, 3)
  assert(frames.every((f, i) => f === before[i]))
  calls = 0
  const accepted = await widenCeiling(frames, before, 45, render)
  assert.equal(calls, 3)
  assert.equal(accepted?.anchor, 45)
  assert.equal(accepted?.lost, 0)
  assert.equal(accepted?.confirmed, 1)
  assert.deepEqual(accepted?.refills, [{ slot: 36, added: 1 }, { slot: 30, added: 1 }])
  assert.deepEqual(frames.flatMap((f, i) => f === before[i] ? [] : [i]), [30, 36, 45])
  assert.deepEqual(frames[45].row.intrinsics, accepted?.intrinsics)
  assert.equal(before[45].row.intrinsics.fx, 350)
})
