/** Locate visible disagreement that a mean PSNR can hide. This measures RGB
 * residuals after resizing, not depth, physical scale, or the cause of an error. */
import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SplatHoldoutScores } from '../../src/world/types.ts'
import { SPLAT_HOLDOUT_EVERY } from './splat_holdout.ts'

type Detail = NonNullable<SplatHoldoutScores['detail']>

// Bound extra PNG writes, memory and CPU on check-views jobs. Larger runs
// still get Brush's normal aggregate scores and never request disk renders.
export function canCheckDetail(frames: number, maxResolution: number) {
  // A 200-frame walk at the 1920 px default fits. Decode one pair at a time.
  return frames >= SPLAT_HOLDOUT_EVERY && frames <= 512 && maxResolution >= 4 && maxResolution <= 4096 &&
    Math.ceil(frames / SPLAT_HOLDOUT_EVERY) * maxResolution ** 2 <= 96_000_000
}

function difference(reference: Buffer, render: Buffer, width: number, height: number, frameIndex: number): Detail {
  const sums = new Float64Array(16)
  const counts = new Uint32Array(16)
  let total = 0
  for (let y = 0, i = 0; y < height; y++) {
    const row = 4 * Math.floor(y * 4 / height)
    for (let x = 0; x < width; x++) {
      const cell = row + Math.floor(x * 4 / width)
      let delta = 0
      for (let channel = 0; channel < 3; channel++, i++) delta += Math.abs(reference[i] - render[i])
      sums[cell] += delta
      counts[cell]++
      total += delta
    }
  }
  const errors = sums.map((sum, cell) => sum / counts[cell])
  const peak = Math.max(...errors)
  const cell = errors.indexOf(peak)
  return { frameIndex, col: cell % 4, row: Math.floor(cell / 4),
    meanErrorPct: total * 100 / (width * height * 765), patchErrorPct: peak * 100 / 765 }
}

/** Runs on the machine that did the fit. Only report a position if *every*
 * expected final render can be paired, in transforms.json order. Keep the
 * original split scores when a backend, format or optional decoder differs. */
export async function checkBrushDetail(dataset: string, out: string, iteration: number, frames: number,
                                       maxResolution: number, signal?: AbortSignal): Promise<Detail | undefined> {
  if (!canCheckDetail(frames, maxResolution) || !Number.isSafeInteger(iteration) || iteration < 1) return
  const folder = join(out, 'eval_' + iteration)
  try {
    const data = JSON.parse(await readFile(join(dataset, 'transforms.json'), 'utf8'))
    if (!Array.isArray(data.frames) || data.frames.length !== frames) return
    const files = data.frames.map((f: { file_path: string }) => f.file_path)
    if (new Set(files).size !== frames || !files.every((name: unknown) =>
      typeof name === 'string' && /^images\/kf-\d{1,8}\.jpg$/.test(name))) return
    const images = join(folder, 'images')
    const names = await readdir(images, { withFileTypes: true })
    if (names.length !== Math.ceil(frames / SPLAT_HOLDOUT_EVERY) || names.some(n => !n.isFile())) return
    const { default: sharp } = await import('sharp')
    let worst: Detail | undefined
    for (let index = 0; index < frames; index += SPLAT_HOLDOUT_EVERY) {
      if (signal?.aborted) return
      const png = files[index].slice('images/'.length, -4) + '.png'
      if (!names.some(n => n.name === png)) return
      const reference = sharp(join(dataset, files[index]), { limitInputPixels: 32_000_000 })
      const source = await reference.metadata()
      const render = sharp(join(images, png), { limitInputPixels: maxResolution ** 2 })
      const { width, height, format } = await render.metadata()
      const scale = Math.min(1, maxResolution / Math.max(source.width, source.height))
      if (format !== 'png' || source.format !== 'jpeg' || width < 4 || height < 4 ||
          Math.abs(width - source.width * scale) >= 1 || Math.abs(height - source.height * scale) >= 1) return
      const a = await reference.resize(width, height, { fit: 'fill' }).toColourspace('srgb').removeAlpha().raw().toBuffer()
      const b = await render.toColourspace('srgb').removeAlpha().raw().toBuffer()
      if (a.length !== width * height * 3 || b.length !== a.length) return
      const detail = difference(a, b, width, height, index)
      if (!worst || detail.patchErrorPct > worst.patchErrorPct) worst = detail
    }
    return worst
  } catch {
    return
  } finally {
    // Only the trainer's per-run evaluation output is transient.
    await rm(folder, { recursive: true, force: true }).catch(() => {})
  }
}
