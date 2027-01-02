/** Optional CPU worker. No capture paths, images or user-provided command arguments. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSurfaceFit, type SurfaceFit } from '../../src/world/register-proposal.ts'
import { REPO_WORKER } from '../subprocess.ts'
import { runWithDeadline } from '../run_with_deadline.ts'
import { transformPositions } from './scan_match.ts'

// Keep at least half the reported capacity free on large hosts. The
// operator can further limit ray queries when several workers share a host.
export function rayThreadLimit(task: 'align' | 'fuse', capacity: number, limit?: string): string {
  if (capacity <= 1 || limit === '1') return '1'
  if (task === 'fuse' && capacity >= 8 && (limit === undefined || limit === '4')) return '4'
  return '2'
}

export async function withGeometry<T>(python: string, task: 'align' | 'fuse', signal: AbortSignal | undefined,
  prepare: (dir: string) => Promise<void>, read: (dir: string, checkpoint?: 'base' | 'detail') => Promise<T>, workspace = tmpdir(),
  run = runWithDeadline): Promise<T | undefined> {
  if (!isAbsolute(python) || signal?.aborted) return
  const dir = await mkdtemp(join(workspace, 'scan-geometry-'))
  try {
    await prepare(dir)
    const script = fileURLToPath(new URL('../../scripts/open3d_geometry.py', import.meta.url))
    signal?.throwIfAborted()
    const result = await run(python, {
      ...REPO_WORKER, args: [script, task], cwd: dir, stdout: 'null', stderr: 'null', clearEnv: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
        HOME: dir, TMPDIR: dir, USERPROFILE: dir, TEMP: dir, TMP: dir,
        SCAN_OPEN3D_RAY_THREADS: rayThreadLimit(task, availableParallelism(), process.env.SCAN_OPEN3D_RAY_THREADS),
        OMP_NUM_THREADS: '2', OPENBLAS_NUM_THREADS: '1', PYTHONNOUSERSITE: '1',
      },
    }, task === 'align' ? 45000 : 90000, undefined, signal)
    if (signal?.aborted) return
    const checkpoint = task === 'fuse' && result.timeoutReason?.startsWith('timed out after ')
    if (!checkpoint && (!result.success || result.timeoutReason)) return
    // Partial files in the worker root are unsafe even when the kill races exit.
    if (checkpoint) {
      // Both reads go through the same bounds, index and colour checks.
      // Never use a partial folder, or a snapshot from a previous job.
      try {
        const detail = await read(join(dir, 'checkpoint-detail'), 'detail')
        if (!signal?.aborted) return detail
        return
      } catch {
        if (signal?.aborted) return
      }
    }
    const value = checkpoint ? await read(join(dir, 'checkpoint'), 'base') : await read(dir)
    if (!signal?.aborted) return value
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}

export type RefineSurface = (moving: ArrayLike<number>, reference: ArrayLike<number>, seed: number[]) => Promise<SurfaceFit | undefined>

export function surfaceRefiner(python: string, signal?: AbortSignal): RefineSurface {
  return async (moving, reference, seed) => {
    if ([moving, reference].some(x => x.length % 3 || x.length < 1800 || x.length > 750000)) return
    return withGeometry(python, 'align', signal, async dir => {
      await writeFile(join(dir, 'moving.f32'), new Uint8Array(transformPositions(moving, seed).buffer))
      await writeFile(join(dir, 'reference.f32'), new Uint8Array(Float32Array.from(reference).buffer))
    }, async dir => readSurfaceFit(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')), seed))
  }
}
