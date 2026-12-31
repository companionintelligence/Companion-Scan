/**
 * Companion-Scan session → Nerfstudio dataset converter for Brush training.
 *
 * Brush's dataset loader understands the Nerfstudio `transforms.json` layout:
 * a single shared/per-frame intrinsic block plus a `frames[]` array where each
 * frame carries a `file_path` and a 4×4 camera-to-world `transform_matrix`.
 *
 * A Companion-Scan session already stores exactly the inputs a splat trainer
 * needs — pose-tagged JPEG keyframes streamed from the phone:
 *
 *   scans/sessions/<id>/
 *   ├── kf-00000.jpg …            downscaled RGB keyframes
 *   ├── keyframes.jsonl           one JSON record / keyframe (pose + intrinsics)
 *   ├── colmap.poses.json, lingbot-map.poses.json
 *   │                                 (optional) a solver's poses — the fallback
 *   │                                 when keyframes carry no pose (e.g.
 *   │                                 video-ingest sessions)
 *   └── colmap.point-cloud.ply, lingbot-map.point-cloud.ply
 *                                     (optional) that solver's cloud, the seed
 *                                     when its poses are the ones in use
 *
 * This module reads that session and writes a `brush-dataset/` subdirectory:
 *
 *   scans/sessions/<id>/brush-dataset/
 *   ├── transforms.json
 *   ├── images/kf-00000.jpg …     symlinked (fallback: copied) from the session
 *   └── sparse_pc.ply             (optional) copy of the seed point cloud
 *
 * Convention notes baked in from the spike:
 *   - Companion-Scan / WebXR / three.js poses are already OpenGL/Blender
 *     camera-to-world (right/up/back, camera looks down -Z). Nerfstudio uses
 *     the same convention, so NO axis flip is applied — position + quaternion
 *     map straight into the 4×4 matrix.
 *   - Image dimensions are read from the actual JPEG (SOF marker), never
 *     trusted from the metadata, because the phone downscales frames and the
 *     recorded `width`/`height` can drift from what actually landed on disk.
 *   - `fl_x`/`fl_y` are derived per-frame from the recorded `fovYDeg`
 *     (or `fx`/`fy` when the client supplied them) scaled to the real pixels.
 *
 * The module is Node-runnable so it can be unit-tested without spawning Brush.
 * It does no network I/O.
 *
 * Splat frame selection handles high-motion duplicates from native cameras.
 * Absolute and general relative sharpness thresholds remain opt-in.
 */

import { resolve } from 'node:path'
import * as fs from 'node:fs/promises'
import { readBytes, writeWhole } from '../fs_util.ts'
import { createHash } from 'node:crypto'
import type { SplatBlurFilterRecord, SplatPoseCoverage } from '../../src/world/types.ts'
import type { KeyframeExposure } from '../../src/shared/keyframe-camera.ts'
import { majorityEpoch, recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { blurFilterSettings, filterSessionFrames, nativeMotionSettings, type FrameInput } from './splat_frame_selection.ts'
import { numFromEnv } from '../run_with_deadline.ts'

/**
 * The share of the frames that need a solver's pose that LingBot-Map's pose file must cover before the dataset uses it
 * alone (`SPLAT_TRAIN_MIN_POSE_COVERAGE`, a fraction; 0 turns the check off). LingBot reconstructs a capped number of
 * frames (LINGBOT_MAP_MAX_FRAMES, 16 by default), so on a long walk its file poses a small share; training on that share
 * used to give a splat of part of the walk with nothing in the manifest to say so.
 */
export const DEFAULT_MIN_SOLVER_POSE_COVERAGE = 0.8

/** The `code` of the error the builder throws when LingBot's poses cover too few frames: `auto_poses.ts` reads it. */
export const PARTIAL_POSES_CODE = 'SPLAT_PARTIAL_POSES'

/** Thrown when a solver's pose file covers less than the floor of the frames that need one. */
export class PartialPosesError extends Error {
  readonly code = PARTIAL_POSES_CODE
  readonly coverage: SplatPoseCoverage
  constructor(message: string, coverage: SplatPoseCoverage) {
    super(message)
    this.name = 'PartialPosesError'
    this.coverage = coverage
  }
}

/** True for the error {@link PartialPosesError} describes, also across module copies. */
export function isPartialPosesError(err: unknown): err is PartialPosesError {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === PARTIAL_POSES_CODE
}

export interface KeyframeRecord {
  index?: number
  file?: string
  timestamp?: number | null
  pose?: {
    position?: { x?: number; y?: number; z?: number }
    rotation?: { x?: number; y?: number; z?: number; w?: number }
  } | null
  intrinsics?: {
    width?: number
    height?: number
    sourceWidth?: number
    sourceHeight?: number
    fovYDeg?: number
    aspect?: number
    fx?: number
    fy?: number
    cx?: number
    cy?: number
    /** True when fx, fy, cx and cy are this frame's own and move with the camera's focus (the iOS app). */
    perFrame?: boolean
  } | null
  /** What the picture was taken with and its estimated motion blur, from a runtime that measures them (the iOS app). */
  exposure?: KeyframeExposure
  motionBlurPx?: number
  /**
   * The unit the pose is in, as the scale mode of the runtime that posed it (src/world/scale-mode.ts), which the scanner
   * stamps on each frame (src/capture/keyframes.ts). Whatever the client sent: read it through `asScaleMode`. Absent on a
   * frame from before the stamp, and from a client that sends none (a photo or video ingest, the Quest app).
   */
  scaleMode?: unknown
  /**
   * The stretch of tracking the pose is in, and the AR run it was taken in, as the scanner stamps them
   * (src/capture/keyframes.ts). Frames that differ in either are not in one coordinate frame.
   */
  epoch?: unknown
  arRunId?: unknown
}

/** Only compare native lenses in the pixels that were actually uploaded.
 * Keep this independent of any later solver or pose refinement. */
function measuredMotion(rec: KeyframeRecord, w: number, h: number): FrameInput['motion'] {
  const { intrinsics: k, motionBlurPx: px } = rec
  if (k?.perFrame !== true || k.width !== w || k.height !== h ||
      typeof px !== 'number' || !Number.isFinite(px) || px < 0) return
  const { fx, fy, cx, cy } = k
  if (!isPositive(fx) || !isPositive(fy) || !isPositive(cx) || !isPositive(cy) || cx >= w || cy >= h) return
  return { px, w, h, fx, fy, cx, cy }
}

export interface NerfstudioFrame {
  file_path: string
  /** Row-major 4×4 camera-to-world (OpenGL/Blender convention, no flip). */
  transform_matrix: number[][]
  fl_x: number
  fl_y: number
  cx: number
  cy: number
  w: number
  h: number
}

/**
 * Camera-model spellings this module can stamp into `transforms.json`.
 *
 * The two trainers do NOT accept the same set, and the intersection is a
 * single name — measured on the 32-frame sess-video-20260830-033839 dataset
 * by feeding each spelling to `spirula train --data-format nerfstudio
 * --num-iterations 1`:
 *
 *   name              Brush   Spirula
 *   PERSPECTIVE       yes     "error: NerfstudioParser: unsupported camera model PERSPECTIVE"
 *   OPENCV            yes     yes  (32 cameras, 9362 seed points)
 *   PINHOLE           no      yes
 *   SIMPLE_PINHOLE    no      yes
 *
 * So 'OPENCV' would in principle serve both — but our intrinsics are
 * distortion-free, and 'PERSPECTIVE' is the name Brush's own docs use for
 * that, so the Brush default stays as it was and Spirula asks for 'OPENCV'.
 */
export type NerfstudioCameraModel = 'PERSPECTIVE' | 'OPENCV' | 'PINHOLE' | 'SIMPLE_PINHOLE'

export interface NerfstudioTransforms {
  // Brush's nerfstudio loader accepts only 'PERSPECTIVE' (pinhole),
  // 'OPENCV', or 'OPENCV_FISHEYE' — NOT the COLMAP name 'PINHOLE'
  // (brush-dataset/src/formats/nerfstudio.rs resolve_camera_model).
  camera_model: NerfstudioCameraModel
  /** Provenance so a re-run / debugging can trace which session produced this. */
  ci_source?: { sessionId: string; frameCount: number; generatedAt: string }
  /** Path (relative to transforms.json) to the seed point cloud, when present. */
  ply_file_path?: string
  frames: NerfstudioFrame[]
}

export interface BuildDatasetOptions {
  /**
   * Path to the session directory (scans/sessions/<id>). May be relative —
   * it is resolved against the process cwd on the way in (see
   * `buildBrushDataset`), because the world-job runner passes SCANS_DIR
   * through verbatim and that defaults to the relative `./scans`.
   */
  sessionDir: string
  /**
   * Where to write the dataset. Defaults to `<sessionDir>/brush-dataset`.
   * The directory (and its `images/` child) is created if missing.
   * Relative paths are resolved the same way `sessionDir` is.
   */
  datasetDir?: string
  /**
   * How to bring images into the dataset. 'symlink' (default) avoids copying
   * megabytes of JPEG; falls back to 'copy' automatically if symlinking fails
   * (e.g. cross-device). 'copy' forces a byte copy.
   */
  imageMode?: 'symlink' | 'copy'
  /**
   * Which spelling of the pinhole camera model to stamp into
   * `transforms.json`. Defaults to 'PERSPECTIVE' — what Brush wants, and what
   * every caller before the Spirula backend existed relied on. Spirula's
   * parser rejects that exact string, so `spirula_train.ts` passes 'OPENCV';
   * see NerfstudioCameraModel for the measured compatibility table. The
   * geometry written is identical either way — this names the lens model, it
   * does not change a single intrinsic.
   */
  cameraModel?: NerfstudioCameraModel
  /**
   * Leave out keyframes whose sharpness (variance of the Laplacian) is under
   * this, as far as coverage and `minFrames` allow. Falls back to env
   * SPLAT_TRAIN_MIN_SHARPNESS. Set this option to 0 to bypass both filters.
   * SPLAT_TRAIN_RELATIVE_SHARPNESS can act on repeated views independently.
   */
  minSharpness?: number
  /** The sharpness filter's frame floor. Falls back to env SPLAT_TRAIN_MIN_FRAMES, then 30. */
  minFrames?: number
  /**
   * Refined poses to use in place of the recorded ones, for the frames they cover (`loadRefinedPoses`,
   * server/colmap/pose_refine.ts). Absent, the default, trains on the recorded poses.
   */
  refinedPoses?: RefinedDatasetPoses
  /**
   * The share of the frames needing a solver pose that LingBot-Map's pose file must cover
   * ({@link DEFAULT_MIN_SOLVER_POSE_COVERAGE}). Falls back to env SPLAT_TRAIN_MIN_POSE_COVERAGE; 0 turns the check off.
   */
  minSolverPoseCoverage?: number
  /**
   * Accept a LingBot pose file under the coverage floor, recording this sentence as the reason
   * (`SplatPoseCoverage.partial`). `auto_poses.ts` sets it when COLMAP could not pose the rest.
   */
  partialPosesReason?: string
}

/** Poses refined with COLMAP and brought back into the capture's own frame, so they mix with recorded ones. */
export interface RefinedDatasetPoses {
  /** Row-major 4×4 camera-to-world (OpenGL), by keyframe file. */
  poses: ReadonlyMap<string, number[][]>
  /** The lens they were solved with, when it is not the recorded one. Used for frames of its size. */
  camera: { fx: number; fy: number; cx: number; cy: number; width: number; height: number } | null
  /** The cloud triangulated with them, in the same frame, or null. */
  seedCloudPath: string | null
  seedSha256?: string
}

export interface BuildDatasetResult {
  datasetDir: string
  transformsPath: string
  imagesDir: string
  frameCount: number
  /** Absolute path of the seed PLY, when the session had one. */
  seedPlyPath?: string
  /**
   * Set when that seed is the phone's own depth, and not a solver's cloud. It reaches a few metres, so a splat that shows what
   * is past a window or down a hall is wider than it is: the quality check is not to measure the splat against it.
   */
  depthSeed?: { points: number; keyframes: number }
  /** Frames that were dropped because the image was missing or unreadable. */
  droppedFrames: number
  /** What the sharpness filter did. Absent when it is off. Its drops are not in `droppedFrames`. */
  blurFilter?: SplatBlurFilterRecord
  /**
   * Where the poses in `transforms.json` came from, split by kind.
   *
   * Not bookkeeping: it is the only thing that says whether the world frame the
   * trainer works in is METRIC. A capture-time pose comes from WebXR/8th Wall
   * and is in metres; a solver pose comes from COLMAP or LingBot-Map and is
   * scale-free, so the same numbers mean nothing in metres. Downstream that
   * decides which extent check `assessSplatQuality` is even allowed to run —
   * testing a scale-free extent against a metre threshold is the same error
   * that makes the panoptic lift place nothing on these sessions.
   *
   * Counted rather than flagged because a session can mix the two: only
   * `fromSolver === 0` makes the whole frame metric.
   */
  posedFrames: { fromCapture: number; fromSolver: number }
  /**
   * Frames left out because their capture pose is from another stretch of tracking than the rest of the set's, so the two
   * are in different coordinate frames. Not in `droppedFrames`: nothing is wrong with these but where they say they are.
   */
  otherEpochFrames: number
  /** Of the `fromCapture` frames, those given a refined pose ({@link BuildDatasetOptions.refinedPoses}). They are in the capture's frame. */
  refinedFrames: number
  /** Present when some frame needed a solver pose: how many the pose file covered, before the sharpness filter. */
  poseCoverage?: SplatPoseCoverage
}

const KEYFRAME_FILE_RE = /^kf-\d{5}\.jpg$/

/** True when a keyframe record carries a usable capture-time pose. */
export function recordHasPose(rec: KeyframeRecord): boolean {
  const pose = rec.pose
  if (!pose || typeof pose !== 'object') return false
  return (pose.position != null && typeof pose.position === 'object')
    || (pose.rotation != null && typeof pose.rotation === 'object')
}

/**
 * Read a Companion-Scan session directory and materialise a Nerfstudio dataset
 * Brush can train on. Returns the dataset path + stats. Throws only on
 * unrecoverable input (no keyframes.jsonl, or zero usable frames) so the
 * caller can turn that into a `skipped` manifest.
 */
export async function buildBrushDataset(opts: BuildDatasetOptions): Promise<BuildDatasetResult> {
  // Resolve to absolute ONCE, here, rather than at each use — every path this
  // function emits is consumed from a different working directory than ours:
  //
  //   - `srcPath` becomes a symlink TARGET under `images/`, and a relative
  //     target resolves against the directory holding the link, not our cwd.
  //     Measured on the 17-frame session sess-a7e2f642: the runner passes
  //     SCANS_DIR verbatim (server/main.ts defaults it to './scans'), so
  //     sessionDir arrived as './scans/sessions/sess-…' and all 17 links
  //     landed dangling — `brush-dataset/images/./scans/sessions/…`. Brush
  //     then reported "dataset contains no usable training views (all images
  //     missing or filtered out)" and exited 1, which the manifest recorded
  //     only as "brush exited 1".
  //   - `datasetDir` is handed to Brush as the positional dataset argument and
  //     as the parent of `--export-path`, which brush-cli --help documents as
  //     "relative to the dataset's parent directory (or CWD if unavailable)" —
  //     so a relative dataset dir silently nests the exported .ply under
  //     <sessionDir>/<sessionDir>/… AFTER a successful multi-minute train.
  //
  // Callers stay free to pass relative paths; nothing downstream has to know.
  const sessionDir = resolve(opts.sessionDir)
  const datasetDir = opts.datasetDir ? resolve(opts.datasetDir) : `${sessionDir}/brush-dataset`
  const imagesDir = `${datasetDir}/images`
  const imageMode = opts.imageMode ?? 'symlink'

  const records = await readKeyframes(sessionDir)
  if (records.length === 0) {
    throw new Error('no keyframes found in session (keyframes.jsonl empty or missing)')
  }

  await fs.mkdir(imagesDir, { recursive: true })

  // Pose fallback for pose-less sessions (photo/video ingest): the one solver
  // this dataset takes poses from, and its lens and cloud with them.
  const solved = await readSolvedPoseFile(sessionDir)
  // Refined poses bring their own lens (or hold the recorded one), so the `colmap-poses` lens is not mixed in with them.
  const refined = opts.refinedPoses
  // Capture poses share a coordinate frame only while tracking held, so the set takes them from the stretch with the most
  // posed frames: the rule of the other readers that place frames together (src/shared/keyframe-epoch.ts).
  const epoch = majorityEpoch(records.filter(recordHasPose).map(recordEpoch))
  // Epoch numbers restart at zero in a new AR run. A cross-run mixture
  // is ambiguous even if one epoch number has a clear majority. Neither
  // the pose refiner nor the solver can silently re-register these cameras.
  const runs = new Set(records.filter(r => recordHasPose(r) && recordEpoch(r) === epoch &&
    r.file && KEYFRAME_FILE_RE.test(r.file)).map(r => r.arRunId ?? null))
  if (runs.size > 1) throw Error('The recorded cameras belong to different tracking runs. Train each walk separately.')
  let otherEpoch = 0
  // `viewPose` is the pose before refinement, which is what the sharpness filter groups views by.
  let posed: Array<{ file: string; fromSolver: boolean; refined: boolean; viewPose: number[][]; motion?: FrameInput['motion']; frame: NerfstudioFrame }> = []
  let dropped = 0
  let droppedNoPose = 0
  for (const rec of records) {
    const file = rec.file
    if (!file || !KEYFRAME_FILE_RE.test(file)) {
      dropped++
      continue
    }

    let transform: number[][]
    let poseFromSolver = false
    let better: number[][] | undefined
    if (recordHasPose(rec)) {
      if (recordEpoch(rec) !== epoch) {
        otherEpoch++
        continue
      }
      better = refined?.poses.get(file)
      transform = poseToMatrix(rec.pose ?? {})
    } else {
      const fallback = solved?.poses.get(file)
      if (!fallback) {
        dropped++
        droppedNoPose++
        continue
      }
      transform = fallback
      poseFromSolver = true
    }

    const srcPath = `${sessionDir}/${file}`
    let bytes: Uint8Array
    try {
      bytes = await readBytes(srcPath)
    } catch {
      dropped++
      continue
    }
    const dims = readJpegDimensions(bytes)
    if (!dims) {
      dropped++
      continue
    }
    const { w, h } = dims

    // Materialise the image into the dataset's images/ dir.
    const destPath = `${imagesDir}/${file}`
    await materialiseImage(srcPath, destPath, bytes, imageMode)

    // Prefer the solver's fitted lens over the capture-time FOV approximation.
    // `deriveIntrinsics` already prefers fx/fy/cx/cy when present and rescales
    // them from the recorded size to this image's size — those fields simply had
    // no producer until colmap-poses started emitting a `camera` block. Spread
    // second so the solved values win, and keep the record's own width/height
    // out of the way by taking the solver's, which is what its cx/cy are in.
    const lens = refined
      ? (refined.camera && refined.camera.width === w && refined.camera.height === h ? refined.camera : null)
      : solverLens(solved, rec, poseFromSolver, w, h)
    const intr = deriveIntrinsics(
      lens ? { ...(rec.intrinsics ?? {}), ...lens } : (rec.intrinsics ?? {}),
      w,
      h,
    )

    posed.push({
      file,
      fromSolver: poseFromSolver,
      refined: better !== undefined,
      viewPose: transform,
      motion: poseFromSolver ? undefined : measuredMotion(rec, w, h),
      frame: {
        file_path: `images/${file}`,
        transform_matrix: better ?? transform,
        fl_x: intr.flX,
        fl_y: intr.flY,
        cx: intr.cx,
        cy: intr.cy,
        w,
        h,
      },
    })
  }

  if (posed.length === 0) {
    if (droppedNoPose > 0) {
      throw new Error(
        'no camera poses: keyframe records carry no pose, and neither ' +
          `${sessionDir}/colmap.poses.json nor ${sessionDir}/lingbot-map.poses.json ` +
          'has usable camera matrices — run a colmap-poses job on this session first ' +
          '(CPU, no GPU required), or a lingbot-map-reconstruct job if you have one available',
      )
    }
    throw new Error('no usable keyframes (all images missing/unreadable)')
  }

  // How much of the walk the solver's file poses. Counted before the sharpness filter, which only ever leaves out
  // frames that were posed. Only LingBot-Map's file is held to the floor: it reconstructs a capped number of frames by
  // design, while COLMAP was given every frame and registered what it could. A COLMAP solve that judged itself unusable
  // is used only when nothing else posed the scan; the run goes on with it, and says so.
  let poseCoverage: SplatPoseCoverage | undefined
  const solverFrames = posed.filter((p) => p.fromSolver).length
  const needed = solverFrames + droppedNoPose
  if (solved && needed > 0) {
    poseCoverage = { needed, posed: solverFrames, source: solved.source }
    if (solved.degenerate) poseCoverage.partial = 'COLMAP judged its own solve unusable, and no other solver posed these frames'
    const floor = Math.min(
      1,
      opts.minSolverPoseCoverage ?? numFromEnv('SPLAT_TRAIN_MIN_POSE_COVERAGE', DEFAULT_MIN_SOLVER_POSE_COVERAGE),
    )
    if (solved.source === 'lingbot-map.poses.json' && solverFrames < floor * needed) {
      if (opts.partialPosesReason) {
        poseCoverage.partial = opts.partialPosesReason
      } else {
        throw new PartialPosesError(
          `too few camera poses: lingbot-map.poses.json poses ${solverFrames} of the ${needed} keyframes that carry ` +
            `no capture pose (the floor is ${Math.round(floor * 100)}%) — a colmap-poses job can pose them all`,
          poseCoverage,
        )
      }
    }
  }

  // Sharpness filter over the frames that are otherwise usable. It
  // never empties the dataset, so the checks above still hold after it.
  // It runs on the poses before refinement, so asking for refined poses changes
  // where the kept frames stand and never which frames are kept: a frame left
  // out as blurred stays out, refined pose or not.
  let blurFilter: SplatBlurFilterRecord | undefined
  const candidates = posed.map(({ file, viewPose: transform, motion }) => ({ file, transform, motion }))
  const settings = blurFilterSettings(opts) ?? nativeMotionSettings(candidates, opts)
  if (settings) {
    const filtered = await filterSessionFrames(sessionDir, candidates, settings)
    blurFilter = filtered.record
    const leftOut = posed.filter((_, i) => !filtered.keep[i])
    posed = posed.filter((_, i) => filtered.keep[i])
    // Take the dropped images out of images/ too, so the directory holds what
    // transforms.json names. Two records can share a file: keep it if either does.
    const used = new Set(posed.map((p) => p.file))
    for (const { file } of leftOut) {
      if (!used.has(file)) await fs.rm(`${imagesDir}/${file}`, { force: true })
    }
  }
  const frames = posed.map((p) => p.frame)
  const fromSolver = posed.filter((p) => p.fromSolver).length
  const fromCapture = posed.length - fromSolver
  // Counted after the filter: these are dataset frames.
  const refinedFrames = posed.filter((p) => p.refined).length

  // Seed the splat init from the sparse cloud of the solver that posed the
  // frames — Brush's PLY importer accepts a plain xyz(+rgb) cloud as SfM init.
  // That cloud or none: no other is in the cameras' world frame. A COLMAP cloud
  // under LingBot poses (or vice versa), and either one under the capture's own
  // poses, is a copy of the room somewhere else and at another size, which the
  // trainer has to remove again and the splat's verdict would measure it against.
  // With refined poses in use, the one cloud in their frame is the one
  // triangulated with them.
  let seedPlyPath: string | undefined
  const seedCloud = refinedFrames > 0
    ? refined?.seedCloudPath
    : solved && fromSolver > 0
    ? `${sessionDir}/${SEED_CLOUDS[POSE_SOURCES.indexOf(solved.source)]}`
    : null
  // The directory is the last run's too. Its seed must go: Brush starts from a lone .ply in the dataset whether or not
  // transforms.json names it.
  await fs.rm(`${datasetDir}/sparse_pc.ply`, { force: true })
  const seedHash = refinedFrames > 0 ? refined?.seedSha256 : solved?.seedSha256
  // Pre-digest COLMAP poses remain useful, but their cloud may be a newer solve whose
  // pose document was never committed. LingBot has its own existing seed policy.
  const allowUnbound = !refinedFrames && solved?.source === 'lingbot-map.poses.json'
  if (seedCloud && seedHash !== null && (allowUnbound || seedHash !== undefined)) {
    try {
      const plyBytes = await readBytes(seedCloud)
      // Check the actual bytes copied, even if a new solve started after the pose file was read.
      if (plyBytes.length && (seedHash === undefined || createHash('sha256').update(plyBytes).digest('hex') === seedHash)) {
        seedPlyPath = `${datasetDir}/sparse_pc.ply`
        await writeWhole(seedPlyPath, plyBytes)
      }
    } catch {
      // none present means Brush random-inits
      seedPlyPath = undefined
    }
  }

  // Trained on the capture's own poses alone, the set has no solver's cloud in its frame, but the phone may have measured the
  // room in it. Off with SPLAT_TRAIN_DEPTH_SEED=0, to train the same capture both ways.
  let measured: BuildDatasetResult['depthSeed']
  if (!seedPlyPath && fromSolver === 0 && refinedFrames === 0 && process.env.SPLAT_TRAIN_DEPTH_SEED !== '0' &&
    records.some((rec) => 'depth' in rec)) {
    try {
      const { depthSeed } = await import('../layers/depth_seed.ts')
      const seed = await depthSeed(sessionDir, records.filter((rec) => recordEpoch(rec) === epoch))
      if (seed) {
        seedPlyPath = `${datasetDir}/sparse_pc.ply`
        await writeWhole(seedPlyPath, seed.ply)
        measured = { points: seed.points, keyframes: seed.keyframes }
      }
    } catch (error) {
      // A start is a help and not a need: the trainer has a random one.
      seedPlyPath = undefined
      console.warn('[splat-train] could not start from the depth in this session:', error instanceof Error ? error.message : error)
    }
  }

  const transforms: NerfstudioTransforms = {
    // Our WebXR intrinsics are distortion-free pinhole → 'PERSPECTIVE'.
    camera_model: opts.cameraModel ?? 'PERSPECTIVE',
    ci_source: {
      sessionId: sessionDir.split(/[\\/]/).filter(Boolean).pop() ?? '',
      frameCount: frames.length,
      generatedAt: new Date().toISOString(),
    },
    ...(seedPlyPath ? { ply_file_path: 'sparse_pc.ply' } : {}),
    frames,
  }

  const transformsPath = `${datasetDir}/transforms.json`
  await writeWhole(transformsPath, JSON.stringify(transforms, null, 2))

  return {
    datasetDir,
    transformsPath,
    imagesDir,
    frameCount: frames.length,
    seedPlyPath,
    ...(measured ? { depthSeed: measured } : {}),
    droppedFrames: dropped,
    ...(blurFilter ? { blurFilter } : {}),
    posedFrames: { fromCapture, fromSolver },
    otherEpochFrames: otherEpoch,
    refinedFrames,
    ...(poseCoverage ? { poseCoverage } : {}),
  }
}

/** Read + parse keyframes.jsonl in capture order. */
export async function readKeyframes(sessionDir: string): Promise<KeyframeRecord[]> {
  let raw: string
  try {
    raw = await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8')
  } catch {
    return []
  }
  const out: KeyframeRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as KeyframeRecord)
    } catch {
      // skip malformed line
    }
  }
  out.sort((a, b) => {
    const ai = typeof a.index === 'number' ? a.index : Number.MAX_SAFE_INTEGER
    const bi = typeof b.index === 'number' ? b.index : Number.MAX_SAFE_INTEGER
    if (ai !== bi) return ai - bi
    return (a.file ?? '').localeCompare(b.file ?? '')
  })
  return out
}

interface DerivedIntrinsics {
  flX: number
  flY: number
  cx: number
  cy: number
}

/**
 * Derive pinhole intrinsics in real pixel units.
 *
 * Precedence:
 *   1. Explicit `fx`/`fy` from the client, scaled by the recorded→actual
 *      pixel ratio when the recorded width/height differ from the JPEG.
 *   2. Vertical FOV → focal length: fl_y = h / (2·tan(fovY/2)); fl_x from
 *      the aspect ratio.
 *   3. A safe fallback of a ~55° vertical FOV.
 *
 * cx/cy default to the image centre unless the client supplied a principal
 * point (also scaled to actual pixels).
 */
export function deriveIntrinsics(
  intrinsics: NonNullable<KeyframeRecord['intrinsics']>,
  actualW: number,
  actualH: number,
): DerivedIntrinsics {
  const recW = numberOr(intrinsics.width, actualW)
  const recH = numberOr(intrinsics.height, actualH)
  const sx = recW > 0 ? actualW / recW : 1
  const sy = recH > 0 ? actualH / recH : 1

  let flX: number | null = null
  let flY: number | null = null
  if (isPositive(intrinsics.fx)) flX = intrinsics.fx! * sx
  if (isPositive(intrinsics.fy)) flY = intrinsics.fy! * sy

  if (flY === null) {
    const fovY = isPositive(intrinsics.fovYDeg) ? intrinsics.fovYDeg! : 55
    flY = actualH / (2 * Math.tan((fovY * Math.PI) / 180 / 2))
  }
  if (flX === null) {
    // Phone keyframes have square pixels (the FOV is vertical + the frame is a
    // uniform downscale), so fl_x == fl_y in focal-length pixel units.
    flX = flY
  }

  const cx = isPositive(intrinsics.cx) ? intrinsics.cx! * sx : actualW / 2
  const cy = isPositive(intrinsics.cy) ? intrinsics.cy! * sy : actualH / 2

  return { flX, flY, cx, cy }
}

/**
 * Build a row-major 4×4 camera-to-world matrix from a Companion-Scan pose.
 * The pose is already in the OpenGL/Blender convention, so the rotation
 * quaternion and translation drop straight in — no coordinate flip.
 */
export function poseToMatrix(pose: NonNullable<KeyframeRecord['pose']>): number[][] {
  const p = pose.position ?? {}
  const q = pose.rotation ?? {}
  const px = numberOr(p.x, 0)
  const py = numberOr(p.y, 0)
  const pz = numberOr(p.z, 0)

  let qx = numberOr(q.x, 0)
  let qy = numberOr(q.y, 0)
  let qz = numberOr(q.z, 0)
  let qw = numberOr(q.w, 1)
  // Normalise so a slightly-off quaternion still yields an orthonormal basis.
  const n = Math.hypot(qx, qy, qz, qw) || 1
  qx /= n
  qy /= n
  qz /= n
  qw /= n

  const xx = qx * qx, yy = qy * qy, zz = qz * qz
  const xy = qx * qy, xz = qx * qz, yz = qy * qz
  const wx = qw * qx, wy = qw * qy, wz = qw * qz

  const r00 = 1 - 2 * (yy + zz)
  const r01 = 2 * (xy - wz)
  const r02 = 2 * (xz + wy)
  const r10 = 2 * (xy + wz)
  const r11 = 1 - 2 * (xx + zz)
  const r12 = 2 * (yz - wx)
  const r20 = 2 * (xz - wy)
  const r21 = 2 * (yz + wx)
  const r22 = 1 - 2 * (xx + yy)

  return [
    [r00, r01, r02, px],
    [r10, r11, r12, py],
    [r20, r21, r22, pz],
    [0, 0, 0, 1],
  ]
}

/**
 * Per-frame pose files this builder understands, in priority order.
 *
 * COLMAP comes first deliberately: it is the CPU solver, so it is the one that
 * can actually have run on an arbitrary host, and when both exist the COLMAP
 * model is the one with a measured reprojection error behind it. Both files
 * have one shape, so this is a lookup order and not two code paths (ADR 0001);
 * only what their matrices mean differs, see `POSE_CONVERSIONS`.
 */
export const POSE_SOURCES = ['colmap.poses.json', 'lingbot-map.poses.json'] as const

type PoseSource = (typeof POSE_SOURCES)[number]

/**
 * How to read each solver's `cameraToWorld` matrix. The key is the same and the matrix is not: LingBot-Map's is a
 * camera-to-world, COLMAP's a world-to-camera. Chosen by file name, so a session solved before this was right is read
 * correctly too.
 */
const POSE_CONVERSIONS: Record<PoseSource, (matrix: unknown) => number[][] | null> = {
  'colmap.poses.json': openCvW2cToC2w,
  'lingbot-map.poses.json': openCvC2wToOpenGl,
}

/** Seed point clouds, ordered to match POSE_SOURCES so frames agree. */
export const SEED_CLOUDS = ['colmap.point-cloud.ply', 'lingbot-map.point-cloud.ply'] as const

/**
 * True when a solver's manifest says its own run came out degenerate.
 * Only an explicit `quality.degenerate: true` counts: a manifest from before the
 * verdict existed, or one that cannot be read, is not rejected on that account.
 */
async function judgedDegenerate(manifestPath: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as { quality?: { degenerate?: unknown } }
    return manifest.quality?.degenerate === true
  } catch {
    return false
  }
}

/** True when the LingBot run that wrote its cloud judged that cloud degenerate. */
export async function lingBotCloudCollapsed(sessionDir: string): Promise<boolean> {
  return await judgedDegenerate(`${sessionDir}/lingbot-map.manifest.json`)
}

/**
 * The pose files to read for this session, best first: POSE_SOURCES, with two exceptions. A COLMAP solve that judged
 * itself unusable keeps its pose file (`colmap-poses.manifest.json`, `quality.degenerate`) and comes last, so it is read
 * only when LingBot left no poses; otherwise the 3 of 120 frames it placed replace the 16 LingBot did, in this run and
 * in every later one. A collapsed LingBot run is no source at all.
 */
async function poseSourceOrder(sessionDir: string): Promise<Array<{ source: PoseSource; degenerate: boolean }>> {
  const colmap = { source: POSE_SOURCES[0], degenerate: await judgedDegenerate(`${sessionDir}/colmap-poses.manifest.json`) }
  if (await lingBotCloudCollapsed(sessionDir)) return [colmap]
  const lingbot = { source: POSE_SOURCES[1], degenerate: false }
  return colmap.degenerate ? [lingbot, colmap] : [colmap, lingbot]
}

/**
 * Read the first available pose file and return a map of keyframe file →
 * 4×4 camera-to-world matrix in the OpenGL/Blender convention that
 * `transforms.json` expects. Returns null when no provider wrote one, or
 * when every candidate carries no usable matrices (e.g. a worker's pose
 * decode failed and only capture-time poses were written).
 */
export async function readSolvedPoses(sessionDir: string): Promise<Map<string, number[][]> | null> {
  return (await readSolvedPoseFile(sessionDir))?.poses ?? null
}

/** One solver's answer: its per-frame poses, the file they came from, and the lens it fitted with them. */
export interface SolvedPoseFile {
  source: PoseSource
  /** Absent for legacy files. Null means the solver explicitly produced no seed. */
  seedSha256?: string | null
  /** Row-major 4×4 OpenGL camera-to-world, by keyframe file. */
  poses: Map<string, number[][]>
  /**
   * The file's own usable lenses, the one of most pictures first. Empty in older files.
   */
  cameras: SolvedCamera[]
  /** Validated COLMAP frame assignments. Null means an explicit association was unusable. */
  frameLenses?: ReadonlyMap<string, SolvedCamera | null>
  /** True for a COLMAP solve that judged itself unusable, which is read only when there is no other. */
  degenerate: boolean
}

/** A solver's fitted lens, in the pixels of the images it was given. */
export interface SolvedCamera {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}

/**
 * The first usable pose file in `poseSourceOrder`, and its name. A LingBot run that judged its own reconstruction
 * collapsed (`quality.degenerate`, see `lingBotCloudCollapsed`) leaves its pose file on disk; its cameras are no better
 * than the cloud the seed step and the cloud route already refuse, so that file is skipped and a session with no other
 * poses reads as having none, which is what lets `auto_poses.ts` solve them with COLMAP.
 */
export async function readSolvedPoseFile(sessionDir: string): Promise<SolvedPoseFile | null> {
  for (const { source, degenerate } of await poseSourceOrder(sessionDir)) {
    const file = await readPoseFile(sessionDir, source)
    if (file) return { source, ...file, degenerate }
  }
  return null
}

/**
 * The solver's own camera intrinsics, when the pose file carries them. For a particular picture use
 * {@link lensForFrame} with the complete pose file because two cameras may share an image size.
 *
 * COLMAP fits f, cx, cy to the actual uploaded images, which beats
 * `deriveIntrinsics`'s fallback in two ways that matter: the fallback has only
 * the capture-time vertical FOV (which on 8th Wall's `?camerafit=cover` path
 * describes a different frustum than the pixels that were uploaded), and it can
 * only ever put the principal point at dead centre.
 *
 * Read from the file `readSolvedPoses` takes the poses from, so the lens always
 * comes from the same solver as the poses it is paired with — mixing them would
 * describe one solver's cameras with another's lens. Empty when that file
 * carries no camera block, which is the normal case for a session solved
 * before its solver wrote one.
 */
export async function readSolvedCameras(sessionDir: string): Promise<SolvedCamera[]> {
  return (await readSolvedPoseFile(sessionDir))?.cameras ?? []
}

/** A lens of a pose file, or null when it is not one a lens could have. */
function parseSolvedCamera(value: unknown): SolvedCamera | null {
  if (!value || typeof value !== 'object') return null
  const c = value as Record<string, unknown>
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
  const fx = num(c['fx']), fy = num(c['fy']), width = num(c['width']), height = num(c['height'])
  // cx/cy may legitimately sit anywhere inside the frame, so they are only
  // required to be finite — not positive-nonzero like a focal length.
  const cx = typeof c['cx'] === 'number' && Number.isFinite(c['cx']) ? c['cx'] : null
  const cy = typeof c['cy'] === 'number' && Number.isFinite(c['cy']) ? c['cy'] : null
  if (fx === null || fy === null || cx === null || cy === null || width === null || height === null ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null
  return { fx, fy, cx, cy, width, height }
}

/** Whether a picture has the shape a lens was solved on, give or take the pixel a downscale rounds to. */
function sameShape(lens: SolvedCamera, w: number, h: number): boolean {
  return Math.abs(w * lens.height - h * lens.width) <= lens.width + lens.height
}

/**
 * Legacy files without assignments can identify a lens only by a unique size or, after a resize, a unique shape.
 */
export function lensForPicture(cameras: readonly SolvedCamera[], w: number, h: number): SolvedCamera | null {
  const exact = cameras.filter((lens) => lens.width === w && lens.height === h)
  const matches = exact.length ? exact : cameras.filter((lens) => sameShape(lens, w, h))
  return matches.length === 1 ? matches[0]! : null
}

/** Never substitute a different camera for an invalid assignment or an incompatible JPEG. */
export function lensForFrame(solved: SolvedPoseFile, file: string, w: number, h: number): SolvedCamera | null {
  if (!solved.frameLenses) return lensForPicture(solved.cameras, w, h)
  const assigned = solved.frameLenses.get(file)
  return assigned && sameShape(assigned, w, h) ? assigned : null
}

/**
 * The solver's lens for one `w` x `h` picture, or null to go by the one recorded with it.
 *
 * A lens describes the camera rather than any single frame, so it applies whether the frame's pose came from capture or
 * from the solver, but only to a picture of the shape it was solved on: one taken with the phone turned keeps its own.
 * COLMAP fitted its lens to these very pictures, which beats the recorded field of view, unless the solve judged itself
 * unusable: then the lens goes with that solve's own poses and no others. LingBot-Map's is a network's estimate, better
 * than the default a photo or video upload would get and no better than what a device recorded.
 */
function solverLens(
  solved: SolvedPoseFile | null,
  rec: KeyframeRecord,
  posedBySolver: boolean,
  w: number,
  h: number,
): SolvedCamera | null {
  const lens = solved && rec.file && lensForFrame(solved, rec.file, w, h)
  if (!lens) return null
  if (solved.source === 'colmap.poses.json') return posedBySolver || !solved.degenerate ? lens : null
  const { fx, fy, fovYDeg } = rec.intrinsics ?? {}
  return [fx, fy, fovYDeg].some(isPositive) ? null : lens
}

/** LingBot-Map's own poses, whichever other solver has run: for work on LingBot's own cloud. */
export async function readLingbotPoses(sessionDir: string): Promise<Map<string, number[][]> | null> {
  return (await readPoseFile(sessionDir, 'lingbot-map.poses.json'))?.poses ?? null
}

/** One solver's file: its poses, each matrix converted as that solver means it, and its lens. Null when it poses no frame. */
async function readPoseFile(sessionDir: string, source: PoseSource): Promise<Pick<SolvedPoseFile, 'poses' | 'cameras' | 'frameLenses' | 'seedSha256'> | null> {
  let raw: string
  try {
    raw = await fs.readFile(`${sessionDir}/${source}`, 'utf8')
  } catch {
    return null
  }
  let parsed: { seedSha256?: unknown; camera?: unknown; otherCameras?: unknown; frames?: Array<{ file?: string; cameraToWorld?: unknown; cameraIndex?: unknown }> }
  try {
    parsed = JSON.parse(raw) as typeof parsed
  } catch {
    return null
  }
  if (!Array.isArray(parsed?.frames)) return null
  // Resolve indices before compacting the catalogue. A bad middle entry cannot
  // move another camera into its slot. Only the COLMAP schema defines this field.
  const others: unknown[] = Array.isArray(parsed.otherCameras) ? parsed.otherCameras : []
  const slots = [parsed.camera, ...others].map(parseSolvedCamera)
  // Under an indexed schema a missing reference is unknown, even if the
  // remaining catalogue contains a plausible lens for the image dimensions.
  const indexed = source === 'colmap.poses.json' && parsed.frames.some(f => f && Object.hasOwn(f, 'cameraIndex'))
  const frameLenses = new Map<string, SolvedCamera | null>()
  const poses = new Map<string, number[][]>()
  const seen = new Set<string>()
  for (const frame of parsed.frames) {
    if (typeof frame?.file !== 'string') continue
    // A duplicated file loses both assignments. Independent views in an older
    // catalog remain usable, and a third copy cannot restore the ambiguous pose.
    if (seen.has(frame.file)) {
      poses.delete(frame.file)
      if (indexed) frameLenses.set(frame.file, null)
      continue
    }
    seen.add(frame.file)
    const c2w = POSE_CONVERSIONS[source](frame.cameraToWorld)
    if (!c2w) continue
    if (indexed) {
      const i = frame.cameraIndex
      const valid = typeof i === 'number' && Number.isSafeInteger(i) && i >= 0 && i < slots.length
      frameLenses.set(frame.file, valid ? slots[i]! : null)
    }
    poses.set(frame.file, c2w)
  }
  if (poses.size === 0) return null
  const seedSha256 = parsed.seedSha256
  if (seedSha256 != null && (typeof seedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(seedSha256))) return null
  return { poses, ...(seedSha256 !== undefined ? { seedSha256 } : {}), cameras: slots.filter((lens) => lens !== null), ...(indexed ? { frameLenses } : {}) }
}

/**
 * Convert a LingBot-Map `cameraToWorld` entry into the row-major
 * 4×4 OpenGL/Blender camera-to-world matrix Nerfstudio/Brush expect.
 *
 * The key is true of this solver. scripts/lingbot_map_worker.py stores the
 * output of LingBot's `pose_encoding_to_extri_intri` unmodified, and that is a
 * camera-to-world in OpenCV axes (x-right, y-down, z-forward):
 * p_world = R·p_camera + t, with t the camera's centre. Its own demo.py says so
 * in code, by inverting that output once to get a world-to-camera. Its docstring
 * called it "camera from world" until commit b9dd1b1de5 (2026-10-14) corrected
 * the wording. This reader had gone by the docstring and inverted a matrix that
 * was already the right way round, which misplaced every camera but the first
 * (the one LingBot puts at its origin).
 *
 * So only the camera axes change, OpenCV → OpenGL: negate the Y and Z basis
 * columns. The world frame stays that of lingbot-map.point-cloud.ply, so NO
 * world-axis flip.
 *
 * Accepts nested 3×4 / 4×4 rows or a flat row-major 12/16 array; returns null
 * for anything else.
 */
export function openCvC2wToOpenGl(matrix: unknown): number[][] | null {
  const m = normaliseMatrixRows(matrix)
  if (!m) return null
  return [...m.map((row) => [row[0], -row[1], -row[2], row[3]]), [0, 0, 0, 1]]
}

/**
 * Convert a COLMAP `cameraToWorld` entry into the same matrix.
 *
 * For this solver the key is a misnomer: COLMAP holds each image's pose as a
 * WORLD-TO-CAMERA [R|t] in OpenCV axes, and `buildPosesJson`
 * (server/colmap/colmap_model.ts) writes it as it is.
 *
 * So the conversion here is:
 *   1. invert the OpenCV w2c:      c2w_cv = [Rᵀ | -Rᵀ·t]
 *   2. OpenCV → OpenGL camera axes: negate the Y and Z basis columns
 *      (c2w_gl = c2w_cv · diag(1, -1, -1, 1)) — same world frame as the
 *      colmap.point-cloud.ply seed cloud, so NO world-axis flip.
 *
 * Accepts nested 3×4 / 4×4 rows or a flat row-major 12/16 array; returns null
 * for anything else.
 */
export function openCvW2cToC2w(matrix: unknown): number[][] | null {
  const m = normaliseMatrixRows(matrix)
  if (!m) return null
  // Transpose of the rotation block = its inverse (orthonormal).
  const rt: number[][] = [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ]
  const t = [m[0][3], m[1][3], m[2][3]]
  const c = [
    -(rt[0][0] * t[0] + rt[0][1] * t[1] + rt[0][2] * t[2]),
    -(rt[1][0] * t[0] + rt[1][1] * t[1] + rt[1][2] * t[2]),
    -(rt[2][0] * t[0] + rt[2][1] * t[1] + rt[2][2] * t[2]),
  ]
  if (!c.every(Number.isFinite)) return null
  return [
    [rt[0][0], -rt[0][1], -rt[0][2], c[0]],
    [rt[1][0], -rt[1][1], -rt[1][2], c[1]],
    [rt[2][0], -rt[2][1], -rt[2][2], c[2]],
    [0, 0, 0, 1],
  ]
}

/** A pose is a rigid [R | t] transform. A packed rotation followed by a centre
 * is also 12 numbers, but cannot be interpreted as interleaved matrix rows. */
function normaliseMatrixRows(matrix: unknown): number[][] | null {
  if (!Array.isArray(matrix)) return null
  const rows: number[][] = []
  if (matrix.length === 12 || matrix.length === 16) {
    for (let i = 0; i < matrix.length; i += 4) rows.push(matrix.slice(i, i + 4))
  } else if (matrix.length === 3 || matrix.length === 4) {
    for (const row of matrix) {
      if (!Array.isArray(row) || row.length !== 4) return null
      rows.push(row)
    }
  } else return null
  for (const row of rows) for (const v of row) if (!Number.isFinite(v)) return null
  if (rows[3] && !rows[3].every((v, i) => v === (i === 3 ? 1 : 0))) return null

  const [a, b, c] = rows
  // Allow float32 rounding. Unit, orthogonal first rows and their right-handed
  // cross product rule out scale, shear, degenerate rotations and reflections.
  const eps = 1e-3
  if (Math.abs(Math.hypot(a[0], a[1], a[2]) - 1) > eps ||
      Math.abs(Math.hypot(b[0], b[1], b[2]) - 1) > eps ||
      Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) > eps ||
      Math.abs(a[1]*b[2] - a[2]*b[1] - c[0]) > eps ||
      Math.abs(a[2]*b[0] - a[0]*b[2] - c[1]) > eps ||
      Math.abs(a[0]*b[1] - a[1]*b[0] - c[2]) > eps) return null
  return [a, b, c]
}

/**
 * Extract (width, height) from a JPEG by scanning for the first Start-Of-Frame
 * marker. Returns null when the bytes are not a recognisable baseline/progressive
 * JPEG. Pure — no decoding, just header walking.
 */
export function readJpegDimensions(bytes: Uint8Array): { w: number; h: number } | null {
  // SOI
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    // Every marker starts with 0xFF; skip fill bytes.
    if (bytes[i] !== 0xff) {
      i++
      continue
    }
    let marker = bytes[i + 1]
    // Skip padding 0xFF runs.
    while (marker === 0xff && i + 1 < bytes.length) {
      i++
      marker = bytes[i + 1]
    }
    i += 2
    // Standalone markers (no length): RSTn (D0-D7), SOI(D8), EOI(D9), TEM(01).
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    if (i + 1 >= bytes.length) break
    const segLen = (bytes[i] << 8) | bytes[i + 1]
    if (segLen < 2) return null
    // SOF markers: C0-CF except C4 (DHT), C8 (JPG), CC (DAC).
    const isSOF = marker >= 0xc0 && marker <= 0xcf &&
      marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSOF) {
      // segment: [len(2)][precision(1)][height(2)][width(2)]…
      if (i + 6 >= bytes.length) return null
      const h = (bytes[i + 3] << 8) | bytes[i + 4]
      const w = (bytes[i + 5] << 8) | bytes[i + 6]
      if (w > 0 && h > 0) return { w, h }
      return null
    }
    i += segLen
  }
  return null
}

async function materialiseImage(
  srcPath: string,
  destPath: string,
  bytes: Uint8Array,
  mode: 'symlink' | 'copy',
): Promise<void> {
  // Idempotent: remove a stale dest first so re-runs don't fail on EEXIST.
  try {
    await fs.rm(destPath)
  } catch {
    // not present
  }
  if (mode === 'symlink') {
    try {
      await fs.symlink(srcPath, destPath)
      // Verify the link RESOLVES, not just that symlink() succeeded. Creating a
      // dangling link is not an error on any POSIX filesystem, so this is the
      // only way to tell a usable dataset from one Brush will reject as "no
      // usable training views" — the exact failure a relative `srcPath` caused
      // (see buildBrushDataset). `resolve()` above makes that unreachable now;
      // this stat is what keeps ANY future dangling-target bug from reaching
      // the trainer, at the cost of one stat per frame. We already hold the
      // bytes, so the fallback copy costs nothing extra to reach.
      await fs.stat(destPath)
      return
    } catch {
      // fall through to copy (cross-device, no symlink perms, dangling target)
      try {
        await fs.rm(destPath)
      } catch {
        // never created
      }
    }
  }
  await fs.writeFile(destPath, bytes)
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}
