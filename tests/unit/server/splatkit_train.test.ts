/**
 * The SplatKit splat-train driver (server/splat/splatkit_train.ts), with the command stood in: the arguments it runs,
 * how it reads the command's JSON lines, and the manifest it leaves for a solve, a refusal, a Mac that cannot solve and a
 * failure; the held-out scores a run asks for, and the log it keeps beside the manifest.
 *
 * Run: node --test tests/unit/server/splatkit_train.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSplatKitArgs, lastSplatKitEvent, runSplatKitTrain, type SplatKitTrainResult } from '../../../server/splat/splatkit_train.ts'

const SESSION = 'sess-00000000-0000-4000-8000-000000000001'

async function sessionFolder(): Promise<{ root: string, sessionDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'splatkit-'))
  const sessionDir = join(root, 'sessions', SESSION)
  await mkdir(sessionDir, { recursive: true })
  return { root, sessionDir }
}

/** A PLY header that says it holds `count` gaussians. */
const ply = (count: number) => `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\nproperty float x\nend_header\n`

/**
 * A PLY header with the columns SplatKit's writer gives each gaussian, `restColumns` of them f_rest. The writer always
 * gives 45, zero-filled past the degree it trained at, so 45 is what a real solve leaves; the other counts stand in for
 * a writer that drops the padding.
 */
const gaussianPly = (count: number, restColumns: number) => {
  const names = [
    'x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2',
    ...Array.from({ length: restColumns }, (_, i) => `f_rest_${i}`),
    'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
  ]
  return `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\n${names.map((name) => `property float ${name}\n`).join('')}end_header\n`
}

/** Runs a solve whose command writes `plyText`, and returns the result with the manifest the run left beside the PLY. */
async function solveWriting(plyText: string): Promise<{ result: SplatKitTrainResult, onDisk: { params: Record<string, unknown> } }> {
  const { root, sessionDir } = await sessionFolder()
  try {
    const result = await runSplatKitTrain({
      sessionDir,
      outputPlyPath: join(root, 'scan.splat.ply'),
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async (_bin, args) => {
        const folder = args[args.indexOf('--out') + 1]!
        await mkdir(folder, { recursive: true })
        await writeFile(join(folder, 'splat.ply'), plyText)
        return { code: 0, stdout: '{"event":"done","gaussians":7,"frames":30}', stderr: '' }
      },
    })
    const onDisk = JSON.parse(await readFile(join(root, 'scan.splat-train.manifest.json'), 'utf8')) as { params: Record<string, unknown> }
    return { result, onDisk }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('the command is run on the session, into a folder of its own, at High, ending with the server', () => {
  assert.deepEqual(buildSplatKitArgs('/s', '/o', 'high'), ['--session', '/s', '--out', '/o', '--quality', 'high', '--exit-with-parent'])
})

test('holding frames out adds --holdout, and only when asked', () => {
  assert.deepEqual(buildSplatKitArgs('/s', '/o', 'high', 8), ['--session', '/s', '--out', '/o', '--quality', 'high', '--holdout', '8', '--exit-with-parent'])
  assert.deepEqual(buildSplatKitArgs('/s', '/o', 'standard', undefined), ['--session', '/s', '--out', '/o', '--quality', 'standard', '--exit-with-parent'])
})

test('the last done or error line is the verdict; progress and stray text are not', () => {
  const out = ['{"event":"progress","fraction":0.1}', 'noise', '{"event":"done","gaussians":3}', ''].join('\n')
  assert.deepEqual(lastSplatKitEvent(out), { event: 'done', gaussians: 3 })
  assert.equal(lastSplatKitEvent('{"event":"progress"}'), null)
})

test('a solve lands the PLY, says splatkit made it, and leaves no work folder', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const out = join(root, 'scan.splat.ply')
    const result = await runSplatKitTrain({
      sessionDir,
      outputPlyPath: out,
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async (_bin, args) => {
        const folder = args[args.indexOf('--out') + 1]!
        await mkdir(folder, { recursive: true })
        await writeFile(join(folder, 'splat.ply'), ply(42))
        return { code: 0, stdout: '{"event":"done","gaussians":42,"frames":30}', stderr: '' }
      },
    })
    assert.equal(result.status, 'ok')
    assert.equal(result.gaussianCount, 42)
    assert.equal((await readFile(out, 'utf8')).startsWith('ply'), true)
    const manifest = JSON.parse(await readFile(join(root, 'scan.splat-train.manifest.json'), 'utf8'))
    assert.equal(manifest.tool, 'splatkit')
    assert.equal(manifest.status, 'ok')
    assert.equal(manifest.frameCount, 30)
    assert.equal(manifest.poseFrame, 'capture')
    assert.deepEqual((await readdir(sessionDir)).filter((name) => name.startsWith('splatkit-out')), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the manifest records the SH degree the PLY holds: 3 for what SplatKit writes, whatever degree it trained at', async () => {
  const { result, onDisk } = await solveWriting(gaussianPly(7, 45))
  assert.equal(result.status, 'ok')
  assert.equal(result.manifest.params.shDegree, 3)
  assert.equal(onDisk.params['shDegree'], 3)
  // What was recorded before stays.
  assert.equal(onDisk.params['quality'], 'high')
  assert.equal(onDisk.params['splatkitBin'], '/nonexistent/scan-splat-solve')
})

test('a PLY with fewer f_rest columns records the degree it has, so the editor\'s size estimate follows the file', async () => {
  for (const [restColumns, degree] of [[24, 2], [9, 1], [0, 0]] as const) {
    const { onDisk } = await solveWriting(gaussianPly(7, restColumns))
    assert.equal(onDisk.params['shDegree'], degree, `${restColumns} f_rest columns`)
  }
})

test('a header that does not say what it holds leaves the degree out rather than guessing one', async () => {
  const { result, onDisk } = await solveWriting(ply(42))
  assert.equal(result.status, 'ok')
  assert.equal('shDegree' in result.manifest.params, false)
  assert.equal('shDegree' in onDisk.params, false)
  // The count at least is read, as before.
  assert.equal(result.gaussianCount, 42)
})

test('a refusal keeps the command\'s own words, and its folder for the log', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const result = await runSplatKitTrain({
      sessionDir,
      outputPlyPath: join(root, 'scan.splat.ply'),
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async (_bin, args) => {
        await mkdir(args[args.indexOf('--out') + 1]!, { recursive: true })
        return { code: 2, stdout: '{"event":"error","code":"capture-refused","message":"Only 3 usable frames, and at least 12 are needed."}', stderr: '' }
      },
    })
    assert.equal(result.status, 'error')
    assert.match(result.manifest.error ?? '', /Only 3 usable frames/)
    assert.match(result.manifest.remediation ?? '', /solve\.log/)
    assert.equal((await readdir(sessionDir)).filter((name) => name.startsWith('splatkit-out')).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a machine without the command skips, with how to build it', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const result = await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve' })
    assert.equal(result.status, 'skipped')
    assert.match(result.manifest.remediation ?? '', /build-splat-solver\.mjs/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** What `scan-splat-solve --holdout 8` prints, cut to the lines that carry the split. */
const SOLVE_LOG = [
  'CapturedScene: 60 frames @ 480x360, 0 sparse points',
  '[eval-holdout] every 8: 8 held-out / 52 training views',
  '[eval-holdout] held-out views:',
  'eval mean PSNR=27.308 dB, SSIM=0.9151 | color-corrected PSNR=27.279 dB, SSIM=0.9144 | ΔPSNR=-0.029 dB over 8 views',
  '=== done in 196 s: 42 gaussians ===',
].join('\n')

const DONE_WITH_SCORES = JSON.stringify({
  event: 'done',
  gaussians: 42,
  frames: 60,
  holdout: { heldOut: { psnr: 27.308, ssim: 0.9151 }, training: { psnr: 28.936, ssim: 0.9432 } },
})

/** A stand-in command that solves: it makes its output folder, writes a PLY and (when given) a solve.log, and says what `stdout` says. */
function solvingCommand(stdout: string, solveLog?: string) {
  const seen: string[][] = []
  const spawn = async (_bin: string, args: string[]) => {
    seen.push(args)
    const folder = args[args.indexOf('--out') + 1]!
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'splat.ply'), ply(42))
    if (solveLog !== undefined) await writeFile(join(folder, 'solve.log'), solveLog)
    return { code: 0, stdout, stderr: 'stderr text' }
  }
  return { spawn, seen }
}

async function manifestIn(root: string) {
  return JSON.parse(await readFile(join(root, 'scan.splat-train.manifest.json'), 'utf8'))
}

test('a run asked to hold frames out passes --holdout 8 and records the scores, with the run\'s log kept beside the manifest', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn, seen } = solvingCommand(DONE_WITH_SCORES, SOLVE_LOG)
    const result = await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', evalHoldout: true, _spawn: spawn })
    assert.equal(result.status, 'ok')
    assert.deepEqual(seen[0]!.slice(seen[0]!.indexOf('--holdout'), seen[0]!.indexOf('--holdout') + 2), ['--holdout', '8'])
    const manifest = await manifestIn(root)
    assert.equal(manifest.status, 'ok')
    assert.equal(manifest.holdoutError, undefined, 'one or the other')
    assert.deepEqual(manifest.holdout, {
      every: 8,
      heldOutFrames: 8,
      trainingFrames: 52,
      psnr: 27.31,
      ssim: 0.915,
      lpips: null,
      training: { psnr: 28.94, ssim: 0.943 },
      missing: ['lpips'],
      computedBy: 'trainer',
      colourCorrected: false,
      trainerVersion: null,
    })
    // The log is the command's own solve.log, beside the manifest, and the manifest names it.
    assert.equal(manifest.solveLog, 'scan.splat-train.log')
    assert.equal(await readFile(join(root, 'scan.splat-train.log'), 'utf8'), SOLVE_LOG + '\n')
    assert.deepEqual((await readdir(sessionDir)).filter((name) => name.startsWith('splatkit-out')), [], 'and the work folder still goes')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a run that was not asked has the arguments and the manifest it always had, plus the kept log', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn, seen } = solvingCommand('{"event":"done","gaussians":42,"frames":30}', SOLVE_LOG)
    const result = await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', _spawn: spawn })
    assert.equal(result.status, 'ok')
    assert.equal(seen[0]!.includes('--holdout'), false)
    const manifest = await manifestIn(root)
    assert.equal('holdout' in manifest, false)
    assert.equal('holdoutError' in manifest, false)
    assert.equal('refinedPoses' in manifest, false)
    assert.equal(manifest.solveLog, 'scan.splat-train.log')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('asked to hold frames out, a command that printed no scores leaves the splat ok and says why it has none', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn } = solvingCommand('{"event":"done","gaussians":42,"frames":30}', SOLVE_LOG)
    const result = await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', evalHoldout: true, _spawn: spawn })
    assert.equal(result.status, 'ok', 'the training worked')
    const manifest = await manifestIn(root)
    assert.equal('holdout' in manifest, false)
    assert.match(manifest.holdoutError, /finished without held-out scores/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('without a solve.log the kept log is what the command printed to stderr', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn } = solvingCommand('{"event":"done","gaussians":42,"frames":30}')
    await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', _spawn: spawn })
    assert.equal(await readFile(join(root, 'scan.splat-train.log'), 'utf8'), 'stderr text\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a log too long to keep is kept from its end, and says so', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const long = 'early line\n' + 'x'.repeat(1_100_000) + '\nlast line'
    const { spawn } = solvingCommand('{"event":"done","gaussians":42,"frames":30}', long)
    await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', _spawn: spawn })
    const kept = await readFile(join(root, 'scan.splat-train.log'), 'utf8')
    assert.match(kept, /^\[the first \d+ characters of this log were cut\]\n/)
    assert.equal(kept.includes('early line'), false)
    assert.equal(kept.endsWith('\nlast line\n'), true)
    assert.ok(kept.length < 1_000_200)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('refined poses asked for: the manifest says the command did not use them, in words the job result can finish with a full stop', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn } = solvingCommand('{"event":"done","gaussians":42,"frames":30}', SOLVE_LOG)
    await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', useRefinedPoses: true, _spawn: spawn })
    const manifest = await manifestIn(root)
    assert.equal(manifest.refinedPoses.used, false)
    assert.equal(manifest.refinedPoses.frames, 0)
    assert.match(manifest.refinedPoses.reason, /recorded at capture/)
    assert.equal(manifest.refinedPoses.reason.endsWith('.'), false, 'server/main.ts adds the full stop')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a Mac that cannot solve (exit 3) is a skip with the command\'s words and the fix, not a failed capture', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const result = await runSplatKitTrain({
      sessionDir,
      outputPlyPath: join(root, 'scan.splat.ply'),
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async () => ({
        code: 3,
        stdout: '{"event":"error","code":"unsupported-device","message":"Solving a splat needs a Mac with Apple silicon."}',
        stderr: '',
      }),
    })
    assert.equal(result.status, 'skipped')
    assert.equal(result.manifest.error, undefined)
    assert.match(result.manifest.skippedReason ?? '', /cannot solve on this machine: Solving a splat needs a Mac with Apple silicon\./)
    assert.match(result.manifest.remediation ?? '', /build-splat-solver\.mjs/)
    assert.match(result.manifest.remediation ?? '', /SPLAT_BACKEND=brush/)
    assert.equal((await manifestIn(root)).status, 'skipped')
    assert.deepEqual((await readdir(sessionDir)).filter((name) => name.startsWith('splatkit-out')), [], 'it made no folder to keep')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('exit 3 with nothing on stdout is still a skip', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const result = await runSplatKitTrain({
      sessionDir,
      outputPlyPath: join(root, 'scan.splat.ply'),
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async () => ({ code: 3, stdout: '', stderr: '' }),
    })
    assert.equal(result.status, 'skipped')
    assert.equal(result.manifest.skippedReason, 'scan-splat-solve cannot solve on this machine')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a log from an earlier run is not left beside the manifest of one that skipped or failed', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const logPath = join(root, 'scan.splat-train.log')
    await writeFile(logPath, 'the earlier run\'s log')
    await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve' })
    await assert.rejects(readFile(logPath, 'utf8'), { code: 'ENOENT' })
    await writeFile(logPath, 'the earlier run\'s log')
    await runSplatKitTrain({
      sessionDir,
      outputPlyPath: join(root, 'scan.splat.ply'),
      splatkitBin: '/nonexistent/scan-splat-solve',
      _spawn: async () => ({ code: 1, stdout: '{"event":"error","code":"solve-failed","message":"The splat could not be saved."}', stderr: '' }),
    })
    await assert.rejects(readFile(logPath, 'utf8'), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the background splats the solve reports are recorded, so splat-finish\'s clean-up can leave them alone', async () => {
  const { root, sessionDir } = await sessionFolder()
  try {
    const { spawn } = solvingCommand(JSON.stringify({ event: 'done', gaussians: 42, frames: 60, background: 12 }))
    await runSplatKitTrain({ sessionDir, outputPlyPath: join(root, 'scan.splat.ply'), splatkitBin: '/nonexistent/scan-splat-solve', _spawn: spawn })
    assert.equal((await manifestIn(root)).backgroundCount, 12)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
