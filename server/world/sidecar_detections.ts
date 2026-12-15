/**
 * The `detections` an upload sidecar (`<base>.json`, the `metadata` of POST /upload-scan) carries, read once for every
 * server reader: thing correspondence (`detectionLikesForWorld` in server/main.ts), the memory push
 * (server/memory_push.ts) and the floor plan drawn from scene planes (server/floor_plan.ts). Each of the first two used to
 * parse the same three fields by hand.
 *
 * The scanner (src/export/gltf.ts) and the Unity Quest app write each entry as `{label, confidence, worldPos}` and,
 * from 0.2.2, `objectId` (the GLB node's), `description`, `facts`, `factSources`, `aiLabel`, `labelSource`, `origin`,
 * `placement`, `sceneObjectId` and `obb`; the Quest app adds `fields`, a person's own typed fields. A sidecar is a
 * client's text, so every field is checked here: a value of the wrong shape is left out on its own, and an entry with no
 * label or no numeric position is not a detection at all (a position given to it would be invented). The label is kept
 * exactly as written: thing correspondence derives the GLB node name from it when there is no `objectId`.
 *
 * Node-API-free, so a test can import it.
 */
import { cleanFactValue, FACT_SOURCES, OBJECT_FACT_KEYS } from '../../src/shared/object-facts.ts'
import { isObjectId } from '../../src/shared/object-id.ts'
import { readTagFields, type TagFields } from '../../src/shared/tag-fields.ts'
import type {
  FactSource, LabelSource, ObjectBox, ObjectFacts, ObjectFactSources, ObjectOrigin, ObjectPlacement, Quat, Vec3,
} from '../../src/world/types.ts'

type Bbox = [number, number, number, number]
interface CaptureObservation {
  label: string
  captureIndex?: number
  captureTimestamp: number
  confidence: number
  worldPos: Vec3
  bbox?: Bbox
}

export interface SidecarDetection {
  worldRot?: Quat
  bbox?: Bbox
  bboxFormat?: 'normalized-xyxy'
  captureIndex?: number
  captureTimestamp?: number
  lastSeenAt?: number
  descriptionSource?: LabelSource
  reviewedByUser?: boolean
  observationCount?: number
  captureObservations?: CaptureObservation[]
  /** As the client wrote it, not trimmed. Never empty. */
  label: string
  /** The detection's position in the scan frame (the AR session frame of the capture), metres. */
  worldPos: Vec3
  confidence: number | null
  /**
   * The GLB node's objectId, which the editor's object ids are built from: a stable id minted when the object was first
   * seen (src/shared/object-id.ts), or `<label>_<NNN>` from an exporter older than that.
   */
  objectId?: string
  /** A person's own typed fields (the Quest's `fields`, src/shared/tag-fields.ts), each checked; the bad ones left out. */
  fields?: TagFields
  description?: string
  facts?: ObjectFacts
  /** One source per fact present in `facts`; a fact the client gave no source for is 'vision'. */
  factSources?: ObjectFactSources
  /** The vision model's label, when a person relabelled the object on the phone. */
  aiLabel?: string
  labelSource?: LabelSource
  origin?: ObjectOrigin
  placement?: ObjectPlacement
  sceneObjectId?: string
  obb?: ObjectBox
}

/** Longest description kept from a sidecar, as for a person's own (MAX_DESCRIPTION_CHARS in ./patch_validate.ts). */
const MAX_DESCRIPTION_CHARS = 500
const MAX_ID_CHARS = 128
const MAX_LABEL_CHARS = 120

const ORIGINS: ReadonlySet<string> = new Set<ObjectOrigin>(['vision', 'user', 'scene'])
const LABEL_SOURCES: ReadonlySet<string> = new Set<LabelSource>(['vision', 'user', 'scene'])
const PLACEMENTS: ReadonlySet<string> = new Set<ObjectPlacement>([
  'scene-volume', 'scene-mesh', 'scene-plane', 'depth', 'hit-test', 'point-cloud', 'fallback', 'manual',
])
const BOX_BASES: ReadonlySet<string> = new Set<ObjectBox['basis']>(['scene-volume', 'scene-mesh', 'bbox-at-distance', 'manual'])

/** The box bases that are measurements (a scene volume or mesh the runtime knows), not estimates. */
export const MEASURED_BOX_BASES: ReadonlySet<ObjectBox['basis']> = new Set(['scene-volume', 'scene-mesh'])

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** {x, y, z} of three finite numbers, or undefined. */
export function readVec3(value: unknown): Vec3 | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  return finite(v['x']) && finite(v['y']) && finite(v['z']) ? { x: v['x'], y: v['y'], z: v['z'] } : undefined
}

/** {x, y, z, w} of four finite numbers that are not all zero, or undefined. */
export function readQuat(value: unknown): Quat | undefined {
  if (!value || typeof value !== 'object') return undefined
  const q = value as Record<string, unknown>
  if (!finite(q['x']) || !finite(q['y']) || !finite(q['z']) || !finite(q['w'])) return undefined
  const quat = { x: q['x'], y: q['y'], z: q['z'], w: q['w'] }
  return Math.hypot(quat.x, quat.y, quat.z, quat.w) > 1e-9 ? quat : undefined
}

/** A short single-line text of at most `max` characters, or undefined when empty or not text. */
function shortText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, max) : undefined
}

/** An oriented box with a positive size and a known basis, or undefined. */
export function readObjectBox(value: unknown): ObjectBox | undefined {
  if (!value || typeof value !== 'object') return undefined
  const box = value as Record<string, unknown>
  const center = readVec3(box['center'])
  const rotation = readQuat(box['rotation'])
  const size = readVec3(box['size'])
  const basis = box['basis']
  if (!center || !rotation || !size || typeof basis !== 'string' || !BOX_BASES.has(basis)) return undefined
  if (!(size.x > 0 && size.y > 0 && size.z > 0)) return undefined
  return { center, rotation, size, basis: basis as ObjectBox['basis'] }
}

/**
 * The facts of a sidecar entry, each value checked as a person's edit is (cleanFactValue: canonical units, Memory's
 * bounds). A value that fails is left out, with its source; the rest stay. Undefined when none is left.
 */
export function readFacts(value: unknown, sourcesValue: unknown): { facts: ObjectFacts; sources: ObjectFactSources } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const rawSources = sourcesValue && typeof sourcesValue === 'object' && !Array.isArray(sourcesValue)
    ? sourcesValue as Record<string, unknown>
    : {}
  const facts: ObjectFacts = {}
  const sources: ObjectFactSources = {}
  for (const key of OBJECT_FACT_KEYS) {
    if (raw[key] === undefined || raw[key] === null) continue
    const cleaned = cleanFactValue(key, raw[key])
    if (cleaned.problem !== undefined) continue
    ;(facts as Record<string, unknown>)[key] = cleaned.value
    const source = rawSources[key]
    sources[key] = typeof source === 'string' && (FACT_SOURCES as readonly string[]).includes(source) ? source as FactSource : 'vision'
  }
  return Object.keys(facts).length > 0 ? { facts, sources } : undefined
}

function readBbox(value: unknown): Bbox | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(n => finite(n) && n >= 0 && n <= 1)) return
  const [x, y, x2, y2] = value
  if (x < x2 && y < y2) return [x, y, x2, y2]
}

const index = (n: unknown): n is number => finite(n) && Number.isSafeInteger(n) && n >= 0

function captureDetails(detection: SidecarDetection, raw: Record<string, unknown>) {
  const rotation = readQuat(raw.worldRot)
  if (rotation) detection.worldRot = rotation
  if (index(raw.captureIndex)) detection.captureIndex = raw.captureIndex
  if (finite(raw.captureTimestamp)) detection.captureTimestamp = raw.captureTimestamp
  if (finite(raw.lastSeenAt)) detection.lastSeenAt = raw.lastSeenAt
  if (typeof raw.descriptionSource === 'string' && LABEL_SOURCES.has(raw.descriptionSource)) {
    detection.descriptionSource = raw.descriptionSource as LabelSource
  }
  if (typeof raw.reviewedByUser === 'boolean') detection.reviewedByUser = raw.reviewedByUser
  const bbox = readBbox(raw.bbox)
  if (bbox) {
    detection.bbox = bbox
    detection.bboxFormat = 'normalized-xyxy'
  }
  if (index(raw.observationCount)) detection.observationCount = raw.observationCount
  if (!Array.isArray(raw.captureObservations)) return
  for (const view of raw.captureObservations.slice(-16)) {
    const worldPos = readVec3(view?.worldPos)
    const label = shortText(view?.label, MAX_LABEL_CHARS)
    if (!label || !worldPos || !finite(view.captureTimestamp) || !finite(view.confidence) ||
        view.confidence < 0 || view.confidence > 1) continue
    const box = readBbox(view.bbox)
    detection.captureObservations ??= []
    detection.captureObservations.push({
      label, worldPos, confidence: view.confidence, captureTimestamp: view.captureTimestamp,
      ...(index(view.captureIndex) ? { captureIndex: view.captureIndex } : {}), ...(box ? { bbox: box } : {}),
    })
  }
}

/** The detections of a sidecar's `detections` value, in order. Anything that is not a list gives none. */
export function readSidecarDetections(value: unknown): SidecarDetection[] {
  if (!Array.isArray(value)) return []
  const out: SidecarDetection[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const label = typeof record['label'] === 'string' ? record['label'] : ''
    const worldPos = readVec3(record['worldPos'])
    if (!label || !worldPos) continue
    const detection: SidecarDetection = {
      label,
      worldPos,
      confidence: finite(record['confidence']) ? record['confidence'] : null,
    }
    captureDetails(detection, record)
    const objectId = record['objectId']
    if (isObjectId(objectId)) detection.objectId = objectId
    const description = typeof record['description'] === 'string' ? record['description'].trim().slice(0, MAX_DESCRIPTION_CHARS) : ''
    if (description) detection.description = description
    const facts = readFacts(record['facts'], record['factSources'])
    if (facts) {
      detection.facts = facts.facts
      detection.factSources = facts.sources
    }
    const aiLabel = shortText(record['aiLabel'], MAX_LABEL_CHARS)
    if (aiLabel) detection.aiLabel = aiLabel
    const labelSource = record['labelSource']
    if (typeof labelSource === 'string' && LABEL_SOURCES.has(labelSource)) detection.labelSource = labelSource as LabelSource
    const origin = record['origin']
    if (typeof origin === 'string' && ORIGINS.has(origin)) detection.origin = origin as ObjectOrigin
    const placement = record['placement']
    if (typeof placement === 'string' && PLACEMENTS.has(placement)) detection.placement = placement as ObjectPlacement
    const sceneObjectId = shortText(record['sceneObjectId'], MAX_ID_CHARS)
    if (sceneObjectId) detection.sceneObjectId = sceneObjectId
    const obb = readObjectBox(record['obb'])
    if (obb) detection.obb = obb
    const fields = readTagFields(record['fields'])
    if (fields) detection.fields = fields
    out.push(detection)
  }
  return out
}
