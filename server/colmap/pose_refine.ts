/**
 * Capture poses refined with COLMAP, and brought back into the capture's own frame (the `pose-refine` job).
 *
 * `colmap-poses` (colmap_poses.ts) answers "where were these cameras" for a session that has no poses, in a frame of
 * COLMAP's own. A session streamed from an AR runtime or a headset already says where each camera was, to a few
 * centimetres, in metres and gravity-up. This keeps that answer as the start and asks COLMAP only to tighten it:
 *
 *   1. features, and matches over a pose-gated pair list (each frame with the next ones in capture order and with the
 *      places the walk came back to: server/register/pair_list.ts), not every pair;
 *   2. `point_triangulator` on a model made of the RECORDED poses, then `bundle_adjuster` on what it triangulated,
 *      twice: the second round triangulates again from the first round's poses with COLMAP's own, tighter thresholds;
 *   3. the way back, because bundle adjustment is free to drift, turn and resize the whole model. The TURN is the
 *      mean of recorded orientation times solved orientation transposed. The SIZE and SHIFT are fitted from the solved
 *      camera centres to the recorded ones, over the frames the trimmed similarity fit that registers a scan by
 *      photographs (`fitWithTrim`, server/register/sfm_fit.ts) keeps. The turn is not taken from the centres: on a
 *      walk in a straight line they say nothing about the roll round it, and a perfect solve came out several degrees
 *      tipped. A path too small to fix the size ({@link DEFAULT_MAX_SIZE_STD_ERROR}) refuses the run;
 *   4. the gate. A frame is an inlier when its solved camera lands within the inlier gate (`INLIER_GATE_M`, 0.15 m)
 *      of where it was recorded and has not turned past {@link DEFAULT_MAX_TURN_DEG}. The run is accepted only when
 *      enough of the frames COLMAP could place, and of all those offered, are inliers
 *      ({@link DEFAULT_MIN_INLIER_SHARE}, {@link DEFAULT_MIN_OFFERED_SHARE}) and the final model explains the
 *      pictures ({@link DEFAULT_MAX_MEAN_REPROJECTION_PX}); otherwise nothing is written but the reason.
 *
 * ## What the gate cannot see
 *
 * It measures agreement with the recorded poses, not the truth. A solve that moves every camera a few centimetres the
 * wrong way is inside the gate. Trainings use the result without being asked all the same, because on a recorded walk it
 * made the splat much better (docs/pipelines/pose-refine.md, "Measured on a recorded walk").
 *
 * ## What it never does
 *
 * It never writes `keyframes.jsonl`, `colmap.poses.json` or anything else a reconstruction reads by default. An accepted
 * run writes `pose-refine.poses.json` beside them, and only the splat trainers read that
 * ({@link loadRefinedPoses}). A refused solve invalidates the previous answer.
 * A cancelled or failed retry keeps the previous poses subject to the input fingerprint.
 *
 * ## The lens
 *
 *  - **calibrated**: every frame reported `fx` and `fy` (the Quest and iOS apps do). COLMAP is given a pinhole with
 *    both, and the principal point, and holds them. The trainer reads each frame's own report, so a session whose reports
 *    differ from their median by more than {@link DEFAULT_MAX_FOCAL_SPREAD} is not held: it is skipped, unless
 *  - **reported**: every one of those frames says its lens is its own (`intrinsics.perFrame`, the iOS app, whose camera
 *    refocuses) and they differ by at most {@link DEFAULT_MAX_REFOCUS_SPREAD}. The median is the start, the focal length
 *    is solved and bounded as below, the median principal point is held, and the refined set carries the solved lens.
 *  - **fov-derived**: only a vertical field of view (the web scanner). `deriveIntrinsics` turns it into a focal length,
 *    which is a starting value and is solved; the principal point is the image centre and is held; a solved focal
 *    length more than {@link DEFAULT_MAX_FOCAL_CHANGE} away from the start refuses the run.
 *  - **unknown**: no frame reported a lens, or only the runtime's placeholder. COLMAP's usual guess is the start, the
 *    focal length is solved, and there is nothing to hold it against.
 *
 * Lens distortion is held at 0 in all three: the splat dataset is a pinhole, and poses solved under a distortion it
 * drops would not be the poses it trains on.
 *
 * ## Frames it does not touch
 *
 * Only one tracking epoch (the one with the most posed frames) and one image size are refined: another epoch is another
 * frame. A session whose recorded unit is not a metre (`scaleKindOfMode` is `arbitrary`) is skipped, because the gate is
 * a distance in metres. Every frame without a refined pose keeps its recorded one.
 *
 * CPU only, like the other COLMAP drivers.
 */
import * as fs from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { asScaleMode, scaleKindOfMode } from '../../src/world/scale-mode.ts'
import type {
  PoseRefineIntrinsicsPolicy,
  PoseRefineManifest,
  PoseRefineMetrics,
  PoseRefineRefusal,
  PoseRefineThresholds,
  RefinedPoseUse,
} from '../../src/world/manifests.ts'
import { readBytes, writeWhole } from '../fs_util.ts'
import { planMatching } from '../register/pair_list.ts'
import { INLIER_GATE_M } from '../register/scan_match.ts'
import { chooseSessionEpoch, frameKey, pairImagesFromKeyframes, recordEpoch } from '../register/session_priors.ts'
import { fitUncertainty, fitWithTrim } from '../register/sfm_fit.ts'
import { applySim3, type Sim3 } from '../register/sim3_chain.ts'
import { writeRunnerManifest } from '../run_with_deadline.ts'
import { matMul3, matVec3, transpose3, umeyamaSimilarity, type Vec3Tuple } from '../splat/splat_align.ts'
import {
  deriveIntrinsics,
  type KeyframeRecord,
  openCvW2cToC2w,
  poseToMatrix,
  readJpegDimensions,
  readKeyframes,
  type RefinedDatasetPoses,
} from '../splat/splat_train_dataset.ts'
import {
  buildJointPosesJson,
  meanReprojectionError,
  parseCamerasBin,
  parseImagesBin,
  parsePoints3DBin,
  pointsToPly,
  rotationToQuat,
} from './colmap_model.ts'
import {
  colmapNotFoundSkip,
  createStepRunner,
  DEFAULT_MIN_POINTS_3D,
  defaultSpawn,
  frameFingerprint,
  isValidSessionDir,
  KEYFRAME_RE,
  locateColmapBin,
  resolveParams,
  sha256Hex,
} from './colmap_poses.ts'
import { colmapOptionsFor, colmapOptionsProblem, type HelpReader, spellParams, STAGE_COMMANDS } from './colmap_options.ts'
import { type ColmapContext, type ColmapSpawn, extractAndMatchSession } from './colmap_reference.ts'
import { deriveSessionCameraPrior, type JointFrame, planSessionFrames, type SessionCameraPrior } from './colmap_sessions.ts'

// ─── The files ───────────────────────────────────────────────────────────────

export const POSE_REFINE_POSES_FILE = 'pose-refine.poses.json'
export const POSE_REFINE_MANIFEST_FILE = 'pose-refine.manifest.json'
export const POSE_REFINE_CLOUD_FILE = 'pose-refine.point-cloud.ply'
/** The database and models of one run. Removed when the run ends, however it ends. */
export const POSE_REFINE_WORK_DIR = 'pose-refine-work'

// ─── The gate ────────────────────────────────────────────────────────────────

/**
 * Least share of the frames COLMAP could place that must be inliers for the refinement to be accepted.
 *
 * **Adopted (ADR 0005 rule 5).** A refinement is a tightening of the capture's own
 * path, so nearly every frame must come out near where it was; training on a mix of many refined and many unrefined
 * frames would join two paths. On the rendered room, a solve that came out worse than its input still left 81% of the
 * frames inside the gate, and the good ones 95 to 100%. **Revisit when** recorded phone and headset sessions give the
 * share of good runs.
 */
export const DEFAULT_MIN_INLIER_SHARE = 0.9

/**
 * Least share of the frames OFFERED that must be inliers. A photo of a blank wall gives COLMAP nothing to place, which
 * says nothing against the photos it did place, so those are not held to {@link DEFAULT_MIN_INLIER_SHARE}. A solve that
 * lost more of the walk than this is still refused.
 */
export const DEFAULT_MIN_OFFERED_SHARE = 0.8

/**
 * The most the mean reprojection error of the final model's points may be. A bundle adjustment can diverge and still
 * exit 0 (errors of 1e151 px were seen on the rendered room), and the camera centres alone need not show it.
 * **Adopted, not measured on a recorded session (ADR 0005 rule 5):** good runs on the rendered room measured 0.13 to
 * 0.14 px, and real photographs are worse than rendered ones. **Revisit when** recorded sessions give
 * `metrics.meanReprojectionPx`.
 */
export const DEFAULT_MAX_MEAN_REPROJECTION_PX = 2

/**
 * Fewest inlier frames. **Adopted, not measured (ADR 0005 rule 5):** twice the fewest a similarity can be checked
 * against (`DEFAULT_MIN_CORRESPONDENCES`), so that a fit has frames to disagree with.
 */
export const DEFAULT_MIN_REFINE_FRAMES = 8

/**
 * A frame with fewer triangulated observations than this was not placed by the solve: bundle adjustment leaves it where
 * it was given, which would read as a perfect inlier. **Adopted, not measured (ADR 0005 rule 5):** a pose has six
 * unknowns and each observation gives two equations, so this is several times the minimum, and about what the mapper
 * asks before it registers a frame (`--Mapper.abs_pose_min_num_inliers 12`).
 */
export const DEFAULT_MIN_FRAME_OBSERVATIONS = 15

/**
 * The most a solved camera may be turned from its recorded orientation. The centres alone say nothing about which way a
 * camera looks. **Adopted, not measured (ADR 0005 rule 5):** far above the few degrees an AR runtime is wrong by, far
 * below a wrongly solved camera. **Revisit when** recorded sessions give the turn of accepted frames
 * (`metrics.medianTurnDeg`).
 */
export const DEFAULT_MAX_TURN_DEG = 15

/**
 * For a focal length that started from a reported field of view: the most it may change, as a fraction of the start.
 * **Adopted, not measured (ADR 0005 rule 5).** The reported field of view can describe the display and not the uploaded
 * pixels (colmap_model.ts), so the bound is wide. **Revisit when** recorded phones give start and solved focal lengths
 * (`intrinsics` in the manifest).
 */
export const DEFAULT_MAX_FOCAL_CHANGE = 0.35

/**
 * The most the standard error of the fitted size may be, as a fraction (`fitUncertainty`, server/register/sfm_fit.ts).
 * A camera that stood and panned, with centimetres of position noise, gives centres that cannot size the model: simulated
 * rings of 0.15 m radius at 3 cm of noise sized a correct solve up to 13% wrong. **Adopted, not measured on a recorded
 * session (ADR 0005 rule 5):** 1% is 3 cm on a wall 3 m away. The estimate treats the noise as independent between
 * frames, so a drifting runtime is under-counted. **Revisit when** recorded sessions give `metrics.sizeStdError`.
 */
export const DEFAULT_MAX_SIZE_STD_ERROR = 0.01

/**
 * For a calibrated capture: the most a frame's reported fx, fy or principal point may differ from the median, as a
 * fraction of the focal length. COLMAP holds one lens and the trainer reads each frame's own.
 * **Adopted, not measured (ADR 0005 rule 5):** a headset's passthrough camera reports one lens.
 */
export const DEFAULT_MAX_FOCAL_SPREAD = 0.01

/**
 * For a camera that reports each frame's own lens as it refocuses: the most those may differ from their median, as a
 * fraction of the focal length, before the session is skipped as zoomed. **Adopted, not measured (ADR 0005 rule 5):**
 * a phone's focus moves its focal length by a few percent between close and far; a zoom moves it far more.
 * **Revisit when** recorded iPhone sessions give their spread.
 */
export const DEFAULT_MAX_REFOCUS_SPREAD = 0.05

/** COLMAP's own default focal length for a camera nothing is known about, times the longer image side. */
const UNKNOWN_LENS_FOCAL_FACTOR = 1.2

/** Triangulate then adjust, this many times. */
const ROUNDS = 2

export function poseRefineThresholds(overrides: Partial<PoseRefineThresholds> = {}): PoseRefineThresholds {
  return {
    inlierGateM: INLIER_GATE_M,
    minInlierShare: DEFAULT_MIN_INLIER_SHARE,
    minOfferedShare: DEFAULT_MIN_OFFERED_SHARE,
    minFrames: DEFAULT_MIN_REFINE_FRAMES,
    minFrameObservations: DEFAULT_MIN_FRAME_OBSERVATIONS,
    minPoints3D: DEFAULT_MIN_POINTS_3D,
    maxTurnDeg: DEFAULT_MAX_TURN_DEG,
    maxMeanReprojectionPx: DEFAULT_MAX_MEAN_REPROJECTION_PX,
    maxFocalChange: DEFAULT_MAX_FOCAL_CHANGE,
    maxSizeStdError: DEFAULT_MAX_SIZE_STD_ERROR,
    ...overrides,
  }
}

// ─── Planning a run ──────────────────────────────────────────────────────────

/** A camera-to-world pose with the AR runtimes' (OpenGL) camera axes: x right, y up, looking down -z. */
export interface CameraPose {
  centre: Vec3Tuple
  /** Row-major 3x3. */
  rotation: number[][]
}

export interface PoseRefinePlan {
  ok: true
  epoch: number
  units: NonNullable<PoseRefineManifest['units']>
  /** The frames offered to COLMAP, in capture order. */
  frames: JointFrame[]
  /** Their records. */
  records: KeyframeRecord[]
  /** Their recorded poses, by file. */
  poses: Map<string, CameraPose>
  /**
   * The starting camera, always with numbers: COLMAP's database and the input model must agree on it. `params` are in
   * the order of `cameraModel`: `[f, cx, cy, k]`, or `[fx, fy, cx, cy]` for a pinhole.
   */
  prior: SessionCameraPrior & { params: [number, number, number, number] }
  /** `PINHOLE` for a calibrated capture, which may have two focal lengths; otherwise one focal length is solved. */
  cameraModel: 'SIMPLE_RADIAL' | 'PINHOLE'
  policy: PoseRefineIntrinsicsPolicy
  counts: NonNullable<PoseRefineManifest['frames']>
}

export interface PoseRefineNoPlan {
  ok: false
  skippedReason: string
  remediation: string
  units?: NonNullable<PoseRefineManifest['units']>
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** A recorded pose with both a position and a rotation: refinement starts from both, so half a pose is none. */
function fullPose(record: KeyframeRecord): CameraPose | null {
  const position = record.pose?.position
  const rotation = record.pose?.rotation
  if (!position || !rotation) return null
  if (![position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w].every(finite)) return null
  if (Math.abs(Math.hypot(rotation.x!, rotation.y!, rotation.z!, rotation.w!) - 1) > 0.001) return null
  const m = poseToMatrix(record.pose!)
  return {
    centre: [m[0]![3]!, m[1]![3]!, m[2]![3]!],
    rotation: [0, 1, 2].map((r) => [m[r]![0]!, m[r]![1]!, m[r]![2]!]),
  }
}

/** What the recorded unit is worth: the least any of the frames claims. */
function unitsOf(records: readonly KeyframeRecord[]): NonNullable<PoseRefineManifest['units']> {
  const kinds = new Set(records.map((record) => {
    const mode = asScaleMode(record.scaleMode)
    return mode ? scaleKindOfMode(mode) : 'unstated'
  }))
  if (kinds.has('arbitrary')) return 'arbitrary'
  if (kinds.has('estimated-metric')) return 'estimated-metric'
  return kinds.has('metric') ? 'metric' : 'unstated'
}

/**
 * Which frames a refinement offers COLMAP and what it starts from, or why it does not run. `sizes` is each frame's JPEG
 * size by file, with no entry for a frame that cannot be read.
 */
export function planPoseRefine(
  sessionId: string,
  records: readonly KeyframeRecord[],
  sizes: ReadonlyMap<string, { width: number; height: number }>,
  minFrames: number = DEFAULT_MIN_REFINE_FRAMES,
): PoseRefinePlan | PoseRefineNoPlan {
  const skip = (skippedReason: string, remediation: string): PoseRefineNoPlan => ({ ok: false, skippedReason, remediation })
  const named = records.filter((record) => typeof record.file === 'string' && KEYFRAME_RE.test(record.file))
  const posed = named.filter((record) => fullPose(record) !== null)
  const choice = chooseSessionEpoch(posed)
  if (choice.epoch === null) {
    return skip(
      'no keyframe carries a capture pose, so there is nothing to refine',
      'A session with no poses is solved by a colmap-poses job instead.',
    )
  }
  const inEpoch = posed.filter((record) => recordEpoch(record) === choice.epoch)
  if (new Set(inEpoch.map(record => record.arRunId ?? null)).size > 1) {
    return skip('The cameras belong to different tracking runs.', 'Refine each walk separately.')
  }
  // One record per file: a frame that was sent twice is one photograph, and the last line is the one the file holds.
  const byFile = new Map(inEpoch.map((record) => [record.file!, record]))
  const readable: JointFrame[] = []
  for (const file of byFile.keys()) {
    const size = sizes.get(file)
    if (size) readable.push({ file, width: size.width, height: size.height })
  }
  const session = planSessionFrames(readable)
  const frames = session?.kept ?? []
  const counts: PoseRefinePlan['counts'] = {
    records: named.length,
    offered: frames.length,
    otherEpoch: posed.length - inEpoch.length,
    unposed: named.length - posed.length,
    unreadable: byFile.size - readable.length,
    otherSize: session?.skipped.length ?? 0,
  }
  if (!session || frames.length < minFrames) {
    return skip(
      `only ${frames.length} posed keyframe(s) of one size and tracking epoch, and refinement needs ${minFrames}`,
      'Capture more frames without losing tracking, walking between them so the views have parallax.',
    )
  }
  const kept = frames.map((frame) => byFile.get(frame.file)!)
  const units = unitsOf(kept)
  if (units === 'arbitrary') {
    return {
      ...skip(
        'the recorded unit of this session is not a metre (its scale mode is arbitrary), so the inlier gate in metres ' +
          'says nothing about it',
        'Capture with a metric runtime (WebXR, ARKit or ARCore), or with 8th Wall absolute scale once it is ready.',
      ),
      units,
    }
  }

  const derived = deriveSessionCameraPrior(sessionId, kept, session)
  const reportedFocal = kept.every((record) => {
    const { fx, fy } = record.intrinsics ?? {}
    return finite(fx) && fx > 0 && finite(fy) && fy > 0
  })
  let policy: PoseRefineIntrinsicsPolicy = derived.params ? (reportedFocal ? 'calibrated' : 'fov-derived') : 'unknown'
  let params: [number, number, number, number] = derived.params ??
    [UNKNOWN_LENS_FOCAL_FACTOR * Math.max(session.width, session.height), session.width / 2, session.height / 2, 0]
  if (policy === 'calibrated') {
    const lenses = kept.map((record) => deriveIntrinsics(record.intrinsics!, session.width, session.height))
    const middle = (of: (lens: (typeof lenses)[number]) => number): number => median(lenses.map(of))!
    const [fx, fy, cx, cy] = [middle((l) => l.flX), middle((l) => l.flY), middle((l) => l.cx), middle((l) => l.cy)]
    const spread = Math.max(...lenses.map((l) =>
      Math.max(Math.abs(l.flX / fx - 1), Math.abs(l.flY / fy - 1), Math.abs(l.cx - cx) / fx, Math.abs(l.cy - cy) / fy)
    ))
    if (spread <= DEFAULT_MAX_FOCAL_SPREAD) {
      params = [fx, fy, cx, cy]
    } else if (spread <= DEFAULT_MAX_REFOCUS_SPREAD && kept.every((record) => record.intrinsics?.perFrame === true)) {
      // `params` stays the prior from the reports: their median focal length and principal point.
      policy = 'reported'
    } else {
      return {
        ...skip(
          `the keyframes report lenses that differ by ${(spread * 100).toFixed(1)}% of the focal length, and refinement ` +
            'solves a calibrated session under one lens',
          'Capture without zooming or changing the camera during the walk.',
        ),
        units,
      }
    }
  }
  return {
    ok: true,
    epoch: choice.epoch,
    units,
    frames,
    records: kept,
    poses: new Map(frames.map((frame) => [frame.file, fullPose(byFile.get(frame.file)!)!])),
    prior: { ...derived, params },
    cameraModel: policy === 'calibrated' ? 'PINHOLE' : 'SIMPLE_RADIAL',
    policy,
    counts,
  }
}

// ─── The model of the recorded poses ─────────────────────────────────────────

/** An image as COLMAP's database holds it. */
export interface DatabaseImage {
  imageId: number
  cameraId: number
}

/**
 * The ids COLMAP gave the images it read, by name. The input model has to use them: extraction runs in threads, so they
 * are not in capture order, and COLMAP 3.12 and later refuse a model whose ids disagree with the database's frames.
 */
export function readDatabaseImages(databasePath: string): Map<string, DatabaseImage> {
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    const rows = db.prepare('SELECT image_id, name, camera_id FROM images').all()
    return new Map(rows.map((row) => [String(row['name']), { imageId: Number(row['image_id']), cameraId: Number(row['camera_id']) }]))
  } finally {
    db.close()
  }
}

/**
 * A COLMAP text model holding the recorded poses and no points, for `point_triangulator --input_path`. COLMAP stores the
 * WORLD-TO-CAMERA transform with OpenCV camera axes (y down, looking down +z), so each recorded pose has its camera's y
 * and z flipped and is inverted. The ids are the database's ({@link readDatabaseImages}), and there is one camera.
 */
export function knownPosesModel(
  images: ReadonlyArray<DatabaseImage & { name: string; pose: CameraPose }>,
  camera: { width: number; height: number; params: readonly number[]; model?: PoseRefinePlan['cameraModel'] },
): { cameras: string; images: string; points: string } {
  const lines = images.map(({ imageId, cameraId, name, pose }) => {
    const cameraToWorld = pose.rotation.map((row) => [row[0]!, -row[1]!, -row[2]!])
    const worldToCamera = transpose3(cameraToWorld)
    const turned = matVec3(worldToCamera, pose.centre)
    const q = rotationToQuat(worldToCamera)
    // The second line of an image is its 2D points: none, which COLMAP reads as an empty line.
    return `${imageId} ${q.join(' ')} ${-turned[0]} ${-turned[1]} ${-turned[2]} ${cameraId} ${name}\n\n`
  })
  return {
    cameras: `${images[0]?.cameraId ?? 1} ${camera.model ?? 'SIMPLE_RADIAL'} ${camera.width} ${camera.height} ${camera.params.join(' ')}\n`,
    images: lines.join(''),
    points: '',
  }
}

/**
 * `point_triangulator`: points from the poses in `inputPath`, which it keeps. It never touches the lens: with poses it
 * may not move, a focal length solved here takes up their error instead (a 520 px lens of a rendered room came out as
 * 615 px), so the lens is solved only by the bundle adjustment, where the poses are free too. Two-view tracks are kept
 * (COLMAP ignores them by default): a walk sees much of a room only twice, and without them the same room's refined
 * poses came out worse than the recorded ones. The first round starts from the recorded poses, which are centimetres
 * out, so it accepts a wider reprojection error than COLMAP's defaults; the second round's default thresholds take the
 * wrong points back out.
 */
export function pointTriangulatorArgs(
  database: string,
  imagePath: string,
  inputPath: string,
  outputPath: string,
  options: { loose: boolean },
): string[] {
  return [
    'point_triangulator',
    '--database_path', database,
    '--image_path', imagePath,
    '--input_path', inputPath,
    '--output_path', outputPath,
    '--clear_points', '1',
    '--refine_intrinsics', '0',
    '--Mapper.min_num_matches', '12',
    '--Mapper.tri_ignore_two_view_tracks', '0',
    ...(options.loose
      ? [
        '--Mapper.filter_max_reproj_error', '12',
        '--Mapper.tri_merge_max_reproj_error', '12',
        '--Mapper.tri_complete_max_reproj_error', '12',
        '--Mapper.tri_create_max_angle_error', '5',
        '--Mapper.tri_continue_max_angle_error', '5',
      ]
      : []),
  ]
}

/** `bundle_adjuster`: poses and points together; the focal length too when it is not a measured one. */
export function bundleAdjusterArgs(inputPath: string, outputPath: string, options: { refineFocal: boolean }): string[] {
  return [
    'bundle_adjuster',
    '--input_path', inputPath,
    '--output_path', outputPath,
    '--BundleAdjustment.refine_focal_length', options.refineFocal ? '1' : '0',
    '--BundleAdjustment.refine_principal_point', '0',
    '--BundleAdjustment.refine_extra_params', '0',
  ]
}

// ─── Believing it or not ─────────────────────────────────────────────────────

export interface SolvedCameraPose extends CameraPose {
  /** Triangulated observations: how much the solve had to say about this frame. */
  observations: number
}

export interface RefinedFrame extends CameraPose {
  /** How far the pose moved from the recorded one, session units, and how far it turned. */
  move: number
  turnDeg: number
}

export interface RefinementInput {
  sessionId: string
  /** The recorded pose of every offered frame, by file. */
  recorded: ReadonlyMap<string, CameraPose>
  /** The solved pose of each frame in the final model, by file, in the solver's frame. */
  solved: ReadonlyMap<string, SolvedCameraPose>
  pointCount: number
  meanReprojectionPx: number | null
  lens: { policy: PoseRefineIntrinsicsPolicy; startFocalPx: number; solvedFocalPx: number | null }
  thresholds: PoseRefineThresholds
}

export type RefinementEvaluation =
  | {
    accepted: true
    /** Refined poses of the inlier frames, in the capture's own frame. */
    refined: Map<string, RefinedFrame>
    keptRaw: NonNullable<PoseRefineManifest['keptRaw']>
    /** The solver's frame to the capture's frame. */
    captureFromSolver: Sim3
    metrics: PoseRefineMetrics
  }
  | { accepted: false; refusal: { reason: PoseRefineRefusal; fitReason?: string; message: string }; metrics: PoseRefineMetrics }

const distance = (a: Vec3Tuple, b: Vec3Tuple): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** The angle of the rotation that takes `a` to `b`, degrees. */
function turnBetweenDeg(a: number[][], b: number[][]): number {
  const m = matMul3(transpose3(a), b)
  const cosine = (m[0]![0]! + m[1]![1]! + m[2]![2]! - 1) / 2
  return (Math.acos(Math.min(1, Math.max(-1, cosine))) * 180) / Math.PI
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/**
 * The turn from the solver's frame to the capture's, from the orientations: the rotation nearest the sum of
 * recorded · solvedᵀ, which is the one that best carries every solved camera's axes onto the recorded ones
 * (`umeyamaSimilarity` over each axis and its opposite, so there is no shift to fit). A frame turned more than
 * `maxTurnDeg` from that is left out of it, the worst first, so a wrongly solved camera does not tip the others.
 */
function turnFromOrientations(
  files: readonly string[],
  recorded: ReadonlyMap<string, CameraPose>,
  solved: ReadonlyMap<string, CameraPose>,
  maxTurnDeg: number,
): number[][] {
  const axes = (rotation: number[][]): Vec3Tuple[] =>
    [0, 1, 2].flatMap((c) => [1, -1].map((s): Vec3Tuple => [s * rotation[0]![c]!, s * rotation[1]![c]!, s * rotation[2]![c]!]))
  let kept = [...files]
  for (;;) {
    const { rotation } = umeyamaSimilarity(
      kept.flatMap((file) => axes(solved.get(file)!.rotation)),
      kept.flatMap((file) => axes(recorded.get(file)!.rotation)),
    )
    let worst: string | null = null
    let worstDeg = maxTurnDeg
    for (const file of kept) {
      const deg = turnBetweenDeg(recorded.get(file)!.rotation, matMul3(rotation, solved.get(file)!.rotation))
      if (deg > worstDeg) [worst, worstDeg] = [file, deg]
    }
    if (worst === null || kept.length === 1) return rotation
    kept = kept.filter((file) => file !== worst)
  }
}

/**
 * The size and shift that carry `source` onto `target` by least squares once turned by `rotation`, and the RMS gap that
 * leaves. Null when the size is not positive: the centres and the orientations then describe different paths.
 */
function fitSizeAndShift(rotation: number[][], source: readonly Vec3Tuple[], target: readonly Vec3Tuple[]): { fit: Sim3; rms: number } | null {
  const mean = (points: readonly Vec3Tuple[]): Vec3Tuple =>
    [0, 1, 2].map((i) => points.reduce((sum, p) => sum + p[i]!, 0) / points.length) as Vec3Tuple
  const [from, to] = [mean(source), mean(target)]
  let along = 0
  let spread = 0
  source.forEach((p, i) => {
    const turned = matVec3(rotation, [p[0] - from[0], p[1] - from[1], p[2] - from[2]])
    const q = target[i]!
    along += turned[0] * (q[0] - to[0]) + turned[1] * (q[1] - to[1]) + turned[2] * (q[2] - to[2])
    spread += turned[0] * turned[0] + turned[1] * turned[1] + turned[2] * turned[2]
  })
  const scale = along / spread
  if (!(scale > 0) || !Number.isFinite(scale)) return null
  const middle = matVec3(rotation, from)
  const fit: Sim3 = { rotation, scale, translation: [0, 1, 2].map((i) => to[i]! - scale * middle[i]!) as Vec3Tuple }
  const rms = Math.sqrt(source.reduce((sum, p, i) => sum + distance(applySim3(fit, p), target[i]!) ** 2, 0) / source.length)
  return { fit, rms }
}

/**
 * The gate. Frames the solve did not place are left out of everything but the denominator; the rest are moved into the
 * capture's frame (turned by the orientations, sized and shifted by the centres `fitWithTrim` keeps) and counted. Two
 * shares must hold: of the frames COLMAP could place, how many agree with the recording, and of the frames OFFERED, how
 * many are left, so a solve that placed a few frames well and lost the rest is refused.
 */
export function evaluateRefinement(input: RefinementInput): RefinementEvaluation {
  const { recorded, solved, thresholds, lens } = input
  const offered = recorded.size
  const observed = [...recorded.keys()].filter((file) => (solved.get(file)?.observations ?? 0) >= thresholds.minFrameObservations).sort()
  const metrics: PoseRefineMetrics = {
    offered,
    observed: observed.length,
    inliers: 0,
    inlierShare: 0,
    pointCount: input.pointCount,
    meanReprojectionPx: input.meanReprojectionPx,
    fitRms: null,
    fitTrimmed: null,
    sizeStdError: null,
    medianMove: null,
    maxMove: null,
    medianTurnDeg: null,
  }
  const refuse = (reason: PoseRefineRefusal, message: string, fitReason?: string): RefinementEvaluation => ({
    accepted: false,
    refusal: { reason, message, ...(fitReason ? { fitReason } : {}) },
    metrics,
  })

  if (!Number.isSafeInteger(input.pointCount) || input.pointCount < thresholds.minPoints3D) {
    return refuse('too-few-points', `COLMAP triangulated ${input.pointCount} point(s) from the recorded poses; ${thresholds.minPoints3D} are needed.`)
  }
  if (observed.length < thresholds.minFrames) {
    return refuse(
      'too-few-frames',
      `Only ${observed.length} of ${offered} frames see ${thresholds.minFrameObservations} or more triangulated points; ${thresholds.minFrames} are needed.`,
    )
  }
  const reprojection = input.meanReprojectionPx
  if (!finite(reprojection) || reprojection < 0 || reprojection > thresholds.maxMeanReprojectionPx) {
    return refuse(
      'reprojection-too-high',
      `The solved points miss the pictures by ${!finite(reprojection) || reprojection < 0 ? 'an unknown amount' : `${reprojection.toPrecision(3)} px`} ` +
        `on average; ${thresholds.maxMeanReprojectionPx} px is the most allowed.`,
    )
  }
  if (lens.policy !== 'calibrated') {
    const solvedFocal = lens.solvedFocalPx
    if (solvedFocal === null || !(solvedFocal > 0)) return refuse('focal-implausible', 'The solved model has no usable focal length.')
    if (lens.policy !== 'unknown' && Math.abs(solvedFocal / lens.startFocalPx - 1) > thresholds.maxFocalChange) {
      return refuse(
        'focal-implausible',
        `The solved focal length is ${solvedFocal.toFixed(0)} px against ${lens.startFocalPx.toFixed(0)} px from the reported ` +
          `${lens.policy === 'reported' ? 'lenses' : 'field of view'}, more than ${Math.round(thresholds.maxFocalChange * 100)}% apart.`,
      )
    }
  }

  const trimmed = fitWithTrim(
    {
      sessionId: input.sessionId,
      sessionCentres: new Map(observed.map((file) => [file, recorded.get(file)!.centre])),
      solverCentres: new Map(observed.map((file) => [file, solved.get(file)!.centre])),
    },
    {
      gateM: thresholds.inlierGateM,
      // The fit's `scale` is solver units per session unit, and the gate is in the session's.
      metresPerSolverUnit: (first) => 1 / first.sessionToSolver.scale,
      minFrames: thresholds.minFrames,
      minShare: thresholds.minInlierShare,
    },
  )
  metrics.fitTrimmed = trimmed.trimmed
  if (!trimmed.fit.ok) return refuse('fit-refused', trimmed.fit.message, trimmed.fit.reason)
  const { files } = trimmed.fit
  const turn = turnFromOrientations(files, recorded, solved, thresholds.maxTurnDeg)
  const sized = fitSizeAndShift(turn, files.map((file) => solved.get(file)!.centre), files.map((file) => recorded.get(file)!.centre))
  if (!sized) {
    return refuse('fit-refused', 'The solved camera positions run against the way the solved cameras are turned.', 'degenerate-scale')
  }
  const captureFromSolver = sized.fit
  metrics.fitRms = sized.rms
  const sizeStdError = fitUncertainty(files.map((file) => recorded.get(file)!.centre), trimmed.rho!)?.sizeRel ?? Infinity
  metrics.sizeStdError = Number.isFinite(sizeStdError) ? sizeStdError : null
  // Written as "not at most", so a NaN is refused too.
  if (!(sizeStdError <= thresholds.maxSizeStdError)) {
    return refuse(
      'size-undetermined',
      `The camera positions are too close together for their noise to fix the size of the model: ` +
        `${Number.isFinite(sizeStdError) ? `${(sizeStdError * 100).toFixed(1)}%` : 'an unknown amount'} of standard error, and ` +
        `${thresholds.maxSizeStdError * 100}% is the most allowed.`,
    )
  }

  const refined = new Map<string, RefinedFrame>()
  const keptRaw: NonNullable<PoseRefineManifest['keptRaw']> = []
  const placed = new Set(observed)
  for (const file of [...recorded.keys()].sort()) {
    if (!placed.has(file)) {
      keptRaw.push({ file, reason: 'not-triangulated' })
      continue
    }
    const was = recorded.get(file)!
    const now = solved.get(file)!
    const centre = applySim3(captureFromSolver, now.centre)
    const rotation = matMul3(captureFromSolver.rotation, now.rotation)
    const move = distance(centre, was.centre)
    const turnDeg = turnBetweenDeg(was.rotation, rotation)
    if (!(move <= thresholds.inlierGateM)) keptRaw.push({ file, reason: 'moved-too-far' })
    else if (!(turnDeg <= thresholds.maxTurnDeg)) keptRaw.push({ file, reason: 'turned-too-far' })
    else refined.set(file, { centre, rotation, move, turnDeg })
  }
  const moves = [...refined.values()].map((frame) => frame.move)
  metrics.inliers = refined.size
  metrics.inlierShare = offered > 0 ? refined.size / offered : 0
  metrics.medianMove = median(moves)
  metrics.maxMove = moves.length > 0 ? Math.max(...moves) : null
  metrics.medianTurnDeg = median([...refined.values()].map((frame) => frame.turnDeg))

  if (refined.size < thresholds.minFrames || refined.size / observed.length < thresholds.minInlierShare ||
    metrics.inlierShare < thresholds.minOfferedShare) {
    return refuse(
      'low-inlier-share',
      `${refined.size} of the ${observed.length} frames COLMAP could place, out of ${offered}, came out within ${thresholds.inlierGateM} m and ${thresholds.maxTurnDeg} degrees of ` +
        `their recorded pose; ${Math.round(thresholds.minInlierShare * 100)}% of those placed, ` +
        `${Math.round(thresholds.minOfferedShare * 100)}% of all and at least ${thresholds.minFrames} are needed.`,
    )
  }
  return { accepted: true, refined, keptRaw, captureFromSolver, metrics }
}

// ─── The artifact ────────────────────────────────────────────────────────────

/** `pose-refine.poses.json`. A pose has the shape of a keyframe's `pose`, in the same frame and units. */
export interface PoseRefineArtifact {
  schemaVersion: 1
  tool: 'colmap'
  createdAt: string
  sessionId: string
  /** These are poses in the capture's own frame, not COLMAP's. */
  frame: 'capture'
  epoch: number
  units: NonNullable<PoseRefineManifest['units']>
  /** {@link poseRefineInputFingerprint} of what was solved. A reader uses the poses only while it still matches. */
  inputFingerprint: string
  /** The solved lens, when the solve changed it. Null when the lens was held at the recorded one. */
  camera: { fx: number; fy: number; cx: number; cy: number; width: number; height: number } | null
  /** The triangulated cloud in the same frame, beside this file, or null. */
  pointCloud: string | null
  pointCloudSha256?: string
  frames: Array<{
    file: string
    pose: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } }
    move: number
    turnDeg: number
  }>
}

/** What a refinement was computed from: every keyframe record and the bytes of every keyframe. */
export async function poseRefineInputFingerprint(sessionDir: string): Promise<string> {
  const names: string[] = []
  for (const entry of await fs.readdir(sessionDir, { withFileTypes: true })) {
    if (entry.isFile() && KEYFRAME_RE.test(entry.name)) names.push(entry.name)
  }
  const records = await sha256Hex(await readBytes(`${sessionDir}/keyframes.jsonl`))
  return await sha256Hex(new TextEncoder().encode(`${records}\n${await frameFingerprint(sessionDir, names)}`))
}

export type LoadedRefinedPoses = { ok: true; set: RefinedDatasetPoses } | { ok: false; reason: string }

/**
 * The session's accepted refinement, ready for the dataset builder, or why there is none to use. This is the one way a
 * refined pose is read: a caller asks for it, and gets nothing when the keyframes are not the ones it was solved from.
 */
export async function loadRefinedPoses(sessionDir: string): Promise<LoadedRefinedPoses> {
  const no = (reason: string): LoadedRefinedPoses => ({ ok: false, reason })
  let artifact: Partial<PoseRefineArtifact>
  try {
    artifact = JSON.parse(await fs.readFile(`${sessionDir}/${POSE_REFINE_POSES_FILE}`, 'utf8')) as Partial<PoseRefineArtifact>
  } catch {
    return no('the session has no accepted refinement (no readable pose-refine.poses.json)')
  }
  if (artifact?.schemaVersion !== 1 || artifact.tool !== 'colmap' || artifact.sessionId !== basename(sessionDir) ||
      artifact.frame !== 'capture' || !Array.isArray(artifact.frames)) {
    return no('pose-refine.poses.json is not in a form this server reads')
  }
  let fingerprint: string
  try {
    fingerprint = await poseRefineInputFingerprint(sessionDir)
  } catch {
    return no('the keyframes the refinement was made from cannot be read')
  }
  if (artifact.inputFingerprint !== fingerprint) {
    return no('the keyframes changed since they were refined: run pose-refine again')
  }
  const poses = new Map<string, number[][]>()
  for (const frame of artifact.frames) {
    if (typeof frame?.file !== 'string' || !KEYFRAME_RE.test(frame.file) ||
        poses.has(frame.file) || !fullPose(frame)) return no('Invalid or duplicate refined frame')
    poses.set(frame.file, poseToMatrix(frame.pose))
  }
  if (poses.size === 0) return no('pose-refine.poses.json holds no usable pose')
  const camera = artifact.camera
  const cameraOk = camera && [camera.fx, camera.fy, camera.cx, camera.cy, camera.width, camera.height].every((v) => finite(v) && v > 0)
  if (camera && !cameraOk) return no('pose-refine.poses.json holds an unusable lens')
  let seedCloudPath: string | null = null
  if (artifact.pointCloud === POSE_REFINE_CLOUD_FILE && artifact.pointCloudSha256) {
    try {
      const path = `${sessionDir}/${POSE_REFINE_CLOUD_FILE}`
      if (await sha256Hex(await readBytes(path)) === artifact.pointCloudSha256) seedCloudPath = path
    } catch { /* no cloud: the trainer starts without a seed */ }
  }
  return { ok: true, set: { poses, camera: camera ?? null, seedCloudPath, seedSha256: artifact.pointCloudSha256 } }
}

/**
 * Why the last refinement of these photos left nothing to use, or null when it did not run or was accepted.
 * `settledOnly`: only a refusal, which the same photos would get again. A missing COLMAP or a failed run may be mended.
 */
export async function whyNotRefined(sessionDir: string, { settledOnly = false } = {}): Promise<string | null> {
  try {
    const manifest = JSON.parse(await fs.readFile(`${sessionDir}/${POSE_REFINE_MANIFEST_FILE}`, 'utf8')) as Partial<PoseRefineManifest>
    if (manifest.decision === 'refused') {
      // Asked again after the photos or what is accepted changed.
      if (settledOnly && (manifest.inputFingerprint !== await poseRefineInputFingerprint(sessionDir) ||
          JSON.stringify(manifest.thresholds) !== JSON.stringify(poseRefineThresholds()))) return null
      return manifest.refusal?.message ?? 'the refinement was refused'
    }
    return settledOnly ? null : manifest.skippedReason ?? manifest.error ?? null
  } catch {
    return null
  }
}

/** What a training manifest records of a request for refined poses. */
export function refinedPoseUse(loaded: LoadedRefinedPoses, refinedFrames: number): RefinedPoseUse {
  if (!loaded.ok) return { used: false, frames: 0, reason: loaded.reason }
  if (refinedFrames === 0) return { used: false, frames: 0, reason: 'none of the dataset frames has a refined pose' }
  return { used: true, frames: refinedFrames }
}

/** What the job says about an accepted run. A distance is claimed in centimetres only as far as the recorded unit is. */
export function acceptedSummary(manifest: PoseRefineManifest): string {
  const metrics = manifest.metrics!
  const caveat = manifest.units === 'metric'
    ? ''
    : manifest.units === 'estimated-metric'
    ? ' (units estimated)'
    : ' (units unstated, taken as metres)'
  return `Refined ${metrics.inliers} of ${metrics.offered} camera pose(s), moved ` +
    `${((metrics.medianMove ?? 0) * 100).toFixed(1)} cm at the median${caveat}. The recorded poses are unchanged; ` +
    'train with payload.useRefinedPoses to use the refined ones.'
}

// ─── The run ─────────────────────────────────────────────────────────────────

export interface PoseRefineRunOptions {
  /** The session directory (scans/sessions/<id>). */
  sessionDir: string
  /** COLMAP binary. Falls back to env COLMAP_BIN, then `colmap` on PATH. */
  colmapBin?: string
  featureType?: string
  matcherType?: string
  maxImageSize?: number
  /** For tests and experiments: replaces single thresholds. The job passes none. */
  thresholds?: Partial<PoseRefineThresholds>
  /** Injection seam for tests: replaces the subprocess spawn. */
  _spawn?: ColmapSpawn
  /** Injection seam for tests: the help COLMAP prints, as on `ColmapPosesRunOptions`. */
  _colmapHelp?: HelpReader
  /** The job pump's signal: it stops the running COLMAP step (F-27). */
  signal?: AbortSignal
}

export interface PoseRefineResult {
  status: 'ok' | 'skipped' | 'error'
  manifest: PoseRefineManifest
  /** Absolute path of the refined poses, when the run was accepted. */
  posesPath?: string
  log: string
  exitCode: number
}

async function removeOutputs(sessionDir: string): Promise<void> {
  await fs.rm(`${sessionDir}/${POSE_REFINE_POSES_FILE}`, { force: true })
  await fs.rm(`${sessionDir}/${POSE_REFINE_CLOUD_FILE}`, { force: true })
}

export async function runPoseRefine(opts: PoseRefineRunOptions): Promise<PoseRefineResult> {
  const params = resolveParams({
    sessionDir: opts.sessionDir,
    colmapBin: opts.colmapBin,
    featureType: opts.featureType,
    matcherType: opts.matcherType,
    maxImageSize: opts.maxImageSize,
  })
  const sessionDir = resolve(opts.sessionDir)
  const sessionId = basename(sessionDir)
  const thresholds = poseRefineThresholds(opts.thresholds)
  const manifestPath = `${sessionDir}/${POSE_REFINE_MANIFEST_FILE}`
  const started = Date.now()
  const logs: string[] = []
  const base: PoseRefineManifest = {
    schemaVersion: 1,
    tool: 'colmap',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionDir,
    sessionId,
    thresholds,
    params,
  }
  const finish = async (patch: Partial<PoseRefineManifest>, exitCode: number, posesPath?: string): Promise<PoseRefineResult> => {
    const manifest: PoseRefineManifest = { ...base, ...patch, timing: { elapsedMs: Date.now() - started } }
    await writeRunnerManifest(manifestPath, manifest, 'pose-refine')
    return { status: manifest.status, manifest, log: logs.join('\n'), exitCode, ...(posesPath ? { posesPath } : {}) }
  }

  if (!isValidSessionDir(sessionDir)) return await finish({ error: 'invalid session directory' }, 2)

  // A missing COLMAP is a skip, as for every optional tool. It leaves an earlier accepted refinement where it is.
  const located = await locateColmapBin(params.colmapBin)
  if (!located.bin) return await finish({ status: 'skipped', ...colmapNotFoundSkip(params.colmapBin, located.pathProbe) }, 0)
  params.colmapBin = located.bin
  // So is a COLMAP that lacks an option the steps pass (colmap_options.ts), which would stop on it with exit 1.
  const colmapOptions = await colmapOptionsFor(located.bin, opts)
  const unusable = colmapOptionsProblem(colmapOptions, STAGE_COMMANDS['pose-refine'])
  if (unusable) return await finish({ status: 'skipped', ...unusable }, 0)
  const spelled = spellParams(params, colmapOptions.spelling)

  try {
    opts.signal?.throwIfAborted()
    const records = await readKeyframes(sessionDir)
    const sizes = new Map<string, { width: number; height: number }>()
    for (const file of new Set(records.map((record) => record.file))) {
      if (typeof file !== 'string' || !KEYFRAME_RE.test(file)) continue
      try {
        const size = readJpegDimensions(await readBytes(`${sessionDir}/${file}`))
        if (size) sizes.set(file, { width: size.w, height: size.h })
      } catch { /* a frame that is gone is not offered */ }
    }
    const plan = planPoseRefine(sessionId, records, sizes, thresholds.minFrames)
    if (!plan.ok) {
      await removeOutputs(sessionDir)
      return await finish(
        { status: 'skipped', skippedReason: plan.skippedReason, remediation: plan.remediation, ...(plan.units ? { units: plan.units } : {}) },
        0,
      )
    }
    // Taken before the solve: frames streamed while it runs make its answer stale, and the reader must see that.
    const inputFingerprint = await poseRefineInputFingerprint(sessionDir)
    Object.assign(base, { epoch: plan.epoch, units: plan.units, frames: plan.counts, inputFingerprint })

    // COLMAP stores an image under the path its file resolves to, so the root and the folder are the real ones.
    const realSessionDir = await fs.realpath(sessionDir)
    const imageRoot = dirname(realSessionDir)
    const folder = basename(realSessionDir)

    const pairing = planMatching(
      pairImagesFromKeyframes(plan.records, folder, {
        // The identity: the gates run on the capture's own frame.
        sessionToProject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        epoch: plan.epoch,
      }),
      { referenceSessionId: folder },
    )
    if (pairing.kind !== 'pairs' || pairing.pairs.length === 0) {
      await removeOutputs(sessionDir)
      return await finish({
        status: 'skipped',
        skippedReason: pairing.kind === 'refused' ? pairing.message : 'no two frames could be paired for matching',
        remediation: 'Refine a shorter session.',
      }, 0)
    }
    base.matching = { pairCount: pairing.pairs.length }

    const work = `${sessionDir}/${POSE_REFINE_WORK_DIR}`
    await fs.rm(work, { recursive: true, force: true })
    // Not recursive: a session deleted meanwhile must not come back as a directory holding a work folder.
    await fs.mkdir(work)
    try {
      const ctx: ColmapContext = {
        bin: located.bin,
        imageRoot,
        params: spelled,
        spawn: opts._spawn ?? ((bin, args) => defaultSpawn(bin, args, opts.signal)),
        logs,
      }
      const matched = await extractAndMatchSession({
        ctx,
        workDir: work,
        session: { sessionId: folder, sessionDir: realSessionDir, frames: plan.frames, prior: { ...plan.prior, sessionId: folder } },
        pairs: pairing.pairs,
        label: 'refine',
        cameraModel: plan.cameraModel,
      })
      if (!matched.ok) return await finish({ error: matched.message }, 2)

      // A frame COLMAP could not read is not in its database; it stays among the offered and keeps its recorded pose.
      const held = readDatabaseImages(matched.dbPath)
      const inModel = plan.frames.flatMap((frame) => {
        const name = frameKey(folder, frame.file)
        const ids = held.get(name)
        return ids ? [{ ...ids, name, pose: plan.poses.get(frame.file)! }] : []
      })
      if (inModel.length < thresholds.minFrames) {
        return await finish({ error: `COLMAP read ${inModel.length} of the ${plan.frames.length} keyframes` }, 2)
      }
      const known = knownPosesModel(inModel, { ...plan.prior, model: plan.cameraModel })
      let model = `${work}/recorded`
      await fs.mkdir(model)
      await fs.writeFile(`${model}/cameras.txt`, known.cameras)
      await fs.writeFile(`${model}/images.txt`, known.images)
      await fs.writeFile(`${model}/points3D.txt`, known.points)

      const step = createStepRunner(ctx.spawn, ctx.bin, ctx.logs)
      const refineFocal = plan.policy !== 'calibrated'
      for (let round = 1; round <= ROUNDS; round++) {
        const triangulated = `${work}/triangulated-${round}`
        const adjusted = `${work}/adjusted-${round}`
        await fs.mkdir(triangulated)
        await fs.mkdir(adjusted)
        const err = await step(
          `point_triangulator(${round})`,
          pointTriangulatorArgs(matched.dbPath, imageRoot, model, triangulated, { loose: round === 1 }),
        ) ?? await step(`bundle_adjuster(${round})`, bundleAdjusterArgs(triangulated, adjusted, { refineFocal }))
        if (err) return await finish({ error: err }, 2)
        model = adjusted
      }

      const images = parseImagesBin(await readBytes(`${model}/images.bin`))
      const points = parsePoints3DBin(await readBytes(`${model}/points3D.bin`))
      const cameras = parseCamerasBin(await readBytes(`${model}/cameras.bin`), true)
      const camera = cameras[0]
      if (cameras.length !== 1 || !camera || camera.width !== plan.frames[0]!.width ||
          camera.height !== plan.frames[0]!.height || images.some(image =>
            image.cameraId !== camera.cameraId || !image.name.startsWith(`${folder}/`) ||
            !plan.poses.has(image.name.slice(folder.length + 1)))) {
        throw Error('The adjusted cameras do not match the offered keyframes')
      }
      // The audited reader of a COLMAP pose: world-to-camera OpenCV in, camera-to-world OpenGL out.
      const cameraToWorld = buildJointPosesJson(images, {}).frames
      const solved = new Map<string, SolvedCameraPose>()
      images.forEach((image, i) => {
        const m = openCvW2cToC2w(cameraToWorld[i]!.cameraToWorld)
        if (!m || !image.name.startsWith(`${folder}/`)) return
        solved.set(image.name.slice(folder.length + 1), {
          centre: [m[0]![3]!, m[1]![3]!, m[2]![3]!],
          rotation: [0, 1, 2].map((r) => [m[r]![0]!, m[r]![1]!, m[r]![2]!]),
          observations: image.observations ?? 0,
        })
      })

      const startFocalPx = plan.prior.params[0]
      const lens = { policy: plan.policy, startFocalPx, solvedFocalPx: camera?.fx ?? null }
      const evaluation = evaluateRefinement({
        sessionId,
        recorded: plan.poses,
        solved,
        pointCount: points.length,
        meanReprojectionPx: meanReprojectionError(points),
        lens,
        thresholds,
      })
      opts.signal?.throwIfAborted()
      if (!evaluation.accepted) {
        await removeOutputs(sessionDir)
        return await finish({
          status: 'ok',
          decision: 'refused',
          refusal: evaluation.refusal,
          intrinsics: lens,
          metrics: evaluation.metrics,
          remediation: 'The recorded poses are kept. A refinement usually fails on blank or repeating surfaces, or when the ' +
            'camera turned on the spot: walk the room again with more texture in view and more movement between frames.',
        }, 0)
      }

      const { captureFromSolver } = evaluation
      if (await poseRefineInputFingerprint(sessionDir) !== inputFingerprint) {
        throw Error('Keyframes changed during pose refinement')
      }
      opts.signal?.throwIfAborted()
      const cloud = pointsToPly(points.map((point) => ({ ...point, xyz: applySim3(captureFromSolver, point.xyz) })))
      const artifact: PoseRefineArtifact = {
        schemaVersion: 1,
        tool: 'colmap',
        createdAt: base.createdAt,
        sessionId,
        frame: 'capture',
        epoch: plan.epoch,
        units: plan.units,
        inputFingerprint,
        camera: refineFocal && camera
          ? { fx: camera.fx, fy: camera.fy, cx: camera.cx, cy: camera.cy, width: camera.width, height: camera.height }
          : null,
        pointCloud: POSE_REFINE_CLOUD_FILE,
        pointCloudSha256: await sha256Hex(cloud),
        frames: [...evaluation.refined].map(([file, frame]) => {
          const [w, x, y, z] = rotationToQuat(frame.rotation)
          return {
            file,
            pose: { position: { x: frame.centre[0], y: frame.centre[1], z: frame.centre[2] }, rotation: { x, y, z, w } },
            move: frame.move,
            turnDeg: frame.turnDeg,
          }
        }),
      }
      await writeWhole(`${sessionDir}/${POSE_REFINE_CLOUD_FILE}`, cloud)
      opts.signal?.throwIfAborted()
      const posesPath = `${sessionDir}/${POSE_REFINE_POSES_FILE}`
      await writeWhole(posesPath, JSON.stringify(artifact, null, 2))
      return await finish({
        status: 'ok',
        decision: 'accepted',
        posesPath: POSE_REFINE_POSES_FILE,
        pointCloudPath: POSE_REFINE_CLOUD_FILE,
        intrinsics: lens,
        metrics: evaluation.metrics,
        keptRaw: evaluation.keptRaw,
      }, 0, posesPath)
    } finally {
      await fs.rm(work, { recursive: true, force: true })
    }
  } catch (e) {
    return await finish({ error: e instanceof Error ? e.message : String(e) }, 2)
  }
}
