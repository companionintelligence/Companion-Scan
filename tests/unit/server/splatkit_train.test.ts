/**
 * The SplatKit splat-train driver (server/splat/splatkit_train.ts), with the command stood in: the arguments it runs,
 * how it reads the command's JSON lines, and the manifest it leaves for a solve, a refusal and a failure.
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
        return { code: 4, stdout: '{"event":"error","code":"too-few-frames","message":"Only 3 usable frames, and at least 12 are needed."}', stderr: '' }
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
