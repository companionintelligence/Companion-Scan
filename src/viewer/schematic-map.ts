/**
 * The schematic map: a top-down plan of the scanned room, its walls and floor, with every tagged object on it.
 *
 * ## Axes and frames
 *
 * Plan axes are `(u, v) = (x, -z)` of a scan's frame: the AR session frame of the capture, right-handed, +Y up,
 * metres (the frame of WorldDetection.worldPos, of the GLB scene root and of the floor-plan job's plan when its
 * `frame` is 'scan'). Looking down, +u is the scan's +x and +v its forward (-z). In the editor a scan's frame is its
 * root's local frame, so a node's scan-frame position is `root.worldToLocal(node.getWorldPosition())`.
 *
 * One scan is drawn in its own frame. Several scans are drawn through each root's placement (`toMap`, the root's
 * matrix in the world group), so they line up as they do in the 3D view.
 *
 * ## What is drawn
 *
 *  - Floors: the scan's floor planes (`xr_plane` nodes tagged floor); else the rooms of the server's floor plan; else
 *    the scan's estimated floor quad (the `floor-plane` node), dashed, as the area the scan covers.
 *  - Walls: each wall plane as a segment (the extreme points of its outline along its long horizontal axis); else the
 *    walls of the server's floor plan. A plan whose frame is the point cloud's own is refused: its numbers are not in
 *    the scan's frame, so nothing of it is drawn and a note says so.
 *  - Doors and windows: their planes, as segments in their own colours.
 *  - Raised surfaces (a table top, a bed, any other horizontal plane above the floor): faint.
 *  - Objects: every visible detection, scene volume and object added by hand: its box's footprint when it has a box
 *    sized from an `obb` (solid when measured, dashed when estimated from the 2D box), and a marker with its label and
 *    a one-line facts summary. Hidden (deleted) objects are left out.
 *
 * Pure apart from reading a three.js scan graph (scanMapData): no DOM. The SVG is a string, with every label escaped
 * (escapeHtml): labels are what people and the vision model typed. ./map-panel.ts shows it.
 */
import * as THREE from 'three'
import { formatFactsSummary } from '../shared/object-facts.ts'
import { labelDisplayCss } from '../shared/cv-palette.ts'
import type { Vec3 } from '../world/types.ts'
import { resolveDetectionMesh } from './detections.ts'
import { escapeHtml } from './html.ts'
import { nodeFacts, objectHidden, objectNodesOf } from './object-edits.ts'
import { sceneNodeTag, type SceneNodeInfo } from './scene-nodes.ts'
import type { PointScale } from './measure-area.ts'
import { scaleBarLabel } from './scale-bar.ts'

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
export function scanPointOf(p: PlanPoint, y: number): Vec3 {
  return { x: p.u, y, z: -p.v }
}

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** `p` through a column-major 4x4 (THREE.Matrix4.elements). */
export function transformPoint(m: readonly number[], p: Vec3): Vec3 {
  return {
    x: m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!,
    y: m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!,
    z: m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!,
  }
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

export interface MapObject {
  /** The object's id (its node's `objectId`): what a click selects, and what its patches target. */
  id: string
  label: string
  origin: 'vision' | 'user' | 'scene'
  factsLine: string
  /** Scan frame. */
  position: Vec3
  /** The corners of its box, scan frame, when its box is sized from an obb. */
  box?: Vec3[]
  /** True when that box was measured (a scene volume or mesh, or set by hand), false when estimated. */
  measured: boolean
}

export interface ScanMapData {
  planes: MapPlane[]
  objects: MapObject[]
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

interface Obb {
  center: Vec3
  rotation: { x: number; y: number; z: number; w: number }
  size: Vec3
  basis?: string
}

function readObb(value: unknown): Obb | null {
  if (!value || typeof value !== 'object') return null
  const obb = value as Record<string, unknown>
  const center = obb['center'] as Vec3 | undefined
  const size = obb['size'] as Vec3 | undefined
  const rotation = obb['rotation'] as Obb['rotation'] | undefined
  if (!center || !size || !finite(center.x) || !finite(center.y) || !finite(center.z)) return null
  if (!finite(size.x) || !finite(size.y) || !finite(size.z) || size.x <= 0 || size.z <= 0) return null
  const q = rotation && finite(rotation.x) && finite(rotation.y) && finite(rotation.z) && finite(rotation.w)
    ? rotation
    : { x: 0, y: 0, z: 0, w: 1 }
  return { center, size, rotation: q, basis: typeof obb['basis'] === 'string' ? obb['basis'] : undefined }
}

function boxCorners(center: Vec3, rotation: Obb['rotation'], size: Vec3): Vec3[] {
  const q = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w)
  const corners: Vec3[] = []
  for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
    const p = new THREE.Vector3(sx * size.x, sy * size.y, sz * size.z).applyQuaternion(q)
    corners.push({ x: center.x + p.x, y: center.y + p.y, z: center.z + p.z })
  }
  return corners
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

const MEASURED_BASES: ReadonlySet<string> = new Set(['scene-volume', 'scene-mesh', 'manual'])

/**
 * What one scan root holds for the map, in the scan frame: its room planes, its visible objects, its estimated floor
 * and its floor height. Call it on a root as the editor has it, after the patches were replayed.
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

  const objects: MapObject[] = []
  for (const node of objectNodesOf(root)) {
    const data = node.userData as Record<string, unknown>
    // A textured room GLB carries labelled object anchors alongside its floor, ceiling and wall nodes.
    const anchor = data['role'] === 'object' && typeof data['objectId'] === 'string'
    if (data['objectType'] !== 'detection' && !anchor) continue
    if (objectHidden(node)) continue
    const label = typeof data['label'] === 'string' ? data['label'] : ''
    if (!label) continue
    const world = node.getWorldPosition(new THREE.Vector3())
    const local = root.worldToLocal(world.clone())
    const origin = anchor ? 'scene' : data['origin'] === 'user' || data['origin'] === 'scene' ? data['origin'] : 'vision'
    const obb = readObb(data['obb'])
    let box: Vec3[] | undefined
    if (obb) {
      const mesh = resolveDetectionMesh(node)
      box = (mesh ? meshBoxCorners(mesh, root) : null) ?? boxCorners(obb.center, obb.rotation, obb.size)
    } else if (anchor) {
      // Read a small anchor's actual face vertices. The optimizer folds KHR_mesh_quantization's
      // decode scale into the node transform. Applying that scale to metre-valued extras a second
      // time stretched a 5 m cabinet past the walls. Projecting the mesh also preserves user edits.
      const mesh = resolveDetectionMesh(node)
      const matrix = toScanFrame(mesh ?? node, root)
      const positions = mesh?.geometry.getAttribute('position')
      const corners = readVec3List(data['corners'])
      const center = readVec3List([data['center']])?.[0]
      if (positions && positions.count >= 3 && positions.count <= 2048) {
        box = Array.from({ length: positions.count }, (_, i) => {
          const v = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(matrix)
          return { x: v.x, y: v.y, z: v.z }
        })
      } else if (!positions && corners && center && corners.length >= 3) {
        // A geometry-free node carries its outline in the original scan frame.
        box = corners.map(p => {
          const v = new THREE.Vector3(p.x - center.x, p.y - center.y, p.z - center.z).applyMatrix4(matrix)
          return { x: v.x, y: v.y, z: v.z }
        })
      }
    }
    objects.push({
      id: typeof data['objectId'] === 'string' ? data['objectId'] : node.uuid,
      label,
      origin,
      factsLine: formatFactsSummary(nodeFacts(node).facts),
      position: { x: local.x, y: local.y, z: local.z },
      ...(box ? { box } : {}),
      measured: obb ? MEASURED_BASES.has(obb.basis ?? '') : !!box && data['boundary'] === 'extent',
    })
  }

  return { planes, objects, estimatedFloor, floorY: floorY ?? null }
}

// ─── The server's floor plan ────────────────────────────────────────────────

/** What the map reads from a scan's `<base>.floor-plan.json` (the floor-plan job's plan file). */
export interface PlanFileData {
  tool: string | null
  frame: string | null
  units: string | null
  /** Floor height in the plan's frame (the worker's `floorZ`: y for a Y-up plan). */
  floorY: number | null
  walls: Array<[PlanPoint, PlanPoint]>
  rooms: PlanPoint[][]
  openings: Array<{ a: PlanPoint; b: PlanPoint; kind: 'door' | 'window' }>
}

function readSegment(value: unknown): [PlanPoint, PlanPoint] | null {
  if (!value || typeof value !== 'object') return null
  const s = value as Record<string, unknown>
  if (!finite(s['x1']) || !finite(s['y1']) || !finite(s['x2']) || !finite(s['y2'])) return null
  return [{ u: s['x1'], v: s['y1'] }, { u: s['x2'], v: s['y2'] }]
}

/**
 * The parts of a floor-plan file the map draws, read defensively: it comes from the server, so anything that is not
 * the worker's schema (walls as `{x1, y1, x2, y2}` in plan units, rooms as `[[u, v], ...]`) is left out. Openings are
 * read when they are segments of the same shape with a door or window kind. Null when it is not a plan at all.
 */
export function readFloorPlanFile(json: unknown): PlanFileData | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const plan = json as Record<string, unknown>
  if (!Array.isArray(plan['walls']) && !Array.isArray(plan['rooms'])) return null
  const walls: Array<[PlanPoint, PlanPoint]> = []
  for (const wall of Array.isArray(plan['walls']) ? plan['walls'] : []) {
    const segment = readSegment(wall)
    if (segment) walls.push(segment)
  }
  const rooms: PlanPoint[][] = []
  for (const room of Array.isArray(plan['rooms']) ? plan['rooms'] : []) {
    const polygon = readPolygon2((room as { polygon?: unknown } | null)?.polygon)
    if (polygon && polygon.length >= 3) rooms.push(polygon.map(([u, v]) => ({ u, v })))
  }
  const openings: PlanFileData['openings'] = []
  for (const opening of Array.isArray(plan['openings']) ? plan['openings'] : []) {
    const segment = readSegment(opening)
    if (!segment) continue
    const record = opening as Record<string, unknown>
    const word = [record['kind'], record['type'], record['label'], record['semanticLabel']].find((w) => typeof w === 'string') as string | undefined
    const kind = word && /window/i.test(word) ? 'window' : 'door'
    openings.push({ a: segment[0], b: segment[1], kind })
  }
  const text = (key: string) => (typeof plan[key] === 'string' ? plan[key] as string : null)
  return {
    tool: text('tool'),
    frame: text('frame'),
    units: text('units'),
    floorY: finite(plan['floorZ']) ? plan['floorZ'] : null,
    walls,
    rooms,
    openings,
  }
}

// ─── The map ────────────────────────────────────────────────────────────────

export interface SchematicScanInput {
  scanId: string
  name: string
  data: ScanMapData
  /** Scan frame to map frame, column-major (THREE.Matrix4.elements). Absent: the map is this scan's own frame. */
  toMap?: readonly number[]
  /** The scan's floor-plan file (readFloorPlanFile), when the floor-plan job wrote one. */
  plan?: PlanFileData | null
  /** What one unit of the scan is worth (classifyPointScale, ./measure-area.ts), which the scale bar's label reads. Absent: not recorded. */
  scale?: PointScale
}

export interface MapSegment {
  scanId: string
  a: PlanPoint
  b: PlanPoint
}

export interface MapPolygon {
  scanId: string
  points: PlanPoint[]
}

export interface MapMarker {
  scanId: string
  id: string
  label: string
  factsLine: string
  origin: 'vision' | 'user' | 'scene'
  at: PlanPoint
  footprint?: PlanPoint[]
  measured: boolean
  color: string
}

export interface MapScan {
  scanId: string
  name: string
  floorY: number | null
  toMap: readonly number[]
  /** What one unit of the scan is worth: the scale bar says metres only when every scan drawn records metres. */
  scale: PointScale
}

export interface SchematicMap {
  floors: Array<MapPolygon & { source: 'planes' | 'plan' | 'estimated' }>
  raised: Array<MapPolygon & { tag: string | null }>
  walls: Array<MapSegment & { source: 'planes' | 'plan' }>
  openings: Array<MapSegment & { kind: 'door' | 'window' }>
  /** Vertical planes that are neither wall nor opening (a screen, wall art), drawn faintly. */
  others: MapSegment[]
  objects: MapMarker[]
  scans: MapScan[]
  bounds: { minU: number; minV: number; maxU: number; maxV: number } | null
  /** What was drawn from what, and what was refused and why: one sentence each. */
  notes: string[]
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

export function pointInPolygon(p: PlanPoint, polygon: PlanPoint[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!
    const b = polygon[j]!
    if ((a.v > p.v) !== (b.v > p.v) && p.u < ((b.u - a.u) * (p.v - a.v)) / (b.v - a.v) + a.u) inside = !inside
  }
  return inside
}

/** Builds the map from the scans to draw. Each scan's geometry goes through its own `toMap`. */
export function buildSchematicMap(inputs: readonly SchematicScanInput[]): SchematicMap {
  const map: SchematicMap = { floors: [], raised: [], walls: [], openings: [], others: [], objects: [], scans: [], bounds: null, notes: [] }
  for (const input of inputs) {
    const m = input.toMap && input.toMap.length === 16 && input.toMap.every(finite) ? input.toMap : IDENTITY
    const plan = (p: Vec3) => planPointOf(transformPoint(m, p))
    const { data } = input
    const name = input.name || input.scanId
    map.scans.push({ scanId: input.scanId, name, floorY: data.floorY, toMap: m, scale: input.scale ?? 'unrecorded' })

    let floorCount = 0
    let wallCount = 0
    for (const plane of data.planes) {
      const points = plane.outline.map(plan)
      // A floor or surface outline is drawn in the runtime's order: a room can be L-shaped, which a hull would fill in.
      if (plane.kind === 'floor') {
        if (points.length >= 3 && polygonArea(points) > 1e-4) {
          map.floors.push({ scanId: input.scanId, points, source: 'planes' })
          floorCount++
        }
      } else if (plane.kind === 'raised') {
        if (points.length >= 3 && polygonArea(points) > 1e-4) map.raised.push({ scanId: input.scanId, points, tag: plane.tag })
      } else if (plane.kind === 'wall' || plane.kind === 'door' || plane.kind === 'window' || plane.kind === 'other') {
        const segment = segmentOfOutline(points)
        if (!segment) continue
        if (plane.kind === 'wall') {
          map.walls.push({ scanId: input.scanId, a: segment[0], b: segment[1], source: 'planes' })
          wallCount++
        } else if (plane.kind === 'other') {
          map.others.push({ scanId: input.scanId, a: segment[0], b: segment[1] })
        } else {
          map.openings.push({ scanId: input.scanId, a: segment[0], b: segment[1], kind: plane.kind })
        }
      }
    }

    // The server's plan: only when it is in this scan's frame. Its walls and rooms fill in what the planes did not give.
    const file = input.plan
    if (file) {
      const inScanFrame = file.frame === 'scan' && file.units !== 'cloud'
      if (!inScanFrame) {
        map.notes.push(`${name}: its floor plan is in the point cloud's own frame, not the scan's, so it is not drawn here.`)
      } else {
        const y = file.floorY ?? data.floorY ?? 0
        const toPlan = (p: PlanPoint) => plan(scanPointOf(p, y))
        if (wallCount === 0 && file.walls.length > 0) {
          for (const [a, b] of file.walls) map.walls.push({ scanId: input.scanId, a: toPlan(a), b: toPlan(b), source: 'plan' })
          wallCount += file.walls.length
          map.notes.push(`${name}: walls from the floor-plan job${file.units === 'session' ? ', in AR session units' : ''}.`)
        }
        if (floorCount === 0) {
          for (const room of file.rooms) {
            map.floors.push({ scanId: input.scanId, points: room.map(toPlan), source: 'plan' })
            floorCount++
          }
        }
        if (map.openings.every((o) => o.scanId !== input.scanId)) {
          for (const opening of file.openings) map.openings.push({ scanId: input.scanId, a: toPlan(opening.a), b: toPlan(opening.b), kind: opening.kind })
        }
      }
    }

    if (floorCount === 0 && data.estimatedFloor && data.estimatedFloor.length >= 3) {
      map.floors.push({ scanId: input.scanId, points: convexHull(data.estimatedFloor.map(plan)), source: 'estimated' })
      if (wallCount === 0) map.notes.push(`${name}: no walls or floor are known yet. The dashed outline is the area the scan covers.`)
    } else if (floorCount === 0 && wallCount === 0) {
      map.notes.push(`${name}: no walls or floor are known yet.`)
    }

    for (const object of data.objects) {
      const footprint = object.box ? convexHull(object.box.map(plan)) : undefined
      map.objects.push({
        scanId: input.scanId,
        id: object.id,
        label: object.label,
        factsLine: object.factsLine,
        origin: object.origin,
        at: plan(object.position),
        ...(footprint && footprint.length >= 3 ? { footprint } : {}),
        measured: object.measured,
        color: labelDisplayCss(object.label),
      })
    }
  }
  map.bounds = boundsOf(map)
  return map
}

function boundsOf(map: SchematicMap): SchematicMap['bounds'] {
  let minU = Infinity
  let minV = Infinity
  let maxU = -Infinity
  let maxV = -Infinity
  const add = (p: PlanPoint) => {
    minU = Math.min(minU, p.u)
    minV = Math.min(minV, p.v)
    maxU = Math.max(maxU, p.u)
    maxV = Math.max(maxV, p.v)
  }
  for (const f of map.floors) f.points.forEach(add)
  for (const r of map.raised) r.points.forEach(add)
  for (const s of [...map.walls, ...map.openings, ...map.others]) { add(s.a); add(s.b) }
  for (const o of map.objects) {
    add(o.at)
    o.footprint?.forEach(add)
  }
  return Number.isFinite(minU) ? { minU, minV, maxU, maxV } : null
}

// ─── Clicks: which object, and where a new one goes ─────────────────────────

/**
 * The object at plan point `p`: the smallest footprint holding it, else the nearest marker within `tolerance` (plan
 * units). Null when there is none.
 */
export function objectAt(map: SchematicMap, p: PlanPoint, tolerance: number): MapMarker | null {
  let best: MapMarker | null = null
  let bestArea = Infinity
  for (const object of map.objects) {
    if (!object.footprint || !pointInPolygon(p, object.footprint)) continue
    const area = polygonArea(object.footprint)
    if (area < bestArea) {
      best = object
      bestArea = area
    }
  }
  let nearest: MapMarker | null = null
  let nearestDistance = tolerance
  for (const object of map.objects) {
    const d = Math.hypot(object.at.u - p.u, object.at.v - p.v)
    if (d <= nearestDistance) {
      nearest = object
      nearestDistance = d
    }
  }
  // A marker clicked on wins over the footprint around it: it is the more precise target.
  return nearest ?? best
}

/** The scan a new object placed at `p` goes into: the preferred one when it is drawn, the one whose floor holds `p`, else the first. */
export function scanForPoint(map: SchematicMap, p: PlanPoint, preferredScanId: string | null): MapScan | null {
  if (preferredScanId) {
    const preferred = map.scans.find((scan) => scan.scanId === preferredScanId)
    if (preferred) return preferred
  }
  if (map.scans.length <= 1) return map.scans[0] ?? null
  const holding = map.floors.find((floor) => pointInPolygon(p, floor.points))
  return map.scans.find((scan) => scan.scanId === holding?.scanId) ?? map.scans[0] ?? null
}

/**
 * The scan-frame point under plan point `p` on the scan's floor (its floorY, or 0 when none is known): the point
 * whose map projection is `p`, found through the scan's `toMap`. Null when the scan's floor stands on edge in the map.
 */
export function scanPointAt(scan: MapScan, p: PlanPoint): Vec3 | null {
  const m = scan.toMap
  const y = scan.floorY ?? 0
  // (A·P).x = u and (A·P).z = -v, with P = (px, y, pz): two equations in px and pz.
  const a = m[0]!
  const b = m[8]!
  const c = m[2]!
  const d = m[10]!
  const e = p.u - m[4]! * y - m[12]!
  const f = -p.v - m[6]! * y - m[14]!
  const det = a * d - b * c
  if (Math.abs(det) < 1e-9) return null
  return { x: (e * d - b * f) / det, y, z: (a * f - c * e) / det }
}

// ─── The view and the SVG ───────────────────────────────────────────────────

export interface SchematicView {
  widthPx: number
  heightPx: number
  centerU: number
  centerV: number
  metersPerPx: number
  /** The selected object's id, drawn with a ring. */
  selectedId?: string | null
}

/** Room the fitted view keeps on the right of the plan for the labels written beside markers, pixels. */
const LABEL_ROOM_PX = 40
/** A marker this far across the view (as a fraction of its width) has its label on its left, so it is not cut off. */
const LABEL_FLIP_AT = 0.62

/**
 * The view that fits `bounds` in a `widthPx` × `heightPx` panel, with a margin, and room on the right for the labels of
 * the objects at the plan's right edge; a 6 m square when there is nothing.
 */
export function viewToFit(bounds: SchematicMap['bounds'], widthPx: number, heightPx: number): Pick<SchematicView, 'centerU' | 'centerV' | 'metersPerPx'> {
  const w = Math.max(1, widthPx)
  const h = Math.max(1, heightPx)
  if (!bounds) return { centerU: 0, centerV: 0, metersPerPx: 6 / Math.min(w, h) }
  const spanU = Math.max(bounds.maxU - bounds.minU, 1)
  const spanV = Math.max(bounds.maxV - bounds.minV, 1)
  const labelRoom = Math.min(LABEL_ROOM_PX, w * 0.3)
  const metersPerPx = Math.max(spanU / Math.max(1, w * 0.9 - labelRoom), spanV / (h * 0.86))
  // The plan sits left of the panel's centre by half the label room, so the room is on the right.
  return { centerU: (bounds.minU + bounds.maxU) / 2 + (labelRoom / 2) * metersPerPx, centerV: (bounds.minV + bounds.maxV) / 2, metersPerPx }
}

/** The plan point under pixel (x, y) of the view (top-left origin). */
export function planPointAtPixel(view: SchematicView, x: number, y: number): PlanPoint {
  return {
    u: view.centerU + (x - view.widthPx / 2) * view.metersPerPx,
    v: view.centerV - (y - view.heightPx / 2) * view.metersPerPx,
  }
}

/** The view zoomed by `factor` (above 1 zooms in) about pixel (x, y), which stays under the cursor. */
export function zoomView(view: SchematicView, factor: number, x: number, y: number): SchematicView {
  const anchor = planPointAtPixel(view, x, y)
  const metersPerPx = Math.min(1, Math.max(0.0005, view.metersPerPx / factor))
  return {
    ...view,
    metersPerPx,
    centerU: anchor.u - (x - view.widthPx / 2) * metersPerPx,
    centerV: anchor.v + (y - view.heightPx / 2) * metersPerPx,
  }
}

/** The view moved by a drag of (dx, dy) pixels. */
export function panView(view: SchematicView, dx: number, dy: number): SchematicView {
  return { ...view, centerU: view.centerU - dx * view.metersPerPx, centerV: view.centerV + dy * view.metersPerPx }
}

/** The longest of 1, 2 and 5 times a power of ten metres that is at most `targetPx` pixels long at this scale. */
export function scaleBarMeters(metersPerPx: number, targetPx = 96): number {
  const target = Math.max(metersPerPx * targetPx, 1e-6)
  const power = 10 ** Math.floor(Math.log10(target))
  for (const step of [5, 2, 1]) if (step * power <= target) return step * power
  return power
}

const n = (value: number) => Number(value.toFixed(4))

function pointsAttr(points: PlanPoint[]): string {
  return points.map((p) => `${n(p.u)},${n(-p.v)}`).join(' ')
}

/**
 * The map as an SVG document, for a panel `view.widthPx` × `view.heightPx` pixels. Its user units are metres, with
 * x = u and y = -v, so the plan is the right way up; strokes are in pixels whatever the zoom. Every label is escaped.
 */
export function schematicMapSvg(map: SchematicMap, view: SchematicView, title = 'Schematic map'): string {
  const mpp = view.metersPerPx
  const w = view.widthPx * mpp
  const h = view.heightPx * mpp
  const minX = view.centerU - w / 2
  const minY = -view.centerV - h / 2
  const px = (pixels: number) => n(pixels * mpp)
  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" class="schematic-map-svg" width="${Math.round(view.widthPx)}" height="${Math.round(view.heightPx)}" viewBox="${n(minX)} ${n(minY)} ${n(w)} ${n(h)}" role="group" aria-label="${escapeHtml(title)}">`)
  parts.push(`<title>${escapeHtml(title)}</title>`)
  parts.push(`<rect x="${n(minX)}" y="${n(minY)}" width="${n(w)}" height="${n(h)}" fill="#0c1820"/>`)

  // A grid of round metres, coarser when zoomed out.
  const grid = Math.max(scaleBarMeters(mpp, 70), 0.25)
  if (w / grid <= 120 && h / grid <= 120) {
    const lines: string[] = []
    for (let x = Math.ceil(minX / grid) * grid; x <= minX + w; x += grid) lines.push(`M${n(x)} ${n(minY)}V${n(minY + h)}`)
    for (let y = Math.ceil(minY / grid) * grid; y <= minY + h; y += grid) lines.push(`M${n(minX)} ${n(y)}H${n(minX + w)}`)
    parts.push(`<path class="map-grid" d="${lines.join('')}" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/>`)
  }

  for (const floor of map.floors) {
    const dashed = floor.source === 'estimated'
    parts.push(`<polygon class="map-floor" data-source="${floor.source}" points="${pointsAttr(floor.points)}" fill="#1f4250" fill-opacity="${dashed ? 0.25 : 0.6}" stroke="#7fa6b3" stroke-opacity="0.7" stroke-width="1" vector-effect="non-scaling-stroke"${dashed ? ' stroke-dasharray="6 4"' : ''}/>`)
  }
  for (const surface of map.raised) {
    parts.push(`<polygon class="map-raised" points="${pointsAttr(surface.points)}" fill="#8fb4c0" fill-opacity="0.16" stroke="#8fb4c0" stroke-opacity="0.35" stroke-width="1" vector-effect="non-scaling-stroke"/>`)
  }
  for (const other of map.others) {
    parts.push(`<line class="map-other" x1="${n(other.a.u)}" y1="${n(-other.a.v)}" x2="${n(other.b.u)}" y2="${n(-other.b.v)}" stroke="#a9c1c9" stroke-opacity="0.35" stroke-width="2" vector-effect="non-scaling-stroke"/>`)
  }
  for (const wall of map.walls) {
    parts.push(`<line class="map-wall" data-source="${wall.source}" x1="${n(wall.a.u)}" y1="${n(-wall.a.v)}" x2="${n(wall.b.u)}" y2="${n(-wall.b.v)}" stroke="#e3edf0" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`)
  }
  for (const opening of map.openings) {
    const color = opening.kind === 'door' ? '#ffcc80' : '#80deea'
    parts.push(`<line class="map-opening" data-kind="${opening.kind}" x1="${n(opening.a.u)}" y1="${n(-opening.a.v)}" x2="${n(opening.b.u)}" y2="${n(-opening.b.v)}" stroke="${color}" stroke-width="6" stroke-linecap="butt" vector-effect="non-scaling-stroke"/>`)
  }

  // Try both sides of the marker before moving a caption up or down a line. Keep each
  // object's position and pick target exact, including shelves directly above each other.
  const captions: Array<{ left: number, right: number, y: number, height: number }> = []
  for (const object of map.objects) {
    const id = escapeHtml(object.id)
    const color = escapeHtml(object.color)
    const selected = view.selectedId === object.id
    parts.push(`<g class="map-object${selected ? ' is-selected' : ''}" data-object-id="${id}" data-scan-id="${escapeHtml(object.scanId)}" data-origin="${object.origin}" tabindex="0" role="button" aria-label="${escapeHtml(object.label)}">`)
    if (object.footprint) {
      parts.push(`<polygon class="map-footprint" points="${pointsAttr(object.footprint)}" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="${selected ? 2.5 : 1.5}" vector-effect="non-scaling-stroke"${object.measured ? '' : ' stroke-dasharray="4 3"'}/>`)
    }
    if (selected) parts.push(`<circle cx="${n(object.at.u)}" cy="${n(-object.at.v)}" r="${px(10)}" fill="none" stroke="#72ddd4" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`)
    const shape = object.origin === 'user'
      ? `<rect class="map-marker" x="${n(object.at.u - mpp * 5)}" y="${n(-object.at.v - mpp * 5)}" width="${px(10)}" height="${px(10)}" transform="rotate(45 ${n(object.at.u)} ${n(-object.at.v)})"`
      : `<circle class="map-marker" cx="${n(object.at.u)}" cy="${n(-object.at.v)}" r="${px(5)}"`
    parts.push(`${shape} fill="${color}" stroke="#061219" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`)
    const x = (object.at.u - minX) / mpp
    const y = (-object.at.v - minY) / mpp
    const preferred = x > view.widthPx * LABEL_FLIP_AT
    let onLeft = preferred
    let shift = 0
    if (x > 0 && x < view.widthPx && y > 0 && y < view.heightPx && captions.length < 512) {
      const width = Math.max(object.label.length * 8, object.factsLine.length * 6)
      const height = object.factsLine ? 30 : 17
      place: for (const delta of [0, -height, height, -2 * height, 2 * height]) {
        for (const leftSide of [preferred, !preferred]) {
          const left = leftSide ? x - 8 - width : x + 8
          const right = left + width
          const top = y + delta - 14
          if (left < 0 || right > view.widthPx || top < 0 || top + height > view.heightPx) continue
          if (captions.some(c => c.right > left && c.left < right && c.y + c.height > top && c.y < top + height)) continue
          onLeft = leftSide
          shift = delta
          captions.push({ left, right, y: top, height })
          break place
        }
      }
    }
    const textX = n(object.at.u + (onLeft ? -8 : 8) * mpp)
    const anchor = onLeft ? ' text-anchor="end"' : ''
    parts.push(`<text class="map-label" x="${textX}" y="${n(-object.at.v + mpp * (shift - 2))}"${anchor} font-size="${px(12)}" font-weight="${selected ? 800 : 700}" fill="#f2f7f8" stroke="#061219" stroke-width="3" paint-order="stroke" vector-effect="non-scaling-stroke">${escapeHtml(object.label)}</text>`)
    if (object.factsLine) {
      parts.push(`<text class="map-facts" x="${textX}" y="${n(-object.at.v + mpp * (shift + 11))}"${anchor} font-size="${px(10)}" fill="#b8cdd3" stroke="#061219" stroke-width="3" paint-order="stroke" vector-effect="non-scaling-stroke">${escapeHtml(object.factsLine)}</text>`)
    }
    parts.push('</g>')
  }

  // The scale bar, bottom left, a round length. Metres only where every scan drawn records metres (./scale-bar.ts).
  const bar = scaleBarMeters(mpp)
  const x0 = minX + mpp * 14
  const y0 = minY + h - mpp * 16
  parts.push(`<g class="map-scale"><path d="M${n(x0)} ${n(y0 - mpp * 5)}V${n(y0)}H${n(x0 + bar)}V${n(y0 - mpp * 5)}" stroke="#ffffff" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/>`)
  parts.push(`<text x="${n(x0 + bar + mpp * 6)}" y="${n(y0 + mpp * 1)}" font-size="${px(11)}" fill="#ffffff">${escapeHtml(scaleBarLabel(bar, map.scans.map((scan) => scan.scale)))}</text></g>`)
  parts.push('</svg>')
  return parts.join('')
}
