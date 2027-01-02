/**
 * Trained-splat layer loader.
 *
 * When a scan has been through the `splat-train` world job, the server lands a
 * Gaussian-splat sidecar next to the source scan:
 *
 *   /scans/<base>.splat.ply                  INRIA 3DGS point cloud (Brush)
 *   /scans/<base>.splat-train.manifest.json  run index (status/gaussianCount)
 *
 * The follow-up `splat-finish` world job (auto-chained after train) adds the
 * web-delivery artifacts:
 *
 *   /scans/<base>.sog                         super-compressed SOG bundle
 *   /scans/<base>.compressed.ply              SuperSplat compressed PLY
 *   /scans/<base>.splat-finish.manifest.json  run index (status/sizes)
 *
 * The `splat-align` world job adds the transform that gives a splat trained on a
 * pose solver's poses a real size and position:
 *
 *   /scans/<base>.splat-align.manifest.json   Umeyama fit (transform/scale/residual)
 *
 * This module discovers those manifests for a given scan, then reuses the PR#9
 * splat render path (src/viewer/splat-viewer.ts → loadSplat → SplatMesh) to
 * bring the splat into the scene — PREFERRING the finished artifacts (.sog,
 * then .compressed.ply, both natively supported by SparkJS). A desktop falls
 * back to the raw .splat.ply; a phone is given the raw file only when it is the
 * only one there is. ./splat-budget.ts decides what is too large to request at
 * all. The resulting mesh is returned so the
 * caller can attach it under the selected scan's root (so the transform gizmo
 * moves the splat with the rest of the scan) and drive a visibility toggle.
 *
 * Most splats are trained on the poses the phone recorded, so they are in the
 * scan's own frame already and only SplatKit's half turn is undone
 * (../world/splat-frame.ts says which frame a splat is in). A solver-framed one
 * takes the align fit, less the part the scan's root already carries, so it
 * lands in the *same* space as the scan's GLB geometry. When there is no fit to
 * trust the mesh is left as authored and `alignment` says so; per ADR 0005
 * rule 3 and wave 04 (`capture-path-truthfulness`), the UI must never imply a
 * metric placement, or a unit of metres, that it does not have.
 *
 * The manual URL/file panel from PR#9 is untouched — this is the automatic,
 * per-scan surface that mirrors the LingBot-Map overlay.
 */
import * as THREE from 'three'
import type {
  ProjectGeoreference,
  ScanManifest,
  SplatTrainManifest as ServerSplatTrainManifest,
  SplatFinishManifest as ServerSplatFinishManifest,
  SplatAlignManifest as ServerSplatAlignManifest,
} from '../world/types.ts'
import { loadSplat, disposeSplat, matrix4FromRowMajor, type LoadedSplat, type SplatSource } from './splat-viewer.ts'
import {
  checkSplatBudget,
  detectSplatDeviceClass,
  estimateRawPlyBytes,
  isSplatAuthError,
  type SplatArtifactSize,
  type SplatDeviceClass,
  type SplatRefusal,
} from './splat-budget.ts'
import { apiUrl } from '../shared/api-base.ts'
import { scanArtifactBaseOf } from '../shared/place-scan-files.ts'
import { isMatrix16, mat4Close } from '../world/mat4.ts'
import { placeFrameToSceneFor, sessionToProjectOfPlacement } from '../world/georef.ts'
import { asScaleKind, scaleKindOfScan, type ScaleKind } from '../world/scale-mode.ts'
import { splatPoseFrame, type SplatTrainFacts } from '../world/splat-frame.ts'

/**
 * Viewer-side read of a splat-train manifest — the real server type
 * (SplatTrainManifest, defined in src/world/manifests.ts as an extension of
 * PipelineManifestBase and re-exported from src/world/types.ts), with
 * `timing.elapsedMs` loosened to optional: older on-disk manifests written
 * before that field existed still need to parse, and every read here already
 * goes through `m.timing?.elapsedMs` so nothing depends on it being present.
 */
export type SplatTrainManifest = Omit<ServerSplatTrainManifest, 'timing' | 'tool'> & {
  tool?: 'brush' | 'spirula' | 'splatkit'
  timing?: { elapsedMs?: number }
}

/** Jobs record their start time. A fit, compressed file or set of boxes started before
 * this training run finished cannot safely describe the new PLY. Legacy sidecars may
 * have neither timestamps nor identifiers, so reject only a known mismatch. */
export function staleSplatDerivative(
  train: Pick<SplatTrainManifest, 'createdAt' | 'timing' | 'scanId' | 'sessionId'>,
  result: Pick<SplatTrainManifest, 'createdAt' | 'scanId' | 'sessionId'>,
): boolean {
  if (train.scanId && result.scanId && train.scanId !== result.scanId) return true
  if (train.sessionId && result.sessionId && train.sessionId !== result.sessionId) return true
  const elapsed = train.timing?.elapsedMs
  const duration = elapsed && Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
  return Date.parse(result.createdAt) < Date.parse(train.createdAt) + duration
}

/**
 * Viewer-side read of a splat-finish manifest — the real server type
 * (SplatFinishManifest, see src/world/manifests.ts), with the same
 * `timing.elapsedMs` leniency as SplatTrainManifest above, plus
 * `sizes.inputBytes` loosened to optional/nullable for the same reason
 * (older manifests predating the sizes field, or a partially-written one).
 */
export type SplatFinishManifest = Omit<ServerSplatFinishManifest, 'timing' | 'sizes'> & {
  timing?: { elapsedMs?: number }
  sizes?: { inputBytes?: number | null; sogBytes?: number | null; compressedBytes?: number | null }
}

/**
 * Viewer-side read of a splat-align manifest — the real server type
 * (SplatAlignManifest, see src/world/manifests.ts), with the same
 * `timing.elapsedMs` leniency as the two above, plus `params` loosened to
 * optional: `minCorrespondences`/`maxResidualM` are the producer's own
 * thresholds, and a manifest written before they were recorded must still
 * parse. Every read here goes through `align.params?.x` and treats a missing
 * threshold as "no threshold to check against", never as zero.
 */
export type SplatAlignManifest = Omit<ServerSplatAlignManifest, 'timing' | 'params'> & {
  timing?: { elapsedMs?: number }
  params?: { minCorrespondences?: number; maxResidualM?: number }
}

/** What a splat's lengths are worth when they are not simply metres. */
export type SplatSize = 'estimated' | 'arbitrary' | 'unrecorded'

function splatSize(kind: ScaleKind | undefined): SplatSize | undefined {
  if (kind === 'metric') return undefined
  if (kind === 'estimated-metric') return 'estimated'
  return kind ?? 'unrecorded'
}

/** Which served artifact actually backs the loaded SplatMesh. */
export type SplatLayerSource = 'sog' | 'compressed-ply' | 'ply'

/**
 * Whether the loaded splat is standing in metric project space, and — when it
 * isn't — the specific reason, so the UI can say which of the several quite
 * different "no" cases it is looking at.
 *
 * There is deliberately no "placed but unverified" state: it would claim a
 * metric position with nothing behind it, which is what ADR 0005 rule 3
 * forbids. If a fit's accuracy was never measured, or was measured and failed,
 * the splat does not get moved. `capture` is not that: the splat was trained
 * in the scan's own frame, so it is where the scan's geometry is, with no fit
 * to trust. `size` is absent when the lengths are metres.
 */
export type SplatAlignment =
  | {
    state: 'aligned'
    /** Multiply an SfM-space length by this to get metres. */
    scale: number
    /** RMS fit residual in metres — measured, never defaulted. */
    residualM: number
    /**
     * The ROW-MAJOR 4x4 that was applied. Carried on the verdict so callers
     * never reach back into the manifest and repeat the validation (and so
     * nothing needs a non-null assertion to get at it).
     */
    projectTransform: readonly number[]
    /** Camera centres paired to produce the fit, when the manifest recorded it. */
    correspondenceCount?: number
    /** Which calibration tier supplied the metric side of the fit. */
    calibrationMethod?: string
    /**
     * Which of the similarity's degrees of freedom the fit actually pinned
     * down, carried through from the manifest so the sentence below can be
     * built from the evidence rather than from the fact that a fit exists.
     *
     * The `'known-distance'` tier publishes `heading: false, origin: false` on
     * purpose — one measured length fixes SIZE and nothing else. Reading
     * `state: 'aligned'` as "placed in the Place" for such a frame is exactly
     * the unearned claim ADR 0005 rule 3 forbids, and it is a claim the server
     * does not make: `_runSplatAlignJob` already words its own result line off
     * this same block. Normalised here so every reader gets the same four
     * booleans (see `resolveSplatAlignment`).
     */
    determined: { scale: boolean; up: boolean; heading: boolean; origin: boolean }
    size?: SplatSize
  }
  | {
    /** Trained on the poses the phone recorded: already in the scan's session frame, in the scan's own unit. */
    state: 'capture'
    size?: SplatSize
    /** Some pictures were posed by a solver, in another frame: parts of the splat may be out of place. */
    mixed?: true
  }
  | {
    state: 'unaligned'
    /**
     * Why, as a sentence fragment that reads inside "Unaligned — arbitrary SfM
     * scale (<reason>)." Diagnostic on purpose: "the align job never ran" and
     * "the align job ran and the fit was 41 cm out" are opposite situations.
     */
    reason: string
  }

export interface ScanSplatLayer {
  cost?: SplatArtifactSize
  scanId: string
  manifest: SplatTrainManifest
  /** The splat-finish manifest, when the finish job has run for this scan. */
  finish?: SplatFinishManifest
  /** The splat-align manifest, when the align job has run for this scan. */
  align?: SplatAlignManifest
  /**
   * The alignment verdict for the loaded mesh. Present whenever a splat
   * actually loaded — including, and especially, when the answer is 'unaligned'.
   */
  alignment?: SplatAlignment
  /** Present only when the manifest is 'ok' and a splat artifact loaded. */
  loaded?: LoadedSplat
  /** Served URL of the artifact that loaded (finish output or raw .ply). */
  plyUrl?: string
  /** Which artifact loaded: 'sog' | 'compressed-ply' | 'ply'. */
  loadedSource?: SplatLayerSource
  /**
   * Artifacts the load policy did not request, each with a machine-readable
   * reason. A layer with this and no `loaded` is an 'ok' training run whose
   * splat is deliberately not on screen.
   */
  refused?: SplatRefusal[]
  gaussianCount: number
}

/** What {@link fetchScanSplatLayer} takes from its surroundings; the tests replace the first two. */
export interface SplatLoadPolicy {
  admit?: (size: SplatArtifactSize) => Promise<boolean>
  /** Defaults to what the primary pointer says (`detectSplatDeviceClass`). */
  deviceClass?: SplatDeviceClass
  /** Defaults to `loadSplat`. */
  load?: (source: SplatSource) => Promise<LoadedSplat>
  /** The scan's Place, whose georeference turn the scan's root holds and a fit's placement must see past. */
  place?: SplatPlace
}

/** What of a scan's Place a fit is placed through (`placeFrameToSceneFor`, src/world/georef.ts). */
export interface SplatPlace {
  georeference?: Pick<ProjectGeoreference, 'bearingDeg'> | null
  spatialFrame?: { method?: unknown; frameId?: unknown } | null
}

/**
 * A requested artifact failed to load and the load policy had also refused one or more others, so no layer is
 * returned to carry `refused`. The message is the load failure's own; the failure itself is the `cause`.
 */
export class SplatLoadError extends Error {
  readonly refused: SplatRefusal[]

  constructor(failure: unknown, refused: SplatRefusal[]) {
    super(failure instanceof Error ? failure.message : String(failure), { cause: failure })
    this.name = 'SplatLoadError'
    this.refused = refused
  }
}

/**
 * How many splats a finished file holds when splat-finish's clean-up took some out, which leaves the .sog and the
 * compressed PLY with fewer than the trained splat. Undefined for the raw PLY, and where nothing says.
 */
function finishedSplatCount(source: SplatLayerSource, finish: SplatFinishManifest | undefined): number | undefined {
  if (source === 'ply' || finish?.status !== 'ok' || finish.clean?.status !== 'ok') return undefined
  return finish.clean.outputCount
}

/** What the manifests say about one artifact's weight. */
function splatArtifactSize(
  source: SplatLayerSource,
  train: SplatTrainManifest,
  finish: SplatFinishManifest | undefined,
): SplatArtifactSize {
  const known = (n: unknown): number | null => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
  const done = finish?.status === 'ok' ? finish : undefined
  const splats = known(finishedSplatCount(source, finish)) ?? known(train.gaussianCount) ?? known(done?.gaussianCount)
  const sizes = done?.sizes
  const recorded = known(
    source === 'sog' ? sizes?.sogBytes : source === 'compressed-ply' ? sizes?.compressedBytes : sizes?.inputBytes,
  )
  if (recorded !== null || source !== 'ply' || splats === null) {
    return { bytes: recorded, bytesEstimated: false, splats }
  }
  return { bytes: estimateRawPlyBytes(splats, train.params?.shDegree), bytesEstimated: true, splats }
}

/** Base name a scan's splat artifacts share, e.g. `home.glb` → `home`. */
export function scanArtifactBase(scan: ScanManifest): string {
  return scanArtifactBaseOf(scan.filename)
}

/** URL of the run index of the build kept beside a scan's trained splat (server/splat/splat_candidate.ts). */
export function otherSplatManifestUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat-other.manifest.json`)}`
}

/** URL of a scan's splat-train manifest on the gated artifact route. */
export function splatManifestUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat-train.manifest.json`)}`
}

/** URL of a scan's trained .ply on the gated artifact route. */
export function splatPlyUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat.ply`)}`
}

/** URL of a scan's splat-finish manifest on the gated artifact route. */
export function splatFinishManifestUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat-finish.manifest.json`)}`
}

/**
 * URL of a scan's splat-align manifest on the gated artifact route.
 *
 * Same `<base>.splat-<stage>.manifest.json` derivation as train and finish
 * above — the convention documented in src/world/manifests.ts, not a new
 * naming scheme (ADR 0001).
 */
export function splatAlignManifestUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.splat-align.manifest.json`)}`
}

/** URL of a scan's web-optimized SOG bundle on the gated artifact route. */
export function splatSogUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.sog`)}`
}

/** URL of a scan's compressed PLY on the gated artifact route. */
export function splatCompressedPlyUrl(scan: ScanManifest): string {
  return `/scans/${encodeURIComponent(`${scanArtifactBase(scan)}.compressed.ply`)}`
}

/** Human-readable byte size for the toolbox stats line (1 decimal max). */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * The Splat tools line for a trained splat that loaded: how many gaussians, from which file, and, when "Show trained
 * splat" is off, that it is not on screen. The editor starts with that switch on, so the hint appears once someone
 * unticks it; "ready" alone would say a splat was there while the viewport showed none. `shown` is the switch as it
 * stands now: the line is made again when it moves.
 */
export function formatSplatReadyStatus(
  layer: Pick<ScanSplatLayer, 'gaussianCount' | 'loadedSource'>,
  shown: boolean,
): string {
  const source = layer.loadedSource === 'sog'
    ? ' (web-optimized .sog)'
    : layer.loadedSource === 'compressed-ply'
      ? ' (compressed .ply)'
      : ''
  const hint = shown ? '' : ' It is hidden: tick “Show trained splat” to see it.'
  return `Trained splat ready — ${layer.gaussianCount.toLocaleString()} gaussians${source}.${hint}`
}

/** The view index names the ordered dataset. It isn't a camera filename or a score for the whole scan. */
export function formatPhotoCheck(train: Pick<SplatTrainManifest, 'holdout' | 'holdoutError'>): {
  summary: string
  patch?: { cell: number; title: string; comparison: string }
} {
  const scores = train.holdout
  if (!scores) return { summary: train.holdoutError ? `Photo check unavailable. ${train.holdoutError}` : '' }
  if (!Number.isSafeInteger(scores.heldOutFrames) || scores.heldOutFrames <= 0) return { summary: '' }
  const metrics = [
    Number.isFinite(scores.psnr) ? `PSNR ${scores.psnr!.toFixed(1)} dB` : '',
    Number.isFinite(scores.ssim) ? `SSIM ${scores.ssim!.toFixed(3)}` : '',
    Number.isFinite(scores.lpips) ? `LPIPS ${scores.lpips!.toFixed(3)}` : '',
  ].filter(Boolean)
  const photos = `${scores.heldOutFrames} held-out photo${scores.heldOutFrames === 1 ? '' : 's'}`
  const summary = `${[photos, ...metrics].join(' · ')}.`
  const d = scores.detail
  if (!d || !Number.isSafeInteger(d.frameIndex) || d.frameIndex < 0 || d.frameIndex >= scores.trainingFrames + scores.heldOutFrames ||
      ![d.col, d.row].every(n => Number.isInteger(n) && n >= 0 && n < 4) ||
      ![d.patchErrorPct, d.meanErrorPct].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return { summary }
  const y = ['top', 'upper middle', 'lower middle', 'bottom'][d.row]
  const x = ['left', 'center left', 'center right', 'right'][d.col]
  return {
    summary,
    patch: {
      cell: d.row * 4 + d.col,
      title: `View ${d.frameIndex + 1} · ${y}, ${x}`,
      comparison: `Color difference of ${d.patchErrorPct.toFixed(1)}% here, ${d.meanErrorPct.toFixed(1)}% across this photo.`,
    },
  }
}

/**
 * One-line summary of a finish run for the toolbox stats, e.g.
 * "Compressed: 350.6 KB .sog · 740.7 KB .compressed.ply (13% of 2.8 MB)", with
 * the count the clean-up removed after it when it removed any.
 * Returns '' when the finish job hasn't succeeded (yet).
 */
export function formatFinishStats(finish: SplatFinishManifest | undefined): string {
  if (!finish || finish.status !== 'ok') return ''
  const sizes = finish.sizes ?? {}
  const parts: string[] = []
  if (finish.sogPath) parts.push(`${formatBytes(sizes.sogBytes)} .sog`)
  if (finish.compressedPlyPath) parts.push(`${formatBytes(sizes.compressedBytes)} .compressed.ply`)
  if (parts.length === 0) return ''
  const input = sizes.inputBytes
  const smallest = [sizes.sogBytes, sizes.compressedBytes]
    .filter((n): n is number => typeof n === 'number' && n > 0)
    .sort((a, b) => a - b)[0]
  const ratio = typeof input === 'number' && input > 0 && typeof smallest === 'number'
    ? ` (${Math.max(1, Math.round((smallest / input) * 100))}% of ${formatBytes(input)})`
    : ''
  const clean = finish.clean?.status === 'ok' ? finish.clean : undefined
  const removed = (clean?.inputCount ?? 0) - (clean?.outputCount ?? clean?.inputCount ?? 0)
  const cleaned = removed > 0 ? `, ${removed.toLocaleString('en-US')} faint blobs removed` : ''
  return `Compressed: ${parts.join(' · ')}${ratio}${cleaned}`
}

/**
 * Metres at the magnitude a human reads them: centimetres below a metre.
 * Used for both the fit residual and "how long is one SfM unit".
 */
export function formatMetres(metres: number | null | undefined): string {
  if (typeof metres !== 'number' || !Number.isFinite(metres)) return '?'
  return Math.abs(metres) < 1 ? `${(metres * 100).toFixed(1)} cm` : `${metres.toFixed(2)} m`
}

/**
 * Decide whether a splat-align manifest may move the splat, and say why not
 * when it may not.
 *
 * Every rejection below is deliberate rather than defensive boilerplate. The
 * transform is what turns a splat from "a shape at an unknown size" into "this
 * room, in metres", so a wrong one is worse than none at all: it renders
 * perfectly and quietly lies about where things are. Per ADR 0005 rule 3 a
 * claim of metric placement has to be backed by a measurement, so a fit with
 * **no** residual is rejected exactly like a fit with a **bad** residual — an
 * unmeasured fit is not a verified one, and there is no third status that
 * splits the difference.
 *
 * `params.maxResidualM` / `params.minCorrespondences` are splat-align's own
 * thresholds. Re-checking the producer's gates on the consumer side is cheap
 * and means a manifest written by an older or buggier producer cannot smuggle
 * a fit past them. A threshold that is absent is treated as "nothing to check
 * against" — never as 0, which would reject everything, and never as Infinity,
 * which would accept everything.
 */
export function resolveSplatAlignment(align: SplatAlignManifest | undefined, scanUnit?: ScaleKind): SplatAlignment {
  if (!align) {
    // Deliberately not "the align job has not run": a 404 here is equally
    // produced by a manifest the server does not serve (`.splat-align.manifest.json`
    // has to be in main.ts's SPLAT_ARTIFACT_MIME allowlist and its route regex,
    // exactly like the train/finish/detect sidecars). The viewer cannot tell the
    // two apart from a 404, so it does not claim to.
    return { state: 'unaligned', reason: 'no splat-align manifest available — the align job has not run, or is not served yet' }
  }
  if (align.status === 'skipped') {
    return { state: 'unaligned', reason: `splat-align skipped: ${align.skippedReason ?? 'no reason given'}` }
  }
  if (align.status !== 'ok') {
    return { state: 'unaligned', reason: `splat-align failed: ${align.error ?? 'unknown error'}` }
  }

  const transform = align.projectTransform
  if (!isMatrix16(transform)) {
    return { state: 'unaligned', reason: 'splat-align reported ok but carried no usable 4x4 projectTransform' }
  }

  const scale = align.scale
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    return { state: 'unaligned', reason: 'splat-align reported ok but carried no usable metric scale' }
  }

  const residualM = align.residualM
  if (typeof residualM !== 'number' || !Number.isFinite(residualM) || residualM < 0) {
    return {
      state: 'unaligned',
      reason: 'splat-align reported ok but never measured a fit residual, so the fit is unverified',
    }
  }

  const maxResidualM = align.params?.maxResidualM
  if (typeof maxResidualM === 'number' && Number.isFinite(maxResidualM) && maxResidualM > 0 && residualM > maxResidualM) {
    return {
      state: 'unaligned',
      reason: `fit residual ${formatMetres(residualM)} exceeds splat-align's own ${formatMetres(maxResidualM)} tolerance`,
    }
  }

  const correspondenceCount = align.correspondenceCount
  const minCorrespondences = align.params?.minCorrespondences
  if (
    typeof minCorrespondences === 'number' && typeof correspondenceCount === 'number' &&
    correspondenceCount < minCorrespondences
  ) {
    return {
      state: 'unaligned',
      reason: `the fit paired only ${correspondenceCount} camera(s), below splat-align's own minimum of ${minCorrespondences}`,
    }
  }

  // Which axes the fit settled. Absent reads as all four, and only for a tier
  // that predates the field — the `'known-distance'` driver always writes the
  // block, so one without it is malformed rather than old. This is the same
  // rule `readMetricFrame` applies server-side (server/panoptic/panoptic_lift.ts);
  // stated identically here because the two are the only readers of the field
  // and a disagreement between them would show up as a viewer that describes a
  // scan the lift refused to place.
  const determined = align.determined ??
    (align.tool === 'known-distance' ? null : { scale: true, up: true, heading: true, origin: true })
  if (!determined) {
    return {
      state: 'unaligned',
      reason: 'splat-align reported ok but never recorded which axes the measurement pinned down',
    }
  }

  // A tape measure is metres whatever the scan says. A camera-path fit is in the unit of the poses it was fitted to:
  // what the run recorded, or for a run from before it did, what the scan says.
  const size = align.tool === 'known-distance' ? undefined : splatSize(asScaleKind(align.scaleKind) ?? scanUnit)

  return {
    state: 'aligned',
    scale,
    residualM,
    projectTransform: transform,
    correspondenceCount,
    calibrationMethod: align.calibrationMethod,
    determined,
    ...(size ? { size } : {}),
  }
}

/**
 * The sentence the user reads about where this splat is standing. Returns ''
 * only when no splat loaded at all — there is no silent case: a splat that is
 * on screen always states which frame it is in.
 *
 * Aligned:   "Aligned to project space at metric scale — 1 SfM unit = 8.1 cm, residual 3.1 cm over 24 cameras."
 * Sized:     "Shown at real-world size — 1 scan unit = 48.0 cm, residual 0.1 cm over 17 cameras. Which way it faces and where it sits are not set yet."
 * Unaligned: "Unaligned — arbitrary SfM scale (no splat-align manifest available — the align job has not run, or is not served yet)."
 * Capture:   "Placed by the phone's tracking, at real size."
 *
 * A unit that is estimated, arbitrary or unrecorded says so instead, and no length is quoted in one that is not, or is
 * not known to be, the metre.
 *
 * The middle case is not a shade of the first. A capture sized by one measured
 * real-world distance has a TRUE scale and an arbitrary heading and origin, so
 * "aligned to project space" would be false about it in two of the three things
 * that sentence claims — and false in the plausible direction, since every
 * number in the line is correct. The server refuses to place objects through
 * such a frame for exactly this reason (`readMetricFrame`); the sentence a
 * person reads has to agree with that refusal rather than contradict it.
 *
 * The scale is stated as the metric length of one SfM unit rather than as a
 * "1:N" ratio on purpose: `scale` is defined as "multiply an SfM length by this
 * to get metres", and map-style ratio notation inverts differently depending on
 * which side the reader assumes is the model — an ambiguity that has no place
 * in the one sentence claiming the splat is measurable.
 */
export function formatAlignmentStatus(alignment: SplatAlignment | undefined): string {
  if (!alignment) return ''
  if (alignment.state === 'unaligned') return `Unaligned — arbitrary SfM scale (${alignment.reason}).`
  if (alignment.state === 'capture') return formatCaptureStatus(alignment)
  const cameras = typeof alignment.correspondenceCount === 'number'
    ? ` over ${alignment.correspondenceCount} cameras`
    : ''
  const via = alignment.calibrationMethod ? ` via ${alignment.calibrationMethod} calibration` : ''
  const unplaced = !alignment.determined.heading || !alignment.determined.origin
  const missing = 'Which way it faces and where it sits are not set yet.'
  if (alignment.size === 'arbitrary' || alignment.size === 'unrecorded') {
    const unit = alignment.size === 'arbitrary'
      ? "The scan is in the AR runtime's own unit, so sizes here are not metres."
      : 'The scan does not record its unit, so sizes here are not known to be metres.'
    return `Placed against the scan${cameras}${via}. ${unit}${unplaced ? ` ${missing}` : ''}`
  }
  const about = alignment.size === 'estimated' ? 'about ' : ''
  // Size alone is the smaller claim, so it gets the smaller sentence — and it
  // says what is still missing, because "not placed" is the fact a reader needs
  // before trusting this scan next to another one.
  if (unplaced) {
    return `Shown at ${about}real-world size — 1 scan unit = ${about}${formatMetres(alignment.scale)}, ` +
      `residual ${formatMetres(alignment.residualM)}${cameras}. ${missing}`
  }
  return `Aligned to project space at ${about}metric scale — 1 SfM unit = ${about}${formatMetres(alignment.scale)}, ` +
    `residual ${formatMetres(alignment.residualM)}${cameras}${via}.`
}

function formatCaptureStatus({ size, mixed }: { size?: SplatSize; mixed?: true }): string {
  const placed = size === undefined
    ? "Placed by the phone's tracking, at real size."
    : size === 'estimated'
    ? "Placed by the phone's tracking, at about real size: the AR runtime estimated its scale."
    : size === 'arbitrary'
    ? "Placed by the phone's tracking. It is in the AR runtime's own unit, not metres."
    : "Placed by the phone's tracking. The scan does not record its unit, so its size is not known to be metres."
  return mixed
    ? `${placed} Some of its pictures were posed by a solver, in another frame, so parts of it may be out of place. ` +
      'Record the room again with tracking held, then train again.'
    : placed
}

/** A verdict, and the transform that goes with it for whatever stands in the splat's frame: its mesh, and detection boxes. */
export interface SplatPlacement {
  alignment: SplatAlignment
  /** Sets the local transform of an object that goes under the scan's root. */
  place: (object: THREE.Object3D) => void
}

/**
 * Where a splat goes under its scan's root, which already holds the scan's own frame: its calibration, the Place's
 * georeference turn and any move by hand.
 *
 * A splat trained on the phone's poses is in that frame already, and SplatKit's PLY is it turned half a turn about Z
 * (mobile/ios/SplatKit/Sources/SplatSolve/Core/SplatGeometry.swift). A solver-framed splat takes splat-align's fit, which
 * goes from the solver to the Place, so what is left to apply under the root is inverse(calibration) x fit.
 */
export function resolveSplatPlacement(
  manifest: SplatTrainFacts,
  align: SplatAlignManifest | undefined,
  scan: ScanManifest,
  place?: SplatPlace,
): SplatPlacement {
  const stay = () => {}
  const frame = splatPoseFrame(manifest, align)
  if (frame === 'capture' || frame === 'mixed') {
    // SplatKit's poses are ARKit's, whose unit is the metre whatever the scan's calibration recorded.
    const size = splatSize(scaleKindOfScan(scan) ?? (manifest.tool === 'splatkit' ? 'metric' : undefined))
    return {
      alignment: { state: 'capture', ...(size ? { size } : {}), ...(frame === 'mixed' ? { mixed: true as const } : {}) },
      place: manifest.tool === 'splatkit' ? (object) => { object.rotation.z = Math.PI } : stay,
    }
  }
  const alignment = resolveSplatAlignment(align, scaleKindOfScan(scan))
  if (alignment.state !== 'aligned') return { alignment, place: stay }
  const local = fitUnderScan(alignment.projectTransform, align?.tool, scan, place)
  if (!local) {
    return {
      alignment: { state: 'unaligned', reason: "splat-align's projectTransform is singular and cannot be decomposed into a placement" },
      place: stay,
    }
  }
  return { alignment, place: (object) => { local.decompose(object.position, object.quaternion, object.scale) } }
}

/** `projectTransform` is ROW-major (`matrix4FromRowMajor`). Null when the result cannot be taken apart into a placement. */
function fitUnderScan(
  projectTransform: readonly number[],
  tool: SplatAlignManifest['tool'] | undefined,
  scan: ScanManifest,
  place: SplatPlace | undefined,
): THREE.Matrix4 | null {
  let local = matrix4FromRowMajor(projectTransform)
  const placement = scan.calibratedLocalToWorld ?? scan.localToWorld
  if (isMatrix16(placement)) {
    const calibration = new THREE.Matrix4().fromArray(
      sessionToProjectOfPlacement(placement, placeFrameToSceneFor(place?.georeference, scan, place?.spatialFrame)),
    )
    // A tape fit is itself the scan's calibration once the world has placed the scan by it. Until then the scan stands
    // by GPS or on the grid, which holds none of the fit, so all of it is applied.
    if (tool !== 'known-distance' || mat4Close(calibration.elements, local.elements, 1e-6)) {
      if (Math.abs(calibration.determinant()) < 1e-12) return null
      local = calibration.invert().multiply(local)
    }
  }
  const determinant = local.determinant()
  return Number.isFinite(determinant) && Math.abs(determinant) >= 1e-12 ? local : null
}

/**
 * True when the load policy requested none of the artifacts: the training run is 'ok' and nothing is on screen. A
 * caller must not read `manifest.status` alone as "the splat is drawn".
 */
export function isSplatRefused(layer: ScanSplatLayer): layer is ScanSplatLayer & { refused: SplatRefusal[] } {
  return !layer.loaded && (layer.refused?.length ?? 0) > 0
}

const SPLAT_SOURCE_NAMES: Record<SplatLayerSource, string> = {
  sog: '.sog',
  'compressed-ply': 'compressed .ply',
  ply: 'raw .ply',
}

/** One refused artifact: which file, and the number that decided it against the budget. */
export function describeSplatRefusal(refusal: SplatRefusal): string {
  const name = SPLAT_SOURCE_NAMES[refusal.source]
  // The 'phone' class is every coarse primary pointer, tablets included.
  const where = refusal.deviceClass === 'phone' ? 'on phones and tablets' : 'on desktops'
  switch (refusal.reason) {
    case 'over-splat-budget':
      return `${name}: ${refusal.splats?.toLocaleString()} gaussians, over the ${refusal.maxSplats.toLocaleString()} limit ${where}`
    case 'over-byte-budget':
      return `${name}: ${refusal.bytesEstimated ? 'about ' : ''}${formatBytes(refusal.bytes)}, over the ${formatBytes(refusal.maxBytes)} limit ${where}`
    case 'size-unknown':
      return `${name}: size not recorded, so it cannot be checked against the ${formatBytes(refusal.maxBytes)} limit ${where}`
  }
}

/** Where the editor queues `splat-finish`, in the names viewer.html puts on screen. */
const QUEUE_SPLAT_FINISH = 'on the scan’s page, open “Advanced”, then “Advanced queue”, choose “Splat finish (compress)”, then “Queue Job”'

const sentence = (text: string): string => /[.!?]$/.test(text) ? text : `${text}.`

/** How to get a compressed file, and why the last splat-finish run left none when it said so. */
function compressSplatAdvice(finish: SplatFinishManifest | undefined): string {
  if (finish?.status !== 'skipped' && finish?.status !== 'error') {
    return `For a smaller file, compress it: ${QUEUE_SPLAT_FINISH}.`
  }
  const outcome = finish.status === 'skipped' ? 'was skipped' : 'failed'
  const why = (finish.status === 'skipped' ? finish.skippedReason : finish.error) ?? 'no reason given'
  const remedy = finish.remediation ? ` ${sentence(finish.remediation)}` : ''
  return `The last “Splat finish (compress)” run ${outcome}: ${sentence(why)}${remedy} ` +
    `Once that is sorted, ${QUEUE_SPLAT_FINISH}.`
}

/**
 * The most gaussians SplatKit keeps at Standard quality, which `SPLATKIT_QUALITY=standard` asks of it: its
 * `CaptureTraining.AppPreset.defaultGaussianCap` (mobile/ios/SplatKit), which a Mac with 7 GB or more uses at Standard.
 * High quality keeps up to twice that or five times, by the Mac's memory, and it is the server's default, so a splat
 * refused on a phone is usually a High one. wp-splat-load-policy.test.ts reads this from the Swift source and checks that
 * a Standard splat fits the phone budget, so the advice below does not send anyone to a setting that would still be refused.
 */
export const SPLATKIT_STANDARD_GAUSSIAN_CAP = 300_000

/**
 * How to get a smaller splat out of the trainer that made this one. Each trainer has its own setting: the Brush and
 * Spirula ones do nothing to a SplatKit run, whose only server knob is its quality. A manifest that names no trainer
 * (the first ones did not) is taken to be Brush's, as it was.
 */
function fewerGaussiansAdvice(tool: SplatTrainManifest['tool'], overSplats: SplatRefusal | undefined): string {
  if (tool === 'splatkit') {
    return `set SPLATKIT_QUALITY=standard on the server (it keeps at most ${SPLATKIT_STANDARD_GAUSSIAN_CAP.toLocaleString()} ` +
      'gaussians; High keeps more), then run “Train splat” again.'
  }
  return overSplats
    ? `set BRUSH_MAX_SPLATS (SPIRULA_CAP_MAX for Spirula) on the server to ${overSplats.maxSplats.toLocaleString()} or fewer, ` +
      'then run “Train splat” again.'
    : 'lower BRUSH_MAX_SPLATS (SPIRULA_CAP_MAX for Spirula) on the server, then run “Train splat” again.'
}

/** What would get a splat under the budget. There is no "load anyway": an oversized splat can take the tab down. */
function smallerSplatAdvice(
  refused: readonly SplatRefusal[],
  finish: SplatFinishManifest | undefined,
  tool: SplatTrainManifest['tool'],
): string {
  const overSplats = refused.find((r) => r.reason === 'over-splat-budget')
  let advice: string
  if (overSplats) {
    advice = `Compressing keeps the gaussian count. For a smaller splat, ${fewerGaussiansAdvice(tool, overSplats)}`
  } else if (refused.some((r) => r.source !== 'ply')) {
    advice = `It is already compressed. For a smaller splat, ${fewerGaussiansAdvice(tool, undefined)}`
  } else {
    advice = compressSplatAdvice(finish)
  }
  const desktopWouldTake = refused.some((r) => r.deviceClass === 'phone' && !checkSplatBudget(r.source, r, 'desktop'))
  return desktopWouldTake ? `${advice} A desktop browser has a higher limit.` : advice
}

/**
 * The two lines for a splat the load policy refused: `status` says it is not shown and why, `detail` lists the other
 * refused files and how to get one that fits. `refused` is in load-preference order, so its first entry is the file
 * that would have been drawn. `finish` is the layer's splat-finish manifest, so a run that was skipped or failed is
 * named instead of only being asked for again. `tool` is the trainer that made the splat (its train manifest's `tool`),
 * so the advice names that trainer's own setting.
 */
export function formatSplatRefusal(
  refused: readonly SplatRefusal[],
  finish?: SplatFinishManifest,
  tool?: SplatTrainManifest['tool'],
): { status: string; detail: string } {
  const [first, ...others] = refused
  if (!first) return { status: '', detail: '' }
  const also = others.length > 0 ? `Also not requested — ${others.map(describeSplatRefusal).join('; ')}. ` : ''
  return {
    status: `Trained splat not shown — ${describeSplatRefusal(first)}.`,
    detail: `${also}${smallerSplatAdvice(refused, finish, tool)}`,
  }
}

/**
 * The splat-align run that may move a splat, when there is one. A splat in the phone's frame takes no fit, and one left by
 * another run would move it wrongly, so for one of those none is read.
 */
export async function fetchScanSplatAlign(
  scan: ScanManifest,
  train: SplatTrainManifest,
  fetcher: (url: string) => Promise<Response>,
): Promise<SplatAlignManifest | undefined> {
  const frame = splatPoseFrame(train)
  if (frame === 'capture' || frame === 'mixed') return undefined
  try {
    const response = await fetcher(splatAlignManifestUrl(scan))
    if (!response.ok || response.status === 204) return undefined
    const align = (await response.json()) as SplatAlignManifest
    return staleSplatDerivative(train, align) ? undefined : align
  } catch {
    // align manifest unavailable — the splat still renders, just unaligned
    return undefined
  }
}

/**
 * Fetch a scan's splat-train manifest and, when it succeeded, load the trained
 * splat into a SplatMesh. Returns null when the scan has no manifest yet (the
 * splat-train job hasn't run). The caller decides where to attach the mesh.
 *
 * When a splat-finish manifest exists with status ok, the finished artifacts
 * are preferred — `.sog` first (smallest), then `.compressed.ply`. On a desktop
 * the raw `.splat.ply` follows, so a bad finish output never loses the splat.
 * On a phone it does not: a failed finished artifact never escalates to the raw
 * file, which is requested only when the finish manifest says there is nothing
 * else (absent, skipped or failed).
 *
 * Each artifact is checked against the device class's byte and splat budget
 * before it is requested. When the policy requests none of them, the layer is
 * returned without `loaded` and `refused` says why. A 401 or 403 stops the
 * chain: the heavier files are behind the same check.
 *
 * Throws when an artifact was requested and none loaded, when the credential
 * was refused, and, on a phone, when the finish manifest could not be read (so
 * it is not known whether the raw file is the only one). If the policy had also
 * refused an artifact, what is thrown is a {@link SplatLoadError} carrying the
 * refusals.
 *
 * The returned mesh is not raycastable (see below).
 *
 * The mesh's local transform is set for a parent that is the scan's root (see
 * `resolveSplatPlacement`). A solver-framed splat with no fit to trust is left
 * as authored and `alignment` carries the reason — see `resolveSplatAlignment`
 * for what "trustworthy" means and why an unmeasured fit counts as
 * untrustworthy.
 *
 * `fetcher` is injectable so callers can add an access token / route it at a
 * test server, mirroring fetchLingBotMapArtifacts.
 */
export async function fetchScanSplatLayer(
  scan: ScanManifest,
  fetcher: (url: string) => Promise<Response> = fetch,
  /**
   * The URL `loadSplat` (./splat-viewer.ts) is handed for a served path. Neither it nor SparkJS can take `fetcher`, so a
   * credential the fetcher adds has to be in this URL too: the editor passes its token-adding URL builder. Defaults to
   * the server's origin alone (`apiUrl`).
   */
  resolveUrl: (path: string) => string = apiUrl,
  { deviceClass = detectSplatDeviceClass(), load = loadSplat, place, admit }: SplatLoadPolicy = {},
): Promise<ScanSplatLayer | null> {
  const manifestResp = await fetcher(splatManifestUrl(scan))
  if (!manifestResp.ok || manifestResp.status === 204) return null
  const manifest = (await manifestResp.json()) as SplatTrainManifest

  if (manifest.status !== 'ok') {
    return {
      scanId: scan.scanId,
      manifest,
      gaussianCount: 0,
    }
  }

  // Discover the (optional) splat-finish outputs for this scan. A 204 or 404 is an
  // answer ("there is no finish run"); any other failure leaves it unknown.
  let finish: SplatFinishManifest | undefined
  let finishUnread: string | undefined
  let finishResp: Response | undefined
  try {
    finishResp = await fetcher(splatFinishManifestUrl(scan))
    if (finishResp.ok && finishResp.status !== 204) {
      const result = (await finishResp.json()) as SplatFinishManifest
      if (!staleSplatDerivative(manifest, result)) finish = result
    } else if (finishResp.status !== 204 && finishResp.status !== 404) finishUnread = `HTTP ${finishResp.status}`
  } catch (e) {
    finishUnread = e instanceof Error ? e.message : String(e)
  }
  if (finishResp?.status === 401 || finishResp?.status === 403) {
    throw new Error(`not allowed to read this scan's splat files (HTTP ${finishResp.status})`)
  }
  if (finishUnread !== undefined && deviceClass === 'phone') {
    throw new Error(`could not read the splat-finish manifest (${finishUnread}), so no splat file was requested`)
  }

  // Discover the (optional) splat-align fit. Fetched here rather than after the
  // load so that the artifact preference chain below stays exactly as it was —
  // alignment decides *where* the splat goes, never *which* file is fetched.
  const align = await fetchScanSplatAlign(scan, manifest, fetcher)

  // Preferred load order: web-optimized SOG → compressed PLY → raw PLY.
  const finished: Array<{ url: string; source: SplatLayerSource }> = []
  if (finish?.status === 'ok' && finish.sogPath) {
    finished.push({ url: splatSogUrl(scan), source: 'sog' })
  }
  if (finish?.status === 'ok' && finish.compressedPlyPath) {
    finished.push({ url: splatCompressedPlyUrl(scan), source: 'compressed-ply' })
  }
  const candidates = deviceClass === 'phone' && finished.length > 0
    ? finished
    : [...finished, { url: splatPlyUrl(scan), source: 'ply' as const }]

  let loaded: LoadedSplat | undefined
  let loadedFrom: { url: string; source: SplatLayerSource } | undefined
  const refused: SplatRefusal[] = []
  let failure: { error: unknown } | undefined
  for (const candidate of candidates) {
    const refusal = checkSplatBudget(candidate.source, splatArtifactSize(candidate.source, manifest, finish), deviceClass)
    if (refusal) {
      refused.push(refusal)
      continue
    }
    if (admit && !await admit(splatArtifactSize(candidate.source, manifest, finish))) return null
    try {
      // Spark performs its own GET, outside our no-cache manifest fetch. Filenames survive
      // a retrain, so give the browser a distinct cache key for the new bytes.
      const revision = Date.parse((candidate.source === 'ply' ? manifest : finish)!.createdAt)
      const path = Number.isFinite(revision) ? `${candidate.url}?splatRun=${revision}` : candidate.url
      loaded = await load({ kind: 'url', url: resolveUrl(path) })
      loadedFrom = candidate
      break
    } catch (error) {
      failure = { error }
      console.warn(`[splat-layer] ${candidate.source} load failed for ${candidate.url}:`, error)
      if (isSplatAuthError(error)) break
    }
  }
  if (!loaded || !loadedFrom) {
    // A load that failed is thrown, so the caller does not cache it and a later
    // pass tries again. A refusal is a settled answer and is returned.
    if (failure) throw refused.length > 0 ? new SplatLoadError(failure.error, refused) : failure.error
    return {
      scanId: scan.scanId,
      manifest,
      finish,
      align,
      refused,
      gaussianCount: manifest.gaussianCount ?? finish?.gaussianCount ?? 0,
    }
  }

  // The editor's pick and measure taps raycast the whole scene, and Spark's
  // ray-splat test is synchronous over every gaussian, hidden meshes included.
  // Both discard splat hits (a SplatMesh is neither a THREE.Mesh nor Points), so
  // this skips work without changing what a tap picks or measures.
  loaded.mesh.raycastable = false

  // The frame is that of the trained splat and applies to whichever artifact
  // loaded: splat-finish re-encodes the gaussians, it never re-frames them, so
  // .sog and .compressed.ply carry the raw .ply's coordinates.
  const placement = resolveSplatPlacement(manifest, align, scan, place)
  placement.place(loaded.mesh)

  return { cost: splatArtifactSize(loadedFrom.source, manifest, finish),
    scanId: scan.scanId,
    manifest,
    finish,
    align,
    alignment: placement.alignment,
    loaded,
    plyUrl: loadedFrom.url,
    loadedSource: loadedFrom.source,
    ...(refused.length > 0 ? { refused } : {}),
    gaussianCount: finishedSplatCount(loadedFrom.source, finish) ?? manifest.gaussianCount ?? loaded.mesh.numSplats,
  }
}

export function disposeScanSplatLayer(layer: ScanSplatLayer): void {
  if (layer.loaded) disposeSplat(layer.loaded)
}
