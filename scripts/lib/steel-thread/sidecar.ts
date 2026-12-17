/**
 * The metadata part of a scan upload (the sidecar, tests/fixtures/scan-contract/scan-sidecar.json), the finalize body and
 * the Idempotency-Key, built from one scan of a synthetic room. A detection carries what the scanner writes for one: its
 * label, confidence, position and yaw, its GLB node's objectId, its size as facts (src/shared/object-facts.ts factsFromBox,
 * the function the scanner uses) and as an oriented box.
 */
import { createHash } from 'node:crypto'
import { factsFromBox } from '../../../src/shared/object-facts.ts'
import type { PredictionSet } from '../eval-rooms/format.ts'
import { yawQuat, type Box3, type Quat, type Vec3 } from '../eval-rooms/geometry.ts'
import type { Json } from './contract.ts'

export const GENERATOR = 'steel-thread (scripts/steel-thread.mjs)'
/** The transform the sidecar's projectTransform holds: the scan's own frame is the Place's frame (column-major, as the scanner writes it). */
export const IDENTITY_TRANSFORM: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** The tolerance the synthetic calibration is judged against, metres. */
export const CALIBRATION_TOLERANCE_M = 0.05

const vec = (value: Vec3): { x: number; y: number; z: number } => ({ x: value[0], y: value[1], z: value[2] })
const quat = (value: Quat): { x: number; y: number; z: number; w: number } => ({ x: value[0], y: value[1], z: value[2], w: value[3] })

/** One box of a scan as a sidecar detection. A box with no score or no size cannot be one, so it is refused. */
export function detectionOf(box: Box3): Record<string, Json> {
  if (typeof box.score !== 'number') throw new Error(`${box.id}: a detection needs a confidence, and this box has none`)
  const rotation = yawQuat(box.yaw)
  const detection: Record<string, Json> = {
    label: box.label,
    confidence: box.score,
    worldPos: vec(box.center),
    worldRot: quat(rotation),
    objectId: box.id,
    description: `synthetic ${box.label}`,
    labelSource: 'vision',
    origin: 'vision',
  }
  if (box.size !== null) {
    const facts: Record<string, Json> = {}
    for (const [key, value] of Object.entries(factsFromBox({ x: box.size[0], y: box.size[1], z: box.size[2] }))) {
      if (value !== undefined) facts[key] = value
    }
    const factSources: Record<string, Json> = {}
    for (const key of Object.keys(facts)) factSources[key] = 'vision'
    detection.facts = facts
    detection.factSources = factSources
    detection.obb = {
      center: vec(box.center),
      rotation: quat(rotation),
      size: vec(box.size),
      basis: 'bbox-at-distance',
    }
  }
  return detection
}

export interface SidecarInput {
  set: PredictionSet
  sessionId: string
  projectId: string
  scanName: string
  capturedAt: string
  keyframeCount: number
  pointCount: number
  /** The distance between the two points the synthetic calibration measured, as the scan saw them, metres. */
  separationM: number
}

/** The sidecar of one scan: every field the contract lists as required, and the Place and the calibration it is filed under. */
export function buildSidecar(input: SidecarInput): Record<string, Json> {
  const detections = input.set.boxes.map(detectionOf)
  return {
    detectionCount: detections.length,
    labels: detections.map((detection) => detection.label as string),
    detections,
    exportedAt: input.capturedAt,
    capturedAt: input.capturedAt,
    sessionId: input.sessionId,
    scanName: input.scanName,
    projectId: input.projectId,
    areaId: null,
    floorId: null,
    roomId: null,
    projectTransform: [...IDENTITY_TRANSFORM],
    calibrationMethod: 'two-point-ground',
    calibrationStatus: 'provisional',
    scaleMode: null,
    scaleKind: null,
    calibration: {
      method: 'two-point-ground',
      sessionToProject: [...IDENTITY_TRANSFORM],
      calibratedAt: input.capturedAt,
      status: 'provisional',
      separationM: input.separationM,
      residualM: 0,
      toleranceM: CALIBRATION_TOLERANCE_M,
      anchorBearingDeg: null,
      groundY: 0,
    },
    autoSaved: false,
    pointCount: input.pointCount,
    poseCount: input.keyframeCount,
    qualityStatus: null,
    qualityCoverageScore: null,
    qualityMissingAreas: null,
    qualityLowLightFrames: null,
    qualityDriftEvents: null,
    qualityReflectiveWarnings: null,
    qualityRecommendations: [],
    qualitySummary: null,
    frameEpochs: null,
    generator: GENERATOR,
  }
}

export interface FinalizeInput {
  glbFilename: string
  pointCount: number
  detectionCount: number
  poseCount: number
}

/** The body of `POST /sessions/:id/finalize` the scanner sends: the GLB it made and the export's counts. */
export function finalizeBody(input: FinalizeInput): Record<string, Json> {
  return {
    glbFilename: input.glbFilename,
    pointCount: input.pointCount,
    detectionCount: input.detectionCount,
    poseCount: input.poseCount,
  }
}

/** The Idempotency-Key of one scan upload: its session id, a colon, and the SHA-256 of the GLB in lowercase hex. */
export function uploadKeyOf(sessionId: string, glb: Uint8Array): string {
  return `${sessionId}:${createHash('sha256').update(glb).digest('hex')}`
}
