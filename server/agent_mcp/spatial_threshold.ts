/** Room-local threshold geometry. Never infer a clear opening from the nearest free cell. */
import { distance, edges, inside, segmentGap, type Point, type Segment } from './spatial_geometry.ts'
import type { Boundary, Room } from './spatial_map.ts'

export const CELL = 0.05
export const HALF_DIAGONAL = CELL / Math.SQRT2
export const APPROACH_RADIUS = 0.3

/** Project onto one side's line. A short return wall intersecting a jamb is never a host wall. */
function sideFrame([a, b]: Segment) {
  const length = distance(a, b)
  const u = (b[0] - a[0]) / length,
    v = (b[1] - a[1]) / length
  const point = (along: number, across: number): Point => [a[0] + along * u - across * v, a[1] + along * v + across * u]
  const project = ([x, z]: Point) => (x - a[0]) * u + (z - a[1]) * v
  const offset = ([x, z]: Point) => Math.abs((z - a[1]) * u - (x - a[0]) * v)
  function span([p, q]: Segment): [number, number] | null {
    const i = project(p),
      j = project(q)
    if (Math.max(offset(p), offset(q)) > CELL || Math.abs(i - j) < Math.cos(Math.PI / 12) * distance(p, q)) return null
    return i < j ? [i, j] : [j, i]
  }
  return { length, point, span }
}

/** Three arbitrary walls elsewhere in the scan do not establish coverage of this room. */
export function coveredPerimeter(outline: Segment[], measured: Segment[]): boolean {
  return outline.every((edge) => {
    const side = sideFrame(edge)
    const spans = measured
      .map(side.span)
      .filter((s) => s !== null)
      .sort((a, b) => a[0] - b[0])
    let covered = 0
    for (const [start, end] of spans) {
      if (start > covered + CELL) break
      covered = Math.max(covered, end)
      if (covered >= side.length - CELL) return true
    }
    return false
  })
}

/**
 * Check a swept corridor from the centre of the measured opening inward.
 * A capsule overestimates rectangular corners, so a failed test is inconclusive.
 * Only the host wall may coincide with the threshold. Interior dividers, low
 * objects and other edges of a concave outline must clear the entire segment.
 */
export function straightEntry(
  room: Room,
  door: Boundary,
  grid: { walls: Segment[]; obstacles: Point[][] },
  halfWidth: number,
  depth: number,
): Point | null {
  if (door.basis !== 'measured' || door.floorOffset === null || Math.abs(door.floorOffset ?? 0) > CELL) return null
  const outline = edges(room.polygon)
  for (const edge of outline) {
    const side = sideFrame(edge)
    const span = side.span(door.edge)
    if (!span || span[0] < -1e-6 || span[1] > side.length + 1e-6 || span[1] - span[0] <= 2 * halfWidth) continue
    const mid = (span[0] + span[1]) / 2
    const inward = inside(side.point(mid, 0.001), room.polygon) ? 1 : -1
    const approach = side.point(mid, depth * inward)
    const line: Segment = [side.point(mid, 0), approach]
    const tooClose = (other: Segment) => segmentGap(line, other) <= halfWidth
    if (!inside(approach, room.polygon) || outline.some((e) => e !== edge && tooClose(e))) return null
    if (grid.walls.some((wall) => !side.span(wall) && tooClose(wall))) return null
    if (grid.obstacles.some((box) => inside(line[0], box) || edges(box).some(tooClose))) return null
    return approach
  }
  return null
}
