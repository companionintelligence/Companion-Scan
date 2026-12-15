/**
 * Prediction adapters: what a pipeline's output looks like to the harness. Each takes already-parsed JSON and gives a
 * `PredictionSet` (boxes, planes, named points), or throws a `FormatError` that names the field.
 *
 *  - `boxes`: the plain format of this harness (format.ts).
 *  - `scan-world`: a Scan world file (`WorldProject`, src/world/types.ts): one box per Thing. The position is the box
 *    centre. The size and turn are those of the Thing's representative observation's `box` (the sighting that made the Thing,
 *    the one `Thing.representativeTargetId` names) when it has one; else the size comes from the Thing's facts (`lengthMm`,
 *    `widthMm`, `heightMm`) when all three are there, with yaw 0 because a Thing with no box has no rotation.
 *  - `scan-sidecar`: a scan's upload sidecar (`<base>.json`, `detections`), read with the server's own reader
 *    (server/world/sidecar_detections.ts): the oriented box (`obb`) when a detection has one, else as a Thing.
 *  - `spatial-entities`: the output of Meta XR Operator's `openxr_list_spatial_entities`: `{base_space, entity_count,
 *    entities: [{name, semantic_label, bounding_box_2d, bounding_box_3d}]}`. Labels are folded onto Scan's tags with
 *    `normalizeSceneLabel`. A 3D box is an object; a 2D box of a structural label (floor, ceiling, wall face, door
 *    frame, window frame) is a plane. A 3D box's local axes are not assumed: the one most aligned with up is its
 *    vertical (Meta's scene volumes have +Z up, https://developers.meta.com/vr/documentation/unity/unity-scene-use-scene-anchors/).
 *
 * Nothing here reads the disk (load.ts does) and nothing here is a sample of anyone's data: the units of a file are
 * metres and its frame is the one the file says.
 */
import { isStructuralTag, normalizeSceneLabel } from '../../../src/shared/scene-labels.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { normalizeThingLabel } from '../../../server/thing_match.ts'
import {
  FormatError, PREDICTIONS_FORMAT, PLANE_KINDS, TRUTH_FORMAT, array, fail, finite, isRecord, parsePredictionBoxes, record, text, vec3,
  type PredictionDefaults, type PredictionSet, type Plane, type PlaneKind,
} from './format.ts'
import {
  TILT_TOLERANCE_DEG, boxFromPose, quatToMatrix, radToDeg, yawOfDirection,
  type Box3, type Quat, type Vec3,
} from './geometry.ts'

export type AdapterKind = 'boxes' | 'scan-world' | 'scan-sidecar' | 'spatial-entities'

export const ADAPTER_SHAPES: Record<AdapterKind, string> = {
  'boxes': `a plain prediction file ("format": "${PREDICTIONS_FORMAT}")`,
  'scan-world': 'a Scan world file (a "things" list and a "worldId")',
  'scan-sidecar': 'a Scan scan sidecar (a "detections" list)',
  'spatial-entities': 'the output of openxr_list_spatial_entities ("entities" and "base_space")',
}

/** Which adapter reads this value, or null when it is none of the shapes. A ground-truth file is none of them. */
export function detectShape(value: unknown): AdapterKind | null {
  if (!isRecord(value)) return null
  if (value['format'] === PREDICTIONS_FORMAT) return 'boxes'
  if (value['format'] === TRUTH_FORMAT) return null
  if (Array.isArray(value['entities']) && 'base_space' in value) return 'spatial-entities'
  if (Array.isArray(value['things']) && typeof value['worldId'] === 'string') return 'scan-world'
  if (Array.isArray(value['detections'])) return 'scan-sidecar'
  return null
}

/** Reads a value with the adapter its shape calls for. */
export function adaptPredictions(value: unknown, where: string, defaults: PredictionDefaults = {}): PredictionSet {
  const kind = detectShape(value)
  if (kind === 'boxes') return parsePredictionBoxes(value, where, defaults)
  if (kind === 'spatial-entities') return fromSpatialEntities(value, where, defaults)
  if (kind === 'scan-world') return fromScanWorld(value, where, defaults)
  if (kind === 'scan-sidecar') return fromScanSidecar(value, where, defaults)
  throw new FormatError(`${where}: not a prediction file; the readers know ${Object.values(ADAPTER_SHAPES).join(', ')}`)
}

function emptySet(where: string, defaults: PredictionDefaults, pipeline: string): PredictionSet {
  return {
    roomId: defaults.roomId ?? fail(where, 'the room is not named: use a file name of the form <roomId>.json, or name the room with --room'),
    scanId: defaults.scanId ?? 'scan-1',
    pipeline,
    boxes: [],
    planes: [],
    points: {},
    measurements: [],
    notes: [],
  }
}

const countNote = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

// ── Scan world and sidecar ──────────────────────────────────────────────────────────────────────

function xyz(value: unknown, where: string): Vec3 {
  const point = record(value, where)
  return [finite(point['x'], `${where}.x`), finite(point['y'], `${where}.y`), finite(point['z'], `${where}.z`)]
}

function xyzw(value: unknown, where: string): Quat {
  const q = record(value, where)
  return [finite(q['x'], `${where}.x`), finite(q['y'], `${where}.y`), finite(q['z'], `${where}.z`), finite(q['w'], `${where}.w`)]
}

/** [length, height, width] in metres from a Thing's or a detection's facts, when all three are there. */
function sizeFromFacts(facts: unknown): Vec3 | null {
  if (!isRecord(facts)) return null
  const [length, width, height] = ['lengthMm', 'widthMm', 'heightMm'].map((key) => facts[key])
  if (![length, width, height].every((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)) return null
  return [(length as number) / 1000, (height as number) / 1000, (width as number) / 1000]
}

export function fromScanWorld(value: unknown, where: string, defaults: PredictionDefaults = {}): PredictionSet {
  const file = record(value, where)
  const set = emptySet(where, defaults, 'scan world')
  const best = new Map<string, number>()
  // Each Thing's representative sighting is the one whose targetId the Thing names: its box gives the Thing its size and turn.
  const boxes = new Map<string, { box: unknown; at: string }>()
  for (const [index, entry] of array(file['thingObservations'] ?? [], `${where}.thingObservations`).entries()) {
    const observation = record(entry, `${where}.thingObservations[${index}]`)
    const confidence = observation['confidence']
    if (typeof observation['thingId'] === 'string' && typeof confidence === 'number' && Number.isFinite(confidence)) {
      best.set(observation['thingId'], Math.max(best.get(observation['thingId']) ?? -Infinity, confidence))
    }
    if (typeof observation['thingId'] === 'string' && typeof observation['targetId'] === 'string' && observation['box'] !== undefined && observation['box'] !== null) {
      boxes.set(`${observation['thingId']}\n${observation['targetId']}`, { box: observation['box'], at: `${where}.thingObservations[${index}].box` })
    }
  }
  let unsized = 0
  let fromFacts = 0
  let tilted = 0
  const ids = new Set<string>()
  array(file['things'], `${where}.things`).forEach((entry, index) => {
    const at = `${where}.things[${index}]`
    const thing = record(entry, at)
    const id = text(thing['thingId'], `${at}.thingId`)
    if (ids.has(id)) fail(`${at}.thingId`, `the id "${id}" is used twice`)
    ids.add(id)
    const label = normalizeThingLabel(text(thing['canonicalLabel'], `${at}.canonicalLabel`))
    const center = xyz(thing['position'], `${at}.position`)
    const score = best.has(id) ? { score: best.get(id)! } : {}
    const representative = typeof thing['representativeTargetId'] === 'string' ? boxes.get(`${id}\n${thing['representativeTargetId']}`) : undefined
    if (representative) {
      const box = record(representative.box, representative.at)
      const size = xyz(box['size'], `${representative.at}.size`)
      if (!(size[0] > 0 && size[1] > 0 && size[2] > 0)) fail(`${representative.at}.size`, 'must have three sides greater than zero')
      const posed = boxFromPose({ id, label, center, rotation: xyzw(box['rotation'], `${representative.at}.rotation`), extents: size, ...score })
      if (posed.tilted) tilted++
      set.boxes.push(posed)
      return
    }
    const size = sizeFromFacts(thing['facts'])
    if (size === null) unsized++
    else fromFacts++
    set.boxes.push({ id, label, center, size, yaw: 0, ...score })
  })
  if (unsized > 0) set.notes.push(countNote(unsized, 'Thing has no size in its facts: it has no box to overlap, so the overlap metrics leave it out', 'Things have no size in their facts: they have no box to overlap, so the overlap metrics leave them out'))
  if (fromFacts > 0) set.notes.push('a Thing has no rotation: the boxes made from facts are not turned (yaw 0)')
  if (tilted > 0) set.notes.push(countNote(tilted, `Thing's box leans more than ${TILT_TOLERANCE_DEG} degrees and is scored as its axis-aligned bound`, `Things' boxes lean more than ${TILT_TOLERANCE_DEG} degrees and are scored as their axis-aligned bound`))
  return set
}

export function fromScanSidecar(value: unknown, where: string, defaults: PredictionDefaults = {}): PredictionSet {
  const file = record(value, where)
  const set = emptySet(where, defaults, 'scan sidecar')
  let unsized = 0
  let tilted = 0
  const ids = new Set<string>()
  readSidecarDetections(file['detections']).forEach((detection, index) => {
    let id = detection.objectId ?? `detection-${index + 1}`
    if (ids.has(id)) id = `${id}#${index + 1}`
    ids.add(id)
    const label = normalizeThingLabel(detection.aiLabel ?? detection.label)
    const score = detection.confidence === null ? {} : { score: detection.confidence }
    if (detection.obb) {
      const { center, rotation, size } = detection.obb
      const box = boxFromPose({ id, label, center: [center.x, center.y, center.z], rotation: [rotation.x, rotation.y, rotation.z, rotation.w], extents: [size.x, size.y, size.z], ...score })
      if (box.tilted) tilted++
      set.boxes.push(box)
      return
    }
    const size = sizeFromFacts(detection.facts)
    if (size === null) unsized++
    set.boxes.push({ id, label, center: [detection.worldPos.x, detection.worldPos.y, detection.worldPos.z], size, yaw: 0, ...score })
  })
  if (unsized > 0) set.notes.push(countNote(unsized, 'detection has neither an oriented box nor a size in its facts: the overlap metrics leave it out', 'detections have neither an oriented box nor a size in their facts: the overlap metrics leave them out'))
  if (tilted > 0) set.notes.push(countNote(tilted, `oriented box leans more than ${TILT_TOLERANCE_DEG} degrees and is scored as its axis-aligned bound`, `oriented boxes lean more than ${TILT_TOLERANCE_DEG} degrees and are scored as their axis-aligned bound`))
  return set
}

// ── Meta XR Operator spatial entities ───────────────────────────────────────────────────────────

function quat(value: unknown, where: string): Quat {
  if (!Array.isArray(value) || value.length !== 4) fail(where, 'must be a list of four numbers [x, y, z, w]')
  return [finite(value[0], `${where}[0]`), finite(value[1], `${where}[1]`), finite(value[2], `${where}[2]`), finite(value[3], `${where}[3]`)]
}

interface EntityPose {
  position: Vec3
  orientation: Quat
}

function entityPose(value: unknown, where: string): EntityPose {
  const center = record(record(value, where)['center'], `${where}.center`)
  return { position: vec3(center['position'], `${where}.center.position`), orientation: quat(center['orientation'], `${where}.center.orientation`) }
}

/**
 * A 2D box of a floor, ceiling, wall face, door frame or window frame as a plane, or null when it is not upright enough.
 * The 2D box's local x is its width, its local y its height and its local z its normal (a wall's +Z points out of it and
 * its +Y is up; a floor's +Z is up). A wall, door or window must have a horizontal normal and one in-plane axis within
 * the tolerance of vertical; a floor or ceiling a vertical normal.
 */
export function planeFromPose(id: string, kind: PlaneKind, pose: EntityPose, width: number, height: number, toleranceDeg = TILT_TOLERANCE_DEG): Plane | null {
  const matrix = quatToMatrix(pose.orientation)
  const widthAxis: Vec3 = [matrix[0][0], matrix[1][0], matrix[2][0]]
  const heightAxis: Vec3 = [matrix[0][1], matrix[1][1], matrix[2][1]]
  const normalUp = Math.abs(matrix[1][2])
  const base = { id, kind, center: pose.position }
  if (kind === 'floor' || kind === 'ceiling') {
    if (radToDeg(Math.acos(Math.min(1, normalUp))) > toleranceDeg) return null
    return { ...base, size: [width, height], yaw: yawOfDirection(widthAxis[0], widthAxis[2]) }
  }
  if (radToDeg(Math.asin(Math.min(1, normalUp))) > toleranceDeg) return null
  const heightIsUp = Math.abs(heightAxis[1]) >= Math.abs(widthAxis[1])
  const upAxis = heightIsUp ? heightAxis : widthAxis
  if (radToDeg(Math.acos(Math.min(1, Math.abs(upAxis[1])))) > toleranceDeg) return null
  return heightIsUp
    ? { ...base, size: [width, height], yaw: yawOfDirection(widthAxis[0], widthAxis[2]) }
    : { ...base, size: [height, width], yaw: yawOfDirection(heightAxis[0], heightAxis[2]) }
}

export function fromSpatialEntities(value: unknown, where: string, defaults: PredictionDefaults = {}): PredictionSet {
  const file = record(value, where)
  const set = emptySet(where, defaults, 'spatial entities')
  const ids = new Set<string>()
  const unique = (name: string, index: number): string => {
    const id = ids.has(name) ? `${name}#${index + 1}` : name
    ids.add(id)
    return id
  }
  const setAside = new Map<string, number>()
  const aside = (reason: string): void => void setAside.set(reason, (setAside.get(reason) ?? 0) + 1)
  let tilted = 0
  array(file['entities'], `${where}.entities`).forEach((entry, index) => {
    const at = `${where}.entities[${index}]`
    const entity = record(entry, at)
    const name = text(entity['name'], `${at}.name`)
    if (typeof entity['semantic_label'] !== 'string' || entity['semantic_label'].trim() === '') return aside('no semantic label')
    const tag = normalizeSceneLabel(entity['semantic_label']).tag
    if (tag === null) return aside('a label that is no object or structure (a room mesh)')
    const box2d = entity['bounding_box_2d'] === undefined || entity['bounding_box_2d'] === null ? null : record(entity['bounding_box_2d'], `${at}.bounding_box_2d`)
    const box3d = entity['bounding_box_3d'] === undefined || entity['bounding_box_3d'] === null ? null : record(entity['bounding_box_3d'], `${at}.bounding_box_3d`)
    if (isStructuralTag(tag)) {
      if (!(PLANE_KINDS as readonly string[]).includes(tag)) return aside(`structure that is not a plane kind (${tag})`)
      if (box2d === null) return aside(`${tag} without a 2D box`)
      const size = record(box2d['size'], `${at}.bounding_box_2d.size`)
      const width = finite(size['width'], `${at}.bounding_box_2d.size.width`)
      const height = finite(size['height'], `${at}.bounding_box_2d.size.height`)
      const pose2d = entityPose(box2d, `${at}.bounding_box_2d`)
      if (!(width > 0 && height > 0)) return aside('a box with a side of zero or less')
      const plane = planeFromPose(unique(name, index), tag as PlaneKind, pose2d, width, height)
      if (plane === null) return aside(`${tag} that leans more than ${TILT_TOLERANCE_DEG} degrees`)
      set.planes.push(plane)
      return
    }
    if (box3d === null) return aside('objects with a 2D box only')
    const size = record(box3d['size'], `${at}.bounding_box_3d.size`)
    const extents: Vec3 = [finite(size['width'], `${at}.bounding_box_3d.size.width`), finite(size['height'], `${at}.bounding_box_3d.size.height`), finite(size['depth'], `${at}.bounding_box_3d.size.depth`)]
    const pose = entityPose(box3d, `${at}.bounding_box_3d`)
    if (!extents.every((side) => side > 0)) return aside('a box with a side of zero or less')
    const box: Box3 = boxFromPose({ id: unique(name, index), label: normalizeThingLabel(tag), center: pose.position, rotation: pose.orientation, extents })
    if (box.tilted) tilted++
    set.boxes.push(box)
  })
  for (const [reason, count] of setAside) set.notes.push(countNote(count, `entity set aside: ${reason}`, `entities set aside: ${reason}`))
  if (tilted > 0) set.notes.push(countNote(tilted, `3D box leans more than ${TILT_TOLERANCE_DEG} degrees and is scored as its axis-aligned bound`, `3D boxes lean more than ${TILT_TOLERANCE_DEG} degrees and are scored as their axis-aligned bound`))
  return set
}
