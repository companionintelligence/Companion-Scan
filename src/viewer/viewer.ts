import { installDiagnostics } from '../shared/diagnostics.ts'
/**
 * The editor (served at /editor): the multi-scan world editor.
 *
 * Loads a WorldProject manifest, places many GLB scans in one ENU/Y-up Three.js
 * scene, exposes per-layer visibility, and persists scan/object edits as
 * sidecar EditPatch records on the server coordinator.
 */
installDiagnostics('editor')
import * as THREE from 'three'
import { matchesObjectFilter, parseObjectFilter } from './object-filter'
import { displayLabel, findTerms, rankThings, labelOptions, type CatalogueItem } from './catalogue-filter'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { SceneEditor, SEMANTIC_TAGS, PendingSaves, dragToleranceFor, isDragRelease, isEditConflictError, isLinkRefusalError, isPermanentEditError, objectRenderable, unsavedChanges, type EditSaveState, type ViewMode } from './editor'
import { cameraOverlayLayer, scanGeometryBounds } from './scan-geometry-bounds.ts'
import { mountObjectPanel, type ObjectPanel } from './object-panel'
import {
  applyObjectFields,
  applyResolvedTag,
  baseOf,
  createUserObjectMarker,
  editTargetPatches,
  isEmptyObjectFields,
  isUserObject,
  keptVisionValues,
  nodeFacts,
  objectFieldsBody,
  objectHidden,
  objectNodesOf,
  PendingObjectFields,
  resolveEditTarget,
  setObjectHidden,
  type ObjectFieldsPatch,
} from './object-edits'
import { mountDetailsPanel, readUnits, type DetailsPanel } from './object-details-panel'
import { mountOwnFieldsPanel, type OwnFieldsPanel } from './object-fields-panel'
import { describeObject, detailsInWords } from './object-details'
import { ownFieldText } from './object-fields'
import { readTagFields } from '../shared/tag-fields.ts'
import { pictureHiddenNodes, scannedInView } from './object-picture'
import { createPlanView, PLAN_CUT_M, PLAN_FOV_DEG, type PlanScan } from './plan-view'
import { canReviewWalk, type Layer as WalkLayer } from './walk-model.ts'
import { showScanResults } from './scan-results'
import { mountSpaceViews, type SpaceSelection } from './space-views.ts'
import { explorePath } from './space-media.ts'
import { roomFloorOf, roomShapeOf, stoodSquare, type RoomFloor } from '../project/room-plan'
import { saveFile } from '../shared/save-file'
import { homeInput, solidHome, solidHomeText, type SolidHome } from './solid-home'
import { releaseSolidHome, solidHomeFile, solidHomeGroup, thingsSeen } from './solid-home-view'
import { convexHull, readFloorPlanFile, scanMapData, scanPlan, type PlanFileData } from './schematic-map'
import { AddObjectTool, PHOTO_TAG_MAX_M, rayOnScanFloor, scanMeshAlong } from './add-object-tool'
import { promptObjectLabel } from './object-prompt'
import { sceneNodeOf } from './scene-nodes'
import { TAG_MENU_LABELS } from '../shared/thing-categories'
import { isObjectId } from '../shared/object-id.ts'
import { agentsPageHref } from './agents-link'
import { aimRay } from './view-ray'
import { colourByHeight } from './dot-colour'
import { openScenePreview } from './scene-preview.ts'
import { mountPlaceExport } from './place-export'
import { createFindBox, type FindBox, type FoundThing } from './find-box'
import { jobLines, mountJobsLine } from './jobs-line'
import { mountToolStrips, pressed } from './tool-strips'
import { afterStreamClosed, LIVE_NEEDS_HTTPS } from './event-stream-retry'
import { installKeyboardAvoidance } from '../ui/keyboard'
import { addressReach } from '../agents/agent-setup'
import { fetchDeviceAccess, phoneScan, phoneScanInRoom, type PhoneScan } from './device-link.ts'
import { drawScannerShare } from './scanner-share.ts'
import { lookAcross, mountShowMenu, tooBigToShow, type DotColour, type LayerFacts, type Look, type LookState, type MadeLook, type ScanChoice, type ShowHost, type ShowKey } from './show-menu'
import { MeasureTool } from './measure'
import { describeHit, installAreaMeasure } from './measure-area-tool'
import { classifyPointScale, formatArea, measureUnitFor } from './measure-area'
import { mountRoomView, type HomeViewHost, type HomeViewRoom, type MeasureView, type PlacingPhoto, type PlanView, type RoomView, type RoomViewHost, type ShowLayer } from './room-view'
import { madeAt, madeState, makeRows, PHOTO_CROP_SHARE, photoCrop, rowObjectId, shapeOnly, walkWithoutPhotos, type InventoryThing, type MakeKind, type MakeRow } from '../project/room-model.ts'
import { canDeletePlace, deletePlace, PLACE_KIND_BY_WORD, typeWord } from '../project/place-list.ts'
import { ProjectStore } from '../project/project-store.ts'
import { destinationCurrent, placeOwnerHeaders, primeDestination } from '../shared/scan-destination.ts'
import { readIfcExport, readServerStages, serverReport, type ServerStages } from '../shared/server-capabilities.ts'
import { putPlaceChange, type PlaceUpdate } from '../project/place-write.ts'
import { newRoomArea, withRoom } from '../project/new-room.ts'
import { fromPictures, homeModel, NO_ROOM_ID, placeMarks, scanFileReady, scanLinedUp, suggestedFixes, type HomeModel, type HomeRoom } from '../project/home-model.ts'
import { homeThings } from '../project/home-things.ts'
import { HOME_COPY, seenIn, SHARED_ROLE_WORDS } from '../ui/fp/home-copy.ts'
import { planCaptionOf, removeRoomBody, removeRoomTitle, ROOM_COPY, roomRemoved, scanWhen } from '../ui/fp/room-copy.ts'
import { deletePlaceBody, deletePlaceTitle, marksText, PLACE_SETTINGS_COPY, placeDeletedText, placeNotDeletedText, roomsText } from '../ui/fp/settings-copy.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { readPlaceInventory } from '../ui/server-library.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import {
  chipWords,
  coversFloorTile,
  homeViewWanted,
  lineUpWanted,
  mapOf,
  namedThingIds,
  needleRad,
  onTiles,
  percentileBox,
  placementScanId,
  placePlanRooms,
  roomsApart,
  planNeedleDeg,
  roomPageHref,
  roomViewIntent,
  roomViewWanted,
  tilesFromPoints,
  unsureInAnySighting,
  viewHeading,
  viewThingUnsure,
  wallLength,
  type Box,
  type PlanRoomInput,
  type RoomShape,
  type RoomTiles,
  type ViewHeading,
  type ViewThing,
} from './room-view-model'
import { nameRect, placeRoomMarks, type RoomMarkThing } from './room-marks'
import { foundIn, howSure, LINE_UP_COPY, linedUpWith, lineUpTitle, measureWords, namedOn, placedByHand, positionFromStart, scaleWords, seenWhen, thingId, thingMoved, thingRemoved, thingsHere, thingWhere, VIEW_COPY, noneArrived, roomDidntOpen, roomsDidntOpen } from '../ui/fp/view-copy'
import { askThingName } from '../ui/fp/walk-sheets'
import { EDITOR_HINT_KEY, ROOM_VIEW_HINT_KEY } from '../shared/storage-keys'
import { SERVER_PROBLEM_COPY, serverProblemText } from '../ui/fp/problem-copy'
import { failureText } from '../ui/fp/failure-text'
import { serverName } from '../ui/fp/sign-in-page'
import { handleBackButton, innerBackStack, type BackButtonSource, type BackStack } from '../ui/fp/back-stack.ts'
import type { ShareHost } from '../ui/fp/share.ts'
import { downloadFile, installDownloadLinks } from '../ui/fp/download-file.ts'
import { cantReach } from '../ui/fp/share-copy'
import { showToast, type ToastHandle, type ToastOptions } from '../ui/fp/toast'
import type { FootprintRoom, FootprintThing, PlacedRoom } from '../ui/fp/footprint'
import { FOOTPRINT_TILE_M } from '../capture/footprint-tiles'
import { scaleBarLabel, scaleBarNote } from './scale-bar'
import { collectDetections, drawThing, hasCaptureTexture, hasLabelledAncestor } from './detections'
import { GeoMap, type ProjectLocationEntry } from './geomap'
import { createCameraGlide, createViewSlide, fitPose, FROM_ABOVE_DEG, type CameraPose } from './camera-glide'
import { createPlaceHistory } from './place-history'
import { assignQuestion, ASSIGN_NEEDS_CONNECTION, sendUnlessReferencesDiffer } from './frame-mismatch.ts'
import { boxCorners, createFloorHandles, type FloorHandles } from './floor-handles.ts'
import { readMoveNumbers, screenWay, stepInScan, writeMoveNumber, type MoveNumber, type ScreenWay } from './move-numbers.ts'
import { createPickedPanel, type PickedPanel } from './picked-panel.ts'
import { lineUpHint, makeParts, moveTitle, MOVE_HINT, PICKED_COPY, photoTitle, photoWhere, recordLines, scanListTitle, scanRowWords, scanWhereLine, thingPanelTitle, thingParts, thingsToCheck, type PickedPage, type PickedView, type ThingRecord } from './picked-panel-model.ts'
import { createTagMenu, type TaggedThing, type TagMenu } from './tag-menu.ts'
import { drawPlaceMenu, placeMenuView } from './place-menu'
import { mayFromLink, mayFromShare, mayFromToken, publishRefusal, type PlaceMay } from './place-role'
import { createGeoPlacementMap } from './geo-placement-map'
import type { LiveFeed } from './livefeed'
import { LivePoints, setLivePose } from './live-preview.ts'
import { loadSemanticAsset, createMediumPolyAsset } from './assets'
import { fetchLingBotMapArtifacts, type LingBotMapOverlay } from './lingbot-map'
import { attachSparkRenderer, loadSplat, disposeSplat, type LoadedSplat, type SplatSource } from './splat-viewer'
import { fetchScanSplatLayer, disposeScanSplatLayer, splatPlyUrl, splatManifestUrl, otherSplatManifestUrl, splatSogUrl, formatFinishStats, formatPhotoCheck, formatSplatReadyStatus, formatAlignmentStatus, isSplatRefused, formatSplatRefusal, describeSplatRefusal, SplatLoadError, type ScanSplatLayer, type SplatPlace } from './splat-layer'
import { createSplatObjectReview, drawPhotoCheck } from './splat-object-review.ts'
import { fetchScanDetectLayer, type ScanDetectLayer } from './splat-detect-layer'
import {
  placementVerdictForRead,
  placementVerdictOf,
  readScanPanopticLayer,
  summarizePanopticLayer,
  unplacedReasonLine,
  type PlacementVerdict,
  type ScanPanopticLayer,
} from './panoptic-layer'
import { readArtifact, type ArtifactRead } from './artifact-read'
import { buildTrainJobRequest, buildOtherSplatRequest, buildDetectJobRequest } from './splat-toolbox'
import { buildOf, otherBuildText } from '../shared/splat-compare.ts'
import {
  buildFloorPlanJobRequest,
  floorPlanDownloadName,
  floorPlanJsonUrl,
  floorPlanPanelView,
  floorPlanSvgUrl,
  readFloorPlanManifest,
} from './floor-plan-layer'
import { showFloorPlanDxfLink } from './floor-plan-dxf-link'
import { showPointCloudLasLinks } from './point-cloud-las-links'
import {
  latestSighting,
  objectKey,
  patchesForScan as sharedPatchesForScan,
  resolveEdits,
  userObjectsForScan,
  userObjectTargetId,
  type ResolvedEdits,
  type ResolvedThingTag,
} from '../shared/thing_tags'
import { accessTokenFrom, addAccessToken, mediaUrl } from '../shared/access-token'
import { PlacesPanel } from './places'
import { escapeHtml } from './html'
import { hierarchyNameCandidates, normalizedHierarchyName } from './place-hierarchy.ts'
import { PLACE_TYPE_LABELS } from '../project/new-place-type'
import { mountRegisterProposals, type RegisterProposals } from './register-proposal'
import {
  computeQualityTier,
  jobProcessingLabel,
  QUALITY_TIERS,
  QUALITY_TIER_LABELS,
  qualityBlurb,
  photoAdvice,
  splatState,
  type QualityTier,
  type SplatState,
} from './quality-tier'
import { optionalManifest } from './artifact-read.ts'
import { serverSignInOn } from '../shared/sign-in-status.ts'
import { readReconstructionQuality, reconstructionVerdictFor } from './reconstruction-quality'
import { redrawScanMeta, scanMetaHtmlFor } from './scan-calibration-chip'
import { createFrameReference } from './frame-banner'
import { createMoveMode, type MoveMode } from './move-mode'
import { createScanHealthPanel, type ScanHealthPanel, type HealthAction } from './scan-health-panel'
import { editorScanFindings, findLikelyDuplicates, hasMeasuredBox, healthObject, objectFindings, type Aabb, type HealthObject, type HealthRow } from './scan-health'
import { type CaptureReview, type CaptureReviewFinding } from '../shared/capture-review'
import { jobRowMarkup } from './job-row'
import { bindMaskControls, showMaskAvailability } from './mask-controls'
import { reviewFrameMasks } from './frame-mask-review'
import { isMaskEngine, maskEngineName } from '../shared/mask-engines'
import { originDecalPlan, transformPoint } from '../world/geo'
import { mirroredPlacementCount, placementFlagHtml, worldReadoutHtml } from './georef-hud'
import { placeFrameToScene, placeFrameToSceneFor, sessionToProjectOfPlacement } from '../world/georef'
import { objectEarthFrame } from '../world/object-earth'
import { earthToScene } from '../world/scan-geo'
import { geodeticToEnu } from '../world/enu'
import { isHandPlaced, replayedScanPlacement } from '../world/scan-hand-placement'
import { isEarlierFrame } from './georeference-form'
import { type LocationPanel, mountLocationPanel } from './georeference-panel'
import { createPlaceGeorefMap } from './place-georef-map'
import { browserGeoreferenceEnv, type GeoreferenceClientEnv } from '../world/georef-client'
import { compassNeedleRad } from '../world/enu'
import { boundsFootprint, planFootprint, type FootprintShape } from '../world/scan-geo'
import { fetchScanDetails, saveScanDetails, type ScanDetailsAnswer, type ScanDetailsSaveOutcome, type ScanGeoClientEnv } from '../world/scan-geo-client'
import { createEditorMapPlane } from './map-plane-panel'
import { mapPlaneSetup } from './map-plane-model'
import { kindCss } from './kind-colours'
import { LAYER_ORDER, LAYERS_HIDDEN_BY_DEFAULT } from '../world/layers'
import { buildAnchorPin } from '../world/anchor-marker'
import { sessionAnchorPositions } from '../world/anchor-placement'
import { buildOriginDecal, COMMITTED_ORIGIN_NAME } from '../world/origin-decal'
import { registerPWA } from '../pwa'
import { mountKeptFrames } from '../ui/keyframe-consent-ui'
import { forgetFramesFromBeforeLaunch } from '../capture/held-frames.ts'
import { lostWriteText, sayFramesFromBeforeLaunch, unstalled, type QueueMessage } from '../ui/queue-notice.ts'
import { leavingToSignIn } from '../shared/app-launch.ts'
import { icon, type IconName } from '../ui/icons'
import { enterCodeLink, pairingEnabled, pairLink } from '../ui/pair-entry.ts'
import { otherSignIns } from '../ui/scan-pair.ts'
import { qrCodeSvg } from '../ui/qr-code'
import { EVENT, type EventPayload, type LegacyJobUpdateJob } from '../shared/events'
import { WEBRTC_LIVE_ENABLED } from '../rtc/feature'
import { editorLiveRoom } from '../rtc/live-room.ts'
import type {
  EditPatch,
  FloorPlanManifest,
  SplatTrainManifest,
  FrameObservation,
  LayerType,
  PlaceArea,
  Project,
  ReviewComment,
  ScanManifest,
  Vec3,
  WorldJob,
  WorldJobType,
  WorldProject,
} from '../world/types'
import { apiBase, apiCredentials, apiUrl, capturePlaceRequest, isNativeShell, shellSessionReady } from '../shared/api-base.ts'
import { mountSceneCompanion } from '../agents/scene-companion.ts'
import { honestReply } from './guide/honestReply.ts'
import { urgentReply } from './guide/urgentReply.ts'
import { resolveSighting } from '../agents/scene-evidence.ts'
import { draftReviewer, requestDraftReview } from '../agents/draft-review.ts'
import { askScene, SceneRequestError } from '../agents/scene-client.ts'
import { companionEdits } from './companion-edits.ts'
import { exclusion as cadExclusion, placePose as cadPose } from './cadground-mesh.ts'
import { mountFitPanel } from './fit-panel.ts'
import { mountVisitMemory } from './visit-memory.ts'
import './companion-edits.css'
import './editor-chrome.css'
import { beginShellSignIn } from '../shared/shell-sign-in.ts'
import { showBlenderDownload } from './blender-download.ts'
import { noQueueHeaders, readCreatedPlace } from '../project/frame-sync.ts'
import { isProxyRefusal } from '../shared/offline-queue.ts'
import { heldNoteId, NOT_SENT_YET, NotesNotSent, type NoteNotSent } from './notes-not-sent.ts'
import { askSheet } from '../ui/ask-sheet.ts'
import { askText } from '../ui/ask-text.ts'
import { openPortalSignIn } from '../ui/portal-sign-in-dialog.ts'
import { loginAsks } from '../ui/server-setting.ts'
import { conflictingFields } from '../world/patch-revision.ts'
import { conflictCopy, droppedOnReload, readRefusalReply, type RefusalReply } from './edit-conflict.ts'
import { EditBases } from './edit-bases.ts'
import { dropPicture, fetchPicture, freePicture, pictureUrl, showPicture } from '../shared/server-picture.ts'
import { signedHref, signedWsUrl } from '../shared/url-token.ts'
import { leavePage } from '../shared/portal-session.ts'
import { changeServer, mountShellMenu, NO_SERVER_COPY, signInToServer } from './shell-menu'
import { arrangeEditorLayout, keptSidebarTab, nameSidebarTab, NARROW_LAYOUT_QUERY, SHEET_LAYOUT_QUERY, SIMPLE_VIEW_QUERY } from './editor-layout'
import { createHomePanel, panelTabs, TAB_WORDS, type HomePanel, type HomePanelHost, type PanelNote, type PanelTab } from './home-panel.ts'
import { createPlaceOpening, type OpeningRoom } from './place-opening.ts'
import { NO_FLOOR, PANEL_COPY, panelRooms, placeFloors, roomNamesByFloor, type PanelFloor, type PanelRoom, type PanelThing } from './home-panel-model.ts'
import { applyLocalToWorld, newestPlace, previewScanGlb, readScanSource, requestScanFile, scanFilePath, scanLoadFailureText, openFailureWhy, splatLoadFailureText, errorWords, isMissingFile, unassignedWorldWithNewestScan, worldSlugFrom, standAt, type ScanAccess } from './world-rules'
import { copyText } from '../ui/copy-text.ts'
import {
  FRAME_LAYER_TYPES,
  hiddenObjects,
  layerHasContent,
  leaveDepthOutOfRays, onlyDepthToDraw,
  pointsLayerOf,
  unhidePatch,
  visibilitySaveKey,
  type HiddenObject,
  type LayerContent,
} from './layer-rows'
import { senseNovaFilesLine, senseNovaSummary, worldExportLink } from './job-results'
import { jobRequiresScan } from '../world/job-types'
import { isPlaceholderJobType } from '../shared/placeholder-jobs.ts'
import { OBJECT_MESH_ENGINES, type ObjectMeshEngine } from '../shared/object-mesh'
import { isServerSessionId } from '../shared/session-id'
import { JobRequestRefused, JobRequestUnsent, guidedStatusLine, queueGuidedJobs, reached, refusalError, refusalMessage, serverRefusal, summaryNotQueuedLine, unsentLine } from './guided-workflow'
import { requestRevert } from './patch-revert'
import { ObjectUndoStack, requestObjectRevert, UNDO_COPY, undoLeavesStack, type UndoEntry } from './object-undo'
import { createSaveRetry } from './save-retry'
import { createStitchTools, type StitchTools } from './stitch-tools'
import { chooseNeighbour, createServerNeighbourMatch, footprintOf, scanInSentence, sharedFloor, type NeighbourCandidate } from './neighbour-match.ts'
import { mountLineUpView, type LineUpAnswer, type LineUpHost, type LineUpView } from './line-up-view.ts'
import { LINE_UP_NUDGE_M, matchIsBusy, matchLines, movedBy, movedTiles, noMatchText, planBounds, tilesMiddle, turnStep } from './line-up-model.ts'
import { liveScanPlacementPatches } from '../world/scan-placement.ts'
import { aboutScanName, ownScanName, shownScanName, type ScanNameAbout } from '../world/scan-name.ts'
import type { NeighbourMatchAnswer } from '../world/neighbour-match.ts'
import { followTheme } from '../ui/theme.ts'
import { followSystemBars } from '../ui/system-bars.ts'
import { matrixOf } from './stitch-session'
import { matricesClose, plainServerError } from './transform-tools'
import { scanARPlugin, type NativeSplat } from '../ar/native-bridge.ts'
import {
  findSolvedSplat, readSolvedSplat, readSolvedSplatPly, SIGN_IN_TO_SEND_TEXT, solvedSplatCamera, solvedSplatIdFrom, solvedSplatSendAccess,
  solvedSplatSummary, solvedSplatTargets,
} from './solved-splat.ts'
import { sendDeviceSplat, SENDING_SPLAT_TEXT } from './device-splat-send.ts'
import { createMacSplatPanel } from './mac-splat-panel.ts'
import { isMacDesktopShell, tauriCore } from './mac-splat-solve.ts'
import { createPhoneServerPanel } from './phone-server.ts'
import { buildFrameLayers, frameViewpoint, type FrameLayers } from './frame-photos.ts'
import { createFrameTagPanel } from './frame-tags.ts'
import { createPhotoInventory, type PhotoObject } from './photo-inventory.ts'
import { framePinhole, frameRay } from '../shared/frame-projection.ts'
import { cropPathOf } from '../shared/scan-crops.ts'
import { LINEAR_SPLAT_NOTE, khrSplatSourcePlugin, splatsFromGltf } from './khr-splat.ts'
import { RefusedHere, gltfSplatBudgetProblem, readBodyWithin, scanLayerOf, splatBytesProblem } from './scan-layers.ts'
import { createScanLayersPanel } from './scan-layers-panel.ts'
import { isGlbSource, keptSplatUrl, placeSplatLayers, placeSplatPatch, placeSplatTargetId, splatAddressSource, splatLabelOf, takeOutOfPlaceQuestion, type PlaceSplatLayer } from './place-splat-layers.ts'
import { RoomDecodeQueue, SPLAT_BUDGETS, detectSplatDeviceClass, roomEvictions, type SplatArtifactSize } from './splat-budget.ts'
import { mountSceneAuthoring } from './scene-authoring.ts'

// Place composition remains opt-in while its building/floor/room editing flow
// is refined. The static HTML stays hidden unless this build-time flag is set.
const PLACE_COMPOSER_ENABLED = import.meta.env?.VITE_ENABLE_PLACE_COMPOSER === 'true'
const PREVIEW_JOBS = import.meta.env?.VITE_ENABLE_PLACEHOLDER_JOBS === 'true'

// The panels first: how wide they are and which are open is how much of the view is free (./editor-layout.ts).
const panels = arrangeEditorLayout(() => panelsMoved())
registerPWA()
// Opened from a pale page, the status bar still has its dark icons.
followSystemBars()
// The camera frames the scanner kept: those from before the app was last opened are deleted, and the rest are sent
// from here too, so that a sign-in made in the editor sends them (src/capture/held-frames.ts).
void forgetFramesFromBeforeLaunch().then(sayFramesFromBeforeLaunch)
mountKeptFrames()
// Inside a native shell: the way back to scanning, the Scan server entry in the Account menu and a prompt when none is set. A splat made on
// the phone is shown without a server (./solved-splat.ts).
mountShellMenu(document, {
  askForServer: solvedSplatIdFrom(location.search) === null,
  scanAgain: { href: scannerHref, mayLeave: leavesForScanner },
})
installDownloadLinks(document, say)
// Whether sign-in is off is known only once whoami answers, which can be after the share route has answered. Publish to
// Memory says it again then.
void refreshAccountChip().then(() => sceneAuthoring.drawPublish())

interface Label3D {
  el: HTMLElement
  position: THREE.Vector3
  text: string
  object?: THREE.Object3D
  scanId?: string
  layerType: LayerType
  /**
   * Hide this chip while this node (or an ancestor of it) is hidden.
   *
   * Opt-in, because it is wrong for the labels a scan's own GLB carries: in
   * points mode every detection mesh is hidden deliberately and its caption is
   * meant to survive. It is right for an overlay with its own show/hide
   * checkbox, where a chip left floating over an object nobody can see reads as
   * a bug.
   *
   * It is the overlay's GROUP, never the chip's own `object`. Gating a chip on
   * the very node the text filter hides is self-latching: applyLayerVisibility
   * writes `label.object.visible = isLabelVisible(label)`, so once a filter
   * hides a marker the gate keeps reporting hidden and the chip never comes
   * back when the filter is relaxed. Measured in the browser — `-unsure` then
   * `unsure` left all four unsure chips dark.
   */
  visibilityGate?: THREE.Object3D
  /**
   * The object whose label this chip reads (its edit target: the LOD of a detection). Set for the chips of a scan's
   * own objects, so a rename, a revert or a details save rewrites the chip at once (refreshLabelFor).
   */
  target?: THREE.Object3D
  /** The phone's 3D view (decorateRoomChips): this thing's place by size, the biggest 0 and whether it is named. */
  room?: { key: string, rank: number, named: boolean }
}

interface InventoryItem {
  id: string
  observedAt?: string | null
  /** The label the reconstruction produced. The row shows userLabel over it when there is one. */
  label: string
  scanId: string
  position: { x: number; y: number; z: number }
  confidence: number | null
  source: 'thing' | 'detection'
  /** The user's relabel as the patches resolve for this scan, or null. */
  userLabel: string | null
  /** For a Thing, the observation's object id in this scan, the fallback target of a relabel. Null for a detection. */
  originTargetId: string | null
  /** Who made it: the vision model (absent), a person by hand, or the runtime's room setup. */
  origin?: 'user' | 'scene'
  /** A detection no Thing holds yet, in a Place where matching has run. */
  unlinked?: true
}

interface LoadedScan {
  manifest: ScanManifest
  root: THREE.Group
  layerNodes: Map<LayerType, Set<THREE.Object3D>>
  points: THREE.Points[]
  /** Among the scans Show draws: see `scanChosen`. */
  visible: boolean
  /** On a floor of the place the view isn't showing. */
  offFloor?: boolean
  loaded: boolean
  /**
   * Whether the root is the scan's own GLB, or the optimizer's preview of it. False for the root ensureScanRootInWorld
   * makes for a scan that has none, which `loaded` counts too.
   */
  glb: boolean
  /** What a root with no GLB has drawn under it, which its row says (`DRAWN_WITHOUT_GLB`). */
  drawn?: DrawnWithoutGlb
  error?: string
}

interface PatchResponse {
  ok: boolean
  patch: EditPatch
  world: WorldProject
}

interface ShareLinksResponse {
  worldId: string
  shareSlug: string
  links: Record<string, string>
  /** The caller's role: the one the links were cut for, or in a refusal the one that was too low. */
  role?: string
}

const query = new URLSearchParams(location.search)
// `?scan=` opens on that scan: the scanner's "open in the editor".
let requestedScanId = query.get('scan')
// `?room=` opens on that room of the place: an area's id, or `no-room`.
let requestedRoomId = query.get('room')
// Which page this is: the phone's 3D view of a room or of the home, its line-up page, or the editor.
/** Home in 3D (A24, 0013): the same view over every lined-up room of the place. */
const HOME_VIEW_ON = homeViewWanted(location.search, window.matchMedia(SIMPLE_VIEW_QUERY).matches)
const ROOM_VIEW_ON = roomViewWanted(location.search, window.matchMedia(SIMPLE_VIEW_QUERY).matches) || HOME_VIEW_ON
const roomIntent = roomViewIntent(location.search)
/** Line up by hand (A26, 0013): on a phone, `edit=1` on a scan of a place opens the line-up page over the editor. */
const LINE_UP_ON = lineUpWanted(location.search, window.matchMedia(SIMPLE_VIEW_QUERY).matches)
/**
 * The editor itself, with no phone page over it: the rooms are named in the view and one can be gone to (wave 30's 0002).
 */
const DESK_ON = !ROOM_VIEW_ON && !LINE_UP_ON && solvedSplatIdFrom(location.search) === null
/**
 * The view while a place opens and which of its rooms came (./place-opening.ts, docs/factory/31-editor-opening/0001).
 * viewer.html starts the page opening. The phone's pages over it say it their own way, so for them it ends here.
 */
const opening = createPlaceOpening(() => openingChanged())
if (!DESK_ON) opening.end()
/** The place whose record `world` holds. A switch to another place leaves it null until that one's record is in. */
let placeRead: string | null = null
// Start identity discovery with the scene read. A fresh browser editor has no
// scanner session cache, and a cookie can change in another tab before Save.
let placeWriteScope: { current: () => boolean; owner: ReturnType<typeof primeDestination> } | null = null
const accessToken = accessTokenFrom(location.search)
const openRoomFile = document.getElementById('open-room-file')
if (accessToken) openRoomFile?.remove()
else if (openRoomFile) openRoomFile.hidden = false
const openProposal = document.querySelector<HTMLAnchorElement>('#open-proposal')
if (accessToken) openProposal?.remove()
else if (openProposal) openProposal.hidden = false
/** A /scans request of this page answered 401: it has no session. With a link token, scans load through the Place. */
let scansRefused = false
let activeProjectId = query.get('project') || null
// `?project=` picks the world, not just a filter within one: the rule both editors share (./world-rules.ts).
const initialWorldSlug = worldSlugFrom(location.search)
// A link that names neither a world nor a Place (the Mac app's start page) opens where the newest scan is.
let followsNewestScan = !query.get('world') && !query.get('project')
// The world "Unassigned" reads: a `?world=`'s own or `?project=proj-default`'s, else found on first use.
let unassignedWorldSlug: string | null = query.get('world') || (query.get('project') === 'proj-default' ? initialWorldSlug : null)

/**
 * A server path to fetch, with the access token as its one `token` parameter. The token rides in the URL and never in
 * an Authorization header of the editor's own: that header is the session's (src/shared/access-token.ts).
 */
function withAccessToken(url: string): string {
  return addAccessToken(url, accessToken)
}

/** How this page may read scans, as it knows it: its link, its Place, and whether `/scans` has refused it (./world-rules.ts). */
function scanAccess(): ScanAccess {
  return { worldSlug: world?.shareSlug ?? worldSlugFrom(location.search), linkToken: Boolean(accessToken), scansRefused }
}

/**
 * GET a scan's file (the splat and its manifests, the layers, the floor plan, the detection files): through the Place when
 * this page holds a link's token and has no session, else from `/scans`. A refusal from `/scans` is remembered, and the file
 * is asked for again through the Place, so no read waits for another to find out.
 */
function fetchScanFile(path: string, init?: RequestInit): Promise<Response> {
  return requestScanFile(path, (through) => fetch(withAccessToken(optionalManifest(through)), init), scanAccess, () => { scansRefused = true })
}

/** The URL of a scan's file for something that loads it by itself, as {@link fetchScanFile} would ask for it: a splat, an image, a link. */
function scanFileUrl(path: string): string {
  return withAccessToken(scanFilePath(path, scanAccess()))
}

/**
 * What this page's person may do in the place (./place-role.ts) and the place it was found out for. Until the world
 * answers, a link's own token says it: a link that can only look or comment is shown nothing it can't use while the
 * place loads. A page with no link's token starts at everything, as a server that lets anyone edit gives it.
 */
let may: PlaceMay = mayFromToken(accessToken)
let mayIn: string | null = null
/**
 * The role the share route answered with and the Place it answered for. `may` folds an owner and an editor into one.
 * Publish to Memory is the owner's alone (`publishRefusal` in ./place-role.ts).
 */
let shareRole: { slug: string; role: unknown } | null = null
const canEdit = (): boolean => may === 'edit'

/** The top bar's pill and the body's `data-may`, which leaves out the controls marked `data-edit` in viewer.html. */
function drawMay(): void {
  if (canEdit()) delete document.body.dataset['may']
  else document.body.dataset['may'] = may
  const pill = document.getElementById('bar-role')!
  pill.hidden = canEdit()
  pill.textContent = (may === 'comment' ? SHARED_ROLE_WORDS.commenter : SHARED_ROLE_WORDS.viewer) ?? ''
}
drawMay()

/**
 * Takes what may be done here: the top bar says it, the controls marked `data-edit` in viewer.html go by the body's
 * `data-may` and the panels draw again without the rest.
 */
function setMay(next: PlaceMay): void {
  const changed = next !== may
  may = next
  drawMay()
  refreshCompanion()
  drawBarSignIn()
  if (!changed) return
  placeExport?.refresh()
  if (!canEdit()) {
    setAddToolActive(false)
    endMove('back')
  }
  refreshPanel()
  schedulePicked()
  // An empty place was drawn with what the link said. The share route's answer comes after it.
  if (world?.scans.length === 0) showNoScans()
}

/** Who can only look and isn't signed in has Sign in where Account is: their own account may do more here. */
function drawBarSignIn(): void {
  const on = !canEdit() && accountState === 'signed-out' && !isNativeShell()
  document.getElementById('bar-sign-in')!.hidden = !on
  const account = document.getElementById('account-menu')
  // Its other entries, a code for another browser, are in the menu alone.
  if (account) account.hidden = on && !document.getElementById('editor-pair')
  // In a narrow window the ? button opens Account (./editor-layout.ts): with no menu to open it goes too.
  const more = document.querySelector<HTMLElement>('#rest-menu [data-opens="account-menu"]')
  if (more) more.hidden = !account || account.hidden
  const help = document.querySelector<HTMLElement>('#rest-menu > summary')
  if (help && more) {
    help.title = more.hidden ? 'Help' : 'Help and account'
    help.setAttribute('aria-label', help.title)
  }
}

/**
 * An app signs in at the server through the system browser, or with the account where a login in front of the server turns
 * that away. A web page goes to the server's sign-in and comes back.
 */
function goSignIn(): void {
  if (isNativeShell()) {
    void otherSignIns(undefined, 3000).then(({ server }) => (server ? beginShellSignIn() : signInToServer()))
      .catch((error: unknown) => say({ message: errorMessage(error), kind: 'err' }))
    return
  }
  leavingToSignIn()
  location.assign(apiUrl(`/authenticate/oidc?redirect=${encodeURIComponent(`/editor${location.search}`)}`))
}

/** What the server said of this person's sign-in: nothing yet, 'off' where sign-in is, 'signed-out', or 'signed-in'. */
let accountState: 'unknown' | 'off' | 'signed-out' | 'signed-in' = 'unknown'

async function refreshAccountChip(): Promise<void> {
  const chip = document.getElementById('account-chip') as HTMLAnchorElement | null
  if (!chip) return
  const redirect = `/editor${location.search}`
  chip.href = apiUrl(`/authenticate/oidc?redirect=${encodeURIComponent(redirect)}`)
  const nameAccount = (name: string | null | undefined): void => {
    const who = name || 'your Companion Account'
    chip.dataset['account'] = who
    chip.textContent = 'Account and sign out'
    const signedInAs = document.getElementById('account-say')!
    signedInAs.textContent = `Signed in as ${who}.`
    signedInAs.hidden = false
  }
  try {
    // An explicit false means whoami is not registered. Older servers may only answer whoami.
    const response = await serverSignInOn() === false ? null
      : await fetch(apiUrl('/authenticate/whoami'), { credentials: apiCredentials() })
    if (!response || response.status === 404) {
      accountState = 'off'
      if (isNativeShell()) {
        // An app can hold an account for this server all the same: a Companion Hub's login lets it in by that.
        const { accountAfter } = await import('../ui/account-chip.ts')
        const held = await accountAfter('off')
        if (held.state === 'signed-in') return nameAccount(held.account)
      }
      chip.remove()
      if (!isNativeShell()) document.getElementById('account-menu')!.remove()
      drawBarSignIn()
      return
    }
    // Keep both account actions separate from Place links, which can also show QR codes.
    if (response.ok || response.status === 401) {
      void pairingEnabled(document).then((enabled) => {
        if (!enabled || !chip.isConnected || document.getElementById('editor-pair')) return
        const entry = pairLink(document)
        if (!entry) return
        entry.id = 'editor-pair'
        chip.before(entry)
        drawBarSignIn()
        if (response.status === 401 && !isNativeShell()) chip.after(enterCodeLink(document))
      })
    }
    if (response.status === 401) {
      accountState = 'signed-out'
      drawBarSignIn()
    }
    if (!response.ok) return
    accountState = 'signed-in'
    const account = await response.json() as { name?: string | null; email?: string | null }
    nameAccount(account.name || account.email)
    // Signed in, the chip opens the account screen, with Sign out (GAP-04), instead of signing in again. In a shell the
    // menu has wired it already (./shell-menu.ts); a browser's sign-out ends its cookie session and reloads.
    if (!isNativeShell()) {
      chip.addEventListener('click', (event) => {
        // A sign-in that has ended since (recheckSignIn) leaves the chip the sign-in link it was.
        if (accountState !== 'signed-in') return
        event.preventDefault()
        let changed = false
        openPortalSignIn({
          account: chip.dataset['account'] ?? null,
          onChange: () => { changed = true },
          onClose: () => { if (changed) location.reload() },
        })
      })
    }
  } catch {
    // OIDC is optional in local and self-hosted installs; the connect link stays useful.
  }
}

/** The account menu's link as viewer.html has it, put back when the sign-in turns out to have ended (recheckSignIn). */
const signInChipWords = document.getElementById('account-chip')?.textContent ?? ''
/** The question recheckSignIn is waiting on, so saves refused together ask it once. */
let signInCheck: Promise<void> | null = null

/**
 * Asks the server again whether this page's person is signed in, after it refused a save with 401. The sign-in can end
 * after the page asked (refreshAccountChip): Sign out in another tab, or a session that ran out. The server not knowing
 * the person any more, the page shows what a page that opened signed out shows: Sign in in the top bar and the menu's
 * sign-in link. The place's share route then says again what it may do here.
 */
function recheckSignIn(): Promise<void> {
  if (accountState !== 'signed-in') return Promise.resolve()
  signInCheck ??= fetch(apiUrl('/authenticate/whoami'), { credentials: apiCredentials() })
    .then((response) => {
      if (response.status !== 401 || accountState !== 'signed-in') return
      accountState = 'signed-out'
      const chip = document.getElementById('account-chip')
      if (chip) {
        delete chip.dataset['account']
        chip.textContent = signInChipWords
      }
      const signedInAs = document.getElementById('account-say')
      if (signedInAs) signedInAs.hidden = true
      drawBarSignIn()
      void loadShareLinks()
    }, () => {})
    .finally(() => { signInCheck = null })
  return signInCheck
}

const loader = new GLTFLoader()
// Optimized scans may carry KHR_draco_mesh_compression; decoder files are
// copied to public/draco/ by scripts/copy-draco.mjs (npm postinstall).
const dracoLoader = new DRACOLoader()
dracoLoader.setDecoderPath('/draco/')
loader.setDRACOLoader(dracoLoader)
// Notes which splat accessors a glTF leaves without data and which required extensions nothing reads, so a compressed
// KHR_gaussian_splatting splat (SPZ_2, L-GSC) is refused, not drawn as transparent zeros (./khr-splat.ts).
loader.register(khrSplatSourcePlugin)
const editor = new SceneEditor()
if (DESK_ON) editor.setMode('wireframe')
const measurementSource = (object: THREE.Object3D) =>
  describeHit(object, (scanId) => world?.scans.find((scan) => scan.scanId === scanId), {
    editPatches: () => world?.editPatches ?? [],
    isUnsaved: (node) => stitch?.isUnsaved(node) ?? false,
  })
const measure = new MeasureTool(() => scene, document.getElementById('viewport')!, measurementSource)
/** The Add object tool: while on, a click on a scanned surface places a new object there (./add-object-tool.ts). */
const addTool = new AddObjectTool(() => scene)
/**
 * The test hooks' gate: a dev build (`import.meta.env.DEV` is a build-time constant, so a production bundle drops every
 * hook behind it) opened with `?mock=editor`. `__editorTest` below and `__stitchTest` (stitch-tools.ts) use the same.
 */
const TEST_HOOKS_ENABLED = import.meta.env.DEV && query.get('mock') === 'editor'
// Test hook: lets Playwright assert measured distances against expected.json
if (TEST_HOOKS_ENABLED) (window as unknown as { __measureTool: MeasureTool }).__measureTool = measure
const geoMap = new GeoMap()
let liveFeed: LiveFeed | null = null
const labelContainer = document.getElementById('viewport')!
const loadedScans = new Map<string, LoadedScan>()
const scanItems = new Map<string, HTMLElement>()
/** Which reference each scan was made against: the chips, the banner and the Previous reference layer (frame-banner.ts). */
const frameReference = createFrameReference({
  scans: () => world?.scans ?? [],
  place: () => currentProject,
  scanItem: (scanId) => scanItems.get(scanId),
  scanList: () => document.getElementById('scan-list'),
  root: (scanId) => {
    const loaded = loadedScans.get(scanId)
    return loaded?.loaded ? loaded.root : undefined
  },
})
let projectLocations: ProjectLocationEntry[] = []
/** Whether GET /project-locations answered when the place last opened. A link without a session can't read it. */
let placesListed = true
let knownProjects: Project[] = []
let currentProject: Project | null = null
// Serializes loadScanIntoWorld() calls per scanId. The initial world load
// (loadWorldProject) and the optimize-scan job-completion reload
// (handleJobUpdate) can both target the same scan; without this, a slow or
// failing initial load can resolve after the job-completion reload already
// set the correct ".scan-status" chip, clobbering it. Queuing a second call
// behind the first (rather than racing it) guarantees the caller that fires
// later also finishes later, so its status always wins.
const scanLoadChains = new Map<string, Promise<void>>()
// This editor's own saved object edits that the right panel's Undo takes back (TAM-14, ./object-undo.ts). Declared
// before editSaves, whose state changes redraw the Undo button. initWorldScene() clears it with editSaves.
const objectUndo = new ObjectUndoStack()
let objectUndoBusy = false
/**
 * Where each object sat in its scan when the scan loaded, before any patch moved it. The undo of an object's first move
 * sends it: only the editor knows it, from the scan's GLB (src/world/object-revert.ts).
 */
const loadedTransforms = new WeakMap<THREE.Object3D, NonNullable<EditPatch['transform']>>()
/** Where a node stood before it was first stood where its Thing was moved (standMovedThings): the move can be undone. */
const stoodFrom = new WeakMap<THREE.Object3D, THREE.Vector3>()
/** The last thing the saves reported, for what shows it besides the right panel. */
let editSaveState: EditSaveState = 'saved'
/**
 * Saves of the place's, a room's or a scan's settings on their way to the server, which are not in editSaves. Undo waits
 * for them as it waits for editSaves: the change on its way goes on the stack only once it is saved.
 */
let settingSaves = 0
async function savingSetting<T>(save: () => Promise<T>): Promise<T> {
  settingSaves++
  renderObjectUndo()
  drawSave()
  try {
    return await save()
  } finally {
    settingSaves--
    renderObjectUndo()
    drawSave()
    // A save of another editor's heard while this one was out (placeChanged).
    if (settingSaves === 0) readPlaceHeard()
  }
}
/**
 * Settings saves that didn't go through, under what each saves, with what sends it again: null for one the server refused
 * for good, which isn't sent again. Each is a change not saved until that setting is saved: sent again by itself
 * (settingRetry), by Try again in the top bar (drawSave) or by a later change of it. A Place switch drops them with
 * editSaves' edits.
 */
const unsavedSettings = new Map<string, (() => Promise<unknown>) | null>()
/**
 * Sends the settings that wait again by themselves, as saveRetry does the edits: after a wait that grows, or at once when
 * the server is back, which the strip promises ("What you change is saved when it's back").
 */
const settingRetry = createSaveRetry(() => void sendSettingsAgain())

/** How a settings save under `key` went: saved (`problem` null), or kept for Try again, which calls `again`. */
function settingAnswered(key: string, problem: string | null, again: () => Promise<unknown>): void {
  // Taken out first, so the newest is the last that Try again sends.
  unsavedSettings.delete(key)
  if (problem) {
    // Offline retries outlive the failed request. Never start a fresh write
    // with a different login just because the network came back.
    const current = capturePlaceRequest()
    unsavedSettings.set(key, problem === REFUSED_COPY ? null : async () => {
      if (current()) return again()
      settingAnswered(key, REFUSED_COPY, again)
    })
  }
  settingRetry.ran(settingsWait())
  drawSave()
}

/** The settings on their way again (sendSettingsAgain), so a retry and Try again never send one twice at once. */
let settingsSending: Promise<void> | null = null
/**
 * Sends each setting that waits again, one after the other, while its Place is on screen. A refused one is not sent again,
 * nor one that a later change saved or replaced meanwhile: it would put back what the later change said.
 */
function sendSettingsAgain(): Promise<void> {
  settingsSending ??= (async () => {
    const gen = worldGen
    try {
      for (const [key, again] of [...unsavedSettings]) if (again && gen === worldGen && unsavedSettings.get(key) === again) await again()
    } finally {
      settingsSending = null
    }
  })()
  return settingsSending
}
/** Whether an edit waits that the server may still take: a refused one isn't sent again. */
const savesWaiting = (): boolean => editSaves.pendingCount > editSaves.refusedCount
const saveRetry = createSaveRetry(() => { if (savesWaiting()) void editSaves.save(null) })
window.addEventListener('online', () => {
  saveRetry.now()
  settingRetry.now()
})
// Patch saves from the right panel. A failed save stays pending and is sent again by itself (./save-retry.ts).
// initWorldScene() clears it, because the edits belong to the scene being replaced. Undo waits for the saves, so the
// edit it takes back is the newest (renderObjectUndo).
const editSaves = new PendingSaves((state) => {
  editSaveState = state
  if (state !== 'saving') saveRetry.ran(savesWaiting())
  showEditSaveState(state)
  drawSave()
  renderObjectUndo()
  // The Move banner says when a save did not go through: on a phone the right panel is closed.
  moveMode?.sync()
}, () => sceneAuthoring.unsaved())
/**
 * The changed, unsaved fields of each object (label, tag, notes, description, facts), under its save key. A save posts
 * only these (./object-edits.ts), so a tag chip no longer posts the label with it. Cleared with editSaves.
 */
const objectFields = new PendingObjectFields()
/**
 * Which patches of the world this editor has drawn, and the revision each edit it holds was made against, under the
 * edit's save key (TAM-7, ./edit-bases.ts). loadWorldProject() starts it with the world it draws; initWorldScene()
 * forgets the edits with editSaves.
 */
const editBases = new EditBases()
/**
 * Each scan's floor-plan file for Plan and the map placement editor, read when one first draws the scan: the plan, or
 * null when the scan has none. Dropped with the Place, and for a scan when its floor-plan job finishes.
 */
const floorPlanFiles = new Map<string, { plan: PlanFileData | null; loading: boolean }>()
/**
 * What the editor's first view leaves out: the photos and where they were taken, the raw LiDAR points, masks and a person
 * in 4D. The rest is on: the outlines, the names, the floor, the path and the line-up marks.
 */
const DESK_HIDDEN: ReadonlySet<LayerType> = new Set<LayerType>(['cameraFrustums', 'rgbFrames', 'depth', 'semanticMasks', 'splat4d'])
/** A curated gallery opens on the room. The capture rig is still available from the normal View controls. */
const EXPLORE_ON = explorePath(document.querySelector<HTMLMetaElement>('meta[name="scan-explore"]')?.content, location.origin, !accessToken) !== null
/** Whether a layer is on when the page opens, and in the editor when it opens another place. */
function layerStartsOn(type: LayerType): boolean {
  if (EXPLORE_ON && (type === 'cameraPath' || type === 'cameraFrustums')) return false
  return !(DESK_ON ? DESK_HIDDEN : LAYERS_HIDDEN_BY_DEFAULT).has(type)
}
const globalLayerVisible = LAYER_ORDER.reduce((acc, type) => {
  acc[type] = layerStartsOn(type)
  return acc
}, {} as Record<LayerType, boolean>)

let renderer: THREE.WebGLRenderer
let camera: THREE.PerspectiveCamera
let controls: OrbitControls
let transformControls: TransformControls | null = null
/** The arrows and the ring a thing or a room is moved with on a computer (./floor-handles.ts). */
let floorHandles: FloorHandles | null = null
/** The pivot proxy, numeric nudges, compare tools and unsaved-move marker (stitch-tools.ts). Built at boot. */
let stitch: StitchTools | null = null
let viewportResizeObserver: ResizeObserver | null = null
let scene: THREE.Scene | null = null
let worldGroup: THREE.Group | null = null
let groundGrid: THREE.GridHelper | null = null
let labels: Label3D[] = []
/** What is typed in Find a thing. Empty admits everything. */
let objectFilter = parseObjectFilter('')
let findScans: Set<string> | null = null
let findHere: ((where: string) => boolean) | null = null

/** A scan can change rooms or levels while Find stays open. Repaint only if the matching scans changed. */
function refreshFindScans(): boolean {
  const here = findHere
  if (!here) return false
  const { rooms, floors } = panelState()
  const names = roomNamesByFloor(rooms, floors)
  const ids = new Set(names.keys())
  const next = new Set((world?.scans ?? []).filter(scan => here(names.get(homeRoomOf(scan, ids)) ?? '')).map(scan => scan.scanId))
  if (findScans && findScans.size === next.size && [...next].every(id => findScans!.has(id))) return false
  findScans = next
  return true
}

function matchesFind(label: Label3D): boolean {
  return (!findScans || findScans.has(label.scanId ?? '')) && matchesObjectFilter(label.text, objectFilter)
}

// The point cloud, the labels and the detection bounds each have one switch: globalLayerVisible.points, .labels and
// .detections. Show's switches write it through setLayerVisible() (F-41).
let detectionBoundsObjects: THREE.Object3D[] = []
/**
 * What each scan's frame set gave its camera layers: 'none' when the scan has no frame set or an empty one, 'failed'
 * when it could not be read, else how many frames were drawn. A scan with no usable frames draws no camera path and no
 * frustums and Show says so instead of a made-up trail (F-21).
 */
const scanFrames = new Map<string, 'none' | 'failed' | number>()
/** Each scan's frustums and photos (./frame-photos.ts), for a click on a photo and the open photo's highlight. */
// The Photos tab can show an image even when a pose was never recorded.
// Only calibrated frames may produce 3D layers or projection-based edits.
const inventoryFrames = new Map<string, readonly FrameObservation[]>()
const scanFrameLayers = new Map<string, FrameLayers>()
let world: WorldProject | null = null
// Bumped by every Place switch. A world load or refresh that resolves after a newer one
// started checks this and returns, so it cannot write into the Place now on screen.
let worldGen = 0
let companionLoaded = -1
let scanDeletionRevision = 0
/** The assistant standing in the scene, asked for in its panel (./guide/assistant.ts). */
let assistantFigure: ReturnType<typeof import('./guide/assistant.ts').openAssistantFigure> | undefined
function hideAssistantFigure() {
  assistantFigure = undefined
  editorCompanion?.hideFigure()
}
function figureAvailable() {
  return !!world && !!scene && canEdit() && companionLoaded === worldGen && !!placeWriteScope?.current() && !worldLoadFailed
}
window.addEventListener('pagehide', hideAssistantFigure)
let editorCompanion: ReturnType<typeof mountSceneCompanion> | undefined
let visitMemory: ReturnType<typeof mountVisitMemory> | undefined
function refreshCompanion() {
  const host = document.getElementById('editor-companion')
  if (host) host.hidden = !canEdit() || companionLoaded !== worldGen
  if (assistantFigure && !figureAvailable()) hideAssistantFigure()
  editorCompanion?.refresh()
  if (DESK_ON && panelTab === 'ask' && askState() === 'none') switchSidebarTab('rooms', false)
  showAsk()
  homePanel?.refresh()
  visitMemory?.refresh()
}
let selectedTransformTarget: THREE.Object3D | null = null
// The comparison source is never an edit selection.
let sightingSource: { node: THREE.Object3D; valid: () => boolean } | undefined
/** What somebody picked, for the right panel. A thing picked on a photo closes back to the photo. */
let picked: Picked | null = null
/** The move that has the right panel until Done or Cancel. */
let doing: Doing | null = null
/** The right panel (./picked-panel.ts). The phone's pages of this editor have none. */
let pickedPanel: PickedPanel | null = null
/** What the picked thing is filed under, in More details (./tag-menu.ts). */
let tagMenu: TagMenu | null = null
/** What the server can make from a scan, once it has said. */
let stages: ServerStages | null = null
/** Whether the server can write a floor plan as IFC4, once it has said (readIfcExport). */
let ifcExport: boolean | null = null
/** Moves on their way to the server, so the banner doesn't call them unsaved. */
let movesSaving = 0
/** Whether a drag may move things, and the banner that says what is moved (./move-mode.ts). */
let moveMode: MoveMode | null = null
/** The checklist each scan row opens (./scan-health-panel.ts). */
let scanHealthPanel: ScanHealthPanel | null = null
let closeResults: (() => void) | undefined
let selectedScanId: string | null = null
/**
 * The scan the editor picked itself as the place opened, the newest, so its job buttons have one to run on. Null once
 * someone picks. Show's Scan layers and Placed objects keep their "Select a scan" line for it: nobody chose it
 * and the folds wouldn't say which scan they meant.
 */
let openingScanId: string | null = null
/**
 * Why the server refused the job the Advanced queue last asked for, with the job and scan it was asked for
 * (showJobRefusal). Kept here because renderJobTypeHint redraws the hint on every refresh of the job list.
 */
let jobRefusal: { message: string; type: string; scanId: string | null } | null = null
// The scan to pick again once the Place has been reloaded. A delete reloads it twice, for the request and for the
// server's event, and the second reload finds the selection already cleared by the first.
let scanToPickAgain: string | null = null
let isTransformDragging = false
/** "On this Mac" in the Splat tools, in the macOS desktop app only (./mac-splat-panel.ts). */
let macSplatPanel: ReturnType<typeof createMacSplatPanel> | null = null
/** "Phone on this network" in Add a room, in the desktop app only (./phone-server.ts). */
let phoneServer: ReturnType<typeof createPhoneServerPanel> | null = null
/** The splat each scan solved on this Mac, drawn under the scan's root. */
const macSplats = new Map<string, LoadedSplat>()
const macSplatLoads = new Map<string, Promise<void>>()
let placesPanel: PlacesPanel | null = null

// Temporary, display-only isolation. Never change Show, the user's ticked scans
// or the set the editor can ask about when moving the visit thumb.
let visitPreview: { scan: string; room: Set<string> } | null = null
function scanRendered(loaded: (Pick<LoadedScan, 'visible' | 'offFloor'> & Partial<Pick<LoadedScan, 'manifest'>>) | null | undefined): boolean {
  if (!loaded || !loaded.visible || loaded.offFloor) return false
  const id = loaded.manifest?.scanId
  return !visitPreview || !id || !visitPreview.room.has(id) || id === visitPreview.scan
}

const sceneAuthoring = mountSceneAuthoring({
  url: withAccessToken,
  world: () => world,
  ownerLink: () => !!accessToken && !!world?.members?.some(member =>
    member.role === 'owner' && member.token === accessToken && !member.revokedAt &&
    (!member.expiresAt || Date.parse(member.expiresAt) > Date.now())),
  // What the share route said of the Place on screen: an answer for another Place says nothing of this one.
  publishRefusal: () => publishRefusal(world && shareRole?.slug === world.shareSlug ? shareRole.role : null, accountState === 'off'),
  visible: (scanId) => scanRendered(loadedScans.get(scanId)),
  // It is under Advanced on a picked thing's page, in the right panel. On a phone that sheet may be down.
  reveal() {
    panels.setRight(true)
  },
  focus(position) {
    closeSheets()
    const direction = camera.getWorldDirection(new THREE.Vector3())
    controls.target.copy(position)
    camera.position.copy(position).addScaledVector(direction, -ITEM_FOCUS_DISTANCE_M)
    controls.update()
  },
})

const lingbotOverlays = new Map<string, LingBotMapOverlay>()
let lingbotShowPoints = false
let lingbotShowPath = false

const loadedSplats = new Map<string, LoadedSplat>()
/**
 * Where each external splat in `loadedSplats` came from, by its id. `key` is one load: a GLB can hold several
 * KHR_gaussian_splatting primitives, each its own splat and row, and they go together. `kept` is the Place's record
 * when the Place keeps the splat (./place-splat-layers.ts), null when it is in this window only. `note` is what its row
 * says about how it is drawn (a linear-colour splat, ./khr-splat.ts), null when there is nothing to say.
 */
const externalSplatOrigins = new Map<string, { key: string; kept: PlaceSplatLayer | null; note: string | null }>()
/**
 * The splats the Place keeps that are not drawn in this window, by targetId: listed when the Place loads, drawn when a
 * person asks (Show), as the trained splat is. `message` says why the last try did not draw it.
 */
const keptSplatRows = new Map<string, { kept: PlaceSplatLayer; loading: boolean; message: string | null }>()
/** Loads of external splats on their way, by key: a second Load of the same address waits for the first. */
const loadingSplatKeys = new Set<string>()
let externalSplatLoads = 0

// The selected scan's LiDAR points and Gaussian splat, each a row under More layers in Show (./scan-layers-panel.ts).
const scanLayers = createScanLayersPanel({
  selectedScan: () => (selectedScanId && selectedScanId !== openingScanId ? world?.scans.find((scan) => scan.scanId === selectedScanId) ?? null : null),
  scanRoot: (scanId) => scanLayerRoot(scanId),
  generation: () => worldGen,
  fetchServer: (path) => fetchScanFile(path),
  parseGlb: (bytes) => parseGlbScene(bytes),
  loadSplat: (source) => loadSplat(source),
  disposeSplat: (loaded) => disposeSplat(loaded),
  attachSpark: () => {
    if (scene) attachSparkRenderer(renderer, scene)
  },
  disposeScene: (root) => disposeDetachedRoot(root),
  downloadHref: (path) => signedHref(path, accessToken),
  scansRefused: () => scansRefused,
  changed: () => applyLayerVisibility(),
})

// Trained-splat sidecars attached per scan (splat-train job output).
const roomDecodes = new RoomDecodeQueue()
const scanSplatLayers = new Map<string, ScanSplatLayer>()
// A job can replace the data while another request for the same scan is still in flight.
const splatRevisions = new Map<string, number>()
const detectRevisions = new Map<string, number>()
// Scans whose trained splat the load budget refused the last time they were asked. No layer is kept for them, and the
// scan row, Map Quality and Show must not read that as "there is no splat" (noteSplatRefusal).
const refusedSplatScans = new Set<string>()
// "Show trained splat". A splat that loaded is drawn, so the switch starts on; the Splat tools line says so when someone
// unticks it. The layer set in src/world/layers.ts and the manifest rows it writes say the same (LAYERS_HIDDEN_BY_DEFAULT).
let scanSplatVisible = true
// The editor opens on outlines: Photo-real in Show turns the splats on (drawLook).
if (DESK_ON) scanSplatVisible = false
// The trained splat whose "Trained splat ready" line the Splat tools panel is showing now, so that ticking "Show trained
// splat" can make that line again: it says whether the splat is hidden (renderSplatReadyStatus).
let splatReadyLayer: ScanSplatLayer | null = null
// The "not measured against the real room" note for the splat on screen. It sits outside the Splat tools panel, so the
// panel being closed cannot hide it; it is shown only while the "Show trained splat" setting is on
// (renderSplatAlignmentNote), also when a Scan layers splat, usually the same one, is drawn in its place.
let splatAlignmentNote = ''
/**
 * The editor's panels. Each mounts once here and binds its own DOM and events. The viewer
 * supplies state and server calls through the deps, so a panel changes without touching this file.
 */
const objectPanel: ObjectPanel = mountObjectPanel({
  selected: () => selectedTransformTarget ?? editor.selectedObject,
  targetIdOf: stableObjectId,
  thingFor: thingForTarget,
  // A typed value moves the object as a drag does: the readout, the HUD and the unsaved-move markers all follow.
  moved: () => transformControls?.dispatchEvent({ type: 'objectChange' }),
})
/** The picked thing's More details: its facts, description and Fill with AI (./object-details-panel.ts). */
const detailsPanel: DetailsPanel = mountDetailsPanel({
  selected: () => selectedTransformTarget ?? editor.selectedObject,
  save: (obj, fields) => saveObjectFields(obj, fields),
  picture: (obj) => objectPicture(obj),
  describe: (image, label) => describeObject(image, label, withAccessToken('/infer'), failureText),
})
/** Its own fields, also under More details: the object's own fields (TAM-6), each edited as its type (./object-fields-panel.ts). */
const fieldsPanel: OwnFieldsPanel = mountOwnFieldsPanel({
  save: (obj, fields) => saveObjectFields(obj, fields),
})
/**
 * 4D person layers — a splat sequence per scan, played on a clock.
 *
 * Kept beside the static splat map rather than folded into it: a 4D layer owns
 * a playhead and a windowed loader, and a scan can legitimately carry both a
 * static splat and a sequence.
 */
const scanSplat4DLayers = new Map<string, import('./splat4d-layer').Splat4DLayer>()

// Pull availability from attached geometry. A manifest count alone does not make a cloud drawable.
function selectedSpace(): SpaceSelection | null {
  const id = selectedScanId
  const scan = id ? loadedScans.get(id) : null
  if (!id || !scan || !scanRendered(scan)) return null
  const choices: SpaceSelection['choices'] = {}
  const nodes = (type: LayerType) => [...(scan.layerNodes.get(type) ?? [])].filter(node => !hiddenByPatch(node))
  const model = [...nodes('mesh'), ...nodes('floor')]
  if (model.length) choices.model = { label: 'Room model', read: () => model }
  const points = nodes('points')
  if (points.length) choices.cloud = { label: 'Point cloud', points: true, read: () => points }
  const depth = nodes('depth')
  if (depth.length) choices.depth = { label: 'Depth points', points: true, read: () => depth }
  const dense = lingbotOverlays.get(id)
  if (dense?.pointCount && dense.pointsGroup.parent === scan.root) {
    choices.dense = { label: 'Reconstructed points', points: true, read: () => [dense.pointsGroup] }
  }
  const lidar = scanLayers.preview(id, 'lidar-points')
  const splat = scanLayers.preview(id, 'gaussian-splat')
  const trained = scanSplatLayers.get(id)?.loaded?.mesh
  if (lidar) choices.lidar = { label: 'LiDAR points', points: true, read: async () => {
    const object = await lidar()
    return object ? [object] : []
  } }
  if (trained || splat) choices.splat = { label: 'Gaussian splat', read: async () => {
    const object = trained ?? await splat?.()
    return object ? [object] : []
  } }
  const motion = scanSplat4DLayers.get(id)
  return { id, root: scan.root, choices, motion: motion?.currentMesh ? motion : undefined, opening: id === openingScanId }
}

const paused4D = new WeakSet<import('./splat4d-layer').Splat4DLayer>()
const spaceViews = mountSpaceViews({
  slug: () => !ROOM_VIEW_ON && !LINE_UP_ON && world?.scans.length ? world.shareSlug : undefined,
  privateView: () => !accessToken && !scansRefused,
  selected: selectedSpace,
  changed: applyLayerVisibility,
  parse: parseGlbScene,
  dispose: disposeDetachedRoot,
  motion: (layer, playing) => {
    if (playing) paused4D.delete(layer)
    else paused4D.add(layer)
    setLayerVisible('splat4d', true)
  },
})

/**
 * Attach a scan's 4D sequence, if it has one.
 *
 * Returns the layer, or null when the scan has no completed sequence — which is
 * the normal case for every room scan, and for a person capture whose
 * reconstruction was skipped because no GPU host is configured.
 */
async function ensureSplat4DLayer(scanId: string, scan: ScanManifest) {
  const existing = scanSplat4DLayers.get(scanId)
  if (existing) return existing

  const gen = worldGen
  const { createSplat4DLayer } = await import('./splat4d-layer')
  const layer = await createSplat4DLayer(scanId, scan.filename, {
    onFrame: (mesh) => {
      if (!mesh) return
      // createSplat4DLayer shows its first frame before it returns, so this can run while the
      // Place is already being left. That frame must not attach its root to the Place on screen.
      if (gen !== worldGen) return
      // Attach under the scan root, exactly where the static splat goes, so the
      // transform gizmo and the scan's visibility apply to the sequence too.
      // ensureScanRootInWorld, not loadedScans.get(): a person capture is the
      // other scan kind that routinely has no GLB, so its root is exactly the
      // detached one that made the static splat invisible.
      const root = ensureScanRootInWorld(scan, 'person')
      if (scene && root && mesh.mesh.parent !== root) {
        attachSparkRenderer(renderer, scene)
        root.add(mesh.mesh)
      }
    },
  }, (path) => scanFileUrl(optionalManifest(path)))
  // A Place switch while the sequence loaded: it belongs to the Place that was left.
  if (gen !== worldGen) {
    layer?.dispose()
    return null
  }
  if (layer) scanSplat4DLayers.set(scanId, layer)
  return layer
}

// Splat-detect object-box overlays attached per scan (splat-detect job output).
const scanDetectLayers = new Map<string, ScanDetectLayer>()
let scanDetectVisible = false
const reviewFit = draftReviewer()
const fitPanel = mountFitPanel(document.querySelector<HTMLDetailsElement>('#surface-fit')!, {
  reveal: () => panels.setRight(true),
  placeMatrix: () => {
    const scan = world?.scans.find(s => s.scanId === selectedScanId)
    const loaded = scan && loadedScans.get(scan.scanId)
    if (!world || !scan || !loaded || !currentProject || currentProject.projectId !== world.projectId ||
        unsavedChangeCount() > 0 || editSaves.inFlight || settingSaves > 0 ||
        cadExclusion({scan, root:loaded.root, frame:currentProject.spatialFrame, moved:isHandPlaced(world.editPatches ?? [], scan)})) return null
    return cadPose(scan) ?? null
  },
  scene: () => scene,
  current: () => {
    const loaded = selectedScanId && loadedScans.get(selectedScanId)
    return loaded && loaded.glb && scanRendered(loaded) ? loaded : null
  },
  focus(point) {
    setPlan(false, false)
    framed = null
    if (sheetLayout()) panels.setRight(false)
    const eye = point.clone().addScaledVector(camera.getWorldDirection(new THREE.Vector3()), -ITEM_FOCUS_DISTANCE_M)
    glide.to({ position: eye.toArray(), target: point.toArray() })
  },
  overview: (root) => {
    setPlan(false, false)
    glide.stop()
    fitCamera(root)
  },
})
const splatReviewPanel = document.querySelector<HTMLDetailsElement>('#splat-object-review')
const splatReview = splatReviewPanel && createSplatObjectReview(splatReviewPanel, (box) => {
  if (planOn) slideTo(box.getWorldPosition(new THREE.Vector3()))
  else {
    glide.stop()
    fitCamera(box)
  }
}, applyLayerVisibility)

function syncSplatReview(): void {
  const id = selectedScanId
  const layer = id ? scanDetectLayers.get(id) : undefined
  const loaded = id ? scanSplatLayers.get(id)?.loaded : undefined
  if (layer?.unavailable) {
    splatReview?.sync(layer)
    return
  }
  // Crop only the trained mesh, never an external file, a point cloud or a different scan's splat.
  if (!layer || !layer.labels.length || !layer.boxesGroup.parent || !objectRenderable(layer.boxesGroup.parent)) {
    splatReview?.sync()
    return
  }
  splatReview?.sync(layer, loaded && loaded.mesh.parent === layer.boxesGroup.parent && objectRenderable(loaded.mesh)
    ? loaded : undefined)
}

const boundEdgeMaterial = new THREE.LineBasicMaterial({
  color: 0x4fc3f7,
  transparent: true,
  opacity: 0.75,
})
const boundPointMaterial = new THREE.PointsMaterial({
  color: 0x80deea,
  size: 0.025,
  sizeAttenuation: true,
  transparent: true,
  opacity: 0.85,
})
const cameraFrustumMaterial = new THREE.LineBasicMaterial({
  color: 0xffd54f,
  transparent: true,
  opacity: 0.72,
})
const cameraPathMaterial = new THREE.LineBasicMaterial({
  color: 0xff8a65,
  transparent: true,
  opacity: 0.7,
})

// ─── Renderer setup ──────────────────────────────────────────────────────────

/**
 * A browser that can't make the 3D view: WebGL switched off, or no graphics it will use. The spinner and the grey rows
 * waiting for the place give way to why, as Explore says it in the same browser (src/explore/index.ts).
 */
function showNoWebGl(): void {
  showLoading(false)
  setText('toolbar-project-name', 'No Place open')
  const rooms = document.getElementById('rooms-list')
  rooms?.replaceChildren()
  rooms?.removeAttribute('aria-busy')
  for (const waiting of document.querySelectorAll('.ed-wait')) waiting.remove()
  showPlaceholder(
    'This browser can\'t show 3D',
    'WebGL is off or not supported here. Turn on hardware acceleration in the browser\'s settings, or open the editor in another browser.',
    undefined,
    { failed: true },
  )
}

function initRenderer(): void {
  const canvas = document.getElementById('viewer-canvas') as HTMLCanvasElement
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false })
  } catch (error) {
    // Nothing else of the editor can start without it, so the start-up still stops here. The page says why first.
    showNoWebGl()
    throw error
  }
  if (DESK_ON) document.getElementById('preview-open')!.hidden = false
  renderer.localClippingEnabled = true
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  // A neutral dark, so the kinds' colours are what is seen. The phone's room view keeps the design's teal.
  renderer.setClearColor(DESK_ON ? 0x14181f : 0x061c25)

  camera = new THREE.PerspectiveCamera(60, 1, 0.01, 800)
  camera.position.set(5, 4, 6)

  controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.minDistance = 0.2
  controls.maxDistance = MAX_DISTANCE_M
  controls.maxPolarAngle = Math.PI * 0.9

  transformControls = new TransformControls(camera, canvas)
  transformControls.setMode('translate')
  transformControls.addEventListener('dragging-changed', (event) => {
    isTransformDragging = !!(event as { value?: boolean }).value
    controls.enabled = !isTransformDragging
    if (homeOn && !isTransformDragging) drawHomes()
  })
  transformControls.addEventListener('objectChange', () => {
    updateTransformReadout()
    updateWorldHud()
    // A thing's stand-in in the solid home goes where the thing went, at the end of each step.
    if (homeOn && !isTransformDragging) drawHomes()
  })
  // The editor moves things along the floor with arrows and a ring together (./floor-handles.ts).
  if (DESK_ON) {
    floorHandles = createFloorHandles({
      gizmo: transformControls, ring: new TransformControls(camera, canvas), canvas, camera,
      scene: () => scene, corners: movingCorners,
    })
  }

  onResize()
  window.addEventListener('resize', () => {
    // The phone sheet dispatches resize after its transition. Refit only
    // while the editor still owns the view, never after a pan or pinch.
    if (DESK_ON && framed && !comparing && sheetLayout()) lookAt(framed)
    else onResize()
  })
  // Drawer resizing and responsive layout changes do not fire `window.resize`.
  // Keep the WebGL drawing buffer synchronized with the actual viewport size.
  viewportResizeObserver?.disconnect()
  viewportResizeObserver = new ResizeObserver(() => onResize())
  viewportResizeObserver.observe(document.getElementById('viewport')!)
  // Sheets overlay the phone canvas, so its own dimensions do not change as they open.
  viewportResizeObserver.observe(document.getElementById('sidebar')!)
  viewportResizeObserver.observe(document.getElementById('details-drawer')!)
  requestAnimationFrame(onResize)

  geoMap.mount(document.getElementById('main-area')!)
  geoMap.onProjectSelect = (projectId: string) => {
    selectActiveProject(projectId)
  }

  if (WEBRTC_LIVE_ENABLED) void initializeLiveFeed()

  // Where the current press began. OrbitControls captures the pointer, so a drag that ends
  // on the canvas still fires a click. isDragRelease() keeps that click from picking.
  let canvasPress: { x: number; y: number; tolerancePx: number; onGizmo: boolean } | null = null
  if (DESK_ON) {
    canvas.addEventListener('pointermove', (event) => {
      deskMouse = event.pointerType === 'mouse' && event.buttons === 0 ? { x: event.offsetX, y: event.offsetY } : null
    })
    canvas.addEventListener('pointerleave', () => { deskMouse = null })
  }
  canvas.addEventListener('pointerdown', (event) => {
    panels.letGo()
    canvasPress = {
      x: event.clientX,
      y: event.clientY,
      tolerancePx: dragToleranceFor(event.pointerType),
      // TransformControls listens for pointerdown on this canvas too. It was added first, so
      // `axis` is already set here when the press landed on a gizmo handle.
      onGizmo: !!transformControls && transformControls.axis !== null,
    }
  })
  canvas.addEventListener('click', (event) => {
    const press = canvasPress
    canvasPress = null
    if (!scene || isTransformDragging) return
    // A press that started on the gizmo is a gizmo gesture, even when the pointer did not move.
    if (press?.onGizmo) return
    if (isDragRelease(press, { x: event.clientX, y: event.clientY }, press?.tolerancePx)) return
    // A thing being moved keeps the view to itself until Done or Cancel (A22).
    if (roomView?.isMoving || doing) return
    const rect = canvas.getBoundingClientRect()
    const ndx = ((event.clientX - rect.left) / rect.width) * 2 - 1
    const ndy = -((event.clientY - rect.top) / rect.height) * 2 + 1
    // The Add object tool takes the click first: it places a new object on the surface clicked.
    if (addTool.active) {
      placeObjectAt(ndx, ndy)
      return
    }
    // Measure mode swallows clicks before selection
    if (measure.handleClick(ndx, ndy, camera)) {
      drawTools()
      roomView?.measured()
      return
    }
    // A click on a photo's frustum opens the photo (./photo-inventory.ts), unless an object is nearer along the ray:
    // with the frustums on every photo has one, so a far plane behind an object must not take its click.
    // The frustums themselves never stop a pick.
    const gizmo = transformControls?.getHelper() ?? null
    const passThrough = [...(gizmo ? [gizmo] : []), ...[...scanFrameLayers.values()].flatMap((layers) => [layers.frustums, layers.photos])]
    // A tap on an object's chip picks that object. A finger gets some slack around the chip's one line of text.
    const finger = (press?.tolerancePx ?? 0) > dragToleranceFor('mouse')
    if ((ROOM_VIEW_ON || DESK_ON) && openRoomMarkAt(event.clientX, event.clientY, finger ? ROOM_MARK_SLACK_PX : 0)) return
    const chipped = ROOM_VIEW_ON ? null : chipAt(event.clientX, event.clientY, finger ? 8 : 0)
    if (chipped) {
      pickFromView(chipped)
      return
    }
    const photo = photoHitAt(ndx, ndy)
    if (photo) {
      const object = editor.hitAt(ndx, ndy, camera, passThrough)
      if (!object || photo.distance < object.distance) {
        dropPicked()
        photoInventory.show(photo.scanId, photo.frameId)
        return
      }
    }
    // In the editor a thing with no mark is in a room the view isn't in, or the whole place is shown. The click is the room's.
    const under = DESK_ON ? editor.hitAt(ndx, ndy, camera, passThrough)?.target ?? null : null
    const elsewhere = under && !thingMarked(under) ? roomOfThing(under) : null
    const obj = elsewhere ? null : editor.pick(ndx, ndy, camera, passThrough)
    if (obj) {
      pickFromView(obj)
    } else {
      clearSelection()
      // Home in 3D: a tap on a room's dots picks the room, and one on empty floor puts the rooms back (A24).
      if (HOME_VIEW_ON) pickHomeRoom(homeRoomAt(ndx, ndy))
      // On a computer a click on another room's dots goes there. Empty floor only lets go of what was selected. A scan in
      // no room has no room to go to, so a click on its dots picks the scan, as its row in the list does.
      const dots = DESK_ON ? homeScanAt(ndx, ndy) : null
      if (dots?.room === NO_ROOM_ID) openScan(dots.scanId)
      else {
        const room = DESK_ON ? dots?.room ?? elsewhere : null
        if (room && room !== homePicked) goToRoom(room)
      }
    }
  })
}

/** The live feed room this page waits in: the world it shows, named as a phone walking that Place names it (../rtc/live-room.ts). */
function liveFeedRoom(): string {
  return editorLiveRoom(location.search, world?.shareSlug)
}

async function initializeLiveFeed(): Promise<void> {
  const { LiveFeed } = await import('./livefeed')
  const feed = new LiveFeed(liveFeedRoom())
  liveFeed = feed
  feed.mount(document.getElementById('main-area')!)
  feed.onStatus = ({ state }) => {
    document.getElementById('btn-livefeed')?.setAttribute('aria-pressed', String(state === 'live'))
  }
  feed.onMeta = (meta) => {
    upsertLiveFrustum(meta.position)
  }
  // Live geometry from the phone's data channel: point-cloud deltas,
  // detection snapshots, and camera pose — the scan grows in the editor
  // in real time while someone walks the room.
  feed.onData = (msg) => {
    switch (msg['t']) {
      case 'hello':
        liveReset()
        break
      case 'pts':
        liveAddPoints(msg.p)
        break
      case 'dets':
        if (Array.isArray(msg.items)) liveSetDetections(msg.items)
        break
      case 'pose':
        upsertLiveFrustum(msg.p, msg.q)
        break
    }
  }
  const button = document.getElementById('btn-livefeed') as HTMLButtonElement | null
  if (button) button.hidden = false
}

function onResize(): void {
  if (scenePreview) return
  const viewport = document.getElementById('viewport')!
  const width = Math.max(1, viewport.clientWidth)
  const height = Math.max(1, viewport.clientHeight)
  // Moving an overlaid panel can change the free lens area without resizing
  // the canvas. Don't reset the WebGL drawing buffer on these notifications.
  const size = renderer.getSize(new THREE.Vector2())
  if (width !== size.x || height !== size.y) renderer.setSize(width, height, false)
  camera.aspect = width / height
  aimLens(width, height)
}

/** The same rectangle must drive the fit and the projection. A phone sheet
 * covers part of the canvas without changing the camera's focal length. */
function aboveSheet(height: number): number | null {
  if (!sheetLayout()) return null
  const sheet = document.querySelector<HTMLElement>('#main-area > :is(#sidebar,#details-drawer):not(.collapsed)')
  if (!sheet) return null
  return Math.max(1, height - sheet.offsetHeight - document.getElementById('tool-dock')!.offsetHeight - 16)
}

let sheetLensHeight: number | null = null

/** What the phone's 3D view had over the picture when the room was last framed. A card that opens later doesn't move the view. */
let roomCover: { top: number, bottom: number } | null = null

/** Puts the middle of the picture in the middle of what the panels and the tools leave free. */
function aimLens(width: number, height: number): void {
  sheetLensHeight = null
  if (comparing) {
    aimAsPhoto(width, height, comparing)
    return
  }
  // Keep the orbit target in the unobscured part of a phone screen when a sheet opens.
  // Projected tags and ray picking still share the real, full-sized canvas.
  const available = aboveSheet(height)
  if (available !== null) {
    sheetLensHeight = available
    camera.setViewOffset(width, height, 0, (height - available) / 2, width, height)
  } else if (DESK_ON) {
    // The middle of what the bars leave free is the middle of the picture.
    const { left, right, top, bottom } = viewCover()
    viewSlide.to((right - left) / 2, (bottom - top) / 2)
    const { x, y } = viewSlide.at()
    camera.setViewOffset(width, height, x, y, width, height)
  } else if (roomCover) {
    camera.setViewOffset(width, height, 0, (roomCover.bottom - roomCover.top) / 2, width, height)
  } else {
    camera.clearViewOffset()
  }
}

/** What the panels covered when the view was last framed. One opened since, over a view somebody turned, moves nothing. */
let framedCover = panels.cover()

/** How much of the 3D view the panels and the tools over it cover on each side, in px. Cards at its corners don't count. */
function viewCover(): { left: number, right: number, top: number, bottom: number } {
  const dock = document.getElementById('dock-row')!
  return { ...framedCover, top: 0, bottom: dock.offsetHeight > 0 ? dock.offsetHeight + 16 : 0 }
}

/** The box the view was framed on, until the person turns the view or goes to a thing. */
let framed: Box | null = null

/** A panel opened, closed or changed width: a view nobody has turned is framed again for the space it now has. */
function panelsMoved(): void {
  if (!DESK_ON || !camera) return
  showRoomHere(homePicked)
  if (framed) lookAt(framed)
}

/** The lens as `fitPose` reads it: the part of the view nothing covers. */
function freeLens(): { fovDeg: number, aspect: number } {
  const viewport = document.getElementById('viewport')!
  const { left, right, top, bottom } = viewCover()
  const width = Math.max(1, viewport.clientWidth - left - right)
  const height = aboveSheet(viewport.clientHeight) ?? Math.max(1, viewport.clientHeight - top - bottom)
  const tall = Math.tan(camera.fov * Math.PI / 360) * height / Math.max(1, viewport.clientHeight)
  return { fovDeg: Math.atan(tall) * 360 / Math.PI, aspect: width / height }
}

/** The idle line each per-scan overlay panel starts with (its "select a scan" text in viewer.html). */
const scanPanelIdleText = new Map(
  ['lingbot-map-status', 'panoptic-objects-status', 'splat-layer-status', 'splat-detect-status', 'floor-plan-status'].map(
    (id) => [id, document.getElementById(id)?.textContent?.trim() ?? ''] as const,
  ),
)

/** A Place switch puts those panels back to their idle line, so a load that was still in flight leaves no text behind. */
function resetScanOverlayPanels(): void {
  for (const [id, idle] of scanPanelIdleText) {
    const el = document.getElementById(id)
    if (el && idle) el.textContent = idle
  }
  // The detail lines under those statuses, and the splat tooltip, describe the Place that was left too.
  for (const id of ['lingbot-map-stats', 'splat-layer-stats', 'panoptic-objects-reasons', 'floor-plan-stats']) setText(id, '')
  const splatStats = document.getElementById('splat-layer-stats')
  if (splatStats) splatStats.title = ''
  splatReadyLayer = null
  // The unmeasured-splat warning is outside the panel, and about a splat of the Place that was left.
  splatAlignmentNote = ''
  renderSplatAlignmentNote()
  floorPlanPanelScanId = null
  showFloorPlanFiles(null)
  showLasDownloads(null, 0)
  // Plan's drawings are the Place's that was left.
  floorPlanFiles.clear()
}

function initWorldScene(): void {
  fitPanel.close()
  spaceViews.reset(false)
  openedRow = null
  clearLabels()
  // The rooms' names stand over the scans dropped here. The next place's are drawn once its scans are (deskReady), and a
  // place with none to draw never gets there. A place opened whole doesn't keep the corner of the one left either.
  for (const label of homeLabels) label.el.remove()
  homeLabels = []
  if (DESK_ON && homePicked === null) document.getElementById('room-here')!.hidden = true
  for (const { group } of solidHomes.values()) if (group) releaseSolidHome(group)
  solidHomes.clear()
  homeInstead = new Set()
  loadedScans.clear()
  scanItems.clear()
  // Loads queued for the Place being replaced must not run behind the new scene's loads.
  scanLoadChains.clear()
  scanFrames.clear()
  for (const layers of scanFrameLayers.values()) layers.dispose()
  scanFrameLayers.clear()
  inventoryFrames.clear()
  void showFrameTags(null)
  photoInventory.close()
  // selectActiveProject() asks before a switch that would drop edits. Another device deleting a scan reloads the
  // Place without asking. Either way the right panel says what was dropped, moves not yet saved included. A toast says
  // it too: the reload closes the right panel, so its line shows only once something is opened again.
  const unsavedEdits = unsavedChangeCount()
  if (unsavedEdits > 0) {
    droppedEdits = unsavedEdits
    sayDroppedOnReload(unsavedEdits)
  }
  forgetThingPictures()
  sceneAuthoring.reset()
  editSaves.clear()
  saveRetry.reset()
  editSaveState = 'saved'
  objectFields.clear()
  editBases.clear()
  objectUndo.clear()
  unsavedSettings.clear()
  settingRetry.reset()
  showEditSaveState('idle')
  drawSave()
  for (const layer of scanSplatLayers.values()) disposeScanSplatLayer(layer)
  scanSplatLayers.clear()
  splatRevisions.clear()
  detectRevisions.clear()
  refusedSplatScans.clear()
  splatReview?.sync()
  scanDetectLayers.clear()
  lingbotOverlays.clear()
  // Overlay caches belong to the Place they were loaded for. A layer kept across the switch
  // would never be attached to the new scene, and a stale one must not be reused.
  for (const layer of scanSplat4DLayers.values()) layer.dispose()
  scanSplat4DLayers.clear()
  scanPanopticLayers.clear()
  panopticProbed.clear()
  panopticUnreadable.clear()
  for (const loaded of loadedSplats.values()) disposeSplat(loaded)
  loadedSplats.clear()
  externalSplatOrigins.clear()
  keptSplatRows.clear()
  loadingSplatKeys.clear()
  renderSplatList()
  for (const scanId of [...macSplats.keys(), ...macSplatLoads.keys()]) removeMacSplat(scanId)
  clearShareLinks()
  closeResults?.()
  closeResults = undefined
  resetScanOverlayPanels()
  selectedTransformTarget = null
  selectedScanId = null
  // The scan layers drawn and listed belong to the Place being replaced.
  scanLayers.reset()
  letGoOfMove()

  scene = new THREE.Scene()
  scene.name = 'Companion Scan World'

  const ambient = new THREE.AmbientLight(0xffffff, 0.62)
  const sun = new THREE.DirectionalLight(0xffffff, 1.15)
  sun.position.set(6, 12, 8)
  sun.castShadow = true
  scene.add(ambient, sun)

  const grid = new THREE.GridHelper(80, 80, DESK_ON ? 0x4a5568 : 0x2f3645, DESK_ON ? 0x262d38 : 0x1d2230)
  grid.name = 'World ENU meter grid'
  scene.add(grid)
  // In the editor the grid is part of the floor (drawFloor).
  grid.visible = DESK_ON ? floorOn : groundGrid?.visible ?? true
  groundGrid = grid

  const axes = new THREE.AxesHelper(1.5)
  axes.name = 'World axes'
  axes.position.set(0, 0.02, 0)
  // The editor and the phone's view have a compass for the direction (A19).
  axes.visible = !ROOM_VIEW_ON && !DESK_ON
  grid.add(axes)

  worldGroup = new THREE.Group()
  worldGroup.name = 'World scan roots'
  scene.add(worldGroup)

  if (transformControls) {
    scene.add(transformControls.getHelper())
    transformControls.detach()
  }
  // The scans a pivot proxy and an unsaved-move record were holding belong to the scene that was just replaced.
  stitch?.reset()
  moveMode?.sync()

  editor.setScene(scene)
  setAddToolActive(false)
  setPlan(false)
}

// ─── Render loop ─────────────────────────────────────────────────────────────

function hintSeen(key: string): boolean {
  try { return localStorage.getItem(key) === '1' } catch { return true }
}
function markHintSeen(key: string): void {
  try { localStorage.setItem(key, '1') } catch { /* private mode: the hint shows again next time */ }
}

function startRenderLoop(): void {
  // The person's own hand on the view ends a turn that was under way.
  controls.addEventListener('end', () => { void refreshRoomDetail() })
  controls.addEventListener('start', () => {
    glide.stop()
    framed = null
    endHint()
  })
  const viewport = document.getElementById('viewport')!
  function tick(now: number) {
    requestAnimationFrame(tick)
    // The modal owns its own canvas. Keep the last editor frame under its
    // backdrop instead of drawing the entire Place and its labels twice.
    if (closeWalk) return
    if (scenePreview) {
      scenePreview.draw()
      return
    }
    glide.frame(now)
    if (viewSlide.frame(now)) aimLens(renderer.domElement.clientWidth, renderer.domElement.clientHeight)
    controls.update()
    if (scene) {
      fitPanel.frame(planOn, camera)
      spaceViews.tick(camera.position)
      updatePointCloudLOD()
      mapPlane.frame()
      // A street map has a scale of its own: the grid over it would only hide it.
      if (DESK_ON && groundGrid) groundGrid.visible = floorOn && !mapPlane.drawing()
      // Plan's walls stay on a scan that is being moved or lined up.
      if (planOn) planView.frame()
      assistantFigure?.draw(scene, now)
      try { renderer.render(scene, camera) } finally { assistantFigure?.after() }
      // Sample layout together, before writing any label positions. The scale
      // bar otherwise forces layout again while choosing a measurement.
      const width = viewport.clientWidth, height = viewport.clientHeight
      sceneAuthoring.frame(camera)
      updateLabels(width, height)
      measure.updateLabel(camera)
      updateWorldHud(width)
    }
  }
  tick(performance.now())
}

/** The short turn to a room (./camera-glide.ts). */
const glide = createCameraGlide({
  position: () => camera.position,
  target: () => controls.target,
  reducedMotion: lessMotion,
})
/** The picture slides to the middle of the free space with that turn, when a panel opens or closes. */
const viewSlide = createViewSlide(lessMotion)

function lessMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function updatePointCloudLOD(): void {
  for (const scan of loadedScans.values()) {
    for (const points of scan.points) {
      const positionAttr = points.geometry.getAttribute('position')
      if (!positionAttr) continue

      if (!points.visible) continue
      if (!points.geometry.boundingBox) points.geometry.computeBoundingBox()
      const center = new THREE.Vector3()
      points.geometry.boundingBox?.getCenter(center)
      points.localToWorld(center)

      // As far as it looks: Plan's long lens stands farther off for the same picture.
      const distance = camera.position.distanceTo(center) * tall(camera.fov) / tall(VIEWER_FOV_DEG)
      const total = positionAttr.count
      if (distance > 35) {
        points.geometry.setDrawRange(0, Math.floor(total * 0.18))
      } else if (distance > 16) {
        points.geometry.setDrawRange(0, Math.floor(total * 0.5))
      } else {
        points.geometry.setDrawRange(0, total)
      }
    }
  }
}

/** Breathing room between an edge-pinned chip and the canvas edge. */
const LABEL_EDGE_PAD = 4
/**
 * How close to an edge an anchor has to be before its chip pins to that edge.
 * Half the widest chip the semantic overlay can produce, plus the pad: chips are
 * `<label> <confidence>%` at 10px/600 and `white-space: nowrap`, and the longest
 * label in CATEGORY_COLORS ("bookcase 100%") measures about 92 px.
 */
const LABEL_EDGE_ZONE = 50
/**
 * Floor for a chip's anchor, so one near the top of the canvas is not cut by it.
 * A chip is a single nowrap line — 20 px — lifted 6 px clear of its anchor.
 */
const LABEL_MIN_TOP = 20 + 6 + LABEL_EDGE_PAD
/**
 * Chip geometry, computed rather than measured — see the note in updateLabels
 * about why this loop never reads layout. A chip is `padding: 3px 8px` plus a
 * 1px border on a single 10px/600 line, so 20 px tall and 18 px of horizontal
 * chrome; the label text itself averages 5.7 px per glyph at that size, which
 * is the figure "bookcase 100%" ≈ 92 px in LABEL_EDGE_ZONE is derived from.
 */
const LABEL_CHIP_HEIGHT = 20
const LABEL_CHIP_CHROME = 18
const LABEL_CHAR_ADVANCE = 5.7
/** Chips closer than this on both axes read as one smeared blob. */
const LABEL_CHIP_GAP = 3
/**
 * The phone's 3D view draws the design's chips (public/styles/app.css, `.room-view-body .label3d`): 17 px semibold in a
 * pill with 6 px by 14 px of padding and a 1 px border, so 36 px tall, 30 px of chrome and about 9.6 px a glyph, beside
 * a 14 px dot (./room-marks.ts). Home in 3D's room plates are the same pill, centred on the room.
 */
const ROOM_CHIP_HEIGHT = 36
const ROOM_CHIP_CHROME = 30
const ROOM_CHAR_ADVANCE = 9.6

/** The editor's marks are the same at its own size (14/20 semibold, 5 px by 12 px of padding). Its room plates are 15/20. */
const DESK_CHIP_HEIGHT = 32
const DESK_CHIP_CHROME = 26
const DESK_CHAR_ADVANCE = 8
/** A mark this near the mouse says its name. */
const DESK_HOVER_PX = 14

interface ScreenBox { left: number, right: number, top: number, bottom: number }

interface LabelPlacement {
  label: Label3D
  x: number
  y: number
  pin: '' | 'left' | 'right'
  depthCm: number
  left: number
  right: number
  top: number
  bottom: number
}

/** Estimated on-screen width of a chip, from its text alone. No layout read. */
function estimateChipWidth(text: string): number {
  if (ROOM_VIEW_ON) return Math.round(text.length * ROOM_CHAR_ADVANCE) + ROOM_CHIP_CHROME
  if (DESK_ON) return Math.round(text.length * DESK_CHAR_ADVANCE) + DESK_CHIP_CHROME
  return Math.round(text.length * LABEL_CHAR_ADVANCE) + LABEL_CHIP_CHROME
}

function updateLabels(width: number, height: number): void {
  if (sightingSource && !sightingSource.valid()) sightingSource = undefined
  const projected = new THREE.Vector3()
  const worldPosition = new THREE.Vector3()
  if (DESK_ON) {
    if (marksStale) decorateRoomChips()
    drawPickedShape()
  }

  // ── Pass 1: project, cull, and collect candidates ──────────────────────────
  const candidates: LabelPlacement[] = []
  const roomSpots: RoomSpot[] = []
  for (const label of labels) {
    // The phone's 3D view marks its things and nothing else. The editor marks the things of the room it is in.
    const thing = DESK_ON ? markedThing(label) : undefined
    if (!isLabelVisible(label) || (ROOM_VIEW_ON && !label.room) || (thing && !thingMarked(thing))) {
      label.el.classList.add('is-hidden')
      continue
    }

    const position = label.object ? label.object.getWorldPosition(worldPosition) : label.position
    projected.copy(position).project(camera)

    if (projected.z > 1) {
      label.el.classList.add('is-hidden')
      continue
    }

    const x = (projected.x * 0.5 + 0.5) * width
    const y = (-projected.y * 0.5 + 0.5) * height
    // Cull on the ANCHOR, not on a slack box around it. The old +/-80 px margin
    // let objects that are off-camera label the frame anyway: in a world of three
    // adjacent rooms, the two rooms either side of the framed one threw their
    // chips at the canvas edge, where `translate(-50%)` sliced each one into a
    // fragment — on a 360 px viewport "lamp 94%" arrived as "%". An object that
    // is not on screen has no business naming anything on screen.
    if (x < 0 || x > width || y < 0 || y > height) {
      label.el.classList.add('is-hidden')
      continue
    }

    if (ROOM_VIEW_ON || (DESK_ON && label.room)) {
      roomSpots.push({ label, x, y })
      continue
    }

    // Keep the chip whole without ever measuring it. A chip is centred on its
    // anchor by `translate(-50%)`, so an anchor close to the edge hangs half a
    // box outside the canvas and gets sliced — that is how "lamp 94%" arrived as
    // "%" at 360 px. Rather than read the box and clamp it, hand the alignment
    // to CSS: inside the edge zone the chip pins to the edge and aligns away
    // from it, and the browser applies its own width.
    //
    // Not measuring is the point, not an optimisation. updateLabels runs every
    // frame, so any offsetWidth read here forces a synchronous layout mid-frame
    // — and a layout forced during the web font's swap window bakes a slightly
    // different text shaping, which is enough to move every chip by a third of a
    // pixel. Two captures of the same world then disagree depending only on how
    // fast the page loaded. The hot path stays writes-only.
    const pin: '' | 'left' | 'right' =
      x < LABEL_EDGE_ZONE ? 'left' : x > width - LABEL_EDGE_ZONE ? 'right' : ''
    const anchorX = pin === 'left' ? LABEL_EDGE_PAD : pin === 'right' ? width - LABEL_EDGE_PAD : x
    const anchorY = Math.max(LABEL_MIN_TOP, y)
    const chipW = estimateChipWidth(label.text)
    const left = pin === 'left' ? anchorX : pin === 'right' ? anchorX - chipW : anchorX - chipW / 2

    candidates.push({
      label, pin,
      x: anchorX,
      y: anchorY,
      // Nearer labels win. Ranked on metric distance rather than `projected.z`,
      // which is so non-linear near the far plane that every label in the world
      // rounds to the same value.
      depthCm: Math.round(camera.position.distanceTo(position) * 100),
      left,
      right: left + chipW,
      // The chip sits above its anchor: translate(-100%) then -6px.
      top: anchorY - LABEL_CHIP_HEIGHT - 6,
      bottom: anchorY - 6,
    })
  }

  if (ROOM_VIEW_ON) {
    // Home in 3D's room plates are placed first and a mark that would cover one gives way (A24).
    drawRoomMarks(roomSpots, placeHomeLabels(width, height), width, height)
    return
  }

  // ── Pass 2: nearest-wins de-collision ──────────────────────────────────────
  // Chips are opaque, so two that overlap do not produce two readable labels —
  // they produce one label and a fragment. That is where "table 76%" reached a
  // committed screenshot as "le 76%" and "bed 94%" as "d 94%": the nearer chip
  // painted over the first half of the farther one and left a word that is not
  // a word. Hiding the loser is strictly better than showing a lie; the object
  // is still in the manifest, still selectable, and its chip returns as soon as
  // the camera moves. Sorted nearest-first so the chip the reader is looking at
  // is the one that survives, and the order is a total order on an integer, so
  // two captures of the same camera resolve identically.
  candidates.sort((a, b) => a.depthCm - b.depthCm || (a.label.text < b.label.text ? -1 : 1))
  // The rooms' names are placed first, and a mark or a chip that would cover one gives way.
  const placed: ScreenBox[] = placeHomeLabels(width, height)
  if (DESK_ON) drawRoomMarks(roomSpots, [...placed], width, height)
  for (const c of candidates) {
    const collides = placed.some(p =>
      c.left < p.right + LABEL_CHIP_GAP && c.right + LABEL_CHIP_GAP > p.left
      && c.top < p.bottom + LABEL_CHIP_GAP && c.bottom + LABEL_CHIP_GAP > p.top)
    if (collides) {
      c.label.el.classList.add('is-hidden')
      continue
    }
    placed.push(c)
    const el = c.label.el
    el.classList.remove('is-hidden')
    el.dataset['pin'] = c.pin
    el.style.setProperty('--label-x', `${c.x}px`)
    el.style.setProperty('--label-y', `${c.y}px`)
    el.style.setProperty('--label-z', String(Math.max(1, 1_000_000 - c.depthCm)))
  }
}

interface RoomSpot { label: Label3D, x: number, y: number }

/** The count bubbles drawn, by the things each stands for. */
const roomBubbles = new Map<string, { el: HTMLElement, labels: Label3D[] }>()

/** The phone's 3D view: each thing's name, dot or bubble where ./room-marks.ts puts it. Writes only, as updateLabels. */
function drawRoomMarks(spots: RoomSpot[], plates: ScreenBox[], width: number, height: number): void {
  const namesOff = document.body.classList.contains('room-view-no-names')
  const byKey = new Map<string, Label3D>()
  // In the editor the picked thing has its name first, and so does the one under the mouse.
  const picked = DESK_ON ? selectedTransformTarget : null
  let pointed: Label3D | null = null
  if (DESK_ON && deskMouse) {
    let nearest = Infinity
    for (const spot of spots) {
      const distance = Math.hypot(spot.x - deskMouse.x, spot.y - deskMouse.y)
      if (distance <= DESK_HOVER_PX && distance < nearest) {
        pointed = spot.label
        nearest = distance
      }
    }
  }
  const order = (label: Label3D): number => (picked !== null && markedThing(label) === picked ? -3
    : sightingSource && markedThing(label) === sightingSource.node ? -2 : label === pointed ? -1 : label.room!.rank)
  const things: RoomMarkThing[] = spots
    .sort((a, b) => order(a.label) - order(b.label))
    .map(({ label, x, y }) => {
      const { key, named } = label.room!
      byKey.set(key, label)
      if (DESK_ON) label.el.classList.toggle('is-picked', markedThing(label) === picked)
      if (DESK_ON) label.el.classList.toggle('is-evidence-source', !!sightingSource && markedThing(label) === sightingSource.node)
      return { key, x, y, nameWidth: order(label) < 0 || (named && !namesOff) ? estimateChipWidth(label.el.textContent ?? '') : null }
    })
  const { dots, bubbles } = placeRoomMarks(things, { width, height, top: LABEL_MIN_TOP, nameHeight: DESK_ON ? DESK_CHIP_HEIGHT : ROOM_CHIP_HEIGHT, avoid: plates })
  for (const dot of dots) {
    const label = byKey.get(dot.key)!
    byKey.delete(dot.key)
    label.el.classList.remove('is-hidden')
    label.el.classList.toggle('label3d-dot', dot.side === null)
    if (dot.side) label.el.dataset['side'] = dot.side
    label.el.style.setProperty('--slide', `${dot.slide.toFixed(1)}px`)
    label.el.style.setProperty('--label-x', `${dot.x.toFixed(1)}px`)
    label.el.style.setProperty('--label-y', `${dot.y.toFixed(1)}px`)
  }
  // The rest are in a bubble, or under one of Home in 3D's plates.
  for (const label of byKey.values()) label.el.classList.add('is-hidden')

  const all = new Map(things.map((thing, index) => [thing.key, spots[index]!.label]))
  const drawn = new Set<string>()
  for (const bubble of bubbles) {
    const key = bubble.keys.join('|')
    drawn.add(key)
    let mark = roomBubbles.get(key)
    if (!mark) {
      const el = document.createElement('div')
      el.className = 'room-view-bubble'
      el.setAttribute('role', 'button')
      el.setAttribute('aria-label', thingsHere(bubble.keys.length))
      el.textContent = String(bubble.keys.length)
      const held = { el, labels: bubble.keys.map((one) => all.get(one)!) }
      el.addEventListener('click', () => openRoomBubble(held.labels))
      labelContainer.appendChild(el)
      mark = held
      roomBubbles.set(key, mark)
    }
    mark.el.style.setProperty('--label-x', `${bubble.x.toFixed(1)}px`)
    mark.el.style.setProperty('--label-y', `${bubble.y.toFixed(1)}px`)
  }
  for (const [key, mark] of roomBubbles) {
    if (drawn.has(key)) continue
    mark.el.remove()
    roomBubbles.delete(key)
  }
}

function isLabelVisible(label: Label3D): boolean {
  if (spaceViews.active || !globalLayerVisible.labels) return false
  // A hidden object's chip goes with it. This reads the patch state, not the node's `visible`, so it does not latch the
  // way gating a chip on its own object would (see Label3D.visibilityGate).
  if (label.object && (hiddenByPatch(label.object) || splatReview?.excludes(label.object))) return false
  // The Views-panel text filter. Applied here rather than at label creation so
  // typing re-filters the existing scene instead of forcing a world reload.
  if (!matchesFind(label)) return false
  // An overlay chip follows its own overlay's checkbox, which lives on the
  // group above the marker rather than on the marker itself.
  if (label.visibilityGate && !objectRenderable(label.visibilityGate)) return false
  if (!label.scanId) return true
  const loaded = loadedScans.get(label.scanId)
  return loaded ? scanRendered(loaded) : true
}

// ─── World loading ───────────────────────────────────────────────────────────

async function loadWorldProject(): Promise<void> {
  scenePreview?.close()
  hideAssistantFigure()
  const gen = ++worldGen
  // Share's sheets and its Ask an AI page are about the Place they were opened on. A switch to another one closes them
  // now. A read that brings another world closes them below. The Place read again (a scan deleted on another device,
  // Try again) keeps the Ask page open, with what was typed on it and the key it has just made. Share's own sheets read
  // the Place's scans once when they open, so they close: Send to Memory and Download would offer a scan that is gone.
  if (placeRead !== activeProjectId || !document.getElementById('ask-page')) closeShare()
  editorCompanion?.close()
  refreshCompanion()
  placeExport?.reset()
  worldLoadFailed = false
  // The place is named once it is known: a place switched to, or one read again. The first one's name comes with its record.
  if (DESK_ON) {
    opening.start(placeRead !== null || currentProject ? homePanelHost.placeName() : null)
    // The strip of the rooms that didn't open was the last load's. It sits over the view, so it goes with that load.
    drawRoomsStrip()
  } else showLoading(true, 'Loading world...')
  roomView?.loading(true)
  scanToPickAgain = selectedScanId ?? scanToPickAgain
  initWorldScene()

  try {
    if (followsNewestScan && !world?.scans.length) await chooseStartWorld()
    else if (activeProjectId === 'proj-default' && !unassignedWorldSlug) unassignedWorldSlug = await newestUnassignedWorld()
    // The iOS Keychain and Portal can finish signing in after module evaluation.
    // Pin this read's account before the request, never a later account's token.
    if (isNativeShell()) await shellSessionReady()
    if (gen !== worldGen) return
    const writeScope = { current: capturePlaceRequest(), owner: primeDestination() }
    const [loadedWorld, locations, projects] = await Promise.all([
      fetchJson<WorldProject>(activeWorldUrl()),
      fetchJson<ProjectLocationEntry[]>('/project-locations').catch(() => null),
      fetchJson<Project[]>('/projects').catch(() => []),
    ])
    if (gen !== worldGen) return
    projectLocations = locations ?? []
    placesListed = locations !== null
    knownProjects = projects
    closeWalk?.()
    const scopedWorld = scopeWorldToActiveProject(loadedWorld)
    if (world?.shareSlug !== scopedWorld.shareSlug) closeShare()
    world = scopedWorld
    // Every scan loads with this world's patches (applyStoredPatches), or with a newer world's taken since.
    editBases.loaded(scopedWorld)
    sceneAuthoring.loaded(scopedWorld)
    // The share route's answer says it better (loadShareLinks), so a place read again keeps what that said.
    if (mayIn !== scopedWorld.shareSlug) {
      mayIn = scopedWorld.shareSlug
      setMay(mayFromLink(loadedWorld.members ?? [], accessToken))
    }
    currentProject = projects.find(project => project.projectId === activeProjectId) ?? null
    placeWriteScope = writeScope
    placeRead = activeProjectId
    companionLoaded = gen
    refreshCompanion()
    if (roomView) {
      roomArea = findRoomArea()
      roomView.named()
    }
    // A save or a move heard while this read was on its way, which it may predate.
    readEventsHeardWhileLoading()
    refreshExpectedAnchorPins()
    nameThePage(scopedWorld.name)
    if (DESK_ON) {
      opening.rooms(homePanelHost.placeName(), openingRooms())
      // Limit even the first arriving model to the active floor. An empty or failed
      // Place never reaches deskReady but its room list must still work.
      panelNow = null
      deskFloor = initialFloor(null)
      panelNow = null
    }
    if (scopedWorld.scans.length === 0) showNoScans()
    else document.getElementById('viewer-placeholder')!.classList.add('is-hidden')

    buildScanList(scopedWorld.scans)
    stitch?.refresh()
    renderWorldPanel()
    if (PLACE_COMPOSER_ENABLED) renderPlacesPanel()
    renderProjectHierarchyEditor()
    renderPlaceMenu()
    void readThingPhotos()
    // A place switched to from inside a room opens whole, and the room's Scans is no list of the whole place.
    if (DESK_ON && !panelTabs(homePicked).includes(panelTab)) switchSidebarTab(panelTab, false)
    else refreshPanel()
    void geoMap.updatePins(projectLocations, activeProjectId)
    void loadShareLinks()
    // The external splats this Place keeps, listed to be shown on request (./place-splat-layers.ts).
    for (const kept of placeSplatLayers(scopedWorld.editPatches)) keptSplatRows.set(kept.targetId, { kept, loading: false, message: null })
    renderSplatList()

    const asked = requestedScanId !== null && scopedWorld.scans.some(scan => scan.scanId === requestedScanId)
    if (asked) {
      scanToPickAgain = requestedScanId
      requestedScanId = null
    }
    // A reload keeps the picked scan, unless it is the one that went. One picked while it was under way wins. The scan
    // the editor picked itself as the place opened stays nobody's pick (openingScanId).
    const pick = selectedScanId ?? scanToPickAgain
    if (pick) selectScan(pick, false, pick === openingScanId)
    // ?scan=…&edit=1 (the scanner's "Edit", src/ui/server-library.ts): open that scan's page, once.
    if (asked && query.has('frame')) {
      // A headset's photo with its tags (./frame-tags.ts).
      switchSidebarTab('photos')
    } else if (asked && query.get('edit') === '1') pickPage('scan')
    const walkLayer=query.get('walk')
    if (DESK_ON && asked && pick && (walkLayer==='photo'||walkLayer==='plan'||walkLayer==='points'||walkLayer==='splat'||walkLayer==='room')) {
      void reviewWalk(pick,walkLayer)
    }
    scanToPickAgain = null

    // showNoScans, above, has said so in the view, the list of scans and the phone's 3D view.
    if (scopedWorld.scans.length === 0) return

    // The editor opens once each room has something drawn or has failed. The full files go on coming after
    // (docs/factory/31-editor-opening/0001). The phone's pages wait for every full file, as they did.
    const results = DESK_ON
      ? await Promise.all(scopedWorld.scans.map((scan) => firstDrawn(scan)))
      : (await Promise.allSettled(scopedWorld.scans.map(scan => enqueueScanLoad(scan, scene!)))).map((result) => result.status === 'fulfilled')
    if (gen !== worldGen) return
    const loadedCount = results.filter(Boolean).length
    if (loadedCount > 0 && worldGroup) {
      // Scans are laid out at their real ENU offsets, which run to hundreds of
      // metres apart, so framing the union of them left every room a few pixels
      // wide — the first frame of the editor was a black screen with a grid.
      // Frame one scan instead, the most recently captured one, because the room
      // the user just walked is the one they opened this for. The union fit stays
      // as the fallback for when no single scan resolves.
      const newest = scopedWorld.scans
        .filter(scan => loadedScans.get(scan.scanId)?.loaded)
        .sort((a, b) => (Date.parse(b.capturedAt ?? '') || 0) - (Date.parse(a.capturedAt ?? '') || 0))[0]
      // The scan the address named, or the one whose page a reload kept open: deskReady shows its floor and frames it.
      const kept = asked || picked === 'scan' ? selectedScanId : null
      // The opening goes before the camera moves: the view is framed clear of the dock as the open page has it, with the
      // hint or the strip of rooms that didn't open in it (viewCover).
      if (DESK_ON) {
        opening.end()
        drawRoomsStrip()
      }
      // A scan or a thing picked while the scans were loading stays picked: the job buttons run on it.
      const pickedMeanwhile = Boolean(selectedScanId || selectedTransformTarget)
      if (pickedMeanwhile) keepSelection(newest?.scanId)
      else if (newest) selectScan(newest.scanId, true, true)
      else fitCamera(worldGroup)
      roomReady()
      deskReady(kept, asked || pickedMeanwhile)
      lineUpReady()
    } else if (DESK_ON && opening.out().length > 0) {
      // None came: what happened, Try again for all of them and what each room's file got back. Scans still being built
      // aren't counted. When they are all there is, the words below say so.
      const out = opening.out()
      endHint(false)
      showPlaceholder(roomDidntOpen(homePanelHost.placeName()), noneArrived(out.length),
        { label: 'Try again', icon: 'refresh', run: () => void loadWorldProject() },
        { failed: true, details: out.map(({ room, why }) => [room.name, why] as const) })
    } else {
      endHint(false)
      showPlaceholder('Nothing could be drawn', 'Open Scans to see what each scan is waiting for, or which one failed.', { label: 'Try again', icon: 'refresh', run: () => void loadWorldProject() })
      roomView?.failed('Nothing could be drawn. Each scan of the room failed to load.')
    }

  } catch (error) {
    if (gen !== worldGen) return
    console.error('[viewer] World load error:', error)
    const { status } = error as { status?: number }
    // A login in front of the server answers at once, so the words wait a moment for it, and change if it is slower. They
    // don't wait for a silent server: until then the page counts as opening, with no Account menu to choose another one in.
    const asks = loginAsks(status ?? 0)
    const soon = await Promise.race([asks, delay(LOGIN_ANSWER_MS)])
    if (gen === worldGen) showWorldLoadFailure(status, gen, soon === true)
    if (soon === undefined) void asks.then((late) => { if (late && gen === worldGen) showWorldLoadFailure(status, gen, true) })
  } finally {
    if (gen === worldGen) {
      if (DESK_ON) {
        opening.end()
        drawRoomsStrip()
      } else showLoading(false)
    }
  }
}

/** The rooms of the place that have scans, as Home lists them, each with its scans: what the view counts in as it opens. */
function openingRooms(): OpeningRoom[] {
  const rooms = homeRooms()
  const ids = new Set(rooms.map((room) => room.id))
  return rooms
    .map((room) => ({
      id: room.id,
      name: room.name ?? HOME_COPY.noRoom,
      scanIds: (world?.scans ?? []).filter((scan) => homeRoomOf(scan, ids) === room.id).map((scan) => scan.scanId),
    }))
    .filter((room) => room.scanIds.length > 0)
}

/**
 * Loads a scan and settles once something of it is drawn, its preview or else its full file, with true. The full file goes on
 * loading after it. False when nothing of it could be drawn. The opening hears of each (./place-opening.ts).
 */
function firstDrawn(scan: ScanManifest): Promise<boolean> {
  return new Promise((resolve) => {
    let drawn = false
    enqueueScanLoad(scan, scene!, () => {
      drawn = true
      opening.scanIn(scan.scanId)
      resolve(true)
    }).then(() => resolve(drawn), () => {
      // A scan whose preview is drawn stays in the view, whatever its full file got back.
      if (!drawn) {
        const error = loadedScans.get(scan.scanId)?.error ?? ''
        // A scan still being built has no file yet: its row says so and Try again would get the same answer
        // (loadScanIntoWorld's missingGeometry).
        if (scan.status === 'processing' || isMissingFile(error)) opening.scanNone(scan.scanId)
        else opening.scanOut(scan.scanId, openFailureWhy(error))
      }
      resolve(drawn)
    })
  })
}

/** A scan that came after the place opened was drawn: its room, as Home lists it, is in. */
function joinOpening(scanId: string): void {
  const room = openingRooms().find((one) => one.scanIds.includes(scanId))
  if (room) opening.joined(scanId, room)
}

/** A room came in, failed or is asked for again: its row, the strip over the tools and what search can say. */
function openingChanged(): void {
  refreshPanel()
  drawRoomsStrip()
  findBox?.refresh()
}

/** Over the tools once the place is open: the rooms that didn't open while others did. None at all is the view's to say. */
function drawRoomsStrip(): void {
  const strip = document.getElementById('strip-rooms')
  if (!strip) return
  const out = DESK_ON && !opening.opening ? opening.out() : []
  strip.hidden = out.length === 0 || out.length >= opening.all().length
  if (!strip.hidden) setText('strip-rooms-say', roomsDidntOpen(out.map(({ room }) => room.name)))
}

/** The strip's Try again: those rooms are loaded again and no other. The view stays where it is. */
function openRoomsAgain(): void {
  const scanIds = new Set(opening.out().flatMap(({ room }) => room.scanIds))
  const scans = (world?.scans ?? []).filter((scan) => scanIds.has(scan.scanId))
  opening.again([...scanIds])
  for (const scan of scans) {
    void firstDrawn(scan).then((drawn) => {
      if (drawn) drawHomeLabels()
    })
  }
}
document.getElementById('strip-rooms-again')?.addEventListener('click', openRoomsAgain)

/** Where the placeholder's buttons go, below its words. */
function placeholderActions(placeholder: HTMLElement): HTMLElement {
  const box = placeholder.querySelector<HTMLElement>('.ed-placeholder-in') ?? placeholder
  let actions = box.querySelector<HTMLElement>('.placeholder-actions')
  if (!actions) {
    actions = document.createElement('div')
    actions.className = 'placeholder-actions'
    box.append(actions)
  }
  return actions
}

/**
 * The middle of an empty view: what is wrong or missing, and the one thing to do about it. A place that didn't open is a box
 * with an alert (`failed`). `details` lists what each room's file got back under its Details.
 */
function showPlaceholder(
  text: string, hint: string, action?: { label: string; icon?: IconName; run: () => void },
  more: { failed?: boolean; details?: ReadonlyArray<readonly [string, string]> } = {},
): void {
  const placeholder = document.getElementById('viewer-placeholder')
  if (!placeholder) return
  placeholder.classList.remove('is-hidden')
  placeholder.classList.toggle('is-failed', more.failed === true)
  placeholder.setAttribute('role', more.failed ? 'alert' : 'status')
  setText('viewer-placeholder-text', text)
  setText('viewer-placeholder-hint', hint)
  placeholder.querySelector('.placeholder-actions')?.remove()
  placeholder.querySelector('.placeholder-detail')?.remove()
  if (!action) return
  const actions = placeholderActions(placeholder)
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'placeholder-action ed-btn is-fill'
  button.innerHTML = `${action.icon ? icon(action.icon) : ''}<span></span>`
  button.querySelector('span')!.textContent = action.label
  button.addEventListener('click', action.run)
  actions.append(button)
  if (!more.details?.length) return
  const list = document.createElement('ul')
  list.className = 'placeholder-detail'
  list.id = 'placeholder-detail'
  list.hidden = true
  for (const [name, why] of more.details) {
    const entry = document.createElement('li')
    const named = document.createElement('b')
    named.textContent = name
    entry.append(named, `: ${why}`)
    list.append(entry)
  }
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'placeholder-action ed-btn is-quiet'
  toggle.setAttribute('aria-expanded', 'false')
  toggle.setAttribute('aria-controls', list.id)
  toggle.append('Details', iconEl(document, 'chevron-down', 16))
  toggle.addEventListener('click', () => {
    list.hidden = !list.hidden
    toggle.setAttribute('aria-expanded', String(!list.hidden))
  })
  actions.append(toggle)
  placeholderActions(placeholder).after(list)
}

/** What an empty place says under "No scans here yet": how to fill it, to somebody who may, and what comes, to the rest. */
function noScansHint(): string {
  return canEdit() ? 'Scan a room with your phone or headset, and it appears here.' : 'Scans made of this place appear here.'
}

/**
 * A place with no scans says so, in the view, the list of scans and the phone's 3D view. Somebody who may change it has Scan
 * this Place under that. There is nothing to look around in, so how to is not said (endHint).
 */
function showNoScans(): void {
  endHint(false)
  if (canEdit()) showPlaceholder('No scans here yet', noScansHint(), { label: 'Scan this Place', icon: 'camera', run: openScanner })
  else showPlaceholder('No scans here yet', noScansHint())
  setText('scan-list-empty', `No scans here yet. ${noScansHint()}`)
  roomView?.failed(`No scans here yet. ${noScansHint()}`)
}

/**
 * The server's places for the menu, read again after a place that didn't open: the load reads them with its record.
 * A record that didn't come takes them with it. A read that fails keeps what the menu listed before, so a server that
 * stopped answering during a switch leaves the places it listed.
 */
async function listPlacesAfter(gen: number): Promise<void> {
  const [locations, projects] = await Promise.all([
    fetchJson<ProjectLocationEntry[]>('/project-locations').catch(() => null),
    fetchJson<Project[]>('/projects').catch(() => null),
  ])
  if (gen !== worldGen) return
  if (locations !== null) {
    projectLocations = locations
    placesListed = true
  } else if (projectLocations.length === 0) placesListed = false
  if (projects !== null) knownProjects = projects
  renderPlaceMenu()
}

/** The scanner, on the Place that is open here. */
function scannerHref(): string {
  return activeProjectId ? `/?project=${encodeURIComponent(activeProjectId)}` : '/'
}

function openScanner(): void {
  leavePage(() => location.assign(scannerHref()))
}

/** True while no Place is open because the one asked for could not be read: the left panel then lists nothing. */
let worldLoadFailed = false
const SIGN_IN_TO_OPEN = 'Sign in to open this Place'
/** How long the words for a Place that did not load wait to hear whether a login asks for a sign-in. */
const LOGIN_ANSWER_MS = 1000

/**
 * A Place that did not load says why in plain words, never the server's raw answer. `signInAsked` is that a login in front
 * of the server, not the server, asks for a sign-in (loginAsks).
 */
function showWorldLoadFailure(status: number | undefined, gen: number, signInAsked: boolean): void {
  // The view says why it is empty, so how to look around is not said (endHint).
  endHint(false)
  // A place switched to whose record didn't come is not open either: `world` still holds the one left, which the panel
  // and search no longer show (placeIsRead). The menu lists the server's places, so another can be picked.
  if (!placeIsRead()) {
    setText('toolbar-project-name', 'No Place open')
    worldLoadFailed = true
    homePanel?.refresh()
    findBox?.refresh()
    void listPlacesAfter(gen)
  }
  if (signInAsked) {
    const why = serverProblemText({ kind: 'sign-in' }, roomServerName())
    const signIn = (): void => signInToServer()
    roomView?.failed(why, signIn)
    return showPlaceholder(SIGN_IN_TO_OPEN, why, { label: SERVER_PROBLEM_COPY.signIn, run: signIn })
  }
  // An app with no Scan server asked its own files, so there is nothing to try again.
  if (isNativeShell() && !apiBase()) {
    roomView?.failed(`${NO_SERVER_COPY.title}. ${NO_SERVER_COPY.body}`)
    showPlaceholder(NO_SERVER_COPY.title, NO_SERVER_COPY.body, { label: NO_SERVER_COPY.set, run: changeServer })
    return offerRoomFile()
  }
  if (roomView) {
    roomView.failed(status === 401 ? 'This server only shows it to people who are signed in.' : status === 403 ? 'This link cannot open this Place.' : status === 404 ? 'This Place is not on this server.' : status ? `The server answered ${status}.` : 'The Scan server did not answer.')
  }
  const retry = { label: 'Try again', icon: 'refresh' as const, run: () => void loadWorldProject() }
  if (status === 401 || status === 403) {
    showPlaceholder(
      status === 401 ? SIGN_IN_TO_OPEN : 'This link cannot open this Place',
      status === 401 ? 'This server only shows it to people who are signed in.' : 'Ask for a new share link, or sign in.',
    )
    void offerSignIn(gen)
  } else if (status === 404) showPlaceholder('This Place is not on this server', 'Check the link, or choose another Place.')
  else if (status) showPlaceholder('This Place could not be loaded', `The server answered ${status}.`, retry)
  else showPlaceholder('The Scan server did not answer', 'Check that it is running and that this device can reach it.', retry)
}

/** The Places menu's Open a room file under the message too: it needs no server. */
function offerRoomFile(): void {
  const placeholder = document.getElementById('viewer-placeholder')
  if (!placeholder || !openRoomFile) return
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'placeholder-action ed-btn is-line'
  button.textContent = openRoomFile.textContent
  button.addEventListener('click', () => openRoomFile.click())
  const actions = placeholderActions(placeholder)
  actions.append(button)
  if (openProposal?.isConnected) {
    const review = openProposal.cloneNode(true) as HTMLAnchorElement
    review.removeAttribute('id')
    review.className = 'placeholder-action ed-btn is-line'
    actions.append(review)
  }
}

/** A Sign in button under the message, where the server has sign-in on. */
async function offerSignIn(gen: number): Promise<void> {
  const enabled = await fetch(apiUrl('/authenticate/status'), { credentials: apiCredentials() })
    .then((response) => response.ok ? response.json() as Promise<{ enabled?: boolean }> : null)
    .then((body) => body?.enabled === true, () => false)
  if (!enabled || gen !== worldGen) return
  const placeholder = document.getElementById('viewer-placeholder')
  if (!placeholder || placeholder.querySelector('.placeholder-action')) return
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'placeholder-action ed-btn is-fill'
  button.textContent = 'Sign in'
  button.addEventListener('click', goSignIn)
  placeholderActions(placeholder).append(button)
}

function scopeWorldToActiveProject(source: WorldProject, deletionRevision = scanDeletionRevision): WorldProject {
  const fallbackProjectId = source.projectId ?? projectLocations[0]?.projectId ?? 'proj-default'
  activeProjectId ??= fallbackProjectId
  const activeProject = projectLocations.find((project) => project.projectId === activeProjectId)
  let scans = source.projectId === activeProjectId
    ? source.scans
    : source.scans.filter((scan) => (scan.projectId ?? 'proj-default') === activeProjectId)
  if (deletionRevision !== scanDeletionRevision) {
    // Apply the save, conflict or undo receipt, but do not introduce scans from a
    // snapshot that predates a deletion. A fresh read can admit genuine additions.
    const current = new Map(world?.scans.map(scan => [scan.scanId, scan.filename]))
    scans = scans.filter(scan => current.get(scan.scanId) === scan.filename)
    scheduleWorldRefresh()
  }
  exportWhole = scans.length === source.scans.length
  const scanIds = new Set(scans.map(scan => scan.scanId))
  const thingObservations = source.thingObservations.filter(observation => scanIds.has(observation.scanId))
  const observedThingIds = new Set(thingObservations.map(observation => observation.thingId))
  const things = source.things.filter(thing =>
    observedThingIds.has(thing.thingId)
    || scanIds.has(thing.firstSeenScanId)
    || scanIds.has(thing.lastSeenScanId))
  return {
    ...source,
    projectId: activeProjectId,
    name: activeProject?.name ?? source.name,
    scans,
    things,
    thingObservations,
    comments: (source.comments ?? []).filter(comment => !comment.scanId || scanIds.has(comment.scanId)),
  }
}

/**
 * Changes not on the server: pending saves, moves not yet saved (a move whose save failed is one change), settings
 * (unsavedSettingCount) and what can't be read (unreadableCount).
 */
function unsavedChangeCount(): number {
  return unsavedChanges(editSaves, stitch?.unsaved().map((object) => object.uuid) ?? []) + unsavedSettingCount() + unreadableCount()
}

/** A thing's fields holding what can't be read: kept as typed and marked, but not sent, so not saved. */
function unreadableCount(): number {
  return detailsPanel.unreadable() + fieldsPanel.unreadable()
}

/** Settings not on the server: saves that didn't go through and a scan's words that wait for Use yours or Keep theirs. */
function unsavedSettingCount(): number {
  return unsavedSettings.size + scanQuestionCount()
}

/** A scan's words that wait for Use yours or Keep theirs. Its form stays through a reload of the Place. */
function scanQuestionCount(): number {
  return document.querySelectorAll('.scan-details-form [data-whose]:not([hidden])').length
}

/**
 * The toast for what a reload of the Place dropped, of the `unsaved` changes it found (the panel's line says them all).
 * A scan's open Use yours / Keep theirs question isn't counted: the reload keeps its form and Use yours still saves. With
 * a save on its way, which can still reach the server after the reload, the words say it may not have been saved.
 */
function sayDroppedOnReload(unsaved: number): void {
  const dropped = unsaved - scanQuestionCount()
  if (dropped > 0) say({ message: droppedOnReload(dropped, editSaves.inFlight), kind: 'err' })
}

/** The question a switch of places asks first, and the way back to scanning: it drops the edits that have not reached the server, a move not saved too. */
function leavesUnsaved(question = 'Switch Places anyway?'): boolean {
  // A field saves itself when it is left, so what is being typed is counted too (Back leaves no field first).
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const unsaved = unsavedChangeCount()
  return unsaved === 0 || window.confirm(`${unsaved} ${unsaved === 1 ? 'change is' : 'changes are'} not saved. ${question}`)
}

/** How long the way back to scanning waits for what is on its way to the server. What takes longer is asked about. */
const LEAVE_WAITS_MS = 3000

/** Whether a change, or the Undo of one, is on its way to the server. */
function changeOnItsWay(): boolean {
  return settingSaves > 0 || editSaves.inFlight || objectUndoBusy
}

/**
 * Whether the way back to scanning may leave the page (./shell-menu.ts). A switch of places stays in the page, so a save on
 * its way still arrives. Leaving the page cuts it off, so this waits for it first.
 */
async function leavesForScanner(): Promise<'leave' | 'answered' | 'stay'> {
  const until = Date.now() + LEAVE_WAITS_MS
  let saving: ToastHandle | null = null
  let edited = false
  for (;;) {
    // A field saves itself when it is left, also one that is typed in while this waits.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    edited ||= editSaves.inFlight
    if (!changeOnItsWay() || Date.now() >= until) break
    saving ??= say({ message: 'Saving…', stays: true })
    await delay(50)
  }
  saving?.dismiss()
  // An edit that lost to somebody else's is dropped, so nothing counts it as unsaved: the page would go before it is read.
  if (edited && !editSaves.inFlight && editSaveState === 'conflict') {
    const others = unsavedChangeCount() > 0 ? ' Other changes are not saved yet.' : ''
    return window.confirm(`Not saved. ${editConflictNote}${others} Go back to scanning anyway?`) ? 'answered' : 'stay'
  }
  if (unsavedChangeCount() > 0) return leavesUnsaved('Go back to scanning anyway?') ? 'answered' : 'stay'
  if (!changeOnItsWay()) return 'leave'
  return window.confirm('A change is still being saved and may be lost. Go back to scanning anyway?') ? 'answered' : 'stay'
}

function selectActiveProject(projectId: string): void {
  if (projectId === activeProjectId) {
    geoMap.close()
    return
  }
  if (!leavesUnsaved()) return
  placeHistory.visit(projectId)
  openPlace(projectId)
}

/** Shows a place, whole or on one of its rooms, with nothing else picked. The address and the history are the caller's. */
function openPlace(projectId: string, roomId: string | null = null): void {
  // Room ids, floor ids and checked scans all belong to a single place.
  scanChoice = 'all'
  tickedScans.clear()
  deskFloor = null
  activeProjectId = projectId
  requestedRoomId = roomId
  homePicked = null
  followsNewestScan = false
  selectedScanId = null
  scanToPickAgain = null
  selectedTransformTarget = null
  picked = null
  // A move was of something in this Place, not of what the next one selects by itself.
  letGoOfMove()
  moveMode?.exit()
  geoMap.close()
  // Each place opens the same way, whatever the last one had switched on or off: as outlines, with their names.
  if (DESK_ON) {
    shapesChosen = null
    depthChosen = false
    lookAsked = 'outlines'
    drawLook('outlines')
    drawFloor(true)
    for (const type of LAYER_ORDER) if (globalLayerVisible[type] !== layerStartsOn(type)) setLayerVisible(type, layerStartsOn(type))
    document.body.classList.remove('room-view-no-names')
    // The place picked is named at once. The panel waits for its record, so nothing of the place left stays listed.
    currentProject = knownProjects.find((project) => project.projectId === projectId) ?? null
    placeRead = null
    setText('toolbar-project-name', homePanelHost.placeName())
    findBox?.clear()
    findBox?.refresh()
    refreshPanel()
  }
  void loadWorldProject()
}

// Back and Forward go between the places and the rooms opened here. The unsaved changes question stands: Cancel keeps this one.
const placeHistory = createPlaceHistory({
  current: () => activeProjectId,
  currentRoom: () => homePicked,
  mayLeave: leavesUnsaved,
  open: openPlace,
  openRoom: (roomId) => goToRoom(roomId, false),
})

/** The places in the top bar's menu (./place-menu.ts). Picking one closes the menu; the open one's row does only that. */
function renderPlaceMenu(): void {
  const list = document.getElementById('place-menu-list')
  if (!list) return
  // The open place as its world names it: listed, ticked, when the list of places has no row for it.
  const open = world && activeProjectId && world.projectId === activeProjectId
    ? { projectId: activeProjectId, name: world.name, lat: null, lng: null, address: null, scanCount: world.scans.length }
    : null
  drawPlaceMenu(list, placeMenuView(placesListed ? projectLocations : null, knownProjects, activeProjectId, open), (projectId) => {
    closePlaceMenu()
    selectActiveProject(projectId)
  })
}

/** Closes the place menu and leaves the keyboard on its button, as Escape does. */
function closePlaceMenu(): void {
  const menu = document.getElementById('place-menu') as HTMLDetailsElement | null
  if (!menu?.open) return
  menu.open = false
  menu.querySelector('summary')?.focus()
}

function canUseProjectAsParent(candidateId: string, projectId: string): boolean {
  if (candidateId === projectId) return false
  const projectsById = new Map(knownProjects.map(project => [project.projectId, project]))
  const visited = new Set<string>()
  let cursor = candidateId
  while (cursor) {
    if (cursor === projectId || visited.has(cursor)) return false
    visited.add(cursor)
    cursor = projectsById.get(cursor)?.parentProjectId ?? ''
  }
  return true
}

function setHierarchySuggestions(id: string, values: string[]): void {
  const list = document.getElementById(id) as HTMLDataListElement | null
  if (!list) return
  list.replaceChildren(...values.map(value => new Option(value, value)))
}

function hierarchyContextFromAncestors(project: Project, kind: 'building' | 'floor'): string {
  const projectsById = new Map(knownProjects.map(candidate => [candidate.projectId, candidate]))
  const visited = new Set<string>([project.projectId])
  let cursor = project.parentProjectId ?? null
  while (cursor && !visited.has(cursor)) {
    const parent = projectsById.get(cursor)
    if (!parent) break
    if (parent.placeType === kind) return parent.name
    visited.add(cursor)
    cursor = parent.parentProjectId ?? null
  }
  return ''
}

function matchingParentProjectId(
  type: NonNullable<Project['placeType']>,
  buildingName: string,
  floorName: string,
): string | null {
  const match = (value: string, candidateType: NonNullable<Project['placeType']>) => knownProjects
    .filter(candidate => canUseProjectAsParent(candidate.projectId, currentProject?.projectId ?? ''))
    .filter(candidate => candidate.placeType === candidateType)
    .filter(candidate => normalizedHierarchyName(candidate.name) === normalizedHierarchyName(value))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null

  if (type === 'floor' && buildingName) return match(buildingName, 'building')?.projectId ?? null
  if (type === 'room' && floorName) {
    const floor = match(floorName, 'floor')
    if (!floor) return null
    if (!buildingName || normalizedHierarchyName(floor.buildingName ?? '') === normalizedHierarchyName(buildingName)) {
      return floor.projectId
    }
  }
  return null
}

function syncProjectHierarchyFields(): void {
  const type = document.getElementById('project-place-type') as HTMLSelectElement | null
  const nameLabel = document.getElementById('project-place-name-label')
  const floorField = document.getElementById('project-floor-name-field')
  const buildingField = document.getElementById('project-building-name-field')
  if (!type || !nameLabel || !floorField || !buildingField) return

  const selectedType = type.value as Project['placeType'] | ''
  nameLabel.textContent = selectedType ? `${PLACE_TYPE_LABELS[selectedType]} name` : 'Place name'
  floorField.hidden = selectedType !== 'room'
  buildingField.hidden = selectedType !== 'floor' && selectedType !== 'room'
}

function updateProjectHierarchyPreview(): void {
  const preview = document.getElementById('project-hierarchy-preview')
  const type = document.getElementById('project-place-type') as HTMLSelectElement | null
  const name = document.getElementById('project-place-name') as HTMLInputElement | null
  const floor = document.getElementById('project-floor-name') as HTMLInputElement | null
  const building = document.getElementById('project-building-name') as HTMLInputElement | null
  if (!preview || !type || !name || !floor || !building || !currentProject) return

  const selectedType = type.value as Project['placeType'] | ''
  const level = selectedType ? PLACE_TYPE_LABELS[selectedType] : 'Place'
  const path = selectedType === 'room'
    ? [building.value.trim(), floor.value.trim(), name.value.trim() || currentProject.name]
    : selectedType === 'floor'
      ? [building.value.trim(), name.value.trim() || currentProject.name]
      : [name.value.trim() || currentProject.name]
  const visiblePath = path.filter(Boolean)
  preview.textContent = `${level} path: ${visiblePath.join(' › ')}`
}

function renderProjectHierarchyEditor(): void {
  const root = document.getElementById('project-hierarchy-editor')
  const type = document.getElementById('project-place-type') as HTMLSelectElement | null
  const name = document.getElementById('project-place-name') as HTMLInputElement | null
  const floor = document.getElementById('project-floor-name') as HTMLInputElement | null
  const building = document.getElementById('project-building-name') as HTMLInputElement | null
  const status = document.getElementById('project-hierarchy-status')
  if (!root || !type || !name || !floor || !building) return

  root.hidden = !currentProject
  if (!currentProject) return
  const project = currentProject

  // Each field saves itself, so the answer to one can come while the next is being typed in.
  const fill = (field: HTMLInputElement, value: string): void => { if (document.activeElement !== field) field.value = value }
  type.value = project.placeType ?? ''
  fill(name, project.name)
  fill(building, project.buildingName ?? hierarchyContextFromAncestors(project, 'building'))
  fill(floor, project.floorName ?? hierarchyContextFromAncestors(project, 'floor'))
  setHierarchySuggestions('project-building-name-options', hierarchyNameCandidates(knownProjects, 'building'))
  setHierarchySuggestions('project-floor-name-options', hierarchyNameCandidates(knownProjects, 'floor'))
  syncProjectHierarchyFields()
  if (status) status.textContent = ''
  updateProjectHierarchyPreview()
}

/** Saves what the form says of the bigger place this one is in, if it says something else than the place does. */
async function saveProjectHierarchy(): Promise<void> {
  const value = (id: string): string => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value.trim()
  const status = document.getElementById('project-hierarchy-status')!
  const project = currentProject
  if (!project) return
  const name = value('project-place-name')
  if (!name) {
    status.textContent = PLACE_SETTINGS_COPY.nameMissing
    return
  }
  const placeType = value('project-place-type') as Project['placeType'] | ''
  const buildingName = placeType === 'building' ? name : value('project-building-name')
  const floorName = placeType === 'floor' ? name : placeType === 'room' ? value('project-floor-name') : ''
  const next: Pick<Project, 'placeType' | 'parentProjectId' | 'buildingName' | 'floorName' | 'roomName'> = {
    placeType: placeType || undefined,
    parentProjectId: placeType ? matchingParentProjectId(placeType, buildingName, floorName) : null,
    buildingName: buildingName || undefined,
    floorName: floorName || undefined,
    roomName: placeType === 'room' ? name : undefined,
  }
  const renamed = name !== project.name
  // Only what the form says differently from the place as this editor read it is sent, so a field somebody else changed
  // meanwhile stays as they left it: the save is made again on their version when they saved first (putPlaceChange).
  const read = { ...project, parentProjectId: project.parentProjectId ?? null }
  const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => read[key as keyof typeof next] !== value)) as Partial<typeof next>
  if (!renamed && Object.keys(changed).length === 0) {
    // The form says what the place has: nothing of it waits for Try again.
    settingAnswered(PLACE_FORM_KEY, null, saveProjectHierarchy)
    return
  }
  status.textContent = 'Saving…'
  // Try again saves what the form says then, which has everything of it not saved yet.
  const what = renamed ? UNDO_COPY.placeName : 'placeType' in changed ? UNDO_COPY.placeLevel : UNDO_COPY.placePart
  const problem = await editPlace(what, (base) => ({ ...base, ...changed, ...(renamed ? { name } : {}) }),
    { key: PLACE_FORM_KEY, again: saveProjectHierarchy })
  if (currentProject?.projectId === project.projectId) status.textContent = problem ?? 'Saved.'
}

/** What the place settings' form waits under when it isn't saved (unsavedSettings). */
const PLACE_FORM_KEY = 'place:form'

/** The editor's left panel (./home-panel.ts). The phone's pages of this editor have none. */
let homePanel: HomePanel | null = null
const homePanelHost: HomePanelHost = {
  placeName: () => currentProject?.name
    ?? (placeRead !== null ? world?.name : projectLocations.find((entry) => entry.projectId === activeProjectId)?.name)
    ?? 'Home',
  ready: placeIsRead,
  failed: () => worldLoadFailed,
  opens: (roomId) => opening.of(roomId),
  waiting: () => opening.opening,
  rooms: () => (placeIsRead() ? panelState().rooms : []),
  floors: () => (placeIsRead() ? panelState().floors : []),
  floor: () => deskFloor,
  showFloor(id) {
    if (homePicked !== null) goToRoom(null)
    showFloor(id)
  },
  plan: () => (placeIsRead() ? panelState().plan : { linedUp: [], apart: [] }),
  things: () => (placeIsRead() ? panelState().things : []),
  here: () => homePicked,
  goTo: (id) => goToRoom(id),
  picked: () => panelState().picked,
  openThing(thing) {
    const row = panelState().rows.get(thing.id)
    if (row) openThingRow(row, thing.roomId)
  },
  whyNone(room) {
    const lead = deskRooms().find((entry) => entry.room.id === room.id)?.scanIds[0]
    return lead ? placementVerdictFor(lead) : null
  },
  // While another place is switched to, `world` is still the one left. Its notes aren't this place's. A note written
  // then would be saved to it (addReviewComment).
  notes: () => (placeIsRead() ? panelNotes() : []),
  canEdit,
  ask: askState,
  canComment: () => placeIsRead() && may !== 'look',
  lineUp: (room) => startRoomLineUp(room.id),
  addRoom,
  scan: openAddRoom,
  more: roomMenu,
  photo: (photo) => fetchPicture(withAccessToken(photo.url)),
  tab: () => panelTab,
  openTab: (tab) => switchSidebarTab(tab),
}

/** The place's record is in. Until then the panel waits. While another is switched to it lists nothing of the one left. */
function placeIsRead(): boolean {
  return world !== null && placeRead !== null
}

/** What the left panel shows, worked out once for each time it is drawn. */
interface PanelState {
  rooms: PanelRoom[]
  floors: PanelFloor[]
  plan: { linedUp: PlacedRoom[]; apart: PlacedRoom[] }
  /** The place's things, by name. */
  things: PanelThing[]
  rows: Map<string, CatalogueRow>
  picked: string | null
}
let panelNow: PanelState | null = null
/** Each room's floor, kept until its scans or where they stand change: it is read from every one of its dots. */
const roomFloors = new Map<string, { of: string; tiles: RoomFloor | null }>()
/** The place's things by id as its inventory has them, for their photos and what the AI wrote of them. */
let thingPhotos = new Map<string, InventoryThing>()
/** The place's things as its inventory lists them, which Home in 3D counts as Home does. Null until they are read. */
let placeInventory: InventoryThing[] | null = null
/** Bumped by each read of the inventory. */
let inventoryReads = 0
/** The newest read whose answer was kept. An answer that comes after a newer read's is dropped. */
let inventoryTaken = 0
/** Each Home in 3D room's count as the opening line and the open room card last said it. Null before they have. */
let countsSaid: string | null = null

function panelState(): PanelState {
  if (panelNow) return panelNow
  const home = homeModel(currentProject, world)
  const ids = new Set(home.rooms.map((room) => room.id))
  const roomOf = (scanId: string): string => {
    const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
    return scan ? homeRoomOf(scan, ids) : NO_ROOM_ID
  }
  const all = catalogueRows()
  const rows = new Map(all.map((row) => [row.item.id, row] as const))
  const counts = new Map<string, number>()
  for (const row of all) counts.set(roomOf(row.item.scanId), (counts.get(roomOf(row.item.scanId)) ?? 0) + 1)
  const loading = (world?.scans ?? []).some((scan) => !loadedScans.get(scan.scanId)?.loaded && !loadedScans.get(scan.scanId)?.error)
  const floors = placeFloors(currentProject, home.rooms)
  const rooms = panelRooms(currentProject, home, {
    things: (id) => (loading && !counts.has(id) ? null : counts.get(id) ?? 0),
    scans: (id) => (world?.scans ?? []).filter((scan) => homeRoomOf(scan, ids) === id).length,
  }, floors)
  const things = all.map((row) => panelThing(row, roomOf(row.item.scanId)))
    .sort((a, b) => a.name.localeCompare(b.name))
  panelNow = { rooms, floors, plan: panelPlan(rooms), things, rows, picked: pickedRow(all) }
  return panelNow
}

/** A catalogue row as the panel lists it: its name, what the AI wrote of it and a photo. */
function panelThing(row: CatalogueRow, roomId: string): PanelThing {
  const { item } = row
  const loaded = loadedScans.get(item.scanId)
  const node = loaded?.loaded ? findObjectByTargetId(loaded.root, itemTargetId(item)) : null
  const seen = node && node !== loaded?.root ? viewThingOf(node) : null
  const known = thingPhotos.get(item.id) ?? thingPhotos.get(itemTargetId(item))
  const named = rowNamed(row, seen, known)
  return {
    id: item.id,
    roomId,
    name: thingTitle(displayLabel(row.catalogue)),
    description: seen?.description ?? known?.description ?? null,
    confidence: item.confidence,
    unsure: viewThingUnsure({ ...(item.confidence === null ? {} : { confidence: item.confidence }), named, byHand: item.origin === 'user' }),
    photo: known?.photo ?? null,
  }
}

/** A person named the row's thing: in Things, on its 3D object (`seen`) or on its photo (`known`). */
function rowNamed(row: CatalogueRow, seen: ViewThing | null, known: InventoryThing | undefined): boolean {
  return row.catalogue.userLabel !== null || seen?.named === true || known?.labelSource === 'person'
}

/**
 * Whether the app isn't sure of the row's thing in any scan it was seen in, where the Things list goes by the newest one
 * (panelThing). A rename to the name it shows confirms it in all of them.
 */
function unsureInAnyScan(row: CatalogueRow, edits: ResolvedEdits): boolean {
  const { item } = row
  if (item.source !== 'thing') return false
  const loaded = loadedScans.get(item.scanId)
  const node = loaded?.loaded ? findObjectByTargetId(loaded.root, itemTargetId(item)) : null
  const seen = node && node !== loaded?.root ? viewThingOf(node) : null
  const known = thingPhotos.get(item.id) ?? thingPhotos.get(itemTargetId(item))
  return unsureInAnySighting(edits.things.get(item.id)?.sightings ?? [], { named: rowNamed(row, seen, known), byHand: item.origin === 'user' })
}

/** The row opened last when its thing isn't in the view to be picked, because its scan's 3D file didn't load. */
let openedRow: string | null = null

/** The row of the picked thing, whichever of its scans it was picked in. */
function pickedRow(rows: readonly CatalogueRow[]): string | null {
  const target = selectedTransformTarget
  if (!target || target.userData['scope'] === 'scan-root') return openedRow
  const id = stableObjectId(target)
  const thing = world?.thingObservations?.find((seen) => seen.targetId === id)?.thingId
  return rows.find((row) => row.item.id === id || row.item.id === thing)?.item.id ?? null
}

/** The rooms on this floor for the plan: the lined-up ones in the place's frame and each of the others in its own. */
function panelPlan(rooms: readonly PanelRoom[]): PanelState['plan'] {
  const plan: PanelState['plan'] = { linedUp: [], apart: [] }
  const together: Array<{ id: string, name: string, floor: RoomFloor, scanIds: string[] }> = []
  const unread: string[] = []
  for (const room of rooms) {
    if (room.id === NO_ROOM_ID || (deskFloor !== null && room.floor !== null && room.floor !== deskFloor)) continue
    const scanIds = roomStandsOn((world?.scans ?? []).filter((scan) => scan.areaId === room.id && loadedScans.get(scan.scanId)?.loaded)
      .sort((a, b) => (Date.parse(b.capturedAt ?? '') || 0) - (Date.parse(a.capturedAt ?? '') || 0)).map((scan) => scan.scanId))
    if (scanIds.length > 0 && !floorPlanFiles.has(scanIds[0]!)) unread.push(scanIds[0]!)
    const floor = scanIds.length > 0 ? roomFloor(room.id, scanIds) : null
    if (!floor) continue
    const input = { id: room.id, name: room.name, floor, scanIds }
    if (room.linedUp) together.push(input)
    else plan.apart.push(...placePlanRooms(squareRooms([input])))
  }
  if (together.length > 0) plan.linedUp = roomsApart(placePlanRooms(squareRooms(together)))
  // The walls the phones measured are read once. The plan is drawn again with them.
  if (unread.length > 0) void ensureFloorPlanFiles(unread).then(() => homePanel?.refresh())
  return plan
}

/** These rooms' floors turned as one to stand square on the page, with their things where they are on it. */
function squareRooms(rooms: ReadonlyArray<{ id: string, name: string, floor: RoomFloor, scanIds: readonly string[] }>): PlanRoomInput[] {
  const square = stoodSquare(rooms.map(({ floor }) => floor))
  return rooms.map(({ id, name, scanIds }, i) => ({ id, name, tiles: square[i]!, things: planThings(square[i]!, new Set(scanIds)) }))
}

/** What the phone measured of the first of these scans with a floor plan, where that scan stands now. */
function measuredShape(scanIds: Iterable<string>): RoomShape | null {
  for (const id of scanIds) {
    const file = floorPlanFiles.get(id)?.plan
    const root = loadedScans.get(id)?.root
    if (!file || !root) continue
    root.updateWorldMatrix(true, false)
    const shape = roomShapeOf(file, root.matrixWorld.elements)
    if (shape) return shape
  }
  return null
}

function roomFloor(roomId: string, scanIds: readonly string[]): RoomFloor | null {
  const of = scanIds.map((id) => {
    const loaded = loadedScans.get(id)!
    loaded.root.updateWorldMatrix(true, false)
    // Its points, not its clouds: the quick preview a scan opens with is one cloud and so is the full file after it.
    const points = loaded.points.reduce((sum, cloud) => sum + (cloud.geometry.getAttribute('position')?.count ?? 0), 0)
    return `${id} ${points} ${floorPlanFiles.get(id)?.plan ? 'walls' : ''} ${loaded.root.matrixWorld.elements.map((n) => n.toFixed(3)).join()}`
  }).join(' ')
  const kept = roomFloors.get(roomId)
  if (kept?.of === of) return kept.tiles
  const tiles = roomFloorOf(pointsOf(scanIds), measuredShape(scanIds))
  roomFloors.set(roomId, { of, tiles })
  return tiles
}

/** Draws the left panel again: what is in the place, or what is picked, changed. */
function refreshPanel(): void {
  panelNow = null
  if (refreshFindScans()) applyLayerVisibility()
  scheduleScanHealth()
  const selected = world?.scans.find((scan) => scan.scanId === selectedScanId) ?? null
  if (photosTabOpen()) void showFrameTags(selected?.sessionId ?? null, selected?.scanId)
  // One read of the edits for every row: each read walks every loaded scan.
  let edits: ResolvedEdits | undefined
  for (const [scanId, item] of scanItems) {
    item.hidden = homePicked !== null && !inRoomHere(scanId)
    const scan = world?.scans.find((one) => one.scanId === scanId)
    if (scan && !item.hidden) drawScanRow(item, scan, edits ??= resolvedEdits())
  }
  homePanel?.refresh()
  visitMemory?.refresh()
  findBox?.refresh()
  drawJobsLine()
  drawOverFloors()
  drawShow()
  schedulePicked()
}

/** Whether a scan is one of the room the view is in. */
function inRoomHere(scanId: string): boolean {
  const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
  return scan !== undefined && homePicked !== null && homeRoomOf(scan, new Set(homeRooms().map((room) => room.id))) === homePicked
}

/**
 * The inventory, read with the place. The editor's rows take their photos from it and Home in 3D counts its things.
 * Without it the rows have the box mark and Home in 3D leaves the count out.
 *
 * Home in 3D reads it `again` each time the place's world changes while it is open (drawTakenWorld): a thing removed or
 * added there, an undo, another editor's patch or a new scan. The count it had stays until the new one comes. It also
 * stays when that read gets no answer. When a read again leaves every room's count as the card last said it, nothing is
 * said again: the open room card is read out each time its words are set. The new world can have moved a count by
 * itself (a scan filed in another room), so the counts are compared with what was said, not with the last inventory.
 */
async function readThingPhotos(again = false): Promise<void> {
  if ((!homePanel && !HOME_VIEW_ON) || !activeProjectId) return
  const gen = worldGen
  const read = ++inventoryReads
  if (!again) placeInventory = null
  const rows = await readPlaceInventory(activeProjectId, (input, init) => fetch(withAccessToken(String(input)), init)).catch(() => null)
  if (gen !== worldGen || read < inventoryTaken || (again && !rows)) return
  inventoryTaken = read
  thingPhotos = new Map((rows ?? []).map((row) => [row.id, row]))
  placeInventory = rows
  refreshPanel()
  if (!HOME_VIEW_ON || !roomView) return
  const counts = homeViewRooms().map(({ room }) => `${room.id} ${room.things}`).join()
  if (again && counts === countsSaid) return
  countsSaid = counts
  roomView.named()
  roomView.picked(homePicked)
}

/** Goes to a thing from its row: to its room first, when the view is somewhere else. */
function openThingRow(row: CatalogueRow, roomId: string): void {
  endMove('leave')
  photoInventory.close()
  // Find searches the whole place. The current drawing can omit the result's
  // floor or room, so navigate by the catalogue before inspecting visibility.
  if (roomId !== homePicked) goToRoom(roomId)
  const scan = world?.scans.find((candidate) => candidate.scanId === row.item.scanId)
  if (DESK_ON && scan && !scanChosen(scan) && (scanChoice === 'ticked' || scanChoice === 'newest')) {
    if (scanChoice === 'newest') {
      tickedScans.clear()
      for (const candidate of world?.scans ?? []) if (scanChosen(candidate)) tickedScans.add(candidate.scanId)
      scanChoice = 'ticked'
    }
    tickedScans.add(scan.scanId)
    drawChosenScans()
  }
  panels.letGo()
  closeSheets()
  openedRow = row.item.id
  focusItem(row.item)
  refreshPanel()
  pickPage('thing')
}

/** One catalogue row: a Thing, or an object no Thing claims, with the item focusItem() flies to. */
interface CatalogueRow {
  /** The latest sighting supplies both the answer and its focus target. */
  item: InventoryItem
  /** The original edit target stays stable even as a newer sighting becomes the answer in Find. */
  first: InventoryItem
  catalogue: CatalogueItem
  seenAt: number | null
}

/**
 * The catalogue across the place's scans: one row per Thing, however many it was
 * seen in. An object no Thing claims is a row of its own.
 */
function catalogueRows(): CatalogueRow[] {
  const rows = new Map<string, CatalogueRow>()
  const edits = resolvedEdits()
  for (const scan of world?.scans ?? []) {
    const captured = Date.parse(scan.capturedAt ?? '')
    for (const item of inventoryItems(scan.scanId, edits)) {
      const observation = Date.parse(item.observedAt ?? '')
      const seenAt = Number.isFinite(observation) ? observation : Number.isFinite(captured) ? captured : null
      const row = rows.get(item.id)
      if (row) {
        // The server may return walks in any order. A missing date must not outrank a measured one.
        if (seenAt !== null && (row.seenAt === null || seenAt > row.seenAt)) {
          row.item = item
          row.seenAt = seenAt
        }
        row.catalogue = {
          ...row.catalogue,
          scanIds: [...row.catalogue.scanIds, scan.scanId],
          userLabel: row.catalogue.userLabel ?? item.userLabel,
        }
      } else {
        rows.set(item.id, { item, first: item, catalogue: catalogueItemOf(item), seenAt })
      }
    }
  }
  return [...rows.values()]
}

function catalogueItemOf(item: InventoryItem): CatalogueItem {
  return { id: item.id, aiLabel: item.label, userLabel: item.userLabel, scanIds: [item.scanId] }
}

/** What an item is called on screen: its user label when it has one, its AI label otherwise. */
function itemDisplayLabel(item: InventoryItem): string {
  return displayLabel(catalogueItemOf(item))
}

/**
 * Saves a thing's name, or takes it back to the AI's with null. A Thing is renamed as a Thing, so the patch reaches every
 * scan it was seen in. An object no Thing claims is renamed as the object it is, also when its scan's 3D file isn't here.
 * Resolves with why it didn't save, or null.
 */
async function saveThingName({ node, row }: PickedThing, label: string | null, previewBase?: number): Promise<string | null> {
  const gen = worldGen
  const thing = row?.first.originTargetId ? row.first : null
  try {
    if (thing) {
      await postEditPatch({ scope: 'thing', targetId: thing.id, scanId: thing.scanId, originTargetId: thing.originTargetId!, label }, previewBase)
    } else if (node) {
      const saved = await (label === null ? saveObjectFields(node, { label: null }) : renameSelectedObject(node, label))
      if (!saved) {
        const key = objectFieldsKey(node)
        // This name's own refusal, not another edit's: a move refused earlier doesn't make this rename a refused one.
        if (editSaves.isRefused(key)) return refusalCopy()
        // The server didn't answer: the name is kept and sent again by itself, as the panel's line says, so the box closes.
        // A name dropped because someone else renamed it first isn't sent again, even when other fields of the object are.
        if (!editSaves.has(key) || objectFields.get(key)?.label === undefined) return ROOM_COPY.notSaved
      }
    } else if (row) {
      await postEditPatch({ scope: 'object', targetId: row.item.id, scanId: row.item.scanId, label }, previewBase)
    }
  } catch (error) {
    // A Thing saved by itself is not in editSaves, so refusalCopy can't say it: a sign-in that has ended is named here too.
    if (accountState === 'signed-out' && isLinkRefusalError(error)) return 'Not saved. Sign in to save changes.'
    return plainServerError(error, ROOM_COPY.notSaved)
  }
  if (gen !== worldGen) return null
  // The chips and the panels say it too, in every loaded scan the thing was seen in.
  const edits = resolvedEdits()
  for (const loaded of loadedScans.values()) reapplyObjectFields(loaded, edits)
  if (selectedTransformTarget) syncThingForms(selectedTransformTarget)
  photoInventory.refresh()
  refreshPanel()
  return null
}

function activeWorldUrl(): string {
  if (activeProjectId && activeProjectId !== 'proj-default') {
    return `/projects/${encodeURIComponent(activeProjectId)}/world`
  }
  return `/worlds/${encodeURIComponent(unassignedWorldSlug ?? 'default')}`
}

/** The Place to open when the link names none: the one holding the newest scan. Leaves the defaults when none has one. */
async function chooseStartWorld(): Promise<void> {
  const places = await fetchJson<ProjectLocationEntry[]>('/project-locations').catch((): ProjectLocationEntry[] => [])
  const place = newestPlace(places)
  if (!place) return
  if (place === 'proj-default') unassignedWorldSlug = await newestUnassignedWorld()
  activeProjectId = place
}

async function newestUnassignedWorld(): Promise<string> {
  const scansOf = (slug: string) => fetchJson<WorldProject>(`/worlds/${slug}`).then((w) => w.scans, () => [])
  const [placeScans, looseScans] = await Promise.all([scansOf('project-proj-default'), scansOf('default')])
  return unassignedWorldWithNewestScan(placeScans, looseScans)
}

function buildScanList(scans: ScanManifest[]): void {
  const listEl = document.getElementById('scan-list')!
  listEl.innerHTML = ''
  scanItems.clear()
  scanHealthPanel?.reset()

  if (scans.length === 0) {
    listEl.innerHTML = `
      <p id="scan-list-empty" class="ed-say">No scans here yet. ${noScansHint()}</p>`
    // A Place with no scans has no banner to show: the last Place's must not stay on the screen.
    frameReference.sync()
    return
  }

  for (const scan of scans) {
    const item = buildScanItem(scan)
    scanItems.set(scan.scanId, item)
    listEl.appendChild(item)
  }
  frameReference.sync()
}

/** Redraws every listed scan's meta lines: the Place's frame, which a calibrated scan is compared with, can change under an open editor. */
function refreshScanMeta(): void {
  redrawScanMeta(
    world?.scans ?? [],
    scanId => scanItems.get(scanId)?.querySelector('.scan-meta-block'),
    currentProject?.spatialFrame?.method,
    escHtml,
    (scan) => isHandPlaced(world?.editPatches ?? [], scan as ScanManifest),
  )
  // The Place's frame can have been replaced too, which changes which scans are of a previous reference.
  frameReference.sync()
}

function buildScanItem(scan: ScanManifest): HTMLElement {
  const item = document.createElement('div')
  item.className = 'scan-item'
  item.dataset['scanId'] = scan.scanId
  item.dataset['filename'] = scan.filename

  item.innerHTML = `
    <div class="ed-row"><button type="button" class="ed-row-main"><span class="ed-row-words">
      <span class="ed-row-title scan-name" title="${escHtml(scan.filename)}"></span>
      <span class="ed-row-sub scan-line"></span>
      <span class="ed-row-sub scan-notes"${scan.notes ? '' : ' hidden'}>${escHtml(scan.notes ?? '')}</span>
      <span class="ed-row-sub scan-status" data-review-status="${escHtml(scan.status)}"></span>
    </span></button></div>`
  drawScanRow(item, scan)
  // What the capture check found, and how the scan was placed, are in the checklist the row opens (./scan-health.ts).
  const health = scanHealthPanel?.elementFor(document, scan)
  const meta = document.createElement('div')
  meta.className = 'scan-meta-block'
  meta.innerHTML = scanMetaHtmlFor(scan, currentProject?.spatialFrame?.method, escHtml, isHandPlaced(world?.editPatches ?? [], scan))
  health?.querySelector('summary')?.after(meta)
  if (health) item.append(health)
  item.addEventListener('click', () => openScan(scan.scanId))
  writeScanStatus(item, scan.status.replace('-', ' '))
  return item
}

/** A scan's title and line in the list. Its things and whether it is lined up change while the editor is open. */
function drawScanRow(item: HTMLElement, scan: ScanManifest, edits?: ResolvedEdits): void {
  const words = scanRowWords(scan, inventoryItems(scan.scanId, edits).length, scanLinedUp(scan, world), Date.now(), scanNameAbout(scan))
  for (const [part, text] of [['.scan-name', words.title], ['.scan-line', words.line]] as const) {
    const el = item.querySelector<HTMLElement>(part)
    if (el && el.textContent !== text) el.textContent = text
  }
}

/** What loading a scan has come to. A row says it only until the scan is there. */
function writeScanStatus(item: HTMLElement, status: string): void {
  const line = item.querySelector<HTMLElement>('.scan-status')
  if (!line) return
  line.textContent = status
  line.hidden = /^(ready|optimized)\b/i.test(status)
}

async function removeScanFromServer(
  scan: ScanManifest,
  displayName: string,
): Promise<void> {
  const moved = stitch?.unsavedCount() ?? 0
  const alsoLost = moved > 0 ? ` ${moved} unsaved ${moved === 1 ? 'move' : 'moves'} in this Place will be lost too.` : ''
  if (!confirm(`Delete "${displayName}" from your Companion Server? Its GLB, uploaded frames, and derived splats will be permanently deleted.${alsoLost} Companion Memory keeps any copy sent to it. Delete that there too, on its Memory page.`)) {
    return
  }
  try {
    const response = await fetch(withAccessToken(`/scans/${encodeURIComponent(scan.filename)}`), {
      method: 'DELETE',
      headers: noQueueHeaders(),
    })
    if (response.status === 409) {
      // After a resave the server first puts back the copy the upload replaced, and deletes nothing (TAM-1): its words
      // are shown, and the Place is read again, since the scan is what it was before the resave now.
      const body = await response.json().catch(() => null) as { error?: unknown } | null
      alert(typeof body?.error === 'string' && body.error ? body.error : 'The scan was not deleted. Try again.')
      await loadWorldProject()
      return
    }
    if (!response.ok && response.status !== 404) {
      // The server's own sentence says why, such as a scan only its owner may delete. A proxy's page is no sentence.
      const refused = await refusalError(response)
      alert(refused.serverSaid ? refused.message : `Could not delete scan (${response.status}).`)
      return
    }
    if (selectedScanId === scan.scanId) selectedScanId = null
    if (picked === 'scan') picked = null
    await loadWorldProject()
  } catch (error) {
    alert(`Could not delete scan: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ─── A scan's place on the map, its name and notes (TAM-8, TAM-9) ────────────

/**
 * How the map placement editor and the details form reach the server: the page's fetch, the world routes' access token,
 * and the header that keeps a service worker from queueing a save (src/world/scan-geo-client.ts says why).
 */
function scanGeoEnv(): ScanGeoClientEnv {
  return { fetchFn: (url, init) => fetch(url, init), url: withAccessToken, noQueue: noQueueHeaders }
}

/** The box round a scan's geometry in its own frame, or null when nothing of it is drawn yet. */
function scanLocalBounds(root: THREE.Object3D): { min: Vec3; max: Vec3 } | null {
  const box = scanGeometryBounds(root, 'local')
  if (box.isEmpty()) return null
  return { min: { x: box.min.x, y: box.min.y, z: box.min.z }, max: { x: box.max.x, y: box.max.y, z: box.max.z } }
}

/**
 * What the map placement editor draws of a scan, in its own frame: the floors and walls Plan draws of it (its planes, else
 * its floor-plan file when that is in the scan's frame: `scanPlan` makes that call), else the rectangle
 * of its bounds. Nothing for a scan that is not drawn: the editor then shows its origin, circle and heading only.
 */
function scanFootprint(scanId: string): FootprintShape[] {
  const loaded = loadedScans.get(scanId)
  if (!loaded?.loaded) return []
  const plan = scanPlan(scanMapData(loaded.root), floorPlanFiles.get(scanId)?.plan ?? null)
  const shapes = planFootprint({ walls: plan.walls, rooms: plan.floors })
  if (shapes.length > 0) return shapes
  const box = boundsFootprint(scanLocalBounds(loaded.root))
  return box ? [box] : []
}

/**
 * The map placement editor saved where a scan is, or found it moved by someone else: put the scan where the server has it,
 * and read the world again for the patch that did it (the Undo of the right panel and the scan's chips read the log).
 */
function scanPlacedOnMap(scanId: string, placement: number[]): void {
  const loaded = loadedScans.get(scanId)
  if (loaded) {
    applyMatrix(loaded.root, placement)
    // The server holds this placement: it is not a move waiting to be saved.
    stitch?.markSaved(loaded.root, placement)
    // A gizmo on the scan stands on where the scan is now, or its next drag would start from where it was.
    if (selectedTransformTarget === loaded.root) attachTransformTarget(loaded.root)
    updateTransformReadout()
  }
  // A nudge in the 3D view that the dialog's save replaced, or its own save, is in step with the server again.
  mapPlane.scanPlaced(scanId, placement)
  void refreshWorldScans()
}

const geoPlacement = createGeoPlacementMap({
  worldSlug: () => world?.shareSlug ?? null,
  env: scanGeoEnv,
  footprintOf: scanFootprint,
  placed: scanPlacedOnMap,
})

/** A nudge against the map plane moved a scan, not saved yet: it shows there, and a gizmo on it stands where it is now. */
function scanNudgedOnMap(scanId: string, placement: number[]): void {
  const loaded = loadedScans.get(scanId)
  if (!loaded) return
  applyMatrix(loaded.root, placement)
  if (selectedTransformTarget === loaded.root) attachTransformTarget(loaded.root)
  updateTransformReadout()
}

/** The map at true scale under the scans, its panel, and a scan's nudge against it (./map-plane-panel.ts). */
const mapPlane = createEditorMapPlane({
  scene: () => scene,
  world: () => world,
  camera: () => camera ?? null,
  renderer: () => renderer ?? null,
  selectedScanId: () => selectedScanId,
  scanRoot: (scanId) => loadedScans.get(scanId)?.root ?? null,
  nudged: scanNudgedOnMap,
  placed: scanPlacedOnMap,
  worldSlug: () => world?.shareSlug ?? null,
  env: scanGeoEnv,
  footprintOf: scanFootprint,
  changed: () => drawShow(),
  desk: DESK_ON,
})

async function openScanPlacement(scanId: string): Promise<void> {
  const loaded = loadedScans.get(scanId)
  // The map starts from where the server has the scan, and a save there replaces a move in the 3D view that is not saved.
  if (loaded?.loaded && stitch?.isUnsaved(loaded.root)
    && !confirm('This scan has a move that is not saved. The map shows it where it was last saved, and saving on the map replaces the move. Open the map?')) return
  // The scan's floor plan, when it has one, is its footprint on the map. A slow read does not hold the map up for long.
  await Promise.race([ensureFloorPlanFiles([scanId]), delay(1500)])
  await geoPlacement.open(scanId)
}

/** Puts a scan's saved name and notes on its row, and on the world the editor holds, so every list that names it agrees. */
function showScanDetails(details: Pick<ScanDetailsAnswer, 'scanId' | 'name' | 'notes'>): void {
  for (const row of [world?.scans.find((scan) => scan.scanId === details.scanId), loadedScans.get(details.scanId)?.manifest]) {
    if (!row) continue
    row.name = details.name
    if (details.notes) row.notes = details.notes
    else delete row.notes
  }
  const item = scanItems.get(details.scanId)
  const scan = world?.scans.find((one) => one.scanId === details.scanId)
  if (item && scan) drawScanRow(item, scan)
  const notesEl = item?.querySelector<HTMLElement>('.scan-notes')
  if (notesEl) {
    notesEl.textContent = details.notes ?? ''
    notesEl.hidden = !details.notes
  }
}

/**
 * The form with a scan's name and notes. Each saves itself when it is left and Undo puts back what was there. Where
 * somebody else changed the same one meanwhile, the form says so and asks whose stays.
 */
async function openScanDetailsForm(item: HTMLElement, scanId: string): Promise<void> {
  if (!world) return
  const slug = world.shareSlug
  item.querySelector('.scan-details-form')?.remove()
  const form = document.createElement('form')
  form.className = 'scan-details-form ed-compose'
  form.noValidate = true
  form.dataset['scan'] = scanId
  // The lengths are the server's caps (SCAN_NAME_MAX_LENGTH and SCAN_NOTES_MAX_LENGTH, server/world/scan_details.ts).
  form.innerHTML = `
    <label for="scan-name">Name</label><input id="scan-name" name="name" maxlength="120" autocomplete="off" disabled>
    <label for="scan-notes">Notes</label><textarea id="scan-notes" name="notes" rows="3" maxlength="4000" disabled></textarea>
    <p class="ed-say scan-details-status" role="status" aria-live="polite">Reading the name and notes…</p>
    <div class="ed-pair" data-whose hidden><button class="ed-btn is-line is-small" type="button" data-keep="mine">Use yours</button><button class="ed-btn is-line is-small" type="button" data-keep="theirs">Keep theirs</button></div>
    <button class="ed-btn is-line is-small" type="submit" disabled>Done</button>`
  form.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.key === 'Escape') form.remove()
  })
  item.appendChild(form)
  const inputs = {
    name: form.querySelector<HTMLInputElement>('input[name="name"]')!,
    notes: form.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!,
  }
  const done = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
  const status = form.querySelector<HTMLElement>('.scan-details-status')!
  const whose = form.querySelector<HTMLElement>('[data-whose]')!

  const read = await fetchScanDetails(slug, scanId, scanGeoEnv())
  if (!form.isConnected) return
  if (!read) {
    status.textContent = 'Could not read this scan\'s name and notes. Check the connection and try again.'
    return
  }
  let kept: Pick<ScanDetailsAnswer, 'name' | 'notes' | 'revision' | 'own'> = read
  type Field = keyof typeof inputs
  /** Whether this form saved a name for the scan, which the world the editor holds shows only once it is read again. */
  let namedHere = false
  /**
   * Whether the name the server has is one a person saved: as the server says (`own`), else (a server older than that) as the
   * world the editor holds has it, or once this form saved one.
   */
  const savedName = (details: Pick<ScanDetailsAnswer, 'own'>): boolean => {
    if (details.own !== undefined) return details.own
    const scan = world?.scans.find((one) => one.scanId === scanId)
    return namedHere || (scan ? scanNameAbout(scan).saved === true : false)
  }
  /**
   * What a field shows of what the server has. The name is the scan's own (ownScanName), as its page's title reads it, or
   * nothing until one is typed: a session's id, a walk's file name or the room's name a scan from the phone was sent with
   * is only what the scan is stored under. Done sends a field only when it differs from what it showed.
   */
  const shown = (field: Field, details: Pick<ScanDetailsAnswer, 'name' | 'notes' | 'own'>): string => {
    if (field === 'notes') return details.notes ?? ''
    const scan = world?.scans.find((one) => one.scanId === scanId)
    if (!scan) return details.name
    return ownScanName({ ...scan, name: details.name }, { ...scanNameAbout(scan), saved: savedName(details) }) ?? ''
  }
  inputs.name.value = shown('name', read)
  inputs.notes.value = shown('notes', read)
  for (const control of [inputs.name, inputs.notes, done]) control.disabled = false
  status.textContent = ''
  inputs.name.focus()

  const typed = (field: Field): string => field === 'name' || inputs[field].value.trim() === '' ? inputs[field].value.trim() : inputs[field].value
  /** Takes what the server has now. A field nobody typed in shows it, so Done doesn't send the old words over it. */
  const take = (now: typeof kept): void => {
    for (const field of ['name', 'notes'] as const) {
      if (typed(field) === shown(field, kept)) inputs[field].value = shown(field, now)
    }
    kept = now
  }
  /** How a save of `field` went, kept for Try again in the top bar while its Place is on screen (settingAnswered). */
  const answered = (field: Field, problem: string | null): void => {
    if (world?.shareSlug === slug) settingAnswered(`scan-${field}:${scanId}`, problem, () => { queue(field); return saving })
  }
  /**
   * The words of each field that lost to somebody else's newer ones. They aren't sent again, by Done or Try again, until
   * Use yours is pressed or something else is typed: whose stay is the person's to say.
   */
  const refused: Partial<Record<Field, string>> = {}
  /** Asks whose words stay in `field`. */
  const ask = (field: Field): void => {
    status.textContent = field === 'name'
      ? `Someone else changed the name to "${kept.name}" while this was open.`
      : 'Someone else changed the notes while this was open.'
    whose.hidden = false
    whose.dataset['whose'] = field
  }
  /** Saves one of the two and resolves with whether it is as the form has it. */
  const save = async (field: Field, again = true): Promise<boolean> => {
    const value = typed(field)
    if (value === shown(field, kept)) {
      answered(field, null)
      return true
    }
    if (refused[field] === value) {
      ask(field)
      return false
    }
    if (field === 'name' && !value) {
      status.textContent = 'A scan needs a name.'
      return false
    }
    status.textContent = 'Saving…'
    const before = kept[field] ?? ''
    // Undo of the first name a person saves puts back the name the scan was stored under, which wasn't one of its own.
    const ownBefore = field === 'notes' || savedName(kept)
    const outcome = await saveScanField(slug, scanId, kept.revision, field, value)
    if (outcome.status === 'saved') {
      // Undo belongs to the Place on screen: a save answered after a switch to another one isn't put on its stack.
      if (world?.shareSlug === slug) {
        const saved = outcome.details[field]
        objectUndo.putBack(field === 'name' ? UNDO_COPY.scanName : UNDO_COPY.scanNotes, () => putScanFieldBack(slug, scanId, field, before, saved, ownBefore))
        renderObjectUndo()
      }
      answered(field, null)
      if (field === 'name') namedHere = true
      take(outcome.details)
      status.textContent = 'Saved.'
      // Something new typed over words that lost answers the question.
      delete refused[field]
      if (whose.dataset['whose'] === field) whose.hidden = true
      return true
    }
    if (outcome.status === 'conflict') {
      // Someone else saved meanwhile. If what they changed was the other one, this one is saved on top of theirs.
      const mine = outcome.current[field] === kept[field]
      take(outcome.current)
      if (mine && again) return save(field, false)
      refused[field] = value
      ask(field)
      // Not saved while the form asks (unsavedSettingCount), and Try again can't answer it.
      answered(field, null)
      return false
    }
    status.textContent = outcome.status === 'invalid' ? outcome.reasons.join(' ') : outcome.reason
    // One the server refused for good isn't sent again until it is changed.
    answered(field, outcome.status === 'invalid' || refusedForGood(outcome.httpStatus) ? REFUSED_COPY : outcome.reason)
    return false
  }
  // An Undo of this scan's name or notes (putScanFieldBack) is shown here too, with the revision it was given.
  form.addEventListener('scan-details', (event) => take((event as CustomEvent<ScanDetailsAnswer>).detail))
  // One after the other, so each is sent with the revision the last one was given. Each counts as on its way from the
  // moment it is queued, so leaving the page while it waits its turn asks first.
  let saving = Promise.resolve(true)
  const queue = (field: Field): void => {
    const previous = saving
    saving = savingSetting(async () => {
      await previous
      return save(field)
    })
  }
  for (const field of ['name', 'notes'] as const) inputs[field].addEventListener('change', () => queue(field))
  whose.addEventListener('click', (event) => {
    const keep = (event.target as Element).closest<HTMLElement>('[data-keep]')?.dataset['keep']
    if (!keep) return
    const field = whose.dataset['whose'] as Field
    whose.hidden = true
    delete refused[field]
    if (keep === 'theirs') {
      inputs[field].value = shown(field, kept)
      status.textContent = ''
    } else queue(field)
    inputs[field].focus()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    saving = saving.then(async () => await save('name') && await save('notes'))
    void saving.then((all) => { if (all) form.remove() })
  })
}

/**
 * Saves a scan's name or its notes and shows what the server has now, also where somebody else's newer one stays. `notOwn`
 * sends the name as one no person gave the scan (`own: false`, nameSaved in src/world/scan-name.ts).
 */
async function saveScanField(slug: string, scanId: string, revision: number, field: 'name' | 'notes', value: string, notOwn = false): Promise<ScanDetailsSaveOutcome> {
  const change = field === 'name' ? { name: value, ...(notOwn ? { own: false as const } : {}) } : { notes: value === '' ? null : value }
  const outcome = await savingSetting(() => saveScanDetails(slug, scanId, revision, change, scanGeoEnv()))
  const now = outcome.status === 'saved' ? outcome.details : outcome.status === 'conflict' ? outcome.current : null
  if (now && world?.shareSlug === slug) {
    showScanDetails(now)
    if (outcome.status === 'saved') void refreshWorldScans()
    drawPicked()
  }
  return outcome
}

/**
 * Undo of a scan's name or notes: what was there before (`value`) is saved again, while the scan still has what this editor
 * saved (`saved`). Somebody else's change since is theirs, as it is for a thing (src/world/object-revert.ts). `own` false
 * puts back a name that wasn't one a person gave the scan, so it has none saved again and goes by its time where it did. A
 * server that doesn't say whether a name is saved (no `own` in its answer) takes no `own` either and gets the name alone.
 */
async function putScanFieldBack(slug: string, scanId: string, field: 'name' | 'notes', value: string, saved: string | null, own = true): Promise<string | null> {
  const now = await fetchScanDetails(slug, scanId, scanGeoEnv())
  if (!now) return ROOM_COPY.notSaved
  if ((now[field] ?? '') !== (saved ?? '')) return SETTING_CHANGED_SINCE
  const outcome = await saveScanField(slug, scanId, now.revision, field, value, !own && now.own !== undefined)
  if (outcome.status === 'conflict') return ROOM_COPY.notSaved
  if (outcome.status === 'invalid' || (outcome.status === 'failed' && refusedForGood(outcome.httpStatus))) return REFUSED_COPY
  if (outcome.status !== 'saved') return outcome.reason
  // A form open on the scan shows it and takes its revision, so its next save isn't taken for somebody else's.
  for (const open of document.querySelectorAll<HTMLElement>('.scan-details-form')) {
    if (open.dataset['scan'] === scanId) open.dispatchEvent(new CustomEvent('scan-details', { detail: outcome.details }))
  }
  return null
}

/**
 * Progressive scan load.  When the server's optimize-scan job has produced
 * artifacts, the coarsest point-cloud LOD is shown within a few hundred ms
 * and the full-quality (quantized/Draco) GLB streams in behind it and swaps
 * atomically.  Unoptimized scans fall back to a single-pass load.
 */
/**
 * Queue a loadScanIntoWorld() call behind any already-in-flight load for the
 * same scanId, instead of racing a fresh call against it. All external
 * callers (initial world load, world refresh, job-completion reload) must go
 * through this instead of calling loadScanIntoWorld() directly.
 */
function enqueueScanLoad(scan: ScanManifest, target: THREE.Scene, drawn?: () => void): Promise<void> {
  const previous = scanLoadChains.get(scan.scanId) ?? Promise.resolve()
  const chained = previous.catch(() => {}).then(() => loadScanIntoWorld(scan, target, drawn))
  scanLoadChains.set(scan.scanId, chained)
  // The callers of enqueueScanLoad() handle `chained`. This branch is the copy finally() makes,
  // which would be an unhandled rejection, so it logs the failure once instead.
  void chained.finally(() => {
    if (scanLoadChains.get(scan.scanId) === chained) scanLoadChains.delete(scan.scanId)
  }).catch((error: unknown) => {
    console.error('[viewer] scan load failed:', scan.scanId, error)
  })
  return chained
}

/**
 * `target` is the scene this load was started for. A Place switch replaces `scene`, so
 * each continuation checks it and drops the result instead of integrating a stale GLB
 * into the Place now on screen. integrateScanRoot() uses the live worldGroup, which is
 * always the current scene's group, so the check on `scene` covers it too.
 */
async function loadScanIntoWorld(scan: ScanManifest, target: THREE.Scene, drawn?: () => void): Promise<void> {
  if (!worldGroup) throw new Error('World scene was not initialized')
  const isStale = (): boolean => scene !== target
  /** `drawn` hears once, when the first of the scan's files is in the view. */
  let told = false
  const tell = (): void => {
    if (told) return
    told = true
    // Something is in the view now, so how to look around is said if it waited (endHint(false)).
    hintAgain()
    drawn?.()
  }
  // A queued load can start after the Place it was queued for has been left. Its status line
  // belongs to that Place, and the same scan may already be listed in the new one.
  if (isStale()) return
  setScanStatus(scan.scanId, 'Loading GLB...')

  try {
    // The manifest, preview and full GLB rules are the headset editor's too (./world-rules.ts), and so is where a link
    // holder with no session reads the GLB from: /scans/* refuses them, and the link's token reads it through the Place.
    const source = await readScanSource(
      scan,
      (path) => withTransientRetry(() => fetch(withAccessToken(path))),
      scanAccess,
    )
    // Remembered for the page: the next scan, and the events stream, which is not reopened for a refused link holder.
    if (source.scansRefused) scansRefused = true
    if (isStale()) return
    const optimization = source.manifest
    const preview = previewScanGlb(optimization)
    const optimized = optimization?.artifacts.optimized

    if (preview) {
      setScanStatus(scan.scanId, `Preview ${formatKB(preview.bytes)}...`)
      const previewRoot = await loadGlbRoot(preview.path)
      if (isStale()) { disposeDetachedRoot(previewRoot); return }
      integrateScanRoot(scan, previewRoot)
      setScanStatus(scan.scanId, 'Preview shown - loading full quality...')
      tell()
    }

    const fullRoot = await loadGlbRoot(source.glbPath)
    if (isStale()) { disposeDetachedRoot(fullRoot); return }
    // The editor opens on the previews (deskReady), so the rooms' plates and the dimming of the rooms not picked were set
    // on the root this replaces. They are set again on this one.
    const replacesPreview = told
    integrateScanRoot(scan, fullRoot)
    setScanStatus(scan.scanId, optimized
      ? `Ready - optimized ${formatKB(optimized.bytes)}${optimized.draco ? ' - draco' : ''}`
      : 'Ready')
    tell()
    if (replacesPreview && DESK_ON && !opening.opening) drawHomeLabels()
  } catch (error) {
    // A failure from a Place that is no longer on screen is not this Place's to show.
    if (isStale()) return
    const message = errorMessage(error)
    const previous = loadedScans.get(scan.scanId)
    if (previous && previous.loaded) {
      // A preview (or earlier full load) already made it into worldGroup — the
      // full-quality pass that just failed must not orphan it behind a phantom
      // detached Group. Keep the live root; only the manifest/error need updating.
      loadedScans.set(scan.scanId, { ...previous, manifest: scan, error: message })
    } else {
      loadedScans.set(scan.scanId, {
        manifest: scan,
        root: new THREE.Group(),
        layerNodes: new Map(),
        points: [],
        visible: false,
        loaded: false,
        glb: false,
        error: message,
      })
    }
    // A 404 on a session-backed scan is not a fault the user can act on by retrying: the
    // scan was ingested but its geometry has not been reconstructed yet (and never will be
    // if the reconstruction worker is not installed). Surfacing the raw
    // `fetch … responded with 404: Not Found` there tells them nothing — say what is
    // actually true and what produces the geometry.
    const missingGeometry = scan.status === 'processing' || isMissingFile(message)
    setScanStatus(scan.scanId, missingGeometry ? noGeometryStatus(scan.scanId) : scanLoadFailureText(message))
    throw error
  }
}

// A scan only flips to "Ready" once its GLB loads, so this fetch is the gate the
// mock-editor tests wait on — retry the transient burst drop that would strand
// it. GLTFLoader forwards fetch's TypeError to onError, so withTransientRetry
// catches it; the deterministic "no scene graph" reject is not transient and is
// surfaced immediately.
function loadGlbRoot(url: string): Promise<THREE.Group> {
  return withTransientRetry(() => new Promise<THREE.Group>((resolve, reject) => {
    loader.load(scanFileUrl(url), (gltf) => {
      const g = gltf as { scene?: THREE.Group; scenes?: THREE.Group[] }
      const root = g.scene ?? g.scenes?.[0]
      if (root) resolve(root)
      else reject(new Error('Scan GLB has no scene graph'))
    }, undefined, reject)
  }))
}

/** Frees a GLB root that was loaded but never attached, because its Place was left mid-load. */
function disposeDetachedRoot(root: THREE.Object3D): void {
  // What a view mode stood in for goes too, with its pictures.
  editor.release(root)
  root.traverse((node) => {
    const mesh = node as THREE.Mesh
    mesh.geometry?.dispose()
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!material) continue
      // Material.dispose() leaves its textures alone. The maps a GLB brings (colour, normal and
      // so on) are textures of their own, so they are freed here.
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose()
      }
      material.dispose()
    }
  })
}

/**
 * Frees the geometry of an overlay built for a Place that was left before it was attached. Only
 * geometry: an overlay's materials are module-level and shared by every overlay of its kind.
 */
function disposeOverlayGeometry(group: THREE.Object3D): void {
  group.traverse((node) => {
    (node as THREE.Mesh).geometry?.dispose()
  })
}

/**
 * Attach a freshly loaded scan root to the world, replacing any previously
 * loaded root for the same scan (LOD preview → full quality swap).
 */
function integrateScanRoot(scan: ScanManifest, root: THREE.Group): void {
  if (!worldGroup) return

  // Tear down the previous generation of this scan (preview pass)
  const previous = loadedScans.get(scan.scanId)
  let reselectId: string | null = null
  if (previous && previous.loaded) {
    // If the live selection/gizmo is anchored somewhere inside the root we're about
    // to remove, capture its stable id so it can be re-attached to the corresponding
    // object in the new root below. Left unhandled, TransformControls keeps pointing
    // at this now-detached object: dragging it produces no visible change (it is no
    // longer in worldGroup), and "Save Transform" would silently persist that ghost's
    // matrix while still reporting success.
    if (selectedTransformTarget) {
      let current: THREE.Object3D | null = selectedTransformTarget
      while (current) {
        if (current === previous.root) {
          reselectId = stableObjectId(selectedTransformTarget)
          break
        }
        current = current.parent
      }
    }

    worldGroup.remove(previous.root)
    removeLabelsForScan(scan.scanId)
    discardPanopticLayer(scan.scanId)
    discardDetectLayer(scan.scanId)
    detectionBoundsObjects = detectionBoundsObjects.filter((obj) => {
      let current: THREE.Object3D | null = obj
      while (current) {
        if (current === previous.root) return false
        current = current.parent
      }
      return true
    })
  }

  root.name = scan.name || scan.filename
  root.userData['scanId'] = scan.scanId
  root.userData['filename'] = scan.filename
  root.userData['scope'] = 'scan-root'
  root.userData['objectId'] = scan.scanId

  applyMatrix(root, scan.localToWorld)
  upgradeSemanticMeshes(root, scan.scanId)
  // Each object's own values, kept before any patch or edit changes them, so a clear can put them back, and its own
  // place, so an undo of its first move can put it back (TAM-14).
  for (const node of objectNodesOf(root)) {
    baseOf(node)
    keepLoadedTransform(node)
  }
  assignStableObjectIds(root, scan.scanId)
  applyStoredPatches(root, scan)
  // The matrix just applied is the one the server holds, unless the root this replaces had a move that was not saved,
  // or a thing in it did: the editor opens on the previews, so a thing can be moved before its full file takes over.
  stitch?.adopt(root, previous?.root ?? null, (object) => findObjectByTargetId(root, stableObjectId(object)))

  const layerNodes = collectLayerNodes(root)
  const points = collectPoints(root)
  addDerivedCameraLayers(root, scan, layerNodes)
  buildDetectionBounds(root, scan.scanId, layerNodes)
  addAnchorMarker(root, scan, layerNodes)
  createSemanticLabels(root, scan.scanId)
  // The scan layers drawn under the root this replaces move to this one; the layer nodes in this GLB are read from it.
  // The editor keeps raw LiDAR off, unless it is all this scan has to look at (showDepthAlone says the same of the phone's).
  const lidarStartsOn = !DESK_ON || !(['points', 'mesh', 'detections'] as const).some((type) => layerNodes.get(type)?.size)
  scanLayers.adoptRoot(scan.scanId, root, lidarStartsOn)

  worldGroup.add(root)
  const visible = previous?.loaded ? previous.visible : scanChosen(scan)
  const offFloor = outsideDeskFloor(scan)
  root.visible = scanRendered({ visible, offFloor })
  loadedScans.set(scan.scanId, {
    offFloor,
    manifest: scan,
    root,
    layerNodes,
    points,
    visible,
    loaded: true,
    glb: true,
  })
  // Under Show's "Newest" a room's newer scan takes the place of the one drawn until now.
  if (scanChoice === 'newest' && !previous?.loaded) drawChosenScans()
  // The model dots and the trained splat Show put under the root this replaces, or before there was one, move to it.
  standModelDots(scan.scanId)
  standSplat(scan, scanSplatLayers.get(scan.scanId) ?? null)
  if (previous?.loaded && scan.scanId === selectedScanId) void refreshSplatDetectPanel(scan.scanId)

  editor.setScene(scene!)
  editor.setMode(editor.mode)
  colourDots()
  showDepthAlone()
  applyLayerVisibility()

  if (reselectId) {
    // stableObjectId()/findObjectByTargetId() round-trip: objectId survives the
    // reload (assignStableObjectIds() above re-derives the same ids from the same
    // node paths/names), so this finds the new root's counterpart of whatever was
    // selected in the old one — the root itself for a whole-scan selection, since
    // its objectId is scan.scanId same as before.
    const match = findObjectByTargetId(root, reselectId)
    // The full file taking the preview's place puts back the editor's own pick of the scan the place opened on. That
    // stays nobody's pick (openingScanId).
    if (match) selectEditableObject(match, false, match === root && openingScanId === scan.scanId)
    else clearSelection()
  } else if (selectedTransformTarget) {
    // What is picked is in another scan, and is drawn as picked again: setScene() let go of it.
    editor.selectObject(selectedTransformTarget)
  }
  // Lifted objects belong to the scan, not to the selection: a world of rooms
  // should show every room's placed furniture at once. Gated on the world's own
  // job history so a world of scans that never went through placement costs no
  // requests at all.
  if (scanHasCompletedLift(scan.scanId)) {
    void ensureScanPanopticLayer(scan.scanId).catch((e: unknown) => {
      console.warn('[viewer] panoptic layer attach failed:', e)
    })
  }
  // A splat solved on this Mac moves to the new root.
  attachMacSplat(scan.scanId)
  refreshPanel()
  // The hidden list names an object by its label, which only a loaded scan has.
  renderHiddenObjects()
}

function removeLabelsForScan(scanId: string): void {
  labels = labels.filter((label) => {
    if (label.scanId !== scanId) return true
    label.el.remove()
    return false
  })
}

function formatKB(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

function upgradeSemanticMeshes(root: THREE.Object3D, scanId: string): void {
  for (const { node, mesh } of collectDetections(root)) {
    const data = node.userData as Record<string, unknown>
    const label = String(data['label'])
    const parent = mesh.parent
    if (!parent) continue

    // Keyed by the objectId the exporter wrote when it has one (src/shared/object-id.ts, TAM-4), as the server keys the
    // same box (thingLikesForScan, server/thing_match.ts): stable when tags are deleted or reordered. A scan exported
    // before that wrote its node's name there, or nothing, so its keys are as they were.
    const name = isObjectId(data['objectId']) ? data['objectId'] : (node.name || mesh.name || label)
    const lod = new THREE.LOD()
    lod.name = `LOD_${name}`
    lod.userData = {
      ...data,
      scanId,
      objectId: `${scanId}:${name}:lod`,
    }
    lod.position.copy(mesh.position)
    lod.quaternion.copy(mesh.quaternion)
    lod.scale.copy(mesh.scale)

    parent.remove(mesh)
    mesh.position.set(0, 0, 0)
    mesh.quaternion.set(0, 0, 0, 1)
    mesh.scale.set(1, 1, 1)
    lod.addLevel(mesh, 8)
    // The middle of the object's box, in the LOD's own frame: what a move says the object stands at (anchorOf).
    mesh.geometry.computeBoundingBox()
    const bounds = mesh.geometry.boundingBox
    const centre = bounds?.getCenter(new THREE.Vector3())
    if (centre) lod.userData['boxCentre'] = { x: centre.x, y: centre.y, z: centre.z }
    // Its extent too, for the duplicate check: the stand-in models added below are not the object's size.
    if (bounds) lod.userData['boxExtent'] = { min: { ...bounds.min }, max: { ...bounds.max } }

    // The phone's 3D view shows the room's dots and the things' names, with no shape for a thing (A19): no stand-in
    // models and its box is there to be tapped and moved.
    if (ROOM_VIEW_ON) {
      drawThing(node, false)
      drawThing(lod, false)
      parent.add(lod)
      continue
    }

    // The editor keeps a thing's box, a captured one too, for picking until Shapes of things is on or it is picked.
    if (DESK_ON) {
      drawThing(node, shapeDrawn(lod))
      drawThing(lod, shapeDrawn(lod))
    }

    // Keep the same LOD edit target and its saved overrides, but never swap a captured
    // texture for a generic model as the camera gets closer.
    if (hasCaptureTexture(mesh)) {
      parent.add(lod)
      continue
    }

    const medium = createMediumPolyAsset(label)
    medium.userData = lod.userData
    lod.addLevel(medium, 4)
    if (DESK_ON) drawThing(medium, shapeDrawn(lod))
    editor.drawLate(medium)

    void loadSemanticAsset(label).then((high) => {
      high.userData = lod.userData
      lod.addLevel(high, 0)
      if (DESK_ON) drawThing(lod, shapeDrawn(lod))
      editor.drawLate(high)
    }).catch((error) => {
      console.warn(`[viewer] Failed high-detail semantic asset for ${label}:`, error)
    })

    parent.add(lod)
  }
}

function assignStableObjectIds(root: THREE.Object3D, scanId: string): void {
  const walk = (obj: THREE.Object3D, path: string): void => {
    const data = obj.userData as Record<string, unknown>
    data['scanId'] = data['scanId'] ?? scanId
    if (!data['objectId']) {
      const name = safeObjectToken(obj.name || obj.type || 'node')
      data['objectId'] = `${scanId}/${path}-${name}`
    }
    obj.children.forEach((child, index) => walk(child, path ? `${path}.${index}` : String(index)))
  }
  walk(root, '0')
}

/** The world's patches as this scan replays them (patchesForScan in src/shared/thing_tags.ts). */
function patchesForScan(scan: ScanManifest): EditPatch[] {
  return sharedPatchesForScan(world?.editPatches ?? [], scan)
}

/**
 * `patches` as one loaded scan's objects take them: patchesForScan, with each object patch under the id of the object it
 * edits (editTargetPatches, ./object-edits.ts). An old patch that named another node of an object is then that object's.
 */
function objectPatchesForScan(patches: readonly EditPatch[], scan: ScanManifest, root: THREE.Object3D): EditPatch[] {
  // One walk of the scan per object, however many patches name it.
  const ids = new Map<string, string | null>()
  return editTargetPatches(sharedPatchesForScan(patches, scan), scan.scanId, (targetId) => {
    let id = ids.get(targetId)
    if (id === undefined) {
      const found = findObjectByTargetId(root, targetId)
      id = found && found !== root ? stableObjectId(resolveEditTarget(found)) : null
      ids.set(targetId, id)
    }
    return id
  })
}

/**
 * What a person did across the Place (resolveEdits, src/shared/thing_tags.ts), read against every scan of it, so a
 * Thing's fields and place are those of all its sightings. `applying` is a scan being laid out before it is in
 * loadedScans.
 */
function resolvedEdits(applying?: { manifest: ScanManifest; root: THREE.Object3D }): ResolvedEdits {
  const scans = world?.scans ?? []
  const scenes = [...loadedScans.values()].filter((loaded) => loaded.loaded && loaded.manifest.scanId !== applying?.manifest.scanId)
  let editPatches: readonly EditPatch[] = world?.editPatches ?? []
  for (const { manifest, root } of applying ? [...scenes, applying] : scenes) editPatches = objectPatchesForScan(editPatches, manifest, root)
  return resolveEdits(
    { things: world?.things, thingObservations: world?.thingObservations, editPatches },
    !applying || scans.some((scan) => scan.scanId === applying.manifest.scanId) ? scans : [...scans, applying.manifest],
  )
}

/**
 * The labels, tags, notes, descriptions and facts a person set on the objects of one scan, keyed by the object's node. A
 * Thing's fields, from whichever scan they were set in, are on each of its objects.
 */
function resolvedFieldsByNode(root: THREE.Object3D, scan: ScanManifest, edits: ResolvedEdits): Map<THREE.Object3D, ResolvedThingTag> {
  const byNode = new Map<THREE.Object3D, ResolvedThingTag>()
  for (const object of edits.objects.values()) {
    if (object.scanId !== scan.scanId || Object.keys(object.tag).length === 0) continue
    const found = findObjectByTargetId(root, `${scan.scanId}:${object.name}:lod`) ?? findObjectByTargetId(root, object.name)
    // A patch naming a scan root is not replayed: a whole scan is not relabelled.
    if (found && found !== root) byNode.set(resolveEditTarget(found), object.tag)
  }
  return byNode
}

// ─── Where an object stands ─────────────────────────────────────────────────

/** A save that moved an object by less than this turned or resized it where it stands. */
const MOVE_EPSILON_M = 0.002

const toMm = (at: { x: number; y: number; z: number }): Vec3 =>
  ({ x: Math.round(at.x * 1000) / 1000, y: Math.round(at.y * 1000) / 1000, z: Math.round(at.z * 1000) / 1000 })

/** The point that says where an object stands: the middle of its box, or an added object's tip. In the scene's frame. */
function anchorOf(node: THREE.Object3D): THREE.Vector3 {
  node.updateWorldMatrix(true, true)
  const centre = node.userData['boxCentre'] as Vec3 | undefined
  if (centre) return node.localToWorld(new THREE.Vector3(centre.x, centre.y, centre.z))
  if (isUserObject(node)) return node.getWorldPosition(new THREE.Vector3())
  const box = new THREE.Box3().setFromObject(node)
  return box.isEmpty() ? node.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3())
}

/** An object's anchor in its scan's frame, to the millimetre. */
function anchorInScan(root: THREE.Object3D, node: THREE.Object3D): Vec3 {
  const at = anchorOf(node)
  return toMm(root.worldToLocal(at))
}

/** Notes where each object stands as saved, so that a save can tell a move from a turn or a resize. */
function noteSavedPlaces(root: THREE.Object3D, nodes: readonly THREE.Object3D[] = objectNodesOf(root)): void {
  for (const node of nodes) node.userData['savedAt'] = anchorInScan(root, node)
}

/** Where an object has been moved to since it was saved, in its scan's frame; null when it has not moved. */
function movedTo(root: THREE.Object3D, node: THREE.Object3D): Vec3 | null {
  const saved = node.userData['savedAt'] as Vec3 | undefined
  if (!saved) return null
  const at = anchorInScan(root, node)
  return Math.hypot(at.x - saved.x, at.y - saved.y, at.z - saved.z) > MOVE_EPSILON_M ? at : null
}

/**
 * Stands each object of a Thing a person put somewhere where they put it, wherever they did it (another scan's object,
 * the headset). An object moved here and not yet saved is left alone. `only` narrows it to one Thing.
 */
function standMovedThings(root: THREE.Object3D, scan: ScanManifest, edits: ResolvedEdits, only?: string): void {
  for (const node of objectNodesOf(root)) {
    const object = edits.objects.get(objectKey(scan.scanId, stableObjectId(node)))
    if (!object?.thingId || !object.position || (only && object.thingId !== only) || movedTo(root, node)) continue
    // A linked visit may have a pending turn or resize even when its centre has not moved.
    if (only && stitch?.isUnsaved(node)) continue
    if (!stoodFrom.has(node)) stoodFrom.set(node, node.position.clone())
    standAt(node, anchorOf(node), object.position)
    // The capture did not see it here (measure-area-tool.ts).
    node.userData['movedByHand'] = true
    noteSavedPlaces(root, [node])
    // This visit followed the saved Thing. A full replay reconciles its own baselines in redrawPatchedScans.
    if (only) stitch?.markSaved(node)
  }
}

function applyStoredPatches(root: THREE.Object3D, scan: ScanManifest): void {
  if (!world) return
  const patches = patchesForScan(scan)

  // The scan's placement is the matrix the world holds with the moves that still count replayed over it. An undone move, and the record
  // of its undo, are not replayed (replayedScanPlacement): the record carries a placement the server may since have replaced.
  applyMatrix(root, replayedScanPlacement(world.editPatches, scan))

  // A node stood where its Thing was moved goes back before the replay: that move may have been undone since.
  for (const node of objectNodesOf(root)) {
    const home = stoodFrom.get(node)
    if (!home) continue
    node.position.copy(home)
    node.updateWorldMatrix(false, true)
    delete node.userData['movedByHand']
    stoodFrom.delete(node)
  }

  // Objects people added by hand come first, so the patches that move, edit or delete them find them.
  for (const spec of userObjectsForScan(patches, scan.scanId)) {
    if (findObjectByTargetId(root, spec.targetId)) continue
    const marker = createUserObjectMarker(spec)
    if (ROOM_VIEW_ON || DESK_ON) drawThing(marker, shapeDrawn(marker))
    root.add(marker)
    baseOf(marker)
    keepLoadedTransform(marker)
  }

  for (const patch of patches) {
    if (patch.scope === 'thing') continue
    if (patch.scanId && patch.scanId !== scan.scanId) continue

    if (patch.scope === 'scan' && (patch.targetId === scan.filename || patch.scanId === scan.scanId)) continue

    if (patch.scope !== 'object') continue
    // The node the patch named. A move stays on it: the matrix is that node's own, saved while it was the node selected
    // (an old patch named the labelled node of an optimized GLB, and the LOD inside it keeps its dequantization transform).
    const target = findObjectByTargetId(root, patch.targetId)
    if (!target) continue

    // A whole scan is placed by a scan patch, which the server checks as a placement (and the right panel's reset, undo and
    // nudges all go through). An object patch that names the scan root moves it round that check, so it is not replayed.
    // Where the node sat before its first stored move, for the undo of that move (TAM-14).
    if (patch.transform?.matrix && target !== root) keepLoadedTransform(target)
    if (patch.transform?.matrix && target !== root) applyMatrix(target, patch.transform.matrix)
    // The patch state is kept on the node, so no visibility writer below shows a hidden object behind its back, and on the
    // object as a whole (its edit target). Not on the scan root: its visibility is the scan's checkbox and the timeline,
    // and a patch naming it is not replayed.
    if (typeof patch.visible === 'boolean' && target !== root) setObjectHidden(resolveEditTarget(target), !patch.visible)
  }

  // The fields, each object's own (its scan's) values with what the log resolved to laid over them. Then the objects of
  // a Thing a person moved, where they put it.
  const edits = resolvedEdits({ manifest: scan, root })
  for (const [node, tag] of resolvedFieldsByNode(root, scan, edits)) applyResolvedTag(node, tag)
  noteSavedPlaces(root)
  standMovedThings(root, scan, edits)
}

/** Keeps where `node` sits before the first patch moves it (loadedTransforms). A node already kept keeps its first. */
function keepLoadedTransform(node: THREE.Object3D): void {
  if (loadedTransforms.has(node)) return
  const transform = serializeTransform(node)
  if (transform) loadedTransforms.set(node, transform)
}

/**
 * Lays the saved fields over every object of one loaded scan again, then the fields still waiting to be saved, after
 * the world changed under it (a Things-tab relabel reaches every scan its Thing is in).
 */
function reapplyObjectFields(loaded: LoadedScan, edits: ResolvedEdits = resolvedEdits()): void {
  if (!loaded.loaded) return
  const resolved = resolvedFieldsByNode(loaded.root, loaded.manifest, edits)
  for (const node of objectNodesOf(loaded.root)) {
    applyResolvedTag(node, resolved.get(node))
    const staged = objectFields.get(objectFieldsKey(node))
    if (staged) applyObjectFields(node, staged)
    editor.syncFromUserData(node)
    refreshLabelFor(node)
  }
}

function collectLayerNodes(root: THREE.Object3D): Map<LayerType, Set<THREE.Object3D>> {
  const layers = new Map<LayerType, Set<THREE.Object3D>>()
  for (const type of LAYER_ORDER) layers.set(type, new Set())

  root.traverse((obj) => {
    const data = obj.userData as Record<string, unknown>
    const name = `${obj.name} ${data['tag'] ?? ''} ${data['label'] ?? ''}`.toLowerCase()

    const overlay = cameraOverlayLayer(obj)
    if (overlay) {
      addLayerNode(layers, overlay, obj)
      return
    }
    if (obj instanceof THREE.Points) {
      // The LiDAR depth layer is a point cloud of its own, tagged by the exporter (src/shared/lidar-glb.ts), and it is the
      // Depth layer, not the Point cloud: the feature points have their switch, and this has the Depth row's. No ray tests its
      // points, drawn or not: the picks, the measure tools and the add-object tool would each cost it a pass over up to a million.
      // A LiDAR or splat layer node (extras.layer, or a KHR_gaussian_splatting primitive) is in neither: it is its own row
      // under Scan layers (G4, ./scan-layers.ts).
      if (!scanLayerOf(obj, root)) addLayerNode(layers, pointsLayerOf(obj.userData), obj)
      leaveDepthOutOfRays(obj)
    } else if (obj instanceof THREE.Mesh) {
      // The runtime's room planes are the Planes layer, its meshes the Meshes layer (./scene-nodes.ts). The marker of an
      // object added by hand and a detected thing's box, wires and stand-ins are an object's meshes, whatever its label
      // says ("floor lamp"). Filed with the floors, which the editor starts hidden, a thing would never be drawn.
      const structure = sceneNodeOf(obj, root)
      if (structure) addLayerNode(layers, structure.type === 'xr_plane' ? 'floor' : 'mesh', obj)
      else if (isUserObject(obj) || data['label'] || hasLabelledAncestor(obj, root)) addLayerNode(layers, 'mesh', obj)
      else if (name.includes('floor')) addLayerNode(layers, 'floor', obj)
      else addLayerNode(layers, 'mesh', obj)
    } else if (obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      if (name.includes('camera') || name.includes('path')) addLayerNode(layers, 'cameraPath', obj)
    }
  })

  return layers
}

/**
 * The scan's feature point cloud: what the distance LOD thins, the HUD counts and the alignment checks fit. The LiDAR depth
 * layer is not in it. It is up to a million points under a switch of its own, and counting it here would change the
 * HUD's number and put it through a per-frame bounding box pass for a layer that starts hidden.
 */
function collectPoints(root: THREE.Object3D): THREE.Points[] {
  const points: THREE.Points[] = []
  root.traverse((obj) => {
    // The point cloud's points only: the Depth layer's have the Depth row's switch, and a scan layer's are sized, coloured
    // and switched under Scan layers (G4).
    if (obj instanceof THREE.Points && pointsLayerOf(obj.userData) === 'points' && !scanLayerOf(obj, root)) points.push(obj)
  })
  return points
}

function addLayerNode(
  layers: Map<LayerType, Set<THREE.Object3D>>,
  type: LayerType,
  obj: THREE.Object3D,
): void {
  layers.get(type)?.add(obj)
  obj.userData['layerType'] = type
}

/**
 * The camera layers of a scan: its path, frustums and RGB thumbnails, from its frame set. A scan with no frame set, an
 * empty one or one that cannot be read draws none of them. It used to get a hard-coded four-point path and four
 * frustums, drawn by default as if they were the capture trajectory (F-21); its Layers rows now say "no frames".
 */
function addDerivedCameraLayers(
  root: THREE.Object3D,
  scan: ScanManifest,
  layers: Map<LayerType, Set<THREE.Object3D>>,
): void {
  if (!scan.frameSetUrl) {
    scanFrames.set(scan.scanId, 'none')
    return
  }
  void addFrameObservationLayers(root, scan, layers).catch((error) => {
    console.warn(`[viewer] Frame observation load failed for ${scan.name}:`, error)
    scanFrames.set(scan.scanId, 'failed')
  })
}

async function addFrameObservationLayers(
  root: THREE.Object3D,
  scan: ScanManifest,
  layers: Map<LayerType, Set<THREE.Object3D>>,
): Promise<void> {
  const response = await withTransientRetry(() => fetch(withAccessToken(scan.frameSetUrl!)))
  if (!response.ok) throw await httpError(response)
  const payload = await response.json() as { frames?: FrameObservation[] }
  const frames = payload.frames ?? []
  if (frames.length === 0) {
    scanFrames.set(scan.scanId, 'none')
    return
  }
  scanFrames.set(scan.scanId, frames.length)

  // The camera path through every frame, then each frame's frustum from its own pinhole with its photo on the far
  // plane (./frame-photos.ts, wave 25 ticket 0003).
  const points = frames
    .map(frame => new THREE.Vector3(frame.pose.position.x, frame.pose.position.y, frame.pose.position.z))

  if (points.length >= 2) {
    const path = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(points),
      cameraPathMaterial.clone(),
    )
    path.name = `${scan.name} camera path`
    path.userData['scanId'] = scan.scanId
    path.userData['layerType'] = 'cameraPath'
    root.add(path)
    addLayerNode(layers, 'cameraPath', path)
  }

  // A frame set that arrives after its scan was unloaded (a Place switch) belongs to nothing on screen.
  if (loadedScans.get(scan.scanId)?.root !== root) return
  inventoryFrames.set(scan.scanId, frames.filter(frame => frame.scanId === scan.scanId && frame.rgbUrl))
  const frameLayers = buildFrameLayers(scan.name, frames, (rgbUrl, signal) => pictureUrl(rgbUrl, accessToken, signal))
  if (frameLayers) {
    scanFrameLayers.get(scan.scanId)?.dispose()
    scanFrameLayers.set(scan.scanId, frameLayers)
    for (const [group, type] of [[frameLayers.frustums, 'cameraFrustums'], [frameLayers.photos, 'rgbFrames']] as const) {
      group.userData['scanId'] = scan.scanId
      group.userData['layerType'] = type
      root.add(group)
      addLayerNode(layers, type, group)
    }
  }
  photoInventory.refresh()

  applyLayerVisibility()
}

function createCameraFrustumMesh(size: number, depth: number): THREE.LineSegments {
  const half = size * 0.5
  const vertices = [
    0, 0, 0, -half, -half, -depth,
    0, 0, 0, half, -half, -depth,
    0, 0, 0, half, half, -depth,
    0, 0, 0, -half, half, -depth,
    -half, -half, -depth, half, -half, -depth,
    half, -half, -depth, half, half, -depth,
    half, half, -depth, -half, half, -depth,
    -half, half, -depth, -half, -half, -depth,
  ]
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  const frustum = new THREE.LineSegments(geometry, cameraFrustumMaterial.clone())
  frustum.name = 'camera frustum'
  return frustum
}

/**
 * Adds the calibrated origin for scans with a real calibration. A GPS-only-placed
 * scan's local origin is just wherever AR tracking booted, not a marked physical
 * point, so drawing a decal there would mislead.
 *
 * The marker belongs on the calibration's reference point — the invariant every
 * calibration method (retired 3-point, one-tap, two-point) shares, since the
 * calibrated reference always maps to project-space zero. But it is a child of
 * the scan root, so it is positioned in the root's own coordinates, and those
 * are the AR *session* frame, not project space: the root carries
 * scan.localToWorld, the session-to-project transform M. Root-local (0,0,0) is
 * the session origin, which M sends to M's own translation, not to project
 * zero, so a marker left there is drawn away from the landmark (by the
 * landmark's distance from the session origin, for a rigid M). The point M does
 * send to zero is inverse(M)·(0,0,0), the landmark as it was tapped, and
 * sessionAnchorPositions() puts the marker there; once the root's matrix is
 * applied it lands on project zero, where a two-point Place's stored landmark
 * pin stands.
 *
 * That reads the calibration out of the scan's calibrated placement, the first
 * one the world file stored (calibratedLocalToWorld), and not out of
 * scan.localToWorld: saving a gizmo move overwrites localToWorld with the move
 * (applyPatchToWorld on the server), and a marker placed from the moved matrix
 * would stay on project zero instead of following the landmark. A scan from
 * before that field existed falls back to localToWorld, as this always did.
 *
 * In a georeferenced Place that field is the georeference's turn times the
 * session-to-project matrix (`Ry(180 - bearing) x M`, server/world/world_origin.ts),
 * and the pins are read from M alone (`sessionToProjectOfPlacement` takes the turn
 * off), or the heading marker lands metres from where the person tapped.
 *
 * The marker is the shared origin decal (`buildOriginDecal` in
 * src/world/origin-decal.ts), the one the scanner commits. Its heading arrow
 * runs from the landmark to the heading marker, both in the root's own
 * coordinates, so once the root's matrix is applied it ends on the red heading
 * pin. Only the two-point tier records a separation, so only it gets an arrow.
 *
 * No north yaw is passed here (unlike the live capture-side decal): the whole
 * root's own rotation may come from either calibration method or a
 * gizmo-drag override, so there's no single "true north" axis to derive
 * from it after the fact. The decal then draws no north tick, and its ring is
 * dimmed the way a decal without a compass fix always is.
 */
function addAnchorMarker(
  root: THREE.Object3D,
  scan: ScanManifest,
  layers: Map<LayerType, Set<THREE.Object3D>>,
): void {
  if (scan.calibrationStatus !== 'verified' && scan.calibrationStatus !== 'provisional') return
  // Only the two-point tier has a heading marker, so only it hands over a separation.
  // The tier is what the server's manifest reports (asCalibrationMethod in
  // server/calibration_fields.ts, which passes every tier a sidecar can carry
  // through); one it does not pass through reads as undefined here, and that scan
  // gets the decal without red pins.
  // A georeferenced scan's calibrated placement is the georeference's turn times its calibration, and the pins are read from the
  // calibration alone (the heading marker is a Place-frame point), so the turn is taken off first or the marker lands off the tap.
  const { landmark, headingMarker } = sessionAnchorPositions(
    sessionToProjectOfPlacement(
      scan.calibratedLocalToWorld ?? scan.localToWorld,
      placeFrameToSceneFor(world?.georeference, scan, currentProject?.spatialFrame),
    ),
    scan.calibrationMethod === 'two-point-ground' ? scan.calibrationSeparationM : null,
  )

  // The decal's group sits at the plan's origin, the landmark; the arrow points at the heading marker.
  const decal = buildOriginDecal(originDecalPlan(landmark, headingMarker, null), 'committed')
  decal.userData['scanId'] = scan.scanId
  root.add(decal)
  addLayerNode(layers, 'anchor', decal)

  // The pair this scan actually placed: the landmark at project zero and the
  // heading marker on +Z at the separation this session measured. Those are
  // project-space points and these pins are children of the root, so each sits
  // at the root-local point that localToWorld sends there — the same inverse as
  // the decal above — and not at (0,0,0) and (0,0,separation), which are
  // session coordinates and land somewhere else entirely.
  //
  // Red against the stored frame's white: both landmarks are project zero by
  // construction, so they coincide, and where the red heading pin sits away
  // from its white counterpart, that gap is the residual, at room scale.
  if (!headingMarker) return
  for (const [name, point] of [['landmark', landmark], ['heading marker', headingMarker]] as const) {
    const pin = buildAnchorPin(ANCHOR_ACTUAL_COLOR, `actual ${name} — ${scanShownName(scan)}`)
    pin.position.set(point.x, point.y, point.z)
    pin.userData['scanId'] = scan.scanId
    root.add(pin)
    addLayerNode(layers, 'anchor', pin)
  }
}

/** Red — where a scan's calibration actually put its two points. */
const ANCHOR_ACTUAL_COLOR = 0xff5c5c
/** White — where the Place's stored frame says those two points are. */
const ANCHOR_EXPECTED_COLOR = 0xffffff
const EXPECTED_PINS_NAME = 'expected calibration pins'

/**
 * Draw the Place's **stored** two-point frame as white pins.
 *
 * Added to `worldGroup` rather than to a scan root, because these belong to the
 * Place and not to any one scan — every scan root maps its own session onto the
 * same project space, so drawing them per scan would stack identical pins on
 * one spot.
 *
 * The positions are the stored frame's own: the landmark at project zero and
 * the heading marker on +Z at `separationM`. Those coordinates are tautological
 * in isolation — that is precisely why ticket 0007 uses photos as the
 * re-acquisition aid — but they are not tautological *against a scan*, which is
 * the whole point of drawing both here.
 *
 * They are in the Calibration anchors layer all the same, and
 * `globalLayerVisible.anchor` is their one switch — the red pins' as well. It is
 * applied when the group is built and again by applyLayerVisibility(), which
 * reaches the group by name. It is deliberately in no scan's `layerNodes`: that
 * map is per scan and follows that scan's visibility, and the Place's pins are
 * not any scan's. Unswitched, the layer's off-by-default state hid the red pins
 * and left their white counterparts alone on screen.
 */
function refreshExpectedAnchorPins(): void {
  if (!worldGroup) return
  for (const previous of worldGroup.children.filter((child) => child.name === EXPECTED_PINS_NAME)) {
    worldGroup.remove(previous)
    // Every refresh of the Place redraws these, so the removed pins' buffers are freed, not left to accumulate.
    disposeDetachedRoot(previous)
  }

  const frame = currentProject?.spatialFrame
  if (frame?.method !== 'two-point-ground') return
  // A stored frame whose points are not three finite numbers each draws nothing. It must not throw: this runs
  // inside the refresh that re-reads the Place, and a throw here would stop new scans from streaming in.
  if (![frame.landmark, frame.headingMarker].every((p) => p && [p.x, p.y, p.z].every(Number.isFinite))) return

  const group = new THREE.Group()
  group.name = EXPECTED_PINS_NAME
  // They stay white and whole in every look.
  group.userData['overView'] = true
  group.visible = globalLayerVisible.anchor
  for (const [name, point] of [['landmark', frame.landmark], ['heading marker', frame.headingMarker]] as const) {
    const pin = buildAnchorPin(ANCHOR_EXPECTED_COLOR, `expected ${name}`)
    pin.position.set(point.x, point.y, point.z)
    group.add(pin)
  }
  // The stored points are Place-frame points: in a georeferenced world the scene is turned from the Place frame by the georeference.
  if (world?.georeference) applyMatrix(group, placeFrameToScene(world.georeference))
  worldGroup.add(group)
}

function buildDetectionBounds(
  root: THREE.Object3D,
  scanId: string,
  layers: Map<LayerType, Set<THREE.Object3D>>,
): void {
  // Bounds attach to the mesh, not the labelled node: after optimization the
  // mesh carries a dequantization transform, and a wire parented above it would
  // render in quantized space — a box in the wrong place, at the wrong scale.
  for (const { node, mesh } of collectDetections(root)) addDetectionBounds(node, mesh, scanId, layers)
}

/** The bounds wire and sample points of one detection, on its mesh, in the Detected objects layer. */
function addDetectionBounds(
  node: THREE.Object3D,
  mesh: THREE.Mesh,
  scanId: string,
  layers: Map<LayerType, Set<THREE.Object3D>>,
): void {
  const data = node.userData as Record<string, unknown>

  const edges = new THREE.EdgesGeometry(mesh.geometry, 15)
  const wire = new THREE.LineSegments(edges, boundEdgeMaterial.clone())
  // The editor colours it by what the thing is, here and after a rename (SceneEditor.setMode, syncFromUserData).
  wire.userData['kindOutline'] = true
  wire.name = `${node.name || data['label']} detection bounds`
  wire.renderOrder = 2
  wire.userData['scanId'] = scanId
  wire.userData['layerType'] = 'detections'
  mesh.add(wire)
  detectionBoundsObjects.push(wire)
  addLayerNode(layers, 'detections', wire)

  const positionAttr = mesh.geometry.attributes['position']
  if (positionAttr instanceof THREE.BufferAttribute) {
    const step = Math.max(1, Math.floor(positionAttr.count / 200))
    const verts: number[] = []
    for (let i = 0; i < positionAttr.count; i += step) {
      verts.push(positionAttr.getX(i), positionAttr.getY(i), positionAttr.getZ(i))
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
    const points = new THREE.Points(geometry, boundPointMaterial.clone())
    points.name = `${node.name || data['label']} detection samples`
    points.renderOrder = 2
    points.userData['scanId'] = scanId
    points.userData['layerType'] = 'detections'
    mesh.add(points)
    detectionBoundsObjects.push(points)
    addLayerNode(layers, 'detections', points)
  }
}

function createSemanticLabels(root: THREE.Object3D, scanId: string): void {
  root.traverse((obj) => {
    const data = obj.userData as Record<string, unknown>
    if (!data['label']) return
    // One label per detected object, not one per level of detail.
    // upgradeSemanticMeshes() wraps each labelled mesh in a THREE.LOD and copies
    // the mesh's userData — label included — onto the LOD and onto every proxy
    // level it adds. Labelling all of them stacked three pills on each object at
    // three slightly different projected positions, and because the high-detail
    // level attaches asynchronously (assets.ts:18 resolves on a timer) their DOM
    // order — and so which pill painted on top — differed from run to run.
    if (hasLabelledAncestor(obj, root)) return
    // The text is the object's node's (its LOD's, which the patches and the right panel change); the chip stays anchored
    // on the labelled node, where it always was.
    const target = resolveEditTarget(obj)
    createLabel(chipText(target), obj.getWorldPosition(new THREE.Vector3()), {
      object: obj,
      scanId,
      layerType: 'labels',
      target,
    })
  })
}

/** A chip's text: the object's label, and the vision model's confidence when it has one. */
function chipText(target: THREE.Object3D): string {
  const data = target.userData as Record<string, unknown>
  const label = String(data['label'] ?? target.name)
  const confidence = typeof data['confidence'] === 'number' ? ` ${Math.round(data['confidence'] * 100)}%` : ''
  return `${label}${confidence}`
}

/** Rewrites the chips of one object after its label changed. */
function refreshLabelFor(target: THREE.Object3D): void {
  for (const label of labels) {
    if (label.target !== target) continue
    label.text = chipText(target)
    label.el.textContent = label.text
  }
  marksStale = true
}

// ─── Selection and edit patches ──────────────────────────────────

/** Makes a scan the one the jobs and the layers are about. Its page opens only when somebody picked it (`openScan`). */
/** `byOpening`: the editor picks the newest scan as the place opens, not someone (openingScanId). */
function selectScan(scanId: string, focus: boolean, byOpening = false): void {
  // Gating the whole selection on the 3D scene having loaded left every
  // freshly-ingested scan permanently unselectable: registerSessionScan()
  // gives video/photo-ingest scans a synthetic filename that never lands on
  // disk (scan_id.ts), so their GLB 404s and loadedScans never gets a
  // `loaded: true` entry for them — clicking such a scan did nothing at all,
  // and job queueing (queueGuidedWorkflow) requires selectedScanId to be set.
  // Only the operations below that need actual geometry (camera focus,
  // transform gizmo, inspector) are gated on a loaded scan now; everything
  // else — selection state, panels, and job queueing — only needs the scan
  // to exist in the manifest.
  if (!world?.scans.some(scan => scan.scanId === scanId)) return
  const loaded = loadedScans.get(scanId)

  document.querySelectorAll('.scan-item').forEach(el => el.classList.remove('active'))
  scanItems.get(scanId)?.classList.add('active')
  selectedScanId = scanId
  openingScanId = byOpening ? scanId : null
  renderPhotosIfShown()

  if (loaded?.loaded) {
    selectedTransformTarget = loaded.root
    // Keep editor.selectedObject in sync the same way selectEditableObject() does —
    // handlers like the category chips read it directly and without this a whole-scan
    // selection made from the scan list (as opposed to a 3D-view pick) left it null.
    editor.selectObject(loaded.root)
    attachTransformTarget(loaded.root)
    syncThingForms(null)
    if (focus) fitCamera(loaded.root)
  } else {
    // No geometry to show yet (still processing, or a session-backed scan
    // whose synthetic filename never gets a real GLB). Drop any 3D-object
    // selection left over from a previously-selected loaded scan instead of
    // leaving the panel and the gizmo pointed at it under the new scan's name.
    selectedTransformTarget = null
    editor.clearSelection()
    detachTransformTarget()
    syncThingForms(null)
  }
  void refreshQualityPanel(scanId)
  void refreshLingBotMapPanel(scanId)
  void refreshFloorPlanPanel(scanId)
  void refreshSplatLayerPanel(scanId)
  void refreshPanopticPanel(scanId)
  scanLayers.render()
  applyLayerVisibility()
  renderSenseNovaPanel()
  renderJobTypeHint()
  if (PLACE_COMPOSER_ENABLED) renderPlacesPanel()
  refreshPanel()
}

// ─── Map-quality headline (per-scan tier + processing state) ──────────────────

/**
 * Render the "Map Quality" headline for the selected scan: a Preview →
 * Reconstructed → Photoreal stepper lit by which artifacts exist, plus a
 * single processing line when a quality-relevant world job is in flight for
 * this scan. Reuses the same manifest fetches the detailed sections use — it
 * prefers already-cached overlay/layer state and otherwise reads just the
 * manifests (no heavy PLY loads) so the badge lights up fast.
 */
async function refreshQualityPanel(scanId: string): Promise<void> {
  const stepper = document.getElementById('quality-stepper')
  if (!stepper) return
  const scan = world?.scans.find(s => s.scanId === scanId)
  if (!scan) return

  // Processing line first — it doesn't depend on the (async) manifest reads.
  renderQualityProcessing(scanId)

  const [reconstructedOk, splat] = await Promise.all([
    isReconstructedOk(scan),
    readSplatState(scan),
  ])
  // A later selection may have superseded this async read.
  if (selectedScanId !== scanId) return

  const { tier, nextStep } = computeQualityTier({ reconstructedOk, splatOk: splat === 'ok', splatPoor: splat === 'poor', photoState: splat })
  renderQualityStepper(tier)

  const blurb = document.getElementById('quality-blurb')
  if (blurb) blurb.textContent = qualityBlurb(tier, refusedSplatScans.has(scanId))
  const next = document.getElementById('quality-next')
  if (next) {
    next.textContent = nextStep ?? ''
    next.hidden = !nextStep
  }

  void renderReconstructionVerdict(scan)
}

/**
 * Say whether the camera actually tracked through this capture, under the tier.
 *
 * The tier cannot answer that: it lights "Reconstructed" (and then "Photoreal")
 * off the *presence* of an `ok` manifest, and a COLMAP run that registers 3 of
 * 17 keyframes with one triangulated point is `ok` too — it ran every step and
 * exited 0. That solve and a 32-of-32 one rendered the same three words here
 * until the verdict landed on the manifest, which is the specific gap this
 * fills.
 *
 * Fire-and-forget on purpose: the verdict is one extra sentence, and the
 * stepper above must not wait on it to light up.
 */
async function renderReconstructionVerdict(scan: ScanManifest): Promise<void> {
  const box = document.getElementById('quality-verdict')
  const headline = document.getElementById('quality-verdict-headline')
  const detail = document.getElementById('quality-verdict-detail')
  if (!box || !headline || !detail) return

  const hide = () => { box.hidden = true; box.removeAttribute('data-tone') }
  if (!scan.sessionId) return hide()

  const read = await readReconstructionQuality(
    scan.sessionId,
    (url) => fetch(withAccessToken(optionalManifest(url))),
  )
  // A later selection may have superseded this async read, exactly as in
  // refreshQualityPanel — otherwise a slow fetch for scan A paints its verdict
  // over scan B.
  if (selectedScanId !== scan.scanId) return

  // No manifest is the ordinary case, not a failure: a scan whose poses came
  // from the device's own tracker never runs the solver, and gets no line. A
  // server with no route for the manifest, or a read that failed, gets one that
  // says nothing is known, rather than passing for that ordinary case (F-22).
  const verdict = reconstructionVerdictFor(read)
  if (!verdict) return hide()

  headline.textContent = verdict.headline
  detail.textContent = verdict.detail
  box.dataset['tone'] = verdict.tone
  box.hidden = false
}

/** True when the scan's LingBot-Map reconstruction manifest exists and is ok. */
async function isReconstructedOk(scan: ScanManifest): Promise<boolean> {
  const cached = lingbotOverlays.get(scan.scanId)
  if (cached) return cached.manifest.status === 'ok'
  if (!scan.sessionId) return false
  try {
    const resp = await fetch(withAccessToken(optionalManifest(
      `/sessions/${encodeURIComponent(scan.sessionId)}/lingbot-map.manifest.json`)))
    if (!resp.ok || resp.status === 204) return false
    const m = await resp.json() as { status?: string }
    return m.status === 'ok'
  } catch {
    return false
  }
}

/** What of the open Place a splat's fit is placed through (./splat-layer.ts, `resolveSplatPlacement`). */
function splatPlace(): SplatPlace {
  return { georeference: world?.georeference, spatialFrame: currentProject?.spatialFrame }
}

/** What the scan's trained-splat manifest says; 'none' when there is no usable one to read. */
async function readSplatState(scan: ScanManifest): Promise<SplatState> {
  const cached = scanSplatLayers.get(scan.scanId)
  if (cached) return splatState(cached.manifest)
  try {
    const resp = await fetchScanFile(splatManifestUrl(scan))
    if (!resp.ok || resp.status === 204) return 'none'
    return splatState(await resp.json())
  } catch {
    return 'none'
  }
}

function renderQualityStepper(current: QualityTier): void {
  const stepper = document.getElementById('quality-stepper')
  if (!stepper) return
  const currentIdx = QUALITY_TIERS.indexOf(current)
  stepper.innerHTML = ''
  for (let i = 0; i < QUALITY_TIERS.length; i++) {
    const tier = QUALITY_TIERS[i]!
    const step = document.createElement('div')
    step.className = 'quality-step'
    step.dataset['tier'] = tier
    step.setAttribute('role', 'listitem')
    if (i <= currentIdx) step.classList.add('reached')
    if (i === currentIdx) {
      step.classList.add('current')
      step.setAttribute('aria-current', 'step')
    }
    step.innerHTML = `
      <div class="quality-step-label">${escHtml(QUALITY_TIER_LABELS[tier])}</div>
    `
    stepper.appendChild(step)
  }
}

/**
 * Show a single "Improving your scan — <friendly>…" line when a
 * quality-relevant world job for this scan is queued/processing; hide it
 * otherwise. A job with no scanId is treated as world-wide (applies to the
 * selected scan too).
 */
function renderQualityProcessing(scanId: string): void {
  const line = document.getElementById('quality-processing')
  const text = document.getElementById('quality-processing-text')
  if (!line || !text) return
  const active = (world?.jobs ?? []).find(job =>
    (job.status === 'queued' || job.status === 'processing')
    && (!job.scanId || job.scanId === scanId)
    && jobProcessingLabel(job.type) !== null)
  if (!active) {
    line.hidden = true
    text.textContent = ''
    return
  }
  text.textContent = `Improving your scan — ${jobProcessingLabel(active.type)}…`
  line.hidden = false
}

// Test hook: lets Playwright inject a queued job and re-render the headline
// without spinning up a GPU trainer. It writes a fake job into the world on
// screen, so it exists only behind the dev-and-?mock=editor gate.
if (TEST_HOOKS_ENABLED) {
  (window as unknown as { __quality: { injectJob: (type: WorldJobType, scanId: string | null) => void } })
    .__quality = {
      injectJob(type, scanId) {
        if (!world) return
        world.jobs.unshift({
          jobId: `test-${Date.now()}`,
          worldId: world.worldId,
          type,
          status: 'queued',
          scanId: scanId ?? undefined,
          capabilities: [],
          payload: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        renderWorldPanel()
      },
    }
}

/** The section's LAS downloads for `scan`; `lingbotPoints` is 0 until a ready reconstruction has been loaded. */
function showLasDownloads(scan: ScanManifest | null, lingbotPoints: number): void {
  // The tagged files are the scan's GLB with its tags. A scan the server is still building has none to give. The server
  // keeps it 'processing' until that GLB is on disk (readyStatusFor in server/main.ts). A LingBot-Map cloud or a splat is
  // a layer beside it, not the GLB, so a finished job alone (scanBuilt) doesn't mean there is one.
  const built = !!world && !!scan && scanFileReady(scan, world.jobs)
  const located = document.getElementById('located-downloads')
  if (located) {
    located.hidden = !world || !scan || scansRefused || !built || !objectEarthFrame(world,scan)
    for (const [id,path,ext] of [['scan-earth-glb','tagged.glb?includeGeoPose=1','located.glb'],['scan-earth-json','objects.geojson','geojson']] as const) {
      const a = document.querySelector<HTMLAnchorElement>('#'+id)!
      if (located.hidden || !world || !scan) { a.removeAttribute('href'); continue }
      a.href = signedHref(`/worlds/${encodeURIComponent(world.shareSlug)}/scans/${encodeURIComponent(scan.scanId)}/${path}`,accessToken)
      a.download = (scan.name || scan.scanId) + '.' + ext
    }
  }
  showBlenderDownload(built && !accessToken && !scansRefused && canEdit() ? world?.shareSlug ?? null : null, scan?.scanId ?? null)
  const tagged = document.getElementById('scan-tagged-glb') as HTMLAnchorElement | null
  if (tagged) {
    tagged.hidden = !scan || !world || scansRefused || !built
    if (scan && world && !scansRefused && built) {
      tagged.href = signedHref(`/worlds/${encodeURIComponent(world.shareSlug)}/scans/${encodeURIComponent(scan.scanId)}/tagged.glb`, accessToken)
      tagged.download = `${scan.name || scan.scanId}.tagged.glb`
    } else tagged.removeAttribute('href')
  }
  showPointCloudLasLinks(
    {
      lingbot: document.getElementById('lingbot-map-download-las') as HTMLAnchorElement | null,
      live: document.getElementById('live-cloud-download-las') as HTMLAnchorElement | null,
      note: document.getElementById('point-cloud-las-note'),
    },
    scan,
    lingbotPoints,
    (url) => signedHref(url, accessToken),
    scansRefused,
  )
}

/**
 * The selected scan's downloads again, as they stand now. The server finishing its GLB changes the scan's status while
 * the section is open. Nothing else draws them until the scan is picked again.
 */
function redrawScanDownloads(): void {
  const scan = world?.scans.find((one) => one.scanId === selectedScanId) ?? null
  const overlay = scan ? lingbotOverlays.get(scan.scanId) : undefined
  showLasDownloads(scan, overlay?.manifest.status === 'ok' ? overlay.pointCount : 0)
}

/** The scan's LingBot-Map dots and path, read once and put in the scene. Null when none were made. */
async function loadModelDots(scan: ScanManifest): Promise<LingBotMapOverlay | null> {
  const here = lingbotOverlays.get(scan.scanId)
  if (here) {
    standModelDots(scan.scanId)
    return here
  }
  const gen = worldGen
  const overlay = await fetchLingBotMapArtifacts(scan, (url) => fetch(withAccessToken(optionalManifest(url))))
  if (!overlay) return null
  // Another place was opened, or the same dots were asked for twice.
  const first = lingbotOverlays.get(scan.scanId)
  if (gen !== worldGen || first) {
    disposeOverlayGeometry(overlay.pointsGroup)
    disposeOverlayGeometry(overlay.pathGroup)
    return first ?? null
  }
  lingbotOverlays.set(scan.scanId, overlay)
  overlay.pointsGroup.visible = lingbotShowPoints
  overlay.pathGroup.visible = lingbotShowPath
  standModelDots(scan.scanId)
  // Asked for over the solid home while they loaded, they take its place.
  if (homeOn && lingbotShowPoints && overlay.manifest.status === 'ok') {
    lookAsked = 'model'
    drawLook('model')
  } else applyLayerVisibility()
  return overlay
}

/**
 * Puts a scan's model dots under its root as it is now. Show can read them before the scan's 3D file has come, and the
 * root that file brings replaces the one they were under (integrateScanRoot).
 */
function standModelDots(scanId: string): void {
  const overlay = lingbotOverlays.get(scanId)
  const loaded = loadedScans.get(scanId)
  if (!overlay || !loaded || overlay.pointsGroup.parent === loaded.root) return
  loaded.root.add(overlay.pointsGroup, overlay.pathGroup)
}

async function refreshLingBotMapPanel(scanId: string): Promise<void> {
  const status = document.getElementById('lingbot-map-status')
  const stats = document.getElementById('lingbot-map-stats')
  if (!status || !stats) return
  const scan = world?.scans.find(s => s.scanId === scanId)
  // The live cloud is known from the scan's record; the LingBot-Map one only once it has been loaded, below.
  showLasDownloads(scan ?? null, 0)
  if (!scan) {
    status.textContent = 'Select a scan to see its LingBot-Map reconstruction.'
    stats.textContent = ''
    return
  }
  if (!scan.sessionId) {
    status.textContent = 'This scan has no streamed keyframes — start keyframe streaming first.'
    stats.textContent = ''
    return
  }
  let overlay = lingbotOverlays.get(scanId)
  if (!overlay) {
    status.textContent = 'Loading LingBot-Map artifacts…'
    const gen = worldGen
    try {
      const fetched = await loadModelDots(scan)
      if (gen !== worldGen) return
      if (!fetched) {
        status.textContent = 'Nothing reconstructed for this scan yet — its dense points and camera path appear here once the keyframes it streamed have been processed.'
        stats.textContent = ''
        return
      }
      overlay = fetched
    } catch (e) {
      if (gen !== worldGen) return
      console.error('[viewer] lingbot-map fetch failed:', e)
      status.textContent = `Failed to load LingBot-Map artifacts: ${e instanceof Error ? e.message : String(e)}`
      stats.textContent = ''
      return
    }
  }
  const m = overlay.manifest
  // Not for a scan that was left while this loaded: its file must not be offered under another scan. The scan is read
  // again, as a world refresh during the load can have replaced the record read above with a newer status.
  if (selectedScanId === scanId) redrawScanDownloads()
  if (m.status === 'ok') {
    status.textContent = `Reconstruction ready — ${overlay.pointCount.toLocaleString()} points, ${overlay.poseCount.toLocaleString()} poses.`
    stats.textContent = m.elapsedMs ? `Run took ${(m.elapsedMs / 1000).toFixed(1)}s on ${m.frameCount ?? '?'} frames.` : ''
  } else if (m.status === 'skipped') {
    status.textContent = `Skipped: ${m.skippedReason ?? 'no reason given'}`
    stats.textContent = ''
  } else {
    status.textContent = `LingBot-Map error: ${m.error ?? 'unknown'}`
    stats.textContent = ''
  }
}

function setLingBotPointsVisible(visible: boolean): void {
  lingbotShowPoints = visible
  for (const overlay of lingbotOverlays.values()) overlay.pointsGroup.visible = visible
}

function setLingBotPathVisible(visible: boolean): void {
  lingbotShowPath = visible
  for (const overlay of lingbotOverlays.values()) overlay.pathGroup.visible = visible
}

// ─── Floor plan (floor-plan job output) ───────────────────────────────────────

/** The scan the Floor plan section describes, so a switch to another scan clears it before that scan's read. */
let floorPlanPanelScanId: string | null = null
/**
 * Counts the section's reads, so only the latest one is shown. A finished job's refresh can start after a selection's
 * and land before it, and a pick in the scene changes the selected scan without starting a read at all.
 */
let floorPlanReads = 0

/**
 * The Floor plan section for the selected scan: the manifest's numbers, the drawing as a preview, and the
 * downloads (./floor-plan-layer.ts says what each answer reads as). A scan with no plan yet is the ordinary state, and
 * Generate queues one.
 */
async function refreshFloorPlanPanel(scanId: string): Promise<void> {
  const status = document.getElementById('floor-plan-status')
  if (!status) return
  const scan = world?.scans.find(s => s.scanId === scanId)
  if (!scan) {
    floorPlanPanelScanId = null
    floorPlanReads++
    status.textContent = scanPanelIdleText.get('floor-plan-status') ?? ''
    setText('floor-plan-stats', '')
    showFloorPlanFiles(null)
    return
  }
  if (floorPlanPanelScanId !== scanId) {
    // The last scan's plan must not stand under this one while its read is in flight.
    floorPlanPanelScanId = scanId
    status.textContent = 'Reading this scan\'s floor plan…'
    setText('floor-plan-stats', '')
    showFloorPlanFiles(null)
  }
  const gen = worldGen
  const readNumber = ++floorPlanReads
  // Revalidated rather than taken from the copy the route lets a browser keep for five minutes: this runs again when a
  // floor-plan job finishes, and must show that run.
  const read = await readFloorPlanManifest(scan, (url) => fetchScanFile(url, { cache: 'no-cache' }))
  // A later read, or a Place switch, has superseded this one.
  if (gen !== worldGen || readNumber !== floorPlanReads) return
  const view = floorPlanPanelView(read)
  // An app reads the drawing itself (src/shared/server-picture.ts), and does so before any of this read is shown.
  const drawing = view.planVersion !== null ? await pictureUrl(scanFilePath(floorPlanSvgUrl(scan, view.planVersion), scanAccess()), accessToken) : null
  if (gen !== worldGen || readNumber !== floorPlanReads) return freePicture(drawing)
  status.textContent = view.status
  setText('floor-plan-stats', view.stats)
  showFloorPlanFiles(view.planVersion !== null && read.state === 'found'
    ? { scan, version: view.planVersion, drawing, manifest: read.value }
    : null)
}

/** Show the drawing and its available downloads together, or clear the previous selection. `drawing` is null when it couldn't be read. */
function showFloorPlanFiles(plan: { scan: ScanManifest; version: string; drawing: string | null; manifest: FloorPlanManifest } | null): void {
  const review = document.getElementById('btn-floor-plan-review') as HTMLButtonElement | null
  if (review) {
    review.hidden = !plan || plan.manifest.units !== 'm' || !!accessToken || scansRefused
    review.onclick = !plan ? null : async () => {
      const current = () => floorPlanPanelScanId === plan.scan.scanId && canEdit() && !scansRefused && !accessToken
      if (!current() || review.disabled) return
      review.disabled = true
      try {
        const [{ reviewFloorPlan }, response] = await Promise.all([
          import('./floor-plan-review.ts'), fetchScanFile(floorPlanJsonUrl(plan.scan, plan.version), { cache: 'no-cache' }),
        ])
        await reviewFloorPlan(response, plan.scan.filename, current)
      } catch (error) {
        if (current()) setText('floor-plan-status', errorMessage(error))
      } finally {
        review.disabled = false
      }
    }
  }
  const preview = document.getElementById('floor-plan-preview')
  const image = document.getElementById('floor-plan-preview-img') as HTMLImageElement | null
  const svgLink = document.getElementById('floor-plan-download-svg') as HTMLAnchorElement | null
  const jsonLink = document.getElementById('floor-plan-download-json') as HTMLAnchorElement | null
  const dxfLink = document.getElementById('floor-plan-download-dxf') as HTMLAnchorElement | null
  const authorize = (path: string) => signedHref(scanFilePath(path, scanAccess()), accessToken)
  showFloorPlanDxfLink(dxfLink, plan, authorize)
  const ifc = document.getElementById('floor-plan-download-ifc') as HTMLAnchorElement | null
  if (ifc) {
    // A server without the scan-tags interpreter can't write IFC, and the browser would save nothing.
    const offered = plan?.manifest.units === 'm' && !scansRefused && ifcExport !== false
    ifc.hidden = !offered
    if (offered) ifc.href = signedHref(`/scans/${encodeURIComponent(plan.scan.filename)}/floor-plan.ifc`, '')
    else ifc.removeAttribute('href')
  }
  if (preview) preview.hidden = !plan
  for (const link of [svgLink, jsonLink]) {
    if (!link) continue
    link.hidden = !plan
    if (!plan) {
      link.removeAttribute('href')
      link.removeAttribute('download')
    }
  }
  if (!plan) {
    if (image) dropPicture(image)
    return
  }
  if (image) showPicture(image, plan.drawing)
  if (svgLink) {
    svgLink.href = authorize(floorPlanSvgUrl(plan.scan, plan.version))
    svgLink.setAttribute('download', floorPlanDownloadName(plan.scan, 'svg'))
  }
  if (jsonLink) {
    jsonLink.href = authorize(floorPlanJsonUrl(plan.scan, plan.version))
    jsonLink.setAttribute('download', floorPlanDownloadName(plan.scan, 'json'))
  }
}

/**
 * A job queued once its server is back: a panel line still saying it was not sent (unsentLine) is drawn again, as when its
 * job finishes. Any other line is the panel's own and stays.
 */
function redrawIfUnsent(statusId: string, redraw: (scanId: string) => Promise<void>, scanId: string): void {
  const shown = document.getElementById(statusId)?.textContent
  if ([false, true].some((signIn) => shown === unsentLine(roomServerName(), { queued: [], signIn }))) void redraw(scanId)
}

async function queueFloorPlanJob(): Promise<void> {
  if (!world) return
  if (!selectedScanId) {
    setText('floor-plan-status', 'Select a scan first, then generate its floor plan.')
    return
  }
  // Asked of the server itself, as queueJob asks: a job is queued now or not at all (JobRequestUnsent).
  const response = await reached(fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
    body: JSON.stringify(buildFloorPlanJobRequest(selectedScanId)),
  }))
  if (!response.ok) throw await refusalError(response)
  const job = await response.json() as WorldJob
  if (!world.jobs.some((existing) => existing.jobId === job.jobId)) world.jobs.unshift(job)
  renderWorldPanel()
  if (selectedScanId) redrawIfUnsent('floor-plan-status', refreshFloorPlanPanel, selectedScanId)
  flashButton('btn-floor-plan', 'Queued')
  setTimeout(() => { void refreshJobs() }, 1000)
}

// ─── Trained splat layer (splat-train job output) ─────────────────────────────

/** What can hang under the root of a scan with no GLB (ensureScanRootInWorld). */
type DrawnWithoutGlb = 'splat' | 'person' | 'objects'

/** What the row of a scan with no GLB says it has. */
const DRAWN_WITHOUT_GLB: Record<DrawnWithoutGlb, string> = {
  splat: 'Photoreal splat only — no mesh geometry for this scan.',
  person: '4D person only. No mesh geometry for this scan.',
  objects: 'Placed objects only. No mesh geometry for this scan.',
}

/** Which of them the row names when the scan has more than one: the first. */
const DRAWN_ORDER = Object.keys(DRAWN_WITHOUT_GLB) as DrawnWithoutGlb[]

/**
 * Give a splat somewhere in the *scene* to hang from, even when the scan has no
 * GLB.
 *
 * `loadScanIntoWorld` handles a 404 on `scan.glbUrl` by parking the scan on a
 * **detached** `THREE.Group`; `integrateScanRoot` is what calls
 * `worldGroup.add(root)`, and it only runs on the success path. That is right
 * for a scan with nothing to show, and it silently swallowed the one scan that
 * did. Measured in this editor on 2026-08-29 against the fixture session
 * `sess-video-20260830-033839` — a 37.5 MB trained splat, 246,838 gaussians,
 * `/scans/sess-video-20260830-033839.glb` → 404: the panel said "Trained splat
 * ready — 246,838 gaussians", "Show trained splat" ticked on, and the viewport
 * stayed empty, because `loadedScan.root.add(mesh)` had parented it to that
 * orphan group. Nothing errored. That is the worst version of this bug — the UI
 * reports success for a mesh nobody can see.
 *
 * A splat-only scan is a real scan, not a broken one: video and photo ingest
 * both reach Photoreal without ever producing a GLB. So adopt the orphan root
 * rather than refuse it, stamping the same identity/placement `integrateScanRoot`
 * puts on a GLB root — minus its GLB-derived layer collection, which has nothing
 * to collect from here.
 *
 * `loaded` is set true deliberately, and it is the one field worth arguing
 * about. It gates two things that must now be true: `integrateScanRoot` removes
 * `previous.root` from `worldGroup` only when `previous.loaded` — with false,
 * a GLB arriving later would leave this root in the scene forever alongside the
 * new one — and `loadScanIntoWorld`'s catch keeps a live root only when
 * `previous.loaded`, which is exactly what a re-load failure should do here.
 * The field means "this scan has a root in the world", not "a GLB parsed". `glb` says
 * that, and is false here.
 *
 * `drawn` is what the caller hangs under the root, which the scan's row names. A
 * splat that comes after placed objects is named in their place. With none, the row
 * keeps what it said.
 */
function ensureScanRootInWorld(scan: ScanManifest, drawn?: DrawnWithoutGlb): THREE.Group | null {
  if (!worldGroup) return null
  const existing = loadedScans.get(scan.scanId)
  if (existing?.root.parent) {
    if (drawn && !existing.glb && (!existing.drawn || DRAWN_ORDER.indexOf(drawn) < DRAWN_ORDER.indexOf(existing.drawn))) {
      loadedScans.set(scan.scanId, { ...existing, drawn })
      setScanStatus(scan.scanId, DRAWN_WITHOUT_GLB[drawn])
    }
    return existing.root
  }

  const root = existing?.root ?? new THREE.Group()
  root.name = scan.name || scan.filename
  root.userData['scanId'] = scan.scanId
  root.userData['filename'] = scan.filename
  root.userData['scope'] = 'scan-root'
  root.userData['objectId'] = scan.scanId
  applyMatrix(root, scan.localToWorld)
  assignStableObjectIds(root, scan.scanId)
  worldGroup.add(root)

  // NOT `existing.visible`. The orphan record `loadScanIntoWorld` leaves behind
  // on a 404 carries `visible: false`, and that is bookkeeping for "there is
  // nothing to show", not a choice anyone made. Inheriting the false made the
  // adopted root `root.visible = false`: the splat mesh loaded, attached and
  // reported "ready" with its own toggle on, and the viewport was still empty.
  // So Show's choice of scans, which is what a person sees and can change, is
  // the source of truth.
  const visible = scanChosen(scan)
  const offFloor = outsideDeskFloor(scan)
  root.visible = scanRendered({ visible, offFloor })
  loadedScans.set(scan.scanId, {
    offFloor,
    manifest: scan,
    root,
    layerNodes: existing?.layerNodes ?? new Map(),
    points: existing?.points ?? [],
    visible,
    loaded: true,
    glb: false,
    ...(drawn ? { drawn } : {}),
  })
  // The list still carries loadScanIntoWorld's "No geometry yet — ingested,
  // awaiting reconstruction" from the 404. That was true a moment ago and is
  // not any more: the photoreal reconstruction is the thing that just arrived,
  // and telling the user to run a reconstruct job for a scan that already has
  // one is the empty-state failure this pass exists to stop repeating. A 4D
  // person or placed objects are named as what they are, not as a splat.
  if (drawn) setScanStatus(scan.scanId, DRAWN_WITHOUT_GLB[drawn])
  return root
}

/**
 * The root a scan layer (Layers → Scan layers) hangs under: the scan's own, or, when its GLB is not in the scene (still
 * loading, or none to load), the one ensureScanRootInWorld makes, which a GLB arriving later replaces and hands the layer
 * to (integrateScanRoot). A LiDAR layer is none of what that call names on the scan's row, so the row keeps what it said.
 */
function scanLayerRoot(scanId: string): THREE.Object3D | null {
  const loaded = loadedScans.get(scanId)
  if (loaded?.loaded && loaded.root.parent) return loaded.root
  const scan = world?.scans.find((entry) => entry.scanId === scanId)
  if (!scan) return null
  return ensureScanRootInWorld(scan)
}

/** The scan row of a scan with no mesh to load. */
function noGeometryStatus(scanId: string): string {
  if (refusedSplatScans.has(scanId)) return 'Trained splat only, not shown here. See Splat tools under Advanced.'
  // A headset walk too short to solve is not waiting for anything: no job will build it.
  return world?.scans.find((scan) => scan.scanId === scanId)?.status === 'needs-rescan'
    ? 'No 3D model. Your server asks for this to be scanned again.'
    : 'No geometry yet — ingested, awaiting reconstruction. Run a reconstruct job for this scan.'
}

/** Record whether the load budget refused this scan's trained splat, and redo what the editor says elsewhere. */
function noteSplatRefusal(scanId: string, refused: boolean): void {
  if (refused === refusedSplatScans.has(scanId)) return
  const before = noGeometryStatus(scanId)
  if (refused) refusedSplatScans.add(scanId)
  else refusedSplatScans.delete(scanId)
  // Only a row that says there is no geometry changes: a loaded mesh, a load in progress or an error stays.
  const row = scanItems.get(scanId)?.querySelector<HTMLElement>('.scan-status')
  if (row?.textContent === before) row.textContent = noGeometryStatus(scanId)
  if (selectedScanId === scanId) void refreshQualityPanel(scanId)
}

// Detail follows the selection first, then rooms in front of the lens near the orbit target.
// Projecting the origin is a scheduling heuristic, not evidence that a doorway is passable.
function roomPriority(): string[] {
  const visible = shownScans().map(({ scanId }) => {
    const root = loadedScans.get(scanId)?.root
    if (!root || !camera || !controls) return { scanId, distance: Infinity }
    const point = root.getWorldPosition(new THREE.Vector3())
    const ndc = point.clone().project(camera)
    const near = [ndc.x, ndc.y, ndc.z].every(value => Math.abs(value) <= 1)
    return { scanId, distance: point.distanceTo(controls.target) + (near ? 0 : 10000) }
  })
  const ids = visible.sort((a, b) => a.distance - b.distance).map(item => item.scanId)
  return selectedScanId ? [selectedScanId, ...ids.filter(id => id !== selectedScanId)] : ids
}

function admitRoom(id: string, size: SplatArtifactSize): boolean {
  const device = renderer?.xr?.isPresenting ? 'phone' : detectSplatDeviceClass()
  const resident = new Map<string, SplatArtifactSize>()
  for (const [key, layer] of scanSplatLayers) if (layer.loaded) {
    resident.set(key, layer.cost ?? { bytes: null, splats: null, bytesEstimated: false })
  }
  const victims = roomEvictions(roomPriority(), resident, id, size, SPLAT_BUDGETS[device])
  if (!victims) return false
  for (const key of victims) {
    const old = scanSplatLayers.get(key)!
    if (old === splatReadyLayer) splatReadyLayer = null
    disposeScanSplatLayer(old)
    scanSplatLayers.delete(key)
  }
  if (victims.length) applyLayerVisibility()
  return true
}

let streamPass = 0
async function refreshRoomDetail(): Promise<void> {
  const gen = worldGen
  const pass = ++streamPass
  if (lookAsked !== 'photoReal' || !world) return
  const visible = new Map(shownScans().map(scan => [scan.scanId, scan]))
  for (const id of roomPriority().slice(0, 3)) {
    const scan = visible.get(id)
    if (!scan || scanSplatLayers.has(id) || refusedSplatScans.has(id) ||
        madeAt('photoReal', world.jobs ?? [], id) === null) continue
    try {
      const layer = await loadTrainedSplat(scan)
      if (gen !== worldGen || pass !== streamPass || lookAsked !== 'photoReal') return
      if (layer && layer === scanSplatLayers.get(id)) standSplat(scan, layer)
    } catch {
      // Optional detail leaves the editable base intact. A direct selection shows load errors.
      return
    }
  }
}

/** The scan's trained splat, read once. Null when there is none; one refused as too big is told and not kept. */
async function loadTrainedSplat(scan: ScanManifest): Promise<ScanSplatLayer | null> {
  const here = scanSplatLayers.get(scan.scanId)
  if (here) return here
  const gen = worldGen
  const revision = splatRevisions.get(scan.scanId)
  // `no-cache`: the server lets a browser keep a splat manifest for five minutes (`private, max-age=300`), so a plain
  // fetch right after a job ends can answer with the manifest of the run before it. A train that failed at once, inside
  // five minutes of the last read, left "Trained splat ready" on screen.
  let unlock: (() => void) | undefined
  const admit = async (size: SplatArtifactSize): Promise<boolean> => {
    unlock ??= await roomDecodes.acquire()
    return gen === worldGen && revision === splatRevisions.get(scan.scanId) &&
      !scanSplatLayers.has(scan.scanId) && admitRoom(scan.scanId, size)
  }
  try {
    const layer = await fetchScanSplatLayer(scan, (url) => fetchScanFile(url, { cache: 'no-cache' }), scanFileUrl, { place: splatPlace(), admit })
    const first = scanSplatLayers.get(scan.scanId)
    // Another place was opened, or the same splat was asked for twice: free this one rather than leave it on the GPU.
    if (gen !== worldGen || first || revision !== splatRevisions.get(scan.scanId)) {
      if (layer) disposeScanSplatLayer(layer)
      return first ?? null
    }
    noteSplatRefusal(scan.scanId, layer !== null && isSplatRefused(layer))
    // A refused splat is not kept: there is no mesh and the next time it is asked for splat-finish or a retrain may have
    // written one that fits.
    if (layer && !isSplatRefused(layer)) scanSplatLayers.set(scan.scanId, layer)
    if (layer?.loaded) layer.loaded.mesh.visible = trainedSplatShown(scan.scanId)
    return layer
  } finally { unlock?.() }
}

/**
 * Puts a splat's mesh in its scan. Done on every pass, not only on first load: a GLB that arrives later makes
 * integrateScanRoot swap the scan root out, taking the mesh with it.
 */
function standSplat(scan: ScanManifest, layer: ScanSplatLayer | null): void {
  const root = layer?.loaded ? ensureScanRootInWorld(scan, 'splat') : null
  if (!scene || !root || layer!.loaded!.mesh.parent === root) return
  attachSparkRenderer(renderer, scene)
  root.add(layer!.loaded!.mesh)
  // What can be shown by itself changed with it. One asked for in the Splat tools while it loaded takes the outlines' place.
  // So does one asked for over the solid home, which nothing else shows a splat with.
  if ((editor.mode === 'wireframe' && lookNow() === 'photoReal') || (homeOn && trainedSplatShown(scan.scanId))) {
    lookAsked = 'photoReal'
    drawLook('photoReal')
  } else applyLayerVisibility()
}

async function refreshSplatLayerPanel(scanId: string): Promise<void> {
  attachMacSplat(scanId)
  macSplatPanel?.render()
  const status = document.getElementById('splat-layer-status')
  const stats = document.getElementById('splat-layer-stats')
  if (!status || !stats) return
  splatAlignmentNote = ''
  renderSplatAlignmentNote()
  // Every await below is followed by a check against this: a Place switch while it was in
  // flight makes the result belong to the Place that was left.
  const gen = worldGen
  const revision = splatRevisions.get(scanId)
  const stale = () => gen !== worldGen || scanId !== selectedScanId || revision !== splatRevisions.get(scanId)
  // One reset for every exit below. These elements are reused across scan
  // selections, so an alignment tooltip or a download link left over from the
  // previous scan would describe a splat that is no longer on screen; only the
  // success branch writes them back.
  stats.title = ''
  splatReadyLayer = null
  setSplatDownloadLink(null)
  const otherBuild = document.getElementById('splat-other')
  if (otherBuild) otherBuild.hidden = true
  const scan = world?.scans.find(s => s.scanId === scanId)
  if (!scan) {
    status.textContent = 'Select a scan to see its trained Gaussian splat.'
    stats.textContent = ''
    return
  }
  // No sessionId gate here on purpose. A trained splat is a *sidecar of the
  // scan* (<base>.splat.ply + manifest), not a property of a live capture
  // session: a splat trained from a photo-ingest pool, or one imported
  // alongside a GLB, is perfectly valid on a scan that never streamed a
  // keyframe. Gating on sessionId made those splats permanently invisible
  // even though every artifact was present and served. `fetchScanSplatLayer`
  // already answers the real question by returning null when no
  // splat-train manifest exists, so the honest check is simply to ask it.
  let layer = scanSplatLayers.get(scanId)
  if (!layer) {
    status.textContent = 'Loading trained splat…'
    stats.textContent = ''
    try {
      // No static splat is not the end of this panel: a person capture can have a 4D sequence and no static splat, and
      // the 4D person row can only drive a sequence that was attached below (F-19).
      layer = await loadTrainedSplat(scan) ?? undefined
      if (stale()) return
    } catch (e) {
      if (stale()) return
      console.error('[viewer] splat layer fetch failed:', e)
      showSplatToggleFor(null)
      status.textContent = splatLoadFailureText(e instanceof Error ? e.message : String(e))
      stats.textContent = e instanceof SplatLoadError
        ? `Also not requested — ${e.refused.map(describeSplatRefusal).join('; ')}.`
        : ''
      return
    }
  }

  standSplat(scan, layer ?? null)

  // A person capture may also carry a 4D sequence. Attached here rather than in
  // its own panel because it is the same question the user is asking — "what
  // splat does this scan have?" — and a scan can carry both.
  try {
    const fourD = await ensureSplat4DLayer(scanId, scan)
    if (stale()) return
    if (fourD) {
      // 4D person, in Show, is this layer's one switch (F-19); "Show trained splat" is the static splat's.
      showSplatToggleFor(layer)
      applySplat4DVisibility(fourD)
      applyLayerVisibility()
      const missing = fourD.missingFrames > 0 ? ` · ${fourD.missingFrames} frame(s) missing` : ''
      status.textContent =
        `4D person ready — ${fourD.frameCount} frames at ${fourD.fps}fps (${fourD.durationSec.toFixed(1)}s)${missing}.`
      const hint = globalLayerVisible.splat4d ? '' : 'Turn on 4D person in Show, under More layers, to play it.'
      const notShown = layer && isSplatRefused(layer) ? formatSplatRefusal(layer.refused).status : ''
      stats.textContent = [hint, notShown].filter(Boolean).join(' ')
      return
    }
  } catch (e) {
    if (gen !== worldGen) return
    console.error('[viewer] 4D layer failed:', e)
  }
  if (stale()) return

  if (!layer) {
    status.textContent = 'No photoreal splat for this scan yet — use “Train splat” below to build one.'
    stats.textContent = ''
    showSplatToggleFor(null)
    return
  }

  const m = layer.manifest
  if (isSplatRefused(layer)) {
    // The run is 'ok' but nothing is drawn: no "ready", and no download link (the reset above hid it).
    const refusal = formatSplatRefusal(layer.refused, layer.finish, m.tool)
    status.textContent = refusal.status
    stats.textContent = refusal.detail
    showSplatToggleFor(layer)
  } else if (m.status === 'ok') {
    // The line says when the splat is hidden, which it is once "Show trained splat" is unticked (setScanSplatVisible).
    splatReadyLayer = layer
    renderSplatReadyStatus()
    const trainedLine = m.timing?.elapsedMs
      ? `Trained in ${(m.timing.elapsedMs / 1000).toFixed(1)}s on ${m.frameCount ?? '?'} frames.`
      : ''
    const finishLine = formatFinishStats(layer.finish)
    // Whether what is on screen is at real-world size. `formatAlignmentStatus`
    // has composed this sentence since splat-align landed and nothing has ever
    // rendered it — the panel counted gaussians and said nothing about scale,
    // which is why the fixture's splat renders many times the size of the room
    // it was captured in with no explanation anywhere. The measured sentence is
    // used verbatim when there IS a fit; when there isn't, its reason is a
    // diagnostic ("no splat-align manifest available…") that belongs in the
    // tooltip, not in the line a non-expert reads.
    const alignLine = layer.alignment?.state === 'aligned' || layer.alignment?.state === 'capture'
      ? formatAlignmentStatus(layer.alignment)
      : layer.alignment
        ? 'Not measured against the real room yet, so it may appear much larger or smaller than life size.'
        : ''
    const poorLine = splatState(m) === 'poor' ? m.remediation ?? 'Do not rely on what it shows.' : photoAdvice(splatState(m))
    stats.textContent = [poorLine, trainedLine, finishLine, alignLine].filter(Boolean).join(' ')
    drawPhotoCheck(stats, formatPhotoCheck(m))
    void readOtherBuild(scan).then((other) => {
      if (!other || !otherBuild || stale()) return
      setText('splat-other-say', otherBuildText(m, other))
      otherBuild.dataset.build = buildOf(other)
      otherBuild.hidden = false
    })
    // Only an unmeasured splat needs the note; a measured one says its scale inside the panel as before.
    splatAlignmentNote = layer.alignment && layer.alignment.state !== 'aligned' && layer.alignment.state !== 'capture'
      ? alignLine
      : ''
    renderSplatAlignmentNote()
    stats.title = layer.alignment ? formatAlignmentStatus(layer.alignment) : ''
    showSplatToggleFor(layer)
    setSplatDownloadLink(scan, layer)
  } else if (m.status === 'skipped') {
    status.textContent = `Skipped: ${m.skippedReason ?? 'no reason given'}`
    stats.textContent = m.remediation ?? ''
    showSplatToggleFor(layer)
    setSplatDownloadLink(null)
  } else {
    status.textContent = `Splat train error: ${m.error ?? 'unknown'}`
    stats.textContent = ''
    showSplatToggleFor(layer)
    setSplatDownloadLink(null)
  }

  void refreshSplatDetectPanel(scanId)
}

/** The run index of the build kept beside a scan's splat, when it has one. */
async function readOtherBuild(scan: ScanManifest): Promise<SplatTrainManifest | null> {
  try {
    const response = await fetchScanFile(otherSplatManifestUrl(scan), { cache: 'no-cache' })
    return response.ok && response.status !== 204 ? await response.json() as SplatTrainManifest : null
  } catch {
    return null
  }
}

/** Reveal (or hide) the .ply, .sog and Unsplat downloads for a scan with a trained splat. */
function setSplatDownloadLink(scan: ScanManifest | null, layer?: ScanSplatLayer): void {
  const link = document.getElementById('splat-download-link') as HTMLAnchorElement | null
  const sogLink = document.getElementById('splat-download-sog-link') as HTMLAnchorElement | null
  if (link) {
    if (!scan) {
      link.hidden = true
    } else {
      link.href = signedHref(scanFilePath(splatPlyUrl(scan), scanAccess()), accessToken)
      link.setAttribute('download', `${scan.name || scan.scanId}.splat.ply`)
      link.hidden = false
    }
  }
  // The on-demand workspace is available through /scans only, never through a Place share.
  const unsplat = document.getElementById('splat-download-unsplat') as HTMLAnchorElement | null
  if (unsplat) {
    unsplat.hidden = !scan || scansRefused
    if (scan && !scansRefused) unsplat.href = signedHref(`/scans/${encodeURIComponent(scan.filename)}/unsplat.zip`, '')
    else unsplat.removeAttribute('href')
  }
  // The .sog link appears only once the splat-finish job has landed its bundle.
  if (sogLink) {
    const finishOk = Boolean(scan && layer?.finish?.status === 'ok' && layer.finish.sogPath)
    if (!finishOk || !scan) {
      sogLink.hidden = true
    } else {
      sogLink.href = signedHref(scanFilePath(splatSogUrl(scan), scanAccess()), accessToken)
      sogLink.setAttribute('download', `${scan.name || scan.scanId}.sog`)
      sogLink.hidden = false
    }
  }
}

/**
 * A scan shows one splat. Its trained splat is on screen while "Show trained splat" is ticked and no Scan layers row of
 * the scan draws a splat (splat-finish makes that row's file from the same training, so both would be one splat drawn
 * twice).
 */
function trainedSplatShown(scanId: string): boolean {
  return scanSplatVisible && !scanLayers.drawnSplat(scanId)
}

/** A Scan layers splat row went on or off: the trained splats, and what the panel says of one, follow. */
function syncTrainedSplats(): void {
  let moved = false
  for (const [scanId, layer] of scanSplatLayers) {
    const mesh = layer.loaded?.mesh
    if (!mesh || mesh.visible === trainedSplatShown(scanId)) continue
    mesh.visible = trainedSplatShown(scanId)
    moved = true
  }
  // This runs on every layer change: the panel is written only when a trained splat came or went.
  if (!moved) return
  const selected = selectedScanId ? scanSplatLayers.get(selectedScanId) : undefined
  if (selected) showSplatToggleFor(selected)
  renderSplatReadyStatus()
}

/**
 * "Show trained splat" for the scan the Splat tools panel is showing: ticked when that scan's splat is on screen, which
 * takes the setting, a splat that loaded and no Scan layers splat in its place. A scan with no splat, one over the load
 * budget, and a skipped or failed run leave it plain, so a setting that starts on never reads as a splat that is not
 * there. The panel's refresh writes this reading for every outcome; the setting itself (scanSplatVisible) moves through
 * setScanSplatVisible.
 */
function showSplatToggleFor(layer: ScanSplatLayer | null | undefined): void {
  const toggle = document.getElementById('splat-layer-toggle') as HTMLInputElement | null
  if (toggle) toggle.checked = layer?.loaded ? trainedSplatShown(layer.scanId) : false
}

/**
 * The Splat tools line for the trained splat the panel is showing: its size and whether it is hidden, as "Show trained
 * splat" stands now. The panel writes it when it loads a scan's splat, and the switch writes it again when it moves.
 */
function renderSplatReadyStatus(): void {
  const status = document.getElementById('splat-layer-status')
  if (status && splatReadyLayer) {
    status.textContent = formatSplatReadyStatus(splatReadyLayer, trainedSplatShown(splatReadyLayer.scanId))
    // "Ready" alone would pass a splat its own quality check failed.
    if (splatState(splatReadyLayer.manifest) === 'poor') status.textContent = `Failed its quality check. ${status.textContent}`
  }
}

/** "Show trained splat": the static splat of every scan. The 4D person row drives the 4D sequences. */
function setScanSplatVisible(visible: boolean): void {
  scanSplatVisible = visible
  for (const [scanId, layer] of scanSplatLayers) {
    if (layer.loaded) layer.loaded.mesh.visible = trainedSplatShown(scanId)
  }
  // Show's Photo-real reaches this switch too, so the panel's own checkbox and its "hidden" line follow it.
  const toggle = document.getElementById('splat-layer-toggle') as HTMLInputElement | null
  if (toggle) toggle.checked = selectedScanId ? trainedSplatShown(selectedScanId) : visible
  renderSplatReadyStatus()
  renderSplatAlignmentNote()
}

/** Writes the alignment note outside the Splat tools panel: empty and hidden when the splat is not on screen. */
function renderSplatAlignmentNote(): void {
  const el = document.getElementById('splat-alignment-warning')
  if (!el) return
  const text = scanSplatVisible ? splatAlignmentNote : ''
  el.textContent = text
  el.hidden = text === ''
}

/**
 * Show or hide a 4D sequence by Show's 4D person, its one switch (`globalLayerVisible.splat4d`). A hidden sequence is
 * paused: an invisible playhead still evicts and reloads meshes every frame, which is pure cost.
 */
function applySplat4DVisibility(layer: import('./splat4d-layer').Splat4DLayer): void {
  const visible = globalLayerVisible.splat4d
  layer.setVisible(visible)
  if (visible && !layer.playing && !paused4D.has(layer)) layer.play()
  if (!visible) {
    paused4D.delete(layer)
    if (layer.playing) layer.pause()
  }
}

// ─── Splat-detect object boxes (splat-detect job output) ──────────────────────

async function refreshSplatDetectPanel(scanId: string): Promise<void> {
  const status = document.getElementById('splat-detect-status')
  const toggle = document.getElementById('splat-detect-toggle') as HTMLInputElement | null
  if (!status) return
  const scan = world?.scans.find(s => s.scanId === scanId)
  if (!scan) {
    status.textContent = 'Detect objects in the trained splat with an open-vocabulary prompt.'
    return
  }

  if (scanId !== selectedScanId) return
  let layer = scanDetectLayers.get(scanId)
  if (!layer) {
    const gen = worldGen
    const revision = detectRevisions.get(scanId)
    try {
      // `no-cache` for the reason the splat panel gives: what just ran has to be what is read.
      const fetched = await fetchScanDetectLayer(scan, (url) => fetchScanFile(url, { cache: 'no-cache' }), splatPlace())
      // A Place switch while this loaded: its boxes and captions belong to the Place that was left.
      if (gen !== worldGen) {
        if (fetched) disposeOverlayGeometry(fetched.boxesGroup)
        return
      }
      if (scanId !== selectedScanId || revision !== detectRevisions.get(scanId)) {
        if (fetched) disposeOverlayGeometry(fetched.boxesGroup)
        return
      }
      // Another refresh attached this scan's boxes while this one loaded: that one's are on screen.
      if (scanDetectLayers.has(scanId)) {
        if (fetched) disposeOverlayGeometry(fetched.boxesGroup)
        return
      }
      if (!fetched) {
        status.textContent = 'No detections yet. Run Detect objects to find furniture in the splat.'
        if (toggle) toggle.checked = false
        return
      }
      layer = fetched
      scanDetectLayers.set(scanId, layer)
      if (layer.objectCount > 0) {
        const loadedScan = loadedScans.get(scanId)
        layer.boxesGroup.userData['overlay'] = true
        if (loadedScan) loadedScan.root.add(layer.boxesGroup)
        layer.boxesGroup.visible = scanDetectVisible
        for (const marker of layer.labels) {
          // Gated on the boxes' group, so #splat-detect-toggle hides the captions with the boxes (FN-066), as the
          // panoptic chips are gated on theirs.
          createLabel(marker.text, marker.object.getWorldPosition(new THREE.Vector3()), {
            object: marker.object,
            scanId,
            layerType: 'labels',
            visibilityGate: layer.boxesGroup,
          })
        }
      }
    } catch (e) {
      if (gen !== worldGen) return
      if (scanId !== selectedScanId || revision !== detectRevisions.get(scanId)) return
      console.error('[viewer] detect layer fetch failed:', e)
      status.textContent = `Failed to load detections: ${e instanceof Error ? e.message : String(e)}`
      return
    }
  }

  syncSplatReview()
  const m = layer.manifest
  if (layer.unavailable) {
    status.textContent = layer.unavailable
    if (toggle) toggle.checked = false
  } else if (m.status === 'ok') {
    status.textContent = layer.objectCount > 0
      ? `${layer.objectCount.toLocaleString()} object${layer.objectCount === 1 ? '' : 's'} detected${m.prompt ? ` · ${m.prompt}` : ''}.`
      : 'Detect finished, but no objects matched the prompt.'
    if (toggle) toggle.checked = scanDetectVisible
  } else if (m.status === 'skipped') {
    status.textContent = `Detect skipped: ${m.skippedReason ?? 'no reason given'}`
  } else {
    status.textContent = `Detect error: ${m.error ?? 'unknown'}`
  }
}

/** Take a scan's detect boxes and captions out of the world, so the next read places them afresh. */
function discardDetectLayer(scanId: string): void {
  detectRevisions.set(scanId, (detectRevisions.get(scanId) ?? 0) + 1)
  const layer = scanDetectLayers.get(scanId)
  if (!layer) return
  const boxes = new Set(layer.labels.map(marker => marker.object))
  labels = labels.filter((label) => {
    if (!label.object || !boxes.has(label.object)) return true
    label.el.remove()
    return false
  })
  layer.boxesGroup.removeFromParent()
  disposeOverlayGeometry(layer.boxesGroup)
  scanDetectLayers.delete(scanId)
  if (scanId === selectedScanId) splatReview?.sync()
}

function setScanDetectVisible(visible: boolean): void {
  scanDetectVisible = visible
  for (const layer of scanDetectLayers.values()) {
    layer.boxesGroup.visible = visible
  }
  applyLayerVisibility()
}

// ─── Placed objects (panoptic-lift output) ───────────────────────────────────
//
// The lift's markers are the only view of where a segmented object actually is,
// so unlike the splat-detect boxes they start visible: a scan that has been
// through the lift has nothing else to show for it.

const scanPanopticLayers = new Map<string, ScanPanopticLayer>()
let panopticVisible = true

/**
 * Scans whose placement sidecars have actually been asked for.
 *
 * `scanPanopticLayers` alone cannot answer "has anything tried to place objects
 * in this scan?" — a miss there means either "asked, and there is no result on
 * disk" or "never asked", and those are exactly the two the Things list has to
 * tell apart: the first is a finished answer, the second is not an answer at
 * all. This records the asking. Cleared alongside the layer in
 * `discardPanopticLayer`, so a re-lift is re-probed rather than reported from a
 * stale absence.
 */
const panopticProbed = new Set<string>()

/**
 * A probe's answer when it was neither a layer nor "not run": no route for the sidecar here, or a read that failed
 * (./artifact-read.ts). Those cannot say whether the lift ran, so the Things list and the panel say that instead of
 * "nothing has looked yet" (F-22). Cleared with the probe.
 */
const panopticUnreadable = new Map<string, ArtifactRead<ScanPanopticLayer>>()

/**
 * Why this scan shows no placed objects, or null when it shows some (or when
 * nothing has looked yet, which is not a claim we are entitled to make).
 */
function placementVerdictFor(scanId: string): PlacementVerdict | null {
  if (!panopticProbed.has(scanId)) return null
  const unreadable = panopticUnreadable.get(scanId)
  if (unreadable) return placementVerdictForRead(unreadable)
  return placementVerdictOf(scanPanopticLayers.get(scanId) ?? null, !hasNoModel(scanId))
}

/** Whether the load of this scan's 3D file ended with nothing to draw. */
function hasNoModel(scanId: string): boolean {
  const load = loadedScans.get(scanId)
  return !!load && !load.loaded && !!load.error
}

/**
 * Whether this scan's lift has already run, according to the world's own job
 * history.
 *
 * Used to decide whether a *non-selected* scan is worth two artifact requests
 * as it loads. Without the gate, opening a 105-scan world would fire 210
 * requests that almost all 404. A lift old enough to have aged out of the
 * bounded history still draws — selecting the scan fetches unconditionally.
 */
function scanHasCompletedLift(scanId: string): boolean {
  return (world?.jobs ?? []).some(job =>
    job.type === 'panoptic-lift' && job.status === 'completed' && job.scanId === scanId)
}

/**
 * Load a scan's lifted objects and attach their markers under its root.
 *
 * Attaching to the scan root rather than to the world means the markers move
 * with the scan's transform gizmo, the same rule the splat and LingBot-Map
 * overlays follow. `ensureScanRootInWorld` is what makes this work for the
 * capture kind that most needs it: a video-ingest scan has no GLB of its own,
 * so `loadedScans` may hold no attached root until something asks for one.
 *
 * The scan root's LOCAL frame is the scan GLB's own scene frame — it is the
 * loaded `gltf.scene` with `localToWorld` written over it — which is the frame
 * `panoptic-layer` has already put `markerGroup` into. So this is a plain
 * `add`: any conversion out of the sidecar's coordinates is on the group's own
 * matrix, which is why the chip anchor below is read from the marker's WORLD
 * position rather than from the sidecar's numbers.
 */
async function ensureScanPanopticLayer(scanId: string): Promise<ScanPanopticLayer | null> {
  const cached = scanPanopticLayers.get(scanId)
  if (cached) return cached
  const scan = world?.scans.find(s => s.scanId === scanId)
  if (!scan) return null

  const gen = worldGen
  const read = await readScanPanopticLayer(scan, (url) => fetchScanFile(url))
  const layer = read.state === 'found' ? read.value : null
  // A Place switch while the probe was in flight: its answer is for the Place that was left.
  if (gen !== worldGen) {
    if (layer) disposeOverlayGeometry(layer.markerGroup)
    return null
  }
  // Record the probe before the null return: "asked and got nothing" is the
  // finding the Things list renders as "nothing has looked yet", and it is only
  // sound because we got here. An answer that cannot say (no route, a failed
  // read) is kept apart, so it is not rendered as that finding.
  panopticProbed.add(scanId)
  if (read.state === 'not-served' || read.state === 'error') panopticUnreadable.set(scanId, read)
  else panopticUnreadable.delete(scanId)
  if (layer) scanPanopticLayers.set(scanId, layer)
  // Every outcome of this probe — including "objects were placed", which
  // RETRACTS a note the synchronous render already drew — changes what the
  // Things list should say about this scan, and this is the only moment that is
  // known. Observed without it: selecting a scan drew "nothing has looked yet"
  // and left it standing after six objects had loaded. Once per scan per
  // session, and only for scans something asked about.
  refreshPanel()
  if (!layer) return null

  if (layer.markers.length > 0) {
    const root = ensureScanRootInWorld(scan, 'objects')
    layer.markerGroup.userData['overlay'] = true
    if (root) root.add(layer.markerGroup)
    layer.markerGroup.visible = panopticVisible
    // `marker.position` is the sidecar's own number, which lives INSIDE the
    // marker group and is not a scene position when that group carries a frame
    // change. The chip anchor is a scene position, so it is read off the mesh
    // once the group is parented — `getWorldPosition` walks up and refreshes
    // the ancestors itself, so this does not depend on the render loop having
    // run yet.
    for (const marker of layer.markers) {
      createLabel(marker.text, marker.object.getWorldPosition(new THREE.Vector3()), {
        object: marker.object,
        scanId,
        // 'labels', so the Views text filter and the Labels toggle reach these
        // chips exactly as they reach a scan's own detection captions —
        // `-wall -floor -ceiling` and `-unsure` both work with no new syntax.
        layerType: 'labels',
        visibilityGate: layer.markerGroup,
        ...(marker.tier === 'marginal' ? { variant: 'unsure' as const } : {}),
        detail: marker.detail,
      })
    }
    applyLayerVisibility()
  }
  return layer
}

/** Status text for the Placed objects panel, for the selected scan. */
async function refreshPanopticPanel(scanId: string): Promise<void> {
  const status = document.getElementById('panoptic-objects-status')
  const reasons = document.getElementById('panoptic-objects-reasons')
  const toggle = document.getElementById('panoptic-objects-toggle') as HTMLInputElement | null
  if (!status) return
  // Nobody picked the scan the place opened on, so this says what it says with none picked.
  if (scanId === openingScanId) {
    status.textContent = scanPanelIdleText.get('panoptic-objects-status') ?? ''
    if (reasons) reasons.textContent = ''
    // Its placed objects are still drawn, a re-lift's too. The Things list still hears what the probe found.
    void ensureScanPanopticLayer(scanId).catch((e: unknown) => {
      console.warn('[viewer] panoptic layer attach failed:', e)
    })
    return
  }

  const gen = worldGen
  let layer: ScanPanopticLayer | null = null
  try {
    layer = await ensureScanPanopticLayer(scanId)
  } catch (e) {
    if (gen !== worldGen) return
    console.error('[viewer] panoptic layer fetch failed:', e)
    status.textContent = `Could not read this scan's placed objects: ${errorMessage(e)}`
    if (reasons) reasons.textContent = ''
    return
  }
  // A later selection, or a Place switch, may have superseded this async read.
  if (gen !== worldGen || selectedScanId !== scanId) return

  if (!layer) {
    // Same sentence the Things list shows for this scan — one wording for one
    // state, rather than a second copy of it that can drift (ADR 0001).
    const verdict = placementVerdictFor(scanId) ?? placementVerdictOf(null, !hasNoModel(scanId))!
    const listed = verdict.block === 'not-attempted' ? inventoryItems(scanId).length : 0
    // "Nothing to list" above a list of things would contradict it.
    status.textContent = listed > 0
      ? `Object placement has not run on this scan. ${listed} ${listed === 1 ? 'thing is' : 'things are'} already listed for it.`
      : `${verdict.headline} ${verdict.detail}`
    if (reasons) reasons.textContent = ''
    if (toggle) toggle.checked = panopticVisible
    return
  }

  status.textContent = summarizePanopticLayer(layer)
  if (reasons) reasons.textContent = unplacedReasonLine(layer.manifest)
  if (toggle) toggle.checked = panopticVisible
}

function setPanopticVisible(visible: boolean): void {
  panopticVisible = visible
  for (const layer of scanPanopticLayers.values()) {
    layer.markerGroup.visible = visible
  }
  // The chips are gated on their marker's visibility, so this hides both.
  applyLayerVisibility()
}

/**
 * Drop a scan's cached layer, its markers, and its chips.
 *
 * Called when the scan's GLB is (re)loaded and when a re-lift lands: the
 * markers hang off the root that load is about to replace, so keeping the cache
 * would leave them attached to a discarded subtree — visible nowhere and
 * impossible to toggle. The chips are removed by their marker, not by scanId,
 * so a scan's own detection captions survive.
 */
function discardPanopticLayer(scanId: string): void {
  // Ahead of the early return: a scan probed and found to have no result at all
  // still has to be re-probed after a re-lift, and it never had a cached layer.
  panopticProbed.delete(scanId)
  panopticUnreadable.delete(scanId)
  const layer = scanPanopticLayers.get(scanId)
  if (!layer) return
  const markers = new Set(layer.markers.map(marker => marker.object))
  labels = labels.filter((label) => {
    if (!label.object || !markers.has(label.object)) return true
    label.el.remove()
    return false
  })
  layer.markerGroup.removeFromParent()
  scanPanopticLayers.delete(scanId)
}

async function queueSplatToolboxJob(kind: 'train' | 'other' | 'detect'): Promise<void> {
  if (!world) return
  if (!selectedScanId) {
    const statusId = kind !== 'detect' ? 'splat-layer-status' : 'splat-detect-status'
    setText(statusId, 'Select a scan first, then run this job.')
    return
  }
  const prompt = (document.getElementById('splat-detect-prompt') as HTMLInputElement | null)?.value
  const checkViews = document.querySelector<HTMLInputElement>('#splat-check-views')
  const request = kind === 'train'
    ? buildTrainJobRequest(selectedScanId, checkViews?.dataset.chosen ? checkViews.checked : undefined)
    : kind === 'other' ? buildOtherSplatRequest(selectedScanId, document.getElementById('splat-other')?.dataset.build)
    : buildDetectJobRequest(selectedScanId, prompt)
  // Asked of the server itself, as queueJob asks: a job is queued now or not at all (JobRequestUnsent).
  const response = await reached(fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
    body: JSON.stringify(request),
  }))
  if (!response.ok) throw await refusalError(response)
  const job = await response.json() as WorldJob
  world.jobs.unshift(job)
  renderWorldPanel()
  if (selectedScanId) {
    if (kind !== 'detect') redrawIfUnsent('splat-layer-status', refreshSplatLayerPanel, selectedScanId)
    else redrawIfUnsent('splat-detect-status', refreshSplatDetectPanel, selectedScanId)
  }
  flashButton(`btn-splat-${kind}`, 'Queued')
  setTimeout(() => { void refreshJobs() }, 1000)
}

async function queueSenseNovaJob(): Promise<void> {
  if (!world) return
  if (!selectedScanId) {
    setText('sensenova-status', 'Select a scan first, then run SenseNova.')
    return
  }
  const task = (document.getElementById('sensenova-task') as HTMLSelectElement | null)?.value ?? 'recon3d'
  const query = (document.getElementById('sensenova-query') as HTMLInputElement | null)?.value.trim() ?? ''
  // Asked of the server itself, as queueJob asks: a job is queued now or not at all (JobRequestUnsent).
  const response = await reached(fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
    body: JSON.stringify({
      type: 'sensenova-vision',
      scanId: selectedScanId,
      payload: { task, ...(query ? { query } : {}), source: 'viewer-processing-studio', requestedAt: new Date().toISOString() },
    }),
  }))
  if (!response.ok) throw await refusalError(response)
  const job = await response.json() as WorldJob
  world.jobs.unshift(job)
  setText('sensenova-status', `Queued SenseNova ${task.replace(/_/g, ' ')}.`)
  renderWorldPanel()
  flashButton('btn-sensenova-run', 'Queued')
  setTimeout(() => { void refreshJobs() }, 1000)
}

/** The idle line the SenseNova panel starts with in viewer.html, put back for a scan that has no SenseNova job. */
const senseNovaIdleText = document.getElementById('sensenova-status')?.textContent?.trim() ?? ''

/**
 * The SenseNova panel's status and file lines for the selected scan's latest SenseNova job (./job-results.ts). Before
 * this, a finished run reached no screen: the panel only ever said it was queued (F-23).
 */
function renderSenseNovaPanel(): void {
  const status = document.getElementById('sensenova-status')
  const filesLine = document.getElementById('sensenova-files')
  if (!status) return
  const summary = senseNovaSummary(world?.jobs, selectedScanId)
  status.textContent = summary.state === 'none' ? senseNovaIdleText : summary.text
  status.dataset['state'] = summary.state
  if (filesLine) {
    filesLine.textContent = summary.files.length ? `Output: ${senseNovaFilesLine(summary.files)}.` : ''
    filesLine.hidden = summary.files.length === 0
  }
}

// A scoped view may contain fewer scans than the server would export. Never offer a broader download there.
let exportWhole = false
const placeExport = !DESK_ON ? null : mountPlaceExport({
  cadground: () => {
    if (!placeWriteScope?.current() || !world || !currentProject || currentProject.projectId !== world.projectId) return []
    return world.scans.flatMap(scan => {
      const loaded = loadedScans.get(scan.scanId)
      if (!loaded?.glb || !loaded.loaded || loaded.error || !scanRendered(loaded) ||
        loaded.manifest.filename !== scan.filename || scanLoadChains.has(scan.scanId)) return []
      return [{ scan, root: loaded.root, frame: currentProject?.spatialFrame, moved: isHandPlaced(world?.editPatches ?? [], scan) }]
    })
  },
  place: () => placeIsRead() && exportWhole ? world : null,
  canEdit,
  unsaved: () => unsavedChangeCount() > 0 || editSaves.inFlight || settingSaves > 0,
  send: (path, init) => fetch(withAccessToken(path), init),
  notify: (message, error) => say({ message, kind: error ? 'err' : 'ok' }),
})

/** The world GLB link under Advanced on a scan's page, once an export-world job has completed (./job-results.ts, F-23). */
function renderWorldExportLink(): void {
  placeExport?.refresh()
  const section = document.getElementById('world-export-section')
  const link = document.getElementById('world-export-link') as HTMLAnchorElement | null
  const detail = document.getElementById('world-export-detail')
  if (!link || !world) return
  const found = worldExportLink(world.jobs, world.shareSlug)
  if (section) section.hidden = !found
  if (detail) {
    detail.textContent = found?.detail ?? ''
    detail.hidden = !found
  }
  if (!found) {
    link.removeAttribute('href')
    return
  }
  // A download link sends no header, so its one token is the world's own: GET /worlds/:slug/export.glb checks it.
  link.href = mediaUrl(found.path, accessToken)
  link.setAttribute('download', `${world.shareSlug}.world.glb`)
}

/**
 * The things somebody removed, under the list of things (F-20). A removed one can't be picked in the view, so this list is
 * the one way back: Show it posts Remove's patch with `visible: true`.
 */
function renderHiddenObjects(): void {
  const section = document.getElementById('hidden-objects-section')
  const list = document.getElementById('hidden-objects-list')
  if (!section || !list || !world) return
  const scansById = new Map(world.scans.map(scan => [scan.scanId, scan] as const))
  // A patch naming a scan root (its object id is the scan id) is not replayed, so that scan is not hidden and is not listed.
  const hidden = hiddenObjects(world.editPatches)
    .filter(item => !item.scanId || scansById.has(item.scanId))
    .filter(item => item.targetId !== item.scanId)
  section.hidden = hidden.length === 0
  list.replaceChildren(...hidden.map((item) => {
    const loaded = item.scanId ? loadedScans.get(item.scanId) : undefined
    const node = loaded?.loaded ? findObjectByTargetId(loaded.root, item.targetId) : null
    const label = node ? String(node.userData['label'] ?? node.name ?? '') : ''
    const title = thingTitle(label || item.targetId)
    const show = h(document, 'button', 'ed-btn is-line is-small', { type: 'button', 'aria-label': `${VIEW_COPY.showIt}: ${title}` }, [VIEW_COPY.showIt])
    show.addEventListener('click', () => unhideObject(item, show))
    const scan = item.scanId ? scansById.get(item.scanId) : undefined
    return h(document, 'div', 'ed-row', {}, [
      h(document, 'div', 'ed-row-main', {}, [h(document, 'span', 'ed-row-words', {}, [
        h(document, 'span', 'ed-row-title', {}, [title]), scan ? h(document, 'span', 'ed-row-sub', {}, [roomNameOf(scan)]) : null,
      ])]),
      show,
    ])
  }))
}

/** Show a hidden object again: clear its patch state on the node and post `visible: true`. */
function unhideObject(item: HiddenObject, button: HTMLButtonElement): void {
  for (const loaded of loadedScans.values()) {
    if (!loaded.loaded || (item.scanId && loaded.manifest.scanId !== item.scanId)) continue
    const node = findObjectByTargetId(loaded.root, item.targetId)
    if (!node || node === loaded.root) continue
    setObjectHidden(resolveEditTarget(node), false)
  }
  applyLayerVisibility()
  refreshPanel()
  button.disabled = true
  const gen = worldGen
  void queueEditPatch(visibilitySaveKey(item), unhidePatch(item)).then((saved) => {
    if (gen !== worldGen) return
    // A save that did not reach the server leaves the row, and its button, for another try.
    if (!saved) button.disabled = false
    else refreshPanel()
  })
}

// ─── Gaussian splats (Spark) ──────────────────────────────────────────────────

function setSplatStatus(text: string): void {
  const status = document.getElementById('splat-status')
  if (status) status.textContent = text
}

/** A GLB's scene, read by the editor's one loader, which notes each splat primitive's data (khrSplatSourcePlugin). */
function parseGlbScene(bytes: ArrayBuffer): Promise<THREE.Object3D> {
  return new Promise<THREE.Object3D>((resolve, reject) => {
    loader.parse(bytes, '', (gltf) => {
      const root = gltf.scene ?? gltf.scenes?.[0]
      if (root) resolve(root)
      else reject(new Error('the GLB has no scene'))
    }, reject)
  })
}

/**
 * The splats of a binary glTF with KHR_gaussian_splatting, one per primitive, each placed by its node (./khr-splat.ts),
 * with what each one's row says about how it is drawn. The trained splat's limits for this device hold for the file, as
 * they do for a scan's splat layer (./scan-layers.ts): a body is read only up to the byte limit (readBodyWithin), a file
 * over it is not parsed, and the splats together are checked by count and bytes before any is converted for Spark. A
 * refusal is a RefusedHere, whose message says why in full.
 */
async function loadGlbSplats(source: SplatSource, label: string): Promise<Array<{ splat: LoadedSplat; note: string | null }>> {
  const deviceClass = detectSplatDeviceClass()
  let bytes: ArrayBuffer
  if (source.kind === 'url') {
    // Fetched as Spark fetches any other splat address, so a .glb loads where a .ply from the same place would.
    const response = await fetch(source.url)
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error(`the server answered ${response.status}`)
    }
    // With or without a Content-Length, and encoded or not, the rest of a body over the limit is cancelled, not read.
    bytes = await readBodyWithin(response, deviceClass)
  } else {
    bytes = source.fileBytes
  }
  // A file from this computer is measured once it is here.
  const read = splatBytesProblem(bytes.byteLength, deviceClass)
  if (read) throw new RefusedHere(read)
  const root = await parseGlbScene(bytes)
  try {
    const over = gltfSplatBudgetProblem(root, deviceClass)
    if (over) throw new RefusedHere(over)
    const made = await splatsFromGltf(root, label, (file) => loadSplat(file), disposeSplat)
    return made.map(({ splat, colorSpace }) => ({ splat, note: colorSpace === 'lin_rec709_display' ? LINEAR_SPLAT_NOTE : null }))
  } finally {
    // Spark holds its own copy of each splat: the points GLTFLoader made of them are never drawn.
    disposeDetachedRoot(root)
  }
}

/**
 * Loads an external splat (Splat tools → External splat) beside the scans. A `.glb` is read for its
 * KHR_gaussian_splatting primitives; any other file goes to Spark as it is. `typed` is the address a person typed: once
 * the splat is drawn, the Place keeps it. `kept` is the Place's record of a splat it already keeps.
 */
async function addSplat(source: SplatSource, from: { typed?: string; kept?: PlaceSplatLayer } = {}): Promise<void> {
  const keep = from.typed !== undefined ? keptSplatUrl(from.typed) : null
  // An address the Place already keeps is that splat, not a second one.
  const kept = from.kept ?? (keep?.ok ? keptSplatRows.get(placeSplatTargetId(keep.url))?.kept : undefined) ?? null
  const key = kept?.targetId ?? (keep?.ok ? placeSplatTargetId(keep.url) : `load-${++externalSplatLoads}`)
  const label = kept?.label ?? (source.kind === 'file' ? source.fileName : splatLabelOf(from.typed ?? source.url))
  if (loadingSplatKeys.has(key) || [...externalSplatOrigins.values()].some((origin) => origin.key === key)) {
    setSplatStatus(`${label} is already ${loadingSplatKeys.has(key) ? 'loading' : 'shown'}.`)
    return
  }
  const row = kept ? keptSplatRows.get(kept.targetId) : undefined
  if (row) {
    row.loading = true
    row.message = null
  }
  loadingSplatKeys.add(key)
  setSplatStatus('Loading splat…')
  renderSplatList()
  const gen = worldGen
  const glb = isGlbSource(source.kind === 'file' ? source.fileName : source.url)
  let made: Array<{ splat: LoadedSplat; note: string | null }>
  try {
    made = glb ? await loadGlbSplats(source, label) : [{ splat: await loadSplat(source), note: null }]
  } catch (e) {
    if (gen !== worldGen) return
    loadingSplatKeys.delete(key)
    const message = e instanceof Error ? e.message : String(e)
    // A refusal for this device's limits says why in full; anything else failed to load, said without the address.
    const refused = e instanceof RefusedHere
    const failure = refused ? message : splatLoadFailureText(message, 'splat')
    if (row) {
      row.loading = false
      row.message = failure
    }
    setSplatStatus(failure)
    if (!refused) console.error('[viewer] splat load failed:', e)
    renderSplatList()
    return
  }
  // A Place switch while the splat loaded: it belongs to the scene that was replaced. Free it.
  if (gen !== worldGen || !scene) {
    for (const { splat } of made) disposeSplat(splat)
    if (gen !== worldGen) return
    loadingSplatKeys.delete(key)
    if (row) {
      row.loading = false
      row.message = 'Not loaded: scene not ready'
    }
    setSplatStatus('Failed to load splat: scene not ready')
    renderSplatList()
    return
  }
  loadingSplatKeys.delete(key)
  attachSparkRenderer(renderer, scene)
  for (const { splat: loaded, note } of made) {
    // Spark names a splat by the end of its URL, query and all; the list shows the name worked out here. A GLB's
    // splats are named by splatsFromGltf, with their node's name when it holds several.
    if (!glb) loaded.label = label
    scene.add(loaded.mesh)
    loadedSplats.set(loaded.id, loaded)
    externalSplatOrigins.set(loaded.id, { key, kept, note })
  }
  if (kept) keptSplatRows.delete(kept.targetId)
  renderSplatList()
  if (!kept && !canEdit()) {
    // Keeping it writes to the Place, which this link may not: it is shown to this window alone.
    setSplatStatus('Shown in this window only: this link can\'t keep anything in the Place.')
  } else if (kept || !keep) {
    setSplatStatus(source.kind === 'file'
      ? 'Shown in this window only: a splat loaded from a file is not kept in the Place. Load it from an address to keep it.'
      : '')
  } else if (!keep.ok) {
    setSplatStatus(`Shown here, not kept in the Place: ${keep.reason}`)
  } else {
    void keepSplatInPlace(key, keep.url, label)
  }
}

/** Writes the Place's record of a splat drawn from an address, so the Place keeps it (./place-splat-layers.ts). */
async function keepSplatInPlace(key: string, url: string, label: string): Promise<void> {
  const gen = worldGen
  setSplatStatus('Keeping it in this Place…')
  try {
    await postEditPatch(placeSplatPatch(url, label, true))
  } catch (e) {
    if (gen === worldGen) setSplatStatus(`Shown here, not kept in the Place: ${errorMessage(e)}`)
    return
  }
  if (gen !== worldGen) return
  const kept: PlaceSplatLayer = { targetId: key, url, label }
  const origins = [...externalSplatOrigins.values()].filter((origin) => origin.key === key)
  if (origins.length === 0) {
    // Taken off the screen while the patch was on its way: the Place lets it go again.
    void forgetKeptSplat(kept)
    return
  }
  for (const origin of origins) origin.kept = kept
  setSplatStatus('Kept in this Place: it is listed here when the Place opens.')
  renderSplatList()
}

/** Takes a kept splat out of the Place (`visible: false`). When that is refused it stays listed as kept, with why. */
async function forgetKeptSplat(kept: PlaceSplatLayer): Promise<void> {
  const gen = worldGen
  keptSplatRows.delete(kept.targetId)
  renderSplatList()
  try {
    await postEditPatch(placeSplatPatch(kept.url, kept.label, false))
  } catch (e) {
    if (gen !== worldGen) return
    const drawn = [...externalSplatOrigins.values()].some((origin) => origin.key === kept.targetId)
    if (!drawn) keptSplatRows.set(kept.targetId, { kept, loading: false, message: `Still kept in this Place: ${errorMessage(e)}` })
    setSplatStatus(`Not taken out of the Place: ${errorMessage(e)}`)
    renderSplatList()
    return
  }
  if (gen === worldGen) setSplatStatus(`${kept.label} is no longer kept in this Place.`)
}

/** Frees the splat `id` and the others of the same load (a GLB's splats go together), and forgets where they came from. */
function disposeSplatLoad(id: string): void {
  const origin = externalSplatOrigins.get(id)
  const ids = origin ? [...externalSplatOrigins].filter(([, other]) => other.key === origin.key).map(([otherId]) => otherId) : [id]
  for (const otherId of ids) {
    const loaded = loadedSplats.get(otherId)
    if (loaded) disposeSplat(loaded)
    loadedSplats.delete(otherId)
    externalSplatOrigins.delete(otherId)
  }
}

/**
 * Takes a splat the Place keeps off this screen only (Hide): its row goes back to the kept row, whose Show draws it
 * again. No patch is written, so the Place keeps it for everyone it is shared with.
 */
function hideSplat(id: string): void {
  const kept = externalSplatOrigins.get(id)?.kept
  if (!kept || !loadedSplats.has(id)) return
  disposeSplatLoad(id)
  keptSplatRows.set(kept.targetId, { kept, loading: false, message: null })
  renderSplatList()
}

/**
 * Takes a splat off the screen, with the others of the same load. One the Place keeps is taken out of the Place too,
 * for everyone it is shared with, so the person is asked first; Hide takes it off this screen alone.
 */
function removeSplat(id: string): void {
  if (!loadedSplats.has(id)) return
  const kept = externalSplatOrigins.get(id)?.kept
  if (kept && !window.confirm(takeOutOfPlaceQuestion(kept.label, true))) return
  disposeSplatLoad(id)
  if (kept) void forgetKeptSplat(kept)
  renderSplatList()
}

function renderSplatList(): void {
  const list = document.getElementById('splat-list')
  if (!list) return
  list.innerHTML = ''

  if (loadedSplats.size === 0 && keptSplatRows.size === 0) {
    list.innerHTML = '<p class="ed-say">No splats loaded.</p>'
    return
  }

  for (const loaded of loadedSplats.values()) {
    const origin = externalSplatOrigins.get(loaded.id)
    const kept = origin?.kept ?? null
    // Whether the Place keeps it (it is listed again when the Place opens) or it is in this window only.
    const where = kept ? ' · kept in this Place' : origin ? ' · this window only' : ''
    const note = origin?.note ? ` · ${origin.note}` : ''
    const row = document.createElement('div')
    row.className = 'layer-item'

    const left = document.createElement('div')
    left.innerHTML = `
      <div class="layer-name">${escHtml(loaded.label)}</div>
      <div class="ed-say">${loaded.mesh.numSplats.toLocaleString()} splats${escHtml(note)}${where}</div>
    `

    const actions = document.createElement('div')
    actions.className = 'ed-pair'
    if (kept) {
      const hide = document.createElement('button')
      hide.className = 'ed-btn is-line is-small'
      hide.textContent = 'Hide'
      hide.title = 'Take it off this screen; the Place still keeps it'
      hide.addEventListener('click', () => hideSplat(loaded.id))
      actions.append(hide)
    }
    const remove = document.createElement('button')
    remove.className = 'ed-btn is-line is-small'
    remove.textContent = 'Remove'
    remove.title = kept ? 'Remove splat and take it out of this Place' : 'Remove splat'
    remove.setAttribute('aria-label', remove.title)
    // Taking a kept splat out of the Place writes to it: Hide is how a link that can't change the Place puts it away.
    if (kept) remove.dataset['edit'] = ''
    remove.addEventListener('click', () => removeSplat(loaded.id))
    actions.append(remove)

    row.append(left, actions)
    list.appendChild(row)
  }

  // A kept splat not drawn here: its name, where it would be fetched from, and Show. Nothing is fetched until then.
  for (const entry of keptSplatRows.values()) {
    const { kept } = entry
    const row = document.createElement('div')
    row.className = 'layer-item'

    const left = document.createElement('div')
    const name = document.createElement('div')
    name.className = 'layer-name'
    name.textContent = kept.label
    name.title = kept.url
    const meta = document.createElement('div')
    meta.className = 'ed-say'
    meta.textContent = entry.loading
      ? 'Loading…'
      : entry.message ?? `Kept in this Place · from ${splatAddressSource(kept.url)} · not loaded in this window`
    left.append(name, meta)

    const actions = document.createElement('div')
    actions.className = 'ed-pair'
    const show = document.createElement('button')
    show.className = 'ed-btn is-line is-small'
    show.textContent = 'Show'
    show.disabled = entry.loading
    show.addEventListener('click', () => void addSplat({ kind: 'url', url: apiUrl(kept.url) }, { kept }))
    const remove = document.createElement('button')
    remove.className = 'ed-btn is-line is-small'
    remove.textContent = 'Remove'
    remove.title = 'Take it out of this Place'
    remove.setAttribute('aria-label', remove.title)
    remove.dataset['edit'] = ''
    remove.disabled = entry.loading
    remove.addEventListener('click', () => {
      if (window.confirm(takeOutOfPlaceQuestion(kept.label, false))) void forgetKeptSplat(kept)
    })
    actions.append(show, remove)

    row.append(left, actions)
    list.appendChild(row)
  }
}

/**
 * Picks a thing. Its page opens unless the editor is only putting its own record back (`open` false). `byOpening`: what
 * is put back is the root of the scan the editor picked itself as the place opened, which stays nobody's pick.
 */
function selectEditableObject(obj: THREE.Object3D, open = true, byOpening = false): void {
  sightingSource = undefined
  const scan = scanForObject(obj)
  selectedScanId = scan?.manifest.scanId ?? null
  openingScanId = byOpening ? selectedScanId : null
  void showFrameTags(scan?.manifest.sessionId ?? null, scan?.manifest.scanId)
  // With the Photos tab open, a thing picked in 3D narrows it to the photos that show that thing.
  if (scan && photosTabOpen()) {
    const label = typeof obj.userData['label'] === 'string' ? obj.userData['label'] : obj.name
    photoInventory.focusObject(scan.manifest.scanId, { id: stableObjectId(obj), label })
  }
  selectedTransformTarget = obj
  // editor.pick() already syncs editor.selectedObject for the click-to-pick caller, but
  // the background-reload reattach below calls this directly without a raycast — and
  // setScene() (called unconditionally on every reload, before that reattach runs) resets
  // editor.selectedObject to null regardless. Syncing it here, for every caller, is what
  // keeps handlers that read editor.selectedObject directly (e.g. "Hide Object") working
  // right after a reattach instead of silently no-op-ing on a selection the UI still shows.
  editor.selectObject(obj)
  attachTransformTarget(obj)
  syncThingForms(obj)
  if (open && obj.userData['scope'] !== 'scan-root') pickPage('thing')
  if (selectedScanId) {
    document.querySelectorAll('.scan-item').forEach(el => el.classList.remove('active'))
    scanItems.get(selectedScanId)?.classList.add('active')
  }
  // The map rings the same selection.
  macSplatPanel?.render()
  renderJobTypeHint()
  scanLayers.render()
  applyLayerVisibility()
  // The left panel's Things list marks the picked row, and a pick in the view with the right panel already open opens nothing else.
  refreshPanel()
}

/**
 * The scans have loaded and something was picked meanwhile. Each scan that loaded after the pick reset the editor's own
 * record of it (editor.setScene), and a scan picked before its geometry arrived has not been shown yet.
 */
function keepSelection(newestScanId: string | undefined): void {
  if (selectedTransformTarget) {
    editor.selectObject(selectedTransformTarget)
    return
  }
  if (selectedScanId && loadedScans.get(selectedScanId)?.loaded) {
    // The scan the place opened on stays nobody's pick (openingScanId).
    selectScan(selectedScanId, true, selectedScanId === openingScanId)
    return
  }
  // The picked scan has no geometry to frame. Frame the newest one without picking it.
  const newest = newestScanId ? loadedScans.get(newestScanId) : undefined
  if (newest) fitCamera(newest.root)
}

/**
 * Hand the gizmo to what was picked. A scan root gets the pivot proxy, so it turns about its landmark and
 * not about where the AR session started; anything else gets the gizmo as it always had it (stitch-tools.ts).
 */
function attachTransformTarget(target: THREE.Object3D): void {
  if (stitch) stitch.attach(target)
  else transformControls?.attach(target)
  // A scan loaded again under a move: the handles go round the new one.
  if (floorHandles?.shown) {
    floorHandles.hide()
    floorHandles.show()
  }
  moveMode?.sync()
}

function detachTransformTarget(): void {
  letGoOfMove()
  if (stitch) stitch.detach()
  else transformControls?.detach()
  moveMode?.sync()
}

function clearSelection(): void {
  selectedTransformTarget = null
  selectedScanId = null
  renderPhotosIfShown()
  macSplatPanel?.render()
  scanLayers.render()
  applyLayerVisibility()
  editor.clearSelection()
  detachTransformTarget()
  syncThingForms(null)
  picked = null
  openedRow = null
  renderSenseNovaPanel()
  renderJobTypeHint()
  refreshPanel()
}

/** Fills the forms of the picked thing's page: its note, More details and Advanced. Null empties them. */
function syncThingForms(obj: THREE.Object3D | null): void {
  const thing = obj && obj.userData['scope'] !== 'scan-root' ? obj : null
  detailsPanel.sync(thing)
  fieldsPanel.sync(thing)
  tagMenu?.show(thing ? taggedThing(thing) : null)
  if (!thing) return
  objectPanel.sync(thing)
  const note = document.getElementById('edit-notes') as HTMLTextAreaElement
  if (document.activeElement !== note) note.value = noteOf(thing)
  const tag = editor.getTagInfo(thing)?.tag ?? editor.getInspectorData(thing).tag
  for (const chip of document.querySelectorAll<HTMLElement>('#tag-grid .tag-chip')) chip.classList.toggle('active', chip.dataset['tag'] === tag)
  updateTransformReadout()
}

/** A thing as the category menu reads it. */
function taggedThing(node: THREE.Object3D): TaggedThing {
  const { facts, sources } = nodeFacts(node)
  const category = typeof facts.category === 'string' && facts.category ? facts.category : null
  return {
    id: stableObjectId(node), label: String(node.userData['label'] ?? node.name), category, categorySource: category ? sources.category ?? null : null,
    ...(category && keptVisionValues(node).has('category') ? { categoryKept: true } : {}),
  }
}

function earthFields() {
  const target = selectedTransformTarget
  const scan = target && scanForObject(target)
  if (!world || !target || !scan || target===scan.root || target.userData['scope']==='scan-root') return null
  const earth = objectEarthFrame(world,scan.manifest)
  if (!earth) return null
  const anchor = anchorOf(target)
  return {target,anchor,earth,point:earth.atScene(anchor)}
}

function syncEarthFields() {
  const box = document.getElementById('object-earth')
  if (!box) return
  const fields = earthFields()
  box.hidden = !fields
  if (!fields) return
  const {point} = fields
  const input = (id:string)=>document.querySelector<HTMLInputElement>('#earth-'+id)!
  input('lat').value = point.lat.toFixed(8)
  input('lng').value = point.lng.toFixed(8)
  input('height').value = point.height?.heightM.toFixed(3) ?? ''
  document.getElementById('earth-height-label')!.hidden = !point.height
  setText('earth-datum',point.height?.datum==='orthometric' ? 'Height above '+point.height.geoidModel+' (m)' : 'Ellipsoidal height (m)')
  const accuracy = point.placementAccuracyM==null ? 'unknown accuracy' : 'placement uncertainty '+point.placementAccuracyM.toFixed(1)+' m'
  setText('earth-note',(point.approximate ? 'Approximate · ' : '')+accuracy+'. '+(point.height ? 'Coordinates refer to the object anchor.' : 'Height unknown. Vertical position stays fixed.'))
  setText('earth-feedback','')
}

document.getElementById('apply-earth')?.addEventListener('click',()=>{
  const fields = earthFields()
  if (!fields?.target.parent) return
  const {target,earth,anchor,point} = fields
  const number = (id:string)=>document.querySelector<HTMLInputElement>('#earth-'+id)!.valueAsNumber
  const lat=number('lat'),lng=number('lng')
  const height = point.height ? {...point.height,heightM:number('height')} : null
  if (!(Math.abs(lat)<=90 && Math.abs(lng)<=180) || (height && !Number.isFinite(height.heightM))) {
    setText('earth-feedback','Check the latitude, longitude and height.')
    return
  }
  const at = earthToScene(earth.frame,{lat,lng,height},anchor.y)
  // With no height, keeping scene Y can project a distant target onto the wrong side of Earth.
  const check = earth.atScene(at)
  const residual = geodeticToEnu({lat,lng,altitudeM:0},{lat:check.lat,lng:check.lng,altitudeM:0})
  if (!(Math.hypot(residual.east,residual.north,residual.up) < 0.01)) {
    setText('earth-feedback','This position is outside the local scene. Check the coordinates and Place origin.')
    return
  }
  const next = new THREE.Vector3(at.x,at.y,at.z)
  // Translate the anchor in parent space, preserving any mesh-centre offset, scale and rotation.
  const parent = target.parent!
  parent.updateWorldMatrix(true,false)
  if (Math.abs(parent.matrixWorld.determinant())<1e-12 || !Number.isFinite(next.length())) return
  target.position.add(parent.worldToLocal(next).sub(parent.worldToLocal(anchor)))
  target.updateMatrix()
  target.updateMatrixWorld(true)
  transformControls?.dispatchEvent({type:'objectChange'})
  updateTransformReadout()
  setText('earth-feedback','Moved. Press Done to keep it.')
})

function updateTransformReadout(): void {
  objectPanel.syncTransform()
  syncEarthFields()
  syncMoveNumbers()
  moveMode?.sync()
  selectedTransformTarget?.updateMatrix()
}

async function saveSelectedTransform(target: THREE.Object3D | null = selectedTransformTarget): Promise<void> {
  if (!target) return
  target.updateMatrix()

  const scan = scanForObject(target)
  const scope = target.userData['scope'] === 'scan-root' ? 'scan' : 'object'
  const targetId = scope === 'scan'
    ? (scan?.manifest.filename ?? String(target.userData['filename'] ?? target.name))
    : stableObjectId(target)

  const gen = worldGen
  const transform = serializeTransform(target)
  // Where a move put an object, in its scan's frame, for the readers that have no scene to work it out from.
  const put = scope === 'object' && scan ? movedTo(scan.root, target) : null
  if (put && transform) transform.scanPosition = put
  // The revision the move was made on: the one kept for it under a redraw (./edit-bases.ts), else what is drawn now. The
  // Thing patch a move sends with it is made on it too, so a move of the Thing made elsewhere meanwhile is not written over.
  const base = editBases.baseOf(moveKey(target)) ?? editBases.revision
  await postEditPatch({
    scope,
    scanId: scan?.manifest.scanId,
    targetId,
    transform,
  })
  // What the server holds is what was posted, not whatever the scan shows by now if it was moved again meanwhile.
  stitch?.markSaved(target, transform?.matrix)
  moveMode?.sync()
  if (put && scan) {
    // Not saved until the Thing has it too: a save sent again posts both.
    await moveThingWith(scan.manifest.scanId, targetId, put, gen, base)
    target.userData['savedAt'] = put
  }
  // A node moved again meanwhile keeps the revision its move was made on (./edit-bases.ts); one with no move left, none.
  if (!stitch?.isUnsaved(target)) editBases.forget(moveKey(target))
}

/**
 * A moved object that is a sighting of a Thing moves the Thing, so the move holds over an earlier one made from the
 * headset, and the Thing's objects in the other scans follow. Saved as a place in the Place frame and as the spot in the
 * scan's own, which carries it when that scan is placed again.
 */
async function moveThingWith(scanId: string, targetId: string, put: Vec3, gen: number, base: number): Promise<void> {
  const thing = thingForTarget(targetId, scanId)
  if (!thing || gen !== worldGen) return
  const placement = world?.scans.find((scan) => scan.scanId === scanId)?.localToWorld
  const position = toMm(placement?.length === 16 ? transformPoint(placement, put) : put)
  await postEditPatch({ scope: 'thing', scanId, targetId: thing.thingId, originTargetId: targetId, transform: { position, scanPosition: put } }, base)
  if (gen !== worldGen) return
  const edits = resolvedEdits()
  for (const loaded of loadedScans.values()) if (loaded.loaded) standMovedThings(loaded.root, loaded.manifest, edits, thing.thingId)
  // The checklist was worked out before the other scans' boxes followed.
  scheduleScanHealth()
  refreshPanel()
}

// Traverses like findObjectByTargetId() (:2336) — a plain THREE.Object3D.traverse()
// with a first-match early exit, not hand-rolled recursion.
function firstLod(root: THREE.Object3D): THREE.LOD | null {
  let match: THREE.LOD | null = null
  root.traverse((obj) => {
    if (match) return
    if (obj instanceof THREE.LOD) match = obj
  })
  return match
}

// Test hook: selects a scan's first semantic LOD (by tree order — NOT necessarily the
// same node a raycast would resolve to; see editor_pick.test.ts for that) and drives
// the save-transform round trip through the real selectEditableObject()/
// saveSelectedTransform() path, without a raycast. SceneEditor.pick() skips point-cloud
// and gizmo hits, so a canvas click should reach the object too. That browser path is
// unverified: no browser test clicks the canvas to reach a semantic object. This hook
// stays so the round trip does not depend on a raycast.
// This hook lets 0004's round-trip regression test (tests/mock-editor-homes.spec.ts)
// exercise the LOD save/reload fix without depending on that unrelated fix landing
// first. Double-gated: import.meta.env.DEV is a Vite build-time constant, so `npm run
// build`'s production bundle (what Docker/STATIC_DIR actually serves, per CLAUDE.md)
// dead-code-eliminates this whole block — appending ?mock=editor to a deployed session
// cannot reach it. The ?mock=... query check on top is the same convention
// src/test/webxr-emulation.ts uses for ?mock=webxr, so it still doesn't fire in an
// ordinary `vite dev` session either.
if (TEST_HOOKS_ENABLED) {
  (window as unknown as {
    __editorTest: {
      selectFirstLod: (scanId: string) => { name: string; objectId: string; filename: string; gizmoAttached: boolean } | null
      worldTransform: () => { position: [number, number, number]; scale: [number, number, number] } | null
      nudgeAndSave: (dx: number, dy: number, dz: number) => Promise<boolean>
      selectFirstMesh: (scanId: string) => { name: string; objectId: string } | null
      selectScanRoot: (scanId: string) => { name: string } | null
      firstMeshVisible: (scanId: string) => boolean | null
      originDecal: (scanId: string) => { decal: boolean; arrow: boolean; north: boolean } | null
      selectObject: (scanId: string, objectId: string) => boolean
      objectState: (scanId: string, objectId: string) => Record<string, unknown> | null
      plan: () => Array<{ walls: number; openings: string[]; floors: number; refused: boolean }> | null
      cutAt: () => number | null
      viewPixelOf: (scanId: string, x: number, y: number, z: number) => { x: number; y: number } | null
      lookFrom: (scanId: string, from: [number, number, number], to: [number, number, number]) => boolean
    }
  }).__editorTest = {
    // Selects an object by its id, as a pick in the view does.
    selectObject(scanId: string, objectId: string) {
      const loaded = loadedScans.get(scanId)
      const found = loaded?.loaded ? findObjectByTargetId(loaded.root, objectId) : null
      if (!found || found === loaded!.root) return false
      selectEditableObject(resolveEditTarget(found))
      return selectedTransformTarget !== null && stableObjectId(selectedTransformTarget) === objectId
    },
    // An object's fields as its node holds them now: what the chips and the right panel read.
    objectState(scanId: string, objectId: string) {
      const loaded = loadedScans.get(scanId)
      const found = loaded?.loaded ? findObjectByTargetId(loaded.root, objectId) : null
      if (!found) return null
      const node = resolveEditTarget(found)
      const ud = node.userData as Record<string, unknown>
      return {
        label: ud['label'], tag: ud['tag'], notes: ud['notes'], description: ud['description'],
        descriptionSource: ud['descriptionSource'], facts: ud['facts'], factSources: ud['factSources'],
        labelSource: ud['labelSource'], origin: ud['origin'], hidden: objectHidden(node),
        chip: labels.find((label) => label.target === node)?.text ?? null,
      }
    },
    // What Plan draws: each scan's walls, doors, windows and floors and the height the view is cut at.
    plan() {
      return planOn ? plannedScans().map(({ plan }) => ({ walls: plan.walls.length, openings: plan.openings.map(({ kind }) => kind), floors: plan.floors.length, refused: plan.refused })) : null
    },
    cutAt() {
      return renderer.clippingPlanes[0]?.constant ?? null
    },
    // Puts the 3D camera at `from` looking at `to`, both points in a scan's frame, as a person orbiting there would.
    lookFrom(scanId: string, from: [number, number, number], to: [number, number, number]) {
      const loaded = loadedScans.get(scanId)
      if (!loaded?.loaded) return false
      levelCamera()
      camera.position.copy(loaded.root.localToWorld(new THREE.Vector3(...from)))
      controls.target.copy(loaded.root.localToWorld(new THREE.Vector3(...to)))
      controls.update()
      camera.updateMatrixWorld()
      return true
    },
    // Where a point of a scan (its frame) is drawn in the 3D view, in page pixels.
    viewPixelOf(scanId: string, x: number, y: number, z: number) {
      const loaded = loadedScans.get(scanId)
      if (!loaded?.loaded) return null
      camera.updateMatrixWorld()
      const ndc = loaded.root.localToWorld(new THREE.Vector3(x, y, z)).project(camera)
      const rect = renderer.domElement.getBoundingClientRect()
      return { x: rect.left + ((ndc.x + 1) / 2) * rect.width, y: rect.top + ((1 - ndc.y) / 2) * rect.height }
    },
    selectFirstLod(scanId: string) {
      const loaded = loadedScans.get(scanId)
      if (!loaded) return null
      const found = firstLod(loaded.root)
      if (!found) return null
      // `filename` disambiguates which *generation* this is. loadedScans is keyed by
      // scanId, but a world can hold several scans sharing one scanId (re-uploading a
      // fixture derives the same scanId from its sessionId), and only the last to
      // finish loading survives in the Map — so the same scanId can resolve to a
      // different root across a reload. Returning it lets a caller assert it didn't.
      // selectEditableObject() already syncs editor.selectedObject internally (see
      // its own comment) — no separate editor.selectObject() call needed here.
      selectEditableObject(found)
      return {
        name: found.name,
        objectId: stableObjectId(found),
        filename: loaded.manifest.filename,
        gizmoAttached: transformControls?.object === found,
      }
    },
    // Selects a scan's root through the real selection path, for the scan-root rules in the object panel.
    selectScanRoot(scanId: string) {
      const loaded = loadedScans.get(scanId)
      if (!loaded) return null
      selectEditableObject(loaded.root)
      return { name: loaded.root.name }
    },
    // Selects the scan's first plain mesh through the real selection path. For specs whose
    // synthetic GLB has no semantic LOD for selectFirstLod() to find.
    selectFirstMesh(scanId: string) {
      const loaded = loadedScans.get(scanId)
      if (!loaded) return null
      const meshes: THREE.Mesh[] = []
      loaded.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshes.push(obj)
      })
      const found = meshes[0]
      if (!found) return null
      selectEditableObject(found)
      return { name: found.name, objectId: stableObjectId(found) }
    },
    firstMeshVisible(scanId: string) {
      const loaded = loadedScans.get(scanId)
      if (!loaded) return null
      const meshes: THREE.Mesh[] = []
      loaded.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshes.push(obj)
      })
      return meshes[0]?.visible ?? null
    },
    // Which parts of a scan's calibrated origin are drawn: the decal, its heading arrow, its north tick.
    originDecal(scanId: string) {
      const loaded = loadedScans.get(scanId)
      if (!loaded) return null
      return {
        decal: loaded.root.getObjectByName(COMMITTED_ORIGIN_NAME) !== undefined,
        arrow: loaded.root.getObjectByName('origin heading arrow') !== undefined,
        north: loaded.root.getObjectByName('origin north') !== undefined,
      }
    },
    worldTransform() {
      if (!selectedTransformTarget) return null
      const pos = new THREE.Vector3()
      const scl = new THREE.Vector3()
      selectedTransformTarget.getWorldPosition(pos)
      selectedTransformTarget.getWorldScale(scl)
      return { position: [pos.x, pos.y, pos.z], scale: [scl.x, scl.y, scl.z] }
    },
    async nudgeAndSave(dx: number, dy: number, dz: number) {
      if (!selectedTransformTarget || !world) return false
      selectedTransformTarget.position.x += dx
      selectedTransformTarget.position.y += dy
      selectedTransformTarget.position.z += dz
      selectedTransformTarget.updateMatrixWorld(true)
      // A real drag fires TransformControls' objectChange listener (updates the Edit
      // panel readout and HUD) — this mutates position directly, so fire it too.
      transformControls?.dispatchEvent({ type: 'objectChange' })
      await saveSelectedTransform()
      return true
    },
  }
}

/** The save key of an object's fields: its stable id, so a reload of its scan (preview, then full GLB) keeps the key. */
function objectFieldsKey(obj: THREE.Object3D): string {
  return `fields:${stableObjectId(obj)}`
}

/**
 * Posts what is staged for one object (objectFields): one patch with only the changed fields, against its Thing when
 * one claims it, else against the object. Nothing staged, nothing posted: an earlier run took it.
 */
async function postObjectFields(obj: THREE.Object3D, key: string): Promise<void> {
  if (!world) throw new Error('Place not loaded yet')
  const staged = objectFields.get(key)
  if (!staged || isEmptyObjectFields(staged)) return
  const body = objectFieldsBody(staged)
  const scan = scanForObject(obj)
  const originTargetId = stableObjectId(obj)
  const thing = thingForTarget(originTargetId)
  try {
    // Against the revision drawn when the fields were staged (saveObjectFields), not the one drawn now (./edit-bases.ts).
    await postEditPatch({
      scope: thing ? 'thing' : 'object',
      scanId: scan?.manifest.scanId,
      targetId: thing?.thingId ?? originTargetId,
      originTargetId: thing ? originTargetId : undefined,
      ...body,
    }, editBases.baseOf(key))
  } catch (error) {
    // The fields someone else changed first were dropped (postEditPatch). What is still staged is this person's change to
    // other fields: sent again on its own, against the revision they were made on, which no patch of those fields is
    // newer than. Nothing left staged takes its revision with it: a field made again is made on the world drawn now.
    if (isEditConflictError(error) && !isEmptyObjectFields(objectFields.get(key))) void editSaves.save(key, () => postObjectFields(obj, key))
    if (isEmptyObjectFields(objectFields.get(key))) editBases.forget(key)
    throw error
  }
  objectFields.settle(key, body)
  if (isEmptyObjectFields(objectFields.get(key))) editBases.forget(key)
}

/**
 * Changes an object's fields (label, semantic tag, notes, description, facts): shown at once, then saved through the
 * right panel's save queue in one patch with only the fields changed since the last save. A `null` puts a field back
 * to the scan's value. Resolves false when the save did not reach the server.
 */
function saveObjectFields(obj: THREE.Object3D, fields: ObjectFieldsPatch): Promise<boolean> {
  if (obj.userData['scope'] === 'scan-root') return Promise.resolve(false)
  const key = objectFieldsKey(obj)
  applyObjectFields(obj, fields)
  objectFields.stage(key, fields)
  editBases.stage(key)
  editor.syncFromUserData(obj, fields.category !== undefined ? true : undefined)
  objectEdited(obj)
  return editSaves.save(key, () => postObjectFields(obj, key))
}

/** Everything that shows an object's fields, after they changed: its chip, the panels, the lists, the map. */
function objectEdited(obj: THREE.Object3D): void {
  refreshLabelFor(obj)
  if (selectedTransformTarget === obj) tagMenu?.show(taggedThing(obj))
  refreshPanel()
  photoInventory.refresh()
}

/**
 * Rename: a label patch for the object, with nothing else in it. Its scan's own
 * label is kept (baseFields), so a clear can put it back.
 */
function renameSelectedObject(obj: THREE.Object3D, name: string): Promise<boolean> {
  editor.renameObject(obj, name)
  return saveObjectFields(obj, { label: name })
}

// ─── Plan files, objects added by hand, and Fill with AI's picture ───────────

/** Reads the floor-plan file of each of these scans, once and draws Plan again when they arrive. */
async function ensureFloorPlanFiles(scanIds: string[]): Promise<void> {
  const gen = worldGen
  const wanted = scanIds.filter((scanId) => !floorPlanFiles.has(scanId))
  if (wanted.length === 0) return
  for (const scanId of wanted) floorPlanFiles.set(scanId, { plan: null, loading: true })
  await Promise.all(wanted.map(async (scanId) => {
    const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
    let plan: PlanFileData | null = null
    if (scan) {
      const manifest = await readFloorPlanManifest(scan, (url) => fetchScanFile(url, { cache: 'no-cache' }))
      if (manifest.state === 'found' && manifest.value.status === 'ok') {
        const file = await readArtifact<unknown>(floorPlanJsonUrl(scan, manifest.value.createdAt || 'ok'), (url) => fetchScanFile(url))
        if (file.state === 'found') plan = readFloorPlanFile(file.value)
      }
    }
    if (gen === worldGen) floorPlanFiles.set(scanId, { plan, loading: false })
  }))
  if (gen !== worldGen) return
  drawPlan()
  drawHomes()
  drawShow()
}

/** Turns Add a thing on or off. Measuring is turned off while it is on: both take the next click. */
function setAddToolActive(on: boolean): void {
  if (on && !canEdit()) return
  if (on) setMeasuring(null)
  addTool.setActive(on)
  drawTools()
}

/** A click of Add a thing: the surface point under it, else the point on the floor: of the room under it on the plan, of the picked scan or of the only one. */
function placeObjectAt(ndx: number, ndy: number): void {
  const hit = addTool.surfaceAt(ndx, ndy, camera, transformControls?.getHelper() ?? null)
  const owner = hit ? scanForObject(hit.object) : null
  let target: { scanId: string; position: Vec3 } | null = null
  if (hit && owner?.loaded) {
    const local = owner.root.worldToLocal(hit.point.clone())
    target = { scanId: owner.manifest.scanId, position: { x: local.x, y: local.y, z: local.z } }
  } else {
    const ray = addTool.rayAt(ndx, ndy, camera)
    const scan = scanToAddTo(planOn ? scanUnder(ray) : [])
    const floor = scan ? rayOnScanFloor(ray, scan.root, scanMapData(scan.root).floorY ?? 0) : null
    if (scan && floor) target = { scanId: scan.manifest.scanId, position: { x: floor.x, y: floor.y, z: floor.z } }
  }
  if (!target) {
    say({ message: pressed(missWords(), TOUCH), kind: 'err' })
    return
  }
  setAddToolActive(false)
  const placing = roomView?.isPlacing === true
  // Added on Plan, it is placed from the map, as the Room map's were.
  void addUserObject(target.scanId, target.position, planOn ? 'editor-map' : 'editor-3d').then((result) => {
    if (!placing || !roomView) return
    const name = result?.objectId ? roomPlacedName : null
    roomView.placed(name)
    if (!name) return
    decorateRoomChips()
    // Placed by hand, the thing named from a photo leaves Check these: its own row is hidden with its tag edit.
    if (roomIntent.kind === 'place' && roomIntent.from) {
      void fetch(withAccessToken(`/scans/${encodeURIComponent(roomIntent.from)}/tag-edits`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ objectId: roomIntent.objectId, visible: false }),
      }).catch(() => {})
    }
  })
}

/** A new id for an object added by hand. */
function newObjectId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The labels the new-object form offers: the one tag menu's (TAG_MENU, src/shared/thing-categories.ts), in its order,
 * then the labels in this Place. The form names the thing; its tag editor files it under a group.
 */
function newObjectSuggestions(): string[] {
  return [...TAG_MENU_LABELS, ...labelOptions(catalogueRows().map((row) => row.catalogue))]
}

/**
 * Adds an object by hand at a point of a scan (its frame): asks for its name, draws its marker at once and selects it,
 * and saves a create patch (EditPatch.create: `targetId` `<scanId>:user-<uuid>`, `transform.position` in the scan
 * frame). Replay draws it again from that patch on every load. A server that refuses it for good takes the marker back
 * out and says why; a save that only failed stays pending and is sent again with the next save.
 *
 * Resolves what happened, as the toast says it and the new object's id; null when nothing was added (the person
 * cancelled, or the Place or scan changed while the form was open). `where` finishes the form's title.
 */
async function addUserObject(
  scanId: string,
  position: Vec3,
  placedFrom: 'editor-3d' | 'editor-map' | 'editor-photo',
  where?: string,
): Promise<{ message: string; objectId: string | null } | null> {
  const asked = loadedScans.get(scanId)
  if (!asked?.loaded || !world) return null
  const gen = worldGen
  const askLabel = roomPlaceLabel
  const label = askLabel ? await askLabel() : await promptObjectLabel({
    where: where ?? `in ${roomOrScan(asked.manifest)}`,
    suggestions: newObjectSuggestions(),
  })
  if (askLabel) {
    roomPlaceLabel = null
    roomPlacedName = label
  }
  // The scan may have been loaded again (its full GLB after the preview) while the form was open.
  const loaded = loadedScans.get(scanId)
  if (!label || gen !== worldGen || !loaded?.loaded) return null
  const targetId = userObjectTargetId(scanId, newObjectId())
  const marker = createUserObjectMarker({ targetId, scanId, label, position, placedFrom, patchId: '', createdAt: new Date().toISOString() })
  if (ROOM_VIEW_ON || DESK_ON) drawThing(marker, shapeDrawn(marker))
  loaded.root.add(marker)
  adoptNewObject(loaded, marker)
  selectEditableObject(marker)
  const key = `create:${targetId}`
  // Made on the world drawn now (./edit-bases.ts). No other patch names a new object, so none can be newer than it.
  const base = editBases.revision
  let failure: unknown = null
  const saved = await editSaves.save(key, async () => {
    try {
      await postEditPatch({
        scope: 'object',
        scanId,
        targetId,
        label,
        create: { kind: 'object', origin: 'user', placedFrom },
        transform: { position: { x: position.x, y: position.y, z: position.z } },
      }, base)
    } catch (error) {
      failure = error
      throw error
    }
  })
  if (gen !== worldGen) return null
  let message: string
  if (saved) {
    message = `Added ${label}.`
  } else if (isPermanentEditError(failure)) {
    removeNewObject(loaded, marker)
    // The refused create is not sent again, and it no longer counts as an unsaved change: the object is gone.
    void editSaves.save(key, async () => {})
    message = `The server did not take the new object: ${errorMessage(failure)}`
    say({ message, kind: 'err' })
    return { message, objectId: null }
  } else {
    message = `${label} is added here but not saved yet: it is sent again with the next save.`
  }
  say({ message, kind: saved ? 'ok' : 'err' })
  return { message, objectId: stableObjectId(marker) }
}

/** True when `obj` is `root` or under it. */
function isUnder(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (node === root) return true
  }
  return false
}

/** Puts an object added after its scan loaded where a loaded scan's objects are: a layer, its bounds, its chip, the lists, the map. */
function adoptNewObject(loaded: LoadedScan, node: THREE.Mesh): void {
  baseOf(node)
  noteSavedPlaces(loaded.root, [node])
  addLayerNode(loaded.layerNodes, 'mesh', node)
  addDetectionBounds(node, node, loaded.manifest.scanId, loaded.layerNodes)
  createLabel(chipText(node), node.getWorldPosition(new THREE.Vector3()), {
    object: node,
    scanId: loaded.manifest.scanId,
    layerType: 'labels',
    target: node,
  })
  editor.syncFromUserData(node)
  applyLayerVisibility()
  refreshPanel()
  photoInventory.refresh()
}

/** Takes an object added in this session back out of the scene and of everything adoptNewObject put it in. */
function removeNewObject(loaded: LoadedScan, node: THREE.Object3D): void {
  if (selectedTransformTarget === node) clearSelection()
  node.removeFromParent()
  for (const nodes of loaded.layerNodes.values()) {
    for (const member of [...nodes]) if (isUnder(member, node)) nodes.delete(member)
  }
  detectionBoundsObjects = detectionBoundsObjects.filter((obj) => !isUnder(obj, node))
  labels = labels.filter((label) => {
    if (label.target !== node) return true
    label.el.remove()
    return false
  })
  refreshPanel()
  photoInventory.refresh()
}

/**
 * Fill with AI's picture of an object: the crop the scanner kept with it, else a render of what was scanned around it in
 * the 3D view. Null when there is neither.
 *
 * The crop is a file beside the scan, which the node's `thumbnailUrl` references (src/shared/scan-crops.ts); a scan
 * uploaded before that carries it as a data URL, `thumbnailDataUrl`, which is still read.
 */
async function objectPicture(obj: THREE.Object3D): Promise<Blob | null> {
  return await objectCrop(obj) ?? renderObjectPicture(obj)
}

/** Whether the scanner kept a crop of the photo it saw the object in. */
function hasCrop(obj: THREE.Object3D): boolean {
  return cropPathOf(obj.userData['thumbnailUrl']) !== null || String(obj.userData['thumbnailDataUrl'] ?? '').startsWith('data:image/')
}

async function objectCrop(obj: THREE.Object3D): Promise<Blob | null> {
  const cropPath = cropPathOf(obj.userData['thumbnailUrl'])
  if (cropPath) {
    try {
      const response = await fetch(withAccessToken(cropPath))
      if (response.ok) return await response.blob()
    } catch {
      // Not reachable: the data URL, if the node has one, else a render.
    }
  }
  const thumbnail = obj.userData['thumbnailDataUrl']
  if (typeof thumbnail === 'string' && thumbnail.startsWith('data:image/')) {
    try {
      return await (await fetch(thumbnail)).blob()
    } catch {
      // An unreadable data URL is no picture.
    }
  }
  return null
}

/**
 * A JPEG of the 3D view framed on one object, seen from the direction the camera looks now, of what was scanned there
 * (./object-picture.ts). The editor's own geometry is left out of the shot: every object's box, stock proxy or marker,
 * this object's too, and the room's see-through planes and meshes, so the vision model is never shown a placeholder to
 * describe. Null when nothing scanned is in the shot: a scan with no point cloud, splat or coloured mesh there.
 */
async function renderObjectPicture(obj: THREE.Object3D): Promise<Blob | null> {
  if (!scene) return null
  const box = new THREE.Box3().setFromObject(obj)
  if (box.isEmpty()) return null
  const center = box.getCenter(new THREE.Vector3())
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.15)
  const canvas = renderer.domElement
  const shot = new THREE.PerspectiveCamera(50, Math.max(0.1, canvas.width / Math.max(1, canvas.height)), 0.01, 500)
  const direction = camera.getWorldDirection(new THREE.Vector3())
  shot.position.copy(center).addScaledVector(direction, -(radius / Math.sin(THREE.MathUtils.degToRad(shot.fov / 2))) * 1.15)
  shot.lookAt(center)
  shot.updateMatrixWorld(true)
  // Outlines hide the dots and paint over the capture's own colours, as colouring by kind does, so the shot is of the
  // scans as they are. The look is put back below.
  const look = editor.mode
  const drawAs = (mode: ViewMode): void => {
    if (editor.mode === mode) return
    editor.setMode(mode)
    applyLayerVisibility()
  }
  drawAs('solid')
  // A solid home is drawn from a plan. The shot is of what was scanned, which the home stands in for.
  const instead = homeInstead
  if (instead.size > 0) {
    homeInstead = new Set()
    applyLayerVisibility()
  }
  // The gizmo is not part of the object, the street map is not of the room, and nothing the editor draws for the objects
  // and the room is scanned. They are hidden for the shot only: the canvas is read in the same task as the render, before
  // it is shown.
  const roots = [...loadedScans.values()].filter((loaded) => loaded.loaded).map((loaded) => loaded.root)
  const aside = [transformControls?.getHelper(), scene.getObjectByName('Map plane'), ...[...solidHomes.values()].map(({ group }) => group ?? undefined)].filter((node) => node !== undefined)
  const hidden = [...aside, ...pictureHiddenNodes(roots)]
  const wasVisible = hidden.map((node) => node.visible)
  for (const node of hidden) node.visible = false
  let dataUrl: string | null = null
  try {
    if (scannedInView(scene, shot, splatsAround(obj))) {
      renderer.render(scene, shot)
      dataUrl = canvas.toDataURL('image/jpeg', 0.85)
    }
  } finally {
    hidden.forEach((node, index) => { node.visible = wasVisible[index]! })
    drawAs(look)
    if (instead.size > 0) {
      homeInstead = instead
      applyLayerVisibility()
    }
  }
  if (!dataUrl) return null
  try {
    return await (await fetch(dataUrl)).blob()
  } catch {
    return null
  }
}

/** The splats drawn around an object: its scan's (trained, or a Scan layers row's), and any splat loaded by hand. */
function splatsAround(obj: THREE.Object3D): THREE.Object3D[] {
  const scanId = scanForObject(obj)?.manifest.scanId
  const own = scanId ? [scanSplatLayers.get(scanId)?.loaded?.mesh, scanLayers.drawnSplat(scanId)] : []
  return [...own.filter((splat) => splat != null), ...[...loadedSplats.values()].map((splat) => splat.mesh)]
}

/** Whether a node is one of a second pass's own markers (splat detection, placed objects), not the scan's. */
function inOverlay(node: THREE.Object3D): boolean {
  for (let current: THREE.Object3D | null = node; current; current = current.parent) {
    if (current.userData['overlay'] === true) return true
  }
  return false
}

function thingForTarget(targetId: string, scanId?: string) {
  if (!world) return null
  const observation = (world.thingObservations ?? []).find(obs => obs.targetId === targetId && (!scanId || obs.scanId === scanId))
  if (!observation) return null
  return (world.things ?? []).find(thing => thing.thingId === observation.thingId) ?? null
}

/**
 * A patch body as the route takes it. `category` and `notes` take a `null` as a clear, as `label` does: the route keeps
 * it (the server's EditPatch types widen to match).
 */
type PatchBody = Omit<Partial<EditPatch>, 'category' | 'notes'> & {
  targetId: string
  scope: EditPatch['scope']
  category?: string | null
  notes?: string | null
}

/**
 * A save the server refused (409) while its Place is still on screen: the world the refusal answered with is drawn.
 * When someone else changed a field the save changes (`fields`, TAM-7), the save's value is dropped from what the editor
 * holds unsaved first, the fields and the move alike, so the redraw does not lay it over theirs and a later save of the
 * object does not send it again over a change its person never saw (./edit-conflict.ts).
 */
function takeEditRefusal(body: PatchBody, reply: RefusalReply, fields: string[] | null, deletionRevision: number): void {
  const node = fields ? patchBodyNode(body) : null
  if (fields) objectFields.drop(`fields:${body.originTargetId ?? body.targetId}`, fields)
  if (reply.world) {
    world = scopeWorldToActiveProject(reply.world, deletionRevision)
    drawTakenWorld(null, [body.scanId ?? null], node && fields?.includes('transform') ? node : null)
    renderWorldPanel()
  }
  if (node) {
    if (node.userData['scope'] !== 'scan-root') objectEdited(node)
    if (selectedTransformTarget === node) syncThingForms(node)
    if (fields?.includes('visible')) applyLayerVisibility()
  }
  stitch?.refresh()
}

/**
 * Posts one patch and takes the world the server answers with. `base` is the revision the edit was made against, which
 * a staged edit's save hands in (editBases.baseOf). Without it, a move is made against the revision its node's move was
 * kept under a redraw at (redrawPatchedScans), and anything else, or a move no redraw went over, against the revision
 * drawn now: a save made at once (Save Transform, a catalogue relabel, a register proposal).
 * The service worker is asked to keep no copy of it. This page keeps what isn't saved and sends it again (editSaves), and a
 * copy kept there as well would be stored first and have the person's own later edit refused for it.
 */
async function postEditPatch(body: PatchBody, base?: number): Promise<void> {
  if (!world) throw new Error('Place not loaded yet')
  const gen = worldGen
  const deletionRevision = scanDeletionRevision
  const response = await fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/patches`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
    // The revision of the log this editor had drawn when the edit was made (TAM-7, ./edit-bases.ts): a patch stored
    // after it that changed the same field of the same object was not on screen when the person chose this value, so the
    // server refuses the save rather than write over it. This editor's own answered patches move it on only while no
    // other patch lies between, and one drawn after the edit was made never does.
    body: JSON.stringify({ ...body, baseRevision: base ?? movedNodeBase(body) ?? editBases.revision }),
  })
  if (response.status === 409) {
    // The server answers with the world as it is. When someone else changed a field this save changes (TAM-7), their
    // value is drawn and this save's value is dropped from what the editor holds unsaved (takeEditRefusal).
    const text = await response.text()
    const reply = readRefusalReply(text)
    const fields = reply.conflicts.length > 0 ? conflictingFields(body, reply.conflicts) : null
    if (gen === worldGen) takeEditRefusal(body, reply, fields, deletionRevision)
    if (fields) {
      editConflictNote = conflictCopy(fields, reply.conflicts, reply.error)
      throw Object.assign(new Error(editConflictNote), { status: 409, conflict: true })
    }
    throw Object.assign(new Error(`409 ${text}`), { status: 409 })
  }
  if (!response.ok) {
    // A 401 can be a sign-in that ended in another tab. It is asked first, so what is said of this refusal names the sign-in.
    if (response.status === 401) await recheckSignIn()
    throw await httpError(response)
  }
  const payload = await response.json() as PatchResponse
  // The patch is saved either way. Only a Place still on screen takes the returned world.
  if (gen !== worldGen) return
  // An object edit the server stored can be undone (TAM-14).
  objectUndo.record(payload.patch)
  // The patch response carries every scan in the world. Scope it the way the
  // loaders do, or a save would pull other places' scans into this view.
  world = scopeWorldToActiveProject(payload.world, deletionRevision)
  // It can hold patches other editors stored since this editor last drew: drawn now, as takeRemotePatches draws them,
  // with what is still unsaved on top. This save's own patch is on screen already.
  if (drawTakenWorld(payload.patch ?? null)) refreshPanel()
  renderWorldPanel()
  refreshScanMeta()
  stitch?.refresh()
  renderObjectUndo()
}

/**
 * Take back the last saved move of a scan (the server's revert route) and keep the world it answers with.
 * `patchId` is the move the person saw as the last one: the server refuses with a 409 if another came after.
 * What is asked and what is done with the answer is in patch-revert.ts.
 */
async function postPatchRevert(scanId: string, patchId: string): Promise<void> {
  if (!world) throw new Error('Place not loaded yet')
  const gen = worldGen
  const deletionRevision = scanDeletionRevision
  const path = `/worlds/${encodeURIComponent(world.shareSlug)}/patches/revert`
  await requestRevert({
    post: (body) => fetch(withAccessToken(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }),
    refused: httpError,
    stillCurrent: () => gen === worldGen,
    take: (answered, patch) => {
      // The stitching tools put the scan where the undo left it (undoLastSave), and tell a move made meanwhile by where
      // the scan is now: one not moved stays where it is while other editors' patches are drawn.
      const root = loadedScans.get(scanId)?.root
      const was = root && !stitch?.isUnsaved(root) ? matrixOf(root) : null
      world = scopeWorldToActiveProject(answered, deletionRevision)
      if (drawTakenWorld(patch)) refreshPanel()
      if (root && was && !matricesClose(matrixOf(root), was)) {
        applyMatrix(root, was)
        stitch?.markSaved(root, was)
      }
      renderWorldPanel()
      refreshScanMeta()
      stitch?.refresh()
    },
  }, scanId, patchId)
}

/** The node a patch body names in the loaded scans: the scan's root for a scan patch, else the object (a Thing patch names it by `originTargetId`). */
function patchBodyNode(body: PatchBody): THREE.Object3D | null {
  const loaded = body.scanId ? loadedScans.get(body.scanId) : undefined
  if (!loaded?.loaded) return null
  if (body.scope === 'scan') return loaded.root
  const found = findObjectByTargetId(loaded.root, body.originTargetId ?? body.targetId)
  return found ? resolveEditTarget(found) : null
}

function serializeTransform(obj: THREE.Object3D): EditPatch['transform'] {
  obj.updateMatrix()
  return {
    matrix: obj.matrix.toArray(),
    position: { x: obj.position.x, y: obj.position.y, z: obj.position.z },
    rotation: { x: obj.quaternion.x, y: obj.quaternion.y, z: obj.quaternion.z, w: obj.quaternion.w },
    scale: { x: obj.scale.x, y: obj.scale.y, z: obj.scale.z },
  }
}

// ─── Panels ──────────────────────────────────────────────────────────────────

function inventoryItems(scanId: string | null = null, edits: ResolvedEdits = resolvedEdits()): InventoryItem[] {
  if (!world) return []
  const observations = world.thingObservations ?? []
  // What a person set on an object, whichever scan of its Thing they set it in: what the 3D view shows too.
  const userLabelIn = (targetScanId: string, targetId: string): string | null =>
    edits.objects.get(objectKey(targetScanId, targetId))?.tag.label ?? null

  /**
   * The objects of the loaded scans, one per object node (its LOD, the node a pick and the patches name), hidden and
   * deleted ones left out. `only` narrows them, e.g. to the objects added by hand.
   */
  const loadedObjectItems = (only: (node: THREE.Object3D) => boolean = () => true): InventoryItem[] => {
    const records: InventoryItem[] = []
    for (const [loadedScanId, loaded] of loadedScans) {
      if (!loaded.loaded || (scanId && loadedScanId !== scanId)) continue
      loaded.root.updateMatrixWorld(true)
      // The second passes (splat detection, placed objects) draw their own markers under the scan. Where the scan has
      // objects of its own they would list most of them twice, so they are listed only for a scan that has none.
      const nodes = objectNodesOf(loaded.root)
      const own = nodes.filter((node) => !inOverlay(node))
      for (const node of own.length > 0 ? own : nodes) {
        if (!only(node) || objectHidden(node)) continue
        const data = node.userData as Record<string, unknown>
        // `label` can already carry a relabel from applyStoredPatches(); the scan's own label is kept under
        // baseFields, so the row can show it under a relabel. The renderer can label an optimized proxy that no longer
        // has a Mesh below it: it is still a real identified item (objectNodesOf follows createSemanticLabels' rule).
        const label = typeof data['label'] === 'string' ? data['label'] : ''
        if (!label) continue
        const position = node.getWorldPosition(new THREE.Vector3())
        const id = stableObjectId(node)
        const own = baseOf(node).label ?? label
        const relabel = userLabelIn(loadedScanId, id)
        const origin = data['origin'] === 'user' || data['origin'] === 'scene' ? data['origin'] : undefined
        records.push({
          id,
          label: own,
          scanId: loadedScanId,
          position: { x: position.x, y: position.y, z: position.z },
          confidence: typeof data['confidence'] === 'number' ? data['confidence'] : null,
          source: 'detection',
          // An object added by hand was named by its create patch: that name is its own, not a relabel.
          userLabel: relabel && relabel !== own ? relabel : null,
          originTargetId: null,
          ...(origin ? { origin } : {}),
        })
      }
    }
    return records
  }

  if (world.things.length > 0) {
    const things: InventoryItem[] = world.things.flatMap((thing) => {
      const edit = edits.things.get(thing.thingId)
      // A Thing a person hid or deleted is not listed, nor is one under a scan where they deleted its box.
      if (!edit || edit.gone) return []
      const seen = scanId ? edit.sightings.filter((sighting) => sighting.scanId === scanId) : edit.sightings
      if (scanId && seen.length === 0) return []
      const observation = latestSighting(seen) ?? observations.find((candidate) => candidate.thingId === thing.thingId)
      return [{
        id: thing.thingId,
        label: thing.canonicalLabel,
        scanId: observation?.scanId ?? thing.lastSeenScanId,
        observedAt: observation?.observedAt,
        position: edit.position ?? observation?.worldPos ?? thing.position,
        confidence: observation?.confidence ?? null,
        source: 'thing' as const,
        userLabel: edit.tag.label ?? null,
        originTargetId: observation?.targetId ?? null,
      }]
    })
    // What no Thing holds a sighting of is a row of its own, as the server's inventory lists it (server/inventory.ts): an
    // object added by hand, and what a scan saw that matching has not met (a scan added since it last ran, one outside
    // the Place frame, a guessed position). A Place with Things must not hide them.
    const claimed = new Set(observations.map((observation) => objectKey(observation.scanId, observation.targetId)))
    const loose = loadedObjectItems((node) => {
      const loadedScanId = scanForObject(node)?.manifest.scanId
      return !loadedScanId || !claimed.has(objectKey(loadedScanId, stableObjectId(node)))
    })
    return [...things, ...loose.map((item): InventoryItem => (item.origin ? item : { ...item, unlinked: true }))]
  }

  // A correspondence job has not run yet. Surface the actual labelled nodes in
  // each loaded GLB rather than hiding the inventory behind that later step.
  return loadedObjectItems()
}

const showFrameTags = createFrameTagPanel(
  document.getElementById('frame-tags')!,
  (path, signal) => fetch(withAccessToken(path), { signal, cache: 'no-store', redirect: 'error' }),
  (path, signal) => pictureUrl(path, accessToken, signal),
  {
    // Confirm one object saves a thing, so somebody who can't change the place isn't offered the check.
    path: scanId => world && canEdit() ? '/worlds/' + encodeURIComponent(world.shareSlug) + '/photo-candidates/' + encodeURIComponent(scanId) : null,
    async approve(item, label) {
      if (!world || selectedScanId !== item.scanId || !world.scans.some(s => s.scanId === item.scanId)) throw new Error('Scan changed')
      await postEditPatch({
        scope: 'object', targetId: item.scanId + ':user-' + item.id, scanId: item.scanId, label,
        create: { kind: 'object', origin: 'user', placedFrom: 'editor-photo' },
        transform: { position: item.position },
      })
    },
  },
)

/** Notes the service worker holds until the server answers, shown as not sent yet (./notes-not-sent.ts). */
const notesNotSent = new NotesNotSent()

/** The notes on what the view is in: the room's own and its scans', or all of the place's, newest first. */
function panelNotes(): PanelNote[] {
  const room = homePicked
  const here = (note: { areaId?: string | null; scanId?: string | null }): boolean =>
    room === null || note.areaId === room || (note.scanId ? inRoomHere(note.scanId) : false)
  // A note the worker still holds was written after the server's were read, so it is the newest.
  const held = world ? notesNotSent.of(world.shareSlug).filter(here).map((note) => ({ body: note.body, who: note.says ?? NOT_SENT_YET })) : []
  return [...held, ...(world?.comments ?? [])
    .filter(here)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((note) => {
      const at = Date.parse(note.createdAt)
      return { body: note.body, who: Number.isFinite(at) ? scanWhen(at, Date.now()) : '' }
    })]
}

async function addReviewComment(): Promise<void> {
  if (!world) return
  const input = document.getElementById('review-comment-input') as HTMLTextAreaElement | null
  const status = document.getElementById('review-comment-status')
  const button = document.getElementById('review-comment-submit') as HTMLButtonElement | null
  const body = input?.value.trim() ?? ''
  if (!body) {
    if (status) status.textContent = ROOM_COPY.noNote
    input?.focus()
    return
  }
  if (button) button.disabled = true
  if (status) status.textContent = 'Saving…'
  // Written with a scan's page open, it is that scan's too: it shows with the scan's room, No room as well.
  const about = {
    ...(pickedPage() === 'scan' && selectedScanId ? { scanId: selectedScanId } : {}),
    ...(homePicked === null || homePicked === NO_ROOM_ID ? {} : { areaId: homePicked }),
  }
  try {
    const place = world.shareSlug
    const response = await fetch(withAccessToken(`/worlds/${encodeURIComponent(place)}/comments`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, ...about }),
    })
    if (!response.ok) throw await refusalError(response)
    // The service worker holds a note while the server can't be reached. Its reply is no note. What was written shows
    // at once, marked as not sent yet, until the worker says the server has it (takeHeldNote).
    const heldAs = await heldNoteId(response)
    if (heldAs !== null) {
      notesNotSent.add({ queueId: heldAs, place, body, ...about })
    } else {
      const comment = await response.json() as ReviewComment
      ;(world.comments ??= []).unshift(comment)
    }
    if (input) input.value = ''
    if (status) status.textContent = ''
    refreshPanel()
  } catch (error) {
    if (status) status.textContent = `The note wasn't added: ${errorMessage(error)}`
  } finally {
    if (button) button.disabled = false
  }
}

function renderWorldPanel(): void {
  if (!world) return

  // optimize-scan runs as a WorldJob since the 01-merge-jobs wave (ADR 0003),
  // but the Processing Queue panel keeps its pre-merge scope: optimize-scan
  // surfaces only as the per-scan status chip (via the 'job-update' event),
  // never in this list — every upload would otherwise push a row here and,
  // with the list capped at 8, crowd out the reconstruction jobs this panel
  // exists to show.
  const queueJobs = world.jobs.filter(job => job.type !== 'optimize-scan')
  renderPlacementFlag()
  setText('toolbar-project-name', world.name)
  drawJobsLine()
  renderJobs(queueJobs)
  renderJobTypeHint()
  renderWorldExportLink()
  renderSenseNovaPanel()
  renderHiddenObjects()
  registerProposals ??= mountRegisterProposals(registerProposalHost)
  registerProposals.render()
  refreshPanel()
  if (selectedScanId) renderQualityProcessing(selectedScanId)
}

// The alignment checks the server proposes (the place-register job). The cards, the preview and the Apply rules live in
// ./register-proposal; this hands them the editor's world, its patch writer and the loaded scans.
let registerProposals: RegisterProposals | null = null
const registerProposalHost = {
  world: () => world,
  // The card names a scan by the name a person gave it, also one given after the check. One with none goes by the name it
  // is stored under now, a walk's own file name, so two walks of one room read apart where it compares them. An Undo of a
  // first name given before the check takes that name off the card too.
  scanName: (scanId: string) => {
    const scan = world?.scans.find((one) => one.scanId === scanId)
    return scan ? ownScanName(scan, scanNameAbout(scan)) ?? (scan.name || scan.filename) : null
  },
  postPatch: async (body: Parameters<typeof postEditPatch>[0]) => {
    const gen = worldGen
    const scan = body.scanId && loadedScans.get(body.scanId)
    if (scan && stitch?.isUnsaved(scan.root)) throw new Error('Save or discard your move before applying this alignment.')
    await postEditPatch(body)
    if (gen !== worldGen) throw new Error('The Place changed. Reopen the original Place to check its alignment.')
  },
  worldGroup: () => worldGroup,
  scanPoints: (scanId: string) => loadedScans.get(scanId)?.points ?? [],
  moveScan: (scanId: string, matrix: number[]) => {
    const loaded = loadedScans.get(scanId)
    if (!loaded) return
    // A drag made during the request stays on top. Discard should return to the accepted fix.
    if (!stitch?.isUnsaved(loaded.root)) {
      applyMatrix(loaded.root, matrix)
      if (selectedTransformTarget === loaded.root) attachTransformTarget(loaded.root)
    }
    stitch?.markSaved(loaded.root, matrix)
    updateTransformReadout()
  },
  // "Check with photos": the same alignment check, asked to use the scan's camera photos as well (server/register/place_register_sfm.ts).
  queuePhotoCheck: async (scanId: string) => {
    if (!world) return
    // Asked of the server itself, as queueJob asks: a job is queued now or not at all (JobRequestUnsent).
    const response = await reached(fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
      body: JSON.stringify({ type: 'place-register', scanId, payload: { method: 'sfm', source: 'viewer', requestedAt: new Date().toISOString() } }),
    }))
    if (!response.ok) throw await refusalError(response)
    const job = await response.json() as WorldJob
    if (!world.jobs.some((existing) => existing.jobId === job.jobId)) world.jobs.unshift(job)
    renderWorldPanel()
    setTimeout(() => { void refreshJobs() }, 1000)
    return job
  },
}

function renderPlacesPanel(): void {
  const root = document.getElementById('places-list')
  if (!root) return
  placesPanel ??= new PlacesPanel(
    root,
    withAccessToken,
    () => selectedScanId && world ? world.scans.find(scan => scan.scanId === selectedScanId) ?? null : null,
    () => { void refreshWorldScans() },
  )
  void placesPanel.render()
}

function renderJobs(jobs: WorldJob[]): void {
  const list = document.getElementById('job-list')
  if (!list) return
  list.innerHTML = ''

  if (jobs.length === 0) {
    list.innerHTML = '<p class="ed-say">No jobs queued yet.</p>'
    return
  }

  for (const job of jobs.slice(0, 8)) {
    const row = document.createElement('div')
    row.className = 'job-row'
    const jobScan = job.scanId ? world?.scans.find(scan => scan.scanId === job.scanId) : undefined
    const scanName = jobScan ? scanShownName(jobScan) : null
    row.innerHTML = jobRowMarkup(
      job,
      scanName,
      new Date(job.updatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
      escHtml,
    )
    if (job.type === 'grounded-sam2') {
      // All mask models share one job type. Identify the selected one while
      // queued, and keep the server's device and timing visible on completion.
      const engine = job.payload?.engine ?? 'grounded-sam2'
      const name = isMaskEngine(engine) ? maskEngineName(engine) : ''
      const title = row.querySelector<HTMLElement>('.job-title')
      if (title) title.textContent = name && !job.result?.startsWith(name) ? name : 'Object masks'
      row.classList.add('mask-job')
    }
    if (job.type === 'object-mesh' && !scansRefused) {
      const url = job.artifacts?.find(a => a.type === 'object-mesh-glb')?.url
      if (job.status === 'completed' && job.outcome !== 'skipped' && url && url.endsWith('/' + job.jobId + '.glb') &&
          /^\/scans\/[^/\\?#]+\.interactive\/job-\d+-[a-f0-9]{8}\.glb$/.test(url)) {
        const link = document.createElement('a')
        link.href = signedHref(url, '')
        const { engine, objectId } = job.payload ?? {}
        const scanId = job.scanId
        if (scanId && typeof objectId === 'string' && typeof engine === 'string' && Object.hasOwn(OBJECT_MESH_ENGINES, engine)) {
          const inspect = document.createElement('button')
          inspect.type = 'button'
          inspect.className = 'ed-btn is-line'
          inspect.textContent = 'Review object'
          inspect.setAttribute('aria-haspopup', 'dialog')
          inspect.onclick = async () => {
            const { reviewObject } = await import('./object-review.ts')
            if (inspect.isConnected && !scansRefused) {
              void reviewObject(init => fetchScanFile(url, init), scanId, objectId, engine as ObjectMeshEngine)
            }
          }
          row.querySelector('.viewer-job-row-main')?.appendChild(inspect)
        }
        link.download = 'object.glb'
        link.textContent = 'Download object GLB'
        row.querySelector('.viewer-job-row-main')?.appendChild(link)
      }
    }
    if (job.type === 'grounded-sam2' && !scansRefused && job.status === 'completed' && job.outcome !== 'skipped' &&
        job.artifacts?.some(a => a.type === 'grounded-sam2-output')) {
      const scanId = job.scanId
      const session = world?.scans.find(scan => scan.scanId === scanId)?.sessionId
      const engine = job.payload?.engine ?? 'grounded-sam2'
      if (scanId && isServerSessionId(session) && isMaskEngine(engine)) {
        const review = document.createElement('button')
        review.className = 'ed-btn is-line'
        review.type = 'button'
        review.textContent = 'Review latest masks'
        review.setAttribute('aria-haspopup', 'dialog')
        review.onclick = () => void reviewFrameMasks({ sessionId: session, scanId, engine })
        const link = document.createElement('a')
        const wildlife = engine === 'megadetector-sam2'
        const file = wildlife ? 'megadetector-sam2.json' : 'grounded-sam2.json'
        link.href = signedHref(`/sessions/${encodeURIComponent(session)}/${file}`, '')
        link.download = file
        link.textContent = wildlife ? 'Download latest animal sightings (.json)' : 'Download latest masks (.json)'
        row.querySelector('.viewer-job-row-main')?.append(review, link)
      }
    }
    list.appendChild(row)
  }
}

const SHARE_ROLE_LABELS: Record<string, string> = {
  viewer: 'View only',
  commenter: 'Comment',
  editor: 'Edit',
  scanner: 'Scanner',
  owner: 'Owner',
}

/** Collapses every open share QR. Populated fresh on each `loadShareLinks()`. */
const shareQrClosers: Array<() => void> = []

/** Monotonic, so `aria-controls` still resolves after a re-render. */
let shareQrPanelSeq = 0

function closeShareQrCodes(): void {
  for (const close of shareQrClosers) close()
}

// The desktop app alone has Tauri's API and its Add a room a place for the phone server.
{
  const core = tauriCore()
  const host = document.getElementById('phone-server-host')
  if (core && host) {
    phoneServer = createPhoneServerPanel({
      core,
      host,
      server: apiBase,
      qr: (url, caption) => buildQrDisclosure(url, SHARE_ROLE_LABELS['scanner'] ?? 'Scanner', 'Show QR', 240, caption ?? undefined),
      copy: bindCopyLink,
    })
  }
}

/** The place's link for a phone, as the share links gave it, and the room Add a room was opened for, which it names too. */
let placeScan: PhoneScan | undefined
let scanRoom: string | null = null

/**
 * Empties Add a room of the place's link. A switch of places calls this, so the last one's key does not stay up. Share's
 * sheets are loadWorldProject's to close: the Place read again keeps them.
 */
function clearShareLinks(): void {
  closeShareQrCodes()
  scanRoom = null
  // Ask an AI must not open the last place's assistant setup.
  agentsHref = '/agents.html'
  renderScannerShare(undefined)
}

/** Copy-to-clipboard wiring, shared by the scanner block and the role rows. */
function bindCopyLink(button: HTMLButtonElement, url: string, secret = true): void {
  button.addEventListener('click', () => {
    // Works over plain http too; a link that carries a key has a field for a copy by hand drawn blurred.
    void copyText(url, { after: button.parentElement ?? button, secret }).then((outcome) => {
      button.textContent = outcome === 'copied' ? 'Copied' : 'Copy it below'
      setTimeout(() => { button.textContent = 'Copy' }, 1200)
    })
  })
}

/**
 * A click-gated QR disclosure for one share link.
 *
 * These URLs carry a bearer token — `scripts/house-links.mjs` calls them
 * secrets and it is right: whoever holds one has that role, and nothing expires or
 * revokes it yet. A QR is worse than a clipboard for a secret, because a screen share
 * re-encodes it perfectly and a photograph keeps it. So the symbol is never
 * painted on load or on hover, only on an explicit click; only one is open at a
 * time; and closing the Share menu collapses it again rather than leaving a
 * credential on screen. `WorldMember.expiresAt` exists but nothing mints
 * short-lived members yet, so the click gate is the whole mitigation today.
 */
function buildQrDisclosure(url: string, roleLabel: string, showLabel: string, size = 200, caption?: string): {
  button: HTMLButtonElement
  panel: HTMLDivElement
} {
  const panel = document.createElement('div')
  panel.className = 'world-link-qr'
  panel.id = `share-qr-${++shareQrPanelSeq}`
  panel.hidden = true

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'ed-btn is-line is-small'
  button.textContent = showLabel
  button.title = `Show a scannable code for the ${roleLabel} link`
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', panel.id)

  const close = (): void => {
    if (panel.hidden) return
    panel.hidden = true
    panel.innerHTML = ''
    button.textContent = showLabel
    button.setAttribute('aria-expanded', 'false')
  }
  shareQrClosers.push(close)

  button.addEventListener('click', () => {
    const wasOpen = !panel.hidden
    closeShareQrCodes()
    if (wasOpen) return
    try {
      panel.innerHTML = `
        <div class="qr-plate">${qrCodeSvg(url, { size, label: `${roleLabel} link` })}</div>
        <div class="qr-caption">${caption !== undefined ? escHtml(caption) : `Anyone who scans this gets <b>${escHtml(roleLabel)}</b> access to this place. Links do not expire and cannot be revoked.`}</div>
      `
    } catch (error) {
      panel.innerHTML = `<p class="ed-say">QR unavailable: ${escHtml(errorMessage(error))}</p>`
    }
    panel.hidden = false
    button.textContent = 'Hide code'
    button.setAttribute('aria-expanded', 'true')
  })

  return { button, panel }
}

/** Puts the place's link for a phone in Add a room, from the links the place has. */
async function loadShareLinks(): Promise<void> {
  if (!world) return
  const gen = worldGen
  const slug = world.shareSlug
  // A fresh role check supersedes any earlier reply, even on a reload of the same Place.
  const pending = { slug, role: null }
  shareRole = pending
  // The place on screen: one opened by itself (the newest scan's) is not in the address.
  const onScreen = new URLSearchParams({ world: slug })
  if (activeProjectId) onScreen.set('project', activeProjectId)

  try {
    // What a phone with no key gets is asked while the links load: it decides what the phone-scan link holds (./device-link.ts).
    const access = fetchDeviceAccess(world.shareSlug)
    const sharePath = withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/share`)
    // Asked in the place's load burst, so a dropped request is asked again, as fetchJson does.
    const response = await withTransientRetry(() => fetch(sharePath))
    const payload = await response.json().catch(() => ({})) as Partial<ShareLinksResponse>
    // Links for a Place that has since been switched away from do not fill this menu.
    if (gen !== worldGen || shareRole !== pending) return
    setMay(mayFromShare(response.status, payload.role, may))
    shareRole = { slug, role: response.ok ? payload.role : null }
    sceneAuthoring.drawPublish()
    if (!response.ok || !payload.links) throw new Error(String(response.status))
    agentsHref = agentsPageHref(payload.links, location.search)
    const scan = payload.links['scanner'] ? phoneScan(payload.links, onScreen.toString(), apiBase() || location.origin, await access) : undefined
    if (gen !== worldGen) return
    renderScannerShare(scan)
  } catch (error) {
    if (gen !== worldGen) return
    // Someone who may look and not change gets no link to hand on.
    console.info('[viewer] share links:', errorMessage(error))
    agentsHref = '/agents.html'
    renderScannerShare(undefined)
  }
}

/**
 * The link a phone scans into this place with, in Add a room. Its QR stays behind an explicit click. The link names the
 * place and holds no key where a sign-in does the job (./device-link.ts, `phoneScan`), and the room to scan, if any.
 */
function renderScannerShare(place: PhoneScan | undefined): void {
  placeScan = place
  const scan = place && phoneScanInRoom(place, scanRoom)
  const target = document.getElementById('scanner-share-host')
  if (!target) return
  target.replaceChildren()
  shareQrClosers.length = 0
  // After the closers are reset, so the phone server's own code registers with them again.
  phoneServer?.setScannerLink(scan?.url)
  if (!scan) return
  drawScannerShare(target, scan, addressReach(new URL(scan.url, location.href).href), {
    qr: (url, caption) => buildQrDisclosure(url, SHARE_ROLE_LABELS['scanner'] ?? 'Scanner', 'Show QR', 240, caption ?? undefined),
    copy: bindCopyLink,
  })
}

let meshInputRequest: AbortController | undefined
function loadMeshInputs(refresh = false): void {
  const box = document.getElementById('object-mesh-options')
  const input = document.querySelector<HTMLSelectElement>('#object-mesh-input')
  const engine = document.querySelector<HTMLSelectElement>('#object-mesh-engine')
  const note = document.getElementById('object-mesh-note')
  if (!box || !input || !engine || !note) return
  box.hidden = document.querySelector<HTMLSelectElement>('#job-type')?.value !== 'object-mesh'
  const path = !box.hidden && selectedScanId && world
    ? `/worlds/${encodeURIComponent(world.shareSlug)}/scans/${encodeURIComponent(selectedScanId)}/mesh-inputs` : ''
  if (!refresh && box.dataset['path'] === path) return
  meshInputRequest?.abort()
  box.dataset['path'] = path
  input.replaceChildren()
  engine.replaceChildren()
  note.textContent = path ? 'Checking object masks…' : ''
  if (!path) return
  const {signal} = meshInputRequest = new AbortController()
  void fetch(withAccessToken(path), {signal}).then(async response => {
    if (!response.ok) throw new Error('Unavailable')
    const data = await response.json() as {
      engines: ObjectMeshEngine[]
      inputs: {objectId:string; label:string; views:number; keyframe:string}[]
    }
    if (signal.aborted) return
    for (const e of data.engines) if (Object.hasOwn(OBJECT_MESH_ENGINES, e)) {
      engine.add(new Option(OBJECT_MESH_ENGINES[e], e))
    }
    for (const item of data.inputs) {
      input.add(new Option(`${item.label} · ${item.views} view${item.views === 1 ? '' : 's'} · ${item.keyframe} · ${item.objectId.slice(-6)}`, item.objectId))
    }
    const explain = () => {
      note.textContent = !input.length ? 'Run object masks on a scan with registered depth, then refresh objects.'
        : engine.value === 'observed' ? 'Export the visible surface from one depth view, in scan coordinates.'
          : 'Generate a separate asset from one masked photo. Hidden sides are estimates. Its size is estimated when photos from two places show it with depth.'
    }
    engine.onchange = explain
    explain()
  }).catch(() => { if (!signal.aborted) note.textContent = 'Could not load object masks. Check editor access and refresh.' })
}

document.getElementById('object-mesh-refresh')?.addEventListener('click', () => loadMeshInputs(true))
const maskPayload = bindMaskControls(document.getElementById('grounded-sam2-options')!)

async function queueJob(type: WorldJobType | 'memory-summary'): Promise<void> {
  if (!world) return
  if (!PREVIEW_JOBS && type !== 'memory-summary' && isPlaceholderJobType(type)) return
  const options = type === 'object-mesh' ? {
    engine: document.querySelector<HTMLSelectElement>('#object-mesh-engine')?.value,
    objectId: document.querySelector<HTMLSelectElement>('#object-mesh-input')?.value,
  } : type === 'grounded-sam2' ? maskPayload() : {}
  // Asked of the server itself, never kept by the service worker: a job is queued now or not at all. Kept, it would be
  // answered 202, which is no job, then sent only when a page loads again (JobRequestUnsent).
  const response = await reached(fetch(withAccessToken(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
    body: JSON.stringify({
      type,
      scanId: selectedScanId ?? undefined,
      payload: { source: 'viewer', requestedAt: new Date().toISOString(), ...options },
    }),
  }))
  // The status rides along, so a guided step can tell a job that needs a credential (401) from a fault. So does whether
  // the sentence is the server's own, which a proxy's error page is not.
  if (!response.ok) {
    const body = await response.text()
    throw new JobRequestRefused(response.status, refusalMessage(response.status, body), serverRefusal(body) !== null)
  }
  const job = await response.json() as WorldJob
  world.jobs.unshift(job)
}

async function queueSelectedJob(): Promise<void> {
  const select = document.getElementById('job-type') as HTMLSelectElement
  const type = select.value as WorldJobType
  if (!type || (!PREVIEW_JOBS && isPlaceholderJobType(type))) return
  // A job that reads one scan's files has nothing to read without one, and the server refuses it (F-24).
  if (jobRequiresScan(type) && !selectedScanId) {
    renderJobTypeHint()
    flashButton('btn-queue-job', 'Select a scan first', 'error')
    return
  }
  if (type === 'object-mesh' && !document.querySelector<HTMLSelectElement>('#object-mesh-input')?.value) {
    flashButton('btn-queue-job', 'Select a depth-backed object first', 'error')
    return
  }
  await queueJob(type)
  // Queued now, so the line under the select no longer says why it was not (showJobRefusal).
  jobRefusal = null
  renderWorldPanel()
  flashButton('btn-queue-job', 'Queued')
  setTimeout(() => { void refreshJobs() }, 1000)
}

/**
 * Which scan the job buttons act on: the line by each group of them, and the one under the Advanced queue's job select,
 * which also says when a job runs for the whole Place.
 */
function renderJobTypeHint(): void {
  const scan = selectedScanId ? world?.scans.find(candidate => candidate.scanId === selectedScanId) ?? null : null
  // Hidden while nothing is selected: the buttons then ask for a scan.
  for (const target of document.querySelectorAll<HTMLElement>('.job-target')) {
    target.textContent = scan ? `Runs on the selected scan, ${shownScanName(scan, scanNameAbout(scan))}.` : ''
    target.hidden = !scan
  }
  const select = document.getElementById('job-type') as HTMLSelectElement | null
  const hint = document.getElementById('job-type-hint')
  if (!select || !hint) return
  const masks = document.getElementById('grounded-sam2-options')
  if (masks) masks.hidden = select.value !== 'grounded-sam2'
  loadMeshInputs()
  // The server's reason for the last refusal stays through the job list's refreshes, until another job or scan is picked.
  if (jobRefusal && (jobRefusal.type !== select.value || jobRefusal.scanId !== selectedScanId)) jobRefusal = null
  if (jobRefusal) {
    hint.textContent = jobRefusal.message
    hint.dataset['tone'] = 'warn'
  } else if (!jobRequiresScan(select.value)) {
    hint.textContent = 'Runs for the whole Place.'
    hint.dataset['tone'] = 'plain'
  } else if (scan) {
    hint.textContent = `Runs on the selected scan, ${shownScanName(scan, scanNameAbout(scan))}.`
    hint.dataset['tone'] = 'plain'
  } else {
    hint.textContent = 'Needs a selected scan. Select one under Scans first.'
    hint.dataset['tone'] = 'warn'
  }
}

const GUIDED_WORKFLOWS: Record<string, WorldJobType[]> = {
  prepare: ['ingest', 'extract-layers'],
  understand: ['thing-correspondence'],
  reconstruct: ['lingbot-map-reconstruct', 'splat-train'],
  publish: ['memory-push', 'export-world'],
}

// Preserve old reports, but keep jobs without a worker out of all ordinary launches.
if (PREVIEW_JOBS) {
  const template = document.querySelector<HTMLTemplateElement>('#prepare-preview')
  if (template) template.replaceWith(template.content)
  const select = document.querySelector<HTMLSelectElement>('#job-type')
  select?.append(new Option('Ingest (no-op)', 'ingest'), new Option('Semantic pass (no-op)', 'semantic-pass'))
}

async function queueGuidedWorkflow(name: string, button: HTMLButtonElement): Promise<void> {
  const types = GUIDED_WORKFLOWS[name]?.filter(type => PREVIEW_JOBS || !isPlaceholderJobType(type))
  if (!types?.length) return
  if (!selectedScanId) {
    button.textContent = 'Select scan'
    setTimeout(() => { button.textContent = name[0].toUpperCase() + name.slice(1) }, 1500)
    return
  }
  button.textContent = 'Queuing...'
  setGuidedStatus(null)
  // A job the caller has no credential for (Publish's memory-push on an open install) is reported, and the rest still
  // go: Publish's export-world runs on this server and needs none (./guided-workflow.ts).
  const result = await queueGuidedJobs(types, queueJob)
  renderWorldPanel()
  setGuidedStatus(guidedStatusLine(result))
  button.textContent = result.needsCredential.length === 0 ? 'Queued' : result.queued.length > 0 ? 'Partly queued' : 'Not queued'
  setTimeout(() => { button.textContent = name[0].toUpperCase() + name.slice(1) }, 1500)
  setTimeout(() => { void refreshJobs() }, 1000)
}

/** Why the server refused the job the Advanced queue asked for, in its words, where the select's hint goes. */
function showJobRefusal(message: string): void {
  const select = document.getElementById('job-type') as HTMLSelectElement | null
  jobRefusal = { message, type: select?.value ?? '', scanId: selectedScanId }
  renderJobTypeHint()
}

/** The line under the guided steps: what the last step could not queue and why, or nothing. */
function setGuidedStatus(line: string | null): void {
  const status = document.getElementById('processing-flow-status')
  if (!status) return
  status.textContent = line ?? ''
  status.hidden = line === null
}

async function refreshJobs(): Promise<void> {
  if (!world) return
  world.jobs = await fetchJson<WorldJob[]>(`/worlds/${encodeURIComponent(world.shareSlug)}/jobs`)
  renderWorldPanel()
}

/** What the Place's scans hold for one layer: the counts their manifests report, and the objects loaded in the scene. */
function layerContent(type: LayerType): LayerContent {
  const manifestCounts = world?.scans
    .map(scan => scan.layerIndex.find(layer => layer.type === type)?.count)
    .filter((count): count is number => typeof count === 'number') ?? []
  let objectCount = 0
  for (const scan of loadedScans.values()) objectCount += scan.layerNodes.get(type)?.size ?? 0
  // A 4D sequence hangs under its scan's root rather than in a layer map: each attached sequence is one object.
  if (type === 'splat4d') objectCount += scanSplat4DLayers.size
  // The camera layers are counted from what the frame sets drew (./layer-rows.ts), for the scans loaded now.
  let frames: LayerContent['frames']
  if (FRAME_LAYER_TYPES.has(type)) {
    frames = { drawn: 0, unreadable: 0 }
    for (const [scanId, state] of scanFrames) {
      if (!loadedScans.get(scanId)?.loaded) continue
      if (typeof state === 'number') frames.drawn += state
      else if (state === 'failed') frames.unreadable += 1
    }
  }
  return {
    manifestCount: manifestCounts.length > 0 ? manifestCounts.reduce((sum, count) => sum + count, 0) : null,
    objectCount,
    ...(frames ? { frames } : {}),
  }
}

// The place menu's last row opens what there is to set about the place.
document.getElementById('place-menu-map')?.addEventListener('click', () => {
  closePlaceMenu()
  geoMap.open()
})
document.getElementById('place-menu-settings')?.addEventListener('click', () => {
  closePlaceMenu()
  openPlacePage()
})

/** What the place's scans hold of each layer, for Show's switches (`layerHasContent`, ./layer-rows.ts). */
function layerFacts(): LayerFacts {
  const drawn = new Set<LayerType>()
  const loading = new Set<LayerType>()
  const unread = new Set<LayerType>()
  for (const type of LAYER_ORDER) {
    const content = layerContent(type)
    if (layerHasContent(type, content)) drawn.add(type)
    if ((content.frames?.unreadable ?? 0) > 0) unread.add(type)
  }
  // A scan that has not finished loading is "opening", not empty, for any layer its manifest says it carries.
  // A failed load is not loading: its scan row says what went wrong.
  for (const scan of world?.scans ?? []) {
    const entry = loadedScans.get(scan.scanId)
    if (entry?.loaded || entry?.error) continue
    for (const layer of scan.layerIndex ?? []) if (layer.source !== 'future' && (layer.count ?? 1) > 0) loading.add(layer.type)
  }
  // A loaded scan whose frame set is still on its way: its camera layers are loading too.
  for (const [scanId, entry] of loadedScans) {
    if (!entry.loaded || !entry.manifest.frameSetUrl || scanFrames.has(scanId)) continue
    for (const type of FRAME_LAYER_TYPES) loading.add(type)
  }
  return { drawn, loading, unread }
}

// ─── Layer visibility ────────────────────────────────────────────────────────

function applyLayerVisibility(): void {
  // A thing hidden, shown again or left out by Find a thing changes which five are named (decorateRoomChips).
  marksStale = true
  spaceViews.unwind()
  for (const [scanId, loaded] of loadedScans) {
    loaded.root.visible = scanRendered(loaded)
    // Where the trained splat is drawn, asked for or as the place opened, it stands in for the dots, as Show says.
    const splatInstead = trainedSplatShown(scanId) && Boolean(scanSplatLayers.get(scanId)?.loaded)
    // Dots hide the outlines behind them. A scan with nothing to outline keeps its dots.
    const dots = editor.mode !== 'wireframe' || !hasOutlines(loaded)
    // A solid home stands in for what a scan draws of the room, and the walk through it would cross its walls.
    // A scan being lined up is what the person moves, so it is drawn unless the home is drawn on it.
    const moving = doing?.kind === 'lineup' && doing.scanId === scanId && !solidHomes.get(scanId)?.group
    const homeHides = homeInstead.has(scanId) && !moving
    for (const [type, nodes] of loaded.layerNodes) {
      for (const node of nodes) {
        const visible = scanRendered(loaded) && globalLayerVisible[type]
          && ((type !== 'points' && type !== 'depth') || !splatInstead)
          && (type !== 'points' || dots)
          && !(homeHides && (type === 'points' || type === 'mesh' || type === 'floor' || type === 'cameraPath'))
        // A node hidden by a patch stays hidden whatever its layer says (F-20).
        node.visible = visible && node.userData['hidden'] !== true
      }
    }
  }
  // Things, in Show, is the furniture of a solid home too.
  for (const { group } of solidHomes.values()) for (const part of group?.children ?? []) if (part.userData['part'] === 'thing') part.visible = globalLayerVisible.labels
  if (liveState.frustum) liveState.frustum.visible = globalLayerVisible.cameraFrustums
  for (const layer of scanSplat4DLayers.values()) applySplat4DVisibility(layer)
  // Each scan layer follows its own row: raw LiDAR somebody asked for is drawn over the outlines too.
  scanLayers.applyVisibility(true)
  syncTrainedSplats()
  syncSplatReview()

  // The Place's stored (white) anchor pins hang off worldGroup, not off a scan
  // root, so no scan's layerNodes holds them and the loop above never reaches
  // them. They are half of the red/white pair, so they follow its one switch.
  for (const child of worldGroup?.children ?? []) {
    if (child.name === EXPECTED_PINS_NAME) child.visible = globalLayerVisible.anchor
  }

  for (const label of labels) {
    const visible = isLabelVisible(label)
    label.el.classList.toggle('is-hidden', !visible)
    // Hide the geometry as well when the text filter rejects it — a filter that
    // only hid the caption would leave the boxes on screen and read as broken.
    // Guarded on the filter being active so this never fights the layer
    // toggles, which own object visibility the rest of the time.
    if (!objectFilter.isEmpty && label.object) label.object.visible = visible && !hiddenByPatch(label.object)
    else if (label.object?.userData['detectIndex'] !== undefined) label.object.visible = !splatReview?.excludes(label.object)
  }

  // A view mode or layer switch can put materials back; a tinted or see-through scan keeps its style.
  stitch?.reapplyCompare()
  frameReference.apply()

  drawShow()
  spaceViews.sync()
}

/**
 * The one way a layer is switched (F-41), so each has one variable (`globalLayerVisible`), which Show reads again in
 * applyLayerVisibility().
 */
function setLayerVisible(type: LayerType, visible: boolean): void {
  globalLayerVisible[type] = visible
  if (DESK_ON && type === 'detections') {
    for (const label of labels) if (label.target) drawShapeOf(label)
  }
  applyLayerVisibility()
}

/** Whether a scan has a surface or a thing whose edges can be drawn. */
function hasOutlines(scan: { layerNodes: Map<LayerType, Set<THREE.Object3D>> }): boolean {
  return Boolean(scan.layerNodes.get('detections')?.size || scan.layerNodes.get('mesh')?.size)
}

/** Whether a person switched the LiDAR points on or off in this place, which is then kept. */
let depthChosen = false

/** Draws the LiDAR points while they are all the place's loaded scans have, and hides them again once a scan brings more. */
function showDepthAlone(): void {
  if (!DESK_ON || depthChosen) return
  globalLayerVisible.depth = onlyDepthToDraw([...loadedScans.values()].filter((scan) => scan.loaded).map((scan) => scan.layerNodes))
}

/** Whether a patch hid `obj` or one of its ancestors (`userData.hidden`, written from the patch log). */
function hiddenByPatch(obj: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (node.userData['hidden'] === true) return true
  }
  return false
}

// ─── Live scan preview — geometry streamed from the phone ───────────────────

const LIVE_SCAN_ID = 'live-scan'

const liveState = {
  group: null as THREE.Group | null,
  points: null as LivePoints | null,
  detGroup: null as THREE.Group | null,
  box: null as THREE.LineSegments | null,
  frustum: null as THREE.LineSegments | null,
}

function upsertLiveFrustum(position: unknown, rotation?: unknown): void {
  if (!scene) return
  // Pose packets can arrive at camera rate. Don't search every node of the Place each time.
  const frustum = liveState.frustum ??= createCameraFrustumMesh(0.3, 0.55)
  if (!setLivePose(frustum, position, rotation)) return
  if (frustum.parent === scene) return
  frustum.name = 'live-device-frustum'
  frustum.userData['layerType'] = 'cameraFrustums'
  frustum.visible = globalLayerVisible.cameraFrustums
  scene.add(frustum)
}

function ensureLiveLayer(): THREE.Group | null {
  if (!scene) return null
  if (!liveState.group) {
    liveState.group = new THREE.Group()
    liveState.group.name = 'live-scan-preview'
  }
  if (liveState.group.parent !== scene) scene.add(liveState.group)
  return liveState.group
}

function liveReset(): void {
  liveState.points?.reset()
  liveState.frustum?.removeFromParent()
  liveState.frustum?.quaternion.identity()
  liveState.detGroup?.clear()
  removeLabelsForScan(LIVE_SCAN_ID)
  say({ message: 'A live scan started.', kind: 'ok' })
}

function liveAddPoints(flat: unknown): void {
  if (!Array.isArray(flat) || flat.length < 3) return
  const group = ensureLiveLayer()
  if (!group) return
  if (!liveState.points) {
    liveState.points = new LivePoints()
    group.add(liveState.points)
  }
  liveState.points.append(flat)
}

function liveSetDetections(items: Array<{ label?: string; confidence?: number; pos?: number[] }>): void {
  const group = ensureLiveLayer()
  if (!group) return
  if (!liveState.detGroup) {
    liveState.detGroup = new THREE.Group()
    liveState.detGroup.name = 'live-detections'
    group.add(liveState.detGroup)
  }
  liveState.detGroup.clear()
  removeLabelsForScan(LIVE_SCAN_ID)

  for (const det of items) {
    const pos = det?.pos
    if (!Array.isArray(pos) || pos.length < 3 || !pos.slice(0, 3).every(Number.isFinite)) continue
    // Snapshots replace the detection list. Share the wire geometry and material
    // so a long scan doesn't allocate new GPU resources for every refresh.
    liveState.box ??= new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.3, 0.3, 0.3)),
      new THREE.LineBasicMaterial({ color: 0x66bb6a, transparent: true, opacity: 0.85 }),
    )
    const box = liveState.box.clone()
    box.position.set(pos[0], pos[1], pos[2])
    liveState.detGroup.add(box)

    const confidence = typeof det.confidence === 'number' ? ` ${Math.round(det.confidence * 100)}%` : ''
    createLabel(`${det.label ?? 'object'}${confidence}`, box.position, {
      scanId: LIVE_SCAN_ID,
      layerType: 'labels',
    })
  }
}

// ─── Camera helpers ──────────────────────────────────────────────────

function updateWorldHud(viewportWidth?: number): void {
  if (!camera || !controls) return

  const direction = new THREE.Vector3()
  camera.getWorldDirection(direction)
  // The needle points where the scene's own north axis lies on screen (the world declares which: see compassNeedleRad).
  const compassArrow = document.getElementById('compass-arrow')
  if (compassArrow) compassArrow.style.setProperty('--compass-rad', `${compassNeedleRad(direction, world?.localFrame?.axes?.z)}rad`)

  updateScaleWidget(viewportWidth)
  if (roomView) {
    const heading = roomHeading()
    roomView.frame(needleRad(direction, heading), heading.north, document.getElementById('scale-label')?.textContent ?? '')
    roomView.element.style.setProperty('--scale-px', document.getElementById('scale-bar')?.style.getPropertyValue('--scale-bar-width') || '72px')
  }

  // Where the view is in the place, while something is measured or moved.
  const readout = document.getElementById('coord-readout')
  if (!readout) return
  const hidden = !world || (measuringKind() === null && doing === null)
  if (readout.hidden !== hidden) readout.hidden = hidden
  if (readout.hidden || !world) return
  // A latitude and longitude only for a world whose Place has a georeference; otherwise "Local (no georeference)" (src/viewer/georef-hud.ts).
  const html = worldReadoutHtml(world, controls.target)
  if (readout.innerHTML !== html) readout.innerHTML = html
}

/** The Place location and heading panel (src/viewer/georeference-panel.ts): a location saved there places the world's scans again. */
let locationPanel: LocationPanel | null | undefined

/**
 * The Place location requests with the access token, as `scanGeoEnv`'s: saving and clearing a location ask for an editor of the
 * Place's world, which a share link's token is.
 */
function placeLocationEnv(): GeoreferenceClientEnv {
  return { ...browserGeoreferenceEnv(), url: withAccessToken }
}

/** The Place's own origin and heading on the map (G29, src/viewer/place-georef-map.ts), opened from the panel; its saves are the panel's. */
const placeGeorefMap = createPlaceGeorefMap({
  projectId: () => activeProjectId,
  world: () => world,
  footprintOf: scanFootprint,
  changed: () => void loadWorldProject(),
  env: placeLocationEnv(),
})

/** The "Mirrored placement" flag of an older world, and the action that opens the Place location panel. */
function renderPlacementFlag(): void {
  const host = document.getElementById('placement-flag')
  if (!host || !world) return
  // The Place's own record says whether its location is for an earlier alignment, which the world no longer uses (src/viewer/georef-hud.ts).
  host.innerHTML = placementFlagHtml(world, Boolean(activeProjectId), { earlierAlignment: currentProject !== null && isEarlierFrame(currentProject) })
  host.hidden = host.innerHTML === ''
  if (locationPanel === undefined) {
    locationPanel = mountLocationPanel({
      projectId: () => activeProjectId,
      worldIsMirrored: () => world !== null && mirroredPlacementCount(world) > 0,
      worldChanged: () => void loadWorldProject(),
      placeOnMap: () => void placeGeorefMap.open(),
      reveal: openPlacePage,
      env: placeLocationEnv(),
    })
    host.addEventListener('click', (event) => {
      // The action is `data-edit`: it opens Place settings, where a link that can't change the Place has nothing to do.
      if (canEdit() && (event.target as HTMLElement).closest('[data-action="replace-by-gps"]')) locationPanel?.open()
    })
  }
  void locationPanel?.refresh()
}

function updateScaleWidget(viewportWidth?: number): void {
  const scaleBar = document.getElementById('scale-bar')
  const scaleLabel = document.getElementById('scale-label')
  const scaleWidget = document.getElementById('scale-widget')
  const widthPx = viewportWidth ?? document.getElementById('viewport')?.clientWidth
  if (!scaleBar || !scaleLabel || !scaleWidget || !widthPx) return

  // The bar's WIDTH is the claim; the label only says what unit it is in. So the
  // two have to be the same measurement, and the fallback is where that broke.
  //
  // Rungs step by up to 2.5x while [58, 130] px spans only 2.24x, so a camera can
  // sit in a gap where NO rung fits the bar. The old loop had no answer for that:
  // it overwrote `selected` on every non-fitting pass and clamped the width, so it
  // ran off the end of the ladder and drew a 130 px bar under the largest label
  // there was. The mobile World Editor found that hole the moment its aspect
  // changed — 2 m projected to 56 px and 5 m to 135 px, and a six-metre room was
  // captioned "50 m", the same false readout video/README.md calls the tell of a
  // badly framed shot.
  //
  // Below, a gap resolves to the rung that comes CLOSEST to the band, drawn at its
  // true width. Whenever a rung does fit — which is every camera the band already
  // covered — the answer is unchanged.
  const RUNGS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]
  const MIN_PX = 58
  const MAX_PX = 130

  // Measured along the screen, at what the camera looks at. Along a side of the room the bar shrank as the view turned
  // towards it while the label under it grew to 20 m over a room of 5 m.
  const across = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)

  let meters = 0
  let px = 0
  let closest = Infinity
  const origin = controls.target.clone().project(camera)
  const tip = new THREE.Vector3()
  for (const rung of RUNGS) {
    tip.copy(controls.target).addScaledVector(across, rung).project(camera)
    const width = Math.abs((tip.x - origin.x) * 0.5 * widthPx)
    if (!(width > 0)) continue
    if (width >= MIN_PX && width <= MAX_PX) {
      meters = rung
      px = width
      break
    }
    const miss = width < MIN_PX ? MIN_PX - width : width - MAX_PX
    if (miss < closest) {
      closest = miss
      meters = rung
      px = width
    }
  }

  // Nothing measured: the view has no width yet, or the camera stands on its target. Hold the last good reading rather
  // than draw a bar with no length under a unit it does not stand for.
  if (!meters) return

  scaleBar.style.setProperty('--scale-bar-width', `${Math.min(MAX_PX, px).toFixed(0)}px`)
  scaleBar.classList.add('is-measured')
  // Metres only where the scans on screen record metres (./scale-bar.ts).
  const rootScale = new THREE.Vector3()
  const scales = scansOnScreen().map((loaded) => classifyPointScale({
    reconstruction: false,
    scan: loaded.manifest,
    rootScale: loaded.root.getWorldScale(rootScale),
  }))
  const label = scaleWords(scaleBarLabel(meters, scales))
  if (scaleLabel.textContent !== label) scaleLabel.textContent = label
  const note = scaleBarNote(scales)
  if (scaleWidget.title !== note) {
    if (note) scaleWidget.title = note
    else scaleWidget.removeAttribute('title')
  }
}

function scansOnScreen(): LoadedScan[] {
  return [...loadedScans.values()].filter((loaded) => loaded.loaded && scanRendered(loaded))
}

function fitCamera(object: THREE.Object3D): void {
  const box = scanGeometryBounds(object)
  if (box.isEmpty()) return
  const center = new THREE.Vector3()
  const size = new THREE.Vector3()
  box.getCenter(center)
  box.getSize(size)
  const maxDim = Math.max(size.x, size.y, size.z, 1)
  const fov = camera.fov * (Math.PI / 180)
  const distance = (maxDim / 2) / Math.tan(fov / 2) * 1.6 / Math.min(1, Math.max(0.52, camera.aspect * 1.25))

  camera.position.set(center.x + distance * 0.65, center.y + distance * 0.45, center.z + distance * 0.85)
  controls.target.copy(center)
  controls.update()
  framed = null
}

// Arm's length from the thing, near enough that it fills the view and far enough
// that the surface it sits on is still readable as context.
const ITEM_FOCUS_DISTANCE_M = 2.5

/**
 * Go to one identified thing, rather than to the scan that contains it.
 * fitCamera() on the owning scan frames a whole room-sized point cloud with the
 * thing somewhere inside it — unhighlighted, and as often as not behind a wall —
 * which is the opposite of what "find my drill" asks for. So: select the scan
 * without fitting it, put the orbit target on the thing, and pull the camera back
 * along the direction the viewer is already looking so the move reads as an
 * approach rather than a cut to an unrelated angle. The highlight is what makes it
 * findable once you are there; it needs the object the item came from, which only
 * exists for a loaded scan.
 */
function focusItem(item: InventoryItem): void {
  selectScan(item.scanId, false)
  if (!camera || !controls) return

  const target = new THREE.Vector3(item.position.x, item.position.y, item.position.z)
  framed = null
  if (planOn) slideTo(target)
  else {
    // A turn to the thing's room, or a reframe as the panel let go, would carry the view back off the thing.
    glide.stop()
    const direction = new THREE.Vector3()
    camera.getWorldDirection(direction)
    if (direction.lengthSq() === 0) direction.set(0, 0, -1)
    camera.position.copy(target).addScaledVector(direction, -ITEM_FOCUS_DISTANCE_M)
    controls.target.copy(target)
    controls.update()
  }

  const loaded = loadedScans.get(item.scanId)
  if (!loaded?.loaded) return
  const match = findObjectByTargetId(loaded.root, itemTargetId(item))
  if (match) selectEditableObject(match, false)
}

/**
 * The 3D node an inventory item points at. A 'detection' item is already keyed by
 * the node's stable object id; a 'thing' is keyed by thingId, which no node
 * carries — its observations hold the targetId that does. Prefer the observation
 * from the item's own scan, since the same thing seen in two rooms has two nodes.
 */
function itemTargetId(item: InventoryItem): string {
  if (item.source !== 'thing') return item.id
  const observations = world?.thingObservations ?? []
  const observation = observations.find(obs => obs.thingId === item.id && obs.scanId === item.scanId)
    ?? observations.find(obs => obs.thingId === item.id)
  return observation?.targetId ?? item.id
}

// ─── Utilities ───────────────────────────────────────────────────────────────

function createLabel(
  text: string,
  position: THREE.Vector3,
  options: {
    object?: THREE.Object3D
    scanId?: string
    layerType: LayerType
    visibilityGate?: THREE.Object3D
    /** The object whose label the chip reads (Label3D.target). */
    target?: THREE.Object3D
    /** Extra chip class, e.g. the amber treatment an unsure placement gets. */
    variant?: 'unsure'
    /** Native tooltip — provenance that would not fit in the chip. */
    detail?: string
  },
): void {
  const el = document.createElement('div')
  el.className = options.variant ? `label3d label3d-${options.variant}` : 'label3d'
  el.textContent = text
  if (options.detail) el.title = options.detail
  labelContainer.appendChild(el)
  const { variant: _variant, detail: _detail, ...rest } = options
  labels.push({ el, position: position.clone(), text, ...rest })
  marksStale = true
}

/**
 * The object whose chip is drawn under a point. The chips take no pointer events, so a drag that starts on one still
 * turns the view; layout is read here, on a tap, and never in updateLabels. A chip of a drawn box that is no object of
 * the scan (a splat-detect result) picks nothing: a change to it would be saved and never applied again.
 */
function chipAt(clientX: number, clientY: number, slackPx: number): THREE.Object3D | null {
  // The chip under the point wins (the one drawn on top, when two overlap); only then the nearest within the slack,
  // since chips may sit closer together than it.
  let under: THREE.Object3D | null = null
  let near: THREE.Object3D | null = null
  let nearGap = Infinity
  for (const label of labels) {
    if (!label.object || label.el.classList.contains('is-hidden')) continue
    // An object of the scan, or a marker the 3D view can pick anyway (./panoptic-layer.ts); not a wireframe box.
    if (!label.target && !(label.object instanceof THREE.Mesh)) continue
    const box = label.el.getBoundingClientRect()
    const gap = Math.max(box.left - clientX, clientX - box.right, box.top - clientY, clientY - box.bottom, 0)
    if (gap === 0) under = label.target ?? label.object
    else if (gap <= slackPx && gap < nearGap) { near = label.target ?? label.object; nearGap = gap }
  }
  return under ?? near
}

/** A finger's reach round a 14 px dot: a 44 px target, as the camera's dots have. */
const ROOM_MARK_SLACK_PX = 15

/**
 * Opens the name, dot or bubble at a point of the phone's 3D view: the nearest within the slack. Marks win over the
 * meshes behind them (A22's build note) and like the editor's chips they take no pointer events, so a drag that starts
 * on one still turns the view.
 */
function openRoomMarkAt(clientX: number, clientY: number, slackPx: number): boolean {
  let best: (() => void) | null = null
  let bestGap = Infinity
  const offer = (el: HTMLElement, open: () => void): void => {
    const box = el.getBoundingClientRect()
    const gap = Math.max(box.left - clientX, clientX - box.right, box.top - clientY, clientY - box.bottom, 0)
    if (gap <= slackPx && gap < bestGap) { best = open; bestGap = gap }
  }
  for (const label of labels) {
    if (label.room && !label.el.classList.contains('is-hidden')) offer(label.el, () => openRoomThing(label))
  }
  for (const { el, labels: held } of roomBubbles.values()) offer(el, () => openRoomBubble(held))
  if (!best) return false
  ;(best as () => void)()
  return true
}

function openRoomThing(label: Label3D): void {
  const target = label.target ?? label.object
  // A thing being moved keeps the view to itself until Done or Cancel (A22), as it does a click on the canvas.
  if (!target || roomView?.isMoving || doing) return
  if (DESK_ON || (roomView && !roomView.isPlacing)) pickFromView(target)
}

/** A bubble's things as a list, biggest first: "7 things here". */
function openRoomBubble(held: readonly Label3D[]): void {
  if (DESK_ON) {
    // The view goes nearer, until they stand apart.
    const all = new THREE.Box3()
    for (const { target, object } of held) all.union(new THREE.Box3().setFromObject((target ?? object)!))
    if (!all.isEmpty()) lookAt({ min: all.min.toArray(), max: all.max.toArray() })
    return
  }
  if (!roomView || roomView.isPlacing || roomView.isMoving) return
  roomView.openThings([...held].sort((a, b) => a.room!.rank - b.room!.rank).flatMap((label) => {
    const target = label.target ?? label.object
    return target ? [{ thing: viewThingOf(target), open: () => openRoomThing(label) }] : []
  }))
}

function clearLabels(): void {
  for (const label of labels) label.el.remove()
  labels = []
  for (const { el } of roomBubbles.values()) el.remove()
  roomBubbles.clear()
  clearDetectionBounds()
}

function clearDetectionBounds(): void {
  for (const obj of detectionBoundsObjects) obj.removeFromParent()
  detectionBoundsObjects = []
}

/** Place an object by a column-major 4x4: the rule both editors share (./world-rules.ts). */
function applyMatrix(obj: THREE.Object3D, matrixArray: number[]): void {
  applyLocalToWorld(obj, matrixArray)
}

function findObjectByTargetId(root: THREE.Object3D, targetId: string): THREE.Object3D | null {
  let match: THREE.Object3D | null = null
  root.traverse((obj) => {
    if (match) return
    const data = obj.userData as Record<string, unknown>
    if (data['objectId'] === targetId || data['id'] === targetId || obj.name === targetId || obj.uuid === targetId) {
      match = obj
    }
  })
  return match
}

function stableObjectId(obj: THREE.Object3D): string {
  const data = obj.userData as Record<string, unknown>
  if (typeof data['objectId'] === 'string') return data['objectId']
  const scan = scanForObject(obj)
  const id = `${scan?.manifest.scanId ?? 'object'}:${safeObjectToken(obj.name || obj.uuid)}`
  data['objectId'] = id
  return id
}

function scanForObject(obj: THREE.Object3D): LoadedScan | null {
  let current: THREE.Object3D | null = obj
  while (current) {
    const scanId = current.userData['scanId']
    if (typeof scanId === 'string' && loadedScans.has(scanId)) return loadedScans.get(scanId)!
    current = current.parent
  }
  return null
}

function setScanStatus(scanId: string, status: string): void {
  scheduleScanHealth()
  const item = scanItems.get(scanId)
  if (item) writeScanStatus(item, status)
}

function showLoading(visible: boolean, text = 'Loading scan...'): void {
  const overlay = document.getElementById('loading-overlay')!
  overlay.classList.toggle('visible', visible)
  const label = document.getElementById('loading-text')
  if (label) label.textContent = visible ? text : ''
}

/** The editor's one HTML escape (./html.ts), under the name the rest of this file uses. A declaration, so it is hoisted. */
function escHtml(value: string): string {
  return escapeHtml(value)
}

function safeObjectToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'node'
}

function errorMessage(error: unknown): string {
  return errorWords(error)
}

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * A dropped-mid-flight network request. `fetch` (and three's FileLoader, which
 * forwards fetch's reject) throw `TypeError: Failed to fetch` when the browser
 * drops an in-flight request during the heavy initial load burst under CPU
 * contention — even though the server answers every request it receives. HTTP
 * error statuses arrive as a plain Error / HttpError instead, so restricting to
 * TypeError retries only the genuine transient and surfaces real errors at once.
 */
function isTransientFetchError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /failed to fetch/i.test(message)
}

/**
 * Run an idempotent network op, retrying only transient drops with a short
 * backoff. During the initial world-load burst (world + jobs + share links, GLB
 * loads, optimize-manifest and frame-observation fetches all firing at once)
 * these transient rejects would otherwise drop the scan list / jobs / geometry
 * on the floor and strand the scan at "not Ready". Worst case adds ~0.9s.
 */
async function withTransientRetry<T>(op: () => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await op()
    } catch (error) {
      if (attempt >= retries || !isTransientFetchError(error)) throw error
      await delay(150 * (attempt + 1))
    }
  }
}

/**
 * The error for a failed response. An HTML body is a host's error page, not a
 * message: a static host answers every server path with its 404 page. These errors
 * end up on screen, so all of that markup would be printed over the scene.
 */
async function httpError(response: Response): Promise<Error> {
  const isHtml = response.headers.get('content-type')?.includes('text/html')
  // No `status` on an HTML page or a proxy's own 404: that is a host answering for an outage, not the Scan server
  // refusing the request, and PendingSaves must keep retrying it (isPermanentEditError reads it).
  if (isHtml || await isProxyRefusal(response)) return new Error(`${response.status}: no Scan server answered`)
  // `status` lets a caller tell a refused request from a transient failure (PendingSaves reads it).
  return Object.assign(new Error(`${response.status} ${await response.text()}`), { status: response.status })
}

/** GET + parse JSON, riding out transient network drops during load. */
function fetchJson<T>(url: string): Promise<T> {
  return withTransientRetry(async () => {
    const response = await fetch(withAccessToken(url))
    if (!response.ok) throw await httpError(response)
    return await response.json() as T
  })
}

function setText(id: string, value: string): void {
  const el = document.getElementById(id)
  if (el) el.textContent = value
}

/** The restore timer of each button that is flashing, so a second flash can cancel the first. */
const flashTimers = new WeakMap<HTMLElement, number>()

function flashButton(id: string, text: string, tone: 'ok' | 'error' = 'ok'): void {
  const button = document.getElementById(id)
  if (!button) return
  // A button with an icon keeps its words in a span, so a flash does not wipe the icon.
  const words = button.querySelector?.<HTMLElement>(':scope > span') ?? button
  // The label before any flash, kept once. A second flash inside the window must not record
  // the first flash's text as the original, or the restore would keep that text for good.
  if (button.dataset['flashLabel'] === undefined) button.dataset['flashLabel'] = words.textContent ?? ''
  clearTimeout(flashTimers.get(button))
  words.textContent = text
  button.classList.toggle('is-flash-error', tone === 'error')
  button.classList.toggle('is-flash-ok', tone !== 'error')
  flashTimers.set(button, window.setTimeout(() => {
    words.textContent = button.dataset['flashLabel'] ?? ''
    delete button.dataset['flashLabel']
    button.classList.remove('is-flash-ok', 'is-flash-error')
    flashTimers.delete(button)
  }, 1500))
}

/** Unsaved changes that a confirmed Place switch dropped. The right panel says so until the next save. */
let droppedEdits = 0

/** Whose change won over the last save refused for a conflict (./edit-conflict.ts conflictCopy): the right panel's conflict line. */
let editConflictNote = ''

/** The copy when an unsaved edit can still be sent again. */
const RETRY_COPY = 'Not saved yet. Trying again by itself.'

/** The copy when the server refused a change for good, an edit or a setting: sending it again would be refused again. */
const REFUSED_COPY = 'Not saved. The server refused this change.'

/** Whether the server refused a setting's save for good: a 4xx other than 408 and 429 (isPermanentEditError) or 409. */
function refusedForGood(status: number | undefined): boolean {
  // A 409 says the setting changed meanwhile: it is made again on the newer version, or the next try is.
  return status !== 409 && isPermanentEditError({ status })
}

/**
 * The copy when the server refused an unsaved edit. A refused edit is never sent again, so a retry
 * is still promised while any edit can be sent. With only refusals left, a 401 or 403 means the
 * world link cannot save, unless a server refusal (a 400, say) is among them: that one is named
 * in place of the link. Where sign-in is on and the person is not signed in, it is the sign-in that is named.
 * The right panel's line and Save in the top bar both use it, so they always agree (`notSavedCopy`).
 */
function refusalCopy(): string {
  if (editSaves.pendingCount > editSaves.refusedCount) return RETRY_COPY
  if (editSaves.linkRefusedCount !== editSaves.refusedCount) return REFUSED_COPY
  // With sign-in on, an account may save to any Place here, so a person the server has not signed in is refused for that,
  // whatever link they opened, and the way forward is to sign in.
  return accountState === 'signed-out' ? 'Not saved. Sign in to save changes.' : 'Not saved. This link cannot save changes.'
}

/** What is said of an edit that isn't saved. */
function notSavedCopy(): string {
  return editSaves.refusedCount > 0 ? refusalCopy() : RETRY_COPY
}

/** Writes the right panel's save line. It stays empty until the first save. */
function showEditSaveState(state: EditSaveState | 'idle'): void {
  const line = document.getElementById('edit-save-status')
  if (!line) return
  if (state !== 'idle') droppedEdits = 0
  if (droppedEdits > 0) {
    // initWorldScene's sayDroppedOnReload toasts this once, with its own count and words. A toast here would come
    // after it and replace it, and come back on every later idle.
    line.textContent = droppedOnReload(droppedEdits)
    line.className = 'ed-saved is-error'
    return
  }
  if (state === 'conflict') {
    // A save lost to someone else's newer change, which is drawn now (TAM-7). It is not pending: nothing retries it.
    line.textContent = `Not saved. ${editConflictNote}${editSaves.pendingCount > 0 ? ' Other changes are not saved yet.' : ''}`
    line.className = 'ed-saved is-warn'
    if (DESK_ON) say({ message: line.textContent, kind: 'err' })
    return
  }
  line.textContent = { saving: 'Saving…', saved: 'Saved', failed: notSavedCopy(), idle: '' }[state]
  line.className = `ed-saved ${state === 'failed' ? 'is-error' : state === 'saved' ? 'is-ok' : 'is-muted'}`
}

// Unsaved edits live only in memory, so a reload or a leave would lose them. Ask first while an
// edit is pending or still posting. With nothing pending the page is left alone.
window.addEventListener('beforeunload', (event) => {
  // A field saves itself when it is left, so what is being typed is on its way too.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  if (editSaves.pendingCount === 0 && !editSaves.inFlight && !editSaves.hasDraft() && settingSaves === 0 && unsavedSettingCount() === 0 && unreadableCount() === 0) return
  event.preventDefault()
  event.returnValue = ''
})

/** Whether the drawers are sheets over the foot of the view (a phone). */
function sheetLayout(): boolean {
  return window.matchMedia(SHEET_LAYOUT_QUERY).matches
}

/** A press on a thing in the 3D view. On a phone its sheet would cover it, so a button at the foot of the view names it. */
function pickFromView(object: THREE.Object3D): void {
  const scan = scanForObject(object)
  if (DESK_ON && scan && sceneAuthoring.open() && sceneAuthoring.pick(scan.manifest.scanId, stableObjectId(resolveEditTarget(object)))) return
  selectEditableObject(object)
  // The room view has a sheet of its own for it (A22).
  if (roomView) roomView.openThing(viewThingOf(object))
}

/** The left panel's page, kept while the panel is closed. */
let panelTab: PanelTab = 'rooms'
/** The list Ask Companion was opened from. */
let listBeforeAsk: PanelTab = 'rooms'

/** Ask Companion's page: for who may change the place, once it is read and has a room to ask about. */
function askState(): 'ready' | 'waiting' | 'none' {
  if (!canEdit() || worldLoadFailed) return 'none'
  if (!placeIsRead() || companionLoaded !== worldGen) return 'waiting'
  return panelState().rooms.length === 0 ? 'none' : 'ready'
}

/** The assistant is awake only while its page is in view: closed, it stops listening, speaking and asking. The conversation stays. */
function showAsk(): void {
  if (panelTab === 'ask' && panels.left !== 'rail' && askState() === 'ready') editorCompanion?.open()
  else editorCompanion?.close()
}
panels.whenLeft(() => {
  // A phone has a button for the assistant and one for the lists, and each opens its own.
  if (panelTab === 'ask' && panels.left === 'rail' && sheetLayout()) switchSidebarTab(listBeforeAsk, false)
  showAsk()
})
// A page brought back whole by the browser put the assistant away as it left.
window.addEventListener('pageshow', (event) => { if (event.persisted) showAsk() })

/**
 * Opens one of the left panel's lists. `reveal` opens the panel too, over the view when it is closed to its rail. The tab a
 * reload returns to leaves a closed panel closed.
 */
function switchSidebarTab(name: string, reveal = true): void {
  const places = name === 'places' && PLACE_COMPOSER_ENABLED
  if (!places) {
    if (panelTab !== 'ask') listBeforeAsk = panelTab
    // A room has no list of rooms and the whole place none of scans.
    const tabs = panelTabs(homePicked)
    panelTab = tabs.find((tab) => tab === name) ?? tabs[0]!
    if (name === 'ask' && askState() !== 'none') panelTab = 'ask'
  }
  const asking = !places && panelTab === 'ask'
  document.getElementById('sidebar')!.classList.toggle('is-ask', asking)
  const shown = places ? name : panelTab
  for (const tab of document.querySelectorAll<HTMLElement>('#sidebar-tabs .ed-tab')) {
    const selected = tab.dataset['tab'] === shown
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
  }
  for (const panel of document.querySelectorAll('.sidebar-panel')) panel.classList.toggle('active', panel.id === `tab-${shown}`)
  // A reload starts a new conversation, so it goes back to the last list, not to Ask.
  if (!places && !asking) nameSidebarTab(panelTab, TAB_WORDS[panelTab])
  if (reveal && panels.left === 'rail') {
    // A conversation is about what is in view: where there is room it stands beside the view, not over it.
    const beside = sheetLayout() || (asking && !window.matchMedia(NARROW_LAYOUT_QUERY).matches)
    panels.setLeft(beside ? 'open' : 'over', !asking)
    if (asking) {
      showAsk()
      editorCompanion?.focus(window.matchMedia('(pointer: fine)').matches)
    }
  }
  showAsk()
  if (shown === 'photos') photoInventory.render()
  else photoInventory.clearFocus()
  refreshPanel()
}

// ─── DOM wiring ──────────────────────────────────────────────────────────────

if (PLACE_COMPOSER_ENABLED) {
  document.getElementById('tab-btn-places')?.removeAttribute('hidden')
  document.getElementById('tab-places')?.removeAttribute('hidden')
}

for (const tab of document.querySelectorAll<HTMLButtonElement>('#sidebar-tabs .ed-tab')) {
  tab.addEventListener('click', () => switchSidebarTab(tab.dataset['tab']!))
  tab.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('#sidebar-tabs .ed-tab:not([hidden], :disabled)')]
    const step = event.key === 'ArrowLeft' ? -1 : 1
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
      : tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    next.click()
    next.focus({ preventScroll: true })
  })
}

document.getElementById('project-place-type')?.addEventListener('change', () => {
  syncProjectHierarchyFields()
  updateProjectHierarchyPreview()
  void saveProjectHierarchy()
})
for (const id of ['project-place-name', 'project-floor-name', 'project-building-name']) {
  const field = document.getElementById(id) as HTMLInputElement | null
  field?.addEventListener('input', updateProjectHierarchyPreview)
  field?.addEventListener('change', () => void saveProjectHierarchy())
}

const tagGrid = document.getElementById('tag-grid')!
for (const tag of SEMANTIC_TAGS) {
  const chip = document.createElement('button')
  chip.className = 'tag-chip'
  chip.textContent = tag
  chip.dataset['tag'] = tag
  chip.addEventListener('click', () => {
    const obj = selectedTransformTarget ?? editor.selectedObject
    if (!obj || obj.userData['scope'] === 'scan-root') return
    tagGrid.querySelectorAll('.tag-chip').forEach(candidate => candidate.classList.remove('active'))
    chip.classList.add('active')
    // Dimmed until the save settles, so a tag that has not reached the server does not look kept. The patch carries
    // the category alone: the label is not posted with it (it used to be, which froze it as a person's label).
    chip.classList.add('pending')
    void saveObjectFields(obj, { category: tag }).finally(() => chip.classList.remove('pending'))
  })
  tagGrid.appendChild(chip)
}

// "Scan's tag" puts the object's own tag back (a category clear).
document.getElementById('edit-clear-tag')?.addEventListener('click', () => {
  const obj = selectedTransformTarget ?? editor.selectedObject
  if (!obj || obj.userData['scope'] === 'scan-root') return
  void saveObjectFields(obj, { category: null }).then(() => {
    if (obj === selectedTransformTarget) syncThingForms(obj)
  })
  syncThingForms(obj)
})

function noteOf(node: THREE.Object3D): string {
  return String(editor.getTagInfo(node)?.notes ?? editor.getInspectorData(node).notes ?? '')
}

/** Saves the picked thing's note as it is typed now. An emptied one is a clear. */
function saveNote(): void {
  const obj = selectedTransformTarget
  if (!obj || obj.userData['scope'] === 'scan-root') return
  const typed = (document.getElementById('edit-notes') as HTMLTextAreaElement).value
  const note = typed.trim() ? typed : null
  if ((note ?? '') === noteOf(obj)) return
  void saveObjectFields(obj, { notes: note })
  drawPicked()
}

document.getElementById('edit-notes')?.addEventListener('change', saveNote)
// Blurring the textarea saves and redraws the facts above Done, moving the
// button before mouseup. Keep focus until the native click submits the form.
document.getElementById('edit-notes-done')?.addEventListener('mousedown', (event) => {
  if (event.button === 0 && document.activeElement?.id === 'edit-notes') event.preventDefault()
})
document.getElementById('thing-note')?.addEventListener('submit', (event) => {
  event.preventDefault()
  saveNote()
  ;(event.currentTarget as HTMLFormElement).hidden = true
})

document.getElementById('btn-reset-camera')!.addEventListener('click', () => {
  if (DESK_ON && homeLabels.length > 0) goToRoom(null)
  else if (selectedTransformTarget) fitCamera(selectedTransformTarget)
  else if (worldGroup) fitCamera(worldGroup)
  else {
    camera.position.set(5, 4, 6)
    controls.target.set(0, 0, 0)
    controls.update()
  }
})

/**
 * The top bar says when a change isn't saved, an edit or a setting (unsavedSettings), sends it again on a press or says why
 * it can't.
 */
function drawSave(): void {
  const button = document.getElementById('btn-save-changes')!
  button.hidden = (editSaves.pendingCount === 0 && unsavedSettings.size === 0) || editSaves.inFlight || settingSaves > 0
  if (button.hidden) return
  document.getElementById('save-changes-say')!.textContent = savesWaiting() || settingsWait() ? 'Not saved. Try again' : 'Not saved'
  button.title = unsavedCopy()
}

/** Whether a setting that isn't saved can be sent again: one the server refused for good isn't. */
function settingsWait(): boolean {
  return [...unsavedSettings.values()].some(Boolean)
}

/** What is said of the changes that aren't saved: the edits' (notSavedCopy), or else the settings'. */
function unsavedCopy(): string {
  if (editSaves.pendingCount > 0) return notSavedCopy()
  return settingsWait() ? ROOM_COPY.notSaved : REFUSED_COPY
}

document.getElementById('btn-save-changes')!.addEventListener('click', () => {
  const gen = worldGen
  void (async () => {
    const saved = editSaves.pendingCount === 0 || await editSaves.save(null)
    // Then the settings, one after the other, while their Place is on screen. A refused one is not sent again.
    await sendSettingsAgain()
    if (gen !== worldGen) return
    // A refused edit is not sent again, so only a pending one can be tried again.
    say(saved && unsavedSettings.size === 0 ? { message: 'Saved.', kind: 'ok' } : { message: unsavedCopy(), kind: 'err' })
  })()
})

document.getElementById('job-type')?.addEventListener('change', renderJobTypeHint)

document.getElementById('btn-memory-summary')?.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement
  if (!world || !selectedScanId) {
    setGuidedStatus('Select a scan before sharing a summary.')
    return
  }
  button.disabled = true
  setGuidedStatus('Queuing label summary…')
  try {
    await queueJob('memory-summary')
    renderWorldPanel()
    setGuidedStatus('Summary queued. Check the job list for delivery status.')
    setTimeout(() => { void refreshJobs() }, 1000)
  } catch (error) {
    setGuidedStatus(summaryNotQueuedLine(error, roomServerName()))
  } finally {
    button.disabled = false
  }
})

document.getElementById('btn-queue-job')?.addEventListener('click', () => {
  void queueSelectedJob().catch(error => {
    console.error('[viewer] queue job failed:', error)
    flashButton('btn-queue-job', 'Failed')
    // The server's sentence says why, such as a scan gone since it was selected or a full queue, under the job select.
    // A proxy's error page while the server is down is no sentence: the button's "Failed" says that much.
    if (error instanceof JobRequestRefused && error.serverSaid) showJobRefusal(error.message)
    else if (error instanceof JobRequestUnsent) showJobRefusal(unsentLine(roomServerName(), error))
  })
})

// Add is the form's submit button, so the form has to keep the browser from sending itself and reloading the page.
document.getElementById('review-comment-form')?.addEventListener('submit', (event) => {
  event.preventDefault()
  void addReviewComment()
})

// A write the service worker held has reached the server, was refused for good, or was let go of by the full queue
// (public/sw.js). This page has no status line, so one that is lost is said here. A note among them is looked for by its id.
navigator.serviceWorker?.addEventListener('message', (event) => {
  const message = event.data as QueueMessage | undefined
  if (!message) return
  const lost = lostWriteText(message)
  if (lost) say({ message: lost, kind: 'err' })
  else if (message.type !== 'offline-flushed') return
  const why = !lost ? null : message.type === 'offline-dropped' ? 'too many changes are waiting to be sent' : 'the server refused it'
  for (const id of message.ids ?? [message.queueId]) {
    const note = id ? notesNotSent.take(unstalled(id)) : null
    if (note) void takeHeldNote(note, why)
  }
})

/**
 * A held note the worker is done with. Sent (`lost` is null), the place's notes are read again, so the note shows with its
 * time. Lost, the line under the box says why. The words go back in the box if it is empty. With other words in it, or
 * another place, room or scan open than the one it is about, which Add would store it under, they stay in the list of the
 * place they were written in, marked as not added.
 */
async function takeHeldNote(note: NoteNotSent, lost: string | null): Promise<void> {
  if (lost !== null) {
    const input = document.getElementById('review-comment-input') as HTMLTextAreaElement | null
    const here = world?.shareSlug === note.place
    const sameRoom = (note.areaId ?? null) === (homePicked === NO_ROOM_ID ? null : homePicked)
    const sameScan = (note.scanId ?? null) === (pickedPage() === 'scan' ? selectedScanId : null)
    if (here && sameRoom && sameScan && input && !input.value.trim()) input.value = note.body
    else notesNotSent.addLost(note)
    if (here) setText('review-comment-status', `The note wasn't added: ${lost}.`)
  } else {
    const response = await fetch(withAccessToken(`/worlds/${encodeURIComponent(note.place)}/comments`)).catch(() => null)
    const notes = response?.ok ? await response.json().catch(() => null) as ReviewComment[] | null : null
    if (notes && world?.shareSlug === note.place) world.comments = notes
  }
  refreshPanel()
}

document.querySelectorAll<HTMLButtonElement>('[data-workflow]').forEach((button) => {
  button.addEventListener('click', () => {
    void queueGuidedWorkflow(button.dataset['workflow'] ?? '', button).catch((error) => {
      console.error('[viewer] guided workflow queue failed:', error)
      if (error instanceof JobRequestRefused && error.serverSaid) setGuidedStatus(error.message)
      else if (error instanceof JobRequestUnsent) setGuidedStatus(unsentLine(roomServerName(), error))
      button.textContent = 'Failed'
      // Back to the button's own word ("Publish"), as queueGuidedWorkflow puts it back after it queued.
      const name = button.dataset['workflow'] ?? ''
      setTimeout(() => { button.textContent = name ? name[0].toUpperCase() + name.slice(1) : 'Retry' }, 1500)
    })
  })
})

document.getElementById('lingbot-map-points-toggle')?.addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked
  setLingBotPointsVisible(on)
  // The model's dots take the solid home's place, as a look picked in Show does.
  if (!on || !homeOn || !shownScans().some((scan) => lingbotOverlays.get(scan.scanId)?.manifest.status === 'ok')) return
  lookAsked = 'model'
  drawLook('model')
})
document.getElementById('lingbot-map-path-toggle')?.addEventListener('change', (e) => {
  setLingBotPathVisible((e.target as HTMLInputElement).checked)
})
// "Show trained splat". Asked for, it takes the place of the selected scan's Scan layers splat.
document.getElementById('splat-layer-toggle')?.addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked
  const before = lookNow()
  if (on && selectedScanId) scanLayers.hideSplats(selectedScanId)
  setScanSplatVisible(on)
  if (!on) photoRealAlone = false
  if (on && before !== 'photoReal') lookBeforeSplat = before
  if (on && shownScans().some((scan) => scanSplatLayers.get(scan.scanId)?.loaded)) homeOn = false
  // A splat that is drawn is Show's Photo-real: the outlines or dots give way to it, and come back once it is hidden. A
  // splat that isn't there leaves the look alone.
  if (lookNow() === before) {
    applyLayerVisibility()
    return
  }
  lookAsked = on ? 'photoReal' : lookBeforeSplat
  drawLook(lookAsked)
})
document.getElementById('splat-detect-toggle')?.addEventListener('change', (e) => {
  setScanDetectVisible((e.target as HTMLInputElement).checked)
})
document.getElementById('btn-splat-train')?.addEventListener('click', () => {
  void queueSplatToolboxJob('train').catch(error => {
    console.error('[viewer] splat-train queue failed:', error)
    if (error instanceof JobRequestUnsent) setText('splat-layer-status', unsentLine(roomServerName(), error))
    flashButton('btn-splat-train', 'Failed')
  })
})
document.getElementById('btn-splat-other')?.addEventListener('click', () => {
  void queueSplatToolboxJob('other').catch(error => {
    console.error('[viewer] splat switch failed:', error)
    setText('splat-other-say', error instanceof JobRequestUnsent ? unsentLine(roomServerName(), error) : `Could not switch: ${errorMessage(error)}`)
    flashButton('btn-splat-other', 'Failed', 'error')
  })
})
document.getElementById('splat-check-views')?.addEventListener('change', (e) => {
  (e.target as HTMLElement).dataset.chosen = '1'
})
document.getElementById('panoptic-objects-toggle')?.addEventListener('change', (e) => {
  setPanopticVisible((e.target as HTMLInputElement).checked)
})

document.getElementById('btn-splat-detect')?.addEventListener('click', () => {
  void queueSplatToolboxJob('detect').catch(error => {
    console.error('[viewer] splat-detect queue failed:', error)
    if (error instanceof JobRequestUnsent) setText('splat-detect-status', unsentLine(roomServerName(), error))
    flashButton('btn-splat-detect', 'Failed')
  })
})
document.getElementById('btn-floor-plan')?.addEventListener('click', () => {
  void queueFloorPlanJob().catch((error) => {
    console.error('[viewer] floor-plan queue failed:', error)
    setText('floor-plan-status', error instanceof JobRequestUnsent ? unsentLine(roomServerName(), error) : `Could not queue the floor plan: ${errorMessage(error)}`)
    flashButton('btn-floor-plan', 'Failed', 'error')
  })
})
document.getElementById('btn-sensenova-run')?.addEventListener('click', () => {
  void queueSenseNovaJob().catch((error) => {
    setText('sensenova-status', error instanceof JobRequestUnsent ? unsentLine(roomServerName(), error) : `Could not queue SenseNova: ${errorMessage(error)}`)
    flashButton('btn-sensenova-run', 'Failed')
  })
})

document.getElementById('btn-load-splat-url')?.addEventListener('click', () => {
  const input = document.getElementById('splat-url-input') as HTMLInputElement | null
  const url = input?.value.trim()
  if (!url) return
  void addSplat({ kind: 'url', url: apiUrl(url) }, { typed: url })
  if (input) input.value = ''
})
document.getElementById('splat-file-input')?.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  void file.arrayBuffer().then((fileBytes) => addSplat({ kind: 'file', fileBytes, fileName: file.name }))
  input.value = ''
})

// ─── The tools and what is over them ─────────────────────────────────────────

const TOUCH = window.matchMedia('(pointer: coarse)').matches

function measuringKind(): 'distance' | 'area' | null {
  return measure.active ? 'distance' : areaMeasure.active ? 'area' : null
}

/** Measures a distance or an area, or neither. One tool takes the view's clicks at a time. */
function setMeasuring(kind: 'distance' | 'area' | null): void {
  if (kind !== null && addTool.active) setAddToolActive(false)
  if (measure.active !== (kind === 'distance')) measure.toggle()
  areaMeasure.setActive(kind === 'area')
  drawTools()
}

/** What is being measured, for the strip over the tools and the phone's plate. */
function measureView(): MeasureView {
  if (measure.active) return { kind: 'distance', points: measure.pointCount, result: measure.label, missed: measure.missed, closed: false }
  const area = areaMeasure.measurement?.area
  const unit = measureUnitFor(areaMeasure.points.map((point) => point.source))
  const result = areaMeasure.closed && area !== null && area !== undefined ? measureWords(formatArea(area, unit)) : null
  return { kind: 'area', points: areaMeasure.points.length, result, missed: areaMeasure.missed, closed: areaMeasure.closed }
}

/** What a press that hit nothing is told to press. Outlines and a trained splat can hide every dot. */
function missWords(): string {
  const dots = lookNow() === 'model' || drawnScans().some((scan) => loadedScans.get(scan.scanId)!.points.some((cloud) => cloud.visible))
  return dots ? VIEW_COPY.miss : VIEW_COPY.missNoDots
}

// Area and angles (./measure-area-tool.ts), which has its own clicks and keys.
const areaMeasure = installAreaMeasure({
  getScene: () => scene,
  getCamera: () => camera,
  getGizmo: () => transformControls,
  scanOf: (scanId) => world?.scans.find((scan) => scan.scanId === scanId),
  editPatches: () => world?.editPatches ?? [],
  isUnsaved: (object) => stitch?.isUnsaved(object) ?? false,
  changed: () => {
    drawTools()
    roomView?.measured()
  },
  testHooks: TEST_HOOKS_ENABLED,
})
measure.labelWords = measureWords
// On the plan a distance is along the floor, whatever the height of what was clicked.
measure.level = areaMeasure.level = (point) => (planOn ? point.setY(planFloor()) : point)

/** Whether the view is Plan: from straight above, with the ceilings cut off. */
let planOn = false
const strips = mountToolStrips({
  touch: TOUCH,
  serverName: roomServerName,
  adding: () => addTool.active && !ROOM_VIEW_ON,
  stopAdding: () => setAddToolActive(false),
  onPlan: () => planOn,
  measuring: () => (measuringKind() === null || ROOM_VIEW_ON ? null : measureView()),
  measuredOn: () => {
    const dots = measure.active ? measure.onDots : areaMeasure.points.some(({ source }) => source.onDots)
    return !dots ? 'surface' : lookNow() === 'model' ? 'model' : 'dots'
  },
  miss: missWords,
  measure: setMeasuring,
  undoPoint: () => areaMeasure.undo(),
  clearPoints: () => {
    if (measure.active) measure.clear()
    else areaMeasure.clear()
    drawTools()
  },
  closeShape: () => void areaMeasure.close(),
  again: () => void askServer(),
  signIn: signInHere,
})

/** How to look around is said on a first visit, until the view is first moved. */
let hinting = DESK_ON && !hintSeen(EDITOR_HINT_KEY)
/** The hint waits while the view has nothing to look around in (endHint(false)). The next scan drawn says it (hintAgain). */
let hintWaits = false
strips.hint(hinting)

/**
 * `seen` is false where there is nothing to look around in: the hint waits, unseen, for a view with something in it. A
 * drag of a view the hint isn't over doesn't count as seeing it.
 */
function endHint(seen = true): void {
  if (!hinting) return
  if (!seen) hintWaits = true
  else if (hintWaits) return
  else {
    hinting = false
    markHintSeen(EDITOR_HINT_KEY)
  }
  strips.hint(false)
}

/** A scan is drawn: a hint that waited for something to look around in is said. */
function hintAgain(): void {
  if (!hinting || !hintWaits) return
  hintWaits = false
  strips.hint(true)
}

/** The row of tools as they stand and the strip of the one in use. */
function drawTools(): void {
  const set = (id: string, on: boolean, hidden = false): void => {
    const button = document.getElementById(id)!
    button.setAttribute('aria-pressed', String(on))
    button.hidden = hidden
  }
  set('btn-plan', planOn)
  set('btn-measure', measuringKind() !== null, doing !== null)
  set('btn-add-object', addTool.active, doing !== null)
  strips.draw()
}

document.getElementById('btn-plan')!.addEventListener('click', () => setPlan(!planOn))
document.getElementById('btn-measure')!.addEventListener('click', () => setMeasuring(measuringKind() === null ? 'distance' : null))
document.getElementById('btn-add-object')!.addEventListener('click', () => setAddToolActive(!addTool.active))
// The Floor plan section's way to it.
document.getElementById('btn-floor-plan-map')?.addEventListener('click', () => { if (selectedScanId) showFloorPlan(selectedScanId, true) })
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || typing(event) || (!addTool.active && !measure.active)) return
  event.preventDefault()
  if (addTool.active) setAddToolActive(false)
  else if (measure.pointCount > 0) {
    measure.clear()
    drawTools()
  } else setMeasuring(null)
})

document.getElementById('btn-livefeed')?.addEventListener('click', () => {
  document.getElementById('add-room')?.hidePopover()
  if (!liveFeed) return
  liveFeed.toggle()
  if (!liveFeed.isOpen) return
  // The Place shown now, which may not be the one the page opened on.
  liveFeed.setRoom(liveFeedRoom())
  liveFeed.connect()
})

// ─── Plan (./plan-view.ts) ───────────────────────────────────────────────────

/** The plan's up is the rough plan's: away from where the walk began. */
const PLAN_UP = { x: 0, z: -1 }
/** Where the view was when Plan was turned on and the room it was in. */
let beforePlan: { pose: CameraPose; room: string | null } | null = null
/** What Plan and the floor tiles were last drawn of. */
let overFloorsOf = ''
/** Show's Floor: the tiles of where was walked, the flat surfaces found and the metre grid. */
let floorOn = DESK_ON
let deskTileGroup: THREE.Group | null = null
const planView = createPlanView({ camera: () => camera, renderer: () => renderer })

const poseNow = (): CameraPose => ({ position: camera.position.toArray(), target: controls.target.toArray() })

/** Turns Plan on or off. `turn` is off when what asked for it turns the view itself. */
function setPlan(on: boolean, turn = true): void {
  if (planOn === on || !scene) return
  // Plan flattens points onto the floor. A measurement cannot mix those
  // coordinates with a point picked at its real height in 3D.
  if (measure.active) measure.clear()
  if (areaMeasure.active) areaMeasure.clear()
  planOn = on
  controls.enableRotate = !on
  controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE
  controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE
  if (on) beforePlan = { pose: poseNow(), room: homePicked }
  setLens(on ? PLAN_FOV_DEG : VIEWER_FOV_DEG)
  overFloorsOf = ''
  drawOverFloors()
  drawTools()
  if (on) {
    const room = deskRooms().find((entry) => entry.room.id === homePicked)
    // A room can have been scanned twice: the scan that holds what is picked is the one to see.
    const picked = room?.scanIds.find((id) => id === selectedScanId)
    const box = turn ? (room ? scansBox(picked ? [picked] : roomStandsOn(room.scanIds)) : placeBox()) : null
    if (box) lookAt(box)
    return
  }
  planView.hide()
  const before = beforePlan
  beforePlan = null
  if (!turn) return
  if (before && before.room === homePicked) {
    framed = null
    glide.to(before.pose)
  } else if (framed) lookAt(framed)
}

/** How far off the view may stand and Plan's: over its cut and before the end of what the camera draws. */
const MAX_DISTANCE_M = 250
const PLAN_DISTANCE_M = { least: 8, most: 750 }

function tall(fovDeg: number): number {
  return Math.tan(THREE.MathUtils.degToRad(fovDeg / 2))
}

/** Changes the lens and stands as much farther off, so what is looked at keeps its size. */
function setLens(fovDeg: number): void {
  const away = camera.position.clone().sub(controls.target).multiplyScalar(tall(camera.fov) / tall(fovDeg))
  camera.position.copy(controls.target).add(away)
  camera.fov = fovDeg
  controls.minDistance = planOn ? PLAN_DISTANCE_M.least : 0.2
  controls.maxDistance = planOn ? PLAN_DISTANCE_M.most : MAX_DISTANCE_M
  onResize()
  controls.update()
}

/** The part of a box the plan draws: up to where the ceilings are cut off. */
function underCut(box: Box): Box {
  return { min: box.min, max: [box.max[0], Math.min(box.max[1], box.min[1] + PLAN_CUT_M), box.max[2]] }
}

/** The height of the plan's floor in the scene. */
function planFloor(): number {
  return (renderer.clippingPlanes[0]?.constant ?? PLAN_CUT_M) - PLAN_CUT_M
}

/** Slides the view over a point on the plan, as high as it is. */
function slideTo(point: THREE.Vector3): void {
  glide.stop()
  const by = new THREE.Vector3(point.x - controls.target.x, 0, point.z - controls.target.z)
  controls.target.add(by)
  camera.position.add(by)
  controls.update()
}

/**
 * Each room once: the scan it stands on that has walls to draw, the ones that show where it is and all it has. A scan in no
 * room is drawn as it is.
 */
function plannedRooms(): Array<{ id: string; on: readonly string[]; scanIds: readonly string[] }> {
  return deskRooms().flatMap(({ room, scanIds }) => {
    if (room.id === NO_ROOM_ID) return scanIds.map((id) => ({ id, on: [id], scanIds: [id] }))
    const on = roomStandsOn(scanIds)
    return [{ id: on.find((id) => planOf(id).plan.walls.length > 0) ?? on[0]!, on, scanIds }]
  })
}

const plannedScans = (): PlanScan[] => plannedRooms().map(({ id }) => planOf(id))

// ─── The solid home (./solid-home.ts) ────────────────────────────────────────

/** Show has the rooms as a solid home. */
let homeOn = false
/** Each room's, by the scan it stands on. `of` is what it was worked out from and `group` is there while it is drawn. */
const solidHomes = new Map<string, { of: string; plan: PlanFileData | null; home: SolidHome | null; nodes: Map<string, THREE.Object3D>; group: THREE.Group | null }>()
/** The ground grid's depth under the floor of a solid home: clear of its slab. */
const UNDER_HOME_M = 0.15
/** The scans a solid home stands in for. */
let homeInstead: ReadonlySet<string> = new Set()

/** A scan's things, each at the node a pick names, without the hidden ones and what the second passes drew (inventoryItems). */
function thingNodes(root: THREE.Object3D): THREE.Object3D[] {
  const nodes = objectNodesOf(root)
  const own = nodes.filter((node) => !inOverlay(node))
  return (own.length > 0 ? own : nodes).filter((node) => !objectHidden(node))
}

/** The solid home of a room that stands on scan `id`, worked out again when its plan, its walls or its things changed. */
function solidHomeOf(id: string, on: readonly string[]): SolidHome | null {
  const { root } = loadedScans.get(id)!
  const file = floorPlanFiles.get(id)
  const found = on.flatMap((other) => thingsSeen(thingNodes(loadedScans.get(other)!.root), root))
  // To a tenth of a millimetre: a room that is moved changes the last digits of where its things are in it.
  const of = JSON.stringify([root.uuid, file?.loading ?? null, found.map(({ thing }) => thing)], (_, value) => (typeof value === 'number' ? Math.round(value * 1e4) / 1e4 : value))
  const before = solidHomes.get(id)
  // Each read of a plan file is another object, so a plan worked out again is told from the one before.
  const plan = file?.plan ?? null
  if (before?.of === of && before.plan === plan) return before.home
  if (before?.group) releaseSolidHome(before.group)
  const home = solidHome(homeInput(scanMapData(root), plan), found.map(({ thing }) => thing))
  solidHomes.set(id, { of, plan, home, nodes: new Map(found.map(({ thing, node }) => [thing.key, node])), group: null })
  return home
}

/** Draws the rooms' solid homes, or takes them away, and hides what they stand in for. Called when what is shown changed. */
function drawHomes(): void {
  const instead = new Set<string>()
  const standing = new Set<string>()
  let drawn = false
  for (const { id, on, scanIds } of homeOn ? plannedRooms() : []) {
    const home = solidHomeOf(id, on)
    if (!home) continue
    const entry = solidHomes.get(id)!
    if (!entry.group) {
      loadedScans.get(id)!.root.add(entry.group = solidHomeGroup(home, entry.nodes))
      drawn = true
    }
    standing.add(id)
    for (const scanId of scanIds) instead.add(scanId)
  }
  for (const [id, entry] of solidHomes) {
    if (!entry.group || standing.has(id)) continue
    releaseSolidHome(entry.group)
    entry.group = null
  }
  // The ground is at the height of the phone as the walk began, which is halfway up the walls. It goes under the home.
  const under = [...solidHomes].flatMap(([id, { home, group }]) => (home && group ? [loadedScans.get(id)!.root.localToWorld(new THREE.Vector3(0, home.floorY, 0)).y] : []))
  if (groundGrid) groundGrid.position.y = under.length > 0 ? Math.min(...under) - UNDER_HOME_M : 0
  const same = instead.size === homeInstead.size && [...instead].every((id) => homeInstead.has(id))
  homeInstead = instead
  // The tiles of where was walked lie on the floor the home has.
  if (deskTileGroup) deskTileGroup.visible = !homeOn || instead.size === 0
  if (!same || drawn) applyLayerVisibility()
}

/** What the rooms' solid homes are made of, for Show. Null when none of them has walls. */
function homeWords(): string | null {
  // A plan file says how high the ceiling is and which doorway has no door, and has the walls of a scan that came with none.
  void ensureFloorPlanFiles(plannedRooms().flatMap(({ on }) => on))
  // Reading a home that is out of date takes the old one down, so the new one is drawn first.
  if (homeOn) drawHomes()
  const homes = plannedRooms().flatMap(({ id, on }) => solidHomeOf(id, on) ?? [])
  return homes.length > 0 ? solidHomeText(homes) : null
}

/** One scan's solid home as a file. It is worked out here, so the server isn't asked for anything. */
async function downloadSolidHome(scanId: string): Promise<void> {
  await ensureFloorPlanFiles([scanId])
  // Worked out apart from the one drawn, which has the things of every scan of the room.
  const root = loadedScans.get(scanId)?.root
  const home = root ? solidHome(homeInput(scanMapData(root), floorPlanFiles.get(scanId)?.plan ?? null), thingsSeen(thingNodes(root), root).map(({ thing }) => thing)) : null
  if (!home) {
    say({ message: 'No walls were found in this scan, so there is no solid home.', kind: 'err' })
    return
  }
  try {
    await saveFile(document, 'solid-home.glb', new Blob([await solidHomeFile(home)], { type: 'model/gltf-binary' }))
  } catch (error) {
    console.error('[viewer] solid home file:', error)
    say({ message: 'The solid home could not be saved. Try again.', kind: 'err' })
  }
}

function planOf(scanId: string): PlanScan {
  const { root } = loadedScans.get(scanId)!
  const data = scanMapData(root)
  const tiles = data.floorY === null ? tilesFromPoints(pointsOf([scanId])) : null
  root.updateWorldMatrix(true, false)
  const floorY = data.floorY ?? (tiles ? root.worldToLocal(new THREE.Vector3(0, tiles.floorY, 0)).y : 0)
  return { root, floorY, plan: scanPlan(data, floorPlanFiles.get(scanId)?.plan ?? null) }
}

function drawPlan(): void {
  if (!planOn || !scene) return
  planView.show(scene, plannedScans(), tall(VIEWER_FOV_DEG) / tall(PLAN_FOV_DEG))
  void ensureFloorPlanFiles([...loadedScans.keys()].filter((id) => scanRendered(loadedScans.get(id))))
}

/** Draws the floor tiles and the plan's walls again when the rooms they are of changed, or where those stand. */
function drawOverFloors(): void {
  if (!DESK_ON || !scene) return
  drawFloorTiles()
  drawHomes()
}

function drawFloorTiles(): void {
  const rooms = floorOn || planOn ? deskRooms().map(({ room, scanIds }) => ({ id: room.id, scanIds: room.id === NO_ROOM_ID ? scanIds : roomStandsOn(scanIds) })) : []
  const tiles = rooms.flatMap(({ id, scanIds }) => roomFloor(id, scanIds) ?? [])
  const of = JSON.stringify([planOn, rooms.map(({ id }) => [id, roomFloors.get(id)?.of])])
  if (of === overFloorsOf && (!deskTileGroup || deskTileGroup.parent === scene)) return
  overFloorsOf = of
  deskTileGroup?.removeFromParent()
  deskTileGroup = null
  if (tiles.length > 0) {
    deskTileGroup = new THREE.Group().add(...tiles.map(tileGroup))
    scene!.add(deskTileGroup)
  }
  drawPlan()
}

function drawFloor(on: boolean): void {
  floorOn = on
  if (groundGrid) groundGrid.visible = on
  setLayerVisible('floor', on)
  drawOverFloors()
}

/** Shows a scan's floor plan on Plan, or says why it can't be. */
function showFloorPlan(scanId: string, on: boolean): void {
  setPlan(on)
  if (!on) return
  void ensureFloorPlanFiles([scanId]).then(() => {
    if (planOn && loadedScans.get(scanId)?.loaded && planOf(scanId).plan.refused) say({ message: 'This floor plan was drawn from the 3D model, which isn\'t lined up with the scan. Download has it as a file.', kind: 'err' })
  })
}

/** Where Add a thing can place an object when the ray misses the 3D surfaces. */
function scanToAddTo(under: readonly string[]): LoadedScan | null {
  const drawn = [...loadedScans].filter(([, scan]) => scan.loaded && scanRendered(scan)).map(([id]) => id)
  const id = placementScanId(drawn, selectedScanId, under)
  return id ? loadedScans.get(id) ?? null : null
}

/** A room (especially the no-room group) can contain several scans with different footprints. */
function scanUnder(ray: THREE.Ray): string[] {
  const at = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -planFloor()), new THREE.Vector3())
  if (!at) return []
  const hits: string[] = []
  for (const { room, scanIds } of deskRooms()) {
    const on = room.id === NO_ROOM_ID ? scanIds : roomStandsOn(scanIds)
    for (const id of on) {
      const tiles = roomFloor(on.length === 1 ? room.id : `scan:${id}`, [id])
      if (coversFloorTile(tiles, at.x, at.z)) hits.push(id)
    }
  }
  return hits
}

let scenePreview: ReturnType<typeof openScenePreview> | null = null
document.getElementById('preview-open')!.addEventListener('click', () => {
  const scope = placeWriteScope
  const generation = worldGen
  const revision = scanDeletionRevision
  const project = world
  const source = scene
  const permission = shareRole
  const current = () => world === project && scene === source && placeIsRead() && !worldLoadFailed &&
    worldGen === generation && companionLoaded === generation && scanDeletionRevision === revision &&
    scope === placeWriteScope && !!scope?.current() && !scansRefused && !mapPlane.drawing()
  if (!DESK_ON || scenePreview || !source || !project) return
  // The street map stays with its credit, and says where the Place is: the picture is made without it, over the floor
  // grid it hides. The editor's next frame puts it back.
  mapPlane.leaveOut()
  if (groundGrid) groundGrid.visible = floorOn
  if (!current() || !scansOnScreen().length) {
    say({ message: 'Open a visible scan before previewing.', kind: 'err' })
    return
  }
  if (doing || comparing || moveMode?.active || measure.active || areaMeasure.active || addTool.active ||
    unsavedChangeCount() || undoWaits() || closeWalk || assistantFigure) {
    say({ message: 'Close active tools or guides and save pending changes before previewing.', kind: 'err' })
    return
  }
  ;(document.getElementById('show-menu') as HTMLDetailsElement).open = false
  fitPanel.close()
  scenePreview = openScenePreview({
    scene: source, renderer, camera, controls, framed, plan: planOn, current,
    bounds: () => scansBox(scansOnScreen().map(scan => scan.manifest.scanId)),
    // canEdit() is optimistic on pages without a token. Only a confirmed role can authorize local export.
    canSave: () => permission === shareRole && permission?.slug === project.shareSlug &&
      (permission.role === 'owner' || permission.role === 'editor') && exportWhole && canEdit() &&
      !accessToken && !assistantFigure && !globalLayerVisible.rgbFrames && !unsavedChangeCount() && !undoWaits(),
    closed() {
      scenePreview = null
      onResize()
    },
  })
})

// ─── Show (./show-menu.ts) ───────────────────────────────────────────────────

/** Photo-real was asked for: the dots of a room that has it give way to it. */
let photoRealAlone = false
let dotColour: DotColour = 'own'
let scanChoice: ScanChoice = 'all'
const tickedScans = new Set<string>()
/** Whether somebody switched Shapes of things on or off in this place. Null: they follow the look (drawShapes). */
let shapesChosen: boolean | null = null

const drawnScans = (): ScanManifest[] => (world?.scans ?? []).filter((scan) => loadedScans.get(scan.scanId)?.loaded && scanRendered(loadedScans.get(scan.scanId)))
/** Those Show lets through, with or without a model of their own: a splat can be all a scan has. */
const shownScans = (): ScanManifest[] => (world?.scans ?? []).filter((scan) => scanChosen(scan) && !loadedScans.get(scan.scanId)?.offFloor)

/** What the rooms are drawn as. */
function lookNow(): Look {
  if (homeOn) return 'home'
  if (photoRealAlone || (scanSplatVisible && shownScans().some((scan) => scanSplatLayers.get(scan.scanId)?.loaded))) return 'photoReal'
  if (lingbotShowPoints && shownScans().some((scan) => lingbotOverlays.get(scan.scanId)?.manifest.status === 'ok')) return 'model'
  return editor.mode === 'wireframe' ? 'outlines' : 'dots'
}

/** Outlines, and surfaces coloured by kind, have the things' shapes. Over dots or a splat a box would only hide what it is of. */
function drawShapes(): void {
  const on = globalLayerVisible.labels && (shapesChosen ?? editor.mode !== 'solid')
  if (on !== globalLayerVisible.detections) setLayerVisible('detections', on)
}

/** Draws the rooms as a look with what is here now. setLook() loads the rest. */
function drawLook(look: Look): void {
  homeOn = look === 'home'
  photoRealAlone = look === 'photoReal'
  setLingBotPointsVisible(look === 'model')
  ;(document.getElementById('lingbot-map-points-toggle') as HTMLInputElement).checked = look === 'model'
  setScanSplatVisible(look === 'photoReal')
  const surfaces: ViewMode = look === 'outlines' ? 'wireframe' : look === 'dots' && dotColour === 'kind' ? 'semantic' : 'solid'
  if (editor.mode !== surfaces) editor.setMode(surfaces)
  drawShapes()
  drawHomes()
  applyLayerVisibility()
}

/** The look asked for last: one that is still loading stops when another is picked. */
let lookAsked: Look = DESK_ON ? 'outlines' : 'dots'
/** The look Photo-real took the place of, for when the trained splat is hidden again. */
let lookBeforeSplat: Look = lookAsked

async function setLook(look: Look): Promise<void> {
  const before = lookNow()
  lookAsked = look
  if (look === 'photoReal' && before !== 'photoReal') lookBeforeSplat = before
  drawLook(look)
  const gen = worldGen
  // One at a time: a splat can be a hundred megabytes.
  for (const scan of shownScans()) {
    if (look !== 'model' && look !== 'photoReal') break
    if (madeAt(look, world?.jobs ?? [], scan.scanId) === null && !refusedSplatScans.has(scan.scanId)) continue
    try {
      if (look === 'model') await loadModelDots(scan)
      else standSplat(scan, await loadTrainedSplat(scan))
    } catch (error) {
      void failureText(0, cantReach(roomServerName())).then((why) => say({ message: plainServerError(error, why), kind: 'err' }))
      break
    }
    if (gen !== worldGen || lookAsked !== look) return
  }
  const tooBig = look === 'photoReal' ? shownScans().filter((scan) => refusedSplatScans.has(scan.scanId)) : []
  if (tooBig.length > 0) say({ message: tooBigToShow([...new Set(tooBig.map(roomOrScan))]), kind: 'info' })
  // None could be drawn photo-real: Show goes back to the look before it.
  if (look === 'photoReal' && !shownScans().some((scan) => scanSplatLayers.get(scan.scanId)?.loaded)) drawLook(before === 'photoReal' ? 'outlines' : before)
  applyLayerVisibility()
  refreshPanel()
}

/** Where a look stands in one scan: drawn or made, else why not. */
function lookIn(scan: ScanManifest, look: MadeLook): LookState {
  if (look === 'model' && lingbotOverlays.get(scan.scanId)?.manifest.status === 'ok') return 'ready'
  if (look === 'photoReal' && scanSplatLayers.get(scan.scanId)?.loaded) return 'ready'
  // Made, but this device can't hold it.
  if (look === 'photoReal' && refusedSplatScans.has(scan.scanId)) return 'tooBig'
  if (madeAt(look, world?.jobs ?? [], scan.scanId) !== null) return 'ready'
  return madeState(look, world?.jobs ?? [], scan.scanId)?.state ?? 'make'
}

/** Whether Show draws a scan. The phone's 3D view has its own choice (`scopeToRoom`). */
function scanChosen(scan: ScanManifest): boolean {
  if (!DESK_ON || scanChoice === 'all') return true
  if (scanChoice === 'ticked') return tickedScans.has(scan.scanId)
  if (scanChoice === 'room') return homePicked === null || inRoomHere(scan.scanId)
  const ids = new Set(homeRooms().map((room) => room.id))
  const room = homeRoomOf(scan, ids)
  if (room === NO_ROOM_ID) return true
  return (world?.scans ?? []).every((other) => homeRoomOf(other, ids) !== room || (Date.parse(other.capturedAt ?? '') || 0) <= (Date.parse(scan.capturedAt ?? '') || 0))
}

function drawChosenScans(): void {
  for (const loaded of loadedScans.values()) if (loaded.loaded) loaded.visible = scanChosen(loaded.manifest)
  applyLayerVisibility()
  drawHomeLabels()
  refreshPanel()
}

/** Colours the scans' dots as Show says. Called again for each scan that loads. */
function colourDots(): void {
  const box = dotColour === 'height' ? scansBox(drawnScans().map((scan) => scan.scanId)) : null
  for (const loaded of loadedScans.values()) for (const cloud of loaded.points) colourByHeight(cloud, box && { low: box.min[1], high: box.max[1] })
}

const SHOWN_LAYERS: Partial<Record<ShowKey, readonly LayerType[]>> = {
  things: ['labels'], path: ['cameraPath'], photos: ['cameraFrustums', 'rgbFrames'], shapes: ['detections'], mesh: ['mesh'], marks: ['anchor'],
  lidar: ['depth'], person: ['splat4d'],
}
const showHost: ShowHost = {
  look: lookNow,
  setLook: (look) => void setLook(look),
  built: () => ({
    model: lookAcross(shownScans().map((scan) => lookIn(scan, 'model'))),
    photoReal: lookAcross(shownScans().map((scan) => lookIn(scan, 'photoReal'))),
  }),
  facts: layerFacts,
  on(key) {
    const layers = SHOWN_LAYERS[key]
    if (layers) return layers.some((layer) => globalLayerVisible[layer])
    if (key === 'names') return !document.body.classList.contains('room-view-no-names')
    return key === 'floor' ? floorOn : mapPlane.toggle().on
  },
  set(key, on) {
    const layers = SHOWN_LAYERS[key]
    if (key === 'lidar') depthChosen = true
    if (key === 'shapes') shapesChosen = on
    if (layers) for (const layer of layers) setLayerVisible(layer, on)
    else if (key === 'names') document.body.classList.toggle('room-view-no-names', !on)
    else if (key === 'floor') drawFloor(on)
    else mapPlane.choose(on)
    // The things are their names and their shapes.
    if (key === 'things') drawShapes()
  },
  noMap() {
    const { why } = mapPlane.toggle()
    return why ? { why, locate: canEdit() && world !== null && !mapPlaneSetup(world).ok } : null
  },
  locate() {
    openPlacePage()
    locationPanel?.open()
  },
  home: homeWords,
  nothingOutlined: () => {
    const drawn = [...loadedScans.values()].filter((scan) => scan.loaded && scanRendered(scan))
    return drawn.length > 0 && !drawn.some(hasOutlines)
  },
  colour: () => dotColour,
  setColour(colour) {
    dotColour = colour
    colourDots()
    // Only what has a surface can be coloured by its kind, so the things' shapes are drawn with it.
    drawLook(lookNow())
  },
  scans: () => ({
    choice: scanChoice,
    inRoom: homePicked !== null,
    list: (world?.scans ?? []).map((scan) => ({ id: scan.scanId, words: `${roomNameOf(scan)}, ${scanTitle(scan)}`, on: tickedScans.has(scan.scanId) })),
  }),
  setScans(choice) {
    // Ticking starts from what Show lets through now, with the scans still loading and those on other floors.
    if (choice === 'ticked' && scanChoice !== 'ticked') {
      tickedScans.clear()
      for (const scan of world?.scans ?? []) if (scanChosen(scan)) tickedScans.add(scan.scanId)
    }
    scanChoice = choice
    drawChosenScans()
  },
  tick(scanId, on) {
    if (on) tickedScans.add(scanId)
    else tickedScans.delete(scanId)
    drawChosenScans()
  },
}
const drawShow = mountShowMenu(showHost)

// ─── Find a thing (./find-box.ts) ────────────────────────────────────────────

const findBox: FindBox | null = !DESK_ON ? null : createFindBox({
  // With no place open it names none: Home is the name of a place nobody named.
  placeName: () => (worldLoadFailed && !placeIsRead() ? '' : homePanelHost.placeName()),
  // A place's Things are on its record, so search knows those of a room that didn't open (inventoryItems). The rooms it
  // couldn't look in are those with none on record.
  missing: () => (opening.opening ? [] : opening.out()
    .filter(({ room }) => room.scanIds.every((scanId) => inventoryItems(scanId).length === 0))
    .map(({ room }) => room.name)),
  find(words) {
    // Until the place's record is in, `world` can be the place left, whose things aren't this one's.
    if (!placeIsRead()) return []
    const { rows, things, rooms, floors } = panelState()
    const names = roomNamesByFloor(rooms, floors)
    return rankThings(things, thing => rows.get(thing.id)!.catalogue, names, words).map((thing): FoundThing => {
      return { ...thing, where: seenIn(names.get(thing.roomId) ?? HOME_COPY.noRoom, rows.get(thing.id)!.seenAt) }
    })
  },
  typed(words) {
    const wasActive = !objectFilter.isEmpty
    const query = findTerms(words)
    objectFilter = query.filter
    findHere = query.location.length ? query.here : null
    findScans = null
    if (findHere) {
      refreshFindScans()
      // Even a request for everything in one room must hide the other rooms' markers.
      objectFilter.isEmpty = false
    }
    // An emptied box hands the things' visibility back to the layers. One a patch hid stays hidden: only Show it, under
    // the list of things, brings it back (F-20).
    if (wasActive && objectFilter.isEmpty) for (const label of labels) if (label.object) label.object.visible = !hiddenByPatch(label.object)
    applyLayerVisibility()
  },
  open: homePanelHost.openThing,
  photo: homePanelHost.photo,
})

// ─── The top bar ─────────────────────────────────────────────────────────────

const drawJobsLine = mountJobsLine({
  lines: () => {
    const roomIds = new Set(homeRooms().map((room) => room.id))
    return jobLines(world?.jobs ?? [], (scanId) => {
      const scan = world?.scans.find((one) => one.scanId === scanId)
      if (!scan) return null
      const roomId = homeRoomOf(scan, roomIds)
      return { roomId: roomId === NO_ROOM_ID ? null : roomId, room: roomOrScan(scan), fromPictures: fromPictures(scan) }
    }, roomServerName(), Date.now())
  },
  serverName: roomServerName,
  canEdit,
  again(line) {
    selectScan(line.scanId, false)
    void makeMore({ kind: line.kind, state: 'failed', job: line.job })
  },
  scanAgain: (line) => scanRoomAgain(line.scanId),
  open: (line) => openScan(line.scanId),
})

/** The setup of an assistant for this place (agents.html), as its links name it. */
let agentsHref = '/agents.html'
/** Share's sheets stand under its button and add nothing to the browser's history, whose Back goes between places. */
const deskSheets = innerBackStack(document.getElementById('desk-sheets')!)
// Android's Back closes the top one first, as the bar's Back does: the Ask an AI page too. Left to the WebView it stepped
// back off the editor from under them. A question over them stands on the page's own stack, which answers the same Back.
if (DESK_ON) handleBackButton(deskSheets, window.history, (globalThis as { Capacitor?: { Plugins?: { App?: BackButtonSource } } }).Capacitor?.Plugins?.App, document)

function closeShare(): void {
  void deskSheets.clear()
}

document.getElementById('bar-sign-in')!.addEventListener('click', goSignIn)
document.getElementById('btn-share')!.addEventListener('click', () => {
  void openShareSheet({
    scanId: homePicked === null ? null : deskRooms().find((entry) => entry.room.id === homePicked)?.scanIds[0] ?? null,
    askHref: agentsHref,
  }, deskSheets)
})

function nameThePage(place: string): void {
  document.title = `${place} - Companion Scan Editor`
}

/**
 * Takes a thing out of the view, the plans and the lists and keeps it out with a visibility patch, which
 * `applyStoredPatches` lays on every load. Show it, under the list of things, brings it back with `visible: true`.
 * Resolves with whether the server has it.
 */
async function hideObject(obj: THREE.Object3D): Promise<boolean> {
  // A whole scan is shown or not by Show > Scans. A Hide patch on the scan root was never kept: every load sets the root's
  // visibility from that choice, so it came back on the next redraw (F-20).
  if (obj.userData['scope'] === 'scan-root') return false
  setObjectHidden(obj, true)
  const body = {
    targetId: stableObjectId(obj),
    scope: 'object' as const,
    scanId: scanForObject(obj)?.manifest.scanId,
    visible: false,
  }
  const gen = worldGen
  clearSelection()
  applyLayerVisibility()
  refreshPanel()
  // One key per object for Hide and Show, so a Show pressed before this saved replaces it rather than racing it.
  const saved = await queueEditPatch(visibilitySaveKey(body), body)
  if (saved && gen === worldGen) refreshPanel()
  return saved
}

/** The node `entry` names in a loaded scan, or null when its scan is not loaded. */
function undoTargetNode(entry: UndoEntry): THREE.Object3D | null {
  for (const loaded of loadedScans.values()) {
    if (!loaded.loaded || (entry.scanId && loaded.manifest.scanId !== entry.scanId)) continue
    const node = findObjectByTargetId(loaded.root, entry.targetId)
    if (node && node !== loaded.root) return node
  }
  return null
}

/**
 * Whether Undo waits: an edit or a setting is on its way to the server, or an edit waits to be sent again. That one is the
 * newest and goes on the stack only once it is saved, so the one before it would be taken back in its place.
 */
function undoWaits(): boolean {
  return objectUndoBusy || settingSaves > 0 || editSaves.inFlight || editSaves.pendingCount > editSaves.refusedCount
}

/** The top bar's Undo for this editor's changes to things (TAM-14). It waits while a change is on its way (undoWaits). */
function renderObjectUndo(): void {
  const button = document.getElementById('edit-undo-btn') as HTMLButtonElement | null
  if (!button) return
  const entry = objectUndo.newest()
  button.hidden = !entry
  if (!entry) return
  const node = undoTargetNode(entry)
  const label = node ? String(node.userData['label'] ?? '').trim() : ''
  const what = entry.what ?? (label ? `${entry.action}: ${label}` : entry.action)
  button.title = `${VIEW_COPY.undo} ${what}`
  button.setAttribute('aria-label', button.title)
  button.disabled = undoWaits()
}

/** Take back this editor's newest object edit (TAM-14). What is asked, and what is kept, is in ./object-undo.ts. */
async function undoObjectEdit(immediate = false): Promise<void> {
  const entry = objectUndo.newest()
  if (!entry || !world || objectUndoBusy) return
  if (entry.back) return undoSetting(entry, entry.back)
  const node = undoTargetNode(entry)
  // The replay that draws the undo sets the object's stored moves again, so a move of it not saved yet would be lost.
  if (node && stitch?.isUnsaved(node)) {
    sayUndo('This has a move that isn\'t saved. Press Done or Cancel, then undo.', 'err')
    return
  }
  const gen = worldGen
  const deletionRevision = scanDeletionRevision
  const path = `/worlds/${encodeURIComponent(world.shareSlug)}/patches/revert`
  objectUndoBusy = true
  renderObjectUndo()
  try {
    await requestObjectRevert({
      post: (body) => fetch(withAccessToken(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(immediate ? noQueueHeaders() : {}) },
        body,
      }),
      refused: httpError,
      stillCurrent: () => gen === worldGen,
      take: (answered, patch) => {
        world = scopeWorldToActiveProject(answered, deletionRevision)
        // The undo's scan, which draws it (every scan, when the edit reached its Thing). Any other editor's
        // patches the answer brought are drawn too.
        drawTakenWorld(patch, [entry.everyScan ? null : entry.scanId])
        // A selected object the undo changed shows its fields again. One the undo took away (an add) is let go.
        if (node && editor.selectedObject === node) {
          if (objectHidden(node)) clearSelection()
          else syncThingForms(node)
        }
        applyLayerVisibility()
        renderWorldPanel()
        refreshPanel()
      },
    }, entry, entry.moved && node ? loadedTransforms.get(node) : null)
    objectUndo.remove(entry.patchId)
    if (gen === worldGen) sayUndo('Undone.')
  } catch (error) {
    if (gen !== worldGen) return
    if (undoLeavesStack(error)) objectUndo.remove(entry.patchId)
    sayUndo(plainServerError(error, 'Could not undo. Try again.'), 'err')
  } finally {
    objectUndoBusy = false
    renderObjectUndo()
  }
}

/**
 * Why Undo doesn't take back a setting: it was changed again after this editor's change, by somebody else or another way.
 * Asking again would be refused again, so the change leaves the stack, as an object edit the server refuses for good does.
 */
const SETTING_CHANGED_SINCE = 'It was changed again since. Change it back by hand.'

/**
 * Undo of a change the server keeps no patch of: what was there before is saved again. One that can't be, because the
 * setting changed since or the server refused it for good (REFUSED_COPY), leaves the stack as undoLeavesStack has an
 * object edit's do. One that didn't reach the server, or met a server error, stays for another try.
 */
async function undoSetting(entry: UndoEntry, back: () => Promise<string | null>): Promise<void> {
  const gen = worldGen
  objectUndoBusy = true
  renderObjectUndo()
  const problem = await back()
  objectUndoBusy = false
  if (gen === worldGen) {
    if (!problem || problem === SETTING_CHANGED_SINCE || problem === REFUSED_COPY) objectUndo.remove(entry.patchId)
    sayUndo(problem ?? 'Undone.', problem ? 'err' : 'plain')
  }
  renderObjectUndo()
}

function sayUndo(message: string, kind: 'plain' | 'err' = 'plain'): void {
  // The phone's 3D view says it itself.
  if (DESK_ON) say({ message, kind })
}

document.getElementById('edit-undo-btn')?.addEventListener('click', () => void undoObjectEdit())
window.addEventListener('keydown', (event) => {
  if (!DESK_ON || event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || typing(event)) return
  event.preventDefault()
  // As the button does: a change on its way isn't on the stack yet, so the one before it would be taken back in its place.
  if (!doing && !undoWaits()) void undoObjectEdit()
})

/** The name of what the gizmo would move, for the Move banner. */
function moveName(object: THREE.Object3D): string {
  if (object.userData['scope'] === 'scan-root') {
    const scan = scanForObject(object)?.manifest
    return scan ? scanShownName(scan) : 'this scan'
  }
  return thingTitle(String(object.userData['label'] ?? '')) || 'this object'
}

function initMoveMode(): void {
  const gizmo = transformControls
  if (!gizmo) return
  const handles = floorHandles
  moveMode = createMoveMode({
    gizmo: handles?.control ?? gizmo,
    canvas: renderer.domElement,
    viewport: document.getElementById('banner-slot')!,
    targetName: () => selectedTransformTarget ? moveName(selectedTransformTarget) : null,
    unsaved: () => (stitch?.unsaved() ?? []).map(moveName),
    save: () => Promise.all((stitch?.unsaved() ?? []).map((object) => saveMove(object))),
    discard: () => { for (const object of stitch?.unsaved() ?? []) stitch?.restore(object) },
    saveProblem: () => editSaveState !== 'failed' ? null : editSaves.refusedCount > 0 ? refusalCopy() : RETRY_COPY,
    setMode: (mode) => gizmo.setMode(mode),
    mode: () => handles?.shown ? 'both' : gizmo.mode,
    // Escape or the banner's Done ended it. On a computer Escape is Cancel: a room being lined up goes back to its room
    // and page too. On a phone the banner has its own buttons for that.
    changed: (chosen) => {
      if (!chosen && doing) {
        if (sheetLayout()) endMove('leave')
        else cancelMove()
      }
    },
    // The right panel has the move. On a phone it is a sheet and closed the banner speaks for it.
    said: () => movesSaving > 0 || (doing !== null && (!sheetLayout() || panels.rightOpen)),
  })
}

// ─── Scan health: the checklist under each scan row (./scan-health-panel.ts) ──

/** What no check here can tell, so the list never reads as proof the scan is complete. */
const HEALTH_LIMITS = [
  'Whether something was never scanned: nothing records the parts of a room the camera did not see.',
  'Whether an object is missing from the list: only what detection found, or you added, is listed.',
  'How exact the sizes are: they are as good as the tracking of the device that scanned.',
] as const

function initScanHealth(): void {
  scanHealthPanel = createScanHealthPanel({
    readReview: (scan) => fetchJson<CaptureReview>(withAccessToken(`/scans/${encodeURIComponent(scan.filename)}/capture-review`))
      .then((review) => (Array.isArray(review.findings) ? review : null)),
    localFindings: scanFindings,
    current: (scanId) => world?.scans.find((scan) => scan.scanId === scanId),
    actionFor: healthAction,
    limits: HEALTH_LIMITS,
  })
}

/** Every listed object and which are in doubt, worked out once per change rather than once per scan. */
let healthObjectList: {
  objects: HealthObject[]
  duplicates: ReadonlySet<string>
  unlinked: ReadonlySet<string>
} | null = null
/**
 * The list as the checklists were last redrawn, which a thing's page reads. A Place that is loading draws that page again
 * on every frame, so it waits for the checklists' next redraw rather than working the list out each time.
 */
let drawnHealthObjects: ReturnType<typeof healthObjects> | null = null
let healthRefreshTimer: ReturnType<typeof setTimeout> | null = null
let healthRefreshedAt = -Infinity
const HEALTH_REDRAW_MS = 250

/**
 * Redraws the checklists after whatever changed them. A Place that is loading changes them hundreds of times, and each
 * redraw works through every scan and object, so they are redrawn a few times a second at most. A thing's page is
 * redrawn with them.
 */
function scheduleScanHealth(): void {
  healthObjectList = null
  if (healthRefreshTimer !== null) return
  healthRefreshTimer = setTimeout(() => {
    healthRefreshTimer = null
    healthRefreshedAt = performance.now()
    healthObjectList = null
    drawnHealthObjects = null
    scanHealthPanel?.refresh()
    if (pickedPage() === 'thing') schedulePicked()
  }, Math.max(0, healthRefreshedAt + HEALTH_REDRAW_MS - performance.now()))
}

/** A job finished for one scan: its review is read again. */
function refreshScanHealth(scanId: string): void {
  healthObjectList = null
  drawnHealthObjects = null
  const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
  if (scan) scanHealthPanel?.refresh(scan)
}

/**
 * A finished job can change what the server says of its scan: a rescan asked for, or no longer. Only that is read again,
 * so nothing else on screen is redrawn under someone who is using it.
 */
async function refreshScanStatus(scanId: string): Promise<void> {
  if (!world) return
  const gen = worldGen
  try {
    const updated = await fetchJson<WorldProject>(activeWorldUrl())
    const scan = world.scans.find((candidate) => candidate.scanId === scanId)
    const now = updated.scans.find((candidate) => candidate.scanId === scanId)
    if (gen !== worldGen || !scan || !now || scan.status === now.status) return
    scan.status = now.status
    scheduleScanHealth()
    if (scanId === selectedScanId) redrawScanDownloads()
    // The room's More offers Download by this status (scanFileReady). The jobs read beside this one may have drawn the
    // panel before it came. An open menu is left as it is (home-panel.ts).
    homePanel?.refresh()
  } catch { /* the checklist keeps what it last read */ }
}

/**
 * Whether a person moved a listed object, so where it stands is theirs: a Thing or an object has a place they put it in
 * that still stands. A save that only turned or resized it says nothing of where it stands, so it is no move.
 */
function movedByHand(item: InventoryItem, edits: ResolvedEdits): boolean {
  return item.source === 'thing'
    ? edits.things.get(item.id)?.position !== undefined
    : edits.objects.get(objectKey(item.scanId, item.id))?.position !== undefined
}

/** Every listed object, as the checks read it. */
function healthObjects(): NonNullable<typeof healthObjectList> {
  if (healthObjectList) return healthObjectList
  const scans = new Map((world?.scans ?? []).map((scan) => [scan.scanId, scan]))
  const edits = resolvedEdits()
  const items = inventoryItems(null, edits)
  const objects: HealthObject[] = items.map((item) => {
    const root = loadedScans.get(item.scanId)?.root
    const node = root ? findObjectByTargetId(root, itemTargetId(item)) : null
    const extent = node?.userData['boxExtent'] as Aabb | undefined
    let box: Aabb | null = null
    if (node && extent && hasMeasuredBox(node.userData)) {
      node.updateWorldMatrix(true, false)
      const { min, max } = extent
      // The box's own eight corners as they stand: a turned object's world-axis bounds cover far more floor than it does.
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
        new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(node.matrixWorld))
      const bounds = new THREE.Box3().setFromPoints(corners)
      const outline = convexHull(corners.map((corner) => ({ u: corner.x, v: corner.z }))).map(({ u, v }) => ({ x: u, z: v }))
      box = { min: bounds.min, max: bounds.max, outline }
    }
    return healthObject({ ...item, moved: movedByHand(item, edits) }, scans.get(item.scanId), node?.userData['placement'], box)
  })
  healthObjectList = {
    objects,
    duplicates: new Set(findLikelyDuplicates(objects).pairs.flatMap((pair) => [pair.a, pair.b])),
    unlinked: new Set(items.filter((item) => item.unlinked).map((item) => `${item.scanId}:${item.id}`)),
  }
  return healthObjectList
}

/** The findings on one scan's objects, keyed by object, worst first as the list shows them. */
function objectDoubts(scanId: string, health = healthObjects()): Array<{ key: string; findings: CaptureReviewFinding[] }> {
  const { objects, duplicates, unlinked } = health
  return objects.filter((object) => object.scanId === scanId).map((object) => ({
    key: object.key,
    findings: objectFindings(object, {
      duplicate: duplicates.has(object.key),
      unlinked: unlinked.has(object.key),
    }),
  }))
}

/** What the editor itself can say about one scan: where it sits, whether it loaded, and its objects. */
function scanFindings(scan: ScanManifest): CaptureReviewFinding[] {
  return editorScanFindings(scan, world, loadedScans.get(scan.scanId), () => objectDoubts(scan.scanId))
}

/** Which object "Check next" shows, per scan. */
const reviewCursor = new Map<string, number>()

function checkNextObject(scanId: string): void {
  const doubtful = new Set(objectDoubts(scanId).filter((doubt) => doubt.findings.some((finding) => finding.severity !== 'info')).map((doubt) => doubt.key))
  const items = inventoryItems(scanId).filter((item) => doubtful.has(`${item.scanId}:${item.id}`))
  if (items.length === 0) return
  const next = ((reviewCursor.get(scanId) ?? -1) + 1) % items.length
  reviewCursor.set(scanId, next)
  closeSheets()
  focusItem(items[next]!)
  pickPage('thing')
  say({ message: `Check ${next + 1} of ${items.length}: ${itemDisplayLabel(items[next]!)}` })
}

/** Yes said to a thing the AI wasn't sure of (`answered`): the next one of its scan opens, or the panel says there's none. */
function openNextUnsure(scanId: string, answered: string): void {
  const unsure = new Set(objectDoubts(scanId).filter((doubt) => doubt.findings.some((finding) => finding.code === 'object-unsure')).map((doubt) => doubt.key))
  const next = inventoryItems(scanId).find((item) => unsure.has(`${item.scanId}:${item.id}`) && item.id !== answered && itemTargetId(item) !== answered)
  if (!next) {
    say({ message: PICKED_COPY.lastAsked, kind: 'ok' })
    return
  }
  focusItem(next)
  pickPage('thing')
}

/** On a phone the sheets cover the view: a button that shows something in it shuts them first. */
function closeSheets(): void {
  if (!sheetLayout()) return
  panels.setRight(false)
  panels.setLeft('rail')
}

/** The one next step a checklist row offers. */
function healthAction(scan: ScanManifest, row: HealthRow): HealthAction | null {
  if (row.state === 'ok' || !canEdit()) return null
  if (row.id === 'objects' && row.state === 'check') return { label: 'Check next', icon: 'target', run: () => checkNextObject(scan.scanId) }
  if (row.id === 'placement') {
    return { label: 'Move it', icon: 'move', run: () => startLineUp(scan.scanId) }
  }
  // Fix size cannot give a scan a unit its capture never had, so a unit problem is scanned again too.
  if ((row.id === 'capture' || row.id === 'photos' || row.id === 'scale') && row.state !== 'unknown') {
    return { label: 'Scan again', icon: 'camera', run: openScanner }
  }
  return null
}

// ─── Server event stream — live scan list + job status ──────────────────────

let worldRefreshTimer: ReturnType<typeof setTimeout> | null = null
/** How many times in a row the event stream closed without opening while the server answered (./event-stream-retry.ts). */
let eventsRefused = 0

async function connectServerEvents(): Promise<void> {
  let ws: WebSocket
  let opened = false
  try {
    // A socket sends no header, so in a shell its URL carries a URL token for it (src/shared/url-token.ts).
    ws = new WebSocket(await signedWsUrl('/events'))
  } catch {
    return
  }
  ws.addEventListener('message', (event) => {
    try {
      // Server and client are one deploy unit built and shipped together (ADR
      // 0001; docs/factory/02-typed-event-payloads/0001 designs this union,
      // 0002 types every `main.ts` broadcast() call site against it) — this
      // cast asserts the shape the same-build server side always sends, it is
      // not validating untrusted wire input.
      const msg = JSON.parse(String(event.data)) as EventPayload
      if (msg.type === EVENT.SCAN_ADDED || msg.type === EVENT.SESSION_FINALIZED) {
        scheduleWorldRefresh()
        // An upload stored over a scan of the same capture session keeps the scan's id (server/world/scan_replace.ts), so
        // the refresh, which loads new ids only, would leave the old content on screen.
        if (msg.type === EVENT.SCAN_ADDED && msg.replaced) reloadShownScan(msg.filename)
      } else if (msg.type === EVENT.SCAN_DELETED || msg.type === EVENT.SCANS_CLEARED) {
        // The stream also carries deletions from other Places. Reopening this one steals input
        // and resets drafts. Its previous manifest is still around during a switch, and a
        // background refresh can drop a scan from the manifest before it leaves the scene.
        if (msg.type === EVENT.SCAN_DELETED && msg.filename && world && companionLoaded === worldGen && !worldLoadFailed
          && !world.scans.some(scan => scan.filename === msg.filename)
          && ![...loadedScans.values()].some(scan => scan.manifest.filename === msg.filename)) {
          scanDeletionRevision++
          return
        }
        void loadWorldProject()
      } else if (msg.type === EVENT.SCENE_GRAPH_CHANGED) {
        if (world && msg.worldId === world.worldId) sceneAuthoring.changed(msg.revision)
      } else if (msg.type === EVENT.WORLD_PATCHED) {
        // Another editor's patch (TAM-7), read and drawn unless it is drawn already: this editor's own, which its save
        // answered with, or one that came in with an answer (drawTakenWorld). Held is not drawn: the world can hold a patch
        // the screen does not show yet.
        if (world && msg.worldId === world.worldId && !editBases.isDrawn(msg.patchId)) {
          remotelyPatchedScans.add(msg.scanId ?? '')
          void takeRemotePatches()
        }
      } else if (msg.type === EVENT.PLACE_CHANGED) {
        // Another editor saved this Place (its address, say): read again, unless the version shown is as new (placeChanged).
        placeChanged(msg.projectId, msg.updatedAt)
      } else if (msg.type === EVENT.SCAN_FILED) {
        // A scan filed in another room of this Place is read again with it: the refresh draws the rooms' names in the 3D
        // view again when a scan's room changed. One that left this Place is taken off as a deleted one is. A Move of
        // several scans files them one by one, so both wait for the rest of them.
        scanFiled(msg.projectId, msg.scanIds)
      } else if (msg.type === EVENT.JOB_UPDATE) {
        handleJobUpdate(msg.job)
      } else if (msg.type === EVENT.WORLD_JOB_UPDATE) {
        const wj: WorldJob = msg.job
        const t: WorldJobType = wj.type
        if (wj.status === 'completed' && wj.worldId === world?.worldId) sceneAuthoring.changed()
        if (wj.scanId && (wj.status === 'completed' || wj.status === 'failed')) {
          refreshScanHealth(wj.scanId)
          void refreshScanStatus(wj.scanId)
        }
        if (t === 'lingbot-map-reconstruct' && wj.status === 'completed' && wj.scanId) {
          lingbotOverlays.delete(wj.scanId)
          if (selectedScanId === wj.scanId) void refreshLingBotMapPanel(wj.scanId)
        }
        // A failed run writes its manifest too, and the section says why it failed.
        if (t === 'floor-plan' && (wj.status === 'completed' || wj.status === 'failed') && wj.scanId
          && selectedScanId === wj.scanId) {
          void refreshFloorPlanPanel(wj.scanId)
        }
        // Plan reads the new one the next time it draws that scan.
        if (t === 'floor-plan' && wj.status === 'completed' && wj.scanId) {
          floorPlanFiles.delete(wj.scanId)
          if (homeOn) void ensureFloorPlanFiles([wj.scanId])
          drawPlan()
        }
        // A failed run writes its manifest too, and the panel says why it failed ("Splat train error: …"; a failed finish
        // run is the reason a splat that was too big stays out). Either way the cached layer is the run before's, so it is
        // dropped and the panel asks the server again.
        if ((t === 'splat-train' || t === 'splat-finish' || t === 'splat-align') && (wj.status === 'completed' || wj.status === 'failed') && wj.scanId) {
          // The detect boxes stand where the splat does, which a train can change and a fit moves. Boxes found in the
          // LingBot cloud stay with the cloud.
          const movesBoxes = t !== 'splat-finish' && wj.status === 'completed'
          if (movesBoxes && scanDetectLayers.get(wj.scanId)?.manifest.input !== 'lingbot-point-cloud') {
            discardDetectLayer(wj.scanId)
          }
          splatRevisions.set(wj.scanId, (splatRevisions.get(wj.scanId) ?? 0) + 1)
          const existing = scanSplatLayers.get(wj.scanId)
          if (selectedScanId === wj.scanId) splatReview?.sync()
          if (existing) disposeScanSplatLayer(existing)
          scanSplatLayers.delete(wj.scanId)
          if (selectedScanId === wj.scanId) void refreshSplatLayerPanel(wj.scanId)
        }
        if (t === 'splat-detect' && wj.status === 'completed' && wj.scanId) {
          discardDetectLayer(wj.scanId)
          if (selectedScanId === wj.scanId) void refreshSplatDetectPanel(wj.scanId)
        }
        if (t === 'panoptic-lift' && wj.status === 'completed' && wj.scanId) {
          // Re-attach rather than refresh in place: a re-lift rewrites the whole
          // sidecar, so every marker and chip is potentially different.
          discardPanopticLayer(wj.scanId)
          if (selectedScanId === wj.scanId) void refreshPanopticPanel(wj.scanId)
          else void ensureScanPanopticLayer(wj.scanId)
        }
        if (t === 'thing-correspondence' && wj.status === 'completed') {
          scheduleWorldRefresh()
        }
        // A finished job may have written a layer beside the scan's GLB: its list is asked for again.
        if (wj.status === 'completed' && wj.scanId) scanLayers.invalidate(wj.scanId)
        if ((t === 'lingbot-map-reconstruct' || t === 'splat-train')
          && wj.status === 'completed' && selectedScanId
          && (!wj.scanId || wj.scanId === selectedScanId)) {
          void refreshQualityPanel(selectedScanId)
        }
        void refreshJobs()
      }
    } catch { /* malformed event — ignore */ }
  })
  ws.addEventListener('open', () => {
    opened = true
    strips.trouble(null)
    saveRetry.now()
    settingRetry.now()
  })
  ws.addEventListener('close', () => {
    void (async () => {
      // The desktop app on Windows is at http://tauri.localhost, an origin the server always takes the socket from, so it is
      // not the server's http page. Its dev window at http://localhost:5199 still counts as one: the server refuses that
      // address on every try without ALLOW_DEV_ORIGINS=1 (desktop/README.md).
      const windowsApp = isNativeShell() && location.origin === 'http://tauri.localhost'
      const page = { linkToken: Boolean(accessToken), scansRefused, plainHttp: location.protocol === 'http:' && !windowsApp }
      // A page the server refuses on every try is not asked for again every three seconds (./event-stream-retry.ts).
      const next = afterStreamClosed(eventsRefused, { opened, answers: await askServer() }, page)
      eventsRefused = next.refused
      if (next.then === 'stop-say-https') strips.noLiveUpdates(LIVE_NEEDS_HTTPS)
      if (next.then === 'again') setTimeout(() => void connectServerEvents(), 3000)
    })()
  })
}

/**
 * Whether the server answers at all, asked once its event stream has closed. The strip says so when it doesn't, or when a
 * login in front of it asks an app for a sign-in, which is no answer of the server's. A proxy before it answers 502 or more
 * for it. An app's stream never opens behind a Companion Hub's login (docs/operations/COMPANION_HUB.md), which is not said
 * here: the server answers, and changes are saved.
 */
async function askServer(): Promise<boolean> {
  const silent = AbortSignal.timeout(10_000)
  const status = await fetch(apiUrl('/health'), { cache: 'no-store', signal: silent }).then((response) => response.status, () => 0)
  // A login answers at once, so there is none to ask about where nothing did in all that time.
  const asks = !silent.aborted && await loginAsks(status)
  const answers = !asks && status !== 0 && status < 502
  strips.trouble(asks ? 'sign-in' : answers ? null : 'away')
  return answers
}

/** Signs in again with the page open: it holds the edits that wait, which go once there is a sign-in. */
function signInHere(): void {
  signInToServer(() => {
    void askServer()
    saveRetry.now()
    settingRetry.now()
  })
}

function scheduleWorldRefresh(): void {
  if (worldRefreshTimer) return
  worldRefreshTimer = setTimeout(() => {
    worldRefreshTimer = null
    void refreshWorldScans()
  }, 800)
}

let worldReloadTimer: ReturnType<typeof setTimeout> | null = null
let worldReloadGen = -1
/** Opens the Place again once for a run of events that each would, as scheduleWorldRefresh reads it again once. */
function scheduleWorldReload(): void {
  // A move in a newly opened Place can use the outstanding timer too.
  worldReloadGen = worldGen
  if (worldReloadTimer !== null) return
  worldReloadTimer = setTimeout(() => {
    worldReloadTimer = null
    if (worldReloadGen !== worldGen) return
    // Opening the Place clears drafts, moves and pending saves. A focused field may only save on blur.
    // Check at the time of the reload and wait for a save or discard without interrupting the editor.
    if (doing || moveMode?.active || roomView?.isMoving || roomView?.isPlacing || movesSaving > 0 ||
        document.activeElement?.closest('input, textarea, select, [contenteditable]') ||
        undoWaits() || unsavedChangeCount() > 0) {
      scheduleWorldReload()
      return
    }
    void loadWorldProject()
  }, 800)
}

/**
 * The newest version of the open Place an event said was saved (EVENT.PLACE_CHANGED), not looked at yet. The event comes
 * before the answer to this editor's own save, so while a settings save is on its way it is looked at once the saves are
 * answered (savingSetting). By then the version shown is the one that save made, so it is not read again for it.
 */
let placeHeard: { projectId: string, updatedAt: number } | null = null

function placeChanged(projectId: string, updatedAt: number): void {
  if (projectId !== activeProjectId) return
  if (placeHeard?.projectId !== projectId || placeHeard.updatedAt < updatedAt) placeHeard = { projectId, updatedAt }
  readPlaceHeard()
}

/**
 * Scans an event said were filed in a Place (EVENT.SCAN_FILED) before the first Place was drawn, by that Place. The read on
 * its way may be from before the move, so they are looked at once it is drawn (loadWorldProject).
 */
const filedWhileLoading = new Map<string, Set<string>>()

/** Reads the Place again for a scan filed in it. A Place one left is opened again without it. */
function scanFiled(projectId: string, scanIds: readonly string[]): void {
  if (!world) {
    const ids = filedWhileLoading.get(projectId) ?? new Set<string>()
    for (const id of scanIds) ids.add(id)
    filedWhileLoading.set(projectId, ids)
    return
  }
  if (projectId === activeProjectId) scheduleWorldRefresh()
  else if (world.scans.some((scan) => scanIds.includes(scan.scanId))) scheduleWorldReload()
}

/** The events about the open Place heard before it was first drawn, once it is. */
function readEventsHeardWhileLoading(): void {
  const filed = [...filedWhileLoading]
  filedWhileLoading.clear()
  for (const [projectId, ids] of filed) scanFiled(projectId, [...ids])
  readPlaceHeard()
}

/**
 * Reads the Place again when an event said it was saved in a version newer than the one shown, once no save is out and the
 * Place is drawn: before that, the read on its way may be from before the save (readEventsHeardWhileLoading).
 */
function readPlaceHeard(): void {
  if (settingSaves > 0 || !placeHeard || !world) return
  const heard = placeHeard
  placeHeard = null
  const shown = currentProject?.projectId === heard.projectId ? currentProject.updatedAt : -Infinity
  if (heard.projectId === activeProjectId && heard.updatedAt > shown) scheduleWorldRefresh()
}

/**
 * The Places' names in the located list (`projectLocations`) as `places` has them. The world (scopeWorldToActiveProject),
 * the toolbar and the Places menu are named from that list, which is read only when a Place opens.
 */
function nameLocatedPlaces(places: readonly Project[]): void {
  const names = new Map(places.map((place) => [place.projectId, place.name]))
  projectLocations = projectLocations.map((entry) => {
    const name = names.get(entry.projectId)
    return name === undefined || name === entry.name ? entry : { ...entry, name }
  })
}

/** Which room each scan of `shown` is filed in, to tell whether a refresh moved any. */
function scanRooms(shown: WorldProject | null): string {
  return JSON.stringify((shown?.scans ?? []).map((scan) => [scan.scanId, scan.areaId ?? null]))
}

/** Re-fetch the world and stream in any scans that appeared since page load. */
async function refreshWorldScans(): Promise<void> {
  if (!world) return
  // Opened before there was anything to show: the new scan may be in another world, so choose again.
  if (followsNewestScan && !world.scans.length) {
    void loadWorldProject()
    return
  }
  const gen = worldGen
  const deletionRevision = scanDeletionRevision
  try {
    const [updated, projects] = await Promise.all([
      fetchJson<WorldProject>(activeWorldUrl()),
      fetchJson<Project[]>('/projects').catch(() => []),
    ])
    // A response for a Place that was switched away from must not replace this Place's world.
    if (gen !== worldGen) return
    // This read could introduce a new scan deleted while the response was in flight.
    if (deletionRevision !== scanDeletionRevision) return scheduleWorldRefresh()
    const previousProject = currentProject
    const read = projects.find(project => project.projectId === activeProjectId)
    // The Place as just read, unless the one shown is newer: a save of this editor's answered while the read was on its way.
    const place = read && previousProject?.projectId === read.projectId && read.updatedAt < previousProject.updatedAt ? previousProject : read ?? previousProject
    // The world, the toolbar and the Places menu are named from the located list, which is read only when a Place opens.
    nameLocatedPlaces(place ? [...projects, place] : projects)
    const roomsBefore = scanRooms(world)
    world = scopeWorldToActiveProject(updated)
    // Patches other editors stored that no event brought (a socket refused or closed) are drawn with it.
    drawTakenWorld()
    knownProjects = place ? projects.map((project) => (project.projectId === place.projectId ? place : project)) : projects
    currentProject = place
    const placeChangedHere = previousProject?.projectId !== currentProject?.projectId || previousProject?.updatedAt !== currentProject?.updatedAt
    if (placeChangedHere) {
      nameThePage(world.name)
      renderPlaceMenu()
      if (roomView) {
        roomArea = findRoomArea()
        roomView.named()
      }
    }
    const roomsChanged = placeChangedHere || scanRooms(world) !== roomsBefore
    // The room page and Home in 3D draw their rooms' scans and no others (scopeToRoom): a scan filed in another room, or a
    // room taken away, changes which.
    if (roomView && roomsChanged) {
      scopeToRoom()
      drawRoomTiles()
      decorateRoomChips()
    }
    // A room renamed or taken away, or a scan filed in another room, changes the rooms' names in the 3D view.
    if (roomsChanged) drawHomeLabels()
    // The stored frame is part of the Place that was just re-read, and the white pins are drawn from it, so they are
    // redrawn from it here. A phone that calibrates this Place while the editor is open stores the frame on the
    // server with no event of its own, so an open editor learns of it only when it next refreshes. This comes
    // before the early return below so that a refresh that brings no new scan redraws them too.
    refreshExpectedAnchorPins()
    refreshScanMeta()
    renderWorldPanel()
    // The re-read world can say the selected scan's GLB is made now, or place it elsewhere on Earth.
    redrawScanDownloads()
    if (PLACE_COMPOSER_ENABLED) renderPlacesPanel()
    // An upload can refresh this list while the person is filling in Place settings.
    // Leave the fields alone when exactly the same Place revision comes back.
    if (placeChangedHere) renderProjectHierarchyEditor()
    refreshPanel()
    stitch?.refresh()
    if (DESK_ON && (deskFloor !== null || panelState().floors.length)) showFloor(initialFloor(null), true)
    const fresh = world.scans.filter((scan) => !scanItems.has(scan.scanId))
    if (fresh.length === 0) return

    document.getElementById('viewer-placeholder')!.classList.add('is-hidden')
    const listEl = document.getElementById('scan-list')!
    document.getElementById('scan-list-empty')?.remove()
    for (const scan of fresh) {
      const item = buildScanItem(scan)
      scanItems.set(scan.scanId, item)
      listEl.prepend(item)
      // A scan of a room that didn't open, or of a new room, puts the room in once it is drawn (./place-opening.ts).
      void enqueueScanLoad(scan, scene!, DESK_ON ? () => joinOpening(scan.scanId) : undefined).catch(() => { /* status chip shows the error */ })
    }
    frameReference.sync()
  } catch (error) {
    console.warn('[viewer] world refresh failed:', error)
  }
}

/**
 * Draws the loaded scans again from the world's patch log, or only `scanId`'s: after a patch this editor did not make
 * reached it (TAM-7), or after its own save was refused for one. The fields still waiting to be saved stay on top, and
 * so does a move not saved yet, but the move of `refusedMove`: its save lost to someone else's move, which is drawn.
 */
function redrawPatchedScans(scanId: string | null, refusedMove: THREE.Object3D | null = null): void {
  for (const loaded of loadedScans.values()) {
    if (!loaded.loaded || (scanId && loaded.manifest.scanId !== scanId)) continue
    const scan = world?.scans.find((candidate) => candidate.scanId === loaded.manifest.scanId)
    if (!scan) continue
    // The replay sets every stored move again. A move this person has not saved yet stays where they put it; a node the
    // replay moved is saved where it went, so the placement tools do not count it as this person's unsaved move.
    const nodes = [loaded.root, ...objectNodesOf(loaded.root)]
    const before = new Map(nodes.map((node) => [node, matrixOf(node)] as const))
    const unsaved = new Set(nodes.filter((node) => node !== refusedMove && stitch?.isUnsaved(node)))
    // A move kept on top was made on the world drawn before this one (./edit-bases.ts): its save is made against that
    // revision, or an older one it was kept under before. A node with no move kept has none to save.
    for (const node of nodes) {
      if (unsaved.has(node)) editBases.stage(moveKey(node))
      else editBases.forget(moveKey(node))
    }
    applyStoredPatches(loaded.root, scan)
    for (const node of nodes) {
      const was = before.get(node)!
      if (unsaved.has(node)) applyMatrix(node, was)
      else if (node === refusedMove || !matricesClose(matrixOf(node), was)) stitch?.markSaved(node, matrixOf(node))
    }
    reapplyObjectFields(loaded)
  }
}

/**
 * Draws the world just taken (`world`) where it holds patches this editor has not drawn (TAM-7, ./edit-bases.ts): the
 * scans they name are drawn again (redrawPatchedScans), with `scans` (null for every scan), and then every patch in it
 * counts as drawn. `own` is the patch the answer stored for this editor's save or undo: the screen shows it already,
 * so it alone redraws nothing. Returns whether any scan was drawn again.
 */
function drawTakenWorld(own: EditPatch | null = null, scans: Iterable<string | null> = [], refusedMove: THREE.Object3D | null = null): boolean {
  if (!world) return false
  sceneAuthoring.changed()
  // Home in 3D counts the inventory's things, which the new world can have changed.
  if (HOME_VIEW_ON) void readThingPhotos(true)
  // The world can hold a scan's name and notes as another editor saved them (TAM-9): the rows are not built again.
  showWorldScanDetails()
  const redraw = new Set<string | null>(scans)
  for (const scanId of editBases.undrawnScans(world, own)) redraw.add(scanId)
  if (redraw.has(null)) redrawPatchedScans(null, refusedMove)
  else for (const scanId of redraw) redrawPatchedScans(scanId, refusedMove)
  editBases.drew(world, own)
  return redraw.size > 0
}

/** Every scan row's name and notes as the world has them now. The world panel and the scene tree are drawn from the world. */
function showWorldScanDetails(): void {
  for (const scan of world?.scans ?? []) showScanDetails({ scanId: scan.scanId, name: scan.name, notes: scan.notes ?? null })
}

/** The save key of a node's move: Save Transform's (editSaves), and the one its revision is staged under (editBases). */
function moveKey(node: THREE.Object3D): string {
  return `transform:${node.uuid}`
}

/** The revision a move in `body` was kept under a redraw at (redrawPatchedScans), or undefined for any other body. */
function movedNodeBase(body: PatchBody): number | undefined {
  if (!body.transform) return undefined
  const node = patchBodyNode(body)
  return node ? editBases.baseOf(moveKey(node)) : undefined
}

/**
 * Queues `body` in the right panel's saves under `key` (a Hide or a Show), made against the revision drawn now: one drawn
 * while it waits came after the person chose it (./edit-bases.ts). Its revision goes once it is saved, or refused for
 * good; a save that only failed keeps it for the next try.
 */
function queueEditPatch(key: string, body: PatchBody): Promise<boolean> {
  const stamp = editBases.stage(key)
  return editSaves.save(key, async () => {
    try {
      await postEditPatch(body, editBases.baseOf(key))
    } catch (error) {
      if (isEditConflictError(error) || isPermanentEditError(error)) editBases.forget(key, stamp)
      throw error
    }
    editBases.forget(key, stamp)
  })
}

/** Patches other editors stored since this one last read the world, by the scan they name ('' for none). */
const remotelyPatchedScans = new Set<string>()

/** Reads the world again after another editor's patch, and draws the scans it named with it (TAM-7). */
async function takeRemotePatches(): Promise<void> {
  if (!world || remotelyPatchedScans.size === 0) return
  const gen = worldGen
  const deletionRevision = scanDeletionRevision
  const scans = [...remotelyPatchedScans]
  remotelyPatchedScans.clear()
  try {
    const updated = await fetchJson<WorldProject>(activeWorldUrl())
    if (gen !== worldGen) return
    // The refresh also draws patches the editor has yet to see.
    if (deletionRevision !== scanDeletionRevision) return scheduleWorldRefresh()
    world = scopeWorldToActiveProject(updated)
    drawTakenWorld(null, scans.map((scanId) => scanId || null))
    renderWorldPanel()
    refreshPanel()
  } catch {
    // The next event, or the next refresh, reads it again.
  }
}

/** Loads the scan stored as `filename` again when it is on screen. */
function reloadShownScan(filename: string): void {
  const scan = world?.scans.find((s) => s.filename === filename)
  if (scan && scene && loadedScans.get(scan.scanId)?.loaded) {
    void enqueueScanLoad(scan, scene).catch(() => { /* status chip shows the error */ })
  }
}

function handleJobUpdate(job: LegacyJobUpdateJob): void {
  if (!job.target || !world) return
  const scan = world.scans.find((s) => s.filename === job.target)
  if (!scan) return

  if (job.status === 'queued') setScanStatus(scan.scanId, 'Optimization queued...')
  else if (job.status === 'running') setScanStatus(scan.scanId, 'Optimizing (quantize/draco/LODs)...')
  else if (job.status === 'error') setScanStatus(scan.scanId, `Optimize failed: ${job.note ?? 'see server log'}`)
  else if (job.status === 'done') {
    setScanStatus(scan.scanId, `Optimized - ${job.note ?? 'artifacts ready'}`)
    // Re-load to swap in the optimized artifact (preview → quantized/draco)
    if (loadedScans.get(scan.scanId)?.loaded) {
      void enqueueScanLoad(scan, scene!).catch(() => { /* status chip shows the error */ })
    }
  }
}

// ─── Stitching tools ─────────────────────────────────────────────────────────

/** Hand the stitching tools what this file owns. Read when used, so a Place switch needs no re-wiring. */
function initStitchTools(): void {
  const controls = transformControls
  if (!controls) return
  stitch = createStitchTools({
    gizmo: {
      get object() { return controls.object },
      get mode() { return controls.mode },
      attach: (object) => controls.attach(object),
      detach: () => controls.detach(),
      setRotationSnap: (radians) => controls.setRotationSnap(radians),
      addEventListener: (type, listener) => controls.addEventListener(type, (event) => listener(event as unknown as { value?: boolean })),
    },
    scene: () => scene,
    world: () => world,
    loadedScan: (scanId) => loadedScans.get(scanId),
    loadedScanIds: () => [...loadedScans.keys()],
    scanIdOf: (object) => scanForObject(object)?.manifest.scanId ?? null,
    applyMatrix,
    save: (key, edit) => editSaves.save(key, edit),
    drop: (key) => {
      editSaves.drop(key)
      if (editSaves.pendingCount > 0 || editSaves.inFlight) return
      editSaveState = 'saved'
      showEditSaveState('idle')
    },
    postPlacement: postEditPatch,
    revert: postPatchRevert,
    changed: () => {
      updateTransformReadout()
      updateWorldHud()
      // Cancel, Discard and a step of Line up send the gizmo no event.
      if (homeOn && !isTransformDragging) drawHomes()
    },
    styled: () => frameReference.apply(),
    matchWith: () => (doing?.kind === 'lineup' ? doing.neighbour : undefined),
    accepted: (name) => finishLineUp(name),
  })
  // "Match to neighbour" (G22): the server's match of the selected scan to the loaded scan it overlaps (./neighbour-match.ts).
  stitch.setNeighbourMatch(createServerNeighbourMatch({
    world: () => world,
    loadedScan: (scanId) => {
      const loaded = loadedScans.get(scanId)
      return loaded && { ...loaded, visible: scanId === selectedScanId || canMatchTo(scanId) }
    },
    loadedScanIds: () => doing?.visitReference ? [doing.visitReference] : [...loadedScans.keys()],
    post: (path, body) => fetch(withAccessToken(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    // A scan as the Scans tab lists it (scanListTitle, with what tells its own name from its room's): a name of its own is
    // quoted. A scan listed by its time is "the scan from today at 2:16".
    scanName: (scan) => {
      const now = Date.now()
      const at = Date.parse(scan.capturedAt ?? '')
      return scanInSentence(scanListTitle(scan, now, scanNameAbout(scan)), Number.isFinite(at) ? scanWhen(at, now) : null)
    },
  }))
}

// ─── A splat solved on this Mac (./mac-splat-panel.ts) ────────────────────────

/**
 * Draws the Mac's splat of a scan under the scan's root, in the capture's session frame, where its mesh, camera path
 * and frames are. A root replaced by a later load takes it along (refreshSplatLayerPanel).
 */
function attachMacSplat(scanId: string): void {
  const loaded = macSplats.get(scanId)
  const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
  if (!loaded || !scan || !scene) return
  const root = ensureScanRootInWorld(scan, 'splat')
  if (root && loaded.mesh.parent !== root) {
    attachSparkRenderer(renderer, scene)
    root.add(loaded.mesh)
  }
}

async function showMacSplat(scanId: string, view: ArrayBuffer): Promise<void> {
  if (macSplats.has(scanId)) {
    attachMacSplat(scanId)
    return
  }
  if (!world?.scans.some((scan) => scan.scanId === scanId)) return
  let load = macSplatLoads.get(scanId)
  if (!load) {
    const gen = worldGen
    const mine: Promise<void> = loadSplat({ kind: 'file', fileBytes: view.slice(0), fileName: 'mac-solve.spz' })
      .then((loaded) => {
        // Removed, or a Place switch, while it loaded.
        if (gen !== worldGen || macSplatLoads.get(scanId) !== mine) return disposeSplat(loaded)
        // The SPZ holds the capture's session frame turned half a turn about Y (SplatGeometry.spzFromARKit).
        loaded.mesh.rotation.y = Math.PI
        macSplats.set(scanId, loaded)
        attachMacSplat(scanId)
      })
      .finally(() => {
        if (macSplatLoads.get(scanId) === mine) macSplatLoads.delete(scanId)
      })
    load = mine
    macSplatLoads.set(scanId, load)
  }
  await load
}

function removeMacSplat(scanId: string): void {
  macSplatLoads.delete(scanId)
  const loaded = macSplats.get(scanId)
  if (loaded) disposeSplat(loaded)
  macSplats.delete(scanId)
}

/** Mounts "On this Mac" in the Splat tools, in the macOS desktop app. */
function mountMacSplatPanel(): void {
  const core = tauriCore()
  if (!core || !isMacDesktopShell()) return
  macSplatPanel = createMacSplatPanel(document, {
    currentScan: () => {
      const scan = selectedScanId ? world?.scans.find((candidate) => candidate.scanId === selectedScanId) : undefined
      if (!scan || !world) return null
      return {
        scanId: scan.scanId,
        sessionId: scan.sessionId,
        name: scanShownName(scan),
        framesPath: `/worlds/${encodeURIComponent(world.shareSlug)}/frames/${encodeURIComponent(scan.scanId)}`,
        ...(scan.scaleKind ? { scaleKind: scan.scaleKind } : {}),
        // With sign-in off, the editor's token lets the send in when it is the owner's token of the scan's own world.
        ...(scan.filename ? { layer: { scanFile: scan.filename } } : {}),
      }
    },
    serverFetch: (path, signal) => fetch(withAccessToken(path), { signal }),
    sendSplat: (upload, ply) => sendDeviceSplat({ upload, ply, url: withAccessToken, failed: failureText }),
    showSplat: showMacSplat,
    setSplatVisible: (scanId, visible) => {
      const loaded = macSplats.get(scanId)
      if (loaded) loaded.mesh.visible = visible
    },
    removeSplat: removeMacSplat,
  }, core)
}

// ─── A splat made on this phone ──────────────────────────────────────────────

/** The splat the iOS app made, alone: no world, grid or server, with a bar to go back or share it (./solved-splat.ts). */
async function showSolvedSplat(id: string): Promise<void> {
  document.body.classList.add('solved-splat')
  const status = document.getElementById('solved-splat-status')!
  const share = document.getElementById('solved-splat-share') as HTMLButtonElement
  document.getElementById('solved-splat-bar')!.hidden = false
  initWorldScene()
  // The editor's grid and axes sit at the AR session's origin, which is where the phone started, not the floor.
  if (groundGrid) groundGrid.visible = false
  const axes = scene!.getObjectByName('World axes')
  if (axes) axes.visible = false
  onResize()
  showLoading(true, 'Loading splat…')
  try {
    const plugin = scanARPlugin()
    const splat = await findSolvedSplat(plugin, id)
    const loaded = await loadSplat({ kind: 'file', ...(await readSolvedSplat(splat)) })
    attachSparkRenderer(renderer, scene!)
    scene!.add(loaded.mesh)
    loadedSplats.set(loaded.id, loaded)
    const view = solvedSplatCamera(splat)
    camera.position.set(...view.position)
    controls.target.set(...view.target)
    controls.update()
    status.textContent = solvedSplatSummary(splat)
    if (plugin?.shareSplat) {
      share.hidden = false
      share.addEventListener('click', () => {
        plugin.shareSplat?.({ id }).catch((error: unknown) => {
          status.textContent = errorMessage(error)
        })
      })
    }
    void offerSolvedSplatSend(splat, status)
  } catch (error) {
    console.error('[viewer] solved splat:', error)
    status.textContent = `Could not show the splat: ${errorMessage(error)}`
  } finally {
    showLoading(false)
  }
}

/**
 * Send to server, for the phone's splat: to a scan the person picks from the server's list, as that scan's splat layer
 * (./device-splat-send.ts). Made from a capture of its own, so the server places it upright at the scan's origin.
 * Offered only where it can work: signed in to a server with sign-in on (./solved-splat.ts solvedSplatSendAccess), which
 * lists a scan. Signed out there, the page says to sign in; with sign-in off, nothing is offered.
 */
async function offerSolvedSplatSend(splat: NativeSplat, status: HTMLElement): Promise<void> {
  const select = document.getElementById('solved-splat-scan') as HTMLSelectElement | null
  const send = document.getElementById('solved-splat-send') as HTMLButtonElement | null
  if (!select || !send) return
  const access = await solvedSplatSendAccess(apiUrl('/authenticate/whoami'), fetch, { credentials: apiCredentials() })
  if (access === 'sign-in-first') status.textContent = `${solvedSplatSummary(splat)}. ${SIGN_IN_TO_SEND_TEXT}`
  if (access !== 'signed-in') return
  const scans = await solvedSplatTargets(apiUrl('/scans'), fetch, { credentials: apiCredentials() })
  if (scans.length === 0) return
  select.replaceChildren(...scans.map((file) => new Option(file.replace(/\.glb$/, ''), file)))
  select.hidden = false
  send.hidden = false
  send.addEventListener('click', async () => {
    if (send.disabled) return
    send.disabled = true
    status.textContent = SENDING_SPLAT_TEXT
    try {
      const outcome = await sendDeviceSplat({
        upload: { scanFile: select.value, trained: 'own-session', background: splat.backgroundSplatCount },
        ply: await readSolvedSplatPly(splat),
        url: apiUrl,
        failed: failureText,
        fetcher: (input, init) => fetch(input, { ...init, credentials: apiCredentials() }),
      })
      status.textContent = outcome.text
    } catch (error) {
      status.textContent = `Could not send the splat: ${errorMessage(error)}`
    } finally {
      send.disabled = false
    }
  })
}

// ─── Photos: the keyframes a scan was captured from, and the tags on them (wave 25) ─────────────────────

const VIEWER_FOV_DEG = 60

/** The objects of a loaded scan as the photos show them: each object node, its resolved label and category fact. */
function photoObjects(scanId: string): PhotoObject[] {
  const loaded = loadedScans.get(scanId)
  if (!loaded?.loaded) return []
  const objects: PhotoObject[] = []
  for (const node of objectNodesOf(loaded.root)) {
    if (objectHidden(node)) continue
    const label = typeof node.userData['label'] === 'string' ? node.userData['label'].trim() : ''
    if (!label) continue
    const { facts, sources } = nodeFacts(node)
    const category = typeof facts.category === 'string' && facts.category ? facts.category : null
    const data = editor.getInspectorData(node)
    objects.push({
      node, id: stableObjectId(node), label, category, categorySource: category ? sources.category ?? null : null,
      unsure: viewThingUnsure({ confidence: data.confidence, named: data.labelSource === 'user', byHand: data.origin === 'user' }),
    })
  }
  return objects
}

const photoInventory = createPhotoInventory({
  scans: () => [...inventoryFrames].flatMap(([scanId, frames]) => {
    const loaded = loadedScans.get(scanId)
    if (!loaded?.loaded || !scanRendered(loaded)) return []
    // The name a tag's "in ..." says it was seen in: the one the scan goes by, not a session's id it is stored under.
    return [{ scanId, sessionId: loaded.manifest.sessionId, name: shownScanName(loaded.manifest, scanNameAbout(loaded.manifest)), room: roomNameOf(loaded.manifest), root: loaded.root, frames }]
  }),
  listedScans: () => (homePicked === null ? null : new Set((world?.scans ?? []).map((scan) => scan.scanId).filter(inRoomHere))),
  listShown: photosTabOpen,
  objects: photoObjects,
  photoUrl: (rgbUrl, signal) => pictureUrl(rgbUrl, accessToken, signal),
  canEdit,
  pickedId: () => (pickedPage() === 'thing' && selectedTransformTarget ? stableObjectId(selectedTransformTarget) : null),
  chosen: () => {
    // The phone sheet is "open", not the transient desktop overlay handled by letGo.
    if (sheetLayout()) panels.setLeft('rail')
    else panels.letGo()
    dropPicked()
  },
  openThing: (node) => selectEditableObject(node),
  canReview: () => !accessToken && !scansRefused && Boolean(world?.shareSlug),
  async review(scanId, selected) {
    const loaded = loadedScans.get(scanId)
    const frames = inventoryFrames.get(scanId)
    const slug = world?.shareSlug
    if (!loaded?.loaded || !frames || !slug || accessToken || scansRefused || !canEdit()) return
    const gen = worldGen
    const revision = world?.patchRevision
    const current = () => gen === worldGen && canEdit() && !scansRefused && !accessToken &&
      world?.shareSlug === slug && world?.patchRevision === revision && loadedScans.get(scanId) === loaded &&
      scanRendered(loaded) && inventoryFrames.get(scanId) === frames
    const { reviewPhotos } = await import('./photo-review.ts')
    if (!current()) return
    reviewPhotos({
      scanId, slug, root: loaded.root, frames, selected, current,
      material: mesh => editor.captureMaterial(mesh),
      meshes: [...(loaded.layerNodes.get('mesh') ?? [])].filter(node => !hiddenByPatch(node)),
      objects: photoObjects(scanId),
      title: shownScanName(loaded.manifest, scanNameAbout(loaded.manifest)),
      stage: DESK_ON && floorHandles && transformControls ? ({ id, node }, position) => {
        if (!current() || doing || !node.parent || stitch?.isUnsaved(node) || stitch?.isUnsaved(loaded.root) ||
          !photoObjects(scanId).some(item => item.id === id && item.node === node)) {
          throw Error('Finish any open move and reopen this photo before staging a correction.')
        }
        selectEditableObject(node)
        if (pickedThing()?.node !== node) throw Error('Select this tag in the editor to move it.')
        startMove()
        if (!doing || selectedTransformTarget !== node) throw Error('Open this tag in the editor to move it.')
        node.position.copy(node.parent.worldToLocal(position))
        node.updateMatrixWorld(true)
        transformControls?.dispatchEvent({ type: 'objectChange' })
      } : undefined,
    })
  },
  compare(scanId, frame, stage) {
    const loaded = loadedScans.get(scanId)
    const pinhole = framePinhole(frame)
    if (!loaded || !pinhole) return
    comparing = { stage, pinhole }
    setPlan(false, false)
    glide.stop()
    const view = frameViewpoint(frame, loaded.root)
    camera.position.copy(view.position)
    camera.up.set(0, 1, 0).applyQuaternion(view.quaternion)
    controls.target.copy(view.target)
    controls.update()
    onResize()
  },
  viewFrom(scanId, frame) {
    const loaded = loadedScans.get(scanId)
    if (!loaded) return
    const view = frameViewpoint(frame, loaded.root)
    const pinhole = framePinhole(frame)
    setPlan(false, false)
    glide.stop()
    camera.position.copy(view.position)
    // The photo's own roll: the orbit controls aim the camera with lookAt about camera.up, so up is the photo's up
    // until the next drag, which levels the horizon again (levelCamera).
    camera.up.set(0, 1, 0).applyQuaternion(view.quaternion)
    camera.quaternion.copy(view.quaternion)
    // The photo's own vertical field of view, so its frustum's far plane fills the view from top to bottom.
    if (pinhole) camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(pinhole.height / 2 / pinhole.fy))
    camera.updateProjectionMatrix()
    controls.target.copy(view.target)
    controls.update()
    renderer.domElement.addEventListener('pointerdown', leavePhotoView, { once: true })
  },
  frameShown(scanId, frameId) {
    for (const [id, layers] of scanFrameLayers) layers.select(id === scanId ? frameId : null)
    leavePhotoView()
    if (frameId && picked !== 'thing') picked = null
    drawPicked()
  },
  pointAt(scanId, frame, u, v) {
    const loaded = loadedScans.get(scanId)
    if (!loaded?.loaded) return { problem: 'This scan is not loaded, so there is nothing to place a tag on.' }
    const ray = frameRay(frame, u, v)
    if (!ray) return { problem: 'This photo has no camera pose, so where it points is not known.' }
    const layers = scanFrameLayers.get(scanId)
    const gizmo = transformControls?.getHelper() ?? null
    const hit = scanMeshAlong(loaded.root, ray, [...(gizmo ? [gizmo] : []), ...(layers ? [layers.frustums, layers.photos] : [])])
    if (!hit) {
      return {
        problem: `Nothing of this scan's mesh is within ${PHOTO_TAG_MAX_M} m of the camera there, so no tag was placed. ` +
          'Click on a surface the scan has.',
      }
    }
    return { position: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, distanceM: hit.distanceM }
  },
  addTag: (scanId, position, where) => addUserObject(scanId, position, 'editor-photo', where),
}, {
  list: document.getElementById('photos-list')!,
  scroller: document.getElementById('sidebar-body'),
  summary: document.getElementById('photos-summary')!,
  filter: document.getElementById('photos-filter') as HTMLInputElement,
  viewer: document.getElementById('photo-viewer')!,
})

/** The photo the 3D view is lined up with, while one is faded into the other. */
interface Comparing { stage: HTMLElement; pinhole: NonNullable<ReturnType<typeof framePinhole>> }
let comparing: Comparing | null = null

/** The lens of the photo on the page: its own field of view at its size there, about its own middle. */
function aimAsPhoto(width: number, height: number, { stage, pinhole }: Comparing): void {
  const box = stage.getBoundingClientRect()
  const view = renderer.domElement.getBoundingClientRect()
  if (box.height <= 0) return
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan((pinhole.height / 2 / pinhole.fy) * (height / box.height)))
  camera.setViewOffset(
    width, height,
    width / 2 - (box.left - view.left + box.width * (pinhole.cx / pinhole.width)),
    height / 2 - (box.top - view.top + box.height * (pinhole.cy / pinhole.height)),
    width, height,
  )
}

/** Ends a look out of a photo: the view's own lens and upright. */
function leavePhotoView(): void {
  levelCamera()
  const own = planOn ? PLAN_FOV_DEG : VIEWER_FOV_DEG
  if (!comparing && camera.fov === own) return
  comparing = null
  camera.fov = own
  onResize()
}

/** Back to the orbit controls' own up (+Y), after looking out of a photo with its roll. */
function levelCamera(): void {
  if (camera.up.x === 0 && camera.up.y === 1 && camera.up.z === 0) return
  camera.up.set(0, 1, 0)
  controls.update()
}

/** Whether the Photos tab is the open one. */
function photosTabOpen(): boolean {
  return document.getElementById('tab-photos')?.classList.contains('active') === true
}

/** The Photos list follows the selected scan; drawn again only while its tab is open (a long list is not free). */
function renderPhotosIfShown(): void {
  if (photosTabOpen()) photoInventory.render()
}

/** The photo whose frustum's far plane is nearest under the pointer, and how far along the ray it is; null for none. */
function photoHitAt(ndx: number, ndy: number): { scanId: string; frameId: string; distance: number } | null {
  if (scanFrameLayers.size === 0) return null
  const raycaster = new THREE.Raycaster()
  aimRay(raycaster, ndx, ndy, camera)
  let best: { scanId: string; frameId: string; distance: number } | null = null
  for (const [scanId, layers] of scanFrameLayers) {
    const hit = layers.pick(raycaster)
    if (hit && (!best || hit.distance < best.distance)) best = { scanId, frameId: hit.frame.frameId, distance: hit.distance }
  }
  return best
}

// ─── The phone's 3D view of a room (wave 29's 0012, ./room-view.ts) ──────────

/**
 * On a phone opened on a place's scan, not to line it up, the editor's chrome gives way to the room view: the room's
 * scans only, four tools, Show, Measure, Plan and a thing's sheet. Everything it draws and saves goes through the
 * editor's own functions below. Off everywhere else, so each hook in this file is a line that does nothing.
 */
let lineUpView: LineUpView | null = null
/**
 * The line-up page's frame, read once the scans are drawn: where the scan was, its tiles then, the lined-up rooms (which
 * don't move), the plan's corner and extent, and a match shown and not yet accepted.
 */
let lineUpStart: { root: THREE.Object3D, matrix: number[], tiles: RoomTiles, others: PlanRoomInput[], origin: { x: number, z: number }, bounds: { minX: number, minY: number, maxX: number, maxY: number } } | null = null
let lineUpShown: { before: number[], neighbourScanId: string } | null = null
/** Home in 3D: the rooms Show switched off, the room that is picked (in the editor too) and the rooms' name plates. */
const homeHidden = new Set<string>()
let homePicked: string | null = null
/** `at` is where a plate is now, or null while its room is not drawn. */
let homeLabels: Array<{ id: string, name: string, el: HTMLButtonElement, at: () => THREE.Vector3 | null }> = []
/** A picked room keeps its dots at full strength; the others' drop to this. */
const HOME_DIM_OPACITY = 0.6
let roomView: RoomView | null = null
/** The room the view is of: the area of the scan it was opened on, once the world says which. */
let roomArea: { areaId: string | null, name: string } | null = null
const roomScanIds = new Set<string>()
/** One scan of the room shown alone (Show > Scans), or null for all of them. */
let roomOneScan: string | null = null
let roomTiles: RoomTiles | null = null
let roomTileGroup: THREE.Group | null = null
const roomLayers: Record<ShowLayer, boolean> = {
  things: true, names: true, floorTiles: true, path: false, photos: false, surfaces: false, lidar: false, floorGrid: false, map: false, marks: false,
}
/** The label Add a thing asks for, while placing: addUserObject asks this instead of its own form. */
let roomPlaceLabel: (() => Promise<string | null>) | null = null
/** The name the last placing saved, for its toast. */
let roomPlacedName: string | null = null
/** The thing being moved: the one whose box the view draws, so the person sees what the arrows move. */
let roomMoving: THREE.Object3D | null = null

function drawMoving(thing: THREE.Object3D | null): void {
  if (roomMoving) drawThing(roomMoving, false)
  roomMoving = thing
  if (thing) drawThing(thing, true)
}
const roomPhotoUrls: string[] = []
/** The placing plate's photo, as the A22b2 plate draws it. */
const PLATE_PHOTO_PX = 56

function roomServerName(): string {
  return serverName(apiBase() || location.origin)
}

/** The room the requested scan is in, by the place's areas. */
function findRoomArea(): { areaId: string | null, name: string } | null {
  // Home in 3D is of the whole place: the view's name is the place's.
  if (HOME_VIEW_ON) return currentProject ? { areaId: null, name: currentProject.name } : null
  const scanId = query.get('scan')
  const scan = world?.scans.find((candidate) => candidate.scanId === scanId)
  if (!scan) return null
  const areaId = scan.areaId ?? null
  const area = areaId ? currentProject?.areas?.find((candidate) => candidate.areaId === areaId) : undefined
  return { areaId, name: area?.name || scanShownName(scan) }
}

/** Draws the room's scans and no others: the others are switched off as the Scans list's checkbox does. */
function scopeToRoom(): void {
  roomScanIds.clear()
  const scanId = query.get('scan')
  // Home in 3D draws the scans of the rooms Show leaves on (A24).
  const homeScans = HOME_VIEW_ON ? new Set(viewRooms().flatMap((entry) => entry.scanIds)) : null
  for (const scan of world?.scans ?? []) {
    const inRoom = homeScans
      ? homeScans.has(scan.scanId)
      : roomArea?.areaId ? scan.areaId === roomArea.areaId : scan.scanId === scanId
    if (inRoom) roomScanIds.add(scan.scanId)
  }
  for (const [id, loaded] of loadedScans) {
    loaded.visible = roomScanIds.has(id) && (roomOneScan === null || roomOneScan === id)
    loaded.root.visible = scanRendered(loaded)
  }
  applyLayerVisibility()
}

/** The room's points in the scene's frame, as x, y, z triples: at most about 200,000 of them. */
function roomPoints(): Float32Array {
  return pointsOf(roomScanIds)
}

/** These scans' points in the scene's frame, as x, y, z triples: at most about 200,000 of them. */
function pointsOf(scanIds: Iterable<string>): Float32Array {
  const clouds: THREE.Points[] = []
  for (const id of scanIds) {
    const loaded = loadedScans.get(id)
    if (loaded?.loaded && loaded.visible) clouds.push(...loaded.points)
  }
  const total = clouds.reduce((sum, cloud) => sum + (cloud.geometry.getAttribute('position')?.count ?? 0), 0)
  const step = Math.max(1, Math.ceil(total / 200_000))
  const out: number[] = []
  const point = new THREE.Vector3()
  for (const cloud of clouds) {
    const position = cloud.geometry.getAttribute('position')
    if (!position) continue
    cloud.updateWorldMatrix(true, false)
    for (let i = 0; i < position.count; i += step) {
      point.fromBufferAttribute(position, i).applyMatrix4(cloud.matrixWorld)
      out.push(point.x, point.y, point.z)
    }
  }
  return new Float32Array(out)
}

/** Frames the room on the 2nd to 98th percentile of its points, from the angle fitCamera uses. */
function frameRoom(): void {
  const box = percentileBox(roomPoints())
  if (!box || !camera || !controls) {
    const newest = [...roomScanIds].map((id) => loadedScans.get(id)).find((loaded) => loaded?.loaded)
    if (newest) fitCamera(newest.root)
    return
  }
  // Aimed a quarter of the way up the room, so its floor fills the middle of the screen.
  const center = new THREE.Vector3((box.min[0] + box.max[0]) / 2, box.min[1] + (box.max[1] - box.min[1]) * 0.25, (box.min[2] + box.max[2]) / 2)
  const radius = Math.max(Math.hypot(box.max[0] - box.min[0], box.max[2] - box.min[2]) / 2, 0.5)
  // A phone is narrow: the room is fitted to the narrower of the two angles the camera sees.
  const { clientWidth: width, clientHeight: height } = renderer.domElement
  roomCover = roomView?.cover() ?? null
  aimLens(width, height)
  const free = roomCover ? Math.max(0.3, 1 - (roomCover.top + roomCover.bottom) / Math.max(1, height)) : 1
  const half = Math.tan(camera.fov * Math.PI / 360)
  const vFov = 2 * Math.atan(half * free)
  const hFov = 2 * Math.atan(half * camera.aspect)
  const distance = radius / Math.sin(Math.min(vFov, hFov) / 2)
  // From a corner of the room, looking down at about 55 degrees, as A19 draws it.
  const down = THREE.MathUtils.degToRad(55)
  const across = distance * Math.cos(down) * Math.SQRT1_2
  camera.position.set(center.x + across, center.y + distance * Math.sin(down), center.z + across)
  controls.target.copy(center)
  controls.update()
}

/** North, or the way the newest scan's walk started while nothing says where north is (A19). */
function roomHeading(): ViewHeading {
  const newest = newestRoomScan()
  const start = newest ? new THREE.Vector3(0, 0, -1).transformDirection(newest.root.matrixWorld) : null
  return viewHeading(world?.localFrame?.axes?.z, newest?.manifest.placementSource, start)
}

/** Turns the view so north (or the walk's start) is up, keeping the distance and the height. */
function turnRoomUp(): void {
  if (!camera || !controls) return
  const offset = camera.position.clone().sub(controls.target)
  const across = Math.hypot(offset.x, offset.z)
  const heading = roomHeading()
  camera.position.set(controls.target.x - heading.x * across, controls.target.y + offset.y, controls.target.z - heading.z * across)
  controls.update()
}

/** The room's tiles from its points, drawn faint at floor height for Floor tiles. */
function drawRoomTiles(): void {
  roomTileGroup?.removeFromParent()
  roomTileGroup = null
  roomTiles = tilesFromPoints(roomPoints())
  if (!roomTiles || !scene) return
  roomTileGroup = tileGroup(roomTiles)
  roomTileGroup.visible = roomLayers.floorTiles
  scene.add(roomTileGroup)
}

function tileGroup(tiles: RoomTiles): THREE.Group {
  const group = new THREE.Group()
  group.name = 'room-view-tiles'
  const size = FOOTPRINT_TILE_M * 0.92
  const geometry = new THREE.PlaneGeometry(size, size)
  geometry.rotateX(-Math.PI / 2)
  for (const state of ['seen', 'little'] as const) {
    const cells = tiles.tiles.map((tile, index) => (tile === state ? index : -1)).filter((index) => index >= 0)
    if (cells.length === 0) continue
    const material = new THREE.MeshBasicMaterial({ color: DESK_ON ? 0x9fb2d0 : 0xc5e8dc, transparent: true, opacity: state === 'seen' ? 0.14 : 0.06, depthWrite: false, side: THREE.DoubleSide })
    const mesh = new THREE.InstancedMesh(geometry, material, cells.length)
    const matrix = new THREE.Matrix4()
    cells.forEach((index, i) => {
      const col = index % tiles.cols
      const row = Math.floor(index / tiles.cols)
      matrix.makeTranslation(tiles.originX + (col + 0.5) * FOOTPRINT_TILE_M, tiles.floorY + 0.004, tiles.originZ + (row + 0.5) * FOOTPRINT_TILE_M)
      mesh.setMatrixAt(i, matrix)
    })
    // Never a pick or a measure point: the tiles are drawn over the floor, not part of the scan.
    mesh.raycast = () => {}
    mesh.userData['overView'] = true
    group.add(mesh)
  }
  return group
}

/** The room's things as the view names them: the five biggest by name, the rest as dots, "Toy?" when unsure. */
function decorateRoomChips(): void {
  marksStale = false
  const groups = new Map<string, Array<{ id: string, size: number, confidence?: number, label: Label3D, unsure: boolean, copy: boolean }>>()
  // In the editor a room's five names are of the scans whose things it marks (roomMarksOn), so two walks of a room with
  // neither lined up share them. A scan that lies beside its room has its own five names. So does each scan in No room
  // set but those it stands on (roomStandsOn). thingMarked marks those of the room the view is in.
  const standsOn = DESK_ON
    ? new Map(viewRooms().flatMap(({ room, scanIds }) =>
      (room.id === NO_ROOM_ID ? roomStandsOn(scanIds) : roomMarksOn(scanIds)).map((scanId) => [scanId, room.id] as const)))
    : null
  if (standsOn) markRoomScans(homePicked, viewRooms())
  for (const label of labels) {
    const target = markedThing(label)
    if (!target || (!DESK_ON && label.scanId && !roomScanIds.has(label.scanId))) continue
    const data = editor.getInspectorData(target)
    // The thing's own box, as the phone's view has it: in the editor its LOD also holds stand-in models of a size of their own.
    const box = scanGeometryBounds(target)
    const size = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length()
    const named = data.labelSource === 'user'
    const unsure = viewThingUnsure({ confidence: data.confidence, named, byHand: data.origin === 'user' })
    const fresh = label.el.dataset['roomThing'] === undefined
    // The five biggest are named: of the phone's room, or of each room in the editor.
    const group = standsOn && label.scanId ? standsOn.get(label.scanId) ?? `scan:${label.scanId}` : ''
    if (!groups.has(group)) groups.set(group, [])
    const copy = DESK_ON && label.scanId !== undefined && otherWalksCopy(label.scanId, target)
    groups.get(group)!.push({ id: label.el.dataset['roomThing'] ?? (label.el.dataset['roomThing'] = String(markCount++)), size, confidence: data.confidence, label, unsure, copy })
    // A finger's tap goes through the canvas (openRoomMarkAt). This is a screen reader's.
    if (fresh) label.el.addEventListener('click', () => openRoomThing(label))
  }
  // In the editor a thing taken out, or one Find a thing leaves out, gives its name to the next biggest.
  const shown = (label: Label3D): boolean =>
    !DESK_ON || (!(label.object && hiddenByPatch(label.object)) && matchesFind(label))
  // A thing two walks of a room saw counts once: its older copies take no name (deskOtherCopies).
  for (const things of groups.values()) {
    const named = namedThingIds(things.filter((thing) => !thing.copy && shown(thing.label)))
    things.sort((a, b) => b.size - a.size || (b.confidence ?? 1) - (a.confidence ?? 1))
    for (const [rank, thing] of things.entries()) {
      thing.label.room = { key: thing.id, rank, named: named.has(thing.id) }
      // The thing's name: the editor's chip text also carries the AI's confidence, which the view's chips leave out.
      const target = thing.label.target ?? thing.label.object!
      const words = chipWords(thingTitle(String(editor.getInspectorData(target).label || thing.label.text)), thing.unsure)
      if (thing.label.el.textContent !== words) thing.label.el.textContent = words
      thing.label.el.classList.toggle('label3d-room-unsure', thing.unsure)
      thing.label.el.classList.toggle('is-mark', DESK_ON)
      if (DESK_ON) thing.label.el.style.setProperty('--kind', kindCss(String(target.userData['tag'] ?? target.userData['label'] ?? '')))
    }
  }
}

// ─── The editor's marks (wave 30's 0003) ─────────────────────────────────────

/** The marks' ids, one a thing. */
let markCount = 0
/** A chip was added or renamed since the marks were last named and ranked. */
let marksStale = false
/** The scans of the room the editor is in whose things are marked (`roomMarksOn`). */
const deskRoomScans = new Set<string>()
/** The copies of things that older walks of a room with none lined up saw too, as `scanId:targetId` (otherWalksCopies). */
let deskOtherCopies = new Set<string>()
/** The mouse over the 3D view, in its px, while no button is down. Null when it is elsewhere, and for a finger. */
let deskMouse: { x: number, y: number } | null = null
/** The picked thing whose shape is drawn while the others' aren't. */
let shapeOf: THREE.Object3D | null = null
/** What was picked when drawPickedShape last looked: a thing, or a scan or panoptic marker that has no shape to keep. */
let shapeAsked: THREE.Object3D | null = null

/**
 * Whether the editor marks a thing: the picked one, what Find a thing asks for and the things of the room the view is
 * in. The whole place shows its rooms' names alone, unless it has no rooms to name.
 */
function thingMarked(target: THREE.Object3D): boolean {
  if (target === selectedTransformTarget || target === sightingSource?.node || !objectFilter.isEmpty || shapesChosen === true) return true
  if (homePicked === null) return homeLabels.length === 0
  const scanId = scanForObject(target)?.manifest.scanId
  return scanId !== undefined && deskRoomScans.has(scanId) && !otherWalksCopy(scanId, target)
}

/** Whether a thing is an older walk's copy of one a newer walk of its room saw too, which draws no mark. */
function otherWalksCopy(scanId: string, target: THREE.Object3D): boolean {
  return deskOtherCopies.size > 0 && deskOtherCopies.has(`${scanId}:${stableObjectId(target)}`)
}

/**
 * The thing a chip marks: the object it names. On the phone that is whatever node a chip is on. In the editor it is a
 * placed object's marker too (./panoptic-layer.ts), which has no edit target, so its chip is a mark like a thing's.
 */
function markedThing(label: Label3D): THREE.Object3D | undefined {
  return label.target ?? (!DESK_ON || label.object?.userData['panopticTier'] !== undefined ? label.object : undefined)
}

function roomOfThing(target: THREE.Object3D): string | null {
  const scan = scanForObject(target)?.manifest
  return scan ? homeRoomOf(scan, new Set(homeRooms().map((room) => room.id))) : null
}

/** Whether a thing's box or stand-in model is drawn: with Shapes of things on and for the one that is picked. */
function shapeDrawn(target: THREE.Object3D): boolean {
  return DESK_ON && (globalLayerVisible.detections || target === shapeOf)
}

/**
 * Draws a thing's shape or keeps it for picking only: its labelled node, which holds the wires the exporter hung on it,
 * and the LOD with its box and models.
 */
function drawShapeOf(label: Label3D): void {
  const drawn = shapeDrawn(label.target!)
  for (const node of new Set([label.object, label.target])) if (node) drawThing(node, drawn)
}

/** The picked thing's shape is drawn. Only a thing's: anything else that can be picked is drawn as it always was. */
function drawPickedShape(): void {
  if (selectedTransformTarget === shapeAsked) return
  shapeAsked = selectedTransformTarget
  const before = shapeOf
  const picked = shapeAsked && labels.some((label) => label.target === shapeAsked) ? shapeAsked : null
  shapeOf = picked
  for (const label of labels) if (label.target && (label.target === before || label.target === picked)) drawShapeOf(label)
}

/** Turns the view to a box, from the side it is looked at now, so the turn is the shortest one. */
function lookAt(box: Box): void {
  framed = box
  framedCover = panels.cover()
  onResize()
  if (planOn) {
    glide.to(fitPose(underCut(box), freeLens(), PLAN_UP, FROM_ABOVE_DEG))
    return
  }
  const heading = { x: controls.target.x - camera.position.x, z: controls.target.z - camera.position.z }
  glide.to(fitPose(box, freeLens(), heading.x || heading.z ? heading : undefined))
}

/** Turns the view to one thing, as near as a person stands to it, from the side it is looked at now. */
function faceThing(obj: THREE.Object3D): void {
  glide.stop()
  framed = null
  const middle = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3())
  if (planOn) {
    slideTo(middle)
    return
  }
  controls.target.copy(middle)
  camera.position.copy(controls.target).add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-ITEM_FOCUS_DISTANCE_M))
  controls.update()
}

/** A thing as the view's sheet reads it. */
function viewThingOf(obj: THREE.Object3D): ViewThing {
  const data = editor.getInspectorData(obj)
  const loaded = scanForObject(obj)
  const box = new THREE.Box3().setFromObject(obj)
  const size = box.isEmpty() ? null : box.getSize(new THREE.Vector3())
  const scale = loaded ? classifyPointScale({ reconstruction: false, scan: loaded.manifest, rootScale: loaded.root.getWorldScale(new THREE.Vector3()) }) : 'unrecorded'
  return {
    id: stableObjectId(obj),
    name: thingTitle(String(data.label || data.name || obj.name || 'Thing')),
    label: data.aiLabel || data.label || data.name || '',
    ...(data.description ? { description: data.description } : {}),
    ...(data.confidence === undefined ? {} : { confidence: data.confidence }),
    named: data.labelSource === 'user',
    byHand: data.origin === 'user',
    ...(data.facts ? { facts: data.facts } : {}),
    ...(data.factSources ? { factSources: data.factSources } : {}),
    ...(size && obj.userData['dimensionsBasis'] !== 'marker' ? { boxWidth: Math.max(size.x, size.z) } : {}),
    metres: scale === 'metric' || scale === 'estimated-metric',
    capturedAt: loaded?.manifest.capturedAt ? Date.parse(loaded.manifest.capturedAt) || null : null,
    hidden: objectHidden(obj),
  }
}

/** Where what is known of a thing comes from: the server that named it, the scan and the photo, its place in the scan and its id. */
function thingDetails(obj: THREE.Object3D | null, thing: ViewThing): { named: string, found: string, position: string | null, id: string } {
  const loaded = obj ? scanForObject(obj) : null
  let position: string | null = null
  if (obj && loaded) {
    const local = loaded.root.worldToLocal(obj.getWorldPosition(new THREE.Vector3()))
    position = positionFromStart(local.x, -local.z)
  }
  const frame = obj?.userData['frameIndex'] ?? obj?.userData['keyframeIndex']
  return {
    named: namedOn(roomServerName()),
    found: foundIn(thing.capturedAt ?? null, Date.now(), typeof frame === 'number' ? frame : null),
    position,
    // The tag's own id: one the editor made up for a node without one leads with its scan's.
    id: thingId(thing.id.replace(/^[^:]*:/, '')),
  }
}

/** The scene object a view thing names, in a loaded scan of the room. */
function roomObjectOf(thing: ViewThing): THREE.Object3D | null {
  for (const id of roomScanIds) {
    const loaded = loadedScans.get(id)
    if (!loaded?.loaded) continue
    const found = findObjectByTargetId(loaded.root, thing.id)
    if (found && found !== loaded.root) return resolveEditTarget(found)
  }
  return editor.selectedObject && stableObjectId(editor.selectedObject) === thing.id ? editor.selectedObject : null
}

/** What Plan draws: the room's tiles, its things and, when built, the newest scan's floor plan walls. */
function roomPlanView(): PlanView | null {
  if (!roomTiles) drawRoomTiles()
  const tiles = roomTiles
  if (!tiles) return null
  const things = planThings(tiles, roomScanIds)
  return roomPlanOf(tiles, things)
}

/** The things of these scans as dots on a plan's tiles, named as the chips name them. */
function planThings(tiles: RoomTiles, scanIds: ReadonlySet<string>): FootprintThing[] {
  const things: FootprintThing[] = []
  for (const label of labels) {
    const target = label.target ?? label.object
    if (!target || (label.scanId && !scanIds.has(label.scanId)) || objectHidden(target)) continue
    const at = target.getWorldPosition(new THREE.Vector3())
    const box = new THREE.Box3().setFromObject(target)
    const data = editor.getInspectorData(target)
    const spot = onTiles(tiles, at.x, at.z)
    things.push({
      id: stableObjectId(target),
      // The thing's name, as the chips say it: the editor's chip text also carries the AI's confidence.
      name: thingTitle(String(data.label || label.text)),
      x: spot.x,
      y: spot.y,
      size: box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length(),
      ...(data.confidence === undefined ? {} : { confidence: data.confidence }),
      unsure: viewThingUnsure({ confidence: data.confidence, named: data.labelSource === 'user', byHand: data.origin === 'user' }),
    })
  }
  return things
}

/** The room's scans as its world lists them, newest first. */
function roomScans(): ScanManifest[] {
  return (world?.scans ?? []).filter((scan) => roomScanIds.has(scan.scanId))
    .sort((a, b) => (Date.parse(b.capturedAt ?? '') || 0) - (Date.parse(a.capturedAt ?? '') || 0))
}

/** The room's photo, where a room with no true size has no plan: its newest scan's first picture, read once (0014). */
let roomPhotoRead: { scanId: string, url: Promise<string | null> } | null = null
function roomPhoto(scans: readonly ScanManifest[]): Promise<string | null> {
  const newest = scans[0]
  if (!newest?.frameSetUrl) return Promise.resolve(null)
  if (roomPhotoRead?.scanId === newest.scanId) return roomPhotoRead.url
  const read = async (): Promise<string | null> => {
    const answer = await fetch(withAccessToken(`${newest.frameSetUrl}?limit=1`))
    const first = answer.ok ? (await answer.json() as { frames?: FrameObservation[] }).frames?.[0] : undefined
    const url = first ? await fetchPicture(withAccessToken(first.rgbUrl)) : null
    if (url) roomPhotoUrls.push(url)
    return url
  }
  const url = read().catch(() => null).then((found) => {
    // A picture that couldn't be read is asked for again the next time Plan opens.
    if (found === null) roomPhotoRead = null
    return found
  })
  roomPhotoRead = { scanId: newest.scanId, url }
  return roomPhotoRead.url
}

function roomPlanOf(tiles: RoomTiles, things: FootprintThing[]): PlanView {
  const newest = newestRoomScan()
  const plan = newest ? floorPlanFiles.get(newest.manifest.scanId)?.plan ?? null : null
  const walls: Array<[number, number, number, number]> = []
  const lengths: number[] = []
  if (newest && plan && plan.frame === 'scan' && plan.units !== 'cloud') {
    const floorY = plan.floorY ?? 0
    for (const [a, b] of plan.walls) {
      const p = newest.root.localToWorld(new THREE.Vector3(a.u, floorY, -a.v))
      const q = newest.root.localToWorld(new THREE.Vector3(b.u, floorY, -b.v))
      const pa = onTiles(tiles, p.x, p.z)
      const pb = onTiles(tiles, q.x, q.z)
      walls.push([pa.x, pa.y, pb.x, pb.y])
      lengths.push(wallLength([p.x, p.z, q.x, q.z]))
    }
  }
  const modelBuilt = [...roomScanIds].some((id) => lingbotOverlays.get(id)?.manifest.status === 'ok')
  const heading = roomHeading()
  const needle = planNeedleDeg(heading)
  const floor = roomFloorOf(roomPoints(), measuredShape(newest ? [newest.manifest.scanId] : []))
  const square = floor ? stoodSquare([floor])[0]! : tiles
  const mapped = mapOf(square)
  const room: FootprintRoom = { cols: tiles.cols, rows: tiles.rows, tiles: tiles.tiles, name: roomArea?.name ?? '', things, ...(walls.length ? { walls } : {}) }
  return {
    room,
    wallLengths: lengths,
    compass: { deg: needle, north: heading.north },
    floorPlan: walls.length ? 'ready' : modelBuilt ? 'none' : 'needs-model',
    map: {
      room: { cols: square.cols, rows: square.rows, tiles: square.tiles, name: room.name, things: planThings(square, roomScanIds), ...mapped },
      compassDeg: needle - (square.turn ?? 0) * 180 / Math.PI,
      caption: planCaptionOf(mapped.measured === true, square.shape?.areaM2 ?? null),
    },
  }
}

function newestRoomScan(): LoadedScan | null {
  return [...roomScanIds].map((id) => loadedScans.get(id)).filter((loaded): loaded is LoadedScan => Boolean(loaded?.loaded))
    .sort((a, b) => (Date.parse(b.manifest.capturedAt ?? '') || 0) - (Date.parse(a.manifest.capturedAt ?? '') || 0))[0] ?? null
}

/** The room is drawn: scope, frame, tiles, chips, then the view. */
// ─── Line up by hand (A26, 0013) ────────────────────────────────────────────

/** The scan being lined up. */
function lineUpScan(): ScanManifest | null {
  const scanId = query.get('scan')
  return world?.scans.find((scan) => scan.scanId === scanId) ?? null
}

/** A scan's room as Home names it. */
function roomNameOf(scan: ScanManifest | null): string {
  if (!scan) return ''
  const rooms = homeRooms()
  const id = homeRoomOf(scan, new Set(rooms.map((room) => room.id)))
  const room = rooms.find((candidate) => candidate.id === id)
  return room ? homeViewRoom(room).name : HOME_COPY.noRoom
}

/** Its room's name, or when it is in no room the name it goes by: its own, else when it was made (scanShownName). */
function roomOrScan(scan: ScanManifest): string {
  const room = roomNameOf(scan)
  return room === HOME_COPY.noRoom ? scanShownName(scan) : room
}

/** The scan's tiles where it is now, and the plan's turn: its tiles as read at the start, carried by the move. */
function lineUpMoved(matrix: number[]): { tiles: RoomTiles, rot: number } | null {
  return lineUpStart ? movedTiles(lineUpStart.tiles, lineUpStart.matrix, matrix) : null
}

/** The plan: the lined-up rooms, the room where it is now (dragged), and where it was dragged to while a match shows. */
function lineUpPlan(): ReturnType<LineUpHost['plan']> {
  const start = lineUpStart
  if (!start) return null
  const scan = lineUpScan()
  const now = lineUpMoved(matrixOf(start.root))
  const name = roomNameOf(scan)
  const things = planThings(start.tiles, new Set(scan ? [scan.scanId] : []))
  const inputs: PlanRoomInput[] = [...start.others]
  if (now) inputs.push({ id: 'line-up-room', name, tiles: now.tiles, things })
  const ghost = lineUpShown ? lineUpMoved(lineUpShown.before) : null
  if (ghost) inputs.push({ id: 'line-up-dragged', name, tiles: ghost.tiles })
  const rooms = placePlanRooms(inputs, start.origin)
  if (now) {
    const moving = rooms[start.others.length]!
    // A match shown is drawn as the room lined up; the dragged room is dashed at 60% (A26, A26b).
    if (!lineUpShown) moving.drag = true
    if (now.rot) moving.rot = now.rot
  }
  if (ghost) {
    const dragged = rooms[rooms.length - 1]!
    dragged.ghost = true
    if (ghost.rot) dragged.rot = ghost.rot
  }
  return { rooms, bounds: start.bounds }
}

/** The scan this one overlaps now, of those `others` leaves, as the editor's match picks one; null when it overlaps none. */
function overlapped(scan: ScanManifest | null, others: (scan: ScanManifest) => boolean): { scan: ScanManifest, room: string } | null {
  const current = world
  const moving = scan ? loadedScans.get(scan.scanId) : undefined
  if (!current || !scan || !moving?.loaded) return null
  const footprint = footprintOf(moving.root, moving.points)
  if (!footprint) return null
  const near: NeighbourCandidate[] = []
  for (const other of current.scans) {
    if (other.scanId === scan.scanId || !others(other)) continue
    const loaded = loadedScans.get(other.scanId)
    const box = loaded?.loaded ? footprintOf(loaded.root, loaded.points) : null
    if (box) near.push({ scan: other, footprint: box })
  }
  const chosen = chooseNeighbour({ scan, footprint }, near)
  if (!chosen || sharedFloor(footprint, chosen.footprint) <= 0) return null
  const neighbour = current.scans.find((candidate) => candidate.scanId === chosen.scan.scanId)
  return neighbour ? { scan: neighbour, room: roomNameOf(neighbour) } : null
}

/** The lined-up scan the line-up page's room overlaps now. */
function lineUpNeighbour(): { scan: ScanManifest, room: string } | null {
  const current = world
  return lineUpStart && current ? overlapped(lineUpScan(), (scan) => scanLinedUp(scan, current)) : null
}

/** Whether a scan can be matched to: one in the view that is lined up, or any in the view when none is. */
function canMatchTo(scanId: string): boolean {
  const current = world
  if (!current || !scanRendered(loadedScans.get(scanId))) return false
  const linedUp = (scan: ScanManifest | undefined): boolean => Boolean(scan && scanLinedUp(scan, current) && loadedScans.get(scan.scanId)?.loaded)
  return linedUp(current.scans.find((scan) => scan.scanId === scanId)) || !current.scans.some((scan) => scan.scanId !== selectedScanId && linedUp(scan))
}

/** Puts the scan at `matrix` as the editor's unsaved move. */
function lineUpMoveTo(matrix: number[]): void {
  if (lineUpStart && stitch?.moveAttached(matrix)) return
  if (lineUpStart) applyMatrix(lineUpStart.root, matrix)
}

async function lineUpMatch(): Promise<LineUpAnswer> {
  const current = world
  const scan = lineUpScan()
  const neighbour = lineUpNeighbour()
  const root = lineUpStart?.root
  if (!current || !scan || !neighbour || !root) return { kind: 'failed' }
  const before = matrixOf(root)
  const response = await fetch(withAccessToken(`/worlds/${encodeURIComponent(current.shareSlug)}/neighbour-match`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scanId: scan.scanId, referenceScanId: neighbour.scan.scanId, placement: before }),
  })
  if (!response.ok) return matchIsBusy(response.status, await response.text()) ? { kind: 'busy' } : { kind: 'failed' }
  const answer = await response.json() as NeighbourMatchAnswer
  if (answer.status !== 'proposed' || !answer.matrix) return { kind: 'none', text: noMatchText(answer.message, answer.referenceName, neighbour.room) }
  lineUpShown = { before, neighbourScanId: neighbour.scan.scanId }
  lineUpMoveTo([...answer.matrix])
  return { kind: 'match', ...matchLines(answer) }
}

/**
 * Saves the move as the editor's scan patch and goes back where Line up was pressed, which says so with Undo: Home, or
 * the Room page (`back=room`). `matched` names the scan a match lined it up with.
 */
async function lineUpSave(matched: string | null): Promise<boolean> {
  const scan = lineUpScan()
  const root = lineUpStart?.root
  if (!scan || !root) return false
  await saveSelectedTransform(root)
  const patch = liveScanPlacementPatches(world?.editPatches ?? [], scan).at(-1)
  lineUpLeave({ placed: scan.scanId, ...(patch?.patchId ? { patch: patch.patchId } : {}), ...(matched ? { match: matched } : {}) })
  return true
}

function lineUpLeave(said: Record<string, string> = {}): void {
  const projectId = activeProjectId ?? ''
  const scan = lineUpScan()
  const back = query.get('back') === 'room' ? roomPageHref(projectId, scan?.areaId ?? NO_ROOM_ID) : `/?${new URLSearchParams({ project: projectId }).toString()}`
  const url = new URL(back, location.origin)
  for (const [key, value] of Object.entries(said)) url.searchParams.set(key, value)
  leavePage(() => location.assign(`${url.pathname}${url.search}`))
}

function lineUpHost(): LineUpHost {
  return {
    roomName: () => roomNameOf(lineUpScan()),
    placeName: () => currentProject?.name ?? '',
    serverName: roomServerName,
    plan: lineUpPlan,
    shift: (x, z) => {
      if (lineUpStart) lineUpMoveTo(movedBy(matrixOf(lineUpStart.root), { shift: { x, z } }))
    },
    turn: (yawDeg) => {
      const now = lineUpStart ? lineUpMoved(matrixOf(lineUpStart.root)) : null
      if (lineUpStart && now) lineUpMoveTo(movedBy(matrixOf(lineUpStart.root), { yawDeg, about: tilesMiddle(now.tiles) }))
    },
    neighbour: () => lineUpNeighbour()?.room ?? null,
    match: lineUpMatch,
    accept: () => lineUpSave(lineUpShown?.neighbourScanId ?? null),
    discard: () => {
      if (lineUpShown) lineUpMoveTo(lineUpShown.before)
      lineUpShown = null
    },
    done: () => {
      const root = lineUpStart?.root
      // Nothing moved: Done leaves with nothing to say.
      if (!root || !stitch?.isUnsaved(root)) {
        lineUpLeave()
        return Promise.resolve(true)
      }
      return lineUpSave(null)
    },
    cancel: () => {
      const root = lineUpStart?.root
      if (root && stitch?.isUnsaved(root)) stitch.restore(root)
      lineUpLeave()
    },
  }
}

function mountLineUpHost(): void {
  if (!LINE_UP_ON) return
  document.body.classList.add('page-scan', 'line-up-body')
  followTheme()
  lineUpView = mountLineUpView(document, lineUpHost())
}

/** The scans are drawn: read the plan's frame and attach the scan to the editor's move. */
function lineUpReady(): void {
  const scan = lineUpScan()
  const loaded = scan ? loadedScans.get(scan.scanId) : undefined
  if (!lineUpView || !scan || !loaded?.loaded) return
  attachTransformTarget(loaded.root)
  const tiles = tilesFromPoints(pointsOf([scan.scanId]))
  if (!tiles) return
  const others: PlanRoomInput[] = []
  for (const { room, scanIds } of homeViewRooms()) {
    const ids = scanIds.filter((id) => id !== scan.scanId)
    const roomTiles = ids.length ? tilesFromPoints(pointsOf(ids)) : null
    if (roomTiles) others.push({ id: room.id, name: room.name, tiles: roomTiles, things: planThings(roomTiles, new Set(ids)) })
  }
  const all = [...others.map((other) => other.tiles), tiles]
  const origin = { x: Math.min(...all.map((t) => t.originX)), z: Math.min(...all.map((t) => t.originZ)) }
  const placed = placePlanRooms([...others, { id: 'line-up-room', name: roomNameOf(scan), tiles }], origin)
  // One tile round the rooms, as the design draws the place to the plan's edges (A26). The extent is fixed while the page
  // is open, so a drag never rescales the plan under the finger.
  const margin = 1
  const bounds = planBounds(placed, margin)
  if (!bounds) return
  lineUpStart = { root: loaded.root, matrix: matrixOf(loaded.root), tiles, others, origin, bounds }
  lineUpView.ready()
}

// ─── Home in 3D (A24, 0013) ─────────────────────────────────────────────────

/**
 * Home's model of the place. In Home in 3D its things are counted as Home counts them, the ones the inventory files in
 * each room (`homeThings`), once that is read. The world's own come from a matching job most places have never run. The
 * editor on a computer counts its rooms' things in its panel (panelState) and asks this model for rooms many times over
 * (homeRooms), so it isn't given the inventory to file again on each ask.
 */
function placeModel(): HomeModel {
  const known = HOME_VIEW_ON && currentProject && world && placeInventory ? homeThings(currentProject, world, placeInventory) : null
  return homeModel(currentProject, world, [], known)
}

/** The place's rooms as Home lists them (A06), in Home's order. */
function homeRooms(): HomeRoom[] {
  return placeModel().rooms
}

/** The room Home files a scan under: its area when that is one of the place's rooms, else No room set. */
function homeRoomOf(scan: ScanManifest, roomIds: ReadonlySet<string>): string {
  return scan.areaId && roomIds.has(scan.areaId) ? scan.areaId : NO_ROOM_ID
}

function homeViewRoom(room: HomeRoom): HomeViewRoom {
  return { id: room.id, name: room.name ?? HOME_COPY.noRoom, things: room.things }
}

/** Whether no room of the place is lined up yet: Home in 3D then shows them side by side, as the editor does, and not an empty view. */
function homeRoomsApart(): boolean {
  const current = world
  return current !== null && current.scans.length > 0 && !current.scans.some((scan) => scanLinedUp(scan, current))
}

/** The rooms Home in 3D can draw, in Home's order: each with its lined-up scans or, with no room lined up, its newest. */
function homeViewRooms(): Array<{ room: HomeViewRoom, scanIds: string[] }> {
  const current = world
  if (!current) return []
  const rooms = homeRooms()
  const ids = new Set(rooms.map((room) => room.id))
  const apart = homeRoomsApart()
  return rooms
    .map((room) => ({
      room: homeViewRoom(room),
      scanIds: current.scans
        .filter((scan) => homeRoomOf(scan, ids) === room.id && (apart ? scan.scanId === room.latestScanId : scanLinedUp(scan, current)))
        .map((scan) => scan.scanId),
    }))
    .filter((entry) => entry.scanIds.length > 0)
}

/**
 * Every visible room in Home's order. When separate visits cannot be overlaid, keep the room's names,
 * selection and camera together on a visit with objects even if a later walk found nothing.
 */
function deskRooms(): Array<{ room: HomeViewRoom, scanIds: string[] }> {
  const rooms = homeRooms()
  const ids = new Set(rooms.map((room) => room.id))
  const current = world
  return rooms
    .map((room) => {
      const scans = (current?.scans ?? [])
        .filter((scan) => homeRoomOf(scan, ids) === room.id && loadedScans.get(scan.scanId)?.loaded && scanRendered(loadedScans.get(scan.scanId)))
        .sort((a, b) => Number(b.scanId === room.latestScanId) - Number(a.scanId === room.latestScanId))
      if (current && room.id !== NO_ROOM_ID && scans.length > 1 && !scans.some(scan => scanLinedUp(scan, current))) {
        const named = scans.findIndex(scan => objectNodesOf(loadedScans.get(scan.scanId)!.root)
          .some(node => !objectHidden(node) && node.userData['label']))
        if (named > 0) scans.unshift(...scans.splice(named, 1))
      }
      return { room: homeViewRoom(room), scanIds: scans.map(scan => scan.scanId) }
    })
    .filter((entry) => entry.scanIds.length > 0)
}

/** The rooms the view draws: the lined-up ones Show leaves on in Home in 3D, every one in the editor. */
function viewRooms(): Array<{ room: HomeViewRoom, scanIds: string[] }> {
  return HOME_VIEW_ON ? homeViewRooms().filter(({ room }) => !homeHidden.has(room.id)) : DESK_ON ? deskRooms() : []
}

/** The middle of the rooms' scans. The walls a scan's few stray dots are past don't count. */
function scansBox(scanIds: readonly string[]): Box | null {
  const box = percentileBox(pointsOf(scanIds))
  if (box) return box
  // A scan with surfaces and no dots. Its geometry only: the camera path, frustums and photos hang under its root too.
  const all = new THREE.Box3()
  for (const id of scanIds) {
    const loaded = loadedScans.get(id)
    if (loaded?.loaded) all.union(scanGeometryBounds(loaded.root))
  }
  return all.isEmpty() ? null : { min: all.min.toArray(), max: all.max.toArray() }
}

/** The scans that show where a room is: its lined-up ones. With none, the one it stands on: the others lie beside it. */
function roomStandsOn(scanIds: readonly string[]): string[] {
  const current = world
  const linedUp = current ? current.scans.filter((scan) => scanIds.includes(scan.scanId) && scanLinedUp(scan, current)).map((scan) => scan.scanId) : []
  return linedUp.length > 0 ? linedUp : scanIds.slice(0, 1)
}

/**
 * The scans whose things the editor marks while the view is in a room. With some lined up, those: one that isn't lies
 * beside the room. With none, all of them. The room stands on its newest, which may hold no things while an older walk
 * holds them all.
 */
function roomMarksOn(scanIds: readonly string[]): readonly string[] {
  return someLinedUp(scanIds) ? roomStandsOn(scanIds) : scanIds
}

/** Whether any of a room's scans is lined up with the place. */
function someLinedUp(scanIds: readonly string[]): boolean {
  const current = world
  return current !== null && current.scans.some((scan) => scanIds.includes(scan.scanId) && scanLinedUp(scan, current))
}

/**
 * Marks the things of the room the view is in, or none for the whole place (`deskRoomScans`). A thing two of its walks saw
 * is marked once (`deskOtherCopies`).
 */
function markRoomScans(id: string | null, rooms: ReturnType<typeof viewRooms>): void {
  deskRoomScans.clear()
  for (const { room, scanIds } of rooms) if (room.id === id) for (const scanId of roomMarksOn(scanIds)) deskRoomScans.add(scanId)
  deskOtherCopies = otherWalksCopies(rooms)
}

/**
 * The copies of things the marks leave out, as `scanId:targetId`. A room with none of its walks lined up draws each walk
 * in its own frame, so a thing two walks saw (one `thingId` in the world's thingObservations) would be marked once a
 * walk. The copy in the newest walk that saw it keeps the mark and can take a name, as the room stands on its newest walk
 * (roomStandsOn). The older walks' copies are left out. A room with a walk lined up and No room set leave none out.
 */
function otherWalksCopies(rooms: ReturnType<typeof viewRooms>): Set<string> {
  const current = world
  const left = new Set<string>()
  if (!current) return left
  const at = (scanId: string): number => Date.parse(current.scans.find((scan) => scan.scanId === scanId)?.capturedAt ?? '') || 0
  for (const { room, scanIds } of rooms) {
    if (room.id === NO_ROOM_ID || scanIds.length < 2 || someLinedUp(scanIds)) continue
    // The walk the room stands on first, then the others newest first.
    const walks = [scanIds[0]!, ...scanIds.slice(1).sort((a, b) => at(b) - at(a))]
    const keptIn = new Map<string, string>()
    for (const scanId of walks) {
      for (const seen of current.thingObservations ?? []) {
        if (seen.scanId !== scanId) continue
        const kept = keptIn.get(seen.thingId)
        if (kept === undefined) keptIn.set(seen.thingId, scanId)
        else if (kept !== scanId) left.add(`${scanId}:${seen.targetId}`)
      }
    }
  }
  return left
}

/**
 * Where a room's plate goes: the middle of its dots. In the editor it stays over its scan while that is moved: the first
 * one the room stands on, so a newer scan not yet lined up doesn't take the name away from where the room is.
 */
function plateAt(scanIds: readonly string[]): (() => THREE.Vector3 | null) | null {
  const stands = roomStandsOn(scanIds)
  const on = scanIds.find((id) => stands.includes(id)) ?? scanIds[0]!
  // The phone's Home in 3D names a room over its dots and leaves one with none unnamed.
  const box = HOME_VIEW_ON ? percentileBox(pointsOf(scanIds)) : scansBox([on])
  if (!box) return null
  const middle = new THREE.Vector3((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2)
  if (HOME_VIEW_ON) return () => middle
  const loaded = loadedScans.get(on)!
  const inScan = loaded.root.worldToLocal(middle.clone())
  return () => (scanRendered(loaded) ? loaded.root.localToWorld(middle.copy(inScan)) : null)
}

/** Each drawn room's name on a glass plate over the middle of its points, as the things' chips are drawn. */
function drawHomeLabels(): void {
  const layer = roomView?.roomsLayer ?? document.getElementById('room-plates')
  if (!layer || (!HOME_VIEW_ON && !DESK_ON)) return
  for (const label of homeLabels) label.el.remove()
  homeLabels = []
  for (const { room, scanIds } of viewRooms()) {
    // Scans nobody put in a room lie anywhere: a name over one of them would name the rest.
    if (DESK_ON && room.id === NO_ROOM_ID) continue
    const at = plateAt(scanIds)
    if (!at) continue
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'room-view-room-label is-glass is-hidden'
    el.dataset['room'] = room.id
    el.textContent = room.name
    el.setAttribute('aria-pressed', 'false')
    // The plate again puts the rooms back.
    el.addEventListener('click', () => (DESK_ON ? goToRoom : pickHomeRoom)(homePicked === room.id ? null : room.id))
    layer.append(el)
    homeLabels.push({ id: room.id, name: room.name, el, at })
  }
  // The editor's panel can be in a room with no scan to name in the view.
  panelNow = null
  const rooms = DESK_ON ? panelState().rooms : homeLabels
  pickHomeRoom(homePicked && rooms.some((room) => room.id === homePicked) ? homePicked : null)
}

/**
 * Moves the rooms' plates with the camera and says where they are, for the chips to keep clear of: projection and writes
 * only, as updateLabels' first pass. A plate is centred on its room or beside its dot over a sheet.
 */
function placeHomeLabels(width: number, height: number): ScreenBox[] {
  if (homeLabels.length === 0 || !camera) return []
  const boxes: ScreenBox[] = []
  const projected = new THREE.Vector3()
  const sheet = DESK_ON ? sheetLensHeight : null
  const anchors: RoomMarkThing[] = []
  for (const label of homeLabels) {
    const at = label.at()
    if (at) projected.copy(at).project(camera)
    // In the editor the picked room's name is in the corner of the view.
    const off = !at || (DESK_ON && label.id === homePicked) || projected.z > 1 || projected.x < -1 || projected.x > 1 || projected.y < -1 || projected.y > 1
    if (off) { label.el.classList.add('is-hidden'); continue }
    const x = (projected.x * 0.5 + 0.5) * width
    const y = (-projected.y * 0.5 + 0.5) * height
    if (sheet !== null) {
      if (y <= sheet) anchors.push({ key: label.id, x, y, nameWidth: estimateChipWidth(label.name) + 8 })
      continue
    }
    label.el.classList.remove('is-hidden', 'is-anchored')
    label.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`
    const half = estimateChipWidth(label.name) / 2
    boxes.push({ left: x - half, right: x + half, top: y - ROOM_CHIP_HEIGHT / 2, bottom: y + ROOM_CHIP_HEIGHT / 2 })
  }
  // Keep the 44px targets apart. If the sheet leaves too little space
  // for every name, all rooms remain selectable in the list.
  if (sheet !== null) {
    const nameHeight = 46
    const { dots } = placeRoomMarks(anchors, { width, height: sheet, top: 0, nameHeight, avoid: [] })
    const byRoom = new Map(dots.map(dot => [dot.key, dot]))
    for (const { id, name, el: button } of homeLabels) {
      const dot = byRoom.get(id)
      button.classList.toggle('is-hidden', !dot?.side)
      if (!dot?.side) continue
      const box = nameRect(dot.x, dot.y, estimateChipWidth(name) + 8, nameHeight, dot.side, dot.slide)
      const x = (box.left + box.right) / 2
      const y = (box.top + box.bottom) / 2
      button.classList.add('is-anchored')
      button.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`
      button.style.setProperty('--anchor-x', `${dot.x - x}px`)
      button.style.setProperty('--anchor-y', `${dot.y - y}px`)
      boxes.push(box)
    }
  }
  return boxes
}

/** Picks a room: it stays at full strength and the others' dots drop to 60%. Null puts them all back. */
function pickHomeRoom(id: string | null): void {
  const changed = id !== homePicked
  homePicked = id
  if (changed) editorCompanion?.refresh()
  // A scan put in another room, lined up or drawn changes the rooms' five names too.
  marksStale = true
  const entries = HOME_VIEW_ON ? homeViewRooms() : viewRooms()
  markRoomScans(id, entries)
  const drawn = entries.some(({ room }) => room.id === id)
  for (const { room, scanIds } of entries) {
    const dim = drawn && room.id !== id
    for (const scanId of scanIds) for (const cloud of loadedScans.get(scanId)?.points ?? []) dimHomePoints(cloud, dim)
  }
  for (const label of homeLabels) {
    label.el.classList.toggle('is-dim', drawn && label.id !== id)
    label.el.setAttribute('aria-pressed', String(label.id === id))
  }
  roomView?.picked(id)
  showRoomHere(id)
}

function dimHomePoints(cloud: THREE.Points, dim: boolean): void {
  for (const material of [cloud.material].flat()) {
    const data = material.userData as { homeBase?: { opacity: number, transparent: boolean } }
    if (dim) {
      data.homeBase ??= { opacity: material.opacity, transparent: material.transparent }
      material.transparent = true
      material.opacity = data.homeBase.opacity * HOME_DIM_OPACITY
    } else if (data.homeBase) {
      material.opacity = data.homeBase.opacity
      material.transparent = data.homeBase.transparent
      delete data.homeBase
    }
    material.needsUpdate = true
  }
}

/** The drawn room whose dots are nearest along a tap's ray, or null for a tap on empty floor. */
function homeRoomAt(ndx: number, ndy: number): string | null {
  return homeScanAt(ndx, ndy)?.room ?? null
}

/** The nearest dots along a tap's ray: the drawn room and the scan they are of, or null for a tap on empty floor. */
function homeScanAt(ndx: number, ndy: number): { room: string, scanId: string } | null {
  if (!camera) return null
  const raycaster = new THREE.Raycaster()
  raycaster.params.Points = { threshold: 0.05 }
  aimRay(raycaster, ndx, ndy, camera)
  let best: { room: string, scanId: string, distance: number } | null = null
  for (const { room, scanIds } of viewRooms()) {
    for (const scanId of scanIds) {
      const hit = raycaster.intersectObjects(loadedScans.get(scanId)?.points ?? [], false)[0]
      if (hit && (!best || hit.distance < best.distance)) best = { room: room.id, scanId, distance: hit.distance }
    }
  }
  return best && { room: best.room, scanId: best.scanId }
}

/** Rooms this far from the newest one are not part of the home's picture: a scan's place by GPS can be streets away. */
const HOME_REACH_M = 40

/** The whole place, as the view frames it: every room near the newest. */
function placeBox(): Box | null {
  const rooms = deskRooms()
  const newest = [...homeRooms()].sort((a, b) => (b.scannedAt ?? 0) - (a.scannedAt ?? 0)).find((room) => rooms.some((entry) => entry.room.id === room.id))
  // Scans in no room lie anywhere, so each is near the newest room or not by itself: one box round them all could reach
  // streets and still have its middle at home.
  const boxes = rooms.flatMap(({ room, scanIds }) => (room.id === NO_ROOM_ID ? scanIds.map((id) => [id]) : [roomStandsOn(scanIds)]).flatMap((ids) => {
    const box = scansBox(ids)
    return box ? [{ id: room.id, box, x: (box.min[0] + box.max[0]) / 2, z: (box.min[2] + box.max[2]) / 2 }] : []
  }))
  const middle = boxes.find((entry) => entry.id === newest?.id) ?? boxes[0]
  if (!middle) return null
  const near = boxes.filter((entry) => Math.hypot(entry.x - middle.x, entry.z - middle.z) <= HOME_REACH_M).map((entry) => entry.box)
  const edge = (pick: (box: Box) => readonly number[], of: (...values: number[]) => number): [number, number, number] =>
    [0, 1, 2].map((axis) => of(...near.map((box) => pick(box)[axis]!))) as [number, number, number]
  return { min: edge((box) => box.min, Math.min), max: edge((box) => box.max, Math.max) }
}

/**
 * Goes to a room in the editor, or back to the whole place with null: the view turns to it, the other rooms' dots drop
 * back and the address names it. The room's scan is selected too, for the panels that work on a scan. `remember` adds a
 * step to the browser's history, which Back and a reload leave out. `keepPage` leaves Place settings or a photo open.
 */
function goToRoom(id: string | null, remember = true, keepPage = false): void {
  endMove('leave')
  if (!keepPage) photoInventory.close()
  const listed = id === null ? null : panelState().rooms.find((room) => room.id === id)
  if (listed === undefined) return
  // Gone to while the scans are on their way, it wins over the room the address named (deskReady).
  requestedRoomId = null
  if (listed && listed.floor !== null) showFloor(listed.floor)
  const moved = id !== homePicked
  if (remember && moved) placeHistory.visitRoom(id)
  openedRow = null
  if (!keepPage) picked = null
  // Only this room follows navigation in both directions. Redraw before
  // looking up the destination so a hidden room can become the focus.
  if (DESK_ON && moved && scanChoice === 'room') {
    homePicked = id
    drawChosenScans()
  } else pickHomeRoom(id)
  // An empty or still-loading room opens in the panel alone.
  const room = id === null ? null : deskRooms().find((entry) => entry.room.id === id)
  if (room) selectScan(room.scanIds[0]!, false)
  if (moved) {
    if (remember) panels.letGo()
    // A conversation on show goes on, about the room now in view.
    switchSidebarTab(panelTab === 'ask' ? 'ask' : id === null ? 'rooms' : 'things', false)
  }
  const box = room ? scansBox(roomStandsOn(room.scanIds)) : id === null ? placeBox() : null
  if (box) lookAt(box)
}

/**
 * Add a room: its name, then the room added to the place's areas as the phone adds one (src/project/new-room.ts) and gone
 * to, where it has no scan yet and its Scan opens the ways to scan it. A world that is no place's has no areas to add to.
 */
function addRoom(): void {
  if (!currentProject) {
    openAddRoom(null)
    return
  }
  askText({
    title: PANEL_COPY.addRoom,
    label: ROOM_COPY.roomName,
    value: '',
    action: ROOM_COPY.add,
    missing: ROOM_COPY.noName,
    save: async (name) => {
      const area = newRoomArea(name)
      const problem = await savePlace((base) => withRoom(base, area), true)
      if (problem === null) goToRoom(area.areaId)
      return problem
    },
  })
}

/** The ways to add a room or to scan one again: a phone's code, files on this computer or a headset. */
function openAddRoom(room: PanelRoom | null): void {
  const pop = document.getElementById('add-room')!
  document.getElementById('add-room-title')!.textContent = room === null ? PANEL_COPY.addRoom : `${PANEL_COPY.scan} ${room.name}`
  // The phone's link opens on the room, so what it scans goes into it. Scans with no room have no room to open.
  scanRoom = room === null || room.id === NO_ROOM_ID ? null : room.id
  // So does the start page that a video or photos from this computer go from, as the 3D view's Back opens it.
  const files = document.getElementById('scan-place-link') as HTMLAnchorElement
  files.href = currentProject ? roomPageHref(currentProject.projectId, scanRoom) : '/'
  renderScannerShare(placeScan)
  pop.showPopover()
}
document.getElementById('add-room')!.addEventListener('toggle', (event) => {
  const open = (event as ToggleEvent).newState === 'open'
  document.getElementById('btn-add-room')!.setAttribute('aria-expanded', String(open))
  // The code holds a key to the place, so it isn't left on the screen.
  if (!open) closeShareQrCodes()
})

/** Scan again for a scan's walk: the phone's link into the room it is in, as the room's own Scan again (roomMenu). */
function scanRoomAgain(scanId: string): void {
  const scan = world?.scans.find((one) => one.scanId === scanId)
  const ids = new Set(homeRooms().map((room) => room.id))
  const roomId = scan ? homeRoomOf(scan, ids) : NO_ROOM_ID
  // A scan in no room has no room to walk into: the link adds one.
  openAddRoom(roomId === NO_ROOM_ID ? null : panelState().rooms.find((room) => room.id === roomId) ?? null)
}

/** More, beside the open room's name. */
function roomMenu(room: PanelRoom): ReturnType<HomePanelHost['more']> {
  const area = currentProject?.areas?.find((one) => one.areaId === room.id)
  const lead = homeRooms().find((one) => one.id === room.id)?.latestScanId
  // Once the server has the room's 3D file, as on the phone: the file is the server's, whether or not the view could draw
  // it. A video's LingBot-Map cloud builds the room (scanBuilt) before there is one.
  const file = lead ? world?.scans.find((one) => one.scanId === lead) : undefined
  return [
    ...(area && canEdit() ? [{ word: ROOM_COPY.rename, icon: 'pencil' as const, run: () => renameRoom(area) }] : []),
    ...(canEdit() ? [{ word: room.scans === 0 ? PANEL_COPY.scan : ROOM_COPY.scanAgain, icon: 'footprints' as const, run: () => openAddRoom(room) }] : []),
    ...(file && scanFileReady(file, world?.jobs ?? []) ? [{ word: ROOM_COPY.download, icon: 'download' as const, run: () => void downloadRoom(file) }] : []),
    ...(area && canEdit() ? [{ word: ROOM_COPY.removeRoom, icon: 'trash-2' as const, danger: true, run: () => void removeRoom(area) }] : []),
  ]
}

/** The room's 3D file, read as the view read it, so a link with a key gets it too. */
async function downloadRoom(scan: ScanManifest): Promise<void> {
  const path = `/scans/${encodeURIComponent(scan.filename)}`
  if (isNativeShell()) return await downloadFile(document, scanFilePath(path, scanAccess()), { name: scan.filename, token: accessToken, say, missing: ROOM_COPY.fileNotReady })
  try {
    const response = await fetchScanFile(path)
    // The server answered that it has no such file: it hasn't made it yet. That is not the server being away.
    if (response.status === 404) {
      void response.body?.cancel()
      say({ message: ROOM_COPY.fileNotReady, kind: 'err' })
      return
    }
    if (!response.ok) throw new Error(String(response.status))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(await response.blob())
    link.download = scan.filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  } catch {
    say({ message: cantReach(roomServerName()), kind: 'err' })
  }
}

/** Writes a change on the place as the server has it. Resolves with why it didn't, or null. */
function savePlace(change: (base: Project) => Project, again: boolean): Promise<string | null> {
  return savingSetting(() => sendPlace(change, again))
}

async function sendPlace(change: (base: Project) => Project, again: boolean): Promise<string | null> {
  const place = currentProject
  if (!place) return ROOM_COPY.notSaved
  const { access, ...kept } = place
  // A second login may also edit this project. Keep both writes and the reply
  // with the login that made the change, including a removal with no retry.
  const scope = placeWriteScope
  if (!scope || !scope.current()) return REFUSED_COPY
  const owner = await scope.owner
  const current = () => scope === placeWriteScope && scope.current()
  if (!current()) return REFUSED_COPY
  // An explicit share link can work without a Scan account. Otherwise an
  // unknown identity must never authorize a write as a signed-in user.
  const expected: Record<string, string> = owner ? placeOwnerHeaders(owner) : accessToken ? {} : { 'X-Scan-Owner': 'none' }
  // The worker keeps no copy: this page sends the setting again (settingRetry), and a copy kept there at each try would push
  // out the notes and scans that wait there.
  const headers = { 'Content-Type': 'application/json', ...expected, ...noQueueHeaders() }
  const send = async (update: PlaceUpdate): Promise<Response | null> => {
    if (!current()) return null
    return fetch(withAccessToken(`/projects/${encodeURIComponent(place.projectId)}`), {
      method: 'PUT', headers, redirect: 'error', body: JSON.stringify(update),
    }).catch(() => null)
  }
  // A removal isn't made again on a place that changed since it was asked about.
  const response = again ? await putPlaceChange(send, kept, change) : await send({ ...change(kept), expectedUpdatedAt: place.updatedAt })
  if (!current()) return REFUSED_COPY
  // The place as it is now, which the server sends with its 409. Read from a copy: readCreatedPlace reads the answer.
  const changed = !again && response?.status === 409
    ? (await response.clone().json().catch(() => null) as { current?: Project } | null)?.current ?? null
    : null
  const saved = response ? await readCreatedPlace(response) : null
  if (!current()) return REFUSED_COPY
  if (!saved?.ok) {
    // Taken up, so that the next try is made on it and not refused again for the same stale revision.
    if (changed?.projectId === place.projectId && currentProject?.projectId === place.projectId) showSavedPlace(changed, access, place)
    return response && refusedForGood(response.status) && !await isProxyRefusal(response) ? REFUSED_COPY : ROOM_COPY.notSaved
  }
  if (currentProject?.projectId !== place.projectId) return null
  showSavedPlace(saved.place, access, place)
  return null
}

/**
 * The place as the server holds it, now the editor's, with the access this page was given. `before` is the place the
 * settings were drawn from, so a field being typed in keeps its words (redrawHierarchyKeepingTyped).
 */
function showSavedPlace(next: Project, access: Project['access'], before: Project): void {
  const shown: Project = { ...next, ...(access ? { access } : {}) }
  currentProject = shown
  knownProjects = knownProjects.map((project) => (project.projectId === shown.projectId ? shown : project))
  // So the world read next is named as the place is now (scopeWorldToActiveProject).
  nameLocatedPlaces([shown])
  if (world) world.name = shown.name
  setText('toolbar-project-name', shown.name)
  nameThePage(shown.name)
  renderPlaceMenu()
  redrawHierarchyKeepingTyped(before)
  panelNow = null
  if (DESK_ON) showFloor(initialFloor(null), true)
  else drawHomeLabels()
  refreshPanel()
}

/**
 * Changes a setting of the place and lets Undo put it back as it was. One not saved waits under `retry.key` for Try again,
 * which calls `retry.again`: this change once more, unless the caller has its own.
 */
async function editPlace(
  what: string,
  change: (base: Project) => Project,
  retry = { key: `place:${what}`, again: (): Promise<unknown> => editPlace(what, change) },
): Promise<string | null> {
  const before = currentProject
  const problem = await savePlace(change, true)
  // The place as the server answered this change.
  const saved = currentProject
  // Undo and Try again belong to the place on screen: a save answered after a switch to another one isn't kept.
  if (!before || !saved || saved.projectId !== before.projectId) return problem
  settingAnswered(retry.key, problem, retry.again)
  if (problem) return problem
  const after = change(before)
  const changed = (Object.keys({ ...before, ...after }) as Array<keyof Project>).filter((key) => before[key] !== after[key])
  // What was there before goes back only while the place still has what this change gave it: a later change of the same
  // setting, somebody else's included, isn't written over (SETTING_CHANGED_SINCE).
  const stillSaved = (place: Project): boolean => changed.every((key) => JSON.stringify(place[key]) === JSON.stringify(saved[key]))
  objectUndo.putBack(what, async () => {
    if (!currentProject || currentProject.projectId !== saved.projectId || !stillSaved(currentProject)) return SETTING_CHANGED_SINCE
    let since = false
    const problem = await savePlace((base) => {
      // Made again on the version a 409 brings, which can have somebody else's change of it.
      if (!stillSaved(base)) {
        since = true
        return base
      }
      return { ...base, ...Object.fromEntries(changed.map((key) => [key, before[key] ?? (key === 'parentProjectId' ? null : undefined)])) }
    }, true)
    return since ? SETTING_CHANGED_SINCE : problem
  })
  renderObjectUndo()
  return null
}

/**
 * Part of a bigger place drawn again after another of the place's settings saved. A field whose words aren't what the
 * place said before that save (`before`) is being typed in, and keeps them: nothing has saved them yet.
 */
function redrawHierarchyKeepingTyped(before: Project): void {
  const drawn: Record<string, string> = {
    'project-place-type': before.placeType ?? '',
    'project-place-name': before.name,
    'project-building-name': before.buildingName ?? hierarchyContextFromAncestors(before, 'building'),
    'project-floor-name': before.floorName ?? hierarchyContextFromAncestors(before, 'floor'),
  }
  const typed = Object.entries(drawn).flatMap(([id, was]) => {
    const field = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null
    return field && field.value !== was ? [{ field, words: field.value }] : []
  })
  renderProjectHierarchyEditor()
  if (typed.length === 0) return
  for (const { field, words } of typed) field.value = words
  syncProjectHierarchyFields()
  updateProjectHierarchyPreview()
}

function saveAreas(change: (areas: readonly PlaceArea[]) => PlaceArea[], again: boolean): Promise<string | null> {
  return savePlace((base) => ({ ...base, areas: change(base.areas ?? []) }), again)
}

function renameRoom(area: PlaceArea): void {
  /** Saves the room's new name. One not saved waits for Try again in the top bar too, as the dialog can be closed. */
  const save = async (name: string): Promise<string | null> => {
    const place = currentProject?.projectId
    const problem = await saveAreas((areas) => areas.map((one) => (one.areaId === area.areaId ? { ...one, name } : one)), true)
    // Undo and Try again belong to the Place on screen: a save answered after a switch to another one isn't kept.
    if (currentProject?.projectId !== place) return problem
    settingAnswered(`room:${area.areaId}`, problem, () => save(name))
    if (!problem && name !== area.name) {
      const saved = currentProject?.areas?.find((one) => one.areaId === area.areaId)?.name
      objectUndo.putBack(UNDO_COPY.roomName, async () => {
        // The old name goes back only while the room still has the one given here, and is still there.
        const given = (areas: readonly PlaceArea[]): boolean => areas.some((one) => one.areaId === area.areaId && one.name === saved)
        if (!given(currentProject?.areas ?? [])) return SETTING_CHANGED_SINCE
        let since = false
        const back = await saveAreas((areas) => {
          since = !given(areas)
          return since ? [...areas] : areas.map((one) => (one.areaId === area.areaId ? { ...one, name: area.name } : one))
        }, true)
        return since ? SETTING_CHANGED_SINCE : back
      })
      renderObjectUndo()
    }
    return problem
  }
  askText({
    title: ROOM_COPY.rename,
    label: ROOM_COPY.roomName,
    value: area.name,
    action: ROOM_COPY.save,
    missing: ROOM_COPY.noName,
    save,
  })
}

async function removeRoom(area: PlaceArea): Promise<void> {
  if (currentProject?.areas?.some((one) => one.parentAreaId === area.areaId)) {
    say({ message: 'This room has other areas in it. Move them first.', kind: 'err' })
    return
  }
  const yes = await askSheet({
    title: removeRoomTitle(area.name),
    lines: [removeRoomBody(currentProject?.name ?? 'Home')],
    confirm: ROOM_COPY.removeRoom,
    cancel: ROOM_COPY.keepIt,
    danger: true,
  })
  if (yes !== true) return
  if (homePicked === area.areaId) goToRoom(null)
  const problem = await saveAreas((areas) => areas.filter((one) => one.areaId !== area.areaId), false)
  say({ message: problem ?? roomRemoved(area.name), kind: problem ? 'err' : 'ok' })
}

/** With the panel closed, the corner of the view says which room this is, with the way back to the whole place. */
function showRoomHere(id: string | null): void {
  if (!DESK_ON) return
  refreshPanel()
  const room = id === null || panels.left === 'open' ? null : panelState().rooms.find((one) => one.id === id)
  document.getElementById('room-here')!.hidden = !room
  if (!room) return
  document.getElementById('room-here-place')!.textContent = currentProject?.name ?? 'Home'
  document.getElementById('room-here-name')!.textContent = room.name
  const todo = document.getElementById('room-here-do')!
  todo.hidden = room.linedUp && room.scans > 0
  todo.textContent = room.scans === 0 ? PANEL_COPY.scan : ROOM_COPY.lineUp
  todo.onclick = () => {
    if (room.scans === 0) openAddRoom(room)
    else startRoomLineUp(room.id)
  }
  const apart = document.getElementById('room-here-apart')!
  apart.hidden = room.linedUp || room.scans === 0
  apart.textContent = ROOM_COPY.notLinedUp
}

// ─── What is picked and the right panel that says it (wave 30, 0005) ────────

type Picked = 'thing' | 'scan' | 'place'

/** A thing as somebody picked it: in the view, in a list, or both. One whose scan's 3D file isn't here has a row alone. */
interface PickedThing {
  node: THREE.Object3D | null
  row: CatalogueRow | null
}

/** A move under way: a thing along the floor, or a room's scan lined up by hand. Done keeps it and Cancel puts it back. */
interface Doing {
  kind: 'move' | 'lineup'
  /** The thing's name, or the room's. */
  name: string
  scanId: string
  /** The size the thing was scanned at, which is 100%. */
  scale0: number
  /** The room the view was in, the scan's see-through and what was picked, to go back to. */
  room: string | null
  ghost: boolean
  from: Picked | null
  /** The photo a thing's move was started from, which Cancel opens again. */
  photo: { scanId: string; frameId: string } | null
  /** The room the one being lined up lies over, which Match fits it to. */
  neighbour: string | null
  /** A comparison names its reference explicitly. Never substitute a different overlapping walk. */
  visitReference?: string
  /** Whether Plan was on. */
  plan: boolean
  /** Where it was when the move began, when it had a move not saved then (unsavedAt): Cancel puts it back there. */
  start: number[] | null
  /**
   * Where Line up's 15° turns go about: the middle of the scan's box when Line up opened, in the scan's own coordinates,
   * so it moves with the scan. Null for a thing's move.
   */
  middle: THREE.Vector3 | null
}

function pickedThing(): PickedThing | null {
  const target = selectedTransformTarget
  const node = target && target.userData['scope'] !== 'scan-root' ? target : null
  const state = panelState()
  const row = state.picked === null ? null : state.rows.get(state.picked) ?? null
  return node || row ? { node, row } : null
}

/** What the right panel says now, or null for no panel. */
function pickedPage(): PickedPage | null {
  if (doing) return doing.kind
  if (picked === 'thing' && pickedThing()) return 'thing'
  if (photoInventory.openPhoto) return 'photo'
  if (picked === 'scan' && selectedScanId) return 'scan'
  return picked === 'place' ? 'place' : null
}

/** Opens the panel on what was picked. On a phone its sheet covers the view, so only `sheet` brings it up. */
function pickPage(page: Picked, sheet = false): void {
  if (!DESK_ON) return
  picked = page
  drawPicked(sheet)
}

function openScan(scanId: string, focus = true): void {
  endMove('leave')
  photoInventory.close()
  // A list opened over the view goes once something is picked from it.
  panels.letGo()
  openedRow = null
  selectScan(scanId, false)
  pickPage('scan', true)
  // Once the panel is open, so the scan is in the middle of what is left of the view.
  const box = focus ? scansBox([scanId]) : null
  if (box) lookAt(box)
}

function openPlacePage(): void {
  endMove('leave')
  photoInventory.close()
  pickPage('place', true)
}

/** Lets go of a picked thing or scan. The scan stays the one the lists and the jobs are about. */
function dropPicked(): void {
  picked = null
  openedRow = null
  if (!selectedTransformTarget || selectedTransformTarget.userData['scope'] === 'scan-root') return
  if (selectedScanId && loadedScans.get(selectedScanId)?.loaded) selectScan(selectedScanId, false)
  else clearSelection()
}

/** One step back: the move, then the thing, then the photo behind it, then the page. */
function letGoOfPicked(): void {
  const page = pickedPage()
  if (page === 'move' || page === 'lineup') {
    cancelMove()
    return
  }
  if (page === 'photo') photoInventory.close()
  else dropPicked()
  photoInventory.refresh()
  drawPicked()
}

let pickedDraw = 0
/** The panel again once this round of changes is in: a place that loads makes hundreds. */
function schedulePicked(): void {
  if (pickedPanel) pickedDraw ||= requestAnimationFrame(() => drawPicked())
}

function drawPicked(sheet = false): void {
  if (!pickedPanel) return
  cancelAnimationFrame(pickedDraw)
  pickedDraw = 0
  const page = pickedPage()
  // The crop must never outlive its return control.
  if (page !== 'scan' && splatReviewPanel?.open) splatReviewPanel.open = false
  fitPanel.select(page === 'scan')
  const view = page ? pageView(page) : null
  // Reserving photos changes a fit. Keep that choice local to this scan: another starts at the server's own default.
  const checkViews = document.querySelector<HTMLInputElement>('#splat-check-views')
  const target = page === 'scan' ? selectedScanId ?? '' : ''
  if (checkViews && checkViews.dataset.scan !== target) {
    checkViews.checked = false
    checkViews.indeterminate = true
    delete checkViews.dataset.chosen
    checkViews.dataset.scan = target
  }
  pickedPanel.show(view)
  drawTools()
  const onSheets = sheetLayout()
  // On a phone the sheet stays down and a button at the foot of the view names what is picked.
  const reopen = document.getElementById('details-reopen-tab') as HTMLButtonElement
  reopen.hidden = !onSheets || view === null
  reopen.querySelector('span')!.textContent = view?.title ?? ''
  if (view === null) panels.setRight(false)
  else if (sheet || !onSheets) panels.setRight(true)
}

function pageView(page: PickedPage): PickedView | null {
  switch (page) {
    case 'thing': return thingPage(pickedThing()!)
    case 'move': return movePage()
    case 'lineup': return lineUpPage()
    case 'photo': return photoPage()
    case 'scan': return scanPage()
    default: return placePage()
  }
}

/** Each thing's picture, read once: the photo's crop the scan kept of it. Null for one seen without a camera. */
const thingPictures = new Map<string, Promise<string | null>>()
function thingPicture(node: THREE.Object3D): Promise<string | null> {
  const key = `${scanForObject(node)?.manifest.scanId} ${stableObjectId(node)}`
  let picture = thingPictures.get(key)
  if (!picture) {
    picture = objectCrop(node).then((blob) => (blob ? URL.createObjectURL(blob) : null), () => null)
    thingPictures.set(key, picture)
  }
  return picture
}

function forgetThingPictures(): void {
  for (const picture of thingPictures.values()) void picture.then((url) => { if (url) URL.revokeObjectURL(url) })
  thingPictures.clear()
}

/** A thing from its row alone, as the panel reads one in the view. */
function rowThing(row: CatalogueRow): ViewThing {
  const shown = panelThing(row, NO_ROOM_ID)
  return {
    id: row.item.id,
    name: shown.name,
    label: row.item.label,
    ...(shown.description ? { description: shown.description } : {}),
    ...(row.item.confidence === null ? {} : { confidence: row.item.confidence }),
    named: row.catalogue.userLabel !== null,
    byHand: row.item.origin === 'user',
    metres: false,
    hidden: false,
  }
}

function thingRecord(node: THREE.Object3D): ThingRecord {
  const { dimensions, aiLabel, confidence, origin } = editor.getInspectorData(node)
  const loaded = scanForObject(node)
  return {
    size: node.userData['dimensionsBasis'] === 'marker' ? null : dimensions ?? null,
    // The GLB exporter's flag. GLTFLoader copies a node's extras into userData.
    estimated: node.userData['dimensionsEstimated'] === true,
    // The rule the distance tool reads a length by (./measure.ts).
    scale: classifyPointScale({ reconstruction: false, scan: loaded?.manifest, rootScale: loaded?.root.getWorldScale(new THREE.Vector3()) ?? null }),
    ai: aiLabel ?? null,
    confidence: confidence ?? null,
    origin: origin ?? null,
  }
}

/** What is known of a thing beyond its page, its own fields among it, for someone who can't change it. */
function knownOf(node: THREE.Object3D): Array<{ label: string; value: string }> {
  return [
    ...detailsInWords(nodeFacts(node).facts, readUnits()),
    ...Object.entries(readTagFields(node.userData['fields']) ?? {}).map(([label, field]) => ({ label, value: ownFieldText(field) })),
  ]
}

/** What the scan page's "things to check" counts against this thing, worst first (objectDoubts). */
function thingDoubts(scan: ScanManifest | null, node: THREE.Object3D | null, row: PickedThing['row']): CaptureReviewFinding[] {
  // Someone who can only look is told nothing to do.
  if (!scan || !canEdit()) return []
  const id = node ? stableObjectId(node) : null
  const item = row?.item ?? inventoryItems(scan.scanId).find((one) => itemTargetId(one) === id)
  if (!item) return []
  // As the checklists were last redrawn: their timer draws this page again with them.
  const health = drawnHealthObjects ??= healthObjects()
  // A Thing seen in several scans is checked once, under the scan the checks file it in. Its row's latest sighting or the
  // node picked can be in another of them.
  const filed = health.objects.find((one) => one.key === `${one.scanId}:${item.id}`)
  if (!filed) return []
  return objectDoubts(filed.scanId, health).find((doubt) => doubt.key === filed.key)?.findings
    .filter((finding) => finding.severity !== 'info') ?? []
}

function thingPage({ node, row }: PickedThing): PickedView {
  const scan = (node ? scanForObject(node)?.manifest : world?.scans.find((one) => one.scanId === row!.item.scanId)) ?? null
  const seenIn = row?.catalogue.scanIds ?? (scan ? [scan.scanId] : [])
  const times = (world?.scans ?? []).filter((one) => seenIn.includes(one.scanId)).map((one) => Date.parse(one.capturedAt ?? '')).filter(Number.isFinite)
  const thing: ViewThing = { ...(node ? viewThingOf(node) : rowThing(row!)), capturedAt: times.length > 0 ? Math.max(...times) : null }
  const id = node ? stableObjectId(node) : null
  const photos = scan && id ? photoInventory.seeing(scan.scanId, id) : []
  const known = row ? thingPhotos.get(row.item.id)?.photo : null
  // The photo that is shown, which can be another scan's than the one it was picked in.
  const openKnown = known?.scanId && known.frameId && photoInventory.has(known.scanId, known.frameId) ? () => photoInventory.show(known.scanId!, known.frameId!) : null
  const rename = (): void => renameThing(thing)
  const remove = (): void => void removeThing({ node, row }, thing.name)
  const { named, found, position, id: recorded } = thingDetails(node, thing)
  document.getElementById('thing-record')!.replaceChildren(...[...(node ? recordLines(thingRecord(node)) : []), named, found, position, recorded].flatMap((line) => (line ? [h(document, 'p', '', {}, [line])] : [])))
  document.getElementById('thing-by-numbers')!.hidden = !node
  const details = document.getElementById('thing-known')!
  const read = node && !canEdit() ? knownOf(node) : []
  details.hidden = read.length === 0
  details.replaceChildren(...read.map(({ label, value }) => h(document, 'div', '', {}, [h(document, 'dt', '', {}, [label]), h(document, 'dd', '', {}, [value])])))
  document.getElementById('thing-more')!.hidden = !node || (!canEdit() && read.length === 0)
  const room = scan ? roomNameOf(scan) : null
  return {
    page: 'thing',
    key: thing.id,
    title: thingPanelTitle(thing),
    where: thingWhere(room === HOME_COPY.noRoom ? null : room, currentProject?.name ?? null),
    top: thingParts({
      thing,
      canEdit: canEdit(),
      now: Date.now(),
      scans: seenIn.length,
      photos: id ? photos.length : null,
      seePhotos: () => {
        switchSidebarTab('photos')
        photoInventory.focusObject(scan!.scanId, { id: id!, label: thing.name })
      },
      // With its photo over the view already, the panel doesn't show it again.
      photo: photoInventory.openPhoto ? null : node && hasCrop(node) ? {
        read: () => thingPicture(node),
        open: scan && photos.length > 0 ? () => photoInventory.show(scan.scanId, photos[0]!) : null,
      } : known ? { read: () => homePanelHost.photo(known), open: openKnown, at: known } : null,
      notes: node ? noteOf(node) : null,
      editNote: openNoteForm,
      addBrand: node ? openBrand : null,
      // Answered: the scan's next thing the AI isn't sure of opens.
      yes: () => void saveThingName({ node, row }, thing.label || thing.name).then((problem) => {
        if (problem) sayIfNot(problem)
        else if (scan) openNextUnsure(scan.scanId, thing.id)
      }),
      rename,
      remove,
      doubts: thingDoubts(scan, node, row),
      move: node ? startMove : null,
    }),
    foot: viewThingUnsure(thing) || !canEdit() ? [] : [
      ...(node ? [{ id: 'thing-move', word: PICKED_COPY.move, icon: 'move' as const, run: startMove }] : []),
      { id: 'thing-rename', word: VIEW_COPY.rename, icon: 'pencil', run: rename },
      { id: 'thing-remove', word: VIEW_COPY.remove, icon: 'trash-2', look: 'danger', run: remove },
    ],
  }
}

/** A toast in the middle of what the panels leave of the view, over its tools. */
function say(options: ToastOptions): ToastHandle {
  const dock = document.getElementById('view-dock')!
  // The phone's view and an open photo hide the tools. Measured then, the toast would sit above the top of the window: it
  // takes the phone's own place instead, at the foot of the screen.
  const toast = showToast(document, { ...(dock.getClientRects().length > 0 ? { above: dock } : {}), ...options })
  const { left, right } = panels.cover()
  toast.element.style.setProperty('--ed-shift', `${(left - right) / 2}px`)
  return toast
}

/** Says why something didn't save. */
function sayIfNot(problem: string | null): void {
  if (problem) say({ message: problem, kind: 'err' })
}

function openNoteForm(): void {
  const form = document.getElementById('thing-note') as HTMLFormElement
  form.hidden = false
  document.getElementById('edit-notes')!.focus()
}

function openBrand(): void {
  const more = document.getElementById('thing-more') as HTMLDetailsElement
  more.open = true
  document.getElementById('details-input-brand')?.focus()
}

function renameThing(thing: ViewThing): void {
  const about = pickedThing()
  if (!about) return
  askText({
    title: VIEW_COPY.rename,
    label: VIEW_COPY.name,
    value: thing.name,
    action: VIEW_COPY.save,
    missing: 'Give the thing a name.',
    suggestions: [...TAG_MENU_LABELS, ...labelOptions([...panelState().rows.values()].map((row) => row.catalogue)).filter((label) => !TAG_MENU_LABELS.includes(label))],
    save: (name) => saveThingName(about, name),
    // Only a name somebody gave can be taken back.
    ...(thing.named && !thing.byHand ? { other: { word: PICKED_COPY.aiName, run: () => saveThingName(about, null) } } : {}),
  })
}

function staleUndo(): void {
  say({ message: 'The edit has changed. Check the latest edit before undoing.', kind: 'info' })
}

async function removeThing({ node, row }: PickedThing, name: string): Promise<void> {
  const gen = worldGen
  const before = objectUndo.newest()
  const inView = photoInventory.openPhoto !== null
  // A Thing's row is keyed by the Thing. What is hidden is its object in the row's scan, as a removal in the view hides it.
  const gone = { scope: 'object' as const, targetId: row ? itemTargetId(row.item) : '', scanId: row?.item.scanId, visible: false }
  const targetId = node ? stableObjectId(node) : gone.targetId
  const scanId = node ? scanForObject(node)?.manifest.scanId : gone.scanId
  const saved = node ? await hideObject(node) : await queueEditPatch(visibilitySaveKey(gone), gone)
  if (gen !== worldGen) return
  picked = null
  openedRow = null
  if (inView) photoInventory.refresh()
  refreshPanel()
  if (!saved) return
  // A thing's removal is this editor's own edit, which Undo takes back.
  const undo = objectUndo.forToast(before, targetId, scanId ?? null, 'delete', () => void undoObjectEdit(), staleUndo)
  say({ message: thingRemoved(name), kind: 'ok', ...(undo ? { action: { label: VIEW_COPY.undo, run: undo } } : {}) })
}

// ---- moving

/** The corners of what is being moved, in the scene: its measured box, or the box round what is drawn of it. */
function movingCorners(): THREE.Vector3[] | null {
  const target = selectedTransformTarget
  if (!target) return null
  const box = target.userData['scope'] === 'scan-root' ? scansBox([scanForObject(target)?.manifest.scanId ?? '']) : null
  if (box) return boxCorners(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max), new THREE.Matrix4())
  const extent = target.userData['boxExtent'] as Aabb | undefined
  if (extent && hasMeasuredBox(target.userData)) {
    target.updateWorldMatrix(true, false)
    return boxCorners(extent.min, extent.max, target.matrixWorld)
  }
  const drawn = new THREE.Box3().setFromObject(target)
  return drawn.isEmpty() ? null : boxCorners(drawn.min, drawn.max, new THREE.Matrix4())
}

/** Where `target` is when it has a move not saved yet, left by going elsewhere; null when it is where it was saved. */
function unsavedAt(target: THREE.Object3D): number[] | null {
  return stitch?.isUnsaved(target) ? matrixOf(target) : null
}

function startMove(): void {
  const node = pickedThing()?.node
  const scan = node ? scanForObject(node) : null
  if (!node || !scan || !floorHandles || doing || !canEdit()) return
  const onPhoto = photoInventory.openPhoto
  doing = {
    kind: 'move', name: viewThingOf(node).name, scanId: scan.manifest.scanId, scale0: loadedTransforms.get(node)?.scale?.x ?? node.scale.x,
    room: homePicked, ghost: false, from: picked, photo: onPhoto ? { scanId: onPhoto.scanId, frameId: onPhoto.frameId } : null, neighbour: null, plan: planOn,
    start: unsavedAt(node),
    middle: null,
  }
  setMeasuring(null)
  setAddToolActive(false)
  photoInventory.close()
  if (onPhoto) faceThing(node)
  floorHandles.show()
  moveMode?.enter('translate')
  closeSheets()
  updateTransformReadout()
  drawPicked()
}

/** Lines a room up by hand, on the scan it stands on. */
function startRoomLineUp(roomId: string): void {
  const scanId = deskRooms().find((entry) => entry.room.id === roomId)?.scanIds[0]
  if (scanId) startLineUp(scanId)
  else say({ message: PICKED_COPY.notBuilt, kind: 'err' })
}

function startLineUp(scanId: string, visitReference?: string): void {
  if (!canEdit()) return
  const loaded = loadedScans.get(scanId)
  if (!loaded?.loaded || !scanRendered(loaded) || !floorHandles || !stitch) {
    say({ message: PICKED_COPY.notBuilt, kind: 'err' })
    return
  }
  // A move under way stays where it is, not saved, as when another room or thing is opened (endMove).
  endMove('leave')
  const room = homePicked
  const from = picked
  // The other rooms are what it is lined up with.
  goToRoom(null, false)
  selectScan(scanId, false)
  const moving = scansBox([scanId])
  const middle = moving ? loaded.root.worldToLocal(new THREE.Vector3((moving.min[0] + moving.max[0]) / 2, (moving.min[1] + moving.max[1]) / 2, (moving.min[2] + moving.max[2]) / 2)) : null
  doing = {
    kind: 'lineup', name: lineUpName(loaded.manifest), scanId, scale0: 1, room, ghost: stitch.seeThrough(scanId), from, photo: null, neighbour: null, plan: planOn,
    middle,
    start: unsavedAt(loaded.root),
  }
  if (visitReference) doing.visitReference = visitReference
  setPlan(true, false)
  stitch.setSeeThrough(scanId, true)
  if (homeOn) applyLayerVisibility()
  floorHandles.show()
  moveMode?.enter('translate')
  closeSheets()
  readMatch()
  drawPicked()
  const place = placeBox()
  if (!place || !moving) return
  framed = null
  framedCover = panels.cover()
  onResize()
  const both = { min: place.min.map((n, i) => Math.min(n, moving.min[i]!)), max: place.max.map((n, i) => Math.max(n, moving.max[i]!)) } as Box
  glide.to(fitPose(underCut(both), freeLens(), PLAN_UP, FROM_ABOVE_DEG))
}

/** A room is lined up by its name and a scan in none by its own. */
function lineUpName(scan: ScanManifest): string {
  const room = roomNameOf(scan)
  return room === HOME_COPY.noRoom ? scanTitle(scan) : room
}

/** Works out again which room Match would fit this one to: a drag or a nudge ended. */
function readMatch(): void {
  if (doing?.kind !== 'lineup') return
  const scanId = doing.scanId
  const reference = doing.visitReference
  doing.neighbour = overlapped(world?.scans.find((scan) => scan.scanId === scanId) ?? null,
    (scan) => (!reference || scan.scanId === reference) && canMatchTo(scan.scanId))?.room ?? null
  document.getElementById('line-up-match-note')!.textContent = doing.neighbour ? PICKED_COPY.matchFits : PICKED_COPY.matchNeeds
  stitch?.refresh()
}

/**
 * Ends a move: `back` puts the thing where it was and `leave` keeps it where it is, not saved. Going to another room,
 * scan, thing or Place settings leaves it, as does lining a room up, so a move nobody pressed Done or Cancel on stays in
 * the move banner's "moved · not saved" with its Save and Discard, on a computer as on a phone.
 */
function endMove(how: 'back' | 'leave'): void {
  const ended = doing
  if (!ended) return
  const target = selectedTransformTarget
  if (how === 'back') floorHandles?.cancelDrag()
  doing = null
  floorHandles?.hide()
  moveMode?.exit()
  if (how === 'back' && target && stitch?.isUnsaved(target)) {
    // A move left not saved before this one began stays: Cancel takes back this one alone. One with no move left
    // unsaved by now (Discard changes, Save or Reset to calibrated during this move) stays where that put it.
    if (!ended.start) stitch.restore(target)
    else if (ended.kind !== 'lineup' || !stitch.moveAttached(ended.start)) {
      applyMatrix(target, ended.start)
      transformControls?.dispatchEvent({ type: 'objectChange' })
      stitch.refresh()
    }
  }
  if (ended.kind === 'lineup') {
    stitch?.setSeeThrough(ended.scanId, ended.ghost)
    setPlan(ended.plan)
    if (homeOn) applyLayerVisibility()
  }
  drawPicked()
}

/** Cancel and Escape: everything is as it was when the move began. */
function cancelMove(): void {
  const ended = doing
  endMove('back')
  if (ended?.photo) photoInventory.show(ended.photo.scanId, ended.photo.frameId)
  if (ended?.kind !== 'lineup') return
  goToRoom(ended.room, false)
  if (ended.from === 'scan') openScan(ended.scanId, false)
}

/** The thing being moved went from the view, or its place did. */
function letGoOfMove(): void {
  endMove('leave')
}

/**
 * Saves a move. `lost` hears what someone else's change said when this move lost to it. The queue's state can't tell: it
 * reports only once every save queued has answered. Its conflict may be another edit's too.
 */
function saveMove(target: THREE.Object3D, lost: ((note: string) => void) | null = null): Promise<boolean> {
  return editSaves.save(moveKey(target), async () => {
    try {
      await saveSelectedTransform(target)
    } catch (error) {
      if (lost && isEditConflictError(error)) lost(error instanceof Error ? error.message : editConflictNote)
      throw error
    }
  })
}

/**
 * A move Done sent that lost to someone else's change of the same thing or scan (`note`, null when it didn't). Done closed
 * the panel whose line says so, so a toast says it too. A save that failed for another reason stays in the move banner's
 * "not saved".
 */
function sayMoveLost(gen: number, note: string | null): void {
  if (gen === worldGen && note !== null) say({ message: `Not saved. ${note}`, kind: 'err' })
}

/** Done: saves the move and closes the panel. */
async function keepMove(): Promise<void> {
  const ended = doing
  const target = selectedTransformTarget
  if (!ended || !target) return
  const moved = stitch?.isUnsaved(target) === true
  if (ended.kind === 'lineup') {
    finishLineUp(null, moved ? (lost) => saveMove(target, lost) : null)
    return
  }
  const before = objectUndo.newest()
  const undoTo = moved ? stitch?.savedMatrix(target) : undefined
  endMove('leave')
  if (!moved) return
  dropPicked()
  drawPicked()
  const gen = worldGen
  const lost: { note: string | null } = { note: null }
  if (!await savingMove(saveMove(target, (note) => { lost.note = note })) || gen !== worldGen) {
    sayMoveLost(gen, lost.note)
    return
  }
  // A thing seen in other scans moved with it there, which Undo takes back by moving it again (./object-undo.ts).
  // Offline saves may have no server patch. Their local undo must not overwrite a later move.
  const saved = matrixOf(target)
  const undo = objectUndo.forToast(before, stableObjectId(target), ended.scanId, 'move', () => void undoObjectEdit(), staleUndo)
    ?? (objectUndo.newest() === before && undoTo && (() => {
      if (gen !== worldGen || objectUndo.newest() !== before || !scanForObject(target) ||
          matrixOf(target).some((n, i) => n !== saved[i])) return staleUndo()
      applyMatrix(target, undoTo)
      updateTransformReadout()
      if (homeOn) drawHomes()
      void savingMove(saveMove(target))
    }))
  say({ message: thingMoved(ended.name), kind: 'ok', ...(undo ? { action: { label: VIEW_COPY.undo, run: undo } } : {}) })
}

/** The banner says nothing of a move that is on its way. */
async function savingMove(saving: Promise<boolean>): Promise<boolean> {
  movesSaving += 1
  moveMode?.sync()
  try {
    return await saving
  } finally {
    movesSaving -= 1
    moveMode?.sync()
  }
}

/** A room is lined up, by hand (`save`) or with the room a match fitted it to, which the match saved: back to the whole place. */
function finishLineUp(matched: string | null, save: ((lost: (note: string) => void) => Promise<boolean>) | null = null): void {
  const ended = doing
  if (ended?.kind !== 'lineup') return
  endMove('leave')
  if (ended.room !== null) placeHistory.visitRoom(null)
  goToRoom(null, false)
  if (!save && matched === null) return
  const gen = worldGen
  const lost: { note: string | null } = { note: null }
  void savingMove(save ? save((note) => { lost.note = note }) : Promise.resolve(true)).then((saved) => {
    if (!saved || gen !== worldGen) {
      sayMoveLost(gen, lost.note)
      return
    }
    refreshPanel()
    say({
      message: matched === null ? placedByHand(ended.name) : linedUpWith(ended.name, matched),
      kind: 'ok',
      action: { label: VIEW_COPY.undo, run: () => void stitch?.undoLast(ended.scanId).then((problem) => {
        refreshPanel()
        sayIfNot(problem)
      }) },
    })
  })
}

/** An arrow key, or a Nudge button: the phone's Nudge step (10 cm) towards that side of the screen. */
function nudge(way: ScreenWay): void {
  const target = selectedTransformTarget
  const scan = target ? scanForObject(target) : null
  if (!doing || !target || !scan) return
  const by = screenWay(camera.quaternion, doing.kind === 'move' ? scan.root.getWorldQuaternion(new THREE.Quaternion()) : null, way)
  const right = by.right * LINE_UP_NUDGE_M
  const ahead = by.ahead * LINE_UP_NUDGE_M
  if (doing.kind === 'lineup') {
    stitch?.moveAttached(movedBy(matrixOf(target), { shift: { x: right, z: -ahead } }))
    readMatch()
    return
  }
  stepInScan(scan.root, target, { right, ahead })
  transformControls?.dispatchEvent({ type: 'objectChange' })
}

/** Line up's Turn and Nudge buttons, with the phone's words and steps (LINE_UP_COPY, turnStep, LINE_UP_NUDGE_M). */
function initLineUpButtons(): void {
  const words: Readonly<Record<string, string>> = {
    'turn-left': LINE_UP_COPY.turnLeft, 'turn-right': LINE_UP_COPY.turnRight,
    left: LINE_UP_COPY.left, right: LINE_UP_COPY.right, up: LINE_UP_COPY.up, down: LINE_UP_COPY.down,
  }
  const turn = document.querySelector('#picked-lineup > .ed-group > span')
  if (turn) turn.textContent = LINE_UP_COPY.turn
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-line-up]')) {
    const what = button.dataset['lineUp']!
    button.textContent = words[what] ?? button.textContent
    button.addEventListener('click', () => {
      if (what === 'turn-left') turnRoomBy(turnStep('left'))
      else if (what === 'turn-right') turnRoomBy(turnStep('right'))
      else nudge(what as ScreenWay)
    })
  }
}

/**
 * 15° left or right, about the scan's middle as Line up found it, carried with the scan, as the room line-up page turns
 * about its tiles' middle: the room turns where it lies and one turn undoes the other. Not about the point Place by
 * numbers names, which can be metres from the room: the session's start, or the Place's landmark.
 */
function turnRoomBy(yawDeg: number): void {
  const target = selectedTransformTarget
  const middle = doing?.kind === 'lineup' && target ? doing.middle : null
  if (!target || !middle) return
  const at = target.localToWorld(middle.clone())
  stitch?.moveAttached(movedBy(matrixOf(target), { yawDeg, about: { x: at.x, z: at.z } }))
  readMatch()
}

function movePage(): PickedView {
  return {
    page: 'move',
    key: doing!.name,
    title: moveTitle(doing!.name),
    where: MOVE_HINT,
    top: [],
    held: true,
    foot: moveFoot(),
  }
}

function moveFoot(): PickedView['foot'] {
  return [
    { id: 'move-done', word: VIEW_COPY.done, look: 'fill', run: () => void keepMove() },
    { id: 'move-cancel', word: VIEW_COPY.cancel, run: cancelMove },
  ]
}

function lineUpPage(): PickedView {
  document.getElementById('line-up-ghost')!.textContent = `See through ${doing!.name}`
  return { page: 'lineup', key: doing!.scanId, title: lineUpTitle(doing!.name), where: lineUpHint(doing!.name), top: [], held: true, foot: moveFoot() }
}

/** The move page's five numbers follow the thing. One being typed is left alone. */
function syncMoveNumbers(): void {
  const node = selectedTransformTarget
  const root = node ? scanForObject(node)?.root : null
  if (doing?.kind !== 'move' || !node || !root) return
  const numbers = readMoveNumbers(root, node, anchorOf(node), doing.scale0)
  for (const input of document.querySelectorAll<HTMLInputElement>('#move-numbers input')) {
    if (document.activeElement === input) continue
    const which = input.dataset['move'] as MoveNumber
    input.value = String(Number(numbers[which].toFixed(which === 'turn' || which === 'size' ? 1 : 2)) || 0)
  }
}

// ---- a photo, a scan and the place

/** "Not sure (54%)" for a thing the AI isn't sure of, or what it says the thing is. */
function thingLine(thing: ViewThing): string | undefined {
  return viewThingUnsure(thing) ? howSure(thing.confidence ?? 0, true) : thing.description
}

function photoPage(): PickedView | null {
  const photo = photoInventory.page()
  if (!photo) return null
  const at = Date.parse(world?.scans.find((scan) => scan.scanId === photo.scanId)?.capturedAt ?? '')
  document.getElementById('photo-taken-line')!.textContent = photo.taken
  return {
    page: 'photo',
    key: photo.scanId,
    title: photoTitle(photo.number, photo.count),
    where: photoWhere(photo.room, Number.isFinite(at) ? at : null, Date.now()),
    top: [
      { kind: 'group', title: PICKED_COPY.thingsInIt },
      ...(photo.things.length === 0 ? [{ kind: 'text' as const, text: PICKED_COPY.nothingInIt }] : photo.things.map(({ node }) => {
        const thing = viewThingOf(node)
        return {
          kind: 'row' as const, key: thing.id, title: thingPanelTitle(thing), ...(thingLine(thing) ? { sub: thingLine(thing)! } : {}),
          photo: () => thingPicture(node),
          // Its name on the photo lights up, as when it is pressed there.
          run: () => {
            selectEditableObject(node)
            photoInventory.refresh()
          },
        }
      })),
      ...(photo.positioned ? [
        { kind: 'group' as const, title: PICKED_COPY.in3d },
        { kind: 'row' as const, key: 'look', title: PICKED_COPY.whereTaken, sub: PICKED_COPY.whereTakenMore, action: { id: 'photo-look', word: PICKED_COPY.look, run: photo.look } },
        { kind: 'fade' as const, label: PICKED_COPY.seeThrough, value: photo.fade, set: photo.setFade },
      ] : []),
    ],
    foot: [],
  }
}

/** A scan by the name a person gave it, else by when it was made, else by its file's name: the title its Scans row has. */
function scanTitle(scan: ScanManifest): string {
  const at = Date.parse(scan.capturedAt ?? '')
  return ownScanName(scan, scanNameAbout(scan)) ?? (Number.isFinite(at) ? scanWhen(at, Date.now()) : scan.name || scan.filename)
}

/**
 * What a scan is called where it is named away from its own page and its room's list (the job list, the Move banner, the
 * Mac's splat panel, an anchor pin): its own name, else its room's, else when it was made, else what it is stored under
 * (shownScanName).
 */
function scanShownName(scan: ScanManifest): string {
  const at = Date.parse(scan.capturedAt ?? '')
  return shownScanName(scan, scanNameAbout(scan), Number.isFinite(at) ? scanWhen(at, Date.now()) : null)
}

/**
 * What tells whether a scan's name is its own (ownScanName). One is the name of the room it is in, as its Place has it:
 * a scan sent from the phone's upload page or tripod is named after it. The other is whether a person saved the name.
 */
function scanNameAbout(scan: ScanManifest): ScanNameAbout {
  return aboutScanName(scan, world?.editPatches, currentProject?.areas)
}

let closeWalk: (() => void) | undefined
async function reviewWalk(scanId:string, layer: WalkLayer) {
  const project = world
  const scan = project?.scans.find(s=>s.scanId === scanId)
  if (!project || !scan || !canReviewWalk(scan) || accessToken || scansRefused) return
  const scope = placeWriteScope
  const { sessionId, filename, projectId } = scan
  const current = () => world === project && placeIsRead() && !accessToken && !scansRefused &&
    scope === placeWriteScope && !!scope?.current() && companionLoaded === worldGen &&
    project.scans.includes(scan) && scan.scanId === scanId && scan.sessionId === sessionId &&
    scan.filename === filename && scan.projectId === projectId
  const {openWalk} = await import('./walk-review.ts')
  if (!current()) return
  closeWalk?.()
  closeWalk = openWalk({
    onClose: () => { closeWalk = undefined },
    scan, slug: project.shareSlug, jobs: project.jobs, walks: project.scans, current, file: fetchScanFile,
    name: (walk, otherwise) => shownScanName(walk, scanNameAbout(walk), otherwise),
    api: (path, init) => fetch(withAccessToken(path), { ...init, redirect: 'error' }),
  },layer)
}

function scanPage(): PickedView | null {
  const current = world
  const scan = current?.scans.find((one) => one.scanId === selectedScanId)
  if (!current || !scan) return null
  const linedUp = scanLinedUp(scan, current)
  const doubts = objectDoubts(scan.scanId).filter((doubt) => doubt.findings.some((finding) => finding.severity !== 'info')).length
  const here = loadedScans.get(scan.scanId)?.loaded === true
  const room = roomNameOf(scan)
  // Another scan's name and notes don't stay open under this one.
  const open = document.querySelector<HTMLElement>('#scan-details-form .scan-details-form')
  if (open && open.dataset['scan'] !== scan.scanId) open.remove()
  // The name a person gave it: a session id, a walk's file name or its room's name isn't one (ownScanName).
  document.getElementById('scan-details-now')!.textContent = [ownScanName(scan, scanNameAbout(scan)), scan.notes].filter(Boolean).join('. ')
  drawScanRooms(scan)
  document.getElementById('review-walk')!.hidden=!!accessToken || scansRefused || !canReviewWalk(scan)
  document.getElementById('scan-line-up')!.hidden = !here
  // The scan's own file, which a splat, a 4D person or placed objects drawn with no GLB don't make (ensureScanRootInWorld).
  document.getElementById('scan-download-glb')!.hidden = loadedScans.get(scan.scanId)?.glb !== true
  document.getElementById('solid-home-download')!.hidden = !loadedScans.get(scan.scanId)?.loaded || planOf(scan.scanId).plan.walls.length === 0
  return {
    page: 'scan',
    key: scan.scanId,
    title: scanTitle(scan),
    where: scanWhereLine(room === HOME_COPY.noRoom ? null : room, inventoryItems(scan.scanId).length),
    top: [
      { kind: 'pills', pills: [
        linedUp ? { word: ROOM_COPY.linedUp, look: 'ok' } : { word: ROOM_COPY.notLinedUp, look: 'warn' },
        ...(doubts > 0 ? [{ word: thingsToCheck(doubts, canEdit()), look: 'warn' as const, run: () => checkNextObject(scan.scanId) }] : []),
      ] },
      ...(here ? [] : [{ kind: 'text' as const, text: PICKED_COPY.notBuilt }]),
      // Name and notes has them where they can be changed.
      ...(!canEdit() && scan.notes?.trim() ? [{ kind: 'text' as const, text: scan.notes.trim() }] : []),
      ...(stages ? makeParts({
        rows: makeRows(stages, current.jobs, { scanId: scan.scanId, filename: scan.filename, name: null, capturedAt: null, things: null, upload: null, built: here, file: scanFileReady(scan, current.jobs) }, walkWithoutPhotos(scan)),
        server: roomServerName(),
        canEdit: canEdit(),
        now: Date.now(),
        madeAt: (kind) => madeAt(kind, current.jobs, scan.scanId),
        shown: (kind) => madeShown(kind, scan.scanId),
        make: (row) => void makeMore(row),
        show: (kind) => showMade(kind, scan.scanId),
        fromPictures: fromPictures(scan),
        scanAgain: () => scanRoomAgain(scan.scanId),
      }) : []),
      { kind: 'group', title: PICKED_COPY.thisScan },
    ],
    foot: !canEdit() ? [] : [{ id: 'scan-delete', word: ROOM_COPY.deleteScan, icon: 'trash-2', look: 'danger', run: () => void removeScanFromServer(scan, scanTitle(scan)) }],
  }
}

/** Queues what makes one of them from the picked scan. */
async function makeMore(row: MakeRow): Promise<void> {
  try {
    if (row.kind === 'floorPlan') await queueFloorPlanJob()
    else if (row.job) await queueJob(row.job)
    renderWorldPanel()
    setTimeout(() => void refreshJobs(), 1000)
  } catch (error) {
    // A refusal is thrown as the server's sentence (refusalError, queueJob), with no JSON left for plainServerError to read.
    sayIfNot(error instanceof JobRequestUnsent && error.signIn ? unsentLine(roomServerName(), error)
      : error instanceof JobRequestRefused && error.serverSaid ? error.message : plainServerError(error, `${cantReach(roomServerName())} ${ROOM_COPY.notSaved}`))
  }
  refreshPanel()
}

function madeShown(kind: MakeKind, scanId: string): boolean {
  switch (kind) {
    case 'model': return lingbotShowPoints && lingbotOverlays.has(scanId)
    case 'photoReal': return trainedSplatShown(scanId)
    case 'floorPlan': return planOn
    default: return scanPanopticLayers.has(scanId) ? panopticVisible : scanDetectVisible
  }
}

/** Show and Hide beside what was made: the same switches as Show's and Advanced's. */
function showMade(kind: MakeKind, scanId: string): void {
  const on = !madeShown(kind, scanId)
  const tick = (id: string): void => {
    const box = document.getElementById(id) as HTMLInputElement | null
    if (box) box.checked = on
  }
  if (kind === 'model' || kind === 'photoReal') void setLook(on ? kind : 'dots')
  else if (kind === 'floorPlan') showFloorPlan(scanId, on)
  else if (scanPanopticLayers.has(scanId)) {
    setPanopticVisible(on)
    tick('panoptic-objects-toggle')
  } else {
    setScanDetectVisible(on)
    tick('splat-detect-toggle')
  }
  refreshPanel()
}

/** The rooms a scan can be put in, with its own chosen. */
function drawScanRooms(scan: ScanManifest): void {
  const select = document.getElementById('scan-room') as HTMLSelectElement
  const { rooms, floors } = panelState()
  const names = roomNamesByFloor(rooms, floors)
  names.delete(NO_ROOM_ID)
  const words = [{ id: '', name: HOME_COPY.noRoom }, ...Array.from(names, ([id, name]) => ({ id, name }))]
  const drawn = JSON.stringify([scan.scanId, words])
  if (select.dataset['drawn'] !== drawn) {
    select.dataset['drawn'] = drawn
    select.replaceChildren(...words.map(({ id, name }) => new Option(name, id)))
  }
  select.value = scan.areaId && names.has(scan.areaId) ? scan.areaId : ''
  select.disabled = !currentProject
}

/**
 * Files a scan under another room and resolves with why it didn't, or null. One measured against another reference is
 * asked about first (./frame-mismatch.ts).
 */
function putScanInRoom(scanId: string, areaId: string | null): Promise<string | null> {
  return savingSetting(() => sendScanToRoom(scanId, areaId))
}

async function sendScanToRoom(scanId: string, areaId: string | null): Promise<string | null> {
  const place = currentProject
  if (!place) return ROOM_COPY.notSaved
  const area = place.areas?.find((one) => one.areaId === areaId)
  const answer = await sendUnlessReferencesDiffer(
    (acceptFrameMismatch) => fetch(withAccessToken(`/projects/${encodeURIComponent(place.projectId)}/scans/${encodeURIComponent(scanId)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
      body: JSON.stringify({ floorId: area?.floorId ?? null, roomId: area?.roomId ?? null, areaId, ...(acceptFrameMismatch ? { acceptFrameMismatch } : {}) }),
    }),
    (message) => confirm(assignQuestion(message)),
  )
  const problem = answer?.ok ? null : !answer ? ASSIGN_NEEDS_CONNECTION : refusedForGood(answer.status) ? REFUSED_COPY : ROOM_COPY.notSaved
  // Another place is open now: its rooms stay as they are, but how this one went is still said.
  if (currentProject?.projectId !== place.projectId) return problem
  if (answer?.ok) {
    for (const scan of [world?.scans.find((one) => one.scanId === scanId), loadedScans.get(scanId)?.manifest]) {
      if (!scan) continue
      if (areaId) scan.areaId = areaId
      else delete scan.areaId
    }
    drawHomeLabels()
    await refreshWorldScans()
  }
  refreshPanel()
  return problem
}

function placePage(): PickedView {
  const place = currentProject
  const set = (id: string, words: string): void => { document.getElementById(id)!.textContent = words }
  // The rooms the left panel lists, the ones nobody has scanned yet included. Home on the phone lists only scanned ones.
  const rooms = panelState().rooms.filter((room) => room.id !== NO_ROOM_ID).length
  const marks = place ? placeMarks(place, world) : null
  const fixes = world ? suggestedFixes(world) : 0
  const parent = place?.parentProjectId ? knownProjects.find((one) => one.projectId === place.parentProjectId)?.name ?? place.buildingName : undefined
  const earlier = place?.georeferenceHistory?.length ?? 0
  set('place-name-now', place?.name ?? '')
  set('place-address-now', place?.address?.trim() || PLACE_SETTINGS_COPY.notSet)
  set('place-map-now', place?.georeference || place?.geoPose ? PLACE_SETTINGS_COPY.placed : PLACE_SETTINGS_COPY.notOnTheMap)
  set('place-bigger-now', parent ?? PLACE_SETTINGS_COPY.none)
  set('place-rooms-now', roomsText(rooms))
  set('place-marks-now', marks ? marksText(marks.count, marks.room) : PLACE_SETTINGS_COPY.none)
  set('place-fixes-now', fixes > 0 ? String(fixes) : PLACE_SETTINGS_COPY.none)
  set('place-history-now', earlier === 0 ? PLACE_SETTINGS_COPY.none : `${earlier} earlier ${earlier === 1 ? 'spot' : 'spots'} on the map.`)
  document.getElementById('place-fixes-none')!.hidden = fixes > 0
  const kind = document.getElementById('place-kind') as HTMLSelectElement
  const word = place ? typeWord(place) : null
  kind.replaceChildren(...[...(word ? [] : [PLACE_SETTINGS_COPY.notSet]), ...Object.keys(PLACE_KIND_BY_WORD)].map((one) => new Option(one, one)))
  kind.value = word ?? PLACE_SETTINGS_COPY.notSet
  // Scans that are in no place have nothing to set.
  for (const id of ['place-name', 'place-address', 'place-bigger', 'place-marks']) document.getElementById(id)!.hidden = !place
  kind.closest<HTMLElement>('.ed-line')!.hidden = !place
  // The rows that change the place are `data-edit`. A link that can't change it reads what they say, as the phone's page has
  // them (src/ui/fp/place-details.ts), and the location's numbers can't be typed over.
  for (const field of document.querySelectorAll<HTMLInputElement>('#georeference-section input')) field.readOnly = !canEdit()
  const known = !canEdit() && place ? [{ kind: 'facts' as const, rows: [
    { label: PLACE_SETTINGS_COPY.name, value: place.name },
    { label: PLACE_SETTINGS_COPY.type, value: word ?? PLACE_SETTINGS_COPY.notSet },
    { label: PLACE_SETTINGS_COPY.address, value: place.address?.trim() || PLACE_SETTINGS_COPY.notSet },
    { label: PLACE_SETTINGS_COPY.bigger, value: parent ?? PLACE_SETTINGS_COPY.none },
    { label: PLACE_SETTINGS_COPY.rooms, value: roomsText(rooms) },
  ] }] : []
  return {
    page: 'place',
    key: place?.projectId ?? '',
    title: PLACE_SETTINGS_COPY.title,
    where: place?.name ?? world?.name ?? '',
    top: known,
    foot: canEdit() && place && canDeletePlace(place) ? [{ id: 'place-delete', word: PLACE_SETTINGS_COPY.deletePlace, icon: 'trash-2', look: 'danger', run: () => void removePlace(place) }] : [],
  }
}

function renamePlace(): void {
  if (!currentProject) return
  askText({
    title: PLACE_SETTINGS_COPY.name,
    label: PLACE_SETTINGS_COPY.name,
    value: currentProject.name,
    action: PLACE_SETTINGS_COPY.save,
    missing: PLACE_SETTINGS_COPY.nameMissing,
    maxLength: 120,
    save: (name) => editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name })),
  })
}

function editPlaceAddress(): void {
  const address = currentProject?.address?.trim() ?? ''
  if (!currentProject) return
  askText({
    title: PLACE_SETTINGS_COPY.address,
    label: PLACE_SETTINGS_COPY.address,
    value: address,
    action: PLACE_SETTINGS_COPY.save,
    missing: 'Type the address.',
    maxLength: 300,
    save: (text) => editPlace(UNDO_COPY.placeAddress, (base) => ({ ...base, address: text })),
    ...(address ? { other: { word: 'No address', run: () => editPlace(UNDO_COPY.placeAddress, ({ address: _address, ...base }) => base) } } : {}),
  })
}

async function removePlace(place: Project): Promise<void> {
  const yes = await askSheet({
    title: deletePlaceTitle(place.name),
    lines: [deletePlaceBody(roomServerName())],
    confirm: PLACE_SETTINGS_COPY.deletePlace,
    cancel: ROOM_COPY.keepIt,
    danger: true,
  })
  if (yes !== true || currentProject?.projectId !== place.projectId) return
  const store = new ProjectStore()
  const result = await deletePlace(
    place.projectId,
    (method, path) => (currentProject?.projectId === place.projectId
      ? fetch(withAccessToken(path), { method, headers: noQueueHeaders() }).catch(() => null)
      : Promise.resolve(null)),
    // The marks this browser took for it and hasn't sent.
    async () => {
      await store.open()
      const owner = await primeDestination()
      return !owner || await store.getPendingFrame(place.projectId) !== null || !destinationCurrent(owner)
    },
  )
  if (!result.ok) {
    say({ message: placeNotDeletedText(place.name, result.reason), kind: 'err' })
    return
  }
  await store.forgetProjectMirror(place.projectId).catch(() => undefined)
  picked = null
  say({ message: placeDeletedText(place.name), kind: 'ok' })
  const next = projectLocations.find((one) => one.projectId !== place.projectId)
  if (next) {
    // In the deleted place's entry, so Back doesn't return to it.
    placeHistory.replace(next.projectId)
    openPlace(next.projectId)
  } else leavePage(() => location.assign(location.pathname))
}

/** The panel's own controls: what its forms don't bind themselves. */
function mountPickedPanel(): void {
  pickedPanel = createPickedPanel(document)
  // Crossing into a phone layout collapses the drawer. Keep a way back to
  // the selected scan and its open inspection, even after a rotation.
  window.matchMedia(SHEET_LAYOUT_QUERY).addEventListener('change', schedulePicked)
  tagMenu = createTagMenu(document.getElementById('thing-tags')!, (fields) => {
    const node = pickedThing()?.node
    return node ? saveObjectFields(node, fields) : Promise.resolve(false)
  })
  const on = (id: string, run: () => void): void => document.getElementById(id)!.addEventListener('click', run)
  on('details-collapse-btn', () => { if (!sheetLayout()) letGoOfPicked() })
  on('thing-by-numbers', () => {
    startMove()
    if (sheetLayout()) panels.setRight(true)
  })
  on('review-walk', () => { if (selectedScanId) void reviewWalk(selectedScanId,'photo') })
  on('scan-results', () => {
    const chosen = world?.scans.find(candidate => candidate.scanId === selectedScanId)
    if (!chosen) return
    const gen = worldGen
    closeResults?.()
    closeResults = showScanResults({
      scan: chosen,
      name: scanTitle(chosen),
      current: () => gen === worldGen && selectedScanId === chosen.scanId &&
        !!world?.scans.some(s => s.scanId === chosen.scanId && s.filename === chosen.filename && s.sessionId === chosen.sessionId),
      privateView: () => !accessToken && !scansRefused,
      read: fetchScanFile,
      api: (url, init) => fetch(withAccessToken(url), init),
      open: target => {
        if (target === 'photos' || target === 'things') return switchSidebarTab(target)
        pickPage('scan', true)
        const control = document.getElementById(target === 'studio' ? 'job-type'
          : target === 'plan' ? 'floor-plan-section' : 'splat-toolbox-section')
        if (!control) return
        for (let fold = control.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null)
          fold.open = true
        const focus = control.matches('details') ? control.querySelector('summary') : control
        focus?.focus({ preventScroll: true })
        focus?.scrollIntoView({ block: 'start' })
      },
    })
  })
  on('scan-details', () => { if (selectedScanId) void openScanDetailsForm(document.getElementById('scan-details-form')!, selectedScanId) })
  on('scan-line-up', () => { if (selectedScanId) startLineUp(selectedScanId) })
  on('scan-on-map', () => { if (selectedScanId) void openScanPlacement(selectedScanId) })
  on('solid-home-download', () => {
    if (selectedScanId) void downloadSolidHome(selectedScanId)
  })
  on('scan-download-glb', () => {
    const scan = world?.scans.find((one) => one.scanId === selectedScanId)
    if (scan) void downloadRoom(scan)
  })
  on('place-name', renamePlace)
  on('place-address', editPlaceAddress)
  on('place-rooms', () => {
    letGoOfPicked()
    goToRoom(null)
    switchSidebarTab('rooms')
  })
  document.getElementById('scan-room')!.addEventListener('change', (event) => {
    const scanId = selectedScanId
    if (!scanId) return
    const place = currentProject?.projectId
    const areaOf = (): string | null => world?.scans.find((scan) => scan.scanId === scanId)?.areaId ?? null
    const before = areaOf()
    const chosen = (event.target as HTMLSelectElement).value || null
    const file = (): Promise<void> => putScanInRoom(scanId, chosen).then((problem) => {
      sayIfNot(problem)
      // Undo and Try again belong to the Place on screen: filed after a switch to another one, the scan's Undo would
      // file it there.
      if (currentProject?.projectId !== place) return
      settingAnswered(`scan-room:${scanId}`, problem, file)
      if (problem) return
      // The scan goes back only while it is still in the room chosen here.
      objectUndo.putBack(UNDO_COPY.scanRoom, () => (currentProject?.projectId === place && areaOf() === chosen
        ? putScanInRoom(scanId, before)
        : Promise.resolve(SETTING_CHANGED_SINCE)))
      renderObjectUndo()
    })
    void file()
  })
  document.getElementById('place-kind')!.addEventListener('change', (event) => {
    const placeKind = PLACE_KIND_BY_WORD[(event.target as HTMLSelectElement).value]
    if (placeKind) void editPlace(UNDO_COPY.placeType, (base) => ({ ...base, placeKind })).then(sayIfNot)
  })
  for (const input of document.querySelectorAll<HTMLInputElement>('#move-numbers input')) {
    input.addEventListener('change', () => {
      const node = selectedTransformTarget
      const root = node ? scanForObject(node)?.root : null
      if (doing?.kind === 'move' && node && root && input.value.trim() !== '' && Number.isFinite(input.valueAsNumber)) {
        writeMoveNumber(root, node, () => anchorOf(node), doing.scale0, input.dataset['move'] as MoveNumber, input.valueAsNumber)
        transformControls?.dispatchEvent({ type: 'objectChange' })
      } else syncMoveNumbers()
    })
    // Enter reads as "there" and the number shown is then the one it has.
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur() })
    input.addEventListener('blur', syncMoveNumbers)
  }
  initLineUpButtons()
  // The scan moved by a number: what it lies over may have changed.
  for (const type of ['change', 'click']) document.getElementById('line-up-numbers')!.addEventListener(type, readMatch)
  const advanced = document.getElementById('thing-advanced') as HTMLDetailsElement
  advanced.addEventListener('toggle', () => sceneAuthoring.tab(advanced.open))
  transformControls?.addEventListener('dragging-changed', (event) => { if (!event.value) readMatch() })
  void serverReport(apiBase(), (input, init) => fetch(withAccessToken(String(input)), init)).then((report) => {
    stages = readServerStages(report)
    ifcExport = readIfcExport(report)
    showMaskAvailability(document.getElementById('grounded-sam2-options')!, report)
    refreshPanel()
    if (ifcExport === false && floorPlanPanelScanId) void refreshFloorPlanPanel(floorPlanPanelScanId)
  }, () => { /* With no answer there is nothing to offer. */ })
}

const ARROWS: Readonly<Record<string, ScreenWay>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
// The arrow keys move what is being moved and go to the next photo and the one before.
window.addEventListener('keydown', (event) => {
  const way = ARROWS[event.key]
  if (!way || !DESK_ON || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event)) return
  if ((event.target as Element | null)?.closest?.('[role="tablist"], [role="separator"], details[open] > summary, .ed-pop')) return
  if (doing) nudge(way)
  else if (photoInventory.openPhoto && (way === 'left' || way === 'right')) photoInventory.stepBy(way === 'left' ? -1 : 1)
  else return
  event.preventDefault()
})

/** The floor the view and the plan show, in a place with two or more. */
let deskFloor: string | null = null

// Room links, never camera altitude, decide which floor can show each scan. Replace the
// index on a Place refresh even when the floor id survives a room reassignment.
let deskLevels = new Map<string, string | null>()
function outsideDeskFloor(scan: ScanManifest): boolean {
  if (!DESK_ON || deskFloor === null) return false
  return (deskLevels.get(scan.areaId ?? NO_ROOM_ID) ?? NO_FLOOR) !== deskFloor
}

function initialFloor(scan: ScanManifest | null): string | null {
  const { floors, rooms } = panelState()
  deskLevels = new Map(rooms.map((room) => [room.id, room.floor]))
  if (!floors.length) return null
  const target = scan ? deskLevels.get(scan.areaId ?? NO_ROOM_ID) ?? deskLevels.get(NO_ROOM_ID) : null
  const here = homePicked === null ? null : deskLevels.get(homePicked)
  const kept = floors.find((floor) => floor.id === deskFloor)?.id
  return target ?? here ?? kept ?? newestFloor() ?? floors[0]!.id
}

function showFloor(id: string | null, refresh = false): void {
  const moved = deskFloor !== id
  if (!moved && !refresh) return
  deskFloor = id
  if (!refresh) deskLevels = new Map(panelState().rooms.map((room) => [room.id, room.floor]))
  const manifests = new Map(world?.scans.map((scan) => [scan.scanId, scan]))
  for (const loaded of loadedScans.values()) {
    loaded.offFloor = outsideDeskFloor(manifests.get(loaded.manifest.scanId) ?? loaded.manifest)
    loaded.root.visible = scanRendered(loaded)
  }
  applyLayerVisibility()
  drawHomeLabels()
  const box = moved && homePicked === null ? placeBox() : null
  if (box) lookAt(box)
}

document.getElementById('btn-room-home')!.addEventListener('click', () => goToRoom(null))

/** Whether a key is being typed into something, or belongs to a dialog. */
function typing(event: KeyboardEvent): boolean {
  return Boolean((event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="dialog"], dialog'))
}

// Escape goes back one step: the open menu, the tool, what is picked, the photo, Plan, then the room. The menus and the
// tools have their own listeners and a tool has switched itself off by the time the last one hears the key. So what is on
// is read first.
let escapeIsFree = false
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  escapeIsFree = !typing(event) && !measure.active && !areaMeasure.active && !addTool.active && !moveMode?.active
}, { capture: true })
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !escapeIsFree || event.defaultPrevented || !DESK_ON || panels.letGo()) return
  if (pickedPage() !== null) letGoOfPicked()
  else if (planOn) setPlan(false)
  else if (homePicked !== null) goToRoom(null)
})

/** The place the editor last gave its first view. A scan that comes or goes loads it again, and the view stays as it was. */
let firstViewOf: string | null | undefined

/**
 * The editor's scans are drawn: the rooms get their names, and the one the address names is gone to. `kept` is a picked
 * scan: it is shown on its floor, which need not be the floor of the room scanned last, and framed. `framed` says the load
 * framed a scan already: one of this place the address named, or what was picked while the scans loaded, which stays.
 */
function deskReady(kept: string | null, framed: boolean): void {
  if (!DESK_ON) return
  const asked = requestedRoomId
  requestedRoomId = null
  const first = firstViewOf !== activeProjectId
  firstViewOf = activeProjectId
  refreshPanel()
  const scan = kept === null ? undefined : world?.scans.find((one) => one.scanId === kept)
  showFloor(initialFloor(scan ?? null), true)
  // Framed after the floor, whose switch frames the whole place.
  const box = scan && loadedScans.get(scan.scanId)?.loaded ? scansBox([scan.scanId]) : null
  // The first view of a place is all of it, at once, rooms or none, unless a scan is picked or the load framed one. A room
  // opened while the scans were on their way stays open, and the view goes to it now that they are in.
  // Place settings or a photo opened meanwhile stays open too.
  const page = pickedPage()
  const keepPage = page === 'place' || page === 'photo'
  if (asked && panelState().rooms.some((room) => room.id === asked)) goToRoom(asked, false, keepPage)
  else if (box) lookAt(box)
  else if (first && !framed) goToRoom(homePicked, false, keepPage)
  glide.finish()
  viewSlide.finish()
  onResize()
}

/** The floor of the room scanned last. */
function newestFloor(): string | null {
  const rooms = panelState().rooms.filter((room) => room.floor !== null && room.scannedAt !== null)
  return rooms.sort((a, b) => b.scannedAt! - a.scannedAt!)[0]?.floor ?? null
}

/** A room's own 3D view, or its line-up page (A26): on its newest scan, as Home's Look around opens one room. */
function openHomeRoom(id: string, lineUp: boolean): void {
  const room = homeRooms().find((candidate) => candidate.id === id)
  if (!room?.latestScanId || !activeProjectId) return
  const next = new URLSearchParams({ project: activeProjectId, scan: room.latestScanId })
  if (lineUp) next.set('edit', '1')
  leavePage(() => location.assign(`${location.pathname}?${next.toString()}`))
}

/** The place plan: the drawn rooms' tiles at one scale, each with its things. */
function homePlanView(): { rooms: PlacedRoom[] } | null {
  const rooms: Array<{ id: string, name: string, floor: RoomFloor, scanIds: string[] }> = []
  for (const { room, scanIds } of homeViewRooms()) {
    if (homeHidden.has(room.id)) continue
    const floor = roomFloorOf(pointsOf(scanIds), measuredShape(scanIds))
    if (floor) rooms.push({ id: room.id, name: room.name, floor, scanIds })
  }
  if (rooms.length === 0) return null
  return { rooms: roomsApart(placePlanRooms(squareRooms(rooms))) }
}

function homeViewHost(): HomeViewHost {
  return {
    rooms: () => homeViewRooms().map((entry) => entry.room),
    things: () => {
      const rooms = homeViewRooms()
      if (rooms.some((entry) => entry.room.things === null)) return null
      return rooms.reduce((sum, entry) => sum + (entry.room.things ?? 0), 0)
    },
    notLinedUp: () => {
      const first = placeModel().tray[0]
      return first ? homeViewRoom(first) : null
    },
    apart: homeRoomsApart,
    openRoom: (id) => openHomeRoom(id, false),
    lineUp: (id) => openHomeRoom(id, true),
    roomShown: (id) => !homeHidden.has(id),
    showRoom: (id, on) => {
      if (on) homeHidden.delete(id)
      else homeHidden.add(id)
      if (!on && homePicked === id) homePicked = null
      scopeToRoom()
      drawRoomTiles()
      decorateRoomChips()
      drawHomeLabels()
    },
    plan: homePlanView,
  }
}

function roomReady(): void {
  if (!roomView) return
  roomArea = findRoomArea()
  scopeToRoom()
  if (groundGrid) groundGrid.visible = roomLayers.floorGrid
  setScanSplatVisible(false)
  for (const type of ['cameraPath', 'cameraFrustums', 'rgbFrames', 'floor', 'depth'] as const) {
    if (globalLayerVisible[type]) setLayerVisible(type, false)
  }
  drawRoomTiles()
  decorateRoomChips()
  const newest = newestRoomScan()
  if (newest) void ensureFloorPlanFiles([newest.manifest.scanId, ...(HOME_VIEW_ON ? homeViewRooms().flatMap(({ scanIds }) => scanIds) : [])])
  drawHomeLabels()
  roomView.ready()
  // After its cards are up, so the room is framed in what they leave free.
  frameRoom()
  if (roomIntent.kind === 'thing') openIntentThing(roomIntent.objectId)
  else if (roomIntent.kind !== 'look') startRoomPlacing()
}

/**
 * The thing Home's Things or search opened the view on (A23, 0013): its tag id in the scan named. Its sheet
 * opens as a tap on its chip opens it. A thing the room's scans don't hold leaves the room as it is.
 */
function openIntentThing(objectId: string): void {
  if (!roomView) return
  // The inventory row's id is `<scan>:<tag id>:lod` (rowObjectId), as the editor names the tag under a scan's level of
  // detail. A tag with no level of detail is `<scan>:<tag id>`.
  const scanId = query.get('scan') ?? ''
  const wanted = new Set([objectId, `${scanId}:${objectId}`, `${scanId}:${objectId}:lod`])
  const label = labels.find((candidate) => {
    const target = candidate.target ?? candidate.object
    if (!target || (candidate.scanId && !roomScanIds.has(candidate.scanId))) return false
    return wanted.has(stableObjectId(target))
  })
  const target = label ? label.target ?? label.object : null
  if (!target) return
  selectEditableObject(target, false)
  roomView.openThing(viewThingOf(target))
}

/** Place it or Add a thing, as the Room page asked. */
function startRoomPlacing(): void {
  if (!roomView) return
  const intent = roomIntent
  if (intent.kind !== 'place') {
    roomView.placing({ name: null, photo: null })
    return
  }
  roomView.placing({ name: intent.name ? thingTitle(intent.name) : null, photo: placingPhoto(intent.objectId) })
}

/**
 * The photo the Room page showed for a thing whose spot wasn't found: its inventory row's keyframe, cropped round it as
 * the page crops it (0011), at the plate's 56 px.
 */
async function placingPhoto(objectId: string): Promise<PlacingPhoto | null> {
  if (!activeProjectId) return null
  const rows = await readPlaceInventory(activeProjectId, (input, init) => fetch(withAccessToken(String(input)), init))
  const photo = rows?.find((row) => rowObjectId(row.id, row.scanId) === objectId)?.photo
  const url = photo ? await fetchPicture(withAccessToken(photo.url)) : null
  if (!photo || !url) return null
  roomPhotoUrls.push(url)
  return { url, crop: photoCrop(photo, PLATE_PHOTO_PX, PHOTO_CROP_SHARE) }
}

/**
 * Share (A29, 0015) from the 3D view: on the room's newest scan, or on the place from Home in 3D. A page opened by a link
 * asks with that link's key, and the server's answer says whether it may change the place.
 */
/** Share (A29, ../ui/fp/share.ts). Loaded when it is first asked for. */
function openShareSheet(from: Pick<ShareHost, 'scanId' | 'askHref'>, stack?: BackStack): void {
  // While a switch waits for its record (or after it failed) `world` is the Place left, whose links would go out under
  // the new Place's name. A page that names no Place reads its world with none (placeRead null), so it still shares.
  if (!world || placeRead !== activeProjectId) return
  const { shareSlug } = world
  const serverUrl = new URL(apiUrl('/'), location.href).href
  const gen = worldGen
  void import('../ui/fp/share').then(({ openShare }) => {
    if (gen !== worldGen || world?.shareSlug !== shareSlug || placeRead !== activeProjectId) return
    openShare(document, {
      ...from,
      projectId: activeProjectId ?? '',
      world: shareSlug,
      placeName: homePanelHost.placeName(),
      serverName: roomServerName(),
      serverUrl,
      canEdit: canEdit(),
      token: accessToken,
      // Never queued (ShareHost): a key or a job the service worker sent later is one nobody holds or follows. Its
      // address would also keep the link's key in the phone's queue.
      request: (method, path, body) => fetch(withAccessToken(path), {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...noQueueHeaders() },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).catch(() => null),
      signIn: signInHere,
    }, stack)
  }).catch(() => say({ message: cantReach(roomServerName()), kind: 'err' }))
}

function shareFromView(): void {
  if (currentProject) openShareSheet({ scanId: HOME_VIEW_ON ? null : newestRoomScan()?.manifest.scanId ?? query.get('scan') })
}

function mountRoomViewHost(): void {
  if (!ROOM_VIEW_ON) return
  document.body.classList.add('page-scan', 'room-view-body')
  const host: RoomViewHost = {
    roomName: () => roomArea?.name ?? findRoomArea()?.name ?? '',
    placeName: () => currentProject?.name ?? null,
    serverName: roomServerName,
    canEdit,
    // A scan in no room is on the page of the place's scans with no room, as Home lists it. Home in 3D's Back is Home.
    back: () => leavePage(() => location.assign(HOME_VIEW_ON ? '/' : roomPageHref(activeProjectId ?? '', roomArea?.areaId ?? NO_ROOM_ID))),
    share: shareFromView,
    retry: () => void loadWorldProject(),
    recenter: frameRoom,
    turnUp: turnRoomUp,
    modes: () => ({
      model: [...roomScanIds].some((id) => lingbotOverlays.get(id)?.manifest.status === 'ok'),
      photoReal: [...roomScanIds].some((id) => Boolean(scanSplatLayers.get(id)?.loaded)),
    }),
    setMode: (mode) => {
      setLingBotPointsVisible(mode === 'model')
      setScanSplatVisible(mode === 'photoReal')
      setLayerVisible('points', mode !== 'photoReal')
    },
    layer: (key) => roomLayers[key],
    setLayer: (key, on) => {
      roomLayers[key] = on
      if (key === 'things') {
        setLayerVisible('labels', on)
      } else if (key === 'names') {
        document.body.classList.toggle('room-view-no-names', !on)
      } else if (key === 'floorTiles') {
        if (roomTileGroup) roomTileGroup.visible = on
      } else if (key === 'path') {
        setLayerVisible('cameraPath', on)
      } else if (key === 'photos') {
        setLayerVisible('cameraFrustums', on)
        setLayerVisible('rgbFrames', on)
      } else if (key === 'surfaces') {
        setLayerVisible('floor', on)
      } else if (key === 'lidar') {
        setLayerVisible('depth', on)
      } else if (key === 'floorGrid') {
        if (groundGrid) groundGrid.visible = on
      } else if (key === 'map') {
        mapPlane.choose(on)
      } else if (key === 'marks') {
        setLayerVisible('anchor', on)
      }
    },
    hasLidar: () => [...roomScanIds].some((id) => (world?.scans.find((scan) => scan.scanId === id)?.layerIndex ?? []).some((layer) => layer.type === 'depth' && (layer.count ?? 0) > 0)),
    scans: () => [...roomScanIds].map((id) => world?.scans.find((scan) => scan.scanId === id))
      .filter((scan): scan is ScanManifest => Boolean(scan))
      .sort((a, b) => (Date.parse(b.capturedAt ?? '') || 0) - (Date.parse(a.capturedAt ?? '') || 0))
      .map((scan) => ({ id: scan.scanId, when: scan.capturedAt ? seenWhen(Date.parse(scan.capturedAt), Date.now()) : shownScanName(scan, scanNameAbout(scan)) })),
    shownScan: () => roomOneScan,
    showScan: (id) => {
      roomOneScan = id
      scopeToRoom()
      drawRoomTiles()
    },
    measure: {
      start: (kind) => {
        measure.labelWords = measureWords
        // A20's sage, the design's --primary on the dark stage.
        measure.colour = 0xc5e8dc
        setMeasuring(kind)
      },
      stop: () => setMeasuring(null),
      undo: () => {
        if (measure.active) measure.undo()
        else areaMeasure.undo()
      },
      clear: () => {
        if (measure.active) measure.clear()
        else areaMeasure.clear()
      },
      view: () => {
        if (measure.active) return { kind: 'distance', points: measure.pointCount, result: measure.label, missed: measure.missed, closed: false }
        const measurement = areaMeasure.measurement
        const unit = measureUnitFor(areaMeasure.points.map((point) => point.source))
        const result = areaMeasure.closed && measurement?.area !== null && measurement?.area !== undefined ? measureWords(formatArea(measurement.area, unit)) : null
        return { kind: 'area', points: areaMeasure.points.length, result, missed: areaMeasure.missed, closed: areaMeasure.closed }
      },
    },
    plan: roomPlanView,
    shapeOnly: () => {
      const scans = roomScans()
      return shapeOnly(scans) ? () => roomPhoto(scans) : null
    },
    makeFloorPlan: () => queueFloorPlanJob().then(() => true, () => false),
    thing: {
      photo: async (thing) => {
        const obj = roomObjectOf(thing)
        const blob = obj ? await objectPicture(obj).catch(() => null) : null
        if (!blob) return null
        const url = URL.createObjectURL(blob)
        roomPhotoUrls.push(url)
        return url
      },
      details: (thing) => thingDetails(roomObjectOf(thing), thing),
      yes: async (thing) => {
        const obj = roomObjectOf(thing)
        if (!obj) return false
        const saved = await renameSelectedObject(obj, thing.label || thing.name)
        if (saved) decorateRoomChips()
        return saved
      },
      rename: async (thing, name) => {
        const obj = roomObjectOf(thing)
        if (!obj) return false
        const saved = await renameSelectedObject(obj, name)
        if (saved) {
          for (const label of labels) if ((label.target ?? label.object) === obj) label.text = name
          decorateRoomChips()
        }
        return saved
      },
      hide: (thing) => {
        const obj = roomObjectOf(thing)
        if (obj) void hideObject(obj)
      },
      show: (thing) => {
        const obj = roomObjectOf(thing)
        const loaded = obj ? scanForObject(obj) : null
        if (!obj || !loaded) return
        unhideObject({ targetId: thing.id, scanId: loaded.manifest.scanId } as HiddenObject, document.createElement('button'))
      },
      remove: (thing) => {
        const obj = roomObjectOf(thing)
        if (obj) void hideObject(obj)
      },
      undo: () => void undoObjectEdit().then(() => decorateRoomChips()),
      focus: (thing) => {
        const obj = roomObjectOf(thing)
        if (!obj || !camera || !controls) return
        faceThing(obj)
        selectEditableObject(obj, false)
      },
      move: (thing) => {
        const obj = roomObjectOf(thing)
        if (!obj) return
        selectEditableObject(obj, false)
        drawMoving(obj)
        moveMode?.enter('translate')
      },
      moveDone: async () => {
        const unsaved = stitch?.unsaved() ?? []
        const results = await Promise.all(unsaved.map((object) => editSaves.save(`transform:${object.uuid}`, () => saveSelectedTransform(object))))
        moveMode?.exit()
        drawMoving(null)
        return unsaved.length > 0 && results.every(Boolean)
      },
      moveCancel: () => {
        for (const object of stitch?.unsaved() ?? []) stitch?.restore(object)
        moveMode?.exit()
        drawMoving(null)
      },
      notes: (thing) => {
        const obj = roomObjectOf(thing)
        return obj ? noteOf(obj) : ''
      },
      saveNotes: async (thing, text) => {
        const obj = roomObjectOf(thing)
        return obj ? saveObjectFields(obj, { notes: text ? text : null }) : false
      },
    },
    place: {
      begin: () => {
        roomPlacedName = null
        roomPlaceLabel = roomIntent.kind === 'place' && roomIntent.name
          ? () => Promise.resolve(roomIntent.name)
          : () => askThingName(document, { action: VIEW_COPY.add })
        setAddToolActive(true)
      },
      cancel: () => {
        roomPlaceLabel = null
        setAddToolActive(false)
      },
    },
    ...(HOME_VIEW_ON ? { home: homeViewHost() } : {}),
  }
  roomView = mountRoomView(document, host, {
    hintSeen: () => hintSeen(ROOM_VIEW_HINT_KEY),
    markHintSeen: () => markHintSeen(ROOM_VIEW_HINT_KEY),
  })
  document.getElementById('app')?.append(roomView.element)
  roomView.loading(true)
  // The first drag or pinch takes the hint away.
  controls?.addEventListener('start', () => roomView?.touched())
  // An area tap redraws Measure's plate; the tool's own panel is hidden here.
  const areaChanged = areaMeasure.onChange
  areaMeasure.onChange = () => {
    areaChanged()
    roomView?.measured()
  }
  window.addEventListener('pagehide', () => { for (const url of roomPhotoUrls) URL.revokeObjectURL(url) })
}

// ─── Boot ────────────────────────────────────────────────────────────────────

const solvedSplatId = solvedSplatIdFrom(location.search)

initRenderer()
initStitchTools()
initMoveMode()
initScanHealth()
mountRoomViewHost()
mountLineUpHost()
if (DESK_ON) {
  homePanel = createHomePanel(homePanelHost)
  mountPickedPanel()
}
// A field being typed in stays above the on-screen keyboard (the scanner does the same).
installKeyboardAvoidance()
startRenderLoop()
mountMacSplatPanel()
// The list that was open last time, unless the link asks for a scan.
if (DESK_ON && !requestedScanId) switchSidebarTab(keptSidebarTab() ?? 'rooms', false)
if (solvedSplatId) {
  void showSolvedSplat(solvedSplatId)
} else {
  const host = document.getElementById('editor-companion')
  // On a phone an open list hides the assistant while its figure is in the scene (scene-companion.css): its button brings it back.
  host?.addEventListener('click', (event) => {
    const panel = document.querySelector('.scene-companion.has-figure:not([hidden])')
    if (!panel || getComputedStyle(panel).visibility !== 'hidden') return
    event.stopPropagation()
    closeSheets()
  }, true)
  const server = apiBase()
  // The editor picks a scan for export even at Home. Only a visible room or
  // explicit filter narrows a Place. A room may have several overlapping walks.
  function target() {
    if (!world || !placeIsRead() || !canEdit() || server !== apiBase() || !placeWriteScope?.current() || companionLoaded !== worldGen) return null
    const room = homePicked
    const filtered = DESK_ON && (scanChoice === 'ticked' || scanChoice === 'newest')
    const whole = !room && !filtered && exportWhole && (DESK_ON || HOME_VIEW_ON)
    let label = 'Whole Place'
    let scanIds: string[] | null = null
    if (!whole) {
      const rooms = homeRooms()
      const roomIds = new Set(rooms.map(r => r.id))
      const selected = world.scans.filter(s => {
        if (room && homeRoomOf(s, roomIds) !== room) return false
        if (!DESK_ON && !HOME_VIEW_ON) return s.scanId === selectedScanId
        return !filtered || scanChosen(s)
      })
      if (!selected.length || selected.length > 64) return null
      scanIds = selected.map(s => s.scanId)
      const name = room ? rooms.find(r => r.id === room)?.name ?? HOME_COPY.noRoom : null
      label = name ?? (scanIds.length === 1 ? 'Selected scan' : scanIds.length + ' scans')
    }
    return {
      slug: world.shareSlug, scanIds,
      canCompare: scanIds?.length === 2,
      // The model catalog requires an account, never a Place edit link.
      allowModels: accountState === 'signed-in' && !accessToken,
      checkOwner: placeWriteScope.owner,
      key: JSON.stringify([server, worldGen, world.worldId, activeProjectId, room, scanIds, accountState]),
      label: homePanelHost.placeName() + ' · ' + label,
    }
  }
  const busy = () => !!doing || undoWaits() || editSaves.refusedCount > 0
  function sightingNode(scanId: string, targetId: string) {
    const scan = loadedScans.get(scanId)
    if (busy() || !scan?.loaded || !scanRendered(scan)) return
    const node = findObjectByTargetId(scan.root, targetId)
    if (node && node !== scan.root && stableObjectId(node) === targetId && !hiddenByPatch(node)) return node
  }
  function highlightSighting(scanId: string, targetId: string, from?: { scanId: string; targetId: string }) {
    const node = sightingNode(scanId, targetId)
    const origin = from && sightingNode(from.scanId, from.targetId)
    if (!node || (from && (!origin || node === origin))) return false
    if (origin && ![node, origin].every(endpoint =>
        labels.some(label => markedThing(label) === endpoint && isLabelVisible(label)))) return false
    selectEditableObject(node, false)
    const box = new THREE.Box3().setFromObject(node)
    if (origin && from) {
      const revision = editBases.revision, generation = worldGen
      sightingSource = { node: origin, valid: () => selectedTransformTarget === node && revision === editBases.revision &&
        generation === worldGen && !!placeWriteScope?.current() && canEdit() &&
        scanRendered(loadedScans.get(from.scanId)) && scanRendered(loadedScans.get(scanId)) }
      box.expandByObject(origin)
    }
    if (!box.isEmpty()) {
      box.expandByScalar(0.25)
      lookAt({ min: box.min.toArray(), max: box.max.toArray() })
    }
    return selectedTransformTarget === node
  }
  if (DESK_ON) visitMemory = mountVisitMemory(document.getElementById('tab-scans')!, {
    scene() {
      if (panelTab !== 'scans' || !homePicked || !world || scansRefused) return null
      const scene = target()
      if (!scene) return null
      const scans = shownScans().filter(s => !scene.scanIds || scene.scanIds.includes(s.scanId))
      const key = JSON.stringify([scene.key, editBases.revision, scans.map(s => [s.scanId, s.capturedAt, s.name])])
      return { slug: scene.slug, key, token: accessToken, scans }
    },
    highlight: highlightSighting,
    align(later, earlier) {
      if (!canEdit() || busy() || !stitch || !floorHandles) return false
      for (const id of [later, earlier]) {
        const scan = loadedScans.get(id)
        if (!scan?.loaded || !scanRendered(scan) || scan.offFloor || stitch.isUnsaved(scan.root)) return false
      }
      startLineUp(later, earlier)
      return true
    },
    preview(scanId, scans) {
      if (scanId) {
        const loaded = loadedScans.get(scanId)
        if (busy() || !loaded?.loaded || !loaded.visible || loaded.offFloor) return false
        if (selectedScanId && selectedScanId !== scanId) clearSelection()
        visitPreview = { scan: scanId, room: new Set(scans.map(s => s.scanId)) }
      } else visitPreview = null
      applyLayerVisibility()
      return true
    },
  })
  const edits = companionEdits({
    version() {
      const scene = target()
      return scene ? JSON.stringify([scene.key, editBases.revision]) : null
    },
    busy,
    things() {
      const scene = target()
      if (!scene) return []
      const state = panelState()
      const rooms = roomNamesByFloor(state.rooms, state.floors)
      const edits = resolvedEdits()
      return state.things.flatMap(({ id, name, roomId, unsure }) => {
        const row = state.rows.get(id)
        if (!row || (scene.scanIds && !scene.scanIds.includes(row.item.scanId))) return []
        const source = row.first.originTargetId ? row.first : row.item
        const loaded = loadedScans.get(row.item.scanId)
        const manifest = loaded?.manifest
        return [{
          id, name, roomId, room: rooms.get(roomId) ?? HOME_COPY.noRoom, selected: state.picked === id,
          confidence: row.item.confidence, unsure: unsure || unsureInAnyScan(row, edits),
          multi: !!row.first.originTargetId && (world?.thingObservations ?? []).filter(o => o.thingId === row.first.id).length > 1,
          metric: manifest?.calibrationStatus === 'verified' && !manifest.projectTransformRejected &&
            classifyPointScale({ reconstruction:false, scan:manifest,
              rootScale:loaded?.root.getWorldScale(new THREE.Vector3()) ?? null }) === 'metric',
          scanId: row.item.scanId, targetId: itemTargetId(row.item), linked: !!row.first.originTargetId,
          editScan: source.scanId, editTarget: source.originTargetId ?? source.id,
        }]
      })
    },
    highlight(item) {
      const row = panelState().rows.get(item.id)
      const scan = loadedScans.get(item.scanId)
      const node = scan?.loaded && findObjectByTargetId(scan.root, item.targetId)
      if (!row || !node || node === scan?.root) return false
      // The same 3D selection, chip, wire shape and floor plan ring as clicking the object.
      openThingRow(row, item.roomId)
      if (selectedTransformTarget !== node) return false
      // Frame the actual mesh, including large pieces of furniture, between the two open panels.
      const box = new THREE.Box3().setFromObject(node)
      if (!box.isEmpty()) {
        box.expandByScalar(0.25)
        lookAt({ min: box.min.toArray(), max: box.max.toArray() })
      }
      return true
    },
    describe(item) {
      const scan = loadedScans.get(item.scanId)
      const node = scan?.loaded && findObjectByTargetId(scan.root, item.targetId)
      const score = item.confidence
      const facts = [item.name, item.room]
      const original = node && editor.getInspectorData(node).aiLabel
      const renamed = node && (node.userData['labelSource'] === 'user' ||
        (original && original.trim().toLowerCase() !== item.name.trim().toLowerCase()))
      const source = node && measurementSource(node)
      const scoreLabel = renamed ? 'Original detection score before rename ' : 'Detection score '
      facts.push(node && !isUserObject(node) && score != null && score >= 0 && score <= 1
        ? scoreLabel + Math.round(score * 100) + '%' : 'No detection score')
      if (source && source.scale === 'edited') {
        facts.push('Edited bounds · No verified capture dimensions')
        return facts.join(' · ')
      }
      // LOD children include decorative stand-ins and label sprites. Use only the
      // detection's own extent, on its own axes, with the editor's scale check.
      const extent = node && source && source.scale === 'metric' && item.metric && !isUserObject(node) && node.userData['dimensionsBasis'] !== 'marker'
        ? node.userData['boxExtent'] as Aabb | undefined : undefined
      const size = node && extent ? new THREE.Vector3().subVectors(extent.max, extent.min)
        .multiply(node.getWorldScale(new THREE.Vector3())).toArray().map(Math.abs) : null
      facts.push(node && size?.every(x => Number.isFinite(x) && x > 0)
        ? (hasMeasuredBox(node.userData) ? 'Scene box' : 'Model bounds') + ' (X × Y × Z) ' +
          size.map(x => x.toFixed(2)).join(' × ') + ' m' : 'No verified metric bounds')
      return facts.join(' · ')
    },
    photos(item) {
      switchSidebarTab('photos')
      photoInventory.focusObject(item.scanId, { id: item.targetId, label: item.name }, 'evidence')
    },
    async apply(item, change, keep) {
      const key = target()?.key
      const scan = loadedScans.get(item.scanId)
      const node = scan?.loaded && findObjectByTargetId(scan.root, item.targetId)
      if (!key || !scan || !node || !node.parent || node === scan.root || node !== selectedTransformTarget ||
          busy() || item.multi || stitch?.isUnsaved(node) || stitch?.isUnsaved(scan.root) || editSaves.hasDraft()) {
        say({ message: 'Save any pending changes and select the tag again.', kind: 'info' })
        return null
      }
      const gen = worldGen
      const base = editBases.revision
      const before = objectUndo.newest()
      const body: PatchBody = { scope: 'object', scanId: item.scanId, targetId: stableObjectId(node) }
      if (change.op === 'merge' || change.op === 'delete') {
        body.visible = false
        if (change.op === 'merge') {
          if (!keep || keep.scanId !== item.scanId || keep.targetId === body.targetId || keep.targetId.length > 200 ||
              !findObjectByTargetId(scan.root, keep.targetId) ||
              resolvedEdits().objects.get(objectKey(item.scanId, body.targetId))?.tag.fields?.['Duplicate of']) {
            say({ message: 'Check both tags and existing duplicate links in Things.', kind:'info' })
            return null
          }
          body.fields = { 'Duplicate of': { type: 'string', value: keep.targetId } }
        }
      } else {
        // Compute in Place coordinates. Restore the drawing before yielding to the network.
        const position = node.position.clone(), scale = node.scale.clone()
        try {
          const to = anchorOf(node)
          if (change.op === 'move') to[change.axis] += change.delta
          else node.scale.multiplyScalar(change.factor)
          const from = anchorOf(node)
          node.position.add(node.parent.worldToLocal(to).sub(node.parent.worldToLocal(from)))
          const transform = serializeTransform(node)!
          if (change.op === 'move') transform.scanPosition = anchorInScan(scan.root, node)
          body.transform = transform
        } finally {
          node.position.copy(position)
          node.scale.copy(scale)
          node.updateMatrix()
          node.updateWorldMatrix(true, true)
        }
      }
      try {
        await savingSetting(async () => {
          await postEditPatch(body, base)
          if (key !== target()?.key) return
          if (body.visible === false) clearSelection()
          redrawPatchedScans(item.scanId)
          applyLayerVisibility()
          refreshPanel()
          renderWorldPanel()
          if (body.transform?.scanPosition && item.linked)
            await moveThingWith(item.scanId, body.targetId, body.transform.scanPosition, gen, base)
        })
      } catch {
        if (key === target()?.key) say({ message: before === objectUndo.newest()
          ? 'Couldn’t confirm the save. Check the tag before trying again.'
          : 'Scan saved. Check the linked object or undo the move.', kind: 'err' })
        return null
      }
      if (key !== target()?.key) return null
      editorCompanion?.reset()
      const entry = objectUndo.newest()
      if (!entry || entry === before || entry.scanId !== item.scanId || entry.targetId !== body.targetId) {
        say({ message: 'Check the saved tag and Undo in the editor.', kind: 'info' })
        return null
      }
      return () => {
        if (key !== target()?.key || busy() || entry !== objectUndo.newest()) return staleUndo()
        editorCompanion?.reset()
        void undoObjectEdit(true)
      }
    },
    async rename(item, to) {
      const key = target()?.key
      const row = panelState().rows.get(item.id)
      if (!key || !row || busy()) return null
      const before = objectUndo.newest()
      objectUndoBusy = true
      renderObjectUndo()
      try {
        // Submit the preview as one immediate revision-checked rename, never as a deferred field autosave.
        const problem = await saveThingName({ node: null, row }, to, editBases.revision)
        if (key !== target()?.key) return null
        if (problem) {
          say({ message: problem, kind: 'err' })
          return null
        }
        editorCompanion?.reset()
        const entry = objectUndo.newest()
        if (!entry || entry === before || entry.action !== 'rename' ||
          entry.scanId !== item.editScan || entry.targetId !== item.editTarget) {
          say({ message: 'Check the saved name and Undo in the editor.', kind: 'info' })
          return null
        }
        return {
          from: item.name, to,
          run() {
            if (key !== target()?.key || busy() || entry !== objectUndo.newest()) return staleUndo()
            editorCompanion?.reset()
            void undoObjectEdit(true)
          },
        }
      } finally {
        objectUndoBusy = false
        renderObjectUndo()
      }
    },
    notify(message, undo) {
      say({ message, kind: undo ? 'ok' : 'info', ...(undo ? { action: { label: VIEW_COPY.undo, run: undo } } : {}) })
    },
  })
  if (host) editorCompanion = mountSceneCompanion({
    host, surface: 'editor',
    drawer: {
      page: document.getElementById('tab-ask')!,
      // On a phone, which has no rail, the button in the bar opens the page and puts it away.
      toggle: () => {
        if (panelTab === 'ask' && panels.left !== 'rail') panels.setLeft('rail')
        else switchSidebarTab('ask')
      },
      letGo() {
        const held = document.getElementById('tab-ask')!.contains(document.activeElement)
        closeSheets()
        if (panels.letGo() && held) document.querySelector<HTMLElement>('#home-rail [data-rail="ask"]')?.focus()
      },
    },
    scope: target,
    figure: {
      available: figureAvailable,
      async open(panel) {
        const gen = worldGen
        const current = () => gen === worldGen && figureAvailable()
        const { openAssistantFigure } = await import('./guide/assistant.ts')
        if (!current()) return undefined
        assistantFigure?.dispose()
        const figure = openAssistantFigure({
          camera, current, exit: hideAssistantFigure, target: () => controls.target, updateCamera: () => controls.update(),
        }, panel)
        assistantFigure = figure
        return { ...figure, dispose() { if (assistantFigure === figure) assistantFigure = undefined; figure.dispose() } }
      },
    },
    ask: async (question, history, signal, modelId) => {
      const scene = target()
      if (!scene) throw new Error('No saved scene')
      // The app's own words for somebody in danger, and for whether this is a person, come before any model's.
      const plain = urgentReply(question)?.response ?? honestReply(question)
      if (plain) return { answer: plain, local: true, source: 'On this device' }
      reviewFit.clear()
      if (requestDraftReview(question)) {
        return reviewFit.ask(fitPanel.reviewContext(), () => {
          const active = target()
          if (!active || !placeWriteScope || busy()) return null
          return {key:active.key,allowModels:active.allowModels,owner:placeWriteScope.owner}
        }, modelId, signal)
      }
      const command = fitPanel.command(question) ?? edits.command(question)
      if (command) return command
      const reply = await askScene({ ...scene, token: accessToken }, question, history, signal, undefined,
        scene.allowModels ? modelId : undefined).catch((error: unknown) => {
        // No Hub to ask, or it won't answer: what the scan's own labels say is still an answer.
        const labels = signal.aborted || !(error instanceof SceneRequestError || error instanceof TypeError) ? null : edits.fromLabels(question)
        if (labels) return labels
        throw error
      })
      // An exact historical sighting must never fall back to a current label match, and "the chair with the scarf" is one of
      // several that a button for "chair" could mean. Find lists them.
      return signal.aborted || scene.key !== target()?.key || reply.citations?.length || reply.savedEvidence ? reply : edits.addHighlights(reply)
    },
    async onSighting(citation, view, signal) {
      const scene = target()
      if (!scene || busy()) return false
      const revision = editBases.revision
      if (view === 'pair' && !citation.fromReference) return false
      const hit = await resolveSighting({ ...scene, token: accessToken }, citation.reference, signal,
        view === 'pair' ? citation.fromReference : undefined)
      if (!hit || signal.aborted || revision !== editBases.revision || scene.key !== target()?.key || busy()) return false
      visitMemory?.release()
      if (!highlightSighting(hit.scanId, hit.targetId, hit.from)) return false
      if (view === 'photos') {
        switchSidebarTab('photos')
        photoInventory.inspectSighting(hit.scanId, { id: hit.targetId, label: citation.kind })
      }
      return true
    },
    onAction: id => {
      if (id.startsWith('review-fit:')) {
        if (!reviewFit.inspect(id)) say({ kind:'info', message:'The draft changed. Review the current fit and ask again.' })
        return
      }
      if (id.startsWith('draft:') && (!target() || busy() || !fitPanel.act(id)))
        say({ kind:'info', message:'This draft request has expired. Check the selected scan and ask again.' })
      if (id.startsWith('editor:')) edits.act(id)
      if (id === 'plan') setPlan(true)
      if (id === 'things' || id === 'photos') switchSidebarTab(id)
      if (id.startsWith('find:')) findBox?.search(id.slice(5))
    },
  })
  void loadWorldProject()
  void connectServerEvents()
}
