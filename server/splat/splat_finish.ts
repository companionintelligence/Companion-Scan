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
 *   node <cli.mjs> -L                  lists the GPU adapters, one "[0] name" line each
 *   A GPU is used for one thing: clustering the spherical harmonics of a .sog. On the
 *   CPU (`-g cpu`) that takes hours for a trained splat (see SOG_CPU_MAX_SPLATS), and
 *   with no adapter the CLI's own default does not fall back: it exits with an error.
 *   So the .sog leg picks what to run on (runSogLeg). Writing .compressed.ply needs no
 *   GPU and is a single pass, so it runs first: a SOG leg that fails, is stopped or is
 *   left out keeps it in place.
 */

import { isNotFoundSpawnError, locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { makeTempDir } from '../fs_util.ts'
import { cleanSplat } from './splat_clean.ts'
import { parsePlyHeader, plyShDegree } from './splat_ply_stats.ts'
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
import { changeLayerFile, readScanLayers, scanGlbOnDisk, upsertScanLayer, writeFileAtomically } from '../layers/scan_layers.ts'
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
  /** What SOG compression runs on: "auto", "cpu" or an adapter index. Env SPLAT_FINISH_GPU, then "auto" (runSogLeg). */
  gpu?: string
  /** SH-compression k-means iterations. Env SPLAT_FINISH_SH_ITERS, then 10. */
  iterations?: number
  /** Write both small files, and the splat layer, from a copy without the faint blobs (splat_clean.ts). */
  clean?: boolean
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
  ) => Promise<{ code: number; stderr: string; stdout?: string; timeoutReason?: string | null }>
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

/** One leg's outcome as the manifest records it: the file it landed, or why it did not land one. */
export interface SplatFinishLeg {
  status: 'ok' | 'error' | 'skipped'
  exitCode?: number
  error?: string
  /** Why the leg was left out, or ran somewhere other than where it was first tried. */
  reason?: string
  /** Basename of the file the leg landed, when it did. */
  path?: string
  /** Byte size of that file, when the leg landed it. */
  bytes?: number
}

/** Each leg's outcome, so that one leg failing does not hide the other. */
export interface SplatFinishLegs {
  compressedPly: SplatFinishLeg
  sog: SplatFinishLeg
}

/**
 * The finish manifest with each leg's outcome. Declared here so the shared type in src/world/types.ts stays as it is;
 * adding `legs?: SplatFinishLegs` to that type makes this alias collapse to nothing.
 */
export type SplatFinishManifestWithLegs = SplatFinishManifest & { legs?: SplatFinishLegs }

export interface SplatFinishResult {
  status: SplatFinishStatus
  manifest: SplatFinishManifestWithLegs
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
  // An empty value, as an env file with `SPLAT_FINISH_GPU=` gives, is unset.
  const gpu = opts.gpu || process.env.SPLAT_FINISH_GPU || 'auto'
  const iterations = opts.iterations ?? intFromEnv('SPLAT_FINISH_SH_ITERS', DEFAULT_SH_ITERS)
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

/** SH-compression k-means passes when neither the caller nor SPLAT_FINISH_SH_ITERS says. */
const DEFAULT_SH_ITERS = 10

/**
 * The most splats with spherical harmonics the CPU is given at DEFAULT_SH_ITERS passes. Each pass searches a codebook
 * that grows with the splats (65,536 entries from 65,536 splats on), so the time goes about with the passes times the
 * square of the splats. CPU time on an Apple M2 Max: 4 to 5 minutes at this limit; 400,000 splats did not finish in an
 * hour. At one pass: 4 s for 10,000 splats, 37 s for 40,000 and 195 s for 80,000.
 */
export const SOG_CPU_MAX_SPLATS = 30_000

/** A software rasteriser is listed as an adapter but is not a GPU. */
const SOFTWARE_ADAPTER = /llvmpipe|lavapipe|swiftshader|basic render/i

/** The first GPU in what `splat-transform -L` prints ("[0] Apple M2 Max"), or null. */
export function firstGpuAdapter(listing: string): { index: string; name: string } | null {
  for (const match of listing.matchAll(/^\[(\d+)\] (.+)$/gm)) {
    const [index, name] = [match[1] as string, (match[2] as string).trim()]
    if (!SOFTWARE_ADAPTER.test(name)) return { index, name }
  }
  return null
}

/** Why this splat's .sog is not made on the CPU, or null when it is. Fewer passes allow more splats, in about the same time. */
function cpuSogRefusal(splats: number | undefined, harmonics: boolean, iterations: number): string | null {
  const limit = Math.floor(SOG_CPU_MAX_SPLATS * Math.sqrt(DEFAULT_SH_ITERS / Math.max(1, iterations)))
  if (!harmonics || splats === undefined || splats <= limit) return null
  return `${splats.toLocaleString('en-US')} splats with spherical harmonics are too many to compress on the CPU ` +
    `(the limit is ${limit.toLocaleString('en-US')}).`
}

/** Listing the adapters takes under a second; a driver that hangs here must not take the leg's hour. */
const GPU_LIST_TIMEOUT_MS = 60_000

async function findGpu(nodeBin: string, cliPath: string, opts: SplatFinishRunOptions) {
  const run = await runLeg(nodeBin, [cliPath, '-L'], opts, GPU_LIST_TIMEOUT_MS)
  return 'spawnError' in run || run.code !== 0 ? null : firstGpuAdapter(run.stdout ?? '')
}

interface SogRun {
  /** The CLI run that decides the leg, or null when none was made. */
  run: LegRun | null
  /** What it ran on. */
  gpu: string
  /** The adapter's name, when this code chose it. */
  adapter?: string
  /** Set when the leg was left out on purpose. */
  skipped?: string
  /** Set when the CPU took over from a GPU that failed, with what that run printed. */
  fellBack?: { reason: string; log: string }
}

/**
 * The .sog leg. A named adapter or "cpu" is taken at its word. "auto" uses the first GPU splat-transform lists, and the
 * CPU when it lists none or the run on it fails; it looks only when the splat has spherical harmonics, since nothing
 * else in a .sog uses a GPU. The CPU is not given a splat it would spend hours on: the leg is left out and says why.
 */
async function runSogLeg(
  nodeBin: string,
  opts: SplatFinishRunOptions,
  params: ReturnType<typeof resolveParams>,
  splat: { path: string; count: number | undefined; harmonics: boolean },
): Promise<SogRun> {
  const attempt = (gpu: string) =>
    runLeg(nodeBin, buildSogArgs(params.cliPath, splat.path, opts.outputSogPath, { ...params, gpu }), opts)

  let gpu = params.gpu
  let fellBack: SogRun['fellBack']
  if (gpu === 'auto') {
    const adapter = splat.harmonics ? await findGpu(nodeBin, params.cliPath, opts) : null
    if (opts.signal?.aborted) return { run: null, gpu }
    if (adapter) {
      const run = await attempt(adapter.index)
      if (opts.signal?.aborted || 'spawnError' in run || run.code === 0) {
        return { run, gpu: adapter.index, adapter: adapter.name }
      }
      const how = run.timeoutReason ?? `exited ${run.code}`
      fellBack = { reason: `splat-transform on ${adapter.name} ${how}`, log: run.stderr }
    }
    gpu = 'cpu'
  }
  const refusal = gpu === 'cpu' ? cpuSogRefusal(splat.count, splat.harmonics, params.iterations) : null
  if (refusal) {
    // Why it came to the CPU at all. On "auto" with no failed run, the list had no GPU on it.
    const because = fellBack ? `${fellBack.reason}, and ` : params.gpu === 'auto' ? 'no GPU adapter was found, and ' : ''
    const advice = params.gpu === 'cpu' ? ' Set SPLAT_FINISH_GPU to "auto" to compress it on a GPU.' : ''
    return { run: null, gpu, skipped: `${because}${refusal}${advice}`, fellBack }
  }
  return { run: await attempt(gpu), gpu, fellBack }
}

export async function runSplatFinish(opts: SplatFinishRunOptions): Promise<SplatFinishResult> {
  // The clean-up's copy is what every leg reads, the splat layer's among them, so it goes only when the run has ended.
  const scratch: { dir: string | null } = { dir: null }
  try {
    return await finishTrainedSplat(opts, scratch)
  } finally {
    if (scratch.dir) await fs.rm(scratch.dir, { recursive: true, force: true })
  }
}

async function finishTrainedSplat(opts: SplatFinishRunOptions, scratch: { dir: string | null }): Promise<SplatFinishResult> {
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

  // Input stats for the manifest ratios, and for what the .sog leg runs on.
  const inputBytes = inputInfo.size
  let gaussianCount: number | undefined
  let harmonics = false
  try {
    const head = await readPrefix(opts.splatPlyPath, 65_536)
    gaussianCount = countPlyVertices(head) ?? undefined
    const header = parsePlyHeader(head)
    harmonics = header !== null && (plyShDegree(header) ?? 0) > 0
  } catch {
    // header stays unknown — non-fatal
  }
  baseManifest.gaussianCount = gaussianCount

  // node vanished between the probe and a spawn: still a missing tool, so it is the same skip as at the probe.
  const skipNoNode = (run: LegRun) => _finish(manifestPath, {
    ...baseManifest,
    status: 'skipped',
    ...toolSkip(nodeLookup, { found: false, path: nodeBin, searched: [nodeBin] }, 'node for splat-transform'),
  }, 0, legLog(run))

  // 4. The clean-up, when asked for. Its copy is what the legs read (runSplatFinish removes it when the run ends).
  scratch.dir = opts.clean ? await makeTempDir({ prefix: 'splat-clean-' }) : null
  // What the legs read: the trained splat, or the cleaned copy with its own count.
  const splat = { path: opts.splatPlyPath, count: gaussianCount, harmonics }
  if (scratch.dir) {
    const cleaned = await cleanForLegs(nodeBin, opts, params.cliPath, scratch.dir)
    baseManifest.clean = cleaned.report
    if (cleaned.path) {
      splat.path = cleaned.path
      splat.count = cleaned.report.outputCount
    }
  }

  // 5. Two legs, cheapest first. The compressed PLY is one pass and finishes quickly at any size; the SOG bundle's
  //    k-means can run for a long time on a large scene. Each leg records its own outcome in `legs`, so a SOG leg
  //    that fails, is stopped or is left out keeps the compressed PLY, and the manifest says that it is usable. A run
  //    stopped while the compressed leg runs does not start the SOG leg.
  const compressedRun = await runLeg(nodeBin, buildCompressedArgs(params.cliPath, splat.path, opts.outputCompressedPlyPath), opts)
  const sog: SogRun = opts.signal?.aborted || isMissingNode(compressedRun)
    ? { run: null, gpu: params.gpu }
    : await runSogLeg(nodeBin, opts, params, splat)
  if (isMissingNode(compressedRun)) return skipNoNode(compressedRun)
  const sogRun = sog.run
  if (sogRun && isMissingNode(sogRun)) return skipNoNode(sogRun)
  baseManifest.params = { ...params, gpu: sog.gpu, ...(sog.adapter ? { adapter: sog.adapter } : {}) }

  // 6. Each leg's output is checked on its own. A leg that exited 0 but left no file is an error of that leg.
  const compressedInfo = await statQuietly(opts.outputCompressedPlyPath)
  let sogInfo = await statQuietly(opts.outputSogPath)
  // A CLI that fails while writing leaves an empty file, which would be served and pushed as a .sog.
  if ((sog.fellBack || (sogRun && ('spawnError' in sogRun || sogRun.code !== 0))) && sogInfo?.size === 0) {
    await fs.rm(opts.outputSogPath, { force: true })
    sogInfo = null
  }
  const legs: SplatFinishLegs = {
    compressedPly: legOutcome('compressed.ply', compressedRun, compressedInfo, opts.outputCompressedPlyPath),
    sog: sog.skipped
      ? { status: 'skipped', reason: sog.skipped }
      : sogRun
      ? { ...legOutcome('sog', sogRun, sogInfo, opts.outputSogPath), ...(sog.fellBack ? { reason: sog.fellBack.reason } : {}) }
      : { status: 'error', exitCode: 3, error: 'splat-transform (sog) not started: the run was stopped' },
  }
  const log = [legLog(compressedRun), sog.fellBack?.log ?? '', sogRun ? legLog(sogRun) : ''].filter(Boolean).join('\n').trim()

  // 7. Any failed leg fails the run. The manifest keeps every leg's outcome, so a leg that succeeded stays usable.
  const failed = [legs.compressedPly, legs.sog].filter(leg => leg.status === 'error')
  if (failed.length > 0) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: failed.map(leg => leg.error).join('; '),
      legs,
      timing: { elapsedMs: Date.now() - started },
    }, failed[0]?.exitCode ?? 0, log)
  }

  // 8. Leg 3, when asked: the scan's splat layer, made from the splat the two small files were made from. A scan with no
  // GLB yet gets none (server/layers/scan_layers.ts `scanGlbOnDisk`): that is no failure of this run.
  const layer = opts.splatLayer && (await scanGlbOnDisk(opts.splatLayer.scansDir, opts.splatLayer.scanFile))
    ? await writeSplatLayer(opts, opts.splatLayer, nodeBin, params.cliPath, splat.path)
    : null

  // A .sog left out names no file, even if an earlier run of this finish left one on disk.
  const wroteSog = legs.sog.status === 'ok'
  const sizes: SplatFinishSizes = {
    inputBytes,
    sogBytes: wroteSog ? sogInfo?.size ?? 0 : 0,
    compressedBytes: compressedInfo?.size ?? 0,
    ...(layer?.ok ? { splatGlbBytes: layer.bytes } : {}),
  }
  const manifest: SplatFinishManifestWithLegs = {
    ...baseManifest,
    status: 'ok',
    sogPath: wroteSog ? opts.outputSogPath.split('/').pop() : undefined,
    compressedPlyPath: opts.outputCompressedPlyPath.split('/').pop(),
    ...(layer?.ok ? { splatGlbPath: layer.file, splatGlbPlacement: opts.splatLayer!.placement.state } : {}),
    ...(layer && !layer.ok ? { splatGlbError: layer.error } : {}),
    sizes,
    legs,
    timing: { elapsedMs: Date.now() - started },
  }
  await writeManifest(manifestPath, manifest)

  return {
    status: 'ok',
    manifest,
    sogPath: wroteSog ? opts.outputSogPath : undefined,
    compressedPlyPath: opts.outputCompressedPlyPath,
    sizes,
    log: [log, layer?.log ?? ''].filter(Boolean).join('\n').trim(),
    exitCode: 0,
  }
}

/** The clean-up, run with the same CLI, deadline and stop signal as the legs. A tool it cannot run is its error. */
function cleanForLegs(nodeBin: string, opts: SplatFinishRunOptions, cliPath: string, workDir: string) {
  return cleanSplat({
    inputPath: opts.splatPlyPath,
    workDir,
    runTool: async (args) => {
      const run = await runLeg(nodeBin, [cliPath, ...args], opts)
      if ('spawnError' in run) return { code: 3, stderr: errorText(run.spawnError) }
      return { code: run.code, stderr: run.timeoutReason ? `${run.timeoutReason}. ${run.stderr}` : run.stderr }
    },
  })
}

/** A leg's process outcome, or the error that kept it from starting. */
type LegRun = { code: number; stderr: string; stdout?: string; timeoutReason?: string | null } | { spawnError: unknown }

/** One CLI leg. A spawn that throws is returned rather than thrown, so that the other leg still gets its turn. */
async function runLeg(bin: string, args: string[], opts: SplatFinishRunOptions, timeoutMs?: number): Promise<LegRun> {
  try {
    return opts._spawn
      ? await opts._spawn(bin, args, {})
      : await defaultSpawn(bin, args, {}, opts.signal, timeoutMs)
  } catch (spawnError) {
    return { spawnError }
  }
}

/** A spawn that found no node binary: the tool is missing, which is a skip, not an error. */
function isMissingNode(run: LegRun): boolean {
  return 'spawnError' in run && isNotFoundSpawnError(run.spawnError)
}

function legLog(run: LegRun): string {
  return 'spawnError' in run ? errorText(run.spawnError) : run.stderr
}

/** A leg's outcome: an error if it could not start, exited non-zero, or exited zero without leaving its file. */
function legOutcome(label: string, run: LegRun, info: Stats | null, outputPath: string): SplatFinishLeg {
  if ('spawnError' in run) {
    return { status: 'error', exitCode: 3, error: `splat-transform spawn failed: ${errorText(run.spawnError)}` }
  }
  if (run.code !== 0) {
    return {
      status: 'error',
      exitCode: run.code,
      error: run.timeoutReason
        ? `splat-transform (${label}) ${run.timeoutReason} and was stopped`
        : `splat-transform (${label}) exited ${run.code}`,
    }
  }
  if (!info || !info.isFile()) {
    return { status: 'error', exitCode: 0, error: `splat-transform finished but produced no output: ${outputPath}` }
  }
  return { status: 'ok', exitCode: 0, path: outputPath.split('/').pop(), bytes: info.size }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * Removes what an earlier run derived from the splat that a new training has just replaced: the .sog and the finish
 * manifest that numbers it, the compressed PLY unless this training wrote a new one, and the splat layer a splat-finish
 * made. Left in place they describe a splat that is no longer on disk. The editor would show the old bytes under the new
 * numbers while the chained finish runs, and for good when the finish is off or cancelled. A splat layer a device sent is
 * a splat of its own and stays. A file that is not there is not an error.
 */
export async function removeSplatDerivativesOfPreviousRun(opts: {
  scansDir: string
  base: string
  trainWroteCompressed: boolean
}): Promise<void> {
  const names = [`${opts.base}.sog`, `${opts.base}.splat-finish.manifest.json`]
  if (!opts.trainWroteCompressed) names.push(`${opts.base}.compressed.ply`)
  for (const name of names) await fs.rm(`${opts.scansDir}/${name}`, { force: true })
  const scanFile = `${opts.base}.glb`
  const layer = layerFileName(scanFile, 'gaussian-splat')
  await changeLayerFile(`${opts.scansDir}/${layer}`, async () => {
    if (await isSplatFinishLayer(opts.scansDir, scanFile, layer)) await fs.rm(`${opts.scansDir}/${layer}`, { force: true })
  })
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
  /** The splat the layer is made from: the one the small files were made from, cleaned when the clean-up was on. */
  inputPath: string,
): Promise<SplatLayerOutcome> {
  const file = layerFileName(layer.scanFile, 'gaussian-splat')
  const target = `${layer.scansDir}/${file}`
  let dir: string | null = null
  let log = ''
  try {
    dir = await fs.mkdtemp(join(tmpdir(), 'splat-layer-'))
    const rawPath = join(dir, 'splat.glb')
    const args = buildGlbArgs(cliPath, inputPath, rawPath)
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
  timeoutMs = budgetFromEnv('SPLAT_FINISH_TIMEOUT_MS', DEFAULT_FINISH_TIMEOUT_MS),
): Promise<{ code: number; stderr: string; stdout: string; timeoutReason: string | null }> {
  const output = await runWithDeadline(
    bin,
    { args, env: extraEnv, stdout: 'piped', stderr: 'piped' },
    timeoutMs,
    KILL_GRACE_MS,
    signal,
  )
  const stderr = new TextDecoder().decode(output.stderr).trim()
  const stdout = new TextDecoder().decode(output.stdout)
  return { code: output.code, stderr, stdout, timeoutReason: output.timeoutReason }
}

async function writeManifest(path: string, manifest: SplatFinishManifestWithLegs): Promise<void> {
  await writeRunnerManifest(path, manifest, 'splat-finish')
}

function _finish(
  manifestPath: string,
  manifest: SplatFinishManifestWithLegs,
  exitCode: number,
  log: string,
): Promise<SplatFinishResult> {
  return finishRun(manifestPath, manifest, exitCode, log, 'splat-finish')
}
