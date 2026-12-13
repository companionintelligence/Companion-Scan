/**
 * The clean-up splat-finish can run before it writes the small files (server/splat/splat_clean.ts): faint blobs go.
 * Made-up splats only. The first two tests run the real, installed splat-transform, so its flags are checked against
 * what it does with them; the others stand in for it.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cleanNote, MIN_RAW_OPACITY } from '../../../server/splat/splat_clean.ts'
import { splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { runSplatFinish } from '../../../server/splat/splat_finish.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import { startServer, waitForJob } from './server_core_harness.ts'

const PROPS = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3']

interface Blob {
  x: number
  /** Raw (logit) opacity. */
  opacity?: number
}

/** `harmonics` adds nine zero columns, which make it a degree 1 splat: what a .sog compresses on a GPU. */
function ply(blobs: Blob[], harmonics = false): Uint8Array {
  const names = harmonics ? [...PROPS, ...Array.from({ length: 9 }, (_, i) => `f_rest_${i}`)] : PROPS
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${blobs.length}\n` +
    names.map((name) => `property float ${name}\n`).join('') + 'end_header\n'
  const body = new Float32Array(blobs.length * names.length)
  blobs.forEach(({ x, opacity = 2 }, i) => {
    body.set([x, 0, 0, 0.5, 0.2, 0.1, opacity, -3, -3, -3, 1, 0, 0, 0], i * names.length)
  })
  return Buffer.concat([Buffer.from(header), Buffer.from(body.buffer)])
}

const solid = (n: number): Blob[] => Array.from({ length: n }, (_, i) => ({ x: i * 0.001 }))
const faint = (n: number): Blob[] => Array.from({ length: n }, (_, i) => ({ x: i * 0.001, opacity: -4 }))

/** The vertex count in a PLY's header, compressed or not. */
const count = async (path: string): Promise<number> =>
  Number(/element vertex (\d+)/.exec((await fs.readFile(path)).subarray(0, 4096).toString())![1])

async function scan(t: TestContext, blobs: Blob[], harmonics = false) {
  const root = await makeTempDir({ prefix: 'splat-clean-test-' })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const splatPlyPath = join(root, 'scan.splat.ply')
  await fs.writeFile(splatPlyPath, ply(blobs, harmonics))
  // The scan a splat layer is made for.
  await fs.writeFile(join(root, 'scan.glb'), 'a model')
  return {
    splatPlyPath,
    outputSogPath: join(root, 'scan.sog'),
    outputCompressedPlyPath: join(root, 'scan.compressed.ply'),
    manifestPath: join(root, 'scan.splat-finish.manifest.json'),
  }
}

/** A splat-transform that copies its input to its output, and writes `cleaned` for the clean-up's pass, or fails it. */
function fakeTool(cleaned: Uint8Array | null) {
  const calls: string[][] = []
  const spawn = async (_bin: string, args: string[]) => {
    calls.push(args.slice(1))
    if (args.includes('-V')) {
      if (!cleaned) return { code: 1, stderr: 'no such luck' }
      await fs.writeFile(args.at(-1)!, cleaned)
    } else {
      await fs.copyFile(args.slice(1).find((a) => a.endsWith('.ply'))!, args.at(-1)!)
    }
    return { code: 0, stderr: '' }
  }
  return { spawn, calls }
}

// ─── The run ──────────────────────────────────────────────────────────────

test('faint blobs and broken values go from the small files; the trained splat is not written', async (t) => {
  const edge = [{ x: 1, opacity: MIN_RAW_OPACITY + 0.1 }, { x: 2, opacity: MIN_RAW_OPACITY - 0.1 }]
  const blobs = [...solid(40), ...edge, ...faint(5), { x: NaN }]
  const paths = await scan(t, blobs)
  const trained = await fs.readFile(paths.splatPlyPath)

  const result = await runSplatFinish({ ...paths, clean: true })

  assert.equal(result.status, 'ok', result.log)
  const kept = blobs.length - 7
  assert.deepEqual(result.manifest.clean, { status: 'ok', inputCount: blobs.length, outputCount: kept })
  assert.equal(await count(paths.outputCompressedPlyPath), kept)
  assert.equal(result.manifest.gaussianCount, blobs.length, 'the manifest still counts the trained splat')
  assert.deepEqual(await fs.readFile(paths.splatPlyPath), trained)
  assert.equal(JSON.parse(await fs.readFile(paths.manifestPath, 'utf8')).clean.outputCount, kept)
  assert.match(cleanNote(result.manifest.clean), /removed 7 of 48 blobs from the small files;/)
  assert.match(cleanNote(result.manifest.clean, true), /removed 7 of 48 blobs from the small files and the splat layer;/)
})

test('a splat more than a quarter faint is left whole', async (t) => {
  const paths = await scan(t, [...solid(10), ...faint(5)])

  const result = await runSplatFinish({ ...paths, clean: true })

  assert.equal(result.status, 'ok', result.log)
  assert.equal(result.manifest.clean!.status, 'skipped')
  assert.match(result.manifest.clean!.error!, /5 of 15 blobs \(33%\)/)
  assert.equal(await count(paths.outputCompressedPlyPath), 15)
  assert.match(cleanNote(result.manifest.clean), /did not run/)
})

test('both small files are made from the cleaned copy, which is gone afterwards', async (t) => {
  const kept = solid(30)
  const paths = await scan(t, [...kept, ...faint(3)])
  const tool = fakeTool(ply(kept))

  const result = await runSplatFinish({ ...paths, clean: true, _spawn: tool.spawn })

  assert.equal(result.status, 'ok', result.log)
  const [clean, compressed, sog] = tool.calls
  const copy = clean!.at(-1)!
  assert.deepEqual([compressed!.at(-2), sog!.at(-2)], [copy, copy])
  assert.notEqual(copy, paths.splatPlyPath)
  await assert.rejects(fs.stat(dirname(copy)), { code: 'ENOENT' })
})

test('the splat layer is made from the cleaned copy too', async (t) => {
  const kept = solid(30)
  const paths = await scan(t, [...kept, ...faint(3)])
  const tool = fakeTool(ply(kept))

  // The stand-in copies the PLY where a GLB is asked for, so the layer itself fails: what it read is what is checked.
  await runSplatFinish({
    ...paths,
    clean: true,
    _spawn: tool.spawn,
    splatLayer: { scanFile: 'scan.glb', scansDir: dirname(paths.splatPlyPath), placement: splatLayerPlacement({}) },
  })

  const [clean, , , layer] = tool.calls
  assert.equal(layer!.at(-2), clean!.at(-1))
})

test('a tool that fails costs the clean-up, not the finish: the small files are made from the trained splat', async (t) => {
  const paths = await scan(t, solid(30))
  const tool = fakeTool(null)

  const result = await runSplatFinish({ ...paths, clean: true, _spawn: tool.spawn })

  assert.equal(result.status, 'ok', result.log)
  assert.equal(result.manifest.clean!.status, 'error')
  assert.match(result.manifest.clean!.error!, /exited 1: no such luck/)
  assert.deepEqual(tool.calls.slice(1).map((args) => args.at(-2)), [paths.splatPlyPath, paths.splatPlyPath])
})

test("the CPU's .sog limit is counted on the cleaned splat", async (t) => {
  const finish = async (keptCount: number) => {
    const kept = solid(keptCount)
    const paths = await scan(t, [...kept, ...faint(200)], true)
    const result = await runSplatFinish({ ...paths, gpu: 'cpu', clean: true, _spawn: fakeTool(ply(kept, true)).spawn })
    assert.equal(result.status, 'ok', result.log)
    return result.manifest.legs!.sog
  }

  assert.equal((await finish(29_900)).status, 'ok', '30,100 trained, 29,900 after cleaning')
  const left = await finish(30_050)
  assert.equal(left.status, 'skipped')
  assert.match(left.reason!, /30,050 splats/)
})

// ─── The job ──────────────────────────────────────────────────────────────

/** The smallest valid GLB: a header and an asset-only JSON chunk. */
function glb(): Uint8Array {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }).padEnd(28))
  const head = new Uint32Array([0x46546C67, 2, 20 + json.length, json.length, 0x4E4F534A])
  return Buffer.concat([Buffer.from(head.buffer), json])
}

for (const [setting, cleans] of [['1', true], ['', false]] as const) {
  test(`the splat-finish job ${cleans ? 'cleans and says what it removed with SPLAT_FINISH_CLEAN=1' : 'leaves the splat whole unless asked'}`, async () => {
    const sessionId = 'sess-clean'
    const base = '1700000000004_clean'
    const server = await startServer({ SPLAT_FINISH_CLEAN: setting }, async ({ scansDir, sessionsDir }) => {
      await fs.mkdir(`${sessionsDir}/${sessionId}`, { recursive: true })
      await fs.writeFile(`${sessionsDir}/${sessionId}/session.json`, JSON.stringify({ sessionId, glbFilename: `${base}.glb` }))
      await fs.writeFile(`${scansDir}/${base}.glb`, glb())
      await fs.writeFile(`${scansDir}/${base}.json`, JSON.stringify({ sessionId }))
      await fs.writeFile(`${scansDir}/${base}.splat.ply`, ply([...solid(40), ...faint(4)]))
    })
    try {
      const queued = await server.post('/worlds/default/jobs', { type: 'splat-finish', scanId: scanIdFor(`${base}.glb`) })
      assert.equal(queued.status, 202, `${queued.text}\n${server.log()}`)
      const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { timeoutMs: 120_000 })
      assert.equal(job.status, 'completed', `${job.error}\n${server.log()}`)
      const manifest = JSON.parse(await fs.readFile(`${server.scansDir}/${base}.splat-finish.manifest.json`, 'utf8'))
      if (cleans) {
        assert.equal(manifest.clean.outputCount, 40)
        assert.match(job.result!, /Clean-up removed 4 of 44 blobs/)
      } else {
        assert.equal(manifest.clean, undefined)
        assert.doesNotMatch(job.result!, /Clean-up/)
      }
    } finally {
      await server.stop()
    }
  })
}
