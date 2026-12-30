import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { rebalanceReturns, recoverEdgeReturn } from '../../support/rebalance-returns.mjs'

test('rebalance pairs each changed pose with fresh photo and masked depth, without reading other passes', async () => {
  const width = 480, height = 360, mid = width * 180 + 240
  const intrinsics = { width, height, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const old = Buffer.alloc(width * height * 2)
  old.writeUInt16LE(1000, mid * 2)
  const photo = Buffer.from('original')
  const frames = Array.from({ length: 48 }, (_, index) => {
    const angle = index < 18 ? index * Math.PI / 9 : 0
    const pose = { position: { x: Math.cos(angle), y: 1.6, z: Math.sin(angle) }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    const row = { index, pose, intrinsics, bytes: photo.length, sha256: hash(photo), depthSha256: hash(old),
      depth: { width, height, intrinsics, registration: 'color-frame', unit: 'millimetre', encoding: 'raw' } }
    return { row, photo, depth: old }
  })
  const original = [...frames]
  const z = new Float32Array(width * height).fill(1.2)
  const mask = new Uint8Array(width * height)
  const captures: Buffer[] = []
  const render = async (_camera: unknown, mode: string) => {
    assert.equal(mode, 'wide-return')
    const bytes = Buffer.from('capture-' + captures.length)
    captures.push(bytes)
    return { depth: z, mask, bytes }
  }
  assert.deepEqual(await rebalanceReturns(frames, render), [])
  assert.deepEqual(frames, original)
  captures.length = 0
  mask[mid] = 1
  const swaps = await rebalanceReturns(frames, render)
  assert.equal(swaps.length, 2)
  assert.equal(captures.length, 6)
  for (const [i, frame] of frames.entries()) {
    const swap = swaps.find(s => s.slot === i)
    if (!swap) { assert.equal(frame, original[i]); continue }
    const { row, photo, depth } = frame
    assert.equal(row.index, i)
    assert.notDeepEqual(row.pose, original[i].row.pose)
    assert.equal(photo, captures[swap.candidate])
    assert.equal(row.bytes, photo.length)
    assert.equal(row.sha256, hash(photo))
    assert.equal(row.depthSha256, hash(depth))
    const expected = Buffer.alloc(old.length)
    expected.writeUInt16LE(1200, mid * 2)
    assert.deepEqual(depth, expected)
  }
})

test('an edge return keeps the original pose and every measured depth sample', async () => {
  const intrinsics = { width: 2, height: 2 }
  const pose = { position: { x: 1, y: 1.6, z: 2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const depth = Buffer.alloc(8)
  depth.writeUInt16LE(1000)
  const frame = { row: { intrinsics, pose }, depth }
  const mask = new Uint8Array([1, 0, 0, 0])
  const z = new Float32Array([1, 2, 1, 1])
  const photo = Buffer.from('fresh')
  const render = async (camera: { position: number[] }, mode: string) => {
    assert.deepEqual(camera.position, [1, 1.6, 2])
    assert.equal(mode, 'wide-return')
    return { depth: z, mask, bytes: photo }
  }
  assert.equal(await recoverEdgeReturn(frame, render), null)
  mask[1] = 1
  const update = await recoverEdgeReturn(frame, render)
  assert(update)
  assert.equal(update.added, 1)
  assert.deepEqual(update.frame.row.pose, pose)
  assert.equal(update.frame.depth.readUInt16LE(2), 2000)
  assert.equal(update.frame.row.sha256, createHash('sha256').update(photo).digest('hex'))
  assert.equal(update.frame.row.depthSha256, createHash('sha256').update(update.frame.depth).digest('hex'))
  z[0] = 1.1
  assert.equal(await recoverEdgeReturn(frame, render), null)
  mask[0] = 0
  assert.equal(await recoverEdgeReturn(frame, render), null)
  assert.equal(frame.depth.readUInt16LE(2), 0)
})
