/**
 * Capture poses refined with COLMAP (server/colmap/pose_refine.ts), with a faked COLMAP and synthetic poses whose error
 * is known. pose_refine_toy.test.ts (opt-in) runs the same driver against the real binary on a rendered room, and
 * pose_refine_server.test.ts the job on the real server.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'

import {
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
import { runSplatTrain } from '../../../server/splat/splat_train.ts'
import { runSpirulaTrain } from '../../../server/splat/spirula_train.ts'
import { dedupeKeyFor, jobNeedsScan, REQUEST_ONLY_JOB_TYPES } from '../../../server/world/job_request.ts'
import type { PoseRefineManifest } from '../../../src/world/manifests.ts'
import { type FakeRefine, type FakeRefineOptions, fakeRefineColmap, fileOf, FOCAL, type TruePose, truthRing, writePosedSession, type WriteOptions } from './pose_refine_fixtures.ts'
import { turnAbout } from './sfm_fixtures.ts'
import { type M3, matMul, ringViews, transpose, type V3 } from './toy_sfm_scene.ts'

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

  const three = evaluate(3, 0)
  assertEquals(three.accepted ? '' : three.refusal.reason, 'low-inlier-share')

  // One frame 40 cm out is trimmed from the fit and reported as moved.
  const one = evaluate(0, 1)
  assert(one.accepted, one.accepted ? '' : one.refusal.message)
  assertEquals([one.metrics.fitTrimmed, one.keptRaw], [1, [{ file: fileOf(19), reason: 'moved-too-far' }]])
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

test('a COLMAP step that fails is an error that keeps nothing: no poses, no work folder', async () => {
  await withSession(async ({ sessionDir, run }) => {
    await run()
    const { result } = await run({ failOn: { command: 'bundle_adjuster', stderr: 'E ceres gave up' } })
    assertEquals([result.status, result.exitCode], ['error', 2])
    assertStringIncludes(result.manifest.error!, 'bundle_adjuster(1) failed')
    assertStringIncludes(result.manifest.error!, 'ceres gave up')
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_POSES_FILE}`))
    assertFalse(await exists(`${sessionDir}/${POSE_REFINE_WORK_DIR}`))
  })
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

test('the job is request-only, reads one scan, and a training on refined poses is not deduped with one on raw', () => {
  assert(jobNeedsScan('pose-refine'))
  assert(REQUEST_ONLY_JOB_TYPES.includes('pose-refine'))
  const raw = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a' })
  const refined = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: true } })
  assert(raw !== refined)
  assertEquals(dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: 'true' } }), raw)
})
