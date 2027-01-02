/**
 * GLTF exporter — converts a complete room scan session into a .glb download.
 *
 * Scene graph hierarchy (glTF "extras" carry machine-readable metadata):
 *
 *   Scene "room-scan"
 *     Group "Floor_Ground"                  ← one group per floor
 *       Group "Room_Unknown"                ← one group per room
 *         Node  "point-cloud"               ← SLAM feature points (THREE.Points)
 *         Group "lidar-points"              ← the raw LiDAR depth points, only when the person kept the
 *                                             layer (./lidar-gltf.ts, ../shared/lidar-glb.ts)
 *           Node  "lidar-points-e<k>"       ← one THREE.Points for each tracking epoch k: POSITION,
 *                                             COLOR_0 (camera colour), _CONFIDENCE (normalized bytes)
 *         Node  "camera-path"               ← capture trajectory (THREE.Line)
 *         Node  "floor-plane"               ← estimated horizontal quad
 *         Group "detections"
 *           Node  "<safe-label>_NNN"              ← detection box; sized from its `obb` when it has
 *                                                   one, else a placeholder (size NOT measured)
 *                 extras: { objectType, class, roomName, floorName,
 *                           confidence, dimensionsEstimated, dimensionsBasis,
 *                           placeholder, sourceScanIds, captureIndex,
 *                           facts, factSources, aiLabel, labelSource, origin,
 *                           placement, sceneObjectId, obb, reviewedByUser, … }
 *         Group "scene-planes" / "scene-meshes" ← the runtime's room structure, when it has
 *                                                   one (./scene-gltf.ts); never a `label` key
 *
 * All metadata lives in node.userData which GLTFExporter writes to `extras`.
 *
 * EVERY node above — not only the detections — carries a ScanProvenance stamp
 * (`sessionId`, `capturedAt`; see src/shared/provenance.ts), because
 * `roomName`/`floorName` are place labels rather than identity: two
 * walkthroughs of the same room both write `Room_Unknown`, so without the
 * stamp the geometry of a merged file would be anonymous. `scanId` is the one
 * provenance field the client does not write — the server derives it from the
 * stored filename and stamps it during the optimize pass. The one node that
 * stays bare is the wireframe child of a detection mesh: it is a rendering
 * artifact, not a logical object, and stamping it would double-count in any
 * traversal that does not guard the way hasLabelledAncestor() does.
 */
import { roomWithMark, stillReviewed, SyncReviewChanged, withFloorMark, type ReviewedSync } from '../ar/floor-mark.ts'
import { sceneWithRoomPlan } from '../ar/room-plan-scene.ts'
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { packOfflineScan } from './offline-glb.ts'
import type { DetectionStore, StoredDetection } from '../scene/store'
import type { PointCloud } from '../scene/pointcloud'
import type { LidarCloud } from '../scene/lidar-cloud.ts'
import type { Pose, SceneCapability } from '../ar/provider'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { SIGN_IN_STATUSES, holdScanUpload, tagQueuedScan } from '../page-upload-queue.ts'
import { showQueueNotice } from '../ui/queue-notice.ts'
import { loginAsks } from '../ui/server-setting.ts'
import type { ScanProvenance } from '../shared/provenance'
import type { ScanEntry } from '../project/project-store'
import type { GeoFix } from '../geo/geo-tracker'
import { bearingReferenceOf } from '../geo/compass-heading.ts'
import type { ObjectBox, ObjectFactSources, RoomOutline, RoomPlanRoom, ScanQualitySummary, SceneGraphSummary } from '../world/types'
import { ROOM_PLAN_PART } from '../world/room-plan.ts'
import type { GeoSession } from '../world/geo-session.ts'
import type { FrameEpochsSidecar } from '../ar/frame-epoch'
import { apiUrl, isCapacitorShell } from '../shared/api-base.ts'
// One colour per label, shared with the scanner's lists and the mock CV palette (F-44).
import { labelDisplayHex } from '../shared/cv-palette.ts'
import { calibrationFrameIdOf } from '../world/frame-replacement.ts'
import { CROP_FIELD_PREFIX, cropReference } from '../shared/scan-crops.ts'
import { captureDestination, type ScanDestination, verifyDestination } from '../shared/scan-destination.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { destinationFetch, scanOutboxForCapture } from '../capture/scan-outbox-page.ts'
import { syncReceipt, type SyncPointStatus, type FinishedWalk, type UploadProgress } from '../capture/scan-outbox.ts'
import { OBJECT_FACT_KEYS, isFactsEmpty } from '../shared/object-facts.ts'
import { isObjectId } from '../shared/object-id.ts'
import { isMeasuredBox, reviewedByUser } from '../spatial/resolver.ts'
import { floorYOfScene, sceneGraphForSidecar, sceneMeshesGroup, scenePlanesGroup } from './scene-gltf.ts'
import { isSceneObjectVolume } from '../scene/scene-objects.ts'
import { lidarGroup, lidarSnapshot, type LidarSnapshot } from './lidar-gltf.ts'

// Whether any field of a detection came from a person; it lives with the other detection predicates, and the export's
// callers have always imported it from here.
export { reviewedByUser }

/** Infer a broad semantic class from the VLM label string */
function inferClass(label: string): string {
  const l = label.toLowerCase()
  if (/wall|floor|ceiling|stair|column|ramp/.test(l)) return 'architecture'
  if (/door|window/.test(l)) return 'opening'
  if (/chair|sofa|couch|bed|desk|table|shelf|lamp|plant/.test(l)) return 'furniture'
  if (/sink|toilet|tub|shower|countertop|cabinet/.test(l)) return 'fixture'
  if (/monitor|tv|laptop|appliance/.test(l)) return 'electronics'
  if (/outlet|switch|vent|light/.test(l)) return 'infrastructure'
  return 'object'
}

/**
 * Whether a detection gets a box in the GLB and an entry in the upload. The server numbers only
 * the entries that survive detectionsFromMeta (server/main.ts), which drops an empty label and a
 * position that is not a finite number (JSON writes NaN as null). This check drops the same
 * entries, so both sides number the same boxes. Neither side trims the label, so a whitespace-only
 * label is kept on both sides.
 */
/**
 * The scene for the sidecar, without the object volumes a person deleted from the scan. Every object volume
 * (isSceneObjectVolume) is in the store as a detection until someone deletes it (src/scene/scene-objects.ts), so a
 * volume no exported detection names by sceneObjectId was deleted, or has not been synced yet; either way it stays out,
 * or the server's floor plan would draw it again (buildScenePlan draws every volume no detection names). Volumes that
 * are never objects (structure, or a degenerate box) are kept as they are.
 */
export function volumesStillInScan(summary: SceneGraphSummary, detections: readonly StoredDetection[]): SceneGraphSummary {
  const named = new Set(detections.map((det) => det.sceneObjectId).filter((id): id is string => typeof id === 'string'))
  const volumes = summary.volumes.filter((volume) => !isSceneObjectVolume(volume) || named.has(volume.id))
  return volumes.length === summary.volumes.length ? summary : { ...summary, volumes }
}

function isBoxDetection(det: StoredDetection): boolean {
  const { x, y, z } = det.worldPos
  return det.label !== '' && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
}

/**
 * A detection's box as the GLB draws it: a finite centre, every side above 0 and a rotation with a length, the
 * rotation made unit. Null when there is none or it is not usable, and the placeholder box is drawn instead.
 */
function usableBox(box: ObjectBox | undefined): ObjectBox | null {
  if (!box) return null
  const { center, rotation, size } = box
  const numbers = [center?.x, center?.y, center?.z, size?.x, size?.y, size?.z, rotation?.x, rotation?.y, rotation?.z, rotation?.w]
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (!(size.x > 0 && size.y > 0 && size.z > 0)) return null
  const length = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w)
  if (length < 1e-6) return null
  return {
    center: { x: center.x, y: center.y, z: center.z },
    rotation: { x: rotation.x / length, y: rotation.y / length, z: rotation.z / length, w: rotation.w / length },
    size: { x: size.x, y: size.y, z: size.z },
    basis: box.basis,
  }
}

/**
 * The vision model's label of a detection, for the wire: its `aiLabel`, or, for a detection the model made before
 * `aiLabel` was kept, its first sighting's label. None for a tag placed by hand or an object of the room setup.
 */
function aiLabelOf(det: StoredDetection): string | undefined {
  if (det.aiLabel !== undefined) return det.aiLabel
  return (det.origin ?? 'vision') === 'vision' ? (det.observations?.[0]?.label ?? det.label) : undefined
}

/** The source of each fact present, spelled out: a fact with no recorded source is the model's. */
function factSourcesOf(det: StoredDetection): ObjectFactSources {
  const sources: ObjectFactSources = {}
  for (const key of OBJECT_FACT_KEYS) {
    if (det.facts?.[key] !== undefined) sources[key] = det.factSources?.[key] ?? 'vision'
  }
  return sources
}

/**
 * The fields of the wire convention a detection carries in both its GLB node's extras and its sidecar entry, so the
 * two cannot disagree: its facts with their sources, its labels' provenance, how it was placed, the scene object it is,
 * and its box. Absent fields are left out rather than written as null, except the two whose absence means 'vision'
 * (labelSource, origin), which are written out.
 */
function detectionWireFields(det: StoredDetection, obb: ObjectBox | null): Record<string, unknown> {
  const aiLabel = aiLabelOf(det)
  const facts = det.facts && !isFactsEmpty(det.facts) ? det.facts : null
  return {
    ...(facts ? { facts, factSources: factSourcesOf(det) } : {}),
    // Compact supporting views, without JPEGs, local session identifiers or raw model responses.
    observationCount: det.observations?.length ?? 0,
    ...(det.observations?.length ? { captureObservations: det.observations.slice(-16).map(view => ({
      captureIndex: view.captureIndex, captureTimestamp: view.captureTimestamp, label: view.label,
      confidence: view.confidence, worldPos: view.worldPos, bbox: view.bbox,
    })) } : {}),
    ...(Number.isFinite(det.lastSeenAt) ? { lastSeenAt: det.lastSeenAt } : {}),
    bboxFormat: 'normalized-xyxy',
    positionFrame: 'scan',
    ...(aiLabel !== undefined ? { aiLabel } : {}),
    labelSource: det.labelSource ?? 'vision',
    ...(det.descriptionSource ? { descriptionSource: det.descriptionSource } : {}),
    origin: det.origin ?? 'vision',
    ...(det.placement ? { placement: det.placement } : {}),
    ...(det.sceneObjectId ? { sceneObjectId: det.sceneObjectId } : {}),
    ...(obb ? { obb } : {}),
  }
}

/** The scene as it stands, or null when there is none or it cannot be read. One read per export. */
function sceneSnapshotOf(sceneGraph: SceneCapability | null | undefined): SceneGraphSummary | null {
  if (!sceneGraph) return null
  try {
    return sceneGraph.snapshot()
  } catch (err) {
    console.warn('[export] the scene could not be read, so the scan is exported without it:', err)
    return null
  }
}

/** Replay-only evidence. A simulated observation never enters the upload outbox. */
export interface SimulationTag {
  thingId: string
  simulatorAnchor?: { key: string; size: number[] }
  recognition?: import('../shared/recognition').RecognitionEvidence
  mask?: {
    id: string; sha256: string; pixel: [number, number]; iou: number; rangeM: number; ray: [number, number, number]
    views?: number[]; iouBasis?: 'projected-mask-consensus'
  }
}

export interface SimulationExport {
  provenance: {
    environment: string
    source: string
    depth: 'estimated' | 'simulator-geometry'
    surfaceRepair?: import('../simulation/surface-repair').SurfaceRepair
    origin: { lat: number; lon: number; altitude: number }
    [key: string]: unknown
  }
  tags: ReadonlyMap<string, SimulationTag>
  texture: { image: HTMLImageElement; uv: Float32Array }
}

function simulationFields(data: ExportData) {
  return data.simulation ? {
    simulated: true, simulation: data.simulation.provenance,
    scaleKind: 'estimated-metric', calibration: { status: 'uncalibrated', scaleKind: 'estimated-metric' },
  } : {}
}

/** Require a matching tag on replay. Observation fields come from detectionWireFields for both capture paths. */
function simulationTagFields(simulation: SimulationExport, objectId: string): SimulationTag {
  const tag = simulation.tags.get(objectId)
  if (!tag) throw new Error('Missing simulation evidence for ' + objectId)
  return tag
}

export interface ExportData {
  /** The walk's identity, frozen before the camera opens. The direct fallback also
   * uses the original fetch, before the generic queue can capture a second copy. */
  walkUpload?: { destination: Promise<ScanDestination | null>; send: typeof fetch }
  store: Pick<DetectionStore, 'currentRunDetections' | 'sessionId' | 'serverSessionOfThisRun'>
  simulation?: SimulationExport
  pointCloud: PointCloud
  poseHistory: Array<Pose & { epoch?: number }>
  scanEntry?: ScanEntry   // project/floor/room assignment (optional)
  geoFix?: GeoFix         // GPS/bearing/address: the best fix of the walk's first minute, else the one at export (optional)
  geoSession?: GeoSession | null   // what the walk recorded of where it was and which way it faced (src/world/geo-session.ts); absent or null: not recorded
  /**
   * This device's answer to the address question (src/geo/geocode-consent.ts): true lets the Scan server look up the
   * scan's street (server/gis/scan_address.ts), false says no. Absent when it was not asked, which the server reads as no.
   */
  geoAddressLookup?: boolean
  qualitySummary?: ScanQualitySummary
  /**
   * Which stretches of tracking the scan was recorded in, and the discontinuities between
   * them (`ScanFrameEpochLog.snapshot()`, src/ar/frame-epoch.ts). Written into the sidecar
   * and the GLB extras as `frameEpochs`. Absent from a caller that does not track them,
   * and then written as `null`, which says "not recorded", never "no shifts".
   */
  frameEpochs?: FrameEpochsSidecar
  /**
   * The runtime's room structure (`provider.sceneGraph`), where it has one: written as the `scene-planes` and
   * `scene-meshes` groups and the sidecar's `sceneGraph` (./scene-gltf.ts), and its floor plane gives `floorY`.
   * Absent or null: a scan with no scene, exported as it always was.
   */
  sceneGraph?: SceneCapability | null
  reviewedSync?: ReviewedSync
  /** An explicit solo save must stay solo even if AR refines the floor while waiting. */
  omitPhoneSync?: boolean
  /**
   * The room Apple's RoomPlan took as the scan ended, on an iPhone or iPad with LiDAR (src/ar/room-model.ts). Sent as the
   * upload's `roomPlan` part, JSON text beside `file` and `metadata`, which the server keeps as `<base>.roomplan.json`
   * (server/room_plan.ts). The GLB and the metadata have it through `sceneGraph`, which it is part of by then. Absent or
   * null: no part is sent, and the upload is what it always was.
   */
  roomPlan?: RoomPlanRoom | null
  /** What came of asking RoomPlan for the room, as `roomOutline` in the scene extras. Absent or null: it was not asked. */
  roomOutline?: RoomOutline | null
  /**
   * The raw LiDAR depth points the walk kept, on an iPhone or iPad with LiDAR with the layer turned on (src/ar/lidar-layer.ts): written as
   * the `lidar-points` group (./lidar-gltf.ts) and as `lidarPointCount` and `lidar` in the scene extras and the upload's sidecar. Absent,
   * null or empty: none of that is written, and the scan has exactly the nodes and keys it always had.
   */
  lidarCloud?: LidarCloud | null
  /**
   * The bytes of this export's own upload as they go, for Finish's progress bar (src/ui/fp/finish-sheet.ts). Only the
   * outbox's first try reports them (src/capture/scan-outbox.ts). Absent: the upload is sent with fetch, as it always was.
   */
  onUploadProgress?: UploadProgress
  /** The walk this export ends, so the phone's own record of it can go once the server has the scan (src/capture/walk-records.ts). */
  walk?: FinishedWalk
}

export interface ExportOptions {
  download?: boolean
  upload?: boolean
  filenamePrefix?: string
  autoSaved?: boolean
  /** With `upload`: only keep the scan in the scan outbox (CapturedScan.hold). `upload` is then 'skipped', and `keptOnDevice` says whether it was kept. */
  hold?: boolean
}

/**
 * What became of the server upload.
 *
 * `uploadedFilename` alone cannot say: it is absent for three different
 * reasons — queued offline, rejected by the server, or never attempted — and
 * callers were treating all three as "sync failed". A scan sitting safely in
 * the offline queue is not a failure, and telling the user it is teaches them
 * to distrust a message that is usually wrong.
 */
export type UploadOutcome =
  /** The server has it; `uploadedFilename` is set. */
  | 'uploaded'
  /** Kept on the device for a later try: the phone is offline, the server wants a sign-in (`heldForSignIn`), or it did not take the scan this time. */
  | 'queued-offline'
  /** The server rejected it, or the request errored. A scan the outbox kept says so in `keptOnDevice`. */
  | 'failed'
  /** No upload was requested (`upload: false`, or `hold`). */
  | 'skipped'

export interface ExportResult {
  /** Sidecar for a local simulation download, serialized exactly as for an upload. */
  metadata?: string
  filename: string
  size: number
  uploadedFilename?: string
  syncPointStatus?: SyncPointStatus
  upload: UploadOutcome
  /** With 'queued-offline': it waits for the person to sign in, not for the network (src/ui/queue-notice.ts says so). */
  heldForSignIn?: boolean
  /**
   * Whether a local download was attempted under conditions that permit one.
   * False when `download: false`, when user activation had expired, and in the
   * phone apps, whose web view writes no file: the device then has no copy, so
   * callers must not say "saved locally".
   */
  savedLocally: boolean
  /**
   * Whether the scan is on this device, held by the scan outbox (src/capture/scan-outbox-page.ts), because the server has not
   * taken it at once: a scan kept for a later try, or one the server refused and that stays for the person to retry or delete.
   */
  keptOnDevice?: boolean
  /** The file's bytes, for a phone app with no Scan server to keep (src/ui/kept-models.ts). */
  glb: ArrayBuffer
}

/** Told of a scan an export uploaded: its server filename and the objectId of each tag it holds. */
export type ScanUploadListener = (filename: string, objectIds: readonly string[]) => void

const uploadListeners = new Set<ScanUploadListener>()

/**
 * Call `listener` after each upload the server took, with the scan's server filename and its tags' objectIds. Returns the
 * function that stops it. The scanner keeps them, so a tag edited after its scan went up is sent to that scan (TAM-5,
 * src/scene/uploaded-tags.ts), whichever of the page's saves uploaded it.
 */
export function onScanUploaded(listener: ScanUploadListener): () => void {
  uploadListeners.add(listener)
  return () => {
    uploadListeners.delete(listener)
  }
}

function tellUploadListeners(filename: string, objectIds: readonly string[]): void {
  for (const listener of [...uploadListeners]) {
    try {
      listener(filename, [...objectIds])
    } catch (err) {
      console.warn('[export] a listener failed after an upload:', err)
    }
  }
}

/** Tells the same listeners of a scan the outbox sent after its export had returned (src/main.ts, the outbox's `synced`). */
export function announceScanUploaded(filename: string, objectIds: readonly string[]): void {
  tellUploadListeners(filename, objectIds)
}

// Three's binary writer uses FileReader.loadend, which also fires after errors and aborts.
// Its final read can return null, and a failed earlier read can leave the promise unsettled.
async function packScan(scene: THREE.Scene, embeddedTexture: boolean): Promise<ArrayBuffer> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out preparing the GLB')), 60_000)
  })
  try {
    // Bound only serialization. A late result must never reach the outbox or the network.
    const result = await Promise.race([
      !embeddedTexture && typeof navigator !== 'undefined' && navigator.onLine === false
        ? packOfflineScan(scene)
        : new GLTFExporter().parseAsync(scene, { binary: true, includeCustomExtensions: false }),
      deadline,
    ])
    // Check the GLB v2 header and first JSON chunk without copying a potentially large scan.
    if (!(result instanceof ArrayBuffer) || result.byteLength < 20) throw new Error('Incomplete GLB')
    const header = new DataView(result, 0, 20)
    const jsonBytes = header.getUint32(12, true)
    if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 ||
        header.getUint32(8, true) !== result.byteLength || header.getUint32(16, true) !== 0x4e4f534a ||
        !jsonBytes || jsonBytes > result.byteLength - 20) throw new Error('Incomplete GLB')
    return result
  } finally {
    clearTimeout(timer)
  }
}

export async function exportToGLB(data: ExportData, options: ExportOptions = {}): Promise<ExportResult> {
  const review = data.reviewedSync
  if (review) data = { ...data, sceneGraph: review.scene, frameEpochs: review.frameEpochs }
  const { store, pointCloud, poseHistory, scanEntry, geoFix, geoSession, geoAddressLookup, qualitySummary, frameEpochs, sceneGraph } = data
  const {
    download = true,
    upload = true,
    filenamePrefix = 'room-scan',
    autoSaved = false,
    hold = false,
  } = options
  const scene = new THREE.Scene()
  scene.name = 'room-scan'

  // The runtime's room structure as it stands, read once, before anything is built, as the detections are below: the
  // file and its sidecar describe one moment of it.
  // A reviewed sync point's room was read before RoomPlan ran, and is tied to the floor it was reviewed on.
  const roomScene = review
    ? data.roomPlan ? sceneWithRoomPlan(review.room, data.roomPlan, review.frameEpochs.currentEpoch, { keepFloor: true }) : review.room
    : sceneSnapshotOf(sceneGraph)

  // The LiDAR layer's points as they stand, read once, for the same reason: the group below and the sidecar are made from this one
  // reading. Null for a scan with none, which writes nothing of the layer.
  const lidar = lidarSnapshot(data.lidarCloud)

  const bb = pointCloud.count > 0 ? pointCloud.boundingBox() : null
  // The floor of the epoch the scan's earliest points are in, from the ground object kept for
  // that epoch while scanning when there is one, else fitted afresh over that epoch's points.
  // A cloud that spans a frame shift has a floor in each frame, and the lowest of all of them
  // is not the floor of either. With no `frameEpochs` (a caller that does not track them) the
  // fit is over every point, as it always was. A floor plane the runtime found is the floor,
  // and the cloud's fit is the estimate for a scan without one.
  const floorEpoch = frameEpochs?.floorEpoch ?? undefined
  const keptFloor = floorEpoch === undefined
    ? undefined
    : frameEpochs?.epochs.find((entry) => entry.epoch === floorEpoch)?.ground
  const floorY = floorYOfScene(roomScene) ?? (pointCloud.count > 0 ? (keptFloor?.y ?? pointCloud.estimateFloorY(floorEpoch)) : 0)
  const floorName  = scanEntry?.floorId  ? `Floor_${scanEntry.floorId.slice(-4)}`  : 'Floor_Ground'
  const roomName   = scanEntry?.roomId   ? `Room_${scanEntry.roomId.slice(-4)}`    : 'Room_Unknown'
  const scanName   = scanEntry?.name ?? data.simulation?.provenance.environment ?? `scan-${store.sessionId.slice(-6)}`

  // The server session id, or null. `store.sessionId` may be a `local-…` id
  // when keyframe streaming never started, and a local id names no directory —
  // writing it here is what made every scan claim keyframes it did not have.
  // null is the honest value, and ScanManifest.sessionId already allows it.
  //
  // Only a session this page's AR run opened. A resumed record keeps the server id an earlier
  // run streamed under, and those keyframes are in that run's frame: named here, they would
  // tie this run's GLB and calibration to another run's frames (DetectionStore.serverSessionOfThisRun).
  const serverSessionId = store.serverSessionOfThisRun

  // One timestamp for the whole export. The scene extras, every node stamp and
  // the upload metadata must agree; four separate `new Date()` calls could
  // disagree by milliseconds, which is enough to make two records of the same
  // export look like two exports.
  const capturedAt = new Date().toISOString()

  // The file's name, here and not at the end: each crop's reference in the GLB is written under it (cropReference).
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const filename = `${filenamePrefix}-${ts}.glb`

  /**
   * Stamped onto every node the exporter writes. `scanId` is deliberately
   * absent — the client cannot know it; the server adds it during the optimize
   * pass (ticket 0004).
   */
  const nodeProvenance: ScanProvenance = {
    sessionId: serverSessionId, capturedAt,
    ...(data.simulation ? { simulated: true, scaleKind: 'estimated-metric' } : {}),
  }

  // One snapshot of the detections for the whole export, taken before anything is built. The
  // GLB's boxes and the upload's sidecar both read this list. GLTFExporter yields to the event
  // loop, so reading the live store again after it could let a label edit or an erase split the
  // file from its sidecar.
  //
  // Only the detections this page's AR run placed. The cloud, the poses and the calibration written below
  // are all in this run's frame, and a detection an earlier run saved (a reload, a loaded session) has its
  // position in another one: filed here it would be exported under a calibration it was never measured
  // against. Those stay in the record and out of the file. See DetectionStore.currentRunDetections.
  const detections = store.currentRunDetections()
  if (review && !stillReviewed(review, detections)) throw new SyncReviewChanged()
  // Recognition may add other objects after Save. The point itself must be the reviewed tag.
  const boxes = [...detections].map(([key, tag]) => review && key === review.key ? review.tag : tag).filter(isBoxDetection)

  scene.userData = {
    generator:       'ci-spatial',
    version:         '2.0',
    capturedAt,
    sessionId:       serverSessionId,
    scanName,
    floorName,
    roomName,
    projectId:       scanEntry?.projectId ?? null,
    areaId:          scanEntry?.areaId ?? null,
    autoSaved,
    pointCount:      pointCloud.count,
    detectionCount:  boxes.length,
    poseCount:       poseHistory.length,
    qualitySummary:  qualitySummary ?? null,
    frameEpochs:     frameEpochs ?? null,
    calibration:     scanEntry?.calibration ?? null,
    ...simulationFields(data),
    boundingBox:     bb,
    floorY,
    // ── Geo metadata ─────────────────────────────────────────────────────────
    geoLat:          geoFix?.lat          ?? null,
    geoLng:          geoFix?.lng          ?? null,
    geoAccuracy:     geoFix?.accuracy     ?? null,
    geoAltitudeM:    geoFix?.altitudeM    ?? null,
    geoBearing:      geoFix?.bearing      ?? null,
    // The north geoBearing counts from (G31): 'magnetic' from the page's compass, 'true' from Core Location in the iOS shell.
    geoBearingReference: bearingReferenceOf(geoFix),
    geoAddress:      geoFix?.address      ?? null,
    geoDisplayAddress: geoFix?.displayAddress ?? null,
    ...(typeof geoAddressLookup === 'boolean' ? { geoAddressLookup } : {}),
    geoFixedAt:      geoFix?.fixedAt      ?? null,
    // Only when the walk recorded one: a caller with none gets the keys it always had.
    ...(geoSession ? { geoSession } : {}),
    // Only when the person kept the LiDAR layer and the walk recorded points: the keys of a scan without one are the keys it always had.
    ...(lidar ? { lidarPointCount: lidar.count, lidar: lidar.record } : {}),
    // Only when RoomPlan was asked.
    ...(data.roomOutline ? { roomOutline: data.roomOutline } : {}),
  }

  // ── Hierarchy: Scene > Floor group > Room group >Content ────────────────────
  const floorGroup = new THREE.Group()
  floorGroup.name = floorName
  floorGroup.userData = { type: 'floor', floorName, ...nodeProvenance }

  const roomGroup = new THREE.Group()
  roomGroup.name = roomName
  roomGroup.userData = { type: 'room', roomName, floorName, scanName, ...nodeProvenance }

  floorGroup.add(roomGroup)
  scene.add(floorGroup)

  // ── 1. Point cloud ──────────────────────────────────────────────────────────
  if (pointCloud.count > 0) {
    const positions = pointCloud.toFloat32Array()
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))

    // Counts by tracking epoch cannot reconstruct membership if late points
    // arrive out of order. Keep one POINTS mesh for existing readers and
    // bind each vertex to its own origin when more than one was recorded.
    const epochs = pointCloud.toEpochArray?.()
    if (epochs && epochs.length !== pointCloud.count) throw new Error('Mismatched point epochs')
    const mixed = epochs?.some(epoch => epoch !== epochs[0])
    if (epochs && mixed) geo.setAttribute('_FRAME_EPOCH', new THREE.BufferAttribute(epochs, 1))

    // Colour each point based on height (heatmap: blue=floor → red=ceiling)
    const colors = new Float32Array(pointCloud.count * 3)
    const { min: bbMin, max: bbMax } = pointCloud.boundingBox()
    const yRange = Math.max(bbMax.y - bbMin.y, 0.01)
    for (let i = 0; i < pointCloud.count; i++) {
      const t = Math.max(0, Math.min(1, (positions[i * 3 + 1] - bbMin.y) / yRange))
      colors[i * 3]     = t               // R: 0→1 (floor=0, ceiling=1)
      colors[i * 3 + 1] = 1 - Math.abs(t * 2 - 1) // G: peak at mid-height
      colors[i * 3 + 2] = 1 - t           // B: 1→0
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))

    const mat = new THREE.PointsMaterial({ vertexColors: true, size: 0.035, sizeAttenuation: true })
    const cloud = new THREE.Points(geo, mat)
    cloud.name = 'point-cloud'
    cloud.userData = {
      type: 'slam_feature_points', count: pointCloud.count, roomName, floorName, ...nodeProvenance,
      ...(epochs && !mixed ? { frameEpoch: epochs[0] } : {}),
    }
    roomGroup.add(cloud)
  }

  // ── 1b. The raw LiDAR depth points, when the person kept the layer ──────────────────────────────────────────
  if (lidar) roomGroup.add(lidarGroup(lidar, { roomName, floorName }, nodeProvenance))

  // ── 2. Camera trajectory ────────────────────────────────────────────────────
  // Recovery may change the origin. One line through every sample would
  // draw a spurious diagonal across the room, even after tracking returns.
  const segments: Array<{ start: number, count: number, epoch?: number }> = []
  for (let start = 0; start < poseHistory.length;) {
    const epoch = poseHistory[start].epoch
    let end = start + 1
    while (end < poseHistory.length && poseHistory[end].epoch === epoch) end++
    if (end - start >= 2) segments.push({ start, count: end - start, epoch })
    start = end
  }
  for (const [index, { start, count, epoch }] of segments.entries()) {
    const pathPositions = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const p = poseHistory[start + i].position
      pathPositions[i * 3]     = p.x
      pathPositions[i * 3 + 1] = p.y
      pathPositions[i * 3 + 2] = p.z
    }
    const pathGeo = new THREE.BufferGeometry()
    pathGeo.setAttribute('position', new THREE.BufferAttribute(pathPositions, 3))
    const pathMat = new THREE.LineBasicMaterial({ color: 0xffeb3b })
    const path = new THREE.Line(pathGeo, pathMat)
    path.name = index === segments.length - 1 ? 'camera-path' : 'camera-path-segment-' + index
    path.userData = {
      type: 'camera_trajectory', poseCount: count, roomName, floorName, ...nodeProvenance,
      ...(epoch === undefined ? {} : { frameEpoch: epoch }),
    }
    roomGroup.add(path)
  }

  // ── 3. Estimated floor plane ────────────────────────────────────────────────
  if (bb) {
    const roomW = Math.max(bb.max.x - bb.min.x + 1.5, 1)
    const roomD = Math.max(bb.max.z - bb.min.z + 1.5, 1)
    const floorGeo = new THREE.PlaneGeometry(roomW, roomD)
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x263238,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    })
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.rotation.x = -Math.PI / 2
    floor.position.set(
      (bb.min.x + bb.max.x) / 2,
      floorY,
      (bb.min.z + bb.max.z) / 2,
    )
    floor.name = 'floor-plane'
    floor.userData = {
      objectType: 'estimated_floor', tag: 'floor',
      roomName, floorName,
      y: floorY, widthM: roomW, depthM: roomD,
      ...nodeProvenance,
    }
    roomGroup.add(floor)
  }

  // ── 4. Detected objects as labelled, metadata-rich boxes ─────────────────────
  // Each box's objectId, in the order of `boxes`: the sidecar names every entry by the node it describes.
  const objectIds: string[] = []
  // Each box's photo crop, by objectId: a file of the upload, never a data URL in the GLB (wave 25, ticket 0008).
  const crops = new Map<string, Uint8Array>()
  if (boxes.length > 0) {
    const detectionsGroup = new THREE.Group()
    detectionsGroup.name = 'detections'
    detectionsGroup.userData = { type: 'detections', roomName, floorName, ...nodeProvenance }

    let objIndex = 0
    for (const det of boxes) {
      objIndex++
      // A box the detection carries (a scene volume's or mesh's measured one, or the 2D box sized at the hit distance)
      // sizes and places the node. Without one the node is the placeholder it always was: image fractions times fixed
      // constants, flagged as such below.
      const obb = usableBox(det.obb)
      const measured = obb !== null && isMeasuredBox(obb)
      let bw: number
      let bh: number
      let bd: number
      if (obb) {
        bw = obb.size.x
        bh = obb.size.y
        bd = obb.size.z
      } else {
        const [x1, y1, x2, y2] = det.bbox
        bw = Math.max((x2 - x1) * 3.5, 0.25)
        bh = Math.max((y2 - y1) * 3.0, 0.20)
        bd = bw * 0.75
      }

      const boxGeo = new THREE.BoxGeometry(bw, bh, bd)
      const boxMat = new THREE.MeshStandardMaterial({
        color: labelDisplayHex(det.label),
        transparent: true,
        opacity: 0.30,
        roughness: 0.9,
      })
      const mesh = new THREE.Mesh(boxGeo, boxMat)
      if (obb) {
        mesh.position.set(obb.center.x, obb.center.y, obb.center.z)
        mesh.quaternion.set(obb.rotation.x, obb.rotation.y, obb.rotation.z, obb.rotation.w)
      } else {
        mesh.position.set(det.worldPos.x, det.worldPos.y, det.worldPos.z)
        mesh.quaternion.set(det.worldRot.x, det.worldRot.y, det.worldRot.z, det.worldRot.w)
      }

      const safeName = det.label.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '') || 'Object'
      // The node name is the safe label, an underscore and the index. The index is the box's place
      // among the boxes in this export, so it depends on isBoxDetection(): a detection the server
      // drops (empty label, position not finite) gets no box and takes no number, and the boxes
      // after it keep the numbers the server gives them.
      // The objectId is the detection's own stable id (src/shared/object-id.ts, TAM-4), written to
      // the node's extras and its sidecar entry: the viewer builds each LOD id from the scan id and
      // it, and the server (thingLikesForScan, server/thing_match.ts) from the sidecar entry. A
      // detection recorded before objectIds were stable has none, and its objectId is the node name,
      // as every export wrote it before. For a sidecar too old to name its nodes the server rebuilds
      // that name from the label and its place among the entries that survive detectionsFromMeta
      // (server/main.ts), which uses the raw label, untrimmed. Renaming either side of that older
      // key, or changing which boxes are numbered, orphans its saved edits, hides and focus.
      const nodeName = `${safeName}_${String(objIndex).padStart(3, '0')}`
      const objectId = isObjectId(det.objectId) ? det.objectId : nodeName
      mesh.name = nodeName
      objectIds.push(objectId)
      const crop = det.thumbnailDataUrl ? jpegOfDataUrl(det.thumbnailDataUrl) : null
      if (crop) crops.set(objectId, crop)

      mesh.add(new THREE.Mesh(boxGeo.clone(),
        new THREE.MeshBasicMaterial({ color: labelDisplayHex(det.label), wireframe: true, transparent: true, opacity: 0.8 })))

      mesh.userData = {
        objectId:           objectId,
        objectType:         'detection',
        ...(data.simulation ? simulationTagFields(data.simulation, objectId) : {}),
        class:              inferClass(det.label),
        label:              det.label,
        tag:                det.label.toLowerCase().replace(/\s+/g, '_'),
        roomName,
        floorName,
        confidence:         det.confidence,
        description:        det.description,
        // The crop is a file beside the scan, sent with the upload (uploadToServer): a path relative to this GLB, which
        // the server rewrites to the name it stores the scan under (server/scan_crops.ts). Readers still take the
        // `thumbnailDataUrl` every GLB before this one carries.
        thumbnailUrl:       crop ? cropReference(filename, objectId) : null,
        captureTimestamp:   det.captureTimestamp,
        worldPos:           det.worldPos,
        worldRot:           det.worldRot,
        bbox:               det.bbox,
        // No `dimensions`. They were image fractions times fixed constants, written
        // in metres with nothing to say they were guesses, and this file outlives
        // the session. The box is still drawn at those sizes, as a placeholder.
        // Leaving the field out hides nothing: the editor measures the box itself
        // and says its size. dimensionsEstimated is the flag it reads to call that
        // an estimated size (recordLines, src/viewer/picked-panel-model.ts).
        // A box the runtime measured (a scene volume, a scene mesh's bounds) is the one
        // exception: the node is that box, so its size is real and it is no placeholder.
        // One estimated from the 2D box at the hit distance sizes the node, and is still
        // an estimate and still a placeholder.
        dimensionsEstimated: !measured,
        dimensionsBasis:    obb ? obb.basis : 'placeholder',
        // The placeholder marker. The node name carries none.
        placeholder:        !measured,
        ...nodeProvenance,
        // Which capture produced this detection. It exists on WorldDetection,
        // is persisted to IndexedDB, and is the summary's "Scan #" column — the
        // GLB was the one artifact that dropped it, so a detection lost its
        // capture attribution in exactly the file that outlives the session.
        // Omitted rather than null when absent: "not attributed" and
        // "attributed to nothing" are different claims.
        ...(det.captureIndex !== undefined ? { captureIndex: det.captureIndex } : {}),
        // NOTE: this holds a *session* id under a *scan* id's name, and has no
        // readers anywhere today. Left as-is beyond dropping local ids; giving
        // it real scan ids is wave 08's cross-session correspondence work.
        sourceScanIds:      serverSessionId ? [serverSessionId] : [],
        // True once any field came from a person: a tag placed by hand, a label, a description or a fact typed.
        reviewedByUser:     reviewedByUser(det),
        ignored:            false,
        structuralCategory: inferClass(det.label) === 'architecture' ? 'structural' : 'non-structural',
        // The facts, the labels' provenance, the placement and the box: the same fields the sidecar entry carries.
        ...detectionWireFields(det, obb),
      }

      detectionsGroup.add(mesh)
    }

    roomGroup.add(detectionsGroup)
  }

  // ── 5. The runtime's room structure: planes and meshes (./scene-gltf.ts) ──
  // The sidecar carries the scene as a summary, naming the GLB node each kept mesh is in.
  let sidecarScene: SceneGraphSummary | null = null
  if (roomScene && sceneGraph) {
    const planes = scenePlanesGroup(roomScene.planes ?? [], nodeProvenance)
    if (planes) roomGroup.add(planes)
    const meshes = sceneMeshesGroup(roomScene.meshes ?? [], (id) => sceneGraph.meshGeometry(id), nodeProvenance)
    if (data.simulation) {
      // Preserve the colour of the estimated surface. The background used to
      // fill the viewer's disocclusions has no depth and is never exported.
      const node = meshes.group?.children[0]
      const { image, uv } = data.simulation.texture
      if (!(node instanceof THREE.Mesh) || node.geometry.attributes.position.count * 2 !== uv.length) {
        throw new Error('Missing simulation mesh or texture coordinates')
      }
      node.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
      const map = new THREE.Texture(image)
      map.colorSpace = THREE.SRGBColorSpace
      map.userData.mimeType = 'image/jpeg'
      node.material = new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide })
    }
    if (meshes.group) roomGroup.add(meshes.group)
    const summary = sceneGraphForSidecar(volumesStillInScan(roomScene, boxes), meshes.kept)
    const marked = review
      ? withFloorMark(review.mark, summary, boxes, frameEpochs?.currentEpoch)
      : roomWithMark(data.omitPhoneSync ? undefined : sceneGraph, summary, boxes, frameEpochs?.currentEpoch)
    if (review && !marked.syncAnchor) throw new SyncReviewChanged()
    if (marked.syncAnchor) scene.userData.syncAnchor = marked.syncAnchor
    sidecarScene = marked
  }

  // ── 6. Pack as GLB, trigger local download, and upload to server ──────────
  const buffer = await packScan(scene, !!data.simulation)

  const savedLocally = download ? triggerDownload(buffer, filename) : false
  console.log(
    `[export] GLB: ${(buffer.byteLength / 1024).toFixed(0)} KB,`,
    `${pointCloud.count} pts${lidar ? `, ${lidar.count} lidar pts` : ''}, ${poseHistory.length} poses, ${boxes.length} objects`,
  )

  let uploadedFilename: string | undefined
  let syncPointStatus: SyncPointStatus | undefined
  let uploadOutcome: UploadOutcome = 'skipped'
  let keptOnDevice = false
  let heldForSignIn = false
  let metadata: string | undefined
  if (data.simulation) {
    // Fail closed even if a caller leaves the live scanner's upload default on.
    metadata = scanMetadata(filename, data, boxes, objectIds, sidecarScene, autoSaved, capturedAt, serverSessionId, lidar)
  } else if (upload) {
    const result = await uploadToServer(buffer, filename, data, boxes, objectIds, crops, sidecarScene, autoSaved, capturedAt, serverSessionId, lidar, hold)
    uploadedFilename = result.filename
    syncPointStatus = result.syncPointStatus
    uploadOutcome = result.outcome
    keptOnDevice = result.keptOnDevice ?? false
    // What it waits for can be the login in front of the server, whose answer looks like none.
    heldForSignIn = result.heldForSignIn === true || (uploadOutcome === 'queued-offline' && await loginAsks(0))
    if (uploadedFilename) tellUploadListeners(uploadedFilename, objectIds)
  }
  return {
    filename, size: buffer.byteLength, uploadedFilename, upload: uploadOutcome, savedLocally, keptOnDevice, glb: buffer,
    ...syncReceipt(syncPointStatus),
    ...(metadata ? { metadata } : {}),
    ...(heldForSignIn ? { heldForSignIn } : {}),
  }
}

/** The bytes of a JPEG data URL (`data:image/jpeg;base64,…`), or null for any other kind of picture or a broken one. */
export function jpegOfDataUrl(dataUrl: string): Uint8Array | null {
  const match = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl)
  if (!match) return null
  try {
    const binary = atob(match[1]!.replace(/\s/g, ''))
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null
  } catch {
    return null
  }
}

/** Build both sidecars from the same snapshot as the binary, before any outbox or network access. */
function scanMetadata(
  filename: string,
  data: ExportData,
  boxes: StoredDetection[],
  objectIds: string[],
  sceneGraph: SceneGraphSummary | null,
  autoSaved: boolean,
  capturedAt: string,
  serverSessionId: string | null,
  lidar: LidarSnapshot | null,
): string {
  const { pointCloud, poseHistory, scanEntry, geoFix, geoSession, geoAddressLookup, qualitySummary, frameEpochs } = data
  // The generation of the Place's reference the scan was measured against (WP-08), when its calibration names one.
  const calibrationFrameId = calibrationFrameIdOf(scanEntry?.calibration)
  return JSON.stringify({
    detectionCount: boxes.length,
    labels: boxes.map(d => d.label),
    // `labels` above stays a plain string[] for process-scan's text summary
    // reader; this carries each detection's real world position/confidence
    // alongside its label so server-side thing-correspondence can match on
    // actual geometry instead of fabricating a position from array index.
    // Each entry names the GLB node it describes (`objectId`) and carries the
    // same facts, provenance, placement and box as that node's extras.
    detections: boxes.map((d, i) => ({
      objectId: objectIds[i],
      label: d.label,
      confidence: d.confidence,
      ...(data.simulation ? simulationTagFields(data.simulation, objectIds[i]!) : {}),
      bbox: d.bbox,
      captureTimestamp: d.captureTimestamp,
      reviewedByUser: reviewedByUser(d),
      worldPos: d.worldPos,
      worldRot: d.worldRot,
      description: d.description,
      ...(d.captureIndex !== undefined ? { captureIndex: d.captureIndex } : {}),
      ...detectionWireFields(d, usableBox(d.obb)),
    })),
    // The runtime's room structure, without mesh vertices (those are in the GLB). Absent for a scan with none.
    ...(sceneGraph ? { sceneGraph } : {}),
    exportedAt: new Date().toISOString(),
    capturedAt,
    // Server session id or null — main.ts reads this straight into
    // ScanManifest.sessionId, so a local id here would name a directory
    // that does not exist. See scene.userData above.
    sessionId:  serverSessionId,
    scanName: filename.replace(/\.glb$/, ''),
    projectId: scanEntry?.projectId ?? null,
    areaId: scanEntry?.areaId ?? null,
    floorId: scanEntry?.floorId ?? null,
    roomId: scanEntry?.roomId ?? null,
    projectTransform: scanEntry?.calibration?.sessionToProject ?? null,
    calibrationMethod: scanEntry?.calibration?.method ?? null,
    calibrationStatus: scanEntry?.calibration?.status ?? 'uncalibrated',
    // The unit the AR session ran in (src/world/scale-mode.ts), flat beside the tier as the two above
    // are. The whole record below carries both as well.
    scaleMode: scanEntry?.calibration?.scaleMode ?? null,
    scaleKind: scanEntry?.calibration?.scaleKind ?? null,
    // Flat as well as in the record below: a later job replaces that record, and the generation has to outlive it.
    // Left off when the calibration names none, so a sidecar for an unknown generation is what it always was.
    ...(calibrationFrameId === null ? {} : { calibrationFrameId }),
    calibration: scanEntry?.calibration ?? null,
    ...simulationFields(data),
    autoSaved,
    pointCount: pointCloud.count,
    poseCount: poseHistory.length,
    qualityStatus: qualitySummary?.status ?? null,
    qualityCoverageScore: qualitySummary?.coverageScore ?? null,
    qualityMissingAreas: qualitySummary?.missingAreas ?? null,
    qualityLowLightFrames: qualitySummary?.lowLightFrames ?? null,
    qualityDriftEvents: qualitySummary?.driftEvents ?? null,
    qualityReflectiveWarnings: qualitySummary?.reflectiveWarnings ?? null,
    qualityRecommendations: qualitySummary?.recommendations ?? [],
    qualitySummary: qualitySummary ?? null,
    // Which stretches of tracking the scan was recorded in. null when the caller did not
    // track them, which an old sidecar also lacks; the server reads neither as "no shifts".
    frameEpochs: frameEpochs ?? null,
    // Geo fields — written flat so the server can index them for /scan-locations
    geoLat:     geoFix?.lat          ?? null,
    geoLng:     geoFix?.lng          ?? null,
    geoAltitudeM: geoFix?.altitudeM  ?? null,
    geoAccuracy: geoFix?.accuracy    ?? null,
    geoBearing: geoFix?.bearing      ?? null,
    // Which north geoBearing counts from (G31): 'magnetic' or 'true', null without a bearing. A sidecar from before it is magnetic.
    geoBearingReference: bearingReferenceOf(geoFix),
    geoAddress: geoFix?.address      ?? null,
    geoDisplayAddress: geoFix?.displayAddress ?? null,
    // The address question's answer (wave 32): the server names the scan after upload only on a yes. Absent when not asked.
    ...(typeof geoAddressLookup === 'boolean' ? { geoAddressLookup } : {}),
    geoFixedAt: geoFix?.fixedAt      ?? null,
    // What the walk recorded: the bearing of the session's +Z (true north) with its spread, the declination, the camera at the fix.
    // Absent when there is none, so a caller that records none sends the keys it always sent.
    ...(geoSession ? { geoSession } : {}),
    // The LiDAR layer, when the GLB holds one: the count (which the server's layer index reads) and what the layer is. Absent for a
    // scan without it, so a scan made with the layer off sends the keys it always sent.
    ...(lidar ? { lidarPointCount: lidar.count, lidar: lidar.record } : {}),
  })
}

/**
 * POST the GLB to the server's /upload-scan endpoint so it is persisted
 * in the scans/ folder and available in the 3D viewer.
 * Returns the server-assigned filename, or null when the upload failed.
 */
async function uploadToServer(
  buffer: ArrayBuffer,
  filename: string,
  data: ExportData,
  /**
   * The boxes the GLB was built from (see exportToGLB). Passed in rather than read from the store:
   * this runs after GLTFExporter has yielded, and the live store may have changed since.
   */
  boxes: StoredDetection[],
  /** Each box's GLB node name and objectId, in the order of `boxes`. */
  objectIds: string[],
  /** Each box's photo crop (a JPEG), by objectId: each is its own part, `crop:<objectId>`, of the same body. */
  crops: ReadonlyMap<string, Uint8Array>,
  /** The scene the GLB's planes and meshes were built from, as the sidecar carries it, or null for none. */
  sceneGraph: SceneGraphSummary | null,
  autoSaved: boolean,
  /** The export's single timestamp — same value the scene extras carry. */
  capturedAt: string,
  /**
   * The export's single session id — same value baked into the scene/node
   * extras. Passed rather than re-read from `store.sessionId`: GLTFExporter's
   * binary path yields to the event loop (FileReader), and a keyframe session
   * opening or rotating in that window could change the live value, making
   * the uploaded sidecar disagree with what the GLB itself already says.
   */
  serverSessionId: string | null,
  /** The LiDAR points the GLB's group was built from, or null for a scan without the layer: the sidecar names what the file holds. */
  lidar: LidarSnapshot | null,
  /** Keep the scan on the device and send nothing (ExportOptions.hold). */
  hold: boolean,
): Promise<{ filename?: string; syncPointStatus?: SyncPointStatus; outcome: UploadOutcome; keptOnDevice?: boolean; heldForSignIn?: boolean }> {
  const { scanEntry } = data
  try {
    const metadata = scanMetadata(filename, data, boxes, objectIds, sceneGraph, autoSaved, capturedAt, serverSessionId, lidar)
    // Kept on the device before it is sent, and sent again until the server holds it (src/capture/scan-outbox.ts). Only the
    // writer page has an outbox: a read-only tab, or a page whose database would not open, keeps the one upload below.
    const target = await data.walkUpload?.destination
    const outbox = scanOutboxForCapture()
    if (hold && !outbox) return { outcome: 'skipped' }
    if (outbox) {
      const kept = await outbox.capture({
        destination: target ?? null,
        filename,
        sessionId: serverSessionId,
        scanKey: scanEntry?.scanId ?? null,
        autoSaved,
        objectIds,
        ...(data.walk ? { walk: data.walk } : {}),
        ...(hold ? { hold } : {}),
        ...(data.reviewedSync ? { syncPointRequested: true } : {}),
        ...(scanEntry?.projectId && scanEntry.newArea ? { newRoom: { projectId: scanEntry.projectId, area: scanEntry.newArea } } : {}),
        ...(scanEntry?.projectId ? { projectId: scanEntry.projectId } : {}),
        ...(scanEntry?.areaId ? { areaId: scanEntry.areaId } : {}),
        body: {
          glb: new Uint8Array(buffer),
          metadata,
          roomPlan: data.roomPlan ? JSON.stringify(data.roomPlan) : null,
          crops: [...crops].map(([objectId, jpeg]) => ({ objectId, jpeg })),
        },
        ...(data.onUploadProgress ? { onProgress: data.onUploadProgress } : {}),
      })
      if (hold) return { outcome: 'skipped', keptOnDevice: kept.outcome === 'queued' }
      if (kept.outcome === 'uploaded') return { filename: kept.filename, outcome: 'uploaded', ...syncReceipt(kept.syncPointStatus) }
      if (kept.outcome === 'queued' && kept.heldForSignIn) return { outcome: 'queued-offline', keptOnDevice: true, heldForSignIn: true }
      if (kept.outcome === 'queued') return { outcome: 'queued-offline', keptOnDevice: true }
      return { outcome: 'failed', keptOnDevice: kept.localId !== null }
    }
    const form = new FormData()
    form.append('file', new Blob([buffer], { type: 'model/gltf-binary' }), filename)
    form.append('metadata', metadata)
    if (data.roomPlan) form.append(ROOM_PLAN_PART, JSON.stringify(data.roomPlan))
    // In the one body, so the offline queue (public/sw.js), which stores the body whole, keeps the crops with the scan.
    for (const [objectId, crop] of crops) {
      form.append(`${CROP_FIELD_PREFIX}${objectId}`, new Blob([crop as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), `${objectId}.jpg`)
    }
    const url = apiUrl('/upload-scan')
    // A walk without working IndexedDB gets one checked attempt. Keep it open on
    // refusal instead of copying it into an older queue without an owner.
    if (data.walkUpload && (!target || !await verifyDestination(target))) return { outcome: 'failed' }
    // A different account might be active when a refused export returns.
    const ownerAtSend = captureDestination()
    const resp = data.walkUpload && target
      ? await destinationFetch(data.walkUpload.send, target)(url, { method: 'POST', body: form, headers: noQueueHeaders() })
      : await fetch(url, { method: 'POST', body: form, redirect: 'error' })
    // Which scan this is, so that a newer save of it can take the place of an autosave held for a sign-in.
    const tag = { scanKey: scanEntry?.scanId, autoSaved }
    // Queued offline is a 2xx, so the success branch below used to run and
    // destructure a `filename` the queued response does not carry — yielding
    // undefined, which the caller reports as a failed server sync for an
    // upload that was in fact stored safely and will replay on reconnect.
    // There is still no server filename to return; what changes is that the
    // log and the caller now describe what actually happened.
    if (isQueuedOffline(resp)) {
      await tagQueuedScan(resp, tag)
      console.log('[export] Offline — scan queued, will upload when the network returns')
      return { outcome: 'queued-offline' }
    }
    if (resp.ok) {
      const { filename: saved, roomPlan, roomPlanRejected, syncPointStatus } = await resp.json() as { filename: string; syncPointStatus?: unknown; roomPlan?: string; roomPlanRejected?: string }
      console.log(`[export] Uploaded to server: ${saved}`)
      // The room never costs the scan: the server says what became of it, and the scan is saved either way.
      if (roomPlan) console.log(`[export] The RoomPlan room went with it: ${roomPlan}`)
      if (roomPlanRejected) console.warn(`[export] The server did not keep the RoomPlan room: ${roomPlanRejected}`)
      return { filename: saved, outcome: 'uploaded', ...syncReceipt(syncPointStatus) }
    }
    // The server wants a sign-in. Nothing is wrong with the scan, and in an app this is its only copy, so it is kept on
    // the device and sent once the person has signed in. When it cannot be kept, this is the failure it looks like.
    if (!data.walkUpload && SIGN_IN_STATUSES.includes(resp.status) && await holdScanUpload(url, form, resp.status, tag, showQueueNotice, ownerAtSend)) {
      console.warn(`[export] The server wants a sign-in (${resp.status}): the scan is kept on this device until then`)
      return { outcome: 'queued-offline', heldForSignIn: true }
    }
    console.warn(`[export] Server upload failed: ${resp.status}`)
  } catch (err) {
    console.warn('[export] Server upload error:', err)
  }
  return { outcome: 'failed' }
}

/**
 * Save the GLB to the device via a synthetic anchor click.
 *
 * Returns whether the browser was still in a state where that can work, which
 * is *not* the same as "the click happened" — no API reports a completed
 * download. Getting here always costs several awaits (GLTFExporter's binary
 * path goes through FileReader), so by this point the user activation from the
 * tap that started the export has usually expired. Desktop Chrome allows the
 * download anyway; mobile Chrome drops it silently. Callers must therefore
 * treat `false` as "the device has no copy" and point the user at the server
 * copy instead of claiming a local save that never happened.
 *
 * The phone apps' web view writes no file for a blob download at all: Capacitor on iOS hands the blob URL to
 * the system and cancels the navigation, and the Android app has no download listener. Nothing is clicked there.
 */
function triggerDownload(buffer: ArrayBuffer, filename: string): boolean {
  if (isCapacitorShell()) return false

  // `navigator.userActivation` is absent on Safari; treat unknown as allowed
  // rather than suppressing a download that would in fact have worked.
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation
  const likelyAllowed = activation ? activation.isActive : true

  const blob = new Blob([buffer], { type: 'model/gltf-binary' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  // Firefox ignores clicks on anchors that are not in the document.
  a.hidden = true
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)

  if (!likelyAllowed) {
    console.warn('[export] Local download had no user activation — mobile browsers drop this silently; use the server copy.')
  }
  return likelyAllowed
}
