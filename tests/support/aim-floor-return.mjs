// Offline only. Re-aim a floor return from its existing position when
// the overhead trade still leaves gaps in the four-pixel sample grid.
import { Matrix4, Quaternion, Vector3 } from 'three'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { observedCells } from './select-return-views.mjs'

// Undo the signed base-65536 key used by observedCells.
function centre(key) {
  const x = key << 16 >> 16
  const yz = (key - x) / 65536
  const y = yz << 16 >> 16
  const z = (yz - y) / 65536
  return new Vector3(x + .5, y + .5, z + .5).multiplyScalar(.04)
}

// An orientation at a fixed centre induces the same rotation on every
// viewing ray. Rank rotations by the worst and mean squared distances
// from the measured directions to the nearest in-frame sample.
function alignedRotations(sets, lens) {
  const { width, height, fx, fy, cx, cy } = lens
  const rays = [...sets.values()].sort((a, b) => a.length - b.length)
  if (!rays.length || rays.length > 8 || !rays[0].length) return []
  // Use the same limits for the initial sweep and each fractional step.
  const tiltLimit = 20, rollLimit = 60
  const score = (a, b, c) => {
    if (Math.abs(a) > tiltLimit || Math.abs(b) > tiltLimit || Math.abs(c) > rollLimit) return null
    const matrix = new Matrix4().makeRotationY(a * .005)
      .multiply(new Matrix4().makeRotationX(b * .005)).multiply(new Matrix4().makeRotationZ(c * .005))
    const m = matrix.elements
    let worst = 0, total = 0
    for (const list of rays) {
      let best = Infinity
      for (const { x, y, z } of list) {
        const depth = -(m[8] * x + m[9] * y + m[10] * z)
        if (depth <= 0) continue
        const u = cx - .5 + fx * (m[0] * x + m[1] * y + m[2] * z) / depth
        const v = cy - .5 - fy * (m[4] * x + m[5] * y + m[6] * z) / depth
        const i = Math.round(u / 4) * 4, j = Math.round(v / 4) * 4
        if (i < 0 || j < 0 || i >= width || j >= height) continue
        best = Math.min(best, (u - i) ** 2 + (v - j) ** 2)
      }
      if (best >= .35) return null
      worst = Math.max(worst, best)
      total += best
    }
    return { matrix, a, b, c, cost: worst + total / rays.length }
  }
  // A bounded local sweep of ±0.1 rad yaw/pitch and ±0.3 rad roll.
  const best = []
  const compare = (x, y) => x.cost - y.cost
  for (let a = -tiltLimit; a <= tiltLimit; a++) for (let b = -tiltLimit; b <= tiltLimit; b++) {
    for (let c = -rollLimit; c <= rollLimit; c++) {
      const trial = score(a, b, c)
      if (trial) best.push(trial)
    }
    // The stable sort preserves sweep order on a tie. At most 521
    // rotations are resident, including the current roll sweep.
    if (best.length > 400) {
      best.sort(compare)
      best.length = 400
    }
  }
  best.sort(compare)
  for (let i = 0; i < best.length; i++) {
    for (const step of [.15, .06, .025, .01, .005]) {
      const { a, b, c } = best[i]
      for (const u of [-step, 0, step]) for (const v of [-step, 0, step]) for (const w of [-step, 0, step]) {
        const trial = score(a + u, b + v, c + w)
        if (trial && trial.cost < best[i].cost) best[i] = trial
      }
    }
  }
  return best.sort(compare).slice(0, 8).map(t => t.matrix)
}

export async function aimReturn(row, gaps, render) {
  if (!gaps.size || gaps.size > 8) return null
  const position = new Vector3().copy(row.pose.position)
  const lens = row.intrinsics
  const directions = [...gaps].map(key => centre(key).sub(position).normalize())
  if (directions.some(d => d.y >= 0)) return null
  const turns = directions.map(d => Math.atan2(-d.x, -d.z))
  const pitches = directions.map(d => Math.asin(d.y))
  const yaw = Math.atan2(turns.reduce((v, t) => v + Math.sin(t), 0), turns.reduce((v, t) => v + Math.cos(t), 0))
  const pitch = (Math.max(...pitches) + Math.min(...pitches)) / 2
  const take = async matrix => {
    matrix.setPosition(position)
    const { x, y, z, w } = new Quaternion().setFromRotationMatrix(matrix)
    const pose = { position, rotation: { x, y, z, w } }
    const m = matrix.transpose().elements
    const camera = { ...lens, w: lens.width, h: lens.height, position: position.toArray(),
      transform: [0, 4, 8, 12].map(j => m.slice(j, j + 4)) }
    const { bytes: photo, depth: raw, mask } = await render(camera, 'wide-return')
    const depth = registeredDepth(raw, mask)
    const updated = { ...row, pose, bytes: photo.length, sha256: hash(photo), depthSha256: hash(depth) }
    return { row: updated, depth, photo }
  }
  const covers = frame => {
    const cells = observedCells(frame.row, frame.depth)
    return [...gaps].every(k => cells.has(k))
  }
  // Repeat a narrow vertical sweep to locate thin patches between
  // samples. Keep the first 32 rays per target in a common camera frame.
  const samples = new Map([...gaps].map(k => [k, []]))
  let base
  for (const offset of [.03, 0, .01, -.01]) {
    const frame = await take(new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(pitch + offset)))
    if (covers(frame)) return frame
    const q = new Quaternion().copy(frame.row.pose.rotation)
    const intoBase = base ? base.clone().invert().multiply(q) : new Quaternion()
    base ??= q
    observedCells(frame.row, frame.depth, 1, (key, x, y) => {
      const rays = samples.get(key)
      if (rays && rays.length < 32) rays.push(new Vector3((x + .5 - lens.cx) / lens.fx,
        (lens.cy - y - .5) / lens.fy, -1).applyQuaternion(intoBase))
    })
  }
  // Never backfill or relabel any old observations. A real, fresh
  // exposure must see every target on the original scoring grid.
  for (const rotation of alignedRotations(samples, lens)) {
    const frame = await take(new Matrix4().makeRotationFromQuaternion(base).multiply(rotation))
    if (covers(frame)) return frame
  }
  return null
}
