import { join } from 'node:path'
import { link, lstat, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import type { SplatHoldoutScores } from '../../src/world/types.ts'

type Fit = {
  status: string
  sessionId?: string
  quality?: { degenerate?: boolean }
  holdout?: SplatHoldoutScores
  evaluationSet?: string
}
type Candidate = { status: string; manifest: Fit; compressedPlyPath?: string }

// Compare only the same lenses, views, image bytes and resolution. A different
// walk, changed poses or an unscored model is not evidence of an improvement.
export function regression(old: Fit, fresh: Fit): string | undefined {
  if (fresh.quality?.degenerate) return 'The new model failed its geometry checks.'
  if (old.status !== 'ok' || old.quality?.degenerate) return
  const a = old.holdout, b = fresh.holdout
  if (!a) return
  if (!b || (old.evaluationSet && !fresh.evaluationSet))
    return 'The previous fit has check photos. Enable photo checks before retraining.'
  if (!old.evaluationSet || old.evaluationSet !== fresh.evaluationSet) return
  if ((a.psnr != null && b.psnr == null) || (a.ssim != null && b.ssim == null) ||
      (a.detail && !b.detail)) return 'The new fit did not finish the same photo checks.'
  if ((a.psnr != null && b.psnr != null && b.psnr < a.psnr - .25) ||
      (a.ssim != null && b.ssim != null && b.ssim < a.ssim - .005) ||
      (a.detail && b.detail && b.detail.patchErrorPct > a.detail.patchErrorPct + 1))
    return 'The new fit lost detail on the same check photos.'
}

async function regular(file: string) {
  try {
    if (!(await lstat(file)).isFile()) throw Error('Unexpected splat output type')
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}

// Keep the live files available throughout training. A failed, skipped or
// cancelled retrain must not overwrite even the old manifest. Prepare all
// outputs first and roll back publication on filesystem errors.
export async function stagedTrain<T extends Candidate>(dir: string, base: string,
  signal: AbortSignal | undefined, train: (stem: string) => Promise<T>,
  beginPublish?: () => Promise<void>, onPublish?: (result:T) => Promise<void>): Promise<T & { keptPrevious?: boolean }> {
  if (!base || /[/\\\0]/.test(base) || base === '.' || base === '..') throw Error('Invalid splat name')
  const folder = await mkdtemp(join(dir, '.fit-'))
  const stem = join(folder, base)
  const live = join(dir, base)
  const manifest = '.splat-train.manifest.json'
  try {
    const result = await train(stem)
    signal?.throwIfAborted()
    const previous = await regular(live+'.splat.ply')
    if (previous) {
      // A skip (no trainer on this server, say) says why as a first training's does and leaves the live files as they are.
      // The manifest beside the scan is then still the previous fit's, which the caller must not offer as this run's.
      if (result.status === 'skipped') return { ...result, keptPrevious: true }
      if (result.status !== 'ok') throw Error('Retraining did not produce a model. Kept the previous splat.')
      const old: Fit = await readFile(live+manifest,'utf8').then(s => JSON.parse(s)).catch(() => ({status:'unknown'}))
      const reason = regression(old ?? {status:'unknown'}, result.manifest)
      if (reason) throw Error(reason + ' Kept the previous splat.')
    }
    const files = [...(result.status === 'ok' ? ['.splat.ply'] : []),
      ...(result.compressedPlyPath ? ['.compressed.ply'] : []),
      ...(await regular(stem+'.splat-train.log') ? ['.splat-train.log'] : []), manifest]
    const backups = new Set<string>()
    const backup = await mkdtemp(join(folder,'previous-'))
    for (const ext of files) {
      if (!await regular(stem+ext)) throw Error('Incomplete splat outputs')
      if (await regular(live+ext)) {
        await link(live+ext, join(backup,'file'+ext))
        backups.add(ext)
      }
    }
    await beginPublish?.()
    const changed: string[] = []
    try {
      for (const ext of files) {
        signal?.throwIfAborted()
        await rename(stem+ext, live+ext)
        changed.push(ext)
      }
      signal?.throwIfAborted()
      await onPublish?.(result)
    } catch (e) {
      for (const ext of changed.reverse()) {
        if (backups.has(ext)) await rename(join(backup,'file'+ext),live+ext)
        else await rm(live+ext,{force:true})
      }
      throw e
    }
    if (result.status === 'ok' && !files.includes('.splat-train.log')) await rm(live+'.splat-train.log',{force:true}).catch(()=>{})
    return result
  } finally {
    await rm(folder,{recursive:true,force:true})
  }
}

// The destination paths are internal only. This digest lets later fits tell
// whether they scored the same held-out photographs under the same calibration.
export async function evaluationSet(dataset: string, frames: number, resolution: number,
                                    every: number, signal?: AbortSignal): Promise<string | undefined> {
  if (frames < every || frames > 512 || every < 1) return
  const { createHash } = await import('node:crypto')
  const hash = createHash('sha256').update(JSON.stringify([resolution, frames, every]))
  const data = JSON.parse(await readFile(join(dataset, 'transforms.json'), 'utf8'))
  if (!Array.isArray(data.frames) || data.frames.length !== frames) return
  for (let i = 0; i < frames; i += every) {
    signal?.throwIfAborted()
    const row = data.frames[i]
    if (!/^images\/kf-\d{1,8}\.jpg$/.test(row.file_path)) return
    hash.update(JSON.stringify(row))
    hash.update(await readFile(join(dataset, row.file_path), { signal }))
  }
  return hash.digest('hex')
}
