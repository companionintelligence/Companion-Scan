// Optional simulator rescan of close overhead obstructions. Decisions use
// masked first-pass depth and fresh candidate exposures, never score views.
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { observedCells } from './select-return-views.mjs'
import { recoverEdgeReturn } from './rebalance-returns.mjs'
import { aimReturn } from './aim-floor-return.mjs'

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

// Recreate the original tilt matrix from geometry-views.mjs. A round trip
// through a quaternion can move a boundary sample by one millimetre.
// Other poses retain the normal same-pose projection and strict depth check.
export function recoverTilt(frame, render) {
  const { index, pose } = frame.row
  assert(Number.isInteger(index) && index >= 18 && index < 42)
  const sample = ((index - 18) % 12) * 15
  const matrix = new Matrix4().makeRotationY(-2 * Math.PI * sample / 180)
    .multiply(new Matrix4().makeRotationX(index < 30 ? -.95 : .95))
    .setPosition(new Vector3().copy(pose.position))
  const q = new Quaternion().setFromRotationMatrix(matrix)
  if (!q.equals(new Quaternion().copy(pose.rotation))) return recoverEdgeReturn(frame, render)
  const m = matrix.transpose().elements
  const transform = [0, 4, 8, 12].map(i => m.slice(i, i + 4))
  return recoverEdgeReturn(frame, (camera, mode) => render({ ...camera, transform }, mode))
}

// Try a joint correction only for a small residual. Two more sparse
// tilts may gain measurements at their original poses. Re-aim at most
// one floor return, protecting every cell in both earlier selections.
async function completeFloor(frames, proposed, missing, render) {
  if (missing.size > 8 || !proposed.slice(42, 45).some(f => counts(f.depth, 250).valid)) return null
  const trial = proposed.slice(), updates = [], sparse = []
  for (let i = 18; i < 30; i++) {
    if (frames[i] === proposed[i]) sparse.push({ i, valid: counts(frames[i].depth, 250).valid })
  }
  for (const { i } of sparse.sort((a, b) => a.valid - b.valid).slice(0, 2)) {
    const recovered = await recoverTilt(frames[i], render)
    if (!recovered) continue
    trial[i] = recovered.frame
    updates.push({ slot: i, added: recovered.added })
  }
  const cells = trial.map(f => observedCells(f.row, f.depth))
  const outstanding = new Set(missing)
  for (const view of cells) for (const key of view) outstanding.delete(key)
  if (!outstanding.size) return { trial, updates }
  let slot = -1, gaps
  for (let i = 42; i < 45; i++) {
    if (!cells[i].size) continue
    const required = new Set(outstanding)
    for (const key of cells[i]) {
      if (!cells.some((view, j) => j !== i && view.has(key))) required.add(key)
    }
    if (!gaps || required.size < gaps.size) { slot = i; gaps = required }
  }
  if (slot < 0) return null
  const replacement = await aimReturn(frames[slot].row, gaps, render)
  if (!replacement) return null
  const before = measure(cells, gaps)
  cells[slot] = observedCells(replacement.row, replacement.depth)
  const after = measure(cells, gaps)
  if (after.lost || after.confirmed * 100 < before.confirmed * 99) return null
  trial[slot] = replacement
  return { trial, updates, aimed: { slot, targets: gaps.size } }
}

// A borrowed view can contain valid measurements between sampled rays.
// Check those too, against all retained frames at native resolution.
function rawFloorGaps(frames, proposed) {
  const lost = new Set()
  for (const frame of [...frames.slice(18, 30), ...frames.slice(42, 45)]) {
    for (const key of observedCells(frame.row, frame.depth, 1)) lost.add(key)
  }
  const measuredOriginal = lost.size
  for (const frame of proposed) {
    if (!lost.size) break
    for (const key of observedCells(frame.row, frame.depth, 1)) lost.delete(key)
  }
  return { measuredOriginal, lost }
}

const adjacentTilts = slot => [slot === 18 ? 29 : slot - 1, slot === 29 ? 18 : slot + 1]

// geometry-views takes each floor return at the position of every fourth
// downward tilt. Give the sparser adjoining tilt one final same-pose retry.
async function restoreRawGap(frames, trial, aimed, gaps, render) {
  const centre = 18 + (aimed.slot - 42) * 4
  const [i] = adjacentTilts(centre).filter(j => trial[j] === frames[j])
    .sort((a, b) => counts(frames[a].depth, 250).valid - counts(frames[b].depth, 250).valid)
  if (i === undefined) return null
  const recovered = await recoverEdgeReturn(frames[i], render)
  if (!recovered) return null
  const cells = observedCells(recovered.frame.row, recovered.frame.depth, 1)
  for (const key of cells) gaps.delete(key)
  if (gaps.size) return null
  trial[i] = recovered.frame
  return { slot: i, added: recovered.added }
}

// Work on a copy until the floor check succeeds. The outward tilts form
// a closed ring, so the neighbours of the first tilt include the last.
export async function retainFloor(frames, captured, slot, replacement, render) {
  assert.equal(frames.length, 48)
  assert.equal(captured.length, 48)
  assert(Number.isInteger(slot) && slot >= 18 && slot < 30)
  const proposed = frames.slice()
  proposed[slot] = replacement
  const missing = new Set()
  let weakest = -1, fewest = Infinity
  for (let i = 18; i < 30; i++) {
    for (const key of captured[i]) missing.add(key)
    if (i === slot) continue
    const { valid } = counts(frames[i].depth, 250)
    if (valid < fewest) { weakest = i; fewest = valid }
  }
  for (let i = 42; i < 45; i++) for (const key of captured[i]) missing.add(key)
  const original = new Set(missing)
  const cover = cells => {
    for (const key of cells) missing.delete(key)
  }
  for (const [i, cells] of captured.entries()) if (i !== slot) cover(cells)
  cover(observedCells(replacement.row, replacement.depth))
  const refill = async i => {
    const recovered = await recoverEdgeReturn(frames[i], render)
    if (!recovered) return null
    proposed[i] = recovered.frame
    cover(observedCells(proposed[i].row, proposed[i].depth))
    return { slot: i, added: recovered.added }
  }
  const primary = await refill(weakest)
  const neighbours = adjacentTilts(slot)
  const refills = []
  for (const i of neighbours) {
    if (!missing.size || i === weakest) continue
    const update = await refill(i)
    if (update) refills.push(update)
  }
  const correction = missing.size ? await completeFloor(frames, proposed, missing, render) : { trial: proposed, updates: [] }
  if (!correction) return null
  const { trial, updates, aimed } = correction
  const { measuredOriginal, lost } = rawFloorGaps(frames, trial)
  if (lost.size && aimed) {
    const retry = await restoreRawGap(frames, trial, aimed, lost, render)
    if (retry) updates.push(retry)
  }
  // Require complete coverage on the original grid as well as native
  // measurements between sampled pixels.
  if (lost.size) return null
  const after = measure(trial.map(f => observedCells(f.row, f.depth)), original)
  if (after.lost || after.confirmed * 100 < measure(captured, original).confirmed * 99) return null
  return { proposed: trial, refill: primary, refills: [...refills, ...updates], aimed,
    floor: { original: original.size, sampledLost: after.lost, measuredOriginal, measuredLost: lost.size } }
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
  const replacement = { row: { ...frames[slot].row, pose, bytes: photo.length,
    sha256: hash(photo), depthSha256: hash(depth) }, depth, photo }
  const retained = await retainFloor(frames, cells, slot, replacement, render)
  if (!retained) return null
  const { proposed, ...report } = retained
  // Keep the preliminary exchange score in choice.after. Recount all
  // changed views against the same original overhead set after repair.
  const postRepair = measure(proposed.map((frame, i) => frame === frames[i]
    ? cells[i] : observedCells(frame.row, frame.depth)), original)
  for (const [i, frame] of proposed.entries()) frames[i] = frame
  return { anchor, ...choice, ...report, postRepair }
}
