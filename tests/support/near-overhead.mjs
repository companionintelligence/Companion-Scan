// Optional simulator rescan of close overhead obstructions. Decisions use
// masked first-pass depth and fresh candidate exposures, never score views.
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { observedCells } from './select-return-views.mjs'
import { recoverEdgeReturn } from './rebalance-returns.mjs'

function counts(depth, limit) {
  let valid = 0, near = 0
  for (let j = 0; j < depth.length; j += 2) {
    const z = depth.readUInt16LE(j)
    if (z <= 100 || z > 6000) continue
    valid++
    if (z < limit) near++
  }
  return { valid, near }
}

export function nearOverheadPlan(frames) {
  assert.equal(frames.length, 48)
  // A majority of clipped samples in an upward tilt suggests that a
  // nearby obstruction may be hiding the ceiling. Keep those near views.
  const clipped = frames.slice(30, 42).some(frame => {
    const { valid, near } = counts(frame.depth, 250)
    return 2 * near > valid
  })
  if (!clipped) return null
  let anchor = -1, closest = 0
  for (let i = 45; i < 48; i++) {
    const { near } = counts(frames[i].depth, 800)
    if (near > closest) { anchor = i; closest = near }
  }
  // Ignore a few isolated returns on an otherwise distant ceiling.
  if (anchor < 0 || closest * 8 < frames[anchor].depth.length / 2) return null
  return { anchor }
}

export function nearOverheadCameras(row) {
  const lens = row.intrinsics
  const p = new Vector3().copy(row.pose.position)
  const q = new Quaternion().copy(row.pose.rotation)
  const h = new Vector3(0, 0, -1).applyQuaternion(q)
  h.y = 0
  if (h.lengthSq() < 1e-8) return []
  h.normalize()
  const right = new Vector3().crossVectors(h, new Vector3(0, 1, 0))
  const yaw = Math.atan2(-h.x, -h.z)
  // A narrower backstep with a sideways baseline and a straighter,
  // more distant view can see different sides of the near obstruction.
  const offsets = [[.18, .10, 1.35], [.18, -.10, 1.35], [.26, 0, 1.18]]
  return offsets.map(([back, offset, pitch]) => {
    const position = p.clone().addScaledVector(h, -back).addScaledVector(right, offset)
    const matrix = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(pitch)).setPosition(position)
    const { x, y, z, w } = new Quaternion().setFromRotationMatrix(matrix)
    const m = matrix.transpose().elements
    const camera = { ...lens, w: lens.width, h: lens.height, position: position.toArray(),
      transform: [0, 4, 8, 12].map(j => m.slice(j, j + 4)) }
    return { camera, pose: { position, rotation: { x, y, z, w } } }
  })
}

function measure(views, original) {
  const cells = new Map()
  let confirmed = 0, lost = 0
  for (const view of views) for (const key of view) {
    const count = cells.get(key) ?? 0
    if (count === 1) confirmed++
    cells.set(key, count + 1)
  }
  for (const cell of original) if (!cells.has(cell)) lost++
  return { distinct: cells.size, confirmed, lost, original: original.size }
}

// Only lend a downward tilt if at least 98% of its cells are observed
// by other captures with a 12 cm or greater baseline.
export function supportedLowerTilts(captured, positions) {
  assert.equal(captured.length, 48)
  assert.equal(positions.length, 48)
  const slots = []
  for (let i = 18; i < 30; i++) {
    if (!captured[i].size) continue
    const p = new Vector3().copy(positions[i])
    const others = captured.filter((_, j) => p.distanceTo(positions[j]) >= .12)
    let lost = 0
    for (const key of captured[i]) {
      if (!others.some(view => view.has(key))) lost++
      if (lost * 50 > captured[i].size) break
    }
    if (lost * 50 <= captured[i].size) slots.push(i)
  }
  return slots
}

export function selectNearOverhead(captured, original, slots, candidates) {
  assert.equal(captured.length, 48)
  assert.equal(candidates.length, 3)
  assert(slots.every(i => Number.isInteger(i) && i >= 18 && i < 30))
  const before = measure(captured, original)
  let best = null
  // Keep every current upward view and at least 99% of both the
  // pre-rebalance overhead cells and the current multi-view cell count.
  for (const slot of slots) for (const [candidate, cells] of candidates.entries()) {
    if (!cells.size) continue
    const views = captured.slice()
    views[slot] = cells
    const after = measure(views, original)
    if (after.lost * 100 > after.original || after.confirmed * 100 < before.confirmed * 99) continue
    if (after.distinct <= before.distinct) continue
    const gain = (after.distinct - before.distinct) * 5 + after.confirmed - before.confirmed
    if (gain > (best?.gain ?? 0)) best = { slot, candidate, before, after, gain }
  }
  return best
}

export async function rescanNearOverhead(frames, initial, render) {
  const plan = nearOverheadPlan(frames)
  if (!plan) return null
  const { anchor } = plan
  const cells = frames.map(frame => observedCells(frame.row, frame.depth))
  const slots = supportedLowerTilts(cells, frames.map(f => f.row.pose.position))
  if (!slots.length) return null
  const candidates = []
  const row = frames[anchor].row
  for (const { camera, pose } of nearOverheadCameras(row)) {
    const { bytes: photo, depth: z, mask } = await render(camera, 'wide-return')
    const depth = registeredDepth(z, mask)
    candidates.push({ photo, depth, pose, cells: observedCells({ ...row, pose }, depth) })
  }
  if (!candidates.length) return null
  const original = new Set()
  for (const [i, frame] of initial.entries()) {
    if ((i >= 30 && i < 42) || i >= 45) {
      for (const key of observedCells(frame.row, frame.depth)) original.add(key)
    }
  }
  const choice = selectNearOverhead(cells, original, slots, candidates.map(c => c.cells))
  if (!choice) return null
  const { slot, candidate } = choice
  const { pose, photo, depth } = candidates[candidate]
  frames[slot] = { row: { ...frames[slot].row, pose, bytes: photo.length,
    sha256: hash(photo), depthSha256: hash(depth) }, depth, photo }

  // Give the sparsest remaining downward tilt a wider source search at
  // the same pose. recoverEdgeReturn rejects any changed measurement.
  let weakest = -1, fewest = Infinity
  for (let i = 18; i < 30; i++) {
    if (i === slot) continue
    const { valid } = counts(frames[i].depth, 250)
    if (valid < fewest) { weakest = i; fewest = valid }
  }
  const recovered = await recoverEdgeReturn(frames[weakest], render)
  if (recovered) {
    frames[weakest] = recovered.frame
    choice.refill = { slot: weakest, added: recovered.added }
  }
  return { anchor, ...choice }
}
