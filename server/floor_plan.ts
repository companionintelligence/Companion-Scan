/**
 * Floor-plan worker driver: a 2D plan (walls, a room outline, area) from a scan's LingBot-Map point cloud.
 *
 * Ported from PR #273, which wrote it against the old root layout. Shaped like splat_detect.ts and splat_finish.ts:
 * the TS side stays thin. It finds the session's `lingbot-map.point-cloud.ply`, spawns scripts/floor_plan_worker.py
 * (stdlib + numpy: wall-band occupancy grid → seeded-RANSAC wall segments → room and surface checks) into a
 * temp dir, lands the plan JSON and SVG next to the scan, with the DXF where the worker writes one, and writes the
 * `<base>.floor-plan.manifest.json` the world-job coordinator reports from.
 *
 * The driver never hard-crashes the server:
 *   - no point cloud, a cloud its own LingBot run judged degenerate, an interpreter that is not found, a missing
 *     worker script, or an interpreter without numpy (the worker's exit 3) is a `skipped` result with a remediation,
 *   - a worker crash, a run its deadline or its job stopped, or a run that wrote no readable plan is an `error`.
 *
 * The DXF is optional. A worker that exits 0 without writing it, and a copy of the worker from before it (as
 * FLOORPLAN_WORKER may name), which refuses `--out-dxf` (`rejectsOutDxf`) and is run again without it, give an `ok`
 * plan with no `dxfPath` and the reason in `dxfSkippedReason`.
 *
 * The interpreter is LingBot-Map's, `LINGBOT_MAP_PYTHON`, resolved through the table GET /capabilities reports
 * (server/exec_probe.ts). The cloud this reads exists only where that interpreter ran, and it has numpy, so a second
 * variable naming an interpreter would be a second name for the same thing (ADR 0001). The PR's own default was the
 * LingBot-Map venv.
 *
 * Frame and units: a LingBot-Map cloud is in LingBot's own frame, neither metric (lingbot_map.ts measures it "in the
 * worker's own units") nor gravity-aligned (docs/pipelines/lingbot-map.md, Limitations). The worker's thresholds are in
 * metres and the surface check needs the up axis, so the driver first fits the cloud to the capture's own AR camera
 * poses (`fitCloudToSession`): the same keyframes, posed once by LingBot-Map and once by the AR runtime, paired by
 * file name as splat-align pairs them. The rotation comes from the cameras' orientations, which a capture walked in a
 * straight line (a hallway) still fixes; the scale and offset come from their centres. The worker gets that similarity
 * as `--transform`, with `--up-axis y` (an AR session's frame is Y-up) and `--units`, from the scan's `scaleKind`:
 * metres for a metric runtime, approximate metres for an estimated one, the session's own units otherwise. A calibration
 * is what stamps `scaleKind` on a scan, so a scan with no calibration has none. Its keyframes say instead which unit each
 * pose was in, and the weakest of them decides (`keyframesScaleKind`, `floorPlanScaleKind`): metres when WebXR, ARCore or
 * ARKit posed every one, approximate metres when 8th Wall did in absolute scale with its estimate in, and the session's own
 * units for anything less. A scan with no AR poses (a photo or video ingest), or poses the cloud does not fit, is a skip
 * that says so: nothing else sets the plan's scale or which way is up, and a plan drawn on a guess is wrong without saying so.
 *
 * Openings and room name: once the plan is read back, server/floor_plan_openings.ts derives doors and windows from the
 * session's panoptic segments and a room name from positioned objects. When there is something to add, it goes into the
 * plan JSON and the worker draws that JSON again (`--from-plan`), so the SVG and DXF have one writer. When there is
 * nothing, the files are what the worker wrote and the manifest says why. A redraw that fails (an older worker copy)
 * keeps the first drawings and says so; it does not fail the run.
 *
 * Worker contract (scripts/floor_plan_worker.py):
 *   floor_plan_worker.py --ply <cloud> --out-json <p> --out-svg <p> [--out-dxf <p>] [--min-wall-m 0.5]
 *                        [--transform <16 numbers> --up-axis y --units m|m-estimated|session]
 *   floor_plan_worker.py --from-plan <plan json> --out-svg <p> [--out-dxf <p>]
 *   exit 0 plan written · 2 bad input · 3 numpy missing. Deterministic, CPU only. It writes no manifest.
 *
 * A second way to draw the plan needs no cloud and no worker: `floorPlanFromScenePlanes`, from the planes the AR runtime
 * reported (WebXR plane-detection and Space Setup on Quest, ARCore planes, Meta OpenXR planes in the Unity app), which
 * the upload sidecar carries as `sceneGraph` (SceneGraphSummary in src/world/types.ts). The room is the floor plane's
 * outline, a wall is the extent of a wall plane along the floor, doors and windows are their own planes, and every
 * object of the scan is put on the plan at its position, with its box's footprint when it has one. It writes the same
 * three files, `tool: 'scene-planes'`, in metres and in the scan frame: plan (u, v) = (x, −z), the worker's axes.
 * `_runFloorPlanJob` (server/main.ts) takes this way when the sidecar has a wall plane (`scenePlanHasWall`). A floor plane
 * with no wall is the patch the phone tracked and not the room, so it is drawn only for a scan with no cloud.
 */
import { xrSyncStatus } from './world/xr_sync.ts'
import { markedPhoneSegment, stalePhoneSync } from './world/phone_sync.ts'
import { readSyncAnchor, type SyncAnchor } from '../src/shared/room-sync.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { distance, edges, inside, pointSegmentDistance, validOutline, type Point } from './agent_mcp/spatial_geometry.ts'

import type {
  FloorPlanAlignment, FloorPlanFile, FloorPlanManifest, FloorPlanObject, FloorPlanOpening, FloorPlanRoom, FloorPlanUnits,
  FloorPlanWall, ObjectBox, Quat, ScanManifest, SceneSource, Vec3,
} from '../src/world/types.ts'
import { fitWallExtents } from './mesh_wall_extent.ts'
import { questRoomMesh, type QuestRoomMesh } from './quest_room.ts'
import { renderFloorPlanSvg } from './floor_plan_svg.ts'
import { readObjectBox, readQuat, readSidecarDetections, readVec3, type SidecarDetection } from './world/sidecar_detections.ts'
import { asScaleMode, type ScaleKind, scaleKindOfMode, scaleKindOfScan } from '../src/world/scale-mode.ts'

export { scaleKindOfScan }
import { displayPathOf, locateTool, runnerToolLookup, toolSkip } from './exec_probe.ts'
import { ESTIMATES_NOTE, type PlanEstimates, planTextWithEstimates, readPlanEstimates } from './floor_plan_openings.ts'
import { makeTempDir, replaceFile } from './fs_util.ts'
import { REPO_ROOT } from './repo-root.ts'
import {
  budgetFromEnv,
  finishRun,
  isValidSessionDir,
  KILL_GRACE_MS,
  numFromEnv,
  runWithDeadline,
  writeRunnerManifest,
} from './run_with_deadline.ts'
import { REPO_WORKER } from './subprocess.ts'
import {
  type KeyframeRecord,
  lingBotCloudCollapsed,
  poseToMatrix,
  readKeyframes,
  readLingbotPoses,
  recordHasPose,
} from './splat/splat_train_dataset.ts'
import {
  DEFAULT_MAX_RESIDUAL_M,
  DEFAULT_MIN_CORRESPONDENCES,
  det3,
  matMul3,
  similarityToRowMajor,
  svd3,
  transpose3,
} from './splat/splat_align.ts'
export type { FloorPlanAlignment, FloorPlanManifest, FloorPlanUnits }

/** The worker this checkout ships. FLOORPLAN_WORKER overrides it, as LINGBOT_MAP_SCRIPT does LingBot-Map's. */
export const DEFAULT_FLOORPLAN_WORKER = fileURLToPath(new URL('scripts/floor_plan_worker.py', REPO_ROOT))

/** The input the worker reads: the session's LingBot-Map reconstruction. */
export const FLOOR_PLAN_INPUT = 'lingbot-map.point-cloud.ply'

/** The worker's exit code for "numpy is not installed for this interpreter". A skip, not a failure. */
export const WORKER_EXIT_NO_NUMPY = 3

/** What fixes a worker that ran without numpy. */
export const NO_NUMPY_REMEDIATION =
  'Install numpy for the interpreter LINGBOT_MAP_PYTHON names (`python3 -m pip install numpy`), ' +
  'or point LINGBOT_MAP_PYTHON at the LingBot-Map venv, which has it.'

/** One worker run. A room-sized cloud takes seconds; the budget only stops a wedged run. Untuned. */
const DEFAULT_FLOORPLAN_TIMEOUT_MS = 10 * 60 * 1000

/**
 * RMS angle, in degrees, above which the LingBot-Map cameras are taken not to be the AR cameras turned as one. A
 * sanity line between "the same cameras" and "something upstream is wrong" (a mis-paired frame set, a reconstruction
 * that failed quietly), like splat-align's residual line; not a measured quality bar (ADR 0005 rule 5).
 */
export const MAX_ORIENTATION_RESIDUAL_DEG = 10

/** What fixes a capture the floor plan cannot be fitted to. */
export const NO_AR_POSES_REMEDIATION =
  'Capture the room with the AR scanner: the floor plan takes its scale and which way is up from the AR poses its ' +
  'keyframes carry, and a photo or video ingest has none.'
const REFIT_REMEDIATION =
  'Run lingbot-map-reconstruct on this scan again. If it repeats, the AR tracking or the reconstruction is off for ' +
  'this capture: re-scan the room.'

/**
 * Whether a scan carries no calibration, from its sidecar (`<base>.json`): it names no tier in the flat summary
 * (`calibrationMethod`) and holds no `calibration` record. The scanner writes `null` in both for a scan it never calibrated
 * (src/export/gltf.ts), and an older sidecar has neither key.
 *
 * The record is read as well as the summary because the `splat-align` job replaces the record and leaves the summary as it
 * was (`withReplacedCalibration`, server/calibration_fields.ts). An uncalibrated scan it sized from measured distances
 * has a `'known-distance'` record under a summary that still says none. The `ScanManifest` does not show that record, so
 * the sidecar is the place to ask. Anything there that is not `null` counts as a calibration: a value this does not
 * recognise is not taken to mean there is none.
 */
export function isUncalibratedScan(sidecar: Record<string, unknown>): boolean {
  return sidecar['calibrationMethod'] == null && sidecar['calibration'] == null
}

/** How much each kind claims, weakest first, so the weakest of a capture's frames can be found. */
const KIND_STRENGTH: Record<ScaleKind, number> = { arbitrary: 0, 'estimated-metric': 1, metric: 2 }

/**
 * What one unit of a capture's AR session is worth, from the runtime that posed its keyframes. It is the kind of the scale
 * mode each keyframe with an AR pose carries (`scaleMode`, stamped per frame by src/capture/keyframes.ts), and the weakest
 * of them when they differ:
 *   - `'metric'` when a runtime whose unit is the metre by contract posed every frame: WebXR (`'webxr-metric'`), or ARCore
 *     or ARKit behind the native plugin (`'native-metric'`);
 *   - `'estimated-metric'` when the weakest frame is 8th Wall's in absolute scale with its estimate in (`'absolute-ready'`).
 *     The plan is then drawn in approximate metres, as a calibrated scan in that mode is;
 *   - `'arbitrary'` when any frame is in 8th Wall's own unit: responsive scale, absolute scale before the estimate is in,
 *     or absolute scale the engine did not take. One such frame is enough, as one point measured before the estimate is
 *     for a calibration (`stampScale`'s `since`): the unit a session started in need not be the one it ended in, and a
 *     native session handed over to 8th Wall partway ends in the engine's.
 * Undefined, no unit at all, for a posed frame with no mode (a capture from before the stamp, or from a client that sends
 * none: the Quest app), a stored value that is not a mode, and a capture with no posed frame.
 *
 * Only the posed frames are read: a record with no AR pose gives the plan nothing to fit, so its unit says nothing of it.
 */
export function keyframesScaleKind(records: KeyframeRecord[]): ScaleKind | undefined {
  let weakest: ScaleKind | undefined
  for (const rec of records) {
    if (!recordHasPose(rec)) continue
    const mode = asScaleMode(rec.scaleMode)
    if (mode === undefined) return undefined
    const kind = scaleKindOfMode(mode)
    if (weakest === undefined || KIND_STRENGTH[kind] < KIND_STRENGTH[weakest]) weakest = kind
  }
  return weakest
}

/**
 * The unit a scan's plan is drawn in, as a `ScaleKind`. The calibration's (`scaleKind`, from `scaleKindOfScan`) whenever the
 * scan has one: a calibration is never overridden, and a calibration that recorded no unit (a `'known-distance'` record,
 * which `stampScale` never stamps, or a record from before units were recorded) leaves the plan in session units, as it
 * always has. Only for a scan with no calibration (`uncalibrated`, from `isUncalibratedScan`) is the unit taken from the
 * runtime that posed the keyframes (`keyframesScaleKind`).
 */
export function floorPlanScaleKind(
  scan: { scaleKind?: ScaleKind; uncalibrated?: boolean },
  records: KeyframeRecord[],
): ScaleKind | undefined {
  if (scan.scaleKind !== undefined || scan.uncalibrated !== true) return scan.scaleKind
  return keyframesScaleKind(records)
}

/** The units the plan is drawn in, from what one unit of the scan's AR session is worth. */
export function floorPlanUnitsFor(scaleKind: ScaleKind | undefined): Exclude<FloorPlanUnits, 'cloud'> {
  if (scaleKind === 'metric') return 'm'
  if (scaleKind === 'estimated-metric') return 'm-estimated'
  return 'session'
}

export type CloudFit =
  | { ok: true; alignment: FloorPlanAlignment & { transform: number[] } }
  | { ok: false; reason: string; remediation: string }

/**
 * The similarity that carries the LingBot-Map cloud into the capture's AR session frame, from the keyframes both
 * posed: `lingbot` (file → camera-to-world, OpenGL axes, as `readLingbotPoses` returns it) against the AR poses in
 * `records` (keyframes.jsonl; `poseToMatrix` gives the same axes, so no flip is needed between the two).
 *
 *   - rotation R: the rotation nearest Σ R_ar·R_lbᵀ (an SVD projection). From orientations, not centres, so a capture
 *     walked in a straight line, which leaves a centres-only fit free to roll about that line, still fixes it.
 *   - scale s and offset t: least squares on the camera centres with R held: s = Σ d_ar·R·d_lb / Σ |R·d_lb|²,
 *     t = μ_ar − s·R·μ_lb.
 *
 * Refused, with the reason: fewer than four keyframes posed by both (four is splat-align's minimum), cameras that did
 * not move (no scale), orientations that disagree by more than MAX_ORIENTATION_RESIDUAL_DEG RMS, or centres that miss
 * by more than splat-align's DEFAULT_MAX_RESIDUAL_M RMS after the fit, in the session's units.
 */
export function fitCloudToSession(lingbot: Map<string, number[][]> | null, records: KeyframeRecord[]): CloudFit {
  const ar = new Map<string, number[][]>()
  for (const rec of records) {
    if (typeof rec.file !== 'string' || !rec.file || !recordHasPose(rec)) continue
    const m = poseToMatrix(rec.pose ?? {})
    if (m.every((row) => row.every(Number.isFinite))) ar.set(rec.file, m)
  }
  if (ar.size === 0) {
    return { ok: false, reason: 'no AR poses: the capture\'s keyframes carry none', remediation: NO_AR_POSES_REMEDIATION }
  }
  const files = [...(lingbot?.keys() ?? [])].filter((f) => ar.has(f)).sort()
  if (files.length < DEFAULT_MIN_CORRESPONDENCES) {
    return {
      ok: false,
      reason: `only ${files.length} keyframes have both an AR pose and a LingBot-Map pose (${DEFAULT_MIN_CORRESPONDENCES} needed)`,
      remediation: REFIT_REMEDIATION,
    }
  }
  const rot = (m: number[][]) => [m[0]!.slice(0, 3), m[1]!.slice(0, 3), m[2]!.slice(0, 3)]
  const centre = (m: number[][]): number[] => [m[0]![3]!, m[1]![3]!, m[2]![3]!]

  // Rotation: the nearest proper rotation to Σ R_ar·R_lbᵀ.
  const sum = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (const f of files) {
    const p = matMul3(rot(ar.get(f)!), transpose3(rot(lingbot!.get(f)!)))
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) sum[i]![j]! += p[i]![j]!
  }
  const { u, v } = svd3(sum)
  const flip = det3(u) * det3(v) < 0 ? -1 : 1
  const r = matMul3(matMul3(u, [[1, 0, 0], [0, 1, 0], [0, 0, flip]]), transpose3(v))

  let angleSq = 0
  for (const f of files) {
    const e = matMul3(transpose3(matMul3(r, rot(lingbot!.get(f)!))), rot(ar.get(f)!))
    const cos = Math.min(1, Math.max(-1, (e[0]![0]! + e[1]![1]! + e[2]![2]! - 1) / 2))
    angleSq += Math.acos(cos) ** 2
  }
  const orientationResidualDeg = Math.sqrt(angleSq / files.length) * 180 / Math.PI
  if (!(orientationResidualDeg <= MAX_ORIENTATION_RESIDUAL_DEG)) {
    return {
      ok: false,
      reason: `the LingBot-Map cameras do not turn with the AR ones: ${orientationResidualDeg.toFixed(1)}° RMS apart ` +
        `(limit ${MAX_ORIENTATION_RESIDUAL_DEG}°)`,
      remediation: REFIT_REMEDIATION,
    }
  }

  // Scale and offset, from the centres with R held.
  const mean = (pts: number[][]) => [0, 1, 2].map((k) => pts.reduce((acc, p) => acc + p[k]!, 0) / pts.length)
  const cAr = files.map((f) => centre(ar.get(f)!))
  const cLb = files.map((f) => centre(lingbot!.get(f)!))
  const muAr = mean(cAr)
  const muLb = mean(cLb)
  let cross = 0
  let lbSq = 0
  let arSq = 0
  for (let k = 0; k < files.length; k++) {
    const dAr = [0, 1, 2].map((i) => cAr[k]![i]! - muAr[i]!)
    const dLbRaw = [0, 1, 2].map((i) => cLb[k]![i]! - muLb[i]!)
    const dLb = [0, 1, 2].map((i) => r[i]![0]! * dLbRaw[0]! + r[i]![1]! * dLbRaw[1]! + r[i]![2]! * dLbRaw[2]!)
    cross += dAr[0]! * dLb[0]! + dAr[1]! * dLb[1]! + dAr[2]! * dLb[2]!
    lbSq += dLb[0]! ** 2 + dLb[1]! ** 2 + dLb[2]! ** 2
    arSq += dAr[0]! ** 2 + dAr[1]! ** 2 + dAr[2]! ** 2
  }
  // A path with no extent on either side leaves the scale 0/0: the camera turned on the spot.
  const scale = lbSq > 1e-18 && arSq > 1e-18 ? cross / lbSq : Number.NaN
  if (!(scale > 0) || !Number.isFinite(scale)) {
    return {
      ok: false,
      reason: 'the camera did not move between keyframes, so the reconstruction\'s scale cannot be read from them',
      remediation: 'Walk the room while scanning, rather than turning on the spot, then reconstruct it again.',
    }
  }
  const rMuLb = [0, 1, 2].map((i) => r[i]![0]! * muLb[0]! + r[i]![1]! * muLb[1]! + r[i]![2]! * muLb[2]!)
  const translation = [0, 1, 2].map((i) => muAr[i]! - scale * rMuLb[i]!) as [number, number, number]

  let missSq = 0
  for (let k = 0; k < files.length; k++) {
    for (let i = 0; i < 3; i++) {
      const fitted = scale * (r[i]![0]! * cLb[k]![0]! + r[i]![1]! * cLb[k]![1]! + r[i]![2]! * cLb[k]![2]!) + translation[i]!
      missSq += (cAr[k]![i]! - fitted) ** 2
    }
  }
  const residual = Math.sqrt(missSq / files.length)
  if (!(residual <= DEFAULT_MAX_RESIDUAL_M)) {
    return {
      ok: false,
      reason: `the LingBot-Map camera path does not match the AR one: ${residual.toFixed(3)} RMS apart after the fit ` +
        `(limit ${DEFAULT_MAX_RESIDUAL_M}, in the session's units)`,
      remediation: REFIT_REMEDIATION,
    }
  }
  return {
    ok: true,
    alignment: {
      transform: similarityToRowMajor({ rotation: r, translation, scale }),
      scale,
      pairedFrames: files.length,
      residual,
      orientationResidualDeg,
    },
  }
}

type SpawnResult = { code: number; stderr: string; timeoutReason?: string | null }

export interface FloorPlanRunOptions {
  /** Absolute path to the session dir (holds lingbot-map.point-cloud.ply). Absent for a scan with no session. */
  sessionDir?: string
  /** Where the plan JSON should land (<SCANS>/<base>.floor-plan.json). */
  outputJsonPath: string
  /** Where the plan SVG should land (<SCANS>/<base>.floor-plan.svg). */
  outputSvgPath: string
  /** Where the plan DXF should land (<SCANS>/<base>.floor-plan.dxf; defaults next to outputSvgPath). */
  outputDxfPath?: string
  /** Path where the floor-plan manifest is written (defaults next to outputJsonPath). */
  manifestPath?: string
  /** Interpreter. Falls back to LINGBOT_MAP_PYTHON, then python3 on PATH (the shared table's row). */
  python?: string
  /** Worker script. Falls back to env FLOORPLAN_WORKER, then scripts/floor_plan_worker.py. */
  workerPath?: string
  /** Shortest wall segment kept, in the cloud's units. Env FLOORPLAN_MIN_WALL_M, then 0.5. */
  minWallM?: number
  /**
   * What one unit of the scan's AR session is worth, as its calibration recorded it (`scaleKindOfScan`): the scan's
   * `scaleKind`, or `scaleKindOfMode` of its `scaleMode`. Absent for a scan with no calibration, and for one whose
   * calibration recorded no unit; either reads as the session's own units unless `uncalibrated` says otherwise.
   */
  scaleKind?: ScaleKind
  /**
   * True for a scan that carries no calibration (`isUncalibratedScan`). Then, and only then, the unit comes from the
   * runtime that posed the keyframes when `scaleKind` is absent (`floorPlanScaleKind`). Absent or false: `scaleKind` alone.
   */
  uncalibrated?: boolean
  /** The scan's metadata sidecar (`<base>.json`): its detections' positions can suggest a room name. */
  scanMetaPath?: string
  /** panoptic-lift's sidecar (`<base>.panoptic.detections.json`), read for the same. */
  panopticDetectionsPath?: string
  /** For testing: skip the real spawn and treat this as the worker run. */
  _spawn?: (bin: string, args: string[], env: Record<string, string>) => Promise<SpawnResult>
  /** Provenance forwarded into the manifest. */
  provenance?: { sessionId?: string; scanId?: string }
  /**
   * Stops the run when it fires: the job pump passes its job's signal, so a job it has given up on does not leave its
   * child running (F-27).
   */
  signal?: AbortSignal
}

export type FloorPlanStatus = FloorPlanManifest['status']

export interface FloorPlanResult {
  status: FloorPlanStatus
  manifest: FloorPlanManifest
  /** Absolute path of the landed plan JSON when status is 'ok'. */
  planJsonPath?: string
  /** Absolute path of the landed plan SVG when status is 'ok'. */
  planSvgPath?: string
  /** Absolute path of the landed plan DXF when status is 'ok' and the worker wrote one. */
  planDxfPath?: string
  areaM2?: number
  wallCount?: number
  /** stderr from the worker, surfaced on failure. */
  log: string
  /** Subprocess exit code (or a synthetic code on skip/pre-spawn failure). */
  exitCode: number
}

/** The headline numbers of a plan file. */
export interface FloorPlanSummary {
  areaM2?: number
  wallCount: number
  roomCount: number
  ceilingHeightM?: number
  missingCoverage?: FloorPlanManifest['missingCoverage']
  disclaimer?: string
}

/** The worker script and the shortest wall kept: an explicit option, else the environment, else the default. */
export function resolveParams(opts: Pick<FloorPlanRunOptions, 'workerPath' | 'minWallM'>) {
  const workerPath = opts.workerPath ?? process.env.FLOORPLAN_WORKER ?? DEFAULT_FLOORPLAN_WORKER
  const minWallM = opts.minWallM !== undefined && Number.isFinite(opts.minWallM) && opts.minWallM >= 0
    ? opts.minWallM
    : numFromEnv('FLOORPLAN_MIN_WALL_M', 0.5)
  return { workerPath, minWallM }
}

/**
 * The floor_plan_worker.py arguments, in a stable order. With a `transform` (the row-major 4x4 `fitCloudToSession`
 * found), the worker moves the cloud into the AR session's frame, takes Y as up, and labels in `units`.
 */
export function buildFloorPlanArgs(
  workerPath: string,
  plyPath: string,
  outJsonPath: string,
  outSvgPath: string,
  params: { minWallM: number; transform?: number[]; units?: FloorPlanUnits; outDxfPath?: string },
): string[] {
  const args = [
    workerPath,
    '--ply', plyPath,
    '--out-json', outJsonPath,
    '--out-svg', outSvgPath,
    '--min-wall-m', String(params.minWallM),
  ]
  if (params.outDxfPath) args.push('--out-dxf', params.outDxfPath)
  // The '=' form: argparse before Python 3.14 reads a value starting with '-' (a negative first term) as another option.
  if (params.transform) args.push(`--transform=${params.transform.map(String).join(',')}`, '--up-axis', 'y')
  if (params.units) args.push('--units', params.units)
  return args
}

/** The arguments that draw a plan JSON again, with the openings and room name it now holds. */
export function buildRedrawArgs(workerPath: string, planPath: string, outSvgPath: string, outDxfPath?: string): string[] {
  const args = [workerPath, '--from-plan', planPath, '--out-svg', outSvgPath]
  if (outDxfPath) args.push('--out-dxf', outDxfPath)
  return args
}

/** The manifest's account of the estimates: what was added, and why what was not. */
function estimateFields(estimates: PlanEstimates): Partial<FloorPlanManifest> {
  const roomName = estimates.roomNames.find((name) => name != null) ?? undefined
  return {
    ...(estimates.openings.length > 0 ? { openings: estimates.openings } : {}),
    ...(estimates.openingsSkippedReason ? { openingsSkippedReason: estimates.openingsSkippedReason } : {}),
    ...(estimates.openingsEvidence ? { openingsEvidence: estimates.openingsEvidence } : {}),
    ...(roomName ? { roomName } : {}),
    ...(estimates.roomNameSkippedReason ? { roomNameSkippedReason: estimates.roomNameSkippedReason } : {}),
    ...(estimates.openings.length > 0 || roomName ? { estimatesNote: ESTIMATES_NOTE } : {}),
  }
}

/**
 * Whether a run ended because its worker does not take `--out-dxf`, as a copy from before the DXF does: argparse's exit
 * 2 and its "unrecognized arguments" line naming the flag, printed before the worker does anything. Nothing else counts,
 * so every other failure is reported as it came: another exit code, a run that was stopped, bad input (also exit 2), or
 * a usage text that only lists the flag.
 */
function rejectsOutDxf(run: SpawnResult): boolean {
  return run.code === 2 && !run.timeoutReason && /: error: unrecognized arguments:.* --out-dxf(?![\w-])/.test(run.stderr)
}

export async function runFloorPlan(opts: FloorPlanRunOptions): Promise<FloorPlanResult> {
  const params = resolveParams(opts)
  const manifestPath = opts.manifestPath
    ?? opts.outputJsonPath.replace(/\.floor-plan\.json$/, '') + '.floor-plan.manifest.json'
  const outputDxfPath = opts.outputDxfPath ?? opts.outputSvgPath.replace(/\.svg$/, '') + '.dxf'
  const started = Date.now()
  const pythonLookup = runnerToolLookup('lingbot-map-python')
  const pythonLocation = await locateTool(pythonLookup, { explicit: opts.python })
  const python = pythonLocation.path ?? displayPathOf(pythonLookup, pythonLocation)

  const baseManifest: FloorPlanManifest = {
    schemaVersion: 1,
    tool: 'floor-plan-worker',
    status: 'error',
    createdAt: new Date().toISOString(),
    params: { python, workerPath: params.workerPath, minWallM: params.minWallM },
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
  }

  // 1. The input: the session's LingBot-Map reconstruction. None is a skip that names the step that makes one.
  const cloudPath = await floorPlanCloud(opts.sessionDir)
  if (!cloudPath) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: `no point cloud: the scan's session has no ${FLOOR_PLAN_INPUT}`,
      remediation: 'Run lingbot-map-reconstruct on this scan first.',
    }, 0, 'floor-plan has no input point cloud')
  }
  // The verdict splat-detect and splat-train already apply to this cloud (splat_train_dataset.ts).
  if (await lingBotCloudCollapsed(opts.sessionDir!)) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: 'lingbot-map verdict: its point cloud was judged degenerate, so there is no room to draw',
      remediation: 'Re-scan the room and run lingbot-map-reconstruct again.',
    }, 0, 'floor-plan skipped: lingbot-map verdict is degenerate')
  }
  // The capture's AR poses set the plan's scale and its up axis. None that fit is a skip, not a plan on a guess.
  const records = await readKeyframes(opts.sessionDir!)
  const fit = fitCloudToSession(await readLingbotPoses(opts.sessionDir!), records)
  if (!fit.ok) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: `cannot fit the point cloud to the capture: ${fit.reason}`,
      remediation: fit.remediation,
    }, 0, `floor-plan skipped: ${fit.reason}`)
  }
  // The unit of those same poses: the calibration's, or for a scan with none, the runtime's that posed them.
  const units = floorPlanUnitsFor(floorPlanScaleKind(opts, records))
  const { transform, ...alignment } = fit.alignment

  // 2. The interpreter and the worker. One that is not found is a skip with the remediation GET /capabilities prints.
  if (!pythonLocation.found) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      ...toolSkip(pythonLookup, pythonLocation, 'floor-plan interpreter (LINGBOT_MAP_PYTHON)'),
    }, 0, `floor-plan python missing: ${python}`)
  }
  if (!(await isFile(params.workerPath))) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: `floor_plan_worker.py not found: ${params.workerPath}`,
      remediation: 'Restore scripts/floor_plan_worker.py, or set FLOORPLAN_WORKER to a copy of it.',
    }, 0, `floor-plan worker missing: ${params.workerPath}`)
  }

  // 3. Run the worker into a temp dir, so a failed run never overwrites the plan files already there. The manifest
  //    still records this run, as splat-detect's does, so the editor then shows the failure, not the older plan.
  const jobDir = await makeTempDir({ prefix: 'floor-plan-' })
  try {
    const jobJson = `${jobDir}/floor-plan.json`
    const jobSvg = `${jobDir}/floor-plan.svg`
    const jobDxf = `${jobDir}/floor-plan.dxf`
    const runWorker = (outDxfPath?: string): Promise<SpawnResult> => {
      const args = buildFloorPlanArgs(params.workerPath, cloudPath, jobJson, jobSvg, {
        ...params,
        transform,
        units,
        outDxfPath,
      })
      return opts._spawn ? opts._spawn(python, args, {}) : defaultSpawn(python, args, {}, opts.signal)
    }

    let run: SpawnResult
    let dxfSkippedReason: string | undefined
    try {
      run = await runWorker(jobDxf)
      // A copy of the worker from before the DXF refuses the flag: run it again as it expects to be run.
      if (rejectsOutDxf(run)) {
        dxfSkippedReason = `${params.workerPath} does not accept --out-dxf: it is a copy of the floor-plan worker ` +
          'from before the DXF. Point FLOORPLAN_WORKER at the current scripts/floor_plan_worker.py, or unset it.'
        run = await runWorker()
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'error',
        error: `floor-plan worker spawn failed: ${msg}`,
      }, 3, msg)
    }

    if (run.code === WORKER_EXIT_NO_NUMPY && !run.timeoutReason) {
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'skipped',
        skippedReason: `numpy is not installed for the floor-plan interpreter: ${python}`,
        remediation: NO_NUMPY_REMEDIATION,
        timing: { elapsedMs: Date.now() - started },
      }, 0, run.stderr)
    }
    if (run.code !== 0) {
      const tail = stderrTail(run.stderr)
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'error',
        error: run.timeoutReason
          ? `floor-plan worker ${run.timeoutReason} and was stopped`
          : `floor-plan worker exited ${run.code}${tail ? `: ${tail}` : ''}`,
        timing: { elapsedMs: Date.now() - started },
      }, run.code || 3, run.stderr)
    }

    // 4. Read back what it wrote. A clean exit with no readable plan is an error, not an empty plan.
    let planText: string
    let svgText: string
    try {
      planText = await fs.readFile(jobJson, 'utf8')
      svgText = await fs.readFile(jobSvg, 'utf8')
    } catch {
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'error',
        error: 'floor-plan worker finished but produced no plan JSON/SVG',
        timing: { elapsedMs: Date.now() - started },
      }, run.code, run.stderr)
    }
    const summary = summarizePlan(planText)
    if (!summary) {
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'error',
        error: 'floor-plan worker produced unparseable plan JSON',
        timing: { elapsedMs: Date.now() - started },
      }, run.code, run.stderr)
    }

    // A cloud with no wall and no outline in it gives a plan of nothing, which is a skip and not a plan that is ready.
    if (summary.wallCount === 0 && summary.roomCount === 0) {
      return _finish(manifestPath, {
        ...baseManifest,
        status: 'skipped',
        skippedReason: 'no wall was found in the point cloud',
        remediation: 'Scan the room again along its walls, each one in view from floor to ceiling, then run lingbot-map-reconstruct.',
        timing: { elapsedMs: Date.now() - started },
      }, 0, run.stderr)
    }

    // The DXF is not part of that test. One the worker did not write is explained, with what the worker printed.
    const dxfText = dxfSkippedReason ? undefined : await fs.readFile(jobDxf, 'utf8').catch(() => undefined)
    if (dxfText === undefined) {
      const said = stderrTail(run.stderr)
      dxfSkippedReason ??= `the floor-plan worker wrote no DXF${said ? `: ${said}` : ''}`
    }

    // 5. Openings and a room name from the capture's detections. Where there are none, nothing below changes.
    const parsedPlan: unknown = JSON.parse(planText)
    const estimates = await readPlanEstimates(parsedPlan, {
      sessionDir: opts.sessionDir!,
      records,
      scanMetaPath: opts.scanMetaPath,
      panopticDetectionsPath: opts.panopticDetectionsPath,
    })
    let drawnText = svgText
    let drawnDxf = dxfText
    let estimatesDrawingSkippedReason: string | undefined
    const estimatedPlanText = planTextWithEstimates(parsedPlan, estimates)
    if (estimatedPlanText !== null) {
      planText = estimatedPlanText
      const redrawPlan = `${jobDir}/floor-plan.estimates.json`
      const redrawSvg = `${jobDir}/floor-plan.estimates.svg`
      const redrawDxf = `${jobDir}/floor-plan.estimates.dxf`
      await fs.writeFile(redrawPlan, planText)
      const args = buildRedrawArgs(params.workerPath, redrawPlan, redrawSvg, dxfText === undefined ? undefined : redrawDxf)
      let failure: string | undefined
      try {
        const redraw = opts._spawn ? await opts._spawn(python, args, {}) : await defaultSpawn(python, args, {}, opts.signal)
        if (redraw.code !== 0 || redraw.timeoutReason) {
          failure = redraw.timeoutReason ?? (stderrTail(redraw.stderr) || `exit ${redraw.code}`)
        }
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e)
      }
      const svg = failure === undefined ? await fs.readFile(redrawSvg, 'utf8').catch(() => undefined) : undefined
      if (svg === undefined) {
        estimatesDrawingSkippedReason = 'the SVG and DXF do not show the openings or room name: the floor-plan worker ' +
          `could not draw them (${failure ?? 'it wrote no SVG'})`
      } else {
        drawnText = svg
        if (dxfText !== undefined) {
          const dxf = await fs.readFile(redrawDxf, 'utf8').catch(() => undefined)
          if (dxf === undefined) {
            estimatesDrawingSkippedReason = 'the DXF does not show the openings or room name: the floor-plan worker wrote no ' +
              'second DXF'
          } else {
            drawnDxf = dxf
          }
        }
      }
    }

    // 6. Land the plan next to the scan.
    await fs.writeFile(opts.outputJsonPath, planText)
    await fs.writeFile(opts.outputSvgPath, drawnText)
    // With no DXF this time, one an earlier run left goes: it is not a drawing of this plan.
    if (dxfText === undefined) await fs.rm(outputDxfPath, { force: true })
    else await fs.writeFile(outputDxfPath, drawnDxf!)

    const manifest: FloorPlanManifest = {
      ...baseManifest,
      status: 'ok',
      planPath: baseName(opts.outputJsonPath),
      svgPath: baseName(opts.outputSvgPath),
      ...(dxfText === undefined ? { dxfSkippedReason } : { dxfPath: baseName(outputDxfPath) }),
      ...(summary.areaM2 !== undefined ? { areaM2: summary.areaM2 } : {}),
      wallCount: summary.wallCount,
      roomCount: summary.roomCount,
      ...(summary.ceilingHeightM !== undefined ? { ceilingHeightM: summary.ceilingHeightM } : {}),
      ...(summary.missingCoverage ? { missingCoverage: summary.missingCoverage } : {}),
      ...(summary.disclaimer ? { disclaimer: summary.disclaimer } : {}),
      units,
      frame: 'scan',
      alignment,
      ...estimateFields(estimates),
      ...(estimatesDrawingSkippedReason ? { estimatesDrawingSkippedReason } : {}),
      timing: { elapsedMs: Date.now() - started },
    }
    await writeRunnerManifest(manifestPath, manifest, 'floor-plan')
    return {
      status: 'ok',
      manifest,
      planJsonPath: opts.outputJsonPath,
      planSvgPath: opts.outputSvgPath,
      planDxfPath: dxfText === undefined ? undefined : outputDxfPath,
      ...(summary.areaM2 !== undefined ? { areaM2: summary.areaM2 } : {}),
      wallCount: summary.wallCount,
      log: run.stderr,
      exitCode: run.code,
    }
  } finally {
    await removeQuietly(jobDir)
  }
}

/** The headline numbers of a floor-plan.json, or null when it is not a plan (no `walls` and `rooms` arrays). */
export function summarizePlan(text: string): FloorPlanSummary | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const plan = parsed as Record<string, unknown>
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const walls = plan['walls']
  const rooms = plan['rooms']
  if (!Array.isArray(walls) || !Array.isArray(rooms)) return null
  const disclaimer = plan['disclaimer']
  const missing = plan['missingCoverage']
  const missingCoverage = Array.isArray(missing)
    ? (['floor', 'ceiling', 'walls'] as const).filter((name) => missing.includes(name))
    : []
  const hasHeight = !missingCoverage.includes('floor') && !missingCoverage.includes('ceiling')
  return {
    ...(plan['areaM2'] != null && !missingCoverage.includes('walls') ? { areaM2: num(plan['areaM2']) } : {}),
    wallCount: walls.length,
    roomCount: rooms.length,
    ...(hasHeight && num(plan['ceilingHeightM']) > 0 ? { ceilingHeightM: num(plan['ceilingHeightM']) } : {}),
    ...(missingCoverage.length ? { missingCoverage } : {}),
    ...(typeof disclaimer === 'string' && disclaimer ? { disclaimer } : {}),
  }
}

/**
 * The shared session-dir check (server/run_with_deadline.ts), re-exported under the name the PR's driver exported.
 * `runFloorPlan` reads no cloud from a directory that is not a server session.
 */
export { isValidSessionDir }

/** The session's LingBot-Map cloud, which the worker draws; null when there is none or this is no server session. */
export async function floorPlanCloud(sessionDir: string | undefined): Promise<string | null> {
  if (!sessionDir || !isValidSessionDir(sessionDir)) return null
  const path = `${sessionDir}/${FLOOR_PLAN_INPUT}`
  return (await isFile(path)) ? path : null
}

/** The last lines a worker printed on stderr, which is where it says what went wrong. */
function stderrTail(stderr: string): string {
  return stderr.trim().split('\n').slice(-4).join('\n')
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

async function removeQuietly(path: string): Promise<void> {
  try {
    await fs.rm(path, { recursive: true })
  } catch {
    // already gone
  }
}

async function defaultSpawn(
  bin: string,
  args: string[],
  extraEnv: Record<string, string>,
  signal?: AbortSignal,
): Promise<SpawnResult> {
  const output = await runWithDeadline(
    bin,
    { ...REPO_WORKER, args, env: extraEnv, stdout: 'piped', stderr: 'piped' },
    budgetFromEnv('FLOORPLAN_TIMEOUT_MS', DEFAULT_FLOORPLAN_TIMEOUT_MS),
    KILL_GRACE_MS,
    signal,
  )
  const stderr = new TextDecoder().decode(output.stderr).trim()
  return { code: output.code, stderr, timeoutReason: output.timeoutReason }
}

function _finish(
  manifestPath: string,
  manifest: FloorPlanManifest,
  exitCode: number,
  log: string,
): Promise<FloorPlanResult> {
  return finishRun(manifestPath, manifest, exitCode, log, 'floor-plan')
}

// ── The plan from scene planes ────────────────────────────────────────────────

/** What a scene-plane plan says it is. */
export const SCENE_PLAN_DISCLAIMER = "derived, not survey-grade; metres, from the AR runtime's scene planes"

/**
 * The most planes, points per outline, outline points in all, volumes and objects read from one sidecar: a room has
 * tens of planes of tens of points. A plane that would take the outline points past MAX_SCENE_OUTLINE_POINTS is left
 * out, and the detections read are the first MAX_PLAN_OBJECTS entries, as the planes and volumes are the first of
 * theirs. Adopted, not measured.
 */
const MAX_SCENE_PLANES = 2000
const MAX_OUTLINE_POINTS = 4096
const MAX_SCENE_OUTLINE_POINTS = 65_536
const MAX_SCENE_VOLUMES = 1000
const MAX_PLAN_OBJECTS = 1000
/**
 * The farthest a scene coordinate may be from the scan's origin, and the largest a box may be, in metres. A room is tens
 * of metres, so a value past this is a broken or a hostile sidecar's, and the point, plane, volume, box or detection it
 * belongs to is left out of the plan: one far-off value would otherwise stretch the plan, and the grid its drawing
 * lays over it, without bound. Adopted, not measured.
 */
const MAX_SCENE_COORD_M = 1000

/** A wall or an opening shorter than this along the floor is a sliver the runtime reported, not a wall. */
const MIN_SEGMENT_M = 0.05
/** A floor outline with less area than this is not a room. */
const MIN_ROOM_AREA_M2 = 0.05
/** How far an opening may sit from its wall, and how far it may be turned from it, to be counted in it. */
const OPENING_WALL_DISTANCE_M = 0.15
const OPENING_WALL_COS = Math.cos(15 * Math.PI / 180)
/** A plane whose normal is more upright than this is horizontal, whatever its label says. */
const VERTICAL_PLANE_MIN_HORIZONTAL = 0.5

const SCENE_SOURCES: ReadonlySet<string> = new Set<SceneSource>(['webxr', 'arcore', 'arkit', 'meta-openxr', 'roomplan'])

/** One plane of the sidecar's sceneGraph, checked, with its outline in the scan frame. */
export interface ScenePlaneInput {
  id: string
  /** The editor's tag (wall, floor, ceiling, door, window, table, ...), or null. */
  label: string | null
  position: Vec3
  rotation: Quat
  /** The outline in the scan frame: the plane's own `outline`, else its `polygon` carried through its pose. */
  outline: Vec3[]
  questExtent?: true
  questWallExtent?: true
  /** An open doorway RoomPlan found: a door plane with no door in it. */
  doorless?: true
  /** A floor RoomPlan measured. */
  roomPlanFloor?: true
}

export interface SceneVolumeInput {
  id: string
  label: string | null
  center: Vec3
  rotation: Quat
  size: Vec3
}

/** What a scene-plane plan is drawn from: the sidecar's planes and volumes, its heights, and its detections. */
export interface ScenePlanSource {
  poseSupport?: FloorPlanManifest['poseSupport']
  measuredMesh?: QuestRoomMesh
  measuredEpoch?: number
  syncAnchor?: SyncAnchor
  /** The runtime the sidecar names; absent when it names none it is known to be. */
  source?: SceneSource
  floorY: number | null
  ceilingY: number | null
  planes: ScenePlaneInput[]
  volumes: SceneVolumeInput[]
  detections: SidecarDetection[]
}

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100

/** Whether each coordinate of `p` is within MAX_SCENE_COORD_M of zero. A NaN or an infinity is not. */
const inRoom = (p: Vec3): boolean =>
  Math.abs(p.x) <= MAX_SCENE_COORD_M && Math.abs(p.y) <= MAX_SCENE_COORD_M && Math.abs(p.z) <= MAX_SCENE_COORD_M

/** `v` turned by the unit quaternion `q`. */
function rotate(q: Quat, v: Vec3): Vec3 {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1
  const x = q.x / len
  const y = q.y / len
  const z = q.z / len
  const w = q.w / len
  // v' = v + 2w (q × v) + 2 q × (q × v)
  const cx = y * v.z - z * v.y
  const cy = z * v.x - x * v.z
  const cz = x * v.y - y * v.x
  return {
    x: v.x + 2 * (w * cx + y * cz - z * cy),
    y: v.y + 2 * (w * cy + z * cx - x * cz),
    z: v.z + 2 * (w * cz + x * cy - y * cx),
  }
}

/** A scan-frame point on the plan: (u, v) = (x, −z), to the millimetre (and never −0). */
export function planPointOf(p: { x: number; z: number }): [number, number] {
  return [round3(p.x) + 0, round3(-p.z) + 0]
}

/**
 * A plane's outline as scan-frame points: its `outline`, else its `polygon` (plane-local x, z) through its pose. A point
 * farther out than MAX_SCENE_COORD_M is left out, as one that is not three numbers is.
 */
function outlineOfPlane(record: Record<string, unknown>, position: Vec3, rotation: Quat): Vec3[] {
  const fromOutline: Vec3[] = []
  if (Array.isArray(record['outline'])) {
    for (const p of (record['outline'] as unknown[]).slice(0, MAX_OUTLINE_POINTS)) {
      if (Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        const point = { x: p[0] as number, y: p[1] as number, z: p[2] as number }
        if (inRoom(point)) fromOutline.push(point)
      }
    }
  }
  if (fromOutline.length >= 3) return fromOutline
  const fromPolygon: Vec3[] = []
  if (Array.isArray(record['polygon'])) {
    for (const p of (record['polygon'] as unknown[]).slice(0, MAX_OUTLINE_POINTS)) {
      if (Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        const local = rotate(rotation, { x: p[0] as number, y: 0, z: p[1] as number })
        const point = { x: position.x + local.x, y: position.y + local.y, z: position.z + local.z }
        if (inRoom(point)) fromPolygon.push(point)
      }
    }
  }
  return fromPolygon
}

/**
 * The detections a plan draws: the sidecar's first MAX_PLAN_OBJECTS entries, read as every server reader reads them
 * (readSidecarDetections), less any whose position is farther out than MAX_SCENE_COORD_M. A box that is out of range
 * is left out on its own, and its detection is drawn as a dot.
 */
function planDetections(value: unknown): SidecarDetection[] {
  const detections: SidecarDetection[] = []
  for (const detection of readSidecarDetections(Array.isArray(value) ? value.slice(0, MAX_PLAN_OBJECTS) : value)) {
    if (!inRoom(detection.worldPos)) continue
    if (detection.obb && !(inRoom(detection.obb.center) && inRoom(detection.obb.size))) delete detection.obb
    detections.push(detection)
  }
  return detections
}

function sceneLabelOf(record: Record<string, unknown>): string | null {
  const label = record['semanticLabel']
  return typeof label === 'string' && label.trim() ? label.trim().toLowerCase() : null
}

/**
 * The sidecar's scene, read and checked, when it has a floor or a wall plane to draw a plan from; null otherwise
 * (no `sceneGraph`, or one with no room structure). A plane with no usable pose or fewer than three outline points is
 * left out, as is one past the outline points in all (MAX_SCENE_OUTLINE_POINTS); so is a volume with no positive size.
 * So is anything farther out, or larger, than MAX_SCENE_COORD_M: a plane posed there, an outline point, a volume, a
 * detection (planDetections), and a floor or ceiling height.
 */
export function scenePlanSource(original: Record<string, unknown>): ScenePlanSource | null {
  const sidecar = markedPhoneSegment(original) ?? original
  const graph = sidecar['sceneGraph']
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return null
  const g = graph as Record<string, unknown>
  const epochs = new Set<unknown>()
  const planes: ScenePlaneInput[] = []
  let outlinePoints = 0
  for (const item of Array.isArray(g['planes']) ? (g['planes'] as unknown[]).slice(0, MAX_SCENE_PLANES) : []) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const pose = record['pose'] && typeof record['pose'] === 'object' ? record['pose'] as Record<string, unknown> : {}
    const position = readVec3(pose['position'])
    const rotation = readQuat(pose['rotation'])
    if (!position || !rotation || !inRoom(position)) continue
    const outline = outlineOfPlane(record, position, rotation)
    if (outline.length < 3 || outlinePoints + outline.length > MAX_SCENE_OUTLINE_POINTS) continue
    outlinePoints += outline.length
    const id = typeof record['id'] === 'string' && record['id'] ? record['id'].slice(0, 128) : `plane-${planes.length + 1}`
    const label = sceneLabelOf(record)
    if (label === 'floor' || label === 'wall' || label === 'ceiling') epochs.add(record['epoch'])
    const extent = g['source'] === 'meta-openxr' && label === 'floor' && record['boundary'] === 'extent'
    const wallExtent = g['source'] === 'meta-openxr' && label === 'wall' && record['boundary'] === 'extent'
    planes.push({ id, label, position, rotation, outline, ...(extent ? { questExtent: true as const } : {}),
      ...(wallExtent ? { questWallExtent: true as const } : {}),
      ...(label === 'door' && record['source'] === 'roomplan' && record['rawSemanticLabel'] === 'opening' ? { doorless: true as const } : {}),
      ...(label === 'floor' && record['source'] === 'roomplan' ? { roomPlanFloor: true as const } : {}) })
  }
  if (!planes.some((plane) => plane.label === 'floor' || plane.label === 'wall')) return null
  const floors = planes.filter(p => p.label === 'floor')
  for (const floor of floors) {
    if (!floor.questExtent) continue
    // Preserve the height and provenance even if no footprint can be verified.
    const polygon = floors.length === 1 ? closedWallLoop(planes, floor.position.y, floor.outline.map(planPointOf)) : null
    floor.outline = polygon?.map(([x, v]) => ({ x, y: floor.position.y, z: -v })) ?? []
  }
  const volumes: SceneVolumeInput[] = []
  for (const item of Array.isArray(g['volumes']) ? (g['volumes'] as unknown[]).slice(0, MAX_SCENE_VOLUMES) : []) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const box = readObjectBox({ center: record['center'], rotation: record['rotation'], size: record['size'], basis: 'scene-volume' })
    if (!box || !inRoom(box.center) || !inRoom(box.size)) continue
    const id = typeof record['id'] === 'string' && record['id'] ? record['id'].slice(0, 128) : `volume-${volumes.length + 1}`
    volumes.push({ id, label: sceneLabelOf(record), center: box.center, rotation: box.rotation, size: box.size })
  }
  const source = typeof g['source'] === 'string' && SCENE_SOURCES.has(g['source']) ? g['source'] as SceneSource : undefined
  const height = (value: unknown) => (typeof value === 'number' && Math.abs(value) <= MAX_SCENE_COORD_M ? value : null)
  const epoch = [...epochs][0]
  const agreed = epochs.size === 1 && typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0 &&
    (g['epoch'] === undefined || g['epoch'] === epoch)
  const mesh = agreed && source === 'meta-openxr' ? questRoomMesh(sidecar['roomMesh'], epoch) : undefined
  const support = g['poseSupport'] as Partial<{ inside: number; total: number }> | undefined
  const poseSupport = source === 'meta-openxr' && support && Number.isSafeInteger(support.inside) &&
    Number.isSafeInteger(support.total) && support.inside! > 0 && support.inside! < support.total!
    ? { inside: support.inside!, total: support.total! } : undefined
  const phone = source === 'arkit' || source === 'arcore'
  const xr = xrSyncStatus(sidecar)
  const syncAnchor = ((phone || xr !== undefined) && !agreed) || xr === 'rejected' || stalePhoneSync(sidecar) ? undefined
    : readSyncAnchor(g['syncAnchor'], g['epoch'], height(g['floorY']),
      floors.map(p => p.outline.map(v => [v.x, v.z])))
  return {
    ...(typeof mesh === 'object' ? { measuredMesh: mesh } : {}),
    ...(agreed ? { measuredEpoch: epoch } : {}),
    ...(poseSupport ? { poseSupport } : {}),
    ...(syncAnchor ? {syncAnchor} : {}),
    ...(source ? { source } : {}),
    floorY: height(g['floorY']),
    ceilingY: height(g['ceilingY']),
    planes,
    volumes,
    detections: planDetections(sidecar['detections']),
  }
}

/** Area and perimeter of a closed plan polygon. */
function polygonMeasures(polygon: Array<[number, number]>): { area: number; perimeter: number } {
  let twice = 0
  let perimeter = 0
  for (let i = 0; i < polygon.length; i++) {
    const [u1, v1] = polygon[i]!
    const [u2, v2] = polygon[(i + 1) % polygon.length]!
    twice += u1 * v2 - u2 * v1
    perimeter += Math.hypot(u2 - u1, v2 - v1)
  }
  return { area: Math.abs(twice) / 2, perimeter }
}

/**
 * A vertical plane's footprint on the floor: the segment between its outline's extreme points along the plane's
 * horizontal axis (the axis in the plane, square to the normal and to up), and the height range of the outline. Null
 * for a plane that lies flat, whatever its label, and for a sliver.
 */
function verticalSegment(plane: ScenePlaneInput): { a: [number, number]; b: [number, number]; length: number; bottom: number; top: number } | null {
  const normal = rotate(plane.rotation, { x: 0, y: 1, z: 0 })
  const horizontal = Math.hypot(normal.x, normal.z)
  if (horizontal < VERTICAL_PLANE_MIN_HORIZONTAL) return null
  // Along the wall: square to the normal's horizontal part.
  const dx = normal.z / horizontal
  const dz = -normal.x / horizontal
  let tMin = Infinity
  let tMax = -Infinity
  let bottom = Infinity
  let top = -Infinity
  for (const p of plane.outline) {
    const t = (p.x - plane.position.x) * dx + (p.z - plane.position.z) * dz
    tMin = Math.min(tMin, t)
    tMax = Math.max(tMax, t)
    bottom = Math.min(bottom, p.y)
    top = Math.max(top, p.y)
  }
  const length = tMax - tMin
  if (!(length >= MIN_SEGMENT_M)) return null
  const end = (t: number) => planPointOf({ x: plane.position.x + dx * t, z: plane.position.z + dz * t })
  return { a: end(tMin), b: end(tMax), length, bottom, top }
}

/** MRUK's min/max rectangle bounds the floor. It cannot describe a recess or a concave corner. */
export function hasQuestFloorExtent(meta: Record<string, unknown>): boolean {
  const g = meta['sceneGraph'] as { source?: unknown; planes?: unknown } | undefined
  return g?.source === 'meta-openxr' && Array.isArray(g.planes) &&
    g.planes.slice(0, MAX_SCENE_PLANES).some(p => p?.semanticLabel === 'floor' && p.boundary === 'extent')
}

/** Require one simple loop using every wall once. Do not bridge a doorway, guess the largest loop,
 * or turn the extent into a room. Eight centimetres covers small endpoint gaps in the simulator
 * recording. Both observed endpoints must also be within that distance of their line intersection. */
function closedWallLoop(planes: ScenePlaneInput[], floorY: number, bounds?: Point[]): Point[] | null {
  const tolerance = 0.08
  const walls = planes.filter(p => p.label === 'wall')
  if ((bounds && (bounds.length !== 4 || !validOutline(bounds))) || walls.length < 3 || walls.length > 96) return null
  const ends: Point[] = []
  for (const wall of walls) {
    const w = verticalSegment(wall)
    if (!w || w.length <= 2 * tolerance || w.bottom > floorY + tolerance ||
        w.top < floorY + 0.5) return null
    ends.push(w.a, w.b)
  }
  const partners: number[] = []
  for (const [i, p] of ends.entries()) {
    const adjacent = ends.flatMap((q, j) => (i >> 1) !== (j >> 1) && distance(p, q) <= tolerance ? [j] : [])
    if (adjacent.length !== 1) return null
    partners.push(adjacent[0]!)
  }
  const polygon: Point[] = []
  let i = 0
  do {
    const j = partners[i]!
    const a = ends[i]!, b = ends[i ^ 1]!, c = ends[j]!, d = ends[j ^ 1]!
    const dx = b[0] - a[0], dy = b[1] - a[1], ex = d[0] - c[0], ey = d[1] - c[1]
    const det = dx * ey - dy * ex
    if (Math.abs(det) < 0.1 * distance(a, b) * distance(c, d)) return null
    const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / det
    const corner: Point = [a[0] + t * dx, a[1] + t * dy]
    if (distance(corner, a) > tolerance || distance(corner, c) > tolerance ||
        (bounds && !inside(corner, bounds) && !edges(bounds).some(edge => pointSegmentDistance(corner, edge) <= tolerance))) return null
    polygon.push(corner)
    i = j ^ 1
  } while (i !== 0 && polygon.length < walls.length)
  if (i !== 0 || polygon.length !== walls.length || !validOutline(polygon)) return null
  return polygon
}

/** Without a floor plane, walls alone may be a partial or stale capture. Require a single
 * same-epoch room enclosing the native mesh and horizontal mesh support at BOTH ends
 * of its walls. Count occupied 10 cm cells once, even for repeated/overlapping faces.
 * This verifies the levels, not the footprint. Only joined wall observations set corners. */
function meshWallRoom(scene: ScenePlanSource) {
  const mesh = scene.measuredMesh
  if (!mesh || scene.source !== 'meta-openxr' || scene.measuredEpoch !== mesh.epoch ||
      scene.planes.some(p => p.label === 'floor')) return null
  const walls = scene.planes.filter(p => p.label === 'wall')
  if (walls.length < 3 || walls.length > 96) return null
  const bottom = walls.map(p => Math.min(...p.outline.map(v => v.y)))
  const top = walls.map(p => Math.max(...p.outline.map(v => v.y)))
  let lo = Math.min(...bottom), hi = Math.max(...top)
  const tolerance = 0.08
  const level = Math.max(...bottom) - lo <= tolerance && hi - Math.min(...top) <= tolerance
  let polygon = level ? closedWallLoop(scene.planes, lo) : null
  let meshFit: FloorPlanRoom['meshFit']
  if (!polygon) {
    if (!walls.every(p => p.questWallExtent && p.outline.length === 4)) return null
    const segments = walls.map(verticalSegment).filter(w => w !== null)
    if (segments.length !== walls.length) return null
    const fit = fitWallExtents(segments, mesh)
    if (!fit) return null
    lo = fit.lo
    hi = fit.hi
    polygon = fit.polygon
    meshFit = fit.meshFit
  }
  if (hi - lo < 1.8 ||
      (scene.floorY !== null && Math.abs(scene.floorY - lo) > tolerance) ||
      (scene.ceilingY !== null && Math.abs(scene.ceilingY - hi) > tolerance)) return null
  const boundary = edges(polygon)
  const { area, perimeter } = polygonMeasures(polygon)
  const { positions: p, indices } = mesh
  for (const i of new Set(indices)) {
    const point: Point = [p[3 * i]!, -p[3 * i + 2]!]
    if (p[3 * i + 1]! < lo - tolerance || p[3 * i + 1]! > hi + tolerance ||
        (!inside(point, polygon) && !boundary.some(edge => pointSegmentDistance(point, edge) <= tolerance))) return null
  }
  const band = () => ({ cells: new Map<number, number>(), minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity })
  const floor = band(), ceiling = band()
  let budget = 250_000
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!
    const vertices = [a, b, c]
    const heights = vertices.map(j => p[j + 1]!)
    const level = heights.every(y => Math.abs(y - lo) <= tolerance) ? floor :
      heights.every(y => Math.abs(y - hi) <= tolerance) ? ceiling : null
    if (!level) continue
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!
    // Ignore vertical slivers and slopes above about 11 degrees.
    if (Math.abs(ux * vz - uz * vx) <= 5 * Math.hypot(uy * vz - uz * vy, ux * vy - uy * vx)) continue
    const triangle = vertices.map((j): Point => [p[j]!, p[j + 2]!])
    const x = vertices.map(j => p[j]!), z = vertices.map(j => p[j + 2]!)
    const y = (heights[0]! + heights[1]! + heights[2]!) / 3
    const xmax = Math.floor(Math.max(...x) * 10), zmax = Math.floor(Math.max(...z) * 10)
    for (let u = Math.floor(Math.min(...x) * 10); u <= xmax; u++) {
      for (let v = Math.floor(Math.min(...z) * 10); v <= zmax; v++) {
        if (--budget < 0) return null
        if (!inside([(u + 0.5) / 10, (v + 0.5) / 10], triangle)) continue
        // Mesh vertices are limited to ±50 m, hence each integer cell key is unique.
        level.cells.set(u * 1024 + v, y)
        level.minX = Math.min(level.minX, u)
        level.maxX = Math.max(level.maxX, u)
        level.minZ = Math.min(level.minZ, v)
        level.maxZ = Math.max(level.maxZ, v)
      }
    }
  }
  // Require returns spread across the room. Reject compact patches and unsupported outer shells.
  const span = (values: number[]) => Math.max(...values) - Math.min(...values)
  for (const level of [floor, ceiling]) {
    if (level.cells.size * 0.01 < Math.max(1, area * 0.15) ||
        (level.maxX - level.minX + 1) / 10 < span(polygon.map(p => p[0])) / 2 ||
        (level.maxZ - level.minZ + 1) / 10 < span(polygon.map(p => p[1])) / 2) return null
  }
  const mean = (cells: Map<number, number>) => [...cells.values()].reduce((a, b) => a + b, 0) / cells.size
  return { polygon, area, perimeter, floor: mean(floor.cells), ceiling: mean(ceiling.cells), meshFit }
}

/** Cut the measured mesh in the same tracking epoch as the floor. Preserve gaps between segments. */
function meshSection(mesh: QuestRoomMesh, floor: number, ceiling: number | null): FloorPlanFile['section'] {
  const height = ceiling === null ? 1.2 : Math.min(1.2, (ceiling - floor) / 2)
  const y = floor + height
  const { positions: p, indices } = mesh
  const points: Point[] = []
  // Two intersections per triangle. Interpolate the segment at about 3 cm, with bounded work per face.
  for (let i = 0; i < indices.length; i += 3) {
    const ends: Point[] = []
    for (let k = 0; k < 3; k++) {
      const a = 3 * indices[i + k]!, b = 3 * indices[i + (k + 1) % 3]!
      if ((p[a + 1]! < y) === (p[b + 1]! < y)) continue
      const t = (y - p[a + 1]!) / (p[b + 1]! - p[a + 1]!)
      ends.push([p[a]! + t * (p[b]! - p[a]!), -p[a + 2]! - t * (p[b + 2]! - p[a + 2]!)])
    }
    if (ends.length !== 2) continue
    const a = ends[0]!, b = ends[1]!
    const samples = Math.min(256, Math.ceil(distance(a, b) / .03))
    if (points.length + samples > 65536) return undefined
    for (let j = 0; j < samples; j++) {
      const t = (j + .5) / samples
      points.push([round3(a[0] + (b[0]-a[0])*t), round3(a[1] + (b[1]-a[1])*t)])
    }
  }
  if (!points.length) return undefined
  const step = Math.ceil(points.length / 4096)
  return { source: 'mesh', height: round3(height), thickness: 0, points: points.filter((_, i) => i % step === 0) }
}

/** Whether a scene's planes have a wall to draw. A floor plane alone is only the part of the floor that was tracked. */
export function scenePlanHasWall(scene: ScenePlanSource): boolean {
  return scene.planes.some((plane) => plane.label === 'wall' && verticalSegment(plane) !== null)
}

/** Project every corner. OpenXR scene volumes can have local Z vertical, or tilt on all three axes. */
export function boxFootprint(box: Pick<ObjectBox, 'center' | 'rotation' | 'size'>): Array<[number, number]> {
  type Point = [number, number]
  const ax = rotate(box.rotation, { x: box.size.x / 2, y: 0, z: 0 })
  const ay = rotate(box.rotation, { x: 0, y: box.size.y / 2, z: 0 })
  const az = rotate(box.rotation, { x: 0, y: 0, z: box.size.z / 2 })
  const corner = (sx: number, sy: number, sz: number) => planPointOf({
    x: box.center.x + sx * ax.x + sy * ay.x + sz * az.x,
    z: box.center.z + sx * ax.z + sy * ay.z + sz * az.z,
  })
  // Preserve existing vertex order for upright boxes.
  if (ay.x === 0 && ay.z === 0) return [corner(1, 0, 1), corner(1, 0, -1), corner(-1, 0, -1), corner(-1, 0, 1)]
  const points: Point[] = []
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) points.push(corner(x, y, z))
  points.sort(([x, y], [u, v]) => x - u || y - v)
  // Monotone chain removes duplicates and interior points after millimetre rounding.
  const half = (ordered: Point[]) => {
    const hull: Point[] = []
    for (const p of ordered) {
      while (hull.length >= 2) {
        const a = hull[hull.length - 2]!
        const b = hull[hull.length - 1]!
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-10) break
        hull.pop()
      }
      hull.push(p)
    }
    return hull.slice(0, -1)
  }
  return [...half(points), ...half(points.reverse())]
}

/** The index of the wall an opening is in: turned the same way, a few centimetres off its line, and within its length. */
function wallOfOpening(walls: FloorPlanWall[], a: [number, number], b: [number, number]): number | undefined {
  const ou = b[0] - a[0]
  const ov = b[1] - a[1]
  const oLen = Math.hypot(ou, ov)
  const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  let best: { index: number; distance: number } | undefined
  walls.forEach((wall, index) => {
    const wu = wall.x2 - wall.x1
    const wv = wall.y2 - wall.y1
    const wLen = Math.hypot(wu, wv)
    if (wLen === 0 || oLen === 0) return
    if (Math.abs((ou * wu + ov * wv) / (oLen * wLen)) < OPENING_WALL_COS) return
    const t = ((mid[0] - wall.x1) * wu + (mid[1] - wall.y1) * wv) / (wLen * wLen)
    if (t < -0.05 || t > 1.05) return
    const distance = Math.abs((mid[0] - wall.x1) * wv - (mid[1] - wall.y1) * wu) / wLen
    if (distance <= OPENING_WALL_DISTANCE_M && (!best || distance < best.distance)) best = { index, distance }
  })
  return best?.index
}

/**
 * The plan of a scene, in the FloorPlanFile shape the worker writes, plus `openings` and `objects`. Pure.
 *
 *   - rooms: each floor plane's outline, or one verified Quest wall loop with supporting mesh surfaces;
 *   - walls: each wall plane as a segment (verticalSegment);
 *   - openings: each door and window plane the same way, with the wall it is in;
 *   - floorZ: the sceneGraph's floorY, else the lowest floor plane; ceilingZ: its ceilingY, else the ceiling planes'
 *     mean height. Only a verified Quest room can instead use the native mesh's horizontal levels;
 *   - objects: every detection at its plan point, with its box's footprint, and every scene volume no detection was
 *     adopted onto (`sceneObjectId`).
 */
export function buildScenePlan(scene: ScenePlanSource): FloorPlanFile {
  const rooms: FloorPlanRoom[] = []
  const walls: FloorPlanWall[] = []
  const openingPlanes: Array<{ plane: ScenePlaneInput; kind: 'door' | 'window' }> = []
  let perimeter = 0
  for (const plane of scene.planes) {
    if (plane.label === 'floor') {
      const polygon = plane.outline.map(planPointOf)
      const measures = polygonMeasures(polygon)
      if (measures.area < MIN_ROOM_AREA_M2) continue
      rooms.push({ polygon, areaM2: round2(measures.area), method: plane.questExtent ? 'wall-loop' : 'scene-plane', planeId: plane.id,
        ...(plane.roomPlanFloor ? { measuredBy: 'roomplan' as const } : {}) })
      perimeter += measures.perimeter
    } else if (plane.label === 'wall') {
      const segment = verticalSegment(plane)
      if (!segment) continue
      walls.push({
        x1: segment.a[0], y1: segment.a[1], x2: segment.b[0], y2: segment.b[1],
        lengthM: round3(segment.length), planeId: plane.id, bottomZ: round3(segment.bottom), topZ: round3(segment.top),
      })
    } else if (plane.label === 'door' || plane.label === 'window') {
      openingPlanes.push({ plane, kind: plane.label })
    }
  }
  const openings: FloorPlanOpening[] = []
  for (const { plane, kind } of openingPlanes) {
    const segment = verticalSegment(plane)
    if (!segment) continue
    const wallIndex = wallOfOpening(walls, segment.a, segment.b)
    openings.push({
      kind, x1: segment.a[0], y1: segment.a[1], x2: segment.b[0], y2: segment.b[1], widthM: round3(segment.length),
      bottomZ: round3(segment.bottom), topZ: round3(segment.top), planeId: plane.id,
      ...(wallIndex !== undefined ? { wallIndex } : {}),
      ...(plane.doorless ? { doorless: true as const } : {}),
    })
  }

  const floorHeights = scene.planes.filter((plane) => plane.label === 'floor').map((plane) => plane.position.y)
  const ceilingHeights = scene.planes.filter((plane) => plane.label === 'ceiling').map((plane) => plane.position.y)
  const recovered = meshWallRoom(scene)
  if (recovered) {
    rooms.push({ polygon: recovered.polygon, areaM2: round2(recovered.area), method: 'wall-loop',
      ...(recovered.meshFit ? { meshFit: recovered.meshFit } : {}) })
    perimeter += recovered.perimeter
  }
  const floorZ = scene.floorY ?? (floorHeights.length > 0 ? Math.min(...floorHeights) : recovered?.floor ?? null)
  const top = scene.ceilingY ?? (ceilingHeights.length > 0 ? ceilingHeights.reduce((s, y) => s + y, 0) / ceilingHeights.length : recovered?.ceiling ?? null)
  const ceilingZ = top !== null && floorZ !== null && top <= floorZ ? null : top
  const missingCoverage: NonNullable<FloorPlanManifest['missingCoverage']> = []
  if (floorZ === null) missingCoverage.push('floor')
  if (ceilingZ === null) missingCoverage.push('ceiling')
  if (!rooms.length) missingCoverage.push('walls')

  const objects: FloorPlanObject[] = []
  if (scene.syncAnchor) {
    const { label, position } = scene.syncAnchor
    const [u, v] = planPointOf(position)
    objects.push({label, u, v, z:round3(position.y), origin:'scene', sceneObjectId:'scan-sync-point'})
  }
  const adopted = new Set<string>()
  for (const detection of scene.detections) {
    if (objects.length >= MAX_PLAN_OBJECTS) break
    if (scene.syncAnchor && detection.origin === 'user' && detection.label === scene.syncAnchor.label &&
        Math.hypot(detection.worldPos.x - scene.syncAnchor.position.x, detection.worldPos.z - scene.syncAnchor.position.z) < .02) continue
    if (detection.sceneObjectId) adopted.add(detection.sceneObjectId)
    const [u, v] = planPointOf(detection.worldPos)
    const name = detection.facts?.name
    objects.push({
      ...(detection.objectId ? { objectId: detection.objectId } : {}),
      label: detection.label.trim() || 'object',
      ...(name ? { name } : {}),
      u, v, z: round3(detection.worldPos.y),
      ...(detection.origin ? { origin: detection.origin } : {}),
      ...(detection.sceneObjectId ? { sceneObjectId: detection.sceneObjectId } : {}),
      ...(detection.obb ? { footprint: boxFootprint(detection.obb), footprintBasis: detection.obb.basis } : {}),
    })
  }
  for (const volume of scene.volumes) {
    if (objects.length >= MAX_PLAN_OBJECTS) break
    if (adopted.has(volume.id)) continue
    const [u, v] = planPointOf(volume.center)
    objects.push({
      label: volume.label ?? 'object', u, v, z: round3(volume.center.y), origin: 'scene', sceneObjectId: volume.id,
      footprint: boxFootprint(volume), footprintBasis: 'scene-volume',
    })
  }

  const section = scene.measuredMesh && scene.measuredMesh.epoch === scene.measuredEpoch && floorZ !== null
    ? meshSection(scene.measuredMesh, floorZ, ceilingZ) : undefined
  const extent = scene.planes.find(p => p.questExtent)
  const notice = recovered
    ? '. Estimated outline from a closed wall loop. Native mesh confirms the floor and ceiling levels. No floor contour was supplied.' +
      (recovered.meshFit ? ' Mesh returns corroborate adjusted wall extents.' : '') +
      (recovered.meshFit?.rescanEdge !== undefined ? ' One occluded side of a narrow pier relies on its wall plane alone. Rescan that side.' : '')
    : !extent ? '' : extent.outline.length
      ? '. Estimated floor outline from a closed wall loop. Quest supplied only the floor bounds.'
      : '. Quest supplied only the floor bounds and the walls did not establish a single room. Rescan the floor and walls.'
  const areaM2 = round2(rooms.reduce((sum, room) => sum + room.areaM2, 0))
  return {
    schemaVersion: 1,
    tool: 'scene-planes',
    disclaimer: SCENE_PLAN_DISCLAIMER + notice,
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    floorZ: floorZ === null ? null : round3(floorZ),
    ceilingZ: ceilingZ === null ? null : round3(ceilingZ),
    ceilingHeightM: ceilingZ === null || floorZ === null ? null : round3(ceilingZ - floorZ),
    areaM2: rooms.length ? areaM2 : null,
    perimeterM: rooms.length ? round2(perimeter) : null,
    ...(missingCoverage.length ? { missingCoverage } : {}),
    ...(scene.poseSupport ? { poseSupport: scene.poseSupport } : {}),
    wallCount: walls.length,
    walls,
    rooms,
    ...(scene.source ? { source: scene.source } : {}),
    ...(scene.measuredEpoch === undefined ? {} : { measuredEpoch: scene.measuredEpoch }),
    ...(scene.syncAnchor ? {syncAnchor:scene.syncAnchor} : {}),
    ...(section ? {section} : {}),
    openings,
    objects,
  }
}

export interface ScenePlanRunOptions {
  /** The scan's upload sidecar, parsed. */
  sidecar: Record<string, unknown>
  /** Where the plan JSON lands (<SCANS>/<base>.floor-plan.json). */
  outputJsonPath: string
  /** Where the plan SVG lands (<SCANS>/<base>.floor-plan.svg). */
  outputSvgPath: string
  /** Where the manifest is written (defaults next to outputJsonPath). */
  manifestPath?: string
  provenance?: { sessionId?: string; scanId?: string }
}

/** Writes `text` to `path` through a temp file beside it, so a reader never finds half a file. */
async function writeWhole(path: string, text: string): Promise<void> {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await fs.writeFile(tmp, text)
    await replaceFile(tmp, path)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/**
 * The floor plan of a scan from its scene planes (see the header): `<base>.floor-plan.json`, `.svg` and the manifest,
 * `tool: 'scene-planes'`. A sidecar with no floor or wall plane is a skip that says so, and writes no plan.
 */
export async function floorPlanFromScenePlanes(opts: ScenePlanRunOptions): Promise<FloorPlanResult> {
  const started = Date.now()
  const manifestPath = opts.manifestPath
    ?? opts.outputJsonPath.replace(/\.floor-plan\.json$/, '') + '.floor-plan.manifest.json'
  const baseManifest: FloorPlanManifest = {
    schemaVersion: 1,
    tool: 'scene-planes',
    status: 'error',
    createdAt: new Date().toISOString(),
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
  }
  const scene = scenePlanSource(opts.sidecar)
  if (!scene) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'skipped',
      skippedReason: 'the scan has no floor or wall plane from the AR runtime',
      remediation: 'Scan with plane detection on (Quest: run Space Setup; Android: move the phone slowly over the floor and walls), then export again.',
    }, 0, 'floor-plan (scene planes): no floor or wall plane')
  }
  const plan = buildScenePlan(scene)
  try {
    // Drawn before either file is written, so a plan that cannot be drawn leaves the last plan's two files as they were.
    const svg = renderFloorPlanSvg(plan)
    await writeWhole(opts.outputJsonPath, `${JSON.stringify(plan, null, 2)}\n`)
    await writeWhole(opts.outputSvgPath, `${svg}\n`)
  } catch (err) {
    return _finish(manifestPath, {
      ...baseManifest,
      status: 'error',
      error: `the scene-plane floor plan could not be written: ${err instanceof Error ? err.message : String(err)}`,
      timing: { elapsedMs: Date.now() - started },
    }, 3, String(err))
  }
  const manifest: FloorPlanManifest = {
    ...baseManifest,
    status: 'ok',
    planPath: baseName(opts.outputJsonPath),
    svgPath: baseName(opts.outputSvgPath),
    ...(plan.areaM2 !== null ? { areaM2: plan.areaM2 } : {}),
    wallCount: plan.wallCount,
    roomCount: plan.rooms.length,
    ...(plan.ceilingHeightM !== null ? { ceilingHeightM: plan.ceilingHeightM } : {}),
    ...(plan.missingCoverage ? { missingCoverage: plan.missingCoverage } : {}),
    ...(plan.poseSupport ? { poseSupport: plan.poseSupport } : {}),
    disclaimer: plan.disclaimer,
    units: 'm',
    frame: 'scan',
    scene: {
      ...(scene.source ? { source: scene.source } : {}),
      planeCount: scene.planes.length,
      floorPlanes: scene.planes.filter((p) => p.label === 'floor').length,
      wallPlanes: scene.planes.filter((p) => p.label === 'wall').length,
      openings: plan.openings?.length ?? 0,
      objects: plan.objects?.length ?? 0,
    },
    timing: { elapsedMs: Date.now() - started },
  }
  await writeRunnerManifest(manifestPath, manifest, 'floor-plan')
  return {
    status: 'ok',
    manifest,
    planJsonPath: opts.outputJsonPath,
    planSvgPath: opts.outputSvgPath,
    ...(plan.areaM2 !== null ? { areaM2: plan.areaM2 } : {}),
    wallCount: plan.wallCount,
    log: '',
    exitCode: 0,
  }
}

/** Whether an upload sidecar's text has a floor or a wall plane: the uploads that queue a scene-plane floor plan. */
export function sidecarHasRoomPlanes(text: string | null | undefined): boolean {
  if (!text) return false
  try {
    const parsed: unknown = JSON.parse(text)
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && scenePlanSource(parsed as Record<string, unknown>) !== null
  } catch {
    return false
  }
}
