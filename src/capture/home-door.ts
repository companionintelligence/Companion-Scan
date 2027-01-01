/** Door candidates describe measured geometry. Connecting two rooms also needs a tracked crossing. */
import type { ScenePlane, Vec3 } from '../world/types.ts'
import { pointInPolygon } from '../ar/scene-geometry.ts'
import type { HomeStep } from './home-stitch.ts'

export interface HomeDoor {
  id: string
  x: number
  z: number
  ux: number
  uz: number
  widthM: number
  floor: number
}

type Point = Pick<Vec3, 'x' | 'z'>
export const along = (d: HomeDoor, p: Point) => (p.x - d.x) * d.ux + (p.z - d.z) * d.uz
export const side = (d: HomeDoor, p: Point) => (p.z - d.z) * d.ux - (p.x - d.x) * d.uz
export const jamb = (d: HomeDoor, k: number) => ({
  x: d.x + (k * d.ux * d.widthM) / 2,
  z: d.z + (k * d.uz * d.widthM) / 2,
})
export const sameDoor = (a: HomeDoor, b: HomeDoor) =>
  Math.hypot(a.x - b.x, a.z - b.z) <= 0.12 &&
  Math.abs(a.floor - b.floor) <= 0.06 &&
  Math.abs(a.widthM - b.widthM) <= 0.1 &&
  Math.abs(a.ux * b.ux + a.uz * b.uz) >= 0.994

function vertical(p: ScenePlane): HomeDoor | undefined {
  const vertices = p.outline
  if (
    p.orientation !== 'vertical' ||
    !p.id ||
    p.confidence === 'low' ||
    vertices.length < 4 ||
    vertices.length > 128 ||
    !vertices.every((v) => v.length === 3 && v.every(Number.isFinite))
  )
    return
  const axis = (k: number) => vertices.reduce((a, b) => (a[k] < b[k] ? a : b))
  const diam = (k: number) => Math.max(...vertices.map((v) => v[k])) - axis(k)[k]
  const k = diam(0) >= diam(2) ? 0 : 2
  const [x, , z] = axis(k)
  const [u, , v] = vertices.reduce((a, b) => (a[k] > b[k] ? a : b))
  const widthM = Math.hypot(u - x, v - z)
  const floor = axis(1)[1]
  if (widthM < 0.45 || diam(1) < 1.85 || !Number.isFinite(widthM)) return
  const s = {
    id: p.id,
    x: (x + u) / 2,
    z: (z + v) / 2,
    ux: (u - x) / widthM,
    uz: (v - z) / widthM,
    widthM,
    floor,
  }
  // Reject skew and triangular cutouts. Both ends must extend nearly to the floor and lintel.
  const corners = new Set<string>()
  for (const [x, y, z] of vertices) {
    if (Math.abs(side(s, { x, z })) > 0.04) return
    const t = along(s, { x, z })
    if (Math.abs(t) >= widthM / 2 - 0.08 && (y <= floor + 0.12 || y >= floor + 1.8))
      corners.add(Math.sign(t) + '/' + (y >= floor + 1.8))
  }
  return corners.size === 4 ? s : undefined
}

export function homeDoorCandidates(planes: readonly ScenePlane[], epoch: number): HomeDoor[] {
  const doors: HomeDoor[] = [],
    walls: HomeDoor[] = []
  for (const p of planes) {
    if ((p.epoch ?? 0) !== epoch) continue
    const d = vertical(p)
    if (!d) continue
    if (p.semanticLabel === 'wall') walls.push(d)
    if ((p.semanticLabel === 'door' || p.semanticLabel === 'opening') && d.widthM >= 0.7 && d.widthM <= 2.5)
      doors.push(d)
  }
  // ARCore usually reports only walls. A narrow, straight gap is a candidate,
  // never proof by itself. Don't infer gaps across partitions or wall returns.
  if (walls.length > 96) return doors
  for (const a of walls)
    for (const b of walls) {
      if (a === b || a.ux * b.ux + a.uz * b.uz < 0.998 || Math.abs(a.floor - b.floor) > 0.06) continue
      const p = jamb(a, 1),
        q = jamb(b, -1)
      const widthM = along(a, q) - a.widthM / 2
      if (widthM < 0.75 || widthM > 1.4 || Math.abs(side(a, q)) > 0.05) continue
      const d = {
        ...a,
        id: 'gap:' + JSON.stringify([a.id, b.id]),
        x: (p.x + q.x) / 2,
        z: (p.z + q.z) / 2,
        widthM,
      }
      if (!doors.some((other) => Math.hypot(other.x - d.x, other.z - d.z) < 0.35)) doors.push(d)
    }
  return doors
}

function clearApproach(s: HomeStep, d: HomeDoor) {
  const camera = s.pose.position
  const h = camera.y - d.floor
  if (h < 0.55 || h > 2.2) return false
  const floors: [number, number][][] = []
  for (const p of s.planes) {
    if ((p.epoch ?? 0) !== s.epoch || p.id === d.id) continue
    if (!p.outline.every((v) => v.length === 3 && v.every(Number.isFinite))) return false
    if (
      p.semanticLabel === 'floor' &&
      p.orientation === 'horizontal' &&
      p.confidence !== 'low' &&
      p.outline.length >= 3 &&
      p.outline.every(([, y]) => Math.abs(y - d.floor) <= 0.06)
    ) {
      floors.push(p.outline.map(([x, , z]) => [x, z]))
      continue
    }
    // A measured obstruction spanning the passage overrides the label or inferred gap.
    // Test the envelope so even a thin barrier with vertices beyond the lane is caught.
    if (p.outline.length < 3) continue
    const v = p.outline.map(([x, y, z]) => [along(d, { x, z }), side(d, { x, z }), y - d.floor])
    if (
      [
        [-0.3, 0.3],
        [-0.32, 0.32],
        [0.08, 1.8],
      ].every(([lo, hi], i) => v.some((q) => q[i] >= lo) && v.some((q) => q[i] <= hi))
    )
      return false
  }
  const sign = Math.sign(side(d, camera))
  for (const offset of [0.01, 0.14, 0.28])
    for (const t of [-0.28, 0, 0.28]) {
      const x = d.x + d.ux * t - d.uz * offset * sign,
        z = d.z + d.uz * t + d.ux * offset * sign
      if (!floors.some((f) => pointInPolygon(x, z, f))) return false
    }
  return !s.points?.some(
    (p) =>
      p.y - d.floor > 0.1 && p.y - d.floor < 1.8 && Math.abs(along(d, p)) < 0.29 && Math.abs(side(d, p)) < 0.25,
  )
}

export interface Crossing {
  from: number
  to: number
  before: HomeDoor
  after: HomeDoor
  direction: number
}

export function observedCrossing(history: HomeStep[], current: HomeStep): Crossing | undefined {
  if (!current.doorId) return
  const find = (s: HomeStep) => homeDoorCandidates(s.planes, s.epoch).filter((p) => p.id === current.doorId)
  const dest = find(current)
  if (dest.length !== 1) return
  const after = dest[0]
  const end = current.pose.position,
    b = side(after, end)
  if (Math.abs(b) < 0.25 || !clearApproach(current, after)) return
  let next = current
  for (const step of history.slice().reverse()) {
    const elapsed = next.timestampMs - step.timestampMs
    const start = step.pose.position
    if (
      step.epoch !== current.epoch ||
      step.room !== history.at(-1)?.room ||
      current.timestampMs - step.timestampMs > 6000 ||
      elapsed <= 0 ||
      elapsed > 1800 ||
      Math.hypot(next.pose.position.x - start.x, next.pose.position.z - start.z) >
        Math.min(1.6, 0.1 + elapsed * 0.0023)
    )
      return
    next = step
    const offset = side(after, start)
    if (Math.abs(offset) < 0.25) {
      if (Math.abs(along(after, start)) > after.widthM / 2 - 0.2 || !clearApproach(step, after)) return
      continue
    }
    if (offset * b >= 0) return
    const source = find(step)
    if (source.length !== 1 || !sameDoor(source[0], after) || !clearApproach(step, source[0])) return
    const a = side(source[0], start)
    if (a * b >= 0 || Math.abs(a) < 0.2) return
    const u = (along(source[0], start) * b - along(after, end) * a) / (b - a)
    if (Math.abs(u) > Math.min(source[0].widthM, after.widthM) / 2 - 0.27) return
    return { from: step.room, to: current.room, before: source[0], after, direction: Math.sign(b) }
  }
}
