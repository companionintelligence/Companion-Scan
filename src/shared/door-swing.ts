// Shared metric swing geometry. Keep this module free of browser and renderer dependencies.
export interface SweepBox {
  id: string
  kind: string
  x: number
  z: number
  width: number
  height: number
  depth: number
  rotation: 0 | 90 | 180 | 270
  projection: number
  open: boolean
}
type Point = [number, number]
type Plan = {
  outlines: Point[][]
  walls: [number, number, number, number][]
  openings: [number, number, number, number][]
}
interface Layout {
  name: string
  items: SweepBox[]
  doors?: Door[]
}

// The proposal lives in the original plan's X/Z frame only. A panel occupies
// its entire horizontal envelope, including the portion below knee height.
export function footprint(item: SweepBox) {
  const { x, z, width, depth, rotation, projection, open } = item
  const across = rotation === 90 || rotation === 270
  const dx = (across ? depth : width) / 2,
    dz = (across ? width : depth) / 2
  const reach = open ? projection : 0
  return {
    left: x - dx - (rotation === 270 ? reach : 0),
    right: x + dx + (rotation === 90 ? reach : 0),
    top: z - dz - (rotation === 180 ? reach : 0),
    bottom: z + dz + (rotation === 0 ? reach : 0),
  }
}
/** Metres in the selected plan. Side is relative to the directed opening A → B
 * in the top view (+Z down), not the camera or the hinge. */
export interface Door {
  opening: number
  hinge: 'start' | 'end'
  side: 'left' | 'right' | 'slide'
  travel: number
  width: number
  height: number
  source: 'plan' | 'tape'
}

type Segment = Plan['walls'][number]
type Contact = {
  at: Point
  angle: number
  label: string
  itemId?: string
  uncertain: boolean
}
export interface Sweep {
  door: Door
  pivot: Point
  heading: number
  sign: 1 | -1
  contacts: Contact[]
  discrepancy: boolean
  shared: number[]
}
const radians = Math.PI / 180
const eps = 1e-8
const tau = 2 * Math.PI
const delta = ([a, b]: Point, [x, z]: Point): Point => [a - x, b - z]
const dot = ([a, b]: Point, [x, z]: Point) => a * x + b * z
const cross = ([a, b]: Point, [x, z]: Point) => a * z - b * x
const lerp = ([x, z]: Point, [a, b]: Point, t: number): Point => [x + (a - x) * t, z + (b - z) * t]
const atAngle = (s: Sweep, degrees: number): Point => {
  const a = s.heading + degrees * radians * s.sign
  return [Math.cos(a), Math.sin(a)]
}
export function tip(s: Sweep, degrees: number): Point {
  const [x, z] = atAngle(s, degrees)
  return [s.pivot[0] + x * s.door.width, s.pivot[1] + z * s.door.width]
}
function angle(s: Sweep, p: Point) {
  const [x, z] = delta(p, s.pivot)
  const value = ((Math.atan2(z, x) - s.heading) * s.sign + 2 * tau) % tau
  return value > tau - eps ? 0 : value / radians
}

/** Exact segment clipping. Polar angle is monotone along either side of a
 * straight edge. Only endpoints and intersections with the radius and the
 * closed leaf can be the first contact. No grid cells or animation ticks. */
function edge(s: Sweep, a: Point, b: Point, radius: number) {
  const candidates: Point[] = [a, b]
  const d = delta(b, a),
    o = delta(a, s.pivot)
  const len2 = dot(d, d)
  const add = (t: number) => {
    if (t >= -eps && t <= 1 + eps) candidates.push(lerp(a, b, Math.max(0, Math.min(1, t))))
  }
  if (len2 > eps * eps) {
    const product = dot(o, d)
    const disc = product * product - len2 * (dot(o, o) - radius * radius)
    if (disc >= -eps * len2) {
      const root = Math.sqrt(Math.max(0, disc))
      add((-product - root) / len2)
      add((-product + root) / len2)
    }
    const axis = atAngle(s, 0)
    if (Math.abs(cross(d, axis)) > eps) add(-cross(o, axis) / cross(d, axis))
  }
  return candidates.filter((p) => {
    const v = delta(p, s.pivot),
      distance = Math.hypot(...v)
    return distance > eps && distance <= radius + eps && angle(s, p) <= s.door.travel + eps
  })
}
function first(s: Sweep, points: Point[]) {
  return points.map((at) => ({ at, angle: angle(s, at) })).sort((a, b) => a.angle - b.angle)[0]
}
function hitBox(s: Sweep, item: SweepBox, margin: number) {
  const { left, right, top, bottom } = footprint(item)
  // Square uncertainty envelope intentionally errs towards remeasurement.
  const x = left - margin,
    z = top - margin,
    a = right + margin,
    b = bottom + margin
  const [px, pz] = s.pivot
  if (Math.hypot(Math.max(0, x - px, px - a), Math.max(0, z - pz, pz - b)) > s.door.width + eps) return
  if (px >= x && px <= a && pz >= z && pz <= b) return { at: s.pivot, angle: 0 }
  const path: Point[] = [
    [x, z],
    [a, z],
    [a, b],
    [x, b],
  ]
  return first(
    s,
    path.flatMap((p, i) => edge(s, p, path[(i + 1) % 4], s.door.width)),
  )
}
function sameWall(s: Sweep, [x, z, a, b]: Segment) {
  const axis = atAngle(s, 0)
  return (
    Math.abs(cross(delta([x, z], s.pivot), axis)) < 0.001 &&
    Math.abs(cross(delta([a, b], s.pivot), axis)) < 0.001
  )
}
function sectorsMeet(a: Sweep, b: Sweep) {
  const rayCrosses = (s: Sweep, t: Sweep) =>
    [0, t.door.travel].some((angle) => edge(s, t.pivot, tip(t, angle), s.door.width).length > 0)
  if (rayCrosses(a, b) || rayCrosses(b, a)) return true
  // The two arcs can intersect even when none of the radial edges meet.
  const [dx, dz] = delta(b.pivot, a.pivot),
    d = Math.hypot(dx, dz)
  const r = a.door.width,
    t = b.door.width
  if (d < eps || d > r + t + eps || d < Math.abs(r - t) - eps) return false
  const x = (r * r - t * t + d * d) / (2 * d),
    h = Math.sqrt(Math.max(0, r * r - x * x))
  return [h, -h].some((y) => {
    const p: Point = [a.pivot[0] + (x * dx - y * dz) / d, a.pivot[1] + (x * dz + y * dx) / d]
    return angle(a, p) <= a.door.travel + eps && angle(b, p) <= b.door.travel + eps
  })
}

export function auditDoors(layout: Layout, plan: Plan, tolerance: number) {
  const swings: Sweep[] = [],
    warnings: string[] = []
  for (const door of layout.doors ?? []) {
    const opening = plan.openings[door.opening]
    const n = door.opening + 1
    if (!opening || Math.hypot(opening[2] - opening[0], opening[3] - opening[1]) < 0.1) {
      warnings.push('Recheck opening ' + n + ' on the current plan')
      continue
    }
    const [x, z, a, b] = opening,
      end = door.hinge === 'end'
    const direction = end ? -1 : 1
    const discrepancy = Math.abs(Math.hypot(a - x, b - z) - door.width) > tolerance + 0.001
    const s: Sweep = {
      door,
      pivot: end ? [a, b] : [x, z],
      heading: Math.atan2((b - z) * direction, (a - x) * direction),
      sign: (door.side === 'right') !== end ? 1 : -1,
      contacts: [],
      discrepancy,
      shared: [],
    }
    swings.push(s)
    if (discrepancy) warnings.push('Remeasure opening ' + n + ' · width differs from the plan')
    if (door.side === 'slide') continue
    layout.items.forEach((item, i) => {
      const hit = hitBox(s, item, 0)
      const near = hit ?? (tolerance > 0 ? hitBox(s, item, tolerance) : undefined)
      if (!near) return
      s.contacts.push({ ...near, itemId: item.id, label: item.kind + ' ' + (i + 1), uncertain: !hit })
    })
    // A measured wall commonly includes its opening. Ignore only its own
    // collinear support. Keep jambs and oblique walls in the collision set.
    plan.walls.forEach((wall, i) => {
      if (sameWall(s, wall)) return
      const [x, z, a, b] = wall
      const hit = first(s, edge(s, [x, z], [a, b], door.width))
      if (hit) s.contacts.push({ ...hit, label: 'wall ' + (i + 1), uncertain: false })
    })
    s.contacts.sort((a, b) => a.angle - b.angle)
    const hit = s.contacts[0]
    if (hit)
      warnings.push(
        'Door ' +
          n +
          (hit.uncertain ? ' may touch ' : ' meets ') +
          hit.label +
          ' at ' +
          Math.round(hit.angle * 10) / 10 +
          '°' +
          (hit.uncertain ? ' · remeasure' : ''),
      )
    for (const other of swings) {
      if (other === s || other.door.side === 'slide' || !sectorsMeet(s, other)) continue
      s.shared.push(other.door.opening)
      other.shared.push(door.opening)
      warnings.push('Doors ' + (other.door.opening + 1) + ' and ' + n + ' share swing space')
    }
  }
  return { swings, warnings }
}

/** Stop at the first possible contact. This replays the declared geometry,
 * not sampled camera poses. Sliding hardware has no assumed trajectory. */
export function replaySwing(s: Sweep, target: number) {
  if (!Number.isFinite(target) || s.door.side === 'slide') return null
  const requested = Math.max(0, Math.min(s.door.travel, target))
  const contact = s.contacts.find((c) => c.angle <= requested + eps)
  const angle = contact?.angle ?? requested
  return { angle, tip: tip(s, angle), contact }
}

/** Straight, upright passage through the threshold only. Restrict the
 * aperture to the point the leaf can actually reach. Project footprints
 * intersecting the approach onto the opening. Never promise a room route. */
export function aperture(s: Sweep, items: SweepBox[], item: SweepBox, tolerance: number) {
  const door = s.door
  if (
    !Number.isFinite(door.height) ||
    door.height < 0.1 ||
    door.height > 6 ||
    !Number.isFinite(door.width) ||
    door.width < 0.1 ||
    door.width > 6
  )
    return null
  if (s.discrepancy || s.shared.length || item.open) return null
  const a = door.side === 'slide' ? 90 : Math.min(door.travel, s.contacts[0]?.angle ?? 180, 90)
  const start = door.width * Math.cos(a * radians)
  const axis = atAngle(s, 0)
  const blocked: Point[] = []
  for (const other of items) {
    if (item.id === other.id) continue
    const { left, right, top, bottom } = footprint(other)
    const center: Point = [(right + left) / 2, (top + bottom) / 2]
    const dx = (right - left) / 2,
      dz = (bottom - top) / 2
    const v = delta(center, s.pivot)
    const along = dot(axis, v),
      away = cross(axis, v)
    const width = Math.abs(axis[0]) * dx + Math.abs(axis[1]) * dz
    const reach = Math.abs(axis[0]) * dz + Math.abs(axis[1]) * dx
    if (Math.abs(away) > reach + item.depth / 2 + tolerance) continue
    const lo = Math.max(start, along - width),
      hi = Math.min(door.width, along + width)
    if (hi > lo) blocked.push([lo, hi])
  }
  let cursor = start,
    gap = 0
  for (const [lo, hi] of blocked.sort((u, v) => u[0] - v[0])) {
    gap = Math.max(gap, lo - cursor)
    cursor = Math.max(cursor, hi)
  }
  gap = Math.max(gap, door.width - cursor)
  const margin = Math.min(gap - item.width, door.height - item.height)
  return {
    gap,
    margin,
    result: margin < -tolerance ? 'blocked' : margin <= tolerance + eps ? 'uncertain' : 'within',
  }
}
