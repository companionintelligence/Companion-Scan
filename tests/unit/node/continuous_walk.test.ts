import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { captureRow, pathFor } from '../../support/render-continuous-walk.mjs'
import { estimateWalk, scoreWalk } from '../../support/continuous-walk.mjs'

function ring(n = 6) {
  return Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n
    return {
      position: [0.85 * Math.cos(a), 1.6, 0.85 * Math.sin(a)],
      rotation: [0, -Math.sin(a / 2), 0, Math.cos(a / 2)],
    }
  })
}

const image = Buffer.from('opaque image bytes')
const walk = pathFor(ring(), 'simulation')
const rows = walk.truth.frames.map((frame) => captureRow(frame, image)).filter(Boolean)

test('a continuous camera loop keeps truth and tracking faults out of the calibration and photos', () => {
  assert.equal(walk.cameras.length, 240)
  assert.equal(rows.length, 235)
  assert.equal(rows.filter((r) => r.poseUnavailable).length, 45)
  assert.equal(rows.filter((r) => !r.pose).length, 45)
  assert.ok(!rows.some((r) => 'gap' in r || (r.index >= 121 && r.index < 126)))
  assert.ok(!rows.some((r) => r.poseUnavailable && 'pose' in r))
  assert.ok(rows.every((r) => r.timestamp === (1000 * r.index) / 24 && r.intrinsics.perFrame))
  assert.ok(walk.after.maxStepM < 0.05 && walk.after.maxTurnDeg < 3)
  assert.ok(walk.before.medianTurnDeg > 59)
  assert.equal(walk.truth.frames[159].epoch, 0)
  assert.equal(walk.truth.frames[160].epoch, 1)
  assert.ok(Math.abs(walk.truth.frames[159].pose.position.x - walk.truth.frames[160].pose.position.x) > 2)
  assert.deepEqual(walk.cameras[0].position, walk.cameras.at(-1).position)
  const broken = ring()
  broken[3].position[0] += 4
  assert.throws(() => pathFor(broken, 'broken'), /tracking jump/)
})

test('short and long pose gaps are eligible, even with equivalent quaternion signs. Negative controls abstain', () => {
  const before = structuredClone(rows)
  for (const mode of ['linear', 'smooth', 'pace']) {
    const predictions = estimateWalk(rows, mode)
    const score = scoreWalk(walk.truth, predictions)
    assert.equal(score.perGap.short.recovered, 6)
    assert.equal(score.perGap.long.recovered, 24)
    assert.equal(score.falseJoins, 0)
    const flipped = structuredClone(rows)
    for (const r of flipped)
      if (r.pose && r.index % 2) {
        for (const key of ['x', 'y', 'z', 'w']) r.pose.rotation[key] *= -1
      }
    const other = scoreWalk(walk.truth, estimateWalk(flipped, mode))
    assert.ok(Math.abs(score.p95AngleDeg - other.p95AngleDeg) < 1e-6)
  }
  assert.deepEqual(rows, before)
})

test('a missing image, a time discontinuity, a new lens or a changed tracking frame blocks the entire gap', () => {
  for (const change of [
    (r) => (r.arRunId = 'other'),
    (r) => r.epoch++,
    (r) => (r.timestamp += 1000),
    (r) => (r.intrinsics = { ...r.intrinsics, cx: 238 }),
    (r) => (r.index += 2),
  ]) {
    const changed = structuredClone(rows)
    change(changed[26])
    assert.equal(scoreWalk(walk.truth, estimateWalk(changed, 'pace')).perGap.short.recovered, 0)
  }
  const cut = rows.filter((r) => r.index !== 25)
  assert.equal(scoreWalk(walk.truth, estimateWalk(cut, 'smooth')).perGap.short.recovered, 0)
})

test('scoring preserves the denominator, counts negative joins and rejects duplicate and mismatched frames', () => {
  const { truth } = walk
  const f = truth.frames[24]
  assert.equal(scoreWalk(truth, []).medianErrorM, null)
  assert.equal(scoreWalk(truth, [f]).withheld, 30)
  assert.equal(scoreWalk(truth, [f]).within25mm, 1)
  for (const i of [123, 159, 211]) assert.equal(scoreWalk(truth, [truth.frames[i]]).falseJoins, 1)
  assert.throws(() => scoreWalk(truth, [f, f]), /Duplicate/)
  assert.throws(() => scoreWalk(truth, [truth.frames[0]]), /observed/)
  assert.throws(() => scoreWalk(truth, [{ ...f, epoch: 1 }]), /identity/)
  assert.throws(() => scoreWalk(truth, [{ ...f, timestamp: 0 }]), /identity/)
  assert.throws(
    () => scoreWalk(truth, [{ ...f, pose: { ...f.pose, rotation: { x: 0, y: 0, z: 0, w: 0 } } }]),
    /rotation/,
  )
})

test('estimate completes without access to truth and refuses a changed photo', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'scan-walk-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'room'),
    session = join(folder, 'session')
  mkdirSync(session, { recursive: true })
  const run = (command: string) =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../../support/continuous-walk.mjs', import.meta.url)), command, root],
      { stdio: 'pipe' },
    )
  for (const r of rows) writeFileSync(join(session, r.file), image)
  writeFileSync(join(session, 'keyframes.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'))
  writeFileSync(join(session, rows[29].file), Buffer.alloc(image.length))
  assert.throws(() => run('estimate'), /AssertionError/)
  writeFileSync(join(session, rows[29].file), image)
  run('estimate')
  writeFileSync(join(folder, 'truth.json'), JSON.stringify(walk.truth))
  writeFileSync(join(folder, 'motion.json'), JSON.stringify({ frames: 240 }))
  run('score')
  const result = JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8')).rooms[0]
  assert.equal(result.pace.falseJoins, 0)
  assert.equal(result.smooth.recovered, 30)
})

// Independent paths integrated from turn rate and speed at 300 Hz. No room
// coordinates, spline samples, or orbital timebase are shared with the replay.
function transfer(turnRate: (t: number) => number, speed: (t: number) => number) {
  const frames = []
  let x = 0,
    z = 0,
    yaw = 0
  for (let index = 0; index < 41; index++) {
    for (let j = 0; j < 10; ++j) {
      const time = (index - 20 + (j + 0.5) / 10) / 30
      yaw += turnRate(time) / 300
      x += (Math.sin(yaw) * speed(time)) / 300
      z -= (Math.cos(yaw) * speed(time)) / 300
    }
    frames.push({
      index,
      timestamp: index * (1000 / 30),
      epoch: 2,
      arRunId: 'fresh',
      gap: index > 5 && index < 35 ? 'long' : null,
      pose: { position: { x, y: 1.6, z }, rotation: { x: 0, y: -Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) } },
    })
  }
  const intrinsics = { width: 640, height: 480, fx: 500, fy: 500, cx: 320, cy: 240 }
  const data = frames.map(({ gap, pose, ...row }) => ({
    ...row,
    intrinsics,
    ...(gap ? { poseUnavailable: true } : { pose }),
  }))
  const score = (mode: string) => scoreWalk({ frames }, estimateWalk(data, mode))
  return [score('smooth').p95ErrorM, score('pace').p95ErrorM]
}

test('the pace constraint helps steady turns and stays off for S-bends and changing speeds', () => {
  for (const [cubic, pace] of [
    transfer(
      (t) => 0.48 + 0.92 * Math.exp(-28 * t * t),
      () => 0.9,
    ),
    transfer(
      (t) => 0.35 + 1.8 * Math.exp(-36 * (t - 0.13) ** 2),
      () => 0.75,
    ),
  ])
    assert.ok(pace < cubic && pace < 0.01)
  for (const [cubic, pace] of [
    transfer(
      (t) => 1.5 * Math.sin(2 * Math.PI * t),
      () => 0.95,
    ),
    transfer(
      (t) => 0.75 + 0.4 * Math.cos(2 * Math.PI * t),
      (t) => 0.85 + 0.35 * Math.sin(3 * t),
    ),
    transfer(
      () => 0.88,
      (t) => 0.9 - 0.65 * Math.exp(-24 * t * t),
    ),
  ]) {
    assert.equal(cubic, pace)
    assert.ok(pace > 0.025, 'an unobserved change in motion can exceed 25 mm')
  }
})

test('the opposite camera returns 45 cm past the original pose and looks at the same inset', async () => {
  const { oppositeView } = await import('../../support/guided-confirmation.mjs')
  const { Vector3 } = await import('three')
  const start = new Vector3(4, 1.6, -2)
  const shifted = start.clone().add(new Vector3(0.27, 0, 0.36))
  const target = new Vector3(6, 0.8, -3.5)
  const { position, rotation } = oppositeView(start, shifted, target)
  assert.ok(Math.abs(position.distanceTo(start) - 0.45) < 1e-10)
  assert.ok(Math.abs(position.distanceTo(shifted) - 0.9) < 1e-10)
  const opticalAxis = new Vector3(0, 0, -1).applyQuaternion(rotation)
  assert.ok(opticalAxis.distanceTo(target.clone().sub(position).normalize()) < 1e-10)
  assert.deepEqual(start.toArray(), [4, 1.6, -2])
})

test('registered depth excludes untextured or missing pixels independently of the guide target', async () => {
  const { registeredDepth, inspectTarget } = await import('../../support/guided-confirmation.mjs')
  const depth = new Float32Array(25).fill(4)
  const mask = new Uint8Array(25).fill(1)
  mask[0] = 0
  depth.set([1, 5, Infinity, NaN], 1)
  const packed = registeredDepth(depth, mask)
  assert.equal(packed.length, 50)
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => packed.readUInt16LE(i * 2)),
    [0, 1000, 5000, 0, 0, 4000],
  )
  assert.deepEqual(inspectTarget({ u: 2, v: 2, depthM: 4 }, depth, mask, 5), {
    matched: 20,
    missing: 2,
    noTexture: 1,
    foreground: 1,
    behind: 1,
  })
  assert.throws(() => registeredDepth(depth, mask.slice(1)))
  assert.throws(() => inspectTarget({ u: 1, v: 2, depthM: 4 }, depth, mask, 5))
})
