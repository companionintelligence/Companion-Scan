/**
 * What the phone's 3D view of a room shows (wave 29's 0012, the design's A19 to A22), worked out from the editor's
 * own data with no DOM and no three.js: when the view is drawn at all, how the room is framed, the room's tiles for
 * Plan and the rows of a thing's sheet. `room-view.ts` draws it; `viewer.ts` feeds it.
 */
import { FOOTPRINT_TILE_M, type TileState } from '../capture/footprint-tiles.ts'
import type { FootprintRoom, FootprintThing, PlacedRoom } from '../ui/fp/footprint.ts'
import { openingInWall, outlineOfTiles, tidyWalls, turned, wallsByFloor, type PlanWall } from './room-outline.ts'
import { LOW_CONFIDENCE } from './scan-health.ts'
import type { ObjectFacts, ObjectFactSources, ScanPlacementSource } from '../world/types.ts'
import {
  conditionWord,
  howSure,
  isItThis,
  seenWhen,
  sizeWide,
  VIEW_COPY,
  weightAbout,
} from '../ui/fp/view-copy.ts'

/** Names on things: the five biggest are named, the rest are dots (A19's build note). */
export const ROOM_VIEW_NAMES = 5
/** The 2nd to 98th percentile frames the room (A19's build note). */
export const FRAME_LOW = 0.02
export const FRAME_HIGH = 0.98
/** "Still opening." after this long (A19b1). */
export const STILL_OPENING_MS = 10_000
/** Rough plan: points from the floor to this high stand on a tile. */
export const PLAN_HEIGHT_M = 2
/** Rough plan: a room is cut to this many tiles a side (20 m at 0.5 m). */
export const PLAN_MAX_TILES = 40

/** Where the view's compass points, over the floor in the scene's x and z. */
export interface ViewHeading {
  /** True for north. False for the way the walk started, which the compass then says. */
  north: boolean
  x: number
  z: number
}

/**
 * North, once a heading put the room's newest scan where it stands: the place's location on the map, or the walk's own
 * compass. Every world names its axes east and north, whether or not anything was measured, so the axes alone say
 * nothing. Without a heading it is the way the walk started (`start`, its scan's own -Z in the scene).
 */
export function viewHeading(
  zAxis: 'north' | 'south' | undefined,
  placementSource: ScanPlacementSource | undefined,
  start: { x: number, z: number } | null,
): ViewHeading {
  // A world whose z is north is from before the axes were put right and its scans were placed mirrored.
  if (zAxis === 'south' && (placementSource === 'georeference' || placementSource === 'gps-compass')) return { north: true, x: 0, z: -1 }
  const length = start ? Math.hypot(start.x, start.z) : 0
  return length > 1e-6 ? { north: false, x: start!.x / length, z: start!.z / length } : { north: false, x: 0, z: -1 }
}

/** The compass needle's angle, clockwise from up in radians, for a camera looking along `direction`. */
export function needleRad(direction: { x: number, z: number }, heading: ViewHeading): number {
  return Math.atan2(heading.z * direction.x - heading.x * direction.z, heading.x * direction.x + heading.z * direction.z)
}

/** The same on a plan, whose top is the scene's -Z, in degrees. */
export function planNeedleDeg(heading: ViewHeading): number {
  return needleRad({ x: 0, z: -1 }, heading) * 180 / Math.PI
}

/**
 * Whether the editor page draws the phone's room view: opened on a place's scan, not to line it up, on a phone's
 * layout (`SHEET_LAYOUT_QUERY`). Everything else keeps today's editor.
 */
export function roomViewWanted(search: string, sheetLayout: boolean): boolean {
  if (!sheetLayout) return false
  const query = new URLSearchParams(search)
  return Boolean(query.get('project')) && Boolean(query.get('scan')) && query.get('edit') !== '1'
}

/** What the view is opened to do besides looking: place a thing whose spot wasn't found, or add one (A22b). */
/** `from` is the file of the scan whose photo named the thing, so its row can be hidden once the thing is placed. */
/**
 * Whether the editor page draws Home in 3D (A24, 0013): opened on a place with `view=home` and no scan, on a phone's
 * layout. Look around in 3D on Home opens it with two rooms or more.
 */
export function homeViewWanted(search: string, sheetLayout: boolean): boolean {
  if (!sheetLayout) return false
  const query = new URLSearchParams(search)
  return Boolean(query.get('project')) && !query.get('scan') && query.get('view') === 'home'
}

/**
 * Whether the editor page draws the line-up page (A26, 0013): opened on a place's scan to line it up (`edit=1`), on a
 * phone's layout. On a computer `edit=1` opens what the right panel says of the scan.
 */
export function lineUpWanted(search: string, sheetLayout: boolean): boolean {
  if (!sheetLayout) return false
  const query = new URLSearchParams(search)
  return Boolean(query.get('project')) && Boolean(query.get('scan')) && query.get('edit') === '1'
}

/** One room for a plan of several: its tiles from its points, its name and its things on its own tiles. */
export interface PlanRoomInput {
  id: string
  name: string
  tiles: RoomTiles
  things?: FootprintThing[]
}

/**
 * Rooms at one scale on one plan (Home in 3D's Plan, A24; the line-up page's, A26): each room's tiles where its corner
 * is in the scene, counted in tiles from the corner of them all. Up on the plan is the scene's -z, as a room's Plan.
 */
export function placePlanRooms(rooms: readonly PlanRoomInput[], origin?: { x: number, z: number }): PlacedRoom[] {
  if (rooms.length === 0) return []
  // A fixed corner (the line-up page's) keeps the others still while one room is dragged past them.
  const minX = origin?.x ?? Math.min(...rooms.map((room) => room.tiles.originX))
  const minZ = origin?.z ?? Math.min(...rooms.map((room) => room.tiles.originZ))
  return rooms.map((room) => ({
    room: { id: room.id, name: room.name, cols: room.tiles.cols, rows: room.tiles.rows, tiles: room.tiles.tiles, things: room.things ?? [], ...mapOf(room.tiles) },
    x: (room.tiles.originX - minX) / FOOTPRINT_TILE_M,
    y: (room.tiles.originZ - minZ) / FOOTPRINT_TILE_M,
  }))
}

/** Tiles of two rooms that run into each other by no more than this, in tiles, are side by side. */
const TILE_TOUCH = 0.1

/** Gives each bit of floor to one room and says which rooms had to share. The rooms as given are left alone. */
function claimFloor(rooms: readonly PlacedRoom[]): { tiles: Array<Array<TileState | null>>, shared: Set<number> } {
  const all = rooms.flatMap(({ room, x, y }, index) => room.tiles.flatMap((state, i) =>
    (state ? [{ index, i, state, x: x + (i % room.cols), y: y + Math.floor(i / room.cols) }] : [])))
  const tiles = rooms.map(({ room }) => new Array<TileState | null>(room.tiles.length).fill(null))
  const shared = new Set<number>()
  const taken = new Map<string, typeof all>()
  for (const tile of [...all.filter((t) => t.state === 'seen'), ...all.filter((t) => t.state !== 'seen')]) {
    const [col, row] = [Math.floor(tile.x), Math.floor(tile.y)]
    const near = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => taken.get(`${col + dx} ${row + dy}`) ?? []))
    const under = near.find((other) => other.index !== tile.index && Math.abs(other.x - tile.x) < 1 - TILE_TOUCH && Math.abs(other.y - tile.y) < 1 - TILE_TOUCH)
    if (under) {
      shared.add(tile.index).add(under.index)
      continue
    }
    tiles[tile.index]![tile.i] = tile.state
    const cell = taken.get(`${col} ${row}`)
    if (cell) cell.push(tile)
    else taken.set(`${col} ${row}`, [tile])
  }
  return { tiles, shared }
}

/**
 * The rooms with each bit of floor drawn once. A walk sees through doorways and a room can be walked twice under two
 * names, so two rooms' tiles can cover the same floor, each on its own grid. Drawn as they are, they smear. Rooms that share
 * floor are put on one grid, which moves each by a quarter of a metre at most. Then the room that saw a spot well has it,
 * or the one listed first. The things stay with their rooms.
 */
export function roomsApart(rooms: readonly PlacedRoom[]): PlacedRoom[] {
  const { shared } = claimFloor(rooms)
  const first = rooms.find((_, index) => shared.has(index))
  const onGrid = (at: number, from: number): number => from + Math.round(at - from)
  const placed = rooms.map((room, index) => (first && shared.has(index) ? { ...room, x: onGrid(room.x, first.x), y: onGrid(room.y, first.y) } : room))
  const { tiles } = claimFloor(placed)
  return placed.map((placedRoom, index) => {
    const room = { ...placedRoom.room, tiles: tiles[index]! }
    // An outline worked out from the tiles goes with the ones the room has kept. A measured one is the room's own.
    if (room.outline && !room.measured) room.outline = outlineOfTiles(room, { ...(room.walls ? { walls: room.walls } : {}), ...(room.trim ? { trim: room.trim } : {}) })
    return { ...placedRoom, room }
  })
}

/** What a map draws of a room in place of its tiles: its outline, with the walls, doors and windows the phone measured. */
export function mapOf(tiles: RoomTiles): Pick<FootprintRoom, 'outline' | 'measured' | 'trim' | 'walls' | 'openings' | 'furniture'> {
  const spot = ([x, z]: PlanSpot): PlanSpot => { const at = onTiles(tiles, x, z); return [at.x, at.y] }
  const line = ([x1, z1, x2, z2]: PlanWall): PlanWall => [...spot([x1, z1]), ...spot([x2, z2])]
  const found = tiles.shape
  const standing = tidyWalls((found?.walls ?? []).map(line))
  const trim: PlanSpot | undefined = tiles.across !== undefined && tiles.deep !== undefined ? [tiles.across, tiles.deep] : undefined
  const floor = found?.floor?.map((loop) => loop.map(spot))
  const outline = floor?.length ? floor : outlineOfTiles(tiles, { walls: standing, ...(trim ? { trim } : {}) })
  const walls = wallsByFloor(standing, outline)
  const openings = (found?.openings ?? []).flatMap((opening) => {
    const at = openingInWall(line(opening.line), walls)
    return at ? [{ kind: opening.kind, line: at }] : []
  })
  return {
    outline,
    ...(floor?.length ? { measured: true } : {}),
    ...(trim ? { trim } : {}),
    ...(walls.length ? { walls } : {}),
    ...(openings.length ? { openings } : {}),
    ...(found?.furniture.length ? { furniture: found.furniture.map((loop) => loop.map(spot)) } : {}),
  }
}

/** `thing` is a thing to open the sheet of, from Home's Things and search (A23, 0013): its tag id in the scan. */
export type RoomViewIntent =
  | { kind: 'look' }
  | { kind: 'thing', objectId: string }
  | { kind: 'place', objectId: string, name: string | null, from: string | null }
  | { kind: 'add' }

export function roomViewIntent(search: string): RoomViewIntent {
  const query = new URLSearchParams(search)
  const thing = query.get('thing')
  if (thing) return { kind: 'thing', objectId: thing }
  const place = query.get('place')
  if (place) return { kind: 'place', objectId: place, name: query.get('name'), from: query.get('from') }
  if (query.get('add') === '1') return { kind: 'add' }
  return { kind: 'look' }
}

/** The Room page the view's Back goes to. */
export function roomPageHref(projectId: string, areaId: string | null): string {
  const query = new URLSearchParams({ project: projectId })
  if (areaId) query.set('room', areaId)
  return `/?${query.toString()}`
}

export interface Box {
  min: [number, number, number]
  max: [number, number, number]
}

/**
 * The box round the middle of a cloud: on each axis, from the `low` to the `high` quantile of the points, so a few
 * stray dots far outside the room don't shrink it to a speck. `points` is x, y, z triples. Large clouds are sampled
 * (at most `cap` points). Null when there are none.
 */
export function percentileBox(points: ArrayLike<number>, low = FRAME_LOW, high = FRAME_HIGH, cap = 60_000): Box | null {
  const count = Math.floor(points.length / 3)
  if (count === 0) return null
  const step = Math.max(1, Math.ceil(count / cap))
  const axes: number[][] = [[], [], []]
  for (let i = 0; i < count; i += step) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    axes[0].push(x)
    axes[1].push(y)
    axes[2].push(z)
  }
  if (axes[0].length === 0) return null
  const at = (values: number[], q: number): number => values[Math.min(values.length - 1, Math.max(0, Math.round(q * (values.length - 1))))]
  const min: [number, number, number] = [0, 0, 0]
  const max: [number, number, number] = [0, 0, 0]
  axes.forEach((values, axis) => {
    values.sort((a, b) => a - b)
    min[axis] = at(values, low)
    max[axis] = at(values, high)
  })
  return { min, max }
}

export interface RoomTiles {
  cols: number
  rows: number
  tiles: (TileState | null)[]
  /** The floor's height and the plan's corner, in the scene's x and z, so things and walls can be placed on it. */
  floorY: number
  originX: number
  originZ: number
  /** How far the plan is turned from the scene's x and z, in radians, to stand the room square. Absent when it isn't. */
  turn?: number
  /** Where the points end, in tiles: inside the last column and row. */
  across?: number
  deep?: number
  /** What the phone measured of the room, where the server has drawn its floor plan. */
  shape?: RoomShape
}

/** A spot on the floor, in the scene's x and z (or in tiles, once it is on a plan). */
export type PlanSpot = readonly [number, number]

/** A room's floor plan (`<scan>.floor-plan.json`), in the scene's x and z. */
export interface RoomShape {
  walls: PlanWall[]
  openings: Array<{ kind: 'door' | 'window', line: PlanWall }>
  /** The floor's own outline, only where the walls were found to close round it, or RoomPlan measured it. */
  floor: PlanSpot[][] | null
  /** The footprints of the furniture that was measured. */
  furniture: PlanSpot[][]
  /** The floor's area, only with `floor` and in metres. */
  areaM2: number | null
}

/**
 * The room's tiles for Plan and the floor tiles in 3D: the cloud's points from the floor to {@link PLAN_HEIGHT_M}
 * above it, dropped onto 0.5 m tiles in x and z (the scene is y up). A tile with a fair share of points is seen, one
 * with a few is little and one with none is not drawn. The floor is the box's low y. Null for a cloud too thin to draw.
 */
export function tilesFromPoints(points: ArrayLike<number>, box: Box | null = percentileBox(points)): RoomTiles | null {
  if (!box) return null
  const ends = { across: (box.max[0] - box.min[0]) / FOOTPRINT_TILE_M, deep: (box.max[2] - box.min[2]) / FOOTPRINT_TILE_M }
  const floorY = box.min[1]
  const originX = box.min[0]
  const originZ = box.min[2]
  const cols = Math.min(PLAN_MAX_TILES, Math.max(1, Math.ceil((box.max[0] - originX) / FOOTPRINT_TILE_M)))
  const rows = Math.min(PLAN_MAX_TILES, Math.max(1, Math.ceil((box.max[2] - originZ) / FOOTPRINT_TILE_M)))
  const counts = new Array<number>(cols * rows).fill(0)
  const count = Math.floor(points.length / 3)
  for (let i = 0; i < count; i++) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    if (!(y >= floorY - 0.1 && y <= floorY + PLAN_HEIGHT_M)) continue
    const col = Math.floor((x - originX) / FOOTPRINT_TILE_M)
    const row = Math.floor((z - originZ) / FOOTPRINT_TILE_M)
    if (col < 0 || row < 0 || col >= cols || row >= rows) continue
    counts[row * cols + col]++
  }
  const filled = counts.filter((n) => n > 0).sort((a, b) => a - b)
  if (filled.length === 0) return null
  const median = filled[Math.floor(filled.length / 2)]
  const seenAt = Math.max(3, Math.round(median * 0.15))
  const tiles = counts.map((n): TileState | null => n === 0 ? null : n >= seenAt ? 'seen' : 'little')
  return { cols, rows, tiles, floorY, originX, originZ, ...ends }
}

/** The same on a plan turned to stand the room square (./room-outline.ts `squareTurn`). */
export function squareTiles(points: ArrayLike<number>, turn: number, shape: RoomShape | null = null): RoomTiles | null {
  let own = points
  if (turn !== 0) {
    const out = new Float32Array(points.length)
    for (let i = 0; i + 2 < points.length; i += 3) {
      const at = turned(points[i]!, points[i + 2]!, turn)
      out[i] = at.x
      out[i + 1] = points[i + 1]!
      out[i + 2] = at.z
    }
    own = out
  }
  const tiles = tilesFromPoints(own)
  return tiles && { ...tiles, ...(turn !== 0 ? { turn } : {}), ...(shape ? { shape } : {}) }
}

/** A point in the scene, as a place on the room's tiles (fractional). */
export function onTiles(tiles: Pick<RoomTiles, 'originX' | 'originZ' | 'turn'>, x: number, z: number): { x: number, y: number } {
  const at = tiles.turn ? turned(x, z, tiles.turn) : { x, z }
  return { x: (at.x - tiles.originX) / FOOTPRINT_TILE_M, y: (at.z - tiles.originZ) / FOOTPRINT_TILE_M }
}

/** A room's bounding rectangle may contain another room, for example inside the bend of an L. */
export function coversFloorTile(tiles: RoomTiles | null, x: number, z: number): boolean {
  if (!tiles) return false
  const spot = onTiles(tiles, x, z)
  const col = Math.floor(spot.x)
  const row = Math.floor(spot.y)
  return col >= 0 && col < tiles.cols && row >= 0 && row < tiles.rows && tiles.tiles[row * tiles.cols + col] != null
}

/** Prefer a floor under the click. Only a visible selection can break a tie or fill a gap in a sparse scan. */
export function placementScanId(drawn: readonly string[], selected: string | null, under: readonly string[]): string | null {
  const candidates = under.length ? drawn.filter((id) => under.includes(id)) : drawn
  if (selected && candidates.includes(selected)) return selected
  return candidates.length === 1 ? candidates[0]! : null
}

/** A thing as the view knows it: from the editor's inspector data and the scan it is in. */
export interface ViewThing {
  id: string
  name: string
  /** The general noun the AI gave, for "Is it a cabinet?". */
  label: string
  description?: string
  confidence?: number
  /** A person named it, so how sure the AI was no longer matters. */
  named: boolean
  /** A person added it by hand. */
  byHand: boolean
  facts?: ObjectFacts
  factSources?: ObjectFactSources
  /** Its box's widest side on the floor, in the scene's unit, when it has a measured box. */
  boxWidth?: number
  /** The box is in metres (the scan recorded or estimated them). */
  metres: boolean
  capturedAt?: number | null
  hidden: boolean
}

/** Whether a thing is one the AI isn't sure of: under 60% and nobody named it. */
export function viewThingUnsure(thing: Pick<ViewThing, 'confidence' | 'named' | 'byHand'>): boolean {
  return !thing.named && !thing.byHand && thing.confidence !== undefined && thing.confidence < LOW_CONFIDENCE
}

/**
 * Whether any sighting of a thing is one the AI isn't sure of, as the chip in that sighting's scan says. The Things list
 * goes by the newest sighting only, so an older scan's chip can say "Sofa?" under a row that doesn't.
 */
export function unsureInAnySighting(
  sightings: readonly { confidence: number | null }[],
  thing: Pick<ViewThing, 'named' | 'byHand'>,
): boolean {
  return sightings.some((seen) => viewThingUnsure({ ...thing, ...(seen.confidence === null ? {} : { confidence: seen.confidence }) }))
}

export interface SheetRow {
  key: 'what' | 'sure' | 'size' | 'weight' | 'brand' | 'model' | 'condition' | 'seen'
  label: string
  value: string
  /** Muted words after the value: "(AI guess)". */
  note?: string
}

/** The rows of a thing's sheet (A22), in the design's order, each only when known. */
export function thingRows(thing: ViewThing, now: number): SheetRow[] {
  const rows: SheetRow[] = []
  const description = thing.description?.trim()
  if (description) rows.push({ key: 'what', label: VIEW_COPY.whatItIs, value: description })
  else if (viewThingUnsure(thing)) rows.push({ key: 'what', label: VIEW_COPY.whatItIs, value: VIEW_COPY.notSureWhat })
  if (thing.byHand) rows.push({ key: 'sure', label: VIEW_COPY.howSure, value: VIEW_COPY.addedByYou })
  else if (thing.confidence !== undefined && !thing.named) rows.push({ key: 'sure', label: VIEW_COPY.howSure, value: howSure(thing.confidence, viewThingUnsure(thing)) })
  const facts = thing.facts ?? {}
  const sources = thing.factSources ?? {}
  const factWidth = facts.lengthMm ?? facts.widthMm
  if (factWidth !== undefined && factWidth > 0) {
    const source = facts.lengthMm !== undefined ? sources.lengthMm : sources.widthMm
    rows.push({ key: 'size', label: VIEW_COPY.size, value: sizeWide(factWidth / 1000), ...(source === 'vision' ? { note: VIEW_COPY.aiGuess } : {}) })
  } else if (thing.boxWidth !== undefined && thing.boxWidth > 0 && thing.metres && !thing.byHand) {
    rows.push({ key: 'size', label: VIEW_COPY.size, value: sizeWide(thing.boxWidth) })
  }
  if (facts.massG !== undefined && facts.massG > 0) {
    rows.push({ key: 'weight', label: VIEW_COPY.weight, value: weightAbout(facts.massG), ...(sources.massG === 'vision' ? { note: VIEW_COPY.aiGuess } : {}) })
  }
  if (facts.brand) rows.push({ key: 'brand', label: VIEW_COPY.brand, value: facts.brand })
  if (facts.model) rows.push({ key: 'model', label: VIEW_COPY.modelName, value: facts.model })
  const condition = conditionWord(facts.condition)
  if (condition) rows.push({ key: 'condition', label: VIEW_COPY.condition, value: condition })
  if (thing.capturedAt) rows.push({ key: 'seen', label: VIEW_COPY.seen, value: seenWhen(thing.capturedAt, now) })
  return rows
}

/** Under How sure on an unsure thing: "Is it a cabinet?". Null when the thing isn't unsure. */
export function thingQuestion(thing: ViewThing): string | null {
  return viewThingUnsure(thing) ? isItThis(thing.label || thing.name) : null
}

/** Which things get their names: the {@link ROOM_VIEW_NAMES} biggest, the surest first among equals. */
export function namedThingIds(things: ReadonlyArray<{ id: string, size: number, confidence?: number }>, count = ROOM_VIEW_NAMES): Set<string> {
  return new Set([...things]
    .sort((a, b) => b.size - a.size || (b.confidence ?? 1) - (a.confidence ?? 1))
    .slice(0, count)
    .map((thing) => thing.id))
}

/** The chip's words: an unsure name carries a question mark ("Toy?"). */
export function chipWords(name: string, unsure: boolean): string {
  return unsure && !name.endsWith('?') ? `${name}?` : name
}

/** A wall's length on the floor, from its two ends in the scene's x and z. */
export function wallLength(wall: readonly [number, number, number, number]): number {
  return Math.hypot(wall[2] - wall[0], wall[3] - wall[1])
}
