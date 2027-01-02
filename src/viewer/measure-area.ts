/**
 * Area, perimeter and angles of an outline picked in the World Scan Editor, and what its numbers are in.
 *
 * Pure: no DOM, no Three.js, so `tests/unit/node/measure_area.test.ts` drives every case. The picking and the page are
 * in `./measure-area-tool.ts`; the two-click distance tool is `./measure.ts`.
 *
 * ## The geometry
 *
 * The points are taken in the order they were picked, and the last is joined back to the first.
 *
 *  - **Plane.** The total-least-squares plane of the points: through their centroid, normal to the direction in which
 *    they vary least. Points on a line have no such plane.
 *  - **Area** is the shoelace area of the points projected onto that plane. It is the area of the outline as seen
 *    square on, not of whatever surface is stretched between the points.
 *  - **Perimeter** is the sum of the straight 3D distances between neighbouring points, not of their projections.
 *  - **Angles** are the interior angles of the projected outline, so a reflex corner reads over 180 degrees.
 *  - **Out of plane** is how far the picked points are from the plane. It is reported with every outline of four or
 *    more points; three points always lie in a plane.
 *  - An outline that crosses or touches itself has no area and no interior angles here. The shoelace sum of a bow tie
 *    is the difference of its two halves, which is not the area of anything, so no number is given and the crossing
 *    edges are named.
 *
 * ## The units
 *
 * "m" is written only when every picked point is on a scan whose AR session recorded a metre unit (`ScanManifest`'s
 * `scaleKind`, or the kind of its `scaleMode`), at the size that scan was captured, and on no object that has been
 * moved or resized in the editor since. A point on a scan that records no unit, or on geometry of no stored scan, is
 * likely metres and not shown to be: it reads "≈ m · unit not confirmed", in the distance tool (`distanceLabel`,
 * ./measure.ts) and for an area alike. Anything else reads "units", with the reason.
 */
import { asScaleKind, asScaleMode, scaleKindOfMode } from '../world/scale-mode.ts'
import type { ScanManifest } from '../world/types.ts'

export interface Point3 {
  x: number
  y: number
  z: number
}

export interface PlaneFit {
  centroid: Point3
  /** Unit normal. Points up where the plane has an up side. */
  normal: Point3
  /** Unit vectors in the plane, with `u` x `v` = `normal`. */
  u: Point3
  v: Point3
  /** Signed distance of each point from the plane, along the normal, in the order the points were given. */
  offsets: number[]
  rmsDeviation: number
  maxDeviation: number
}

export interface PolygonMeasurement {
  pointCount: number
  /** Straight 3D length of each edge; edge i runs from point i to point i + 1, and the last back to point 0. */
  edgeLengths: number[]
  perimeter: number
  /** Null for fewer than three points and for points on a line. */
  plane: PlaneFit | null
  /** The points in plane coordinates, empty when there is no plane. */
  projected: Array<[number, number]>
  /** Null when the outline has none: too few points, on a line, a repeated point, or crossing itself. */
  area: number | null
  /** Interior angle at each point in degrees, or null on the same terms as the area. */
  anglesDeg: number[] | null
  /** Pairs of edge indices that cross, touch or run back over each other. */
  crossings: Array<[number, number]>
  /** Indices of points that sit on the point before them. */
  repeated: number[]
  /** All points on one line (or one spot). */
  collinear: boolean
  /** The longest distance between any two of the points. */
  span: number
  /** The out-of-plane distance is more than `NON_PLANAR_FRACTION` of the span. */
  nonPlanar: boolean
}

/**
 * An outline is called non-planar when a point is farther from the fitted plane than this share of the outline's span.
 * A share, so it means the same in metres and in unknown units. Adopted, not measured: on a 5 m room it is 10 cm.
 */
export const NON_PLANAR_FRACTION = 0.02

/** Lengths below this share of the span are rounding, not geometry. */
const RELATIVE_EPSILON = 1e-6

const sub = (a: Point3, b: Point3): Point3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const dot = (a: Point3, b: Point3): number => a.x * b.x + a.y * b.y + a.z * b.z
const cross = (a: Point3, b: Point3): Point3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
})
const length = (a: Point3): number => Math.hypot(a.x, a.y, a.z)

export function distance(a: Point3, b: Point3): number {
  return length(sub(a, b))
}

/** The length of the open path through the points, in the order given. */
export function pathLength(points: readonly Point3[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1]!, points[i]!)
  return total
}

function spanOf(points: readonly Point3[]): number {
  let span = 0
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) span = Math.max(span, distance(points[i]!, points[j]!))
  }
  return span
}

function centroidOf(points: readonly Point3[]): Point3 {
  const sum = { x: 0, y: 0, z: 0 }
  for (const p of points) {
    sum.x += p.x
    sum.y += p.y
    sum.z += p.z
  }
  const n = points.length || 1
  return { x: sum.x / n, y: sum.y / n, z: sum.z / n }
}

/** Eigenvalues and eigenvectors of a symmetric 3x3 matrix, by cyclic Jacobi rotations, largest eigenvalue first. */
function eigenSymmetric3(matrix: number[][]): Array<{ value: number; vector: Point3 }> {
  const a = matrix.map((row) => [...row])
  const q = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!)
    if (off === 0) break
    for (const [p, r] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apr = a[p]![r]!
      if (apr === 0) continue
      const theta = (a[r]![r]! - a[p]![p]!) / (2 * apr)
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1)
      const s = t * c
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!
        const akr = a[k]![r]!
        a[k]![p] = c * akp - s * akr
        a[k]![r] = s * akp + c * akr
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!
        const ark = a[r]![k]!
        a[p]![k] = c * apk - s * ark
        a[r]![k] = s * apk + c * ark
      }
      for (let k = 0; k < 3; k++) {
        const qkp = q[k]![p]!
        const qkr = q[k]![r]!
        q[k]![p] = c * qkp - s * qkr
        q[k]![r] = s * qkp + c * qkr
      }
    }
  }
  return [0, 1, 2]
    .map((i) => ({ value: a[i]![i]!, vector: { x: q[0]![i]!, y: q[1]![i]!, z: q[2]![i]! } }))
    .sort((left, right) => right.value - left.value)
}

/** The best-fit plane of three or more points, or null when they have none (too few, or all on one line). */
export function fitPlane(points: readonly Point3[]): PlaneFit | null {
  if (points.length < 3) return null
  const span = spanOf(points)
  if (!(span > 0)) return null
  const centroid = centroidOf(points)
  const centred = points.map((p) => sub(p, centroid))
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (const p of centred) {
    const c = [p.x, p.y, p.z]
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) covariance[i]![j]! += c[i]! * c[j]!
    }
  }
  const [major, , minor] = eigenSymmetric3(covariance) as [
    { value: number; vector: Point3 },
    { value: number; vector: Point3 },
    { value: number; vector: Point3 },
  ]
  const u = major.vector
  // On a line: no point is off the main direction, so every plane through that line fits equally well.
  const offLine = Math.max(...centred.map((p) => length(cross(p, u))))
  if (offLine <= span * RELATIVE_EPSILON) return null

  let normal = minor.vector
  // An eigenvector's sign is arbitrary. Fix it, so that the same outline always reads the same way round: up, else
  // +Z, else +X.
  const lead = Math.abs(normal.y) > 1e-9 ? normal.y : Math.abs(normal.z) > 1e-9 ? normal.z : normal.x
  if (lead < 0) normal = { x: -normal.x, y: -normal.y, z: -normal.z }
  const v = cross(normal, u)
  const offsets = centred.map((p) => dot(p, normal))
  return {
    centroid,
    normal,
    u,
    v,
    offsets,
    rmsDeviation: Math.sqrt(offsets.reduce((sum, d) => sum + d * d, 0) / offsets.length),
    maxDeviation: Math.max(...offsets.map(Math.abs)),
  }
}

type Point2 = readonly [number, number]

/** The shoelace area, positive for a counter-clockwise outline. */
export function signedArea2(points: ReadonlyArray<Point2>): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]!
    const [x2, y2] = points[(i + 1) % points.length]!
    sum += x1 * y2 - x2 * y1
  }
  return sum / 2
}

/** Signed distance of `p` from the line through `a` and `b` (0 for a degenerate line). */
function sideOf(a: Point2, b: Point2, p: Point2): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = Math.hypot(dx, dy)
  return len > 0 ? (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len : 0
}

/** Whether `p`, already known to be on the line through `a` and `b`, lies between them. */
function between(a: Point2, b: Point2, p: Point2, eps: number): boolean {
  return p[0] >= Math.min(a[0], b[0]) - eps && p[0] <= Math.max(a[0], b[0]) + eps
    && p[1] >= Math.min(a[1], b[1]) - eps && p[1] <= Math.max(a[1], b[1]) + eps
}

/** Whether the closed segments `ab` and `cd` share any point: a crossing, a touch or an overlap. */
export function segmentsMeet(a: Point2, b: Point2, c: Point2, d: Point2, eps: number): boolean {
  const abC = sideOf(a, b, c)
  const abD = sideOf(a, b, d)
  const cdA = sideOf(c, d, a)
  const cdB = sideOf(c, d, b)
  const opposite = (x: number, y: number): boolean => (x > eps && y < -eps) || (x < -eps && y > eps)
  if (opposite(abC, abD) && opposite(cdA, cdB)) return true
  if (Math.abs(abC) <= eps && between(a, b, c, eps)) return true
  if (Math.abs(abD) <= eps && between(a, b, d, eps)) return true
  if (Math.abs(cdA) <= eps && between(c, d, a, eps)) return true
  return Math.abs(cdB) <= eps && between(c, d, b, eps)
}

/**
 * The pairs of edges that make a closed 2D outline not simple. Edges that are not neighbours must not meet at all;
 * neighbours share their corner and must not run back over each other.
 */
export function selfIntersections(points: ReadonlyArray<Point2>, eps: number): Array<[number, number]> {
  const n = points.length
  const found: Array<[number, number]> = []
  if (n < 3) return found
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = points[i]!
      const b = points[(i + 1) % n]!
      const c = points[j]!
      const d = points[(j + 1) % n]!
      const follows = j === i + 1
      const wraps = i === 0 && j === n - 1
      if (follows || wraps) {
        // The shared corner, and the far end of each of the two edges.
        const corner = follows ? b : a
        const first = follows ? a : b
        const second = follows ? d : c
        const back = (first[0] - corner[0]) * (second[0] - corner[0]) + (first[1] - corner[1]) * (second[1] - corner[1])
        if (Math.abs(sideOf(corner, first, second)) <= eps && back > 0) found.push([i, j])
        continue
      }
      if (segmentsMeet(a, b, c, d, eps)) found.push([i, j])
    }
  }
  return found
}

/** Interior angle at each corner of a simple 2D outline, in degrees, whichever way round it was picked. */
function interiorAngles(points: ReadonlyArray<Point2>): number[] {
  const winding = Math.sign(signedArea2(points))
  const n = points.length
  return points.map((corner, i) => {
    const prev = points[(i + n - 1) % n]!
    const next = points[(i + 1) % n]!
    const inX = corner[0] - prev[0]
    const inY = corner[1] - prev[1]
    const outX = next[0] - corner[0]
    const outY = next[1] - corner[1]
    const turn = Math.atan2(inX * outY - inY * outX, inX * outX + inY * outY)
    return 180 - (winding * turn * 180) / Math.PI
  })
}

/** Measure the closed outline through the points, in the order given. */
export function measurePolygon(points: readonly Point3[]): PolygonMeasurement {
  const n = points.length
  const edgeLengths = n < 2 ? [] : points.map((p, i) => distance(p, points[(i + 1) % n]!))
  const span = spanOf(points)
  const repeated: number[] = []
  if (n > 1) {
    edgeLengths.forEach((len, i) => {
      if (len <= span * RELATIVE_EPSILON) repeated.push((i + 1) % n)
    })
  }
  const plane = fitPlane(points)
  const projected: Array<[number, number]> = plane
    ? points.map((p) => {
      const d = sub(p, plane.centroid)
      return [dot(d, plane.u), dot(d, plane.v)]
    })
    : []
  const collinear = n >= 3 && !plane
  const crossings = plane && repeated.length === 0 ? selfIntersections(projected, span * RELATIVE_EPSILON) : []
  const simple = plane !== null && repeated.length === 0 && crossings.length === 0
  return {
    pointCount: n,
    edgeLengths,
    perimeter: edgeLengths.reduce((sum, len) => sum + len, 0),
    plane,
    projected,
    area: simple ? Math.abs(signedArea2(projected)) : null,
    anglesDeg: simple ? interiorAngles(projected) : null,
    crossings,
    repeated,
    collinear,
    span,
    nonPlanar: plane !== null && n > 3 && plane.maxDeviation > span * NON_PLANAR_FRACTION,
  }
}

// ─── Units ───────────────────────────────────────────────────────────────────

/**
 * What one scene unit is worth where a point was picked.
 *
 * - `'metric'` / `'estimated-metric'` / `'arbitrary'`: the scan's recorded `ScaleKind`.
 * - `'unrecorded'`: a scan that records no unit.
 * - `'reconstruction'`: LingBot-Map points, whose scale is never recovered.
 * - `'resized'`: a scan whose root carries a scale (from the editor or a similarity fit), so it is not at the size it
 *   was captured.
 * - `'edited'`: an object inside a scan with its own editor transform, saved or not. Its captured transform is not
 *   kept, so a move cannot be told from a resize.
 * - `'no-scan'`: geometry that belongs to no stored scan, such as the live feed.
 */
export type PointScale =
  | 'metric'
  | 'estimated-metric'
  | 'arbitrary'
  | 'unrecorded'
  | 'reconstruction'
  | 'resized'
  | 'edited'
  | 'no-scan'

/** What is known about the geometry one point was picked on. */
export interface PointSource {
  scale: PointScale
  /** The scan the geometry belongs to, or null. */
  scanId: string | null
  /** The point is on a model drawn in place of what was scanned (a detected object, a solid home), not on the captured surface. */
  standIn: boolean
  /** The point is a dot of a point cloud, not on a mesh. */
  onDots?: true
}

/** How far a scan root's scale may be from 1 and still count as the captured size. */
export const ROOT_SCALE_TOLERANCE = 1e-3

export function classifyPointScale(hit: {
  /** The geometry is a LingBot-Map point cloud. */
  reconstruction: boolean
  scan: Pick<ScanManifest, 'scaleKind' | 'scaleMode'> | undefined
  /** The scan root's world scale, or null when the geometry is under no scan root. */
  rootScale: Point3 | null
  /** The geometry, or an object above it inside the scan, was moved or resized in the editor. */
  edited?: boolean
}): PointScale {
  if (hit.reconstruction) return 'reconstruction'
  if (!hit.scan || !hit.rootScale) return 'no-scan'
  const { x, y, z } = hit.rootScale
  if ([x, y, z].some((s) => Math.abs(Math.abs(s) - 1) > ROOT_SCALE_TOLERANCE)) return 'resized'
  if (hit.edited) return 'edited'
  const mode = asScaleMode(hit.scan.scaleMode)
  return asScaleKind(hit.scan.scaleKind) ?? (mode === undefined ? 'unrecorded' : scaleKindOfMode(mode))
}

/** `m-unconfirmed`: likely metres but not shown to be, as on a scan that records no unit. */
export type MeasureUnit = 'm' | 'm-estimated' | 'm-unconfirmed' | 'units'

/** Scales that are no evidence against metres: a unit nobody recorded may be one. */
export const MAYBE_METRES: ReadonlySet<PointScale> = new Set(['metric', 'estimated-metric', 'unrecorded', 'no-scan'])

/** The unit an outline reads in: the weakest of its points'. */
export function measureUnitFor(sources: readonly PointSource[]): MeasureUnit {
  if (sources.length === 0) return 'units'
  if (sources.every((s) => s.scale === 'metric')) return 'm'
  if (sources.every((s) => s.scale === 'metric' || s.scale === 'estimated-metric')) return 'm-estimated'
  if (sources.every((s) => MAYBE_METRES.has(s.scale))) return 'm-unconfirmed'
  return 'units'
}

const UNIT_REASONS: Record<PointScale, string | null> = {
  metric: null,
  'estimated-metric': 'Approximate metres: the AR runtime estimated the scan\'s scale.',
  arbitrary: 'Not metres: a scan here was captured in the AR runtime\'s own unit.',
  unrecorded: 'Not known to be metres: a scan here does not record its unit.',
  reconstruction: 'Not metres: LingBot-Map points have no recovered scale.',
  resized: 'Not known to be metres: a scan here is not at the size it was captured.',
  edited: 'Not known to be metres: a point is on an object moved or resized in the editor, so it is not as captured.',
  'no-scan': 'Not known to be metres: a point is on geometry that belongs to no stored scan.',
}

/** Why the unit is what it is, and what else a reader of the numbers should know about where the points are. */
export function sourceNotes(sources: readonly PointSource[]): string[] {
  const notes: string[] = []
  for (const scale of new Set(sources.map((s) => s.scale))) {
    const reason = UNIT_REASONS[scale]
    if (reason) notes.push(reason)
  }
  if (new Set(sources.map((s) => s.scanId).filter((id) => id !== null)).size > 1) {
    notes.push('The points are on more than one scan: the result is only as good as the scans\' alignment to each other.')
  }
  if (sources.some((s) => s.standIn)) {
    notes.push('A point is on a model drawn in place of the scan, not on the captured surface.')
  }
  return notes
}

export function formatLength(value: number, unit: MeasureUnit): string {
  if (unit === 'units') return `${value.toFixed(2)} units`
  if (unit === 'm-unconfirmed') return `≈ ${value.toFixed(2)} m · unit not confirmed`
  return `${unit === 'm-estimated' ? '≈ ' : ''}${value.toFixed(2)} m`
}

export function formatArea(value: number, unit: MeasureUnit): string {
  if (unit === 'units') return `${value.toFixed(2)} units²`
  if (unit === 'm-unconfirmed') return `≈ ${value.toFixed(2)} m² · unit not confirmed`
  return `${unit === 'm-estimated' ? '≈ ' : ''}${value.toFixed(2)} m²`
}

export function formatAngle(degrees: number): string {
  return `${degrees.toFixed(1)}°`
}

// ─── What the panel says ─────────────────────────────────────────────────────

export interface AreaView {
  /** The numbers, one line each. */
  rows: string[]
  /** What is wrong with the outline. Shown apart from the numbers. */
  warnings: string[]
  /** Where the unit comes from, and what else to know about the points. */
  notes: string[]
}

const CORNER = (i: number): string => `${i + 1}`
const edgeName = (i: number, n: number): string => `${CORNER(i)}-${CORNER((i + 1) % n)}`

/** The numbers for the points picked so far. `closed` once the person has closed the outline. */
export function areaView(points: readonly Point3[], sources: readonly PointSource[], closed: boolean): AreaView {
  const n = points.length
  const read = measureUnitFor(sources)
  // Every number in the list would say its unit is not confirmed: they read as approximate metres and the notes say why.
  const unit = read === 'm-unconfirmed' ? 'm-estimated' : read
  const notes = sourceNotes(sources)
  if (!closed) return { rows: n < 2 ? [] : [`Path so far: ${formatLength(pathLength(points), unit)}`], warnings: [], notes }

  const m = measurePolygon(points)
  const rows: string[] = []
  const warnings: string[] = []
  if (m.area !== null) rows.push(`Area: ${formatArea(m.area, unit)}`)
  rows.push(`Perimeter: ${formatLength(m.perimeter, unit)}`)
  m.edgeLengths.forEach((len, i) => rows.push(`Edge ${edgeName(i, n)}: ${formatLength(len, unit)}`))
  m.anglesDeg?.forEach((angle, i) => rows.push(`Angle at ${CORNER(i)}: ${formatAngle(angle)}`))
  if (m.plane && n > 3) {
    rows.push(`Out of plane: up to ${formatLength(m.plane.maxDeviation, unit)} (RMS ${formatLength(m.plane.rmsDeviation, unit)})`)
  }

  if (m.repeated.length > 0) {
    warnings.push(`Point ${m.repeated.map(CORNER).join(', ')} repeats the point before it: no area or angles. Undo it.`)
  }
  if (m.collinear) warnings.push('The points are on one line: they enclose no area.')
  if (m.crossings.length > 0) {
    const pairs = m.crossings.map(([i, j]) => `${edgeName(i, n)} and ${edgeName(j, n)}`).join('; ')
    // Out of plane, only the projection is known to cross: the edges may pass over each other in 3D.
    warnings.push(m.nonPlanar
      ? `Projected onto the best-fit plane, the outline crosses or touches itself (edges ${pairs}): no area or angles. The edges need not meet in 3D.`
      : `The outline crosses or touches itself (edges ${pairs}): no area or angles. Pick the corners in order around the shape.`)
  }
  if (m.nonPlanar) {
    const projected = m.area === null ? '' : ' Area and angles are those of the outline projected onto the best-fit plane;'
    const straight = m.area === null ? ' Perimeter' : ' perimeter'
    warnings.push(`The points are not in one plane.${projected}${straight} and edges are the straight 3D distances.`)
  }
  return { rows, warnings, notes }
}

// ─── Floor plan rooms ────────────────────────────────────────────────────────

export interface FloorPlanRoomsView {
  rows: string[]
  note: string
}

const ROOM_METHOD: Record<string, string> = {
  rectilinear: 'rectangle fitted to the walls',
  'convex-hull': 'hull around the wall points',
}

/**
 * The room areas of a scan's floor-plan JSON (scripts/floor_plan_worker.py), in the plan's own `units`: "m²" only for
 * `m` and `m-estimated`, as in the Floor plan section (`floorPlanStatsText`, ./floor-plan-layer.ts). Null for a file
 * that is not a plan.
 */
export function floorPlanRoomsView(plan: unknown): FloorPlanRoomsView | null {
  if (!plan || typeof plan !== 'object') return null
  const { rooms, units } = plan as { rooms?: unknown; units?: unknown }
  if (!Array.isArray(rooms)) return null
  const unit = units === 'm' ? 'm²' : units === 'm-estimated' ? 'm²' : 'units²'
  const approx = units === 'm-estimated' ? '≈ ' : ''
  const rows: string[] = []
  rooms.forEach((room: unknown, i) => {
    const { areaM2, method } = (room ?? {}) as { areaM2?: unknown; method?: unknown }
    if (typeof areaM2 !== 'number' || !Number.isFinite(areaM2)) return
    const how = typeof method === 'string' && Object.hasOwn(ROOM_METHOD, method) ? ` (${ROOM_METHOD[method]})` : ''
    rows.push(`Room ${i + 1}: ${approx}${areaM2.toFixed(1)} ${unit}${how}`)
  })
  const basis = units === 'm'
    ? 'In metres.'
    : units === 'm-estimated'
    ? 'In approximate metres.'
    : units === 'session'
    ? 'In AR session units, not known to be metres.'
    : 'In point-cloud units, not known to be metres.'
  return {
    rows,
    note: `${rows.length === 0 ? 'The plan has no closed room. ' : ''}From the floor-plan job, read only; derived, not surveyed. ${basis}`,
  }
}
