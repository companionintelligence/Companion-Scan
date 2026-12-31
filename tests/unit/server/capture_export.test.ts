import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { unzipSync, strFromU8 } from 'fflate'
import { captureArchive, CaptureExportError, hasCaptureMetadata } from '../../../server/room/capture-export.ts'

function frame(index: number) {
  return {
    index, epoch: 1, file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
    scaleMode: 'native-metric', capturedAt: Date.UTC(2026, 11, 17, 3, 4, 5, 678) + index * 500,
    timestamp: index * 500,
    pose: { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { width: 640, height: 480, fx: 488, fy: 490, cx: 320, cy: 240 },
  }
}

async function session(t: TestContext, rows: unknown[], images = 1) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'keyframes.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
  const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: 'green' } })
    .withExif({ IFD0: { Artist: 'Private capture' } }).jpeg().toBuffer()
  for (let i = 0; i < images; i++) await writeFile(join(dir, frame(i).file), jpeg)
  return dir
}

test('capture bundle preserves calibration, chronological order and OpenCV world-to-camera poses', async t => {
  const a = frame(0), b = frame(1)
  b.pose.rotation = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }
  b.intrinsics.fx++
  const dir = await session(t, [b, a], 2)
  const entries = unzipSync(await captureArchive(dir))
  const k = JSON.parse(strFromU8(entries['cameras/per_frame_intrinsics.json']))
  assert.deepEqual(k, { frame_count: 2, width_px: 640, height_px: 480, fx_px: [488,489],
    fy_px: [490,490], cx_px: [320,320], cy_px: [240,240] })
  const matrices = JSON.parse(strFromU8(entries['cameras/camera_trajectory.json']))
  assert.deepEqual(matrices[0], [[1,0,0,-1],[0,-1,0,2],[0,0,-1,3],[0,0,0,1]])
  assert.deepEqual(matrices[1], [[0,0,-1,3],[0,-1,0,2],[-1,0,0,1],[0,0,0,1]])
  assert.ok(entries['images/Image_000002.jpg'])
  const exif = (await sharp(entries['images/Image_000001.jpg']).metadata()).exif!.toString('latin1')
  assert.match(exif, /2026:12:17 03:04:05/)
  assert.match(exif, /678/)
  assert.match(exif, /\+00:00/)
  assert.doesNotMatch(exif, /Private capture/)
})

test('stereo principal points, epochs and tracking runs yield independent ZIPs', async t => {
  const rows = [0,1,2,3,4].map(frame)
  rows[1].intrinsics.cx += 120
  rows[1].capturedAt = rows[0].capturedAt
  rows[2].epoch++
  rows[3].epoch++
  const dir = await session(t, [...rows.slice(0, 4), { ...rows[4], arRunId: 'other' }], rows.length)
  const outer = unzipSync(await captureArchive(dir))
  const passes = JSON.parse(strFromU8(outer['capture-passes.json'])).passes
  assert.deepEqual(passes.map((p: {frameCount:number}) => p.frameCount), [1,1,2,1])
  for (const { name, frameCount } of passes) {
    const entries = unzipSync(outer[name])
    assert.equal(JSON.parse(strFromU8(entries['cameras/camera_trajectory.json'])).length, frameCount)
    assert.ok(entries['images/Image_000001.jpg'])
  }
})

test('arbitrary scale camera data never becomes an OpenCV metric trajectory', async t => {
  const dir = await session(t, [{ ...frame(0), scaleMode: 'responsive-unconfigured' }])
  const files = unzipSync(await captureArchive(dir))
  assert.equal(files['cameras/camera_trajectory.json'], undefined)
  assert.match(strFromU8(files['capture-diagnostics.json']), /unconfirmed/)
})

test('missing calibration, inconsistent JPEGs, duplicate times, bad poses and escaping file paths are rejected', async t => {
  const a = frame(0)
  for (const row of [
    { file: '../kf-00000.jpg' }, { epoch: -1 }, { capturedAt: -5 }, { pose: {} },
    { pose: { ...a.pose, rotation: { x: 0, y: 0, z: 0, w: 0 } } },
    { intrinsics: { ...a.intrinsics, width: 641 } },
    { intrinsics: { ...a.intrinsics, fx: 50 } }, { intrinsics: { ...a.intrinsics, cx: 640 } },
  ]) {
    const dir = await session(t, [{ ...a, ...row }])
    await assert.rejects(captureArchive(dir), CaptureExportError)
  }
  const dir = await session(t, [a, { ...frame(1), capturedAt: a.capturedAt }])
  await assert.rejects(captureArchive(dir), /Duplicate timestamp/)
})

test('symlinked images fail before image processing', { skip: process.platform === 'win32' && 'not supported on Windows' }, async t => {
  const dir = await session(t, [frame(0)], 0)
  await symlink(join(dir, 'keyframes.jsonl'), join(dir, 'kf-00000.jpg'))
  await assert.rejects(captureArchive(dir), /inaccessible/)
})

test('oversized files fail before image processing', async t => {
  const dir = await session(t, [frame(0)], 0)
  const target = join(dir, 'kf-00000.jpg')
  await writeFile(target, '')
  await truncate(target, 17 * 1024 ** 2)
  await assert.rejects(captureArchive(dir), { status: 413 })
})


test('only complete capture metadata advertises a calibrated export', async t => {
  // No private image reads during the job. Frame contents are checked on download.
  const a = frame(0)
  assert.equal(await hasCaptureMetadata(await session(t, [a], 0)), true)
  for (const sample of [
    { index: 0, file: a.file, timestamp: 1.2, intrinsics: a.intrinsics },
    { ...a, epoch: undefined },
    { ...a, intrinsics: { ...a.intrinsics, fx: 0 } },
    { ...a, pose: undefined },
  ]) {
    assert.equal(await hasCaptureMetadata(await session(t, [sample], 0)), false)
  }
})
