/** Keep candidate geometry local. Only selected keyframes are submitted for masks. */
import { fileURLToPath } from 'node:url'
import { sessionKeyframes } from './panoptic/panoptic_scan.ts'
import { REPO_ROOT } from './repo-root.ts'
import { KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { sampleEvenly } from './sample_even.ts'
import { REPO_WORKER } from './subprocess.ts'

const WORKER = fileURLToPath(new URL('scripts/indoor_sampling.py', REPO_ROOT))

/**
 * Start with disjoint pairs of overlapping RGB-D views. Run inference once
 * on the first of each pair, then spend the remaining budget revisiting
 * unconfirmed masks. Return in capture order for deterministic final fusion.
 */
export async function indoorSamples(
  sessionDir: string, limit: number, python: string, signal: AbortSignal,
  anchors: (names: string[]) => Promise<string>,
): Promise<{ frames: string[], sampling: string }> {
  signal.throwIfAborted()
  const files = await sessionKeyframes(sessionDir, Infinity)
  const even = () => ({ frames: sampleEvenly(files, limit), sampling: 'even' })
  if (files.length <= limit || limit < 2) return even()
  const candidates = sampleEvenly(files, 128)
  const count = Math.floor(limit / 2)
  async function select(expected: number, evidence?: string): Promise<string[] | null> {
    try {
      const args = [WORKER, sessionDir, String(limit), ...candidates, ...(evidence ? ['--anchors', evidence] : [])]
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
  if (!initial) return even()
  signal.throwIfAborted()
  // Propagate model failures, including a missing worker. Sampling is optional, inference is not.
  const evidence = await anchors([...initial])
  signal.throwIfAborted()
  const frames = await select(limit, evidence)
  if (frames && initial.every(name => frames.includes(name))) return { frames, sampling: 'adaptive' }
  // The manifest may have changed during inference. Keep every completed anchor.
  const rest = sampleEvenly(files.filter(name => !initial.includes(name)), limit - initial.length)
  const chosen = new Set([...initial, ...rest])
  return { frames: files.filter(name => chosen.has(name)), sampling: 'anchors-even' }
}
