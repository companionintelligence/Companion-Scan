/** A Quest Space Setup boundary can accompany a walk only in the camera's original STAGE.
 * The headset has already reflected Z for BOTH. The shared floor-plan renderer projects (x,-z).
 * A standalone Save map file has no such relationship and is deliberately not accepted. */
import { createHash } from 'node:crypto'
import { isObjectId, legacyObjectName } from '../src/shared/object-id.ts'
import { readSyncAnchor, type SyncAnchor } from '../src/shared/room-sync.ts'
import type { SidecarDetection } from './world/sidecar_detections.ts'
import {
  add, cross, isUsablePose, length, normalize, orientationOfNormal, pointInPolygon, polygonArea,
  poseInverseApply, scale, sub, unitQuat,
} from '../src/ar/scene-geometry.ts'
import type { SceneGraphSummary, ScenePlane, ScenePose, Vec3 } from '../src/world/types.ts'

const labels = new Map([
  ['Floor', 'floor'], ['Ceiling', 'ceiling'], ['Wall', 'wall'],
  ['Door', 'door'], ['Door frame', 'door'], ['Window', 'window'], ['Window frame', 'window'],
])
type Point = [number, number]
type Boundary = ScenePlane & { boundary: 'extent' | 'contour' }
export interface QuestRoom extends SceneGraphSummary { poseSupport?: { inside: number; total: number }; epoch: number; planes: Boundary[]; syncAnchor?: SyncAnchor }
export type RoomStatus = 'invalid' | 'epoch-mismatch' | 'no-scan' | 'conflict' | 'saved'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Return only fields needed to verify that all frames share an origin. */
export function questCamera(meta: Record<string, unknown>): { epoch: number; position: Vec3 } | null {
  const epoch = meta.epoch
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0 || !object(meta.pose)) return null
  const pose = meta.pose as unknown as ScenePose
  if (!isUsablePose(pose) || length(pose.position) >= 1000) return null
  const { x, y, z } = pose.position
  return { epoch, position: { x, y, z } }
}

function side([x, z]: Point, [u, v]: Point, [a, b]: Point) {
  return (u - x) * (b - z) - (v - z) * (a - x)
}

/** Adjacent patches may meet along an edge. Reject crossed outlines and overlapping
 * floors instead of letting the plan add the same square metres twice. */
function crossed(a: Point[], b: Point[]) {
  for (const [i, p] of a.entries()) {
    const q = a[(i + 1) % a.length]!
    for (const [j, r] of b.entries()) {
      const s = b[(j + 1) % b.length]!
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) return true
    }
  }
  return false
}

function overlaps(a: Point[], b: Point[]) {
  if (crossed(a, b)) return true
  // Test open interiors at every interval between vertex heights. With crossings
  // excluded, the order of the edges cannot change between these heights.
  function spans(poly: Point[], z: number) {
    const xs: number[] = []
    for (const [i, [x, y]] of poly.entries()) {
      const [u, v] = poly[(i + 1) % poly.length]!
      if ((y > z) !== (v > z)) xs.push(x + (z - y) * (u - x) / (v - y))
    }
    return xs.sort((x, y) => x - y)
  }
  const ys = [...new Set([...a, ...b].map(p => p[1]))].sort((x, y) => x - y)
  for (let k = 1; k < ys.length; k++) {
    const z = (ys[k]! + ys[k - 1]!) / 2
    const l = spans(a, z), r = spans(b, z)
    let i = 0, j = 0
    while (i + 1 < l.length && j + 1 < r.length) {
      if (Math.min(l[i + 1]!, r[j + 1]!) - Math.max(l[i]!, r[j]!) > 0.001) return true
      if (l[i + 1]! < r[j + 1]!) i += 2
      else j += 2
    }
  }
  return false
}

/** Some XR_FB_scene contours continue with the first few vertices after the closing edge.
 * Accept only an exact repeated prefix. A second loop or an unrelated tail is ambiguous. */
export function openContour<T extends readonly number[]>(points: T[]): T[] | null {
  if (points.length < 3 || points.length > 128) return null
  const first = points[0]!
  const same = (a: T, b: T) => a.length === b.length && a.every((v, i) => v === b[i])
  const end = points.findIndex((p, i) => i > 0 && same(p, first))
  if (end === -1) return points
  if (end < 3 || points.length - end >= end || !points.slice(end).every((p, i) => same(p, points[i]!))) return null
  return points.slice(0, end)
}

function planeOf(raw: unknown, index: number, epoch: number): Boundary | null {
  if (!object(raw) || typeof raw.label !== 'string' || !Array.isArray(raw.corners) ||
      raw.corners.length < 3 || raw.corners.length > 128 ||
      (raw.boundary !== 'contour' && raw.boundary !== 'extent')) return null
  const semanticLabel = labels.get(raw.label)
  if (!semanticLabel) return null
  const vertices: Vec3[] = []
  for (const p of raw.corners) {
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite) || Math.hypot(...p) >= 1000) return null
    vertices.push({ x: p[0], y: p[1], z: p[2] })
  }
  const contour = openContour(vertices.map(v => [v.x, v.y, v.z]))
  if (!contour) return null
  vertices.length = contour.length
  const position = scale(vertices.reduce(add), 1 / vertices.length)
  let sum = { x: 0, y: 0, z: 0 }
  for (const [i, p] of vertices.entries()) {
    sum = add(sum, cross(sub(p, position), sub(vertices[(i + 1) % vertices.length]!, position)))
  }
  let normal = normalize(sum)
  if (!normal) return null
  const horizontal = semanticLabel === 'floor' || semanticLabel === 'ceiling'
  const orientation = orientationOfNormal(normal)
  if (orientation !== (horizontal ? 'horizontal' : 'vertical')) return null
  if (horizontal && (semanticLabel === 'floor' ? normal.y < 0 : normal.y > 0)) normal = scale(normal, -1)
  // Shortest rotation from plane-local up, with an explicit half-turn at the antipode.
  const rotation = normal.y < -1 + 1e-12 ? { x: 1, y: 0, z: 0, w: 0 }
    : unitQuat({ x: normal.z, y: 0, z: -normal.x, w: 1 + normal.y })
  const pose = { position, rotation }
  const polygon: Point[] = []
  for (const p of vertices) {
    const local = poseInverseApply(pose, p)
    if (Math.abs(local.y) > 0.01) return null
    polygon.push([local.x, local.z])
  }
  const areaM2 = polygonArea(polygon)
  if (areaM2 < (semanticLabel === 'floor' ? 0.05 : 0.001) || crossed(polygon, polygon)) return null
  return {
    source: 'meta-openxr', id: 'quest-plane-' + index, epoch, semanticLabel, rawSemanticLabel: raw.label,
    boundary: raw.boundary, orientation, pose, polygon, areaM2,
    outline: vertices.map(p => [p.x, p.y, p.z]),
  }
}

export function questRoom(raw: unknown, cameras: Array<ReturnType<typeof questCamera>> | undefined): QuestRoom | 'invalid' | 'epoch-mismatch' {
  if (!object(raw) || raw.schema !== 'companion-scan-room-v1' || raw.source !== 'quest-space-setup' ||
      raw.units !== 'm' || raw.coordinates !== 'local-stage-right-handed-y-up' || raw.alignedToScan !== true ||
      typeof raw.epoch !== 'number' || !Number.isSafeInteger(raw.epoch) || raw.epoch < 0 ||
      !Array.isArray(raw.planes) || !raw.planes.length || raw.planes.length > 96) return 'invalid'
  if (!cameras?.length || cameras.some(c => c?.epoch !== raw.epoch)) return 'epoch-mismatch'
  const planes: Boundary[] = []
  const floors: Point[][] = []
  // A measured floor already supplies the footprint. For bounds-only or
  // mesh-only rooms, duplicate walls are evidence of an ambiguous loop.
  // Keep those observations so the planner can withhold an unsafe area.
  const floorRecords = raw.planes.filter(p => object(p) && p.label === 'Floor')
  const measuredFloor = floorRecords.length > 0 && floorRecords.every(p => p.boundary === 'contour')
  const walls = new Set<string>()
  let floorY: number | null = null, ceilingY: number | null = null
  for (const item of raw.planes) {
    const plane = planeOf(item, planes.length, raw.epoch)
    if (!plane) return 'invalid'
    if (measuredFloor && plane.semanticLabel === 'wall') {
      // Replayed boundaries may start at a different corner or run backwards.
      // Keep exact edges, not a rounded centre or normal, so neighbouring panels stay distinct.
      const corners = plane.outline.map(p => JSON.stringify(p))
      const edges = corners.map((p, i) => [p, corners[(i + 1) % corners.length]!].sort().join(':'))
      const signature = edges.sort().join('|')
      if (walls.has(signature)) continue
      walls.add(signature)
    }
    const y = plane.pose.position.y
    if (plane.semanticLabel === 'floor') {
      const contour: Point[] = plane.outline.map(([x, , z]) => [x, z])
      if (floors.length >= 8 || floors.some(other => overlaps(contour, other))) return 'invalid'
      floors.push(contour)
      floorY = Math.min(floorY ?? y, y)
    } else if (plane.semanticLabel === 'ceiling') ceilingY = Math.max(ceilingY ?? y, y)
    planes.push(plane)
  }
  if (floorY === null && !planes.some(p => p.semanticLabel === 'wall')) return 'invalid'
  if (floorY !== null && ceilingY !== null && ceilingY <= floorY) return 'invalid'
  // A map from another origin can have the same integer epoch. Require a camera in
  // the footprint when present. A wall-only capture makes no claim about floor area.
  let poseSupport: QuestRoom['poseSupport']
  if (floors.length) {
    const inside = cameras.filter(c => c && c.position.y > floorY! &&
      (ceilingY === null || c.position.y < ceilingY) && floors.some(f => pointInPolygon(c.position.x, c.position.z, f)))
    if (!inside.length) return 'epoch-mismatch'
    // A single sample before a massive discontinuity is not a usable common
    // origin. Ordinary doorway transitions and continuous long walks are valid.
    if (inside.length === 1 && cameras.length >= 10 &&
        cameras.every(c => c === inside[0] || length(sub(c!.position, inside[0]!.position)) > 25)) return 'epoch-mismatch'
    if (inside.length < cameras.length) poseSupport = { inside: inside.length, total: cameras.length }
  }
  const syncAnchor = readSyncAnchor(raw.syncAnchor, raw.epoch, floorY, floors)
  return { version: 1, source: 'meta-openxr', referenceSpace: 'stage', epoch: raw.epoch,
    floorY, ceilingY, planes, meshes: [], volumes: [], ...(poseSupport ? { poseSupport } : {}), ...(syncAnchor ? { syncAnchor } : {}) }
}

function boxVector(value: unknown, min: number, max: number): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  const [x, y, z] = value
  if (![x, y, z].every(n => Number.isFinite(n) && n >= min && n <= max)) return null
  return { x, y, z }
}

type ReviewedBox = SidecarDetection & { objectId: string }

/** Only a hand-edited room.boxes entry may become a manual 3D tag. Never promote
 * frameTags or inferred geometry. Room positions and yaw already reflect Z. */
export function questRoomBoxes(value: unknown, epoch: number): ReviewedBox[] | null {
  if (!Number.isSafeInteger(epoch) || epoch < 0 || !Array.isArray(value) || !value.length || value.length > 32) return null
  const seen = new Set<string>()
  const boxes: ReviewedBox[] = []
  for (const item of value) {
    if (!object(item)) return null
    const { id, label, yaw } = item
    if (!isObjectId(id) || seen.has(id) || item.epoch !== epoch || item.reviewedByUser !== true ||
        typeof label !== 'string' || !label.trim() || label.length > 96 || [...label].length > 48 ||
        /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(label) ||
        typeof yaw !== 'number' || !Number.isFinite(yaw) || Math.abs(yaw) > Math.PI) return null
    const center = boxVector(item.center, -100, 100)
    const size = boxVector(item.size, .02, 20)
    if (!center || !size) return null
    const rotation = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
    seen.add(id)
    boxes.push({
      objectId: id, label: label.trim(), origin: 'user', labelSource: 'user', placement: 'manual',
      reviewedByUser: true, confidence: 1, worldPos: center, worldRot: rotation,
      obb: { center, size, rotation, basis: 'manual' },
    })
  }
  return boxes
}

/** Acknowledge an identical replay without restoring deleted objects or overwriting
 * changes made since that save. Store the receipt atomically with the detections. */
export function questBoxUpdate(value: unknown, epoch: number, previous: Record<string, unknown>) {
  const boxes = questRoomBoxes(value, epoch)
  if (!boxes) return null
  const canonical = [...boxes].sort((a, b) => a.objectId < b.objectId ? -1 : a.objectId > b.objectId ? 1 : 0)
  const receipt = createHash('sha256').update(JSON.stringify([epoch, canonical])).digest('hex')
  if (previous.questRoomBoxReceipt !== undefined) {
    return previous.questRoomBoxReceipt === receipt ? { count: boxes.length, patch: null } : null
  }
  const existing = previous.detections === undefined ? [] : previous.detections
  if (!Array.isArray(existing)) return null
  const ids = new Set(boxes.map(box => box.objectId))
  for (const [i, item] of existing.entries()) {
    if (!object(item)) continue
    const id = isObjectId(item.objectId) ? item.objectId
      : typeof item.label === 'string' ? legacyObjectName(item.label, i + 1) : null
    if (id && ids.has(id)) return null
  }
  const detections = [...existing, ...boxes]
  return { count: boxes.length, patch: { detections, detectionCount: detections.length, questRoomBoxReceipt: receipt } }
}

/** An optional, explicitly shared MRUK mesh. Coordinates already include
 * the global anchor's transform and the capture's single Z reflection.
 * A rejected mesh must not discard an otherwise valid room or its tags. */
export interface QuestRoomMesh {
  epoch: number
  positions: number[]
  indices: number[]
}

export function questRoomMesh(value: unknown, epoch: number): QuestRoomMesh | 'invalid' | 'epoch-mismatch' {
  if (!object(value) || !Number.isSafeInteger(value.epoch)) return 'invalid'
  if (value.epoch !== epoch) return 'epoch-mismatch'
  const { positions, indices } = value
  if (!Array.isArray(positions) || positions.length < 9 || positions.length > 60_000 || positions.length % 3 ||
      !Array.isArray(indices) || indices.length < 3 || indices.length > 90_000 || indices.length % 3 ||
      !positions.every(n => Number.isFinite(n) && Math.abs(n) <= 50) ||
      !indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < positions.length / 3)) return 'invalid'
  // Ignore vendor identifiers, confidence arrays, and any unrelated properties.
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i+1], c = 3 * indices[i+2]
    const ux = positions[b] - positions[a], uy = positions[b+1] - positions[a+1], uz = positions[b+2] - positions[a+2]
    const vx = positions[c] - positions[a], vy = positions[c+1] - positions[a+1], vz = positions[c+2] - positions[a+2]
    if (Math.hypot(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx) > 2e-8) return { epoch, positions, indices }
  }
  return 'invalid'
}
