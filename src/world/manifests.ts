/**
 * Pipeline-stage manifest envelope + the per-tool manifests that extend it.
 *
 * Every background pipeline stage (splat-train, splat-detect, splat-finish)
 * writes a `<base>.splat-<stage>.manifest.json` sidecar next to a scan (e.g.
 * `<base>.splat-train.manifest.json`). Both the
 * server drivers (splat_train.ts, splat_detect.ts, splat_finish.ts, all in
 * server/splat/) and the browser viewer (src/viewer/splat-layer.ts,
 * src/viewer/splat-detect-layer.ts) need the exact same shape.
 *
 * This file — not the three driver .ts files — is the single canonical
 * location for all four interfaces below, specifically so it can be
 * imported (even type-only) from browser code without pulling the server's
 * runtime API surface into the frontend's type-check graph: `tsc --noEmit`
 * (run by `npm run build`) type-checks a file's *entire* body once it enters
 * the program, `import type` only skips it for bundling/codegen — so a
 * browser file that type-imports straight from splat_train.ts would drag
 * its file and subprocess calls into a tsconfig.json program that has no
 * server runtime types (confirmed on the viewer files before this file
 * existed: 30+ "Cannot find name" errors surfaced from splat_train.ts and
 * splat_train_dataset.ts). Keeping these interfaces
 * here — dependency-free, no `node:*` imports — avoids that entirely.
 *
 * Per ADR 0001: extend PipelineManifestBase rather than declaring another
 * copy of the envelope — see
 * docs/factory/foundation-updates/0005-shared-manifest-envelope.md.
 */
import type { ScaleKind } from './scale-mode.ts'
import type { SplatPoseFrame } from './splat-frame.ts'

/** Who made an object: the vision model, a person by hand, or the runtime's scene (a Space Setup volume). */
export type ObjectOrigin = 'vision' | 'user' | 'scene'

/** Whether an object's box was measured (from the scene) or estimated from its 2D box. */
export type ObjectBoxBasis = 'scene-volume' | 'scene-mesh' | 'bbox-at-distance' | 'manual'

/** The AR runtime that reported a scene's planes, meshes and volumes. */
export type SceneSource = 'webxr' | 'arcore' | 'arkit' | 'meta-openxr' | 'roomplan'

export interface PipelineManifestBase {
  schemaVersion: number
  tool: string
  status: 'ok' | 'skipped' | 'error'
  createdAt: string
  timing?: { elapsedMs: number }
  skippedReason?: string
  remediation?: string
  error?: string
  sessionId?: string
  scanId?: string
}

/**
 * Torch backend a Python worker can be *asked* for.
 *
 * Defined here, not in either driver, because server/panoptic/panoptic_scan.ts
 * and server/lingbot-map/lingbot_map.ts resolve the same option against the
 * same `--device` flag on their workers — ADR 0001 wants one definition of
 * that, not the two this repo has been bitten by before. This file is the
 * right home for the same reason it holds the manifests: dependency-free and
 * free of `node:*` imports, so the viewer can read a manifest's device without
 * dragging a server driver into its type graph.
 *
 * There is deliberately no 'rocm' member. A ROCm torch reports
 * `torch.cuda.is_available() == True` and takes the device string "cuda" —
 * that is how ROCm works, so an AMD box asks for 'cuda' like every other GPU
 * and `torch.version.hip` is what tells them apart, which only the worker can
 * see. 'mps' is here because Apple Silicon was otherwise unreachable: the
 * workers' resolution used to be a cuda-or-cpu binary, so a Mac silently ran
 * on CPU. 'xpu' is here for the same reason on Intel GPUs, which torch reaches
 * through `torch.xpu` and not through 'cuda'.
 *
 * This list mirrors `scripts/_torch_device.py`'s `CHOICES`, which is also what
 * `lingbot_map_worker.py` pins its argparse `choices` to. Keep them in step.
 */
export const COMPUTE_DEVICES = ['auto', 'cpu', 'cuda', 'mps', 'xpu'] as const
export type ComputeDevice = (typeof COMPUTE_DEVICES)[number]

/** Narrow an operator-supplied string (an env var, typically) to the union. */
export function isComputeDevice(value: string): value is ComputeDevice {
  return (COMPUTE_DEVICES as readonly string[]).includes(value)
}

/**
 * An indexed CUDA device — `cuda:1` on a multi-GPU host.
 *
 * Separate from `ComputeDevice` because only *one* worker takes it:
 * `panoptic_worker.py --device` is free-form and `resolve_torch_device` honours
 * an index verbatim, while `lingbot_map_worker.py` pins
 * `choices=[auto,cpu,cuda,mps]`, where `cuda:1` is an argparse exit-2. Folding
 * both into one loose predicate would let a driver accept a value its own
 * worker rejects.
 */
export type IndexedCudaDevice = `cuda:${number}`
export function isIndexedCudaDevice(value: string): value is IndexedCudaDevice {
  return /^cuda:\d+$/.test(value)
}

/**
 * panoptic_scan.ts's manifest — the per-keyframe panoptic segmenter.
 *
 * Panoptic means every pixel gets exactly one label, so a run yields BOTH
 * discrete objects ("things": chair, table, lamp) and room surfaces ("stuff":
 * wall, floor, ceiling). They are counted separately here because they are
 * handled separately downstream: things become WorldDetections and flow into
 * `thing_match`, stuff does not. See `panoptic_segments.ts` for why.
 */
export interface PanopticScanManifest extends PipelineManifestBase {
  tool: 'panoptic'
  sessionDir: string
  /** The HF model id the worker loaded, echoed back for provenance. */
  model?: string
  /** Keyframes the worker actually segmented. */
  framesSegmented?: number
  /** Discrete-object segments kept across all frames, before fusion. */
  thingCount?: number
  /** Room-surface segments seen. Recorded, but never fed to thing_match. */
  stuffCount?: number
  /**
   * Whether a thing-label list was supplied.
   *
   * Without one the worker reports every segment as unknown, which is treated
   * as stuff — so `thingCount: 0` means "things were disabled", not "this room
   * has no objects". Those are very different, and indistinguishable without
   * this flag: a path typo silently produced the former once already.
   */
  thingLabelsUsed?: boolean
  /** Basename of the landed per-frame segment JSON, relative to the session dir. */
  segmentsPath?: string
  /**
   * Backend the worker reported actually using — 'cuda', 'cpu', 'mps', …
   *
   * Not derivable from `params.device`. 'auto' is resolved inside the worker,
   * and even an explicit request is downgraded when the backend is absent
   * (scripts/_torch_device.py's `resolve_torch_device` downgrades an
   * unreachable backend to CPU rather than raising). The gap matters
   * because the same job is ~0.7 s/frame on the 4080 and minutes per frame on
   * CPU, and until now a run's manifest could not answer "did this use the
   * GPU?" — leaving a user staring at a slow job with nowhere to look.
   *
   * Absent when the worker did not say: it predates the reporting contract, or
   * it died before picking one.
   */
  resolvedDevice?: string
  /**
   * Which vendor's stack that backend was — 'NVIDIA CUDA', 'AMD ROCm',
   * 'Apple MPS', 'CPU'. `resolvedDevice` cannot carry this: a ROCm torch runs
   * on the device string "cuda", so 'cuda' alone does not say whose GPU it was.
   * Same field lingbot_map_worker.py already writes as `params.deviceVendor`.
   */
  deviceVendor?: string
  params: {
    python: string
    panopticDir: string
    model: string
    maxFrames: number
    minSegmentPixels: number
    /**
     * The backend that was *requested*, verbatim. Typed `string` rather than
     * `ComputeDevice` on purpose: an unrecognised `PANOPTIC_DEVICE` is recorded
     * here as it was written and the run is skipped with a remediation, which
     * is only useful if the typo survives into the manifest.
     */
    device: string
  }
}

/**
 * panoptic_lift.ts's manifest — the 2D-segment-to-3D-position stage.
 *
 * Splitting this from `panoptic-scan` rather than folding it into that job is a
 * cost decision: the segmenter is a GPU pass over up to 64 keyframes, and its
 * `panoptic.segments.json` is already on disk. Re-tuning the depth policy must
 * not mean re-running Mask2Former.
 *
 * The three counts are the point of this manifest, not decoration. "A room with
 * 6 things" and "a room where 44 objects were seen and could not be placed" are
 * completely different facts about a scan, and without the split they look
 * identical from outside — the same failure `thingLabelsUsed` above exists to
 * prevent. On the one real session measured (sess-a7e2f642, 50 thing segments,
 * 5330 points, coverageScore 0.0027) the split is 4 confident / 7
 * low-confidence / 39 with no answer at all.
 */
export interface PanopticLiftManifest extends PipelineManifestBase {
  tool: 'panoptic-lift'
  sessionDir: string
  /** Thing segments read from the panoptic-scan sidecar. */
  segmentCount?: number
  /**
   * Segments that produced a trusted world position — at or above the
   * confidence floor. `confidentCount + undeterminedCount === segmentCount`;
   * those two partition the set and are the only pair that does.
   */
  confidentCount?: number
  /**
   * Determinate but below the floor: a position was computed and is not
   * trusted, so it is NOT published as a Thing.
   *
   * A SUBSET of `undeterminedCount`, not a third bucket beside it — it is also
   * the `'low-confidence'` entry in `reasons`. Adding all three together
   * double-counts (a real run read 6 + 5 + 44 against 50 segments, which is
   * what prompted this note).
   */
  lowConfidenceCount?: number
  /**
   * Segments that yielded no publishable position, for any reason. Exactly
   * partitioned by `reasons`, whose values sum to this.
   */
  undeterminedCount?: number
  /** Count per LiftReason, e.g. { 'no-geometry': 2, unsupported: 33 }. */
  reasons?: Record<string, number>
  /** Median confidence across the confident set. Absent when that set is empty. */
  medianConfidence?: number
  /** Points in the cloud the rays were cast against. */
  pointCount?: number
  /** Basename of the written detections sidecar, relative to the scans dir. */
  detectionsPath?: string
  /** Which artifact supplied the cloud, for provenance. */
  cloudSource?: string
  params: {
    minSegmentPixels: number
    minConfidence: number
    minDepthM: number
    maxDepthM: number
    minClusterPoints: number
  }
}

/**
 * floor_plan.ts's manifest — a 2D plan (walls, a room outline, area). `<base>.floor-plan.manifest.json`, beside
 * `<base>.floor-plan.json` (the plan, FloorPlanFile), `<base>.floor-plan.svg` (the plan drawn) and, where the worker wrote
 * one, `<base>.floor-plan.dxf` (the same drawing for CAD tools). Two tools draw one:
 *
 *   - `'floor-plan-worker'`: scripts/floor_plan_worker.py, from a scan's LingBot-Map point cloud. The driver fits the
 *     cloud to the keyframes' AR poses first, which sets its scale and which way is up (`fitCloudToSession` in
 *     server/floor_plan.ts). `params` and `alignment` say how.
 *   - `'scene-planes'`: `floorPlanFromScenePlanes` in server/floor_plan.ts, from the floor, wall, door and window planes
 *     the AR runtime reported (the upload sidecar's `sceneGraph`), with every object of the scan on it. Always in
 *     metres: a runtime's planes are. `scene` says what it was drawn from; there is no worker, so no `params`.
 *
 * Both are drawn in the capture's AR session frame (`frame: 'scan'`). `units` says what the numbers are in.
 * `areaM2`, `ceilingHeightM` and the plan's `lengthM` keep their names for every unit: they are metres only when
 * `units` is `'m'` or `'m-estimated'`. `disclaimer` is the plan file's own qualification, carried here so a reader of
 * the manifest alone has it.
 */
export interface FloorPlanManifest extends PipelineManifestBase {
  /** Partial camera overlap with a measured Quest floor, when alignment needs review. */
  poseSupport?: { inside: number; total: number }
  tool: 'floor-plan-worker' | 'scene-planes'
  /** Basename of the landed plan JSON (relative to SCANS_DIR), when 'ok'. */
  planPath?: string
  /** Basename of the landed plan SVG (relative to SCANS_DIR), when 'ok'. */
  svgPath?: string
  /**
   * Basename of the landed plan DXF (relative to SCANS_DIR), when 'ok'. ASCII R12, one drawing unit per plan unit,
   * X and Y as the plan JSON's. Absent when the run wrote none (`dxfSkippedReason` says why), and from a plan drawn
   * before the worker wrote one.
   */
  dxfPath?: string
  /**
   * Why an 'ok' plan has no DXF: the worker wrote none, or is a copy from before the DXF that does not accept
   * `--out-dxf`. The DXF is optional, so this is not a failure of the run.
   */
  dxfSkippedReason?: string
  /** Total area of the closed room outlines, in `units` squared. */
  areaM2?: number
  /** Wall segments the worker kept. */
  wallCount?: number
  /** Closed room outlines. The cloud worker returns at most one supported rectangle or hull. */
  roomCount?: number
  /** Floor to ceiling in `units`. Omitted if either surface is unsupported. */
  ceilingHeightM?: number
  /** Surfaces insufficiently observed, or walls insufficient to enclose a footprint. */
  missingCoverage?: Array<'floor' | 'ceiling' | 'walls'>
  /** "derived, not survey-grade", and the units. Present when 'ok'. */
  disclaimer?: string
  /**
   * What the numbers are in, when 'ok'. Absent from a plan drawn before the fit existed, whose numbers are in the
   * point cloud's own units.
   */
  units?: FloorPlanUnits
  /** The frame the plan is drawn in, when 'ok': `'scan'` is the capture's AR session frame, Y up. */
  frame?: 'scan' | 'cloud'
  /** How the cloud was fitted to the capture, when 'ok' ('floor-plan-worker'). */
  alignment?: FloorPlanAlignment
  /**
   * Doors and windows estimated from the keyframes' detections (server/floor_plan_openings.ts), the same list as the
   * plan JSON's `openings`. Present only when there is at least one: otherwise `openingsSkippedReason` says why, and the
   * plan files are what the worker drew.
   */
  openings?: FloorPlanEstimatedOpening[]
  /** Why an 'ok' plan names no opening. */
  openingsSkippedReason?: string
  /** What the openings were derived from, when there were door or window sightings with a pose to use. */
  openingsEvidence?: FloorPlanOpeningsEvidence
  /** A name for the room suggested by the objects inside its outline: the plan JSON's `rooms[0].suggestedName`. */
  roomName?: FloorPlanRoomName
  /** Why an 'ok' plan suggests no room name. */
  roomNameSkippedReason?: string
  /** What the openings and room name are, in words. Present when the plan has either. */
  estimatesNote?: string
  /** Why the SVG or DXF does not show the openings and room name the plan JSON has. Not a failure of the run. */
  estimatesDrawingSkippedReason?: string
  /** The worker run's parameters ('floor-plan-worker'). A 'scene-planes' plan runs no worker and has none. */
  params?: {
    python: string
    workerPath: string
    /** Shortest wall segment kept, in `units`. */
    minWallM: number
  }
  /** What a 'scene-planes' plan was drawn from. */
  scene?: FloorPlanSceneInput
}

/** The scene a 'scene-planes' plan was drawn from: the runtime, and how many of each thing it gave the plan. */
export interface FloorPlanSceneInput {
  /** The runtime the scan's sidecar names; absent when it names none this build knows. */
  source?: SceneSource
  /** Planes in the sidecar's sceneGraph, of any label. */
  planeCount: number
  floorPlanes: number
  wallPlanes: number
  /** Door and window planes. */
  openings: number
  /** Objects drawn: the scan's detections, and scene volumes no detection stands for. */
  objects: number
}

/**
 * The plan itself, `<base>.floor-plan.json`, as both tools write it (FloorPlanManifest says which). Plan coordinates
 * are (u, v) = (x, −z) of the scan frame when `frame` is `'scan'` and `upAxis` is `'y'`: looking down at the floor,
 * right-handed, so the plan is not a mirror image of the room, and back to the scan frame is (x, y, z) = (u, floorZ, −v).
 * The worker's field names are kept for both tools: a wall's `x1`, `y1`, `x2`, `y2` are plan u and v, and `floorZ` and
 * `ceilingZ` are heights on the up axis (y for a scan-frame plan).
 */
export interface FloorPlanFile {
  /** Partial camera overlap with a measured Quest floor, when alignment needs review. */
  poseSupport?: { inside: number; total: number }
  /** Present only for a single consistent native structural tracking segment. */
  measuredEpoch?: number
  syncAnchor?: import('../shared/room-sync.ts').SyncAnchor
  schemaVersion: 1
  tool: 'floor-plan-worker' | 'scene-planes'
  disclaimer: string
  units: FloorPlanUnits
  frame: 'scan' | 'cloud'
  upAxis: 'x' | 'y' | 'z'
  /** The worker's occupancy-grid cell. A 'scene-planes' plan has no grid. */
  gridCellM?: number
  /** Height of the floor on the up axis, or null without floor support. */
  floorZ: number | null
  /** Height of the ceiling on the up axis, or null without ceiling support. */
  ceilingZ: number | null
  /** Floor to ceiling. Null if either surface is unknown. */
  ceilingHeightM: number | null
  /** Total area and perimeter of `rooms`, or null without a supported outline. */
  areaM2: number | null
  perimeterM: number | null
  missingCoverage?: FloorPlanManifest['missingCoverage']
  wallCount: number
  walls: FloorPlanWall[]
  rooms: FloorPlanRoom[]
  /** The worker's cloud: all its points, and those in the wall band. */
  pointCount?: number
  bandPointCount?: number
  params?: { minWallM: number }
  possibleMultipleLevels?: boolean
  /** Cloud band or horizontal mesh cut above the floor, in plan units. */
  section?: { source?: 'mesh'; height: number; thickness: number; points: Array<[number, number]> }
  /** 'scene-planes': the runtime that reported the planes. */
  source?: SceneSource
  /** 'scene-planes': doors and windows, each a segment along its wall. */
  openings?: FloorPlanOpening[]
  /** 'scene-planes': the scan's objects (its detections, and scene volumes no detection stands for). */
  objects?: FloorPlanObject[]
}

/** One wall: a segment in plan coordinates and its length. A 'scene-planes' wall also names its plane and its height range. */
export interface FloorPlanWall {
  x1: number
  y1: number
  x2: number
  y2: number
  lengthM: number
  planeId?: string
  /** Bottom and top of the wall plane on the up axis. */
  bottomZ?: number
  topZ?: number
}

/** One room outline, closed, in plan coordinates. `'scene-plane'`: the floor plane's own outline. */
export interface FloorPlanRoom {
  polygon: Array<[number, number]>
  areaM2: number
  method: 'rectilinear' | 'supported-contour' | 'convex-hull' | 'scene-plane' | 'wall-loop'
  planeId?: string
  /** RoomPlan measured this floor, out to the room's walls. Any other 'scene-plane' is only the patch the runtime tracked. */
  measuredBy?: 'roomplan'
  /** Estimated from adjusted Quest wall extents. An occluded side needing another
   * observation runs from polygon[rescanEdge] to the next vertex, wrapping at the end. */
  meshFit?: { adjustedExtents: true; rescanEdge?: number }
}

/** A door or window plane, as a segment in plan coordinates like a wall, with the height range it spans. */
export interface FloorPlanOpening {
  /** `'door'` or `'window'`. A string for the same reason as FloorPlanEstimatedOpening.kind. */
  kind: string
  x1: number
  y1: number
  x2: number
  y2: number
  widthM: number
  bottomZ: number
  topZ: number
  planeId: string
  /** Index into `walls` of the wall it is in, when one is within a few centimetres and turned the same way. */
  wallIndex?: number
  /** A `'door'` that is an open doorway: RoomPlan found the way through and no door in it. Drawn as a gap. */
  doorless?: true
}

/** One object on the plan: its plan point, what it is called, and its footprint when it has a box. */
export interface FloorPlanObject {
  /** The GLB node's objectId; a scene volume no detection stands for has none. */
  objectId?: string
  label: string
  /** The object's specific name (its `name` fact), when it has one. */
  name?: string
  u: number
  v: number
  /** Height of the object's position on the up axis. */
  z: number
  origin?: ObjectOrigin
  sceneObjectId?: string
  /** The four corners of its box seen from above, in plan coordinates, when it has a box. */
  footprint?: Array<[number, number]>
  /** Whether that box was measured ('scene-volume', 'scene-mesh') or estimated ('bbox-at-distance', 'manual'). */
  footprintBasis?: ObjectBoxBasis
}

/**
 * What a floor plan's numbers are in, from what one unit of the scan's AR session is worth: as the scan's calibration
 * recorded it or, for a scan with no calibration, as the weakest of its posed keyframes' runtime stamps says.
 * `'m'`: metres, the AR runtime's contract (ScaleKind `'metric'`). `'m-estimated'`: approximate metres, the runtime's
 * own estimate (`'estimated-metric'`). `'session'`: the AR session's units, not known to be metres (`'arbitrary'`, or
 * a scan whose calibration and keyframes record no kind). `'cloud'`: the point cloud's own units, for a plan drawn
 * without the fit.
 */
export type FloorPlanUnits = 'm' | 'm-estimated' | 'session' | 'cloud'

/**
 * One door or window of a floor plan, estimated from camera detections projected onto the plan's walls
 * (src/shared/floor_plan_openings.ts). Not measured. Lengths and coordinates are in the plan's `units`.
 */
export interface FloorPlanEstimatedOpening {
  /**
   * What it is, one of `OpeningKind` (src/shared/floor_plan_openings.ts). A string here because this module is held
   * free of the DOM's global names, one of which is also a kind of opening (tests/unit/node/wp-s0-frame-schema.test.ts).
   */
  kind: string
  /** Index in the plan's `walls` of the longest wall segment on the opening's line. */
  wall: number
  /**
   * From that segment's (x1, y1), along it, to the opening's near end. Negative, or past the segment's length, when the
   * wall fit broke the wall at the opening or stopped short of it.
   */
  offset: number
  width: number
  /** The opening's two ends in plan coordinates. */
  x1: number
  y1: number
  x2: number
  y2: number
  /** 0 to 1. How well the sightings agree and how often a keyframe that had it in view named it; not a probability. */
  confidence: number
  /** The keyframe files whose detections support it. */
  supportingFrames: string[]
  /** One end was never inside a picture, so the opening may be wider than `width`. Absent otherwise. */
  widthTruncated?: boolean
  estimate: true
}

export type FloorPlanRoomNameValue = 'bedroom' | 'kitchen' | 'bathroom' | 'living room' | 'dining room' | 'office'

/** A room name suggested by the objects inside the room outline. A suggestion, not a statement of what the room is. */
export interface FloorPlanRoomName {
  name: FloorPlanRoomNameValue
  /** 0 to 1; not a probability. */
  confidence: number
  /** The labels that pointed to it. */
  objects: string[]
  estimate: true
}

/** The door and window detections a floor plan's openings were derived from. */
export interface FloorPlanOpeningsEvidence {
  /** The one producer whose detections are kept with a keyframe and an outline: panoptic-scan's segments. */
  source: 'panoptic-segments'
  /** Door and window outlines in the session's segments. */
  sightings: number
  /** Those that support a reported opening. */
  used: number
  /** The rest, by why. */
  rejected: Record<string, number>
}

/**
 * Which stored point cloud a LAS download is made from. `'lingbot-map'`: the session's LingBot-Map reconstruction
 * (`lingbot-map.point-cloud.ply`). `'live'`: the cloud the phone accumulated while scanning, the `point-cloud` node of
 * the scan's own GLB (src/export/gltf.ts).
 */
export type PointCloudSource = 'lingbot-map' | 'live'

/**
 * What a LAS download says about itself, as JSON in a variable length record (server/point_cloud_las.ts writes it, under
 * user id `companion-scan`, record 1). Not a sidecar: the file is made on request and nothing is stored. LAS has no
 * field for units, so this is where a file says what its numbers are.
 */
export interface PointCloudLasProvenance {
  schemaVersion: 1
  scanId: string
  sessionId?: string
  source: PointCloudSource
  /** Basename of the file the points were read from. */
  sourceFile: string
  estimate: 'estimated, not surveyed'
  /**
   * What one unit of these coordinates is worth, as a `ScaleKind`. `'arbitrary'` for a cloud left in LingBot-Map's own
   * units; `'unrecorded'` when neither the calibration nor the keyframes say.
   */
  scaleKind: ScaleKind | 'unrecorded'
  /** The same four answers a floor plan gives. */
  units: FloorPlanUnits
  /** True only for `units` `'m'`. An estimate of metres is not counted. */
  metric: boolean
  /** `scaleKind` and `units` in a sentence. */
  unitsNote: string
  /** `'scan'`: the capture's AR session frame, turned to Z up. `'cloud'`: LingBot-Map's own frame, as stored. */
  frame: 'scan' | 'cloud'
  /** How the file's axes relate to the frame. */
  axes: string
  /** `'camera'`: from the photographs. `'height-ramp'`: the scanner's blue-to-red colouring by height, not a photograph. */
  colour: 'camera' | 'height-ramp' | 'none'
  pointCount: number
  /** Points left out because a coordinate was not finite. */
  droppedPoints: number
  /** The fit that put a LingBot-Map cloud into the capture's AR session frame, when it was fitted. */
  alignment?: FloorPlanAlignment
  /** Why a LingBot-Map cloud was left in its own frame. */
  alignmentSkippedReason?: string
  /**
   * `'live'` only. `ScanQualitySummary.frameShifts` and `.mixedEpochs` as the sidecar holds them
   * (server/frame_epoch_fields.ts), each left out when not recorded, which does not mean there were none.
   */
  frameShifts?: number
  mixedEpochs?: boolean
  /** `'live'` only: set when the points may not share one frame. `units` and `metric` say nothing about that. */
  frameNote?: string
}

/** The similarity fit that put a LingBot-Map cloud into its capture's AR session frame (server/floor_plan.ts). */
export interface FloorPlanAlignment {
  /** Keyframes posed by both LingBot-Map and the AR runtime, paired by file name. */
  pairedFrames: number
  /** AR session units per LingBot-Map unit. */
  scale: number
  /** RMS camera-centre miss after the fit, in the AR session's units. */
  residual: number
  /** RMS angle between each fitted LingBot-Map camera and its AR camera, in degrees. */
  orientationResidualDeg: number
}

/**
 * What the opt-in sharpness filter did while building a splat training dataset
 * (`SPLAT_TRAIN_MIN_SHARPNESS`, server/splat/splat_frame_selection.ts). Sharpness
 * is the variance of the Laplacian, as photo and video ingest measure it.
 */
export interface SplatBlurFilterRecord {
  /** The threshold in force: a frame under it counts as blurred. */
  minSharpness: number
  /** Optional fraction of a sharper retained photo from the same view. */
  relativeSharpness?: number
  /** Only same-lens repeats with measured camera motion were candidates for removal. */
  motionOnly?: boolean
  /** The fewest measured frames the filter was allowed to leave. */
  minFrames: number
  /** Posed, readable keyframes the filter was offered. */
  offeredFrames: number
  /** Left out of the dataset. */
  droppedFrames: Array<{ file: string; reason: 'blurred'; sharpness: number }>
  /**
   * Blurred but used anyway: `coverage`, the sharpest blurred frame of a view that
   * had none measured at or over the threshold; `min-frames`, held back to reach `minFrames`.
   */
  keptBlurredFrames: Array<{ file: string; reason: 'coverage' | 'min-frames'; sharpness: number }>
  /** Could not be measured, so used as they are. They cover no view and do not count toward `minFrames`. */
  unmeasuredFrames: string[]
  /** Why nothing was filtered: an ingested session, or no frame could be measured. */
  skippedReason?: string
}

/**
 * How many of a dataset's frames a pose solver covered, for the keyframes whose records carry no capture-time pose
 * (photo and video ingest, mostly). Written by the splat dataset builder (server/splat/splat_train_dataset.ts) only when
 * some frame needed a solver's pose.
 *
 * LingBot-Map reconstructs a capped number of frames (16 by default on a 12 GB card), so its pose file can cover a small
 * share of a long walk. Training on that share alone used to pass silently as a splat of the walk's first seconds; the
 * builder now asks COLMAP for the rest first, and `partial` says why a run trained on a share anyway.
 */
export interface SplatPoseCoverage {
  /** Usable keyframes that needed a solver pose. */
  needed: number
  /** Of those, the ones the pose file covered. */
  posed: number
  /** The pose file they came from. */
  source: 'colmap.poses.json' | 'lingbot-map.poses.json'
  /**
   * Present when the run trained on poses that fall short: `posed` was under the floor, or the only solver that posed
   * these frames judged its own solve unusable. Why, in one sentence.
   */
  partial?: string
}

/**
 * How well a splat draws the frames its trainer kept out of training: a `splat-train` run on a
 * long enough walk holds out every 8th frame (server/splat/splat_holdout.ts). Raw scores, not colour-corrected
 * ones, so a trainer that reports the corrected kind does not compare. The spec is
 * docs/factory/24-capture-and-solve-lessons/0002-splat-quality-scores.md.
 */
export interface SplatHoldoutScores {
  /** One frame in `every` was kept out of training. */
  every: number
  heldOutFrames: number
  trainingFrames: number
  /** The keyframe files held out, when the trainer names them. */
  heldOutFiles?: string[]
  /** Largest mean absolute sRGB difference on a 4 by 4 grid across all checked views.
   * Zero-based dataset index and top-left raster coordinates. Mean is for that view. */
  detail?: { frameIndex: number; col: number; row: number; meanErrorPct: number; patchErrorPct: number }
  /**
   * The score of each check photo, measured by this server the same way for every build. `id` stands for the picture and
   * the size it was scored at, whatever position the camera was given, so two builds are compared on the photos both
   * have (src/shared/splat-compare.ts). Absent when the trainer left no pictures to measure.
   */
  photos?: Array<{ id: string; psnr: number; ssim: number }>
  /** On the held-out frames. Null when the trainer gives none (then `missing` names it). */
  psnr: number | null
  ssim: number | null
  lpips: number | null
  /** On the training frames, when the trainer reports them (SplatKit does). A wide gap means overfitting. */
  training?: { psnr: number | null; ssim: number | null }
  missing?: Array<'psnr' | 'ssim' | 'lpips'>
  computedBy: 'trainer' | 'server'
  /** Raw scores. Scan3D reports colour-corrected ones, so the two do not compare. */
  colourCorrected: false
  trainerVersion: string | null
}

/** splat_train.ts's manifest — the Brush CLI driver. */
export interface SplatTrainManifest extends PipelineManifestBase {
  tool: 'brush'
  /**
   * When it was trained, on a build a person put back (server/splat/splat_candidate.ts). `createdAt` is then moved
   * on to when it was put back, so what was derived from the build it replaced reads as older than it.
   */
  trainedAt?: string
  /** Fingerprint of checked input images, poses and lens data, for like-for-like retraining. */
  evaluationSet?: string
  sessionDir: string
  /** Basename of the landed .ply (relative to SCANS_DIR), when status is 'ok'. */
  plyPath?: string
  /** Basename of the compressed .ply, when Brush produced one. */
  compressedPlyPath?: string
  /** Number of gaussians in the exported PLY. */
  gaussianCount?: number
  /** Frames fed to the trainer. */
  frameCount?: number
  /**
   * The frame the splat stands in (./splat-frame.ts): the phone's session frame, the pose solver's, or both when its
   * pictures were posed two ways. Absent on a run from before it was recorded, which `splatPoseFrame` reads.
   */
  poseFrame?: SplatPoseFrame
  /** Present when the sharpness filter was on for this run's dataset. */
  blurFilter?: SplatBlurFilterRecord
  /** Present when some frame needed a pose solver's pose: how many it covered, and why a short share was used. */
  poseCoverage?: SplatPoseCoverage
  /** Present when frames were left out: how many carry a pose from another stretch of tracking than the set's. */
  otherEpochFrames?: number
  /** Set when the splat started from the phone's own depth (server/layers/depth_seed.ts): the points, and the keyframes they are from. */
  depthSeed?: { points: number; keyframes: number }
  /** Present when the run was asked for the pose-refine job's poses (server/colmap/pose_refine.ts). */
  refinedPoses?: RefinedPoseUse
  /** Present when the run held frames out (server/splat/splat_holdout.ts) and its trainer scored them. */
  holdout?: SplatHoldoutScores
  /** Asked for and not measured: why, in one sentence. Present instead of `holdout`, never beside it. */
  holdoutError?: string
  params: {
    brushBin: string
    device: string
    trainIters: number
    shDegree: number
    maxResolution: number
    evalEvery: number
  }
}

/** Whether a run that asked for refined poses got them. `reason` says why not. */
export interface RefinedPoseUse {
  used: boolean
  /** Dataset frames that were given a refined pose. The rest kept their recorded one. */
  frames: number
  reason?: string
}

/** Where the lens of a refinement came from, and so what COLMAP was allowed to change. */
export type PoseRefineIntrinsicsPolicy =
  /** Every frame reported fx and fy: the lens is held. */
  | 'calibrated'
  /**
   * Every frame reported its own fx and fy from a camera that refocuses, and they differ more than one held lens
   * allows: their median is the start, the focal length is solved and the principal point (their median) is held.
   */
  | 'reported'
  /** Only a vertical field of view: the focal length is a starting value and is solved. The principal point is the centre. */
  | 'fov-derived'
  /** No frame reported a lens: COLMAP's usual guess is the starting value and the focal length is solved. */
  | 'unknown'

export type PoseRefineRefusal =
  | 'too-few-points'
  | 'too-few-frames'
  /** The bundle adjustment diverged, or what it settled on does not explain the pictures. */
  | 'reprojection-too-high'
  /** The fit of the solved camera centres back to the recorded ones (`fitWithTrim`) refused; `fitReason` says how. */
  | 'fit-refused'
  | 'low-inlier-share'
  | 'focal-implausible'
  /** The recorded camera positions are too close together, for their noise, to fix the size of the model. */
  | 'size-undetermined'

/** What a refinement measured. A number is null when the run was refused before it could be measured. */
export interface PoseRefineMetrics {
  /** Posed frames given to COLMAP. */
  offered: number
  /** Of those, frames with enough triangulated observations for COLMAP to have said where they were. */
  observed: number
  /** Frames within the inlier gate and the turn limit of their recorded pose. */
  inliers: number
  /** `inliers / offered`. */
  inlierShare: number
  /** Triangulated points in the final model. */
  pointCount: number
  meanReprojectionPx: number | null
  /** RMS gap of the frames the size and shift were fitted from, in the session's own units. */
  fitRms: number | null
  /** Frames the fit left out. */
  fitTrimmed: number | null
  /** The standard error of the fitted size, as a fraction (`fitUncertainty`, server/register/sfm_fit.ts). */
  sizeStdError: number | null
  /** How far the inlier frames moved from their recorded position, session units. */
  medianMove: number | null
  maxMove: number | null
  medianTurnDeg: number | null
}

export interface PoseRefineThresholds {
  /** A solved camera farther than this from its recorded position is not an inlier, session units (metres when metric). */
  inlierGateM: number
  /** Least share of the observed frames that must be inliers. */
  minInlierShare: number
  /** Least share of the offered frames that must be inliers. */
  minOfferedShare: number
  minFrames: number
  minFrameObservations: number
  minPoints3D: number
  /** A solved camera turned more than this from its recorded orientation is not an inlier. */
  maxTurnDeg: number
  /** The mean reprojection error of the final model's points may not be above this, pixels. */
  maxMeanReprojectionPx: number
  /** For a lens that was solved from a reported field of view: the most the focal length may change, as a fraction. */
  maxFocalChange: number
  /** The most the standard error of the fitted size may be, as a fraction. */
  maxSizeStdError: number
}

/**
 * pose_refine.ts's manifest: capture poses refined with COLMAP and aligned back to the capture's own frame.
 *
 * `status` says whether the tool ran; `decision` says whether its answer is believed. A refused run is `status: 'ok'`
 * with `decision: 'refused'`: the recorded poses stay the only ones.
 */
export interface PoseRefineManifest extends PipelineManifestBase {
  tool: 'colmap'
  sessionDir: string
  decision?: 'accepted' | 'refused'
  refusal?: { reason: PoseRefineRefusal; fitReason?: string; message: string }
  /** Basename of the refined poses (relative to the session dir). Present only when accepted. */
  posesPath?: string
  pointCloudPath?: string
  /** The tracking epoch whose frames were refined. */
  epoch?: number
  /** What the recorded poses' unit is worth (`ScaleKind`), or `unstated` when no frame says. */
  units?: 'metric' | 'estimated-metric' | 'unstated' | 'arbitrary'
  intrinsics?: { policy: PoseRefineIntrinsicsPolicy; startFocalPx: number; solvedFocalPx: number | null }
  frames?: { records: number; offered: number; otherEpoch: number; unposed: number; unreadable: number; otherSize: number }
  matching?: { pairCount: number }
  /** A hash of every keyframe record and every keyframe's bytes, as solved. */
  inputFingerprint?: string
  metrics?: PoseRefineMetrics
  /** Offered frames that keep their recorded pose, and why. Empty or absent when refused: then every frame does. */
  keptRaw?: Array<{ file: string; reason: 'not-triangulated' | 'moved-too-far' | 'turned-too-far' }>
  thresholds: PoseRefineThresholds
  params: { colmapBin: string; featureType: string; matcherType: string; maxImageSize: number }
}

/**
 * colmap_poses.ts's manifest — the CPU structure-from-motion pose solver.
 *
 * Its outputs (`colmap.poses.json`, `colmap.point-cloud.ply`) intentionally
 * mirror LingBot-Map's, so `buildBrushDataset` reads either producer through
 * one code path (ADR 0001).
 */
export interface ColmapPosesManifest extends PipelineManifestBase {
  tool: 'colmap'
  sessionDir: string
  /** Basename of the written poses.json (relative to the session dir), when 'ok'. */
  posesPath?: string
  /** Basename of the sparse seed cloud, when points were triangulated. */
  pointCloudPath?: string
  /** Images COLMAP successfully registered. */
  registeredImages?: number
  /** Triangulated points in the sparse model. */
  pointCount?: number
  /** Keyframes offered to the solver. */
  frameCount?: number
  /**
   * The pre-rotation up direction estimated from the camera orientations, in
   * COLMAP's original world frame. Present only when the reconstruction was
   * gravity-aligned; absent means the cameras disagreed too much to tell.
   */
  upAxis?: [number, number, number]
  /** Whether the emitted poses/cloud were rotated so that up is +Y. */
  gravityAligned?: boolean
  params: {
    colmapBin: string
    featureType: string
    matcherType: string
    maxImageSize: number
  }
}

/**
 * The similarity transform that carries a splat out of structure-from-motion's arbitrary
 * frame and into a Place's metric project space.
 *
 * Why this type exists at all: monocular SfM reconstructs only *up to an unknown scale
 * factor* — COLMAP's output has no metres in it, sits at an arbitrary origin, and has an
 * arbitrary heading. A calibrated scan does have metres (ScanCalibration's two-point-ground
 * method carries a physically measured `separationM`). Those two facts were never connected,
 * which is why a trained splat could not be measured, placed beside its own mesh, or fused
 * with a second visit.
 *
 * The fit is Umeyama over a correspondence that already exists in the data: COLMAP's solved
 * camera centres and the calibrated session poses describe *the same physical camera path*,
 * once in arbitrary units and once in metres. Seven degrees of freedom (rotation 3,
 * translation 3, uniform scale 1) come out in closed form.
 *
 * Per ADR 0005's rule 3 — a status that claims verification must be backed by a measurement —
 * `residualM` is the RMS of the fitted correspondence in metres, and callers must treat a
 * large residual as "this fit is wrong", not as a number to display. `scale` is the single
 * most load-bearing field: it is what makes every downstream distance real.
 */
export interface SplatAlignManifest extends PipelineManifestBase {
  /**
   * Which of the two ways the metric frame was obtained.
   *
   * `'umeyama'` fits the solved camera path against a calibrated AR one and so
   * recovers all seven degrees of freedom. `'known-distance'` has no AR path to
   * fit against and recovers only what one measured length (plus, when the
   * solve found gravity, one up direction) can determine — read `determined`
   * before treating its `projectTransform` as a placement rather than a size.
   */
  tool: 'umeyama' | 'known-distance'
  /** Basename of the splat this transform applies to. */
  plyPath?: string
  /**
   * Row-major 4x4 mapping SfM space -> project space, scale already folded in. Column-major
   * would silently transpose against THREE.Matrix4.fromArray, so the convention is pinned
   * here and asserted in tests rather than left to the reader.
   */
  projectTransform?: number[]
  /**
   * The scan calibration's `sessionToProject` (column-major, as `ScanCalibration` stores it) that the fit mapped
   * through, on an `ok` run. With it the splat layer goes from the Place back to the scan frame by the same calibration
   * the fit used, not whatever the scan's sidecar holds later (server/layers/splat_layer.ts). Absent on a run from
   * before it was recorded.
   */
  sessionToProject?: number[]
  /** Uniform scale factor: multiply an SfM-space length by this to get metres. */
  scale?: number
  /** RMS fit residual in metres. Large = the correspondence disagreed; do not trust the fit. */
  residualM?: number
  /**
   * Which disagreement `residualM` measured. The two tiers have different
   * things to disagree about, and a reader comparing residuals across
   * manifests needs to know it is not comparing like with like.
   *
   * - `'camera-path'` — RMS over paired camera centres of (calibrated −
   *   fitted). The `'umeyama'` tier's residual, and the only one that measures
   *   all seven degrees of freedom at once.
   * - `'known-distance-cross-check'` — RMS over the supplied measured
   *   distances of (predicted − measured), with two or more spanning
   *   *different* pairs of viewpoints. Each such distance beyond the first is
   *   redundancy the scale did not get to absorb, so this measures the scale
   *   directly. The same pair measured twice is one constraint written twice,
   *   which the scale absorbs exactly, so it does not reach this source.
   * - `'viewpoint-scatter'` — RMS, in metres, of how far the frames claimed to
   *   share a viewpoint land from that viewpoint's centre. What is left when
   *   exactly one distance was measured, since the scale then fits it exactly
   *   and its own residual is arithmetic. It tests the grouping and the solve,
   *   not the tape reading.
   */
  residualSource?: 'camera-path' | 'known-distance-cross-check' | 'viewpoint-scatter'
  /** How many camera centres were paired to produce the fit. */
  correspondenceCount?: number
  /**
   * Which of the similarity's seven degrees of freedom this fit actually
   * pinned down. Absent on manifests written before the `'known-distance'` tier
   * existed, all of which were `'umeyama'` fits, i.e. all four true.
   *
   * The point of the field is that `projectTransform` is sixteen numbers
   * whether or not they mean anything: a `'known-distance'` frame still ships a
   * full 4x4, but its heading and origin are whatever the camera solve happened
   * to choose. Sizes and distances read off it are real; a bearing or a
   * position shared with another scan is not. A consumer that places one scan
   * beside another must check `heading` and `origin` here first — a scale-only
   * frame is exactly as arbitrary in those axes as no frame at all, so treating
   * it as a placement silently mis-registers the two.
   */
  determined?: {
    /** Lengths are in metres. False never ships — a fit without this is refused. */
    scale: boolean
    /** Which way is up is known, so the frame is not tilted by an unknown angle. */
    up: boolean
    /** Rotation about the up axis is known. False = the frame's bearing is arbitrary. */
    heading: boolean
    /** The origin is a known physical place, rather than wherever the solve put zero. */
    origin: boolean
  }
  /** Which calibration tier supplied the metric side — determines how much to trust `scale`. */
  calibrationMethod?: string
  /**
   * What one unit of the space this fit goes to is worth: the scan's unit for a camera-path fit, `'metric'` for a tape
   * measure. Absent on a run from before it was recorded, where the scan's own unit says.
   */
  scaleKind?: ScaleKind
  /**
   * The physically measured distance a `'known-distance'` fit rests on, in
   * metres, and the length it corresponded to in solve units. Recorded so the
   * scale can be re-derived (and audited) from the two numbers that produced
   * it; absent on `'umeyama'` fits, which rest on a whole camera path instead.
   */
  knownDistance?: {
    measuredM: number
    solvedSeparation: number
    /** How many measured distances backed the frame. 1 = scale exact, no cross-check. */
    measurementCount: number
  }
  params: {
    minCorrespondences: number
    maxResidualM: number
  }
}

/** splat_detect.ts's manifest — the splat_analyzer (OWLv2 detection) driver. */
export interface SplatDetectManifest extends PipelineManifestBase {
  tool: 'splat-analyzer'
  /**
   * What the detector ran on: the trained splat or, with none trained, LingBot's point cloud. Its boxes are in that one's
   * frame. Absent from older runs.
   */
  input?: 'splat' | 'lingbot-point-cloud'
  /** Basename of the landed interactions.json (relative to SCANS_DIR), when 'ok'. */
  interactionsPath?: string
  /** Number of detected interactive objects. */
  objectCount?: number
  /** The open-vocab prompt fed to the detector. */
  prompt: string
  params: {
    python: string
    detectDir: string
    hipVisibleDevices: string
    pointSplatSize: string
    quality: string
    renderer: string
    scoreThreshold?: string
    minVotes?: string
    minPeakScore?: string
  }
}

export interface SplatFinishSizes {
  inputBytes: number
  sogBytes?: number | null
  compressedBytes?: number | null
  /** The splat layer, `<base>.splat.glb`, when it was written. */
  splatGlbBytes?: number | null
}

/** What splat-finish's clean-up took out before it wrote the .sog and the compressed PLY. The .splat.ply keeps it all. */
export interface SplatCleanReport {
  /** 'skipped' or 'error': nothing was taken out and the small files hold the whole splat. */
  status: 'ok' | 'skipped' | 'error'
  /** Blobs in the trained splat. */
  inputCount?: number
  /** Blobs in the copy the small files were written from. */
  outputCount?: number
  /** Why nothing was taken out. */
  error?: string
}

/** splat_finish.ts's manifest — the @playcanvas/splat-transform driver. */
export interface SplatFinishManifest extends PipelineManifestBase {
  tool: 'splat-transform'
  /**
   * Basename of the landed .sog (relative to SCANS_DIR), when status is 'ok' and one was written: a splat too large
   * for the CPU gets none.
   */
  sogPath?: string
  /** Basename of the landed .compressed.ply, when status is 'ok'. */
  compressedPlyPath?: string
  /** Byte sizes of the input splat and both outputs (for UI ratios). */
  sizes?: SplatFinishSizes
  /** Number of gaussians in the input PLY. */
  gaussianCount?: number
  /** Present when the clean-up was on (SPLAT_FINISH_CLEAN=1). */
  clean?: SplatCleanReport
  /**
   * Basename of the splat layer (`<base>.splat.glb`, KHR_gaussian_splatting in the scan frame), when it was written.
   * The layer is a third output: the .sog and .compressed.ply are the editor's, so a layer that could not be made
   * leaves `status: 'ok'` and says why in `splatGlbError`.
   */
  splatGlbPath?: string
  splatGlbError?: string
  /** How the layer's node places the splat in the scan frame (server/layers/splat_layer.ts). */
  splatGlbPlacement?: 'capture' | 'aligned' | 'unaligned'
  params: {
    nodeBin: string
    cliPath: string
    /** What the .sog ran on: "cpu" or an adapter index ("auto" only when the run stopped before it chose). */
    gpu: string
    /** The adapter's name, when the run chose the GPU itself. */
    adapter?: string
    iterations: number
  }
}

/**
 * The depth-reconstruct job's manifest: the session's measured depth maps fused into the scan's lidar layer,
 * `<base>.lidar.glb` (server/layers/lidar_layer.ts).
 */
export interface DepthReconstructManifest extends PipelineManifestBase {
  tool: 'depth-fusion'
  params: {
    /** Edge of the cells the samples are merged in, metres. */
    voxelM: number
    /** Samples nearer or farther than these are left out, metres. */
    minRangeM: number
    maxRangeM: number
  }
  /** Basename of the layer file, when status is 'ok'. */
  layerPath?: string
  /** Points in the layer. */
  pointCount?: number
  /** Points that took a colour from a keyframe image; the rest are mid grey. */
  colouredPoints?: number
  /** True when the layer stopped taking new cells at its cap; the cells it has are whole. */
  truncated?: boolean
  keyframes?: {
    /** Lines of keyframes.jsonl that name a depth file. */
    withDepth: number
    /** Of those, the ones whose samples are in the layer. */
    used: number
    /** Why the rest are not, by reason. */
    skipped: Record<string, number>
  }
  /** The `source` of each depth map used: 'arkit', 'arcore', 'meta-environment-depth'. */
  depthSources?: string[]
  /**
   * What `_CONFIDENCE` is. No depth format here carries a per-sample confidence, so it is how many keyframes saw the
   * cell, as a fraction of `fullConfidenceViews` (server/layers/lidar_layer.ts).
   */
  confidence?: { source: 'multi-view-support'; fullConfidenceViews: number }
}

/**
 * `person_4d.ts`'s manifest — the 4D person capture driver.
 *
 * The **posed multi-view frame set** is the contract between capture and
 * processing, and this manifest is where its provenance is recorded. Both paths
 * produce that same artifact:
 *
 *  - one clip  → 4DAnyone synthesizes the views a camera array would have seen
 *  - N clips   → the real cameras already provide them, and 4DAnyone is skipped
 *
 * Recording which path ran is what makes the densifier swappable rather than a
 * dependency: nothing downstream of the frame set knows or cares which produced
 * it, and a future deformable trainer can replace the per-timestep step without
 * touching capture or playback.
 */
export interface Person4DManifest extends PipelineManifestBase {
  tool: '4d-capture'
  takeId: string
  /** How the views were obtained. 'densified' means 4DAnyone stood in for cameras. */
  viewSource?: 'densified' | 'multi-camera'
  /** Real clips in the take. 1 implies the densified path by construction. */
  clipCount: number
  /** Views per timestep fed to the trainer — real or synthesized. */
  viewCount?: number
  /** Timesteps trained; the sequence length. */
  frameCount?: number
  /** Playback rate of the sequence, distinct from the source clip's frame rate. */
  fps?: number
  durationMs?: number
  /** Directory under SCANS_DIR holding frame-NNNNN.sog, when status is 'ok'. */
  sequenceDir?: string
  /**
   * Worst inter-member residual at slice time, carried through from TakeSync.
   *
   * **Absent** when the take was unsynced — never defaulted to 0, which would
   * claim a measurement that was never made (ADR 0005 rule 3).
   */
  syncResidualMs?: number
  params: {
    host: string
    viewsPerLayer: number
    timestepFps: number
  }
}
