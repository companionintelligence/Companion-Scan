/**
 * The footprint's tiles, filled from a live walk (wave 29, docs/factory/29-footprint-redesign/0006).
 *
 * A fixed 50 cm grid laid on the floor in the walk's own frame: its origin is where the phone stood as the walk began
 * and up is the way it faced then, flattened onto the floor. The map never turns; only the arrow does. A tile is
 *
 * - seen when it was in the camera's view within 4 m for 2 s or more in all, with surface points over it;
 * - seen a little when it was in view but is under those thresholds;
 * - not seen yet (an outline) when it is a hole inside the seen floor, an open edge of it with no wall between or the
 *   floor under you. Where a wall closes an edge nothing is drawn.
 *
 * It fills from the floor plane, the camera's view and the points, not from raw feature counts, so plain carpet still
 * fills. It reads only what the walk already records (ADR 0001): the camera the AR providers publish (`RayCamera`),
 * the point cloud's ground estimate (`GroundReading`), the points `PointCloud.add()` inserted and wall segments as
 * `segmentOfOutline` makes them from a vertical plane. It is only a picture: nothing here feeds the verdict, which
 * stays the scan summary's status. The thresholds are a starting point, to tune on the Fold7 and an iPhone.
 */
import type { GroundReading, RayCamera } from '../ar/ground-gate.ts'
import type { Pose } from '../ar/provider.ts'
import { conjugateQuat, rotateVectorByQuat } from '../shared/pose-math.ts'

/** One tile's side, in metres. */
export const FOOTPRINT_TILE_M = 0.5
/** How far from the camera a tile may be and still count as in view, in metres. */
export const FOOTPRINT_VIEW_MAX_M = 4
/** How long a tile must have been in view in all to be seen, in seconds. */
export const FOOTPRINT_SEEN_SECONDS = 2
/** How many surface points a tile needs over it to be seen. */
export const FOOTPRINT_SEEN_MIN_POINTS = 1
/** A point this far under the floor or more is noise, not a surface over a tile, in metres. */
export const FOOTPRINT_POINT_BELOW_FLOOR_M = 0.15
/** The walked path keeps a point each time the phone has moved this far on the floor, in metres. */
export const FOOTPRINT_PATH_STEP_M = 0.1
/** The longest one observation counts for, in seconds, so a stalled frame loop is not time in view. */
export const FOOTPRINT_MAX_TICK_S = 0.25
/** How far from you an outlined tile may be and still count toward a gap, in tiles. */
export const FOOTPRINT_GAP_RANGE_TILES = 5
/** The fewest outlined tiles one way that make a gap worth naming (the design's "two tiles or more"). */
export const FOOTPRINT_GAP_MIN_TILES = 2

export type TileState = 'seen' | 'little' | 'unseen'
export type GapDirection = 'ahead' | 'right' | 'behind' | 'left'

/** A point on the plan, in tiles: x to the right, y down. Up is the way the phone faced as the walk began. */
export type PlanXY = readonly [number, number]

/** You on the plan: where you stand in tiles and the way the phone faces, as a unit vector on the plan. */
export interface PlanYou {
  x: number
  y: number
  heading: PlanXY
}

/**
 * A footprint's grid: what the drawing needs from a walk. Tile (c, r) is `tiles[r * cols + c]`, null where nothing
 * is drawn. The path and you are in the grid's own tiles.
 */
export interface FootprintGrid {
  cols: number
  rows: number
  tiles: ReadonlyArray<TileState | null>
  path?: ReadonlyArray<PlanXY>
  you?: PlanYou | null
}

/** The walk's frame on the floor: its origin and the way up points, as a unit vector in the session's x and z. */
export interface WalkFrame {
  originX: number
  originZ: number
  upX: number
  upZ: number
}

/** A wall on the floor, from one end to the other, in the session's x and z (metres). */
export type WallSegment = readonly [{ x: number, z: number }, { x: number, z: number }]

const finite = (...values: number[]): boolean => values.every(Number.isFinite)

/**
 * The way a pose faces, flattened onto the floor, as a unit vector in x and z. A phone held flat over the floor faces
 * the way the top of its screen points. Null when neither says.
 */
export function flatHeading(rotation: Pose['rotation']): { x: number, z: number } | null {
  if (!finite(rotation.x, rotation.y, rotation.z, rotation.w) || !(Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) > 1e-9)) {
    return null
  }
  for (const axis of [{ x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }]) {
    const v = rotateVectorByQuat(rotation, axis)
    const len = Math.hypot(v.x, v.z)
    if (len > 0.2) return { x: v.x / len, z: v.z / len }
  }
  return null
}

/** The walk's frame from the pose it began with, or null when the pose can't say which way is up. */
export function walkFrameFrom(pose: Pose): WalkFrame | null {
  const { x, z } = pose.position
  if (!finite(x, z)) return null
  const up = flatHeading(pose.rotation)
  if (!up) return null
  return { originX: x, originZ: z, upX: up.x, upZ: up.z }
}

/** A point on the floor in the session's x and z, on the plan in tiles. */
export function toPlan(frame: WalkFrame, x: number, z: number): [number, number] {
  const dx = x - frame.originX
  const dz = z - frame.originZ
  const ahead = dx * frame.upX + dz * frame.upZ
  const right = -dx * frame.upZ + dz * frame.upX
  return [right / FOOTPRINT_TILE_M, -ahead / FOOTPRINT_TILE_M]
}

/** A point on the plan in tiles, on the floor in the session's x and z. */
export function fromPlan(frame: WalkFrame, px: number, py: number): { x: number, z: number } {
  const right = px * FOOTPRINT_TILE_M
  const ahead = -py * FOOTPRINT_TILE_M
  return {
    x: frame.originX + ahead * frame.upX - right * frame.upZ,
    z: frame.originZ + ahead * frame.upZ + right * frame.upX,
  }
}

/** A direction on the floor in x and z, on the plan. */
function headingOnPlan(frame: WalkFrame, dir: { x: number, z: number }): [number, number] {
  return [-dir.x * frame.upZ + dir.z * frame.upX, -(dir.x * frame.upX + dir.z * frame.upZ)]
}

/** The floor's height the tiles fill from: the ground estimate once it is locked and not a fallback, else none. */
export function footprintFloorY(ground: GroundReading | null | undefined): number | null {
  if (!ground || !ground.locked || ground.fallback === true || !Number.isFinite(ground.y)) return null
  return ground.y
}

/** Whether segment a-b crosses segment c-d (touching counts). */
function crosses(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px))
  const d1 = side(cx, cy, dx, dy, ax, ay)
  const d2 = side(cx, cy, dx, dy, bx, by)
  const d3 = side(ax, ay, bx, by, cx, cy)
  const d4 = side(ax, ay, bx, by, dx, dy)
  if (d1 * d2 > 0 || d3 * d4 > 0) return false
  if (d1 === 0 && d2 === 0) {
    // Collinear: they cross only where their extents meet.
    return Math.max(ax, bx) >= Math.min(cx, dx) && Math.max(cx, dx) >= Math.min(ax, bx) &&
      Math.max(ay, by) >= Math.min(cy, dy) && Math.max(cy, dy) >= Math.min(ay, by)
  }
  return true
}

/**
 * Which way the biggest gap lies from you, relative to the way the phone faces: the outlined tiles within
 * `FOOTPRINT_GAP_RANGE_TILES`, counted ahead, right, behind or left. A way needs `FOOTPRINT_GAP_MIN_TILES` or more;
 * on a tie the first in that order wins. `counts` says which tiles count (by default the outlined ones).
 */
export function gapDirection(
  grid: FootprintGrid,
  counts: (state: TileState | null, c: number, r: number) => boolean = (state) => state === 'unseen',
): { dir: GapDirection | null, counts: Record<GapDirection, number> } {
  const tally: Record<GapDirection, number> = { ahead: 0, right: 0, behind: 0, left: 0 }
  const you = grid.you
  if (!you) return { dir: null, counts: tally }
  const [hx, hy] = you.heading
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const state = grid.tiles[r * grid.cols + c] ?? null
      if (!counts(state, c, r)) continue
      const vx = c + 0.5 - you.x
      const vy = r + 0.5 - you.y
      const d = Math.hypot(vx, vy)
      if (d > FOOTPRINT_GAP_RANGE_TILES || d < 0.01) continue
      const dot = (hx * vx + hy * vy) / d
      const cross = (hx * vy - hy * vx) / d
      const dir: GapDirection = Math.abs(dot) >= Math.abs(cross) ? (dot > 0 ? 'ahead' : 'behind') : (cross < 0 ? 'left' : 'right')
      tally[dir] += 1
    }
  }
  let dir: GapDirection | null = null
  let best = FOOTPRINT_GAP_MIN_TILES - 1
  for (const way of ['ahead', 'right', 'behind', 'left'] as const) {
    if (tally[way] > best) {
      dir = way
      best = tally[way]
    }
  }
  return { dir, counts: tally }
}

/** The share of a grid's tiles that are seen or seen a little, 0 to 1 (the kit's: over the whole grid). */
export function seenShare(grid: FootprintGrid): number {
  const total = grid.cols * grid.rows
  if (!total) return 0
  let seen = 0
  for (const state of grid.tiles) if (state === 'seen' || state === 'little') seen += 1
  return seen / total
}

/** What the outlines are drawn from: the tiles the camera saw, you, the walls and the path, all on the walk's plan. */
export interface TilesInput {
  viewed: ReadonlyArray<readonly [number, number, 'seen' | 'little']>
  you?: PlanYou | null
  /** Walls in tiles on the plan: x1, y1, x2, y2. */
  walls?: ReadonlyArray<readonly [number, number, number, number]>
  path?: ReadonlyArray<PlanXY>
}

/**
 * The grid to draw from the tiles the camera saw. They keep their state. A tile not seen is outlined when it is a
 * hole (no way out of the grid through tiles not seen), the floor under you or next to you, or next to a seen tile
 * with no wall between them. The grid is every such tile with one tile of margin all round.
 */
export function gridFromTiles(input: TilesInput): FootprintSnapshot {
  const you = input.you ?? null
  let minC = Infinity
  let minR = Infinity
  let maxC = -Infinity
  let maxR = -Infinity
  const grow = (c: number, r: number): void => {
    minC = Math.min(minC, c)
    minR = Math.min(minR, r)
    maxC = Math.max(maxC, c)
    maxR = Math.max(maxR, r)
  }
  for (const [c, r] of input.viewed) grow(c, r)
  const youC = you ? Math.floor(you.x) : 0
  const youR = you ? Math.floor(you.y) : 0
  if (you) grow(youC, youR)
  if (!Number.isFinite(minC)) return { cols: 0, rows: 0, col0: 0, row0: 0, tiles: [], path: [], you: null }

  // One tile of margin all round, so every open edge has a tile to outline.
  const col0 = minC - 1
  const row0 = minR - 1
  const cols = maxC - minC + 3
  const rows = maxR - minR + 3
  const walls = input.walls ?? []
  const walled = (c: number, r: number, nc: number, nr: number): boolean =>
    walls.some(([x1, y1, x2, y2]) => crosses(c + 0.5, r + 0.5, nc + 0.5, nr + 0.5, x1, y1, x2, y2))

  const tiles: Array<TileState | null> = new Array(cols * rows).fill(null)
  const at = (c: number, r: number): TileState | null =>
    c < 0 || r < 0 || c >= cols || r >= rows ? null : tiles[r * cols + c]!
  for (const [c, r, state] of input.viewed) tiles[(r - row0) * cols + (c - col0)] = state
  // Holes: floor no way out of the grid reaches, through tiles not seen.
  const outside = new Uint8Array(cols * rows)
  const queue: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r === 0 || c === 0 || r === rows - 1 || c === cols - 1) && !tiles[r * cols + c]) {
        outside[r * cols + c] = 1
        queue.push(r * cols + c)
      }
    }
  }
  while (queue.length) {
    const i = queue.pop()!
    const c = i % cols
    const r = (i - c) / cols
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nc = c + dc
      const nr = r + dr
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      if (outside[j] || tiles[j]) continue
      outside[j] = 1
      queue.push(j)
    }
  }
  const unseen: number[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (tiles[r * cols + c]) continue
      const planC = c + col0
      const planR = r + row0
      let outline = !outside[r * cols + c] || (you !== null && Math.abs(planC - youC) <= 1 && Math.abs(planR - youR) <= 1)
      for (let dr = -1; dr <= 1 && !outline; dr++) {
        for (let dc = -1; dc <= 1 && !outline; dc++) {
          const near = at(c + dc, r + dr)
          if ((near === 'seen' || near === 'little') && !walled(planC, planR, planC + dc, planR + dr)) outline = true
        }
      }
      if (outline) unseen.push(r * cols + c)
    }
  }
  for (const i of unseen) tiles[i] = 'unseen'
  return {
    cols,
    rows,
    col0,
    row0,
    tiles,
    path: (input.path ?? []).map(([x, y]) => [x - col0, y - row0] as const),
    you: you ? { x: you.x - col0, y: you.y - row0, heading: you.heading } : null,
  }
}

interface TileRecord {
  seconds: number
  points: number
}

const keyOf = (c: number, r: number): string => `${c},${r}`

/** A footprint's grid from a walk, with where its tile (0, 0) sits on the walk's plan. */
export interface FootprintSnapshot extends FootprintGrid {
  col0: number
  row0: number
}

/** A tile in the walk frame. Grid indices change when another row comes into view. */
export type GuideTile = { col: number, row: number }

export function nextGuideTile(map: FootprintSnapshot, skip: ReadonlySet<string>): GuideTile | undefined {
  const you = map.you
  if (!you) return
  let picked: GuideTile | undefined
  let best = Infinity
  for (let r = 0; r < map.rows; r++) for (let c = 0; c < map.cols; c++) {
    if (map.tiles[r * map.cols + c] !== 'unseen') continue
    const dx = c + .5 - you.x, dy = r + .5 - you.y
    const d = Math.hypot(dx, dy)
    // Prefer a nearby outline already in front. Never ask for the tile underfoot.
    if (d < 1 || d > FOOTPRINT_GAP_RANGE_TILES) continue
    const score = d - 2 * (dx * you.heading[0] + dy * you.heading[1]) / d
    const col = c + map.col0, row = r + map.row0
    if (score < best && !skip.has(keyOf(col, row))) { best = score; picked = { col, row } }
  }
  return picked
}

export function guideTileState(map: FootprintSnapshot, { col, row }: GuideTile) {
  const c = col - map.col0, r = row - map.row0
  if (c < 0 || c >= map.cols || r < 0 || r >= map.rows) return
  return map.tiles[r * map.cols + c]
}

/**
 * The tiles of one walk. Feed it each frame's camera with `observe()` and the points the cloud inserted with
 * `addPoints()`; read it with `snapshot()`. The first camera sets the walk's frame.
 */
export class FootprintTiles {
  private frame: WalkFrame | null = null
  private readonly records = new Map<string, TileRecord>()
  private readonly path: Array<[number, number]> = []
  private you: PlanYou | null = null
  private walls: ReadonlyArray<WallSegment> = []

  /** The walk's frame, once the first camera has set it. */
  get walkFrame(): WalkFrame | null {
    return this.frame
  }

  /**
   * One frame of the walk: moves you and the path and adds `dtSeconds` (at most `FOOTPRINT_MAX_TICK_S`) to every
   * tile in view. `floorY` is `footprintFloorY()` of the ground estimate; with none, nothing is in view yet.
   */
  observe(camera: RayCamera, floorY: number | null, dtSeconds: number): void {
    const { position: p, rotation: q } = camera
    if (!finite(p.x, p.y, p.z)) return
    if (!this.frame) {
      this.frame = walkFrameFrom({ position: p, rotation: q })
      if (!this.frame) return
    }
    const frame = this.frame
    const [px, py] = toPlan(frame, p.x, p.z)
    const last = this.path[this.path.length - 1]
    if (!last || Math.hypot(px - last[0], py - last[1]) * FOOTPRINT_TILE_M >= FOOTPRINT_PATH_STEP_M) this.path.push([px, py])
    const facing = flatHeading(q)
    const heading: PlanXY = facing ? headingOnPlan(frame, facing) : (this.you?.heading ?? [0, -1])
    this.you = { x: px, y: py, heading }

    if (floorY === null || !Number.isFinite(floorY) || !(p.y > floorY)) return
    const dt = Math.min(FOOTPRINT_MAX_TICK_S, dtSeconds)
    if (!(dt > 0)) return
    const { fovYDeg, aspect } = camera
    if (!(fovYDeg > 0 && fovYDeg < 180) || !(aspect > 0)) return
    const height = p.y - floorY
    if (height >= FOOTPRINT_VIEW_MAX_M) return
    const reach = Math.sqrt(FOOTPRINT_VIEW_MAX_M ** 2 - height ** 2) / FOOTPRINT_TILE_M
    const tanY = Math.tan((fovYDeg * Math.PI) / 360)
    const tanX = aspect * tanY
    const inverse = conjugateQuat(q)
    for (let r = Math.floor(py - reach); r <= Math.ceil(py + reach); r++) {
      for (let c = Math.floor(px - reach); c <= Math.ceil(px + reach); c++) {
        const centre = fromPlan(frame, c + 0.5, r + 0.5)
        const v = { x: centre.x - p.x, y: floorY - p.y, z: centre.z - p.z }
        if (Math.hypot(v.x, v.y, v.z) > FOOTPRINT_VIEW_MAX_M) continue
        const local = rotateVectorByQuat(inverse, v)
        const depth = -local.z
        if (!(depth > 1e-6) || Math.abs(local.x) > depth * tanX || Math.abs(local.y) > depth * tanY) continue
        this.record(c, r).seconds += dt
      }
    }
  }

  /** Surface points: each one counts toward the tile it is over, unless it lies under the floor. */
  addPoints(points: ReadonlyArray<{ x: number, y: number, z: number }>, floorY: number | null): void {
    const frame = this.frame
    if (!frame) return
    for (const point of points) {
      if (!finite(point.x, point.y, point.z)) continue
      if (floorY !== null && point.y < floorY - FOOTPRINT_POINT_BELOW_FLOOR_M) continue
      const [x, y] = toPlan(frame, point.x, point.z)
      this.record(Math.floor(x), Math.floor(y)).points += 1
    }
  }

  /** The walls found so far, in the session's x and z. An edge of the seen floor that one crosses is closed. */
  setWalls(walls: ReadonlyArray<WallSegment>): void {
    this.walls = walls
  }

  private record(c: number, r: number): TileRecord {
    const key = keyOf(c, r)
    let rec = this.records.get(key)
    if (!rec) {
      rec = { seconds: 0, points: 0 }
      this.records.set(key, rec)
    }
    return rec
  }

  /** The state a tile on the walk's plan would have from what it saw alone: seen, seen a little or nothing. */
  private viewed(c: number, r: number): 'seen' | 'little' | null {
    const rec = this.records.get(keyOf(c, r))
    if (!rec || !(rec.seconds > 0)) return null
    return rec.seconds >= FOOTPRINT_SEEN_SECONDS && rec.points >= FOOTPRINT_SEEN_MIN_POINTS ? 'seen' : 'little'
  }

  /** The grid to draw: every tile seen or seen a little, the outlines around them and you, the path and you. */
  snapshot(): FootprintSnapshot {
    const viewed: Array<readonly [number, number, 'seen' | 'little']> = []
    for (const key of this.records.keys()) {
      const [c, r] = key.split(',').map(Number) as [number, number]
      const state = this.viewed(c, r)
      if (state) viewed.push([c, r, state])
    }
    const frame = this.frame
    const walls = frame
      ? this.walls.map(([a, b]) => [...toPlan(frame, a.x, a.z), ...toPlan(frame, b.x, b.z)] as const)
      : []
    return gridFromTiles({ viewed, you: this.you, walls, path: this.path })
  }
}
