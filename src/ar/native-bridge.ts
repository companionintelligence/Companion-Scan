/**
 * The ScanAR Capacitor plugin as the web app sees it: its methods, its events, and how the
 * plugin is found. The native code is mobile/ios/App/App/ScanARPlugin.swift (ARKit) and
 * mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java (ARCore).
 *
 * The plugin is read from Capacitor.Plugins, so the web build bundles no native code, and a
 * browser (or a shell without the plugin) reports "no native layer" rather than failing.
 */
import { isNativeShell } from '../shared/api-base.ts'
import type { KeyframeExposure } from '../shared/keyframe-camera.ts'
import type { NativeHeadingAnswer } from '../geo/native-heading.ts'

export interface NativeListenerHandle {
  remove(): Promise<void>
}

export interface NativeARCapabilities {
  /** `ios` or `android`, or `web` when a native layer answered without a platform. */
  platform: string
  /** The AR runtime behind the plugin. */
  engine: 'arkit' | 'arcore' | 'none'
  /** True when a native AR session can start on this device right now. */
  supported: boolean
  /**
   * True when the device can also return metric depth (LiDAR, or ARCore's depth API). On Android it is false until the
   * camera has been granted: ARCore's probe needs the camera (NativeARProvider asks for it first where depth is wanted).
   */
  depth: boolean
  /** True when the native layer can save a world map and start a session from one (ARKit only). */
  worldMap?: boolean
  /** Why `supported` is false, when the native layer knows. */
  reason?: string
  /** True while the native layer is still checking the device (ARCore, at boot). That answer is not final: ask again. */
  checking?: boolean
  /**
   * True when the AR runtime can run here but is missing or too old, so `start()` would first ask the store to install or
   * update it (ARCore through Google Play). `supported` stays false until it is installed: this says what `start()` would do,
   * and the page's choice of runtime does not read it.
   */
  installable?: boolean
  /** True when the native layer sends `planes` events (ARCore's planes on Android, ARKit's on iOS). */
  planes?: boolean
  /**
   * True when captureFrame() resizes and encodes to the `maxLongEdge` and `jpegQuality` it is given, and says the
   * frame's lens, exposure and motion blur (the iOS plugin). Absent on Android, which ignores them.
   */
  keyframeJpeg?: boolean
  /**
   * True when this phone can capture and train a Gaussian splat on itself (openSplatSolve): the iOS app on an A14 chip or
   * newer. Absent on Android.
   */
  splatSolve?: boolean
  /**
   * True when this device can capture the room with Apple's RoomPlan (captureRoom): the iOS app on a device with LiDAR
   * (RoomCaptureSession.isSupported) while a scan can start. Absent on
   * Android.
   */
  roomPlan?: boolean
  /**
   * True when this phone has a LiDAR scanner, so start() can be given `lidar: true` and the plugin then sends `lidar` events
   * (ARKit's scene depth, ScanARPlugin+Lidar.swift). The iOS app only; absent on Android. Not `depth`: that one says a depth map can
   * come back with a captured frame, and on Android it is ARCore's estimate.
   */
  lidar?: boolean
}

/**
 * A splat the iOS app made on this phone (mobile/ios/SplatKit, SplatRecord), as ScanAR.listSplats() returns it. The files
 * stay on the phone; load them with Capacitor.convertFileSrc. The paths can change when iOS moves the app's container, so
 * ask again rather than keeping them.
 */
export interface NativeSplat {
  /** One folder name under Documents/splats, for example "splat-20261129-081500". */
  id: string
  /** ISO 8601. */
  createdAt: string
  /** The splats as SPZ, Y up: what the editor loads. */
  spzPath: string
  /** The splats as a standard 3DGS PLY in the usual 3DGS axes (Y down). */
  plyPath: string
  /** Rows in the files, background splats included. */
  gaussianCount: number
  backgroundSplatCount: number
  frameCount: number
  iterations: number
  durationSeconds: number
  /** Bytes the splat's files take on the phone. */
  sizeBytes: number
  /** The foreground's centre and radius, and a position that saw it, in the SPZ's coordinates (metres, Y up). */
  center: number[]
  radius: number
  viewFrom?: number[]
}

/** A rectangle in CSS pixels, relative to the WebView. */
export interface NativeRect {
  x: number
  y: number
  width: number
  height: number
}

/** Capacitor's answer for a declared permission alias. */
export type NativePermissionState = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale'

/** What Capacitor's checkPermissions and requestPermissions return for the plugin's aliases. */
export interface NativePermissions {
  camera?: NativePermissionState
}

/** The camera moved in the WebView: an iPad or a large Android screen turned, or the app's window changed size. */
export type NativeViewportEvent = Pick<NativeStartResult, 'rect' | 'cameraAspect'>

export interface NativeStartResult {
  /**
   * Where the camera view sits, in CSS pixels. The native layer fits the whole camera
   * image inside the WebView ("contain"), so this rectangle has the camera's aspect and the
   * overlay canvas must cover exactly this rectangle.
   */
  rect: NativeRect
  /** Width over height of the camera image in display orientation. Equals rect.width / rect.height. */
  cameraAspect: number
  /**
   * Set when start() was given a world map name. `loaded`: the saved map is the session's starting map, and the
   * session relocalizes into its coordinates (tracking reads limited.relocalizing until it does). `missing`: no
   * map has that name, or the name cannot be a file name, so the session starts fresh. `unreadable`: a file exists
   * under the name but does not decode, so the session starts fresh and the file is left in place. `rejected`: the map
   * decoded but ARKit refused it (ARError invalidWorldMap), so the session started again without it, fresh, and the file is
   * left until the session's own map is saved over it. The iOS plugin waits to answer a start with a map until ARKit has
   * taken or refused it (the first frame, a refusal, or 3 s); a refusal after that arrives as a `reset` event with
   * `worldMap: 'rejected'` (NativeResetEvent).
   */
  worldMap?: NativeWorldMapStart
}

/** What a native start reports about a requested world map. */
export type NativeWorldMapStart = 'loaded' | 'missing' | 'unreadable' | 'rejected'

/** A world map saved on the phone. The map itself never leaves the device. */
export interface NativeWorldMapSaved {
  name: string
  /** Size of the archived map, in bytes. */
  bytes: number
}

export interface NativeDepthPayload {
  /** Same ARFrame and sensor field, before display orientation and JPEG resizing.
   * Confidence is one byte per turned depth pixel. Bridge only, never uploaded. */
  alignment?: {
    timestamp: number
    quarterTurns: number
    fullFrame: boolean
    sensorWidth: number
    sensorHeight: number
    confidenceBase64?: string
  }
  width: number
  height: number
  /** Float32 metres, little-endian, row-major. */
  metersBase64: string
}

export interface NativeFrame {
  /** When the camera image was captured: seconds on the native layer's monotonic clock, the same clock as the events' `timestamp`. */
  timestamp: number
  width: number
  height: number
  /** The full camera image as JPEG, in display orientation, so its aspect matches the overlay rect. */
  jpegBase64: string
  /** Camera-to-world transform, 16 numbers, column-major, in display orientation: see NativePoseEvent.transform. */
  transform: number[]
  /** Perspective projection for the overlay rect, 16 numbers, column-major. */
  projection: number[]
  depth?: NativeDepthPayload
  // The rest is the iOS plugin's alone (`capabilities().keyframeJpeg`). Read it through ./native-codec.ts.
  /** Clockwise quarter turns from the original camera image to this JPEG. */
  quarterTurns?: number
  /** The camera image's size before any resize, in display orientation. */
  sourceWidth?: number
  sourceHeight?: number
  /** The camera's pinhole in the pixels of this JPEG, from ARKit's `camera.intrinsics`, which refocusing moves. */
  intrinsics?: { fx: number; fy: number; cx: number; cy: number }
  exposure?: KeyframeExposure
  /** The motion blur estimated from the camera's motion over the exposure, in pixels of this JPEG. Absent without a motion to estimate it from. */
  motionBlurPx?: number
}

/** What captureFrame() is asked for. */
export interface NativeCaptureOptions {
  depth: boolean
  /** Resize so the JPEG's long edge is at most this, in pixels. Only a plugin whose capabilities say `keyframeJpeg`. */
  maxLongEdge?: number
  /** JPEG quality, 0 to 1, with `maxLongEdge`. */
  jpegQuality?: number
}

export interface NativePoseEvent {
  /**
   * When the camera frame behind this pose was captured: seconds on the native layer's monotonic clock (iOS: ARFrame.timestamp;
   * Android: Frame.getTimestamp(), in nanoseconds, divided by 1e9). Not a time on the page's clock, and not when the event reached
   * the page: the bridge can hold events back, and the frame time is what says how long a pause really was. The same clock stamps
   * `points`, `hits` and a captured frame. tests/unit/node/wp-09b-native-provider.test.ts reads both sources to keep this true.
   */
  timestamp: number
  /** Lower bound on pose age at native dispatch, in milliseconds. ARKit
   * reports the gap to the latest camera timestamp. Android reports time in
   * its UI queue. The WebView can add further delay before delivery. */
  ageMs?: number
  /**
   * Camera-to-world, 16 numbers, column-major, in display orientation: the camera looks down its -Z, and its +X and +Y are
   * the right and the top of the display, which are the right and the top of the captured JPEG and the axes the
   * projection maps. That is the orientation WebXR and 8th Wall poses have. The SDKs' own camera poses are the sensor's
   * (ARCore `getPose()`, "relative to the image readout"; ARKit `camera.transform`, along the phone's long axis), a quarter
   * turn about the view axis from it, so the plugins send ARCore's `getDisplayOrientedPose()` and the inverse of ARKit's
   * `viewMatrix(for: .portrait)`. Not yet checked on a device.
   */
  transform: number[]
  /** Perspective projection for the overlay rect, 16 numbers, column-major. */
  projection: number[]
  /** A native tracking state, read by trackingStatusFromNative(). */
  tracking: string
  /**
   * The camera's rotation in the sensor's own axes, x, y, z, w. `transform` turns by a quarter or a half when the screen does,
   * though the camera did not move; this does not. Used only to tell whether tracking jumped.
   */
  sensorRotation?: number[]
}

/** New feature points since the last event, flat as x, y, z, x, y, z, ... in ARKit world metres. */
export interface NativePointsEvent {
  timestamp: number
  points: number[]
}

/**
 * One batch of LiDAR depth points: ARKit's scene depth (the distances the LiDAR scanner measured) turned into points in the AR
 * world, each with the colour the camera saw there. iOS only, and only in a session that start() was given `lidar: true` for, on a
 * phone whose capabilities say `lidar` (ScanARPlugin+Lidar.swift). At most one a half second, and none while tracking is not
 * normal. Read it with decodeLidarEvent() (./native-codec.ts); NativeARProvider.lidarPoints() hands the decoded batches over.
 *
 * Three arrays, base64, in the same order, one entry a point (`count` points):
 *  - `xyzBase64`: 3 little-endian Float32 a point, metres, in the world frame of the pose events (the frame the page's points and
 *    detections are in, not the camera's);
 *  - `rgbBase64`: 3 bytes a point, the camera image's colour at the point's pixel;
 *  - `confidenceBase64`: 1 byte a point, ARKit's level: 0 low, 1 medium, 2 high.
 * The rest says what the plugin unprojected with, so the export records what was done and not what the page assumed.
 */
export interface NativeLidarEvent {
  /** When the depth frame was captured: seconds on the native layer's monotonic clock, the same clock as the pose events. */
  timestamp: number
  count: number
  xyzBase64: string
  rgbBase64: string
  confidenceBase64: string
  /** Every Nth depth pixel was read, in both directions. */
  stride: number
  /** The lowest ARKit confidence level kept (0 low, 1 medium, 2 high), and the nearest and farthest depth kept, in metres. */
  minConfidence: number
  minDepthM: number
  maxDepthM: number
  /** The size of the depth map ARKit gave, in pixels. */
  depthWidth: number
  depthHeight: number
}

export interface NativeHitSample {
  hit: boolean
  position?: number[]
  rotation?: number[]
  distance?: number
}

/** A `cols × rows` grid of hit-test samples over the overlay rect, row-major, normalised 0..1 coordinates. */
export interface NativeHitsEvent {
  timestamp: number
  cols: number
  rows: number
  samples: NativeHitSample[]
}

/**
 * One plane ARCore tracks, in the session's world frame (the frame of the pose events): the scan frame.
 */
export interface NativePlane {
  /** Stable for the plane's life in the session ("arplane-<n>"). */
  id: string
  /** ARCore's Plane.Type name: HORIZONTAL_UPWARD_FACING, HORIZONTAL_DOWNWARD_FACING or VERTICAL. */
  type: string
  /** The plane's centre (Plane.getCenterPose()), metres, x, y, z. */
  position: number[]
  /** Its rotation, x, y, z, w. Local +Y is the plane's normal, and +X and +Z span its extent. */
  rotation: number[]
  /** The outline (Plane.getPolygon()), flat as x, z, x, z, ... in the plane's local x, z, metres. */
  polygon: number[]
  /** What the runtime says the surface is: ARKit's classification (floor, wall, ceiling, table, door, window), when it has one. */
  semantic?: string
}

/**
 * The planes ARCore or ARKit tracks now (tracked and not merged into another), sent at most once a second on change or tracking recovery.
 * A plane that stops being tracked is left out without a word; one that another plane took over is named in `subsumed`,
 * once, so the page can drop it: its area is the other plane's now (`capabilities().planes`). ARKit's planes use the same
 * type names, from their alignment.
 */
export interface NativePlanesEvent {
  /** Seconds on the native layer's monotonic clock, as the pose events'. */
  timestamp: number
  planes: NativePlane[]
  /** Ids of planes merged into another since the last event. */
  subsumed?: string[]
}

/**
 * The session's tracking state. Both plugins send it each time the state changes (ARKit's `cameraDidChangeTrackingState`; on
 * Android, when ARCore's state or failure reason differs from the last frame's), and send `notAvailable` when the session stops
 * giving poses (ARKit interrupted or failed, ARCore paused with the app), which no pose event can say. The page takes each as the current
 * state, as it does a pose event's `tracking`. The event carries no `timestamp`, so the page dates a `notAvailable` by the last
 * pose it saw, for the tracking epochs (tests/unit/node/wp-09b-native-provider.test.ts).
 */
export interface NativeTrackingEvent {
  state: string
}

/** Something the native layer could not do, in words. The Android plugin sends it (a camera it cannot open, among others). */
export interface NativeErrorEvent {
  message: string
}

/**
 * The AR runtime stopped the session (iOS: ARKit's session(_:didFailWithError:), which pauses it). The plugin has already
 * ended the session as stop() ends it, a named Place's map saved first only when the session was healthy, and it sent
 * tracking `notAvailable` just before this. captureFrame() is refused from then until the next start(). A refused
 * camera arrives this way, before any pose (code 103, ARError cameraUnauthorized). iOS only.
 */
export interface NativeFailedEvent {
  /** The error's code: ARError.Code when `domain` is ARKit's (`com.apple.arkit.error`), e.g. 102 sensorFailed, 200 worldTrackingFailed. */
  code: number
  domain: string
  message: string
}

/**
 * The AR runtime started the session again in a new coordinate frame: the poses before it and after it are not in one frame.
 * Sent with the first frame of the new run, before its pose. iOS only, when an interrupted session that is not a named
 * Place's restarts (sessionShouldAttemptRelocalization says no), and when ARKit refuses the saved map the session started
 * from and it runs again without it.
 */
export interface NativeResetEvent {
  /** The new run's first frame time, on the clock of the pose events. */
  timestamp: number
  /** The session's run: 1 from start(), and one more at each reset, so the page counts each once. */
  session: number
  /** `interruption` or `worldMapRejected`. */
  reason: string
  /** Set when the saved map was refused: what start() would have said, for a page whose start was answered before. */
  worldMap?: 'rejected'
}

/** An origin anchor, as the native layer returns it from setOriginAnchor() and getOriginAnchor(). */
export interface NativeOriginAnchor {
  /** Metres, x, y, z, in the frame of the AR session that placed the origin. */
  position: number[]
  /** Quaternion, x, y, z, w. */
  rotation: number[]
  /** The heading the caller gave with the origin, or null. The native layer stores it unchanged. */
  heading: number | null
}

/** One position from Core Location (ScanARPlugin+Location.swift). iOS only. */
export interface NativePositionEvent {
  latitude: number
  longitude: number
  /** Horizontal accuracy, metres. */
  accuracy: number
  /** Metres above sea level, when Core Location has it. */
  altitude?: number
  /** When the position was taken, ms since the epoch. */
  timestamp: number
}

/** Why Core Location has no position, with the web's GeolocationPositionError codes. */
export interface NativePositionError {
  code: number
  message: string
}

/** A file the app keeps on the phone (KeptModels.java or ScanARPlugin+Models.swift): a scan's model, or the room beside it. */
export interface NativeKeptFile {
  name: string
  bytes: number
  /** ISO 8601. */
  createdAt: string
}

/** The ScanAR plugin's methods and events, as Capacitor exposes them to the web app. */
export interface ScanARPlugin {
  /** Android only. Reads the current foreground permission without prompting. */
  locationGrant?(): Promise<{ granted: boolean }>
  capabilities(): Promise<NativeARCapabilities>
  /**
   * Capacitor's own permission methods, over the aliases a plugin declares: `camera` on Android (ScanARPlugin.java).
   * Optional: the provider checks for them first. It asks for the camera itself only where an ARCore depth probe needs it.
   */
  checkPermissions?(): Promise<NativePermissions>
  requestPermissions?(options: { permissions: Array<'camera'> }): Promise<NativePermissions>
  /**
   * Opens this app's own page in the phone's settings, where its camera is turned on (A32, src/ui/fp/cant-start.ts). Optional:
   * an app built before wave 29 has no such method.
   */
  openSettings?(): Promise<void>
  /**
   * `lidar: true` starts the session with ARKit's scene depth and sends `lidar` events (NativeLidarEvent). Only on a phone whose
   * capabilities say `lidar`, and only ever sent as true: a start that does not want it leaves the key out, so the session is the
   * one it was before the layer existed.
   */
  start(options: { depth: boolean; hitGrid: number; worldMap?: string; lidar?: boolean }): Promise<NativeStartResult>
  stop(): Promise<void>
  captureFrame(options: NativeCaptureOptions): Promise<NativeFrame>
  /** A single hit test at normalised (0..1) coordinates of the overlay rect. */
  hitTest(options: { x: number; y: number }): Promise<NativeHitSample>
  /**
   * Saves the running session's world map under `name`. iOS (ARKit) only: the Android plugin has no such
   * method, so it is optional here and the provider checks for it.
   */
  saveWorldMap?(options: { name: string }): Promise<NativeWorldMapSaved>
  /**
   * Places the origin on the first feature point or plane under (x, y), normalised 0..1 over the camera rect,
   * and saves it on the device. Rejects when no surface is under the point. Optional: the Android plugin has
   * it, and the iOS plugin does not yet, so a caller checks for it before use.
   */
  setOriginAnchor?(options: { x: number; y: number; heading?: number }): Promise<{ anchor: NativeOriginAnchor }>
  /**
   * The origin this AR session placed, or `anchor: null` when this session has placed none. An origin saved by an
   * earlier session is not returned: v1 does not restore an origin across sessions. Optional, as setOriginAnchor is.
   */
  getOriginAnchor?(): Promise<{ anchor: NativeOriginAnchor | null }>
  /**
   * Opens the full-screen geo view, one label per Place at its pin: ARKit geo tracking where Apple has coverage, and
   * elsewhere world tracking placed by GPS and the compass, drawn in RealityKit (GeoViewController.swift, ADR 0017). iOS
   * only, and refused while a scan session runs, because ARKit runs one session at a time. Optional: the Android plugin
   * has no such method.
   */
  openGeoView?(options: { places: Array<{ name: string; lat: number; lng: number }> }): Promise<{ shown: number }>
  /** Closes the geo view if it is open. iOS only, like openGeoView. */
  closeGeoView?(): Promise<void>
  /**
   * Opens the full-screen splat solve: guided capture and 3D Gaussian splat training on this phone (mobile/ios/SplatKit).
   * iOS only (capabilities().splatSolve), and refused while a scan session or the geo view runs, because ARKit runs one
   * session at a time. Resolves once it is shown; `splatSolveClosed` says when it closes.
   */
  openSplatSolve?(): Promise<void>
  /** Closes the splat solve if it is open; a solve it was running keeps its captured frames. iOS only. */
  closeSplatSolve?(): Promise<void>
  /** The splats on this phone, newest first. iOS only. */
  listSplats?(): Promise<{ splats: NativeSplat[] }>
  /** Opens the system share sheet with one splat's PLY and SPZ. iOS only. */
  shareSplat?(options: { id: string }): Promise<void>
  /**
   * Shows RoomPlan's screen on the running scan's ARKit session, and resolves with the room once the person keeps it
   * (RoomPlanRoom, src/world/types.ts, read with readRoomPlanRoom), or `cancelled: true`. `stopped` is why RoomPlan did
   * not finish the room, which is then the room as far as it had got. The scan session stops sending
   * events from the call on, and the provider stops it afterwards: the walk is over. iOS only, where
   * capabilities().roomPlan is true (ScanARPlugin+RoomPlan.swift).
   */
  captureRoom?(): Promise<{ room?: unknown; stopped?: string; cancelled?: boolean }>
  /**
   * Core Location's latest heading (`CLHeading`), from true north once Core Location has a location, for the geo tracker
   * (src/geo/native-heading.ts, G31). It starts Core Location's heading on the first call, once the app has location
   * permission (it never asks for it), and `{ stop: true }` stops it. iOS only: the Android plugin has no such method.
   */
  heading?(options?: { stop?: boolean }): Promise<NativeHeadingAnswer>
  /**
   * Keeps a model on the phone, one base64 part at a time, `index` from 0. The last model part commits the save.
   * For a RoomPlan pair (iOS only), send the room first and mark every part of both files as paired.
   */
  writeKeptFile?(options: { name: string; data: string; index: number; last: boolean; paired?: boolean }): Promise<void>
  /** The files kept on this phone. */
  listKeptFiles?(): Promise<{ files: NativeKeptFile[] }>
  /** Opens the system share sheet with the named files that exist. */
  shareKeptFiles?(options: { names: string[] }): Promise<void>
  deleteKeptFiles?(options: { names: string[] }): Promise<void>
  /**
   * Watches the position with Core Location until stopLocation or until the page is gone: `location` and `locationError`
   * events (src/geo/native-position.ts). iOS only, as stopLocation is.
   */
  startLocation?(): Promise<void>
  stopLocation?(): Promise<void>
  addListener(event: 'location', listener: (e: NativePositionEvent) => void): Promise<NativeListenerHandle>
  addListener(event: 'locationError', listener: (e: NativePositionError) => void): Promise<NativeListenerHandle>
  addListener(event: 'pose', listener: (e: NativePoseEvent) => void): Promise<NativeListenerHandle>
  addListener(event: 'points', listener: (e: NativePointsEvent) => void): Promise<NativeListenerHandle>
  addListener(event: 'hits', listener: (e: NativeHitsEvent) => void): Promise<NativeListenerHandle>
  /** The LiDAR depth layer's points, when start() was given `lidar: true` (NativeLidarEvent). iOS only. */
  addListener(event: 'lidar', listener: (e: NativeLidarEvent) => void): Promise<NativeListenerHandle>
  addListener(event: 'tracking', listener: (e: NativeTrackingEvent) => void): Promise<NativeListenerHandle>
  addListener(event: 'error', listener: (e: NativeErrorEvent) => void): Promise<NativeListenerHandle>
  /** The session failed and has ended (NativeFailedEvent). iOS only. */
  addListener(event: 'diagnostic', listener: (e: {code: 'tracking_failed' | 'camera_failed' | 'save_failed' | 'upload_failed' | 'room_failed'}) => void): Promise<NativeListenerHandle>
  addListener(event: 'failed', listener: (e: NativeFailedEvent) => void): Promise<NativeListenerHandle>
  /** The session started again in a new coordinate frame (NativeResetEvent). iOS only. */
  addListener(event: 'reset', listener: (e: NativeResetEvent) => void): Promise<NativeListenerHandle>
  /** Where the camera is now (NativeViewportEvent). */
  addListener(event: 'viewport', listener: (e: NativeViewportEvent) => void): Promise<NativeListenerHandle>
  /** ARCore's or ARKit's planes, listened to when `capabilities().planes` says the plugin sends them. */
  addListener(event: 'planes', listener: (e: NativePlanesEvent) => void): Promise<NativeListenerHandle>
  /** The geo view closed, by its Close button or by closeGeoView. iOS only, like openGeoView. */
  addListener(event: 'geoViewClosed', listener: () => void): Promise<NativeListenerHandle>
  /**
   * The splat solve closed. `splatId` is the splat to show, when the person made or picked one. iOS only. Kept until a
   * listener takes it, so a reload of the page during a long solve does not lose it.
   */
  addListener(event: 'splatSolveClosed', listener: (e: { splatId?: string }) => void): Promise<NativeListenerHandle>
}

/** The ScanAR plugin, or null outside the native shell or when the shell has not registered it. */
export function scanARPlugin(): ScanARPlugin | null {
  if (!isNativeShell()) return null
  const plugins = (globalThis as unknown as { Capacitor?: { Plugins?: { ScanAR?: ScanARPlugin } } }).Capacitor
    ?.Plugins
  return plugins?.ScanAR ?? null
}

/**
 * What the native layer can do, or null when there is no native layer or it cannot answer.
 * Never throws: a failed probe is the same as no native layer, and the web runtimes take over.
 */
export async function probeNativeAR(plugin: ScanARPlugin | null = scanARPlugin()): Promise<NativeARCapabilities | null> {
  if (!plugin) return null
  try {
    return await plugin.capabilities()
  } catch {
    return null
  }
}
