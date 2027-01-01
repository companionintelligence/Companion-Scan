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
import { diagnostics, installDiagnostics, reportFailure } from './shared/diagnostics.ts'
import { createEighthWallProvider, EighthWallProvider, preloadSlamChunk } from './ar/eighthwall'
import { createNativeARProvider, NativeARProvider, type NativeSessionFailure } from './ar/native'
import { rememberRoomModel, roomModelOffered, roomModelWanted } from './ar/room-model.ts'
import { LIDAR_TRACKING_STATUS, lidarLayerOffered, lidarLayerWanted, lidarStopLine, rememberLidarLayer } from './ar/lidar-layer.ts'
import { LidarCloud } from './scene/lidar-cloud.ts'
import { roomPlanSurfaceCount } from './world/room-plan.ts'
import { probeNativeAR, scanARPlugin } from './ar/native-bridge'
import { buildForcedRuntime, chooseNativeRuntime, pageForcedRuntime, settleNativeProbe, webRuntimeOrder } from './ar/runtime-select'
import { FallbackARProvider } from './ar/fallback-provider'
import { createWebXRProvider, WebXRProvider, isImmersiveARSupported } from './ar/webxr'
import { pressedByXrPanel } from './ar/xr-session-panel'
import { gpuButton } from './ui/gpu-room.ts'
import './ui/gpu-room.css'
import { RoomPhotoViews, type AcceptedView } from './capture/room-photo-views'
import { RoomCheckpoints } from './capture/room-checkpoint.ts'
import { createHomeStitch, homeStitchSketch } from './capture/home-stitch.ts'
import { readDetail, photoDetail, type DetailSample, type DetailMap } from './capture/photo-detail.ts'
import { detailPanel, photoDownload } from './ui/fp/photo-checkpoint.ts'
import './ui/fp/photo-checkpoint.css'
import { RoomPass, passLabel } from './capture/room-pass.ts'
import { roomPassPanel } from './ui/fp/room-pass.ts'
import { RoomSweep } from './capture/room-sweep'
import { ReturnPass } from './capture/return-pass'
import { roomCoverage, type RoomCoverage } from './capture/room-coverage'
import { mountRescanGuide } from './ui/fp/rescan-guide.ts'
import './ui/fp/rescan-guide.css'
import './ui/fp/wrist.css'
import './ui/fp/finish-preview.css'
import { drawFinishPreview, finishMap, showFinishMap } from './ui/fp/finish-preview.ts'
import { keepRequestedShot } from './agents/scene-shot.ts'
import { mountSceneCompanion } from './agents/scene-companion.ts'
import { walkReview, type CaptureDiagnostic } from './agents/scene-client.ts'
import { connectWalkTags, readWalkTags, walkTag, type WalkTag } from './ar/walk-tags.ts'
import { walkFocus } from './ar/walk-focus.ts'
import { briefKind } from './shared/scene-tasks.ts'
import { finishMarkReady, placeSync } from './ui/place-sync.ts'
import { reviewPhoneSync, stillReviewed, SyncReviewChanged, type ReviewedSync } from './ar/floor-mark.ts'
import { mountPhoneSync } from './ui/phone-sync.ts'
import { mountSyncControls } from './ui/fp/sync-controls.ts'
import { ScanFrameEpochLog, MAX_CAPTURE_POSE_AGE_MS } from './ar/frame-epoch'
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
import { roomOrigin } from './project/shared-room.ts'
import { isGuestLink } from './ui/pair-entry.ts'
import type { OtherSignIns } from './ui/scan-pair.ts'
import { PHONE_PAIRED_EVENT } from './ui/scan-pair-dialog.ts'
import type { ShareHost } from './ui/fp/share.ts'
import { openSharedRoom, takeCaptureReturn } from './ui/fp/shared-room.ts'
import { mountKeyframeFrames, roomPhotos } from './ui/keyframe-consent-ui'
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
import { NoServerPhotoLines, ScanQualityMonitor, isFrameUnusable, uniformFrameStatus } from './capture/quality-monitor'
import type { FrameQuality, LightingLevel, QualitySnapshot } from './capture/quality-monitor'
import { cameraAllowed } from './ar/camera-access.ts'
import { probeVerdict, startFailureVerdict, type PreflightVerdict, type StartProblem } from './ar/preflight'
import { engineExpected, type XR8Load } from './ar/engine-state'
import type { CaptureProfile, RawDetection } from './inference/prompt.ts'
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
  FRAME_NOT_SYNCED_TEXT,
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
import { canEditPlace, placeOfThisPhone } from './project/place-list.ts'
import { serverAnsweredAt } from './project/server-problem.ts'
import type { CalibrationReferencePhoto, PlaceArea, RoomOutline, RoomPlanRoom, ScanReviewStatus, ScenePlane, Vec3 } from './world/types'
import { AROverlay } from './ui/overlay'
import { startFrameLoop } from './ui/frame-loop.ts'
import { writeStatus, type StatusPriority } from './ui/status-line'
import { SidePanel, type ExportOutcome } from './ui/panel'
import { SessionHistory } from './ui/history'
import { previousRunNotice } from './ui/previous-run'
import { renderFtueStatus, SIGN_IN_FAILED } from './ui/ftue-status'
import { followServerState } from './ui/no-server.ts'
import { mountStartPrivacyLink, openInAppSheet } from './ui/legal-notices.ts'
import { canKeepModels, deleteKeptModel, keepModel, keptModelPrefix, mountKeptModels, partialRoom, shareKeptModel } from './ui/kept-models.ts'
import { mountScanOutbox } from './ui/scan-outbox-ui.ts'
import { deviceModelSource } from './ui/fp/device-model.ts'
import { PhotoRecognition } from './capture/photo-recognition.ts'
import { createPhotoPreview } from './inference/preview.ts'
import { finishAfterPhotos } from './capture/photo-finish.ts'
import { finishTitle, openFinishSheet, type FinishAnswer, type FinishSheet } from './ui/fp/finish-sheet.ts'
import type { WalkKind } from './ui/fp/room-name.ts'
import { destinationHold, openScansOnPhone, rowGoesLater, rowRefused, rowTooLarge } from './ui/fp/scans-on-phone.ts'
import type { FootprintRoom } from './ui/fp/footprint.ts'
import { SETTINGS_COPY } from './ui/fp/settings-copy.ts'
import { downloadFile, installDownloadLinks } from './ui/fp/download-file.ts'
import { cantReach } from './ui/fp/share-copy.ts'
import { ROOM_ANSWER_MS, rowArea, rowPlace, rowRoom, SIGN_IN_WAIT, waitingRoomsOf, type ScanOutboxRecord, type UploadProgress } from './capture/scan-outbox.ts'
import { nativePositions } from './geo/native-position.ts'
import { initShellSignIn, systemBrowser } from './shared/shell-sign-in'
import { resumePortalSignIn } from './ui/portal-sign-in-dialog.ts'
import { openFirstRun, openServerSetUp, type FirstRunEnd } from './ui/fp/first-run.ts'
import { openCantStart } from './ui/fp/cant-start.ts'
import { openHelperAsk, openHelperProblem } from './ui/fp/helper-ask.ts'
import type { PageHandle } from './ui/fp/page.ts'
import { triedLines, type StartTried } from './ui/fp/problem-copy.ts'
import { openFirstHref, readOpenFirst, type OpenFirst, type OpenFirstRequest } from './shared/open-first.ts'
import { openSettingsScreen, readSuggestNearest, signInAgain, type SettingsScreenOptions } from './ui/fp/settings-screen.ts'
import { mountHome, type Home } from './ui/fp/home.ts'
import { HOME_COPY } from './ui/fp/home-copy.ts'
import { createHomeScreen, type HomeScreen, type PlacedFirst } from './ui/fp/home-screen.ts'
import type { WayId } from './ui/fp/home-copy.ts'
import { serverName } from './ui/fp/sign-in-page.ts'
import { mountCamera, eventToast, resultTapCloses, walkThings, type CameraHandlers, type CameraHud } from './ui/fp/camera.ts'
import { WALK_COPY, addedToast, discardBody, discardSavedLine, removedToast, sendingStopped, serverNotAnswering, signInAfterWalk, thingTitle } from './ui/fp/walk-copy.ts'
import { nameCategory, walkThingGroups } from './ui/fp/walk-things.ts'
import { askLeaveScan, askThingName, mountWalkMore, openSendingSheet, openThingCard, openThingsSheet, type ThingsSheetDeps, type WalkMore } from './ui/fp/walk-sheets.ts'
import { showToast } from './ui/fp/toast.ts'
import { confirmSheet } from './ui/fp/confirm.ts'
import { backStack } from './ui/fp/back-stack.ts'
import { openTripodPage, type TripodPage } from './ui/fp/tripod.ts'
import { buildingShape, ROOM_COPY } from './ui/fp/room-copy.ts'
import { openUploadPage, readVideoLength, type UploadPage } from './ui/fp/upload-page.ts'
import type { UploadKind } from './ui/fp/upload-copy.ts'
import { canFilm, filmCamera } from './capture/film-camera.ts'
import { TRIPOD_COPY } from './ui/fp/tripod-copy.ts'
import { sendIngest, type IngestProgress, type IngestRequest, type SaveTarget } from './capture/ingest-send.ts'
import { contextText } from './ui/fp/camera-copy.ts'
import { linedUpWith } from './ui/fp/marks-copy.ts'
import { COACH_COPY, HEADSET_COACH, Coach, SendingWatch, type CoachLine } from './capture/coach.ts'
import { FootprintTiles, footprintFloorY, gapDirection, toPlan, type FootprintSnapshot, type GapDirection, type GuideTile, type WallSegment } from './capture/footprint-tiles.ts'
import { LOW_CONFIDENCE } from './viewer/scan-health.ts'
import { segmentOfOutline } from './viewer/schematic-map.ts'
import { serverAddressLookup, serverBuilds3d, serverInferenceConcurrency, serverStages } from './shared/server-capabilities.ts'
import type { WaitingScan } from './project/home-model.ts'
import { roomForSave, type NewRoom } from './project/new-room.ts'
import { refreshAccountState, watchAccountState } from './ui/account-chip.ts'
import { HEADSET_STEPS, openHelp } from './ui/help-page.ts'
import { detectHere, LocalDetectionError, nativeDetection, modeCopy } from './inference/android.ts'
import { androidMode, apiBase, apiUrl, appHasNoServer, staticScanSite, capturePlaceRequest, captureSession, editorPath, isAndroidShell, isCapacitorShell, isDesktopShell, isNativeShell, SCAN_SERVER_CHANGE_EVENT, shellSessionReady } from './shared/api-base.ts'
import { leavePage } from './shared/portal-session.ts'
import { signedHref } from './shared/url-token.ts'
import { announceScanUploaded, exportToGLB, onScanUploaded, type UploadOutcome } from './export/gltf'
import { fetchPicture } from './shared/server-picture.ts'
import { isServerSessionId } from './shared/session-id.ts'
import { newClientId, newTakeId } from './shared/take-id.ts'
import { acquireScannerRole } from './shared/scanner-lock.ts'
import { captureCountFor, highestCaptureIndex, isSameCapture, isSameRecord } from './shared/capture-index.ts'
import { exportSessionSummary } from './export/summary'
import { addressAnswer, GeoTracker, inFixNorth, type GeoFix } from './geo/geo-tracker'
import { locationPermitted, walkLocation, type LocationAppState } from './geo/walk-location.ts'
import { osmCreditElement } from './geo/osm-credit.ts'
import { GeoSessionSampler } from './geo/session-seed.ts'
import { compassRuleFromSearch } from './geo/compass-heading'
import { bearingReferenceOf, bearingWithNorth, type NorthReference } from './geo/compass-heading.ts'
import { startNativeHeadingPoll } from './geo/native-heading'
import { scanLocationMarker, type ScanLocationEntry } from './geo/scan-location-marker'
import { bearingConventionFromSearch, compassSpinTerms, formatCompassSpin } from './world/geo'
import type { RtcBroadcaster } from './rtc/broadcaster'
import { WEBRTC_LIVE_ENABLED } from './rtc/feature'
import { walkLiveRoom } from './rtc/live-room.ts'
import { registerPWA } from './pwa'
import { installPageUploadQueue, RETRY_HELD_EVENT, type QueueNotice } from './page-upload-queue.ts'
import { PLACE_ACCESS_ENDED, legacyWalkAccess } from './shared/place-access.ts'
import { localCaptureOwner, startDestination, verifyDestination, destinationCurrent, destinationKnown, unansweredDestination, captureDestination, primeDestination, placeOwnerHeaders, type ScanDestination } from './shared/scan-destination.ts'
import { addBoundRoom, openScanOutbox } from './capture/scan-outbox-page.ts'
import { forgetWalks, type ForgetOptions } from './capture/walk-records.ts'
import { sayFramesFromBeforeLaunch, showQueueNotice } from './ui/queue-notice.ts'
import { keptWalkNotice, outboxNews, sayWhereSeen, storageNotice, type NoticePlaces } from './ui/seen-notice.ts'
import { forgetFramesFromBeforeLaunch } from './capture/held-frames.ts'
import { startFailedNotice, startRefusedNotice } from './ui/stream-status.ts'
import { isQueuedOffline } from './shared/offline-queue.ts'
import { installRemoteLog } from './debug/remote-log'
import { iconLabel, type LucideName } from './ui/icons'
import { thingIsUnsure, detectionPositionText, detectionDistanceText } from './ui/detection-facts.ts'
import { followTheme } from './ui/theme.ts'
import { followSystemBars } from './ui/system-bars.ts'
import { askSheet } from './ui/ask-sheet.ts'
import { readAgainAfter, rememberSavedScan, savedNews, syncNews, takeSavedScan, tallyLine, type SavedScan, type ScanTally } from './ui/scan-summary.ts'
import { addUploadedScan, problemCopy, readFirstFrame, readPlaceInventory, readPlaces, readScanTiles } from './ui/server-library.ts'
import { helperPlace } from './shared/place-link.ts'
import { signInHref } from './shared/sign-in-link.ts'
import { installKeyboardAvoidance } from './ui/keyboard'
import { checkServer, loginAsks } from './ui/server-setting.ts'
import { headsetImportsOnly } from './shared/pico.ts'
import { appShell, headsetGuidance, isComputerBrowser, isPicoHeadset, picoBrowserUrl } from './ui/platform-advice.ts'
import { AUTO_CAPTURE_KEY, NO_LIVE_HERE_SESSION_KEY, ONBOARDING_KEY, PLACE_SELECTION_SESSION_KEY, SCAN_ENDED_AT_KEY, TRIPOD_SEEN_KEY, UPLOADED_TAGS_KEY, WALK_ENDED_SESSION_KEY } from './shared/storage-keys'
import { foldedTagScans, keptFactsLine, sendTagEdit, tagEditOf, UploadedTags, type TagChange, type TagEditSender } from './scene/uploaded-tags.ts'
import { hasDebugFlag } from './shared/debug-flags'
import { formatPoseDelta, poseDelta } from './capture/pose-delta'
import { installProbeLog } from './capture/probe-log'
import { SweepCamera } from './capture/sweep-camera'
import { sweepEndNotice } from './capture/sweep-cadence'
import { restoreTripodCapture } from './capture/tripod-persistence'
import {
  deviceFromProbe,
  resolveCapture,
  withoutLiveCapture,
  type DeviceCapture,
} from './capture/capture-intent'
import { PERSON_CAPTURE_ENABLED } from './capture/person-capture-feature.ts'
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
/**
 * Opens Tripod, Video or Photos into the place Home shows, or refuses it with the notice on a read-only page. Null until
 * section 1 of main() has read the place.
 */
let requestPlaceSelection: ((afterSelection: () => void) => void) | null = null
/** Whether section 1 is still to read the place: not on an insecure page, nor once the boot has failed. */
let placeComing = window.isSecureContext
/** Tripod, Video or Photos tapped before the place was read: it opens once it has been. */
let wayOwed: (() => void) | null = null
/**
 * Starts the walk from the first run's Start (src/ui/fp/first-run.ts, A04), inside that tap. Set by section 0 of main();
 * null until then and on a page that returned before it. Resolves true once the camera runs, false when it did not.
 */
let startFirstWalk: (() => Promise<boolean> | null) | null = null
/** Tells the first run's Start how the walk went: called where AR starts and where it gives up. */
let settleFirstWalk: (started: boolean) => void = () => {}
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
/** Keep the scene choice in memory for this page, out of saved scans and the next launch. */
let captureProfile: CaptureProfile = 'home'
/** The place a helper's link asks this phone to scan into (0015), or null on every other visit. */
const helperProjectId = helperPlace(location.search)
/**
 * What Home's ways to scan run, set at the top of main(): the Video and Photos pages (openUpload) and the Tripod page
 * (openTripod). A walk is Scan a room's own handler (section 0 of main()).
 */
type SharedMode = 'room' | 'setup'
let requestedRoom: SharedMode | null = null
const homeWays: {
  sharedRoom(mode: SharedMode): void
  resumeShared?(): void
  connect?: () => void, upload?: (kind: UploadKind, room?: string | null) => void, tripod?: () => void, walk?: (tapped?: boolean) => void
} = { sharedRoom: mode => { requestedRoom = mode } }
/** Tripod's page while it is open (A27). */
let tripodPage: TripodPage | null = null
/** Whether the server builds rooms from a tripod: its report's colmap-poses stage, null until it answers (0014). */
let tripodStages: boolean | null = null
/** Video's or Photos' page while it is open (A28). */
let uploadPage: UploadPage | null = null
/** Whether the server builds rooms in 3D at all: null until its report answers and when it doesn't say (0014). */
let serverBuildsRooms: boolean | null = null
/** The way on Home that started the walk (0009): Finish names a room, the whole home or a thing by it. */
let walkKind: WalkKind = 'room'
/** The room the walk was started for from its Room page's Scan again (0011): Finish starts with its name. */
let walkRoomName: string | null = null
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

/** The page that says why a walk did not start (A32, src/ui/fp/cant-start.ts), while it is open. */
let cantStart: PageHandle | null = null
/** What this page tried, for that page's Details. Filled as section 3 of main() picks a runtime. */
const startTried: StartTried = { native: null, browser: false }
/** An AR runtime was started here and failed. It can't be started twice, so the next walk begins on a page loaded again. */
let startSpent = false
/**
 * A computer's browser that offers no immersive-ar session, as section 3 of main() finds. A walk is scanned on a phone, so
 * once one of these has said "Live scanning isn't available here" it is held to that for the visit (NO_LIVE_HERE_SESSION_KEY).
 */
let computerBrowser = false
/** What the address asked to open first (src/shared/open-first.ts), taken off it as the page loads. */
const openFirst = takeOpenFirst()

/** The capture status for a refused camera: an app's camera is turned on in its Settings, a page's in the browser. */
function cameraDeniedStatus(): string {
  return isNativeShell() ? '✕ Camera access denied\n• Turn it on in Settings' : '✕ Camera access denied\n• Allow it in browser settings'
}

async function main() {
  if (diagnostics.available) {
    installDiagnostics(isAndroidShell() ? 'android' : isCapacitorShell() ? 'ios' : isDesktopShell() ? 'desktop'
      : new URLSearchParams(location.search).get('ar') === 'webxr' ? 'webxr' : 'web')
    if (isCapacitorShell() && !isAndroidShell()) {
      try { void scanARPlugin()?.addListener('diagnostic', e => reportFailure(e.code)).catch(() => {}) } catch { /* optional bridge */ }
    }
  }
  // Camera frames kept from before the app was last opened are deleted, before anything that can fail or return: a
  // page that never gets as far as sending must not keep them either (src/capture/held-frames.ts).
  void forgetFramesFromBeforeLaunch().then(sayFramesFromBeforeLaunch)
  // The redesigned screens follow the phone's light or dark setting, or the choice saved in Settings, while the page
  // is open. The inline script in index.html set the first value before the first paint (src/ui/theme.ts).
  followTheme()
  followSystemBars()

  // Which page may write the scan store is settled first, before anything is wired (MAIN10-1; see
  // src/shared/scanner-lock.ts). The lock decision needs no store, so it runs here. Each write path
  // below is wired after it and a read-only page wires its path to refuse (see openWay()).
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
    // A helper's link asks its own question before the camera (askHelper), and nothing is theirs to set up here.
    // Back from the editor to Place settings (markPlaceSettingsBack()) comes from a Home the first run had left.
    : searchParams.has('mock') || searchParams.get('onboarding') === '0' || helperProjectId !== null
      || searchParams.get('placeSettings') === '1' ? 'skip'
    : 'first-run'
  const firstRunWelcome = searchParams.get('firstrun') === 'welcome'

  // Remote log mirror — inert unless armed via ?debug=remote or localStorage
  installRemoteLog()
  // Fields under the on-screen keyboard: publish the visible height and bring
  // the focused field back on screen (src/ui/keyboard.ts).
  installKeyboardAvoidance()

  // A read-only page refuses every start-screen tap, and the status line it used to say why in is
  // painted under #start-screen. So the start screen says it, from the start (F-17). Every refused
  // tap later says it again, through showReadOnlyNotice().
  if (readOnlyScanner) showStartScreenNotice(READ_ONLY_NOTICE)

  // Home (A06, A07), drawn into #start-screen before anything below wires a control on it.
  mountHomePage()
  // The camera during a walk (A09 to A12), hidden until Scan a room. Built before anything below looks up its buttons.
  mountCameraHud()
  // Tripod, Video and Photos need no AR runtime and the phones they exist for are the ones where the boot below gives
  // up, so they are wired before it can. Each opens into the place Home shows (requestPlaceSelection, section 1). A tap
  // before that is read is kept and where the boot gives up first they open with no place and the server files the
  // pictures without one. A read-only page opens none of them: each one writes.
  const openWay = (open: () => void): void => {
    if (requestPlaceSelection) requestPlaceSelection(open)
    else if (placeComing) wayOwed = open
    else if (!readOnlyScanner) open()
  }
  homeWays.upload = (kind, room) => openWay(() => openUpload(kind, room))
  let tripodEpoch = 0
  let ingestEpoch = 0
  globalThis.addEventListener(PLACE_ACCESS_ENDED, () => {
    tripodEpoch++
    ingestEpoch++
    tripodPage?.close()
    // Includes offline sends waiting for the next online event. An ordinary
    // token renewal does not end place access.
    uploadPage?.close()
    uploadPage = null
  })
  // Old links and a paused phone session must not open a headset's regular Android camera.
  homeWays.tripod = () => openWay(headsetImportsOnly() ? showWays : openTripod)
  // A way round a walk that could not start, asked for on the page before this one (A32).
  if (openFirst?.open === 'tripod') homeWays.tripod()
  else if (openFirst?.open === 'video' || openFirst?.open === 'photos') homeWays.upload(openFirst.open, openFirst.name)
  // A phone app with no Scan server shows only what works without one, and Home says there is none yet.
  followServerState(renderHome)
  // The phone apps' privacy policy, one tap from Home until Settings has it (src/ui/legal-notices.ts).
  mountStartPrivacyLink()
  // The models walks kept on this phone, when there are any (src/ui/kept-models.ts).
  mountKeptModels()
  installDownloadLinks(document)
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
  // One identity per AR run. Never fill an unknown identity with a later account.
  let walkDestination: Promise<ScanDestination | null> = Promise.resolve(null)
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
  let outboxOpening = false
  /** Settles once the outbox is open, or after 3 s without it: Home's first read asks it for the scans and rooms it holds. */
  let outboxOpened: Promise<unknown> = Promise.resolve()
  /**
   * Finish's save while it sends (saveWalk): the outbox's word that it had no room to keep the scan waits for the toast
   * after the save's reload.
   */
  let finishSending: { notKept: boolean } | null = null
  const openOutbox = (): void => {
    if (outboxOpening || readOnlyScanner || appHasNoServer()) return
    outboxOpening = true
    const opening = openScanOutbox({
      fetch: scanFetch,
      // The status line as before, then where the person is (CI-Engineering#614): over the camera or on Home. A scan
      // Finish's save couldn't keep is said by the toast after its reload, which would take a toast now away.
      notify: (notice) => {
        showQueueNotice(notice)
        if (finishSending && notice.type === 'offline-queue-failed') finishSending.notKept = true
        else sayOutboxNews(notice)
      },
      synced: (filename, objectIds, sync) => {
        announceScanUploaded(filename, objectIds)
        if (sync) showToast(document, syncNews(sync))
        void clearWalks()
      },
      withdrawn: (row) => { void clearWalks({ deleted: row }) },
    }).then((outbox) => {
      if (!outbox) return
      mountScanOutbox(outbox, openOutboxPage)
      scanOutbox = outbox
      outbox.subscribe(() => { void homeScreen?.refresh() })
      void homeScreen?.refresh()
      void clearWalks()
    })
    outboxOpened = Promise.race([opening, new Promise((resolve) => setTimeout(resolve, 3_000))])
  }
  openOutbox()
  // A phone app connects its first server without loading the page again (the first run, Home's Connect, Settings). The
  // outbox opens then, so the first walk is kept on the phone until that server has it, like every later one.
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, openOutbox)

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
  let firstWalkRequested = false
  /**
   * The first walk goes into the place that was picked, or the one Home opened, as every walk does (#964). A scan link names
   * its room too. With no place, the first save makes Home (decision 2).
   */
  const chooseFirstDestination = (): void => {
    if (!selectedProject || searchParams.get('project') !== selectedProject.projectId) return
    const area = selectedProject.areas?.find(a => a.areaId === searchParams.get('room') && a.kind !== 'site')
    selectedAreaId = area?.areaId ?? null
    walkRoomName = area?.name ?? null
  }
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
  /** The page that says it (A32): the engine did not load, or this phone has nothing to scan with. */
  let arRuntimeProblem: StartProblem = 'no-live'
  const beginArSession = async (tapped = true) => {
    if (startPressed) return
    if (androidMode() && androidMode() !== 'local' && appHasNoServer()) {
      showToast(document, { message: 'Connect a Scan server or choose Local in Settings.', kind: 'warn' })
      return
    }
    // Nothing downstream is left to honour this tap once section 3 has given
    // up, so report the real reason and leave the start screen (and the
    // still-usable Upload path) standing rather than tearing it down for an
    // AR session that cannot happen.
    if (arRuntimeError) {
      overlay.setStatus(arRuntimeError)
      showCantStart(arRuntimeProblem)
      return
    }
    startPressed = true
    // The camera shows at once, in its loading state over Home (A09b), until AR has started or given up.
    showCameraLoading(selectedProject?.name ?? null)
    // The start screen is torn down only once `provider.start()` has actually
    // resolved (section 5), not here. Removing it up front meant a device with
    // no working AR runtime landed on a dark screen holding a raw exception,
    // with no retry and no route back to the paths that need no AR runtime —
    // the ones that phone can still take, and they had just been deleted. Report progress on
    // the button that was tapped, since #status-text sits behind this screen.
    const startStatus = document.querySelector<HTMLElement>('#start-ar-btn .start-path-status')
    if (startStatus) startStatus.textContent = 'Starting AR…'
    overlay.setStatus('Starting AR…')

    let motion: 'allowed' | 'refused' | 'needs-tap' = 'allowed'
    try {
      // Desktop WebKit may omit both event constructors. Ask each available
      // API before the first await to keep Safari's original tap active.
      type PermAPI = { requestPermission?(): Promise<string> }
      // A headset tracks the room itself. Motion sensors blocked in its browser must not stop the walk.
      const tracksItself = headsetGuidance()
      const orientation = tracksItself || typeof DeviceOrientationEvent === 'undefined'
        ? undefined : (DeviceOrientationEvent as unknown as PermAPI).requestPermission?.()
      const movement = tracksItself || typeof DeviceMotionEvent === 'undefined'
        ? undefined : (DeviceMotionEvent as unknown as PermAPI).requestPermission?.()
      const permissionChecks = [orientation, movement].filter((p): p is Promise<string> => p !== undefined)
      const outcomes = await Promise.all(permissionChecks)
      const refused = outcomes.filter((outcome) => outcome !== 'granted')
      if (refused.length > 0) {
        console.warn(`[main] Motion/orientation permission ${refused.join('/')}: SLAM would not track`)
        motion = 'refused'
      }
    } catch (err) {
      // Safari takes the question only inside a tap and a walk the address started (openFirst) has none. The apps' own
      // AR reads no motion from the page, so there the walk goes on.
      console.warn('[main] Motion/orientation permission request failed', err)
      motion = tapped ? 'refused' : isNativeShell() ? 'allowed' : 'needs-tap'
    }
    // Without motion access the scan can't follow the phone, so the camera does not open (A32c). The next tap asks again.
    if (motion !== 'allowed') {
      startPressed = false
      if (motion === 'refused') showCantStart('motion')
      else cameraHud?.hide()
      return
    }
    resolveStartAr()
  }

  const startArPressed = new Promise<void>((resolve) => {
    resolveStartAr = resolve
    // Scan a room starts the walk in the place Home shows, with no sheet first (decision 2), and inside this tap, which
    // iOS asks for before it grants motion access. Location isn't asked for: it is used only where already allowed.
    const onStartTap = (tapped = true): void => {
      if (startSpent) {
        void reopenAt({ open: 'walk' })
        return
      }
      if (startPressed) return
      // A read-only page starts no scan (MAIN10-1).
      if (readOnlyScanner) {
        overlay.setStatus(READ_ONLY_NOTICE, 'sticky')
        showStartScreenNotice(READ_ONLY_NOTICE)
        return
      }
      void beginArSession(tapped)
    }
    // Scan a room names no room: a name left by a Room page's Scan again whose walk never started goes with this tap.
    startBtn?.addEventListener('click', () => {
      walkRoomName = null
      onStartTap()
    })
    // Whole home, Object and Person on Home run the same walk until the camera has their variants (0007, 0008).
    homeWays.walk = (tapped) => onStartTap(tapped)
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
  // A computer's tab that has said "Live scanning isn't available here" is held from here, in the same task that made
  // the button ready, not only from section 3b. The boot takes seconds before it probes. A tap in that time would start
  // the walk that ends on that page again. Only such a computer writes the mark, so its user agent is enough to read it
  // by; section 3b settles it with the probe. A walk the address asked for (Try again, Scan again) still goes on.
  const heldAtBoot = !desktopApp && openFirst?.open !== 'walk' && isComputerBrowser(document) && noLiveHereSaid()
  if (heldAtBoot) setStartButtonState('unavailable')
  // Keep a linked Place only after the normal access check. Never use raw link IDs
  // as destinations. The start still runs inside the tap, so beginArSession's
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
      firstWalkRequested = true
      chooseFirstDestination()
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
  const headset = headsetGuidance()
  const coach = new Coach()
  const sendingWatch = new SendingWatch(() => loginAsks(0))
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => sendingWatch.serverChanged())
  let footprintTiles = new FootprintTiles()
  let footprintEpoch = 0
  let guideTile: GuideTile | undefined
  let guideGrid: FootprintSnapshot | undefined
  /** When the camera started: the Recording timer's zero. Null until AR runs. */
  let walkStartedAt: number | null = null
  /** When a WebXR session ended under the walk: the timer stands still from then on. */
  let walkEndedAt: number | null = null
  let walkCompanion: ReturnType<typeof mountSceneCompanion> | undefined
  let rescanGuide: ReturnType<typeof mountRescanGuide> | undefined
  /** The floor the tiles are seen on, from the scanner tick's ground estimate. */
  let footprintFloor: number | null = null
  /** Which way the biggest gap lies, from the last drawing of the panel. */
  let footprintGap: GapDirection | null = null
  let footprintSeen = 0
  let lastObserveAt: number | null = null
  let lastFootprintDraw = Number.NEGATIVE_INFINITY
  function resetFootprint(epoch: number) {
    footprintEpoch = epoch
    footprintTiles = new FootprintTiles()
    footprintFloor = footprintGap = lastObserveAt = null
    footprintSeen = 0
    guideTile = guideGrid = undefined
    lastFootprintDraw = Number.NEGATIVE_INFINITY
  }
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
  store.guardHistory(
    () => appHasNoServer() || captureDestination() ? Promise.resolve() : primeDestination(),
    (destination) => !!localCaptureOwner(destination, captureSession().signed) && destinationCurrent(destination),
    () => appHasNoServer() || (!captureSession().signed && (captureDestination()?.subject === null
      || (!captureDestination() && legacyWalkAccess()))),
    () => (appHasNoServer() || staticScanSite()) && !captureSession().signed && !helperProjectId && !isGuestLink(document),
  )
  await store.open()
  // Continue the last scan rather than silently starting empty. Without this a
  // reload lost every pin — the restore method existed but nothing called it,
  // so the only way back to a scan was the history drawer. Announced rather
  // than silent, so a resumed scan is never mistaken for a fresh one; "Clear
  // session" in the panel is the way to start over.
  const resumed = await store.resumeLatestSession(readScanEndedAt())
  /** Opens Past scans, the history drawer, once it is mounted below: the kept walk's card can be tapped before that. */
  let pastScansMounted: (open: () => void) => void = () => {}
  const pastScans = new Promise<() => void>((resolve) => { pastScansMounted = resolve })
  if (resumed > 0) {
    // The record is back, the objects in it are not in this page's frame. See DetectionStore.currentRunDetections.
    overlay.setStatus(previousRunNotice(store.previousRunCount()))
    // The phone hides the status line and has no other way to the drawer (CI-Engineering#614).
    sayWhereSeen(keptWalkNotice(store.previousRunCount(), () => { void pastScans.then((open) => open()) }), noticePlaces())
  }
  // After the resume above, so a walk being gone on with is this page's own and stays. A walk sent straight to the server
  // goes here, on the reload that ends it.
  clearWalks = async (options) => {
    if (!scanOutbox) return
    try {
      await forgetWalks(await scanOutbox.list(), store, options)
    } catch (error) {
      console.warn('[walk-records] the walks on this phone could not be read:', error)
    }
  }
  void clearWalks()
  void checkStorageQuota(store, overlay)
  const projectStore = new ProjectStore()
  outboxScanName = async (row) => {
    if (row.newRoom) return row.newRoom.area.name
    const entry = row.scanKey ? await projectStore.getScan(row.scanKey) : null
    if (!entry?.projectId || !entry.areaId) return null
    const place = await projectStore.getProject(entry.projectId)
    return place?.areas?.find((area) => area.areaId === entry.areaId)?.name ?? null
  }
  await projectStore.open()
  selectedProject = await resolveInitialProject(projectStore)
  if (firstWalkRequested) chooseFirstDestination()
  let sessionScanEntry: ScanEntry | null = null
  let sessionCalibration: ScanCalibration | undefined
  // The status line reports individual events. Keep the outstanding alignment in the camera
  // until its own save settles, even when the next photo reports an unrelated network error.
  const pendingAlignments = new WeakMap<Project, string>()
  // Home's places, and the switcher that changes the place Home shows and the walk scans into (decision 2).
  if (home) {
    // After a Finish reloaded the page: the room it saved into opens and says so (A17c, A17d).
    const saved = takeSavedScan()
    homeScreen = createHomeScreen({
      home,
      // A helper's phone is not shown the place it scans into (A29b1): Home stands empty behind the question.
      selected: () => (helperProjectId === null ? selectedProject : null),
      select: (project) => {
        // A background list refresh must never detach a running walk from its room.
        if (!project && store.arRunId) return
        const samePlace = (project?.projectId ?? null) === (selectedProject?.projectId ?? null)
        selectedProject = project
        // Home reads the place again whenever the outbox or the list changes, and hands back the newer record of the same
        // place (its frame saved, a rename). The walk going on in it keeps its entry and its area.
        if (samePlace) return
        selectedAreaId = null
        sessionScanEntry = null
        rememberPlaceSelection(project?.projectId ?? null)
      },
      // Not under a walk, which keeps the place it started in.
      placeToOpen: async (places) => (startPressed || startSpent || !mayOpenPlace() ? null : placeOfThisPhone(projectStore, places)),
      noServer: appHasNoServer,
      server: () => ({ online: navigator.onLine, addressCanChange: isNativeShell(), address: scanServerOrigin() }),
      checkServer: () => checkServer(scanServerOrigin()),
      signIn: (redirected) => signInFromHome(redirected),
      live: liveHere,
      rebuilds: () => (appHasNoServer() ? Promise.resolve('unknown' as const) : serverBuilds3d()),
      serverName: () => serverName(new URL(apiUrl('/'), location.href).href),
      waiting: () => unsentScans(projectStore),
      sendsLater: () => unansweredDestination() !== null,
      waitingRooms: async () => {
        await outboxOpened
        return waitingRooms()
      },
      sendNewPlace: (body, signal) => fetch(apiUrl('/projects'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body,
        ...(signal ? { signal } : {}),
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
      putPlace: (update, owner = captureDestination()) => fetch(apiUrl(`/projects/${encodeURIComponent(update.projectId)}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders(), ...placeOwnerHeaders(owner) },
        redirect: 'error',
        body: JSON.stringify(update),
      }).catch(() => null),
      remove: (method, path) => fetch(apiUrl(path), { method, headers: noQueueHeaders() }).catch(() => null),
      settings: () => { openHomeSettings() },
      // Back from the editor comes to the entry this marks. Home opens Details again there.
      openEditor: (projectId) => {
        markPlaceSettingsBack(projectId)
        openEditorOn(projectId)
      },
      // The Room page (0011): its jobs, notes and tag edits go as the editor's and the walk's do, never queued.
      post: (path, body) => fetch(apiUrl(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: JSON.stringify(body),
      }).catch(() => null),
      readInventory: (projectId) => readPlaceInventory(projectId),
      stages: () => (appHasNoServer() ? Promise.resolve(null) : serverStages()),
      openScan: (projectId, scanId, edit, view) => openEditorOn(projectId, scanId, edit === true, view),
      roomInAddress: putRoomInAddress,
      startingWalk: () => startPressed || startSpent,
      roomFirst: takeRoomFirst() ?? (saved?.projectId && saved.areaId ? { projectId: saved.projectId, roomId: saved.areaId } : null),
      savedNews: saved ? savedNews(saved) : null,
      // The room and its toast are seen first. A walk begun by then, or anything opened, puts the question off to the next save.
      savedSaid: (place) => {
        if (saved?.where !== 'uploaded' || saved.projectId !== place.projectId || helperProjectId !== null || isGuestLink(document) || !canEditPlace(place)) return
        setTimeout(() => {
          void import('./ui/fp/memory-keep.ts').then(({ askMemoryOnce }) => askMemoryOnce(document, shareHost(place, null, true),
            () => !startPressed && !startSpent && selectedProject?.projectId === place.projectId && !document.querySelector('dialog[open]')))
            .catch((error: unknown) => console.warn('[memory] could not ask', error))
        }, 2500)
      },
      photosFor3d: roomPhotos,
      placedFirst: takePlacedFirst(),
      // After the takes that read `project=`: this one takes it off.
      placeSettingsFirst: takePlaceSettingsFirst(),
      scanAgain: (name) => {
        walkKind = 'room'
        walkRoomName = name
        homeWays.walk?.()
      },
      // A 404 is a file the server hasn't made yet, which the app says in place of a file it couldn't make.
      download: (filename) => { void downloadFile(document, `/scans/${encodeURIComponent(filename)}`, { name: filename, missing: ROOM_COPY.fileNotReady }) },
      share: (place, scanId, canEdit) => openShareSheet(place, scanId, canEdit),
      askAi: () => talkAbout(() => (startPressed || startSpent ? null : selectedProject)),
      ownAi: (place) => openAskAi(place),
      loadPhoto: (url) => fetchPicture(apiUrl(url)),
      firstFrame: (projectId, scanId) => readFirstFrame(projectId, scanId),
      roomTiles: (filename, placement) => readScanTiles(filename, placement),
      // A27f: a tripod capture kept on this phone shows as Carry on under Look around in 3D.
      tripodKept: async () => {
        if (headsetImportsOnly() || appHasNoServer()) return 0
        const owner = localCaptureOwner(await primeDestination(), captureSession().signed)
        if (!owner) return 0
        const kept = await loadTripodCapture(owner)
        if (!destinationCurrent(owner)) return 0
        return kept ? restoreTripodCapture(kept.meta, kept.banks)?.state.spots.length ?? 0 : 0
      },
    })
    homeScreen.setStore(projectStore)
    // The server plans the walk's 3D once it has the last photos. Home and the room's page read the Place again for that.
    for (const ms of saved ? readAgainAfter(saved) : []) {
      setTimeout(() => {
        if (homeMayRead && !startPressed && !startSpent && document.getElementById('start-screen')) void homeScreen?.refresh()
      }, ms)
    }
    globalThis.addEventListener(PLACE_ACCESS_ENDED, () => {
      // A walk in progress keeps the place and destination it captured at Start.
      if (store.arRunId) return
      store.leaveAccount()
      document.getElementById('home-notice-kept-walk')?.remove()
      homeScreen?.forgetAccount()
    })
    homePlace = () => selectedProject
    homeScreen.render()
    if (helperProjectId === null && !isGuestLink(document)) {
      const ready = () => !startPressed && !startSpent
      homeWays.sharedRoom = (mode) => {
        if (!ready()) return
        if (readOnlyScanner) return showReadOnlyNotice()
        openSharedRoom(document, mode, {
          current: () => selectedProject,
          choose: () => homeScreen?.openSwitcher({ onChosen: () => homeWays.sharedRoom(mode) }),
          canWalk: liveHere,
          connect: () => homeWays.connect?.(),
          signIn: (redirected, others) => signInFromHome(redirected, () => homeWays.resumeShared?.(), others),
          scan: (place, room, photos) => {
            if (!ready()) return
            selectedProject = place
            selectedAreaId = room.areaId
            sessionScanEntry = null
            rememberPlaceSelection(place.projectId)
            homeScreen?.render()
            if (photos) return homeWays.upload?.('photos')
            walkKind = 'room'
            walkRoomName = room.areaName ?? room.sessionLabel
            homeWays.walk?.()
          },
        })
      }
      homeWays.resumeShared = () => {
        try {
          const mode = takeCaptureReturn(roomOrigin(), sessionStorage)
          if (mode && ready()) setTimeout(() => homeWays.sharedRoom(mode), 150)
        } catch { /* Private browsing can disable session storage. */ }
      }
      document.addEventListener(PHONE_PAIRED_EVENT, homeWays.resumeShared)
      if (requestedRoom) homeWays.sharedRoom(requestedRoom)
      else homeWays.resumeShared()
      requestedRoom = null
    }
    // The places are read once any first run is over (wireOnboarding), as the server's scans were.
    if (helperProjectId !== null) void askHelper(selectedProject, () => homeWays.walk?.())
    else if (homeMayRead) void homeScreen.refresh()
    if (switcherOwed) {
      switcherOwed = false
      homeScreen.openSwitcher()
    }
  }
  // A frame a calibration made and the server does not hold yet is sent again when the page loads, when the
  // connection comes back and when the Place picker opens. A read-only page sends nothing. What the server
  // answers reaches the Place this page works with, whoever asked: a later calibration then names the revision
  // the server holds, and a frame that lost to another device's is not stamped on the scans that follow.
  if (!readOnlyScanner) {
    void retryPendingFrames(projectStore, undefined, 'load')
    globalThis.addEventListener('online', () => void retryPendingFrames(projectStore, undefined, 'online'))
    onFrameSettled(({ projectId, frame, outcome }) => {
      if (selectedProject?.projectId !== projectId) return
      if (pendingAlignments.get(selectedProject) === frame.createdAt &&
          (outcome.status === 'saved' || outcome.status === 'conflict')) pendingAlignments.delete(selectedProject)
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
  const roomSweep = new RoomSweep()
  const returnPass = new ReturnPass()
  const roomPhotoViews = new RoomPhotoViews()
  const localAngles = new RoomPhotoViews()
  const roomPass = new RoomPass()
  let passInMap: ReturnType<typeof roomPassPanel> | undefined
  const checkpoints = new RoomCheckpoints()
  const homeStitch = createHomeStitch()
  let separateTrack = false
  let roomSinceRequest = 0
  let newestImageRequest = 0
  let photoGeneration = 0
  let lastSample: DetailSample | undefined
  let lastDetail: DetailMap | undefined
  let detailHud: ReturnType<typeof detailPanel> | undefined
  let detailsInMap: ReturnType<typeof detailPanel> | undefined
  let updateRoomPanel: (() => void) | undefined
  const resetPhotoDetail = () => {
    photoGeneration++
    lastSample = lastDetail = undefined
    localAngles.reset()
    detailHud?.show()
    detailsInMap?.show()
  }
  /** What a walk with no Scan server has said of its photos: on auto, why one is dropped is said once a walk. */
  const noServerPhotoLines = new NoServerPhotoLines()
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
  // Whether the Scan server names scans with their street (wave 32) and through whom. The address question names it. It
  // is not asked on a server without one. A report the server gave is kept for the page and a failed read is not
  // (src/shared/server-capabilities.ts), so the report is read again when the phone is back online, after a sign-in and as
  // a walk begins: with sign-in on, /capabilities needs a session, so a page that opened signed out read nothing. A new
  // server may take another route or none: the old route is dropped at once, so no scan carries an answer given for it,
  // and the new server's report is read. The last read wins.
  let addressLookupRead = 0
  const readAddressLookup = (): void => {
    const round = ++addressLookupRead
    void serverAddressLookup().then((lookup) => {
      if (round === addressLookupRead) geoTracker.setAddressLookup(lookup)
    })
  }
  readAddressLookup()
  globalThis.addEventListener('online', readAddressLookup)
  // A shell sign-in finishing in this page sends this (wireOnboarding).
  globalThis.addEventListener(RETRY_HELD_EVENT, readAddressLookup)
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => {
    geoTracker.setAddressLookup(null)
    readAddressLookup()
  })
  // Whether location is allowed now, as locationAllowed reads it, kept current because New place asks without waiting. A fix
  // the last walk kept is not used once the person has taken location away. Unknown counts as no.
  let locationGranted = false
  if (isAndroidShell()) {
    // The app's own grant (locationPermitted), read again whenever the page shows: Android's settings change while the
    // app is away, and the WebView's permission state never follows them.
    let check = 0
    const refresh = (): void => {
      const current = ++check
      locationGranted = false
      if (!document.hidden) void locationAllowed().then(allowed => {
        if (current === check) locationGranted = allowed
      })
    }
    document.addEventListener('visibilitychange', refresh)
    refresh()
  } else {
    void Promise.resolve()
      .then(() => navigator.permissions?.query({ name: 'geolocation' }))
      .then((status) => {
        if (!status) return
        const read = (): void => { locationGranted = status.state === 'granted' }
        read()
        status.addEventListener('change', read)
      })
      .catch(() => { locationGranted = false })
  }
  // Counted from this tab's last walk: the kept fix is this tab's, while SCAN_ENDED_AT_KEY is written by every tab.
  newPlaceFix = () => (locationGranted ? geoTracker.placeFix(readWalkEndedHere()) : geoTracker.snapshot())
  /** Marks the walk ended. A fix this tab kept from before its last walk ended is an earlier walk's. It goes first. */
  const markWalkEnded = (): void => {
    geoTracker.forgetEarlierWalkFix(readWalkEndedHere())
    markScanEnded()
    markWalkEndedHere()
  }
  // What this walk records of where it is and which way it faces (src/geo/session-seed.ts): the best fix of its first minute and the
  // session's true bearing from steady compass samples, written beside the scan in place of the one snapshot an export took.
  const geoSession = new GeoSessionSampler({ pairedCompass: (rotation) => geoTracker.pairedCompass(rotation), compassReading: () => geoTracker.compassReading })
  const locationWatch = walkLocation({
    tracker: geoTracker,
    startHeading: () => startNativeHeadingPoll({ plugin: scanARPlugin(), note: (sample) => geoTracker.noteNativeHeading(sample) }),
    allowed: locationAllowed,
    doc: document,
    app: (globalThis as { Capacitor?: { Plugins?: { App?: LocationAppState } } }).Capacitor?.Plugins?.App,
  })
  // Home's place, again once a server is set or changed.
  globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => {
    captureProfile = 'home'
    void homeScreen?.refresh()
  })
  // Home's card says whether the phone is offline (A33), so it reads again when that changes while Home is shown.
  for (const change of ['online', 'offline']) {
    globalThis.addEventListener(change, () => {
      if (homeMayRead && document.getElementById('start-screen')) void homeScreen?.refresh()
    })
  }
  // Tripod, Video and Photos run at once, into the place Home shows (decision 2). A read-only page refuses them: each
  // one writes.
  requestPlaceSelection = readOnlyScanner ? showReadOnlyNotice : (afterSelection) => afterSelection()
  if (wayOwed) {
    requestPlaceSelection(wayOwed)
    wayOwed = null
  }
  // Try again, or the camera turned on in Settings (A32): the walk begins as the page opens, in the place Home shows. A
  // helper is asked first, as ever (askHelper).
  if (openFirst?.open === 'walk' && helperProjectId === null) {
    const { kind, name } = openFirst
    if (kind === 'whole-home' || kind === 'object') walkKind = kind
    walkRoomName = name ?? null
    homeWays.walk?.(false)
  } else if (openFirst?.open === 'ways') showWays()

  /**
   * What Tripod, Video and Photos share: the place and the room they save into, how they send and the phone being online.
   * They can open on a page whose boot gave up, so nothing here may read what section 1 sets but through `homePlace` and
   * `homeScreen`.
   */
  function sendingHost() {
    return {
      serverName: () => serverName(new URL(apiUrl('/'), location.href).href),
      place: () => homePlace(),
      pickPlace: async (current: Project | null) => (await homeScreen?.pickPlace(current)) ?? null,
      target: (place: Project | null, name: string) => saveTarget(place, name),
      send: (request: IngestRequest, onProgress: IngestProgress) => sendIngest(() => new XMLHttpRequest(), apiUrl(request.route), request, onProgress),
      signIn: (done: () => void) => {
        const server = apiBase()
        // A successful approval revokes the old account's access. Closing
        // the import then would also pop the new Connect sheet above it.
        // Finish the old page first, after any recording discard prompt.
        uploadPage?.close()
        tripodPage?.close()
        signInFromHome(true, () => {
          // The page's place is on the server it was opened for.
          if (apiBase() === server) done()
          else location.reload()
        })
      },
      wakeLock: { start: () => { void screenWakeLock.start() }, stop: () => { void screenWakeLock.stop() } },
      online: {
        now: () => navigator.onLine,
        on: (listener: () => void) => {
          addEventListener('online', listener)
          return () => removeEventListener('online', listener)
        },
      },
    }
  }
  /**
   * Sent: the room's page, which says the server is building its shape. With no place, or when the place can't be read
   * back, there is no page to open, so it is said here.
   */
  async function showSent(place: Project | null, areaId: string | null, warning?: string): Promise<void> {
    const opened = place && homeScreen && await homeScreen.showRoom(place, areaId)
    if (warning) showToast(document, { message: warning, kind: 'warn' })
    else if (!opened) showToast(document, { message: buildingShape(serverName(new URL(apiUrl('/'), location.href).href)), kind: 'ok' })
  }

  /**
   * Tripod (A27, docs/factory/29-footprint-redesign/0014): its page over Home (src/ui/fp/tripod.ts), opened by Home's
   * Tripod, Use a tripod and Carry on. The page draws station-capture.ts's capture, keeps it in the scan store's `tripod`
   * store and sends it to `/ingest-photos` into its room and place, made as Finish makes them. A read-only page opens it
   * with nothing written.
   */
  async function openTripod(): Promise<void> {
    if (tripodPage?.open) return
    const epoch = ++tripodEpoch
    // A cookie can change in another tab. Capture one owner at entry, including
    // for final writes when closing. Never turn an identity failure into guest access.
    const owner = localCaptureOwner(await startDestination(), captureSession().signed)
    if (epoch !== tripodEpoch) return
    if (!owner || !destinationCurrent(owner)) {
      showToast(document, { message: 'Reconnect to your Scan server to open Tripod. Saved photos stay on this device.', kind: 'warn' })
      return
    }
    const current = () => epoch === tripodEpoch && destinationCurrent(owner)
    const verified = async () => {
      if (epoch !== tripodEpoch) return false
      if (await verifyDestination(owner) && current()) return true
      if (epoch === tripodEpoch && !destinationCurrent(owner)) {
        // What this device could not store is only on the page, so the page stays and says so.
        const kept = await tripodPage?.kept() ?? true
        if (epoch !== tripodEpoch) return false
        if (kept) tripodPage?.close()
        homeScreen?.forgetAccount()
        void homeScreen?.refresh()
        showToast(document, {
          message: kept ? 'Sign in with the original account to resume. Photos stayed on this device.' : 'Sign in with the original account, then send again.',
          kind: 'warn',
        })
      }
      return false
    }
    /** Why nothing can be sent now: another account, which has been said, or no answer. */
    const refused = (): 'other-account' | null => (destinationCurrent(owner) ? null : 'other-account')
    tripodPage = openTripodPage(document, {
      ...sendingHost(),
      canBuild: () => tripodStages,
      placeById: async (projectId) => {
        const list = await fetchPlaceList()
        return current() ? list.places.find(place => place.projectId === projectId) ?? null : null
      },
      target: async (place, name) => {
        // Check before filing a room and again before sending photos.
        if (!await verified()) return refused()
        const target = await saveTarget(place, name)
        if (!target) return null
        return await verified() ? target : refused()
      },
      camera: (events) => new SweepCamera({
        onFrame: (file) => events.onFrame(file),
        onEnded: (reason, captured) => events.onEnded(sweepEndNotice(reason, captured)),
      }),
      store: {
        load: async () => {
          const draft = await loadTripodCapture(owner)
          return current() ? draft : null
        },
        save: (meta, spot) => saveTripodCapture(owner, meta, spot),
        deleteSpot: (id) => deleteTripodSpot(owner, id),
        clear: () => clearTripodCapture(owner),
      },
      readOnly: readOnlyScanner,
      later: () => {
        if (!current()) return
        showToast(document, { message: TRIPOD_COPY.saved, kind: 'ok' })
        void homeScreen?.refresh()
      },
      lost: () => { if (current()) void homeScreen?.refresh() },
      sent: ({ place, areaId, answer }) => { void showSent(place, areaId, answer.warning) },
      seen: { get: () => localStorage.getItem(TRIPOD_SEEN_KEY) === '1', set: () => localStorage.setItem(TRIPOD_SEEN_KEY, '1') },
    })
    // The capability report is read once per server and kept: Home has usually read it already.
    if (!appHasNoServer()) {
      void serverStages().then((stages) => {
        const builds = stages ? stages.tripods : null
        if (builds === tripodStages) return
        tripodStages = builds
        tripodPage?.redraw()
      })
    }
  }

  /**
   * Video and Photos (A28, docs/factory/29-footprint-redesign/0014): a page each over Home (src/ui/fp/upload-page.ts),
   * opened by Home's Video and Photos and by Person on a phone that can't record one on a walk. What is chosen or filmed
   * goes to `/ingest-video` or `/ingest-photos` into its room and place, made as Finish makes them. `room` is the room a
   * walk was asked for that couldn't start here, by its name (A32): a Room page's Scan again.
   */
  function openUpload(kind: UploadKind, room: string | null = null): void {
    if (uploadPage?.open) return
    const page = openUploadPage(document, {
      ...sendingHost(),
      kind,
      ...(room ? { room } : {}),
      canBuild: () => serverBuildsRooms,
      canWalk: liveHere,
      sent: ({ place, areaId, answer }) => { void showSent(place, areaId, answer.warning) },
      ...(headsetImportsOnly() ? { headsetImport: true } : canFilm() ? { film: filmCamera } : {}),
      videoLength: (file) => readVideoLength(document, file),
    })
    uploadPage = page
    if (!appHasNoServer()) {
      void serverBuilds3d().then((builds) => {
        if (page !== uploadPage || !page.open) return
        const known = builds === 'unknown' ? null : builds === 'yes'
        if (known === serverBuildsRooms) return
        serverBuildsRooms = known
        page.redraw()
      })
    }
  }
  const pointCloud = new PointCloud(0.05)   // 5 cm voxel deduplication grid
  // The LiDAR layer's depth points, when the person turned the layer on (src/ar/lidar-layer.ts): its own cloud, since a depth point
  // is not a feature point and is thinned on its own grid (src/scene/lidar-cloud.ts). Empty, and written nowhere, with the layer off.
  const lidarCloud = new LidarCloud()
  let keptWebDepth = false
  let depthNotice: 'active' | 'missing' | null = null
  const poseHistory: Array<Pose & { epoch?: number }> = []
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
  let pendingAutosaveEntry: Promise<ScanEntry> | null = null
  let autoSaveQueued = false
  /** While Discard asks: a save that comes due waits for the answer, so the sheet stays true. 'due' once one waits. */
  let discardAsks: 'open' | 'due' | null = null
  let captureInFlight = false
  // The camera can have captured the pixels while its JPEG still has no index.
  let awaitingPhotoIndex = false
  // Server recognition can overlap. Finish follows every outstanding photo, including its writes and failure handling.
  const recognition = new PhotoRecognition()
  const previewPhoto = createPhotoPreview()
  let previewHint: { text: string; until: number; current(): boolean } | undefined
  function resetPreview(): void {
    previewPhoto.reset()
    previewHint = undefined
  }
  let recognitionServer: string | undefined
  let identification: Promise<void> = Promise.resolve()
  let unread = 0 // photos taken and not yet identified
  const MAX_UNREAD_PHOTOS = 6
  // Pause photos (More, A14): no photo is taken for naming or for 3D until it is turned off. For this walk only.
  let photosPaused = false
  // Set while Stop saves: no new capture, tag or autosave joins a scan that is being saved.
  let endingScan = false
  // What a Finish sheet left without a save had: the next Finish of the walk opens with it. A null name is a suggestion.
  let finishDraft: { name: string | null; place: Project | null } | null = null
  let clearPhoneReview: (() => void) | undefined
  type SaveReview = { sync: ReviewedSync; current(): boolean; invalid: boolean; receipt?: SavedScan['syncPointStatus'] }
  /** The Finish sheet (A15, then A17 while it saves) while it is up. */
  let finishSheet: FinishSheet | null = null
  // Fallback for the independent RoomPlan and re-anchor paths. Finish drains the photo queue first.
  const END_SCAN_CAPTURE_WAIT_MS = 3_000
  let latestKeyframeCount = 0
  // Set by a scan reset, which closes the keyframe stream whose count this is. Its
  // late status (uploads still draining) must not write the count back; an open
  // stream clears it again.
  let keyframeCountClosed = false
  // What the server took of each keyframe session this page opened. latestKeyframeCount is the open session's count
  // only. It starts again at 0 whenever a session opens, after every autosave that rotates the stream or when Photos for
  // 3D is turned back on. What the sessions before it sent stays on the server all the same, so Discard reads the sum.
  const photosSentBySession = new Map<string, number>()
  let photosSession: string | null = null
  const walkPhotosSent = (): number => [...photosSentBySession.values()].reduce((sum, sent) => sum + sent, 0)

  // The geo indicator and the walk record follow fixes from this walk only.
  geoTracker.onUpdate = (fix) => updateGeoIndicator(fix)
  geoTracker.onPosition = (fix, takenAtMs) => geoSession.noteFix(fix, takenAtMs)

  // ── 2. Inference router & early UI mounting (prevents test timeouts) ───────
  const router = new InferenceRouter()
  // Settings > Where things get named: the scan sheet's AI engine (Server, On-device), in the web app only, with the model
  // this browser needs before it can name things itself.
  if (!isNativeShell()) {
    const deviceModel = deviceModelSource({
      status: getProvisioningStatus,
      provision: (onProgress) => provisionModel(onProgress).finally(() => { void checkStorageQuota(store, overlay) }),
      remove: removeProvisionedModel,
    })
    settingsNaming = {
      where: () => (router.path === 'webgpu' ? 'device' : 'server'),
      get device() { return router.hasWebGPU },
      set: (where) => router.setMode(where === 'device' ? 'webgpu' : 'server'),
      get model() { return router.hasWebGPU ? deviceModel : null },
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
  // What came of asking RoomPlan, which the saved scan says, so a scan with no room says why.
  let roomOutline: RoomOutline | null = null
  // Whether the last save waits for a sign-in rather than the network, for what Stop says about it.
  let savedScanNeedsSignIn = false
  let savedPartialRoom = false
  // The file name of the whole scan as captureRoomForScan kept it before Apple's room screen opened. The save after it takes
  // its place. A save that fails leaves it, and then it is the scan that was saved (showOutcome).
  let keptBeforeRoom: string | null = null
  // What the walk being saved is called, for the list of the models this phone keeps.
  let keptTitle: string | null = null

  // Camera samples continue under Finish. Honor an explicit partial save unless RoomPlan added real surfaces.
  function localRoomIsPartial(partialAtReview = false): boolean {
    if (headset || !appHasNoServer() || !canKeepModels()) return false
    if (roomForUpload && roomPlanSurfaceCount(roomForUpload) > 0) return false
    if (partialAtReview) return true
    const counts = provider.sceneGraph?.counts()
    const measured = (counts?.planes ?? 0) + (counts?.meshes ?? 0) + (counts?.volumes ?? 0)
    return partialRoom(walkKind, pointCloud, lidarCloud, measured)
  }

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
  // the next one (src/ar/reanchor-host.ts), on the export, the store and the reset it already has. With `hold` the scan is
  // only kept on this phone, for captureRoomForScan.
  const makeScanHost = (review?: SaveReview, partialAtReview = false, hold = false): ReturnType<typeof createScanHost> => createScanHost({
    store,
    exclusive: withoutAutosave,
    hasContent: () => pointCloud.count > 0 || store.currentRunDetections().size > 0 || poseHistory.length > 0,
    exportScan: async () => {
      const noServer = appHasNoServer()
      const scanEntry = await ensureSessionScanEntry()
      if (review && !review.current()) {
        review.invalid = true
        throw new SyncReviewChanged()
      }
      const partial = noServer && localRoomIsPartial(partialAtReview)
      const result = await exportToGLB(
        { store, pointCloud, poseHistory, scanEntry, reviewedSync: review?.sync, omitPhoneSync: endingScan && nativeActive && !review, ...geoSession.exportFields(geoTracker.snapshot()), ...addressAnswer(geoTracker), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud, onUploadProgress: finishUploadProgress, roomPlan: roomForUpload, roomOutline, walkUpload: { destination: walkDestination, send: scanFetch }, ...(store.arRunId ? { walk: { sessionId: store.sessionId, arRunId: store.arRunId } } : {}) },
        { download: false, upload: !noServer, filenamePrefix: noServer ? keptModelPrefix(partial) : 'room-scan', autoSaved: false, hold },
      ).catch((error: unknown) => {
        if (review && error instanceof SyncReviewChanged) review.invalid = true
        throw error
      })
      if (hold && !noServer) {
        if (!result.keptOnDevice) return { upload: 'failed' }
        keptBeforeRoom = result.filename
        return { upload: 'kept' }
      }
      if (review && result.upload === 'uploaded') review.receipt = result.syncPointStatus ?? 'unconfirmed'
      savedScanNeedsSignIn = result.heldForSignIn === true
      if (androidMode() === 'hybrid' && canKeepModels()) {
        await keepModel(result.glb, result.filename, roomForUpload, keptTitle).catch(() => {
          showToast(document, { message: 'Could not keep the local copy. Check phone storage.', kind: 'warn' })
        })
      }
      if (!noServer || !canKeepModels()) return result
      await keepModel(result.glb, result.filename, roomForUpload, keptTitle)
      savedPartialRoom = partial
      const before = keptBeforeRoom
      keptBeforeRoom = hold ? result.filename : null
      if (before) await deleteKeptModel(before).catch((error: unknown) => console.warn('[finish] the scan without its room stays too:', error))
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
  const scanHost = makeScanHost()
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
    resetPreview()
    finishDraft = null
    clearPhoneReview?.()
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
    keptWebDepth = false
    depthNotice = null
    poseHistory.length = 0
    sessionScanEntry = null
    latestKeyframeCount = 0
    keyframeCountClosed = true
    currentSessionGlbFilename = undefined
    // A copy of the scan being left stays on this phone: the next scan's save does not take its place.
    keptBeforeRoom = null
    roomSweep.reset()
    roomPhotoViews.reset()
    resetPhotoDetail()
    roomPass.reset()
    passInMap?.show()
    separateTrack = false
    checkpoints.reset()
    homeStitch.reset()
    returnPass.reset()
    roomSinceRequest = newestImageRequest = 0
    qualityMonitor.reset()
    scanFrameEpochs.reset()
    reanchor.noteScanReset()
    geoSession.reset()
    resetFootprint(scanFrameEpochs.currentEpoch)
    // A Clear keeps the live session, so the count only rises. A load or a delete may have
    // moved the store to another session, or to none, and that one counts from its own history.
    followCaptureSession()
  }

  // The history drawer needs only the store, so it is wired before the WebGPU probe
  // below. After it, the history button did nothing for up to 2 s where
  // requestAdapter() never answers (WebKit, so Safari): a tap there was lost.
  const homeAccess = capturePlaceRequest()
  const standaloneHome = () => homeAccess() && (appHasNoServer() || staticScanSite()) && !readOnlyScanner &&
    !helperProjectId && !isGuestLink(document) && !captureSession().signed && !startPressed && !startSpent && !store.arRunId
  const history = new SessionHistory(store, resetScanner, backStack())
  if (readOnlyScanner) history.setReadOnly()
  history.mount()
  if (!readOnlyScanner) history.enableHomeResume((id, next) => {
    if (!standaloneHome() || store.sessionId !== id || !store.localRoomPhotos(id).length) return
    history.close()
    checkpoints.reset()
    checkpoints.room = next
    homeStitch.reset()
    separateTrack = true
    walkKind = 'whole-home'
    walkRoomName = null
    homeWays.walk?.()
  }, standaloneHome)
  if (standaloneHome() && [...store.captures.values()].some(r => r.checkpoint?.wholeHome && r.blob)) {
    const review = document.createElement('button')
    review.className = 'fp-btn is-secondary is-block'
    review.textContent = 'Review saved rooms'
    review.onclick = () => { if (standaloneHome()) void history.open() }
    startBtn?.after(review)
    globalThis.addEventListener(PLACE_ACCESS_ENDED, () => review.remove())
  }
  globalThis.addEventListener(PLACE_ACCESS_ENDED, () => {
    history.close()
    roomPass.reset()
    passInMap?.show()
    document.getElementById('history-body')?.replaceChildren()
  })
  pastScansMounted(() => {
    void initDrawerGeoMap(geoTracker.snapshot())
    void history.open()
  })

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
      resetPreview()
      overlay.setStatus(`AI: ${mode === 'server' ? 'Server' : 'WebGPU'}`)
      panel.updateInferMode(mode)
    },
  )
  const mode = androidMode()
  overlay.setStatus(mode ? `Scan · ${modeCopy[mode].title}` : `AI: ${router.path === 'server' ? 'Server' : 'WebGPU'}`)
  // SidePanel was built before init, when the router had not read its saved mode
  // yet, and init() never calls onModeChange for it. Without this the panel says Server.
  panel.updateInferMode(router.path)

  // ── 3. AR runtime detection ────────────────────────────────────────────────
  let provider: ARProvider
  let use8thWall = false
  let nativeActive = false

  // One web client for every browser: where the browser has an immersive AR session, WebXR goes first with 8th Wall
  // behind it, and everywhere else 8th Wall goes first (webRuntimeOrder). The URL overrides: /webxr.html redirects here
  // with ?ar=webxr, which is WebXR alone, and ?ar=8thwall starts on 8th Wall. A PICO gets WebXR alone at / too. A build made with
  // VITE_AR_RUNTIME=8thwall forces it too, when the URL names no runtime (the Android 8th Wall APK).
  // A build made with VITE_AR_RUNTIME=webxr (the WebXR-only APK) forces WebXR whatever the URL says:
  // its bundle leaves the 8th Wall engine out, so it has no other runtime. The scanner has no switch between the two
  // since wave 29's 0008 took the rail away: webxr.html is the way to WebXR.
  const buildRuntime = buildForcedRuntime(import.meta.env.VITE_AR_RUNTIME)
  const forcedMode = pageForcedRuntime(searchParams.get('ar'), import.meta.env.VITE_AR_RUNTIME, headsetImportsOnly())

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
  const shell = appShell()
  if (forcedMode !== 'webxr' && forcedMode !== '8thwall' && (shell === 'android' || shell === 'ios')) startTried.native = { engine: shell === 'android' ? 'arcore' : 'arkit', supported: nativeProbe?.supported ?? false }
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
  // A browser that offers an immersive-ar session is a phone or tablet whose desktop-site user agent reads as a computer.
  computerBrowser = !immersiveArAdvertised && isComputerBrowser(document)

  if (nativeActive && nativeProbe) {
    // The chosen Place names the map the session starts from (a Place's world is `project-<id>`, as the server and the
    // editor name it), so scans of one Place share coordinates. Without a Place, the page's ?world= still applies
    // (native.ts falls back to it).
    provider = createNativeARProvider({
      fallback: createWebRuntimeProvider,
      worldMap: () => (selectedProject ? `project-${selectedProject.projectId}` : null),
      // Read at each session's start (src/ar/lidar-layer.ts): on unless the person turned the layer off, and only on a phone
      // whose plugin says it has a LiDAR scanner.
      lidar: () => lidarLayerWanted(),
    })
    overlay.setStatus(nativeProbe.engine === 'arcore' ? 'ARCore ready' : 'ARKit ready')
  } else {
    // The web runtimes in webRuntimeOrder. One that cannot be made gives way to the next, and when none can be made the
    // reason is below, on the start screen and in arRuntimeError (F-16). That second attempt used to be outside every
    // catch, so a double failure escaped to main().catch with no reason in #ar-help, and an open Place picker could still
    // confirm into "Starting AR…".
    startTried.browser = true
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
      // A phone with nothing to scan with is told so on the start screen too, where the reader is looking. The
      // overlay above sits under it. See showArHelp(). The desktop app's start screen already
      // says why it cannot capture (FN-019), which is more use to its reader than this. An engine that did not load says
      // nothing of the phone, so Scan a room stays and a tap on it says what happened with Try again (A32).
      const noLoad = xr8Load === 'timeout' || xr8Load === 'failed'
      if (!desktopApp && !noLoad) showArHelp(reason, buildRuntime)
      // A computer whose engine did not load gets no walk from a reload either, so Home says to scan on a phone, as below.
      if (noLoad && isComputerBrowser(document)) showPhoneAdvice()
      // Arms the section-0 gate to report this instead of dead-ending — see
      // arRuntimeError. Must be set BEFORE the return, because a tap can still come.
      arRuntimeError = reason
      arRuntimeProblem = noLoad ? 'didnt-start' : 'no-live'
      console.error('[main] No AR runtime available:', webxrFailure)
      // A tap that was already waiting is answered now.
      if (startPressed) {
        startPressed = false
        showCantStart(arRuntimeProblem)
      }
      return
    }
    provider = webRuntime
    // A computer's browser can load an engine and still give no walk: Home says to scan on a phone. Scan a room stays
    // for a second try until a walk has said live scanning isn't available here (section 3b). The page that says a walk
    // didn't start goes back to Home by loading the page again, so the line is written as the page loads, not when that
    // page opens.
    if (!immersiveArAdvertised && isComputerBrowser(document)) showPhoneAdvice()
  }

  // ── The LiDAR layer's switch ────────────────────────────────────────────────
  // Offered only where the plugin says this device has a LiDAR scanner (src/ar/lidar-layer.ts), and on until the person turns it
  // off. It is on the start screen because the plugin is told at the session's start whether to run the scanner's depth.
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

  // Explicitly requested for one walk only. Never infer permission from a URL,
  // the capability grant, a saved preference or a previous session.
  const depthRow = document.getElementById('xr-depth-row')
  const depthBtn = document.getElementById('xr-depth-btn')
  const depthRuntime = activeWebXR(provider)
  let depthScope: (() => boolean) | null = null
  if (!readOnlyScanner && depthRuntime && depthRow && depthBtn) {
    depthRow.hidden = false
    let pending: (() => boolean) | null = null
    const set = (value: boolean) => {
      pending = value ? capturePlaceRequest() : null
      depthBtn.setAttribute('aria-checked', String(value))
      const state = depthBtn.querySelector('.start-lidar-state')
      if (state) state.textContent = value ? 'On' : 'Off'
    }
    depthBtn.addEventListener('click', () => set(!pending))
    window.addEventListener('pagehide', () => set(false))
    depthRuntime.depthHeld = () => reanchor.recordingHeld || endingScan || arStopped || finishSheet !== null || discardAsks !== null
    depthRuntime.takeDepthChoice = () => {
      depthScope = pending?.() && !readOnlyScanner ? pending : null
      set(false)
      return depthScope !== null
    }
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
    // A computer that has said "Live scanning isn't available here" in this tab is held to it, as a phone whose walk
    // failed is: Home pins Use a tripod and sets Whole home and Object apart. That page went back to Home by loading the
    // page again, so the mark is read as the page loads (section 0) and again here, after the probe it overrules. A
    // phone or headset is not held to it, since a slow start there can work on a second try. A walk the address asked
    // for (Try again, Scan again) still goes on.
    if (computerBrowser && !startPressed && noLiveHereSaid()) setStartButtonState('unavailable')
    // Held at boot (section 0) by the user agent alone but not by the probe: Scan a room is offered after all.
    else if (heldAtBoot) setStartButtonState('ready')
  }
  // The start screen now says what the probe found. Onboarding opens before the probe (F-14), so for that moment the
  // screen reads every path as unknown; a test that measures the screen waits for this marker to read it settled.
  document.getElementById('start-screen')?.setAttribute('data-probe', 'settled')

  // ── 4. AR Overlay & Capture setup ──────────────────────────────────────────
  // Held while the choice about the scan's frame is open, while Pause photos is on (A14) and from the tap on Finish:
  // the walk is over unless Keep scanning closes the sheet and the phone points at the floor by then.
  // A companion camera can also time out later, when replacing a stalled stream.
  // Recheck each capture and start. An existing stream must still be stoppable.
  const cameraTimedOut = () => activeWebXR(provider)?.cameraTimedOut === true
  const cameraRetry = 'Camera timed out. Restart the scan to retry.'
  // A private Whole home walk has no streaming destination. A saved
  // consent must not turn its local room photos into server keyframes.
  const localHomeWalk = () => walkKind === 'whole-home' && staticScanSite()
  keyframes = new KeyframeStreamer(provider, {
    objectWalk: () => walkKind === 'object',
    hold: () => appHasNoServer() || localHomeWalk() || reanchor.recordingHeld || photosPaused || endingScan || finishSheet !== null || discardAsks !== null ||
      cameraTimedOut(),
    runId: () => store.arRunId,
  })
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
    if (cameraTimedOut()) return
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
    // Bind the destination and model choice when the shutter fires, before any camera or queue delay.
    const photoServer = apiBase()
    const photoMode = androidMode()
    const photoEngine = nativeDetection(photoMode) ? 'nanodet' : router.path
    const photoProfile = captureProfile
    const photoRun = store.arRunId
    const photoRoom = checkpoints.room
    const localPhoto = (appHasNoServer() || staticScanSite()) && !readOnlyScanner && !helperProjectId &&
      !isGuestLink(document) && walkKind !== 'object' && capturePlaceRequest()
    const privateHome = !!localPhoto && walkKind === 'whole-home'
    // The person pressed the shutter for this photo: auto-capture is off. Read now, as Finish turns auto off while a
    // photo it took may still be on its way. A dropped one then says why on every tap (NoServerPhotoLines).
    const photoTapped = !autoCapture.enabled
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
    // is stored, so it is set below, after the capture succeeds. Said on the camera only to the person who pressed the
    // shutter: on auto it would come up again with every photo.
    overlay.setStatus('Capturing…', autoCapture.enabled ? 'normal' : 'sticky', { toast: !autoCapture.enabled })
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
      awaitingPhotoIndex = true
      const { blob, pose, timestamp, capturedAt, frameWidth, frameHeight, frameEpoch = 0, photoLens } = await capture.capture(CAPTURE_FRAME_TIMEOUT_MS)
      if (!privateHome) console.log(`[main] Captured blob: ${blob.size} bytes, type=${blob.type}, pose=`, pose)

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
      awaitingPhotoIndex = false
      pendingCaptureId = store.captureIdFor(captureIndex)
      captureCountSession = store.sessionId
      // Not awaited: the write stays off the shutter's critical path, which
      // already has no flash, haptic or sound to cover latency
      // (../docs/product/UI_MANUAL.md:169-176). It is reconciled before the detections land.
      // Even after a failure, the record identifies the chosen path (wave 05 ticket 0004 provenance).
      const checkpoint = localPhoto && localPhoto() && poseValid && poseIsFinite(pose) &&
        photoRun && photoRun === store.arRunId && photoRoom === checkpoints.room &&
        frameEpoch === scanFrameEpochs.currentEpoch && !endingScan && !photosPaused && !reanchor.recordingHeld &&
        trackingIsUsable(provider.trackingStatus())
        ? {
            room: photoRoom, epoch: frameEpoch, lens: photoLens, scaleMode: provider.scaleMode?.(),
            ...(walkKind === 'whole-home' ? { wholeHome: true, graph: homeStitch.snapshot(frameEpoch) } : {}),
          } : undefined
      const capturePersisted = store.putCapture({ captureIndex, timestamp, pose, blob, checkpoint, privateHome, engine: photoEngine })
      void capturePersisted.then(record => {
        if (record && record.sessionId === store.sessionId && store.hasUnsavedPhotos) {
          overlay.setStatus(privateHome
            ? 'Private photos could not be saved. Keep Scan open and export retained photos now.'
            : 'Some photos are only in memory. Keep Scan open and free up storage.', 'sticky')
        }
      }).catch(() => {}) // The capture flow below handles a rejected write.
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
      // This JPEG was already captured. Keep its pose and room with that same
      // record and index it for recovery even when offline recognition fails.
      if (checkpoint && localPhoto && photoRun) {
        const generation = photoGeneration
        void capturePersisted
          .then((record) => {
            if (
              !record ||
              !record.checkpoint ||
              record.sessionId !== store.sessionId ||
              !localPhoto() ||
              store.getCapture(record.captureId) !== record ||
              store.arRunId !== photoRun
            )
              return
            void store.saveSnapshot().catch(() => {})
            if (generation !== photoGeneration || record.blob !== blob) return
            observeDetail(
              {
                pose,
                epoch: frameEpoch,
                requested: captureIndex,
                arRunId: photoRun,
                capturedAt,
                scaleMode: checkpoint.scaleMode,
                intrinsics: photoLens,
              },
              blob,
              !isFrameUnusable(quality),
              () =>
                localPhoto() && store.getCapture(record.captureId) === record && record.sessionId === store.sessionId,
            )
          })
          .catch(() => {})
      }
      updateCamera(qualityMonitor.tick(provider, pointCloud))
      if (quality.uniformFrame) {
        const said = uniformFrameStatus(quality)
        overlay.setStatus(said.text, 'sticky', { toast: said.toast })
        throw new Error('Camera frame is uniform; the photo was not sent to be named')
      }
      // No toast for these two: the coach line says them, once, for as long as they last (src/ui/fp/coach.ts). With
      // no Scan server a photo they drop says why with a toast, once a walk on auto and on each tap of the shutter
      // (captureFailed, NoServerPhotoLines).
      if (quality.lowLight)   overlay.setStatus('⚠ Low light\n• Add lighting', 'sticky', { toast: false })
      if (quality.reflective) overlay.setStatus('⚠ Reflective surface\n• Shift the angle', 'sticky', { toast: false })

      // Read the same per-server report as Home. Start serially even if the report is still on its way.
      if (photoEngine === 'server' && recognitionServer !== photoServer && apiBase() === photoServer) {
        recognitionServer = photoServer
        recognition.serverSlots = 1
        if (!appHasNoServer()) void serverInferenceConcurrency(photoServer).then((count) => {
          if (recognitionServer === photoServer) recognition.serverSlots = count
        })
      }
      const photoId = pendingCaptureId
      const sameWalk = () => store.arRunId === photoRun && apiBase() === photoServer && androidMode() === photoMode &&
        isSameCapture(store.getCapture(photoId), storedCapture, store.sessionId)
      let identified = false
      const identify = async () => {
        // A queued on-device photo must never become a server request after a settings change.
        if (!sameWalk()) throw new Error('Scan or detection setting changed')
        if (photoEngine === 'nanodet') {
          const detections = await detectHere(blob, photoTapped)
          identified = true
          return detections
        }
        if (router.path !== photoEngine) throw new Error('Scan or detection setting changed')
        const rawDets = await router.infer(blob, photoProfile).catch(async (error: unknown) => {
          // A 504 is a single expired model call. The normal network client already retries
          // transport failures. Retry once after a brief pause, bound to this photo and server.
          if (!(error instanceof InferServerError) || error.status !== 504) throw error
          await new Promise((resolve) => setTimeout(resolve, 1_500))
          if (!sameWalk() || router.path !== photoEngine) throw error
          return router.infer(blob, photoProfile)
        })
        identified = true
        return rawDets
      }
      const place = async (rawDets: RawDetection[]): Promise<void> => {
        const pendingCaptureId = photoId
        if (!sameWalk()) throw new Error('Scan changed during recognition')
        // Stamp the observation too. Replies from different workers can arrive in either order.
        const sightings = rawDets.map((det) => ({ ...det, captureIndex }))
        const resolved = await resolveDetections(sightings, timestamp, {
          provider,
          asyncHitTest,
          cameraPose: pose,
          captureCamera,
          imageSize: { width: frameWidth, height: frameHeight },
          viewportSize: captureViewport,
          pointCloud,
          frameEpoch,
          sessionId: store.sessionId,
          // The time of day the photo was taken: `timestamp` is the camera's clock, which tells this photo's sightings
          // from another's and orders nothing else (WorldDetection.foundAt).
          foundAt: capturedAt,
        })
        // A detector supplies bearings, never distances. Wait for an AR hit before saving a local pin.
        const worldDets = photoEngine === 'nanodet' ? resolved.filter(d => d.placement && d.placement !== 'fallback') : resolved

        // Each object gets the frame cropped to ITS OWN box — handing every row the
        // same whole-frame thumbnail (which is what this did) made the review panel
        // look like a list of duplicate images rather than a list of objects.
        const crops: string[] = []
        for (const wd of worldDets) crops.push(await capture.captureDetectionThumbnail(blob, wd.bbox))
        if (!sameWalk()) throw new Error('Scan changed during placement')
        // Keyed by the record each object lands in (the merge's `targets`): its own new key, or the record it updates (an
        // object of the room setup, a tag placed by hand, a relabelled pin), so the picture and the capture record name
        // that record. No await between the merge and the upsert below, so the upsert writes over what the merge saw.
        const thumbMap = new Map<string, string>()
        const captureKeys = new Set<string>()
        const { merged, targets, folded } = mergeWithTargets(store.currentRunDetections(), worldDets)
        worldDets.forEach((wd, i) => {
          const key = targets[i] ?? `${wd.label}:${bucket(wd.worldPos)}`
          captureKeys.add(key)
          // A slow older photo contributes evidence without replacing a newer photo's thumbnail.
          const newer = merged.get(key)?.observations?.some((view) => (view.captureIndex ?? 0) > captureIndex)
          if (!thumbMap.has(key) && !newer) thumbMap.set(key, crops[i])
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
        if (captureIndex === captureCount && sameWalk() && !autoCapture.enabled && !endingScan && !finishSheet?.open) showInferDialog(worldDets)

        // Attach the detections to the record that already holds the frame, so the
        // success path ends with exactly one record per capture rather than two.
        await capturePersisted
        if (stillThisCapture(pendingCaptureId)) await store.attachDetections(pendingCaptureId, [...captureKeys])

        if (!sameWalk()) return
        await store.saveSnapshot()
        void checkStorageQuota(store, overlay)
        if (sameWalk()) queueAutoSave()
      }
      unread++
      // The count, unless a warning about this photo is up, or a lone shutter tap that already reads "Analysing…".
      // While auto-capture runs the count is state, so it does not write over a held message (an export result, a
      // warning); after a person's own tap it is held like the rest.
      const countPriority = (): StatusPriority => (autoCapture.enabled ? 'normal' : 'sticky')
      if (!quality.lowLight && !quality.reflective && (autoCapture.enabled || unread > 1)) overlay.setStatus(tallyLine(scanTally()), countPriority())
      // A preview is just a temporary guess. Only the full result adds to Things or the saved room.
      const current = () => !identified && captureIndex === captureCount && !endingScan && !finishSheet?.open &&
        frameEpoch === scanFrameEpochs.currentEpoch &&
        !photosPaused && router.path === 'server' && sameWalk() && store.getCapture(photoId)?.status === 'pending'
      if (photoEngine === 'server' && !appHasNoServer() && !staticScanSite() && current()) {
        void previewPhoto({
          blob, mode: photoEngine, base: photoServer, stillCurrent: current,
          frame: photoRun && captureCamera ? {
            camera: provider, session: store.sessionId, run: photoRun, epoch: frameEpoch, index: captureIndex, pose,
            width: frameWidth, height: frameHeight, timeMs: nativeActive ? timestamp * 1_000 : timestamp,
          } : undefined,
          show: (labels) => { previewHint = { text: `Preview · ${labels.join(', ')}`, until: performance.now() + 1_500, current } },
        })
      }
      const settled = recognition.run(photoEngine, identify, place).then(
        () => {
          unread--
          if (sameWalk() && !endingScan) overlay.setStatus(tallyLine(scanTally()), countPriority())
        },
        async (e: unknown) => {
          try {
            await captureFailed(e, sameWalk)
          } finally {
            unread--
          }
        },
      ).catch((error: unknown) => console.error('[capture] the queue could not settle a photo', error))
      identification = Promise.all([identification, settled]).then(() => {})
    } catch (e) {
      awaitingPhotoIndex = false
      await captureFailed(e)
    } finally {
      overlay.setProgress(null)
      captureInFlight = false
      setCaptureBusy(false)
    }

    /** Why a photo failed, recorded and said, whether it failed being taken or being identified. */
    async function captureFailed(e: unknown, report = () => true): Promise<void> {
      // The frame is already stored. Record why its inference failed and keep
      // it — that is what makes a failure cost a label instead of the
      // photograph. Null only when capture.capture() itself threw, in which
      // case there is no frame to keep. Status is set synchronously, so the
      // record is correct before the HUD copy below runs.
      if (pendingCaptureId) {
        const id = pendingCaptureId
        if (stillThisCapture(id)) await store.markCaptureFailed(id, e instanceof Error ? e.message : String(e))
        // Retaining the frame is only worth it when the frame is the good half of
        // the capture. A server or engine error leaves a perfectly readable
        // photograph that re-inference can still use; a frame the quality monitor
        // flagged will read no better on a second pass, so its image goes and only
        // the record stays. This is correlation, not proven cause — a dark frame
        // captured during a server outage is discarded too. That is the intended
        // trade: an unreadable frame is not worth 140 KB of a user's quota.
        if (frameQuality) {
          await frameQuality
            .then((q) => (isFrameUnusable(q) && stillThisCapture(id) ? store.discardFrame(id, 'quality') : undefined))
            .catch(() => { /* frame could not be analysed — doubt keeps the photograph */ })
        }
      }
      if (!report()) return
      const signIn = e instanceof InferServerError && (e.code === 'network' || e.code === 'http') && await loginAsks(e.status ?? 0)
      // Asking can take some seconds, and the walk may be over by then.
      if (!report()) return
      if (signIn) {
        overlay.setStatus(signInAfterWalk(serverName(apiBase())), 'sticky')
      } else if (e instanceof InferServerError) {
        // Server-path inference failures carry a typed code — map each to
        // actionable HUD guidance instead of a generic "failed" message.
        switch (e.code) {
          case 'no-server': {
            // In a phone app with no server, or on a site that runs none (a 404), this is expected: the photo is kept, and
            // nothing is wrong. Sticky, because the refusal comes at once, inside the hold of this capture's own "Capturing…".
            // A 405 is such a site too (src/inference/server.ts). But a server that has answered at this address before is
            // away, whatever its proxy says, as Home reads it (serverProblem): a Hub's proxy answers 404 or 405 while the
            // app restarts. So is an app's saved server, which is never the page's own site (siteHasNoServer). An app with
            // none saved never gets a status here (inferViaServer).
            const awayServer = e.status !== undefined && (isNativeShell() || serverAnsweredAt(scanServerOrigin()) !== null)
            if (appHasNoServer() || staticScanSite() || (e.status !== undefined && !awayServer)) {
              // A photo the quality check found too dark or too shiny lost its image above, so it isn't kept. It says
              // why instead, as nothing else on the camera says it (NoServerPhotoLines): once a walk for each reason
              // on auto, every time for a tap of the shutter.
              const quality = frameQuality ? await frameQuality.catch(() => null) : null
              const said = noServerPhotoLines.line(quality, photoTapped)
              if (said) overlay.setStatus(said, 'sticky')
            } else if (awayServer) {
              const server = new URL(apiUrl('/'), location.href).href
              overlay.setStatus(serverNotAnswering(serverName(server), server, true), 'sticky')
            } else overlay.setStatus('✕ No Scan server set\n• Add it in the Place Scan Editor', 'sticky')
            break
          }
          case 'timeout':
            overlay.setStatus('✕ Server timed out\n• Try again, or move closer', 'sticky')
            break
          case 'invalid-reply':
            overlay.setStatus('Couldn’t identify objects in this photo\n• You can keep scanning', 'sticky')
            break
          case 'network': {
            // Online, the server is named and Tailscale only for a tailnet address that gave no answer at all
            // (serverNotAnswering). An error with a status is a proxy's bare 502: the address answered, so Tailscale is on.
            const server = new URL(apiUrl('/'), location.href).href
            overlay.setStatus(navigator.onLine ? serverNotAnswering(serverName(server), server, e.status !== undefined) : '✕ You are offline\n• Reconnect to continue', 'sticky')
            break
          }
          case 'model-loading':
            overlay.setStatus('⚠ Model warming up\n• Retry in a few seconds', 'sticky')
            break
          case 'model-failed':
          case 'unavailable':
            overlay.setStatus(`✕ Inference unavailable${router.hasWebGPU ? '\n• Settings can name things on this device' : ''}`, 'sticky')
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
            overlay.setStatus('✕ Naming things on this device took too long\n• Try again, or use your server in Settings', 'sticky')
            break
          case 'not-provisioned':
            overlay.setStatus('✕ The AI model isn\'t on this device\n• Download it in Settings, or use your server', 'sticky')
            break
          default:
            overlay.setStatus('✕ This device couldn\'t name things\n• Try again, or use your server in Settings', 'sticky')
        }
      } else if (e instanceof LocalDetectionError) {
        // The Android app's own detector gave no answer. The photo is kept, or it says why not, as with no Scan server.
        const quality = frameQuality ? await frameQuality.catch(() => null) : null
        const said = noServerPhotoLines.line(quality, photoTapped, 'Photo kept · Local detection unavailable')
        if (said) overlay.setStatus(said, 'sticky')
      } else {
        const message = e instanceof Error ? e.message : String(e)
        const name = e instanceof Error ? e.name : ''

        if (name === 'NotAllowedError' || message.includes('NotAllowedError')) {
          overlay.setStatus(cameraDeniedStatus(), 'sticky')
        } else if (message.includes('Camera frame is uniform')) {
          // Said again after the awaits above, so the frame-validity guard's line stays (uniformFrameStatus): too dark,
          // with no toast, or a placeholder in place of the camera's picture, a camera lifecycle problem.
          const uniform = frameQuality ? await frameQuality.catch(() => null) : null
          if (uniform) {
            const said = uniformFrameStatus(uniform)
            overlay.setStatus(said.text, 'sticky', { toast: said.toast })
          }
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
      overlay.setStatus(fromHeadset ? 'Add a Scan server before export' : '✕ No Scan server set\n• Add one to export the 3D model', 'sticky')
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
      const partial = noServer && localRoomIsPartial()
      const result = await withoutAutosave(() => exportToGLB(
        { store, pointCloud, poseHistory, scanEntry, ...geoSession.exportFields(geoTracker.snapshot()), ...addressAnswer(geoTracker), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud, walkUpload: { destination: walkDestination, send: scanFetch } },
        { download: true, upload: !noServer, filenamePrefix: noServer ? keptModelPrefix(partial) : 'room-scan', autoSaved: false },
      ))
      if (androidMode() === 'hybrid' && canKeepModels()) {
        await keepModel(result.glb, result.filename, null).catch(() => {
          showToast(document, { message: 'Could not keep the local copy. Check phone storage.', kind: 'warn' })
        })
      }
      if (noServer) {
        await keepModel(result.glb, result.filename, null)
        overlay.setStatus(partial ? 'Partial scan saved. More views are needed to map the room.'
          : weakFromHeadset ? 'Saved here · Low quality, review scan'
            : fromHeadset ? '3D model saved on this headset' : '✓ 3D model saved on this phone', 'sticky')
        setAutosaveStatus(partial ? 'Partial scan saved on this phone' : '3D model saved on this phone')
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
        // A transient refusal (for example HTTP 500) is retried automatically even while the phone is online.
        const row = result.keptOnDevice && !needsSignIn ? await walkOutboxRow() : null
        if (row?.state === 'queued' && rowRefused(row)) {
          const message = fromHeadset ? 'Saved here · Retrying upload'
            : "Saved on this phone. The server didn't take the scan. We'll try again automatically."
          overlay.setStatus(message, 'sticky')
          setAutosaveStatus(message)
          return { outcome: 'queued' }
        }
        // The headset renders only the first line. Keep the next action on it.
        const queued = fromHeadset
          ? (needsSignIn ? 'Saved here · Sign in to send' : 'Saved here · Waiting for network')
          : (needsSignIn ? '⚠ Saved on this phone\n• Sends after you sign in' : '⚠ Saved on this phone\n• Syncs when you are back online')
        overlay.setStatus(queued, 'sticky')
        setAutosaveStatus(needsSignIn ? 'Scan saved — sign in to send it' : 'Scan saved — will sync when back online')
        return { outcome: 'queued' }
      }

      // The server refused it. Whether the device kept a copy depends on
      // whether the local download could still run — on a phone it usually
      // could not, and telling someone their scan is "saved locally" when no
      // file exists is worse than telling them it failed.
      // A scan the outbox kept is on this phone, in "Scans on this phone": that is a copy the device has, not "no local copy".
      reportFailure('upload_failed')
      const msg = result.keptOnDevice
        ? (fromHeadset ? 'Saved here · Server refused upload' : 'Server did not take the scan — it is kept on this phone')
        : result.savedLocally
          ? 'Scan saved locally — server sync failed'
          : 'Export failed — server rejected it and no local copy was saved'
      overlay.setStatus(msg, 'sticky')
      setAutosaveStatus(msg)
      // 'local-only' labels the button "Saved on device", which is true only of a copy the device wrote.
      return { outcome: result.savedLocally || result.keptOnDevice ? 'local-only' : 'failed' }
    } catch (error) {
      overlay.setStatus(fromHeadset ? 'Export failed · Try again' : '✕ Export failed\n• Try again', 'sticky')
      reportFailure('save_failed')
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
      // A snapshot that can't be written does not stop the upload (see keepSnapshot).
      const snapshotKept = await keepSnapshot(store)
      void checkStorageQuota(store, overlay)
      // Once the browser has closed the scan store's database (a full disk), or the snapshot could not be written, the
      // walk isn't on this phone, so no line may say it is. The upload still goes on.
      const keptOnPhone = !store.lostDatabase && !store.hasUnsavedPhotos && snapshotKept
      // While auto-capture runs, photos are kept on the phone and the walk goes up once, when it is stopped: an upload
      // after every photo made a new copy of the scan, and a new camera-frame set, each time. A save already running
      // when Stop is tapped holds back too, so the walk is not uploaded twice.
      // Nor with no Scan server: there is nowhere to send it, and Stop keeps the model.
      if (autoCapture.enabled || endingScan || appHasNoServer()) {
        setAutosaveStatus(onPhoneLine(appHasNoServer() && !canKeepModels() ? 'Photos kept on this phone' : 'On phone. Saves when you stop', keptOnPhone))
        return
      }
      if (pointCloud.count === 0 && store.currentRunDetections().size === 0 && poseHistory.length === 0) {
        setAutosaveStatus(onPhoneLine('Autosaved locally', keptOnPhone))
        return
      }
      if (discardAsks) {
        discardAsks = 'due'
        setAutosaveStatus('Autosave queued')
        return
      }
      // Only the writer's outbox can cancel an unsent autosave on Discard. Leave the snapshot on the phone if the
      // outbox could not open. An explicit Save still has the direct upload path.
      if (!scanOutbox) {
        setAutosaveStatus(onPhoneLine('Autosaved locally', keptOnPhone))
        return
      }
      pendingAutosaveEntry = ensureSessionScanEntry()
      const scanEntry = await pendingAutosaveEntry
      if (endingScan) return
      const result = await exportToGLB(
        { store, pointCloud, poseHistory, scanEntry, ...geoSession.exportFields(geoTracker.snapshot()), ...addressAnswer(geoTracker), qualitySummary: currentQualitySummary(), frameEpochs: scanFrameEpochs.snapshot(pointCloud), sceneGraph: provider.sceneGraph, lidarCloud, walkUpload: { destination: walkDestination, send: scanFetch } },
        { download: false, upload: true, filenamePrefix: 'autosave-room-scan', autoSaved: true },
      )
      const time = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      // The store is asked again here because the browser can close its database while the export runs. A scan the outbox
      // kept (one the server refused included) is on this phone whatever the scan store holds.
      const walkOnPhone = result.keptOnDevice === true || (!store.lostDatabase && !store.hasUnsavedPhotos && snapshotKept)
      // A walk the server took, or the outbox kept, still says so.
      setAutosaveStatus(result.uploadedFilename || result.upload === 'queued-offline' ? autosaveOutcomeText(result, time) : onPhoneLine(autosaveOutcomeText(result, time), walkOnPhone))
      // The sticky line says where the walk is too, so it takes the autosave line's words once the store lost its database.
      if (result.upload === 'failed') overlay.setStatus(`⚠ Server did not take the scan\n• ${onPhoneLine('It is only on this phone', walkOnPhone)}`, 'sticky')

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
      // An autosave that fails once the scan store lost its database leaves the walk in memory only. The line still says the
      // autosave failed, since nothing else here says the walk didn't go up, and then that it isn't on the phone.
      setAutosaveStatus(store.lostDatabase ? `Autosave failed. ${onPhoneLine('', false)}` : 'Autosave failed')
      console.error('[autosave]', error)
    } finally {
      pendingAutosaveEntry = null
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
  function clearPendingFloorPair() { startingPair.cancel() }
  const phoneSync = mountPhoneSync({
    onArm: clearPendingFloorPair,
    scene: () => provider.sceneGraph,
    run: () => store.arRunId,
    epoch: () => scanFrameEpochs.currentEpoch,
    blocked: tagBlocked,
    sample: async (x, y) => {
      if (!trackingIsUsable(provider.trackingStatus())) return null
      const tap = await tapSampler(x, y, { floor: null, rangeMaxM: MAX_TAG_RANGE_M })
      return tap.ok && tap.source !== 'floor-ray' ? tap.position : null
    },
    store: (position, label) => storeManualTag(position, label, undefined, null),
    hasTag: (key) => {
      const tag = store.getDetection(key)
      return tag?.origin === 'user' && store.isCurrentRun(tag) && tag.label === 'Sync point'
    },
    remove: (key) => store.removeDetection(key),
    hint: (line, title) => {
      autoCapture.paused = line !== null
      cameraHud?.setAdding(line, title)
    },
    toast: (text) => walkToast(text, 'map-pin'),
  })
  const startingPair = placeSync({
    scene: () => provider.sceneGraph,
    run: () => store.arRunId,
    epoch: () => scanFrameEpochs.currentEpoch,
    blocked: () => !!tagBlocked() || !!finishSheet?.open || arStopped,
    placed: phoneSync.placed,
    store: (position, label) => storeManualTag(position, label, undefined, null),
    remove: (key) => store.removeDetection(key),
    adopt: phoneSync.adopt,
    notify: (text) => walkToast(text, 'map-pin'),
  })
  clearPhoneReview = () => { startingPair.cancel(); phoneSync.clear() }
  if (nativeActive) provider.onFrameDiscontinuity?.(() => {
    startingPair.cancel()
    phoneSync.reset()
  })
  const syncControls = nativeActive && cameraHud
    ? mountSyncControls(document, cameraHud.element, provider, phoneSync) : null
  walkActions.cancelAdding = () => { addThing.disarm(); phoneSync.disarm() }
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
  // The shutter follows the setting, not whether photos are being taken now: the camera is drawn before they start and
  // Finish stops them with its sheet up. Read again as the walk starts (section 5), since Developer tools can turn the
  // switch over on Home with no reload. The shutter and the photos must both follow it.
  let photosByThemselves = autoCaptureWanted()
  const autoCapture = new AutoCapture(provider, doCapture, { hold: () => reanchor.recordingHeld || photosPaused || cameraTimedOut() })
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

  // ── Room (RoomPlan) ───────────────────────────────────────────────────────
  // The choice persists between room walks. Read the walk kind when opening More and saving, since it can change after
  // the native probe. Object walks must never start RoomPlan or overwrite the person's choice for their next room.
  const roomOffered = roomModelOffered(nativeProbe, nativeActive)
  const canOutlineRoom = () => roomOffered && walkKind !== 'object'
  function toggleRoomModel(): void {
    if (!canOutlineRoom()) return
    rememberRoomModel(!roomModelWanted())
    walkToast(roomModelWanted() ? 'Room outline on. You measure the walls when you save.' : 'Room outline off.', 'square-dashed')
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
    if (!PERSON_CAPTURE_ENABLED) return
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
    // Read as they are used: a fresh Android app is in Local mode until it connects its first server, on this same page.
    get footer() { return androidMode() === 'local' ? null : document.getElementById('panel-footer') },
    get readOnly() { return readOnlyScanner || androidMode() === 'local' },
    walkAccount: () => walkDestination,
    finalizePayload: () => ({
      glbFilename: currentSessionGlbFilename,
      pointCount: pointCloud.count,
      detectionCount: store.currentRunDetections().size,
      poseCount: poseHistory.length,
      qualitySummary: currentQualitySummary(),
    }),
    canStreamNow: () => !appHasNoServer() && !localHomeWalk() && !document.getElementById('start-screen') && !cameraTimedOut() &&
      !headsetPreview(provider) && activeXR8(provider)?.hasCameraStream !== false,
    dropScans: (sessionIds) => {
      // The walk goes on, and what it saves from here on is not one of them.
      store.forgetServerSessions(sessionIds)
      return dropUnsentScans(sessionIds)
    },
  })
  if (!readOnlyScanner) {
    deletedWalks?.addEventListener('message', ({ data }: MessageEvent<readonly string[]>) => {
      store.forgetServerSessions(data)
      void dropScansHere(data).catch((error: unknown) => console.warn('[main] could not delete the scans waiting on this phone:', error))
    })
  }
  kfStreamer.coverageTarget = () => arOverlay.patch
  function observeDetail(view: AcceptedView, jpeg: Blob, kept: boolean, current: () => boolean) {
    const allowed = () =>
      !readOnlyScanner &&
      walkKind !== 'object' &&
      !endingScan &&
      !arStopped &&
      !photosPaused &&
      !finishSheet?.open &&
      !reanchor.recordingHeld &&
      !cameraTimedOut() &&
      !headsetPreview(provider) &&
      !!view.arRunId &&
      view.arRunId === store.arRunId &&
      view.epoch === scanFrameEpochs.currentEpoch &&
      current()
    if (!allowed()) return
    const generation = ++photoGeneration
    void readDetail(jpeg, view)
      .then((sample) => {
        if (!sample || generation !== photoGeneration || !allowed()) return
        const detail = photoDetail(sample, lastSample)
        lastDetail = !kept && detail.useful ? { ...detail, advice: 'Retake in soft, even light.' } : detail
        detailHud?.show(lastDetail)
        detailsInMap?.show(lastDetail)
        if (!kept || !detail.useful) return
        if (walkKind === 'whole-home' && !kfStreamer.active)
          roomPass.note(jpeg, sample, lastDetail, lastSample)
        lastSample = sample
        if (!kfStreamer.active) localAngles.accept(view, view.epoch, store.arRunId)
        if (walkKind === 'whole-home') void homeStitch.photo(view, jpeg)
      })
      .catch(() => {
        /* A missed preview must never undo a captured photo. */
      })
  }
  kfStreamer.onAcceptedImage = (view, jpeg) => {
    const current = capturePlaceRequest()
    if (!view.requested || view.requested <= roomSinceRequest || view.requested <= newestImageRequest) return
    newestImageRequest = view.requested
    observeDetail(
      view,
      jpeg,
      true,
      () => current() && kfStreamer.active && !keyframeCountClosed && !sendingWatch.away(navigator.onLine),
    )
  }
  kfStreamer.onAcceptedView = (view) => {
    if (!keyframeCountClosed && (!roomSinceRequest || (view.requested ?? 0) > roomSinceRequest)) {
      roomPhotoViews.accept(view, scanFrameEpochs.currentEpoch, store.arRunId)
    }
  }
  function currentRoomPass() {
    const run = store.arRunId
    if (walkKind !== 'whole-home' || !run || readOnlyScanner || helperProjectId || isGuestLink(document) ||
        !(appHasNoServer() || staticScanSite()) || !homeAccess() || captureSession().signed ||
        kfStreamer.active || cameraTimedOut() || headsetPreview(provider) || endingScan || arStopped) return
    return roomPass.plan(store.localRoomPhotos(store.sessionId), run, checkpoints.room, scanFrameEpochs.currentEpoch)
  }
  function photoGuide(planes?: readonly ScenePlane[]) {
    if (cameraHeld?.verdict || !kfStreamer.active || headsetPreview(provider) || cameraTimedOut()) return null
    const object = walkKind === 'object'
    return roomPhotoViews.guide(scanFrameEpochs.currentEpoch, store.arRunId, object,
      object ? undefined : planes ?? provider.sceneGraph?.snapshot().planes)
  }
  kfStreamer.onStatus = (s) => {
    // The camera's Sending pill and the coach's line 7 follow it (src/capture/coach.ts).
    sendingWatch.observe(s, performance.now(), navigator.onLine)
    cameraFrames.onStatus({ ...s, signInNeeded: sendingWatch.signIn })
    const refused = startRefusedNotice(s)
    if (refused) overlay.setStatus(refused, 'sticky')
    if (s.active) keyframeCountClosed = false
    if (!keyframeCountClosed) latestKeyframeCount = s.sent
    // A closed session's status names none, and its count (held frames sent late included) is still that session's.
    photosSession = s.sessionId ?? photosSession
    if (photosSession) photosSentBySession.set(photosSession, Math.max(photosSentBySession.get(photosSession) ?? 0, s.sent))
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
      roomPhotoViews.reset()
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
  /** Whether this walk has somewhere to send photos for 3D and a camera to take them with. */
  function photosCouldGo(): boolean {
    return !appHasNoServer() && !localHomeWalk() && !readOnlyScanner && androidMode() !== 'local' && !captureOffReason && !kfStreamer.isTransitioning &&
      !cameraTimedOut() && !headsetPreview(provider) && activeXR8(provider)?.hasCameraStream !== false
  }
  /** Photos for 3D (More's switch, `#stream-btn`, which the headset panel presses too): starts or stops sending. */
  function toggleStream(): void {
    if (streamToggleBusy || kfStreamer.isTransitioning || (appHasNoServer() && !kfStreamer.active)) return
    if (!kfStreamer.active && localHomeWalk()) return
    if (!kfStreamer.active && cameraTimedOut()) {
      overlay.setStatus(cameraRetry, 'sticky')
      return
    }
    if (!kfStreamer.active && activeXR8(provider)?.hasCameraStream === false) {
      overlay.setStatus('Wait for live camera images before sending photos.', 'sticky')
      return
    }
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
        cameraFrames.requestStart(async () => {
          if (!cameraTimedOut()) await kfStreamer.start()
        })
          .catch(async (e) => {
            const failed = startFailedNotice(e, await loginAsks(0))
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
  /** Starts or stops the live stream: More's Share live and the side panel's button. Set where the broadcaster is made. */
  let setLiveStream: ((on: boolean) => void) | null = null

  // Finish, on the camera's well (A10): the way back to Home once a scan runs, which the native shells otherwise
  // lack (no reload, no back). It opens the Finish sheet (A15, ticket 0009), whose Save room saves the scan the way a
  // re-anchor ends one (src/ar/reanchor-host.ts: it waits briefly for a photo still being identified, uploads, and keeps
  // it on the phone while offline), finalizes a running keyframe stream, stops the AR session and goes back to Home. The
  // next scan starts empty (SCAN_ENDED_AT_KEY) and this one's record stays on the phone until the server has it
  // (src/capture/walk-records.ts).
  const endScanBtn = document.getElementById('stop-scan-btn') as HTMLButtonElement

  /** What this scan holds now, for the status line. */
  function scanTally(): ScanTally {
    const photos = [...store.captures.values()].filter((record) => record.arRunId !== undefined && record.arRunId === store.arRunId).length
    return { photos, objects: store.currentRunDetections().size, unread }
  }

  /**
   * With Room on, where the native session can (NativeARProvider.canCaptureRoom), RoomPlan takes the room on this scan's own
   * session before the save, which sends it with the scan. The whole scan is kept on this phone first, as the save would send
   * it: the app can end on Apple's screen, and the 3D dots, the camera path and the surfaces are nowhere else. A scan that
   * can't be kept is saved without its room. A photo still being taken or read first gets the time the save gives it, since it
   * needs the session. The session ends with the room capture, however that ends: AR has stopped under the scan, as after a
   * failure, so a scan kept open after a failed save says so and takes nothing more. With Room off, or where it is not
   * offered, nothing here runs.
   */
  async function captureRoomForScan(review?: SaveReview, partialRoom = false): Promise<void> {
    if (!canOutlineRoom() || !roomModelWanted() || !(provider instanceof NativeARProvider) || !provider.canCaptureRoom()) return
    const notMeasured = 'The room was not measured. Saving the scan…'
    if (await makeScanHost(review, partialRoom, true).finishScan(END_SCAN_CAPTURE_WAIT_MS) === 'failed') {
      roomOutline = { outcome: 'unavailable', reason: 'The scan could not be kept on this device first.' }
      overlay.setStatus(notMeasured, 'sticky')
      return
    }
    // The walk is saved from here on. An app that ends on Apple's screen sends it at the next start, which must not take it up
    // again as a walk that was cut short and say that its things were not exported.
    markScanEnded()
    overlay.setStatus('Measuring the room…', 'sticky')
    const room = await provider.captureRoom()
    const reason = 'stopped' in room ? room.stopped : 'reason' in room ? room.reason : undefined
    roomOutline = { outcome: room.outcome, ...(reason ? { reason: reason.slice(0, 200) } : {}) }
    if (room.outcome !== 'unavailable') {
      arStopped = true
      locationWatch.end()
      autoCapture.paused = true
      // The Person button's title, and the line a tap on it writes, now say that AR stopped, as after a failure.
      if (!clipRecorder) setPersonCaptureUI(false, '')
    }
    if (room.outcome === 'kept') {
      roomForUpload = room.room
      // Its furniture is in the scan's things before the save reads them. The second call writes what the first, if one was
      // already writing, did not have.
      followRoomScene()
      await sceneObjects?.syncNow()
      await sceneObjects?.syncNow()
      console.info(`[room] RoomPlan took the room: ${roomPlanSurfaceCount(room.room)} surfaces, frame ${room.room.frame}, ${room.dropped} left out${room.stopped ? `, unfinished (${room.stopped})` : ''}`)
    } else {
      console.warn(`[room] no room goes with this scan: ${room.outcome}${'reason' in room ? ` (${room.reason})` : ''}`)
    }
    const told = room.outcome === 'kept' || room.outcome === 'cancelled' ? 'Saving the scan…' : notMeasured
    overlay.setStatus(told, 'sticky')
  }

  // Set once AR has stopped under the scan (onSessionFailed, below): there is nothing more to capture, and Finish's Keep
  // scanning leaves auto-capture paused.
  let arStopped = false
  let xrEnded = false
  // The WebXR provider releases its camera state before the in-world Finish action.
  let previewAtLastFrame = false
  let timeoutAtLastFrame = false
  // That session was on a phone's own screen, so Finish doesn't call the device a headset.
  let xrHandheld = false
  const AR_STOPPED_TEXT = 'AR stopped. Tap Stop to save the scan.'
  /** The bytes of Finish's own upload as they go, for the sheet's bar: exportScan hands it to the outbox. */
  let finishUploadProgress: UploadProgress | undefined
  /** Whether Auto photos was on when Save room was tapped: Keep the scan open turns it back on. Null when no save ran. */
  let autoBeforeSave: boolean | null = null
  /** A17b: after this long a save offers Go to Home. */
  const STILL_SENDING_MS = 20_000

  // Ask and Finish must use the same camera and coverage evidence. Reading
  // this snapshot never pauses capture, chooses a Place or starts a save.
  function finishAssessment(things: number) {
    const quality = currentQualitySummary()
    const photos = photoGuide()
    const timedOut = xrEnded ? timeoutAtLastFrame : cameraTimedOut()
    const preview = timedOut || (xrEnded ? previewAtLastFrame : headsetPreview(provider))
    const counts = preview ? provider.sceneGraph?.counts() : undefined
    const pathOnly = preview && !things &&
      !pointCloud.count && !lidarCloud.count && !latestKeyframeCount && !store.captureCounts('run').total &&
      !counts?.planes && !counts?.meshes && !counts?.volumes
    return {
      photos, headset, xrEnded, handheld: xrHandheld, pathOnly, cameraTimedOut: timedOut, things, kind: walkKind,
      partialRoom: !readOnlyScanner && !preview && localRoomIsPartial(),
      sweep: photos || cameraHeld?.verdict || preview ? null : roomSweep.missing,
      ready: !preview && verdictShown === 'ready' && (cameraHeld?.verdict ?? quality.status) === 'ready',
      walkMs: walkStartedAt === null ? 0 : (walkEndedAt ?? performance.now()) - walkStartedAt,
      // driftEvents measures fast motion. Only frameShifts counts tracking resets.
      frameShifts: quality.frameShifts ?? 0,
      guidanceCodes: cameraHeld?.verdict ? undefined : quality.guidanceCodes,
      lowLightFrames: quality.lowLightFrames,
    }
  }

  /**
   * Finish (A15): one sheet over the running camera with the room's picture, what the walk found, its name and its
   * place. AR and the coach keep running under it, so Keep scanning loses nothing. No photo is taken under it, for
   * naming or for 3D and Keep scanning starts both again.
   */
  async function stopScan(): Promise<void> {
    if (endingScan || finishSheet?.open) return
    locationWatch.review(true)
    rescanGuide?.close()
    autoCapture.paused = true
    const detections = walkDetections()
    const server = appHasNoServer() || staticScanSite() ? null : walkServerName()
    // The capability report is read once per server and kept (src/shared/server-capabilities.ts): Home has read it.
    const builds = server === null ? 'unknown' : await Promise.race([
      serverBuilds3d().catch(() => 'unknown' as const),
      new Promise<'unknown'>((resolve) => setTimeout(() => resolve('unknown'), 400)),
    ])
    if (endingScan || finishSheet?.open) return
    // A return to the camera to repair a mark must not discard the chosen room or Place.
    let place = finishDraft ? finishDraft.place : selectedProject
    if (place?.projectId === selectedProject?.projectId) place = selectedProject
    // A tracking reset or photo acknowledgement may have arrived during the capability check.
    const canMark = nativeActive && walkKind !== 'object' && (!!provider.sceneGraph || phoneSync.lost) && !readOnlyScanner
    const assessment = finishAssessment(detections.size)
    const sheet = openFinishSheet(document, {
      ...assessment,
      labels: [...detections.values()].map((det) => det.label),
      roomName: finishDraft?.name ?? walkRoomName,
      place: place?.name ?? null,
      fixedPlace: helperProjectId !== null,
      linedUpWith: sessionCalibration && selectedProject ? selectedProject.name : null,
      server,
      photosSent: latestKeyframeCount,
      canBuild: builds === 'yes',
      readOnly: readOnlyScanner,
      // What the LiDAR layer kept, said where the person decides to save it: it goes into the 3D model, and so wherever that goes.
      lidarLine: readOnlyScanner ? null : lidarStopLine(lidarCloud.count, server === null ? 'phone' : 'server')
        ?? (keptWebDepth ? 'WebXR depth points are part of this model. Sharing it shares them.' : null),
    }, {
      sync: canMark ? {
        status: () => {
          const scene = provider.sceneGraph
          if (scene && phoneSync.placed() && !phoneSync.needsCheck() &&
            finishMarkReady(scene, scanFrameEpochs.currentEpoch, [...walkDetections().values()])) return 'ready'
          if (phoneSync.lost || (!phoneSync.placed() && sessionCalibration?.method === 'two-point-ground' && scanFrameEpochs.frameShifts > 0)) return 'lost'
          return sessionCalibration?.method === 'two-point-ground' || phoneSync.placed() ? 'unchecked' : 'missing'
        },
        place: xrEnded || arStopped ? undefined : (name) => {
          finishDraft = { name, place }
          walkRoomName = name || walkRoomName
          addThing.disarm()
          phoneSync.fromFinish(() => { if (!endingScan) void stopScan() })
        },
      } : undefined,
      drawHero: (into) => {
        const map = finishMap(document, walkFootprintRoom(), { preset: 'hero', directionTrusted: probeRuntimeLabel(provider, use8thWall) !== '8thwall' })
        showFinishMap(document, into, map)
        if (walkKind === 'object' || readOnlyScanner || assessment.pathOnly) return
        const epoch = scanFrameEpochs.currentEpoch
        // Snapshot once before export. A preview must never prevent a save on a low-memory handset.
        try {
          drawFinishPreview(document, into, map, {
            epoch, planes: provider.sceneGraph?.snapshot().planes, poses: poseHistory,
            features: pointCloud.previewPositions(epoch), depth: lidarCloud.previewPositions(epoch),
          })
        } catch {
          showFinishMap(document, into, map)
        }
      },
      from: () => cameraHud?.panel.getBoundingClientRect() ?? null,
      unread: () => (readOnlyScanner ? 0 : unread + Number(captureInFlight)),
      empty: () => assessment.pathOnly ? poseHistory.length < 2 : !hasUnsavedData() && !captureInFlight,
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
        void saveWalk(sheet, answer, () => place, (next) => { place = next })
      },
      discard: () => { void askDiscard() },
      stop: () => { void endWalk() },
      closed: (draft) => {
        if (finishSheet === sheet) finishSheet = null
        // Keep scanning or Back: the next Finish opens with the name typed and the Place picked here.
        if (!endingScan && draft) finishDraft = { name: draft.name, place }
        // Keep scanning: the walk goes on. With AR stopped there is nothing to capture, so auto-capture stays paused.
        if (!endingScan && !arStopped) locationWatch.review(false)
        if (!endingScan) autoCapture.paused = arStopped
      },
    })
    finishSheet = sheet
  }
  /** The WebXR session is gone. Keep the observed room for review and never resume a camera or a photo stream on it. */
  function leaveXr(handheld = false): void {
    xrEnded = true
    xrHandheld = handheld
    walkEndedAt = performance.now()
    arStopped = true
    locationWatch.end()
    autoCapture.paused = true
    disableCaptureControls('AR ended. Choose Finish to review this scan.')
  }
  endScanBtn.addEventListener('click', () => {
    // The in-session card has already released WebXR.
    if (pressedByXrPanel(endScanBtn)) leaveXr()
    void stopScan()
  })

  /**
   * Save room (A15 to A17): the walk is named and filed in its place, then saved and sent as Finish always saved it
   * (src/ar/reanchor-host.ts): the export, the outbox's upload, or the model kept on the phone with no Scan server.
   */
  async function saveWalk(sheet: FinishSheet, answer: FinishAnswer, placeOf: () => Project | null, setPlace: (place: Project) => void): Promise<void> {
    if (endingScan) return
    // Freeze this exact measured floor and user tag before any asynchronous work.
    // Even putting the phone down while waiting for photos can move AR into a new epoch.
    const source = store.sessionId, run = store.arRunId, base = apiBase()
    const sameWalk = () => store.sessionId === source && store.arRunId === run && apiBase() === base
    const sync = answer.includeSync
      ? reviewPhoneSync(provider.sceneGraph, scanFrameEpochs.snapshot(pointCloud), walkDetections(), phoneSync.key)
      : null
    const review: SaveReview | undefined = sync ? {
      sync, current: () => sameWalk() && stillReviewed(sync, walkDetections()), invalid: false,
    } : undefined
    const recheck = () => {
      if (sameWalk()) finishDraft = { name: answer.name, place: placeOf() }
      sheet.close()
      reopenWalk()
      overlay.setStatus('The scan or sync point changed. Review it before saving.', 'sticky')
      if (sameWalk()) void stopScan()
    }
    if (answer.includeSync && !review) return recheck()
    endingScan = true
    walkCompanion?.close()
    walkCompanion?.reset()
    startingPair.cancel()
    addThing.disarm()
    phoneSync.disarm()
    // A thing removed with its Undo still showing is removed now, so the save leaves it out.
    await settleRemovals()
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    autoBeforeSave ??= autoCapture.enabled
    if (autoCapture.enabled) autoCapture.disable()
    endScanBtn.disabled = true
    const name = answer.name
    const server = appHasNoServer() || staticScanSite() ? null : walkServerName()
    sheet.saving(name, server)
    // Back while the save runs leaves the sheet up: the save is under way, and Go to Home is offered after 20 s.
    sheet.onLeave(() => {})
    const ended: WalkEnd = { sheet, name, server, areaId: null, placeOf, setPlace, closing: null, includeSync: answer.includeSync, partialRoom: answer.partialRoom }
    try {
      if (captureInFlight || unread > 0) {
        // Freeze this destination before asynchronous work. Never carry a late result to a
        // different walk or publish an incomplete model while the camera copies its last image.
        let cancel = false
        const back = xrEnded ? null : () => { cancel = true }
        const result = await finishAfterPhotos({
          current: sameWalk,
          taking: () => captureInFlight,
          tail: () => identification,
          cancelled: () => cancel,
          update: () => sheet.processing(unread + Number(captureInFlight),
            [...walkDetections().values()].map((d) => thingTitle(d.label)), back),
        })
        if (result !== 'ready') {
          if (sameWalk()) finishDraft = { name, place: placeOf() }
          sheet.close()
          reopenWalk()
          if (result === 'changed') overlay.setStatus('The scan or server changed. Review it before saving.', 'sticky')
          if (xrEnded) void stopScan()
          return
        }
        sheet.saving(name, server)
      }
      if (!sameWalk() || (review && !review.current())) return recheck()
      const place = await placeForSave(placeOf(), setPlace)
      keptTitle = [name, place?.name].filter(Boolean).join(' · ') || null
      const room = await roomForWalk(place, name)
      if (!sameWalk() || (review && !review.current())) return recheck()
      ended.areaId = room?.areaId ?? null
      await fileWalk(place, room, name)
      // With Room on, RoomPlan takes the room first, and the save carries it.
      await captureRoomForScan(review, answer.partialRoom)
    } catch (error) {
      // A failed Place write can stop the save before the exporter has a chance to report a failure.
      console.warn('[finish] could not prepare the scan:', error)
      await showOutcome(ended, 'failed', error instanceof DOMException && ['QuotaExceededError', 'InvalidStateError', 'UnknownError', 'AbortError'].includes(error.name) ? 'storage' : 'preparing')
      return
    }
    if (!sameWalk() || (review && !review.current())) return recheck()
    const sending = { notKept: false }
    finishSending = sending
    let outcome: FinishOutcome
    try {
      outcome = await sendWalk(sheet, () => { void leaveSending(ended) }, review, answer.partialRoom)
    } finally {
      finishSending = null
    }
    ended.notKept = sending.notKept
    if (review?.invalid || (review && outcome === 'empty')) return recheck()
    if (review?.receipt) ended.syncPointStatus = review.receipt
    // A save that failed once the browser closed the scan store's database, with no save written to it since, failed on
    // this phone: the database won't open again, or the disk is full. So the sheet says so instead of naming the server.
    await showOutcome(ended, outcome, outcome === 'failed' && store.lostDatabase ? 'storage' : undefined)
  }

  /** What a save needs once it has ended: the sheet, the name, the server and the walk's end once it began. */
  interface WalkEnd {
    includeSync?: boolean
    partialRoom?: boolean
    syncPointStatus?: SavedScan['syncPointStatus']
    sheet: FinishSheet
    name: string
    server: string | null
    /** The room it saved into, whose page opens after it; null for none (a thing, or a room its place didn't take). */
    areaId: string | null
    placeOf: () => Project | null
    setPlace: (place: Project) => void
    /** The walk's teardown, once started: the stream finalized, AR stopped. */
    closing: Promise<void> | null
    /** The server had not closed the walk's photo session when the page stopped waiting for it. */
    stillClosing?: boolean
    /** The phone had no room to keep a copy before sending it: the toast after the reload says so. */
    notKept?: boolean
  }

  /** The place a save goes into: the one shown or picked, or Home, made now on a first save (decision 2). */
  async function placeForSave(place: Project | null, setPlace: (place: Project) => void): Promise<Project | null> {
    if (place || appHasNoServer() || staticScanSite()) return place
    // Offline, Home can't be made: the scan saves with no place and Home lists it under Not in a place. The server has 10 s
    // to answer, because the walk is only in memory until then.
    const home = (await homeScreen?.createHome(AbortSignal.timeout(ROOM_ANSWER_MS))) ?? null
    if (home) setPlace(home)
    return home
  }

  /**
   * The room a walk saves into: none for an Object walk, or with no name or place. A new one isn't asked of the server here.
   * The scan is kept on the phone first and brings it (src/project/new-room.ts). With no outbox to bring it, the place is
   * written now, as roomInPlace does.
   */
  async function roomForWalk(place: Project | null, name: string): Promise<{ areaId: string, area?: PlaceArea } | null> {
    if (walkKind === 'object' || !place || !name) return null
    // A room code can disambiguate two areas named alike. An explicit
    // Place or room rename still follows the ordinary save rules.
    if (selectedAreaId && place.projectId === selectedProject?.projectId &&
        place.areas?.some(a => a.areaId === selectedAreaId && a.kind !== 'site' && a.name === name)) {
      return { areaId: selectedAreaId }
    }
    if (!scanOutbox) {
      const room = roomForSave(place, name, [])
      if (!room.area) return { areaId: room.areaId }
      const target = await walkDestination
      if (!target) return null
      const added = await addBoundRoom(scanFetch, target, { projectId: place.projectId, area: room.area })
      return added.kind === 'room' ? { areaId: added.areaId } : null
    }
    // A save that kept nothing left the walk with its new room: saved again under that name, it is the same room.
    const entry = sessionScanEntry
    const own = entry?.projectId && entry.newArea ? [{ projectId: entry.projectId, area: entry.newArea }] : []
    return roomForSave(place, name, [...await waitingRooms(), ...own])
  }

  /**
   * The room a name saves into (ADR 0001: a room is an area of the place): the place's room of that name, or one added
   * now. Null for none: no name, no place, or a place that couldn't be written. Tripod, Video and Photos save with it
   * (0014): the server refuses a capture that names a room its place doesn't have.
   */
  async function roomInPlace(place: Project | null, name: string, setPlace: (place: Project) => void): Promise<string | null> {
    if (!place || !name) return null
    const epoch = ingestEpoch
    const room = roomForSave(place, name, await waitingRooms())
    if (epoch !== ingestEpoch) return null
    if (!room.area) return room.areaId
    const added = (await homeScreen?.addRoom(place, room.area)) ?? null
    if (!added) return null
    setPlace(added)
    return room.areaId
  }

  /**
   * Where Tripod, Video and Photos save (0014): the place shown or picked, or Home made now, and its room of that name,
   * made as Finish makes them. Null when the place couldn't be made. On a page whose boot gave up before the places were
   * read (an insecure one) there is none to make and the server files the pictures without one.
   */
  async function saveTarget(place: Project | null, name: string): Promise<SaveTarget | null> {
    if (!homeScreen) return { place: null, areaId: null }
    const epoch = ingestEpoch
    let chosen = place
    const setPlace = (next: Project) => { chosen = next }
    const into = await placeForSave(place, setPlace)
    if (epoch !== ingestEpoch) return null
    const areaId = await roomInPlace(into, name, setPlace)
    return epoch === ingestEpoch && chosen ? { place: chosen, areaId } : null
  }

  /** The walk's scan entry names its place and room before the export reads it, so the scan is sent with them. */
  async function fileWalk(place: Project | null, room: { areaId: string, area?: PlaceArea } | null, name: string): Promise<void> {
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
      entry.areaId = room?.areaId ?? null
    }
    if (room?.area) entry.newArea = room.area
    else delete entry.newArea
    await projectStore.updateScan(entry).catch((error: unknown) => console.warn('[finish] the scan entry keeps what it had:', error))
    // Home opens on the place the scan went into.
    if (place && helperProjectId === null) rememberPlaceSelection(place.projectId)
  }

  /** The save itself, with its bytes on the bar, and Go to Home once it has been sending for 20 s (A17b). */
  async function sendWalk(sheet: FinishSheet, goHome: () => void, review?: SaveReview, partialRoom = false): Promise<FinishOutcome> {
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
      return await (review || partialRoom ? makeScanHost(review, partialRoom) : scanHost).finishScan(END_SCAN_CAPTURE_WAIT_MS)
    } finally {
      clearTimeout(timer)
      finishUploadProgress = undefined
    }
  }

  /** The room the sheet's button names: empty for Home, when there is no room's page to open. */
  const roomToOpen = (end: WalkEnd): string => (end.areaId ? end.name : '')

  /** What the page does once it has reloaded (A17c): with `opens`, the room's page opens. */
  function rememberSave(end: WalkEnd, where: SavedScan['where'], opens: boolean): void {
    rememberSavedScan({
      where,
      ...(nativeActive && walkKind !== 'object' && !end.includeSync && where === 'uploaded' ? { standalone: true } : {}),
      ...(end.includeSync && where === 'uploaded' ? { syncPointStatus: end.syncPointStatus ?? 'unconfirmed' } : {}),
      ...(end.notKept && where === 'uploaded' ? { notKept: true } : {}),
      projectId: sessionScanEntry?.projectId ?? null,
      areaId: opens ? end.areaId : null,
      name: end.name,
      held: keyframes?.waiting ?? 0,
      ...(end.stillClosing ? { stillClosing: true } : {}),
      unlabelled: [...store.captures.values()].filter((photo) =>
        photo.sessionId === store.sessionId && photo.arRunId === store.arRunId && photo.status === 'failed',
      ).length,
    })
  }

  /** The walk ends once its scan is kept: the stream is finalized, AR stops and the next scan starts empty. Once. */
  function closeWalk(end: WalkEnd | null): Promise<void> {
    locationWatch.end()
    if (end?.closing) return end.closing
    const closing = (async () => {
      try { if (rtc?.isRunning) rtc.stop() } catch (e) { console.warn('[end scan] rtc', e) }
      // Begin finalization while AR still has its last pose, then release the camera
      // immediately. A remote server cannot keep capture running behind the sheet.
      let draining: Promise<unknown> | undefined
      try {
        if (kfStreamer.active) draining = kfStreamer.stop(leaveFinalizePayload())
      } catch (e) { console.warn('[end scan] keyframes', e) }
      // The point sampler asks AR for points every 750 ms and stops with it. Left running under Saved on this phone, it
      // went on asking a stopped 8th Wall engine until the page froze.
      scanner.stop()
      try { provider.stop() } catch (e) { console.warn('[end scan] AR', e) }
      if (draining) {
        let closed = false
        draining.then(() => { closed = true }, () => {})
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([draining, new Promise(resolve => { timer = setTimeout(resolve, 10_000) })])
        } catch (e) { console.warn('[end scan] keyframes', e) }
        finally { clearTimeout(timer) }
        if (end && !closed) end.stillClosing = true
      }
      if (!readOnlyScanner) markWalkEnded()
    })()
    if (end) end.closing = closing
    return closing
  }

  /** Back to Home once the walk has ended: `remember` runs again with the frames the stream's stop sent. */
  async function goHome(end: WalkEnd | null, remember?: () => void): Promise<void> {
    await closeWalk(end)
    remember?.()
    await dropWalkBack()
    reopenHome()
  }

  /** Go to Home while the scan is still sending (A17b): the outbox sends it after the reload. */
  async function leaveSending(end: WalkEnd): Promise<void> {
    const remember = (): void => rememberSave(end, 'queued', false)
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
  async function showOutcome(end: WalkEnd, outcome: FinishOutcome, failure?: 'storage' | 'preparing'): Promise<void> {
    const { sheet, name } = end
    const server = end.server ?? ''
    // The place may have filed the scan in its own room of that name, or in none.
    const row = await walkOutboxRow()
    if (row?.newRoom) end.areaId = rowRoom(row) ?? null
    if (outcome === 'uploaded') {
      const remember = (): void => rememberSave(end, 'uploaded', true)
      remember()
      await goHome(end, remember)
      return
    }
    if (outcome === 'empty') {
      await goHome(end)
      return
    }
    if (outcome === 'failed') {
      // What captureRoomForScan kept is still on this phone, so that is saved, without the room.
      if (keptBeforeRoom !== null) {
        if (row?.filename === keptBeforeRoom) {
          void closeWalk(end)
          return sendAgain(end, row)
        }
        if (appHasNoServer()) return showOutcome(end, 'kept')
      }
      // Nothing was kept, so ending the walk would lose its 3D dots: Try again, or Keep the scan open.
      sheet.ended({
        kind: 'no-copy', failure,
        server: end.server,
        tryAgain: () => {
          endingScan = false
          void saveWalk(sheet, { name, includeSync: end.includeSync, partialRoom: end.partialRoom }, end.placeOf, end.setPlace)
        },
        keepOpen: () => {
          reopenWalk()
          sheet.close()
          if (xrEnded) void stopScan()
        },
      })
      return
    }
    // The scan is kept on this phone from here on, so the walk ends under the sheet.
    void closeWalk(end)
    if (outcome === 'kept') {
      const remember = (): void => rememberSave(end, 'queued', true)
      remember()
      sheet.ended({ kind: 'kept-model', partialRoom: savedPartialRoom, name: roomToOpen(end), open: () => { void goHome(end, remember) } })
      return
    }
    if (outcome === 'queued' && !(row && rowRefused(row))) {
      const remember = (): void => rememberSave(end, 'queued', true)
      remember()
      sheet.ended({ kind: 'offline', name: roomToOpen(end), server, signIn: savedScanNeedsSignIn, hold: staticScanSite() ? (headset ? "It's kept on this headset. There is no Scan server here." : "It's kept on this phone. There is no Scan server here.") : destinationHold(row), open: () => { void goHome(end, remember) } })
      return
    }
    if (outcome === 'queued') rememberSave(end, 'queued', false)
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
    if (after?.newRoom) end.areaId = rowRoom(after) ?? null
    if (!after || after.state === 'synced') {
      if (end.includeSync) end.syncPointStatus = after?.syncPointStatus ?? 'unconfirmed'
      const remember = (): void => rememberSave(end, 'uploaded', true)
      remember()
      await goHome(end, remember)
      return
    }
    if (rowRefused(after)) {
      showRefused(end, after)
      return
    }
    const remember = (): void => rememberSave(end, 'queued', true)
    remember()
    end.sheet.onLeave(() => { void goHome(end, remember) })
    const signIn = after.reason === SIGN_IN_WAIT || await loginAsks(0)
    end.sheet.ended({ kind: 'offline', name: roomToOpen(end), server: end.server ?? '', signIn, hold: destinationHold(after), open: () => { void goHome(end, remember) } })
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
    ['location', () => locationWatch.end()],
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

  // The headset gets only in-frame world positions and labels. No image bytes or history.
  connectWalkTags(document, () => {
    if (tagBlocked() || !trackingIsUsable(provider.trackingStatus())) return []
    const tags: WalkTag[] = []
    for (const [key, d] of walkDetections()) {
      const tag = walkTag(key, d, thingIsUnsure(d, LOW_CONFIDENCE))
      if (tag) {
        if (arOverlay.focused.has(key)) tag.highlighted = true
        tags.push(tag)
      }
    }
    return tags
  })

  // WebXR can inspect the current walk without exposing the store, thumbnails or uncommitted removals.
  document.addEventListener('scan:xr-things', (event) => {
    const reply: unknown = (event as CustomEvent<unknown>).detail
    if (typeof reply === 'function') reply([...walkDetections().values()].map((d) => d.label))
  })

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
    await commitRemovals(keys, (key) => store.removeDetection(key))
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
    offline: () => sendingWatch.away(navigator.onLine),
    server: walkServerName,
    subscribe: (listener) => {
      thingsListeners.add(listener)
      return () => { thingsListeners.delete(listener) }
    },
    addThing: () => { phoneSync.disarm(); addThing.arm() },
    rename: (key) => { void renameThing(key) },
    confirm: confirmThing,
    remove: removeThing,
  }
  // Capture the coordinate frame when the menu opens. Never apply a tap on
  // a stale row to a matching label in a different walk.
  function rescanAction() {
    const guide = rescanGuide
    if (!guide || headsetPreview(provider)) return
    const epoch = scanFrameEpochs.currentEpoch, walk = store.arRunId, session = store.sessionId
    const ids = new Map([...walkDetections()].map(([key, row]) => [key, row.detectionId]))
    return (key: string, label: string) => {
      const current = walkDetections().get(key)
      if (guide !== rescanGuide || epoch !== scanFrameEpochs.currentEpoch || walk !== store.arRunId ||
          session !== store.sessionId || !current || current.label !== label || ids.get(key) !== current.detectionId) {
        walkToast('The view changed. Select the tag again.', 'scan-line')
        return
      }
      const answer = guide.talk({ action: 'pin', point: 'selection' }, { selectedKey: key })
      if (!answer.applyGuide?.()) walkToast(answer.applyGuide ? 'Select the tag again.' : answer.answer, 'scan-line')
    }
  }
  walkActions.things = () => { openThingsSheet(document, { ...thingsDeps, rescan: rescanAction() }) }
  walkActions.bubble = (keys) => { openThingsSheet(document, { ...thingsDeps, rescan: rescanAction() }, keys) }
  walkActions.thing = (key) => {
    const det = walkDetections().get(key)
    if (!det) return
    const lost = det.placement === 'fallback'
    const at = provider.getPose().position
    const metres = Math.hypot(det.worldPos.x - at.x, det.worldPos.y - at.y, det.worldPos.z - at.z)
    const rescan = rescanAction(), label = det.label
    const companion = walkCompanion, epoch = scanFrameEpochs.currentEpoch, run = store.arRunId
    const identity = det.detectionId
    openThingCard(document, {
      label: det.label,
      confidence: det.confidence,
      unsure: thingIsUnsure(det, LOW_CONFIDENCE),
      lost,
      distance: detectionDistanceText(det, metres) || null,
    }, {
      rescan: rescan ? () => rescan(key, label) : undefined,
      ask: companion && !lost && briefKind(label) !== 'object' ? () => {
        const next = walkDetections().get(key)
        if (companion !== walkCompanion || epoch !== scanFrameEpochs.currentEpoch || run !== store.arRunId ||
            !next || next.label !== label || next.detectionId !== identity || !companion.openTag(key))
          walkToast('The view changed. Select the tag again.', 'scan-line')
      } : undefined,
      rename: () => { void renameThing(key) },
      confirm: () => confirmThing(key),
      remove: () => removeThing(key),
    })
  }

  /** Pause photos (A14): no photo for naming or for 3D until it is turned off, and the camera says so. */
  function setPhotosPaused(on: boolean): void {
    photosPaused = on
    if (on) resetPreview()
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
    addThing: () => { phoneSync.disarm(); addThing.arm() },
    syncPoint: () => nativeActive && walkKind !== 'object' && provider.sceneGraph
      ? { placed: phoneSync.placed(), start: () => { addThing.disarm(); phoneSync.arm() } }
      : null,
    captureOff: () => captureOffReason ?? (cameraTimedOut() && !kfStreamer.active ? cameraRetry : null),
    personOffered: PERSON_CAPTURE_ENABLED,
    personBlocked: personClipReason,
    personRecording: () => personRecordingLabel,
    person: togglePersonCapture,
    roomOffered: canOutlineRoom,
    roomOn: roomModelWanted,
    room: toggleRoomModel,
    checkOffered: () => reanchor.checkOffered,
    check: () => reanchor.startCheck(),
    // Read by the row on a tap, once the broadcaster below exists.
    live: WEBRTC_LIVE_ENABLED ? { on: () => rtc?.isRunning === true, set: (on) => setLiveStream?.(on) } : undefined,
    tips: () => openHelp('scanner', document, backStack()),
    discard: () => { void askDiscard() },
  })
  walkActions.more = () => { walkMore?.open() }
  walkActions.sending = () => {
    if (!kfStreamer.active) {
      toggleStream()
      return
    }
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
    if (endingScan || discardAsks) return
    discardAsks = 'open'
    // A save still on its way counts as saved: Discard can't call back an upload the server is taking.
    const saved = Boolean(sessionScanEntry?.scanFilename || pendingAutosaveEntry)
    const photos = walkPhotosSent() + kfStreamer.waiting
    const discard = await confirmSheet(document, {
      title: WALK_COPY.discardTitle,
      body: discardBody(walkDetections().size, walkServerName(), photos, headsetGuidance() ? 'headset' : 'phone'),
      action: WALK_COPY.discard,
      keep: xrEnded ? 'Back to review' : WALK_COPY.keepScanning,
      also: saved ? discardSavedLine(walkServerName()) : undefined,
    }).finally(() => {
      if (discardAsks === 'due') autoSaveQueued = true
      discardAsks = null
    })
    if (discard) await discardScan()
    else if (autoSaveQueued && !autoSaveInFlight) queueAutoSave()
  }

  /**
   * Discard: the walk is deleted from this phone and the scan ends without saving, back to Home. Photos already sent
   * stay on the server, as A14c2 says, and so does a scan an autosave already sent, whose Place entry is kept with it.
   */
  async function discardScan(): Promise<void> {
    if (endingScan) return
    endingScan = true
    locationWatch.review(true)
    startingPair.cancel()
    addThing.disarm()
    phoneSync.disarm()
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    if (autoCapture.enabled) autoCapture.disable()
    endScanBtn.disabled = true
    try { if (rtc?.isRunning) rtc.stop() } catch (e) { console.warn('[discard] rtc', e) }
    // Stop both senders now. A slow frame upload must not give the outbox time to start sending this walk.
    const stopped = (async () => {
      try {
        if (kfStreamer.active) await Promise.race([kfStreamer.abandon(leaveFinalizePayload()), new Promise((resolve) => setTimeout(resolve, 5_000))])
      } catch (e) { console.warn('[discard] keyframes', e) }
    })()
    const entry = sessionScanEntry ?? await pendingAutosaveEntry?.catch(() => null)
    try {
      if (entry) await scanOutbox?.discardAutosaves(entry.scanId)
      if (keptBeforeRoom && appHasNoServer()) await deleteKeptModel(keptBeforeRoom)
    } catch (error) {
      // A reload could still send the stored scan. Leave the walk open for a retry.
      console.warn('[discard] could not remove the pending scan:', error)
      endingScan = false
      if (!finishSheet?.open && !arStopped) locationWatch.review(false)
      endScanBtn.disabled = false
      walkToast("Couldn't delete the saved copy. Try Discard scan again.", 'circle-alert')
      return
    }
    await stopped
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
    locationWatch.end()
    resetScanner(count)
    try { provider.stop() } catch (e) { console.warn('[discard] AR', e) }
    if (!readOnlyScanner) markWalkEnded()
    await dropWalkBack()
    reopenHome()
  }

  /** A14c1: once the walk has begun, Back with no sheet open asks before it leaves. Pushed once, under every sheet. */
  let walkBackGuarded = false
  function guardWalkBack(): void {
    if (walkBackGuarded || readOnlyScanner) return
    walkBackGuarded = true
    backStack().push({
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
    await backStack().clear()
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
      placeThings: (things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, fallback?: boolean, description?: string, captureIndex?: number }>) => {
        const at = Date.now()
        return store.upsert(new Map(things.map((thing, i): [string, WorldDetection] => [`${thing.label}:${i}`, {
          label: thing.label,
          bbox: [0.4, 0.4, 0.6, 0.6],
          confidence: thing.confidence ?? 0.9,
          description: thing.description ?? thing.label,
          detectionId: `test-${i}`,
          observations: [],
          lastSeenAt: at,
          worldPos: { x: thing.x, y: thing.y, z: thing.z },
          worldRot: { x: 0, y: 0, z: 0, w: 1 },
          captureTimestamp: at + i,
          foundAt: at + i,
          ...(thing.captureIndex !== undefined ? { captureIndex: thing.captureIndex } : {}),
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
  photosByThemselves = autoCaptureWanted()

  overlay.setStatus('Starting AR…')
  // Registered BEFORE start(), because start() is what arms the timer that
  // produces the verdict. Optional on the interface: only 8th Wall has the
  // signal (a WebXR runtime with no backing AR service rejects requestSession()
  // instead, which the catch below classifies).
  provider.onPreflightVerdict?.((verdict) => applyPreflightVerdict(verdict, overlay))
  // ARKit can stop the session under a running scan (NativeARProvider.onSessionFailed), and 8th Wall's camera can stay off after
  // the phone was locked (EighthWallProvider.onCameraLost, below): no more poses are coming, and the provider has stopped. The
  // person is told why, and the scan ends as Stop ends it, saved first. Before the first pose there is no scan to end, and the
  // verdict above has said why.
  const onSessionFailed = (failure: Pick<NativeSessionFailure, 'message' | 'beforeFirstPose'>): void => {
    if (failure.beforeFirstPose) return
    arStopped = true
    locationWatch.end()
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
  }
  if (provider instanceof NativeARProvider) provider.onSessionFailed(onSessionFailed)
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
    // A rejected session can mean unsupported features even when AR was advertised.
    const verdict = startFailureVerdict(e, { appShell: isNativeShell() })
    // Home is still standing on this path and the page that says why opens over it (A32), with a way round that needs no
    // AR. A phone that can't scan as you walk is remembered as one, so Home offers Tripod first from here on. Any other
    // failure may go on a second try, so Scan a room stays and starts on a page loaded again.
    startSpent = true
    if (verdict.problem === 'no-live') {
      // Replace the tentative support probe with what happened on the headset.
      if (headsetImportsOnly()) applyPreflightToStartScreen(verdict)
      else setStartButtonState('unavailable', verdict.headline)
    }
    // Caught live 2026-08-26 on an XREAL companion device: navigator.xr
    // reported immersive-ar supported, but requestSession() rejected with
    // "The specified session configuration is not supported" because the
    // device has no ARCore installed — isSessionSupported() answers whether
    // the API exists, not whether a backing AR service does. What the page said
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
    showCantStart(verdict.problem ?? 'didnt-start')
    return
  }
  activeXR8(provider)?.onCameraLost(() => onSessionFailed({ message: 'the camera did not start again.', beforeFirstPose: false }))
  // A native session that could not start has handed the scan to the web runtime, which leaves the camera to a person clip.
  if (!clipRecorder) setPersonCaptureUI(false, '')
  // This page's SLAM frame begins here. Everything the store saves from now on carries this run's id, and
  // what it held before (a resumed session, a loaded one) is another run's: stored, not shown, not exported.
  walkDestination = staticScanSite() ? Promise.resolve(null) : startDestination()
  store.bindWalk(appHasNoServer() || staticScanSite() ? undefined : localCaptureOwner(captureDestination(), captureSession().signed), walkDestination)
  store.startArRun()
  followRoomScene()
  // Only now is the start screen no longer the user's way out: AR is running,
  // so the live camera behind it is the thing to look at. A spec asserts this
  // (tests/mock-ftue.spec.ts expects #start-screen gone once scanning begins).
  homeCompanion?.destroy()
  homeCompanion = undefined
  document.getElementById('start-screen')?.remove()
  settleFirstWalk(true)
  // The camera's walk begins: the Recording timer starts now and the coach takes over from the loading line (A09).
  photosSentBySession.clear()
  photosSession = null
  roomSweep.reset()
  roomPhotoViews.reset()
  noServerPhotoLines.reset()
  walkStartedAt = performance.now()
  cameraHud?.show()
  function roomBoundary(doorId?: string) {
    if (!doorId) checkpoints.advance(performance.now())
    returnPass.reset()
    roomSweep.reset()
    roomSinceRequest = kfStreamer.requestsStarted
    roomPhotoViews.reset()
    resetPhotoDetail()
    roomPass.reset()
    passInMap?.show(currentRoomPass())
    rescanGuide?.close()
    const room = checkpoints.room
    if (store.captureCounts('run').total) void store.saveSnapshot().catch(() => {})
    cameraHud?.say('Room ' + room + ' · ' + (doorId ? 'Crossed a doorway' : 'New pass'), 'info')
    updateRoomPanel?.()
  }

  if (cameraHud && !readOnlyScanner && walkKind !== 'object') {
    detailHud = detailPanel(document)
    cameraHud.element.querySelector('.fp-coach')?.append(detailHud.panel)
    cameraHud.roomActions = () => {
      const box = document.createElement('div')
      box.className = 'fp-checkpoint'
      if (walkKind === 'whole-home' && !headsetPreview(provider)) {
        const status = document.createElement('div')
        const map = document.createElement('div')
        const next = document.createElement('button')
        next.type = 'button'
        next.className = 'fp-btn is-secondary'
        next.textContent = 'Start next room'
        passInMap = roomPassPanel(document)
        passInMap.show(currentRoomPass())
        updateRoomPanel = () => {
          const report = homeStitch.report()
          if (box.isConnected || !map.firstChild) map.replaceChildren(homeStitchSketch(document, report))
          const id = report.rooms.find((r) => r.visits.includes(checkpoints.room))?.id ?? checkpoints.room
          status.textContent =
            (separateTrack ? 'New track. Earlier coordinates are unaligned. ' : '') + 'Room ' +
            id +
            ' · ' +
            report.doors.length +
            ' confirmed links · ' +
            report.pending +
            ' pending · ' +
            report.loops +
            ' returns. ' +
            report.hint
        }
        updateRoomPanel()
        next.onclick = () => {
          if (
            !endingScan &&
            !arStopped &&
            !reanchor.recordingHeld &&
            !finishSheet?.open &&
            !headsetPreview(provider)
          )
            roomBoundary()
        }
        box.append(status, passInMap.panel, next, map)
      }
      detailsInMap = detailPanel(document)
      detailsInMap.show(lastDetail)
      const key = document.createElement('div')
      key.textContent = '! Retake   · Detail   ✓ Possible overlap'
      key.hidden = !lastDetail
      box.append(detailsInMap.panel, key)
      const download = photoDownload(document, store, store.sessionId)
      if (download) {
        box.append(download)
        const train = gpuButton(document, { store, id: store.sessionId })
        if (train) box.append(train)
      }
      return box
    }
  }
  // Home, Back or the device can end a WebXR session under the scan. A new one would start a new map, so the scan goes to
  // the review that Finish & exit opens. A review already open is opened again, without Keep scanning.
  activeWebXR(provider)?.onSessionLost((handheld) => {
    leaveXr(handheld)
    if (endingScan) return
    finishSheet?.close()
    void stopScan()
  })
  const cameraBar = cameraHud?.element.querySelector('.fp-cam-top')
  if (cameraBar && !readOnlyScanner && !helperProjectId && !isGuestLink(document)) {
    const host = document.createElement('span')
    host.className = 'walk-companion'
    cameraBar.append(host)
    const server = apiBase()
    // Keep rendering while the native credential store finishes its first read.
    // Cookie sign-out in a different tab also retires this walk's chat. Keep
    // capture and recovery independent of permission to send another question.
    let session = isNativeShell() ? undefined : capturePlaceRequest()
    if (!session) void shellSessionReady().then(() => {
      if (server !== apiBase() || !host.isConnected) return
      session = capturePlaceRequest()
      walkCompanion?.refresh()
    })
    function liveScope() {
      return endingScan || arStopped || finishSheet?.open || server !== apiBase() || !session?.() ? null
        : { key: JSON.stringify([server, store.sessionId, store.arRunId, scanFrameEpochs.currentEpoch]),
          walkKey: JSON.stringify([server, store.sessionId, store.arRunId]), label: 'Current walk' }
    }
    function liveCoverage(forGuide = false) {
      const tracking = provider.isTracking() && trackingIsUsable(provider.trackingStatus()) && !reanchor.recordingHeld
      const surfaces = walkKind === 'object' || !tracking ? undefined : provider.sceneGraph?.snapshot().planes
      const epoch = scanFrameEpochs.currentEpoch
      const planes = !surfaces ? undefined : roomCoverage({
        planes: surfaces, epoch, tracking,
        trackingOnly: headsetPreview(provider), photosSent: latestKeyframeCount, setupAvailable: false,
      }).counts
      const canVerify = forGuide && surfaces && !photosPaused && kfStreamer.active &&
        !headsetPreview(provider) && !cameraTimedOut() && !use8thWall && (provider.getFrameEpoch?.() ?? epoch) === epoch
      const patches = canVerify && surfaces
        ? roomPhotoViews.patches(surfaces, epoch, store.arRunId, kfStreamer.requestsStarted,
          provider.floorView ? provider.floorView()?.pose ?? null : provider.getPose())
        : undefined
      return { tracking, planes, patches, requested: canVerify ? kfStreamer.requestsStarted : undefined }
    }
    // Local matches can include custom labels. Only summarizeWalk's closed vocabulary leaves the device.
    const walkLabels = () => Array.from(walkDetections().values(), d => d.label.trim().toLowerCase())
    const focus = walkFocus(() => liveScope()?.key, () => provider.isTracking() ? readWalkTags(document) : [],
      () => provider.getPose())
    const webMapPoints = () => probeRuntimeLabel(provider, use8thWall) === '8thwall'
      ? pointCloud.pointsInEpoch(scanFrameEpochs.currentEpoch) : undefined
    // The 750 ms point-cloud poll is independent of actual camera frame arrival.
    const poseAge = () => (provider.getFrameEpoch?.() ?? scanFrameEpochs.currentEpoch) === scanFrameEpochs.currentEpoch
      ? provider.getPoseAgeMs?.() ?? null : null
    rescanGuide = mountRescanGuide(cameraHud!.element, () => {
      const scope = liveScope()
      if (!scope) return null
      const tags = [...walkDetections()].map(([key, d]) => ({
        key, identity: d.detectionId, manual: d.labelSource === 'user' || d.origin === 'user',
        kind: d.label.trim().toLowerCase(), unsure: thingIsUnsure(d, LOW_CONFIDENCE), unplaced: d.placement === 'fallback',
        observedIndex: d.labelSource === 'user' || d.origin === 'user' ? 0
          : d.observations.reduce((index, view) => view.sessionId === store.sessionId &&
              view.label.trim().toLowerCase() === d.label.trim().toLowerCase() &&
              (thingIsUnsure(d, LOW_CONFIDENCE) || view.confidence >= LOW_CONFIDENCE)
            // Current-run detector records may predate the observation list.
            ? Math.max(index, view.captureIndex ?? 0) : index, d.observations.length ? 0 : d.captureIndex ?? 0),
      }))
      return {
        scope: scope.key, walkKey: scope.walkKey, ...liveCoverage(true), tags, seen: footprintSeen,
        captureIndex: captureCount + Number(awaitingPhotoIndex),
        poseAgeMs: poseAge(),
        footprint: !use8thWall && walkKind !== 'object' && footprintFloor !== null && footprintEpoch === scanFrameEpochs.currentEpoch
          ? guideGrid : undefined,
        trackingOnly: headsetPreview(provider), cameraTimedOut: cameraTimedOut(),
        visibleFocus: arOverlay.visibleFocus, focusDirection: arOverlay.focusDirection,
        webMapPoints: webMapPoints(),
        gap: probeRuntimeLabel(provider, use8thWall) === '8thwall' ? null : footprintGap,
      }
    }, keys => { arOverlay.focused = new Set(keys) }, keys => walkActions.bubble(keys), (patch, tile) => {
      arOverlay.patch = patch
      guideTile = tile
    }, text => {
      // The same reset can bring a toast of its own (the re-anchor warning, the sync point's line, an Undo still open).
      // One toast shows at a time and a new one replaces it, so this line is left out while another one is up.
      if (!document.querySelector('.fp-toast')) cameraHud?.say(text, 'info')
    })
    // The headset renders a separate panel while the browser HUD is hidden.
    // Validate again at the moment of selection. A stale list must not focus a new tag.
    cameraHud!.element.addEventListener('scan:xr-find', event => {
      const name: unknown = (event as CustomEvent<unknown>).detail
      if (typeof name !== 'string' || !name || !liveScope() || !walkLabels().includes(name)) return
      rescanGuide?.start(name)
      event.preventDefault()
    })
    walkCompanion = mountSceneCompanion({
      host, surface: 'scanner', stack: backStack(),
      immersiveHost: cameraHud!.element, focus,
      guiding: rescanGuide.guiding,
      walkLabels,
      async saveShot(shot, current) {
        const expected = await walkDestination
        if (!current() || (expected ? !destinationCurrent(expected) : !appHasNoServer() && !staticScanSite())) return false
        const { observationScope, replaceDraft } = await import('./ui/fp/observation-store.ts')
        const draftScope = await observationScope()
        return keepRequestedShot(shot, expected, draftScope,
          () => current() && (!expected || destinationCurrent(expected)), replaceDraft)
      },
      scope: () => {
        const current = liveScope()
        if (!current) return null
        const count = walkDetections().size
        const preview = headsetPreview(provider)
        return { key: current.key, walkKey: current.walkKey, limitedMs: scanFrameEpochs.limitedMs,
          label: (preview ? 'Tracking preview' : 'Current walk') +
          ' · ' + count + (count === 1 ? ' tag' : ' tags'), preview }
      },
      walkTarget: () => {
        const { tracking, planes } = liveCoverage()
        const tags = walkDetections()
        const review = walkReview(tags.values(), d => thingIsUnsure(d, LOW_CONFIDENCE),
          tracking, latestKeyframeCount, planes)
        const beforeSave = () => {
          const facts = finishAssessment(tags.size)
          return { verdict: finishTitle(facts), pathOnly: facts.pathOnly, preview: headsetPreview(provider),
            webMapPoints: webMapPoints(), cameraTimedOut: facts.cameraTimedOut,
            pending: unread + Number(captureInFlight), resets: facts.frameShifts }
        }
        // Recheck the pinned patch now, rather than reporting an old HUD
        // state after a room revision or an acknowledgement between ticks.
        const progress = tracking ? rescanGuide?.update() : undefined
        const epoch = scanFrameEpochs.currentEpoch
        const now = performance.now()
        const capture: CaptureDiagnostic = {
          epoch, ...roomPhotoViews.receipts(epoch, store.arRunId, now),
          poseAgeMs: tracking ? poseAge() : null,
          target: progress?.target ?? null, state: progress?.state ?? 'unknown',
          ...(progress?.repeatedBlock ? { repeatedBlock: true } : {}),
        }
        const pointing = tracking ? focus.snapshot() : undefined
        const guide = rescanGuide
        return { ...review, capture, walkLabels, beforeSave, spatial: pointing?.spatial ?? {}, focus: pointing?.focus, guiding: guide?.guiding(),
          rescan: guide ? intent => guide.talk(intent, pointing ?? {}) : undefined }
      },
      onAction: id => {
        if (id === 'things') walkActions.things()
        if (id === 'more') walkActions.more()
        if (id === 'guide') rescanGuide?.start()
        if (id === 'show-selected') {
          const target = focus.snapshot().focus
          if (!target) return
          rescanGuide?.start(target.kind, () => {
            const next = focus.snapshot()
            return next.focus?.token === target.token ? next.picked : undefined
          })
        }
        if (id.startsWith('find:')) rescanGuide?.start(id.slice(5))
      },
    })
    globalThis.addEventListener('pagehide', rescanGuide.close)
    globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => {
      walkCompanion?.destroy()
      rescanGuide?.close()
      host.remove()
    }, { once: true })
  }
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
    syncControls?.draw(walkKind !== 'object' && !endingScan && !addThing.armed && !tagBlocked())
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
    // An absolute grid address is valid only within one tracking frame.
    if (footprintEpoch !== scanFrameEpochs.currentEpoch) resetFootprint(scanFrameEpochs.currentEpoch)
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
    const held = reanchor.recordingHeld || endingScan
    if (!trackingUsable || held || !provider.isTracking()) walkCompanion?.trackingLost()
    else walkCompanion?.checkSelection()
    const inserted = trackingUsable && !held ? pointCloud.add(frame.points, frame.epoch) : []
    // Separate from the live sharing stream. Drain during pauses as well, so
    // points from the wrong tracking epoch cannot resurface on resume.
    const xr = activeWebXR(provider)
    if (xr?.depthState && !depthScope?.()) xr.stopDepth()
    const measured = xr?.depthState ? xr.takeDepthPoints(frame.epoch) : []
    const depthAdded = measured.length && trackingUsable && !held && !finishSheet?.open
      ? pointCloud.add(measured, frame.epoch) : []
    if (depthAdded.length) keptWebDepth = true
    const added = inserted.length + depthAdded.length
    // The footprint's surface points are the ones the cloud took, over the floor the cloud has found (0006).
    footprintFloor = footprintFloorY(pointCloud.groundEstimate())
    if (inserted.length) footprintTiles.addPoints(inserted, footprintFloor)
    if (depthAdded.length) footprintTiles.addPoints(depthAdded, footprintFloor)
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
    // Keep the frame boundary with the pose. The provider may still report
    // isTracking() during a loss, before the next origin has been recovered.
    if (trackingUsable && provider.isTracking() && poseIsFinite(frame.pose) && !held) {
      poseHistory.push({ ...frame.pose, epoch: frame.epoch })
    }
    const firstPose = geoSession.startedAt === null
    geoSession.onFrame(frame.pose, trackingUsable && !held)
    if (firstPose && geoSession.startedAt !== null && !readOnlyScanner && !endingScan && !arStopped) locationWatch.begin(geoSession.startedAt)
    // The address lookup is read again as the walk begins, for a page whose earlier read had no session (a code sign-in
    // on the same server sends no event) or no answer. A report already read is kept, so this asks the server nothing.
    if (firstPose && geoSession.startedAt !== null && !readOnlyScanner) readAddressLookup()

    // Live geometry is available only when the experimental flag is enabled.
    rtc?.sendPoints(inserted)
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
    if (xr?.depthState && !held && !finishSheet?.open) {
      const firstDepth = depthNotice !== 'active' && keptWebDepth
      const missing = !depthNotice && (xr.depthState === 'unavailable' || xr.depthState === 'uncertain')
      if (firstDepth || missing) {
        depthNotice = firstDepth ? 'active' : 'missing'
        overlay.setStatus(firstDepth ? 'WebXR depth active' : 'No WebXR depth yet', 'sticky')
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
    const scene = provider.sceneGraph
    const planes = scene?.snapshot().planes
    if (planes) footprintTiles.setWalls(wallsOf(planes.filter(p => (p.epoch ?? 0) === frame.epoch)))
    // Count only usable poses during a walk. A tilt guides coverage and never counts as a measured plane.
    const recordingPose = !photosPaused && trackingUsable && !recordingPaused && provider.isTracking() && !held && poseIsFinite(frame.pose)
      && !finishSheet?.open && snap.lighting !== 'too-dark' && snap.driftRisk !== 'high'
    roomSweep.observe(walkKind === 'object' ? 'object' : 'room',
      recordingPose ? frame.pose.rotation : null, frame.epoch, frame.timestampMs)
    // This is advice on the live pose only. Aiming at a surface must never
    // make a return count as a saved photo, a metric fit or an anchor.
    const mode = provider.scaleMode?.()
    const age = provider.getPoseAgeMs?.()
    const fresh = age != null && age >= 0 && age <= MAX_CAPTURE_POSE_AGE_MS &&
      (provider.getFrameEpoch?.() ?? frame.epoch) === frame.epoch
    const active = fresh && recordingPose && walkKind !== 'object' && !headsetPreview(provider) &&
      !readOnlyScanner && !cameraTimedOut() && !rescanGuide?.guiding() && frame.epoch === scanFrameEpochs.currentEpoch
    const metric = mode === 'native-metric' || mode === 'webxr-metric'
    if (active && metric && walkKind === 'whole-home') {
      const step = {
        planes: planes ?? [],
        pose: frame.pose,
        epoch: frame.epoch,
        timestampMs: frame.timestampMs,
        points: frame.points,
      }
      const doorId = checkpoints.observe(step)
      if (doorId) roomBoundary(doorId)
      homeStitch.push({ ...step, room: checkpoints.room, doorId })
      updateRoomPanel?.()
    } else checkpoints.interrupt()
    if ((!recordingPose || (lastSample && lastSample.view.epoch !== frame.epoch)) && (lastSample || lastDetail))
      resetPhotoDetail()
    const back = returnPass.observe(store.arRunId, frame.epoch, mode,
      active ? frame.pose : null, frame.timestampMs, !kfStreamer.active)
    const accepted = kfStreamer.active && sendingWatch.state(performance.now(), navigator.onLine) === 'sending' &&
      !sendingWatch.away(navigator.onLine) ? roomPhotoViews
      : !kfStreamer.active && (appHasNoServer() || staticScanSite()) ? localAngles : null
    const angle = active && metric ? accepted?.secondAngle(planes, frame.epoch, store.arRunId, frame.pose) : undefined
    const photos = photoGuide(planes)
    updateCamera(snap, walkKind === 'object' ? undefined : roomCoverage({
      planes,
      epoch: frame.epoch,
      tracking: trackingUsable && !held && provider.isTracking() && poseIsFinite(frame.pose),
      trackingOnly: headsetPreview(provider),
      photosSent: latestKeyframeCount,
      setupAvailable: scene?.roomSetupAvailable ?? false,
      revisit: back ?? angle,
      framingHint: recordingPose ? photos?.framingHint : undefined,
    }), photos, recordingPose && !headsetPreview(provider) && !readOnlyScanner ? frame.epoch : undefined)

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
  // the same way or they never meet (src/rtc/live-room.ts). The editor waits
  // in the world it shows, which for a Place is `project-<projectId>`, so the
  // phone streams into the world of the Place the walk files into, read at
  // each connect: the Place can be chosen on Home after this page loaded.
  // Streaming to `?world=` or 'default' alone left the editor of a Place on
  // "Waiting for phone…" with no error.
  //
  // Not the same thing as where scans land: the room only names where the two
  // meet.
  if (WEBRTC_LIVE_ENABLED) {
    const { RtcBroadcaster } = await import('./rtc/broadcaster')
    const broadcaster = new RtcBroadcaster(() => walkLiveRoom(location.search, selectedProject?.projectId))
    rtc = broadcaster   // hand it to the pagehide teardown armed above
    /** The side panel's button and More's Share live say whether it streams, whatever started or stopped it. */
    const showLiveStream = (): void => {
      const button = panel.streamButton
      if (button) button.innerHTML = iconLabel('broadcast', broadcaster.isRunning ? 'Stop Stream' : 'Start Live Stream', { size: '15px' })
      walkMore?.refresh()
    }
    broadcaster.onStatus = ({ state, message }) => {
      const btn = document.getElementById('rtc-stream-btn') as HTMLButtonElement | null
      if (btn) {
        // Only show the badge while actively streaming
        btn.classList.toggle('is-visible', state === 'streaming')
      }
      if (state === 'error') overlay.setStatus(`✕ Live sharing error\n• ${message}`)
      showLiveStream()
    }
    const streamBtn = document.getElementById('rtc-stream-btn') as HTMLButtonElement | null
    streamBtn?.addEventListener('click', () => {
      // Clicking the LIVE badge stops the stream
      broadcaster.stop()
    })

    setLiveStream = (on) => {
      if (on === broadcaster.isRunning) return
      if (on) void broadcaster.start(canvas)
      else broadcaster.stop()
      showLiveStream()
    }
    // Wire the panel "Start Live Stream" button.
    panel.streamButton?.addEventListener('click', () => setLiveStream?.(!broadcaster.isRunning))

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
    const projectId = selectedProject?.projectId
    const owner = await walkDestination
    const current = () => !!owner && destinationCurrent(owner) && projectId === selectedProject?.projectId
    if (!owner || !projectId || !photo.localKey?.startsWith(projectId + ':') || !current()) return null
    const local = await projectStore.getReferencePhoto(photo.localKey).catch(() => null)
    if (!current()) return null
    if (local?.projectId === projectId && local.blob) return URL.createObjectURL(local.blob)
    if (!photo.url || !await verifyDestination(owner)) return null
    const url = new URL(apiUrl(photo.url), owner.server)
    if (url.origin !== owner.server || !url.pathname.startsWith('/projects/' + encodeURIComponent(projectId) + '/') || !current()) return null
    const res = await fetch(url.href, { redirect: 'error', cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return null
    const blob = await res.blob()
    return current() ? URL.createObjectURL(blob) : null
  }

  // The Place calibration: for this scan now, and for the one a re-anchor begins after a frame shift
  // (src/ar/reanchor-flow.ts). Resolves true when it made a calibration.
  async function calibrateScan(options: { afterTrackingLoss?: boolean } = {}): Promise<boolean> {
    if (!selectedProject) return false
    // An HTML-only prompt would stall startup or re-anchoring inside AR. The in-session panel
    // offers Sync point on the measured floor and does not need the phone's calibration sheet.
    if (activeWebXR(provider)?.requiresImmersiveControls) return false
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
    // A standalone object does not establish the first room in a Place.
    // Keep existing marks and tracking-loss recovery available.
    if (walkKind === 'object' && !hadMarks && !options.afterTrackingLoss) return false
    const placeName = selectedProject.name
    const calibration = await runProjectCalibration({
      provider,
      canvas,
      placeName,
      offerMarks: true,
      floorAim: nativeActive && walkKind !== 'object',
      afterTrackingLoss: options.afterTrackingLoss === true,
      context: () => contextText(selectedProject?.name ?? null, helperProjectId !== null, walkKind === 'object'),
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
      if (nativeActive && walkKind !== 'object' && calibration.floorPair &&
          sessionCalibration.method === 'two-point-ground' && sessionCalibration.scaleMode === 'native-metric' &&
          !sessionCalibration.floorCheckBypassed && !sessionCalibration.outsidePlaceFrame) {
        // A tracking change before the first tap does not invalidate two
        // subsequent measured taps. A shift during either tap or between
        // them must never be repaired by substituting the current epoch.
        if (calibration.floorPairEpoch !== undefined) startingPair.offer(calibration.floorPair, calibration.floorPairEpoch)
      }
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
        const place = selectedProject
        frameSync = await persistProjectSpatialFrame(projectStore, selectedProject, calibration.spatialFrame, {
          destination: await walkDestination,
          photos: calibration.referencePhotos,
          // A frame that replaces one the Place holds says which, and why (WP-08).
          replaces: calibration.replaces,
        })
        if (frameSync.status === 'queued' || frameSync.status === 'failed') {
          pendingAlignments.set(place, calibration.spatialFrame.createdAt)
        } else pendingAlignments.delete(place)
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
  await startingPair.check(performance.now())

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
  // Where this server was never answered for, the walk asks, once. Not on a headset, whose view shows no sheet, and not under
  // a mock runtime unless a test asks for it (?askphotos=1), as the first run does not (above).
  const asksForPhotos = !headset && (!searchParams.has('mock') || searchParams.has('askphotos'))
  const startPhotos = () => {
    if (endingScan || arStopped || finishSheet?.open) return
    if (!appHasNoServer() && !localHomeWalk() && !cameraFrames.autoStart() && asksForPhotos) void cameraFrames.askAtStart()
    // Photos are taken as the person walks unless they have turned that off.
    if (!readOnlyScanner && photosByThemselves) autoCapture.enable()
  }
  const xr8 = activeXR8(provider)
  if (cameraTimedOut()) {
    disableCaptureControls(cameraRetry)
  } else if (headsetPreview(provider)) {
    disableCaptureControls('Camera images unavailable in headset preview')
  } else if (xr8) {
    xr8.whenCameraStreams(startPhotos)
  } else startPhotos()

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
  function updateCamera(snap: QualitySnapshot, coverage?: RoomCoverage, photos = photoGuide(), recordingEpoch?: number): void {
    if (!cameraHud) return
    if (nativeActive) void startingPair.check(performance.now())
    const heldHint = reanchor.heldHint
    const base = currentQualitySummary()
    const verdict = cameraHeld?.verdict ?? displayedStatus(base.status, heldHint !== null)
    const now = performance.now()
    const walkMs = walkStartedAt === null ? 0 : (walkEndedAt ?? now) - walkStartedAt
    const stream = sendingWatch.state(now, navigator.onLine)
    // A walk that could send photos for 3D and is not: the camera says so, and a tap turns them on.
    const sending = stream === 'none' && photosCouldGo() ? 'off' : stream
    const trackingOnly = headsetPreview(provider)
    if (!xrEnded) {
      previewAtLastFrame = trackingOnly
      timeoutAtLastFrame = cameraTimedOut()
    }
    const sweep = cameraHeld?.verdict || photos || trackingOnly || timeoutAtLastFrame ? null : roomSweep.missing
    // An unfinished pass can lower a ready verdict. Never promote a tracking
    // hold or a rescan warning, even if every direction has been covered.
    const guidedVerdict = verdict === 'ready' && (photos?.next || sweep) ? 'needs-review' : verdict
    const pass = currentRoomPass()
    if (passInMap?.panel.isConnected) passInMap.show(pass)
    const livePass = !photosPaused && !reanchor.recordingHeld && !finishSheet?.open && !rescanGuide?.guiding() &&
      provider.isTracking() && trackingIsUsable(provider.trackingStatus()) ? pass : undefined
    const line = coach.update({
      object: walkKind === 'object',
      roomPass: livePass?.advice,
      headset,
      trackingOnly,
      cameraTimedOut: timeoutAtLastFrame,
      // While the server gives no answer a photo can't count toward the guide, so the coach asks for none.
      photos: !photosPaused && sending === 'sending' && !sendingWatch.away(navigator.onLine) ? photos : null,
      sweep: photosPaused ? null : sweep,
      revisit: recordingEpoch === undefined ? undefined : coverage?.revisit,
      loading: walkStartedAt === null,
      walkMs,
      lighting: cameraHeld?.lighting ?? snap.lighting,
      lostSustained: snap.trackingLostSustained && !snap.trackingNotStarted,
      driftRisk: snap.driftRisk,
      reflective: snap.reflectiveSurface,
      unreadAtCap: autoCapture.enabled && unread >= MAX_UNREAD_PHOTOS,
      notReaching: sending === 'not-sending' && (sendingWatch.signIn ? 'sign-in' : true),
      serverName: appHasNoServer() ? '' : serverName(new URL(apiUrl('/'), location.href).href),
      gap: footprintGap,
      // 8th Wall's pose is too rough to name a direction by, so the coach points at the map instead (A11).
      directionTrusted: probeRuntimeLabel(provider, use8thWall) !== '8thwall',
      trackingUsable: trackingIsUsable(provider.trackingStatus()),
      verdict: guidedVerdict,
      posed: !snap.trackingNotStarted,
      frameShifts: scanFrameEpochs.frameShifts - reanchor.heldShifts,
    }, now)
    coachShown = line
    // The footprint and shutter must agree with the tracking-only coach.
    verdictShown = trackingOnly || timeoutAtLastFrame ? 'needs-rescan' : guidedVerdict
    // With the phone's place unknown nothing can be pinned to the room, so no mark shows (A11c1).
    arOverlay.setSuspended(line.id === 'lost-place')
    rescanGuide?.update()
    // Use the existing header so guidance, surface coverage and Undo remain visible.
    if (previewHint && (now >= previewHint.until || !previewHint.current())) previewHint = undefined
    cameraHud.update({
      ...(coverage ? { coverage } : {}),
      recordingEpoch, sweep, photos,
      loading: walkStartedAt === null,
      walkMs,
      sending,
      coach: line,
      hint: heldHint,
      frameNotice: !previewHint && selectedProject && pendingAlignments.has(selectedProject) ? FRAME_NOT_SYNCED_TEXT : null,
      context: previewHint?.text ?? (livePass ? 'Room ' + checkpoints.room + ' · ' + passLabel(livePass) + ' · Map'
        : walkKind === 'whole-home' ? 'Room '+checkpoints.room+' · Map for next room'
        : contextText(selectedProject?.name ?? null, helperProjectId !== null, walkKind === 'object')),
      things: walkDetections().size,
      verdict: verdictShown,
      points: pointCloud.count,
      // Photos are taken as you walk; a tester who turned Auto photos off in Developer tools gets the shutter (decision 6).
      shutter: !photosByThemselves && !trackingOnly && !timeoutAtLastFrame,
    })
  }

  /**
   * One frame of the footprint: the camera's view adds to the tiles while tracking is good and the scan's frame isn't in
   * question, as the points are kept (0006), and the panel is drawn again at most every `FOOTPRINT_REDRAW_MS`.
   */
  function observeFootprint(now: number = performance.now()): void {
    // Feed coverage at up to 30 Hz, independent of a 60/120 Hz display.
    // Account for elapsed time once, never for time spent without tracking.
    if (lastObserveAt !== null && now - lastObserveAt < 1000 / 30 - 1) return
    const dt = lastObserveAt === null ? 0 : (now - lastObserveAt) / 1000
    lastObserveAt = null
    if (provider.isTracking() && trackingIsUsable(provider.trackingStatus()) && !reanchor.recordingHeld && !endingScan && !arStopped) {
      const read = provider.floorView
      const pose = read ? read.call(provider)?.pose : provider.getPose()
      if (pose && poseIsFinite(pose)) {
        lastObserveAt = now
        // Live viewers need the latest usable pose between the slower geometry batches.
        if (rtc?.isRunning) rtc.sendPose(pose, now)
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
  function walkFootprintRoom(grid = footprintTiles.snapshot()): FootprintRoom {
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
    guideGrid = footprintTiles.snapshot()
    const room = walkFootprintRoom(guideGrid)
    if (guideTile) room.guidePoint = [guideTile.col - guideGrid.col0 + .5, guideTile.row - guideGrid.row0 + .5]
    footprintGap = gapDirection(room).dir
    footprintSeen = room.tiles.reduce((n, tile) => n + (tile === 'seen' ? 1 : 0), 0)
    const paused = coachShown?.kind === 'block'
    cameraHud.drawFootprint(room, {
      state: paused ? 'paused' : verdictShown === 'ready' ? 'ready' : 'live',
      verdictReady: verdictShown === 'ready',
      directionTrusted: probeRuntimeLabel(provider, use8thWall) !== '8thwall',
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
  // A server action can populate this panel before the first camera result. Bind once for both sources: a photo's
  // result closes on any tap, as its hint says. A server action's leaves taps in its scrollable body alone.
  const dialog = document.getElementById('infer-dialog')
  dialog?.addEventListener('click', event => {
    if (resultTapCloses(dialog, event.target)) hideInferDialog()
  })
}

/** A09b: the camera over Home while AR starts, with only the loading line, no timer and no Sending pill. */
function showCameraLoading(place: string | null): void {
  if (!cameraHud) return
  cameraHud.update({
    loading: true,
    walkMs: 0,
    sending: 'none',
    coach: { id: 'loading', text: headsetGuidance() ? HEADSET_COACH.loading : COACH_COPY.loading, kind: 'start', icon: 'spinner' },
    hint: null,
    context: contextText(place, helperProjectId !== null, walkKind === 'object'),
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
     *
     * `toast: false` holds the line without the camera's toast, for what the camera already shows another way.
     */
    setStatus(text: string, priority: StatusPriority = 'normal', { toast: wanted = true }: { toast?: boolean } = {}) {
      writeStatus(document.getElementById('status-text'), text, priority)
      // On the camera an event the person must read shows as a toast above the footprint, for as long as the line holds
      // it. Ordinary writes are state, which the coach and the pills say now (ticket 0007).
      if (priority === 'sticky' && wanted && cameraHud) {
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

/** Where a warning is seen (src/ui/seen-notice.ts): the walk's camera while it shows, else Home. */
function noticePlaces(): NoticePlaces {
  return { camera: cameraHud, home }
}

/** What the scan outbox says of a scan it couldn't send or keep, where it is seen, with Scans on this phone on Home. */
function sayOutboxNews(notice: QueueNotice): void {
  const news = outboxNews(notice, () => openOutboxPage())
  if (news) sayWhereSeen(news, noticePlaces())
}

/**
 * Write the scan store's snapshot before an autosave's upload. Resolves false when the write failed: the browser closed
 * the database and it won't open again, or the disk is full. That is logged and the autosave goes on, because the upload
 * reads the scan from memory, as Save room's does (src/ar/reanchor-host.ts). A snapshot the store declined (an erased or
 * moved scan) resolves true, as it did when autosave ignored the answer.
 */
async function keepSnapshot(store: { saveSnapshot(): Promise<boolean> }): Promise<boolean> {
  return store.saveSnapshot().then(() => true, (error: unknown) => {
    console.warn('[autosave] the scan could not be kept on this phone; it is still sent:', error)
    return false
  })
}

/**
 * Make each removal whose Undo still shows, before a save. A removal is made in memory first and the save reads memory,
 * so a removal whose write fails (the scan store's database won't open) is logged and the others go on. Let through, the
 * failure stopped Save room before its sheet could end, and Save room then did nothing.
 */
async function commitRemovals(keys: string[], remove: (key: string) => Promise<unknown>): Promise<void> {
  for (const key of keys) {
    await remove(key).catch((error: unknown) => {
      console.warn('[finish] a removed thing could not be written on this phone (the save leaves it out):', error)
    })
  }
}

/** An autosave line that says the walk is on this phone, or what is true once the scan store lost its database. */
function onPhoneLine(line: string, keptOnPhone: boolean): string {
  return keptOnPhone ? line : "Phone storage is full. This walk isn't kept on the phone."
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

/** When a walk last ended in this tab (WALK_ENDED_SESSION_KEY), which the fix it kept counts from. 0 when never, or unreadable. */
function readWalkEndedHere(): number {
  try {
    return Number(sessionStorage.getItem(WALK_ENDED_SESSION_KEY)) || 0
  } catch {
    return 0
  }
}

function markWalkEndedHere(): void {
  try {
    sessionStorage.setItem(WALK_ENDED_SESSION_KEY, String(Date.now()))
  } catch {
    // The fix this walk kept then counts from when it was read.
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
  // An app reads the file itself when this is pressed (src/ui/fp/download-file.ts).
  link.href = signedHref(`/scans/${encodeURIComponent(uploadedFilename)}`, '')
  // Hint the save-as name; same-origin, so the browser honours it.
  link.download = uploadedFilename
  link.classList.remove('is-hidden')
}

async function resolveInitialProject(projectStore: ProjectStore): Promise<Project | null> {
  const list = await fetchPlaceList()
  const startOn = (storedSelection: string | null) => resolveInitialPlace({
    store: projectStore,
    list,
    queryProject: new URLSearchParams(location.search).get('project'),
    // Restored only when the server lists it, so a value some older build left names nothing (FN-015).
    storedSelection,
    // A helper's link names a place for one walk: this phone keeps the place it had.
    onQueryChoice: (projectId) => { if (helperProjectId === null) rememberPlaceSelection(projectId) },
  })
  // This tab's choice first, then the place Home showed when the app was last open (rememberPlaceSelection).
  const chosen = await startOn(storedPlaceSelection())
  if (chosen || !list.ok || !mayOpenPlace()) return chosen
  // None is kept: versions before wave 29 kept it for the tab alone. Or the kept one is gone from the server.
  const own = await placeOfThisPhone(projectStore, list.places)
  if (!own) return null
  rememberPlaceSelection(own.projectId)
  return startOn(JSON.stringify({ projectId: own.projectId }))
}

/**
 * Whether Home may open a place nobody chose. Not on a helper's link. Nor when "no place" is what is kept, on a phone back
 * from a helper's link or after the last place was deleted.
 */
function mayOpenPlace(): boolean {
  if (helperProjectId !== null) return false
  try {
    return (JSON.parse(storedPlaceSelection() ?? '{}') as { projectId?: string | null }).projectId !== null
  } catch {
    return true
  }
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
  const notice = storageNotice(modelBytes > 0 && modelBytes / q.usage > 0.3, () => openHomeSettings())
  overlay.setStatus(notice.text)
  // The phone hides the status line: the camera says it during a walk and Home anywhere else (CI-Engineering#614).
  sayWhereSeen(notice, noticePlaces())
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

  // Close the live rungs and let the resolver pick again, so the screen ends up
  // recommending something that can still run rather than a dead card with an
  // apology under it. Done here rather than at each call site because every dead
  // end ends up here — insecure context, no AR runtime, a failed start —
  // including the ones that return before the preflight probe runs.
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
            : phoneCaptureHint()

  const el = document.getElementById('ar-help')
  if (!el) return

  if (nextStep) {
    el.textContent = nextStep
  } else if (isPicoHeadset(ua)) {
    el.textContent = 'Live tracking unavailable. Choose Other ways to scan for options on this headset.'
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
 * there is not seen while the start screen stands. Once AR is running the start screen is gone and
 * the status line is the place again.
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
    if (signedIn) homeWays.resumeShared?.()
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
        void homeScreen?.refresh()
        homeWays.resumeShared?.()
      },
    })
  }

  // Home reads the server's places once any first run is over: the first run or the overlay covers it until then. A
  // sign-in there changes what the account chip says, so it is read again once it closes.
  const readHome = (): void => {
    homeMayRead = true
    if (helperProjectId === null) void homeScreen?.refresh()
    if (takeSettingsFirst()) openHomeSettings()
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
        if (how === 'other-ways') showWays()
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
    if (headsetGuidance()) {
      HEADSET_STEPS.forEach(({ title, points }, i) => {
        const heading = steps[i]?.querySelector('.onboard-title')
        const description = steps[i]?.querySelector('.onboard-desc')
        if (heading) heading.textContent = title
        if (description) description.textContent = points.map(point => `• ${point}`).join('\n')
      })
    }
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
    problem: appHasNoServer() ? { kind: 'no-server' } : null,
    serverAddress: scanServerOrigin(),
    live: liveHere(),
    rebuilds: 'unknown',
    serverName: appHasNoServer() ? '' : serverName(new URL(apiUrl('/'), location.href).href),
  })
}

/** The place Home shows, as section 1 keeps it (`selectedProject`); null before it, and for the Home not made yet. */
let homePlace: () => Project | null = () => null
const homePlaceId = (): string | null => homePlace()?.projectId ?? null

/** Set once any first run is over: Home reads the server's places from then on, as the start screen's list did. */
let homeMayRead = false
/** The place's name was tapped before Home's places could be read: the switcher opens once they can. */
let switcherOwed = false

/** The scans this phone keeps and hasn't sent (src/capture/scan-outbox.ts), once it is open. */
let scanOutbox: Awaited<ReturnType<typeof openScanOutbox>> = null

/**
 * Deletes the phone's own record of each walk the server has, or the person deleted (src/capture/walk-records.ts). Set
 * once the scanner's store is open and run again as the outbox sends a scan.
 */
let clearWalks: (options?: ForgetOptions) => Promise<void> = async () => {}

/**
 * Deletes the scans of these walks that this phone still holds unsent, with its records of the walks: Delete photos this
 * phone sent, in Settings and during a walk, takes the scans made from them. Resolves how many went.
 */
async function dropUnsentScans(sessionIds: readonly string[]): Promise<number> {
  // The scans wait in the tab that keeps them (src/shared/scanner-lock.ts), and a walk may be going on there.
  deletedWalks?.postMessage(sessionIds)
  return dropScansHere(sessionIds)
}

/** Between this browser's tabs: the walks one of them was asked to delete with their scans. */
const deletedWalks = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('companion-scan-deleted-walks')

async function dropScansHere(sessionIds: readonly string[]): Promise<number> {
  const dropped = await scanOutbox?.discardSessions(sessionIds) ?? []
  if (dropped.length > 0) await clearWalks({ deleted: dropped })
  return dropped.length
}

/** The room a kept scan saves into, for Scans on this phone: read from its scan entry once the Place store is open. */
let outboxScanName: (row: ScanOutboxRecord) => Promise<string | null> = async () => null

// Queued scans stay on the device. Only show an account-bound scan under
// its verified destination. One of a server without accounts shows while
// that server is away too. A legacy unbound item may be managed by date
// and size, but must not look up a place or reveal a room name.
function visibleOutboxRow(row: ScanOutboxRecord): boolean {
  return !row.destination || destinationKnown(row.destination)
}

/**
 * Scans on this phone (A17f, 0009): from a refused save, Settings and the scanner's button. `back` names Back, and
 * `closed` runs once the page has gone.
 */
function openOutboxPage(back = 'Back', closed?: () => void): void {
  const outbox = scanOutbox
  if (!outbox) return
  openScansOnPhone(document, {
    list: async () => (await outbox.list()).filter(visibleOutboxRow),
    retry: async (localId) =>
      (await outbox.list()).some(row => row.localId === localId && visibleOutboxRow(row)) && outbox.retry(localId),
    remove: async (localId) => {
      const row = (await outbox.list()).find((one) => one.localId === localId)
      if (!row || !visibleOutboxRow(row)) return 'missing'
      const result = await outbox.remove(localId)
      // A17e says the photos and things stay "until it's sent or you delete it". Opened over a refused save, the walk is over.
      if (result === 'removed' && row) await clearWalks({ deleted: row, walkEnded: closed !== undefined })
      return result
    },
    subscribe: (listener) => outbox.subscribe(listener),
    nameOf: async (row) => row.destination && destinationKnown(row.destination) ? outboxScanName(row) : null,
    server: () => serverName(new URL(apiUrl('/'), location.href).href),
    now: () => Date.now(),
    back,
    ...(closed ? { closed } : {}),
  })
}

/** Whether a kept scan waits for the server: tried, or kept offline and not one the server refused. */
function scanWaits(row: ScanOutboxRecord): boolean {
  return (row.state === 'local' || (row.state === 'queued' && row.reason !== null)) && !rowRefused(row)
}

/** The Scan server's address, as every request here uses it: the page's own in a browser. */
function scanServerOrigin(): string {
  return new URL(apiUrl('/'), location.href).origin
}

/** The rooms the scans on this phone bring to their places. None before the outbox is open. */
async function waitingRooms(): Promise<NewRoom[]> {
  return scanOutbox ? waitingRoomsOf((await scanOutbox.list().catch(() => [])).filter(row => row.destination && destinationKnown(row.destination))) : []
}

/**
 * The place and room of each scan this phone keeps and hasn't sent, from its scan entry and what its place answered. With
 * no entry (a Places store that couldn't be opened keeps none) the row's own Place and room count, so Home shows the scan
 * as waiting in its room and Delete place waits for it.
 */
async function unsentScans(projectStore: ProjectStore): Promise<WaitingScan[]> {
  if (!scanOutbox) return []
  const rows = (await scanOutbox.list()).filter(row => row.destination && destinationKnown(row.destination) && rowGoesLater(row))
  return Promise.all(rows.map(async (row): Promise<WaitingScan> => {
    const entry = row.scanKey ? await projectStore.getScan(row.scanKey).catch(() => null) : null
    return { projectId: rowPlace(row, entry), areaId: rowArea(row, entry), ...(row.state === 'uploading' ? { sending: true } : {}), ...(scanWaits(row) ? { waits: true } : {}) }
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

/** Home after a walk: a fresh page, as it was opened. A helper's goes to this phone's own Home, not back to the question. */
function reopenHome(): void {
  if (helperProjectId === null) leavePage(() => window.location.reload())
  else leaveHelper()
}

/** To this phone's own Home. With no place kept there, "no place" is: Home never opens the one it helped with by itself. */
function leaveHelper(): void {
  leavePage(() => {
    if (storedPlaceSelection() === null) rememberPlaceSelection(null)
    window.location.replace('/')
  })
}

/**
 * A helper's link (`&helper=1`, 0015): asks Scan into Home? before the camera. With no such place to read, a server that
 * wants a sign-in gets one, which comes back to this address (src/shared/sign-in-link.ts), and anything else is said.
 */
async function askHelper(place: Project | null, walk: () => void): Promise<void> {
  if (place?.projectId === helperProjectId) {
    openHelperAsk(document, { place: place.name, server: serverName(new URL(apiUrl('/'), location.href).href), start: walk, leave: leaveHelper })
    return
  }
  const read = await readPlaces()
  const problem = read.ok || read.problem === 'no-server' ? 'missing' : read.problem
  if (problem === 'sign-in') location.assign(apiUrl(signInHref()))
  else openHelperProblem(document, problemCopy(problem, navigator.onLine === false), leaveHelper)
}

function rememberPlaceSelection(projectId: string | null): void {
  const value = JSON.stringify({ projectId })
  try {
    sessionStorage.setItem(PLACE_SELECTION_SESSION_KEY, value)
    localStorage.setItem(PLACE_SELECTION_SESSION_KEY, value)
  } catch {
    // Storage blocked: the next visit opens on what placeOfThisPhone finds.
  }
}

/**
 * Whether location is already allowed, so starting it shows no prompt. Unknown counts as no. In the Android app only
 * Android's own answer counts: its web view goes on saying 'prompt' after a yes, which the app gives it for that one
 * question (ScanWebChromeClient).
 */
async function locationAllowed(): Promise<boolean> {
  return locationPermitted({ android: isAndroidShell(), bridge: scanARPlugin(), permissions: navigator.permissions })
}

/**
 * The editor (the 3D view until 0012 and 0013) on a place, and on one of its scans; with `edit`, to move it by hand.
 * editorPath() is /editor on a server and the public site, which rewrite it, and /viewer.html in a native shell, which
 * has no rewrite and would show the scanner.
 */
function openEditorOn(projectId: string | null, scanId: string | null = null, edit = false, view: Readonly<Record<string, string>> = {}): void {
  const query = new URLSearchParams()
  if (projectId) query.set('project', projectId)
  else query.set('world', 'default')
  if (scanId) query.set('scan', scanId)
  if (edit) query.set('edit', '1')
  for (const [key, value] of Object.entries(view)) query.set(key, value)
  leavePage(() => location.assign(editorPath(`?${query.toString()}`)))
}

/**
 * A Room page going to the editor names its room in the address (`/?project=<id>&room=<areaId>`), as the 3D view's Back
 * does, so the browser's Back comes back to it: takeRoomFirst opens the page again. An address that had no `project`
 * says so in the entry's state (`roomProjectAdded`). takeRoomFirst then takes the `project` off again with the room.
 */
function putRoomInAddress(projectId: string, roomId: string): void {
  const url = new URL(location.href)
  const state = url.searchParams.has('project') ? history.state : { ...(history.state as object | null), roomProjectAdded: true }
  url.searchParams.set('project', projectId)
  url.searchParams.set('room', roomId)
  history.replaceState(state, '', url)
  // Back can restore Home with the room already open. Consume the temporary address then too,
  // so a later reload respects a different Place chosen since returning.
  addEventListener('pageshow', (event) => { if (event.persisted) takeRoomFirst() }, { once: true })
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
  let state = history.state as Record<string, unknown> | null
  if (state?.['roomProjectAdded'] === true) {
    // Put there by putRoomInAddress. The place has been read from it by now. Left on, it would win over a place chosen
    // later on a reload (resolveInitialPlace's query parameter).
    url.searchParams.delete('project')
    const { roomProjectAdded: _added, ...rest } = state
    state = rest
  }
  history.replaceState(state, '', url)
  return projectId ? { projectId, roomId } : null
}

/**
 * Place settings opens the editor for what it doesn't edit on the phone (0005). The address of the entry the editor
 * leaves from names the place and Place settings (`&project=<id>&placeSettings=1`), so Back from the editor loads Home
 * with them and takePlaceSettingsFirst() opens the page again. `settings=1` is Settings' own (takeSettingsFirst()).
 */
function markPlaceSettingsBack(projectId: string): void {
  const url = new URL(location.href)
  url.searchParams.set('project', projectId)
  url.searchParams.set('placeSettings', '1')
  history.replaceState(history.state, '', url)
  // A browser that keeps Home in its back-forward cache shows it again as it was left (Place settings open) without
  // loading it. The mark comes off here then. Left on, the next reload would open this place's Place settings again.
  addEventListener('pageshow', (event) => { if (event.persisted) takePlaceSettingsFirst() }, { once: true })
}

/**
 * The place markPlaceSettingsBack() named, taken off the address with Place settings as it is read. Home has opened on
 * it by then (resolveInitialProject()). Left on, `project=` would open that place again on every later reload (a walk's
 * Finish, Try again, a sign-in) after the person had switched to another one. A reload shows Home.
 */
function takePlaceSettingsFirst(): { projectId: string } | null {
  const url = new URL(location.href)
  if (url.searchParams.get('placeSettings') !== '1') return null
  const projectId = url.searchParams.get('project')
  url.searchParams.delete('placeSettings')
  url.searchParams.delete('project')
  history.replaceState(history.state, '', url)
  return projectId ? { projectId } : null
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

/** What Share, Ask an AI and the question about Memory work on: the place, its server and how to ask it. */
function shareHost(place: Project, scanId: string | null, canEdit: boolean): ShareHost {
  const serverUrl = new URL(apiUrl('/'), location.href).href
  return {
    projectId: place.projectId,
    placeName: place.name,
    serverName: serverName(serverUrl),
    serverUrl,
    scanId,
    canEdit,
    token: '',
    request: (method, path, body) => fetch(apiUrl(path), {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...noQueueHeaders() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => null),
    signIn: () => signInFromHome(true),
  }
}

/** Share (A29, src/ui/fp/share.ts), from Home or a room's page. Loaded when it is first asked for: a walk never needs it. */
function openShareSheet(place: Project, scanId: string | null, canEdit: boolean): void {
  const host = shareHost(place, scanId, canEdit)
  void import('./ui/fp/share.ts').then(({ openShare }) => openShare(document, host))
    .catch(() => showToast(document, { message: cantReach(host.serverName), kind: 'err' }))
}

let homeCompanion: ReturnType<typeof mountSceneCompanion> | undefined

/**
 * Ask AI: the assistant over Home, about the place Home shows. It is the editor's (src/agents/scene-companion.ts) and
 * asks the same `POST /worlds/:slug/ask`. `selected` is null once a walk starts. A server that can't answer says why, with the person's own AI as the way on.
 */
function talkAbout(selected: () => Project | null): void {
  if (homeCompanion) return homeCompanion.open()
  homeCompanion = mountSceneCompanion({
    // The bar's Ask AI is its button.
    host: document.createElement('div'),
    surface: 'editor',
    stack: backStack(),
    scope: () => {
      const shown = selected()
      return shown
        ? { key: JSON.stringify([apiBase(), shown.projectId, captureSession().signed]), label: shown.name }
        : null
    },
    ask: async (question, history, signal) => {
      const asked = selected()
      if (!asked) throw new Error('No place')
      const [{ askScene, SceneRequestError }, { urgentReply }, { honestReply }] = await Promise.all([
        import('./agents/scene-client.ts'), import('./viewer/guide/urgentReply.ts'), import('./viewer/guide/honestReply.ts'),
      ])
      // The app's own words for somebody in danger, and for whether this is a person, come before any model's.
      const plain = urgentReply(question)?.response ?? honestReply(question)
      if (plain) return { answer: plain, local: true, source: 'On this device' }
      try {
        return await askScene({ slug: `project-${asked.projectId}`, scanIds: null, token: '' }, question, history, signal)
      } catch (error) {
        if (signal.aborted || !(error instanceof SceneRequestError)) throw error
        return { answer: error.message, local: true, source: 'On this device', actions: [{ id: 'own-ai', label: HOME_COPY.ownAi, icon: 'message-circle-question' }] }
      }
    },
    onAction: (id) => {
      if (id === 'own-ai') homeScreen?.ownAi()
      else if (id === 'things') home?.showList('things')
      else if (id === 'photos') homeScreen?.edit()
      else if (id.startsWith('find:')) home?.search(id.slice('find:'.length))
    },
  })
  homeCompanion.open()
}

/** Ask an AI (A30, src/ui/fp/ask-ai.ts) from Home itself, whose Back is Home. */
function openAskAi(place: Project): void {
  const host = shareHost(place, null, true)
  void import('./ui/fp/ask-ai.ts').then(({ openAskPage }) => openAskPage(document, host, { back: 'Home' }))
    .catch(() => showToast(document, { message: cantReach(host.serverName), kind: 'err' }))
}

/** Signs in again at the server in use (signInAgain), from Home or a page over it. `done` runs once Home reads it again. */
function signInFromHome(redirected = false, done?: () => void, others?: Promise<OtherSignIns>): void {
  signInAgain(document, () => {
    void refreshAccountState()
    void homeScreen?.refresh()
    done?.()
  }, redirected, others)
}

/**
 * `/?settings=1`, an address that opens Settings over Home (0015). Share no longer sends anyone here, but a 3D view still
 * open from an older version can. It is taken off the address and Settings opens once.
 */
function takeSettingsFirst(): boolean {
  const url = new URL(location.href)
  if (url.searchParams.get('settings') !== '1') return false
  url.searchParams.delete('settings')
  history.replaceState(history.state, '', url)
  return true
}

/** Settings (src/ui/fp/settings-screen.ts), from Home's Settings. */
function openHomeSettings(): void {
  openSettingsScreen({
    captureSetup: helperProjectId !== null || isGuestLink(document) ? undefined : () => homeWays.sharedRoom('setup'),
    waiting: async () => (scanOutbox ? (await scanOutbox.list()).filter((row) => row.state !== 'synced' && visibleOutboxRow(row)).length : 0),
    openWaiting: () => openOutboxPage(SETTINGS_COPY.title),
    dropScans: dropUnsentScans,
    help: () => { void runOnboarding().then(() => refreshAccountState()) },
    // A new server or a sign-in changes what Home and the account controls say.
    changed: () => {
      void refreshAccountState()
      void homeScreen?.refresh()
    },
    naming: settingsNaming,
    profile: { get: () => captureProfile, set: (profile) => { captureProfile = profile } },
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
  // Keep private models reachable after relaunch, ahead of the server-backed plan.
  const models = document.getElementById('kept-models-btn')
  const kept = [...container.children].filter((child) => child !== startButton && child !== models)
  const connect = (): void => {
    openFirstRun({
      welcome: true,
      back: { label: 'Home' },
      startWalk: () => startFirstWalk?.() ?? null,
      onEnd: () => {
        void refreshAccountState()
        renderHome()
        void homeScreen?.refresh()
      },
    })
  }
  const runWay = (id: WayId): void => {
    if (id === 'person' && !PERSON_CAPTURE_ENABLED) return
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
  homeWays.connect = connect
  home = mountHome(document, container, startButton, {
    ...(headsetImportsOnly() ? { picoOptions: () => showCantStart('no-live') } : {}),
    // Settings (A31, 0005). Help and tips there opens today's overlay.
    settings: () => { openHomeSettings() },
    sharedRoom: helperProjectId !== null || isGuestLink(document) ? undefined : () => homeWays.sharedRoom('room'),
    connect,
    setUpServer: () => openServerSetUp(),
    // The server's other cards (A33, 0016). A refused or too large scan stays in Scans on this phone, which says why.
    signIn: (redirected) => signInFromHome(redirected),
    tryServer: async () => { await homeScreen?.refresh() },
    sendNow: async () => { await scanOutbox?.flush('retry') },
    // A tap before the stores open is kept, and the switcher opens once they have (section 1).
    switchPlace: () => {
      if (homeScreen) homeScreen.openSwitcher()
      else switcherOwed = true
    },
    // Look around in 3D opens Home in 3D with two rooms or more (A24, 0013) and that room's 3D view with one (0012).
    // Line up opens lining up by hand on the room's newest scan (A26), on a phone or a tablet. A computer gets the editor for both. A room
    // opens its Room page (A18, 0011).
    lookAround: () => {
      const rooms = homeScreen?.rooms() ?? []
      if (rooms.length === 1) openEditorOn(homePlaceId(), rooms[0]!.latestScanId)
      else openEditorOn(homePlaceId(), null, false, { view: 'home' })
    },
    openRoom: (room) => homeScreen?.openRoom(room),
    lineUp: (room) => openEditorOn(homePlaceId(), room.latestScanId, true),
    way: runWay,
    share: () => homeScreen?.share(),
    edit: () => homeScreen?.edit(),
    askAi: () => homeScreen?.askAi(),
    places: () => homeScreen?.places,
    details: () => homeScreen?.details,
    newPlace: () => homeScreen?.newPlace(),
    placesShown: (shown) => homeScreen?.placesShown(shown),
    // Things in Home (A23, 0013).
    openThing: (thing) => homeScreen?.openThing(thing),
    checkThese: () => homeScreen?.openCheckThese(),
    thingPhoto: (photo) => fetchPicture(apiUrl(photo.url)),
  })
  if (models) home.element.querySelector('#home-body')?.prepend(models)
  home.extras.append(...kept)
  // Keep the original live region for uploads and unsent frame deletions in view on Home.
  const progress = home.extras.querySelector('#upload-video-progress')
  if (progress) home.element.querySelector('#home-notices')?.before(progress)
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
 * takes the page that said so back.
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
  // A pending verdict says nothing either way.
  if (verdict.outcome === 'warming-up') return
  if (verdict.outcome === 'ready') {
    // A pose that came after the page said the walk had not started takes the page back and the walk goes on.
    const page = cantStart
    cantStart = null
    page?.close()
    // A computer that tracks can walk after all.
    rememberNoLiveHere(false)
    return
  }
  // 'sticky' because this is the answer to "why is nothing happening" and it
  // must survive the next 750 ms of scanner-tick chatter.
  overlay.setStatus(verdict.headline, 'sticky')
  if (verdict.problem) showCantStart(verdict.problem)
}

// The phone resolves loopback to itself. A network camera also needs HTTPS.
function phoneCaptureHint(): string {
  const host = location.hostname.toLowerCase().replace(/\.$/, '')
  if (location.protocol !== 'https:' || /(^|\.)localhost$|^127\./.test(host) ||
      host === '[::1]' || host === '[::]' || host === '0.0.0.0') {
    return 'On your phone, open the HTTPS address of your Scan server.'
  }
  return `To capture live, open this on a phone: ${location.origin}`
}

/**
 * Home's line on a computer: showArHelp()'s desktop line, which that writes only when no AR engine loads at all. It
 * leaves the Start button alone. A line already there (a preflight caveat) is the more specific one and stays.
 */
function showPhoneAdvice(): void {
  const el = document.getElementById('ar-help')
  if (!el || !el.hidden) return
  el.textContent = phoneCaptureHint()
  el.hidden = false
}

/**
 * Says why a walk did not start, with the fix and a way round it (A32). It opens over Home, or over the camera when AR had
 * started and then gave no picture, where Home is gone and everything but a late pose leads to a page loaded again.
 */
function showCantStart(problem: StartProblem): void {
  if (problem === 'camera') reportFailure('camera_failed')
  // "Live scanning isn't available here". The next load of the page reads this (section 3b of main()).
  if (problem === 'no-live' && computerBrowser) rememberNoLiveHere(true)
  const homeStands = (): boolean => document.getElementById('start-screen') !== null
  if (homeStands()) cameraHud?.hide()
  settleFirstWalk(false)
  // Once the first run's page has gone, which a walk that did not start closes as that promise settles.
  setTimeout(() => {
    if (cantStart?.element.dataset['problem'] === problem) return
    const before = cantStart
    cantStart = null
    before?.close()

    const tryAgain = (): void => { void reopenAt({ open: 'walk' }) }
    // The phone's own settings page, where an app can open it. The walk starts by itself once the camera is allowed there.
    const plugin = scanARPlugin()
    const openSettings = typeof plugin?.openSettings === 'function'
      ? () => { void plugin.openSettings?.().catch((error: unknown) => console.warn('[main] settings:', error)) }
      : null
    const back = (): void => {
      if (pico || problem !== 'camera' || document.visibilityState !== 'visible') return
      void cameraAllowed().then((allowed) => { if (allowed && cantStart === page) tryAgain() })
    }
    const round = (open: OpenFirst, run: () => void) => (): void => {
      if (!homeStands()) {
        void reopenAt({ open })
        return
      }
      page.close()
      run()
    }
    const shell = appShell()
    const pico = headsetImportsOnly()
    const page = openCantStart(document, {
      problem,
      shell,
      ...(pico ? { pico: {
        browser: isPicoHeadset(navigator.userAgent) ? 'PICO Browser' : 'the headset browser',
        url: picoBrowserUrl(shell, apiBase()),
        open: shell === 'android' ? systemBrowser() : null,
        connect: () => { page.close(); homeWays.connect?.() },
      } } : {}),
      tried: triedLines(startTried),
      openSettings,
      tryAgain,
      tripod: round('tripod', () => homeWays.tripod?.()),
      // In place of the walk: what they send goes into the room it was asked for, as a Room page's Scan again names it.
      video: round('video', () => homeWays.upload?.('video', walkRoomName)),
      photos: round('photos', () => homeWays.upload?.('photos', walkRoomName)),
      otherWays: round('ways', showWays),
      onClose: () => {
        document.removeEventListener('visibilitychange', back)
        // Closed by Back. A late pose and the page's own buttons take it off `cantStart` first, or leave.
        if (cantStart !== page) return
        cantStart = null
        if (!homeStands()) void backStack().clear().then(reopenHome)
      },
    })
    cantStart = page
    document.addEventListener('visibilitychange', back)
  }, 0)
}

/** This tab's computer has said "Live scanning isn't available here" (NO_LIVE_HERE_SESSION_KEY). False when unreadable. */
function noLiveHereSaid(): boolean {
  try {
    return sessionStorage.getItem(NO_LIVE_HERE_SESSION_KEY) === '1'
  } catch {
    return false
  }
}

function rememberNoLiveHere(said: boolean): void {
  try {
    if (said) sessionStorage.setItem(NO_LIVE_HERE_SESSION_KEY, '1')
    else sessionStorage.removeItem(NO_LIVE_HERE_SESSION_KEY)
  } catch {
    // Home then offers Scan a room again on the next load, as it did before the mark.
  }
}

/** Loads the page again and opens something on it (src/shared/open-first.ts), in the place Home shows. */
async function reopenAt(request: OpenFirstRequest): Promise<void> {
  cantStart = null
  const room = walkRoomName ? { name: walkRoomName } : {}
  // Video and Photos in place of the walk (showCantStart) keep its room.
  const walk = request.open === 'walk' ? { kind: walkKind, ...room } : request.open === 'video' || request.open === 'photos' ? room : {}
  await backStack().clear()
  leavePage(() => location.replace(openFirstHref(location.href, { ...request, ...walk })))
}

/** `?open=` as the page loads: read once and off the address before anything else reads it. */
function takeOpenFirst(): OpenFirstRequest | null {
  const read = readOpenFirst(location.href)
  if (!read) return null
  history.replaceState(history.state, '', read.rest)
  return read.request
}

/** Home's Ways to scan, where Tripod, Video and Photos are. */
function showWays(): void {
  home?.openWays()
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
  startTried.browser = true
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

/** Native and browser fallbacks can both delegate to a WebXR session. */
function activeRuntime(provider: ARProvider) {
  let active = provider instanceof NativeARProvider ? provider.webRuntime() : provider
  if (active instanceof FallbackARProvider) active = active.runtime()
  return active
}

function activeXR8(provider: ARProvider): EighthWallProvider | null {
  const active = activeRuntime(provider)
  return active instanceof EighthWallProvider ? active : null
}

function activeWebXR(provider: ARProvider): WebXRProvider | null {
  const active = activeRuntime(provider)
  return active instanceof WebXRProvider ? active : null
}

function headsetPreview(provider: ARProvider): boolean {
  return activeWebXR(provider)?.trackingOnly ?? false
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

function showInferDialog(dets: WorldDetection[]): void {
  const dialog = document.getElementById('infer-dialog')
  const body   = document.getElementById('infer-dialog-body')
  if (!dialog || !body) return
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
    pos.textContent = detectionPositionText(d)

    row.append(head)
    if (d.description?.trim() && d.description.trim().toLowerCase() !== d.label.trim().toLowerCase()) row.append(desc)
    row.append(pos)
    body.appendChild(row)
  }

  // "tap to dismiss", in the header: at the end of the list it scrolled out of view or sat under the toast.
  const hint = document.getElementById('infer-dialog-hint')
  if (hint) hint.hidden = false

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
  // A server action's result is read, not dismissed by a tap in it: no hint.
  const hint = document.getElementById('infer-dialog-hint')
  if (hint) hint.hidden = true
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
  reportFailure('startup_failed')
  console.error('[main]', e)
  // The place won't be read now: Tripod, Video and Photos open without one, the one tapped during the boot included.
  placeComing = false
  wayOwed?.()
  wayOwed = null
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
        // The address is OpenStreetMap data, credited where it is shown (src/geo/osm-credit.ts).
        if (loc.address) popup.append(osmCreditElement(document, 'geo-osm-credit', openInAppSheet))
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
