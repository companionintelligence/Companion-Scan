import { test } from 'node:test'
import assert from 'node:assert/strict'
import { novelReference, relativeFrames, scorePose, summarizePositions } from '../../../scripts/replay-indoor-position.mjs'

const pose = (x: number, angle: number) => ({
  position: { x, y: 1.1, z: -4 },
  rotation: { x: 0, y: Math.sin(angle * Math.PI / 360), z: 0, w: Math.cos(angle * Math.PI / 360) }
})

test('revisits keep only motion relative to camera one and score the recovered absolute pose separately', () => {
  const a = pose(4, 90), b = pose(4.2, 90)
  const pair = relativeFrames([{ devicePose: a }, { devicePose: b }])
  const start = pair[0].devicePose, end = pair[1].devicePose
  assert.ok(Math.hypot(start.position.x, start.position.y, start.position.z) < 1e-8)
  assert.ok(Math.abs(start.rotation.w - 1) < 1e-8)
  assert.ok(Math.abs(end.position.z - .2) < 1e-8)
  assert.equal(b.position.x, 4.2)
  const error = scorePose(pose(0, 179), pose(-1, -179))
  assert.ok(Math.abs(error.rotation - 2) < 1e-8)
  assert.ok(Math.abs(error.heading - 2) < 1e-8)
  assert.equal(error.distance, 1)
})

test('refusals count against coverage, wrong-room matches count separately and only warm calls enter latency', () => {
  const row = { elapsedMs: 150, first: false, accepted: true, wrongRoom: false, distance: .1, heading: 3, rotation: 4 }
  const result = summarizePositions([
    { ...row, first: true, elapsedMs: 3000 }, { ...row, accepted: false, reason: 'weak-match' },
    { ...row, wrongRoom: true, elapsedMs: 300, distance: 100 }, { ...row, wrongRoom: true, accepted: false },
  ])
  assert.deepEqual(result, { valid: 2, accepted: 1, aligned: 1, misaligned: 0, wrongRoom: 2, wrongAccepted: 1, refusals: { 'weak-match': 1 },
    p90Metres: .1, p90HeadingDeg: 3, p90RotationDeg: 4, warmQueries: 3, p50Ms: 150, p95Ms: 300 })
  assert.equal(summarizePositions([{ ...row, accepted: false, reason: 'no-match' }]).p90Metres, null)
  assert.throws(() => summarizePositions([{ ...row, distance: NaN }]))
})

test('stress replay excludes nearby, similarly aimed reference views before sampling', () => {
  const visits = [{ devicePose: pose(1, -179) }, { devicePose: pose(5, 0) }]
  assert.equal(novelReference({ pose: pose(1.1, 179) }, visits), false)
  assert.equal(novelReference({ pose: pose(5, 11) }, visits), false)
  assert.equal(novelReference({ pose: pose(5, 30) }, visits), true)
  assert.equal(novelReference({ pose: pose(1.3, 179) }, visits), true)
})

test('a broken raw camera rotation cannot turn into a confident match during normalization or scoring', () => {
  const bad = pose(1, 0)
  bad.rotation.w = 0
  const good = pose(2, 106)
  assert.throws(() => relativeFrames([{ devicePose: good }, { devicePose: bad }]), /Invalid raw camera pose/)
  assert.throws(() => scorePose(bad, good), /Invalid camera pose for scoring/)
})

test('a confident match with the wrong heading or position never counts as an aligned return', () => {
  const matched = { accepted:true, wrongRoom:false, distance:.5, heading:10, rotation:10, elapsedMs:7 }
  const results = summarizePositions([matched, {...matched,distance:.501}, {...matched,heading:20},
    {...matched,wrongRoom:true}, {...matched,accepted:false,reason:'weak-match'}])
  assert.equal(results.accepted,3)
  assert.equal(results.valid,4)
  assert.equal(results.aligned,1)
  assert.equal(results.misaligned,2)
  assert.equal(results.wrongAccepted,1)
})

import { compareRuns } from '../../../scripts/compare-indoor-position.mjs'
import { rooms } from '../../../scripts/replay-indoor-position.mjs'

test('comparison rejects missing controls, duplicate pairs, invalid errors and changed manifests', () => {
  const before = {
    mode: 'novel', maxReferences: 32, simulated: true,
    summary: Object.fromEntries(rooms.map(room => [room, { manifest:'a'.repeat(64), closePairs:0, references:32 }])),
    rows: rooms.flatMap((room: string,index: number) => Array.from({ length:16 }, (_,i) => ({
      room, pair: i%8, first: i===0, elapsedMs:5, wrongRoom: i>=8, accepted:i<8,
      queryRoom: i<8 ? room : rooms[(index+1)%rooms.length], distance:.1, heading:1, rotation:3
    })))
  }
  const after = structuredClone(before)
  after.rows[0]!.heading = 20
  after.rows[8]!.accepted = true
  after.rows.reverse()
  const result = compareRuns(before, after)
  assert.equal(result.before.aligned,72)
  assert.equal(result.after.aligned,71)
  assert.equal(result.after.wrongAccepted,1)
  assert.deepEqual(result.changes.Bedroom.lost,[0])
  const corrupt = structuredClone(before)
  corrupt.summary.Bedroom!.manifest = 'b'.repeat(64)
  assert.throws(() => compareRuns(before, corrupt), /Different map/)
  corrupt.summary.Bedroom!.manifest = 'a'.repeat(64)
  corrupt.rows[0]!.distance = NaN
  assert.throws(() => compareRuns(before, corrupt))
  corrupt.rows[0]!.distance = .1
  corrupt.rows[1]!.pair = 2
  assert.throws(() => compareRuns(before, corrupt), /Duplicate/)
  assert.throws(() => compareRuns(before, { ...before, rows: before.rows.slice(0,-1) }))
})

import { controlRooms } from '../../../scripts/replay-indoor-position.mjs'
import { stageSessions } from '../../../scripts/lib/simulator-references.mjs'

test('full replay covers every direction and keeps the paired negative first', () => {
  for (const [i, name] of rooms.entries()) {
    const all = controlRooms(name, 'all')
    assert.deepEqual(controlRooms(name, 'next'), [rooms[(i+1)%9]])
    assert.equal(all[0], controlRooms(name, 'next')[0])
    assert.equal(all.length, 8)
    assert.deepEqual(new Set(all), new Set(rooms.filter((r: string) => r !== name)))
  }
  assert.throws(() => controlRooms('Unknown', 'all'))
  assert.throws(() => controlRooms(rooms[0], 'skip'))
})

test('only explicitly scoped simulator references can group separate passes', () => {
  const raw = { simulated:true, source:'Meta XR Simulator', name:'Corridor' }
  const bundle = { ...raw, purpose:'localization-reference-only', referenceSessions:[1,3,4] }
  assert.equal(stageSessions(raw, raw.name), null)
  assert.deepEqual(stageSessions(bundle, raw.name), [1,3,4])
  for (const referenceSessions of [[], [1,1], [1,0], [3,2], ['../1'], [2.5]]) {
    assert.throws(() => stageSessions({ ...bundle, referenceSessions }, raw.name))
  }
  assert.throws(() => stageSessions(bundle, 'Office'))
  assert.throws(() => stageSessions({ ...bundle, purpose:undefined }, raw.name))
  assert.throws(() => stageSessions({ ...bundle, simulated:false }, raw.name))
})
