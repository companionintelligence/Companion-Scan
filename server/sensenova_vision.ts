/**
 * SenseNova-Vision worker driver.
 *
 * Keeps the heavyweight Python runtime outside the server process. The
 * worker follows the upstream public entrypoint and produces a structured
 * result even when the optional checkout/model are not installed yet.
 */
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { SENSOR_DEPTH_FILE_RE } from './keyframe_sensor_depth.ts'
import { sampleEvenly } from './sample_even.ts'
import { budgetFromEnv, KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { underExitWithParent } from './subprocess.ts'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { senseInputs, validateSenseOutputs, type SenseNovaEvidence } from './sensenova_artifacts.ts'

/** One hour: a recon3d pass over eight keyframes is minutes on a GPU. Untuned. */
const DEFAULT_SENSENOVA_TIMEOUT_MS = 60 * 60 * 1000

export type SenseNovaTask = 'recon3d' | 'camera_pose' | 'depth' | 'normal' | 'bbox_detection' | 'pan_seg'

export interface SenseNovaVisionRunOptions {
  sessionDir: string
  outputDir: string
  task: SenseNovaTask
  query?: string
  repoDir?: string
  modelPath?: string
  bashBin?: string
  maxImages?: number
  /**
   * Stops the run when it fires: the job pump passes its job's signal, so a job
   * it has given up on does not leave its child running (F-27).
   */
  signal?: AbortSignal
}

export interface SenseNovaVisionResult {
  status: 'ok' | 'skipped' | 'error'
  task: SenseNovaTask
  outputDir: string
  files: string[]
  evidence?: SenseNovaEvidence
  log: string
  error?: string
  remediation?: string
}

const TASKS = new Set<SenseNovaTask>(['recon3d', 'camera_pose', 'depth', 'normal', 'bbox_detection', 'pan_seg'])

export function senseNovaTask(value: unknown): SenseNovaTask {
  return typeof value === 'string' && TASKS.has(value as SenseNovaTask) ? value as SenseNovaTask : 'recon3d'
}

export async function runSenseNovaVision(opts: SenseNovaVisionRunOptions): Promise<SenseNovaVisionResult> {
  const repoDir = opts.repoDir ?? process.env.SENSENOVA_DIR ?? ''
  const modelPath = opts.modelPath ?? process.env.SENSENOVA_MODEL_PATH ?? ''
  const bashName = opts.bashBin ?? process.env.SENSENOVA_BASH ?? 'bash'
  const launcher = `${repoDir}/scripts/run_sensenova_vision.sh`
  const useWsl = /(?:^|[\\/])wsl(?:\.exe)?$/i.test(bashName)
  const base = { task: opts.task, outputDir: opts.outputDir, files: [] as string[] }

  // Every tool resolves through the table GET /capabilities reports
  // (runnerToolLookups, server/exec_probe.ts), so the report and the job agree.
  if (!repoDir || !modelPath) {
    return { ...base, status: 'skipped', log: '', remediation: runnerToolLookup('sensenova-dir').remediation }
  }
  if (!(await exists(launcher))) {
    return { ...base, status: 'skipped', log: '', remediation: `SenseNova launcher not found at ${launcher}.` }
  }
  // A bare name is looked up on PATH, as a shell would. fs.stat on the bare
  // name checks the server's working directory instead, which is why this
  // driver used to skip on every Linux default (see exec_probe.ts).
  const bashLocation = await locateTool(runnerToolLookup('sensenova-bash'), { explicit: bashName })
  const bashBin = bashLocation.found ? bashLocation.path ?? null : null
  if (!bashBin) {
    // A value with a separator is a path, and PATH was never consulted for it.
    // Naming PATH there would send the operator to a fix they already applied.
    const isPath = /[\\/]/.test(bashName)
    return {
      ...base,
      status: 'skipped',
      log: '',
      remediation: isPath
        ? `SenseNova needs "${bashName}" to run its launcher, but no runnable file exists at that path. ` +
          'Install it, or correct SENSENOVA_BASH.'
        : `SenseNova needs "${bashName}" to run its launcher, but it was not found on PATH. ` +
          'Install it, or set SENSENOVA_BASH to its full path.',
    }
  }
  // A model path that names nothing is a missing tool, not a launcher failure.
  // Not checked through WSL: there the path may be one only WSL can see.
  if (!useWsl) {
    const modelLookup = runnerToolLookup('sensenova-model')
    const model = await locateTool(modelLookup, { explicit: modelPath })
    if (!model.found) {
      return { ...base, status: 'skipped', log: '', remediation: `SenseNova model not found at ${modelPath}. ${modelLookup.remediation}` }
    }
  }
  // Upstream caps poses at ten images. Do not attribute an unused frame to its result.
  const limit = opts.task === 'camera_pose' ? Math.min(opts.maxImages ?? 8, 10)
    : opts.task === 'recon3d' ? opts.maxImages ?? 8 : Math.min(opts.maxImages ?? 1, 1)
  const images = await sessionImages(opts.sessionDir, limit)
  if (images.length === 0) {
    return { ...base, status: 'skipped', log: '', remediation: 'This scan has no uploaded keyframes. Capture with keyframe streaming enabled.' }
  }

  let runDir: string | undefined
  let log = ''
  try {
    const inputs = await senseInputs(images)
    await fs.mkdir(opts.outputDir, { recursive: true })
    runDir = await fs.mkdtemp(join(opts.outputDir, 'run-'))
    const query = opts.query?.trim() || defaultQuery(opts.task)
    const runtimePath = (path: string): string => useWsl ? windowsPathToWsl(path) : path
    const args = useWsl
      ? ['--cd', runtimePath(repoDir), '--exec', 'bash', runtimePath(launcher), 'inference', opts.task, query, images.map(runtimePath).join(','), '--model_path', runtimePath(modelPath), '--output_dir', runtimePath(runDir)]
      : [launcher, 'inference', opts.task, query, images.join(','), '--model_path', modelPath, '--output_dir', runDir]
    // The launcher runs Python under bash, and is not this repo's, so it cannot watch its stdin as the repo's workers do:
    // it runs under server/exit_with_parent.ts, which watches it for them, in a process group of its own. A deadline kills
    // that group whole, the server stops it when the server stops, and it stops itself when the server is gone
    // (subprocess.ts). On Windows, through WSL or not, it runs as it is: there are no process groups there.
    const launch = underExitWithParent('sensenova', bashBin, args)
    const output = await runWithDeadline(launch.bin, {
      ...launch.options,
      cwd: repoDir,
      env: { MODEL_PATH: runtimePath(modelPath) },
      stdout: 'piped',
      stderr: 'piped',
    }, budgetFromEnv('SENSENOVA_TIMEOUT_MS', DEFAULT_SENSENOVA_TIMEOUT_MS), KILL_GRACE_MS, opts.signal)
    log = [new TextDecoder().decode(output.stdout), new TextDecoder().decode(output.stderr)].filter(Boolean).join('\n').trim()
    if (!output.success) {
      const error = output.timeoutReason
        ? `SenseNova ${output.timeoutReason} and was stopped`
        : `SenseNova exited ${output.code}`
      return { ...base, status: 'error', log, error }
    }
    const validated = await validateSenseOutputs(opts.task, runDir, inputs)
    const after = await senseInputs(images)
    if (after.some((image, i) => image.sha256 !== inputs[i]?.sha256)) throw new Error('SenseNova keyframes changed during inference')
    runDir = undefined // Retain only a completed run.
    return { ...base, status: 'ok', ...validated, log }
  } catch (error) {
    return { ...base, status: 'error', log, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (runDir) await fs.rm(runDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** WSL consumes Linux paths even when the server coordinator runs on Windows. */
function windowsPathToWsl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized)
  return match ? `/mnt/${match[1]!.toLowerCase()}/${match[2]}` : normalized
}

function defaultQuery(task: SenseNovaTask): string {
  if (task === 'bbox_detection') return 'bed, chair, table, sofa, tv, lamp, door, window'
  if (task === 'pan_seg') return 'floor, wall, ceiling, furniture, door, window'
  return ''
}

async function sessionImages(sessionDir: string, limit: number): Promise<string[]> {
  const entries: Array<{ name: string; path: string }> = []
  try {
    for (const entry of await fs.readdir(sessionDir, { withFileTypes: true })) {
      // A measured depth map beside a frame is a PNG, and not a picture (server/keyframe_sensor_depth.ts).
      if (entry.isFile() && /\.(jpe?g|png)$/i.test(entry.name) && !SENSOR_DEPTH_FILE_RE.test(entry.name)) entries.push({ name: entry.name, path: `${sessionDir}/${entry.name}` })
    }
  } catch { return [] }
  const sorted = entries.sort((a, b) => a.name.localeCompare(b.name))
  return sampleEvenly(sorted, limit).map(entry => entry.path)
}

async function exists(path: string): Promise<boolean> {
  try { await fs.stat(path); return true } catch { return false }
}
