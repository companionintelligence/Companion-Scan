// Optional simulator recapture. The wider lens changes the actual exposure,
// so RGB, registered depth and both intrinsics records have to move together.
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { observedCells } from './select-return-views.mjs'
import { recoverTilt } from './near-overhead.mjs'

function heading(row) {
  const h = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().copy(row.pose.rotation))
  h.y = 0
  return h.lengthSq() < 1e-8 ? h.set(0, 0, 0) : h.normalize()
}

// Move sideways to see around the obstruction. The virtual wide camera
// stays at the same pixel resolution and keeps a calibrated depth map.
export async function wideReturn(row, render) {
  assert(row.index >= 45 && row.index < 48 && Number.isInteger(row.index))
  const { width, height, fx, fy } = row.intrinsics
  const intrinsics = { ...row.intrinsics, fx: .6 * fx, fy: .6 * fy }
  if (intrinsics.fx <= width / 4 || intrinsics.fy <= height / 4) return null
  const h = heading(row)
  if (h.lengthSq() < .99) return null
  const right = new Vector3().crossVectors(h, new Vector3(0, 1, 0))
  const position = new Vector3().copy(row.pose.position).addScaledVector(right, .10)
  const matrix = new Matrix4().makeRotationY(Math.atan2(-h.x, -h.z))
    .multiply(new Matrix4().makeRotationX(1.35)).setPosition(position)
  const { x, y, z, w } = new Quaternion().setFromRotationMatrix(matrix)
  const pose = { position, rotation: { x, y, z, w } }
  const m = matrix.transpose().elements
  const camera = { ...intrinsics, w: width, h: height, position: position.toArray(),
    transform: [0, 4, 8, 12].map(i => m.slice(i, i + 4)) }
  const { bytes: photo, depth: zBuffer, mask } = await render(camera, 'wide-return')
  const depth = registeredDepth(zBuffer, mask)
  assert(depth.length === width * height * 2 && photo.length)
  return { photo, depth, row: { ...row, pose, intrinsics, depth: { ...row.depth, intrinsics },
    bytes: photo.length, sha256: hash(photo), depthSha256: hash(depth) } }
}

const upward = i => (i >= 30 && i < 42) || i >= 45
const lower = i => (i >= 18 && i < 30) || (i >= 42 && i < 45)
const cells = frame => observedCells(frame.row, frame.depth)

function measure(views) {
  const seen = new Set(), confirmed = new Set()
  for (const keys of views) for (const k of keys) {
    if (seen.has(k)) confirmed.add(k)
    seen.add(k)
  }
  return { seen, confirmed: confirmed.size }
}

export function ceilingGain(original, floor, before, trial) {
  const a = measure(before), b = measure(trial)
  const lost = original.difference(b.seen).size
  if (!original.size || 100 * lost > original.size || floor.difference(b.seen).size ||
      b.seen.size <= a.seen.size || b.confirmed <= a.confirmed) return null
  return { distinct: b.seen.size, confirmed: b.confirmed, original: original.size, lost }
}

// Only consider the wider lens after the near sweep has succeeded. Retry
// the opposite tilt and the forward tilt covering the most missing cells.
// A failed proposal leaves the previous RGB-D pairs untouched.
export async function widenCeiling(frames, initial, anchor, render) {
  assert(frames.length === 48 && initial.length === 48)
  const original = measure(initial.filter((_, i) => upward(i)).map(cells)).seen
  const floorFrames = initial.filter((_, i) => lower(i))
  const floor = measure(floorFrames.map(cells)).seen
  const before = frames.map(cells)
  const replacement = await wideReturn(frames[anchor].row, render)
  if (!replacement) return null
  const trial = frames.with(anchor, replacement)
  const trialCells = before.with(anchor, cells(replacement))
  if (trialCells[anchor].size <= before[anchor].size) return null
  const h = heading(frames[anchor].row)
  const tilts = []
  for (let i = 30; i < 42; i++) {
    // Only refill unchanged tilts. A previous recovery may already
    // have redirected a tilt to a different part of the ceiling.
    if (!before[i].size || frames[i].row.depthSha256 !== initial[i].row.depthSha256) continue
    const other = heading(frames[i].row)
    tilts.push({ i, alignment: h.dot(other) })
  }
  tilts.sort((a, b) => a.alignment - b.alignment)
  const refills = []
  const accept = (i, update) => {
    trial[i] = update.frame
    trialCells[i] = cells(update.frame)
    refills.push({ slot: i, added: update.added })
  }
  if (tilts[0]?.alignment < -.7) {
    const { i } = tilts[0]
    const update = await recoverTilt(frames[i], render)
    if (update) accept(i, update)
  }
  const gaps = original.difference(measure(trialCells).seen)
  let best = null
  if (gaps.size) {
    for (const { i } of tilts.filter(t => t.alignment > .5).slice(-4)) {
      const update = await recoverTilt(frames[i], render)
      if (!update) continue
      const restored = cells(update.frame).intersection(gaps).size
      if (restored > (best?.restored ?? 0)) best = { i, update, restored }
    }
  }
  if (best) accept(best.i, best.update)
  const quality = ceilingGain(original, floor, before, trialCells)
  if (!quality) return null
  // The wide return may be the sole witness for a previously recovered
  // floor cell. Check all raw pixels before committing any of the edits.
  const required = measure(floorFrames.map(f => observedCells(f.row, f.depth, 1))).seen
  for (const f of trial) {
    if (!required.size) break
    for (const key of observedCells(f.row, f.depth, 1)) required.delete(key)
  }
  if (required.size) return null
  for (const i of [anchor, ...refills.map(r => r.slot)]) frames[i] = trial[i]
  return { anchor, intrinsics: replacement.row.intrinsics, refills, ...quality }
}
