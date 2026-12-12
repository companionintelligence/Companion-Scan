/**
 * server unit tests for the splat-detect driver surface. The real splat_analyzer
 * pipeline is a ROCm/torch GPU job that can't run in CI, so — like
 * splat_train.test.ts — these cover only the TS side: CLI arg assembly,
 * interactions.json object counting, the "python/dir missing → skipped
 * manifest" fallback, and the ok/error contracts via an injected spawn seam.
 */
import { assertEquals } from './assert.ts'
import { assert } from './assert.ts'
import { assertStringIncludes } from './assert.ts'

import {
  buildDetectArgs,
  countInteractions,
  isValidSessionDir,
  resolveParams,
  runSplatDetect,
} from '../../../server/splat/splat_detect.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'
import { reportingInterpreter } from './fake_worker.ts'

test('isValidSessionDir accepts canonical session ids, rejects traversal', () => {
  assert(isValidSessionDir('/tmp/scans/sessions/sess-12345-abcde'))
  assert(!isValidSessionDir('/etc/passwd'))
  assert(!isValidSessionDir('../../etc'))
})

test('isValidSessionDir rejects the retired client-minted shape', () => {
  // 07-scan-identity/0002 cut SESSION_ID_RE over to sess-* only, everywhere —
  // session-* named a directory the server never created. This file used to
  // carry its own, wider copy of the regex that still accepted it.
  assert(!isValidSessionDir('./scans/sessions/session-19710101-test'))
})

test('resolveParams honours explicit overrides over env defaults', () => {
  const p = resolveParams({
    outputInteractionsPath: '/x/a.interactions.json',
    python: '/opt/py',
    detectDir: '/opt/splat_analyzer',
    prompt: 'chair, sofa',
    hipVisibleDevices: '0',
    pointSplatSize: '9',
  })
  assertEquals(p.python, '/opt/py')
  assertEquals(p.detectDir, '/opt/splat_analyzer')
  assertEquals(p.prompt, 'chair, sofa')
  assertEquals(p.hipVisibleDevices, '0')
  assertEquals(p.pointSplatSize, '9')
  assertEquals(p.quality, 'medium') // default when neither option nor env sets it
  assertEquals(p.renderer, 'point')
})

test('buildDetectArgs assembles the run_local.py CLI in a stable order', () => {
  const params = resolveParams({ outputInteractionsPath: '/x/a.interactions.json', prompt: 'chair, table' })
  const args = buildDetectArgs('/opt/sa/run_local.py', '/data/scene.splat.ply', '/tmp/job', params)
  // Default quality is 'medium'; clustering knobs are unset → not passed.
  assertEquals(args, [
    '/opt/sa/run_local.py',
    '--ply', '/data/scene.splat.ply',
    '--prompt', 'chair, table',
    '--quality', 'medium',
    '--renderer', 'point',
    '--job_dir', '/tmp/job',
  ])
})

test('buildDetectArgs appends clustering knobs only when set', () => {
  const params = resolveParams({
    outputInteractionsPath: '/x/a.interactions.json',
    prompt: 'sofa',
    quality: 'high',
    scoreThreshold: '0.08',
    minVotes: '3',
    minPeakScore: '0.3',
  })
  const args = buildDetectArgs('/opt/sa/run_local.py', '/data/s.ply', '/tmp/j', params)
  assert(args[args.indexOf('--quality') + 1] === 'high')
  assert(args[args.indexOf('--score_threshold') + 1] === '0.08')
  assert(args[args.indexOf('--min_votes') + 1] === '3')
  assert(args[args.indexOf('--min_peak_score') + 1] === '0.3')
})

test('resolveParams honours env tuning defaults', () => {
  const prev = {
    q: process.env.SPLAT_DETECT_QUALITY,
    v: process.env.SPLAT_DETECT_MIN_VOTES,
  }
  try {
    process.env.SPLAT_DETECT_QUALITY = 'low'
    process.env.SPLAT_DETECT_MIN_VOTES = '2'
    const p = resolveParams({ outputInteractionsPath: '/x/a.json' })
    assertEquals(p.quality, 'low')
    assertEquals(p.minVotes, '2')
    // explicit option still wins over env
    const p2 = resolveParams({ outputInteractionsPath: '/x/a.json', quality: 'high', minVotes: '5' })
    assertEquals(p2.quality, 'high')
    assertEquals(p2.minVotes, '5')
  } finally {
    prev.q == null ? (delete process.env.SPLAT_DETECT_QUALITY) : (process.env.SPLAT_DETECT_QUALITY = prev.q)
    prev.v == null ? (delete process.env.SPLAT_DETECT_MIN_VOTES) : (process.env.SPLAT_DETECT_MIN_VOTES = prev.v)
  }
})

test('countInteractions parses array, {objects}, and {interactions} shapes', () => {
  assertEquals(countInteractions('[{"a":1},{"b":2},{"c":3}]'), 3)
  assertEquals(countInteractions('{"objects":[{"label":"chair"},{"label":"table"}]}'), 2)
  assertEquals(countInteractions('{"interactions":[{"x":1}]}'), 1)
  assertEquals(countInteractions('not json'), null)
  assertEquals(countInteractions('{"scene":"x"}'), null)
})

test('runSplatDetect returns a skipped result when the python venv is missing', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const result = await runSplatDetect({
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: '/this/python/definitely/does/not/exist',
    detectDir: tmp, // dir exists but python guard fires first
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('python not found'))
  assert(typeof result.manifest.remediation === 'string')
  const written = JSON.parse(await fs.readFile(`${tmp}/scan.splat-detect.manifest.json`, 'utf8'))
  assertEquals(written.status, 'skipped')
  assertEquals(written.tool, 'splat-analyzer')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect skips when run_local.py is absent even if python exists', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const result = await runSplatDetect({
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath, // exists + executable
    detectDir: `${tmp}/no-such-analyzer`, // run_local.py won't be found
    splatPlyPath: `${tmp}/scan.splat.ply`,
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('run_local.py not found'))
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect skips when there is no input ply (no splat, no cloud)', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  // Analyzer dir with a run_local.py stub so the earlier guards pass.
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const sessionDir = `${tmp}/sess-detect-abcd`
  await fs.mkdir(sessionDir, { recursive: true }) // no point-cloud.ply inside

  const result = await runSplatDetect({
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    sessionDir,
    splatPlyPath: `${tmp}/does-not-exist.splat.ply`,
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('no splat'))
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect lands interactions.json + writes an ok manifest via injected spawn', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const splatPlyPath = `${tmp}/scan.splat.ply`
  await fs.writeFile(splatPlyPath, 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nend_header\n')

  const outputInteractionsPath = `${tmp}/scan.interactions.json`
  const result = await runSplatDetect({
    splatPlyPath,
    outputInteractionsPath,
    python: process.execPath,
    detectDir,
    prompt: 'chair, table',
    provenance: { sessionId: 'sess-detect-wxyz', scanId: 'scan-1' },
    // Fake the analyzer run: write interactions.json into the job_dir.
    _spawn: async (_bin, args) => {
      const jobDir = args[args.indexOf('--job_dir') + 1]
      await fs.writeFile(`${jobDir}/interactions.json`, JSON.stringify({ objects: [{ label: 'chair' }, { label: 'table' }] }))
      return { code: 0, stderr: '' }
    },
  })

  assertEquals(result.status, 'ok')
  assertEquals(result.objectCount, 2)
  assertEquals(result.interactionsPath, outputInteractionsPath)
  const landed = JSON.parse(await fs.readFile(outputInteractionsPath, 'utf8'))
  assertEquals(landed.objects.length, 2)
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-detect.manifest.json`, 'utf8'))
  assertEquals(manifest.status, 'ok')
  assertEquals(manifest.objectCount, 2)
  assertEquals(manifest.prompt, 'chair, table')
  // Whose frame the boxes are in, which decides what may move them.
  assertEquals(manifest.input, 'splat')
  assertEquals(manifest.scanId, 'scan-1')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect converts a session point cloud when no trained splat exists', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const sessionDir = `${tmp}/sess-detect-cloud`
  await fs.mkdir(sessionDir, { recursive: true })
  await fs.writeFile(`${sessionDir}/lingbot-map.point-cloud.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n')

  let sawConvert = false
  const result = await runSplatDetect({
    sessionDir,
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    // First spawn = pointcloud_to_gs (writes the converted ply); second = detect.
    _spawn: async (_bin, args) => {
      if (args[0].endsWith('pointcloud_to_gs.py')) {
        sawConvert = true
        await fs.writeFile(args[2], 'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n')
        return { code: 0, stderr: '' }
      }
      const jobDir = args[args.indexOf('--job_dir') + 1]
      await fs.writeFile(`${jobDir}/interactions.json`, JSON.stringify([{ label: 'sofa' }]))
      return { code: 0, stderr: '' }
    },
  })

  assert(sawConvert, 'expected the driver to convert the point cloud first')
  assertEquals(result.status, 'ok')
  assertEquals(result.manifest.input, 'lingbot-point-cloud')
  assertEquals(result.objectCount, 1)
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect surfaces an analyzer failure as an error manifest with the stderr tail', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const splatPlyPath = `${tmp}/scan.splat.ply`
  await fs.writeFile(splatPlyPath, 'ply\n')

  const result = await runSplatDetect({
    splatPlyPath,
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    _spawn: async () => ({ code: 1, stderr: 'Traceback: RuntimeError: HIP out of memory' }),
  })
  assertEquals(result.status, 'error')
  assertEquals(result.exitCode, 1)
  assertStringIncludes(result.log ?? '', 'HIP out of memory')
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-detect.manifest.json`, 'utf8'))
  assertEquals(manifest.status, 'error')
  assertStringIncludes(manifest.error, 'splat-analyzer exited 1')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect starts the analyzer under server/exit_with_parent.ts, which leads its process group', { skip: process.platform === 'win32' }, async () => {
  // So a kill at its deadline takes what it started too, the server stops it when the server stops, and the supervisor
  // stops it when the server is killed outright, since splat_analyzer does not watch its stdin as this repo's workers do
  // (server/subprocess.ts; that stop is tests/unit/server/process_groups.test.ts).
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  try {
    const detectDir = `${tmp}/analyzer`
    await fs.mkdir(detectDir, { recursive: true })
    await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
    const splatPlyPath = `${tmp}/scan.splat.ply`
    await fs.writeFile(splatPlyPath, 'ply\n')
    const python = await reportingInterpreter(tmp)

    const result = await runSplatDetect({ splatPlyPath, outputInteractionsPath: `${tmp}/scan.interactions.json`, python: python.bin, detectDir })
    assertEquals(result.status, 'error', 'the stand-in exits 1')
    const started = await python.report()
    assertEquals(started.pgid, started.ppid, 'the analyzer\'s parent leads its process group')
    assertStringIncludes(started.parent, `server/exit_with_parent.ts splat-detect ${python.bin} ${detectDir}/run_local.py --ply`)
    assertEquals(started.stdin, 'other', 'the analyzer is given no pipe: its parent watches that')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runSplatDetect errors when the analyzer produced no interactions.json', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const splatPlyPath = `${tmp}/scan.splat.ply`
  await fs.writeFile(splatPlyPath, 'ply\n')

  const result = await runSplatDetect({
    splatPlyPath,
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    _spawn: async () => ({ code: 0, stderr: '' }), // exits clean but writes nothing
  })
  assertEquals(result.status, 'error')
  assertStringIncludes(result.manifest.error ?? '', 'no interactions.json')
  await fs.rm(tmp, { recursive: true })
})

/** A session with a LingBot cloud and a manifest carrying the given quality verdict. */
async function lingBotSession(tmp: string, quality: Record<string, unknown> | null): Promise<string> {
  const sessionDir = `${tmp}/sess-detect-verdict`
  await fs.mkdir(sessionDir, { recursive: true })
  await fs.writeFile(`${sessionDir}/lingbot-map.point-cloud.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n')
  await fs.writeFile(`${sessionDir}/lingbot-map.manifest.json`, JSON.stringify({ schemaVersion: 1, tool: 'lingbot-map', status: quality?.degenerate ? 'error' : 'ok', quality }))
  return sessionDir
}

test('runSplatDetect skips, and does not convert, a LingBot cloud judged degenerate', async () => {
  // Without the verdict check this run would convert the cloud and detect on it.
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const sessionDir = await lingBotSession(tmp, { degenerate: true, status: 'needs-rescan', reasons: ['collapsed-extent'] })

  let spawns = 0
  const result = await runSplatDetect({
    sessionDir,
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    _spawn: async () => {
      spawns++
      return { code: 0, stderr: '' }
    },
  })

  assertEquals(spawns, 0, 'no converter or analyzer run for a degenerate cloud')
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assertStringIncludes(result.manifest.skippedReason ?? '', 'lingbot-map verdict')
  assertStringIncludes(result.manifest.skippedReason ?? '', 'degenerate')
  assert(typeof result.manifest.remediation === 'string' && result.manifest.remediation.length > 0)
  assertEquals(result.interactionsPath, undefined)
  const written = JSON.parse(await fs.readFile(`${tmp}/scan.splat-detect.manifest.json`, 'utf8'))
  assertEquals(written.status, 'skipped')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatDetect still converts a LingBot cloud whose verdict is not degenerate', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-detect-test-' })
  const detectDir = `${tmp}/analyzer`
  await fs.mkdir(detectDir, { recursive: true })
  await fs.writeFile(`${detectDir}/run_local.py`, '# stub')
  const sessionDir = await lingBotSession(tmp, { degenerate: false, status: 'ready', reasons: [] })

  let sawConvert = false
  const result = await runSplatDetect({
    sessionDir,
    outputInteractionsPath: `${tmp}/scan.interactions.json`,
    python: process.execPath,
    detectDir,
    _spawn: async (_bin, args) => {
      if (args[0].endsWith('pointcloud_to_gs.py')) {
        sawConvert = true
        await fs.writeFile(args[2], 'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n')
        return { code: 0, stderr: '' }
      }
      const jobDir = args[args.indexOf('--job_dir') + 1]
      await fs.writeFile(`${jobDir}/interactions.json`, JSON.stringify([{ label: 'table' }]))
      return { code: 0, stderr: '' }
    },
  })

  assert(sawConvert, 'a healthy LingBot cloud is still converted')
  assertEquals(result.status, 'ok')
  assertEquals(result.objectCount, 1)
  await fs.rm(tmp, { recursive: true })
})
