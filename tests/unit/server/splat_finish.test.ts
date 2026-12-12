/**
 * server unit tests for the splat-finish driver surface. The real
 * @playcanvas/splat-transform CLI runs fine on CPU, but these tests — like
 * splat_train.test.ts / splat_detect.test.ts — cover only the TS side through
 * the `_spawn` seam: validation gates, CLI arg assembly, the skip/error
 * manifest contract, and output size accounting. The real CLI is exercised by
 * the box-side smoke (docs/pipelines/splat-toolbox.md — Finish).
 */
import { assertEquals } from './assert.ts'
import { assert } from './assert.ts'
import { assertStringIncludes } from './assert.ts'

import {
  buildCompressedArgs,
  buildSogArgs,
  firstGpuAdapter,
  resolveParams,
  runSplatFinish,
  SOG_CPU_MAX_SPLATS,
  type SplatFinishRunOptions,
} from '../../../server/splat/splat_finish.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'

/** Minimal INRIA-style PLY header (42 gaussians) for the input fixture. */
const INPUT_PLY = new TextEncoder().encode(
  'ply\nformat binary_little_endian 1.0\nelement vertex 42\nproperty float x\nend_header\n' +
    'BODYBYTES-PADDING-SO-SIZES-DIFFER-FROM-OUTPUTS',
)

async function makeInput(tmp: string): Promise<string> {
  const path = `${tmp}/scan.splat.ply`
  await fs.writeFile(path, INPUT_PLY)
  return path
}

test('resolveParams honours explicit overrides over env defaults', () => {
  const p = resolveParams({
    splatPlyPath: '/x/a.splat.ply',
    outputSogPath: '/x/a.sog',
    outputCompressedPlyPath: '/x/a.compressed.ply',
    nodeBin: '/opt/node',
    cliPath: '/opt/cli.mjs',
    gpu: '1',
    iterations: 4,
  })
  assertEquals(p.nodeBin, '/opt/node')
  assertEquals(p.cliPath, '/opt/cli.mjs')
  assertEquals(p.gpu, '1')
  assertEquals(p.iterations, 4)
})

test('buildSogArgs / buildCompressedArgs assemble the CLI in a stable order', () => {
  const params = resolveParams({
    splatPlyPath: '/x/a.splat.ply',
    outputSogPath: '/x/a.sog',
    outputCompressedPlyPath: '/x/a.compressed.ply',
    cliPath: '/repo/node_modules/@playcanvas/splat-transform/bin/cli.mjs',
    gpu: 'cpu',
    iterations: 10,
  })
  assertEquals(buildSogArgs(params.cliPath, '/x/a.splat.ply', '/x/a.sog', params), [
    '/repo/node_modules/@playcanvas/splat-transform/bin/cli.mjs',
    '-w',
    '-g', 'cpu',
    '-i', '10',
    '/x/a.splat.ply',
    '/x/a.sog',
  ])
  assertEquals(buildCompressedArgs(params.cliPath, '/x/a.splat.ply', '/x/a.compressed.ply'), [
    '/repo/node_modules/@playcanvas/splat-transform/bin/cli.mjs',
    '-w',
    '/x/a.splat.ply',
    '/x/a.compressed.ply',
  ])
})

test('runSplatFinish skips when the scan has no trained splat', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const result = await runSplatFinish({
    splatPlyPath: `${tmp}/missing.splat.ply`,
    outputSogPath: `${tmp}/missing.sog`,
    outputCompressedPlyPath: `${tmp}/missing.compressed.ply`,
    _spawn: () => {
      throw new Error('spawn must not be reached when the input is missing')
    },
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('no trained splat'))
  assertStringIncludes(result.manifest.remediation ?? '', 'splat-train')
  // The skip manifest must be written next to the would-be .sog.
  const written = JSON.parse(await fs.readFile(`${tmp}/missing.splat-finish.manifest.json`, 'utf8'))
  assertEquals(written.status, 'skipped')
  assertEquals(written.tool, 'splat-transform')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatFinish skips when the splat-transform CLI is missing', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: '/this/cli/definitely/does/not/exist.mjs',
    _spawn: () => {
      throw new Error('spawn must not be reached when the CLI is missing')
    },
  })
  assertEquals(result.status, 'skipped')
  assertEquals(result.exitCode, 0)
  assert(result.manifest.skippedReason?.includes('splat-transform CLI not found'))
  assertStringIncludes(result.manifest.remediation ?? '', 'npm install')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatFinish lands both outputs + writes an ok manifest with size accounting', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const sogBytes = new Uint8Array(350) // pretend-compressed sizes, distinct from input
  const compressedBytes = new Uint8Array(740)
  const spawns: string[][] = []

  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath, // exists so the guard passes; _spawn fakes the run
    provenance: { sessionId: 'sess-test-finish', scanId: 'scan-9' },
    _spawn: async (_bin, args) => {
      spawns.push(args)
      const out = args[args.length - 1]
      if (out.endsWith('.sog')) await fs.writeFile(out, sogBytes)
      else await fs.writeFile(out, compressedBytes)
      return { code: 0, stderr: '' }
    },
  })

  assertEquals(result.status, 'ok')
  assertEquals(result.exitCode, 0)
  assertEquals(spawns.length, 2)
  assertEquals(result.sogPath, `${tmp}/scan.sog`)
  assertEquals(result.compressedPlyPath, `${tmp}/scan.compressed.ply`)
  // Size accounting must reflect the actual bytes on disk.
  assertEquals(result.sizes?.inputBytes, INPUT_PLY.byteLength)
  assertEquals(result.sizes?.sogBytes, 350)
  assertEquals(result.sizes?.compressedBytes, 740)

  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-finish.manifest.json`, 'utf8'))
  assertEquals(manifest.status, 'ok')
  assertEquals(manifest.sogPath, 'scan.sog')
  assertEquals(manifest.compressedPlyPath, 'scan.compressed.ply')
  assertEquals(manifest.sizes, { inputBytes: INPUT_PLY.byteLength, sogBytes: 350, compressedBytes: 740 })
  assertEquals(manifest.gaussianCount, 42) // parsed from the input PLY header
  assertEquals(manifest.sessionId, 'sess-test-finish')
  assertEquals(manifest.scanId, 'scan-9')
  assert(typeof manifest.timing?.elapsedMs === 'number')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatFinish surfaces a CLI failure as an error manifest with the stderr tail', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    _spawn: async () => ({ code: 1, stderr: 'Error: ENOSPC no space left on device' }),
  })
  assertEquals(result.status, 'error')
  assertEquals(result.exitCode, 1)
  assertStringIncludes(result.log, 'ENOSPC')
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-finish.manifest.json`, 'utf8'))
  assertEquals(manifest.status, 'error')
  assertStringIncludes(manifest.error, 'splat-transform (sog) exited 1')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatFinish errors when the second (compressed.ply) leg fails', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    _spawn: async (_bin, args) => {
      const out = args[args.length - 1]
      if (out.endsWith('.sog')) {
        await fs.writeFile(out, new Uint8Array(8))
        return { code: 0, stderr: '' }
      }
      return { code: 2, stderr: 'compressed leg boom' }
    },
  })
  assertEquals(result.status, 'error')
  assertEquals(result.exitCode, 2)
  assertStringIncludes(result.manifest.error ?? '', 'compressed.ply) exited 2')
  await fs.rm(tmp, { recursive: true })
})

test('runSplatFinish errors when the CLI exits 0 but produced no output', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    _spawn: async () => ({ code: 0, stderr: '' }), // lies: writes nothing
  })
  assertEquals(result.status, 'error')
  assertStringIncludes(result.manifest.error ?? '', 'produced no output')
  await fs.rm(tmp, { recursive: true })
})

test('the cheap compressed-PLY leg runs first, and a failed SOG leg leaves it written and reported as usable', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const outputs: string[] = []
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    _spawn: async (_bin, args) => {
      const out = args[args.length - 1]
      outputs.push(out.split('/').pop() ?? out)
      if (out.endsWith('.sog')) return { code: 1, stderr: 'sog boom' } // the slow leg fails
      await fs.writeFile(out, new Uint8Array(8))
      return { code: 0, stderr: '' }
    },
  })
  assertEquals(outputs, ['scan.compressed.ply', 'scan.sog'], 'the cheap leg is started before the SOG leg')
  assertEquals(result.status, 'error')
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-finish.manifest.json`, 'utf8'))
  assertEquals(manifest.legs.compressedPly.status, 'ok')
  assertEquals(manifest.legs.sog.status, 'error')
  assertEquals(manifest.legs.sog.exitCode, 1)
  assertStringIncludes(manifest.error, 'splat-transform (sog) exited 1')
  const written = await fs.stat(`${tmp}/scan.compressed.ply`).then(s => s.isFile(), () => false)
  assertEquals(written, true, 'the compressed PLY is on disk')
  await fs.rm(tmp, { recursive: true })
})

test('a run stopped while the compressed leg runs does not start the SOG leg', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-finish-test-' })
  const input = await makeInput(tmp)
  const controller = new AbortController()
  const started: string[] = []
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    signal: controller.signal,
    _spawn: async (_bin, args) => {
      const out = args[args.length - 1]
      started.push(out.split('/').pop() ?? out)
      await fs.writeFile(out, new Uint8Array(8))
      controller.abort() // the job is given up while its first leg is running
      return { code: 0, stderr: '' }
    },
  })
  assertEquals(started, ['scan.compressed.ply'], 'a stopped run starts no further leg')
  assertEquals(result.status, 'error')
  const manifest = JSON.parse(await fs.readFile(`${tmp}/scan.splat-finish.manifest.json`, 'utf8'))
  assertEquals(manifest.legs.compressedPly.status, 'ok')
  assertEquals(manifest.legs.sog.status, 'error')
  assertStringIncludes(manifest.legs.sog.error, 'not started')
  await fs.rm(tmp, { recursive: true })
})

// ─── What the .sog runs on ───

/** A splat header claiming `count` gaussians, with or without spherical harmonics. The stand-in CLI reads no body. */
function splatHeader(count: number, harmonics: boolean): string {
  const rest = harmonics ? Array.from({ length: 45 }, (_, i) => `f_rest_${i}`) : []
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...rest, 'opacity']
  return `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\n` +
    names.map((name) => `property float ${name}\n`).join('') + 'end_header\n'
}

/**
 * A stand-in CLI that lists `adapters` for -L and writes the output a run asks for. A .sog run on a `failsOn` selector
 * exits 1 and leaves an empty file, as the real one does when it cannot open a device.
 */
function fakeCli(cli: { adapters?: string[]; failsOn?: string } = {}) {
  const calls: string[] = []
  const spawn: NonNullable<SplatFinishRunOptions['_spawn']> = async (_bin, args) => {
    const out = args[args.length - 1] as string
    if (out === '-L') {
      calls.push('list')
      return { code: 0, stderr: '', stdout: (cli.adapters ?? []).map((name, i) => `[${i}] ${name}\n`).join('') }
    }
    const gpu = out.endsWith('.sog') ? args[args.indexOf('-g') + 1] : undefined
    calls.push(gpu === undefined ? 'compressed' : `sog -g ${gpu}`)
    const failed = gpu !== undefined && gpu === cli.failsOn
    await fs.writeFile(out, new Uint8Array(failed ? 0 : 8))
    return failed ? { code: 1, stderr: 'TypeError: no adapter to speak of' } : { code: 0, stderr: '' }
  }
  return { calls, spawn }
}

async function finishOn(
  count: number,
  harmonics: boolean,
  cli: ReturnType<typeof fakeCli>,
  options: { gpu: string; iterations?: number },
) {
  const tmp = await makeTempDir({ prefix: 'splat-finish-gpu-' })
  const input = `${tmp}/scan.splat.ply`
  await fs.writeFile(input, splatHeader(count, harmonics))
  const result = await runSplatFinish({
    splatPlyPath: input,
    outputSogPath: `${tmp}/scan.sog`,
    outputCompressedPlyPath: `${tmp}/scan.compressed.ply`,
    cliPath: process.execPath,
    iterations: 10,
    _spawn: cli.spawn,
    ...options,
  })
  const sogOnDisk = await fs.stat(`${tmp}/scan.sog`).then((s) => s.size, () => null)
  const written = JSON.parse(await fs.readFile(`${tmp}/scan.splat-finish.manifest.json`, 'utf8'))
  await fs.rm(tmp, { recursive: true })
  return { result, written, sogOnDisk, sog: result.manifest.legs?.sog }
}

test('the .sog runs on whatever is found by default: no SPLAT_FINISH_GPU, or an empty one, is "auto"', () => {
  const run = { splatPlyPath: '/x/a.splat.ply', outputSogPath: '/x/a.sog', outputCompressedPlyPath: '/x/a.compressed.ply' }
  const before = process.env.SPLAT_FINISH_GPU
  try {
    delete process.env.SPLAT_FINISH_GPU
    assertEquals(resolveParams(run).gpu, 'auto')
    process.env.SPLAT_FINISH_GPU = ''
    assertEquals(resolveParams(run).gpu, 'auto')
    process.env.SPLAT_FINISH_GPU = 'cpu'
    assertEquals(resolveParams(run).gpu, 'cpu')
  } finally {
    if (before === undefined) delete process.env.SPLAT_FINISH_GPU
    else process.env.SPLAT_FINISH_GPU = before
  }
})

test('firstGpuAdapter reads what `splat-transform -L` prints, and passes over software rasterisers', () => {
  assertEquals(firstGpuAdapter('[0] Apple M2 Max\n'), { index: '0', name: 'Apple M2 Max' })
  assertEquals(
    firstGpuAdapter('[0] llvmpipe (LLVM 15.0.7, 128 bits)\r\n[1] NVIDIA GeForce RTX 4090\r\n'),
    { index: '1', name: 'NVIDIA GeForce RTX 4090' },
  )
  assertEquals(firstGpuAdapter('[0] SwiftShader Device (Subzero)\n'), null)
  assertEquals(firstGpuAdapter(''), null)
})

test('a splat with spherical harmonics is compressed on the first GPU, and the manifest names it', async () => {
  const cli = fakeCli({ adapters: ['Apple M2 Max'] })
  const { result, written } = await finishOn(400_000, true, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'list', 'sog -g 0'])
  assertEquals(result.status, 'ok')
  assertEquals(written.params.gpu, '0')
  assertEquals(written.params.adapter, 'Apple M2 Max')
  assertEquals(written.sogPath, 'scan.sog')
})

test('with no GPU, a splat small enough for the CPU still gets its .sog there', async () => {
  const cli = fakeCli()
  const { result, written } = await finishOn(SOG_CPU_MAX_SPLATS, true, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'list', 'sog -g cpu'])
  assertEquals(result.status, 'ok')
  assertEquals(written.params.gpu, 'cpu')
  assertEquals(written.sogPath, 'scan.sog')
})

test('with no GPU, a splat too large for the CPU gets no .sog, says why, and keeps the compressed PLY', async () => {
  const cli = fakeCli()
  const { result, written, sog, sogOnDisk } = await finishOn(400_000, true, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'list'], 'the CPU is not started on it')
  assertEquals(result.status, 'ok', 'not a failed run: the compressed PLY is there to be loaded')
  assertEquals(sog?.status, 'skipped')
  assertStringIncludes(sog?.reason ?? '', 'no GPU adapter was found, and 400,000 splats')
  assertEquals(written.sogPath, undefined)
  assertEquals(result.sogPath, undefined)
  assertEquals(written.sizes.sogBytes, 0)
  assertEquals(written.compressedPlyPath, 'scan.compressed.ply')
  assertEquals(sogOnDisk, null)
})

test('"cpu" is held to the same limit, which fewer k-means passes raise', async () => {
  const refused = fakeCli({ adapters: ['Apple M2 Max'] })
  const asked = await finishOn(SOG_CPU_MAX_SPLATS * 2, true, refused, { gpu: 'cpu' })
  assertEquals(refused.calls, ['compressed'], 'no GPU is looked for when the CPU is named')
  assertEquals(asked.sog?.status, 'skipped')
  assertStringIncludes(asked.sog?.reason ?? '', 'Set SPLAT_FINISH_GPU to "auto"')
  // The time goes about with the square of the splats, so a fifth of the passes allows a little over twice as many.
  const run = fakeCli()
  await finishOn(SOG_CPU_MAX_SPLATS * 2, true, run, { gpu: 'cpu', iterations: 2 })
  assertEquals(run.calls, ['compressed', 'sog -g cpu'])
  const still = fakeCli()
  await finishOn(SOG_CPU_MAX_SPLATS * 3, true, still, { gpu: 'cpu', iterations: 2 })
  assertEquals(still.calls, ['compressed'], 'not five times as many')
})

test('a splat without spherical harmonics needs no GPU: none is looked for, and no size is too large', async () => {
  const cli = fakeCli({ adapters: ['Apple M2 Max'] })
  const { result } = await finishOn(2_000_000, false, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'sog -g cpu'])
  assertEquals(result.status, 'ok')
})

test('a GPU that is listed but fails hands a small splat to the CPU, and says so', async () => {
  const cli = fakeCli({ adapters: ['Broken GPU'], failsOn: '0' })
  const { result, written, sog, sogOnDisk } = await finishOn(1_000, true, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'list', 'sog -g 0', 'sog -g cpu'])
  assertEquals(result.status, 'ok')
  assertEquals(written.params.gpu, 'cpu')
  assertEquals(written.params.adapter, undefined)
  assertStringIncludes(sog?.reason ?? '', 'Broken GPU exited 1')
  assertStringIncludes(result.log, 'no adapter to speak of')
  assertEquals(sogOnDisk, 8)
})

test('a GPU that fails on a large splat leaves no .sog, not even the empty file, and gives both reasons', async () => {
  const cli = fakeCli({ adapters: ['Broken GPU'], failsOn: '0' })
  const { result, sog, sogOnDisk } = await finishOn(400_000, true, cli, { gpu: 'auto' })
  assertEquals(cli.calls, ['compressed', 'list', 'sog -g 0'])
  assertEquals(result.status, 'ok')
  assertEquals(sog?.status, 'skipped')
  assertStringIncludes(sog?.reason ?? '', 'Broken GPU exited 1')
  assertStringIncludes(sog?.reason ?? '', 'too many to compress on the CPU')
  assertEquals(sogOnDisk, null)
})

test('a GPU named in SPLAT_FINISH_GPU that fails is still an error of the run, and leaves no empty .sog', async () => {
  const cli = fakeCli({ failsOn: '1' })
  const { result, sog, sogOnDisk } = await finishOn(400_000, true, cli, { gpu: '1' })
  assertEquals(cli.calls, ['compressed', 'sog -g 1'])
  assertEquals(result.status, 'error')
  assertEquals(sog?.status, 'error')
  assertEquals(sogOnDisk, null)
})
