/**
 * The native AR provider: ARKit on iOS and ARCore on Android, driven through the ScanAR
 * Capacitor plugin. It sits beside the 8th Wall and WebXR providers as a third runtime and
 * implements the same ARProvider contract, so the scanner above it does not change.
 *
 * Division of labour:
 *   - The native layer runs the AR session and shows the camera in a view BEHIND the WebView,
 *     which is made transparent. It fits the whole camera image inside the WebView ("contain"),
 *     as the 8th Wall provider does, so a keyframe is the full, uncropped frame and its lens
 *     matches the overlay.
 *   - This provider draws the scanner's Three.js scene on the overlay canvas, from the native
 *     camera pose and projection while a decal is visible.
 *   - Pose, points, and hit samples arrive as events. The synchronous ARProvider methods read
 *     the latest copy, as the 8th Wall provider reads its SLAM state.
 *
 * Fallback: when the native session cannot start, start() gives the same canvas to the
 * `fallback` provider (8th Wall, then WebXR), and every later call is forwarded to it.
 * Not when the camera was refused: the web runtimes need it too (see start()).
 *
 * The optional members of ARProvider (src/ar/provider.ts) are what the alignment flows read, and a provider that omits one
 * says "no signal": the flow works without it. What this provider says, for each, while the native session runs, and after a
 * hand-over (every one of them is the web runtime's, as it is, or absent when the web runtime has none):
 *
 *   getFrameEpoch, onFrameDiscontinuity, getTrackingDiagnostics
 *       Frame epochs, from the one detector the web runtimes use (src/ar/frame-epoch.ts, FrameEpochTracker), fed the pose
 *       events and the one tracking state a pose cannot carry (no more poses are coming). The jump rule and its threshold are
 *       that file's, and nothing is repeated here. What it sees is what the plugin reports: a pose that steps by more than a
 *       hand can, tracking that is missing for RECOVERY_SUSPECT_MS and comes back, and, on iOS only, ARKit's own
 *       `limited.relocalizing`. ARCore reports no relocalization, so on Android a relocalization that does not pass through a
 *       long enough loss or a jump is not seen, and nothing stands in for the signal it does not give. The native layer sends
 *       no epoch of its own. The iOS plugin sends `reset` when ARKit starts the session again in a new coordinate frame (an
 *       interrupted session that is not a named Place's, a saved map ARKit refused), before the new frame's first pose, and the
 *       tracker hears it as it hears WebXR's reference-space reset (`noteReset`). The Android plugin sends none, and none is
 *       made up.
 *   scaleKind, scaleMode, scaleReady
 *       'metric', 'native-metric' and true: the unit is the metre on the platform SDKs' contract, which is adopted, not
 *       measured (ADR 0005 rule 5). ARCore documents its Pose translation in metres; the ARKit pages read for this name no unit.
 *   imagePointToHitTestPoint
 *       The point itself: the native layer fits the whole camera image in the overlay rect and takes a hit test in the rect's
 *       normalised coordinates, so an image point and a hit-test point are one point.
 *   hitTestBurstAsync
 *       Absent. A hit test over the bridge comes back with no frame to pair it with (its pose, status and time), so a native
 *       tap is read with one hit (`source: 'single-hit'`, scatter not measured).
 *   onCameraFrame
 *       Absent. The plugins give one JPEG still on request (`captureFrame`), not a stream of frames each with its pose and
 *       projection, which is what the printed-marker reader pairs (src/ar/camera-frame-feed.ts). A reader that asks is told
 *       `no-frame-feed`.
 *   captureKeyframe
 *       Where the plugin says it encodes its own keyframes (`capabilities().keyframeJpeg`: the iOS plugin): the JPEG at the
 *       size asked for, with ARKit's lens, the exposure and the estimated motion blur. Absent on Android, whose frames the
 *       streamer encodes from captureFrame()'s pixels. The web runtime's after a hand-over.
 *   anchors
 *       Absent. This member is the runtime anchors of src/ar/anchors.ts (AnchorCapability, the WebXR Anchors Module's shape: any
 *       number of handles, moved and lost events, release), and neither plugin offers that. The iOS plugin has no anchor method.
 *       The Android plugin has one origin anchor, `setOriginAnchor()` and `getOriginAnchor()` (native-bridge.ts): a single ARCore
 *       anchor that a new placement replaces, read back on request, with no events. This provider does not call them, and they
 *       are not the capability this member would be.
 *   sceneGraph
 *       ARCore's or ARKit's planes, where the plugin says it sends them (`capabilities().planes`), as ./native-scene.ts.
 *       Kept when the session stops, for an export after it, until the next native start; the web runtime's after a
 *       hand-over.
 *
 * Failure: when ARKit stops the session while it runs (the iOS plugin's `failed` event, NativeFailedEvent), the plugin has
 * already ended it as stop() ends it. This provider stops as well, refuses captures and hit tests with ARKit's reason from then
 * until the next start, and tells the onSessionFailed() listeners, so the page ends the scan and says why (src/main.ts). Before
 * the first pose the failure is also why there is no pose, and the preflight verdict says so, as for a start that failed (a
 * camera ARKit was not allowed reads as a refused camera).
 *
 * NONE OF THIS HAS RUN ON A DEVICE (ADR 0009): the plugin's behaviour is what native-bridge.ts documents and the two native
 * sources show, and tests/unit/node/wp-09b-native-provider.test.ts runs it against a fake plugin.
 */
import * as THREE from 'three'
import type { ARProvider, CaptureRequest, EncodedKeyframe, HitResult, KeyframeRequest, Pose, RawDepth, RawFrame, SceneCapability } from './provider'
import { depthFitsPhoto } from '../capture/coverage-depth.ts'
import { keyframeDepthWanted } from '../capture/keyframe-depth-feature.ts'
import { intrinsicsFromProjection, intrinsicsProblem } from './fiducial/tag-pose.ts'
import { depthDimensionsOk, type DepthSource } from '../shared/keyframe-depth.ts'
import type { AnchorCapability } from './anchors'
import { NativeScene } from './native-scene.ts'
import type { TrackingStatus } from './tracking-quality'
import { FrameEpochTracker, MAX_CAPTURE_POSE_AGE_MS, type FrameDiscontinuity, type FrameDiscontinuityListener, type TrackingDiagnostics } from './frame-epoch.ts'
import { FIRST_POSE_TIMEOUT_MS, firstFrameVerdict, startFailureVerdict, type PreflightVerdict, reportedStartFailure } from './preflight.ts'
import { poseDistance, usefulWorldPoint } from './point-filter.ts'
import { CAPTURE_PENDING_MESSAGE } from './provider-plumbing.ts'
import { imagePointToViewportPoint, type ImageHitTestContract, type ViewSize } from '../spatial/resolver.ts'
import type { ScaleKind, ScaleMode } from '../world/scale-mode.ts'
import {
  aspectFromProjection,
  assertMatrix16,
  base64ToBytes,
  decodeFloat32Base64,
  decodeLidarEvent,
  exposureFromNative,
  fovYDegFromProjection,
  intrinsicsFromNative,
  isMatrix16,
  motionBlurFromNative,
  poseFromTransform,
  trackingReasonFromNative,
  trackingStatusFromNative,
} from './native-codec.ts'
import {
  scanARPlugin,
  type NativeARCapabilities,
  type NativeFailedEvent,
  type NativeFrame,
  type NativeHitSample,
  type NativeHitsEvent,
  type NativeLidarEvent,
  type NativeListenerHandle,
  type NativePlanesEvent,
  type NativePointsEvent,
  type NativePoseEvent,
  type NativeRect,
  type NativeResetEvent, type NativeViewportEvent,
  type NativeWorldMapSaved,
  type NativeWorldMapStart,
  type ScanARPlugin,
} from './native-bridge.ts'
import { readRoomPlanRoom, type RoomPlanRejection } from '../world/room-plan.ts'
import type { LidarBatch } from '../scene/lidar-cloud.ts'
import type { RoomPlanRoom } from '../world/types.ts'

/** Hit-test samples per side of the overlay rect. 20 gives a 5% grid, which is enough to place a decal. */
const HIT_GRID = 20
/** ARCore casts its background grid synchronously on the camera render thread.
 * Keep this approximate cache at 100 rays per burst. Taps and floor marks still
 * use exact hitTestAsync calls. ARKit already casts its grid off the main queue. */
const ARCORE_HIT_GRID = 10
/** Feature points held between featurePoints() calls. Past this, new points are dropped. */
const POINT_BUFFER_LIMIT = 6000
/**
 * LiDAR batches held between lidarPoints() calls. The plugin sends one every half second and the scanner reads every 750 ms, so a
 * call finds one or two; a page that stops reading for a while keeps this many and drops the batches after them.
 */
const LIDAR_BUFFER_LIMIT = 8
/** Vertical field of view used until the first projection arrives: the same fallback 8th Wall uses. */
const DEFAULT_FOV_Y_DEG = 60
/** Class on <html> while the native camera shows through the page. */
const NATIVE_CLASS = 'native-ar'
/** ARKit's error domain (ARErrorDomain), and its code for a camera the person has not allowed (ARError.Code.cameraUnauthorized). */
const ARKIT_ERROR_DOMAIN = 'com.apple.arkit.error'
const ARKIT_CAMERA_UNAUTHORIZED = 103

type Point3 = { x: number; y: number; z: number }

export type JpegDecoder = (jpeg: Uint8Array, width: number, height: number) => Promise<Uint8ClampedArray>

/** The AR runtime stopped the native session while it ran (NativeARProvider.onSessionFailed). */
export interface NativeSessionFailure {
  /** The runtime's own words. */
  message: string
  /** The runtime's error code and its domain (ARError.Code in ARKit's domain), or null where the event gave none. */
  code: number | null
  domain: string | null
  /** No pose had arrived: the session never ran, so there is no scan to end, and the preflight verdict has said why. */
  beforeFirstPose: boolean
}

/** The part of a three.js renderer this provider uses. Injectable, so tests need no WebGL. */
export interface NativeRenderer {
  setPixelRatio(ratio: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  clear(): void
  render(scene: THREE.Scene, camera: THREE.Camera): void
  dispose(): void
}

/** One batch of LiDAR points and the frame epoch it was read in, as NativeARProvider.lidarPoints() hands it over. */
export interface LidarFrame {
  batch: LidarBatch
  /** The epoch of the frame the depth was captured in (src/ar/frame-epoch.ts), not the one current when the batch is read. */
  epoch: number
  /** When that frame was captured, in milliseconds on the native clock, or null for an event that carried no time. */
  timestampMs: number | null
}

export interface NativeARProviderOptions {
  /** The plugin. Defaults to the shell's ScanAR plugin. null means there is no native layer. */
  plugin?: ScanARPlugin | null
  /** Builds the web runtime used when the native session cannot start. Omitted: a failed start rejects. */
  fallback?: () => Promise<ARProvider>
  /** Turns a JPEG into RGBA pixels at the frame's size. Defaults to createImageBitmap plus a canvas. */
  decodeJpeg?: JpegDecoder
  /** Builds the renderer on the overlay canvas. Defaults to a transparent THREE.WebGLRenderer. */
  createRenderer?: (canvas: HTMLCanvasElement) => NativeRenderer
  /** Requests the next frame and returns a handle to cancel it. Defaults to requestAnimationFrame. */
  schedule?: (callback: () => void) => unknown
  cancel?: (handle: unknown) => void
  /** Monotonic milliseconds. Defaults to performance.now(). */
  now?: () => number
  /**
   * Start the session with depth (LiDAR, or ARCore's depth API) where the device reports it, so that
   * captureFrame() can return a frame's depth map when asked. A device without depth starts as usual. Defaults to
   * what the build says (keyframeDepthWanted, ../capture/keyframe-depth-feature.ts): no, unless it was made to send it.
   */
  depth?: boolean
  /**
   * A saved world map (iOS) to start from, so this session relocalizes into the coordinates of the scan that
   * saved it. A name with no saved map starts a fresh session, and worldMapState() reports `missing`.
   * A function is asked at each start, so a Place chosen after the provider was made is the one whose map is used.
   */
  worldMap?: string | (() => string | null | undefined)
  /**
   * Start the session with the LiDAR depth layer (ARKit's scene depth, unprojected to points with the camera's colour) where the
   * phone says it has a scanner (`capabilities().lidar`): the plugin then sends `lidar` events, and lidarPoints() hands them over.
   * Off by default, and with it off nothing is asked of the plugin that was not before: no listener, no start option. A function is
   * asked at each start, so the person's choice on the start screen is the one read when the scan begins (src/ar/lidar-layer.ts).
   */
  lidar?: boolean | (() => boolean)
}

function identityPose(): Pose {
  return { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
}

function clampCell(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.round(value)))
}

function unrefTimer(handle: ReturnType<typeof setTimeout>): void {
  ;(handle as { unref?: () => void }).unref?.()
}

function devicePixelRatioOrOne(): number {
  return typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
}

/** What the Android plugin's start() rejects with when the camera is refused (ScanARPlugin.java). */
const CAMERA_REFUSED = 'Camera permission was not granted, so AR cannot start.'

/**
 * The capabilities once the camera has been answered, for a start that wants depth. Before the camera is granted, the
 * Android plugin cannot probe ARCore's depth (its probe session needs the camera) and reports none. Asked here, the
 * camera prompt comes at the moment start() would have shown it, so it is still the one prompt. It is asked whatever
 * Capacitor has recorded short of a grant: 'denied' is also what a prompt dismissed with Back leaves behind. Android
 * answers a refusal for good at once, without a dialog. Any answer but a grant ends the start as the plugin's
 * cameraPermissionCallback would, with its words, so start() does not ask again (Capacitor reports a first refusal as
 * 'prompt-with-rationale', not 'denied'). The refusal ends the start there too: start() does not hand it to the web
 * runtime, whose getUserMedia would ask again. A camera already granted, a plugin without Capacitor's permission
 * methods or a request that itself fails leaves the capabilities as they were. start() then asks as it always has.
 */
async function capabilitiesOnceCameraAnswered(
  plugin: ScanARPlugin,
  capabilities: NativeARCapabilities,
): Promise<NativeARCapabilities> {
  if (!plugin.checkPermissions || !plugin.requestPermissions) return capabilities
  const state = await plugin.checkPermissions().catch(() => null)
  if (!state?.camera || state.camera === 'granted') return capabilities
  const answered = await plugin.requestPermissions({ permissions: ['camera'] }).catch(() => null)
  if (!answered?.camera) return capabilities
  if (answered.camera !== 'granted') throw new Error(CAMERA_REFUSED)
  return (await plugin.capabilities().catch(() => null)) ?? capabilities
}

/** Places the overlay canvas over the native camera rect, in CSS pixels, with a transparent background. */
function placeCanvas(canvas: HTMLCanvasElement, rect: NativeRect): void {
  canvas.classList.add('ar-native-canvas')
  canvas.style.setProperty('--ar-native-x', `${rect.x}px`)
  canvas.style.setProperty('--ar-native-y', `${rect.y}px`)
  canvas.style.setProperty('--ar-native-w', `${rect.width}px`)
  canvas.style.setProperty('--ar-native-h', `${rect.height}px`)
}

/** Lets the native camera show through the page while the native session runs. */
function enterTransparentPage(): void {
  if (typeof document === 'undefined') return
  document.documentElement.classList.add(NATIVE_CLASS)
}

function leaveTransparentPage(): void {
  if (typeof document === 'undefined') return
  document.documentElement.classList.remove(NATIVE_CLASS)
}

/** A native frame time (seconds on the native layer's clock) as the tracker's milliseconds, or null for an event that carries none. */
function frameClockMs(timestamp: unknown): number | null {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp * 1000 : null
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** The default JPEG decoder: a browser image decode, read back as RGBA. */
async function decodeJpegToRgba(jpeg: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(new Blob([jpeg as unknown as BlobPart], { type: 'image/jpeg' }))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('2D canvas is unavailable, so the frame cannot be decoded')
    ctx.drawImage(bitmap, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height).data
  } finally {
    bitmap.close()
  }
}

function defaultRenderer(canvas: HTMLCanvasElement): NativeRenderer {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true })
  renderer.setClearColor(0x000000, 0)
  return renderer
}

/** The longest world map name the native side accepts: the limit ScanARPlugin.swift applies to a file name. */
export const WORLD_MAP_NAME_MAX = 64
const WORLD_MAP_NAME = /^[A-Za-z0-9_-]+$/

/**
 * The world map name for a Place, or undefined when the Place has none. The default world is shared by every scan
 * made without a Place, so it never gets a map: it would mix unrelated rooms. A name the native side could not use
 * as a file name is dropped here, so it can never fail a native start.
 */
export function worldMapNameFor(world: string | null | undefined): string | undefined {
  if (!world || world === 'default') return undefined
  if (world.length > WORLD_MAP_NAME_MAX || !WORLD_MAP_NAME.test(world)) return undefined
  return world
}

/** The Place named in the page address (?world=), as a world map name. Undefined outside a browser. */
function worldMapNameFromPage(): string | undefined {
  if (typeof location === 'undefined') return undefined
  return worldMapNameFor(new URLSearchParams(location.search).get('world'))
}

/** What a requested world map came to: the native start's state, or 'unsupported' where the platform keeps none. */
export type WorldMapState = NativeWorldMapStart | 'unsupported'

/**
 * What NativeARProvider.captureRoom() came to: the room RoomPlan took, read by readRoomPlanRoom with the surfaces it left
 * out; the person closing RoomPlan; RoomPlan or the plugin refusing, in its words; a room that did not read; or, with
 * nothing asked and nothing stopped, no room capture here.
 */
export type RoomCapture =
  | { outcome: 'kept'; room: RoomPlanRoom; dropped: number; stopped?: string }
  | { outcome: 'cancelled' }
  | { outcome: 'failed'; reason: string }
  | { outcome: 'unreadable'; reason: RoomPlanRejection }
  | { outcome: 'unavailable' }

/**
 * The depth map that came back with `frame`, as RawDepth. Throws when the payload, its size or the projection is not
 * usable. Older ARKit maps and ARCore grids lack evidence for photo registration.
 * They remain explicitly unverified, even at exactly the same resolution.
 *
 * The plugins send a display-oriented projection that maps onto the frame, so the intrinsics are in the pixels of their
 * JPEG. A camera has square pixels, so an fx and fy that disagree (intrinsicsProblem) mean the projection and
 * the frame are not of one shape, a landscape size with a portrait projection for one, and nothing is reported.
 */
function rawDepthOf(frame: NativeFrame, source: DepthSource | null): RawDepth {
  const { width, height, metersBase64 } = frame.depth!
  if (!depthDimensionsOk(width, height)) throw new Error(`a ${width} x ${height} depth map is not one a keyframe carries`)
  // All 16 finite: intrinsicsFromProjection alone reads a missing principal-point term as a centred one.
  assertMatrix16(frame.projection, 'projection')
  const intrinsics = intrinsicsFromProjection(frame.projection, { width: frame.width, height: frame.height })
  const problem = intrinsicsProblem(intrinsics)
  if (problem) throw new Error(`the projection does not give the ${frame.width} x ${frame.height} frame its intrinsics (${problem})`)
  const depth: RawDepth = {
    width,
    height,
    meters: decodeFloat32Base64(metersBase64, width * height),
    intrinsics,
    registration: 'unverified',
    ...(source ? { source } : {}),
  }
  const match = frame.depth!.alignment
  if (source !== 'arkit' || (match === undefined && frame.quarterTurns === undefined)) return depth
  const { quarterTurns, sourceWidth: w, sourceHeight: h } = frame
  if (!match || !Number.isFinite(frame.timestamp) || frame.timestamp < 0 || frame.timestamp !== match.timestamp ||
      match.fullFrame !== true || quarterTurns === undefined || ![0, 1, 2, 3].includes(quarterTurns) ||
      quarterTurns !== match.quarterTurns || !w || !h || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
      w !== (quarterTurns % 2 ? match.sensorHeight : match.sensorWidth) ||
      h !== (quarterTurns % 2 ? match.sensorWidth : match.sensorHeight)) {
    throw new Error('depth and JPEG do not identify the same oriented camera frame')
  }
  // The native encoder always fits the entire sensor to the requested long
  // edge. Compare both rounded dimensions and the independent camera lens.
  const fits = (x: number, y: number) => {
    const resize = Math.max(x, y) / Math.max(w, h)
    return resize > 0 && resize <= 1 && Math.round(w * resize) === x && Math.round(h * resize) === y
  }
  const lens = intrinsicsFromNative(frame.intrinsics, frame.width, frame.height)
  if (!fits(frame.width, frame.height) || !fits(width, height) ||
      !lens || !depthFitsPhoto({ ...depth, registration: 'color-frame' }, lens)) {
    throw new Error('depth grid and full JPEG calibration disagree')
  }
  // Native confidence is in the same row order as the turned depth image.
  // Unknown levels or a partial map must never pass as high-confidence depth.
  if (match.confidenceBase64 !== undefined) {
    const count = width * height
    if (typeof match.confidenceBase64 !== 'string' || match.confidenceBase64.length !== 4 * Math.ceil(count / 3)) {
      throw new Error('invalid confidence grid size')
    }
    const levels = base64ToBytes(match.confidenceBase64)
    if (levels.length !== count || levels.some(v => v > 2)) throw new Error('invalid confidence grid')
    for (let i = 0; i < count; i++) if (levels[i] === 0) depth.meters[i] = 0
  }
  if (!depth.meters.some(z => Number.isFinite(z) && z > 0)) throw new Error('no usable depth samples')
  depth.registration = 'color-frame'
  return depth
}

/** The depth map of a frame as RawDepth, or undefined: one that cannot be read costs the depth and never the frame. */
function depthIfReadable(frame: NativeFrame, source: DepthSource | null): RawDepth | undefined {
  if (!frame.depth) return undefined
  try {
    return rawDepthOf(frame, source)
  } catch (err) {
    console.warn('[native-ar] dropped the depth map of a frame:', err instanceof Error ? err.message : String(err))
    return undefined
  }
}

/** A listener of discontinuities, and where it is subscribed: to this provider's own tracker, and to the web runtime once one has taken over. */
interface DiscontinuitySubscription {
  listener: FrameDiscontinuityListener
  offNative: () => void
  offWeb: (() => void) | null
}

export class NativeARProvider implements ARProvider, ImageHitTestContract {
  private readonly plugin: ScanARPlugin | null
  private readonly fallback: (() => Promise<ARProvider>) | null
  private readonly decodeJpeg: JpegDecoder
  private readonly makeRenderer: (canvas: HTMLCanvasElement) => NativeRenderer
  private readonly scheduleFrame: (callback: () => void) => unknown
  private readonly cancelFrame: (handle: unknown) => void
  private readonly now: () => number
  private readonly depth: boolean | undefined
  /** Read at each start(): the Place the scan is being made in may be chosen after this provider is. */
  private readonly worldMapSource: () => string | null
  /** The map name this session was started with, or null. Set by start(). */
  private worldMapName: string | null = null

  /** Set once the native session has failed and the web runtime has taken over. */
  private delegate: ARProvider | null = null
  /** Why the native session did not start, when it fell back. */
  private failure: string | null = null
  private verdictCallback: ((verdict: PreflightVerdict) => void) | null = null
  private verdictTimer: ReturnType<typeof setTimeout> | null = null
  private handles: NativeListenerHandle[] = []
  /**
   * The teardown stop() began, until it has finished. stop() cannot wait (ARProvider.stop() returns nothing), and the plugin's
   * stop() can take a while to answer: the iOS plugin replies only after it saves a named Place's world map. A start() that
   * reached the plugin in between, with the same options, was handed the old session back, which the pending stop then tore
   * down. So start() waits for this first, without a bound: a start that went ahead of a late stop would be torn down by it, in
   * this provider and in the plugin's one AR view. Both plugins always answer stop(): Android once its UI thread has released the
   * session, iOS once ARKit has answered getCurrentWorldMap, which it always does, and the map is written.
   */
  private stopping: Promise<void> | null = null
  /**
   * Whether the native events are read: set as the listeners are added, and cleared at once when a teardown begins, before
   * the plugin is asked to stop. The listeners stay until the plugin has answered (teardownNative says why), and an event
   * that reaches them meanwhile, sent before the plugin stopped or still on its way over the bridge, is of a session that is
   * ending, and is dropped.
   */
  private sessionEvents = false
  /**
   * Counts stop() calls. A stop that comes while start() is still under way finds no session running to stop: it asks the plugin
   * to stop after the start (teardownNative), and the start, seeing the count move, sets up nothing more and does not hand over
   * to the web runtime (start, startNative).
   */
  private stops = 0
  /** True while startNative() runs, so a teardown in the middle of it asks the plugin to stop the session it may be starting. */
  private startingNative = false
  private nativeRunning = false
  /** Whether the running native session was started with depth: asked for, and reported by the device. */
  private depthRunning = false
  /** The runtime that measures the depth, from the plugin's capabilities. */
  private depthSource: DepthSource | null = null
  private startedAt: number | null = null
  private renderer: NativeRenderer | null = null
  private scene: THREE.Scene | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private frameHandle: unknown = null
  private drawnTransform: number[] | null = null
  private captureInFlight = false
  /** Whether the running plugin encodes keyframes itself (`capabilities().keyframeJpeg`). */
  private keyframeJpeg = false
  /** Whether the running plugin captures rooms with RoomPlan (`capabilities().roomPlan`: the iOS app on a LiDAR iPhone). */
  private roomPlanSupported = false
  /**
   * True from the moment captureRoom() hands the session to RoomPlan until the session is torn down. The scan is over then:
   * nothing more of the session is read (sessionEvents) or captured from it (refuseAfterFailure).
   */
  private roomCaptureOpen = false
  /** Set once the room capture has ended this session (captureRoom); a new start clears it, as it clears sessionFailure. */
  private endedForRoom = false
  private keyframeInFlight = false
  private firstPoseAt: number | null = null
  private floorPoseAt: number | null = null
  /**
   * What the native layer reported before the first pose, through its `error` event (Android) or its `failed` event (iOS). A
   * camera it cannot open (a refusal on iOS, a camera another app holds on Android) arrives this way, after `start()` has
   * resolved, and is the reason there will be no pose.
   */
  private cameraError: string | null = null
  /**
   * Why ARKit stopped the native session while it ran (the plugin's `failed` event), until the next native start. The plugin has
   * ended the session by then, so a capture or a hit test is refused with this, and never answered from a session that failed.
   */
  private sessionFailure: string | null = null
  private readonly failureListeners = new Set<(failure: NativeSessionFailure) => void>()
  /** The run of the native session the last `reset` event named: 1 from start(). A run already counted is not counted again. */
  private nativeRun = 1
  private pose: Pose = identityPose()
  private transform: number[] | null = null
  private projection: number[] | null = null
  private tracking: TrackingStatus = 'UNKNOWN'
  private fovYDeg = DEFAULT_FOV_Y_DEG
  private aspect = 1
  private pendingPoints: Point3[] = []
  /** What the LiDAR layer asked for at each start: false unless the person turned it on. */
  private readonly lidarWanted: () => boolean
  /** Whether the running native session was started with the LiDAR layer, and so sends `lidar` events. */
  private lidarRunning = false
  /** LiDAR batches that arrived since lidarPoints() was last called, each with the epoch of the frame it was read in. */
  private pendingLidar: LidarFrame[] = []
  private warnedLidarPayload = false
  private hitGrid: { cols: number; rows: number; samples: NativeHitSample[] } | null = null
  /**
   * Frame epochs of the native session: the same detector the web runtimes use, fed here and nowhere else. Held-back events are
   * told to listeners once a pose has been read to the end (`flush()`), so a listener that asks the provider finds its epoch, its
   * pose and the points it has not been handed all of one frame.
   */
  private readonly epochs = new FrameEpochTracker({}, { deferNotify: true })
  /** The native frame time, in milliseconds, of the last pose the tracker was given. Null before one, and after the session ends. */
  private lastFrameMs: number | null = null
  private warnedNoFrameTime = false
  /** The last tracking line written to the console, so a status is logged when it changes and not at every pose. */
  private loggedTracking: string | null = null
  private readonly subscriptions = new Set<DiscontinuitySubscription>()
  /** The world map state the last native start reported. Null when no map was asked for. */
  /** Whether the platform keeps world maps, from the plugin's capabilities. False until the native session starts. */
  private worldMapSupported = false
  private worldMapResult: WorldMapState | null = null
  /** The native planes (./native-scene.ts), where the plugin sends them. Kept after a stop until the next native start. */
  private nativeScene: NativeScene | null = null

  constructor(options: NativeARProviderOptions = {}) {
    this.plugin = options.plugin !== undefined ? options.plugin : scanARPlugin()
    this.fallback = options.fallback ?? null
    this.decodeJpeg = options.decodeJpeg ?? decodeJpegToRgba
    this.makeRenderer = options.createRenderer ?? defaultRenderer
    this.scheduleFrame = options.schedule ?? ((callback) => requestAnimationFrame(() => callback()))
    this.cancelFrame = options.cancel ?? ((handle) => cancelAnimationFrame(handle as number))
    this.now = options.now ?? (() => performance.now())
    this.depth = options.depth
    const lidar = options.lidar
    this.lidarWanted = typeof lidar === 'function' ? lidar : () => lidar === true
    const wanted = options.worldMap
    this.worldMapSource = typeof wanted === 'function'
      ? () => worldMapNameFor(wanted()) ?? worldMapNameFromPage() ?? null
      : wanted !== undefined
        ? () => worldMapNameFor(wanted) ?? null
        : () => worldMapNameFromPage() ?? null
  }

  /** Why the native session did not start and the web runtime took over, on the latest start. Null while native is running. */
  nativeFailure(): string | null {
    return this.failure
  }

  /**
   * Why ARKit stopped the native session (the `failed` event, onSessionFailed), or null when it has not since the last start.
   * This provider has stopped by then, so activeRuntime() reads `idle` as before a start: this tells the two apart.
   */
  sessionFailed(): string | null {
    return this.sessionFailure
  }

  /**
   * Why the native session ended under the scan, or null when it has not since the last start: ARKit failed it
   * (sessionFailed), or the room capture took it as the scan ended (captureRoom). No session runs again in that scan, and the
   * provider reads `idle` as before a start, which this tells apart.
   */
  sessionEnded(): string | null {
    return this.sessionFailure ?? (this.endedForRoom ? 'the scan ended for the room capture' : null)
  }

  /** `native` while the ARKit / ARCore session runs, `fallback` once the web runtime has taken over. */
  activeRuntime(): 'native' | 'fallback' | 'idle' {
    if (this.delegate) return 'fallback'
    return this.nativeRunning ? 'native' : 'idle'
  }

  /**
   * The web runtime (8th Wall or WebXR) that took over after the native session failed to start, or null while the native session
   * runs. For a screen or a log that has to say which runtime the numbers come from: every call the scanner makes is forwarded to
   * it already.
   */
  webRuntime(): ARProvider | null {
    return this.delegate
  }

  /**
   * What the saved world map came to when the native session started: `loaded` (the session starts from it and
   * relocalizes into its coordinates), `missing` (no map has that name), `unreadable` (a file exists but does not
   * decode), `rejected` (ARKit refused it, and the session started again without it, so this scan is not in the
   * Place's earlier coordinates; a refusal after start() answered arrives with the `reset` event), or `unsupported`
   * (this platform keeps no world maps). Null when no map was asked for, or the native session is not running.
   */
  worldMapState(): WorldMapState | null {
    if (this.delegate) return null
    return this.nativeRunning ? this.worldMapResult : null
  }

  /**
   * Saves the native session's world map under `name`, so a later session with that name relocalizes into
   * this room's coordinates. The map stays on the phone. Rejects when the native session is not running, and
   * on platforms without world maps.
   */
  async saveWorldMap(name: string): Promise<NativeWorldMapSaved> {
    if (this.delegate) throw new Error('World maps need the native AR session, which is not running')
    this.refuseAfterFailure()
    const plugin = this.plugin
    if (!plugin || !this.nativeRunning) throw new Error('Native AR is not running')
    if (!this.worldMapSupported || !plugin.saveWorldMap) throw new Error('World maps are not available on this platform')
    return plugin.saveWorldMap({ name })
  }

  /**
   * Whether captureRoom() would ask the plugin: the native session runs, is not stopping or failed, and its plugin captures
   * rooms with RoomPlan (`capabilities().roomPlan`). False after a hand-over to the web runtime, and on Android.
   */
  canCaptureRoom(): boolean {
    return !this.delegate && this.nativeRunning && this.stopping === null && this.sessionFailure === null
      && !this.roomCaptureOpen && this.roomPlanSupported && typeof this.plugin?.captureRoom === 'function'
  }

  /**
   * Takes the room with Apple's RoomPlan on this scan's own session, as the scan ends (src/ar/room-model.ts), and puts it in
   * `sceneGraph`, so the save, the floor plan and the things have it (./room-plan-scene.ts). The plugin shows RoomPlan's screen over the app on the running ARKit session
   * (ScanARPlugin+RoomPlan.swift), so the room is in the frame of the scan's poses as long as ARKit keeps tracking, and the
   * room's `frame` says whether it did. The walk is over from the call on: nothing more of the session is read or captured
   * here, and once the plugin answers this provider stops, whatever the person did on RoomPlan's screen.
   *
   * Never rejects (RoomCapture says what came of it). `unavailable`, when canCaptureRoom() is false, asks nothing and stops
   * nothing.
   */
  async captureRoom(): Promise<RoomCapture> {
    const plugin = this.plugin
    if (!this.canCaptureRoom() || !plugin?.captureRoom) return { outcome: 'unavailable' }
    // The room is in the frame the scan ended in.
    const epoch = this.epochs.epoch
    this.sessionEvents = false
    this.roomCaptureOpen = true
    this.endedForRoom = true
    try {
      const answer = await plugin.captureRoom()
      if (answer?.room === undefined || answer.room === null) return { outcome: 'cancelled' }
      const read = readRoomPlanRoom(answer.room)
      if ('rejected' in read) return { outcome: 'unreadable', reason: read.rejected }
      this.nativeScene ??= new NativeScene('arkit')
      this.nativeScene.setRoomPlan(read.room, epoch)
      return { outcome: 'kept', room: read.room, dropped: read.dropped, ...(answer.stopped ? { stopped: answer.stopped } : {}) }
    } catch (err) {
      return { outcome: 'failed', reason: err instanceof Error ? err.message : String(err) }
    } finally {
      this.stop()
    }
  }

  async start(canvas: HTMLCanvasElement): Promise<void> {
    if (this.delegate) {
      await this.delegate.start(canvas)
      return
    }
    // A stop still on its way to the plugin lands first (see `stopping`).
    if (this.stopping) await this.stopping.catch(() => undefined)
    const stops = this.stops
    // What an earlier start's failure said is not this start's.
    this.failure = null
    try {
      await this.startNative(canvas, stops)
    } catch (err) {
      await this.teardownNative()
      // Stopped while it started (the iOS plugin refuses a start that a stop overtook): nothing failed that the web runtime could
      // stand in for, and the page has asked for no session.
      if (this.stops !== stops) return
      if (!this.fallback) throw err
      // A refused camera is not something the web runtime can stand in for: it needs the camera too. On Android its
      // getUserMedia would only put the camera question to the person again, straight after their "Don't allow". The
      // refusal goes to the page as it is, which says "Camera access is blocked" (startFailureVerdict, ./preflight.ts).
      if (err instanceof Error && err.message === CAMERA_REFUSED) throw err
      this.failure = err instanceof Error ? err.message : String(err)
      console.warn('[native-ar] the native session did not start; using the web runtime:', this.failure)
      try {
        const delegate = await this.fallback()
        this.delegate = delegate
        if (this.verdictCallback) delegate.onPreflightVerdict?.(this.verdictCallback)
        // Listeners were attached before this start, as src/main.ts attaches the epoch log and the re-anchor flow; the web runtime
        // is the one whose frames they have to hear now.
        for (const subscription of this.subscriptions) this.subscribeToWeb(subscription)
        await delegate.start(canvas)
      } catch (webFailure) {
        console.warn('[native-ar] the web runtime did not start either:', webFailure instanceof Error ? webFailure.message : String(webFailure))
        throw reportedStartFailure(err, webFailure)
      }
    }
  }

  private async startNative(canvas: HTMLCanvasElement, stops: number): Promise<void> {
    const plugin = this.plugin
    if (!plugin) throw new Error('the ScanAR plugin is not available in this build')
    this.startingNative = true
    try {
      await this.startNativeSession(plugin, canvas, stops)
    } finally {
      this.startingNative = false
    }
  }

  private async startNativeSession(plugin: ScanARPlugin, canvas: HTMLCanvasElement, stops: number): Promise<void> {
    this.sessionFailure = null
    this.endedForRoom = false
    this.nativeRun = 1
    // Listen before starting, so the first pose cannot be lost in between.
    this.sessionEvents = true
    this.handles = await Promise.all([
      plugin.addListener('pose', (e) => this.onPose(e)),
      plugin.addListener('points', (e) => this.onPoints(e)),
      plugin.addListener('hits', (e) => this.onHits(e)),
      plugin.addListener('tracking', (e) => this.onTracking(e.state)),
      plugin.addListener('error', (e) => this.onNativeError(e.message)),
      // iOS only: ARKit failed the session, or started it again in a new coordinate frame. Android sends neither of these two.
      plugin.addListener('failed', (e) => this.onFailed(e)),
      plugin.addListener('reset', (e) => this.onReset(e)),
      plugin.addListener('viewport', (e) => this.onViewport(canvas, e)),
    ])
    // Only a platform that keeps world maps is asked for one. Android would ignore the name, and a null result would
    // then read as "none was asked for", so 'unsupported' says what happened instead.
    let capabilities = await plugin.capabilities().catch(() => null)
    // ARCore's depth probe opens a session, which it cannot do until the camera is granted. So before the first grant
    // `depth` reads false on a phone that has depth. Where depth is wanted, the camera is asked for first and the probe
    // run again. Only with ARCore installed (`supported`): start() installs it before it asks for the camera. A probe
    // without it says no whatever the camera.
    const depthWanted = keyframeDepthWanted(this.depth, capabilities?.engine)
    if (depthWanted && capabilities?.engine === 'arcore' && capabilities.supported && capabilities.depth !== true) {
      capabilities = await capabilitiesOnceCameraAnswered(plugin, capabilities)
    }
    this.worldMapSupported = capabilities?.worldMap === true
    this.keyframeJpeg = capabilities?.keyframeJpeg === true
    this.roomPlanSupported = capabilities?.roomPlan === true
    // Planes come only after start(), so listening here, between the capabilities and the start, misses none. A new
    // session's planes are in a new frame: the last session's, kept for its export, go.
    this.nativeScene = null
    if (capabilities?.planes === true) {
      const scene = new NativeScene(capabilities.engine === 'arkit' ? 'arkit' : 'arcore')
      this.nativeScene = scene
      // Pushed once added, so a stop meanwhile, which takes the list as it is then, leaves it to abandonStart().
      const planes = await plugin.addListener('planes', (e) => this.onPlanes(scene, e))
      this.handles.push(planes)
    }
    // The LiDAR layer is asked for only where the person turned it on and the phone says it has a scanner, and only then is anything
    // listened for or added to the start. Without it the session is the one it was before the layer existed.
    const lidar = this.lidarWanted() && capabilities?.supported === true && capabilities.lidar === true
    if (lidar) {
      const handle = await plugin.addListener('lidar', (e) => this.onLidar(e))
      this.handles.push(handle)
    }
    this.worldMapName = this.worldMapSource()
    const sendMap = this.worldMapName !== null && this.worldMapSupported
    // Both plugins refuse a session with depth the device cannot give, which would cost the person the native runtime
    // altogether, so depth is asked for only where the device says it has it.
    const depth = depthWanted && capabilities?.depth === true
    this.depthSource = capabilities?.engine === 'arkit' || capabilities?.engine === 'arcore' ? capabilities.engine : null
    if (this.stops !== stops) return this.abandonStart()
    const hitGrid = capabilities?.engine === 'arcore' ? ARCORE_HIT_GRID : HIT_GRID
    const startOptions: Parameters<ScanARPlugin['start']>[0] = sendMap
      ? { depth, hitGrid, worldMap: this.worldMapName ?? undefined }
      : { depth, hitGrid }
    if (lidar) startOptions.lidar = true
    const result = await plugin.start(startOptions)
    // A stop() while the plugin was starting (the iOS plugin answers a start with a saved map only once ARKit has taken it or
    // refused it) has asked the plugin to stop after this start: the session it answered with is ending, and is not run here.
    if (this.stops !== stops) return this.abandonStart()
    this.depthRunning = depth
    this.lidarRunning = lidar
    this.pendingLidar = []
    this.warnedLidarPayload = false
    if (this.worldMapName === null) this.worldMapResult = null
    else if (!this.worldMapSupported) this.worldMapResult = 'unsupported'
    else this.worldMapResult = result.worldMap ?? null
    this.nativeRunning = true
    this.startedAt = this.now()
    const rectAspect = result.rect.height > 0 ? result.rect.width / result.rect.height : 1
    this.aspect = result.cameraAspect > 0 ? result.cameraAspect : rectAspect
    placeCanvas(canvas, result.rect)
    this.renderer = this.makeRenderer(canvas)
    this.renderer.setPixelRatio(devicePixelRatioOrOne())
    this.renderer.setSize(result.rect.width, result.rect.height, false)
    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera()
    this.camera.matrixAutoUpdate = false
    this.camera.matrixWorldAutoUpdate = false
    enterTransparentPage()
    this.scheduleNextFrame()
    this.armVerdict()
  }

  stop(): void {
    if (this.delegate) {
      this.delegate.stop()
      return
    }
    this.stops += 1
    // One teardown at a time: a second stop() while the first is on its way would ask the plugin to stop twice.
    if (this.stopping) return
    const stopping = this.teardownNative()
    this.stopping = stopping
    const settled = () => {
      if (this.stopping === stopping) this.stopping = null
    }
    stopping.then(settled, settled)
  }

  /**
   * Asks the plugin to stop first, and removes the listeners only once it has answered, when it sends no more events. The iOS
   * plugin's listener list is changed on Capacitor's bridge queue while the plugin walks it on the main queue to send an event,
   * with no lock between the two (CAPPlugin.m), so a removal while events still flow can fail natively. And the plugin is asked
   * before anything here waits: a page that is going away, whose pagehide teardown calls stop() (src/capture/scan-teardown.ts),
   * may run nothing after that.
   */
  private async teardownNative(): Promise<void> {
    this.sessionEvents = false
    if (this.verdictTimer !== null) {
      clearTimeout(this.verdictTimer)
      this.verdictTimer = null
    }
    if (this.frameHandle !== null) {
      this.cancelFrame(this.frameHandle)
      this.frameHandle = null
    }
    const handles = this.handles
    this.handles = []
    // A start still under way may yet start a session: the plugin answers its calls in order, so this stop ends it.
    if ((this.nativeRunning || this.startingNative) && this.plugin) await this.plugin.stop().catch(() => undefined)
    await Promise.all(handles.map((handle) => handle.remove().catch(() => undefined)))
    this.nativeRunning = false
    this.depthRunning = false
    this.lidarRunning = false
    this.pendingLidar = []
    this.keyframeJpeg = false
    this.roomPlanSupported = false
    this.roomCaptureOpen = false
    this.worldMapResult = null
    // A later start is a new map: its first trustworthy frame begins a new epoch instead of being compared with this session's.
    this.epochs.noteSessionEnd()
    this.lastFrameMs = null
    this.floorPoseAt = null
    this.warnedNoFrameTime = false
    this.loggedTracking = null
    this.renderer?.dispose()
    this.renderer = null
    this.drawnTransform = null
    this.scene = null
    this.camera = null
    leaveTransparentPage()
  }

  /**
   * What a start does when a stop() came while it was under way. That stop has asked the plugin to stop (teardownNative), and
   * removed the listeners there were then. The ones this start added since are removed once the plugin has answered that stop,
   * for the reason teardownNative waits for it.
   */
  private async abandonStart(): Promise<void> {
    if (this.stopping) await this.stopping.catch(() => undefined)
    const late = this.handles
    this.handles = []
    await Promise.all(late.map((handle) => handle.remove().catch(() => undefined)))
  }

  private scheduleNextFrame(): void {
    this.frameHandle = this.scheduleFrame(() => this.renderFrame())
  }

  private freshView(): boolean {
    return this.floorPoseAt !== null && this.now() - this.floorPoseAt <= MAX_CAPTURE_POSE_AGE_MS
      && !!this.projection && this.projection[0]! > 0 && this.projection[5]! > 0
  }

  private renderFrame(): void {
    this.frameHandle = null
    if (!this.nativeRunning || !this.renderer || !this.scene || !this.camera) return
    // The native preview is behind a transparent canvas. Redrawing that
    // canvas at device resolution when it holds no decals wastes a GPU pass.
    if (this.scene.children.length && this.transform && this.projection && this.freshView()) {
      // onPose owns a new transform array for each accepted sample. A
      // 120 Hz display can ask for the same 30/60 Hz camera frame again.
      if (this.drawnTransform !== this.transform) {
        // Display-oriented, as the projection is (native-bridge.ts, NativePoseEvent.transform), so the two go in unchanged.
        this.camera.matrixWorld.fromArray(this.transform)
        this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert()
        this.camera.projectionMatrix.fromArray(this.projection)
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert()
        this.renderer.render(this.scene, this.camera)
        this.drawnTransform = this.transform
      }
    } else if (this.drawnTransform) {
      this.renderer.clear()
      this.drawnTransform = null
    }
    this.scheduleNextFrame()
  }

  // ── Native events ─────────────────────────────────────────────────────────

  private onPose(event: NativePoseEvent): void {
    if (!this.sessionEvents || !this.nativeRunning) return
    if (!isMatrix16(event.transform)) {
      console.warn('[native-ar] dropped a pose event with a malformed transform')
      return
    }
    // A delayed pose cannot restore an outdated floor view or replace a
    // newer tracking state. The native clock is monotonic within a session.
    const timestamp = frameClockMs(event.timestamp)
    if (timestamp !== null && this.lastFrameMs !== null && timestamp <= this.lastFrameMs) return
    if (!this.belongsToCurrentFrame(timestamp)) return
    const pose = poseFromTransform(event.transform)
    const status = trackingStatusFromNative(event.tracking)
    const reason = trackingReasonFromNative(event.tracking)
    this.logTracking(status, reason)
    try {
      // A turned screen turns the pose's axes in one frame, which is not the tracking jumping. The sensor's axes stay.
      const sensor = event.sensorRotation
      const watched = Array.isArray(sensor) && sensor.length === 4 && sensor.every(Number.isFinite)
        ? { ...pose, rotation: { x: sensor[0]!, y: sensor[1]!, z: sensor[2]!, w: sensor[3]! } }
        : pose
      this.watchFrame(event.timestamp, watched, status, reason)
      // Preserve the native clock for tracking. Only the display freshness
      // budget is reduced by time already spent awaiting native delivery.
      const age = event.ageMs === undefined ? 0 : event.ageMs
      this.floorPoseAt = timestamp !== null && status === 'NORMAL' && isMatrix16(event.projection)
        && Number.isFinite(age) && age >= 0 ? this.now() - age : null
      this.pose = pose
      this.transform = event.transform.slice()
      this.tracking = status
      if (isMatrix16(event.projection)) {
        this.projection = event.projection.slice()
        this.fovYDeg = fovYDegFromProjection(event.projection)
        this.aspect = aspectFromProjection(event.projection)
      }
      if (this.firstPoseAt === null) {
        this.firstPoseAt = this.now()
        this.emitVerdict()
      }
    } finally {
      this.epochs.flush()
    }
  }

  /**
   * Gives the frame to the epoch tracker, before the pose cache is overwritten, as the web providers do. The clock is the native
   * frame time and not the page's: events can be held back by the bridge (the WebView is paused with the app), and a pause is as
   * long as the frame times either side of it say, not as the time the page took to hear. A pose with no frame time cannot be
   * watched, and the page says so once instead of going without.
   */
  private watchFrame(timestamp: unknown, pose: Pose, status: TrackingStatus, reason: string | undefined): void {
    const tMs = frameClockMs(timestamp)
    if (tMs === null) {
      if (!this.warnedNoFrameTime) {
        this.warnedNoFrameTime = true
        console.warn('[native-ar] pose events carry no frame time, so frame shifts cannot be watched in this session')
      }
      return
    }
    // The same frame again, or a clock that went back, is not a new observation, and the tracker must not be fed one (see `observe`).
    if (this.lastFrameMs !== null && tMs <= this.lastFrameMs) return
    this.lastFrameMs = tMs
    const shift = this.epochs.observe({ tMs, pose, status, reason })
    if (shift) this.noteFrameShift(shift)
  }

  /**
   * The status and reason are written to the console on every change, and each discontinuity as it begins, in the form the web
   * providers use (`[8thwall] trackingStatus:`, `[webxr] frame discontinuity`): a device run reads them from there over the
   * ?debug=remote relay, and it is what sizes the thresholds in ./frame-epoch.ts (device experiment DX4).
   */
  private logTracking(status: TrackingStatus, reason: string | undefined): void {
    const line = reason && reason !== status ? `${status} (${reason})` : status
    if (line === this.loggedTracking) return
    this.loggedTracking = line
    console.log('[native-ar] trackingStatus:', line)
  }

  /**
   * A discontinuity began a new epoch. What was gathered from the frame before it is not handed over in the new one: the points
   * not yet drained and the hit grid were read in the old frame, and a drain or a hit test stamps whatever epoch is current. The
   * frame that carried the discontinuity is read after this, in the new epoch.
   */
  private noteFrameShift(shift: FrameDiscontinuity): void {
    this.pendingPoints = []
    this.hitGrid = null
    console.warn(`[native-ar] frame discontinuity ${shift.epoch}: ${shift.cause}`, JSON.stringify(shift))
  }

  /**
   * The epoch the frame captured at native time `tMs` was recorded in: the epoch of the last discontinuity at or before it. A frame
   * the provider has not seen the end of (newer than every pose it has been given) is in the epoch it is in.
   */
  private epochAt(tMs: number | null): number {
    if (tMs === null) return this.epochs.epoch
    const log = this.epochs.log
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i]!.atMs <= tMs) return log[i]!.epoch
    }
    return log.length > 0 ? log[0]!.epoch - 1 : this.epochs.epoch
  }

  // Grid casts and queued bridge events can finish after a frame reset.
  // Before any shift there is only one possible coordinate system. After
  // that, never promote an undated measurement into the current room.
  private belongsToCurrentFrame(tMs: number | null): boolean {
    if (this.epochs.epoch === 0) return true
    return tMs !== null && this.epochAt(tMs) === this.epochs.epoch
  }

  private onPoints(event: NativePointsEvent): void {
    if (!this.sessionEvents || !this.nativeRunning || !Array.isArray(event.points)) return
    if (!this.belongsToCurrentFrame(frameClockMs(event.timestamp))) return
    for (let i = 0; i + 2 < event.points.length; i += 3) {
      if (this.pendingPoints.length >= POINT_BUFFER_LIMIT) break
      const p = { x: event.points[i], y: event.points[i + 1], z: event.points[i + 2] }
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) this.pendingPoints.push(p)
    }
  }

  /**
   * A `lidar` event: decoded now and filed under the epoch of the frame it was captured in, which `epochAt` finds from the event's
   * own time. That is right only if the page has seen the frame's pose by now, since a discontinuity is found from the poses: the
   * plugin sends a batch only on a frame whose pose it has just sent (ScanARPlugin.swift), and the bridge delivers them in order.
   * Not cleared by a frame shift as the feature points are: those are stamped with the epoch current when they are read, and these
   * already carry the right one. An event that does not read is dropped, with one line in the log a session.
   */
  private onLidar(event: NativeLidarEvent): void {
    if (!this.sessionEvents || !this.nativeRunning || !this.lidarRunning) return
    if (this.pendingLidar.length >= LIDAR_BUFFER_LIMIT) return
    const batch = decodeLidarEvent(event)
    if (!batch) {
      if (!this.warnedLidarPayload) {
        this.warnedLidarPayload = true
        console.warn('[native-ar] dropped a lidar event that did not read')
      }
      return
    }
    const timestampMs = frameClockMs(event.timestamp)
    this.pendingLidar.push({ batch, epoch: this.epochAt(timestampMs), timestampMs })
  }

  /** A `planes` event, recorded in the epoch of the frame it was read in. */
  private onPlanes(scene: NativeScene, event: NativePlanesEvent): void {
    if (!this.sessionEvents || !this.nativeRunning || this.nativeScene !== scene) return
    // A pose can establish a new frame before its first plane batch arrives.
    if (this.belongsToCurrentFrame(frameClockMs(event?.timestamp))) scene.onPlanes(event, this.epochs.epoch)
  }

  private onHits(event: NativeHitsEvent): void {
    if (!this.sessionEvents || !this.nativeRunning) return
    if (!this.belongsToCurrentFrame(frameClockMs(event.timestamp))) return
    const { cols, rows, samples } = event
    if (!(cols > 0 && rows > 0) || !Array.isArray(samples) || samples.length !== cols * rows) return
    this.hitGrid = { cols, rows, samples }
  }

  private onTracking(state: string): void {
    if (!this.sessionEvents) return
    const status = trackingStatusFromNative(state)
    this.tracking = status
    if (status !== 'NORMAL') this.floorPoseAt = null
    this.logTracking(status, trackingReasonFromNative(state))
    // The one state a pose cannot carry: no more poses are coming (ARKit interrupted, ARCore paused with the app). Every other
    // state arrives inside the next pose, whose frame time dates it. This event has no frame time, so it is dated by the last pose:
    // the loss began no earlier than that, and how long it lasted is read from the frame times either side, not from when the
    // page happened to hear of it (a page that was paused too hears it late).
    if (status !== 'NOT_AVAILABLE' || this.lastFrameMs === null) return
    try {
      this.epochs.observe({ tMs: this.lastFrameMs, pose: null, status })
    } finally {
      this.epochs.flush()
    }
  }

  // ── Preflight ─────────────────────────────────────────────────────────────

  onPreflightVerdict(callback: (verdict: PreflightVerdict) => void): void {
    this.verdictCallback = callback
    this.delegate?.onPreflightVerdict?.(callback)
  }

  /**
   * Calls `listener` when ARKit fails the native session while it runs (the iOS plugin's `failed` event). By then the plugin has
   * ended the session and this provider has stopped: no more poses are coming, and a capture is refused with ARKit's reason. The
   * page ends the scan and says why (src/main.ts). A failure before the first pose has no scan to end (`beforeFirstPose`), and
   * the preflight verdict has said why already. The web runtimes have no such event, so after a hand-over nothing calls it.
   * Returns a function that ends the subscription.
   */
  onSessionFailed(listener: (failure: NativeSessionFailure) => void): () => void {
    this.failureListeners.add(listener)
    return () => {
      this.failureListeners.delete(listener)
    }
  }

  private armVerdict(): void {
    this.emitVerdict()
    const timer = setTimeout(() => {
      this.verdictTimer = null
      this.emitVerdict()
    }, FIRST_POSE_TIMEOUT_MS)
    unrefTimer(timer)
    this.verdictTimer = timer
  }

  /**
   * An `error` event of the native layer (the Android plugin's; the iOS plugin sends `failed`). Before the first pose it is the
   * reason there will be none, so the person is told what it says as a start failure is told (a camera that was refused reads as
   * a camera that was refused), at once and not after the first-pose timeout. After the first pose it is only logged: the session
   * was running.
   */
  private onNativeError(message: string): void {
    if (!this.sessionEvents) return
    console.warn('[native-ar]', message)
    this.tellStartFailure(message)
  }

  /** Before the first pose, `message` is why there will be none: the person is told it once, as a start failure is told. */
  private tellStartFailure(message: string): void {
    if (this.firstPoseAt !== null || this.cameraError !== null || this.delegate) return
    this.cameraError = message
    this.emitVerdict()
  }

  /**
   * The `failed` event: ARKit stopped the session, and the plugin has ended it as stop() ends it (native-bridge.ts,
   * NativeFailedEvent). Before the first pose it is also why there is none, told as a start failure is, and a camera ARKit was
   * not allowed reads as a refused camera whatever words the phone's language gives it. Either way the session is over: this
   * provider stops too, drops what it gathered from the session's last frames, refuses captures with the reason
   * (refuseAfterFailure), and tells the page (onSessionFailed).
   */
  private onFailed(event: NativeFailedEvent): void {
    if (!this.sessionEvents) return
    const message = typeof event?.message === 'string' && event.message !== '' ? event.message : 'the AR session failed'
    const code = typeof event?.code === 'number' && Number.isFinite(event.code) ? event.code : null
    const domain = typeof event?.domain === 'string' ? event.domain : null
    console.warn('[native-ar] the native session failed:', message, JSON.stringify({ code, domain }))
    const beforeFirstPose = this.firstPoseAt === null
    if (beforeFirstPose) {
      const refused = code === ARKIT_CAMERA_UNAUTHORIZED && domain === ARKIT_ERROR_DOMAIN
      this.tellStartFailure(refused ? `camera permission denied: ${message}` : message)
    }
    this.sessionFailure = message
    this.pendingPoints = []
    this.pendingLidar = []
    this.hitGrid = null
    this.stop()
    const failure: NativeSessionFailure = { message, code, domain, beforeFirstPose }
    for (const listener of [...this.failureListeners]) {
      try {
        listener(failure)
      } catch (err) {
        console.warn('[native-ar] a session failure listener threw:', err)
      }
    }
  }

  /**
   * A session ARKit has failed answers nothing: its last frame is not a current one. Nor does one handed to RoomPlan: the scan
   * is over, and its frames are RoomPlan's walk.
   */
  private refuseAfterFailure(): void {
    if (this.sessionFailure !== null) throw new Error(`AR stopped: ${this.sessionFailure}`)
    if (this.roomCaptureOpen) throw new Error('AR stopped: the scan ended for the room capture')
  }

  /** Moves the overlay with the camera. The poses after it carry the projection for the new shape. */
  private onViewport(canvas: HTMLCanvasElement, event: NativeViewportEvent): void {
    if (!this.sessionEvents || !this.nativeRunning || !this.renderer) return
    const { rect, cameraAspect } = event
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return
    this.aspect = cameraAspect > 0 ? cameraAspect : rect.width / rect.height
    placeCanvas(canvas, rect)
    this.renderer.setSize(rect.width, rect.height, false)
    // The last pose was for the old shape.
    this.drawnTransform = null
    this.floorPoseAt = null
    // So were the last hits: a tap waits for the next ones.
    this.hitGrid = null
  }

  /**
   * The `reset` event: ARKit started the session again in a new coordinate frame (native-bridge.ts, NativeResetEvent), with the
   * new run's first frame and before its pose. The epoch tracker hears it as it hears WebXR's reference-space reset, with no
   * transform, since ARKit gives none: what was recorded before it is in the old frame, and the points and the hit grid read
   * there are dropped (noteFrameShift). A run already counted is not counted again. A refused map changes what
   * worldMapState() says.
   */
  private onReset(event: NativeResetEvent): void {
    if (!this.sessionEvents || !this.nativeRunning) return
    const run = typeof event?.session === 'number' && Number.isFinite(event.session) ? event.session : null
    if (run !== null) {
      if (run <= this.nativeRun) return
      this.nativeRun = run
    }
    if (event?.worldMap === 'rejected' && this.worldMapResult !== null && this.worldMapResult !== 'unsupported') {
      this.worldMapResult = 'rejected'
    }
    console.warn(`[native-ar] the native session started again in a new frame: ${event?.reason ?? 'no reason given'}`)
    // Dated by its own frame time, or, without one, by the last pose: the new frame began no earlier than that.
    this.floorPoseAt = null
    const tMs = frameClockMs(event?.timestamp) ?? this.lastFrameMs
    if (tMs === null) return
    try {
      const shift = this.epochs.noteReset(tMs, null)
      if (shift) this.noteFrameShift(shift)
    } finally {
      this.epochs.flush()
    }
  }

  private emitVerdict(): void {
    if (!this.verdictCallback) return
    if (this.cameraError !== null && this.firstPoseAt === null) {
      // The native session runs only in the iOS and Android apps.
      this.verdictCallback(startFailureVerdict(new Error(this.cameraError), { appShell: true }))
      return
    }
    this.verdictCallback(firstFrameVerdict({
      sawCameraFrame: this.nativeRunning,
      sawPose: this.firstPoseAt !== null,
      elapsedMs: this.startedAt === null ? 0 : this.now() - this.startedAt,
    }))
  }

  // ── ARProvider ────────────────────────────────────────────────────────────

  getScene(): THREE.Scene | null {
    if (this.delegate) return this.delegate.getScene?.() ?? null
    return this.scene
  }

  getPoseAgeMs() {
    if (this.delegate) return this.delegate.getPoseAgeMs?.() ?? null
    return this.floorPoseAt === null ? null : this.now() - this.floorPoseAt
  }

  getTrackingDiagnostics(): TrackingDiagnostics {
    if (this.delegate?.getTrackingDiagnostics) return this.delegate.getTrackingDiagnostics()
    if (this.delegate) return { status: this.delegate.trackingStatus(), poseJumps: 0, lastJumpM: 0 }
    // The status is the one trackingStatus() answers, which a tracking event updates between two poses.
    return { ...this.epochs.diagnostics(), status: this.tracking }
  }

  async captureFrame(timeoutMs = 4000, request?: CaptureRequest): Promise<RawFrame> {
    if (this.delegate) return this.delegate.captureFrame(timeoutMs)
    this.refuseAfterFailure()
    if (!this.plugin || !this.nativeRunning) throw new Error('Native AR is not running')
    if (this.captureInFlight) throw new Error(CAPTURE_PENDING_MESSAGE)
    this.captureInFlight = true
    // In the same call as the JPEG, so the two are of one camera frame.
    const wantDepth = request?.depth === true && this.depthRunning
    const source = this.depthSource
    try {
      const frame = await withTimeout(
        this.plugin.captureFrame({ depth: wantDepth }),
        timeoutMs,
        'Timed out waiting for camera frame',
      )
      // The epoch the frame was captured in, read before the decode, which can take a while: a discontinuity in between must not
      // label a frame of the old coordinate frame with the new one (RawFrame.epoch).
      const epoch = this.epochAt(frameClockMs(frame.timestamp))
      const pixels = await this.decodeJpeg(base64ToBytes(frame.jpegBase64), frame.width, frame.height)
      const depth = wantDepth ? depthIfReadable(frame, source) : undefined
      const intrinsics = intrinsicsFromNative(frame.intrinsics, frame.width, frame.height)
      return {
        pixels,
        width: frame.width,
        height: frame.height,
        pose: poseFromTransform(frame.transform),
        timestamp: frame.timestamp,
        epoch,
        ...(depth ? { depth } : {}),
        ...(intrinsics ? { intrinsics } : {}),
      }
    } finally {
      this.captureInFlight = false
    }
  }

  /**
   * Keyframes the native layer encodes itself, once, where it says it can (the iOS plugin). The web runtime's after a
   * hand-over, which for 8th Wall and WebXR is none.
   */
  get captureKeyframe(): ARProvider['captureKeyframe'] {
    const web = this.delegate
    if (web) {
      const forwarded = web.captureKeyframe
      return forwarded ? forwarded.bind(web) : undefined
    }
    if (!this.keyframeJpeg || !this.nativeRunning) return undefined
    return (request, timeoutMs) => this.captureEncodedKeyframe(request, timeoutMs)
  }

  private async captureEncodedKeyframe(request: KeyframeRequest, timeoutMs = 4000): Promise<EncodedKeyframe> {
    this.refuseAfterFailure()
    if (!this.plugin || !this.nativeRunning) throw new Error('Native AR is not running')
    // A flag of its own: a keyframe being taken never refuses the shutter's captureFrame(), and the plugin answers both.
    if (this.keyframeInFlight) throw new Error('Keyframe capture already pending')
    this.keyframeInFlight = true
    const wantDepth = request.depth === true && this.depthRunning
    const source = this.depthSource
    try {
      const frame = await withTimeout(
        this.plugin.captureFrame({ depth: wantDepth, maxLongEdge: request.maxLongEdgePx, jpegQuality: request.quality }),
        timeoutMs,
        'Timed out waiting for camera frame',
      )
      const epoch = this.epochAt(frameClockMs(frame.timestamp))
      const jpeg = base64ToBytes(frame.jpegBase64)
      const { width, height } = frame
      if (!(width > 0 && height > 0 && jpeg.byteLength > 0)) throw new Error('the native layer sent no keyframe picture')
      const depth = wantDepth ? depthIfReadable(frame, source) : undefined
      const intrinsics = intrinsicsFromNative(frame.intrinsics, width, height)
      const exposure = exposureFromNative(frame.exposure)
      const motionBlurPx = motionBlurFromNative(frame.motionBlurPx)
      return {
        jpeg,
        width,
        height,
        sourceWidth: frame.sourceWidth ?? width,
        sourceHeight: frame.sourceHeight ?? height,
        pose: poseFromTransform(frame.transform),
        timestamp: frame.timestamp,
        epoch,
        ...(depth ? { depth } : {}),
        ...(intrinsics ? { intrinsics } : {}),
        ...(exposure ? { exposure } : {}),
        ...(motionBlurPx !== undefined ? { motionBlurPx } : {}),
      }
    } finally {
      this.keyframeInFlight = false
    }
  }

  /**
   * Only expose a registered map here. This convenience path has no field
   * to tell its consumer that a map belongs to an unverified camera.
   */
  async captureDepth(): Promise<{ width: number; height: number; meters: Float32Array } | null> {
    if (this.delegate || !this.plugin || !this.nativeRunning || this.sessionFailure !== null || this.roomCaptureOpen) return null
    const frame = await this.plugin.captureFrame({ depth: true })
    const depth = depthIfReadable(frame, this.depthSource)
    if (depth?.registration !== 'color-frame') return null
    const { width, height, meters } = depth
    return { width, height, meters }
  }

  /**
   * A hit from the latest grid of samples, nearest to the point. The grid is refreshed by the
   * native layer a few times a second, so this answers without a round trip. Callers that need
   * the exact point use hitTestAsync().
   */
  hitTest(x: number, y: number): HitResult | null {
    if (this.delegate) return this.delegate.hitTest(x, y)
    const grid = this.hitGrid
    if (!grid || !Number.isFinite(x) || !Number.isFinite(y)) return null
    const col = clampCell(x * grid.cols - 0.5, grid.cols)
    const row = clampCell(y * grid.rows - 0.5, grid.rows)
    // The nearest sample can miss a surface its neighbour hits, so look one cell out.
    let best: HitResult | null = null
    let bestDistance = Infinity
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const r = row + dr
        const c = col + dc
        if (r < 0 || c < 0 || r >= grid.rows || c >= grid.cols) continue
        const hit = this.sampleToHit(grid.samples[r * grid.cols + c])
        if (!hit) continue
        const distance = Math.hypot((c + 0.5) / grid.cols - x, (r + 0.5) / grid.rows - y)
        if (distance < bestDistance) {
          best = hit
          bestDistance = distance
        }
      }
    }
    return best
  }

  /** An exact hit test at normalised coordinates of the overlay rect, asked of the native session. */
  async hitTestAsync(x: number, y: number): Promise<HitResult | null> {
    if (this.delegate) {
      return this.delegate.hitTestAsync ? this.delegate.hitTestAsync(x, y) : this.delegate.hitTest(x, y)
    }
    if (!this.plugin || !this.nativeRunning || this.sessionFailure !== null || this.roomCaptureOpen) return null
    return this.sampleToHit(await this.plugin.hitTest({ x, y }))
  }

  private sampleToHit(sample: NativeHitSample | undefined): HitResult | null {
    if (!sample || !sample.hit || !Array.isArray(sample.position) || sample.position.length !== 3) return null
    const [x, y, z] = sample.position
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    const position = { x, y, z }
    const q = sample.rotation
    const rotation = Array.isArray(q) && q.length === 4
      ? { x: q[0], y: q[1], z: q[2], w: q[3] }
      : { x: 0, y: 0, z: 0, w: 1 }
    const reported = sample.distance
    const distance = typeof reported === 'number' && reported > 0 ? reported : poseDistance(position, this.pose.position)
    return { position, rotation, distance }
  }

  /** Feature points gathered since the last call, kept inside the 8th Wall distance band. Each point is returned once. */
  featurePoints(): Array<{ x: number; y: number; z: number }> {
    if (this.delegate) return this.delegate.featurePoints()
    if (!this.nativeRunning || this.pendingPoints.length === 0) return []
    const points = this.pendingPoints
    this.pendingPoints = []
    return points.filter((p) => usefulWorldPoint(p, this.pose))
  }

  /** Whether the running native session is sending LiDAR points: the person turned the layer on, and the phone has the scanner. */
  lidarActive(): boolean {
    return !this.delegate && this.nativeRunning && this.lidarRunning
  }

  /**
   * The LiDAR batches that arrived since the last call, oldest first, each with the epoch of the frame it was read in. Each is
   * returned once. Empty for a session that was not started with the layer, and after a hand-over to the web runtime.
   */
  lidarPoints(): LidarFrame[] {
    if (this.delegate || !this.nativeRunning || this.pendingLidar.length === 0) return []
    const frames = this.pendingLidar
    this.pendingLidar = []
    return frames
  }

  getPose(): Pose {
    if (this.delegate) return this.delegate.getPose()
    return { position: { ...this.pose.position }, rotation: { ...this.pose.rotation } }
  }

  isTracking(): boolean {
    if (this.delegate) return this.delegate.isTracking()
    return this.firstPoseAt !== null
  }

  trackingStatus(): TrackingStatus {
    if (this.delegate) return this.delegate.trackingStatus()
    return this.tracking
  }

  get floorView(): ARProvider['floorView'] {
    if (this.delegate) return this.delegate.floorView?.bind(this.delegate)
    return () => {
      if (!this.nativeRunning || !this.projection || !this.transform || !this.freshView()) return null
      return { pose: this.getPose(), intrinsics: intrinsicsFromProjection(this.projection, { width: 1000, height: 1000 }) }
    }
  }

  getCameraFovY(): number {
    if (this.delegate) return this.delegate.getCameraFovY()
    return this.fovYDeg
  }

  getCameraAspect(): number {
    if (this.delegate) return this.delegate.getCameraAspect()
    return this.aspect
  }

  // ── The optional members the alignment flows read ─────────────────────────────────────────────────
  //
  // Where a web runtime has taken over, each of these is that runtime's, and a member it does not have reads as absent here too:
  // the flows decide by presence (calibrationEpochField, calibrationTapSampler, stampScale), and a wrapper that answered for a
  // runtime that does not would claim an epoch, a unit or a burst nothing measured. That is why they are accessors that give the
  // function, or undefined, and not methods that always answer. The function is bound to the runtime, so a caller that keeps it
  // keeps the right `this`. The page reads them after start() except the discontinuity listeners, which it attaches before.

  /**
   * Calls `listener` at each discontinuity: the native session's while it runs, and the web runtime's once one has taken over,
   * whichever was the case when the listener was attached. The returned function ends the subscription in both.
   */
  onFrameDiscontinuity(listener: FrameDiscontinuityListener): () => void {
    const subscription: DiscontinuitySubscription = { listener, offNative: this.epochs.subscribe(listener), offWeb: null }
    this.subscriptions.add(subscription)
    this.subscribeToWeb(subscription)
    return () => {
      this.subscriptions.delete(subscription)
      subscription.offNative()
      subscription.offWeb?.()
      subscription.offWeb = null
    }
  }

  private subscribeToWeb(subscription: DiscontinuitySubscription): void {
    if (this.delegate && !subscription.offWeb) subscription.offWeb = this.delegate.onFrameDiscontinuity?.(subscription.listener) ?? null
  }

  /** The epoch the runtime is in: the native session's own tracker's, or the web runtime's. Absent when the web runtime keeps none. */
  get getFrameEpoch(): ARProvider['getFrameEpoch'] {
    const web = this.delegate
    if (!web) return () => this.epochs.epoch
    const forwarded = web.getFrameEpoch
    return forwarded ? () => forwarded.call(web) : undefined
  }

  /**
   * Absent while the native session runs: a hit test over the bridge answers with no frame to pair it with (its pose, its status,
   * its time), so there is nothing a burst could say of each frame, and a native tap is read with one hit, as `sampleTap()` does
   * for a provider without a burst (`TapSample.source` says `single-hit` and its scatter is null). The web runtime's, after a hand-over.
   *
   * `calibrationTapSampler()` decides whether to tell a person to hold still when the page builds it, before the session starts,
   * and there is no burst then, so it never does here. After a hand-over to a runtime that has a burst the burst runs, and the
   * person is still not told to hold still: the tap is refused for scatter if the phone moved, which says so.
   */
  get hitTestBurstAsync(): ARProvider['hitTestBurstAsync'] {
    const web = this.delegate
    const forwarded = web?.hitTestBurstAsync
    return forwarded ? forwarded.bind(web) : undefined
  }

  /**
   * Absent while the native session runs: the plugins give one JPEG still on request (`captureFrame()`), not a stream of frames
   * each with its pose and projection, so the printed-marker reader has nothing to pair and is told `no-frame-feed`
   * (src/ar/fiducial/tag-capture.ts). The web runtime's after a hand-over.
   */
  get onCameraFrame(): ARProvider['onCameraFrame'] {
    const web = this.delegate
    const forwarded = web?.onCameraFrame
    return forwarded ? forwarded.bind(web) : undefined
  }

  /**
   * `'metric'` while the native session runs, on the platform SDKs' contract: ARCore documents its `Pose` translation in metres
   * (https://developers.google.com/ar/reference/java/com/google/ar/core/Pose), and the ARKit pages read for this
   * (`ARCamera.transform`, `ARPlaneAnchor.extent`) name no unit, so the iOS half rests on the same contract and is adopted, not
   * measured (ADR 0005 rule 5). The web runtime's after a hand-over, which for 8th Wall in its default scale is `'arbitrary'`: a
   * scan made there is not stamped metric because the shell is native.
   */
  get scaleKind(): ARProvider['scaleKind'] {
    const web = this.delegate
    if (!web) return (): ScaleKind => 'metric'
    const forwarded = web.scaleKind
    return forwarded ? (since) => forwarded.call(web, since) : undefined
  }

  /** True while the native session runs: there is no estimate to wait for. The web runtime's after a hand-over. */
  get scaleReady(): ARProvider['scaleReady'] {
    const web = this.delegate
    if (!web) return () => true
    const forwarded = web.scaleReady
    return forwarded ? () => forwarded.call(web) : undefined
  }

  /** `'native-metric'` while the native session runs (src/world/scale-mode.ts). The web runtime's after a hand-over. */
  get scaleMode(): ARProvider['scaleMode'] {
    const web = this.delegate
    if (!web) return (): ScaleMode => 'native-metric'
    const forwarded = web.scaleMode
    return forwarded ? (since) => forwarded.call(web, since) : undefined
  }

  /** Runtime anchors: the web runtime's when it has them (WebXR, where the browser grants the feature), otherwise none. */
  get anchors(): AnchorCapability | undefined {
    return this.delegate?.anchors
  }

  /**
   * The room as the native runtime knows it: its planes, where the plugin sends them. Kept after the native session stops,
   * until the next native start. The web runtime's after a hand-over.
   */
  get sceneGraph(): SceneCapability | undefined {
    if (this.delegate) return this.delegate.sceneGraph
    return this.nativeScene ?? undefined
  }

  /**
   * Where a point on the captured camera frame is, in the coordinates `hitTestAsync()` takes. The native layer shows the whole
   * camera image in the overlay rect and takes a hit test in that rect's normalised coordinates, and the captured frame is the
   * whole image, so the point is its own: no crop, whatever window surrounds the rect. After a hand-over it is the web runtime's
   * own mapping, or, for one with none, the window cover-crop the resolver gives any provider.
   */
  imagePointToHitTestPoint(
    x: number,
    y: number,
    imageSize: ViewSize | undefined,
    viewportSize: ViewSize | undefined,
  ): { x: number; y: number } {
    const web = this.delegate as (ARProvider & Partial<ImageHitTestContract>) | null
    if (!web) return { x, y }
    return typeof web.imagePointToHitTestPoint === 'function'
      ? web.imagePointToHitTestPoint(x, y, imageSize, viewportSize)
      : imagePointToViewportPoint(x, y, imageSize, viewportSize)
  }
}

/** A native AR provider. Pass `fallback` to keep the web runtimes as the way back when native cannot start. */
export function createNativeARProvider(options: NativeARProviderOptions = {}): NativeARProvider {
  return new NativeARProvider(options)
}
