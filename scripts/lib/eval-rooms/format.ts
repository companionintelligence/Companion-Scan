/**
 * The two file formats of the room evaluation harness, version 1 (docs/testing/EVALUATION_ROOMS.md has the field-by-field
 * description and an example of each):
 *
 *  - a ground-truth room (`companion-scan/eval-room`): what a person checked by hand;
 *  - a plain prediction set (`companion-scan/eval-predictions`): one scan of one room, as boxes.
 *
 * Every number is metres, in a frame with +Y up and a right-handed set of axes, and every angle in a file is degrees (the
 * code works in radians). Labels go through the capture canon (`normalizeThingLabel`, server/thing_match.ts), so a truth
 * label and a prediction label that Scan files as one kind are one kind here too.
 *
 * A value of the wrong shape is a `FormatError` that names the file and the field, so a hand-written file can be fixed
 * from the message. Nothing here reads the disk.
 */
import { normalizeThingLabel } from '../../../server/thing_match.ts'
import { degToRad, radToDeg, type Box3, type SizedBox, type Vec3 } from './geometry.ts'

export const TRUTH_FORMAT = 'companion-scan/eval-room'
export const PREDICTIONS_FORMAT = 'companion-scan/eval-predictions'
export const REPORT_FORMAT = 'companion-scan/eval-report'
export const FORMAT_VERSION = 1

/** The kinds of plane a room can have. Each is a flat rectangle; a floor that is not a rectangle is several of them. */
export const PLANE_KINDS = ['floor', 'ceiling', 'wall', 'door', 'window'] as const
export type PlaneKind = (typeof PLANE_KINDS)[number]

/** `supported-by`: the subject rests on the object. `inside`: the subject is within the object's box. */
export const RELATION_KINDS = ['supported-by', 'inside'] as const
export type RelationKind = (typeof RELATION_KINDS)[number]

/**
 * A flat rectangle. For a wall, door or window `size` is [length, height] and the length runs along the yawed local x
 * axis, so yaw 0 is a wall along x and yaw 90 degrees a wall along z. For a floor or ceiling `size` is [extent along the
 * yawed local x axis, extent along the yawed local z axis]. `center` is the middle of the rectangle.
 */
export interface Plane {
  id: string
  kind: PlaneKind
  center: Vec3
  size: [number, number]
  yaw: number
  score?: number
}

export interface Relation {
  kind: RelationKind
  /** The id of a box. */
  subject: string
  /** The id of a box. */
  object: string
}

/** A distance somebody measured between two named points of the room, metres. */
export interface ScalePair {
  name?: string
  a: string
  b: string
  distanceM: number
}

/** A distance read off a prediction between two of the truth's named points, metres. */
export interface Measurement {
  a: string
  b: string
  distanceM: number
}

export interface TruthRoom {
  roomId: string
  title?: string
  /** Free text that says where the origin and the axes are in the room. */
  frameNote?: string
  boxes: SizedBox[]
  planes: Plane[]
  relations: Relation[]
  /** Named points, for the scale pairs and for a prediction to answer with. */
  points: Record<string, Vec3>
  scale: ScalePair[]
}

export interface PredictionSet {
  roomId: string
  scanId: string
  /** When the scan was taken, ISO 8601; the matcher takes scans oldest first. */
  capturedAt?: string
  /** What produced it, free text. */
  pipeline?: string
  boxes: Box3[]
  planes: Plane[]
  /** Named points as the prediction places them. */
  points: Record<string, Vec3>
  /** Distances read off the prediction directly. */
  measurements: Measurement[]
  /** What an adapter set aside or assumed, in words, for the report. */
  notes: string[]
}

export class FormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FormatError'
  }
}

export type Json = Record<string, unknown>

export const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

export function fail(where: string, message: string): never {
  throw new FormatError(`${where}: ${message}`)
}

export function record(value: unknown, where: string): Json {
  if (!isRecord(value)) fail(where, 'must be an object')
  return value
}

export function array(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) fail(where, 'must be a list')
  return value
}

export function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(where, 'must be a non-empty string')
  return value.trim()
}

export function finite(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(where, 'must be a finite number')
  return value
}

export function vec3(value: unknown, where: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) fail(where, 'must be a list of three numbers [x, y, z]')
  return [finite(value[0], `${where}[0]`), finite(value[1], `${where}[1]`), finite(value[2], `${where}[2]`)]
}

export function positive(value: unknown, where: string): number {
  const number = finite(value, where)
  if (!(number > 0)) fail(where, 'must be greater than zero')
  return number
}

function positiveSize3(value: unknown, where: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) fail(where, 'must be a list of three positive numbers [x, y, z]')
  return [positive(value[0], `${where}[0]`), positive(value[1], `${where}[1]`), positive(value[2], `${where}[2]`)]
}

function positiveSize2(value: unknown, where: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) fail(where, 'must be a list of two positive numbers [width, height]')
  return [positive(value[0], `${where}[0]`), positive(value[1], `${where}[1]`)]
}

function yawOf(item: Json, where: string): number {
  return item['yawDeg'] === undefined ? 0 : degToRad(finite(item['yawDeg'], `${where}.yawDeg`))
}

function checkHeader(file: Json, format: string, where: string): void {
  if (file['format'] !== format) fail(where, `"format" must be "${format}"`)
  if (file['version'] !== FORMAT_VERSION) fail(where, `"version" must be ${FORMAT_VERSION} (this reader knows version ${FORMAT_VERSION} only)`)
}

/** The frame a file declares: metres, +Y up, right-handed. The only one version 1 knows; anything else is refused, not guessed. */
function checkFrame(file: Json, where: string, required: boolean): string | undefined {
  if (file['units'] === undefined && file['frame'] === undefined && !required) return undefined
  if (file['units'] !== 'm') fail(where, '"units" must be "m": every length in a file is in metres')
  const frame = record(file['frame'], `${where}.frame`)
  if (frame['up'] !== 'y') fail(`${where}.frame`, '"up" must be "y": version 1 files use +Y up (convert a +Z-up source with (x, y, z) -> (x, z, -y))')
  if (frame['handedness'] !== 'right') fail(`${where}.frame`, '"handedness" must be "right"')
  return frame['note'] === undefined ? undefined : text(frame['note'], `${where}.frame.note`)
}

function uniqueId(seen: Set<string>, id: string, where: string): string {
  if (seen.has(id)) fail(where, `the id "${id}" is used twice`)
  seen.add(id)
  return id
}

function parsePlane(value: unknown, where: string, seen: Set<string>, fallbackId?: string): Plane {
  const item = record(value, where)
  const kind = item['kind']
  if (typeof kind !== 'string' || !(PLANE_KINDS as readonly string[]).includes(kind)) fail(`${where}.kind`, `must be one of ${PLANE_KINDS.join(', ')}`)
  const id = uniqueId(seen, item['id'] === undefined ? (fallbackId ?? fail(where, 'needs an "id"')) : text(item['id'], `${where}.id`), `${where}.id`)
  return {
    id,
    kind: kind as PlaneKind,
    center: vec3(item['center'], `${where}.center`),
    size: positiveSize2(item['size'], `${where}.size`),
    yaw: yawOf(item, where),
    ...(item['score'] === undefined ? {} : { score: finite(item['score'], `${where}.score`) }),
  }
}

function parsePoints(value: unknown, where: string): Record<string, Vec3> {
  if (value === undefined) return {}
  const points: Record<string, Vec3> = {}
  for (const [name, point] of Object.entries(record(value, where))) points[name] = vec3(point, `${where}.${name}`)
  return points
}

/** A ground-truth room file, checked. Throws `FormatError` with the file and field named. */
export function parseTruthRoom(value: unknown, where: string): TruthRoom {
  const file = record(value, where)
  checkHeader(file, TRUTH_FORMAT, where)
  const frameNote = checkFrame(file, where, true)
  const roomId = text(file['roomId'], `${where}.roomId`)
  const boxes: SizedBox[] = []
  const boxIds = new Set<string>()
  array(file['boxes'], `${where}.boxes`).forEach((entry, index) => {
    const at = `${where}.boxes[${index}]`
    const item = record(entry, at)
    boxes.push({
      id: uniqueId(boxIds, text(item['id'], `${at}.id`), `${at}.id`),
      label: normalizeThingLabel(text(item['label'], `${at}.label`)),
      center: vec3(item['center'], `${at}.center`),
      size: positiveSize3(item['size'], `${at}.size`),
      yaw: yawOf(item, at),
    })
  })
  const planeIds = new Set<string>()
  const planes = array(file['planes'] ?? [], `${where}.planes`).map((entry, index) => parsePlane(entry, `${where}.planes[${index}]`, planeIds))
  const relations = array(file['relations'] ?? [], `${where}.relations`).map((entry, index): Relation => {
    const at = `${where}.relations[${index}]`
    const item = record(entry, at)
    const kind = item['kind']
    if (typeof kind !== 'string' || !(RELATION_KINDS as readonly string[]).includes(kind)) fail(`${at}.kind`, `must be one of ${RELATION_KINDS.join(', ')}`)
    const subject = text(item['subject'], `${at}.subject`)
    const object = text(item['object'], `${at}.object`)
    for (const [field, id] of [['subject', subject], ['object', object]] as const) {
      if (!boxIds.has(id)) fail(`${at}.${field}`, `"${id}" is not the id of a box in this room`)
    }
    if (subject === object) fail(at, 'a box cannot relate to itself')
    return { kind: kind as RelationKind, subject, object }
  })
  const points = parsePoints(file['points'], `${where}.points`)
  const scale = array(file['scale'] ?? [], `${where}.scale`).map((entry, index): ScalePair => {
    const at = `${where}.scale[${index}]`
    const item = record(entry, at)
    const a = text(item['a'], `${at}.a`)
    const b = text(item['b'], `${at}.b`)
    if (a === b) fail(at, 'the two points of a pair must have different names')
    return {
      ...(item['name'] === undefined ? {} : { name: text(item['name'], `${at}.name`) }),
      a,
      b,
      distanceM: positive(item['distanceM'], `${at}.distanceM`),
    }
  })
  return {
    roomId,
    ...(file['title'] === undefined ? {} : { title: text(file['title'], `${where}.title`) }),
    ...(frameNote === undefined ? {} : { frameNote }),
    boxes,
    planes,
    relations,
    points,
    scale,
  }
}

export interface PredictionDefaults {
  roomId?: string
  scanId?: string
}

/** A plain prediction file, checked. `defaults` fill the room and scan ids a file leaves out (the loader takes them from the file name). */
export function parsePredictionBoxes(value: unknown, where: string, defaults: PredictionDefaults = {}): PredictionSet {
  const file = record(value, where)
  checkHeader(file, PREDICTIONS_FORMAT, where)
  checkFrame(file, where, false)
  const roomId = file['roomId'] === undefined ? (defaults.roomId ?? fail(where, '"roomId" is missing, and the file name does not give one')) : text(file['roomId'], `${where}.roomId`)
  const scanId = file['scanId'] === undefined ? (defaults.scanId ?? 'scan-1') : text(file['scanId'], `${where}.scanId`)
  const boxIds = new Set<string>()
  const boxes = array(file['boxes'] ?? [], `${where}.boxes`).map((entry, index): Box3 => {
    const at = `${where}.boxes[${index}]`
    const item = record(entry, at)
    return {
      id: uniqueId(boxIds, item['id'] === undefined ? `box-${index + 1}` : text(item['id'], `${at}.id`), `${at}.id`),
      label: normalizeThingLabel(text(item['label'], `${at}.label`)),
      center: vec3(item['center'], `${at}.center`),
      size: item['size'] === undefined || item['size'] === null ? null : positiveSize3(item['size'], `${at}.size`),
      yaw: yawOf(item, at),
      ...(item['score'] === undefined ? {} : { score: finite(item['score'], `${at}.score`) }),
    }
  })
  const planeIds = new Set<string>()
  const planes = array(file['planes'] ?? [], `${where}.planes`).map((entry, index) => parsePlane(entry, `${where}.planes[${index}]`, planeIds, `plane-${index + 1}`))
  const measurements = array(file['measurements'] ?? [], `${where}.measurements`).map((entry, index): Measurement => {
    const at = `${where}.measurements[${index}]`
    const item = record(entry, at)
    return { a: text(item['a'], `${at}.a`), b: text(item['b'], `${at}.b`), distanceM: positive(item['distanceM'], `${at}.distanceM`) }
  })
  if (file['capturedAt'] !== undefined && Number.isNaN(Date.parse(text(file['capturedAt'], `${where}.capturedAt`)))) fail(`${where}.capturedAt`, 'must be a date and time, ISO 8601')
  return {
    roomId,
    scanId,
    ...(file['capturedAt'] === undefined ? {} : { capturedAt: text(file['capturedAt'], `${where}.capturedAt`) }),
    ...(file['pipeline'] === undefined ? {} : { pipeline: text(file['pipeline'], `${where}.pipeline`) }),
    boxes,
    planes,
    points: parsePoints(file['points'], `${where}.points`),
    measurements,
    notes: [],
  }
}

const planeToJson = (plane: Plane): Json => ({
  id: plane.id,
  kind: plane.kind,
  center: plane.center,
  size: plane.size,
  yawDeg: radToDeg(plane.yaw),
  ...(plane.score === undefined ? {} : { score: plane.score }),
})

const FRAME = { up: 'y', handedness: 'right' }

/** The file form of a truth room, ready to be written as JSON. */
export function truthToJson(room: TruthRoom): Json {
  return {
    format: TRUTH_FORMAT,
    version: FORMAT_VERSION,
    roomId: room.roomId,
    ...(room.title === undefined ? {} : { title: room.title }),
    units: 'm',
    frame: { ...FRAME, ...(room.frameNote === undefined ? {} : { note: room.frameNote }) },
    boxes: room.boxes.map((box) => ({ id: box.id, label: box.label, center: box.center, size: box.size, yawDeg: radToDeg(box.yaw) })),
    planes: room.planes.map(planeToJson),
    relations: room.relations,
    points: room.points,
    scale: room.scale,
  }
}

/** The file form of a prediction set, ready to be written as JSON. */
export function predictionsToJson(set: PredictionSet): Json {
  return {
    format: PREDICTIONS_FORMAT,
    version: FORMAT_VERSION,
    roomId: set.roomId,
    scanId: set.scanId,
    ...(set.capturedAt === undefined ? {} : { capturedAt: set.capturedAt }),
    ...(set.pipeline === undefined ? {} : { pipeline: set.pipeline }),
    units: 'm',
    frame: FRAME,
    boxes: set.boxes.map((box) => ({
      id: box.id,
      label: box.label,
      center: box.center,
      ...(box.size === null ? {} : { size: box.size, yawDeg: radToDeg(box.yaw) }),
      ...(box.score === undefined ? {} : { score: box.score }),
    })),
    planes: set.planes.map(planeToJson),
    points: set.points,
    measurements: set.measurements,
  }
}

/** Files the harness writes keep numbers to a micrometre (and a millionth of a degree), which is far finer than any scan. */
const roundForFile = (value: number): number => Math.round(value * 1e6) / 1e6 + 0

/** JSON with two-space indentation, a list of plain values on one line, and a final newline: short enough to read and to review. */
export function stringifyCompact(value: unknown, indent = ''): string {
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || typeof item !== 'object')) return `[${value.map((item) => stringifyCompact(item)).join(', ')}]`
    return `[\n${value.map((item) => `${inner}${stringifyCompact(item, inner)}`).join(',\n')}\n${indent}]`
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    if (entries.length === 0) return '{}'
    return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${stringifyCompact(item, inner)}`).join(',\n')}\n${indent}}`
  }
  return JSON.stringify(typeof value === 'number' ? roundForFile(value) : value)
}

export const fileText = (value: unknown): string => `${stringifyCompact(value)}\n`
