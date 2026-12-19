/** The CLI's --solve mode exercises the actual installed COLMAP. These fixtures need only Node. */
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { kitchenWalk, scoreVirtualScan, writeVirtualScan, type VirtualTruth } from '../../../scripts/virtual-scan-paths.ts'
import { instanceLabels, kitchen, renderKitchen } from '../../../scripts/virtual-scan-scene.ts'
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
  assert.equal(instanceLabels[pixel.instanceIds[0]], 'island')
  // Move the camera between the island and the cabinets to reveal the hidden surface.
  const behind = renderKitchen({ position: [2.5, 0.5, 1.2], rotation: lookAtGl(position, [2.5, 0.5, 0]) }, 1, 1, 1)
  assert.equal(behind.depthMm[0], 600)
  assert.equal(instanceLabels[behind.instanceIds[0]], 'base cabinets')
  const outside = renderKitchen({ position: [2.5, 0.5, -1], rotation: lookAtGl(position, [2.5, 0.5, 0]) }, 1, 1, 1)
  assert.equal(outside.depthMm[0], 0)
  assert.equal(outside.instanceIds[0], 0)
  assert.deepEqual(outside.visible, {})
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
  assert.equal(walk.maskDir, null)
  assert.deepEqual((await readdir(root)).sort(), ['kitchen.truth.json', 'sess-virtual-kitchen'])
  const cut = await writeVirtualScan(root, 'dropout', { width: 80, masks: true })
  assert.ok(cut.maskDir)
  const manifest = JSON.parse(await readFile(join(cut.maskDir, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.frames.map((f: { sample: number }) => f.sample), cut.truth.frames.map(f => f.sample))
  assert.deepEqual((await readdir(cut.sessionDir)).sort(), [...cut.files, 'keyframes.jsonl'].sort())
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

test('mask and depth sidecars align to visible surfaces even with bad tracking and never change replay bytes', async t => {
  const root = await scratch(t)
  const plain = await writeVirtualScan(root, 'wrong-track', { width: 80 })
  const walk = await writeVirtualScan(join(root, 'with-masks'), 'wrong-track', { width: 80, masks: true })
  assert.ok(walk.maskDir)
  for (const name of [...plain.files, 'keyframes.jsonl']) {
    assert.deepEqual(await readFile(join(walk.sessionDir, name)), await readFile(join(plain.sessionDir, name)))
  }
  const manifest = JSON.parse(await readFile(join(walk.maskDir, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.labels, instanceLabels)
  const { width, height, fx, fy, cx, cy } = manifest.intrinsics
  assert.equal(manifest.frames.length, walk.files.length)
  for (const [index, truth] of walk.truth.frames.entries()) {
    const { file, mask, depth, rotation, position } = manifest.frames[index]
    assert.equal(file, truth.file)
    assert.deepEqual(position, truth.position)
    // JSON writes both signs of zero as 0.
    assert.equal(JSON.stringify(rotation), JSON.stringify(truth.rotation))
    const ids: Buffer = await readFile(join(walk.maskDir, mask))
    const mm: Buffer = await readFile(join(walk.maskDir, depth))
    assert.equal(ids.length, width * height)
    assert.equal(mm.length, ids.length * 2)
    const counts: Record<string, number> = {}
    for (const [i, id] of ids.entries()) {
      const label = manifest.labels[id]
      assert.ok(id > 0 && label)
      counts[label] = (counts[label] ?? 0) + 1
      const x = i % width, y = Math.floor(i / width)
      const [left, top, right, bottom] = truth.visible[label].bounds
      assert.ok(x >= left && x < right && y >= top && y < bottom)
      // Unproject each saved pixel independently. Axial depth rounds to 1 mm.
      const ray = mulVec(rotation, [(x + 0.5 - cx) / fx, (cy - y - 0.5) / fy, -1])
      const hit: number[] = ray.map((v, axis) => position[axis] + v * mm.readUInt16LE(i * 2) / 1000)
      const { min, max } = kitchen[id - 1] ?? kitchen[0]
      assert.ok(hit.every((v, axis) => min[axis] - 0.001 < v && v < max[axis] + 0.001))
      if (label === 'floor' || label === 'ceiling') {
        assert.ok(Math.abs(hit[1] - (label === 'floor' ? min[1] : max[1])) < 0.001)
      } else {
        assert.ok(hit.some((v, axis) => (label !== 'room' || axis !== 1) &&
          Math.min(Math.abs(v - min[axis]), Math.abs(v - max[axis])) < 0.001))
      }
    }
    assert.deepEqual(counts, Object.fromEntries(Object.entries(truth.visible).map(([name, v]) => [name, v.pixels])))
  }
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
