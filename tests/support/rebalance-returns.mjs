// Offline-only budget tradeoff. Use the current capture and the newly
// rendered RGB-D candidates. Neither evaluation path is available here.
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { observedCells } from './select-return-views.mjs'

const upper = Array.from({ length: 12 }, (_, i) => 30 + i)

// Preserve at least 99% of the distinct 4 cm cells originally observed
// by the upward cameras. Count only untouched captures as supporting views.
// Report upward-only retention separately because horizontal views overlap.
export function overheadSupport(captured, removed) {
  const original = new Set(), retained = new Set(), upward = new Set()
  for (const [i, cells] of captured.entries()) {
    const sky = upper.includes(i) || i >= 45
    for (const cell of cells) {
      if (sky) original.add(cell)
      if (removed.has(i)) continue
      retained.add(cell)
      if (sky) upward.add(cell)
    }
  }
  let lost = 0
  for (const cell of original) if (!retained.has(cell)) lost++
  return { original: original.size, lost, upwardOnly: upward.size }
}

// Each first observation contributes five points and a second contributes
// one. Additional observations do not increase this coverage objective.
// A cell counts at most once per camera, irrespective of its pixel density.
export function chooseObliqueViews(captured, options) {
  assert.equal(captured.length, 48)
  assert(options.length <= 6)
  const counts = new Map()
  const add = (cells, delta) => {
    for (const k of cells) counts.set(k, (counts.get(k) || 0) + delta)
  }
  const score = (cells, offset) => {
    let points = 0, unique = 0
    for (const k of cells) {
      const n = (counts.get(k) || 0) - offset
      if (n === 0) { points += 5; unique++ }
      if (n === 1) points++
    }
    return { points, unique }
  }
  for (const cells of captured) add(cells, 1)
  const swaps = []
  // Keep all three ceiling returns and at least ten of twelve upward
  // tilts. Do not remove consecutive views, including across the seam.
  for (let pass = 0; pass < 2; pass++) {
    let slot = null, cost = null
    for (const i of upper) {
      if (swaps.some(s => [0, 1, 11].includes(Math.abs(s.slot - i)))) continue
      const loss = score(captured[i], 1)
      // At most one in twenty cells in the removed view can be unique.
      if (!captured[i].size || 20 * loss.unique > captured[i].size) continue
      if (!cost || loss.points < cost.points) { slot = i; cost = loss }
    }
    if (!cost) break
    const removed = new Set([...swaps.map(s => s.slot), slot])
    const overhead = overheadSupport(captured, removed)
    if (overhead.lost * 100 > overhead.original) break
    add(captured[slot], -1)
    let best = null
    for (const [candidate, cells] of options.entries()) {
      if (swaps.some(s => s.candidate === candidate)) continue
      const gain = score(cells, 0)
      if (gain.unique <= cost.unique || gain.points <= cost.points) continue
      if (!best || gain.points > best.gain.points) best = { slot, candidate, cost, gain, overhead }
    }
    if (!best) break
    swaps.push(best)
    add(options[best.candidate], 1)
  }
  return swaps
}

// Require repeated depth discontinuities in at least two upward returns.
// Count only real neighbouring measurements. Holes and clipped depths
// in an otherwise flat ceiling are not evidence of a foreground edge.
export function overheadDetailIndex(frames) {
  assert.equal(frames.length, 48)
  let votes = 0, best = -1, most = 0
  for (let k = 45; k < frames.length; k++) {
    const { row, depth } = frames[k]
    const { width, height } = row.intrinsics
    assert.equal(depth.length, width * height * 2)
    const valid = z => z > 100 && z <= 6000
    const edge = (z, j) => {
      const n = depth.readUInt16LE(2 * j)
      return valid(n) && Math.abs(z - n) > 100
    }
    let edges = 0
    for (let i = 0; i < width * height; i++) {
      const z = depth.readUInt16LE(2 * i)
      if (!valid(z)) continue
      if (i % width && edge(z, i - 1)) edges++
      if (i >= width && edge(z, i - width)) edges++
    }
    // Require a cumulative edge at least half a frame width long.
    if (edges >= width / 2) votes++
    if (edges > most) { best = k; most = edges }
  }
  return votes >= 2 ? best : -1
}

// Reproject the most complex original return once, at the exact same pose.
// Never trade a previous measurement for a wider photo search.
export async function recoverEdgeReturn(frame, render) {
  const { row } = frame
  const position = new Vector3().copy(row.pose.position)
  const rotation = new Quaternion().copy(row.pose.rotation)
  const m = new Matrix4().makeRotationFromQuaternion(rotation).setPosition(position).transpose().elements
  const lens = row.intrinsics
  const camera = { ...lens, w: lens.width, h: lens.height, position: position.toArray(),
    transform: [0, 4, 8, 12].map(j => m.slice(j, j + 4)) }
  const { bytes: photo, depth: z, mask } = await render(camera, 'wide-return')
  const depth = registeredDepth(z, mask)
  assert.equal(frame.depth.length, depth.length)
  let added = 0
  const valid = mm => mm > 100 && mm <= 6000
  for (let i = 0; i < depth.length; i += 2) {
    const a = frame.depth.readUInt16LE(i), b = depth.readUInt16LE(i)
    if (valid(a) && a !== b) return null
    if (!valid(a) && valid(b)) added++
  }
  if (!added) return null
  const updated = { ...row, bytes: photo.length, sha256: hash(photo), depthSha256: hash(depth) }
  return { frame: { row: updated, depth, photo }, added }
}

export function obliqueCameras(rows, overhead = false) {
  const positions = rows.slice(0, 18).map(r => new Vector3().copy(r.pose.position))
  assert.equal(positions.length, 18)
  const centre = positions.reduce((v, p) => v.add(p), new Vector3()).divideScalar(18)
  // Interleave extra overhead views between the three original returns.
  // Sweep across the floor from the side to see around furniture.
  const slots = overhead ? [3, 9, 15] : [0, 3, 6, 9, 12, 15]
  return slots.map(i => {
    const p = positions[i].clone().lerp(centre, overhead ? .35 : 0)
    const yaw = Math.atan2(p.x - centre.x, p.z - centre.z) + (overhead ? 0 : Math.PI / 12)
    const matrix = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(overhead ? 1.05 : -1.12)).setPosition(p)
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

export async function rebalanceReturns(frames, render, overhead = false) {
  const captured = frames.map(f => observedCells(f.row, f.depth))
  const candidates = []
  for (const { camera, pose } of obliqueCameras(frames.map(f => f.row), overhead)) {
    const { bytes: photo, depth: z, mask } = await render(camera, 'wide-return')
    const depth = registeredDepth(z, mask)
    const cells = observedCells({ ...frames[0].row, pose }, depth)
    candidates.push({ photo, depth, pose, cells })
  }
  const swaps = chooseObliqueViews(captured, candidates.map(c => c.cells))
  for (const { slot, candidate } of swaps) {
    const { pose, photo, depth } = candidates[candidate]
    const row = { ...frames[slot].row, bytes: photo.length, pose,
      sha256: hash(photo), depthSha256: hash(depth) }
    frames[slot] = { row, photo, depth }
  }
  return swaps
}
