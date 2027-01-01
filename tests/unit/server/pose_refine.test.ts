/**
 * Capture poses refined with COLMAP (server/colmap/pose_refine.ts), with a faked COLMAP and synthetic poses whose error
 * is known. pose_refine_toy.test.ts (opt-in) runs the same driver against the real binary on a rendered room, and
 * pose_refine_server.test.ts the job on the real server.
 */
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import sharp from 'sharp'

import {
  acceptedSummary,
  evaluateRefinement,
  knownPosesModel,
  loadRefinedPoses,
  planPoseRefine,
  POSE_REFINE_CLOUD_FILE,
  POSE_REFINE_MANIFEST_FILE,
  POSE_REFINE_POSES_FILE,
  POSE_REFINE_WORK_DIR,
  type PoseRefineRunOptions,
  poseRefineThresholds,
  runPoseRefine,
} from '../../../server/colmap/pose_refine.ts'
import { makeTempDir, readBytes } from '../../../server/fs_util.ts'
import { buildBrushDataset, openCvW2cToC2w, poseToMatrix, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import { applySim3 } from '../../../server/register/sim3_chain.ts'
import { refinedPosesForTraining } from '../../../server/splat/auto_poses.ts'
import { runSplatTrain } from '../../../server/splat/splat_train.ts'
import { runSpirulaTrain } from '../../../server/splat/spirula_train.ts'
import { dedupeKeyFor, jobNeedsScan, REQUEST_ONLY_JOB_TYPES } from '../../../server/world/job_request.ts'
import type { PoseRefineManifest } from '../../../src/world/manifests.ts'
import { type FakeRefine, type FakeRefineOptions, fakeRefineColmap, fileOf, FOCAL, type TruePose, truthRing, writePosedSession, type WriteOptions } from './pose_refine_fixtures.ts'
import { SOLVER, turnAbout } from './sfm_fixtures.ts'
import { colmap411Help, helpListing, helpReader } from './colmap_help_fixtures.ts'
import { STAGE_OPTIONS } from '../../../server/colmap/colmap_options.ts'
import { gaussian, lookAtGl, type M3, matMul, mulberry32, mulVec, ringViews, transpose, type V3 } from './toy_sfm_scene.ts'

const SESSION = 'sess-pose-refine'

interface Rig {
  root: string
  sessionDir: string
  truth: Map<string, TruePose>
  recorded: Map<string, TruePose>
  run(fake?: Partial<FakeRefineOptions>, options?: Partial<PoseRefineRunOptions>): Promise<{ fake: FakeRefine; result: Awaited<ReturnType<typeof runPoseRefine>> }>
}

async function withSession(body: (rig: Rig) => Promise<void>, write: WriteOptions = {}, truth = truthRing()): Promise<void> {
  const root = await makeTempDir({ prefix: 'pose-refine-' })
  try {
    const sessionDir = `${root}/sessions/${SESSION}`
    const recorded = await writePosedSession(sessionDir, truth, write)
    await body({
      root,
      sessionDir,
      truth,
      recorded,
      run: async (fakeOptions = {}, options = {}) => {
        const fake = fakeRefineColmap({ truth, ...fakeOptions })
        // Any executable satisfies the binary check; every command goes to the stand-in.
        const result = await runPoseRefine({ sessionDir, colmapBin: process.execPath, _spawn: fake.spawn, ...options })
        return { fake, result }
      },
    })
  } finally {
    await fs.rm(root, { recursive: true })
  }
}

const exists = async (path: string): Promise<boolean> => fs.stat(path).then(() => true, () => false)

const rotationOf = (m: number[][]): M3 => [0, 1, 2].map((r) => [m[r]![0]!, m[r]![1]!, m[r]![2]!]) as unknown as M3
const positionError = (m: number[][], truth: TruePose): number => Math.hypot(m[0]![3]! - truth.centre[0], m[1]![3]! - truth.centre[1], m[2]![3]! - truth.centre[2])
function turnError(m: number[][], truth: TruePose): number {
  const d = matMul(transpose(rotationOf(m)), truth.rotation)
  return (Math.acos(Math.min(1, Math.max(-1, (d[0]![0]! + d[1]![1]! + d[2]![2]! - 1) / 2))) * 180) / Math.PI
}
const rms = (values: number[]): number => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length)

const commandsOf = (fake: FakeRefine): string[] => fake.calls.map((call) => call[0]!)
const argOf = (call: string[], name: string): string => call[call.indexOf(name) + 1]!

// ─── A good solve ────────────────────────────────────────────────────────────

test('perturbed poses are refined nearer the truth, in the capture frame, and the recorded poses are untouched', async () => {
  await withSession(async ({ sessionDir, truth, run }) => {
    const before = await readBytes(`${sessionDir}/keyframes.jsonl`)
    const { fake, result } = await run()
    assertEquals(result.status, 'ok', result.manifest.error ?? result.manifest.skippedReason)
    assertEquals(result.manifest.decision, 'accepted', result.manifest.refusal?.message)
    assertEquals(commandsOf(fake), ['feature_extractor', 'matches_importer', 'point_triangulator', 'bundle_adjuster', 'point_triangulator', 'bundle_adjuster'])

    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok, loaded.ok ? '' : loaded.reason)
    const records = await readKeyframes(sessionDir)
    const raw = records.map((r) => poseToMatrix(r.pose!))
    const refined = records.map((r) => loaded.set.poses.get(r.file!)!)
    const truths = records.map((r) => truth.get(r.file!)!)
    const [rawPos, newPos] = [rms(raw.map((m, i) => positionError(m, truths[i]!))), rms(refined.map((m, i) => positionError(m, truths[i]!)))]
    const [rawTurn, newTurn] = [rms(raw.map((m, i) => turnError(m, truths[i]!))), rms(refined.map((m, i) => turnError(m, truths[i]!)))]
    // The fake solve is exact, so what is left is the error of fitting it back to 24 noisy centres: its size and its turn
    // are only as good as those centres.
    assert(newPos < 0.5 * rawPos, `position ${rawPos} -> ${newPos}`)
    assert(newTurn < 0.5 * rawTurn, `orientation ${rawTurn} -> ${newTurn}`)

    assertEquals(await readBytes(`${sessionDir}/keyframes.jsonl`), before)
    assertFalse(await exists(`${sessionDir}/colmap.poses.json`), 'nothing a reconstruction reads by default')
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_WORK_DIR}`), 'the work folder is removed')
    assert(await exists(`${sessionDir}/${POSE_REFINE_CLOUD_FILE}`))
    const manifest = JSON.parse(await fs.readFile(`${sessionDir}/${POSE_REFINE_MANIFEST_FILE}`, 'utf8')) as PoseRefineManifest
    assertEquals([manifest.decision, manifest.units, manifest.epoch, manifest.metrics?.inliers], ['accepted', 'metric', 0, 24])
    assertEquals(manifest.thresholds.inlierGateM, 0.15)
    assert(manifest.thresholds.minInlierShare >= 0.8)
  }, { positionNoise: 0.02, turnNoiseDeg: 3 })
})

test('the input model holds the recorded poses under the database ids, and the triangulator never solves the lens', async () => {
  await withSession(async ({ recorded, run }) => {
    const { fake } = await run()
    const lines = fake.inputModel!.images.split('\n').filter(Boolean)
    assertEquals(lines.length, recorded.size)
    for (const [i, line] of lines.entries()) {
      const parts = line.split(' ')
      // The stand-in numbers the images backwards: the model must say what the database says, not capture order.
      assertEquals([Number(parts[0]), parts[9]], [recorded.size - i, `${SESSION}/${fileOf(i)}`])
      const [w, x, y, z, tx, ty, tz] = parts.slice(1, 8).map(Number) as [number, number, number, number, number, number, number]
      const R = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
      ]
      // Read back through the audited reader of a COLMAP pose, it is the recorded pose.
      const back = openCvW2cToC2w([[...R[0]!, tx], [...R[1]!, ty], [...R[2]!, tz]])!
      assert(positionError(back, recorded.get(fileOf(i))!) < 1e-9)
      assert(turnError(back, recorded.get(fileOf(i))!) < 1e-4)
    }
    assertStringIncludes(fake.inputModel!.cameras, '1 SIMPLE_RADIAL 640 480 ')
    for (const call of fake.calls.filter((c) => c[0] === 'point_triangulator')) {
      assertEquals(argOf(call, '--refine_intrinsics'), '0')
      assertEquals(argOf(call, '--Mapper.tri_ignore_two_view_tracks'), '0')
    }
    for (const call of fake.calls.filter((c) => c[0] === 'bundle_adjuster')) {
      // A reported field of view is only a start; distortion and the principal point stay put.
      assertEquals([argOf(call, '--BundleAdjustment.refine_focal_length'), argOf(call, '--BundleAdjustment.refine_extra_params'), argOf(call, '--BundleAdjustment.refine_principal_point')], ['1', '0', '0'])
    }
  })
})

test('matching is gated by the poses: capture-order neighbours and revisits, not every pair', async () => {
  const truth = truthRing(60, 4)
  await withSession(async ({ run }) => {
    const { fake, result } = await run()
    assertEquals(result.manifest.decision, 'accepted', result.manifest.refusal?.message)
    assert(fake.pairs.length > 0 && fake.pairs.length < 700, `${fake.pairs.length} of ${(60 * 59) / 2}`)
    assertEquals(result.manifest.matching?.pairCount, fake.pairs.length)
    assertFalse(commandsOf(fake).includes('exhaustive_matcher'))
  }, {}, truth)
})

// ─── The lens ────────────────────────────────────────────────────────────────

test('a calibrated capture (fx and fy reported) holds the lens, and the refined set carries none', async () => {
  await withSession(async ({ sessionDir, run }) => {
    const { fake, result } = await run()
    assertEquals(result.manifest.intrinsics?.policy, 'calibrated')
    for (const call of fake.calls.filter((c) => c[0] === 'bundle_adjuster')) assertEquals(argOf(call, '--BundleAdjustment.refine_focal_length'), '0')
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok)
    assertEquals(loaded.set.camera, null)
  }, { intrinsics: { fx: FOCAL, fy: FOCAL, cx: 321, cy: 239 } })
})

test('a lens solved from a field of view is carried with the poses; one far from the start refuses the run', async () => {
  await withSession(async ({ sessionDir, run }) => {
    const near = await run({ focalPx: 540 })
    assertEquals(near.result.manifest.intrinsics?.policy, 'fov-derived')
    assertEquals(near.result.manifest.decision, 'accepted')
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok)
    assertEquals([loaded.set.camera?.fx, loaded.set.camera?.cx, loaded.set.camera?.width], [540, 320, 640])

    const far = await run({ focalPx: 900 })
    assertEquals([far.result.manifest.decision, far.result.manifest.refusal?.reason], ['refused', 'focal-implausible'])
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_POSES_FILE}`))
  })
})

test('a capture that reported no lens has its focal length solved with nothing to hold it against', async () => {
  await withSession(async ({ run }) => {
    const { fake, result } = await run({ focalPx: 900 })
    assertEquals(result.manifest.intrinsics, { policy: 'unknown', startFocalPx: 768, solvedFocalPx: 900 })
    assertEquals(result.manifest.decision, 'accepted')
    // The database and the input model start from the same numbers.
    assertStringIncludes(fake.inputModel!.cameras, ' 768 320 240 0')
    assertStringIncludes(argOf(fake.calls[0]!, '--ImageReader.camera_params'), '768,320,240,0')
  }, { intrinsics: { fovYDeg: undefined } })
})

test('a calibrated lens with two focal lengths is solved as a pinhole with both, not as one', async () => {
  await withSession(async ({ run }) => {
    const { fake, result } = await run()
    assertEquals(result.manifest.intrinsics?.policy, 'calibrated')
    const extract = fake.calls[0]!
    assertEquals([argOf(extract, '--ImageReader.camera_model'), argOf(extract, '--ImageReader.camera_params')], ['PINHOLE', '520,540,321,239'])
    assertStringIncludes(fake.inputModel!.cameras, '1 PINHOLE 640 480 520 540 321 239\n')
  }, { intrinsics: { fx: 520, fy: 540, cx: 321, cy: 239 } })

  // A lens that was not calibrated has one focal length, which is solved.
  await withSession(async ({ run }) => {
    const { fake } = await run()
    assertEquals(argOf(fake.calls[0]!, '--ImageReader.camera_model'), 'SIMPLE_RADIAL')
  })
})

test('calibrated frames that report different lenses are skipped: one is held, and the trainer reads each', () => {
  const pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const plan = (oddFx: number) => {
    const records = Array.from({ length: 10 }, (_, i) => ({
      file: fileOf(i), index: i, pose, intrinsics: { fx: i === 9 ? oddFx : 520, fy: 520, cx: 320, cy: 240, width: 640, height: 480 },
    }))
    return planPoseRefine(SESSION, records, new Map(records.map((r) => [r.file, { width: 640, height: 480 }])))
  }
  assert(plan(523).ok)
  const zoomed = plan(560)
  assert(!zoomed.ok)
  assertStringIncludes(zoomed.skippedReason, 'differ by 7.7% of the focal length')
})

test("a refocusing phone's lenses that differ a few percent are solved from their median, not skipped", async () => {
  await withSession(async ({ sessionDir, run }) => {
    // The iOS app's records: each frame's own fx and fy, 3% apart across the walk, marked perFrame.
    const jsonl = `${sessionDir}/keyframes.jsonl`
    const records = new TextDecoder().decode(await readBytes(jsonl)).trim().split('\n').map((line) => JSON.parse(line))
    records.forEach((record, i) => {
      record.intrinsics.fx = record.intrinsics.fy = i % 2 === 0 ? 512 : 528
    })
    await fs.writeFile(jsonl, records.map((record) => JSON.stringify(record)).join('\n') + '\n')
    const { fake, result } = await run({ focalPx: 523 })
    assertEquals(result.manifest.intrinsics, { policy: 'reported', startFocalPx: 520, solvedFocalPx: 523 }, result.manifest.skippedReason)
    assertEquals(result.manifest.decision, 'accepted')
    assertEquals(argOf(fake.calls[0]!, '--ImageReader.camera_model'), 'SIMPLE_RADIAL')
    assertEquals(argOf(fake.calls[0]!, '--ImageReader.camera_params'), '520,321,239,0')
    for (const call of fake.calls.filter((c) => c[0] === 'bundle_adjuster')) assertEquals(argOf(call, '--BundleAdjustment.refine_focal_length'), '1')
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok)
    assertEquals(loaded.set.camera?.fx, 523, 'the trainer takes the one solved lens')
  }, { intrinsics: { fx: FOCAL, fy: FOCAL, cx: 321, cy: 239, perFrame: true } })
})

test('a refocusing phone is still held where it held still, and a zoom is still skipped', () => {
  const pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const plan = (oddFx: number, perFrame = true) => {
    const records = Array.from({ length: 10 }, (_, i) => ({
      file: fileOf(i), index: i, pose, intrinsics: { fx: i === 9 ? oddFx : 520, fy: 520, cx: 320, cy: 240, width: 640, height: 480, perFrame },
    }))
    return planPoseRefine(SESSION, records, new Map(records.map((r) => [r.file, { width: 640, height: 480 }])))
  }
  const steady = plan(523)
  assert(steady.ok)
  assertEquals([steady.policy, steady.cameraModel], ['calibrated', 'PINHOLE'])
  const breathing = plan(536)
  assert(breathing.ok)
  assertEquals(breathing.policy, 'reported')
  assert(!plan(560).ok, '7.7% apart is a zoom, whatever the records say')
  assert(!plan(536, false).ok, 'a camera that does not say its lens moves is held to one lens')
})

// ─── A bad solve ─────────────────────────────────────────────────────────────

test('a bad solve is refused, records why, and leaves no refined pose, not even an earlier one', async () => {
  await withSession(async ({ sessionDir, run }) => {
    assertEquals((await run()).result.manifest.decision, 'accepted')
    const before = await readBytes(`${sessionDir}/keyframes.jsonl`)

    // Every third camera solved 60 cm from where it was.
    const wrong = (file: string, truth: TruePose): TruePose =>
      Number(file.slice(3, 8)) % 3 === 0 ? { ...truth, centre: [truth.centre[0] + 0.6, truth.centre[1], truth.centre[2] - 0.2] } : truth
    const { result } = await run({ solve: wrong })
    assertEquals(result.status, 'ok')
    assertEquals(result.manifest.decision, 'refused')
    assert(['fit-refused', 'low-inlier-share'].includes(result.manifest.refusal!.reason), result.manifest.refusal!.reason)
    assert(result.manifest.refusal!.message.length > 20)
    assertEquals(result.posesPath, undefined)
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_POSES_FILE}`))
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_CLOUD_FILE}`))
    assertFalse((await loadRefinedPoses(sessionDir)).ok)
    assertEquals(await readBytes(`${sessionDir}/keyframes.jsonl`), before)
    // The raw poses are what a training gets, asked for refined ones or not.
    assertEquals((await buildBrushDataset({ sessionDir, datasetDir: `${sessionDir}/ds` })).refinedFrames, 0)
  })
})

test('a frame COLMAP triangulated nothing for is not an inlier, although it still sits at the pose it was given', async () => {
  await withSession(async ({ recorded, sessionDir, run }) => {
    const unseen = (file: string): boolean => Number(file.slice(3, 8)) < 6
    const { result } = await run({
      // As COLMAP does: an image with no observation keeps the input pose, which would read as a perfect inlier.
      solve: (file, truth) => unseen(file) ? recorded.get(file)! : truth,
      observations: (file) => unseen(file) ? 0 : 200,
    })
    assertEquals([result.manifest.decision, result.manifest.refusal?.reason], ['refused', 'low-inlier-share'])
    assertEquals([result.manifest.metrics?.offered, result.manifest.metrics?.observed, result.manifest.metrics?.inliers], [24, 18, 18])
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_POSES_FILE}`))
  })
})

test('frames COLMAP could not place count against the walk and not against the frames it did place', () => {
  const recorded = new Map([...truthRing(40)].map(([file, p]) => [file, { centre: p.centre, rotation: p.rotation as number[][] }]))
  // The first `blank` frames saw a bare wall; the last `moved` came out 40 cm away.
  const evaluate = (blank: number, moved: number) => evaluateRefinement({
    sessionId: SESSION,
    recorded,
    solved: new Map([...recorded].map(([file, p], i) => [file, {
      centre: i >= 40 - moved ? [p.centre[0], p.centre[1] + 0.4, p.centre[2]] as V3 : p.centre,
      rotation: p.rotation,
      observations: i < blank ? 0 : 100,
    }])),
    pointCount: 500, meanReprojectionPx: 0.5,
    lens: { policy: 'calibrated', startFocalPx: FOCAL, solvedFocalPx: FOCAL }, thresholds: poseRefineThresholds(),
  })
  const walls = evaluate(5, 2)
  assert(walls.accepted, walls.accepted ? '' : walls.refusal.message)
  assertEquals([walls.metrics.inliers, walls.metrics.observed, walls.metrics.offered], [33, 35, 40])
  // 34 of 40 agree, more than above, but every frame was placed and six disagree.
  assertFalse(evaluate(0, 6).accepted)
  const lost = evaluate(9, 0)
  assertEquals(lost.accepted ? '' : lost.refusal.reason, 'low-inlier-share')
})

test('a training corrects the positions first, once, and a refusal is not asked for again', async () => {
  await withSession(async ({ sessionDir, run }) => {
    let runs = 0
    const good = async () => { runs++; return await run() }
    const first = await refinedPosesForTraining(sessionDir, 'auto', true, { refine: good })
    assert(first?.ok)
    assert((await refinedPosesForTraining(sessionDir, 'auto', true, { refine: good }))?.ok)
    assertEquals(runs, 1, 'an accepted refinement is used again')
    assertEquals(await refinedPosesForTraining(sessionDir, false, true, { refine: good }), null)

    const bad = async () => { runs++; return await run({ reprojectionPx: 50 }) }
    await run({ reprojectionPx: 50 })
    const refused = await refinedPosesForTraining(sessionDir, 'auto', true, { refine: bad })
    assert(refused && !refused.ok)
    assertStringIncludes(refused.reason, 'miss the pictures')
    assertEquals(runs, 1, 'the same photos would be refused again')

    // New photos are a new question.
    await fs.appendFile(`${sessionDir}/keyframes.jsonl`, '\n')
    assert((await refinedPosesForTraining(sessionDir, 'auto', true, { refine: good }))?.ok)
    assertEquals(runs, 2)
  })
})

test('a training goes on with the recorded positions when they cannot be corrected, and stops when its job does', async () => {
  await withSession(async ({ sessionDir }) => {
    let runs = 0
    const missing = async () => { runs++; return await runPoseRefine({ sessionDir, colmapBin: '/nonexistent/colmap' }) }
    assertEquals(await refinedPosesForTraining(sessionDir, 'auto', false, { refine: missing }), null, 'automatic solving is off')
    assertEquals(runs, 0)
    for (const expected of [1, 2]) {
      const none = await refinedPosesForTraining(sessionDir, 'auto', true, { refine: missing })
      assert(none && !none.ok && none.reason.length > 0)
      assertEquals(runs, expected, 'COLMAP may be installed by the next training')
    }
    const stopped = new AbortController()
    await assertRejects(() => refinedPosesForTraining(sessionDir, 'auto', true, {
      refine: async () => stopped.abort(new Error('stopped')), signal: stopped.signal,
    }), Error, 'stopped')
    const broken = await refinedPosesForTraining(sessionDir, 'auto', true, { refine: async () => { throw new Error('disk full') } })
    assert(broken && !broken.ok)
    assertStringIncludes(broken.reason, 'disk full')
  })
  await withSession(async ({ sessionDir }) => {
    const never = async () => { throw new Error('too few to correct') }
    assertEquals(await refinedPosesForTraining(sessionDir, 'auto', true, { refine: never }), null)
  }, {}, truthRing(5))
})

test('unknown point error cannot pass the quality gate or publish a refined pose', async () => {
  await withSession(async ({ run, sessionDir }) => {
    const { result } = await run({ reprojectionPx: -1 })
    assertEquals(result.manifest.refusal?.reason, 'reprojection-too-high')
    assertFalse((await loadRefinedPoses(sessionDir)).ok)
  })
})

test('an accepted refinement cannot be reused for another session or with broken rotations or seed bytes', async () => {
  await withSession(async ({ run, sessionDir }) => {
    await run({})
    const path = `${sessionDir}/${POSE_REFINE_POSES_FILE}`
    const original = JSON.parse(await fs.readFile(path, 'utf8'))
    for (const edit of [
      { sessionId: 'sess-other' },
      { frames: [...original.frames, original.frames[0]] },
      { frames: [{ ...original.frames[0], pose: { ...original.frames[0].pose, rotation: { x: 0, y: 0, z: 0, w: 0 } } }] },
    ]) {
      await fs.writeFile(path, JSON.stringify({ ...original, ...edit }))
      assertFalse((await loadRefinedPoses(sessionDir)).ok)
    }
    await fs.writeFile(path, JSON.stringify(original))
    await fs.writeFile(`${sessionDir}/${original.pointCloud}`, 'partial')
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok)
    assertEquals(loaded.set.seedCloudPath, null)
  })
})

test('a diverged bundle adjustment, too few points and too few placed frames are each refused by name', async () => {
  await withSession(async ({ run }) => {
    const reasons = []
    for (const fake of [{ reprojectionPx: 4.4e151 }, { reprojectionPx: Number.NaN }, { points: 20 }, { observations: () => 3 }]) {
      reasons.push((await run(fake)).result.manifest.refusal?.reason)
    }
    assertEquals(reasons, ['reprojection-too-high', 'reprojection-too-high', 'too-few-points', 'too-few-frames'])
  })
})

test('the gate: a frame inside 0.15 m but turned too far is left raw, and the share counts every offered frame', () => {
  const truth = truthRing(20)
  const recorded = new Map([...truth].map(([file, p]) => [file, { centre: p.centre, rotation: p.rotation as number[][] }]))
  const solvedWith = (turned: number, moved: number) =>
    new Map([...recorded].map(([file, p], i) => [file, {
      centre: i >= 20 - moved ? [p.centre[0], p.centre[1] + 0.4, p.centre[2]] as V3 : p.centre,
      rotation: i < turned ? matMul(turnAbout([0, 1, 0], 40) as unknown as M3, p.rotation as unknown as M3) : p.rotation,
      observations: 100,
    }]))
  const evaluate = (turned: number, moved: number) => evaluateRefinement({
    sessionId: SESSION, recorded, solved: solvedWith(turned, moved), pointCount: 500, meanReprojectionPx: 0.5,
    lens: { policy: 'calibrated', startFocalPx: FOCAL, solvedFocalPx: FOCAL }, thresholds: poseRefineThresholds(),
  })

  const two = evaluate(2, 0)
  assert(two.accepted, two.accepted ? '' : two.refusal.message)
  assertEquals(two.keptRaw.map((k) => k.reason), ['turned-too-far', 'turned-too-far'])
  assertEquals([two.refined.size, two.metrics.inlierShare], [18, 0.9])
  // The two turned cameras are left out of the turn of the model: they do not tip the eighteen others.
  assert([...two.refined.values()].every((frame) => frame.turnDeg < 1e-3 && frame.move < 1e-6))

  const three = evaluate(3, 0)
  assertEquals(three.accepted ? '' : three.refusal.reason, 'low-inlier-share')

  // One frame 40 cm out is trimmed from the fit and reported as moved.
  const one = evaluate(0, 1)
  assert(one.accepted, one.accepted ? '' : one.refusal.message)
  assertEquals([one.metrics.fitTrimmed, one.keptRaw], [1, [{ file: fileOf(19), reason: 'moved-too-far' }]])
})

// ─── Paths whose camera centres do not fix the model ─────────────────────────

const turnBetween = (a: M3, b: M3): number => turnError(a as unknown as number[][], { centre: [0, 0, 0], rotation: b })
const solverRotation = SOLVER.rotation as unknown as M3
/** A point of the room as the solve holds it: another size, turned about a tilted axis, shifted. */
const asSolved = (p: V3): V3 => mulVec(solverRotation, p).map((v, i) => SOLVER.scale * v + SOLVER.translation[i]!) as V3

/**
 * A PERFECT solve of `path`, in a frame of its own, against recorded poses that are the truth with noise on every
 * position and orientation. Whatever error the result has was made on the way back to the capture frame.
 */
function perfectSolve(path: readonly TruePose[], seed: number, positionNoise: number, turnNoiseDeg: number) {
  const next = mulberry32(seed)
  const truth = new Map(path.map((pose, i) => [fileOf(i), pose]))
  const recorded = new Map([...truth].map(([file, pose]) => {
    const axis: V3 = [gaussian(next), gaussian(next), gaussian(next)]
    return [file, {
      centre: pose.centre.map((c) => c + gaussian(next) * positionNoise) as V3,
      rotation: matMul(turnAbout(axis, gaussian(next) * turnNoiseDeg) as unknown as M3, pose.rotation) as number[][],
    }]
  }))
  const solved = new Map([...truth].map(([file, pose]) => [file, {
    centre: asSolved(pose.centre),
    rotation: matMul(solverRotation, pose.rotation) as number[][],
    observations: 200,
  }]))
  const evaluation = evaluateRefinement({
    sessionId: SESSION, recorded, solved, pointCount: 500, meanReprojectionPx: 0.3,
    lens: { policy: 'calibrated', startFocalPx: FOCAL, solvedFocalPx: FOCAL }, thresholds: poseRefineThresholds(),
  })
  return { truth, recorded, evaluation }
}

/** The RMS orientation error of the recorded poses and of the refined ones, and how far a wall point lands from itself. */
function errorsOf({ truth, recorded, evaluation }: ReturnType<typeof perfectSolve>, wall: V3) {
  assert(evaluation.accepted, evaluation.accepted ? '' : evaluation.refusal.message)
  const moved = applySim3(evaluation.captureFromSolver, asSolved(wall))
  return {
    rawTurn: rms([...recorded].map(([file, p]) => turnBetween(p.rotation as unknown as M3, truth.get(file)!.rotation))),
    newTurn: rms([...evaluation.refined].map(([file, p]) => turnBetween(p.rotation as unknown as M3, truth.get(file)!.rotation))),
    wall: Math.hypot(moved[0] - wall[0], moved[1] - wall[1], moved[2] - wall[2]),
  }
}

/** A walk along +x, looking ahead, with a hand's few centimetres of sway. */
const straightWalk = (length: number, count: number): TruePose[] =>
  Array.from({ length: count }, (_, i) => {
    const centre: V3 = [(length * i) / (count - 1), 1.45 + 0.02 * Math.sin(i * 0.9), 0.03 * Math.sin(i * 0.5)]
    return { centre, rotation: lookAtGl(centre, [centre[0] + 3, 1.3, centre[2]]) }
  })

/** Cameras on a circle looking outward: a small radius is a person standing in one place and turning. */
const standAndPan = (radius: number, count = 24): TruePose[] =>
  Array.from({ length: count }, (_, i) => {
    const a = (2 * Math.PI * i) / count
    const centre: V3 = [radius * Math.cos(a), 1.45 + 0.02 * Math.sin(3 * a), radius * Math.sin(a)]
    return { centre, rotation: lookAtGl(centre, [centre[0] + 3 * Math.cos(a), 1.4, centre[2] + 3 * Math.sin(a)]) }
  })

test('a straight walk is not rolled round its own line: the turn comes from the recorded orientations', () => {
  for (const [length, count] of [[12, 60], [6, 20]] as const) {
    for (let seed = 1; seed <= 60; seed++) {
      const run = perfectSolve(straightWalk(length, count), seed * 977, 0.02, 1.5)
      // A point 3 m to the side of the middle of the walk: what a roll round the walk would move.
      const e = errorsOf(run, [length / 2, 3, 3])
      assert(e.newTurn <= e.rawTurn, `${length} m, seed ${seed}: ${e.rawTurn} -> ${e.newTurn} degrees`)
      assert(e.newTurn < 1, `${length} m, seed ${seed}: ${e.newTurn} degrees`)
      assert(e.wall < 0.07, `${length} m, seed ${seed}: a wall point moved ${e.wall} m`)
    }
  }
})

test('standing and panning: centres too noisy to fix the size are refused, and quiet ones give no worse a turn', () => {
  for (const radius of [0.15, 0.3]) {
    for (let seed = 1; seed <= 40; seed++) {
      const { evaluation } = perfectSolve(standAndPan(radius), seed * 31, 0.03, 1.5)
      assertEquals(evaluation.accepted ? 'accepted' : evaluation.refusal.reason, 'size-undetermined', `radius ${radius}, seed ${seed}`)
      assert(evaluation.metrics.sizeStdError! > 0.01)
    }
  }
  for (let seed = 1; seed <= 40; seed++) {
    const run = perfectSolve(standAndPan(0.3), seed * 31, 0.005, 1.5)
    const e = errorsOf(run, [3, 1.4, 0])
    assert(e.newTurn <= e.rawTurn, `seed ${seed}: ${e.rawTurn} -> ${e.newTurn} degrees`)
    assert(e.wall < 0.12, `seed ${seed}: a wall point moved ${e.wall} m`)
    assert(run.evaluation.accepted && run.evaluation.metrics.sizeStdError! <= 0.01)
  }
})

test('a solve whose centres run against its orientations is refused', () => {
  const path = standAndPan(1.3)
  const recorded = new Map(path.map((p, i) => [fileOf(i), { centre: p.centre, rotation: p.rotation as number[][] }]))
  // Every camera turned half round about up, and the centres left where they were: no size above zero joins the two.
  const solved = new Map([...recorded].map(([file, p]) => [file, {
    centre: p.centre,
    rotation: matMul(turnAbout([0, 1, 0], 180) as unknown as M3, p.rotation as unknown as M3) as number[][],
    observations: 100,
  }]))
  const evaluation = evaluateRefinement({
    sessionId: SESSION, recorded, solved, pointCount: 500, meanReprojectionPx: 0.5,
    lens: { policy: 'calibrated', startFocalPx: FOCAL, solvedFocalPx: FOCAL }, thresholds: poseRefineThresholds(),
  })
  assertEquals(evaluation.accepted ? [] : [evaluation.refusal.reason, evaluation.refusal.fitReason], ['fit-refused', 'degenerate-scale'])
})

test('the job claims centimetres only as far as the recorded unit does', () => {
  const summary = (units: PoseRefineManifest['units']) =>
    acceptedSummary({ units, metrics: { inliers: 23, offered: 24, medianMove: 0.0123 } } as PoseRefineManifest)
  assertStringIncludes(summary('metric'), 'Refined 23 of 24 camera pose(s), moved 1.2 cm at the median. ')
  assertStringIncludes(summary('estimated-metric'), '1.2 cm at the median (units estimated).')
  assertStringIncludes(summary('unstated'), '1.2 cm at the median (units unstated, taken as metres).')
})

// ─── Not running ─────────────────────────────────────────────────────────────

test('without COLMAP the run is skipped with the fix, nothing is spawned, and an earlier refinement stays', async () => {
  await withSession(async ({ sessionDir, run }) => {
    await run()
    const { fake, result } = await run({}, { colmapBin: '/nonexistent/colmap' })
    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.manifest.skippedReason!, 'COLMAP')
    assert(result.manifest.remediation)
    assertEquals([fake.calls.length, result.exitCode], [0, 0])
    assert((await loadRefinedPoses(sessionDir)).ok)
  })
})

test('COLMAP 4.1.1 is passed its own option names, and a COLMAP without one the refinement passes is skipped', async () => {
  await withSession(async ({ sessionDir, run }) => {
    const { fake, result } = await run({}, { _colmapHelp: helpReader(colmap411Help) })
    const extract = fake.calls.find((call) => call[0] === 'feature_extractor')!
    assertEquals(argOf(extract, '--FeatureExtraction.max_image_size'), '1600')
    assertFalse(extract.includes('--SiftExtraction.max_image_size'))
    assertEquals(argOf(fake.calls.find((call) => call[0] === 'matches_importer')!, '--FeatureMatching.type'), 'SIFT_BRUTEFORCE')
    assertEquals(result.manifest.params.matcherType, 'SIFT_BRUTEFORCE')
    const earlier = (await loadRefinedPoses(sessionDir)).ok

    // A triangulator without the option that keeps two-view tracks: nothing is spawned, and an earlier refinement stays.
    const lacking = helpReader((command) =>
      command === 'point_triangulator'
        ? helpListing(STAGE_OPTIONS.point_triangulator.filter((option) => option !== '--Mapper.tri_ignore_two_view_tracks'))
        : colmap411Help(command)
    )
    const skipped = await run({}, { _colmapHelp: lacking })
    assertEquals([skipped.result.status, skipped.result.exitCode, skipped.fake.calls.length], ['skipped', 0, 0])
    assertStringIncludes(skipped.result.manifest.skippedReason!, 'point_triangulator --Mapper.tri_ignore_two_view_tracks')
    assertStringIncludes(skipped.result.manifest.remediation!, 'COLMAP 3.13 or 4.x')
    assertEquals((await loadRefinedPoses(sessionDir)).ok, earlier)
  })
})

test('a session in an arbitrary unit, and one with no capture poses, are skipped before COLMAP runs', async () => {
  await withSession(async ({ run }) => {
    const { fake, result } = await run()
    assertEquals([result.status, result.manifest.units, fake.calls.length], ['skipped', 'arbitrary', 0])
    assertStringIncludes(result.manifest.skippedReason!, 'not a metre')
  }, { record: { scaleMode: 'responsive-unconfigured' } })

  await withSession(async ({ run }) => {
    const { fake, result } = await run()
    assertEquals([result.status, fake.calls.length], ['skipped', 0])
    assertStringIncludes(result.manifest.skippedReason!, 'no keyframe carries a capture pose')
  }, { record: { pose: null } })
})

test('a failed or cancelled retry leaves the accepted refinement intact and clears scratch files', async () => {
  await withSession(async ({ sessionDir, run }) => {
    await run()
    const poses = `${sessionDir}/${POSE_REFINE_POSES_FILE}`
    const previous = await fs.readFile(poses, 'utf8')
    const { result } = await run({ failOn: { command: 'bundle_adjuster', stderr: 'E ceres gave up' } })
    assertEquals([result.status, result.exitCode], ['error', 2])
    assertStringIncludes(result.manifest.error!, 'bundle_adjuster(1) failed')
    assertStringIncludes(result.manifest.error!, 'ceres gave up')
    assertEquals(await fs.readFile(poses, 'utf8'), previous)
    const cancelled = await run({}, { signal: AbortSignal.abort() })
    assertEquals(cancelled.result.status, 'error')
    assertEquals(await fs.readFile(poses, 'utf8'), previous)
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok && loaded.set.seedCloudPath !== null)
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_WORK_DIR}`))
  })
})

test('the same epoch number in two AR runs cannot be refined together', () => {
  const records = Array.from({ length: 10 }, (_, index) => ({
    index, file: fileOf(index), epoch: 0, arRunId: index < 5 ? 'a' : 'b',
    pose: { position: { x: index / 10, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fovYDeg: 49 },
  }))
  const plan = planPoseRefine(SESSION, records, new Map(records.map(r => [r.file, { width: 640, height: 480 }])))
  assert(!plan.ok)
  assertStringIncludes(plan.skippedReason, 'tracking runs')
})

test('planning: one tracking epoch and one image size are offered, and the rest are counted', () => {
  const view = ringViews([0, 0, 0], [1, 1], 1, 0, 1.5, 1)[0]!
  const pose = { position: { x: view.position[0], y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const records = Array.from({ length: 16 }, (_, i) => ({ file: fileOf(i), index: i, pose, epoch: i < 12 ? 0 : 1, intrinsics: { fovYDeg: 49 } }))
  records.push({ file: fileOf(16), index: 16, pose: { position: pose.position } as typeof pose, epoch: 0, intrinsics: { fovYDeg: 49 } })
  const sizes = new Map(records.map((r, i) => [r.file, i === 3 ? { width: 480, height: 640 } : { width: 640, height: 480 }]))
  sizes.delete(fileOf(4))
  const plan = planPoseRefine(SESSION, records, sizes)
  assert(plan.ok)
  assertEquals([plan.epoch, plan.units, plan.policy], [0, 'unstated', 'fov-derived'])
  assertEquals(plan.counts, { records: 17, offered: 10, otherEpoch: 4, unposed: 1, unreadable: 1, otherSize: 1 })
  assertFalse(planPoseRefine(SESSION, records.slice(0, 5), sizes).ok)
})

test('the model text has one camera and an empty point line per image', () => {
  const model = knownPosesModel(
    [{ imageId: 7, cameraId: 2, name: 's/a.jpg', pose: { centre: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } }],
    { width: 10, height: 20, params: [5, 5, 10, 0] },
  )
  assertEquals(model.cameras, '2 SIMPLE_RADIAL 10 20 5 5 10 0\n')
  // The camera that looks down -z with y up is, in COLMAP's axes, a half turn about x.
  const parts = model.images.split(' ')
  assertEquals([parts[0], parts[8], model.images.endsWith('s/a.jpg\n\n'), model.points], ['7', '2', true, ''])
  assertEquals(parts.slice(1, 5).map((v) => Math.abs(Number(v))), [0, 1, 0, 0])
})

// ─── Using them ──────────────────────────────────────────────────────────────

test('the dataset uses refined poses only when given them, with their lens and their cloud', async () => {
  await withSession(async ({ sessionDir, root, run }) => {
    // A colmap-poses run left its own cloud: it is in another frame and must not seed a refined dataset.
    await fs.writeFile(`${sessionDir}/colmap.point-cloud.ply`, 'another frame')
    await run({ focalPx: 540, observations: (file) => file === fileOf(0) ? 0 : 200 })
    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok)
    assertEquals(loaded.set.poses.size, 23)

    const raw = await buildBrushDataset({ sessionDir, datasetDir: `${root}/raw` })
    const better = await buildBrushDataset({ sessionDir, datasetDir: `${root}/refined`, refinedPoses: loaded.set })
    assertEquals([raw.refinedFrames, better.refinedFrames], [0, 23])
    assertEquals(better.posedFrames, { fromCapture: 24, fromSolver: 0 })
    const frames = async (path: string) => (JSON.parse(await fs.readFile(path, 'utf8')) as { frames: Array<{ transform_matrix: number[][]; fl_x: number }> }).frames
    const [a, b] = [await frames(raw.transformsPath), await frames(better.transformsPath)]
    assertEquals(b[0]!.transform_matrix, a[0]!.transform_matrix, 'the frame with no refined pose keeps its recorded one')
    assert(b[1]!.transform_matrix[0]![3] !== a[1]!.transform_matrix[0]![3])
    assert(Math.abs(a[1]!.fl_x - FOCAL) < 1e-6)
    assertEquals(b[1]!.fl_x, 540)
    assertEquals(await readBytes(better.seedPlyPath!), await readBytes(`${sessionDir}/${POSE_REFINE_CLOUD_FILE}`))
  })
})

test('refined poses are not used once the keyframes have changed', async () => {
  await withSession(async ({ sessionDir, run }) => {
    await run()
    await fs.appendFile(`${sessionDir}/keyframes.jsonl`, JSON.stringify({ index: 99, file: fileOf(99) }) + '\n')
    const loaded = await loadRefinedPoses(sessionDir)
    assert(!loaded.ok)
    assertStringIncludes(loaded.reason, 'changed')
  })
})

test('both trainers train on the recorded poses unless asked, and say what they did when asked', async () => {
  await withSession(async ({ sessionDir, root, truth, run }) => {
    const trained: number[][][][] = []
    const spawn = async (_bin: string, args: string[]) => {
      const dataset = args.includes('--data') ? args[args.indexOf('--data') + 1]! : args[0]!
      const transforms = JSON.parse(await fs.readFile(`${dataset}/transforms.json`, 'utf8')) as { frames: Array<{ transform_matrix: number[][] }> }
      trained.push(transforms.frames.map((f) => f.transform_matrix))
      return { code: 1, stderr: 'stop here: only the dataset is under test' }
    }
    const options = { sessionDir, outputPlyPath: `${root}/x.splat.ply`, _spawn: spawn }
    const train = (extra: { useRefinedPoses?: boolean }) => runSplatTrain({ ...options, brushBin: process.execPath, ...extra })

    const none = await train({ useRefinedPoses: true })
    assertEquals(none.manifest.refinedPoses?.used, false)
    assertStringIncludes(none.manifest.refinedPoses!.reason!, 'no accepted refinement')

    await run()
    const byDefault = await train({})
    assertEquals(byDefault.manifest.refinedPoses, undefined)
    const asked = await train({ useRefinedPoses: true })
    assertEquals(asked.manifest.refinedPoses, { used: true, frames: truth.size })
    const spirula = await runSpirulaTrain({ ...options, spirulaBin: process.execPath, useRefinedPoses: true })
    assertEquals(spirula.manifest.refinedPoses, { used: true, frames: truth.size })

    assertEquals(trained.length, 4)
    assertEquals(trained[1], trained[0], 'an accepted refinement changes nothing on its own')
    assert(JSON.stringify(trained[2]) !== JSON.stringify(trained[1]))
    assertEquals(trained[3], trained[2])
  })
})

/** A frame of the fixture's size with real detail, or the same one blurred. The stand-in COLMAP never looks at it. */
async function photograph(blur: number): Promise<Buffer> {
  const [width, height] = [640, 480]
  const raw = Buffer.alloc(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw[y * width + x] = (Math.imul((x >> 2) * 7919 + (y >> 2) * 104729, 2654435761) >>> 24) & 0xff
  }
  const image = sharp(raw, { raw: { width, height, channels: 1 } })
  return await (blur > 0 ? image.blur(blur) : image).jpeg({ quality: 90 }).toBuffer()
}

test('with the blur filter and refined poses both on, the manifest records both', async () => {
  const env = ['SPLAT_TRAIN_MIN_SHARPNESS', 'SPLAT_TRAIN_MIN_FRAMES']
  const saved = env.map((name) => process.env[name])
  for (const name of env) delete process.env[name]
  try {
    await withSession(async ({ sessionDir, root, truth, run }) => {
      const blurred = new Set([1, 7, 13, 19].map(fileOf))
      const [crisp, soft] = [await photograph(0), await photograph(12)]
      for (const file of truth.keys()) await fs.writeFile(`${sessionDir}/${file}`, blurred.has(file) ? soft : crisp)
      // Frame 0 is sharp and gets no refined pose; the blurred frames get one.
      const { result } = await run({ observations: (file) => file === fileOf(0) ? 0 : 200 })
      assertEquals(result.manifest.decision, 'accepted', result.manifest.refusal?.message)
      const loaded = await loadRefinedPoses(sessionDir)
      assert(loaded.ok)

      process.env.SPLAT_TRAIN_MIN_SHARPNESS = '60'
      process.env.SPLAT_TRAIN_MIN_FRAMES = '1'
      let given: Array<{ file_path: string; transform_matrix: number[][] }> = []
      const _spawn = async (_bin: string, args: string[]) => {
        const dataset = args.includes('--data') ? args[args.indexOf('--data') + 1]! : args[0]!
        given = (JSON.parse(await fs.readFile(`${dataset}/transforms.json`, 'utf8')) as { frames: typeof given }).frames
        return { code: 1, stderr: 'stop here: only the dataset is under test' }
      }
      const options = { sessionDir, outputPlyPath: `${root}/x.splat.ply`, _spawn }
      const blurOnly = await runSplatTrain({ ...options, brushBin: process.execPath })
      const dropped = blurOnly.manifest.blurFilter!.droppedFrames.map((d) => d.file)
      assert(dropped.length > 0 && dropped.every((file) => blurred.has(file) && loaded.set.poses.has(file)), `${dropped}`)
      const kept = [...truth.keys()].filter((file) => !dropped.includes(file))

      const trainers = [
        () => runSplatTrain({ ...options, brushBin: process.execPath, useRefinedPoses: true }),
        () => runSpirulaTrain({ ...options, spirulaBin: process.execPath, useRefinedPoses: true }),
      ]
      for (const train of trainers) {
        const { manifest } = await train()
        assertEquals(manifest.blurFilter, blurOnly.manifest.blurFilter, 'the same frames are dropped as without refined poses')
        assertEquals(manifest.refinedPoses, { used: true, frames: kept.length - 1 })
        assertEquals(manifest.frameCount, kept.length)
        assertEquals(given.map((f) => f.file_path), kept.map((file) => `images/${file}`))
        const records = new Map((await readKeyframes(sessionDir)).map((r) => [r.file!, r]))
        assertEquals(
          given.map((f) => f.transform_matrix),
          kept.map((file) => loaded.set.poses.get(file) ?? poseToMatrix(records.get(file)!.pose!)),
        )
      }
    })
  } finally {
    env.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name]
      else process.env[name] = saved[i]
    })
  }
})

test('the job is request-only, reads one scan, and a training on refined poses is not deduped with one on raw', () => {
  assert(jobNeedsScan('pose-refine'))
  assert(REQUEST_ONLY_JOB_TYPES.includes('pose-refine'))
  const raw = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a' })
  const refined = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: true } })
  assert(raw !== refined)
  assertEquals(dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: 'true' } }), raw)
})
