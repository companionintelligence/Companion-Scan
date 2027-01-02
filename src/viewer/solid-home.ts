/**
 * The solid home: a clean 3D model of a scan drawn from its measured plan, not from its dots. Walls with a thickness that
 * meet at the corners, real openings with their doors and glass, a floor that reaches the walls, and a stand-in for each
 * piece of furniture (./solid-things.ts). There is no ceiling, so a person looks in from above.
 *
 * It needs the walls a phone's AR found and nothing else: no job, no trained splat. So a poor walk still gives a tidy home,
 * and what it lacks is missing and not made up. What was measured: where a wall runs, where an opening is and how high, and
 * the boxes RoomPlan and Quest measure. What is assumed, for every scan: walls are WALL_M thick and go from the floor to
 * the ceiling, and a door is shut. What is a guess is marked on its part (`guess`), so the editor and the file can say so.
 *
 * A phone finds a wall in pieces and calls the side of a sofa a wall too. The plan map of a room has the rules for that
 * (./room-outline.ts) and this uses the same ones.
 *
 * Everything is a box standing in the home's own axes: metres, y up, and x and z along the walls (`turn` from the scan's).
 * Pure: no three.js. ./solid-home-view.ts draws it. Tests: tests/unit/node/solid_home.test.ts.
 */
import { FOOTPRINT_TILE_M } from '../capture/footprint-tiles.ts'
import { openingInWall, squareOfWalls, squareTurn, standsAsWall, tidyWalls, turned, type PlanWall } from './room-outline.ts'
import type { PlanFileData, PlanPoint, ScanMapData } from './schematic-map.ts'
import { planPointOf, segmentOfOutline } from './schematic-map.ts'
import { standsAtWall, thingBoxes, thingKind, usualSize, type Size, type ThingKind, type Tone } from './solid-things.ts'

/** How thick a wall is drawn: an ordinary inside wall. A phone sees one face of it. */
export const WALL_M = 0.12
/** The ceiling when a scan found none and its walls don't say. */
const USUAL_CEILING_M = 2.4
/** A door and a window with no height of their own. */
const USUAL_DOOR_M = 2.03
const USUAL_WINDOW_M = [0.9, 2.1] as const
const SLAB_M = 0.1

/** A box in the home's axes: its centre, its sides along its own x, y and z, and how far it is turned about y. */
export interface SolidBox { x: number, y: number, z: number, w: number, h: number, d: number, turn: number, tone: Tone }

export interface SolidPart {
  kind: 'floor' | 'wall' | 'door' | 'window' | 'thing'
  /** "Wall 3", "Window 1", "sofa". */
  name: string
  boxes: SolidBox[]
  /** What of it wasn't measured. Absent when it was. */
  guess?: 'size' | 'height' | 'edges'
  /** A thing's own, as it was given. */
  key?: string
}

export interface SolidHome {
  /** How far the home's x and z are turned from the scan's, in radians. */
  turn: number
  floorY: number
  /** From the floor to the top of the walls. */
  height: number
  heightGuessed: boolean
  parts: SolidPart[]
}

/** A thing in the scan: where it is (the scan's frame, metres) and its box, when something measured one. */
export interface SeenThing {
  key: string
  label: string
  at: { x: number, y: number, z: number }
  /** A measured box: full sides and how far its x is turned from the scan's, about y. `at` is its middle. */
  box?: { size: Size, turn: number }
  /** A size worked out from a picture, which only says about how big it is. */
  about?: Size
}

export interface HomeInput {
  walls: Array<{ a: PlanPoint, b: PlanPoint, heights: readonly [number, number] | null }>
  openings: PlanFileData['openings']
  floors: PlanPoint[][]
  floorY: number | null
  ceilingY: number | null
}

const range = (outline: readonly { y: number }[]): readonly [number, number] => [Math.min(...outline.map((p) => p.y)), Math.max(...outline.map((p) => p.y))]
const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!

/** A ceiling is this far over the floor at least, and one this much over the lowest is a floor above. */
const LEAST_CEILING_M = 1.8
const SAME_STOREY_M = 1.2
/** Floors this near in height are one storey's: a sunken room, or a phone's drift. */
const SAME_FLOOR_M = 0.6

/** The height of this storey's ceiling: its lowest one, as no wall goes on past it, without a box round a pipe or a beam. */
function ceilingOf(planes: ReadonlyArray<{ y: number, area: number }>, floorY: number | null): number | null {
  const over = planes.filter(({ y }) => floorY === null || y - floorY >= LEAST_CEILING_M).sort((a, b) => a.y - b.y)
  const storey = over.filter(({ y }) => y - over[0]!.y < SAME_STOREY_M)
  const biggest = storey.reduce((most, { area }) => Math.max(most, area), 0)
  return storey.find(({ area }) => area >= biggest / 4)?.y ?? null
}

/**
 * What a home is drawn from: the planes the scan came with, with a floor-plan file for what those lack, as `scanPlan` does
 * for the flat plan. A file in the point cloud's own frame, or not in metres, can't be used.
 */
export function homeInput(data: ScanMapData, file: PlanFileData | null): HomeInput {
  const usable = file && file.frame === 'scan' && (file.units === 'm' || file.units === 'm-estimated') ? file : null
  const upright = (kind: string): Array<{ a: PlanPoint, b: PlanPoint, heights: readonly [number, number] }> => data.planes.flatMap((plane) => {
    const segment = plane.kind === kind ? segmentOfOutline(plane.outline.map(planPointOf)) : null
    return segment ? [{ a: segment[0], b: segment[1], heights: range(plane.outline) }] : []
  })
  const walls = upright('wall')
  const openings = (['door', 'window'] as const).flatMap((kind) => upright(kind).map((opening) => ({ ...opening, kind })))
  const flat = (kind: string): Array<{ loop: PlanPoint[], y: number, area: number }> => data.planes.filter((plane) => plane.kind === kind && plane.outline.length >= 3).map(({ outline }) => {
    const loop = outline.map(planPointOf)
    return { loop, y: outline.reduce((sum, p) => sum + p.y, 0) / outline.length, area: areaOf(loop.map(({ u, v }) => [u, v] as const)) }
  })
  // A walk up the stairs finds the floor of two storeys. The home is of the one with the most floor, in however many
  // pieces: `data.floorY` is the height between the two.
  const tracked = flat('floor')
  const areaIn = (planes: typeof tracked): number => planes.reduce((sum, { area }) => sum + area, 0)
  const storey = tracked.map(({ y }) => tracked.filter((one) => Math.abs(one.y - y) <= SAME_FLOOR_M)).reduce<typeof tracked>((most, one) => (areaIn(one) > areaIn(most) ? one : most), [])
  const floors = storey.map(({ loop }) => loop)
  const floorY = storey.length > 0 ? storey.reduce((sum, { y }) => sum + y, 0) / storey.length : data.floorY ?? usable?.floorY ?? null
  // A file has one ceiling for the whole scan, which over two storeys is the other one's or the height between them.
  const own = ceilingOf(flat('ceiling'), floorY)
  const given = usable?.ceilingY ?? null
  const ceilingY = storey.length === tracked.length ? given ?? own : own ?? (given !== null && floorY !== null && given - floorY >= LEAST_CEILING_M ? given : null)
  return {
    walls: walls.length > 0 || !usable ? walls : usable.walls.map(([a, b], i) => ({ a, b, heights: usable.wallHeights?.[i] ?? null })),
    // The file says which doorway has no door in it. The planes don't.
    openings: usable?.openings.length ? usable.openings : openings,
    floors: floors.length > 0 || !usable ? floors : usable.rooms,
    floorY,
    ceilingY,
  }
}

// ─── The floor ───────────────────────────────────────────────────────────────

/** The floor's squares. A home longer than MAX_CELLS of them has bigger ones. */
const CELL_M = 0.1
const MAX_CELLS = 400
/** The floor a phone tracked stops short of the walls: behind a sofa, under a shelf. It is filled out to a wall this near. */
const TO_WALL_M = 1
/** A patch smaller than this is a step or a rug's edge and no floor. */
const MIN_FLOOR_M2 = 0.3
/** A hole up to this size is under something. */
const HOLE_M2 = 6

interface FloorGrid {
  has(x: number, z: number): boolean
  /** The floor in as few rectangles as rows of squares make. */
  boxes(): Array<{ x: number, z: number, w: number, d: number }>
  /** Squares filled in over the ones tracked, as a share of them all. Those a wall stands on aren't counted. */
  filled: number
}

function areaOf(loop: ReadonlyArray<readonly [number, number]>): number {
  return Math.abs(loop.reduce((sum, [x, z], i) => { const [nx, nz] = loop[(i + 1) % loop.length]!; return sum + x * nz - nx * z }, 0)) / 2
}

function floorGrid(loops: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, walls: readonly PlanWall[]): FloorGrid | null {
  const found = loops.filter((loop) => areaOf(loop) >= MIN_FLOOR_M2)
  if (found.length === 0) return null
  const xs = [...found.flat().map(([x]) => x), ...walls.flatMap(([x1, , x2]) => [x1, x2])]
  const zs = [...found.flat().map(([, z]) => z), ...walls.flatMap(([, z1, , z2]) => [z1, z2])]
  const reduce = (values: readonly number[], pick: (a: number, b: number) => number): number => values.reduce((a, b) => pick(a, b))
  const [left, right, top, bottom] = [reduce(xs, Math.min), reduce(xs, Math.max), reduce(zs, Math.min), reduce(zs, Math.max)]
  const cell = Math.max(CELL_M, (right - left) / MAX_CELLS, (bottom - top) / MAX_CELLS)
  // One empty square all round, so what is outside is one piece.
  const [x0, z0] = [left - 2 * cell, top - 2 * cell]
  const cols = Math.ceil((right - left) / cell) + 4
  const rows = Math.ceil((bottom - top) / cell) + 4
  const cells = new Uint8Array(cols * rows)
  const at = (x: number, z: number): number => {
    const [col, row] = [Math.floor((x - x0) / cell), Math.floor((z - z0) / cell)]
    return col < 1 || row < 1 || col >= cols - 1 || row >= rows - 1 ? -1 : row * cols + col
  }
  for (const loop of found) {
    for (let row = 1; row < rows - 1; row++) {
      const z = z0 + (row + 0.5) * cell
      const cuts = loop.flatMap(([ax, az], i) => {
        const [bx, bz] = loop[(i + 1) % loop.length]!
        return az > z !== bz > z ? [ax + (bx - ax) * (z - az) / (bz - az)] : []
      }).sort((a, b) => a - b)
      for (let i = 0; i + 1 < cuts.length; i += 2) {
        for (let col = Math.ceil((cuts[i]! - x0) / cell - 0.5); col <= Math.floor((cuts[i + 1]! - x0) / cell - 0.5); col++) cells[row * cols + col] = 1
      }
    }
  }
  const tracked = cells.reduce((sum, on) => sum + on, 0)
  // Out to the walls: from each bit of wall, straight away from it on both sides, to the floor if it is near. Twice, as a
  // corner has floor beside it only once its two walls have.
  const underWalls = new Set<number>()
  for (let pass = 0; pass < 2; pass++) {
    const fill: number[] = []
    for (const [x1, z1, x2, z2] of walls) {
      const length = Math.hypot(x2 - x1, z2 - z1)
      const [ux, uz] = [(x2 - x1) / length, (z2 - z1) / length]
      for (let along = 0; along <= length; along += cell / 2) {
        const [px, pz] = [x1 + ux * along, z1 + uz * along]
        for (const side of [1, -1]) {
          const way: number[] = []
          for (let off = 0; off <= TO_WALL_M; off += cell / 2) {
            const index = at(px - uz * side * off, pz + ux * side * off)
            if (index < 0) break
            if (cells[index]) {
              fill.push(...way)
              break
            }
            if (off === 0) underWalls.add(index)
            way.push(index)
          }
        }
      }
    }
    for (const index of fill) cells[index] = 1
  }
  // What the floor closes in is floor too, unless it is as big as a yard.
  const seen = new Uint8Array(cells.length)
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] || seen[start]) continue
    const piece = [start]
    seen[start] = 1
    for (let i = 0; i < piece.length; i++) {
      const index = piece[i]!
      const col = index % cols
      for (const next of [col > 0 ? index - 1 : -1, col < cols - 1 ? index + 1 : -1, index - cols, index + cols]) {
        if (next < 0 || next >= cells.length || cells[next] || seen[next]) continue
        seen[next] = 1
        piece.push(next)
      }
    }
    if (piece[0] !== 0 && piece.length * cell * cell <= HOLE_M2) for (const index of piece) cells[index] = 1
  }
  const all = cells.reduce((sum, on) => sum + on, 0)
  return {
    has: (x, z) => { const index = at(x, z); return index >= 0 && cells[index] === 1 },
    filled: 1 - (tracked + [...underWalls].filter((index) => cells[index]).length) / all,
    boxes() {
      const open = new Map<string, { from: number, to: number, row: number, rows: number }>()
      const done: Array<{ from: number, to: number, row: number, rows: number }> = []
      for (let row = 0; row < rows; row++) {
        const runs = new Set<string>()
        for (let col = 0; col < cols; col++) {
          if (!cells[row * cols + col]) continue
          const from = col
          while (cells[row * cols + col + 1]) col++
          const key = `${from} ${col}`
          runs.add(key)
          const above = open.get(key)
          if (above) above.rows++
          else open.set(key, { from, to: col, row, rows: 1 })
        }
        for (const [key, run] of open) if (!runs.has(key)) { done.push(run); open.delete(key) }
      }
      return [...done, ...open.values()].map(({ from, to, row, rows: deep }) => ({
        x: x0 + (from + to + 1) / 2 * cell, z: z0 + (row + deep / 2) * cell, w: (to - from + 1) * cell, d: deep * cell,
      }))
    },
  }
}

// ─── Walls and what is in them ───────────────────────────────────────────────

/** A wall runs as far as there is floor this near it. What goes on past that was seen through a window or a door. */
const BESIDE_M = 0.35
/** A bit of wall shorter than this, once it is cut to the floor, is left out. */
const MIN_WALL_M = 0.4

function cutToFloor(wall: PlanWall, floor: FloorGrid | null): PlanWall | null {
  if (!floor) return wall
  const [x1, z1, x2, z2] = wall
  const length = Math.hypot(x2 - x1, z2 - z1)
  const [ux, uz] = [(x2 - x1) / length, (z2 - z1) / length]
  const steps = Math.max(1, Math.ceil(length / CELL_M))
  const beside = (i: number): boolean => [0, BESIDE_M, -BESIDE_M].some((off) => floor.has(x1 + ux * length * i / steps - uz * off, z1 + uz * length * i / steps + ux * off))
  let [first, last] = [0, steps]
  while (first <= steps && !beside(first)) first++
  while (last > first && !beside(last)) last--
  if (first === 0 && last === steps) return wall
  const [from, to] = [first / steps, last / steps]
  return (to - from) * length < MIN_WALL_M ? null : [x1 + (x2 - x1) * from, z1 + (z2 - z1) * from, x1 + (x2 - x1) * to, z1 + (z2 - z1) * to]
}

interface Hole { kind: 'door' | 'window', from: number, to: number, bottom: number, top: number, doorless: boolean, guessed: boolean }

/** A door or window by its size: a phone also calls the strip beside one a door, and the panel over it. */
const DOOR_WIDE_M = [0.5, 5] as const
const DOOR_TALL_M = 1.2
const DOOR_FROM_M = 0.6
const WINDOW_WIDE_M = 0.35
const WINDOW_TALL_M = 0.25
/** What is left of a wall at each side of an opening, and over a door. */
const JAMB_M = 0.06

type LaidOpening = { line: PlanWall } & Omit<HomeInput['openings'][number], 'a' | 'b'>

/** Whether it is one of this storey: a scan can hold the stairs and what was seen up or down them. */
function isOpening({ kind, line: [x1, z1, x2, z2], heights }: LaidOpening, floorY: number, height: number): boolean {
  const wide = Math.hypot(x2 - x1, z2 - z1)
  const tall = heights ? Math.min(heights[1], floorY + height) - Math.max(heights[0], floorY) : Infinity
  return kind === 'door'
    ? wide >= DOOR_WIDE_M[0] && wide <= DOOR_WIDE_M[1] && tall >= DOOR_TALL_M && (!heights || heights[0] - floorY <= DOOR_FROM_M)
    : wide >= WINDOW_WIDE_M && tall >= WINDOW_TALL_M
}

const inTiles = (line: PlanWall): PlanWall => line.map((n) => n / FOOTPRINT_TILE_M) as unknown as PlanWall
const lengthOf = ([x1, z1, x2, z2]: PlanWall): number => Math.hypot(x2 - x1, z2 - z1)

/** A wall goes on through a door this near its line and its end. */
const DOOR_LINE_M = 0.25
const DOOR_GAP_M = 0.8

/**
 * The walls with the bits only their openings show. A phone finds no wall where there is glass or a way through, so a window
 * is often in a gap. A window is in a wall by what it is. A door counts where a wall runs up to it: one that stood open was
 * seen as its leaf, out in the room. One that lies in a wall already adds nothing, and one over the end of a wall, or over
 * where two pieces of it meet, makes them one wall.
 */
function withOpenings(walls: readonly PlanWall[], openings: readonly LaidOpening[]): PlanWall[] {
  const all = [...walls]
  const runsTo = ([x1, z1, x2, z2]: PlanWall): boolean => {
    const width = Math.hypot(x2 - x1, z2 - z1)
    return all.some(([ax, az, bx, bz]) => {
      const length = Math.hypot(bx - ax, bz - az)
      const [ux, uz] = [(bx - ax) / length, (bz - az) / length]
      const off = (x: number, z: number): number => Math.abs((z - az) * ux - (x - ax) * uz)
      const along = [(x1 - ax) * ux + (z1 - az) * uz, (x2 - ax) * ux + (z2 - az) * uz].sort((a, b) => a - b)
      return Math.max(off(x1, z1), off(x2, z2)) <= DOOR_LINE_M + width * 0.1 && along[0]! <= length + DOOR_GAP_M && along[1]! >= -DOOR_GAP_M
    })
  }
  const inWall = (line: PlanWall): boolean => {
    const fitted = openingInWall(inTiles(line), all.map(inTiles))
    return fitted !== null && lengthOf(fitted) >= lengthOf(inTiles(line)) * 0.9
  }
  for (const { kind, line } of openings) {
    if (inWall(line) || (kind === 'door' && !runsTo(line))) continue
    const pieces = all.filter((wall) => { const on = onLine(line, wall); return on !== null && on[0] <= lengthOf(wall) + JAMB_M && on[1] >= -JAMB_M })
    const longest = pieces.reduce<PlanWall | null>((most, wall) => (most && lengthOf(most) >= lengthOf(wall) ? most : wall), null)
    if (!longest) { all.push(line); continue }
    const one = pieces.filter((wall) => onLine(wall, longest))
    const ends = [line, ...one].flatMap((wall) => onLine(wall, longest) ?? [])
    const [x1, z1, x2, z2] = longest
    const [ux, uz] = [(x2 - x1) / lengthOf(longest), (z2 - z1) / lengthOf(longest)]
    const [from, to] = [Math.min(...ends), Math.max(...ends)]
    all.splice(0, all.length, ...all.filter((wall) => !one.includes(wall)), [x1 + ux * from, z1 + uz * from, x1 + ux * to, z1 + uz * to])
  }
  return all
}

/** Where a line runs along a wall, from the wall's start. Null when it isn't on the wall's own line. */
function onLine([x1, z1, x2, z2]: PlanWall, wall: PlanWall): readonly [number, number] | null {
  const [ax, az, bx, bz] = wall
  const [ux, uz] = [(bx - ax) / lengthOf(wall), (bz - az) / lengthOf(wall)]
  const width = Math.hypot(x2 - x1, z2 - z1)
  const off = (x: number, z: number): number => Math.abs((z - az) * ux - (x - ax) * uz)
  if (Math.max(off(x1, z1), off(x2, z2)) > DOOR_LINE_M || Math.abs(ux * (z2 - z1) - uz * (x2 - x1)) > width * 0.26) return null
  const along = [(x1 - ax) * ux + (z1 - az) * uz, (x2 - ax) * ux + (z2 - az) * uz]
  return [Math.min(...along), Math.max(...along)]
}

/** The openings of each wall, along it and up from the floor. Two of a kind that run into each other are one. A window that runs into a door is what is beside the door. */
function holesIn(walls: readonly PlanWall[], openings: readonly LaidOpening[], floorY: number, height: number): Hole[][] {
  const holes: Hole[][] = walls.map(() => [])
  const tiled = walls.map(inTiles)
  for (const { kind, line, heights, doorless } of openings) {
    const fitted = openingInWall(inTiles(line), tiled)
    if (!fitted) continue
    const [ax, az, bx, bz] = fitted.map((n) => n * FOOTPRINT_TILE_M) as [number, number, number, number]
    // openingInWall gives the line on the wall and not which wall it is.
    const index = walls.findIndex(([x1, z1, x2, z2]) => {
      const length = Math.hypot(x2 - x1, z2 - z1)
      return Math.abs(Math.hypot(ax - x1, az - z1) + Math.hypot(ax - x2, az - z2) - length) < 1e-6 && Math.abs(Math.hypot(bx - x1, bz - z1) + Math.hypot(bx - x2, bz - z2) - length) < 1e-6
    })
    if (index < 0) continue
    const [x1, z1, x2, z2] = walls[index]!
    const length = Math.hypot(x2 - x1, z2 - z1)
    const from = Math.max(JAMB_M, Math.hypot(ax - x1, az - z1))
    const to = Math.min(length - JAMB_M, Math.hypot(bx - x1, bz - z1))
    const wide = to - from
    const [low, high] = heights ? [heights[0] - floorY, heights[1] - floorY] : [0, 0]
    if (kind === 'door') {
      if (wide < DOOR_WIDE_M[0]) continue
      // One seen only in part is as tall as a door.
      const top = Math.min(heights ? Math.max(high, 1.9) : USUAL_DOOR_M, height - JAMB_M)
      holes[index]!.push({ kind, from, to, bottom: 0, top, doorless: doorless === true, guessed: !heights })
    } else {
      const [bottom, top] = heights ? [Math.max(0.05, low), Math.min(high, height - JAMB_M)] : [USUAL_WINDOW_M[0], Math.min(USUAL_WINDOW_M[1], height - JAMB_M)]
      if (wide < WINDOW_WIDE_M || top - bottom < WINDOW_TALL_M) continue
      holes[index]!.push({ kind, from, to, bottom, top, doorless: false, guessed: !heights })
    }
  }
  return holes.map((found) => {
    const kept: Hole[] = []
    for (const hole of found.sort((a, b) => Number(b.kind === 'door') - Number(a.kind === 'door') || (b.to - b.from) - (a.to - a.from))) {
      const whole = hole.to - hole.from
      for (const door of hole.kind === 'window' ? kept : []) {
        if (door.kind !== 'door' || hole.from >= door.to + JAMB_M || hole.to <= door.from - JAMB_M) continue
        if (door.from - hole.from > hole.to - door.to) hole.to = door.from - JAMB_M
        else hole.from = door.to + JAMB_M
      }
      // Most of it is the door: the glass in it, seen as a window too.
      if (hole.to - hole.from < Math.max(whole / 2, hole.kind === 'window' ? WINDOW_WIDE_M : 0)) continue
      const over = kept.find((other) => hole.from < other.to + JAMB_M && hole.to > other.from - JAMB_M)
      if (!over) kept.push(hole)
      else if (over.kind === hole.kind) {
        over.from = Math.min(over.from, hole.from)
        over.to = Math.max(over.to, hole.to)
        over.bottom = Math.min(over.bottom, hole.bottom)
        over.top = Math.max(over.top, hole.top)
      }
    }
    return kept.sort((a, b) => a.from - b.from)
  })
}

/** Whether an end of a wall stands on another wall, so the two fill their corner. */
function meets(x: number, z: number, self: number, walls: readonly PlanWall[]): boolean {
  return walls.some(([x1, z1, x2, z2], i) => {
    if (i === self) return false
    const length = Math.hypot(x2 - x1, z2 - z1)
    const along = ((x - x1) * (x2 - x1) + (z - z1) * (z2 - z1)) / length
    const off = Math.abs((x - x1) * (z2 - z1) - (z - z1) * (x2 - x1)) / length
    return off < WALL_M / 2 && along > -WALL_M / 2 && along < length + WALL_M / 2
  })
}

/** A leaf no wider than this is one door. A wider opening has as many as it takes. */
const LEAF_M = 1.25
const FRAME_M = 0.05

function wallParts(walls: readonly PlanWall[], holes: readonly Hole[][], height: number, heightGuessed: boolean): SolidPart[] {
  const parts: SolidPart[] = []
  const counts = { door: 0, window: 0 }
  walls.forEach(([x1, z1, x2, z2], index) => {
    const length = Math.hypot(x2 - x1, z2 - z1)
    const [ux, uz] = [(x2 - x1) / length, (z2 - z1) / length]
    const turn = Math.atan2(-uz, ux)
    const box = (from: number, to: number, bottom: number, top: number, d: number, tone: Tone): SolidBox => ({
      x: x1 + ux * (from + to) / 2, y: (bottom + top) / 2, z: z1 + uz * (from + to) / 2, w: to - from, h: top - bottom, d, turn, tone,
    })
    const boxes: SolidBox[] = []
    let from = meets(x1, z1, index, walls) ? -WALL_M / 2 : 0
    const end = meets(x2, z2, index, walls) ? length + WALL_M / 2 : length
    for (const hole of holes[index]!) {
      if (hole.from > from) boxes.push(box(from, hole.from, 0, height, WALL_M, 'wall'))
      if (hole.bottom > 0) boxes.push(box(hole.from, hole.to, 0, hole.bottom, WALL_M, 'wall'))
      if (hole.top < height) boxes.push(box(hole.from, hole.to, hole.top, height, WALL_M, 'wall'))
      from = hole.to
    }
    if (end > from) boxes.push(box(from, end, 0, height, WALL_M, 'wall'))
    parts.push({ kind: 'wall', name: `Wall ${index + 1}`, boxes, ...(heightGuessed ? { guess: 'height' as const } : {}) })
    for (const hole of holes[index]!) {
      const { kind, bottom, top } = hole
      const inner = { from: hole.from + FRAME_M, to: hole.to - FRAME_M, top: top - FRAME_M, bottom: kind === 'window' ? bottom + FRAME_M : 0 }
      const deep = WALL_M + 0.02
      const frame = [
        box(hole.from, inner.from, bottom, top, deep, 'trim'), box(inner.to, hole.to, bottom, top, deep, 'trim'), box(inner.from, inner.to, inner.top, top, deep, 'trim'),
        ...(kind === 'window' ? [box(inner.from, inner.to, bottom, inner.bottom, deep, 'trim')] : []),
      ]
      const leaves = Math.ceil((inner.to - inner.from) / LEAF_M)
      const leaf = (i: number): readonly [number, number] => [inner.from + (inner.to - inner.from) * i / leaves + 0.005, inner.from + (inner.to - inner.from) * (i + 1) / leaves - 0.005]
      const fill = kind === 'window' ? [box(inner.from, inner.to, inner.bottom, inner.top, 0.02, 'glass')]
        : hole.doorless ? [] : Array.from({ length: leaves }, (_, i) => box(...leaf(i), 0.01, inner.top - 0.005, 0.045, 'door'))
      const word = kind === 'window' ? 'Window' : hole.doorless ? 'Doorway' : 'Door'
      parts.push({ kind, name: `${word} ${++counts[kind]}`, boxes: [...frame, ...fill], ...(hole.guessed ? { guess: 'height' as const } : {}) })
    }
  })
  return parts
}

// ─── Things ──────────────────────────────────────────────────────────────────

/** Two stand-ins that share more than this of the smaller one's floor are one thing seen twice, or a sink in its counter. */
const SAME_SPOT = 0.2
/** A guessed thing that would run into a wall is made shorter, to this share of its width at most. */
const LEAST_WIDE = 0.6
/** A thing that stands at a wall is put against one this near, and turned to face away from it. */
const AT_WALL_M = 1.2
/** A cupboard whose middle is over this hangs on the wall. */
const HANGS_OVER_M = 1.3
/** A size from a picture is kept within this much of the ordinary one. */
const ABOUT = [0.7, 1.5] as const
/** One bigger than this, in any way, was measured wrong, or is the room. */
const MAX_THING_M = 6

interface Stood { thing: SeenThing, kind: ThingKind, size: Size, x: number, y: number, z: number, turn: number, guessed: boolean }

interface Nearest { off: number, side: 1 | -1, x: number, z: number, ux: number, uz: number, along: number, length: number }

function nearestWall(x: number, z: number, walls: readonly PlanWall[]): Nearest | null {
  let best: Nearest | null = null
  for (const [x1, z1, x2, z2] of walls) {
    const length = Math.hypot(x2 - x1, z2 - z1)
    const [ux, uz] = [(x2 - x1) / length, (z2 - z1) / length]
    const along = (x - x1) * ux + (z - z1) * uz
    if (along < -0.3 || along > length + 0.3) continue
    const off = (z - z1) * ux - (x - x1) * uz
    if (!best || Math.abs(off) < best.off) best = { off: Math.abs(off), side: off < 0 ? -1 : 1, x: x1, z: z1, ux, uz, along, length }
  }
  return best
}

/** How far a stand-in reaches along the home's x and z. */
const reach = ({ size: [w, , d], turn }: Pick<Stood, 'size' | 'turn'>): readonly [number, number] => {
  const [c, s] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))]
  return [(w * c + d * s) / 2, (w * s + d * c) / 2]
}

function shared(a: Stood, b: Stood): number {
  if (a.y + a.size[1] <= b.y + 0.05 || b.y + b.size[1] <= a.y + 0.05) return 0
  const [[aw, ad], [bw, bd]] = [reach(a), reach(b)]
  const x = Math.min(a.x + aw, b.x + bw) - Math.max(a.x - aw, b.x - bw)
  const z = Math.min(a.z + ad, b.z + bd) - Math.max(a.z - ad, b.z - bd)
  return x <= 0 || z <= 0 ? 0 : x * z / (4 * Math.min(aw * ad, bw * bd))
}
/** A chair is pushed in under its table. */
const goesUnder = (a: ThingKind, b: ThingKind): boolean => a === 'chair' && (b === 'table' || b === 'desk' || b === 'counter')

function standThing(thing: SeenThing, turn: number, floorY: number, height: number, walls: readonly PlanWall[], floor: FloorGrid | null): Stood | null {
  const measured = thing.box !== undefined
  let kind = thingKind(thing.label, measured)
  if (!kind) return null
  const at = turned(thing.at.x, thing.at.z, turn)
  const up = thing.at.y - floorY
  const near = nearestWall(at.x, at.z, walls)
  if (thing.box) {
    const [w, h, d] = thing.box.size
    if (![w, h, d].every((side) => side > 0.01 && side <= MAX_THING_M)) return null
    // On another floor.
    if (up + h / 2 <= 0.05 || up - h / 2 >= height) return null
    const own = thing.box.turn + turn
    // A box says nothing of its front. What stands at a wall has its back to the nearest; a bed has its head there.
    const quarter = Math.PI / 2
    const ways = [0, 1, 2, 3].map((i) => ({ turn: own + i * quarter, size: (i % 2 ? [d, h, w] : [w, h, d]) as Size }))
      .filter(({ size }) => (kind === 'bed' ? size[2] >= size[0] - 0.01 : kind === 'sofa' ? size[0] >= size[2] - 0.01 : true))
    const back = (way: { turn: number, size: Size }): number => nearestWall(at.x - Math.sin(way.turn) * way.size[2] / 2, at.z - Math.cos(way.turn) * way.size[2] / 2, walls)?.off ?? Infinity
    const way = standsAtWall(kind) ? ways.reduce((best, next) => (back(next) < back(best) - 0.02 ? next : best)) : ways[0]!
    return { thing, kind, size: way.size, x: at.x, y: Math.max(0, up - h / 2), z: at.z, turn: way.turn, guessed: false }
  }
  // Seen through a window, in a mirror or on another floor: there is no floor here for it to stand on.
  if ((floor && !floor.has(at.x, at.z)) || up < -0.3 || up > height) return null
  if (kind === 'cabinet' && up > HANGS_OVER_M) kind = 'wallCabinet'
  const usual = usualSize(kind)!
  const size = usual.map((side, i) => (thing.about ? Math.min(Math.max(thing.about[i]!, side * ABOUT[0]), side * ABOUT[1]) : side)) as unknown as Size
  const stood: Stood = { thing, kind, size, x: at.x, y: kind === 'wallCabinet' ? Math.min(Math.max(up - size[1] / 2, 1.3), height - size[1]) : 0, z: at.z, turn: 0, guessed: true }
  const backed = near && standsAtWall(kind) && near.off <= AT_WALL_M ? atWall(stood, near, walls) : 'free'
  return backed === 'free' ? inTheOpen(stood, walls) : backed
}

/**
 * With its back to the wall it was seen at. What was seen is the front of it, so its middle is worked out from the wall. It
 * stays within the wall's ends and short of any wall that meets this one. Null when that leaves no room for it, and 'free'
 * when a wall across from this one does.
 */
function atWall(stood: Stood, near: Nearest, walls: readonly PlanWall[]): Stood | 'free' | null {
  const { size } = stood
  const out = WALL_M / 2 + size[2] / 2 + 0.01
  const [nx, nz] = [-near.uz * near.side, near.ux * near.side]
  let [from, to] = [0, near.length]
  for (const [x1, z1, x2, z2] of walls) {
    const on = (x: number, z: number): readonly [number, number] => [(x - near.x) * near.ux + (z - near.z) * near.uz, (x - near.x) * nx + (z - near.z) * nz]
    const [[a1, o1], [a2, o2]] = [on(x1, z1), on(x2, z2)]
    if (Math.max(o1, o2) < WALL_M || Math.min(o1, o2) > out + size[2] / 2 + WALL_M / 2) continue
    if (Math.min(a1, a2) > near.along) to = Math.min(to, Math.min(a1, a2) - WALL_M / 2)
    else if (Math.max(a1, a2) < near.along) from = Math.max(from, Math.max(a1, a2) + WALL_M / 2)
    else return 'free'
  }
  if (to - from < size[0] * LEAST_WIDE) return null
  const wide = Math.min(size[0], to - from)
  const along = Math.min(Math.max(near.along, from + wide / 2), to - wide / 2)
  return {
    ...stood, size: [wide, size[1], size[2]], turn: Math.atan2(nx, nz),
    x: near.x + near.ux * along + nx * out, z: near.z + near.uz * along + nz * out,
  }
}

/** In a sharp corner each wall pushes a thing some of the way back into the other, less each time. */
const SETTLES = 12
const TOUCHES_M = 0.005

/** Where it was seen, out of every wall on the side it was seen on. Turned a quarter when it only fits so, and null when it fits neither way. */
function inTheOpen(stood: Stood, walls: readonly PlanWall[]): Stood | null {
  for (const turn of [0, Math.PI / 2]) {
    const [rx, rz] = reach({ size: stood.size, turn })
    let { x, z } = stood
    // Out of one wall can be into the next, so they are gone over again until it is in none.
    for (let pass = 0; pass < SETTLES; pass++) {
      let moved = false
      for (const wall of walls) {
        const by = nearestWall(stood.x, stood.z, [wall])
        if (!by) continue
        const off = ((z - by.z) * by.ux - (x - by.x) * by.uz) * by.side
        const inside = WALL_M / 2 + Math.abs(by.uz) * rx + Math.abs(by.ux) * rz - off
        if (inside <= TOUCHES_M) continue
        x -= by.uz * by.side * inside
        z += by.ux * by.side * inside
        moved = true
      }
      if (!moved) return { ...stood, x, z, turn }
    }
  }
  return null
}

function thingParts(things: readonly SeenThing[], turn: number, floorY: number, height: number, walls: readonly PlanWall[], floor: FloorGrid | null): SolidPart[] {
  const stood = things.flatMap((thing) => standThing(thing, turn, floorY, height, walls, floor) ?? [])
    // Measured first, then the big before the small, so of two in one spot the better known one stays.
    .sort((a, b) => Number(a.guessed) - Number(b.guessed) || b.size[0] * b.size[2] - a.size[0] * a.size[2])
  const kept: Stood[] = []
  for (const one of stood) {
    if (one.guessed && kept.some((other) => shared(one, other) > SAME_SPOT && !goesUnder(one.kind, other.kind))) continue
    kept.push(one)
  }
  return kept.map(({ thing, kind, size, x, y, z, turn: facing, guessed }) => ({
    kind: 'thing',
    name: thing.label,
    key: thing.key,
    boxes: thingBoxes(kind, size).map((box) => {
      const at = turned(box.x, box.z, facing)
      return { ...box, x: x + at.x, y: y + box.y, z: z + at.z, turn: facing }
    }),
    ...(guessed ? { guess: 'size' as const } : {}),
  }))
}

// ─── The home ────────────────────────────────────────────────────────────────

/** Null when the scan has no walls to build with: a floor alone is no home. */
export function solidHome(input: HomeInput, things: readonly SeenThing[] = []): SolidHome | null {
  const floorY = input.floorY ?? (input.walls.some(({ heights }) => heights) ? Math.min(...input.walls.flatMap(({ heights }) => (heights ? [heights[0]] : []))) : null)
  if (floorY === null) return null
  const standing = input.walls.filter(({ heights }) => standsAsWall(heights, floorY, input.ceilingY))
  const tops = standing.flatMap(({ heights }) => (heights ? [heights[1] - floorY] : [])).filter((top) => top >= 1.8 && top <= 4)
  const found = input.ceilingY === null ? null : input.ceilingY - floorY
  const sure = found !== null && found >= 1.8 && found <= 6
  const height = sure ? found : tops.length > 0 ? middle(tops) : USUAL_CEILING_M

  const line = ({ a, b }: { a: PlanPoint, b: PlanPoint }): PlanWall => [a.u, -a.v, b.u, -b.v]
  const turn = squareTurn([squareOfWalls(standing.map(line))])
  const spot = ({ u, v }: PlanPoint): readonly [number, number] => { const at = turned(u, -v, turn); return [at.x, at.z] }
  const square = ({ a, b }: { a: PlanPoint, b: PlanPoint }): PlanWall => [...spot(a), ...spot(b)]
  const scaled = (wall: PlanWall, by: number): PlanWall => wall.map((n) => n * by) as unknown as PlanWall
  const openings = input.openings.map(({ a, b, ...rest }) => ({ ...rest, line: square({ a, b }) })).filter((opening) => isOpening(opening, floorY, height))
  const tidy = tidyWalls(withOpenings(standing.map(square), openings).map((wall) => scaled(wall, 1 / FOOTPRINT_TILE_M))).map((wall) => scaled(wall, FOOTPRINT_TILE_M))
  const floor = floorGrid(input.floors.map((loop) => loop.map(spot)), tidy)
  const walls = tidy.map((wall) => cutToFloor(wall, floor)).filter((wall) => wall !== null)
  if (walls.length === 0) return null
  const holes = holesIn(walls, openings, floorY, height)
  const slab: SolidPart[] = floor ? [{
    kind: 'floor', name: 'Floor',
    boxes: floor.boxes().map((box) => ({ ...box, y: -SLAB_M / 2, h: SLAB_M, turn: 0, tone: 'floor' })),
    ...(floor.filled > 0.02 ? { guess: 'edges' as const } : {}),
  }] : []
  return {
    turn, floorY, height, heightGuessed: !sure,
    parts: [...slab, ...wallParts(walls, holes, height, !sure), ...thingParts(things, turn, floorY, height, walls, floor)],
  }
}

/** What a person is told of it: what it is made of, and what of that is a guess. */
export function solidHomeText(homes: readonly SolidHome[]): string {
  const parts = homes.flatMap((home) => home.parts)
  const count = (kind: SolidPart['kind'], one: string, many: string): string[] => {
    const n = parts.filter((part) => part.kind === kind).length
    return n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]
  }
  const all = [...count('wall', 'wall', 'walls'), ...count('door', 'door', 'doors'), ...count('window', 'window', 'windows'), ...count('thing', 'thing', 'things')]
  const guessed = parts.filter(({ kind, guess }) => kind === 'thing' && guess).length
  const things = parts.filter(({ kind }) => kind === 'thing').length
  return [
    `Drawn from the measured plan: ${all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0] ?? 'nothing'}.`,
    guessed === 0 ? '' : guessed === things ? 'The furniture\'s sizes are guesses.' : `The sizes of ${guessed} things are guesses: those are paler.`,
    homes.some(({ heightGuessed }) => heightGuessed) ? 'The ceiling\'s height is a guess.' : '',
  ].filter(Boolean).join(' ')
}
