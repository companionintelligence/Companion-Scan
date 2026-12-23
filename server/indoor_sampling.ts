/** Keep candidate geometry local. Only selected keyframes are submitted for masks. */
import { fileURLToPath } from 'node:url'
import { sessionKeyframes } from './panoptic/panoptic_scan.ts'
import { REPO_ROOT } from './repo-root.ts'
import { KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { prioritizeViews, type Attention } from './compute/view_priority.ts'
import { sampleEvenly } from './sample_even.ts'
import { REPO_WORKER } from './subprocess.ts'

const WORKER = fileURLToPath(new URL('scripts/indoor_sampling.py', REPO_ROOT))

/** One-pass pooled fixed-vocabulary jobs use the same priorities without a second model call. */
export async function pooledMaskSample(dir: string, limit: number, fallback: string[], signal: AbortSignal) {
  const files = await sessionKeyframes(dir, Infinity)
  const plan = await prioritizeViews(dir, files, limit).catch(() => undefined)
  signal.throwIfAborted()
  if (!plan?.priorities.length) return { frames:fallback, sampling:'even', attention:undefined }
  const frames = plan.sample(limit)
  return { frames, sampling:'priority', attention:plan.describe(frames) }
}

/**
 * Start with disjoint pairs of overlapping RGB-D views. Run inference once
 * on the first of each pair, then spend the remaining budget revisiting
 * unconfirmed masks. Return in capture order for deterministic final fusion.
 */
export async function indoorSamples(
  sessionDir: string, limit: number, python: string, signal: AbortSignal,
  anchors: (names: string[]) => Promise<string>, pooled = false,
): Promise<{ frames: string[], sampling: string, attention?: Attention }> {
  signal.throwIfAborted()
  const files = await sessionKeyframes(sessionDir, Infinity)
  const even = () => ({ frames: sampleEvenly(files, limit), sampling: 'even' })
  if (files.length <= limit || limit < 2) return even()
  const plan = pooled ? await prioritizeViews(sessionDir, files, limit).catch(() => undefined) : undefined
  signal.throwIfAborted()
  function selected(frames: string[], sampling: string) {
    const attention = plan?.describe(frames)
    return {frames,sampling,...(attention ? {attention} : {})}
  }
  function fallback() {
    return plan?.priorities.length ? selected(plan.sample(limit), 'priority') : even()
  }
  // The RGB-D selector cannot succeed if the manifest has no depth.
  if (plan && !plan.anyDepth) return fallback()
  const candidates = plan?.sample(128) ?? sampleEvenly(files, 128)
  const count = Math.floor(limit / 2)
  async function select(expected: number, evidence?: string): Promise<string[] | null> {
    try {
      const args = [WORKER, sessionDir, String(limit), ...candidates,
        ...(plan?.priorities.length ? ['--priority', ...plan.priorities] : []), ...(evidence ? ['--anchors', evidence] : [])]
      const result = await runWithDeadline(python, {
        ...REPO_WORKER, args, stdout: 'piped', stderr: 'piped',
        env: { OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
      }, 20_000, KILL_GRACE_MS, signal)
      signal.throwIfAborted()
      if (!result.success || result.timeoutReason || result.stdout.length > 8192) return null
      const picks: unknown = JSON.parse(new TextDecoder().decode(result.stdout))
      if (!Array.isArray(picks) || picks.length !== expected || new Set(picks).size !== expected ||
          !picks.every(name => candidates.includes(name))) return null
      return candidates.filter(name => picks.includes(name))
    } catch {
      signal.throwIfAborted()
      return null
    }
  }
  const initial = await select(count)
  if (!initial) return fallback()
  signal.throwIfAborted()
  // Propagate model failures, including a missing worker. Sampling is optional, inference is not.
  const evidence = await anchors([...initial])
  signal.throwIfAborted()
  const frames = await select(limit, evidence)
  if (frames && initial.every(name => frames.includes(name))) return selected(frames, 'adaptive')
  // The manifest may have changed during inference. Keep every completed anchor.
  const rest = sampleEvenly(files.filter(name => !initial.includes(name)), limit - initial.length)
  const chosen = new Set([...initial, ...rest])
  return selected(files.filter(name => chosen.has(name)), 'anchors-even')
}
