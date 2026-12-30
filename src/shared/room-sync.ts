import { pointInPolygon } from '../ar/scene-geometry.ts'
import type { Vec3, FloorPlanFile } from '../world/types.ts'

/** Use a baseline long enough to compare the direction across phones and headsets. */
export const MIN_SYNC_DISTANCE_M = 0.6

export interface SyncAnchor {
  label: 'Sync point'
  epoch: number
  position: Vec3
  forward: Vec3
}

type Pair = [number, number]
function distance(x: number, z: number, [a, b]: Pair, [c, d]: Pair) {
  const u = c - a,
    v = d - b
  const t = Math.min(1, Math.max(0, ((x - a) * u + (z - b) * v) / (u * u + v * v || 1)))
  return Math.hypot(x - a - t * u, z - b - t * v)
}

/** Include the polygon edge, with a caller-specified allowance for position rounding. */
export function onFloor(x: number, z: number, poly: Pair[], toleranceM: number): boolean {
  return poly.length >= 3 && (pointInPolygon(x, z, poly) ||
    poly.some((v, i) => distance(x, z, v, poly[(i + 1) % poly.length]!) <= toleranceM))
}

/** Validate the explicitly chosen point in the measured tracking epoch.
 * Permit a ray landing just outside the perimeter when picking a corner.
 * Never keep device IDs, notes, or arbitrary labels from the wire. */
export function readSyncAnchor(
  raw: unknown,
  epoch: unknown,
  floor: number | null,
  floors: Pair[][],
): SyncAnchor | undefined {
  const a = raw as Partial<SyncAnchor> | null
  if (
    !a ||
    a.label !== 'Sync point' ||
    !Number.isSafeInteger(a.epoch) ||
    a.epoch !== epoch ||
    a.epoch! < 0 ||
    floor === null ||
    !Number.isFinite(floor) ||
    !a.position ||
    !a.forward
  )
    return
  const p = a.position,
    f = a.forward
  if (
    ![p.x, p.y, p.z, f.x, f.y, f.z].every(Number.isFinite) ||
    Math.abs(p.y - floor) > 0.12 ||
    Math.abs(f.y) > 0.01 ||
    Math.abs(Math.hypot(f.x, f.z) - 1) > 0.01
  )
    return
  if (!floors.some(poly => onFloor(p.x, p.z, poly, 0.08))) return
  const length = Math.hypot(f.x, f.z)
  return {
    label: 'Sync point',
    epoch: a.epoch!,
    position: { x: p.x, y: floor, z: p.z },
    forward: { x: f.x / length, y: 0, z: f.z / length },
  }
}

export type RoomFit = {
  yaw: number
  x: number
  y: number
  z: number
  errorM: number
  method: 'sync point' | 'floor and walls'
  refinedByWalls?: boolean
  partial?: boolean
}
export function placePoint(t: RoomFit, p: Vec3) {
  const c = Math.cos(t.yaw),
    s = Math.sin(t.yaw)
  return { x: t.x + c * p.x + s * p.z, y: t.y + p.y, z: t.z - s * p.x + c * p.z }
}
type Segment = [Pair, Pair]
function segmentError(lines: Segment[], targets: Segment[], yaw: number, dx: number, dv: number) {
  // Work in plan axes (x,-z). The reverse comparison catches missing walls.
  let sum = 0,
    worst = 0
  const c = Math.cos(yaw),
    s = Math.sin(yaw)
  for (const [[a, b], [u, v]] of lines)
    for (const k of [0, 0.5, 1]) {
      const x = a + k * (u - a),
        y = b + k * (v - b)
      let best = Infinity
      for (const [l, r] of targets)
        best = Math.min(best, distance(c * x - s * y + dx, s * x + c * y + dv, l, r))
      worst = Math.max(best, worst)
      sum += best ** 2
    }
  return Math.max(worst / 2, Math.sqrt(sum / (lines.length * 3)))
}

function survey(p: FloorPlanFile, minWalls = 3) {
  const bounded = (v: number) => Number.isFinite(v) && Math.abs(v) < 1000
  if (
    p?.tool !== 'scene-planes' ||
    p.units !== 'm' ||
    p.frame !== 'scan' ||
    p.upAxis !== 'y' ||
    p.floorZ === null ||
    !bounded(p.floorZ) ||
    !Array.isArray(p.rooms) ||
    p.rooms.length !== 1 ||
    !Array.isArray(p.walls) ||
    p.walls.length < minWalls ||
    p.walls.length > 96
  )
    return
  const poly = p.rooms[0]?.polygon
  if (
    !Array.isArray(poly) ||
    poly.length < 3 ||
    poly.length > 128 ||
    !poly.every((v) => Array.isArray(v) && v.length === 2 && v.every(bounded)) ||
    !(p.areaM2! > 0) ||
    !Number.isFinite(p.areaM2)
  )
    return
  const walls: Segment[] = []
  for (const w of p.walls) {
    if (!w || ![w.x1, w.y1, w.x2, w.y2].every(bounded)) return
    walls.push([
      [w.x1, w.y1],
      [w.x2, w.y2],
    ])
  }
  const edges: Segment[] = poly.map((a, i) => [a, poly[(i + 1) % poly.length]!])
  const anchor = readSyncAnchor(p.syncAnchor, p.syncAnchor?.epoch, p.floorZ, [poly.map(([x, v]) => [x, -v])])
  if (p.syncAnchor && !anchor) return
  return { edges, walls, floor: p.floorZ, anchor }
}

/** Propose a rigid, gravity-preserving transform into the first scan.
 * A symmetric floor needs two explicit matching marks. Never rescale a room. */
function fitCompleteRooms(base: FloorPlanFile, moving: FloorPlanFile): RoomFit | null {
  const a = survey(base),
    b = survey(moving)
  if (
    !a ||
    !b ||
    Math.abs(base.areaM2! / moving.areaM2! - 1) > 0.08 ||
    (base.ceilingHeightM != null &&
      moving.ceilingHeightM != null &&
      Math.abs(base.ceilingHeightM - moving.ceilingHeightM) > 0.15)
  )
    return null
  const candidates: RoomFit[] = []
  function check(yaw: number, to: Pair, from: Pair, method: RoomFit['method']) {
    const c = Math.cos(yaw),
      s = Math.sin(yaw)
    const x = to[0] - c * from[0] + s * from[1],
      v = to[1] - s * from[0] - c * from[1]
    let errorM = 0
    for (const [first, second] of [
      [a!.edges, b!.edges],
      [a!.walls, b!.walls],
    ] as const) {
      errorM = Math.max(
        errorM,
        segmentError(second, first, yaw, x, v),
        segmentError(first, second, -yaw, -c * x - s * v, s * x - c * v),
      )
      if (!(errorM <= 0.12)) return
    }
    candidates.push({ yaw, x, y: a!.floor - b!.floor, z: -v, errorM, method })
  }
  // The two pinches provide a starting pose. A small direction error
  // becomes a large displacement at the opposite end of the room.
  let marked: RoomFit | undefined
  if (a.anchor && b.anchor) {
    const heading = (m: SyncAnchor) => Math.atan2(-m.forward.z, m.forward.x)
    check(
      heading(a.anchor) - heading(b.anchor),
      [a.anchor.position.x, -a.anchor.position.z],
      [b.anchor.position.x, -b.anchor.position.z],
      'sync point',
    )
    marked = candidates.pop()
    if (marked && marked.errorM <= 0.005) return marked
  } else if (a.anchor || b.anchor) return null

  const length = ([[x, y], [u, v]]: Segment) => Math.hypot(u - x, v - y)
  const direction = ([[x, y], [u, v]]: Segment) => Math.atan2(v - y, u - x)
  const longest = a.edges.reduce((x, y) => (length(x) > length(y) ? x : y))
  if (length(longest) < 0.5) return marked ?? null
  for (const edge of b.edges) {
    if (Math.abs(length(edge) - length(longest)) > 0.16) continue
    check(direction(longest) - direction(edge), longest[0], edge[0], 'floor and walls')
    check(direction(longest) - direction(edge) + Math.PI, longest[0], edge[1], 'floor and walls')
  }
  // Require the measured floor AND walls to support a substantially tighter
  // fit. Do not snap to another corner, an opposite wall, or an unmarked pose.
  const options = candidates.filter((t) => {
    if (!a.anchor || !b.anchor) return true
    if (t.errorM > 0.04 || (marked && t.errorM > marked.errorM * 0.65)) return false
    const p = placePoint(t, b.anchor.position)
    if (Math.hypot(p.x - a.anchor.position.x, p.z - a.anchor.position.z) > 0.06) return false
    const f = placePoint({ ...t, x: 0, y: 0, z: 0 }, b.anchor.forward)
    return f.x * a.anchor.forward.x + f.z * a.anchor.forward.z >= Math.cos((4 * Math.PI) / 180)
  })
  const [best, ...rest] = options.sort((x, y) => x.errorM - y.errorM)
  if (
    !best ||
    rest.some(
      (t) =>
        t.errorM - best.errorM < 0.045 &&
        (Math.cos(t.yaw - best.yaw) < 0.999 || Math.hypot(t.x - best.x, t.z - best.z) > 0.08),
    )
  )
    return marked ?? null
  return a.anchor ? { ...best, method: 'sync point', refinedByWalls: true } : best
}

// Phones can track patches of a larger floor. A patch boundary is not a
// measured wall. Only accept a directed pair backed by two nonparallel wall
// spans in a single surveyed Quest room. No scale changes or inferred walls.
function partialFit(reference: FloorPlanFile, phone: FloorPlanFile): RoomFit | null {
  if (reference?.source !== 'meta-openxr' || !['arkit', 'arcore'].includes(phone?.source ?? '')) return null
  const full = survey(reference)
  if (
    !full?.anchor ||
    !phone.syncAnchor ||
    !Array.isArray(phone.rooms) ||
    phone.rooms.length < 1 ||
    phone.rooms.length > 16 ||
    !Array.isArray(phone.walls) ||
    phone.walls.length < 2 ||
    phone.walls.length > 96 ||
    !(phone.areaM2! > 0 && phone.areaM2! < reference.areaM2! * 0.92) ||
    (reference.ceilingHeightM != null &&
      phone.ceilingHeightM != null &&
      !(Math.abs(reference.ceilingHeightM - phone.ceilingHeightM) <= 0.15))
  )
    return null
  const patches = phone.rooms.map((room) => survey({ ...phone, rooms: [room], syncAnchor: undefined }, 2))
  if (patches.some((p) => !p)) return null
  const patch = patches[0]!
  const anchor = readSyncAnchor(
    phone.syncAnchor,
    phone.syncAnchor.epoch,
    patch.floor,
    phone.rooms.map((r) => r.polygon.map(([x, y]): Pair => [x, -y])),
  )
  if (!anchor) return null
  const heading = (m: SyncAnchor) => Math.atan2(-m.forward.z, m.forward.x)
  const yaw = heading(full.anchor) - heading(anchor)
  const c = Math.cos(yaw),
    s = Math.sin(yaw)
  const x = full.anchor.position.x - c * anchor.position.x - s * anchor.position.z
  const z = full.anchor.position.z + s * anchor.position.x - c * anchor.position.z
  const turn = ([a, b]: Pair): Pair => [c * a - s * b + x, s * a + c * b - z]
  const polygon = reference.rooms[0]!.polygon
  for (const room of phone.rooms) {
    for (const point of room.polygon) {
      const [u, v] = turn(point)
      if (!pointInPolygon(u, v, polygon) && !full.edges.some(([a, b]) => distance(u, v, a, b) <= 0.12))
        return null
    }
  }
  let errorM = 0
  const directions: number[] = []
  for (const [from, to] of patch.walls) {
    const a = turn(from),
      b = turn(to)
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6) continue
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
    let best = Infinity
    for (const [p, q] of full.walls) {
      const diff = angle - Math.atan2(q[1] - p[1], q[0] - p[0])
      if (Math.abs(Math.sin(diff)) > 0.1 || Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5) continue
      best = Math.min(best, Math.max(distance(...a, p, q), distance(...b, p, q)))
    }
    if (best > 0.12) return null
    errorM = Math.max(errorM, best)
    directions.push(angle)
  }
  if (!directions.some((a) => directions.some((b) => Math.abs(Math.sin(a - b)) >= 0.7))) return null
  return { yaw, x, y: full.floor - patch.floor, z, errorM, method: 'sync point', partial: true }
}

export function fitRooms(base: FloorPlanFile, moving: FloorPlanFile): RoomFit | null {
  const fit = fitCompleteRooms(base, moving) ?? partialFit(base, moving)
  if (fit) return fit
  const reverse = partialFit(moving, base)
  if (!reverse) return null
  const { x, y, z, yaw } = reverse
  const c = Math.cos(yaw),
    s = Math.sin(yaw)
  return { ...reverse, yaw: -yaw, y: -y, x: -c * x + s * z, z: -s * x - c * z }
}
