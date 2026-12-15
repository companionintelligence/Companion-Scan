/**
 * main.ts — application entry point.
 *
 * Boot sequence:
 *   1. Open IndexedDB store
 *   2. Mount UI (overlay + panel)
 *   3. Detect AR runtime (native ARKit / ARCore in the shell → 8th Wall → WebXR)
 *   4. Init inference router (WebGPU worker or server path)
 *   5. Start AR session
 *   6. Wire capture button → infer → resolve → store → UI update loop
 *   7. Wire auto-capture toggle → pose-delta-based automated capture
 */
import { createEighthWallProvider, preloadSlamChunk } from './ar/eighthwall'
import { createNativeARProvider, NativeARProvider } from './ar/native'
import { rememberRoomModel, roomModelOffered, roomModelWanted } from './ar/room-model.ts'
import { LIDAR_TRACKING_STATUS, lidarLayerOffered, lidarLayerWanted, lidarStopLine, rememberLidarLayer } from './ar/lidar-layer.ts'
import { LidarCloud } from './scene/lidar-cloud.ts'
import { roomPlanSurfaceCount } from './world/room-plan.ts'
import { probeNativeAR, scanARPlugin } from './ar/native-bridge'
import { buildForcedRuntime, chooseNativeRuntime, pageForcedRuntime, settleNativeProbe, webRuntimeOrder } from './ar/runtime-select'
import { FallbackARProvider } from './ar/fallback-provider'
import { createWebXRProvider, WebXRProvider, isImmersiveARSupported } from './ar/webxr'
import { pressedByXrPanel } from './ar/xr-session-panel'
import { ScanFrameEpochLog } from './ar/frame-epoch'
import { ReanchorFlow, autosplitRequested } from './ar/reanchor-flow'
import type { FinishOutcome } from './ar/reanchor-flow'
import { createReanchorView } from './ar/reanchor-banner'
import { carryCalibration, createScanHost } from './ar/reanchor-host'
import { driftTapReader } from './ar/drift-tap'
import { CAPTURE_HELD_TEXT, displayedStatus } from './ar/reanchor-copy'
import type { ARProvider, Pose } from './ar/provider'
import { trackingIsUsable } from './ar/tracking-quality'
import { RoomScanner } from './ar/scanner'
import { runProjectCalibration } from './ar/calibration-run'
import { withdrawCalibrationDrawings } from './ar/project-calibration'
import { openPlacePickerAndWait } from './ar/calibration-exits'
import { calibrationTapSampler, probeTapReader } from './ar/calibration-taps'
import { stampScale } from './ar/engine-config'
import { alignmentStatusText, linedUpWithStoredMarks } from './ar/alignment-status'
import { PointCloud } from './scene/pointcloud'
import { CaptureModule } from './capture/capture'
import { AutoCapture } from './capture/auto-capture'
import { KeyframeStreamer } from './capture/keyframes'
import { mountKeyframeFrames } from './ui/keyframe-consent-ui'
import { createScreenWakeLock } from './capture/wake-lock'
import { armScanTeardown } from './capture/scan-teardown.ts'
import { personClipBlocked } from './capture/clip-camera'
import { logLaunchTiming } from './shared/launch-timing'

/**
 * Holds the screen awake for as long as AR is running. Acquired only after
 * provider.start() resolves — a lock taken before that would outlive a failed
 * start and keep a dead page lit.
 */
const screenWakeLock = createScreenWakeLock()
import { ScanQualityMonitor, isFrameUnusable } from './capture/quality-monitor'
import type { FrameQuality, LightingLevel, QualitySnapshot } from './capture/quality-monitor'
import { probeVerdict, startFailureVerdict, type PreflightVerdict } from './ar/preflight'
import { engineExpected, type XR8Load } from './ar/engine-state'
import { InferenceRouter, WebGpuInferenceError } from './inference/router'
import { InferServerError } from './inference/server'
import { getProvisioningStatus, provisionModel, removeProvisionedModel, estimateModelCacheBytes } from './inference/model-provisioning'
import { bucket, resolveDetections, mergeWithTargets, type WorldDetection } from './spatial/resolver'
import { startSceneObjectSync, type SceneObjectSync } from './scene/scene-objects'
import { manualTagDetection, manualTagKey } from './scene/manual-tag'
import { onAddManualTag } from './shared/scan-events'
import type { ThingCategory } from './shared/thing-categories'
import { MAX_TAG_RANGE_M, mountAddTag, tagRefusalText, type AddTag } from './ui/add-tag'
import {
  DetectionStore,
  type CaptureRecord,
  type StoredDetection,
  clearTripodCapture,
  deleteTripodSpot,
  loadTripodCapture,
  saveTripodCapture,
} from './scene/store'
import {
  ProjectStore,
  type Project,
  type ScanCalibration,
  type ScanEntry,
} from './project/project-store'
import {
  FRAME_CONFLICT_TEXT,
  adoptFrameOutcome,
  fetchPlaceList,
  noQueueHeaders,
  onFrameSettled,
  persistProjectSpatialFrame,
  resolveInitialPlace,
  retryPendingFrames,
  showFrameSyncNote,
  whenFramesSettled,
  type FrameSyncOutcome,
} from './project/frame-sync.ts'
import type { CalibrationReferencePhoto, RoomPlanRoom, ScanReviewStatus, ScenePlane, Vec3 } from './world/types'
import { AROverlay } from './ui/overlay'
import { startFrameLoop } from './ui/frame-loop.ts'
import { writeStatus, type StatusPriority } from './ui/status-line'
import { SidePanel, type ExportOutcome } from './ui/panel'
import { SessionHistory } from './ui/history'
import { previousRunNotice } from './ui/previous-run'
import { renderFtueStatus, SIGN_IN_FAILED } from './ui/ftue-status'
import { followServerState } from './ui/no-server.ts'
import { mountStartPrivacyLink } from './ui/legal-notices.ts'
import { canKeepModels, keepModel, mountKeptModels, shareKeptModel } from './ui/kept-models.ts'
import { mountScanOutbox } from './ui/scan-outbox-ui.ts'
import { openFinishSheet, type FinishAnswer, type FinishSheet } from './ui/fp/finish-sheet.ts'
import { savedToast } from './ui/fp/finish-copy.ts'
import { roomNamed, type WalkKind } from './ui/fp/room-name.ts'
import { openScansOnPhone, rowRefused, rowTooLarge } from './ui/fp/scans-on-phone.ts'
import { fpFootprint, type FootprintRoom } from './ui/fp/footprint.ts'
import { SETTINGS_COPY } from './ui/fp/settings-copy.ts'
import { SIGN_IN_WAIT, type ScanOutboxRecord, type UploadProgress } from './capture/scan-outbox.ts'
import { nativePositions } from './geo/native-position.ts'
import { initShellSignIn } from './shared/shell-sign-in'
import { resumePortalSignIn } from './ui/portal-sign-in-dialog.ts'
import { openFirstRun, type FirstRunEnd } from './ui/fp/first-run.ts'
import { openSettingsScreen, readSuggestNearest, type SettingsScreenOptions } from './ui/fp/settings-screen.ts'
import { mountHome, type Home } from './ui/fp/home.ts'
import { createHomeScreen, type HomeScreen, type PlacedFirst } from './ui/fp/home-screen.ts'
import type { WayId } from './ui/fp/home-copy.ts'
import { serverName } from './ui/fp/sign-in-page.ts'
import { mountCamera, eventToast, walkThings, type CameraHandlers, type CameraHud } from './ui/fp/camera.ts'
import { WALK_COPY, addedToast, discardBody, removedToast, sendingStopped, thingTitle } from './ui/fp/walk-copy.ts'
import { nameCategory, walkThingGroups } from './ui/fp/walk-things.ts'
import { askLeaveScan, askThingName, mountWalkMore, openSendingSheet, openThingCard, openThingsSheet, type ThingsSheetDeps, type WalkMore } from './ui/fp/walk-sheets.ts'
import { showToast } from './ui/fp/toast.ts'
import { confirmSheet } from './ui/fp/confirm.ts'
import { backStack, type LayerHandle } from './ui/fp/back-stack.ts'
import { distanceText } from './ui/ar-marks.ts'
import { contextText } from './ui/fp/camera-copy.ts'
import { linedUpWith } from './ui/fp/marks-copy.ts'
import { COACH_COPY, Coach, SendingWatch, type CoachLine } from './capture/coach.ts'
import { FootprintTiles, footprintFloorY, gapDirection, toPlan, type GapDirection, type WallSegment } from './capture/footprint-tiles.ts'
import { LOW_CONFIDENCE } from './viewer/scan-health.ts'
import { segmentOfOutline } from './viewer/schematic-map.ts'
import { serverBuilds3d, serverStages } from './shared/server-capabilities.ts'
import type { WaitingScan } from './project/home-model.ts'
import { refreshAccountState, watchAccountState } from './ui/account-chip.ts'
import { openHelp } from './ui/help-page.ts'
import { apiCredentials, apiUrl, appHasNoServer, editorPath, isDesktopShell, isNativeShell, SCAN_SERVER_CHANGE_EVENT } from './shared/api-base.ts'
import { signedHref } from './shared/url-token.ts'
import { announceScanUploaded, exportToGLB, onScanUploaded, type UploadOutcome } from './export/gltf'
import { isServerSessionId } from './shared/session-id.ts'
import { newClientId, newTakeId } from './shared/take-id.ts'
import { acquireScannerRole } from './shared/scanner-lock.ts'
import { captureCountFor, highestCaptureIndex, isSameCapture, isSameRecord } from './shared/capture-index.ts'
import { exportSessionSummary } from './export/summary'
import { GeoTracker, inFixNorth, type GeoFix } from './geo/geo-tracker'
import { GeoSessionSampler } from './geo/session-seed.ts'
import { compassRuleFromSearch } from './geo/compass-heading'
import { bearingReferenceOf, bearingWithNorth, type NorthReference } from './geo/compass-heading.ts'
import { startNativeHeadingPoll } from './geo/native-heading'
import { scanLocationMarker, type ScanLocationEntry } from './geo/scan-location-marker'
import { bearingConventionFromSearch, compassSpinTerms, formatCompassSpin } from './world/geo'
import type { RtcBroadcaster } from './rtc/broadcaster'
import { WEBRTC_LIVE_ENABLED } from './rtc/feature'
import { registerPWA } from './pwa'
import { installPageUploadQueue, RETRY_HELD_EVENT } from './page-upload-queue.ts'
import { openScanOutbox } from './capture/scan-outbox-page.ts'
import { sayFramesFromBeforeLaunch, showQueueNotice } from './ui/queue-notice.ts'
import { forgetFramesFromBeforeLaunch } from './capture/held-frames.ts'
import { startFailedNotice, startRefusedNotice } from './ui/stream-status.ts'
import { isQueuedOffline } from './shared/offline-queue.ts'
import { installRemoteLog } from './debug/remote-log'
import { iconLabel, type LucideName } from './ui/icons'
import { thingIsUnsure } from './ui/detection-facts'
import { followTheme } from './ui/theme.ts'
import { askSheet } from './ui/ask-sheet.ts'
import { rememberSavedScan, showSavedScanCard, tallyLine, type SavedScan, type ScanTally } from './ui/scan-summary.ts'
import { addUploadedScan, pointSavedScanLink, readPlaceInventory } from './ui/server-library.ts'
import { installKeyboardAvoidance } from './ui/keyboard'
import { appShell, motionDenialNotice } from './ui/platform-advice.ts'
import { AUTO_CAPTURE_KEY, ONBOARDING_KEY, PLACE_SELECTION_SESSION_KEY, SCAN_ENDED_AT_KEY, UPLOADED_TAGS_KEY } from './shared/storage-keys'
import { foldedTagScans, keptFactsLine, sendTagEdit, tagEditOf, UploadedTags, type TagChange, type TagEditSender } from './scene/uploaded-tags.ts'
import { hasDebugFlag } from './shared/debug-flags'
import { formatPoseDelta, poseDelta } from './capture/pose-delta'
import { installProbeLog } from './capture/probe-log'
import {
  UPLOAD_RESULT_NOTE,
  uploadExpectationLine,
  type ScanCapability,
} from './capture/upload-expectation'
import {
  DISTANCE_PROMPT,
  DROP_SPOT_CANCEL_LABEL,
  DROP_SPOT_CONFIRM_LABEL,
  DROP_SPOT_LABEL,
  TRIPOD_PATH_SUMMARY,
  WHY_SEVERAL_SPOTS,
  addPhotos,
  beginSweep,
  canDropSpots,
  clearDistance,
  createStationCapture,
  currentSpot,
  dropSpot,
  dropSpotConfirm,
  endSweep,
  finishCapture,
  finishVerdict,
  nextSpot,
  recordDistance,
  shouldAskDistance,
  sizeVerdict,
  skipDistance,
  spotSummary,
  stationGuidance,
  totalPhotos,
  type StationCaptureState,
} from './capture/station-capture'
import { readSpotDistance, spotDistanceEcho } from './capture/spot-distance'
import { SweepCamera } from './capture/sweep-camera'
import { CAMERA_ON_LABEL, sweepCountLine, sweepEndNotice, sweepMotionNotice } from './capture/sweep-cadence'
import {
  RECOVERY_DISCARD_LABEL,
  RECOVERY_KEEP_LABEL,
  RECOVERY_LOST_SWEEP,
  newSpotKey,
  recoveryHeadline,
  restoreTripodCapture,
  tripodMetaOf,
} from './capture/tripod-persistence'
import {
  filesFor,
  knownDistancesFor,
  planStationFrames,
  stationsFor,
  type KnownDistance,
} from './capture/station-upload'
import {
  deviceFromProbe,
  resolveCapture,
  withoutLiveCapture,
  type DeviceCapture,
} from './capture/capture-intent'
import * as THREE from 'three'
import { mountSplatSolveCard } from './ar/splat-solve.ts'

const CAPTURE_FRAME_TIMEOUT_MS = 8000
const TRACKING_WAIT_MS = 2500
/**
 * What a capture says when tracking never started: the photo is saved and nothing is
 * placed. Inference is skipped for such a frame, because its labels could only be
 * shown, never put anywhere, so no labels appear. The line says what to do next.
 */
const UNPLACED_STATUS = '⚠ Tracking not ready. Photo saved, not placed. Move slowly, then capture again.'
/** See `lightSampleTick` — one luminance sample every fourth 750 ms scanner tick. */
const LIGHT_SAMPLE_EVERY_TICKS = 4
let requestPlaceSelection:
  | ((afterSelection?: () => void, purpose?: PlaceSelectionPurpose, onDismiss?: () => void) => void)
  | null = null
/**
 * Starts the walk from the first run's Start (src/ui/fp/first-run.ts, A04), inside that tap. Set by section 0 of main();
 * null until then and on a page that returned before it. Resolves true once the camera runs, false when it did not.
 */
let startFirstWalk: (() => Promise<boolean> | null) | null = null
/** Tells the first run's Start how the walk went: called where AR starts and where it gives up. */
let settleFirstWalk: (started: boolean) => void = () => {}
// Upload selection is wired before IndexedDB and Place data finish loading, so
// retain its current target in module state for the upload handler.
let uploadPlaceTarget: { projectId: string | null; areaId: string | null } = { projectId: null, areaId: null }
/** Home (src/ui/fp/home.ts), drawn into #start-screen at the top of main(); null on a page with no #start-screen. */
let home: Home | null = null
/** Home's places and its place switcher (src/ui/fp/home-screen.ts), read again after an upload or a sign-in. */
let homeScreen: HomeScreen | null = null
/** The camera during a walk (src/ui/fp/camera.ts), built hidden at the top of main(); null on a page with no #ar-overlay. */
let cameraHud: CameraHud | null = null
/**
 * What the camera's Things, More, Sending pill, marks and Cancel do (A12 to A14). The camera is built at the top of main()
 * and these are set once the walk's wiring is in place further down; until then a tap does nothing.
 */
const walkActions: CameraHandlers = {
  sending: () => {},
  things: () => {},
  more: () => {},
  thing: () => {},
  bubble: () => {},
  cancelAdding: () => {},
}
/** The frame heading Developer tools shows (`showFrameHeading`), with its north; null when there is none. */
let frameHeadingLine: string | null = null
/** Settings > Where things get named, in the web app only: set once the inference router exists (main). */
let settingsNaming: SettingsScreenOptions['naming'] = null
/**
 * What Home's ways to scan run, set by the function that owns each method: the upload input (wireContentUpload) and
 * the tripod sheet (mountTripodCapture). A walk is Scan a room's own handler (section 0 of main()).
 */
const homeWays: { upload?: (kind: 'video' | 'photos') => void, tripod?: () => void, walk?: () => void } = {}
/** The way on Home that started the walk (0009): Finish names a room, the whole home or a thing by it. */
let walkKind: WalkKind = 'room'
/** The room the walk was started for from its Room page's Scan again (0011): Finish starts with its name. */
let walkRoomName: string | null = null
/** What the upload input offers for Video, and for Photos and a tripod's spots. */
const VIDEO_ACCEPT = 'video/*'
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp'
/**
 * A claim on the shared file input, held while Tripod Scan is collecting one
 * spot's photos.
 *
 * There is exactly one `#upload-video-input` and one `uploadPlaceTarget`, and
 * both paths want the same two things — pick photos, send them to this Place —
 * so the tripod path borrows the input rather than adding a second one beside
 * it. The consumer is what tells the change handler which of the two asked:
 * set, the files go to the station loop and nothing is uploaded yet; unset,
 * the handler behaves exactly as it always has.
 */
let pendingPhotoIntake: ((files: File[]) => void) | null = null
/**
 * What a tripod capture adds to the one upload, held for the single send that
 * claims it.
 *
 * The same borrowing as `pendingPhotoIntake`, at the other end of the flow.
 * Tripod Scan's photos go out through `wireContentUpload()`'s handler like any
 * other photo set — same endpoint, same Place target, same progress line — and
 * these are the two fields that make them a capture of a room rather than a
 * pile of pictures: which spot each photo came from, and the one measured
 * length. Without them the server cannot refuse a capture taken from a single
 * spot and cannot size the result, which is what used to happen to every
 * capture the app made itself.
 *
 * `settle` is how the tripod sheet learns what became of them, so the two
 * screens reporting the same upload cannot disagree.
 */
let pendingUploadExtras:
  | {
      stations: number[]
      knownDistances: KnownDistance[]
      /** Replaces the generic success line with one worded for this capture. */
      successLine: (frameCount: number) => string
      settle: (ok: boolean, message: string) => void
    }
  | null = null
/**
 * Whether recommending a live scan is honest advice on this device.
 *
 * Read by the upload path, which has to name an alternative to an upload's one
 * real limitation (it builds the room but places nothing in it) and must not
 * say "walk the room instead" to someone holding a phone that has already been
 * found unable to. Starts 'unknown' because wireContentUpload() runs at the top
 * of main(), before the secure-context check and long before an AR runtime
 * exists — a tap can genuinely arrive before there is an answer.
 *
 * Written from the preflight verdict rather than re-derived here, so there is
 * one notion of "can this device scan" (src/ar/preflight.ts) and not a second.
 */
let scanCapability: ScanCapability = 'unknown'

/**
 * What this device has actually been found able to do — the other half of the
 * recommendation.
 *
 * Both live rungs start `'unknown'`, which is the honest state before anything
 * has been probed and is deliberately NOT `'no'`: `resolveCapture()` still
 * recommends an unproven live capture (hedged in words), for the same reason
 * `probeVerdict()` answers 'warming-up' — routing a phone away from a session
 * that was about to work is as wrong as promising one that never will.
 * `secureContext` is knowable synchronously and never changes.
 */
let captureDevice: DeviceCapture = {
  secureContext: window.isSecureContext,
  nativeAr: 'unknown',
  browserAr: 'unknown',
}


function poseIsFinite(pose: Pose): boolean {
  return Number.isFinite(pose.position.x)
    && Number.isFinite(pose.position.y)
    && Number.isFinite(pose.position.z)
    && Number.isFinite(pose.rotation.x)
    && Number.isFinite(pose.rotation.y)
    && Number.isFinite(pose.rotation.z)
    && Number.isFinite(pose.rotation.w)
}

// One-time HUD notices — module-level so repeated triggers stay quiet
let quotaWarningShown = false
let decimationNoticeShown = false
/**
 * True while degraded tracking is suppressing point recording. Live state, not
 * a one-shot: it follows the runtime's tracking on every scanner tick, so it
 * clears the moment tracking recovers. The console says when it changes; the
 * coach says what to do (src/capture/coach.ts).
 */
let recordingPaused = false

/**
 * True while #permission-error-banner is showing a PREFLIGHT verdict, as
 * opposed to the motion-permission denial that beginArSession() writes into the
 * same element. Only the former may be cleared by a later 'ready' verdict —
 * see applyPreflightVerdict().
 */
let preflightBannerShown = false


/** The capture status for a refused camera: an app's camera is turned on in its Settings, a page's in the browser. */
function cameraDeniedStatus(): string {
  return isNativeShell() ? '✕ Camera access denied\n• Turn it on in Settings' : '✕ Camera access denied\n• Allow it in browser settings'
}

async function main() {
  // Camera frames kept from before the app was last opened are deleted, before anything that can fail or return: a
  // page that never gets as far as sending must not keep them either (src/capture/held-frames.ts).
  void forgetFramesFromBeforeLaunch().then(sayFramesFromBeforeLaunch)
  // The redesigned screens follow the phone's light or dark setting, or the choice saved in Settings, while the page
  // is open. The inline script in index.html set the first value before the first paint (src/ui/theme.ts).
  followTheme()

  // Which page may write the scan store is settled first, before anything is wired (MAIN10-1; see
  // src/shared/scanner-lock.ts). The lock decision needs no store, so it runs here. Each write path
  // below is wired after it, and a read-only page wires its path to refuse (see wireContentUpload()
  // and mountTripodCapture()).
  const scannerRole = await acquireScannerRole(navigator)
  const readOnlyScanner = scannerRole === 'readOnly'
  // Another scanner page on this origin holds the writer lock, so this page writes nothing. Capture,
  // stream and person are disabled with this notice as their reason. The place picker is not opened,
  // because scan, upload and tripod all start there, and a manual export is not run, because it uploads.
  // Defined with the role, so the start screen can say it before anything else is wired (F-17).
  const READ_ONLY_NOTICE = 'Scanner is open in another tab. Close it, or reload this page, to capture here.'
  const searchParams = new URLSearchParams(location.search)
  // A new owner gets the first run (src/ui/fp/first-run.ts). Onboarding is skipped under mocks (so scan-flow tests
  // don't stall on it) and when explicitly disabled with ?onboarding=0. ?onboarding=1 forces today's overlay on, and
  // ?firstrun=1 the first run, even under a mock runtime, so tests can exercise either; ?firstrun=welcome opens the
  // first run at Welcome and connect whatever the server.
  const onboarding: Onboarding = searchParams.get('onboarding') === '1' ? 'overlay'
    : searchParams.has('firstrun') ? 'first-run'
    : searchParams.has('mock') || searchParams.get('onboarding') === '0' ? 'skip'
    : 'first-run'
  const firstRunWelcome = searchParams.get('firstrun') === 'welcome'

  // A native shell serves its bundle as plain files, so the markup's `/editor` (a server and
  // Pages rewrite) would fall back to this scanner page. Point the upload's editor link at the file
  // before anything below can return early.
  if (isNativeShell()) {
    const link = document.getElementById('upload-video-open')
    if (link instanceof HTMLAnchorElement) link.href = editorPath()
  }

  // Remote log mirror — inert unless armed via ?debug=remote or localStorage
  installRemoteLog()
  // Fields under the on-screen keyboard: publish the visible height and bring
  // the focused field back on screen (src/ui/keyboard.ts).
  installKeyboardAvoidance()

  // A read-only page refuses every start-screen tap, and the status line it used to say why in is
  // painted under #start-screen. So the start screen says it, from the start (F-17). Every refused
  // tap later says it again, through showReadOnlyNotice().
  if (readOnlyScanner) showStartScreenNotice(READ_ONLY_NOTICE)

  // Walkthrough-video upload — a server-side path that needs no AR runtime or
  // secure context, so wire it before the isSecureContext bail-out below.
  // Home (A06, A07), drawn into #start-screen before anything below wires a control on it.
  mountHomePage()
  // The camera during a walk (A09 to A12), hidden until Scan a room. Built before anything below looks up its buttons.
  mountCameraHud()
  wireContentUpload(readOnlyScanner)
  // Tripod Scan, for the same reason: no AR runtime is involved in it at all,
  // and the phones this path exists for are the ones where the boot below
  // gives up. It borrows the input wireContentUpload() just wired, so it
  // follows it.
  mountTripodCapture(readOnlyScanner)
  // A phone app with no Scan server shows only what works without one, and Home says there is none yet.
  followServerState(renderHome)
  // The phone apps' privacy policy, one tap from Home until Settings has it (src/ui/legal-notices.ts).
  mountStartPrivacyLink()
  // The models walks kept on this phone, when there are any (src/ui/kept-models.ts).
  mountKeptModels()
  // The iOS app's on-device splat solve (src/ar/splat-solve.ts). It runs its own camera in the native layer, needs no
  // Scan server and writes nothing here, so it is offered before anything below can return.
  void mountSplatSolveCard()

  // The desktop app is the editor and viewer, and it never captures. Say so now, on the screen the person
  // is looking at, rather than seconds later once the runtime checks below have failed, or never, on a
  // page that returns before them (FN-019). The Start button is left unavailable, and the cards that need
  // no live capture are what the start screen recommends (setStartButtonState).
  const desktopApp = isDesktopShell()
  if (desktopApp) showArHelp(DESKTOP_NO_LIVE_CAPTURE)

  // First-run onboarding, the help button that reopens it, and the return from a shell sign-in. Wired
  // here, before anything below can return (F-14): in a phone app the onboarding holds the Server row
  // and the Legal notices, and they matter most on the devices where the boot gives up.
  wireOnboarding(onboarding, firstRunWelcome)
  // The account's state (src/ui/account-chip.ts), which Help reads to say where to sign in, read here for the same
  // reason. Account itself is in Settings; during a walk, help is More's Scanning tips (wave 29's A14).
  watchAccountState()

  // Camera, WebXR, and IndexedDB all need a secure context; fail fast with
  // actionable guidance instead of a cascade of cryptic permission errors.
  if (!window.isSecureContext) {
    console.warn(`[main] Secure context (HTTPS) required. To test locally: tailscale cert ${location.hostname}`)
    // The desktop app keeps its own line: no https:// link would make it capture.
    if (!desktopApp) {
      setupStatusOverlay().setStatus(`✕ Needs a secure link\n• Ask for the https:// link`, 'sticky')
      setStartButtonState('unavailable', 'Needs a secure (HTTPS) link')
    }
    return
  }

  // The fetch the page had before the page queue below is put in front of it. The scan outbox sends with this one, so a
  // native shell's page queue never keeps a scan as well: the outbox is the one place a scan waits (src/capture/scan-outbox-page.ts).
  const scanFetch = globalThis.fetch.bind(globalThis)
  // A native shell has no service worker, and its server is on another origin, which a worker could not
  // see anyway. Nor has a build without the PWA, such as the scanner the desktop app serves to phones, or a
  // browser where the worker cannot register. The page runs the worker's queue itself there, in the same
  // contract and database (F-15, src/page-upload-queue.ts). A read-only tab queues what it is asked to send,
  // and leaves the sending of the queue to the writer tab, as registerPWA() does.
  const runQueueHere = () => installPageUploadQueue({ flush: !readOnlyScanner, notify: showQueueNotice })
  registerPWA({ flushQueue: !readOnlyScanner, withoutWorker: runQueueHere })
  if (isNativeShell() || import.meta.env.VITE_DISABLE_PWA) runQueueHere()
  // Only the writer page keeps and sends scans (src/shared/scanner-lock.ts), and only where there is a Scan server to send
  // them to: a phone app with no server keeps the model instead (src/ui/kept-models.ts). Elsewhere nothing here runs.
  if (!readOnlyScanner && !appHasNoServer()) {
    void openScanOutbox({ fetch: scanFetch, notify: showQueueNotice, synced: announceScanUploaded }).then((outbox) => {
      if (!outbox) return
      mountScanOutbox(outbox, openOutboxPage)
      scanOutbox = outbox
      outbox.subscribe(() => { void homeScreen?.refresh() })
      void homeScreen?.refresh()
    })
  }

  const canvas = document.getElementById('camerafeed') as HTMLCanvasElement
  const overlay = setupStatusOverlay()

  // ── 0. Start-AR gesture gate ────────────────────────────────────────────────
  // Wired here, at the top of the boot, even though AR itself only starts in
  // section 5. #start-ar-btn is in the static markup and paints in ~250ms,
  // while everything between here and section 5 is awaited work the button
  // does not need — IndexedDB stores, and above all the inference router's
  // model load. Registering the listener down there meant a tap in that
  // window (~6.5s, measured on a mobile-emulated run) reached no listener at
  // all: no feedback, start screen still up, nothing started.
  //
  // The handler is still the user gesture itself: iOS Safari's rule that
  // DeviceOrientation/DeviceMotion requestPermission() be called synchronously
  // inside a real click handler holds because that request runs from the tap on
  // the Place picker (beginArSession) — a real one, never a replayed one.
  //
  // A tap that lands before project selection is ready (the stores below open
  // and the Place list back) has no picker to open yet. It is remembered
  // (`pendingStartTap`) rather than dropped, and the end of section 1 runs this
  // handler again for it. Only the picker is deferred, and opening it needs no
  // gesture.
  //
  // A first-run visitor can't tap through the onboarding overlay to get here:
  // it covers the start screen and is dismissed before section 4b returns.
  const startBtn = document.getElementById('start-ar-btn') as HTMLButtonElement | null
  let startPressed = false
  let selectedProject: Project | null = null
  let selectedAreaId: string | null = null
  let projectSelectionReady = false
  // A walk started before section 1 built the location tracker: location is started there, if it is already allowed.
  let locationOwed = false
  /** The phone's fix for a new place; none until section 1 builds the location tracker. */
  let newPlaceFix: () => GeoFix | null = () => null
  let resolveStartAr: () => void = () => {}
  /**
   * Set by section 3 when no AR runtime could be created — the one path where
   * main() `return`s while `startArPressed` is still pending.
   *
   * Without it that return is a silent dead end for a tap that is already
   * waiting: it runs beginArSession(), which overwrites Scan a room's status
   * line with "Starting AR…" and resolves a gate that nothing is awaiting any
   * more. Observed (with the Place picker that came before Home) as: tap
   * Scan, AR never starts, no error anywhere.
   */
  let arRuntimeError: string | null = null
  const beginArSession = async () => {
    if (startPressed) return
    // Nothing downstream is left to honour this tap once section 3 has given
    // up, so report the real reason and leave the start screen (and the
    // still-usable Upload path) standing rather than tearing it down for an
    // AR session that cannot happen. The banner lives inside #ar-overlay, not
    // #start-screen, so it survives whichever of the two is torn down first.
    if (arRuntimeError) {
      showPermissionBanner(arRuntimeError, 'AR did not start')
      overlay.setStatus(arRuntimeError)
      settleFirstWalk(false)
      return
    }
    startPressed = true
    // The camera shows at once, in its loading state over Home (A09b), until AR has started or given up.
    showCameraLoading(selectedProject?.name ?? null)
    // This runs from the Scan a room tap (or the first run's Start), a real user gesture, which keeps Safari's
    // motion permission request eligible.
    type PermAPI = { requestPermission?(): Promise<string> }
    const p1 = (DeviceOrientationEvent as unknown as PermAPI).requestPermission?.()
    const p2 = (DeviceMotionEvent as unknown as PermAPI).requestPermission?.()

    // The start screen is torn down only once `provider.start()` has actually
    // resolved (section 5), not here. Removing it up front meant a device with
    // no working AR runtime landed on a dark screen holding a raw exception,
    // with no retry and no route back to the paths that need no AR runtime —
    // the ones that phone can still take, and they had just been deleted. Report progress on
    // the button that was tapped, since #status-text sits behind this screen.
    const startStatus = document.querySelector<HTMLElement>('#start-ar-btn .start-path-status')
    if (startStatus) startStatus.textContent = 'Starting AR…'
    overlay.setStatus('Starting AR…')

    const permissionChecks = [p1, p2].filter((p): p is Promise<string> => p !== undefined)
    // Safari's setting in Safari, and the app's own remedy in the iOS app (FN-009, src/ui/platform-advice.ts).
    const denialNotice = motionDenialNotice(appShell())
    try {
      const outcomes = await Promise.all(permissionChecks)
      const refused = outcomes.filter((outcome) => outcome !== 'granted')
      if (refused.length > 0) {
        console.warn(`[main] Motion/orientation permission ${refused.join('/')} — SLAM will not track`)
        showPermissionBanner(denialNotice)
      }
    } catch (err) {
      console.warn('[main] Motion/orientation permission request failed — SLAM may not track', err)
      showPermissionBanner(denialNotice)
    }
    resolveStartAr()
  }

  const startArPressed = new Promise<void>((resolve) => {
    resolveStartAr = resolve
    // Scan a room starts the walk in the place Home shows, with no sheet first (decision 2), and inside this tap, which
    // iOS asks for before it grants motion access. Location isn't asked for: it is used only where already allowed.
    const onStartTap = (): void => {
      if (startPressed) return
      // A read-only page starts no scan (MAIN10-1).
      if (readOnlyScanner) {
        overlay.setStatus(READ_ONLY_NOTICE, 'sticky')
        showStartScreenNotice(READ_ONLY_NOTICE)
        return
      }
      if (projectSelectionReady) void startGeoIfAllowed()
      else locationOwed = true
      void beginArSession()
    }
    // Scan a room names no room: a name left by a Room page's Scan again whose walk never started goes with this tap.
    startBtn?.addEventListener('click', () => {
      walkRoomName = null
      onStartTap()
    })
    // Whole home, Object and Person on Home run the same walk until the camera has their variants (0007, 0008).
    homeWays.walk = onStartTap
  })
  // The button ships `disabled aria-busy="true"` with a "Preparing…" line in
  // index.html, so it never advertises itself as pressable before this point —
  // the gap is now only the ~50ms until this line runs, plus the case where
  // the bundle never loads at all, where staying disabled is the honest state.
  // Enabling here rather than at section 5 is what gives a tap somewhere to
  // land: the handler above is live. A tap this early starts the walk in the
  // place Home will show: section 1 settles which one long before the walk
  // reads it (its line-up and its save).
  // The desktop app's button stays as the top of main() left it: unavailable, saying why (FN-019).
  if (!desktopApp) setStartButtonState('ready')
  // The phone apps say how long that took, for device row N-01 (src/shared/launch-timing.ts).
  if (isNativeShell() && !desktopApp) logLaunchTiming()
  // The first run's Start (A04) starts the walk the way "Continue without a place" does. It names no Place (that comes
  // at Finish) and asks for no location, which is off the first run's path. It runs inside that tap, so beginArSession's
  // motion request is still in its gesture and the camera is asked for when AR starts, before ARCore's depth check (#383).
  if (!desktopApp && !readOnlyScanner) {
    startFirstWalk = () => {
      if (startPressed) return null
      const settled = new Promise<boolean>((resolve) => {
        settleFirstWalk = (started) => {
          settleFirstWalk = () => {}
          resolve(started)
        }
      })
      sessionStorage.setItem(PLACE_SELECTION_SESSION_KEY, JSON.stringify({ projectId: null }))
      selectedProject = null
      selectedAreaId = null
      uploadPlaceTarget = { projectId: null, areaId: null }
      void beginArSession()
      return settled
    }
  }

  // ── 1. Store + scan accumulators ────────────────────────────────────────────
  // The role was settled at the top of main(), before anything was wired (MAIN9-1, MAIN10-1). A
  // read-only page opens the same store with readOnly, and starts no scan, stream, upload, export or
  // capture (see READ_ONLY_NOTICE below).
  const store = readOnlyScanner ? new DetectionStore({ readOnly: true }) : new DetectionStore()
  // The camera's coach line and Sending pill (src/capture/coach.ts), and the walk's footprint (0006's tiles), fed from
  // the scanner tick and the frame loop once AR runs. Declared here, before anything that reports to them is wired.
  const coach = new Coach()
  const sendingWatch = new SendingWatch()
  const footprintTiles = new FootprintTiles()
  /** When the camera started: the Recording timer's zero. Null until AR runs. */
  let walkStartedAt: number | null = null
  /** The floor the tiles are seen on, from the scanner tick's ground estimate. */
  let footprintFloor: number | null = null
  /** Which way the biggest gap lies, from the last drawing of the panel. */
  let footprintGap: GapDirection | null = null
  let lastObserveAt: number | null = null
  let lastFootprintDraw = Number.NEGATIVE_INFINITY
  /** The line the coach shows, and the verdict it was picked with. */
  let coachShown: CoachLine | null = null
  let verdictShown: ReturnType<typeof displayedStatus> = 'needs-rescan'
  // Another tab has taken this scan over, so nothing this page writes is saved. Said in the
  // status line when the store reports it (see DetectionStore.onSuperseded), and kept there.
  const SUPERSEDED_NOTICE = 'This scan is open in another tab. Changes here are not saved. Reload this page to continue.'
  const showSuperseded = () => overlay.setStatus(SUPERSEDED_NOTICE, 'sticky')
  store.onSuperseded(showSuperseded)
  // The status line holds a sticky write for STATUS_HOLD_MS only, and any later write (a scanner
  // tick, a capture result) replaces the notice. So while the store stays superseded, the notice
  // is put back after every write to the node. The observer runs before the browser paints, so
  // the replaced text is never shown.
  const statusNode = document.getElementById('status-text')
  const keepSupersededNotice = () => {
    if (store.isSuperseded && statusNode?.textContent !== SUPERSEDED_NOTICE) showSuperseded()
  }
  if (statusNode) new MutationObserver(keepSupersededNotice).observe(statusNode, { childList: true, characterData: true, subtree: true })
  // READ_ONLY_NOTICE is defined with the role, at the top of main(). The status line carries it once AR
  // runs, and the start screen carries it while that screen covers the status line (F-17).
  const showReadOnlyNotice = () => {
    overlay.setStatus(READ_ONLY_NOTICE, 'sticky')
    showStartScreenNotice(READ_ONLY_NOTICE)
  }
  if (readOnlyScanner) {
    // Put back after every write to the node, as the superseded notice is. Later boot writes (the AR
    // engine load, for one) would otherwise replace a notice that is held for STATUS_HOLD_MS only.
    // It yields to the superseded notice when both apply.
    const keepReadOnlyNotice = () => {
      if (!store.isSuperseded && statusNode?.textContent !== READ_ONLY_NOTICE) showReadOnlyNotice()
    }
    if (statusNode) new MutationObserver(keepReadOnlyNotice).observe(statusNode, { childList: true, characterData: true, subtree: true })
    showReadOnlyNotice()
    disableCaptureControls(READ_ONLY_NOTICE)
  }
  await store.open()
  // Continue the last scan rather than silently starting empty. Without this a
  // reload lost every pin — the restore method existed but nothing called it,
  // so the only way back to a scan was the history drawer. Announced rather
  // than silent, so a resumed scan is never mistaken for a fresh one; "Clear
  // session" in the panel is the way to start over.
  const resumed = await store.resumeLatestSession(readScanEndedAt())
  if (resumed > 0) {
    // The record is back, the objects in it are not in this page's frame. See DetectionStore.currentRunDetections.
    overlay.setStatus(previousRunNotice(store.previousRunCount()))
  }
  void checkStorageQuota(store, overlay)
  const projectStore = new ProjectStore()
  outboxScanName = async (row) => {
    const entry = row.scanKey ? await projectStore.getScan(row.scanKey) : null
    if (!entry?.projectId || !entry.areaId) return null
    const place = await projectStore.getProject(entry.projectId)
    return place?.areas?.find((area) => area.areaId === entry.areaId)?.name ?? null
  }
  await projectStore.open()
  selectedProject = await resolveInitialProject(projectStore)
  projectSelectionReady = true
  let sessionScanEntry: ScanEntry | null = null
  let sessionCalibration: ScanCalibration | undefined
  // Home's places, and the switcher that changes the place Home shows and the walk scans into (decision 2).
  if (home) {
    homeScreen = createHomeScreen({
      home,
      selected: () => selectedProject,
      select: (project) => {
        const samePlace = (project?.projectId ?? null) === (selectedProject?.projectId ?? null)
        selectedProject = project
        // Home reads the place again whenever the outbox or the list changes, and hands back the newer record of the same
        // place (its frame saved, a rename). The walk going on in it keeps its entry, its area and its upload target.
        if (samePlace) return
        selectedAreaId = null
        uploadPlaceTarget = { projectId: project?.projectId ?? null, areaId: null }
        sessionScanEntry = null
        rememberPlaceSelection(project?.projectId ?? null)
      },
      noServer: appHasNoServer,
      live: liveHere,
      rebuilds: () => (appHasNoServer() ? Promise.resolve('unknown' as const) : serverBuilds3d()),
      serverName: () => serverName(new URL(apiUrl('/'), location.href).href),
      waiting: () => unsentScans(projectStore),
      sendNewPlace: (body) => fetch(apiUrl('/projects'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body,
      }).catch(() => null),
      patch: (path) => fetch(apiUrl(path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: '{}',
      }).catch(() => null),
      // A frame still waiting for the server is sent again as the switcher opens, as it was when the Place sheet opened.
      opened: () => {
        if (!readOnlyScanner) void retryPendingFrames(projectStore, undefined, 'picker')
      },
      // New place is made where the phone is, as the Place sheet made it: the fix's pose with its north (G31). Only
      // with Settings > Location > Suggest the nearest place on (0005): off, as it is at first, a place has no pose.
      newPlacePose: () => {
        if (!readSuggestNearest()) return null
        const fix = newPlaceFix()
        return fix ? fixToGeoPose(fix) : null
      },
      // Place settings (0005) writes the whole place, naming the version it read (TAM-7). It deletes a place after its scans.
      putPlace: (update) => fetch(apiUrl(`/projects/${encodeURIComponent(update.projectId)}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: JSON.stringify(update),
      }).catch(() => null),
      remove: (method, path) => fetch(apiUrl(path), { method, headers: noQueueHeaders() }).catch(() => null),
      openEditor: (projectId) => openEditorOn(projectId),
      // The Room page (0011): its jobs, notes and tag edits go as the editor's and the walk's do, never queued.
      post: (path, body) => fetch(apiUrl(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: JSON.stringify(body),
      }).catch(() => null),
      readInventory: (projectId) => readPlaceInventory(projectId),
      stages: () => (appHasNoServer() ? Promise.resolve(null) : serverStages()),
      openScan: (projectId, scanId, edit, view) => openEditorOn(projectId, scanId, edit === true, view),
      roomFirst: takeRoomFirst(),
      placedFirst: takePlacedFirst(),
      scanAgain: (name) => {
        walkKind = 'room'
        walkRoomName = name
        homeWays.walk?.()
      },
      download: (filename) => {
        const link = document.createElement('a')
        // A link sends no header, so in a shell it carries a URL token for this scan, as the export's link does.
        link.href = signedHref(`/scans/${encodeURIComponent(filename)}`, '')
        link.download = filename
        link.click()
      },
      loadPhoto: loadServerPhoto,
    })
    homeScreen.setStore(projectStore)
    homePlaceId = () => selectedProject?.projectId ?? null
    homeScreen.render()
    // The places are read once any first run is over (wireOnboarding), as the server's scans were.
    if (homeMayRead) void homeScreen.refresh()
    if (switcherOwed) {
      switcherOwed = false
      homeScreen.openSwitcher()
    }
  }
  uploadPlaceTarget = { projectId: selectedProject?.projectId ?? null, areaId: null }
  // A frame a calibration made and the server does not hold yet is sent again when the page loads, when the
  // connection comes back and when the Place picker opens. A read-only page sends nothing. What the server
  // answers reaches the Place this page works with, whoever asked: a later calibration then names the revision
  // the server holds, and a frame that lost to another device's is not stamped on the scans that follow.
  if (!readOnlyScanner) {
    void retryPendingFrames(projectStore, undefined, 'load')
    globalThis.addEventListener('online', () => void retryPendingFrames(projectStore, undefined, 'online'))
    onFrameSettled(({ projectId, outcome }) => {
      if (selectedProject?.projectId !== projectId) return
      adoptFrameOutcome(selectedProject, outcome)
      if (outcome.status !== 'conflict' || !sessionCalibration) return
      // Exports take the calibration from the session's scan entry once there is one, so it goes from there too.
      sessionCalibration = undefined
      if (sessionScanEntry) {
        sessionScanEntry.calibration = undefined
        void projectStore.updateScan(sessionScanEntry).catch(() => {})
      }
      overlay.setStatus(FRAME_CONFLICT_TEXT, 'sticky')
      // What the calibration drew is a claim about a frame this Place no longer has: the needle and the scene's drawings go too.
      // The scan is the same one, in the session frame it was, so the floor grid it keeps stays.
      dropCalibrationDrawings({ floor: false })
    })
  }
  const qualityMonitor = new ScanQualityMonitor()
  /**
   * What this scan has seen of the provider's frame epochs (src/ar/frame-epoch.ts): how many
   * times tracking was interrupted or the runtime's origin moved since the scan began, and the
   * record the upload sidecar carries. Attached to the provider before AR starts.
   */
  const scanFrameEpochs = new ScanFrameEpochLog()
  /**
   * Scanner ticks since the last luminance sample. Sampling every tick would
   * mean a 64x64 drawImage + getImageData off the camera video every 750 ms for
   * a number that changes on the timescale of someone turning a lamp on; every
   * fourth tick (~3 s) is fast enough to catch a dark room before the person
   * has walked anywhere, and cheap enough not to compete with SLAM.
   */
  let lightSampleTick = 0
  const geoTracker = new GeoTracker({ compassRule: compassRuleFromSearch(location.search), positions: nativePositions() })
  newPlaceFix = () => geoTracker.snapshot()
  // What this walk records of where it is and which way it faces (src/geo/session-seed.ts): the best fix of its first minute and the
  // session's true bearing from steady compass samples, written beside the scan in place of the one snapshot an export took.
  const geoSession = new GeoSessionSampler({ pairedCompass: (rotation) => geoTracker.pairedCompass(rotation), compassReading: () => geoTracker.compassReading })
  // Location is never asked for when the page opens, and since the Place sheet went (wave 29, 0004) a walk starts it
  // only where it is already allowed (startGeoIfAllowed, below). The iOS app takes positions from Core Location
  // (src/geo/native-position.ts): the web view's would ask a second time, naming "localhost". GPS starts once, and
  // every caller shares its first answer.
  let geoStart: Promise<GeoFix | null> | null = null
  const startGeoTracking = (): Promise<GeoFix | null> => {
    // In the iOS shell, Core Location's heading (from true north once it has a location) stands in for the page's magnetic one (G31).
    if (geoStart === null) startNativeHeadingPoll({ plugin: scanARPlugin(), note: (sample) => geoTracker.noteNativeHeading(sample) })
    geoStart ??= geoTracker.start().then((fix) => {
      if (fix) updateGeoIndicator(fix)
      if (fix?.address) overlay.setStatus(fix.address)
      return fix
    })
    return geoStart
  }
  // Location is used only where it is already allowed: no prompt comes with a walk (the design's Settings > Location
  // has the setting, 0005).
  const startGeoIfAllowed = async (): Promise<void> => {
    if (await locationAllowed()) void startGeoTracking()
  }
  // Home's place, again once a server is set or changed.
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => { void homeScreen?.refresh() })
  // Tripod, Video and Photos run at once, into the place Home shows (decision 2). A read-only page refuses them: each
  // one writes.
  requestPlaceSelection = readOnlyScanner ? showReadOnlyNotice : (afterSelection) => {
    uploadPlaceTarget = { projectId: selectedProject?.projectId ?? null, areaId: null }
    afterSelection?.()
  }
  const pointCloud = new PointCloud(0.05)   // 5 cm voxel deduplication grid
  // The LiDAR layer's depth points, when the person turned the layer on (src/ar/lidar-layer.ts): its own cloud, since a depth point
  // is not a feature point and is thinned on its own grid (src/scene/lidar-cloud.ts). Empty, and written nowhere, with the layer off.
  const lidarCloud = new LidarCloud()
  const poseHistory: Pose[] = []
  const scanner = new RoomScanner()
  // Room-loop drift readout (wave 09/0006). Inert unless ?debug=pose; the
  // reference pose is the first tracked pose of the session, which is what the
  // benchmark's "walk back to the tape" step measures against.
  const poseReadoutArmed = hasDebugFlag('pose')
  let poseReference: Pose | null = null
  // The numbering counter for this session's captures, inferred or not. It starts at the highest
  // index the resumed session already stores, so the next capture is numbered above it and cannot
  // replace a stored record. It numbers captures and nothing else: a Clear keeps it, so it is not a
  // count of what the store holds (the summary reads store.captureCounts()).
  let captureCount = highestCaptureIndex(store.captures.values(), store.sessionId)
  // The session captureCount counts for. A Clear keeps it; a load, a delete or an adoption moves the store on.
  let captureCountSession = store.sessionId
  // The count each session this page has moved on from was at. A session loaded back resumes from it.
  const leftCaptureCount = new Map<string, number>()
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null
  let autoSaveInFlight = false
  let autoSaveQueued = false
  let captureInFlight = false
  // Photos are identified one at a time behind the shutter, so a slow model does not stop the walk's photos. Past
  // MAX_UNREAD_PHOTOS waiting, auto-capture holds until one is read: more would only pile up.
  let identification: Promise<void> = Promise.resolve()
  let unread = 0 // photos taken and not yet identified
  const MAX_UNREAD_PHOTOS = 6
  // Pause photos (More, A14): no photo is taken for naming or for 3D until it is turned off. For this walk only.
  let photosPaused = false
  // Set while Stop saves: no new capture, tag or autosave joins a scan that is being saved.
  let endingScan = false
  // Stop waits only this long for a photo still being identified: a model can take half a minute, and the walk matters
  // more than the last photo's labels.
  const END_SCAN_CAPTURE_WAIT_MS = 3_000
  let latestKeyframeCount = 0
  // Set by a scan reset, which closes the keyframe stream whose count this is. Its
  // late status (uploads still draining) must not write the count back; an open
  // stream clears it again.
  let keyframeCountClosed = false

  // The geo indicator chip and the walk's geo record follow every fix. GPS itself starts with a walk, where location is
  // already allowed (startGeoIfAllowed, above).
  geoTracker.onUpdate = (fix) => updateGeoIndicator(fix)
  geoTracker.onPosition = (fix, takenAtMs) => geoSession.noteFix(fix, takenAtMs)

  // End of section 1: the tracker exists, so a walk that started before it gets location now, if it is allowed.
  if (locationOwed) void startGeoIfAllowed()

  // ── 2. Inference router & early UI mounting (prevents test timeouts) ───────
  const router = new InferenceRouter()
  // Settings > Where things get named: the scan sheet's AI engine (Server, On-device), in the web app only.
  if (!isNativeShell()) {
    settingsNaming = {
      where: () => (router.path === 'webgpu' ? 'device' : 'server'),
      get device() { return router.hasWebGPU },
      set: (where) => router.setMode(where === 'device' ? 'webgpu' : 'server'),
    }
  }

  // Assigned once the AR provider exists; the export callback below runs on
  // user action, long after assignment.
  let keyframes: KeyframeStreamer | null = null

  // The most recent GLB this tab has EVER uploaded, across session
  // boundaries — never reset. Lets requestServerProcessing identify "my
  // scan" without depending on sessionId resolution.
  let lastUploadedFilename: string | undefined

  // The GLB uploaded since the CURRENTLY OPEN keyframe session started —
  // undefined whenever this session hasn't produced one yet. This is what the
  // session-exit paths that don't have a fresh filename in hand (the stream
  // toggle, pagehide) send as the backlink `session.json.glbFilename`, which
  // scan_index.ts's `byGlb` map resolves a scan through when its sessionId is
  // null. Cleared every time a new session opens (kfStreamer.onSessionId
  // below) — reusing `lastUploadedFilename` here instead would attach a
  // PREVIOUS session's filename to a session that produced no scan of its
  // own, since that variable is deliberately never reset. The export/autosave
  // handlers don't read this for their OWN rotate() calls — they already have
  // the fresh filename in hand locally — only for the two paths that don't.
  let currentSessionGlbFilename: string | undefined

  // The room RoomPlan took as Stop ended this scan (captureRoomForScan), which the save sends with it. Null before that, and
  // whenever Room is off or not offered (src/ar/room-model.ts), so every other save is what it was.
  let roomForUpload: RoomPlanRoom | null = null
  // The file a walk with no Scan server kept its model in (src/ui/kept-models.ts), for the card after the reload.
  let keptModelName: string | undefined
  // Whether the last save waits for a sign-in rather than the network, for what Stop says about it.
  let savedScanNeedsSignIn = false

  // A tag edited or deleted after its scan went up is sent to the scans that hold it (TAM-5, src/scene/uploaded-tags.ts).
  // Each upload records the tags it carried, whichever save made it; a person's edit or Delete in History or the panel
  // is then sent to those scans, where it was only this phone's before.
  const uploadedTags = new UploadedTags((() => {
    try {
      return localStorage
    } catch {
      return null
    }
  })(), UPLOADED_TAGS_KEY)
  onScanUploaded((filename, objectIds) => uploadedTags.record(filename, objectIds))
  const tagEditSender: TagEditSender = {
    post: (filename, body) => fetch(apiUrl(`/scans/${encodeURIComponent(filename)}/tag-edits`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }),
  }
  function sendUploadedTagChange(objectId: string | undefined, change: TagChange): void {
    void sendTagEdit(tagEditSender, uploadedTags, objectId, change).then(({ sent, failed, kept }) => {
      if (failed.length > 0) {
        console.warn(`[tags] the change did not reach ${failed.length} uploaded scan(s): ${failed.join(', ')}`)
        setAutosaveStatus('Tag changed on this phone only: a scan it already went up in did not take it. The next save carries it.')
      } else if (kept.length > 0) {
        // A cleared fact the scan went up with stays in it: not a removal saved (server/world/scan_tag_edit.ts).
        setAutosaveStatus(keptFactsLine(kept, sent.length > 0))
      } else if (sent.length > 0) {
        setAutosaveStatus(`Tag change saved to the uploaded scan${sent.length === 1 ? '' : 's'}`)
      }
    })
  }
  store.onDetectionEdited((_key, before, after) => {
    const change = tagEditOf(before, after)
    if (change) sendUploadedTagChange(after.objectId, change)
  })
  // A Delete hides the tag in the scans it went up in, as the editor's Delete does.
  store.onDetectionRemoved((_key, det) => sendUploadedTagChange(det.objectId, { visible: false }))
  // A 2 m default duplicate the merge folded into the tag that found its surface is hidden where a scan holds both:
  // there it would stay a second tag of one object under its old name.
  store.onDetectionFolded((gone, into) => {
    const scans = foldedTagScans(uploadedTags, gone.objectId, into.objectId)
    void sendTagEdit(tagEditSender, uploadedTags, gone.objectId, { visible: false }, scans).then(({ failed }) => {
      if (failed.length > 0) console.warn(`[tags] a folded duplicate is still in ${failed.length} uploaded scan(s): ${failed.join(', ')}`)
    })
  })

  // One scan, one frame (src/ar/reanchor-flow.ts). The scan half of the flow's host: how this page saves a scan and begins
  // the next one (src/ar/reanchor-host.ts), on the export, the store and the reset it already has.
  const scanHost = createScanHost({
    store,
    exclusive: withoutAutosave,
    hasContent: () => pointCloud.count > 0 || store.currentRunDetections().size > 0 || poseHistory.length > 0,
    exportScan: async () => {
      // With no Scan server there is nowhere to send it: the phone keeps the model instead (src/ui/kept-models.ts).
      const noServer = appHasNoServer()
      const result = await exportToGLB(
        { store, pointCloud, poseHistory, scanEntry: await ensureSessionScanEntry(), ...geoSession.exportFields(geoTracker.snapshot()), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud, onUploadProgress: finishUploadProgress, roomPlan: roomForUpload },
        { download: false, upload: !noServer, filenamePrefix: 'room-scan', autoSaved: false },
      )
      savedScanNeedsSignIn = result.heldForSignIn === true
      if (!noServer || !canKeepModels()) return result
      await keepModel(result.glb, result.filename, roomForUpload)
      keptModelName = result.filename
      return { upload: 'kept' }
    },
    recordUploaded: async (filename) => {
      await updateSessionScanFilename(filename)
      lastUploadedFilename = filename
      currentSessionGlbFilename = filename
      revealDownloadLink(filename)
      setAutosaveStatus(`Scan saved ✓ ${shortName(filename)}`)
    },
    resetScan: resetScanner,
    clearCalibration: () => {
      sessionCalibration = undefined
      scanFrameEpochs.forgetCalibration()
      // The next scan is in another frame and has no calibration yet: nothing drawn for the old one is its own, the floor grid included.
      dropCalibrationDrawings({ floor: true })
    },
    get keyframes() { return keyframes },
    // A re-anchor's calibration comes after the phone lost its place, and the card says so (A25c1's leg, 0010).
    calibrate: () => calibrateScan({ afterTrackingLoss: true }),
    ensureEntry: ensureSessionScanEntry,
    capturing: () => captureInFlight,
    reading: () => unread > 0,
  })
  // When the runtime's frame may have moved under a calibrated scan the person chooses to re-anchor (this scan is saved
  // and the next one begins, calibrated again) or to keep going; Check drift taps the landmark again to measure it.
  const reanchor = new ReanchorFlow({
    // Check it lines up shows the mark's stored photo beside its words (A25c2, A25c3).
    view: createReanchorView({
      canvas,
      loadPhoto: async (mark) => {
        const frame = selectedProject?.spatialFrame
        const photo = frame?.method === 'two-point-ground'
          ? frame.referencePhotos?.[mark === 'landmark' ? 'landmark' : 'headingMarker']
          : undefined
        return photo ? loadReferencePhoto(photo) : null
      },
    }),
    epochs: scanFrameEpochs,
    arRunId: () => store.arRunId,
    autosplit: autosplitRequested(location.search),
    host: {
      ...scanHost,
      storedFrame: () => selectedProject?.spatialFrame ?? null,
      calibration: () => sessionCalibration,
      poses: () => poseHistory,
      readTap: (x, y) => driftTapReader({
        provider,
        hitTest: async (hx, hy) => (asyncHitTest ? await asyncHitTest(hx, hy) : provider.hitTest(hx, hy)),
        ground: () => pointCloud.groundEstimate(),
      })(x, y),
      say: (text) => overlay.setStatus(text, 'sticky'),
    },
  })

  /**
   * Point the capture counter at the live session. The counter belongs to the session it
   * was last counted for, and captureCountFor works out its value for the session now live.
   * A Clear keeps the session, so the count only rises. Any other change of session moves
   * the count to that session's own history.
   */
  function followCaptureSession(): void {
    const live = store.sessionId
    if (live !== captureCountSession) leftCaptureCount.set(captureCountSession, captureCount)
    captureCount = captureCountFor(live, captureCountSession, captureCount, store.captures.values(), leftCaptureCount)
    captureCountSession = live
  }

  /**
   * Empty the live scan: the point cloud, the pose trail, the Place entry it was
   * going into, and its keyframe session. Run after Clear, after deleting the
   * session being scanned, and after loading another one, so the next Export or
   * autosave cannot upload geometry from a session that is no longer shown. The capture
   * count follows the session now live (see followCaptureSession), so the next capture
   * cannot reuse an index that a capture still holds.
   *
   * `detectionCount` is the detections the scan being left had. The caller reads it
   * before it changes the store, since a load or delete has already replaced them by
   * the time this runs. The point count and pose trail are read here, before the clear.
   */
  function resetScanner(detectionCount: number): void {
    if (keyframes?.active) {
      // The stream was feeding the scan being left, so it ends with it. A rotation
      // would open a new session at once, and the store adopts that id for whatever
      // session is open now, which for a load is the one just loaded.
      void keyframes.stop({
        glbFilename: currentSessionGlbFilename,
        pointCount: pointCloud.count,
        detectionCount,
        poseCount: poseHistory.length,
        qualitySummary: currentQualitySummary(detectionCount),
      })
    }
    pointCloud.clear()
    lidarCloud.clear()
    poseHistory.length = 0
    sessionScanEntry = null
    latestKeyframeCount = 0
    keyframeCountClosed = true
    currentSessionGlbFilename = undefined
    qualityMonitor.reset()
    scanFrameEpochs.reset()
    reanchor.noteScanReset()
    geoSession.reset()
    // A Clear keeps the live session, so the count only rises. A load or a delete may have
    // moved the store to another session, or to none, and that one counts from its own history.
    followCaptureSession()
  }

  // The history drawer needs only the store, so it is wired before the WebGPU probe
  // below. After it, the history button did nothing for up to 2 s where
  // requestAdapter() never answers (WebKit, so Safari): a tap there was lost.
  const history = new SessionHistory(store, resetScanner)
  if (readOnlyScanner) history.setReadOnly()
  history.mount()
  // After a Stop reloaded the page: what was saved, and the ways on from it.
  const savedCard = showSavedScanCard(
    () => {
      void initDrawerGeoMap(geoTracker.snapshot())
      void history.open()
    },
    (model) => void shareKeptModel(model).catch((error: unknown) => console.warn('[kept models] could not share', error)),
  )
  if (savedCard?.view) pointSavedScanLink(savedCard.view, savedCard.saved)
  // A17c: Home says the room was saved, for a scan the server has (on the Room page once 0011 builds it).
  if (savedCard?.saved.where === 'uploaded') showToast(document, { message: savedToast(savedCard.saved.room ?? ''), kind: 'ok' })

  // Deliberately no saveSnapshot() here. Persisting at boot wrote an empty
  // record on every page load, so the history drawer filled with "0 objects"
  // rows that buried the real scans. The first capture persists; until then
  // there is nothing worth storing.
  void checkStorageQuota(store, overlay)

  // The On-device toggle and its model row read hasWebGPU when the panel is built,
  // so the adapter probe runs first. It is bounded (2 s), and router.init() below
  // reuses its answer rather than asking the browser again.
  await router.probeWebGPU()
  const panel = new SidePanel(
    store,
    async () => {
      const { outcome, uploadedFilename } = await exportManualScan()
      if (uploadedFilename) {
        lastUploadedFilename = uploadedFilename
        currentSessionGlbFilename = uploadedFilename
      }
      // Nothing was written on a cancel or a failure, so there is no scan for
      // a fresh keyframe session to be linked against.
      if (outcome !== 'cancelled' && outcome !== 'failed' && keyframes?.active) {
        void keyframes.rotate({
          glbFilename: uploadedFilename,
          pointCount: pointCloud.count,
          detectionCount: store.currentRunDetections().size,
          poseCount: poseHistory.length,
          qualitySummary: currentQualitySummary(),
        })
      }
      return outcome
    },
    // The Captures figure is what the store holds for this session, so a Clear is reflected in it.
    // captureCount is only the numbering counter, and a Clear leaves it where it was.
    () => exportSessionSummary({ store, pointCloud, poseHistory, captureCount: store.captureCounts('run').total, geoFix: geoTracker.snapshot() ?? undefined }),
    (action) => requestServerProcessing(action, store, lastUploadedFilename),
    (mode) => {
      router.setMode(mode)
      overlay.setStatus(`AI: ${mode === 'server' ? 'Server' : 'WebGPU'}`)
    },
    router.path,
    // Wave 05 ticket 0004 — undefined (no row shown) on a device that cannot
    // run the on-device path at all (router.hasWebGPU false). Provisioning
    // 2.2 GB of weights a browser can never load them into buys nothing.
    router.hasWebGPU
      ? () => provisionModel((stage, pct) => overlay.setProgress(pct, stage)).finally(() => {
        overlay.setProgress(null)
        void checkStorageQuota(store, overlay)
      })
      : undefined,
    router.hasWebGPU
      ? async () => { await removeProvisionedModel(); return getProvisioningStatus() }
      : undefined,
    // Wave 05 ticket 0004 — the toggle is always offered, but a device
    // without WebGPU gets told specifically why it's disabled instead of
    // just failing on use (this ticket's Acceptance Criteria). An app says
    // that the app has no on-device path, and where its photos go.
    router.onDeviceUnavailableReason,
    resetScanner,
  )
  panel.mount()
  if (readOnlyScanner) panel.setReadOnly()
  // WebRTC live view is an experimental feature and must not appear in normal
  // scanning until its device connection path is reliable.
  if (!WEBRTC_LIVE_ENABLED) panel.streamButton?.remove()
  // Seed the "On-device model" row with real on-disk state (and, best-effort,
  // the download's total size) rather than leaving it on its mount-time
  // "checking…" placeholder indefinitely.
  if (router.hasWebGPU) {
    void getProvisioningStatus({ probe: true }).then((status) => panel.setModelStatus(status))
  }

  await router.init(
    (stage, pct) => { overlay.setProgress(pct, stage) },
    (mode) => {
      overlay.setStatus(`AI: ${mode === 'server' ? 'Server' : 'WebGPU'}`)
      panel.updateInferMode(mode)
    },
  )
  overlay.setStatus(`AI: ${router.path === 'server' ? 'Server' : 'WebGPU'}`)
  // SidePanel was built before init, when the router had not read its saved mode
  // yet, and init() never calls onModeChange for it. Without this the panel says Server.
  panel.updateInferMode(router.path)

  // ── 3. AR runtime detection ────────────────────────────────────────────────
  let provider: ARProvider
  let use8thWall = false
  let nativeActive = false

  // One web client for every browser: where the browser has an immersive AR session, WebXR goes first with 8th Wall
  // behind it, and everywhere else 8th Wall goes first (webRuntimeOrder). The URL overrides: /webxr.html redirects here
  // with ?ar=webxr, which is WebXR alone, and ?ar=8thwall starts on 8th Wall. A build made with
  // VITE_AR_RUNTIME=8thwall forces it too, when the URL names no runtime (the Android 8th Wall APK).
  // A build made with VITE_AR_RUNTIME=webxr (the WebXR-only APK) forces WebXR whatever the URL says:
  // its bundle leaves the 8th Wall engine out, so it has no other runtime. The scanner has no switch between the two
  // since wave 29's 0008 took the rail away: webxr.html is the way to WebXR.
  const buildRuntime = buildForcedRuntime(import.meta.env.VITE_AR_RUNTIME)
  const forcedMode = pageForcedRuntime(searchParams.get('ar'), import.meta.env.VITE_AR_RUNTIME)

  // Test hook: ?mock=webxr installs the iwer emulation runtime (Meta's
  // immersive-web-emulator engine) so WebXR flows run in headless browsers.
  if (searchParams.get('mock') === 'webxr') {
    const emulation = await import('./test/webxr-emulation')
    await emulation.installWebXREmulation()
  }

  // XR8 global is set by xr.js (the 8th Wall / Niantic Spatial XR Engine
  // binary in public/xr.js — free and key-less, but proprietary; see the
  // licence note at the top of src/ar/eighthwall.ts).
  // Native first, where the shell's ScanAR plugin reports that ARKit or ARCore can run. Native
  // being available also skips the wait for the 8th Wall engine: a native phone never needs it
  // unless the native session fails to start, and then createWebRuntimeProvider loads it.
  // ARCore can still be checking at boot: settleNativeProbe asks again, a bounded number of times.
  const nativeProbe = await settleNativeProbe(
    forcedMode,
    await probeNativeAR(),
    probeNativeAR,
    (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  )
  const nativeChoice = chooseNativeRuntime(forcedMode, nativeProbe)
  nativeActive = nativeChoice.native
  // The engine is waited for whichever web runtime goes first: it is the start screen's evidence that this page can
  // scan, and behind WebXR it is what takes over. index.html skips loading xr.js entirely when ?ar=webxr is set.
  // The wait follows xr.js's own state, not a short timer: where 8th Wall goes first the page preloads a 5.5 MB `slam`
  // chunk with the engine (data-preload-chunks), and a slow phone link can outlast any short timer (see waitForXR8).
  // The desktop app never loads the engine (index.html skips it there, and the desktop
  // bundle leaves it out), so waiting for it would only delay the start screen's upload path.
  // A page that never loads the engine starts, and stays, 'absent'. It is not 'failed': the
  // reason below blames the download for 'failed' and 'timeout' only, and no reload can add
  // an engine the page never requested (see engineExpected). A native phone does not wait either.
  let xr8Load: XR8Load = 'absent'
  if (!nativeActive && engineExpected(forcedMode, isDesktopShell())) {
    overlay.setStatus('Loading AR engine…')
    xr8Load = await waitForXR8(XR8_LOAD_TIMEOUT_MS)
  }
  const xr8Available = xr8Load === 'ready'

  // isSessionSupported() is only trustworthy in the negative (probeVerdict): a yes is a reason to try WebXR first, and
  // the hand-over to 8th Wall covers the browser that says yes and then cannot.
  const immersiveArAdvertised = nativeActive ? false : await isImmersiveARSupported()

  if (nativeActive && nativeProbe) {
    // The chosen Place names the map the session starts from (a Place's world is `project-<id>`, as the server and the
    // editor name it), so scans of one Place share coordinates. Without a Place, the page's ?world= still applies
    // (native.ts falls back to it).
    provider = createNativeARProvider({
      fallback: createWebRuntimeProvider,
      worldMap: () => (selectedProject ? `project-${selectedProject.projectId}` : null),
      // Read at each session's start (src/ar/lidar-layer.ts): off unless the person turned the layer on, and then only on a phone
      // whose plugin says it has a LiDAR scanner.
      lidar: () => lidarLayerWanted(),
    })
    overlay.setStatus(nativeProbe.engine === 'arcore' ? 'ARCore ready' : 'ARKit ready')
  } else {
    // The web runtimes in webRuntimeOrder. One that cannot be made gives way to the next, and when none can be made the
    // reason is below, on the start screen and in arRuntimeError (F-16). That second attempt used to be outside every
    // catch, so a double failure escaped to main().catch with no reason in #ar-help, and an open Place picker could still
    // confirm into "Starting AR…".
    const order = webRuntimeOrder(forcedMode, immersiveArAdvertised)
    let webRuntime: ARProvider | null = null
    let webxrFailure: unknown = null
    for (const runtime of order) {
      if (runtime === '8thwall') {
        if (!xr8Available) continue
        try {
          webRuntime = await createEighthWallProvider()
          use8thWall = true
          // The page does not preload the SLAM chunk where the browser has WebXR (index.html), so it is asked for here.
          preloadSlamChunk()
          overlay.setStatus(nativeChoice.note ?? '8th Wall ready')
        } catch (e) {
          console.warn('[main] 8th Wall init failed:', e)
        }
      } else {
        // Behind WebXR, 8th Wall takes over when the session does not start, or gives the page no camera picture.
        const backed = order[0] === 'webxr' && order.includes('8thwall') && engineExpected(forcedMode, isDesktopShell())
        try {
          const webxr = await createWebXRProvider(backed ? { requireCameraImage: eighthWallLoaded } : {})
          webRuntime = backed ? new FallbackARProvider(webxr, createEighthWallRuntime) : webxr
          overlay.setStatus(forcedMode === 'webxr' ? '✓ WebXR ready\n• Native AR session' : '✓ WebXR ready')
        } catch (e) {
          webxrFailure = e
        }
      }
      if (webRuntime) break
    }
    if (!webRuntime) {
      // A load that failed or stalled is not a device that cannot do AR, so it gets
      // its own line with the reload hint. Only "not available" means the device. A page
      // that never loads the engine ('absent': the desktop app, a page forced into WebXR)
      // has no download to blame, so it falls to the WebXR line or the device line, and
      // never to a reload hint.
      const reason = forcedMode === 'webxr'
        ? 'WebXR is not available here'
        : xr8Load === 'timeout'
          ? 'The AR engine did not load in time\n• Reload the page to try again'
          : xr8Load === 'failed'
            ? 'The AR engine did not load\n• Reload the page. If it keeps failing, the server may be down'
            : 'AR not available on this device'
      overlay.setStatus(reason)
      // The reason goes on the start screen too, where the reader is looking. The
      // overlay above sits under it. See showArHelp(). The desktop app's start screen already
      // says why it cannot capture (FN-019), which is more use to its reader than this.
      if (!desktopApp) showArHelp(reason, buildRuntime)
      // Arms the section-0 gate to report this instead of dead-ending — see
      // arRuntimeError. Must be set BEFORE the return, because the tap that
      // needs it may still be sitting behind the open Place picker.
      arRuntimeError = reason
      console.error('[main] No AR runtime available:', webxrFailure)
      cameraHud?.hide()
      settleFirstWalk(false)
      return
    }
    provider = webRuntime
  }

  // ── The LiDAR layer's switch ────────────────────────────────────────────────
  // Offered only where the plugin says this device has a LiDAR scanner (src/ar/lidar-layer.ts), and off until the person turns it
  // on. It is on the start screen because the plugin is told at the session's start whether to run the scanner's depth.
  const lidarRow = document.getElementById('lidar-layer-row')
  const lidarBtn = document.getElementById('lidar-layer-btn')
  if (lidarRow && lidarBtn && lidarLayerOffered(nativeProbe, nativeActive)) {
    lidarRow.hidden = false
    showLidarSwitch(lidarBtn, lidarLayerWanted())
    lidarBtn.addEventListener('click', () => {
      rememberLidarLayer(!lidarLayerWanted())
      showLidarSwitch(lidarBtn, lidarLayerWanted())
    })
  }

  // ── 3b. Preflight — what can this device honestly do, said before the tap ───
  // Section 5 does not run until the user commits to a scan, and the two
  // failures worth naming (no AR service behind the API; an 8th Wall pipeline
  // that reports ready and emits nothing) are only visible after that. What IS
  // knowable now goes on the start screen, beside the cards that are the
  // alternative — including the honest caveat when the only evidence we have
  // is a browser saying "yes" that a Beam Pro also says.
  if (nativeActive) {
    // The native layer answers for AR on this device. The browser probe below would
    // describe the web runtimes, which are only the fallback here.
    setCaptureDevice({ secureContext: window.isSecureContext, nativeAr: 'yes', browserAr: 'no' })
  } else {
    const probeEnv = {
      secureContext: window.isSecureContext,
      xr8Loaded: xr8Available,
      webxrApi: typeof navigator.xr !== 'undefined',
      immersiveArAdvertised,
    }
    const probe = probeVerdict(probeEnv)
    applyPreflightToStartScreen(probe)
    // The same probe, read a second way: the verdict says whether to warn, this
    // says which method to put in front of the person. One `ProbeEnv`, two
    // readers — deviceFromProbe() is where the reading happens, so the rule that
    // an advertised AR session is not a proven one lives in one tested place.
    setCaptureDevice(deviceFromProbe(probeEnv))
  }
  // The start screen now says what the probe found. Onboarding opens before the probe (F-14), so for that moment the
  // screen reads every path as unknown; a test that measures the screen waits for this marker to read it settled.
  document.getElementById('start-screen')?.setAttribute('data-probe', 'settled')

  // ── 4. AR Overlay & Capture setup ──────────────────────────────────────────
  // Held while the choice about the scan's frame is open, and while Pause photos is on (A14).
  keyframes = new KeyframeStreamer(provider, { hold: () => reanchor.recordingHeld || photosPaused, runId: () => store.arRunId })
  const arOverlay = new AROverlay(store, use8thWall, provider)
  const capture = new CaptureModule(provider)
  // The asynchronous hit test serves calibration exactly: WebXR asks its session, and native asks
  // the ARKit / ARCore session (or, after a fallback, the web runtime it handed over to).
  const asyncHitTest = !use8thWall && (provider instanceof WebXRProvider || provider instanceof NativeARProvider || provider instanceof FallbackARProvider)
    ? (x: number, y: number) => (provider as WebXRProvider | NativeARProvider | FallbackARProvider).hitTestAsync(x, y)
    : undefined
  // How a floor tap is read, by the calibration and by the probe taps after it: a burst of hits read as one measurement
  // (src/ar/calibration-taps.ts). `?tap=single` is the one-hit arm DX2 compares it with.
  const tapSampler = calibrationTapSampler({
    provider,
    singleHit: asyncHitTest,
    ground: () => pointCloud.groundEstimate(),
    search: location.search,
  })

  // Shared capture handler used by both the manual button and auto-capture
  async function doCapture() {
    if (captureInFlight) {
      overlay.setStatus('Still processing last capture', 'sticky')
      return
    }
    if (endingScan) return
    // Nothing is added to a scan while the choice about its frame is open (src/ar/reanchor-flow.ts).
    if (reanchor.recordingHeld) {
      overlay.setStatus(CAPTURE_HELD_TEXT, 'sticky')
      return
    }

    captureInFlight = true
    setCaptureBusy(true)
    followRoomScene()

    // Read before the frame is requested. Until tracking has started, the pose a
    // frame carries is the identity default, not a position.
    let poseValid = provider.isTracking()
    if (!poseValid) {
      overlay.setStatus('Tracking starting…', 'sticky')
      poseValid = await waitForTracking(provider, TRACKING_WAIT_MS)
    }
    // Neutral until the capture has run. "Saved, not placed" is only true once the frame
    // is stored, so it is set below, after the capture succeeds.
    overlay.setStatus('Capturing…', 'sticky')
    // Named before the try so the catch can reach them: the frame is stored by
    // then, and the failure path's job is to mark that record and decide whether
    // its image is worth holding — not to mourn it.
    let pendingCaptureId: string | null = null
    let frameQuality: Promise<FrameQuality> | null = null
    // The record the frame was stored as. A write made after an analysis await goes ahead
    // only while its id still holds this same record (see isSameRecord). The live session is
    // not checked here: a load of another session leaves this record in the store, and its
    // analysis still has to settle it.
    let storedCapture: CaptureRecord | undefined
    const stillThisCapture = (captureId: string) => isSameRecord(store.getCapture(captureId), storedCapture)
    try {
      const { blob, pose, timestamp, frameWidth, frameHeight } = await capture.capture(CAPTURE_FRAME_TIMEOUT_MS)
      console.log(`[main] Captured blob: ${blob.size} bytes, type=${blob.type}, pose=`, pose)

      // The frustum the photo was taken through. Built here, before inference, from the
      // pose the frame was captured at. The phone keeps moving while the model answers
      // (3–7 s), so a camera built after the answer projects the boxes through the wrong
      // viewpoint, and the markers land off the object they describe.
      let captureCamera: THREE.PerspectiveCamera | undefined
      if (provider.isTracking()) {
        captureCamera = new THREE.PerspectiveCamera(
          provider.getCameraFovY(), provider.getCameraAspect(), 0.01, 1000,
        )
        captureCamera.position.set(pose.position.x, pose.position.y, pose.position.z)
        captureCamera.quaternion.set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w)
        captureCamera.updateMatrixWorld(true)
      }
      const captureViewport = { width: window.innerWidth, height: window.innerHeight }

      // Store the frame BEFORE anything is asked of it. The photograph is the
      // unrepeatable half of a capture — the user had to be standing there — and
      // inference is the cheap, retryable half. Ordered the other way round, a
      // failed detection took the frame, the pose and the timestamp down with it.
      // See docs/factory/04-capture-path-truthfulness/0003.
      //
      // captureCount advances here rather than after a successful inference, so a
      // capture whose detection fails still owns its index and the next capture
      // cannot collide with it. The count is first brought onto the live session, since
      // an erase leaves none and the capture below starts a new one.
      followCaptureSession()
      const captureIndex = ++captureCount
      pendingCaptureId = store.captureIdFor(captureIndex)
      captureCountSession = store.sessionId
      // Not awaited: the write stays off the shutter's critical path, which
      // already has no flash, haptic or sound to cover latency
      // (../docs/product/UI_MANUAL.md:169-176). It is reconciled before the detections land.
      // `engine: router.path` records which path this capture was actually
      // sent to — wave 05 ticket 0004 provenance — read here rather than
      // after router.infer() resolves so a captured-but-failed-on-device
      // record still says "webgpu" (what was attempted), not "server".
      const capturePersisted = store.putCapture({ captureIndex, timestamp, pose, blob, engine: router.path })
      // putCapture stores the record before its first await, so it is already held here.
      storedCapture = store.getCapture(pendingCaptureId)

      // No live pose, so nothing can be placed. The photo is kept and recorded as
      // not placed, and inference is skipped: its labels could only be shown, never
      // put anywhere. The record says why it has no detections.
      if (!poseValid) {
        await capturePersisted
        if (stillThisCapture(pendingCaptureId)) await store.markCaptureFailed(pendingCaptureId, 'Tracking was not ready, so the photo was not placed')
        overlay.setStatus(UNPLACED_STATUS, 'sticky')
        return
      }

      // A person tapping the shutter reads that it is being looked at; a walk on auto reads its count below.
      if (!autoCapture.enabled && unread === 0) overlay.setStatus('Analysing…', 'sticky')

      // Async frame quality analysis (non-blocking — updates overlay on next
      // tick). The promise is kept, not discarded, because the failure path below
      // needs its verdict to decide whether this frame is worth retaining.
      frameQuality = qualityMonitor.analyseFrame(blob)
      const quality = await frameQuality
      updateCamera(qualityMonitor.tick(provider, pointCloud))
      if (quality.uniformFrame) {
        overlay.setStatus('✕ Camera unavailable\n• Reopen the app, then retry', 'sticky')
        throw new Error('Camera frame is uniform; the live camera feed is not available')
      }
      if (quality.lowLight)   overlay.setStatus('⚠ Low light\n• Add lighting', 'sticky')
      if (quality.reflective) overlay.setStatus('⚠ Reflective surface\n• Shift the angle', 'sticky')

      // The photo is taken and kept: the shutter and auto-capture are free while it is identified, in its turn.
      const photoId = pendingCaptureId
      const identify = async (): Promise<void> => {
        const pendingCaptureId = photoId
        // Cleared or deleted while it waited: nothing to identify it for.
        if (!stillThisCapture(pendingCaptureId)) return
        const rawDets = await router.infer(blob)

        const worldDets = await resolveDetections(rawDets, timestamp, {
          provider,
          asyncHitTest,
          cameraPose: pose,
          captureCamera,
          imageSize: { width: frameWidth, height: frameHeight },
          viewportSize: captureViewport,
          pointCloud,
          sessionId: store.sessionId,
        })
        console.log(`[main] World detections (${worldDets.length}):`, JSON.stringify(worldDets))

        // Tag each resolved detection with the index its frame was stored under
        for (const wd of worldDets) wd.captureIndex = captureIndex

        // Each object gets the frame cropped to ITS OWN box — handing every row the
        // same whole-frame thumbnail (which is what this did) made the review panel
        // look like a list of duplicate images rather than a list of objects.
        const crops: string[] = []
        for (const wd of worldDets) crops.push(await capture.captureDetectionThumbnail(blob, wd.bbox))
        // Keyed by the record each object lands in (the merge's `targets`): its own new key, or the record it updates (an
        // object of the room setup, a tag placed by hand, a relabelled pin), so the picture and the capture record name
        // that record. No await between the merge and the upsert below, so the upsert writes over what the merge saw.
        const thumbMap = new Map<string, string>()
        const captureKeys = new Set<string>()
        const { merged, targets, folded } = mergeWithTargets(store.currentRunDetections(), worldDets)
        worldDets.forEach((wd, i) => {
          const key = targets[i] ?? `${wd.label}:${bucket(wd.worldPos)}`
          captureKeys.add(key)
          if (!thumbMap.has(key)) thumbMap.set(key, crops[i])
        })

        // A capture erased while it was being analysed has no record left in the store,
        // and its detections belong to the scan that was erased. A capture from another
        // session (a load happened meanwhile) is not this scan's either. A record that only
        // took its id, since a Clear dropped this one, is not this capture. Do not write any
        // of them into whichever scan is live now.
        const pendingRecord = store.getCapture(pendingCaptureId)
        if (isSameCapture(pendingRecord, storedCapture, store.sessionId)) {
          await store.upsert(merged, thumbMap, folded)
        }

        // While auto-capture runs, the objects count and the status line say what was found; a card after every photo
        // would cover the camera.
        if (!autoCapture.enabled) showInferDialog(worldDets)

        // Attach the detections to the record that already holds the frame, so the
        // success path ends with exactly one record per capture rather than two.
        await capturePersisted
        if (stillThisCapture(pendingCaptureId)) await store.attachDetections(pendingCaptureId, [...captureKeys])

        await store.saveSnapshot()
        void checkStorageQuota(store, overlay)
        queueAutoSave()
      }
      unread++
      // The count, unless a warning about this photo is up, or a lone shutter tap that already reads "Analysing…".
      // While auto-capture runs the count is state, so it does not write over a held message (an export result, a
      // warning); after a person's own tap it is held like the rest.
      const countPriority = (): StatusPriority => (autoCapture.enabled ? 'normal' : 'sticky')
      if (!quality.lowLight && !quality.reflective && (autoCapture.enabled || unread > 1)) overlay.setStatus(tallyLine(scanTally()), countPriority())
      identification = identification.then(identify).then(
        () => {
          unread--
          if (!endingScan) overlay.setStatus(tallyLine(scanTally()), countPriority())
        },
        async (e: unknown) => {
          unread--
          await captureFailed(e)
        },
      ).catch((error: unknown) => console.error('[capture] the queue could not settle a photo', error))
    } catch (e) {
      await captureFailed(e)
    } finally {
      overlay.setProgress(null)
      captureInFlight = false
      setCaptureBusy(false)
    }

    /** Why a photo failed, recorded and said, whether it failed being taken or being identified. */
    async function captureFailed(e: unknown): Promise<void> {
      // The frame is already stored. Record why its inference failed and keep
      // it — that is what makes a failure cost a label instead of the
      // photograph. Null only when capture.capture() itself threw, in which
      // case there is no frame to keep. Status is set synchronously, so the
      // record is correct before the HUD copy below runs.
      if (pendingCaptureId) {
        const id = pendingCaptureId
        if (stillThisCapture(id)) void store.markCaptureFailed(id, e instanceof Error ? e.message : String(e))
        // Retaining the frame is only worth it when the frame is the good half of
        // the capture. A server or engine error leaves a perfectly readable
        // photograph that re-inference can still use; a frame the quality monitor
        // flagged will read no better on a second pass, so its image goes and only
        // the record stays. This is correlation, not proven cause — a dark frame
        // captured during a server outage is discarded too. That is the intended
        // trade: an unreadable frame is not worth 140 KB of a user's quota.
        if (frameQuality) {
          void frameQuality
            .then((q) => (isFrameUnusable(q) && stillThisCapture(id) ? store.discardFrame(id, 'quality') : undefined))
            .catch(() => { /* frame could not be analysed — doubt keeps the photograph */ })
        }
      }
      if (e instanceof InferServerError) {
        // Server-path inference failures carry a typed code — map each to
        // actionable HUD guidance instead of a generic "failed" message.
        switch (e.code) {
          case 'no-server':
            // In a phone app with no server this is expected: the photo is kept, and nothing is wrong. Sticky, because the
            // refusal comes at once, inside the hold of this capture's own "Capturing…".
            if (appHasNoServer()) overlay.setStatus('✓ Photo kept on this phone\n• Naming objects needs a Scan server', 'sticky')
            else overlay.setStatus('✕ No Scan server set\n• Add it in the Place Scan Editor', 'sticky')
            break
          case 'timeout':
            overlay.setStatus('✕ Server timed out\n• Try again, or move closer', 'sticky')
            break
          case 'network':
            overlay.setStatus(navigator.onLine ? '✕ Server unreachable\n• Check Tailscale is on' : '✕ You are offline\n• Reconnect to continue', 'sticky')
            break
          case 'model-loading':
            overlay.setStatus('⚠ Model warming up\n• Retry in a few seconds', 'sticky')
            break
          case 'model-failed':
          case 'unavailable':
            overlay.setStatus(`✕ Inference unavailable${router.hasWebGPU ? '\n• Try WebGPU in the panel' : ''}`, 'sticky')
            break
          default:
            overlay.setStatus('✕ Capture failed\n• Try again', 'sticky')
        }
      } else if (e instanceof WebGpuInferenceError) {
        // On-device failed. The image was never sent anywhere — see
        // src/inference/router.ts's fallback policy
        // (docs/factory/05-on-device-inference/0004-ungate-toggle-and-fallback-policy.md).
        // This branch exists so the user learns exactly that, instead of a
        // generic "Capture failed" leaving them to guess whether their photo
        // left the device.
        switch (e.code) {
          case 'timeout':
            overlay.setStatus('✕ On-device timed out\n• Try again, or switch to Server', 'sticky')
            break
          case 'not-provisioned':
            overlay.setStatus('✕ Model not downloaded\n• Download it in the panel, or use Server', 'sticky')
            break
          default:
            overlay.setStatus('✕ On-device failed\n• Try again, or switch to Server', 'sticky')
        }
      } else {
        const message = e instanceof Error ? e.message : String(e)
        const name = e instanceof Error ? e.name : ''

        if (name === 'NotAllowedError' || message.includes('NotAllowedError')) {
          overlay.setStatus(cameraDeniedStatus(), 'sticky')
        } else if (message.includes('Camera frame is uniform')) {
          // Keep the recovery instruction from the frame-validity guard visible;
          // this is a camera lifecycle problem, not an inference failure.
          overlay.setStatus('✕ Camera unavailable\n• Reopen the app, then retry', 'sticky')
        } else if (message.includes('Camera stream stalled')) {
          // WebXRProvider detected the companion getUserMedia stream had frozen
          // (see docs/factory/04-capture-path-truthfulness/0005) and refused to
          // return the stale frame it would otherwise have re-encoded forever.
          // A background re-acquire may already have fixed it by the time this
          // renders — if so the next capture just works — but this message
          // must stay honest for the case where it didn't.
          overlay.setStatus('✕ Camera frozen\n• Restart the scan', 'sticky')
        } else if (message.includes('Tracking lost')) {
          // The provider refused a frame whose pose was too old to say where the camera was
          // (MAX_CAPTURE_POSE_AGE_MS in src/ar/frame-epoch.ts). Nothing was stored.
          overlay.setStatus('✕ Tracking lost\n• Hold still, then tap again', 'sticky')
        } else if (message.includes('Timed out')) {
          // Check if the timeout is actually due to denied camera permission
          let denied = false
          try {
            if (navigator.permissions) {
              const camPerm = await navigator.permissions.query({ name: 'camera' as PermissionName })
              if (camPerm.state === 'denied') denied = true
            }
          } catch { /* permissions API may not support camera query */ }
          overlay.setStatus(denied
            ? cameraDeniedStatus()
            : 'Camera frame timed out — tap once more', 'sticky')
        } else if (name === 'TypeError' || message.includes('NetworkError') || message.includes('Failed to fetch') || message.includes('network')) {
          overlay.setStatus('✕ Needs network\n• Switch to WebGPU in settings', 'sticky')
        } else {
          overlay.setStatus('✕ Capture failed\n• Try again', 'sticky')
        }
      }
      console.error('[capture]', e)
    }
  }

  /**
   * Export on the user's command, reporting what actually happened.
   *
   * Returns the outcome instead of swallowing it. This used to catch its own
   * errors and return undefined, so SidePanel's `await this.onExport()` never
   * threw and the button read "Exported" for every path through here —
   * cancelled, upload-failed, and export-threw included. Its "Export failed"
   * branch was unreachable code.
   */
  async function exportManualScan(): Promise<{ outcome: ExportOutcome; uploadedFilename?: string }> {
    // Read first, while the click that called this still runs: the headset panel marks the button only for its own
    // press (src/ar/xr-session-panel.ts).
    const fromHeadset = pressedByXrPanel(document.getElementById('panel-export-glb-btn'))
    if (endingScan) return { outcome: 'cancelled' }
    // A read-only page does not export: the export uploads the scan and records it against its Place,
    // and the writer tab owns both.
    if (readOnlyScanner) {
      showReadOnlyNotice()
      return { outcome: 'cancelled' }
    }
    // With no Scan server the model goes into the app's own files instead (src/ui/kept-models.ts), where the app can.
    const noServer = appHasNoServer()
    if (noServer && !canKeepModels()) {
      overlay.setStatus('✕ No Scan server set\n• Add one to export the 3D model', 'sticky')
      return { outcome: 'failed' }
    }
    const summary = currentQualitySummary()
    // The low-quality question is this page's confirm(). Pressed from the headset panel, the export runs inside the
    // immersive session, where the page is not shown: the question could be neither seen nor answered, and the browser
    // either refuses it, which cancelled every such export, or holds the page and the session's frames with it. From
    // the headset the scan is exported, and the first line of the status, which the panel shows, says it is weak.
    const weakFromHeadset = summary.status === 'needs-rescan' && fromHeadset
    if (summary.status === 'needs-rescan' && !fromHeadset) {
      const ok = confirm('Scan quality is low. Review recommendations before exporting. Export anyway?')
      if (!ok) {
        overlay.setStatus('⚠ Export cancelled', 'sticky')
        setAutosaveStatus('Export cancelled')
        return { outcome: 'cancelled' }
      }
    }

    setAutosaveStatus('Exporting scan…')
    if (weakFromHeadset) overlay.setStatus('⚠ Scan quality is low: review it before use\n• Exporting it anyway', 'sticky')
    else overlay.setStatus('Exporting scan…')
    try {
      const scanEntry = await ensureSessionScanEntry()
      // With no autosave beside it: one still queued would upload the same scan again and write over this status.
      const result = await withoutAutosave(() => exportToGLB(
        { store, pointCloud, poseHistory, scanEntry, ...geoSession.exportFields(geoTracker.snapshot()), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud },
        { download: true, upload: !noServer, filenamePrefix: 'room-scan', autoSaved: false },
      ))
      if (noServer) {
        await keepModel(result.glb, result.filename, null)
        overlay.setStatus(weakFromHeadset ? '⚠ Saved on this phone, but scan quality is low: review it before use' : '✓ 3D model saved on this phone', 'sticky')
        setAutosaveStatus('3D model saved on this phone')
        await shareKeptModel(result.filename).catch((error: unknown) => console.warn('[export] could not share the model', error))
        // The button reads "Saved on device".
        return { outcome: 'local-only' }
      }
      if (result.upload === 'uploaded' && result.uploadedFilename) {
        try {
          await updateSessionScanFilename(result.uploadedFilename)
        } catch (error) {
          // Best-effort Places bookkeeping — must not suppress the
          // export-succeeded outcome below, or a scan that really did upload
          // reports 'failed' and callers skip keyframes.rotate() for it.
          console.error('[export] updateSessionScanFilename failed (non-fatal)', error)
        }
        overlay.setStatus(weakFromHeadset ? '⚠ Exported, but scan quality is low: review it before use' : '✓ Scan exported and synced', 'sticky')
        setAutosaveStatus(`Scan exported & synced ✓ ${shortName(result.uploadedFilename)}`)

        // Reveal the "View in 3D" link next to status — only now is there
        // something on the server for that link to open.
        // A Place scan lives in its Place's world. The default world admits only
        // scans with no projectId, so a link to it would show the work as missing.
        const link = document.getElementById('export-view-link') as HTMLAnchorElement | null
        if (link) {
          link.href = scanEntry.projectId
            ? `/viewer.html?project=${encodeURIComponent(scanEntry.projectId)}`
            : '/viewer.html?world=default'
          link.classList.remove('is-hidden')
          // Then the scan itself, once the server says which one the file is.
          void addUploadedScan(link, { projectId: scanEntry.projectId ?? null, filename: result.uploadedFilename })
        }
        revealDownloadLink(result.uploadedFilename)
        return { outcome: 'exported', uploadedFilename: result.uploadedFilename }
      }

      if (result.upload === 'queued-offline') {
        // Not a failure: it is held on the phone and sent later, when the network is back or, where the server asked for
        // a sign-in, after one. Calling this "server sync failed" sent people hunting for a problem that did not exist.
        const needsSignIn = result.heldForSignIn === true
        overlay.setStatus(needsSignIn ? '⚠ Saved on this phone\n• Sends after you sign in' : '⚠ Saved on this phone\n• Syncs when you are back online', 'sticky')
        setAutosaveStatus(needsSignIn ? 'Scan saved — sign in to send it' : 'Scan saved — will sync when back online')
        return { outcome: 'queued' }
      }

      // The server refused it. Whether the device kept a copy depends on
      // whether the local download could still run — on a phone it usually
      // could not, and telling someone their scan is "saved locally" when no
      // file exists is worse than telling them it failed.
      // A scan the outbox kept is on this phone, in "Scans on this phone": that is a copy the device has, not "no local copy".
      const msg = result.keptOnDevice
        ? 'Server did not take the scan — it is kept on this phone'
        : result.savedLocally
          ? 'Scan saved locally — server sync failed'
          : 'Export failed — server rejected it and no local copy was saved'
      overlay.setStatus(msg, 'sticky')
      setAutosaveStatus(msg)
      // 'local-only' labels the button "Saved on device", which is true only of a copy the device wrote.
      return { outcome: result.savedLocally || result.keptOnDevice ? 'local-only' : 'failed' }
    } catch (error) {
      overlay.setStatus('✕ Export failed\n• Try again', 'sticky')
      setAutosaveStatus('Export failed — try again')
      console.error('[export]', error)
      return { outcome: 'failed' }
    }
  }

  function queueAutoSave(): void {
    if (endingScan) return
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    setAutosaveStatus('Autosave queued')
    autoSaveTimer = setTimeout(() => {
      void runAutoSave()
    }, 1200)
  }

  /**
   * Runs `fn` while no autosave runs and none starts, then lets one that was asked for meanwhile go. A re-anchor ends the
   * scan through the autosave's own export (src/ar/reanchor-host.ts), and a timer that fired in the middle of it would
   * export the same scan twice, or the next one half-begun.
   */
  async function withoutAutosave<T>(fn: () => Promise<T>): Promise<T> {
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    autoSaveQueued = false
    while (autoSaveInFlight) await new Promise((resolve) => setTimeout(resolve, 100))
    autoSaveInFlight = true
    try {
      return await fn()
    } finally {
      autoSaveInFlight = false
      if (autoSaveQueued) queueAutoSave()
    }
  }

  async function runAutoSave(): Promise<void> {
    // A scan whose calibration is still running is not saved yet: it would go up with none (src/ar/reanchor-flow.ts).
    if (reanchor.phase === 'calibrating') {
      queueAutoSave()
      return
    }
    if (autoSaveInFlight) {
      autoSaveQueued = true
      return
    }
    autoSaveInFlight = true
    autoSaveQueued = false
    setAutosaveStatus('Saving scan...')
    try {
      await store.saveSnapshot()
      void checkStorageQuota(store, overlay)
      // While auto-capture runs, photos are kept on the phone and the walk goes up once, when it is stopped: an upload
      // after every photo made a new copy of the scan, and a new camera-frame set, each time. A save already running
      // when Stop is tapped holds back too, so the walk is not uploaded twice.
      // Nor with no Scan server: there is nowhere to send it, and Stop keeps the model.
      if (autoCapture.enabled || endingScan || appHasNoServer()) {
        setAutosaveStatus(appHasNoServer() && !canKeepModels() ? 'Photos kept on this phone' : 'On phone. Saves when you stop')
        return
      }
      if (pointCloud.count === 0 && store.currentRunDetections().size === 0 && poseHistory.length === 0) {
        setAutosaveStatus('Autosaved locally')
        return
      }
      const result = await exportToGLB(
        { store, pointCloud, poseHistory, scanEntry: await ensureSessionScanEntry(), ...geoSession.exportFields(geoTracker.snapshot()), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud },
        { download: false, upload: true, filenamePrefix: 'autosave-room-scan', autoSaved: true },
      )
      const time = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      setAutosaveStatus(autosaveOutcomeText(result, time))
      if (result.upload === 'failed') overlay.setStatus('⚠ Server did not take the scan\n• It is only on this phone', 'sticky')

      // Rotate the keyframe session, exactly as manual export does. Autosave
      // used to neither rotate nor finalize, so one server session accumulated
      // keyframes across every autosaved GLB in the walkthrough and its
      // glbFilename stayed null — leaving `byGlb` nothing to match on and the
      // one-scan-to-one-session assumption false.
      if (result.uploadedFilename) {
        try {
          await updateSessionScanFilename(result.uploadedFilename)
        } catch (error) {
          // Best-effort Places bookkeeping — must not suppress the rotate
          // below, or the exact "glbFilename stayed null" bug this block
          // exists to fix comes back, now gated on an unrelated IndexedDB write.
          console.error('[autosave] updateSessionScanFilename failed (non-fatal)', error)
        }
        lastUploadedFilename = result.uploadedFilename
        currentSessionGlbFilename = result.uploadedFilename
        // Autosaves never trigger a local download, so the server copy is the
        // only copy the user can get at — surface it as soon as one exists.
        revealDownloadLink(result.uploadedFilename)
        if (keyframes?.active) {
          await keyframes.rotate({
            glbFilename: result.uploadedFilename,
            pointCount: pointCloud.count,
            detectionCount: store.currentRunDetections().size,
            poseCount: poseHistory.length,
            qualitySummary: currentQualitySummary(),
          })
        }
      }
    } catch (error) {
      setAutosaveStatus('Autosave failed')
      console.error('[autosave]', error)
    } finally {
      autoSaveInFlight = false
      if (autoSaveQueued) queueAutoSave()
    }
  }

  arOverlay.mount(doCapture)

  // ── Tags by hand, and the room's own objects ─────────────────────────────────
  // A tag a person places is a detection with origin 'user' (src/scene/manual-tag.ts). On the phone Add a thing (A13) arms
  // the next tap on the camera view, read through the tap sampler the calibration reads its taps with (src/ui/add-tag.ts);
  // in a headset the panel's "Add tag here" sends ADD_MANUAL_TAG_EVENT with the point its ray hit (src/shared/scan-events.ts).
  function tagBlocked(): string | null {
    if (readOnlyScanner) return READ_ONLY_NOTICE
    if (store.arRunId === null) return 'Start the scan first, then add a tag.'
    if (endingScan) return 'The scan is ending.'
    // Nothing is added to a scan while the choice about its frame is open, as for a capture (src/ar/reanchor-flow.ts).
    if (reanchor.recordingHeld) return CAPTURE_HELD_TEXT
    return null
  }

  /**
   * Store a tag placed by hand at `worldPos` (scan frame). Resolves the line the status shows. `category` is the tag menu
   * group it was picked in (the phone's sheet, the headset's panel): null for none; absent, its label's own group.
   */
  async function addManualTag(
    worldPos: Vec3, label: string, sceneObjectId?: string, category?: ThingCategory | null,
  ): Promise<string> {
    const stored = await storeManualTag(worldPos, label, sceneObjectId, category)
    return 'refused' in stored ? stored.refused : `✓ Tagged ${stored.label}`
  }

  /** addManualTag's work: the key the tag is stored under and its label, or the line that says why it was not. */
  async function storeManualTag(
    worldPos: Vec3, label: string, sceneObjectId?: string, category?: ThingCategory | null,
  ): Promise<{ key: string, label: string } | { refused: string }> {
    const why = tagBlocked()
    if (why) return { refused: why }
    const det = manualTagDetection({
      worldPos, label, now: Date.now(), sessionId: store.sessionId || 'local', heading: provider.getPose().rotation,
      ...(sceneObjectId ? { sceneObjectId } : {}),
      ...(category !== undefined ? { category } : {}),
    })
    if (!det) return { refused: '✕ A tag needs a name and a place. Try again.' }
    const key = await store.addDetection(manualTagKey(), det)
    if (!key) return { refused: '✕ The tag was not saved. Try again.' }
    // It goes to the server with the scan, as a capture's objects do.
    queueAutoSave()
    return { key, label: det.label }
  }

  // Add a thing (A13): the camera's plate, a crosshair and Cancel while it waits for the tap, and What is it? after.
  const addThing: AddTag = mountAddTag({
    canvas,
    blocked: tagBlocked,
    // The scatter limit is a calibration's; a tag only needs the spot. The range is the resolver's.
    readTap: async (x, y) => {
      const tap = await tapSampler(x, y, { spreadMaxM: Number.POSITIVE_INFINITY, rangeMaxM: MAX_TAG_RANGE_M })
      return tap.ok ? { position: tap.position } : { refusal: tagRefusalText(tap) }
    },
    ask: () => askThingName(document),
    place: async (position, label) => {
      const stored = await storeManualTag(position, label, undefined, nameCategory(label))
      if ('refused' in stored) return stored.refused
      walkToast(addedToast(stored.label), 'plus', () => { void store.removeDetection(stored.key) })
      return null
    },
    say: (text) => cameraHud?.setAdding(text),
    fail: (text) => overlay.setStatus(text, 'sticky'),
    // A photo taken mid-tap would be of the thing being tagged, half named; photos wait until the mode ends.
    onArmedChange: (armed) => {
      autoCapture.paused = armed
      if (!armed) cameraHud?.setAdding(null)
    },
  })
  walkActions.cancelAdding = () => addThing.disarm()
  onAddManualTag((detail) => {
    void addManualTag(detail.worldPos, detail.label, detail.sceneObjectId, detail.category).then((line) => overlay.setStatus(line, 'sticky'))
  })

  // The room's own objects (Space Setup volumes, labelled scene meshes) are kept in the store as detections with origin
  // 'scene' (src/scene/scene-objects.ts) once the runtime has a scene and the run has a frame. Asked at the start of the
  // run and again at each capture, for a runtime whose scene arrives after its session starts.
  let sceneObjects: SceneObjectSync | null = null
  function followRoomScene(): void {
    if (sceneObjects || readOnlyScanner || store.arRunId === null) return
    const scene = provider.sceneGraph
    if (!scene) return
    sceneObjects = startSceneObjectSync(store, scene)
    void sceneObjects.syncNow()
  }

  // ── Auto-capture ───────────────────────────────────────────────────────────
  // Held while the choice about the scan's frame is open, and while Pause photos is on.
  const autoCapture = new AutoCapture(provider, doCapture, { hold: () => reanchor.recordingHeld || photosPaused })
  autoCapture.busy = () => unread >= MAX_UNREAD_PHOTOS
  autoCapture.onStatusChange = (status) => {
    // Visual: the shutter reads Auto while it takes photos by itself, and its ring pulses while one is being read.
    const captureBtn = document.getElementById('capture-btn')
    if (captureBtn) {
      captureBtn.classList.toggle('auto-on', status.enabled)
      captureBtn.classList.toggle('auto-busy', status.inFlight)
      captureBtn.setAttribute('aria-label', status.enabled ? 'Capture (auto-capture on)' : 'Capture')
    }
  }

  // ── Room (RoomPlan), a prototype ──────────────────────────────────────────
  // R-18 of the 2026-12-02 iOS review (src/ar/room-model.ts): with Room on, Stop takes the room with Apple's RoomPlan before
  // the save (captureRoomForScan). More's Room outline row (A14) shows only where the plugin says RoomPlan runs (an iPhone
  // with LiDAR), and Room stays off until the person turns it on. The row has no state of its own: a tap turns it on or
  // off and says which.
  const roomOffered = roomModelOffered(nativeProbe, nativeActive)
  /** More's Room outline: turns Room on or off. RoomPlan ends the AR session, so the outline is taken at Finish. */
  function toggleRoomModel(): void {
    rememberRoomModel(!roomModelWanted())
    walkToast(roomModelWanted() ? 'Room outline on. It is taken when you tap Finish.' : 'Room outline off.', 'square-dashed')
  }

  // ── Person capture — record a clip of a person for 4D reconstruction ──────
  //
  // A capture *mode*, so it is a row of More during the walk (A14), Record a person here,
  // rather than in the side panel where server-job triggers live.
  //
  // Deliberately records a raw camera stream rather than the AR canvas: the
  // canvas has the HUD composited into it and is unusable as a reconstruction
  // input. The AR session contributes pose only. See src/capture/clip-recorder.ts.
  let clipRecorder: import('./capture/clip-recorder').ClipRecorder | null = null
  // A person clip is a take (src/shared/take-id.ts): here a take of one, this device. The recorder writes both ids
  // into the pose track and the upload sends them, so the take routes, take rooms and member sync have a producer
  // (FN-028, FN-108). The take is new for each recording, and this page's member id is the same for all of them.
  let clipTake: ClipTake | null = null
  let clipClientId: string | null = null
  // While the apps' native AR session has the scan it holds the camera, and a clip cannot open it
  // (src/capture/clip-camera.ts). More's row is then unavailable, with A14b1's line (decision 16).
  const clipEngine = nativeProbe?.engine ?? null
  const personClipReason = () => personClipBlocked(provider, clipEngine)
  /** The recording's length while one runs (12s), for More's row; null while none does. */
  let personRecordingLabel: string | null = null

  const setPersonCaptureUI = (recording: boolean, label: string) => {
    personRecordingLabel = recording ? label : null
    // More carries a red dot while a person is being recorded, so it shows with the sheet shut.
    document.body.classList.toggle('is-recording-person', recording)
  }
  setPersonCaptureUI(false, '')

  const stopPersonCapture = async () => {
    if (!clipRecorder) return
    const recorder = clipRecorder
    const take = clipTake
    clipRecorder = null
    clipTake = null
    const clip = await recorder.stop()
    setPersonCaptureUI(false, '')
    if (!clip) {
      overlay.setStatus('✕ Recording was empty\n• Try again')
      return
    }

    const { validateClip } = await import('./capture/clip-validation')
    const { medianSpeedMps } = await import('./capture/pose-track')
    const speed = medianSpeedMps(recorder.poseSamples)
    const verdict = validateClip({
      width: clip.width,
      height: clip.height,
      durationMs: clip.durationMs,
      fps: clip.nominalFps,
      hasArSession: clip.poseTrack.hasArSession,
    }, speed === null ? undefined : { medianSpeedMps: speed })

    if (!verdict.ok) {
      // Say what is actually wrong with this clip, not what the rule is.
      overlay.setStatus(verdict.problems[0].message)
      return
    }

    overlay.setStatus(`Uploading clip · ${(clip.blob.size / 1_000_000).toFixed(1)} MB…`)
    try {
      const { uploadPersonClip } = await import('./capture/clip-upload')
      const result = await uploadPersonClip(clip, {
        projectId: selectedProject?.projectId ?? null,
        areaId: selectedAreaId,
        takeId: take?.takeId ?? null,
        clientId: take?.clientId ?? null,
        onProgress: pct => overlay.setStatus(`Uploading clip · ${pct}%`),
        // A busy server or a dropped connection: the clip is sent again after the wait (src/capture/clip-upload.ts).
        onRetry: r => overlay.setStatus(`Clip upload waiting · ${r.reason}\n• Trying again in ${r.waitSeconds} s (try ${r.attempt} of ${r.attempts})`),
      })
      const advisory = verdict.advisories[0]
      overlay.setStatus(
        `Person clip uploaded${result.jobId ? ' — reconstruction queued' : ''}` +
        (advisory ? ` · ${advisory.message}` : ''),
      )
    } catch (err) {
      overlay.setStatus(`✕ Clip upload failed\n• ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // True from the first tap until the camera has opened or failed to. A tap in
  // that window asks for a stop, honoured once it opens. It must not start a
  // second recorder, which is what the null check alone allowed.
  let clipStarting = false
  let clipStopAsked = false
  function togglePersonCapture(): void {
    if (clipStarting) {
      clipStopAsked = true
      return
    }
    if (clipRecorder) {
      void stopPersonCapture()
      return
    }
    const blocked = personClipReason()
    if (blocked) {
      setPersonCaptureUI(false, '')
      overlay.setStatus(`✕ ${blocked}`)
      return
    }
    clipStarting = true
    clipStopAsked = false
    void (async () => {
      let started = false
      try {
        const { ClipRecorder } = await import('./capture/clip-recorder')
        const take = mintClipTake(clipClientId)
        clipClientId = take?.clientId ?? clipClientId
        const recorder = new ClipRecorder(provider, { takeId: take?.takeId ?? null, clientId: take?.clientId ?? null, engine: clipEngine })
        recorder.onStatus = (status) => {
          if (status.state === 'starting') {
            overlay.setStatus(status.message)
          } else if (status.state === 'recording') {
            setPersonCaptureUI(true, `${Math.round((status.elapsedMs ?? 0) / 1000)}s`)
          } else if (status.state === 'error') {
            setPersonCaptureUI(false, '')
            overlay.setStatus(status.message)
          }
        }
        // Assigned before the await, so a stop tap can reach it, and the stop finds the take with it.
        clipTake = take
        clipRecorder = recorder
        started = await recorder.start()
      } catch (err) {
        console.error('[clip] start failed', err)
      } finally {
        if (!started) clipRecorder = null
        clipStarting = false
        if (!started) clipTake = null
      }
      if (!started) return
      if (clipStopAsked) {
        await stopPersonCapture()
        return
      }
      overlay.setStatus('Recording a person\n• Keep the phone upright, move gently')
    })()
  }

  // ── Keyframe streaming — pose-tagged frames to the server during the scan ──
  const kfStreamer = keyframes
  /** More during the walk (A14), built further down once everything its rows reach is wired. */
  let walkMore: WalkMore | null = null
  /** The Sending sheet, while it is open, follows the stream's count. */
  const streamListeners = new Set<() => void>()
  // Sending camera frames needs this device's yes, and nothing else in the scanner does (src/capture/keyframe-consent.ts).
  // A scan streams by default only once it has been given. It also owns the panel's "Camera frames" row.
  const cameraFrames = mountKeyframeFrames({
    streamer: kfStreamer,
    footer: document.getElementById('panel-footer'),
    readOnly: readOnlyScanner,
    finalizePayload: () => ({
      glbFilename: currentSessionGlbFilename,
      pointCount: pointCloud.count,
      detectionCount: store.currentRunDetections().size,
      poseCount: poseHistory.length,
      qualitySummary: currentQualitySummary(),
    }),
    canStreamNow: () => !document.getElementById('start-screen'),
  })
  kfStreamer.onStatus = (s) => {
    cameraFrames.onStatus(s)
    // The camera's Sending pill and the coach's line 7 follow it (src/capture/coach.ts).
    sendingWatch.observe(s, performance.now())
    const refused = startRefusedNotice(s)
    if (refused) overlay.setStatus(refused, 'sticky')
    if (s.active) keyframeCountClosed = false
    if (!keyframeCountClosed) latestKeyframeCount = s.sent
    // More's Photos for 3D switch (#stream-btn) and the count beside it, which the headset panel reads, and the Sending sheet.
    walkMore?.refresh()
    const countEl = document.getElementById('stream-count')
    if (countEl) countEl.textContent = s.active ? `${s.sent}` : ''
    for (const listener of [...streamListeners]) listener()
  }

  // The server session is the only id that names a real keyframe directory, so
  // the store adopts it the moment one is opened; everything exported from here
  // on records that id rather than a local one.
  //
  // `null` (the session closed) is deliberately a no-op: the captures already
  // in the store came from that session, and its directory still holds their
  // keyframes, so reverting to a local id would strand the association. See
  // KeyframeStreamer.onSessionId.
  kfStreamer.onSessionId = (sessionId) => {
    if (sessionId) {
      cameraFrames.noteSession(sessionId)
      void store.adoptServerSession(sessionId).then((adopted) => {
        // A refused adoption leaves the store on its old id, so the count and the session stay as they were.
        if (!adopted) return
        // The scan so far now belongs to this session. The count only rises here, to what
        // the session holds, so it never drops below the captures already taken.
        captureCount = Math.max(captureCount, highestCaptureIndex(store.captures.values(), store.sessionId))
        captureCountSession = store.sessionId
      }, (err: unknown) => {
        // The store has already taken the server id, so the scan carries on under it. The
        // failure is logged, and nothing else waits on the adoption.
        console.error('[main] could not finish adopting the server session; the scan carries on under it:', err)
      })
      // A fresh session has produced no GLB of its own yet. Clearing this
      // here — rather than leaving the previous session's value in place —
      // is what stops a later stream-toggle-off or pagehide on THIS session
      // from misattributing a scan it had nothing to do with.
      currentSessionGlbFilename = undefined
    }
  }

  // A tap during a start or stop is ignored until that settles. `active` reads false while
  // a stop is still closing the session, so on its own it let a tap open a second session.
  // The busy flag covers this toggle's own transitions. isTransitioning covers the ones
  // started elsewhere (export rotate, scan reset) too. The button's disabled state is not
  // touched here: disableCaptureControls() owns it when AR fails.
  let streamToggleBusy = false
  const settleStreamToggle = () => {
    streamToggleBusy = false
  }
  /** Photos for 3D (More's switch, `#stream-btn`, which the headset panel presses too): starts or stops sending. */
  function toggleStream(): void {
    if (streamToggleBusy || kfStreamer.isTransitioning) return
    streamToggleBusy = true
    // settleStreamToggle() clears the flag once a transition is running. Until one is,
    // nothing else does, so a throw on the way in (from currentQualitySummary(), say)
    // must clear it here, or every later tap is ignored.
    let transitionStarted = false
    try {
      if (kfStreamer.active) {
        void kfStreamer.stop({
          glbFilename: currentSessionGlbFilename,
          pointCount: pointCloud.count,
          detectionCount: store.currentRunDetections().size,
          poseCount: poseHistory.length,
          qualitySummary: currentQualitySummary(),
        }).finally(settleStreamToggle)
        transitionStarted = true
      } else {
        // A tap that would start sending asks first when this device has not agreed. A tap that stops never does.
        // More's line and the camera's Sending pill say it has started.
        cameraFrames.requestStart(() => kfStreamer.start())
          .catch((e) => {
            const failed = startFailedNotice(e)
            if (failed) overlay.setStatus(failed)
            console.warn('[keyframes]', e)
          })
          .finally(settleStreamToggle)
        transitionStarted = true
      }
    } finally {
      if (!transitionStarted) settleStreamToggle()
    }
  }

  // ── 4b. Onboarding overlay ───────────────────────────────────────────────────
  // Wired at the top of main() by wireOnboarding(), with the help button and the shell sign-in return,
  // so that a page which returns before this point still has them (F-14).


  // Best-effort teardown when the tab goes away. pagehide is the only
  // teardown event that fires reliably on iOS Safari (beforeunload does not) —
  // stop streams and the AR session and finalize the keyframe session,
  // fire-and-forget (src/capture/scan-teardown.ts).
  //
  // The broadcaster is only constructed further down (after the AR provider has
  // started), so it is reached through this nullable ref rather than the `const`
  // binding: the handler is armed here, but a pagehide during onboarding or while
  // the camera permission prompt is up would otherwise hit the const's temporal
  // dead zone and abort the whole teardown — losing the keyframe-session finalize.
  let rtc: RtcBroadcaster | null = null

  // Finish, on the camera's well (A10): the way back to Home once a scan runs, which the native shells otherwise
  // lack (no reload, no back). It opens the Finish sheet (A15, ticket 0009), whose Save room saves the scan the way a
  // re-anchor ends one (src/ar/reanchor-host.ts: it waits briefly for a photo still being identified, uploads, and keeps
  // it on the phone while offline), finalizes a running keyframe stream, stops the AR session and goes back to Home. The
  // next scan starts empty (SCAN_ENDED_AT_KEY); this one stays in the history.
  const endScanBtn = document.getElementById('stop-scan-btn') as HTMLButtonElement

  /** What this scan holds now, for the question Stop asks and the card after it. */
  function scanTally(): ScanTally {
    const photos = [...store.captures.values()].filter((record) => record.arRunId !== undefined && record.arRunId === store.arRunId).length
    return { photos, objects: store.currentRunDetections().size, frames: latestKeyframeCount, waiting: keyframes?.waiting ?? 0, unread }
  }

  /**
   * With Room on, where the native session can (NativeARProvider.canCaptureRoom), RoomPlan takes the room on this scan's own
   * session before the save, which sends it with the scan. A photo still being taken or read first gets the time the save
   * gives it, since it needs the session. The session ends with the room capture, however that ends: AR has stopped under the
   * scan, as after a failure, so a scan kept open after a failed save says so and takes nothing more. With Room off, or where
   * it is not offered, nothing here runs.
   */
  async function captureRoomForScan(): Promise<void> {
    if (!roomModelWanted() || !(provider instanceof NativeARProvider) || !provider.canCaptureRoom()) return
    const until = Date.now() + END_SCAN_CAPTURE_WAIT_MS
    while ((captureInFlight || unread > 0) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100))
    overlay.setStatus('Capturing the room with RoomPlan…', 'sticky')
    const room = await provider.captureRoom()
    if (room.outcome !== 'unavailable') {
      arStopped = true
      autoCapture.paused = true
      // The Person button's title, and the line a tap on it writes, now say that AR stopped, as after a failure.
      if (!clipRecorder) setPersonCaptureUI(false, '')
    }
    if (room.outcome === 'kept') {
      roomForUpload = room.room
      console.info(`[room] RoomPlan took the room: ${roomPlanSurfaceCount(room.room)} surfaces, frame ${room.room.frame}, ${room.dropped} left out`)
    } else {
      console.warn(`[room] no room goes with this scan: ${room.outcome}${'reason' in room ? ` (${room.reason})` : ''}`)
    }
    const told = room.outcome === 'kept' || room.outcome === 'cancelled' ? 'Saving the scan…' : 'RoomPlan did not keep the room. Saving the scan…'
    overlay.setStatus(told, 'sticky')
  }

  // Set once AR has stopped under the scan (onSessionFailed, below): there is nothing more to capture, and Finish's Keep
  // scanning leaves auto-capture paused.
  let arStopped = false
  const AR_STOPPED_TEXT = 'AR stopped. Tap Stop to save the scan.'
  /** The Finish sheet (A15, then A17 while it saves) while it is up. */
  let finishSheet: FinishSheet | null = null
  /** The bytes of Finish's own upload as they go, for the sheet's bar: exportScan hands it to the outbox. */
  let finishUploadProgress: UploadProgress | undefined
  /** Set while Wait, then save waits for the photos being read. Save now clears it. */
  let waitingForPhotos = false
  /** Whether Auto photos was on when Save room was tapped: Keep the scan open turns it back on. Null when no save ran. */
  let autoBeforeSave: boolean | null = null
  /** A17b: after this long a save offers Go to Home. */
  const STILL_SENDING_MS = 20_000

  /**
   * Finish (A15): one sheet over the running camera with the room's picture, what the walk found, its name and its
   * place. AR, the coach and the photos keep running under it, so Keep scanning loses nothing.
   */
  async function stopScan(): Promise<void> {
    if (endingScan || finishSheet?.open) return
    autoCapture.paused = true
    const detections = walkDetections()
    const quality = currentQualitySummary()
    const server = appHasNoServer() ? null : walkServerName()
    // The capability report is read once per server and kept (src/shared/server-capabilities.ts): Home has read it.
    const builds = server === null ? 'unknown' : await Promise.race([
      serverBuilds3d().catch(() => 'unknown' as const),
      new Promise<'unknown'>((resolve) => setTimeout(() => resolve('unknown'), 400)),
    ])
    if (endingScan || finishSheet?.open) return
    let place = selectedProject
    const sheet = openFinishSheet(document, {
      ready: verdictShown === 'ready',
      things: detections.size,
      walkMs: walkStartedAt === null ? 0 : performance.now() - walkStartedAt,
      driftEvents: quality.driftEvents,
      lowLightFrames: quality.lowLightFrames,
      kind: walkKind,
      labels: [...detections.values()].map((det) => det.label),
      roomName: walkRoomName,
      place: place?.name ?? null,
      linedUpWith: sessionCalibration && place ? place.name : null,
      server,
      photosSent: latestKeyframeCount,
      canBuild: builds === 'yes',
      readOnly: readOnlyScanner,
      // What the LiDAR layer kept, said where the person decides to save it: it goes into the 3D model, and so wherever that goes.
      lidarLine: readOnlyScanner ? null : lidarStopLine(lidarCloud.count, server === null ? 'phone' : 'server'),
    }, {
      drawHero: (into) => {
        into.append(fpFootprint(document, walkFootprintRoom(), { preset: 'hero', directionTrusted: !use8thWall }))
      },
      from: () => cameraHud?.panel.getBoundingClientRect() ?? null,
      unread: () => (readOnlyScanner ? 0 : unread),
      empty: () => !hasUnsavedData() && !captureInFlight,
      subscribe: (listener) => {
        const timer = setInterval(listener, 500)
        return () => clearInterval(timer)
      },
      changePlace: async () => {
        const picked = (await homeScreen?.pickPlace(place)) ?? null
        if (!picked) return null
        place = picked
        return picked.name
      },
      save: (answer) => {
        // Save now while Wait, then save waits: the save goes on without the photos still being read.
        if (waitingForPhotos) {
          if (!answer.wait) waitingForPhotos = false
          return
        }
        void saveWalk(sheet, answer, () => place, (next) => { place = next })
      },
      discard: () => { void askDiscard() },
      stop: () => { void endWalk() },
      closed: () => {
        if (finishSheet === sheet) finishSheet = null
        // Keep scanning: the walk goes on. With AR stopped there is nothing to capture, so auto-capture stays paused.
        if (!endingScan) autoCapture.paused = arStopped
      },
    })
    finishSheet = sheet
  }
  endScanBtn.addEventListener('click', () => void stopScan())

  /**
   * Save room (A15 to A17): the walk is named and filed in its place, then saved and sent as Finish always saved it
   * (src/ar/reanchor-host.ts): the export, the outbox's upload, or the model kept on the phone with no Scan server.
   */
  async function saveWalk(sheet: FinishSheet, answer: FinishAnswer, placeOf: () => Project | null, setPlace: (place: Project) => void): Promise<void> {
    if (endingScan) return
    endingScan = true
    addThing.disarm()
    // A thing removed with its Undo still showing is removed now, so the save leaves it out.
    await settleRemovals()
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    autoBeforeSave ??= autoCapture.enabled
    if (autoCapture.enabled) autoCapture.disable()
    endScanBtn.disabled = true
    if (answer.wait) {
      waitingForPhotos = true
      while (waitingForPhotos && unread > 0) await new Promise((resolve) => setTimeout(resolve, 250))
      waitingForPhotos = false
    }
    const name = answer.name
    const server = appHasNoServer() ? null : walkServerName()
    sheet.saving(name, server)
    // Back while the save runs leaves the sheet up: the save is under way, and Go to Home is offered after 20 s.
    sheet.onLeave(() => {})
    const place = await placeForSave(placeOf(), setPlace)
    const areaId = await roomForSave(place, name, setPlace)
    await fileWalk(place, areaId, name)
    // With Room on, RoomPlan takes the room first, and the save carries it.
    await captureRoomForScan()
    // What the saved scan holds is what there is as it is exported: photos identified after that are not in it.
    const exported = scanTally()
    const ended: WalkEnd = { sheet, name, server, exported, placeOf, setPlace, closing: null }
    const outcome = await sendWalk(sheet, () => { void leaveSending(ended) })
    await showOutcome(ended, outcome)
  }

  /** What a save needs once it has ended: the sheet, the room's name, the server and the walk's end once it began. */
  interface WalkEnd {
    sheet: FinishSheet
    name: string
    server: string | null
    exported: ScanTally
    placeOf: () => Project | null
    setPlace: (place: Project) => void
    /** The walk's teardown, once started: the stream finalized, AR stopped. */
    closing: Promise<void> | null
  }

  /** The place a save goes into: the one shown or picked, or Home, made now on a first save (decision 2). */
  async function placeForSave(place: Project | null, setPlace: (place: Project) => void): Promise<Project | null> {
    if (place || appHasNoServer()) return place
    // Offline, Home can't be made: the scan saves with no place and Home lists it under Not in a place.
    const home = (await homeScreen?.createHome()) ?? null
    if (home) setPlace(home)
    return home
  }

  /**
   * The room a name saves into (ADR 0001: a room is an area of the place): the place's room of that name, or one added
   * now. Null for none: an Object walk, no name, no place, or a place that couldn't be written.
   */
  async function roomForSave(place: Project | null, name: string, setPlace: (place: Project) => void): Promise<string | null> {
    if (!place || walkKind === 'object' || !name) return null
    const known = roomNamed((place.areas ?? []).filter((area) => area.kind !== 'site'), name)
    if (known) return known.areaId
    const added = (await homeScreen?.addRoom(place, name)) ?? null
    if (!added) return null
    setPlace(added.place)
    return added.areaId
  }

  /** The walk's scan entry names its place and room before the export reads it, so the scan is sent with them. */
  async function fileWalk(place: Project | null, areaId: string | null, name: string): Promise<void> {
    const entry = await ensureSessionScanEntry()
    const projectId = place?.projectId ?? null
    const moved = (entry.projectId ?? null) !== projectId
    // Lined up with one place's marks and saved into another: it saves as not lined up, as an uncalibrated walk does.
    if (moved && (sessionCalibration || entry.calibration)) {
      sessionCalibration = undefined
      entry.calibration = undefined
      scanFrameEpochs.forgetCalibration()
      // A save that keeps nothing leaves the walk open: what the calibration drew goes with it. The scan is the same one,
      // in the frame it was, so its floor grid stays.
      dropCalibrationDrawings({ floor: false })
    }
    entry.projectId = projectId
    if (walkKind === 'object') {
      // A thing's name is the scan's name, not a room.
      if (moved) entry.areaId = null
      if (name) entry.name = name
    } else {
      entry.areaId = areaId
    }
    await projectStore.updateScan(entry).catch((error: unknown) => console.warn('[finish] the scan entry keeps what it had:', error))
    // Home opens on the place the scan went into.
    if (place) rememberPlaceSelection(place.projectId)
  }

  /** The save itself, with its bytes on the bar, and Go to Home once it has been sending for 20 s (A17b). */
  async function sendWalk(sheet: FinishSheet, goHome: () => void): Promise<FinishOutcome> {
    let sending = false
    let slow = false
    const offer = (): void => {
      sheet.slow(goHome)
      sheet.onLeave(goHome)
    }
    // Only once the upload has begun is the scan in the outbox, which goes on sending it after the page reloads.
    finishUploadProgress = (sent, total) => {
      sheet.progress(sent, total)
      if (sending) return
      sending = true
      if (slow) offer()
    }
    const timer = setTimeout(() => {
      slow = true
      if (sending) offer()
    }, STILL_SENDING_MS)
    try {
      return await scanHost.finishScan(END_SCAN_CAPTURE_WAIT_MS)
    } finally {
      clearTimeout(timer)
      finishUploadProgress = undefined
    }
  }

  /** The card a save leaves on Home, and the toast for a scan the server has (A17c). */
  function rememberSave(end: WalkEnd, where: SavedScan['where']): void {
    const filed = where === 'kept'
      ? { model: keptModelName }
      : { projectId: sessionScanEntry?.projectId ?? null, ...(where === 'uploaded' ? { filename: lastUploadedFilename } : {}) }
    rememberSavedScan({
      ...end.exported,
      frames: latestKeyframeCount,
      waiting: keyframes?.waiting ?? 0,
      where,
      ...filed,
      ...(where === 'queued' && savedScanNeedsSignIn ? { signIn: true } : {}),
      ...(end.name ? { room: end.name } : {}),
    })
  }

  /** The walk ends once its scan is kept: the stream is finalized, AR stops and the next scan starts empty. Once. */
  function closeWalk(end: WalkEnd | null): Promise<void> {
    if (end?.closing) return end.closing
    const closing = (async () => {
      try { if (rtc?.isRunning) rtc.stop() } catch (e) { console.warn('[end scan] rtc', e) }
      try {
        if (kfStreamer.active) {
          // Bounded, so a server that does not answer cannot hold the screen: after 10 s the reload drops what is unsent.
          await Promise.race([
            kfStreamer.stop(leaveFinalizePayload()),
            new Promise((resolve) => setTimeout(resolve, 10_000)),
          ])
        }
      } catch (e) { console.warn('[end scan] keyframes', e) }
      try { provider.stop() } catch (e) { console.warn('[end scan] AR', e) }
      if (!readOnlyScanner) markScanEnded()
    })()
    if (end) end.closing = closing
    return closing
  }

  /** Back to Home once the walk has ended: `remember` runs again with the frames the stream's stop sent. */
  async function goHome(end: WalkEnd | null, remember?: () => void): Promise<void> {
    await closeWalk(end)
    remember?.()
    await dropWalkBack()
    window.location.reload()
  }

  /** Go to Home while the scan is still sending (A17b): the outbox sends it after the reload. */
  async function leaveSending(end: WalkEnd): Promise<void> {
    const remember = (): void => rememberSave(end, 'queued')
    remember()
    await goHome(end, remember)
  }

  /** A read-only tab's Stop: it has no scan of its own to save. */
  async function endWalk(): Promise<void> {
    if (endingScan) return
    endingScan = true
    finishSheet?.close()
    await goHome(null)
  }

  /** This walk's scan in the outbox, as Finish's save left it: its newest row that no autosave wrote. */
  async function walkOutboxRow(): Promise<ScanOutboxRecord | null> {
    const key = sessionScanEntry?.scanId
    if (!scanOutbox || !key) return null
    const rows = await scanOutbox.list().catch(() => [] as ScanOutboxRecord[])
    return rows.find((row) => row.scanKey === key && !row.autoSaved) ?? null
  }

  /** How the save ended, on the sheet (A17c to A17e), or Home for a scan the server has. */
  async function showOutcome(end: WalkEnd, outcome: FinishOutcome): Promise<void> {
    const { sheet, name } = end
    const server = end.server ?? ''
    if (outcome === 'uploaded') {
      const remember = (): void => rememberSave(end, 'uploaded')
      remember()
      await goHome(end, remember)
      return
    }
    if (outcome === 'empty') {
      await goHome(end)
      return
    }
    if (outcome === 'failed') {
      // Nothing was kept, so ending the walk would lose its 3D dots: Try again, or Keep the scan open.
      sheet.ended({
        kind: 'no-copy',
        server: end.server,
        tryAgain: () => {
          endingScan = false
          void saveWalk(sheet, { name, wait: false }, end.placeOf, end.setPlace)
        },
        keepOpen: () => {
          reopenWalk()
          sheet.close()
        },
      })
      return
    }
    // The scan is kept on this phone from here on, so the walk ends under the sheet.
    void closeWalk(end)
    if (outcome === 'kept') {
      const remember = (): void => rememberSave(end, 'kept')
      remember()
      sheet.ended({ kind: 'kept-model', name, open: () => { void goHome(end, remember) } })
      return
    }
    const row = await walkOutboxRow()
    if (outcome === 'queued' && !(row && rowRefused(row))) {
      const remember = (): void => rememberSave(end, 'queued')
      remember()
      sheet.ended({ kind: 'offline', name, server, signIn: savedScanNeedsSignIn, open: () => { void goHome(end, remember) } })
      return
    }
    if (outcome === 'queued') rememberSave(end, 'queued')
    showRefused(end, row)
  }

  /** A17e: the server answered and didn't take the scan, which is kept on this phone until it's sent or deleted. */
  function showRefused(end: WalkEnd, row: ScanOutboxRecord | null): void {
    const { sheet } = end
    sheet.onLeave(() => { void goHome(end) })
    sheet.ended({
      kind: 'refused',
      server: end.server ?? '',
      tooBig: row !== null && rowTooLarge(row),
      details: row?.reason ?? null,
      tryAgain: row ? () => { void sendAgain(end, row) } : null,
      // A page can't open over a sheet (the sheet is in the top layer). The walk has ended, so the sheet goes, and Back
      // from the page goes to Home.
      scans: () => {
        sheet.close()
        openOutboxPage(SETTINGS_COPY.back, () => { void goHome(end) })
      },
    })
  }

  /** Try again on A17e: the outbox sends the kept scan now, and the sheet says how that went. */
  async function sendAgain(end: WalkEnd, row: ScanOutboxRecord): Promise<void> {
    const outbox = scanOutbox
    if (!outbox) return
    end.sheet.saving(end.name, end.server)
    end.sheet.onLeave(() => {})
    await outbox.retry(row.localId)
    // retry() starts the send; the pass it starts is the one flush() waits for.
    await outbox.flush('retry')
    const after = (await outbox.list().catch(() => [] as ScanOutboxRecord[])).find((candidate) => candidate.localId === row.localId) ?? null
    if (!after || after.state === 'synced') {
      const remember = (): void => rememberSave(end, 'uploaded')
      remember()
      await goHome(end, remember)
      return
    }
    if (rowRefused(after)) {
      showRefused(end, after)
      return
    }
    const remember = (): void => rememberSave(end, 'queued')
    remember()
    end.sheet.onLeave(() => { void goHome(end, remember) })
    end.sheet.ended({ kind: 'offline', name: end.name, server: end.server ?? '', signIn: after.reason === SIGN_IN_WAIT, open: () => { void goHome(end, remember) } })
  }

  /** Keep the scan open after a save that kept nothing: the walk goes on as it was. */
  function reopenWalk(): void {
    endingScan = false
    endScanBtn.disabled = false
    if (autoBeforeSave) autoCapture.enable()
    autoBeforeSave = null
    autoCapture.paused = arStopped
    // AR may have stopped while the scan was saving (onSessionFailed, below), which said nothing then: it says so now.
    if (arStopped) overlay.setStatus(AR_STOPPED_TEXT, 'sticky')
    queueAutoSave()
  }

  /** What the keyframe session's finalize says when the page goes: the stop below sends it, and the streamer keeps it beside the frames it keeps. */
  const leaveFinalizePayload = () => ({
    glbFilename: currentSessionGlbFilename,
    pointCount: pointCloud.count,
    detectionCount: store.currentRunDetections().size,
    poseCount: poseHistory.length,
    qualitySummary: currentQualitySummary(),
  })
  kfStreamer.leaveFinalize = leaveFinalizePayload

  // Each step is isolated: a teardown is best-effort, so one failing resource
  // must not skip the ones after it (finalizing the session matters most).
  armScanTeardown(window, [
    ['rtc', () => { if (rtc?.isRunning) rtc.stop() }],
    ['autoCapture', () => { if (autoCapture.enabled) autoCapture.disable() }],
    ['keyframes', () => {
      if (kfStreamer.active) void kfStreamer.stop(leaveFinalizePayload())
    }],
    // Last, as End scan stops it. In the shells ARKit and ARCore run in the app, and leaving by a link or a reload would
    // leave them running, with the camera.
    ['AR', () => provider.stop()],
  ], () => {
    // Shown again from the back/forward cache, with all of the above torn down: start again, as End scan does, and
    // without the leave guard asking about a scan that has already gone.
    endingScan = true
    window.location.reload()
  })

  // Confirmation guards when navigating away from an active scan session
  function hasUnsavedData(): boolean {
    return pointCloud.count > 0 || store.currentRunDetections().size > 0 || poseHistory.length > 0
  }

  window.addEventListener('beforeunload', (e) => {
    if (!endingScan && hasUnsavedData()) {
      e.preventDefault()
      e.returnValue = 'Leave scan? Unsaved progress will be lost.'
      return 'Leave scan? Unsaved progress will be lost.'
    }
  })

  // ── Things and More during the walk (A12 to A14) ──────────────────────────────
  /** The Scan server's name, as the coach says it (beta-red). */
  const walkServerName = (): string => (appHasNoServer() ? '' : serverName(new URL(apiUrl('/'), location.href).href))

  /**
   * Things removed while their Undo is on offer, each with the call that removes it for good. They are left out of the
   * sheet, the marks, the count and the footprint at once, and leave the store when the toast goes or the walk is saved.
   * Undo puts one back as it was.
   */
  const removing = new Map<string, () => void>()
  arOverlay.hidden = (key) => removing.has(key)
  const thingsListeners = new Set<() => void>()
  const thingsChanged = (): void => {
    for (const listener of [...thingsListeners]) listener()
  }
  store.subscribe(thingsChanged)

  /** The walk's things, less those being removed. */
  function walkDetections(): Map<string, StoredDetection> {
    const all = store.currentRunDetections()
    if (removing.size === 0) return all
    return new Map([...all].filter(([key]) => !removing.has(key)))
  }

  /** A13's toasts, above the footprint, or above the bottom over an open sheet. */
  function walkToast(message: string, icon: LucideName, undo?: () => void, gone?: (undone: boolean) => void): void {
    const sheetOpen = document.querySelector('.fp-sheet[open]:not(.is-closing)') !== null
    showToast(document, {
      message,
      kind: 'plain',
      icon,
      ...(undo ? { action: { label: WALK_COPY.undo, run: undo } } : {}),
      ...(!sheetOpen && cameraHud ? { above: cameraHud.panel } : {}),
      ...(gone ? { onDismiss: gone } : {}),
    })
  }

  function removeThing(key: string): void {
    const det = store.currentRunDetections().get(key)
    if (!det || removing.has(key)) return
    const finish = (): void => {
      if (!removing.delete(key)) return
      void store.removeDetection(key).finally(thingsChanged)
    }
    removing.set(key, finish)
    thingsChanged()
    walkToast(removedToast(det.label), 'trash-2', () => {
      removing.delete(key)
      thingsChanged()
    }, (undone) => {
      if (!undone) finish()
    })
  }

  /** Removals still waiting on their Undo, done now: the walk is about to be saved. */
  async function settleRemovals(): Promise<void> {
    const keys = [...removing.keys()]
    removing.clear()
    for (const key of keys) await store.removeDetection(key)
  }

  async function renameThing(key: string): Promise<void> {
    const det = store.currentRunDetections().get(key)
    if (!det) return
    const name = await askThingName(document, { value: thingTitle(det.label), action: WALK_COPY.save })
    if (name === null || name === thingTitle(det.label)) return
    await store.updateDetection(key, { label: name })
  }

  const confirmThing = (key: string): void => {
    void store.updateDetection(key, { confirmed: true })
  }

  const thingsDeps: ThingsSheetDeps = {
    groups: (only) => walkThingGroups(walkDetections(), LOW_CONFIDENCE, only),
    waiting: () => unread,
    offline: () => sendingWatch.state(performance.now(), navigator.onLine) === 'offline',
    server: walkServerName,
    subscribe: (listener) => {
      thingsListeners.add(listener)
      return () => { thingsListeners.delete(listener) }
    },
    addThing: () => { addThing.arm() },
    rename: (key) => { void renameThing(key) },
    confirm: confirmThing,
    remove: removeThing,
  }
  walkActions.things = () => { openThingsSheet(document, thingsDeps) }
  walkActions.bubble = (keys) => { openThingsSheet(document, thingsDeps, keys) }
  walkActions.thing = (key) => {
    const det = walkDetections().get(key)
    if (!det) return
    const lost = det.placement === 'fallback'
    const at = provider.getPose().position
    const metres = Math.hypot(det.worldPos.x - at.x, det.worldPos.y - at.y, det.worldPos.z - at.z)
    openThingCard(document, {
      label: det.label,
      confidence: det.confidence,
      unsure: thingIsUnsure(det, LOW_CONFIDENCE),
      lost,
      distance: lost || !Number.isFinite(metres) ? null : distanceText(metres),
    }, {
      rename: () => { void renameThing(key) },
      confirm: () => confirmThing(key),
      remove: () => removeThing(key),
    })
  }

  /** Pause photos (A14): no photo for naming or for 3D until it is turned off, and the camera says so. */
  function setPhotosPaused(on: boolean): void {
    photosPaused = on
    cameraHud?.setPhotosPaused(on)
  }

  walkMore = mountWalkMore(document, {
    server: walkServerName,
    sending: () => kfStreamer.active,
    setSending: (on) => {
      if (on === kfStreamer.active) return
      toggleStream()
      if (!on) walkToast(sendingStopped(walkServerName()), 'cloud-off')
    },
    paused: () => photosPaused,
    setPaused: setPhotosPaused,
    addThing: () => { addThing.arm() },
    captureOff: () => captureOffReason,
    personBlocked: personClipReason,
    personRecording: () => personRecordingLabel,
    person: togglePersonCapture,
    roomOffered: () => roomOffered,
    room: toggleRoomModel,
    checkOffered: () => reanchor.checkOffered,
    check: () => reanchor.startCheck(),
    tips: () => openHelp('scanner'),
    discard: () => { void askDiscard() },
  })
  walkActions.more = () => { walkMore?.open() }
  walkActions.sending = () => {
    openSendingSheet(document, {
      server: walkServerName,
      sent: () => latestKeyframeCount,
      stop: () => {
        if (kfStreamer.active) toggleStream()
        walkToast(sendingStopped(walkServerName()), 'cloud-off')
      },
      subscribe: (listener) => {
        streamListeners.add(listener)
        return () => { streamListeners.delete(listener) }
      },
    })
  }

  /** A14c2: Discard scan always asks, and the safe answer has the focus. */
  async function askDiscard(): Promise<void> {
    if (endingScan) return
    const discard = await confirmSheet(document, {
      title: WALK_COPY.discardTitle,
      body: discardBody(walkDetections().size, walkServerName()),
      action: WALK_COPY.discard,
      keep: WALK_COPY.keepScanning,
    })
    if (discard) await discardScan()
  }

  /**
   * Discard: the walk is deleted from this phone and the scan ends without saving, back to Home. Photos already sent
   * stay on the server, as A14c2 says, and so does a scan an autosave already sent, whose Place entry is kept with it.
   */
  async function discardScan(): Promise<void> {
    if (endingScan) return
    endingScan = true
    addThing.disarm()
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    if (autoCapture.enabled) autoCapture.disable()
    endScanBtn.disabled = true
    try { if (rtc?.isRunning) rtc.stop() } catch (e) { console.warn('[discard] rtc', e) }
    try {
      // Nothing more is sent: what is waiting goes unsent, as a withdrawal drops it.
      if (kfStreamer.active) await Promise.race([kfStreamer.abandon(leaveFinalizePayload()), new Promise((resolve) => setTimeout(resolve, 5_000))])
    } catch (e) { console.warn('[discard] keyframes', e) }
    const entry = sessionScanEntry
    const count = store.currentRunDetections().size
    removing.clear()
    // The walk's record and its photos leave this phone, so History does not list it as an empty scan.
    const erased = await store.deleteSession(store.sessionId).catch((error: unknown) => {
      console.warn('[discard] the record stays:', error)
      return false
    })
    if (!erased) await store.clear()
    if (entry && !entry.scanFilename) {
      await projectStore.deleteScan(entry.scanId).catch((error: unknown) => console.warn('[discard] the Place entry stays:', error))
    }
    resetScanner(count)
    try { provider.stop() } catch (e) { console.warn('[discard] AR', e) }
    if (!readOnlyScanner) markScanEnded()
    await dropWalkBack()
    window.location.reload()
  }

  /** A14c1: once the walk has begun, Back with no sheet open asks before it leaves. Pushed once, under every sheet. */
  let walkBackGuarded = false
  let walkBackLayer: LayerHandle | null = null
  function guardWalkBack(): void {
    if (walkBackGuarded || readOnlyScanner) return
    walkBackGuarded = true
    walkBackLayer = backStack().push({
      close: () => {},
      ask: async () => {
        if (endingScan) return true
        const answer = await askLeaveScan(document)
        // Save room opens the Finish sheet, where the room is named and saved.
        if (answer === 'save') void stopScan()
        else if (answer === 'discard') void askDiscard()
        return false
      },
    })
  }

  /**
   * The walk's Back entry comes off the history before the page reloads to Home. Left on, the reloaded page starts on it,
   * and Home's first Back is spent stepping off it.
   */
  async function dropWalkBack(): Promise<void> {
    const layer = walkBackLayer
    walkBackLayer = null
    if (!layer?.open) return
    await new Promise<void>((resolve) => {
      const done = (): void => {
        window.removeEventListener('popstate', done)
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, 500)
      window.addEventListener('popstate', done)
      layer.dismiss()
    })
  }

  /** What the camera spec holds the walk at (`holdCamera` below); null everywhere else. */
  let cameraHeld: { lighting?: LightingLevel, verdict?: ScanReviewStatus } | null = null

  // Test hooks for the browser specs (tests/ar-scan.spec.ts). Installed in a dev build, which is what the
  // specs run against, and under ?mock=, and nowhere else: a production page and a shell bundle do not
  // carry a way to write into the live scan from the console (F-06, FN-016).
  if (testHooksAllowed(import.meta.env.DEV, searchParams) && typeof (window as any).__playwright_hooks === 'undefined') {
    (window as any).__playwright_hooks = {
      simulateScanData: () => {
        poseHistory.push({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
      },
      clearScanData: () => {
        poseHistory.length = 0
      },
      // tests/mock-footprint-camera.spec.ts: the camera in states the mock engine can't reach (a dark room, Ready), and
      // things placed in front of it without a capture.
      holdCamera: (held: { lighting?: LightingLevel, verdict?: ScanReviewStatus } | null) => {
        cameraHeld = held
      },
      // tests/mock-reanchor.spec.ts: whether the scan counts a frame shift and is marked for it, which the camera says
      // only once, in a coach line that anything above it in the design's order holds back.
      qualitySummary: () => currentQualitySummary(),
      // The side panel's tabs and the History drawer have no button during a walk on the phone since the rail went (wave
      // 29's 0008), until the Finish sheet and the Room page (0009, 0011). The specs that test them open them here.
      openPanel: (tab: 'objects' | 'save' | 'settings') => panel.setOpen(true, tab),
      openHistory: () => {
        void initDrawerGeoMap(geoTracker.snapshot())
        return history.open()
      },
      placeThings: (things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, fallback?: boolean }>) => {
        const at = Date.now()
        return store.upsert(new Map(things.map((thing, i): [string, WorldDetection] => [`${thing.label}:${i}`, {
          label: thing.label,
          bbox: [0.4, 0.4, 0.6, 0.6],
          confidence: thing.confidence ?? 0.9,
          description: thing.label,
          detectionId: `test-${i}`,
          observations: [],
          lastSeenAt: at,
          worldPos: { x: thing.x, y: thing.y, z: thing.z },
          worldRot: { x: 0, y: 0, z: 0, w: 1 },
          captureTimestamp: at + i,
          ...(thing.fallback ? { placement: 'fallback' as const } : {}),
        }])), new Map())
      },
    }
  }

  // ── 5. Start AR — the section-0 gesture gate resolves when the user taps ─────
  // The listener lives at the top of main() (see there for why); all that is
  // left here is to prompt, if they haven't already tapped, and wait.
  if (!startPressed) overlay.setStatus('Press Start AR to begin')
  await startArPressed

  overlay.setStatus('Starting AR…')
  // Registered BEFORE start(), because start() is what arms the timer that
  // produces the verdict. Optional on the interface: only 8th Wall has the
  // signal (a WebXR runtime with no backing AR service rejects requestSession()
  // instead, which the catch below classifies).
  provider.onPreflightVerdict?.((verdict) => applyPreflightVerdict(verdict, overlay))
  // ARKit can stop the session under a running scan (NativeARProvider.onSessionFailed): no more poses are coming, and the provider
  // has stopped. The person is told why, and the scan ends as Stop ends it, saved first. Before the first pose there is no scan to
  // end, and the verdict above has said why.
  if (provider instanceof NativeARProvider) {
    provider.onSessionFailed((failure) => {
      if (failure.beforeFirstPose) return
      arStopped = true
      autoCapture.paused = true
      // The Person button's title, and the line a tap on it writes, now say that AR stopped (src/capture/clip-camera.ts).
      if (!clipRecorder) setPersonCaptureUI(false, '')
      // A scan already ending goes on ending, on the Finish sheet. If it stays open ("Keep the scan open"), it says then
      // that AR stopped (reopenWalk).
      if (endingScan) return
      overlay.setStatus(AR_STOPPED_TEXT, 'sticky')
      // The Finish sheet is up: its Save room ends the scan. Keep scanning goes back to this status line.
      if (finishSheet?.open) return
      void askSheet({
        title: 'AR stopped',
        lines: [`The phone stopped tracking the room: ${failure.message}`, 'The scan so far is saved when it ends. Start a new scan to go on.'],
        confirm: 'Save and end',
        cancel: 'Not now',
      }).then((end) => {
        if (end) void stopScan()
      })
    })
  }
  // Also before start(): the log must hear every discontinuity from the first frame on.
  scanFrameEpochs.attach(provider)
  reanchor.attach(provider)
  try {
    await provider.start(canvas)
  } catch (e) {
    console.error('[main] AR provider start failed:', e)
    // Report what actually failed. This used to blame camera permission for
    // *every* start() rejection, which sent users to check settings that were
    // already correct — a `window.THREE does not exist` regression in the 8th
    // Wall provider was reported for weeks as "Camera access denied", and the
    // real error was only visible in the console. A permission claim has to be
    // backed by a permission error (ADR 0005 rule 3, applied to failure copy).
    // Echoing `message` handed the reader the runtime's own sentence — "The
    // specified session configuration is not supported" — which names no
    // consequence and no next step. The raw string stays in the console.error
    // above, where it is still the thing worth reporting a bug with.
    //
    // The classification lives in startFailureVerdict() (src/ar/preflight.ts)
    // so it is testable, and so the NotSupportedError case — a device whose AR
    // API is present with no service behind it, which no amount of retrying or
    // permission-checking will fix — gets its own sentence instead of the
    // generic one it used to share.
    const verdict = startFailureVerdict(e, { appShell: isNativeShell() })
    // The start screen is still standing on this path, and it is what the
    // reader is looking at: #permission-error-banner lives inside #ar-overlay
    // (z-index 10), which paints *under* #start-screen (z-index 20). So say it
    // on the start screen — on the button that was tapped, and in #ar-help,
    // the line already reserved there for "why AR isn't happening" — right
    // beside the cards the verdict's next step describes. It describes them
    // rather than naming them, because renderCaptureChoice() writes those
    // labels per subject and preflight.ts has no subject. The banner is still
    // written for the case where the start screen is already gone.
    setStartButtonState('unavailable', verdict.headline)
    const arHelp = document.getElementById('ar-help')
    if (arHelp) {
      arHelp.textContent = verdict.detail
      arHelp.hidden = false
    }
    showPermissionBanner(verdict.detail, verdict.headline)
    // Caught live 2026-08-26 on an XREAL companion device: navigator.xr
    // reported immersive-ar supported, but requestSession() rejected with
    // "The specified session configuration is not supported" because the
    // device has no ARCore installed — isSessionSupported() answers whether
    // the API exists, not whether a backing AR service does. The banner above
    // was already correct and visible, but capture-btn/stream-btn/
    // auto-capture-btn/person-capture-btn are wired in section 4, before this
    // catch can run, and stayed fully interactive. Tapping "Stream keyframes"
    // called kfStreamer.start(), which opens a real server session and flips
    // the status to "Streaming keyframes — walk the room" — a confident,
    // active-looking UI backed by a scanner.start() that section 6 below never
    // reaches, so the session sits open forever with keyframeCount: 0. No
    // frame will ever arrive to correct that status text.
    disableCaptureControls('AR did not start — live capture is unavailable')
    overlay.setStatus(verdict.headline)
    // Home says why, as before; the camera that waited over it goes (A32 is ticket 0016).
    cameraHud?.hide()
    settleFirstWalk(false)
    return
  }
  // A native session that could not start has handed the scan to the web runtime, which leaves the camera to a person clip.
  if (!clipRecorder) setPersonCaptureUI(false, '')
  // This page's SLAM frame begins here. Everything the store saves from now on carries this run's id, and
  // what it held before (a resumed session, a loaded one) is another run's: stored, not shown, not exported.
  store.startArRun()
  followRoomScene()
  // Only now is the start screen no longer the user's way out: AR is running,
  // so the live camera behind it is the thing to look at. A spec asserts this
  // (tests/mock-ftue.spec.ts expects #start-screen gone once scanning begins).
  document.getElementById('start-screen')?.remove()
  settleFirstWalk(true)
  // The camera's walk begins: the Recording timer starts now and the coach takes over from the loading line (A09).
  walkStartedAt = performance.now()
  cameraHud?.show()
  guardWalkBack()
  // At once, not on the scanner's first tick 750 ms on: until then the loading stage would still cover the live camera
  // and take its taps (a calibration's first tap among them).
  updateCamera(qualityMonitor.tick(provider, pointCloud))
  // The marks follow the camera on every runtime from here on. The 8th Wall pipeline used to be their only
  // clock, so a WebXR or native session never showed one (F-13). The overlay leaves a frame to that
  // pipeline when it has just drawn it, and draws it itself otherwise (src/ui/frame-loop.ts). The footprint
  // is fed from the same loop, each frame, as 0006's tiles want it.
  startFrameLoop(() => {
    arOverlay.frame()
    observeFootprint()
  })
  // AR is live, so keep the screen up. Without this an unattended capture —
  // the gimbal-driven dome scan is the whole reason this exists — dies at the
  // phone's screen timeout: Chrome backgrounds, visibilityState flips to
  // 'hidden', and KeyframeStreamer._tick() bails, leaving the session open and
  // the HUD still claiming it is streaming. Measured: 0 frames across 10
  // converged gimbal positions.
  void screenWakeLock.start()
  // ── 6. Continuous SLAM point-cloud accumulation ──────────────────────────────
  // Started BEFORE calibration, not after. The calibration flow's
  // environment-scan step gates anchor placement on a settled ground-plane
  // estimate, and that estimate is derived from the points this loop feeds into
  // PointCloud — the only caller of pointCloud.add() in the app. With the
  // scanner starting afterwards, groundEstimate() was null for the whole of
  // calibration and the gate could never fire. Sweeping the floor during the
  // readiness step is real scanning, in the same AR session frame, so the
  // points it collects belong in the scan anyway.
  scanner.start(provider, (frame) => {
    // Only record geometry while the runtime says its own tracking is good.
    //
    // This used to be unconditional, while the pose history one line below was
    // already gated — so a session that degraded to LIMITED stopped recording
    // poses but kept pouring points into the cloud from a frame that had
    // drifted. Measured on one gimbal dome of a single room: 80.7% of points
    // within 3m of the median centre, yet a total extent of 60.9 x 39.0 x 48.7m.
    // The debris is what sets the bounding box, so every downstream metric fit
    // inherits a scale that is wrong by an order of magnitude.
    //
    // `provider.isTracking()` cannot express this (it latches on first pose);
    // `trackingStatus()` is the runtime's own live signal. Fails open, so a
    // runtime that reports UNKNOWN (WebXR does, until its first frame) is unaffected.
    const trackingUsable = trackingIsUsable(provider.trackingStatus())
    // Each point goes in under the epoch it was read in, so a point from before a frame
    // shift and one from after it are never taken for one frame's geometry.
    // Nothing is recorded while the choice about the scan's frame is open (src/ar/reanchor-flow.ts).
    const held = reanchor.recordingHeld
    const inserted = trackingUsable && !held ? pointCloud.add(frame.points, frame.epoch) : []
    const added = inserted.length
    // The footprint's surface points are the ones the cloud took, over the floor the cloud has found (0006).
    footprintFloor = footprintFloorY(pointCloud.groundEstimate())
    if (added > 0) footprintTiles.addPoints(inserted, footprintFloor)
    // The LiDAR layer's batches since the last tick (src/ar/native.ts), under the same two rules as the points above: nothing is
    // kept while tracking is not usable or the scan's frame is in question. They are taken out of the provider whether or not
    // they are kept, so none waits long enough to be from a pose that is gone. With the layer off there are none.
    if (provider instanceof NativeARProvider) {
      for (const lidar of provider.lidarPoints()) {
        if (trackingUsable && !held) lidarCloud.add(lidar.batch, lidar.epoch)
      }
    }
    // A console warning is invisible to someone walking their kitchen. The coach says it on this same tick:
    // The phone lost its place, once the loss has lasted (src/capture/coach.ts).
    if (recordingPaused !== !trackingUsable) {
      recordingPaused = !trackingUsable
      console.warn(recordingPaused
        ? `[scan] tracking degraded (${provider.trackingStatus()}) — not recording points until it recovers`
        : '[scan] tracking recovered — recording points again')
    }
    if (provider.isTracking() && poseIsFinite(frame.pose) && !held) poseHistory.push(frame.pose)
    geoSession.onFrame(frame.pose, trackingUsable && !held)

    // Live geometry is available only when the experimental flag is enabled.
    rtc?.sendPoints(inserted)
    rtc?.sendJson({
      t: 'pose',
      p: [frame.pose.position.x, frame.pose.position.y, frame.pose.position.z],
      q: [frame.pose.rotation.x, frame.pose.rotation.y, frame.pose.rotation.z, frame.pose.rotation.w],
    })

    if (added > 0) {
      // First points arriving means SLAM has locked — update status once
      if (pointCloud.count === added) {
        // Just "Tracking". #status-row is ~211px on a 375px viewport, which
        // fits about 25 characters — "Tracking — tap to capture" wrapped to a
        // second line with "capture" dangling under the SPARSE chip. The
        // instruction was redundant anyway: the capture button is on screen,
        // 78px across, directly below this panel.
        // With the LiDAR layer on and the scanner's depth running, it says so here, beside the first status the person reads.
        overlay.setStatus(provider instanceof NativeARProvider && provider.lidarActive() ? LIDAR_TRACKING_STATUS : 'Tracking')
      }
    }
    // One-time notice when the voxel grid starts dropping points to cap memory
    if (!decimationNoticeShown && pointCloud.decimations > 0) {
      decimationNoticeShown = true
      overlay.setStatus('⚠ Point cloud thinned\n• To save memory')
    }
    updatePoseReadout(frame.pose, provider.isTracking())

    // The camera on every scanner tick: the coach's line, the timer, the pills, Things and Finish.
    //
    // The tracking-lost and moving-too-fast sentences used to be written to
    // #status-text from right here, on every one of these 750 ms ticks, which
    // erased whatever the capture path had just reported. They are motion
    // state, not events, so the coach says them (src/capture/coach.ts).
    const snap = qualityMonitor.tick(provider, pointCloud)
    if (provider.sceneGraph) footprintTiles.setWalls(wallsOf(provider.sceneGraph.snapshot().planes))
    updateCamera(snap)

    // Sample how much light the camera is getting, on a live frame rather than
    // a captured one. This is the whole fix for the 19:40 dark-room session:
    // qualityMonitor.analyseFrame() only ever runs on a CAPTURED frame, and in
    // a room too dark to track, tracking never acquires, so nothing is captured
    // and luminance is never measured — the one number that explained the black
    // screen was the one nothing computed. The result lands in _lastLighting
    // and is read by the NEXT tick's snapshot; nothing here awaits it.
    if (++lightSampleTick % LIGHT_SAMPLE_EVERY_TICKS === 0) {
      void qualityMonitor.sampleLighting(cameraLightSource())
    }
  })
  console.log('[main] Room scanner started')

  // The live feed is wired before the calibration, which it does not depend on, so a person who stays in the
  // calibration modal can already share the view (FN-022). The camera-frame auto-start and the probe log stay
  // after it: the calibration can change the Place the auto-start is decided by, and a probe tap must not be
  // a point the frame was built from.
  // ── WebRTC live-feed broadcaster (experimental, opt-in) ──────────────────
  // The live-feed room is a rendezvous key, and both halves have to name it
  // the same way or they never meet. The editor uses the world it is viewing
  // (viewer.ts: `query.get('world') || 'default'`) while this side was
  // hardcoded to 'default', so opening any share link for a non-default world
  // left the editor on "Waiting for phone…" forever with no error.
  //
  // Not the same thing as where scans land: uploads are parked in the default
  // world on purpose (ADR 0003, "these have no world association"), which is
  // why the "View in 3D" links still point there.
  if (WEBRTC_LIVE_ENABLED) {
    const { RtcBroadcaster } = await import('./rtc/broadcaster')
    const liveFeedRoom = searchParams.get('world') || 'default'
    const broadcaster = new RtcBroadcaster(liveFeedRoom)
    rtc = broadcaster   // hand it to the pagehide teardown armed above
    broadcaster.onStatus = ({ state, message }) => {
      const btn = document.getElementById('rtc-stream-btn') as HTMLButtonElement | null
      if (btn) {
        // Only show the badge while actively streaming
        btn.classList.toggle('is-visible', state === 'streaming')
      }
      if (state === 'error') overlay.setStatus(`✕ Live sharing error\n• ${message}`)
    }
    const streamBtn = document.getElementById('rtc-stream-btn') as HTMLButtonElement | null
    streamBtn?.addEventListener('click', () => {
      // Clicking the LIVE badge stops the stream
      broadcaster.stop()
    })

    // Wire the panel "Start Live Stream" button.
    panel.streamButton?.addEventListener('click', () => {
      if (broadcaster.isRunning) {
        broadcaster.stop()
        panel.streamButton!.innerHTML = iconLabel('broadcast', 'Start Live Stream', { size: '15px' })
      } else {
        void broadcaster.start(canvas)
        panel.streamButton!.innerHTML = iconLabel('broadcast', 'Stop Stream', { size: '15px' })
      }
    })

    // Mirror detection updates to the desktop viewer over the RTC data channel.
    // Snapshots are small (<= 50 objects), so a throttled full sync is simpler
    // and more robust than per-mutation deltas.
    let detSyncTimer: ReturnType<typeof setTimeout> | null = null
    store.subscribe(() => {
      if (detSyncTimer) return
      detSyncTimer = setTimeout(() => {
        detSyncTimer = null
        broadcaster.sendJson({
          t: 'dets',
          items: [...store.currentRunDetections().values()].map((d) => ({
            label: d.label,
            confidence: d.confidence,
            pos: [d.worldPos.x, d.worldPos.y, d.worldPos.z],
          })),
        })
      }, 1000)
    })
  }

  overlay.setStatus('Calibrate the project frame…')

  /**
   * A calibration the page no longer holds takes down what it showed: the frame-heading needle and label, and what the
   * modal drew into the scene for it (the origin, the stored origin, the check point's marker, the stored points' rings).
   * Called wherever `sessionCalibration` is dropped (a Place frame that lost a conflict, a re-anchor beginning a scan
   * that has none) and by a calibration flow that ends with none.
   *
   * The floor grid is the ground the scan keeps (owner R10), and a commit replaces it by name, so it goes with the scan
   * and not with the calibration. `floor: true` where there is no scan for it to be kept for: a re-anchor begins one in
   * another frame, and the old grid stands at coordinates the shift moved; a flow that ends with no calibration is a skip,
   * and ticket 0001 says a skip leaves no floor plane (DEVICE_TESTING O9). `floor: false` where the scan is the same one,
   * in the frame it was: a Place frame that lost a conflict.
   */
  function dropCalibrationDrawings(options: { floor: boolean }): void {
    setFrameHeadingNeedle(null)
    withdrawCalibrationDrawings(provider.getScene?.() ?? null, options)
  }

  /**
   * A mark's stored photo as a URL: the local blob first, the server copy second. That order is what makes the aid work
   * offline on the device that took it, while still working at all on a second device, which is the scenario the server
   * copy exists for.
   */
  async function loadReferencePhoto(photo: CalibrationReferencePhoto): Promise<string | null> {
    const local = await projectStore.getReferencePhoto(photo.localKey).catch(() => null)
    if (local?.blob) return URL.createObjectURL(local.blob)
    if (!photo.url) return null
    const res = await fetch(apiUrl(photo.url)).catch(() => null)
    if (!res?.ok) return null
    return URL.createObjectURL(await res.blob())
  }

  // The Place calibration: for this scan now, and for the one a re-anchor begins after a frame shift
  // (src/ar/reanchor-flow.ts). Resolves true when it made a calibration.
  async function calibrateScan(options: { afterTrackingLoss?: boolean } = {}): Promise<boolean> {
    if (!selectedProject) return false
    // Read before the calibration flow, so the unit stamped on it can say whether a point was measured
    // before the scale was ready (see engine-config.ts). Read for each flow, not once.
    const calibrationStartedAt = performance.now()
    // A frame this phone saved offline is being sent as the page starts: the Place is calibrated against what the server holds.
    await whenFramesSettled(projectStore)
    // The frame the Place is calibrated in is the one the provider is in as the flow begins,
    // so a shift while it runs counts against it. A Clear keeps the calibration, and the log
    // keeps this epoch with it (ScanFrameEpochLog.noteCalibrated).
    const calibrationEpoch = scanFrameEpochs.currentEpoch
    // Whether the place had marks as the walk began: a later room finds them, and lining up with them is said (A25b2).
    const hadMarks = selectedProject.spatialFrame?.method === 'two-point-ground'
    const placeName = selectedProject.name
    const calibration = await runProjectCalibration({
      provider,
      canvas,
      placeName,
      offerMarks: true,
      afterTrackingLoss: options.afterTrackingLoss === true,
      context: () => contextText(selectedProject?.name ?? null),
      hitTest: async (x, y) => asyncHitTest
        ? await asyncHitTest(x, y)
        : provider.hitTest(x, y),
      sampleTap: tapSampler,
      // The compass alone: reading it through snapshot() lost it whenever the GPS fix was missing. Paired with the
      // camera's pose: the bearing the camera faces (see GeoTracker.pairedCompass), or null when there is none to give.
      bearing: () => geoTracker.pairedCompass(provider.getPose().rotation)?.bearingDeg ?? null,
      // Read fresh each poll — the scanner is accumulating points concurrently,
      // so this is exactly the value that changes while the modal is open.
      // Passed through whole, not narrowed to { y, locked }: 0008 added
      // inlierCount / residualM / fallback precisely so a wrong floor could be
      // diagnosed instead of guessed at, and narrowing here is what kept them
      // off the screen where the only person who can see the real floor is
      // standing.
      ground: () => pointCloud.groundEstimate(),
      // Reference photos (ticket 0007) reuse the existing capture path rather
      // than adding a second encoder: same RGBA -> ImageBitmap -> OffscreenCanvas
      // -> JPEG chain, same size caps. A rejection here ("Capture already
      // pending", a timeout, a denied frame) is a failed photo, never a failed
      // calibration - the flow treats a null the same way.
      capturePhoto: async () => {
        const frame = await capture.capture(CAPTURE_FRAME_TIMEOUT_MS)
        const thumbDataUrl = await capture.captureThumbnail(frame.blob).catch(() => '')
        return {
          blob: frame.blob,
          thumbDataUrl,
          pose: frame.pose,
          frameSize: { width: frame.frameWidth, height: frame.frameHeight },
        }
      },
      loadReferencePhoto,
      // The Place's reference (WP-08): which Place is selected now, how to open the picker for "Wrong Place? Choose
      // another", and what to wait for before the modal runs again. See ./ar/calibration-run.
      exits: {
        selected: () => selectedProject,
        // The place switcher over the camera, as the Place sheet was (until the line-up card's redesign, 0010).
        choosePlace: () => openPlacePickerAndWait(homeScreen
          ? (afterSelection, _purpose, onDismiss) => homeScreen?.openSwitcher({ onChosen: afterSelection, onDismiss })
          : null),
        settle: () => whenFramesSettled(projectStore),
      },
    })
    if (calibration) {
      // The unit this session ran in is written onto the calibration here, once, so the scan record, the
      // upload sidecar and the manifest all carry it. See engine-config.ts.
      sessionCalibration = stampScale(calibration.calibration, provider, calibrationStartedAt)
      scanFrameEpochs.noteCalibrated(calibrationEpoch)
      setFrameHeadingNeedle(calibration.originBearingDeg ?? null)
      // `spatialFrame` means "the Place's durable frame CHANGED and must be
      // persisted" — a first calibration, an upgrade from the one-point tier,
      // or a deliberate override after a mismatch. Ticket 0004 widened this
      // from #141's narrower "first calibration ever", so do not read its
      // presence as a first-visit signal. A commit whose floor check was
      // bypassed returns none, whichever of those it is (`mayWritePlaceFrame`).
      //
      // It is deliberately absent when a stored two-point frame was merely
      // *verified*: that frame is the reference the measurement was taken
      // against, and rewriting it every visit would let it drift session by
      // session — the exact failure the separation check exists to catch.
      let frameSync: FrameSyncOutcome | null = null
      if (calibration.spatialFrame) {
        // The frame is written down first and then sent, and no step stops the ones after it
        // (src/project/frame-sync.ts). Photos accompany a *changed* frame only: their records are on the
        // frame as it is sent, and the photos themselves are uploaded once the server holds it.
        frameSync = await persistProjectSpatialFrame(projectStore, selectedProject, calibration.spatialFrame, {
          photos: calibration.referencePhotos,
          // A frame that replaces one the Place holds says which, and why (WP-08).
          replaces: calibration.replaces,
        })
      }
      // The outcome is what the person needs once the modal closes, and the
      // tracking prompt below is written in this same synchronous run. At the
      // default priority that write replaced this one before it was painted, so
      // the outcome is 'sticky': it holds the line for STATUS_HOLD_MS and the
      // prompt is dropped inside that window. What each outcome says, and why the
      // two-point one reports a distance and not an alignment, is in
      // ./ar/alignment-status.ts.
      // A later room that lined up says so with A25b2's pill; marks just left were said by the card ("Both marks are set").
      // Every other outcome (one point, a floor check bypassed, a mismatch kept) is a warning, said as today.
      if (hadMarks && linedUpWithStoredMarks(sessionCalibration)) {
        writeStatus(statusNode, alignmentStatusText(sessionCalibration), 'sticky')
        cameraHud?.linedUp(linedUpWith(placeName))
      } else if (!hadMarks && calibration.spatialFrame) {
        writeStatus(statusNode, alignmentStatusText(sessionCalibration), 'sticky')
      } else {
        overlay.setStatus(alignmentStatusText(sessionCalibration), 'sticky')
      }
      showFrameSyncNote(statusNode, frameSync)
    } else {
      // Continued without a frame: the same reason to hold it. Not now and Skip lining up say nothing more (A16, A25).
      // And no frame, so nothing drawn for one: what an earlier
      // calibration of this page left in the scene and on the HUD is not this scan's, the floor grid included.
      writeStatus(statusNode, alignmentStatusText(null), 'sticky')
      dropCalibrationDrawings({ floor: true })
    }
    return !!calibration
  }

  await calibrateScan()
  reanchor.arm()

  // ?debug=probe: one '[probe]' line per tap from here on, over the ?debug=remote relay. Armed after the calibration
  // step, so a tap logged here is a point the frame was not built from. Inert without the flag (./capture/probe-log).
  installProbeLog({
    canvas,
    provider,
    runtime: probeRuntimeLabel(provider, use8thWall),
    hitTest: async (x, y) => asyncHitTest ? await asyncHitTest(x, y) : provider.hitTest(x, y),
    calibration: () => sessionCalibration,
    bearing: () => geoTracker.pairedCompass(provider.getPose().rotation)?.bearingDeg ?? null,
    compassSample: () => geoTracker.lastCompassSample,
    firstPose: () => poseHistory[0],
    // Read the way the calibration's taps were, so a probe is judged by the tap that built the frame (and says how it was read),
    // with the two limits lifted: the line keeps a tap beyond them and says what they would have said.
    sample: probeTapReader(tapSampler),
  })

  // ?debug=tag / ?debug=tagneg: the DX8 instruments for the printed marker (./ar/fiducial/tag-debug), loaded only when a flag asks for them.
  if (hasDebugFlag('tag') || hasDebugFlag('tagneg')) {
    void import('./ar/fiducial/tag-debug').then((kit) => kit.installTagDebug({ provider, runtime: probeRuntimeLabel(provider, use8thWall) }))
  }

  overlay.setStatus('Move the camera to start tracking…')

  // A scan streams camera frames by default (D15), in a Place or not, but only on a device that has agreed to it.
  cameraFrames.autoStart()

  // Photos are taken as the person walks unless they have turned that off.
  if (!readOnlyScanner && autoCaptureWanted()) autoCapture.enable()

  overlay.setProgress(null)


  /**
   * Live camera pose plus drift from the session's first tracked pose, for the
   * room-loop benchmark in ../docs/testing/DEVICE_TESTING.md.
   *
   * No-op unless armed with ?debug=pose, so ordinary sessions are untouched.
   * The reference is captured from the first *tracked, finite* pose rather than
   * whatever the provider reports at t=0 — before SLAM locks, the pose is
   * typically origin-or-garbage, and anchoring the reference there would make
   * every subsequent reading an offset from a fiction.
   */
  function updatePoseReadout(pose: Pose, tracking: boolean): void {
    if (!poseReadoutArmed) return
    const el = document.getElementById('pose-readout')
    if (!el) return

    if (!tracking || !poseIsFinite(pose)) {
      el.classList.add('is-visible')
      el.textContent = 'pose: waiting for tracking'
      return
    }
    if (!poseReference) poseReference = { position: { ...pose.position }, rotation: { ...pose.rotation } }

    const delta = poseDelta(poseReference, pose)
    const { x, y, z } = pose.position
    el.classList.add('is-visible')
    el.textContent =
      `pos ${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}\n${formatPoseDelta(delta)}`
    // The compass spin test: turn on the spot and read which of B+yaw and B-yaw holds still. The compass is the
    // bearing the calibration is given, and `via` says how it was paired with this pose.
    const paired = geoTracker.pairedCompass(pose.rotation)
    const via = paired?.via ?? (geoTracker.compassReading ? 'withheld' : null)
    el.textContent +=
      `\n${formatCompassSpin(compassSpinTerms(paired?.bearingDeg ?? null, pose.rotation), bearingConventionFromSearch(location.search), via)}`
  }

  /**
   * `detectionCount` defaults to the live store. A scan reset passes the count it read
   * before the store was emptied, because by then the store no longer holds that scan.
   */
  function currentQualitySummary(detectionCount: number = store.currentRunDetections().size) {
    return qualityMonitor.summary({
      pointCount: pointCloud.count,
      detectionCount,
      poseCount: poseHistory.length,
      keyframeCount: latestKeyframeCount,
      // Said only while frames are going out. A scan on a phone that is not sending them is not a poorer scan.
      keyframesOn: keyframes?.active === true,
      // Less the interruptions after which nothing was recorded: a scan ended at one holds no geometry from after it.
      frameShifts: scanFrameEpochs.frameShifts - reanchor.heldShifts,
      limitedMs: scanFrameEpochs.limitedMs,
      closureExceeded: scanFrameEpochs.closureExceeded,
    })
  }

  async function ensureSessionScanEntry(): Promise<ScanEntry> {
    if (sessionScanEntry) {
      // An entry made before the calibration finished (an export under its card) takes the calibration now (src/ar/reanchor-host.ts).
      if (carryCalibration(sessionScanEntry, sessionCalibration)) {
        await projectStore.updateScan(sessionScanEntry).catch((error: unknown) => {
          console.warn('[scan] the Place entry could not be saved with the calibration (the export still carries it):', error)
        })
      }
      return sessionScanEntry
    }
    sessionScanEntry = await projectStore.addScan({
      projectId: selectedProject?.projectId ?? null,
      areaId: selectedAreaId,
      sessionId: store.sessionId,
      name: selectedProject ? `${selectedProject.name} scan` : 'Unassigned scan',
      status: 'draft',
      capturedAt: Date.now(),
      qualitySummary: entryQualitySummary(),
      calibration: sessionCalibration,
    })
    return sessionScanEntry
  }

  async function updateSessionScanFilename(filename: string): Promise<void> {
    if (!sessionScanEntry) return
    sessionScanEntry.scanFilename = filename
    sessionScanEntry.qualitySummary = entryQualitySummary()
    sessionScanEntry.status = 'ready'
    await projectStore.updateScan(sessionScanEntry)
  }

  function entryQualitySummary(): ScanEntry['qualitySummary'] {
    const summary = currentQualitySummary()
    return {
      coverageScore: summary.coverageScore,
      lowLightFrames: summary.lowLightFrames,
      driftEvents: summary.driftEvents,
      reflectiveWarnings: summary.reflectiveWarnings,
      pointCount: summary.pointCount,
    }
  }

  /**
   * The camera on a scanner tick (A09 to A12): the coach's line for what the walk says now, the Recording timer, the
   * Sending pill, Things and Finish. Nothing here decides the verdict: it is today's, as the old chip showed it, and a
   * scan whose recording is held (src/ar/reanchor-flow.ts) is not ready whatever it holds so far.
   */
  function updateCamera(snap: QualitySnapshot): void {
    if (!cameraHud) return
    const heldHint = reanchor.heldHint
    const base = currentQualitySummary()
    const verdict = cameraHeld?.verdict ?? displayedStatus(base.status, heldHint !== null)
    const now = performance.now()
    const walkMs = walkStartedAt === null ? 0 : now - walkStartedAt
    const sending = sendingWatch.state(now, navigator.onLine)
    const line = coach.update({
      loading: walkStartedAt === null,
      walkMs,
      lighting: cameraHeld?.lighting ?? snap.lighting,
      lostSustained: snap.trackingLostSustained && !snap.trackingNotStarted,
      driftRisk: snap.driftRisk,
      reflective: snap.reflectiveSurface,
      unreadAtCap: autoCapture.enabled && unread >= MAX_UNREAD_PHOTOS,
      notReaching: sending === 'not-sending',
      serverName: appHasNoServer() ? '' : serverName(new URL(apiUrl('/'), location.href).href),
      gap: footprintGap,
      // 8th Wall's pose is too rough to name a direction by, so the coach points at the map instead (A11).
      directionTrusted: !use8thWall,
      trackingUsable: trackingIsUsable(provider.trackingStatus()),
      verdict,
      posed: !snap.trackingNotStarted,
      frameShifts: scanFrameEpochs.frameShifts - reanchor.heldShifts,
    }, now)
    coachShown = line
    verdictShown = verdict
    // With the phone's place unknown nothing can be pinned to the room, so no mark shows (A11c1).
    arOverlay.setSuspended(line.id === 'lost-place')
    cameraHud.update({
      loading: walkStartedAt === null,
      walkMs,
      sending,
      coach: line,
      hint: heldHint,
      context: contextText(selectedProject?.name ?? null),
      things: walkDetections().size,
      verdict,
      points: pointCloud.count,
      // Photos are taken as you walk; a tester who turned Auto photos off in Developer tools gets the shutter (decision 6).
      shutter: !autoCapture.enabled,
    })
  }

  /**
   * One frame of the footprint: the camera's view adds to the tiles while tracking is good and the scan's frame isn't in
   * question, as the points are kept (0006), and the panel is drawn again at most every `FOOTPRINT_REDRAW_MS`.
   */
  function observeFootprint(now: number = performance.now()): void {
    const dt = lastObserveAt === null ? 0 : (now - lastObserveAt) / 1000
    lastObserveAt = now
    if (provider.isTracking() && trackingIsUsable(provider.trackingStatus()) && !reanchor.recordingHeld) {
      const pose = provider.getPose()
      if (poseIsFinite(pose)) {
        footprintTiles.observe({
          position: pose.position,
          rotation: pose.rotation,
          fovYDeg: provider.getCameraFovY(),
          aspect: provider.getCameraAspect(),
        }, footprintFloor, dt)
      }
    }
    if (now - lastFootprintDraw < FOOTPRINT_REDRAW_MS) return
    lastFootprintDraw = now
    drawFootprintPanel(now)
  }

  /** The walk's footprint as the panel draws it, and Finish's hero (0009): its tiles, and its things on them. */
  function walkFootprintRoom(): FootprintRoom {
    const grid = footprintTiles.snapshot()
    const frame = footprintTiles.walkFrame
    const things = frame
      ? walkThings(walkDetections(), (x, z) => {
        const [px, py] = toPlan(frame, x, z)
        return [px - grid.col0, py - grid.row0]
      }, LOW_CONFIDENCE)
      : []
    return { ...grid, name: '', things }
  }

  /** The panel's drawing: live, paused while a blocking line shows, ready at Ready. Its gap is the coach's. */
  function drawFootprintPanel(now: number): void {
    if (!cameraHud) return
    const room = walkFootprintRoom()
    footprintGap = gapDirection(room).dir
    const paused = coachShown?.kind === 'block'
    cameraHud.drawFootprint(room, {
      state: paused ? 'paused' : verdictShown === 'ready' ? 'ready' : 'live',
      verdictReady: verdictShown === 'ready',
      directionTrusted: !use8thWall,
    }, now)
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** The camera's footprint is drawn again at most this often. */
const FOOTPRINT_REDRAW_MS = 500

/** Builds the camera (src/ui/fp/camera.ts) into #ar-overlay, hidden until Scan a room. */
function mountCameraHud(): void {
  const host = document.getElementById('ar-overlay')
  if (!host || cameraHud) return
  cameraHud = mountCamera(document, host, {
    sending: () => walkActions.sending(),
    things: () => walkActions.things(),
    more: () => walkActions.more(),
    thing: (key) => walkActions.thing(key),
    bubble: (keys) => walkActions.bubble(keys),
    cancelAdding: () => walkActions.cancelAdding(),
  })
}

/** A09b: the camera over Home while AR starts, with only the loading line, no timer and no Sending pill. */
function showCameraLoading(place: string | null): void {
  if (!cameraHud) return
  cameraHud.update({
    loading: true,
    walkMs: 0,
    sending: 'none',
    coach: { id: 'loading', text: COACH_COPY.loading, kind: 'start', icon: 'spinner' },
    hint: null,
    context: contextText(place),
    things: 0,
    verdict: 'needs-rescan',
    points: 0,
    shutter: false,
  })
  cameraHud.show()
}

/** The walls native AR has found, as the footprint takes them: each vertical plane's outline as one segment on the floor. */
function wallsOf(planes: ReadonlyArray<ScenePlane>): WallSegment[] {
  const walls: WallSegment[] = []
  for (const plane of planes) {
    // A door or a window is an opening, not a wall.
    if (plane.orientation !== 'vertical' || plane.semanticLabel === 'door' || plane.semanticLabel === 'window') continue
    const segment = segmentOfOutline(plane.outline.map(([x, , z]) => ({ u: x, v: z })))
    if (segment) walls.push([{ x: segment[0].u, z: segment[0].v }, { x: segment[1].u, z: segment[1].v }])
  }
  return walls
}

/** The take a person clip is recorded in, and this device's member id in it (src/shared/take-id.ts). */
interface ClipTake {
  takeId: string
  clientId: string
}

/**
 * A new take for the next person clip, keeping this page's member id once there is one (FN-028, FN-108). Null
 * where the browser cannot mint ids (no crypto.randomUUID: iOS before 15.4), and the clip then goes up without a
 * take, as every clip did before.
 */
function mintClipTake(clientId: string | null): ClipTake | null {
  try {
    return { takeId: newTakeId(), clientId: clientId ?? newClientId() }
  } catch (error) {
    console.warn('[clip] no take ids on this browser; the clip is sent without one:', error)
    return null
  }
}

/** Whether this page may install `window.__playwright_hooks`: a dev build, or a page under `?mock=` (F-06). */
function testHooksAllowed(devBuild: boolean, search: URLSearchParams): boolean {
  return devBuild || search.has('mock')
}

function setupStatusOverlay() {
  return {
    /**
     * Pass `'sticky'` for a message the user must be able to read — see
     * ./ui/status-line.ts. Every writer of `#status-text` goes through here or
     * through writeStatus() itself (src/pwa.ts, the boot's own failure lines), so
     * the hold is the same whichever of them writes (FN-010).
     */
    setStatus(text: string, priority: StatusPriority = 'normal') {
      writeStatus(document.getElementById('status-text'), text, priority)
      // On the camera an event the person must read shows as a toast above the footprint, for as long as the line holds
      // it. Ordinary writes are state, which the coach and the pills say now (ticket 0007).
      if (priority === 'sticky' && cameraHud) {
        const toast = eventToast(text)
        cameraHud.say(toast.message, toast.kind)
      }
    },
    /** A stage of a long step (the on-device model's download). The camera has no bar for it since ticket 0007. */
    setProgress(pct: number | null, label?: string) {
      // Normal priority: a progress stage is state, and must not displace a
      // held message reporting what just happened.
      if (pct !== null && label) writeStatus(document.getElementById('status-text'), label)
    },
  }
}

/** The autosave line after an upload: it names what happened, so a scan that never reached the server does not read as saved. */
function autosaveOutcomeText(result: { uploadedFilename?: string; upload: UploadOutcome; heldForSignIn?: boolean }, time: string): string {
  if (result.uploadedFilename) return `Autosaved ${shortName(result.uploadedFilename)} · ${time}`
  if (result.upload === 'queued-offline') return result.heldForSignIn ? 'Waiting for sign-in' : 'Saved offline - sync pending'
  if (result.upload === 'failed') return `Not uploaded: only on this phone · ${time}`
  return `Autosaved locally · ${time}`
}

/** The LiDAR layer's start-screen switch shows whether it is on: its colour, the word in it, aria-checked, and its note. */
function showLidarSwitch(button: HTMLElement, on: boolean): void {
  button.setAttribute('aria-checked', String(on))
  const state = button.querySelector('.start-lidar-state')
  if (state) state.textContent = on ? 'On' : 'Off'
  // What it keeps is said once it is on; the note is the switch's description for a screen reader either way.
  const note = document.getElementById('lidar-layer-note')
  if (note) note.hidden = !on
}

/** Whether to take photos by itself while scanning: yes unless the person turned it off. */
function autoCaptureWanted(): boolean {
  try {
    return localStorage.getItem(AUTO_CAPTURE_KEY) !== 'off'
  } catch {
    return true
  }
}

function rememberAutoCapture(on: boolean): void {
  try {
    localStorage.setItem(AUTO_CAPTURE_KEY, on ? 'on' : 'off')
  } catch (e) {
    console.warn('[auto-capture] the choice could not be kept', e)
  }
}

/** When the last scan was ended, so a reload starts an empty one instead of resuming it. 0 when never, or unreadable. */
function readScanEndedAt(): number {
  try {
    return Number(localStorage.getItem(SCAN_ENDED_AT_KEY)) || 0
  } catch {
    return 0
  }
}

function markScanEnded(): void {
  try {
    localStorage.setItem(SCAN_ENDED_AT_KEY, String(Date.now()))
  } catch (e) {
    console.warn('[end scan] could not record the end; the next start may resume this scan', e)
  }
}

function setAutosaveStatus(text: string): void {
  const el = document.getElementById('autosave-status')
  if (el) el.textContent = text
}

/**
 * Point the "Download .glb" link at the server's saved copy and reveal it.
 *
 * Called only once a scan is genuinely on the server, because that URL is what
 * makes the link work: `/scans/:filename` serves the GLB with
 * `Content-Disposition: attachment`, so tapping it saves the file even where
 * the in-page blob download cannot run (see `triggerDownload` in
 * `src/export/gltf.ts` — mobile Chrome drops downloads that have lost user
 * activation, which the exporter's awaits guarantee).
 */
function revealDownloadLink(uploadedFilename: string): void {
  const link = document.getElementById('export-download-link') as HTMLAnchorElement | null
  if (!link) return
  // A link sends no header, so in a shell it carries a URL token for this scan, never the session (src/shared/url-token.ts).
  link.href = signedHref(`/scans/${encodeURIComponent(uploadedFilename)}`, '')
  // Hint the save-as name; same-origin, so the browser honours it.
  link.download = uploadedFilename
  link.classList.remove('is-hidden')
}

async function resolveInitialProject(projectStore: ProjectStore): Promise<Project | null> {
  return resolveInitialPlace({
    store: projectStore,
    list: await fetchPlaceList(),
    queryProject: new URLSearchParams(location.search).get('project'),
    // This tab's choice first, then the place Home showed when the app was last open (rememberPlaceSelection). Either is
    // restored only when the server lists it, so a value some older build left names nothing (FN-015).
    storedSelection: storedPlaceSelection(),
    onQueryChoice: (projectId) => rememberPlaceSelection(projectId),
  })
}

/** The place selection this tab holds, else the one kept from the app's last open. */
function storedPlaceSelection(): string | null {
  try {
    return sessionStorage.getItem(PLACE_SELECTION_SESSION_KEY) ?? localStorage.getItem(PLACE_SELECTION_SESSION_KEY)
  } catch {
    return null
  }
}

/**
 * What a capture asks for its place for: a walk, an upload or a tripod sweep. Since the Place sheet went (wave 29,
 * 0004), each runs at once into the place Home shows, and the purpose only names the caller.
 */
export type PlaceSelectionPurpose = 'scan' | 'upload' | 'tripod'

function escapeHtml(value: string): string {
  const el = document.createElement('span')
  el.textContent = value
  return el.innerHTML
}

/**
 * One-time HUD warning when IndexedDB usage crosses 80 % of the browser quota.
 *
 * Wave 05 ticket 0002 (docs/factory/05-on-device-inference/0002-browser-model-provisioning.md)
 * extends this to know about the on-device model cache: weights and scan
 * data draw on the same origin quota, and weights are re-downloadable while
 * scans are not, so when the model is a meaningful share of usage the
 * warning names it as the thing to remove — never scan data. This never
 * deletes anything itself; DoD is "not silently evicted," not "auto-evict
 * weights."
 */
async function checkStorageQuota(store: DetectionStore, overlay: ReturnType<typeof setupStatusOverlay>): Promise<void> {
  if (quotaWarningShown) return
  const q = await store.quotaStatus()
  if (!q || q.quota <= 0 || q.usage / q.quota <= 0.8) return
  quotaWarningShown = true

  const modelBytes = await estimateModelCacheBytes().catch(() => 0)
  overlay.setStatus(
    modelBytes > 0 && modelBytes / q.usage > 0.3
      ? 'Storage nearly full — remove the on-device model to free space'
      : 'Storage nearly full — old sessions may not save',
  )
}

/**
 * Move #start-ar-btn out of its initial "preparing" state.
 *
 * The button paints from index.html's static markup within ~250 ms, and its
 * click handler is attached at the top of main() (section 0) — so 'ready'
 * follows almost immediately, and a tap from then on is honoured even though
 * AR itself only starts in section 5. The markup ships
 * `disabled aria-busy="true"` with a "Preparing…" line to cover the gap that
 * remains: the ~50 ms until section 0 runs, and the case where the bundle
 * never loads at all, where staying disabled is the honest state. This is the
 * only thing that clears it.
 *
 * The handler can't move any later than a real gesture — the iOS
 * motion-permission request must run synchronously inside a click, so that
 * request is never buffered and replayed. Attaching early is what makes a tap
 * land somewhere instead of vanishing with no feedback; one that lands before
 * project selection is ready is remembered, and the Place picker (which needs
 * no gesture) opens for it once it is.
 *
 * 'unavailable' is terminal: the boot paths that give up (insecure context, no
 * AR runtime, a crash in main()) call it so the card stops advertising a wait
 * that will never end.
 */
function setStartButtonState(state: 'ready' | 'unavailable', label?: string): void {
  const btn = document.getElementById('start-ar-btn') as HTMLButtonElement | null
  if (!btn) return
  btn.disabled = state !== 'ready'
  btn.removeAttribute('aria-busy')   // no longer booting, either way

  // Every dead end funnels through here — insecure context, no AR runtime, a
  // failed start — so this is the one place that catches them all, including
  // the ones that return before the preflight probe ever runs. Only the
  // negative is taken: 'ready' fires in section 0, before an AR runtime has
  // been created, and would be claiming a scan is possible on evidence that
  // is only "the button's click handler is attached".
  if (state === 'unavailable') scanCapability = 'unavailable'

  // Close the live rungs and let the resolver pick again, so the screen ends up
  // recommending something that can still run rather than a dead card with an
  // apology under it. Done here rather than at each call site for the reason
  // above: this is where every dead end ends up, including the ones that return
  // before the preflight probe runs.
  if (state === 'unavailable') setCaptureDevice(withoutLiveCapture(captureDevice))

  const status = btn.querySelector<HTMLElement>('.start-path-status')
  if (status && state === 'unavailable') {
    status.textContent = label ?? 'Not available on this device'
  }
}

/**
 * Fills and reveals the #ar-help hint on the start screen when no AR runtime
 * is available: how to get a live capture working on THIS platform, if the
 * person wants one.
 *
 * It used to carry a second sentence naming the path that still works here.
 * That is now `renderCaptureChoice()`'s job, and it does it better — it names
 * the method for the subject the person actually chose, and it puts it on a
 * card they can press rather than in prose. Two lines saying it was not
 * redundancy on a screen with a word budget
 * (tests/mock-scanner-startup-budget.spec.ts); it was the second one arguing
 * with the first.
 *
 * What is left is the device advice: this is remediation, not a route — a trip
 * to Safari or an app store, which on some phones ends with a phone that still
 * cannot do it (the Beam Pro has no AR service to install). So it is short, and
 * it is not the primary thing on the screen.
 *
 * The boot path's reason says more than that. Its headline is the Start button's
 * label, as the verdict path does it. When it has a next step (an engine that did
 * not load: reload the page), the step replaces the device advice, because "open
 * this in Safari" is the wrong remedy there.
 *
 * `buildRuntime` is the runtime the build forces (buildForcedRuntime of VITE_AR_RUNTIME). The Android app's WebXR-only
 * build never uses ARCore, so its advice is the browser, not Google Play Services for AR. That build was first
 * installed on an XREAL Aura on 2026-11-24, whose WebView has no WebXR, and told it to get Play Services.
 */
function showArHelp(reason: string, buildRuntime: string | null = null): void {
  const [headline, ...steps] = reason.split('\n')
  setStartButtonState('unavailable', headline)
  const nextStep = steps.map((line) => line.replace(/^•\s*/, '')).join(' ')
  const ua = navigator.userAgent
  // The app the page runs in picks the advice. The user agent only says which browser a page is in, and in the
  // phone apps it named a browser to switch to, which is no remedy for an app that runs its own AR (FN-009).
  const app = appShell()
  const isIOS = app === null && /iPhone|iPad|iPod/i.test(ua)
  // The desktop app is the editor and viewer and never captures. Its origin (tauri://localhost) is no address a phone
  // can open, so it must not be offered as one: the browser line below is for a page someone reached by URL.
  const plain = app === 'desktop'
    ? 'The desktop app cannot capture. Scan on a phone.'
    : app === 'ios'
      ? 'Live capture needs an iPhone or iPad that supports ARKit.'
      : app === 'android'
        ? buildRuntime === 'webxr'
          ? "To capture, open your Scan server's /webxr.html page in the browser."
          : 'Live capture needs Google Play Services for AR on this phone.'
        : isIOS
          ? 'To capture live in Safari, use the main scanner, or install HelloXR.'
          : /Android/i.test(ua)
            ? 'Live capture needs Chrome with Play Services for AR.'
            : `To capture live, open this on a phone: ${location.origin}`

  const el = document.getElementById('ar-help')
  if (!el) {
    // #ar-help lives inside #start-screen, and a Start AR tap removes that
    // screen — which, now that a tap is honoured during boot (section 0), can
    // happen before AR runtime detection has failed. Fall back to the
    // permission banner, a sibling of the start screen that survives it, so
    // "no AR runtime" can never end as a blank screen with no explanation.
    showPermissionBanner(nextStep || plain, headline)
    return
  }

  if (nextStep) {
    el.textContent = nextStep
  } else if (isIOS) {
    el.innerHTML = 'To capture live in Safari, use the main scanner, or install '
      + '<a href="https://apps.apple.com/us/app/helloxr/id6757726359" class="scan-link-accent">HelloXR</a>.'
  } else {
    el.textContent = plain
  }
  el.hidden = false
}

/**
 * The desktop app's reason, as showArHelp() takes it: one line, the Start button's label. It has no
 * next step, so #ar-help gets showArHelp()'s desktop line, which says to scan on a phone (FN-019).
 */
const DESKTOP_NO_LIVE_CAPTURE = 'Live capture needs a phone'

/**
 * Say something on the start screen, in the line under the cards (F-17).
 *
 * `#status-text` is painted under `#start-screen` (z-index 10 against 20), so a notice written only
 * there is not seen while the start screen stands. This is the line the upload and tripod paths
 * report on. A read-only page, the caller, uploads nothing, so the line is free there. Once AR is
 * running the start screen is gone, and the status line is the place again.
 */
function showStartScreenNotice(text: string): void {
  if (!document.getElementById('start-screen')) return
  const line = document.getElementById('upload-video-progress')
  if (line) line.textContent = text
}

/** What a page that has not finished onboarding opens on: the first run, today's overlay (`?onboarding=1`), or neither. */
type Onboarding = 'first-run' | 'overlay' | 'skip'

/**
 * First-run onboarding, the help button that reopens today's overlay and the return from a shell sign-in.
 *
 * Called near the top of main(), before the boot can return on an insecure page or when no AR
 * runtime can be made (F-14). A phone that has not finished onboarding opens on the first run
 * (src/ui/fp/first-run.ts): Welcome and connect without a server, Your first room with one. The overlay
 * is no longer shown on its own and stays one tap away on the help button: its second step holds the
 * Server row and the Legal notices (src/ui/ftue-status.ts). A sign-in started there comes back through
 * initShellSignIn(). They have to work on the devices where the boot gives up, which is where a wrong
 * server address or a missing sign-in is most likely to be the reason.
 *
 * Nothing awaits the first run or the overlay. Each covers the start screen until it is done, so no tap
 * reaches the cards through it and the boot carries on behind it.
 */
function wireOnboarding(onboarding: Onboarding, firstRunWelcome: boolean): void {
  // Shell sign-in: the browser sheet hands the app back here. Outside a shell this does nothing.
  void initShellSignIn((signedIn) => {
    if (signedIn) window.dispatchEvent(new Event(RETRY_HELD_EVENT))
    void renderFtueStatus(document.getElementById('ftue-status'), fetch, signedIn ? undefined : SIGN_IN_FAILED)
    void homeScreen?.refresh()
    void refreshAccountState()
  })
  const onboarded = !!localStorage.getItem(ONBOARDING_KEY)
  // A Portal sign-in whose code was on screen when the app was reloaded (while the person approved it in the browser)
  // is taken up again and the rows (and the account chip) are redrawn once it has finished. Outside a shell this does
  // nothing. The first run takes a code up again on its own sign-in page.
  if (onboarded || onboarding !== 'first-run') {
    resumePortalSignIn({
      onChange: () => {
        void renderFtueStatus(document.getElementById('ftue-status'))
        void refreshAccountState()
      },
    })
  }

  // Home reads the server's places once any first run is over: the first run or the overlay covers it until then. A
  // sign-in there changes what the account chip says, so it is read again once it closes.
  const readHome = (): void => {
    homeMayRead = true
    void homeScreen?.refresh()
  }
  if (onboarded || onboarding === 'skip') readHome()
  else if (onboarding === 'overlay') void runOnboarding().then(() => { void refreshAccountState(); readHome() })
  else {
    openFirstRun({
      welcome: firstRunWelcome,
      startWalk: () => startFirstWalk?.() ?? null,
      onEnd: (how: FirstRunEnd) => {
        void refreshAccountState()
        renderHome()
        readHome()
        // Other ways to scan: Home's Ways to scan.
        if (how === 'other-ways') document.getElementById('home-ways-heading')?.scrollIntoView({ block: 'start' })
      },
    })
  }
}

/** Show the onboarding overlay from its first step. Resolves when it is finished. */
function runOnboarding(): Promise<void> {
  return new Promise<void>((resolve) => {
    const ob = document.getElementById('onboarding-overlay')
    if (!ob) { resolve(); return }
    ob.classList.add('visible')
    // Setup rows for the second step. Not awaited: the overlay never waits on the
    // server. A failed read says so in the rows.
    void renderFtueStatus(document.getElementById('ftue-status'))

    const steps = ob.querySelectorAll<HTMLElement>('.onboard-step')
    const dots = ob.querySelectorAll<HTMLElement>('.onboard-dot')
    // Its one button says Continue on every step (index.html): the permission prompts follow it, and it has no Skip.
    const nextBtn = document.getElementById('onboard-next-btn') as HTMLButtonElement
    let current = 0

    function goToStep(n: number) {
      steps.forEach((s, i) => s.classList.toggle('active', i === n))
      dots.forEach((d, i) => d.classList.toggle('active', i === n))
      current = n
    }

    goToStep(0)
    // The overlay is modal: move focus into it, so a keyboard or screen-reader
    // user starts on its button rather than wherever focus was before it opened.
    nextBtn.focus()

    function cleanupAndFinish() {
      localStorage.setItem(ONBOARDING_KEY, '1')
      ob!.classList.remove('visible')
      // Clean up listeners by cloning the button to discard dynamic event listeners
      const newNextBtn = nextBtn.cloneNode(true)
      nextBtn.parentNode?.replaceChild(newNextBtn, nextBtn)
      resolve()
    }

    nextBtn.addEventListener('click', () => {
      if (current < steps.length - 1) {
        goToStep(current + 1)
      } else {
        cleanupAndFinish()
      }
    })
  })
}

/**
 * Wire the Place-scoped media upload path. One video is ingested as a
 * walkthrough; one or more images become a photo-ingest session.
 * Deliberately isolated from the AR start flow: it neither removes the start
 * screen nor touches the onboarding/insecure-context paths.
 *
 * A read-only page (MAIN10-1) opens no picker, not even while it boots, and has no change handler
 * on the input, so a file handed to the input is not sent.
 */
function wireContentUpload(readOnly: boolean): void {
  const input = document.getElementById('upload-video-input') as HTMLInputElement | null
  const progress = document.getElementById('upload-video-progress')
  const openLink = document.getElementById('upload-video-open') as HTMLAnchorElement | null
  if (!input) return
  // While a send runs, Video and Photos on Home can't start a second one.
  const setUploadRowsBusy = (busy: boolean): void => {
    for (const id of ['home-way-video', 'home-way-photos']) {
      const row = document.getElementById(id)
      if (!row || row.classList.contains('is-unavailable')) continue
      if (busy) row.setAttribute('aria-disabled', 'true')
      else row.removeAttribute('aria-disabled')
    }
  }

  // Home's Video and Photos (until their own screens, 0014): the file picker for videos or for photos, into the place
  // Home shows. requestPlaceSelection isn't wired until deep in main(), after the isSecureContext check this function
  // is deliberately called before, so until then (and on an insecure page, for good) the picker opens with no place.
  // The status line says first what the server builds from it: it is what the person comes back to once the picker
  // closes, and it is still before a byte has been uploaded.
  homeWays.upload = (kind) => {
    // A read-only page opens no picker (MAIN10-1).
    if (readOnly && !requestPlaceSelection) return
    const choose = (): void => {
      if (progress) progress.textContent = uploadExpectationLine(scanCapability)
      input.accept = kind === 'video' ? VIDEO_ACCEPT : PHOTO_ACCEPT
      input.click()
    }
    if (requestPlaceSelection) requestPlaceSelection(choose, 'upload')
    else choose()
  }

  // A read-only page sends nothing, so the input gets no change handler (MAIN10-1).
  if (readOnly) return
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])]
    if (files.length === 0) return
    // Tripod Scan is collecting one spot's photos through this same input (see
    // pendingPhotoIntake). Hand them over and upload nothing: that capture is
    // sent as one set at the end, and a per-spot upload would produce three to
    // five unrelated captures of the same room.
    if (pendingPhotoIntake) {
      const consume = pendingPhotoIntake
      // Cleared before the value is reset, so the reset cannot re-enter here.
      pendingPhotoIntake = null
      input.value = ''
      consume(files)
      return
    }
    const allPhotos = files.every(file => file.type.startsWith('image/'))
    const oneVideo = files.length === 1 && files[0]!.type.startsWith('video/')
    if (!allPhotos && !oneVideo) {
      if (progress) progress.textContent = '• Choose one video, or several photos from one Place'
      input.value = ''
      return
    }
    // Claimed for exactly one send, and cleared before anything can go wrong:
    // a tripod capture's spot numbers must never be attached to the next,
    // unrelated, upload of a few photos.
    const extras = pendingUploadExtras
    pendingUploadExtras = null

    setUploadRowsBusy(true)
    if (openLink) openLink.hidden = true
    if (progress) progress.textContent = 'Uploading… 0%'

    const form = new FormData()
    if (oneVideo) form.append('video', files[0]!, files[0]!.name)
    else for (const file of files) form.append('files', file, file.name)
    form.append('name', oneVideo ? files[0]!.name.replace(/\.[^.]+$/, '') : `Photo set ${new Date().toLocaleDateString()}`)
    if (uploadPlaceTarget.projectId) form.append('projectId', uploadPlaceTarget.projectId)
    if (uploadPlaceTarget.areaId) form.append('areaId', uploadPlaceTarget.areaId)
    if (extras && !oneVideo) {
      // The two fields that make this a capture of a room rather than a pile of
      // photos: which spot each one was taken from, positionally against
      // `files`, and the one measured length. Sent on the same request as the
      // photos so they cannot arrive without each other.
      form.append('stations', JSON.stringify(extras.stations))
      if (extras.knownDistances.length > 0) form.append('knownDistances', JSON.stringify(extras.knownDistances))
    }

    const xhr = new XMLHttpRequest()
    xhr.open('POST', apiUrl(oneVideo ? '/ingest-video' : '/ingest-photos'))
    xhr.upload.addEventListener('progress', (e) => {
      if (!progress || !e.lengthComputable) return
      progress.textContent = `Uploading… ${Math.round((e.loaded / e.total) * 100)}%`
    })
    xhr.addEventListener('load', () => {
      setUploadRowsBusy(false)
      if (xhr.status >= 200 && xhr.status < 300) {
        let result: { frameCount?: number; droppedBlurry?: number; scanId?: string } = {}
        try { result = JSON.parse(xhr.responseText) as typeof result } catch { /* ignore */ }
        const dropNote = result.droppedBlurry ? ` ${result.droppedBlurry} blurry photo${result.droppedBlurry === 1 ? '' : 's'} skipped.` : ''
        // A tripod capture words its own result, because the thing worth
        // saying about it is whether it came back with a real size — and
        // UPLOAD_RESULT_NOTE's promise ("nothing catalogued") is about an
        // upload of someone else's pictures, not about this.
        const line = extras
          ? `${extras.successLine(result.frameCount ?? 0)}${dropNote}`
          : result.frameCount
            ? `Uploaded — ${result.frameCount} keyframes extracted.${dropNote} ${UPLOAD_RESULT_NOTE}`
            : `Uploaded — processing started. ${UPLOAD_RESULT_NOTE}`
        if (progress) progress.textContent = line
        extras?.settle(true, line)
        if (openLink) {
          // A free upload (no Place) is in the default world, so the link says so.
          openLink.href = editorPath(uploadPlaceTarget.projectId
            ? `?project=${encodeURIComponent(uploadPlaceTarget.projectId)}`
            : '?world=default') + (result.scanId ? `&scan=${encodeURIComponent(result.scanId)}` : '')
          openLink.hidden = false
        }
        void homeScreen?.refresh()
      } else {
        let message = xhr.status >= 500
          ? 'Upload failed: server unreachable, try again later'
          : `Upload failed (${xhr.status})`
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string; maxBytes?: number }
          if (body.error) message = `Upload failed: ${body.error}`
          if (xhr.status === 413 && body.maxBytes) message += ` (max ${(body.maxBytes / 1e6).toFixed(0)} MB)`
        } catch { /* keep default */ }
        if (progress) progress.textContent = message
        extras?.settle(false, message)
      }
      input.value = ''
    })
    xhr.addEventListener('error', () => {
      setUploadRowsBusy(false)
      const message = 'Upload failed — check your connection.'
      if (progress) progress.textContent = message
      extras?.settle(false, message)
      input.value = ''
    })
    xhr.send(form)
  })
}

/** Whether this phone can scan as you walk: a live method is among those `resolveCapture` says can run here. */
function liveHere(): boolean {
  const rec = resolveCapture('room', captureDevice)
  return [rec.best, ...rec.alternatives].some((plan) => plan.control === 'start-ar-btn')
}

/**
 * Draws Home from what is known: the places once section 1 has them (src/ui/fp/home-screen.ts), and before that the
 * place a first save will create. Called again when the server or the device changes what can run.
 */
function renderHome(): void {
  if (homeScreen) {
    homeScreen.render()
    return
  }
  home?.update({
    placeName: 'Home',
    model: null,
    offline: false,
    noServer: appHasNoServer(),
    live: liveHere(),
    rebuilds: 'unknown',
    serverName: appHasNoServer() ? '' : serverName(new URL(apiUrl('/'), location.href).href),
  })
}

/** The place Home shows, as section 1 keeps it (`selectedProject`); null before it, and for the Home not made yet. */
let homePlaceId: () => string | null = () => null

/** Set once any first run is over: Home reads the server's places from then on, as the start screen's list did. */
let homeMayRead = false
/** The place's name was tapped before Home's places could be read: the switcher opens once they can. */
let switcherOwed = false

/** The scans this phone keeps and hasn't sent (src/capture/scan-outbox.ts), once it is open. */
let scanOutbox: Awaited<ReturnType<typeof openScanOutbox>> = null

/** The room a kept scan saves into, for Scans on this phone: read from its scan entry once the Place store is open. */
let outboxScanName: (row: ScanOutboxRecord) => Promise<string | null> = async () => null

/**
 * Scans on this phone (A17f, 0009): from a refused save, Settings and the scanner's button. `back` names Back, and
 * `closed` runs once the page has gone.
 */
function openOutboxPage(back = 'Back', closed?: () => void): void {
  const outbox = scanOutbox
  if (!outbox) return
  openScansOnPhone(document, {
    list: () => outbox.list(),
    retry: (localId) => outbox.retry(localId),
    remove: (localId) => outbox.remove(localId),
    subscribe: (listener) => outbox.subscribe(listener),
    nameOf: (row) => outboxScanName(row),
    server: () => serverName(new URL(apiUrl('/'), location.href).href),
    now: () => Date.now(),
    back,
    ...(closed ? { closed } : {}),
  })
}

/** The place and room of each scan this phone keeps and hasn't sent, from its scan entry. */
async function unsentScans(projectStore: ProjectStore): Promise<WaitingScan[]> {
  if (!scanOutbox) return []
  const rows = (await scanOutbox.list()).filter((row) => row.state !== 'synced')
  return Promise.all(rows.map(async (row): Promise<WaitingScan> => {
    const entry = row.scanKey ? await projectStore.getScan(row.scanKey).catch(() => null) : null
    return { projectId: entry?.projectId ?? null, areaId: entry?.areaId ?? null, ...(row.state === 'uploading' ? { sending: true } : {}) }
  }))
}

/**
 * The place Home shows, kept for this tab (sessionStorage, as before) and for the next time the app opens
 * (localStorage), under the one key. `resolveInitialPlace` restores it only when the server lists it.
 */
function fixToGeoPose(fix: GeoFix | null): NonNullable<Project['geoPose']> {
  return {
    lat: fix?.lat ?? null,
    lng: fix?.lng ?? null,
    altitudeM: fix?.altitudeM ?? null,
    bearing: fix?.bearing ?? null,
    // The north that bearing counts from, by the sidecar's rule (G31): 'true' only when the fix says so (Core Location's
    // heading in the iOS shell), 'magnetic' for any other compass, and null with no bearing. A Place keeps the pose it is
    // made with, so its bearing is stored with its north.
    bearingReference: bearingReferenceOf(fix),
    accuracyM: fix?.accuracy ?? null,
    fixedAt: fix?.fixedAt ?? null,
    address: fix?.address ?? null,
    displayAddress: fix?.displayAddress ?? null,
  }
}

function rememberPlaceSelection(projectId: string | null): void {
  const value = JSON.stringify({ projectId })
  try {
    sessionStorage.setItem(PLACE_SELECTION_SESSION_KEY, value)
    localStorage.setItem(PLACE_SELECTION_SESSION_KEY, value)
  } catch {
    // Storage blocked: the app opens on the place the server lists first next time.
  }
}

/** Whether location is already allowed, so starting it shows no prompt. Unknown counts as no. */
async function locationAllowed(): Promise<boolean> {
  try {
    const state = await navigator.permissions?.query({ name: 'geolocation' })
    return state?.state === 'granted'
  } catch {
    return false
  }
}

/**
 * The editor (the 3D view until 0012 and 0013) on a place, and on one of its scans; with `edit`, to move it by hand.
 * editorPath() is /editor on a server and the public site, which rewrite it, and /viewer.html in a native shell, which
 * has no rewrite and would show the scanner.
 */
/** An object URL for a keyframe the place's inventory names (a thing's photo), or null when it can't be read. */
async function loadServerPhoto(url: string): Promise<string | null> {
  try {
    const response = await fetch(apiUrl(url), { credentials: apiCredentials() })
    return response.ok ? URL.createObjectURL(await response.blob()) : null
  } catch {
    return null
  }
}

function openEditorOn(projectId: string | null, scanId: string | null = null, edit = false, view: Readonly<Record<string, string>> = {}): void {
  const query = new URLSearchParams()
  if (projectId) query.set('project', projectId)
  else query.set('world', 'default')
  if (scanId) query.set('scan', scanId)
  if (edit) query.set('edit', '1')
  for (const [key, value] of Object.entries(view)) query.set(key, value)
  location.assign(editorPath(`?${query.toString()}`))
}

/**
 * The room the 3D view's Back names (`/?project=<id>&room=<areaId>`, 0012), taken off the address as it is read: Home
 * opens its page once. A reload shows Home.
 */
function takeRoomFirst(): { projectId: string, roomId: string } | null {
  const url = new URL(location.href)
  const projectId = url.searchParams.get('project')
  const roomId = url.searchParams.get('room')
  if (!roomId) return null
  url.searchParams.delete('room')
  history.replaceState(history.state, '', url)
  return projectId ? { projectId, roomId } : null
}

/**
 * What Line up by hand's Done or Accept saved (`&placed=<scanId>&patch=<patchId>&match=<scanId>`, A26, 0013), taken off
 * the address as it is read: Home says it once. A reload says nothing.
 */
function takePlacedFirst(): PlacedFirst | null {
  const url = new URL(location.href)
  const projectId = url.searchParams.get('project')
  const scanId = url.searchParams.get('placed')
  if (!scanId) return null
  const patchId = url.searchParams.get('patch')
  const matchedScanId = url.searchParams.get('match')
  for (const key of ['placed', 'patch', 'match']) url.searchParams.delete(key)
  history.replaceState(history.state, '', url)
  return projectId ? { projectId, scanId, patchId, matchedScanId } : null
}

/** Settings (src/ui/fp/settings-screen.ts), from Home's Settings. */
function openHomeSettings(): void {
  openSettingsScreen({
    waiting: async () => (scanOutbox ? (await scanOutbox.list()).filter((row) => row.state !== 'synced').length : 0),
    openWaiting: () => openOutboxPage(SETTINGS_COPY.title),
    help: () => { void runOnboarding().then(() => refreshAccountState()) },
    // A new server or a sign-in changes what Home and the account controls say.
    changed: () => {
      void refreshAccountState()
      void homeScreen?.refresh()
    },
    naming: settingsNaming,
    autoPhotos: { on: autoCaptureWanted, set: rememberAutoCapture },
    frameHeading: () => frameHeadingLine,
  })
}

/**
 * Home (A06, A07) in #start-screen, with Scan a room (#start-ar-btn) pinned at its foot and the start screen's other
 * controls kept under its ways to scan until their tickets move them (docs/factory/29-footprint-redesign/0004).
 */
function mountHomePage(): void {
  const container = document.getElementById('start-screen')
  const startButton = document.getElementById('start-ar-btn')
  if (!container || !(startButton instanceof HTMLButtonElement)) return
  const kept = [...container.children].filter((child) => child !== startButton)
  const connect = (): void => {
    openFirstRun({
      welcome: true,
      startWalk: () => startFirstWalk?.() ?? null,
      onEnd: () => {
        void refreshAccountState()
        renderHome()
        void homeScreen?.refresh()
      },
    })
  }
  const runWay = (id: WayId): void => {
    walkRoomName = null
    // Tripod, Video and Photos send pictures to the server: with none, they lead to connecting one.
    if ((id === 'tripod' || id === 'video' || id === 'photos') && appHasNoServer()) {
      connect()
      return
    }
    switch (id) {
      case 'whole-home':
      case 'object':
        walkKind = id
        homeWays.walk?.()
        return
      case 'person': {
        // Recorded on a walk where this phone can, else filmed (today's Film the person).
        const best = resolveCapture('person', captureDevice).best
        if (best.control === 'start-ar-btn') homeWays.walk?.()
        else if (appHasNoServer()) connect()
        else homeWays.upload?.('video')
        return
      }
      case 'tripod':
        homeWays.tripod?.()
        return
      case 'video':
      case 'photos':
        homeWays.upload?.(id)
        return
      case 'iphone':
        return
    }
  }
  home = mountHome(document, container, startButton, {
    // Settings (A31, 0005). Help and tips there opens today's overlay.
    settings: () => { openHomeSettings() },
    connect,
    // A tap before the stores open is kept, and the switcher opens once they have (section 1).
    switchPlace: () => {
      if (homeScreen) homeScreen.openSwitcher()
      else switcherOwed = true
    },
    // Look around in 3D opens Home in 3D with two rooms or more (A24, 0013) and that room's 3D view with one (0012).
    // Line up opens lining up by hand on the room's newest scan (A26). A computer gets the editor for both. A room
    // opens its Room page (A18, 0011).
    lookAround: () => {
      const rooms = homeScreen?.rooms() ?? []
      if (rooms.length === 1) openEditorOn(homePlaceId(), rooms[0]!.latestScanId)
      else openEditorOn(homePlaceId(), null, false, { view: 'home' })
    },
    openRoom: (room) => homeScreen?.openRoom(room),
    lineUp: (room) => openEditorOn(homePlaceId(), room.latestScanId, true),
    way: runWay,
    // More (A07, 0005).
    placeSettings: () => homeScreen?.openPlaceSettings(),
    deletePlace: () => { void homeScreen?.deletePlace() },
    // Things in Home (A23, 0013).
    openThing: (thing) => homeScreen?.openThing(thing),
    checkThese: () => homeScreen?.openCheckThese(),
    thingPhoto: (photo) => loadServerPhoto(photo.url),
  })
  home.extras.append(...kept)
  renderHome()
}

/**
 * Record what has been learned about the device, and redraw.
 *
 * Merged rather than replaced because the two facts arrive from different
 * places at different times — the probe (section 3b) and a runtime verdict
 * (the `provider.start()` catch, and every other dead end via
 * `setStartButtonState`) — and neither knows the other's answer.
 */
function setCaptureDevice(next: Partial<DeviceCapture>): void {
  captureDevice = { ...captureDevice, ...next }
  renderHome()
}

/**
 * Tripod Scan — the third capture path, and the station loop that guides it.
 *
 * The operator sweeps the room from one spot, carries the tripod, and sweeps
 * again, three to five times. All four questions that loop raises are on this
 * screen at all times: which spot they are on, whether the sweep is running,
 * whether they may move yet, and whether the capture is finished. The rules
 * behind it — a sweep that produced nothing is not a spot, and fewer than
 * three spots is not a room — live in src/capture/station-capture.ts, where
 * they are testable without a browser.
 *
 * It borrows rather than builds: the Place picker chooses where this capture
 * belongs (`'tripod'` purpose), `#upload-video-input` collects the photos, and
 * the finished set goes out through the existing upload handler by dispatching
 * a `change` on that same input — so the tripod path adds no second uploader,
 * no second Place target, and no second progress line.
 *
 * On a read-only page (MAIN10-2) nothing here writes. The sheet cannot be opened, because the card
 * only shows the read-only notice. restore() reads and renders the capture another tab left behind,
 * but clears nothing: that record may be the writer's, and clearTripodCapture() has no gate of its own.
 */
function mountTripodCapture(readOnly: boolean): void {
  const input = document.getElementById('upload-video-input') as HTMLInputElement | null
  if (!input) return

  let state: StationCaptureState = createStationCapture()
  /**
   * The photos, kept BY SPOT rather than in one pile.
   *
   * This is the whole difference between a tripod capture and a bag of photos.
   * The server can refuse a capture taken from a single spot, group the frames
   * into viewpoints, and size the room from one measured length — and every one
   * of those needs to know which spot each photo came from. A flat File[] threw
   * that away before anything left the phone.
   *
   * It mirrors `state.spots` exactly: `spotFiles[i]` is the photos behind
   * `state.spots[i]`, and `pendingFiles` is the sweep in progress, committed
   * only where `endSweep` commits its count.
   */
  let spotFiles: File[][] = []
  /**
   * The storage key each entry of `spotFiles` is written under, kept beside it
   * rather than inside it.
   *
   * Two arrays because `spotFiles` is what `planStationFrames` consumes and
   * `filesFor` flattens, and threading a key through the uploader would be a
   * new shape in four modules for the benefit of one. They are only ever
   * changed together — a spot commits, a spot is discarded, the capture is
   * reset or restored — and each of those four places does both lines.
   *
   * The key never moves once minted, so discarding spot 2 deletes one record
   * instead of rewriting spots 3, 4 and 5.
   */
  let spotKeys: string[] = []
  let spotSeq = 0
  let pendingFiles: File[] = []
  /**
   * A capture that came back from storage and has not been acknowledged.
   *
   * Set only by the restore, cleared by the first thing the operator does with
   * it. It exists so that restoring is LOUD: the alternative is someone
   * reopening the app, finding themselves at spot 3 of 5, and having no way to
   * know whether those photos are of this room.
   */
  let recovered: { spots: number, photos: number, savedAt: number } | null = null
  /** Which spot a Discard has been asked about, and is waiting to be confirmed. */
  let confirmDrop: number | null = null
  /**
   * Whether the last write to storage worked.
   *
   * Storage is optional, exactly like the camera, and a tab that will not give
   * the page a database must still be able to run a whole capture — but it must
   * not be told the capture is safe to leave. Null until anything has been
   * written.
   */
  let persisted: boolean | null = null
  /**
   * A one-off message that outranks the finish refusal in the same slot —
   * "those were not photos", "this browser cannot hand them over". Cleared by
   * the next action, so it never outlives the thing it is about.
   */
  let notice: string | null = null
  /** True while the capture is on the wire, so a second tap cannot send it twice. */
  let sending = false
  /**
   * True once the camera is actually open and banking frames for this sweep.
   *
   * Separate from `state.phase === 'sweeping'`, because they genuinely come
   * apart: a sweep whose camera was refused is still a sweep — the tripod is
   * down, the gimbal is turning, and the photos can still be added by hand —
   * and showing a preview frame for it would be the screen claiming a camera
   * it does not have.
   */
  let cameraLive = false

  const sheet = document.createElement('div')
  sheet.id = 'tripod-sheet'
  sheet.className = 'place-sheet'
  sheet.hidden = true
  sheet.innerHTML = `
    <div class="place-sheet-panel" role="dialog" aria-modal="true" aria-labelledby="tripod-headline">
      <div class="place-sheet-title" tabindex="-1">Tripod Scan · <span id="tripod-step"></span></div>
      <!-- What came back after the app was closed or the tab was thrown away.
           Above everything, because it is the first thing that has to be true
           before any other number on this screen means anything. -->
      <div id="tripod-recovered" class="tripod-recovered" hidden>
        <b id="tripod-recovered-headline"></b>
        <span>${escapeHtml(RECOVERY_LOST_SWEEP)}</span>
        <button id="tripod-recovered-keep" type="button" class="tripod-wide-btn">${escapeHtml(RECOVERY_KEEP_LABEL)}</button>
        <button id="tripod-recovered-drop" type="button" class="tripod-plain-btn">${escapeHtml(RECOVERY_DISCARD_LABEL)}</button>
      </div>
      <div id="tripod-intro" class="place-upload-note">
        <b>What this path is for</b>
        ${escapeHtml(TRIPOD_PATH_SUMMARY)}
        <span>${escapeHtml(WHY_SEVERAL_SPOTS)}</span>
      </div>
      <ol id="tripod-dots" class="project-calibration-steps"></ol>
      <div id="tripod-headline" class="tripod-headline" aria-live="polite"></div>
      <p id="tripod-detail" class="tripod-detail"></p>
      <!-- What the phone can see, while it is looking. Hidden the rest of the
           time so a dead black rectangle never sits in the sheet implying a
           camera that is not open. The muted + playsinline pair is what lets
           it show at all on Android Chrome without going full-screen. -->
      <div id="tripod-camera" class="tripod-camera" hidden>
        <video id="tripod-preview" playsinline muted aria-label="What the camera can see"></video>
        <p id="tripod-camera-line" class="tripod-camera-line" aria-live="polite"></p>
        <!-- The shape of the sweep, not just its size. A jammed gimbal keeps
             the tally climbing and every photo is of the same wall; this is the
             only thing on the screen that can say so. -->
        <p id="tripod-camera-still" class="tripod-camera-still" aria-live="polite" hidden></p>
      </div>
      <div class="tripod-tally">
        <span id="tripod-tally-spots"></span>
        <span id="tripod-tally-photos"></span>
      </div>
      <!-- Every spot in hand, and the way to throw one away. A sweep that
           photographed a cupboard used to cost the whole capture to fix. -->
      <ul id="tripod-spot-list" class="tripod-spot-list" hidden></ul>
      <!-- Only ever shown when saving FAILED. A capture that is safely stored
           says nothing, because "your work is saved" is the claim this repo
           keeps making without earning it. -->
      <p id="tripod-storage" class="tripod-blocked" hidden></p>
      <div id="tripod-measure" class="tripod-measure" hidden>
        <div class="tripod-measure-q">${escapeHtml(DISTANCE_PROMPT.question)}</div>
        <p class="tripod-detail">${escapeHtml(DISTANCE_PROMPT.why)} ${escapeHtml(DISTANCE_PROMPT.how)}</p>
        <div class="tripod-measure-row">
          <label class="tripod-unit" for="tripod-metres">
            <input id="tripod-metres" type="number" inputmode="numeric" min="0" max="25" step="1" autocomplete="off">
            <span>metres</span>
          </label>
          <label class="tripod-unit" for="tripod-centimetres">
            <input id="tripod-centimetres" type="number" inputmode="numeric" min="0" max="99" step="1" autocomplete="off">
            <span>centimetres</span>
          </label>
        </div>
        <p id="tripod-measure-echo" class="tripod-measure-echo" aria-live="polite"></p>
        <p class="tripod-measure-unit">${escapeHtml(DISTANCE_PROMPT.unitNote)}</p>
        <button id="tripod-measure-save" type="button" class="tripod-wide-btn">${escapeHtml(DISTANCE_PROMPT.save)}</button>
        <button id="tripod-measure-skip" type="button" class="tripod-plain-btn">${escapeHtml(DISTANCE_PROMPT.skip)}</button>
      </div>
      <div id="tripod-size" class="tripod-size" hidden>
        <b id="tripod-size-headline"></b>
        <span id="tripod-size-detail"></span>
      </div>
      <button id="tripod-measure-open" type="button" class="tripod-plain-btn" hidden>${escapeHtml(DISTANCE_PROMPT.reopen)}</button>
      <button id="tripod-camera-on" type="button" class="tripod-wide-btn" hidden>${escapeHtml(CAMERA_ON_LABEL)}</button>
      <button id="tripod-add" type="button" class="tripod-plain-btn" hidden></button>
      <button id="tripod-send" type="button" class="tripod-wide-btn" hidden></button>
      <p id="tripod-blocked" class="tripod-blocked" hidden></p>
      <div class="place-sheet-actions">
        <button id="tripod-primary" type="button" class="place-confirm"></button>
        <button id="tripod-close" type="button">Close</button>
      </div>
    </div>`
  document.body.appendChild(sheet)

  const introEl = sheet.querySelector<HTMLElement>('#tripod-intro')!
  const stepEl = sheet.querySelector<HTMLElement>('#tripod-step')!
  const dotsEl = sheet.querySelector<HTMLElement>('#tripod-dots')!
  const headlineEl = sheet.querySelector<HTMLElement>('#tripod-headline')!
  const detailEl = sheet.querySelector<HTMLElement>('#tripod-detail')!
  const cameraEl = sheet.querySelector<HTMLElement>('#tripod-camera')!
  const previewEl = sheet.querySelector<HTMLVideoElement>('#tripod-preview')!
  const cameraLineEl = sheet.querySelector<HTMLElement>('#tripod-camera-line')!
  const cameraStillEl = sheet.querySelector<HTMLElement>('#tripod-camera-still')!
  const spotListEl = sheet.querySelector<HTMLElement>('#tripod-spot-list')!
  const storageEl = sheet.querySelector<HTMLElement>('#tripod-storage')!
  const recoveredEl = sheet.querySelector<HTMLElement>('#tripod-recovered')!
  const recoveredHeadlineEl = sheet.querySelector<HTMLElement>('#tripod-recovered-headline')!
  const recoveredKeepBtn = sheet.querySelector<HTMLButtonElement>('#tripod-recovered-keep')!
  const recoveredDropBtn = sheet.querySelector<HTMLButtonElement>('#tripod-recovered-drop')!
  const tallySpotsEl = sheet.querySelector<HTMLElement>('#tripod-tally-spots')!
  const tallyPhotosEl = sheet.querySelector<HTMLElement>('#tripod-tally-photos')!
  const measureEl = sheet.querySelector<HTMLElement>('#tripod-measure')!
  const metresInput = sheet.querySelector<HTMLInputElement>('#tripod-metres')!
  const cmInput = sheet.querySelector<HTMLInputElement>('#tripod-centimetres')!
  const echoEl = sheet.querySelector<HTMLElement>('#tripod-measure-echo')!
  const saveBtn = sheet.querySelector<HTMLButtonElement>('#tripod-measure-save')!
  const skipBtn = sheet.querySelector<HTMLButtonElement>('#tripod-measure-skip')!
  const reopenBtn = sheet.querySelector<HTMLButtonElement>('#tripod-measure-open')!
  const sizeEl = sheet.querySelector<HTMLElement>('#tripod-size')!
  const sizeHeadlineEl = sheet.querySelector<HTMLElement>('#tripod-size-headline')!
  const sizeDetailEl = sheet.querySelector<HTMLElement>('#tripod-size-detail')!
  const cameraOnBtn = sheet.querySelector<HTMLButtonElement>('#tripod-camera-on')!
  const addBtn = sheet.querySelector<HTMLButtonElement>('#tripod-add')!
  const sendBtn = sheet.querySelector<HTMLButtonElement>('#tripod-send')!
  const blockedEl = sheet.querySelector<HTMLElement>('#tripod-blocked')!
  const primaryBtn = sheet.querySelector<HTMLButtonElement>('#tripod-primary')!
  const closeBtn = sheet.querySelector<HTMLButtonElement>('#tripod-close')!

  /**
   * The echo under the two boxes: the reading restated, and the same length in
   * feet.
   *
   * The feet half is the only check that catches the failure this whole entry
   * is shaped around. A distance given in feet is arithmetically indetectable
   * downstream — a room 3.28x too big is a perfectly self-consistent room — so
   * the number is read back in the unit that would be wrong, where the person
   * holding the tape can see it disagree.
   */
  const renderEcho = () => {
    const reading = readSpotDistance(metresInput.value, cmInput.value)
    if (reading.ok) {
      echoEl.textContent = spotDistanceEcho(reading)
      echoEl.dataset.tone = 'ok'
      saveBtn.disabled = false
      return
    }
    echoEl.textContent = reading.empty ? '' : reading.reason
    echoEl.dataset.tone = reading.empty ? '' : 'warn'
    saveBtn.disabled = true
  }

  const render = () => {
    const guidance = stationGuidance(state)
    const verdict = finishVerdict(state)
    const done = state.spots.length
    // The measurement is asked once, at the first pause after the second spot,
    // and it takes the screen while it is being asked: both answers are one
    // tap, and leaving "carry on" visible beside them is how a question gets
    // answered by accident.
    const asking = shouldAskDistance(state)

    // The "why more than one spot" note is worth the whole top of the sheet
    // before the first spot exists, and is in the way after: from spot two on,
    // the operator is standing in a room holding a tripod and needs the step,
    // not the rationale they have already acted on. It comes back if the
    // capture is reset, which is the only time it is unread again.
    introEl.hidden = done > 0
    stepEl.textContent = guidance.step
    headlineEl.textContent = guidance.headline
    headlineEl.dataset.tone = guidance.tone
    detailEl.textContent = guidance.detail

    // One marker per planned spot, filled in as they are captured. The count
    // is the plan, not the photos: this is the row that answers "how much of
    // this is left to carry the tripod through".
    dotsEl.replaceChildren(...Array.from({ length: state.target }, (_, i) => {
      const li = document.createElement('li')
      li.textContent = String(i + 1)
      // Nothing is marked active while the tripod is being carried: no spot is
      // being worked then, and lighting up the next one contradicts the title
      // above it, which is still reporting the spot that just finished.
      const working = state.phase === 'ready' || state.phase === 'sweeping'
      li.dataset.state = i < done ? 'done' : i === done && working ? 'active' : ''
      return li
    }))

    tallySpotsEl.textContent = `${done} of ${state.target} spots`
    const photos = totalPhotos(state)
    tallyPhotosEl.innerHTML = `<b>${photos}</b> photo${photos === 1 ? '' : 's'}`

    measureEl.hidden = !asking || recovered !== null
    if (asking && recovered === null) renderEcho()

    // What this capture will know about its own size, said the moment the
    // answer exists and again on the screen that sends it — the last point at
    // which "nothing measured this" can still be acted on.
    const size = sizeVerdict(state)
    const showSize = state.measurement !== null && (state.phase === 'move' || state.phase === 'done')
    sizeEl.hidden = !showSize
    sizeEl.dataset.tone = size.trueToSize ? 'ok' : 'plain'
    sizeHeadlineEl.textContent = size.headline
    sizeDetailEl.textContent = size.detail

    // The way back from a skip. Offered rather than nagged: the question has
    // been answered, and this is the door left open beside the answer.
    reopenBtn.hidden = asking || state.phase === 'done' || state.measurement?.kind !== 'skipped'

    // The recovery banner outranks the measurement question: someone who has
    // just been handed back two spots has to know what they are before they are
    // asked to measure between them.
    recoveredEl.hidden = recovered === null
    if (recovered) {
      recoveredHeadlineEl.textContent =
        recoveryHeadline(recovered.spots, recovered.photos, recovered.savedAt, Date.now())
    }

    // The spots in hand, each with the way to throw it away. Hidden during a
    // sweep — photos are landing, and `state.spots` is not what is changing.
    const listable = canDropSpots(state) && !asking && recovered === null
    spotListEl.hidden = !listable
    // Emptied rather than left in place when it goes away: a hidden list still
    // has its rows, and the next thing to reveal it — or anything reading the
    // page aloud — would find a spot that has just been thrown away.
    if (!listable) spotListEl.replaceChildren()
    if (listable) {
      spotListEl.replaceChildren(...state.spots.map((spot, i) => {
        const li = document.createElement('li')
        const label = document.createElement('span')
        label.textContent = spotSummary(i, spot.photos)
        li.append(label)
        if (confirmDrop === i) {
          // The count that is about to be lost, then the two answers. A single
          // tap must not be able to destroy a sweep somebody walked to.
          const q = document.createElement('span')
          q.className = 'tripod-drop-q'
          q.textContent = dropSpotConfirm(i, spot.photos)
          const yes = document.createElement('button')
          yes.type = 'button'
          yes.className = 'tripod-drop-yes'
          yes.textContent = DROP_SPOT_CONFIRM_LABEL
          yes.addEventListener('click', () => discardSpot(i))
          const no = document.createElement('button')
          no.type = 'button'
          no.className = 'tripod-drop-no'
          no.textContent = DROP_SPOT_CANCEL_LABEL
          no.addEventListener('click', () => { confirmDrop = null; render() })
          li.append(q, yes, no)
        } else {
          const drop = document.createElement('button')
          drop.type = 'button'
          drop.className = 'tripod-drop-btn'
          drop.textContent = DROP_SPOT_LABEL
          drop.setAttribute('aria-label', `${DROP_SPOT_LABEL} ${spotSummary(i, spot.photos)}`)
          drop.addEventListener('click', () => { confirmDrop = i; render() })
          li.append(drop)
        }
        return li
      }))
    }

    // Said only when it is false. A capture that cannot be written down is
    // still a capture — it is just one that a locked screen can end.
    const unsaved = persisted === false && state.spots.length > 0 && state.phase !== 'done'
    storageEl.hidden = !unsaved
    storageEl.textContent = unsaved
      ? 'This capture is only in this tab — it could not be saved on this phone, so closing the app or reloading would lose it. Send it before you stop.'
      : ''

    const sweeping = state.phase === 'sweeping'

    // The preview is the honest half of the tally: it is on screen exactly
    // while a camera is open, and the line under it counts photos that have
    // been encoded and banked, not shutter clicks.
    cameraEl.hidden = !(sweeping && cameraLive)
    if (sweeping && cameraLive) paintCameraLine()

    // Offered exactly when a sweep is running and nothing is photographing it:
    // after a refusal, after a stall, and on a sheet re-opened mid-sweep. Never
    // beside a live camera, where it would read as a second shutter.
    cameraOnBtn.hidden = asking || !sweeping || cameraLive || recovered !== null

    // Still the import path, and still available during every sweep. It is the
    // way back from a refused camera and the way to finish a capture whose
    // photos were taken on something else, so it is never the camera's
    // replacement and never hidden by it — only its wording changes, so that
    // during a live sweep it does not read as the thing to press.
    addBtn.hidden = asking || !sweeping || recovered !== null
    addBtn.textContent = state.pending === 0
      ? "Add this spot's photos"
      : cameraLive
        ? `Add photos from the gallery too — ${state.pending} so far`
        : `Add more — ${state.pending} from this spot`

    sendBtn.hidden = asking || sending || state.phase === 'done' || !verdict.ok || recovered !== null
    sendBtn.textContent = `Send ${done} spots as one capture`

    primaryBtn.hidden = asking || sending || guidance.primary === null || recovered !== null
    primaryBtn.textContent = guidance.primary ?? ''
    closeBtn.textContent = state.phase === 'done' ? 'Close' : 'Continue later'

    // The refusal belongs on the screen where stopping is the live question —
    // the tripod is down, the sweep is finished, and "can I call it a day?" is
    // exactly what is being asked. Elsewhere it is stale advice, and it is the
    // short form because the long one is already on screen, four lines up.
    const blocked = notice ?? (!verdict.ok && state.phase === 'move' ? verdict.short : null)
    blockedEl.textContent = blocked ?? ''
    blockedEl.hidden = blocked === null
  }

  /**
   * The two lines under the preview: how many photos, and whether the view is
   * still moving.
   *
   * Repainted on its own timer as well as on every banked frame, because the
   * thing it has to be able to say is that NOTHING is happening — and a screen
   * that only redraws when a photo arrives cannot say that. The count is read
   * off the camera, which counts encodes that produced bytes.
   */
  const paintCameraLine = () => {
    cameraLineEl.textContent = sweepCountLine(camera.captured)
    const still = sweepMotionNotice(camera.viewStillMs)
    cameraStillEl.textContent = still ?? ''
    cameraStillEl.hidden = still === null
  }

  /**
   * A once-a-second repaint while the camera is open, and only then.
   *
   * Cleared in releaseCamera, so it cannot outlive the stream it reports on.
   */
  let cameraTicker: ReturnType<typeof setInterval> | null = null

  /**
   * Write the capture down.
   *
   * Called at every point the set of finished spots or the measurement changes,
   * and never during a sweep: the photos landing in `pendingFiles` belong to a
   * sweep nobody has watched finish, and storing them would let a restore bank
   * a spot the operator never accepted (see tripod-persistence.ts).
   *
   * `spot` is the one record that is new, if any — passing it is what keeps a
   * save O(1) instead of rewriting every spot's photos each time.
   */
  const persist = (spot?: { id: string, files: File[] }) => {
    // Nothing is written on a read-only page (MAIN10-2).
    if (readOnly) return
    const meta = tripodMetaOf(state, spotKeys, Date.now())
    void saveTripodCapture(meta, spot).then(ok => {
      // Only ever downgrades within a capture: one failed write means the
      // stored copy is already behind, whatever the next one does.
      if (persisted !== false) persisted = ok
      if (!ok) render()
    })
  }

  /**
   * Give the shared file input back.
   *
   * The claim is taken when "Add this spot's photos" is tapped and used to be
   * given up only when a pick actually came back — so a CANCELLED picker left
   * it held, and the next thing to open that same input had its files
   * swallowed by a sweep that was already over. Measured 2026-08-30: with the
   * sheet closed, choosing a video on the upload card uploaded nothing, and
   * the explanation was written onto a sheet nobody could see.
   *
   * Called wherever the sweep that took the claim stops being the thing on
   * screen. Never while a picker is genuinely open — the sheet is behind it,
   * so none of these can be reached until it closes.
   */
  const releaseIntake = () => { pendingPhotoIntake = null }

  /** Forget the capture, in memory and on disk. Every ending goes through here. */
  const resetCapture = () => {
    releaseIntake()
    state = createStationCapture()
    spotFiles = []
    spotKeys = []
    pendingFiles = []
    recovered = null
    confirmDrop = null
    persisted = null
    metresInput.value = ''
    cmInput.value = ''
    notice = null
    if (!readOnly) void clearTripodCapture()
  }

  /**
   * Throw one spot away — the photos with it, in memory and on disk.
   *
   * The gates are not touched, which is the point: `dropSpot` puts the state
   * back to what it would have been if that sweep had never happened, so a
   * capture that falls under three spots goes back to refusing to send, and a
   * measurement that was about a spot which no longer exists is asked for
   * again. Nothing here has to remember to keep them honest.
   */
  const discardSpot = (index: number) => {
    if (index < 0 || index >= state.spots.length) return
    const key = spotKeys[index]
    const before = state.spots.length
    state = dropSpot(state, index)
    if (state.spots.length === before) return   // refused; change nothing else
    spotFiles = spotFiles.filter((_, i) => i !== index)
    spotKeys = spotKeys.filter((_, i) => i !== index)
    confirmDrop = null
    notice = null
    if (key && !readOnly) void deleteTripodSpot(key)
    if (state.spots.length === 0) {
      // Nothing left to store, and an empty meta record would be recovered as
      // a capture on the next open.
      if (!readOnly) void clearTripodCapture()
      persisted = null
    } else {
      persist()
    }
    render()
  }

  /**
   * Put back whatever the last session left behind.
   *
   * Runs once, at mount, before the sheet has ever been opened, so the card is
   * already carrying a real capture the first time it is tapped. The state is
   * built from the FILES that came back rather than from the numbers in the
   * record — see restoreTripodCapture — so a partial write cannot produce a
   * sheet that counts spots it cannot upload.
   */
  const restore = async () => {
    const stored = await loadTripodCapture()
    if (!stored) return
    const back = restoreTripodCapture(stored.meta, stored.banks)
    if (!back) {
      // Meta with no usable photos behind it. Nothing to offer, and leaving it
      // there would make every future open try again. A read-only page leaves it
      // alone: the record may be the writer's capture, and this page only reads (MAIN10-2).
      if (!readOnly) void clearTripodCapture()
      return
    }
    // A capture in progress in THIS tab outranks anything on disk: the operator
    // is standing in a room with a tripod, and replacing what they are doing
    // with something from an hour ago would be the worst possible moment.
    if (state.spots.length > 0 || state.phase !== 'ready' || pendingFiles.length > 0) return
    state = back.state
    spotFiles = back.spotFiles
    spotKeys = back.spotKeys
    spotSeq = spotKeys.length
    persisted = true
    recovered = {
      spots: back.spotFiles.length,
      photos: back.spotFiles.reduce((n, files) => n + files.length, 0),
      savedAt: back.savedAt,
    }
    render()
  }

  /**
   * The sheet's camera. One instance for the whole capture, re-opened per
   * sweep — a second one could hold the device against the first.
   *
   * Its frames go exactly where the gallery picker's do: onto `pendingFiles`,
   * through `addPhotos`, committed by `endSweep`. Nothing downstream of this
   * closure can tell which of the two took a photo, which is why the uploader,
   * the spot labelling and the refusals all still work untouched.
   */
  const camera = new SweepCamera({
    onFrame: (file) => {
      pendingFiles = [...pendingFiles, file]
      state = addPhotos(state, 1)
      render()
    },
    onEnded: (reason, captured) => {
      cameraLive = false
      // The sweep itself is NOT ended here. The camera stopping is not the
      // operator deciding this spot is done, and ending the spot for them
      // would bank a sweep they never watched finish — so the phase stays
      // 'sweeping', the photos stay pending, and the line says what happened.
      notice = sweepEndNotice(reason, captured)
      render()
    },
  })

  /**
   * Close the camera. Every exit from a sweep goes through here.
   *
   * It redraws, because two of the four ways in here are not followed by a
   * render of their own — `pagehide` above all. Without it the sheet kept the
   * preview box and its "N photos taken from this spot" line on screen after
   * the stream was stopped, AND kept the button that reopens the camera
   * hidden: a page restored from the back/forward cache came back showing a
   * live camera that was not running, with no way to restart it. Measured
   * 2026-08-30 in headless Chromium — after a pagehide, both tracks read
   * 'ended' and `video.srcObject` was null while `#tripod-camera` was still
   * visible and `#tripod-camera-on` still hidden.
   *
   * The screen lock goes with it. See openCamera().
   */
  const releaseCamera = () => {
    camera.stop()
    cameraLive = false
    if (cameraTicker !== null) {
      clearInterval(cameraTicker)
      cameraTicker = null
    }
    void screenWakeLock.stop()
    render()
  }

  /**
   * Open the camera for the spot being swept.
   *
   * Always called straight out of a tap, because the permission prompt needs
   * that gesture, and it resolves long after the screen has redrawn — so the
   * only thing it does on the way back is report what happened.
   */
  const openCamera = () => {
    void camera.start(previewEl, currentSpot(state)).then(refusal => {
      cameraLive = refusal === null && camera.isRunning
      // Keep the screen up while the camera is banking frames, and only then.
      //
      // This is the most unattended capture in the app — the screen one step
      // back says "step out of the way", and nobody touches the phone again
      // until the sweep is over. The AR path already holds this lock for the
      // same reason, after a gimbal dome scan produced 0 keyframes across 10
      // converged positions because the screen locked partway through
      // (src/capture/wake-lock.ts). The same thing ends a sweep here: Android
      // backgrounds Chrome on lock, and a hidden page banks nothing
      // (sweep-cadence.ts's `hidden` branch). Measured 2026-08-30: a live
      // sweep with the camera open and six photos banked had requested zero
      // screen locks.
      //
      // The one lock is shared with the AR session, which is safe because the
      // two cannot run together — the tripod card lives on the start screen,
      // and starting AR removes it. `start()` is idempotent and `stop()` is a
      // no-op when nothing was acquired.
      if (cameraLive) void screenWakeLock.start()
      // The stillness line has to be able to appear while nothing else is
      // happening — that is the whole case it reports on.
      if (cameraLive && cameraTicker === null) {
        cameraTicker = setInterval(() => {
          if (cameraLive && state.phase === 'sweeping') paintCameraLine()
        }, 1000)
      }
      if (refusal) notice = refusal
      render()
    })
  }

  primaryBtn.addEventListener('click', () => {
    notice = null
    confirmDrop = null
    if (state.phase === 'ready') {
      state = beginSweep(state)
      // Opened from inside the tap, so the permission prompt is attributed to
      // a gesture. It resolves after the sheet has already redrawn as
      // 'sweeping': a refused camera leaves that screen exactly as it was
      // before this feature existed, with the import button and a sentence
      // saying why.
      openCamera()
    } else if (state.phase === 'sweeping') {
      // Before endSweep, so the count the sweep is judged on is final and no
      // frame can land in a spot that has already closed. The gallery's claim
      // on the shared input goes at the same moment and for the same reason:
      // a pick that comes back after this belongs to no sweep.
      releaseCamera()
      releaseIntake()
      const before = state.spots.length
      state = endSweep(state)
      // The files commit exactly where the count does. An empty sweep advances
      // nothing, so its (empty) pile is dropped and the spot stays open —
      // anything else would leave photos filed under a spot that does not
      // exist, which is the same lie in a different place.
      if (state.spots.length > before) {
        const key = newSpotKey(Date.now(), spotSeq++)
        spotFiles = [...spotFiles, pendingFiles]
        spotKeys = [...spotKeys, key]
        // Written the moment the count moves, and with exactly the photos the
        // count is of. This is the write the discarded tab cost: a spot that
        // exists only in a `let` is a spot Chrome may take at any moment.
        persist({ id: key, files: pendingFiles })
      }
      pendingFiles = []
    } else if (state.phase === 'move') state = nextSpot(state)
    render()
  })

  // Carrying on is an acknowledgement, not a change: the capture is already
  // restored, and this only takes the banner off the screen.
  recoveredKeepBtn.addEventListener('click', () => {
    recovered = null
    notice = null
    render()
  })

  // The other half of "obvious rather than silent". Someone who does not want
  // yesterday's half-capture must be able to say so in one tap, from the same
  // panel that told them about it.
  recoveredDropBtn.addEventListener('click', () => {
    resetCapture()
    render()
  })

  for (const box of [metresInput, cmInput]) box.addEventListener('input', renderEcho)

  saveBtn.addEventListener('click', () => {
    const reading = readSpotDistance(metresInput.value, cmInput.value)
    // Belt and braces: the button is disabled while the reading is not
    // acceptable, and a saved number that was never accepted would travel with
    // the capture as if it had been measured.
    if (!reading.ok) {
      renderEcho()
      return
    }
    notice = null
    state = recordDistance(state, reading.metres)
    if (state.spots.length > 0) persist()
    render()
  })

  skipBtn.addEventListener('click', () => {
    notice = null
    state = skipDistance(state)
    if (state.spots.length > 0) persist()
    render()
  })

  reopenBtn.addEventListener('click', () => {
    notice = null
    metresInput.value = ''
    cmInput.value = ''
    state = clearDistance(state)
    if (state.spots.length > 0) persist()
    render()
  })

  cameraOnBtn.addEventListener('click', () => {
    notice = null
    if (state.phase !== 'sweeping' || cameraLive) return
    openCamera()
    render()
  })

  addBtn.addEventListener('click', () => {
    notice = null
    // Claims the shared input for one pick. wireContentUpload()'s change
    // handler routes here instead of uploading while this is set.
    pendingPhotoIntake = (files) => {
      // The sweep this pick was opened for may be over by the time the picker
      // hands anything back — the picker was cancelled and the spot marked
      // finished, or the sheet was closed and something else opened the same
      // input. `addPhotos` already refuses outside a sweep; without the same
      // test HERE the two halves came apart, because `pendingFiles` was
      // appended to unconditionally while the count was not. The extra photos
      // then rode into whichever spot closed next, uncounted.
      //
      // Measured 2026-08-30 on this build: a sheet reading "12 photos from 3
      // spots" against a POST body carrying 15 files and a 15-entry `stations`
      // list. The tally, the stored spot and the upload have to be the same
      // number or none of them is worth anything.
      if (state.phase !== 'sweeping') {
        notice = 'That sweep had already finished, so those photos were not added to it. '
          + 'Start the sweep at this spot and add them again.'
        render()
        return
      }
      const photos = files.filter(file => file.type.startsWith('image/'))
      if (photos.length === 0) {
        // Nothing was added, so nothing may look as if it was: the tally and
        // the sweep both stay exactly where they were.
        notice = 'Those were not photos, so this spot is unchanged. Pick the images the sweep took.'
      } else {
        pendingFiles = [...pendingFiles, ...photos]
        state = addPhotos(state, photos.length)
        if (photos.length < files.length) {
          notice = `${files.length - photos.length} file(s) were not photos and were left out.`
        }
      }
      render()
    }
    input.accept = PHOTO_ACCEPT
    input.click()
  })

  sendBtn.addEventListener('click', () => {
    notice = null
    const verdict = finishVerdict(state)
    if (!verdict.ok) {
      notice = `${verdict.headline}. ${verdict.detail}`
      render()
      return
    }
    if (sending) return

    // Handing the files back to the one uploader, rather than posting them
    // here: that handler already knows the Place target, the endpoint, the
    // progress percentage and every failure message. DataTransfer is how a
    // File[] becomes an input's FileList; if it is missing, say so instead of
    // pretending the capture went anywhere.
    if (typeof DataTransfer === 'undefined') {
      notice = 'This browser will not let the app hand the photos to the uploader. Use the upload card on the start screen and pick all of the spots’ photos together.'
      render()
      return
    }

    // What is new is what goes WITH them. The photos used to leave as one flat
    // set with no record of which spot each came from, so a capture the app
    // made itself was indistinguishable from a bag of holiday snaps: the
    // server could not refuse one taken from a single spot, and had nothing to
    // size the room with. Both ride on the same request as the photos.
    const frames = planStationFrames(spotFiles)
    const spots = spotFiles.length
    const size = sizeVerdict(state)
    sending = true
    pendingUploadExtras = {
      stations: stationsFor(frames),
      knownDistances: knownDistancesFor(state.measurement, spots),
      successLine: frameCount =>
        `Sent — ${frameCount || frames.length} photos from ${spots} spots. ${size.headline}.`,
      settle: (ok, message) => {
        sending = false
        // The capture has landed, so the copy on this phone is no longer the
        // only one — and keeping it would mean every sent capture's photos
        // stayed on the device forever. A failed send keeps everything.
        if (ok && !readOnly) void clearTripodCapture()
        // A refused or failed upload registered nothing, so nothing may look
        // as though it did: the capture stays exactly where it was, with the
        // same Send button and the same photos still in hand.
        notice = ok ? null : message
        if (ok) state = finishCapture(state)
        render()
      },
    }
    // The sheet is over the progress line under the cards, so it says the same
    // thing itself rather than leaving a screen with every button gone.
    notice = `Sending ${frames.length} photos from ${spots} spots…`
    const transfer = new DataTransfer()
    for (const file of filesFor(frames)) transfer.items.add(file)
    input.files = transfer.files
    render()
    input.dispatchEvent(new Event('change'))
  })

  closeBtn.addEventListener('click', () => {
    sheet.hidden = true
    // Focus goes back to Home's Tripod, not to the page top.
    document.getElementById('home-way-tripod')?.focus()
    // The sheet is gone, so nothing is showing what the camera sees — leaving
    // it open would be a phone quietly filming a room with its preview closed,
    // and it is also what makes the next open fail.
    releaseCamera()
    releaseIntake()
    confirmDrop = null
    if (state.phase !== 'done') {
      // Closing part-way through is "continue later", and it now means it: the
      // finished spots are on disk, so this is the one path that got worse when
      // a tab was discarded and is now the same as any other pause.
      render()
      return
    }
    // Only a sent capture resets.
    resetCapture()
    render()
  })

  // The last way out. A page being discarded or navigated away from still
  // holds the camera until something stops it, and on Android that is the
  // state that makes the next open time out.
  addEventListener('pagehide', releaseCamera)

  const open = () => {
    notice = null
    render()
    sheet.hidden = false
    // Into the dialog, so a screen reader announces it. Close returns focus to the card.
    sheet.querySelector<HTMLElement>('.place-sheet-title')?.focus()
  }

  // Home's Tripod and Use a tripod. requestPlaceSelection is only wired deep inside main(), after the secure-context
  // check, so an early tap (or an insecure page) must still reach the loop rather than dying silently. A read-only page
  // is the exception: it opens no sweep, not even then (MAIN10-1, MAIN10-2).
  homeWays.tripod = () => {
    if (requestPlaceSelection) requestPlaceSelection(open, 'tripod')
    else if (!readOnly) open()
  }

  render()
  // After the first render, so a phone with slow storage shows the sheet's
  // start screen rather than nothing, and the recovered capture replaces it a
  // moment later with the banner saying where it came from.
  void restore()
}

function setCaptureBusy(busy: boolean): void {
  const btn = document.getElementById('capture-btn') as HTMLButtonElement | null
  if (!btn) return
  btn.classList.toggle('busy', busy)
  btn.disabled = busy
    btn.setAttribute('aria-busy', String(busy))
  btn.setAttribute('aria-disabled', String(busy))
}

function waitForTracking(provider: ARProvider, timeoutMs: number): Promise<boolean> {
  if (provider.isTracking()) return Promise.resolve(true)
  return new Promise((resolve) => {
    const started = performance.now()
    const tick = () => {
      if (provider.isTracking()) {
        resolve(true)
        return
      }
      if (performance.now() - started >= timeoutMs) {
        resolve(false)
        return
      }
      setTimeout(tick, 100)
    }
    tick()
  })
}

/**
 * The camera's own <video> element, when it has a frame worth measuring.
 *
 * The 8th Wall engine renders the getUserMedia stream into a <video>, which is
 * the same element the aspect diagnostic in `eighthwall.ts` reads. A
 * getUserMedia stream does not taint a canvas, so drawing it into an
 * OffscreenCanvas and reading the pixels back is allowed.
 *
 * Deliberately NOT the AR canvas. That is a WebGL surface without
 * `preserveDrawingBuffer`, so reading it outside a rAF callback — and this is
 * called from a 750 ms setInterval — returns a cleared buffer. It would report
 * black on a perfectly lit room, which is the precise false alarm this feature
 * must never raise. A native WebXR session has no accessible passthrough video
 * at all, so this simply returns null there and no lighting claim is made.
 */
function cameraLightSource(): HTMLVideoElement | null {
  const video = document.querySelector('video')
  if (!video) return null
  // HAVE_CURRENT_DATA. Before that, drawImage paints nothing and the frame
  // measures as pure black — indistinguishable from a dark room.
  if (video.readyState < 2 || video.videoWidth === 0) return null
  return video
}

/**
 * Show a pre-tap preflight verdict on the start screen.
 *
 * Reuses the two lines that screen already has for this — the Start button's
 * `.start-path-status` sub-label and `#ar-help` — rather than introducing an
 * overlay. `#ar-help` sits directly beside the cards that need no AR runtime,
 * which is where `routeToUpload` is pointing. It says what those paths ARE
 * rather than naming one: renderCaptureChoice() writes their labels per
 * subject, so preflight.ts, which has no subject, names none.
 */
function applyPreflightToStartScreen(verdict: PreflightVerdict): void {
  if (verdict.outcome === 'unavailable') {
    setStartButtonState('unavailable', verdict.headline)
  } else if (verdict.canScan) {
    // Reached only after an AR runtime was actually created (section 3), so
    // this is a good deal more than the API answering yes — enough to offer
    // "walk the room instead" to someone about to upload. Still not a promise:
    // if the session then fails, the start-failure path downgrades it above.
    scanCapability = 'available'
  }
  // `caveat` and not `canScan`: the case worth showing is a verdict that says
  // yes and should still be read — a browser advertising AR support on a device
  // with no AR service behind it. A phone that is simply going to work gets a
  // clean start screen.
  if (!verdict.caveat) return
  const help = document.getElementById('ar-help')
  if (help) {
    help.textContent = verdict.detail
    help.hidden = false
  }
}

/**
 * The headline of the pending verdict for a camera prompt nobody has answered
 * (cameraPendingVerdict() in src/ar/eighthwall.ts). PreflightVerdict has no field
 * that names the wait, so it is matched by headline. Keep the two in step.
 */
const CAMERA_WAIT_HEADLINE = 'Waiting for camera permission'

/**
 * Act on a verdict from the runtime's own first-frame watchdog.
 *
 * Capture controls are NOT disabled here, even on `'unavailable'`. The start()
 * catch disables them because AR provably failed; this verdict is inferred from
 * an absence on a timer, and a false positive there would tear down a working
 * session. Saying the true thing loudly, and leaving the controls alone, is the
 * asymmetry worth taking — and a late pose re-fires this with `'ready'`, which
 * is why the banner is cleared rather than left standing.
 */
function applyPreflightVerdict(
  verdict: PreflightVerdict,
  overlay: { setStatus(text: string, priority?: StatusPriority): void },
): void {
  // The camera prompt may still be open, so an earlier refusal on the overlay is
  // stale: say what is awaited. The first-frame wait has a different headline and
  // leaves the overlay alone.
  if (verdict.outcome === 'warming-up' && verdict.headline === CAMERA_WAIT_HEADLINE) {
    overlay.setStatus(CAMERA_WAIT_HEADLINE, 'sticky')
  }
  // A pending verdict says nothing either way, so the banner stays as it is.
  if (verdict.outcome === 'warming-up') return
  if (verdict.outcome === 'ready') {
    // Only take back a banner this function put up. The healthy path emits
    // 'ready' at the 5 s mark on every good session, and #permission-error-banner
    // is shared — beginArSession() writes the motion/orientation denial notice
    // into it, which is still true and still worth reading after a pose arrives.
    if (preflightBannerShown) {
      const banner = document.getElementById('permission-error-banner')
      if (banner) banner.classList.add('is-hidden')
      preflightBannerShown = false
    }
    return
  }
  // 'sticky' because this is the answer to "why is nothing happening" and it
  // must survive the next 750 ms of scanner-tick chatter.
  overlay.setStatus(verdict.headline, 'sticky')
  if (verdict.routeToUpload) {
    showPermissionBanner(verdict.detail, verdict.headline)
    preflightBannerShown = true
  }
}

function shortName(filename: string): string {
  return filename.replace(/^\d+_/, '').replace(/\.glb$/, '')
}

/**
 * How long the 8th Wall engine gets to set `window.XR8` once xr.js has arrived.
 *
 * Generous on purpose. The `slam` chunk the page preloads (public/xr-slam.js) is
 * ~5.5 MB, and a slow phone link can take far longer than a short timer allows
 * to fetch it and for the engine to set XR8. The cost of
 * waiting too long is a slower fallback on a device that genuinely lacks the
 * engine; the cost of waiting too little is a scanner that refuses to start.
 */
const XR8_LOAD_TIMEOUT_MS = 90_000

/**
 * Ceiling on the whole 8th Wall wait, download included, on the page's own clock.
 * performance.now() starts with the page, and index.html requests xr.js during that
 * page load, so this is counted from the request to within the HTML parse. The
 * XR8_LOAD_TIMEOUT_MS window only starts once xr.js has arrived, so a request that
 * stalls without an error would otherwise never settle and the scanner would sit on
 * "Loading AR engine…". 150 s: about a minute for the 5.5 MB download on a slow link,
 * then the engine window. A stalled request settles as 'timeout' by then, which shows
 * the reload message.
 */
const XR8_OVERALL_TIMEOUT_MS = 150_000

/**
 * Wait for the 8th Wall engine, driven by xr.js's own state rather than a timer
 * started at the request. index.html marks the script `dataset.state`: 'loading',
 * then 'loaded' or 'error'. So:
 *  - while xr.js is still downloading, only the overall ceiling can end the wait;
 *  - an xr.js that fails to load is a real error, and falls back at once;
 *  - once it has arrived, the engine gets `timeoutMs` to set XR8;
 *  - and nothing waits past XR8_OVERALL_TIMEOUT_MS on the page clock.
 * It ends 'ready', 'failed' or 'timeout', never 'absent' (see XR8Load): that state is for a
 * page that does not wait at all.
 */
function waitForXR8(timeoutMs: number): Promise<XR8Load> {
  return new Promise((resolve) => {
    if (eighthWallLoaded()) {
      resolve('ready')
      return
    }
    const script = document.querySelector<HTMLScriptElement>('script[src="/xr.js"]')
    // Armed when xr.js stops loading. A page with no xr.js script (the mock) has
    // nothing to wait for, so its ceiling starts now.
    let armedAt: number | null = script?.dataset['state'] === 'loading' ? null : Date.now()
    // Poll as well as listen. `xrloaded` is a one-shot event, so a listener
    // attached after it fired never hears it — and the engine's own bootstrap
    // is async, which makes that race real rather than theoretical. The poll
    // makes arrival detectable however it happened.
    const poll = setInterval(() => {
      if (eighthWallLoaded()) {
        settle('ready')
        return
      }
      const state = script?.dataset['state']
      if (state === 'error') {
        console.warn('[main] xr.js failed to load — falling back')
        settle('failed')
        return
      }
      // The overall ceiling. It covers a download that is still 'loading' as well as an
      // engine that arrived and never set XR8, so a stalled request cannot hold the scanner.
      if (performance.now() >= XR8_OVERALL_TIMEOUT_MS) {
        console.warn(
          `[main] 8th Wall engine not ready ${XR8_OVERALL_TIMEOUT_MS} ms after page load — falling back.`,
        )
        settle('timeout')
        return
      }
      if (armedAt === null && state !== 'loading') armedAt = Date.now()
      if (armedAt !== null && Date.now() - armedAt >= timeoutMs) {
        console.warn(
          `[main] 8th Wall engine did not set XR8 within ${timeoutMs} ms of xr.js arriving — falling back.`,
        )
        settle('timeout')
      }
    }, 250)

    function settle(result: XR8Load) {
      clearInterval(poll)
      window.removeEventListener('xrloaded', onLoaded)
      resolve(result)
    }
    function onLoaded() {
      settle('ready')
    }
    window.addEventListener('xrloaded', onLoaded, { once: true })
  })
}

/** Whether the 8th Wall engine has set XR8 on this page. */
function eighthWallLoaded(): boolean {
  return typeof (window as unknown as Record<string, unknown>)['XR8'] !== 'undefined'
}

/**
 * The 8th Wall provider for a runtime that is taking over. "Loads" is `ready` and nothing else: waitForXR8 answers a
 * state, and `failed` and `timeout` are strings, so a test for truth lets them through. createEighthWallProvider waits
 * for the engine's `xrloaded` with no bound of its own, so asked for an engine that is not coming it never settles, and
 * neither does the start that is waiting for this.
 */
async function createEighthWallRuntime(): Promise<ARProvider> {
  if ((await waitForXR8(XR8_LOAD_TIMEOUT_MS)) !== 'ready') throw new Error('the AR engine did not load')
  return createEighthWallProvider()
}

/**
 * The web runtime a native session falls back to, in the same order the scanner uses when there is no native layer
 * (webRuntimeOrder): WebXR with 8th Wall behind it where the browser has an immersive session, else 8th Wall and then
 * WebXR. An app's WebView has no WebXR, so there it is 8th Wall. The 8th Wall configuration (xr.js, its load timeout,
 * its provider) is unchanged; native only chooses to wait for it later.
 */
async function createWebRuntimeProvider(): Promise<ARProvider> {
  if (webRuntimeOrder(null, await isImmersiveARSupported())[0] === 'webxr') {
    return new FallbackARProvider(await createWebXRProvider({ requireCameraImage: eighthWallLoaded }), createEighthWallRuntime)
  }
  try {
    return await createEighthWallRuntime()
  } catch (e) {
    console.warn('[main] 8th Wall init failed, falling back to WebXR:', e)
  }
  return createWebXRProvider()
}

/**
 * The runtime that is giving a session its poses and hits, in the words the `?debug=probe` line records as `rt`
 * (src/capture/probe-log.ts): `native` while the ARKit / ARCore session runs, and the web runtime that took over after a native
 * session failed to start, which createWebRuntimeProvider chooses between: `webxr` or `8thwall`. A page with no native layer is
 * whichever web runtime it chose at the start, or the one that took over from it (FallbackARProvider). `use8thWall` is set where
 * 8th Wall is chosen at the start, so it says nothing about a hand-over, and it used to be all this line asked, which called
 * every native run `webxr`.
 */
function probeRuntimeLabel(provider: ARProvider, use8thWall: boolean): 'native' | '8thwall' | 'webxr' {
  let running = provider
  if (running instanceof NativeARProvider) {
    const web = running.webRuntime()
    if (!web) return 'native'
    running = web
  }
  if (running instanceof FallbackARProvider) running = running.runtime()
  if (running instanceof WebXRProvider) return 'webxr'
  return use8thWall || running !== provider ? '8thwall' : 'webxr'
}

let _inferDialogTimer: ReturnType<typeof setTimeout> | null = null
/** #infer-dialog-title as index.html ships it: the title of a capture's result. */
const INFER_DIALOG_TITLE = 'Latest scan'

function showInferDialog(dets: Array<{ label: string; description: string; confidence: number; worldPos: { x: number; y: number; z: number } }>): void {
  const dialog = document.getElementById('infer-dialog')
  const body   = document.getElementById('infer-dialog-body')
  const close  = document.getElementById('infer-dialog-close')
  if (!dialog || !body) return

  if (!close?.dataset['bound']) {
    close?.addEventListener('click', () => hideInferDialog())
    if (close) close.dataset['bound'] = '1'
  }

  // Tap-to-dismiss: clicking anywhere on the dialog dismisses it
  if (!dialog.dataset['tapBound']) {
    dialog.addEventListener('click', (e) => {
      // Don't dismiss if user is scrolling the body content
      if (e.target === body || body.contains(e.target as Node)) return
      hideInferDialog()
    })
    dialog.dataset['tapBound'] = '1'
  }

  if (dets.length === 0) return

  // showProcessingResult() titles this dialog after a server action. A capture result is the
  // dialog's own content, so it gets the markup's own title back (FN-012).
  const title = document.getElementById('infer-dialog-title')
  if (title) title.textContent = INFER_DIALOG_TITLE

  // `label` and `description` come straight from the inference engine. A real VLM
  // (ollama/onnx) can emit angle brackets or stray markup, so they are set as text
  // nodes rather than interpolated into innerHTML — otherwise a reply containing
  // markup renders as a broken/blank row instead of the text the model returned.
  body.replaceChildren()
  for (const d of dets) {
    const p = d.worldPos

    const row = document.createElement('div')
    row.className = 'scan-signal-row'

    const head = document.createElement('div')
    head.className = 'scan-signal-head'
    const label = document.createElement('span')
    label.className = 'scan-signal-label'
    label.textContent = d.label
    const conf = document.createElement('span')
    conf.className = 'scan-signal-conf'
    conf.textContent = `${Math.round(d.confidence * 100)}%`
    head.append(label, conf)

    const desc = document.createElement('p')
    desc.className = 'scan-signal-desc'
    desc.textContent = d.description

    const pos = document.createElement('span')
    pos.className = 'scan-signal-pos'
    pos.textContent = `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`

    row.append(head, desc, pos)
    body.appendChild(row)
  }

  // Add a "tap to dismiss" hint at the bottom
  const hint = document.createElement('div')
  hint.className = 'scan-signal-hint'
  hint.textContent = 'tap to dismiss'
  body.appendChild(hint)

  dialog.classList.add('visible')

  if (_inferDialogTimer) clearTimeout(_inferDialogTimer)
  _inferDialogTimer = setTimeout(() => hideInferDialog(), 4000)
}

function hideInferDialog(): void {
  document.getElementById('infer-dialog')?.classList.remove('visible')
  if (_inferDialogTimer) { clearTimeout(_inferDialogTimer); _inferDialogTimer = null }
}

/**
 * Send a request to the server's /process-scan endpoint.
 *
 * Passes `filename` explicitly when this tab has one — the GLB it most
 * recently uploaded — rather than relying on `sessionId` alone to resolve it.
 * `store.sessionId` may be a `local-…` placeholder (no keyframe session was
 * ever opened, the common case for a plain export), and since
 * src/export/gltf.ts now writes `null` server-side for exactly that case, a
 * raw local id sent here could never match anything: `findFilenameBySessionId`
 * does a plain string comparison against the stored value, so a `local-…`
 * string sent by the client can never equal a stored `null`, and the request
 * would silently fall through to the server's "most recently uploaded by
 * anyone" fallback — reopening the cross-session misattribution this
 * function's `filename`-avoidance was originally written to prevent.
 * `filename` is an unambiguous identifier the server already accepts and
 * prefers over the `sessionId` lookup, so use it when we have it; `sessionId`
 * is still sent, filtered to the shape the server would actually recognize,
 * as a fallback for the case this tab has no filename yet.
 */
async function requestServerProcessing(action: string, store: DetectionStore, filename: string | undefined): Promise<void> {
  const overlay = setupStatusOverlay()
  overlay.setStatus(`Processing: ${action}…`)
  try {
    const resp = await fetch(apiUrl('/process-scan'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        filename,
        sessionId: isServerSessionId(store.sessionId) ? store.sessionId : undefined,
      }),
    })
    // A service worker that took the request offline answers 202 with no result in it. Reading that as a
    // result said "Done" over an undefined action (FN-011). The request is held and runs once back online.
    if (isQueuedOffline(resp)) {
      overlay.setStatus('Offline — processing request held\n• It runs when you are back online', 'sticky')
      return
    }
    if (!resp.ok) throw new Error(`/process-scan returned ${resp.status}`)
    const result = await resp.json() as { action: string; result: string }
    overlay.setStatus(`✓ Done\n• ${result.action}`)
    console.log('[process]', result)
    showProcessingResult(result)
  } catch (err) {
    overlay.setStatus('✕ Processing failed')
    console.error('[process]', err)
  }
}

function showProcessingResult(result: { action: string; result: string }): void {
  const dialog = document.getElementById('infer-dialog')
  const body   = document.getElementById('infer-dialog-body')
  const title  = document.getElementById('infer-dialog-title')
  if (!dialog || !body || !title) return

  title.textContent = `Server: ${result.action}`
  // textContent: the text is built from scan labels, which are model output and may carry markup.
  const text = document.createElement('div')
  text.className = 'scan-signal-text'
  text.textContent = result.result
  body.replaceChildren(text)
  dialog.classList.add('visible')
  if (_inferDialogTimer) clearTimeout(_inferDialogTimer)
  _inferDialogTimer = setTimeout(() => hideInferDialog(), 15_000)
}

main().catch((e: unknown) => {
  console.error('[main]', e)
  // Through the status line's own writer, so the hold applies to it as to every other write (FN-010).
  setupStatusOverlay().setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`, 'sticky')
  // Boot died. If it got as far as section 0 the button is enabled but its
  // handler leads nowhere; if it died before that it is still pulsing
  // "Preparing…" for a boot that will never finish. Either way, say so.
  setStartButtonState('unavailable', 'Start failed — reload the page')
})

// ─── The device's compass and the frame heading ─────────────────────────────────

/** What the device's compass last read (`updateGeoIndicator`): its bearing, its north and where: the frame heading is read from that north. */
let deviceNeedleFix: Pick<GeoFix, 'lat' | 'lng' | 'bearing' | 'bearingReference'> | null = null
/** The frame heading Developer tools shows (`setFrameHeadingNeedle`), as the calibration measured it, from magnetic north; null when none. */
let frameHeadingMagneticDeg: number | null = null

/**
 * A fix from the geo tracker. The camera no longer shows the compass or the address (the design's feature map: Cut),
 * but the frame heading is read against the north the device's compass turns from, so its bearing is kept.
 */
function updateGeoIndicator(fix: GeoFix): void {
  if (fix.bearing === null) return
  // A copy: the tracker hands over the same fix every time, changed. The frame heading is read again from the north
  // this one now turns from (G31).
  deviceNeedleFix = { lat: fix.lat, lng: fix.lng, bearing: fix.bearing, bearingReference: fix.bearingReference ?? null }
  if (frameHeadingMagneticDeg !== null) setFrameHeadingNeedle(frameHeadingMagneticDeg)
}

/**
 * The origin's heading as a compass bearing (wave 12, ticket 0001), now a row in Settings > About > Developer tools
 * (ticket 0007): set only after this scan commits an origin with a compass fix, and cleared when the calibration it
 * describes is dropped (`dropCalibrationDrawings`).
 *
 * `bearingDeg` is the page compass's (pairedCompass), so from magnetic north. It is read in the north the device's
 * compass turns from, so the two agree (G31, `inFixNorth`): turned to true with the declination at the fix where the
 * device shows Core Location's true heading (the iOS shell), and as it is where that is magnetic. It is read again each
 * time the device's compass turns, whose north can change. Where the model has no declination there and then it stays
 * magnetic beside a true device heading, and its words say so.
 */
function setFrameHeadingNeedle(bearingDeg: number | null): void {
  frameHeadingMagneticDeg = bearingDeg
  showFrameHeading(bearingDeg === null ? null : inFixNorth(bearingDeg, deviceNeedleFix, new Date()))
}

/** The frame heading's words (`setFrameHeadingNeedle`): none for null, else its bearing with its north. */
function showFrameHeading(shown: { deg: number, north: NorthReference } | null): void {
  // With its north, as every heading on the phone is (G31). A bearing that rounds up to 360 reads 0, as the compass
  // readout does (`formatCompassSpin`).
  frameHeadingLine = shown === null ? null : bearingWithNorth(shown.deg, shown.north)
}

// ─── Drawer geo-map (Leaflet, lazy init on first open) ─────────────────────────

// Types come from the already-vendored @types/leaflet rather than hand-rolled
// structural subsets (ADR 0001 — the same collapse foundation-updates/0005 and /0007 did).
let _geoMap: import('leaflet').Map | null = null
let _geoMapReady = false
let _currentMarker: import('leaflet').Marker | null = null

/**
 * Called by SessionHistory when the drawer opens.
 * Lazy-creates a Leaflet map, shows the current GPS fix, and plots
 * all server-side scan locations as markers.
 */
async function initDrawerGeoMap(fix: GeoFix | null): Promise<void> {
  // Dynamic import: Leaflet is bundled, but only fetched when the drawer first opens.
  let L: typeof import('leaflet')
  try {
    const [lib] = await Promise.all([
      import('leaflet'),
      import('leaflet/dist/leaflet.css'),
    ])
    L = lib
  } catch (e) {
    console.error('[geo-map] Leaflet load failed:', e)
    return
  }

  const container = document.getElementById('geo-map')
  const placeholder = document.getElementById('geo-map-placeholder')

  if (!container) return

  if (!_geoMapReady) {
    // Determine initial view center
    const center: [number, number] = fix ? [fix.lat, fix.lng] : [51.505, -0.09]
    const zoom = fix ? 16 : 3

    // The tiles are whatever the Scan server names, and none by default: pins on a blank canvas,
    // with a line saying so (src/geo/tile-source.ts, src/geo/basemap-layer.ts).
    const map = L.map(container, { zoomControl: false, attributionControl: true })
    map.setView(center, zoom)
    void import('./geo/basemap-layer')
      .then(({ attachBasemap }) => attachBasemap({ L, map }))
      .catch((e: unknown) => console.error('[geo-map] basemap load failed:', e))

    // Current location marker — custom pulsing dot
    if (fix) {
      const icon = L.divIcon({
        className: '',
        html: '<div class="scan-geo-marker-here"></div>',
        iconSize: [12, 12],
        iconAnchor: [6, 6],
      })
      _currentMarker = L.marker([fix.lat, fix.lng], { icon }).addTo(map)
    }

    _geoMap = map
    _geoMapReady = true

    if (placeholder) placeholder.classList.add('is-hidden')

    // Fetch + plot all stored scan locations: where each scan's world places it (as corrected on the map), with an arrow along
    // its heading and the heading's north in the popup (G28, G31, src/geo/scan-location-marker.ts).
    void fetch(apiUrl('/scan-locations'), { signal: AbortSignal.timeout(5000) }).then(async (r) => {
      if (!r.ok) return
      const locations = await r.json() as ScanLocationEntry[]
      for (const loc of locations) {
        const look = scanLocationMarker(loc)
        const scanIcon = L.divIcon({ className: '', html: look.html, iconSize: [look.size, look.size], iconAnchor: [look.size / 2, look.size / 2] })
        const marker = L.marker([loc.lat, loc.lng], { icon: scanIcon, title: look.title })
        // Text nodes, not markup: the address and the name are whatever a scan was labelled with. The first line is the one the
        // popup always had (popupFirstLine); the name and the heading go under it.
        const popup = document.createElement('div')
        const popupText = document.createElement('b')
        popupText.textContent = loc.address ?? loc.filename
        popup.append(popupText)
        for (const line of look.lines) {
          const el = document.createElement('div')
          el.textContent = line
          popup.append(el)
        }
        marker.bindPopup(popup, { maxWidth: 220 })
        marker.addTo(map)
      }
    }).catch(() => {/* server may be off */})
  } else if (_geoMap) {
    // Already created — just update current position if we have a fresh fix
    _geoMap.invalidateSize()
    if (fix && _currentMarker) {
      _currentMarker.setLatLng([fix.lat, fix.lng])
    }
    if (fix) _geoMap.setView([fix.lat, fix.lng], 16)
  }
}

/**
 * @param title Heading. Defaults to the permission wording because the original
 *   callers ARE permission denials — but this banner is also the surface for
 *   preflight verdicts, and a device that granted the camera and then produced
 *   no frame was being told "Permission Access Required". That sends someone to
 *   Settings to fix something that is not broken: `Camera status: hasStream`
 *   succeeded on every one of those runs.
 *
 *   A runtime failure passes its own title (beginArSession: "AR did not start").
 *   Each line of `message` is shown on its own line, and a leading bullet marker
 *   is dropped: this banner is plain text, and a raw bullet in it reads as a typo.
 */
function showPermissionBanner(message: string, title = 'Permission Access Required'): void {
  const banner = document.getElementById('permission-error-banner')
  const msgEl = document.getElementById('permission-error-msg')
  const titleEl = document.getElementById('permission-error-title')
  if (banner && msgEl) {
    msgEl.textContent = ''
    message.split('\n').forEach((line, i) => {
      if (i > 0) msgEl.append(document.createElement('br'))
      msgEl.append(line.replace(/^•\s*/, ''))
    })
    if (titleEl) titleEl.textContent = title
    banner.classList.remove('is-hidden')
  }
}

/** Why this page captures nothing, once disableCaptureControls has said so. */
let captureOffReason: string | null = null

/**
 * Disables the buttons that start or extend a capture — the only ones whose
 * static markup implies a live AR session is actually feeding them. Their
 * click handlers are wired in section 4, unconditionally, before `provider
 * .start()` runs — so without this a failed start left them fully
 * interactive and able to open a server session that no frame would ever
 * reach. `disabled` is enough on its own: browsers suppress click events,
 * including scripted ones, on a disabled <button>.
 *
 * Things and Finish (stop-scan-btn) are left alone: they don't need a running session, and what was captured before
 * the failure, if anything, can still be listed and saved. More's rows that capture read the reason
 * (`captureOff`) and say it.
 */
function disableCaptureControls(reason: string): void {
  // More's rows are built at each opening, and read it then.
  captureOffReason = reason
  for (const id of ['capture-btn', 'stream-btn']) {
    const btn = document.getElementById(id) as HTMLButtonElement | null
    if (!btn) continue
    btn.disabled = true
    btn.title = reason
  }
}
