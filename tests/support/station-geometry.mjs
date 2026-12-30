/**
 * Run with node --test tests/support/station-geometry.mjs and COLMAP_BIN or colmap on PATH.
 * A fresh, fully rendered supplement to known_distance.test.ts and station_dome.test.ts.
 * Does not replace the original measured capture or the two private tripod runs.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { assessStationCoverage, readStationCoverage, STATION_DOME_SOURCE } from '../../server/capture/station_dome.ts'
import { locateColmapBin, runColmapPoses } from '../../server/colmap/colmap_poses.ts'
import { runSplatAlign, umeyamaSimilarity } from '../../server/splat/splat_align.ts'
import { readKeyframes, readSolvedPoses } from '../../server/splat/splat_train_dataset.ts'
import { encodeJpeg, lookAtGl, matMul, renderView, rotY, writeToySession } from '../unit/server/toy_sfm_scene.ts'

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-station-replay-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('rendered tripod • distinguish pan jitter from a 1.8 m move after the second sweep is replaced in place', async t => {
  const dir = await scratch(t)
  const spec = { width: 480, height: 360, focalPx: 390 }
  const frames = Array.from({ length: 12 }, (_, index) => ({
    index, station: index < 6 ? 0 : 1, pan: -75 + (index % 6) * 30,
    file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
  }))
  async function sweep(station, x, offset) {
    for (const frame of frames.filter(f => f.station === station)) {
      const view = { position: [x, 1.45, 2.6], rotation: rotY(frame.pan + offset) }
      const pixels = renderView(spec, view)
      await writeFile(join(dir, frame.file), await encodeJpeg(pixels, spec.width, spec.height))
    }
  }
  await writeFile(join(dir, 'session.json'), JSON.stringify({ sessionId: 'sess-rendered-tripod', source: STATION_DOME_SOURCE }))
  await writeFile(join(dir, 'keyframes.jsonl'), frames.map(f => JSON.stringify(f)).join('\n') + '\n')
  await sweep(0, 1.7, 0)
  await sweep(1, 1.7, 0.15)
  const before = await readStationCoverage(dir)
  assert.equal(before.movement.status, 'measured')
  assert.equal(before.movement.pairs[0].verdict, 'same-spot-suspected')
  assert.match(assessStationCoverage(before).reason, /may never have been moved/)

  // Same paths and metadata. Only the six JPEGs change.
  await sweep(1, 3.5, 0)
  const after = await readStationCoverage(dir)
  assert.equal(after.movement.status, 'measured')
  assert.equal(after.movement.pairs[0].verdict, 'moved')
  assert.equal(assessStationCoverage(after).ok, true)
})

const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))

test('rendered five-station solve • one scale, nine predictions, a second reading and a wrong tape unit', async t => {
  const { bin } = await locateColmapBin(process.env.COLMAP_BIN ?? 'colmap')
  assert.ok(bin, 'Set COLMAP_BIN or install colmap on PATH for this opt-in replay.')
  const dir = await scratch(t)
  // Same five station centres in metres as the historical capture, freshly rendered views.
  const stations = [[1.2, 1.5, 1], [4.6, 1.5, 1.2], [4.8, 1.5, 3.4], [1.4, 1.5, 3.2], [3, 1.5, 2.2]]
  const counts = [9, 8, 6, 7, 6]
  const views = stations.flatMap((position, station) => Array.from({ length: counts[station] }, (_, i) => ({
    position, station,
    rotation: matMul(lookAtGl(position, [2.5, 1.36 + (i % 3 - 1) * 0.18, 2]), rotY(-88 + 176 * i / (counts[station] - 1))),
  })))
  const { sessionDir } = await writeToySession(dir, {
    sessionId: 'sess-rendered-five', width: 768, height: 576, focalPx: 495, unit: 1, yawDeg: 0,
    origin: [0, 0, 0], views, positionNoise: 0, seed: 91,
  }, { reportFocal: true })

  // Strip ground truth before solving. The solver receives photographs, lens and station IDs.
  const rows = await readKeyframes(sessionDir)
  const records = rows.map(({ pose, ...row }, i) => JSON.stringify({ ...row, station: views[i].station }))
  await writeFile(join(sessionDir, 'keyframes.jsonl'), records.join('\n') + '\n')
  const result = await runColmapPoses({ sessionDir, colmapBin: bin })
  assert.equal(result.status, 'ok', result.manifest.error ?? result.manifest.skippedReason)
  assert.equal(result.registeredImages, views.length)
  const solved = await readSolvedPoses(sessionDir)
  const centres = rows.map(r => solved.get(r.file).slice(0, 3).map(v => v[3]))
  // Solver scale varies by run. Compare one baseline against an independent fit of all 36 cameras.
  const full = umeyamaSimilarity(centres, views.map(f => f.position))
  const centroids = stations.map((_, s) => [0, 1, 2].map(k =>
    centres.reduce((sum, c, i) => sum + (views[i].station === s ? c[k] : 0), 0) / counts[s]))
  const [first, second] = [0, 2].map(i => ({
    from: 'station-' + i, to: 'station-' + (i + 1), metres: distance(stations[i], stations[i + 1]),
  }))
  const measure = async knownDistances => {
    const fit = await runSplatAlign({ sessionDir, knownDistances })
    assert.equal(fit.status, 'ok', fit.manifest.error ?? fit.manifest.skippedReason)
    return fit
  }
  const one = await measure([first])
  assert.equal(one.correspondenceCount, 17)
  assert.equal(one.calibration.status, 'provisional')
  assert.ok(Math.abs(one.scale - full.scale) < 1e-3)
  const errors = stations.flatMap((a, i) => stations.slice(i + 1).map((b, j) =>
    Math.abs(distance(centroids[i], centroids[i + j + 1]) * one.scale - distance(a, b))))
  const rms = Math.hypot(...errors) / Math.sqrt(errors.length)
  const worst = Math.max(...errors)
  t.diagnostic(JSON.stringify({ registered: result.registeredImages, rmsMetres: rms, worstMetres: worst }))
  assert.ok(worst < 0.005 && rms < 0.002)
  const two = await measure([first, second])
  assert.equal(two.calibration.status, 'verified')
  assert.ok(two.residualM < 0.001, 'cross-check residual ' + two.residualM)
  const wrong = await measure([{ ...first, metres: first.metres * 3.28084 }])
  assert.equal(wrong.calibration.status, 'provisional')
  assert.ok(Math.abs(wrong.scale / one.scale - 3.28084) < 0.01)
})
