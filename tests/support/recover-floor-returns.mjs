// Offline simulator only. Run after select-return-views.mjs:
// node tests/support/recover-floor-returns.mjs ROOMS SELECTED_INPUTS NEW_OUTPUT [--rebalance [--near-overhead]]
// Only the selected first walk is visible to the decision. The original
// horizontal captures, overhead returns and 48-view budget stay fixed.
// --rebalance can exchange two redundant upward tilts for extra floor or ceiling views.
// --near-overhead can trade one redundant lower tilt for a close overhead rescan.
import assert from 'node:assert/strict'
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { openRoomRenderer } from './render-continuous-walk.mjs'
import { overheadDetailIndex, rebalanceReturns, recoverEdgeReturn } from './rebalance-returns.mjs'
import { rescanNearOverhead } from './near-overhead.mjs'
import { widenCeiling } from './wide-ceiling.mjs'
import { observedCells, readFrame } from './select-return-views.mjs'

const manifest = 'keyframes.jsonl'
const slots = [42, 43, 44]
const write = (path, bytes) => writeFile(path, bytes, { flag: 'wx', mode: 0o600 })

// Repeat the three standard or inward returns from geometry-views.mjs. Use only
// positions from the first walk. Every changed pose is rendered afresh.
export function floorReturns(rows, inward) {
  const ring = rows.slice(0, 18).map(row => {
    const { x, y, z } = row.pose.position
    assert([x, y, z].every(n => Number.isFinite(n) && Math.abs(n) <= 50))
    return new Vector3(x, y, z)
  })
  assert.equal(ring.length, 18)
  const centre = ring.reduce((sum, v) => sum.add(v), new Vector3()).divideScalar(ring.length)
  return [0, 6, 12].map(i => {
    const p = ring[i].clone().lerp(centre, inward ? .7 : 0)
    const yaw = Math.atan2(p.x - centre.x, p.z - centre.z)
    const matrix = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(inward ? -1.34 : -1.05)).setPosition(p)
    const { x, y, z, w } = new Quaternion().setFromRotationMatrix(matrix)
    const m = matrix.transpose().elements
    const lens = rows[i].intrinsics
    return {
      camera: { ...lens, w: lens.width, h: lens.height, position: p.toArray(),
        transform: [0, 4, 8, 12].map(j => m.slice(j, j + 4)) },
      pose: { position: p, rotation: { x, y, z, w } },
    }
  })
}

export function validRays(depth) {
  let count = 0
  for (let j = 0; j < depth.length; j += 2) {
    const mm = depth.readUInt16LE(j)
    if (mm > 100 && mm <= 6000) count++
  }
  return count
}

export function measureReturns(frames, seen) {
  assert.equal(frames.length, slots.length)
  const views = new Map()
  let valid = 0, pixels = 0
  for (const [i, { row, depth }] of frames.entries()) {
    for (const cell of observedCells(row, depth)) {
      if (!seen.has(cell)) views.set(cell, (views.get(cell) || 0) | (1 << i))
    }
    pixels += depth.length / 2
    valid += validRays(depth)
  }
  // Count each novel cell once and at most one more time if it was also
  // seen from a camera at least 12 cm away. Avoid rewarding duplicate poses.
  const positions = frames.map(({ row }) => {
    const { x, y, z } = row.pose.position
    return new Vector3(x, y, z)
  })
  const independent = []
  for (const [i, p] of positions.entries()) {
    for (let j = 0; j < i; j++) {
      if (p.distanceTo(positions[j]) >= .12) independent.push((1 << i) | (1 << j))
    }
  }
  let confirmed = 0
  for (const mask of views.values()) if (independent.some(pair => (mask & pair) === pair)) confirmed++
  return { valid, pixels, cells: views.size, confirmed }
}

export function preferReturns(before, alternate) {
  // A denser image alone can just repeat the same patch. Require more
  // measured rays and independent support beyond the other 45 views.
  return alternate.pixels === before.pixels && alternate.valid > before.valid &&
    alternate.confirmed > before.confirmed && alternate.cells >= before.cells
}

export async function recoverFirstPass(room, name, source, dest, rebalance = false, nearOverhead = false) {
  assert(!nearOverhead || rebalance, 'Near overhead requires --rebalance')
  const rows = (await boundedFile(join(source, manifest), 4 << 20)).toString().trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 48)
  const frames = [], seen = new Set()
  for (const [i, row] of rows.entries()) {
    assert(row.arRunId === 'virtual-' + name + '-first' && row.epoch === 0)
    assert.deepEqual(row.intrinsics, rows[0].intrinsics)
    assert(!row.poseUnavailable && row.scaleMode === 'webxr-metric')
    const frame = await readFrame(source, i, row)
    frames.push({ row, ...frame })
    if (!slots.includes(i)) for (const cell of observedCells(row, frame.depth)) seen.add(cell)
  }
  const before = measureReturns(slots.map(i => frames[i]), seen)
  const result = { before, replaced: false }
  let renderer
  // Widen the search only if at least a quarter of the return pixels are absent.
  if (before.valid * 4 <= before.pixels * 3) {
    renderer = await openRoomRenderer(room)
    // Preserve the current frame on a tie. Keep the wider pose when moving
    // in would cost measurements, then verify the three winners jointly.
    const alternate = slots.map(i => frames[i])
    result.candidates = slots.map(() => 'original')
    for (const inward of [false, true]) {
      for (const [j, { camera, pose }] of floorReturns(rows, inward).entries()) {
        const row = rows[slots[j]]
        const { bytes: photo, depth: z, mask } = await renderer.render(camera, 'wide-return')
        const depth = registeredDepth(z, mask)
        if (validRays(depth) <= validRays(alternate[j].depth)) continue
        alternate[j] = { photo, depth, row: { ...row, bytes: photo.length, pose,
          sha256: hash(photo), depthSha256: hash(depth) } }
        result.candidates[j] = inward ? 'inward' : 'ring'
      }
    }
    result.alternate = measureReturns(alternate, seen)
    if (preferReturns(before, result.alternate)) {
      result.replaced = true
      for (const [j, i] of slots.entries()) frames[i] = alternate[j]
    }
  }
  if (rebalance) {
    const edge = result.replaced ? -1 : overheadDetailIndex(frames)
    const overhead = edge >= 0
    if (result.replaced || overhead) {
      result.target = overhead ? 'ceiling' : 'floor'
      renderer ??= await openRoomRenderer(room)
      const initial = frames.slice()
      result.swaps = await rebalanceReturns(frames, renderer.render, overhead)
      if (overhead) {
        const recovered = await recoverEdgeReturn(frames[edge], renderer.render)
        if (recovered) {
          frames[edge] = recovered.frame
          result.refill = { slot: edge, added: recovered.added }
        }
        if (nearOverhead) {
          result.nearOverhead = await rescanNearOverhead(frames, initial, renderer.render)
          if (result.nearOverhead) {
            result.wideCeiling = await widenCeiling(frames, initial, result.nearOverhead.anchor, renderer.render)
          }
        }
      }
    }
  }
  await mkdir(dest, { mode: 0o700 })
  for (const { row, photo, depth } of frames) {
    await write(join(dest, row.file), photo)
    await write(join(dest, row.depth.file), depth)
  }
  await write(join(dest, manifest), frames.map(x => JSON.stringify(x.row)).join('\n') + '\n')
  return result
}

if (import.meta.main) {
  const [rooms, inputs, out, flag, near] = process.argv.slice(2)
  assert(rooms && inputs && out && process.argv.length <= 7 &&
    (flag === undefined || flag === '--rebalance') && (near === undefined || near === '--near-overhead'),
    'Expected ROOMS SELECTED_INPUTS NEW_OUTPUT [--rebalance [--near-overhead]]')
  const list = await readdir(inputs, { withFileTypes: true })
  assert(list.length && list.every(entry => entry.isDirectory()))
  const report = Object.create(null)
  await mkdir(out, { mode: 0o700 })
  for (const { name } of list) {
    const dest = join(out, name)
    await mkdir(dest, { mode: 0o700 })
    report[name] = await recoverFirstPass(join(rooms, name), name, join(inputs, name, 'first'), join(dest, 'first'), !!flag, !!near)
  }
  // No scoring path is copied until all camera choices are final.
  for (const { name } of list) {
    for (const pass of ['second', 'holdout']) await cp(join(inputs, name, pass), join(out, name, pass), { recursive: true })
  }
  console.log(JSON.stringify(report, null, 2))
}
