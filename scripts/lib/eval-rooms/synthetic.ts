/**
 * Synthetic rooms for the evaluation harness, and the noise model that turns one into a prediction.
 *
 * What they are for: the ground truth of a synthetic room is exact, so they prove that the harness measures what it says
 * (a perfect prediction scores 1, more noise scores lower, a scale factor shows up as scale error). They say nothing
 * about how any pipeline does on a real sensor: nothing here has seen a camera.
 *
 * The rooms (`SYNTHETIC_ROOM_IDS`): a 5 by 4 m living room, an L-shaped office, and a long narrow bedroom turned 25
 * degrees about the vertical, each with walls, a door and a window or two, a floor and a ceiling, furniture boxes, and a
 * few relations (a lamp on a table, a screen on a stand). The layout is fixed by hand and moved a little by the seed
 * (objects within 4 cm and 4 degrees of their place; things that rest on another move with it), so two seeds are two
 * layouts and one seed is always the same one.
 *
 * The noise model (`NoiseModel`), applied to one scan of one room with its own random stream:
 *  - every object box: a Gaussian error on each coordinate of its centre (`positionSigmaM`), a relative Gaussian error
 *    on each side (`sizeSigmaFraction`), a Gaussian error on its yaw (`yawSigmaDeg`);
 *  - an object is missed with probability `dropRate`, takes a confusable label with `labelConfusionRate`, comes out as two
 *    half boxes along its longer side with `splitRate`, and as a second slightly moved copy with `duplicateRate`;
 *  - `clutterRate` spurious boxes per object appear at random places;
 *  - planes get the position, size and yaw errors, and are missed at `dropRate`;
 *  - the whole scan is moved by a rigid error (`scanOffsetM`, `scanYawSigmaDeg`), as two scans of one room are never
 *    registered perfectly, and every coordinate and size is multiplied by `scaleFactor` about the origin;
 *  - the named points are placed with the same scan and scale errors and `pointSigmaM` of their own;
 *  - scores: a box that is right gets one from 0.6 to 1.0, a split half, a duplicate, a confused or a spurious box one
 *    from lower ranges, so a higher score is a better bet, as a working detector's is. `scores: false` leaves them out.
 * The scan's registration, the objects, the spurious boxes, the planes and the points each have a random stream of their own,
 * and every object and plane draws the same number of random numbers whatever happens to it. So changing one rate changes
 * the outcome of that one kind of thing, and leaves the errors of the others, and of the objects it did not hit, as they were.
 */
import { mulberry32 } from '../../../src/shared/test-homes.ts'
import type { Measurement, Plane, PlaneKind, PredictionSet, ScalePair, TruthRoom } from './format.ts'
import { degToRad, distance3, rotateY, yawOfDirection, type Box3, type SizedBox, type Vec3 } from './geometry.ts'

export const SYNTHETIC_ROOM_IDS = ['living-rect', 'office-l', 'bedroom-narrow'] as const

export interface NoiseModel {
  positionSigmaM: number
  sizeSigmaFraction: number
  yawSigmaDeg: number
  dropRate: number
  labelConfusionRate: number
  splitRate: number
  duplicateRate: number
  clutterRate: number
  scaleFactor: number
  scanOffsetM: number
  scanYawSigmaDeg: number
  pointSigmaM: number
  scores: boolean
}

export const NOISE_NONE: NoiseModel = {
  positionSigmaM: 0, sizeSigmaFraction: 0, yawSigmaDeg: 0, dropRate: 0, labelConfusionRate: 0, splitRate: 0, duplicateRate: 0,
  clutterRate: 0, scaleFactor: 1, scanOffsetM: 0, scanYawSigmaDeg: 0, pointSigmaM: 0, scores: true,
}

/** Named steps of noise, from none to a lot. The numbers are choices, not measurements of any sensor. */
export const NOISE_PRESETS = {
  none: NOISE_NONE,
  low: {
    ...NOISE_NONE, positionSigmaM: 0.02, sizeSigmaFraction: 0.02, yawSigmaDeg: 1.5, scanOffsetM: 0.01, scanYawSigmaDeg: 0.3, pointSigmaM: 0.01,
  },
  medium: {
    ...NOISE_NONE, positionSigmaM: 0.04, sizeSigmaFraction: 0.05, yawSigmaDeg: 4, dropRate: 0.08, labelConfusionRate: 0.05, splitRate: 0.03,
    duplicateRate: 0.04, clutterRate: 0.05, scaleFactor: 1.02, scanOffsetM: 0.03, scanYawSigmaDeg: 0.7, pointSigmaM: 0.02,
  },
  high: {
    ...NOISE_NONE, positionSigmaM: 0.1, sizeSigmaFraction: 0.12, yawSigmaDeg: 10, dropRate: 0.2, labelConfusionRate: 0.12, splitRate: 0.06,
    duplicateRate: 0.08, clutterRate: 0.12, scaleFactor: 1.06, scanOffsetM: 0.08, scanYawSigmaDeg: 2, pointSigmaM: 0.05,
  },
} satisfies Record<string, NoiseModel>

export type NoisePreset = keyof typeof NOISE_PRESETS
export const NOISE_PRESET_NAMES = Object.keys(NOISE_PRESETS) as NoisePreset[]

// ── The rooms ───────────────────────────────────────────────────────────────────────────────────

interface ObjectSpec {
  id: string
  label: string
  /** Full sides along the box's own x, y (up) and z, metres. */
  size: Vec3
  /** The floor position (x, z) of the centre; for an object on another, its offset from that one's centre. */
  at: [number, number]
  yawDeg?: number
  /** The id of the object this one rests on, listed before it. */
  on?: string
}

interface OpeningSpec {
  kind: 'door' | 'window'
  /** Index of the wall in `walls`. */
  wall: number
  /** Distance from the wall's start to the middle of the opening. */
  along: number
  width: number
  height: number
  sill: number
}

interface RoomSpec {
  roomId: string
  title: string
  height: number
  /** The walls as segments from the start to the end, in order round the room. */
  walls: Array<{ from: [number, number]; to: [number, number] }>
  /** The floor and the ceiling as rectangles: the middle (x, z) and the sides. */
  floorParts: Array<{ center: [number, number]; size: [number, number] }>
  openings: OpeningSpec[]
  objects: ObjectSpec[]
  points: Record<string, Vec3>
  scale: Array<{ name: string; a: string; b: string }>
  /** The whole room turned about the vertical axis through the origin. */
  yawDeg: number
}

const LIVING: RoomSpec = {
  roomId: 'living-rect',
  title: 'Living room, 5 by 4 m',
  height: 2.6,
  walls: [
    { from: [-2.5, -2], to: [2.5, -2] },
    { from: [2.5, -2], to: [2.5, 2] },
    { from: [2.5, 2], to: [-2.5, 2] },
    { from: [-2.5, 2], to: [-2.5, -2] },
  ],
  floorParts: [{ center: [0, 0], size: [5, 4] }],
  openings: [
    { kind: 'window', wall: 0, along: 1.3, width: 1.4, height: 1.3, sill: 0.8 },
    { kind: 'door', wall: 2, along: 0.7, width: 0.9, height: 2.05, sill: 0 },
  ],
  objects: [
    { id: 'sofa-1', label: 'sofa', size: [2, 0.85, 0.9], at: [0, -1.45] },
    { id: 'coffee-table-1', label: 'table', size: [1.1, 0.45, 0.6], at: [0, -0.25] },
    { id: 'armchair-1', label: 'chair', size: [0.8, 0.9, 0.8], at: [-1.6, 0.5], yawDeg: 35 },
    { id: 'side-table-1', label: 'table', size: [0.5, 0.55, 0.5], at: [1.7, -1.6] },
    { id: 'lamp-1', label: 'lamp', size: [0.3, 0.5, 0.3], at: [0, 0], on: 'side-table-1' },
    { id: 'tv-stand-1', label: 'cabinet', size: [1.4, 0.5, 0.4], at: [0, 1.75] },
    { id: 'tv-1', label: 'tv', size: [1, 0.6, 0.08], at: [0, 0], on: 'tv-stand-1' },
    { id: 'bookshelf-1', label: 'shelf', size: [0.9, 1.9, 0.35], at: [-2.3, -0.9], yawDeg: 90 },
    { id: 'plant-1', label: 'plant', size: [0.45, 1.1, 0.45], at: [2.1, 1.4] },
  ],
  points: { 'nw-floor': [-2.5, 0, -2], 'ne-floor': [2.5, 0, -2], 'sw-floor': [-2.5, 0, 2], 'nw-ceiling': [-2.5, 2.6, -2] },
  scale: [
    { name: 'north wall', a: 'nw-floor', b: 'ne-floor' },
    { name: 'west wall', a: 'nw-floor', b: 'sw-floor' },
    { name: 'room height', a: 'nw-floor', b: 'nw-ceiling' },
  ],
  yawDeg: 0,
}

const OFFICE: RoomSpec = {
  roomId: 'office-l',
  title: 'L-shaped office, 5 by 5 m with a 3 by 2 m notch',
  height: 2.6,
  walls: [
    { from: [-2.5, -2.5], to: [2.5, -2.5] },
    { from: [2.5, -2.5], to: [2.5, 2.5] },
    { from: [2.5, 2.5], to: [0.5, 2.5] },
    { from: [0.5, 2.5], to: [0.5, 0.5] },
    { from: [0.5, 0.5], to: [-2.5, 0.5] },
    { from: [-2.5, 0.5], to: [-2.5, -2.5] },
  ],
  floorParts: [
    { center: [0, -1], size: [5, 3] },
    { center: [1.5, 1.5], size: [2, 2] },
  ],
  openings: [
    { kind: 'window', wall: 0, along: 3.5, width: 1.6, height: 1.3, sill: 0.9 },
    { kind: 'window', wall: 2, along: 1, width: 1.2, height: 1.3, sill: 0.9 },
    { kind: 'door', wall: 5, along: 1, width: 0.9, height: 2.05, sill: 0 },
  ],
  objects: [
    { id: 'desk-1', label: 'desk', size: [1.6, 0.75, 0.8], at: [-1.2, -2.05] },
    { id: 'monitor-1', label: 'monitor', size: [0.6, 0.4, 0.2], at: [0, -0.15], on: 'desk-1' },
    { id: 'lamp-1', label: 'lamp', size: [0.2, 0.45, 0.2], at: [0.55, -0.1], on: 'desk-1' },
    { id: 'chair-1', label: 'chair', size: [0.6, 0.95, 0.6], at: [-1.2, -1.1], yawDeg: 20 },
    { id: 'shelf-1', label: 'shelf', size: [1, 1.8, 0.35], at: [2.2, -1], yawDeg: 90 },
    { id: 'cabinet-1', label: 'cabinet', size: [0.8, 1.2, 0.4], at: [2.25, 0.6], yawDeg: 90 },
    { id: 'sofa-1', label: 'sofa', size: [1.8, 0.8, 0.85], at: [1.5, 2.02] },
    { id: 'plant-1', label: 'plant', size: [0.4, 1, 0.4], at: [-0.2, 0.15] },
    { id: 'table-1', label: 'table', size: [0.9, 0.72, 0.9], at: [0.9, -0.9] },
  ],
  points: { 'a-floor': [-2.5, 0, -2.5], 'b-floor': [2.5, 0, -2.5], 'c-floor': [2.5, 0, 2.5] },
  scale: [
    { name: 'north wall', a: 'a-floor', b: 'b-floor' },
    { name: 'east wall', a: 'b-floor', b: 'c-floor' },
  ],
  yawDeg: 0,
}

const BEDROOM: RoomSpec = {
  roomId: 'bedroom-narrow',
  title: 'Narrow bedroom, 2.8 by 6.4 m, turned 25 degrees',
  height: 2.6,
  walls: [
    { from: [-1.4, -3.2], to: [1.4, -3.2] },
    { from: [1.4, -3.2], to: [1.4, 3.2] },
    { from: [1.4, 3.2], to: [-1.4, 3.2] },
    { from: [-1.4, 3.2], to: [-1.4, -3.2] },
  ],
  floorParts: [{ center: [0, 0], size: [2.8, 6.4] }],
  openings: [
    { kind: 'window', wall: 1, along: 3, width: 1.2, height: 1.3, sill: 0.9 },
    { kind: 'door', wall: 3, along: 1, width: 0.9, height: 2.05, sill: 0 },
  ],
  objects: [
    { id: 'bed-1', label: 'bed', size: [1.6, 0.55, 2], at: [0, -2.1] },
    { id: 'nightstand-1', label: 'table', size: [0.4, 0.5, 0.4], at: [-1.1, -2.9] },
    { id: 'lamp-1', label: 'lamp', size: [0.25, 0.4, 0.25], at: [0, 0], on: 'nightstand-1' },
    { id: 'nightstand-2', label: 'table', size: [0.4, 0.5, 0.4], at: [1.1, -2.9] },
    { id: 'plant-1', label: 'plant', size: [0.3, 0.5, 0.3], at: [0, 0], on: 'nightstand-2' },
    { id: 'wardrobe-1', label: 'wardrobe', size: [1.2, 2, 0.6], at: [1.07, 0.6], yawDeg: 90 },
    { id: 'desk-1', label: 'desk', size: [1.2, 0.75, 0.6], at: [-0.7, 2.85] },
    { id: 'chair-1', label: 'chair', size: [0.5, 0.9, 0.5], at: [-0.7, 2.1], yawDeg: 15 },
  ],
  points: { 'a-floor': [-1.4, 0, -3.2], 'b-floor': [1.4, 0, -3.2], 'c-floor': [1.4, 0, 3.2] },
  scale: [
    { name: 'north wall', a: 'a-floor', b: 'b-floor' },
    { name: 'east wall', a: 'b-floor', b: 'c-floor' },
  ],
  yawDeg: 25,
}

const SPECS: RoomSpec[] = [LIVING, OFFICE, BEDROOM]

/** How far the seed may move an object from its place, metres, and turn it, degrees. */
export const LAYOUT_JITTER_M = 0.04
export const LAYOUT_JITTER_DEG = 4

const FRAME_NOTE = 'Origin on the floor at the middle of the room before it is turned; +x along the first wall, +y up.'

/** The wall's plane: its length runs from its start to its end. */
function wallPlane(id: string, wall: RoomSpec['walls'][number], height: number): Plane {
  const dx = wall.to[0] - wall.from[0]
  const dz = wall.to[1] - wall.from[1]
  return {
    id,
    kind: 'wall',
    center: [(wall.from[0] + wall.to[0]) / 2, height / 2, (wall.from[1] + wall.to[1]) / 2],
    size: [Math.hypot(dx, dz), height],
    yaw: yawOfDirection(dx, dz),
  }
}

function openingPlane(id: string, opening: OpeningSpec, walls: RoomSpec['walls']): Plane {
  const wall = walls[opening.wall]!
  const dx = wall.to[0] - wall.from[0]
  const dz = wall.to[1] - wall.from[1]
  const length = Math.hypot(dx, dz)
  return {
    id,
    kind: opening.kind,
    center: [wall.from[0] + (dx / length) * opening.along, opening.sill + opening.height / 2, wall.from[1] + (dz / length) * opening.along],
    size: [opening.width, opening.height],
    yaw: yawOfDirection(dx, dz),
  }
}

function buildRoom(spec: RoomSpec, rng: () => number): TruthRoom {
  const turn = degToRad(spec.yawDeg)
  const placed = new Map<string, SizedBox>()
  const boxes: SizedBox[] = []
  for (const object of spec.objects) {
    const dx = (rng() * 2 - 1) * LAYOUT_JITTER_M
    const dz = (rng() * 2 - 1) * LAYOUT_JITTER_M
    const dyaw = (rng() * 2 - 1) * LAYOUT_JITTER_DEG
    let box: SizedBox
    if (object.on !== undefined) {
      const support = placed.get(object.on)
      if (!support) throw new Error(`${spec.roomId}: ${object.id} rests on ${object.on}, which is not listed before it`)
      box = {
        id: object.id, label: object.label, size: object.size,
        center: [support.center[0] + object.at[0], support.center[1] + support.size[1] / 2 + object.size[1] / 2, support.center[2] + object.at[1]],
        yaw: support.yaw + degToRad(object.yawDeg ?? 0),
      }
    } else {
      box = { id: object.id, label: object.label, size: object.size, center: [object.at[0] + dx, object.size[1] / 2, object.at[1] + dz], yaw: degToRad((object.yawDeg ?? 0) + dyaw) }
    }
    placed.set(object.id, box)
    boxes.push({ ...box, center: rotateY(box.center, turn), yaw: box.yaw + turn })
  }
  const turned = (plane: Plane): Plane => ({ ...plane, center: rotateY(plane.center, turn), yaw: plane.yaw + turn })
  const planes: Plane[] = [
    ...spec.walls.map((wall, index) => wallPlane(`wall-${index + 1}`, wall, spec.height)),
    ...spec.openings.map((opening, index) => openingPlane(`${opening.kind}-${spec.openings.slice(0, index).filter((other) => other.kind === opening.kind).length + 1}`, opening, spec.walls)),
    ...spec.floorParts.map((part, index): Plane => ({ id: `floor-${index + 1}`, kind: 'floor', center: [part.center[0], 0, part.center[1]], size: part.size, yaw: 0 })),
    ...spec.floorParts.map((part, index): Plane => ({ id: `ceiling-${index + 1}`, kind: 'ceiling', center: [part.center[0], spec.height, part.center[1]], size: part.size, yaw: 0 })),
  ].map(turned)
  const points: Record<string, Vec3> = {}
  for (const [name, point] of Object.entries(spec.points)) points[name] = rotateY(point, turn)
  const scale: ScalePair[] = spec.scale.map((pair) => ({ name: pair.name, a: pair.a, b: pair.b, distanceM: distance3(points[pair.a]!, points[pair.b]!) }))
  return {
    roomId: spec.roomId,
    title: spec.title,
    frameNote: FRAME_NOTE,
    boxes,
    planes,
    relations: spec.objects.flatMap((object) => (object.on === undefined ? [] : [{ kind: 'supported-by' as const, subject: object.id, object: object.on }])),
    points,
    scale,
  }
}

/** The three rooms for a seed. */
export function syntheticRooms(seed: number): TruthRoom[] {
  return SPECS.map((spec, index) => buildRoom(spec, mulberry32(Math.imul(seed >>> 0, 2654435761) ^ Math.imul(index + 1, 40503) ^ 0x5eed)))
}

// ── The noise ───────────────────────────────────────────────────────────────────────────────────

const CONFUSIONS: Record<string, string[]> = {
  sofa: ['chair', 'bed'], chair: ['sofa', 'table'], table: ['desk', 'cabinet'], desk: ['table'], tv: ['monitor'], monitor: ['tv'],
  lamp: ['plant'], plant: ['lamp'], bed: ['sofa'], shelf: ['cabinet'], cabinet: ['shelf', 'table'], wardrobe: ['cabinet'],
}

const CLUTTER_LABELS = ['chair', 'table', 'plant', 'lamp', 'cabinet', 'sofa']

function hashText(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

/** Two independent standard normal numbers from two uniform ones (Box and Muller). */
function normalPair(u1: number, u2: number): [number, number] {
  const radius = Math.sqrt(-2 * Math.log(1 - u1))
  return [radius * Math.cos(2 * Math.PI * u2), radius * Math.sin(2 * Math.PI * u2)]
}

export interface Degraded {
  set: PredictionSet
  /** For each prediction box id, the truth box it came from; null for a spurious one. For tests, never used by the metrics. */
  sources: Record<string, string | null>
}

/** Where the scan was taken, for the matcher's oldest-first order. */
const scanTime = (index: number): string => new Date(Date.UTC(2026, 0, 1, 10, index, 0)).toISOString()

/**
 * One scan of a room: the truth with the noise applied. `scanIndex` and the room id pick the random stream with the seed, so
 * two scans of one room have independent errors and the same call twice gives the same scan.
 */
export function degrade(truth: TruthRoom, noise: NoiseModel, seed: number, scanIndex: number): Degraded {
  const base = Math.imul(seed >>> 0, 2654435761) ^ hashText(truth.roomId) ^ Math.imul(scanIndex + 1, 40503)
  // One random stream for each part of the scan, so that a rate that changes how many numbers one part draws (the spurious
  // boxes) cannot move the errors of another.
  const streamOf = (part: string): ((count: number) => number[]) => {
    const rng = mulberry32(base ^ hashText(part))
    return (count) => Array.from({ length: count }, () => rng())
  }
  const drawScan = streamOf('scan')
  const drawObject = streamOf('object')
  const drawSpurious = streamOf('spurious')
  const drawPlane = streamOf('plane')
  const drawPoint = streamOf('point')
  const scanId = `scan-${String.fromCharCode(97 + scanIndex)}`
  const sigmaOf = (sigma: number, u1: number, u2: number): number => normalPair(u1, u2)[0] * sigma

  // The scan's own registration error: a turn about the vertical axis and a shift.
  const r = drawScan(8)
  const scanYaw = degToRad(sigmaOf(noise.scanYawSigmaDeg, r[0]!, r[1]!))
  const shift: Vec3 = [sigmaOf(noise.scanOffsetM, r[2]!, r[3]!), sigmaOf(noise.scanOffsetM / 3, r[4]!, r[5]!), sigmaOf(noise.scanOffsetM, r[6]!, r[7]!)]
  const place = (point: Vec3): Vec3 => {
    const moved = rotateY(point, scanYaw)
    return [(moved[0] + shift[0]) * noise.scaleFactor, (moved[1] + shift[1]) * noise.scaleFactor, (moved[2] + shift[2]) * noise.scaleFactor]
  }
  const grow = (size: Vec3): Vec3 => [size[0] * noise.scaleFactor, size[1] * noise.scaleFactor, size[2] * noise.scaleFactor]

  const boxes: Box3[] = []
  const sources: Record<string, string | null> = {}
  const emit = (box: Omit<Box3, 'id'>, source: string | null, scoreLow: number, scoreHigh: number, u: number): void => {
    const id = `${scanId}-box-${boxes.length + 1}`
    boxes.push({
      id, label: box.label, center: place(box.center), size: box.size === null ? null : grow(box.size), yaw: box.yaw + scanYaw,
      ...(noise.scores ? { score: scoreLow + (scoreHigh - scoreLow) * u } : {}),
    })
    sources[id] = source
  }

  for (const truthBox of truth.boxes) {
    const u = drawObject(16)
    const [gx, gy] = normalPair(u[4]!, u[5]!)
    const [gz, gsx] = normalPair(u[6]!, u[7]!)
    const [gsy, gsz] = normalPair(u[8]!, u[9]!)
    const [gyaw] = normalPair(u[10]!, u[11]!)
    if (u[0]! < noise.dropRate) continue
    const center: Vec3 = [truthBox.center[0] + gx * noise.positionSigmaM, truthBox.center[1] + gy * noise.positionSigmaM, truthBox.center[2] + gz * noise.positionSigmaM]
    const size: Vec3 = [
      truthBox.size[0] * Math.max(0.2, 1 + gsx * noise.sizeSigmaFraction),
      truthBox.size[1] * Math.max(0.2, 1 + gsy * noise.sizeSigmaFraction),
      truthBox.size[2] * Math.max(0.2, 1 + gsz * noise.sizeSigmaFraction),
    ]
    const yaw = truthBox.yaw + degToRad(gyaw * noise.yawSigmaDeg)
    const confused = u[1]! < noise.labelConfusionRate
    const options = CONFUSIONS[truthBox.label] ?? ['object']
    const label = confused ? options[Math.floor(u[13]! * options.length)]! : truthBox.label
    const [low, high] = confused ? [0.3, 0.7] : [0.6, 1]
    if (u[2]! < noise.splitRate) {
      const alongX = size[0] >= size[2]
      const half: Vec3 = alongX ? [size[0] / 2, size[1], size[2]] : [size[0], size[1], size[2] / 2]
      const direction: Vec3 = alongX ? [Math.cos(yaw), 0, -Math.sin(yaw)] : [Math.sin(yaw), 0, Math.cos(yaw)]
      const offset = (alongX ? size[0] : size[2]) / 4
      for (const sign of [-1, 1]) {
        emit({ label, center: [center[0] + sign * offset * direction[0], center[1], center[2] + sign * offset * direction[2]], size: half, yaw }, truthBox.id, 0.3, 0.7, u[12]!)
      }
    } else {
      emit({ label, center, size, yaw }, truthBox.id, low, high, u[12]!)
    }
    if (u[3]! < noise.duplicateRate) {
      const angle = u[14]! * 2 * Math.PI
      const reach = 0.15 * Math.max(size[0], size[2])
      emit({ label, center: [center[0] + reach * Math.cos(angle), center[1], center[2] + reach * Math.sin(angle)], size: [size[0] * 0.9, size[1], size[2] * 0.9], yaw }, truthBox.id, 0.2, 0.6, u[15]!)
    }
  }

  const spurious = Math.floor(noise.clutterRate * truth.boxes.length + drawSpurious(1)[0]!)
  const minXZ: [number, number] = [Infinity, Infinity]
  const maxXZ: [number, number] = [-Infinity, -Infinity]
  for (const box of truth.boxes) {
    minXZ[0] = Math.min(minXZ[0], box.center[0])
    maxXZ[0] = Math.max(maxXZ[0], box.center[0])
    minXZ[1] = Math.min(minXZ[1], box.center[2])
    maxXZ[1] = Math.max(maxXZ[1], box.center[2])
  }
  for (let i = 0; i < spurious; i++) {
    const u = drawSpurious(8)
    const size: Vec3 = [0.3 + 0.7 * u[2]!, 0.3 + 0.7 * u[3]!, 0.3 + 0.7 * u[4]!]
    const label = CLUTTER_LABELS[Math.floor(u[5]! * CLUTTER_LABELS.length)]!
    emit({ label, center: [minXZ[0] + (maxXZ[0] - minXZ[0]) * u[0]!, size[1] / 2, minXZ[1] + (maxXZ[1] - minXZ[1]) * u[1]!], size, yaw: u[6]! * Math.PI }, null, 0.05, 0.5, u[7]!)
  }

  const planes: Plane[] = []
  for (const plane of truth.planes) {
    const u = drawPlane(10)
    const [gx, gy] = normalPair(u[1]!, u[2]!)
    const [gz, gw] = normalPair(u[3]!, u[4]!)
    const [gh, gyaw] = normalPair(u[5]!, u[6]!)
    if (u[0]! < noise.dropRate) continue
    const size: [number, number] = [plane.size[0] * Math.max(0.2, 1 + gw * noise.sizeSigmaFraction), plane.size[1] * Math.max(0.2, 1 + gh * noise.sizeSigmaFraction)]
    planes.push({
      id: `${scanId}-${plane.id}`, kind: plane.kind as PlaneKind,
      center: place([plane.center[0] + gx * noise.positionSigmaM, plane.center[1] + gy * noise.positionSigmaM, plane.center[2] + gz * noise.positionSigmaM]),
      size: [size[0] * noise.scaleFactor, size[1] * noise.scaleFactor],
      yaw: plane.yaw + scanYaw + degToRad(gyaw * noise.yawSigmaDeg),
    })
  }

  const points: Record<string, Vec3> = {}
  for (const [name, point] of Object.entries(truth.points)) {
    const u = drawPoint(4)
    const [px, py] = normalPair(u[0]!, u[1]!)
    const [pz] = normalPair(u[2]!, u[3]!)
    const placed = place(point)
    points[name] = [placed[0] + px * noise.pointSigmaM, placed[1] + py * noise.pointSigmaM, placed[2] + pz * noise.pointSigmaM]
  }

  const set: PredictionSet = {
    roomId: truth.roomId,
    scanId,
    capturedAt: scanTime(scanIndex),
    pipeline: 'synthetic noise model',
    boxes,
    planes,
    points,
    measurements: [] as Measurement[],
    notes: [],
  }
  return { set, sources }
}

export interface SyntheticRun {
  truths: TruthRoom[]
  sets: PredictionSet[]
  sources: Record<string, Record<string, string | null>>
}

/** The three rooms and `scans` independent scans of each, with `noise` applied. */
export function generateSynthetic(options: { seed: number; noise: NoiseModel; scans?: number }): SyntheticRun {
  const truths = syntheticRooms(options.seed)
  const sets: PredictionSet[] = []
  const sources: SyntheticRun['sources'] = {}
  for (const truth of truths) {
    for (let index = 0; index < (options.scans ?? 2); index++) {
      const degraded = degrade(truth, options.noise, options.seed, index)
      sets.push(degraded.set)
      sources[`${truth.roomId}/${degraded.set.scanId}`] = degraded.sources
    }
  }
  return { truths, sets, sources }
}
