/** CPU controls for a withheld camera path. Estimate uses only retained telemetry.
 * Run score in a second pass after predictions have been written. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Quaternion, Vector3 } from 'three'

function vectors({ position: p, rotation: q }) {
  assert([p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite), 'Invalid transform')
  const rotation = new Quaternion(q.x, q.y, q.z, q.w)
  assert(Math.abs(rotation.length() - 1) < 0.001, 'Invalid rotation')
  return { p: new Vector3(p.x, p.y, p.z), q: rotation.normalize() }
}

function adjacent(a, b) {
  return (
    a &&
    b &&
    typeof a.arRunId === 'string' &&
    a.arRunId.length > 0 &&
    Number.isSafeInteger(a.epoch) &&
    a.epoch >= 0 &&
    b.index === a.index + 1 &&
    b.epoch === a.epoch &&
    b.arRunId === a.arRunId &&
    b.timestamp > a.timestamp &&
    b.timestamp - a.timestamp <= 100 &&
    ['width', 'height', 'cx', 'cy', 'fx', 'fy'].every(
      (k) => Number.isFinite(a.intrinsics?.[k]) && a.intrinsics[k] === b.intrinsics?.[k],
    )
  )
}

// Endpoint velocities come from the adjacent retained samples. A spherical
// Bézier avoids a component-wise quaternion blend and respects the double cover.
function controls(prev, a, b, next) {
  if (!prev?.pose || !next?.pose || !adjacent(prev, a) || !adjacent(b, next)) return
  const duration = b.timestamp - a.timestamp
  function handle(anchor, side) {
    const u = vectors(anchor.pose),
      v = vectors(side.pose)
    const scale = duration / (3 * Math.abs(anchor.timestamp - side.timestamp))
    const offset = u.p.clone().sub(v.p).multiplyScalar(scale)
    if (offset.length() > 0.6 || u.q.angleTo(v.q) * scale > 0.7) return
    const relative = u.q.clone().invert().multiply(v.q)
    return { p: u.p.add(offset), q: u.q.multiply(new Quaternion().slerp(relative, -scale)) }
  }
  const left = handle(a, prev),
    right = handle(b, next)
  return left && right ? [left, right] : undefined
}

function blend(a, b, t) {
  return { p: a.p.clone().lerp(b.p, t), q: a.q.clone().slerp(b.q, t) }
}

// At steady pace a cubic may cut a corner. Match the arc length implied by
// four visible steps. This offset vanishes with its derivative at both ends.
// Never use this prior to validate geometry, or when the measured pace varies.
function restorePace(rows, start, end, positions, times) {
  const previous = rows.slice(Math.max(0, start - 3), start)
  const next = rows.slice(end, end + 3)
  const velocities = []
  for (const side of [previous, next]) {
    if (side.length !== 3 || !side.every((r) => r.pose)) return
    for (let i = 1; i < side.length; ++i) {
      const a = side[i - 1],
        b = side[i]
      if (!adjacent(a, b)) return
      velocities.push(
        vectors(b.pose)
          .p.sub(vectors(a.pose).p)
          .divideScalar(b.timestamp - a.timestamp),
      )
    }
  }
  const speeds = velocities.map((v) => v.length())
  if (Math.min(...speeds) <= 0 || Math.max(...speeds) > 1.02 * Math.min(...speeds)) return
  const goal = ((rows[end].timestamp - rows[start - 1].timestamp) * speeds.reduce((a, b) => a + b)) / speeds.length
  const chord = positions.at(-1).clone().sub(positions[0]).normalize()
  if (velocities.some((v) => v.dot(chord) < 0.5 * v.length())) return
  const outward = velocities[1].normalize().sub(velocities[2].normalize()).projectOnPlane(chord)
  if (outward.length() < 0.1) return
  outward.normalize()
  const offsets = times.map((t) => outward.clone().multiplyScalar(16 * t * t * (1 - t) * (1 - t)))
  function length(h) {
    let sum = 0
    for (let i = 1; i < positions.length; i++) {
      sum += positions[i]
        .clone()
        .sub(positions[i - 1])
        .addScaledVector(offsets[i], h)
        .addScaledVector(offsets[i - 1], -h)
        .length()
    }
    return sum
  }
  let lo = 0,
    hi = 0.05 * goal
  if (length(lo) >= goal || length(hi) < goal) return
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2
    if (length(mid) < goal) lo = mid
    else hi = mid
  }
  positions.forEach((p, i) => p.addScaledVector(offsets[i], lo))
}

const modes = ['linear', 'smooth', 'pace']
export function estimateWalk(rows, mode) {
  assert(modes.includes(mode))
  const estimates = []
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].pose) continue
    const start = i
    while (i < rows.length && !rows[i].pose) i++
    const a = rows[start - 1],
      b = rows[i]
    if (!a || !b || b.timestamp - a.timestamp > 1100) continue
    const span = rows.slice(start, i + 1)
    if (!span.every((r, k) => adjacent(rows[start + k - 1], r))) continue
    const left = vectors(a.pose),
      right = vectors(b.pose)
    const distance = left.p.distanceTo(right.p)
    if (distance < 0.02 || distance > 1.5 || left.q.angleTo(right.q) > Math.PI / 2) continue
    const handles = mode !== 'linear' && controls(rows[start - 2], a, b, rows[i + 1])
    const times = [a, ...span].map((r) => (r.timestamp - a.timestamp) / (b.timestamp - a.timestamp))
    const curve = times.map((t) => {
      let knots = handles ? [left, ...handles, right] : [left, right]
      while (knots.length > 1) knots = knots.slice(1).map((k, i) => blend(knots[i], k, t))
      return knots[0]
    })
    if (mode === 'pace' && handles) {
      restorePace(
        rows,
        start,
        i,
        curve.map((v) => v.p),
        times,
      )
    }
    for (const [j, { index, timestamp, epoch, arRunId }] of span.slice(0, -1).entries()) {
      const { p, q } = curve[j + 1]
      estimates.push({
        index,
        timestamp,
        epoch,
        arRunId,
        pose: {
          position: { x: p.x, y: p.y, z: p.z },
          rotation: { x: q.x, y: q.y, z: q.z, w: q.w },
        },
      })
    }
  }
  return estimates
}

function stats(pairs, withheld) {
  const d = pairs.map((p) => p.distance).sort((a, b) => a - b)
  const a = pairs.map((p) => p.angle).sort((a, b) => a - b)
  const median = (s) => (s.length ? (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2 : null)
  const p95 = (s) => s[Math.ceil(s.length * 0.95) - 1] ?? null
  return {
    withheld,
    recovered: pairs.length,
    medianErrorM: median(d),
    p95ErrorM: p95(d),
    maxErrorM: d.at(-1) ?? null,
    medianAngleDeg: median(a),
    p95AngleDeg: p95(a),
    within25mm: d.filter((m) => m <= 0.025).length,
  }
}

export function scoreWalk(truth, estimates) {
  const seen = new Set(),
    errors = []
  let falseJoins = 0
  for (const e of estimates) {
    const frame = truth.frames[e.index]
    assert(
      Number.isSafeInteger(e.index) && frame?.index === e.index && frame.gap && !seen.has(e.index),
      'Duplicate, observed or unknown index',
    )
    assert(
      frame.arRunId === e.arRunId && frame.epoch === e.epoch && frame.timestamp === e.timestamp,
      'Frame identity changed',
    )
    seen.add(e.index)
    const a = vectors(frame.pose),
      b = vectors(e.pose)
    if (!['short', 'long'].includes(frame.gap)) {
      ++falseJoins
      continue
    }
    errors.push({ gap: frame.gap, distance: a.p.distanceTo(b.p), angle: (a.q.angleTo(b.q) * 180) / Math.PI })
  }
  const byGap = (gap) =>
    stats(
      errors.filter((e) => e.gap === gap),
      truth.frames.filter((f) => f.gap === gap).length,
    )
  const perGap = { short: byGap('short'), long: byGap('long') }
  return { ...stats(errors, perGap.short.withheld + perGap.long.withheld), falseJoins, perGap }
}

const save = (path, data) => writeFile(path, data, { flag: 'wx', mode: 0o600 })
const lines = async (file) => (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse)
const json = async (file) => JSON.parse(await readFile(file, 'utf8'))
async function estimateRoom(folder) {
  const session = join(folder, 'session')
  const rows = await lines(join(session, 'keyframes.jsonl'))
  for (const [i, r] of rows.entries()) {
    assert(
      Number.isSafeInteger(r.index) && r.index >= 0 && r.file === 'kf-' + String(r.index).padStart(5, '0') + '.jpg',
    )
    assert(Number.isFinite(r.timestamp) && (!i || (r.index > rows[i - 1].index && r.timestamp > rows[i - 1].timestamp)))
    assert(Number.isSafeInteger(r.epoch) && r.arRunId && !!r.pose !== !!r.poseUnavailable)
    const bytes = await readFile(join(session, r.file))
    assert.equal(bytes.length, r.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), r.sha256)
  }
  for (const mode of modes) {
    const results = estimateWalk(rows, mode)
    await save(join(folder, mode + '.jsonl'), results.map((r) => JSON.stringify(r)).join('\n') + '\n')
  }
}

if (import.meta.main) {
  const [command, root, ...extra] = process.argv.slice(2)
  assert(root && !extra.length && ['estimate', 'score'].includes(command), 'Expected estimate|score WALKS_DIRECTORY')
  const rooms = []
  for (const dir of await readdir(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const name = dir.name,
      path = join(root, name)
    if (command === 'estimate') {
      await estimateRoom(path)
      continue
    }
    const truth = await json(join(path, 'truth.json'))
    const motion = await json(join(path, 'motion.json'))
    const linear = scoreWalk(truth, await lines(join(path, 'linear.jsonl')))
    const smooth = scoreWalk(truth, await lines(join(path, 'smooth.jsonl')))
    const pace = scoreWalk(truth, await lines(join(path, 'pace.jsonl')))
    rooms.push({ name, ...motion, withheld: smooth.withheld, recovered: smooth.recovered, linear, smooth, pace })
  }
  if (command === 'score') {
    assert(rooms.length, 'No replays')
    await save(join(root, 'summary.json'), JSON.stringify({ rooms }, null, 2) + '\n')
  }
}
