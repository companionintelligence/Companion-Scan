/**
 * COLMAP_E2E: the pose refinement (server/colmap/pose_refine.ts) against the real COLMAP binary, on a rendered room.
 *
 * Runs ONLY with COLMAP_E2E=1, and only when a `colmap` binary is found, as colmap_toy_sfm.test.ts does and for the same
 * reason: a stubbed spawn cannot catch a changed command-line option, an input model COLMAP will not read, or a pose
 * written in the wrong convention. The data is synthetic and made here; no real capture is given to COLMAP by any test.
 *
 *   COLMAP_E2E=1 node --test tests/unit/server/pose_refine_toy.test.ts
 *
 * The room is rendered from known cameras. The recorded poses are those cameras with noise added, which is the thing to
 * be taken back out: the refined poses must be nearer the truth than the recorded ones, in position and in orientation.
 */
import { assert, assertEquals } from './assert.ts'

import { locateColmapBin } from '../../../server/colmap/colmap_poses.ts'
import { loadRefinedPoses, runPoseRefine } from '../../../server/colmap/pose_refine.ts'
import { buildBrushDataset, poseToMatrix, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import { gaussian, type M3, matMul, mulberry32, ringViews, rotY, type ToySessionSpec, transpose, writeToySession } from './toy_sfm_scene.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir, readBytes } from '../../../server/fs_util.ts'

const wanted = process.env.COLMAP_E2E === '1'
const located = wanted
  ? await locateColmapBin(process.env.COLMAP_BIN ?? 'colmap')
  : { bin: null, pathProbe: 'not-tried' as const }
if (wanted && !located.bin) console.warn('[colmap-e2e] COLMAP_E2E=1 but no colmap binary was found; the pose refinement toy test is skipped.')

/** 32 views of the ring: at 24 the walk is too sparse for COLMAP to hold together, and the run is refused. */
const VIEWS = 32
const SPEC: ToySessionSpec = {
  sessionId: 'sess-toy-refine', width: 640, height: 480, focalPx: 520, unit: 1, yawDeg: 0, origin: [0, 0, 0],
  views: ringViews([2.5, 0, 2.0], [1.3, 1.0], VIEWS, 0, 1.45, 11), positionNoise: 0.025, seed: 101,
}

const rotationOf = (m: number[][]): M3 => [0, 1, 2].map((r) => [m[r]![0]!, m[r]![1]!, m[r]![2]!]) as unknown as M3
const turnDeg = (a: M3, b: M3): number => {
  const m = matMul(transpose(a), b)
  return (Math.acos(Math.min(1, Math.max(-1, (m[0]![0]! + m[1]![1]! + m[2]![2]! - 1) / 2))) * 180) / Math.PI
}
const rms = (values: number[]): number => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length)

/** Each recorded orientation turned by about a degree, as an AR runtime's is. */
async function perturbRotations(sessionDir: string): Promise<void> {
  const next = mulberry32(7)
  const records = await readKeyframes(sessionDir)
  for (const record of records) {
    const q = record.pose!.rotation!
    // A small rotation about the world's Y composed with the recorded one: (cos, 0, sin, 0) * q.
    const half = (gaussian(next) * 0.8 * Math.PI) / 360
    const [c, s] = [Math.cos(half), Math.sin(half)]
    record.pose!.rotation = {
      w: c * q.w! - s * q.y!,
      x: c * q.x! + s * q.z!,
      y: c * q.y! + s * q.w!,
      z: c * q.z! - s * q.x!,
    }
  }
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

test('COLMAP_E2E: perturbed capture poses of a rendered room are refined nearer the truth, in the capture frame', { skip: !wanted || !located.bin }, async () => {
  const dir = await makeTempDir({ prefix: 'pose-refine-toy-' })
  try {
    const { sessionDir } = await writeToySession(`${dir}/sessions`, SPEC)
    await perturbRotations(sessionDir)
    const rawBytes = await readBytes(`${sessionDir}/keyframes.jsonl`)

    const result = await runPoseRefine({ sessionDir, colmapBin: located.bin! })
    console.log('[pose-refine-toy]', JSON.stringify({
      status: result.status, decision: result.manifest.decision, error: result.manifest.error, refusal: result.manifest.refusal,
      metrics: result.manifest.metrics, intrinsics: result.manifest.intrinsics, keptRaw: result.manifest.keptRaw,
    }))
    assertEquals(result.status, 'ok', result.manifest.error ?? result.manifest.skippedReason ?? result.log)
    assertEquals(result.manifest.decision, 'accepted', result.manifest.refusal?.message)

    // The recorded poses are the capture's, byte for byte, and nothing a reconstruction reads by default was written.
    assertEquals(await readBytes(`${sessionDir}/keyframes.jsonl`), rawBytes)
    const names = await fs.readdir(sessionDir)
    assert(!names.includes('colmap.poses.json') && !names.includes('pose-refine-work'), names.join(', '))

    const loaded = await loadRefinedPoses(sessionDir)
    assert(loaded.ok, loaded.ok ? '' : loaded.reason)
    const records = await readKeyframes(sessionDir)
    const rawPos: number[] = [], newPos: number[] = [], rawRot: number[] = [], newRot: number[] = []
    for (let i = 0; i < VIEWS; i++) {
      const refined = loaded.set.poses.get(records[i]!.file!)
      if (!refined) continue
      const view = SPEC.views[i]!
      const raw = poseToMatrix(records[i]!.pose!)
      rawPos.push(Math.hypot(raw[0]![3]! - view.position[0], raw[1]![3]! - view.position[1], raw[2]![3]! - view.position[2]))
      newPos.push(Math.hypot(refined[0]![3]! - view.position[0], refined[1]![3]! - view.position[1], refined[2]![3]! - view.position[2]))
      const truth = matMul(rotY(0), view.rotation)
      rawRot.push(turnDeg(rotationOf(raw), truth))
      newRot.push(turnDeg(rotationOf(refined), truth))
    }
    console.log(`[pose-refine-toy] frames ${newPos.length}/${VIEWS}; position RMS ${rms(rawPos).toFixed(4)} -> ${rms(newPos).toFixed(4)} m; ` +
      `orientation RMS ${rms(rawRot).toFixed(3)} -> ${rms(newRot).toFixed(3)} deg`)
    assert(newPos.length >= 0.8 * VIEWS, `${newPos.length} frames refined`)
    assert(rms(newPos) < 0.7 * rms(rawPos), `position: ${rms(newPos)} against ${rms(rawPos)}`)
    assert(rms(newRot) < 0.7 * rms(rawRot), `orientation: ${rms(newRot)} against ${rms(rawRot)}`)

    // The dataset builder uses them only when it is given them, and seeds from the cloud in their frame.
    const raw = await buildBrushDataset({ sessionDir, datasetDir: `${dir}/ds-raw` })
    assertEquals(raw.refinedFrames, 0)
    const better = await buildBrushDataset({ sessionDir, datasetDir: `${dir}/ds-refined`, refinedPoses: loaded.set })
    assertEquals(better.refinedFrames, newPos.length)
    assert(better.seedPlyPath, 'the refined cloud seeds the splat')
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('COLMAP_E2E: a calibrated session is solved as a pinhole that COLMAP reads, with its lens held', { skip: !wanted || !located.bin }, async () => {
  const dir = await makeTempDir({ prefix: 'pose-refine-toy-pinhole-' })
  try {
    const { sessionDir } = await writeToySession(`${dir}/sessions`, SPEC)
    await perturbRotations(sessionDir)
    const records = await readKeyframes(sessionDir)
    for (const record of records) record.intrinsics = { ...record.intrinsics, width: 640, height: 480, fx: 520, fy: 520, cx: 320, cy: 240 }
    await fs.writeFile(`${sessionDir}/keyframes.jsonl`, records.map((r) => JSON.stringify(r)).join('\n') + '\n')

    const result = await runPoseRefine({ sessionDir, colmapBin: located.bin! })
    console.log('[pose-refine-toy] pinhole:', result.status, result.manifest.decision ?? '', result.manifest.refusal?.reason ?? result.manifest.error ?? '',
      JSON.stringify(result.manifest.metrics), JSON.stringify(result.manifest.intrinsics))
    assertEquals(result.manifest.decision, 'accepted', result.manifest.refusal?.message ?? result.manifest.error)
    assertEquals(result.manifest.intrinsics, { policy: 'calibrated', startFocalPx: 520, solvedFocalPx: 520 })
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('COLMAP_E2E: pictures that disagree with the poses are refused, and no refined pose is written', { skip: !wanted || !located.bin }, async () => {
  // Every picture is flipped left to right while the poses stay right: the photographs can be matched to each other and
  // say something else about where the cameras were.
  const dir = await makeTempDir({ prefix: 'pose-refine-toy-neg-' })
  try {
    const { sessionDir } = await writeToySession(`${dir}/sessions`, SPEC, { mirrorImages: true })
    const rawBytes = await readBytes(`${sessionDir}/keyframes.jsonl`)
    const result = await runPoseRefine({ sessionDir, colmapBin: located.bin! })
    console.log('[pose-refine-toy] mirrored:', result.status, result.manifest.decision ?? '', result.manifest.refusal?.reason ?? result.manifest.error)
    assert(result.manifest.decision !== 'accepted', JSON.stringify(result.manifest.metrics))
    assert(!(await loadRefinedPoses(sessionDir)).ok)
    assertEquals(await readBytes(`${sessionDir}/keyframes.jsonl`), rawBytes)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})
