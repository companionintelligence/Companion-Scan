/**
 * SplatKit splat-train driver: Companion Scan's own Metal trainer (mobile/ios/SplatKit, the `scan-splat-solve`
 * command), for a Scan server on an Apple silicon Mac. Same contract as splat_train.ts and spirula_train.ts, so
 * `_runSplatTrainJob` picks it with one branch.
 *
 * It reads the session folder as the server stores it (keyframes.jsonl and its JPEGs) and the phone's ARKit poses, so
 * there is no COLMAP solve and no dataset conversion. It trains in ARKit's world (metres, Y up) and writes the PLY
 * turned 180° about Z (mobile/ios/SplatKit/Sources/SplatSolve/Core/SplatGeometry.swift). The editor knows that from
 * `tool: 'splatkit'` and turns it back under the scan, so no splat-align fit places it (`poseFrame: 'capture'`).
 *
 * The command prints one JSON object a line on stdout, each with an `event`; `done` and `error` are the ones read here.
 * Its log goes to stderr and to solve.log in its output folder. That folder is kept when a run fails, and when a run
 * succeeds its log is copied beside the manifest as <base>.splat-train.log before the folder goes.
 *
 * Exit codes (mobile/ios/SplatKit/Sources/SplatSolveCLI/main.swift): 0 solved, 1 failed, 2 refused the capture,
 * 3 this Mac cannot solve (no Apple silicon, an incomplete build, a GPU that will not run it), 130 stopped. A 3 is a
 * `skipped` run like a missing command, since nothing is wrong with the capture; the others are errors.
 */

import * as fs from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { readBytes } from '../fs_util.ts'
import { budgetFromEnv, finishRun, KILL_GRACE_MS, runWithDeadline, writeRunnerManifest } from '../run_with_deadline.ts'
import { countPlyVertices, isValidSessionDir, stderrTail } from './splat_train.ts'
import { parsePlyHeader, plyShDegree } from './splat_ply_stats.ts'
import { SPLAT_HOLDOUT_EVERY, splatKitHoldout } from './splat_holdout.ts'
import type { SplatTrainResult, SplatTrainStatus } from './splat_train.ts'
import type { SplatTrainManifest } from '../../src/world/types.ts'

/** A High solve of a few hundred frames takes minutes; past this it is stuck. */
const DEFAULT_SPLATKIT_TIMEOUT_MS = 45 * 60 * 1000

/** The kept log is a few hundred lines a minute of solving. Past this its earliest lines are cut, so it cannot fill the scans folder. */
const MAX_KEPT_LOG_CHARS = 1_000_000

export type SplatKitTrainManifest = Omit<SplatTrainManifest, 'tool' | 'params'> & {
  tool: 'splatkit'
  params: {
    splatkitBin: string
    quality: 'standard' | 'high'
    /**
     * The spherical-harmonics degree the PLY holds, read from its header (plyShDegree), so the editor can size the raw
     * file before it asks for it. Absent when the header does not say. It is the file's degree, not the trainer's: the
     * trainer defaults to degree 2 and writes the file zero-filled to degree 3 (PLYWriter.swift), so a SplatKit PLY
     * reads 3 and weighs 248 bytes a gaussian whatever it trained at. The `done` line carries no degree to record.
     */
    shDegree?: number
  }
  /** Basename (relative to SCANS_DIR) of the command's log, kept beside this manifest when the run solved. */
  solveLog?: string
}

export interface SplatKitTrainRunOptions {
  /** Session directory (scans/sessions/<id>). Resolved to absolute on the way in. */
  sessionDir: string
  /** Absolute path where the final .ply should land (e.g. <SCANS>/<base>.splat.ply). */
  outputPlyPath: string
  /** Accepted for signature parity with runSplatTrain; this trainer writes no compressed variant. */
  outputCompressedPlyPath?: string
  manifestPath?: string
  /** The command. Falls back to env SPLATKIT_BIN, then the lookup's fallbacks. */
  splatkitBin?: string
  /** `--quality`. Falls back to env SPLATKIT_QUALITY, then 'high'. */
  quality?: 'standard' | 'high'
  /** Accepted for signature parity; the trainer uses the recorded poses, and the manifest says the refined ones were not used. */
  useRefinedPoses?: boolean
  /**
   * Hold every SPLAT_HOLDOUT_EVERY-th frame out of training and score the splat on them (`--holdout`). Off unless asked:
   * the splat then trains on 7 frames in 8. The scores go on the manifest as `holdout`, or `holdoutError` if it gave none.
   */
  evalHoldout?: boolean
  provenance?: { sessionId: string, scanId?: string }
  signal?: AbortSignal
  /** For testing: skip the real spawn. */
  _spawn?: (bin: string, args: string[]) => Promise<{ code: number, stderr: string, stdout: string, timeoutReason?: string | null }>
}

export interface SplatKitTrainResult extends Omit<SplatTrainResult, 'manifest'> {
  manifest: SplatKitTrainManifest
}

/** The command's last `done` or `error` line on stdout; other lines are progress. */
export function lastSplatKitEvent(stdout: string): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line) as Record<string, unknown>
      if (event['event'] === 'done' || event['event'] === 'error') found = event
    } catch {
      // Not one of its JSON lines.
    }
  }
  return found
}

export function buildSplatKitArgs(sessionDir: string, outDir: string, quality: 'standard' | 'high', holdoutEvery?: number): string[] {
  // --holdout only when asked: without it the arguments are what they were before it existed.
  const holdout = holdoutEvery ? ['--holdout', String(holdoutEvery)] : []
  // --exit-with-parent: a server that stops must not leave a solve running on the GPU.
  return ['--session', sessionDir, '--out', outDir, '--quality', quality, ...holdout, '--exit-with-parent']
}

function qualityFrom(value: string | undefined): 'standard' | 'high' {
  return value?.trim().toLowerCase() === 'standard' ? 'standard' : 'high'
}

export async function runSplatKitTrain(opts: SplatKitTrainRunOptions): Promise<SplatKitTrainResult> {
  const lookup = runnerToolLookup('splatkit')
  const location = await locateTool(lookup, { explicit: opts.splatkitBin })
  const bin = location.path ?? lookup.fallbacks[0]!
  const quality = opts.quality ?? qualityFrom(process.env.SPLATKIT_QUALITY)
  const stem = opts.outputPlyPath.replace(/\.splat\.ply$/, '')
  const manifestPath = opts.manifestPath ?? `${stem}.splat-train.manifest.json`
  // Beside the manifest. server/main.ts lists the suffix with the other sidecars, so the scan's deletion takes it too.
  const logPath = `${stem}.splat-train.log`
  const started = Date.now()
  const sessionDir = resolve(opts.sessionDir)
  const base: SplatKitTrainManifest = {
    schemaVersion: 1,
    tool: 'splatkit',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionDir,
    poseFrame: 'capture',
    params: { splatkitBin: bin, quality },
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
    // The command solves from the poses the phone recorded and refines them itself, so the ones a pose-refine job
    // accepted are not used. server/main.ts prints this on the job instead of letting the request pass unremarked.
    ...(opts.useRefinedPoses
      ? { refinedPoses: { used: false, frames: 0, reason: 'scan-splat-solve trains on the poses recorded at capture and refines them itself' } }
      : {}),
  }

  if (!isValidSessionDir(sessionDir)) {
    return finish(manifestPath, { ...base, error: 'invalid session directory' }, 2, 'invalid session directory')
  }
  // A log an earlier run of this scan left is not this run's.
  await fs.rm(logPath, { force: true })
  if (!location.found && !opts._spawn) {
    return finish(manifestPath, { ...base, status: 'skipped', ...toolSkip(lookup, location, 'SplatKit solver (scan-splat-solve)') }, 0, `splatkit missing: ${bin}`)
  }

  // A fresh folder of the driver's own: the command refuses a folder that holds anything.
  const outDir = join(sessionDir, `splatkit-out-${started}`)
  const args = buildSplatKitArgs(sessionDir, outDir, quality, opts.evalHoldout ? SPLAT_HOLDOUT_EVERY : undefined)
  let run: { code: number, stderr: string, stdout: string, timeoutReason?: string | null }
  try {
    run = opts._spawn ? await opts._spawn(bin, args) : await spawnSolver(bin, args, opts.signal)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return finish(manifestPath, { ...base, error: `scan-splat-solve spawn failed: ${msg}` }, 3, msg)
  }

  const event = lastSplatKitEvent(run.stdout)
  if (run.code === 3) {
    // "This Mac cannot solve". The capture is fine and a different machine or backend can solve it, so the job is skipped.
    const said = event?.['event'] === 'error' ? String(event['message'] ?? '').trim() : ''
    return finish(manifestPath, {
      ...base,
      status: 'skipped',
      skippedReason: said ? `scan-splat-solve cannot solve on this machine: ${said}` : 'scan-splat-solve cannot solve on this machine',
      remediation: `${lookup.remediation} SPLAT_BACKEND=brush switches back to Brush.`,
      timing: { elapsedMs: Date.now() - started },
    }, run.code, run.stderr)
  }
  if (run.code !== 0 || event?.['event'] !== 'done') {
    // Its own words when it has them (too few frames, no GPU), else the tail of its log.
    const said = event?.['event'] === 'error' ? String(event['message'] ?? event['code']) : stderrTail(run.stderr)
    const outcome = run.timeoutReason ? `${run.timeoutReason} and was stopped` : `exited ${run.code}`
    return finish(manifestPath, {
      ...base,
      error: said ? `scan-splat-solve ${outcome}: ${said}` : `scan-splat-solve ${outcome}`,
      remediation: `Read solve.log in ${outDir}. A walk needs at least 12 sharp frames and room to move round what it shows.`,
      timing: { elapsedMs: Date.now() - started },
    }, run.code, run.stderr)
  }

  let ply: Uint8Array
  try {
    ply = await readBytes(join(outDir, 'splat.ply'))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return finish(manifestPath, { ...base, error: `could not read splat.ply: ${msg}`, timing: { elapsedMs: Date.now() - started } }, run.code, run.stderr)
  }
  const gaussianCount = countPlyVertices(ply)
  if (!gaussianCount) {
    return finish(manifestPath, {
      ...base,
      error: 'scan-splat-solve wrote a PLY with no gaussians',
      remediation: `Read solve.log in ${outDir}.`,
      timing: { elapsedMs: Date.now() - started },
    }, run.code, run.stderr)
  }
  await fs.writeFile(opts.outputPlyPath, ply)
  // The command's own log, as it wrote it (its stderr, when it left none): how many frames it kept, what it solved and
  // trained, and the held-out scores. The scores' frame counts are read from it before it is cut to size.
  const log = await readSolveLog(outDir, run.stderr)
  const holdout = opts.evalHoldout ? splatKitHoldout(event, log) : null
  const solveLog = await keepLog(logPath, log)
  // The folder is this run's own and the splat and its log have been copied out of it.
  await fs.rm(outDir, { recursive: true, force: true })

  const frames = Number(event['frames'])
  // How many rows at the end of the PLY are the baked background, which splat-finish's clean-up must leave alone.
  const background = Number(event['background'])
  // What the file holds, from its header: the editor sizes a raw PLY from this before it requests it.
  const header = parsePlyHeader(ply)
  const shDegree = header ? plyShDegree(header) : null
  const manifest: SplatKitTrainManifest = {
    ...base,
    status: 'ok',
    ...(shDegree === null ? {} : { params: { ...base.params, shDegree } }),
    plyPath: opts.outputPlyPath.split('/').pop(),
    gaussianCount,
    ...(Number.isFinite(frames) ? { frameCount: frames } : {}),
    ...(Number.isInteger(background) && background >= 0 ? { backgroundCount: background } : {}),
    ...(solveLog ? { solveLog } : {}),
    ...holdout,
    timing: { elapsedMs: Date.now() - started },
  }
  await writeRunnerManifest(manifestPath, manifest, 'splatkit-train')
  return { status: 'ok', manifest, plyPath: opts.outputPlyPath, gaussianCount, log: run.stderr, exitCode: run.code }
}

/** The command's solve.log from its output folder, or `fallback` (what it wrote to stderr) when it left none. */
async function readSolveLog(outDir: string, fallback: string): Promise<string> {
  try {
    return await fs.readFile(join(outDir, 'solve.log'), 'utf8')
  } catch {
    return fallback
  }
}

/** Writes the log to `path`, cut to MAX_KEPT_LOG_CHARS from the front. Its basename, or undefined when there is nothing to keep or no room for it. */
async function keepLog(path: string, log: string): Promise<string | undefined> {
  if (!log.trim()) return undefined
  const cut = log.length > MAX_KEPT_LOG_CHARS
  const kept = cut ? `[the first ${log.length - MAX_KEPT_LOG_CHARS} characters of this log were cut]\n${log.slice(-MAX_KEPT_LOG_CHARS)}` : log
  try {
    await fs.writeFile(path, kept.endsWith('\n') ? kept : `${kept}\n`)
    return basename(path)
  } catch (e) {
    console.warn('[splatkit-train] could not keep the solve log:', e)
    return undefined
  }
}

async function spawnSolver(bin: string, args: string[], signal?: AbortSignal) {
  const output = await runWithDeadline(
    bin,
    { args, stdout: 'piped', stderr: 'piped' },
    budgetFromEnv('SPLATKIT_TIMEOUT_MS', DEFAULT_SPLATKIT_TIMEOUT_MS),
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

async function finish(manifestPath: string, manifest: SplatKitTrainManifest, exitCode: number, log: string): Promise<SplatKitTrainResult> {
  const out = await finishRun(manifestPath, manifest, exitCode, log, 'splatkit-train')
  return { ...out, status: manifest.status as SplatTrainStatus }
}
