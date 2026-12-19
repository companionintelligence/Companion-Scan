// Offline check of the same RGB-D worker and acceptance policy used by Scan.
// Keep the reference walk separate from the visits. A matched simulator scene
// fixes the frame for error measurement, never for supplying absolute query poses.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { clearRgbdReference, locateInScan, sparseDepthEnabled } from '../server/vps/rgbd.ts'
import { asMatrix, asPose, queryProblem } from '../server/vps/position.ts'
import { composeSim3, identitySim3, invertSim3, sim3ToColumnMajor } from '../server/register/sim3_chain.ts'
import { cameraHeadingDeg, rotationAngleDeg, wrapDeg } from '../src/shared/pose-math.ts'
import { isUsablePose } from '../src/ar/scene-geometry.ts'
import { prepareReferences } from './lib/simulator-references.mjs'
import { boundedFile } from './lib/room-geometry.mjs'

export const rooms = ['Bedroom', 'Corridor', 'Furniture-filledRoom', 'GameRoom', 'High-ceilingRoom',
  'L-shapeRoom', 'LivingRoom', 'Office', 'TrapezoidalRoom']
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const lines = async path => (await boundedFile(path, 4 << 20)).toString().trim().split('\n').map(row => JSON.parse(row))

export function alignedPosition(row) {
  return row.accepted && !row.wrongRoom && row.distance <= .5 && row.heading <= 10
}

export function summarizePositions(rows) {
  const valid = rows.filter(r => !r.wrongRoom)
  const yes = valid.filter(r => r.accepted)
  const wrong = rows.filter(r => r.wrongRoom)
  // Apply the provisional pilot limits per query as well as reporting P90.
  // Truth is only available in this offline scorer. It never authorizes a pose.
  const aligned = yes.filter(alignedPosition).length
  const percentile = (set, key, fraction) => {
    if (!set.length) return null
    const values = set.map(row => row[key]).sort((a, b) => a - b)
    assert(values.every(v => Number.isFinite(v) && v >= 0))
    return values[Math.ceil(values.length * fraction) - 1]
  }
  const warm = rows.filter(r => !r.first)
  const reasons = {}
  for (const r of valid) if (!r.accepted) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1
  return { valid: valid.length, accepted: yes.length, aligned, misaligned: yes.length-aligned, wrongRoom: wrong.length,
    wrongAccepted: wrong.filter(r => r.accepted).length, refusals: reasons,
    p90Metres: percentile(yes, 'distance', .9), p90HeadingDeg: percentile(yes, 'heading', .9),
    p90RotationDeg: percentile(yes, 'rotation', .9), warmQueries: warm.length,
    p50Ms: percentile(warm, 'elapsedMs', .5), p95Ms: percentile(warm, 'elapsedMs', .95) }
}

export function relativeFrames(frames) {
  assert(frames.every(frame => isUsablePose(frame.devicePose)), 'Invalid raw camera pose')
  const inverse = invertSim3(asMatrix(frames[0].devicePose))
  return frames.map(f => ({ ...f, devicePose: asPose(composeSim3(inverse, asMatrix(f.devicePose))) }))
}

export function scorePose(truth, result) {
  assert(isUsablePose(truth) && isUsablePose(result), 'Invalid camera pose for scoring')
  const a = truth.position, b = result.position
  return { distance: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
    heading: Math.abs(wrapDeg(cameraHeadingDeg(truth.rotation) - cameraHeadingDeg(result.rotation))),
    rotation: rotationAngleDeg(truth.rotation, result.rotation) }
}

async function queries(directory, name, seen) {
  const dir = join(directory, name)
  const replay = JSON.parse(await boundedFile(join(dir, 'replay.json'), 1 << 20))
  assert(replay.simulated === true && replay.name === name && replay.source === 'Meta XR Simulator' &&
    replay.poses === 16 && replay.trainingEye === 'left' && replay.heldOutEye === 'right' &&
    !replay.purpose && !replay.referenceSessions, 'Expected a separate 16-view simulator visit')
  const folder = join(dir, 'sess-meta-posed')
  const rows = await lines(join(folder, 'keyframes.jsonl'))
  assert.equal(rows.length, 16)
  return Promise.all(rows.map(async (row, i) => {
    assert(row.file === 'kf-' + String(i).padStart(5, '0') + '.jpg' && row.index === i &&
      row.epoch === 0 && row.arRunId == null, 'Expected one ordered visit')
    assert(isUsablePose(row.pose), 'Invalid visit pose')
    const jpeg = await boundedFile(join(folder, row.file), 20 << 20)
    const hash = digest(jpeg)
    assert(!seen.has(hash), 'Repeated reference or query image')
    seen.add(hash)
    return { timestampMs: Math.round(row.timestamp), devicePose: row.pose,
      intrinsics: { ...row.intrinsics, model: 'PINHOLE' }, image: { mimeType: 'image/jpeg', base64: jpeg.toString('base64') } }
  }))
}

// Stress case only. Ground truth excludes near-duplicate poses from the reference pool.
// Never send these world coordinates to the matching worker.
export function novelReference(row, visits) {
  return !visits.some(visit => {
    const a = row.pose.position, b = visit.devicePose.position
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < .2 &&
      rotationAngleDeg(row.pose.rotation, visit.devicePose.rotation) < 12
  })
}

export function controlRooms(room, controls) {
  assert(rooms.includes(room) && ['next', 'all'].includes(controls))
  const index = rooms.indexOf(room)
  return Array.from({ length: controls === 'next' ? 1 : rooms.length - 1 },
    (_, i) => rooms[(index + i + 1) % rooms.length])
}

async function run(python, maps, visits, limit = '16', mode = 'even', controls = 'next', only) {
  assert(only === undefined || rooms.includes(only), 'Unknown map')
  assert(['next', 'all'].includes(controls), 'Choose next or all controls')
  assert(['even', 'novel'].includes(mode))
  assert(['16', '32'].includes(limit), 'Choose a maximum of 16 or 32 map photos')
  assert(python && maps && visits, 'Usage: node scripts/replay-indoor-position.mjs PYTHON MAPS VISITS [16|32] [even|novel] [next|all] [ROOM]')
  assert.notEqual(resolve(maps), resolve(visits))
  const rows = [], summary = {}, engines = new Set()
  const work = await mkdtemp(join(tmpdir(), 'scan-indoor-'))
  try {
    for (const room of rooms) {
      if (only && room !== only) continue
      const src = join(maps, room), target = join(work, room)
      assert((await boundedFile(join(src, 'room.json'), 4 << 20)).equals(
        await boundedFile(join(visits, room, 'room.json'), 4 << 20)), 'Different room geometry or coordinate frame')
      const seen = new Set()
      const own = await queries(visits, room, seen)
      const controlsByRoom = []
      for (const name of controlRooms(room, controls)) {
        controlsByRoom.push([name, await queries(visits, name, seen)])
      }
      await prepareReferences(src, target, room, Number(limit),
        row => mode === 'even' || novelReference(row, own))
      const references = await lines(join(target, 'keyframes.jsonl'))
      assert(references.length >= 16)
      for (const row of references) {
        assert(!seen.has(row.imageSha256), 'Repeated map or query photo')
        seen.add(row.imageSha256)
      }
      let closePairs = 0
      for (let i = 0; i < own.length; i += 2) {
        if (references.some(ref => !novelReference(ref, own.slice(i, i + 2)))) closePairs++
      }
      if (mode === 'novel') assert.equal(closePairs, 0)
      const scan = { scanId: room, sessionId: 'sess-sim-' + room,
        placementStale: true, localToWorld: sim3ToColumnMajor(identitySim3()) }
      const world = { worldId: 'sim' }
      try {
        for (const [name, frames] of [[room, own], ...controlsByRoom]) {
          for (let i = 0; i < frames.length; i += 2) {
            const wrongRoom = name !== room
            const pair = frames.slice(i, i + 2)
            assert.equal(queryProblem({ epoch: 0, frames: pair }, true), null)
            const q = { epoch: 0, frames: relativeFrames(pair) }
            assert.equal(queryProblem(q, true), null)
            const start = performance.now()
            const match = await locateInScan(python, target, scan, world, q, new AbortController().signal)
            const elapsedMs = Math.round(performance.now() - start)
            assert(['accepted', 'refused'].includes(match.outcome))
            const accepted = match.outcome === 'accepted'
            if (accepted) engines.add(match.provenance.engine)
            rows.push({ room, queryRoom: name, pair: i / 2, first: !wrongRoom && i === 0,
              wrongRoom, accepted, elapsedMs, reason: match.reason,
              ...(accepted ? {
                geometry: match.provenance.frames.map(f => f.geometry),
                support: match.provenance.frames.map(({ selectedViews, inliers, matches, reprojectionErrorPx }) =>
                  ({ selectedViews, inliers, matches, reprojectionErrorPx })),
              } : {}),
              ...(accepted && !wrongRoom ? scorePose(pair[1].devicePose, match.pose) : {}) })
          }
        }
      } finally { await clearRgbdReference(scan.sessionId) }
      const manifest = digest(JSON.stringify({
        map: references.map(row => [row.imageSha256,row.depthSha256,row.pose,row.intrinsics]),
        visits: [...own, ...controlsByRoom.flatMap(([, frames]) => frames)].map(f => [digest(f.image.base64),f.devicePose,f.intrinsics])
      }))
      summary[room] = { manifest, references: references.length, sampling: mode, closePairs, ...summarizePositions(rows.filter(row => row.room === room)) }
      console.error(room, JSON.stringify(summary[room]))
    }
    console.log(JSON.stringify({ simulated: true, maxReferences: Number(limit), mode, controls, engine: engines.size > 1 ? 'mixed' : [...engines][0] ?? 'none',
      sparseDepth: sparseDepthEnabled(), results: summarizePositions(rows), summary, rows }, null, 2))
  } finally { await rm(work, { recursive: true, force: true }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(...process.argv.slice(2))
