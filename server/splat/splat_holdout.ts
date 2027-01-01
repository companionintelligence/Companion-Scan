/**
 * Held-out scores for a splat-train run: how well the splat draws frames its trainer never trained on.
 * The spec is docs/factory/24-capture-and-solve-lessons/0002-splat-quality-scores.md.
 *
 * A run asked with `payload.evalHoldout === true` keeps every SPLAT_HOLDOUT_EVERY-th frame out of training and scores
 * the splat on those frames. A Brush run that says nothing about it does the same once it has SPLAT_CHECK_FRAMES frames,
 * because without scores nobody can tell whether a rebuild is better than what it replaces (splat_candidate.ts). It
 * trains on 7 frames in 8, so a short walk keeps all of its own, `false` asks for none, and SPLAT_PHOTO_CHECK=0 turns
 * the default off.
 *
 * Pure: a driver hands over what its trainer printed, and this reads it and builds the manifest's `holdout` field. Brush
 * and SplatKit report held-out scores. Spirula does not yet support this option.
 */

import type { SplatHoldoutScores } from '../../src/world/types.ts'

/** Every Nth frame is held out. The number the SplatKit command takes as `--holdout`. */
export const SPLAT_HOLDOUT_EVERY = 8

/** From this many frames a build is scored without being asked: three check photos, and 21 to train on. */
export const SPLAT_CHECK_FRAMES = 24

/** Asked for (true), left to the walk's length ('auto'), or not wanted (false). */
export type PhotoCheck = boolean | 'auto'

/** What a splat-train request says about check photos, with the server's own default where it says nothing. */
export function photoCheckOf(payload: Record<string, unknown> | undefined, env: Record<string, string | undefined> = process.env): PhotoCheck {
  const asked = payload?.['evalHoldout']
  return typeof asked === 'boolean' ? asked : env['SPLAT_PHOTO_CHECK'] === '0' ? false : 'auto'
}

/** Whether a run over this many frames holds some out. */
export const holdsOut = (check: PhotoCheck | undefined, frames: number): boolean =>
  check === true ? frames >= SPLAT_HOLDOUT_EVERY : check === 'auto' && frames >= SPLAT_CHECK_FRAMES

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
  const psnr = numberOf(scores['psnr'])
  const ssim = numberOf(scores['ssim'])
  return {
    psnr: psnr !== null && psnr >= 0 ? psnr : null,
    ssim: ssim !== null && Math.abs(ssim) <= 1 ? ssim : null,
  }
}

/**
 * How the trainer says what it split, in its log: `[eval-holdout] every 8: 8 held-out / 52 training views`. The `done`
 * event carries the scores and not the counts, so the counts come from here. Null when the line is not there.
 */
export function parseSplitCounts(log: string, captured?: unknown): { every: number; heldOut: number; training: number } | null {
  // CaptureTraining+Intake.swift can split after view selection, or before
  // selection and then thin only the training set. In each case Swift starts
  // at index zero. Reject mixed logs rather than attributing another run's split.
  const lines = log.split(/\r?\n/).filter(line => line.startsWith('[eval-holdout] every '))
  if (lines.length !== 1) return null
  const match = /^\[eval-holdout\] every (\d+): (\d+) held-out \/ (\d+) training views$/.exec(lines[0]) ??
    /^\[eval-holdout\] every (\d+) of all frames: (\d+) held-out \/ (\d+) of (\d+) remaining frames for training$/.exec(lines[0])
  if (!match) return null
  const [every, heldOut, training, remaining = training] = match.slice(1).map(Number)
  const total = heldOut + remaining
  if (![every, heldOut, training, remaining, total].every(Number.isSafeInteger) ||
      every < 2 || training < 1 || training > remaining || heldOut !== Math.ceil(total / every)) return null
  // Intake can discard frames, but it cannot use more than the command read.
  if (captured !== undefined && (typeof captured !== 'number' || !Number.isSafeInteger(captured) || total > captured)) return null
  return { every, heldOut, training }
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
  const split = parseSplitCounts(log, done['frames'])
  if (!split || split.every !== SPLAT_HOLDOUT_EVERY) {
    return { holdoutError: log.includes('[eval-holdout] every ')
      ? 'scan-splat-solve reported an inconsistent held-out split. Check the captured and training counts.'
      : 'scan-splat-solve gave held-out scores but its log did not say how many frames it held out' }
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
  const d = held.detail
  const review = d ? ` Review view ${d.frameIndex + 1}, row ${d.row + 1}, column ${d.col + 1} of 4 × 4 (${d.patchErrorPct}% color difference).` : ''
  return ` Held out 1 frame in ${held.every} (${held.heldOutFrames} frames): ${scores.join(', ') || 'no score'}.` + review
}

/** Brush 1.0 (94ee1d8f) in non-interactive mode writes to stdout. Never
 * forward raw trainer logs, paths or camera identifiers from a worker. */
export function brushEvaluation(log: string, iteration: number) {
  let training: number | undefined
  let held: number | undefined
  let result: { psnr: number; ssim: number } | undefined
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(/^\[[^\]\r\n]{1,96} INFO +brush_cli\] /, '')
    if (line.startsWith('Loaded dataset with ')) {
      const split = /^Loaded dataset with (\d+) training, (\d+) eval views$/.exec(line)
      if (!split || training !== undefined) return null
      training = Number(split[1])
      held = Number(split[2])
    }
    if (line.startsWith(`Eval iter ${iteration}:`)) {
      const scores = /^Eval iter \d+: PSNR ([0-9.eE+-]+), ssim ([0-9.eE+-]+)$/.exec(line)
      if (!scores || training === undefined || result) return null
      result = { psnr: Number(scores[1]), ssim: Number(scores[2]) }
    }
  }
  return result && training !== undefined && held !== undefined
    ? { iteration, training, held, ...result } : null
}

/** Revalidate every field on the coordinator, including worker responses.
 * A previous checkpoint, partial load or unsupported worker cannot certify this export. */
export function brushHoldout(evidence: unknown, frames: number, iteration: number, photoIds: readonly string[] = []) {
  const e = evidence as Record<string, unknown> | null
  const held = Math.ceil(frames / SPLAT_HOLDOUT_EVERY)
  if (frames < SPLAT_HOLDOUT_EVERY) return { holdoutError: 'Brush needs at least eight views for this check' }
  if (!e || e.iteration !== iteration || e.held !== held || e.training !== frames - held ||
      typeof e.psnr !== 'number' || !Number.isFinite(e.psnr) || e.psnr < 0 ||
      typeof e.ssim !== 'number' || !(Math.abs(e.ssim) <= 1)) {
    return { holdoutError: 'Brush did not confirm the expected split and both scores for the final iteration' }
  }
  const holdout = holdoutRecord({
    every: SPLAT_HOLDOUT_EVERY, heldOutFrames: held, trainingFrames: frames - held,
    psnr: e.psnr, ssim: e.ssim, lpips: null, computedBy: 'trainer', trainerVersion: null,
  })
  // A stale or malformed optional locator must never override valid trainer scores.
  if (e.detail && typeof e.detail === 'object') {
    const { frameIndex, col, row, meanErrorPct, patchErrorPct } = e.detail as Record<string, unknown>
    if (typeof frameIndex === 'number' && frameIndex >= 0 && frameIndex < frames && frameIndex % SPLAT_HOLDOUT_EVERY === 0 &&
        typeof col === 'number' && Number.isInteger(col) && col >= 0 && col < 4 &&
        typeof row === 'number' && Number.isInteger(row) && row >= 0 && row < 4 &&
        typeof meanErrorPct === 'number' && typeof patchErrorPct === 'number' &&
        meanErrorPct >= 0 && meanErrorPct <= patchErrorPct && patchErrorPct <= 100) {
      holdout.detail = { frameIndex, col, row, meanErrorPct: round(meanErrorPct, 2)!, patchErrorPct: round(patchErrorPct, 2)! }
    }
  }
  // One pair of scores for each held-out frame in turn. The worker sends numbers only: which photo each is, is known here.
  if (Array.isArray(e.photos) && e.photos.length === held && photoIds.length === held) {
    const photos = (e.photos as unknown[]).map((photo, i) => {
      const { psnr, ssim } = (photo ?? {}) as Record<string, unknown>
      return typeof psnr === 'number' && psnr >= 0 && psnr <= 100 && typeof ssim === 'number' && Math.abs(ssim) <= 1
        ? { id: photoIds[i]!, psnr: round(psnr, 2)!, ssim: round(ssim, 4)! } : null
    })
    if (photos.every((photo) => photo !== null)) holdout.photos = photos
  }
  return { holdout }
}
