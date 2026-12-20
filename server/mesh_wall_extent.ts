/** Optional second fit for Quest Space Setup rectangles with extra padding.
 * This proposes the footprint only. The caller must still check the complete
 * mesh against it and independently verify horizontal returns at both levels.
 */
import { distance, edges, inside, validOutline, type Point, type Segment } from './agent_mcp/spatial_geometry.ts'
import type { QuestRoomMesh } from './quest_room.ts'

interface Wall { a: Point; b: Point; top: number; bottom: number }
const tolerance = .08

/** Fraction along line ab from a to the intersection. Near-parallel walls
 * are ambiguous even when their endpoints happen to touch. */
function crossing(a: Point, b: Point, c: Point, d: Point) {
  const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1]
  const det = x * v - y * u
  if (Math.abs(det) <= .1 * distance(a, b) * distance(c, d)) return null
  return ((c[0] - a[0]) * v - (c[1] - a[1]) * u) / det
}

/** Pair each endpoint to exactly one partner. Trimming overhang is allowed
 * only at a measured crossing. Never extend past the standard gap limit. */
function loop(segments: Segment[]): Point[] | null {
  const ends = segments.flat()
  const partner: number[] = []
  const corners: Point[] = []
  for (const [i, a] of ends.entries()) {
    const b = ends[i ^ 1]!
    for (const [j, c] of ends.entries()) {
      if ((i >> 1) === (j >> 1) || distance(a, c) > 4 * tolerance) continue
      const d = ends[j ^ 1]!
      const t = crossing(a, b, c, d), u = crossing(c, d, a, b)
      if (t === null || u === null) continue
      const x = t * distance(a, b), y = u * distance(c, d)
      // Bound extension and total unobserved gap. Clip at most 16 cm
      // per side, and never cut halfway through a short return.
      if (t >= .5 || u >= .5 || Math.max(x, y) > 2 * tolerance ||
          Math.min(x, 0) + Math.min(y, 0) < -tolerance) continue
      if (partner[i] !== undefined) return null
      partner[i] = j
      corners[i] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }
    if (partner[i] === undefined) return null
  }
  const polygon: Point[] = []
  let i = 0
  do {
    polygon.push(corners[i]!)
    i = partner[i]! ^ 1
  } while (i !== 0 && polygon.length < segments.length)
  if (i !== 0 || polygon.length !== segments.length || !validOutline(polygon)) return null
  return polygon
}

/** Require an independent, nearly vertical surface parallel to this edge.
 * Count occupied strips once regardless of the number of overlapping faces. */
function supported([a, b]: Segment, mesh: QuestRoomMesh, height: number) {
  const length = distance(a, b)
  if (length < .08) return false
  const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length
  const { positions: p, indices } = mesh
  const along = (j: number) => (p[j]! - a[0]) * dx - (p[j + 2]! + a[1]) * dy
  const near = (j: number) => Math.abs((p[j]! - a[0]) * dy + (p[j + 2]! + a[1]) * dx) <= tolerance
  let bottom = Infinity, top = -Infinity
  const bins = new Uint8Array(20)
  for (let i = 0; i < indices.length; i += 3) {
    const s = indices[i]! * 3, t = indices[i + 1]! * 3, u = indices[i + 2]! * 3
    if (!near(s) || !near(t) || !near(u)) continue
    const x = along(s), y = along(t), z = along(u)
    const l = Math.min(x, y, z), r = Math.max(x, y, z)
    if (l >= length || r <= 0) continue
    const ux = p[t]! - p[s]!, uy = p[t + 1]! - p[s + 1]!, uz = p[t + 2]! - p[s + 2]!
    const vx = p[u]! - p[s]!, vy = p[u + 1]! - p[s + 1]!, vz = p[u + 2]! - p[s + 2]!
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    if (Math.abs(nx * dy + nz * dx) <= .97 * Math.hypot(nx, ny, nz)) continue
    bottom = Math.min(bottom, p[s + 1]!, p[t + 1]!, p[u + 1]!)
    top = Math.max(top, p[s + 1]!, p[t + 1]!, p[u + 1]!)
    for (let j = 0; j < bins.length; ++j) {
      const mid = (j + .5) * length / bins.length
      if (mid >= l && mid <= r) bins[j] = 1
    }
  }
  return top - bottom >= height * .65 && bins.reduce((s, v) => s + v, 0) >= 11
}

/** Reject a T junction unless exactly two wall ends meet the same long
 * segment and bound a narrow return. Do not choose between competing cuts. */
function splitBacking(segments: Segment[]) {
  const hits: Array<{ index: number; t: number; at: Point }> = []
  for (const [index, [a, b]] of segments.entries()) {
    const length = distance(a, b)
    for (const [c, d] of segments) {
      const t = crossing(a, b, c, d)
      if (t === null || Math.min(t, 1 - t) * length <= 2 * tolerance) continue
      const at: Point = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
      if (Math.min(distance(c, at), distance(d, at)) <= tolerance) hits.push({ index, t, at })
    }
  }
  if (!hits.length) return { chain: segments }
  if (hits.length !== 2) return null
  hits.sort((a, b) => a.t - b.t)
  const first = hits[0]!, last = hits[1]!
  const width = distance(first.at, last.at)
  if (first.index !== last.index || width < tolerance || width > 2 * tolerance) return null
  const chain = segments.slice()
  const [a, b] = chain[first.index]!
  chain.splice(first.index, 1, [a, first.at], [last.at, b])
  return { chain, seam: [first.at, last.at] as Segment }
}

/** A narrow inward pier with two observed sides and cap. At most one
 * side can lack independent triangles if the space behind the pier is
 * under 0.13 m². The original side plane must still span both levels. */
function pier(polygon: Point[], missing: number[], seam?: Segment) {
  if (missing.length > 1 || polygon.length < 7) return false
  const n = polygon.length
  for (let i = 0; i < n; i++) {
    const left = (i + n - 1) % n, right = (i + 1) % n
    if (missing.length && missing[0] !== left && missing[0] !== right) continue
    const a = polygon[left]!, b = polygon[i]!, c = polygon[right]!, d = polygon[(i + 2) % n]!
    if (seam && !seam.every(p => Math.min(distance(p, a), distance(p, d)) < 1e-5)) continue
    const width = distance(b, c), base = distance(a, d)
    if (Math.min(width, base) < tolerance || Math.max(width, base) > 2 * tolerance) continue
    const rise = distance(a, b), fall = distance(c, d)
    if (Math.min(rise, fall) < .2 || Math.max(rise, fall) > .8 || Math.abs(rise - fall) > .04) continue
    const parallel = (u: Point, v: Point) =>
      Math.abs((d[0] - a[0]) * (v[1] - u[1]) - (d[1] - a[1]) * (v[0] - u[0])) < .08 * base * distance(u, v)
    if (!parallel(b, c) || !parallel(polygon[(left + n - 1) % n]!, a) || !parallel(d, polygon[(i + 3) % n]!)) continue
    if (Math.abs((b[0] - a[0]) * (d[0] - a[0]) + (b[1] - a[1]) * (d[1] - a[1])) > .2 * base * rise) continue
    if (!inside([(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4], polygon)) return true
  }
  return false
}

export function fitWallExtents(walls: Wall[], mesh: QuestRoomMesh) {
  if (walls.length < 3 || walls.length > 96) return null
  let lo = Infinity, hi = -Infinity
  for (const vertex of mesh.indices) {
    const y = mesh.positions[vertex * 3 + 1]!
    lo = Math.min(lo, y)
    hi = Math.max(hi, y)
  }
  if (hi - lo < 1.8 || walls.some(w => w.bottom > lo + tolerance || w.top < hi - tolerance ||
    lo - w.bottom > hi - lo || w.top - hi > hi - lo)) return null
  const backing = splitBacking(walls.map(w => [w.a, w.b]))
  if (!backing) return null
  const polygon = loop(backing.chain)
  if (!polygon) return null
  const missing = edges(polygon).flatMap((line, index) => supported(line, mesh, hi - lo) ? [] : [index])
  if ((missing.length || backing.seam) && !pier(polygon, missing, backing.seam)) return null
  return {
    lo, hi, polygon,
    meshFit: { adjustedExtents: true as const, ...(missing.length ? { rescanEdge: missing[0]! } : {}) },
  }
}
