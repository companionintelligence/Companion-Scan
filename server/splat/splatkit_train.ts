/**
 * SplatKit splat-train driver: Companion Scan's own Metal trainer (mobile/ios/SplatKit, the `scan-splat-solve`
 * command), for a Scan server on an Apple silicon Mac. Same contract as splat_train.ts and spirula_train.ts, so
 * `_runSplatTrainJob` picks it with one branch.
 *
 * It reads the session folder as the server stores it (keyframes.jsonl and its JPEGs) and the phone's ARKit poses, so
 * there is no COLMAP solve and no dataset conversion. It trains in ARKit's world (metres, Y up) and writes the PLY
 * turned 180° about Z (mobile/ios/SplatKit/Sources/SplatSolve/Core/SplatGeometry.swift). The editor knows that from
 * `tool: 'splatkit'` and turns it back under the scan, so no splat-align fit is needed to place it.
 *
 * The command prints one JSON object a line on stdout, each with an `event`; `done` and `error` are the ones read here.
 * Its log goes to stderr and to solve.log in its output folder, which is kept when a run fails.
 */

import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { locateTool, runnerToolLookup, toolSkip } from '../exec_probe.ts'
import { readBytes } from '../fs_util.ts'
import { budgetFromEnv, finishRun, KILL_GRACE_MS, runWithDeadline, writeRunnerManifest } from '../run_with_deadline.ts'
import { countPlyVertices, isValidSessionDir, stderrTail } from './splat_train.ts'
import { parsePlyHeader, plyShDegree } from './splat_ply_stats.ts'
import type { SplatTrainResult, SplatTrainStatus } from './splat_train.ts'
import type { SplatTrainManifest } from '../../src/world/types.ts'

/** A High solve of a few hundred frames takes minutes; past this it is stuck. */
const DEFAULT_SPLATKIT_TIMEOUT_MS = 45 * 60 * 1000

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
  /** Accepted for signature parity; the trainer uses the recorded poses. */
  useRefinedPoses?: boolean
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

export function buildSplatKitArgs(sessionDir: string, outDir: string, quality: 'standard' | 'high'): string[] {
  // --exit-with-parent: a server that stops must not leave a solve running on the GPU.
  return ['--session', sessionDir, '--out', outDir, '--quality', quality, '--exit-with-parent']
}

function qualityFrom(value: string | undefined): 'standard' | 'high' {
  return value?.trim().toLowerCase() === 'standard' ? 'standard' : 'high'
}

export async function runSplatKitTrain(opts: SplatKitTrainRunOptions): Promise<SplatKitTrainResult> {
  const lookup = runnerToolLookup('splatkit')
  const location = await locateTool(lookup, { explicit: opts.splatkitBin })
  const bin = location.path ?? lookup.fallbacks[0]!
  const quality = opts.quality ?? qualityFrom(process.env.SPLATKIT_QUALITY)
  const manifestPath = opts.manifestPath ?? opts.outputPlyPath.replace(/\.splat\.ply$/, '') + '.splat-train.manifest.json'
  const started = Date.now()
  const sessionDir = resolve(opts.sessionDir)
  const base: SplatKitTrainManifest = {
    schemaVersion: 1,
    tool: 'splatkit',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionDir,
    params: { splatkitBin: bin, quality },
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
  }

  if (!isValidSessionDir(sessionDir)) {
    return finish(manifestPath, { ...base, error: 'invalid session directory' }, 2, 'invalid session directory')
  }
  if (!location.found && !opts._spawn) {
    return finish(manifestPath, { ...base, status: 'skipped', ...toolSkip(lookup, location, 'SplatKit solver (scan-splat-solve)') }, 0, `splatkit missing: ${bin}`)
  }

  // A fresh folder of the driver's own: the command refuses a folder that holds anything.
  const outDir = join(sessionDir, `splatkit-out-${started}`)
  const args = buildSplatKitArgs(sessionDir, outDir, quality)
  let run: { code: number, stderr: string, stdout: string, timeoutReason?: string | null }
  try {
    run = opts._spawn ? await opts._spawn(bin, args) : await spawnSolver(bin, args, opts.signal)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return finish(manifestPath, { ...base, error: `scan-splat-solve spawn failed: ${msg}` }, 3, msg)
  }

  const event = lastSplatKitEvent(run.stdout)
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
  // The folder is this run's own and the splat has been copied out of it.
  await fs.rm(outDir, { recursive: true, force: true })

  const frames = Number(event['frames'])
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
    timing: { elapsedMs: Date.now() - started },
  }
  await writeRunnerManifest(manifestPath, manifest, 'splatkit-train')
  return { status: 'ok', manifest, plyPath: opts.outputPlyPath, gaussianCount, log: run.stderr, exitCode: run.code }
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
