import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { solvedRows } from '../../../scripts/lib/room-solved.mjs'
import { cameraFor, selectTracking } from '../../../scripts/lib/room-geometry.mjs'
import { poseToMatrix } from '../../../server/splat/splat_train_dataset.ts'
import { noFileLinks } from '../../support/links.ts'

const landscape = { width: 320, height: 240, fx: 220, fy: 224, cx: 155, cy: 118 }
const portrait = { width: 120, height: 160, fx: 101, fy: 105, cx: 63, cy: 82 }
const jpeg = (width: number, height: number) => sharp({
  create: { width, height, channels: 3, background: '#afff9a' },
}).jpeg().toBuffer()
const frames = ['kf-00000.jpg', 'kf-00001.jpg', 'kf-00002.jpg'].map((file, index) => ({ file, index, timestamp: index / 5 }))
const matrix = [[0, -1, 0, 1], [1, 0, 0, 2], [0, 0, 1, 3]]
const solve = {
  camera: landscape, otherCameras: [portrait],
  frames: frames.map(({ file }) => ({ file, cameraToWorld: matrix })),
}
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-room-solved-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = await jpeg(160, 120)
  await writeFile(join(dir, frames[0]!.file), first)
  await writeFile(join(dir, frames[1]!.file), await jpeg(120, 160))
  await writeFile(join(dir, frames[2]!.file), await jpeg(200, 200))
  const json = (name: string, value: unknown) => writeFile(join(dir, name), JSON.stringify(value))
  return { dir, first, json }
}

test('a solved photo import reaches the room camera reader with the right handedness and lens for each image', async t => {
  const { dir, json, first } = await fixture(t)
  await json('colmap.poses.json', solve)
  await json('lingbot-map.poses.json', { ...solve, otherCameras: [{ ...portrait, width: 200, height: 200 }] })
  const rows = await solvedRows(dir, frames)
  assert.deepEqual(rows.map(r => r.index), [0, 1], 'no lens from another solver or an incompatible image shape')
  assert.equal(rows[1].poseSource, 'colmap.poses.json')
  assert.deepEqual(rows[1].intrinsics, portrait)
  assert.equal(rows[1].timestamp, 0.2)
  assert.equal('pose' in frames[0]!, false)
  const tracking = selectTracking(rows, {})
  assert.equal(tracking.rows.length, 2)
  const camera = cameraFor(tracking.rows[0], first)
  assert.deepEqual([camera.fx, camera.fy, camera.cx, camera.cy], [110, 112, 77.5, 59])
  const expected = [[0, -1, 0, -2], [-1, 0, 0, 1], [0, 0, -1, -3], [0, 0, 0, 1]]
  expected.forEach((row, i) => row.forEach((value, j) => assert.ok(Math.abs(camera.transform[i][j] - value) < 1e-6)))
})

test('a room import uses the assigned lens for same-size cameras and rejects incompatible assignments', async t => {
  const { dir, json, first } = await fixture(t)
  const zoom = { ...landscape, fx: 280, fy: 282 }
  await json('colmap.poses.json', {
    camera: landscape, otherCameras: [portrait, zoom],
    frames: solve.frames.map(f => ({ ...f, cameraIndex: 2 })),
  })
  const rows = await solvedRows(dir, frames)
  assert.deepEqual(rows.map(r => r.index), [0])
  assert.deepEqual(rows[0].intrinsics, zoom)
  assert.equal(cameraFor(rows[0], first).fx, 140)
})

test('a supplied video calibration outranks the neural lens and a collapsed solve is never mixed in', async t => {
  const { dir, json } = await fixture(t)
  await json('colmap.poses.json', solve)
  await json('colmap-poses.manifest.json', { quality: { degenerate: true } })
  assert.deepEqual(await solvedRows(dir, frames), [])
  await json('lingbot-map.poses.json', solve)
  const lens = { width: 160, height: 120, fovYDeg: 61 }
  const rows = await solvedRows(dir, [{ ...frames[0], intrinsics: lens }])
  assert.equal(rows[0].poseSource, 'lingbot-map.poses.json')
  assert.deepEqual(rows[0].intrinsics, lens)
  assert.deepEqual(rows[0].pose.position, { x: 1, y: 2, z: 3 })
  assert.ok(Math.abs(poseToMatrix(rows[0].pose)[0]![1]! - 1) < 1e-6)
  await json('lingbot-map.manifest.json', { quality: { degenerate: true } })
  assert.deepEqual(await solvedRows(dir, frames), [])
})

test('no native frame, mixed tracking, registered depth, missing solve, uncalibrated picture or scaled pose is accepted', async t => {
  const { dir, json } = await fixture(t)
  assert.deepEqual(await solvedRows(dir, frames), [])
  await json('colmap.poses.json', solve)
  for (const native of [{ pose: {} }, { epoch: 1 }, { arRunId: 'native' }, { scaleMode: 'native-metric' }, { depth: { file: 'frame.depth' } }]) {
    assert.deepEqual(await solvedRows(dir, [{ ...frames[0], ...native }, frames[1]]), [])
  }
  await json('colmap.poses.json', { frames: solve.frames })
  assert.deepEqual(await solvedRows(dir, frames), [])
  await json('colmap.poses.json', {
    ...solve, frames: [{ file: frames[0]!.file, cameraToWorld: [[2, 0, 0, 1], [0, 1, 0, 2], [0, 0, 1, 3]] }],
  })
  assert.deepEqual(await solvedRows(dir, frames), [])
})

test('missing images, linked files and unrecognized names are skipped without losing a different usable frame', { skip: noFileLinks }, async t => {
  const { dir, json } = await fixture(t)
  await json('colmap.poses.json', solve)
  await rm(join(dir, frames[0]!.file))
  await symlink(join(dir, frames[1]!.file), join(dir, frames[0]!.file))
  const rows = await solvedRows(dir, [...frames, { file: '../other.jpg' }, { file: 'kf-00010.jpg' }])
  assert.deepEqual(rows.map(r => r.index), [1])
})
