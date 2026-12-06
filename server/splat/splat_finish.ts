/**
 * Splat-finish worker driver — Stage 4 of the splat pipeline.
 *
 * Mirrors splat_train.ts / splat_detect.ts: the TS side stays thin — it takes a
 * scan's trained `<base>.splat.ply` and spawns the @playcanvas/splat-transform
 * CLI (a devDependency, run via node) twice to produce the two web-delivery
 * artifacts, then writes a `<base>.splat-finish.manifest.json` the world-job
 * coordinator persists:
 *
 *   <base>.sog             super-compressed SOG bundle (single ZIP file:
 *                          meta.json + WebP attribute textures) — ~8x smaller
 *                          than the raw PLY, loads directly in SparkJS.
 *   <base>.compressed.ply  SuperSplat compressed PLY — ~4x smaller, loads
 *                          through Spark's standard PLY path.
 *   <base>.splat.glb       the scan's splat layer: KHR_gaussian_splatting, placed
 *                          in the scan frame, indexed in <base>.layers.json
 *                          (server/layers/splat_layer.ts). Written when the
 *                          caller asks for it (`splatLayer`), after the two above,
 *                          and never at their expense: a layer that cannot be
 *                          made is recorded in the manifest, not a failed run.
 *
 * The driver never hard-crashes the server:
 *   - a missing input splat, a missing splat-transform CLI or a missing node
 *     yields a `skipped` result with a remediation hint (exactly like
 *     splat_train handles a missing Brush binary). node and the CLI resolve
 *     through the same table GET /capabilities reports (server/exec_probe.ts),
 *   - a CLI crash or a run that produced no output yields an `error` result.
 *
 * splat-transform facts baked in (confirmed via the real CLI v2.7.1 on this box):
 *   node <cli.mjs> -w [-g cpu|<adapter>] [-i N] input.ply output.sog
 *   node <cli.mjs> -w input.ply output.compressed.ply
 *   The output format is picked from the output filename. `.sog` is written as
 *   ONE bundled ZIP file (not a directory). Exit code is non-zero on failure.
 *   SOG SH compression can use a GPU adapter; `-g cpu` forces the always-available
 *   CPU path (fast enough: <1s for ~19k gaussians) and avoids contending with
 *   the Ollama/torch GPUs on this box. Writing .compressed.ply needs no GPU.
 */

import { isNotFoundSpawnError, locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { countPlyVertices } from './splat_train.ts'
import { budgetFromEnv, finishRun, intFromEnv, KILL_GRACE_MS, runWithDeadline, writeRunnerManifest } from '../run_with_deadline.ts'
// The manifest types live in src/world/manifests.ts, not here — see that
// file's header (it's the canonical, Node-API-free home so the browser
// viewer can type-import it without dragging this file's `node:*` imports into
// its DOM-lib type-check program). Re-exported below so
// `import type { SplatFinishManifest } from './splat_finish.ts'` still works.
import type { SplatFinishManifest, SplatFinishSizes } from '../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { buildSplatLayerGlb, type SplatPlacement } from '../layers/splat_layer.ts'
import { changeLayerFile, readScanLayers, upsertScanLayer, writeFileAtomically } from '../layers/scan_layers.ts'
import { layerFileName } from '../../src/shared/scan-layers.ts'
import { readBytes } from '../fs_util.ts'
export type { SplatFinishManifest, SplatFinishSizes }

/**
 * The devDependency's own CLI in this checkout's node_modules: the shared
 * table's fallback (runnerToolLookups, server/exec_probe.ts), which resolves it
 * against the repo root with fileURLToPath so a Windows path is not "/C:/…".
 */
const DEFAULT_CLI_PATH = runnerToolLookup('splat-transform-cli').fallbacks[0]

export interface SplatFinishRunOptions {
  /** Absolute path to the scan's trained splat (<SCANS>/<base>.splat.ply). */
  splatPlyPath: string
  /** Absolute path where the SOG bundle should land (<SCANS>/<base>.sog). */
  outputSogPath: string
  /** Absolute path where the compressed PLY should land (<SCANS>/<base>.compressed.ply). */
  outputCompressedPlyPath: string
  /** Path where the splat-finish manifest is written (defaults next to outputSogPath). */
  manifestPath?: string
  /** node binary used to run the CLI. Falls back to env SPLAT_FINISH_NODE, then "node". */
  nodeBin?: string
  /** splat-transform cli.mjs path. Falls back to env SPLAT_TRANSFORM_CLI, then the local node_modules copy. */
  cliPath?: string
  /** GPU selector for SOG compression: "cpu" or an adapter index. Env SPLAT_FINISH_GPU, then "cpu". */
  gpu?: string
  /** SH-compression k-means iterations. Env SPLAT_FINISH_SH_ITERS, then 10. */
  iterations?: number
  /**
   * For testing: whether `bin` is a node that can be run. Defaults to the
   * shared resolver, so a `_spawn` test does not depend on the host's node.
   * Ignored unless `_spawn` is set too.
   */
  _nodeFound?: (bin: string) => Promise<boolean>
  /** For testing: skip the real spawn and treat these results as the CLI run. */
  _spawn?: (
    bin: string,
    args: string[],
    env: Record<string, string>,
  ) => Promise<{ code: number; stderr: string; timeoutReason?: string | null }>
  /** Provenance forwarded into the manifest. */
  provenance?: { sessionId?: string; scanId?: string }
  /**
   * Make the scan's splat layer too: a third splat-transform run writes a KHR_gaussian_splatting GLB, which
   * server/layers/splat_layer.ts places in the scan frame and gives a linear COLOR_0, and the result is written beside
   * the scan as `<base>.splat.glb` and indexed in `<base>.layers.json`.
   */
  splatLayer?: {
    /** The scan's file name, `<base>.glb`. */
    scanFile: string
    /** The directory the scan is in: the layer and its index go beside it. */
    scansDir: string
    placement: SplatPlacement
    /** What the layer record's `source` says beyond the job and the PLY: the trainer, say. */
    source?: Record<string, unknown>
  }
  /**
   * Stops the run when it fires: the job pump passes its job's signal, so a job
   * it has given up on does not leave its child running (F-27).
   */
  signal?: AbortSignal
}

export type SplatFinishStatus = 'ok' | 'skipped' | 'error'

export interface SplatFinishResult {
  status: SplatFinishStatus
  manifest: SplatFinishManifest
  /** Absolute path of the landed .sog when status is 'ok'. */
  sogPath?: string
  /** Absolute path of the landed .compressed.ply when status is 'ok'. */
  compressedPlyPath?: string
  sizes?: SplatFinishSizes
  /** stderr tail from the CLI — surfaced in the UI on failure. */
  log: string
  /** Subprocess exit code (or a synthetic code on skip/pre-spawn failure). */
  exitCode: number
}

export function resolveParams(opts: SplatFinishRunOptions) {
  const nodeBin = opts.nodeBin ?? process.env.SPLAT_FINISH_NODE ?? 'node'
  const cliPath = opts.cliPath ?? process.env.SPLAT_TRANSFORM_CLI ?? DEFAULT_CLI_PATH
  const gpu = opts.gpu ?? process.env.SPLAT_FINISH_GPU ?? 'cpu'
  const iterations = opts.iterations ?? intFromEnv('SPLAT_FINISH_SH_ITERS', 10)
  return { nodeBin, cliPath, gpu, iterations }
}

/**
 * CLI args for the PLY → SOG leg (SH compression honours -g/-i). The SOG version
 * written is the CLI's default; tests/unit/server/splat_finish_sog_version.test.ts
 * checks that the shipped Spark decodes it.
 */
export function buildSogArgs(
  cliPath: string,
  inputPly: string,
  outputSog: string,
  params: ReturnType<typeof resolveParams>,
): string[] {
  return [
    cliPath,
    '-w',
    '-g', params.gpu,
    '-i', String(params.iterations),
    inputPly,
    outputSog,
  ]
}

/** CLI args for the PLY → KHR_gaussian_splatting GLB leg. The format follows the `.glb` name; no GPU involved. */
export function buildGlbArgs(cliPath: string, inputPly: string, outputGlb: string): string[] {
  return [cliPath, '-w', inputPly, outputGlb]
}

/** CLI args for the PLY → compressed PLY leg (no GPU involved). */
export function buildCompressedArgs(
  cliPath: string,
  inputPly: string,
  outputCompressedPly: string,
): string[] {
  return [cliPath, '-w', inputPly, outputCompressedPly]
}

export async function runSplatFinish(opts: SplatFinishRunOptions): Promise<SplatFinishResult> {
  const params = resolveParams(opts)
  const manifestPath = opts.manifestPath
    ?? opts.outputSogPath.replace(/\.sog$/, '') + '.splat-finish.manifest.json'
  const started = Date.now()

  const baseManifest: SplatFinishManifest = {
    schemaVersion: 1,
    tool: 'splat-transform',
    status: 'error',
    createdAt: new Date().toISOString(),
    params,
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
  }

  // 1. Guard: the trained splat must exist. Missing input is a *skip*, not an
  //    error — the server keeps running and the UI shows a remediation.
  const inputInfo = await statQuietly(opts.splatPlyPath)
  if (!inputInfo || !inputInfo.isFile()) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: `no trained splat: ${opts.splatPlyPath} does not exist`,
      remediation: 'Run a splat-train job on this scan first.',
    }, 0, `splat-finish has no input ply: ${opts.splatPlyPath}`)
  }

  // 2. Guard: the splat-transform CLI must exist (it is an npm devDependency).
  const cliLookup = runnerToolLookup('splat-transform-cli')
  if (!(await exists(params.cliPath))) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: `splat-transform CLI not found: ${params.cliPath}`,
      remediation: cliLookup.remediation,
    }, 0, `splat-transform cli missing: ${params.cliPath}`)
  }

  // 3. Guard: node must be runnable. A missing node is a missing tool, the
  //    same skip as a missing CLI, not a spawn error. SPLAT_FINISH_NODE (or
  //    the option) is taken at its word; a bare name is looked up on PATH.
  const nodeLookup = runnerToolLookup('splat-finish-node')
  const nodeLocation = opts._spawn && opts._nodeFound
    ? { found: await opts._nodeFound(params.nodeBin), path: params.nodeBin, searched: [params.nodeBin] }
    : opts._spawn
    ? { found: true, path: params.nodeBin, searched: [params.nodeBin] }
    : await locateTool(nodeLookup, { explicit: params.nodeBin })
  if (!nodeLocation.found) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      ...toolSkip(nodeLookup, nodeLocation, 'node for splat-transform'),
    }, 0, `splat-finish node missing: ${params.nodeBin}`)
  }
  const nodeBin = nodeLocation.path ?? params.nodeBin

  // Input stats for the manifest ratios.
  const inputBytes = inputInfo.size
  let gaussianCount: number | undefined
  try {
    const head = await readPrefix(opts.splatPlyPath, 4096)
    gaussianCount = countPlyVertices(head) ?? undefined
  } catch {
    // header stays unknown — non-fatal
  }
  baseManifest.gaussianCount = gaussianCount

  // 4. Leg 1: PLY → SOG bundle.
  const sogArgs = buildSogArgs(params.cliPath, opts.splatPlyPath, opts.outputSogPath, params)
  let sogRun: { code: number; stderr: string; timeoutReason?: string | null }
  try {
    sogRun = opts._spawn
      ? await opts._spawn(nodeBin, sogArgs, {})
      : await defaultSpawn(nodeBin, sogArgs, {}, opts.signal)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // node vanished between the probe and the spawn: still a missing tool.
    if (isNotFoundSpawnError(e)) {
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'skipped',
        ...toolSkip(nodeLookup, { found: false, path: nodeBin, searched: [nodeBin] }, 'node for splat-transform'),
      }, 0, msg)
    }
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `splat-transform spawn failed: ${msg}`,
    }, 3, msg)
  }
  if (sogRun.code !== 0) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: sogRun.timeoutReason
        ? `splat-transform (sog) ${sogRun.timeoutReason} and was stopped`
        : `splat-transform (sog) exited ${sogRun.code}`,
      timing: { elapsedMs: Date.now() - started },
    }, sogRun.code, sogRun.stderr)
  }

  // 5. Leg 2: PLY → compressed PLY.
  const compressedArgs = buildCompressedArgs(params.cliPath, opts.splatPlyPath, opts.outputCompressedPlyPath)
  let compressedRun: { code: number; stderr: string; timeoutReason?: string | null }
  try {
    compressedRun = opts._spawn
      ? await opts._spawn(nodeBin, compressedArgs, {})
      : await defaultSpawn(nodeBin, compressedArgs, {}, opts.signal)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `splat-transform spawn failed: ${msg}`,
    }, 3, msg)
  }
  if (compressedRun.code !== 0) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: compressedRun.timeoutReason
        ? `splat-transform (compressed.ply) ${compressedRun.timeoutReason} and was stopped`
        : `splat-transform (compressed.ply) exited ${compressedRun.code}`,
      timing: { elapsedMs: Date.now() - started },
    }, compressedRun.code, compressedRun.stderr)
  }

  // 6. Verify + size the outputs. A zero-exit run with no artifact is an error.
  const sogInfo = await statQuietly(opts.outputSogPath)
  const compressedInfo = await statQuietly(opts.outputCompressedPlyPath)
  if (!sogInfo?.isFile() || !compressedInfo?.isFile()) {
    const missing = !sogInfo?.isFile() ? opts.outputSogPath : opts.outputCompressedPlyPath
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `splat-transform finished but produced no output: ${missing}`,
      timing: { elapsedMs: Date.now() - started },
    }, 0, `${sogRun.stderr}\n${compressedRun.stderr}`.trim())
  }

  // 7. Leg 3, when asked: the scan's splat layer.
  const layer = opts.splatLayer ? await writeSplatLayer(opts, opts.splatLayer, nodeBin, params.cliPath) : null

  const sizes: SplatFinishSizes = {
    inputBytes,
    sogBytes: sogInfo.size,
    compressedBytes: compressedInfo.size,
    ...(layer?.ok ? { splatGlbBytes: layer.bytes } : {}),
  }
  const manifest: SplatFinishManifest = {
    ...baseManifest,
    status: 'ok',
    sogPath: opts.outputSogPath.split('/').pop(),
    compressedPlyPath: opts.outputCompressedPlyPath.split('/').pop(),
    ...(layer?.ok ? { splatGlbPath: layer.file, splatGlbPlacement: opts.splatLayer!.placement.state } : {}),
    ...(layer && !layer.ok ? { splatGlbError: layer.error } : {}),
    sizes,
    timing: { elapsedMs: Date.now() - started },
  }
  await writeManifest(manifestPath, manifest)

  return {
    status: 'ok',
    manifest,
    sogPath: opts.outputSogPath,
    compressedPlyPath: opts.outputCompressedPlyPath,
    sizes,
    log: [sogRun.stderr, compressedRun.stderr, layer?.log ?? ''].join('\n').trim(),
    exitCode: 0,
  }
}

type SplatLayerOutcome = { ok: true; file: string; bytes: number; log: string } | { ok: false; error: string; log: string }

/**
 * The third leg: splat-transform writes its GLB into a temporary folder (never beside the scans, where a half-written
 * `.glb` would be listed), splat_layer.ts makes it the layer, and the layer replaces the old one in one rename, in a turn
 * of the layer file's writers (server/layers/scan_layers.ts changeLayerFile).
 *
 * A leg that fails takes away the splat-finish layer it would have replaced, which showed the splat this run has just
 * replaced, and the file it wrote itself when its record could not be written. A splat sent from a device stays: it is a
 * splat of its own, and a run that replaced nothing says nothing about it. So does a file the index has no record of.
 */
async function writeSplatLayer(
  opts: SplatFinishRunOptions,
  layer: NonNullable<SplatFinishRunOptions['splatLayer']>,
  nodeBin: string,
  cliPath: string,
): Promise<SplatLayerOutcome> {
  const file = layerFileName(layer.scanFile, 'gaussian-splat')
  const target = `${layer.scansDir}/${file}`
  let dir: string | null = null
  let log = ''
  try {
    dir = await fs.mkdtemp(join(tmpdir(), 'splat-layer-'))
    const rawPath = join(dir, 'splat.glb')
    const args = buildGlbArgs(cliPath, opts.splatPlyPath, rawPath)
    const run = opts._spawn
      ? await opts._spawn(nodeBin, args, {})
      : await defaultSpawn(nodeBin, args, {}, opts.signal)
    log = run.stderr
    if (run.code !== 0) {
      throw new Error(run.timeoutReason
        ? `splat-transform (glb) ${run.timeoutReason} and was stopped`
        : `splat-transform (glb) exited ${run.code}`)
    }
    const raw = await readBytes(rawPath)
    const { bytes, record } = await buildSplatLayerGlb(raw, {
      scanFile: layer.scanFile,
      file,
      placement: layer.placement,
      producer: await splatTransformProducer(cliPath),
      createdAt: new Date().toISOString(),
      source: { ply: basename(opts.splatPlyPath), ...layer.source },
    })
    await changeLayerFile(target, async () => {
      await writeFileAtomically(target, bytes)
      try {
        await upsertScanLayer(layer.scansDir, layer.scanFile, record)
      } catch (err) {
        // This run's own file, which no record lists: it goes in the same turn, before another writer's can land.
        await fs.rm(target, { force: true }).catch(() => {})
        throw err
      }
    })
    return { ok: true, file, bytes: bytes.byteLength, log }
  } catch (e) {
    await changeLayerFile(target, async () => {
      if (await isSplatFinishLayer(layer.scansDir, layer.scanFile, file)) await fs.rm(target, { force: true })
    }).catch(() => {})
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: `the splat layer was not written: ${msg}`, log }
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Whether the scan's index says its splat layer file is a splat-finish run's. */
async function isSplatFinishLayer(scansDir: string, scanFile: string, file: string): Promise<boolean> {
  const { layers } = await readScanLayers(scansDir, scanFile)
  return layers.some((record) => record.type === 'gaussian-splat' && record.file === file && record.source.job === 'splat-finish')
}

/** `splat-transform <version>`, read from the package beside the CLI; the bare name when it cannot be read. */
async function splatTransformProducer(cliPath: string): Promise<string> {
  try {
    const pkg = JSON.parse(await fs.readFile(join(dirname(cliPath), '..', 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    if (pkg.name === '@playcanvas/splat-transform' && typeof pkg.version === 'string') return `splat-transform ${pkg.version}`
  } catch { /* a CLI outside its package */ }
  return 'splat-transform'
}

async function statQuietly(path: string): Promise<Stats | null> {
  try {
    return await fs.stat(path)
  } catch {
    return null
  }
}

async function exists(path: string): Promise<boolean> {
  return (await statQuietly(path)) !== null
}

/** Read at most `n` bytes from the start of a file (enough for a PLY header). */
async function readPrefix(path: string, n: number): Promise<Uint8Array> {
  const file = await fs.open(path, 'r')
  try {
    const buf = new Uint8Array(n)
    let read = 0
    while (read < n) {
      const { bytesRead } = await file.read(buf, read, n - read)
      if (bytesRead === 0) break
      read += bytesRead
    }
    return buf.subarray(0, read)
  } finally {
    await file.close()
  }
}

/** Covers each splat-transform call (the .sog leg and the compressed leg separately). Untuned. */
const DEFAULT_FINISH_TIMEOUT_MS = 60 * 60 * 1000

async function defaultSpawn(
  bin: string,
  args: string[],
  extraEnv: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ code: number; stderr: string; timeoutReason: string | null }> {
  const output = await runWithDeadline(
    bin,
    { args, env: extraEnv, stdout: 'piped', stderr: 'piped' },
    budgetFromEnv('SPLAT_FINISH_TIMEOUT_MS', DEFAULT_FINISH_TIMEOUT_MS),
    KILL_GRACE_MS,
    signal,
  )
  const stderr = new TextDecoder().decode(output.stderr).trim()
  return { code: output.code, stderr, timeoutReason: output.timeoutReason }
}

async function writeManifest(path: string, manifest: SplatFinishManifest): Promise<void> {
  await writeRunnerManifest(path, manifest, 'splat-finish')
}

function _finish(
  manifestPath: string,
  manifest: SplatFinishManifest,
  exitCode: number,
  log: string,
): Promise<SplatFinishResult> {
  return finishRun(manifestPath, manifest, exitCode, log, 'splat-finish')
}
