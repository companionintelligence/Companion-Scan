/**
 * WebXR immersive-ar provider.
 *
 * The first web runtime where the browser has an immersive AR session (./runtime-select.ts webRuntimeOrder): Chrome on
 * Android over ARCore, headset browsers. Hit-testing uses the WebXR hit-test API.
 *
 * Camera images come from the session itself where the browser grants `camera-access` (./webxr-camera-image.ts): the
 * picture the runtime tracks against, so it has the view's pose and its intrinsics. Where it is not granted (a headset
 * browser, a browser without the module), they come from a companion getUserMedia() video stream, whose pictures are
 * not matched to the pose. On a phone with 8th Wall to turn to, such a session is given up instead (`requireCameraImage`).
 *
 * The companion stream is watched for staleness, not just presence: on some
 * devices (observed on a Lume Pad 2 / ARCore / Chrome 151) the getUserMedia
 * track and the XR session's own camera use can contend for the physical
 * camera, and the video element keeps reporting HAVE_CURRENT_DATA while
 * silently frozen on the last decoded frame. A capture is refused rather
 * than re-encoding that frame — see docs/factory/04-capture-path-truthfulness/
 * 0005-webxr-stale-camera-frame.md.
 *
 * A THREE.WebGLRenderer is bound to the session's own WebGL2 context so the
 * calibration decal (and anything else world-locked) can render on top of
 * the passthrough — via renderer.xr.setSession(), not hand-rolled framebuffer
 * binding, so Three.js's own well-tested XR machinery owns the frame loop,
 * viewport, and XRWebGLLayer wiring instead of us re-deriving it. This is
 * the less-proven half of the calibration-decal work (the 8th Wall side has
 * a working in-repo reference; this doesn't) — needs verification on a real
 * WebXR device, not just review.
 *
 * On a headset (wave 19, 0002) the browser may draw no `dom-overlay`. If the page's HUD disappears,
 * a world-locked panel (./xr-session-panel.ts) shows the scanner's status and presses its controls
 * on a controller's trigger or a hand's pinch. And the viewer pose and the view's projection are the eyes', not the
 * camera's that `getUserMedia` opens: with a measured camera model (./xr-camera-model.ts, `?camoffset=`, `?camfov=`)
 * a frame carries the camera's pose and field of view instead. With none, it keeps the eyes', and the panel says so.
 * A headset's captured image is the companion video's unless the session handed over its own, so its aspect is the
 * video's, and with a camera model a point on it is already where the capture camera's ray goes (no window cover-crop).
 *
 * Scene mode (headset probe or `?xrscene=on`, which /quest.html sets) asks for the room the headset already
 * knows: `plane-detection` and `mesh-detection` (Quest Space Setup), with nothing required. What the browser grants is
 * logged once as a `[webxr] session:` line, in either mode. The planes and meshes are read inside the XR frames (at most
 * every 100 ms) into `sceneGraph` (./xr-scene.ts), which outlives the session so an export after leaving AR still has
 * the room; when the session has no `hit-test`, the point cloud is filled from them instead of from the probe grid.
 */
import * as THREE from 'three'
import { WebXRDepth } from './xr-depth-points.ts'
import type { ARProvider, BurstFrameListener, HitBurst, HitResult, Pose, RawFrame, SceneCapability } from './provider'
import { collectBurst } from './hit-burst.ts'
import type { TrackingStatus } from './tracking-quality'
import {
  FrameEpochTracker,
  TRACKING_LOST_MESSAGE,
  type FrameDiscontinuity,
  type FrameDiscontinuityListener,
  type TrackingDiagnostics,
} from './frame-epoch.ts'
import type { ScaleKind, ScaleMode } from '../world/scale-mode'
import { DEFAULT_GRID_SIZE, DEFAULT_INTERVAL_MS as SCAN_INTERVAL_MS } from './scanner.ts'
import { imagePointToViewportPoint, type ImageHitTestContract, type ViewSize } from '../spatial/resolver.ts'
import { createWebXRAnchors, type AnchorCapability, type WebXRAnchors } from './anchors.ts'
import { forwardAnchorEvents } from './anchor-epochs.ts'
import { projectionAspect, projectionFovYDeg } from '../shared/pose-math.ts'
import { VIDEO_UNSEEN, frozenForMs, lookAtVideo, type VideoLiveness } from '../capture/video-liveness.ts'
import {
  HiddenSpell,
  capturePoseTooOld,
  failCaptures,
  queueCapture,
  settleCaptures,
  withPoseAge,
  type PendingCapture,
} from './provider-plumbing.ts'
import { CameraFrameFeed, unsupportedCameraFeed, type CameraFrame, type CameraFrameOptions, type CameraFrameSubscription } from './camera-frame-feed.ts'
import { headsetImportsOnly, isPicoHeadset } from '../shared/pico.ts'
import { CameraImageReader } from './webxr-camera-image.ts'
import { intrinsicsFromProjection, intrinsicsProblem } from './fiducial/tag-pose.ts'
import { XrSessionPanel, shouldShowSessionPanel } from './xr-session-panel.ts'
import type { PanelCameraState } from './xr-panel-layout.ts'
import { cameraPoseFromViewer, describeCameraModel, readCameraModel, type XrCameraModel } from './xr-camera-model.ts'
import { cameraImageGranted, cameraImageRefused, describeGrantedFeatures, isHandheldSession, xrSessionInit, xrSessionModeFrom } from './xr-session-features.ts'
import { createWebXRScene, type WebXRScene } from './xr-scene.ts'

/** The page's localStorage, or null where reading it throws (a private window, some WebViews). */
function pageStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * Probe grid subscribed against the viewer space, N x N. Imported rather than
 * restated so the scanner's contract and this provider's grid cannot drift.
 */
const HIT_GRID_N = DEFAULT_GRID_SIZE

/** Highest XR frame rate we size buffers for — Quest runs 72/90/120 Hz. */
const MAX_XR_FPS = 120

/** Rebuilds allowed while recovering a partially subscribed probe grid. */
const MAX_GRID_ATTEMPTS = 2

/**
 * How long one hitTestAsync() may wait for its XR frame. Once the session has ended
 * no frame callback runs, and the resolver awaits that promise, so it must not wait
 * forever.
 */
const HIT_TEST_TIMEOUT_MS = 1_000

// A second permission prompt can be hidden behind the immersive view. Bound
// both the request and first playback, without timing out a phone's visible prompt.
const HEADSET_CAMERA_TIMEOUT_MS = 10_000

/**
 * How long the companion camera stream's `currentTime` must stay frozen
 * before a capture is refused as stale. A live `getUserMedia` stream
 * perturbs `currentTime` every tick; a single stagnant sample could just be
 * two rAF ticks landing on the same decoded frame before the next one
 * arrives, so this requires stagnation across a margin of frames rather
 * than one — several hundred ms is unambiguous. See
 * docs/factory/04-capture-path-truthfulness/0005-webxr-stale-camera-frame.md.
 */
const VIDEO_STALL_THRESHOLD_MS = 500

/**
 * The tracking status a viewer pose says: none is `'NOT_AVAILABLE'`, an emulated one (`XRPose.emulatedPosition`, the
 * spec's way of answering after a tracking loss with the last known position) `'LIMITED'`, any other `'NORMAL'`.
 * `trackingStatus()` and the hit-test burst's frames both read a pose this way (FN-036), so a calibration burst cannot
 * pass through poses the scanner treats as degraded.
 */
export function statusOfViewerPose(viewerPose: XRViewerPose | null | undefined): TrackingStatus {
  return !viewerPose ? 'NOT_AVAILABLE' : viewerPose.emulatedPosition ? 'LIMITED' : 'NORMAL'
}

/**
 * One scanner interval of grid samples at the highest refresh rate we expect —
 * 0.75 s x 120 fps x 36 probes = 3240 — derived rather than hard-coded so it
 * tracks the scanner's cadence and the grid size. Sizing it from a 60 fps
 * assumption silently discarded ~37% of samples on a 120 Hz headset, and this
 * provider exists for Quest, which runs at 72/90/120.
 */
const MAX_RECENT_HIT_POINTS = Math.ceil(
  (SCAN_INTERVAL_MS / 1000) * MAX_XR_FPS * HIT_GRID_N * HIT_GRID_N,
)

/**
 * The most scene points handed to the point cloud in one frame, when the session has no hit-test: a room's planes and
 * meshes arrive over a few frames rather than in one, and never past the room left in the buffer.
 */
const SCENE_POINTS_PER_FRAME = 240

export interface WebXRProviderOptions {
  /** Pre-tap headset hint. Explicit xrscene in the address takes precedence. */
  preferScene?: boolean
  /**
   * Asked at each start: whether another runtime can take the scan if this browser gives the page no camera picture in AR.
   * Where it can, a handheld session without `camera-access` is ended and start() throws, because the companion stream's
   * pictures do not match the tracked pose. Absent, or answering no, the session runs on the companion stream.
   */
  requireCameraImage?: () => boolean
}

/** What start() throws for a session given up for want of a camera picture. The page reports it only if nothing takes over. */
export const NO_CAMERA_IMAGE_MESSAGE = 'This browser gives the page no camera picture in AR'

export class WebXRProvider implements ARProvider, ImageHitTestContract {
  private readonly options: WebXRProviderOptions
  private depth: WebXRDepth | null = null
  /** The start screen supplies and consumes a fresh choice for this start only. */
  takeDepthChoice?: () => boolean
  /** A review can start and end between two scanner polls. Check on every XR frame. */
  depthHeld?: () => boolean

  get depthState() { return this.depth?.state }
  stopDepth() { this.depth = null }
  /** Kept separate from hit tests, so this geometry never enters the live RTC feed. */
  takeDepthPoints(epoch: number) {
    const points = this.depth?.drain() ?? []
    if (!points.length || this.depthHeld?.() || this._xrStatus !== 'NORMAL' || this._epochs.epoch !== epoch ||
        (this.getPoseAgeMs() ?? Infinity) > 500) return []
    return points
  }

  /** Set while a session granted `camera-access` runs: it reads that session's own camera picture. */
  private cameraReader: CameraImageReader | null = null
  private _trackingOnly = false
  private _cameraTimedOut = false

  /** The headset can track poses and any granted scene data, but has no image source. */
  get trackingOnly(): boolean { return this._trackingOnly }
  /** Distinct from missing hardware. A new scan can retry camera access. */
  get cameraTimedOut(): boolean { return this._cameraTimedOut }
  /** Requesting the optional overlay does not mean the browser will show HTML controls in AR. */
  get requiresImmersiveControls(): boolean { return !!this.session && !this.session.domOverlayState }
  /** The frame feed over those pictures. Costs nothing with nobody subscribed. */
  private readonly cameraFeed = new CameraFrameFeed()
  private session: XRSession | null = null
  private sessionLost: ((handheld: boolean) => void) | null = null
  private refSpace: XRReferenceSpace | null = null
  private hitTestSources: XRHitTestSource[] = []
  private hitTestGridState: 'idle' | 'building' | 'ready' | 'failed' = 'idle'
  private viewerSpace: XRReferenceSpace | null = null
  private _fovY = 60
  private _aspect = 1
  private videoStream: MediaStream | null = null
  private videoEl: HTMLVideoElement | null = null
  private cancelCameraOpen: (() => void) | null = null
  private offscreen: OffscreenCanvas | null = null
  private offCtx: OffscreenCanvasRenderingContext2D | null = null
  /** Waiting `captureFrame()` calls (./provider-plumbing.ts). Normally one. */
  private captureQueue: PendingCapture[] = []
  private latestPose: Pose = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  }
  private renderer: THREE.WebGLRenderer | null = null
  private scene: THREE.Scene | null = null
  private decalCamera: THREE.PerspectiveCamera | null = null
  /**
   * Surface points sampled from the probe grid each frame, as a flat xyz ring
   * buffer. A plain array of {x,y,z} allocated up to 36 objects per frame
   * (~4300/s at 120 Hz), all garbage on the next drain — real GC pressure
   * inside an XR render loop. Objects are now materialised once per drain
   * instead, in featurePoints().
   */
  private _hitBuf = new Float32Array(MAX_RECENT_HIT_POINTS * 3)
  private _hitWrite = 0
  private _hitCount = 0
  /** Set once a viewer pose has yielded a real projection — see buildHitTestGrid(). */
  private _haveRealProjection = false
  /** Rebuild attempts spent recovering a partially subscribed grid. */
  private _gridAttempts = 0
  /** First subscription error seen, kept so the failure warning can name a cause. */
  private _gridError: unknown = null
  /** What the looks at `videoEl.currentTime` have seen (src/capture/video-liveness.ts), on the rAF clock (ms). */
  private _videoLiveness: VideoLiveness = VIDEO_UNSEEN
  /** Guards against overlapping re-acquire attempts while one is already in flight. */
  private _recoveringStream = false
  /** The session's runtime anchors; null until a session opens, when the browser did not grant them, and after stop(). */
  private anchorTracker: WebXRAnchors | null = null
  /**
   * Decides what counts as a frame shift and numbers the stretches of tracking between
   * them (src/ar/frame-epoch.ts). WebXR says outright when the origin moves (the reference
   * space's `reset` event) and when it cannot place the viewer (no viewer pose); this is
   * where those become epochs.
   */
  private _epochs = new FrameEpochTracker({}, { deferNotify: true })
  /** Derived each frame from the viewer pose; see `trackingStatus()`. */
  private _xrStatus: TrackingStatus = 'UNKNOWN'
  /**
   * The frame time (ms) of the last viewer pose whose position was really tracked (not
   * emulated). Null before the first. `latestPose` is as old as this once the runtime stops
   * giving tracked poses, because it goes on giving the last one it had.
   */
  private _poseAtMs: number | null = null
  private trackedAt: number | null = null
  getPoseAgeMs() { return this.trackedAt === null ? null : performance.now() - this.trackedAt }
  /** The frame time (ms) of the last XR frame seen, whatever it carried. Null before the first. */
  private _frameMs: number | null = null
  /**
   * Whether the session was last seen `hidden`, and since when on the page clock, so a return to view can be told from a
   * first look and can say how long it was away (./provider-plumbing.ts).
   */
  private _sessionVisibility = new HiddenSpell()
  /** Removes the listeners `_watchOrigin` added. */
  private _unwatch: Array<() => void> = []
  /** The in-session panel, on a session with no `dom-overlay` (./xr-session-panel.ts). Null otherwise. */
  private xrPanel: XrSessionPanel | null = null
  /** The headset camera's measured model, if this device has one (./xr-camera-model.ts). */
  private cameraModel: XrCameraModel | null = null
  /** A viewer pose with more than one view: a headset, whose views are the eyes and not the camera. */
  private _headMounted = false
  /**
   * The room structure of the last session that was granted it (./xr-scene.ts). It is kept when that session ends, so
   * an export made after leaving AR still has the room, and replaced when the next session starts.
   */
  private sceneTracker: WebXRScene | null = null
  /** Which reference space `refSpace` is: 'local-floor', or 'local' where the runtime has no floor. */
  private refSpaceType: 'local-floor' | 'local' | null = null

  constructor(options: WebXRProviderOptions = {}) {
    this.options = options
  }

  async start(canvas: HTMLCanvasElement): Promise<void> {
    if (!navigator.xr) throw new Error('WebXR not available')

    // requestSession() must run while the user gesture that triggered start()
    // is still active. Awaiting getUserMedia()'s permission prompt first burns
    // through that window, so requestSession() then rejects with
    // "SecurityError: ... requires user activation". Request the XR session
    // first, and set up the companion camera stream after.
    //
    // What is asked for depends on the mode selected before this tap (./xr-session-features.ts). In phone mode `hit-test` is
    // required and `dom-overlay`, `local-floor`, `anchors` and `camera-access` are optional: local-floor isn't implicitly
    // granted on every runtime (ARCore-backed Chrome in particular), and requiring it made Three.js's own
    // reference-space request in renderer.xr.setSession() below throw NotSupportedError; optional, a runtime that
    // truly lacks floor-relative tracking works through the 'local' fallback. 'anchors' is optional on purpose: a
    // browser that does not know it ignores it (WebXR Device API), and whether it was granted is read back in
    // createWebXRAnchors(). Without an explicit dom-overlay root the feature never activates and the entire HTML UI
    // is invisible inside the immersive session (HelloXR on iOS, Quest browser). Scene mode requires nothing.
    const mode = xrSessionModeFrom(globalThis.location?.search ?? '', this.options.preferScene)
    const useDepth = this.takeDepthChoice?.() === true
    const init = xrSessionInit(mode, document.body, useDepth)
    const session = await navigator.xr.requestSession('immersive-ar', init as XRSessionInit)
    console.log(`[webxr] session: ${describeGrantedFeatures(mode, init, session)}`)
    // An opaque display hides the room. End it before opening a companion camera or accepting tracked poses.
    if (session.environmentBlendMode === 'opaque') {
      await session.end().catch(() => {})
      throw new DOMException('The immersive display cannot show the room', 'NotSupportedError')
    }
    // Before anything is built on the session: a phone that will photograph through another runtime if it has to.
    if (isHandheldSession(session) && cameraImageRefused(session) && this.options.requireCameraImage?.()) {
      await session.end().catch(() => {})
      throw new Error(NO_CAMERA_IMAGE_MESSAGE)
    }
    this.session = session
    this.depth = useDepth ? new WebXRDepth(session) : null
    this.anchorTracker = createWebXRAnchors(session)
    // A new session is a new room frame: the last session's scene, kept for its export, gives way to this one's.
    this.sceneTracker?.dispose()
    this.sceneTracker = mode.scene
      ? createWebXRScene(session, { referenceSpace: () => this.refSpaceType ?? undefined })
      : null
    // What an anchor reports (a step, a handle given up) is a frame discontinuity, and the tracker numbers it like any other, or
    // adds it to the one it belongs to. The capability drops these listeners itself when the session ends.
    if (this.anchorTracker) {
      forwardAnchorEvents(this.anchorTracker, this._epochs, {
        onShift: (shift) => this._noteFrameShift(shift),
        log: (...args) => console.log('[webxr]', ...args),
      })
    }
    // The browser can end an immersive session without asking us: the user leaves AR,
    // or the runtime takes the display back. Nothing else here hears that.
    session.addEventListener('end', () => this.onSessionEnd(session))

    try {
      await this.setUpSession(canvas)
    } catch (e) {
      // A failed setup must not leave an immersive view and a live camera behind the error.
      if (this.session === session) this.stop()
      throw e
    }
  }

  /** Everything after the XR session exists: the camera pictures, the renderer and the frame loop. */
  private async setUpSession(canvas: HTMLCanvasElement): Promise<void> {
    // The session's own camera picture where it was granted. The companion stream is not opened beside it: the two can
    // contend for the camera.
    const granted = this.liveSession()
    const ownPicture = cameraImageGranted(granted)
    // A second camera prompt can hang behind the immersive display. The dedicated headset APK
    // may hide its brand. Preserve any XR images granted by the session, otherwise preview poses.
    this._trackingOnly = !ownPicture && granted.interactionMode === 'world-space' && headsetImportsOnly()
    if (!ownPicture && !this._trackingOnly) {
      const camera = await this.openCompanionCamera(granted)
      this.liveSession(granted)
      this._cameraTimedOut = camera === 'timeout'
      // Some glasses can track the room without exposing any colour camera.
      // Check the session, not its brand. A denied prompt or busy camera is
      // recoverable and must not silently turn a scan into a path-only save.
      this._trackingOnly = granted.interactionMode === 'world-space' && camera === 'absent'
    }
    const gl = canvas.getContext('webgl2', { xrCompatible: true }) as WebGL2RenderingContext

    // renderer.xr.setSession() below creates and installs its own XRWebGLLayer
    // via session.updateRenderState() internally — no separate call needed here.
    const renderer = new THREE.WebGLRenderer({ context: gl, canvas })
    this.renderer = renderer
    // Cleared to nothing each frame, so the camera shows through wherever nothing is drawn. Without the clear, the floor
    // grid of every frame piled up until it covered the room (seen on an Android tablet).
    renderer.setClearColor(0x000000, 0)
    renderer.xr.enabled = true
    // Three.js's WebXRManager requests its own reference space internally as
    // part of setSession() — separately from this.refSpace below, which
    // drives the decal camera pose. Its default type is 'local', which
    // NotSupportedError's on runtimes that only granted 'local-floor' (or
    // neither) as an optional feature above. Mirror the same
    // local-floor-then-local fallback this provider already uses for
    // this.refSpace so both requests agree on what the runtime actually
    // supports.
    renderer.xr.setReferenceSpaceType('local-floor')
    try {
      await renderer.xr.setSession(granted)
    } catch {
      renderer.xr.setReferenceSpaceType('local')
      await renderer.xr.setSession(this.liveSession(granted))
    }
    const session = this.liveSession(granted)
    this.scene = new THREE.Scene()
    this.decalCamera = new THREE.PerspectiveCamera()
    if (ownPicture) this.cameraReader = new CameraImageReader(renderer)
    this.cameraModel = readCameraModel(globalThis.location?.search ?? '', pageStorage())
    if (shouldShowSessionPanel(session, globalThis.location?.search ?? '')) {
      // The panel is an aid: a page that cannot build it still gets its session.
      try {
        this.xrPanel = new XrSessionPanel(this.scene, session, {
          refSpace: () => this.refSpace,
          // PICO OS can composite the flat browser window even without DOM overlay.
          // A visible window can offer a switch. Never assume that the user sees it.
          offerWindowControls: !session.domOverlayState && session.interactionMode === 'world-space'
            && isPicoHeadset(navigator.userAgent),
          describePose: () => describeCameraModel(this.cameraModel, this._headMounted),
          sceneGraph: () => this.sceneGraph ?? null,
          camera: (timeMs) => this._trackingOnly ? 'no-images' : this.cameraReader ? 'xr-access' : this.companionCameraState(timeMs),
        })
        console.log('[webxr] in-session panel available')
      } catch (e) {
        console.warn('[webxr] no in-session panel:', e)
      }
    }

    let refSpaceType: 'local-floor' | 'local' = 'local-floor'
    const [localFloor, viewer] = await Promise.all([
      session.requestReferenceSpace('local-floor').catch(() => {
        refSpaceType = 'local'
        return session.requestReferenceSpace('local')
      }),
      session.requestReferenceSpace('viewer'),
    ])
    this.liveSession(granted)
    this.refSpace = localFloor
    this.refSpaceType = refSpaceType
    this.viewerSpace = viewer
    this._watchOrigin(session, [localFloor, viewer])

    // Only the *aiming* is deferred to the first frame — the grid is pointed
    // with _fovY/_aspect, which are not real until a viewer pose has been read.
    // Availability is still reported here, so a runtime with no hit-test support
    // says so during startup rather than a frame later, interleaved with the
    // frame loop's output.
    if (typeof session.requestHitTestSource !== 'function') {
      console.warn('[webxr] hit-test unavailable — feature points disabled')
      this.hitTestGridState = 'failed'
    } else if (Array.isArray(session.enabledFeatures) && !session.enabledFeatures.includes('hit-test')) {
      // Only scene mode can get here: phone mode requires hit-test. 36 requests the browser will refuse are not made.
      console.warn('[webxr] hit-test not granted — feature points come from the scene, if there is one')
      this.hitTestGridState = 'failed'
    }

    // Main XR frame loop — driven by renderer.setAnimationLoop() below, not a
    // self-recursing session.requestAnimationFrame() call: Three.js's
    // WebXRManager owns re-invoking this every frame once it's registered,
    // and still passes through the real (time, XRFrame) pair untouched, so
    // everything below reads exactly as it did before the Three.js renderer
    // was introduced.
    const self = this
    function onXRFrame(time: number, frame: XRFrame) {
      // THREE.WebGLRenderer.setAnimationLoop() unconditionally restarts its
      // own plain requestAnimationFrame loop (single `time` arg, no `frame`)
      // every time it's called, even mid-session — it only stops that loop
      // via the 'sessionstart' event, which has already fired and run by the
      // time this provider calls setAnimationLoop() below (after setSession()
      // has resolved). The real XR-driven loop (session.requestAnimationFrame,
      // which does pass `frame`) runs alongside it, so every other tick here
      // calls back with frame === undefined. Skip those rather than crash.
      if (!frame) return

      // Companion camera-stream liveness. readyState alone cannot tell a live
      // frame from a corpse: it stays at HAVE_CURRENT_DATA (2) or above for a
      // stream that has stopped advancing, which is exactly what let
      // drawImage() below keep re-encoding the same frozen frame forever (see
      // docs/factory/04-capture-path-truthfulness/0005). currentTime on a
      // MediaStream-backed <video> only moves while the source is actually
      // delivering samples, so tracking whether it has moved since the last
      // tick is a direct, cheap signal of whether the feed is still alive.
      if (self.videoEl && self.videoEl.readyState >= 2) {
        self._videoLiveness = lookAtVideo(self._videoLiveness, self.videoEl.currentTime, time)
      }

      // Update pose. Until the reference space exists there is no pose to read.
      const refSpace = self.refSpace
      const viewerPose = refSpace ? frame.getViewerPose(refSpace) : undefined
      // Before anything below reads this frame's points: a discontinuity here drops the
      // probe hits not yet handed over, which belong to the epoch before it.
      if (refSpace) self._observeViewerPose(viewerPose, time)
      // Anchors make and read themselves inside this frame (the runtime refuses to create one in any other). What they report is
      // a discontinuity too, so it comes before this frame's probe hits and its capture are stamped with an epoch.
      self.anchorTracker?.onFrame(frame, refSpace, time)
      // The planes and meshes can only be read inside the frame too, and are stamped with the epoch as it now stands.
      self.sceneTracker?.onFrame(frame, refSpace, time, self._epochs.epoch)
      if (self.depth && self.session === session) {
        if (self.depthHeld?.()) self.depth.reset()
        else self.depth.onFrame(frame, viewerPose, time)
      }
      if (viewerPose) {
        const { position: p, orientation: q } = viewerPose.transform
        self.latestPose = {
          position: { x: p.x, y: p.y, z: p.z },
          rotation: { x: q.x, y: q.y, z: q.z, w: q.w },
        }
        const headMounted = viewerPose.views.length > 1
        if (headMounted !== self._headMounted) {
          self._headMounted = headMounted
          console.log(`[webxr] ${describeCameraModel(self.cameraModel, headMounted)}`)
        }
        if (viewerPose.views.length > 0) {
          // Both or neither (src/shared/pose-math.ts): the probe grid is aimed with the pair.
          const proj = viewerPose.views[0].projectionMatrix
          const fovY = projectionFovYDeg(proj)
          const aspect = projectionAspect(proj)
          if (fovY > 0 && aspect > 0) {
            self._fovY = fovY
            self._aspect = aspect
            // Only now is it safe to aim the probe grid — see the guard below.
            self._haveRealProjection = true
          }
        }
      }

      // Subscribe the probe grid once a viewer pose has given us a real FOV and
      // aspect to aim it with. Gating on viewerPose alone was not enough: the
      // projection is only read when views.length > 0 and the derived values are
      // finite and positive, so a first frame failing either check would have
      // aimed a 36-probe grid using the 60°/1.0 defaults — the exact outcome
      // deferring the build was meant to avoid — with no rebuild for the session.
      if (self.hitTestGridState === 'idle' && self.viewerSpace && self._haveRealProjection) {
        self.hitTestGridState = 'building'
        void self.buildHitTestGrid()
      }

      // Sample every probe in the grid each frame. WebXR exposes no SLAM
      // feature points, so surface hits are the only source of geometry —
      // and a single centre ray only ever draws a 1-D trail down the middle
      // of the screen, which the point cloud's 5 cm voxel dedupe then
      // collapses to almost nothing unless the device is moving. Sampling the
      // full grid is what makes this provider's output comparable to 8th
      // Wall's (src/ar/eighthwall.ts:294), which the scanner already assumes
      // when it asks for gridSize=6 (src/ar/scanner.ts:31).
      if (self.hitTestSources.length > 0 && self.refSpace) {
        for (const source of self.hitTestSources) {
          const hits = frame.getHitTestResults(source)
          if (hits.length === 0) continue
          const pose = hits[0].getPose(self.refSpace)
          if (!pose) continue
          const { x, y, z } = pose.transform.position
          self.pushHitPoint(x, y, z)
        }
      }

      // A session with no hit-test (scene mode on a browser that refuses it) still fills the point cloud: from the
      // planes and meshes, each once per change, and never past the room left in the buffer before the next drain.
      if (self.hitTestGridState === 'failed' && self.sceneTracker && refSpace) {
        const room = Math.min(SCENE_POINTS_PER_FRAME, MAX_RECENT_HIT_POINTS - self._hitCount)
        if (room > 0) for (const p of self.sceneTracker.samplePoints(room)) self.pushHitPoint(p.x, p.y, p.z)
      }

      // The frame's pose and its probe hits are all in; whoever listens for a discontinuity
      // finds the epoch, the pose and the hits of one frame.
      self._epochs.flush()

      // A tracked viewer pose that has not existed for a while leaves latestPose old, and a
      // capture stamped with it is placed where the camera no longer is. Refuse it, plainly.
      if (self.captureQueue.length > 0 && self._poseTooOldForCapture(time)) {
        failCaptures(self.captureQueue, TRACKING_LOST_MESSAGE)
      }

      // Resolve pending captureFrame() calls: from the session's own camera picture, or else the companion stream.
      if (self.cameraReader) {
        self.serveCameraImage(viewerPose, time)
      } else if (self.captureQueue.length > 0 && self.videoEl && self.videoEl.readyState >= 2) {
        const stalled = frozenForMs(self._videoLiveness, time) >= VIDEO_STALL_THRESHOLD_MS
        if (stalled) {
          // readyState still says HAVE_CURRENT_DATA, but currentTime has been
          // frozen past the margin above — the frame drawImage() would produce
          // is the same corpse every caller has already been handed. Refuse
          // it rather than re-encode it again: a rejected capture never
          // reaches the store (main.ts only persists after capture.capture()
          // resolves), so nothing downstream can mistake it for a real one.
          failCaptures(self.captureQueue, 'Camera stream stalled — restart the scan')
          // Best-effort recovery in the background — see attemptStreamRecovery().
          // If it succeeds, the next capture attempt just works; if it fails
          // or the platform can't safely re-acquire, the rejection above
          // already told the user the truth.
          void self.attemptStreamRecovery()
        } else {
          const w = self.videoEl.videoWidth
          const h = self.videoEl.videoHeight
          if (!self.offscreen || self.offscreen.width !== w || self.offscreen.height !== h) {
            self.offscreen = new OffscreenCanvas(w, h)
            self.offCtx = self.offscreen.getContext('2d')
          }
          const offCtx = self.offCtx
          if (offCtx) {
            offCtx.drawImage(self.videoEl, 0, 0)
            const imageData = offCtx.getImageData(0, 0, w, h)
            const frame_: RawFrame = {
              pixels: imageData.data,
              width: w,
              height: h,
              pose: self.framePose(),
              timestamp: time,
              epoch: self._epochs.epoch,
            }
            settleCaptures(self.captureQueue, frame_)
          } else {
            // No 2-D context to draw into. Fail the waiting captures now, rather than
            // throw out of the frame loop.
            failCaptures(self.captureQueue, 'Camera frame unavailable — restart the scan')
          }
        }
      }

      // The in-session panel reads the page and the inputs, and is drawn with the scene below.
      self.xrPanel?.onFrame(frame, viewerPose, time)

      // Render the calibration decal (and anything else added to self.scene)
      // on top of the passthrough. By the time Three's setAnimationLoop calls
      // this callback, its WebXRManager has already bound the right XR
      // framebuffer/viewport for this frame — camera pose/projection are set
      // directly from the same per-view data above rather than going through
      // renderer.xr.getCamera(), so this has no dependency on refSpace beyond
      // what pose tracking already needed.
      if (self.scene && self.renderer && self.decalCamera && viewerPose && viewerPose.views.length > 0) {
        const view = viewerPose.views[0]!
        self.decalCamera.matrix.fromArray(view.transform.matrix)
        self.decalCamera.matrix.decompose(self.decalCamera.position, self.decalCamera.quaternion, self.decalCamera.scale)
        self.decalCamera.projectionMatrix.fromArray(view.projectionMatrix)
        self.renderer.render(self.scene, self.decalCamera)
      }
    }

    renderer.setAnimationLoop(onXRFrame)
  }

  /**
   * The companion camera: a getUserMedia stream beside the session, for a browser that gives the page no camera picture
   * in AR. A refusal is not fatal: tracking and hit tests still work, and only frame capture is unavailable (headsets,
   * emulated runtimes).
   */
  private async openCompanionCamera(session: XRSession): Promise<'open' | 'absent' | 'failed' | 'timeout'> {
    if (!navigator.mediaDevices?.getUserMedia) return 'absent'
    // getUserMedia itself cannot be cancelled. Keep ownership local until
    // playback starts. A late grant must never reach this or a later walk.
    let pending: MediaStream | undefined
    let retired = false
    const retire = () => {
      retired = true
      pending?.getTracks().forEach(t => t.stop())
      pending = undefined
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel!: () => void
    const interrupted = new Promise<'failed' | 'timeout'>(resolve => {
      cancel = () => { retire(); resolve('failed') }
      if (session.interactionMode === 'world-space') timer = setTimeout(() => resolve('timeout'), HEADSET_CAMERA_TIMEOUT_MS)
    })
    this.cancelCameraOpen = cancel
    const acquire = async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      if (retired) {
        stream.getTracks().forEach(t => t.stop())
        return 'failed' as const
      }
      pending = stream
      const video = document.createElement('video')
      video.srcObject = stream
      video.playsInline = true
      video.muted = true
      await video.play()
      return { stream, video }
    }
    try {
      const camera = await Promise.race([acquire(), interrupted])
      if (this.session !== session) return 'failed'
      if (typeof camera === 'string') return camera
      this.videoStream = camera.stream
      this.videoEl = camera.video
      pending = undefined
      return 'open'
    } catch (e) {
      console.warn('[webxr] No camera stream — frame capture disabled:', e)
      return !pending && e instanceof DOMException && e.name === 'NotFoundError' ? 'absent' : 'failed'
    } finally {
      retire()
      clearTimeout(timer)
      if (this.cancelCameraOpen === cancel) this.cancelCameraOpen = null
    }
  }

  private closeCompanionCamera(): void {
    this.cancelCameraOpen?.()
    this.cancelCameraOpen = null
    this._cameraTimedOut = false
    this.videoStream?.getTracks().forEach(t => t.stop())
    this.videoStream = null
    if (this.videoEl) this.videoEl.srcObject = null
    this.videoEl = null
    this._videoLiveness = VIDEO_UNSEEN
  }

  /**
   * One XR frame of the session's own camera picture: the pending captures are answered with it, and the frame feed is
   * offered it. The picture lives for this frame only, and is read only when one of the two wants it. A frame that
   * carries none leaves a capture waiting for the next.
   */
  private serveCameraImage(viewerPose: XRViewerPose | null | undefined, timeMs: number): void {
    const wanted = this.captureQueue.length > 0
    if (!wanted && !this.cameraFeed.active) return
    // A phone has one view, and the picture is aligned with it: the view's pose and projection are the picture's.
    const view = viewerPose?.views[0]
    const camera = view?.camera
    const reader = this.cameraReader
    if (!viewerPose || !view || !camera || !reader || !this.renderer) return
    const { width, height } = camera
    const { position: p, orientation: q } = view.transform
    const pose: Pose = { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
    try {
      let picture: Uint8ClampedArray | null = null
      const read = (): Uint8ClampedArray | null => {
        if (!picture) {
          // Three asks the binding for the frame's texture before it calls this loop, and holds it for the frame.
          // (@types/three types the argument as a three.js camera; it is the view's XRCamera.)
          const xr = this.renderer?.xr as unknown as { getCameraTexture(camera: XRCamera): { sourceTexture: WebGLTexture | null } | undefined } | undefined
          const texture = xr?.getCameraTexture(camera)?.sourceTexture
          if (texture) picture = reader.read(texture, width, height)
        }
        return picture
      }
      if (this.cameraFeed.active) {
        this.cameraFeed.offer({
          timestampMs: timeMs,
          repeatFrame: false,
          pose,
          poseCurrent: !viewerPose.emulatedPosition,
          epoch: this._epochs.epoch,
          trackingStatus: this._xrStatus,
          projection: view.projectionMatrix,
          pixelArray: { rows: height, cols: width, get pixels() { return read() } },
        })
      }
      // An emulated position is the last one the runtime had, and this picture is of now: wait for a tracked frame. A
      // loss that lasts fails the capture (_poseTooOldForCapture).
      if (!wanted || viewerPose.emulatedPosition) return
      const pixels = read()
      if (!pixels) return
      const lens = intrinsicsFromProjection(view.projectionMatrix, camera)
      settleCaptures(this.captureQueue, {
        pixels,
        width,
        height,
        pose,
        timestamp: timeMs,
        epoch: this._epochs.epoch,
        ...(intrinsicsProblem(lens) ? {} : { intrinsics: lens }),
      })
    } catch (e) {
      // Never out of the frame loop. The captures waiting are told; the next frame is tried afresh.
      console.warn('[webxr] the camera picture could not be read:', e)
      failCaptures(this.captureQueue, 'Camera frame unavailable — restart the scan')
    }
  }

  /** After each setup wait, reject both an ended session and a replacement. */
  private liveSession(expected = this.session): XRSession {
    if (!this.session || this.session !== expected) throw new Error('AR session ended during setup — try again')
    return this.session
  }

  stop(): void {
    this.closeCompanionCamera()
    this.renderer?.setAnimationLoop(null)
    this.xrPanel?.dispose()
    this.xrPanel = null
    this._headMounted = false
    this.cameraReader?.dispose()
    this.cameraReader = null
    this.cameraFeed.reset()
    // No frame loop runs after teardown, so a capture still waiting would only
    // sit until its timer fired. Fail it now.
    failCaptures(this.captureQueue, 'AR session ended — restart the scan')
    for (const source of this.hitTestSources) source.cancel()
    this.anchorTracker?.dispose()
    this.anchorTracker = null
    // Kept, not disposed: what the session saw of the room is still the scan's until the next session starts.
    this.sceneTracker?.end()
    const renderer = this.renderer
    // start() creates a fresh WebGLRenderer against the same canvas/context
    // on every call (getContext() returns the same WebGL2RenderingContext for
    // a given canvas), so an undisposed renderer's compiled programs and
    // buffers pile up in that shared context across repeated start()/stop()
    // cycles in one page lifetime instead of being freed. Disposed once
    // end() settles (not synchronously here) so the compositor has actually
    // released the session before its GPU resources are torn down — end()'s
    // rejection (e.g. a session already ending elsewhere) is swallowed since
    // teardown should proceed regardless of how it settles.
    // A runtime can dispatch 'end' synchronously inside end(). Detach the
    // session first so that event cannot start teardown again.
    const session = this.session
    this.session = null
    const endPromise = session?.end().catch(() => {})
    if (endPromise) void endPromise.then(() => renderer?.dispose())
    else renderer?.dispose()
    this._trackingOnly = false
    this.depth = null
    this.hitTestSources = []
    this.hitTestGridState = 'idle'
    this._haveRealProjection = false
    this._gridAttempts = 0
    this._gridError = null
    this._hitWrite = 0
    this._hitCount = 0
    this._recoveringStream = false
    for (const unwatch of this._unwatch.splice(0)) unwatch()
    // A later start() is a new session and a new map: the next pose starts a new epoch.
    this._epochs.noteSessionEnd()
    this._xrStatus = 'UNKNOWN'
    this._poseAtMs = null
    this.trackedAt = null
    this._frameMs = null
    this._sessionVisibility.reset()
    this.viewerSpace = null
    this.refSpaceType = null
    this.renderer = null
    this.scene = null
    this.decalCamera = null
  }

  /**
   * `listener` hears that Home, Back or the device ended a running session, once it is torn down, and whether that session
   * was on a phone's own screen. One that stop() or the panel's Finish & exit ends is not reported.
   */
  onSessionLost(listener: (handheld: boolean) => void): void {
    this.sessionLost = listener
  }

  /**
   * The browser ended this session. Captures waiting on a frame that will not come
   * are failed with a plain reason, and the provider is torn down. A session that
   * stop() has already replaced is ignored: its late 'end' is not news.
   */
  private onSessionEnd(session: XRSession): void {
    if (this.session !== session) return
    const finishing = !!this.xrPanel?.finishing
    // When Finish & exit initiated this event the panel already called end().
    if (finishing) this.session = null
    // stop() fails the captures still waiting, so tearing down is all that is left.
    this.stop()
    // The page still shows a running scan. Finish & exit opens the review itself.
    if (!finishing) this.sessionLost?.(isHandheldSession(session))
  }

  getScene(): THREE.Scene | null {
    return this.scene
  }

  /**
   * Runtime anchors: there when the browser granted the 'anchors' feature, or cannot say (no enabledFeatures before
   * Chrome 111), in which case it turns itself off at the first frame that shows the API is missing. Undefined otherwise.
   */
  get anchors(): AnchorCapability | undefined {
    return this.anchorTracker?.usable ? this.anchorTracker : undefined
  }

  /**
   * The room as the browser knows it: there in scene mode when the browser granted 'plane-detection' or
   * 'mesh-detection', or cannot say (no enabledFeatures), until a frame shows the API is missing. Undefined otherwise.
   * It stays after the session ends, holding what that session saw, until the next session starts.
   */
  get sceneGraph(): SceneCapability | undefined {
    return this.sceneTracker?.usable ? this.sceneTracker : undefined
  }

  /**
   * The companion camera stream as the headset panel's REC line says it: `live` while its video advances, `stalled`
   * once it has stood still past the capture refusal margin, `off` when there is no stream (it was refused or never
   * opened), `timeout` when the headset never answered or began playback.
   * `timeMs` is the XR frame clock the liveness is kept on.
   */
  private companionCameraState(timeMs: number): PanelCameraState {
    if (this.cameraTimedOut) return 'timeout'
    if (!this.videoStream || !this.videoEl || this.videoEl.readyState < 2) return 'off'
    return frozenForMs(this._videoLiveness, timeMs) >= VIDEO_STALL_THRESHOLD_MS ? 'stalled' : 'live'
  }

  /**
   * Best-effort re-acquire of the companion camera stream after a detected
   * stall, without ending the immersive-ar session. Whether this can
   * succeed while ARCore (or another XR runtime) holds the camera exclusively
   * is unconfirmed — see the ticket's second open question — so failure here
   * is expected on some devices and is not itself an error: the caller has
   * already rejected the in-flight capture with an honest message, so a
   * failed recovery just means the *next* capture attempt fails the same way
   * until the user restarts the scan, rather than the app silently hanging.
   */
  private async attemptStreamRecovery(): Promise<void> {
    if (this._recoveringStream || !this.session) return
    const session = this.session
    this._recoveringStream = true
    try {
      // Drop the frozen video before another capture can read it. A second
      // permission request is subject to the same lifetime as the first.
      this.closeCompanionCamera()
      const outcome = await this.openCompanionCamera(session)
      if (this.session !== session) return
      this._cameraTimedOut = outcome === 'timeout'
      if (outcome === 'open') console.info('[webxr] camera stream re-acquired after a detected stall')
      else console.warn('[webxr] camera stream recovery failed — restart the scan')
    } catch (e) {
      console.warn(
        '[webxr] camera stream recovery failed — captures will keep failing until the scan is restarted:',
        e,
      )
    } finally {
      if (this.session === session) this._recoveringStream = false
    }
  }

  /**
   * Camera frames from a running session that was granted `camera-access`: each is the image the session tracks against,
   * with the pose and projection of the XR frame it came in, so nothing lags (`lagFrames` is 0 whatever is asked).
   *
   * Otherwise none, and it says why. The companion `getUserMedia` stream is a different image, with intrinsics nothing
   * here knows and no clock shared with the XR frames, so pairing it with a viewer pose would put a marker where the
   * camera was. A flow that wants a marker reads the answer and offers taps.
   */
  onCameraFrame(cb: (frame: CameraFrame) => void, options: CameraFrameOptions): CameraFrameSubscription {
    if (!this.cameraReader) return unsupportedCameraFeed('webxr-no-camera-access')
    return this.cameraFeed.subscribe(cb, { ...options, lagFrames: 0 })
  }

  captureFrame(timeoutMs = 4000): Promise<RawFrame> {
    // With no session there is no frame loop, so no frame can arrive. Fail now
    // rather than after the timeout, which main.ts sets to 8 s. A capture that is
    // already waiting is still what a second call is told about first.
    if (this.captureQueue.length === 0 && !this.session) {
      return Promise.reject(new Error('No AR session. Start the scan first.'))
    }
    if (this._trackingOnly) return Promise.reject(new Error('Camera images unavailable in headset preview.'))
    if (this.cameraTimedOut) return Promise.reject(new Error('Camera timed out. Restart the scan to retry.'))
    return queueCapture(this.captureQueue, timeoutMs)
  }

  /**
   * Builds an XRRay through a point on the viewport, expressed in the 0-1
   * normalised coordinates the resolver already uses (0,0 = top-left).
   * Shared by the probe grid and hitTestAsync() so both aim the same way.
   */
  private viewportRay(x: number, y: number): XRRay {
    const ndcX = x * 2 - 1
    const ndcY = 1 - y * 2
    const tanHalfFovY = Math.tan((this._fovY * Math.PI) / 180 / 2)
    const dirX = ndcX * this._aspect * tanHalfFovY
    const dirY = ndcY * tanHalfFovY
    const len = Math.hypot(dirX, dirY, 1) || 1
    return new XRRay(
      { x: 0, y: 0, z: 0, w: 1 },
      { x: dirX / len, y: dirY / len, z: -1 / len, w: 0 },
    )
  }

  /**
   * Subscribes one persistent hit-test source per grid cell, aimed at the cell
   * centre. Hit-test is optional on emulated runtimes (iwer) and some
   * browsers; a total failure downgrades to no feature points, exactly as the
   * single-ray version did.
   */
  private async buildHitTestGrid(): Promise<void> {
    const session = this.session
    const viewer = this.viewerSpace
    const request = session?.requestHitTestSource?.bind(session)
    if (!session || !viewer || !request) {
      this.failGrid('hit-test unavailable')
      return
    }

    const total = HIT_GRID_N * HIT_GRID_N
    const pending: Array<Promise<XRHitTestSource | null>> = []
    for (let row = 0; row < HIT_GRID_N; row++) {
      for (let col = 0; col < HIT_GRID_N; col++) {
        // Both the ray construction and request() can throw synchronously as
        // well as reject — XRRay is a runtime constructor, and the session can
        // end mid-build. An escaping sync throw would leave hitTestGridState
        // pinned at 'building', so the grid would never be retried nor reported
        // failed. The guard must therefore cover the ray too, not just request().
        try {
          const ray = this.viewportRay((col + 0.5) / HIT_GRID_N, (row + 0.5) / HIT_GRID_N)
          pending.push(
            Promise.resolve(request({ space: viewer, offsetRay: ray }))
              .then((source) => source ?? null)
              .catch((e) => {
                this._gridError ??= e
                return null
              }),
          )
        } catch (e) {
          this._gridError ??= e
          pending.push(Promise.resolve(null))
        }
      }
    }

    const sources = (await Promise.all(pending)).filter(
      (s): s is XRHitTestSource => s != null,
    )

    // The session can end, or be replaced, while subscriptions are in flight.
    if (this.session !== session) {
      for (const source of sources) source.cancel()
      return
    }

    if (sources.length === 0) {
      this.failGrid('hit-test unavailable')
      return
    }

    // A partial grid still beats the single centre ray this replaced, so keep
    // it rather than disabling feature points — but retry the missing probes
    // instead of running the whole session silently degraded. Bounded, because
    // a runtime that caps concurrent hit-test sources would otherwise loop.
    if (sources.length < total && this._gridAttempts < MAX_GRID_ATTEMPTS) {
      this._gridAttempts++
      for (const source of sources) source.cancel()
      console.warn(
        `[webxr] ${sources.length}/${total} hit-test probes subscribed — retrying ` +
          `(attempt ${this._gridAttempts} of ${MAX_GRID_ATTEMPTS})`,
        this._gridError ?? '',
      )
      this._gridError = null
      this.hitTestGridState = 'idle'
      return
    }

    this.hitTestSources = sources
    this.hitTestGridState = 'ready'
    if (sources.length < total) {
      // Out of retries: usable but degraded, and the point cloud will fill more
      // slowly than the scanner's contract assumes. Say so with a cause.
      console.warn(
        `[webxr] running with ${sources.length}/${total} hit-test probes — ` +
          'point coverage will be reduced',
        this._gridError ?? '',
      )
    }
  }

  /** Records the cause alongside the failure, so 'disabled' is actionable. */
  private failGrid(reason: string): void {
    this.hitTestGridState = 'failed'
    this.hitTestSources = []
    console.warn(`[webxr] ${reason} — feature points disabled`, this._gridError ?? '')
  }

  /** Probes actually subscribed, out of the grid's full size. */
  get probeCoverage(): { subscribed: number; total: number } {
    return { subscribed: this.hitTestSources.length, total: HIT_GRID_N * HIT_GRID_N }
  }

  /** Append one sample to the xyz ring buffer, overwriting the oldest when full. */
  private pushHitPoint(x: number, y: number, z: number): void {
    const o = this._hitWrite * 3
    this._hitBuf[o] = x
    this._hitBuf[o + 1] = y
    this._hitBuf[o + 2] = z
    this._hitWrite = (this._hitWrite + 1) % MAX_RECENT_HIT_POINTS
    if (this._hitCount < MAX_RECENT_HIT_POINTS) this._hitCount++
  }

  featurePoints(_gridSize?: number): Array<{ x: number; y: number; z: number }> {
    // WebXR exposes no SLAM feature points; drain the per-frame probe-grid
    // hit-test samples instead (collected in the XR frame loop above).
    //
    // gridSize is advisory for this provider: the probe grid is subscribed once
    // per session (HIT_GRID_N above, matched to the scanner's default) because
    // XRHitTestSource subscriptions are async and persistent, so the density
    // cannot be renegotiated per call the way 8th Wall's synchronous probe does.
    const count = this._hitCount
    if (count === 0) return []
    // Oldest first, so the caller sees them in capture order.
    const start = (this._hitWrite - count + MAX_RECENT_HIT_POINTS) % MAX_RECENT_HIT_POINTS
    const out = new Array<{ x: number; y: number; z: number }>(count)
    for (let i = 0; i < count; i++) {
      const o = ((start + i) % MAX_RECENT_HIT_POINTS) * 3
      out[i] = { x: this._hitBuf[o], y: this._hitBuf[o + 1], z: this._hitBuf[o + 2] }
    }
    this._hitCount = 0
    this._hitWrite = 0
    return out
  }

  getPose(): Pose {
    return {
      position: { ...this.latestPose.position },
      rotation: { ...this.latestPose.rotation },
    }
  }

  isTracking(): boolean {
    // session !== null only means requestSession() resolved — the device has not
    // necessarily locked onto anything yet. _haveRealProjection flips true in the
    // frame loop once frame.getViewerPose() has returned a real pose with a usable
    // projection (see onXRFrame above), and stop() resets it — so it already tracks
    // "actually locked on" for its own purpose (aiming the hit-test probe grid).
    // Reuse it here instead of a second, looser notion of "tracking".
    return this.session !== null && this._haveRealProjection
  }

  /**
   * WebXR has no per-frame status like 8th Wall's `trackingStatus`, so this is derived from
   * the two things it does say about the viewer, one frame at a time:
   *
   *  - no viewer pose (`getViewerPose()` answered null) is `'NOT_AVAILABLE'`. The spec has
   *    it answer null only while no pose has ever been determined (the session is still
   *    establishing tracking): once one has, it answers the last known pose with
   *    `emulatedPosition` true (section 5.1 calls "populate the pose" with force emulation
   *    on), so a null is "nothing to record against yet", not "tracking was lost";
   *  - a pose whose position is emulated (`XRPose.emulatedPosition`: estimated rather than
   *    read from sensors, and drifting) is `'LIMITED'`. This is how the spec reports a
   *    tracking loss after the first pose, and the same frame's pose is the last known one;
   *  - any other pose is `'NORMAL'`.
   *
   * `'UNKNOWN'` until the first frame has been read. That `emulatedPosition` is true
   * during a real tracking loss on Chrome with ARCore, or on a Quest, is not confirmed
   * (spec: it is what the flag means; whether a given runtime sets it, or ends the frames
   * instead, is for a device run, DX6). `trackingIsUsable()` stops recording geometry on
   * `'LIMITED'` and `'NOT_AVAILABLE'`.
   */
  trackingStatus(): TrackingStatus {
    return this._xrStatus
  }

  getTrackingDiagnostics(): TrackingDiagnostics {
    // How old the tracked pose a capture would carry is, as of the last frame: 0 while the
    // runtime tracks, growing while it answers with emulated poses or none.
    return withPoseAge(this._epochs.diagnostics(), this._poseAtMs, this._frameMs)
  }

  getFrameEpoch(): number {
    return this._epochs.epoch
  }

  onFrameDiscontinuity(cb: FrameDiscontinuityListener): () => void {
    return this._epochs.subscribe(cb)
  }

  /**
   * Read this frame's viewer pose into the tracker. Called once per XR frame, before the
   * frame's hit-test samples are taken.
   */
  private _observeViewerPose(viewerPose: XRViewerPose | null | undefined, tMs: number): void {
    const status = statusOfViewerPose(viewerPose)
    // Logged on every change, so a device run (?debug=remote relays the console) can count how
    // often a runtime answers with no pose, or with an emulated one, and how long for.
    if (status !== this._xrStatus) console.log('[webxr] trackingStatus:', status)
    this._xrStatus = status
    const transform = viewerPose?.transform
    const pose: Pose | null = transform
      ? {
          position: { x: transform.position.x, y: transform.position.y, z: transform.position.z },
          rotation: { x: transform.orientation.x, y: transform.orientation.y, z: transform.orientation.z, w: transform.orientation.w },
        }
      : null
    const shift = this._epochs.observe({ tMs, pose, status })
    if (shift) this._noteFrameShift(shift)
    this._frameMs = tMs
    // Only a tracked pose is a fresh one. An emulated pose is the last known position again
    // (the spec's way of answering after a loss), so counting it would keep `latestPose`
    // looking current for as long as the runtime keeps answering.
    if (viewerPose && !viewerPose.emulatedPosition) {
      if (this._poseAtMs !== tMs) this.trackedAt = performance.now()
      this._poseAtMs = tMs
    } else this.trackedAt = null
  }

  /**
   * Whether the viewer pose in `latestPose` is too old to stamp onto a capture: no tracked
   * pose (none at all, or only emulated ones) for longer than the bound.
   */
  private _poseTooOldForCapture(tMs: number): boolean {
    return capturePoseTooOld(this._poseAtMs, tMs)
  }

  /**
   * A discontinuity began a new epoch. The probe hits sampled since the last drain were taken
   * in the epoch before it, and the drain stamps whatever epoch is current, so they are
   * dropped rather than stamped with the wrong one. The anchors that can be located are
   * rebased: an epoch starts their drift count again, whoever began it.
   */
  private _noteFrameShift(shift: FrameDiscontinuity): void {
    this._hitCount = 0
    this._hitWrite = 0
    this.depth?.reset()
    this.anchorTracker?.rebaseLocated()
    // Invalidate old poses before an export or a throttled frame can reuse them.
    this.sceneTracker?.resample(shift.epoch)
    console.warn(`[webxr] frame discontinuity ${shift.epoch}: ${shift.cause}`, JSON.stringify(shift))
  }

  /**
   * Listen for the two things WebXR says about the origin. A reference space fires `reset`
   * when its origin moves, with the move in `transform` when the runtime can say what it
   * was (null when it cannot); the spec has it dispatched before the first frame that uses
   * the new origin. The session fires `visibilitychange`, and a return from `hidden` is a
   * resume. The spec does not let a hidden session report poses, so nothing was read while
   * it was away; that the origin moves in that time is not something the spec says, and is
   * not confirmed on a device (DX6), so a resume is suspect and not measured.
   */
  private _watchOrigin(session: XRSession, spaces: XRReferenceSpace[]): void {
    const onReset = (event: Event): void => {
      if (this.session !== session) return
      const t = (event as XRReferenceSpaceEvent).transform
      const shift = this._epochs.noteReset(
        performance.now(),
        t
          ? {
              position: { x: t.position.x, y: t.position.y, z: t.position.z },
              orientation: { x: t.orientation.x, y: t.orientation.y, z: t.orientation.z, w: t.orientation.w },
            }
          : null,
      )
      if (shift) this._noteFrameShift(shift)
      this._epochs.flush()
    }
    for (const space of spaces) {
      // A space is an EventTarget. The guard is for a runtime stand-in that is not one,
      // which has no reset to hear.
      space.addEventListener?.('reset', onReset)
      this._unwatch.push(() => space.removeEventListener?.('reset', onReset))
    }

    const onVisibility = (): void => {
      if (this.session !== session) return
      const back = this._sessionVisibility.note(session.visibilityState === 'hidden', performance.now())
      if (back) {
        // No frame came while it was hidden, so an anchor that was away before it was is not given up for that time.
        this.anchorTracker?.noteResumed()
        const shift = this._epochs.noteResume(performance.now(), back.awayMs)
        if (shift) this._noteFrameShift(shift)
        this._epochs.flush()
      }
    }
    this._sessionVisibility.begin(session.visibilityState === 'hidden', performance.now())
    session.addEventListener('visibilitychange', onVisibility)
    this._unwatch.push(() => session.removeEventListener('visibilitychange', onVisibility))
  }

  /**
   * The field of view a captured frame was taken with. On a phone, the view's: its one view is the camera. On a headset
   * with a camera model that gives one, the camera's; with none, the eyes', which the panel says is not the camera's.
   */
  getCameraFovY(): number {
    return this._headMounted && this.cameraModel?.fovYDeg != null ? this.cameraModel.fovYDeg : this._fovY
  }

  /**
   * The aspect of a captured frame. On a phone, the view's: the image is cover-cropped to the window the view covers
   * (imagePointToHitTestPoint). On a headset, the companion video's whenever it has a size: a frame is that video's
   * image, whatever the eyes' views are, so a box's fractions are fractions of it, and the scene tier's rays
   * (src/spatial/scene-raycast.ts) spread across it.
   */
  getCameraAspect(): number {
    if (this._headMounted) {
      const w = this.videoEl?.videoWidth ?? 0
      const h = this.videoEl?.videoHeight ?? 0
      if (w > 0 && h > 0) return w / h
    }
    return this._aspect
  }

  /** The pose a captured frame carries: the camera's on a headset with a camera model, the viewer's otherwise. */
  private framePose(): Pose {
    if (this._headMounted && this.cameraModel) return cameraPoseFromViewer(this.latestPose, this.cameraModel)
    return { ...this.latestPose, position: { ...this.latestPose.position } }
  }

  /**
   * `'metric'`: WebXR defines positions in metres (https://immersive-web.github.io/webxr/, the
   * XRRigidTransform section), so this unit is one by contract from the first frame. That is the
   * runtime's claim, not a measurement made here: device experiment DX1 puts it beside the 8th Wall
   * modes on one phone with a tape.
   */
  scaleKind(): ScaleKind {
    return 'metric'
  }

  /** True: there is no estimate to wait for. */
  scaleReady(): boolean {
    return true
  }

  scaleMode(): ScaleMode {
    return 'webxr-metric'
  }

  /**
   * The session's own camera picture is aligned with the view, so a point on it is already where the view's ray goes.
   *
   * With the companion stream: on a phone WebXR's projection describes the whole viewport (see `getCameraAspect()`), so a
   * point on the captured frame is placed by the window cover-crop. That is the
   * mapping the resolver uses for a provider with no contract, kept here as this
   * provider's own.
   *
   * On a headset with a camera model the capture camera (its pose, `getCameraFovY()` and the video's aspect) describes
   * the image itself, and the 2D window has nothing to do with it: the point is its own. Without a model the frame is
   * posed by the eyes, and the window mapping stays, as before.
   */
  imagePointToHitTestPoint(
    x: number,
    y: number,
    imageSize: ViewSize | undefined,
    viewportSize: ViewSize | undefined,
  ): { x: number; y: number } {
    if (this.cameraReader || (this._headMounted && this.cameraModel)) return { x, y }
    return imagePointToViewportPoint(x, y, imageSize, viewportSize)
  }

  hitTest(x: number, y: number): HitResult | null {
    // WebXR hit-test results can only be read inside an XR frame callback
    // (frame.getHitTestResults), so the synchronous half of the ARProvider
    // contract cannot be satisfied here: this ALWAYS returns null, for every
    // coordinate. It does not fall back to the last frame or to the screen
    // centre — nothing is cached for that.
    //
    // Callers that need a real result use hitTestAsync() below. src/main.ts
    // wires it up as `asyncHitTest` for both consumers that matter: the
    // spatial resolver (src/spatial/resolver.ts) and the two-point
    // calibration flow (src/ar/project-calibration.ts).
    void x; void y
    return null
  }

  /**
   * Performs a real WebXR hit-test during the next animation frame.
   * Used by the spatial resolver when this provider is active.
   */
  hitTestAsync(x: number, y: number): Promise<HitResult | null> {
    const session = this.session
    if (!session || !this.viewerSpace || !this.refSpace) {
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (result: HitResult | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => finish(null), HIT_TEST_TIMEOUT_MS)
      const ray = this.viewportRay(x, y)
      const sessionAny = session as any
      if (typeof sessionAny.requestHitTestSource === 'function') {
        sessionAny.requestHitTestSource({ space: this.viewerSpace!, offsetRay: ray })
          .then((source: any) => {
            session.requestAnimationFrame((_time, frame) => {
              const results = frame.getHitTestResults(source)
              source.cancel()
              if (!results.length) { finish(null); return }
              const pose = results[0].getPose(this.refSpace!)
              if (!pose) { finish(null); return }
              const { position: p, orientation: q } = pose.transform
              const cp = this.latestPose.position
              finish({
                position: { x: p.x, y: p.y, z: p.z },
                rotation: { x: q.x, y: q.y, z: q.z, w: q.w },
                distance: Math.hypot(p.x - cp.x, p.y - cp.y, p.z - cp.z),
              })
            })
          })
          .catch(() => finish(null))
      } else {
        finish(null)
      }
    })
  }

  /**
   * ONE hit-test source, read on every XR frame for `windowMs`, so a tap can be read as a median
   * (./tap-sampling.ts). `hitTestAsync()` above opens a source, reads one frame and cancels it, which is a
   * subscription round trip per sample and cannot be repeated inside a short window.
   *
   * The source is cancelled when the window closes, when the session ends (the 'end' event), and by a watchdog
   * if frames stop coming, and a source that arrives after the burst was closed is cancelled on arrival
   * (./hit-burst.ts runs the release once, whichever way out is taken).
   *
   * WebXR publishes no tracking status, so a frame with a viewer pose says `'UNKNOWN'`. A frame with none is the
   * one signal it gives that the device could not be located, so it says `'NOT_AVAILABLE'`, which `sampleTap()`
   * refuses; it has no hit either, because there is nothing to measure its range from. How the viewer pose
   * steps from frame to frame is read there too, so a map that shifts inside the window is refused.
   */
  hitTestBurstAsync(x: number, y: number, windowMs: number, onFrame?: BurstFrameListener): Promise<HitBurst> {
    const session = this.session
    const viewer = this.viewerSpace
    const space = this.refSpace
    if (!session || !viewer || !space || typeof session.requestHitTestSource !== 'function') {
      return Promise.resolve({ frames: [] })
    }
    return collectBurst(windowMs, HIT_TEST_TIMEOUT_MS, (run) => {
      // Nothing is open until this has returned a request: a throw before then leaves nothing behind.
      const request = session.requestHitTestSource!({ space: viewer, offsetRay: this.viewportRay(x, y) })
      if (!request) throw new Error('hit-test source unavailable')
      let source: XRHitTestSource | null = null
      const next = (): void => {
        try {
          session.requestAnimationFrame(onXrFrame)
        } catch {
          run.finish() // the session ended before its 'end' event reached us
        }
      }
      const onXrFrame = (time: number, frame: XRFrame): void => {
        if (run.done || !source) return
        const viewerPose = frame.getViewerPose(space)
        const camera = viewerPose?.transform
        const at = frame.getHitTestResults(source)[0]?.getPose(space)?.transform
        run.frame({
          hit: camera && at
            ? {
              position: { x: at.position.x, y: at.position.y, z: at.position.z },
              rotation: { x: at.orientation.x, y: at.orientation.y, z: at.orientation.z, w: at.orientation.w },
              distance: Math.hypot(at.position.x - camera.position.x, at.position.y - camera.position.y, at.position.z - camera.position.z),
            }
            : null,
          pose: camera
            ? {
              position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
              rotation: { x: camera.orientation.x, y: camera.orientation.y, z: camera.orientation.z, w: camera.orientation.w },
            }
            : undefined,
          // The status trackingStatus() gives the same viewer pose (FN-036): an emulated pose, the last known one
          // given again after a loss, is LIMITED here as it is there, so a burst over one is refused as the scanner
          // would treat it.
          status: statusOfViewerPose(viewerPose),
        }, time)
        if (!run.done) next()
      }
      session.addEventListener('end', run.finish)
      void request.then((s) => {
        if (run.done) s.cancel()
        else {
          source = s
          next()
        }
      }, run.finish)
      return () => {
        session.removeEventListener('end', run.finish)
        source?.cancel()
      }
    }, { onFrame })
  }
}

export async function createWebXRProvider(options: WebXRProviderOptions = {}): Promise<WebXRProvider> {
  if (!navigator.xr) throw new Error('WebXR not supported on this device')
  const supported = await navigator.xr.isSessionSupported('immersive-ar')
  if (!supported) throw new Error('immersive-ar session not supported')
  // Headsets can expose both immersive modes while refusing required hit-test (PICO Browser).
  // Probe before the tap. VR support is a feature hint only, never a substitute for a live AR session.
  let preferScene = options.preferScene ?? false
  if (options.preferScene === undefined && !new URLSearchParams(globalThis.location?.search).has('xrscene')) {
    try {
      preferScene = await navigator.xr.isSessionSupported('immersive-vr')
    } catch { /* An optional probe failure keeps phone requirements intact. */ }
  }
  return new WebXRProvider({ ...options, preferScene })
}

/** True if this browser can run a native `immersive-ar` WebXR session. */
export async function isImmersiveARSupported(): Promise<boolean> {
  if (!navigator.xr) return false
  try {
    return await navigator.xr.isSessionSupported('immersive-ar')
  } catch {
    return false
  }
}
