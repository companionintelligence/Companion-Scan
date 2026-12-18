/** The CLI's --solve mode exercises the actual installed COLMAP. These fixtures need only Node. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { kitchenWalk, scoreVirtualScan, writeVirtualScan, type VirtualTruth } from '../../../scripts/virtual-scan-paths.ts'
import { kitchen, renderKitchen } from '../../../scripts/virtual-scan-scene.ts'
import { assessColmapQuality, measureTrackingPath } from '../../../server/colmap/colmap_poses.ts'
import { pointsToPly } from '../../../server/colmap/colmap_model.ts'
import { buildBrushDataset, readJpegDimensions } from '../../../server/splat/splat_train_dataset.ts'
import { lookAtGl, mulVec, transpose, type V3 } from './toy_sfm_scene.ts'

async function scratch(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'virtual-kitchen-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('an island occludes the cabinet at the exact metric depth, with floor and ceiling in the walk', () => {
  const position: V3 = [2.5, 0.5, 3.15]
  const pixel = renderKitchen({ position, rotation: lookAtGl(position, [2.5, 0.5, 0]) }, 1, 1, 1)
  assert.equal(pixel.depthMm[0], 1050)
  assert.deepEqual(pixel.visible, { island: { pixels: 1, bounds: [0, 0, 1, 1] } })
  const views = kitchenWalk('kitchen').map(v => renderKitchen(v, 96, 72, 66.24))
  assert.ok(views.some(view => view.visible.floor?.pixels > 100))
  assert.ok(views.some(view => view.visible.ceiling?.pixels > 100))
  for (const view of views) {
    assert.ok(view.depthMm.every(mm => mm > 0 && mm < 7000))
    assert.equal(Object.values(view.visible).reduce((sum, v) => sum + v.pixels, 0), 96 * 72)
  }
})

test('dropout keeps the original images, sensor samples and clock gaps with dense upload indices', async t => {
  const root = await scratch(t)
  const walk = await writeVirtualScan(root, 'kitchen', { width: 80 })
  const cut = await writeVirtualScan(root, 'dropout', { width: 80 })
  assert.equal(cut.records.length, 12)
  assert.notDeepEqual(await readFile(join(walk.sessionDir, walk.files[0])), await readFile(join(walk.sessionDir, walk.files[1])))
  assert.equal(cut.records[3].timestamp - cut.records[2].timestamp, 1500)
  for (const [index, frame] of cut.truth.frames.entries()) {
    const sample = walk.records[frame.sample]
    assert.equal(cut.records[index].index, index)
    assert.deepEqual(cut.records[index], { ...sample, index, file: frame.file })
    const jpeg = await readFile(join(cut.sessionDir, frame.file))
    assert.deepEqual(readJpegDimensions(jpeg), { w: 80, h: 60 })
    assert.deepEqual(jpeg, await readFile(join(walk.sessionDir, sample.file)))
  }
  await assert.rejects(writeVirtualScan(root, 'dropout'), { code: 'EEXIST' })
  await assert.rejects(writeVirtualScan(root, 'kitchen', { width: 50000 }), /width/)
})

test('a reset isolates recorded Brush cameras, a shuffled track fails despite full registration', async t => {
  const root = await scratch(t)
  const reset = await writeVirtualScan(root, 'tracking-reset', { width: 80 })
  const shuffled = await writeVirtualScan(root, 'wrong-track', { width: 80 })
  const centers = new Map(reset.truth.frames.map(f => [f.file, f.position]))
  assert.equal(measureTrackingPath(reset.records, centers), null)
  const dataset = await buildBrushDataset({ sessionDir: reset.sessionDir, minSharpness: 0 })
  assert.equal(dataset.frameCount, 10)
  const transforms = JSON.parse(await readFile(dataset.transformsPath, 'utf8'))
  assert.deepEqual(transforms.frames.map((frame: { file_path: string }) => frame.file_path), reset.files.slice(0, 10).map(f => 'images/' + f))
  const trackingPath = measureTrackingPath(shuffled.records, centers)
  assert.ok(trackingPath && trackingPath.rmsError > trackingPath.errorLimit)
  const verdict = assessColmapQuality({ trackingPath, pointCount: 4000, registeredImages: 16, frameCount: 16 })
  assert.ok(verdict.reasons.includes('tracking-path-mismatch'))
})

function fixture(rotationOnly = false) {
  const scenario = rotationOnly ? 'rotation-only' : 'kitchen'
  const frames = kitchenWalk(scenario).map(v => ({ ...v, file: 'kf-' + v.sample + '.jpg', visible: {} }))
  const truth: VirtualTruth = { scenario, width: 480, height: 360, focalPx: 330, dropped: [], geometry: kitchen, frames }
  // Arbitrary SfM units. Convert OpenGL camera-to-world to OpenCV world-to-camera.
  const solved = { camera: { fx: 330, fy: 330 }, frames: frames.map(({ file, position, rotation }) => {
    const r = transpose(rotation)
    const t = mulVec(r, position)
    return { file, cameraToWorld: r.map((row, i) => [...row, -2 * t[i]].map(x => i === 0 ? x : -x)) }
  }).reverse() }
  return { truth, solved }
}

test('the fit uses image names, evaluates other positions and measures nearest-surface residuals', () => {
  const { truth, solved } = fixture()
  const ply = pointsToPly([{ xyz: [4, 0.02, 6], rgb: [0, 0, 0], error: 0, trackLength: 2 }])
  const score = scoreVirtualScan(truth, solved, ply)
  assert.ok(!score.degenerate)
  assert.equal(score.anchors, 8)
  assert.equal(score.evaluated, 8)
  assert.ok(score.centerRmsMm < 1e-6)
  assert.ok(score.orientationRmsDeg < 0.001)
  assert.equal(score.focalErrorPct, 0)
  assert.ok(score.surfaces && Math.abs(score.surfaces.p95Mm - 10) < 0.001)
  // Change the first odd (evaluation) view. It cannot influence the fit.
  solved.frames[0].cameraToWorld[0][3] += 0.2
  const moved = scoreVirtualScan(truth, solved)
  assert.ok(!moved.degenerate && Math.abs(moved.centerMaxMm - 100) < 1e-6)
  assert.throws(() => scoreVirtualScan(truth, solved, ply.subarray(0, -1)), /complete sparse PLY/)
})

test('rotation in place, duplicate images and reflected cameras cannot score as a good fit', () => {
  const fixed = fixture(true)
  const score = scoreVirtualScan(fixed.truth, fixed.solved)
  assert.ok(score.degenerate)
  assert.equal(score.baselineM, 0)
  const { truth, solved } = fixture()
  assert.throws(() => scoreVirtualScan(truth, { frames: [solved.frames[0], solved.frames[0]] }), /duplicate/)
  const m = solved.frames[0].cameraToWorld
  m[0] = m[0].map(x => -x)
  assert.throws(() => scoreVirtualScan(truth, solved), /rotation/)
})
