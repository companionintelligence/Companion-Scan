import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RoomPass, passLabel, type PassRow } from '../../../src/capture/room-pass.ts'
import { Coach, coachLine, type CoachSignals } from '../../../src/capture/coach.ts'
import type { DetailMap, DetailSample } from '../../../src/capture/photo-detail.ts'

function walk() {
  const guide = new RoomPass()
  const rows: PassRow[] = []
  let previous: DetailSample | undefined
  function add(id: number, options: {
    duplicate?: number; paired?: boolean; fov?: number; pitch?: number; yaw?: number
    quality?: DetailMap['tiles']; lost?: boolean
  } = {}) {
    const { paired = true, fov = 95, pitch = 0, yaw = 0 } = options
    const q = (pitch || yaw) * Math.PI / 360
    const pose = {
      position: { x: (id % 12) * .10, y: 1.2, z: id * .005 },
      rotation: { x: pitch ? Math.sin(q) : 0, y: yaw ? Math.sin(q) : 0, z: 0, w: Math.cos(q) },
    }
    const row: PassRow = {
      pose, captureIndex: id, blob: new Blob(['test']), arRunId: 'run',
      checkpoint: { wholeHome: true, room: 1, epoch: 2, lens: { width: 640, height: 640, fovYDeg: fov } },
    }
    rows.push(row)
    const sample: DetailSample = {
      view: { epoch: 2, arRunId: 'run', pose, requested: id },
      luma: new Uint8Array(128*96).fill(options.duplicate ?? id),
    }
    if (!options.lost) guide.note(row.blob!, sample, {
      advice: '', pairs: paired ? 2 : 0,
      tiles: options.quality ?? Array(12).fill('detail'),
    }, previous)
    previous = sample
    return row
  }
  return { add, guide, rows, read: () => guide.plan(rows, 'run', 1, 2) }
}

test('only retained usable photos in this camera run, room and epoch can fill a cell', () => {
  const { add, read, guide, rows } = walk()
  add(1)
  add(2, { duplicate: 1 })
  add(3, { quality: Array(12).fill('dark') })
  add(4, { lost: true })
  add(5).checkpoint!.epoch = 3
  add(6).checkpoint!.room = 2
  add(7).arRunId = 'another'
  add(8).pose.rotation.w = NaN
  add(10).pose = rows[0].pose
  assert.equal(read().training, 1)
  assert.ok(read().cells.every(c => !c))
  add(9)
  assert.ok(read().cells.every(c => c === 2))
  rows[0].blob = rows[1].blob = rows.at(-2)!.blob = null
  assert.ok(read().cells.every(c => !c))
  guide.reset()
  assert.equal(read().training, 0)
})

test('a narrow lens or glare leaves the corresponding edges open', () => {
  const { add, read } = walk()
  add(1, { fov: 52 })
  add(2, { fov: 52 })
  assert.equal(read().cells[4], 2)
  assert.equal(read().cells[0], 1)
  assert.match(read().advice, /middle left/)
  add(3, { yaw: 180 })
  add(4, { yaw: 180 })
  assert.match(read().advice, /middle left/)
  const clear = Array(12).fill('detail')
  clear.splice(0, 4, ...Array(4).fill('glare'))
  add(5, { quality: clear })
  add(6, { quality: clear })
  assert.match(read().advice, /upper right/)
  assert.deepEqual(read().cells.slice(-6), [2,2,2,2,2,2])
})

test('a rotation-only walk cannot advance to return photos', () => {
  const { add, read } = walk()
  for (let i=1; i<=40; i++) add(i, { paired: false, yaw: 2 * i }).pose.position = { x: 0, y: 1, z: 0 }
  assert.equal(read().checks, null)
  assert.match(read().advice, /sideways/)
})

test('reserve the exact final ten retained views and shift the window on a retake', () => {
  const { add, read, rows } = walk()
  for (let i=1; i<=30; i++) add(i)
  assert.equal(passLabel(read()), 'Return 0/10')
  for (let i=31; i<=40; i++) add(i)
  assert.equal(passLabel(read()), 'Return 10/10')
  add(41, { duplicate: 7 })
  assert.equal(read().checks, 0)
  add(42, { yaw: 150 })
  assert.equal(read().checks, 0)
  for (let i=43; i<=51; i++) add(i)
  assert.equal(read().checks, 9)
  add(52)
  assert.equal(read().checks, 10)
  rows.reverse()
  assert.equal(read().checks, 10)
  rows[0].checkpoint!.lens!.width = 200
  assert.equal(read().checks, null)
  assert.match(read().advice, /size changed/)
})

test('camera coach yields to tracking loss and never carries a room hint into a pause', () => {
  const input: CoachSignals = { loading:false, walkMs:10000, lighting:'ok', lostSustained:false, driftRisk:'low',
    reflective:false, unreadAtCap:false, notReaching:false, serverName:'', gap:null, directionTrusted:true,
    trackingUsable:true, verdict:'ready', posed:true, frameShifts:0, roomPass:'Overlap the floor edge.' }
  const live = { ...input, sinceFirstPoseMs:7000, slipped:false, catchingUp:false }
  assert.equal(coachLine(live).text, input.roomPass)
  for (const flag of ['trackingOnly','cameraTimedOut','lostSustained','slipped','object'] as const)
    assert.notEqual(coachLine({ ...live, [flag]: true }).id, 'sweep-room-pass')
  assert.equal(coachLine({ ...live, lighting:'too-dark' }).id, 'too-dark')
  const coach = new Coach()
  coach.update(input, 0)
  assert.equal(coach.update(input, 7200).id, 'sweep-room-pass')
  assert.notEqual(coach.update({ ...input, roomPass: undefined }, 7300).id, 'sweep-room-pass')
})

test('repeated glare prompts a side pass without giving credit for the glare or changing the return split', () => {
  const { add, read } = walk()
  const quality = Array(12).fill('detail')
  quality[7] = 'glare'
  add(1, { quality })
  assert.doesNotMatch(read().advice, /high and low/)
  add(2, { quality, duplicate: 1 })
  assert.equal(read().training, 1)
  assert.match(read().advice, /new view/)
  add(3, { quality })
  add(4, { quality })
  assert.match(read().advice, /sideways.*high and low/)
  assert.equal(read().training, 3)
  add(5)
  assert.doesNotMatch(read().advice, /high and low/)
  for (let i = 6; i <= 31; i++) add(i)
  assert.equal(passLabel(read()), 'Return 0/10')
  for (let i = 32; i <= 41; i++) add(i, { quality })
  assert.equal(passLabel(read()), 'Return 10/10')
  assert.match(read().advice, /Return captured/)
})
