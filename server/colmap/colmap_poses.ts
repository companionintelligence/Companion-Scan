/**
 * COLMAP pose-solver driver — the CPU pose source for pose-less sessions.
 *
 * Why this exists: `buildBrushDataset` needs a camera pose per keyframe, and
 * until now the only fallback for sessions whose keyframes carry none (every
 * `photo-ingest` session, and video ingest generally) was
 * `lingbot-map.poses.json`. That file is produced by a GPU-bound Python
 * worker, so on any host without it the whole splat chain died at
 * "no camera poses" before Brush was ever reached — the trainer was never the
 * blocker. COLMAP solves the same problem with structure-from-motion on CPU,
 * which means a scan can reconstruct end-to-end on a laptop.
 *
 * Per ADR 0001 this deliberately does **not** invent a new pose format: it
 * writes `colmap.poses.json` in the shape `lingbot-map.poses.json` already
 * uses (a 3×4 per frame under the key `cameraToWorld`, though COLMAP's is an
 * OpenCV world-to-camera), and a `colmap.point-cloud.ply` seed cloud mirroring
 * `lingbot-map.point-cloud.ply`. One reader in splat_train_dataset.ts serves
 * both producers.
 *
 * The two-pass mapper is not incidental. A single `colmap mapper` run over a
 * handheld indoor capture routinely registers a fraction of the frames and
 * then discards the model as "insufficient size"; re-running it seeded with
 * `--input_path <first model>` grows the reconstruction substantially (on the
 * capture this was built against: 11 → 20 of 22 images, 0.69px → 0.52px mean
 * reprojection error). The first pass's largest model is chosen by registered
 * image count, because COLMAP emits models in arbitrary order and `0` is not
 * reliably the best one.
 *
 * A run that finishes is not the same as a run that worked, and this driver used
 * to conflate them — see `ColmapReconstructionQuality` and
 * `DEFAULT_MIN_REGISTRATION_RATIO` for the measurement that now separates them.
 *
 * The frames of SEVERAL sessions in one model, with one camera each (registering a scan against a Place's other scans),
 * are solved by `runColmapJointPoses` in colmap_joint.ts. It builds its command lines with the builders exported
 * below and reads models with the readers below, so a COLMAP option that changes its spelling is fixed in one place;
 * this driver is exactly what it was: one session is one shared camera, flat images and the files above.
 */
import { locateTool, readEnv, runnerToolLookup } from '../exec_probe.ts'
import {
  budgetFromEnv,
  intFromEnv,
  isValidSessionDir,
  KILL_GRACE_MS,
  numFromEnv,
  runWithDeadline,
  writeRunnerManifest,
} from '../run_with_deadline.ts'
import type { ColmapCamera } from './colmap_model.ts'
import {
  COLMAP_3_13_SPELLING,
  colmapOptionsFor,
  colmapOptionsProblem,
  type ColmapSpelling,
  type HelpReader,
  spellParams,
  STAGE_COMMANDS,
} from './colmap_options.ts'
import {
  parseCamerasBin,
  parseImagesBin,
  parsePoints3DBin,
  pointsToPly,
  buildJointPosesJson,
  buildPosesJson,
  estimateUpAxis,
  rotationBetween,
  rotatePoint,
  rotateImagePose,
} from './colmap_model.ts'
import type { ColmapPosesManifest } from '../../src/world/manifests.ts'
import { buildPairList, exhaustivePairCount, formatMatchList, MAX_EXHAUSTIVE_IMAGES, SEQUENCE_WINDOW } from '../register/pair_list.ts'
import type { ScanReviewStatus } from '../../src/world/types.ts'
// The station grouping and the camera-centre conversion are both already
// written and already tested elsewhere; per ADR 0001 this reads them rather
// than re-deriving either. `viewpointsFromKeyframes` is the one place that
// turns `station` labels into groups of keyframes, and `openCvW2cToC2w` +
// `sfmCentresFromPoses` are the audited world-to-camera inverse — the
// translation column of `cameraToWorld` is NOT the camera centre, and reading
// it directly gives a plausible, wrong answer.
import { viewpointsFromKeyframes, type Viewpoint } from '../capture/known_distance.ts'
import { remoteSolve } from '../compute/stages.ts'
import { type KeyframeRecord, openCvW2cToC2w, readJpegDimensions, readKeyframes } from '../splat/splat_train_dataset.ts'
// The camera prior a joint solve gives each session, from its keyframe records.
import { cameraParamsArg, deriveSessionCameraPrior, groupFramesBySize, type JointFrame } from './colmap_sessions.ts'
import {
  metricCentresFromKeyframes, pairByFilename, sfmCentresFromPoses, umeyamaSimilarity,
  DEFAULT_MAX_RESIDUAL_M, type Vec3Tuple,
} from '../splat/splat_align.ts'
// A solve over several sessions keys its frames by `<sessionId>/kf-NNNNN.jpg`; `cameraCentres` and
// `measureSessionBaseline` take an option for that layout and nothing else here knows about it.
import { keyedRecords } from '../register/session_priors.ts'
import * as fs from 'node:fs/promises'
import { isNotFound, readBytes, writeWhole } from '../fs_util.ts'

export interface ColmapPosesRunOptions {
  /** Absolute path to the session directory (scans/sessions/<id>). */
  sessionDir: string
  /** COLMAP binary. Falls back to env COLMAP_BIN, then `colmap` on PATH. */
  colmapBin?: string
  /**
   * Feature type. SIFT is the default because it needs no model download and
   * proved more reliable than ALIKED on wide-baseline indoor captures — the
   * deep features matched more pairs but produced structure-less
   * registrations that yield no triangulated points.
   */
  featureType?: string
  /** Matcher type, paired with featureType. */
  matcherType?: string
  /** Longest image edge fed to feature extraction. */
  maxImageSize?: number
  /**
   * Where to write the scan's GLB, when the caller wants the seed cloud turned
   * into loadable geometry. Absent = write the PLY only (the previous
   * behaviour). See the call site in `runColmapPoses` for why this happens
   * inside the pose solve rather than in a job of its own.
   */
  glbOutPath?: string
  /**
   * Node-level provenance stamped into that GLB. `sessionId` defaults to the
   * one derived from `sessionDir`; the rest only the world coordinator knows.
   */
  glbProvenance?: { sessionId?: string; scanId?: string; capturedAt?: string }
  /** Injection seam for tests: replaces the subprocess spawn. */
  _spawn?: (bin: string, args: string[]) => Promise<{ code: number; stderr: string; timeoutReason?: string | null }>
  /**
   * Injection seam for tests: the help each COLMAP command prints, read in place of the binary's (colmap_options.ts). A
   * replaced `_spawn` without it is taken to be a COLMAP 3.13.
   */
  _colmapHelp?: HelpReader
  /**
   * Injection seam for tests, mirroring `_spawn`: replaces the PLY→GLB build.
   * Needed because the real builder pulls in `@gltf-transform/functions`, which
   * eagerly loads `sharp` and cannot be imported from a server unit test — the
   * same constraint that makes `lingbot_map.ts` import it lazily.
   */
  _buildScanGlb?: typeof import('../lingbot-map/lingbot_map_glb.ts').buildLingBotMapGlb
  /**
   * Stops the run when it fires: the job pump passes its job's signal, so a job
   * it has given up on does not leave its child running (F-27).
   */
  signal?: AbortSignal
}

export type ColmapPosesStatus = 'ok' | 'skipped' | 'error'

/** Why a solve was judged degenerate. Codes, so a caller can branch without parsing prose. */
export type ColmapQualityReason =
  | 'low-registration-ratio'
  | 'too-few-points'
  /** The spots the camera shot from did not come out apart — see {@link StationBaseline}. */
  | 'no-station-baseline'
  | 'tracking-path-mismatch'

/**
 * How far the camera actually travelled between the spots it shot from,
 * measured against how much it wobbled at a single spot.
 *
 * Why this exists at all: registration ratio and point count cannot see a
 * missing baseline. Measured on a real gimbal-on-a-tripod dome, 2026-08-30,
 * two 12-photo captures of the same room through the same 6 columns:
 *
 *                          within-spot spread   spot separation   ratio
 *   RUN A (tripod NOT moved)   5.19 / 5.01           0.106        0.020
 *   RUN B (tripod moved 1.8m)  0.069 / 0.139         9.863        70.9
 *
 * RUN A reported 12/12 registered, 4410 points, registrationRatio 1.000 and
 * `degenerate: false` — a "ready" verdict on a capture that cannot support a
 * metric reconstruction at all, because every photo was taken from one point in
 * space. Both existing gates are blind to that by construction: they count how
 * many frames were placed and how much structure was triangulated, and a
 * rotation-only capture can score perfectly on both.
 *
 * The measurement that does separate them is the one below. It is scale-free
 * (a ratio of two lengths in the same arbitrary solve units), so it needs no
 * metre stick and no calibration — which matters, because this runs before
 * anything has been sized.
 */
export interface StationBaseline {
  /** Spots ("stations") the solve actually placed at least one camera at. */
  stationCount: number
  /** Solved cameras backing those spots. */
  placedFrameCount: number
  /** Smallest distance between two spot centroids, in solve units. */
  minSeparation: number
  /** Largest RMS scatter of one spot's cameras about that spot's own centroid. */
  maxSpread: number
  /**
   * `minSeparation / maxSpread`. Null — not Infinity — when every spot rests on
   * a single camera and there is therefore no scatter to compare against:
   * `JSON.stringify(Infinity)` is `null` anyway, and a field that means "not
   * measurable" should say so rather than arrive as a mangled number.
   */
  separationRatio: number | null
}

/**
 * How good the solve that just succeeded actually is.
 *
 * Why this is a field and not a fourth `status` value: on 2026-08-30 a run over
 * a 17-keyframe phone capture registered 3 images and triangulated 1 point, and
 * reported `status: 'ok'` — indistinguishable from the same night's video
 * session, which registered 32 of 32 with 9362 points. COLMAP did not fail
 * there; it ran every step, exited 0, and wrote a real `colmap.poses.json`. So
 * `'error'` would be a lie (the tool worked) and `'skipped'` would be a bigger
 * one (it ran). What was missing was never a status value — it was the
 * measurement. That is ADR 0005 rule 3 read the other way round: rather than
 * widen the vocabulary to cover a claim nothing backs, attach the measurement
 * that lets the existing `'ok'` be true and the caller decide.
 *
 * `status` reuses `ScanReviewStatus` ('ready' | 'needs-review' | 'needs-rescan')
 * rather than inventing a private good/bad enum: that type is already this
 * repo's word for "how usable is this capture, and does the operator need to go
 * back", ADR 0005 names it as a member of the same verdict family, and ADR 0001
 * says reuse it. Only two of its three values are reachable today — see
 * `assessColmapQuality` for why 'needs-review' has no measurement behind it yet.
 */
export interface ColmapReconstructionQuality {
  /** `registeredImages / frameCount`, 0..1, rounded to 3 dp for the manifest. */
  registrationRatio: number
  /**
   * The one flag a caller must check before treating the poses as real.
   * Kept alongside `status` deliberately: a boolean cannot be got wrong by
   * comparing against the wrong string literal, and `status === 'needs-rescan'`
   * is exactly this. It is derived, never set independently.
   */
  degenerate: boolean
  status: ScanReviewStatus
  reasons: ColmapQualityReason[]
  /**
   * The baseline measurement, when this capture was one that HAS spots to
   * measure between (a tripod/station capture with at least two of them
   * placed). Absent on a walkthrough, where there are no repeated fixed spots
   * and the question is not asked — absent means "not measurable here", never
   * "measured and fine". ADR 0005 rule 3: the verdict carries its measurement.
   */
  baseline?: StationBaseline
  trackingPath?: TrackingPathFit
  /** What the verdict was measured against, so a manifest explains its own verdict. */
  thresholds: ColmapQualityThresholds
}

export interface TrackingPathFit {
  pairs: number
  /** Both distances use capture coordinates. A browser can have an unknown scale. */
  rmsError: number
  rmsRadius: number
  errorLimit: number
}

/**
 * Registration count alone can pass a visually plausible but collapsed room.
 * Compare camera centres only after removing arbitrary rotation, origin and scale.
 * Require a substantial walk in a single continuous tracking frame. A residual
 * comparable to the walk itself means the two paths cannot describe the same
 * geometry. Avoid rejecting short baselines on tracking noise alone.
 */
export function measureTrackingPath(records: KeyframeRecord[], solved: Map<string, Vec3Tuple>): TrackingPathFit | null {
  const tracked = records.filter(r => r.pose && r.file && solved.has(r.file))
  if (new Set(tracked.map(r => r.epoch ?? 0)).size !== 1) return null
  const centres = metricCentresFromKeyframes(tracked, [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1])
  const { source, target } = pairByFilename(solved, centres)
  // More than twice the three positions needed for a similarity fit.
  if (target.length < 8) return null
  const mean = centroidOf(target)
  const rmsRadius = Math.sqrt(target.reduce((sum, p) => sum + distanceBetween(p, mean) ** 2, 0) / target.length)
  if (!(rmsRadius > DEFAULT_MAX_RESIDUAL_M)) return null
  const { residualM: rmsError } = umeyamaSimilarity(source, target)
  if (!Number.isFinite(rmsError)) return null
  return { pairs: target.length, rmsError, rmsRadius, errorLimit: Math.max(DEFAULT_MAX_RESIDUAL_M, rmsRadius * 0.75) }
}

export interface ColmapQualityThresholds {
  minRegistrationRatio: number
  minPoints3D: number
  minStationSeparationRatio: number
}

/**
 * `ColmapPosesManifest` plus the quality verdict.
 *
 * The verdict belongs in `src/world/manifests.ts` beside the rest of the
 * manifest shape; it is declared here only because that file is owned by
 * another change in flight. Moving `ColmapReconstructionQuality` /
 * `ColmapQualityReason` / `ColmapQualityThresholds` there and adding a
 * `quality?: ColmapReconstructionQuality` field to `ColmapPosesManifest` makes
 * this alias collapse to nothing, with no call-site edits.
 */
/** How a solve matched its frames: every pair, or each frame with the next few of its own session (a long session). */
export interface ColmapMatchingRecord {
  kind: 'exhaustive' | 'sequence'
  pairCount: number
  /** For 'sequence': how many following frames each frame is matched with. */
  sequenceWindow?: number
}

export type ColmapPosesManifestWithQuality = ColmapPosesManifest & {
  quality?: ColmapReconstructionQuality
  /** How the frames were matched. */
  matching?: ColmapMatchingRecord
  /** Absolute path of the scan GLB built from the seed cloud, when one was. */
  glbPath?: string
  /** Why the GLB was not built, when a build was asked for and failed. */
  glbError?: string
  /**
   * {@link frameFingerprint} of the keyframes this solve was computed from.
   * Two manifests with different fingerprints describe different captures —
   * which is how the identical-answer replay described in `runColmapPoses`
   * would have been visible the first time instead of the third.
   */
  inputFingerprint?: string
  /** Whether an existing `colmap-work/` was kept (same frames) or rebuilt. */
  reusedWorkspace?: boolean
}

export interface ColmapPosesResult {
  /** Chosen native sparse model, internal to the runner. Never a published path. */
  modelDir?: string
  status: ColmapPosesStatus
  manifest: ColmapPosesManifestWithQuality
  /** Absolute path of the written poses.json, when status is 'ok'. */
  posesPath?: string
  /** Absolute path of the written seed cloud, when points were triangulated. */
  pointCloudPath?: string
  /** Absolute path of the scan GLB built from that cloud, when one was asked for. */
  glbPath?: string
  /** Points that reached the GLB — the same cloud, re-counted by its parser. */
  glbPointCount?: number
  /** Set when a requested GLB build failed. Never fails the run; see the call site. */
  glbError?: string
  registeredImages?: number
  pointCount?: number
  /**
   * Present whenever the solver actually produced a model, i.e. whenever
   * `status === 'ok'`. Callers that gate on `status !== 'ok'` alone are the
   * reason the 3-of-17 run reached the trainer.
   */
  quality?: ColmapReconstructionQuality
  log: string
  exitCode: number
}

/** GPU feature extraction needs a display on most hosts; CPU is the portable default. */
const USE_GPU = '0'

/**
 * Where to look for COLMAP when nobody named a binary and PATH has none.
 *
 * COLMAP's documented install on a box without sudo is the user-local
 * micromamba env in docs/pipelines/splat-train.md § Setup, and that env is NOT
 * on PATH unless you activate it — so on the machine that followed our own
 * instructions, `which colmap` fails while COLMAP 3.13.0 (with CUDA) sits at
 * that path. Reporting "not found" there is a false negative that reads like a
 * missing tool. The list is the shared table's (runnerToolLookups,
 * server/exec_probe.ts), the one every runner and GET /capabilities resolve
 * through: the documented install path is a fallback, never an override, and
 * COLMAP_BIN still wins over everything.
 */
const FALLBACK_COLMAP_BINS = runnerToolLookup('colmap').fallbacks

/** How the PATH probe for `colmap -h` ended. `not-tried` when the binary was named explicitly. */
export type ColmapProbe = 'not-tried' | 'found' | 'missing' | 'timed-out'

/** The PATH probe runs before every solve, so its budget is short. Untuned. */
const PATH_PROBE_MS = 30_000

/**
 * Resolve `colmapBin` to something runnable, or null, and say how the PATH probe
 * ended. A skip needs that: a probe that timed out does not show COLMAP is
 * missing. `probeMs` exists for tests.
 *
 * Resolution is the shared resolver's (`locateTool`, server/exec_probe.ts), so
 * this and GET /capabilities find the same binary. An explicit binary
 * (opts.colmapBin / COLMAP_BIN) is taken at its word and only probed; the bare
 * default `colmap` means "find one": PATH, then the documented install paths.
 * COLMAP adds one step: a PATH hit must also answer `colmap -h` within
 * `probeMs`, because a binary on PATH that hangs is not one to hand a solve to.
 * The returned bin is the absolute path the resolver found.
 */
export async function locateColmapBin(
  colmapBin: string,
  probeMs: number = PATH_PROBE_MS,
): Promise<{ bin: string | null; pathProbe: ColmapProbe }> {
  const lookup = runnerToolLookup('colmap')
  if (colmapBin !== 'colmap') {
    const named = await locateTool(lookup, { explicit: colmapBin })
    return { bin: named.found ? named.path ?? colmapBin : null, pathProbe: 'not-tried' }
  }
  let pathProbe: ColmapProbe = 'missing'
  const found = await locateTool(lookup, {
    // `colmap` is the unset default here: COLMAP_BIN was read by resolveParams already.
    env: (name) => (name === 'COLMAP_BIN' ? undefined : readEnv(name)),
    acceptPathHit: async (hit) => {
      pathProbe = await answersHelp(hit, probeMs)
      return pathProbe === 'found'
    },
  })
  return { bin: found.found ? found.path ?? null : null, pathProbe }
}

/** `locateColmapBin`, reduced to the binary path (or null). */
export async function resolveColmapBin(colmapBin: string): Promise<string | null> {
  return (await locateColmapBin(colmapBin)).bin
}

/**
 * The skip for a run that found no COLMAP. A PATH probe that ran out of time is
 * named as such: COLMAP may well be installed, and "not found" would send the
 * operator looking for a binary that is already there.
 */
export function colmapNotFoundSkip(
  colmapBin: string,
  pathProbe: ColmapProbe,
): { skippedReason: string; remediation: string } {
  if (pathProbe === 'timed-out') {
    return {
      skippedReason: 'COLMAP probe timed out: `colmap -h` did not answer in time on PATH, so COLMAP was not confirmed',
      remediation: 'Check that `colmap -h` runs in a shell, or set COLMAP_BIN to the full path of a working binary.',
    }
  }
  return {
    skippedReason: colmapBin === 'colmap'
      ? `COLMAP binary not found on PATH or at ${FALLBACK_COLMAP_BINS.join(', ')}`
      : `COLMAP binary not found: ${colmapBin}`,
    remediation: runnerToolLookup('colmap').remediation,
  }
}

export function resolveParams(opts: ColmapPosesRunOptions) {
  return {
    colmapBin: opts.colmapBin ?? process.env.COLMAP_BIN ?? 'colmap',
    featureType: opts.featureType ?? process.env.COLMAP_FEATURE_TYPE ?? 'SIFT',
    // `SIFT` here means SIFT features matched by brute force, and it is passed
    // as the COLMAP being run names that (`spellParams`, colmap_options.ts):
    // FeatureMatcherType is an enum, and COLMAP rejects an unknown member
    // outright. On the conda-forge COLMAP 3.13.0 our setup docs install, SIFT
    // is the only accepted value (`Unknown string value: SIFT_BRUTEFORCE for
    // enum: FeatureMatcherType.` → exit 1; SIFT_BRUTEFORCE / BRUTE_FORCE /
    // ALIKED / LIGHTGLUE / ALIKED_LIGHTGLUE were all probed and rejected). On
    // Homebrew's 4.1.1 it is the other way round: `SIFT` is rejected and
    // `SIFT_BRUTEFORCE` is the default.
    matcherType: opts.matcherType ?? process.env.COLMAP_MATCHER_TYPE ?? 'SIFT',
    maxImageSize: intFromEnv('COLMAP_MAX_IMAGE_SIZE', opts.maxImageSize ?? 1600),
  }
}

/**
 * Fraction of the offered keyframes that must end up posed.
 *
 * The runs this was measured against, all on 2026-08-30, all `status: 'ok'`:
 *
 *   sess-video-20260830-033839   32/32 registered (1.000), 9362 points  — trained fine
 *   sess-video-…    (re-run)     32/32 registered (1.000), 9366 points  — stable
 *   sess-a7e2f642-…              3/17  registered (0.176), 1 point      — useless
 *   sess-a7e2f642-… (re-run)     2/17  registered (0.118), 159 points   — useless
 *
 * The re-runs matter more than the count suggests. The good capture reproduced
 * to within four points; the bad one did not reproduce at all — same 17 images,
 * same binary, and the mapper landed on a different model, because its RANSAC
 * initialisation is stochastic and a capture this weak has no dominant solution
 * to converge on. So the *ratio* is the stable signal on a bad capture and the
 * point count is not: 159 points would have cleared the floor below, and only
 * the ratio caught that run. Keep both gates; do not collapse them.
 *
 * Points an order of magnitude apart do not locate a boundary: every value
 * in (0.18, 1.00) separates them equally well, so this number is chosen on what
 * it *means*, not on where the data splits. Below 0.6, more than a third of the
 * walked path has no pose at all, so the splat can only ever cover a fragment of
 * the room the operator believes they scanned — and the poses that remain come
 * from one small cluster of views, which is the failure mode above rather than a
 * milder version of it. Picking 0.6 also leaves headroom for the ordinary loss
 * of a few motion-blurred frames at turns (the good run lost none, so the real
 * headroom is unmeasured and 0.6 is the conservative read of that).
 *
 * ADR 0005 rule 5 wants tolerances measured rather than chosen. Two datapoints
 * is not a measurement of a boundary, and pretending otherwise would be the
 * same dishonesty this gate exists to fix — so the number is overridable
 * (COLMAP_MIN_REGISTRATION_RATIO) and should be re-derived once there are
 * enough runs to plot registration ratio against whether the splat was usable.
 */
export const DEFAULT_MIN_REGISTRATION_RATIO = 0.6

/**
 * Triangulated points below which the model has no structure, whatever the ratio.
 *
 * The 3-of-17 run triangulated exactly 1 point. A reconstruction can register a
 * high *fraction* of a short session and still be that empty, which the ratio
 * gate above would wave through — hence a second, independent floor. Downstream,
 * this cloud seeds Brush and is one half of the Umeyama correspondence in
 * `SplatAlignManifest`; neither can do anything with single digits.
 *
 * 100 is deliberately low, and this floor is the weaker of the two: the good run
 * clears it by ~2 orders of magnitude (9362), but the bad capture's re-run
 * produced 159 and cleared it as well. Setting it high enough to have caught
 * that would be fitting a threshold to one stochastic sample, so it stays where
 * it only ever catches the unambiguous case — a model with no structure at all —
 * and the ratio does the real work. Override with COLMAP_MIN_POINTS3D; 0
 * disables the check.
 */
export const DEFAULT_MIN_POINTS_3D = 100

/**
 * How far apart the spots must come out, as a multiple of one spot's own scatter.
 *
 * Chosen from the two real dome captures in {@link StationBaseline}, not from
 * intuition. In solve units:
 *
 *   RUN A  tripod NOT moved   separation 0.106,  worst spread 5.19  → ratio 0.020
 *   RUN B  tripod moved 1.8m  separation 9.863,  worst spread 0.139 → ratio 70.9
 *
 * The two runs sit on opposite sides of 1 by a factor of ~50 each way, and 1 is
 * where the ratio *means* something rather than merely separating the data: at
 * exactly 1 the gap between two spots is the same size as the slop within one
 * spot, so below it the solve cannot tell the spots apart from noise, and the
 * second sweep adds nothing the first did not already have. Anywhere in
 * (0.02, 70) separates these two captures equally well, so — as with
 * DEFAULT_MIN_REGISTRATION_RATIO — the number is picked on meaning and left
 * overridable (COLMAP_MIN_STATION_SEPARATION_RATIO) rather than fitted to two
 * points, per ADR 0005 rule 5.
 *
 * Deliberately NOT a bar on solve quality: RUN B is a weak capture (9 of 12
 * registered, 372 points — a real room has blank walls, unlike the 36/36,
 * 9,914-point synthetic fixture) and it clears this by two orders of magnitude,
 * because the question asked here is only "did the tripod move", which is
 * independent of how well the room photographed.
 */
export const DEFAULT_MIN_STATION_SEPARATION_RATIO = 1

export function resolveQualityThresholds(): ColmapQualityThresholds {
  return {
    minRegistrationRatio: numFromEnv('COLMAP_MIN_REGISTRATION_RATIO', DEFAULT_MIN_REGISTRATION_RATIO),
    minPoints3D: numFromEnv('COLMAP_MIN_POINTS3D', DEFAULT_MIN_POINTS_3D),
    minStationSeparationRatio: numFromEnv(
      'COLMAP_MIN_STATION_SEPARATION_RATIO',
      DEFAULT_MIN_STATION_SEPARATION_RATIO,
    ),
  }
}

/**
 * Camera centres by keyframe filename, from a solved model.
 *
 * Every step is an existing, tested one: `buildPosesJson` writes the OpenCV
 * world-to-camera 3×4 (misleadingly keyed `cameraToWorld`, for the format
 * reasons in its own comment), `openCvW2cToC2w` inverts it, and
 * `sfmCentresFromPoses` reads the centre off the result. Hand-rolling
 * -Rᵀ·t here would be a fourth copy of an inverse that has already been got
 * wrong once in this repo's history.
 */
export function cameraCentres(
  images: Parameters<typeof buildPosesJson>[0],
  options: { keepFolder?: boolean } = {},
): Map<string, Vec3Tuple> {
  const c2w = new Map<string, number[][]>()
  // A joint solve keys its frames by the whole path, `<sessionId>/kf-NNNNN.jpg` (see `buildJointPosesJson`), because the
  // basename is the same in every session. The default is the single-session key, the basename, as before.
  const frames = options.keepFolder ? buildJointPosesJson(images, {}).frames : buildPosesJson(images).frames
  for (const frame of frames) {
    const m = openCvW2cToC2w(frame.cameraToWorld)
    if (m) c2w.set(frame.file, m)
  }
  return sfmCentresFromPoses(c2w)
}

/**
 * Measure the baseline between the spots a station capture was shot from.
 *
 * Returns null when the question does not apply: a walkthrough (no `station`
 * labels at all, so `viewpointsFromKeyframes` yields nothing) or a solve that
 * placed cameras at fewer than two of the spots. Null is "not measurable",
 * and {@link assessColmapQuality} treats it as such — it never stands in for a
 * pass. A single-station capture is refused earlier, by `station_dome.ts`.
 *
 * `minSeparation` is the *smallest* gap between any two spots and `maxSpread`
 * the *largest* scatter within any one of them, so the ratio describes the
 * worst-separated pair rather than an average that a well-separated pair could
 * carry. The scatter is RMS distance from the spot's own centroid — the same
 * quantity `solveKnownDistanceFrame` publishes as `viewpointScatterM`, one
 * scale factor away.
 */
export function measureStationBaseline(
  centres: Map<string, Vec3Tuple>,
  viewpoints: Viewpoint[],
): StationBaseline | null {
  const placed: Array<{ centroid: Vec3Tuple; spread: number; count: number }> = []
  for (const vp of viewpoints) {
    const solved: Vec3Tuple[] = []
    for (const file of vp.files) {
      const c = centres.get(file)
      if (c && c.every(Number.isFinite)) solved.push(c)
    }
    if (solved.length === 0) continue
    const c = centroidOf(solved)
    const spread = Math.sqrt(solved.reduce((acc, p) => acc + distanceBetween(p, c) ** 2, 0) / solved.length)
    placed.push({ centroid: c, spread, count: solved.length })
  }
  if (placed.length < 2) return null

  let minSeparation = Infinity
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const d = distanceBetween(placed[i].centroid, placed[j].centroid)
      if (d < minSeparation) minSeparation = d
    }
  }
  const maxSpread = Math.max(...placed.map((p) => p.spread))
  return {
    stationCount: placed.length,
    placedFrameCount: placed.reduce((n, p) => n + p.count, 0),
    minSeparation: round4(minSeparation),
    maxSpread: round4(maxSpread),
    separationRatio: maxSpread > 0 ? round4(minSeparation / maxSpread) : null,
  }
}

/**
 * {@link measureStationBaseline} for a session on disk. Never throws.
 *
 * `options.folder` is for a session solved jointly with others: its frames are then keyed `<folder>/kf-NNNNN.jpg` in
 * the solve, so the keyframe records get the same prefix before `viewpointsFromKeyframes` groups them, and only the
 * solved images of that folder are read. Without it, the keys are the bare filenames of a single-session solve.
 */
export async function measureSessionBaseline(
  sessionDir: string,
  images: Parameters<typeof buildPosesJson>[0],
  options: { folder?: string } = {},
): Promise<StationBaseline | null> {
  try {
    const { folder } = options
    const records = await readKeyframes(sessionDir)
    const viewpoints = viewpointsFromKeyframes(folder ? keyedRecords(records, folder) : records)
    if (viewpoints.length < 2) return null
    const ofSession = folder ? images.filter((image) => image.name.startsWith(`${folder}/`)) : images
    return measureStationBaseline(cameraCentres(ofSession, { keepFolder: Boolean(folder) }), viewpoints)
  } catch {
    // An unreadable keyframes.jsonl leaves the baseline unmeasured, which is
    // reported as unmeasured. It must never be reported as measured and fine.
    return null
  }
}

function centroidOf(points: Vec3Tuple[]): Vec3Tuple {
  const sum: Vec3Tuple = [0, 0, 0]
  for (const p of points) {
    sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2]
  }
  return [sum[0] / points.length, sum[1] / points.length, sum[2] / points.length]
}

function distanceBetween(a: Vec3Tuple, b: Vec3Tuple): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

/**
 * Judge a completed solve. Pure, so the thresholds can be exercised directly.
 *
 * Only 'ready' and 'needs-rescan' come out of this today. A 'needs-review' band
 * — "posed enough to look at, not enough to trust" — is plausible and is left
 * unreachable on purpose: there is no run on record that landed between the two
 * measured cases, so any boundary for it would be invented, and ADR 0005 rule 5
 * is explicit that a tolerance set on intuition is worse than no check. The
 * value stays in the union so adding that band later needs evidence, not a type
 * change.
 */
export function assessColmapQuality(
  input: {
    registeredImages: number
    frameCount: number
    pointCount: number
    /** From {@link measureSessionBaseline}. Null/absent = not a capture this can be asked of. */
    trackingPath?: TrackingPathFit | null
    baseline?: StationBaseline | null
  },
  thresholds: ColmapQualityThresholds = resolveQualityThresholds(),
): ColmapReconstructionQuality {
  const ratio = input.frameCount > 0 ? input.registeredImages / input.frameCount : 0
  const reasons: ColmapQualityReason[] = []
  if (ratio < thresholds.minRegistrationRatio) reasons.push('low-registration-ratio')
  if (input.pointCount < thresholds.minPoints3D) reasons.push('too-few-points')
  // The gate the other two cannot see (see StationBaseline): a capture that
  // registered every frame and triangulated thousands of points, from a camera
  // that never left the spot it was standing on. Only asked when there is
  // something to ask it of — an unmeasurable baseline adds no reason, and adds
  // no reassurance either.
  const baseline = input.baseline ?? null
  if (
    baseline && baseline.separationRatio !== null &&
    baseline.separationRatio < thresholds.minStationSeparationRatio
  ) {
    reasons.push('no-station-baseline')
  }

  const trackingPath = input.trackingPath
  if (trackingPath && trackingPath.rmsError > trackingPath.errorLimit) {
    reasons.push('tracking-path-mismatch')
  }
  const degenerate = reasons.length > 0
  return {
    registrationRatio: Math.round(ratio * 1000) / 1000,
    degenerate,
    status: degenerate ? 'needs-rescan' : 'ready',
    reasons,
    ...(baseline ? { baseline } : {}),
    ...(trackingPath ? { trackingPath } : {}),
    thresholds,
  }
}

/**
 * Say what went wrong in the words of someone holding a phone in a room.
 *
 * The real cause on 2026-08-30 was a dim, low-texture room — SIFT found 50–330
 * features per frame where a well-lit textured one gives thousands — so the fix
 * is light, texture and parallax, in that order. "Structure-from-motion failed
 * to converge" is true and useless; nobody can act on it, and the operator who
 * needs it is the one standing in the room that produced it.
 */
export function degenerateRemediation(
  quality: ColmapReconstructionQuality,
  input: { registeredImages: number; frameCount: number; pointCount: number },
): string {
  const thin: string[] = []
  if (quality.reasons.includes('low-registration-ratio')) {
    thin.push(
      `only ${input.registeredImages} of ${input.frameCount} photos could be placed in 3D ` +
      `(${Math.round(quality.registrationRatio * 100)}%, and at least ` +
      `${Math.round(quality.thresholds.minRegistrationRatio * 100)}% is needed)`,
    )
  }
  if (quality.reasons.includes('too-few-points')) {
    thin.push(
      `the scan found ${input.pointCount} point(s) of shared detail between photos ` +
      `(at least ${quality.thresholds.minPoints3D} is needed)`,
    )
  }

  const parts: string[] = []
  if (quality.reasons.includes('tracking-path-mismatch')) {
    parts.push('The reconstructed camera path disagrees with tracking. Scan again slowly, keeping the same ' +
      'corners in several photos as you move sideways. Include the floor and ceiling along each wall.')
  }
  if (thin.length > 0) {
    parts.push(
      `This scan came out too thin to use: ${thin.join(', and ')}. ` +
      'That almost always means the room was too dark or too plain for the camera to ' +
      'recognise the same spot in two photos. To re-scan: turn on every light and open the ' +
      'blinds; aim at things with visible pattern and detail — bookshelves, pictures, ' +
      'furniture, a patterned rug — rather than bare walls, plain floors or anything ' +
      'shiny; and walk sideways through the room as you scan instead of turning on the ' +
      'spot, because the camera needs to see the same object from two different places to ' +
      'work out how far away it is. Move slowly enough that nothing blurs.',
    )
  }

  // The tripod case is a different failure with a different fix, so it gets its
  // own sentences rather than being folded into the dark-room advice above: the
  // photos can be perfectly lit, perfectly sharp, and every one of them placed
  // in 3D, and the capture still be unusable because the camera never left the
  // spot it was standing on.
  const baseline = quality.baseline
  if (quality.reasons.includes('no-station-baseline') && baseline) {
    parts.push(
      `The photos say the camera never really moved: the ${baseline.stationCount} spots it was set up at ` +
      `came out only ${baseline.minSeparation} apart, while the photos taken at a single spot are already ` +
      `spread ${baseline.maxSpread} across — so the two sets of photos were taken from what is, as far as ` +
      'this scan can tell, the same place. Turning the camera on the spot cannot show how far away ' +
      'anything is, however many photos are taken. To re-scan: take the full set of photos, then pick the ' +
      'tripod up and physically move it a few paces — a metre or two, across the room, not a turn where it ' +
      'stands — and take a full set again from there. Aim for spots that are well apart but can still both ' +
      'see some of the same furniture, and use three or four of them rather than two if you can.',
    )
  }

  return parts.join(' ')
}

/** Name of every keyframe COLMAP is fed, and the only files the fingerprint covers. */
export const KEYFRAME_RE = /^kf-\d+\.jpg$/

/**
 * Identity of the *frames* a solve is computed from.
 *
 * Why the content and not the count: on 2026-08-30 two different 12-photo dome
 * captures landed in the same session directory, the second overwriting the
 * first's `kf-*.jpg`, and the re-queued solve reused the sparse model already
 * sitting in `colmap-work/` — returning the FIRST capture's answer, byte for
 * byte (same 4,410 points, same station separation of 0.106), in 4.8 s. The
 * frames had completely changed and every cheap key was blind to it: the count
 * was 12 both times, the filenames were `kf-00000.jpg`…`kf-00011.jpg` both
 * times, and the directory's own mtime says nothing about what is in the files.
 * Hashing the bytes is the only key that changes exactly when the input does.
 *
 * Cost is one read of each keyframe (a few MB, ~10 ms for a 12-photo dome)
 * against a solve measured in minutes, and it is paid once per run.
 */
export async function frameFingerprint(sessionDir: string, names: string[]): Promise<string> {
  const lines: string[] = []
  for (const name of [...names].sort()) {
    const bytes = await readBytes(`${sessionDir}/${name}`)
    lines.push(`${name} ${bytes.byteLength} ${await sha256Hex(bytes)}`)
  }
  return await sha256Hex(new TextEncoder().encode(lines.join('\n')))
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The shared session-dir check (server/run_with_deadline.ts), re-exported under the name this module always had. */
export { isValidSessionDir }

/**
 * Two hours per COLMAP step. Each of the four steps (feature extraction,
 * exhaustive matching, the mapper, and the mapper's grow pass) gets its own
 * budget. A healthy solve of a few hundred keyframes is well inside this on
 * CPU. Untuned.
 */
const DEFAULT_COLMAP_TIMEOUT_MS = 2 * 60 * 60 * 1000

/** One COLMAP step's budget in milliseconds: `COLMAP_TIMEOUT_MS`, else two hours. The registration job's own limit on a whole run is tighter and sits beside it. */
export function colmapStepBudgetMs(): number {
  return budgetFromEnv('COLMAP_TIMEOUT_MS', DEFAULT_COLMAP_TIMEOUT_MS)
}

export async function defaultSpawn(
  bin: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ code: number; stderr: string; timeoutReason: string | null }> {
  const out = await runWithDeadline(
    bin,
    { args, stdout: 'piped', stderr: 'piped' },
    colmapStepBudgetMs(),
    KILL_GRACE_MS,
    signal,
  )
  return { code: out.code, stderr: new TextDecoder().decode(out.stderr).slice(-4000), timeoutReason: out.timeoutReason }
}

/**
 * Runs one COLMAP step and says how it ended: null on success, otherwise a sentence for the manifest. Every step's
 * output is appended to `logs`. Shared by the single-session solve and the joint one, so both report a failure in
 * the same words.
 *
 * COLMAP matches SIFT features on a CPU through the faiss library, and some builds abort in it: Homebrew's COLMAP 4.2.1
 * with faiss 1.16.1 does on the first pictures it matches (macOS, 2026-12-11). A matcher that faiss brought down is run
 * again on COLMAP's own brute-force matcher, which compares every feature and needs no faiss.
 */
export function createStepRunner(
  spawn: NonNullable<ColmapPosesRunOptions['_spawn']>,
  colmapBin: string,
  logs: string[],
): (label: string, args: string[]) => Promise<string | null> {
  const run = async (label: string, args: string[]) => {
    const ended = await spawn(colmapBin, args)
    logs.push(`[${label}] exit=${ended.code}${ended.timeoutReason ? ` (${ended.timeoutReason})` : ''}\n${ended.stderr}`)
    return ended
  }
  return async (label, args) => {
    let { code, stderr, timeoutReason } = await run(label, args)
    if (code !== 0 && !timeoutReason && /^(exhaustive_matcher|matches_importer)$/.test(args[0] ?? '') && /\bfaiss\b/.test(stderr)) {
      ;({ code, stderr, timeoutReason } = await run(label, [...args, '--SiftMatching.cpu_brute_force_matcher', '1']))
    }
    if (code === 0) return null
    if (timeoutReason) return `${label} ${timeoutReason} and was stopped`
    // Carry COLMAP's own last words into the message that reaches the manifest.
    // `logs` is only returned to the caller and then dropped, so a manifest
    // reading `feature_extractor failed (exit 1)` is a dead end — that is
    // exactly how the two option-name bugs fixed in this file (see the
    // `--SiftExtraction.max_image_size` and matcher-type comments) stayed
    // invisible for as long as they did. The last
    // lines, not the first: COLMAP logs progress before it complains.
    // (splat_train.ts has the same-shaped `stderrTail`; it is not imported here
    // because splat_train.ts already imports THIS module — sharing it would
    // make the two files circular for two lines of string handling.)
    const tail = stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' | ')
    return tail ? `${label} failed (exit ${code}): ${tail.slice(-400)}` : `${label} failed (exit ${code})`
  }
}

/**
 * The `feature_extractor` command line. `reader` is the part that decides which images are read and which cameras they
 * get: `--ImageReader.single_camera 1` for the one session of `runColmapPoses`, and for each session of a joint solve
 * its own image list, one camera for its folder and that camera's prior ({@link jointReaderArgs}). Everything else
 * is the same for both, so an option spelling that COLMAP stops accepting is fixed in one place.
 *
 * `params.maxImageSizeOption` is the name the COLMAP being run gives the longest image edge (`spellParams`,
 * colmap_options.ts); without one it is COLMAP 3.13's.
 */
export function featureExtractorArgs(
  params: Pick<ReturnType<typeof resolveParams>, 'featureType' | 'maxImageSize'> & {
    maxImageSizeOption?: ColmapSpelling['maxImageSizeOption']
  },
  database: string,
  imagePath: string,
  reader: string[],
  cameraModel = 'SIMPLE_RADIAL',
): string[] {
  return [
    'feature_extractor',
    '--database_path', database,
    '--image_path', imagePath,
    ...reader,
    '--ImageReader.camera_model', cameraModel,
    '--FeatureExtraction.type', params.featureType,
    '--FeatureExtraction.use_gpu', USE_GPU,
    // In COLMAP 3.13 `max_image_size` lives under SiftExtraction, NOT
    // FeatureExtraction: 3.13 moved the extractor-generic options (type,
    // use_gpu, num_threads, gpu_index) to the `FeatureExtraction.*` prefix and
    // left the SIFT-specific ones behind. Getting this wrong is not a warning:
    // COLMAP aborts the whole step. Measured against the build this repo's own
    // setup instructions produce (COLMAP 3.13.0 from conda-forge):
    //   E … option_manager.cc:976] Failed to parse options - unrecognised
    //   option '--FeatureExtraction.max_image_size'.  → exit 1, 40ms,
    // i.e. every colmap-poses run failed before extracting a single feature.
    // COLMAP 4.x moved it to `--FeatureExtraction.max_image_size` and has no
    // `--SiftExtraction.max_image_size` (Homebrew's 4.1.1, 2026-12-02), so the
    // name is read from the binary's own help (colmap_options.ts). 3.12
    // (Ubuntu's apt package) lacks the FeatureExtraction.* and
    // FeatureMatching.* options altogether.
    params.maxImageSizeOption ?? COLMAP_3_13_SPELLING.maxImageSizeOption, String(params.maxImageSize),
  ]
}

/** `exhaustive_matcher`: every image against every other. A joint solve refuses it beyond about 100 images (pair_list.ts). */
export function exhaustiveMatcherArgs(
  params: Pick<ReturnType<typeof resolveParams>, 'matcherType'>,
  database: string,
): string[] {
  return [
    'exhaustive_matcher',
    '--database_path', database,
    '--FeatureMatching.type', params.matcherType,
    '--FeatureMatching.use_gpu', USE_GPU,
  ]
}

/**
 * `matches_importer` over an explicit pair list: one `name name` pair per line in `pairsPath`, names being the image
 * paths under `--image_path`. What a joint solve matches with when the poses say which pairs can overlap.
 */
export function matchesImporterArgs(
  params: Pick<ReturnType<typeof resolveParams>, 'matcherType'>,
  database: string,
  pairsPath: string,
): string[] {
  return [
    'matches_importer',
    '--database_path', database,
    '--match_list_path', pairsPath,
    '--match_type', 'pairs',
    '--FeatureMatching.type', params.matcherType,
    '--FeatureMatching.use_gpu', USE_GPU,
  ]
}

/** The first `mapper` pass: a new model, built from scratch, into `outputPath`. */
export function mapperArgs(database: string, imagePath: string, outputPath: string): string[] {
  return [
    'mapper',
    '--database_path', database,
    '--image_path', imagePath,
    '--output_path', outputPath,
    // Stock thresholds assume a large, densely-overlapping capture. A handheld
    // room sweep is neither, and the default init routinely registers a
    // handful of frames before discarding the model as "insufficient size".
    '--Mapper.init_min_num_inliers', '25',
    '--Mapper.abs_pose_min_num_inliers', '12',
    '--Mapper.min_num_matches', '12',
    '--Mapper.init_min_tri_angle', '2',
    '--Mapper.tri_min_angle', '0.5',
  ]
}

/** The second `mapper` pass, seeded from the best first-pass model in `inputPath`: see the file header. */
export function growMapperArgs(database: string, imagePath: string, inputPath: string, outputPath: string): string[] {
  return [
    'mapper',
    '--database_path', database,
    '--image_path', imagePath,
    '--input_path', inputPath,
    '--output_path', outputPath,
    '--Mapper.abs_pose_min_num_inliers', '12',
    '--Mapper.min_num_matches', '12',
  ]
}

/**
 * The `--ImageReader.camera_params` of one session, from the same prior a joint solve gives each of its sessions
 * (`deriveSessionCameraPrior`). Where any keyframe reports its lens as fx and fy (the iOS and Quest apps), those
 * keyframes alone make it, as before: they are the runtime's own measurement of the frame. Where none does, every
 * keyframe is offered, so a session that reports only a field of view (the web scanner) starts from that. The prior's
 * own screens still apply: a session that reports only the AR runtimes' 60 degree placeholder, a field of view that is
 * implausible at the size of the JPEG, or no lens at all gets nothing, and COLMAP starts from its own guess. The mapper
 * refines the focal length either way.
 *
 * A workspace kept from an earlier solve of the same frames keeps the camera it was extracted with: COLMAP's extractor
 * skips images already in its database (see "Never solve one capture and report another's answer" below).
 *
 * A field of view used to get nothing too. Measured 2026-12-03 with Homebrew's COLMAP 4.1.1 on the rendered walk of
 * colmap_toy_sfm.test.ts, 10 runs from COLMAP's own guess: every run registered 28 of 28 frames, was judged not
 * degenerate and reported ok, yet only 4 came out right. 4 fitted a focal length 4% to 23% off, and 2 a right one with
 * the camera centres 17 to 19 cm from where they were (the mapper is multithreaded and seeded at random, so each run
 * settles differently). Started from the field of view, COLMAP is given what it is given for the same frames reported
 * in pixels, and 10 runs of 10 came out right: the focal length 0.1% off and the centres 1.85 cm from the recorded ones,
 * which carry 1 cm of noise on each axis.
 */
function reportedLensArgs(all: readonly KeyframeRecord[], size: { width: number; height: number }): string[] {
  const measured = all.filter((record) => {
    const { fx, fy } = record.intrinsics ?? {}
    return typeof fx === 'number' && fx > 0 && typeof fy === 'number' && fy > 0
  })
  const records = measured.length > 0 ? measured : all
  const params = cameraParamsArg(deriveSessionCameraPrior('', records, size))
  return params ? ['--ImageReader.camera_params', params] : []
}

/** The size of each frame, without those whose JPEG header cannot be read: the dataset builder reads the same header and drops them. */
async function frameSizes(sessionDir: string, names: readonly string[]): Promise<JointFrame[]> {
  const frames: JointFrame[] = []
  for (const file of names) {
    const size = readJpegDimensions(await readBytes(`${sessionDir}/${file}`))
    if (size) frames.push({ file, width: size.w, height: size.h })
  }
  return frames
}

export async function runColmapPoses(opts: ColmapPosesRunOptions): Promise<ColmapPosesResult> {
  const params = resolveParams(opts)
  const { sessionDir } = opts
  const started = Date.now()
  const manifestPath = `${sessionDir}/colmap-poses.manifest.json`

  const base: ColmapPosesManifest = {
    schemaVersion: 1,
    tool: 'colmap',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionDir,
    sessionId: sessionDir.split(/[\\/]/).filter(Boolean).pop(),
    params,
  }

  if (!isValidSessionDir(sessionDir)) {
    return finish(manifestPath, { ...base, status: 'error', error: 'invalid session directory' }, 2, '', started)
  }

  // A missing COLMAP is a *skip*, not an error: the server keeps running and
  // the UI shows a remediation, matching how splat_train treats a missing Brush.
  const located = await locateColmapBin(params.colmapBin)
  const resolvedBin = located.bin
  if (!resolvedBin) {
    return finish(manifestPath, {
      ...base,
      status: 'skipped',
      ...colmapNotFoundSkip(params.colmapBin, located.pathProbe),
    }, 0, '', started)
  }
  // Record what we actually ran, not what we were asked for — `base.params` is
  // this same object, so a manifest from a fallback-resolved run names the
  // binary a reader can re-run by hand.
  params.colmapBin = resolvedBin

  // A COLMAP that lacks an option the steps pass would stop on it with exit 1;
  // the skip says which option and what to install instead (colmap_options.ts).
  const colmapOptions = await colmapOptionsFor(resolvedBin, opts)
  const unusable = colmapOptionsProblem(colmapOptions, STAGE_COMMANDS['colmap-poses'])
  if (unusable) return finish(manifestPath, { ...base, status: 'skipped', ...unusable }, 0, '', started)
  const spelled = spellParams(params, colmapOptions.spelling)

  // COLMAP wants an image root it owns. Keyframes are hardlinked (falling back
  // to a copy across devices) into a workspace so the session dir keeps its
  // flat kf-*.jpg layout and COLMAP's own outputs stay quarantined.
  const work = `${sessionDir}/colmap-work`
  const imagesDir = `${work}/images`
  const fingerprintPath = `${work}/input.fingerprint`

  const frameNames: string[] = []
  for (const entry of await fs.readdir(sessionDir, { withFileTypes: true })) {
    if (entry.isFile() && KEYFRAME_RE.test(entry.name)) frameNames.push(entry.name)
  }
  frameNames.sort()

  if (frameNames.length < 3) {
    return finish(manifestPath, {
      ...base,
      status: 'skipped',
      skippedReason: `only ${frameNames.length} keyframe(s) in session — structure-from-motion needs at least 3`,
      remediation: 'Capture more frames, walking between them so the views have parallax.',
    }, 0, '', started)
  }

  // ── Never solve one capture and report another's answer ───────────────────
  //
  // `colmap-work/` holds a feature database keyed by image *filename* and one
  // or more sparse models built from it, and both survive a re-run: COLMAP's
  // feature extractor skips images already in the database (by name, not by
  // content) and its mapper writes each new model alongside the old ones, which
  // `largestModel` then picks the biggest of — the previous capture's included.
  // So a session whose `kf-*.jpg` were replaced re-ran every step in seconds
  // and returned the earlier capture's reconstruction unchanged. Measured
  // 2026-08-30: 12 new photos, 4.8 s, and an answer identical to the run before
  // it down to the point count.
  //
  // Reuse on UNCHANGED frames is still legitimate and still happens — a job
  // re-queued by hand over the same session skips the expensive extraction.
  // What is not legitimate is reuse across a change, so the workspace is keyed
  // on the frames themselves and thrown away wholesale when they differ.
  // Wholesale, not per-file: a stale row in the feature database and a stale
  // model directory are as wrong as a stale image, and none of them can be
  // repaired in place.
  const fingerprint = await frameFingerprint(sessionDir, frameNames)
  let cachedFingerprint: string | null = null
  try {
    cachedFingerprint = (await fs.readFile(fingerprintPath, 'utf8')).trim()
  } catch {
    // No record of what the workspace was built from.
  }
  let workspaceExists = true
  try {
    await fs.stat(work)
  } catch {
    workspaceExists = false
  }
  const reusedWorkspace = workspaceExists && cachedFingerprint === fingerprint
  if (workspaceExists && !reusedWorkspace) {
    // An unfingerprinted workspace (written before this check existed, or by an
    // interrupted run) cannot prove it matches, so it is discarded too.
    console.warn(
      `[colmap-poses] ${base.sessionId ?? sessionDir}: keyframes changed since the last solve ` +
      `(${cachedFingerprint ? `${cachedFingerprint.slice(0, 12)} → ${fingerprint.slice(0, 12)}` : 'no recorded fingerprint'}) ` +
      '— discarding colmap-work/ and re-solving from scratch',
    )
    await fs.rm(work, { recursive: true })
  }
  await fs.mkdir(imagesDir, { recursive: true })
  await fs.writeFile(fingerprintPath, fingerprint)

  let linked = 0
  for (const name of frameNames) {
    const dest = `${imagesDir}/${name}`
    try {
      await fs.rm(dest)
    } catch {
      // not present — fine
    }
    try {
      await fs.link(`${sessionDir}/${name}`, dest)
    } catch {
      await fs.copyFile(`${sessionDir}/${name}`, dest)
    }
    linked++
  }
  base.frameCount = linked

  const spawn = opts._spawn ?? ((bin: string, args: string[]) => defaultSpawn(bin, args, opts.signal))
  const db = `${work}/db.db`
  const logs: string[] = []

  const step = createStepRunner(spawn, params.colmapBin, logs)

  // One camera for the pictures of one size: one session is one phone, and turning it changes the size. COLMAP leaves out
  // a picture whose size is not its camera's and exits 0 all the same, so a session held both ways is extracted once for
  // each size, into the one database. A solve over several sessions gives each folder its own camera
  // (`runColmapJointPoses`), which is why the reader options are the part the caller chooses.
  const records = await readKeyframes(sessionDir)
  const remote = !opts._spawn && params.featureType === 'SIFT' && params.matcherType === 'SIFT'
    ? await remoteSolve(work, frameNames, records, params.maxImageSize, opts.signal) : null
  let matching: ColmapMatchingRecord
  let modelDir: string
  if (remote) {
    const current = (await fs.readdir(sessionDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && KEYFRAME_RE.test(entry.name)).map((entry) => entry.name).sort()
    if (await frameFingerprint(sessionDir, current) !== fingerprint) {
      return finish(manifestPath, { ...base, status: 'error', error: 'Frames changed during remote solve' }, 2, '', started)
    }
    matching = remote.matching
    modelDir = remote.dir
  } else {
    const sizes = groupFramesBySize(await frameSizes(sessionDir, frameNames))
    const oneCamera = ['--ImageReader.single_camera', '1']
    const extractions: Array<{ label: string; reader: string[] }> = []
    if (sizes.length <= 1) {
      extractions.push({ label: 'feature_extractor', reader: [...oneCamera, ...(sizes[0] ? reportedLensArgs(records, sizes[0]) : [])] })
    } else {
      for (const size of sizes) {
        const files = size.kept.map((frame) => frame.file)
        const label = `${size.width}x${size.height}`
        const listPath = `${work}/images-${label}.txt`
        await fs.writeFile(listPath, files.join('\n') + '\n')
        const own = records.filter((record) => record.file !== undefined && files.includes(record.file))
        extractions.push({ label: `feature_extractor(${label})`, reader: ['--image_list_path', listPath, ...oneCamera, ...reportedLensArgs(own, size)] })
      }
    }
    let err: string | null = null
    for (const { label, reader } of extractions) {
      err = await step(label, featureExtractorArgs(spelled, db, imagesDir, reader))
      if (err) return finish(manifestPath, { ...base, status: 'error', error: err }, 2, logs.join('\n'), started)
    }

    // Matching. Up to MAX_EXHAUSTIVE_IMAGES frames, every pair. A longer session is frame-ordered (its keyframes are in
    // capture order), so each frame is matched with the next SEQUENCE_WINDOW of them: about ten pairs a frame, not n(n-1)/2
    // (300 frames: 2,945 pairs, not 44,850). The pairs are written beside the database and imported. Pairs between frames far
    // apart in the walk are not among them: naming those needs the poses, which this solve does not read.
    if (frameNames.length <= MAX_EXHAUSTIVE_IMAGES) {
      err = await step('exhaustive_matcher', exhaustiveMatcherArgs(spelled, db))
      matching = { kind: 'exhaustive', pairCount: exhaustivePairCount(frameNames.length) }
    } else {
      const built = buildPairList(frameNames.map((name) => ({ name, sessionId: 'session', index: frameIndexOf(name) })))
      if (!built.ok) return finish(manifestPath, { ...base, status: 'error', error: built.message }, 2, logs.join('\n'), started)
      const pairsPath = `${work}/match-pairs.txt`
      await fs.writeFile(pairsPath, formatMatchList(built.pairs))
      err = await step('matches_importer', matchesImporterArgs(spelled, db, pairsPath))
      matching = { kind: 'sequence', pairCount: built.pairs.length, sequenceWindow: SEQUENCE_WINDOW }
    }
    if (err) return finish(manifestPath, { ...base, status: 'error', error: err }, 2, logs.join('\n'), started)

    const sparse = `${work}/sparse`
    await fs.mkdir(sparse, { recursive: true })
    err = await step('mapper', mapperArgs(db, imagesDir, sparse))
    if (err) return finish(manifestPath, { ...base, status: 'error', error: err }, 2, logs.join('\n'), started)

    const first = await largestModel(sparse)
    if (!first) {
      return finish(manifestPath, {
        ...base,
        status: 'error',
        error:
          'COLMAP registered no images — the views share no triangulatable baseline. ' +
          'This is the signature of a rotation-only capture (a camera panning in place); ' +
          'walking between viewpoints is what produces the parallax SfM needs.',
        remediation: 'Re-capture while walking through the space rather than rotating in place.',
      }, 2, logs.join('\n'), started)
    }

    // Second pass, seeded from the best first-pass model — see the file header.
    const grown = `${work}/sparse_grown`
    await fs.mkdir(grown, { recursive: true })
    const growErr = await step('mapper(grow)', growMapperArgs(db, imagesDir, first.dir, grown))
    // A failed grow pass is not fatal: the first-pass model is still valid, so
    // fall back to it rather than discarding a usable reconstruction.
    modelDir = growErr ? first.dir : await bestOf(grown, first.dir)
  }

  let images = parseImagesBin(await readBytes(`${modelDir}/images.bin`))
  if (images.length === 0) {
    return finish(manifestPath, { ...base, status: 'error', error: 'model contains no registered images' }, 2, logs.join('\n'), started)
  }

  const offered = new Set(frameNames)
  if (images.some(image => !offered.has(image.name))) {
    return finish(manifestPath, { ...base, status: 'error', error: 'model refers to an unoffered frame' }, 2, logs.join('\n'), started)
  }
  let pts: ReturnType<typeof parsePoints3DBin> = []
  try {
    pts = parsePoints3DBin(await readBytes(`${modelDir}/points3D.bin`))
  } catch (error) {
    // Missing optional cloud permits random initialization. A partially written model does not.
    if (!isNotFound(error)) return finish(manifestPath, { ...base, status: 'error', error: 'invalid COLMAP point data' }, 2, logs.join('\n'), started)
  }

  // Gravity-align the whole reconstruction before anything consumes it.
  // SfM has no gravity reference, so COLMAP's world frame is tilted at an
  // arbitrary angle and a Y-up viewer renders the room on its side. Rotating
  // once here — poses and points together, so they stay in the same frame —
  // means every downstream consumer (transforms.json, the seed cloud, the
  // trained splat, the viewer) inherits an upright world for free. Doing it in
  // the viewer instead would fix only the viewer and leave the exported splat
  // wrong for everyone else.
  const up = estimateUpAxis(images)
  let upAxis: [number, number, number] | undefined
  if (up) {
    upAxis = up
    const Q = rotationBetween(up, [0, 1, 0])
    images = images.map((img) => rotateImagePose(Q, img))
    pts = pts.map((pt) => ({ ...pt, xyz: rotatePoint(Q, pt.xyz) }))
  }

  // Carry COLMAP's SOLVED intrinsics alongside the poses.
  //
  // Feature extraction ran with `--single_camera 1 --camera_model SIMPLE_RADIAL`
  // (see the args above), so COLMAP fit f, cx, cy and k1 to these actual images.
  // Until now that fit was written to cameras.bin and thrown away, and every
  // consumer fell back to `deriveIntrinsics`, which only has the capture-time
  // vertical FOV and therefore assumes a perfectly centred principal point — and
  // on 8th Wall's `?camerafit=cover` path that FOV describes a different frustum
  // than the uploaded pixels. Reading the solved values is strictly better.
  //
  // Only a missing optional table may use the old capture-time fallback.
  let cameras: ColmapCamera[] = []
  try {
    cameras = parseCamerasBin(await readBytes(`${modelDir}/cameras.bin`), true)
    const ids = new Set(cameras.map(camera => camera.cameraId))
    if (images.some(image => !ids.has(image.cameraId))) throw Error('Unknown camera')
  } catch (error) {
    if (!isNotFound(error)) return finish(manifestPath, { ...base, status: 'error', error: 'invalid COLMAP camera data' }, 2, logs.join('\n'), started)
  }

  // Commit the pose document last. Readers verify the seed hash before using it,
  // including during an interrupted replacement and a subsequent cloudless solve.
  const posesPath = `${sessionDir}/colmap.poses.json`
  const poses = buildPosesJson(images, 'colmap', cameras)
  const cloud = pts.length ? pointsToPly(pts) : null
  const pointCount = pts.length
  const pointCloudPath = cloud ? `${sessionDir}/colmap.point-cloud.ply` : undefined
  const seedSha256 = cloud ? await sha256Hex(cloud) : null
  opts.signal?.throwIfAborted()
  if (cloud && pointCloudPath) await writeWhole(pointCloudPath, cloud)
  await writeWhole(posesPath, JSON.stringify({ ...poses, seedSha256 }, null, 2))

  // Turn that seed cloud into the scan's GLB, in the run that produced it.
  //
  // Why here rather than in a `colmap-glb` job of its own: a video- or
  // photo-ingest scan advertises `<sessionId>.glb` from the moment
  // `registerSessionScan` creates it, and until now *nothing on this path ever
  // wrote that file*. Measured 2026-08-30 on sess-video-20260830-033839 — a
  // 32-frame session with colmap.point-cloud.ply (140 KB, 9362 points) and a
  // 37.5 MB trained splat, and still no GLB — so the editor fetched the
  // advertised URL and got a 404, and `panoptic-lift` raycast against nothing.
  // A separate job holds that window open for exactly as long as it stays
  // unqueued, which on a host with no GPU tooling is forever. The conversion is
  // pure CPU over data this function already has on disk (~0.2 s for 9362
  // points), so there is nothing for a second job to schedule around.
  //
  // The failure contract is the sidecar one, copied from lingbot_map.ts: a GLB
  // that will not build must not turn a good solve into an error. The poses and
  // the PLY are the canonical artifacts; `glbError` reports the miss and the
  // caller decides what the scan's status becomes.
  let glbPath: string | undefined
  let glbPointCount: number | undefined
  let glbError: string | undefined
  if (opts.glbOutPath && pointCloudPath && cloud) {
    try {
      const build = opts._buildScanGlb ??
        (await import('../lingbot-map/lingbot_map_glb.ts')).buildLingBotMapGlb
      const built = await build(
        cloud,
        {
          source: 'colmap',
          pointCount,
          poseCount: images.length,
          sessionId: opts.glbProvenance?.sessionId ?? base.sessionId ?? '',
          manifestPath,
          scanId: opts.glbProvenance?.scanId,
          capturedAt: opts.glbProvenance?.capturedAt,
        },
        // Unquantized: this GLB is the scan, not a preview sidecar. See
        // LingBotMapGlbOptions.quantize for the measurement behind that.
        { quantize: false },
      )
      // Write via a temp + rename so a reader mid-build never sees a truncated
      // GLB at the URL the scan has been advertising all along.
      await writeWhole(opts.glbOutPath, built.bytes)
      glbPath = opts.glbOutPath
      glbPointCount = built.pointCount
    } catch (e) {
      glbError = e instanceof Error ? e.message : String(e)
      console.warn('[colmap-poses] scan GLB build failed:', glbError)
    }
  }

  // Judge the solve before reporting it. The outputs above are written either
  // way — a degenerate model is still the most useful thing to look at when
  // diagnosing why a capture failed, and deleting it would leave the operator
  // with a verdict and nothing to check it against.
  const counts = {
    registeredImages: images.length,
    frameCount: linked,
    pointCount,
    // Asked of the session, because the station labels live on the keyframes
    // and only the session knows them. Null for a walkthrough.
    baseline: await measureSessionBaseline(sessionDir, images),
    trackingPath: measureTrackingPath(await readKeyframes(sessionDir).catch(() => []), cameraCentres(images)),
  }
  const quality = assessColmapQuality(counts)

  return finish(manifestPath, {
    ...base,
    status: 'ok',
    posesPath: 'colmap.poses.json',
    pointCloudPath: pointCloudPath ? 'colmap.point-cloud.ply' : undefined,
    registeredImages: images.length,
    pointCount,
    upAxis,
    gravityAligned: Boolean(upAxis),
    quality,
    inputFingerprint: fingerprint,
    reusedWorkspace,
    matching,
    ...(glbPath ? { glbPath } : {}),
    ...(glbError ? { glbError } : {}),
    // `remediation` is the envelope's existing "how do I fix this" slot, and it
    // is what splat_train already forwards and the UI already renders — so a
    // degenerate solve reaches a human through a path that exists rather than a
    // new one (ADR 0001). Left unset on a good solve: nothing to remedy.
    ...(quality.degenerate ? { remediation: degenerateRemediation(quality, counts) } : {}),
  }, 0, logs.join('\n'), started, {
    modelDir,
    posesPath,
    pointCloudPath,
    registeredImages: images.length,
    pointCount,
    quality,
    glbPath,
    glbPointCount,
    glbError,
  })
}

/**
 * Pick the model with the most registered images under `root`.
 *
 * Handles both layouts COLMAP emits, which differ in a way that is easy to
 * miss: a fresh `mapper` run writes numbered sub-models (`0/`, `1/`, …) and
 * `0` is *not* reliably the largest, but a `mapper` run given `--input_path`
 * writes its single output model **directly into `--output_path`** with no
 * subdirectory. Scanning only for subdirectories therefore finds nothing
 * after a seeded pass and silently throws that reconstruction away — which
 * is exactly the bug that made the grow pass a no-op.
 */
/** The capture index a keyframe name carries (`kf-00012.jpg` is 12): the order the frames were captured in. */
function frameIndexOf(name: string): number {
  return Number(/\d+/.exec(name)?.[0] ?? 0)
}

async function largestModel(root: string): Promise<{ dir: string; count: number } | null> {
  let best: { dir: string; count: number } | null = null
  for (const model of await listModels(root)) {
    if (!best || model.count > best.count) best = { dir: model.dir, count: model.count }
  }
  return best
}

/**
 * Every model under `root`, as COLMAP lays them out (see {@link largestModel}): `root` itself when it holds one, then
 * each sub-directory that does, in the order the directory listing gives them. With the image names each one registered,
 * which is what a solve over several sessions reads to say which session's frames are in which model. A directory with
 * no readable `images.bin`, or none registered, is not a model.
 */
export async function listModels(root: string): Promise<Array<{ dir: string; count: number; names: Set<string> }>> {
  const out: Array<{ dir: string; count: number; names: Set<string> }> = []

  const consider = async (dir: string) => {
    try {
      const imgs = parseImagesBin(await readBytes(`${dir}/images.bin`))
      if (imgs.length > 0) out.push({ dir, count: imgs.length, names: new Set(imgs.map((img) => img.name)) })
    } catch {
      // absent or unreadable — not a model
    }
  }

  await consider(root)
  try {
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory()) await consider(`${root}/${entry.name}`)
    }
  } catch {
    // root missing entirely
  }
  return out
}

/** The grown model when it beats the seed, else the seed. */
export async function bestOf(grownRoot: string, fallbackDir: string): Promise<string> {
  const grown = await largestModel(grownRoot)
  if (!grown) return fallbackDir
  try {
    const seedCount = parseImagesBin(await readBytes(`${fallbackDir}/images.bin`)).length
    return grown.count >= seedCount ? grown.dir : fallbackDir
  } catch {
    return grown.dir
  }
}

/**
 * Whether a COLMAP found on PATH answers `-h`. A probe that ran out of time is
 * `timed-out`, not `missing`: the binary may be there and slow.
 */
async function answersHelp(bin: string, probeMs: number): Promise<ColmapProbe> {
  try {
    // A probe, not a stage: it runs before every solve, so a hung binary here
    // would stall the job before any budget above applies.
    const out = await runWithDeadline(bin, { args: ['-h'], stdout: 'null', stderr: 'null' }, probeMs)
    if (out.timeoutReason) return 'timed-out'
    return out.code === 0 ? 'found' : 'missing'
  } catch {
    return 'missing'
  }
}

async function finish(
  manifestPath: string,
  manifest: ColmapPosesManifestWithQuality,
  exitCode: number,
  log: string,
  started: number,
  extra: Partial<ColmapPosesResult> = {},
): Promise<ColmapPosesResult> {
  const withTiming: ColmapPosesManifestWithQuality = { ...manifest, timing: { elapsedMs: Date.now() - started } }
  // A session dir that vanished mid-run shouldn't mask the real result: the write is best effort.
  await writeRunnerManifest(manifestPath, withTiming, 'colmap-poses')
  return { status: withTiming.status, manifest: withTiming, log, exitCode, ...extra }
}
