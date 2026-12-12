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
 *
 * With the clean-up on (the `clean` option; splat_clean.ts) both are made from a
 * copy of the splat with its stray blobs taken out. The `.splat.ply` is not written.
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
 *   CPU path and avoids contending with the Ollama/torch GPUs on this box. The CPU
 *   path's k-means time grows with the splat count and with how varied the SH data
 *   is, so a large scene can take many minutes. Writing .compressed.ply needs no GPU
 *   and is a single pass, so it runs first: a SOG leg that fails or is stopped leaves
 *   it in place.
 */

import { isNotFoundSpawnError, locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { makeTempDir } from '../fs_util.ts'
import { cleanSplat, type SplatCleanInputs } from './splat_clean.ts'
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
   * Take stray blobs out before the small files are written (splat_clean.ts, which says what each rule needs to
   * know). Off when absent. The floater rule runs only when `gpu` or SPLAT_FINISH_GPU names an adapter.
   */
  clean?: SplatCleanInputs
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
   * Stops the run when it fires: the job pump passes its job's signal, so a job
   * it has given up on does not leave its child running (F-27).
   */
  signal?: AbortSignal
}

export type SplatFinishStatus = 'ok' | 'skipped' | 'error'

/** One leg's outcome as the manifest records it: the file it landed, or why it did not land one. */
export interface SplatFinishLeg {
  status: 'ok' | 'error'
  exitCode?: number
  error?: string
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

  // node vanished between the probe and a spawn: still a missing tool, so it is the same skip as at the probe.
  const skipNoNode = (run: LegRun) => _finish(manifestPath, {
    ...baseManifest,
    status: 'skipped',
    ...toolSkip(nodeLookup, { found: false, path: nodeBin, searched: [nodeBin] }, 'node for splat-transform'),
  }, 0, legLog(run))

  // 4. The clean-up, when asked for. Its copy is what both legs read; it goes once they have.
  const workDir = opts.clean ? await makeTempDir({ prefix: 'splat-clean-' }) : null
  let compressedRun: LegRun
  let sogRun: LegRun | null = null
  try {
    let input = opts.splatPlyPath
    if (opts.clean && workDir) {
      const cleaned = await cleanForLegs(nodeBin, opts, params.cliPath, workDir, opts.clean)
      baseManifest.clean = cleaned.report
      input = cleaned.path ?? input
    }

    // 5. Two legs, cheapest first. The compressed PLY is one pass and finishes quickly at any size; the SOG bundle's
    //    k-means can run for a long time on a large scene. Each leg records its own outcome in `legs`, so a SOG leg
    //    that fails or is stopped leaves the compressed PLY in place, and the manifest says that it is usable. A run
    //    stopped while the compressed leg runs does not start the SOG leg.
    compressedRun = await runLeg(nodeBin, buildCompressedArgs(params.cliPath, input, opts.outputCompressedPlyPath), opts)
    if (!opts.signal?.aborted && !isMissingNode(compressedRun)) {
      sogRun = await runLeg(nodeBin, buildSogArgs(params.cliPath, input, opts.outputSogPath, params), opts)
    }
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true })
  }
  if (isMissingNode(compressedRun)) return skipNoNode(compressedRun)
  if (sogRun && isMissingNode(sogRun)) return skipNoNode(sogRun)

  // 6. Each leg's output is checked on its own. A leg that exited 0 but left no file is an error of that leg.
  const compressedInfo = await statQuietly(opts.outputCompressedPlyPath)
  const sogInfo = await statQuietly(opts.outputSogPath)
  const legs: SplatFinishLegs = {
    compressedPly: legOutcome('compressed.ply', compressedRun, compressedInfo, opts.outputCompressedPlyPath),
    sog: sogRun
      ? legOutcome('sog', sogRun, sogInfo, opts.outputSogPath)
      : { status: 'error', exitCode: 3, error: 'splat-transform (sog) not started: the run was stopped' },
  }
  const log = [legLog(compressedRun), sogRun ? legLog(sogRun) : ''].join('\n').trim()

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

  const sizes: SplatFinishSizes = {
    inputBytes,
    sogBytes: sogInfo?.size ?? 0,
    compressedBytes: compressedInfo?.size ?? 0,
  }
  const manifest: SplatFinishManifestWithLegs = {
    ...baseManifest,
    status: 'ok',
    sogPath: opts.outputSogPath.split('/').pop(),
    compressedPlyPath: opts.outputCompressedPlyPath.split('/').pop(),
    sizes,
    legs,
    timing: { elapsedMs: Date.now() - started },
  }
  await writeManifest(manifestPath, manifest)

  return {
    status: 'ok',
    manifest,
    sogPath: opts.outputSogPath,
    compressedPlyPath: opts.outputCompressedPlyPath,
    sizes,
    log,
    exitCode: 0,
  }
}

/** The clean-up, run with the same CLI, deadline and stop signal as the legs. A tool it cannot run is its error. */
function cleanForLegs(
  nodeBin: string,
  opts: SplatFinishRunOptions,
  cliPath: string,
  workDir: string,
  inputs: SplatCleanInputs,
) {
  return cleanSplat({
    ...inputs,
    inputPath: opts.splatPlyPath,
    workDir,
    // Unlike the SOG leg, which falls back to the CPU: the floater filter has none.
    gpu: opts.gpu ?? process.env.SPLAT_FINISH_GPU,
    signal: opts.signal,
    runTool: async (args) => {
      const run = await runLeg(nodeBin, [cliPath, ...args], opts)
      if ('spawnError' in run) return { code: 3, stderr: errorText(run.spawnError) }
      return { code: run.code, stderr: run.timeoutReason ? `${run.timeoutReason}. ${run.stderr}` : run.stderr }
    },
  })
}

/** A leg's process outcome, or the error that kept it from starting. */
type LegRun = { code: number; stderr: string; timeoutReason?: string | null } | { spawnError: unknown }

/** One CLI leg. A spawn that throws is returned rather than thrown, so that the other leg still gets its turn. */
async function runLeg(bin: string, args: string[], opts: SplatFinishRunOptions): Promise<LegRun> {
  try {
    return opts._spawn
      ? await opts._spawn(bin, args, {})
      : await defaultSpawn(bin, args, {}, opts.signal)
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
 * manifest that numbers it, and the compressed PLY unless this training wrote a new one. Left in place they describe a
 * splat that is no longer on disk. The editor would show the old bytes under the new numbers while the chained finish
 * runs, and for good when the finish is off or cancelled. A file that is not there is not an error.
 */
export async function removeSplatDerivativesOfPreviousRun(opts: {
  scansDir: string
  base: string
  trainWroteCompressed: boolean
}): Promise<void> {
  const names = [`${opts.base}.sog`, `${opts.base}.splat-finish.manifest.json`]
  if (!opts.trainWroteCompressed) names.push(`${opts.base}.compressed.ply`)
  for (const name of names) await fs.rm(`${opts.scansDir}/${name}`, { force: true })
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
