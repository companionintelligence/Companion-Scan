/**
 * memory_floor_plan.ts: the floor plan of a scan as Companion Memory gets it, so an AI can say how big a room is and what
 * is where in it. Room outlines are points on the floor in the frame the things' positions are in (x and z of the scan).
 *
 * Only a plan whose numbers are metres, or the runtime's estimate of metres, is sent. One in the point cloud's own units
 * or the session's would read as metres. Sizes the plan could not see are left out (`summarizePlan`).
 */
import type { FloorPlanFile } from '../src/world/manifests.ts'
import { summarizePlan } from './floor_plan.ts'

/** Past these a list is left out rather than cut: half an outline is a wrong room. */
const MAX_ROOMS = 64
const MAX_POINTS = 200

export interface MemoryFloorPlan {
  unit: 'metric' | 'estimated-metric'
  area_m2?: number
  ceiling_height_m?: number
  wall_count: number
  /** Doors and windows a headset's or phone's own room model reported. Absent when the plan has none. */
  doors?: number
  /** Ways through a wall with no door in them. */
  open_doorways?: number
  windows?: number
  rooms: Array<{ area_m2: number; outline_xz?: Array<[number, number]> }>
  /** Which of the floor, the ceiling and the walls the scan did not see enough of. */
  missing_coverage?: string[]
  disclaimer?: string
}

const cm = (value: number): number => Math.round(value * 100) / 100 + 0

/** The plan in `text` (`<base>.floor-plan.json`), or null when there is none to send. */
export function memoryFloorPlan(text: string | null): MemoryFloorPlan | null {
  const summary = text === null ? null : summarizePlan(text)
  if (!summary) return null
  const plan = JSON.parse(text!) as Partial<FloorPlanFile>
  if (plan.units !== 'm' && plan.units !== 'm-estimated') return null
  const finite = (...values: unknown[]): boolean => values.every((value) => typeof value === 'number' && Number.isFinite(value))
  const inScan = plan.frame === 'scan' && plan.upAxis === 'y'
  const rooms = (plan.rooms ?? []).filter((room) => finite(room?.areaM2)).slice(0, MAX_ROOMS).map((room) => {
    const outline = room.polygon
    const drawn = inScan && Array.isArray(outline) && outline.length >= 3 && outline.length <= MAX_POINTS &&
      outline.every((point) => Array.isArray(point) && finite(point[0], point[1]))
    // Plan coordinates are (x, -z) of the scan frame (FloorPlanFile).
    return { area_m2: cm(room.areaM2), ...(drawn ? { outline_xz: outline.map(([u, v]): [number, number] => [cm(u), cm(-v)]) } : {}) }
  })
  const openings = Array.isArray(plan.openings) ? plan.openings : []
  const count = (kind: string, doorless = false): number =>
    openings.filter((opening) => opening?.kind === kind && (opening.doorless === true) === doorless).length
  return {
    unit: plan.units === 'm' ? 'metric' : 'estimated-metric',
    ...(summary.areaM2 ? { area_m2: cm(summary.areaM2) } : {}),
    ...(summary.ceilingHeightM ? { ceiling_height_m: cm(summary.ceilingHeightM) } : {}),
    wall_count: summary.wallCount,
    ...(count('door') ? { doors: count('door') } : {}),
    ...(count('door', true) ? { open_doorways: count('door', true) } : {}),
    ...(count('window') ? { windows: count('window') } : {}),
    rooms,
    ...(summary.missingCoverage ? { missing_coverage: summary.missingCoverage } : {}),
    ...(summary.disclaimer ? { disclaimer: summary.disclaimer } : {}),
  }
}

/** The line about it in the event's description, which is what a person or an AI reads first. Null with no size to say. */
export function floorPlanLine(plan: MemoryFloorPlan | null): string | null {
  if (!plan) return null
  const some = (count: number | undefined, one: string): string | null => count ? `${count} ${one}${count === 1 ? '' : 's'}` : null
  const parts = [
    plan.area_m2 ? `${plan.area_m2.toFixed(1)} m² of floor` : null,
    plan.ceiling_height_m ? `ceiling ${plan.ceiling_height_m.toFixed(2)} m high` : null,
    some(plan.doors, 'door'),
    some(plan.open_doorways, 'open doorway'),
    some(plan.windows, 'window'),
  ].filter(Boolean)
  return parts.length ? `Floor plan${plan.unit === 'metric' ? '' : ' (estimated sizes)'}: ${parts.join(', ')}.` : null
}
