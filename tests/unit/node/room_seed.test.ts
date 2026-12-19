import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { measuredSeed } from '../../../scripts/lib/room-seed.mjs'
import { SPLAT_HOLDOUT_EVERY } from '../../../server/splat/splat_holdout.ts'

// A blue 25 cm square at 1 m casts a visibility shadow on a green wall at 2 m.
// Render the JPEGs analytically so the expected colors are independent of the rasterizer.
const lens = { width: 128, height: 96, fx: 128, fy: 128, cx: 64, cy: 48 }
const room = {
  schema: 'companion-scan-room-v1', source: 'quest-space-setup', units: 'm',
  coordinates: 'local-stage-right-handed-y-up', alignedToScan: true, epoch: 3, arRunId: 'walk-a',
  planes: [{ label: 'Floor', boundary: 'contour', corners: [[-2,0,-2], [2,0,-2], [2,0,2], [-2,0,2]] }],
  mesh: {
    epoch: 3,
    positions: [
      -1.5,0,-2, 1.5,0,-2, 1.5,2,-2, -1.5,2,-2,
      -0.125,0.875,-1, 0.125,0.875,-1, 0.125,1.125,-1, -0.125,1.125,-1,
    ],
    indices: [0,1,2, 0,2,3, 4,5,6, 4,6,7],
  },
}

async function image(x: number, red: boolean) {
  const { width, height, fx, fy, cx, cy } = lens
  const data = Buffer.alloc(3 * width * height)
  for (let v = 0; v < height; v++) for (let u = 0; u < width; u++) {
    const square = Math.abs(x + (u + 0.5 - cx) / fx) < 0.125 && Math.abs((cy - v - 0.5) / fy) < 0.125
    data[3 * (v * width + u) + (red ? 0 : square ? 2 : 1)] = 255
  }
  return sharp(data, { raw: { width, height, channels: 3 } }).jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toBuffer()
}

async function fixture(t: TestContext, positions: number[], outlier = false) {
  const session = await mkdtemp(join(tmpdir(), 'measured-seed-'))
  t.after(() => rm(session, { recursive: true, force: true }))
  const records = []
  let training = 0
  for (let index = 0; index <= SPLAT_HOLDOUT_EVERY; index++) {
    const held = index % SPLAT_HOLDOUT_EVERY === 0
    const x = held ? 0.125 : positions[training++ % positions.length]
    const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
    await writeFile(join(session, file), await image(x, held || (outlier && index === 1)))
    records.push({ file, index, epoch: 3, arRunId: 'walk-a', intrinsics: lens,
      pose: { position: { x, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } })
  }
  return { session, records }
}

test('only visible measured surfaces receive color, independently of both held-out images', async t => {
  const { records, session } = await fixture(t, [-0.0625, 0.0625])
  const points = await measuredSeed(records, session, room)
  let square = 0, wall = 0
  for (const { xyz: [x, y, z], rgb: [r, g, b] } of points) {
    assert(r < 30)
    if (z === -1) {
      assert(b > 220 && g < 30 && Math.abs(x) < 0.125 && Math.abs(y-1) < 0.125)
      square++
    } else {
      assert(z === -2 && g > 220 && b < 30)
      assert(Math.abs(x) >= 0.1875 || Math.abs(y-1) >= 0.25, 'occluded wall sample')
      wall++
    }
  }
  assert(square > 10 && wall > 100)
  for (const r of records) if (r.index % SPLAT_HOLDOUT_EVERY === 0) await rm(join(session, r.file))
  assert.deepEqual(await measuredSeed(records, session, room), points)
})

test('identical cameras and a 4.8 cm baseline cannot confirm any measured point', async t => {
  for (const positions of [[0], [-0.024, 0.024]]) {
    const { records, session } = await fixture(t, positions)
    assert.deepEqual(await measuredSeed(records, session, room), [])
  }
})

test('a stationary start cannot veto a later pair separated by 6.25 cm', async t => {
  const { records, session } = await fixture(t, [0, 0, 0, -0.03125, 0.03125])
  assert((await measuredSeed(records, session, room)).length > 100)
})

test('distinct camera positions alone cannot confirm conflicting colors', async t => {
  const { records, session } = await fixture(t, [-0.0625, 0.0625])
  for (const r of records) if (r.pose.position.x < 0) {
    await writeFile(join(session, r.file), await image(r.pose.position.x, true))
  }
  assert.deepEqual(await measuredSeed(records, session, room), [])
})

test('two agreeing training views can recover after a red outlier', async t => {
  const { records, session } = await fixture(t, [0, -0.0625, 0.0625], true)
  const points = await measuredSeed(records, session, room)
  assert(points.length > 100)
  for (const p of points) assert(p.rgb[0] < 30)
})

test('a mismatched mesh, camera epoch or tracking run rejects the entire seed', async t => {
  const { records, session } = await fixture(t, [-0.0625, 0.0625])
  await assert.rejects(measuredSeed(records, session, { ...room, mesh: { ...room.mesh, epoch: 4 } }), /epoch/)
  for (const patch of [{ epoch: 4 }, { arRunId: 'walk-b' }, { arRunId: undefined }]) {
    const changed = records.map(r => r.index === 1 ? { ...r, ...patch } : r)
    await assert.rejects(measuredSeed(changed, session, room), /epoch|tracking run/)
  }
  await assert.rejects(measuredSeed(records, session, { ...room, arRunId: 'walk-b' }), /tracking run/)
  await assert.rejects(measuredSeed(records, session, { ...room, mesh: { ...room.mesh, arRunId: 'walk-b' } }), /tracking run/)
})

test('simulated depth keeps foreground occlusion, one coordinate frame and no source labels', async t => {
  const { replayMaskDepth } = await import('../../../scripts/replay-mask-depth.mjs')
  const { mkdir, readFile, rename } = await import('node:fs/promises')
  const { inflateSync } = await import('node:zlib')
  const { session, records } = await fixture(t, [-0.0625, 0.0625])
  const input = join(session, 'capture'), output = join(session, 'projected')
  const folder = join(input, 'sess-meta-posed')
  await mkdir(folder, { recursive: true })
  for (const row of records) {
    await rename(join(session, row.file), join(folder, row.file))
    Object.assign(row, { arRunId: undefined, bytes: (await readFile(join(folder, row.file))).length })
  }
  await writeFile(join(folder, 'keyframes.jsonl'), records.map(row => JSON.stringify(row)).join('\n'))
  const meta = { source: 'Meta XR Simulator', simulated: true, trainingEye: 'left', poses: records.length }
  await writeFile(join(input, 'replay.json'), JSON.stringify(meta))
  await writeFile(join(input, 'room.json'), JSON.stringify({ ...room, arRunId: undefined }))
  const alternate = join(session, 'alternate')
  const selected = [records[0]!.file, records[2]!.file]
  await assert.rejects(replayMaskDepth(input, join(session, 'bad'), 2, [selected[0], '../outside.jpg']))
  await assert.rejects(replayMaskDepth(input, join(session, 'duplicate'), 2, [selected[0], selected[0]]))
  await replayMaskDepth(input, alternate, 2, selected)
  const listed = await readFile(join(alternate, 'keyframes.jsonl'), 'utf8')
  assert.deepEqual(listed.trim().split('\n').map(line => JSON.parse(line).file), selected)
  const result = await replayMaskDepth(input, output, 3)
  assert.equal(result.frames, 3)
  assert.equal(result.depthSource, 'simulator-mesh')
  const first = JSON.parse((await readFile(join(output, 'keyframes.jsonl'), 'utf8')).split('\n')[0]!)
  assert.equal(first.simulated, true)
  assert.equal(first.depth.source, 'simulator-mesh')
  const buf = inflateSync(await readFile(join(output, first.depth.file)))
  assert.equal(buf.readUInt16LE((48 * 128 + 52) * 2), 1000)
  assert.equal(buf.readUInt16LE((48 * 128 + 92) * 2), 2000)
  await assert.rejects(replayMaskDepth(input, output, 3))
  await writeFile(join(input, 'replay.json'), JSON.stringify({ ...meta, simulated: false }))
  await assert.rejects(replayMaskDepth(input, join(session, 'invalid'), 3))
})

test('a sustained compositor lag changes only the derived RGB-D poses, leaving a gap at the transition', async t => {
  const { checkSettled, replayAllMaskDepth, replayMaskDepth } = await import('../../../scripts/replay-mask-depth.mjs')
  const { mkdir, readFile } = await import('node:fs/promises')
  const { inflateSync } = await import('node:zlib')
  const root = await mkdtemp(join(tmpdir(), 'stop-lag-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const session = join(root, 'sess-meta-posed')
  await mkdir(session)
  const stops = [-.125, .0625, -.0625, .125, -.125, 0, .125, -.0625, .125, 0, -.125]
  const rows = []
  for (const [index, x] of stops.entries()) {
    const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
    const jpeg = await image(index === 0 ? -.2 : index <= 6 ? stops[index - 1]! : x, false)
    await writeFile(join(session, file), jpeg)
    rows.push({ index, file, bytes: jpeg.length, epoch: 3, timestamp: index * 800, intrinsics: lens,
      pose: { position: { x, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } })
  }
  const source = rows.map(row => JSON.stringify(row)).join('\n')
  await writeFile(join(session, 'keyframes.jsonl'), source)
  await writeFile(join(root, 'room.json'), JSON.stringify({ ...room, arRunId: undefined }))
  await writeFile(join(root, 'replay.json'), JSON.stringify({
    source: 'Meta XR Simulator', simulated: true, trainingEye: 'left', poses: rows.length,
  }))
  const out = join(root, 'depth')
  await assert.rejects(checkSettled(root), /Compositor lag at 1–6/)
  const report = await replayAllMaskDepth(root, out)
  assert.deepEqual(report.lagIntervals, [{ first: 1, last: 6, votes: 6 }])
  assert.equal(report.frames, rows.length - 1)
  await assert.rejects(replayMaskDepth(root, join(root, 'bad'), 1, [rows[0]!.file]), /unavailable pose/)
  assert.equal(await readFile(join(session, 'keyframes.jsonl'), 'utf8'), source)
  const emitted = (await readFile(join(out, 'keyframes.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(emitted.map(r => r.file), rows.slice(1).map(r => r.file))
  for (const row of emitted) {
    const shifted = row.index <= 6
    const original = rows[row.index]!
    const at = shifted ? row.index - 1 : row.index
    assert.equal(row.simulatorPoseIndex, shifted ? at : undefined)
    assert.deepEqual(row.pose, rows[at]!.pose)
    assert.equal(row.timestamp, original.timestamp)
    assert.deepEqual(await readFile(join(out, row.file)), await readFile(join(session, row.file)))
    const u = Math.floor(lens.cx - lens.fx * stops[at]!)
    const depth = inflateSync(await readFile(join(out, row.depth.file)))
    assert.equal(depth.readUInt16LE((lens.cy * lens.width + u) * 2), 1000)
  }
  for (const row of rows) {
    const jpeg = await image(row.pose.position.x, false)
    await writeFile(join(session, row.file), jpeg)
    row.bytes = jpeg.length
  }
  await writeFile(join(session, 'keyframes.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'))
  assert((await checkSettled(root)).supporting >= 4)
})

test('pose lag needs sustained evidence in both projections and never crosses a calibration gap', async () => {
  const { lagIntervals } = await import('../../../scripts/lib/simulator-lag.mjs')
  const first = { current: .2, previous: null }
  const lag = { current: .15, previous: .72 }
  const stable = { current: .72, previous: .15 }
  const weak = { current: .23, previous: .28 }
  const thin = { current: .08, previous: .3 }
  assert.deepEqual(lagIntervals([first, lag, lag, lag, stable, lag, lag]), [])
  assert.deepEqual(lagIntervals([first, lag, lag, first, lag, lag]), [])
  assert.deepEqual(lagIntervals([first, lag, lag, { current: null, previous: .9 }, lag, lag]), [])
  assert.deepEqual(lagIntervals([first, thin, thin, thin, thin, thin]), [])
  assert.deepEqual(lagIntervals([first, lag, lag, weak, weak, weak, weak, lag, lag]), [])
  assert.deepEqual(lagIntervals([first, lag, lag, weak, lag, lag, weak]), [{ first: 1, last: 5, votes: 4 }])
})
