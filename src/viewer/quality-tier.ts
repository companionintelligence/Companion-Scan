/**
 * Per-scan "map quality" tier — one coherent headline state derived from the
 * three artifact manifests the editor already fetches per scan:
 *
 *   Preview       point cloud / GLB only (every loaded scan has this)
 *   Reconstructed LingBot-Map point-cloud manifest is `ok`
 *                 (fetchLingBotMapArtifacts → lingbot-map.manifest.json)
 *   Photoreal     trained-splat manifest is `ok` and passed its quality check
 *                 (fetchScanSplatLayer → <base>.splat-train.manifest.json)
 *
 * This module is intentionally pure: it takes the *presence/status* of those
 * artifacts (what the caller reads off the already-cached overlay/layer
 * objects) and returns the tier plus the next-step copy. The viewer owns the
 * fetching and DOM; keeping the mapping here makes it unit-testable and keeps
 * the internal engine names (LingBot-Map, Brush) out of the headline.
 */
import type { SplatTrainManifest } from '../world/manifests.ts'
import type { WorldJobType } from '../world/types'

export type QualityTier = 'preview' | 'reconstructed' | 'photoreal'

/** Ordered tiers, lowest → highest, for stepper rendering. */
export const QUALITY_TIERS: readonly QualityTier[] = ['preview', 'reconstructed', 'photoreal'] as const

/** Human labels for each tier (no internal engine names). */
export const QUALITY_TIER_LABELS: Record<QualityTier, string> = {
  preview: 'Preview',
  reconstructed: 'Reconstructed',
  photoreal: 'Photoreal',
}

/** One-line description of what each tier means, for the badge subtitle. */
export const QUALITY_TIER_BLURBS: Record<QualityTier, string> = {
  preview: 'Point cloud / mesh only.',
  reconstructed: 'Dense point cloud reconstructed from keyframes.',
  photoreal: 'Trained splat passed geometry and held-out photo checks.',
}

/**
 * The badge subtitle. A trained splat the load budget refused still makes the Photoreal tier, which is about what has
 * been built, but the subtitle must not read as if it were on screen.
 */
export function qualityBlurb(tier: QualityTier, splatNotShown: boolean): string {
  if (tier === 'photoreal' && splatNotShown) return 'Trained Gaussian splat — not shown here. See Splat tools.'
  return QUALITY_TIER_BLURBS[tier]
}

export type SplatState = 'ok' | 'poor' | 'unchecked' | 'soft' | 'none'

/** A completed training job can be viewed without having passed independent image checks.
 * Pilot limits apply to raw scores only. This does not check physical scale or change. */
export function splatState(manifest: unknown): SplatState {
  const m = manifest as (Partial<SplatTrainManifest> & { quality?: { degenerate?: unknown, status?: unknown } }) | null
  if (m?.status !== 'ok') return 'none'
  if (m.quality?.degenerate === true || m.quality?.status === 'needs-rescan') return 'poor'
  const h = m.holdout
  if (m.quality?.status !== 'ready' || m.quality.degenerate !== false || !h || m.holdoutError !== undefined ||
      h.colourCorrected !== false || (h.computedBy !== 'trainer' && h.computedBy !== 'server')) return 'unchecked'
  const { heldOutFrames: held, trainingFrames: training, every, psnr, ssim, detail, heldOutFiles: files } = h
  const total = held + training
  if (![held, training, every, total].every(Number.isSafeInteger) || held < 10 || training < 2 || every !== 8 ||
      held !== Math.ceil(total / every) ||
      (m.frameCount !== undefined && (!Number.isSafeInteger(m.frameCount) || total > m.frameCount)) ||
      (files !== undefined && (!Array.isArray(files) || files.length !== held ||
        files.some(name => typeof name !== 'string' || !name.trim()) || new Set(files.map(name => name.trim())).size !== held)) ||
      (h.missing !== undefined && (!Array.isArray(h.missing) || h.missing.some(name => name !== 'lpips'))) ||
      psnr === null || !Number.isFinite(psnr) || psnr < 0 ||
      ssim === null || !Number.isFinite(ssim) || Math.abs(ssim) > 1) return 'unchecked'
  if (detail !== undefined && (!detail || !Number.isSafeInteger(detail.frameIndex) ||
      detail.frameIndex < 0 || detail.frameIndex >= total || detail.frameIndex % every !== 0 ||
      ![detail.col, detail.row].every(i => Number.isInteger(i) && i >= 0 && i < 4) ||
      ![detail.meanErrorPct, detail.patchErrorPct].every(n => Number.isFinite(n) && n >= 0 && n <= 100) ||
      detail.meanErrorPct > detail.patchErrorPct)) return 'unchecked'
  return psnr < 22 || ssim < 0.8 || (detail && detail.patchErrorPct > 25) ? 'soft' : 'ok'
}

export function photoAdvice(state: SplatState): string | null {
  if (state === 'unchecked') return 'Trained, unverified. Enable photo checks and reserve at least 10 views outside training.'
  if (state === 'soft') return 'Photo detail needs another pass. Check the weakest view in Splat tools and capture a clearer side angle.'
  return null
}

export interface QualityArtifacts {
  /** LingBot-Map reconstruction manifest exists and status is `ok`. */
  reconstructedOk: boolean
  /** Trained-splat manifest exists, its status is `ok` and its quality check did not fail. */
  splatOk: boolean
  /** A splat was trained and failed its quality check. */
  splatPoor?: boolean
  photoState?: SplatState
}

export interface QualityTierState {
  tier: QualityTier
  /** Copy nudging the user to the next tier, or null when already Photoreal. */
  nextStep: string | null
}

/**
 * Derive the tier from which artifacts exist. Photoreal wins even if the
 * reconstruction step was skipped (a trained splat is strictly richer), so the
 * splat check comes first.
 */
export function computeQualityTier(artifacts: QualityArtifacts): QualityTierState {
  if (artifacts.splatOk) {
    return { tier: 'photoreal', nextStep: null }
  }
  const poor = artifacts.splatPoor ? 'The trained splat failed its quality check. See Splat tools.' : photoAdvice(artifacts.photoState ?? 'none')
  if (artifacts.reconstructedOk) {
    return {
      tier: 'reconstructed',
      nextStep: poor ?? 'Train with photo checks to reach Photoreal.',
    }
  }
  return {
    tier: 'preview',
    nextStep: poor ?? 'Reconstruct from your keyframes to reach Reconstructed.',
  }
}

/**
 * Friendly present-continuous label for a world job the selected scan is
 * currently queued/processing, e.g. `splat-train` → "training splat". Returns
 * null for job types with no user-facing quality meaning, so the caller hides
 * the processing line for those.
 *
 * The four job types with no worker (src/shared/placeholder-jobs.ts) are among them:
 * this line reads "Improving your scan — aligning…", and a job that computes nothing
 * is not improving anything. They used to be named here ("aligning", "reconstructing",
 * "labeling objects"), so for the instant a no-op took, the editor said it was doing
 * work. What they did is in the job list: the result says "No-op:".
 * tests/unit/node/honest_placeholders.test.ts holds this to the list of those types.
 */
export function jobProcessingLabel(type: WorldJobType): string | null {
  switch (type) {
    case 'lingbot-map-reconstruct':
      return 'reconstructing'
    case 'splat-train':
      return 'training splat'
    case 'splat-detect':
      return 'detecting objects'
    case 'person-4d-reconstruct':
      // Long-running and off-box, so the label matters more here than for the
      // local jobs — a user watching this waits minutes, not seconds.
      return 'reconstructing person'
    default:
      return null
  }
}
