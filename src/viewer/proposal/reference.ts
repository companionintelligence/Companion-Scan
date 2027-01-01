import type { Offset } from './model.ts'

/** One conversion for display only. A short baseline magnifies picking error. */
export function referenceScale(points: readonly Offset[], metres: number, span: number) {
  if (points.length !== 2 || !(span > 0) || !Number.isFinite(span) || !(metres >= 0.001 && metres <= 1000)) return
  const [a, b] = points
  const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  if (!Number.isFinite(distance) || distance < 0.001 * span) return
  const scale = metres / distance
  if (scale > 0 && Number.isFinite(scale)) return scale
}

export function offsetText(value: number, scale?: number) {
  if (scale === undefined) return String(Number(value.toPrecision(4)))
  return '≈ ' + Number((scale * value).toPrecision(3)) + ' m'
}
