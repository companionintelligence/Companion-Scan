/**
 * Companion Scan's API server — Hono on Node 26 (@hono/node-server), on :8000
 *
 * POST /infer              multipart { image: File, mode?, label?, profile? } → RawDetection[]
 * POST /infer/describe-local  multipart { image: File, label? } → RawDetection[] — describe, never by an Ollama cloud or remote model
 * POST /upload-scan        multipart { file: File(.glb), metadata?: JSON } → { filename, job }; a repeat with the same Idempotency-Key and bytes, with the same crops or none, gets the first reply | 410 (its walk was deleted with its scans)
 * GET  /scans              → [{ filename, size, uploadedAt, optimized, job, owner }]; owner is { sub, email } or null
 *                            (server/scan_owner.ts). ?mine=1: the signed-in caller's own only
 * GET  /scans/:filename    → model/gltf-binary (source or derived artifact)
 * GET  /scans/:filename/manifest     → optimization manifest (artifacts + stats)
 * GET  /scans/:filename/point-cloud.las?source=lingbot-map|live  → the scan's stored point cloud as LAS 1.2, estimated, not surveyed (server/point_cloud_las.ts)
 * GET  /scans/:filename/layers         → { scan, layers: [records] }: the scan's layer files on disk (src/shared/scan-layers.ts)
 * GET  /scans/:filename/unsplat.zip    → trained splat and Unsplat Blender workspace (server/unsplat/download.ts)
 * GET  /scans/:filename/bundle.glb     → the scan's scene with one node per layer, made on request (server/layers/layer_bundle.ts)
 * POST /scans/:filename/splat-layer?trained=scan-session|own-session  application/octet-stream SplatKit PLY → 201|200 { layer, replaced, bytes }: a splat made on a device, as the scan's splat layer; owner only (server/layers/device_splat_route.ts)
 * POST /scans/:filename/optimize     → (re-)enqueue optimization job
 * POST /scans/:filename/tag-edits    JSON { objectId, label?, category?, notes?, description?, facts?, fields?, visible? } → { ok, patch, revision, slug, kept? } | 409: a tag edited on the phone, stored as an object patch of its Place (server/world/scan_tag_edit.ts)
 * DELETE /scans/:filename            → delete stored .glb + sidecars + derived artifacts + the scan's camera-frame sessions (202 while a job on it stops, 404 once gone); with sign-in on, its owner only
 * DELETE /scans?confirm=delete-all   → clear scan storage, every camera-frame session and every account's Quick captures (test reset); with sign-in on, the server's owner only
 * GET  /capabilities       → CapabilityReport (external tools, GPU/Vulkan, pipeline readiness) + `basemap` (the map tile source, MAP_TILE_SOURCE)
 * GET  /jobs               → Job[]   (processing queue state)
 * GET  /jobs/:id           → Job
 * POST /sessions                       JSON { sessionId? } → { sessionId } — begin keyframe capture session; one begun offline names itself
 * POST /sessions/:id/keyframes         multipart { image, meta } → { ok, index }
 * POST /sessions/:id/finalize          JSON { glbFilename?, … } → session record
 * GET  /sessions/:id                   → session record, with keyframeIndices: the frames it holds
 * DELETE /sessions/:id                → remove one session's camera frames (202 while a job reading them stops, 404 once gone, 409 for the session an upload or a registered capture's scan is made from); ?withScans=1 takes the scans made from them too, a registered capture's included, each for an editor of its world, with sign-in on only by the owning account, and refuses scans and photos of it that arrive later (server/withdrawn_sessions.ts). A retained scan is listed in a 422.
 * GET  /sessions/:id/station-coverage  → station-dome coverage + whether it can reconstruct
 * POST /sessions/:id/station-capture   JSON { name?, projectId?, areaId?, knownDistances? } → 202 { sessionId, scanId, jobId, frameCount, stationCount, framesPerStation } | 422 (cannot reconstruct)
 * GET  /sessions/:id/known-distances   → { sessionId, measurements }
 * GET  /sessions/:id/grounded-sam2.json → latest room masks
 * GET  /sessions/:id/megadetector-sam2.json → latest animal sightings
 * POST /sessions/:id/known-distances   JSON { knownDistances: [{ from, to, metres }] } → { sessionId, measurements }
 * POST /ingest-video      multipart { video: File, name?, fps?, fovYDeg?, projectId?, areaId? } → 202 { sessionId, scanId, jobId, frameCount } | 413 (over INGEST_MAX_VIDEO_BYTES bytes)
 * POST /ingest-photos     multipart { files: File[], name?, projectId?, areaId?, stations?, knownDistances? } → 202 { sessionId, scanId, jobId, frameCount, droppedBlurry } | 413 (over INGEST_MAX_PHOTOS_BYTES bytes, over INGEST_MAX_PHOTOS_COUNT photos, or a photo over UPLOAD_MAX_FRAME_BYTES) | 422 (stations sent, cannot reconstruct)
 *   Both write the upload to disk as it arrives, answer 408 when it stops arriving for 2 minutes or arrives slower than
 *   32 KiB a second on average after its first minute, 413 past their part caps, and 503 with Retry-After when
 *   INGEST_MAX_CONCURRENT uploads are already being taken (server/multipart_stream.ts, ingest_slots.ts).
 * POST /upload-summary     multipart { file: File(.md), sessionId? } → { filename, sessionId } (kept with that session, or in unlinked/)
 * POST /process-scan       JSON { filename, action, sessionId? } → { action, result }
 * POST /client-logs        JSON { entries: [{ ts, level, msg, stack?, url? }], ua? } → 204 | 413 (over CLIENT_LOG_MAX_ENTRIES entries, or a body over 16 KiB)
 * GET  /projects           → Project[]
 * POST /projects           JSON { name, address?, notes? } → Project
 * GET  /projects/:id       → Project
 * PUT  /projects/:id       JSON (Project) → Project
 * DELETE /projects/:id     → { ok: true } (409 while the Place holds a scan, an upload scan included; removes its reference photos)
 * POST /projects/:id/reference-photos        multipart { image, meta } → { ok, role, url }  (a Place whose frame has no id: ADR 0011)
 * GET  /projects/:id/reference-photos/:file  → image/jpeg
 * PUT  /projects/:id/spatial-frame           JSON { frame, expectedRevision, replaces? } → { revision, frame } | 409 (ADR 0011)
 * GET  /projects/:id/frame-status            → FrameStatus: the current frame and revision, scans by frame, the history
 * POST /projects/:id/frames/:frameId/reference-photos  multipart { image, meta } → { ok, role, url }
 * GET  /projects/:id/frames/:frameId/:file   → image/jpeg
 * POST /projects/:id/merge                   JSON { sourceProjectId, acceptFrameMismatch? } → { ok, project, handOver? } | 409 frame-mismatch
 * PATCH /projects/:id/scans/:scanId          JSON { floorId?, roomId?, areaId?, acceptFrameMismatch? } → { ok, handOver? } | 409 frame-mismatch
 * GET  /takes/:takeId     member sessions of one take (derived from session.json)
 * POST /takes/:takeId/sync a member reports its measured clock offset
 * GET  /sessions/:id/clip/:file   the durable person clip (ranged; at most 8 MiB per 206, follow Content-Range)
 * GET  /sessions/:id/pose-track.json  camera track recorded beside a person clip
 * GET  /scans/:base.4d/:frame     one timestep of a 4D person sequence
 * GET  /scans/:base.crops/:objectId.jpg  one detection's photo crop, stored by the upload (server/scan_crops.ts)
 * GET  /rtc-signal         WebSocket upgrade — signalling relay (preview pair + take rooms)
 * GET  /events             WebSocket upgrade — server event broadcast (scans/jobs)
 *
 * Also, and described where each is registered:
 *   GET  /health                         → { status, model, mode, engineLoadState, … } (open on every install)
 *   GET  /scan-locations, /project-locations  → map pins for the scans and the Places
 *   GET  /sessions                       → the capture sessions on this server, each with its owner when a signed-in
 *                                          request made it (server/scan_owner.ts). ?mine=1: the caller's own only
 *   GET  /sessions/:id/keyframes/:file   → one keyframe JPEG, or the measured depth PNG beside it (behind sign-in: a
 *                                          session; a JPEG also opens with a token of a Place it is a photo of)
 *   GET  /sessions/:id/lingbot-map.*, colmap-poses.manifest.json, colmap.poses.json,
 *        pose-refine.manifest.json, pose-refine.poses.json  → a session's reconstruction files
 *   GET  /scans/<base>.<suffix>          → a scan's sidecars (SPLAT_ARTIFACT_MIME: splat, 4D, panoptic-lift and floor-plan files, and
 *                                          the RoomPlan room the iOS app sent with the scan)
 *   GET  /projects/:id/world             → a Place's world
 *   GET  /worlds, POST /worlds           → the world list, and making a world (the only way to make one)
 *   GET  /worlds/:slug, /share, /patches, /comments, /jobs, /frames/:scanId, /inventory, /summary.md, /export.glb; POST /patches,
 *        /patches/revert, /comments, /jobs  → one world (404 for a world with no file, except default and a Place's)
 *   POST /worlds/:slug/members, /members/:memberId/revoke  → an agent key (editor), revoking a member (owner)
 *   GET  /memory/status                  → whether Companion Memory is connected (memory_push.ts)
 *   GET  /authenticate/*, POST /authenticate/*  → Companion Account sign-in (portal_auth.ts), and pairing this server with
 *                                          that account at /authenticate/portal-pairing (portal_pairing.ts)
 *   GET  /api/portal-registration/callback  → CI-Portal's return after pairing: no session, the one-time state is the
 *                                          proof; a small page, never a redirect (portal_pairing.ts)
 *
 * The /sessions/:id routes answer 404 "Session not found" only for a session that is gone, and 503 when the server
 * cannot tell: it could not read it, or its sessions folder cannot say (sessionUnread, below). The deletions of scans
 * answer 503 too when their folders cannot say (openScansDir).
 * On every route, a request whose Host header names no host this server answers to gets 421 (server/host_check.ts).
 * The POST and PATCH routes that read JSON answer 415 to a body that is not blank and not sent as application/json
 * (sentAsJson, below). A browser asks before it sends a PUT or DELETE to another site, so those are left as they were.
 *
 * Legacy shims, kept for compatibility (FN-110):
 *   - worldJobToLegacyJob and broadcastLegacyJobUpdate: the retired JobQueue's Job shape, for GET /jobs, GET /jobs/:id,
 *     GET /scans's `job` field, the /events hello count and the `job-update` event;
 *   - enqueueLegacyProcessJob: POST /process-scan's actions, recorded as placeholder jobs;
 *   - POST and GET /projects/:id/reference-photos: the photos of a Place whose frame has no id (ADR 0011);
 *   - `measurements`, accepted as the legacy name of `knownDistances`.
 *
 * Run:
 *   node server/main.ts      (npm run server: the same, with .env and --watch)
 */
import { AutoBuild, autoBuildAfterMs, savedMidWalk } from './auto_build.ts'
import { KeepRetries } from './memory_keep_retries.ts'
import { serve } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { createServer as createHttpsServer } from 'node:https'
import { startWsHeartbeat } from './ws_heartbeat.ts'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { registerCaptureDiscovery } from './capture_discovery.ts'
import { canRetry, registerCaptureReceipts } from './capture_receipts.ts'
import { captureProtocol, registerCaptureRooms } from './capture_rooms.ts'
import { cors } from 'hono/cors'
import { REPO_ROOT } from './repo-root.ts'
import { RecognitionPool } from './recognition_pool.ts'
import { InferenceBusyError, InferenceTimeoutError, InvalidDetectionReply, DescribeUnsupportedError, describeUnsupportedText, InferenceEngine, inferRequestFrom, ModelServerError } from './inference.ts'
import { type CapabilityReport, formatCapabilityReport, probeCapabilities, withoutAddress } from './capabilities.ts'
import { hubLinkAtBoot } from './hub_link.ts'
import { BASEMAP_ENV_VAR, basemapFromEnv, basemapProblemText, tileProxyFromEnv } from '../src/geo/tile-source.ts'
import { registerTileProxyRoutes } from './gis/tile_proxy.ts'
import {
  addressLookupCapability, addressLookupFrom, type AddressSource, type AddressWrite, type FoundAddress, queueWhenListed, runScanAddressJob,
} from './gis/scan_address.ts'
import { fileTileCacheStore } from './gis/tile_cache_store.ts'
import type { Job, JobStatus, OptimizeScanManifest } from './jobs.ts'
import { optimizeScanOnWorker } from './glb_worker.ts'
import type { PipelineResult } from './pipeline.ts'
import {
  isLostWorldJob,
  lostWorldJobs,
  markJobFailed,
  recoverStuckWorldJobs,
  trimWorldJobHistory,
  worldJobTarget,
  WorldJobPump,
} from './world/world_job_pump.ts'
import { KEEP_VERSION, type KeepRule, keepCounts, keepHolds, keepVersion, type KeptScans, MADE_LATER, memoryId, noteSent, scansDue } from './memory_keep.ts'
import { MEMORY_KEEP_TERMS } from '../src/shared/memory-keep.ts'
import { stampJobOutcome } from './world/job_outcome.ts'
import { observationSnapshot, observationSource, publishSpace, spaceSnapshot } from './space_publish.ts'
import { attachmentDisposition, scanDownloadName } from './download_name.ts'
import { retainedFrameTags } from '../src/shared/quest-frame-tags.ts'
import { tryWithWorldLock, withWorldLock } from './world/world_lock.ts'
import { legacyScanId, safeSlug, scanIdFor } from './scan_id.ts'
import { CLIENT_SESSION_ID_RE, isServerSessionId, newServerSessionId, openScansDir, openSessionsDir, resolveSessionDir, sessionDirPath } from './session_id.ts'
import { readSolvedFrames } from './solved_frames.ts'
import {
  parseReferencePhotoMeta,
  projectMediaDirPath,
  referencePhotoFileName,
  referencePhotoUrl,
  roleForReferencePhotoFile,
} from './project_media.ts'
import { loadSessionIndex, sessionForScan, sessionsForTake, type SessionIndex } from './scan_index.ts'
import { isClientId, isTakeId } from './take_id.ts'
import { buildTakeSync, exchangeFailed } from './world/take_sync.ts'
import { type FileBody, fileBody, notModified, rangedResponse, readFileRange } from './http_range.ts'
import { isJsonContentType, photoUploadRefusal, readFormDataCapped, readTextCapped } from './wp-a-body.ts'
import { HUB_APP_HOST_VARIABLES, hostAllowlist, hostGuard, hubAllowedHosts, hubAppNames, onCompanionHub } from './host_check.ts'
import { ingestUploadFailure, STORED_NAME_CHARS, type StreamedForm, streamFormToDisk } from './multipart_stream.ts'
import { createIngestSlots, INGEST_MAX_CONCURRENT_ENV, ingestSlotGuard, ingestSlotLimit } from './ingest_slots.ts'
import { API_SERVER_OPTIONS } from './http_server_options.ts'
import { escapeControlChars, jobWithoutServerPaths, jsonWithoutServerPaths, redactedRequestLogger, withoutServerPaths } from './wp-a-log.ts'
import { dropCorsHeaders, staticCacheControl, staticFilePath, staticFrameHeaders, staticHandlerServes } from './wp-a-static.ts'
import {
  appendClientLog,
  CLIENT_LOG_DEFAULT_MAX_ENTRIES,
  CLIENT_LOG_MAX_BODY_BYTES,
  CLIENT_LOGS_DEFAULT_MAX_BYTES,
  clientLogRecord,
  HitLimiter,
  remoteAddressOf,
} from './wp-a-client-logs.ts'
import { degenerateCloudRefusal, lingBotManifestForViewer } from './wp-a-cloud-verdict.ts'
import { countKeyframeLines, KEYFRAME_FILE_RE, KEYFRAME_LOG_MAX_BYTES, KEYFRAME_META_MAX_BYTES, KEYFRAME_SESSION_DEFAULT_MAX_BYTES, type KeyframeDepthOutcome, storedKeyframeIndices, writeKeyframe } from './wp-a-keyframes.ts'
import { questBoxUpdate, questRoom, questRoomMesh, type RoomStatus } from './quest_room.ts'
import { QuestEnrichment, questDigest } from './quest_enrichment.ts'
import { frameDetections, questFrameSnapshot, sessionFrameTags, savedFrameTags, type QuestFrameTags } from './quest_frame_tags.ts'
import { SENSOR_DEPTH_FILE_RE } from './keyframe_sensor_depth.ts'
import {
  deleteSessionDirectories,
  deleteSessionWithScans,
  deleteStreamedSession,
  holdSessionDeletion,
  releaseSessionDeletion,
  scanSessionsToDelete,
  scansMadeFromSession,
  type SessionDeletionJobs,
  type SessionDeleteReply,
  withSessionRecordLock,
} from './session_deletion.ts'
import {
  deleteAllScans,
  deleteScan,
  holdScanDeletion,
  isServedFileOfScanBeingDeleted,
  INGEST_TMP_DIR,
  releaseScanDeletion,
  removeUnpublishedUploads,
  removeUploadLeftovers,
  type ScanDeletionDeps,
  type ScanDeleteReply,
} from './scan_deletion.ts'
import { removeAllSummaries, removeSessionSummaries, storeSummary } from './scan_summaries.ts'
import { person4dClipExtras, type Person4DClipExtras } from './scan_take_clips.ts'
import {
  isDeletionJob,
  jobIsForScanBeingDeleted,
  jobIsForSessionBeingDeleted,
  SCAN_BEING_DELETED_NOTE,
  scanIsBeingDeleted,
  SESSION_BEING_DELETED_NOTE,
  sessionIsBeingDeleted,
  StoppedForDeletion,
  whatOfScanIsBeingDeleted,
} from './scan_job_guard.ts'
import { scanWorldSide } from './scan_world_side.ts'
import {
  type KeepWorld,
  type LeftoverWorlds,
  placeWorldSlugs,
  removeLeftoverPlaceWorlds,
  removePlaceMedia,
  uploadScansOfPlace,
  worldHoldsScansOnDisk,
  worldIsInUse,
} from './place_deletion.ts'
import { KEYFRAME_RETENTION_ENV, keyframePurgeFailure, purgeRequestFromPayload, runKeyframePurge, scheduleKeyframeRetention } from './keyframe_retention.ts'
import { budgetFromEnv, groupRunsByDefault, runWithDeadline } from './run_with_deadline.ts'
import { eligibleOnDiskForWorld } from './wp-a-prune-count.ts'
import { worldStrictAuthOn } from './wp-a-auth.ts'
import {
  adoptedFrameError,
  applySpatialFrameWrite,
  placeBodyError,
  placeFromBody,
  readRegistry,
  RegistryUnparsableError,
  saveRegistry,
  withDerivedAreas,
  withTextNames,
} from './wp-a-projects.ts'
import { type Person4DClip, runPerson4D } from './person4d/person_4d.ts'
import {
  deliveryResultText,
  interactiveAssetRequestProblem,
  keyframeImagePath,
  resolveParams as resolvePhysAg3DParams,
  runPhysAg3D,
} from './physag3d/physag3d.ts'
import {
  caseFolderParents,
  INTERACTIVE_ASSET_DIR_SUFFIX,
  interactiveAssetFileMime,
  interactiveAssetFolderName,
  removeSessionCaseCopies,
} from './physag3d/asset_files.ts'
import {
  joinRoom,
  leaveRoom,
  previewPairReady,
  relayTargets,
  type RoomSocket,
  roster,
  type RtcPeer,
  type RtcRole,
  type RtcRoom,
  sendAll,
  WS_OPEN,
} from './world/rtc_rooms.ts'
import { isFileBackedScan, pruneScansMissingFromDisk } from './world/world_prune.ts'
import {
  accountId,
  accountRole,
  creatorFor,
  effectiveRole,
  heldRole,
  INVALID_WORLD_TOKEN,
  mintAgentKeyForCaller,
  PRIVATE_KEYS_ONLY,
  redactWorldForCaller,
  ROLE_RANK,
  shareableRoles,
  type WorldCaller,
  worldCallerFor,
  worldRequestTokens,
  worldRoleDenial,
} from './world/world_access.ts'
import { creatorLeft, linkTokensByRole, memberRecord, parseAgentKeyRequest, retireSharedLinks, revokeMember, useCreatorCheck } from './world/world_members.ts'
import { createWorldTokenIndex } from './world/world_token_index.ts'
import {
  credentialRequiredMessage,
  dedupeKeyFor,
  floorPlanFollowsReconstruct,
  jobNeedsCredential,
  jobNeedsScan,
  jobQueueIsFull,
  JOB_REQUEST_MAX_WAITING,
  MASK_SAVE_SOURCE,
  panopticLiftFollowsScan,
  parseJobRequest,
  reuseWorldJob,
  scanIdIsTarget,
} from './world/job_request.ts'
import { runLingBotMapReconstruction } from './lingbot-map/lingbot_map.ts'
import { runColmapPoses } from './colmap/colmap_poses.ts'
import { acceptedSummary, POSE_REFINE_MANIFEST_FILE, POSE_REFINE_POSES_FILE, runPoseRefine } from './colmap/pose_refine.ts'
import {
  applyStationLabels,
  assessStationCoverage,
  readStationCoverage,
  type StationAssessment,
  stationCaptureBlockReason,
  STATION_DOME_SOURCE,
  summarizeStationCoverage,
} from './capture/station_dome.ts'
import {
  type DistanceMeasurement,
  parseDistanceMeasurements,
  readKnownDistances,
  writeKnownDistances,
} from './capture/known_distance.ts'
import { runSplatAlign } from './splat/splat_align.ts'
import { readObjectTracks } from './agent_mcp/object_tracks.ts'
import { captureArchive, CaptureExportError, hasCaptureMetadata } from './room/capture-export.ts'
import { canExportCapture, readRoomModel, roomArtifacts, roomExportIdentity, ROOM_EXPORTS, type RoomExport } from './room/exports.ts'
import { mapEnabled, stageMapEstimate, readMapEstimate } from './room/mapanything.ts'
import { reconstructRoom, roomBuiltNote, roomFile, ROOM_SUFFIX } from './room/reconstruct.ts'
import { currentReconstructionSource, reconstructionGrants, verifyReconstructionInput } from './world/reconstruction_grants.ts'
import { createHash } from 'node:crypto'
import { endSwap, finishedSinceShown, keptCheckPhotos, OTHER_MANIFEST, OTHER_PLY, shownAlready, stagedTrain, stageOther } from './splat/splat_candidate.ts'
import { runSplatTrain, type SplatTrainResult } from './splat/splat_train.ts'
import { runSpirulaTrain } from './splat/spirula_train.ts'
import { runSplatKitTrain } from './splat/splatkit_train.ts'
import { holdoutNote, photoCheckOf } from './splat/splat_holdout.ts'
import { runSplatDetect } from './splat/splat_detect.ts'
import { cleanNote } from './splat/splat_clean.ts'
import { removeSplatDerivativesOfPreviousRun, runSplatFinish } from './splat/splat_finish.ts'
import { runLidarLayer, sessionHasFusableDepth } from './layers/lidar_layer.ts'
import { placeSplatLayer, splatPlacementForScan } from './layers/splat_layer.ts'
import { presentScanLayers } from './layers/scan_layers.ts'
import { BundleBusyError, layerBundleOnce } from './layers/layer_bundle.ts'
import { registerDeviceSplatRoute, type DeviceSplatRouteDeps } from './layers/device_splat_route.ts'
import type { ExportLayerSource } from './layers/export_layers.ts'
import { UncarriedSplatExtensionError } from './layers/khr_gaussian_splatting.ts'
import { DEPTH_RECONSTRUCT_MANIFEST_SUFFIX, isDerivedScanFile as isDerivedScanGlb, layerFileName, layersIndexName } from '../src/shared/scan-layers.ts'
import { runSenseNovaVision, senseNovaTask } from './sensenova_vision.ts'
import { poolMasks } from './compute/masks.ts'
import { runPanopticScan, sessionKeyframes } from './panoptic/panoptic_scan.ts'
import { floorPlanReview } from './floor_plan_review.ts'
import { floorPlanIfc } from './floor_plan_ifc.ts'
import { readScanTags, type ScanTags } from './scan_tags.ts'
import { ObjectMeshError, meshEngines, meshInputs, runObjectMesh } from './object_mesh.ts'
import { GROUNDED_MASKS, WILDLIFE_MASKS, maskEngineName, runGroundedSam2 } from './grounded_sam2.ts'
import { collectPointPositions, runPanopticLift } from './panoptic/panoptic_lift.ts'
import {
  floorPlanCloud, type FloorPlanManifest, floorPlanFromScenePlanes, isUncalibratedScan, runFloorPlan, scaleKindOfScan,
  scenePlanHasWall, scenePlanSource, sidecarHasRoomPlanes,
} from './floor_plan.ts'
import { asPointCloudSource, POINT_CLOUD_LAS_MIME, pointCloudLasSessionId, scanPointCloudLas } from './point_cloud_las.ts'
import {
  bearerClaimsFor,
  configFromEnv as portalAuthConfig,
  headerSessionFor,
  isAllowedEmail,
  isOwnerEmail,
  isPersonClipFetch,
  NEEDS_SESSION,
  portalConfigProblem,
  refuseCrossOriginCookieWrites,
  registerPortalAuth,
  requireScanSession,
  saysScanAppToken,
  scanSessionFor,
  sessionClaimsFor,
  setFallbackSessionSecret,
  signInEnabled,
} from './portal_auth.ts'
import { budgetKey, PUBLIC_GATE_LINE, publicGateOn, refuseInternetRequests } from './public_gate.ts'
import { isAnotherAccounts, isAnotherAccountsWalk, isOwnedBy, ownerFromRecord, ownerOf, recordSessionOwner, type ScanOwner, wantsOwnOnly, withOwner } from './scan_owner.ts'
import { sessionSecretAtBoot } from './session_secret.ts'
import { keepSessionRevocationsIn } from './session_revocations.ts'
import { keepPortalPairingIn } from './portal_pairing.ts'
import { LISTEN_HOST_ENV, listeningLine, openListenWarning, resolveListenHost } from './listen_host.ts'
import { httpsCredentials, httpsListeningLines, httpsSettings, isOwnHttpsPage } from './https_listen.ts'
import {
  type ForwardedRequestLike,
  forwardedView,
  ignoredProxiesLine,
  signInAddressWarning,
  TRUSTED_PROXIES_VARIABLE,
  trustedProxies,
} from './forwarded.ts'
import {
  HOSTNAME_FALLBACK_WARNING,
  isAllowedOrigin as isAllowedByList,
  isNativeShellOrigin,
  originOf,
  originResponseHeaders,
  type OriginAllowlist,
  resolveHostnameWith,
} from './origin.ts'
import {
  configFromEnv as memoryPushConfig,
  memoryScanName,
  pushScanToMemory,
  probeMemory,
  pushMemorySummary,
  registerMemoryPush,
} from './memory_push.ts'
import { calibrationFromMeta, calibrationGroundYFromMeta, calibrationScaleFromMeta, asOutsidePlaceFrame, withReplacedCalibration } from './calibration_fields.ts'
import { frameEpochFieldsFromMeta } from './frame_epoch_fields.ts'
import { readCaptureGuidanceCodes } from '../src/shared/capture-guidance.ts'
import {
  MAX_CHECKED_METADATA_CHARS,
  PlacementRefused,
  cleanTransform,
  parseJsonObject,
  parseRevertRequest,
  patchFieldsProblem,
  patchProblem,
  patchTransformProblem,
  rejectedTransformField,
  sanitiseUploadMetadata,
} from './world/patch_validate.ts'
import { storeUploadedScan } from './world/scan_store.ts'
import { baseRevisionOf, currentPatchRevision, expectedVersionOf, newerConflicts, nextUpdatedAt, stampPatchRevision } from '../src/world/patch-revision.ts'
import { memorySnapshot } from './memory_snapshot.ts'
import { homeHistory, homeRequest } from './home_history.ts'
import { reviewedVisits, roomReviewRequest, type VisitSelection } from './room_replay.ts'
import { namesObjectPatch, planObjectRevert } from '../src/world/object-revert.ts'
import { planScanTagEdit } from './world/scan_tag_edit.ts'
import { ScanReplacements, mergeReplacementSidecar, scanReplacedByUpload } from './world/scan_replace.ts'
import { hasReplacementProof, recordReplacementProof, ScanUploadReplays, type UploadClaim, UPLOAD_KEY_HEADER, UPLOAD_REPLAYED_HEADER, uploadReplayKeyInSlices } from './scan_upload_replay.ts'
import { WithdrawnSessions } from './withdrawn_sessions.ts'
import { ROOM_PLAN_SUFFIX, uploadedRoomPlan } from './room_plan.ts'
import { ROOM_PLAN_PART } from '../src/world/room-plan.ts'
import { CROPS_DIR_SUFFIX, glbWithCropsAt, isCropFileName } from './scan_crops.ts'
import { readScanUploadForm } from './scan_upload_form.ts'
import { isBinaryGltf2 } from './glb_header.ts'
import { patchesAfterScanRemoval } from './world/scan_removal_patches.ts'
import { calibrationEvidenceFromMeta } from './calibration_fields.ts'
import { scanSourceChanged, scanSourceFromMeta } from './scan_source_fields.ts'
import { buildRevertPatch, planRevert, stampFirstSightPlacements } from '../src/world/scan-placement.ts'
import { aboutScanName, shownScanName } from '../src/world/scan-name.ts'
import { composeYUpTransform, geoToEnu, hasGeoPose } from '../src/world/geo.ts'
import { defaultLayerIndex, LAYERS_HIDDEN_BY_DEFAULT } from '../src/world/layers.ts'
import { EVENT, type EventPayload } from '../src/shared/events.ts'
import { recordEpoch } from '../src/shared/keyframe-epoch.ts'
import { formatSetupBanner } from '../src/shared/model-catalog.ts'
import { percentileBox } from '../src/shared/percentile-box.ts'
import { healPlaceholderJobs, placeholderJobResult } from '../src/shared/placeholder-jobs.ts'
import {
  belongsToWorldProject,
  ensureWorldProjectCollections,
  placeScanTransform,
  scanProjectId,
  shouldIncludeStoredScanInWorld,
  WORLD_SCAN_MAX_RADIUS_M,
} from './world/world_membership.ts'
import * as worldOrigin from './world/world_origin.ts'
import { type FloorSpan, forgetGoneScans, standGridScansClear } from './world/grid_clear.ts'
import { registerGeoreferenceRoutes } from './world/georef_routes.ts'
import { projectLocation } from './world/project_locations.ts'
import { registerScanGeoRoutes } from './world/scan_geo_routes.ts'
import { registerPlaceScanFileRoutes } from './world/place_scan_files.ts'
import { placeSummary } from './world/place_summary.ts'
import { registerScanDetailsRoutes, settleScanDetails } from './world/scan_details.ts'
import { registerScanLocationsRoute } from './world/scan_locations.ts'
import { registerVpsMapRoutes } from './vps/vps_map_routes.ts'
import { registerLocalizeRoute } from './vps/localize_route.ts'
import { reviewPhotos } from './photo_review.ts'
import { clearRgbdReference, locateInScan } from './vps/rgbd.ts'
import { editSceneGraph, pruneSceneGraph, querySceneGraph, sceneNeighbors, SceneGraphError, type SceneTag } from './scene_graph/graph.ts'
import { collectSceneTags, projectSceneGraph, compassFeatures } from './scene_graph/integration.ts'
import { queryProblem, type Query as VpsQuery } from './vps/position.ts'
import {
  deleteVpsMapsOfSession,
  releaseVpsMapsOfPlace,
  type VpsMapDeletionDeps,
  VpsMapJobRunningError,
} from './vps/vps_map_deletion.ts'
import { createVpsWorkerClient } from './vps/vps_worker.ts'
import {
  guessedSightingsNote, pruneThingSightings, pruneThingsToScans, runThingCorrespondence, scanTakesPartInThingMatching, scansLeftOutNote, thingLikesForScan,
  type DetectionLike, withoutGuessedSightings,
  type ScanDetectionInput,
} from './thing_match.ts'
import { readSidecarDetections } from './world/sidecar_detections.ts'
import { buildInventory, INVENTORY_SCHEMA_VERSION, inventoryCsv, type InventoryRow } from './inventory.ts'
import { tallyScansByFrame } from './place_frames.ts'
import { createPlaceMoves } from './place_moves.ts'
import { registerObservations } from './observations/routes.ts'
import { ObservationStore } from './observations/store.ts'
import { registerPlaceFrameRoutes } from './place_frame_routes.ts'
import { unsplatDownload } from './unsplat/download.ts'
import { registerCaptureReviewRoute } from './capture/capture_review_route.ts'
import { registerAssistRoutes } from './assist/assist_routes.ts'
import type { EvictedScan } from './world/scan_carry.ts'
import { fileQuestSession, type FilingResult, type QuestDestination } from './world/file_quest_session.ts'
import { createWorldHandOver, handOverAnswer } from './world/world_hand_over.ts'
import { frameIdOf, type FrameMismatchBody, type HandOverReport, type ScanFrameCounts } from '../src/world/frame-generations.ts'
import { composeWorldDocument, composeWorldExport, exportScanName, readScanGlb } from './world_export.ts'
import { surfaceRefiner } from './register/open3d.ts'
import { guardRegistrationPatch, type PlaceRegisterSfmHost, queuePlaceRegisterForScan, runPlaceRegisterJob } from './register/place_register.ts'
import {
  answerNeighbourMatch,
  createNeighbourMatchGate,
  NEIGHBOUR_MATCH_BUSY,
  NEIGHBOUR_MATCH_RETRY_AFTER_S,
  parseNeighbourMatchRequest,
} from './register/neighbour_match.ts'
import { NEIGHBOUR_MATCH_MAX_BYTES } from '../src/world/neighbour-match.ts'
import { runAlignScanJob } from './register/align_scan.ts'
import { sfmEnabled } from './register/place_register_sfm.ts'
import { sweepAllWorkDirs, WORK_ROOT_DIR } from './register/sfm_workspace.ts'
import type { Document } from '@gltf-transform/core'
import type {
  EditPatch,
  Floor,
  FrameObservation,
  GeoPose,
  MemberRole,
  PlaceArea,
  Project,
  ScanCalibration,
  ScanManifest,
  ScanManifestStatus,
  ScanQualitySummary,
  ScanSource,
  Thing,
  ThingObservation,
  Vec3,
  WorldJob,
  WorldJobStatus,
  WorldJobType,
  WorldMember,
  WorldProject,
  ReviewComment,
} from '../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCommand, stopLeftoverProcessGroups, stopProcessGroupsOnExit } from './subprocess.ts'
import { missingArtifact } from './optional_manifest.ts'
import { errorKind, isNotFound, readBytes, replaceFile } from './fs_util.ts'
import { readFileSync, type Stats, statSync } from 'node:fs'
import { scopedToken, issueGrant, findGrant } from './world/agent_grants.ts'
import { agentKeyFor, agentMcpTokens, agentMcpUnauthorized, handleAgentMcpRequest, type PlaceSource } from './agent_mcp/mcp_server.ts'
import { handleAgentModelRequest } from './agent_mcp/model_export.ts'
import { photoSessionMatches } from './photo_session.ts'
import { readPhotoCandidates } from './agent_mcp/spatial_candidates.ts'
import { createFilePlaceSource } from './agent_mcp/place_source.ts'
import { registerDraftReview } from './scene_agent/draft_review.ts'
import { registerSceneAgent } from './scene_agent/routes.ts'
import { activityPacket, activityRequest, activitySelection } from './scene_agent/activity_transfer.ts'
import { transferRequest, visitPair, versionPair } from './scene_agent/visit_transfer.ts'
import { sceneHubConfigured } from './scene_agent/hub.ts'
import { resolvePlacesFile } from './places_file.ts'

// An unguarded async callback anywhere below (there is no lint/type check that
// catches this) throws an unhandled rejection, and Node's default is to
// terminate the whole process on that — silently as far as this server is
// concerned, since nothing here was logging it. Every client this server
// serves loses their connection to fix one caller's edge case. Log loudly and
// keep running instead; a caller-scoped failure should stay caller-scoped.
// With a listener registered, Node reports the rejection here instead of exiting.
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] unhandled rejection — server would otherwise have exited on this:', reason)
})

// Sign-in switched on with no issuer would install the session guard and strict world auth below, and register no
// route anyone could sign in through (server/portal_auth.ts portalConfigProblem). Stop here, with the reason, instead.
const SIGN_IN_PROBLEM = portalConfigProblem(portalAuthConfig())
if (SIGN_IN_PROBLEM) {
  console.error(`[server] ${SIGN_IN_PROBLEM}`)
  process.exit(1)
}

const PORT = Number(process.env.PORT ?? 8000)
// The address the API listens on: 127.0.0.1, this machine only, unless LISTEN_HOST opens it to others (the Docker image
// sets 0.0.0.0). A value that is not an address would leave nothing to listen on: stop here, with the reason, instead.
// server/listen_host.ts says why the default changed.
const LISTEN = resolveListenHost(process.env[LISTEN_HOST_ENV])
if (LISTEN.host === null) {
  console.error(`[server] ${LISTEN.problem}`)
  process.exit(1)
}
const LISTEN_HOST = LISTEN.host
// HTTPS beside it for phones, when HTTPS_PORT asks (server/https_listen.ts; the Docker image does). A setting that
// cannot be read stops the server here, as a bad LISTEN_HOST does.
const HTTPS = httpsSettings((name) => process.env[name])
if (HTTPS.problem) {
  console.error(`[server] ${HTTPS.problem}`)
  process.exit(1)
}
// Vite dev-server port. Same variable name and default as vite.config.ts's read of
// process.env.VITE_PORT — deliberately parallel one-liners (see docs/foundation-updates/0002
// for the hostname precedent this follows), not a shared module.
const VITE_PORT = process.env.VITE_PORT ?? '5173'
const SERVER_STARTED_AT = Date.now()

// Hostname phones use to reach this box. The precedence order (env var → `tailscale status --json` → a
// *.ts.net.crt file in cwd → FALLBACK_HOSTNAME, `localhost`) is resolveHostnameWith in server/origin.ts, which
// also says why: vite.config.ts's resolveHostname() is the same algorithm for Node, kept parallel on purpose
// (docs/foundation-updates/0002). The probes below are the server half: the environment, the tailscale CLI and
// the working folder.
async function tailscaleDnsName(): Promise<string | null> {
  for (const bin of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const { success, stdout } = await runCommand(bin, {
        args: ['status', '--json'],
        stdout: 'piped',
        stderr: 'null',
        stdin: 'null',
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!success) continue
      const dns = JSON.parse(new TextDecoder().decode(stdout))?.Self?.DNSName
      if (typeof dns === 'string' && dns.length > 0) return dns
    } catch { /* not installed / not running / timed out — try next */ }
  }
  return null
}

async function workingFolderFiles(): Promise<string[]> {
  const names: string[] = []
  try {
    for (const entry of await fs.readdir(process.cwd(), { withFileTypes: true })) if (entry.isFile()) names.push(entry.name)
  } catch { /* unreadable cwd — nothing to find */ }
  return names
}

const { hostname: TAILSCALE_HOSTNAME, source: HOSTNAME_SOURCE } = await resolveHostnameWith({
  env: (name) => process.env[name],
  tailscaleDnsName,
  workingFolderFiles,
})
/** False when nothing named this machine and TAILSCALE_HOSTNAME is the neutral fallback, which no other device can reach. */
const HOSTNAME_FOUND = HOSTNAME_SOURCE !== 'default'
/**
 * On a Companion Hub (server/host_check.ts) the Hub gives phones this app's address, and Scan's install form has no host name
 * field, so the warning that tells a server of its own to set one is left out there, and the start log names the Hub's names.
 */
const ON_HUB = onCompanionHub(process.env)
console.log(`[server] Hostname: ${TAILSCALE_HOSTNAME} (via ${HOSTNAME_SOURCE})`)
if (!HOSTNAME_FOUND && !ON_HUB) console.warn(`[server] ${HOSTNAME_FALLBACK_WARNING}`)
if (ON_HUB) console.log(`[server] On a Companion Hub: phones reach Scan through the Hub, which routes to it by ${hubAppNames(process.env).join(', ')}.`)
const ALLOWED_ORIGIN_PREFIX = process.env.ALLOWED_ORIGIN_PREFIX ?? `https://${TAILSCALE_HOSTNAME}`

const SCANS_DIR    = process.env.SCANS_DIR    ?? './scans'
/** The mark a scans folder keeps once it has held a stored scan (markScansFolderHeld). */
const SCANS_HELD_MARK = '.held-a-scan'
// Companion Memory (CI-Server) target. Read once at boot so the memory-push job and
// the status route agree on whether the integration is wired.
const memoryPushCfg = memoryPushConfig()
/** What a memory-push on an install with no Companion Memory says to do. */
const MEMORY_PUSH_REMEDIATION = 'Companion Memory is not connected. Connect it from the Hub, or set CI_SERVER_URL and CI_SERVER_TOKEN.'
const SUMMARIES_DIR = process.env.SUMMARIES_DIR ?? './summaries'
const SESSIONS_DIR = process.env.SESSIONS_DIR ?? `${SCANS_DIR}/sessions`
const WORLDS_DIR = process.env.WORLDS_DIR ?? './worlds'
const MAX_KEYFRAMES_PER_SESSION = 2000
// Byte budget for one session's keyframe files (2 GiB by default). Checked before each write against the
// frames, depth maps and keyframes.jsonl already on disk, plus the frame and meta being sent
// (server/wp-a-keyframes.ts says what counts).
const KEYFRAME_SESSION_MAX_BYTES = Number(process.env.KEYFRAME_SESSION_MAX_BYTES ?? '') || KEYFRAME_SESSION_DEFAULT_MAX_BYTES
// Strict world auth is on once sign-in is on, or when WORLD_STRICT_AUTH=1 or SCAN_REQUIRE_AUTH=1 asks
// for it: a world write needs that world's token.
const WORLD_STRICT_AUTH = worldStrictAuthOn((name) => process.env[name], portalAuthConfig().enabled)
// The agent MCP server (server/agent_mcp/, docs/operations/AGENT_MCP.md): off unless AGENT_MCP=1, because what it
// answers goes on to the agent's model provider. AGENT_MCP_PHOTOS=1 adds get_scan_photo, which hands an agent camera
// frames. AGENT_MCP_URL_KEYS=1 takes a key in `?token=`, a legacy opt-in. Use the OAuth bridge for ChatGPT.
// AGENT_MCP_VALUES=1 adds objects' values to `inventory`: with them, an inventory is a list of what is worth taking.
// Hub's private switch is intentionally separate from the legacy share-link mode.
const PRIVATE_AGENT_MCP = ['true','1'].includes(process.env.AGENT_MCP_PRIVATE ?? '')
const AGENT_MCP = PRIVATE_AGENT_MCP || process.env.AGENT_MCP === '1'
const agentUse = new Map<string, string>()
const AGENT_MCP_PHOTOS = process.env.AGENT_MCP_PHOTOS === '1'
const AGENT_MCP_VALUES = process.env.AGENT_MCP_VALUES === '1'
const AGENT_MCP_URL_KEYS = AGENT_MCP && !PRIVATE_AGENT_MCP && process.env.AGENT_MCP_URL_KEYS === '1'
// The server's version: the agent MCP server reports it in its initialize answer and /health names it (Settings >
// Your server > Details on the phone).
const PACKAGE_VERSION = (() => {
  try {
    return String((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version ?? '0.0.0')
  } catch {
    return '0.0.0'
  }
})()
// /infer hardening knobs
const INFER_MAX_IMAGE_BYTES = Number(process.env.INFER_MAX_IMAGE_BYTES ?? '') || 12_000_000
// Thumbnail sample rate for a person clip. Low because the clip itself is the
// artifact — these frames exist only for the editor's preview, not to feed a
// reconstruction.
const PERSON_THUMBNAIL_FPS = 1
// /ingest-video guard: reject an upload over this many bytes, judged by Content-Length or, when that
// header is absent, by the bytes as they arrive.
const INGEST_MAX_VIDEO_BYTES = Number(process.env.INGEST_MAX_VIDEO_BYTES ?? '') || 1_500_000_000
// /ingest-photos guard: the whole photo upload, in bytes. The default is the count cap (1000) at 1.5 MB a
// photo, so a full 512-photo tripod capture at about 1 MB a photo is admitted. Refused by Content-Length before
// any photo is written, or once the bytes that arrive pass it, and then the photos written so far are removed.
const INGEST_MAX_PHOTOS_BYTES = Number(process.env.INGEST_MAX_PHOTOS_BYTES ?? '') || 1_500_000_000
// /ingest-photos: most photos one upload may carry. A tripod capture tops out at 8 spots (STATION_MAX)
// of 64 photos a sweep (SWEEP_MAX_FRAMES), 512 in all, so 1000 leaves room for a gallery set. Each photo
// is also capped at UPLOAD_MAX_FRAME_BYTES. No photo past the count is written, a photo is cut off at its
// cap, and an upload over either is refused and the photos written for it removed.
const INGEST_MAX_PHOTOS_COUNT = Number(process.env.INGEST_MAX_PHOTOS_COUNT ?? '') || 1000
// /ingest-video and /ingest-photos: the parts a body may have besides its photos. A video upload has ten at most
// (video, poseTrack and eight text fields), and a photo upload six text fields, so 32 leaves room for a client's
// own extras while a body of many tiny parts is refused before it costs any memory (server/multipart_stream.ts).
const INGEST_SPARE_PARTS = 32
// /ingest-video and /ingest-photos together: most uploads taken at once (server/ingest_slots.ts). Default 16,
// twice MAX_TAKE_MEMBERS, since a take's phones upload their clips together and a walkthrough may be ingesting.
const INGEST_MAX_CONCURRENT = ingestSlotLimit(process.env[INGEST_MAX_CONCURRENT_ENV])
// Deadline for each ingest script (node). When it passes, the node child is sent SIGKILL. A walkthrough
// video or a photo upload then fails with the reason rather than waiting forever. A person-mode video keeps
// its clip and continues with zero frames. Each takes an env override. Only that child is signalled:
// ingest-video.mjs runs ffprobe and ffmpeg through execFileSync, so a stuck one can keep running as a
// grandchild. ingest-photos.mjs runs neither tool. Killing the whole process group is a follow-up.
const DEFAULT_INGEST_TIMEOUT_MS = 30 * 60 * 1000
// Caps for the routes with no ingest cap of their own (each takes an env override). A scan GLB is the
// largest. A keyframe or reference photo is one JPEG frame; the iOS app sends 1920px at 0.9, others 1280px at 0.8.
// A summary is a text file.
const UPLOAD_MAX_SCAN_BYTES = Number(process.env.UPLOAD_MAX_SCAN_BYTES ?? '') || 300_000_000
const UPLOAD_MAX_FRAME_BYTES = Number(process.env.UPLOAD_MAX_FRAME_BYTES ?? '') || 12_000_000
const UPLOAD_MAX_SUMMARY_BYTES = Number(process.env.UPLOAD_MAX_SUMMARY_BYTES ?? '') || 2_000_000
// A Place record is a few KB, so this bounds a PUT or POST /projects body.
const PLACE_JSON_MAX_BYTES = 1_000_000
// Auto-enqueue a splat-finish job when splat-train completes ok (kill switch: SPLAT_FINISH_AUTO=0).
const SPLAT_FINISH_AUTO = process.env.SPLAT_FINISH_AUTO !== '0'
// splat-finish takes faint blobs out before it writes the small files (server/splat/splat_clean.ts). Off unless '1'.
const SPLAT_FINISH_CLEAN = process.env.SPLAT_FINISH_CLEAN === '1'
// Auto-enqueue a floor-plan job when lingbot-map-reconstruct completes ok (kill switch: FLOORPLAN_AUTO=0).
const FLOORPLAN_AUTO = process.env.FLOORPLAN_AUTO !== '0'
/**
 * Which trainer a `splat-train` job spawns. 'brush' (the default, and every
 * deployment that predates this variable), 'spirula', or 'splatkit' (our Metal
 * trainer, on an Apple silicon Mac).
 *
 * One job type, two interchangeable drivers — not a second job type, because
 * nothing downstream differs: both land <base>.splat.ply and a
 * <base>.splat-train.manifest.json, and splat-finish / splat-detect consume
 * those by name. A `splat-train-spirula` job would have duplicated the whole
 * chain to change one argv (ADR 0001).
 *
 * Anything unrecognised falls back to Brush rather than failing the job: a
 * typo'd env var must not silently stop a fleet from reconstructing.
 */
const SPLAT_BACKEND: 'brush' | 'spirula' | 'splatkit' = (() => {
  const named = process.env.SPLAT_BACKEND?.trim().toLowerCase()
  return named === 'spirula' || named === 'splatkit' ? named : 'brush'
})()
const ENGINE_LOAD_WAIT_MS = 15_000 // max time /infer waits for the model to finish loading
const INFER_TIMEOUT_MS = 60_000    // hard cap on a single engine.infer() call

/**
 * Path to a repo script (scripts/…), as a native OS path.
 *
 * `new URL(rel, import.meta.url).pathname` is *not* that: on Windows it yields
 * `/C:/devel/…`, which a child process then resolves against the drive root as
 * `C:\C:\devel\…` and the spawned process fails with "Cannot find module".
 * `fileURLToPath` is the conversion that respects the platform.
 */
function localScriptPath(relative: string): string {
  return fileURLToPath(new URL(relative, REPO_ROOT))
}

const LINGBOT_MAP_SCRIPT = process.env.LINGBOT_MAP_SCRIPT ??
  localScriptPath('./scripts/lingbot_map_worker.py')

// Who may call the Scan from a browser: the shells (iOS, Android, desktop), the tailnet host and prefix, and the
// app's own public address. Localhost and LAN addresses are admitted only with ALLOW_DEV_ORIGINS=1. The rules
// are in server/origin.ts; CORS, the WebSocket upgrade and the file routes all ask them.
const ORIGIN_ALLOWLIST: OriginAllowlist = {
  prefix: ALLOWED_ORIGIN_PREFIX,
  // The fallback names no tailnet machine, so it admits nothing beyond what ALLOWED_ORIGIN_PREFIX already does.
  tailnetOrigin: HOSTNAME_FOUND ? `https://${TAILSCALE_HOSTNAME}` : null,
  publicOrigin: originOf(portalAuthConfig().publicBaseUrl),
  devOrigins: process.env.ALLOW_DEV_ORIGINS === '1',
}

function isAllowedOrigin(origin: string): boolean {
  return isAllowedByList(origin, ORIGIN_ALLOWLIST)
}

// Before the loop below, which would make these unseen (openScansDir). The scans folder first: the sessions folder is in
// it unless SESSIONS_DIR says otherwise, and making that one would make it.
const SCANS = await openScansDir(SCANS_DIR)
// A scans folder that holds a scan at start is this install's own from then on (markScansFolderHeld).
if ((await storedScanNames()).length > 0) await markScansFolderHeld()
const SESSIONS = await openSessionsDir(SESSIONS_DIR)
for (const dir of [SCANS_DIR, SUMMARIES_DIR, SESSIONS_DIR, WORLDS_DIR]) {
  try { await fs.mkdir(dir, { recursive: true }) } catch { /* already exists */ }
}

// Sign-in sessions outlast a restart: with sign-in on and SESSION_SECRET unset, the key that signs them is made on the
// first start and kept in the worlds folder, and read back on every later one (server/session_secret.ts). Here, before
// the configs that sign and check sessions are built below.
const BOOT_SESSION_SECRET = await sessionSecretAtBoot({
  signInOn: portalAuthConfig().enabled,
  sessionSecret: process.env.SESSION_SECRET,
  worldsDir: WORLDS_DIR,
})
if (BOOT_SESSION_SECRET.secret !== null) setFallbackSessionSecret(BOOT_SESSION_SECRET.secret)
if (BOOT_SESSION_SECRET.note !== null) {
  if (BOOT_SESSION_SECRET.warn) console.warn(`[server] ${BOOT_SESSION_SECRET.note}`)
  else console.log(`[server] ${BOOT_SESSION_SECRET.note}`)
}
// The sessions signed out on this server (LOGIN-06, server/session_revocations.ts), kept in the worlds folder as the key
// above is: both outlast a restart.
const BOOT_REVOCATIONS = await keepSessionRevocationsIn(WORLDS_DIR)
if (BOOT_REVOCATIONS.note !== null) {
  if (BOOT_REVOCATIONS.warn) console.warn(`[server] ${BOOT_REVOCATIONS.note}`)
  else console.log(`[server] ${BOOT_REVOCATIONS.note}`)
}
// The pairing with the owner's Companion Account (server/portal_pairing.ts), kept in the worlds folder too. Read only while
// sign-in is on, the only time its routes exist and the data routes read it, and before registerPortalAuth below logs
// which Portal tokens the data routes take.
const BOOT_PAIRING = signInEnabled(portalAuthConfig()) ? await keepPortalPairingIn(WORLDS_DIR) : { note: null, warn: false }
if (BOOT_PAIRING.note !== null) {
  if (BOOT_PAIRING.warn) console.warn(`[server] ${BOOT_PAIRING.note}`)
  else console.log(`[server] ${BOOT_PAIRING.note}`)
}

// ── Event broadcast hub (/events WebSocket) ───────────────────────────────────
/**
 * Which world (and so which Place) an event concerns, sent as the message's `scope` field beside the EventPayload
 * fields (src/shared/events.ts is unchanged), so a client can keep the events of the world it shows (F-09). An event
 * about no one world (a session starting, a scan deleted, the stores cleared) has no scope.
 */
interface EventScope {
  worldId: string
  slug: string
  projectId: string | null
}

/** The scope of a world's events. */
function scopeOfWorld(world: Pick<WorldProject, 'worldId' | 'shareSlug' | 'projectId'>): EventScope {
  return { worldId: world.worldId, slug: world.shareSlug, projectId: world.projectId ?? null }
}

/** The scope of the world a slug names, as synthesizeWorld names a new world's id. */
function scopeOfSlug(slug: string, projectId: string | null): EventScope {
  return { worldId: `world-${safeSlug(slug)}`, slug: safeSlug(slug), projectId }
}

/**
 * Every open /events socket, and the world it asked for with `/events?world=<slug>`, if it asked. A socket that asked
 * for one world is sent that world's events and the ones that have no scope; one that did not ask is sent all of them.
 */
const eventSockets = new Map<RoomSocket, { world: string | null }>()

/**
 * Phone console records (POST /client-logs) are fanned out to every /events socket only with this debug setting on:
 * they are a phone's console, and every connected socket used to receive them (F-09). They are always written to
 * client-logs.jsonl and the server log. `npm run logs:watch` reads them from /events, so it needs the setting.
 */
const CLIENT_LOGS_BROADCAST = process.env.CLIENT_LOGS_BROADCAST === '1'

function broadcast(event: EventPayload, scope?: EventScope): void {
  if (event.type === EVENT.CLIENT_LOG && !CLIENT_LOGS_BROADCAST) return
  const msg = JSON.stringify({ ...event, ...(scope ? { scope } : {}), at: Date.now() })
  for (const [ws, subscription] of eventSockets) {
    if (scope && subscription.world !== null && subscription.world !== scope.slug) continue
    try {
      if (ws.readyState === WS_OPEN) ws.send(msg)
    } catch { /* client gone — close handler will clean up */ }
  }
}

/**
 * `broadcast` for an event about several worlds, each socket told once. A socket that asked for one of `scopes` gets it with
 * that world's scope. One that asked for none gets it with the first: the editor asks for none, so a message per world would
 * reach it once per world.
 */
function broadcastToWorlds(event: EventPayload, scopes: readonly EventScope[]): void {
  const first = scopes[0]
  if (!first) return broadcast(event)
  const at = Date.now()
  const messages = new Map(scopes.map((scope) => [scope.slug, JSON.stringify({ ...event, scope, at })]))
  for (const [ws, subscription] of eventSockets) {
    const msg = messages.get(subscription.world ?? first.slug)
    if (msg === undefined) continue
    try {
      if (ws.readyState === WS_OPEN) ws.send(msg)
    } catch { /* the client is gone: its close handler cleans up */ }
  }
}

// Module-level WorldJob pump (ADR 0003 "Single-flight execution" and its
// amendment for independent workers) mirrors the retired JobQueue's _jobs/_pump()/_working
// pattern (docs/factory/01-merge-jobs/0005 retired the class itself; see
// jobs.ts's header). Dispatch itself (`_dispatchWorldJob`, defined further
// down) stays in main.ts since it needs loadWorld/updateWorld/broadcast and
// the per-type _run*Job functions; only the queue + pump primitive lives in
// world_job_pump.ts, so it's unit-testable in isolation.
const worldJobPump = new WorldJobPump(
  // The pump gives each dispatch an AbortSignal that aborts at its deadline, and the dispatch forwards it to every
  // runner that can stop on it (F-27): see RUNNERS_WITHOUT_SIGNAL for the ones that cannot, and why.
  (slug, jobId, signal) => _dispatchWorldJob(slug, jobId, signal),
  {
    // Multiple independent workers are opt-in. Jobs on a single machine keep one global slot.
    maxConcurrent: process.env.SCAN_COMPUTE_DIR ? Number(process.env.SCAN_COMPUTE_SLOTS ?? 1) : 1,
    parallelJob: async (slug, jobId) => {
      const world = await loadWorld(slug)
      const job = world.jobs.find((j) => j.jobId === jobId)
      if (!job || job.status !== 'queued' || (job.type !== 'colmap-poses' && job.type !== 'splat-train')) return null
      const scan = scanForJob(job, world)
      if (!scan?.sessionId) return null
      return { type: job.type, scanId: scan.scanId, filename: scan.filename, sessionId: scan.sessionId }
    },
    // A job still running one grace period past its deadline is failed here. This only records the outcome.
    onDeadline: (slug, jobId) => failOverdueWorldJob(slug, jobId),
    // A runner whose last write to the world file threw leaves its job `processing` with nothing running it: said so here.
    // Then a scan nothing else is waiting to work on goes to Memory, in a Place where a person said yes to that.
    afterDispatch: async (slug, jobId) => {
      await failLostWorldJobs(slug, jobId)
      await keepMemoryAfter(slug, jobId)
    },
  },
)

// What a phone's saved walk is made into without being asked for (server/auto_build.ts). SCAN_BUILD_AFTER_MIN=0: nothing.
const AUTO_BUILD_AFTER_MS = autoBuildAfterMs(process.env.SCAN_BUILD_AFTER_MIN)
const autoBuild = AUTO_BUILD_AFTER_MS === null ? null : new AutoBuild({
  afterMs: AUTO_BUILD_AFTER_MS,
  busy: () => !worldJobPump.idle,
  makes: async () => {
    const report = await probeCapabilities({ versions: false, env: HUB_LINK.env })
    const ready = new Set(report.pipelines.filter((stage) => stage.status === 'ready').map((stage) => stage.id))
    const trainer = SPLAT_BACKEND === 'brush' ? 'splat-train' : `splat-train-${SPLAT_BACKEND}`
    return [
      ...(ready.has('lingbot-map-reconstruct') ? ['lingbot-map-reconstruct' as const] : []),
      ...(ready.has(trainer) ? ['splat-train' as const] : []),
    ]
  },
  queue: async (filename, type) => {
    if (scanIsBeingDeleted(filename)) return false
    const place = await worldOfStoredScan(filename)
    const { value: job } = await updateWorld(place.slug, (world) => {
      const scan = world.scans.find((candidate) => candidate.filename === filename)
      if (!scan || world.jobs.some((other) => other.type === type && other.scanId === scan.scanId)) return null
      const queued = findOrCreateWorldJob(world, type, scan.scanId, { source: 'auto-build' })
      return queued.created ? queued.job : null
    })
    if (job) await completeJobSoon(place.slug, job.jobId)
    return job !== null
  },
})

/**
 * Has a scan wait for its build where its walk is closed with enough photos. Photos and scans can wait on a phone, so either
 * may come last. A copy saved in the middle of a walk is left out: the finished walk comes as a scan of its own.
 */
async function buildClosedWalk(filename: string): Promise<void> {
  try {
    const scan = autoBuild && await readScanSidecar(filename)
    const walk = typeof scan?.['sessionId'] === 'string' && scan['autoSaved'] !== true ? await sessionRecordOf(scan['sessionId']) : null
    if (walk?.['finalizedAt'] && Number(walk['keyframeCount']) >= MIN_WALK_KEYFRAMES) autoBuild?.saved(filename)
  } catch (error) {
    console.warn(`[auto-build] could not look at the walk of ${escapeControlChars(filename)} (${errorKind(error)})`)
  }
}

// Boot-time crash recovery (ADR 0003 "Crash recovery") runs at the bottom of
// this file, right before `serve(...)` — NOT here. Recovery seeds the
// pump synchronously (`worldJobPump.enqueue`), and dispatch for a recovered
// job can reach the generic placeholder-completion path (`sleep`, defined
// below) or any `_run*Job` helper's module-level `const` dependencies
// (`KEYFRAME_JOB_TYPES`, `LINGBOT_MAP_ARTIFACTS`, the ingest script path
// consts, …) while those top-level statements haven't executed yet —
// calling it this early raced ahead of their initializers and threw
// "Cannot access '<name>' before initialization" (TDZ), silently swallowed
// by `_dispatchWorldJob`'s own try/catch, permanently stranding the
// recovered job in `processing` (verified with a standalone repro: the
// first pump dispatch reliably hit the TDZ before the later `const`
// initializer ran). Running recovery only once every other top-level
// statement has executed — immediately before `serve(...)` — removes the
// race while still satisfying ADR 0003's actual requirement: recovery
// completes before the server starts accepting requests.

// A Hub link (`npm run hub -- connect`, server/hub_link.ts) stands over OLLAMA_HOST, OLLAMA_API_KEY and OLLAMA_MODEL.
const HUB_LINK = await hubLinkAtBoot(WORLDS_DIR, (name) => process.env[name])
if (HUB_LINK.note !== null) {
  if (HUB_LINK.warn) console.warn(`[server] ${HUB_LINK.note}`)
  else console.log(`[server] ${HUB_LINK.note}`)
}

/** What to do when a pool fails while the server uses a Hub link, for the log line that follows the failure's own. */
const HUB_LINK_ADVICE = HUB_LINK.link === null ? null
  : 'This server uses a Hub link: `npm run hub -- status` shows whether the Hub\'s pool answers; when it refuses the key, ' +
    'run `npm run hub -- connect` and restart the server.'

const HUB_POOL_NOT_LOADED = "The Companion Hub's model pool did not load. The server log says why; a later capture tries again."

let modelLoaded = false
const engine = new InferenceEngine({ env: HUB_LINK.env })
const recognition = new RecognitionPool(engine, HUB_LINK.env)
void recognition.warm()
if (engine.mode === 'ollama' && HUB_LINK.env('OLLAMA_MODEL') === undefined) {
  console.log(formatSetupBanner())
}
// A load that failed (the model server was not there yet) is tried again when a frame comes, this long after it failed.
// Not the engines that read a model from this disk: they wait for no server, and each attempt reads it into memory again.
const ENGINE_RETRY_MS = 10_000
let engineLoading: Promise<void> | null = null
let engineFailedAt = -Infinity

/** Loads the engine, one attempt at a time. Resolves when the attempt ends, or at once when there is none to make. */
function loadEngine(): Promise<void> {
  if (engineLoading) return engineLoading
  const waits = engine.mode === 'onnx' || engine.mode === 'libreyolo26' ? Infinity : ENGINE_RETRY_MS
  if (modelLoaded || Date.now() - engineFailedAt < waits) return Promise.resolve()
  engineLoading = engine.load().then(() => {
    console.log('[server] Model sessions ready')
    modelLoaded = true
  }).catch((e) => {
    engineFailedAt = Date.now()
    console.error('[server] Model load failed:', e.message)
    if (HUB_LINK_ADVICE) console.error(`[server] ${HUB_LINK_ADVICE}`)
    // The server never falls back to WebGPU: the browser's on-device path is opt-in and separate.
    console.error('[server] Running in server-only mode: inference is unavailable, so scans get no object labels (GET /health reports engineLoadState)')
  }).finally(() => {
    engineLoading = null
  })
  return engineLoading
}
void loadEngine()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const app = new Hono()
// /events and /rtc-signal upgrade through @hono/node-ws, which runs the upgrade request through the routes and their
// middleware first; injectWebSocket, at the end of this file, attaches it to the server.
const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app })
// Gates the phone and viewer roles of /rtc-signal (the experimental live preview). The server reads the client build's
// own variable on purpose (FN-121): the client bundle reads VITE_ENABLE_WEBRTC_LIVE at build time (src/rtc/feature.ts),
// and one name in one .env means the page that offers the preview and the server that relays it cannot disagree.
// Coordinated capture (`role=capture`) is not gated by it.
const WEBRTC_LIVE_ENABLED = process.env.VITE_ENABLE_WEBRTC_LIVE === 'true'

/** Thrown by `jsonBody` for a body over the cap; app.onError answers 413. */
class JsonBodyTooLargeError extends Error {
  constructor() {
    super(`request body exceeds ${PLACE_JSON_MAX_BYTES} bytes`)
    this.name = 'JsonBodyTooLargeError'
  }
}

/** Thrown by `jsonBody` for a body that is not sent as JSON; app.onError answers 415. */
class JsonContentTypeError extends Error {
  constructor() {
    super('request body is not sent as application/json')
    this.name = 'JsonContentTypeError'
  }
}

/** The answer to a JSON route's body sent as anything else (415). */
const NOT_JSON_BODY = { error: 'Send the body as JSON, with Content-Type: application/json.', code: 'unsupported-media-type' }

/**
 * Whether a body read as text may be taken for JSON (S-06 of the 2026-12-02 iOS review): it is blank, or it came with
 * Content-Type: application/json (isJsonContentType, server/wp-a-body.ts). A page on another site can send `text/plain`
 * or a form here with no CORS preflight, and with sign-in off such a body was read as the JSON it spelled. A blank body
 * is taken whatever it is sent as, because the web page opens a session with an empty POST /sessions and no
 * Content-Type (src/capture/keyframes.ts). So a POST with no body from another site still reaches its route, as a
 * multipart upload does: sign-in is what stops those.
 */
function sentAsJson(req: Request, text: string): boolean {
  return text.trim() === '' || isJsonContentType(req.headers.get('content-type'))
}

/**
 * A JSON request body, read under the cap POST /worlds/:slug/patches has always had (PLACE_JSON_MAX_BYTES, 1 MB),
 * counted as it arrives (server/wp-a-body.ts), for the routes that used to call `c.req.json()` with no cap at all
 * (FN-112). A body that is not JSON, or cannot be read, reads as `{}`, as `c.req.json().catch(() => ({}))` did; a body
 * over the cap throws `JsonBodyTooLargeError`, which app.onError answers with a 413; and a body that is not blank and
 * not sent as application/json throws `JsonContentTypeError`, which it answers with a 415 (sentAsJson).
 */
async function jsonBody(c: { req: { raw: Request } }): Promise<unknown> {
  const text = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES).catch(() => '')
  if (text === null) throw new JsonBodyTooLargeError()
  if (!sentAsJson(c.req.raw, text)) throw new JsonContentTypeError()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

app.onError((err, c) => {
  if (err instanceof OwnershipUnavailable) return c.json({ error: 'The server could not verify ownership. Try again later.' }, 503)
  if (err instanceof WorldNotFoundError) return c.json(WORLD_NOT_FOUND, 404)
  if (err instanceof JobQueueFullError) {
    return c.json({
      error: `${JOB_REQUEST_MAX_WAITING} jobs are already waiting in this world. Try again when some have finished.`,
      code: 'queue-full',
    }, 503, { 'Retry-After': '60' })
  }
  if (err instanceof JsonBodyTooLargeError) return c.json({ error: `The request is over ${PLACE_JSON_MAX_BYTES} bytes.` }, 413)
  if (err instanceof JsonContentTypeError) return c.json(NOT_JSON_BODY, 415)
  console.error('[server-error]', err)
  // The detail stays in the log. A file error's message names the server path it failed on, which is no client's
  // business (FN-118), so the reply is generic.
  return c.json({ error: 'Internal server error' }, 500)
})

// Request log: the path only. Tokens travel in query strings, so a logged query is a logged credential.
app.use(redactedRequestLogger())
// DNS rebinding (S-06 of the 2026-12-02 iOS review): a request whose Host header names neither this machine nor a name
// it is configured with is answered 421 before any route or socket upgrade runs. server/host_check.ts says which names
// are answered, and the log says once for each refused name how to allow it.
const HOST_ALLOWLIST = hostAllowlist({
  // On a Companion Hub the app is reached by the names the Hub sets in its env, which its Traefik routers match on
  // (HUB_APP_HOST_VARIABLES). Unset anywhere else.
  names: [TAILSCALE_HOSTNAME, ...HUB_APP_HOST_VARIABLES.map((name) => process.env[name])],
  // FDANYONE_CALLBACK_BASE is where the 4D subsystem fetches clips from, so its host names this machine too.
  urls: [ALLOWED_ORIGIN_PREFIX, portalAuthConfig().publicBaseUrl, process.env.FDANYONE_CALLBACK_BASE],
  // And on a Hub the names that reach the app past Traefik: the Hub's list for it (HUB_GATEWAY_ALLOWED_HOSTS: its
  // tailnet names, host.docker.internal, its LAN names), or on a Hub that writes none, the entries that name no
  // particular Hub.
  hubHosts: hubAllowedHosts(process.env),
})
app.use(hostGuard(HOST_ALLOWLIST, (line) => console.warn(`[server] ${line}`)))

// Scoped keys are header-only. Also reject them on anonymous routes, even on a
// developer install where the same request without credentials might be public.
app.use('*', async (c, next) => {
  const query = c.req.query('token')
  const header = c.req.header('authorization')
  if ((query && agentMcpTokens(query, null, true).some(scopedToken)) ||
      (header && c.req.path !== '/api/mcp' && !c.req.path.startsWith('/api/mcp/models/') &&
        agentMcpTokens(null, header).some(scopedToken))) {
    return c.json({ error: 'This key is only for the Scan MCP endpoint, in an Authorization header.' }, 403)
  }
  return next()
})

// Who the client is behind a proxy (C-02 of the 2026-12-02 iOS review): X-Forwarded-For, -Proto and -Host are believed
// from a proxy on this machine (Vite) and from the ones HUB_TRUSTED_PROXY_CIDRS lists (a Companion Hub writes Traefik's
// address and its edge hops there), and from no one else. A forwarded host must be one of the names above. Sign-in reads
// them for the address it sends people back to, its per-address budgets and a cookie's Secure flag, and the share links
// for their base (clientBaseUrl). server/forwarded.ts has the rules.
const TRUSTED_PROXIES = trustedProxies(process.env[TRUSTED_PROXIES_VARIABLE])
const IGNORED_PROXIES = ignoredProxiesLine(TRUSTED_PROXIES)
if (IGNORED_PROXIES) console.warn(`[server] ${IGNORED_PROXIES}`)
if (TRUSTED_PROXIES.ranges.length > 0) {
  console.log(`[server] Forwarded headers are believed from this machine and from ${TRUSTED_PROXIES_VARIABLE}: ${TRUSTED_PROXIES.ranges.join(', ')}`)
}
const FORWARDED = forwardedView({ proxies: TRUSTED_PROXIES, hosts: HOST_ALLOWLIST, warn: (line) => console.warn(`[server] ${line}`) })
// A file of the bundle, as the static handler at the end of this file serves it, goes out without the headers the CORS
// layer below adds to every answer (dropCorsHeaders in server/wp-a-static.ts says why). This runs ahead of the layer, so
// it sees the answer after the layer has added them.
const STATIC_FILE_REQUESTS = new WeakSet<Request>()
app.use(async (c, next) => {
  await next()
  if (STATIC_FILE_REQUESTS.has(c.req.raw)) dropCorsHeaders(c.res.headers)
})
app.use(
  cors({
    origin: (origin, c) => {
      if (process.env.DEBUG_CORS === '1') {
        console.log(`[server] CORS check: origin=${escapeControlChars(origin)}, prefix=${ALLOWED_ORIGIN_PREFIX}`)
      }
      if (!origin) return ALLOWED_ORIGIN_PREFIX
      if (isAllowedOrigin(origin) || isOwnHttpsPage(origin, c.req.url)) {
        return origin
      }
      console.warn(`[server] CORS rejected origin: ${escapeControlChars(origin)}`)
      return ''
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // MCP-Protocol-Version: the "Connect an AI agent" page tests /api/mcp as an agent would, with the header an agent
    // sends after initialize. In the app the page's origin is not the server's, so the header has to be allowed here.
    // Idempotency-Key: a native shell names its scan upload with it from another origin (src/capture/scan-outbox-page.ts).
    allowHeaders: ['Content-Type', 'Authorization', 'MCP-Protocol-Version', 'Idempotency-Key', 'X-Scan-Owner'],
    exposeHeaders: ['X-Scan-Engine','X-Inference-Ms'],
    credentials: true,
  }),
)

// A write that another origin made in a signed-in browser, carried by the session cookie alone, is refused on every
// route (portal_auth.ts isCrossOriginCookieWrite): the guard below and the world routes would take that cookie as the
// person's. Every Hub app is a subdomain of one parent domain, so the cookie's SameSite=Lax does not keep it off.
// Where the browser sends no Fetch Metadata (plain http), the page's Origin must be the origin the request reached, as
// FORWARDED reads it (through Vite, the page Vite forwards), or one the Scan's pages are served at: APP_BASE_URL or
// ALLOWED_ORIGIN_PREFIX, each matched whole, port and all. Not every origin the CORS layer above admits: it takes every
// port of the prefix. With ALLOW_DEV_ORIGINS=1 it also takes every private-network address on any port, which is where
// the other apps on a LAN are.
const OWN_PAGE_ORIGINS: ReadonlySet<string> = new Set(
  [ORIGIN_ALLOWLIST.publicOrigin, originOf(ALLOWED_ORIGIN_PREFIX)].filter((origin): origin is string => origin !== null),
)
app.use(refuseCrossOriginCookieWrites((origin, c) => {
  const page = originOf(origin)
  return page !== null && (page === FORWARDED.read(c).origin || OWN_PAGE_ORIGINS.has(page) || isOwnHttpsPage(page, c.req.url))
}))

// This constant describes only the installed UI protocol. Never relay an app
// response, credentials or account data to a cross-origin readiness check. What
// the CORS layer above set for an allowed origin, credentials included, goes.
app.get('/companion-activities.json', async c => {
  dropCorsHeaders(c.res.headers)
  c.header('Cache-Control', 'no-store')
  c.header('Access-Control-Allow-Origin', '*')
  const file = await fs.readFile(STATIC_DIR + '/companion-activities.json', 'utf8').catch(() => '')
  const marker = { app:'ci-web-xr-scan', version:1 }
  if (file.trim() !== JSON.stringify(marker)) return c.json({ error:'Unavailable.' }, 404)
  return c.json(marker)
})

// Once sign-in is on, every data, write and compute route needs a Companion session, because the
// Scan can be reached from the public web. /health, /authenticate/* and the app bundle stay open.
// SCAN_REQUIRE_AUTH=1 applies the same gate with sign-in off, and then no request gets in.
const SESSION_GUARDED_PATHS = [
  '/capture', '/capabilities', '/infer', '/client-logs', '/upload-scan', '/upload-summary', '/scans',
  '/scan-locations', '/project-locations', '/sessions', '/takes', '/ingest-video', '/ingest-photos',
  '/process-scan', '/projects', '/jobs', '/events', '/rtc-signal', '/memory/status', '/map-tiles',
]
const scanAuthCfg = portalAuthConfig()
// With sign-in on, a world's member token made by an account answers to it (WorldMember.createdBy): once the account is
// off the allowlist the token opens nothing, as a revoked one, wherever it is presented. The server's own tokens and
// those made with no account behind them answer to nobody (server/world/world_members.ts).
if (signInEnabled(scanAuthCfg)) useCreatorCheck((creator) => isAllowedEmail(scanAuthCfg, creator.email), true)
// The off-box 4d-capture service has no Companion Account. It fetches a take's clips and pose tracks with this token,
// and the guard admits it on exactly those two GET routes (portal_auth.ts isPersonClipFetch). server/person4d sends the
// same token to the service.
const FDANYONE_TOKEN = process.env.FDANYONE_TOKEN ?? ''
// Whether the guard below goes in. The start-up warning for an API other machines can reach reads it too (serve, below).
const SESSION_GUARD_ON = scanAuthCfg.enabled || process.env.SCAN_REQUIRE_AUTH === '1'
// A keyframe photo makes its own check (keyframeDenial, at its route): a Companion session, as the guard asks, or a token
// of a Place whose scans it belongs to, so a person a Place was shared with sees the photos its frames and inventory
// name. The measured depth map beside it stays behind the guard.
const KEYFRAME_PATH = /^\/sessions\/[^/]+\/keyframes\/([^/]+)$/
const isKeyframeFetch = (c: Context): boolean => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return false
  const file = KEYFRAME_PATH.exec(c.req.path)?.[1]
  return file !== undefined && KEYFRAME_FILE_RE.test(file)
}
if (SESSION_GUARD_ON) {
  const sessionGuard = requireScanSession(scanAuthCfg, (c) => isPersonClipFetch(c, FDANYONE_TOKEN) || isKeyframeFetch(c))
  for (const path of SESSION_GUARDED_PATHS) {
    app.use(path, sessionGuard)
    app.use(`${path}/*`, sessionGuard)
  }
  // The world list and creation need a session.
  app.use('/worlds', sessionGuard)
  // One world's routes take that world's token in place of a session, so a link works with no account. Their own gate
  // answers a request that brings neither before any route looks for the world (worldRouteGate). Hono's
  // `/worlds/:slug/*` matches `/worlds/<slug>` itself too.
  app.use('/worlds/:slug/*', worldRouteGate)
}
// SCAN_REQUIRE_AUTH=public, with sign-in off: the same routes, and every /worlds/<slug> route, answer this machine and
// private networks only, and a request from the internet gets 403 (LOGIN-10, server/public_gate.ts says why it is not the
// default). It reads the whole of FORWARDED's reading: whether the peer is a trusted proxy decides what else it looks at.
if (publicGateOn(process.env.SCAN_REQUIRE_AUTH, scanAuthCfg.enabled)) {
  const publicGate = refuseInternetRequests((c) => FORWARDED.read(c))
  for (const path of [...SESSION_GUARDED_PATHS, '/worlds']) {
    app.use(path, publicGate)
    app.use(`${path}/*`, publicGate)
  }
  console.log(`[server] ${PUBLIC_GATE_LINE}`)
}

/**
 * The Companion Account a request is signed in as, as the owner a new capture session or scan records (LOGIN-08,
 * server/scan_owner.ts): whoever the session guard reads it as. Null for a request with no session, as on an open install.
 */
async function requestOwner(c: Context): Promise<ScanOwner | null> {
  return ownerOf(await scanSessionFor(c, scanAuthCfg))
}

/**
 * Whether the caller may not change or delete a walk or a scan because another Companion Account made it. `record` reads
 * what names its owner: a session's `session.json`, or a scan's metadata as readScanMeta merges it with its session's.
 * With sign-in on, a record that names an owner (scan_owner.ts) is that account's alone, the rule POST
 * /sessions/:id/keyframes and finalize hold a walk to. One that names none (made before owners were recorded, or by a
 * request with no session) is every allowlisted account's, as for a splat layer (deviceSplatOwnerGate). With sign-in off
 * no request names an account, the record is not read and nothing is refused, so an open install deletes as it did.
 * `caller` is the account the route read already, before a body that can outlast a Portal token of an hour (LOGIN-08),
 * or once for a deletion that waits on jobs scan by scan. Left out, the request is read now.
 */
async function madeByAnotherAccount(
  c: Context,
  record: () => Promise<Record<string, unknown> | null>,
  caller?: ScanOwner | null,
): Promise<boolean> {
  if (!SESSION_GUARD_ON) return false
  return isAnotherAccounts(await record(), caller === undefined ? await requestOwner(c) : caller)
}

class OwnershipUnavailable extends Error {}

/** An absent record is compatible with a legacy scan. An unreadable or incomplete record is not proof of that. */
async function ownershipRecord(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new OwnershipUnavailable()
    return parsed as Record<string, unknown>
  } catch (error) {
    if (isNotFound(error)) return null
    throw new OwnershipUnavailable()
  }
}

async function sessionRecordOf(id: string): Promise<Record<string, unknown> | null> {
  const dir = sessionDir(id)
  if (!dir) return null
  const record = await ownershipRecord(`${dir}/session.json`)
  if (!record && await SESSIONS.whyNotThere(id)) throw new OwnershipUnavailable()
  return record
}

/**
 * Resolve the owner in readScanMeta order without using the listing's best-effort reads. Most signed uploads
 * have their own owner. Only a scan without an owner or an explicit walk needs the reverse index.
 */
async function scanOwnershipRecord(
  filename: string,
  sessions = () => loadSessionIndex(SESSIONS_DIR, { forOwnership: true }),
): Promise<Record<string, unknown> | null> {
  const meta = await ownershipRecord(scanMetaPath(filename))
  if (meta?.['owner'] !== undefined) return meta
  if (!meta && await SCANS.whyNotThere(filename)) throw new OwnershipUnavailable()
  const id = asString(meta?.['sessionId'])
  if (id) return sessionRecordOf(id)
  try {
    if (await SESSIONS.whyNotThere()) throw new OwnershipUnavailable()
    return (await sessions()).byGlb.get(filename) ?? null
  } catch {
    throw new OwnershipUnavailable()
  }
}

// A scan or a capture session whose deletion has been asked for is gone to every reader from that moment, and also while
// the deletion waits for a job to stop (C-01, server/scan_deletion.ts, server/session_deletion.ts): nothing of it is served,
// and no frame is taken into a session being deleted. A DELETE goes through, so asking again says whether it is gone yet.
// After the session guard, so a caller without a session learns nothing from the difference.
app.use('/scans/*', async (c, next) => {
  if (c.req.method === 'DELETE') return next()
  const name = firstPathPart(c.req.path, '/scans/')
  if (name && isServedFileOfScanBeingDeleted(name, SPLAT_ARTIFACT_MIME.map(({ suffix }) => suffix))) {
    return c.json({ error: 'Scan not found' }, 404)
  }
  return next()
})
app.use('/sessions/*', async (c, next) => {
  if (c.req.method === 'DELETE') return next()
  const id = firstPathPart(c.req.path, '/sessions/')
  if (id && sessionIsBeingDeleted(id)) return c.json({ error: 'Session not found' }, 404)
  return next()
})

/** The first part of `path` after `prefix`, decoded, or null when there is none or it cannot be decoded. */
function firstPathPart(path: string, prefix: string): string | null {
  if (!path.startsWith(prefix)) return null
  const raw = path.slice(prefix.length).split('/')[0] ?? ''
  try {
    return raw ? decodeURIComponent(raw) : null
  } catch {
    return null
  }
}

app.get('/health', (c) => c.json({
  status: 'ok',
  version: PACKAGE_VERSION,
  // Public protocol support only. Nothing about a particular room, account or pool.
  captureProtocol,
  model: engine.modelId,
  modelReady: modelLoaded,
  mode: engine.mode,
  // How the Ollama model is kept from reasoning (server/inference.ts, OLLAMA_NO_THINK): `think-false` or `prefill`.
  noThink: engine.mode === 'ollama' ? engine.noThinkMethod : null,
  ...(engine.compact ? { detectionProfile: 'compact', inFlight: engine.inFlight } : {}),
  engineLoadState: modelLoaded ? 'ready' : engineLoading ? 'loading' : 'failed',
  uptimeMs: Date.now() - SERVER_STARTED_AT,
  lastInferMs: engine.lastInferMs,
  lastInferAt: engine.lastInferAt,
}))

/**
 * GET /capabilities — "what can this machine actually do?" over HTTP.
 *
 * On an install that is open by design this is the same posture as /health
 * directly above: no sign-in, and covered by the global CORS policy. Deliberately
 * no gate of its own — the report was previously only reachable by SSHing in and
 * running `node server/capabilities.ts`, which is precisely why a missing
 * ffmpeg showed up as an HTTP 500 instead of a fact anyone could read, and a gate
 * on the one route that explains a broken box would recreate that. Once sign-in
 * is on, or SCAN_REQUIRE_AUTH=1, it is behind the Companion session guard like
 * the data routes (it is the first of SESSION_GUARDED_PATHS, above): an anonymous
 * request is answered 401. /health is not behind the guard. Nor is a single world
 * (`/worlds/:slug`): it answers by the world's own token rules (worldRouteGate), and on
 * an install open by design some of its reads, `GET /worlds/:slug` among them, answer a
 * request that carries no token. This route names absolute install paths and versions, the
 * same class of host detail /health returns (model id, mode, uptime); an install that
 * is open by design is one whose reachable surface is Tailscale/LAN (see
 * `isAllowedOrigin`).
 *
 * Cost is where it differs from /health, and it is not a small difference:
 * a full probe spawns one subprocess per tool and the torch one-liner alone
 * measured 1.07s on this box's panoptic venv (capabilities.ts's
 * TORCH_PROBE_SOURCE note). /health is read again and again (the scanner's start
 * screen, src/ui/ftue-status.ts, and its server setting, src/ui/server-setting.ts);
 * this must never be. So:
 *   - the answer is cached for CAPABILITY_TTL_MS and the response says so in
 *     Cache-Control and X-Capability-Cache, and `generatedAt` in the body is
 *     the probe time, not the request time;
 *   - concurrent misses share one probe (single-flight), so a page that fires
 *     three of these at load does not spawn three sets of subprocesses;
 *   - `?versions=0` is the cheap mode — pure filesystem lookups, no
 *     subprocesses, every `found` still correct, only version/torch/GPU detail
 *     missing;
 *   - `?fresh=1` bypasses the cache, for the "I just installed it" case.
 *
 * The same answer carries `basemap`: where the two maps get their tiles
 * (src/geo/tile-source.ts), read once from MAP_TILE_SOURCE. It is a setting and not a probe,
 * so it sits outside the cache above, and the JSON form alone has it, not `?format=text`. The
 * pages read it with `?versions=0`, the cheap mode. Unset, no tiles are requested. With `MAP_TILE_SOURCE=portal` it is
 * the street map this server fetches through Companion Portal. The address of another may carry a key,
 * which every browser that loads the map then sees: that is how a browser map works, so use a key
 * the provider lets you restrict to this site.
 */
const BASEMAP = basemapFromEnv((name) => process.env[name])
if (BASEMAP.problem) {
  console.warn(`[server] ${BASEMAP_ENV_VAR} is set but not used, so the maps show no basemap. ${basemapProblemText(BASEMAP.problem)}`)
}
/**
 * With SCAN_EXTERNAL_GEOCODING=1 the server can look up an address through the Hub this server runs on (HUB_URL, HUB_APP_KEY
 * and CI_APP_URN, which a Hub sets), to OpenCage with OPENCAGE_API_KEY, or nowhere. /capabilities says which.
 */
const ADDRESS_LOOKUP = addressLookupFrom((name) => process.env[name])
// With `"proxy": true` in the setting, or with `MAP_TILE_SOURCE=portal`, the pages ask this server for their tiles (GET /map-tiles/:z/:x/:y, behind the session
// guard once sign-in is on) and it asks the provider, keeping a small cache in TILE_CACHE_DIR: server/gis/tile_proxy.ts.
// BASEMAP above is then this server's own tile path, and the provider's address, which may hold a key, stays here.
const TILE_PROXY = tileProxyFromEnv((name) => process.env[name])
const TILE_CACHE_DIR = process.env.TILE_CACHE_DIR ?? './.runtime/tile-cache'
if (TILE_PROXY) {
  registerTileProxyRoutes(app, {
    upstream: TILE_PROXY,
    fetch: (url, init) => fetch(url, init),
    store: fileTileCacheStore(TILE_CACHE_DIR),
    log: (line) => console.warn(`[server] ${line}`),
  })
  // The provider is not named: like the setting, its host could carry an account name.
  console.log(`[server] Map tiles are fetched through this server and kept in ${TILE_CACHE_DIR}`)
}
const CAPABILITY_TTL_MS = 30_000
type CapabilityCacheEntry = { at: number; report: CapabilityReport }
const capabilityCache = new Map<string, CapabilityCacheEntry>()
const capabilityInFlight = new Map<string, Promise<CapabilityReport>>()

app.get('/capabilities', async (c) => {
  const versions = c.req.query('versions') !== '0'
  const fresh = c.req.query('fresh') === '1'
  // Keyed by mode: the fast and full reports are different documents, and
  // serving a cached fast one to a caller that asked for versions would be a
  // silently wrong answer rather than a slow one.
  const key = versions ? 'full' : 'fast'

  const cached = capabilityCache.get(key)
  let hit: 'hit' | 'miss' | 'coalesced' = 'miss'
  let report: CapabilityReport
  if (!fresh && cached && Date.now() - cached.at < CAPABILITY_TTL_MS) {
    report = cached.report
    hit = 'hit'
  } else {
    const running = capabilityInFlight.get(key)
    if (running) {
      hit = 'coalesced'
      report = await running
    } else {
      const probe = probeCapabilities({ versions, env: HUB_LINK.env }).then((r) => {
        capabilityCache.set(key, { at: Date.now(), report: r })
        return r
      }).finally(() => capabilityInFlight.delete(key))
      capabilityInFlight.set(key, probe)
      report = await probe
    }
  }

  // With no session guard anyone can read this, and a Hub link's address names the Hub.
  if (HUB_LINK.link && !SESSION_GUARD_ON) report = withoutAddress(report, HUB_LINK.link.poolUrl, 'a Companion Hub')

  c.header('Cache-Control', `private, max-age=${Math.floor(CAPABILITY_TTL_MS / 1000)}`)
  c.header('X-Capability-Cache', hit)
  // The text rendering is the same one the CLI prints, so a curl from a phone
  // and a shell on the box read identically.
  if (c.req.query('format') === 'text') return c.text(formatCapabilityReport(report))
  // addressLookup: where a scan's address lookup goes, or null. The phone words its question from it (server/gis/scan_address.ts).
  return c.json({ ...report, basemap: BASEMAP, ...recognition.capabilities(), mapAnything: mapEnabled(), addressLookup: addressLookupCapability(ADDRESS_LOOKUP), buildsAfterMin: AUTO_BUILD_AFTER_MS === null ? null : AUTO_BUILD_AFTER_MS / 60_000 })
})

app.post('/infer', (c) => answerInfer(c, false))

// What a headset sends a pinched object's picture to: describe, never by an Ollama cloud or remote model
// (engine.usesCloudModel). A route of its own, not a field of /infer, so that a server without it answers 404 and its
// model never sees the picture.
app.post('/infer/describe-local', (c) => answerInfer(c, true))

async function answerInfer(c: Context, localOnly: boolean): Promise<Response> {
  // Reject oversized uploads before buffering them: a declared length over the cap is refused
  // up front, and a chunked body is cut off at the same cap as its bytes arrive.
  const form = await readFormDataCapped(c.req.raw, INFER_MAX_IMAGE_BYTES)
  if (!form) {
    return c.json({ error: `Image too large (max ${INFER_MAX_IMAGE_BYTES} bytes)`, code: 'too-large' }, 413)
  }
  const imageFile = form.get('image')
  if (!imageFile || !(imageFile instanceof File)) {
    return c.json({ error: 'Missing image field' }, 400)
  }
  // `mode` detect (the default: objects in a frame) or describe (one object filling the image), and describe's `label`.
  // Preview is opt-in, local and independent of the slower vision model. Older clients
  // keep the original detect/describe contract, including validation and status codes.
  const preview = !localOnly && form.get('mode') === 'preview' && recognition.previewEnabled
  const asked = inferRequestFrom(localOnly ? 'describe' : preview ? 'detect' : form.get('mode'), form.get('label'), form.get('profile'))
  if (!asked.ok) return c.json({ error: asked.error, code: 'bad-request' }, 400)
  if (localOnly) asked.request.localOnly = true
  const mode = preview ? 'preview' : asked.request.mode ?? 'detect'

  // Bounded wait for model load — never park phone requests indefinitely. A load that failed is tried again here.
  if (!preview) await Promise.race([loadEngine(), sleep(ENGINE_LOAD_WAIT_MS)])
  if (!preview && !modelLoaded) {
    return engineLoading
      ? c.json({ error: `Model still loading after ${ENGINE_LOAD_WAIT_MS / 1000}s — retry shortly.`, code: 'model-loading' }, 503)
      : c.json({ error: HUB_LINK_ADVICE ? HUB_POOL_NOT_LOADED : 'Model failed to load on server — install local models or use WebGPU fallback.', code: 'model-failed' }, 503)
  }
  // Checked once the model is loaded: load may put another tag in place of the one configured.
  if (localOnly && engine.usesCloudModel) {
    return c.json({ error: "This server's vision model runs in the cloud, so this picture was not given to it.", code: 'cloud-model' }, 501)
  }

  try {
    const buffer = await imageFile.arrayBuffer()
    if (buffer.byteLength > INFER_MAX_IMAGE_BYTES) {
      return c.json({ error: `Image too large (${buffer.byteLength} bytes; max ${INFER_MAX_IMAGE_BYTES})`, code: 'too-large' }, 413)
    }
    console.log(`[infer] Received image: ${buffer.byteLength} bytes`)
    if (!looksLikeImage(new Uint8Array(buffer))) {
      // Not an image at all — most often a proxy or dev-server fallback page that
      // answered 200 with HTML. That is the caller's problem, not a server fault,
      // so it gets a 400 like every other malformed upload rather than a 500.
      return c.json({ error: 'Uploaded file is not a recognised image (expected JPEG, PNG or WebP)', code: 'bad-image' }, 400)
    }
    const started = Date.now()
    const detections = await Promise.race([
      preview
        ? recognition.preview(new Uint8Array(buffer), form.get('tracking') === 'two-pass')
        : recognition.infer(new Uint8Array(buffer), asked.request),
      sleep(INFER_TIMEOUT_MS).then(() => 'timeout' as const),
    ])
    if (detections === 'timeout') {
      console.error(`[infer error] inference exceeded ${INFER_TIMEOUT_MS}ms`)
      return c.json({ error: `Inference timed out after ${INFER_TIMEOUT_MS / 1000}s`, code: 'timeout' }, 504)
    }
    const elapsed = Date.now() - started
    // Counts and timing only: the detections describe what is in a private room, and so does a describe label.
    const withAttributes = detections.filter((det) => det.attributes !== undefined).length
    console.log(`[infer] ${mode}: returning ${detections.length} detection(s), ${withAttributes} with attributes, in ${elapsed}ms`)
    c.header('Server-Timing', `infer;dur=${elapsed}`)
    c.header('X-Inference-Ms', String(elapsed))
    c.header('X-Scan-Engine', preview ? 'nanodet' : engine.mode)
    if (!preview && engine.compact) c.header('X-Scan-Profile','compact')
    return c.json(detections)
  } catch (err) {
    if (err instanceof InferenceBusyError) {
      c.header('Retry-After', '5')
      return c.json({ error: 'Recognition is busy. Retry shortly.', code: 'busy' }, 503)
    }
    if (err instanceof InferenceTimeoutError) {
      return c.json({ error: 'Recognition timed out. Check worker load and retry.', code: 'timeout' }, 504)
    }
    if (err instanceof InvalidDetectionReply) {
      return c.json({ error: 'Recognition returned no usable answer. Retry this frame.', code: 'invalid-reply' }, 502)
    }
    if (err instanceof DescribeUnsupportedError) {
      // A fixed sentence that names the engine mode, never an error's own text (FN-118).
      return c.json({ error: describeUnsupportedText(err.engineMode), code: 'describe-unsupported' }, 501)
    }
    if (err instanceof ModelServerError) {
      // A model server's own error text is not passed on to callers: it stays in the log.
      console.error(`[infer error] ${err.message}: ${err.detail.slice(0, 500)}`)
      if (err.refused) {
        if (HUB_LINK_ADVICE) console.error(`[infer error] ${HUB_LINK_ADVICE}`)
        const reason = err.status >= 300 && err.status < 400
          ? 'answered with a redirect, which is not followed with a key'
          : "refused this server's key"
        return c.json({ error: `The model server ${reason}. The server log says more.`, code: 'model-failed' }, 503)
      }
      return (err.status === 400 || err.status === 500) && isDecodeError(err.detail)
        ? c.json({ error: 'Image could not be decoded', code: 'bad-image' }, 400)
        : c.json({ error: 'Internal server error' }, 500)
    }
    // A decoder throwing on truncated or corrupt pixel data is bad input, not a
    // server fault — a phone uploading a half-written frame must not read as a
    // 500, or the client retries a request that can never succeed.
    if (isDecodeError(err)) {
      console.warn('[infer] undecodable image:', String(err))
      return c.json({ error: `Image could not be decoded: ${withoutServerPaths(String(err))}`, code: 'bad-image' }, 400)
    }
    console.error('[infer error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  }
}

/** Container sniff — JPEG (SOI), PNG, WebP (RIFF….WEBP). */
function looksLikeImage(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return true
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return true
  const ascii = (i: number, s: string) => [...s].every((ch, k) => bytes[i + k] === ch.charCodeAt(0))
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return true
  return false
}

/**
 * Distinguishes "these bytes are not decodable" from a genuine server fault.
 *
 * Matches the vocabulary the image decoders below us actually throw in — jpeg-js
 * ("unknown JPEG marker 0x..", "marker was not found", "Invalid JPEG"), Jimp
 * ("Could not find MIME for Buffer", "Unsupported MIME type"), and the PNG/WebP
 * paths. It is deliberately broad: a frame the decoder rejects is the caller's
 * problem, and calling it 500 tells the client to retry a request that can never
 * succeed. The cost of the opposite mistake — reporting a real fault as 400, so
 * the client gives up — is bounded here because these words do not appear in the
 * I/O and resource errors this route can otherwise raise.
 */
function isDecodeError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase()
  return /marker|jpeg|jpg|png|webp|bitmap|mime|decode|corrupt|invalid|malformed|unsupported|unexpected end|truncat|huffman|scan data/.test(msg)
}

// ── Phone-side console relay (?debug=remote pages POST here) ─────────────────
// Keyed on the connection's address, an IPv6 one by its /64 (public_gate.ts budgetKey). A header the client sets
// (X-Forwarded-For) is not a key.
const clientLogLimiter = new HitLimiter(60, 60_000)
// Most entries one POST may carry (the phone relay buffers 50 per flush), and the size at which
// client-logs.jsonl rotates to client-logs.jsonl.1. Both take an env override. The fixed limits (a 16 KiB
// body, a 16-character level, a 1000-character msg, a 2000-character stack, a 256-character user agent) are in
// wp-a-client-logs.ts.
const CLIENT_LOG_MAX_ENTRIES = Number(process.env.CLIENT_LOG_MAX_ENTRIES ?? '') || CLIENT_LOG_DEFAULT_MAX_ENTRIES
const CLIENT_LOGS_MAX_BYTES = Number(process.env.CLIENT_LOGS_MAX_BYTES ?? '') || CLIENT_LOGS_DEFAULT_MAX_BYTES

/**
 * POST /client-logs, rate limited per connection. A body over 16 KiB is refused with 413, and so is a
 * batch of more than CLIENT_LOG_MAX_ENTRIES entries. Each entry becomes one line of client-logs.jsonl
 * and one event on /events. The page URL is kept without its query, and token-like text in msg and
 * stack is blanked, because those records are written to disk and broadcast. The console line escapes
 * control characters in level and msg, so an entry prints as one line and cannot drive the terminal.
 */
app.post('/client-logs', async (c) => {
  const now = Date.now()
  const ip = remoteAddressOf(c.env)
  if (!clientLogLimiter.allow(budgetKey(ip), now)) return c.json({ error: 'Rate limit exceeded' }, 429)

  // Refused before it is read when declared over the body cap, and cut off there if it arrives without a length.
  const raw = await readTextCapped(c.req.raw, CLIENT_LOG_MAX_BODY_BYTES)
  if (raw === null) return c.json({ error: 'Log payload too large' }, 413)
  if (!sentAsJson(c.req.raw, raw)) return c.json(NOT_JSON_BODY, 415)

  let body: { entries?: unknown; ua?: unknown }
  try {
    body = JSON.parse(raw)
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400)
  }
  if (!Array.isArray(body?.entries)) return c.json({ error: 'Missing entries array' }, 400)
  if (body.entries.length > CLIENT_LOG_MAX_ENTRIES) {
    return c.json({
      error: `at most ${CLIENT_LOG_MAX_ENTRIES} entries per request`,
      maxEntries: CLIENT_LOG_MAX_ENTRIES,
    }, 413)
  }

  const ipTag = ip.includes('.') ? ip.split('.').pop()! : ip
  const records = body.entries.map((entry) => clientLogRecord(entry, { now, ua: body.ua, ip: ipTag }))
  for (const record of records) console.log(`[client ${ipTag}] ${escapeControlChars(record.level)} ${escapeControlChars(record.msg)}`)
  if (records.length > 0) {
    try {
      // JSON.stringify escapes C0 controls but writes DEL, the C1 controls and the Unicode line separators as they are.
      // A file that is tailed in a terminal would pass them on. Escaped after it, each is a `\uXXXX` inside a JSON
      // string, so the line still parses to the text as it was sent.
      await appendClientLog(
        `${SCANS_DIR}/client-logs.jsonl`,
        records.map((record) => escapeControlChars(JSON.stringify(record)) + '\n').join(''),
        CLIENT_LOGS_MAX_BYTES,
      )
    } catch (e) {
      console.warn('[client-logs] append failed:', e)
    }
  }
  for (const record of records) broadcast({ type: EVENT.CLIENT_LOG, ...record })
  return c.body(null, 204)
})

// ── Scan file storage ─────────────────────────────────────────────────────────

// The queue can check an account just before a cookie changes in a different
// tab. This optional precondition can only reject a write. The session guard
// and the verified owner of this request still decide who may write.
function destinationMatches(c: Context, owner: ScanOwner | null): boolean {
  const expected = c.req.header('X-Scan-Owner')
  if (expected === undefined) return true
  if (expected === 'none') return !SESSION_GUARD_ON && owner === null
  if (!owner || !expected || expected.length > 6144) return false
  try {
    return decodeURIComponent(expected) === owner.sub
  } catch {
    return false
  }
}

// The field inbox is account-only even on an otherwise open install. The
// recipient endpoint can read only one explicitly prepared share projection.
const observations = new ObservationStore(SCANS_DIR)
registerObservations(app, {
  store: observations,
  owner: async c => ownerOf(await headerSessionFor(c, scanAuthCfg)),
  matches: destinationMatches,
  allowed: email => signInEnabled(scanAuthCfg) && isAllowedEmail(scanAuthCfg, email),
})

/** The uploads stored with an Idempotency-Key lately, so that a retry of one is not stored twice. */
const scanUploads = new ScanUploadReplays()
await scanUploads.resume(SCANS_DIR)

/** The walks deleted with their scans, so that a scan still on its way here is not stored (server/withdrawn_sessions.ts). */
const withdrawnSessions = new WithdrawnSessions()
await withdrawnSessions.resume(SCANS_DIR)
/**
 * 410, so that a client stops sending it: public/sw.js lets go of a scan it gets one for, and so does the app's outbox when
 * `withdrawn` says that it is this server's answer (src/capture/scan-outbox.ts, verdictOf).
 */
const SCAN_WITHDRAWN = { error: 'This scan was not saved, because its walk was deleted together with its scans.', withdrawn: true }

/** The copies that uploads sent again for their capture session replaced lately (TAM-1, server/world/scan_replace.ts). */
const scanReplacements = new ScanReplacements({ scansDir: SCANS_DIR })

/**
 * Optimizes `filename` again from what is on disk now, after it was stored over or put back: a job already reading it is
 * let finish (createWorldJob answers with it), and the scan is optimized once more after it.
 */
async function reoptimizeScan(filename: string): Promise<WorldJob> {
  const job = await enqueueOptimizeScanJob(filename)
  if (job.status === 'processing') scanReplacements.reoptimizeAfter(filename)
  return job
}

app.post('/upload-scan', (c) => withdrawnSessions.whileArriving(c.req.header(UPLOAD_KEY_HEADER), async (arriving) => {
  console.log('[server] /upload-scan route triggered')
  // Read before the upload, which can outlast a Portal token of an hour (LOGIN-08).
  const owner = await requestOwner(c)
  if (!destinationMatches(c, owner)) return c.json({ error: 'Return to the original scan account.' }, 403)
  // Read as it arrives, the scan file through the scans folder's tmp/, so a large body never holds this thread while it
  // is parsed. The same answers as Response.formData() gave (server/scan_upload_form.ts).
  const form = await readScanUploadForm(c.req.raw, {
    maxBytes: UPLOAD_MAX_SCAN_BYTES,
    tmpDir: `${SCANS_DIR}/${INGEST_TMP_DIR}`,
    fileField: 'file',
    textFields: ['metadata', ROOM_PLAN_PART],
    inFlight: ingestsInFlight,
  })
  if (!form) return c.json({ error: `scan exceeds ${UPLOAD_MAX_SCAN_BYTES} bytes`, maxBytes: UPLOAD_MAX_SCAN_BYTES }, 413)
  const file = form.get('file')
  if (!file || typeof file === 'string') {
    console.warn('[server] /upload-scan: Missing file field')
    return c.json({ error: 'Missing file field (expected .glb)' }, 400)
  }
  // A scan is a binary glTF 2.0 file (src/export/gltf.ts writes one). Anything else is refused here, before it is kept
  // and its optimize job queued, so the sender hears why. A phone keeps a scan the server refuses
  // (src/capture/scan-outbox.ts).
  if (!isBinaryGltf2(new Uint8Array(await file.arrayBuffer()))) {
    console.warn('[server] /upload-scan: the file is not a glTF 2.0 binary')
    return c.json({ error: 'The file is not a glTF 2.0 binary (.glb).' }, 400)
  }
  // The walk a scan names (`sessionId`) becomes the scan's. Deleting the scan takes its frames. A Place the scan is filed
  // in opens its photos to the Place's links. So only the walk's owner names it, as only they add frames to it.
  // A phone keeps a scan it got a 403 for and sends it again once its own account is back (src/page-upload-queue.ts).
  // Parsed no longer than the upload's metadata sanitiser reads (one parse holds the one thread): longer metadata is stored
  // without its own fields, so it names no walk.
  const metaField = form.get('metadata')
  const namedWalk = typeof metaField === 'string' && metaField.length <= MAX_CHECKED_METADATA_CHARS
    ? parseJsonObject(metaField)?.['sessionId']
    : undefined
  if (typeof namedWalk === 'string' && await madeByAnotherAccount(c, () => sessionRecordOf(namedWalk), owner)) {
    return c.json({ error: 'Only the owner of this walk can add a scan to it.' }, 403)
  }
  // Its walk was deleted together with its scans while this one waited on the phone, or since it began to arrive.
  arriving.names(namedWalk)
  const account = SESSION_GUARD_ON ? owner?.sub ?? null : null
  if (arriving.withdrawn(account)) return c.json(SCAN_WITHDRAWN, 410)

  // Sanitise filename: strip path components, allow only safe chars, remove double dots.
  const rawName = (file.name || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.\./g, '__')
    .replace(/^[._-]+/, '') || 'scan'
  // A name too long to store is cut, never refused: public/sw.js deletes a queued scan on a 400.
  const safeName = `${rawName.replace(/\.glb$/, '').slice(0, STORED_NAME_CHARS).replace(/\.$/, '')}.glb`

  let upload: UploadClaim | undefined
  try {
    const buffer = await file.arrayBuffer()

    // Optional metadata JSON alongside the .glb
    const metaRaw = form.get('metadata')
    // The RoomPlan room the iOS app may send with the scan (server/room_plan.ts).
    const roomRaw = form.get(ROOM_PLAN_PART)
    // A repeat of an upload this server stored, whose reply was lost on the way back, gets that upload's reply, and
    // nothing is stored or queued again (server/scan_upload_replay.ts).
    const { crops, refused: cropsRefused } = await form.crops()
    const replayKeyWith = (photos: typeof crops) => uploadReplayKeyInSlices(
      c.req.header(UPLOAD_KEY_HEADER),
      new Uint8Array(buffer),
      typeof metaRaw === 'string' ? metaRaw : null,
      typeof roomRaw === 'string' ? roomRaw : null,
      owner?.sub ?? null,
      photos,
      roomRaw !== null && typeof roomRaw !== 'string',
    )
    const replayKey = await replayKeyWith(crops)
    const keyWithoutCrops = crops.size > 0 ? await replayKeyWith(new Map()) : null
    upload = await scanUploads.claim(
      replayKey,
      // A replacement that was taken back since (a delete put the earlier copy back) is not stored any more.
      async (earlier, replacementCount) => {
        // Don't wait out an active withdrawal and then mistake the missing file for permission to store it anew.
        if (scanIsBeingDeleted(earlier.filename)) throw new Error('Upload is being withdrawn')
        return scanReplacements.exclusive(earlier.filename, async () => {
          if (scanIsBeingDeleted(earlier.filename)) throw new Error('Upload is being withdrawn')
          if (earlier.replacementId && scanReplacements.wasUndone(earlier.replacementId)) return false
          try {
            if (!(await fs.lstat(`${SCANS_DIR}/${earlier.filename}`)).isFile()) return false
          } catch (error) {
            if (isNotFound(error)) return false
            throw error
          }
          const metadata = await readScanSidecar(earlier.filename)
          if ((owner || earlier.replacementId) && !metadata) throw new Error('Could not verify the stored upload')
          if (earlier.replacementId && !hasReplacementProof(metadata, earlier.replacementId)) return false
          // A crash after restoring the previous GLB and sidecar can leave the pre-restore journal on disk.
          // Older accepted edits may have newer successors, but a lower generation cannot include this edit.
          if (replacementCount !== undefined) {
            const current = metadata?.['replacements']
            if (typeof current !== 'number' || !Number.isSafeInteger(current) || current < replacementCount) return false
          }
          if (scanIsBeingDeleted(earlier.filename)) throw new Error('Upload is being withdrawn')
          return ownerFromRecord(metadata)?.sub === owner?.sub &&
            !(earlier.replacementId && scanReplacements.wasUndone(earlier.replacementId))
        })
      },
      keyWithoutCrops,
    )
    if (upload.replay) {
      console.log(`[scan] ${upload.replay.filename} was sent again with the same key and bytes: answered as before, nothing stored`)
      c.header(UPLOAD_REPLAYED_HEADER, 'true')
      return c.json(upload.replay)
    }
    // Never a 4xx for the transform: public/sw.js deletes a queued upload on any 4xx but 401, 403, 408 and 429,
    // so refusing it would lose a scan the phone was told is safe. It is set aside and flagged instead.
    const sanitised = metaRaw && typeof metaRaw === 'string' ? sanitiseUploadMetadata(metaRaw) : null
    const projectTransformRejected = sanitised?.rejected ?? null
    // Never a 4xx for the room either: one that is not kept leaves the scan as it would be without it, and the reply says why.
    const room = uploadedRoomPlan(roomRaw)
    const roomPlanRejected = room && 'rejected' in room ? room.rejected : null

    // The detections' photo crops, each its own `crop:<objectId>` part, stored as `<name>.crops/<objectId>.jpg`; the
    // GLB's references to them are written under the name the scan gets (server/scan_crops.ts). A refused crop never
    // refuses the scan. A refused part is named by its form field name, which is the caller's text.
    if (cropsRefused.length > 0) console.warn(`[scan] Left out ${cropsRefused.length} crop(s) of ${safeName}: ${escapeControlChars(cropsRefused.slice(0, 5).join('; '))}`)
    const cropIds = new Set(crops.keys())

    // A scan sent again for the capture session it was made in (the Quest app's resave after a tag edit) is stored over
    // the scan that session was finalized naming: same filename and id, so its patches, comments, Place and outputs stay
    // with it (TAM-1, server/world/scan_replace.ts). Anything else is a scan of its own, and so is an upload over a scan
    // or a session that belongs to another account (LOGIN-08).
    let storedSidecar = sanitised?.metadata ?? null
    let replacementId: string | null = null
    let replacementCount: number | undefined
    let filename: string | null = null
    const query = {
      scansDir: SCANS_DIR,
      sessionsDir: SESSIONS_DIR,
      sidecar: storedSidecar ? parseJsonObject(storedSidecar) : null,
      isDerived: isDerivedScanFile,
      beingDeleted: scanIsBeingDeleted,
      uploader: owner,
    }
    const target = await scanReplacedByUpload(query)
    if (target && storedSidecar) {
      // An earlier edit or its undo can finish before we acquire the lock. Merge only the current lineage,
      // and recheck the owner and session instead of carrying a stale snapshot over the restored scan.
      const sidecar = async (id: string) => {
        const replacing = await scanReplacedByUpload(query)
        if (!replacing || replacing.filename !== target.filename || !storedSidecar) throw new Error('Scan changed during upload')
        const replacedAt = new Date().toISOString()
        let replacement = mergeReplacementSidecar(replacing.previous, parseJsonObject(storedSidecar) ?? {}, replacedAt)
        if (replayKey) recordReplacementProof(replacement, id)
        // No indent, as writeJsonAtomic writes a sidecar.
        let merged = JSON.stringify(replacement)
        if (merged.length > MAX_CHECKED_METADATA_CHARS) {
          // The merge keeps every field of the earlier sidecar that the new copy leaves out, so resends under new names would
          // grow it without end, and every read of the scan parses it whole. Past the bound the earlier sidecar stays as it
          // was, its owner and Place with it, and takes only what every resend sets. The scan's bytes are still the new copy's.
          console.warn(`[scan] Kept the sidecar of ${target.filename} as it was: merged with the copy sent again it would be ${merged.length} characters`)
          replacement = mergeReplacementSidecar(replacing.previous, {}, replacedAt)
          if (replayKey) recordReplacementProof(replacement, id)
          merged = JSON.stringify(replacement)
        }
        replacementCount = Number(replacement['replacements'])
        storedSidecar = withOwner(merged, ownerFromRecord(replacing.previous) ?? owner) ?? merged
        return storedSidecar
      }
      const outcome = await scanReplacements.replace({
        filename: target.filename,
        // The GLB names its crops under the scan's name, which the upload takes over, and the crops take the earlier ones'.
        bytes: glbWithCropsAt(new Uint8Array(buffer), target.filename, cropIds),
        crops,
        sidecar,
        room: room && 'text' in room ? room.text : null,
        stillTarget: async () =>
          !scanIsBeingDeleted(target.filename) && await fs.stat(`${SCANS_DIR}/${target.filename}`).then(() => true, () => false),
      })
      if (outcome) {
        filename = target.filename
        replacementId = outcome.replacementId
        console.log(`[scan] Stored the upload over ${filename}: it was sent again for the session that made it`)
      }
    }

    // A millisecond timestamp does NOT guarantee uniqueness, so the name is claimed atomically and disambiguated on a
    // real collision. The sidecar is stored before the .glb can be listed, and the .glb appears whole: a read of the
    // world in between would otherwise build the scan's row without its calibration (server/world/scan_store.ts).
    filename ??= await storeUploadedScan({
      dir: SCANS_DIR,
      ts: Date.now(),
      safeName,
      bytes: (stored) => glbWithCropsAt(new Uint8Array(buffer), stored, cropIds),
      crops,
      // `owner` is the server's: the signed-in uploader's, and never one the client put in its metadata (scan_owner.ts).
      sidecar: withOwner(sanitised?.metadata ?? null, owner),
      room: room && 'text' in room ? room.text : null,
    })
    await SCANS.made(filename)
    await markScansFolderHeld()
    // Deleted while it was being stored: that deletion may have listed the scans before this one was there to list.
    if (arriving.withdrawn(account)) {
      const { status } = await deleteScanAndReplaced(filename)
      console.log(`[scan] ${filename} was stored as its walk was deleted with its scans, so it is deleted too (${status})`)
      return c.json(SCAN_WITHDRAWN, 410)
    }
    console.log(`[scan] Saved ${filename} (${(buffer.byteLength / 1024).toFixed(0)} KB${crops.size > 0 ? `, ${crops.size} crop(s)` : ''})`)
    if (sanitised) console.log(`[scan] Saved metadata for ${filename}`)
    if (projectTransformRejected) console.warn(`[scan] Set aside the projectTransform of ${filename}: ${projectTransformRejected}`)
    const roomPlanFile = room && 'text' in room ? filename.replace(/\.glb$/, ROOM_PLAN_SUFFIX) : null
    if (room && 'text' in room) {
      console.log(`[scan] Saved the RoomPlan room of ${filename}: ${room.surfaces} surfaces${room.dropped ? `, ${room.dropped} left out as not well formed` : ''}`)
    }
    if (roomPlanRejected) console.warn(`[scan] Did not keep the RoomPlan room sent with ${filename}: ${roomPlanRejected}`)

    // Every uploaded scan is optimized automatically (quantize/Draco/LODs). A replaced one again, from its new bytes.
    const job = replacementId ? await reoptimizeScan(filename) : await enqueueOptimizeScanJob(filename)
    if (!replacementId) {
      // Queued after the optimize job, so the pump reads the same GLB the editor will draw. Not awaited: an alignment check
      // must never slow or fail an upload. A replaced scan keeps the alignment and the floor plan it has: same geometry.
      void queuePlaceRegisterOnJoin(filename, typeof metaRaw === 'string' ? metaRaw : null)
      // A scan that brings the AR runtime's floor or wall planes gets its floor plan drawn from them (FLOORPLAN_AUTO=0 stops
      // it). Not awaited either, for the same reason.
      void queueFloorPlanOnUpload(filename, sanitised?.metadata ?? null)
      // A scan from a phone that said yes to address lookups, with a position and no address, gets named (wave 32).
      void queueScanAddressOnUpload(filename, sanitised?.metadata ?? null)
      void buildClosedWalk(filename)
    }
    const addedTo = storedSidecar ? scanProjectIdOfText(storedSidecar) : null
    broadcast(
      { type: EVENT.SCAN_ADDED, filename, size: buffer.byteLength, ...(replacementId ? { replaced: true } : {}) },
      scopeOfSlug(addedTo ? projectWorldSlug(addedTo) : 'default', addedTo),
    )

    const reply = {
      filename,
      size: buffer.byteLength,
      job: job.jobId,
      ...(replacementId ? { replaced: true, replacementId } : {}),
      ...(projectTransformRejected ? { projectTransformRejected } : {}),
      ...(sanitised?.syncPointStatus ? { syncPointStatus: sanitised.syncPointStatus } : {}),
      ...(roomPlanFile ? { roomPlan: roomPlanFile } : {}),
      ...(roomPlanRejected ? { roomPlanRejected } : {}),
    }
    if (!replacementId || !scanReplacements.wasUndone(replacementId)) await upload.stored(reply, replacementCount)
    return c.json(reply)
  } catch (err) {
    console.error('[scan upload error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  } finally {
    // An upload that stopped before its reply is forgotten, so its retry stores it.
    upload?.release()
  }
}))

/** True for pipeline-derived artifacts that shouldn't appear in the scan list: the optimizer's `.opt.glb` and
 * `.lodN.glb`, LingBot-Map's `.lingbot.glb` point cloud, which is a layer of its scan, not a scan (F-30), and the
 * scan's `.lidar.glb` and `.splat.glb` layers, which are layers only while their scan is beside them
 * (src/shared/scan-layers.ts, the one rule for all of them). `files` is the scans folder as a listing just read it;
 * without it the scan is looked for on disk, which only a layer-like name asks for. */
function isDerivedScanFile(name: string, files?: ReadonlySet<string>): boolean {
  return isDerivedScanGlb(name, files ? (scan) => files.has(scan) : isStoredFile)
}

/** Whether `name` is a file in the scans folder now. Synchronous, for isDerivedScanFile's callers that are. */
function isStoredFile(name: string): boolean {
  if (name.includes('/') || name.includes('\\')) return false
  try {
    return statSync(`${SCANS_DIR}/${name}`).isFile()
  } catch {
    return false
  }
}

/** The Place an upload's sidecar text files the scan under, or null (not JSON, or no Place). */
function scanProjectIdOfText(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? scanProjectId(parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Sanitised scan filename or null when the input is unsafe */
function safeScanName(raw: string): string | null {
  // No control characters either: a NUL byte in a name makes every file call on it throw.
  if (!raw || raw.includes('/') || raw.includes('\\') || raw.startsWith('.') || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw
}

app.get('/scans', async (c) => {
  try {
    const entries: Array<{
      filename: string
      size: number
      uploadedAt: string
      optimized: boolean
      job: { status: string; note: string | null } | null
      /** Who made it (LOGIN-08): its sidecar's owner, else the owner of the session it was made from. */
      owner: ScanOwner | null
      frameTags?: QuestFrameTags[]
    }> = []
    // Shim (ADR 0003 / ticket 0004): per-file job status used to come from
    // jobQueue.jobForTarget(); optimize-scan jobs now live as WorldJobs
    // parked under the 'default' world (enqueueOptimizeScanJob) — load once
    // outside the loop and translate through worldJobToLegacyJob.
    const jobWorld = await loadWorld('default')
    const optimizeScanJobs = jobWorld.jobs.filter(j => j.type === 'optimize-scan')
    // Once per call, as listStoredScans does: readScanMeta finds the session a scan was made from in it.
    const sessionIndex = await loadSessionIndex(SESSIONS_DIR)
    const listing = await fs.readdir(SCANS_DIR, { withFileTypes: true })
    const files = new Set(listing.filter((entry) => entry.isFile()).map((entry) => entry.name))
    for (const entry of listing) {
      if (!entry.isFile() || !entry.name.endsWith('.glb')) continue
      if (isDerivedScanFile(entry.name, files)) continue
      // Its deletion has been asked for, and may be waiting for a job to stop (server/scan_deletion.ts).
      if (scanIsBeingDeleted(entry.name)) continue
      const stat = await fs.stat(`${SCANS_DIR}/${entry.name}`)
      let optimized = false
      try {
        await fs.stat(`${SCANS_DIR}/${entry.name.replace(/\.glb$/, '.manifest.json')}`)
        optimized = true
      } catch { /* not optimized yet */ }
      // world.jobs is newest-first (createWorldJob unshifts), so the first
      // match is the latest job for this target — mirrors jobForTarget()'s
      // "scan from the end" semantics on JobQueue's oldest-first array.
      const wj = optimizeScanJobs.find(j => worldJobTarget(j) === entry.name)
      const job = wj ? worldJobToLegacyJob(wj) : undefined
      const meta = await readScanMeta(entry.name, sessionIndex)
      const frameTags = meta['source'] === 'quest-passthrough'
        ? savedFrameTags(meta['frameTags'], MAX_KEYFRAMES_PER_SESSION) : []
      entries.push({
        filename: entry.name,
        size: stat.size,
        uploadedAt: (stat.mtime ?? new Date()).toISOString(),
        optimized,
        job: job ? { status: job.status, note: job.note ?? null } : null,
        owner: ownerFromRecord(meta),
        ...(frameTags.length ? { frameTags } : {}),
      })
    }
    entries.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
    if (!wantsOwnOnly(c.req.query('mine'))) return c.json(entries)
    // `?mine=1`: the caller's own only (LOGIN-08, server/scan_owner.ts).
    const caller = await requestOwner(c)
    return c.json(entries.filter((entry) => isOwnedBy(entry.owner, caller)))
  } catch (err) {
    console.error('[scans list error]', err)
    return c.json([], 200)
  }
})

// ── Scan manifest + manual re-optimize ────────────────────────────────────────
// (Semantic edit persistence lives in the worlds patch system: /worlds/:slug/patches)

app.get('/scans/:filename/manifest', (c) => servedOptimizationManifest(c, c.req.param('filename')))

/** The optimizer's manifest of a scan's GLB: what `GET /scans/:filename/manifest` and the Place's route for it answer. */
async function servedOptimizationManifest(c: Context, rawName: string): Promise<Response> {
  const filename = safeScanName(rawName)
  if (!filename || !filename.endsWith('.glb')) return c.json({ error: 'Invalid filename' }, 400)
  try {
    const raw = await fs.readFile(`${SCANS_DIR}/${filename.replace(/\.glb$/, '.manifest.json')}`, 'utf8')
    return c.json(JSON.parse(raw))
  } catch {
    return c.json({ error: 'No manifest — scan not optimized yet' }, 404)
  }
}

// The scan's stored point cloud as a LAS file, made on request (server/point_cloud_las.ts). Under /scans, so behind the
// same session guard as the scan and its artifacts. Registered before /scans/:base/:frame, which would answer 404.
app.get('/scans/:filename/point-cloud.las', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  const source = asPointCloudSource(c.req.query('source') ?? 'lingbot-map')
  if (!source) return c.json({ error: 'source is lingbot-map or live' }, 400)
  // Each one reads the whole cloud and every session record, so it shares the cap the other built downloads keep.
  return buildTagDownload(c, async () => {
    try {
      const sidecar = await readScanSidecar(filename)
      const glbStored = () => fs.stat(`${SCANS_DIR}/${filename}`).then(() => true, () => false)
      // A video or photo ingest scan has a sidecar and, until a solve writes one, no GLB.
      if (sidecar === null && !(await glbStored())) return c.json({ error: 'Scan not found' }, 404)
      const meta = await readScanMeta(filename, await loadSessionIndex(SESSIONS_DIR))
      // Frames whose deletion has been asked for are not read (C-01): the file is made as it will be once they are gone.
      const sessionId = pointCloudLasSessionId(filename, meta)
      const framesHere = async () => !sessionIsBeingDeleted(sessionId) && await resolveSessionDir(SESSIONS_DIR, sessionId) !== null
      const hadFrames = await framesHere()
      const made = (framesGone: (id: string) => boolean) =>
        scanPointCloudLas({ filename, source, scansDir: SCANS_DIR, sessionsDir: SESSIONS_DIR, meta, sidecar, framesGone })
      let result = await made(sessionIsBeingDeleted)
      // Their deletion began while it was made: what was read from them is not sent. It is made again without them.
      if (hadFrames && !(await framesHere())) result = await made(() => true)
      // A deletion answered while the file was being made took the scan: what was read before it is not sent (C-01).
      if (scanIsBeingDeleted(filename) || (await readScanSidecar(filename) === null && !(await glbStored()))) {
        return c.json({ error: 'Scan not found' }, 404)
      }
      if (!result.ok) return c.json(result.body, result.status)
      return new Response(result.bytes, {
        headers: {
          'Content-Type': POINT_CLOUD_LAS_MIME,
          'Content-Disposition': `attachment; filename="${result.downloadName}"`,
          'X-Content-Type-Options': 'nosniff',
          ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
          // Session-guarded once sign-in is on, so no shared cache may keep it. Made afresh each time.
          'Cache-Control': 'private, no-store',
        },
      })
    } catch (err) {
      console.error('[point-cloud las error]', err)
      return c.json({ error: 'Internal server error' }, 500)
    }
  })
})

// Bound memory across the downloads built on request: the floor plan's review and IFC, the tagged GLB and GeoJSON
// and the LAS point cloud, two at a time between them. None creates a permanent copy. A refused one is told when to ask
// again, as the room exports' busy answer is.
let tagDownloads = 0
async function buildTagDownload(c: Context, build: () => Promise<Response>) {
  if (tagDownloads >= 2) {
    return c.json({ error: 'Two model downloads are already being built. Try again shortly.' }, 503, { 'Retry-After': '5' })
  }
  tagDownloads++
  try {
    return await build()
  } catch (error) {
    console.error('[scan export]', error)
    return c.json({ error: 'Unable to build scan export.' }, 500)
  } finally {
    tagDownloads--
  }
}

// Session only. Accept edit operations against the exact scan revision, never a raw uploaded plan.
app.post('/scans/:filename/floor-plan-review', async c => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  if (scanIsBeingDeleted(filename)) return c.json({ error: 'Scan unavailable' }, 404)
  const text = await readTextCapped(c.req.raw, 32 * 1024)
  if (text === null) return c.json({ error: 'Review too large.' }, 413)
  if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
  const body = parseJsonObject(text)
  if (!body) return c.json({ error: 'Expected review operations.' }, 400)
  return buildTagDownload(c, async () => unlessScanDeleted(c, filename, await floorPlanReview(SCANS_DIR + '/' + filename.slice(0, -4), body)))
})

app.get('/scans/:filename/floor-plan.ifc', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  if (scanIsBeingDeleted(filename)) return c.json({ error: 'Scan unavailable' }, 404)
  return buildTagDownload(c, async () => unlessScanDeleted(c, filename, await floorPlanIfc(SCANS_DIR + '/' + filename.slice(0, -4))))
})

/**
 * What the floor plan's review or IFC build answered, unless the scan's deletion was asked for while it ran (C-01): what it
 * read before is not sent then. Both builds need the scan's GLB, so a GLB that is gone is a deleted scan.
 */
async function unlessScanDeleted(c: Context, filename: string, built: Response): Promise<Response> {
  const stored = await fs.stat(`${SCANS_DIR}/${filename}`).then(() => true, () => false)
  if (stored && !scanIsBeingDeleted(filename)) return built
  await built.body?.cancel()
  return c.json({ error: 'Scan unavailable' }, 404)
}

// Session-guarded like the other on-demand downloads. No corresponding Place share route.
app.get('/scans/:filename/unsplat.zip', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  try {
    const response = await unsplatDownload(SCANS_DIR, filename, c.req.method === 'HEAD')
    for (const [name, value] of Object.entries(originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST))) {
      response.headers.set(name, value)
    }
    return response
  } catch (err) {
    console.error('[unsplat error]', err)
    return c.json({ error: 'Could not prepare Unsplat download' }, 500)
  }
})

// The scan's layers (src/shared/scan-layers.ts): the records of `<base>.layers.json` whose file is on disk. A scan with
// none answers an empty list. Registered before /scans/:base/:frame, which would answer 404.
app.get('/scans/:filename/layers', (c) => servedScanLayers(c, c.req.param('filename')))

/** A scan's layer list: what `GET /scans/:filename/layers` and the Place's route for it answer. */
async function servedScanLayers(c: Context, rawName: string): Promise<Response> {
  const filename = safeScanName(rawName)
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  if (!(await fs.stat(`${SCANS_DIR}/${filename}`).then((info) => info.isFile(), () => false))) return c.json({ error: 'Scan not found' }, 404)
  return c.json(await presentScanLayers(SCANS_DIR, filename), 200, {
    ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
    'Cache-Control': 'private, no-store',
  })
}

// The scan's scene and one node per layer in one GLB, made on request and never stored (server/layers/layer_bundle.ts).
// One build per scan is shared by the requests that ask meanwhile; past BUNDLE_BUILDS_AT_ONCE builds of other scans
// the answer is 503 with Retry-After, and a scan whose splat carries an extension this server cannot write back is
// answered 422.
app.get('/scans/:filename/room.glb', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  // Sent as it is read, as the scan's own GLB is: a room model runs to 96 MiB (server/room/reconstruct.ts).
  const file = await fileBody(`${SCANS_DIR}/${roomFile(filename)}`)
  if (!file || scanIsBeingDeleted(filename)) return c.json({ error: 'Room model not found' }, 404)
  return new Response(file.stream(), { headers: {
    'Content-Type': 'model/gltf-binary',
    'Content-Length': String(file.stat.size),
    'Content-Disposition': 'attachment; filename="room.glb"',
    'Cache-Control': 'private, no-store',
    ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
  } })
})

// These downloads are generated only on demand. Keep raw photographs out of
// the GLB, world manifest, temporary public paths and shared caches.
let activeRoomExports = 0
for (const file of Object.keys(ROOM_EXPORTS) as RoomExport[]) {
  app.get('/scans/:filename/' + file, async (c) => {
    const filename = safeScanName(c.req.param('filename') ?? '')
    if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
    const { format, mime } = ROOM_EXPORTS[file]
    const gone = () => c.json({ error: 'Room export not found' }, 404)
    if ((format === 'fbx' || format === 'usdz') && !process.env.ROOM_BLENDER) return gone()
    if (activeRoomExports >= 2) return c.json({ error: 'Export busy. Try again shortly.' }, 503, { 'Retry-After': '5' })
    activeRoomExports++
    try {
      const identity = () => roomExportIdentity(SCANS_DIR, SESSIONS_DIR, filename, sessionIsBeingDeleted)
      const original = await identity()
      if (!original || scanIsBeingDeleted(filename)) return gone()
      let bytes: Uint8Array
      if (format === 'capture' || format === 'estimate') {
        if (format === 'estimate' && !mapEnabled()) return gone()
        const authorized = async () => {
          // A link to a photo or even a URL lease for this exact path is not
          // consent to export the whole walk. Recheck before returning bytes.
          if (!SESSION_GUARD_ON) return null
          const caller = ownerOf(await headerSessionFor(c, scanAuthCfg))
          if (!caller) return null
          const index = await loadSessionIndex(SESSIONS_DIR)
          const record = index.byGlb.get(filename)
          const id = record?.sessionId
          if (typeof id !== 'string' || index.bySessionId.get(id) !== record || sessionIsBeingDeleted(id)) return null
          const dir = await resolveSessionDirFor(id)
          if (!dir || !(await fs.lstat(dir)).isDirectory()) return null
          // readScanMeta merges the session into the sidecar, hiding a missing reverse link.
          const scan = await readScanSidecar(filename)
          return scan && canExportCapture(filename, id, record, scan, caller) ? dir : null
        }
        const dir = await authorized()
        if (!dir) return gone()
        try {
          if (format === 'estimate') {
            const estimate = await readMapEstimate(dir).catch(() => null)
            if (!estimate) return gone()
            bytes = estimate
          } else bytes = await captureArchive(dir)
        } catch (err) {
          if (err instanceof CaptureExportError) return c.json({ error: errorMessage(err) }, err.status)
          throw err
        }
        if (await authorized() !== dir) return gone()
      } else {
        const glb = await readRoomModel(SCANS_DIR, filename).catch(() => null)
        if (!glb) return gone()
        const { meshArchive } = await import('./room/mesh-export.ts')
        bytes = await meshArchive(glb, format)
      }
      if (await identity() !== original || scanIsBeingDeleted(filename)) return gone()
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': mime,
        'Content-Disposition': 'attachment; filename="' + file + '"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
      } })
    } catch {
      return c.json({ error: 'Cannot export this capture in the requested format.' }, 422)
    } finally {
      activeRoomExports--
    }
  })
}

app.get('/scans/:filename/bundle.glb', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) return c.json({ error: 'Invalid filename' }, 400)
  if (!(await fs.stat(`${SCANS_DIR}/${filename}`).then((info) => info.isFile(), () => false))) return c.json({ error: 'Scan not found' }, 404)
  const corsHeaders = originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST)
  try {
    const bundle = await layerBundleOnce(SCANS_DIR, filename)
    if (bundle.skipped.length > 0) console.warn(`[bundle] ${filename}: left out ${bundle.skipped.map((s) => `${s.id} (${s.reason})`).join(', ')}`)
    return new Response(bundle.bytes, {
      headers: {
        'Content-Type': 'model/gltf-binary',
        'Content-Disposition': `attachment; filename="${filename.replace(/\.glb$/, '')}.bundle.glb"`,
        'X-Content-Type-Options': 'nosniff',
        ...corsHeaders,
        // Session-guarded once sign-in is on, so no shared cache may keep it. Made afresh each time.
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    // Both messages are sentences written for the person. They still go through errorMessage, which cuts server paths,
    // because main.ts echoes no raw error message (tests/unit/server/server_core_paths.test.ts).
    if (err instanceof BundleBusyError) {
      return c.json({ error: errorMessage(err), code: 'busy', retryAfterSeconds: err.retryAfterSeconds }, 503, {
        ...corsHeaders,
        'Retry-After': String(err.retryAfterSeconds),
      })
    }
    if (err instanceof UncarriedSplatExtensionError) {
      return c.json({ error: errorMessage(err), code: 'splat-extension-not-carried', extensions: err.extensions }, 422, corsHeaders)
    }
    console.error('[bundle error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

/**
 * Who may send a scan its splat layer (POST /scans/:filename/splat-layer): the scan's owner, as this server knows one.
 *
 *  - With the session guard on, the Companion session it let in. A POST carries one in a header only (a URL token is
 *    never one for a POST: portal_auth.ts scanSessionFor). Where the scan records the account that made it (`owner`, in
 *    its sidecar or its capture session's record: scan_owner.ts, as GET /scans lists it), that account alone; anyone
 *    else is a 403 `not-owner`, which does not say whose it is. A scan that records none (made before owners were
 *    recorded, or by a request with no session) is every allowlisted account's.
 *  - Otherwise, an owner token, as `?token=` or Bearer, of the scan's own world: its Place's when it is filed under one,
 *    else `default` (worldOfStoredScan). worldAccess(…, 'owner', { requireToken: true }), as the owner's routes of a
 *    Place's visual maps ask it of the Place's own world (server/vps/vps_map_routes.ts). Never a world the request
 *    names: anyone may make a world (POST /worlds) and holds its owner token, and a world made for a Place lists that
 *    Place's scans. The open install's editor, with no token, is not an owner. A recorded account is not asked for:
 *    there is no signing in.
 *
 * A 401 names what is missing, so an app can say what would let the send in, true in the mode the server is in: `code:
 * 'needs-session'` with sign-in on (the guard in front of the route answers so too: portal_auth.ts requireScanSession),
 * where an owner's link cannot help, as a URL token never counts for a POST; `code: 'needs-owner-token'` with it off,
 * where there is no signing in (src/viewer/device-splat-send.ts sendRefusalText).
 */
const deviceSplatOwnerGate: DeviceSplatRouteDeps['ownerGate'] = async (c, scanFile) => {
  if (SESSION_GUARD_ON) {
    const caller = await requestOwner(c)
    if (!caller) return c.json({ error: 'Sign in with your Companion Account to send a splat to this scan.', code: 'needs-session' }, 401)
    if (isAnotherAccounts(await scanOwnershipRecord(scanFile), caller)) {
      return c.json({ error: 'Only the Companion Account that made this scan may send it a splat.', code: 'not-owner' }, 403)
    }
    return null
  }
  const world = await findWorld((await worldOfStoredScan(scanFile)).slug)
  if (!world || !world.scans.some((scan) => scan.filename === scanFile)) return c.json({ error: 'Scan not found', code: 'not-found' }, 404)
  const { denied } = await worldAccess(c, world, 'owner', { requireToken: true })
  // worldAccess's 401 is for a request with no token at all.
  if (denied?.status === 401) {
    return c.json({ error: 'Only the scan\'s owner may send it a splat: send the owner token of the scan\'s own world, as ?token= or Bearer.', code: 'needs-owner-token' }, 401)
  }
  return denied
}

// A splat made on a device, as the scan's splat layer (server/layers/device_splat_route.ts). The `/scans/*` guards above
// run first: the session guard, and the 404 for a scan being deleted.
registerDeviceSplatRoute(app, {
  scansDir: SCANS_DIR,
  safeScanName,
  isDerivedScanFile: (name) => isDerivedScanFile(name),
  ownerGate: deviceSplatOwnerGate,
  scanIsBeingDeleted,
})

// GET /scans/:filename/capture-review, read-only. Registered before /scans/:base/:frame, which would answer it with a 404.
// A scan being deleted is answered 404 by the `/scans/*` guard above; a session whose frames are being deleted is not read
// (C-01).
registerCaptureReviewRoute(app, { scansDir: SCANS_DIR, sessionsDir: SESSIONS_DIR, worldsDir: WORLDS_DIR, safeScanName, isDerivedScanFile, sessionIsBeingDeleted })

// The reads of the Scan assist MCP server (subsystems/scan-assist/): one Place, to its viewer token, read-only. Off
// unless SCAN_ASSIST=1, because what they answer may be passed on to a hosted model (server/assist/assist_routes.ts).
// They read the files themselves, so they are told what is being deleted, as the agent's reads are (C-01).
if (process.env.SCAN_ASSIST === '1') {
  // PROJECTS_FILE is declared further down; this reads it only when a request asks.
  const readPlaces = () => readRegistry(PROJECTS_FILE)
  registerAssistRoutes(app, {
    scansDir: SCANS_DIR, sessionsDir: SESSIONS_DIR, worldsDir: WORLDS_DIR, projectWorldSlug, readScanMeta, isDerivedScanFile, readPlaces,
    beingDeleted: whatOfScanIsBeingDeleted, privateAgentMcp: PRIVATE_AGENT_MCP,
  })
}

app.post('/scans/:filename/optimize', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  try {
    await fs.stat(`${SCANS_DIR}/${filename}`)
  } catch {
    return c.json({ error: 'Scan not found' }, 404)
  }
  // It writes the scan's optimized copies: the scan's owner's to ask for, as a job on it is (POST /worlds/:slug/jobs).
  if (await madeByAnotherAccount(c, () => scanOwnershipRecord(filename))) {
    return c.json({ error: 'Only the owner of this scan can start a job on it.' }, 403)
  }
  const job = await enqueueOptimizeScanJob(filename)
  return c.json(job, 202)
})

// A tag of an uploaded scan edited or deleted on the phone that took it (TAM-5, server/world/scan_tag_edit.ts): stored
// as the editor's object patch in the scan's Place, so the editor, the Memory push and the world export see it. Under
// the scans' session guard, as the scan's upload is (its delete asks for an editor of its world): the phone holds no
// world token. A Place whose world was never written has no patches yet either: that is a 404 with no `code`, which the
// phone keeps trying, and its next save of the scan carries the edit. A refusal's `code` and a reply's `kept` are
// planScanTagEdit's.
app.post('/scans/:filename/tag-edits', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  const text = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (text === null) return c.json({ error: `The request is over ${PLACE_JSON_MAX_BYTES} bytes.` }, 413)
  if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
  const body = parseJsonObject(text)
  if (!body) return c.json({ error: 'The edit must be a JSON object.' }, 400)
  const sidecar = await fs.stat(`${SCANS_DIR}/${filename}`).then(() => readScanSidecar(filename), () => undefined)
  if (sidecar === undefined) return c.json({ error: 'Scan not found', code: 'scan-not-found' }, 404)
  const detections = readSidecarDetections(sidecar?.['detections'])
  const objectIds = new Set(detections.flatMap((d) => d.objectId ? [d.objectId] : []))
  const capturedFacts = new Map(detections.flatMap((d) => (d.objectId && d.facts ? [[d.objectId, d.facts] as const] : [])))
  const projectId = sidecar ? scanProjectId(sidecar) : null
  const slug = projectId ? projectWorldSlug(projectId) : 'default'
  const { world, value } = await updateWorld(slug, (world) => {
    const plan = planScanTagEdit(body, { world, filename, objectIds, capturedFacts })
    if (!plan.ok) return plan
    const patch: EditPatch = {
      ...plan.patch,
      patchId: `patch-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      actorId: 'scanner',
      createdAt: new Date().toISOString(),
    }
    stampPatchRevision(world, patch)
    world.editPatches.push(patch)
    return { ok: true as const, patch, kept: plan.kept }
  }, { create: slug === 'default' })
  if (!value.ok) {
    return c.json({ error: value.error, ...(value.code ? { code: value.code } : {}), ...(value.kept ? { kept: value.kept } : {}) }, value.status)
  }
  announcePatch(world, value.patch)
  return c.json({ ok: true, patch: value.patch, revision: value.patch.revision, slug: world.shareSlug, ...(value.kept ? { kept: value.kept } : {}) })
})

// ── Job queue state ───────────────────────────────────────────────────────────
// Shim (ADR 0003 / ticket 0004): both routes used to read `jobQueue` directly.
// optimize-scan jobs now run as WorldJobs under the 'default' world — filter
// to that type (the only type JobQueue ever held) and translate through
// worldJobToLegacyJob so the response shape and job population are
// byte-identical to before ticket 0003.

app.get('/jobs', async (c) => {
  const world = await loadWorld('default')
  // world.jobs is already newest-first (createWorldJob unshifts), matching
  // what `[...jobQueue.jobs].reverse()` produced from JobQueue's
  // oldest-first array — no extra reverse needed here.
  const jobs = world.jobs.filter(j => j.type === 'optimize-scan').map(worldJobToLegacyJob)
  return c.json(jobs)
})

app.get('/jobs/:id', async (c) => {
  const world = await loadWorld('default')
  const wj = world.jobs.find(j => j.type === 'optimize-scan' && j.jobId === c.req.param('id'))
  return wj ? c.json(worldJobToLegacyJob(wj)) : c.json({ error: 'Not found' }, 404)
})

// ── Splat-train + splat-detect + splat-finish artifacts ──────────────────────
// Trained Gaussian-splat + detection sidecars land in SCANS_DIR next to the scan:
//   <base>.splat.ply                    INRIA 3DGS point cloud (Brush output)
//   <base>.sog                          super-compressed SOG bundle (single ZIP:
//                                       meta.json + WebP textures — splat-finish)
//   <base>.compressed.ply               SuperSplat compressed PLY (splat-finish)
//   <base>.splat-train.manifest.json    train run index (status/gaussianCount/params)
//   <base>.splat-train.log              the SplatKit solver's log of that run, kept beside its manifest (splatkit_train.ts)
//   <base>.splat-other.ply              the build that is not shown, and its run index, kept so a person can have it back
//   <base>.splat-other.manifest.json    (server/splat/splat_candidate.ts)
//   <base>.splat-finish.manifest.json   finish run index (status/sizes/timing)
//   <base>.interactions.json            splat-analyzer 3D object boxes + interactions
//   <base>.splat-detect.manifest.json   detect run index (status/objectCount/prompt)
//   <base>.panoptic.detections.json     panoptic-lift's placed objects (server/panoptic/panoptic_lift.ts)
//   <base>.panoptic-lift.manifest.json  panoptic-lift run index (counts + why)
//   <base>.floor-plan.json              floor-plan's derived 2D plan: walls, rooms, area (server/floor_plan.ts)
//   <base>.floor-plan.svg               the plan drawn (walls, room fill, dimension labels)
//   <base>.floor-plan.dxf               the same plan as an ASCII R12 DXF, for CAD tools, where the worker wrote one
//   <base>.floor-plan.manifest.json     floor-plan run index (status, area, wall count)
//   <base>.roomplan.json                the RoomPlan room the iOS app sent with the scan (server/room_plan.ts)
// Gated by an allowlisted suffix + the same traversal guard as /scans/:filename. The list is also what a scan's
// deletion takes beside it (deleteScan's splatSuffixes), so a file served here goes with its scan (F-22). A JSON file
// is served with the server paths a runner wrote into it cut to file names (jsonWithoutServerPaths).
// Registered before the .glb-only /scans/:filename route so these suffixes win.
// NOTE: order matters — the `.*.manifest.json` suffixes are checked before the
// plainer `.interactions.json`/`.floor-plan.json` suffixes so the more specific one wins.
const SPLAT_ARTIFACT_MIME: Array<{ suffix: string; mime: string }> = [
  // Removed with the owning scan. Served only at the nested room.glb route.
  { suffix: ROOM_SUFFIX, mime: 'model/gltf-binary' },
  { suffix: '.splat-train.manifest.json', mime: 'application/json' },
  { suffix: OTHER_MANIFEST, mime: 'application/json' },
  { suffix: OTHER_PLY, mime: 'application/octet-stream' },
  // Text, served with the server paths in it cut to file names, as a manifest's are (the log names the folder it solved in).
  { suffix: '.splat-train.log', mime: 'text/plain; charset=utf-8' },
  { suffix: '.splat-detect.manifest.json', mime: 'application/json' },
  { suffix: '.splat-finish.manifest.json', mime: 'application/json' },
  { suffix: '.splat-align.manifest.json', mime: 'application/json' },
  // The depth-reconstruct run record (server/layers/lidar_layer.ts); its job's artifact links here.
  { suffix: DEPTH_RECONSTRUCT_MANIFEST_SUFFIX, mime: 'application/json' },
  { suffix: '.floor-plan.manifest.json', mime: 'application/json' },
  { suffix: '.floor-plan.json', mime: 'application/json' },
  // Written by the upload itself, not a job (server/room_plan.ts). server/scan_deletion.ts takes it whatever is served here.
  { suffix: ROOM_PLAN_SUFFIX, mime: 'application/json' },
  // Opened as a page in its own right when a person follows the Download link, so it is served with a policy that lets
  // it draw and run nothing (FLOOR_PLAN_SVG_HEADERS). The worker writes only numbers and fixed text into it.
  { suffix: '.floor-plan.svg', mime: 'image/svg+xml' },
  // Served under the same headers as the drawing above.
  { suffix: '.floor-plan.dxf', mime: 'image/vnd.dxf' },
  { suffix: '.interactions.json', mime: 'application/json' },
  { suffix: '.4d-capture.manifest.json', mime: 'application/json' },
  // What the editor's panoptic layer reads (src/viewer/panoptic-layer.ts). Unserved until wave 14, so the layer read
  // "not run" for a lift that had run (F-22).
  { suffix: '.panoptic-lift.manifest.json', mime: 'application/json' },
  { suffix: '.panoptic.detections.json', mime: 'application/json' },
  { suffix: '.compressed.ply', mime: 'application/octet-stream' },
  { suffix: '.splat.ply', mime: 'application/octet-stream' },
  // Bundled SOG is a ZIP container; served as a binary download/asset.
  { suffix: '.sog', mime: 'application/octet-stream' },
]

/**
 * A splat's binary sidecar (`.splat.ply`, `.compressed.ply`, `.sog`), served without reading it whole. These run to
 * gigabytes, so a Range asks for a part and a read for the whole file streams it. An ETag and Last-Modified let a
 * browser ask again and get a 304 instead of the bytes.  */
async function servedBinarySidecar(c: Context, path: string, contentType = 'application/octet-stream'): Promise<Response> {
  const missing = contentType === 'video/mp4' ? 'Video not found' : 'Splat artifact not found'
  const file = await fileBody(path)
  if (!file) return c.json({ error: missing }, 404)
  const { stat } = file
  // no-cache: a browser revalidates on each use. The ETag makes that a 304 while the file is unchanged, and a file that a
  // retrain or a finish has replaced is never answered from the browser's own copy.
  const cacheControl = 'private, no-cache'
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`
  const validators: Record<string, string> = {
    ETag: etag,
    'Last-Modified': stat.mtime.toUTCString(),
    ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
  }
  if (notModified(c.req.header('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers: { ...validators, 'Cache-Control': cacheControl } })
  }
  return await rangedResponse({
    rangeHeader: c.req.header('range'),
    size: stat.size,
    contentType,
    cacheControl,
    extraHeaders: validators,
    readRange: (start, length) => readFileRange(path, start, length),
    streamAll: file.stream,
  })
}

/**
 * A floor-plan SVG may draw with its own inline attributes and nothing else: no script, no fetch, no external image or
 * font. `<img>` never runs an SVG's script, but a person who opens the file from its Download link loads it as a
 * document on this server's origin.
 */
const FLOOR_PLAN_SVG_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'X-Content-Type-Options': 'nosniff',
}

app.get('/scans/:filename{.+\\.(splat\\.ply|compressed\\.ply|sog|splat-train\\.manifest\\.json|splat-other\\.manifest\\.json|splat-train\\.log|splat-detect\\.manifest\\.json|splat-finish\\.manifest\\.json|splat-align\\.manifest\\.json|depth-reconstruct\\.manifest\\.json|4d-capture\\.manifest\\.json|interactions\\.json|panoptic-lift\\.manifest\\.json|panoptic\\.detections\\.json|floor-plan\\.json|floor-plan\\.svg|floor-plan\\.dxf|floor-plan\\.manifest\\.json|roomplan\\.json)}', (c) => servedScanArtifact(c, c.req.param('filename')))

/**
 * One of the files beside a scan that SPLAT_ARTIFACT_MIME lists, as `GET /scans/:filename` serves it, and as
 * `GET /worlds/:slug/scans/:filename` does for a Place's scans (server/world/place_scan_files.ts).
 */
async function servedScanArtifact(c: Context, filename: string): Promise<Response> {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.startsWith('.')) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  const entry = SPLAT_ARTIFACT_MIME.find(e => filename.endsWith(e.suffix))
  if (!entry) return c.json({ error: 'Invalid splat artifact path' }, 400)
  if (entry.mime === 'application/octet-stream') return await servedBinarySidecar(c, `${SCANS_DIR}/${filename}`)
  try {
    const data = await readBytes(`${SCANS_DIR}/${filename}`)
    return new Response(servedArtifactBody(entry.mime, data), {
      headers: {
        'Content-Type': entry.mime,
        ...originResponseHeaders(c.req.header('origin'), ORIGIN_ALLOWLIST),
        'Cache-Control': 'private, max-age=300',
        ...(entry.mime === 'image/svg+xml' || entry.mime === 'image/vnd.dxf' ? FLOOR_PLAN_SVG_HEADERS : {}),
      },
    })
  } catch (error) {
    const parent = filename.slice(0, -entry.suffix.length) + '.glb'
    return missingArtifact(error, c.req.query('optional'), filename, `${SCANS_DIR}/${parent}`, 'Splat artifact not found')
  }
}

app.get('/scans/:filename', async (c) => {
  const filename = c.req.param('filename')
  // Prevent path traversal
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.startsWith('.')) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  if (!filename.endsWith('.glb')) {
    return c.json({ error: 'Only .glb files are served' }, 400)
  }
  return await scanGlbResponse(filename, c.req.header('origin')) ?? c.json({ error: 'Scan not found' }, 404)
})

/**
 * A stored scan's GLB as a download, or null when the file is not there. GET /scans/:filename serves it, and so does
 * GET /worlds/:slug/scans/:filename for the scans of one world. `filename` is already checked to be a bare `.glb` name.
 */
async function scanGlbResponse(filename: string, origin: string | undefined): Promise<Response | null> {
  // A scan whose deletion has been asked for is served by neither route (server/scan_deletion.ts).
  if (scanIsBeingDeleted(filename)) return null
  // Sent as it is read: an upload runs to 300 MB, and a copy held per download let a few slow ones fill the memory.
  const file = await fileBody(`${SCANS_DIR}/${filename}`)
  if (!file) return null
  return new Response(file.stream(), {
    headers: {
      'Content-Type': 'model/gltf-binary',
      'Content-Length': String(file.stat.size),
      'Content-Disposition': `attachment; filename="${filename}"`,
      ...originResponseHeaders(origin, ORIGIN_ALLOWLIST),
      // Behind a Companion session once sign-in is on, or a world's token, so no shared cache may keep it.
      'Cache-Control': 'private, no-store',
    },
  })
}

// ── Scan deletion ─────────────────────────────────────────────────────────────
// What a deletion takes, in what order and when it refuses is in server/scan_deletion.ts; the routes call it.

async function removeIfExists(path: string): Promise<boolean> {
  try {
    await fs.rm(path)
    return true
  } catch {
    return false
  }
}

// What a deletion needs from the worlds: the jobs running on the scan, and the exports that hold a copy of it.
const scanWorlds = scanWorldSide({ mutateWorldFiles, worldExportPath, worldsDir: WORLDS_DIR })

/**
 * Asks the pump to stop each of `jobIds` for a deletion of what it works on (C-01), and resolves when every one has ended.
 * The job's note says why it stopped (stopNote).
 */
async function stopJobsForDeletion(jobIds: readonly string[], what: 'scan' | 'session'): Promise<void> {
  const reason = new StoppedForDeletion(what)
  await Promise.all(jobIds.map((jobId) => worldJobPump.stop(jobId, reason)))
}

/**
 * Keeps a deletion for later (server/scan_deletion.ts, server/session_deletion.ts): a `scan-delete` or `session-delete` job
 * in the default world, which the pump runs as soon as the jobs `after` have ended and before any job waiting. One per scan
 * or session: a second withdrawal finds the job the first one queued, which is already on its way.
 */
async function queueDeletionJob(
  type: 'scan-delete' | 'session-delete',
  payload: { filename: string } | { sessionId: string },
  after: readonly string[],
): Promise<void> {
  const { world, value } = await updateWorld('default', (world) => {
    const before = new Set(world.jobs.map((job) => job.jobId))
    const job = createWorldJob(world, type, undefined, payload)
    return { job, created: !before.has(job.jobId) }
  })
  if (!value.created) return
  broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: world.worldId, job: value.job }, scopeOfWorld(world))
  worldJobPump.enqueueFirst(world.shareSlug, value.job.jobId, after)
}

/**
 * What deleting one scan needs, for the route and for the `scan-delete` job that finishes a deletion kept for later. A job
 * the worlds still say is processing but that the pump is not running (one whose dispatch died before it could record how it
 * ended) is not waited for: nothing is running to stop.
 */
function scanDeletionDeps(
  finishLater: ScanDeletionDeps['finishLater'] = (filename, after) => queueDeletionJob('scan-delete', { filename }, after),
): ScanDeletionDeps {
  return {
    scansDir: SCANS_DIR,
    sessionsDir: SESSIONS_DIR,
    splatSuffixes: SPLAT_ARTIFACT_MIME.map(({ suffix }) => suffix),
    claimJobs: async (name) => {
      const claim = await scanWorlds.claimJobs(name)
      return { ...claim, running: claim.running.filter((job) => worldJobPump.isRunning(job.jobId)) }
    },
    stopJobs: (jobIds) => stopJobsForDeletion(jobIds, 'scan'),
    finishLater,
    dropWorldExports: (name, scanFound) => scanWorlds.dropExportsHolding(name, { scanFound }),
    removeFromWorlds: removeScanFromWorlds,
    removeSessionCopies: removeSessionDataElsewhere,
  }
}

/**
 * deleteScan, while no upload is being stored over the scan, and the copy an upload replaced goes with it
 * (server/world/scan_replace.ts): a deleted or withdrawn scan leaves nothing of itself aside.
 */
function deleteScanAndReplaced(filename: string, deps: ScanDeletionDeps = scanDeletionDeps()): Promise<ScanDeleteReply> {
  return scanReplacements.exclusive(filename, async () => {
    // Before any of its files goes: a try that stops after them is finished when asked again (markScansFolderHeld).
    if (await fs.lstat(`${SCANS_DIR}/${filename}`).then(() => true, () => false)) await markScansFolderHeld()
    const reply = await deleteScan(filename, deps)
    if (reply.status !== 400 && reply.status !== 500) await scanReplacements.forgetHeld(filename)
    if (reply.status === 200) await scanUploads.forget(filename)
    return reply
  })
}

/** What deleting one session's frames needs from the jobs, for the route and for the `session-delete` job. As above. */
function sessionDeletionJobs(
  finishLater: SessionDeletionJobs['finishLater'] = (sessionId, after) => queueDeletionJob('session-delete', { sessionId }, after),
): SessionDeletionJobs {
  return {
    claimJobs: async (sessionId) => (await scanWorlds.claimSessionJobs(sessionId)).filter((job) => worldJobPump.isRunning(job.jobId)),
    stopJobs: (jobIds) => stopJobsForDeletion(jobIds, 'session'),
    finishLater,
  }
}

/** Whose mark it is when a scan is deleted by its own name: the walk's photos go with it, and another scan of the walk is still taken. */
const photosOf = (account: string | null): string => JSON.stringify(['photos', account])

// DELETE /scans/:filename answers 200, 202 (a job was still working on the scan: it was asked to stop, and the deletion
// finishes as soon as it has ended), 404 (nothing of it is here), 500 or 503 (the scan is not found, and the scans folder
// cannot tell that it is gone, or holds no scan and never has while a world still lists this one). Never 409 for a running
// job (C-01).
// Before any of them, 401 or 403 for a caller that is not an editor of the scan's world (scanWorldsDenial).
// A scan an upload replaced in the last few minutes (server/world/scan_replace.ts) gets its earlier copy back instead: the
// Quest app takes back a resave whose finalize failed by deleting "the new copy". The scan is not gone then, so the answer
// is 409 with `restored`: the withdrawal contract's `reply.restored`, neither gone (`status`: 200, 404) nor taken on
// (`pending`: 202), so a client withdrawing the scan asks again (tests/fixtures/scan-contract/withdrawal.json). Asked
// again, the scan is deleted. A withdrawal also deletes the session with its scans, which deletes the scan whatever this did.
app.delete('/scans/:filename', async (c) => {
  const filename = safeScanName(c.req.param('filename'))
  if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  const held = await Promise.all([filename, filename.replace(/\.glb$/, '.json')]
    .map((name) => fs.lstat(`${SCANS_DIR}/${name}`).then(() => true, () => false)))
  // An editor of the scan's own world: its Place's, else `default`. Never a world the request names. With neither its GLB nor
  // its sidecar here, the scan names no world of its own: what is left of it is a row in the worlds that still list it, so an
  // editor of each of those is asked for, and with none, nothing a world holds is changed (a retry after a deletion is a 404).
  const denied = held.includes(true)
    ? await scanWorldsDenial(c, [filename])
    : await worldsDenial(c, await worldsListingScan(filename))
  if (denied) return denied
  // A 404, and a 200 that removed nothing of the scan itself, tell the app that it is deleted. So with neither its GLB nor
  // its sidecar here, the folder has to be able to tell (openScansDir) and must not look stale (whyScansFolderLooksStale).
  // Asked before anything, a world's row too, is touched.
  const why = held.includes(true) ? null : await SCANS.whyCannotTell(filename) ?? await whyScansFolderLooksStale(filename)
  if (why !== null) {
    console.error(`[scan delete] ${escapeControlChars(filename)} is answered 503, not as deleted: ${why}`)
    return c.json({ error: 'The server cannot read this scan at the moment. Try again later.' }, 503)
  }
  // Before an earlier copy is put back too, which changes the scan. Read with its session's record, which names the
  // owner of a walk's model and is deleted with the scan.
  if (await madeByAnotherAccount(c, () => scanOwnershipRecord(filename))) {
    // With neither its GLB nor its sidecar here the scan is gone, as a 404 tells a client withdrawing it (a 403 is asked
    // again for good). What its name still finds, a walk another account finalized naming it, is theirs and stays.
    if (!held.includes(true)) return c.json({ error: 'Scan not found' }, 404)
    return c.json({ error: 'Only the owner of this scan can delete it.' }, 403)
  }
  if (scanReplacements.isKept(filename)) {
    let size: number | null = null
    try {
      size = await scanReplacements.restore(filename)
    } catch (error) {
      console.error(`[scan] could not put back the copy an upload replaced (${errorKind(error)})`)
      return c.json({ error: 'Could not put back the copy the last upload replaced, so nothing was deleted. Try again.' }, 500)
    }
    if (size !== null) {
      await scanUploads.forget(filename, id => scanReplacements.wasUndone(id))
      const job = await reoptimizeScan(filename)
      broadcast({ type: EVENT.SCAN_ADDED, filename, size, replaced: true })
      console.log(`[scan] Put back the copy of ${filename} an upload replaced: it was deleted while the upload could be taken back`)
      return c.json({
        error: 'An upload replaced this scan a moment ago, and the copy it replaced is back, so nothing was deleted. Delete it again to delete the scan.',
        filename,
        restored: true,
        job: job.jobId,
      }, 409)
    }
  }
  // Its walks' photos go with it. Those a phone has yet to send would open the walk again: POST /sessions refuses them. Not
  // where this is a copy saved in the middle of the walk: the finished scan may still be on the phone, and needs them.
  const account = SESSION_GUARD_ON ? (await requestOwner(c))?.sub ?? null : null
  const walks = (await readScanSidecar(filename))?.['autoSaved'] === true ? []
    : await scanSessionsToDelete({ scansDir: SCANS_DIR, sessionsDir: SESSIONS_DIR, filename }).catch((): string[] => [])
  const marks = walks.map((walk) => withdrawnSessions.mark(photosOf(account), walk))
  const reply = await deleteScanAndReplaced(filename)
  if (reply.status === 200 || reply.status === 202) await Promise.all(marks.map((mark) => mark.keep()))
  else for (const mark of marks) mark.undo()
  if (reply.status === 200) broadcast({ type: EVENT.SCAN_DELETED, filename })
  return c.json(reply.body, reply.status)
})

// DELETE /scans?confirm=delete-all deletes every scan, each as DELETE /scans/:filename would: it asks first what that route
// asks of each stored scan, an editor of the scan's world (scanWorldsDenial), so it is no way around it. With no stored scan
// it still deletes every session's camera frames and every world export, which no world's token vouches for: it then asks
// about a world with no members. Only a signed-in account gets past that with strict world auth on. On an open install any
// request does, since a token that is no member's counts as none there (worldEditorDenial).
app.delete('/scans', async (c) => {
  const confirm = c.req.query('confirm')
  if (confirm !== 'delete-all') {
    return c.json({ error: 'Add ?confirm=delete-all to clear scan storage' }, 400)
  }
  // Every account's scans, frames and Quick captures, from every world: with sign-in on, the server's owner alone, the account that holds
  // the owner's role on every world (isOwnerEmail, world_access.ts accountRole). With sign-in off as it was.
  if (SESSION_GUARD_ON && !isOwnerEmail(scanAuthCfg, (await requestOwner(c))?.email)) {
    return c.json({ error: 'Only the owner of this server can delete every scan.' }, 403)
  }
  const names = await storedScanNames()
  const denied = names.length > 0 ? await scanWorldsDenial(c, names) : await worldEditorDenial(c, null)
  if (denied) return denied
  // This answers that everything is deleted: not from a folder that cannot tell what it should hold. A sessions folder
  // directly in such a scans folder has only to be there, the one from the start: it may count as new just because nothing
  // was ever streamed to it (an install that only uploads). One set apart (SESSIONS_DIR) may be on a disk that was away.
  // Nor from a scans folder that holds no scan and never has while a world still lists one (whyScansFolderLooksStale).
  const inScans = dirname(resolve(SESSIONS_DIR)) === resolve(SCANS_DIR)
  const why = await SCANS.whyCannotTell() ?? await (inScans ? SESSIONS.whyNotThere() : SESSIONS.whyCannotTell())
    ?? (names.length === 0 ? await whyScansFolderLooksStale() : null)
  if (why !== null) {
    console.error(`[scans clear] answered 503 and deleted nothing: ${why}`)
    return c.json({ error: 'The server cannot read its scans and camera frames at the moment, so nothing was deleted. Try again later.' }, 503)
  }
  // Before any scan goes, as for one scan: a try that stops after the files is finished when asked again.
  if (names.length > 0) await markScansFolderHeld()
  const reply = await deleteAllScans({
    scansDir: SCANS_DIR,
    sessionsDir: SESSIONS_DIR,
    splatSuffixes: SPLAT_ARTIFACT_MIME.map(({ suffix }) => suffix),
    // As for one scan: a job the worlds still call processing that the pump is not running is not waited for.
    runningJobs: async () => (await scanWorlds.runningJobs()).filter((job) => worldJobPump.isRunning(job.jobId)),
    forgetObservations: () => observations.forgetAll(),
    removeAllSummaries: () => removeAllSummaries(SUMMARIES_DIR),
    dropAllWorldExports: () => scanWorlds.dropAllExports(),
    removeAllFromWorlds: removeAllScansFromWorlds,
    removeSessionCopies: removeSessionDataElsewhere,
    dropDerivedWork: () => sweepAllWorkDirs(PROJECT_MEDIA_DIR),
    worldsDir: WORLDS_DIR,
    ingestInFlight,
  })
  if (reply.status === 200) {
    await scanReplacements.forgetAll()
    await scanUploads.forget()
    broadcast({ type: EVENT.SCANS_CLEARED, deleted: reply.body['deleted'] as number })
  }
  return c.json(reply.body, reply.status)
})

// ── Capture sessions — streaming keyframe ingestion ──────────────────────────
//
// The phone opens a session when scanning starts and streams pose-tagged
// keyframes (JPEG + JSON meta) while the user walks the room.  Frames land in
//   scans/sessions/<id>/kf-NNNNN.jpg        image
//   scans/sessions/<id>/keyframes.jsonl     one meta record per frame
// On finalize the session is linked to the exported .glb.  This is the raw
// input a dense-reconstruction stage (photogrammetry / splats) consumes.
// A frame's file name is KEYFRAME_FILE_RE (server/wp-a-keyframes.ts). A frame may come with a depth map, the phone's grid
// or a PNG a device measured (server/wp-a-keyframes.ts says which is which and where each is kept).

/**
 * Shape-only resolution, bound to this server's SESSIONS_DIR. Says nothing
 * about existence — use `resolveSessionDirFor` where that matters.
 */
function sessionDir(id: string | null | undefined): string | null {
  return sessionDirPath(SESSIONS_DIR, id)
}

/** Shape *and* existence. See session_id.ts for why both resolvers exist. */
function resolveSessionDirFor(id: string | null | undefined): Promise<string | null> {
  return resolveSessionDir(SESSIONS_DIR, id)
}

/**
 * The answer of a route that did not find or could not read the session `id`. "Session not found" tells the Scan app the
 * session is gone for good, and it then deletes the camera frames it holds for it: said only when that is so
 * (openSessionsDir). Otherwise 503, which the app takes as a failure for now, keeping them. `gone` is what a route that
 * answers something else for a session that is gone says then.
 */
async function sessionUnread(
  c: Context,
  id: string,
  error?: unknown,
  gone: SessionDeleteReply = { status: 404, body: { error: 'Session not found' } },
): Promise<Response> {
  const why = await SESSIONS.whyNotGone(id)
  if (why === null) return c.json(gone.body, gone.status)
  console.error(`[session] ${id} is answered 503, not as gone: ${why}${error === undefined ? '' : ` (${errorKind(error)})`}`)
  return c.json({ error: 'The server cannot read this session at the moment. Try again later.' }, 503)
}

/** The queue records a refused frame as failed without a word, so why is logged here, once. */
let questCloudRefusalLogged = false
// Only enable on servers whose configured recognition Hubs may process Quest photographs.
// This client identifies itself at finalize; no photo leaves the server before registration.
const questEnrichment = process.env.SCAN_QUEST_ENRICH === '1' && engine.mode === 'ollama'
  ? new QuestEnrichment({
      sessionsDir: SESSIONS_DIR, guarded: SESSION_GUARD_ON,
      maxFrames: MAX_KEYFRAMES_PER_SESSION, maxBytes: UPLOAD_MAX_FRAME_BYTES,
      scanMetaPath, projectWorldSlug, writeJsonAtomic,
      available() {
        if (!modelLoaded) void loadEngine()
        return modelLoaded ? recognition.backgroundAvailable : 0
      },
      infer(bytes) {
        if (engine.usesCloudModel) {
          if (!questCloudRefusalLogged) {
            console.warn("[quest] Saved frames are not recognised: this server's vision model is an Ollama cloud or remote one, or OLLAMA_HOST is ollama.com")
            questCloudRefusalLogged = true
          }
          throw new Error('Quest frames require a local vision model')
        }
        return recognition.inferBackground(bytes)
      },
    }, process.env.SCAN_QUEST_ENRICH_MAX_FRAMES)
  : null

/**
 * Whether a walk's folder holds a record, and so is open. One that is damaged (cut short by a full disk or a power cut, which
 * an earlier version could leave as the walk was opened) counts only where there is anything beside it, but for a write that
 * was cut short too: whose that is, nothing says. By itself it is written anew, or the walk could never take a photo.
 */
async function isSessionOpen(sessionId: string): Promise<boolean> {
  const dir = `${SESSIONS_DIR}/${sessionId}`
  let text: string
  try {
    text = await fs.readFile(`${dir}/session.json`, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
  return parseJsonObject(text) !== null || (await fs.readdir(dir)).some((name) => name !== 'session.json' && !name.endsWith('.tmp'))
}

app.post('/sessions', async (c) => {
  // Where a streamed capture's session id is minted and its directory made. The server names a session, except one that
  // began on a phone with no server to ask: that phone names it (a random UUID and nothing else, CLIENT_SESSION_ID_RE) and
  // has it opened here before it sends the frames it kept. This is not the only place that mints: /ingest-video and
  // /ingest-photos mint ids for the sessions their scripts write (`sess-video-…`, `sess-photo-…`), and person-mode
  // /ingest-video makes its own folder when extraction failed (newServerSessionId).
  const body = await jsonBody(c) as { sessionId?: unknown; takeId?: unknown; clientId?: unknown }
  if (body.sessionId !== undefined && !(typeof body.sessionId === 'string' && CLIENT_SESSION_ID_RE.test(body.sessionId))) {
    return c.json({ error: 'Invalid session id' }, 400)
  }
  const sessionId = body.sessionId ?? newServerSessionId()
  // Who made it, when the request is signed in (LOGIN-08). Kept as the record moves on: finalize and a station capture
  // write the record back with it.
  const owner = await requestOwner(c)
  if (sessionIsBeingDeleted(sessionId)) return c.json({ error: 'Session not found' }, 404)
  // Deleted with its scans while its photos waited on the phone, which lets go of them at this answer (src/capture/held-frames.ts).
  if (withdrawnSessions.has(SESSION_GUARD_ON ? owner?.sub ?? null : null, sessionId)) return c.json({ error: 'Session not found' }, 404)

  // Optional take membership. A take is N simultaneous captures of one subject,
  // and it is the *derived* set of sessions sharing a takeId rather than a
  // stored aggregate — so there is nothing to create here beyond recording the
  // key. Absent takeId keeps meaning exactly what it always has: an ordinary
  // solo capture. Both fields are validated rather than trusted; takeId is
  // echoed into a signalling room name, so a malformed one must not survive.
  const takeId = isTakeId(body.takeId) ? body.takeId : null
  const clientId = takeId && isClientId(body.clientId) ? body.clientId : null

  // Whoever opens a walk owns it. A phone that kept its photos says whose they are, and another account does not get them.
  if (!destinationMatches(c, owner)) return c.json({ error: 'Only the owner of this walk can add to it.' }, 403)
  // Its scan was deleted while its photos waited on the phone, which lets go of them at this answer (src/capture/held-frames.ts).
  if (withdrawnSessions.has(photosOf(SESSION_GUARD_ON ? owner?.sub ?? null : null), sessionId)) return c.json({ error: 'Session not found' }, 404)
  await fs.mkdir(`${SESSIONS_DIR}/${sessionId}`, { recursive: true })
  const record = {
    sessionId,
    startedAt: new Date().toISOString(),
    keyframeCount: 0,
    ...(takeId ? { takeId } : {}),
    ...(clientId ? { clientId } : {}),
    ...(owner ? { owner } : {}),
    // Enrollment belongs to a signed-in walk, never to a client-supplied upload sidecar.
    ...(owner && !takeId && automaticMasksEnabled() ? { maskAutoEligible: true } : {}),
    ...(questEnrichment && (owner || !SESSION_GUARD_ON) ? { questEnrichmentEligible: true } : {}),
  }
  const made = await withSessionRecordLock(sessionId, async () => {
    if (await isSessionOpen(sessionId)) return false
    await writeJsonAtomic(`${SESSIONS_DIR}/${sessionId}/session.json`, record)
    return true
  })
  if (!made) {
    // Opened already, by the same phone: its first request's answer was lost, or two of its senders asked. Nothing of the
    // record is said, and nothing is written over.
    if (await madeByAnotherAccount(c, () => sessionRecordOf(sessionId))) return c.json({ error: 'Only the owner of this walk can add to it.' }, 403)
    return c.json({ sessionId }, 200)
  }
  await SESSIONS.made(sessionId)
  console.log(`[session] opened ${sessionId}${takeId ? ` (take ${takeId})` : ''}`)
  broadcast({ type: EVENT.SESSION_STARTED, sessionId })
  // A runtime capability for this signed-in sender. Keep it out of the durable session record.
  return c.json(owner && captureProtocol.frameReceipt === 1 ? { ...record, frameReceipt: 1 } : record, 201)
})

app.post('/sessions/:id/keyframes', async (c) => {
  autoBuild?.scanning()
  const dir = sessionDir(c.req.param('id'))
  if (!dir) return c.json({ error: 'Invalid session id' }, 400)
  try {
    await fs.stat(dir)
  } catch (error) {
    return sessionUnread(c, c.req.param('id'), error)
  }

  const form = await readFormDataCapped(c.req.raw, UPLOAD_MAX_FRAME_BYTES)
  if (!form) return c.json({ error: `keyframe exceeds ${UPLOAD_MAX_FRAME_BYTES} bytes`, maxBytes: UPLOAD_MAX_FRAME_BYTES }, 413)
  const image = form.get('image')
  const metaRaw = form.get('meta')
  if (!image || !(image instanceof File)) return c.json({ error: 'Missing image field' }, 400)
  // A failed camera encoder can still supply a named, zero-byte File.
  // Reject it before a retry can replace the JPEG or depth of a good frame.
  if (image.size === 0) return c.json({ error: 'Empty image field' }, 400)
  if (typeof metaRaw !== 'string') return c.json({ error: 'Missing meta field' }, 400)

  let meta: Record<string, unknown>
  try {
    meta = JSON.parse(metaRaw) as Record<string, unknown>
  } catch {
    return c.json({ error: 'meta is not valid JSON' }, 400)
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return c.json({ error: 'meta must be an object' }, 400)
  if ('frameTags' in meta) {
    const tags = frameDetections(meta['frameTags'])
    if (tags.length) meta['frameTags'] = tags
    else delete meta['frameTags']
  }
  const index = Number.isInteger(meta['index']) ? meta['index'] as number : -1
  if (index < 0 || index >= MAX_KEYFRAMES_PER_SESSION) {
    return c.json({ error: `index must be 0…${MAX_KEYFRAMES_PER_SESSION - 1}` }, 400)
  }

  try {
    const bytes = new Uint8Array(await image.arrayBuffer())
    const name = `kf-${String(index).padStart(5, '0')}.jpg`
    const caller = await requestOwner(c)
    delete meta['questSha256'] // Never trust a client-provided image identity.
    let depthOutcome: KeyframeDepthOutcome | undefined
    // The budget check, the frame write and the keyframes.jsonl line are one step, queued per session, so
    // overlapping POSTs for one index cannot both pass the budget or both append a line (wp-a-keyframes.ts).
    // The room was approved against a finished camera track. Serialize admission with
    // finalize so a late write cannot replace a pose after its tracking epoch was checked.
    const outcome = await withSessionRecordLock(c.req.param('id'), async () => {
      const session = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8'))
      if (session.owner !== undefined && !isOwnedBy(ownerFromRecord(session), caller)) return 'wrong-owner' as const
      if (session.roomPlaneCount > 0) return 'room-finalized' as const
      if (questEnrichment && session.questEnrichmentEligible === true) {
        if (session.sessionId === c.req.param('id')) meta['questSha256'] = questDigest(bytes)
      }
      return writeKeyframe(dir, {
        name,
        bytes,
        meta,
        maxBytes: KEYFRAME_SESSION_MAX_BYTES,
        fileName: KEYFRAME_FILE_RE,
        // The phone's grid (`depth` and `depthMeta`) or a measured PNG (`depth` and `meta.depth`).
        depth: { part: form.get('depth'), meta: form.get('depthMeta'), descriptor: meta['depth'] },
        onDepth: (result) => { depthOutcome = result },
      })
    })
    if (outcome === 'wrong-owner') return c.json({ error: 'Only the owner of this walk can upload frames.' }, 403)
    if (outcome === 'room-finalized') return c.json({ error: 'The camera track for this room is finalized.' }, 409)
    if (outcome === 'meta-too-large') {
      return c.json({ error: `keyframe meta exceeds ${KEYFRAME_META_MAX_BYTES} bytes`, maxBytes: KEYFRAME_META_MAX_BYTES }, 413)
    }
    if (outcome === 'log-full') {
      return c.json({
        error: `session frame data is full: keyframes.jsonl would exceed ${KEYFRAME_LOG_MAX_BYTES} bytes`,
        maxBytes: KEYFRAME_LOG_MAX_BYTES,
      }, 413)
    }
    if (outcome === 'over-budget') {
      return c.json({
        error: `session keyframes would exceed ${KEYFRAME_SESSION_MAX_BYTES} bytes`,
        maxBytes: KEYFRAME_SESSION_MAX_BYTES,
      }, 413)
    }
    return c.json({ ok: true, index, ...depthOutcome })
  } catch (err) {
    console.error('[session keyframe error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

// DELETE /sessions/:id — removes one session's camera frames. A phone that withdraws its consent to send frames
// deletes the ones it sent through this. Behind the same session guard as DELETE /scans/:filename. A job reading the
// frames is asked to stop, and the answer is 202 when the deletion has to wait for it (server/session_deletion.ts).
// With ?withScans=1 every scan made from the frames goes too, each as DELETE /scans/:filename deletes it: the phone's
// upload whose reply was lost was stored under a name the phone never learnt, and a headset's capture is registered as
// a scan when it is finalized (deleteSessionWithScans). Before deleting anything, check both the account that made each
// scan and the caller's editor role in its world. List retained scans in a 422 so clients never report a complete deletion.
// A scan of the walk that arrives after that is refused (410), and while one is arriving the answer is 202 (withdrawn_sessions.ts).
app.delete('/sessions/:id', async (c) => {
  const id = c.req.param('id')
  const deleteSession = () => deleteStreamedSession(SESSIONS_DIR, id, {
    removeCopies: removeSessionDataElsewhere,
    jobs: sessionDeletionJobs(),
  })
  // Read once: the scans below go one after another, each waiting a few seconds for a job on it, which a Portal token of
  // an hour can run out during. The caller's own scans are the caller's whatever the time.
  const caller = SESSION_GUARD_ON ? await requestOwner(c) : null
  // Not beside a finalize of the same session, which may be registering its capture as a scan (session_deletion.ts).
  const reply = await withSessionRecordLock(id, async () => {
    if (await madeByAnotherAccount(c, () => sessionRecordOf(id), caller)) return null
    if (c.req.query('withScans') !== '1') return deleteSession()
    let sessions: Promise<SessionIndex> | undefined
    const index = () => sessions ??= loadSessionIndex(SESSIONS_DIR, { forOwnership: true })
    // Before the scans are listed, so that one still on its way is listed or refused, never missed.
    const withdrawal = withdrawnSessions.mark(caller?.sub ?? null, id)
    const reply = await deleteSessionWithScans(id, {
      scansDir: SCANS_DIR,
      sessionsDir: SESSIONS_DIR,
      deleteSession,
      arriving: () => withdrawnSessions.isArriving(id),
      refusal: async (filename) => {
        const denied = await scanWorldsDenial(c, [filename])
        if (denied) {
          const error = (await denied.json() as Record<string, unknown>)['error']
          return { status: denied.status === 401 ? 401 : 403, error: typeof error === 'string' ? error : 'editor capability required' }
        }
        // Check ownership before the session record can disappear. An editor link never transfers ownership.
        if (await madeByAnotherAccount(c, () => scanOwnershipRecord(filename, index), caller)) {
          return { status: 403, reason: 'scan-owner', error: 'Only the owner of this scan can delete it.' }
        }
        return null
      },
      deleteScan: async (filename) => {
        const scan = await deleteScanAndReplaced(filename)
        if (scan.status === 200) broadcast({ type: EVENT.SCAN_DELETED, filename })
        return scan
      },
    })
    // A 409 deleted nothing: the session of an upload goes with its scan.
    if (reply.status === 409) withdrawal.undo()
    else await withdrawal.keep()
    return reply
  })
  if (!reply) return c.json({ error: 'Only the owner of this walk can delete it.' }, 403)
  // When no frames were found, a 404, and the 200 ?withScans=1 gives for the scans alone (one that counts no bytes of
  // frames), would still tell the app that they are deleted: said only where "Session not found" may be. So is the 422
  // that says they are gone.
  const noFramesFound = reply.status === 404 || (reply.status === 200 && !('bytes' in reply.body)) ||
    (reply.status === 422 && reply.body['frames'] === 'gone')
  return noFramesFound ? sessionUnread(c, id, undefined, reply) : c.json(reply.body, reply.status)
})


/**
 * The worlds whose file holds a token, for a check that has to find which of them a token opens (keyframeDenial). Each
 * file's tokens are kept with the file's stat and read again only once it changed, so a token no world holds is refused
 * without reading a world file (server/world/world_token_index.ts).
 */
const worldTokenIndex = createWorldTokenIndex({ worldsDir: WORLDS_DIR })

/**
 * Whether the scan whose sidecar is `sidecar` is filed under the Place of `world` (for a world that is no Place's, under
 * none). A world's file can still list a scan since filed under another Place: the default world keeps every scan it
 * lists (`belongsToWorldProject` given the listing). A Place's world keeps one until its next read hands it over. The
 * rule the agent's reads keep (server/agent_mcp/place_source.ts), so such a row opens none of the scan's files or photos.
 */
function filedUnderWorldPlace(world: WorldProject, sidecar: Record<string, unknown> | null): boolean {
  return belongsToWorldProject(world.projectId ?? null, scanProjectId(sidecar ?? {}))
}

/**
 * filedUnderWorldPlace for the scan `filename` (a plain file name), by its own sidecar. A sidecar that is there but cannot
 * be read or is not an object says nothing of where the scan is filed (ownershipRecord), so the scan is filed nowhere, as
 * the world export refuses it (exportSourceRevision): read as no Place's, it would open a scan filed into a Place to the
 * default world's link. Only a scan with no sidecar at all is one no Place has taken.
 */
async function scanFiledUnderWorldPlace(world: WorldProject, filename: string): Promise<boolean> {
  try {
    return filedUnderWorldPlace(world, await ownershipRecord(scanMetaPath(filename)))
  } catch (error) {
    if (error instanceof OwnershipUnavailable) return false
    throw error
  }
}

/** scanFiledUnderWorldPlace for one of the world's rows. A row whose file name holds a path is filed nowhere. */
async function rowFiledUnderWorldPlace(world: WorldProject, row: ScanManifest): Promise<boolean> {
  const name = typeof row?.filename === 'string' ? safeScanName(row.filename) : null
  return name !== null && await scanFiledUnderWorldPlace(world, name)
}

/**
 * Whether a request reads a scan's photos with a world's token rather than a session: the session guard is on and the
 * request holds no Companion session, which keyframeDenial asks first. Such a caller opens a scan's photos only through
 * the world the scan is filed under, so the world routes that name them (the frames, the inventory and the summary) answer
 * it for those scans alone. The default world keeps listing a scan since filed into a Place: that Place's link opens it.
 */
async function readsPhotosByWorldToken(c: Context): Promise<boolean> {
  return SESSION_GUARD_ON && !(await scanSessionFor(c, scanAuthCfg))
}

/** `world` with only the rows a caller that reads photos by a world's token may read the scan data of (readsPhotosByWorldToken). */
async function worldForPhotoReader(c: Context, world: WorldProject): Promise<WorldProject> {
  if (!(await readsPhotosByWorldToken(c))) return world
  const filed = await Promise.all(world.scans.map((row) => rowFiledUnderWorldPlace(world, row)))
  return { ...world, scans: world.scans.filter((_, index) => filed[index]) }
}

/**
 * Who may see a session's keyframes (wave 25, ticket 0009). On an open install, anyone, as every world read there.
 * Otherwise a Companion session (the session guard's rule for every /sessions route), or a viewer token, or better, of a
 * Place that lists a scan of this session filed under that Place: the photos `GET /worlds/:slug/frames` and `/inventory`
 * name are readable with the token those routes took. A token of another Place is a 403. An agent's key, scoped or legacy,
 * opens no world route (activeMemberForToken), so it is no credential here and gets the guard's 401. A token no Place knows
 * gets that 401 without reading a world file. The guard lets the request through to here (isKeyframeFetch) so that this check,
 * not the guard's, decides.
 */
async function keyframeDenial(c: Context, sessionId: string): Promise<Response | null> {
  // Keyframes are behind a credential where the session guard is (SESSION_GUARD_ON). With WORLD_STRICT_AUTH=1 alone the
  // session and scan routes stay open (README.md, "Strict world authorisation"), and so do these: a scan's GLB is as open
  // as its photos.
  if (!SESSION_GUARD_ON) return null
  if (await scanSessionFor(c, scanAuthCfg)) return null
  const tokens = worldRequestTokens(c.req.query('token'), c.req.header('authorization'))
  let known = false
  for (const world of await worldTokenIndex.worldsHolding(tokens)) {
    // Member tokens only: a session was checked above. An agent's key is none (activeMemberForToken), so it is the 401.
    const caller = await worldCallerFor(world, tokens, async () => false)
    if (!caller.member) continue
    known = true
    if (worldRoleDenial(caller, 'viewer', { strict: true })) continue
    if (await listsScanOfWalk(world, sessionId)) return null
  }
  return known
    ? c.json({ error: 'This key does not open a Place this photo belongs to.' }, 403)
    : c.json({ error: 'Sign in with your Companion Account, or open this photo from its Place with the Place\'s link.' }, 401)
}

/**
 * Whether `world`, as its file holds it, lists a scan of walk `sessionId` whose photos its token opens: a row that names
 * the walk, of a scan whose own sidecar files it under the world's Place (filedUnderWorldPlace) and does not record another
 * account than the walk's (scan_owner.ts isAnotherAccountsWalk). Each row's sidecar is read once, for both. One that is
 * there but cannot be read throws (ownershipRecord), so the answer is 503, not a photo. Read from the file, which a
 * world's next read brings up to date (refreshWorldScans, readScanMeta): until then a row written before uploads and
 * finalize were checked may still name another account's walk for a scan.
 */
async function listsScanOfWalk(world: WorldProject, sessionId: string): Promise<boolean> {
  const rows = world.scans.filter((scan) => scan?.sessionId === sessionId)
  if (rows.length === 0) return false
  const walk = await sessionRecordOf(sessionId)
  for (const row of rows) {
    const name = typeof row.filename === 'string' ? safeScanName(row.filename) : null
    if (!name) continue
    const sidecar = await ownershipRecord(scanMetaPath(name))
    if (filedUnderWorldPlace(world, sidecar) && !isAnotherAccountsWalk(sidecar, walk)) return true
  }
  return false
}

app.get('/sessions/:id/keyframes/:file', async (c) => {
  const dir = sessionDir(c.req.param('id'))
  const file = c.req.param('file')
  // A frame, or the measured depth map that came with it (server/keyframe_sensor_depth.ts). The phone's grid is not served.
  const isDepth = SENSOR_DEPTH_FILE_RE.test(file)
  if (!dir || !(isDepth || KEYFRAME_FILE_RE.test(file))) return c.json({ error: 'Invalid keyframe path' }, 400)
  // A depth map passed the session guard already; a photo skipped it and is checked here.
  if (!isDepth) {
    const denied = await keyframeDenial(c, c.req.param('id'))
    if (denied) return denied
  }
  try {
    const data = await readBytes(`${dir}/${file}`)
    return new Response(data, {
      headers: {
        'Content-Type': isDepth ? 'image/png' : 'image/jpeg',
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch {
    return c.json({ error: 'Keyframe not found' }, 404)
  }
})

const LINGBOT_MAP_ARTIFACTS: Record<string, string> = {
  'lingbot-map.point-cloud.ply': 'application/octet-stream',
  'lingbot-map.poses.json': 'application/json',
  'lingbot-map.manifest.json': 'application/json',
}

/**
 * What colmap-poses writes into a session that a reader asks for (server/colmap/colmap_poses.ts): the run's manifest,
 * which the editor's reconstruction-quality line reads (src/viewer/reconstruction-quality.ts), and the solved poses a
 * colmap-poses job's artifact names. The seed cloud is not served: the scan's GLB holds it. Unserved until wave 14,
 * so the editor read "not run" for a solve that had run (F-22).
 */
const COLMAP_SESSION_ARTIFACTS: Record<string, string> = {
  'colmap-poses.manifest.json': 'application/json',
  'colmap.poses.json': 'application/json',
  // What a pose-refine job writes (server/colmap/pose_refine.ts): the run's verdict, and the refined poses it accepted.
  [POSE_REFINE_MANIFEST_FILE]: 'application/json',
  [POSE_REFINE_POSES_FILE]: 'application/json',
}

/** The files a session serves beside its keyframes, clip and pose track, by name. */
const SESSION_ARTIFACTS: Record<string, string> = {
  ...LINGBOT_MAP_ARTIFACTS, ...COLMAP_SESSION_ARTIFACTS, [GROUNDED_MASKS]: 'application/json',
  [WILDLIFE_MASKS]: 'application/json',
}

/**
 * A JSON artifact as it is served: the file's own bytes, or, when a runner wrote a server path into it, the same JSON
 * with each path cut to its file name (server/wp-a-log.ts). A manifest records where its run read and wrote; a reader
 * needs the names at most. A file that is not JSON is served as it is.
 */
function servedJsonArtifact(data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(data))
  } catch {
    return data
  }
  const cut = jsonWithoutServerPaths(parsed)
  return cut.changed ? JSON.stringify(cut.value, null, 2) : data
}

/** A scan sidecar's body as it is served: a JSON file with its server paths cut, a text file likewise, anything else as it is. */
function servedArtifactBody(mime: string, data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | string {
  if (mime === 'application/json') return servedJsonArtifact(data)
  if (mime.startsWith('text/plain')) return withoutServerPaths(new TextDecoder().decode(data))
  return data
}

// GET /sessions/:id/clip/:file — the durable person clip.
//
// The only ranged route in this codebase. A clip is orders of magnitude larger
// than the JPEG keyframes this directory layout was sized for, so it is served
// with a seeking read rather than buffered whole like every other artifact —
// both so the editor can scrub it and so a few concurrent requests cannot
// exhaust the box.
//
// Contract for a ranged response: one 206 carries at most 8 MiB (MAX_RANGE_BYTES,
// server/http_range.ts). A request for more, such as `bytes=0-` on a long clip,
// gets the first 8 MiB, and Content-Range states the bytes sent. A client must
// follow Content-Range to fetch the rest. A request with no Range, or one that
// is ignored, gets the whole clip in a 200, read from disk as it is sent (fileBody,
// server/http_range.ts). The person-4D downloader is the
// 4d-capture service (subsystems/4d-capture/), which runs off-box and fetches
// with `Authorization: Bearer <FDANYONE_TOKEN>`; with the session guard on, that
// token opens this route and the pose track and nothing else (portal_auth.ts
// isPersonClipFetch).
const CLIP_FILE_MIME: Record<string, string> = {
  'clip.mp4': 'video/mp4',
  'clip.webm': 'video/webm',
}

// GET /scans/:base.4d/:frame — one timestep of a 4D person sequence.
// GET /scans/:base.interactive/:file — one interactive asset's GLB or delivery
// report (`<jobId>.glb`, `<jobId>.delivery.json`; server/physag3d/physag3d.ts).
// GET /scans/:base.crops/:objectId.jpg — one detection's photo crop, which the
// upload stored beside its scan (server/scan_crops.ts).
//
// The only artifact route with a path segment beyond the flat SCANS_DIR. A
// sequence is hundreds of files, and the flat suffix-allowlist route this repo
// otherwise uses would need a per-frame regex; a directory also keeps
// `GET /scans`'s sweep from walking them, and keeps an asset's GLB from being
// listed as a scan. Same traversal guard as every other artifact route, applied
// to both segments. One route for all three folders because a second one
// registered after this would never run: this one answers 404 for any other base.
app.get('/scans/:base/:frame', (c) => servedScanFolderFile(c, c.req.param('base'), c.req.param('frame')))

/** One file of a folder under the scans folder, as the route above serves it; the Place serves a 4D sequence's frames by it too. */
async function servedScanFolderFile(c: Context, base: string, frame: string): Promise<Response> {
  const sequence = base.endsWith('.4d')
  const crop = base.endsWith(CROPS_DIR_SUFFIX)
  if (!sequence && !crop && !base.endsWith(INTERACTIVE_ASSET_DIR_SUFFIX)) return c.json({ error: 'Not found' }, 404)
  for (const part of [base, frame]) {
    if (part.includes('/') || part.includes('\\') || part.startsWith('.') || part.includes('..')) {
      return c.json({ error: 'Invalid path' }, 400)
    }
  }
  // Allowlist the frame shape rather than sanitising it — the writer is the
  // subsystem and the names are fully determined. An asset folder serves the
  // two files a job lands and nothing else, so its case folder is never served.
  const contentType = sequence ? 'application/octet-stream' : crop ? 'image/jpeg' : interactiveAssetFileMime(frame)
  if (sequence && !/^frame-\d{5}\.(sog|ply)$/.test(frame)) return c.json({ error: 'Invalid frame path' }, 400)
  if (crop && !isCropFileName(frame)) return c.json({ error: 'Invalid crop path' }, 400)
  if (!contentType) return c.json({ error: 'Invalid asset path' }, 400)

  // Sent as it is read: an asset's GLB runs to the scan upload cap, and a Place's view link reaches a sequence's frames.
  const file = await fileBody(`${SCANS_DIR}/${base}/${frame}`)
  if (!file) return c.json({ error: 'Not found' }, 404)
  return new Response(file.stream(), {
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(file.stat.size),
      // A sequence frame is immutable once written: a rebuild lands under a
      // new job rather than editing in place. An asset's files are named by
      // their job, and a job lands them once.
      'Cache-Control': 'private, max-age=3600',
    },
  })
}

app.get('/sessions/:id/pose-track.json', async (c) => {
  const dir = sessionDir(c.req.param('id'))
  if (!dir) return c.json({ error: 'Invalid session id' }, 400)
  try {
    const bytes = await readBytes(`${dir}/pose-track.json`)
    return new Response(bytes, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=300' },
    })
  } catch {
    return c.json({ error: 'Not found' }, 404)
  }
})

app.get('/sessions/:id/clip/:file', async (c) => {
  const dir = sessionDir(c.req.param('id'))
  if (!dir) return c.json({ error: 'Invalid session id' }, 400)
  // An allowlist, not a sanitiser — clip filenames are server-chosen, so only
  // the two names the ingest route can write resolve at all.
  const file = c.req.param('file')
  const mime = CLIP_FILE_MIME[file]
  if (!mime) return c.json({ error: 'Invalid clip path' }, 400)

  const path = `${dir}/${file}`
  const clip = await fileBody(path)
  if (!clip) return c.json({ error: 'Not found' }, 404)

  return await rangedResponse({
    rangeHeader: c.req.header('range'),
    size: clip.stat.size,
    contentType: mime,
    cacheControl: 'private, max-age=300',
    readRange: (start, length) => readFileRange(path, start, length),
    streamAll: clip.stream,
  })
})

app.get('/sessions/:id/:artifact{(?:(?:grounded|megadetector)-sam2\\.json|lingbot-map\\..+|colmap-poses\\.manifest\\.json|colmap\\.poses\\.json|pose-refine\\.manifest\\.json|pose-refine\\.poses\\.json)}', async (c) => {
  const dir = sessionDir(c.req.param('id'))
  const artifact = c.req.param('artifact')
  const mime = dir ? SESSION_ARTIFACTS[artifact] : undefined
  if (!mime) return c.json({ error: 'Invalid artifact path' }, 400)
  // A cloud the server's quality verdict calls degenerate is refused, not served as a result. The verdict
  // is in the manifest the server wrote beside the cloud. A cloud with no verdict is served as before.
  if (artifact === 'lingbot-map.point-cloud.ply') {
    let manifest: unknown = null
    try {
      manifest = JSON.parse(await fs.readFile(`${dir}/lingbot-map.manifest.json`, 'utf8'))
    } catch { /* no manifest, so there is no verdict to act on */ }
    const refusal = degenerateCloudRefusal(manifest)
    if (refusal) return c.json(refusal, 409)
    // Sent as it is read, as the clip is. A cloud holds up to a point for each pixel of each frame the model saw. A copy
    // held per request let a few requests fill the memory.
    const cloud = await fileBody(`${dir}/${artifact}`)
    if (!cloud) return c.json({ error: 'Artifact not found' }, 404)
    return new Response(cloud.stream(), {
      headers: { 'Content-Type': mime, 'Content-Length': String(cloud.stat.size), 'Cache-Control': 'private, max-age=300' },
    })
  }
  try {
    let data = await readBytes(`${dir}/${artifact}`)
    // The viewer's panel shows only the manifest's error, so a degenerate run's fix is served inside it (the file is not changed).
    if (artifact === 'lingbot-map.manifest.json') {
      data = new TextEncoder().encode(lingBotManifestForViewer(new TextDecoder().decode(data)))
    }
    // The worker writes only basenames and mask data. A path scrubber can corrupt a base64 PNG.
    if (artifact === GROUNDED_MASKS || artifact === WILDLIFE_MASKS) {
      return new Response(data, { headers: { 'Content-Type': mime, 'Cache-Control': 'private, no-store' } })
    }
    const body = mime === 'application/json' ? servedJsonArtifact(data) : data
    return new Response(body, {
      headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=300' },
    })
  } catch (error) {
    return missingArtifact(error, c.req.query('optional'), artifact, `${dir}/session.json`, 'Artifact not found')
  }
})

/**
 * The fewest keyframes a walk registered as a scan needs before its camera solve is queued. Adopted, not measured
 * (ADR 0005 rule 5): twice the frames a station-dome spot needs, and as many as a pose refinement does. A headset takes a
 * frame for every 0.30 m or 20 degrees, so eight is a couple of metres of walking.
 */
const MIN_WALK_KEYFRAMES = 8

/**
 * Queues the camera solve for a walk `finalize` has just registered as a scan, as `finalizeStationCapture` does for a
 * tripod's: a walk exports no model, and `colmap-poses` writes its first one. A `finalize` sent again queues nothing more
 * for the same frames. A walk under `MIN_WALK_KEYFRAMES` is not solved: the job is recorded as skipped, with the reason,
 * and the scan asks for a rescan. Call inside the world's write; returns the job it added, or null.
 */
function queueWalkSolve(
  world: WorldProject,
  scan: ScanManifest,
  walk: { source: string; sessionId: string; autoTrain?: true; frameCount: number; projectId: string | null; areaId: string | null },
): WorldJob | null {
  const solved = world.jobs.some((job) => job.type === 'colmap-poses' && job.scanId === scan.scanId &&
    job.status !== 'failed' && job.payload?.['frameCount'] === walk.frameCount)
  if (solved) return null
  const { job, created } = findOrCreateWorldJob(world, 'colmap-poses', scan.scanId, walk)
  if (created && walk.frameCount < MIN_WALK_KEYFRAMES) {
    const remediation = 'Walk the room again, further and more slowly.'
    const reason = `only ${walk.frameCount} camera frame(s), and a reconstruction needs at least ${MIN_WALK_KEYFRAMES}. ${remediation}`
    job.status = 'completed'
    job.progress = 1
    job.result = `COLMAP skipped: ${reason}`
    job.artifacts = [{ type: 'colmap-poses-skip', label: 'COLMAP run skipped', metadata: { sessionId: walk.sessionId, skippedReason: reason, remediation } }]
    stampJobOutcome(job)
    scan.status = 'needs-rescan'
  }
  return created ? job : null
}

function automaticMasksEnabled(): boolean {
  return SESSION_GUARD_ON && process.env.SCAN_MASK_AUTO === '1' &&
    poolMasks(WORLD_STRICT_AUTH, 'room-crosscheck', {})
}

/**
 * Both a registered walk and a phone GLB now have a durable session backlink.
 * The session lock serializes retries. The world lock protects the existing
 * job lookup and insertion. Never start inference in either critical section.
 */
async function queueSavedMasks(
  sessionId: string, dir: string, filename: string, record: Record<string, unknown>, owner: ScanOwner,
): Promise<void> {
  const sidecar = await readScanSidecar(filename)
  if (!isOwnedBy(ownerFromRecord(sidecar), owner) || !(await sessionKeyframes(dir, 1)).length) return
  const place = await worldOfStoredScan(filename)
  if (place.projectId) await loadProjectWorld(place.projectId)
  const { world, value } = await updateWorld(place.slug, world => {
    if (scanIsBeingDeleted(filename) || sessionIsBeingDeleted(sessionId)) return null
    const scan = world.scans.find(row => row.filename === filename && row.sessionId === sessionId)
    if (!scan) return null
    // A manual mask request with its own prompt owns the same latest-result file.
    // Leave it alone. A save retry must never restart even a finished or cancelled job.
    if (world.jobs.some(job => job.type === 'grounded-sam2' && job.scanId === scan.scanId &&
      job.payload?.engine !== 'megadetector-sam2')) return null
    return createWorldJob(world, 'grounded-sam2', scan.scanId, {
      source: MASK_SAVE_SOURCE, engine: 'room-crosscheck', maxFrames: 16,
    })
  })
  if (!value) return
  try {
    // Pin the queued job to this exact session even if the file is relinked before dispatch.
    await writeJsonAtomic(dir + '/session.json', { ...record, maskJobId: value.jobId })
    record.maskJobId = value.jobId
  } finally {
    // If the receipt failed the runner will refuse the unbound job, leaving the scan usable.
    await completeJobSoon(world.shareSlug, value.jobId)
  }
}

app.post('/sessions/:id/finalize', async (c) => {
  const id = c.req.param('id')
  const dir = sessionDir(id)
  if (!dir) return c.json({ error: 'Invalid session id' }, 400)
  // Read before the lock below is taken, so that a body slow to arrive holds no withdrawal up.
  const body = await jsonBody(c) as {
    glbFilename?: string
    /** The scan the stream last exported before this session opened: this session holds the frames taken after it. */
    followsGlbFilename?: string
    registerScan?: boolean
    room?: unknown
    scanName?: string
    projectId?: string
    areaId?: string
    source?: string
    pointCount?: number
    detectionCount?: number
    poseCount?: number
    qualitySummary?: ScanQualitySummary
  }

  // Not beside a deletion of the same session (session_deletion.ts): a withdrawal sent meanwhile waits for what is written
  // and registered here, and after one that came first there is no record to read.
  return await withSessionRecordLock(id, async () => {
    let record: Record<string, unknown>
    try {
      record = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')) as Record<string, unknown>
    } catch (error) {
      return sessionUnread(c, id, error)
    }

    // Counted through the session's keyframe queue (wp-a-keyframes.ts), so a keyframe write still in
    // progress is counted only once its line is complete. No keyframes uploaded counts 0.
    const source = body.source === 'quest-passthrough' || record['source'] === 'quest-passthrough'
      ? 'quest-passthrough' : 'session-stream'
    const quest = source === 'quest-passthrough'
    const wantsRoom = body.room !== undefined
    const owner = ownerFromRecord(record)
    const eligible = questEnrichment && record['questEnrichmentEligible'] === true && record['sessionId'] === id
    const caller = await requestOwner(c)
    if (record['owner'] !== undefined && !isOwnedBy(owner, caller)) {
      return c.json({ error: 'Only the owner of this walk can finalize it.' }, 403)
    }
    const snapshot = quest ? await questFrameSnapshot(dir, MAX_KEYFRAMES_PER_SESSION, wantsRoom) : null
    const keyframeCount = quest ? snapshot?.keyframeCount ?? (await storedKeyframeIndices(dir)).length : await countKeyframeLines(dir)
    const frameTags = quest ? snapshot?.frameTags ?? savedFrameTags(record['frameTags'], MAX_KEYFRAMES_PER_SESSION) : undefined
    if (frameTags?.length) record['frameTags'] = frameTags
    else if (quest) delete record['frameTags']

    let glbFilename = body.glbFilename ? safeScanName(body.glbFilename) : null
    // Not `glbFilename`: that names the scan made from this session and resolves a scan through `byGlb`. This only lets deleting
    // the scan take the trailing frames of its walk with it (server/session_deletion.ts).
    let followsGlbFilename = typeof body.followsGlbFilename === 'string' ? safeScanName(body.followsGlbFilename) : null
    const namesScan = Boolean(glbFilename || followsGlbFilename)
    // Either name makes this walk one of the scan's. The scan's deletion takes its frames. Its frames make the scan's
    // layers. Only the account that made the scan names it, as only the walk's owner names the walk in an upload. A name
    // of another account's scan is left out and the walk is finalized all the same. A refusal would not do: the phone
    // keeps a finalize refused with 403 and sends it again after every sign-in, so the walk would never be finalized.
    const anotherAccounts = (named: string | null) => named !== null &&
      madeByAnotherAccount(c, () => scanOwnershipRecord(named), caller)
    const named = [glbFilename, followsGlbFilename]
    if (await anotherAccounts(glbFilename)) glbFilename = null
    if (await anotherAccounts(followsGlbFilename)) followsGlbFilename = null
    if (named[0] !== glbFilename || named[1] !== followsGlbFilename) {
      console.warn(`[session] ${id} named a scan another account made: finalized without that name`)
    }
    const wantsSessionScan = body.registerScan === true && !namesScan && keyframeCount > 0
    const scanName = typeof body.scanName === 'string' && body.scanName.trim().length > 0 ? body.scanName.trim().slice(0, 120) : undefined
    let projectId = typeof body.projectId === 'string' && body.projectId.trim().length > 0 ? body.projectId.trim() : null
    let areaId = typeof body.areaId === 'string' && body.areaId.trim().length > 0 ? body.areaId.trim() : null
    const placeOf = async (named: string | null) => named ? (await loadProjects()).find(project => project.projectId === named) : undefined
    // A headset sends the Place its walk started in, and keeps its photos and sends the same request until the answer is 200.
    // That Place can have been deleted or merged away since: the walk is then saved without one. Refused, it could never be saved.
    if (wantsSessionScan && quest && !await placeOf(projectId)) projectId = null
    // A device can retry its original unassigned finalize after the wearer filed this walk in a Place.
    // Reuse the exact registration under the same session lock. Never recreate a copy in the default world.
    if (wantsSessionScan && quest && record['registeredScanId'] === scanIdFor(`${id}.glb`) &&
        typeof record['projectId'] === 'string' && record['projectId'] !== DEFAULT_PROJECT.projectId) {
      const meta = await readScanSidecar(`${id}.glb`)
      // The sidecar says where the scan is filed now. A merge or a move changes it and leaves this record as it was.
      if (meta?.['sessionId'] !== id || (projectId && projectId !== DEFAULT_PROJECT.projectId &&
          projectId !== record['projectId'] && projectId !== meta['projectId'])) {
        return c.json({ error: 'This walk already belongs to another Place.' }, 409)
      }
      projectId = asString(meta['projectId'])
      areaId = asString(meta['areaId'])
    }
    if (wantsSessionScan) {
      const selectedProject = await placeOf(projectId)
      if (projectId && !selectedProject) return c.json({ error: 'Selected Place was not found' }, 404)
      if (areaId && !selectedProject?.areas?.some(area => area.areaId === areaId)) {
        if (!quest) return c.json({ error: 'Selected Area was not found in this Place' }, 404)
        areaId = null // removed since the walk started, as above
      }
    }
    const sessionId = String(record['sessionId'])
    let registeredWorld: WorldProject | null = null
    let registeredScan: ScanManifest | null = null
    let walkSolve: WorldJob | null = null
    let planJob: WorldJob | null = null
    let roomPlaneStatus: RoomStatus = 'no-scan'
    let roomPlaneCount = 0
    // A valid floor can survive a rejected mark. Only confirm the mark after the sidecar write or identical replay.
    const sentSyncPoint = quest && body.room !== null && typeof body.room === 'object' && Object.hasOwn(body.room, 'syncAnchor')
    let savedSyncPoint = false
    const { mesh: rawMesh, boxes: rawBoxes } = (body.room ?? {}) as { mesh?: unknown; boxes?: unknown }
    let roomBoxCount = 0
    let roomMeshStatus: RoomStatus | undefined
    if (wantsSessionScan) {
      const targetSlug = projectId ? projectWorldSlug(projectId) : 'default'
      if (projectId) await loadProjectWorld(projectId)
      let sidecar: Promise<void> | undefined
      const room = quest && wantsRoom ? questRoom(body.room, snapshot?.cameras) : null
      const updated = await updateWorld(targetSlug, async (world) => {
        const scan = registerSessionScan(world, sessionId, scanName, keyframeCount, source, projectId, areaId, {}, (write) => {
          sidecar = write
        }, frameTags, ownerFromRecord(record))
        // Keep the world and session locked through both sidecar writes. Registration
        // persists tags first. A room retry can never replace another scene or its edits.
        await sidecar
        let plan: WorldJob | null = null
        if (typeof room === 'string') roomPlaneStatus = room
        else if (room) {
          roomPlaneStatus = 'conflict'
          const previous = await readScanSidecar(scan.filename)
          if (scan.filename === `${sessionId}.glb` && previous?.sessionId === sessionId &&
              previous.source === 'quest-passthrough' && !scanIsBeingDeleted(scan.filename) &&
              (previous.sceneGraph === undefined || JSON.stringify(previous.sceneGraph) === JSON.stringify(room))) {
            const mesh = rawMesh === undefined ? undefined : questRoomMesh(rawMesh, room.epoch)
            let attach = false
            if (typeof mesh === 'string') roomMeshStatus = mesh
            else if (mesh) {
              attach = previous.roomMesh === undefined
              roomMeshStatus = attach || JSON.stringify(previous.roomMesh) === JSON.stringify(mesh) ? 'saved' : 'conflict'
            }
            const boxes = questBoxUpdate(rawBoxes, room.epoch, previous)
            if (previous.sceneGraph === undefined || attach || boxes?.patch) {
              await writeJsonAtomic(scanMetaPath(scan.filename), {
                ...previous, sceneGraph: room, ...(attach ? { roomMesh: mesh } : {}), ...boxes?.patch,
              })
              if (boxes?.patch) scan.detectionCount = boxes.patch.detectionCount
            }
            roomBoxCount = boxes?.count ?? 0
            savedSyncPoint = room.syncAnchor !== undefined
            roomPlaneCount = room.planes.length
            roomPlaneStatus = 'saved'
            // The plan is in metres already. It must also run for a short or unsolved walk.
            if (FLOORPLAN_AUTO && (boxes?.patch || !world.jobs.some(j => j.type === 'floor-plan' && j.scanId === scan.scanId &&
                j.payload?.source === 'quest-room' && j.status === 'completed'))) {
              const queued = findOrCreateWorldJob(world, 'floor-plan', scan.scanId, { source: 'quest-room' })
              if (queued.created) plan = queued.job
            }
          }
        }
        const autoTrain = eligible && body.source === 'quest-passthrough' && scan.filename === `${id}.glb` &&
          process.env.SCAN_QUEST_SPLAT_AUTO === '1' && !record['finalizedAt']
        const solve = queueWalkSolve(world, scan, {
          source, sessionId, frameCount: keyframeCount, projectId, areaId, ...(autoTrain ? { autoTrain: true } : {}),
        })
        return { scan, solve, plan }
      })
      planJob = updated.value.plan
      registeredWorld = updated.world
      registeredScan = updated.value.scan
      walkSolve = updated.value.solve
      glbFilename = registeredScan.filename
    }

    record = {
      ...record,
      ...(roomPlaneCount ? { roomPlaneCount } : {}),
      ...(sentSyncPoint ? { syncPointStatus: savedSyncPoint ? 'saved' : 'rejected' } : {}),
      keyframeCount,
      finalizedAt: new Date().toISOString(),
      glbFilename,
      ...(followsGlbFilename ? { followsGlbFilename } : {}),
      ...(registeredScan ? {
        ...(areaId ? { areaId } : {}),
        source: record['source'] ?? source,
        registeredScanId: registeredScan.scanId,
        ...(projectId ? { projectId } : {}),
      } : {}),
      pointCount: body.pointCount ?? null,
      detectionCount: body.detectionCount ?? null,
      poseCount: body.poseCount ?? null,
      qualitySummary: body.qualitySummary ?? null,
    }
    await writeJsonAtomic(`${dir}/session.json`, record)
    if (glbFilename?.endsWith('.glb') && !record['followsGlbFilename'] && keyframeCount > 0 &&
        owner && sessionId === id && record['maskAutoEligible'] === true && !record['maskJobId'] &&
        automaticMasksEnabled()) {
      try {
        await queueSavedMasks(id, dir, glbFilename, record, owner)
      } catch (error) {
        console.warn('[masks] Could not queue masks for the saved scan:', errorMessage(error))
      }
    }
    if (eligible && registeredScan?.filename === `${id}.glb` && record['source'] === 'quest-passthrough' &&
        body.source === 'quest-passthrough' && (owner || !SESSION_GUARD_ON)) {
      await questEnrichment.queue(dir, id, owner?.sub ?? null)
    }
    console.log(`[session] finalized ${sessionId} — ${keyframeCount} keyframes` +
      (glbFilename ? ` → ${glbFilename}` : ''))
    // Started only now, with the record written: the job reads the session.
    if (planJob) await completeJobSoon(registeredWorld!.shareSlug, planJob.jobId)
    if (walkSolve?.status === 'queued') await completeJobSoon(registeredWorld!.shareSlug, walkSolve.jobId)
    else if (walkSolve) broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: registeredWorld!.worldId, job: walkSolve }, scopeOfWorld(registeredWorld!))

    if (glbFilename?.endsWith('.glb') && !registeredScan) {
      try {
        await fs.stat(`${SCANS_DIR}/${glbFilename}`)
        // Skip when upload-scan's job already produced a manifest
        try {
          await fs.stat(`${SCANS_DIR}/${glbFilename.replace(/\.glb$/, '.manifest.json')}`)
        } catch {
          await enqueueOptimizeScanJob(glbFilename)
        }
        // The session's depth maps become the scan's lidar layer. Not awaited: a layer must never slow a finalize.
        void queueLidarLayerOnFinalize(glbFilename, dir)
        // A save from the middle of a walk holds a piece of it. The finished walk is the one to build.
        if (keyframeCount >= MIN_WALK_KEYFRAMES && !savedMidWalk(await readScanSidecar(glbFilename))) autoBuild?.saved(glbFilename)
      } catch { /* glb not uploaded yet — upload-scan enqueues on arrival */ }
    } else if (!namesScan && !registeredScan && keyframeCount >= MIN_WALK_KEYFRAMES) {
      // Closed by a phone that had not uploaded the scan yet, and so had no name for it. It may be here by now.
      void scansMadeFromSession(SCANS_DIR, SESSIONS_DIR, id).then(({ filenames }) => Promise.all(filenames.map(buildClosedWalk)))
        .catch((error: unknown) => console.warn(`[auto-build] could not look for the scan of a closed walk (${errorKind(error)})`))
    }
    // `record` is `Record<string, unknown>` (read back from session.json), but
    // `sessionId` is always the string minted by `POST /sessions` — narrowing
    // cast per src/shared/events.ts's EventPayload doc comment, not a type change.
    const broadcastScope = registeredWorld ? scopeOfWorld(registeredWorld) : undefined
    broadcast({ type: EVENT.SESSION_FINALIZED, sessionId, keyframeCount, glbFilename }, broadcastScope)
    return c.json(wantsRoom ? {
      ...record, roomPlaneCount, roomPlaneStatus,
      ...(roomBoxCount ? { roomBoxCount } : {}),
      ...(sentSyncPoint ? { syncPointStatus: savedSyncPoint ? 'saved' : 'rejected' } : {}),
      ...(rawMesh !== undefined ? { roomMeshStatus: roomMeshStatus ?? roomPlaneStatus } : {}),
    } : record)
  })
})

// ── Station-dome capture — "a gimbal on a tripod, swept from several spots" ──
//
// The frames arrive over POST /sessions + POST /sessions/:id/keyframes like any
// other capture; `station` rides along in the per-frame meta the keyframe route
// already writes through to keyframes.jsonl verbatim. These two routes are the
// only station-specific server surface: one to see coverage while the tripod is
// still in the room, one to turn the finished session into a scan.
// See server/capture/station_dome.ts for why station count is the number that
// decides whether a capture can reconstruct at all.

/**
 * Turn a finished station capture into a scan with a solve queued behind it.
 *
 * The one place that knows the shape of a station capture's finalization, so
 * that the two ways a capture can arrive — a gimbal client posting keyframes,
 * or the app's tripod flow posting photos through `/ingest-photos` — cannot
 * drift apart. They differ only in how the frames landed on disk; from
 * `session.json` onwards a station capture is a station capture (ADR 0001).
 *
 * COLMAP rather than lingbot-map because COLMAP is what the 36/36 measurement
 * was made with, and it is the stage that writes this scan's first real
 * geometry (`_runColmapPosesJob` builds the GLB from its seed cloud).
 */
async function finalizeStationCapture(opts: {
  sessionId: string
  sessionDir: string
  record: Record<string, unknown>
  assessment: StationAssessment
  scanName: string | null
  projectId: string | null
  areaId: string | null
  measurements: DistanceMeasurement[]
  /** How many of the photos sent the blur filter left out, for an upload. */
  droppedBlurry?: number
}): Promise<{ scanId: string; jobId: string; slug: string; frameCount: number; stationCount: number; framesPerStation: number[] }> {
  const { assessment } = opts
  const frameCount = assessment.coverage.frameCount
  const stationCount = assessment.coverage.stations.length
  const framesPerStation = assessment.coverage.stations.map(s => s.frameCount)

  // Written before the job is queued, on purpose: `source` is what tells the
  // job preflight this is a station capture, and the pump can pick the job up
  // as soon as it exists. Whole or not at all: a record read half written names no owner (madeByAnotherAccount).
  await writeJsonAtomic(`${opts.sessionDir}/session.json`, {
    ...opts.record,
    source: STATION_DOME_SOURCE,
    keyframeCount: frameCount,
    stationCount,
    framesPerStation,
    framesWithoutStation: assessment.coverage.framesWithoutStation,
    captureWarnings: assessment.warnings,
    finalizedAt: new Date().toISOString(),
  })
  // Separate write, through the module that owns the field's validation, so
  // there is exactly one writer of a measurement anywhere on the server.
  if (opts.measurements.length > 0) await writeKnownDistances(opts.sessionDir, opts.measurements)

  const targetSlug = opts.projectId ? projectWorldSlug(opts.projectId) : 'default'
  if (opts.projectId) await loadProjectWorld(opts.projectId)
  const { world, value: { scan, job } } = await updateWorld(targetSlug, (world) => {
    const scan = registerSessionScan(
      world,
      opts.sessionId,
      opts.scanName ?? undefined,
      frameCount,
      'station-dome',
      opts.projectId,
      opts.areaId,
      { ...(opts.measurements.length > 0 ? { measured: true } : {}), droppedBlurry: opts.droppedBlurry ?? 0 },
    )
    const job = createWorldJob(world, 'colmap-poses', scan.scanId, {
      source: STATION_DOME_SOURCE,
      projectId: opts.projectId,
      areaId: opts.areaId,
      sessionId: opts.sessionId,
      frameCount,
      stationCount,
      // Read back by the solve's completion to decide whether an alignment can
      // follow it — see `_runColmapPosesJob`'s chain.
      knownDistanceCount: opts.measurements.length,
    })
    return { scan, job }
  })
  await completeJobSoon(world.shareSlug, job.jobId)

  console.log(
    `[station-capture] ${opts.sessionId} — ${frameCount} photo(s) from ${stationCount} spot(s) ` +
    `(${framesPerStation.join('/')})` +
    `${opts.measurements.length > 0 ? `, ${opts.measurements.length} measured distance(s)` : ''} → ${scan.scanId}`,
  )
  return { scanId: scan.scanId, jobId: job.jobId, slug: world.shareSlug, frameCount, stationCount, framesPerStation }
}

// GET /sessions/:id/station-coverage — what has been captured so far, and
// whether it can reconstruct. Safe to poll during a capture; it reads only what
// the keyframe route has already written.
app.get('/sessions/:id/station-coverage', async (c) => {
  const dir = await resolveSessionDirFor(c.req.param('id'))
  if (!dir) return sessionUnread(c, c.req.param('id'))
  return c.json(assessStationCoverage(await readStationCoverage(dir)))
})

// POST /sessions/:id/station-capture   { name?, projectId?, areaId? }
// Finishes a station-dome session: refuses a capture that cannot reconstruct,
// otherwise registers a session-backed scan in the selected Place and queues
// the COLMAP solve — the same session→scan→reconstruction shape /ingest-photos
// uses, with no downstream special-casing (ADR 0001).
//
// COLMAP rather than lingbot-map because COLMAP is what the 36/36 measurement
// was made with, and it is the stage that writes this scan's first real
// geometry (_runColmapPosesJob builds the GLB from its seed cloud).
app.post('/sessions/:id/station-capture', async (c) => {
  const sessionId = c.req.param('id')
  const dir = await resolveSessionDirFor(sessionId)
  if (!dir) return sessionUnread(c, sessionId)

  let record: Record<string, unknown>
  try {
    record = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')) as Record<string, unknown>
  } catch (error) {
    return sessionUnread(c, sessionId, error)
  }
  // Finishing a walk is its owner's, as finalize is.
  if (await madeByAnotherAccount(c, async () => record)) {
    return c.json({ error: 'Only the owner of this walk can finalize it.' }, 403)
  }

  const body = await jsonBody(c) as {
    name?: unknown
    projectId?: unknown
    areaId?: unknown
    knownDistances?: unknown
    measurements?: unknown
  }
  // The tape readings, if the operator took any while still in the room. They
  // are the only thing that can ever size this capture — it has no AR pose by
  // construction — so they ride in on the same request that finishes it.
  //
  // `knownDistances` is the name: it is what the field is called in the session
  // record, in `SplatAlignRunOptions`, and in the capture client that posts it.
  // Legacy shim (FN-110): `measurements` is accepted as the same thing because
  // that is what the reading is called out loud, and a caller that guesses it
  // should not get a capture that silently arrives unsized.
  const parsedMeasurements = parseDistanceMeasurements(body.knownDistances ?? body.measurements)
  if (!parsedMeasurements.ok) return c.json({ error: parsedMeasurements.error }, 400)
  const scanName = typeof body.name === 'string' && body.name.trim().length > 0 ? body.name.trim() : null
  const projectId = typeof body.projectId === 'string' && body.projectId.trim().length > 0 ? body.projectId.trim() : null
  const areaId = typeof body.areaId === 'string' && body.areaId.trim().length > 0 ? body.areaId.trim() : null
  const selectedProject = projectId ? (await loadProjects()).find(project => project.projectId === projectId) : null
  if (projectId && !selectedProject) return c.json({ error: 'Selected Place was not found' }, 404)
  if (areaId && !selectedProject?.areas?.some(area => area.areaId === areaId)) {
    return c.json({ error: 'Selected Area was not found in this Place' }, 404)
  }

  // The refusal that this whole path exists for. A one-station capture is
  // geometrically incapable of reconstruction (measured: 3 of 17 images
  // registered), so it is stopped here — while the operator is still standing
  // next to the tripod and moving it costs a minute — rather than twenty
  // minutes into a COLMAP run that was never going to converge. 422, not 400:
  // the request is well-formed, the capture is not usable.
  const assessment = assessStationCoverage(await readStationCoverage(dir))
  if (!assessment.ok) {
    console.warn(`[station-capture] refused ${sessionId}: ${assessment.verdict} — ${assessment.reason}`)
    return c.json({ error: assessment.reason, ...assessment }, 422)
  }

  const registered = await finalizeStationCapture({
    sessionId,
    sessionDir: dir,
    record,
    assessment,
    scanName,
    projectId,
    areaId,
    measurements: parsedMeasurements.measurements,
  })

  // The session really is finalized, so this reuses that event rather than
  // minting a third ingest event. glbFilename is null because no GLB exists
  // yet — the COLMAP job is what may write one.
  broadcast({ type: EVENT.SESSION_FINALIZED, sessionId, keyframeCount: registered.frameCount, glbFilename: null }, scopeOfSlug(registered.slug, projectId))
  return c.json({
    sessionId,
    scanId: registered.scanId,
    jobId: registered.jobId,
    frameCount: registered.frameCount,
    stationCount: registered.stationCount,
    framesPerStation: registered.framesPerStation,
    measurementCount: parsedMeasurements.measurements.length,
    warnings: assessment.warnings,
  }, 202)
})

// POST /sessions/:id/known-distances   { knownDistances: [{ from, to, metres }] }
// (`measurements` is the same field under its legacy name, FN-110.)
//
// Record what the operator measured with a tape. `from`/`to` name viewpoints —
// `station-0`, `station-1`, … for a tripod capture, matching the station
// numbers the frames carry.
//
// Its own route because measuring is not part of capturing: the reading is
// often taken after the tripod has been packed away, and a capture that was
// finished unmeasured must be sizeable later without being re-shot. Replaces
// the stored set rather than appending — re-posting is how a wrong reading is
// corrected, and an append would keep the wrong one in the fit forever.
app.post('/sessions/:id/known-distances', async (c) => {
  const sessionId = c.req.param('id')
  const dir = await resolveSessionDirFor(sessionId)
  if (!dir) return sessionUnread(c, sessionId)
  // The readings size the walk's model: its owner's to record, as its frames are.
  if (await madeByAnotherAccount(c, () => sessionRecordOf(sessionId))) {
    return c.json({ error: 'Only the owner of this walk can record its measurements.' }, 403)
  }

  const body = await jsonBody(c) as { knownDistances?: unknown; measurements?: unknown }
  const parsed = parseDistanceMeasurements(body.knownDistances ?? body.measurements)
  if (!parsed.ok) return c.json({ error: parsed.error }, 400)

  try {
    await writeKnownDistances(dir, parsed.measurements)
  } catch (error) {
    return sessionUnread(c, sessionId, error)
  }
  console.log(`[known-distances] ${sessionId} — ${parsed.measurements.length} measured distance(s)`)
  return c.json({ sessionId, measurements: parsed.measurements })
})

// GET /sessions/:id/known-distances — what has been measured against this capture.
app.get('/sessions/:id/known-distances', async (c) => {
  const dir = await resolveSessionDirFor(c.req.param('id'))
  if (!dir) return sessionUnread(c, c.req.param('id'))
  return c.json({ sessionId: c.req.param('id'), measurements: await readKnownDistances(dir) })
})

// At most INGEST_MAX_CONCURRENT uploads at once, video and photos together, and 503 with Retry-After past that
// (server/ingest_slots.ts). After the session guard, so an upload that may not be made never takes a slot.
const ingestSlots = createIngestSlots(INGEST_MAX_CONCURRENT)
app.use('/ingest-video', ingestSlotGuard(ingestSlots))
app.use('/ingest-photos', ingestSlotGuard(ingestSlots))

// The names in the scans folder's tmp/ of the uploads being taken now, the ingests' and /upload-scan's: delete-all
// leaves those (server/scan_deletion.ts).
const ingestsInFlight = new Set<string>()
const ingestInFlight = (name: string): boolean => [...ingestsInFlight].some((stem) => name === stem || name.startsWith(`${stem}.`))

/**
 * Removes the session an upload opened when no scan came to name it: no list shows its pictures, so nobody could delete
 * them. Called once the ingest script has ended, so that nothing is written there any more.
 */
async function dropUnlistedSession(route: string, sessionId: string): Promise<void> {
  const { failed } = await deleteSessionDirectories(SESSIONS_DIR, [sessionId])
  for (const { reason } of failed) console.error(`[${route}] could not remove ${sessionId}, which no scan names: ${reason}`)
}

// ── Video ingest — "walk the house shooting normal video" ────────────────────
//
// POST /ingest-video   multipart { video: File, name?, fps? }
// `fps` is optional and omitting it is meaningful: the extractor then picks the
// rate adaptively from the clip's duration (see the `fps` const below).
// Extracts keyframes with scripts/ingest-video.mjs into a capture session, then
// registers a session-backed scan in the selected Place (or the legacy default
// workspace when none is supplied) and auto-enqueues a
// lingbot-map-reconstruct job (which estimates the per-frame poses splat-train +
// splat-detect later consume). Returns 202 { sessionId, scanId, jobId, frameCount }.
const INGEST_VIDEO_SCRIPT = localScriptPath('./scripts/ingest-video.mjs')

app.post('/ingest-video', async (c) => {
  // Read before the upload, which can outlast a Portal token of an hour (LOGIN-08).
  const owner = await requestOwner(c)
  // The upload is written to temp files as it arrives (server/multipart_stream.ts), so their names come before the
  // body is read. The ingest script reads the video, and the `finally` below drops both files however the request ends.
  const tmpDir = `${SCANS_DIR}/${INGEST_TMP_DIR}`
  await fs.mkdir(tmpDir, { recursive: true })
  const tmpName = `ingest-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const tmpStem = `${tmpDir}/${tmpName}`
  let form: StreamedForm | null = null
  /** The session made for this upload, until a scan names it. */
  let unlisted: string | null = null
  ingestsInFlight.add(tmpName)
  try {
    // Oversized uploads are refused by declared length first, then by the bytes that arrive.
    let videoNamed = false
    let poseTrackNamed = false
    try {
      form = await streamFormToDisk(c.req.raw, {
        maxBytes: INGEST_MAX_VIDEO_BYTES,
        maxParts: INGEST_SPARE_PARTS,
        fields: ['name', 'projectId', 'areaId', 'fps', 'fovYDeg', 'mode', 'takeId', 'clientId', 'mimeType'],
        // The first video and the first pose track are kept. Any other file is counted and dropped.
        fileTarget: (part) => {
          if (part.field === 'video' && !videoNamed) {
            videoNamed = true
            const safeExt = (part.filename.match(/\.(mp4|mov|m4v|webm|avi|mkv)$/i)?.[0] ?? '.mp4').toLowerCase()
            return `${tmpStem}${safeExt}`
          }
          if (part.field === 'poseTrack' && !poseTrackNamed) {
            poseTrackNamed = true
            return `${tmpStem}.pose-track.json`
          }
          return null
        },
      })
    } catch (err) {
      const failed = ingestUploadFailure(err, {
        route: 'ingest-video',
        notForm: 'expected multipart/form-data with a video field',
        overCap: { error: `video exceeds ${INGEST_MAX_VIDEO_BYTES} bytes`, maxBytes: INGEST_MAX_VIDEO_BYTES },
        writeFailed: 'could not buffer video',
      })
      return c.json(failed.body, failed.status)
    }
    const video = form.file('video')
    if (!video) {
      return c.json({ error: 'Missing video field (expected a video File)' }, 400)
    }
    const tmpVideo = video.path

    const nameRaw = form.get('name')
    const scanName = typeof nameRaw === 'string' && nameRaw.trim().length > 0 ? nameRaw.trim() : null
    const projectIdRaw = form.get('projectId')
    const projectId = typeof projectIdRaw === 'string' && projectIdRaw.trim().length > 0 ? projectIdRaw.trim() : null
    const areaIdRaw = form.get('areaId')
    const areaId = typeof areaIdRaw === 'string' && areaIdRaw.trim().length > 0 ? areaIdRaw.trim() : null
    const selectedProject = projectId ? (await loadProjects()).find(project => project.projectId === projectId) : null
    if (projectId && !selectedProject) return c.json({ error: 'Selected Place was not found' }, 404)
    if (areaId && !selectedProject?.areas?.some(area => area.areaId === areaId)) {
      return c.json({ error: 'Selected Area was not found in this Place' }, 404)
    }
    const fpsRaw = form.get('fps')

    // Ingest has two modes, and they differ on one load-bearing point: what the
    // durable artifact is.
    //
    //  - 'walkthrough' (the default, and every pre-existing caller) extracts
    //    keyframes and deletes the video. The keyframe session is the artifact.
    //  - 'person' KEEPS the clip, because 4DAnyone consumes the video itself
    //    rather than frames, and extracts only a few thumbnails for the editor.
    //
    // Both statements are true; neither generalises. Absent mode is walkthrough,
    // so every existing client is unaffected.
    const modeRaw = form.get('mode')
    const personMode = modeRaw === 'person'
    const verticalAngle = form.get('fovYDeg')
    const fovYDeg = verticalAngle == null ? null : Number(verticalAngle)
    if (fovYDeg !== null && (personMode || !(fovYDeg > 20 && fovYDeg < 140))) {
      return c.json({ error: 'fovYDeg must be a walkthrough lens angle between 20 and 140 degrees' }, 400)
    }

    // `null` means "pass no --fps at all", which is NOT the same as passing the
    // script's documented 2fps default: without the flag, ingest-video.mjs runs
    // its adaptive policy (scripts/ingest-video.mjs `resolveFps`) and raises the
    // sample rate on short clips so they still reach TARGET_MIN_FRAMES = 40.
    // This route used to hardcode '2', which meant that policy could never fire
    // from the server — measured: the 16s walkthrough behind
    // scans/sessions/sess-video-20260830-033839 yielded 32 keyframes, below the
    // script's own floor, from a route that looked like it was accepting the
    // default. A caller that supplies fps still wins outright.
    const fps = typeof fpsRaw === 'string' && Number.isFinite(Number(fpsRaw)) && Number(fpsRaw) > 0
      ? String(Number(fpsRaw))
      // A person clip needs thumbnails, not a reconstruction dataset — the clip
      // is what gets reconstructed, off-box. Sampling it at walkthrough rates
      // would write hundreds of frames nothing reads, so person mode keeps its
      // fixed low rate and opts out of the adaptive policy on purpose.
      : personMode
      ? String(PERSON_THUMBNAIL_FPS)
      : null

    const takeIdRaw = form.get('takeId')
    const takeId = isTakeId(takeIdRaw) ? takeIdRaw : null
    const clientIdRaw = form.get('clientId')
    const clientId = isClientId(clientIdRaw) ? clientIdRaw : null
    const mimeRaw = form.get('mimeType')
    // The negotiated container differs per device and the extension cannot be
    // trusted to imply it — Safari and Chrome disagree on both.
    const clipMime = typeof mimeRaw === 'string' && /^video\/(mp4|webm)(;|$)/.test(mimeRaw)
      ? mimeRaw
      : null
    const poseTrack = form.file('poseTrack')

    // The server names the session, as /ingest-photos does. The script's own default comes from the
    // file's mtime to the second, so two uploads in the same second would share one session.
    const mintedSessionId = `sess-video-${uploadStamp()}-${crypto.randomUUID().slice(0, 8)}`
    if (!isServerSessionId(mintedSessionId)) {
      return c.json({ error: 'could not mint a session id for this upload' }, 500)
    }
    unlisted = mintedSessionId

    // Run the ingest script; the LAST stdout line is JSON { sessionId, frameCount, sessionDir }.
    const output = await runWithDeadline('node', {
      args: [
        INGEST_VIDEO_SCRIPT,
        tmpVideo,
        '--scans-dir',
        SCANS_DIR,
        '--sessions-dir',
        SESSIONS_DIR,
        '--session-id',
        mintedSessionId,
        ...(fps === null ? [] : ['--fps', fps]),
        ...(fovYDeg === null ? [] : ['--fov-y-deg', String(fovYDeg)]),
      ],
      stdout: 'piped',
      stderr: 'piped',
    }, budgetFromEnv('INGEST_VIDEO_TIMEOUT_MS', DEFAULT_INGEST_TIMEOUT_MS))
    const stdout = new TextDecoder().decode(output.stdout).trim()
    const stderr = new TextDecoder().decode(output.stderr).trim()

    const lastLine = stdout.split('\n').filter(Boolean).pop() ?? ''
    let parsed: {
      sessionId?: string
      frameCount?: number
      sessionDir?: string
      durationSeconds?: number | null
      coveredSeconds?: number
      truncated?: boolean
    } = {}
    try {
      parsed = JSON.parse(lastLine)
    } catch { /* handled per-mode below */ }
    // How much of the clip the keyframes were sampled from, for the reply. Nothing when the script did not get that far.
    const coverage = typeof parsed.truncated === 'boolean'
      ? { durationSeconds: parsed.durationSeconds ?? null, coveredSeconds: parsed.coveredSeconds, truncated: parsed.truncated }
      : {}
    if (parsed.truncated === true) console.warn(`[ingest-video] only the first ${parsed.coveredSeconds}s of this clip were sampled`)

    // The two modes disagree about how bad a failed extraction is, and the
    // difference is exactly which artifact is durable.
    //
    //  - walkthrough: the keyframes ARE the artifact, so a failure is total.
    //  - person: the CLIP is the artifact and the frames are thumbnails for the
    //    editor's preview. Losing them costs a preview; failing the request
    //    would lose a recording the user cannot re-shoot. So person mode
    //    degrades — it still opens a session and still keeps the clip.
    const extractionFailed = output.timeoutReason !== null || output.code !== 0 || !parsed.sessionId || !sessionDir(parsed.sessionId)
    if (extractionFailed && !personMode) {
      console.error('[ingest-video] script failed:', output.timeoutReason ?? stderr)
      return c.json({
        error: output.timeoutReason ? `ingest ${output.timeoutReason}` : `ingest failed (exit ${output.code})`,
        // The script's own words help, its paths do not: they are cut to file names (FN-118).
        detail: withoutServerPaths(stderr.slice(-500)),
      }, 500)
    }

    let sessionId = parsed.sessionId
    let frameCount = parsed.frameCount ?? 0
    if (extractionFailed) {
      console.warn(`[ingest-video] thumbnail extraction failed (exit ${output.code}); keeping the clip anyway:`, stderr.slice(-300))
      frameCount = 0
      // Mint a session directly. The clip still needs somewhere durable to live,
      // and the id is what everything downstream keys off. The first goes, with
      // the frames the script did write: no scan will name it.
      await dropUnlistedSession('ingest-video', mintedSessionId)
      sessionId = newServerSessionId()
      unlisted = sessionId
      await fs.mkdir(`${SESSIONS_DIR}/${sessionId}`, { recursive: true })
      await fs.writeFile(`${SESSIONS_DIR}/${sessionId}/session.json`, JSON.stringify({ sessionId, startedAt: new Date().toISOString(), keyframeCount: 0 }, null, 2))
    }
    if (!sessionId || !sessionDir(sessionId)) {
      return c.json({ error: `ingest returned an invalid session id: ${sessionId}` }, 500)
    }
    // The script wrote the record, so its owner goes in now, before anything reads it back (LOGIN-08).
    if (owner) await recordSessionOwner(sessionDir(sessionId)!, owner)

    // Register in the Place-specific world when selected. This keeps uploads
    // from silently leaking into the default workspace.
    const targetSlug = projectId ? projectWorldSlug(projectId) : 'default'
    if (projectId) await loadProjectWorld(projectId)

    if (personMode) {
      // Keep the clip. This is the one place the two modes genuinely diverge:
      // the video IS the artifact here, so it is moved into the session
      // directory instead of being dropped by the `finally` below.
      const clipExt = clipMime?.startsWith('video/webm') ? 'webm' : 'mp4'
      const clipName = `clip.${clipExt}`
      const sessionPath = `${SESSIONS_DIR}/${sessionId}`
      await fs.copyFile(tmpVideo, `${sessionPath}/${clipName}`)

      if (poseTrack) {
        await fs.copyFile(poseTrack.path, `${sessionPath}/pose-track.json`)
      }

      // Record take membership and the real container on the session record, so
      // the processing subsystem never has to guess either.
      try {
        const recordPath = `${sessionPath}/session.json`
        const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as Record<string, unknown>
        record['captureKind'] = 'person'
        // Visible rather than silent: a preview-less clip is still fully
        // reconstructable, but the editor should be able to say why it has no
        // thumbnail instead of appearing broken.
        if (extractionFailed) record['thumbnailsUnavailable'] = true
        record['clipFile'] = clipName
        record['clipMimeType'] = clipMime ?? `video/${clipExt}`
        record['clipBytes'] = video.size
        if (takeId) record['takeId'] = takeId
        if (clientId) record['clientId'] = clientId
        if (poseTrack) record['poseTrackFile'] = 'pose-track.json'
        await fs.writeFile(recordPath, JSON.stringify(record, null, 2))
      } catch (err) {
        console.error('[ingest-video] could not record person clip metadata:', err)
      }

      // Deliberately NO lingbot-map-reconstruct: that job reconstructs a
      // *place* from a walkthrough and has nothing to say about a person. Nor
      // person-4d-reconstruct, which is request-only (WORLD_JOB_RULES in
      // server/world/job_request.ts): a person queues it through
      // POST /worlds/:slug/jobs once the take is complete, and nothing here
      // does, because a take may still be gaining members at this point.
      const { value: personScan } = await updateWorld(targetSlug, (world) =>
        registerSessionScan(world, sessionId, scanName ?? undefined, frameCount, 'person-capture', projectId, areaId))
      unlisted = null

      broadcast({ type: EVENT.VIDEO_INGESTED, sessionId, scanId: personScan.scanId, jobId: '', frameCount }, scopeOfSlug(targetSlug, projectId))
      return c.json({
        sessionId,
        scanId: personScan.scanId,
        jobId: null,
        frameCount,
        takeId,
        clipUrl: `/sessions/${sessionId}/clip/${clipName}`,
        ...coverage,
      }, 202)
    }

    const { world, value: { scan, job } } = await updateWorld(targetSlug, (world) => {
      const scan = registerSessionScan(world, sessionId, scanName ?? undefined, frameCount, 'video-ingest', projectId, areaId)
      const job = createWorldJob(world, 'lingbot-map-reconstruct', scan.scanId, {
        source: 'video-ingest', projectId, areaId,
        sessionId,
        frameCount,
      })
      return { scan, job }
    })
    unlisted = null
    await completeJobSoon(world.shareSlug, job.jobId)

    broadcast({ type: EVENT.VIDEO_INGESTED, sessionId, scanId: scan.scanId, jobId: job.jobId, frameCount }, scopeOfWorld(world))
    return c.json({ sessionId, scanId: scan.scanId, jobId: job.jobId, frameCount, ...coverage }, 202)
  } finally {
    // Always drop the TEMP files. In person mode the clip and its pose track
    // have already been copied into the session directory above — that copy is
    // the durable artifact, and this only removes the upload's scratch files.
    for (const file of form?.files ?? []) await removeIfExists(file.path)
    if (unlisted) await dropUnlistedSession('ingest-video', unlisted)
    ingestsInFlight.delete(tmpName)
  }
})

// ── Photo ingest — "a set of photos instead of a walkthrough video" ──────────
//
// POST /ingest-photos   multipart { files: File[], name? }
// Saves the photos to a temp dir, runs scripts/ingest-photos.mjs (EXIF time
// ordering + blur filter) in --single-session mode (one upload = one session),
// then registers a session-backed scan in the selected Place and auto-enqueues lingbot-map-reconstruct
// exactly like /ingest-video. Returns 202 { sessionId, scanId, jobId, frameCount,
// droppedBlurry }.
const INGEST_PHOTOS_SCRIPT = localScriptPath('./scripts/ingest-photos.mjs')

/**
 * `YYYYMMDD-HHMMSS`, in UTC — the stamp half of a photo-ingest session id.
 *
 * Same shape `scripts/ingest-photos.mjs` produces, so a directory listing still
 * sorts and reads the way it always has. See the minting site in
 * `POST /ingest-photos` for why the server names the session rather than the
 * script.
 */
function uploadStamp(at: Date = new Date()): string {
  const digits = at.toISOString().slice(0, 19).replace(/[-T:]/g, '')
  return `${digits.slice(0, 8)}-${digits.slice(8, 14)}`
}

app.post('/ingest-photos', async (c) => {
  // Read before the upload, which can outlast a Portal token of an hour (LOGIN-08).
  const owner = await requestOwner(c)
  // The photos are written to a temp dir as they arrive (server/multipart_stream.ts), so it is made before the body
  // is read. The ingest script reads it, and the `finally` below removes it however the request ends.
  const tmpName = `ingest-photos-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const tmpDir = `${SCANS_DIR}/${INGEST_TMP_DIR}/${tmpName}`
  /** The session made for this upload, until a scan names it. */
  let unlisted: string | null = null
  ingestsInFlight.add(tmpName)
  try {
    await fs.mkdir(tmpDir, { recursive: true })
    // Oversized uploads are refused by declared length first, then by the bytes that arrive. The byte cap does not
    // bound the number of parts, and a body of tiny parts would write one file for each, so the parts are capped, no
    // photo past the count cap is written, a photo is cut off at the size cap, and photoUploadRefusal below judges the
    // tally of every photo part sent. The index prefix keeps upload order stable for photos without EXIF.
    const photoNames: string[] = []
    let form: StreamedForm
    try {
      form = await streamFormToDisk(c.req.raw, {
        maxBytes: INGEST_MAX_PHOTOS_BYTES,
        maxParts: INGEST_MAX_PHOTOS_COUNT + INGEST_SPARE_PARTS,
        maxFileBytes: UPLOAD_MAX_FRAME_BYTES,
        fields: ['name', 'projectId', 'areaId', 'stations', 'knownDistances', 'measurements'],
        fileTarget: (part) => {
          if (part.field !== 'files' || photoNames.length >= INGEST_MAX_PHOTOS_COUNT) return null
          const ext = (part.filename.match(/\.(jpe?g|png)$/i)?.[0] ?? '.jpg').toLowerCase()
          const safeStem = (part.filename.replace(/\.[^.]*$/, '') || 'photo')
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .replace(/\.\./g, '__')
            .replace(/^[._-]+/, '')
            .slice(0, STORED_NAME_CHARS) || 'photo'
          const basename = `${String(photoNames.length).padStart(4, '0')}-${safeStem}${ext}`
          photoNames.push(basename)
          return `${tmpDir}/${basename}`
        },
      })
    } catch (err) {
      const failed = ingestUploadFailure(err, {
        route: 'ingest-photos',
        notForm: 'expected multipart/form-data with a files field',
        overCap: { error: `photos exceed ${INGEST_MAX_PHOTOS_BYTES} bytes`, maxBytes: INGEST_MAX_PHOTOS_BYTES },
        writeFailed: 'could not buffer the photos',
      })
      return c.json(failed.body, failed.status)
    }
    const photos = form.tally('files')
    if (photos.count === 0) {
      return c.json({ error: 'Missing files field (expected one or more photo Files)' }, 400)
    }
    const photoRefusal = photoUploadRefusal(photos, {
      maxCount: INGEST_MAX_PHOTOS_COUNT,
      maxPartBytes: UPLOAD_MAX_FRAME_BYTES,
    })
    if (photoRefusal) {
      return c.json({
        error: photoRefusal,
        maxCount: INGEST_MAX_PHOTOS_COUNT,
        maxPartBytes: UPLOAD_MAX_FRAME_BYTES,
      }, 413)
    }

    const nameRaw = form.get('name')
    const scanName = typeof nameRaw === 'string' && nameRaw.trim().length > 0 ? nameRaw.trim() : null
    const projectIdRaw = form.get('projectId')
    const projectId = typeof projectIdRaw === 'string' && projectIdRaw.trim().length > 0 ? projectIdRaw.trim() : null
    const areaIdRaw = form.get('areaId')
    const areaId = typeof areaIdRaw === 'string' && areaIdRaw.trim().length > 0 ? areaIdRaw.trim() : null
    const selectedProject = projectId ? (await loadProjects()).find(project => project.projectId === projectId) : null
    if (projectId && !selectedProject) return c.json({ error: 'Selected Place was not found' }, 404)
    if (areaId && !selectedProject?.areas?.some(area => area.areaId === areaId)) {
      return c.json({ error: 'Selected Area was not found in this Place' }, 404)
    }

    // ── The tripod contract ───────────────────────────────────────────────────
    //
    // `stations`: a JSON array of one non-negative integer per entry of `files`,
    // in the same order, naming the spot in the room each photo was taken from
    // (`null` for a photo that was not taken from a marked spot). `knownDistances`
    // (or `measurements`, its legacy name, FN-110): a JSON array of
    // `{ from, to, metres }` between viewpoint ids `station-<n>`.
    //
    // Two fields on a route that already exists, rather than a capture route of
    // its own (ADR 0001). Neither is required, and a photo upload that sends
    // neither behaves exactly as it always has. Sending `stations` is what makes
    // this a *station capture*: it is the difference between a bag of photos and
    // a set of fixed spots with parallax between them, and everything downstream
    // — the single-station refusal, the metre stick, the solve that gets queued —
    // hangs off it. See server/capture/station_dome.ts.
    const stationsField = form.get('stations')
    let stations: (number | null)[] | null = null
    if (typeof stationsField === 'string' && stationsField.trim().length > 0) {
      let raw: unknown
      try {
        raw = JSON.parse(stationsField)
      } catch {
        return c.json({ error: 'stations must be a JSON array of spot numbers, one per photo' }, 400)
      }
      if (!Array.isArray(raw) || raw.length !== photos.count) {
        return c.json({
          error: `stations must carry one entry per photo (${photos.count} sent, ${Array.isArray(raw) ? raw.length : 'not a list'} given)`,
        }, 400)
      }
      const parsedStations: (number | null)[] = []
      for (const [i, value] of raw.entries()) {
        if (value === null) {
          parsedStations.push(null)
          continue
        }
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
          return c.json({ error: `stations[${i}] must be a whole spot number of 0 or more` }, 400)
        }
        parsedStations.push(value)
      }
      stations = parsedStations
    }

    // `knownDistances`, with `measurements` as the same field under the name the
    // reading has out loud — see POST /sessions/:id/station-capture.
    const measurementsField = form.get('knownDistances') ?? form.get('measurements')
    let measurementsJson: unknown = undefined
    if (typeof measurementsField === 'string' && measurementsField.trim().length > 0) {
      try {
        measurementsJson = JSON.parse(measurementsField)
      } catch {
        return c.json({ error: 'knownDistances must be a JSON list of { from, to, metres } readings' }, 400)
      }
    }
    const parsedMeasurements = parseDistanceMeasurements(measurementsJson)
    if (!parsedMeasurements.ok) return c.json({ error: parsedMeasurements.error }, 400)
    if (parsedMeasurements.measurements.length > 0 && !stations) {
      return c.json({
        error: 'a measured distance names two spots, so the photos have to say which spot each was taken from',
      }, 400)
    }

    // Refuse before a single byte is transcoded. `summarizeStationCoverage` is
    // the one judge of a station layout, so the labels are handed to it in the
    // shape it reads rather than the rule being restated here — this is the same
    // verdict the finished session gets below, asked as early as it can be asked.
    // The operator is still standing next to the tripod at this point.
    if (stations) {
      const preflight = assessStationCoverage(
        summarizeStationCoverage(stations.map(s => JSON.stringify(s === null ? {} : { station: s })).join('\n')),
      )
      if (!preflight.ok) {
        console.warn(`[ingest-photos] refused a station capture up front: ${preflight.verdict} — ${preflight.reason}`)
        return c.json({ error: preflight.reason, ...preflight }, 422)
      }
    }

    // The temp basename is the only name the ingest script ever sees, and it is
    // what it writes back as `sourcePhoto` — so it is the key the station
    // labels are carried on. Positional matching cannot be used downstream:
    // the script re-orders by EXIF capture time and drops blurry frames, so
    // the k-th upload is routinely not the k-th keyframe.
    const stationBySourcePhoto = new Map<string, number>()
    for (const [index, basename] of photoNames.entries()) {
      const station = stations?.[index]
      if (typeof station === 'number') stationBySourcePhoto.set(basename, station)
    }

    // ── One upload, one session ───────────────────────────────────────────
    //
    // Left to itself the ingest script names the session after the EXIF capture
    // time of the earliest photo in the batch (`sess-photo-<date>-<time>`).
    // That is right for what it was written for — re-ingesting a photo archive
    // from the command line, where landing the same photos in the same session
    // twice is the desired, idempotent behaviour. It is wrong here. This route
    // is a *capture*, and on 2026-08-30 two different tripod sweeps that shared
    // their earliest photo minted the same id, `sess-photo-20260830-120349`,
    // both times: the second upload's `mkdir -p` found the first's directory,
    // overwrote its `kf-*.jpg` in place, and returned that id as if it were new
    // — with a frameCount describing the second batch and any surplus frames of
    // the first still sitting beside them. Two distinct captures must not share
    // an id; nothing here asked to resume the earlier one, and no caller can
    // tell that it did.
    //
    // So the server names the session and the script is told what to call it,
    // which leaves its own default (and the archive workflow that depends on
    // it) untouched. The stamp is upload time rather than capture time, and
    // nothing is lost by that: `session.json.capturedAt` still carries the EXIF
    // t0 the script derives. The random tail is what makes it unique — two
    // uploads within the same second are otherwise indistinguishable.
    const mintedSessionId = `sess-photo-${uploadStamp()}-${crypto.randomUUID().slice(0, 8)}`
    if (!isServerSessionId(mintedSessionId)) {
      return c.json({ error: 'could not mint a session id for this upload' }, 500)
    }
    unlisted = mintedSessionId

    // Run the ingest script; the LAST stdout line is JSON
    // { sessionId, frameCount, sessionDir, droppedBlurry, … }.
    const output = await runWithDeadline('node', {
      args: [
        INGEST_PHOTOS_SCRIPT,
        tmpDir,
        '--scans-dir', SCANS_DIR,
        '--sessions-dir', SESSIONS_DIR,
        '--single-session', 'true',
        '--session-id', mintedSessionId,
      ],
      stdout: 'piped',
      stderr: 'piped',
    }, budgetFromEnv('INGEST_PHOTOS_TIMEOUT_MS', DEFAULT_INGEST_TIMEOUT_MS))
    const stdout = new TextDecoder().decode(output.stdout).trim()
    const stderr = new TextDecoder().decode(output.stderr).trim()
    if (output.timeoutReason !== null || output.code !== 0) {
      console.error('[ingest-photos] script failed:', output.timeoutReason ?? stderr)
      return c.json({
        error: output.timeoutReason ? `ingest ${output.timeoutReason}` : `ingest failed (exit ${output.code})`,
        // The script's own words help, its paths do not: they are cut to file names (FN-118).
        detail: withoutServerPaths(stderr.slice(-500)),
      }, 500)
    }

    const lastLine = stdout.split('\n').filter(Boolean).pop() ?? ''
    let parsed: { sessionId?: string; frameCount?: number; sessionDir?: string; droppedBlurry?: number }
    try {
      parsed = JSON.parse(lastLine)
    } catch {
      console.error('[ingest-photos] could not parse script output:', stdout)
      return c.json({ error: 'ingest produced no parseable summary' }, 500)
    }
    const sessionId = parsed.sessionId
    const frameCount = parsed.frameCount ?? 0
    if (!sessionId || !sessionDir(sessionId)) {
      return c.json({ error: `ingest returned an invalid session id: ${sessionId}` }, 500)
    }
    if (sessionId !== mintedSessionId) {
      // Not fatal — the id below is used consistently either way — but it means
      // the uniqueness guarantee above did not hold, which is the defect this
      // route just fixed coming back. Say so where it will be read.
      console.warn(`[ingest-photos] ingest ignored --session-id: asked for ${mintedSessionId}, got ${sessionId}`)
    }
    // The server's own resolver, not the script's reported path: one function
    // owns the sessions-directory layout, and the guard above already proved
    // this id resolves through it.
    const ingestedDir = sessionDir(sessionId)!
    // The script wrote the record, so its owner goes in now, before a station capture reads it back (LOGIN-08).
    if (owner) await recordSessionOwner(ingestedDir, owner)

    // ── A station capture takes the other branch from here ────────────────
    //
    // Same session on disk; a different thing was captured. The station index
    // is stamped onto the keyframes first, because it is what every later
    // stage reads — the coverage assessment, `viewpointsFromKeyframes`, and
    // the job preflight all key off it, and a capture that reaches them
    // unlabelled is indistinguishable from a bag of photos.
    if (stations) {
      const labels = await applyStationLabels(ingestedDir, stationBySourcePhoto)

      // Asked again, of the file rather than the upload. The blur filter runs
      // between the two, and it can empty a whole spot — a capture that was
      // two spots when it was posted can be one spot by the time it is on
      // disk, and one spot cannot reconstruct however it got that way.
      const assessment = assessStationCoverage(await readStationCoverage(ingestedDir))
      if (!assessment.ok) {
        console.warn(`[ingest-photos] refused ${sessionId} after ingest: ${assessment.verdict} — ${assessment.reason}`)
        // With no session id: the photos go with the refusal, and the phone sends every spot again.
        return c.json({ error: assessment.reason, ...assessment }, 422)
      }

      let record: Record<string, unknown> = { sessionId }
      try {
        record = JSON.parse(await fs.readFile(`${ingestedDir}/session.json`, 'utf8')) as Record<string, unknown>
      } catch { /* the script just wrote it; a missing one is not worth failing the capture over */ }

      const registered = await finalizeStationCapture({
        sessionId,
        sessionDir: ingestedDir,
        record,
        assessment,
        scanName,
        projectId,
        areaId,
        measurements: parsedMeasurements.measurements,
        droppedBlurry: parsed.droppedBlurry ?? 0,
      })
      unlisted = null
      broadcast({
        type: EVENT.PHOTOS_INGESTED,
        sessionId,
        scanId: registered.scanId,
        jobId: registered.jobId,
        frameCount: registered.frameCount,
      }, scopeOfSlug(registered.slug, projectId))
      return c.json({
        sessionId,
        scanId: registered.scanId,
        jobId: registered.jobId,
        frameCount: registered.frameCount,
        droppedBlurry: parsed.droppedBlurry ?? 0,
        stationCount: registered.stationCount,
        framesPerStation: registered.framesPerStation,
        labelledFrameCount: labels.labelled,
        measurementCount: parsedMeasurements.measurements.length,
        warnings: assessment.warnings,
      }, 202)
    }

    // Mirrors video ingest while retaining the user-selected Place/Area.
    const targetSlug = projectId ? projectWorldSlug(projectId) : 'default'
    if (projectId) await loadProjectWorld(projectId)
    const { world, value: { scan, job } } = await updateWorld(targetSlug, (world) => {
      const scan = registerSessionScan(world, sessionId, scanName ?? undefined, frameCount, 'photo-ingest', projectId, areaId, { droppedBlurry: parsed.droppedBlurry ?? 0 })
      const job = createWorldJob(world, 'lingbot-map-reconstruct', scan.scanId, {
        source: 'photo-ingest', projectId, areaId,
        sessionId,
        frameCount,
      })
      return { scan, job }
    })
    unlisted = null
    await completeJobSoon(world.shareSlug, job.jobId)

    broadcast({ type: EVENT.PHOTOS_INGESTED, sessionId, scanId: scan.scanId, jobId: job.jobId, frameCount }, scopeOfWorld(world))
    return c.json({
      sessionId,
      scanId: scan.scanId,
      jobId: job.jobId,
      frameCount,
      droppedBlurry: parsed.droppedBlurry ?? 0,
    }, 202)
  } finally {
    // Always drop the temp photos — the keyframe session is the durable artifact.
    try {
      await fs.rm(tmpDir, { recursive: true })
    } catch { /* already gone */ }
    if (unlisted) await dropUnlistedSession('ingest-photos', unlisted)
    ingestsInFlight.delete(tmpName)
  }
})

registerCaptureDiscovery(app, signInEnabled(scanAuthCfg), AGENT_MCP, sceneHubConfigured(HUB_LINK.env))
registerCaptureReceipts(app, {
  owner: requestOwner,
  ownerRole: (user) => isOwnerEmail(scanAuthCfg, user.email),
  modelReady: () => modelLoaded,
  recognition,
  list: async () => (await loadSessionIndex(SESSIONS_DIR)).bySessionId,
  sessionDir,
  scanPath: scanMetaPath,
  safeFile: safeScanName,
  metadata: readScanSidecar,
  worldSlug: projectWorldSlug,
  worldPath,
  count: async (dir) => (await storedKeyframeIndices(dir)).length,
  async retry(c, slug, filename, id, target) {
    const current = await findWorld(slug)
    if (!current || (await worldAccess(c, current, 'editor')).denied) return false
    const { value } = await updateWorld(
      slug,
      async (world) => {
        if (sessionIsBeingDeleted(id) || scanIsBeingDeleted(filename)) return null
        const scan = world.scans.find((s) => s.filename === filename && s.sessionId === id)
        const job = world.jobs.find((j) => j.jobId === target && j.scanId === scan?.scanId)
        if (!scan || !job || !canRetry(job, world.jobs) || (await worldAccess(c, world, 'editor')).denied) return null
        const meta = await readScanSidecar(filename)
        if (meta?.sessionId !== id || !isOwnedBy(ownerFromRecord(meta), await requestOwner(c))) return null
        if (sessionIsBeingDeleted(id) || scanIsBeingDeleted(filename)) return null
        // Only replay the checked stage's stored payload. No client-supplied destinations or options.
        return findOrCreateWorldJob(world, job.type, scan.scanId, job.payload).job.jobId
      },
      { create: false },
    )
    if (!value) return false
    await completeJobSoon(slug, value)
    return true
  },
})
registerCaptureRooms(app, { owner: requestOwner, projects: loadProjects })

app.get('/sessions/:id', async (c) => {
  const dir = sessionDir(c.req.param('id'))
  if (!dir) return c.json({ error: 'Invalid session id' }, 400)
  let record: Record<string, unknown>
  try {
    record = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')) as Record<string, unknown>
  } catch (error) {
    return sessionUnread(c, c.req.param('id'), error)
  }
  // The indices of the frames it holds. A keyframe whose upload failed leaves a gap, so a viewer asks for these rather
  // than for 0 to keyframeCount - 1 (wp-a-keyframes.ts).
  const keyframeIndices = await storedKeyframeIndices(dir)
  // A pre-tagging server may have stored the keyframe metadata without a summary.
  // Read it on demand without changing the session or writing during a withdrawal.
  const { frameTags: _stored, ...rest } = record
  const frameTags = await sessionFrameTags(dir, record, MAX_KEYFRAMES_PER_SESSION)
  return c.json({ ...rest, keyframeIndices, ...(frameTags.length ? { frameTags } : {}) })
})

app.get('/sessions', async (c) => {
  // Same sweep the scan listing needs, so it exists once (scan_index.ts) rather than
  // twice. bySessionId preserves the directory's listing order, so this response is unchanged.
  const index = await loadSessionIndex(SESSIONS_DIR)
  // A session whose frames are being deleted is not listed (server/session_deletion.ts).
  const records = [...index.bySessionId].filter(([sessionId]) => !sessionIsBeingDeleted(sessionId)).map(([, record]) => record)
  if (!wantsOwnOnly(c.req.query('mine'))) return c.json(records)
  // `?mine=1`: the caller's own only, by the owner each record keeps (LOGIN-08, server/scan_owner.ts).
  const caller = await requestOwner(c)
  return c.json(records.filter((record) => isOwnedBy(ownerFromRecord(record), caller)))
})

// GET /takes/:takeId — the member sessions of one take.
//
// A take has no directory and no record of its own: it is the set of sessions
// sharing a takeId, resolved from the sweep loadSessionIndex already performs.
// A well-formed id with no members is 200 + an empty array rather than 404 —
// the take may simply not have been recorded yet, and the two are not worth
// distinguishing to a caller that is about to poll anyway.
app.get('/takes/:takeId', async (c) => {
  const takeId = c.req.param('takeId')
  if (!isTakeId(takeId)) return c.json({ error: 'Invalid take id' }, 400)
  const index = await loadSessionIndex(SESSIONS_DIR)
  // A member whose frames are being deleted is not one, as GET /sessions does not list it (server/session_deletion.ts).
  for (const id of index.byTakeId.get(takeId) ?? []) if (sessionIsBeingDeleted(id)) index.bySessionId.delete(id)
  const sessions = sessionsForTake(index, takeId)
  return c.json({ takeId, memberCount: sessions.length, sessions })
})

// POST /takes/:takeId/sync — a member reports its measured clock offset.
//
// Each device measures its own offset from server time and posts it here; the
// server is the only place that can compute the number that actually matters,
// the inter-member residual, because only it sees every member's estimate.
//
// Idempotent and order-independent: members report whenever their burst
// finishes, and every report recomputes the residual across everyone who has
// reported so far and rewrites all their records. So a take that starts as one
// member ('unsynced', 'solo-take') becomes 'measured' for both the moment a
// second member reports, without anything needing to re-post.
app.post('/takes/:takeId/sync', async (c) => {
  const takeId = c.req.param('takeId')
  if (!isTakeId(takeId)) return c.json({ error: 'Invalid take id' }, 400)

  const body = await jsonBody(c) as {
    clientId?: unknown; offsetMs?: unknown; sampleCount?: unknown; expectedMembers?: unknown
  }
  if (!isClientId(body.clientId)) return c.json({ error: 'Missing or malformed clientId' }, 400)
  // A null estimate is a legitimate outcome — every probe in the burst was
  // dropped — and it must be recorded as exchange-failed rather than coerced to
  // a zero offset that would read as a perfect measurement.
  const failed = body.offsetMs === null
  if (!failed && typeof body.offsetMs !== 'number') {
    return c.json({ error: 'offsetMs must be a number, or null for a failed exchange' }, 400)
  }

  const index = await loadSessionIndex(SESSIONS_DIR)
  // A member whose frames are being deleted is neither counted nor written to, as GET /takes/:takeId does not list it.
  const memberIds = (index.byTakeId.get(takeId) ?? []).filter((id) => !sessionIsBeingDeleted(id))
  if (memberIds.length === 0) return c.json({ error: 'Take has no member sessions' }, 404)
  // A member reports its own offset: the walk it is written to is its owner's to time, as its frames and readings are. With
  // sign-in on, a report for another account's walk is refused before anything is written (madeByAnotherAccount). The
  // walk asked about is the one the loop below writes the report to: the last member with the reporting clientId.
  const reporter = memberIds.findLast((id) => asString(index.bySessionId.get(id)?.['clientId']) === body.clientId)
  if (reporter && await madeByAnotherAccount(c, () => sessionRecordOf(reporter))) {
    return c.json({ error: 'Only the owner of this walk can report its clock offset.' }, 403)
  }

  const measuredAt = new Date().toISOString()

  // Stash this member's raw estimate first, then aggregate over everyone who
  // has one. The raw offset is kept alongside the derived record so a later
  // report can recompute the residual without asking anyone to re-measure.
  const reported = new Map<string, { offsetMs: number; sampleCount: number }>()
  const sessionByClient = new Map<string, string>()
  for (const sessionId of memberIds) {
    const record = index.bySessionId.get(sessionId)
    const clientId = record ? asString(record['clientId']) : null
    if (!clientId) continue
    sessionByClient.set(clientId, sessionId)
    if (clientId === body.clientId) {
      if (!failed) {
        reported.set(clientId, {
          offsetMs: body.offsetMs as number,
          sampleCount: typeof body.sampleCount === 'number' ? body.sampleCount : 0,
        })
      }
      continue
    }
    const prior = record?.['syncOffset'] as { offsetMs?: unknown; sampleCount?: unknown } | undefined
    if (prior && typeof prior.offsetMs === 'number') {
      reported.set(clientId, {
        offsetMs: prior.offsetMs,
        sampleCount: typeof prior.sampleCount === 'number' ? prior.sampleCount : 0,
      })
    }
  }

  const expectedMembers = typeof body.expectedMembers === 'number' ? body.expectedMembers : sessionByClient.size
  const records = buildTakeSync(
    [...reported.entries()].map(([clientId, v]) => ({ clientId, ...v })),
    measuredAt,
    { expectedMembers },
  )

  for (const [clientId, sessionId] of sessionByClient) {
    const dir = `${SESSIONS_DIR}/${sessionId}`
    try {
      const record = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')) as Record<string, unknown>
      const raw = reported.get(clientId)
      if (raw) record['syncOffset'] = raw
      record['sync'] = records.get(clientId)
        ?? (clientId === body.clientId && failed ? exchangeFailed(measuredAt) : record['sync'] ?? exchangeFailed(measuredAt))
      // Whole or not at all: any account can ask for this write. A record read half written names no owner.
      await writeJsonAtomic(`${dir}/session.json`, record)
    } catch (err) {
      console.error(`[take-sync] could not update ${sessionId}:`, err)
    }
  }

  const mine = records.get(body.clientId) ?? exchangeFailed(measuredAt)
  return c.json({ takeId, memberCount: sessionByClient.size, reportedCount: reported.size, sync: mine })
})

// ── Upload session summary (.md) ──────────────────────────────────────────────

// ── GET /scan-locations — every scan on the phone's history map ──────────────
// Read from the world rows, so a location or heading corrected on the map reaches the phone, with the sidecar's capture fix for
// a scan no world places on Earth (G28, server/world/scan_locations.ts). The scans listed are the ones it always listed. A read
// only: it writes no world (worldsForScanLocations).
registerScanLocationsRoute(app, {
  scanFiles: async () => {
    const listing = await fs.readdir(SCANS_DIR, { withFileTypes: true })
    const files = new Set(listing.filter((entry) => entry.isFile()).map((entry) => entry.name))
    // A derived file is no scan, and a scan whose deletion has been asked for is not listed, also while it waits for a job (C-01).
    return [...files].filter((name) => name.endsWith('.glb') && !isDerivedScanFile(name, files) && !scanIsBeingDeleted(name))
  },
  readSidecar: readScanSidecar,
  worlds: () => worldsForScanLocations(),
  places: () => loadProjects(),
})

// ── GET /project-locations — one map marker per saved project ───────────────
// A Place registered on the map is drawn at its georeference, with its heading. Otherwise a project keeps its confirmed
// geoPose, and older projects can inherit the newest geotagged scan assigned to them, so the desktop map remains useful
// while existing data migrates to project-level locations (server/world/project_locations.ts, G7).
app.get('/project-locations', async (c) => {
  try {
    const [projects, scans] = await Promise.all([loadProjects(), listedStoredScans()])
    return c.json(projects.map((project) => {
      const projectScans = scans.filter((scan) => (scanProjectId(scan.meta) ?? 'proj-default') === project.projectId)
      return projectLocation(project, projectScans.map((scan) => ({
        geoPose: geoPoseFromMeta(scan.meta),
        capturedAt: asString(scan.meta['capturedAt']) ?? asString(scan.meta['exportedAt']) ?? scan.uploadedAt,
      })))
    }))
  } catch (err) {
    console.error('[project-locations error]', err)
    return c.json([], 200)
  }
})

// ── World projects, edit patches, and processing jobs ────────────────────────

// Which job types POST /worlds/:slug/jobs takes, which need a scan, and who starts each one: one table,
// WORLD_JOB_RULES in server/world/job_request.ts, typed over WorldJobType so a new type has to say.

const DEFAULT_WORKER_CAPABILITIES = ['cpu', 'onnx', 'ollama', 'open3d', 'splat', 'vggt', 'lingbot-map', 'sensenova-vision', 'panoptic', '4d-capture', 'physag3d']

interface StoredScanInfo {
  filename: string
  size: number
  uploadedAt: string
  meta: Record<string, unknown>
  /**
   * Set when the sidecar gave `meta` nothing: there is none, or it could not be read this time (locked, cut short), or it is
   * JSON but not an object, which is read as one with nothing in it.
   */
  noSidecar?: 'missing' | 'unreadable' | 'not-an-object'
}

function worldPath(slug: string): string {
  return `${WORLDS_DIR}/${safeSlug(slug)}.json`
}

/** The whole-Place glTF the export-world job writes beside the world manifest. */
function worldExportPath(slug: string): string {
  return `${WORLDS_DIR}/${safeSlug(slug)}.world.glb`
}

function scanMetaPath(filename: string): string {
  return `${SCANS_DIR}/${filename.replace(/\.glb$/, '.json')}`
}

/** A scan's sidecar by itself, or why there is none to go by. */
async function openScanSidecar(filename: string): Promise<Pick<StoredScanInfo, 'meta' | 'noSidecar'>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(scanMetaPath(filename), 'utf8'))
    // A sidecar that is JSON but not an object (a `null`, say) holds no facts about the scan; read as one it would
    // throw in sessionForScan and fail every read of every world.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { meta: parsed as Record<string, unknown> }
    return { meta: {}, noSidecar: 'not-an-object' }
  } catch (error) {
    return { meta: {}, noSidecar: isNotFound(error) ? 'missing' : 'unreadable' }
  }
}

/** A scan's sidecar by itself, or null when it is missing or is not a JSON object. */
async function readScanSidecar(filename: string): Promise<Record<string, unknown> | null> {
  const { meta, noSidecar } = await openScanSidecar(filename)
  return noSidecar ? null : meta
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function matrixFromMeta(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 16 || !value.every(item => typeof item === 'number' && Number.isFinite(item))) {
    return null
  }
  return [...value] as number[]
}

function geoPoseFromMeta(meta: Record<string, unknown>): GeoPose {
  return {
    lat: asNumber(meta['geoLat']),
    lng: asNumber(meta['geoLng']),
    altitudeM: asNumber(meta['geoAltitudeM']),
    bearing: asNumber(meta['geoBearing']),
    // The north that bearing counts from: 'true' only when the sidecar's `geoBearingReference` says so (the iOS shell's
    // Core Location heading); any other value, or none, is magnetic. None with no bearing. (The Memory push reads it.)
    bearingReference: asNumber(meta['geoBearing']) === null ? null : meta['geoBearingReference'] === 'true' ? 'true' : 'magnetic',
    accuracyM: asNumber(meta['geoAccuracy']),
    fixedAt: asString(meta['geoFixedAt']),
    address: asString(meta['geoAddress']),
    displayAddress: asString(meta['geoDisplayAddress']),
  }
}

async function readScanMeta(
  filename: string,
  index: SessionIndex,
): Promise<Record<string, unknown>> {
  return withSessionRecord(filename, (await openScanSidecar(filename)).meta, index)
}

/** `meta`, a scan's sidecar, with the record of the walk the scan came from under it. */
async function withSessionRecord(
  filename: string,
  meta: Record<string, unknown>,
  index: SessionIndex,
): Promise<Record<string, unknown>> {
  let session = await sessionForScan(index, SESSIONS_DIR, filename, meta)
  if (!session) return meta
  // The first walk finalized naming the scan (byGlb) may be another account's, from before finalize was checked, while a
  // later one is the scan's own: that one is read. A walk the sidecar names is the only one it is read with (sessionForScan).
  if (asString(meta['sessionId']) === null && isAnotherAccountsWalk(meta, session)) {
    session = [...index.bySessionId.values()].find((record) =>
      record['glbFilename'] === filename && !isAnotherAccountsWalk(meta, record)) ?? session
  }
  // A walk another account made is not this scan's (scan_owner.ts isAnotherAccountsWalk), though a link stored before
  // POST /upload-scan and finalize refused one names it. The scan takes nothing of the walk's record and names no walk, so
  // no Place, job or photo method reads the walk's frames through it: they all read the walk off this (listStoredScans).
  if (isAnotherAccountsWalk(meta, session)) {
    const own = { ...meta }
    delete own['sessionId']
    return own
  }
  return {
    ...session,
    ...meta,
    keyframeCount: asNumber(meta['keyframeCount']) ?? asNumber(session['keyframeCount']) ?? 0,
    qualitySummary: meta['qualitySummary'] ?? session['qualitySummary'] ?? null,
  }
}

function qualitySummaryFromMeta(meta: Record<string, unknown>): ScanQualitySummary | null {
  const embedded = meta['qualitySummary']
  if (embedded && typeof embedded === 'object') {
    const summary = embedded as Partial<ScanQualitySummary>
    if (typeof summary.coverageScore === 'number' && typeof summary.status === 'string') {
      const guidanceCodes = readCaptureGuidanceCodes(summary.guidanceCodes)
      return {
        coverageScore: summary.coverageScore,
        coverageText: summary.coverageText ?? coverageLabel(summary.coverageScore),
        pointCount: summary.pointCount ?? asNumber(meta['pointCount']) ?? 0,
        detectionCount: summary.detectionCount ?? asNumber(meta['detectionCount']) ?? 0,
        poseCount: summary.poseCount ?? asNumber(meta['poseCount']) ?? 0,
        keyframeCount: summary.keyframeCount ?? asNumber(meta['keyframeCount']) ?? 0,
        lowLightFrames: summary.lowLightFrames ?? asNumber(meta['qualityLowLightFrames']) ?? 0,
        driftEvents: summary.driftEvents ?? asNumber(meta['qualityDriftEvents']) ?? 0,
        reflectiveWarnings: summary.reflectiveWarnings ?? asNumber(meta['qualityReflectiveWarnings']) ?? 0,
        missingAreas: summary.missingAreas ?? asNumber(meta['qualityMissingAreas']) ?? 0,
        trackingLost: summary.trackingLost ?? false,
        status: summary.status === 'needs-rescan' || summary.status === 'needs-review' ? summary.status : 'ready',
        recommendations: Array.isArray(summary.recommendations)
          ? summary.recommendations.filter((item): item is string => typeof item === 'string')
          : asStringArray(meta['qualityRecommendations']),
        ...(guidanceCodes === undefined ? {} : { guidanceCodes }),
        capturedAt: summary.capturedAt ?? asString(meta['capturedAt']) ?? new Date().toISOString(),
        // Whether tracking was interrupted while the scan was recorded, and whether its cloud spans more than one stretch of it.
        ...frameEpochFieldsFromMeta(meta),
      }
    }
  }

  const coverage = asNumber(meta['qualityCoverageScore'])
  if (coverage === null) return null
  const pointCount = asNumber(meta['pointCount']) ?? 0
  const recommendations = asStringArray(meta['qualityRecommendations'])
  const status = asString(meta['qualityStatus'])
  return {
    coverageScore: coverage,
    coverageText: coverageLabel(coverage),
    pointCount,
    detectionCount: asNumber(meta['detectionCount']) ?? 0,
    poseCount: asNumber(meta['poseCount']) ?? 0,
    keyframeCount: asNumber(meta['keyframeCount']) ?? 0,
    lowLightFrames: asNumber(meta['qualityLowLightFrames']) ?? 0,
    driftEvents: asNumber(meta['qualityDriftEvents']) ?? 0,
    reflectiveWarnings: asNumber(meta['qualityReflectiveWarnings']) ?? 0,
    missingAreas: asNumber(meta['qualityMissingAreas']) ?? 0,
    trackingLost: false,
    status: status === 'needs-rescan' || status === 'needs-review'
      ? status
      : pointCount < 75 || coverage < 0.25 ? 'needs-rescan' : recommendations.length > 0 || coverage < 0.8 ? 'needs-review' : 'ready',
    recommendations,
    capturedAt: asString(meta['capturedAt']) ?? new Date().toISOString(),
    ...frameEpochFieldsFromMeta(meta),
  }
}

function coverageLabel(score: number): string {
  if (score < 0.25) return 'Low - rescan recommended'
  if (score < 0.55) return 'Partial - scan more surfaces'
  if (score < 0.80) return 'Good - review gaps'
  return 'Excellent'
}

function scanStatusFromQuality(meta: Record<string, unknown>): ScanManifestStatus {
  const quality = qualitySummaryFromMeta(meta)
  if (!quality) return 'ready'
  return quality.status
}

/** Bounded so a large scans directory cannot exhaust file descriptors. */
const SCAN_LIST_CONCURRENCY = 64

async function listStoredScans(): Promise<StoredScanInfo[]> {
  const names: string[] = []
  const listing = await fs.readdir(SCANS_DIR, { withFileTypes: true })
  const files = new Set(listing.filter((entry) => entry.isFile()).map((entry) => entry.name))
  for (const entry of listing) {
    if (!entry.isFile() || !entry.name.endsWith('.glb')) continue
    if (isDerivedScanFile(entry.name, files)) continue // .opt/.lodN artifacts aren't standalone scans
    names.push(entry.name)
  }

  // Once per call, not once per scan: this is what makes the listing linear.
  const index = await loadSessionIndex(SESSIONS_DIR)

  const scans: StoredScanInfo[] = []
  for (let i = 0; i < names.length; i += SCAN_LIST_CONCURRENCY) {
    const batch = await Promise.all(
      names.slice(i, i + SCAN_LIST_CONCURRENCY).map(async (filename) => {
        // A scan deleted between readDir and stat is simply gone from the
        // listing — it is not a reason to fail the whole call, and callers
        // like `readWorldUnlocked` treat a throw here as a world-load error.
        let stat: Stats
        try {
          stat = await fs.stat(`${SCANS_DIR}/${filename}`)
        } catch (err) {
          if (isNotFound(err)) return null
          throw err
        }
        const sidecar = await openScanSidecar(filename)
        return {
          filename,
          size: stat.size,
          uploadedAt: (stat.mtime ?? new Date()).toISOString(),
          ...sidecar,
          meta: await withSessionRecord(filename, sidecar.meta, index),
        }
      }),
    )
    // Batches are appended in order, so `scans` keeps the directory's listing order and the
    // stable sort below breaks uploadedAt ties exactly as it did before.
    scans.push(...batch.filter((scan): scan is StoredScanInfo => scan !== null))
  }

  scans.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
  return scans
}

/**
 * The stored scans a reader is shown: a scan whose deletion has been asked for is not one, also while that deletion waits
 * for a job to stop (C-01, server/scan_deletion.ts). `listStoredScans` itself lists every scan on disk, because a world's
 * refresh reads it and must not drop a row the deletion has not taken out yet.
 */
async function listedStoredScans(): Promise<StoredScanInfo[]> {
  return (await listStoredScans()).filter((scan) => !scanIsBeingDeleted(scan.filename))
}

function shouldIncludeInWorld(scan: StoredScanInfo): boolean {
  const geo = geoPoseFromMeta(scan.meta)
  return scan.size > 512
    || hasGeoPose(geo)
    || qualitySummaryFromMeta(scan.meta) !== null
    || asString(scan.meta['sessionId']) !== null
    || asNumber(scan.meta['pointCount']) !== null
    || asNumber(scan.meta['poseCount']) !== null
    || asNumber(scan.meta['detectionCount']) !== null
}

function scanNameFor(filename: string, meta: Record<string, unknown>): string {
  return asString(meta['scanName']) ?? filename.replace(/^\d+_/, '').replace(/\.glb$/, '')
}

function scanManifestFromStored(
  scan: StoredScanInfo,
  origin: GeoPose,
  index: number,
  slug: string,
  // How the world places a scan (server/world/world_origin.ts). Absent, the scan is placed as it always was.
  worldPlacement?: worldOrigin.WorldPlacementContext,
): ScanManifest {
  const geoPose = geoPoseFromMeta(scan.meta)
  const scanId = scanIdFor(scan.filename)
  const qualitySummary = qualitySummaryFromMeta(scan.meta)
  const placement = placeScanTransform(origin, geoPose, index)
  const translation = placement.translation
  const projectTransform = matrixFromMeta(scan.meta['projectTransform'])
  // A world that declares the right-handed scene places by ADR 0015; a world that declares z north is placed as it always was.
  const put = worldOrigin.placeStoredScan(worldPlacement, scan.meta, geoPose, projectTransform, placement, index)
  // Project calibration is an indoor transform derived from persistent AR
  // references. It takes precedence over metre-scale-inaccurate GPS/compass.
  const localToWorld = put.matrix ?? projectTransform
    ?? composeYUpTransform(translation, geoPose.bearing, 1)

  return {
    scanId,
    projectId: scanProjectId(scan.meta),
    areaId: asString(scan.meta['areaId']),
    sessionId: asString(scan.meta['sessionId']),
    filename: scan.filename,
    name: scanNameFor(scan.filename, scan.meta),
    glbUrl: `/scans/${encodeURIComponent(scan.filename)}`,
    metadataUrl: `/scans/${encodeURIComponent(scan.filename.replace(/\.glb$/, '.json'))}`,
    geoPose,
    localToWorld,
    accuracyM: geoPose.accuracyM,
    geoDistanceM: put.geoDistanceM,
    ...(put.geoOutlier ? { geoOutlier: true } : {}),
    ...put.stamps,
    // Already written into the upload sidecar (src/export/gltf.ts); surfaced here so
    // the editor can tell whether this scan's local origin is a real marked physical
    // point worth rendering an anchor for, vs. just wherever AR tracking booted, and
    // how well its calibration measured. The tier and status come from the flat
    // summaries, the measurements from the nested record `src/export/gltf.ts` has always
    // written, so this works for scans already on disk (server/calibration_fields.ts).
    ...calibrationFromMeta(scan.meta),
    // The five evidence fields (frame generation, check, fit) are keys here whether or not the sidecar has them:
    // refreshWorldScans lays this over the stored row, and a key left off would leave a value the sidecar no longer gives.
    ...calibrationEvidenceFromMeta(scan.meta),
    // Set when the upload's transform was set aside (sanitiseUploadMetadata), so the scan sits by GPS or the grid.
    ...rejectedTransformField(scan.meta),
    // The origin's floor height: the nested calibration record `src/export/gltf.ts` writes (wave 12), or the flat key the
    // `splat-align` job keeps when it replaces that record (server/calibration_fields.ts).
    calibrationGroundY: calibrationGroundYFromMeta(scan.meta),
    capturedAt: asString(scan.meta['capturedAt']) ?? asString(scan.meta['exportedAt']) ?? scan.uploadedAt,
    pointCount: asNumber(scan.meta['pointCount']),
    detectionCount: asNumber(scan.meta['detectionCount']),
    // The unit the AR session ran in, when the sidecar names one (src/world/scale-mode.ts).
    ...calibrationScaleFromMeta(scan.meta),
    layerIndex: defaultLayerIndex(scan.meta),
    frameSetUrl: asString(scan.meta['sessionId'])
      ? `/worlds/${encodeURIComponent(safeSlug(slug))}/frames/${encodeURIComponent(scanId)}`
      : undefined,
    // How it was made, for the phone's Room page (server/scan_source_fields.ts).
    ...scanSourceFromMeta(scan.meta),
    qualitySummary,
    status: scanStatusFromQuality(scan.meta),
  }
}

/**
 * Register (or reuse) a session-backed scan in `world` for a capture session
 * that has no uploaded .glb — the video-ingest path. The synthetic filename
 * `<sessionId>.glb` never lands on disk; `refreshWorldScans` preserves scans
 * whose filename isn't among the stored .glb files (see the `if (!storedScan)
 * return scan` guard), so this entry persists across world reloads. Downstream
 * job runners derive `base = filename.replace(/\.glb$/, '')` = the sessionId,
 * so all sidecars (.splat.ply, .interactions.json, …) key off the session.
 */
function registerSessionScan(
  world: WorldProject,
  sessionId: string,
  scanName: string | undefined,
  frameCount: number,
  // 'person-capture' is a scan whose subject is a person rather than a place.
  // It shares the session-backed scan shape — a capture is still a capture —
  // but carries no place geometry, so the editor can tell the two apart.
  // 'station-dome' is a tripod-and-gimbal capture: several dome sweeps from
  // fixed spots, with no AR pose at all. Same session-backed shape as the
  // ingest sources — it differs only in where the parallax came from, which
  // matters for diagnosing a failed solve, not for anything downstream.
  source: ScanSource = 'video-ingest',
  projectId: string | null = null,
  areaId: string | null = null,
  /** What only the upload knows: that a distance was measured with it and how many blurry photos it left out. */
  taken: { measured?: true; droppedBlurry?: number } = {},
  /** Given the write of the sidecar, which the call does not wait for, for a caller that must. */
  onSidecarWrite?: (write: Promise<void>) => void,
  frameTags?: QuestFrameTags[],
  sessionOwner?: ScanOwner | null,
): ScanManifest {
  const filename = `${sessionId}.glb`
  const existing = world.scans.find(s => s.filename === filename || s.sessionId === sessionId)
  const meta: Record<string, unknown> = {
    sessionId,
    source,
    keyframeCount: frameCount,
    projectId,
    areaId,
    ...(taken.measured ? { measured: true } : {}),
    ...(taken.droppedBlurry ? { droppedBlurry: taken.droppedBlurry } : {}),
    ...(scanName ? { scanName } : {}),
    ...(frameTags?.length ? { frameTags } : {}),
    ...(sessionOwner ? { owner: sessionOwner } : {}),
  }
  if (existing) {
    // A finalize retry may bring a backfill. Keep every other sidecar field (including its current Place),
    // never change a different scan that names this session, and finish the write before releasing the session lock.
    if (frameTags && existing.filename === filename && onSidecarWrite) {
      onSidecarWrite((async () => {
        const path = scanMetaPath(filename)
        const previous = await readScanSidecar(filename)
        if (!previous || previous['sessionId'] !== sessionId || scanIsBeingDeleted(filename)) return
        const { frameTags: old, ...fields } = previous
        if (JSON.stringify(old) === JSON.stringify(meta['frameTags'])) return
        await writeJsonAtomic(path, { ...fields, ...(frameTags.length ? { frameTags } : {}) })
      })().catch(err => console.warn(`[session] frame tag update failed (${errorKind(err)})`)))
    }
    return existing
  }
  const stored: StoredScanInfo = {
    filename,
    size: 0,
    uploadedAt: new Date().toISOString(),
    meta,
  }
  // `${sessionId}.glb` is a synthetic filename that never lands on disk (see
  // scan_id.ts) — refreshWorldScans() only reconciles against `stored.meta`
  // for scans it finds on disk, so nothing else ever persists this Place
  // assignment anywhere durable. Write it directly so any later reader of
  // scanMetaPath(filename) for this session (e.g. thing-correspondence) sees
  // the Place the user actually picked instead of defaulting to none. Best
  // effort: this metadata is supplementary, not required for the response.
  const write = writeJsonAtomic(scanMetaPath(filename), meta).then(() => SCANS.made(filename)).catch((err) => {
    console.error(`[worlds] failed to persist ingest metadata for ${filename}:`, err)
  })
  onSidecarWrite?.(write)
  const manifest = scanManifestFromStored(stored, world.originGeoPose, world.scans.length, world.shareSlug, worldPlacing.context(world, worldOrigin.placeFactsFromWorld(world)))
  // A session-backed scan has no geometry yet: `<sessionId>.glb` is synthetic and only
  // becomes a real file if a reconstruction job later writes one. Saying `ready` here
  // claims something that has not happened — and when reconstruction is skipped (no
  // lingbot_map worker installed, the common local case) it never happens at all, so the
  // editor fetches the advertised glbUrl and shows the user a raw
  // `responded with 404: Not Found` per scan. Observed 2026-08-24 with three photo-ingest
  // sessions. `processing` is the honest state: ingested, awaiting geometry.
  manifest.status = 'processing'
  world.scans.push(manifest)
  return manifest
}

// A signed-in account receives only its own share links, up to the role it holds without a URL token.
// Never turn a borrowed owner link into permanent owner authority for another account.
async function worldWithLinks(world: WorldProject, caller: WorldCaller): Promise<WorldProject> {
  const account = caller.accountOwner
  if (!account || !caller.account) return world
  const roles = shareableRoles({ ...caller, member: null }, true)
  const missing = (w: WorldProject) => {
    const active = linkTokensByRole(w, account)
    return roles.filter(role => !active.has(role))
  }
  if (!missing(world).length) return world
  return withWorldLock(world.shareSlug, async () => {
    const current = await readWorldUnlocked(world.shareSlug, false)
    const needed = missing(current)
    if (needed.length) {
      current.members.push(...createWorldMembers(account).filter(m => needed.includes(m.role)))
      await writeWorldUnlocked(current)
    }
    return current
  })
}

function createWorldMembers(account?: ScanOwner): WorldMember[] {
  const now = new Date().toISOString()
  return (['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const).map((role) => ({
    ...(account ? { createdBy: account, accountLink: true as const } : {}),
    memberId: `${role}-${crypto.randomUUID()}`,
    role,
    token: `${role}-${crypto.randomUUID()}`,
    createdAt: now,
    expiresAt: null,
  }))
}

/**
 * Writes `value` as JSON to `path` so that a reader never sees a half-written file: the text goes to a temporary file in
 * the same directory and is renamed over `path`, which is atomic on one filesystem. `fs.writeFile` on the path
 * itself truncates it first, and a read that lands in that gap sees an empty file. A scan whose sidecar is read so has
 * no name, no Place and no account for that read; a world keeps the row it has of it (`recordSaysNothing`), but ADR 0011
 * hands what was made of a scan over to the Place the scan went to, which needs the sidecar to be whole while it is read.
 */
async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`
  try {
    // No indent: a sidecar holds what a phone sent, and an indent grows with its nesting (sanitiseUploadMetadata's `printed`).
    await fs.writeFile(tmp, JSON.stringify(value))
    await replaceFile(tmp, path)
  } catch (err) {
    await fs.rm(tmp).catch(() => {})
    throw err
  }
}

/**
 * Atomic single write of a world file. Atomic is not the same as isolated —
 * this must only be called from inside a `withWorldLock(slug, …)` critical
 * section (i.e. from `loadWorld`/`updateWorld`/`mutateWorldFiles`), or a
 * concurrent cycle holding an older snapshot can overwrite what it saves.
 * See `world_lock.ts`.
 */
async function writeWorldUnlocked(world: WorldProject): Promise<void> {
  if (world.homeLinks?.length) {
    const active = new Set(world.scans.map(s => s.scanId))
    world.homeLinks = world.homeLinks.filter(link => active.has(link.earlierScan) && active.has(link.laterScan))
  }
  if (world.sceneGraph) world.sceneGraph = pruneSceneGraph(world.sceneGraph, new Set(world.scans.map(s => s.scanId)))
  world.updatedAt = new Date().toISOString()
  const tmp = `${worldPath(world.shareSlug)}.${crypto.randomUUID()}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(world, null, 2))
    await replaceFile(tmp, worldPath(world.shareSlug))
  } catch (err) {
    // A write that failed leaves no copy of the whole world behind: no deletion path would look for it.
    await fs.rm(tmp).catch(() => {})
    throw err
  }
}

/** Placement in a Place's world (server/world/world_origin.ts), closed over what this file owns. */
const worldPlacing = worldOrigin.createWorldPlacing({
  loadProjects,
  warn: (message) => console.warn(message),
  maxRadiusM: WORLD_SCAN_MAX_RADIUS_M,
  geoPoseFor: geoPoseFromMeta,
  matrixFor: matrixFromMeta,
})

async function synthesizeWorld(slug: string, projectId: string | null = null): Promise<WorldProject> {
  const stored = (await listStoredScans()).filter(scan => scan.noSidecar !== 'unreadable')
  const included = stored
    .filter(scan => shouldIncludeStoredScanInWorld(projectId, scan, shouldIncludeInWorld))
    .slice(0, 24)
  // The legacy default world can offer a few stored scans before any project
  // exists: those too slight to pass `shouldIncludeInWorld`. Like a named
  // project's world, it never borrows a scan filed under a project. It used to
  // take up to 8 of them when every stored scan was filed, and its keys read them.
  const unfiled = stored.filter(scan => scanProjectId(scan.meta) === null)
  const source = included.length > 0 || projectId !== null ? included : unfiled.slice(0, 8)
  const now = new Date().toISOString()
  const project = projectId === null ? null : (await loadProjects()).find(item => item.projectId === projectId) ?? null
  const projectName = project?.name ?? null
  const place = worldPlacing.factsOfProject(project)
  // A new world is the right-handed scene (ADR 0015): its origin is the Place's georeference, else its best located scan.
  const originGeoPose = worldOrigin.worldOriginOrNone(worldOrigin.resolveWorldOrigin(place.georeference, source.map(scan => ({ geoPose: geoPoseFromMeta(scan.meta) }))))
  const world: WorldProject = {
    worldId: `world-${safeSlug(slug)}`,
    name: projectName ?? (slug === 'default' ? 'Default World Scan' : slug.replace(/-/g, ' ')),
    shareSlug: safeSlug(slug),
    projectId,
    originGeoPose,
    localFrame: {
      type: 'ENU_Y_UP',
      origin: originGeoPose,
      units: 'meters',
      axes: { x: 'east', y: 'up', z: 'south' },
    },
    ...(place.georeference ? { georeference: place.georeference, georefVersion: place.georefVersion } : {}),
    scans: [],
    things: [],
    thingObservations: [],
    members: signInEnabled(scanAuthCfg) ? [] : createWorldMembers(),
    comments: [],
    jobs: [],
    editPatches: [],
    createdAt: now,
    updatedAt: now,
  }
  const placing = worldPlacing.context(world, place)
  world.scans = source.map((scan, i) => scanManifestFromStored(scan, originGeoPose, i, slug, placing))
  await standScansClear(world, new Map(source.map((scan) => [scan.filename, scan])), () => true)
  // Every row here was just built from its sidecar, so it is at the placement the sidecar gives: stamp it, so the first read of a new world can already reset.
  stampFirstSightPlacements(world, () => undefined)
  await writeWorldUnlocked(world)
  return world
}

/**
 * Apply a mutator to every stored world file; returns how many were updated.
 * Each file's read-modify-write runs inside that slug's lock, so it can't
 * clobber (or be clobbered by) a concurrent `updateWorld` on the same world.
 * The lock key comes from the filename — the same name the read below uses —
 * which is `world.shareSlug` for every world this server writes.
 *
 * A world that cannot be changed is warned of and left, and the pass goes on:
 * a world that is read for its jobs must not stop the others being read. A
 * caller that is taking something out of the worlds (`strict`: the deletion of a
 * scan) cannot go on as if it had: it is thrown, after the pass, with a message
 * that names no path, so a world that still holds what was to be removed is
 * never answered with a success. A file that is not JSON, or is JSON of no
 * world's shape, is not a world a scan can be taken out of, and a world that
 * has gone since the listing is not one to change: none of them is a failure.
 * What is one is a world that could not be read or written.
 */
async function mutateWorldFiles(
  mutator: (world: WorldProject) => boolean | Promise<boolean>,
  options: { strict?: boolean } = {},
): Promise<number> {
  const names: string[] = []
  try {
    for (const entry of await fs.readdir(WORLDS_DIR, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) names.push(entry.name)
    }
  } catch (error) {
    // The worlds directory may be empty (not there yet). A listing that failed for another reason has looked at no world.
    if (options.strict && !(isNotFound(error))) throw error
  }

  let updated = 0
  let failed = 0
  for (const name of names) {
    try {
      const changed = await withWorldLock(safeSlug(name.replace(/\.json$/, '')), async () => {
        const world = JSON.parse(await fs.readFile(`${WORLDS_DIR}/${name}`, 'utf8')) as WorldProject
        if (!await mutator(world)) return false
        await writeWorldUnlocked(world)
        return true
      })
      if (changed) updated += 1
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError || isNotFound(error))) failed += 1
      console.warn(`[world] Could not mutate ${name}:`, error)
    }
  }
  if (options.strict && failed > 0) throw new Error(`${failed} world file${failed === 1 ? '' : 's'} could not be changed`)
  return updated
}

/**
 * Takes out of `world` what only scans it no longer holds saw (pruneThingsToScans in server/thing_match.ts): their sightings,
 * the Things no other scan saw (and a Thing's patches with it), and what the Things that stay took from them. A scan is held
 * under the id its row has and the one an older build gave it (legacyScanId), the pair a scan's sightings are filed under.
 *
 * Deleting a scan used to leave its sightings in the file, where they went on being the Things' positions, last-seen scan,
 * facts and description, and the thing correspondence job read them back in every time it ran. Every way a scan leaves a world
 * calls this: the delete, a delete of all, and `refreshWorldScans`, which also covers a file that went from disk, a scan filed
 * under another Place, and a world that still holds what an earlier build left. Returns whether anything went. The caller writes
 * the world, under its lock (ADR 0004).
 */
function dropWhatGoneScansSaw(world: WorldProject): boolean {
  const held = new Set(world.scans.flatMap(scan => [scan.scanId, legacyScanId(scan)]))
  const pruned = pruneThingsToScans(world, held)
  if (!pruned.changed) return false
  world.things = pruned.things
  world.thingObservations = pruned.observations
  dropThingPatches(world, pruned.droppedThingIds)
  return true
}

/**
 * A scan sent again for its capture session (server/world/scan_replace.ts) may no longer list a tag the copy it replaced
 * had: one deleted on the headset before the resave. What Things took from that tag goes with it, as what a deleted scan saw
 * does (dropWhatGoneScansSaw), but only once the replacement can no longer be taken back, since a take-back brings the tag
 * back. A scan never sent again is left as it is. Returns whether anything went.
 */
function dropWhatResavesDropped(world: WorldProject, metaOf: (filename: string) => Record<string, unknown> | undefined): boolean {
  // The sightings a resaved scan still lists, as thingLikesForScan files them, under each id its row has had.
  const listed = new Map<string, Set<string>>()
  for (const scan of world.scans) {
    const meta = metaOf(scan.filename)
    const detections = meta?.['detections']
    if (!(Number(meta?.['replacements']) > 0) || !Array.isArray(detections) || scanReplacements.isKept(scan.filename)) continue
    for (const scanId of [scan.scanId, legacyScanId(scan)]) {
      listed.set(scanId, new Set(detections.map((detection) => `${scanId}:${(detection as { objectId?: unknown } | null)?.objectId}:lod`)))
    }
  }
  if (listed.size === 0) return false
  const pruned = pruneThingSightings(world, (sighting) => listed.get(sighting.scanId)?.has(sighting.targetId) ?? true)
  if (!pruned.changed) return false
  world.things = pruned.things
  world.thingObservations = pruned.observations
  dropThingPatches(world, pruned.droppedThingIds)
  return true
}

/** A person's edits of a Thing go with the Thing: a patch of scope `thing` that names a Thing no longer in the world is no edit of anything. */
function dropThingPatches(world: WorldProject, thingIds: readonly string[]): void {
  if (thingIds.length === 0) return
  const gone = new Set(thingIds)
  world.editPatches = (world.editPatches ?? []).filter(patch => !(patch.scope === 'thing' && gone.has(patch.targetId)))
}

async function removeScanFromWorlds(filename: string): Promise<number> {
  // Derived, not looked up from a single shared value: the scan row is about
  // to be filtered out, and this must also work for a world whose entry was
  // already pruned. `patch.scanId` used to be compared against `filename`
  // here — a scanId is never a filename, so that arm never matched and
  // scan-scoped patches outlived the scan they described.
  const removedScanId = scanIdFor(filename)
  return mutateWorldFiles((world) => {
    // mutateWorldFiles reads the world raw — no refreshWorldScans pass — so a
    // job/patch here can still name the LEGACY id if this scan's row was
    // renamed by a GET that ran before this delete (refreshWorldScans's own
    // self-heal) but this particular reference was part of a collision that
    // self-heal correctly left alone (see the count guard there). Matching
    // only `removedScanId` would leave such a reference behind — recompute
    // the legacy id from the row still in `world.scans`, before it's filtered
    // out below, and match either.
    const removedRow = world.scans.find(scan => scan.filename === filename)
    const removedLegacyScanId = removedRow ? legacyScanId(removedRow) : null
    const isRemovedScanId = (scanId: string | undefined): boolean =>
      scanId === removedScanId || (removedLegacyScanId !== null && scanId === removedLegacyScanId)

    const before = { scans: world.scans.length, comments: (world.comments ?? []).length, jobs: world.jobs.length }
    world.scans = world.scans.filter(scan => scan.filename !== filename)
    const lostRow = world.scans.length !== before.scans
    const forgotten = forgetGoneScans(world)
    // The scan's own patches go. A Thing's patch made while this scan was selected stays while another scan still sees
    // the Thing, without this scan's id in it (server/world/scan_removal_patches.ts). Only this scan's observations and
    // those of the scans still here count, under either id a row may have given them: a world file an earlier build wrote
    // can still hold the observations of a scan deleted before, which are not sightings.
    const heldScanIds = new Set(world.scans.flatMap(scan => [scan.scanId, legacyScanId(scan)]))
    const observations = (world.thingObservations ?? [])
      .filter(observation => isRemovedScanId(observation.scanId) || heldScanIds.has(observation.scanId))
    const patches = patchesAfterScanRemoval(world.editPatches, observations, { filename, isRemovedScanId })
    world.editPatches = patches.patches
    // After the patches, which count the sightings of the scan being deleted. Its sightings go from the file with it, and
    // every Thing that lost one is made again from the sightings it has left.
    const droppedSightings = dropWhatGoneScansSaw(world)
    world.comments = (world.comments ?? []).filter(comment => !isRemovedScanId(comment.scanId ?? undefined))
    world.jobs = world.jobs.filter(job => {
      if (!job.scanId) return true
      // Explicit, rather than relying on the survivor scan below: while ids
      // collided, a sibling sharing the removed scan's id kept its jobs alive.
      if (isRemovedScanId(job.scanId)) return false
      // The survivor rule is for the world the row was taken out of, which is written because of it. A world that held no row
      // of this scan can hold the finished jobs of other scans it has no row of yet (a hand-over brings a scan's jobs before
      // the world builds its row), and a request for one scan is not the request to drop them.
      return !lostRow || world.scans.some(scan => scan.scanId === job.scanId)
    })
    // Whatever was taken out is written back, not only a row: a world a scan was moved out of holds no row of it, and may
    // hold the placement ADR 0011 keeps for it, which names the scan and has to go with it.
    return lostRow
      || forgotten
      || patches.changed
      || droppedSightings
      || (world.comments ?? []).length !== before.comments
      || world.jobs.length !== before.jobs
  }, { strict: true })
}

async function removeAllScansFromWorlds(): Promise<number> {
  return mutateWorldFiles((world) => {
    const hadScans = world.scans.length > 0
    const before = { patches: world.editPatches.length, comments: (world.comments ?? []).length, jobs: world.jobs.length }
    world.scans = []
    const forgotten = forgetGoneScans(world)
    world.jobs = world.jobs.filter(job => !job.scanId)
    if (hadScans) {
      world.editPatches = world.editPatches.filter(patch => patch.scope === 'world')
      world.comments = []
      // A georeferenced world's origin is the Place's georeference, which deleting scans does not touch: it stays.
      if (!world.georeference) {
        world.originGeoPose = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
        world.localFrame.origin = world.originGeoPose
      }
    } else {
      // A world with no row left (one every scan was moved out of, or one they were moved into before their rows were built) is
      // not a world that held scans, and what it keeps of its own (a note on the whole Place, a Thing's relabel) stays. What it
      // holds of the scans that are gone does not: the placement a move kept, the notes a move handed over, the comments on a scan.
      world.editPatches = world.editPatches.filter(patch => patch.scope !== 'scan' && patch.scanId == null)
      world.comments = (world.comments ?? []).filter(comment => comment.scanId == null)
    }
    // No scan is held, so no Thing a scan saw stays; a Thing a person placed does.
    const droppedSightings = dropWhatGoneScansSaw(world)
    // Written back whenever something was taken out, and not only when a row was: see removeScanFromWorlds.
    return hadScans
      || forgotten
      || droppedSightings
      || world.editPatches.length !== before.patches
      || (world.comments ?? []).length !== before.comments
      || world.jobs.length !== before.jobs
  }, { strict: true })
}

/** A world route named a world that has no file and that a read may not create (F-03). app.onError answers 404. */
class WorldNotFoundError extends Error {
  constructor() {
    super('World not found')
    this.name = 'WorldNotFoundError'
  }
}

/**
 * POST /worlds/:slug/jobs asked for a new job in a world that already holds `JOB_REQUEST_MAX_WAITING` waiting ones.
 * Thrown inside `updateWorld`, so the world file is not written. app.onError answers 503 with Retry-After.
 */
class JobQueueFullError extends Error {
  constructor() {
    super('Too many jobs are waiting in this world')
    this.name = 'JobQueueFullError'
  }
}

/**
 * Read a world, or synthesize it when `create` (the default) and it has no file. Unlocked, and it can itself write — via
 * `refreshWorldScans` — so callers must hold that slug's lock: use `loadWorld` to read, `updateWorld` to
 * read-modify-write. With `create: false` a missing world is a `WorldNotFoundError` and nothing is written.
 */
async function readWorldUnlocked(slug: string, create = true): Promise<WorldProject> {
  const safe = safeSlug(slug)
  try {
    const world = JSON.parse(await fs.readFile(worldPath(safe), 'utf8')) as WorldProject
    ensureWorldProjectCollections(world)
    await refreshWorldScans(world)
    return world
  } catch (err) {
    // Only "there is no world file yet" may synthesize. A bare catch also
    // swallowed transient I/O errors from `refreshWorldScans` (which touches
    // disk on every read), and since `updateWorld` writes whatever this
    // returns back over the real file, one such error permanently replaced
    // every thing, observation and comment with synthesizeWorld's empty
    // collections. Anything else rethrows and surfaces as a 500.
    if (!(isNotFound(err))) throw err
    if (!create) throw new WorldNotFoundError()
    return synthesizeWorld(safe)
  }
}

/**
 * The world a `/worlds/:slug/...` request names, or null when there is none (F-03). A request never creates a world,
 * because a new world's file holds new member tokens and the rows of the scans it took in: POST /worlds is the way to
 * make one. The two worlds that have always been built on first read still are:
 *   - `default`, the world every install starts with;
 *   - `project-<id>` of a Place in the registry, built with its projectId the way GET /projects/:id/world builds it,
 *     so it takes only that Place's scans.
 * An existing world is read as before (the open read on an install without strict auth stays).
 */
async function findWorld(slug: string): Promise<WorldProject | null> {
  const safe = safeSlug(slug)
  try {
    return await withWorldLock(safe, () => readWorldUnlocked(safe, false))
  } catch (err) {
    if (!(err instanceof WorldNotFoundError)) throw err
  }
  if (safe === 'default') return await loadWorld('default')
  const place = (await loadProjects()).find((project) => projectWorldSlug(project.projectId) === safe)
  return place ? await loadProjectWorld(place.projectId) : null
}

/**
 * Every world on disk as GET /scan-locations lists it, by slug: read, and never written. Not through `findWorld`, the read of
 * GET /worlds/:slug: its refresh (`refreshWorldScans`) writes the world back whenever anything in it changed, and hands rows over
 * to other worlds, so a phone opening its history map would rewrite every world. Each file is read as it is stored, as GET /worlds
 * reads them, and what the listing reads that the refresh would bring up to date is worked out on that copy, in memory: the rows
 * placed again under the Place's georeference when the Place has another version (`applyPlaceGeoreference`), and the names people
 * gave the scans folded (`settleScanDetails`). No lock is taken: a world file is replaced whole, by a rename
 * (`writeWorldUnlocked`), so a read sees one version or the next. What else a refresh does waits for the world's next
 * GET /worlds/:slug: a scan a world has not taken in yet is shown from its sidecar's capture fix until then. A world that cannot
 * be read is left out and said so.
 */
async function worldsForScanLocations(): Promise<WorldProject[]> {
  const slugs: string[] = []
  try {
    for (const entry of await fs.readdir(WORLDS_DIR, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) slugs.push(entry.name.replace(/\.json$/, ''))
    }
  } catch { /* no worlds folder yet: no worlds */ }
  if (slugs.length === 0) return []
  const metaByFilename = new Map((await listStoredScans()).map((scan) => [scan.filename, scan.meta]))
  const placement = worldPlacing.host((filename) => metaByFilename.get(filename))
  const worlds: WorldProject[] = []
  for (const slug of slugs.sort()) {
    try {
      const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
      ensureWorldProjectCollections(world)
      // With the Places registry unread this moment, the world's own copy stands, as in a refresh.
      const place = await worldPlacing.factsOfWorld(world)
      if (place) worldOrigin.applyPlaceGeoreference(world, place, placement)
      settleScanDetails(world)
      worlds.push(world)
    } catch (err) {
      // A world deleted since the folder was listed is no world.
      if (!isNotFound(err)) console.warn(`[worlds] ${slug} could not be read for the scan locations:`, err)
    }
  }
  return worlds
}

/** What a `/worlds/:slug` route answers for a world that does not exist. */
const WORLD_NOT_FOUND = { error: 'World not found. POST /worlds creates one.' }

/** Read a world under its lock — a snapshot no in-flight cycle is mid-write on. */
function loadWorld(slug: string): Promise<WorldProject> {
  return withWorldLock(safeSlug(slug), () => readWorldUnlocked(slug))
}

function projectWorldSlug(projectId: string): string {
  return safeSlug(`project-${projectId}`)
}

/**
 * Whether `slug` is a name only the server makes a world under: `default` or a Place's own world, `project-<id>`
 * (`projectWorldSlug`). Both are built on their first read (`findWorld`), with tokens that answer to nobody.
 * POST /worlds refuses them.
 */
function isServerWorldSlug(slug: string): boolean {
  return slug === 'default' || slug.startsWith('project-')
}

/**
 * Each project receives an independent world manifest. This prevents the
 * desktop viewer from blending scans, patches, and jobs across places.
 */
function loadProjectWorld(projectId: string): Promise<WorldProject> {
  const slug = projectWorldSlug(projectId)
  return withWorldLock(slug, async () => {
    try {
      const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
      ensureWorldProjectCollections(world)
      if (world.projectId !== projectId) return await synthesizeWorld(slug, projectId)
      await refreshWorldScans(world)
      return world
    } catch (err) {
      // Same narrowing as `readWorldUnlocked`, for the same reason: only a
      // missing file may synthesize over a project's stored world.
      if (!(isNotFound(err))) throw err
      return synthesizeWorld(slug, projectId)
    }
  })
}

/**
 * The one way to change a world on disk: load, mutate, save, all inside that
 * slug's lock, so two concurrent cycles serialize instead of one silently
 * overwriting the other (`world_lock.ts` explains what that cost us).
 *
 * The write is unconditional — a mutator can't forget to persist what it
 * changed, which is the failure mode this whole helper exists to remove. Do
 * only world-file work inside `mutate`: broadcasts, pump enqueues, and any
 * long-running worker call belong outside it, after the lock is released.
 * `mutate` must not call `loadWorld`/`updateWorld` for the same slug (the
 * lock is not reentrant); it gets the live `world` object already.
 *
 * Returns the saved world alongside whatever `mutate` returned, so a caller
 * that needs both (a created job plus `world.shareSlug`, say) gets them from
 * one cycle.
 */
async function updateWorld<T>(
  slug: string,
  mutate: (world: WorldProject) => T | Promise<T>,
  /** `create: false` for a route that found the world first: a world gone since is a 404, not a new world. */
  opts: { create?: boolean } = {},
): Promise<{ world: WorldProject; value: T }> {
  return await withWorldLock(safeSlug(slug), async () => {
    const world = await readWorldUnlocked(slug, opts.create ?? true)
    const value = await mutate(world)
    await writeWorldUnlocked(world)
    return { world, value }
  })
}

/** Per-slug memo of the last logged stale-entry count, so the warn does not repeat. */
const lastPruneSkipLogged = new Map<string, number>()

/**
 * Whether a stored scan says nothing now about the Place it is filed in: its sidecar could not be read this time, or a Place's
 * scan has none (filing it there wrote one, so it is on its way back, as in a restore). That is not a scan filed under no Place:
 * its row stays in the world as it is, with what was made of it, until its record says where it belongs.
 */
function recordSaysNothing(world: WorldProject, scan: StoredScanInfo): boolean {
  return scan.noSidecar === 'unreadable' || (scan.noSidecar === 'missing' && !!world.projectId && scanProjectId(scan.meta) === null)
}

/** A scan's floor in its own frame, from its points, or null when its file has none to read. */
async function scanFloorSpan(filename: string): Promise<FloorSpan | null> {
  try {
    const bytes = await scanGlbBytesForExport(filename)
    const box = bytes && percentileBox(collectPointPositions(await readScanGlb(bytes), 20_000).positions)
    return box ? [box.min[0], box.max[0], box.min[2], box.max[2]] : null
  } catch (err) {
    console.warn(`[worlds] could not read the size of ${filename}:`, err)
    return null
  }
}

/** Stands the world's scans on the grid clear of each other (server/world/grid_clear.ts). */
function standScansClear(world: WorldProject, onDisk: ReadonlyMap<string, StoredScanInfo>, joined: (filename: string) => boolean): Promise<boolean> {
  return standGridScansClear(world, {
    unseen: (scan) => joined(scan.filename) || !onDisk.has(scan.filename),
    spanOf: async (scan) => onDisk.has(scan.filename) ? await scanFloorSpan(scan.filename) : undefined,
  })
}

async function refreshWorldScans(world: WorldProject): Promise<void> {
  ensureWorldProjectCollections(world)
  // A derived file is never a scan (isDerivedScanFile). Until wave 14 LingBot-Map's `.lingbot.glb` was listed as one, so
  // a world may hold a row for it, and the notes and comments that name that row. They go here, before the prune below:
  // the file is not on the scan listing any more, and a row missing from the listing would hold the prune guard shut
  // for every other scan of this world (world_prune.ts, `listing-thinner-than-manifest`).
  let changed = dropDerivedFileRows(world)
  const stored = await listStoredScans()
  const storedByFilename = new Map(stored.map(scan => [scan.filename, scan]))
  // No world counts or takes a scan whose sidecar could not be read: nothing says whose it is.
  const readable = stored.filter(scan => scan.noSidecar !== 'unreadable')
  const existingScanFilenames = new Set(world.scans.map(scan => scan.filename))
  // The Place's georeference and what a world does with it (server/world/world_origin.ts). When the registry cannot be read this
  // moment the world's own copy stands and nothing is placed again.
  const loadedPlace = await worldPlacing.factsOfWorld(world)
  const place = loadedPlace ?? worldOrigin.placeFactsFromWorld(world)
  const placement = worldPlacing.host((filename) => {
    const scan = storedByFilename.get(filename)
    return scan && !recordSaysNothing(world, scan) ? scan.meta : undefined
  })

  // Reconcile against disk: a scan whose .glb has gone (deleted out of band, or a
  // storage reset that never reached this manifest) must not survive here — the
  // editor would keep fetching it and render a 404 row per stale entry, and the
  // manifest would grow without bound. Deletions through DELETE /scans do prune
  // via removeScanFromWorlds(); this is the self-heal for everything else.
  //
  // Guarded by pruneScansMissingFromDisk(): the manifest is the durable record
  // and scans/ is the volatile side, so a listing thinner than the manifest is
  // read as a stale directory rather than as 250-odd deletions. world_prune.ts
  // documents the incident this guard exists for.
  // The count is this world's own scans, not every Place's: other Places filling the directory must
  // not let this manifest be pruned.
  const prune = pruneScansMissingFromDisk(
    world.scans,
    new Set(storedByFilename.keys()),
    eligibleOnDiskForWorld(world.projectId ?? null, readable, shouldIncludeInWorld, existingScanFilenames),
  )
  if (prune.pruned > 0) {
    world.scans = prune.scans
    changed = true
    console.log(`[worlds] pruned ${prune.pruned} scan entr${prune.pruned === 1 ? 'y' : 'ies'} with no .glb on disk`)
  } else if (prune.skipped && prune.missing > 0 && lastPruneSkipLogged.get(world.worldId) !== prune.missing) {
    // Not an error — the manifest is intact and the editor shows these as stale
    // rows. Logged because it is also how a lost scans/ dir announces itself,
    // but only when the count changes: refreshWorldScans() runs on every
    // GET /worlds/:slug and the editor polls, so an unconditional warn floods
    // the log with the same line and buries real errors.
    lastPruneSkipLogged.set(world.worldId, prune.missing)
    console.warn(
      `[worlds] kept ${prune.missing} scan entr${prune.missing === 1 ? 'y' : 'ies'} with no .glb on disk `
      + `(${prune.skipped}) — refusing to prune against a listing of ${stored.length}`,
    )
  }

  // Ids currently on disk, counted before any renames below touch them — the
  // only way to tell an unambiguous rename from one still tangled in a
  // not-yet-migrated collision. A count of 1 means no sibling scan shares
  // this id, so any job/patch naming it can only have meant this scan; a
  // count > 1 is exactly the collision `npm run migrate:scan-ids` exists to
  // resolve; a guess made here, live, on every GET, could differ request to
  // request and is not this function's call to make.
  const scansByCurrentId = new Map<string, number>()
  for (const scan of world.scans) {
    scansByCurrentId.set(scan.scanId, (scansByCurrentId.get(scan.scanId) ?? 0) + 1)
  }

  // Filled by the map below with every scan evicted this pass for no longer
  // belonging to this world's Place, so what was made of them (their patches, comments and finished
  // jobs) leaves with them: handed to the world of the Place they are filed under now, or, when there is
  // none to hand it to, dropped, so those references do not outlive the scan row they describe.
  const evicted: EvictedScan[] = []

  // A new georeference version places the scans no live move holds again, and flags those a person moved (it never moves them).
  if (loadedPlace && worldOrigin.applyPlaceGeoreference(world, place, placement)) changed = true
  const placing = worldPlacing.context(world, place)

  world.scans = world.scans.map((scan, index) => {
    const storedScan = storedByFilename.get(scan.filename)
    if (!storedScan) {
      // A session-backed scan kept by the prune guard above has no .glb on
      // disk, so 'ready' is a claim about geometry that is not there — the
      // editor believes it, fetches `glbUrl`, and gets a 404. Both video
      // sessions in worlds/default.json were sitting in exactly that state on
      // 2026-08-30 (status 'ready', no file), because a completed splat or
      // panoptic job had promoted them past the honest 'processing' that
      // registerSessionScan sets. This is the self-heal for rows already
      // written that way; `readyStatusFor` stops new ones being written.
      // 'ready' is demoted, and so is 'aligned', which an older build's align-scan
      // placeholder stamped without computing anything and which no job writes now:
      // a world file that still carries it holds a claim nothing backs. The other
      // two, 'needs-review'/'needs-rescan', are verdicts on the capture, true
      // whether or not geometry was ever produced, and stay.
      if (scan.status === 'ready' || scan.status === 'aligned') {
        changed = true
        return { ...scan, status: 'processing' as const }
      }
      return scan
    }
    if (recordSaysNothing(world, storedScan)) return scan
    if (!belongsToCurrentWorld(world, storedScan, existingScanFilenames)) {
      changed = true
      evicted.push({ scan, toProjectId: scanProjectId(storedScan.meta), placedByRecord: matrixFromMeta(storedScan.meta['projectTransform']) !== null })
      return null
    }
    const next = scanManifestFromStored(storedScan, world.originGeoPose, index, world.shareSlug, placing)
    if (next.scanId !== scan.scanId && scansByCurrentId.get(scan.scanId) === 1) {
      // Repoint references live, the same self-heal this function already
      // does for the scan row itself (below) — otherwise the id moves out
      // from under a still-pending job's exact-match lookup the moment this
      // GET persists it, well before an operator gets a chance to run the
      // offline migration. Safe here specifically because the id is unique:
      // see the collision-count guard above.
      for (const patch of world.editPatches) {
        if (patch.scanId === scan.scanId) patch.scanId = next.scanId
      }
      for (const job of world.jobs) {
        if (job.scanId === scan.scanId) job.scanId = next.scanId
      }
    }
    // A verdict on the capture outranks the status derived from what is on
    // disk. `scanManifestFromStored` reads the GLB's meta sidecar, which knows
    // about capture quality and nothing about whether the reconstruction that
    // wrote the GLB was any good — so its bare 'ready' would silently undo the
    // 'needs-rescan' a completed job just recorded, on the very next
    // GET /worlds/:slug. Measured 2026-08-30 on a tripod dome that never moved:
    // the colmap-poses job wrote 'needs-rescan', the editor's next poll put it
    // back to 'ready'. This is the same rule the missing-file branch above
    // already states — 'needs-review'/'needs-rescan' are verdicts, true
    // whether or not geometry exists — applied on the branch where the file IS
    // there. A later job that re-judges the scan sets the field itself, so the
    // verdict is sticky, not permanent.
    const verdictHeld = next.status === 'ready' &&
      (scan.status === 'needs-rescan' || scan.status === 'needs-review')
    const nextStatus = verdictHeld ? scan.status : next.status
    changed = changed
      || scan.scanId !== next.scanId
      || scan.projectId !== next.projectId
      || scan.status !== nextStatus
      || scan.geoDistanceM !== next.geoDistanceM
      || !!scan.geoOutlier !== !!next.geoOutlier
      || scan.frameSetUrl !== next.frameSetUrl
      || (scan.sessionId ?? null) !== next.sessionId
      || scanSourceChanged(scan, next)
      || JSON.stringify(scan.qualitySummary ?? null) !== JSON.stringify(next.qualitySummary ?? null)
      || JSON.stringify(scan.layerIndex) !== JSON.stringify(next.layerIndex)
    return worldOrigin.withStoredPlacementStamps({ ...scan, ...next, status: nextStatus, localToWorld: scan.localToWorld, name: scan.name || next.name }, scan)
  }).filter((scan): scan is ScanManifest => scan !== null)

  // A scan whose hand-over could not be done now stays in this world, and is handed over later (server/world/world_hand_over.ts).
  world.scans.push(...await worldHandOver.handOver(world, evicted))

  // Jobs an older build completed with a claim about work they never did: the editor's job list prints a job's result
  // now, so the claim is corrected where it is stored (src/shared/placeholder-jobs.ts).
  if (healPlaceholderJobs(world.jobs ?? [])) changed = true

  const existing = new Set(world.scans.map(scan => scan.filename))
  const additions = readable
    .filter(scan => shouldIncludeStoredScanInWorld(world.projectId, scan, shouldIncludeInWorld, existingScanFilenames))
    .filter(scan => !existing.has(scan.filename))
    .slice(0, 12)

  // With the Place unread, a scan is not added: placing a calibrated one needs the frame's method, and it is added on the next read.
  if (additions.length > 0 && loadedPlace) {
    // A world of the scene that never had an origin takes the one its scans give; nothing it holds has a fix to move by.
    if (worldOrigin.originIfMissing(world, place, [...world.scans, ...additions.map(scan => ({ geoPose: geoPoseFromMeta(scan.meta) }))])) changed = true
    const origin = world.originGeoPose
    const nextIndex = world.scans.length
    const adding = worldPlacing.context(world, place)
    world.scans.push(...additions.map((scan, i) => scanManifestFromStored(scan, origin, nextIndex + i, world.shareSlug, adding)))
  }
  if (loadedPlace && worldOrigin.settleWorldPlacementStamps(world, place, placement)) changed = true
  // Before the first placements are stamped below, so a scan's reset goes back to where it was stood.
  if (await standScansClear(world, storedByFilename, (filename) => !existing.has(filename))) changed = true

  // First placement of every scan, stored once and never overwritten (calibratedLocalToWorld). Runs on every read
  // and ahead of any patch, because updateWorld reads before it mutates, so a scan is stamped before its first move.
  // What a calibration puts a scan at is where the Place's georeference carries it, so that is what a reset returns to.
  const calibrating = worldPlacing.context(world, place)
  if (stampFirstSightPlacements(world, (filename) => worldOrigin.calibratedPlacement(worldOrigin.placementFactsFor(placement, filename), calibrating))) changed = true

  // What the scans this world no longer holds saw (one that was deleted, that went from disk, that was filed under another Place,
  // or that an earlier build left behind) is not the world's to keep. After the hand-over and the additions above, which decide
  // which scans it holds.
  if (dropWhatGoneScansSaw(world)) changed = true
  // And what a resave no longer lists, once it can no longer be taken back.
  if (dropWhatResavesDropped(world, (filename) => storedByFilename.get(filename)?.meta)) changed = true

  warnOnScanIdCollision(world)

  // The name and notes a person gave a scan are its details patches folded (TAM-9): a row built again from its sidecar takes them.
  if (settleScanDetails(world)) changed = true

  if (changed || additions.length > 0) await writeWorldUnlocked(world)
}

/**
 * Takes out of `world` the rows of files that are not scans (isDerivedScanFile), with the patches and comments that name
 * them. Its jobs stay: they are the record of what ran. Returns whether anything went. A row with a layer-like name
 * whose scan is not beside it is a scan uploaded under that name (`<ts>_room.splat.glb`), and it stays with all it has.
 */
function dropDerivedFileRows(world: WorldProject): boolean {
  const derived = world.scans.filter((scan) => isDerivedScanFile(scan.filename))
  if (derived.length === 0) return false
  const ids = new Set(derived.map((scan) => scan.scanId))
  const filenames = new Set(derived.map((scan) => scan.filename))
  world.scans = world.scans.filter((scan) => !derived.includes(scan))
  world.editPatches = world.editPatches.filter((patch) => !(patch.scanId && ids.has(patch.scanId)) && !filenames.has(patch.targetId))
  world.comments = (world.comments ?? []).filter((comment) => !(comment.scanId && ids.has(comment.scanId)))
  console.log(`[worlds] '${world.shareSlug}': took out ${derived.length} row(s) for derived files that are not scans`)
  return true
}

function belongsToCurrentWorld(
  world: WorldProject,
  scan: StoredScanInfo,
  existingScanFilenames: Set<string>,
): boolean {
  return shouldIncludeStoredScanInWorld(world.projectId ?? null, scan, shouldIncludeInWorld, existingScanFilenames)
}

/**
 * A Place's world as its file holds it, or built from the scans stored for the Place when it has no file (or the
 * file is another Place's). For a caller that holds the world's lock, and does not refresh it: the world's own next
 * read does that.
 */
async function readProjectWorldUnlocked(slug: string, projectId: string): Promise<WorldProject> {
  try {
    const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
    ensureWorldProjectCollections(world)
    return world.projectId === projectId ? world : await synthesizeWorld(slug, projectId)
  } catch (err) {
    if (!(isNotFound(err))) throw err
    return synthesizeWorld(slug, projectId)
  }
}

/**
 * The hand-over of scans between the worlds of two Places (server/world/world_hand_over.ts, ADR 0011). The world of the
 * Place a scan goes to is edited and saved under its own lock, if that lock is free: the caller holds the lock of the world
 * the scan leaves, so this one is never waited for.
 */
const worldHandOver = createWorldHandOver({
  places: async () => new Set((await loadProjects()).map(project => project.projectId)),
  editIfFree: async (projectId, edit) => {
    const slug = projectWorldSlug(projectId)
    const done = await tryWithWorldLock(slug, async () => {
      const target = await readProjectWorldUnlocked(slug, projectId)
      edit(target)
      target.jobs = trimWorldJobHistory(target.jobs)
      await writeWorldUnlocked(target)
    })
    return done.ran
  },
  // A world that has gone since is not made again by a retry: the read below would build a new one for the slug.
  readWorld: async (slug) => {
    await fs.stat(worldPath(safeSlug(slug)))
    return loadWorld(slug)
  },
  sleep,
  later: (run, ms) => {
    setTimeout(run, ms).unref()
  },
  warn: (message, error) => console.warn(message, error),
})


/** Per-slug memo of the last logged colliding-id set, so the warn does not repeat every GET. */
const lastScanIdCollisionLogged = new Map<string, string>()

/**
 * `scanIdFor()` is lossy — `safeSlug()` collapses every character outside
 * `[a-z0-9_-]`, so two distinct filenames can in principle derive the same
 * id (`a.b.glb` and `a-b.glb` both become `scan-a-b`). `migrate_scan_ids.ts`
 * refuses to run over a world with this collision; it throws, which is the
 * right call for a one-shot, human-attended script. It is NOT the right call
 * here: `refreshWorldScans` runs inside `readWorldUnlocked`, so throwing
 * would turn a lossy id into a 500 on every read of that world — the failure
 * mode would be worse, not better.
 *
 * So this only warns, throttled per-slug so it doesn't repeat on every GET.
 * It does not attempt to resolve the collision (there is no safe automatic
 * choice — see the migration's own reasoning), only to make it visible
 * rather than let the viewer silently discard one of the colliding scans the
 * way it did before ticket 0001. An operator sees the log and renames the
 * offending file, the same fix the migration's own error message asks for.
 */
function warnOnScanIdCollision(world: WorldProject): void {
  const byId = new Map<string, string[]>()
  for (const scan of world.scans) {
    const bucket = byId.get(scan.scanId)
    if (bucket) bucket.push(scan.filename)
    else byId.set(scan.scanId, [scan.filename])
  }
  const collisions = [...byId.entries()].filter(([, filenames]) => filenames.length > 1)
  if (collisions.length === 0) {
    lastScanIdCollisionLogged.delete(world.worldId)
    return
  }
  const detail = collisions.map(([id, filenames]) => `${id} <- ${filenames.join(', ')}`).join('; ')
  if (lastScanIdCollisionLogged.get(world.worldId) === detail) return
  lastScanIdCollisionLogged.set(world.worldId, detail)
  console.warn(
    `[worlds] '${world.shareSlug}': ${collisions.length} scanId(s) are shared by more than one scan — ` +
    `safeSlug() is lossy, so distinct filenames can derive the same id. The viewer will only show one ` +
    `of each colliding set. Rename the offending file(s) to resolve: ${detail}`,
  )
}

/**
 * Best client-facing base URL: request origin → the origin a trusted proxy forwarded → Vite default.
 * A native shell's origin is its own bundle on the device (capacitor://localhost, tauri://localhost,
 * …), which no one else can open, so a request from a shell gets this server's public address
 * (APP_BASE_URL) when it has one, and otherwise the address the request reached this server at. A
 * forwarded origin counts only from a proxy the server trusts, for a host it answers to
 * (server/forwarded.ts): through Vite, the HTTPS page the person opened.
 */
function clientBaseUrl(c: ForwardedRequestLike): string {
  const origin = c.req.header('origin')
  if (origin && isAllowedOrigin(origin) && !isNativeShellOrigin(origin)) return origin
  if (origin && isNativeShellOrigin(origin) && ORIGIN_ALLOWLIST.publicOrigin) return ORIGIN_ALLOWLIST.publicOrigin

  const seen = FORWARDED.read(c)
  if (seen.forwardedOrigin) return seen.origin

  const url = new URL(c.req.url)
  if ((url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.port === String(PORT)) {
    return viteBaseUrlFromEnv()
  }
  return seen.origin
}

/**
 * The base URL the 4d-capture subsystem fetches clips from.
 *
 * It runs on another machine, so a relative path is useless to it and
 * `localhost` is actively wrong. The default is the HTTPS page origin
 * (viteBaseUrlFromEnv, https://<host>:5173 unless ALLOWED_ORIGIN_PREFIX or
 * VITE_PORT says otherwise), whose /sessions routes Vite forwards here, so the
 * subsystem needs no LISTEN_HOST (server/listen_host.ts). The API's own port
 * speaks plain HTTP: `FDANYONE_CALLBACK_BASE` set to http://<host>:$PORT, with
 * LISTEN_HOST open to the subsystem, is the other way, and the one the Docker
 * image needs, since it runs no Vite. .env.example and
 * docs/pipelines/4d-person.md say so, and tests/unit/server/listen_host.test.ts
 * holds them to this default.
 */
function person4dCallbackBase(): string {
  const override = process.env.FDANYONE_CALLBACK_BASE
  if (override) return override.replace(/\/+$/, '')
  // With no host found and no ALLOWED_ORIGIN_PREFIX this names the neutral fallback, which the off-box service cannot
  // reach: the boot warning says so, and FDANYONE_CALLBACK_BASE is the fix.
  return viteBaseUrlFromEnv()
}

function viteBaseUrlFromEnv(): string {
  try {
    const url = new URL(ALLOWED_ORIGIN_PREFIX)
    if (!url.port) url.port = VITE_PORT
    return url.toString().replace(/\/$/, '')
  } catch {
    // ALLOWED_ORIGIN_PREFIX is not a URL. TAILSCALE_HOSTNAME is never empty: it is the found name or the fallback.
    return `https://${TAILSCALE_HOSTNAME}:${VITE_PORT}`
  }
}

/**
 * The share links for `roles` only (F-02): a caller is given the links at or below its own role, never above, so only an
 * owner is handed the owner link. `shareableRoles` (server/world/world_access.ts) says which.
 */
function shareLinks(
  c: ForwardedRequestLike,
  world: WorldProject,
  roles: readonly MemberRole[],
  caller: WorldCaller,
): Partial<Record<MemberRole, string>> {
  const base = clientBaseUrl(c)
  // Each role's share link, never an agent key (server/world/world_members.ts).
  const byRole = linkTokensByRole(world, creatorFor(caller))
  // An editor arriving via an explicit owner invitation already holds that exact link.
  if (caller.member?.role === 'owner' && !byRole.has('owner')) byRole.set('owner', caller.member.token)
  const links: Partial<Record<MemberRole, string>> = {}
  for (const role of roles) {
    // A role with no link in force, such as one whose link answers to an account that has left, gets none: a link with an
    // empty token would be copied and sent as if it opened the Place. The owner turns the old one off to make a new one.
    const token = byRole.get(role)
    if (!token) continue
    const page = role === 'scanner' ? 'scanner.html' : 'editor'
    links[role] = `${base}/${page}?world=${world.shareSlug}&token=${encodeURIComponent(token)}`
  }
  return links
}

/**
 * Asks whether a token is a valid session of an allowlisted Companion Account (server/portal_auth.ts) sent as the
 * Bearer header of `authorization`: this server's session, or a Portal device token, read as the session guard reads
 * them (bearerClaimsFor). A session in `?token=` is not one (A-03): a URL is logged and passed on, so only a world's
 * member token is read from there.
 */
function companionSessionIn(authorization: string | undefined): (token: string) => Promise<boolean> {
  const bearer = worldRequestTokens(null, authorization)[0]
  return async (token) => token === bearer && (await bearerClaimsFor(token, scanAuthCfg)) !== null
}

/**
 * The world routes that read a credential of their own before anything else, and answer a Place that does not exist as
 * they answer one the caller may not open: the assist reads (server/assist/assist_routes.ts) and the compute grants
 * (server/world/reconstruction_grants.ts). The gate below passes them on as they are.
 */
const OWN_CREDENTIAL_WORLD_ROUTE = /^\/worlds\/[^/]+\/(?:assist(?:\/|$)|compute\/)/

/**
 * The gate in front of one world's routes while the session guard is on (sign-in, or SCAN_REQUIRE_AUTH=1). They take that
 * world's token in place of a session, so a link works with no account. A request with neither is answered here, before
 * the route looks for the world, so the answer is the same whether a world of that name exists or not:
 *   - a Companion session, or a URL token the guard takes, goes on to the route, which gives the account its role;
 *   - a request with no token gets the guard's 401 (`NEEDS_SESSION`), on every route;
 *   - a token that is none of the world's members gets the 403 the routes give such a token, on every route;
 *   - a token of one of its members goes on to the route, which checks its role and whether it was revoked.
 * A request with no token still makes the lookup the routes make first, so the server's own worlds (`default`, a Place's
 * `project-<id>`) are built on their first read as before. With SCAN_REQUIRE_AUTH=1 and sign-in off no session can be made,
 * and their links are read from the world's file.
 */
async function worldRouteGate(c: Context, next: () => Promise<void>): Promise<Response | void> {
  if (OWN_CREDENTIAL_WORLD_ROUTE.test(c.req.path) || await scanSessionFor(c, scanAuthCfg)) return await next()
  const slug = safeSlug(c.req.param('slug'))
  const tokens = worldRequestTokens(c.req.query('token'), c.req.header('authorization'))
  if (tokens.length === 0) {
    // Whatever the lookup finds, or fails on, the answer is the same.
    await findWorld(slug).catch(() => null)
    return c.json(NEEDS_SESSION, 401)
  }
  if (await worldTokenIndex.holds(slug, tokens)) return await next()
  return c.json(INVALID_WORLD_TOKEN, 403)
}

type WorldRequest = {
  json: (body: unknown, status?: number) => Response
  req: { query: (name: string) => string | undefined; header: (name: string) => string | undefined }
}

/**
 * The gate every world route passes (server/world/world_access.ts): who is calling — a member token of this world, read
 * from `?token=` and the Bearer header alike, a Companion session, read from the Bearer header only (A-03), or nothing —
 * and the refusal when that caller may not use a route that accepts `minimumRole`. A valid session sent as Bearer is
 * never a 403 "invalid world token" (F-05).
 *
 * `requireToken` asks for a member token on every install, whatever WORLD_STRICT_AUTH says: a caller with none is a 401 on an
 * open install too. Only the owner's routes of a Place's visual maps pass it (server/vps/vps_map_routes.ts, ADR 0018).
 *
 * On an open install an app's Companion Account token, as Bearer, counts as no token. The app sends it with every request to
 * a server its Portal sign-in found, for the login a Companion Hub puts in front of that server
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). It names no member, and with sign-in off it cannot
 * be checked. It gives nothing: the request without it would be let in as well.
 */
async function worldAccess(
  c: WorldRequest,
  world: Pick<WorldProject, 'members'>,
  minimumRole: MemberRole,
  opts: { allowAnonymous?: boolean; requireToken?: boolean } = {},
): Promise<{ caller: WorldCaller; denied: Response | null }> {
  const strict = opts.requireToken === true || WORLD_STRICT_AUTH
  const sent = c.req.header('authorization')
  const authorization = !strict && saysScanAppToken(worldRequestTokens(null, sent)[0], scanAuthCfg) ? undefined : sent
  const seen = await worldCallerFor(world, worldRequestTokens(c.req.query('token'), authorization), companionSessionIn(authorization))
  // A signed-in account holds a role here (SSO-01), and a valid one beside a stale link is not a refusal. The owner's routes
  // of a Place's visual maps ask for a member token and for nothing else, so they read no account.
  const account = opts.requireToken ? null : await accountOf(c)
  const caller: WorldCaller = account
    ? { ...seen, invalid: false, account: account.role, accountId: account.id, accountOwner: account.owner }
    : seen
  // With sign-in on, a route's open read needs the world's token or an account too: `account` above is how this request's
  // session was read, so one with neither holds no role here.
  const denial = worldRoleDenial(caller, minimumRole, { allowAnonymous: opts.allowAnonymous, strict, signIn: signInEnabled(scanAuthCfg) })
  return { caller, denied: denial ? c.json(denial.body, denial.status) : null }
}

/**
 * The Companion account a request is signed in as, and the role it holds on every world here: an editor, and an owner for the
 * first account on the allowlist (server/world/world_access.ts, "Accounts"). Read from the session cookie or the Bearer
 * header and never from a URL (A-03), and only while sign-in is on: a session left over from when it was, with no
 * allowlist to answer to, holds nothing.
 */
async function accountOf(c: WorldRequest): Promise<{ role: MemberRole; id: string; owner: ScanOwner } | null> {
  if (!signInEnabled(scanAuthCfg)) return null
  // The account as a token it makes records it (WorldMember.createdBy), as a scan records the account that made it.
  const owner = ownerOf(await headerSessionFor(c, scanAuthCfg))
  return owner ? { role: accountRole(isOwnerEmail(scanAuthCfg, owner.email)), id: accountId(owner.sub), owner } : null
}

function objectKey(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function applyPatchToWorld(world: WorldProject, patch: EditPatch): void {
  if (patch.scope === 'scan' && patch.scanId && patch.transform?.matrix) {
    const scan = world.scans.find(s => s.scanId === patch.scanId || s.filename === patch.targetId)
    if (scan) scan.localToWorld = patch.transform.matrix
  }
}

/**
 * Creates (or reuses) a WorldJob and appends it to `world.jobs`. Per ADR 0003
 * "Dedupe" and "Bounded history": every call site routes through this single
 * function, so both guarantees apply uniformly — no call site pushes onto
 * `world.jobs` directly anymore.
 *
 * Also fires the legacy `'job-update'` broadcast (via
 * `broadcastLegacyJobUpdate`, which no-ops for every type but
 * `optimize-scan`) immediately on creation, mirroring `JobQueue.enqueue()`
 * (`jobs.ts:88-111`), which calls `this._emit(job)` right after construction
 * — before the job ever runs — so a client polling/listening the way it did
 * against `JobQueue` still observes a `status: 'queued'` event, not just the
 * later `processing`/`completed` ones from `_dispatchWorldJob`. Only fires
 * for a genuinely new job: the dedupe early-return above skips it, exactly
 * like `jobs.ts:88-93`'s own `if (existing) return existing` never re-emits
 * for a reused job.
 */
function createWorldJob(world: WorldProject, type: WorldJobType, scanId?: string, payload?: Record<string, unknown>): WorldJob {
  return findOrCreateWorldJob(world, type, scanId, payload).job
}

/**
 * `createWorldJob`, and whether the job it returns is new. The jobs API answers a request that was merged into a job that
 * was already waiting with that job and says so (`deduped`): its payload is the one it was queued with, not the one this
 * request carried (ADR 0003 "Dedupe").
 */
function findOrCreateWorldJob(
  world: WorldProject,
  type: WorldJobType,
  scanId?: string,
  payload?: Record<string, unknown>,
): { job: WorldJob; created: boolean } {
  // Dedupe (ADR 0003 "Dedupe"): reuse an existing queued/processing job for
  // the same type+target in this world instead of creating a duplicate —
  // jobs.ts:88-93's exact predicate, applied per-world.
  // The key is the scan or file, or the world for the whole-world types, and then what the request asks for: another
  // prompt, model or keyframe is another job (server/world/job_request.ts dedupeKeyFor, FN-148). An export asked for its
  // layers is not served by one that was not: a waiting one is asked for them too, and a running one gets a new job
  // after it (reuseWorldJob). A job that nothing will run (its runner ended without recording how) is not the one to
  // hand a request back to.
  const existing = reuseWorldJob(world.jobs, { type, scanId, payload }, (job) => isLostWorldJob(job, worldJobPump))
  if (existing) return { job: existing, created: false }

  const now = new Date().toISOString()
  const job: WorldJob = {
    jobId: `job-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
    worldId: world.worldId,
    type,
    status: 'queued',
    scanId,
    capabilities: DEFAULT_WORKER_CAPABILITIES,
    payload,
    progress: 0,
    createdAt: now,
    updatedAt: now,
  }
  world.jobs.unshift(job)
  // Bounded history (ADR 0003 "Bounded history"): cap at 200, trimming
  // completed/failed jobs to the most recent 100 once exceeded.
  world.jobs = trimWorldJobHistory(world.jobs)
  broadcastLegacyJobUpdate(job)
  return { job, created: true }
}

// ── Legacy shim (FN-110): /jobs, /jobs/:id, GET /scans job-status ───────────
// (ADR 0003 / ticket docs/factory/01-merge-jobs/0004)
//
// `GET /jobs`, `GET /jobs/:id`, and GET /scans's per-file job-status field
// used to read `JobQueue` directly. Real optimize-scan work now happens as a
// `WorldJob` (ticket 0003), so those three surfaces — plus the 'job-update'
// event below — are re-pointed to read/derive from `WorldJob` data instead,
// translated through this one function (ADR 0001: one conversion, reused)
// so nothing external (the viewer, a script, a future integration) has to
// change to keep working.

const WORLD_JOB_STATUS_TO_LEGACY: Record<WorldJobStatus, JobStatus> = {
  queued: 'queued',
  processing: 'running',
  completed: 'done',
  failed: 'error',
}

/**
 * Translates an `optimize-scan` `WorldJob` into the legacy `Job` shape
 * (jobs.ts), per ADR 0003's field-mapping table: `id`←`jobId`,
 * `type`←`'optimize-scan'`, `target`←`payload.filename` (via the shared
 * `worldJobTarget` helper, mirroring `Job.target`), `status`← mapped through
 * the table above, `createdAt`←`createdAt`, `error`←`error`, `note`←`result`.
 * `startedAt`/`finishedAt` have no dedicated `WorldJob` field (no second
 * timestamp was added — the ADR reuses `updatedAt` for both); populated only
 * once the job has actually reached that transition, matching `Job`'s
 * optional fields staying unset while still `queued`.
 */
function worldJobToLegacyJob(wj: WorldJob): Job {
  const job: Job = {
    id: wj.jobId,
    type: 'optimize-scan',
    target: worldJobTarget(wj) ?? '',
    status: WORLD_JOB_STATUS_TO_LEGACY[wj.status],
    createdAt: wj.createdAt,
  }
  if (wj.status !== 'queued') job.startedAt = wj.updatedAt
  if (wj.status === 'completed' || wj.status === 'failed') job.finishedAt = wj.updatedAt
  if (wj.error !== undefined) job.error = wj.error
  if (wj.result !== undefined) job.note = wj.result
  return job
}

/**
 * Fires the legacy `'job-update'` event (`EVENT.JOB_UPDATE`) for
 * `optimize-scan` `WorldJob` transitions, alongside the `'world-job-update'`
 * broadcast every caller already sends — matching `JobQueue`'s old
 * `_emit()` payload shape exactly (`jobs.ts:212-224`:
 * `{ id, jobType, target, status, error, note }`, `error`/`note` `null`
 * rather than absent). Scoped to `optimize-scan` only, matching its old
 * scope (ticket 0004 Pinned conventions) — a no-op for every other
 * `WorldJobType`, so it's safe to call from the shared dispatch path.
 */
function broadcastLegacyJobUpdate(wj: WorldJob): void {
  if (wj.type !== 'optimize-scan') return
  const legacy = worldJobToLegacyJob(wj)
  broadcast({
    type: EVENT.JOB_UPDATE,
    job: {
      id: legacy.id,
      jobType: legacy.type,
      target: legacy.target,
      status: legacy.status,
      error: legacy.error ?? null,
      note: legacy.note ?? null,
    },
  }, scopeOfSlug('default', null))
}

/**
 * The world a stored scan is filed in: its Place's, when its sidecar names a Place the registry holds, else `default`,
 * the world of the scans filed under no Place. A Place the registry does not hold has no world to file a job in, and
 * none is made for it here (F-03).
 */
async function worldOfStoredScan(filename: string): Promise<{ slug: string; projectId: string | null }> {
  let meta: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(scanMetaPath(filename), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>
  } catch { /* no sidecar: filed under no Place */ }
  const projectId = scanProjectId(meta)
  if (projectId && (await loadProjects()).some((project) => project.projectId === projectId)) {
    return { slug: projectWorldSlug(projectId), projectId }
  }
  return { slug: 'default', projectId: null }
}

/**
 * The members of world `slug` as its file holds them: none when there is no file, or none that can be read. Read as the file
 * is, as GET /scan-locations reads it (a world file is replaced whole, by a rename): no world is built, refreshed or written,
 * and the Places registry is not read, so a gate that asks this changes nothing and still answers while the registry cannot
 * be read. A world built later holds new tokens, which no caller has yet.
 */
async function storedWorldMembers(slug: string): Promise<WorldProject['members']> {
  try {
    const stored: unknown = JSON.parse(await fs.readFile(worldPath(slug), 'utf8'))
    const members = stored && typeof stored === 'object' ? (stored as { members?: unknown }).members : undefined
    return Array.isArray(members) ? members as WorldProject['members'] : []
  } catch {
    return []
  }
}

/**
 * The refusal, or null, for a route that changes what world `slug` holds from outside `/worlds/<slug>`: a Place's own
 * routes (`project-<id>`) and the deletion or filing of a scan (its world, `worldOfStoredScan`). It asks for an editor as
 * `POST /worlds/<slug>/patches` does (`worldAccess`): a member token of that world, a signed-in account, or, on an install
 * without strict world auth, a request with no token. A viewer, commenter or scanner token of the world is a 403.
 *
 * A token that is no member's of this world (another world's, a Portal token a server with sign-in off cannot check, a stale
 * link) is a 403 with strict world auth on, which sign-in turns on. On an install without it, it counts as no token here, as
 * the request without it would be let in: the editor sends its page's link with every request, so an editor that opened one
 * Place's link and acts on another, a merge or a move between Places, is not refused for the link it holds. The `/worlds/<slug>`
 * routes still refuse such a token, all but an app's Portal token (`worldAccess`). A world whose members cannot be read (no
 * file, or one that is not a world) lets in no member token: only an account, or the open install's request, whose roles do
 * not come from the world.
 */
async function worldEditorDenial(c: WorldRequest, slug: string | null): Promise<Response | null> {
  const members = slug === null ? [] : await storedWorldMembers(slug)
  const { caller, denied } = await worldAccess(c, { members }, 'editor')
  // `invalid` is a caller that presented something and was none of this world's members nor an account (world_access.ts).
  return denied && !WORLD_STRICT_AUTH && caller.invalid ? null : denied
}

/** `worldEditorDenial` for each of `slugs`, each asked once: the first refusal, or null when every one lets the caller in. */
async function worldsDenial(c: WorldRequest, slugs: Iterable<string | null>): Promise<Response | null> {
  for (const slug of new Set(slugs)) {
    const denied = await worldEditorDenial(c, slug)
    if (denied) return denied
  }
  return null
}

/**
 * The slug of every world on disk that says it is the Place `projectId`'s (placeWorldSlugs): the worlds its deletion and a merge
 * that takes it away remove. While they cannot be listed, a world with no members (null) stands for them.
 */
async function placeWorldsOrUnknown(projectId: string): Promise<Array<string | null>> {
  return await placeWorldSlugs(WORLDS_DIR, projectId).catch((error: unknown) => (isNotFound(error) ? [] : [null]))
}

/**
 * The slug of every world file that lists the scan `filename` as a row, read as `storedWorldMembers` reads one. A world that
 * cannot be read is asked about as a world with no members (null), since it may list the scan.
 */
async function worldsListingScan(filename: string): Promise<Array<string | null>> {
  return await worldsWithRow((row) => row.filename === filename)
}

/**
 * world_prune.ts's `empty-listing` rule, for a deletion that finds no file of what it deletes: a scans folder that holds no
 * scan and never has (markScansFolderHeld) while a world still lists one with a file of its own (isFileBackedScan) is read
 * as the stale side, as a world refresh reads it. Nothing is answered as deleted then. A container started on another, empty
 * volume (a mistyped volume name) has that folder at start, so openScansDir takes it as one that can tell. An install that
 * has never stored a scan lists none. A walk with only its camera frames has no file. Neither sees a change, nor does a
 * folder that has held a scan, where a deletion that stopped after the files is asked again. Null when the deletion may go
 * on; otherwise why not, for the log. `filename` is the scan asked about; left out, any scan.
 */
async function whyScansFolderLooksStale(filename?: string): Promise<string | null> {
  if ((await storedScanNames()).length > 0 || await scansFolderHasHeldAScan()) return null
  const listing = await worldsWithRow((row) => (filename === undefined || row.filename === filename) && isFileBackedScan(row))
  if (listing.length === 0) return null
  const what = filename === undefined ? 'one' : 'it'
  return `the scans folder holds no scan while a world still lists ${what}: check SCANS_DIR and what is mounted there`
}

/**
 * Marks the scans folder as one that has held a stored scan, so this install's own and not an empty volume a container was
 * started on by mistake (whyScansFolderLooksStale). Written at start when a scan is there, when an upload is stored and
 * before a deletion takes a scan out. Kept from then on: a deletion leaves it, so one that stopped after a scan's files is
 * finished when asked again, also after a restart. One that cannot be written is tried again the next time.
 */
async function markScansFolderHeld(): Promise<void> {
  await fs.writeFile(`${SCANS_DIR}/${SCANS_HELD_MARK}`, '').catch(() => undefined)
}

/** Whether the scans folder has the mark markScansFolderHeld writes. One that cannot be looked for counts as not there. */
async function scansFolderHasHeldAScan(): Promise<boolean> {
  return await fs.lstat(`${SCANS_DIR}/${SCANS_HELD_MARK}`).then(() => true, () => false)
}

/** A row of a world file as it is read, before anything says what it holds. */
type StoredWorldRow = { filename?: unknown; sessionId?: unknown }

/** worldsListingScan for any row `matches`. */
async function worldsWithRow(matches: (row: StoredWorldRow) => boolean): Promise<Array<string | null>> {
  let names: string[]
  try {
    names = (await fs.readdir(WORLDS_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
  } catch (error) {
    return isNotFound(error) ? [] : [null]
  }
  const slugs: Array<string | null> = []
  for (const name of names) {
    try {
      const stored: unknown = JSON.parse(await fs.readFile(`${WORLDS_DIR}/${name}`, 'utf8'))
      const rows = stored && typeof stored === 'object' ? (stored as { scans?: unknown }).scans : undefined
      if (Array.isArray(rows) && rows.some((row) => !!row && typeof row === 'object' && matches(row as StoredWorldRow))) {
        slugs.push(name.slice(0, -'.json'.length))
      }
    } catch (error) {
      if (!(error instanceof SyntaxError || isNotFound(error))) slugs.push(null)
    }
  }
  return slugs
}

/**
 * The name of every stored scan: each GLB in the scans folder that is not a file derived from one (isDerivedScanFile). None
 * when the folder cannot be listed: DELETE /scans?confirm=delete-all then asks as it does with no stored scan.
 */
async function storedScanNames(): Promise<string[]> {
  try {
    const files = new Set((await fs.readdir(SCANS_DIR, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name))
    return [...files].filter((name) => name.endsWith('.glb') && !isDerivedScanFile(name, files))
  } catch {
    return []
  }
}

/**
 * `worldEditorDenial` for every world the stored scans `filenames` are filed in, each asked once. While the Places registry
 * cannot be read, the world of a scan filed under a Place cannot be told. It is asked about as a world with no members.
 */
async function scanWorldsDenial(c: WorldRequest, filenames: readonly string[]): Promise<Response | null> {
  const slugs = new Set<string | null>()
  for (const filename of filenames) slugs.add(await worldOfStoredScan(filename).then((world) => world.slug, () => null))
  return worldsDenial(c, slugs)
}

/**
 * The actions POST /process-scan answers, each with the placeholder job it is recorded as (src/shared/placeholder-jobs.ts),
 * or null for one that queues nothing. The route refuses any other action before it reads or stores anything.
 */
const PROCESS_SCAN_ACTIONS: ReadonlyMap<string, WorldJobType | null> = new Map([
  ['object-count', 'semantic-pass'],
  ['scene-description', 'semantic-pass'],
  ['floor-plan', 'extract-layers'],
  ['mesh-cleanup', 'merge-points'],
  // room-segment queues nothing. It used to queue align-scan, a placeholder then; align-scan now queues an alignment
  // check for every unplaced scan of the Place (server/register/align_scan.ts), which room segmentation never asked for.
  ['room-segment', null],
])

/**
 * Legacy shim (FN-110): POST /process-scan's actions predate the WorldJob system, and each is recorded as the
 * placeholder job that stands for it (src/shared/placeholder-jobs.ts). Filed in the scan's own world, its Place's
 * when it has one (F-30): a scan in a Place is not in the default world, so a job filed there failed with
 * "requires a selected scan".
 */
async function enqueueLegacyProcessJob(action: string, filename: string): Promise<string | null> {
  const type = PROCESS_SCAN_ACTIONS.get(action)
  if (!type) return null
  const place = await worldOfStoredScan(filename)
  // The refresh inside loadProjectWorld is what adds a new scan to its Place's world (as queuePlaceRegisterOnJoin does).
  if (place.projectId) await loadProjectWorld(place.projectId)
  const { world, value: job } = await updateWorld(place.slug, (world) => {
    const scan = world.scans.find(s => s.filename === filename)
    return createWorldJob(world, type, scan?.scanId, { legacyAction: action, filename })
  })
  await completeJobSoon(world.shareSlug, job.jobId)
  return job.jobId
}

/**
 * Creates (or reuses) an `optimize-scan` `WorldJob` and kicks the pump — the
 * shared implementation for all three call sites that used to do
 * `jobQueue.enqueue('optimize-scan', filename)` (`POST /upload-scan`,
 * `POST /scans/:filename/optimize`, `POST /sessions/:id/finalize`).
 *
 * Per ADR 0003 "Which world does an optimize-scan WorldJob belong to?": these
 * routes operate on raw `SCANS_DIR` filenames with no `WorldProject`
 * association, so the job is parked under the `'default'` world — exactly
 * `enqueueLegacyProcessJob`'s existing pattern (`loadWorld('default')`,
 * `scanId` left `undefined`, target carried in `payload.filename`) — reused
 * here rather than inventing a second "raw scan job" shape (ADR 0001).
 */
async function enqueueOptimizeScanJob(filename: string): Promise<WorldJob> {
  const { world, value: job } = await updateWorld(
    'default',
    (world) => createWorldJob(world, 'optimize-scan', undefined, { filename }),
  )
  await completeJobSoon(world.shareSlug, job.jobId)
  return job
}

/**
 * A scan has just been uploaded into a Place: when the Place already has another calibrated scan, queue a place-register
 * job for it (server/register/place_register.ts). The upload route has already answered by the time this settles, and a
 * failure here is logged and nothing more: the proposal is a convenience, and the editor can queue the same job by hand.
 * Metadata too long to read (MAX_CHECKED_METADATA_CHARS) is not read here either: the parse would hold the server's one
 * thread, and sanitiseUploadMetadata stored the scan with a sidecar that names no Place.
 */
async function queuePlaceRegisterOnJoin(filename: string, metaRaw: string | null): Promise<void> {
  if (metaRaw === null || metaRaw.length > MAX_CHECKED_METADATA_CHARS) return
  try {
    const projectId = scanProjectIdOfText(metaRaw)
    // A Place the registry knows. An upload names any projectId it likes, and this must not create a world for one that does not exist.
    if (!projectId || !(await loadProjects()).some((project) => project.projectId === projectId)) return
    // The refresh inside loadProjectWorld is what adds the new scan to the Place's world.
    await loadProjectWorld(projectId)
    const slug = projectWorldSlug(projectId)
    const { world, value: job } = await updateWorld(slug, (world) =>
      queuePlaceRegisterForScan(world, scanIdFor(filename), createWorldJob))
    if (job) await completeJobSoon(world.shareSlug, job.jobId)
  } catch (err) {
    console.warn(`[place-register] could not queue a proposal for ${filename}:`, err)
  }
}

/**
 * A scan has just been uploaded with the AR runtime's floor or wall planes in its sidecar (`sceneGraph`): queue its
 * floor-plan job, which draws the plan from those planes in a moment with no worker (floorPlanFromScenePlanes), unless
 * FLOORPLAN_AUTO=0. The job is filed in the scan's own world, its Place's or the default one; the read of that world is
 * what adds the scan's row the job runs on. A failure is logged and nothing more: the editor's Generate button queues
 * the same job.
 */
async function queueFloorPlanOnUpload(filename: string, metaText: string | null): Promise<void> {
  if (!FLOORPLAN_AUTO || !sidecarHasRoomPlanes(metaText)) return
  try {
    const place = await worldOfStoredScan(filename)
    // The refresh inside loadProjectWorld is what adds the new scan to its Place's world (as queuePlaceRegisterOnJoin does).
    if (place.projectId) await loadProjectWorld(place.projectId)
    const { world, value: job } = await updateWorld(place.slug, (world) => {
      const scan = world.scans.find((candidate) => candidate.filename === filename)
      return scan ? createWorldJob(world, 'floor-plan', scan.scanId, { source: 'upload-scene-planes' }) : null
    })
    if (job) await completeJobSoon(world.shareSlug, job.jobId)
    else console.warn(`[floor-plan] ${filename} is in no world yet, so its floor plan was not queued`)
  } catch (err) {
    console.warn(`[floor-plan] could not queue the floor plan of ${filename}:`, err)
  }
}

/**
 * A scan has just been uploaded by a phone that said yes to address lookups (`geoAddressLookup: true` in its sidecar),
 * with a GPS position and no address: queue its scan-address job (server/gis/scan_address.ts). Filed in the scan's own
 * world, as queueFloorPlanOnUpload files its job. A scan not in its world yet is looked for again (queueWhenListed). A
 * failure is logged and nothing more: the jobs API queues the same job.
 */
async function queueScanAddressOnUpload(filename: string, metaText: string | null): Promise<void> {
  if (metaText === null || metaText.length > MAX_CHECKED_METADATA_CHARS) return
  let meta: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(metaText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    meta = parsed as Record<string, unknown>
  } catch {
    return
  }
  if (meta['geoAddressLookup'] !== true || asString(meta['geoAddress']) !== null) return
  if (asNumber(meta['geoLat']) === null || asNumber(meta['geoLng']) === null) return
  try {
    const result = await queueWhenListed(async () => {
      if (scanIsBeingDeleted(filename)) return 'gone'
      const place = await worldOfStoredScan(filename)
      // The refresh inside loadProjectWorld is what adds the new scan to its Place's world (as queuePlaceRegisterOnJoin does).
      if (place.projectId) await loadProjectWorld(place.projectId)
      const { world, value: job } = await updateWorld(place.slug, (world) => {
        const scan = world.scans.find((candidate) => candidate.filename === filename)
        return scan ? createWorldJob(world, 'scan-address', scan.scanId, { source: 'upload' }) : null
      })
      if (!job) return 'not-listed'
      await completeJobSoon(world.shareSlug, job.jobId)
      return 'queued'
    })
    if (result === 'not-listed') console.warn(`[scan-address] ${filename} is in no world yet, so its address was not queued`)
  } catch (err) {
    console.warn(`[scan-address] could not queue the address of ${filename}:`, err)
  }
}

/**
 * A session has been finalized with its scan on disk and with depth maps the lidar layer can place among its frames:
 * queue the depth-reconstruct job that fuses them into the scan's lidar layer (server/layers/lidar_layer.ts), unless
 * LIDAR_LAYER_AUTO=0. Filed in the scan's own world, as queueFloorPlanOnUpload files its job. A failure is logged and
 * nothing more: the editor's job menu queues the same job, and so does a later finalize.
 */
async function queueLidarLayerOnFinalize(filename: string, sessionPath: string): Promise<void> {
  if (process.env.LIDAR_LAYER_AUTO === '0') return
  try {
    // ARCore's unverified grids alone would only make a run that skips.
    if (!(await sessionHasFusableDepth(sessionPath))) return
    const place = await worldOfStoredScan(filename)
    if (place.projectId) await loadProjectWorld(place.projectId)
    const { world, value: job } = await updateWorld(place.slug, (world) => {
      const scan = world.scans.find((candidate) => candidate.filename === filename)
      return scan ? createWorldJob(world, 'depth-reconstruct', scan.scanId, { source: 'finalize' }) : null
    })
    if (job) await completeJobSoon(world.shareSlug, job.jobId)
    else console.warn(`[depth-reconstruct] ${filename} is in no world yet, so its lidar layer was not queued`)
  } catch (err) {
    console.warn(`[depth-reconstruct] could not queue the lidar layer of ${filename}:`, err)
  }
}

/**
 * Enqueues a WorldJob for execution and kicks the pump — does
 * not itself wait for the job to run (matches the previous behaviour: the
 * old `setTimeout(..., 25)` body also returned long before its callback
 * fired). ADR 0003 "Single-flight execution": actual dispatch happens in
 * `_dispatchWorldJob`, called by `worldJobPump`.
 */
async function completeJobSoon(slug: string, jobId: string): Promise<void> {
  worldJobPump.enqueue(slug, jobId)
}

/**
 * Pump dispatch callback — runs exactly one WorldJob to a terminal state.
 * This is `completeJobSoon`'s old inline body, unchanged in what it does
 * (set `processing` + `workerId` + progress, broadcast, dispatch to the
 * per-type `_run*Job` function, or the generic placeholder-completion path)
 * The pump owns dispatch order and the opt-in concurrency limit (ADR 0003).
 */
/** What a job that the pump's deadline stopped says, here and in failOverdueWorldJob. */
const OVERDUE_NOTE = 'Stopped after it ran past its time limit.'
const CHANGED_WORKER_SCAN_NOTE = 'Scan changed while waiting for a worker. Start this job again.'

/**
 * What a job the pump stopped says: that what it was working on is being deleted, when a deletion asked
 * (StoppedForDeletion, server/scan_job_guard.ts), and otherwise that it ran past its time limit.
 */
function stopNote(signal: AbortSignal | undefined): string {
  return signal?.reason instanceof StoppedForDeletion ? signal.reason.message : OVERDUE_NOTE
}

/** Thrown by `stopIfOverdue`; a runner's catch records its message like any other failure. */
class JobStoppedError extends Error {
  constructor(note: string) {
    super(note)
    this.name = 'JobStoppedError'
  }
}

/**
 * Throws once the pump has aborted the signal, at its deadline or for a deletion, so a runner that can stop does so before
 * its next step (F-27, C-01).
 */
function stopIfOverdue(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new JobStoppedError(stopNote(signal))
}

/** `sleep`, cut short by the pump's deadline. */
function sleepUnlessOverdue(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return sleep(ms)
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal!.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * The runners that cannot take the pump's signal (F-27). Each waits on a driver in another module whose options have no
 * `signal`: all three compute in this process rather than in a child or a remote service, so there is nothing for a
 * signal to kill, except place-register's photo method, which is off unless PLACE_REGISTER_SFM=1: its COLMAP children
 * stop only at their own budget, each step's COLMAP_TIMEOUT_MS within the run's PLACE_REGISTER_SFM_TIMEOUT_MS
 * (runSfmRegistration, server/register/place_register_sfm.ts). For these the pump's deadline only records the outcome
 * (failOverdueWorldJob), and the next job may start while the overdue one winds down. The drivers are server-runners'
 * (wave 14 ticket 0002). Every other driver that spawns a child or calls a service takes `signal` since that ticket,
 * and is passed it at its call site below: its child is killed (run_with_deadline.ts) or its requests are cut short,
 * and the driver reports the run as failed, which the runner records as its own outcome.
 */
const RUNNERS_WITHOUT_SIGNAL: readonly WorldJobType[] = [
  'splat-align', // server/splat/splat_align.ts
  'panoptic-lift', // server/panoptic/panoptic_lift.ts
  'place-register', // server/register/place_register.ts
]

async function _dispatchWorldJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const { world, value: job } = await updateWorld(slug, (world) => {
      const job = world.jobs.find(j => j.jobId === jobId)
      if (!job || job.status !== 'queued') return null
      // A hand-over or replacement since admission must never redirect the reserved work to another scan.
      if (!worldJobPump.matchesClaim(slug, jobId, job.type, scanForJob(job, world))) {
        markJobFailed(job, CHANGED_WORKER_SCAN_NOTE)
        return null
      }
      // A scan being deleted gets no new work (server/scan_job_guard.ts): the deletion has already looked for running jobs.
      if (jobIsForScanBeingDeleted(job)) {
        job.status = 'failed'
        job.error = SCAN_BEING_DELETED_NOTE
        job.result = SCAN_BEING_DELETED_NOTE
        job.updatedAt = new Date().toISOString()
        return null
      }
      // Nor do camera frames being deleted: a job that would read them does not start (server/session_deletion.ts).
      if (jobIsForSessionBeingDeleted(world, job)) {
        job.status = 'failed'
        job.error = SESSION_BEING_DELETED_NOTE
        job.result = SESSION_BEING_DELETED_NOTE
        job.updatedAt = new Date().toISOString()
        return null
      }
      job.status = 'processing'
      job.workerId = job.type === 'lingbot-map-reconstruct'
        ? 'lingbot-map'
        : job.type === 'splat-train'
          // The trainer SPLAT_BACKEND names, which is the one _runSplatTrainJob spawns (F-29).
          ? SPLAT_BACKEND
          : job.type === 'splat-detect'
            ? 'splat-analyzer'
            : job.type === 'splat-finish'
              ? 'splat-transform'
              : job.type === 'depth-reconstruct'
              ? 'depth-fusion'
              : job.type === 'person-4d-reconstruct'
                ? '4d-capture'
                : job.type === 'thing-interactive-asset'
                ? 'physag3d'
                : job.type === 'sensenova-vision'
                ? 'sensenova-vision'
              : job.type === 'memory-push'
                ? 'companion-memory'
              : job.type === 'scan-address'
                ? 'address-lookup'
                : job.type === 'place-register'
                  ? 'scan-match'
                  : job.type === 'floor-plan'
                    ? 'floor-plan-worker'
                    : 'local-coordinator'
      job.progress = 0.35
      job.updatedAt = new Date().toISOString()
      return job
    })
    if (!job) return
    broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: world.worldId, job }, scopeOfWorld(world))
    broadcastLegacyJobUpdate(job)
    if (signal && RUNNERS_WITHOUT_SIGNAL.includes(job.type)) {
      const type = job.type
      signal.addEventListener('abort', () => {
        console.warn(`[world-jobs] ${jobId} (${type}) cannot be stopped from here: its driver takes no signal, so it runs on under its own budget`)
      }, { once: true })
    }

    if (job.type === 'keyframe-purge') {
      await _runKeyframePurgeJob(slug, jobId, signal)
      return
    }

    // A deletion kept for later is not stopped by the deadline: it removes files and is over in seconds.
    if (job.type === 'scan-delete') {
      await _runScanDeleteJob(slug, jobId)
      return
    }

    if (job.type === 'session-delete') {
      await _runSessionDeleteJob(slug, jobId)
      return
    }

    if (job.type === 'lingbot-map-reconstruct') {
      await _runLingBotMapJob(slug, jobId, signal)
      return
    }

    if (job.type === 'colmap-poses') {
      await _runColmapPosesJob(slug, jobId, signal)
      return
    }

    if (job.type === 'pose-refine') {
      await _runPoseRefineJob(slug, jobId, signal)
      return
    }

    if (job.type === 'room-reconstruct') {
      await _runRoomReconstructJob(slug, jobId, signal)
      return
    }

    if (job.type === 'splat-train') {
      await _runSplatTrainJob(slug, jobId, signal)
      return
    }

    if (job.type === 'splat-align') {
      await _runSplatAlignJob(slug, jobId)
      return
    }

    if (job.type === 'splat-detect') {
      await _runSplatDetectJob(slug, jobId, signal)
      return
    }

    if (job.type === 'splat-finish') {
      await _runSplatFinishJob(slug, jobId, signal)
      return
    }

    if (job.type === 'depth-reconstruct') {
      await _runDepthReconstructJob(slug, jobId, signal)
      return
    }

    if (job.type === 'sensenova-vision') {
      await _runSenseNovaVisionJob(slug, jobId, signal)
      return
    }

    if (job.type === 'grounded-sam2') {
      await _runGroundedSam2Job(slug, jobId, signal)
      return
    }
    if (job.type === 'object-mesh') {
      await _runObjectMeshJob(slug, jobId, signal)
      return
    }

    if (job.type === 'panoptic-scan') {
      await _runPanopticScanJob(slug, jobId, signal)
      return
    }

    if (job.type === 'panoptic-lift') {
      await _runPanopticLiftJob(slug, jobId)
      return
    }

    if (job.type === 'floor-plan') {
      await _runFloorPlanJob(slug, jobId, signal)
      return
    }

    if (job.type === 'person-4d-reconstruct') {
      await _runPerson4DJob(slug, jobId, signal)
      return
    }

    if (job.type === 'thing-interactive-asset') {
      await _runThingInteractiveAssetJob(slug, jobId, signal)
      return
    }

    if (job.type === 'memory-push') {
      await _runMemoryPushJob(slug, jobId, signal)
      return
    }

    if (job.type === 'thing-correspondence') {
      await _runThingCorrespondenceJob(slug, jobId, signal)
      return
    }

    if (job.type === 'export-world') {
      await _runExportWorldJob(slug, jobId, signal)
      return
    }

    if (job.type === 'optimize-scan') {
      await _runOptimizeScanJob(slug, jobId, signal)
      // A scan stored over while this job read it is optimized again from what is there now (server/world/scan_replace.ts).
      const optimized = job.payload?.['filename']
      if (typeof optimized === 'string' && scanReplacements.takeReoptimize(optimized)) void enqueueOptimizeScanJob(optimized)
      return
    }

    if (job.type === 'place-register') {
      await _runPlaceRegisterJob(slug, jobId, signal)
      return
    }

    if (job.type === 'scan-address') {
      await _runScanAddressJob(slug, jobId, signal)
      return
    }

    if (job.type === 'align-scan') {
      await _runAlignScanJob(slug, jobId, signal)
      return
    }

    // Generic placeholder-type completion path (the four WorldJobTypes with
    // no dedicated runner — ADR 0003 "Placeholder WorldJobTypes"). Was its
    // own detached `setTimeout(..., 650)`; now `await sleep(650)` so the pump
    // waits for it to settle before dequeuing the next entry, per ADR 0003
    // "Single-flight execution".
    await sleepUnlessOverdue(650, signal)
    try {
      stopIfOverdue(signal)
      const placeholderPreflight = await keyframePreflight(slug, jobId)
      const { world: current, value: currentJob } = await updateWorld(slug, (current) => {
        const currentJob = current.jobs.find(j => j.jobId === jobId)
        if (!currentJob || currentJob.status === 'failed') return null
        const failure = jobFailureReason(currentJob, current, placeholderPreflight)
        if (failure) {
          currentJob.status = 'failed'
          currentJob.error = failure
          currentJob.result = failure
          currentJob.progress = 1
        } else {
          currentJob.status = 'completed'
          currentJob.result = jobResultFor(currentJob)
          currentJob.artifacts = jobArtifactsFor(currentJob, current)
          currentJob.progress = 1
          applyCompletedJobToWorld(currentJob, current)
        }
        currentJob.updatedAt = new Date().toISOString()
        return currentJob
      })
      if (!currentJob) return
      broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: current.worldId, job: currentJob }, scopeOfWorld(current))
    } catch (err) {
      console.error('[world-job complete error]', err)
      // Whatever stopped it, the job is not left `processing`. When this write fails as well, failLostWorldJobs finds
      // the job once this dispatch has ended.
      await failWorldJob(slug, jobId, err instanceof JobStoppedError ? err.message : errorMessage(err))
    }
  } catch (err) {
    console.error('[world-job start error]', err)
  }
}

/**
 * Boot-time crash recovery (ADR 0003 "Crash recovery"). Requeues every
 * WorldJob left `'processing'` or `'queued'` by a previous process — both
 * are unreachable otherwise: a `'processing'` job's process died mid-run,
 * and a `'queued'` job has no poller once it's off the in-memory pending
 * queue that died with the old process (nothing scans for queued WorldJobs
 * the way jobs.ts's `_pump()` does). Reuses `mutateWorldFiles()` (the same
 * "iterate every world file, apply logic, save only if changed" helper
 * `removeScanFromWorlds` already uses) instead of a second `WORLDS_DIR`
 * directory-scan implementation — ADR 0001, and this ticket's own Open
 * Questions answer. Called once, at boot, right before `serve(...)`
 * (see the call site's comment for why not earlier — TDZ on later
 * module-level consts the seeded pump dispatch can reach). A job found
 * `'processing'` at its MAX_INTERRUPTED_RUNS-th boot is failed instead of
 * requeued, so one that kills the server is not run at every start
 * (recoverStuckWorldJobs). A deletion is the exception: it is always requeued.
 */
async function recoverWorldJobsOnBoot(): Promise<void> {
  // Broadcasting/enqueueing happens after the mutateWorldFiles() pass below
  // (not inside the mutator) so every recovered job is persisted via
  // mutateWorldFiles' locked write before anything is broadcast or handed to the pump —
  // mirrors the save-before-broadcast ordering every other job transition
  // in this file follows (e.g. _runLingBotMapJob).
  const recoveredByWorld: Array<{ worldId: string; shareSlug: string; projectId: string | null; jobs: WorldJob[] }> = []
  await mutateWorldFiles((world) => {
    const recovered = recoverStuckWorldJobs(world.jobs)
    if (recovered.length === 0) return false
    recoveredByWorld.push({ worldId: world.worldId, shareSlug: world.shareSlug, projectId: world.projectId ?? null, jobs: recovered })
    return true
  })
  // A deletion kept for later (C-01) goes before every other job, and the marks it held go up again before any job is handed
  // to the pump: nothing starts on what it deletes, and none of it is served, from boot until it has run.
  // Recovery always requeues a deletion: MAX_INTERRUPTED_RUNS leaves deletions out.
  const deletions = recoveredByWorld.flatMap(({ shareSlug, jobs }) => jobs.filter((job) => isDeletionJob(job)).map((job) => ({ shareSlug, job })))
  for (const { job } of deletions) {
    const filename = asString(job.payload?.['filename'])
    const sessionId = asString(job.payload?.['sessionId'])
    if (job.type === 'scan-delete' && filename) await holdScanDeletion(filename, { scansDir: SCANS_DIR, sessionsDir: SESSIONS_DIR })
    if (job.type === 'session-delete' && sessionId) holdSessionDeletion(sessionId)
  }
  for (const { shareSlug, job } of deletions) worldJobPump.enqueue(shareSlug, job.jobId)
  for (const { worldId, shareSlug, projectId, jobs } of recoveredByWorld) {
    for (const job of jobs) {
      broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId, job }, { worldId, slug: shareSlug, projectId })
      // Requeue is a real status transition, so it fires the legacy
      // 'job-update' event too (no-op for every type but optimize-scan) —
      // same pairing every other optimize-scan transition uses, per ticket
      // 0004. Nothing is listening this early at boot, but keeping the two
      // events paired means the rule holds wherever recovery is called from.
      broadcastLegacyJobUpdate(job)
      // Failed, not requeued: the server stopped too many times while it ran (MAX_INTERRUPTED_RUNS). It is not run again.
      if (job.status !== 'queued') {
        console.warn(`[world-jobs] ${job.jobId} (${job.type}) in world '${shareSlug}' was not requeued: ${job.error}`)
        continue
      }
      // Recovery doesn't get its own execution path — it just seeds the
      // normal pump (ADR 0003 "Crash recovery", step 4). A deletion is in it already, first.
      if (!isDeletionJob(job)) worldJobPump.enqueue(shareSlug, job.jobId)
    }
    console.log(`[world-jobs] recovered ${jobs.length} stuck job(s) in world '${shareSlug}'`)
  }
}

async function _runThingCorrespondenceJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const world = await loadWorld(slug)
    const detections = await detectionLikesForWorld(world)
    stopIfOverdue(signal)
    // A position the capture only guessed is not a place (`isGuessedPlacement`): those sightings are not filed, and an earlier run's are taken out.
    const measured = withoutGuessedSightings(world, detections)
    const guessedLeftOut = detections.length - measured.detections.length
    const result = runThingCorrespondence({ worldId: world.worldId, things: measured.things, thingObservations: measured.observations }, measured.detections)
    // Scans left out because they are not in the Place frame (D6): the Things below do not include theirs, and the job says so.
    const scansLeftOut = world.scans.filter(scan => !scanTakesPartInThingMatching(scan)).length

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      current.things = result.things
      current.thingObservations = result.observations
      dropThingPatches(current, measured.droppedThingIds)
      // A scan taken out of the world while this ran has no row in `current`, and what it saw does not come back with the result.
      dropWhatGoneScansSaw(current)
      currentJob.progress = 1
      currentJob.status = 'completed'
      currentJob.result = jobResultFor(currentJob) + scansLeftOutNote(scansLeftOut) + guessedSightingsNote(guessedLeftOut)
      currentJob.artifacts = [
        {
          type: 'thing-correspondence-summary',
          label: 'Thing correspondence summary',
          metadata: {
            things: current.things.length,
            observations: current.thingObservations.length,
            scansLeftOut,
            // Only when there were some, as the sentence in the result is: a job with no guess has the summary it always had.
            ...(guessedLeftOut > 0 ? { guessedLeftOut } : {}),
          },
        },
        ...result.artifacts,
      ]
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[thing-correspondence] job failed:', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * The scan GLB the viewer draws for a scan: the optimize-scan output that the
 * scan's manifest names, else the raw upload. This is the rule
 * `loadScanIntoWorld` applies in src/viewer/viewer.ts, so the export holds
 * what the editor shows. Null when that file is not on disk.
 */
async function scanGlbBytesForExport(filename: string): Promise<Uint8Array | null> {
  const base = filename.replace(/\.glb$/, '')
  // A leftover optimization after a deletion is not a scan, and a manifest cannot select a different scan.
  if (!safeScanName(filename) || !filename.endsWith('.glb')) return null
  const source = await exportFileStat(`${SCANS_DIR}/${filename}`)
  if (!source) return null
  let target = filename
  try {
    const manifest = JSON.parse(await fs.readFile(`${SCANS_DIR}/${base}.manifest.json`, 'utf8')) as OptimizeScanManifest
    if (manifest.artifacts?.optimized?.filename === `${base}.opt.glb`) {
      // Replace and Undo drop old outputs, but an optimizer already running can write its old copy later.
      const optimized = await exportFileStat(`${SCANS_DIR}/${base}.opt.glb`)
      if (optimized && (manifest.sourceGeneration === undefined
        ? optimized.mtimeNs >= source.ctimeNs
        : manifest.sourceGeneration === exportFileGeneration(source))) target = manifest.artifacts.optimized.filename
    }
  } catch { /* no manifest: the viewer loads the raw upload */ }
  try {
    return await readBytes(`${SCANS_DIR}/${target}`)
  } catch {
    return null
  }
}

/**
 * Each scan's layers, for an export that asks for them (`payload.includeLayers`, G16): the records whose file is on disk
 * (presentScanLayers), each with its file's size, and read only if the composer takes it (server/layers/export_layers.ts),
 * so a splat over the export's budget is never loaded.
 */
async function exportLayerSources(scans: readonly ScanManifest[]): Promise<Map<string, ExportLayerSource[]>> {
  const byScan = new Map<string, ExportLayerSource[]>()
  for (const scan of scans) {
    const sources: ExportLayerSource[] = []
    for (const record of (await presentScanLayers(SCANS_DIR, scan.filename)).layers) {
      if (record.file !== layerFileName(scan.filename, record.type)) continue
      const path = `${SCANS_DIR}/${record.file}`
      let bytes: number
      try {
        bytes = (await fs.stat(path)).size
      } catch {
        // Gone since it was listed, and the layer with it.
        continue
      }
      sources.push({ record, bytes, read: async () => readScanGlb(await readBytes(path)) })
    }
    if (sources.length > 0) byScan.set(scan.scanId, sources)
  }
  return byScan
}

// A replacement, including Undo, can preserve the filename, size and mtime. Check the file's identity
// and change time as well, without rereading every mesh and splat into memory on a download.
async function exportFileStat(path: string) {
  const stat = await fs.lstat(path, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (!stat) return null
  if (!stat.isFile()) throw new Error('Invalid export input.')
  return stat
}

function exportFileGeneration(stat: import('node:fs').BigIntStats): string {
  return createHash('sha256').update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')).digest('hex')
}

/**
 * The sha256 of the world export at `path`, which GET /worlds/:slug/export.glb compares with its build record. It is kept
 * against the file's generation (exportFileGeneration), so the file is read for it once, not on every download, until
 * another export replaces it. `file` is the body the route made of `path`, and the digest is read through it. Null when
 * the file at `path` is no longer the one fileBody found, or that read fails.
 */
const exportDigests = new Map<string, { generation: string; sha256: Promise<string> }>()
async function exportDigest(path: string, file: FileBody): Promise<string | null> {
  // After fileBody's look at the file. One replaced in between is refused here: a digest another request kept for the
  // new file would otherwise vouch for it, and the body, still bound to the old one, would fail after the headers.
  const stat = await exportFileStat(path).catch(() => null)
  const found = file.stat
  if (!stat || Number(stat.dev) !== found.dev || Number(stat.ino) !== found.ino || Number(stat.size) !== found.size) {
    return null
  }
  const generation = exportFileGeneration(stat)
  let known = exportDigests.get(path)
  if (known?.generation !== generation) {
    const sha256 = (async () => {
      const hash = createHash('sha256')
      for await (const chunk of file.stream()) hash.update(chunk)
      return hash.digest('hex')
    })()
    known = { generation, sha256 }
    // One entry a world, and none for a read that failed.
    exportDigests.set(path, known)
    sha256.catch(() => {
      if (exportDigests.get(path) === known) exportDigests.delete(path)
    })
  }
  return await known.sha256.catch(() => null)
}

async function exportFileStamp(path: string): Promise<string | null> {
  const stat = await exportFileStat(path)
  return stat && exportFileGeneration(stat)
}

// The source of a tagged export includes the scan files, derived tags, placements and saved edits.
// Keep filesystem details out of job metadata. Only the digest leaves the server.
async function exportSourceRevision(world: WorldProject, includeLayers: boolean): Promise<string | null> {
  const hash = createHash('sha256').update(JSON.stringify([
    world.worldId, world.projectId ?? null, world.name, world.georefVersion, world.sceneGraph?.revision,
    world.patchRevision, world.things, world.thingObservations, includeLayers,
    world.jobs.filter(j => j.type === 'sensenova-vision' && j.status === 'completed').map(j => j.jobId),
  ]))
  // Each scan's node is named as the scan goes by (exportScanName), which can be its room's name: renaming the room
  // makes a built export stale, as renaming the scan does.
  const areas = world.projectId ? await placeAreasOf(world.projectId) : null
  for (const scan of world.scans) {
    if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || whatOfScanIsBeingDeleted(scan)) return null
    const base = SCANS_DIR + '/' + scan.filename.slice(0, -4)
    const files = ['.glb', '.json', '.manifest.json', '.opt.glb', '.panoptic.detections.json', '.splat.ply',
      '.splat-train.manifest.json', '.splat-detect.manifest.json', '.interactions.json'].map(ext => base + ext)
    if (includeLayers) {
      for (const file of [layersIndexName(scan.filename), layerFileName(scan.filename, 'lidar-points'), layerFileName(scan.filename, 'gaussian-splat')]) {
        files.push(SCANS_DIR + '/' + file)
      }
    }
    const session = sessionDir(scan.sessionId)
    if (session) files.push(session + '/keyframes.jsonl', session + '/' + GROUNDED_MASKS, session + '/' + WILDLIFE_MASKS)
    const stamps = await Promise.all(files.map(exportFileStamp))
    const meta = await readScanSidecar(scan.filename)
    if ((stamps[1] && !meta) || !belongsToWorldProject(world.projectId ?? null, scanProjectId(meta ?? {}))) return null
    // The node's name goes in only where it is not the stored name the node always had, so an export built before scans
    // were named by their rooms stays current where its nodes' names are unchanged.
    const label = exportScanName(scan, world, areas)
    hash.update(JSON.stringify([scan.scanId, scan.filename, scan.name, scan.capturedAt, scan.localToWorld, scan.areaId,
      scan.sessionId, scan.scaleMode, scan.scaleKind, stamps, ...(label === (scan.name || scan.filename) ? [] : [label])]))
  }
  return hash.digest('hex')
}

/**
 * `export-world`: one tagged glTF for the whole Place (world_export.ts). Reads
 * each scan's GLB as the viewer does, composes them in the Place frame, and
 * writes `<slug>.world.glb` beside the world manifest. Any scan that could not
 * be included is named in the result, never dropped silently.
 */
async function _runExportWorldJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    // As a reader sees the world: a scan whose deletion has been asked for is neither read nor named (C-01).
    const world = listedWorld(await loadWorld(slug))
    const includeLayers = world.jobs.find(candidate => candidate.jobId === jobId)?.payload?.['includeLayers'] === true
    const sourceRevision = await exportSourceRevision(world, includeLayers)
    if (!sourceRevision) throw new Error('The Place contains an unavailable scan. Refresh it and try again.')
    const scanGlbs = new Map<string, Document>()
    const unreadable: string[] = []
    const tags = new Map<string, ScanTags>()
    // The Place's rooms, so a scan is named as it goes by (shownScanName) in the file's nodes and in what the job says.
    const areas = world.projectId ? await placeAreasOf(world.projectId) : null
    for (const scan of world.scans) {
      stopIfOverdue(signal)
      const bytes = await scanGlbBytesForExport(scan.filename)
      // A missing file is reported by the composer as a missing scan.
      if (!bytes) continue
      try {
        scanGlbs.set(scan.scanId, await readScanGlb(bytes))
      } catch (err) {
        unreadable.push(`Could not read the GLB for "${exportScanName(scan, world, areas)}": ${errorMessage(err)}.`)
      }
    }

    for (const scan of world.scans) {
      if (!scanGlbs.has(scan.scanId)) continue
      stopIfOverdue(signal)
      tags.set(scan.scanId, await exportTagsForScan(scan))
    }

    // A GeoPose in the export is off unless the job asks for it (payload.includeGeoPose).
    const includeGeoPose = world.jobs.find(candidate => candidate.jobId === jobId)?.payload?.['includeGeoPose'] === true
    // So are the scans' layers (payload.includeLayers), each under its scan's node, within one splat budget (G16).
    const scanLayers = includeLayers ? await exportLayerSources(world.scans.filter((scan) => scanGlbs.has(scan.scanId))) : undefined
    const exported = await composeWorldExport(world, scanGlbs, { includeGeoPose, includeLayers, scanLayers, tags, areas })
    stopIfOverdue(signal)
    if (sourceRevision !== await exportSourceRevision(listedWorld(await loadWorld(slug)), includeLayers)) {
      throw new Error('The scans changed while building the export. Try again.')
    }
    const path = worldExportPath(slug)
    const tmp = `${path}.${crypto.randomUUID()}.tmp`
    try {
      await fs.writeFile(tmp, exported.bytes)
      await replaceFile(tmp, path)
    } catch (err) {
      // A failed write leaves no copy of the scans' geometry behind: no deletion path would look for it.
      await fs.rm(tmp).catch(() => {})
      throw err
    }

    const warnings = [...exported.warnings, ...unreadable]
    const summary = `Exported ${exported.scanCount} scan${exported.scanCount === 1 ? '' : 's'}` +
      (includeLayers ? `, ${exported.layerCount} layer${exported.layerCount === 1 ? '' : 's'}` : '') +
      ` and ${exported.thingCount} Thing${exported.thingCount === 1 ? '' : 's'} to ${safeSlug(slug)}.world.glb.`
    const result = [summary, ...warnings].join(' ')

    await commitWorldJob(slug, jobId, (currentJob) => {
      currentJob.status = 'completed'
      currentJob.result = result
      currentJob.artifacts = [{
        type: 'world-glb',
        label: `${world.name} world export (.world.glb)`,
        url: `/worlds/${encodeURIComponent(safeSlug(slug))}/export.glb`,
        metadata: {
          bytes: exported.bytes.byteLength,
          sha256: createHash('sha256').update(exported.bytes).digest('hex'),
          sourceRevision,
          ...(world.sceneGraph ? {sceneRevision:world.sceneGraph.revision} : {}),
          scanCount: exported.scanCount,
          thingCount: exported.thingCount,
          missingScans: exported.missingScans,
          warnings,
          ...(includeLayers ? { layerCount: exported.layerCount, layersLeftOut: exported.layersLeftOut } : {}),
        },
      }]
      currentJob.progress = 1
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[export-world] job failed:', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * The `detections` array gltf.ts writes alongside the plain `labels` list, as thing correspondence takes them: label,
 * confidence and position, how the capture found the position (`placement`), and from 0.2.2 the GLB node's objectId, the
 * AI label, the description, the facts and the oriented box (`obb`, passed on as `box`: thingLikesForScan carries it into the
 * Place frame) (server/world/sidecar_detections.ts reads and checks them).
 */
function detectionsFromMeta(value: unknown): ScanDetectionInput[] {
  return readSidecarDetections(value).map((detection) => ({
    label: detection.label,
    confidence: detection.confidence,
    worldPos: detection.worldPos,
    ...(detection.objectId ? { objectId: detection.objectId } : {}),
    ...(detection.obb ? { box: detection.obb } : {}),
    ...(detection.placement ? { placement: detection.placement } : {}),
    ...(detection.aiLabel ? { aiLabel: detection.aiLabel } : {}),
    ...(detection.description ? { description: detection.description } : {}),
    ...(detection.facts ? { facts: detection.facts, factSources: detection.factSources } : {}),
  }))
}

/**
 * Detections for thing correspondence: every one with a position, each saying how the capture found it
 * (`placement`). A scan exported before gltf.ts recorded positions keeps its labels but gets no Things,
 * because any position given to it would be invented. A position the capture only guessed ('fallback') is
 * listed here, so the job can say it left it out, and is not matched (`withoutGuessedSightings`).
 */
async function detectionLikesForWorld(world: WorldProject): Promise<DetectionLike[]> {
  const detections: DetectionLike[] = []
  for (const scan of world.scans) {
    // A scan that is not in the Place frame has no position that can be compared with the Things' (D6).
    if (!scanTakesPartInThingMatching(scan)) continue
    let meta: Record<string, unknown> = {}
    try {
      meta = JSON.parse(await fs.readFile(scanMetaPath(scan.filename), 'utf8')) as Record<string, unknown>
    } catch { /* no metadata sidecar */ }

    const withPositions = detectionsFromMeta(meta['detections'])
    if (withPositions.length > 0) {
      // Positions are in this scan's session frame. thingLikesForScan maps them into the Place
      // frame through the scan's localToWorld, so scans from different sessions compare.
      detections.push(...thingLikesForScan(scan, withPositions))
      continue
    }

    // Labels only (exported before gltf.ts recorded positions): no Thing. The labels stay in the
    // scan's own sidecar. Inventing a position here placed objects up to about 2 km from the Place.
  }
  return detections
}

/**
 * `colmap-poses` runner — solves camera poses for a session with COLMAP.
 *
 * This is the CPU counterpart to `_runLingBotMapJob`. Both write the same two
 * artifacts (a poses.json and a sparse seed cloud) into the session dir, which
 * is what lets `buildBrushDataset` consume either through one path
 * (ADR 0001). A missing COLMAP binary is reported as a *skip* with a
 * remediation, never a failure, matching every other optional-tool stage here.
 */
/**
 * `splat-align` runner — fits the similarity transform that carries a trained splat out of
 * structure-from-motion's arbitrary units and into the Place's metric frame.
 *
 * The driver deliberately does not read the world file (it takes `calibration` as an argument),
 * so this runner is the piece that knows where calibration lives: on the scan entry. That
 * separation is why the driver stayed unit-testable without a world fixture.
 *
 * A scan with no calibration is a *skip*, not a failure — with no calibrated metres to fit
 * against, the only "scale" available would be the AR runtime's unverified units, and claiming
 * a metric result from those is precisely the unbacked claim ADR 0005 rule 3 forbids.
 */
async function _runSplatAlignJob(slug: string, jobId: string): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath } = start

    const base = scan.filename.replace(/\.glb$/, '')

    // Calibration reaches the server through the scan's meta sidecar, not through
    // ScanManifest: `ScanCalibration` lives on the client-side `ScanEntry` (the project
    // store) and is written into `<base>.json` by the GLB exporter alongside the scan.
    // ScanManifest only surfaces the flattened `calibrationMethod`/`calibrationStatus`
    // summary fields, which are not enough to fit against — the fit needs the full
    // `sessionToProject` matrix. Reading the sidecar directly is therefore the honest
    // path, and an absent/unparseable sidecar simply yields no calibration, which
    // runSplatAlign already treats as a skip.
    let calibration: ScanCalibration | null = null
    try {
      const raw = JSON.parse(await fs.readFile(scanMetaPath(scan.filename), 'utf8')) as Record<string, unknown>
      const candidate = raw['calibration']
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        calibration = candidate as ScanCalibration
        // The statement that the scan is in no Place frame (the record's, or the flat key that outlives a replaced record) goes
        // with the calibration, so the fit does not call it placed in the Place.
        if (asOutsidePlaceFrame(candidate, raw['calibrationOutsidePlaceFrame'])) calibration = { ...calibration, outsidePlaceFrame: true } as ScanCalibration
        // And the unit the sidecar records for it, under the flat keys or the record's: the fit is only made in metres.
        calibration = { ...calibration, ...calibrationScaleFromMeta(raw) } as ScanCalibration
      }
    } catch {
      // No sidecar, or malformed JSON — indistinguishable from "not calibrated" here,
      // and both lead to the same skip with the same remediation.
    }

    // The other metre stick, and the only one a tripod or video capture can
    // ever have: a distance somebody measured between two of the spots the
    // camera stood at. Without this the `'known-distance'` tier had no caller
    // at all and no station capture could obtain any scale, however well it
    // reconstructed. The session record is where a measurement lives (see
    // known_distance.ts) — the scan's meta sidecar holds the *derived*
    // calibration, which is this run's output, not its input.
    const knownDistances = await readKnownDistances(sessionPath)

    const result = await runSplatAlign({
      sessionDir: sessionPath,
      calibration,
      knownDistances,
      plyPath: `${SCANS_DIR}/${base}.splat.ply`,
      provenance: { sessionId, scanId: scan.scanId },
    })

    // Persist the frame the tier derived, before the job is committed.
    //
    // `runSplatAlign` hands a `ScanCalibration` back rather than writing one
    // because a calibration belongs to the scan record, which that module does
    // not own — this does. Writing it into the same sidecar `calibration` is
    // read from above is what makes the size durable: the next reader of this
    // scan sees a `method: 'known-distance'` frame with the residual that
    // backs it, instead of an uncalibrated scan that has to be measured again.
    //
    // A later align run that finds this calibration but no measurement does
    // NOT re-use it as a metric camera path — runSplatAlign refuses that
    // explicitly, because a known-distance frame maps solver coordinates, not
    // AR-session ones. The measurement in the session is what re-derives it.
    if (result.status === 'ok' && result.calibration) {
      try {
        const metaPath = scanMetaPath(scan.filename)
        let meta: Record<string, unknown> = {}
        try {
          meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>
        } catch (err) {
          // No sidecar yet: this run mints one. One that is there and could not be read is not written over with the calibration alone.
          if (!isNotFound(err)) throw err
        }
        // The record is replaced and the floor height it held is kept beside it (withReplacedCalibration): the scan is still
        // placed by the flat transform, and the manifest's calibrationGroundY would read null once the record went.
        await writeJsonAtomic(metaPath, withReplacedCalibration(meta, result.calibration))
      } catch (err) {
        console.error(`[splat-align] failed to persist calibration for ${scan.filename}:`, err)
      }
    }

    // A splat layer made before this fit was placed without it: move it to where the fit puts the splat. Only its node
    // changes (server/layers/splat_layer.ts), and a layer that cannot be moved never fails the alignment.
    if (result.status === 'ok') {
      try {
        const { placement } = await splatPlacementForScan(SCANS_DIR, scan.filename, scanMetaPath(scan.filename))
        await placeSplatLayer(SCANS_DIR, scan.filename, placement)
      } catch (err) {
        console.error(`[splat-align] could not move the splat layer of ${scan.filename}:`, err)
      }
    }

    // Ordering, for a capture that has both a size and something to place.
    //
    // The lift reads the alignment's `projectTransform`, so a lift that ran
    // before this stage read a frame that did not exist yet. Re-running it
    // here — and only when there are segments on disk to lift, so this never
    // queues work with nothing to do — is what puts "solve, align, then lift"
    // in that order without a scheduler.
    let segmentsExist = false
    if (result.status === 'ok') {
      try {
        await fs.stat(`${sessionPath}/panoptic.segments.json`)
        segmentsExist = true
      } catch { /* nothing segmented yet; a panoptic-scan that finds objects queues its own lift (F-28) */ }
    }

    const chainedLiftJobId = await commitWorldJob(slug, jobId, (currentJob, current) => {
      let chained: string | null = null
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        // Two tiers, two different claims, and the sentence has to be the
        // smaller one when the evidence is smaller. A whole tracked camera
        // path settles size, up, heading and where the room sits; one measured
        // distance settles the size and nothing else, and saying "placed in
        // the Place" off the back of it would be the exact unearned success
        // this stage refuses everywhere else. `determined` is the fact, so the
        // sentence is built from it rather than from the tier's name.
        const determined = result.manifest.determined
        const placed = determined?.heading === true && determined?.origin === true
        const residualText = `${((result.residualM ?? 0) * 100).toFixed(1)} cm`
        // 8th Wall's absolute scale is the runtime's estimate of metres, not a measurement of them.
        const about = result.manifest.scaleKind === 'estimated-metric' ? 'about ' : ''
        currentJob.result = placed
          ? `Scan measured and placed in this Place — ${about}${result.scale?.toFixed(4) ?? '?'} m per scan unit, ` +
            `off by ${residualText} across ${result.correspondenceCount ?? 0} camera position(s).`
          : `Scan now has real-world size — ${about}${result.scale?.toFixed(4) ?? '?'} m per scan unit, ` +
            `off by ${residualText} across ${result.correspondenceCount ?? 0} camera position(s). ` +
            'Which way it faces and where it sits are still unset, so set them in the World Editor ' +
            'before this scan can be placed alongside another.'
        currentJob.artifacts = [{
          type: 'splat-align',
          label: `${scan.name} metric alignment`,
          url: `/scans/${encodeURIComponent(`${base}.splat-align.manifest.json`)}`,
          metadata: {
            scale: result.scale ?? null,
            residualM: result.residualM ?? null,
            residualSource: result.manifest.residualSource ?? null,
            correspondenceCount: result.correspondenceCount ?? null,
            calibrationMethod: result.manifest.calibrationMethod ?? null,
            determined: determined ?? null,
          },
        }]
        if (segmentsExist) {
          const liftJob = createWorldJob(current, 'panoptic-lift', scan.scanId, {
            source: 'auto-chain',
            alignJobId: jobId,
            sessionId,
          })
          chained = liftJob.jobId
        }
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Splat alignment skipped: ${result.manifest.skippedReason ?? 'unknown reason'}` +
          (result.manifest.remediation ? ` — ${result.manifest.remediation}` : '')
        currentJob.artifacts = [{
          type: 'splat-align-skip',
          label: 'Splat alignment skipped',
          url: `/scans/${encodeURIComponent(`${base}.splat-align.manifest.json`)}`,
          metadata: { skippedReason: result.manifest.skippedReason ?? null, remediation: result.manifest.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? 'splat alignment failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
      return chained
    })
    if (chainedLiftJobId) await completeJobSoon(slug, chainedLiftJobId)
  } catch (err) {
    console.error('[splat-align job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

async function _runColmapPosesJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath } = start

    // Fill in geometry only where there is none.
    //
    // A session-backed scan advertises `<sessionId>.glb` that nothing ever
    // wrote (see registerSessionScan), and COLMAP's seed cloud is the first
    // real geometry that path produces. An *uploaded* scan is the opposite
    // case: its GLB already holds mesh, detections, floor plane and camera
    // path, all of which a sparse SfM cloud is strictly less than, so
    // overwriting it would destroy the capture this stage exists to improve.
    const scanGlbPath = `${SCANS_DIR}/${scan.filename}`
    let scanGlbExists = true
    try {
      await fs.stat(scanGlbPath)
    } catch {
      scanGlbExists = false
    }

    const result = await runColmapPoses({
      sessionDir: sessionPath,
      signal,
      ...(scanGlbExists ? {} : {
        glbOutPath: scanGlbPath,
        // `capturedAt` is nullable on the manifest; the builder falls back to
        // "now" rather than writing a null capture time into the provenance.
        glbProvenance: { sessionId, scanId: scan.scanId, capturedAt: scan.capturedAt ?? undefined },
      }),
    })

    // A capture with a tape reading against it is one step from being sized,
    // and this is the step it has to come after: the measurement is applied to
    // solved camera positions, which did not exist until just now. Chaining it
    // here is what makes the order "solve, then align" hold for a station
    // capture without anyone having to queue the second stage by hand — the
    // whole reason the tier had no caller. A capture nobody measured chains
    // nothing, because there would be nothing for the alignment to use.
    const measuredDistances = result.status === 'ok' ? (await readKnownDistances(sessionPath)).length : 0

    const nextJobs = await commitWorldJob(slug, jobId, (currentJob, current) => {
      const chained: string[] = []
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        // 'completed' is right — the solver ran every step and wrote real files
        // — but the sentence a person reads must not stop at the image count.
        // A capture shot from one spot registers every frame and triangulates
        // thousands of points, so "registered 12 image(s), 4410 point(s)" is a
        // success story about a scan that cannot be used (see
        // ColmapReconstructionQuality). The verdict rides on the same line.
        const degenerate = result.quality?.degenerate === true
        currentJob.result =
          `COLMAP registered ${result.registeredImages ?? 0} image(s), ` +
          `${result.pointCount ?? 0} point(s)` +
          (result.glbPath ? `, and wrote ${scan.filename} from the seed cloud` : '') +
          (degenerate
            ? `. This capture needs re-taking: ${result.manifest.remediation ?? 'the solve came out degenerate.'}`
            : '')
        if (measuredDistances > 0) {
          const alignJob = createWorldJob(current, 'splat-align', scan.scanId, {
            source: 'auto-chain',
            solveJobId: jobId,
            sessionId,
            knownDistanceCount: measuredDistances,
          })
          chained.push(alignJob.jobId)
        }
        currentJob.artifacts = [
          {
            type: 'colmap-poses',
            label: `${scan.name} camera poses`,
            url: `/sessions/${encodeURIComponent(sessionId)}/colmap.poses.json`,
            metadata: {
              sessionId,
              registeredImages: result.registeredImages ?? null,
              pointCount: result.pointCount ?? null,
              // The verdict and what backs it, so a reader of the job does not
              // have to open the manifest to find out whether to trust it.
              degenerate: result.quality?.degenerate ?? null,
              reviewStatus: result.quality?.status ?? null,
              degenerateReasons: result.quality?.reasons ?? null,
              stationBaseline: result.quality?.baseline ?? null,
            },
          },
          // The scan's own GLB, not a sidecar: this is the file `scan.glbUrl`
          // has been pointing at since ingest, so it needs no new URL shape.
          ...(result.glbPath
            ? [{
              type: 'scan-glb',
              label: `${scan.name} point-cloud geometry`,
              url: `/scans/${encodeURIComponent(scan.filename)}`,
              metadata: { sessionId, scanId: scan.scanId, pointCount: result.glbPointCount ?? null },
            }]
            : []),
        ]
        applyCompletedJobToWorld(currentJob, current)
        // …and then say what the solve actually found. `applyCompletedJobToWorld`
        // promotes a session scan to 'ready' the moment a GLB exists, which is a
        // claim about geometry — and a degenerate solve writes a GLB like any
        // other. Leaving it at 'ready' is the same unearned success the quality
        // verdict exists to stop, one layer up. `needs-rescan` is `ScanReviewStatus`'s
        // existing word for it, already a legal `ScanManifestStatus`.
        if (result.quality?.degenerate) {
          const degenerateScan = scanForJob(currentJob, current)
          if (degenerateScan) degenerateScan.status = result.quality.status
        } else if (result.quality?.status === 'ready' && result.glbPath &&
            process.env.SCAN_QUEST_SPLAT_AUTO === '1' && currentJob.payload?.autoTrain === true &&
            currentJob.payload.source === 'quest-passthrough' && currentJob.payload.sessionId === sessionId &&
            scanForJob(currentJob, current)?.sessionId === sessionId && !signal?.aborted &&
            !scanIsBeingDeleted(scan.filename) && !sessionIsBeingDeleted(sessionId) &&
            !current.jobs.some((j) => j.type === 'splat-train' && j.scanId === scan.scanId)) {
          // Never overwrite an existing train or add work to an old walk on a retry.
          const train = findOrCreateWorldJob(current, 'splat-train', scan.scanId, {
            source: 'quest-walk', sessionId, solveJobId: jobId,
          })
          if (train.created) chained.push(train.job.jobId)
        }
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `COLMAP skipped: ${result.manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'colmap-poses-skip',
          label: 'COLMAP run skipped',
          url: `/sessions/${encodeURIComponent(sessionId)}/colmap-poses.manifest.json`,
          metadata: { sessionId, skippedReason: result.manifest.skippedReason ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? `colmap exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
      return chained
    })
    for (const id of nextJobs ?? []) await completeJobSoon(slug, id)
  } catch (err) {
    console.error('[colmap-poses job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * `pose-refine` runner (server/colmap/pose_refine.ts): tightens a session's recorded poses with COLMAP and writes them
 * beside the recorded ones. A refused refinement completes the job: it is a measured answer, and the recorded poses
 * stay in use. Nothing about the scan changes, and no job is chained: a trainer uses the result only when asked.
 */
async function _runPoseRefineJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath } = start

    const result = await runPoseRefine({ sessionDir: sessionPath, signal })
    const { manifest } = result
    const sessionUrl = `/sessions/${encodeURIComponent(sessionId)}`
    const manifestUrl = `${sessionUrl}/${POSE_REFINE_MANIFEST_FILE}`

    await commitWorldJob(slug, jobId, (currentJob) => {
      currentJob.progress = 1
      if (result.status === 'ok' && manifest.decision === 'accepted') {
        const metrics = manifest.metrics!
        currentJob.status = 'completed'
        currentJob.result = acceptedSummary(manifest)
        currentJob.artifacts = [{
          type: 'pose-refine',
          label: `${scan.name} refined camera poses`,
          url: `${sessionUrl}/${POSE_REFINE_POSES_FILE}`,
          metadata: {
            sessionId,
            manifestUrl,
            inliers: metrics.inliers,
            offered: metrics.offered,
            medianMove: metrics.medianMove,
            units: manifest.units ?? null,
          },
        }]
      } else if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = `Pose refinement refused, the recorded poses are kept: ${manifest.refusal?.message ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'pose-refine-refused',
          label: `${scan.name} pose refinement refused`,
          url: manifestUrl,
          metadata: { sessionId, reason: manifest.refusal?.reason ?? null, inliers: manifest.metrics?.inliers ?? null },
        }]
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Pose refinement skipped: ${manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'pose-refine-skip',
          label: 'Pose refinement skipped',
          url: manifestUrl,
          metadata: { sessionId, skippedReason: manifest.skippedReason ?? null, remediation: manifest.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = manifest.error ?? `colmap exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[pose-refine job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

async function _runLingBotMapJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath } = start

    const base = scan.filename.replace(/\.glb$/, '')
    const glbSidecarPath = `${SCANS_DIR}/${base}.lingbot.glb`
    const result = await runLingBotMapReconstruction({
      sessionDir: sessionPath,
      scriptPath: LINGBOT_MAP_SCRIPT,
      glbSidecarPath,
      glbExtras: { sessionId, scanId: scan.scanId },
      signal,
    })

    const chainedFloorPlanJobId = await commitWorldJob(slug, jobId, (currentJob, current) => {
      let chained: string | null = null
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = jobResultFor(currentJob)
        currentJob.artifacts = jobArtifactsFor(currentJob, current)
        // The floor plan is drawn from the cloud this run just wrote (kill switch: FLOORPLAN_AUTO=0).
        if (floorPlanFollowsReconstruct(result, FLOORPLAN_AUTO)) {
          chained = createWorldJob(current, 'floor-plan', scan.scanId, { source: 'auto-chain', reconstructJobId: jobId, sessionId }).jobId
        }
        if (result.glbSidecarPath) {
          const glbName = result.glbSidecarPath.split('/').pop()!
          currentJob.artifacts ??= []
          currentJob.artifacts.push({
            type: 'lingbot-map-glb',
            label: `${scan.name} LingBot-Map GLB`,
            url: `/scans/${encodeURIComponent(glbName)}`,
            metadata: { points: result.glbPointCount ?? null },
          })
          const targetScan = current.scans.find(s => s.scanId === scan.scanId)
          if (targetScan && !targetScan.layerIndex.some(l => l.id === 'lingbot-map')) {
            targetScan.layerIndex.push({
              id: 'lingbot-map',
              type: 'points',
              label: 'LingBot-Map reconstruction',
              visibleByDefault: false,
              encodedInGlb: true,
              source: 'derived',
              count: result.glbPointCount ?? null,
            })
          }
        }
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        // The fix rides with the reason, as every other skip's does (FN-136).
        currentJob.result = `LingBot-Map skipped: ${result.skippedReason ?? 'unknown reason'}` +
          (result.remediation && !(result.skippedReason ?? '').includes(result.remediation) ? ` — ${result.remediation}` : '')
        currentJob.artifacts = [{
          type: 'lingbot-map-skip',
          label: 'LingBot-Map run skipped',
          url: `/sessions/${encodeURIComponent(sessionId)}/lingbot-map.manifest.json`,
          metadata: { sessionId, skippedReason: result.skippedReason ?? null, remediation: result.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        // A degenerate run's problem is in `error` and its fix in `remediation`. The job text reads only the
        // error, so the fix is joined onto it here.
        const reason = result.error ?? `worker exit ${result.exitCode}`
        currentJob.error = result.remediation ? `${reason} ${result.remediation}` : reason
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
      return chained
    })
    if (chainedFloorPlanJobId) await completeJobSoon(slug, chainedFloorPlanJobId)
  } catch (err) {
    console.error('[lingbot-map job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/** What a floor-plan job drawn from scene planes says it did, from its manifest. */
function scenePlanJobResult(manifest: FloorPlanManifest): string {
  const objects = manifest.scene?.objects ?? 0
  const drawn = manifest.wallCount === 0
    ? 'only the part of the floor it tracked, with no walls'
    : 'the floor\'s outline, the walls, doors and windows'
  return `Floor plan drawn from the AR runtime's scene planes: ${drawn}, and ` +
    `${objects} object${objects === 1 ? '' : 's'} at their positions. The .floor-plan.json and .svg sidecars are in metres, ` +
    'in the scan frame: derived, not survey-grade.'
}

/**
 * floor-plan — a 2D plan of the scan (server/floor_plan.ts): from the AR runtime's floor and wall planes when the
 * scan's sidecar has a wall among them, else from its LingBot-Map point cloud.
 *
 * Shaped like _runSplatDetectJob: a scan with no session, or a session with no cloud, is a skip the driver words, not
 * a failure here. The plan is a sidecar and nothing else: it adds no layer to the scan and leaves its status alone,
 * because it draws no geometry in the scan's frame and judges nothing about the capture.
 */
async function _runFloorPlanJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await claimJobScan(slug, jobId)
    if (!claimed) return
    const { scan, payload } = claimed

    const base = scan.filename.replace(/\.glb$/, '')
    const sessionId = scan.sessionId ?? undefined
    const sessionPath = sessionId ? sessionDir(sessionId) ?? undefined : undefined
    const manifestName = `${base}.floor-plan.manifest.json`
    // A request may tune the shortest wall kept; anything but a finite number at or above 0 leaves the driver's default.
    const minWall = payload?.['minWallM']
    // Whether the scan has a calibration is asked of its sidecar, which splat-align's job reads the same way: the manifest
    // shows the flat summary only, and that job replaces the record under it (isUncalibratedScan). A sidecar that is missing
    // or is not a JSON object says nothing, so the scan is not taken to have no calibration.
    const sidecar = await readScanSidecar(scan.filename)
    const outputs = {
      outputJsonPath: `${SCANS_DIR}/${base}.floor-plan.json`,
      outputSvgPath: `${SCANS_DIR}/${base}.floor-plan.svg`,
      manifestPath: `${SCANS_DIR}/${manifestName}`,
      provenance: { sessionId, scanId: scan.scanId },
    }
    // A scan whose sidecar has the AR runtime's wall planes is drawn from its planes: no cloud, no worker, in metres, with
    // the scan's objects on it (floorPlanFromScenePlanes). Any other is drawn from its LingBot-Map cloud; a floor plane
    // with no wall is the patch the phone tracked, so it is drawn only when there is no cloud.
    const scene = sidecar === null ? null : scenePlanSource(sidecar)
    const fromScene = scene !== null && (scenePlanHasWall(scene) || (await floorPlanCloud(sessionPath)) === null)
    const result = fromScene
      ? await floorPlanFromScenePlanes({ sidecar: sidecar!, ...outputs })
      : await runFloorPlan({
        sessionDir: sessionPath,
        ...outputs,
        minWallM: typeof minWall === 'number' && Number.isFinite(minWall) && minWall >= 0 ? minWall : undefined,
        // The calibration's unit, and for a scan with none, the one the runtime that posed its keyframes stamped on them.
        scaleKind: scaleKindOfScan(scan),
        uncalibrated: sidecar !== null && isUncalibratedScan(sidecar),
        // Objects with positions, for a suggested room name (server/floor_plan_openings.ts).
        scanMetaPath: scanMetaPath(scan.filename),
        panopticDetectionsPath: `${SCANS_DIR}/${base}.panoptic.detections.json`,
        signal,
      })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = fromScene ? scenePlanJobResult(result.manifest) : jobResultFor(currentJob)
        currentJob.artifacts = fromScene
          ? [{
            type: 'floor-plan-inputs',
            label: `${scan.name} floor-plan inputs`,
            metadata: { sessionId: scan.sessionId, input: 'scene-planes', ...(result.manifest.scene ?? {}) },
          }]
          : jobArtifactsFor(currentJob, current)
        currentJob.artifacts ??= []
        currentJob.artifacts.push({
          type: 'floor-plan',
          label: `${scan.name} floor plan`,
          url: `/scans/${encodeURIComponent(`${base}.floor-plan.json`)}`,
          metadata: {
            areaM2: result.areaM2 ?? null,
            ceilingHeightM: result.manifest.ceilingHeightM ?? null,
            ...(result.manifest.missingCoverage ? { missingCoverage: result.manifest.missingCoverage } : {}),
            wallCount: result.wallCount ?? null,
            roomCount: result.manifest.roomCount ?? null,
            disclaimer: result.manifest.disclaimer ?? null,
            units: result.manifest.units ?? null,
            tool: result.manifest.tool,
            svgUrl: `/scans/${encodeURIComponent(`${base}.floor-plan.svg`)}`,
            // Only a DXF this run wrote: a worker that writes none leaves the manifest to say why.
            dxfUrl: result.manifest.dxfPath ? `/scans/${encodeURIComponent(result.manifest.dxfPath)}` : null,
            manifestUrl: `/scans/${encodeURIComponent(manifestName)}`,
          },
        })
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        // The fix rides with the reason, as every other skip's does (FN-136). The path of the interpreter or worker it
        // looked for is cut to its name where the job is written (commitWorldJob, FN-118).
        const skippedReason = result.manifest.skippedReason ?? 'unknown reason'
        currentJob.result = `Floor plan skipped: ${skippedReason}` +
          (result.manifest.remediation ? ` — ${result.manifest.remediation}` : '')
        currentJob.artifacts = [{
          type: 'floor-plan-skip',
          label: 'Floor plan skipped',
          url: `/scans/${encodeURIComponent(manifestName)}`,
          metadata: {
            sessionId: sessionId ?? null,
            skippedReason,
            remediation: result.manifest.remediation ?? null,
          },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? `floor-plan worker exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[floor-plan job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

async function _runSenseNovaVisionJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionPath, payload } = start
    const task = senseNovaTask(payload?.['task'])
    const query = asString(payload?.['query']) ?? undefined
    const outputDir = `${SCANS_DIR}/.sensenova/${safeSlug(jobId)}`
    const result = await runSenseNovaVision({ sessionDir: sessionPath, outputDir, task, query, signal })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = `SenseNova ${task} completed with ${result.files.length} artifact${result.files.length === 1 ? '' : 's'}.`
        currentJob.artifacts = [{
          type: 'sensenova-output',
          label: `${scan.name} SenseNova ${task}`,
          metadata: { task, files: result.evidence?.outputs.map(output => output.file), evidence: result.evidence },
        }]
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `SenseNova ${task} skipped: ${result.remediation ?? 'runtime unavailable'}`
        currentJob.artifacts = [{
          type: 'sensenova-skip',
          label: 'SenseNova runtime setup required',
          metadata: { task, remediation: result.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.error ?? 'SenseNova worker failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (error) {
    console.error('[sensenova] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

/**
 * Reconstruct a 4D person from a take.
 *
 * Unlike every other runner here, the work happens on another machine — see
 * `server/person4d/person_4d.ts` for why (43.3 GiB of CUDA against a 24 GiB
 * ROCm fleet). This function assembles the take, delegates, and ingests.
 *
 * Two behaviours worth knowing:
 *
 *  - **Progress is committed in throttled steps.** Each commit takes the
 *    per-slug world lock and rewrites the whole world JSON (ADR 0004), so a
 *    per-frame update on a 24-frame sequence would be 24 full rewrites under
 *    lock. 5% steps keep the editor's progress bar honest without that cost.
 *  - **A missing subsystem is a green job.** `skipped` maps to 'completed' with
 *    a remediation string, matching BRUSH_BIN and LINGBOT_MAP_* — the appliance
 *    must not break because no GPU host is attached.
 */
/**
 * Panoptic segmentation over a session's streamed keyframes.
 *
 * Shaped like _runSenseNovaVisionJob: an optional GPU tool whose absence is a
 * COMPLETED job carrying a remediation, not a failure — the appliance keeps
 * working and the UI can tell the operator what to install. The `thingCount` /
 * `stuffCount` split is surfaced in the artifact because they are handled
 * differently downstream (see server/panoptic/panoptic_segments.ts).
 */
async function _runPanopticScanJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath, payload } = start
    // No model from the payload: the worker downloads and loads whatever Hugging Face repo it is named, so the model is
    // the operator's (PANOPTIC_MODEL, else the default checkpoint), never a request's.
    const result = await runPanopticScan({
      sessionDir: sessionPath,
      signal,
      maxFrames: typeof payload?.['maxFrames'] === 'number' ? payload['maxFrames'] as number : undefined,
      sessionId: scan.sessionId ?? undefined,
      scanId: scan.scanId ?? undefined,
    })

    const chainedLiftJobId = await commitWorldJob(slug, jobId, (currentJob, current) => {
      let chained: string | null = null
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result =
          `Panoptic scan segmented ${result.framesSegmented ?? 0} frame(s): ` +
          `${result.thingCount ?? 0} object segment(s), ${result.stuffCount ?? 0} surface segment(s).`
        // The lift places the object segments in the room. It follows a scan that found any, as splat-finish follows
        // splat-train (F-28). A splat-align that succeeds later queues it again, against the aligned frame.
        if (panopticLiftFollowsScan(result)) {
          chained = createWorldJob(current, 'panoptic-lift', scan.scanId, { source: 'auto-chain', scanJobId: jobId, sessionId }).jobId
        }
        currentJob.artifacts = [{
          type: 'panoptic-output',
          label: `${scan.name} panoptic segments`,
          metadata: {
            model: result.model ?? null,
            framesSegmented: result.framesSegmented ?? 0,
            thingCount: result.thingCount ?? 0,
            stuffCount: result.stuffCount ?? 0,
            segmentsPath: result.segmentsPath ?? null,
          },
        }]
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        // The path of the interpreter or worker it looked for is cut to its name where the job is written
        // (commitWorldJob, FN-118). The manifest on disk keeps it whole.
        const reason = result.skippedReason || null
        currentJob.result = `Panoptic scan skipped: ${result.remediation ?? reason ?? 'runtime unavailable'}`
        currentJob.artifacts = [{
          type: 'panoptic-skip',
          label: 'Panoptic runtime setup required',
          metadata: { remediation: result.remediation ?? null, reason },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.error ?? 'panoptic worker failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
      return chained
    })
    if (chainedLiftJobId) await completeJobSoon(slug, chainedLiftJobId)
  } catch (error) {
    console.error('[panoptic] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

async function _runObjectMeshJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath, payload } = start
    if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb')) throw new Error('Invalid scan filename.')
    const folder = interactiveAssetFolderName(scan.filename)
    const result = await runObjectMesh({
      session: sessionPath, sessionId, scanId: scan.scanId, jobId, signal, payload: payload ?? {},
      tags: await exportTagsForScan(scan), assetDir: SCANS_DIR + '/' + folder, maxBytes: UPLOAD_MAX_SCAN_BYTES,
    })
    await commitWorldJob(slug, jobId, current => {
      current.progress = 1
      current.status = 'completed'
      current.updatedAt = new Date().toISOString()
      current.result = result.engine === 'observed'
        ? 'Visible surface in scan coordinates. Unseen areas remain open.'
        : 'Generated object for review. Scale and placement are unverified.'
      current.artifacts = [{ type: 'object-mesh-glb', label: 'Object mesh', metadata: result,
        url: `/scans/${encodeURIComponent(folder)}/${jobId}.glb` }]
    })
  } catch (err) {
    console.error('[object-mesh]', err)
    await failWorldJob(slug, jobId, err instanceof ObjectMeshError ? err.message : 'Cannot export this object. Check the server logs.')
  }
}

/** Keep the 2D evidence even when camera/depth registration prevents 3D placement. */
async function _runGroundedSam2Job(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    if (start.payload?.source === MASK_SAVE_SOURCE) {
      const record = JSON.parse(await fs.readFile(start.sessionPath + '/session.json', 'utf8'))
      const sidecar = await readScanSidecar(start.scan.filename)
      if (!automaticMasksEnabled() || record.maskAutoEligible !== true || record.followsGlbFilename || record.maskJobId !== jobId ||
          record.sessionId !== start.sessionId || record.glbFilename !== start.scan.filename ||
          !isOwnedBy(ownerFromRecord(sidecar), ownerFromRecord(record))) {
        throw new Error('Automatic masks no longer have the original saved scan and session.')
      }
    }
    const result = await runGroundedSam2(start.sessionPath, start.payload, signal, start.scan.scanId, WORLD_STRICT_AUTH)
    await commitWorldJob(slug, jobId, (job) => {
      job.progress = 1
      job.status = 'completed'
      job.updatedAt = new Date().toISOString()
      if (result.status === 'ok') {
        const engine = maskEngineName(result.engine)
        const wildlife = result.engine === 'megadetector-sam2'
        job.result = `${engine} found ${result.instances} instance masks in ${result.frames} frame(s). ${result.objects} candidate 3D tags.`
        job.result += ' ' + result.device + (result.medianFrameMs == null ? '.' : ' · ' + result.medianFrameMs + ' ms/frame median.')
        if (result.remoteFrames) job.result += ' Pool processed ' + result.remoteFrames + ' frames.'
        if (result.attention) {
          const { rare, weak, directions } = result.attention
          job.result += ' Priority views · ' + rare + ' uncommon, ' + weak + ' weak, ' + directions + ' directions.'
        }
        if (result.sampling === 'adaptive') job.result += ' Follow-up views selected from the first pass.'
        if (result.focused !== undefined) job.result += ` Focused passes added ${result.focused} masks.`
        if (result.suggestions) job.result += ` BioCLIP 2 suggested labels for ${result.suggestions} sightings.`
        if (result.speciesShortlists !== undefined) job.result += ` Unconfirmed species suggestions for ${result.speciesShortlists} masks.`
        if (result.nearFullFrame) job.result += ` Review ${result.nearFullFrame} covering at least 90% of a frame.`
        job.artifacts = [{
          type: 'grounded-sam2-output', label: 'Latest ' + engine + ' masks',
          url: `/sessions/${encodeURIComponent(start.sessionId)}/${wildlife ? WILDLIFE_MASKS : GROUNDED_MASKS}`, metadata: result,
        }]
      } else {
        const engine = maskEngineName(start.payload?.engine)
        job.result = engine + ' skipped: ' + result.remediation
        job.artifacts = [{ type: 'grounded-sam2-skip', label: engine + ' setup', metadata: result }]
      }
    })
  } catch (error) {
    console.error('[grounded-sam2] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

/**
 * Lift `panoptic-scan`'s 2D segments into world space.
 *
 * Reports `completed` for a skip, exactly as the scan stage does — a session
 * with no segments file has not failed, it has not been segmented yet, and the
 * remediation says which job to run first.
 *
 * The interesting case is a run that succeeds while placing nothing. That is
 * not a failure either: a gimbal dome rotates in place, so parallax is near
 * zero (measured 0.881 m max baseline across 17 cameras), and refusing to
 * invent depths is the designed behaviour. The result string therefore always
 * carries the undetermined count alongside the confident one — "44 seen, 0
 * placed" has to read as an honest outcome, not as silence.
 */
async function _runPanopticLiftJob(slug: string, jobId: string): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionPath, payload } = start

    const result = await runPanopticLift({
      sessionDir: sessionPath,
      scanGlbPath: `${SCANS_DIR}/${scan.filename}`,
      minSegmentPixels: typeof payload?.['minSegmentPixels'] === 'number'
        ? payload['minSegmentPixels'] as number
        : undefined,
      sessionId: scan.sessionId ?? undefined,
      scanId: scan.scanId ?? undefined,
    })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        const placed = result.confidentCount ?? 0
        const seen = result.segmentCount ?? 0
        currentJob.result = placed > 0
          ? `Placed ${placed} of ${seen} object segment(s) in the room` +
            `${result.medianConfidence != null ? ` (median confidence ${result.medianConfidence.toFixed(2)})` : ''}.` +
            `${(result.undeterminedCount ?? 0) > 0 ? ` ${result.undeterminedCount} could not be placed.` : ''}`
          // The stage already worked out WHICH of the several ways to place
          // nothing this run hit, and wrote it to `remediation` (only when
          // nothing was placed at all — see `liftRemediation`). Reaching past
          // that for a fixed sentence about turning on the spot was a wrong
          // diagnosis for every other cause, and one of those causes is now
          // fixable by the operator: a capture with a reconstructed camera
          // track that has never been measured against a real distance.
          : `Saw ${seen} object segment(s) but could not place any of them. ` +
            (result.remediation ??
              'Depth needs the camera to look at things from more than one spot — turning on the spot cannot ' +
                'supply it, so walk the room to give the scan a baseline.')
        currentJob.artifacts = [{
          type: 'panoptic-lift-output',
          label: `${scan.name} placed objects`,
          metadata: {
            segmentCount: seen,
            confidentCount: placed,
            lowConfidenceCount: result.lowConfidenceCount ?? 0,
            undeterminedCount: result.undeterminedCount ?? 0,
            medianConfidence: result.medianConfidence ?? null,
            pointCount: result.pointCount ?? 0,
            reasons: result.reasons ?? {},
            detectionsPath: result.detectionsPath ?? null,
          },
        }]
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Object placement skipped: ${result.remediation ?? result.skippedReason ?? 'inputs unavailable'}`
        currentJob.artifacts = [{
          type: 'panoptic-lift-skip',
          label: 'Object placement needs a panoptic scan first',
          metadata: { remediation: result.remediation ?? null, reason: result.skippedReason ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.error ?? 'panoptic lift failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (error) {
    console.error('[panoptic-lift] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

async function _runPerson4DJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimJobScan(slug, jobId)
    if (!start) return
    const { scan } = start

    const base = scan.filename.replace(/\.glb$/, '')
    const sequenceDir = `${SCANS_DIR}/${base}.4d`
    const manifestPath = `${SCANS_DIR}/${base}.4d-capture.manifest.json`

    // Assemble the take. A solo capture is a first-class input, not a
    // degenerate take — it is the ordinary single-phone case, and it is the one
    // the densify path exists for.
    const index = await loadSessionIndex(SESSIONS_DIR)
    const ownRecord = scan.sessionId ? index.bySessionId.get(scan.sessionId) : undefined
    const takeId = ownRecord ? asString(ownRecord['takeId']) : null
    const memberRecords = takeId
      ? sessionsForTake(index, takeId)
      : (ownRecord ? [ownRecord] : [])

    const callbackBase = person4dCallbackBase()
    // The member scans, for where each clip's camera sits in the Place.
    const memberWorld = await loadWorld(slug)
    const clips: Array<Person4DClip & Person4DClipExtras> = []
    let worstResidual: number | undefined
    for (const record of memberRecords) {
      const sessionId = asString(record['sessionId'])
      const clipFile = asString(record['clipFile'])
      if (!sessionId || !clipFile) continue
      const memberScan = memberWorld.scans.find((item) => item.sessionId === sessionId)
      clips.push({
        clientId: asString(record['clientId']),
        url: `${callbackBase}/sessions/${sessionId}/clip/${clipFile}`,
        mimeType: asString(record['clipMimeType']) ?? 'video/mp4',
        poseTrackUrl: record['poseTrackFile'] ? `${callbackBase}/sessions/${sessionId}/pose-track.json` : null,
        sync: record['sync'] ?? null,
        // The two fields the 4d-capture contract adds, set when known (server/scan_take_clips.ts).
        ...await person4dClipExtras(SESSIONS_DIR, sessionId, record, memberScan),
      })
      const sync = record['sync'] as { method?: unknown; residualMs?: unknown } | undefined
      if (sync?.method === 'measured' && typeof sync.residualMs === 'number') {
        worstResidual = worstResidual === undefined ? sync.residualMs : Math.max(worstResidual, sync.residualMs)
      }
    }

    // Throttle progress to ~5% steps — each commit rewrites the world JSON.
    let lastCommitted = 0
    const result = await runPerson4D({
      takeId: takeId ?? `take-solo-${scan.scanId}`,
      clips,
      sequenceDir,
      manifestPath,
      signal,
      syncResidualMs: worstResidual,
      provenance: { sessionId: scan.sessionId ?? undefined, scanId: scan.scanId },
      onProgress: (fraction) => {
        if (fraction - lastCommitted < 0.05) return
        lastCommitted = fraction
        void commitWorldJob(slug, jobId, (currentJob) => {
          currentJob.progress = Math.min(0.99, fraction)
          currentJob.updatedAt = new Date().toISOString()
        })
      },
    })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = jobResultFor(currentJob)
        currentJob.artifacts = jobArtifactsFor(currentJob, current)
        currentJob.artifacts ??= []
        currentJob.artifacts.push({
          type: 'splat4d-sequence',
          label: `${scan.name} 4D sequence`,
          url: `/scans/${encodeURIComponent(`${base}.4d-capture.manifest.json`)}`,
          metadata: {
            frameCount: result.manifest.frameCount ?? null,
            fps: result.manifest.fps ?? null,
            viewSource: result.manifest.viewSource ?? null,
            clipCount: result.manifest.clipCount,
          },
        })
        // Promote the scan's splat4d layer to a real sidecar layer.
        const targetScan = current.scans.find(s => s.scanId === scan.scanId)
        if (targetScan) {
          const existing = targetScan.layerIndex.find(l => l.type === 'splat4d')
          if (existing) {
            existing.source = 'sidecar'
            existing.count = result.manifest.frameCount ?? null
          } else {
            targetScan.layerIndex.push({
              id: `${scan.scanId}-splat4d`,
              type: 'splat4d',
              label: '4D person',
              visibleByDefault: false,
              encodedInGlb: false,
              count: result.manifest.frameCount ?? null,
              source: 'sidecar',
            })
          }
        }
      } else if (result.status === 'skipped') {
        // Green, with a hint. No GPU host attached is a configuration state,
        // not a failure of the scan.
        currentJob.status = 'completed'
        currentJob.result = `4D reconstruction skipped: ${result.manifest.skippedReason ?? 'unavailable'}${result.manifest.remediation ? ` — ${result.manifest.remediation}` : ''}`
        // A skip artifact, as every other runner leaves one (FN-136).
        currentJob.artifacts = [{
          type: 'splat4d-skip',
          label: '4D reconstruction setup required',
          metadata: { skippedReason: result.manifest.skippedReason ?? null, remediation: result.manifest.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? 'person-4d reconstruction failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (error) {
    console.error('[person-4d] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

/**
 * thing-interactive-asset — one keyframe of a scan in, an interactive 3D asset of a Thing out, made by PhysAg3D
 * (server/physag3d/physag3d.ts, docs/pipelines/physag3d.md).
 *
 * Only a request queues it (POST /worlds/:slug/jobs). Nothing here enqueues one on its own: a run can take hours,
 * holds the job slot all that time, and sends the image to the agent service the operator's PhysAg3D config names.
 * Like person-4d-reconstruct it delegates, so an unconfigured install is a green job with a hint.
 *
 * jobFailureReason has already checked the request's shape under the lock (interactiveAssetRequestProblem). Whether
 * the keyframe is still on disk is the driver's question. Nothing is recorded on the scan: an asset of one Thing says
 * nothing about the scan's geometry, so applyCompletedJobToWorld has no branch for it.
 */
async function _runThingInteractiveAssetJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await claimJobScan(slug, jobId)
    if (!claimed) return
    const { scan, payload } = claimed
    const sessionId = scan.sessionId
    const keyframe = asString(payload?.['keyframe'])
    if (!sessionId || !keyframe || !keyframeImagePath(SESSIONS_DIR, sessionId, keyframe)) {
      // Unreachable while jobFailureReason holds: it fails such a request before the claim hands it back.
      await failWorldJob(slug, jobId, "thing-interactive-asset needs payload.keyframe naming one of the scan's keyframes.")
      return
    }
    const folder = interactiveAssetFolderName(scan.filename)
    const result = await runPhysAg3D({
      keyframe: { sessionsDir: SESSIONS_DIR, sessionId, file: keyframe },
      assetDir: `${SCANS_DIR}/${folder}`,
      assetId: jobId,
      maxGlbBytes: UPLOAD_MAX_SCAN_BYTES,
      signal,
      // Three steps, so three commits; each one rewrites the world file under its lock (ADR 0004).
      onProgress: (fraction) => {
        commitWorldJob(slug, jobId, (currentJob) => {
          if (currentJob.status !== 'processing') return
          currentJob.progress = fraction
          currentJob.updatedAt = new Date().toISOString()
        }).catch((err) => console.warn('[physag3d] progress not saved:', err))
      },
    })

    const assetUrl = (name: string) => `/scans/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`
    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      const thingId = asString(payload?.['thingId'])
      const subject = (thingId ? current.things?.find(t => t.thingId === thingId)?.canonicalLabel : undefined) ?? scan.name
      const delivery = result.delivery
      const verdicts = delivery
        ? {
          title: delivery.title,
          deliveryStatus: delivery.status,
          motionKind: delivery.motionKind,
          interactionStatus: delivery.interactionStatus,
          physicsStatus: delivery.physicsStatus,
        }
        : {}
      // The keyframe is recorded only once PhysAg3D's run may have started its worker, which is when it left the box.
      const input = result.runAttempted ? jobArtifactsFor(currentJob, current) ?? [] : []
      const report = result.reportPath
        ? [{
          type: 'interactive-asset-report',
          label: `${subject} PhysAg3D delivery report`,
          url: assetUrl(`${jobId}.delivery.json`),
          metadata: { outcome: result.outcome ?? 'failed', limitations: delivery?.limitations ?? [] },
        }]
        : []
      if (result.status === 'ok' && delivery && result.outcome) {
        currentJob.status = 'completed'
        currentJob.result = deliveryResultText(delivery, result.outcome)
        currentJob.artifacts = [
          ...input,
          {
            type: 'interactive-asset-glb',
            label: `${subject} interactive asset`,
            url: assetUrl(`${jobId}.glb`),
            metadata: { outcome: result.outcome, bytes: result.glbBytes ?? null, thingId: thingId ?? null, ...verdicts },
          },
          ...report,
        ]
      } else if (result.status === 'skipped') {
        // Green, with a hint: no PhysAg3D on this server is a configuration state, not a failure of the request.
        currentJob.status = 'completed'
        currentJob.result = `Interactive asset skipped: ${result.skippedReason ?? 'PhysAg3D is not set up'}` +
          `${result.remediation ? ` — ${result.remediation}` : ''}`
        currentJob.artifacts = [{
          type: 'interactive-asset-skip',
          label: 'PhysAg3D setup required',
          metadata: { reason: result.skippedReason ?? null, remediation: result.remediation ?? null },
        }]
      } else {
        markJobFailed(currentJob, result.error ?? 'PhysAg3D run failed')
        if (input.length + report.length > 0) currentJob.artifacts = [...input, ...report]
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (error) {
    console.error('[physag3d] job failed:', error)
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

/**
 * Removes the PhysAg3D case folders that copied a frame of `sessionId` (server/physag3d/asset_files.ts), before the
 * session's frames go: every route and job that removes a session's frames passes it, so the copy never outlives the
 * frame. Throws, and the session is kept, while a thing-interactive-asset run is using the frames.
 */
async function removeSessionCaseCopiesHere(sessionId: string): Promise<number> {
  return await removeSessionCaseCopies(await caseFolderParents(SCANS_DIR, resolvePhysAg3DParams({}).runsDir), sessionId)
}

/**
 * What of a session lives outside its folder, removed before the session goes (the `removeCopies` hook every removal of
 * a session runs: DELETE /sessions/:id, a scan's deletion, clear-all and the retention purge). The PhysAg3D copies of
 * its frames first, which refuse while a run uses them; then every visual map built from its frames, which refuses while a
 * job works on one (ADR 0018 decision 10: a map is camera-derived, so it goes when its frames go,
 * server/vps/vps_map_deletion.ts); and then the summaries uploaded for it (server/scan_summaries.ts, F-08), so a session
 * that is kept keeps its summaries too.
 */
async function removeSessionDataElsewhere(sessionId: string): Promise<number> {
  await clearRgbdReference(sessionId)
  const copies = await removeSessionCaseCopiesHere(sessionId)
  const maps = await deleteVpsMapsOfSession(vpsMapDeletion, sessionId)
  return copies + maps + await removeSessionSummaries(SUMMARIES_DIR, sessionId)
}

async function verifyQuotedJob(slug:string, scan:ScanManifest, payload:WorldJob['payload']) {
  await verifyReconstructionInput(scan, payload, async () => {
    const world = await findWorld(slug)
    const current = world?.scans.find(row => row.scanId === scan.scanId)
    if (!world || !current || current.sessionId !== scan.sessionId || current.filename !== scan.filename) return null
    return reconstructionFingerprint(current, world)
  })
}

// Both the cancellation and the publication claim use the Place lock. Only
// one can win, even if the request arrives as the worker returns its bytes.
function publicationClaim(slug:string, jobId:string, payload:WorldJob['payload'], scan:ScanManifest) {
  if (!payload?.reconstructionFingerprint) return
  return async () => {
    await verifyQuotedJob(slug,scan,payload)
    const ok = await commitWorldJob(slug, jobId, job => {
      if (job.status !== 'processing' || !job.payload) return false
      job.payload.reconstructionPublishing = true
      return true
    })
    if (!ok) throw Error('Reconstruction stopped before publication.')
  }
}

async function _runRoomReconstructJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimJobScan(slug, jobId)
    if (!start) return
    await verifyQuotedJob(slug, start.scan, start.payload)
    const { scan } = start
    const filename = safeScanName(scan.filename)
    if (!filename || !filename.endsWith('.glb') || isDerivedScanFile(filename)) throw Error('Invalid scan filename.')
    const sessionDir = scan.sessionId ? await resolveSessionDirFor(scan.sessionId) : null
    const metadata = await readScanMeta(filename, await loadSessionIndex(SESSIONS_DIR))
    // Optional local-only estimate. Complete it before taking the irrevocable publication claim.
    // It never participates in measured geometry, tracking, dimensions, tags or acceptance.
    const requestedMap = start.payload?.mapAnything ?? mapEnabled()
    const tryMap = !!sessionDir && requestedMap === true && mapEnabled()
    const publishEstimate = tryMap && sessionDir
      ? await stageMapEstimate(sessionDir, signal).catch(() => { signal?.throwIfAborted(); return null })
      : null
    if (tryMap) await verifyQuotedJob(slug, scan, start.payload)
    const result = await reconstructRoom({ scansDir: SCANS_DIR, filename, sessionDir: sessionDir ?? undefined, metadata, signal,
      background: start.payload?.source === 'auto-build',
      beforePublish: publicationClaim(slug, jobId, start.payload, scan) })
    const capture = !!sessionDir && result.cameras > 0 && await hasCaptureMetadata(sessionDir)
    const estimate = capture && publishEstimate ? await publishEstimate().catch(() => null) : null
    await commitWorldJob(slug, jobId, (job) => {
      if (job.status !== 'processing' || signal?.aborted) return
      job.status = 'completed'
      job.progress = 1
      job.updatedAt = new Date().toISOString()
      job.result = roomBuiltNote(result)
      job.artifacts = [{
        type: 'room-model', label: result.depthFallback ? '3D room preview' : '3D room', url: `/scans/${encodeURIComponent(filename)}/room.glb`,
        metadata: { ...result, ...(requestedMap ? { mapAnything: estimate ? 'ready' : 'unavailable' } : {}) },
      }, ...roomArtifacts(filename, result.triangles > 0, capture, !!process.env.ROOM_BLENDER)]
      if (estimate && capture) {
        job.artifacts.push({ type: 'room-estimate', label: 'MapAnything · experimental points',
          url: '/scans/' + encodeURIComponent(filename) + '/estimate.glb', metadata: estimate })
        job.result += ' Separate experimental point cloud available. Use the room model for measurements.'
      } else if (requestedMap) job.result += ' Optional point estimate unavailable.'
    })
  } catch (error) {
    await failWorldJob(slug, jobId, errorMessage(error))
  }
}

/** `useOther`: puts back the build kept beside the one that is shown. It trains nothing, so it needs no photos and no trainer. */
const asksForOtherSplat = (payload: WorldJob['payload']): boolean => payload?.['useOther'] === true

async function _runSplatTrainJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const waiting = (await findWorld(slug))?.jobs.find((job) => job.jobId === jobId)
    const useOther = asksForOtherSplat(waiting?.payload)
    const start = useOther ? await claimJobScan(slug, jobId) : await claimSessionJob(slug, jobId)
    if (!start) return
    await verifyQuotedJob(slug, start.scan, start.payload)
    const { scan, payload } = start
    const { sessionId = scan.sessionId ?? '', sessionPath = '' } = start as { sessionId?: string; sessionPath?: string }
    const photoCheck = photoCheckOf(payload)

    const base = scan.filename.replace(/\.glb$/, '')
    if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb')) throw Error('Invalid scan filename.')
    const checkPhotos = useOther || photoCheck === false ? [] : await keptCheckPhotos(SCANS_DIR, base)
    type Trained = SplatTrainResult | Awaited<ReturnType<typeof runSpirulaTrain | typeof runSplatKitTrain>>
    const shown = useOther ? await shownAlready<SplatTrainResult['manifest']>(SCANS_DIR, base, payload?.['otherBuild']) : null
    if (shown) {
      await endSwap(SCANS_DIR, base)
      if (!await finishedSinceShown(SCANS_DIR, base)) await removeSplatDerivativesOfPreviousRun({ scansDir: SCANS_DIR, base, trainWroteCompressed: false })
    }
    const result: Trained & { keptPrevious?: boolean; otherKept?: boolean; outcome?: string } = shown ? { status: 'ok', manifest: shown, gaussianCount: shown.gaussianCount, log: '', exitCode: 0 } : await stagedTrain<Trained>(SCANS_DIR, base, signal, async (stem) => {
      if (useOther) {
        const manifest = await stageOther<SplatTrainResult['manifest']>(SCANS_DIR, base, stem, payload?.['otherBuild'])
        if (!manifest) throw Error('There is no other version of this splat to go back to.')
        return { status: 'ok', manifest, gaussianCount: manifest.gaussianCount, log: '', exitCode: 0 }
      }
      const outputPlyPath = `${stem}.splat.ply`
      const outputCompressedPlyPath = `${stem}.compressed.ply`
      const manifestPath = `${stem}.splat-train.manifest.json`
      // Both drivers take the same options and return the same shape — that is
      // the whole point of spirula_train.ts mirroring splat_train.ts's contract,
      // and it is what keeps the ~100 lines of world bookkeeping below
      // backend-agnostic.
      const trainOpts = {
        sessionDir: sessionPath,
        // The walk's positions corrected with COLMAP first, unless the request says (server/splat/auto_poses.ts): true for
        // an earlier pose-refine job's and no new one, false for the recorded ones.
        useRefinedPoses: typeof payload?.['useRefinedPoses'] === 'boolean' ? payload['useRefinedPoses'] : 'auto' as const,
        // Hold every 8th frame out and score the splat on them (docs/pipelines/splat-train.md — Held-out scores). Brush
        // does it for any walk long enough unless told not to; SplatKit only when asked, and Spirula not at all.
        evalHoldout: photoCheck === true,
        outputPlyPath,
        outputCompressedPlyPath,
        manifestPath,
        provenance: { sessionId, scanId: scan.scanId },
        signal,
      }
      return SPLAT_BACKEND === 'spirula'
        ? await runSpirulaTrain(trainOpts)
        : SPLAT_BACKEND === 'splatkit'
        ? await runSplatKitTrain(trainOpts)
        : await runSplatTrain({ ...trainOpts, evalHoldout: photoCheck, checkPhotos })
    }, publicationClaim(slug, jobId, payload, scan), async result => {
      // Do not discard our rollback links until derivative cleanup succeeds.
      if (result.status === 'ok') {
        await removeSplatDerivativesOfPreviousRun({ scansDir: SCANS_DIR, base, trainWroteCompressed: Boolean(result.compressedPlyPath) })
      }
    }, useOther)

    const chainedFinishJobId = await commitWorldJob(slug, jobId, (currentJob, current) => {
      let chained: string | null = null
      if (signal?.aborted || currentJob.status !== 'processing') return null
      currentJob.progress = 1
      if (result.status === 'ok' && result.keptPrevious) {
        // The scan shows what it showed: nothing on it changed, so nothing is finished or counted again.
        currentJob.status = 'completed'
        currentJob.result = `${result.outcome ?? 'Kept the photo-real 3D you had.'}${result.otherKept ? ' The new one is kept beside it.' : ''}`
        currentJob.artifacts = []
      } else if (result.status === 'ok') {
        currentJob.status = 'completed'
        const refined = result.manifest.refinedPoses
        const otherEpoch = result.manifest.otherEpochFrames ?? 0
        currentJob.result = splatTrainResult(result.manifest.tool) + (result.outcome ? ` ${result.outcome}` : '') + (otherEpoch > 0
          ? ` ${otherEpoch} frame(s) from another stretch of tracking were left out: their positions do not line up with the rest.`
          : '') + (!refined
          ? ''
          : refined.used
          ? ` Trained on refined poses for ${refined.frames} frame(s).`
          : payload?.['useRefinedPoses'] === true
          ? ` Refined poses were asked for and not used: ${refined.reason}.`
          : ` Trained on the recorded poses: ${(refined.reason ?? 'they could not be refined').replace(/\.$/, '')}.`) + holdoutNote(payload?.['evalHoldout'] === true, result.manifest)
        if (useOther) currentJob.result = 'The other version of the photo-real 3D is shown now.' + (result.otherKept ? ' The one it replaced is kept.' : '')
        currentJob.artifacts = jobArtifactsFor(currentJob, current)
        const plyName = `${base}.splat.ply`
        currentJob.artifacts ??= []
        currentJob.artifacts.push({
          type: 'splat-ply',
          label: `${scan.name} Gaussian splat`,
          url: `/scans/${encodeURIComponent(plyName)}`,
          metadata: {
            gaussianCount: result.gaussianCount ?? null,
            compressedUrl: result.compressedPlyPath
              ? `/scans/${encodeURIComponent(`${base}.compressed.ply`)}`
              : null,
            manifestUrl: `/scans/${encodeURIComponent(`${base}.splat-train.manifest.json`)}`,
          },
        })
        // Auto-chain Stage 4: enqueue splat-finish (sog + compressed.ply) for the
        // same scan, mirroring how /ingest-video auto-enqueues reconstruction.
        // Kill switch: SPLAT_FINISH_AUTO=0. The pump is kicked after the world
        // is saved and the lock released, below.
        if (SPLAT_FINISH_AUTO) {
          const finishJob = createWorldJob(current, 'splat-finish', scan.scanId, {
            source: 'auto-chain',
            trainJobId: jobId,
            sessionId,
          })
          chained = finishJob.jobId
        }
        // Promote the scan's reserved 'splat' layer from 'future' to a real
        // 'sidecar' layer carrying the trained gaussian count. Falls back to a
        // fresh entry if the default index somehow lacked one.
        const targetScan = current.scans.find(s => s.scanId === scan.scanId)
        if (targetScan) {
          const existing = targetScan.layerIndex.find(l => l.type === 'splat')
          // The row says what the editor does: a trained splat that loaded is drawn by default (LAYERS_HIDDEN_BY_DEFAULT).
          // A row written before that was the default says it again here, once a splat has filled it.
          if (existing) {
            existing.source = 'sidecar'
            existing.count = result.gaussianCount ?? existing.count ?? null
            existing.visibleByDefault = !LAYERS_HIDDEN_BY_DEFAULT.has('splat')
          } else {
            targetScan.layerIndex.push({
              id: 'layer-splat',
              type: 'splat',
              label: 'Gaussian splat',
              visibleByDefault: !LAYERS_HIDDEN_BY_DEFAULT.has('splat'),
              encodedInGlb: false,
              source: 'sidecar',
              count: result.gaussianCount ?? null,
            })
          }
        }
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Splat train skipped: ${result.manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'splat-skip',
          label: 'Splat training skipped',
          // A skipped retrain leaves the previous fit's manifest beside the scan (stagedTrain), so there is no file of this run's to link.
          ...(result.keptPrevious ? {} : { url: `/scans/${encodeURIComponent(`${base}.splat-train.manifest.json`)}` }),
          metadata: {
            sessionId,
            skippedReason: result.manifest.skippedReason ?? null,
            remediation: result.manifest.remediation ?? null,
          },
        }]
      } else {
        currentJob.status = 'failed'
        // Name the backend that actually ran, from the manifest's own `tool`
        // rather than a hardcoded "brush" — with two backends the exit code
        // alone no longer says which binary produced it.
        currentJob.error = result.manifest.error ?? `${result.manifest.tool} exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
      return chained
    })
    if (chainedFinishJobId) await completeJobSoon(slug, chainedFinishJobId)
  } catch (err) {
    console.error('[splat-train job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

async function _runSplatDetectJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await claimJobScan(slug, jobId)
    if (!claimed) return
    const { scan, payload } = claimed

    const base = scan.filename.replace(/\.glb$/, '')
    const splatPlyPath = `${SCANS_DIR}/${base}.splat.ply`
    const sessionId = scan.sessionId ?? undefined
    const sessionPath = sessionId ? sessionDir(sessionId) ?? undefined : undefined
    const outputInteractionsPath = `${SCANS_DIR}/${base}.interactions.json`
    const manifestPath = `${SCANS_DIR}/${base}.splat-detect.manifest.json`
    // Prompt: explicit job param wins; the driver defaults the env prompt otherwise.
    const prompt = typeof payload?.['prompt'] === 'string' && (payload['prompt'] as string).trim().length > 0
      ? (payload['prompt'] as string).trim()
      : undefined
    // Tuning knobs: forwarded from the job payload as strings; unset lets the
    // driver fall back to its env defaults / run_local.py's own defaults.
    const payloadStr = (key: string): string | undefined => {
      const v = payload?.[key]
      if (typeof v === 'number') return String(v)
      return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined
    }

    const result = await runSplatDetect({
      splatPlyPath,
      sessionDir: sessionPath,
      outputInteractionsPath,
      manifestPath,
      signal,
      prompt,
      quality: payloadStr('quality'),
      scoreThreshold: payloadStr('scoreThreshold'),
      minVotes: payloadStr('minVotes'),
      minPeakScore: payloadStr('minPeakScore'),
      provenance: { sessionId, scanId: scan.scanId },
    })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        currentJob.status = 'completed'
        currentJob.result = jobResultFor(currentJob)
        currentJob.artifacts = jobArtifactsFor(currentJob, current)
        const interactionsName = `${base}.interactions.json`
        currentJob.artifacts ??= []
        currentJob.artifacts.push({
          type: 'splat-detections',
          label: `${scan.name} splat detections`,
          url: `/scans/${encodeURIComponent(interactionsName)}`,
          metadata: {
            objectCount: result.objectCount ?? null,
            prompt: result.manifest.prompt,
            manifestUrl: `/scans/${encodeURIComponent(`${base}.splat-detect.manifest.json`)}`,
          },
        })
        // Promote a 'detections' layer carrying the detected object count.
        const targetScan = current.scans.find(s => s.scanId === scan.scanId)
        if (targetScan) {
          const existing = targetScan.layerIndex.find(l => l.type === 'detections')
          if (existing) {
            existing.source = 'sidecar'
            existing.count = result.objectCount ?? existing.count ?? null
          } else {
            targetScan.layerIndex.push({
              id: 'layer-splat-detections',
              type: 'detections',
              label: 'Splat detections',
              visibleByDefault: false,
              encodedInGlb: false,
              source: 'sidecar',
              count: result.objectCount ?? null,
            })
          }
          if (typeof result.objectCount === 'number') targetScan.detectionCount = result.objectCount
        }
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Splat detect skipped: ${result.manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'splat-detect-skip',
          label: 'Splat detection skipped',
          url: `/scans/${encodeURIComponent(`${base}.splat-detect.manifest.json`)}`,
          metadata: {
            sessionId: sessionId ?? null,
            skippedReason: result.manifest.skippedReason ?? null,
            remediation: result.manifest.remediation ?? null,
          },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? `splat-analyzer exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[splat-detect job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * memory-push — ship a finished scan to the user's Companion Memory appliance.
 *
 * A person asks for each delivery, or said yes once to all of a Place's (server/memory_keep.ts). Full exports and summaries have separate revision chains and job deduplication keys.
 */
async function _runMemoryPushJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await claimJobScan(slug, jobId)
    if (!claimed) return
    const mode = claimed.payload?.['memoryMode']
    const roomReplay = mode === 'room-visit'
    if (mode !== undefined && mode !== 'summary' && !roomReplay) throw new Error('Unsupported Memory sharing mode.')
    const summary = mode === 'summary'

    // No Companion Memory on this install is a configuration state, not a failure of the scan: a completed job with
    // the fix, as every other optional tool reports (FN-136; docs/targets/server.md).
    if (!memoryPushCfg.enabled) {
      await commitWorldJob(slug, jobId, (currentJob) => {
        currentJob.progress = 1
        currentJob.status = 'completed'
        currentJob.result = `Memory push skipped: ${MEMORY_PUSH_REMEDIATION}`
        currentJob.artifacts = [{
          type: 'memory-push-skip',
          label: 'Companion Memory setup required',
          metadata: { reason: 'Companion Memory is not connected', remediation: MEMORY_PUSH_REMEDIATION },
        }]
        currentJob.updatedAt = new Date().toISOString()
      })
      return
    }

    const world = await loadWorld(slug)
    const automatic = claimed.payload?.[KEEP_VERSION] !== undefined
    if (automatic && !keepHolds(world.memoryKeep, MEMORY_KEEP_RULE)) {
      await failWorldJob(slug, jobId, 'Not sent. Turn on Keep Companion Memory up to date again in Share, which says what goes.')
      return
    }
    // Read before the push reads the scan: what changes meanwhile is a later version, still to be sent.
    const kept = mode === undefined && world.memoryKeep?.to === MEMORY_KEEP_RULE.to ? await readKeptScans(world, [claimed.scan]) : null
    const version = kept && keepVersion(world, claimed.scan, kept.sidecar(claimed.scan), kept.made(claimed.scan), kept.room(claimed.scan))
    const snapshot = await memorySnapshot({
      scan: claimed.scan,
      jobId,
      summary, roomReplay,
      scansDir: SCANS_DIR,
      // A queued retry has no authority of its own. Recheck the original grant and scan owner before every request.
      readWorld: async () => {
        const current = await loadWorld(slug)
        if (automatic) {
          const keep = current.memoryKeep
          if (!keep || !keepHolds(keep, MEMORY_KEEP_RULE) || keep.at !== world.memoryKeep?.at ||
              keep.by?.sub !== world.memoryKeep?.by?.sub ||
              (SESSION_GUARD_ON && isAnotherAccounts(await scanOwnershipRecord(claimed.scan.filename), keep.by))) {
            throw new Error('Sending to Memory stopped because permission changed.')
          }
        }
        return current
      },
      readPlace: async (projectId) => (await loadProjects()).find(project => project.projectId === projectId) ?? null,
      sessionDir: resolveSessionDirFor,
      scanIsBeingDeleted,
      sessionIsBeingDeleted,
    })
    const { scan } = snapshot
    const owner = kept?.owner(scan)
    const ownerSub = ownerFromRecord(owner && owner !== 'unknown' ? owner : snapshot.capture)?.sub
    const deps = { ...snapshot, scansDir: SCANS_DIR, signal, automatic, ownerSub }
    const warning = ' Memory acknowledged the event, but Scan could not save the revision locally.'
    if (summary) {
      const result = await pushMemorySummary(memoryPushCfg, scan, deps)
      await commitWorldJob(slug, jobId, (currentJob) => {
        currentJob.progress = 1
        currentJob.status = 'completed'
        currentJob.result = (result.eventDuplicate ? 'Companion Memory already has this label summary.'
          : 'Label summary sent to Companion Memory without media or locations.') + (result.revisionSaved ? '' : warning)
        currentJob.artifacts = [{ type: 'memory-summary', label: 'Label summary', metadata: result }]
        currentJob.updatedAt = new Date().toISOString()
      })
      return
    }

    const approved = roomReplay ? await reviewedMemoryDelivery(slug, scan, claimed.payload) : null
    const pushed = await pushScanToMemory(memoryPushCfg, scan, approved ? {
      ...deps, replay: { visit: approved.visit, pairId: approved.pairId },
      assertCurrent: async () => {
        await approved.check()
        await snapshot.assertCurrent()
      },
    } : deps)
    await commitWorldJob(slug, jobId, (currentJob) => {
      currentJob.progress = 1
      currentJob.status = 'completed'
      // Whether the GLB went with the event: a push records the event even when the file was missing or refused (F-29).
      currentJob.result = pushed.leftOut.includes('splat')
        ? `Companion Memory has the scan without the ${pushed.leftOut.includes('glb') ? 'GLB and ' : ''}splat.`
        : !pushed.leftOut.length && pushed.eventDuplicate > 0
        ? 'Scan was already in Companion Memory — nothing to add.'
        : pushed.glbFileId
        ? jobResultFor(currentJob)
        : `Scan pushed to Companion Memory as a capture.scan event, without the GLB: ${withoutServerPaths(pushed.glbSkippedReason ?? 'it was not uploaded')}.`
      if (pushed.retryFiles && version) currentJob.result += ' Scan will retry temporary upload failures while automatic sharing is on.'
      if (!pushed.revisionSaved) currentJob.result += warning
      currentJob.artifacts = [{
        type: 'memory-event',
        label: `${memoryScanName(scan, snapshot.room, snapshot.nameAbout)} in Companion Memory`,
        metadata: {
          sourceSystem: memoryPushCfg.sourceSystem,
          sourceId: pushed.sourceId,
          ...(approved ? { roomVisitRevision: approved.visit.revision } : {}),
          revisionSaved: pushed.revisionSaved,
          promotionRequested: pushed.observationPromotion.ok,
          meshObjectCount: pushed.meshObjectCount,
          glbFileId: pushed.glbFileId,
          // Read by anyone who may list the world's jobs (the Share sheet's modelLeftOut): a read error can name a server path.
          glbSkippedReason: pushed.glbSkippedReason ? withoutServerPaths(pushed.glbSkippedReason) : null,
          ...(pushed.leftOut.length > 0 ? { leftOut: pushed.leftOut } : {}),
          ...(pushed.retryFiles ? { retryFiles: true } : {}),
          ...(version ? { [KEEP_VERSION]: version } : {}),
          detectionCount: pushed.detectionCount,
          extentCount: pushed.extentCount,
          ingested: pushed.eventIngested,
          duplicate: pushed.eventDuplicate,
        },
      }]
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[memory-push] job failed:', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * place-register — compare a scan's walls with the Place's other calibrated scans and
 * propose a move. The matching, the proposal and what it may and may not do live in
 * server/register/place_register.ts; this hands it this file's world and job plumbing.
 * The proposal is a job artifact. Nothing here moves a scan or sets its status.
 */
function _runPlaceRegisterJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  const python = process.env.SCAN_OPEN3D_PYTHON
  return runPlaceRegisterJob({
    refine: python ? surfaceRefiner(python, signal) : undefined,
    claim: claimJobScan,
    loadWorld,
    readScanGlbBytes: scanGlbBytesForExport,
    commit: commitWorldJob,
    fail: failWorldJob,
    sfm: placeRegisterSfmHost(),
  }, slug, jobId)
}

/**
 * scan-address: name a scan with its street address (server/gis/scan_address.ts says from what, in which order). This
 * hands it this file's world, sidecar and job plumbing.
 */
function _runScanAddressJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  return runScanAddressJob({
    claim: claimJobScan,
    loadWorld,
    placeAddress: async (projectId) => {
      const typed = (await loadProjects()).find((project) => project.projectId === projectId)?.address
      return typeof typed === 'string' && typed.trim() ? typed.trim() : null
    },
    lookupAllowed: async (filename) => (await readScanSidecar(filename))?.['geoAddressLookup'] === true,
    write: writeScanAddress,
    lookup: ADDRESS_LOOKUP,
    fetch: (input, init) => fetch(input, init),
    commit: commitWorldJob,
    fail: failWorldJob,
  }, slug, jobId, signal)
}

/**
 * Write a found address into the scan's sidecar and its row, under the world's lock so that no other write of the world
 * lands in between, and only when the sidecar still asks for one: the scan is not being deleted, has no address by now
 * and still says yes. The row is updated as well so the world reads the address at once; its next refresh reads the same
 * from the sidecar.
 */
async function writeScanAddress(slug: string, scan: ScanManifest, found: FoundAddress, source: AddressSource): Promise<AddressWrite> {
  const { value } = await updateWorld(slug, async (world): Promise<AddressWrite> => {
    const previous = await readScanSidecar(scan.filename)
    if (!previous || scanIsBeingDeleted(scan.filename)) return 'gone'
    if (asString(previous['geoAddress']) !== null) return 'named-already'
    if (previous['geoAddressLookup'] !== true) return 'not-asked'
    await writeJsonAtomic(scanMetaPath(scan.filename), {
      ...previous,
      geoAddress: found.address,
      geoDisplayAddress: found.displayAddress,
      geoAddressSource: source,
    })
    const row = world.scans.find((candidate) => candidate.scanId === scan.scanId)
    if (row) row.geoPose = { ...row.geoPose, address: found.address, displayAddress: found.displayAddress }
    return 'written'
  }, { create: false })
  return value
}

/**
 * align-scan — queue a place-register check for every scan of the Place that nothing has placed yet
 * (server/register/align_scan.ts says which, and why the rest are left out). It compares nothing itself, and nothing
 * here moves a scan or sets its status: each check proposes, and a person applies.
 */
function _runAlignScanJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  return runAlignScanJob({
    commit: commitWorldJob,
    fail: failWorldJob,
    create: createWorldJob,
    enqueue: completeJobSoon,
    stopIfOverdue: () => stopIfOverdue(signal),
  }, slug, jobId)
}

/**
 * What the photo method of place-register (server/register/place_register_sfm.ts) needs from this server. Off unless PLACE_REGISTER_SFM=1.
 * Its working files go in a folder of the Place's own data directory and its reference model in the earlier scan's session folder, so
 * both are removed wherever the frames are.
 */
function placeRegisterSfmHost(): PlaceRegisterSfmHost {
  return {
    enabled: sfmEnabled((name) => process.env[name]),
    sessionsDir: SESSIONS_DIR,
    workRoot: (projectId) => {
      const dir = projectMediaDirPath(PROJECT_MEDIA_DIR, projectId)
      return dir ? `${dir}/${WORK_ROOT_DIR}` : null
    },
    readScanMeta: async (filename) => readScanMeta(filename, await loadSessionIndex(SESSIONS_DIR)),
    placeFrameId: async (projectId) => {
      const frame = (await loadProjects()).find((project) => project.projectId === projectId)?.spatialFrame
      return frame && 'frameId' in frame && typeof frame.frameId === 'string' ? frame.frameId : null
    },
  }
}

/**
 * depth-reconstruct: the session's measured depth maps fused into the scan's lidar layer, `<base>.lidar.glb`, and its
 * record in `<base>.layers.json` (server/layers/lidar_layer.ts). Re-runnable: a run replaces the layer and its record.
 * Queued from the editor's job menu, and by a finalize whose session has depth (queueLidarLayerOnFinalize).
 */
async function _runDepthReconstructJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const start = await claimSessionJob(slug, jobId)
    if (!start) return
    const { scan, sessionId, sessionPath } = start
    const base = scan.filename.replace(/\.glb$/, '')
    const result = await runLidarLayer({
      sessionDir: sessionPath,
      scansDir: SCANS_DIR,
      scanFile: scan.filename,
      provenance: { sessionId, scanId: scan.scanId },
      signal,
    })
    const manifestUrl = `/scans/${encodeURIComponent(`${base}${DEPTH_RECONSTRUCT_MANIFEST_SUFFIX}`)}`
    await commitWorldJob(slug, jobId, (currentJob) => {
      currentJob.progress = 1
      if (result.status === 'ok' && result.layerFile && result.record) {
        const frames = result.manifest.keyframes
        const left = frames ? frames.withDepth - frames.used : 0
        currentJob.status = 'completed'
        currentJob.result = `Fused ${frames?.used ?? 0} depth map(s) into ${result.record.count} LiDAR point(s), ` +
          `${result.manifest.colouredPoints ?? 0} coloured from the keyframes.` +
          (left > 0 ? ` ${left} depth map(s) were left out; the manifest says why.` : '')
        currentJob.artifacts = [{
          type: 'lidar-points',
          label: `${scan.name} LiDAR points`,
          url: `/scans/${encodeURIComponent(result.layerFile)}`,
          metadata: {
            points: result.record.count,
            layersUrl: `/scans/${encodeURIComponent(scan.filename)}/layers`,
            manifestUrl,
          },
        }]
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Depth reconstruct skipped: ${result.manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'depth-reconstruct-skip',
          label: 'Depth reconstruct skipped',
          url: manifestUrl,
          metadata: { skippedReason: result.manifest.skippedReason ?? null, remediation: result.manifest.remediation ?? null },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? 'depth-reconstruct failed'
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[depth-reconstruct job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

async function _runSplatFinishJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await claimJobScan(slug, jobId)
    if (!claimed) return
    const { scan } = claimed

    const base = scan.filename.replace(/\.glb$/, '')
    const splatPlyPath = `${SCANS_DIR}/${base}.splat.ply`
    const outputSogPath = `${SCANS_DIR}/${base}.sog`
    const outputCompressedPlyPath = `${SCANS_DIR}/${base}.compressed.ply`
    const manifestPath = `${SCANS_DIR}/${base}.splat-finish.manifest.json`
    // The splat layer goes where the editor would draw the splat: the trainer's frame, a splat-align fit, the scan's
    // calibration (server/layers/splat_layer.ts). A later splat-align moves it again (_runSplatAlignJob).
    const { placement, trainTool } = await splatPlacementForScan(SCANS_DIR, scan.filename, scanMetaPath(scan.filename))
    const result = await runSplatFinish({
      splatPlyPath,
      outputSogPath,
      outputCompressedPlyPath,
      manifestPath,
      signal,
      provenance: { sessionId: scan.sessionId ?? undefined, scanId: scan.scanId },
      clean: SPLAT_FINISH_CLEAN,
      splatLayer: { scanFile: scan.filename, scansDir: SCANS_DIR, placement, source: { trainer: trainTool } },
    })

    await commitWorldJob(slug, jobId, (currentJob, current) => {
      currentJob.progress = 1
      if (result.status === 'ok') {
        // A .sog left out on purpose (too large for the CPU) is named, and the job links the file there is.
        const sog = result.manifest.legs?.sog
        const noSog = sog?.status === 'skipped' ? sog.reason : undefined
        currentJob.status = 'completed'
        currentJob.result = (noSog
          ? `Splat finished with splat-transform. The .compressed.ply is ready for delivery; no .sog was written: ${noSog}`
          : jobResultFor(currentJob)) + cleanNote(result.manifest.clean, Boolean(result.manifest.splatGlbPath))
        currentJob.artifacts = jobArtifactsFor(currentJob, current)
        currentJob.artifacts ??= []
        currentJob.artifacts.push({
          type: noSog ? 'splat-compressed' : 'splat-sog',
          label: noSog ? `${scan.name} compressed splat (.compressed.ply)` : `${scan.name} web-optimized splat (.sog)`,
          url: `/scans/${encodeURIComponent(`${base}.${noSog ? 'compressed.ply' : 'sog'}`)}`,
          metadata: {
            inputBytes: result.sizes?.inputBytes ?? null,
            sogBytes: result.sizes?.sogBytes ?? null,
            compressedBytes: result.sizes?.compressedBytes ?? null,
            compressedPlyUrl: `/scans/${encodeURIComponent(`${base}.compressed.ply`)}`,
            manifestUrl: `/scans/${encodeURIComponent(`${base}.splat-finish.manifest.json`)}`,
          },
        })
        // The splat layer is the third output, and one that could not be made does not fail the other two.
        if (result.manifest.splatGlbPath) {
          currentJob.artifacts.push({
            type: 'gaussian-splat',
            label: `${scan.name} splat layer (.glb)`,
            url: `/scans/${encodeURIComponent(result.manifest.splatGlbPath)}`,
            metadata: {
              placement: result.manifest.splatGlbPlacement ?? null,
              bytes: result.sizes?.splatGlbBytes ?? null,
              layersUrl: `/scans/${encodeURIComponent(scan.filename)}/layers`,
            },
          })
        } else if (result.manifest.splatGlbError) {
          currentJob.result = `${currentJob.result} The splat layer was not written: see the manifest.`
        }
        applyCompletedJobToWorld(currentJob, current)
      } else if (result.status === 'skipped') {
        currentJob.status = 'completed'
        currentJob.result = `Splat finish skipped: ${result.manifest.skippedReason ?? 'unknown reason'}`
        currentJob.artifacts = [{
          type: 'splat-finish-skip',
          label: 'Splat finish skipped',
          url: `/scans/${encodeURIComponent(`${base}.splat-finish.manifest.json`)}`,
          metadata: {
            skippedReason: result.manifest.skippedReason ?? null,
            remediation: result.manifest.remediation ?? null,
          },
        }]
      } else {
        currentJob.status = 'failed'
        currentJob.error = result.manifest.error ?? `splat-transform exit ${result.exitCode}`
        currentJob.result = currentJob.error
      }
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[splat-finish job error]', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * Runs `pipeline.ts`'s `optimizeScan()` on a stored .glb and writes the same
 * three artifact files `jobs.ts`'s `JobQueue._runOptimize()` always has:
 *   <base>.opt.glb            quantized (+Draco) full-quality scan
 *   <base>.lodN.glb           voxel-downsampled point-cloud previews
 *   <base>.manifest.json      artifact index + stats + per-stage log
 * Ported near-verbatim from `_runOptimize()` (jobs.ts) — same filenames, same
 * manifest shape, same content — only the caller changed (ADR 0003
 * "optimize-scan", ticket 01-merge-jobs/0003). Unlike every other `_run*Job`,
 * this type has no associated scan: `optimize-scan` `WorldJob`s carry their
 * target in `payload.filename` (mirroring `Job.target`), not `scanId` — see
 * `enqueueOptimizeScanJob` — so this function doesn't use `scanForJob`/
 * `jobFailureReason`, which are keyed on `job.scanId`.
 */
async function _runOptimizeScanJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    // Read-only: this job's target. `failWorldJob` no-ops if the job is gone.
    const world = await loadWorld(slug)
    const filename = objectKey(world.jobs.find(j => j.jobId === jobId)?.payload?.['filename'])
    if (!filename) {
      await failWorldJob(slug, jobId, 'optimize-scan requires payload.filename.')
      return
    }

    // ── Ported near-verbatim from jobs.ts's JobQueue._runOptimize() ──────────
    const sourcePath = `${SCANS_DIR}/${filename}`
    const sourceGeneration = await exportFileStamp(sourcePath)
    if (!sourceGeneration) throw new Error('The scan is no longer available.')
    const glb = await readBytes(sourcePath)
    console.log(`[world-jobs] optimizing ${filename} (${(glb.byteLength / 1024).toFixed(0)} KB)`)

    // Stamp the one provenance field the client cannot know. Derived from the
    // filename rather than looked up in world.scans: since 07-scan-identity/0001
    // `scanManifestFromStored` sets `scanId = scanIdFor(filename)`, so the two
    // are identical by construction — and deriving also works in the window
    // between an upload and `refreshWorldScans` adding the entry, where a
    // lookup would find nothing and silently stamp nothing.
    // On a worker thread (server/glb_worker.ts): the parse of a large JSON chunk and the transforms after it would hold
    // this thread for seconds. The worker takes `glb`, which is empty afterwards. The pump's signal ends the worker, and
    // nothing it made is written then.
    const sourceBytes = glb.byteLength
    let result: PipelineResult
    try {
      result = await optimizeScanOnWorker(glb, { provenance: { scanId: scanIdFor(filename) } }, signal)
    } finally {
      stopIfOverdue(signal)
    }
    if (result.skipped) {
      // A file the optimizer must not touch (a Gaussian splat and nothing else): it stays as it was uploaded, and nothing is written
      // beside it, not even a copy of it under the optimized name. The job says so, as every runner that does nothing does.
      console.log(`[world-jobs] ${filename}: optimize skipped, ${result.skipped}`)
      await commitWorldJob(slug, jobId, (currentJob) => {
        currentJob.status = 'completed'
        currentJob.result = `Optimize skipped: ${result.skipped}`
        currentJob.artifacts = [{
          type: 'optimize-scan-skip',
          label: `${filename} was left as uploaded`,
          metadata: { skippedReason: result.skipped, stages: result.stages },
        }]
        currentJob.progress = 1
        currentJob.updatedAt = new Date().toISOString()
      })
      return
    }
    const base = filename.replace(/\.glb$/, '')

    const optimizedName = `${base}.opt.glb`
    await fs.writeFile(`${SCANS_DIR}/${optimizedName}`, result.optimized.bytes)

    // pipeline returns coarsest-first; name finest as lod1, coarser as lod2…
    const lodEntries: OptimizeScanManifest['artifacts']['lods'] = []
    const finestFirst = [...result.lods].sort((a, b) => (a.voxelM ?? 0) - (b.voxelM ?? 0))
    for (let i = 0; i < finestFirst.length; i++) {
      const lod = finestFirst[i]
      const lodFilename = `${base}.lod${i + 1}.glb`
      await fs.writeFile(`${SCANS_DIR}/${lodFilename}`, lod.bytes)
      lodEntries.push({
        filename: lodFilename,
        bytes: lod.bytes.byteLength,
        points: lod.points ?? 0,
        voxelM: lod.voxelM ?? 0,
      })
    }
    lodEntries.sort((a, b) => b.voxelM - a.voxelM) // coarsest first for the manifest

    const manifest: OptimizeScanManifest = {
      source: filename,
      sourceGeneration,
      createdAt: new Date().toISOString(),
      stats: result.stats as unknown as Record<string, number>,
      stages: result.stages,
      artifacts: {
        optimized: {
          filename: optimizedName,
          bytes: result.optimized.bytes.byteLength,
          draco: result.optimized.draco,
          quantized: result.optimized.quantized,
        },
        lods: lodEntries,
      },
    }
    await fs.writeFile(`${SCANS_DIR}/${base}.manifest.json`, JSON.stringify(manifest, null, 2))

    const ratio = result.optimized.bytes.byteLength / sourceBytes
    const note = `${(sourceBytes / 1024).toFixed(0)} KB → ${(result.optimized.bytes.byteLength / 1024).toFixed(0)} KB (${Math.round(ratio * 100)}%)` +
      (lodEntries.length ? ` + ${lodEntries.length} LODs` : '')
    console.log(`[world-jobs] ${filename}: ${note}`)
    // ── End ported section ────────────────────────────────────────────────

    await commitWorldJob(slug, jobId, (currentJob) => {
      currentJob.status = 'completed'
      currentJob.result = note // Job.note → WorldJob.result, per ADR 0003's field mapping
      currentJob.artifacts = [
        {
          type: 'optimized-glb',
          label: `${filename} optimized (.opt.glb)`,
          url: `/scans/${encodeURIComponent(optimizedName)}`,
          metadata: {
            bytes: result.optimized.bytes.byteLength,
            draco: result.optimized.draco,
            quantized: result.optimized.quantized,
          },
        },
        ...lodEntries.map(lod => ({
          type: 'optimized-lod',
          label: `${filename} LOD (${lod.filename})`,
          url: `/scans/${encodeURIComponent(lod.filename)}`,
          metadata: { bytes: lod.bytes, points: lod.points, voxelM: lod.voxelM },
        })),
        {
          type: 'optimize-manifest',
          label: `${filename} optimization manifest`,
          url: `/scans/${encodeURIComponent(`${base}.manifest.json`)}`,
        },
      ]
      currentJob.progress = 1
      currentJob.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    console.error('[optimize-scan] job failed:', err)
    await failWorldJob(slug, jobId, errorMessage(err))
  }
}

/**
 * The opening move every scan-backed `_run*Job` makes, as one mutation:
 * find the job, and either hand back its scan or mark it failed in place.
 * Returns `null` when the job is gone (nothing to broadcast), `ok: false`
 * when it was just failed (caller broadcasts and returns). Must be called
 * from inside an `updateWorld` mutator — it mutates `world`.
 */
function claimScanJob(
  world: WorldProject,
  jobId: string,
  preflight: JobPreflight = {},
): { ok: true; job: WorldJob; scan: ScanManifest } | { ok: false; job: WorldJob } | null {
  const job = world.jobs.find(j => j.jobId === jobId)
  if (!job) return null
  const failure = jobFailureReason(job, world, preflight)
  if (failure) return { ok: false, job: markJobFailed(job, failure) }
  // jobFailureReason already rejected every type that needs a scan (WORLD_JOB_RULES) without one. A runner that claims
  // a type the table says needs none would get no scan: fail it here, by name, rather than with a TypeError later.
  const scan = scanForJob(job, world)
  if (!scan) return { ok: false, job: markJobFailed(job, `${job.type} requires a selected scan.`) }
  return { ok: true, job, scan }
}

/**
 * Locked start step for the scan-backed runners that don't need a session
 * directory (splat-detect, splat-finish, memory-push): claim the job and hand
 * back its scan (plus its payload, which splat-detect reads its tuning knobs
 * from), or mark it failed and broadcast. `null` means "stop here".
 */
async function claimJobScan(
  slug: string,
  jobId: string,
): Promise<{ scan: ScanManifest; payload: WorldJob['payload'] } | null> {
  const preflight = await keyframePreflight(slug, jobId)
  const { world, value: claimed } = await updateWorld(slug, (world) => claimScanJob(world, jobId, preflight))
  if (!claimed) return null
  if (!claimed.ok) {
    broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: world.worldId, job: claimed.job }, scopeOfWorld(world))
    return null
  }
  return { scan: claimed.scan, payload: claimed.job.payload }
}

/**
 * Locked start step for the session-backed runners (lingbot-map-reconstruct,
 * splat-train): the above plus resolving the scan's keyframe session
 * directory, which is its own failure the two shared verbatim.
 */
async function claimSessionJob(
  slug: string,
  jobId: string,
): Promise<{ scan: ScanManifest; sessionId: string; sessionPath: string; payload: WorldJob['payload'] } | null> {
  const preflight = await keyframePreflight(slug, jobId)
  const { world, value: start } = await updateWorld(slug, (world) => {
    const claimed = claimScanJob(world, jobId, preflight)
    if (!claimed?.ok) return claimed
    if (!worldJobPump.matchesClaim(slug, jobId, claimed.job.type, claimed.scan)) {
      return { ok: false as const, job: markJobFailed(claimed.job, CHANGED_WORKER_SCAN_NOTE) }
    }
    // Reached only when preflight already proved the directory exists, so this
    // is the shape resolver: it builds the path rather than re-proving it.
    const sessionPath = claimed.scan.sessionId ? sessionDir(claimed.scan.sessionId) : null
    if (!sessionPath) {
      return {
        ok: false as const,
        job: markJobFailed(claimed.job, `Invalid session id: ${claimed.scan.sessionId}`),
      }
    }
    return { ok: true as const, job: claimed.job, scan: claimed.scan, sessionPath }
  })
  if (!start) return null
  if (!start.ok) {
    broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: world.worldId, job: start.job }, scopeOfWorld(world))
    return null
  }
  return { scan: start.scan, sessionId: start.scan.sessionId!, sessionPath: start.sessionPath, payload: start.job.payload }
}

/**
 * How every `_run*Job` records a job transition: re-find the job in a fresh,
 * locked snapshot (the one the runner loaded before the worker ran is stale
 * by now), apply `mutate`, persist, then broadcast. Returns false when the
 * job has vanished — nothing was written or broadcast.
 *
 * Broadcasting after the lock is released, never inside `mutate`, keeps the
 * save-before-broadcast ordering every transition in this file follows.
 *
 * Returns whatever `mutate` returned (`null` if the job was gone), which is
 * how a runner gets a follow-on job id back out of the critical section
 * without capturing a `let` across it.
 */
async function commitWorldJob<T>(
  slug: string,
  jobId: string,
  mutate: (job: WorldJob, world: WorldProject) => T,
): Promise<T | null> {
  const { world, value } = await updateWorld(slug, (world) => {
    const job = world.jobs.find(j => j.jobId === jobId)
    if (!job) return null
    const out = mutate(job, world)
    // A skip is a completed job that did nothing: say so in the job, whichever runner wrote it.
    stampJobOutcome(job)
    // A job's words are served to anyone who can read the world, so a server path in them is cut to its file name
    // (FN-118): a failure's, and a skip's, which names where the runner looked for its tool. The runner's manifest on
    // disk and the server log keep the whole message.
    Object.assign(job, jobWithoutServerPaths(job))
    return { job, out }
  })
  if (!value) return null
  broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: world.worldId, job: value.job }, scopeOfWorld(world))
  // No-op for every type but optimize-scan (ticket 0004's paired events).
  broadcastLegacyJobUpdate(value.job)
  return value.out
}

/**
 * Terminal failure path shared by every `_run*Job`'s catch block. Swallows
 * its own errors — it is already the error path, and the original failure has
 * been logged by the caller.
 */
async function failWorldJob(slug: string, jobId: string, reason: string): Promise<void> {
  try {
    await commitWorldJob(slug, jobId, (job) => {
      if (job.status !== 'failed' || job.error !== 'Cancelled by the reconstruction client.') markJobFailed(job, reason)
    })
  } catch (err) {
    // Not thrown: this is the error path, and the original failure has been logged by the caller. The job stays
    // `processing` in the file, so say so: failLostWorldJobs writes it once the dispatch has ended, and again later.
    console.error(`[world-jobs] could not record that ${jobId} failed (${errorMessage(err)}); it is marked once its dispatch has ended`)
  }
}

/** What a job says when the server lost track of it: its runner ended, or never started, and no write recorded how. */
const LOST_JOB_NOTE = 'The server could not record how this job ended, so it is shown as failed. Queue it again.'

/** When a failure that could not be written is tried again. A disk that was full or read-only may be fine by then. */
const LOST_JOB_RETRY_MS: readonly number[] = [2_000, 15_000, 60_000]

/** Worlds with a retry waiting, so a long outage queues one chain of attempts, not one per dispatch that ended in it. */
const lostJobRetries = new Set<string>()

/**
 * Fails every job of the world that nothing will run (`lostWorldJobs`), with a reason a person can act on, and says so.
 * Called when a dispatch has ended (the pump's `afterDispatch`): a runner whose last write threw leaves its job
 * `processing`, or a claim that could not be written leaves it `queued`, and either would stand in the way of the next
 * request for the same work and of "delete all scans" until the server restarted. Reads first, so the usual dispatch,
 * which left nothing behind, writes nothing. When the write fails (the disk that stopped the runner may still be full) it
 * is tried again after a delay, up to `LOST_JOB_RETRY_MS`; until then dedupe and deletions already look past the job.
 */
async function failLostWorldJobs(slug: string, endedJobId?: string, attempt = 0): Promise<void> {
  try {
    const world = await findWorld(slug)
    if (!world || lostWorldJobs(world.jobs, worldJobPump, Date.now(), endedJobId).length === 0) return
    const { world: saved, value: failed } = await updateWorld(slug, (current) => {
      const lost = lostWorldJobs(current.jobs, worldJobPump, Date.now(), endedJobId)
      for (const job of lost) markJobFailed(job, LOST_JOB_NOTE)
      return lost
    }, { create: false })
    for (const job of failed) {
      broadcast({ type: EVENT.WORLD_JOB_UPDATE, worldId: saved.worldId, job }, scopeOfWorld(saved))
      broadcastLegacyJobUpdate(job)
    }
    if (failed.length > 0) {
      console.warn(`[world-jobs] ${failed.length} job${failed.length === 1 ? '' : 's'} in ${slug} had nothing left to run it and ${failed.length === 1 ? 'was' : 'were'} marked failed`)
    }
  } catch (err) {
    console.error(`[world-jobs] could not mark the lost jobs of ${slug} as failed:`, err)
    const delay = LOST_JOB_RETRY_MS[attempt]
    if (delay === undefined || lostJobRetries.has(slug)) return
    lostJobRetries.add(slug)
    setTimeout(() => {
      lostJobRetries.delete(slug)
      void failLostWorldJobs(slug, endedJobId, attempt + 1)
    }, delay).unref()
  }
}

/**
 * The pump's deadline callback. A job that is still running one grace period past its time limit is
 * failed here, unless it is already settled. Its own runner may still be winding down, so the failure
 * is recorded only for an active job, and a later write from the runner overrides it.
 */
async function failOverdueWorldJob(slug: string, jobId: string): Promise<void> {
  await commitWorldJob(slug, jobId, (job) => {
    if (job.status === 'queued' || job.status === 'processing') {
      markJobFailed(job, OVERDUE_NOTE)
    }
  })
}

/**
 * The message `failWorldJob` records for a thrown error. A job's error is served to anyone who can read the world, so
 * a file error's path is cut to its file name (FN-118); the caller has already logged the error whole.
 */
function errorMessage(err: unknown): string {
  return withoutServerPaths(err instanceof Error ? err.message : String(err))
}

function scanForJob(job: Pick<WorldJob, 'scanId'>, world: WorldProject): ScanManifest | null {
  if (!job.scanId) return null
  return world.scans.find(scan => scan.scanId === job.scanId || scan.filename === job.scanId) ?? null
}

/** The job types that cannot run without RGB keyframe observations. */
const KEYFRAME_JOB_TYPES = ['depth-reconstruct', 'lingbot-map-reconstruct', 'colmap-poses', 'pose-refine', 'splat-train', 'splat-align']
const readsKeyframes = (job: Pick<WorldJob, 'type' | 'payload'>): boolean =>
  KEYFRAME_JOB_TYPES.includes(job.type) && !(job.type === 'splat-train' && asksForOtherSplat(job.payload))

/**
 * Filesystem facts `jobFailureReason` needs but must not look up itself.
 *
 * It runs inside `updateWorld` mutators, and ADR 0004 keeps I/O out of that
 * critical section — so existence is resolved by `keyframePreflight()` before
 * the lock is taken and passed in. Absent means "not resolved", which falls
 * back to the shape-only check rather than inventing a verdict.
 */
interface JobPreflight {
  /** Whether the scan's keyframe session directory is present on disk. */
  keyframeDirExists?: boolean
  /**
   * Why a station-dome capture must not be reconstructed, or absent when there
   * is no reason (including "this is not a station-dome session at all").
   */
  stationCaptureBlock?: string
}

/**
 * Resolve the filesystem half of a job's preflight, outside the world lock.
 *
 * Reads one locked snapshot, then stats — so the answer is a snapshot older
 * than the write that consumes it. That staleness is benign: it can only make
 * preflight miss a directory that vanished in the last instant, and the runner
 * still fails on it. What it buys is the failure landing at preflight, with
 * the actionable message, for the case that actually happens — an id that was
 * never a server session at all.
 */
async function keyframePreflight(slug: string, jobId: string): Promise<JobPreflight> {
  try {
    const world = await loadWorld(slug)
    const job = world.jobs.find(j => j.jobId === jobId)
    if (!job || !(readsKeyframes(job) || job.type === 'grounded-sam2' || job.type === 'object-mesh')) return {}
    const scan = scanForJob(job, world)
    if (!scan?.sessionId) return {}
    const sessionPath = await resolveSessionDirFor(scan.sessionId)
    if (!sessionPath) return { keyframeDirExists: false }
    // Neither job requires a station solve. Object export verifies registered depth against the selected mask.
    if (job.type === 'grounded-sam2' || job.type === 'object-mesh') return { keyframeDirExists: true }
    // Same gate POST /sessions/:id/station-capture applies, applied again here
    // because a job can be re-queued by hand long after that route ran — and a
    // degenerate capture that reaches COLMAP fails twenty confusing minutes
    // later instead of now. A no-op for every other kind of session.
    const stationCaptureBlock = await stationCaptureBlockReason(sessionPath)
    return { keyframeDirExists: true, ...(stationCaptureBlock ? { stationCaptureBlock } : {}) }
  } catch {
    // A preflight hint is never worth failing a dispatch over.
    return {}
  }
}

function jobFailureReason(job: WorldJob, world: WorldProject, preflight: JobPreflight = {}): string | null {
  const scan = scanForJob(job, world)
  // Every type that reads a scan, by the rules table (server/world/job_request.ts): sensenova-vision, panoptic-scan
  // and panoptic-lift were missing from the list this replaced, and failed with a TypeError instead (F-24).
  if (jobNeedsScan(job.type) && !scan) {
    return `${job.type} requires a selected scan.`
  }
  // The request's shape only: which keyframe and which Thing. Not in KEYFRAME_JOB_TYPES, whose station-capture block
  // is about reconstructing a sweep and says nothing about one photograph of one Thing.
  if (job.type === 'thing-interactive-asset' && scan) {
    const problem = interactiveAssetRequestProblem(job.payload, scan.sessionId, new Set((world.things ?? []).map(t => t.thingId)))
    if (problem) return problem
  }
  // A sessionId that names no directory is not a session. Until this checked
  // existence, the guard was defeated by its own truthiness: the id was a
  // non-empty string, so preflight passed and the job failed later inside the
  // runner, where the message is about a missing path instead of about the
  // thing the user can actually do something about.
  // The scan is already a row of the world, so there is no export left to start streaming before: the advice is for the
  // next capture. "Camera frames" is the row of the scanner's panel that sends them (src/ui/keyframe-consent-ui.ts).
  if ((readsKeyframes(job) || job.type === 'grounded-sam2' || job.type === 'object-mesh') && scan && (!scan.sessionId || preflight.keyframeDirExists === false)) {
    return `${job.type} requires RGB keyframe observations, and the server has none for this scan. Scan it again with Camera frames turned on.`
  }
  if (readsKeyframes(job) && preflight.stationCaptureBlock) {
    return preflight.stationCaptureBlock
  }
  // align-scan's "needs two scans" is runAlignScanJob's own first check (server/register/align_scan.ts).
  return null
}

/**
 * The status a completed job is allowed to promote a scan to.
 *
 * 'ready' is a claim about geometry — the editor reads it as "this scan can be
 * drawn" and fetches `glbUrl` on the strength of it. A session-backed scan
 * advertises `<sessionId>.glb` from birth and only acquires the file if some
 * reconstruction actually writes one, so every branch below used to promote
 * scans that had nothing behind that URL. Measured 2026-08-30: both
 * sess-video-20260830-033839 (colmap cloud + 37.5 MB splat) and
 * sess-video-20260830-054518 (48 keyframes + panoptic segments) sat at 'ready'
 * in worlds/default.json with no GLB on disk at all, which is what
 * `registerSessionScan`'s own comment already calls out as the dishonest state
 * — it just could not survive the first completed job.
 *
 * `statSync`, not `stat`: this runs inside `commitWorldJob`'s synchronous
 * mutation callback, which is where the scan is reachable at all. It is one
 * stat per completed job.
 */
function readyStatusFor(scan: ScanManifest): ScanManifestStatus {
  try {
    if (!statSync(`${SCANS_DIR}/${scan.filename}`).isFile()) return 'processing'
  } catch {
    return 'processing' // ingested, awaiting geometry — the same state ingest set
  }
  return scan.qualitySummary?.status ?? 'ready'
}

function applyCompletedJobToWorld(job: WorldJob, world: WorldProject): void {
  const scan = scanForJob(job, world)
  if (!scan) return
  // The four placeholder types (src/shared/placeholder-jobs.ts) are deliberately absent: they compute nothing, so
  // they have no outcome to record on a scan. align-scan, absent too, used to stamp 'aligned' as a placeholder; its
  // runner now only queues checks, which propose (server/register/align_scan.ts). semantic-pass, extract-layers
  // and merge-points set the status again from the capture's quality, which cleared a 'needs-rescan' or
  // 'needs-review' verdict that no job had re-judged.
  if (job.type === 'lingbot-map-reconstruct') {
    scan.status = readyStatusFor(scan)
  }
  // The one stage that can *create* the missing geometry: colmap-poses turns
  // its seed cloud into the scan GLB, so this branch flips 'processing' to
  // 'ready' the moment the file lands — and leaves it alone when the solve
  // triangulated nothing.
  else if (job.type === 'colmap-poses') {
    scan.status = readyStatusFor(scan)
  }
  else if (job.type === 'splat-train') {
    scan.status = readyStatusFor(scan)
  }
  else if (job.type === 'splat-detect') {
    scan.status = readyStatusFor(scan)
  }
  else if (job.type === 'splat-finish') {
    scan.status = readyStatusFor(scan)
  }
  else if (job.type === 'sensenova-vision') {
    scan.status = readyStatusFor(scan)
  }
  else if (job.type === 'panoptic-scan') {
    scan.status = readyStatusFor(scan)
  }
  // Deliberately NOT gated on a GLB: a person capture's subject is a person,
  // not a place (see registerSessionScan's 'person-capture' source), so it has
  // no place geometry to wait for and `readyStatusFor` would pin it at
  // 'processing' forever.
  else if (job.type === 'person-4d-reconstruct') {
    scan.status = scan.qualitySummary?.status ?? 'ready'
  }
}

/** splat-train's result, naming the trainer that ran: the manifest's `tool` ('brush', 'spirula' or 'splatkit'). */
function splatTrainResult(tool: string): string {
  const name = tool === 'spirula' ? 'Spirula' : tool === 'brush' ? 'Brush' : tool === 'splatkit' ? 'SplatKit' : tool
  return `Gaussian splat trained with ${name}. The .splat.ply sidecar is available as a splat layer on the scan.`
}

function jobResultFor(job: WorldJob): string {
  switch (job.type) {
    // The four types with no worker. What a completed one says is src/shared/placeholder-jobs.ts's:
    // it starts with 'No-op:', which the editor's job list prints.
    case 'ingest':
    case 'extract-layers':
    case 'merge-points':
    case 'semantic-pass':
      return placeholderJobResult(job.type)
    case 'room-reconstruct':
      return 'Room model built.'
    case 'depth-reconstruct':
      // Dead branch at runtime: _runDepthReconstructJob writes the run's own sentence. Present so this switch stays
      // exhaustive under `npm run typecheck:server`.
      return "The session's depth maps were fused into the scan's lidar layer."
    case 'align-scan':
      // Dead branch at runtime: runAlignScanJob always sets the result itself (which scans it queued checks for, and
      // why it left the rest out) and never calls jobResultFor. Present only so this switch stays exhaustive under
      // `npm run typecheck:server`.
      return 'Alignment checks were queued for the Place\'s unplaced scans. Each proposes a move; nothing is applied.'
    case 'thing-correspondence':
      return 'Thing correspondence resolved scan observations into durable cross-session objects.'
    case 'lingbot-map-reconstruct':
      return 'LingBot-Map streaming reconstruction complete. Point cloud + per-frame poses written to the session.'
    case 'colmap-poses':
      return 'COLMAP structure-from-motion solved per-frame camera poses. colmap.poses.json + sparse seed cloud written to the session.'
    case 'pose-refine':
      // Dead branch at runtime: _runPoseRefineJob sets the result from the run's own verdict. Present only so this
      // switch stays exhaustive under `npm run typecheck:server`.
      return 'The recorded camera poses were refined with COLMAP and written beside the originals.'
    case 'splat-align':
      return 'Splat aligned to the Place metric frame. The stored similarity transform gives the splat real-world scale and position.'
    case 'splat-train':
      // The trainer SPLAT_BACKEND names. _runSplatTrainJob writes the one its run's manifest names instead (F-29).
      return splatTrainResult(SPLAT_BACKEND)
    case 'splat-detect':
      return 'Splat scene detected with splat-analyzer. The .interactions.json sidecar carries 3D object boxes.'
    case 'splat-finish':
      return 'Splat finished with splat-transform. The web-optimized .sog and .compressed.ply sidecars are ready for delivery.'
    case 'sensenova-vision':
      return 'SenseNova-Vision processed the scan keyframes and wrote task-specific visual geometry artifacts.'
    case 'grounded-sam2':
      return 'Grounded SAM 2 segmented the requested objects in the scan keyframes.'
    case 'object-mesh':
      return 'Exported one object as a separate GLB for review.'
    case 'panoptic-scan':
      return 'Panoptic segmentation labelled every pixel of the scan keyframes, separating discrete objects from room surfaces.'
    case 'panoptic-lift':
      return 'Panoptic object segments were placed in the room by casting each one against the scan point cloud. A segment whose depth could not be recovered is recorded as unplaced rather than guessed.'
    case 'floor-plan':
      return 'Floor plan drawn from the LingBot-Map point cloud, fitted to the capture\'s AR poses for its scale and which way is up. The .floor-plan.json and .svg sidecars (and the .dxf, where the worker wrote one) carry the walls and the room outline, and the JSON its area: derived, not survey-grade, and in metres only when the capture\'s AR runtime measured in metres (the manifest\'s units say which). Doors, windows and a room name are added, as estimates, only where the capture\'s detections support them; the manifest says why when they do not.'
    case 'person-4d-reconstruct':
      return 'Person reconstructed in 4D. The .4d/ sequence is available as a splat4d layer on the scan.'
    case 'thing-interactive-asset':
      // Dead branch at runtime: _runThingInteractiveAssetJob writes the result itself, from the delivery's own
      // verdicts, and never calls jobResultFor. Present only so this switch stays exhaustive under `npm run typecheck:server`.
      return 'PhysAg3D made an interactive asset of a Thing from one keyframe. The GLB and the delivery report are on the job.'
    case 'memory-push':
      return 'Scan pushed to Companion Memory as a capture.scan event with the GLB attached.'
    case 'scan-address':
      // Dead branch at runtime: runScanAddressJob (server/gis/scan_address.ts) writes the result itself, naming which step
      // gave the address. Present only so this switch stays exhaustive under `npm run typecheck:server`.
      return 'The scan was named with its street address.'
    case 'export-world':
      // Dead branch at runtime: _runExportWorldJob always sets currentJob.result
      // itself (it names any scan left out), and never calls jobResultFor.
      // Present only so this switch stays exhaustive under `npm run typecheck:server`.
      return 'World export written beside the world manifest.'
    case 'keyframe-purge':
      // Dead branch at runtime: _runKeyframePurgeJob sets the result itself (counts only) and never calls
      // jobResultFor. Present only so this switch stays exhaustive under `npm run typecheck:server`.
      return 'Camera frames older than the retention period were purged.'
    case 'scan-delete':
    case 'session-delete':
      // Dead branches at runtime, like keyframe-purge's: their runners write the result themselves.
      return 'Deleted once the job working on it had ended.'
    case 'optimize-scan':
      // Dead branch at runtime: _runOptimizeScanJob always sets
      // currentJob.result itself (the size-reduction note, ADR 0003's
      // Job.note → WorldJob.result mapping) and never calls jobResultFor —
      // present only so this switch stays exhaustive under `npm run typecheck:server`
      // now that WorldJobType includes 'optimize-scan'.
      return 'Scan optimized: quantized (+Draco) GLB and coarse-to-fine LOD previews written.'
    case 'place-register':
      // Dead branch at runtime: runPlaceRegisterJob always sets the result itself (what was measured, and that
      // nothing moves until a person applies it) and never calls jobResultFor. Present only so this switch
      // stays exhaustive under `npm run typecheck:server`.
      return 'Alignment check compared this scan with the Place\'s other scans. A proposal, if any, is on the job; nothing is applied.'
  }
}

function jobArtifactsFor(job: WorldJob, world: WorldProject): WorldJob['artifacts'] {
  const scan = scanForJob(job, world)
  switch (job.type) {
    case 'extract-layers':
      return scan ? [{
        type: 'layer-manifest',
        label: `${scan.name} layer index`,
        url: `/worlds/${encodeURIComponent(world.shareSlug)}`,
        metadata: { scanId: scan.scanId, layers: scan.layerIndex.length },
      }] : []
    case 'semantic-pass':
      return scan ? [{
        type: 'semantic-report',
        label: `${scan.name} semantic review`,
        metadata: { detections: scan.detectionCount ?? 0, ontology: 'companion-scan-v1' },
      }] : []
    case 'depth-reconstruct':
      // Dead branch at runtime, like the result above: the runner lists the layer it wrote.
      return []
    case 'keyframe-purge':
    case 'scan-delete':
    case 'session-delete':
    case 'align-scan':
      // Dead branch at runtime, like optimize-scan's: the runner writes its own result.
      return []
    case 'thing-correspondence':
      return [{
        type: 'thing-correspondence-plan',
        label: `${world.name} thing correspondence inputs`,
        metadata: { scans: world.scans.length, observations: world.thingObservations?.length ?? 0 },
      }]
    case 'lingbot-map-reconstruct': {
      if (!scan || !scan.sessionId) return []
      const sessionId = scan.sessionId
      return [{
        type: 'lingbot-map-reconstruction',
        label: `${scan.name} LingBot-Map reconstruction`,
        url: `/sessions/${encodeURIComponent(sessionId)}/lingbot-map.manifest.json`,
        metadata: {
          sessionId,
          pointCloudUrl: `/sessions/${encodeURIComponent(sessionId)}/lingbot-map.point-cloud.ply`,
          posesUrl: `/sessions/${encodeURIComponent(sessionId)}/lingbot-map.poses.json`,
          keyframes: scan.qualitySummary?.keyframeCount ?? null,
        },
      }]
    }
    case 'splat-train':
      // The real .splat.ply artifact is appended by _runSplatTrainJob once the
      // Brush run lands; this base entry records the training inputs.
      return scan ? [{
        type: 'splat-plan',
        label: `${scan.name} splat training inputs`,
        url: scan.frameSetUrl,
        metadata: { sessionId: scan.sessionId, canonicalLayer: 'splat' },
      }] : []
    case 'splat-detect':
      // The real .interactions.json artifact is appended by _runSplatDetectJob
      // once the analyzer run lands; this base entry records the detection plan.
      return scan ? [{
        type: 'splat-detect-plan',
        label: `${scan.name} splat detection inputs`,
        metadata: { sessionId: scan.sessionId, canonicalLayer: 'detections' },
      }] : []
    case 'splat-finish':
      // The finished file's artifact is appended by _runSplatFinishJob once the
      // splat-transform run lands; this base entry records the finish inputs.
      return scan ? [{
        type: 'splat-finish-plan',
        label: `${scan.name} splat finish inputs`,
        metadata: { sessionId: scan.sessionId, canonicalLayer: 'splat' },
      }] : []
    case 'sensenova-vision':
      return scan ? [{
        type: 'sensenova-plan',
        label: `${scan.name} SenseNova inputs`,
        metadata: { sessionId: scan.sessionId, task: job.payload?.['task'] ?? 'recon3d' },
      }] : []
    case 'floor-plan':
      // The plan itself is appended by _runFloorPlanJob once the worker run lands; this entry records its input.
      return scan ? [{
        type: 'floor-plan-inputs',
        label: `${scan.name} floor-plan inputs`,
        metadata: { sessionId: scan.sessionId, input: 'lingbot-map.point-cloud.ply' },
      }] : []
    case 'thing-interactive-asset': {
      // The GLB and the delivery report are appended by _runThingInteractiveAssetJob, which adds this entry only once
      // PhysAg3D's run may have started: it records which image left the box, and which Thing it shows.
      const keyframe = asString(job.payload?.['keyframe'])
      if (!scan) return []
      return [{
        type: 'interactive-asset-input',
        label: `${scan.name} keyframe sent to PhysAg3D`,
        ...(scan.sessionId && keyframe
          ? { url: `/sessions/${encodeURIComponent(scan.sessionId)}/keyframes/${encodeURIComponent(keyframe)}` }
          : {}),
        metadata: { sessionId: scan.sessionId, keyframe, thingId: asString(job.payload?.['thingId']) },
      }]
    }
    case 'place-register':
    case 'pose-refine':
      // Dead branch at runtime, like optimize-scan's: the runner writes its own artifact.
      return []
    case 'ingest':
    case 'merge-points':
    case 'memory-push':
    case 'optimize-scan':
      return scan ? [{
        type: `${job.type}-report`,
        label: `${scan.name} ${job.type} report`,
        metadata: { points: scan.pointCount ?? 0 },
      }] : []
  }
}

/** A scan's keyframes, up to `limit` of them, and how many its session's log holds. */
async function frameObservationsForScan(scan: ScanManifest, limit: number): Promise<{ frames: FrameObservation[]; total: number }> {
  if (!scan.sessionId) return { frames: [], total: 0 }

  // "No such session" and "a session that streamed nothing" both used to
  // return [] silently, which is how four scans pointing at a directory that
  // was never created looked exactly like four scans with no keyframes. They
  // are different failures and only one of them is a bug, so say which.
  const dir = await resolveSessionDirFor(scan.sessionId)
  if (!dir) {
    // The session id comes from the sidecar the upload sent, so it is the caller's text.
    console.warn(
      `[frames] scan ${scan.scanId} names session '${escapeControlChars(scan.sessionId)}', which has no directory under ` +
      `${SESSIONS_DIR}. Its keyframes are unreachable — the id is stale or was never a server session.`,
    )
    return { frames: [], total: 0 }
  }

  let raw = ''
  try {
    raw = await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8')
  } catch {
    // The session exists and simply streamed nothing. Not an error.
    return { frames: [], total: 0 }
  }

  const records: Array<{ meta: Record<string, unknown>; file: string }> = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const meta = JSON.parse(line) as Record<string, unknown>
      const file = asString(meta['file'])
      if (file && KEYFRAME_FILE_RE.test(file)) records.push({ meta, file })
    } catch {
      // Ignore one malformed keyframe line; the rest of the session is still useful.
    }
  }

  // A solver's poses are in its own frame (server/solved_frames.ts), so they stand in only for a session that recorded
  // none: an upload. Mixed with a capture's own poses they would put those frames somewhere else.
  const solved = records.some(({ meta }) => hasWholePose(meta['pose'])) ? null : await readSolvedFrames(dir)

  const frames: FrameObservation[] = []
  for (const { meta, file } of records) {
    if (frames.length >= limit) break
    const index = asNumber(meta['index']) ?? frames.length
    const recorded = hasWholePose(meta['pose'])
    const solvedPose = solved?.pose(file) ?? null
    let intrinsics = normaliseIntrinsics(meta['intrinsics'])
    // An upload records no lens either; without the picture's size nothing can be drawn or projected.
    if (solvedPose) intrinsics = await solved!.lens(file, intrinsics) ?? intrinsics
    const poseSource = recorded ? 'device' as const : solvedPose ? solved!.source : undefined
    frames.push({
      frameId: `${scan.sessionId}-${String(index).padStart(5, '0')}`,
      scanId: scan.scanId,
      rgbUrl: `/sessions/${encodeURIComponent(scan.sessionId)}/keyframes/${encodeURIComponent(file)}`,
      timestamp: asNumber(meta['timestamp']) ?? asNumber(meta['capturedAt']) ?? asNumber(meta['receivedAt']) ?? 0,
      pose: solvedPose ?? normalisePose(meta['pose']),
      posed: poseSource !== undefined,
      ...(poseSource ? { poseSource } : {}),
      epoch: recordEpoch(meta),
      intrinsics,
      frustum: {
        nearM: 0.05,
        farM: 8,
        fovYDeg: intrinsics.fovYDeg ?? 60,
        aspect: intrinsics.width > 0 && intrinsics.height > 0 ? intrinsics.width / intrinsics.height : 1,
      },
    })
  }
  return { frames, total: records.length }
}

/** Whether a keyframe record's pose has every number, so that what normalisePose gives is not a default. */
function hasWholePose(value: unknown): boolean {
  const pose = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const has = (part: unknown, keys: string[]): boolean =>
    !!part && typeof part === 'object' && keys.every((key) => asNumber((part as Record<string, unknown>)[key]) !== null)
  return has(pose['position'], ['x', 'y', 'z']) && has(pose['rotation'], ['x', 'y', 'z', 'w'])
}

function normalisePose(value: unknown): FrameObservation['pose'] {
  const pose = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const position = pose['position'] && typeof pose['position'] === 'object'
    ? pose['position'] as Record<string, unknown>
    : {}
  const rotation = pose['rotation'] && typeof pose['rotation'] === 'object'
    ? pose['rotation'] as Record<string, unknown>
    : {}
  return {
    position: {
      x: asNumber(position['x']) ?? 0,
      y: asNumber(position['y']) ?? 0,
      z: asNumber(position['z']) ?? 0,
    },
    rotation: {
      x: asNumber(rotation['x']) ?? 0,
      y: asNumber(rotation['y']) ?? 0,
      z: asNumber(rotation['z']) ?? 0,
      w: asNumber(rotation['w']) ?? 1,
    },
  }
}

function normaliseIntrinsics(value: unknown): FrameObservation['intrinsics'] {
  const intrinsics = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const width = Math.max(1, asNumber(intrinsics['width']) ?? asNumber(intrinsics['sourceWidth']) ?? 1)
  const height = Math.max(1, asNumber(intrinsics['height']) ?? asNumber(intrinsics['sourceHeight']) ?? 1)
  return {
    width,
    height,
    fovYDeg: asNumber(intrinsics['fovYDeg']) ?? undefined,
    fx: asNumber(intrinsics['fx']) ?? undefined,
    fy: asNumber(intrinsics['fy']) ?? undefined,
    cx: asNumber(intrinsics['cx']) ?? undefined,
    cy: asNumber(intrinsics['cy']) ?? undefined,
  }
}

// The agent MCP server (server/agent_mcp/, docs/operations/AGENT_MCP.md): read-only tools an AI agent calls to answer
// questions about the Places its key opens. Off unless AGENT_MCP=1, like the scan assist reads, because what it answers
// goes on to the agent's model provider. The key is a Place's viewer token, in the Bearer header, several Places' keys
// comma-separated; in `?token=` only with AGENT_MCP_URL_KEYS=1 for legacy clients. Every answer is cut by the scan assist
// redaction, so it needs the Places registry, which PROJECTS_FILE (declared further down) names, read per request.
if (AGENT_MCP) {
  // The reads a request's keys open, or the 401 an agent gets without a usable one.
  const restrictions = new WeakMap<PlaceSource, { factsOnly: boolean; scoped: boolean }>()
  const agentReads = async (queryKey: string | undefined, authorization: string | undefined): Promise<PlaceSource | Response> => {
    const tokens = agentMcpTokens(queryKey, authorization, AGENT_MCP_URL_KEYS)
    if (PRIVATE_AGENT_MCP && tokens.some(t => !scopedToken(t))) return agentMcpUnauthorized(PRIVATE_KEYS_ONLY)
    if (tokens.length === 0) {
      return agentMcpUnauthorized(queryKey
        ? 'A key in the URL is off on this server. Use the Authorization header or connect ChatGPT through the Scan OAuth bridge.'
        : 'Companion Scan needs a key: open the editor, then Share > Ask an AI and copy the setup for your agent.')
    }
    const source = createFilePlaceSource({
      worldsDir: WORLDS_DIR,
      scansDir: SCANS_DIR,
      findWorld,
      sessionDir: resolveSessionDirFor,
      canRead: async (world) => PRIVATE_AGENT_MCP
        ? !!world.projectId && world.projectId !== 'proj-default' && !!findGrant(world, tokens)
        : !!(findGrant(world, tokens) ?? agentKeyFor(world, tokens)),
      keyExpiresAt: (world) => (findGrant(world, tokens) ?? agentKeyFor(world, tokens))?.expiresAt ?? null,
      readPlaces: () => readRegistry(PROJECTS_FILE),
      presentedTokens: tokens,
      // As the routes: nothing of a scan being deleted, and no frames of a session being deleted (C-01). The assist reads
      // are told the same.
      beingDeleted: whatOfScanIsBeingDeleted,
    })
    const authorized = await source.places()
    if (authorized.length === 0) {
      return agentMcpUnauthorized('This key opens no Place on this server. It must be a Place\'s agent key or view-only link token, and it may have expired or been revoked.')
    }
    for (const world of authorized) {
      const grant = findGrant(world, tokens)
      if (grant) {
        if (agentUse.size >= 2000) agentUse.delete(agentUse.keys().next().value!)
        agentUse.set(grant.memberId, new Date().toISOString())
      }
    }
    // A mixed request inherits the most restrictive grant. No request may
    // widen a scoped credential by appending another Place's key.
    restrictions.set(source, { factsOnly: tokens.some(t => scopedToken(t) === 'facts'), scoped: tokens.some(scopedToken) })
    return source
  }
  const agentOptions = (source: PlaceSource) => ({
    source, factsOnly: restrictions.get(source)?.factsOnly ?? true,
    objectTracks: restrictions.get(source)?.factsOnly === false
      ? (filename: string) => readObjectTracks(SCANS_DIR, filename) : undefined,
    photos: !restrictions.get(source)?.scoped && AGENT_MCP_PHOTOS,
    values: !restrictions.get(source)?.scoped && AGENT_MCP_VALUES,
    // So that inventory says a scoped key's scope is why it has no values, not AGENT_MCP_VALUES.
    scoped: restrictions.get(source)?.scoped === true,
    version: PACKAGE_VERSION,
    sceneGraph: async (world: WorldProject) => {
      const result = await loadSceneInput(world, agentGraphReaders)
      return projectSceneGraph(result.world, result.tags)
    },
  })

  app.all('/api/mcp', async (c) => {
    const source = await agentReads(c.req.query('token'), c.req.header('authorization'))
    return source instanceof Response ? source : handleAgentMcpRequest(c.req.raw, agentOptions(source))
  })
  // The files get_3d_model names, written from an allowlist on each request (server/agent_mcp/model_export.ts): the stored
  // GLBs hold where a scan was taken, values, descriptions and crops. The same keys as /api/mcp.
  app.get('/api/mcp/models/:place/place.glb', async (c) => {
    const source = await agentReads(c.req.query('token'), c.req.header('authorization'))
    if (source instanceof Response) return source
    if (agentOptions(source).factsOnly) return c.json({ error: 'This grant excludes 3D files.' }, 403)
    return handleAgentModelRequest(agentOptions(source), c.req.param('place'), null)
  })
  app.get('/api/mcp/models/:place/scans/:filename', async (c) => {
    const source = await agentReads(c.req.query('token'), c.req.header('authorization'))
    if (source instanceof Response) return source
    if (agentOptions(source).factsOnly) return c.json({ error: 'This grant excludes 3D files.' }, 403)
    return handleAgentModelRequest(agentOptions(source), c.req.param('place'), c.req.param('filename'))
  })
}

async function listWorlds() {
  const worlds: WorldProject[] = []
  try {
    for (const entry of await fs.readdir(WORLDS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        worlds.push(JSON.parse(await fs.readFile(`${WORLDS_DIR}/${entry.name}`, 'utf8')) as WorldProject)
      } catch { /* ignore one broken world */ }
    }
  } catch { /* directory may not exist yet */ }
  if (worlds.length === 0) worlds.push(await loadWorld('default'))
  worlds.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return worlds
}

if (process.env.VPS_LOCALIZE === '1') registerLocalizeRoute(app, {
  listWorlds, projectWorldSlug, loadProjects: () => loadProjects(), maxBytes: UPLOAD_MAX_FRAME_BYTES,
})

// A question must never initialise a world, refresh its membership or move a
// scan. The editor already opened the saved Place through its normal route.
async function readSavedScene(slug: string): Promise<WorldProject | null> {
  if (!slug || slug !== safeSlug(slug)) return null
  try {
    const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
    if (world.shareSlug !== slug) return null
    ensureWorldProjectCollections(world)
    return world
  } catch (err) {
    if (isNotFound(err)) return null
    throw err
  }
}

// An editor may remember only their own capture. A share link, server-wide owner
// role, or access to the Hub alone never substitutes for the recording account.
app.post('/worlds/:slug/activity-transfer', async c => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  if (!slug || slug !== safeSlug(slug) || c.req.query('token') !== undefined ||
      !isJsonContentType(c.req.raw.headers.get('Content-Type'))) return c.json({error:'Invalid request.'}, 400)
  const text = await readTextCapped(c.req.raw, 4096).catch(() => null)
  const parsed = activityRequest.safeParse(parseVisitRequest(text ?? ''))
  if (!parsed.success) return c.json({error:'Choose one sighting.'}, 400)
  const account = await accountOf(c)
  if (!account || !SESSION_GUARD_ON) return c.json({error:'Sign in with the recording account.'}, 403)
  const changed = {error:'Recheck your saved scan, room and dated sightings.'}
  try {
    return await withWorldLock(slug, async () => {
      const world = await readSavedScene(slug)
      const scan = world?.scans.find(s => s.scanId === parsed.data.scanId)
      if (!world || !scan || !safeScanName(scan.filename) || whatOfScanIsBeingDeleted(scan)) return c.json(changed, 409)
      const canRead = async (record: WorldProject) => {
        const { caller, denied } = await worldAccess(c, record, 'editor')
        return !denied && !!caller.account && record.worldId === world.worldId && record.shareSlug === slug &&
          isOwnedBy(account.owner, (await accountOf(c))?.owner ?? null) &&
          isOwnedBy(account.owner, ownerFromRecord(await scanOwnershipRecord(scan.filename)))
      }
      if (!await canRead(world)) return c.json(changed, 409)
      const source = createFilePlaceSource({
        worldsDir: WORLDS_DIR, scansDir: SCANS_DIR, findWorld: readSavedScene, canRead,
        sessionDir: resolveSessionDirFor, readPlaces: () => readRegistry(PROJECTS_FILE),
        presentedTokens: worldRequestTokens(null, c.req.header('authorization')), beingDeleted: whatOfScanIsBeingDeleted,
      })
      const inputs = await source.scans({ ...world, scans: [scan] })
      if (inputs.length !== 1) return c.json(changed, 409)
      const result = activitySelection(world, account.owner.sub, inputs[0]!, await source.areas(world), parsed.data)
      if (!result) return c.json(changed, 409)
      const safe = await source.redact(result, [world])
      if (!await source.observationsCurrent?.(world, inputs) || !await canRead(world)) return c.json(changed, 409)
      const receiver = process.env.CI_MEMORY_WEB_ORIGIN?.trim()
      if (receiver) {
        const url = new URL(receiver)
        if (url.origin === receiver && (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
          c.header('X-Companion-Memory-Origin', receiver)
        }
      }
      if (!safe.visit) return c.json(safe)
      const packet = activityPacket(world, safe)
      await writeWorldUnlocked(world)
      return c.json(packet)
    })
  } catch {
    return c.json(changed, 409)
  }
})

// Prepare the exact reviewed pair as its owner. No URL tokens, media, remote writes or shared Memory API key.
app.post('/worlds/:slug/visit-transfer', async c => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  if (!slug || safeSlug(slug) !== slug || c.req.query('token') !== undefined) return c.json({ error: 'Invalid request.' }, 400)
  if (!isJsonContentType(c.req.raw.headers.get('content-type'))) return c.json({ error: 'Expected JSON.' }, 415)
  const text = await readTextCapped(c.req.raw, 4096).catch(() => '')
  if (text === null) return c.json({ error: 'Too large.' }, 413)
  const parsed = transferRequest.safeParse(parseVisitRequest(text))
  if (!parsed.success) return c.json({ error: 'Choose two dated visits and compare first.' }, 400)
  return withWorldLock(slug, async () => {
    const world = await readSavedScene(slug)
    if (!world) return c.json(WORLD_NOT_FOUND, 404)
    const canRead = async (record: WorldProject) => {
      const { caller, denied } = await worldAccess(c, record, 'owner')
      return !denied && heldRole(caller) === 'owner' && record.worldId === world.worldId && record.shareSlug === slug
    }
    if (!await canRead(world)) return c.json({ error: 'Only the Place owner can transfer visits.' }, 403)
    const source = createFilePlaceSource({
      worldsDir: WORLDS_DIR, scansDir: SCANS_DIR, findWorld: readSavedScene, canRead,
      sessionDir: resolveSessionDirFor, readPlaces: () => readRegistry(PROJECTS_FILE),
      presentedTokens: worldRequestTokens(null, c.req.header('authorization')), beingDeleted: whatOfScanIsBeingDeleted,
    })
    const scans = await source.scans(world)
    const pair = visitPair(world, scans, await source.areas(world), parsed.data)
    if (pair === 'capture-time-required') return c.json({ error: 'Both source scans need a matching capture time.' }, 422)
    if (!pair) return c.json({ error: 'Recheck the visits, their shared frame and measured objects (1–200 per visit).' }, 409)
    const safe = await source.redact(pair, [world])
    if (!await source.observationsCurrent?.(world, scans) || !await canRead(world)) return c.json({ error: 'Review the changes again.' }, 409)
    const transfer = versionPair(world, safe)
    await writeWorldUnlocked(world)
    // One public web origin per installation. Never derive it from the request or the Memory API endpoint.
    const receiver = process.env.CI_MEMORY_WEB_ORIGIN?.trim()
    if (receiver) {
      try {
        const destination = new URL(receiver)
        if (destination.protocol === 'https:' && destination.origin === receiver) c.header('X-Companion-Memory-Origin', receiver)
      } catch { /* Missing or invalid configuration leaves the private file available. */ }
    }
    return c.json(transfer)
  })
})

function parseVisitRequest(text: string): unknown {
  try { return JSON.parse(text) } catch { return null }
}

// Questions spend Hub capacity and disclose scene facts. Even on an open
// installation, require a signed-in person or a saved Place's editing grant.
registerDraftReview(app, HUB_LINK.env, async c => {
  const owner = (await accountOf(c))?.owner
  return owner && destinationMatches(c, owner) ? owner.sub : undefined
})
registerSceneAgent(app, {
  worldsDir: WORLDS_DIR,
  agentAvailable: world => AGENT_MCP && (!PRIVATE_AGENT_MCP || (!!world.projectId && world.projectId !== 'proj-default')),
  checkOwner: async c => {
    const owner = (await accountOf(c))?.owner
    return owner && c.req.header('X-Scan-Owner') !== undefined && destinationMatches(c, owner) ? owner.sub : undefined
  },
  env: HUB_LINK.env, findWorld: readSavedScene,
  signedIn: async c => !!await accountOf(c),
  canEdit: async (c, world) => {
    const { caller, denied } = await worldAccess(c, world, 'editor')
    return !denied && !!heldRole(caller)
  },
  source: (c, canRead) => createFilePlaceSource({
    worldsDir: WORLDS_DIR, scansDir: SCANS_DIR, findWorld: readSavedScene, canRead,
    sessionDir: resolveSessionDirFor, readPlaces: () => readRegistry(PROJECTS_FILE),
    presentedTokens: worldRequestTokens(null, c.req.header('authorization')),
    beingDeleted: whatOfScanIsBeingDeleted,
  }),
})

app.get('/worlds', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const worlds = await listWorlds()
  const stored = await listedStoredScans().catch(() => [])
  // Counted as GET /worlds/:slug lists them: a scan being deleted is not one.
  return c.json(worlds.map(listedWorld).map(w => ({
    worldId: w.worldId,
    name: w.name,
    shareSlug: w.shareSlug,
    projectId: w.projectId ?? null,
    scanCount: w.scans.length,
    scanCountTotal: stored.filter(scan => shouldIncludeStoredScanInWorld(w.projectId ?? null, scan, shouldIncludeInWorld, new Set(w.scans.map(s => s.filename)))).length,
    jobCount: w.jobs.length,
    updatedAt: w.updatedAt,
  })))
})

app.post('/worlds', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const body = await jsonBody(c) as { name?: string; shareSlug?: string; projectId?: string | null }
  const slug = safeSlug(body.shareSlug ?? body.name ?? `world-${Date.now()}`)
  // Made here under one of the server's names, a world would be read as that Place's own or as `default`. Whoever made it
  // would hold its owner token.
  if (isServerWorldSlug(slug)) {
    return c.json({ error: `'${slug}' is a name the server keeps for its own worlds. Choose another shareSlug.`, shareSlug: slug }, 400)
  }
  const existingPath = worldPath(slug)
  try {
    await fs.stat(existingPath)
    return c.json({ error: 'World already exists', shareSlug: slug }, 409)
  } catch { /* create */ }
  // A world that names a Place takes in that Place's scans on every read, new ones too. So the caller must already be an
  // editor of the Place's own world (the one GET /projects/:id/world reads), as worldAccess answers for it: an editor token
  // of it or better, or a signed-in account. On an install open by design a request with no token is that editor.
  let placeCaller: WorldCaller | null = null
  if (body.projectId !== undefined && body.projectId !== null) {
    const place = (await loadProjects()).find((project) => project.projectId === body.projectId)
    if (!place) return c.json({ error: 'Place not found' }, 404)
    const { caller, denied } = await worldAccess(c, await loadProjectWorld(place.projectId), 'editor')
    if (denied) return denied
    placeCaller = caller
  }
  // The new world's tokens answer to the account behind the request (WorldMember.createdBy).
  const creator = placeCaller ? creatorFor(placeCaller) : (await accountOf(c))?.owner ?? null
  // Asked again under the world's lock, where the world is made. Two requests for one name both pass the check above, and
  // the second would otherwise be handed the first one's world, its owner token included, and could rebind it or rename it.
  const world = await withWorldLock(slug, async () => {
    if (await fs.stat(existingPath).then(() => true, (err) => {
      if (isNotFound(err)) return false
      throw err
    })) return null
    const made = await synthesizeWorld(slug)
    if (body.name?.trim()) made.name = body.name.trim()
    if (body.projectId !== undefined) made.projectId = body.projectId
    if (creator) made.members = createWorldMembers(creator)
    await writeWorldUnlocked(made)
    return made
  })
  if (!world) return c.json({ error: 'World already exists', shareSlug: slug }, 409)
  // Its maker holds its owner token, so it is answered as its owner reads it: with every token and no member's account.
  const owner = world.members.find((member) => member.role === 'owner') ?? null
  return c.json(redactWorldForCaller(world, { member: owner, session: false, invalid: false }), 201)
})

// Every /worlds/:slug route finds its world first and answers 404 when there is none: no request but POST /worlds
// creates a world (F-03, findWorld). Each then asks worldAccess who is calling (F-05).
/**
 * A world as a reader sees it: a scan whose deletion has been asked for is not listed, also while that deletion waits for a
 * job to stop (C-01, server/scan_deletion.ts). The file is not changed: the deletion takes the row out when it runs.
 */
function listedWorld(world: WorldProject): WorldProject {
  if (!world.scans.some((scan) => scanIsBeingDeleted(scan.filename))) return world
  return { ...world, scans: world.scans.filter((scan) => !scanIsBeingDeleted(scan.filename)) }
}

/** `world` with the walks the server will still build by itself marked, for a read of the whole world. Never stored. */
function withBuildsSoon(world: WorldProject): WorldProject {
  return { ...world, scans: world.scans.map((scan) => autoBuild?.waits(scan.filename) ? { ...scan, buildsSoon: true } : scan) }
}

app.get('/worlds/:slug', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'viewer', { allowAnonymous: true })
  if (denied) return denied
  return c.json(redactWorldForCaller(withBuildsSoon(listedWorld(await worldWithLinks(world, caller))), caller))
})

// The links carry tokens, so a caller gets those at or below its own role (F-02): an editor never gets the owner's.
// `role` says which role the links were cut for. `openInstall` says the world routes take a caller with no token at all
// (sign-in off and no strict flag), so Share can say a link is not what keeps the Place from being changed.
app.get('/worlds/:slug/share', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  return c.json({
    worldId: world.worldId,
    shareSlug: world.shareSlug,
    role: effectiveRole(caller, WORLD_STRICT_AUTH),
    agentUrlKeys: AGENT_MCP_URL_KEYS,
    agentPrivate: PRIVATE_AGENT_MCP,
    openInstall: !WORLD_STRICT_AUTH,
    links: shareLinks(c, await worldWithLinks(world, caller), shareableRoles(caller, WORLD_STRICT_AUTH), caller),
  })
})

// Inventory preview for an editor deciding which Place to grant. Only
// count retained tagged photos, even if the original capture saw more.
async function previewAgentScans(world: WorldProject) {
  const rows = []
  // Each scan by the name the agent tools give it (shownScanName): a scan with no name of its own by its room.
  const areas = world.projectId ? await placeAreasOf(world.projectId) : null
  for (const scan of world.scans) {
    if (whatOfScanIsBeingDeleted(scan) === 'scan' || /[/\\]/.test(scan.filename)) continue
    const meta = await readScanSidecar(scan.filename)
    if (!belongsToWorldProject(world.projectId ?? null, scanProjectId(meta ?? {}))) continue
    let taggedPhotos = 0
    if (meta?.['source'] === 'quest-passthrough' && !whatOfScanIsBeingDeleted(scan)) {
      const dir = await resolveSessionDirFor(scan.sessionId)
      if (dir && await photoSessionMatches(dir, scan, meta)) {
        const stored = new Set(await storedKeyframeIndices(dir))
        taggedPhotos = savedFrameTags(meta['frameTags'], MAX_KEYFRAMES_PER_SESSION).filter(f => stored.has(f.index)).length
      }
    }
    rows.push({ scanId: scan.scanId, name: shownScanName(scan, aboutScanName(scan, world.editPatches, areas)), capturedAt: scan.capturedAt, taggedPhotos })
  }
  return rows
}

// Only scoped metadata. Never send another client's key or a share URL to the setup page.
app.get('/worlds/:slug/members', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  if (!heldRole(caller)) return c.json({ error: 'Editor access required' }, 401)
  const inventory = await previewAgentScans(world)
  c.header('Cache-Control', 'no-store')
  return c.json({ canRevoke: heldRole(caller) === 'owner', enabled: AGENT_MCP,
    // Only private keys open /api/mcp (AGENT_MCP_PRIVATE=1), as GET /worlds/:slug/share tells the same editor.
    agentPrivate: PRIVATE_AGENT_MCP,
    scans: inventory.length, inventory, canFile: !!caller.account,
    assigned: !!world.projectId && world.projectId !== 'proj-default',
    // A key whose account has left is refused wherever it is presented (creatorLeft) and comes back with the account:
    // it is listed as stopped, which the setup page shows with no Revoke.
    members: world.members.filter(m => m.agentScope && !m.revokedAt).map(m => ({
      ...memberRecord(m), lastUsedAt: agentUse.get(m.memberId) ?? null, ...(creatorLeft(m) ? { stopped: true } : {}),
    })) })
})

// Agent keys (server/world/world_members.ts, docs/operations/AGENT_MCP.md "Keys"): one more viewer token, made for one
// agent, that expires. An editor may make one, as an editor may already copy the view-only link, which never expires.
// An account receives a new key only in this answer. Subsequent reads show metadata only.
app.post('/worlds/:slug/members', async (c) => {
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  const body = await jsonBody(c)
  const request = parseAgentKeyRequest(body)
  if (!request.ok) return c.json({ error: request.error }, 400)
  const scope = (body as { scope?: unknown } | null)?.scope
  if (scope !== undefined && scope !== 'facts' && scope !== 'spatial') return c.json({ error: 'Choose facts or spatial.' }, 400)
  if (PRIVATE_AGENT_MCP && !scope) return c.json({ error: 'Choose a private grant scope.' }, 400)
  if (PRIVATE_AGENT_MCP && (!world.projectId || world.projectId === 'proj-default')) return c.json({ error: 'Save these scans in a named Place first.' }, 409)
  if (scope && !heldRole(caller)) return c.json({ error: 'Open this Place with an editor or owner credential.' }, 401)
  if (scope && !AGENT_MCP) return c.json({ error: 'Enable Scan MCP on this server before creating a connection.' }, 409)
  // The key answers to the account behind the request (WorldMember.createdBy), or to the one its token answers to. Made
  // with a share link and no account, it is turned off with that link (WorldMember.madeWith).
  const { value } = await updateWorld(slug, (w) => {
    const result = mintAgentKeyForCaller(w, caller, request.value)
    if (!result || 'error' in result) return result
    const token = scope ? issueGrant(result.member, scope) : result.member.token
    return { member: result.member, token }
  }, { create: false })
  if (value === null) return c.json(INVALID_WORLD_TOKEN, 403)
  if ('error' in value) return c.json({ error: value.error }, 409)
  c.header('Cache-Control', 'no-store')
  return c.json({ member: memberRecord(value.member), token: value.token }, 201)
})

// Revoking a member: the world's owner only, by its owner token or as the owner account, on every install (an install
// without strict world auth lets a request with no token act as an editor, never as an owner). Any member but an owner; a
// share link's member is replaced by a new one of its role, so the old link stops working and the Place keeps a link for
// that role. The keys made through that link with no account behind them stop with it. `keys` lists them.
app.post('/worlds/:slug/members/:memberId/revoke', async (c) => {
  const slug = c.req.param('slug')
  const memberId = c.req.param('memberId')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'owner')
  if (denied) return denied
  if (heldRole(caller) !== 'owner') return c.json({ error: 'The owner\'s token is required to revoke a key' }, 401)
  const target = world.members.find((member) => member.memberId === memberId)
  if (!target) return c.json({ error: 'No such member in this Place' }, 404)
  if (target.role === 'owner') return c.json({ error: 'An owner cannot be revoked' }, 400)
  // A share link's replacement answers to the account behind the request, as an agent key does (WorldMember.createdBy).
  const creator = creatorFor(caller)
  const { value } = await updateWorld(slug, (w) => {
    const result = revokeMember(w, memberId)
    if (result.status === 'revoked' && result.replacement && creator) {
      result.replacement.createdBy = creator
      result.replacement.accountLink = true
    }
    return result
  }, { create: false })
  if (value.status === 'not-found') return c.json({ error: 'No such member in this Place' }, 404)
  if (value.status === 'owner') return c.json({ error: 'An owner cannot be revoked' }, 400)
  return c.json({
    status: value.status,
    member: memberRecord(value.member),
    ...(value.replacement ? { replacement: memberRecord(value.replacement) } : {}),
    ...(value.status === 'revoked' && value.keys.length > 0 ? { keys: value.keys.map(memberRecord) } : {}),
  })
})

app.get('/worlds/:slug/patches', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer', { allowAnonymous: true })
  if (denied) return denied
  return c.json(world.editPatches)
})

// A proposal is a review aid. Resolve both the session and its current filing
// from server-owned files and recheck after the potentially slow photo hashes.
async function reviewablePhotos(world: WorldProject, scanId: string) {
  const scan = world.scans.find(row => row.scanId === scanId)
  if (!scan?.sessionId || !/^[^/\\]+\.glb$/.test(scan.filename)) return []
  const dir = await resolveSessionDirFor(scan.sessionId)
  if (!dir) return []
  async function current(row: ScanManifest) {
    if (!row.sessionId || scanIsBeingDeleted(row.filename) || sessionIsBeingDeleted(row.sessionId)) return null
    const meta = await readScanSidecar(row.filename)
    if (!meta || meta['sessionId'] !== row.sessionId || !belongsToWorldProject(world.projectId ?? null, scanProjectId(meta))) return null
    if (!await photoSessionMatches(dir!, row, meta)) return null
    return meta
  }
  const meta = await current(scan)
  if (!meta) return []
  const proposals = await readPhotoCandidates(dir, scan, meta)
  if (!proposals.length) return []
  const latest = await current(scan)
  return latest && JSON.stringify(meta['frameTags']) === JSON.stringify(latest['frameTags']) ? proposals : []
}

app.get('/worlds/:slug/photo-candidates/:scanId', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  c.header('Cache-Control', 'private, no-store')
  const proposals = await reviewablePhotos(world, c.req.param('scanId'))
  const added = new Set(world.editPatches.filter(p => p.create).map(p => p.targetId))
  return c.json({ candidates: proposals.filter(p => !added.has(p.scanId + ':user-' + p.id)) })
})

app.post('/worlds/:slug/patches', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  const authWorld = await findWorld(slug)
  if (!authWorld) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, authWorld, 'editor')
  if (denied) return denied
  const actor = caller.member
  // A patch is a label, a note or a matrix, and it is stored in the world file that every read parses. The same cap as a Place record.
  const text = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (text === null) return c.json({ error: `The request is over ${PLACE_JSON_MAX_BYTES} bytes.` }, 413)
  if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
  const body = (parseJsonObject(text) ?? {}) as Partial<EditPatch>
  const targetId = objectKey(body.targetId)
  if (!targetId) return c.json({ error: 'targetId is required' }, 400)
  const scope = body.scope ?? 'object'
  if (!['scan', 'object', 'point-selection', 'layer', 'world', 'thing'].includes(scope)) {
    return c.json({ error: 'Invalid patch scope' }, 400)
  }
  // A placement that is not 16 finite numbers, a rigid rotation and a size of 0.5 to 2 is refused here, where the
  // editor shows the message, and not stored for applyPatchToWorld to copy onto the scan. So is a move of a node the
  // editor replays onto a whole scan that is not a scan patch.
  const problem = patchProblem({ scope, targetId, transform: body.transform }, authWorld.scans)
  if (problem) return c.json({ error: problem }, 400)
  // What the patch says the object is: category and notes (null clears them), a description, facts, and the create
  // record of an object added by hand. A bad value is a 400 with the reason, never stored (server/world/patch_validate.ts).
  const checked = patchFieldsProblem(body as Record<string, unknown>, {
    scope,
    targetId,
    scans: authWorld.scans,
    thingIds: new Set(authWorld.things.map((thing) => thing.thingId)),
  })
  if (!checked.ok) return c.json({ error: checked.problem }, 400)
  const fields = checked.fields
  // The revision of the log the editor saw (TAM-7, src/world/patch-revision.ts): a field of this object that another
  // patch changed after it is not written over unseen. No revision is no check, as before.
  const baseRevision = baseRevisionOf(body as Record<string, unknown>, c.req.header('If-Match'))
  if (baseRevision === null) return c.json({ error: 'baseRevision must be a whole number: the patch revision this edit was made on' }, 400)
  const { world, value: outcome } = await updateWorld(slug, async (world) => {
    // A patch that names a place-register job as its source is held to what that job proposed, and one job is applied once.
    const guard = guardRegistrationPatch(world, body)
    if (guard.kind === 'refused' || guard.kind === 'duplicate') return guard
    // An object added by hand is added once: the same create sent again (the offline queue replays a request it is not
    // sure arrived) is answered with the patch already stored, and nothing is added.
    if (fields.create) {
      const earlier = world.editPatches.find((patch) => patch.create && patch.targetId === targetId && patch.scope === scope)
      if (earlier) return { kind: 'duplicate' as const, patch: earlier }
    }
    // Reserve these create IDs for a confirmed multi-view estimate. The
    // editor may correct the name, but the point must be the one reviewed.
    if (fields.create && targetId.includes(':user-pc-')) {
      const scanId = objectKey(body.scanId)
      const proposal = scanId && fields.create.placedFrom === 'editor-photo'
        ? (await reviewablePhotos(world, scanId)).find(p => targetId === scanId + ':user-' + p.id)
        : undefined
      const point = body.transform?.position
      if (!proposal || !point || point.x !== proposal.position.x || point.y !== proposal.position.y || point.z !== proposal.position.z) {
        return { kind: 'refused' as const, status: 409 as const, error: 'The photo estimate changed. Refresh the scan and review the photos again.' }
      }
      body.transform = { position: proposal.position }
    }
    const patch: EditPatch = {
      patchId: `patch-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      worldId: world.worldId,
      scanId: objectKey(body.scanId) ?? undefined,
      targetId,
      scope,
      transform: cleanTransform(body.transform),
      // An explicit null is a clear and has to reach the patch log as null. objectKey()
      // would turn it into "no label", which leaves the old label in place.
      label: body.label === null ? null : (objectKey(body.label) ?? undefined),
      category: fields.category,
      notes: fields.notes,
      ...(fields.description !== undefined ? { description: fields.description } : {}),
      ...(fields.descriptionSource ? { descriptionSource: fields.descriptionSource } : {}),
      ...(fields.facts ? { facts: fields.facts } : {}),
      ...(fields.factSources ? { factSources: fields.factSources } : {}),
      ...(fields.fields ? { fields: fields.fields } : {}),
      ...(fields.create ? { create: fields.create } : {}),
      visible: typeof body.visible === 'boolean' ? body.visible : undefined,
      actorId: actor?.memberId ?? caller.accountId ?? 'local-editor',
      originTargetId: objectKey(body.originTargetId) ?? undefined,
      ...(guard.kind === 'ok' ? { provenance: guard.provenance } : {}),
      createdAt: new Date().toISOString(),
    }
    if (baseRevision !== undefined) {
      const conflicts = newerConflicts(world.editPatches, patch, baseRevision)
      if (conflicts.length > 0) return { kind: 'conflict' as const, conflicts, revision: currentPatchRevision(world) }
    }
    stampPatchRevision(world, patch)
    world.editPatches.push(patch)
    applyPatchToWorld(world, patch)
    return { kind: 'created' as const, patch }
  }, { create: false })
  if (outcome.kind === 'refused') return c.json({ error: outcome.error }, outcome.status)
  if (outcome.kind === 'conflict') {
    return c.json({
      error: 'Someone else changed this object after you opened it. Their change is shown; make yours again if it still stands.',
      conflicts: outcome.conflicts,
      revision: outcome.revision,
      world: redactWorldForCaller(listedWorld(world), caller),
    }, 409)
  }
  // A client view: the other members' tokens are not for an editor to read.
  if (outcome.kind === 'duplicate') return c.json({ ok: true, duplicate: true, patch: outcome.patch, world: redactWorldForCaller(listedWorld(world), caller) })
  announcePatch(world, outcome.patch)
  return c.json({ ok: true, patch: outcome.patch, revision: outcome.patch.revision, world: redactWorldForCaller(listedWorld(world), caller) })
})

/** Tells every open editor of the world that a patch was stored there (TAM-7). Ids only: each reads the world it may see. */
function announcePatch(world: WorldProject, patch: EditPatch): void {
  broadcast({
    type: EVENT.WORLD_PATCHED,
    worldId: world.worldId,
    slug: world.shareSlug,
    patchId: patch.patchId,
    scanId: patch.scanId ?? null,
    targetId: patch.targetId,
    revision: patch.revision ?? currentPatchRevision(world),
  }, scopeOfWorld(world))
}

// Take back the last saved move of a scan (an editor action). The undo is itself recorded, as an ordinary scan patch
// carrying the placement the scan gets back and naming the patch it undid (EditPatch.revertsPatchId), so the log keeps
// the whole story and every reader that replays it in order needs no special case. `scanId` picks the scan (an empty
// object asks for the newest move in the world); `patchId` is the move the person saw as the last one, and the undo is
// refused with 409 if another move came after it, which also makes a request replayed later from the offline queue
// harmless. A body that is not a JSON object, or an id that is not text, is a 400: it is never read as "not given".
app.post('/worlds/:slug/patches/revert', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  const authWorld = await findWorld(slug)
  if (!authWorld) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, authWorld, 'editor')
  if (denied) return denied
  const actor = caller.member
  const text = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (text === null) return c.json({ error: `The request is over ${PLACE_JSON_MAX_BYTES} bytes.` }, 413)
  if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
  const request = parseRevertRequest(text)
  if (!request.ok) return c.json({ error: request.message }, 400)
  // An object's edit (TAM-14, src/world/object-revert.ts): `patchId` names it, and `transform` is where the object sits in
  // its scan, which the editor sends for an undo of its first move. It is checked as an object patch's move is.
  const rawObjectTransform = (parseJsonObject(text) ?? {})['transform']
  const objectTransformProblem = patchTransformProblem('object', rawObjectTransform)
  if (objectTransformProblem) return c.json({ error: objectTransformProblem }, 400)
  const objectTransform = cleanTransform(rawObjectTransform)
  try {
    const { world, value } = await updateWorld(slug, (world) => {
      const stamp = {
        patchId: `patch-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
        actorId: actor?.memberId ?? caller.accountId ?? 'local-editor',
        createdAt: new Date().toISOString(),
      }
      if (namesObjectPatch(world.editPatches, request.patchId)) {
        const plan = planObjectRevert(world, { patchId: request.patchId!, transform: objectTransform })
        if (!plan.ok) throw new PlacementRefused(plan.status, plan.message)
        const patch: EditPatch = { ...plan.patch, ...stamp }
        stampPatchRevision(world, patch)
        world.editPatches.push(patch)
        return { patch, reverted: plan.reverted.patchId }
      }
      const plan = planRevert(world, { scanId: request.scanId, patchId: request.patchId })
      if (!plan.ok) throw new PlacementRefused(plan.status, plan.message)
      const patch = buildRevertPatch(world.worldId, plan, stamp)
      stampPatchRevision(world, patch)
      world.editPatches.push(patch)
      applyPatchToWorld(world, patch)
      return { patch, reverted: plan.target.patchId, restoredTo: plan.restoredTo }
    }, { create: false })
    announcePatch(world, value.patch)
    return c.json({ ok: true, ...value, revision: value.patch.revision, world: redactWorldForCaller(listedWorld(world), caller) })
  } catch (error) {
    if (error instanceof PlacementRefused) return c.json({ error: error.message }, error.status)
    throw error
  }
})

// "Match to neighbour" (G22): the place-register comparison of the two scans the body names, answered at once and stored
// nowhere (server/register/neighbour_match.ts). The answer is the first half of a move, so the caller is held to the patch
// route's checks; and a search is seconds of the one thread every route shares, so one runs at a time.
const neighbourMatchGate = createNeighbourMatchGate()
app.post('/worlds/:slug/neighbour-match', async (c) => {
  const authWorld = await findWorld(c.req.param('slug'))
  if (!authWorld) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, authWorld, 'editor')
  if (denied) return denied
  const text = await readTextCapped(c.req.raw, NEIGHBOUR_MATCH_MAX_BYTES)
  if (text === null) return c.json({ error: `The request is over ${NEIGHBOUR_MATCH_MAX_BYTES} bytes.` }, 413)
  if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
  const parsed = parseNeighbourMatchRequest(text)
  if (!parsed.ok) return c.json({ error: parsed.message }, 400)
  if (!neighbourMatchGate.tryEnter()) {
    c.header('Retry-After', String(NEIGHBOUR_MATCH_RETRY_AFTER_S))
    return c.json({ error: NEIGHBOUR_MATCH_BUSY, code: 'match-busy' }, 503)
  }
  try {
    const reply = await answerNeighbourMatch(listedWorld(authWorld), parsed.request, { readScanGlbBytes: scanGlbBytesForExport })
    return c.json(reply.body, reply.status)
  } finally {
    neighbourMatchGate.leave()
  }
})

// A scan's pose on Earth, read and saved by the editor's map placement editor (TAM-8, server/world/scan_geo_routes.ts), and its
// name and notes (TAM-9, server/world/scan_details.ts). Both write the patch log under the world's lock, as the patches route does,
// and neither finds a scan whose deletion has been asked for (C-01), as GET /worlds/:slug no longer lists one. A save is told
// to the world's open editors as the patches route's is (TAM-7), so each reads it and draws it.
const scanRouteAccess = async (c: Context, world: WorldProject, role: 'viewer' | 'editor') => {
  const { caller, denied } = await worldAccess(c, world, role, role === 'viewer' ? { allowAnonymous: true } : {})
  return { denied, actorId: caller.member?.memberId ?? caller.accountId ?? 'local-editor' }
}
registerScanGeoRoutes(app, {
  findWorld,
  access: scanRouteAccess,
  updateWorld: (slug, mutate) => updateWorld(slug, mutate, { create: false }),
  readTextCapped,
  maxBodyBytes: PLACE_JSON_MAX_BYTES,
  maxRadiusM: WORLD_SCAN_MAX_RADIUS_M,
  scanIsBeingDeleted,
  announcePatch,
})
registerScanDetailsRoutes(app, {
  findWorld,
  access: scanRouteAccess,
  updateWorld: (slug, mutate) => updateWorld(slug, mutate, { create: false }),
  readTextCapped,
  maxBodyBytes: PLACE_JSON_MAX_BYTES,
  scanIsBeingDeleted,
  announcePatch,
})

// ── Place review comments ───────────────────────────────────────────────────
// Comments intentionally have their own immutable collection rather than being
// overloaded into EditPatch notes. A commenter may review a scan without being
// able to alter geometry, processing, or semantic source data.
app.get('/worlds/:slug/comments', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer', { allowAnonymous: true })
  if (denied) return denied
  return c.json([...(world.comments ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
})

app.post('/worlds/:slug/comments', async (c) => {
  const slug = c.req.param('slug')
  const authWorld = await findWorld(slug)
  if (!authWorld) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, authWorld, 'commenter')
  if (denied) return denied
  const actor = caller.member
  const body = await jsonBody(c) as Partial<ReviewComment>
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (!text) return c.json({ error: 'Comment text is required' }, 400)
  if (text.length > 4_000) return c.json({ error: 'Comment must be 4,000 characters or fewer' }, 400)
  const scanId = objectKey(body.scanId) ?? null
  const thingId = objectKey(body.thingId) ?? null
  const areaId = objectKey(body.areaId) ?? null
  if (scanId && !authWorld.scans.some(scan => scan.scanId === scanId)) {
    return c.json({ error: 'Scan not found in this Place' }, 404)
  }
  if (thingId && !authWorld.things.some(thing => thing.thingId === thingId)) {
    return c.json({ error: 'Thing not found in this Place' }, 404)
  }
  const { value: comment } = await updateWorld(slug, (world) => {
    const comment: ReviewComment = {
      commentId: `comment-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      worldId: world.worldId,
      body: text,
      scanId,
      thingId,
      areaId,
      actorId: actor?.memberId ?? caller.accountId ?? 'local-commenter',
      actorRole: actor?.role ?? caller.account ?? 'local',
      createdAt: new Date().toISOString(),
    }
    ;(world.comments ??= []).push(comment)
    return comment
  }, { create: false })
  return c.json(comment, 201)
})

async function reconstructionFingerprint(scan: ScanManifest, world: WorldProject) {
  if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || isDerivedScanFile(scan.filename)) return null
  if (!scan.sessionId || whatOfScanIsBeingDeleted(scan)) return null
  const dir = await resolveSessionDirFor(scan.sessionId)
  if (!dir) return null
  const meta = await readScanSidecar(scan.filename)
  if (!await currentReconstructionSource(world, scan, meta, dir)) return null
  const log = dir + '/keyframes.jsonl'
  const stat = await fs.lstat(log).catch(() => null)
  if (!stat?.isFile() || stat.size > 32 * 1024 ** 2) return null
  const rows = await fs.readFile(log,'utf8')
  return { frames:rows.split('\n').filter(Boolean).length, key:createHash('sha256')
    .update(JSON.stringify([world.worldId,world.projectId,scan.scanId,scan.sessionId,scan.filename,scan.localToWorld,meta])).update(rows).digest('hex') }
}

// Opt-in compute credentials are separate from read-only MCP access.
if (process.env.SCAN_RECONSTRUCTION_GRANTS === '1') {
  app.route('/worlds', reconstructionGrants({
    get: findWorld,
    scope: process.env.SCAN_COMPUTE_DIR ? 'configured compute pool' : 'configured server workers',
    edit: async (slug, mutate) => (await updateWorld(slug, mutate, {create:false})).value,
    fingerprint: reconstructionFingerprint,
    queue: (world, type, scanId) => findOrCreateWorldJob(world,type,scanId,
      type === 'splat-train' ? {evalHoldout:true} : undefined),
    start: completeJobSoon,
    cancel: async (slug, id) => {
      await worldJobPump.stop(id, new Error('Reconstruction cancelled.'))
      await commitWorldJob(slug, id, () => null)
    },
  }))
}

// A room replay is two ordinary full exports with separately acknowledged events. Only this
// path may mint a pair request. A generic job cannot attach operator-supplied geometry.
async function reviewRoom(world: WorldProject, selection: VisitSelection, requester?: Context) {
  const ids = [selection.earlierScan, selection.laterScan]
  const pair = world.scans.filter(scan => ids.includes(scan.scanId))
  if (pair.length !== 2 || !world.projectId || pair.some(s => !safeScanName(s.filename))) return null
  const owners = await Promise.all(pair.map(async s => ownerFromRecord(await scanOwnershipRecord(s.filename))))
  if (SESSION_GUARD_ON || owners.some(Boolean)) {
    if (!owners[0] || !owners[1] || owners[0].sub !== owners[1].sub) return null
    if (requester && !isOwnedBy(owners[0], await requestOwner(requester))) return null
  }
  const source = createFilePlaceSource({
    worldsDir: WORLDS_DIR, scansDir: SCANS_DIR, findWorld: readSavedScene,
    canRead: async current => current.worldId === world.worldId && current.shareSlug === world.shareSlug &&
      JSON.stringify(current.localFrame) === JSON.stringify(world.localFrame) &&
      JSON.stringify(current.georeference) === JSON.stringify(world.georeference),
    sessionDir: resolveSessionDirFor, readPlaces: () => readRegistry(PROJECTS_FILE),
    presentedTokens: [], beingDeleted: whatOfScanIsBeingDeleted,
  })
  const inputs = await source.scans(world)
  const reviewed = reviewedVisits(world, inputs, await source.areas(world), selection)
  if (!reviewed) return null
  const stillFiled = async () => {
    const places = await readRegistry(PROJECTS_FILE)
    const place = places?.find(p => p.projectId === world.projectId)
    const rooms = place?.areas?.filter(a => a.areaId === reviewed.earlier.areaId)
    return !!place && rooms?.length === 1 && rooms[0]?.kind === 'room' &&
      rooms[0].name.trim() === reviewed.earlier.room &&
      frameIdOf(place.spatialFrame) === pair[0]?.calibrationFrameId
  }
  if (!await stillFiled()) return null
  const files = async () => Promise.all(pair.map(async scan => {
    const file = await exportFileStat(SCANS_DIR + '/' + scan.filename)
    return file && exportFileGeneration(file)
  }))
  const generations = await files()
  if (generations.some(v => !v)) return null
  const roomReview = createHash('sha256').update(JSON.stringify([
    reviewed.review, owners.map(o => o?.sub), generations, memoryPushCfg.baseUrl, memoryPushCfg.sourceSystem,
  ])).digest('hex')
  const check = async () => {
    if (!await source.observationsCurrent?.(world, inputs) || !await stillFiled() ||
        JSON.stringify(generations) !== JSON.stringify(await files())) {
      throw new Error('Visits changed. Review them again.')
    }
  }
  await check()
  // A connected room history can grow without invalidating older pairs
  // when a different scan is edited or the Memory destination changes.
  const homeRevision = createHash('sha256').update(JSON.stringify([reviewed.pairId, generations])).digest('hex')
  return { ...reviewed, roomReview, homeRevision, check }
}

async function reviewedMemoryDelivery(slug: string, scan: ScanManifest, payload: WorldJob['payload']) {
  const { memoryMode: _mode, ...request } = payload ?? {}
  const selection = roomReviewRequest.parse(request)
  const world = await readSavedScene(slug)
  const review = world && await reviewRoom(world, selection)
  const visit = review && [review.earlier, review.later].find(v => v.scanId === scan.scanId)
  if (!review || review.roomReview !== selection.roomReview || !visit || visit.sessionId !== scan.sessionId ||
      visit.areaId !== scan.areaId) throw new Error('The reviewed room changed. Compare both visits again before sending.')
  return { visit, pairId: review.pairId, check: review.check }
}

// Explicit Scan-only links. Keep account grants independent of the full Memory upload.
app.post('/worlds/:slug/visit-comparison/history', async c => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  if (!slug || safeSlug(slug) !== slug || c.req.query('token') !== undefined ||
      !isJsonContentType(c.req.raw.headers.get('Content-Type'))) return c.json({error:'Invalid request.'}, 400)
  const owner = await requestOwner(c)
  if (!owner || !SESSION_GUARD_ON) return c.json({error:'Sign in to use private history.'}, 403)
  const text = await readTextCapped(c.req.raw, 65536).catch(() => null)
  const parsed = homeRequest.safeParse(parseVisitRequest(text ?? ''))
  if (!parsed.success) return c.json({error:'Choose visits from the current Place.'}, 400)
  const changed = {error:'Check your own aligned visits and compare again.'}
  try {
    return await withWorldLock(slug, async () => {
      const world = await readSavedScene(slug)
      if (!world) return c.json(WORLD_NOT_FOUND, 404)
      const allowed = async () => {
        const {caller, denied} = await worldAccess(c, world, 'editor')
        return !denied && (caller.account === 'editor' || caller.account === 'owner') &&
          isOwnedBy(owner, await requestOwner(c))
      }
      if (!await allowed()) return c.json({error:'Sign in to use private history.'}, 403)
      const result = await homeHistory(world, owner.sub, parsed.data, async selection => {
        const review = await reviewRoom(world, selection, c)
        if (!review) return null
        const sources = world.scans.filter(scan =>
          scan.scanId === selection.earlierScan || scan.scanId === selection.laterScan)
        return { ...review, check: async () => {
          await review.check()
          for (const scan of sources) {
            const current = ownerFromRecord(await scanOwnershipRecord(scan.filename))
            if (!isOwnedBy(current, owner)) throw new Error('Visit ownership changed.')
          }
        } }
      })
      if (!result || !await allowed()) return c.json(changed, 409)
      if (result.write) await writeWorldUnlocked(world)
      return c.json(result.data)
    })
  } catch {
    return c.json(changed, 409)
  }
})

app.post('/worlds/:slug/visit-comparison/memory', async c => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  if (c.req.query('token') !== undefined || !isJsonContentType(c.req.raw.headers.get('Content-Type'))) {
    return c.json({error:'Use an authenticated JSON request.'}, 400)
  }
  const raw = await readTextCapped(c.req.raw, 4096).catch(() => null)
  let body: unknown
  try { body = JSON.parse(raw ?? '') } catch { return c.json({error:'Use a JSON request.'}, 400) }
  const request = roomReviewRequest.safeParse(body)
  if (!request.success) return c.json({error:'Choose and review two visits.'}, 400)
  const world = await readSavedScene(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const canSend = async (w: WorldProject) => {
    const { caller, denied } = await worldAccess(c, w, 'editor')
    const role = heldRole(caller)
    return !denied && (role === 'editor' || role === 'owner')
  }
  if (!await canSend(world)) return c.json({error:'Sign in as the editor who captured these scans.'}, 403)
  if (!memoryPushCfg.enabled) return c.json({error:'Connect Companion Memory on the Hub first.'}, 503)
  const selection = request.data
  const stale = {error:'Use two of your own aligned walks in the same room. Run Understand, check the matches and compare again.'}
  const preview = await reviewRoom(world, selection, c)
  if (!preview) return c.json(stale, 409)
  if (!selection.roomReview) {
    return c.json({ roomReview: preview.roomReview, room: preview.earlier.room, simulated: preview.earlier.simulated,
      originAccuracyM: preview.originAccuracyM, earlier: preview.earlier.objects.length, later: preview.later.objects.length, shared: preview.shared })
  }
  if (preview.roomReview !== selection.roomReview) return c.json(stale, 409)
  const {value: receipts} = await updateWorld(slug, async current => {
    if (!await canSend(current)) return null
    const approved = await reviewRoom(current, selection, c)
    if (!approved || approved.roomReview !== selection.roomReview) return null
    return [approved.earlier, approved.later].map(visit => {
      const full = jobQueueIsFull(current.jobs, j => isLostWorldJob(j, worldJobPump))
      const queued = findOrCreateWorldJob(current, 'memory-push', visit.scanId, {memoryMode:'room-visit', ...selection})
      if (queued.created && full) throw new JobQueueFullError()
      return {jobId:queued.job.jobId, scanId:visit.scanId, revision:visit.revision}
    })
  }, { create:false })
  if (!receipts) return c.json(stale, 409)
  for (const receipt of receipts) await completeJobSoon(slug, receipt.jobId)
  return c.json({receipts}, 202)
})

app.get('/worlds/:slug/jobs', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer', { allowAnonymous: true })
  if (denied) return denied
  // A job stored before commitWorldJob cut every job's server paths keeps them in the file: they are cut here too.
  return c.json(world.jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(jobWithoutServerPaths))
})

app.post('/worlds/:slug/jobs', async (c) => {
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  // Checked before anything is stored: the payload lives in the world file every read parses (F-11, job_request.ts).
  const request = parseJobRequest(await jsonBody(c))
  if (!request.ok) return c.json({ error: request.error }, request.status)
  const { type, scanId, payload } = request
  // The purge works on the whole server's camera frames, not on one world's scans, so it is queued in the default world only.
  if (type === 'keyframe-purge' && safeSlug(slug) !== 'default') {
    return c.json({ error: 'keyframe-purge is queued in the default world only' }, 400)
  }
  // F-04: on an install without strict world auth a request with no token may queue a job, as it always could, except
  // one that sends data off this server or deletes it. Strict auth already asks every job for an editor token.
  const editorOrBetter = caller.member !== null && ROLE_RANK[caller.member.role] >= ROLE_RANK.editor
  if (!WORLD_STRICT_AUTH && jobNeedsCredential(type, payload) && !editorOrBetter && !caller.session) {
    return c.json({ error: credentialRequiredMessage(type) }, 401)
  }
  // A job that works on one scan names a scan of this world, found as its runner finds it (scanForJob). One that names
  // none is refused before it is stored, where it would have waited only to fail. A whole-world job ignores the scan the
  // editor sends with it (FN-148), so that one is not checked.
  const target = scanId !== undefined && scanIdIsTarget(type) ? scanForJob({ scanId }, world) : null
  if (scanId !== undefined && scanIdIsTarget(type) && !target) {
    return c.json({ error: 'Scan not found' }, 404)
  }
  // A job on one scan works on that scan's data: a Memory push sends it off this server, and most jobs write its layers.
  // So with sign-in on it is the scan's owner's to start, as deleting the scan is (madeByAnotherAccount), whatever role a
  // link or the account holds on the Place. A link with no session names no account, so it starts none on a scan that
  // records one. Asked before anything is stored.
  if (target && await madeByAnotherAccount(c, () => scanOwnershipRecord(target.filename))) {
    return c.json({ error: 'Only the owner of this scan can start a job on it.', code: 'other-account' }, 403)
  }
  const { value: queued } = await updateWorld(slug, (world) => {
    // Counted under the world's lock, so requests sent together cannot all pass. A request that a waiting job already
    // does is answered with that job; a new one past the bound is thrown, before updateWorld writes (job_request.ts).
    // A job nothing will run is not counted, as findOrCreateWorldJob does not hand one back.
    const full = jobQueueIsFull(world.jobs, (job) => isLostWorldJob(job, worldJobPump))
    const queued = findOrCreateWorldJob(world, type, scanId, payload)
    if (queued.created && full) throw new JobQueueFullError()
    return queued
  }, { create: false })
  await completeJobSoon(slug, queued.job.jobId)
  // A request for what is already waiting is answered with that job, and says so: the payload on it is the one it was
  // queued with. Another prompt, model or keyframe is another job (dedupeKeyFor), so it does what was asked, not other
  // work: the same, or for a wall-only alignment check a photo check, which compares the walls first (waitingKeyFor).
  return c.json(queued.created ? queued.job : { ...queued.job, deduped: true }, 202)
})

/**
 * Whether a yes to sending a Place's scans to Memory by themselves covers what a push does now (server/memory_keep.ts). The
 * server has one Memory for all its accounts, which files everything under the person whose key the server holds. So with
 * sign-in on only the server's owner may say yes, for the scans the owner made. The others send their own by hand. With
 * sign-in off nobody can tell whose a scan is, so a yes that was for one account's scans no longer covers what goes.
 */
const MEMORY_KEEP_RULE: KeepRule = {
  to: memoryId(memoryPushCfg),
  allowed: (account) => scanAuthCfg.enabled ? isOwnerEmail(scanAuthCfg, account?.email) : !account,
}

/** The account that asks for it. None while sign-in is off, also not one whose session is left from when it was on. */
const keepCaller = async (c: Context): Promise<ScanOwner | null> => scanAuthCfg.enabled ? await requestOwner(c) : null

/** What of a Place's scans is not in its world, for the version Memory would get of each now. */
async function readKeptScans(world: WorldProject, scans: readonly ScanManifest[] = world.scans): Promise<KeptScans & { read(scan: ScanManifest): boolean }> {
  const sidecars = new Map<string, Record<string, unknown> | null>()
  const owners = new Map<string, Record<string, unknown> | null | 'unknown'>()
  const made = new Map<string, string[]>()
  const place = world.projectId ? (await loadProjects().catch(() => [])).find((project) => project.projectId === world.projectId) : null
  let sessions: Promise<SessionIndex> | undefined
  const index = () => sessions ??= loadSessionIndex(SESSIONS_DIR, { forOwnership: true })
  for (const scan of scans) {
    const { filename } = scan
    sidecars.set(filename, await readScanSidecar(filename))
    // A walk's own 3D file is made later too, by its solve (_runColmapPosesJob).
    const files = await Promise.all([...(isFileBackedScan(scan) ? [] : ['.glb']), ...MADE_LATER].map(async (suffix) => {
      const stat = await fs.stat(`${SCANS_DIR}/${filename.replace(/\.glb$/i, '')}${suffix}`).catch(() => null)
      return stat ? [`${suffix} ${stat.size} ${Math.floor(stat.mtimeMs)}`] : []
    }))
    made.set(filename, files.flat())
    if (SESSION_GUARD_ON) owners.set(filename, await scanOwnershipRecord(filename, index).catch(() => 'unknown' as const))
  }
  return {
    read: (scan) => sidecars.has(scan.filename),
    sidecar: (scan) => sidecars.get(scan.filename) ?? null,
    made: (scan) => made.get(scan.filename) ?? [],
    room: (scan) => place?.areas?.find((area) => area.areaId === scan.areaId)?.name ?? null,
    owner: (scan) => owners.get(scan.filename) ?? null,
  }
}

/**
 * Queues a push of each scan that is due in a Place where a person said yes to it (server/memory_keep.ts). Returns how many.
 * The files are read before the world's lock is taken (ADR 0004), and what is due is decided under it.
 */
async function keepMemory(slug: string): Promise<number> {
  if (!memoryPushCfg.enabled) return 0
  const before = await findWorld(slug)
  if (!before || !keepHolds(before.memoryKeep, MEMORY_KEEP_RULE)) return 0
  const kept = await readKeptScans(before)
  // An upload's own job is filed under `default`, whichever Place the scan is in (enqueueOptimizeScanJob).
  const uploads = safeSlug(slug) === 'default' ? [] : (await loadWorld('default')).jobs.filter((job) => job.type === 'optimize-scan')
  const { value: queued } = await updateWorld(slug, (world) =>
    scansDue(world, {
      ...MEMORY_KEEP_RULE,
      ...kept,
      elsewhere: uploads,
      // A scan that came in since is not known here. The job that brought it asks again when it ends.
      going: (scan) => !kept.read(scan) || scanIsBeingDeleted(scan.filename) ||
        (!!scan.sessionId && sessionIsBeingDeleted(scan.sessionId)),
      lost: (job) => isLostWorldJob(job, worldJobPump),
      accounts: SESSION_GUARD_ON,
    }).flatMap(({ scan, version }) => {
      if (jobQueueIsFull(world.jobs, (job) => isLostWorldJob(job, worldJobPump))) return []
      const { job, created } = findOrCreateWorldJob(world, 'memory-push', scan.scanId, { [KEEP_VERSION]: version })
      return created ? [job.jobId] : []
    }), { create: false })
  for (const jobId of queued) await completeJobSoon(slug, jobId)
  return queued.length
}

/** The next try of each Place whose scans Memory did not take. */
const keepRetries = new KeepRetries((slug) => {
  keepMemory(slug).catch((error) => console.error(`[memory-keep] could not send the scans of ${slug}: ${errorMessage(error)}`))
})

/** At boot: what a stopped server or a Memory that was away left unsent. */
async function keepMemoryOnBoot(): Promise<void> {
  if (!memoryPushCfg.enabled) return
  for (const name of await fs.readdir(WORLDS_DIR).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue
    try {
      const world = JSON.parse(await fs.readFile(`${WORLDS_DIR}/${name}`, 'utf8')) as WorldProject | null
      if (world?.memoryKeep) await keepMemory(name.replace(/\.json$/, ''))
    } catch (error) {
      console.error(`[memory-keep] could not read ${name}: ${errorMessage(error)}`)
    }
  }
}

/** After a job: notes a push that arrived, or sends what the job left ready. A push starts none, so a failed one can't loop. */
async function keepMemoryAfter(slug: string, jobId: string): Promise<void> {
  try {
    const world = await findWorld(slug)
    const job = world?.jobs.find((row) => row.jobId === jobId)
    if (job?.type === 'optimize-scan') {
      // Filed under `default`: the scan it readied may be in a Place, which is asked by its own world.
      const place = scanProjectId(await readScanSidecar(asString(job.payload?.['filename']) ?? '') ?? {})
      if (place && projectWorldSlug(place) !== slug) await keepMemory(projectWorldSlug(place))
    }
    if (!world?.memoryKeep) return
    if (job?.type !== 'memory-push') await keepMemory(slug)
    else if (job.status === 'failed' && job.payload?.[KEEP_VERSION] !== undefined) keepRetries.failed(slug)
    else if (noteSent(world, job)) {
      await updateWorld(slug, (current) => {
        const ended = current.jobs.find((row) => row.jobId === jobId)
        if (ended && current.memoryKeep?.at === world.memoryKeep?.at) noteSent(current, ended)
      }, { create: false })
      if (job.scanId && world.memoryKeep.retryFiles?.[job.scanId]) keepRetries.failed(slug)
      else keepRetries.arrived(slug)
    }
  } catch (error) {
    // The scan is kept here either way, and the next job of the Place asks again.
    console.error(`[memory-keep] could not send the scans of ${slug}: ${errorMessage(error)}`)
  }
}

const MEMORY_KEEP_OWNER_ONLY = 'Only the owner of this server can have scans sent to its Companion Memory by themselves.'

/**
 * Whether this Place's scans go to Memory by themselves, and how many went as they are now (`keepCounts`). `again` is when a
 * yes was said that no longer covers what goes: nothing goes until a person says it again.
 */
app.get('/worlds/:slug/memory-keep', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  const by = await keepCaller(c)
  if (!MEMORY_KEEP_RULE.allowed(by)) return c.json({ error: MEMORY_KEEP_OWNER_ONLY }, 403)
  const keep = world.memoryKeep
  // With no Memory connected nothing goes, and a yes is still there to take back.
  const on = keepHolds(keep, memoryPushCfg.enabled ? MEMORY_KEEP_RULE : { ...MEMORY_KEEP_RULE, to: keep?.to ?? '' })
  return c.json({ on, again: on ? null : keep?.at ?? null, ...keepCounts(world, await readKeptScans(world), by) })
})

/** Turns that on or off. On sends the scans the Place has now too. It needs what a push asked for by hand needs (F-04). */
app.post('/worlds/:slug/memory-keep', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { caller, denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  const editorOrBetter = caller.member !== null && ROLE_RANK[caller.member.role] >= ROLE_RANK.editor
  if (!WORLD_STRICT_AUTH && !editorOrBetter && !caller.session) {
    return c.json({ error: credentialRequiredMessage('memory-push') }, 401)
  }
  const by = await keepCaller(c)
  if (!MEMORY_KEEP_RULE.allowed(by)) return c.json({ error: MEMORY_KEEP_OWNER_ONLY }, 403)
  const asked = await jsonBody(c) as Record<string, unknown> | null
  const on = asked?.['on']
  if (typeof on !== 'boolean') return c.json({ error: 'on must be true or false.' }, 400)
  if (on && !memoryPushCfg.enabled) return c.json({ error: MEMORY_PUSH_REMEDIATION }, 503)
  if (on && asked?.['terms'] !== MEMORY_KEEP_TERMS) {
    return c.json({ error: 'Update Companion Scan first. This version does not say everything that goes to Companion Memory.' }, 409)
  }
  await updateWorld(slug, (current) => {
    if (!on) {
      delete current.memoryKeep
      // Cancel queued work. A running job checks the grant again before each request.
      for (const job of current.jobs) {
        if (job.status === 'queued' && job.payload?.[KEEP_VERSION] !== undefined) markJobFailed(job, 'Sending to Memory was turned off.')
      }
    }
    // Said again for the same Memory, it keeps what was sent. Another Memory has none of it.
    else if (!keepHolds(current.memoryKeep, MEMORY_KEEP_RULE) || current.memoryKeep?.by?.sub !== by?.sub) {
      const { to } = MEMORY_KEEP_RULE
      const { sent, incomplete } = current.memoryKeep?.to === to ? current.memoryKeep : { sent: {}, incomplete: {} }
      current.memoryKeep = { by, at: new Date().toISOString(), terms: MEMORY_KEEP_TERMS, to, sent, incomplete }
    }
  }, { create: false })
  return c.json({ on, queued: on ? await keepMemory(slug) : 0 })
})

app.get('/worlds/:slug/frames/:scanId', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  // A scan's frames are its data, so a frame needs the world's token. Anonymous viewing, with sign-in off, covers the
  // world itself.
  const { denied } = await worldAccess(c, world, 'viewer')
  if (denied) return denied
  const scan = world.scans.find(s => s.scanId === c.req.param('scanId'))
  // A scan whose deletion has been asked for, or whose frames are being deleted, has none to show (server/scan_deletion.ts).
  // Nor has a scan filed under another Place, for a caller that reads its photos by this world's token, which opens none
  // of them (readsPhotosByWorldToken).
  if (!scan || scanIsBeingDeleted(scan.filename) || (scan.sessionId && sessionIsBeingDeleted(scan.sessionId))
    || (await readsPhotosByWorldToken(c) && !(await rowFiledUnderWorldPlace(world, scan)))) {
    return c.json({ error: 'Scan not found' }, 404)
  }
  // A limit that is not a number is no limit at all, not every keyframe line: it gets the default (FN-123).
  const askedLimit = Number(c.req.query('limit')?.trim() || NaN)
  // With none asked, every frame a session can hold.
  const limit = Number.isFinite(askedLimit)
    ? Math.min(MAX_KEYFRAMES_PER_SESSION, Math.max(1, Math.floor(askedLimit)))
    : MAX_KEYFRAMES_PER_SESSION
  const { frames, total } = await frameObservationsForScan(scan, limit)
  return c.json({
    scanId: scan.scanId,
    sessionId: scan.sessionId,
    count: frames.length,
    total,
    truncated: frames.length < total,
    frames,
  })
})

/** The inventory's rows for a world: each scan's sidecar and keyframe log are read for it, and nothing is written. */
async function inventoryRows(world: WorldProject): Promise<InventoryRow[]> {
  const scans = await Promise.all(world.scans.map(async (scan) => ({
    scan,
    detections: readSidecarDetections((await readScanSidecar(scan.filename))?.['detections']),
    frames: (await frameObservationsForScan(scan, MAX_KEYFRAMES_PER_SESSION)).frames,
  })))
  return buildInventory(world, scans)
}

// The Place's physical inventory (server/inventory.ts): one row per thing, with the name and Companion Memory category a
// person set in the editor (else the scan's), where it is, and the keyframes that show it. `?format=csv` gives a
// spreadsheet. It reads each scan's sidecar and keyframe log and writes nothing. A row names photos by the keyframe
// route, so it is scan data: a viewer's token, as for the frames route above.
app.get('/worlds/:slug/inventory', async (c) => {
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer')
  if (denied) return denied
  // A link's token reads the scans filed under its own Place (readsPhotosByWorldToken).
  const rows = await inventoryRows(await worldForPhotoReader(c, world))
  const headers = { 'Cache-Control': 'private, no-store' }
  if (c.req.query('format') === 'csv') {
    // A spreadsheet opens a photo by its whole address: the one a browser reaches this server at (clientBaseUrl).
    return new Response(inventoryCsv(rows, clientBaseUrl(c)), {
      headers: {
        ...headers,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeSlug(slug)}-inventory.csv"`,
      },
    })
  }
  return c.json({ schemaVersion: INVENTORY_SCHEMA_VERSION, worldId: world.worldId, count: rows.length, rows }, 200, headers)
})

// The Place, or the room of the scan `?scan=` names, as Markdown to keep (server/world/place_summary.ts): its rooms, when
// they were scanned and the things in them, read from what the inventory reads. Scan data, so the inventory's rule.
app.get('/worlds/:slug/summary.md', async (c) => {
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer')
  if (denied) return denied
  const place = world.projectId ? (await loadProjects()).find((project) => project.projectId === world.projectId) : undefined
  const scanId = c.req.query('scan') || null
  // A link's token reads the scans filed under its own Place (readsPhotosByWorldToken).
  const read = await worldForPhotoReader(c, world)
  const summary = placeSummary({
    placeName: place?.name ?? world.name,
    areas: place?.areas ?? [],
    scans: read.scans,
    things: await inventoryRows(read),
    scanId,
  })
  if (summary === null) return c.json({ error: 'Scan not found' }, 404)
  return new Response(summary, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeSlug(slug)}${scanId ? `-${safeSlug(scanId)}` : ''}-summary.md"`,
      'Cache-Control': 'private, no-store',
    },
  })
})

// The file the export-world job built: every scan's decoded geometry, each detection's photo crop and
// every Thing's position. That is scan data, not the world record, so it follows the rule the frames
// route follows: a viewer's token wherever strict world auth is on (sign-in on, WORLD_STRICT_AUTH=1 or
// SCAN_REQUIRE_AUTH=1), and no token only on an install that is open by design. Anonymous viewing, with sign-in off,
// covers GET /worlds/:slug, not this. Do not add `allowAnonymous` here: once sign-in is on (or SCAN_REQUIRE_AUTH=1),
// /scans/*.glb needs a Companion session, and the session guard on /worlds covers only the exact path, not
// /worlds/:slug/..., so an anonymous export would be the one way round it (tests/unit/server/export_route_guard.test.ts).
app.get('/worlds/:slug/export.glb', async (c) => {
  const slug = c.req.param('slug')
  const world = await findWorld(slug)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'viewer')
  if (denied) return denied
  // The deletion of a scan removes the exports that hold it before it answers, also when it has to wait for a job, but a job
  // that read the scan first can still write one: so while a scan the world lists is being deleted, none is served (C-01).
  if (world.scans.some((scan) => scanIsBeingDeleted(scan.filename))) {
    return c.json({ error: 'World export is not available while a scan is being removed from this world. Try again shortly.' }, 404)
  }
  const requested = c.req.query('jobId')
  const jobs = world.jobs.filter(job => job.type === 'export-world' && job.status === 'completed')
  const job = requested === undefined
    ? jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    : jobs.find(job => job.jobId === requested)
  const build = job?.artifacts?.find(artifact => artifact.type === 'world-glb')?.metadata
  if (world.sceneGraph && job && build?.sceneRevision !== world.sceneGraph.revision) {
    return c.json({ error: 'The saved graph changed. Run export-world again to get the current GLB.' }, 409)
  }
  // One file is shared by every generation of the Place. An orphan or a legacy export cannot
  // prove it still belongs here after a private scan has moved, even for an unpinned link.
  if (!build?.['sourceRevision'] || !build['sha256']) {
    if (requested === undefined && !await exportFileStat(worldExportPath(slug)).catch(() => null)) {
      return c.json({ error: 'World export has not been built. Queue an export-world job for this world first.' }, 404)
    }
    return c.json({ error: 'This export is no longer current. Build the Place again.' }, 409)
  }
  const file = await fileBody(worldExportPath(slug))
  if (!file) return c.json({ error: 'World export has not been built. Queue an export-world job for this world first.' }, 404)
  const revision = await exportSourceRevision(world, job?.payload?.['includeLayers'] === true).catch(() => null)
  if (!revision || build['sourceRevision'] !== revision) {
    return c.json({ error: 'This export is no longer current. Build the Place again.' }, 409)
  }
  if (build['sha256'] !== await exportDigest(worldExportPath(slug), file)) {
    return c.json({ error: 'Another export replaced this file. Build the Place again.' }, 409)
  }
  // Sent as it is read, as a scan's GLB is.
  return new Response(file.stream(), {
    headers: {
      'Content-Type': 'model/gltf-binary',
      'Content-Length': String(file.stat.size),
      'Content-Disposition': `attachment; filename="${safeSlug(slug)}.world.glb"`,
      // Behind the world's token, so no shared cache may keep it. The same as GET /scans/:filename.
      'Cache-Control': 'private, no-store',
    },
  })
})

async function exportTagsForScan(scan: ScanManifest): Promise<ScanTags> {
  const empty = { capture: [], candidates: [], summary: {}, warnings: ['Tag evidence unavailable.'] }
  if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb')) return empty
  try {
    return await readScanTags(SCANS_DIR + '/' + scan.filename.slice(0, -4), scan, scan.sessionId && sessionIsBeingDeleted(scan.sessionId) ? null : sessionDir(scan.sessionId))
  } catch (error) {
    console.warn('[scan tags]', error)
    return empty
  }
}

// Resolve the same visible nodes as a tagged download, one GLB at a time. A candidate never supplies
// its own frame, world, identity or Earth coordinates. A scan moving between Places is excluded here too.
// The editor's routes load two graphs at once. The agent server's query_scene_graph has its own single slot, so an
// agent key that loops it is answered busy and never takes the editor's.
const graphReaders = createIngestSlots(2)
const agentGraphReaders = createIngestSlots(1)
async function loadSceneInput(world: WorldProject, readers = graphReaders) {
  const giveBack = readers.take()
  if (!giveBack) throw new SceneGraphError(503, 'Another graph is loading. Retry shortly.')
  try {
    const tags: SceneTag[] = []
    const scans: ScanManifest[] = []
    const available = async (scan: ScanManifest) => {
      if (!safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || whatOfScanIsBeingDeleted(scan)) return false
      const meta = await readScanSidecar(scan.filename)
      return belongsToWorldProject(world.projectId ?? null, scanProjectId(meta ?? {}))
    }
    for (const scan of world.scans) {
      if (!(await available(scan))) continue
      const bytes = await scanGlbBytesForExport(scan.filename)
      if (!bytes) continue
      const evidence = await exportTagsForScan(scan)
      const {doc} = await composeWorldDocument(world, new Map([[scan.scanId, await readScanGlb(bytes)]]), {
        onlyScanId: scan.scanId, tags: new Map([[scan.scanId, evidence]]), graphInputOnly: true,
      })
      scans.push(scan)
      for (const tag of collectSceneTags(doc, world, evidence)) tags.push(tag)
    }
    for (const scan of scans) if (!(await available(scan))) throw new SceneGraphError(409, 'Scan membership changed. Reload the scene.')
    return {world: {...world,scans},tags}
  } finally { giveBack() }
}

/** What a request that is not the owner's is told on a server with sign-in off, where nobody is given the owner's link. */
const PUBLISH_NEEDS_SIGN_IN = 'Publishing needs sign-in, which is off on this server.'
/** What a member or account below the owner is told, with sign-in on, in place of the role check's own words. */
const PUBLISH_NEEDS_OWNER = "Only the Place's owner can publish it to Memory."

// A distinct endpoint keeps older Scan servers from treating a narrow request as a full publication.
app.post('/worlds/:slug/scene-graph/publish', c => publishScene(c,false))
app.post('/worlds/:slug/scene-graph/publish-observation', c => publishScene(c,true))
async function publishScene(c:Context, single:boolean):Promise<Response> {
  c.header('Cache-Control','private, no-store')
  const world = await findWorld(c.req.param('slug')!)
  if (!world) return c.json(WORLD_NOT_FOUND,404)
  const body = await jsonBody(c) as Record<string, unknown> | null
  try {
    return await withWorldLock(world.shareSlug,async () => {
      const current = await readWorldUnlocked(world.shareSlug,false)
      const {caller,denied} = await worldAccess(c,current,'owner')
      // With sign-in off nothing hands out a Place's owner link (shareableRoles). So a request that is not the owner's
      // gets the same 403 saying that publishing needs sign-in, instead of being sent to an owner nobody can be. An owner
      // token still publishes. A request with no token on a strict install, or with a token no member holds, is refused
      // as before.
      if (!signInEnabled(scanAuthCfg) && heldRole(caller) !== 'owner' && !caller.invalid && denied?.status !== 401) {
        return c.json({error:PUBLISH_NEEDS_SIGN_IN},403)
      }
      // A role below the owner's hears that in words ("owner capability required" is the role check's). A token no member
      // holds, or none on a strict install, is refused as before.
      const role = heldRole(caller)
      if (denied?.status === 403 && role && !caller.invalid) return c.json({error:PUBLISH_NEEDS_OWNER,role},403)
      if (denied) return denied
      if (role !== 'owner') return c.json({error:PUBLISH_NEEDS_OWNER},403)
      if (!memoryPushCfg.enabled) return c.json({error:'Connect Companion Memory on the Hub first.'},503)
      const input = await loadSceneInput(current)
      const graph = projectSceneGraph(input.world,input.tags,true)
      if (body?.['expectedRevision'] !== graph.revision || body?.['expectedVersion'] !== graph.version)
        return c.json({error:'Place changed. Refresh and review before publishing.'},409)
      const evidence = []
      const geometry = new Set(input.world.scans.map(scan => scan.scanId))
      // A photo-only session has a manifest and sidecar but no GLB. Its retained
      // frame detections can only enter the separate, unpositioned sightings set.
      for (const scan of current.scans) {
        const sessionOnly = !geometry.has(scan.scanId)
        if (sessionOnly && (!sessionDir(scan.sessionId) || scan.filename !== scan.sessionId + '.glb' ||
          !safeScanName(scan.filename) || whatOfScanIsBeingDeleted(scan))) continue
        const meta = await readScanSidecar(scan.filename)
        if (sessionOnly && (meta?.['source'] !== 'quest-passthrough' || meta['sessionId'] !== scan.sessionId ||
          !belongsToWorldProject(current.projectId ?? null,scanProjectId(meta)))) continue
        if (!meta || whatOfScanIsBeingDeleted(scan) || !belongsToWorldProject(current.projectId??null,scanProjectId(meta)))
          return c.json({error:'Scan changed. Refresh and review.'},409)
        const dir = meta['source'] === 'quest-passthrough' && await resolveSessionDirFor(scan.sessionId)
        // Apply the same two-way session, owner and filing checks as the MCP evidence reader.
        if (dir && !await photoSessionMatches(dir, scan, meta)) {
          return c.json({ error: 'Photo evidence changed. Refresh and review.' }, 409)
        }
        const log = dir ? await questFrameSnapshot(dir,MAX_KEYFRAMES_PER_SESSION) : null
        const files = dir ? await fs.readdir(dir).catch(()=>[]) : []
        evidence.push({scanId:scan.scanId,simulated:meta['simulated']===true,capturedAt:scan.capturedAt??null,
          frames:retainedFrameTags(log ? {...meta,frameTags:log.frameTags}:meta,scan.sessionId,files)})
      }
      if (!single && body && 'observation' in body) return c.json({error:'Use the single observation endpoint.'},400)
      const snapshot = single
        ? observationSnapshot(input.world,graph,evidence,body?.['observation'])
        : spaceSnapshot(input.world,graph,evidence,input.tags)
      if (!snapshot) return c.json({error:'Check the selected observation and review its name and room.'},409)
      if (!current.memorySpace) {
        current.memorySpace = {source:crypto.randomUUID(),revision:0}
        // Persist the idempotency key before making a request whose reply could be lost.
        await writeWorldUnlocked(current)
      }
      const ref = single ? observationSource(current.memorySpace,snapshot) : current.memorySpace
      const receipt = await publishSpace(memoryPushCfg,ref,snapshot).catch(()=>null)
      if (receipt === 'conflict') return c.json({error:'Memory has a different revision or the Place was removed. Check Memory.'},409)
      if (receipt === 'unsupported') return c.json({error:'The connected Memory can\'t take Places yet. Update Companion Memory, then publish again.'},502)
      if (!receipt || receipt === 'rejected') return c.json({error:'Publication unconfirmed. Check the Memory connection and capture permission, then retry.'},502)
      if (!single) {
        current.memorySpace = {...current.memorySpace,...receipt}
        await writeWorldUnlocked(current)
      }
      return c.json({...receipt,objects:snapshot.objects.length,sightings:snapshot.sightings.length,simulated:snapshot.simulated})
    })
  } catch (error) {
    if (error instanceof SceneGraphError) return c.json({error:error.message},error.status)
    throw error
  }
}

app.get('/worlds/:slug/scene-graph', sceneGraphRequest)
app.post('/worlds/:slug/scene-graph', sceneGraphRequest)
async function sceneGraphRequest(c: Context): Promise<Response> {
  c.header('Cache-Control', 'private, no-store')
  const write = c.req.method === 'POST'
  const world = await findWorld(c.req.param('slug')!)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const {denied} = await worldAccess(c, world, write ? 'editor' : 'viewer')
  if (denied) return denied
  const patch = write ? await jsonBody(c) : null
  const id = c.req.query('id')
  const limit = c.req.query('limit')
  if (limit !== undefined && (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 500))
    return c.json({error: 'Limit must be between 1 and 500.'},400)
  try {
    // Keep the snapshot and write in the same lock as the patch log. A stale editor receives 409.
    if (write) return await withWorldLock(world.shareSlug, async () => {
      const current = await readWorldUnlocked(world.shareSlug, false)
      const access = await worldAccess(c, current, 'editor')
      if (access.denied) return access.denied
      const input = await loadSceneInput(current)
      const graph = projectSceneGraph(input.world,input.tags)
      const state = editSceneGraph(graph, current.sceneGraph, patch)
      current.sceneGraph = state
      const next = projectSceneGraph({...input.world, sceneGraph:state},input.tags,true)
      await writeWorldUnlocked(current)
      broadcast({ type: EVENT.SCENE_GRAPH_CHANGED, worldId: current.worldId, revision: state.revision }, scopeOfWorld(current))
      return c.json(next)
    })
    const input = await loadSceneInput(world)
    const graph = projectSceneGraph(input.world,input.tags,true)
    if (c.req.query('projection') === 'compass') return c.json(compassFeatures(graph))
    const query = {id, scanId:c.req.query('scanId'), label:c.req.query('label'), relation:c.req.query('relation'),
      limit:limit ? Number(limit) : undefined}
    const result = Object.values(query).some(v=>v!==undefined) ? querySceneGraph(graph,query) : graph
    return c.json(id ? {...result, neighbors:sceneNeighbors(graph,id)} : result)
  } catch (error) {
    if (error instanceof SceneGraphError) return c.json({error:error.message},error.status)
    throw error
  }
}

// A one-scan owner check, independent of the published OpenVPS map and never an automatic fallback.
if (process.env.VPS_RGBD_PYTHON) app.post('/worlds/:slug/scans/:scanId/localize', async c => {
  c.header('Cache-Control', 'private, no-store')
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'owner', { requireToken:true })
  if (denied) return denied
  const scan = world.scans.find(s => s.scanId === c.req.param('scanId'))
  if (!scan?.sessionId || !safeScanName(scan.filename) || whatOfScanIsBeingDeleted(scan) ||
      !belongsToWorldProject(world.projectId ?? null, scanProjectId(await readScanSidecar(scan.filename) ?? {}))) {
    return c.json({error:'Scan unavailable'},404)
  }
  const raw = await readTextCapped(c.req.raw, UPLOAD_MAX_FRAME_BYTES)
  if (raw === null) return c.json({error:'Query too large.'},413)
  let q: VpsQuery
  try { q = JSON.parse(raw) } catch { return c.json({error:'Invalid JSON.'},400) }
  const problem = queryProblem(q,true)
  if (problem) return c.json({error:problem},400)
  const session = await resolveSessionDirFor(scan.sessionId)
  if (!session || scaleKindOfScan(scan)==='arbitrary' || whatOfScanIsBeingDeleted(scan)) return c.json({error:'Need a metric RGB-D session.'},409)
  try {
    const result = await locateInScan(process.env.VPS_RGBD_PYTHON!, session, scan, world, q, c.req.raw.signal)
    if (result.outcome==='busy') return c.json({error:'A localization is in progress.'},429)
    const current = await findWorld(world.shareSlug)
    const row = current?.scans.find(s => s.scanId === scan.scanId)
    if (!current || !row || row.sessionId !== scan.sessionId || whatOfScanIsBeingDeleted(row) ||
        current.georefVersion !== world.georefVersion || current.projectId !== world.projectId ||
        JSON.stringify(row) !== JSON.stringify(scan) || JSON.stringify(current.editPatches) !== JSON.stringify(world.editPatches) ||
        JSON.stringify(current.originGeoPose) !== JSON.stringify(world.originGeoPose) ||
        (await worldAccess(c,current,'owner',{requireToken:true})).denied) {
      return c.json({outcome:'refused', reason:'stale-revision', requestId:result.requestId})
    }
    return c.json(result)
  } catch {
    return c.json({error:'Check the RGB-D worker and at least two registered views from a single epoch.'},422)
  }
})

// Only the editor choosing a source tag needs this list. No pictures, paths or camera poses.
app.get('/worlds/:slug/scans/:scanId/mesh-inputs', async (c) => {
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  const scan = world.scans.find(s => s.scanId === c.req.param('scanId'))
  if (!scan || !safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || scanIsBeingDeleted(scan.filename) ||
      !belongsToWorldProject(world.projectId ?? null, scanProjectId(await readScanSidecar(scan.filename) ?? {}))) {
    return c.json({error: 'Scan unavailable'}, 404)
  }
  const inputs = meshInputs(await exportTagsForScan(scan)).map(({objectId, label, views, view}) =>
    ({objectId, label, views, keyframe: view.file, bboxPx: view.bboxPx}))
  c.header('Cache-Control', 'private, no-store')
  return c.json({engines: meshEngines(), inputs})
})

/**
 * The areas of the Place `projectId` names, as GET /projects serves them: a scan with no name of its own is named after its room.
 * A Places registry that cannot be read names no room, as the world's read and the Memory snapshot have it, so the file still goes.
 */
async function placeAreasOf(projectId: string): Promise<readonly PlaceArea[] | undefined> {
  const projects = await loadProjects().catch(() => null)
  return projects?.find((project) => project.projectId === projectId)?.areas
}

// Both local workers require an owning session, not a shared world link or an agent credential.
// Repeat the lookup before returning private output, including the fallback for legacy, unowned scans.
async function stillOwnsScan(c: Context, filename: string, accountId: string | undefined) {
  const current = await accountOf(c)
  if (!current || current.id !== accountId) return false
  const record = await scanOwnershipRecord(filename)
  return isOwnedBy(ownerFromRecord(record), current.owner) || (record?.owner === undefined && current.role === 'owner')
}

const photoReviews = createIngestSlots(1)
app.post('/worlds/:slug/scans/:scanId/photo-review', async c => {
  c.header('Cache-Control', 'private, no-store')
  const account = await accountOf(c)
  if (!account) return c.json({ error: 'Photo review requires the scan owner.' }, 403)
  const world = await findWorld(c.req.param('slug'))
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, 'editor')
  if (denied) return denied
  const scan = world.scans.find(s => s.scanId === c.req.param('scanId'))
  if (!scan || !safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || scanIsBeingDeleted(scan.filename) ||
      !belongsToWorldProject(world.projectId ?? null, scanProjectId(await readScanSidecar(scan.filename) ?? {}))) {
    return c.json({ error: 'Scan unavailable' }, 404)
  }
  if (!(await stillOwnsScan(c, scan.filename, account.id))) return c.json({ error: 'Photo review requires the scan owner.' }, 403)
  if (!isJsonContentType(c.req.header('content-type'))) return c.json(NOT_JSON_BODY, 415)
  // Reserve before reading any image bytes. Never queue or persist a private photo.
  const release = photoReviews.take()
  if (!release) return c.json({ error: 'Photo review is busy. Try again shortly.' }, 503, { 'Retry-After': '15' })
  try {
    const revision = await exportSourceRevision(world, false)
    if (!revision) return c.json({ error: 'Scan changed' }, 409)
    const result = await reviewPhotos(c.req.raw)
    if ('error' in result) return c.json({ error: result.error }, result.status)
    const latest = await findWorld(c.req.param('slug'))
    if (!latest || scanIsBeingDeleted(scan.filename) || !(await stillOwnsScan(c, scan.filename, account.id)) ||
        (await worldAccess(c, latest, 'editor')).denied || revision !== await exportSourceRevision(latest, false)) {
      return c.json({ error: 'Scan changed' }, 409)
    }
    return c.json(result.report)
  } finally {
    release()
  }
})

// The GeoJSON and both GLBs use the same resolved, edited object centres.
app.get('/worlds/:slug/scans/:scanId/tagged.glb', taggedDownload)
// No anonymous, member-link or agent-credential execution. A request cannot supply a file, binary, script or operation.
app.get('/worlds/:slug/scans/:scanId/blender-status', taggedDownload)
app.post('/worlds/:slug/scans/:scanId/blender.zip', taggedDownload)
app.get('/worlds/:slug/scans/:scanId/objects.geojson', taggedDownload)
async function taggedDownload(c: Context) {
  const status = c.req.path.endsWith('/blender-status')
  const blender = status || c.req.method === 'POST'
  const binary = process.env.SCAN_BLENDER_BIN
  const account = blender && binary ? await accountOf(c) : null
  const unavailable = () => status
    ? c.json({ enabled: false }, 200, { 'Cache-Control': 'private, no-store' })
    : c.json({ error: 'Blender export unavailable' }, 403)
  if (blender && (!account || !binary || resolve(binary) !== binary)) return unavailable()
  const world = await findWorld(c.req.param('slug')!)
  if (!world) return c.json(WORLD_NOT_FOUND, 404)
  const { denied } = await worldAccess(c, world, blender ? 'editor' : 'viewer')
  if (denied) return denied
  const scan = world.scans.find(s => s.scanId === c.req.param('scanId'))
  if (!scan || !safeScanName(scan.filename) || !scan.filename.endsWith('.glb') || scanIsBeingDeleted(scan.filename) ||
      !belongsToWorldProject(world.projectId ?? null, scanProjectId(await readScanSidecar(scan.filename) ?? {}))) {
    return c.json({ error: 'Scan unavailable' }, 404)
  }
  const ownsScan = () => stillOwnsScan(c, scan.filename, account?.id)
  if (blender && !(await ownsScan())) return unavailable()
  if (status) {
    const enabled = await fs.access(binary!, fs.constants.X_OK).then(() => fs.stat(binary!)).then(stat => stat.isFile(), () => false)
    return c.json({ enabled }, 200, { 'Cache-Control': 'private, no-store' })
  }
  if (blender) {
    const text = await readTextCapped(c.req.raw, 128)
    if (text === null) return c.json({ error: 'Unexpected Blender options' }, 413)
    if (!sentAsJson(c.req.raw, text)) return c.json(NOT_JSON_BODY, 415)
    const body = parseJsonObject(text)
    if (!body || Object.keys(body).length) return c.json({ error: 'No Blender options accepted' }, 400)
  }
  const revision = blender ? await exportSourceRevision(world, false) : null
  if (blender && !revision) return c.json({error:'Scan changed'},409)
  const geojson = c.req.path.endsWith('/objects.geojson')
  const includeGeoPose = !blender && (geojson || c.req.query('includeGeoPose') === '1')
  // The Place's rooms, so the GLB's node is named as the Place export names it (exportScanName).
  const areas = world.projectId ? await placeAreasOf(world.projectId) : null
  return buildTagDownload(c, async () => {
    // Older optimized artifacts can contain normalized categorical IDs.
    // Always start a Blender exchange from the original, full-precision upload.
    const bytes = blender
      ? await (await import('./blender/worker.ts')).limitedFile(SCANS_DIR + '/' + scan.filename).catch(() => null)
      : await scanGlbBytesForExport(scan.filename)
    if (!bytes && blender) return c.json({error:'Requires a readable GLB up to 128 MiB'},422)
    if (!bytes) return c.json({ error: 'This scan has no GLB yet.' }, 404)
    const tags = await exportTagsForScan(scan)
    const inputs = new Map([[scan.scanId, await readScanGlb(bytes)]])
    const options = {onlyScanId:scan.scanId, tags:new Map([[scan.scanId,tags]]), includeGeoPose, areas}
    if (geojson) {
      const {doc} = await composeWorldDocument(world,inputs,options)
      if (scanIsBeingDeleted(scan.filename)) return c.json({error:'Scan unavailable'},404)
      const features = doc.getRoot().listNodes().flatMap(n => {
        const e = n.getExtras()
        if (e.scanId !== scan.scanId || typeof e.objectId !== 'string' || !e.scanPosition || typeof e.label !== 'string') return []
        const point = e.earthPosition as import('../src/world/scan-geo.ts').EarthPoint | undefined
        if (!point) return []
        const coordinates = [point.lng,point.lat]
        if (point.height?.datum === 'ellipsoid') coordinates.push(point.height.heightM)
        return [{type:'Feature',id:e.objectId,geometry:{type:'Point',coordinates},
          properties:{label:e.label,objectId:e.objectId,scanId:scan.scanId,thingId:e.thingId,sceneNodeId:e.sceneNodeId,sceneState:e.sceneState,earthPosition:point,
            reviewRequired:e.reviewRequired,confidence:e.confidence,scanPosition:e.scanPosition}}]
      })
      if (!features.length) return c.json({error:'No located tags. Place this scan on the map and check its tags.'},409)
      return new Response(JSON.stringify({type:'FeatureCollection',features}),{headers:{
        'Content-Type':'application/geo+json','Cache-Control':'private, no-store',
        'Content-Disposition':attachmentDisposition(scanDownloadName(scan,'geojson')),
      }})
    }
    const result = await composeWorldExport(world,inputs,options)
    if (scanIsBeingDeleted(scan.filename) || !(await fs.stat(SCANS_DIR + '/' + scan.filename).catch(() => null))) {
      return c.json({ error: 'Scan unavailable' }, 404)
    }
    if (blender) {
      const { blenderArchive } = await import('./blender/worker.ts')
      const archive = await blenderArchive(result.bytes, binary!, c.req.raw.signal)
      if (!archive) return c.json({error:'Blender is busy'}, 503, {'Retry-After':'15'})
      const latest = await findWorld(c.req.param('slug')!)
      if (!latest || scanIsBeingDeleted(scan.filename) || !(await ownsScan()) ||
          (await worldAccess(c, latest, 'editor')).denied || revision !== await exportSourceRevision(latest, false)) {
        return c.json({error:'Scan changed'},409)
      }
      return new Response(new Uint8Array(archive), {headers:{
        'Content-Type':'application/zip', 'Cache-Control':'private, no-store',
        'Content-Disposition': attachmentDisposition('scan-blender.zip'),
      }})
    }
    return new Response(new Uint8Array(result.bytes), { headers: {
      'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, no-store',
      // Named after the scan, as the editor's link names it: a browser saves under this name (server/download_name.ts).
      'Content-Disposition': attachmentDisposition(scanDownloadName(scan, includeGeoPose ? 'located.glb' : 'tagged.glb')),
    } })
  })
}

// The files of a Place's scans (server/world/place_scan_files.ts), under the export's rule above: a viewer's token wherever
// strict world auth is on, and no token only on an install that is open by design. They are the files GET /scans/... serves,
// which need a Companion session once sign-in is on, and an agent's key is a member token of the world, never a session:
// get_3d_model gives the GLB's path here instead (server/agent_mcp/place_source.ts). Only a scan the world lists and that is
// filed under its Place (for a world that is no Place's, under none) is served, which is the rule the agent's reads keep, so
// another Place's scan that a world's file still lists is not.
registerPlaceScanFileRoutes(app, {
  findWorld,
  worldNotFound: WORLD_NOT_FOUND,
  viewerDenial: async (c, world) => (await worldAccess(c, world, 'viewer')).denied,
  safeName: safeScanName,
  filedUnderPlace: scanFiledUnderWorldPlace,
  scanIsBeingDeleted,
  glb: scanGlbResponse,
  artifact: servedScanArtifact,
  optimizationManifest: servedOptimizationManifest,
  layers: servedScanLayers,
  sequenceFrame: servedScanFolderFile,
})

// A summary is kept with the capture session it describes, so it goes when that session or its scan does, and when
// every scan is cleared (server/scan_summaries.ts, F-08). One that names no server session (a plain export) is kept
// apart, in unlinked/, as it was always accepted: only clear-all removes it. Refusing it is owner decision 4.
app.post('/upload-summary', async (c) => {
  console.log('[server] /upload-summary route triggered')
  // Read before the upload, as POST /upload-scan reads it (LOGIN-08).
  const caller = SESSION_GUARD_ON ? await requestOwner(c) : null
  const form = await readFormDataCapped(c.req.raw, UPLOAD_MAX_SUMMARY_BYTES)
  if (!form) return c.json({ error: `summary exceeds ${UPLOAD_MAX_SUMMARY_BYTES} bytes`, maxBytes: UPLOAD_MAX_SUMMARY_BYTES }, 413)
  const file = form.get('file')
  if (!file || !(file instanceof File)) {
    console.warn('[server] /upload-summary: Missing file field')
    return c.json({ error: 'Missing file field (expected .md)' }, 400)
  }
  // A summary is kept under the walk it names and goes when that walk is deleted (scan_summaries.ts). So only the walk's
  // owner names it, as for a scan (POST /upload-scan). The scanner has downloaded the summary before it sends this copy
  // (src/export/summary.ts), so a refusal loses nothing on the phone.
  const namedWalk = form.get('sessionId')
  if (typeof namedWalk === 'string' && await madeByAnotherAccount(c, () => sessionRecordOf(namedWalk), caller)) {
    return c.json({ error: 'Only the owner of this walk can add a summary to it.' }, 403)
  }
  try {
    const stored = await storeSummary({
      summariesDir: SUMMARIES_DIR,
      sessionId: form.get('sessionId'),
      originalName: file.name,
      text: await file.text(),
    })
    console.log(`[summary] Saved ${stored.filename}${stored.sessionId ? '' : ' (no session: unlinked)'}`)
    return c.json(stored)
  } catch (err) {
    console.error('[summary upload error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

// ── Scan processing ───────────────────────────────────────────────────────────

async function findFilenameBySessionId(sessionId: string): Promise<string | null> {
  if (!sessionId) return null
  try {
    for (const entry of await fs.readdir(SCANS_DIR, { withFileTypes: true })) {
      // A job's manifest beside a scan names its session too, and is not the scan's record.
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.endsWith('.manifest.json')) continue
      try {
        const raw = await fs.readFile(`${SCANS_DIR}/${entry.name}`, 'utf8')
        const meta = JSON.parse(raw) as Record<string, unknown>
        if (meta['sessionId'] === sessionId) {
          return entry.name.replace(/\.json$/, '.glb')
        }
      } catch { /* ignore parse error for single file */ }
    }
  } catch (err) {
    console.error('[server] Error scanning directory for sessionId:', err)
  }
  return null
}

app.post('/process-scan', async (c) => {
  const body = await jsonBody(c) as {
    filename?: string
    action?: string
    sessionId?: string
  }
  const { filename = '', action = '', sessionId = '' } = body

  if (!action) return c.json({ error: 'Missing action' }, 400)
  // Not echoed: the action is the request's own text, up to the body's cap.
  if (!PROCESS_SCAN_ACTIONS.has(action)) {
    return c.json({ error: `Unknown action. Supported actions: ${[...PROCESS_SCAN_ACTIONS.keys()].join(', ')}.` }, 400)
  }

  let targetFilename = filename
  if (!targetFilename && sessionId) {
    const found = await findFilenameBySessionId(sessionId)
    if (found) {
      targetFilename = found
      console.log(`[process] Found target file by sessionId="${escapeControlChars(sessionId)}": ${escapeControlChars(targetFilename)}`)
    }
  }

  // No fallback to the newest scan on the server: that was anyone's scan, from any Place (F-30). A request that names
  // no scan, or a session no scan was made from, is refused.
  if (!targetFilename) {
    console.warn(`[process] Rejecting process-scan: no scan named for action="${escapeControlChars(action)}"`)
    return c.json({ error: 'Name the scan: send its filename, or the sessionId it was captured in. Export a scan first if there is none.' }, 400)
  }

  // The name is kept in the job the action is recorded as, in its world's file, so it must be a scan this server stores,
  // checked as POST /scans/:filename/optimize checks one: its GLB, or for a scan made from a capture session, which may
  // have no GLB yet, its sidecar. Anything else is refused here, before a world is read or written.
  const scanName = typeof targetFilename === 'string' ? safeScanName(targetFilename) : null
  if (!scanName || !scanName.endsWith('.glb') || isDerivedScanFile(scanName)) {
    return c.json({ error: 'Invalid filename' }, 400)
  }
  if (!isStoredFile(scanName) && !isStoredFile(scanName.replace(/\.glb$/, '.json'))) {
    return c.json({ error: 'Scan not found' }, 404)
  }

  // Read stored metadata (.json companion file saved alongside .glb)
  let meta: Record<string, unknown> = {}
  try {
    const raw = await fs.readFile(scanMetaPath(scanName), 'utf8')
    meta = JSON.parse(raw) as Record<string, unknown>
  } catch { /* no metadata file — use empty object */ }

  const labels = (meta['labels'] as string[] | undefined) ?? []
  const detCount = (meta['detectionCount'] as number | undefined) ?? labels.length

  let result = ''

  switch (action) {
    case 'object-count': {
      const freq = new Map<string, number>()
      for (const lbl of labels) freq.set(lbl, (freq.get(lbl) ?? 0) + 1)
      const rows = [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([lbl, n]) => `  • ${lbl}: ${n}`)
        .join('\n')
      result = detCount > 0
        ? `Found ${detCount} object${detCount === 1 ? '' : 's'}:\n${rows}`
        : 'No objects detected in this scan.'
      break
    }

    case 'scene-description': {
      if (labels.length === 0) {
        result = 'No detected objects. Scan appears empty or was not processed with inference enabled.'
      } else {
        const unique = [...new Set(labels.map(l => l.toLowerCase()))]
        const listStr = unique.slice(0, -1).join(', ') + (unique.length > 1 ? `, and ${unique.at(-1)}` : unique[0])
        result = `This room scan contains ${detCount} detected object${detCount === 1 ? '' : 's'}, including: ${listStr}.\n\nScanned session: ${sessionId || filename || '(unknown)'}.\nExported: ${new Date((meta['exportedAt'] as string | undefined) ?? Date.now()).toLocaleString()}.`
      }
      break
    }

    case 'floor-plan': {
      // Generate a simple ASCII floor plan from detection positions in metadata.
      // For a richer plan the client should pass bounding-box data.
      if (labels.length === 0) {
        result = 'No object positions available for floor-plan generation. Export a scan with detections first.'
      } else {
        const unique = [...new Set(labels)]
        result = `Floor Plan — ${unique.length} object type${unique.length === 1 ? '' : 's'} detected:\n\n`
        result += unique.map((l, i) => `  [${i + 1}] ${l}`).join('\n')
        result += '\n\nNote: Upload a scan with world-position metadata for a spatial floor plan SVG.'
      }
      break
    }

    case 'mesh-cleanup':
      result = `Mesh Cleanup Recommendations:\n\n  • Remove isolated point clusters (< 50 points)\n  • Voxel downsample to 3 cm resolution for file-size reduction\n  • Smooth SLAM feature noise with a 5-pass Laplacian filter\n  • Fill floor-plane gaps using alpha-shape reconstruction\n\nApply these steps server-side with Open3D or CloudCompare, or export the .glb to Blender's "Mesh > Clean Up" tools.`
      break

    case 'room-segment':
      result = `Room Segmentation Suggestions:\n\n  • Dominant floor region detected — single contiguous room likely.\n  • For multi-room isolation: cluster SLAM points by elevation band, then apply 2D connected-component labelling on the XZ projection.\n  • Doorway detection: look for gaps (< 1 m) in vertical SLAM density at floor level.\n\nTip: scan each room separately for best per-room GLB accuracy.`
      break
  }

  console.log(`[process] action=${escapeControlChars(action)} file=${escapeControlChars(scanName)}`)
  const jobId = await enqueueLegacyProcessJob(action, scanName).catch((err) => {
    console.error('[process] queue bridge failed:', err)
    return null
  })
  return c.json({ action, result, jobId, processedAt: new Date().toISOString() })
})

// ── Project management (in-memory, persisted to projects.json) ────────────────

type ProjectRecord = Project

const DEFAULT_PROJECT: ProjectRecord = {
  projectId: 'proj-default',
  name: 'Unassigned',
  createdAt: 0,
  updatedAt: 0,
  floors: [{ floorId: 'floor-default', name: 'Ground Floor', level: 0, rooms: [] }],
  areas: [{ areaId: 'area-default', name: 'Unassigned', kind: 'site', parentAreaId: null }],
}

// By default in a folder of its own in the worlds folder, which a container keeps (server/places_file.ts). One an earlier
// build left in the app folder is moved there now, before anything reads it.
const PLACES_FILE = await resolvePlacesFile({ configured: process.env.PROJECTS_FILE, worldsDir: WORLDS_DIR })
if (PLACES_FILE.note) (PLACES_FILE.warn ? console.warn : console.log)(`[projects] ${PLACES_FILE.note}`)
const PROJECTS_FILE = PLACES_FILE.path
let projectMutationQueue: Promise<void> = Promise.resolve()

/** Reject missing parents and loops before persisting the cross-Place tree. */
function projectHierarchyError(
  projects: ProjectRecord[],
  projectId: string,
  parentProjectId: string | null | undefined,
): string | null {
  if (!parentProjectId) return null
  if (parentProjectId === projectId) return 'A Place cannot contain itself.'

  const byId = new Map(projects.map(project => [project.projectId, project]))
  let cursor = parentProjectId
  const visited = new Set<string>()
  while (cursor) {
    if (cursor === projectId) return 'A Place cannot be linked below one of its descendants.'
    if (visited.has(cursor)) return 'The selected parent hierarchy contains a cycle.'
    visited.add(cursor)
    const parent = byId.get(cursor)
    if (!parent) return 'The selected upper-level Place no longer exists.'
    cursor = parent.parentProjectId ?? ''
  }
  return null
}

/**
 * The registry, with the default Place added. Only a missing file is an empty registry. An
 * unreadable or unparsable one throws, so no caller reads it as "no Places yet" and saves over it.
 * A write (`forWrite`) may start from empty when the file is unparsable, because saveProjects keeps a
 * copy of that file before it writes.
 */
async function loadProjects(forWrite = false): Promise<ProjectRecord[]> {
  let projects: ProjectRecord[]
  try {
    projects = (await readRegistry(PROJECTS_FILE)) ?? []
  } catch (err) {
    if (!(forWrite && err instanceof RegistryUnparsableError)) throw err
    projects = []
  }
  if (!projects.some(project => project.projectId === DEFAULT_PROJECT.projectId)) {
    projects.unshift({ ...DEFAULT_PROJECT, floors: DEFAULT_PROJECT.floors.map(floor => ({ ...floor, rooms: [...floor.rooms] })) })
  }
  // Names and addresses as text, so a Place stored with a floor named 5 can still be saved whole (placeBodyError).
  return projects.map((project) => withDerivedAreas(withTextNames(project)))
}

/**
 * Whether the Places registry can be read as a list (a file that is not there is an empty one). `loadProjects(true)`, which every
 * write starts from, reads an unparsable file as an empty list so that the save can keep a copy of it, and from that list every Place
 * reads as one that is not in the registry: a caller that is about to remove what is left of a Place that is gone asks this first.
 */
async function registryIsReadable(): Promise<boolean> {
  try {
    await readRegistry(PROJECTS_FILE)
    return true
  } catch (err) {
    if (err instanceof RegistryUnparsableError) return false
    throw err
  }
}

/**
 * Keeps the previous file as projects.json.bak, and keeps a copy of an unparsable one, before writing. A save that removes a
 * Place (`removesPlace`) does not keep the previous file: it still holds that Place's name, address and location, so the
 * backup is made the registry being saved (server/wp-a-projects.ts), before the registry is replaced. Over a file that cannot be
 * read neither happens: that file is kept aside and the backup, the last registry that could be read, is left as it was, because
 * the registry being saved was built from nothing readable and the one Place such a save can remove is the default Place.
 */
async function saveProjects(projects: ProjectRecord[], removesPlace = false): Promise<void> {
  if (PLACES_FILE.ownFolder) await fs.mkdir(dirname(PROJECTS_FILE), { recursive: true })
  const corruptCopy = await saveRegistry(PROJECTS_FILE, projects, Date.now(), { keepPrevious: !removesPlace })
  if (corruptCopy) console.error(`[projects] registry was unparsable; kept a copy at ${corruptCopy} and saved over it`)
}

async function mutateProjects<T>(
  mutator: (projects: ProjectRecord[]) => { result: T; save: boolean; removesPlace?: boolean } | Promise<{ result: T; save: boolean; removesPlace?: boolean }>,
): Promise<T> {
  const mutation = projectMutationQueue.then(async () => {
    const projects = await loadProjects(true)
    const { result, save, removesPlace } = await mutator(projects)
    if (save) await saveProjects(projects, removesPlace === true)
    return result
  })
  projectMutationQueue = mutation.then(() => undefined, () => undefined)
  return mutation
}

app.get('/projects', async (c) => {
  const projects = await loadProjects()
  projects.sort((a, b) => b.updatedAt - a.updatedAt)
  // What the signed-in account holds on each Place (Project.access), for the phone's place switcher: the owner account
  // owns every Place and the others edit them. With sign-in off no account asks, and nothing is added.
  const account = await accountOf(c)
  if (!account) return c.json(projects)
  const access = { owned: account.role === 'owner', role: account.role }
  return c.json(projects.map((project) => ({ ...project, access })))
})

app.post('/projects', async (c) => {
  const raw = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (raw === null) return c.json({ error: 'Place is too large' }, 413)
  if (!sentAsJson(c.req.raw, raw)) return c.json(NOT_JSON_BODY, 415)
  // An unreadable body counts as an empty one, so it is answered by 'name is required' as before.
  let parsed: unknown = {}
  try {
    parsed = JSON.parse(raw)
  } catch { /* keep the empty body */ }
  const shapeError = placeBodyError(parsed, 'create')
  if (shapeError) return c.json({ error: shapeError }, 400)
  const body = parsed as {
    name?: string
    placeType?: ProjectRecord['placeType']
    placeKind?: ProjectRecord['placeKind']
    parentProjectId?: string | null
    address?: string
    notes?: string
    geoPose?: ProjectRecord['geoPose']
  }
  if (!body.name?.trim()) return c.json({ error: 'name is required' }, 400)
  const name = body.name.trim()
  const created = await mutateProjects<{ project: ProjectRecord | null; error?: string }>((projects) => {
    const hierarchyError = projectHierarchyError(projects, '', body.parentProjectId)
    if (hierarchyError) return { result: { project: null, error: hierarchyError }, save: false }
    const now = Date.now()
    const project: ProjectRecord = {
      projectId: `proj-${now}`,
      name,
      placeType: body.placeType,
      ...(body.placeKind !== undefined ? { placeKind: body.placeKind } : {}),
      parentProjectId: body.parentProjectId ?? null,
      address: body.address,
      notes: body.notes,
      geoPose: body.geoPose,
      createdAt: now,
      updatedAt: now,
      areas: [{ areaId: `area-${now}`, name, kind: 'site', parentAreaId: null }],
      floors: [{ floorId: `floor-${now}`, name: 'Ground Floor', level: 0, rooms: [] }],
    }
    projects.push(project)
    return { result: { project }, save: true }
  })
  if (created.error) return c.json({ error: created.error }, 400)
  return c.json(created.project, 201)
})

app.get('/projects/:id/world', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const projectId = c.req.param('id')
  const project = (await loadProjects()).find(item => item.projectId === projectId)
  if (!project) return c.json({ error: 'Project not found' }, 404)
  const world = await loadProjectWorld(projectId)
  const { caller, denied } = await worldAccess(c, world, 'viewer', { allowAnonymous: true })
  if (denied) return denied
  return c.json(redactWorldForCaller(withBuildsSoon(listedWorld(await worldWithLinks(world, caller))), caller))
})

app.get('/projects/:id', async (c) => {
  const id = c.req.param('id')
  const projects = await loadProjects()
  const project = projects.find(p => p.projectId === id)
  if (!project) return c.json({ error: 'Not found' }, 404)
  return c.json(project)
})

/** The ordinary list intentionally excludes session placeholders. Resolve just this scan, by its canonical id. */
async function fileUnassignedWalk(scanId: string, project: ProjectRecord, destination: QuestDestination, caller: ScanOwner | null): Promise<FilingResult> {
  const missing = { status: 404, error: 'Scan not found' } as const
  const id = scanId.slice('scan-'.length)
  const filename = `${id}.glb`
  const dir = sessionDir(id)
  if (!dir || scanIdFor(filename) !== scanId || destination.projectId === DEFAULT_PROJECT.projectId) return missing
  return withSessionRecordLock(id, async () => {
    if (scanIsBeingDeleted(filename) || sessionIsBeingDeleted(id)) return missing
    const meta = await readScanSidecar(filename)
    if (!meta) return missing
    const recordPath = `${dir}/session.json`
    let record: Record<string, unknown>
    try {
      record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as Record<string, unknown>
    } catch (err) {
      if (isNotFound(err) || err instanceof SyntaxError) return missing
      throw err
    }
    if (!record || typeof record !== 'object') return missing
    // Hold the registry stable until both worlds have been saved. The validated area and floor must still exist.
    return mutateProjects<FilingResult>(async places => {
      if (!places.some(p => p.projectId === project.projectId && p.updatedAt === project.updatedAt)) {
        return { result: { status: 409, error: 'This Place changed. Refresh before filing.' }, save: false }
      }
      const result = await fileQuestSession(id, record, meta, caller, destination, {
        projectSlug: projectWorldSlug,
        readWorld: async (slug, createFor) => {
          try {
            const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
            ensureWorldProjectCollections(world)
            return world
          } catch (err) {
            if (!isNotFound(err)) throw err
            return createFor ? synthesizeWorld(slug, createFor) : null
          }
        },
        writeWorld: writeWorldUnlocked,
        writeSidecar: value => writeJsonAtomic(scanMetaPath(filename), value),
        writeRecord: value => writeJsonAtomic(recordPath, value),
        unavailable: async () => scanIsBeingDeleted(filename) || sessionIsBeingDeleted(id) ||
          await fs.lstat(`${SCANS_DIR}/${filename}`).then(() => true, err => !isNotFound(err)),
        place: (row, next, target) => {
          const stored = { filename, size: 0, uploadedAt: row.capturedAt ?? String(record['finalizedAt']), meta: next }
          const positioned = scanManifestFromStored(stored, target.originGeoPose, target.scans.length, target.shareSlug,
            worldPlacing.context(target, worldOrigin.placeFactsFromWorld(target)))
          return { ...row, ...positioned, status: row.status, name: row.name }
        },
      })
      return { result, save: false }
    })
  })
}

// A move changes two worlds, so it asks for an editor of both: the Place it files the scan in (`project-<id>`), first, and
// the world each scan it moves is filed in now (scanWorldsDenial), once the plan has named them and before any refusal of
// the plan's is answered. An editor of one Place cannot take a scan out of another.
app.patch('/projects/:id/scans/:scanId', async (c) => {
  const projectId = c.req.param('id')
  const scanId = c.req.param('scanId')
  const destinationDenied = await worldEditorDenial(c, projectWorldSlug(projectId))
  if (destinationDenied) return destinationDenied
  const body = await jsonBody(c) as {
    floorId?: string | null
    roomId?: string | null
    areaId?: string | null
    acceptFrameMismatch?: boolean
  }
  const projects = await loadProjects()
  const project = projects.find(p => p.projectId === projectId)
  if (!project) return c.json({ error: 'Project not found' }, 404)
  if (body.floorId && !project.floors.some(floor => floor.floorId === body.floorId)) {
    return c.json({ error: 'Floor not found' }, 404)
  }
  if (body.roomId && !project.floors.some(floor => floor.rooms.some(room => room.roomId === body.roomId))) {
    return c.json({ error: 'Room not found' }, 404)
  }
  if (body.areaId && !(project.areas ?? []).some(area => area.areaId === body.areaId)) {
    return c.json({ error: 'Area not found' }, 404)
  }
  // ADR 0011: a scan that was measured in another frame is not filed here unless the request says it knows; the Place
  // takes the frame, or describes the one the scan names, only once the scan is filed (server/place_moves.ts).
  const plan = await placeMoves.planScanMove(scanId, projectId, body.acceptFrameMismatch === true)
  const destination = { projectId, floorId: body.floorId ?? null, roomId: body.roomId ?? null, areaId: body.areaId ?? null }
  // A walk that is no stored scan yet (fileUnassignedWalk) is `<id>.glb` for `scan-<id>`. Its sidecar names its world.
  const walk = plan.kind === 'none' && scanId.startsWith('scan-') ? safeScanName(`${scanId.slice('scan-'.length)}.glb`) : null
  // Before the frame mismatch's 409 too: its body describes the frame of the Place the scans are in now, and a caller that may
  // not move them is not asked to confirm a move it will be refused.
  const moving = plan.kind === 'none' ? (walk ? [walk] : []) : plan.filenames
  const sourceDenied = await scanWorldsDenial(c, moving)
  if (sourceDenied) return sourceDenied
  if (plan.kind === 'refused') return c.json(plan.body, 409)
  // Read before the move: once the scans are filed, their sidecars name this Place.
  const from = await Promise.all(moving.map((filename) => worldOfStoredScan(filename).catch(() => null)))
  if (plan.kind === 'none') {
    const moved = await fileUnassignedWalk(scanId, project, destination, await requestOwner(c))
    if (moved.status !== 200) return c.json({ error: moved.error }, moved.status)
    broadcastScanFiled(scanId, [scanId], projectId, from)
    return c.json({ ok: true })
  }
  const { filed, failed, handOver } = await rewriteScanProject(new Set(plan.filenames), projectId, destination.floorId, destination.roomId, destination.areaId)
  if (filed.size > 0) {
    await plan.commit()
    // The request can name the scans by a file name or their capture session: each one moved is named by its own id.
    broadcastScanFiled(scanId, [...filed].map(scanIdFor), projectId, from)
  }
  // The scans it did file stay filed: the same request again files the rest.
  if (failed > 0) return c.json({ error: filed.size > 0 ? 'Could not move every scan of this walk. Try again.' : 'Could not move the scan. Try again.' }, 500)
  if (filed.size === 0) return c.json({ error: 'Scan not found' }, 404)
  return c.json({ ok: true, ...handOverAnswer(handOver) })
})

/**
 * Tells the editors of the Place a scan is filed in now that it moved (EVENT.SCAN_FILED), with the id of every scan it
 * moved (`scanIds`). Each world it was in is told too, so an editor with either Place open shows it in its new room without
 * a reload. Each socket is told once (broadcastToWorlds).
 */
function broadcastScanFiled(
  scanId: string,
  scanIds: readonly string[],
  projectId: string,
  from: ReadonlyArray<{ slug: string; projectId: string | null } | null>,
): void {
  const scopes = new Map([[projectWorldSlug(projectId), scopeOfSlug(projectWorldSlug(projectId), projectId)]])
  for (const world of from) if (world && !scopes.has(world.slug)) scopes.set(world.slug, scopeOfSlug(world.slug, world.projectId))
  broadcastToWorlds({ type: EVENT.SCAN_FILED, scanId, scanIds: [...new Set(scanIds)], projectId }, [...scopes.values()])
}

// A calibration may retry its photos after the frame itself was saved. Check
// each independent write before reading the body, even for older Places whose
// reference photos use the route without a frame id.
const requireOriginalAccount: MiddlewareHandler = async (c, next) => {
  if (c.req.header('X-Scan-Owner') !== undefined && !destinationMatches(c, await requestOwner(c))) {
    return c.json({ error: 'Return to the original scan account.' }, 403)
  }
  await next()
}
app.on('PUT', ['/projects/:id', '/projects/:id/spatial-frame'], requireOriginalAccount)
app.on('POST', ['/projects/:id/reference-photos', '/projects/:id/frames/:frameId/reference-photos'], requireOriginalAccount)

app.put('/projects/:id', async (c) => {
  const id = c.req.param('id')
  // An editor of the Place's own world, before the body is read (worldEditorDenial).
  const denied = await worldEditorDenial(c, projectWorldSlug(id))
  if (denied) return denied
  const raw = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (raw === null) return c.json({ error: 'Place is too large' }, 413)
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch { /* handled below */ }
  if (!parsed) return c.json({ error: 'Invalid JSON' }, 400)
  // The whole Place is checked before it is stored. A body without floors would break every later
  // read of the registry, not just this Place.
  const shapeError = placeBodyError(parsed, 'replace')
  if (shapeError) return c.json({ error: shapeError }, 400)
  const body = parsed as ProjectRecord
  // The record the writer read, by its `updatedAt` (TAM-7): `expectedUpdatedAt` in the body or `If-Match: "<updatedAt>"`.
  // Another write since is a 409 with the Place as it is now, as the spatial frame's expectedRevision is. A writer that
  // names none replaces the record as before.
  const expectedUpdatedAt = expectedVersionOf((parsed as Record<string, unknown>)['expectedUpdatedAt'], c.req.header('If-Match'))
  if (expectedUpdatedAt === null) return c.json({ error: 'expectedUpdatedAt must be the updatedAt of the Place this edit was made on' }, 400)
  const updated = await mutateProjects<{ project: ProjectRecord | null; error?: string; current?: ProjectRecord }>((projects) => {
    const idx = projects.findIndex(p => p.projectId === id)
    if (idx === -1) return { result: { project: null }, save: false }
    if (expectedUpdatedAt !== undefined && projects[idx].updatedAt !== expectedUpdatedAt) {
      return { result: { project: null, current: projects[idx] }, save: false }
    }
    const hierarchyError = projectHierarchyError(projects, id, body.parentProjectId)
    if (hierarchyError) return { result: { project: null, error: hierarchyError }, save: false }
    // A stored frame outlives any whole-record body; a body's frame is used only when the Place has none.
    const frameError = adoptedFrameError(parsed as Record<string, unknown>, projects[idx], id)
    if (frameError) return { result: { project: null, error: frameError }, save: false }
    // Only the fields Project declares are stored, so a body cannot write anything the registry does not read.
    // Later than the version it replaces, even in the same millisecond: updatedAt is what the next writer names.
    projects[idx] = placeFromBody(parsed as Record<string, unknown>, id, nextUpdatedAt(projects[idx].updatedAt, Date.now()), projects[idx])
    return { result: { project: projects[idx] }, save: true }
  })
  if (updated.error) return c.json({ error: updated.error }, 400)
  if (updated.current) {
    return c.json({ error: 'This Place was changed by someone else after you opened it. Their version is shown.', current: updated.current }, 409)
  }
  if (!updated.project) return c.json({ error: 'Not found' }, 404)
  // Another editor with this Place open shows the change without a reload: its address, say (EVENT.PLACE_CHANGED).
  broadcast({ type: EVENT.PLACE_CHANGED, projectId: id, updatedAt: updated.project.updatedAt }, scopeOfSlug(projectWorldSlug(id), id))
  return c.json(updated.project)
})

/**
 * Replaces a Place's frame: the only route that does. The body is `{ frame, expectedRevision }`, and the
 * write is accepted only when `expectedRevision` is the revision the Place holds (200 `{ revision, frame }`);
 * otherwise 409 `{ current: { frame, revision } }` and nothing changes. Behind the same guards as the
 * whole-record PUT above: the Companion session guard covers every /projects path.
 */
app.put('/projects/:id/spatial-frame', async (c) => {
  const raw = await readTextCapped(c.req.raw, PLACE_JSON_MAX_BYTES)
  if (raw === null) return c.json({ error: 'Place is too large' }, 413)
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch { /* handled below */ }
  if (!parsed) return c.json({ error: 'Invalid JSON' }, 400)
  const reply = await mutateProjects((projects) => applySpatialFrameWrite(projects, c.req.param('id'), parsed, Date.now()))
  return c.json(reply.body, reply.status)
})

// The Place georeference routes (ADR 0015): behind the `/projects` guard above, like the frame route. The PUT and the DELETE
// ask for an editor of the Place's own world, as PUT /projects/:id does.
registerGeoreferenceRoutes(app, {
  readTextCapped,
  maxBodyBytes: PLACE_JSON_MAX_BYTES,
  mutateProjects,
  loadProjects,
  editorDenial: (c, projectId) => worldEditorDenial(c, projectWorldSlug(projectId)),
  scansOfPlace: async (projectId) => (await listStoredScans()).filter(scan => scanProjectId(scan.meta) === projectId),
  seedHost: { geoPoseFor: geoPoseFromMeta, matrixFor: matrixFromMeta },
})

/**
 * A Place's calibration reference photos (wave 09 ticket 0007).
 *
 * Bytes live on disk beside the scans rather than inside the Place record:
 * `PUT /projects/:id` round-trips the whole record, so base64 photos would
 * bloat every project read and write. The record keeps only the URL.
 *
 * Multipart shape and validation order are copied from
 * `POST /sessions/:id/keyframes` deliberately — same request shape, same
 * failure vocabulary. Path safety follows `sessionDir()`: shape-check the id
 * first, and derive the filename from the validated role rather than trusting
 * anything in the request.
 */
const PROJECT_MEDIA_DIR = process.env.PROJECT_MEDIA_DIR ?? `${SCANS_DIR}/projects`

// ── A Place's visual maps (ADR 0018 decision 3, wave 22 ticket 0004) ─────────
// Each map revision is a record on its Place (`Project.vpsMaps`) and a folder in the Place's own data folder,
// `<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/`. The writers and the deletions are in server/vps/; this hands them
// the registry's step, the Place's world file, that folder and the VPS worker.

/**
 * Runs `mutator` on the Place's own world file (`project-<projectId>`, the world `loadProjectWorld` reads) as the file holds it,
 * under that world's lock, and writes the world back when the mutator says it changed it. A Place whose world has no file has no
 * jobs, and nothing is called or written: a deletion never makes a world. The lock is the one `_dispatchWorldJob` takes to
 * start a job, so a job taken out here cannot start afterwards, and one that has started is seen as running.
 */
async function mutatePlaceWorldFile(projectId: string, mutator: (world: WorldProject) => boolean): Promise<void> {
  const slug = projectWorldSlug(projectId)
  await withWorldLock(slug, async () => {
    let world: WorldProject
    try {
      world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
    } catch (err) {
      if (isNotFound(err)) return
      throw err
    }
    if (mutator(world)) await writeWorldUnlocked(world)
  })
}

const vpsMapDeletion: VpsMapDeletionDeps = {
  mutateProjects,
  loadProjects: () => loadProjects(),
  mutatePlaceWorld: mutatePlaceWorldFile,
  mediaDir: PROJECT_MEDIA_DIR,
  // The VPS worker's client (wave 22 ticket 0001, server/vps/vps_worker.ts), read from VPS_WORKER_URL once at start. With the
  // setting unset no map is ever loaded on a worker, and a deletion says `worker: 'unconfigured'`.
  worker: createVpsWorkerClient(),
}

// Behind the `/projects` guard above. The two writes ask for the Place's owner token on every install, an open one included
// (`worldAccess`'s `requireToken`); the read asks for none, as GET /projects/:id does.
registerVpsMapRoutes(app, {
  readTextCapped,
  maxBodyBytes: PLACE_JSON_MAX_BYTES,
  loadProjects: () => loadProjects(),
  mutateProjects,
  loadProjectWorld,
  worldAccess,
  deletion: vpsMapDeletion,
})

// Legacy shim (FN-110): this pair serves the photos of a Place whose frame has no id, which predates ADR 0011's
// per-frame photos (server/place_frame_routes.ts). It takes photos only for such a Place, and is kept for the phones and
// the Places that still use it.
app.post('/projects/:id/reference-photos', async (c) => {
  const projectId = c.req.param('id')
  const dir = projectMediaDirPath(PROJECT_MEDIA_DIR, projectId)
  if (!dir) return c.json({ error: 'Invalid project id' }, 400)

  const place = (await loadProjects()).find(p => p.projectId === projectId)
  if (!place) return c.json({ error: 'Project not found' }, 404)
  // ADR 0011: once the Place holds a frame that has an id, its photos are kept with that frame (the route below), and the
  // files here belong to the frames written before ids: they are read, and never written over again. A Place whose
  // frame has no id still takes photos here, as the phone's frame code (src/project/frame-sync.ts) sends them.
  if (frameIdOf(place.spatialFrame) !== null) {
    return c.json({
      error: 'This Place keeps the photos of each reference with that reference. Update the app to add photos.',
      code: 'legacy-photos-closed',
    }, 409)
  }

  const form = await readFormDataCapped(c.req.raw, UPLOAD_MAX_FRAME_BYTES)
  if (!form) return c.json({ error: `photo exceeds ${UPLOAD_MAX_FRAME_BYTES} bytes`, maxBytes: UPLOAD_MAX_FRAME_BYTES }, 413)
  const image = form.get('image')
  if (!image || !(image instanceof File)) return c.json({ error: 'Missing image field' }, 400)

  const parsed = parseReferencePhotoMeta(form.get('meta'))
  if ('error' in parsed) return c.json({ error: parsed.error }, 400)
  const meta = parsed.meta

  try {
    const bytes = new Uint8Array(await image.arrayBuffer())
    await fs.mkdir(dir, { recursive: true })
    const name = referencePhotoFileName(meta.role)
    // One filename per role, so re-calibrating a Place replaces its photos
    // rather than accumulating superseded ones nothing references.
    await fs.writeFile(`${dir}/${name}`, bytes)
    await fs.writeFile(`${dir}/reference-photos.json`, JSON.stringify(
        {
          ...(await readReferencePhotoIndex(dir)),
          [meta.role]: { ...meta, file: name, bytes: bytes.byteLength, receivedAt: Date.now() },
        },
        null,
        2,
      ))
    return c.json({ ok: true, role: meta.role, url: referencePhotoUrl(projectId, meta.role) })
  } catch (err) {
    console.error('[project reference-photo error]', err)
    return c.json({ error: 'Internal server error' }, 500)
  }
})

async function readReferencePhotoIndex(dir: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await fs.readFile(`${dir}/reference-photos.json`, 'utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

app.get('/projects/:id/reference-photos/:file', async (c) => {
  const dir = projectMediaDirPath(PROJECT_MEDIA_DIR, c.req.param('id'))
  // An allowlist, not a sanitiser: only the names the POST route can have
  // written resolve at all, so traversal fails by not being on the list.
  const role = roleForReferencePhotoFile(c.req.param('file'))
  if (!dir || !role) return c.json({ error: 'Invalid reference photo path' }, 400)
  try {
    const data = await readBytes(`${dir}/${referencePhotoFileName(role)}`)
    return new Response(data, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch {
    return c.json({ error: 'Reference photo not found' }, 404)
  }
})

// ADR 0011: a Place's frame status, and the photos of each of its frames (server/place_frame_routes.ts).
registerPlaceFrameRoutes(app, { loadProjects, countScansByFrame, mediaDir: PROJECT_MEDIA_DIR, maxPhotoBytes: UPLOAD_MAX_FRAME_BYTES })

// A Place is deleted only when it holds no scan, so its keyframes are never separated from the scan they belong to
// by this route: each scan takes its own camera frames with it when it is deleted (DELETE /scans/:filename). A scan
// made from an upload has no GLB, so it is counted here too. The reference photos and the Place's world (its name,
// address, Things, share tokens and export) are the Place's own and go with it, before its registry entry does, so a
// failure leaves a Place that can be deleted again (server/place_deletion.ts). The save that takes the entry out does not
// keep the registry it replaces as projects.json.bak, which still holds the Place's name, address and location (a registry
// that cannot be read is the exception, see saveProjects).
//
// A Place that is not in the registry may still have a world and reference photos: a merge took the Place out, and its
// world goes with the merge once nothing in it is waiting to be handed over, so one that stayed (something was waiting, or it
// could not be removed), or one an earlier build's merge left, is found here by the Place's id. Only what says it is that
// Place's is removed; the answer is 404 when there is nothing of it.
//
// A Place's visual maps (ADR 0018) go with it: their records with its entry, their files with its folder, and first, before its
// world goes, their queued jobs and their copies on the VPS worker (`releaseVpsMapsOfPlace`). It is refused (409, naming the
// jobs) while a job works on one of its maps.
//
// Only an editor of the Place's own world may ask, before anything is counted or removed (worldEditorDenial), and of every other
// world this removes with it: each world on disk that says it is this Place's (placeWorldSlugs), as one POST /worlds made with
// the Place's `projectId`. A Place that is gone and left no `project-<id>` world is asked about as a world with no members. So
// is one whose world cannot be read, and so are the worlds while they cannot be listed.
//
// With sign-in on, a Place is then its owner's to delete: the server's owner, the first account on the allowlist, which holds
// the owner's role on every world (isOwnerEmail, world_access.ts accountRole). GET /projects tells the apps that this account
// owns the Place (Project.access). It is the only one they offer Delete place to (src/project/place-list.ts canDeletePlace).
// The other accounts edit every Place and delete none, as DELETE /scans?confirm=delete-all holds them. This is asked before
// anything is counted, so another account's refusal says nothing of what the Place holds. With sign-in off no account asks:
// a Place is deleted as before.
app.delete('/projects/:id', async (c) => {
  const id = c.req.param('id')
  const denied = await worldsDenial(c, [projectWorldSlug(id), ...await placeWorldsOrUnknown(id)])
  if (denied) return denied
  if (SESSION_GUARD_ON && !isOwnerEmail(scanAuthCfg, (await requestOwner(c))?.email)) {
    return c.json({ error: 'Only the owner of this place can delete it.' }, 403)
  }
  const scanCount = await countScansForProject(id) + (await uploadScansOfPlace(SCANS_DIR, id)).length
  if (scanCount > 0) return c.json({ error: 'project has scans', scanCount }, 409)
  try {
    const unread = await countScansWithoutWord(id)
    if (unread > 0) return c.json({ error: 'project has scans', scanCount: unread }, 409)
    const deleted = await mutateProjects<{ deleted: boolean; childCount: number; referencePhotosRemoved: boolean; worldsRemoved: number; handOverWaiting?: boolean; mapJobs?: Array<{ jobId: string; type: string }> }>(async (projects) => {
      const idx = projects.findIndex(p => p.projectId === id)
      if (idx === -1) {
        // The registry a write starts from is an empty list when the file cannot be read, so every Place reads as gone from it.
        // A registry that cannot be read cannot say this one is: nothing of the Place is removed, and the answer is the 500.
        if (!(await registryIsReadable())) throw new Error('the Places registry cannot be read')
        // What is left of a Place that is gone. A world that still lists a scan whose file is there is waiting to hand that
        // scan's notes over to the world of the Place the scan is filed under now, and is kept until it has.
        const left = await removeGonePlaceWorlds(id, (world) => worldHoldsScansOnDisk(world, SCANS_DIR))
        if (left.kept > 0) {
          return { result: { deleted: false, childCount: 0, referencePhotosRemoved: false, worldsRemoved: left.removed, handOverWaiting: true }, save: false }
        }
        const referencePhotosRemoved = await removePlaceMedia(PROJECT_MEDIA_DIR, id)
        return { result: { deleted: left.removed > 0 || referencePhotosRemoved, childCount: 0, referencePhotosRemoved, worldsRemoved: left.removed }, save: false }
      }
      const childCount = projects.filter(project => project.parentProjectId === id).length
      if (childCount > 0) return { result: { deleted: false, childCount, referencePhotosRemoved: false, worldsRemoved: 0 }, save: false }
      // Its maps' queued jobs and their worker copies, before its world goes with the jobs in it. A worker that fails is the 500 below,
      // which keeps the Place.
      try {
        await releaseVpsMapsOfPlace(vpsMapDeletion, projects[idx]!)
      } catch (err) {
        if (!(err instanceof VpsMapJobRunningError)) throw err
        return { result: { deleted: false, childCount: 0, referencePhotosRemoved: false, worldsRemoved: 0, mapJobs: err.jobs }, save: false }
      }
      // The same care as for a Place that is gone: a world that still lists a scan whose file is there, under another Place, is waiting to
      // hand that scan's notes and finished jobs to the world of the Place it is filed under, and is kept until it has.
      const left = await removeGonePlaceWorlds(id, (world) => worldHoldsScansOnDisk(world, SCANS_DIR))
      if (left.kept > 0) {
        return { result: { deleted: false, childCount: 0, referencePhotosRemoved: false, worldsRemoved: left.removed, handOverWaiting: true }, save: false }
      }
      const referencePhotosRemoved = await removePlaceMedia(PROJECT_MEDIA_DIR, id)
      projects.splice(idx, 1)
      return { result: { deleted: true, childCount: 0, referencePhotosRemoved, worldsRemoved: left.removed }, save: true, removesPlace: true }
    })
    if (deleted.childCount > 0) {
      return c.json({ error: 'project has linked child Places', childCount: deleted.childCount }, 409)
    }
    if (deleted.mapJobs) {
      return c.json({
        error: 'A job is working on one of this Place\'s visual maps, so the Place was kept. Try again when it has finished.',
        code: 'job-running',
        jobs: deleted.mapJobs,
      }, 409)
    }
    if (deleted.handOverWaiting) {
      return c.json({ error: 'Some of this Place\'s scans are still being moved to the Place they are filed under, so its world was kept. Try again in a moment.' }, 409)
    }
    if (!deleted.deleted) return c.json({ error: 'Not found' }, 404)
    return c.json({ ok: true, referencePhotosRemoved: deleted.referencePhotosRemoved, worldsRemoved: deleted.worldsRemoved })
  } catch (err) {
    console.error(`[project delete] stopped on an error (${errorKind(err)})`)
    return c.json({ error: 'Could not delete this Place completely, so it was kept. Try again.' }, 500)
  }
})

// A merge files every scan of the source Place under the target and removes the source. So it asks what a move and a Place's
// deletion ask (PATCH /projects/:id/scans/:scanId, DELETE /projects/:id): an editor of both Places' worlds, and of every other
// world that says it is the source's, which goes with it, before anything moves (worldEditorDenial).
//
// The source's world and its notes go with it (docs/operations/PRIVACY.md), so with sign-in on a merge is then the server's
// owner's alone, as deleting a Place is. Another account is refused before anything moves. With sign-in off no account asks:
// a merge is as before.
app.post('/projects/:id/merge', async (c) => {
  const targetProjectId = c.req.param('id')
  const body = await jsonBody(c) as { sourceProjectId?: string; acceptFrameMismatch?: boolean }
  const sourceProjectId = body.sourceProjectId
  if (!sourceProjectId) return c.json({ error: 'sourceProjectId is required' }, 400)
  if (sourceProjectId === targetProjectId) return c.json({ error: 'cannot merge a project into itself' }, 400)
  const denied = await worldsDenial(c, [
    projectWorldSlug(targetProjectId),
    projectWorldSlug(String(sourceProjectId)),
    ...await placeWorldsOrUnknown(String(sourceProjectId)),
  ])
  if (denied) return denied
  if (SESSION_GUARD_ON && !isOwnerEmail(scanAuthCfg, (await requestOwner(c))?.email)) {
    return c.json({ error: 'Only the owner of these places can merge them.' }, 403)
  }

  const merged = await mutateProjects<{ target: ProjectRecord | null; alreadyMerged?: boolean; unread?: boolean; photosFailed?: boolean; mapsFailed?: boolean; mapJobs?: Array<{ jobId: string; type: string }>; mismatch?: FrameMismatchBody }>(async (projects) => {
    const target = projects.find(p => p.projectId === targetProjectId) ?? null
    const source = projects.find(p => p.projectId === sourceProjectId) ?? null
    if (!target) return { result: { target: null }, save: false }
    if (!source) return { result: { target, alreadyMerged: true }, save: false }
    // A scan whose record cannot be read now cannot be filed under the target, and once its Place is gone no list shows it.
    if (await countScansWithoutWord(sourceProjectId) > 0) return { result: { target, unread: true }, save: false }
    // ADR 0011: the source's scans come with the frame they were measured in. Another frame than the target's is
    // refused before anything moves, unless the request says it knows; a target with no frame takes the source's.
    const mismatch = await placeMoves.mergeFrames(target, source, body.acceptFrameMismatch === true)
    if (mismatch) return { result: { target, mismatch }, save: false }

    // The merged-away Place's visual maps do not move to the target (ADR 0018): they go with it, their files with its folder below.
    // First their queued jobs and their copies on the VPS worker; a job working on one refuses the merge (409), and a worker
    // that fails leaves both Places (500), so the merge can be asked for again.
    try {
      await releaseVpsMapsOfPlace(vpsMapDeletion, source)
    } catch (err) {
      if (err instanceof VpsMapJobRunningError) return { result: { target, mapJobs: err.jobs }, save: false }
      console.error(`[project merge] could not release the merged Place's visual maps (${errorKind(err)})`)
      return { result: { target, mapsFailed: true }, save: false }
    }

    // The merged-away Place is about to be gone, and its reference photos go with it, once the frames above have taken
    // the photos they keep (a refused merge removes nothing): nothing would name them again, and a failure here leaves
    // both Places, so the merge can be asked for again.
    try {
      await removePlaceMedia(PROJECT_MEDIA_DIR, sourceProjectId)
    } catch (err) {
      console.error(`[project merge] could not remove the reference photos (${errorKind(err)})`)
      return { result: { target, photosFailed: true }, save: false }
    }

    const floorIds = new Set(target.floors.map(floor => floor.floorId))
    const roomIds = new Set(target.floors.flatMap(floor => floor.rooms.map(room => room.roomId)))
    const areaIds = new Set((target.areas ?? []).map(area => area.areaId))
    const floorIdMap = new Map<string, string>()
    const roomIdMap = new Map<string, string>()
    const areaIdMap = new Map<string, string>()
    for (const sourceFloor of source.floors) {
      const floorId = floorIds.has(sourceFloor.floorId) ? `floor-${crypto.randomUUID()}` : sourceFloor.floorId
      floorIds.add(floorId)
      floorIdMap.set(sourceFloor.floorId, floorId)
      const rooms = sourceFloor.rooms.map((room) => {
        const roomId = roomIds.has(room.roomId) ? `room-${crypto.randomUUID()}` : room.roomId
        roomIds.add(roomId)
        roomIdMap.set(room.roomId, roomId)
        return { ...room, roomId }
      })
      target.floors.push({ ...sourceFloor, floorId, rooms })
    }

    // Areas were dropped entirely by the original merge — any scan whose
    // areaId pointed into the source Place would reference an area that
    // exists nowhere afterward. Renumber ids on collision first (so
    // parentAreaId remapping below has the final id for every area, source
    // and target alike), then remap each copied area's own references.
    for (const sourceArea of source.areas ?? []) {
      const areaId = areaIds.has(sourceArea.areaId) ? `area-${crypto.randomUUID()}` : sourceArea.areaId
      areaIds.add(areaId)
      areaIdMap.set(sourceArea.areaId, areaId)
    }
    for (const sourceArea of source.areas ?? []) {
      target.areas = [
        ...(target.areas ?? []),
        {
          ...sourceArea,
          areaId: areaIdMap.get(sourceArea.areaId)!,
          parentAreaId: sourceArea.parentAreaId ? (areaIdMap.get(sourceArea.parentAreaId) ?? null) : null,
          floorId: sourceArea.floorId ? (floorIdMap.get(sourceArea.floorId) ?? sourceArea.floorId) : sourceArea.floorId,
          roomId: sourceArea.roomId ? (roomIdMap.get(sourceArea.roomId) ?? sourceArea.roomId) : sourceArea.roomId,
        },
      ]
    }

    // `source` is about to be deleted: any Place that named it as a parent —
    // including `target` itself, if target was a direct child of source —
    // must be repointed, or projectHierarchyError() rejects every later PUT
    // to that Place with "upper-level Place no longer exists".
    for (const project of projects) {
      if (project.projectId === sourceProjectId || project.parentProjectId !== sourceProjectId) continue
      project.parentProjectId = project.projectId === targetProjectId
        ? (source.parentProjectId ?? null) // target adopts source's own parent, not itself
        : targetProjectId
      project.updatedAt = Date.now()
    }

    target.updatedAt = Date.now()
    projects.splice(projects.indexOf(source), 1)
    return { result: { target }, save: true, removesPlace: true }
  })

  if (!merged.target) return c.json({ error: 'Target project not found' }, 404)
  if (merged.unread) return c.json({ error: 'The server cannot read every scan of the Place to merge at the moment, so nothing was merged. Try again later.' }, 503)
  if (merged.photosFailed) return c.json({ error: 'Could not remove the merged Place\'s reference photos, so nothing was merged. Try again.' }, 500)
  if (merged.mapJobs) {
    return c.json({
      error: 'A job is working on one of the merged Place\'s visual maps, so nothing was merged. Try again when it has finished.',
      code: 'job-running',
      jobs: merged.mapJobs,
    }, 409)
  }
  if (merged.mapsFailed) return c.json({ error: 'Could not remove the merged Place\'s visual maps from the VPS worker, so nothing was merged. Try again.' }, 500)
  if (merged.mismatch) return c.json(merged.mismatch, 409)
  // The registry entry is saved before the sidecars are rewritten, so a repeat of the merge is how a rewrite that failed (a full disk, a
  // kill between the two) is finished: it refiles whatever still names the merged-away Place, which only the sidecars that still do.
  // For an id that no scan names, while every record can be read, there is nothing to do.
  let handOver: HandOverReport = {}
  let removal: MergedAwayWorld
  let failed = 0
  try {
    // The rest of the merge runs under one lock per merged-away Place, with the clean-up DELETE of that id, so that a double submit or
    // a DELETE sent while the merge runs cannot each see half of it: the answer says what this request did and the other finds nothing.
    const done = await withWorldLock(mergeLockKey(sourceProjectId), async () => {
      const handed = !merged.alreadyMerged || (await listStoredScans()).some(scan => scan.noSidecar === 'unreadable' || scanProjectId(scan.meta) === sourceProjectId)
        ? await rewriteProjectReferences(sourceProjectId, targetProjectId)
        : { failed: 0, handOver: {} }
      // A scan whose record says nothing now is still in the world it left, which nothing opens: the merge is not done.
      const unread = await countScansWithoutWord(sourceProjectId)
      // The merged-away Place is gone from the registry and its scans are filed under the target: its world, which holds its name,
      // location, Things and share tokens, goes too (PRIVACY.md, section 5), once nothing is waiting in it. A repeat of the merge
      // comes here as well, and finishes what stayed.
      return { handed, unread, removed: await removeMergedAwayWorld(sourceProjectId) }
    })
    handOver = done.handed.handOver
    failed = done.handed.failed + done.unread
    removal = done.removed
  } catch (err) {
    console.error(`[project merge] could not remove the merged Place's world (${errorKind(err)})`)
    return c.json({ error: 'The Places were merged, but the merged Place\'s world could not be removed, so it was kept. Ask for the merge again to finish.' }, 500)
  }
  if (failed > 0) return c.json({ error: 'The Places were merged, but not every scan could be checked and moved. Ask for the merge again to finish.' }, 500)
  // ADR 0011 keeps a placement a person set by hand in the world a scan left, because it is a position in that world. A world that
  // is gone keeps nothing: `handOver.placementsKept` is not said of it, and what went with it is counted from the world's own file
  // as `placementsRemoved` (a repeat of the merge, which has nothing to hand over, counts it too), so the person can be told.
  const report = removal.gone ? { ...handOver, placementsKept: undefined } : handOver
  return c.json({
    ok: true,
    project: merged.target,
    alreadyMerged: merged.alreadyMerged ?? false,
    sourceWorldRemoved: removal.gone,
    ...(removal.placementsRemoved > 0 ? { placementsRemoved: removal.placementsRemoved } : {}),
    ...handOverAnswer(report),
  })
})

/**
 * Removes what is left of the world of a Place that is not in the registry: a merge took the Place out, or an earlier build's
 * merge did and left its world. Each world that says it is the Place's is read first, which hands over the scans it still holds
 * to the worlds of the Places they are filed under now (nothing opens the world of a Place that is gone, so nothing else would),
 * and is then removed with its export unless `keep` holds it back (server/place_deletion.ts). Resolves how many worlds were
 * removed and how many were kept. Throws when one cannot be removed.
 */
/** The lock a merge and the clean-up of its merged-away Place's world take, one per merged-away id. Not a world's slug. */
const mergeLockKey = (sourceProjectId: string): string => `merge:${sourceProjectId}`

async function removeGonePlaceWorlds(projectId: string, keep: KeepWorld): Promise<LeftoverWorlds> {
  const slugs = await placeWorldSlugs(WORLDS_DIR, projectId)
  // A scan that is not placed by its own record comes to a world with no row (ADR 0011), and its notes, patches and finished jobs sit
  // in that world until it is next read. A second merge would remove this world with them: each is given its row first, so the read
  // below hands the scan over with everything that was made of it.
  for (const slug of slugs) await giveRecordsTheirScanRows(slug)
  // No scans to wait for: one read of each world, which hands over what can be handed over, and says nothing of it.
  if (slugs.length > 0) await worldHandOver.settle(new Map(slugs.map((slug) => [slug, new Set<string>()])))
  return await removeLeftoverPlaceWorlds(WORLDS_DIR, projectId, keep)
}

/**
 * Gives every scan that a comment, a patch or a job of the world names, and that has no row in it, the row a read of the world
 * would have made for it, when exactly one stored scan has that id. A record whose scan is not on disk is left as it is, and so
 * is one whose id two scans share (the collision `npm run migrate:scan-ids` resolves): neither can be said to be waiting.
 */
async function giveRecordsTheirScanRows(slug: string): Promise<void> {
  const stored = await listStoredScans()
  const byId = new Map<string, StoredScanInfo[]>()
  for (const scan of stored) byId.set(scanIdFor(scan.filename), [...(byId.get(scanIdFor(scan.filename)) ?? []), scan])
  await updateWorld(slug, (world) => {
    ensureWorldProjectCollections(world)
    const hasRow = new Set(world.scans.map((scan) => scan.scanId))
    const named = new Set<string>()
    for (const records of [world.comments, world.editPatches, world.jobs] as Array<Array<{ scanId?: unknown }> | undefined>) {
      for (const record of records ?? []) if (typeof record?.scanId === 'string' && record.scanId !== '') named.add(record.scanId)
    }
    for (const scanId of named) {
      if (hasRow.has(scanId)) continue
      const matches = byId.get(scanId)
      if (!matches || matches.length !== 1) continue
      world.scans.push(scanManifestFromStored(matches[0]!, world.originGeoPose, world.scans.length, world.shareSlug))
    }
  })
}

/** What `removeMergedAwayWorld` did. */
interface MergedAwayWorld {
  /** Whether no world of the Place is left: false while one is kept, and when nothing was looked at. */
  gone: boolean
  /** How many worlds of the Place were removed. */
  worldsRemoved: number
  /** The placements set by hand over a scan that those worlds held, counted from each world as it was removed. */
  placementsRemoved: number
}

/**
 * After a merge, or a repeat of one: the world of the merged-away Place goes with its export once nothing of it is left to
 * hand over. It stays, and `gone` is false, while a scan is listed in it (its hand-over is waiting, or it is an upload with no
 * GLB, which a merge does not move), while a job is queued or running in it, while a scan's record still names the Place (a
 * sidecar the merge could not rewrite): then the Place is not gone, whatever the registry says, and while the registry cannot be
 * read, which says nothing about any Place. Asking for the merge again, or
 * `DELETE /projects/:id`, finishes what stayed. Throws when one cannot be removed.
 */
async function removeMergedAwayWorld(sourceProjectId: string): Promise<MergedAwayWorld> {
  const nothingRemoved: MergedAwayWorld = { gone: false, worldsRemoved: 0, placementsRemoved: 0 }
  // A registry that cannot be read reads every Place as one a merge took out (a repeat of a merge into the default Place gets
  // this far): it cannot say that this one is gone, so nothing is removed.
  if (!(await registryIsReadable())) return nothingRemoved
  const stillFiled = await countScansForProject(sourceProjectId) + (await uploadScansOfPlace(SCANS_DIR, sourceProjectId)).length
  if (stillFiled > 0) return nothingRemoved
  const { removed, kept, placementsRemoved } = await removeGonePlaceWorlds(sourceProjectId, worldIsInUse)
  return { gone: kept === 0, worldsRemoved: removed, placementsRemoved }
}

/**
 * How many scans the worlds of the Place `projectId` list whose record says nothing now (`recordSaysNothing`). No record counts
 * them for the Place, and no other list shows them, so the Place is not deleted or merged away over them.
 */
async function countScansWithoutWord(projectId: string): Promise<number> {
  const silent = new Map((await listStoredScans()).filter(scan => scan.noSidecar && scanProjectId(scan.meta) !== projectId).map(scan => [scan.filename, scan]))
  if (silent.size === 0) return 0
  const names = new Set<string>()
  for (const slug of await placeWorldSlugs(WORLDS_DIR, projectId)) {
    const world = JSON.parse(await fs.readFile(worldPath(slug), 'utf8')) as WorldProject
    for (const row of world.scans ?? []) {
      const scan = silent.get(row.filename)
      if (scan && recordSaysNothing(world, scan)) names.add(row.filename)
    }
  }
  return names.size
}

async function countScansForProject(projectId: string): Promise<number> {
  return (await countScansByFrame(projectId)).scanCount
}

/** How a Place's stored scans split by the frame they were measured against, from their sidecars (ADR 0011). */
async function countScansByFrame(projectId: string): Promise<ScanFrameCounts> {
  const scans = await listStoredScans()
  return tallyScansByFrame(scans.filter(scan => scanProjectId(scan.meta) === projectId).map(scan => scan.meta))
}

/** What a merge or a moved scan does about the frames of the Places it puts scans between (server/place_moves.ts, ADR 0011). */
const placeMoves = createPlaceMoves({
  mediaDir: PROJECT_MEDIA_DIR,
  listStoredScans,
  loadProjects: () => loadProjects(),
  mutateProjects,
  countScans: async (projectId) => (await countScansByFrame(projectId)).scanCount,
})

/**
 * Files the stored scans `filenames` under another Place (their sidecars, and the rows of every world that holds them),
 * and has what was made of them handed over to the world of that Place: the routes answer once that is done, or say
 * what is waiting. `filed` are the scans it filed, and `failed` is how many it could not (sidecarIsLeftOut names the rest).
 */
async function rewriteScanProject(
  filenames: ReadonlySet<string>,
  projectId: string | null,
  floorId: string | null,
  roomId: string | null,
  areaId: string | null,
): Promise<{ filed: ReadonlySet<string>; failed: number; handOver: HandOverReport }> {
  const filed = new Set<string>()
  let failed = 0
  for (const filename of filenames) {
    const path = scanMetaPath(filename)
    try {
      let meta: Record<string, unknown>
      try {
        meta = JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>
      } catch (error) {
        // A scan sent with only its file and no account to own it has no sidecar (the upload route): its Place starts
        // one. A scan that is going, or gone, gets none.
        if (!isNotFound(error) || scanIsBeingDeleted(filename)) throw error
        await fs.lstat(`${SCANS_DIR}/${filename}`)
        meta = {}
      }
      meta['projectId'] = projectId
      meta['floorId'] = floorId
      meta['roomId'] = roomId
      meta['areaId'] = areaId
      await writeJsonAtomic(path, meta)
      filed.add(filename)
    } catch (error) {
      if (sidecarIsLeftOut(error)) continue
      failed += 1
      console.error(`[scan] could not file ${filename} under another Place (${errorKind(error)})`)
    }
  }
  if (filed.size === 0) return { filed, failed, handOver: {} }
  // The worlds of other Places that held the scans, and which: reading them hands the scans over, with what was made of them.
  const held = new Map<string, Set<string>>()
  await mutateWorldFiles((world) => {
    let changed = false
    for (const scan of world.scans) {
      if (!filed.has(scan.filename)) continue
      scan.projectId = projectId
      scan.areaId = areaId
      changed = true
      if (world.projectId && world.projectId !== projectId) held.set(world.shareSlug, (held.get(world.shareSlug) ?? new Set<string>()).add(scan.filename))
    }
    return changed
  })
  return { filed, failed, handOver: await worldHandOver.settle(held) }
}

/** Whether a scan is left as it is by a move or a merge that could not rewrite its sidecar: it is gone, or the sidecar is not JSON of one. */
function sidecarIsLeftOut(error: unknown): boolean {
  return error instanceof SyntaxError || error instanceof TypeError || isNotFound(error)
}

/** What a merge does with the scans of the Place it takes out. `failed` is how many still name that Place, for a repeat of the merge to file. */
async function rewriteProjectReferences(sourceProjectId: string, targetProjectId: string): Promise<{ failed: number; handOver: HandOverReport }> {
  const filed = new Set<string>()
  let failed = 0
  for (const entry of await fs.readdir(SCANS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const path = `${SCANS_DIR}/${entry.name}`
    try {
      const meta = JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>
      if (meta['projectId'] !== sourceProjectId) continue
      meta['projectId'] = targetProjectId
      await writeJsonAtomic(path, meta)
      filed.add(entry.name.replace(/\.json$/, '.glb'))
    } catch (error) {
      if (sidecarIsLeftOut(error)) continue
      failed += 1
      console.error(`[project merge] could not file ${entry.name} under the target (${errorKind(error)})`)
    }
  }
  // The source's world is not relabelled as the target's any more: it stays the source's, and reading it hands every
  // scan it held over to the target's world (ADR 0011), with their patches, comments and finished jobs. Relabelled,
  // it was a second world for the target that nothing opened, and what was made of the scans stayed in it. It is not
  // left either: nothing opens the world of a Place that is out of the registry, and it holds that Place's name, location
  // and Things, so the route removes it once it has handed everything over (removeMergedAwayWorld).
  const held = new Map<string, Set<string>>()
  await mutateWorldFiles((world) => {
    let changed = false
    if (world.projectId === sourceProjectId) held.set(world.shareSlug, new Set(world.scans.filter(scan => filed.has(scan.filename)).map(scan => scan.filename)))
    for (const scan of world.scans) {
      if (scan.projectId === sourceProjectId) {
        scan.projectId = targetProjectId
        changed = true
      }
    }
    return changed
  })
  return { failed, handOver: await worldHandOver.settle(held) }
}

console.log(`[server] CORS origin prefix: ${ALLOWED_ORIGIN_PREFIX}`)

/**
 * WebSocket upgrades bypass CORS entirely — the browser sends the request and
 * hands the socket to the page without a preflight — so without this any page
 * on the internet could open /events or /rtc-signal against the user's machine
 * and watch them scan. Same allowlist as the CORS middleware, deliberately:
 * a non-browser client (no Origin header at all) keeps working as before.
 */
function rejectDisallowedWsOrigin(
  c: { req: { header: (name: string) => string | undefined; url: string } },
): Response | null {
  const origin = c.req.header('origin')
  if (!origin || isAllowedOrigin(origin) || isOwnHttpsPage(origin, c.req.url)) return null
  console.warn(`[server] WebSocket upgrade rejected for origin: ${escapeControlChars(origin)}`)
  return new Response('Forbidden origin', { status: 403 })
}

// ── Server event stream — /events ─────────────────────────────────────────────
// Broadcast-only WebSocket: scan uploads, job transitions, session lifecycle.
// The desktop viewer subscribes to refresh its scan list live.

app.get('/events', (c, next) => rejectDisallowedWsOrigin(c) ?? next(), upgradeWebSocket((c) => {
  // `?world=<slug>` keeps this socket to that world's events and the unscoped ones (F-09).
  const wanted = c.req.query('world')
  return {
    onOpen: (_event, socket) => {
      eventSockets.set(socket, { world: wanted ? safeSlug(wanted) : null })
      // Shim (ADR 0003 / ticket 0004): this "pending jobs" count used to read
      // jobQueue.jobs directly — a fifth JobQueue consumer beyond the four
      // named surfaces, found via this ticket's closing grep and folded into
      // scope here. Same translate-then-count as the other surfaces so the
      // legacy queued|running vocabulary is preserved.
      // Guarded: an unhandled rejection here would end the server process,
      // so a client that disconnects between 'open' and this send (or a
      // transiently unreadable world file) must not be able to take the server
      // down. The handshake is best-effort — no in-repo listener branches on
      // 'hello', so dropping it degrades nothing.
      void (async () => {
        try {
          const world = await loadWorld('default')
          if (socket.readyState !== WS_OPEN) return
          const pending = world.jobs
            .filter(j => j.type === 'optimize-scan')
            .map(worldJobToLegacyJob)
            .filter(j => j.status === 'queued' || j.status === 'running').length
          // `clientLogs` says whether phone console records are sent on this stream (CLIENT_LOGS_BROADCAST).
          socket.send(JSON.stringify({ type: 'hello', jobs: pending, clientLogs: CLIENT_LOGS_BROADCAST }))
      } catch (err) {
        console.error('[events] hello handshake failed:', err)
      }
    })()
  },
  onClose: (_event, socket) => {
    eventSockets.delete(socket)
  },
  onError: (_event, socket) => {
    eventSockets.delete(socket)
  },
  }
}))

// ── Signalling relay — /rtc-signal?room=<id>&role=phone|viewer|capture ───────
//
// One relay, two room shapes (see server/world/rtc_rooms.ts for the rules):
//
//  - `phone` + `viewer` are reserved singleton roles carrying the original 1:1
//    live-preview semantics. Payloads (SDP/ICE) are never inspected.
//  - `capture` is an N-member role used to coordinate a take: several phones
//    recording one subject, exchanging roster/arm/start/stop and the clock-sync
//    probes that ticket 0002 measures an offset from.
//
// Gating is per-role and deliberately split. Live preview stays behind
// VITE_ENABLE_WEBRTC_LIVE because its device-to-editor path is unreliable;
// coordinated capture is the point of the 4D person wave, so it is ungated.
const rtcRooms = new Map<string, RtcRoom>()

/** The role a /rtc-signal request asks for: `phone`, `capture`, or else `viewer`. */
function rtcRoleOf(param: string | null | undefined): RtcRole {
  return param === 'phone' ? 'phone' : param === 'capture' ? 'capture' : 'viewer'
}

app.get('/rtc-signal', (c, next) => {
  const rejected = rejectDisallowedWsOrigin(c)
  if (rejected) return rejected
  // Per-role gate: the preview pair is experimental, capture is not.
  if (rtcRoleOf(c.req.query('role')) !== 'capture' && !WEBRTC_LIVE_ENABLED) {
    return c.json({ error: 'WebRTC live streaming is disabled.' }, 404)
  }
  return next()
}, upgradeWebSocket((c) => {
  const url = new URL(c.req.url)
  const role = rtcRoleOf(url.searchParams.get('role'))
  const roomId = (url.searchParams.get('room') ?? 'default').replace(/[^a-zA-Z0-9_-]/g, '')
  const clientId = url.searchParams.get('clientId')
  const label = url.searchParams.get('label') ?? undefined
  // The room is joined when the socket opens. This callback also runs for a request that is never upgraded, which
  // must join nothing.
  let room: RtcRoom | null = null
  let peer: RtcPeer | null = null

  return {
    onOpen: (_event, socket) => {
      if (!rtcRooms.has(roomId)) rtcRooms.set(roomId, { members: new Map() })
      const joinedRoom = rtcRooms.get(roomId)!
      const joined = joinRoom(joinedRoom, role, clientId, socket, label)
      if (!joined.ok) {
        // Refuse explicitly rather than dropping the socket, so the device can say
        // why it could not join instead of showing an unexplained failure.
        try { socket.send(JSON.stringify({ type: 'join-rejected', reason: joined.reason, message: joined.message })) } catch { /* closed */ }
        try { socket.close() } catch { /* already gone */ }
        return
      }
      room = joinedRoom
      peer = joined.peer
      announceJoin(joinedRoom, joined.peer, joined.superseded)
    },

    onMessage: (ev, socket) => {
      if (!room || !peer) return
      const raw = ev.data as string

      // Clock-sync probes are answered here rather than relayed: the server's
      // clock is the shared reference every member estimates an offset against,
      // and a peer-relayed reply would measure the wrong path. Everything else is
      // forwarded without inspection, exactly as before.
      if (typeof raw === 'string' && raw.includes('"sync-ping"')) {
        try {
          const msg = JSON.parse(raw) as Record<string, unknown>
          if (msg['type'] === 'sync-ping') {
            const serverTime = Date.now()
            try {
              socket.send(JSON.stringify({ type: 'sync-pong', id: msg['id'] ?? null, t1: serverTime, t2: Date.now() }))
            } catch { /* closing */ }
            return
          }
        } catch { /* fall through to relay */ }
      }

      for (const other of relayTargets(room, peer)) {
        try { other.ws.send(raw) } catch { /* other peer closed */ }
      }
    },

    onClose: () => {
      if (!room || !peer) return
      // Only the socket that currently holds the slot may clear it. A superseded
      // socket closing after its replacement registered must not evict the live
      // peer, nor tell the others that this member has left when it has not.
      if (!leaveRoom(room, peer)) {
        console.log(`[rtc] superseded ${role} socket closed in room "${roomId}" — live peer kept`)
        return
      }
      console.log(`[rtc] ${role} (${escapeControlChars(peer.peerId)}) left room "${roomId}"`)
      if (room.members.size === 0) {
        rtcRooms.delete(roomId)
        return
      }
      // Same rule on departure: roster to capture members only, so the preview
      // pair's message stream is exactly what it was.
      const capture = [...room.members.values()].filter(p => p.role === 'capture')
      if (capture.length > 0) {
        sendAll(capture, { type: 'roster', room: roomId, members: roster(room) })
      }
      if (role === 'phone' || role === 'viewer') {
        sendAll(
          [...room.members.values()].filter(p => p.role === 'phone' || p.role === 'viewer'),
          { type: 'peer-left', role },
        )
      }
    },
  }

  function announceJoin(room: RtcRoom, peer: RtcPeer, superseded: RtcPeer | null | undefined): void {
    // A role has exactly one live socket. Reconnects (and a second editor tab)
    // arrive while the previous socket is still half-open, so the incumbent is
    // closed here rather than silently dropped — otherwise its later close event
    // would delete the peer that replaced it and wedge the room for both sides.
    if (superseded) {
      console.log(`[rtc] ${escapeControlChars(peer.peerId)} reconnected to room "${roomId}" — closing the superseded socket`)
      try { superseded.ws.close() } catch { /* already gone */ }
    }
    console.log(`[rtc] ${role} (${escapeControlChars(peer.peerId)}) joined room "${roomId}"`)

    const announce = () => {
      // The preview handshake is FIRST and is sent only to the preview pair,
      // byte-for-byte as before this endpoint gained take rooms.
      //
      // This ordering is load-bearing, not cosmetic: `mock-rtc-room.spec.ts`
      // asserts on the *first* frame a joining viewer receives, and a roster sent
      // ahead of `peer-ready` silently broke the live feed's rendezvous. The
      // roster is a take concept — a phone/viewer preview pair has no use for one
      // — so it goes only to capture members.
      if (previewPairReady(room)) {
        sendAll(
          [...room.members.values()].filter(p => p.role === 'phone' || p.role === 'viewer'),
          { type: 'peer-ready' },
        )
      }
      const capture = [...room.members.values()].filter(p => p.role === 'capture')
      if (capture.length > 0) {
        sendAll(capture, { type: 'roster', room: roomId, members: roster(room) })
      }
    }

    announce()
  }
}))

// ── "Sign in with Companion Account" (CI-Portal OIDC) ────────────────────────
// Inert unless PORTAL_OIDC_ENABLED=1 — see portal_auth.ts for the flow and env.
// A successful, allowlisted sign-in holds a role on every world from its session (worldAccess, accountOf), so one that
// asked for no return address ends in the default world's editor with no token in the address.
registerPortalAuth(app, portalAuthConfig(), {
  // The client's address, scheme and origin behind Vite or a Hub's Traefik (FORWARDED, above).
  forwarded: FORWARDED,
  // Whether the static handler below answers a path with the pairing page, at any spelling it opens that file by, so the
  // pairing page's own framing rule (qr_sign_in.ts) reaches each one.
  servesPairingPage: async (pathname) => staticAvailable && await staticHandlerServes(STATIC_DIR, pathname, '/pair.html'),
})

// ── Companion Memory (CI-Server) ────────────────────────────────────────────
// Exposes GET /memory/status. The push itself runs as the 'memory-push' world
// job; inert until the Hub connects Companion Memory (or CI_SERVER_URL +
// CI_SERVER_TOKEN are set by hand). See memory_push.ts.
// The probe counts only an answer Memory's API gives, so a mistyped address is not shown as Connected.
registerMemoryPush(app, memoryPushCfg, { probe: probeMemory })

// ── Static viewer bundle (production) ────────────────────────────────────────
// In dev, the viewer is served by Vite. In production (Docker / Hub install)
// the pre-built static bundle is copied to STATIC_DIR; serve it as a
// fall-through so a single container port hosts both UI and API. STATIC_DIR
// defaults to ./dist, so the route serves whatever `npm run build` left there;
// only when that folder does not exist does every unknown path stay a 404.
const STATIC_DIR = process.env.STATIC_DIR ?? './dist'
let staticAvailable = false
try {
  const s = await fs.stat(STATIC_DIR)
  staticAvailable = s.isDirectory()
} catch { /* no dist — fine in dev */ }

if (staticAvailable) {
  const STATIC_MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.wasm': 'application/wasm',
    '.ico': 'image/x-icon',
    '.map': 'application/json; charset=utf-8',
  }
  console.log(`[server] serving static bundle from ${STATIC_DIR}`)
  app.get('*', async (c) => {
    const p = staticFilePath(new URL(c.req.url).pathname)
    if (p === null) return c.notFound()
    const file = `${STATIC_DIR}${p}`
    const ext = p.slice(p.lastIndexOf('.')).toLowerCase()
    // Scrubbing a pre-rendered NeRF path needs byte ranges, particularly in WebKit.
    if (ext === '.mp4') return await servedBinarySidecar(c, file, 'video/mp4')
    try {
      const bytes = await readBytes(file)
      STATIC_FILE_REQUESTS.add(c.req.raw)
      return new Response(bytes, {
        headers: {
          'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': staticCacheControl(p),
          // A page answers only a frame of this server's own (index.html, viewer.html behind /editor, every other page).
          ...staticFrameHeaders(p),
        },
      })
    } catch {
      return c.notFound()
    }
  })
}

// ── Keyframe retention (KEYFRAME_RETENTION_DAYS) ─────────────────────────────
// The purge is a WorldJob (ADR 0003), parked under the default world like optimize-scan, so it runs one at a time with
// every other job and never removes a session a reconstruction job is reading. The period comes from the environment and
// nowhere else, and payload.dryRun only reports. It logs counts and nothing that names a session, a scan or a path.
// The logic is in server/keyframe_retention.ts.

async function _runKeyframePurgeJob(slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    // Only an explicit dryRun:false removes anything; a request that says anything else only reports (keyframe_retention.ts).
    const request = purgeRequestFromPayload((await loadWorld(slug)).jobs.find(j => j.jobId === jobId)?.payload)
    const summary = await runKeyframePurge({
      sessionsDir: SESSIONS_DIR,
      scansDir: SCANS_DIR,
      env: (name) => process.env[name],
      removeCopies: removeSessionDataElsewhere,
      signal,
      ...request,
    })
    // Past the deadline the pass stopped between sessions: what it removed stays removed, the rest waits for the next.
    if (signal?.aborted) {
      await failWorldJob(slug, jobId, `${stopNote(signal)} ${summary}`)
      return
    }
    await commitWorldJob(slug, jobId, (job) => {
      job.status = 'completed'
      job.result = summary
      job.progress = 1
      job.updatedAt = new Date().toISOString()
    })
  } catch (err) {
    await failWorldJob(slug, jobId, keyframePurgeFailure(err))
  }
}

// ── A deletion kept for later (C-01) ──────────────────────────────────────────
// DELETE /scans/:filename and DELETE /sessions/:id ask the jobs working on what they delete to stop, and when one has not
// ended within a short wait they queue one of these to finish the deletion as soon as it has (server/scan_deletion.ts,
// server/session_deletion.ts). The pump runs it before any job waiting, and a restart runs it first (recoverWorldJobsOnBoot),
// so a deletion a person asked for is never dropped: the limit on interrupted runs (MAX_INTERRUPTED_RUNS) leaves
// deletions out. Until it has run, what it deletes stays marked: no job starts on it, and none of it is listed or served.

/** Puts a deletion job back at the front of the queue, to run again once the jobs `after` have ended. */
async function requeueDeletionJob(slug: string, jobId: string, after: readonly string[]): Promise<void> {
  await commitWorldJob(slug, jobId, (job) => {
    job.status = 'queued'
    job.progress = 0
    job.updatedAt = new Date().toISOString()
  })
  worldJobPump.enqueueFirst(slug, jobId, after)
}

/** Records how a deletion job ended: completed when it removed what was there or found it gone, failed with its reason otherwise. */
async function settleDeletionJob(
  slug: string,
  jobId: string,
  reply: ScanDeleteReply | SessionDeleteReply,
  words: { deleted: string; gone: string },
): Promise<void> {
  if (reply.status === 200 || reply.status === 404) {
    await commitWorldJob(slug, jobId, (job) => {
      job.status = 'completed'
      job.result = reply.status === 200 ? words.deleted : words.gone
      job.progress = 1
      job.updatedAt = new Date().toISOString()
    })
    return
  }
  const error = reply.body['error']
  await failWorldJob(slug, jobId, typeof error === 'string' ? error : 'The deletion did not finish. Ask for it again.')
}

/** `scan-delete`: finishes deleting the scan `payload.filename`, the jobs that were working on it having ended. */
async function _runScanDeleteJob(slug: string, jobId: string): Promise<void> {
  const filename = asString((await loadWorld(slug)).jobs.find((job) => job.jobId === jobId)?.payload?.['filename'])
  if (!filename) {
    await failWorldJob(slug, jobId, 'payload.filename names no scan.')
    return
  }
  let requeued = false
  try {
    // A job on the scan still running now can only be one the pump stopped waiting for after its grace period: it is waited
    // for again, and this job runs after it.
    const later: { after?: readonly string[] } = {}
    const reply = await deleteScanAndReplaced(filename, scanDeletionDeps(async (_filename, after) => {
      later.after = after
    }))
    if (reply.status === 202 && later.after) {
      await requeueDeletionJob(slug, jobId, later.after)
      requeued = true
      return
    }
    if (reply.status === 200) broadcast({ type: EVENT.SCAN_DELETED, filename })
    await settleDeletionJob(slug, jobId, reply, {
      deleted: 'The scan, everything made from it and its camera frames were deleted once the job working on it had ended.',
      gone: 'The scan was already gone.',
    })
  } catch (err) {
    console.error(`[scan-delete] stopped on an error (${err instanceof Error ? err.name : 'unknown'})`)
    await failWorldJob(slug, jobId, 'The deletion did not finish. Ask for it again.')
  } finally {
    if (!requeued) releaseScanDeletion(filename)
  }
}

/** `session-delete`: finishes deleting the camera frames of the session `payload.sessionId`, as `scan-delete` does a scan. */
async function _runSessionDeleteJob(slug: string, jobId: string): Promise<void> {
  const sessionId = asString((await loadWorld(slug)).jobs.find((job) => job.jobId === jobId)?.payload?.['sessionId'])
  if (!sessionId) {
    await failWorldJob(slug, jobId, 'payload.sessionId names no session.')
    return
  }
  let requeued = false
  try {
    const later: { after?: readonly string[] } = {}
    const reply = await deleteStreamedSession(SESSIONS_DIR, sessionId, {
      removeCopies: removeSessionDataElsewhere,
      jobs: sessionDeletionJobs(async (_sessionId, after) => {
        later.after = after
      }),
    })
    if (reply.status === 202 && later.after) {
      await requeueDeletionJob(slug, jobId, later.after)
      requeued = true
      return
    }
    await settleDeletionJob(slug, jobId, reply, {
      deleted: 'The session\'s camera frames were deleted once the job reading them had ended.',
      gone: 'The session\'s camera frames were already gone.',
    })
  } catch (err) {
    console.error(`[session-delete] stopped on an error (${err instanceof Error ? err.name : 'unknown'})`)
    await failWorldJob(slug, jobId, 'The deletion did not finish. Ask for it again.')
  } finally {
    if (!requeued) releaseSessionDeletion(sessionId)
  }
}

async function enqueueKeyframePurgeJob(payload: { dryRun: boolean }): Promise<void> {
  // The timer's pass stands down only for an active purge of the same kind: a dry run waiting in the queue is not the
  // pass that deletes (dedupeKeyFor, FN-148).
  const key = dedupeKeyFor({ type: 'keyframe-purge', payload })
  const { world, value } = await updateWorld('default', (world) => {
    const active = world.jobs.find(j =>
      j.type === 'keyframe-purge' && (j.status === 'queued' || j.status === 'processing') && dedupeKeyFor(j) === key
    )
    return active ? { job: active, created: false } : { job: createWorldJob(world, 'keyframe-purge', undefined, payload), created: true }
  })
  if (value.created) await completeJobSoon(world.shareSlug, value.job.jobId)
}

// Boot-time crash recovery (ADR 0003 "Crash recovery") — called once, after
// every module-level const/function this module's job dispatch chain
// depends on has been initialized (see the comment where `worldJobPump` is
// constructed, above, for why this can't run any earlier), and before the
// server starts accepting requests.
// A run of the photo method that died with the server left COLMAP's database and model of camera frames behind: gone first.
await sweepAllWorkDirs(PROJECT_MEDIA_DIR)
// So is what an upload or a write that was cut short left, raw video and photos among it: nothing is in flight yet.
const interrupted = [
  await removeUploadLeftovers({ scansDir: SCANS_DIR, worldsDir: WORLDS_DIR }, 0),
  await removeUnpublishedUploads(SCANS_DIR),
]
const interruptedCount = (key: 'removed' | 'failed'): number => interrupted.reduce((sum, run) => sum + run[key], 0)
if (interruptedCount('removed') > 0) console.log(`[boot] removed ${interruptedCount('removed')} file(s) left by interrupted uploads and writes`)
if (interruptedCount('failed') > 0) console.warn(`[boot] could not remove ${interruptedCount('failed')} file(s) left by interrupted uploads and writes`)
// Older share links cannot be attributed to the accounts that copied them. Retire them before serving.
// Each completed rename stands on its own. A failed write stops startup and the next boot resumes.
async function prepareShareLinks(): Promise<void> {
  for (const entry of await fs.readdir(WORLDS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const slug = entry.name.slice(0, -5)
    if (slug !== safeSlug(slug)) continue
    await withWorldLock(slug, async () => {
      const path = worldPath(slug)
      const raw = await fs.readFile(path, 'utf8')
      let world: WorldProject
      try { world = JSON.parse(raw) } catch { return } // Unreadable worlds cannot authorize a request.
      if (world?.shareSlug !== slug || !Array.isArray(world.scans) || !Array.isArray(world.members)) return
      if (signInEnabled(scanAuthCfg)) {
        if (!retireSharedLinks(world)) return
      } else {
        // A switch to an open server must never expose a link that would survive re-enabling sign-in.
        if (!world.members.some(m => m.accountLink)) return
        const existing = linkTokensByRole(world)
        const needed = createWorldMembers().filter(m => !existing.has(m.role))
        if (!needed.length) return
        world.members.push(...needed)
      }
      await writeJsonAtomic(path, world)
    })
  }
}
await prepareShareLinks()
// A replaced scan's window outlives a restart: its earlier copy stays aside until the window ends, so the Quest app's
// take-back still puts it back instead of deleting the scan. Copies whose window ended are removed (server/world/scan_replace.ts).
await scanReplacements.resume()
// A worker that a killed server left running is stopped before its job is requeued below, so the job does not run
// twice at once; from here on, the Python workers this server starts are stopped when it stops (server/subprocess.ts).
// The records are kept per server state, as SCANS_DIR is: a test server gives its own (tests/unit/server/server_core_harness.ts).
const WORKER_GROUPS_DIR = process.env.WORKER_GROUPS_DIR ?? './.runtime/worker-groups'
for (const left of await stopLeftoverProcessGroups(WORKER_GROUPS_DIR)) {
  if (left.outcome === 'stopped' || left.outcome === 'running') {
    console.warn(`[workers] ${left.outcome === 'stopped' ? 'stopped' : 'could not stop'} process group ${left.pid}, left running by server ${left.serverPid}: ${left.command.join(' ')}`)
  }
}
stopProcessGroupsOnExit(WORKER_GROUPS_DIR)
// The native tools too (Brush, Spirula, splat-transform, COLMAP): from here on every child a runner starts under a
// deadline leads a group of its own, which the call above stops with the server and the next boot stops, before it
// requeues the job, when this server is killed outright (server/run_with_deadline.ts).
groupRunsByDefault()
await recoverWorldJobsOnBoot()
scheduleKeyframeRetention(process.env[KEYFRAME_RETENTION_ENV], () => enqueueKeyframePurgeJob({ dryRun: false }))

const server = serve({
  fetch: app.fetch,
  hostname: LISTEN_HOST,
  port: PORT,
  // Request and Response stay Node's own classes, so a handler and the modules it calls see one kind of each.
  overrideGlobalObjects: false,
  // No time limit on a request, since Node's default of 300 s would cut off a large upload over a slow link, but 60 s
  // for its headers, which Node would otherwise leave unlimited too (server/http_server_options.ts).
  serverOptions: API_SERVER_OPTIONS,
}, (info) => {
  // The test harnesses read the port from this line when PORT=0.
  console.log(listeningLine(LISTEN_HOST, info.port))
  // When other machines can reach every route and none asks who is calling, say so once, and keep serving.
  const openWarning = openListenWarning(LISTEN_HOST, info.port, SESSION_GUARD_ON)
  if (openWarning) console.warn(`[server] ${openWarning}`)
  // When a sign-in that reaches this port from another machine would be sent back to a plain-HTTP address, say which
  // setting fixes it (server/forwarded.ts).
  const signInWarning = signInAddressWarning({
    signInOn: signInEnabled(portalAuthConfig()),
    appBaseUrl: portalAuthConfig().publicBaseUrl,
    listenHost: LISTEN_HOST,
    port: info.port,
    example: viteBaseUrlFromEnv(),
  })
  if (signInWarning) console.warn(`[server] ${signInWarning}`)
})
injectWebSocket(server)
void keepMemoryOnBoot()
void questEnrichment?.resume() // After recoverWorldJobsOnBoot has restored deletion holds.
if (HTTPS.settings) {
  // A certificate that cannot be read or made leaves the plain port serving, with the reason in the log.
  try {
    const { cert, key, source } = await httpsCredentials(HTTPS.settings)
    const secure = serve({
      fetch: app.fetch,
      hostname: LISTEN_HOST,
      port: HTTPS.settings.port,
      overrideGlobalObjects: false,
      createServer: createHttpsServer,
      serverOptions: { ...API_SERVER_OPTIONS, cert, key },
    }, (info) => {
      const open = openListenWarning(LISTEN_HOST, info.port, SESSION_GUARD_ON) !== null
      for (const line of httpsListeningLines(LISTEN_HOST, info.port, source, open, ON_HUB)) console.log(line)
    })
    secure.on('error', (err) => console.error(`[server] HTTPS listener: ${err.message}`))
    injectWebSocket(secure)
  } catch (err) {
    console.error(`[server] HTTPS not started: ${err instanceof Error ? err.message : String(err)}`)
  }
}
// Deno pinged idle WebSockets and closed the ones that stopped answering; ws does not (server/ws_heartbeat.ts).
startWsHeartbeat(wss)
