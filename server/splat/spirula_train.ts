/**
 * Spirula Studio splat-train driver — the alternative backend to Brush.
 *
 * Same contract as splat_train.ts, deliberately: same options shape, same
 * `ok`/`skipped`/`error` semantics, same manifest fields, the same stderr tail
 * preserved on failure, and the same `SplatTrainResult`-compatible return value
 * so `_runSplatTrainJob` can pick a backend with one ternary and touch nothing
 * else. Read splat_train.ts first — every comment there about WHY the driver is
 * shaped this way applies here too and is not repeated.
 *
 * *** LICENSING — do not undo this ***
 * Spirula Studio is GPL-3.0; this repo is not. The ONLY permitted coupling is
 * process invocation: argv in, files out, exactly as this repo already invokes
 * Brush and COLMAP. No Spirula source is vendored, translated, or adapted here,
 * and the binary is not committed — it is resolved at runtime from SPIRULA_BIN
 * or a small fallback list, and its absence is a `skipped`, never a crash.
 * Everything below was learned from `spirula --help` / `spirula train --help`
 * and from running the binary, never from reading its source.
 *
 * Spirula facts measured on this box (v2026.8.28, ubuntu-vulkan-x86_64):
 *   spirula train <preset> --data <dir> --data-format nerfstudio
 *     --num-iterations N --sh-degree D --quality {low|medium|high|ultra}
 *     --cap-max N --device <index|name substring>
 *     --output-dir-prefix <dir> --output-dir-name <name>
 *     --disable-viewer 1 --keep-viewer-alive 0
 *   - It reads the SAME Nerfstudio layout buildBrushDataset already writes,
 *     with one exception: its parser rejects `"camera_model": "PERSPECTIVE"`
 *     ("error: NerfstudioParser: unsupported camera model PERSPECTIVE", exit 1)
 *     and wants OPENCV / PINHOLE / SIMPLE_PINHOLE. Hence the `cameraModel`
 *     option added to splat_train_dataset.ts rather than a second converter.
 *   - There is no export flag. It writes checkpoints as
 *     <out>/<name>/step-<9 digits>.ckpt/{state.tar,splat.ply}, and splat.ply is
 *     a standard INRIA 3DGS PLY (`element vertex N`, f_dc_N and f_rest_N), so
 *     countPlyVertices reads it unchanged.
 *
 * What later releases changed (from their docs, docs/ply-exports.md and
 * docs/run-records.md at the v2026.11.27 tag; not yet run here):
 *   - Each save writes <out>/<name>/<name>.ply and <name>.tar beside
 *     config.json, or <name>_step-<9 digits>.ply/.tar when every save is kept,
 *     and prunes step-*.ckpt folders. `findSpirulaPly` reads both layouts; it
 *     used to know only the old one, so every run on 2026.11.27 ended in
 *     "produced no splat".
 *   - <out>/<name>/run.json records the run: `status` (running, completed,
 *     stopped, failed), `final_checkpoint`, the steps and the build. When it is
 *     there it decides, not the exit code: the 2026.11.27 macOS build exits 134
 *     after saving a completed run (upstream issue #518), and a run it records
 *     as stopped or failed is not landed even on exit 0.
 *   - A later release writes a re-run into <name>_2 rather than over <name>,
 *     so the driver removes its own run folder before each run. That also
 *     keeps a run from landing the splat an earlier run left.
 *   - `--keep-viewer-alive` defaults to 1, which would leave a finished job
 *     hanging on a web viewer forever. Both viewer flags are therefore always
 *     passed, not exposed as options.
 *   - There is no image max-resolution flag anywhere in its 194-flag
 *     `--help-all`; it trains at the dataset's native size. That is why
 *     `params` here has no `maxResolution` counterpart to Brush's — and it is
 *     also the reason a fair A/B has to raise BRUSH_MAX_RES to the keyframes'
 *     native size rather than lower Spirula to Brush's 1280: only one of the
 *     two ends can move. (The nearest-looking flag, `--rescale-camera-to-fit`,
 *     is not a training cap — it reconciles a dataset whose stored camera
 *     parameters disagree with its images' size.)
 */

import { resolve } from 'node:path'
import { locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { budgetFromEnv, finishRun, intFromEnv, KILL_GRACE_MS, runWithDeadline, writeRunnerManifest } from '../run_with_deadline.ts'
import { buildDatasetWithAutoPoses, refinedPosesForTraining, type RefinedPosesChoice } from './auto_poses.ts'
import { refinedPoseUse } from '../colmap/pose_refine.ts'
// ADR 0001 — these three are the splat-train driver's, not Brush's: the
// session-dir predicate, the manifest-sized stderr condenser, and the PLY
// header vertex count are all backend-independent, and a second copy of any of
// them is exactly the drift `exec_probe.ts` was extracted to stop.
import { countPlyVertices, DEFAULT_MAX_SPLATS, isValidSessionDir, stderrTail } from './splat_train.ts'
import type { SplatTrainResult, SplatTrainStatus } from './splat_train.ts'
import type { SplatTrainManifest } from '../../src/world/types.ts'
import { degenerateSplatRemediation, measureSplatQuality, scaleFrameOf } from './splat_quality.ts'
import { poseFrameOfDataset } from '../../src/world/splat-frame.ts'
import type { SplatQuality } from './splat_quality.ts'
import * as fs from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { readBytes } from '../fs_util.ts'

/**
 * The Brush manifest with the two backend-specific fields swapped.
 *
 * Derived from `SplatTrainManifest` rather than written out again so that
 * every shared field (status, timing, provenance, remediation, …) stays
 * defined in exactly one place — src/world/manifests.ts — and a change there
 * reaches this backend automatically.
 */
export type SpirulaTrainManifest = Omit<SplatTrainManifest, 'tool' | 'params'> & {
  tool: 'spirula'
  params: {
    spirulaBin: string
    device: string
    trainIters: number
    shDegree: number
    preset: string
    quality: string
    capMax: number
  }
  /**
   * The splat's own verdict. Same field NAME as the Brush manifest's on
   * purpose — a reader of `<scan>.splat-train.manifest.json` must not have to
   * know which backend wrote it to find the verdict (ADR 0001). Not to be
   * confused with `params.quality`, which is Spirula's `--quality` preset: an
   * input asking for a detail level, not an output judging what came back.
   */
  quality?: SplatQuality
  /** Why no verdict was reached. Present INSTEAD of `splatQuality`, never alongside it. */
  qualityError?: string
  /** What Spirula's own run record (`run.json`, 2026.11.27 and later) said, when it wrote one. */
  run?: SpirulaRunRecord
  /** Present when the splat was kept although Spirula exited non-zero or was stopped: what happened. */
  exitWarning?: string
}

/** `<run dir>/run.json`, the record Spirula writes beside config.json (2026.11.27 and later), in camelCase. */
export interface SpirulaRunRecord {
  /** `running`, `completed`, `stopped` (ended before its iterations) or `failed`. */
  status: string
  error?: string
  /** Whether the end-of-run checkpoint was saved. */
  finalCheckpoint?: boolean
  finalStep?: number
  numIterations?: number
  /** The build that trained, e.g. "2026.11.27 (59da73c)". */
  spirulaVersion?: string
}

export interface SpirulaTrainRunOptions {
  /** Session directory (scans/sessions/<id>). Resolved to absolute on the way in. */
  sessionDir: string
  /** Absolute path where the final .ply should land (e.g. <SCANS>/<base>.splat.ply). */
  outputPlyPath: string
  /** Accepted for signature parity with runSplatTrain; Spirula emits no compressed variant. */
  outputCompressedPlyPath?: string
  /** Path where the splat-train manifest is written (defaults next to outputPlyPath). */
  manifestPath?: string
  /** Spirula binary. Falls back to env SPIRULA_BIN, then FALLBACK_SPIRULA_BINS. */
  spirulaBin?: string
  /**
   * `--device`, an index or a name substring (its device list prints at
   * startup). Falls back to env SPIRULA_DEVICE, then empty — meaning no pin, so
   * Spirula picks its own default, which on this box is the discrete RTX 4080
   * over the integrated Intel and the llvmpipe CPU adapter. Same reasoning as
   * BRUSH_DEVICE: a hardcoded index matches one machine.
   */
  device?: string
  /** Run a COLMAP pose solve when the session has no poses (env SPLAT_TRAIN_AUTO_POSES=0 disables). */
  autoSolvePoses?: boolean
  /** Training iterations. Falls back to env SPIRULA_TRAIN_ITERS, then 15000 (Brush's default, so A/B is like-for-like). */
  trainIters?: number
  /** SH degree. Falls back to env SPIRULA_SH_DEGREE, then 2 (Brush's default; Spirula's own is 3). */
  shDegree?: number
  /** Training preset, the first positional argument. Falls back to env SPIRULA_PRESET, then '3dgs'. */
  preset?: string
  /** `--quality`, the splat budget. Falls back to env SPIRULA_QUALITY, then 'medium'. */
  quality?: string
  /**
   * `--cap-max`, the hard gaussian ceiling. Falls back to env SPIRULA_CAP_MAX,
   * then the shared `DEFAULT_MAX_SPLATS` — the same budget Brush is given, so
   * an A/B between the backends differs by the trainer and not by its
   * allowance. It was the single biggest distortion in the first comparison
   * run on this box: Spirula's untouched default cap of 1,000,000 was read as
   * a Spirula property ("997,855 gaussians, 163.6 MB, vs Brush's 246,838 /
   * 37.5 MB") when it was only the ceiling nobody had set. Told to stop at
   * Brush's realised count instead, the same session trains to 252,975
   * gaussians in 41.5 MB — within 6% of Brush's file, not 4x it.
   *
   * Unlike Brush's `--max-splats`, this is a TARGET: Spirula reached 997,922
   * of 1,000,000 and 252,975 of 253,021. That asymmetry is why matching the
   * two backends' realised counts means setting this one, never the other.
   */
  capMax?: number
  /** For testing: skip the real spawn and treat these results as the Spirula run. */
  _spawn?: (
    bin: string,
    args: string[],
    env: Record<string, string>,
  ) => Promise<{ code: number; stderr: string; stdout?: string; timeoutReason?: string | null }>
  /** Provenance forwarded into the manifest. */
  provenance?: { sessionId: string; scanId?: string }
  /** Train on the session's accepted `pose-refine` poses, as `SplatTrainRunOptions.useRefinedPoses`. Off by default. */
  useRefinedPoses?: RefinedPosesChoice
  /**
   * Stops the run when it fires: the job pump passes its job's signal, so a job
   * it has given up on does not leave its child running (F-27).
   */
  signal?: AbortSignal
}

export interface SpirulaTrainResult extends Omit<SplatTrainResult, 'manifest'> {
  manifest: SpirulaTrainManifest
}

/**
 * Where an unconfigured install is looked for, in order, after PATH.
 *
 * The release is a single self-contained binary a developer unzips somewhere
 * user-local, and requiring an env var for the one layout everyone actually
 * uses turns a working box into a `skipped`. The absolute path that was
 * actually run is recorded in the manifest, so a fallback hit is never
 * ambiguous after the fact. The list is the shared table's
 * (runnerToolLookups, server/exec_probe.ts), kept exported under this name.
 */
export const FALLBACK_SPIRULA_BINS = runnerToolLookup('spirula').fallbacks

/** Spirula's Nerfstudio parser rejects 'PERSPECTIVE'; see this file's header. */
export const SPIRULA_CAMERA_MODEL = 'OPENCV' as const

/** Its own dataset dir, so the two backends never race on one transforms.json. */
const DATASET_SUBDIR = 'spirula-dataset'
const OUTPUT_SUBDIR = 'spirula-out'
const RUN_NAME = 'run'

/**
 * The Spirula binary: the option or SPIRULA_BIN, then `spirula` on PATH, then
 * FALLBACK_SPIRULA_BINS. When nothing is found it returns the explicit value or
 * the first documented path, so the skip names somewhere to put it.
 */
export async function resolveSpirulaBin(opts: SpirulaTrainRunOptions): Promise<string> {
  const lookup = runnerToolLookup('spirula')
  const location = await locateTool(lookup, { explicit: opts.spirulaBin })
  return location.path ?? lookup.fallbacks[0]
}

export function resolveSpirulaParams(
  opts: SpirulaTrainRunOptions,
  spirulaBin: string,
): SpirulaTrainManifest['params'] {
  return {
    spirulaBin,
    device: opts.device ?? process.env.SPIRULA_DEVICE ?? '',
    trainIters: opts.trainIters ?? intFromEnv('SPIRULA_TRAIN_ITERS', 15000),
    shDegree: opts.shDegree ?? intFromEnv('SPIRULA_SH_DEGREE', 2),
    preset: opts.preset ?? process.env.SPIRULA_PRESET ?? '3dgs',
    quality: opts.quality ?? process.env.SPIRULA_QUALITY ?? 'medium',
    capMax: opts.capMax ?? intFromEnv('SPIRULA_CAP_MAX', DEFAULT_MAX_SPLATS),
  }
}

/**
 * Assemble the Spirula CLI arguments.
 *
 * The preset is positional and must come first. `--output-dir-prefix` is given
 * absolute for the same reason Brush's `--export-path` is: a relative one is
 * resolved against a working directory this driver does not control, and the
 * cost of getting it wrong is a completed multi-minute train whose output the
 * finder cannot see.
 */
export function buildSpirulaArgs(
  datasetDir: string,
  outputPrefix: string,
  params: SpirulaTrainManifest['params'],
): string[] {
  const args = [
    'train',
    params.preset,
    '--data', datasetDir,
    '--data-format', 'nerfstudio',
    '--num-iterations', String(params.trainIters),
    '--sh-degree', String(params.shDegree),
    '--quality', params.quality,
    '--cap-max', String(params.capMax),
    '--output-dir-prefix', outputPrefix,
    '--output-dir-name', RUN_NAME,
    // Not options: a background job must never open a port or wait on a human.
    // --keep-viewer-alive defaults to 1, i.e. "stay running after training so
    // the result stays open in the viewer" — a WorldJob that never returns.
    '--disable-viewer', '1',
    '--keep-viewer-alive', '0',
  ]
  if (params.device) args.push('--device', params.device)
  return args
}

export async function runSpirulaTrain(opts: SpirulaTrainRunOptions): Promise<SpirulaTrainResult> {
  const spirulaBin = await resolveSpirulaBin(opts)
  const params = resolveSpirulaParams(opts, spirulaBin)
  const manifestPath = opts.manifestPath ??
    opts.outputPlyPath.replace(/\.splat\.ply$/, '') + '.splat-train.manifest.json'
  const started = Date.now()
  const sessionDir = resolve(opts.sessionDir)

  const baseManifest: SpirulaTrainManifest = {
    schemaVersion: 1,
    tool: 'spirula',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionDir,
    params,
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
  }

  if (!isValidSessionDir(sessionDir)) {
    return _finish(manifestPath, { ...baseManifest, status: 'error', error: 'invalid session directory' }, 2, 'invalid session directory')
  }

  // 1. Guard the binary before the dataset conversion — missing is a skip. The
  //    remediation names the download, not the repo: Spirula must NOT be built
  //    from source here (see this file's licensing header).
  const spirulaLookup = runnerToolLookup('spirula')
  const spirulaLocation = await locateTool(spirulaLookup, { explicit: params.spirulaBin })
  if (!spirulaLocation.found) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      ...toolSkip(spirulaLookup, spirulaLocation, 'Spirula binary'),
    }, 0, `spirula binary missing: ${params.spirulaBin}`)
  }

  // 2. Session → Nerfstudio dataset, with COLMAP auto-solve for a pose-less
  //    session: the policy splat_train.ts uses, from the same function
  //    (auto_poses.ts). Only the camera-model spelling and the dataset dir differ.
  const refined = await refinedPosesForTraining(sessionDir, opts.useRefinedPoses, opts.autoSolvePoses, { signal: opts.signal })
  const built = await buildDatasetWithAutoPoses({
    sessionDir,
    ...(refined?.ok ? { refinedPoses: refined.set } : {}),
    datasetDir: `${sessionDir}/${DATASET_SUBDIR}`,
    cameraModel: SPIRULA_CAMERA_MODEL,
  }, opts.autoSolvePoses, { signal: opts.signal })
  if (!built.ok) {
    return _finish(manifestPath, { ...baseManifest, ...built.failure.manifest }, built.failure.exitCode, built.failure.log)
  }
  const dataset = built.dataset
  baseManifest.frameCount = dataset.frameCount
  baseManifest.poseFrame = poseFrameOfDataset(dataset.posedFrames)
  if (dataset.blurFilter) baseManifest.blurFilter = dataset.blurFilter
  if (dataset.poseCoverage) baseManifest.poseCoverage = dataset.poseCoverage
  if (dataset.otherEpochFrames > 0) baseManifest.otherEpochFrames = dataset.otherEpochFrames
  if (dataset.depthSeed) baseManifest.depthSeed = dataset.depthSeed
  if (refined) baseManifest.refinedPoses = refinedPoseUse(refined, dataset.refinedFrames)

  // 3. Spawn Spirula headless, into an empty run folder: whatever is in it afterwards is this run's. The folder is
  //    this driver's own (under the session's spirula-dataset), and the last run's splat was landed in scans/ already.
  const outputPrefix = `${dataset.datasetDir}/${OUTPUT_SUBDIR}`
  const runDir = `${outputPrefix}/${RUN_NAME}`
  const args = buildSpirulaArgs(dataset.datasetDir, outputPrefix, params)
  try {
    await fs.rm(runDir, { recursive: true, force: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `could not clear the last run's output ${runDir}: ${msg}`,
      remediation: `Remove ${runDir} by hand, then re-run splat-train.`,
    }, 2, msg)
  }

  let spawnResult: { code: number; stderr: string; stdout?: string; timeoutReason?: string | null }
  try {
    spawnResult = opts._spawn
      ? await opts._spawn(params.spirulaBin, args, {})
      : await defaultSpawn(params.spirulaBin, args, opts.signal)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return _finish(manifestPath, { ...baseManifest, status: 'error', error: `spirula spawn failed: ${msg}` }, 3, msg)
  }

  // Spirula splits its streams: the device list and the per-step progress go to
  // stdout, and only the diagnosis goes to stderr (measured — feeding it a
  // PERSPECTIVE dataset prints exactly one stderr line, "error: NerfstudioParser:
  // unsupported camera model PERSPECTIVE", and exits 1). So stderr is the right
  // thing to condense, exactly as for Brush; stdout is the fallback for the case
  // where a run dies with an empty stderr, which would otherwise put "spirula
  // exited N" and nothing else in the one durable record of the run.
  const diagnosis = spawnResult.stderr.trim() || (spawnResult.stdout ?? '')

  // Spirula's own record of the run, when this build writes one. It outranks the exit code both ways.
  const runRecord = await readSpirulaRunRecord(runDir)
  if (runRecord) baseManifest.run = runRecord
  const recordedComplete = runRecord?.status === 'completed' && runRecord.finalCheckpoint !== false
  const outcome = spawnResult.timeoutReason
    ? `${spawnResult.timeoutReason} and was stopped`
    : `exited ${spawnResult.code}`

  if (spawnResult.code !== 0 && !recordedComplete) {
    const tail = stderrTail(diagnosis)
    const recorded = runRecord ? ` (its run record: ${describeRunRecord(runRecord)})` : ''
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: (tail ? `spirula ${outcome}: ${tail}` : `spirula ${outcome}`) + recorded,
      remediation:
        'Read the message above — it is Spirula\'s own. Re-run the same command by hand to see the full log: ' +
        `${params.spirulaBin} ${args.join(' ')} (see docs/pipelines/splat-train.md — Backends).`,
      timing: { elapsedMs: Date.now() - started },
    }, spawnResult.code, diagnosis)
  }
  if (runRecord && !recordedComplete) {
    // Exit 0, and Spirula says the run did not finish: its newest save is a splat of part of the training.
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `spirula exited 0 but its run record says the run did not complete: ${describeRunRecord(runRecord)}`,
      remediation:
        `Read ${runDir}/run.json and the run log it names, then re-run splat-train. ` +
        `By hand: ${params.spirulaBin} ${args.join(' ')}.`,
      timing: { elapsedMs: Date.now() - started },
    }, spawnResult.code, diagnosis)
  }
  // A non-zero exit after a run Spirula records as complete: the 2026.11.27 macOS build exits 134 after its last save.
  const exitWarning = spawnResult.code !== 0
    ? `spirula ${outcome} after its run record marked the run completed with its final checkpoint saved; the splat was kept`
    : undefined

  // 4. Locate the run's splat PLY, in either layout.
  const exported = await findSpirulaPly(runDir)
  if (!exported) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      ...(exitWarning ? { exitWarning } : {}),
      error: `spirula ${outcome} but produced no splat PLY under ${runDir}`,
      remediation:
        `Spirula trained but nothing landed. 2026.11.27 and later save ${RUN_NAME}.ply beside config.json ` +
        `(${RUN_NAME}_step-<9 digits>.ply when every save is kept); earlier builds save step-<9 digits>.ckpt/splat.ply. ` +
        `Check for one elsewhere (\`find ${sessionDir} -name '*.ply' -newer ${dataset.transformsPath}\`); ` +
        'a stray one means --output-dir-prefix was resolved against a different working directory.',
      timing: { elapsedMs: Date.now() - started },
    }, spawnResult.code, diagnosis)
  }

  // 5. Land the .ply into SCANS_DIR and count gaussians.
  let plyBytes: Uint8Array
  try {
    plyBytes = await readBytes(exported.path)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `could not read exported ply: ${msg}`,
      timing: { elapsedMs: Date.now() - started },
    }, spawnResult.code, diagnosis)
  }
  // Zero gaussians (or an unreadable header) is a failed run, not a small one —
  // see the identical gate in splat_train.ts for why `?? 0` flowing into an
  // `ok` manifest was the bug rather than the fallback.
  const countedGaussians = countPlyVertices(plyBytes)
  if (countedGaussians === null || countedGaussians === 0) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      gaussianCount: countedGaussians ?? undefined,
      error: countedGaussians === null
        ? `spirula wrote ${exported.path} but it has no readable PLY header`
        : 'spirula wrote a PLY with 0 gaussians',
      remediation:
        'The trainer ran to completion and produced nothing usable. Check that the dataset actually ' +
        `had posed images (\`${dataset.transformsPath}\`, ${dataset.frameCount} frame(s)), then re-run ` +
        `by hand to see the full log: ${params.spirulaBin} ${args.join(' ')}.`,
      timing: { elapsedMs: Date.now() - started },
    }, spawnResult.code, diagnosis)
  }
  const gaussianCount = countedGaussians
  await fs.writeFile(opts.outputPlyPath, plyBytes)

  const quality = await measureSplatQuality({
    plyPath: opts.outputPlyPath,
    seedPlyPath: dataset.depthSeed ? undefined : dataset.seedPlyPath,
    sessionDir,
    scaleFrame: scaleFrameOf(dataset.posedFrames),
    poseSource: dataset.poseCoverage?.source,
  })

  const manifest: SpirulaTrainManifest = {
    ...baseManifest,
    status: 'ok',
    ...(exitWarning ? { exitWarning } : {}),
    plyPath: opts.outputPlyPath.split(/[\\/]/).pop(),
    gaussianCount,
    ...(quality
      ? {
        quality,
        ...(quality.degenerate ? { remediation: degenerateSplatRemediation(quality) } : {}),
      }
      : { qualityError: `could not measure ${opts.outputPlyPath}: unreadable PLY` }),
    timing: { elapsedMs: Date.now() - started },
  }
  await writeManifest(manifestPath, manifest)

  return {
    status: 'ok',
    manifest,
    plyPath: opts.outputPlyPath,
    gaussianCount,
    ...(quality ? { quality } : {}),
    log: diagnosis,
    exitCode: spawnResult.code,
  }
}

/**
 * The run's splat PLY, in whichever layout the build wrote:
 *
 *   1. `<run>.ply` beside config.json, the latest save (2026.11.27 and later);
 *   2. the highest `<run>_step-<n>.ply`, when every save is kept (the same builds);
 *   3. the highest `step-<n>.ckpt/splat.ply` (earlier builds).
 *
 * `step` is null for the first, whose name carries none. Spirula defaults
 * `--save-only-latest-checkpoint 1`, so in practice one save survives; the
 * flag is settable and a resumed run leaves several, so the step decides
 * rather than trusting there to be one.
 */
export async function findSpirulaPly(runDir: string): Promise<{ path: string; step: number | null } | null> {
  let entries: Dirent[]
  try {
    entries = await fs.readdir(runDir, { withFileTypes: true })
  } catch {
    return null
  }
  const latest = `${runDir}/${RUN_NAME}.ply`
  if (await isFile(latest)) return { path: latest, step: null }

  const stepRe = new RegExp(`^${RUN_NAME}_step-(\\d+)\\.ply$`)
  let best: { path: string; step: number } | null = null
  for (const entry of entries) {
    const m = entry.name.match(stepRe)
    if (!m) continue
    const path = `${runDir}/${entry.name}`
    if (!(await isFile(path))) continue
    const step = Number(m[1])
    if (!best || step >= best.step) best = { path, step }
  }
  if (best) return best

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const m = entry.name.match(/^step-(\d+)\.ckpt$/)
    if (!m) continue
    const path = `${runDir}/${entry.name}/splat.ply`
    if (!(await isFile(path))) continue
    const step = Number(m[1])
    if (!best || step >= best.step) best = { path, step }
  }
  return best
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * `<run dir>/run.json`, or null when the build wrote none (before 2026.11.27) or it cannot be read. Only `status` is
 * required; the other fields are kept when they have the documented type (docs/run-records.md upstream).
 */
export async function readSpirulaRunRecord(runDir: string): Promise<SpirulaRunRecord | null> {
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(`${runDir}/run.json`, 'utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.status !== 'string' || !r.status) return null
  const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const finalStep = count(r.final_step)
  const numIterations = count(r.num_iterations)
  return {
    status: r.status,
    ...(typeof r.error === 'string' && r.error ? { error: r.error } : {}),
    ...(typeof r.final_checkpoint === 'boolean' ? { finalCheckpoint: r.final_checkpoint } : {}),
    ...(finalStep !== undefined ? { finalStep } : {}),
    ...(numIterations !== undefined ? { numIterations } : {}),
    ...(typeof r.spirula_version === 'string' && r.spirula_version ? { spirulaVersion: r.spirula_version } : {}),
  }
}

/** One clause for a manifest: "stopped at step 9000 of 15000: out of memory". */
function describeRunRecord(record: SpirulaRunRecord): string {
  const steps = record.finalStep !== undefined
    ? ` at step ${record.finalStep}${record.numIterations !== undefined ? ` of ${record.numIterations}` : ''}`
    : ''
  const checkpoint = record.status === 'completed' && record.finalCheckpoint === false ? ', without its final checkpoint' : ''
  return `${record.status}${steps}${checkpoint}${record.error ? `: ${record.error}` : ''}`
}

/** Three hours, the same ceiling as Brush: both are whole-scene trainers on the one GPU. Untuned. */
const DEFAULT_SPIRULA_TIMEOUT_MS = 3 * 60 * 60 * 1000

async function defaultSpawn(
  bin: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ code: number; stderr: string; stdout: string; timeoutReason: string | null }> {
  const output = await runWithDeadline(
    bin,
    { args, stdout: 'piped', stderr: 'piped' },
    budgetFromEnv('SPIRULA_TIMEOUT_MS', DEFAULT_SPIRULA_TIMEOUT_MS),
    KILL_GRACE_MS,
    signal,
  )
  return {
    code: output.code,
    stderr: new TextDecoder().decode(output.stderr).trim(),
    stdout: new TextDecoder().decode(output.stdout).trim(),
    timeoutReason: output.timeoutReason,
  }
}

async function writeManifest(path: string, manifest: SpirulaTrainManifest): Promise<void> {
  await writeRunnerManifest(path, manifest, 'spirula-train')
}

async function _finish(
  manifestPath: string,
  manifest: SpirulaTrainManifest,
  exitCode: number,
  log: string,
): Promise<SpirulaTrainResult> {
  const out = await finishRun(manifestPath, manifest, exitCode, log, 'spirula-train')
  return { ...out, status: manifest.status as SplatTrainStatus }
}
