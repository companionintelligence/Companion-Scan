/**
 * The plan of a scan: its walls, doors, windows and floor as lines, which the editor's Plan draws over the dots
 * (./plan-view.ts) and the map placement editor draws of a scan (`scanFootprint`, viewer.ts).
 *
 * ## Axes and frames
 *
 * Plan axes are `(u, v) = (x, -z)` of a scan's frame: the AR session frame of the capture, right-handed, +Y up,
 * metres (the frame of WorldDetection.worldPos, of the GLB scene root and of the floor-plan job's plan when its
 * `frame` is 'scan'). Looking down, +u is the scan's +x and +v its forward (-z). In the editor a scan's frame is its
 * root's local frame.
 *
 * ## Where the lines come from
 *
 *  - Floors: the scan's floor planes (`xr_plane` nodes tagged floor); else the rooms of the server's floor plan; else
 *    the scan's estimated floor quad (the `floor-plane` node), which is the area the scan covers.
 *  - Walls: each wall plane as a segment (the extreme points of its outline along its long horizontal axis); else the
 *    walls of the server's floor plan. A plan whose frame is the point cloud's own is refused: its numbers are not in
 *    the scan's frame, so nothing of it is drawn.
 *  - Doors and windows: their planes, else the floor plan's.
 *
 * Pure apart from reading a three.js scan graph (scanMapData): no DOM.
 */
import * as THREE from 'three'
import type { Vec3 } from '../world/types.ts'
import { sceneNodeTag, type SceneNodeInfo } from './scene-nodes.ts'

// ─── Plan axes ──────────────────────────────────────────────────────────────

export interface PlanPoint {
  u: number
  v: number
}

/** A scan-frame point on the plan: (x, -z). */
export function planPointOf(p: Vec3): PlanPoint {
  return { u: p.x, v: -p.z }
}

/** The scan-frame point at plan point `p` and height `y`. */
function scanPointOf(p: PlanPoint, y: number): Vec3 {
  return { x: p.u, y, z: -p.v }
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

// ─── What one scan holds, in its own frame ──────────────────────────────────

export type MapPlaneKind = 'floor' | 'ceiling' | 'wall' | 'door' | 'window' | 'raised' | 'other'

export interface MapPlane {
  id: string
  kind: MapPlaneKind
  tag: string | null
  /** The outline in the scan frame. */
  outline: Vec3[]
}

export interface ScanMapData {
  planes: MapPlane[]
  /** The estimated floor quad's corners, scan frame, when the scan has one. */
  estimatedFloor: Vec3[] | null
  /** Floor height in the scan frame: the floor planes', else the GLB's `floorY`, else the estimated floor's. */
  floorY: number | null
}

/** How far above the floor a horizontal plane may sit and still be floor, metres (scene-labels' FLOOR_TOLERANCE_M). */
const FLOOR_TOLERANCE_M = 0.15

function readVec3List(value: unknown): Vec3[] | null {
  if (!Array.isArray(value)) return null
  const out: Vec3[] = []
  for (const entry of value) {
    if (Array.isArray(entry) && entry.length >= 3 && finite(entry[0]) && finite(entry[1]) && finite(entry[2])) {
      out.push({ x: entry[0], y: entry[1], z: entry[2] })
    } else if (entry && typeof entry === 'object' && finite((entry as Vec3).x) && finite((entry as Vec3).y) && finite((entry as Vec3).z)) {
      out.push({ x: (entry as Vec3).x, y: (entry as Vec3).y, z: (entry as Vec3).z })
    } else {
      return null
    }
  }
  return out
}

function readPolygon2(value: unknown): Array<[number, number]> | null {
  if (!Array.isArray(value)) return null
  const out: Array<[number, number]> = []
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length < 2 || !finite(entry[0]) || !finite(entry[1])) return null
    out.push([entry[0], entry[1]])
  }
  return out
}

/** A node's matrix relative to the scan root: what takes its local points into the scan frame. */
function toScanFrame(node: THREE.Object3D, root: THREE.Object3D): THREE.Matrix4 {
  return new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(node.matrixWorld)
}

function planeKind(tag: string | null, orientation: unknown, outline: Vec3[], floorY: number | null): MapPlaneKind {
  if (tag === 'floor' || tag === 'ceiling' || tag === 'wall' || tag === 'door' || tag === 'window') return tag
  let vertical: boolean
  if (orientation === 'vertical') vertical = true
  else if (orientation === 'horizontal') vertical = false
  else {
    const ys = outline.map((p) => p.y)
    vertical = Math.max(...ys) - Math.min(...ys) > 0.1
  }
  if (vertical) return tag === null ? 'wall' : 'other'
  if (tag === null && floorY !== null) {
    const y = outline.reduce((sum, p) => sum + p.y, 0) / outline.length
    if (Math.abs(y - floorY) <= FLOOR_TOLERANCE_M) return 'floor'
  }
  return 'raised'
}

/** The 8 corners of a mesh's own geometry box, in the scan frame: the box as the 3D view draws it now. */
function meshBoxCorners(mesh: THREE.Mesh, root: THREE.Object3D): Vec3[] | null {
  const geometry = mesh.geometry as THREE.BufferGeometry | undefined
  if (!geometry?.getAttribute?.('position')) return null
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box || box.isEmpty()) return null
  const m = toScanFrame(mesh, root)
  const corners: Vec3[] = []
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const p = new THREE.Vector3(x, y, z).applyMatrix4(m)
    corners.push({ x: p.x, y: p.y, z: p.z })
  }
  return corners
}

/**
 * What one scan root holds for the plan, in the scan frame: its room planes, its estimated floor and its floor height.
 */
export function scanMapData(root: THREE.Object3D): ScanMapData {
  root.updateMatrixWorld(true)
  const planeNodes: SceneNodeInfo[] = []
  let estimatedFloor: Vec3[] | null = null
  let estimatedFloorY: number | null = null
  root.traverse((node) => {
    const data = node.userData as Record<string, unknown>
    if (data['type'] === 'xr_plane' && !data['label']) planeNodes.push({ type: 'xr_plane', node, data })
    if (data['objectType'] === 'estimated_floor' && !estimatedFloor) {
      const corners = node instanceof THREE.Mesh ? meshBoxCorners(node, root) : null
      if (corners) {
        estimatedFloor = convexHull(corners.map(planPointOf)).map((p) => scanPointOf(p, corners[0]!.y))
        estimatedFloorY = corners.reduce((sum, p) => sum + p.y, 0) / corners.length
      }
    }
  })

  const outlines = planeNodes.map((info) => {
    const fromOutline = readVec3List(info.data['outline'])
    if (fromOutline && fromOutline.length >= 2) return fromOutline
    const polygon = readPolygon2(info.data['polygon'])
    if (!polygon || polygon.length < 2) return null
    const m = toScanFrame(info.node, root)
    return polygon.map(([x, z]) => {
      const p = new THREE.Vector3(x, 0, z).applyMatrix4(m)
      return { x: p.x, y: p.y, z: p.z }
    })
  })

  // The floor height comes first, from the planes tagged floor, so an untagged horizontal plane near it reads as floor.
  const floorHeights: number[] = []
  planeNodes.forEach((info, index) => {
    const outline = outlines[index]
    if (outline && sceneNodeTag(info) === 'floor') floorHeights.push(outline.reduce((sum, p) => sum + p.y, 0) / outline.length)
  })
  const rootFloorY = (root.userData as Record<string, unknown>)['floorY']
  const floorY = floorHeights.length > 0
    ? floorHeights.reduce((a, b) => a + b, 0) / floorHeights.length
    : finite(rootFloorY) ? rootFloorY : estimatedFloorY

  const planes: MapPlane[] = []
  planeNodes.forEach((info, index) => {
    const outline = outlines[index]
    if (!outline) return
    const tag = sceneNodeTag(info)
    const id = typeof info.data['planeId'] === 'string' ? info.data['planeId'] : info.node.name || info.node.uuid
    planes.push({ id, tag, kind: planeKind(tag, info.data['orientation'], outline, floorY), outline })
  })

  return { planes, estimatedFloor, floorY: floorY ?? null }
}

// ─── The server's floor plan ────────────────────────────────────────────────

/** What the plan reads from a scan's `<base>.floor-plan.json` (the floor-plan job's plan file). */
export interface PlanFileData {
  tool: string | null
  frame: string | null
  units: string | null
  /** Floor height in the plan's frame (the worker's `floorZ`: y for a Y-up plan). */
  floorY: number | null
  walls: Array<[PlanPoint, PlanPoint]>
  /** The bottom and top of each of `walls`, in the same order and on the same axis as `floorY`, where the plan has them. */
  wallHeights?: Array<readonly [number, number] | null>
  ceilingY?: number | null
  rooms: PlanPoint[][]
  /** `heights`: bottom and top, as `wallHeights`. `doorless`: an open doorway, with no door in it. */
  openings: Array<{ a: PlanPoint; b: PlanPoint; kind: 'door' | 'window'; heights?: readonly [number, number]; doorless?: true }>
  /** The rooms whose outline is a loop of walls that closes, or the floor RoomPlan measured. Any other floor plane is the patch the phone tracked. */
  closed: PlanPoint[][]
  /** The footprints of the objects that were measured. */
  footprints: PlanPoint[][]
  areaM2: number | null
}

function readSegment(value: unknown): [PlanPoint, PlanPoint] | null {
  if (!value || typeof value !== 'object') return null
  const s = value as Record<string, unknown>
  if (!finite(s['x1']) || !finite(s['y1']) || !finite(s['x2']) || !finite(s['y2'])) return null
  return [{ u: s['x1'], v: s['y1'] }, { u: s['x2'], v: s['y2'] }]
}

/**
 * The parts of a floor-plan file the plan draws, read defensively: it comes from the server, so anything that is not
 * the worker's schema (walls as `{x1, y1, x2, y2}` in plan units, rooms as `[[u, v], ...]`) is left out. Openings are
 * read when they are segments of the same shape with a door or window kind. Null when it is not a plan at all.
 */
export function readFloorPlanFile(json: unknown): PlanFileData | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const plan = json as Record<string, unknown>
  if (!Array.isArray(plan['walls']) && !Array.isArray(plan['rooms'])) return null
  const walls: Array<[PlanPoint, PlanPoint]> = []
  const wallHeights: Array<readonly [number, number] | null> = []
  for (const wall of Array.isArray(plan['walls']) ? plan['walls'] : []) {
    const segment = readSegment(wall)
    if (!segment) continue
    walls.push(segment)
    const { bottomZ, topZ } = wall as Record<string, unknown>
    wallHeights.push(finite(bottomZ) && finite(topZ) && topZ > bottomZ ? [bottomZ, topZ] : null)
  }
  const rooms: PlanPoint[][] = []
  const closed: PlanPoint[][] = []
  for (const room of Array.isArray(plan['rooms']) ? plan['rooms'] : []) {
    const polygon = readPolygon2((room as { polygon?: unknown } | null)?.polygon)?.map(([u, v]) => ({ u, v }))
    if (!polygon || polygon.length < 3) continue
    rooms.push(polygon)
    const { method, measuredBy } = room as { method?: unknown; measuredBy?: unknown }
    if (method === 'wall-loop' || measuredBy === 'roomplan') closed.push(polygon)
  }
  const footprints: PlanPoint[][] = []
  for (const object of Array.isArray(plan['objects']) ? plan['objects'] : []) {
    const polygon = readPolygon2((object as { footprint?: unknown } | null)?.footprint)
    if (polygon && polygon.length >= 3) footprints.push(polygon.map(([u, v]) => ({ u, v })))
  }
  const openings: PlanFileData['openings'] = []
  for (const opening of Array.isArray(plan['openings']) ? plan['openings'] : []) {
    const segment = readSegment(opening)
    if (!segment) continue
    const record = opening as Record<string, unknown>
    const word = [record['kind'], record['type'], record['label'], record['semanticLabel']].find((w) => typeof w === 'string') as string | undefined
    const kind = word && /window/i.test(word) ? 'window' : 'door'
    const { bottomZ, topZ } = record
    openings.push({
      a: segment[0], b: segment[1], kind,
      ...(finite(bottomZ) && finite(topZ) && topZ > bottomZ ? { heights: [bottomZ, topZ] as const } : {}),
      ...(record['doorless'] === true ? { doorless: true as const } : {}),
    })
  }
  const text = (key: string) => (typeof plan[key] === 'string' ? plan[key] as string : null)
  return {
    tool: text('tool'),
    frame: text('frame'),
    units: text('units'),
    floorY: finite(plan['floorZ']) ? plan['floorZ'] : null,
    walls,
    wallHeights,
    ceilingY: finite(plan['ceilingZ']) ? plan['ceilingZ'] : null,
    rooms,
    openings,
    closed,
    footprints,
    areaM2: finite(plan['areaM2']) ? plan['areaM2'] : null,
  }
}

// ─── The plan ───────────────────────────────────────────────────────────────

export interface ScanPlan {
  floors: PlanPoint[][]
  walls: Array<[PlanPoint, PlanPoint]>
  openings: Array<{ a: PlanPoint; b: PlanPoint; kind: 'door' | 'window' }>
  /** The scan has a floor-plan file drawn in the point cloud's own frame, which can't be put over the scan. */
  refused: boolean
}

/** Andrew's monotone chain: the convex hull of the points, counter-clockwise in (u, v). */
export function convexHull(points: PlanPoint[]): PlanPoint[] {
  // Corners that differ by a rounding error are one corner: sorted by their exact values they break the chain below.
  const snap = (value: number): number => Math.round(value * 1e9) / 1e9
  const sorted = points.map((point) => ({ ...point, u: snap(point.u), v: snap(point.v) })).sort((a, b) => a.u - b.u || a.v - b.v)
  if (sorted.length <= 2) return sorted
  const cross = (o: PlanPoint, a: PlanPoint, b: PlanPoint) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u)
  const lower: PlanPoint[] = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-12) lower.pop()
    lower.push(p)
  }
  const upper: PlanPoint[] = []
  for (const p of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-12) upper.pop()
    upper.push(p)
  }
  upper.pop()
  lower.pop()
  return [...lower, ...upper]
}

/**
 * A vertical plane's outline as one segment on the plan: its points projected on their long axis (the principal
 * direction of the outline's plan points), from the lowest to the highest projection.
 */
export function segmentOfOutline(points: PlanPoint[]): [PlanPoint, PlanPoint] | null {
  if (points.length < 2) return null
  const mu = points.reduce((s, p) => s + p.u, 0) / points.length
  const mv = points.reduce((s, p) => s + p.v, 0) / points.length
  let suu = 0
  let svv = 0
  let suv = 0
  for (const p of points) {
    suu += (p.u - mu) ** 2
    svv += (p.v - mv) ** 2
    suv += (p.u - mu) * (p.v - mv)
  }
  const angle = 0.5 * Math.atan2(2 * suv, suu - svv)
  const du = Math.cos(angle)
  const dv = Math.sin(angle)
  let min = Infinity
  let max = -Infinity
  for (const p of points) {
    const t = (p.u - mu) * du + (p.v - mv) * dv
    min = Math.min(min, t)
    max = Math.max(max, t)
  }
  if (!(max - min > 1e-6)) return null
  return [{ u: mu + du * min, v: mv + dv * min }, { u: mu + du * max, v: mv + dv * max }]
}

export function polygonArea(points: PlanPoint[]): number {
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    area += a.u * b.v - b.u * a.v
  }
  return Math.abs(area) / 2
}

/** A scan's plan in its own frame, from its planes and, for what those don't give, its floor-plan file. */
export function scanPlan(data: ScanMapData, file: PlanFileData | null = null): ScanPlan {
  const plan: ScanPlan = { floors: [], walls: [], openings: [], refused: false }
  for (const { kind, outline } of data.planes) {
    const points = outline.map(planPointOf)
    // A floor's outline is drawn in the runtime's order: a room can be L-shaped, which a hull would fill in.
    if (kind === 'floor' && points.length >= 3 && polygonArea(points) > 1e-4) plan.floors.push(points)
    if (kind !== 'wall' && kind !== 'door' && kind !== 'window') continue
    const segment = segmentOfOutline(points)
    if (!segment) continue
    if (kind === 'wall') plan.walls.push(segment)
    else plan.openings.push({ a: segment[0], b: segment[1], kind })
  }
  if (file) {
    plan.refused = file.frame !== 'scan' || file.units === 'cloud'
    if (!plan.refused) {
      if (plan.walls.length === 0) plan.walls.push(...file.walls)
      if (plan.floors.length === 0) plan.floors.push(...file.rooms)
      if (plan.openings.length === 0) plan.openings.push(...file.openings)
    }
  }
  if (plan.floors.length === 0 && data.estimatedFloor && data.estimatedFloor.length >= 3) plan.floors.push(convexHull(data.estimatedFloor.map(planPointOf)))
  return plan
}
