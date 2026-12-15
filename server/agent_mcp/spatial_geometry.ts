/** All geometry here is local to one validated frame. X,Z are the floor axes, Y is up. */
import { isFiniteVec3, pointInPolygon, polygonArea, rotate, scale, uprightBoxAround } from '../../src/ar/scene-geometry.ts'
import type { ObjectBox, Vec3 } from '../../src/world/types.ts'
import { MEASURED_BOX_BASES, readObjectBox } from '../world/sidecar_detections.ts'
import { figure, round, type Basis, type Confidence, type Method } from './answer_contract.ts'
import type { FrameUnits } from './place_facts.ts'

export type Point = [number, number]
export type Segment = [Point, Point]
export const xz = (p: Vec3): Point => [p.x, p.z]
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
export const inside = ([x, z]: Point, polygon: Point[]) => pointInPolygon(x, z, polygon)

export function lengthValue(
  units: FrameUnits,
  value: number,
  basis: Basis,
  method: Method,
  evidence: string[],
  confidence: Confidence = 'medium',
) {
  const unit = units === 'session' ? 'session' : 'm'
  return figure(
    round(value, 3),
    unit,
    units === 'm' ? basis : 'estimated',
    method,
    units === 'm' ? confidence : 'low',
    evidence,
    unit === 'm' ? { converted: { value: round(value / 0.3048), unit: 'ft' } } : {},
  )
}

export function edges(polygon: Point[]): Segment[] {
  return polygon.map((a, i) => [a, polygon[(i + 1) % polygon.length]!])
}

export function pointSegmentDistance([x, z]: Point, [[x1, z1], [x2, z2]]: Segment): number {
  const dx = x2 - x1,
    dz = z2 - z1
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(x - x1 - t * dx, z - z1 - t * dz)
}

const side = ([a, b]: Segment, p: Point) => (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])

export function segmentGap(a: Segment, b: Segment) {
  if (side(a, b[0]) * side(a, b[1]) < 0 && side(b, a[0]) * side(b, a[1]) < 0) return 0
  return Math.min(
    pointSegmentDistance(a[0], b),
    pointSegmentDistance(a[1], b),
    pointSegmentDistance(b[0], a),
    pointSegmentDistance(b[1], a),
  )
}

/** Reject corrupt, unbounded and self-intersecting outlines instead of filling in missing corners. */
export function validOutline(points: Point[]) {
  if (
    points.length < 3 ||
    points.length > 256 ||
    !points.every((p) => p.length === 2 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 100_000))
  )
    return false
  if (polygonArea(points) < 0.01) return false
  const boundary = edges(points)
  for (const [i, line] of boundary.entries()) {
    if (distance(...line) < 1e-6) return false
    for (let j = i + 2; j < boundary.length; j++) {
      if (i === 0 && j === boundary.length - 1) continue
      if (segmentGap(line, boundary[j]!) < 1e-6) return false
    }
  }
  return true
}

export interface SpatialBox {
  center: Vec3
  polygon: Point[]
  top: number
  bottom: number
  size: { length: number; width: number; height: number }
  measured: boolean
  source: ObjectBox['basis']
}

/** The matcher's boxes already include each scan's transform. Never apply it twice. */
export function levelBox(raw: unknown): SpatialBox | null {
  const box = readObjectBox(raw)
  if (!box) return null
  const upright = uprightBoxAround({ position: box.center, rotation: box.rotation }, scale(box.size, -0.5), scale(box.size, 0.5))
  if (!upright || !isFiniteVec3(upright.center) || !isFiniteVec3(upright.size)) return null
  const { center, size, rotation } = upright
  const polygon = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ].map(([u, v]): Point => {
    const d = rotate(rotation, { x: (u! * size.x) / 2, y: 0, z: (v! * size.z) / 2 })
    return [center.x + d.x, center.z + d.z]
  })
  return {
    polygon,
    center,
    top: center.y + size.y / 2,
    bottom: center.y - size.y / 2,
    size: { length: Math.max(size.x, size.z), width: Math.min(size.x, size.z), height: size.y },
    measured: MEASURED_BOX_BASES.has(box.basis),
    source: box.basis,
  }
}

export function boxGap(a: SpatialBox, b: SpatialBox) {
  const horizontal =
    inside(a.polygon[0]!, b.polygon) || inside(b.polygon[0]!, a.polygon)
      ? 0
      : Math.min(...edges(a.polygon).flatMap((s) => edges(b.polygon).map((t) => segmentGap(s, t))))
  const vertical = Math.max(0, a.bottom - b.top, b.bottom - a.top)
  return Math.hypot(horizontal, vertical)
}
