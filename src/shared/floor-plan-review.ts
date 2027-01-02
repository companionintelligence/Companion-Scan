/** Non-destructive plan corrections. The browser previews and the exporter replays the same commands. */
import type {
  FloorPlanEstimatedOpening,
  FloorPlanFile,
  FloorPlanOpening,
  FloorPlanWall,
} from '../world/manifests.ts'

type Point = [number, number]
type Opening = FloorPlanOpening | FloorPlanEstimatedOpening
export type ReviewPlan = Omit<FloorPlanFile, 'openings'> & { openings?: Opening[]; reviewed?: boolean }
export type PlanEdit =
  | { kind: 'height'; wall: number; height: number }
  | { kind: 'corner'; room: number; vertex: number; x: number; y: number }
  | { kind: 'opening'; index: number; wall: number; offset: number; width?: number }
  | { kind: 'insert'; feature: 'door' | 'window'; wall: number; offset: number; width: number }
  | { kind: 'remove'; index: number }
  | { kind: 'wall'; wall: number; shift: number; length: number }
export const MAX_PLAN_EDITS = 128
// Align endpoint and contact tolerances with the IFC void cuts in floor_plan_ifc.py.
const JAMB_EPS_M = 1e-6
const round = (n: number) => Math.round(n * 1000) / 1000
const near = ([x, y]: Point, [u, v]: Point, limit: number) => Math.hypot(x - u, y - v) <= limit
const length = (wall: FloorPlanWall) => Math.hypot(wall.x2 - wall.x1, wall.y2 - wall.y1)
export const hostWall = (o: Opening) => ('wall' in o ? o.wall : o.wallIndex)
const width = (o: Opening) => ('width' in o ? o.width : o.widthM)

export function checkReviewPlan(plan: ReviewPlan): void {
  if (plan?.schemaVersion !== 1 || plan.units !== 'm' || plan.frame !== 'scan' || plan.upAxis !== 'y') {
    throw Error('This tool needs a metric scan-frame plan.')
  }
  if (plan.possibleMultipleLevels) throw Error('Separate the levels and regenerate the plan first.')
  if (!plan.rooms?.length || !plan.walls?.length)
    throw Error('Scan the missing walls to close the room first.')
  const valid = (v: number) => Number.isFinite(v) && Math.abs(v) < 10000
  if (
    plan.rooms.length > 128 ||
    plan.walls.length > 512 ||
    (plan.openings?.length ?? 0) > 512 ||
    (plan.section &&
      (!Number.isFinite(plan.section.height) ||
        !Number.isFinite(plan.section.thickness) ||
        plan.section.points.length > 4096 ||
        plan.section.points.some(([x, y]) => !valid(x) || !valid(y)))) ||
    plan.rooms.reduce((sum, room) => sum + room.polygon.length, 0) > 1024 ||
    plan.rooms.some(
      (room) =>
        room.polygon.length < 3 ||
        room.polygon.length > 256 ||
        room.polygon.some(([x, y]) => !valid(x) || !valid(y)),
    ) ||
    plan.walls.some((w) => ![w.x1, w.y1, w.x2, w.y2].every(valid) || length(w) < 0.01) ||
    plan.openings?.some((o) => ![o.x1, o.y1, o.x2, o.y2, width(o)].every(valid) || width(o) < 0.01)
  ) {
    throw Error('The plan contains invalid or oversized geometry.')
  }
}

function signedArea(poly: Point[]) {
  let twice = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    twice += a[0] * b[1] - b[0] * a[1]
  }
  return twice / 2
}

function perimeter(poly: Point[]) {
  const side = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  let total = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    if (near(a, b, 0.03)) throw Error('Keep at least 3 cm between corners.')
    total += Math.hypot(b[0] - a[0], b[1] - a[1])
    for (let j = i + 2; j < poly.length; j++) {
      const c = poly[j],
        d = poly[(j + 1) % poly.length]
      if (
        d === a ||
        [0, 1].some(
          (k) => Math.max(a[k], b[k]) < Math.min(c[k], d[k]) || Math.max(c[k], d[k]) < Math.min(a[k], b[k]),
        )
      )
        continue
      if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0)
        throw Error('The outline would cross itself.')
    }
  }
  return total
}

/** Distance along the host wall from its first end, independent of the opening's direction. */
export function hostOffset(w: FloorPlanWall, o: Opening) {
  const x = (o.x1 + o.x2) / 2 - w.x1,
    y = (o.y1 + o.y2) / 2 - w.y1
  return ((w.x2 - w.x1) * x + (w.y2 - w.y1) * y) / length(w) - width(o) / 2
}

function attach(plan: ReviewPlan, index: number, wall: number, offset: number, checkOverlap = true) {
  const w = plan.walls[wall],
    o = plan.openings?.[index]
  if (!Number.isInteger(index) || !Number.isInteger(wall) || !o || !w || !Number.isFinite(offset))
    throw Error('Choose an opening and wall.')
  const len = length(w),
    end = offset + width(o)
  if (offset < 0 || end > len + JAMB_EPS_M) throw Error('The opening would extend past the wall.')
  if (
    'topZ' in o &&
    (o.bottomZ < (w.bottomZ ?? plan.floorZ ?? -Infinity) || o.topZ > (w.topZ ?? plan.ceilingZ ?? Infinity))
  ) {
    throw Error('The opening is outside the height of this wall.')
  }
  if (checkOverlap)
    for (const other of plan.openings ?? []) {
      if (o === other || hostWall(other) !== wall) continue
      if ('topZ' in o && 'topZ' in other && (o.topZ <= other.bottomZ || o.bottomZ >= other.topZ)) continue
      const start = hostOffset(w, other)
      if (end > start + JAMB_EPS_M && offset < start + width(other) - JAMB_EPS_M)
        throw Error('This overlaps another opening.')
    }
  if ('wall' in o) {
    o.wall = wall
    o.offset = offset
  } else o.wallIndex = wall
  const dx = (w.x2 - w.x1) / len,
    dy = (w.y2 - w.y1) / len
  o.x1 = w.x1 + offset * dx
  o.y1 = w.y1 + offset * dy
  o.x2 = w.x1 + end * dx
  o.y2 = w.y1 + end * dy
}

function apply(plan: ReviewPlan, edit: PlanEdit) {
  if (edit.kind === 'height') {
    const w = plan.walls[edit.wall]
    const bottom = w?.bottomZ ?? plan.floorZ
    if (
      !Number.isInteger(edit.wall) ||
      !w ||
      bottom == null ||
      !Number.isFinite(bottom) ||
      !Number.isFinite(edit.height) ||
      edit.height < 0.1 ||
      edit.height > 100
    ) {
      throw Error('Choose a measured wall and a height from 0.1 to 100 m.')
    }
    const top = bottom + round(edit.height)
    if (plan.openings?.some((o) => hostWall(o) === edit.wall && 'topZ' in o && o.topZ > top)) {
      throw Error('The wall must reach the top of every door and window.')
    }
    w.topZ = top
    return
  }
  if (edit.kind === 'remove') {
    if (!Number.isInteger(edit.index) || edit.index < 0 || !plan.openings?.[edit.index])
      throw Error('Select an opening to remove.')
    plan.openings.splice(edit.index, 1)
    return
  }
  if (edit.kind === 'insert' || edit.kind === 'opening') {
    const size = edit.width
    if (size !== undefined && (!Number.isFinite(size) || size < 0.03 || size > 100))
      throw Error('Set a width between 3 cm and 100 m.')
    if (edit.kind === 'insert') {
      if (size === undefined || !['door', 'window'].includes(edit.feature))
        throw Error('Choose a door or window and a width.')
      // A user-drawn opening has no captured height or photographic support.
      // Keep it out of measured IFC voids rather than making up a plane ID.
      const openings = (plan.openings ??= [])
      openings.push({
        kind: edit.feature,
        wall: edit.wall,
        width: size,
        offset: edit.offset,
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 0,
        estimate: true,
        confidence: 0,
        supportingFrames: [],
      })
      return attach(plan, openings.length - 1, edit.wall, edit.offset)
    }
    const target = plan.openings?.[edit.index]
    if (target && size !== undefined) {
      if ('width' in target) target.width = size
      else target.widthM = size
    }
    return attach(plan, edit.index, edit.wall, edit.offset)
  }
  const changes: { from: Point; to: Point }[] = []
  if (edit.kind === 'wall') {
    const w = plan.walls[edit.wall]
    if (
      !Number.isInteger(edit.wall) ||
      !w ||
      !Number.isFinite(edit.shift) ||
      !Number.isFinite(edit.length) ||
      edit.length < 0.03
    )
      throw Error('Choose a wall and a valid length.')
    const dx = (w.x2 - w.x1) / length(w),
      dy = (w.y2 - w.y1) / length(w)
    for (const end of [false, true]) {
      const point: Point = end ? [w.x2, w.y2] : [w.x1, w.y1]
      const radius = Math.min(0.15, length(w) * 0.45)
      const from = plan.rooms
        .flatMap((r) => r.polygon)
        .filter((q) => near(q, point, radius))
        .sort(
          (a, b) =>
            Math.hypot(a[0] - point[0], a[1] - point[1]) - Math.hypot(b[0] - point[0], b[1] - point[1]),
        )[0]
      if (!from) throw Error('This wall ends between corners. Correct the nearby corners first.')
      const along = end ? edit.length : 0
      const to: Point = [
        round(w.x1 - dy * edit.shift + dx * along),
        round(w.y1 + dx * edit.shift + dy * along),
      ]
      if (!near(from, to, 5)) throw Error('Move a wall end by at most 5 m.')
      changes.push({ from, to })
    }
  } else {
    if (edit.kind !== 'corner' || !Number.isInteger(edit.room) || !Number.isInteger(edit.vertex))
      throw Error('Choose a corner.')
    const from = plan.rooms[edit.room]?.polygon[edit.vertex]
    if (!from || !Number.isFinite(edit.x) || !Number.isFinite(edit.y) || !near(from, [edit.x, edit.y], 5))
      throw Error('Move a corner by at most 5 m.')
    changes.push({ from, to: [round(edit.x), round(edit.y)] })
  }
  const moved = (p: Point, radius: number) => changes.find((c) => near(p, c.from, radius))?.to
  // The maps below replace the arrays. Keep the old points to check partial shared boundaries.
  const before = plan.rooms.map((room) => room.polygon)
  let total = 0,
    area = 0
  for (const room of plan.rooms) {
    const old = signedArea(room.polygon)
    room.polygon = room.polygon.map((p) => moved(p, 0.02) ?? p)
    const next = signedArea(room.polygon)
    if (old * next <= 0 || Math.abs(next) < 0.1) throw Error('The room would collapse or turn inside out.')
    total += perimeter(room.polygon)
    area += Math.abs(next)
    room.areaM2 = round(Math.abs(next))
  }
  if (plan.rooms.length > 1) for (const { to } of changes) checkSeams(plan, to, before)
  plan.areaM2 = round(area)
  plan.perimeterM = round(total)
  // Short gaps between a fitted segment and its corner are normal. Bring all matching ends together.
  for (const [i, w] of plan.walls.entries()) {
    const radius = Math.min(0.15, length(w) * 0.45)
    const start = moved([w.x1, w.y1], radius),
      stop = moved([w.x2, w.y2], radius)
    if (!start && !stop) continue
    const old = { ...w }
    if (start) [w.x1, w.y1] = start
    if (stop) [w.x2, w.y2] = stop
    if (length(w) < 0.03) throw Error('The wall would collapse.')
    w.lengthM = round(length(w))
    // Move every opening first. Projecting old coordinates onto the new wall
    // while checking its first door can otherwise create a false overlap.
    const hosted = (plan.openings ?? []).flatMap((o, n) =>
      hostWall(o) === i ? [{ n, offset: Math.max(0, hostOffset(old, o)) }] : [],
    )
    for (const { n, offset } of hosted) attach(plan, n, i, offset, false)
    for (const { n, offset } of hosted) attach(plan, n, i, offset)
  }
}

/** Discard the draft to undo. No object held by the source plan changes. */
export function reviewPlan(source: ReviewPlan, edits: PlanEdit[]): ReviewPlan {
  checkReviewPlan(source)
  if (!Array.isArray(edits) || edits.length > MAX_PLAN_EDITS)
    throw Error('Export this draft before adding more edits.')
  const plan = structuredClone(source)
  // A corner edit can shorten the shared part of a wall even if the full wall still fits the door.
  // Rehosting a door is a separate, explicit edit. Use the new pair for subsequent moves.
  const pairs =
    plan.rooms.length > 1 && edits.length ? (plan.openings ?? []).map((_, i) => sharedDoor(plan, i)) : []
  for (const edit of edits) {
    apply(plan, edit)
    if (edit.kind === 'remove') pairs.splice(edit.index, 1)
    if (edit.kind === 'insert' && plan.rooms.length > 1) pairs.push(sharedDoor(plan, pairs.length))
    for (const [i, pair] of pairs.entries()) {
      if (edit.kind === 'opening' && i !== edit.index) continue
      const next = sharedDoor(plan, i)
      if ((edit.kind === 'corner' || edit.kind === 'wall') && pair.some((room, j) => next[j] !== room)) {
        throw Error('This would disconnect a shared door. Move the door first.')
      }
      pairs[i] = next
    }
  }
  if (edits.length) plan.reviewed = true
  checkReviewPlan(plan)
  return plan
}

/** Fraction of wall length corroborated by the optional section. A doorway may legitimately be blank. */
export function sectionSupport(plan: ReviewPlan): number[] {
  const points = plan.section?.points
  if (!points?.length) return []
  return plan.walls.map((w) => {
    const len = length(w),
      dx = (w.x2 - w.x1) / len,
      dy = (w.y2 - w.y1) / len
    const bins = new Uint8Array(Math.min(2048, Math.max(3, Math.ceil(len / 0.2))))
    for (const p of points) {
      const x = p[0] - w.x1,
        y = p[1] - w.y1
      const t = (x * dx + y * dy) / len
      if (t >= 0 && t < 1 && Math.abs(x * dy - y * dx) <= 0.15) bins[Math.floor(t * bins.length)] = 1
    }
    return bins.reduce((sum, value) => sum + value, 0) / bins.length
  })
}

/** Room indices in this revision only. Floor adjacency never implies permission to walk through a door. */
export function cornerRooms(plan: ReviewPlan, p: Point): number[] {
  return plan.rooms.flatMap(({ polygon }, i) => (polygon.some((q) => near(q, p, 0.02)) ? [i] : []))
}

const cross = ([x, y]: Point, [u, v]: Point, [a, b]: Point) => (u - x) * (b - y) - (v - y) * (a - x)
function onEdge(a: Point, b: Point, p: Point, tol: number) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    len = Math.hypot(dx, dy)
  if (len < 0.01 || Math.abs(cross(a, b, p)) > tol * len) return false
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len
  return t >= -tol && t <= len + tol
}

/** A measured, hosted door shared by two opposite room boundaries. No windows or guessed gaps. */
export function sharedDoor(plan: ReviewPlan, index: number): number[] {
  const o = plan.openings?.[index]
  if (
    !o ||
    !('topZ' in o) ||
    o.kind !== 'door' ||
    o.wallIndex === undefined ||
    !Number.isFinite(o.bottomZ) ||
    !Number.isFinite(o.topZ) ||
    o.topZ <= o.bottomZ
  )
    return []
  const a: Point = [o.x1, o.y1],
    b: Point = [o.x2, o.y2]
  const w = plan.walls[o.wallIndex]
  if (
    !w ||
    Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) - o.widthM) > 0.02 ||
    ![a, b].every((p) => onEdge([w.x1, w.y1], [w.x2, w.y2], p, 0.02))
  )
    return []
  const matches: { room: number; side: number }[] = []
  for (const [room, { polygon }] of plan.rooms.entries()) {
    for (const [i, p] of polygon.entries()) {
      const q = polygon[(i + 1) % polygon.length]
      if (!onEdge(p, q, a, 0.02) || !onEdge(p, q, b, 0.02)) continue
      const dot = (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1])
      matches.push({ room, side: Math.sign(dot * signedArea(polygon)) })
    }
  }
  return matches.length === 2 && matches[0].room !== matches[1].room && matches[0].side * matches[1].side < 0
    ? matches.map((m) => m.room)
    : []
}

function inside(poly: Point[], p: Point) {
  let interior = false
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    if (onEdge(a, b, p, 1e-7)) return false
    if (a[1] > p[1] !== b[1] > p[1] && cross(a, b, p) / (b[1] - a[1]) > 0) interior = !interior
  }
  return interior
}

// At a T-junction a corner touches the middle of another room's wall. There is no matching
// endpoint to move with it. Keep the junction on the same segment, even without a hosted door.
function junction(a: Point, b: Point, p: Point) {
  return onEdge(a, b, p, 0.02) && !near(a, p, 0.02) && !near(b, p, 0.02)
}

// Validate the two edited edges against every other room, including concave rooms.
// Shared edges are legal if the interiors lie on opposite sides of the common edge.
function checkSeams(plan: ReviewPlan, moved: Point, before: Point[][]) {
  const failure = () => {
    throw Error('This change would overlap rooms. Check the shared wall.')
  }
  for (const [room, { polygon }] of plan.rooms.entries()) {
    const old = before[room]
    const idx = polygon.indexOf(moved)
    if (idx < 0) continue
    const orientation = Math.sign(signedArea(polygon))
    for (const [adjacent, { polygon: other }] of plan.rooms.entries()) {
      if (other === polygon) continue
      const prior = before[adjacent]
      if (inside(other, moved)) failure()
      if (other.some((p) => inside(polygon, p))) failure()
      const dir = Math.sign(signedArea(other))
      for (const i of [(idx + polygon.length - 1) % polygon.length, idx]) {
        const a = polygon[i],
          b = polygon[(i + 1) % polygon.length]
        if (inside(other, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) failure()
        for (let j = 0; j < other.length; j++) {
          const c = other[j],
            d = other[(j + 1) % other.length]
          // Either the long edge moved, or the short room's corner did.
          if (
            (junction(old[i], old[(i + 1) % old.length], prior[j]) && !junction(a, b, c)) ||
            (i === idx &&
              junction(prior[j], prior[(j + 1) % prior.length], old[idx]) &&
              !junction(c, d, moved))
          ) {
            throw Error('Keep the junction on the adjoining wall. Slide the corner along that wall.')
          }
          if (cross(a, b, c) * cross(a, b, d) < -1e-12 && cross(c, d, a) * cross(c, d, b) < -1e-12) failure()
          if (Math.abs(cross(a, b, c)) > 1e-8 || Math.abs(cross(a, b, d)) > 1e-8) continue
          const axis = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1
          const common =
            Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis])) -
            Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]))
          if (common > 1e-7 && orientation * dir * (b[axis] - a[axis]) * (d[axis] - c[axis]) > 0) failure()
        }
      }
    }
  }
}
