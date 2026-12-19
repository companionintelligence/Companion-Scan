/** Same photos, fresh worker per model. Never replace the operator's current mask artifact. */
import { copyFile, lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { maskKeyframes, runGroundedSam2 } from '../server/grounded_sam2.ts'
import { isMaskEngine, MASK_ENGINES } from '../src/shared/mask-engines.ts'

export async function benchmark(source, ids, run = runGroundedSam2) {
  if (!source || !ids.length || !ids.every(isMaskEngine) || new Set(ids).size !== ids.length) {
    throw new Error('Usage: npm run bench:masks -- <session-folder> <engine> [engine...]\nChoose from ' +
      MASK_ENGINES.map(e => e.id).join(', '))
  }
  const { frames } = await maskKeyframes(source, 16, false)
  if (!frames.length) throw new Error('No keyframes in the selected folder.')
  const dir = await mkdtemp(join(tmpdir(), 'scan-mask-bench-'))
  try {
    // Deliberately exclude depth, poses, user edits and existing outputs. This isolates image performance.
    for (const name of frames) {
      const src = join(source, name)
      const file = await lstat(src)
      if (!file.isFile() || file.size > 32 * 1024 * 1024) throw new Error('Choose regular photos up to 32 MiB.')
      await copyFile(src, join(dir, name))
    }
    const rows = []
    for (const engine of ids) {
      const start = performance.now()
      try {
        const result = await run(dir, { engine, threshold: 0.3, maxFrames: frames.length })
        const wallMs = Math.round(performance.now() - start)
        if (result.status !== 'ok') rows.push({ engine, ...result })
        else rows.push({ engine, status: 'ok', device: result.device, frames: result.frames,
          medianFrameMs: result.medianFrameMs, wallMs, masks: result.instances })
      } catch (e) {
        rows.push({ engine, status: 'failed', message: e.message })
      }
    }
    return rows
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const rows = await benchmark(process.argv[2], process.argv.slice(3))
    console.log(JSON.stringify(rows, null, 2))
    if (rows.some(r => r.status !== 'ok')) process.exitCode = 1
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
