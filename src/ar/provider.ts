import type * as THREE from 'three'
import type { CameraIntrinsics } from '../shared/camera-intrinsics.ts'
import type { KeyframeExposure } from '../shared/keyframe-camera.ts'
import type { DepthRegistration, DepthSource } from '../shared/keyframe-depth.ts'
import type { TrackingStatus } from './tracking-quality.ts'
import type { PreflightVerdict } from './preflight.ts'
import type { AnchorCapability } from './anchors.ts'
import type { FrameDiscontinuity, TrackingDiagnostics } from './frame-epoch.ts'
import type { ScaleKind, ScaleMode } from '../world/scale-mode.ts'
import type { SceneGraphSummary } from '../world/types.ts'
import type { CameraFrame, CameraFrameOptions, CameraFrameSubscription } from './camera-frame-feed.ts'

/** 6-DoF camera pose from the AR runtime */
export interface Pose {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
}

/**
 * A single raw camera frame snapshot.
 * Pixels are RGBA, row-major, same dimensions as the camera feed.
 */
export interface RawFrame {
  pixels: Uint8ClampedArray
  width: number
  height: number
  pose: Pose
  timestamp: number
  /**
   * The frame epoch the pose was read in (see src/ar/frame-epoch.ts), stamped by the
   * provider in the same step as the pose so the two cannot disagree. Absent from a
   * provider with no epoch signal, which reads as epoch 0.
   */
  epoch?: number
  /**
   * The depth map measured for this same frame, when the caller asked for it (`CaptureRequest.depth`) and the runtime
   * could give one. Absent from a web runtime, from a device with no depth, and from a frame ARCore had none for yet.
   */
  depth?: RawDepth
  /**
   * The lens of these pixels, where the runtime knows it for the very picture: a WebXR session's own camera picture
   * (src/ar/webxr.ts). Absent elsewhere, and a consumer then derives it from `getCameraFovY()`.
   */
  intrinsics?: CameraIntrinsics
}

/** A depth map of one captured frame, in the frame's own orientation. */
export interface RawDepth {
  width: number
  height: number
  /** Metres, row-major. Zero or a non-finite number where there is no depth. */
  meters: Float32Array
  /** The colour camera's pinhole, from the frame's projection, in the pixels of the frame (`RawFrame.width` x `height`). */
  intrinsics: CameraIntrinsics
  registration: DepthRegistration
  source?: DepthSource
}

/** What a caller wants with a captured frame, beyond its pixels and pose. */
export interface CaptureRequest {
  /** Return the frame's depth map too, where the runtime has one. A runtime without depth ignores it. */
  depth?: boolean
}

/** What a runtime that encodes its own keyframes is asked for: the size and quality they are uploaded at. */
export interface KeyframeRequest extends CaptureRequest {
  /** The JPEG's long edge is at most this, in pixels. */
  maxLongEdgePx: number
  /** JPEG quality, 0 to 1. */
  quality: number
}

/** A camera frame the runtime resized and encoded itself, once, ready to upload as it is. */
export interface EncodedKeyframe {
  jpeg: Uint8Array
  /** The JPEG's size, in pixels. */
  width: number
  height: number
  /** The camera image's size before the resize. */
  sourceWidth: number
  sourceHeight: number
  /** As RawFrame's. */
  pose: Pose
  timestamp: number
  epoch?: number
  depth?: RawDepth
  /** The lens of this frame in the JPEG's pixels, as the runtime measured it. */
  intrinsics?: CameraIntrinsics
  exposure?: KeyframeExposure
  /** The motion blur the runtime estimates the picture has, in its pixels. Absent without an estimate. */
  motionBlurPx?: number
}

/** Result of a hit-test at normalised screen coords */
export interface HitResult {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
  distance: number
}

/**
 * One runtime frame inside a hit-test burst: what the hit test answered, and what the runtime said about
 * itself in that same frame. The provider reports the facts and `sampleTap()` (./tap-sampling.ts) judges them.
 */
export interface HitBurstFrame {
  /** The hit for this frame, or null when the runtime had none or no pose to measure it from. */
  hit: HitResult | null
  /** The camera pose of this frame, when the runtime gave one. The floor ray is cast from it. */
  pose?: Pose
  /**
   * The runtime's own tracking status for this frame, verbatim. `'UNKNOWN'` when it publishes none, and
   * `'NOT_AVAILABLE'` when the runtime gave no camera pose at all for the frame, which is the one thing a
   * runtime with no status of its own can say about tracking being lost.
   */
  status: string
  /** The runtime's reason beside the status (8th Wall documents INITIALIZING and UNSPECIFIED; see tracking-quality.ts), verbatim. */
  reason?: string
  /** The provider's running count of frame shifts, when it keeps one. A change inside a burst straddles a shift. */
  poseJumps?: number
}

/** The frames a hit-test burst saw, in order, with or without a hit. */
export interface HitBurst {
  frames: HitBurstFrame[]
}

/**
 * Told about each frame of a hit-test burst as it is recorded, with the milliseconds since the burst's first
 * frame (0 for the first). It is how a screen shows a tap still being read; it cannot change the burst, and a
 * listener that throws is ignored.
 */
export type BurstFrameListener = (frame: HitBurstFrame, elapsedMs: number) => void

/** Triangle geometry of one scene mesh, in the scan frame, for the GLB export and for raycasts. */
export interface SceneMeshGeometry {
  /** x, y, z per vertex, scan frame, metres. */
  positions: Float32Array
  /** Three vertex indices per triangle. */
  indices: Uint32Array
}

/**
 * Room structure from the AR runtime, in the scan frame (the frame of `getPose()` and of WorldDetection.worldPos).
 * Records keep stable ids while the runtime reports them; records it stops reporting stay in the snapshot (the
 * scan keeps what was seen). Built only when the runtime granted it; see ARProvider.sceneGraph. The WebXR one is
 * src/ar/xr-scene.ts, ARCore's src/ar/native-scene.ts.
 */
export interface SceneCapability {
  /** A horizontal floor explicitly classified in this tracking frame, never a height guess. */
  classifiedFloorY?(epoch: number): number | null
  /** The scene as it stands: planes, meshes (without vertices) and volumes. Cheap to call; returns a fresh copy. */
  snapshot(): SceneGraphSummary
  /** Geometry of one mesh by SceneMesh.id, or null when it has none (or it was too large to keep). */
  meshGeometry(id: string): SceneMeshGeometry | null
  counts(): { planes: number; meshes: number; volumes: number }
  /** True when the runtime can run its room setup now (Quest Space Setup through `initiateRoomCapture`, once per session). */
  readonly roomSetupAvailable: boolean
  /** Runs the runtime's room setup. Resolves true when it started; false when not available or refused. Never throws. */
  startRoomSetup(): Promise<boolean>
  /** Called after any plane, mesh or volume was added, changed or removed. Returns an unsubscribe. */
  onChange(listener: () => void): () => void
}

/**
 * Thin abstraction over 8th Wall, WebXR and the native ARKit / ARCore session so the rest of the app
 * doesn't care which AR runtime is active.
 *
 * The optional members are what the alignment flows read, and a flow decides by whether one is there: a provider that omits
 * a member says "no signal", and `epochOf()`, `calibrationEpochField()`, `calibrationTapSampler()` and `stampScale()` each work
 * without it. A provider that wraps another (`NativeARProvider` hands over to a web runtime when its native session cannot
 * start) forwards each optional member as the runtime it runs has it, and has none the runtime has not, so that what a flow
 * sees through the wrapper is what the runtime said. What each runtime gives is listed in the header of its file:
 * src/ar/eighthwall.ts, src/ar/webxr.ts and src/ar/native.ts.
 */
export interface ARProvider {
  /** Boot the AR session and attach it to the given canvas */
  start(canvas: HTMLCanvasElement): Promise<void>
  /** Tear down the AR session */
  stop(): void
  /**
   * Returns a promise that resolves with the very next camera frame.
   * Rejects if another capture is already pending or if no frame arrives before
   * `timeoutMs`, so the UI can recover instead of waiting forever.
   */
  captureFrame(timeoutMs?: number, request?: CaptureRequest): Promise<RawFrame>

  /**
   * Optional. A frame for a keyframe, resized and encoded by the runtime, with what it measured of the camera. Only the
   * native iOS runtime has it. The keyframe streamer (src/capture/keyframes.ts) then uploads the JPEG as it is, holds
   * back a blurred one and takes frames more densely. Without it, the streamer encodes captureFrame()'s pixels.
   */
  captureKeyframe?(request: KeyframeRequest, timeoutMs?: number): Promise<EncodedKeyframe>

  /**
   * Camera frames, each with the pose and projection it goes with, at up to `options.maxHz`: the feed the printed-marker
   * detector reads (src/ar/camera-frame-feed.ts has what a frame is, what the feed costs and what it never does).
   *
   * Optional. `EighthWallProvider` delivers, from the camera pixel array it already has for `captureFrame()` and at no cost
   * while nobody is subscribed. `WebXRProvider` answers with a subscription whose `status` is `'unsupported'` and says why, so
   * a flow can tell the person, and delivers nothing. A provider without the member is read as unsupported: the native
   * provider has none while its ScanAR session runs, and has the web runtime's after a hand-over (src/ar/native.ts).
   */
  onCameraFrame?(cb: (frame: CameraFrame) => void, options: CameraFrameOptions): CameraFrameSubscription
  /**
   * Synchronous hit-test at normalised screen coords (0–1, 0–1).
   * Returns null when no SLAM feature point is found beneath the coordinate.
   * Must not be called before `start()` resolves.
   */
  hitTest(x: number, y: number): HitResult | null

  /**
   * Hit-test the same screen point once per new runtime frame for `windowMs`, and report every frame it saw, so
   * a tap can be a median of many hits instead of one snapped sample.
   *
   * Optional. A provider without it is read with one hit by `sampleTap()`: the tap's `source` says `single-hit` and its scatter
   * is not measured. The native provider has none while its session runs, because a hit test over the bridge answers with no
   * frame to pair it with (its pose, status and time).
   *
   * Resolves with whatever frames it got, and never later than `windowMs` plus a bounded grace; resolves with no frames
   * when the session cannot run a burst, or when the runtime delivers none. Whatever it holds open (a hit-test source, a
   * pipeline module) is released before it resolves: when the window closes, when the runtime stops delivering frames
   * (every provider has a watchdog for that), and, where the runtime says so, when the session ends (WebXR's `end`
   * event; 8th Wall has no such hook and relies on the watchdog).
   */
  hitTestBurstAsync?(x: number, y: number, windowMs: number, onFrame?: BurstFrameListener): Promise<HitBurst>

  /**
   * Optional exact hit test, asked of the runtime rather than answered from a cache. A runtime
   * that can only answer inside a frame callback (WebXR) or over a bridge (native) implements
   * it. Callers that need the exact point (calibration) prefer it and fall back to hitTest().
   */
  hitTestAsync?(x: number, y: number): Promise<HitResult | null>

  /**
   * Sample SLAM feature-point world positions at a `gridSize×gridSize` grid
   * of normalised screen coordinates.  Returns all positions that resolve
   * against the live SLAM map.  Empty array on platforms without feature-
   * point access or before SLAM initialises.
   */
  featurePoints(gridSize?: number): Array<{ x: number; y: number; z: number }>

  /** Return the current camera pose without blocking. */
  getPose(): Pose
  /** Display projection in a 1000 × 1000 normalised canvas. Principal point included. */
  floorView?(): { pose: Pose; intrinsics: CameraIntrinsics } | null

  /**
   * Returns true once the AR runtime has produced a real pose.
   *
   * **This is "tracking has started", not "tracking is currently good."** The
   * doc here used to claim the latter ("locked on and tracking is stable") and
   * no implementation delivers it:
   * - `EighthWallProvider` returns `_slamReady`, set on the *first* pose and
   *   never cleared. 8th Wall reports a live `trackingStatus` (documented:
   *   `LIMITED` or `NORMAL`, https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule)
   *   which this method ignores, so a session that degrades to `LIMITED`
   *   still reports tracking here.
   * - `WebXRProvider` returns `session !== null && _haveRealProjection`,
   *   i.e. the same "a usable pose has arrived at least once".
   *
   * Callers that need *current* tracking quality do not get it from this; they
   * read `trackingStatus()` below, which is the runtime's own live status.
   * `QualityMonitor.tick()` and `KeyframeStreamer._tick()` both do.
   */
  isTracking(): boolean

  /**
   * The runtime's OWN live tracking status — the thing `isTracking()` above
   * explains it cannot give you.
   *
   * 8th Wall publishes this on every reality frame. `WebXRProvider` has no status
   * of its own, so it derives one from what WebXR does report: a frame with no
   * viewer pose reads `'NOT_AVAILABLE'`, a pose whose position is emulated
   * (`XRPose.emulatedPosition`) reads `'LIMITED'`, any other pose `'NORMAL'`, and it
   * is `'UNKNOWN'` before its first frame. Use `trackingIsUsable()`
   * (`src/ar/tracking-quality.ts`) to judge it rather than comparing strings at
   * call sites, so every caller agrees on what counts as degraded.
   */
  trackingStatus(): TrackingStatus

  /**
   * What one unit of this session's coordinates is worth: `'metric'` (WebXR, and the native plugin),
   * `'arbitrary'` (8th Wall in its default responsive scale, or in absolute scale the engine did not
   * take) or `'estimated-metric'` (8th Wall in absolute scale, once tracking is NORMAL; before that it
   * is `'arbitrary'`). See `src/world/scale-mode.ts` for what each of them claims and does not claim.
   * `since`: see `scaleMode()`.
   *
   * Everything in the app that says "metres" (the separation check, the 0.15 m tolerance, a distance on
   * screen) is only as true as this. Optional so a provider that cannot say simply omits it, and a
   * caller then has nothing to stamp. The measurement probe planned for device experiment DX1 reads
   * this by duck typing, so keep the name.
   */
  scaleKind?(since?: number): ScaleKind

  /**
   * Whether a metric unit is in force: true for a runtime that is metric by contract, and for 8th Wall
   * in absolute scale once tracking is NORMAL. False for 8th Wall in responsive scale (its unit never
   * becomes metric, so there is nothing to wait for), before an absolute start is NORMAL, and when
   * absolute scale was asked for and the engine did not take it.
   *
   * The engine documents no separate "scale is ready" signal. The nearest one it documents is the
   * tracking status that the Coaching Overlay follows
   * (https://info.nianticspatial.com/blog/introducing-absolute-scale), so NORMAL is used, and that it
   * means the estimate has settled is adopted, not measured (ADR 0005 rule 5).
   */
  scaleReady?(): boolean

  /**
   * Which configuration produced this session's unit, as the string stored beside a calibration. The
   * provenance behind `scaleKind()`: the kind is always `scaleKindOfMode()` of this.
   *
   * `since` is a `performance.now()` reading taken before a calibration flow began. The 8th Wall
   * provider notes the tracking status at every position its `hitTest()` measures, so when `since` is
   * given it reports `'absolute-notready'` for a flow that measured a point before the scale was ready,
   * even when the status is NORMAL by the time the flow ends. Without it the answer is the unit at this
   * instant. Runtimes whose unit does not depend on tracking ignore it.
   */
  scaleMode?(since?: number): ScaleMode

  /**
   * Vertical field-of-view in degrees for the AR camera.
   *
   * Used to reconstruct a Three.js PerspectiveCamera from the SLAM pose when
   * the Threejs pipeline module is not loaded — and, the consumer this doc
   * omitted, written into every keyframe's `intrinsics.fovYDeg` by
   * `KeyframeStreamer` and by `pose-track.ts`. `deriveIntrinsics()` in
   * `server/splat/splat_train_dataset.ts` turns that into the `fl_x`/`fl_y`
   * of the Brush training dataset, so an implementation's fallback constant
   * does not stay local to the viewer: it reaches reconstruction looking like
   * a measured focal length. `EighthWallProvider` reads it from the engine's
   * `reality.intrinsics` projection on every frame that carries one
   * (`projectionFovYDeg`, src/shared/pose-math.ts), and answers its 60°
   * fallback only until the first such frame.
   */
  getCameraFovY(): number

  /**
   * Viewport aspect ratio (width / height) at the time XR was started.
   */
  getCameraAspect(): number

  /**
   * Runtime anchors, where this runtime can hold them (`WebXRProvider` when the browser granted the 'anchors' feature).
   * Undefined everywhere else, and a caller must work without it: an optional accelerator, never the foundation of the
   * Place frame. See src/ar/anchors.ts, and `tryCreateAnchor` there for the call that cannot stall or throw.
   */
  readonly anchors?: AnchorCapability

  /**
   * The runtime's knowledge of the room (planes, meshes, bounded volumes with their semantic labels), where this
   * runtime gives it: `WebXRProvider` when the browser granted 'plane-detection' or 'mesh-detection' (Quest Browser
   * reads Space Setup), the native ARCore provider (planes). Undefined everywhere else. See SceneCapability.
   */
  readonly sceneGraph?: SceneCapability

  /**
   * Subscribe to this runtime's own preflight verdict — "did AR actually start
   * working", answered on a timer rather than by a return value.
   *
   * Optional, and only implemented by a runtime that has the signal.
   * `EighthWallProvider` does: it already ran a 5 s "pose not received" timer
   * for a console warning, and that timer is now what produces the verdict, so
   * this is a second reader of one existing signal rather than a competing
   * notion of readiness (see `src/ar/preflight.ts`). `WebXRProvider` omits it —
   * its equivalent failure is a `requestSession()` rejection, which the caller
   * already has in hand and classifies with `startFailureVerdict()`.
   *
   * The callback may fire more than once: a late pose re-reports `'ready'`, so
   * a UI that warned at 5 s can take the warning back at 8 s.
   */
  onPreflightVerdict?(cb: (verdict: PreflightVerdict) => void): void

  /**
   * A live, world-locked Three.js scene the caller can add/remove objects to
   * (e.g. the calibration decal) — null until start() has set one up, and
   * only implemented by providers that maintain a Three.js scene graph
   * (both WebXRProvider and EighthWallProvider do; a provider without one
   * simply omits this method).
   */
  getScene?(): THREE.Scene | null
  /**
   * Live tracking health, for on-screen diagnostics.
   *
   * `poseJumps` counts steps where the camera moved or turned by more than smooth
   * motion explains, the runtime's own reports that its origin moved, and, where
   * the runtime holds anchors (`anchors`, below), a step of one by at least the
   * epoch rule's threshold — the signature of SLAM redefining its own origin.
   * When that happens every world-locked object shifts together and any
   * previously harvested points are left in a frame that no longer exists, which
   * is otherwise undetectable from inside the app: the pose keeps updating and
   * the status can stay NORMAL throughout. `epoch` is the broader count: it also
   * includes tracking that came back after a relocalization, resumes, and an
   * anchor the runtime gave up on, which are suspect rather than measured
   * (see src/ar/frame-epoch.ts).
   *
   * `reason` is the runtime's own account of why `status` is what it is, when the
   * runtime gives one: 8th Wall publishes `trackingReason` beside `trackingStatus`, and the
   * provider passes it through as the engine spelled it. The documentation lists `INITIALIZING`
   * and `UNSPECIFIED` (https://8thwall.org/docs/api/engine/xrcontroller/pipelinemodule); the
   * other names this app treats as unstable (`RELOCALIZING`, `TOO_MUCH_MOTION`,
   * `NOT_ENOUGH_TEXTURE`, and the native layers' `EXCESSIVE_MOTION` and `INSUFFICIENT_FEATURES`: the
   * one set in tracking-reasons.ts) are handled in case the engine reports them, and DX4 logs which
   * ones a phone does. Absent where the runtime has none.
   * The floor guide uses this for recovery hints. The `?debug=probe` line (src/capture/probe-log.ts) records
   * it, so that a run which saw a frame shift can say what tracking reported at the time.
   *
   * Optional so a provider without the notion simply omits it.
   */
  getTrackingDiagnostics?(): TrackingDiagnostics
  /** Elapsed time since this runtime supplied a usable, non-repeated pose.
   * Sampling the point cloud or reading a cached pose must never reset this clock. */
  getPoseAgeMs?(): number | null

  /**
   * The frame epoch the runtime is in: a number that goes up by one at each
   * discontinuity, where the runtime may have redefined its coordinate frame
   * (src/ar/frame-epoch.ts). Points, poses and keyframes recorded in different
   * epochs are not in one frame.
   *
   * Optional: a provider with no signal omits it and reads as epoch 0 for the
   * whole session. Read it with `epochOf()`, not by calling this directly. A
   * calibration records the epoch it was made in only for a provider that has
   * this (`calibrationEpochField()`): absent is "no signal", and 0 is an epoch.
   */
  getFrameEpoch?(): number

  /**
   * Call `cb` at each discontinuity, with the event that began the new epoch.
   * Returns the function that stops the callbacks. Any number of subscribers; one
   * that throws is logged and does not stop the others.
   *
   * Optional, like `getFrameEpoch()`: a provider with no signal never fires.
   *
   * Attached before `start()` (src/main.ts), so a provider that can hand over to another runtime keeps its listeners and
   * subscribes them to the one that takes over.
   */
  onFrameDiscontinuity?(cb: (event: FrameDiscontinuity) => void): () => void
}
