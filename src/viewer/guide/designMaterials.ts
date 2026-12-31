import type { Point } from './guideChannel.ts'

// Use one selected outline. Adjacent or overlapping rooms may share surfaces.
export function floorArea(path: Point[]) {
  return Math.abs(
    path.reduce((sum, [x, z], i) => {
      const [a, b] = path[(i + 1) % path.length]
      return sum + x * b - z * a
    }, 0) / 2,
  )
}
const bounded = (n: number, max: number) => Number.isFinite(n) && n >= 0.001 && n <= max
export function materialPacks(area: number, openings: number, waste: number, coverage: number) {
  if (
    !bounded(area, 1e6) ||
    !(openings >= 0 && openings < area) ||
    !(waste >= 0 && waste <= 100) ||
    !bounded(coverage, 1e5)
  )
    return null
  const net = area - openings,
    reserve = (net * waste) / 100
  return { net, reserve, count: Math.ceil((net + reserve) / coverage - 1e-10) }
}
export function rollCount(span: number, drop: number, width: number, length: number, waste: number) {
  if (
    !bounded(span, 1e4) ||
    !bounded(drop, 1e3) ||
    !bounded(width, 100) ||
    !bounded(length, 1e3) ||
    !(waste >= 0 && waste <= 100) ||
    length < drop
  )
    return null
  const strips = Math.ceil((span * (1 + waste / 100)) / width - 1e-10)
  const yieldPerRoll = Math.floor(length / drop + 1e-10)
  return { strips, yieldPerRoll, count: Math.ceil(strips / yieldPerRoll) }
}
