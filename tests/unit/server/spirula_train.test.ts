/**
 * server unit tests for the Spirula splat-train backend.
 *
 * Same scope and same reason as splat_train.test.ts: the real binary is a
 * Vulkan trainer that can't run in CI, so these cover the TS side only — arg
 * assembly, binary resolution, checkpoint discovery, and the skip/error/ok
 * contract the world-job coordinator depends on being identical to Brush's.
 *
 * The A/B against Brush that motivated this backend is not reproducible here
 * (it needs the GPU and a real 32-frame session); its numbers live in
 * docs/pipelines/splat-train.md — Backends.
 */
import { assertEquals } from './assert.ts'
import { assert } from './assert.ts'

import {
  buildSpirulaArgs,
  findSpirulaPly,
  readSpirulaRunRecord,
  resolveSpirulaParams,
  runSpirulaTrain,
  SPIRULA_CAMERA_MODEL,
} from '../../../server/splat/spirula_train.ts'
import { DEFAULT_MAX_SPLATS } from '../../../server/splat/splat_train.ts'
import { assertStringIncludes } from './assert.ts'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { makeTempDir, readBytes } from '../../../server/fs_util.ts'

const BASE = { sessionDir: '/x/sess-1-a', outputPlyPath: '/x/a.splat.ply' }

test('resolveSpirulaParams honours explicit overrides over env defaults', () => {
  const p = resolveSpirulaParams({
    ...BASE,
    trainIters: 5000,
    shDegree: 1,
    preset: '360-camera',
    quality: 'ultra',
    device: 'NVIDIA',
    capMax: 250_000,
  }, '/opt/spirula')
  assertEquals(p, {
    spirulaBin: '/opt/spirula',
    device: 'NVIDIA',
    trainIters: 5000,
    shDegree: 1,
    preset: '360-camera',
    quality: 'ultra',
    capMax: 250_000,
  })
})

test('resolveSpirulaParams defaults match Brush so an A/B is like-for-like', () => {
  // 15000 iters / SH 2 are Brush's defaults, not Spirula's (30000 / 3). They
  // are deliberately mirrored: a backend switch must change the trainer, not
  // the training budget, or every comparison measures the wrong thing.
  const p = resolveSpirulaParams(BASE, '/opt/spirula')
  assertEquals(p.trainIters, 15000)
  assertEquals(p.shDegree, 2)
  assertEquals(p.preset, '3dgs')
  assertEquals(p.quality, 'medium')
  assertEquals(p.device, '')
  // The gaussian budget is the half of the A/B that was never matched: the
  // first comparison on this box read Spirula's untouched 1,000,000-splat
  // default as a Spirula property. Both backends now default to the same
  // number, from one definition.
  assertEquals(p.capMax, DEFAULT_MAX_SPLATS)
})

test('buildSpirulaArgs assembles the headless CLI in a stable order', () => {
  const params = resolveSpirulaParams({ ...BASE, trainIters: 12000 }, '/opt/spirula')
  assertEquals(buildSpirulaArgs('/data/ds', '/data/ds/spirula-out', params), [
    'train',
    '3dgs',
    '--data', '/data/ds',
    '--data-format', 'nerfstudio',
    '--num-iterations', '12000',
    '--sh-degree', '2',
    '--quality', 'medium',
    '--cap-max', '1000000',
    '--output-dir-prefix', '/data/ds/spirula-out',
    '--output-dir-name', 'run',
    '--disable-viewer', '1',
    '--keep-viewer-alive', '0',
  ])
})

test('buildSpirulaArgs always disables the viewer', () => {
  // --keep-viewer-alive defaults to 1 in Spirula, i.e. the process stays up
  // serving a web viewer after training finishes. A WorldJob that spawns it
  // without these two flags never returns, so they are not optional and no
  // option may remove them.
  const args = buildSpirulaArgs('/d', '/d/out', resolveSpirulaParams(BASE, '/opt/spirula'))
  assertEquals(args[args.indexOf('--disable-viewer') + 1], '1')
  assertEquals(args[args.indexOf('--keep-viewer-alive') + 1], '0')
})

test('buildSpirulaArgs omits --device entirely when unpinned', () => {
  // Passing an empty string would be a *pin* to a device named "", not the
  // absence of one — Spirula would have to match it against its adapter list.
  const args = buildSpirulaArgs('/d', '/d/out', resolveSpirulaParams(BASE, '/opt/spirula'))
  assert(!args.includes('--device'))
  const pinned = buildSpirulaArgs('/d', '/d/out', resolveSpirulaParams({ ...BASE, device: '1' }, '/opt/spirula'))
  assertEquals(pinned[pinned.indexOf('--device') + 1], '1')
})

test('the Spirula camera model is not the one Brush wants', () => {
  // Measured, not assumed: `spirula train --data-format nerfstudio` exits 1
  // with "NerfstudioParser: unsupported camera model PERSPECTIVE" on the exact
  // transforms.json Brush trains on. This constant is the whole reason
  // buildBrushDataset gained a `cameraModel` option.
  assertEquals(SPIRULA_CAMERA_MODEL, 'OPENCV')
})

test('findSpirulaPly picks the highest step checkpoint', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  for (const step of ['step-000002000.ckpt', 'step-000015000.ckpt', 'step-000009000.ckpt']) {
    await fs.mkdir(`${tmp}/${step}`, { recursive: true })
    await fs.writeFile(`${tmp}/${step}/splat.ply`, 'ply\n')
  }
  // A checkpoint dir whose splat.ply never landed must not win despite the
  // higher step — that is the "trained but nothing landed" case, and silently
  // selecting it would hide it.
  await fs.mkdir(`${tmp}/step-000030000.ckpt`, { recursive: true })
  // Not a checkpoint at all.
  await fs.mkdir(`${tmp}/eval`, { recursive: true })

  const found = await findSpirulaPly(tmp)
  assertEquals(found?.step, 15000)
  assertEquals(found?.path, `${tmp}/step-000015000.ckpt/splat.ply`)
  assertEquals(await findSpirulaPly(`${tmp}/nope`), null)
  await fs.rm(tmp, { recursive: true })
})

test('runSpirulaTrain returns a skipped result when the binary is missing', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const sessionDir = `${tmp}/sess-test-abcd`
  await fs.mkdir(sessionDir, { recursive: true })
  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/out.splat.ply`,
    spirulaBin: '/this/binary/definitely/does/not/exist',
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('Spirula binary not found'))
  // The remediation must name the download, never a build: this repo may only
  // invoke a prebuilt GPL binary out-of-process (see spirula_train.ts header).
  assert(result.manifest.remediation?.includes('releases'))
  assert(!/cargo|build from source/i.test(result.manifest.remediation ?? ''))
  const written = JSON.parse(await fs.readFile(`${tmp}/out.splat-train.manifest.json`, 'utf8'))
  assertEquals(written.status, 'skipped')
  assertEquals(written.tool, 'spirula')
  await fs.rm(tmp, { recursive: true })
})

test('runSpirulaTrain rejects an invalid session dir without spawning', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const result = await runSpirulaTrain({
    sessionDir: '/etc',
    outputPlyPath: `${tmp}/out.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: () => {
      throw new Error('must not spawn for an invalid session dir')
    },
  })
  assertEquals(result.status, 'error')
  assertEquals(result.exitCode, 2)
  assert(result.manifest.error?.includes('invalid session directory'))
  await fs.rm(tmp, { recursive: true })
})

/**
 * Minimal one-keyframe session: a 2x2 baseline JPEG plus a record the capture
 * posed, or, given `colmapCloud`, one that COLMAP posed, leaving that cloud.
 */
async function writeTinySession(sessionDir: string, colmapCloud?: Uint8Array): Promise<void> {
  await fs.mkdir(sessionDir, { recursive: true })
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
  await fs.writeFile(`${sessionDir}/kf-00000.jpg`, jpeg)
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, JSON.stringify({
      index: 0,
      file: 'kf-00000.jpg',
      ...(colmapCloud ? {} : { pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }),
      intrinsics: { width: 2, height: 2, fovYDeg: 55 },
    }) + '\n')
  if (!colmapCloud) return
  await fs.writeFile(`${sessionDir}/colmap.point-cloud.ply`, colmapCloud)
  await fs.writeFile(`${sessionDir}/colmap.poses.json`, JSON.stringify({
      seedSha256: createHash('sha256').update(colmapCloud).digest('hex'),
      frames: [{ file: 'kf-00000.jpg', cameraToWorld: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] }],
    }))
}

test('runSpirulaTrain lands the PLY + writes an ok manifest via an injected spawn', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const sessionDir = `${tmp}/sess-test-wxyz`
  await writeTinySession(sessionDir)

  const outputPlyPath = join(tmp, 'scan.splat.ply') // as stagedTrain (splat_candidate.ts) gives it
  let seenDataset = ''
  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath,
    spirulaBin: process.execPath, // exists + executable so the guard passes
    provenance: { sessionId: 'sess-test-wxyz', scanId: 'scan-1' },
    // Fake the run: write a tiny valid 3DGS PLY into a checkpoint dir, exactly
    // where the real binary puts it.
    _spawn: async (_bin, args) => {
      seenDataset = args[args.indexOf('--data') + 1]
      const prefix = args[args.indexOf('--output-dir-prefix') + 1]
      const ckpt = `${prefix}/run/step-000015000.ckpt`
      await fs.mkdir(ckpt, { recursive: true })
      await fs.writeFile(`${ckpt}/splat.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nend_header\n')
      return { code: 0, stderr: '' }
    },
  })

  assertEquals(result.status, 'ok')
  assertEquals(result.gaussianCount, 3)
  assertEquals(result.plyPath, outputPlyPath)
  assertEquals(new TextDecoder().decode((await readBytes(outputPlyPath)).subarray(0, 3)), 'ply')

  // Its own dataset dir, so a Brush run on the same session is not clobbered:
  // the two backends disagree about camera_model and share nothing else.
  assertEquals(seenDataset, resolve(sessionDir, 'spirula-dataset'))
  const transforms = JSON.parse(await fs.readFile(`${sessionDir}/spirula-dataset/transforms.json`, 'utf8'))
  assertEquals(transforms.camera_model, 'OPENCV')

  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-train.manifest.json`, 'utf8'))
  assertEquals(manifest.tool, 'spirula')
  assertEquals(manifest.status, 'ok')
  assertEquals(manifest.plyPath, 'scan.splat.ply', 'the name of the file, not its folder on this server')
  assertEquals(manifest.gaussianCount, 3)
  assertEquals(manifest.frameCount, 1)
  assertEquals(manifest.poseFrame, 'capture')
  assertEquals(manifest.sessionId, 'sess-test-wxyz')
  assert(typeof manifest.timing?.elapsedMs === 'number')
  await fs.rm(tmp, { recursive: true })
})

test('runSpirulaTrain keeps the stderr tail on a non-zero exit', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const sessionDir = `${tmp}/sess-test-fail`
  await writeTinySession(sessionDir)

  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: () =>
      Promise.resolve({
        code: 1,
        stderr: 'error: NerfstudioParser: unsupported camera model PERSPECTIVE',
        stdout: 'Devices:\n  * [1] NVIDIA GeForce RTX 4080',
      }),
  })

  assertEquals(result.status, 'error')
  assertEquals(result.exitCode, 1)
  // A bare "spirula exited 1" is the end of the trail for anyone reading the
  // manifest later — the diagnosis has to be IN it, same as splat_train.ts.
  assert(result.manifest.error?.includes('unsupported camera model'))
  assert(result.manifest.remediation?.includes('--data-format nerfstudio'))
  await fs.rm(tmp, { recursive: true })
})

test('runSpirulaTrain falls back to stdout when a failure left stderr empty', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const sessionDir = `${tmp}/sess-test-quiet`
  await writeTinySession(sessionDir)

  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    // Spirula's progress and its device list go to stdout; only the diagnosis
    // goes to stderr. When a run dies without writing one, stdout is all the
    // evidence there is, and dropping it leaves the manifest saying nothing.
    _spawn: () => Promise.resolve({ code: 101, stderr: '   ', stdout: 'out of device memory while densifying' }),
  })

  assertEquals(result.status, 'error')
  assert(result.manifest.error?.includes('out of device memory'))
  await fs.rm(tmp, { recursive: true })
})

test('runSpirulaTrain reports an ok-but-empty run rather than a false success', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-test-' })
  const sessionDir = `${tmp}/sess-test-empty`
  await writeTinySession(sessionDir)

  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: () => Promise.resolve({ code: 0, stderr: '' }),
  })

  assertEquals(result.status, 'error')
  assert(result.manifest.error?.includes('produced no splat PLY'))
  await fs.rm(tmp, { recursive: true })
})

// ─── The splat's own quality verdict, identical in shape to Brush's ───────────

/** A minimal binary xyz PLY — the same helper splat_train.test.ts uses. */
function xyzPly(rows: number[][]): Uint8Array {
  const header = new TextEncoder().encode(
    'ply\nformat binary_little_endian 1.0\n' +
      `element vertex ${rows.length}\n` +
      'property float x\nproperty float y\nproperty float z\nend_header\n',
  )
  const body = new Uint8Array(rows.length * 12)
  const view = new DataView(body.buffer)
  rows.forEach((r, i) => {
    view.setFloat32(i * 12, r[0], true)
    view.setFloat32(i * 12 + 4, r[1], true)
    view.setFloat32(i * 12 + 8, r[2], true)
  })
  const out = new Uint8Array(header.length + body.length)
  out.set(header)
  out.set(body, header.length)
  return out
}

/** Write `rows` where the real binary puts its checkpoint. */
function spawnWriting(rows: number[][]) {
  return async (_bin: string, args: string[]) => {
    const prefix = args[args.indexOf('--output-dir-prefix') + 1]
    const ckpt = `${prefix}/run/step-000015000.ckpt`
    await fs.mkdir(ckpt, { recursive: true })
    await fs.writeFile(`${ckpt}/splat.ply`, xyzPly(rows))
    return { code: 0, stderr: '' }
  }
}

test('a zero-gaussian checkpoint is an error, exactly as it is for Brush', async () => {
  // The two backends must not disagree about what counts as success: a caller
  // reading <scan>.splat-train.manifest.json cannot be expected to know which
  // one wrote it.
  const tmp = await makeTempDir({ prefix: 'spirula-empty-' })
  const sessionDir = `${tmp}/sess-test-empty2`
  await writeTinySession(sessionDir)
  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: spawnWriting([]),
  })
  assertEquals(result.status, 'error')
  assertStringIncludes(result.manifest.error ?? '', '0 gaussians')
  assert(result.manifest.remediation)
  await fs.rm(tmp, { recursive: true })
})

test('an ok Spirula run carries a verdict under the SAME manifest key as Brush', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-quality-' })
  const sessionDir = `${tmp}/sess-test-quality`
  await writeTinySession(sessionDir, xyzPly([[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10], [10, 10, 10]]))
  const rows: number[][] = []
  for (let i = 0; i < 2000; i++) rows.push([(i % 11), ((i / 11 | 0) % 11), ((i / 121 | 0) % 11)])

  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: spawnWriting(rows),
  })
  assertEquals(result.status, 'ok')
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-train.manifest.json`, 'utf8'))
  assertEquals(manifest.tool, 'spirula')
  assertEquals(manifest.quality.degenerate, false)
  assertEquals(manifest.quality.status, 'ready')
  // `params.quality` is the --quality preset that was ASKED for; the top-level
  // one is the verdict on what came back. They are different questions.
  assertEquals(manifest.params.quality, 'medium')
  assertEquals(manifest.params.capMax, DEFAULT_MAX_SPLATS)
  await fs.rm(tmp, { recursive: true })
})

test('a sprawling Spirula splat is flagged with the same reason code', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-sprawl-' })
  const sessionDir = `${tmp}/sess-test-sprawl`
  await writeTinySession(sessionDir, xyzPly([[0, 0, 0], [1, 1, 1], [0, 1, 0], [1, 0, 1]]))
  const rows: number[][] = []
  for (let i = 0; i < 2000; i++) rows.push([(i % 200), ((i * 7) % 200), ((i * 13) % 200)])

  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: spawnWriting(rows),
  })
  assertEquals(result.status, 'ok')
  assertEquals(result.quality?.degenerate, true)
  assert(result.quality?.reasons.includes('sprawls-beyond-seed'))
  await fs.rm(tmp, { recursive: true })
})

// ─── 2026.11.27 and later: <run>.ply beside config.json, and run.json ────────
//
// From Spirula's docs at the v2026.11.27 tag (docs/ply-exports.md, docs/run-records.md); no binary of that build has
// run against this driver. The old finder knew only step-<n>.ckpt/splat.ply, so every run on that build ended in
// "produced no splat".

const TINY_PLY = 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nend_header\n'

test('findSpirulaPly reads the run-named layout first, then kept steps, then step folders', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-layout-' })
  try {
    await fs.mkdir(`${tmp}/step-000099000.ckpt`, { recursive: true })
    await fs.writeFile(`${tmp}/step-000099000.ckpt/splat.ply`, 'ply\n')
    for (const step of ['000005000', '000015000', '000010000']) await fs.writeFile(`${tmp}/run_step-${step}.ply`, 'ply\n')
    // A save still under its .tmp name is not published yet.
    await fs.writeFile(`${tmp}/run_step-000020000.ply.tmp`, 'ply\n')
    assertEquals(await findSpirulaPly(tmp), { path: `${tmp}/run_step-000015000.ply`, step: 15000 })
    await fs.writeFile(`${tmp}/run.ply`, 'ply\n')
    assertEquals(await findSpirulaPly(tmp), { path: `${tmp}/run.ply`, step: null })
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

test('readSpirulaRunRecord keeps the documented fields and refuses a record without a status', async () => {
  const tmp = await makeTempDir({ prefix: 'spirula-record-' })
  try {
    assertEquals(await readSpirulaRunRecord(tmp), null)
    await fs.writeFile(`${tmp}/run.json`, JSON.stringify({
      status: 'stopped', error: null, final_step: 9000, num_iterations: 15000, final_checkpoint: true,
      spirula_version: '2026.11.27 (59da73c)', num_splats: 'many',
    }))
    assertEquals(await readSpirulaRunRecord(tmp), {
      status: 'stopped', finalCheckpoint: true, finalStep: 9000, numIterations: 15000, spirulaVersion: '2026.11.27 (59da73c)',
    })
    await fs.writeFile(`${tmp}/run.json`, JSON.stringify({ final_checkpoint: true }))
    assertEquals(await readSpirulaRunRecord(tmp), null)
    await fs.writeFile(`${tmp}/run.json`, '{ half a file')
    assertEquals(await readSpirulaRunRecord(tmp), null)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

type SpawnResult = { code: number; stderr: string; stdout?: string; timeoutReason?: string | null }

/** A fake 2026.11.27 run: writes run.ply (unless `ply` is false) and run.json, then answers `result`. */
function spawnNewLayout(record: Record<string, unknown> | null, result: SpawnResult, ply = true) {
  return async (_bin: string, args: string[]): Promise<SpawnResult> => {
    const runDir = `${args[args.indexOf('--output-dir-prefix') + 1]}/run`
    await fs.mkdir(runDir, { recursive: true })
    await fs.writeFile(`${runDir}/config.json`, '{}')
    if (ply) await fs.writeFile(`${runDir}/run.ply`, TINY_PLY)
    if (record) await fs.writeFile(`${runDir}/run.json`, JSON.stringify(record))
    return result
  }
}

const COMPLETED = {
  status: 'completed', error: null, final_step: 15000, num_iterations: 15000, final_checkpoint: true,
  spirula_version: '2026.11.27 (59da73c)',
}

async function trainWith(spawn: ReturnType<typeof spawnNewLayout>, prepare?: (sessionDir: string) => Promise<void>) {
  const tmp = await makeTempDir({ prefix: 'spirula-new-layout-' })
  const sessionDir = `${tmp}/sess-test-layout`
  await writeTinySession(sessionDir)
  if (prepare) await prepare(sessionDir)
  const result = await runSpirulaTrain({
    sessionDir,
    outputPlyPath: `${tmp}/scan.splat.ply`,
    spirulaBin: process.execPath,
    _spawn: spawn,
  })
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-train.manifest.json`, 'utf8'))
  await fs.rm(tmp, { recursive: true, force: true })
  return { result, manifest }
}

test('a 2026.11.27 run lands run.ply, and the manifest keeps its run record', async () => {
  const { result, manifest } = await trainWith(spawnNewLayout(COMPLETED, { code: 0, stderr: '' }))
  assertEquals(result.status, 'ok')
  assertEquals(result.gaussianCount, 3)
  assertEquals(manifest.run, {
    status: 'completed', finalCheckpoint: true, finalStep: 15000, numIterations: 15000, spirulaVersion: '2026.11.27 (59da73c)',
  })
  assertEquals(manifest.exitWarning, undefined)
})

test('a run recorded complete is kept when Spirula then exits 134, with a warning', async () => {
  // Upstream issue #518: the 2026.11.27 macOS build aborts at process exit after its last save.
  const { result, manifest } = await trainWith(spawnNewLayout(COMPLETED, { code: 134, stderr: 'Abort trap: 6' }))
  assertEquals(result.status, 'ok')
  assertEquals(result.gaussianCount, 3)
  assertStringIncludes(manifest.exitWarning, 'spirula exited 134 after its run record marked the run completed')
})

test('a non-zero exit is still an error when the run record does not say completed', async () => {
  // Killed outright: run.json still says running.
  const { result, manifest } = await trainWith(spawnNewLayout(
    { ...COMPLETED, status: 'running', final_step: 4000, final_checkpoint: false },
    { code: 137, stderr: '', timeoutReason: 'ran past SPIRULA_TIMEOUT_MS' },
  ))
  assertEquals(result.status, 'error')
  assertStringIncludes(manifest.error, 'ran past SPIRULA_TIMEOUT_MS and was stopped')
  assertStringIncludes(manifest.error, 'its run record: running at step 4000 of 15000')
})

test('exit 0 with a run recorded as stopped or failed lands nothing', async () => {
  const stopped = await trainWith(spawnNewLayout({ ...COMPLETED, status: 'stopped', final_step: 9000 }, { code: 0, stderr: '' }))
  assertEquals(stopped.result.status, 'error')
  assertStringIncludes(stopped.manifest.error, 'did not complete: stopped at step 9000 of 15000')
  const failed = await trainWith(spawnNewLayout({ ...COMPLETED, status: 'failed', error: 'device lost' }, { code: 0, stderr: '' }))
  assertStringIncludes(failed.manifest.error, 'failed at step 15000 of 15000: device lost')
  const noFinal = await trainWith(spawnNewLayout({ ...COMPLETED, final_checkpoint: false }, { code: 0, stderr: '' }))
  assertEquals(noFinal.result.status, 'error')
  assertStringIncludes(noFinal.manifest.error, 'completed at step 15000 of 15000, without its final checkpoint')
})

test('a run never lands the splat an earlier run left in the run folder', async () => {
  const stale = async (sessionDir: string) => {
    const runDir = `${sessionDir}/spirula-dataset/spirula-out/run`
    await fs.mkdir(`${runDir}/step-000030000.ckpt`, { recursive: true })
    await fs.writeFile(`${runDir}/run.ply`, TINY_PLY)
    await fs.writeFile(`${runDir}/step-000030000.ckpt/splat.ply`, TINY_PLY)
    await fs.writeFile(`${runDir}/run.json`, JSON.stringify(COMPLETED))
  }
  // This run saved nothing: the earlier run's splat must not pass as its own.
  const { result, manifest } = await trainWith(spawnNewLayout(null, { code: 0, stderr: '' }, false), stale)
  assertEquals(result.status, 'error')
  assertStringIncludes(manifest.error, 'produced no splat PLY')
  assertEquals(manifest.run, undefined)
})
