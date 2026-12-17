import type { FloorPlanManifest } from '../world/manifests.ts'
import { readFloorPlanFile } from './schematic-map.ts'

type Point = { u: number; v: number }
export type PlanEdge = { name: string; kind: 'wall' | 'door' | 'window'; a: Point; b: Point; length: number }
export interface Inspection {
  edges: PlanEdge[]
  areas: Point[][]
  unit: 'm' | '≈ m' | 'units'
  area: number | null
  height: number | null
  basis: string
  next: string
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Keep the drawing in its source frame. A metric GLB next to a unitless plan cannot calibrate it. */
export function inspectRoom(raw: unknown, manifest: FloorPlanManifest): Inspection | null {
  if (manifest?.status !== 'ok' || !raw || typeof raw !== 'object') return null
  const json = raw as Record<string, unknown>
  const plan = readFloorPlanFile(raw)
  if (!plan || plan.tool !== manifest.tool || plan.units !== manifest.units || plan.frame !== manifest.frame)
    return null
  const unit = plan.units === 'm' ? 'm' : plan.units === 'm-estimated' ? '≈ m' : 'units'
  const edges: PlanEdge[] = []
  const counts = { wall: 0, door: 0, window: 0 }
  function add(kind: PlanEdge['kind'], a: Point, b: Point) {
    const length = Math.hypot(a.u - b.u, a.v - b.v)
    if (!positive(length) || length > 1e6 || [a.u, a.v, b.u, b.v].some((n) => Math.abs(n) > 1e6)) return
    const name = { wall: 'Wall', door: 'Door', window: 'Window' }[kind] + ' ' + ++counts[kind]
    edges.push({ name, kind, a, b, length })
  }
  for (const [a, b] of plan.walls) add('wall', a, b)
  for (const opening of plan.openings) add(opening.kind, opening.a, opening.b)
  if (
    edges.length > 2048 ||
    plan.rooms.length > 256 ||
    plan.rooms.some(
      (room) => room.length > 4096 || room.some((point) => Math.max(Math.abs(point.u), Math.abs(point.v)) > 1e6),
    )
  )
    return null
  const missing = new Set([
    ...(Array.isArray(manifest.missingCoverage) ? manifest.missingCoverage : []),
    ...(Array.isArray(json.missingCoverage) ? json.missingCoverage : []),
  ])
  const wallFit = Array.isArray(json.rooms) && json.rooms.some((r) => r?.method === 'wall-loop')
  const partial = missing.has('floor') || missing.has('walls') || counts.wall < 3
  const consistent =
    !!plan.rooms.length &&
    plan.rooms.length === manifest.roomCount &&
    counts.wall === manifest.wallCount &&
    positive(json.areaM2) &&
    json.areaM2 === manifest.areaM2
  const area = !partial && consistent && positive(manifest.areaM2) ? manifest.areaM2 : null
  const height =
    !missing.has('floor') &&
    !missing.has('ceiling') &&
    positive(manifest.ceilingHeightM) &&
    json.ceilingHeightM === manifest.ceilingHeightM
      ? manifest.ceilingHeightM
      : null
  const basis = wallFit
    ? 'Estimated from a closed wall loop'
    : plan.tool === 'scene-planes'
      ? 'Recorded room surfaces'
      : 'Fitted from a point cloud'
  const next = !area
    ? 'Room area unconfirmed. Follow the floor along each wall, including corners and recesses.'
    : !height
      ? 'Height unconfirmed. Tilt down to the floor, then up to the ceiling.'
      : unit !== 'm'
        ? 'Check scale against a known wall before using dimensions.'
        : 'Verify a wall length and a doorway against a tape measurement. Check the plan again after recentering.'
  return { edges, areas: area ? plan.rooms : [], unit, area, height, basis, next }
}

/** Local geometry only. Never include scene names, IDs, absolute positions, captions or credential-bearing URLs. */
export function inspectionCsv(plan: Inspection): string {
  const rows = plan.edges.map((e) => [
    e.name,
    e.kind,
    ...[e.a.u, e.a.v, e.b.u, e.b.v, e.length].map((n) => n.toFixed(4)),
    plan.unit,
    plan.basis,
  ])
  return (
    [['segment', 'kind', 'u1', 'v1', 'u2', 'v2', 'length', 'units', 'basis'], ...rows]
      .map((r) => r.join(','))
      .join('\r\n') + '\r\n'
  )
}
