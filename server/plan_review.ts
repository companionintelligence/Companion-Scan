/** Only an explicit mesh warning in a saved room marks a segment. Old plans
 * and missing geometry cannot establish that a return visit fixed anything. */
type Point = [number, number]
function point(value: unknown): value is Point {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
}

export function rescanSide(room: unknown): [Point, Point] | null {
  const data = room as { polygon?: unknown; meshFit?: { adjustedExtents?: unknown; rescanEdge?: unknown } } | null
  const i = data?.meshFit?.rescanEdge
  const polygon = data?.polygon
  if (data?.meshFit?.adjustedExtents !== true || !Array.isArray(polygon) || polygon.length < 3 ||
      typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= polygon.length) return null
  const a: unknown = polygon[i], b: unknown = polygon[(i + 1) % polygon.length]
  return point(a) && point(b) && (a[0] !== b[0] || a[1] !== b[1]) ? [a, b] : null
}
