/**
 * Conservative room-local planning, computed from the same validated geometry as the map.
 * The 5cm grid and 30cm approach clearance follow the rules in wave 21/0004 (Open Reality).
 * Cells touching unknown floor, a wall or a measured obstacle are excluded. A path is an
 * estimate between approach points in the model. This never gives safety or egress guidance.
 */
import { polygonArea } from '../../src/ar/scene-geometry.ts'
import { areaFigure, round } from './answer_contract.ts'
import {
  distance,
  edges,
  inside,
  lengthValue,
  pointSegmentDistance,
  segmentGap,
  validOutline,
  xz,
  type Point,
  type Segment,
} from './spatial_geometry.ts'
import { findThing, type Room, type SpatialFrame } from './spatial_map.ts'
import { APPROACH_RADIUS, CELL, HALF_DIAGONAL, coveredPerimeter, straightEntry } from './spatial_threshold.ts'

const MAX_CELLS = 250_000
const MAX_TESTS = 8_000_000
const PLANNING_NOTE = 'Model estimate only. Unseen obstacles and changes since capture can invalidate it. Verify in person.'
export const unknown = (reason: string) => ({ status: 'unknown' as const, notes: [reason] })

interface Grid {
  w: number
  h: number
  cells: Uint8Array
  center(i: number): Point
  evidence: string[]
  walls: Segment[]
  obstacles: Point[][]
}

/** Never rasterize unregistered, partial, self-crossing or guessed floor geometry. */
function raster(frame: SpatialFrame, room: Room, clearance: number): Grid | ReturnType<typeof unknown> {
  if (
    frame.units !== 'm' ||
    room.floorY === null ||
    !Number.isFinite(room.floorY) ||
    room.basis !== 'measured' ||
    !validOutline(room.polygon)
  ) {
    return unknown('This needs a metric room boundary and a measured floor. Load the room map or rescan its edges.')
  }
  if (room.cameraTooLow) return unknown('Recorded camera below expected height. Check the floor plane before planning.')
  if (frame.issues.size) return unknown([...frame.issues].join(' '))
  const boundary = edges(room.polygon)
  const records = frame.boundaries.filter((b) => b.scan === room.scan)
  const walls = records.filter((b) => b.kind === 'wall')
  const measured = records.filter((b) => b.basis === 'measured' && b.kind !== 'window')
  if (
    walls.filter((w) => w.basis === 'measured').length < 3 ||
    !coveredPerimeter(
      boundary,
      measured.map((b) => b.edge),
    )
  )
    return unknown('Capture the surrounding walls and openings of this room before estimating clear space.')
  const evidence = [room.scan]
  const obstacles: Point[][] = []
  let hasRoomEvidence = false
  for (const o of frame.objects) {
    if (!o.box && o.room !== room && !inside(xz(o.object.position.value), room.polygon)) continue
    if (!o.box?.measured || o.object.needsReview) {
      return unknown('At least one potential obstacle lacks a reliable measured box. Confirm or rescan the object.')
    }
    if (o.box.top < room.floorY) continue
    if (o.room === room) hasRoomEvidence = true
    obstacles.push(o.box.polygon)
    evidence.push(...o.object.observations.slice(-1))
  }
  if (!hasRoomEvidence)
    return unknown('No measured objects establish obstacle coverage. An empty inventory does not prove a clear floor.')
  const wallEdges = walls.map((w) => w.edge)
  const segments: Segment[] = [...boundary, ...wallEdges, ...obstacles.flatMap(edges)]
  const xs = room.polygon.map((p) => p[0]),
    zs = room.polygon.map((p) => p[1])
  const x0 = Math.min(...xs),
    z0 = Math.min(...zs)
  const w = Math.ceil((Math.max(...xs) - x0) / CELL),
    h = Math.ceil((Math.max(...zs) - z0) / CELL)
  if (w * h > MAX_CELLS || w * h * segments.length > MAX_TESTS) return unknown('Select a smaller room or simplify its boundaries.')
  const cells = new Uint8Array(w * h)
  const center = (i: number): Point => [x0 + ((i % w) + 0.5) * CELL, z0 + (Math.floor(i / w) + 0.5) * CELL]
  for (let i = 0; i < cells.length; i++) {
    const pt = center(i)
    if (!inside(pt, room.polygon) || obstacles.some((p) => inside(pt, p))) continue
    if (segments.some((s) => pointSegmentDistance(pt, s) < clearance + HALF_DIAGONAL)) continue
    cells[i] = 1
  }
  return { w, h, cells, center, evidence, walls: wallEdges, obstacles }
}

/** Largest rectangle in a binary mask, or the first rectangle that holds the requested footprint. */
function rectangle(grid: Grid, request?: { length: number; width: number }) {
  const heights = new Int32Array(grid.w + 1)
  const stack: number[] = []
  let best: { center: Point; x: number; z: number } | null = null
  for (let row = 0; row < grid.h; row++) {
    stack.length = 0
    for (let col = 0; col <= grid.w; col++) {
      const open = col < grid.w && grid.cells[row * grid.w + col]
      heights[col] = open ? heights[col]! + 1 : 0
      while (stack.length && heights[stack.at(-1)!]! > heights[col]!) {
        const depth = heights[stack.pop()!]!
        const start = (stack.at(-1) ?? -1) + 1
        const x = (col - start) * CELL,
          z = depth * CELL
        if (request) {
          if (Math.max(x, z) < Math.max(request.length, request.width) || Math.min(x, z) < Math.min(request.length, request.width))
            continue
        } else if (best && x * z <= best.x * best.z) continue
        const corner = grid.center(row * grid.w + start)
        best = { x, z, center: [corner[0] + (x - CELL) / 2, corner[1] - (z - CELL) / 2] }
        if (request) return best
      }
      stack.push(col)
    }
  }
  return best
}

function waypoint([x, z]: Point) {
  return { x: round(x, 3), z: round(z, 3) }
}

export function planSpace(
  frame: SpatialFrame,
  room: Room,
  item?: { lengthM: number; widthM: number; heightM: number; clearanceM?: number },
) {
  const allowance = item ? (item.clearanceM ?? 0.1) : 0
  if (
    item &&
    (![item.lengthM, item.widthM, item.heightM].every((v) => Number.isFinite(v) && v > 0) ||
      !Number.isFinite(allowance) ||
      allowance < 0)
  )
    return unknown('Provide positive dimensions and a non-negative clearance in metres.')
  const grid = raster(frame, room, allowance)
  if ('status' in grid) return grid
  const len = (v: number) => lengthValue(frame.units, v, 'estimated', 'clear-floor', grid.evidence, 'low')
  const rect = rectangle(grid)
  const space = {
    room: room.id,
    cell: len(CELL),
    freeFloor: areaFigure(grid.cells.reduce((sum, v) => sum + v, 0) * CELL ** 2, 'estimated', 'clear-floor', 'low', grid.evidence),
    largestRectangle: rect ? { center: waypoint(rect.center), xSpan: len(rect.x), zSpan: len(rect.z) } : null,
  }
  const notes = [
    PLANNING_NOTE,
    'The rectangle follows the frame axes. For fit checks the free area already excludes the requested clearance.',
  ]
  if (!item) return { status: 'estimated' as const, space, notes }
  const margin = (v: number) => lengthValue(frame.units, v, 'estimated', 'fit-margin', [room.scan], 'low')
  const placement = rectangle(grid, { length: item.lengthM, width: item.widthM })
  const headroom = room.height === null ? null : room.height - item.heightM
  // A failed raster search is inconclusive: the item could fit at a different rotation.
  const tooLarge = item.lengthM * item.widthM > polygonArea(room.polygon) + CELL
  const fits =
    (headroom !== null && headroom < -allowance - CELL) || tooLarge
      ? false
      : headroom !== null && headroom > allowance + CELL && placement
        ? true
        : null
  const doors = frame.boundaries
    .filter((b) => b.scan === room.scan && b.kind === 'door')
    .filter((b) => edges(room.polygon).some((e) => b.edge.every((p) => pointSegmentDistance(p, e) <= 0.1)))
    .slice(0, 12)
    .map((b) => {
      const widthMargin = distance(...b.edge) - Math.min(item.widthM, item.lengthM) - 2 * allowance
      const heightMargin = b.height === null ? null : b.height - item.heightM - allowance
      let passes: boolean | null = null
      if (heightMargin !== null && b.basis === 'measured') {
        const gap = Math.min(widthMargin, heightMargin)
        if (gap < -CELL) passes = false
        else if (gap > CELL) {
          const halfWidth = Math.min(item.widthM, item.lengthM) / 2 + allowance
          const depth = Math.max(item.widthM, item.lengthM) + allowance
          if (straightEntry(room, b, grid, halfWidth, depth)) passes = true
        }
      }
      return { id: b.id, passes, widthMargin: margin(widthMargin), heightMargin: heightMargin === null ? null : margin(heightMargin) }
    })
  notes.push(
    'Report footprintWithClearance directly. It includes clearance on both sides of each dimension. The free rectangle already excludes clearance, so compare only the bare item to that rectangle.',
    'Upright placement and straight entry are separate checks. A positive door margin alone cannot establish a clear approach. Verify trim, door swing, turns and tilt.',
  )
  if (doors.some((d) => d.passes === null))
    notes.push('For an inconclusive opening, measure the jambs, sill and clear floor just inside the doorway.')
  if (fits === null)
    notes.push(
      'Insufficient headroom evidence or no conclusive axis-aligned placement. Measure the ceiling and check rotated placements.',
    )
  return {
    status: fits === null ? ('unknown' as const) : ('estimated' as const),
    space,
    notes,
    fit: {
      fits,
      clearance: len(allowance),
      footprintWithClearance: {
        length: margin(item.lengthM + 2 * allowance),
        width: margin(item.widthM + 2 * allowance),
      },
      headroom: headroom === null ? null : margin(headroom - allowance),
      center: fits && placement ? waypoint(placement.center) : null,
      doors,
    },
  }
}

/** Shortest four-connected model path. Only remove collinear points, never clip across obstacles. */
export function roomRoute(frame: SpatialFrame, room: Room, from: string, to: string) {
  const grid = raster(frame, room, APPROACH_RADIUS)
  if ('status' in grid) return grid
  const snap = (ref: string) => {
    const door = frame.boundaries.find((b) => b.id === ref && b.kind === 'door' && b.scan === room.scan)
    const target = door ? null : findThing(frame, ref)
    // Reserve the grid rounding error along the whole link. A door approach
    // may snap by half a cell diagonal only, never across a sealed threshold.
    const p = door
      ? straightEntry(room, door, grid, APPROACH_RADIUS + HALF_DIAGONAL, APPROACH_RADIUS + 2 * HALF_DIAGONAL)
      : target?.room === room && target.box
        ? xz(target.box.center)
        : null
    if (!p) return -1
    let best = door ? HALF_DIAGONAL + 1e-9 : 1.5,
      index = -1
    for (let i = 0; i < grid.cells.length; i++) {
      if (!grid.cells[i]) continue
      const d = distance(grid.center(i), p)
      if (d >= best) continue
      // An object may be nested in another box. Check for intervening
      // obstructions outside those boxes and never snap through a divider.
      if (!door) {
        const line: Segment = [p, grid.center(i)]
        if (grid.walls.some((wall) => segmentGap(line, wall) < 1e-6)) continue
        if (grid.obstacles.some((box) => !inside(p, box) && edges(box).some((e) => segmentGap(line, e) < 1e-6))) continue
      }
      best = d
      index = i
    }
    return index
  }
  const start = snap(from),
    goal = snap(to)
  if (start < 0 || goal < 0 || start === goal)
    return unknown(
      'Check that each endpoint is distinct and measured in one room. Verify doorway width, floor level and obstructions at the threshold.',
    )
  const queue = new Int32Array(grid.cells.length)
  const prev = new Int32Array(grid.cells.length).fill(-1)
  prev[start] = start
  queue[0] = start
  let end = 1
  for (let n = 0; n < end && prev[goal] === -1; n++) {
    const i = queue[n]!
    for (const next of [i + grid.w, i - grid.w, i + 1, i - 1]) {
      if (!grid.cells[next] || prev[next] !== -1 || Math.abs((i % grid.w) - (next % grid.w)) > 1) continue
      queue[end++] = next
      prev[next] = i
    }
  }
  if (prev[goal] === -1) return unknown('No connected approach path with the required clearance in this model.')
  const corners = [goal]
  let steps = 0
  for (let i = goal; i !== start; i = prev[i]!) {
    const before = prev[i]!
    steps++
    if (before === start || i - before !== before - prev[before]!) corners.push(before)
  }
  if (corners.length > 64) return unknown('The path is too complex for a reliable summary.')
  return {
    status: 'estimated' as const,
    notes: [
      PLANNING_NOTE,
      'Between approach points in one room. Doorway links are checked on the room side only. Verify door swing and headroom separately.',
    ],
    route: {
      room: room.id,
      length: lengthValue(frame.units, steps * CELL, 'estimated', 'route-length', grid.evidence, 'low'),
      clearance: lengthValue(frame.units, APPROACH_RADIUS, 'estimated', 'route-length', grid.evidence, 'low'),
      waypoints: corners.reverse().map((i) => waypoint(grid.center(i))),
    },
  }
}
