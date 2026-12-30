/**
 * A room as a map draws it: one floor with straight sides and the walls round it, in place of the half metre tiles a walk
 * is counted in. The tiles say how much of a floor was seen, which matters while walking. Afterwards they read as a grid
 * of squares, so a saved room's plan is drawn from its outline (src/ui/fp/footprint.ts).
 *
 * The outline is the tiles' own, with the holes furniture leaves filled and its small steps taken out, pulled onto a wall
 * the phone measured where one runs along it. It is for looking at. Nothing is measured from it, and no area comes from it.
 *
 * DOM-free and Node-API-free (ADR 0002): tests/unit/node/room_outline.test.ts.
 */
import type { FootprintGrid, PlanXY } from '../capture/footprint-tiles.ts'

/** A wall on a plan, in tiles: x1, y1, x2, y2. */
export type PlanWall = readonly [number, number, number, number]

/** Floor set apart from the rest and smaller than this share of it is a glimpse through a door, not the room. */
const APART_SHARE = 0.2
/** A step in a side this deep, in tiles, with a side next to it no longer than STEP_RUN is the grid's, not the room's. */
const STEP_DEPTH = 1
const STEP_RUN = 2
/** A side is pulled onto a wall this near, in tiles, that runs along at least half of it. */
const WALL_REACH = 1.2
const WALL_COVER = 0.5

/** Turning by a quarter gives the same square room, so directions are compared at four times their angle. */
const QUARTER = Math.PI / 2

function filledCells(grid: FootprintGrid): boolean[] {
  const { cols, rows } = grid
  let cells = grid.tiles.map((tile) => tile === 'seen' || tile === 'little')
  const on = (from: readonly boolean[], c: number, r: number): boolean => c >= 0 && r >= 0 && c < cols && r < rows && from[r * cols + c]!
  const around = (from: readonly boolean[], c: number, r: number): number =>
    Number(on(from, c - 1, r)) + Number(on(from, c + 1, r)) + Number(on(from, c, r - 1)) + Number(on(from, c, r + 1))
  // Holes first: whatever the outside can't reach is under a table or a bed.
  const outside = new Set<number>()
  const queue: Array<[number, number]> = [[-1, -1]]
  const key = (c: number, r: number): number => (r + 1) * (cols + 2) + c + 1
  outside.add(key(-1, -1))
  while (queue.length > 0) {
    const [c, r] = queue.pop()!
    for (const [nc, nr] of [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]] as const) {
      if (nc < -1 || nr < -1 || nc > cols || nr > rows || outside.has(key(nc, nr)) || on(cells, nc, nr)) continue
      outside.add(key(nc, nr))
      queue.push([nc, nr])
    }
  }
  cells = cells.map((_, i) => !outside.has(key(i % cols, Math.floor(i / cols))))
  // Then a notch with floor on three sides, and last a single tile that sticks out.
  for (let pass = 0; pass < 4; pass++) cells = cells.map((cell, i) => cell || around(cells, i % cols, Math.floor(i / cols)) >= 3)
  if (cells.filter(Boolean).length > 4) cells = cells.map((cell, i) => cell && around(cells, i % cols, Math.floor(i / cols)) >= 2)
  return cells
}

/** The pieces of floor that touch along a side, with the specks left out. */
function pieces(cells: readonly boolean[], cols: number, rows: number): boolean[][] {
  const seen = new Set<number>()
  const found: number[][] = []
  cells.forEach((cell, start) => {
    if (!cell || seen.has(start)) return
    const piece: number[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length > 0) {
      const i = queue.pop()!
      piece.push(i)
      const c = i % cols
      const r = Math.floor(i / cols)
      for (const next of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
        if (next < 0 || !cells[next] || seen.has(next)) continue
        seen.add(next)
        queue.push(next)
      }
    }
    found.push(piece)
  })
  const most = Math.max(0, ...found.map((piece) => piece.length))
  return found.filter((piece) => piece.length >= most * APART_SHARE).map((piece) => {
    const mask = new Array<boolean>(cells.length).fill(false)
    for (const i of piece) mask[i] = true
    return mask
  })
}

/** Round a piece with no holes, clockwise on the page, at its corners only. */
function trace(cells: readonly boolean[], cols: number, rows: number): Array<[number, number]> {
  const on = (c: number, r: number): boolean => c >= 0 && r >= 0 && c < cols && r < rows && cells[r * cols + c]!
  const first = cells.indexOf(true)
  let x = first % cols
  let y = Math.floor(first / cols)
  const [startX, startY] = [x, y]
  let dx = 1
  let dy = 0
  const corners: Array<[number, number]> = [[x, y]]
  // Floor is kept on the right hand. At each crossing: right if there is none ahead of it, straight on, or left.
  for (let guard = 0; guard < 4 * (cols + 1) * (rows + 1); guard++) {
    x += dx
    y += dy
    if (x === startX && y === startY) break
    const ahead = (side: -1 | 1): boolean => {
      // The cell ahead on the left (-1) or right (1) of the way we face.
      const cx = x + (dx - side * dy - 1) / 2
      const cy = y + (dy + side * dx - 1) / 2
      return on(cx, cy)
    }
    if (!ahead(1)) {
      corners.push([x, y])
      ;[dx, dy] = [-dy, dx]
    } else if (ahead(-1)) {
      corners.push([x, y])
      ;[dx, dy] = [dy, -dx]
    }
  }
  return corners
}

/** Sides in turn, across and down: `at` is where a side stands and the corners are where it meets the ones beside it. */
interface Side { across: boolean, at: number }

const sidesOf = (corners: ReadonlyArray<readonly [number, number]>): Side[] =>
  corners.map(([x, y], i) => {
    const next = corners[(i + 1) % corners.length]!
    return next[1] === y ? { across: true, at: y } : { across: false, at: x }
  })

/** Where side `i` starts and ends, along itself. */
const reach = (sides: readonly Side[], i: number): [number, number] =>
  [sides[(i + sides.length - 1) % sides.length]!.at, sides[(i + 1) % sides.length]!.at]

/** Takes out sides of no length: the two they stood between are one side. */
function joined(from: readonly Side[]): Side[] {
  const sides = from.slice()
  for (let i = 0; i < sides.length && sides.length > 4; i++) {
    const [a, b] = reach(sides, i)
    if (Math.abs(a - b) > 1e-6) continue
    const gone = new Set([i, (i + 1) % sides.length])
    sides.splice(0, sides.length, ...sides.filter((_, at) => !gone.has(at)))
    i = -1
  }
  return sides
}

/** Takes out the steps a slanted or half seen side leaves on the grid, the smallest first. */
function withoutSteps(from: Side[]): Side[] {
  const sides = from.slice()
  const run = (i: number): number => { const [a, b] = reach(sides, i); return b - a }
  while (sides.length > 4) {
    let best: { step: number, short: number, length: number } | null = null
    for (let step = 0; step < sides.length; step++) {
      if (Math.abs(run(step)) > STEP_DEPTH) continue
      const before = (step + sides.length - 1) % sides.length
      const after = (step + 1) % sides.length
      // A step goes on the same way after it. One that turns back is the end of an alcove.
      if (Math.sign(run(before)) !== Math.sign(run(after))) continue
      const short = Math.abs(run(before)) <= Math.abs(run(after)) ? before : after
      const length = Math.abs(run(short))
      if (length <= STEP_RUN && (!best || length < best.length)) best = { step, short, length }
    }
    if (!best) break
    // The short side goes with the step, and its long neighbour runs on to the corner.
    const gone = new Set([best.step, best.short])
    const kept = sides.filter((_, i) => !gone.has(i))
    if (kept.length < 4) break
    sides.splice(0, sides.length, ...joined(kept))
  }
  return sides
}

/** Pulls each side onto the wall beside it, and the far sides back to where the points end. */
function onWalls(sides: readonly Side[], walls: readonly PlanWall[], grid: FootprintGrid, trim: PlanXY | undefined): Side[] {
  return sides.map((side, i) => {
    const [a, b] = reach(sides, i)
    const [from, to] = [Math.min(a, b), Math.max(a, b)]
    let best: { at: number, off: number } | null = null
    for (const [x1, y1, x2, y2] of walls) {
      const across = Math.abs(x2 - x1) >= Math.abs(y2 - y1)
      if (across !== side.across) continue
      const at = across ? (y1 + y2) / 2 : (x1 + x2) / 2
      const [w0, w1] = across ? [Math.min(x1, x2), Math.max(x1, x2)] : [Math.min(y1, y2), Math.max(y1, y2)]
      const off = Math.abs(at - side.at)
      if (off > WALL_REACH || Math.min(to, w1) - Math.max(from, w0) < (to - from) * WALL_COVER) continue
      if (!best || off < best.off) best = { at, off }
    }
    if (best) return { ...side, at: best.at }
    const far = side.across ? grid.rows : grid.cols
    const end = side.across ? trim?.[1] : trim?.[0]
    return end !== undefined && side.at === far && end > far - 1 && end < far ? { ...side, at: end } : side
  })
}

const cornersOf = (sides: readonly Side[]): PlanXY[] => sides.map((side, i) => {
  const before = sides[(i + sides.length - 1) % sides.length]!
  return side.across ? [before.at, side.at] as const : [side.at, before.at] as const
})

/**
 * The outline of a room's floor in tiles, one loop for each piece of it. `walls` are the ones the phone measured, on the
 * same tiles. `trim` is where the points end within the last column and row. None for a grid with no floor.
 */
export function outlineOfTiles(grid: FootprintGrid, options: { walls?: readonly PlanWall[], trim?: PlanXY } = {}): PlanXY[][] {
  const cells = filledCells(grid)
  return pieces(cells, grid.cols, grid.rows).map((piece) =>
    cornersOf(joined(onWalls(withoutSteps(sidesOf(trace(piece, grid.cols, grid.rows))), options.walls ?? [], grid, options.trim))))
}

/** A direction a room is square to, 0 to a quarter turn, and how far it can be believed, 0 to 1. */
export interface Squareness { angle: number, sure: number }

/** The direction most of the walls run in, by length. */
export function squareOfWalls(walls: readonly PlanWall[]): Squareness | null {
  let c = 0
  let s = 0
  let total = 0
  for (const [x1, y1, x2, y2] of walls) {
    const length = Math.hypot(x2 - x1, y2 - y1)
    const angle = 4 * Math.atan2(y2 - y1, x2 - x1)
    c += length * Math.cos(angle)
    s += length * Math.sin(angle)
    total += length
  }
  if (total < 1e-6) return null
  return { angle: ((Math.atan2(s, c) / 4) + QUARTER) % QUARTER, sure: Math.hypot(c, s) / total }
}

/** The steps tried for a cloud, in degrees, and the width a wall's points fall in. */
const SQUARE_STEP_DEG = 2
const SQUARE_BIN_M = 0.1
const SQUARE_POINTS = 6000
/** How much sharper the best direction must be than the ordinary one before a room is turned by it. */
const SQUARE_GAIN = 0.12

/**
 * The direction a cloud's walls run in: seen along a wall, its points fall in one line, so of all the directions the right
 * one has the sharpest lines. `points` are x, y, z triples. Null when no direction stands out, as in a round or open space.
 */
export function squareOfPoints(points: ArrayLike<number>): Squareness | null {
  const count = Math.floor(points.length / 3)
  if (count < 50) return null
  const step = Math.max(1, Math.floor(count / SQUARE_POINTS))
  const scores: number[] = []
  for (let deg = 0; deg < 90; deg += SQUARE_STEP_DEG) {
    const c = Math.cos(deg * Math.PI / 180)
    const s = Math.sin(deg * Math.PI / 180)
    let score = 0
    for (const along of [true, false]) {
      const bins = new Map<number, number>()
      for (let i = 0; i < count; i += step) {
        const x = points[i * 3]!
        const z = points[i * 3 + 2]!
        const bin = Math.floor((along ? x * c + z * s : z * c - x * s) / SQUARE_BIN_M)
        bins.set(bin, (bins.get(bin) ?? 0) + 1)
      }
      for (const n of bins.values()) score += n * n
    }
    scores.push(score)
  }
  const best = scores.indexOf(Math.max(...scores))
  const usual = scores.slice().sort((a, b) => a - b)[Math.floor(scores.length / 2)]!
  const gain = scores[best]! / usual - 1
  return gain < SQUARE_GAIN ? null : { angle: best * SQUARE_STEP_DEG * Math.PI / 180, sure: Math.min(1, gain) }
}

/**
 * The turn that stands these rooms square on the page: one turn for them all, so they keep their places, and never more
 * than an eighth, so what was up stays up. In radians. 0 when nothing says which way they run.
 */
export function squareTurn(rooms: ReadonlyArray<Squareness | null | undefined>): number {
  let c = 0
  let s = 0
  for (const room of rooms) {
    if (!room) continue
    c += room.sure * Math.cos(4 * room.angle)
    s += room.sure * Math.sin(4 * room.angle)
  }
  if (Math.hypot(c, s) < 1e-3) return 0
  const turn = Math.atan2(s, c) / 4
  return Math.abs(turn) < 0.01 ? 0 : turn
}

/** x and z once the plan is turned: a wall that ran at `turn` runs across the page. */
export function turned(x: number, z: number, turn: number): { x: number, z: number } {
  const c = Math.cos(turn)
  const s = Math.sin(turn)
  return { x: x * c + z * s, z: z * c - x * s }
}

/** Two pieces of a wall this near each other's line, in tiles, with a gap no longer than WALL_GAP, are one wall. */
const WALL_LINE = 0.4
const WALL_GAP = 1.2
/** A wall's end this near another wall's line is drawn up to it. */
const CORNER_REACH = 0.8
/** A wall within this of square is drawn square. */
const SQUARE_WITHIN = 12 * Math.PI / 180
/** A piece shorter than this that joins nothing isn't drawn. */
const WALL_MIN = 0.8

/**
 * The walls as a map draws them. A phone finds a wall in pieces, a few centimetres and degrees apart, so pieces of one wall
 * are joined, walls that are nearly square are made so, and corners meet. A slanted wall is left as it was measured.
 */
export function tidyWalls(walls: readonly PlanWall[]): PlanWall[] {
  interface Run { across: boolean, at: number, from: number, to: number }
  const slanted: PlanWall[] = []
  const runs: Run[] = []
  for (const wall of walls) {
    const [x1, y1, x2, y2] = wall
    const angle = Math.atan2(Math.abs(y2 - y1), Math.abs(x2 - x1))
    if (angle <= SQUARE_WITHIN) runs.push({ across: true, at: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2) })
    else if (QUARTER - angle <= SQUARE_WITHIN) runs.push({ across: false, at: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2) })
    else slanted.push(wall)
  }
  const whole: Run[] = []
  for (const run of runs.sort((a, b) => (b.to - b.from) - (a.to - a.from))) {
    const into = whole.find((other) => other.across === run.across && Math.abs(other.at - run.at) <= WALL_LINE &&
      run.from <= other.to + WALL_GAP && run.to >= other.from - WALL_GAP)
    if (into) {
      into.from = Math.min(into.from, run.from)
      into.to = Math.max(into.to, run.to)
    } else whole.push({ ...run })
  }
  const kept = whole.filter((run) => run.to - run.from >= WALL_MIN)
  for (const run of kept) {
    for (const other of kept) {
      if (other.across === run.across || run.at < other.from - CORNER_REACH || run.at > other.to + CORNER_REACH) continue
      if (Math.abs(run.from - other.at) <= CORNER_REACH) run.from = other.at
      else if (Math.abs(run.to - other.at) <= CORNER_REACH) run.to = other.at
    }
  }
  return [...kept.map(({ across, at, from, to }): PlanWall => (across ? [from, at, to, at] : [at, from, at, to])), ...slanted]
}
