/**
 * Which of two photo-real builds of one scan draws it better, by the check photos both were scored on. A check photo is one
 * the trainer never saw. The server keeps the better build with this (server/splat/splat_candidate.ts), and the editor says
 * with it how the two builds a scan has compare, so both say the same.
 *
 * Photos are matched by what is in them and the size they are scored at (`id`), never by where a camera stood: a build on
 * corrected camera positions is compared with one on the phone's own. Each build is scored with the positions it was
 * trained with, because that is the picture a person gets from it.
 *
 * tests/unit/node/splat_compare.test.ts
 */
import type { SplatHoldoutScores } from '../world/manifests.ts'

/** What is read of a splat-train manifest here. */
export interface SplatFit {
  status: string
  quality?: { degenerate?: boolean }
  holdout?: SplatHoldoutScores
}

/** Which build a manifest is of, wherever it lies: when it was trained. `createdAt` moves on when it is shown again. */
export const buildOf = ({ trainedAt, createdAt }: { trainedAt?: string; createdAt: string }): string => trainedAt ?? createdAt

/** Fewer check photos in common than this say nothing about a room. */
export const LEAST_SHARED_PHOTOS = 3
/** Two trainings on the same photos differ by about this much on their own. */
export const PSNR_TOLERANCE = 0.25
export const SSIM_TOLERANCE = 0.005

export interface FitScores { psnr: number; ssim: number }

export type FitComparison =
  | { better: 'first' | 'second' | 'neither'; basis: 'photos'; photos: number; first: FitScores; second: FitScores }
  /** One of them failed its size and shape check. */
  | { better: 'first' | 'second'; basis: 'shape' }
  | { better: 'unknown'; basis: 'none' }

const failed = (fit: SplatFit): boolean => fit.status !== 'ok' || fit.quality?.degenerate === true

export function compareFits(first: SplatFit, second: SplatFit): FitComparison {
  if (failed(first) !== failed(second)) return { better: failed(first) ? 'second' : 'first', basis: 'shape' }
  const photosOf = (fit: SplatFit) => new Map((fit.holdout?.photos ?? []).map((photo) => [photo.id, photo]))
  const a = photosOf(first), b = photosOf(second)
  const shared = [...a.keys()].filter((id) => b.has(id))
  // Half of the smaller set, so a few photos of one corner do not decide for the whole room.
  if (shared.length < Math.max(LEAST_SHARED_PHOTOS, Math.min(a.size, b.size) / 2)) return { better: 'unknown', basis: 'none' }
  const mean = (photos: typeof a): FitScores => ({
    psnr: shared.reduce((sum, id) => sum + photos.get(id)!.psnr, 0) / shared.length,
    ssim: shared.reduce((sum, id) => sum + photos.get(id)!.ssim, 0) / shared.length,
  })
  const scores = { first: mean(a), second: mean(b) }
  // How many tolerances the second is ahead by, on each score. When the two scores disagree neither build is the better.
  const psnr = (scores.second.psnr - scores.first.psnr) / PSNR_TOLERANCE
  const ssim = (scores.second.ssim - scores.first.ssim) / SSIM_TOLERANCE
  const better = (psnr > 1 && ssim > -1) || (ssim > 1 && psnr > -1) ? 'second'
    : (psnr < -1 && ssim < 1) || (ssim < -1 && psnr < 1) ? 'first'
    : 'neither'
  return { better, basis: 'photos', photos: shared.length, ...scores }
}

/** Both scores as words: how alike the pictures are, or their PSNR where that is the one that tells them apart. */
export function scoresText(mine: FitScores, other: FitScores): [string, string] {
  const alike = [mine, other].map(({ ssim }) => `${(Math.max(0, ssim) * 100).toFixed(1)}%`)
  if (Math.abs(mine.ssim - other.ssim) > SSIM_TOLERANCE) return [alike[0]!, alike[1]!]
  return [`${mine.psnr.toFixed(1)} dB`, `${other.psnr.toFixed(1)} dB`]
}

/** What the editor says of the build that is kept beside the one it shows. */
export function otherBuildText(shown: SplatFit, other: SplatFit): string {
  const result = compareFits(shown, other)
  if (result.basis !== 'photos') return 'Another version is kept. The two could not be compared on the same photos.'
  const [theirs, mine] = scoresText(result.second, result.first)
  const how = { first: 'less well', second: 'better', neither: 'about as well' }[result.better]
  return `Another version is kept. It matches the same ${result.photos} photos ${how} (${theirs}, this one ${mine}).`
}

/**
 * What a finished build says about the one it was made to replace. `previous` is null when nothing readable says how that
 * one was made. `unfinished`: the new build's photo check did not finish. `otherKept`: the one not shown is still there.
 */
export function buildOutcomeText(previous: SplatFit | null, made: SplatFit, kept: 'made' | 'previous', { unfinished = false, otherKept = true } = {}): string {
  if (kept === 'previous' && failed(made)) return 'Kept the photo-real 3D you had: the new one failed its size and shape check.'
  const result: FitComparison = previous ? compareFits(previous, made) : { better: 'unknown', basis: 'none' }
  if (result.basis === 'shape') return 'It replaces one that failed its size and shape check.'
  if (result.basis === 'none') {
    if (kept === 'made') return `It could not be compared with the one before${otherKept ? ', so that one is kept too' : ''}.`
    return `Kept the photo-real 3D you had: the new one ${unfinished ? 'did not finish its photo check' : 'did less well in its photo check'}.`
  }
  const [now, before] = scoresText(result.second, result.first)
  const photos = `the same ${result.photos} photos`
  if (kept === 'previous') return `Kept the photo-real 3D you had: the new one matches ${photos} less well (${now}, against ${before}).`
  return result.better === 'second'
    ? `It matches ${photos} better than the one before (${now}, against ${before}).`
    : `It matches ${photos} about as well as the one before (${now}, against ${before}).`
}
