/**
 * Apple's RoomPlan room (RoomPlanRoom, src/world/types.ts) as part of the scan's room scene (SceneGraphSummary), so the
 * floor plan, the things, the 3D file, Companion Memory and the assistant's tools read it through what they read already
 * (docs/factory/23-roomplan-capture/0003-room-scene.md). Pure.
 *
 * - Walls, doors, windows, open doorways and floors become planes with `source: 'roomplan'`. An open doorway is a door
 *   whose `rawSemanticLabel` is 'opening', as the Quest's is (src/shared/scene-labels.ts).
 * - Furniture becomes volumes, which src/scene/scene-objects.ts turns into things with measured sizes.
 * - Inside the room RoomPlan's surfaces take the place of ARKit's, which are patches of the same walls and floor. ARKit's
 *   ceilings stay (RoomPlan reports none), and so does what ARKit saw of the rooms RoomPlan was not walked through.
 * - ARKit's floor stays whole, and RoomPlan's is left out, where it lies under other rooms too or RoomPlan gave none.
 * - The scene's own `source` stays the runtime's: the sync point and the phone's plans are matched by it.
 *
 * Only a room in the scan's frame is used (`frame: 'scan'`). Nothing says where any other one is.
 *
 * Which of a surface's own axes is its normal is read from the surface, not assumed: a surface has no thickness, so the
 * normal is the axis of its smallest dimension. A wall that then does not stand, a floor that does not lie flat and a
 * transform that is not a rigid pose are left out. NOT RUN ON A DEVICE.
 */
import type { Quat, RoomPlanObject, RoomPlanRoom, RoomPlanSurface, SceneGraphSummary, ScenePlane, SceneVolume, Vec3 } from '../world/types.ts'
import { normalizeSceneLabel } from '../shared/scene-labels.ts'
import { cross, dot, length, planeOutline, pointInPolygon, polygonArea } from './scene-geometry.ts'

/** ARKit's own plane this close to the room RoomPlan measured is a patch of that room, in metres. Adopted, not measured. */
const SAME_ROOM_M = 0.5
/** How far a corner list may disagree with the surface's size and still be in the surface's own frame, in metres. */
const CORNER_SLACK_M = 0.3
/** The normal of a standing surface is within 20° of level, and of a floor within 20° of straight up or down. */
const LEVEL = Math.sin((20 * Math.PI) / 180)
const UPRIGHT = Math.cos((20 * Math.PI) / 180)

/** RoomPlan's furniture categories by a plainer word than the shared table's, where that one would lose what it is. */
const OBJECT_WORDS: Record<string, string> = {
  refrigerator: 'refrigerator',
  stove: 'stove',
  oven: 'oven',
  dishwasher: 'dishwasher',
  washerDryer: 'washer dryer',
  fireplace: 'fireplace',
  stairs: 'stairs',
}

type Axes = [Vec3, Vec3, Vec3]
type Pair = [number, number]

/** The transform's three axes and its origin, or null when it is not a rigid, right-handed pose. */
function poseOf(m: readonly number[]): { axes: Axes; origin: Vec3 } | null {
  const column = (i: number): Vec3 => ({ x: m[i]!, y: m[i + 1]!, z: m[i + 2]! })
  const axes: Axes = [column(0), column(4), column(8)]
  if (axes.some((axis) => Math.abs(length(axis) - 1) > 0.01)) return null
  if (!(dot(cross(axes[0], axes[1]), axes[2]) > 0.99)) return null
  return { axes, origin: column(12) }
}

/** The rotation whose local x, y and z are these three unit axes. */
function quatOfAxes([x, y, z]: Axes): Quat {
  const trace = x.x + y.y + z.z
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1)
    return { x: (y.z - z.y) / s, y: (z.x - x.z) / s, z: (x.y - y.x) / s, w: s / 4 }
  }
  if (x.x > y.y && x.x > z.z) {
    const s = 2 * Math.sqrt(1 + x.x - y.y - z.z)
    return { x: s / 4, y: (y.x + x.y) / s, z: (z.x + x.z) / s, w: (y.z - z.y) / s }
  }
  if (y.y > z.z) {
    const s = 2 * Math.sqrt(1 + y.y - x.x - z.z)
    return { x: (y.x + x.y) / s, y: s / 4, z: (z.y + y.z) / s, w: (z.x - x.z) / s }
  }
  const s = 2 * Math.sqrt(1 + z.z - x.x - y.y)
  return { x: (z.x + x.z) / s, y: (z.y + y.z) / s, z: s / 4, w: (x.y - y.x) / s }
}

/** The surface's corners along its own two axes: RoomPlan's when they fit its size, else its rectangle. */
function cornersOf(surface: RoomPlanSurface, a: number, b: number): Pair[] {
  const width = surface.dimensions[a]!
  const height = surface.dimensions[b]!
  const corners = (surface.polygonCorners ?? []).map((corner): Pair => [corner[a]!, corner[b]!])
  const fits = (axis: 0 | 1, size: number): boolean => {
    const along = corners.map((corner) => corner[axis])
    const low = Math.min(...along)
    const high = Math.max(...along)
    return Math.abs(high - low - size) <= CORNER_SLACK_M && Math.abs(high + low) / 2 <= CORNER_SLACK_M
  }
  if (corners.length >= 3 && fits(0, width) && fits(1, height)) return corners
  return [[-width / 2, -height / 2], [width / 2, -height / 2], [width / 2, height / 2], [-width / 2, height / 2]]
}

function planeOf(surface: RoomPlanSurface, label: 'wall' | 'door' | 'window' | 'floor', raw: string, epoch: number): ScenePlane | null {
  const pose = poseOf(surface.transform)
  if (!pose) return null
  const thin = surface.dimensions.indexOf(Math.min(...surface.dimensions))
  const [a, b] = [(thin + 1) % 3, (thin + 2) % 3]
  const normal = pose.axes[thin]!
  if (label === 'floor' ? Math.abs(normal.y) < UPRIGHT : Math.abs(normal.y) > LEVEL) return null
  // A ScenePlane's normal is its local +Y and its outline is in its local x, z. With the surface's axes a, b and the
  // normal right-handed, (b, normal, a) is right-handed too.
  const rotation = quatOfAxes([pose.axes[b]!, normal, pose.axes[a]!])
  const polygon = cornersOf(surface, a, b).map(([alongA, alongB]): Pair => [alongB, alongA])
  const areaM2 = polygonArea(polygon)
  if (!(areaM2 > 0)) return null
  const scenePose = { position: pose.origin, rotation }
  return {
    id: `roomplan-${surface.id}`,
    semanticLabel: label,
    rawSemanticLabel: raw,
    orientation: label === 'floor' ? 'horizontal' : 'vertical',
    pose: scenePose,
    polygon,
    outline: planeOutline(scenePose, polygon),
    areaM2,
    source: 'roomplan',
    confidence: surface.confidence,
    epoch,
  }
}

function volumeOf(object: RoomPlanObject, epoch: number): SceneVolume | null {
  const pose = poseOf(object.transform)
  const [x, y, z] = object.dimensions
  // A volume's own y is up (SceneVolume.size). A box that lies on its side would have its height and depth swapped.
  if (!pose || pose.axes[1].y < UPRIGHT || !(x > 0 && y > 0 && z > 0)) return null
  return {
    id: `roomplan-${object.id}`,
    semanticLabel: OBJECT_WORDS[object.category] ?? normalizeSceneLabel(object.category).tag,
    rawSemanticLabel: object.category,
    center: pose.origin,
    rotation: quatOfAxes(pose.axes),
    size: { x, y, z },
    source: 'roomplan',
    confidence: object.confidence,
    epoch,
  }
}

const kept = <T>(items: Array<T | null>): T[] => items.filter((item): item is T => item !== null)
const onFloor = (outline: ScenePlane['outline']): Pair[] => outline.map(([x, , z]) => [x, z])
const centreOf = (points: readonly Pair[]): Pair => [
  points.reduce((sum, p) => sum + p[0], 0) / points.length,
  points.reduce((sum, p) => sum + p[1], 0) / points.length,
]

function distanceToEdge([x, z]: Pair, [ax, az]: Pair, [bx, bz]: Pair): number {
  const dx = bx - ax
  const dz = bz - az
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(x - ax - t * dx, z - az - t * dz)
}

function inOrNear(point: Pair, area: readonly Pair[]): boolean {
  return pointInPolygon(point[0], point[1], area) ||
    area.some((corner, i) => distanceToEdge(point, corner, area[(i + 1) % area.length]!) <= SAME_ROOM_M)
}

function median(values: number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)]!
}

/** Points along each side of the room in which coveredShare looks for the floor. */
const COVER_STEPS = 20

/** How much of `area` has `floor` under it, from 0 to 1. */
function coveredShare(floor: readonly Pair[], area: readonly Pair[]): number {
  const xs = area.map((p) => p[0])
  const zs = area.map((p) => p[1])
  const [x0, z0] = [Math.min(...xs), Math.min(...zs)]
  const [dx, dz] = [(Math.max(...xs) - x0) / COVER_STEPS, (Math.max(...zs) - z0) / COVER_STEPS]
  let inRoom = 0
  let covered = 0
  for (let i = 0.5; i < COVER_STEPS; i++) {
    for (let j = 0.5; j < COVER_STEPS; j++) {
      const [x, z] = [x0 + i * dx, z0 + j * dz]
      if (!pointInPolygon(x, z, area)) continue
      inRoom++
      if (pointInPolygon(x, z, floor)) covered++
    }
  }
  return inRoom === 0 ? 0 : covered / inRoom
}

/** The most floor a patch of the measured room can have beyond the room itself: SAME_ROOM_M more on every side. */
function marginOf(area: readonly Pair[]): number {
  const round = area.reduce((sum, [x, z], i) => {
    const [nextX, nextZ] = area[(i + 1) % area.length]!
    return sum + Math.hypot(nextX - x, nextZ - z)
  }, 0)
  return round * SAME_ROOM_M + 4 * SAME_ROOM_M ** 2
}

/** The measured room's extent on the floor: its floors, or the rectangle its walls span when RoomPlan gave no floor. */
function extentOf(floors: readonly ScenePlane[], walls: readonly ScenePlane[]): Pair[][] {
  if (floors.length > 0) return floors.map((floor) => onFloor(floor.outline))
  const points = walls.flatMap((wall) => onFloor(wall.outline))
  const xs = points.map((p) => p[0])
  const zs = points.map((p) => p[1])
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
  return [[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]]
}

/**
 * `scene` with RoomPlan's `room` in it, in `epoch`, the tracking segment the scan ended in, whose frame the room is in.
 * With no standing wall the scene keeps its own planes and only gains the furniture. `keepFloor` leaves the scene's own
 * floor as it is and leaves RoomPlan's out: a sync point the person reviewed is tied to that floor (./floor-mark.ts).
 */
export function sceneWithRoomPlan(
  scene: SceneGraphSummary, room: RoomPlanRoom, epoch: number, { keepFloor = false }: { keepFloor?: boolean } = {},
): SceneGraphSummary {
  if (room.frame !== 'scan') return scene
  const volumes = [...scene.volumes, ...kept((room.objects ?? []).map((object) => volumeOf(object, epoch)))]
  const walls = kept(room.walls.map((wall) => planeOf(wall, 'wall', 'wall', epoch)))
  if (walls.length === 0) return { ...scene, volumes }
  const floors = kept(room.floors.map((floor) => planeOf(floor, 'floor', 'floor', epoch)))
  const extent = extentOf(floors, walls)
  const inEpoch = (plane: ScenePlane): boolean => plane.epoch === undefined || plane.epoch === epoch
  const underRoom = (floor: ScenePlane): boolean => extent.some((area) => {
    const [x, z] = centreOf(area)
    const outline = onFloor(floor.outline)
    // A bed or a table leaves a hole in a tracked floor, often right in the middle of the room.
    return pointInPolygon(x, z, outline) || coveredShare(outline, area) >= 0.5
  })
  // Someone can walk RoomPlan through more rooms than one, so what lies under any of them is not floor of another room.
  const margin = Math.max(...extent.map(marginOf))
  const beyondRoom = (floor: ScenePlane): boolean => {
    const outline = onFloor(floor.outline)
    return floor.areaM2 - extent.reduce((sum, area) => sum + coveredShare(outline, area) * polygonArea(area), 0) > margin
  }
  const own = scene.planes.filter((plane) => plane.semanticLabel === 'floor' && inEpoch(plane))
  // ARKit often grows one floor under several rooms, and RoomPlan measures one of them. Without ARKit's the other rooms would
  // have no floor, and beside it RoomPlan's would count this room twice.
  const ownFloor = keepFloor || (own.length > 0 && (floors.length === 0 || own.some((floor) => underRoom(floor) && beyondRoom(floor))))
  const stays = (plane: ScenePlane): boolean => {
    if (!inEpoch(plane)) return false
    if (plane.semanticLabel === 'ceiling') return true
    if (plane.semanticLabel === 'floor' && (ownFloor || beyondRoom(plane))) return true
    const outline = onFloor(plane.outline)
    if (outline.length === 0) return false
    if (extent.some((area) => inOrNear(centreOf(outline), area))) return false
    return plane.semanticLabel !== 'floor' || !underRoom(plane)
  }
  const heights = (pick: (...ys: number[]) => number): number | null =>
    median(walls.map((wall) => pick(...wall.outline.map(([, y]) => y))))
  const largest = floors.reduce<ScenePlane | null>((best, floor) => !best || floor.areaM2 > best.areaM2 ? floor : best, null)
  return {
    ...scene,
    floorY: ownFloor && scene.floorY !== null ? scene.floorY : largest?.pose.position.y ?? heights(Math.min),
    // RoomPlan has no ceiling, but its walls reach it.
    ceilingY: scene.ceilingY ?? heights(Math.max),
    planes: [
      ...walls,
      ...(ownFloor ? [] : floors),
      ...kept(room.doors.map((door) => planeOf(door, 'door', 'door', epoch))),
      ...kept(room.openings.map((opening) => planeOf(opening, 'door', 'opening', epoch))),
      ...kept(room.windows.map((window) => planeOf(window, 'window', 'window', epoch))),
      ...scene.planes.filter(stays),
    ],
    volumes,
  }
}
