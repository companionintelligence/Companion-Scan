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
import { buildSplatKitArgs, lastSplatKitEvent, runSplatKitTrain } from '../../../server/splat/splatkit_train.ts'

const SESSION = 'sess-00000000-0000-4000-8000-000000000001'

async function sessionFolder(): Promise<{ root: string, sessionDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'splatkit-'))
  const sessionDir = join(root, 'sessions', SESSION)
  await mkdir(sessionDir, { recursive: true })
  return { root, sessionDir }
}

/** A PLY header that says it holds `count` gaussians. */
const ply = (count: number) => `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\nproperty float x\nend_header\n`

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
