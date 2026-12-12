/**
 * Held-out scores for a splat-train run: how well the splat draws frames its trainer never trained on.
 * The spec is docs/factory/24-capture-and-solve-lessons/0002-splat-quality-scores.md.
 *
 * A run asked with `payload.evalHoldout === true` keeps every SPLAT_HOLDOUT_EVERY-th frame out of training and scores
 * the splat on those frames. It is opt-in because a held-out run trains on 7 frames in 8, so its splat is not the one a
 * person would otherwise get.
 *
 * Pure: a driver hands over what its trainer printed, and this reads it and builds the manifest's `holdout` field. Only
 * SplatKit (`scan-splat-solve`, which prints the scores itself) has a parser so far. Brush and Spirula ignore the request.
 */

import type { SplatHoldoutScores } from '../../src/world/types.ts'

/** Every Nth frame is held out. The number the SplatKit command takes as `--holdout`. */
export const SPLAT_HOLDOUT_EVERY = 8

/** What a trainer measured, before it is rounded and checked into the manifest's shape. */
export interface HoldoutMeasurement {
  every: number
  heldOutFrames: number
  trainingFrames: number
  heldOutFiles?: string[]
  psnr: number | null
  ssim: number | null
  lpips: number | null
  training?: { psnr: number | null; ssim: number | null }
  computedBy: 'trainer' | 'server'
  trainerVersion: string | null
}

function round(value: number | null, places: number): number | null {
  if (value === null || !Number.isFinite(value)) return null
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

/** The manifest's `holdout` field: PSNR rounded to 0.01, SSIM and LPIPS to 0.001, and `missing` naming each score that is null. */
export function holdoutRecord(measured: HoldoutMeasurement): SplatHoldoutScores {
  const psnr = round(measured.psnr, 2)
  const ssim = round(measured.ssim, 3)
  const lpips = round(measured.lpips, 3)
  const scores = { psnr, ssim, lpips }
  const missing = (['psnr', 'ssim', 'lpips'] as const).filter((name) => scores[name] === null)
  return {
    every: measured.every,
    heldOutFrames: measured.heldOutFrames,
    trainingFrames: measured.trainingFrames,
    ...(measured.heldOutFiles?.length ? { heldOutFiles: measured.heldOutFiles } : {}),
    psnr,
    ssim,
    lpips,
    ...(measured.training ? { training: { psnr: round(measured.training.psnr, 2), ssim: round(measured.training.ssim, 3) } } : {}),
    ...(missing.length ? { missing } : {}),
    computedBy: measured.computedBy,
    colourCorrected: false,
    trainerVersion: measured.trainerVersion,
  }
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** `{ psnr, ssim }` from one of the `done` event's score objects, or null when it is not an object. */
function scoresOf(value: unknown): { psnr: number | null; ssim: number | null } | null {
  if (!value || typeof value !== 'object') return null
  const scores = value as Record<string, unknown>
  return { psnr: numberOf(scores['psnr']), ssim: numberOf(scores['ssim']) }
}

/**
 * How the trainer says what it split, in its log: `[eval-holdout] every 8: 8 held-out / 52 training views`. The `done`
 * event carries the scores and not the counts, so the counts come from here. Null when the line is not there.
 */
export function parseSplitCounts(log: string): { every: number; heldOut: number; training: number } | null {
  const match = /^\[eval-holdout\] every (\d+): (\d+) held-out \/ (\d+) training views/m.exec(log)
  if (!match) return null
  const [every, heldOut, training] = [Number(match[1]), Number(match[2]), Number(match[3])]
  return every > 0 && heldOut > 0 ? { every, heldOut, training } : null
}

/**
 * The `holdout` or the `holdoutError` of a SplatKit run that was asked to hold frames out: its `done` event's
 * `holdout.heldOut` and `holdout.training` scores, and the split counts from its log. SplatKit computes no LPIPS, so
 * that is recorded as missing. A result it cannot read becomes a sentence saying so, never a throw and never a guess.
 */
export function splatKitHoldout(
  done: Record<string, unknown>,
  log: string,
): { holdout: SplatHoldoutScores } | { holdoutError: string } {
  const reported = done['holdout']
  const scores = reported && typeof reported === 'object' ? (reported as Record<string, unknown>) : {}
  const heldOut = scoresOf(scores['heldOut'])
  if (!heldOut || (heldOut.psnr === null && heldOut.ssim === null)) {
    return { holdoutError: 'scan-splat-solve finished without held-out scores, so this splat has none' }
  }
  const split = parseSplitCounts(log)
  if (!split) {
    return { holdoutError: 'scan-splat-solve gave held-out scores but its log did not say how many frames it held out' }
  }
  const training = scoresOf(scores['training'])
  return {
    holdout: holdoutRecord({
      every: split.every,
      heldOutFrames: split.heldOut,
      trainingFrames: split.training,
      psnr: heldOut.psnr,
      ssim: heldOut.ssim,
      lpips: null,
      ...(training ? { training } : {}),
      computedBy: 'trainer',
      // The command has no version to ask for (`--check` answers with its protocol number only).
      trainerVersion: null,
    }),
  }
}

/**
 * The sentence a splat-train job's result gains for a request to hold frames out, so a run that was asked and did not
 * measure says so instead of looking like one that was never asked. Empty when the run was not asked.
 */
export function holdoutNote(
  asked: boolean,
  manifest: { tool: string; holdout?: SplatHoldoutScores; holdoutError?: string },
): string {
  if (!asked) return ''
  const held = manifest.holdout
  if (!held) {
    return ` Held-out scores were asked for and not measured: ${manifest.holdoutError ?? `${manifest.tool} does not hold frames out yet`}.`
  }
  const scores = [held.psnr === null ? null : `PSNR ${held.psnr} dB`, held.ssim === null ? null : `SSIM ${held.ssim}`].filter((score) => score !== null)
  return ` Held out 1 frame in ${held.every} (${held.heldOutFrames} frames): ${scores.join(', ') || 'no score'}.`
}
