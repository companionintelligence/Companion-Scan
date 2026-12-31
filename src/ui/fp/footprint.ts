/**
 * The footprint, drawn (wave 29, docs/factory/29-footprint-redesign/0006): one room at every size the design uses,
 * Home's place plan and the empty plan.
 *
 * The geometry is the design kit's `footprint.js`, ported line for line so the drawings match the mockups: tile
 * gutters and corners by tile size, the 2 px trail on a casing, you as an arrow with a 60 degree wedge at 30%, things
 * as dots in a ring of the tile colour, the 1 m bar, names that never overlap, the Paused plate and the dashed outline
 * of a room not lined up. Presets set each size: `panel` (the camera's radar, 136 px by default), `map` (the Floor map sheet),
 * `hero` (Finish, 200 px tall), `plan` (the Room page and Plan, 240 px tall), `art` (A01) and `thumb` (48 px rows).
 *
 * SVG built from numbers. Colours are classes, styled in public/styles/app.css under `.page-scan`, so the theme and a
 * `.fp-stage` colour them. Names a caller hands in are text nodes. A drawing is a picture with a name (role `img`),
 * never a live region: a live map's name changes at most every 10 s (`FootprintLabel`).
 */
import {
  FOOTPRINT_TILE_M,
  gapDirection,
  seenShare,
  type FootprintGrid,
  type GapDirection,
  type PlanXY,
  type TileState,
} from '../../capture/footprint-tiles.ts'
import { h, uid } from './dom.ts'
import { WHOLE_PLAN, type PlanView } from './plan-zoom.ts'
import { manropeMeasure, type MeasureText } from './text-width.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A thing on the floor: where it stands in tiles, how big it is (to rank names) and whether the AI is sure. */
export interface FootprintThing {
  id: string
  /** Its name in Title case, as plans write it. */
  name: string
  /** Its name as the AR pills write it, lower case. Defaults to `name` in lower case. */
  ar?: string
  x: number
  y: number
  /** How big it is, any unit: the biggest are named first. */
  size: number
  /** How sure the AI is, 0 to 1: among things of one size, the surest are named first. */
  confidence?: number
  /** The AI isn't sure what it is: a dot, never a name. */
  unsure?: boolean
}

/** One room to draw: its grid, its name and what stands in it. Walls (in tiles) are drawn only when asked. */
export interface FootprintRoom extends FootprintGrid {
  /** Transient map cue, in the displayed grid. Never a saved object or measurement. */
  guidePoint?: PlanXY
  id?: string
  name: string
  things?: ReadonlyArray<FootprintThing>
  walls?: ReadonlyArray<readonly [number, number, number, number]>
  /**
   * The floor as a map draws it, in tiles: drawn in place of the tiles, with the walls, doors, windows and furniture there
   * are (src/viewer/room-outline.ts). A live walk has none, since its tiles say what is left to see.
   */
  outline?: ReadonlyArray<ReadonlyArray<PlanXY>>
  /** The outline is the walls the phone measured, not one worked out from the tiles. */
  measured?: boolean
  /** Where the points end within the last column and row, in tiles. */
  trim?: PlanXY
  openings?: ReadonlyArray<{ kind: 'door' | 'window', line: readonly [number, number, number, number] }>
  furniture?: ReadonlyArray<ReadonlyArray<PlanXY>>
  /** Where the room's name sits on a place plan, in tiles. */
  label?: PlanXY
}

export type FootprintState = 'live' | 'paused' | 'ready' | 'finished' | 'notLinedUp'
export type FootprintPreset = 'panel' | 'map' | 'hero' | 'plan' | 'art' | 'thumb'

export interface FootprintOptions {
  preset?: FootprintPreset
  state?: FootprintState
  /** The drawing's size in px. A preset's own size is used when it has one and none is given. */
  width?: number
  height?: number
  /** A fixed tile size in px, instead of fitting the room to the size. */
  tile?: number
  pad?: number
  align?: 'center' | 'left'
  you?: boolean
  path?: boolean
  scale?: boolean
  scaleAt?: 'bottom' | 'right'
  dots?: boolean
  /** Only things this big or bigger get a dot. */
  dotMin?: number
  /** Only these things get a dot. */
  only?: readonly string[]
  /** Which things are named: these ids, the biggest that many (8 at most), or none. */
  names?: readonly string[] | number | false
  nameCase?: 'lower' | 'title'
  /** Names may use the whole drawing, not only the room's frame. */
  labelRoom?: boolean
  intTile?: boolean
  tileOpacity?: number
  /** The arrow's direction in degrees clockwise from up, instead of the walk's. */
  heading?: number
  /** Draws an arrow with N under it, turned this many degrees, top right. */
  compass?: number
  /** The heading isn't known: the arrow points the way the walk started and reads Start. */
  compassStart?: boolean
  walls?: boolean
  wallTap?: number
  /** Fit 5 to 7 m across and follow you: tiles no bigger than [0] across, the room cropped to [1] around you. */
  fit?: readonly [number, number]
  /** The gap the name speaks of. Worked out from the outlined tiles when left out. */
  gap?: GapDirection | null
  /** The verdict is Ready: the name says "Looks complete." The tiles never decide it. */
  verdictReady?: boolean
  /** False when the pose can't be trusted for a direction (8th Wall): the name leaves the direction out. */
  directionTrusted?: boolean
  /** Looked at closer (./plan-zoom.ts). Names, dots and lines keep their size and what is in view is named. */
  view?: PlanView
  /** The room turned this many degrees clockwise and fitted again. Names stay upright. */
  turn?: number
  /** The screen-reader name, instead of the drawing's own. */
  alt?: string
  measure?: MeasureText
}

interface Resolved {
  state: FootprintState
  w?: number
  h?: number
  tile?: number
  pad: number
  align: 'center' | 'left'
  you: boolean
  path: boolean
  scale: boolean
  scaleAt: 'bottom' | 'right'
  dots: boolean
  dotMin?: number
  only?: readonly string[]
  names: readonly string[] | number | false
  nameCase: 'lower' | 'title'
  labelRoom: boolean
  intTile: boolean
  tileOpacity: number
  heading?: number
  compass?: number
  compassStart?: boolean
  walls: boolean
  wallTap?: number
  fit?: readonly [number, number]
}

type PresetValues = Partial<Resolved>

/** The kit's presets. Names on the hero and plans follow the design's rule (biggest and surest first). */
export const FOOTPRINT_PRESETS: Readonly<Record<FootprintPreset, PresetValues>> = {
  panel: { w: 136, h: 136, pad: 6, state: 'live', you: true, path: true, scale: true, dots: true, dotMin: 6, names: false, scaleAt: 'bottom', intTile: true, fit: [10, 14] },
  map: { pad: 16, state: 'live', you: true, path: true, scale: true, dots: true, names: false, scaleAt: 'bottom', intTile: true },
  hero: { h: 200, pad: 12, state: 'finished', path: true, scale: true, dots: true, names: 4, nameCase: 'lower', scaleAt: 'right', intTile: true },
  plan: { h: 240, pad: 16, state: 'finished', path: false, scale: true, dots: true, names: 8, nameCase: 'title', scaleAt: 'right', intTile: true },
  art: { tile: 22, pad: 0, align: 'left', state: 'finished', path: false, scale: false, dots: true, names: 4, nameCase: 'lower', labelRoom: true },
  thumb: { w: 48, h: 48, pad: 4, state: 'finished', path: false, scale: false, dots: false, names: false },
}

const DEFAULTS: Resolved = {
  state: 'finished', pad: 12, align: 'center', you: false, path: false, scale: false, scaleAt: 'bottom', dots: false,
  names: false, nameCase: 'lower', labelRoom: false, intTile: false, tileOpacity: 1, walls: false,
}

/** The legend's words, on the Floor map sheet and in Help. */
export const FOOTPRINT_LEGEND = {
  seen: 'Filled: seen.',
  little: 'Small square: seen a little.',
  unseen: 'Outline: not seen yet.',
  up: 'Up is the way you faced when you started.',
} as const

export const FOOTPRINT_PAUSED = 'Paused'
export const FOOTPRINT_SCALE_LABEL = '1 m'
/** The bar of a plan zoomed in so far that a metre is wider than the design's longest bar, 110 px. */
export const FOOTPRINT_HALF_SCALE_LABEL = '50 cm'
const SCALE_BAR_MAX_PX = 110
export const FOOTPRINT_NORTH = 'N'
export const FOOTPRINT_START = 'Start'

/** A live map's name changes at most this often. */
export const FOOTPRINT_LABEL_INTERVAL_MS = 10_000

/** The most names one drawing carries. */
export const FOOTPRINT_MAX_NAMES = 8

const r2 = (v: number): number => Math.round(v * 100) / 100

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number | null | undefined>, parent?: Element | null): Element {
  const el = doc.createElementNS(SVG_NS, tag)
  for (const [name, value] of Object.entries(attrs)) if (value !== undefined && value !== null) el.setAttribute(name, String(value))
  parent?.append(el)
  return el
}

function svgText(doc: Document, attrs: Record<string, string | number | null | undefined>, text: string, parent: Element): Element {
  const el = svgEl(doc, 'text', attrs, parent)
  el.textContent = text
  return el
}

interface Box { x: number, y: number, w: number, h: number }
interface Obstacle extends Box { id: string }

interface Point { x: number, y: number }

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const inside = (box: Box, bounds: Box): boolean =>
  box.x >= bounds.x && box.y >= bounds.y && box.x + box.w <= bounds.x + bounds.w && box.y + box.h <= bounds.y + bounds.h

/** A dot's size at a tile size: about 7 px on plans, smaller on the camera panel. */
export function dotSize(t: number): number {
  return t >= 20 ? 7 : t >= 14 ? 6 : t >= 10 ? 5 : 4
}

/** A thing: a solid dot in a 1.5 px ring of the tile colour, so it reads as a dot on a tile. Returns its outer radius. */
function drawDot(doc: Document, g: Element, cx: number, cy: number, t: number): number {
  const d = dotSize(t)
  svgEl(doc, 'circle', { cx: r2(cx), cy: r2(cy), r: r2(d / 2 + 1.5), class: 'fp-dot-ring' }, g)
  svgEl(doc, 'circle', { cx: r2(cx), cy: r2(cy), r: r2(d / 2), class: 'fp-dot' }, g)
  return d / 2 + 1.5
}

function drawTiles(doc: Document, g: Element, grid: FootprintGrid, ox: number, oy: number, t: number): void {
  const gut = t >= 9 ? 1 : t >= 6 ? 0.8 : 0.6
  const rad = Math.min(2, t * 0.16)
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const s = grid.tiles[r * grid.cols + c]
      if (!s) continue
      const x = ox + c * t + gut / 2
      const y = oy + r * t + gut / 2
      const w = t - gut
      if (s === 'seen') {
        svgEl(doc, 'rect', { x: r2(x), y: r2(y), width: r2(w), height: r2(w), rx: rad, class: 'fp-seen' }, g)
      } else if (s === 'little') {
        const hw = w / 2
        svgEl(doc, 'rect', { x: r2(x + hw / 2), y: r2(y + hw / 2), width: r2(hw), height: r2(hw), rx: Math.min(1.5, rad), class: 'fp-little' }, g)
      } else {
        svgEl(doc, 'rect', { x: r2(x + 0.5), y: r2(y + 0.5), width: r2(w - 1), height: r2(w - 1), rx: rad, class: 'fp-unseen' }, g)
      }
    }
  }
}

/** Walls are about this thick, in tiles, between these many px. */
const MAP_WALL_TILES = 0.24
const MAP_WALL_PX = [1.5, 6] as const

/** A room as a map has it: its floor in one piece, the furniture on it, and its walls with the doors and windows in them. */
function drawMap(doc: Document, g: Element, room: FootprintRoom, ox: number, oy: number, t: number): void {
  const at = ([x, y]: PlanXY): string => `${r2(ox + x * t)} ${r2(oy + y * t)}`
  const loops = (from: ReadonlyArray<ReadonlyArray<PlanXY>>): string => from.map((loop) => `M${loop.map(at).join(' L')} Z`).join(' ')
  const thick = r2(Math.max(MAP_WALL_PX[0], Math.min(MAP_WALL_PX[1], t * MAP_WALL_TILES)))
  const floor = loops(room.outline ?? [])
  svgEl(doc, 'path', { d: floor, class: 'fp-floor', 'fill-rule': 'evenodd' }, g)
  if (t >= 6 && room.furniture?.length) svgEl(doc, 'path', { d: loops(room.furniture), class: 'fp-furniture' }, g)
  // The edge of the floor is where the walls are thought to be. One the phone measured is drawn over it, solid.
  svgEl(doc, 'path', { d: floor, class: `fp-edge${room.measured ? ' is-measured' : ''}`, 'stroke-width': room.measured ? thick : Math.min(thick, 2) }, g)
  const line = ([x1, y1, x2, y2]: readonly [number, number, number, number], kind: string, width: number): void => {
    svgEl(doc, 'path', { d: `M${at([x1, y1])} L${at([x2, y2])}`, class: kind, 'stroke-width': r2(width) }, g)
  }
  for (const wall of room.walls ?? []) line(wall, 'fp-map-wall', thick)
  for (const opening of room.openings ?? []) {
    line(opening.line, 'fp-gap', thick + 1)
    if (opening.kind === 'window') line(opening.line, 'fp-window', Math.max(1, thick / 3))
  }
}

/**
 * Floor plan walls: 3 px Text lines over the tiles. A tapped wall is a 5 px sage line with a handle at each end, so it
 * reads as picked by its shape as well as its colour. Returns the tapped wall's midpoint, for a caption.
 */
function drawWalls(doc: Document, svg: Element, room: FootprintRoom, ox: number, oy: number, t: number, tap?: number): PlanXY | null {
  const g = svgEl(doc, 'g', { class: 'fp-walls' }, svg)
  let picked: [PlanXY, PlanXY] | null = null
  ;(room.walls ?? []).forEach((w, i) => {
    const a: PlanXY = [r2(ox + w[0] * t), r2(oy + w[1] * t)]
    const b: PlanXY = [r2(ox + w[2] * t), r2(oy + w[3] * t)]
    if (i === tap) {
      picked = [a, b]
      return
    }
    svgEl(doc, 'line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'fp-wall', 'data-wall': i }, g)
  })
  if (!picked) return null
  const [a, b] = picked as [PlanXY, PlanXY]
  svgEl(doc, 'line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'fp-wall is-tapped', 'data-wall': tap ?? -1 }, g)
  for (const p of [a, b]) svgEl(doc, 'circle', { cx: p[0], cy: p[1], r: 5.5, class: 'fp-wall-end' }, g)
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** A name to place: its text and the point it names, in px. */
interface LabelItem { id: string, text: string, x: number, y: number }

/**
 * Names on plates beside their dots, each at the first of eight spots that stays inside `bounds` and clear of the
 * names already placed and of every obstacle but its own dot. A name with no such spot is left out. Returns the names
 * placed, in order.
 */
function placeLabels(
  doc: Document,
  svg: Element,
  items: readonly LabelItem[],
  obstacles: readonly Obstacle[],
  bounds: Box,
  px: number,
  gap: number,
  measure: MeasureText,
): Array<Box & { id: string, text: string }> {
  const placed: Array<Box & { id: string, text: string }> = []
  const g = svgEl(doc, 'g', { class: 'fp-labels' })
  for (const it of items) {
    const w = Math.ceil(measure(it.text, px) + 12)
    const hgt = px === 13 ? 20 : 22
    const cands: Array<readonly [number, number]> = [
      [gap, -hgt / 2], [-gap - w, -hgt / 2], [-w / 2, -gap - hgt], [-w / 2, gap],
      [gap - 2, -hgt - 1], [gap - 2, 1], [-gap - w + 2, -hgt - 1], [-gap - w + 2, 1],
    ]
    for (const [dx, dy] of cands) {
      const box = { x: it.x + dx, y: it.y + dy, w, h: hgt }
      if (!inside(box, bounds)) continue
      if (placed.some((p) => overlaps(box, p))) continue
      if (obstacles.some((o) => o.id !== it.id && overlaps(box, o))) continue
      placed.push({ ...box, id: it.id, text: it.text })
      svgEl(doc, 'rect', { x: r2(box.x), y: r2(box.y), width: w, height: hgt, rx: 4, class: 'fp-plate' }, g)
      svgText(doc, { x: r2(box.x + 6), y: r2(box.y + hgt / 2 + px * 0.36), class: px === 13 ? 'fp-name' : 'fp-room' }, it.text, g)
      break
    }
  }
  svg.append(g)
  return placed
}

/** The things to name: these ids in this order, or the biggest and surest that are sure, 8 at most. */
export function namedThings(things: readonly FootprintThing[], names: readonly string[] | number | false): FootprintThing[] {
  if (names === false || names === 0) return []
  if (Array.isArray(names)) {
    return (names as readonly string[])
      .map((id) => things.find((th) => th.id === id))
      .filter((th): th is FootprintThing => th !== undefined)
      .slice(0, FOOTPRINT_MAX_NAMES)
  }
  const count = Math.min(FOOTPRINT_MAX_NAMES, typeof names === 'number' ? names : FOOTPRINT_MAX_NAMES)
  return things
    .filter((th) => !th.unsure)
    .slice()
    .sort((a, b) => b.size - a.size || (b.confidence ?? 0) - (a.confidence ?? 0))
    .slice(0, count)
}

/** What a drawing shows, for the screen-reader name and the coach. */
export interface FootprintInfo {
  /** The share of the grid's tiles seen or seen a little. */
  share: number
  gap: GapDirection | null
  /** How many things have a dot. */
  things: number
  /** The names placed, in order. */
  names: string[]
  /** The name the drawing carries. */
  label: string
  /** The tapped wall's midpoint in px, when one is tapped. */
  wallMid: PlanXY | null
  /** The tile size, in px. */
  tile: number
}

/**
 * The live map's name: "Floor map.", how much is seen and which way the biggest gap lies. "Looks complete." is said
 * only when the verdict is Ready; the tiles never decide it.
 */
export function footprintSpeech(input: { ready: boolean, share: number, gap: GapDirection | null }): string {
  let text = 'Floor map. ' + (input.ready ? 'Looks complete.' : input.share > 0.6 ? 'Mostly seen.' : 'Partly seen.')
  if (input.ready) return text
  if (input.gap === 'left' || input.gap === 'right') text += ` Some floor to your ${input.gap} isn't covered yet.`
  else if (input.gap === 'ahead') text += " Some floor ahead isn't covered yet."
  else if (input.gap === 'behind') text += " Some floor behind you isn't covered yet."
  return text
}

/** The screen-reader name of a finished plan. `unnamed` says what it is of while it has no name. */
export function planLabel(name: string, unnamed = 'this room'): string {
  return `Plan of ${name.trim() || unnamed}.`
}

/** Keeps a live map's name steady: it changes at most every `FOOTPRINT_LABEL_INTERVAL_MS`. */
export class FootprintLabel {
  private text = ''
  private changedAt = Number.NEGATIVE_INFINITY

  /** The name to show at `nowMs`, given the sentence the drawing would say now. */
  next(sentence: string, nowMs: number): string {
    if (sentence === this.text) return this.text
    if (!this.text || nowMs - this.changedAt >= FOOTPRINT_LABEL_INTERVAL_MS) {
      this.text = sentence
      this.changedAt = nowMs
    }
    return this.text
  }
}

/**
 * The room cropped to `max` tiles around you each way it is bigger, so a long walk keeps you in view. Things, the path
 * and walls move with the crop.
 */
export function cropAround(room: FootprintRoom, max: number): FootprintRoom {
  if (room.cols <= max && room.rows <= max) return room
  const you = room.you
  const start = (size: number, at: number | undefined): number =>
    size <= max ? 0 : Math.max(0, Math.min(size - max, Math.round((at ?? size / 2) - max / 2)))
  const c0 = start(room.cols, you?.x)
  const r0 = start(room.rows, you?.y)
  const cols = Math.min(room.cols, max)
  const rows = Math.min(room.rows, max)
  const tiles: Array<TileState | null> = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) tiles.push(room.tiles[(r + r0) * room.cols + (c + c0)] ?? null)
  const within = (x: number, y: number): boolean => x >= 0 && y >= 0 && x <= cols && y <= rows
  return {
    ...room,
    cols,
    rows,
    tiles,
    path: room.path?.map(([x, y]) => [x - c0, y - r0] as const),
    you: you ? { ...you, x: you.x - c0, y: you.y - r0 } : you,
    things: room.things?.map((th) => ({ ...th, x: th.x - c0, y: th.y - r0 })).filter((th) => within(th.x, th.y)),
    walls: room.walls?.map(([x1, y1, x2, y2]) => [x1 - c0, y1 - r0, x2 - c0, y2 - r0] as const),
  }
}

function resolve(options: FootprintOptions): Resolved & { verdictReady: boolean } {
  const preset = FOOTPRINT_PRESETS[options.preset ?? 'plan']
  const o: Resolved = { ...DEFAULTS, ...preset }
  const set = <K extends keyof Resolved>(key: K, value: Resolved[K] | undefined): void => {
    if (value !== undefined) o[key] = value
  }
  set('state', options.state)
  set('w', options.width)
  set('h', options.height)
  set('tile', options.tile)
  set('pad', options.pad)
  set('align', options.align)
  set('you', options.you)
  set('path', options.path)
  set('scale', options.scale)
  set('scaleAt', options.scaleAt)
  set('dots', options.dots)
  set('dotMin', options.dotMin)
  set('only', options.only)
  set('names', options.names)
  set('nameCase', options.nameCase)
  set('labelRoom', options.labelRoom)
  set('intTile', options.intTile)
  set('tileOpacity', options.tileOpacity)
  set('heading', options.heading)
  set('compass', options.compass)
  set('compassStart', options.compassStart)
  set('walls', options.walls)
  set('wallTap', options.wallTap)
  set('fit', options.fit)
  let verdictReady = options.verdictReady === true
  if (o.state === 'ready') {
    verdictReady = true
    if (options.you === undefined) o.you = true
  }
  if (o.state === 'paused') o.you = false
  if (options.tileOpacity === undefined) {
    if (o.state === 'notLinedUp') o.tileOpacity = 0.6
    // The design: tiles at 50% with the word Paused.
    if (o.state === 'paused') o.tileOpacity = 0.5
  }
  return { ...o, verdictReady }
}

/** What the arrow and its word take in the top right corner: down from the padding and in from it. */
const COMPASS_DOWN = 44
const COMPASS_IN = 30

/** The drawing's size and tile size (the kit's `sizeOf`). */
function sizeOf(o: Pick<Resolved, 'w' | 'h' | 'tile' | 'pad' | 'scale' | 'scaleAt' | 'compass' | 'fit' | 'intTile'>, cols: number, rows: number, measure: MeasureText): { W: number, H: number, t: number } {
  let W = o.w ?? 0
  let H = o.h ?? 0
  if (o.tile) {
    const t = o.tile
    if (!W) W = cols * t + 2 * o.pad
    if (!H) H = rows * t + 2 * o.pad + (o.scale && o.scaleAt === 'bottom' ? 24 : 0)
    return { W, H, t }
  }
  if (!W) W = 379
  const reserveB = o.scale && o.scaleAt === 'bottom' ? 20 : 0
  if (!cols || !rows) return { W, H: H || Math.round(2 * o.pad + reserveB), t: 0 }
  let t1 = (W - 2 * o.pad) / cols
  if (!H) {
    if (o.intTile) t1 = Math.floor(t1)
    H = Math.round(rows * t1 + 2 * o.pad + reserveB)
  }
  const tw = (W - 2 * o.pad) / cols
  const th = (H - 2 * o.pad - reserveB) / rows
  let tt = Math.min(tw, th)
  // The 1 m bar stands beside the room: a wide, short room is drawn a little smaller so the bar's two tiles fit there too.
  if (o.scale && o.scaleAt === 'right') tt = Math.min(tt, (W - 2 * o.pad - measure(FOOTPRINT_SCALE_LABEL, 13) - 10) / (cols + 2))
  // The arrow stands clear of the tiles, over the room or beside it, whichever leaves the room bigger.
  if (o.compass !== undefined) tt = Math.min(tt, Math.max((H - 2 * o.pad - reserveB - COMPASS_DOWN) / rows, (W - 2 * o.pad - 2 * COMPASS_IN) / cols))
  if (o.fit) tt = Math.min(tt, (W - 2 * o.pad) / o.fit[0])
  if (o.intTile && tt >= 8) tt = Math.floor(tt)
  return { W, H, t: tt }
}

/** One room drawn as an `<svg>`, with what it shows. */
export function drawFootprint(doc: Document, input: FootprintRoom, options: FootprintOptions = {}): { svg: SVGSVGElement, info: FootprintInfo } {
  const o = resolve(options)
  const measure = options.measure ?? manropeMeasure(doc)
  const room = o.fit ? cropAround(input, o.fit[1]) : input
  // Turned, the room takes the width and height its corners reach. A tile of whole pixels would make it jump as it turns.
  const turn = options.turn ?? 0
  const across = Math.abs(Math.cos(turn * Math.PI / 180))
  const along = Math.abs(Math.sin(turn * Math.PI / 180))
  const cols = turn ? room.cols * across + room.rows * along : room.cols
  const rows = turn ? room.cols * along + room.rows * across : room.rows
  const { W, H, t: whole } = sizeOf(turn ? { ...o, intTile: false } : o, cols, rows, measure)
  let t = whole
  const rw = cols * t
  const rh = rows * t
  const reserveB = o.scale && o.scaleAt === 'bottom' ? 20 : 0
  let ox = o.align === 'left' ? o.pad : (W - rw) / 2
  if (o.scale && o.scaleAt === 'right' && o.align !== 'left') {
    // Room for the bar: centre the room in the space left of it when the frame is wide enough.
    const need = 2 * t + measure(FOOTPRINT_SCALE_LABEL, 13) + 16
    if (W - rw - 2 * o.pad >= 2 * need) ox = (W - rw) / 2
    else ox = o.pad + Math.max(0, (W - 2 * o.pad - rw - need) / 2)
  }
  let oy = o.pad + (H - 2 * o.pad - reserveB - rh) / 2
  if (o.compass !== undefined && ox + rw > W - o.pad - COMPASS_IN) oy = Math.max(oy, o.pad + COMPASS_DOWN)
  if (o.align === 'left') oy = o.pad
  ox = Math.round(ox)
  oy = Math.round(oy)
  const view = options.view ?? WHOLE_PLAN
  if (view.scale > 1) {
    t *= view.scale
    ox = ox * view.scale + view.x
    oy = oy * view.scale + view.y
  }

  const svg = svgEl(doc, 'svg', {
    class: room.outline && !o.walls ? 'fp-footprint-svg is-map' : 'fp-footprint-svg',
    width: W,
    height: H,
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'data-state': o.state,
  }) as SVGSVGElement

  const live = o.state === 'live' || o.state === 'paused'
  const share = seenShare(room)
  let gap: GapDirection | null = null
  if (options.gap !== undefined) gap = options.gap
  else if (live) gap = gapDirection(room).dir
  const info: FootprintInfo = { share, gap, things: 0, names: [], label: '', wallMid: null, tile: t }

  if (t > 0) {
    drawRoom(doc, svg, room, o, {
      W, H, t, ox: ox + (cols - room.cols) * t / 2, oy: oy + (rows - room.rows) * t / 2, zoomed: view.scale > 1, turn, foot: oy + rows * t,
    }, info, measure)
  }
  if (o.compass !== undefined) drawCompass(doc, svg, W, o.pad, o.compass, o.compassStart ? FOOTPRINT_START : FOOTPRINT_NORTH, view.scale > 1)

  let label = options.alt
  if (!label) {
    if (o.state === 'live' || o.state === 'paused' || o.state === 'ready') {
      label = footprintSpeech({ ready: o.verdictReady, share, gap: options.directionTrusted === false ? null : gap })
    } else {
      label = planLabel(room.name)
    }
  }
  info.label = label
  svg.setAttribute('aria-label', label)
  return { svg, info }
}

function drawRoom(
  doc: Document,
  svg: Element,
  room: FootprintRoom,
  o: Resolved,
  /** `ox`, `oy`: the room's corner before its turn about its own middle. `foot`: how far down it reaches once turned. */
  at: { W: number, H: number, t: number, ox: number, oy: number, zoomed: boolean, turn: number, foot: number },
  info: FootprintInfo,
  measure: MeasureText,
): void {
  const { W, H, t, ox, oy, zoomed, turn, foot } = at
  const midX = ox + room.cols * t / 2
  const midY = oy + room.rows * t / 2
  // What lies on the floor turns as one. Dots, names, the arrow and the bar are drawn upright where the turn puts them.
  const floor = turn ? svgEl(doc, 'g', { class: 'fp-turned', transform: `rotate(${r2(turn)} ${r2(midX)} ${r2(midY)})` }, svg) : svg
  const cos = Math.cos(turn * Math.PI / 180)
  const sin = Math.sin(turn * Math.PI / 180)
  const spot = (x: number, y: number): Point => {
    const px = ox + x * t
    const py = oy + y * t
    return turn ? { x: midX + (px - midX) * cos - (py - midY) * sin, y: midY + (px - midX) * sin + (py - midY) * cos } : { x: px, y: py }
  }
  const tileAt = (x: number, y: number): TileState | null => {
    const c = Math.floor(x)
    const r = Math.floor(y)
    return c < 0 || r < 0 || c >= room.cols || r >= room.rows ? null : room.tiles[r * room.cols + c] ?? null
  }
  const live = o.state === 'live' || o.state === 'paused'

  const tiles = svgEl(doc, 'g', { class: 'fp-tiles', opacity: o.tileOpacity < 1 ? o.tileOpacity : null }, floor)
  if (room.outline && !o.walls) drawMap(doc, tiles, room, ox, oy, t)
  else drawTiles(doc, tiles, room, ox, oy, t)
  if (room.guidePoint && o.state !== 'paused' && tileAt(...room.guidePoint)) {
    const [x, y] = room.guidePoint
    svgEl(doc, 'circle', {
      class: 'fp-guide-tile', cx: r2(ox+x*t), cy: r2(oy+y*t), r: r2(Math.max(4, t*.47)),
      fill: 'none', stroke: '#ffcf74', 'stroke-width': 2.5,
    }, floor)
  }

  const you = room.you
  const showYou = o.you && !!you && o.state !== 'paused' && o.state !== 'finished'
  const lw = t >= 9 ? 2 : 1.5
  const obstacles: Obstacle[] = []
  const angle = (): number => (o.heading !== undefined ? ((o.heading - 90) * Math.PI) / 180 : Math.atan2(you!.heading[1], you!.heading[0]))

  // You see a 60 degree wedge at 30%, under the path and the dots, clipped to the room's floor.
  if (showYou) {
    const clipId = uid('fp-clip')
    const defs = svgEl(doc, 'defs', {}, floor)
    const clip = svgEl(doc, 'clipPath', { id: clipId }, defs)
    svgEl(doc, 'rect', { x: ox, y: oy, width: room.cols * t, height: room.rows * t }, clip)
    const ex = ox + you!.x * t
    const ey = oy + you!.y * t
    const ang = angle()
    const rad = Math.max(2.6 * t, 34)
    const a1 = ang - Math.PI / 6
    const a2 = ang + Math.PI / 6
    svgEl(doc, 'path', {
      d: `M${r2(ex)} ${r2(ey)} L${r2(ex + rad * Math.cos(a1))} ${r2(ey + rad * Math.sin(a1))} A${r2(rad)} ${r2(rad)} 0 0 1 ${r2(ex + rad * Math.cos(a2))} ${r2(ey + rad * Math.sin(a2))} Z`,
      class: 'fp-wedge',
      'clip-path': `url(#${clipId})`,
    }, floor)
  }

  // The path you walked: a 2 px trail on a Night casing, so it reads on the tiles.
  const path = room.path ?? []
  if (o.path && path.length > 1) {
    const d = path.map((p, i) => `${i ? 'L' : 'M'}${r2(ox + p[0] * t)} ${r2(oy + p[1] * t)}`).join(' ')
    const dim = o.state === 'paused' ? 0.5 : null
    svgEl(doc, 'path', { d, class: 'fp-casing', 'stroke-width': lw + 2.5, opacity: dim }, floor)
    svgEl(doc, 'path', { d, class: 'fp-trail', 'stroke-width': lw, opacity: dim }, floor)
  }

  // Things: dots only where the floor has been seen on a live walk, all of them otherwise.
  const shown: FootprintThing[] = []
  if (o.dots) {
    const dg = svgEl(doc, 'g', { class: 'fp-things', opacity: o.state === 'paused' ? 0.5 : o.tileOpacity < 1 ? o.tileOpacity : null }, svg)
    for (const th of room.things ?? []) {
      if (o.only && !o.only.includes(th.id)) continue
      if (o.dotMin && (th.size || 0) < o.dotMin) continue
      if (live && tileAt(th.x, th.y) !== 'seen') continue
      const { x: cx, y: cy } = spot(th.x, th.y)
      const rr = drawDot(doc, dg, cx, cy, t)
      obstacles.push({ x: cx - rr - 1, y: cy - rr - 1, w: 2 * rr + 2, h: 2 * rr + 2, id: th.id })
      shown.push(th)
    }
  }
  info.things = shown.length

  // You: a sage arrow with a Night outline.
  if (showYou) {
    const { x: ax, y: ay } = spot(you!.x, you!.y)
    const deg = o.heading !== undefined ? o.heading : (Math.atan2(you!.heading[1], you!.heading[0]) * 180) / Math.PI + 90
    const s = Math.max(13, Math.min(22, t * 0.9)) / 14
    const yg = svgEl(doc, 'g', { transform: `translate(${r2(ax)} ${r2(ay)}) rotate(${r2(deg + turn)}) scale(${r2(s)})` }, svg)
    svgEl(doc, 'path', { d: 'M0 -8 L6 6 L0 3 L-6 6 Z', class: 'fp-you', 'stroke-width': 3 / s, 'paint-order': 'stroke' }, yg)
    obstacles.push({ x: ax - 10 * s, y: ay - 10 * s, w: 20 * s, h: 20 * s, id: '_you' })
  }

  if (o.walls) info.wallMid = drawWalls(doc, floor, room, ox, oy, t, o.wallTap)

  // The 1 m bar.
  const bounds = { x: 3, y: 3, w: W - 6, h: H - 6 }
  if (o.scale) {
    const half = zoomed && 2 * t > SCALE_BAR_MAX_PX
    const L = half ? t : 2 * t
    const said = half ? FOOTPRINT_HALF_SCALE_LABEL : FOOTPRINT_SCALE_LABEL
    const lw2 = measure(said, 13) + 6
    let sx: number
    let sy: number
    if (o.scaleAt === 'bottom') {
      sx = W - o.pad - L - lw2 - 2
      sy = H - o.pad - 7
      if (W < 160) sx = ox + room.cols * t - L - lw2
    } else {
      sx = W - o.pad - L - lw2
      sy = foot - 7
    }
    const sg = svgEl(doc, 'g', { class: 'fp-scale-bar' }, svg)
    // Zoomed in, the tiles run under the bar, so it keeps to the corner on a plate.
    if (zoomed) {
      sx = W - o.pad - L - lw2
      sy = H - o.pad - 7
      svgEl(doc, 'rect', { x: r2(sx - 8), y: r2(sy - 12), width: r2(L + lw2 + 14), height: 24, rx: 6, class: 'fp-zoom-plate' }, sg)
    }
    svgEl(doc, 'path', {
      d: `M${r2(sx)} ${r2(sy - 4)} V${r2(sy + 4)} M${r2(sx)} ${r2(sy)} H${r2(sx + L)} M${r2(sx + L)} ${r2(sy - 4)} V${r2(sy + 4)}`,
      class: 'fp-scale',
    }, sg)
    svgText(doc, { x: r2(sx + L + 6), y: r2(sy + 4.5), class: 'fp-scale-t' }, said, sg)
    obstacles.push(zoomed
      ? { x: sx - 8, y: sy - 12, w: L + lw2 + 14, h: 24, id: '_scale' }
      : { x: sx - 2, y: sy - 9, w: L + lw2 + 6, h: 18, id: '_scale' })
  }
  if (zoomed && o.compass !== undefined) obstacles.push({ ...compassPlate(W, o.pad), id: '_compass' })

  // Names: up to 8, biggest and surest first, never overlapping.
  if (o.names !== false && shown.length) {
    // Zoomed in, the names go to the things in view.
    const inView = zoomed ? shown.filter((th) => inside({ ...spot(th.x, th.y), w: 0, h: 0 }, bounds)) : shown
    const want = namedThings(inView, o.names)
    const labelBounds = o.labelRoom ? { x: 0, y: 0, w: W, h: H } : bounds
    const placed = placeLabels(doc, svg, want.map((th) => ({
      id: th.id,
      text: o.nameCase === 'title' ? th.name : (th.ar ?? th.name.toLowerCase()),
      ...spot(th.x, th.y),
    })), obstacles, labelBounds, 13, dotSize(t) / 2 + 5, measure)
    info.names = placed.map((p) => p.text)
  }

  if (o.state === 'paused') {
    const pw = measure(FOOTPRINT_PAUSED, 13) + 20
    const ph = 24
    const px = ox + (room.cols * t) / 2 - pw / 2
    const py = oy + (room.rows * t) / 2 - ph / 2
    svgEl(doc, 'rect', { x: r2(px), y: r2(py), width: r2(pw), height: ph, rx: 12, class: 'fp-paused-plate' }, svg)
    svgText(doc, { x: r2(px + pw / 2), y: r2(py + 16.5), 'text-anchor': 'middle', class: 'fp-paused-t' }, FOOTPRINT_PAUSED, svg)
  }
  if (o.state === 'notLinedUp') {
    svgEl(doc, 'rect', {
      x: r2(ox - 2.5), y: r2(oy - 2.5), width: r2(room.cols * t + 5), height: r2(room.rows * t + 5), rx: 3,
      class: 'fp-dash', 'stroke-width': t < 6 ? 1 : 1.5, 'stroke-dasharray': t < 6 ? '3 2' : '5 4',
    }, floor)
  }
}

/** The plate under the arrow and its word once the tiles of a zoomed plan run under them. */
const compassPlate = (W: number, pad: number): Box => ({ x: W - pad - 31, y: pad - 5, w: 42, h: 50 })

/** An arrow pointing north, or the way the walk started, with its word under it: top right, turned `deg` clockwise from the top of the plan. */
function drawCompass(doc: Document, svg: Element, W: number, pad: number, deg: number, word: string, plated: boolean): void {
  const cx = W - pad - 10
  const cy = pad + 11
  const g = svgEl(doc, 'g', { class: 'fp-compass', 'aria-hidden': 'true' }, svg)
  if (plated) {
    const { x, y, w, h: height } = compassPlate(W, pad)
    svgEl(doc, 'rect', { x: r2(x), y: r2(y), width: w, height, rx: 6, class: 'fp-zoom-plate' }, g)
  }
  const a = svgEl(doc, 'g', { transform: `translate(${r2(cx)} ${r2(cy)}) rotate(${r2(deg)})` }, g)
  svgEl(doc, 'path', { d: 'M0 9 V-4', class: 'fp-compass-needle' }, a)
  svgEl(doc, 'path', { d: 'M0 -11 L5 -2.5 L-5 -2.5 Z', class: 'fp-compass-arrow' }, a)
  svgText(doc, { x: r2(cx), y: r2(cy + 27), 'text-anchor': 'middle', class: 'fp-scale-t' }, word, g)
}

/** One room drawn, in a `div.fp-footprint` sized to it. */
export function fpFootprint(doc: Document, room: FootprintRoom, options: FootprintOptions = {}): HTMLElement {
  const { svg } = drawFootprint(doc, room, options)
  return h(doc, 'div', `fp-footprint is-${options.preset ?? 'plan'}`, {}, [svg])
}

interface CameraPanel {
  width: number
  height: number
  scale: (tile: number) => void
  redraw?: () => void
}

/**
 * A footprint that redraws, for a live walk: the same element throughout, its name changed at most every 10 s and
 * never announced (no live region).
 */
export class FootprintView {
  readonly el: HTMLElement
  private readonly doc: Document
  private readonly preset: FootprintPreset
  private readonly label = new FootprintLabel()
  private panel?: CameraPanel

  constructor(doc: Document, preset: FootprintPreset = 'panel') {
    this.doc = doc
    this.preset = preset
    this.el = h(doc, 'div', `fp-footprint is-${preset}`)
  }

  /**
   * Fit the radar to its own grid cell. The ruler lives beside the plane counts, outside the SVG.
   * Observe only the map, so rotating a paused walk redraws it without a layout read on each frame.
   */
  observePanel(scaleElement: HTMLElement): () => void {
    const ruler = h(this.doc, 'span', 'fp-radar-ruler', { 'aria-hidden': 'true' })
    const label = h(this.doc, 'span')
    scaleElement.replaceChildren(ruler, label)
    const defaults = resolve({ preset: 'panel', scale: false })
    const panel: CameraPanel = {
      width: defaults.w!,
      height: defaults.h!,
      scale: (tile) => {
        // Before the first pose, use the same 5 m fit as the first tile of a walk.
        if (!tile) tile = sizeOf({ ...defaults, w: panel.width, h: panel.height }, 1, 1, manropeMeasure(this.doc)).t
        const metre = tile / FOOTPRINT_TILE_M
        // Keep a metre across phone sizes. On wider panels shorten the bar for the longer centimetre label.
        const cm = metre <= 32 ? 100 : metre <= 52 ? 50 : metre <= 104 ? 25 : 10
        const text = cm === 100 ? FOOTPRINT_SCALE_LABEL : `${cm} cm`
        if (label.textContent !== text) label.textContent = text
        ruler.style.setProperty('width', `${r2(metre * cm / 100)}px`)
      },
    }
    this.panel = panel
    panel.scale(0)
    const Observer = this.doc.defaultView?.ResizeObserver
    const observer = Observer && new Observer(([entry]) => {
      if (!entry || this.panel !== panel) return
      const { width, height } = entry.contentRect
      if (width <= 2 * defaults.pad || height <= 2 * defaults.pad) return
      if (width === panel.width && height === panel.height) return
      panel.width = width
      panel.height = height
      if (panel.redraw) panel.redraw()
      else panel.scale(0)
    })
    observer?.observe(this.el)
    return () => {
      observer?.disconnect()
      if (this.panel === panel) this.panel = undefined
    }
  }

  /** Draws `room` as it is at `nowMs`. */
  draw(room: FootprintRoom, options: Omit<FootprintOptions, 'preset'>, nowMs: number): FootprintInfo {
    const panel = this.panel
    const frame = panel && { width: panel.width, height: panel.height, scale: false }
    const { svg, info } = drawFootprint(this.doc, room, { ...options, preset: this.preset, ...frame })
    if (panel) {
      panel.redraw = () => this.draw(room, options, nowMs)
      panel.scale(info.tile)
    }
    const state = svg.getAttribute('data-state')
    if (!options.alt && (state === 'live' || state === 'paused' || state === 'ready')) {
      info.label = this.label.next(info.label, nowMs)
      svg.setAttribute('aria-label', info.label)
    }
    for (const child of Array.from(this.el.children)) child.remove()
    this.el.append(svg)
    return info
  }
}

/* ------------------------------------------------------------ Home's place plan */

/** A room on a place plan: where its top left corner sits in tiles and its turn while it is dragged into place. */
export interface PlacedRoom {
  room: FootprintRoom
  x: number
  y: number
  /** Degrees, while it is dragged (A26). */
  rot?: number
  /** Being dragged: at 60% with a dashed outline. */
  drag?: boolean
  /** Where it was dragged to while a match shows elsewhere: its dashed outline alone, at half strength (A26b). */
  ghost?: boolean
}

export interface PlacePlanOptions {
  /** The place's name, for the screen-reader name. */
  place: string
  width?: number
  height?: number
  pad?: number
  names?: boolean
  dots?: boolean
  /** This room at full strength, the others at 60%. */
  highlight?: string
  tileOpacity?: number
  /** The 64 px plan on a place card: no names, no dots. */
  thumb?: boolean
  walls?: boolean
  /** A tapped wall: the room's id and the wall's index. */
  wallTap?: readonly [string, number]
  /** Dots are drawn as for tiles no bigger than this, in px. */
  dotTile?: number
  /**
   * Marks the things with a pin that says what each is, in place of the dots: this gives a thing's icon, as the elements
   * of a 24 px box. The biggest and surest have the pins. One with no room for a pin, or one to check, is a dot. Looked at
   * closer, more have pins and the ones with room for it their names.
   */
  pins?: (thing: FootprintThing) => string
  /** The marker picked: drawn last, in the accent, with its name. */
  picked?: string | null
  alt?: string
  measure?: MeasureText
  /** Looked at closer (./plan-zoom.ts): names and dots keep their size. */
  view?: PlanView
  /** The plan's extent in tiles. Kept while a room is dragged (A26), so the plan holds still under the finger. */
  bounds?: { minX: number, minY: number, maxX: number, maxY: number }
}

/** A thing's marker on a place plan, in px of the drawing, for a tap on it. */
export interface PlanMarker { id: string, x: number, y: number }

/** A pin's radius and its icon's size, in px, whatever the plan's scale. */
const PIN_R = 11
const PIN_ICON = 13
const PIN_DOT_R = 4
/** Names join the pins once the plan is looked at this much closer: the whole plan stays clear. */
const PIN_NAMES_SCALE = 1.5

/**
 * The things' markers. A pin never covers another, so where things crowd the less sure ones are dots, moved to the rim of
 * a pin that would hide them. Every thing given has a marker.
 */
function drawPins(
  doc: Document, svg: Element, things: ReadonlyArray<PlanMarker & { thing: FootprintThing }>, iconOf: (thing: FootprintThing) => string, picked: string | null,
): { markers: PlanMarker[], pinned: Array<PlanMarker & { thing: FootprintThing }> } {
  const first = (id: string): number => (id === picked ? 1 : 0)
  const ranked = [...things].sort((a, b) => first(b.id) - first(a.id) || b.thing.size - a.thing.size || (b.thing.confidence ?? 0) - (a.thing.confidence ?? 0))
  const pinned: Array<PlanMarker & { thing: FootprintThing }> = []
  const dots: PlanMarker[] = []
  for (const one of ranked) {
    const near = pinned.filter((pin) => Math.hypot(pin.x - one.x, pin.y - one.y) < 2 * PIN_R + 2)
    if (near.length === 0 && (!one.thing.unsure || one.id === picked)) {
      pinned.push(one)
      continue
    }
    const over = near.find((pin) => Math.hypot(pin.x - one.x, pin.y - one.y) < PIN_R + PIN_DOT_R)
    const away = over ? Math.atan2(one.y - over.y, one.x - over.x) : 0
    dots.push(over
      ? { id: one.id, x: over.x + Math.cos(away) * (PIN_R + PIN_DOT_R), y: over.y + Math.sin(away) * (PIN_R + PIN_DOT_R) }
      : { id: one.id, x: one.x, y: one.y })
  }
  const g = svgEl(doc, 'g', { class: 'fp-pins' }, svg)
  for (const dot of dots) svgEl(doc, 'circle', { cx: r2(dot.x), cy: r2(dot.y), r: PIN_DOT_R, class: 'fp-pin-dot', 'data-thing': dot.id }, g)
  for (const pin of [...pinned].reverse()) {
    const at = svgEl(doc, 'g', { class: `fp-pin${pin.id === picked ? ' is-picked' : ''}`, 'data-thing': pin.id }, g)
    svgEl(doc, 'circle', { cx: r2(pin.x), cy: r2(pin.y), r: PIN_R, class: 'fp-pin-back' }, at)
    const icon = svgEl(doc, 'g', { class: 'fp-pin-icon', transform: `translate(${r2(pin.x - PIN_ICON / 2)} ${r2(pin.y - PIN_ICON / 2)}) scale(${r2(PIN_ICON / 24)})` }, at)
    icon.innerHTML = iconOf(pin.thing)
  }
  return { markers: [...pinned.map(({ id, x, y }) => ({ id, x, y })), ...dots], pinned }
}

/** "A, B and C". */
function listWords(words: readonly string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : (words[0] ?? '')
}

/** Home's place plan: the lined-up rooms at one scale, names on plates inside each room. */
export function drawPlacePlan(doc: Document, rooms: readonly PlacedRoom[], options: PlacePlanOptions): { svg: SVGSVGElement, tile: number, width: number, height: number, offX: number, offY: number, markers: PlanMarker[] } {
  const thumb = options.thumb === true
  const names = thumb ? false : options.names !== false
  const dots = thumb ? false : options.dots !== false
  const pad = options.pad ?? (thumb ? 7 : 14)
  const tileOpacity = options.tileOpacity ?? 1
  const measure = options.measure ?? manropeMeasure(doc)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of rooms) {
    const ext = p.rot ? 0.8 : 0
    minX = Math.min(minX, p.x - ext)
    minY = Math.min(minY, p.y - ext)
    maxX = Math.max(maxX, p.x + p.room.cols + ext)
    maxY = Math.max(maxY, p.y + p.room.rows + ext)
  }
  if (options.bounds) ({ minX, minY, maxX, maxY } = options.bounds)
  const W = options.width ?? 379
  const spanX = maxX - minX
  const spanY = maxY - minY
  let t = rooms.length ? (W - 2 * pad) / spanX : 0
  const H = options.height ?? Math.round(spanY * t + 2 * pad)
  if (rooms.length) t = Math.min(t, (H - 2 * pad) / spanY)
  let offX = (W - spanX * t) / 2 - minX * t
  let offY = (H - spanY * t) / 2 - minY * t
  const view = options.view ?? WHOLE_PLAN
  if (view.scale > 1) {
    t *= view.scale
    offX = offX * view.scale + view.x
    offY = offY * view.scale + view.y
  }

  const svg = svgEl(doc, 'svg', { class: rooms.some((p) => p.room.outline) ? 'fp-footprint-svg is-map' : 'fp-footprint-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img' }) as SVGSVGElement
  const obstacles: Obstacle[] = []
  const labels: Array<LabelItem & { roomId: string }> = []
  const toPin: Array<PlanMarker & { thing: FootprintThing }> = []
  const dt = Math.min(t, options.dotTile ?? 14)
  rooms.forEach((p, index) => {
    const rm = p.room
    const roomId = rm.id ?? String(index)
    const ox = offX + p.x * t
    const oy = offY + p.y * t
    const dim = options.highlight && options.highlight !== roomId ? 0.6 : 1
    // The room picked in the editor keeps its dashed outline and is at full strength.
    const opacity = p.drag ? (options.highlight === roomId ? 1 : 0.6) : dim * tileOpacity
    const g = svgEl(doc, 'g', { class: 'fp-place-room', opacity: opacity < 1 ? opacity : null }, svg)
    const turn = p.rot ? `rotate(${p.rot} ${r2(ox + (rm.cols * t) / 2)} ${r2(oy + (rm.rows * t) / 2)})` : null
    if (turn) g.setAttribute('transform', turn)
    if (p.ghost) {
      g.setAttribute('opacity', '0.5')
      svgEl(doc, 'rect', { x: r2(ox - 3), y: r2(oy - 3), width: r2(rm.cols * t + 6), height: r2(rm.rows * t + 6), rx: 4, class: 'fp-dash' }, g)
      return
    }
    if (rm.outline) drawMap(doc, g, rm, ox, oy, t)
    else drawTiles(doc, g, rm, ox, oy, t)
    if (dots) {
      for (const th of rm.things ?? []) {
        const cx = ox + th.x * t
        const cy = oy + th.y * t
        if (options.pins) {
          toPin.push({ id: th.id, x: cx, y: cy, thing: th })
          continue
        }
        const rr = drawDot(doc, g, cx, cy, dt)
        if (!p.rot) obstacles.push({ x: cx - rr - 1, y: cy - rr - 1, w: 2 * rr + 2, h: 2 * rr + 2, id: roomId + th.id })
      }
    }
    if (options.walls && !p.rot) drawWalls(doc, svg, rm, ox, oy, t, options.wallTap && options.wallTap[0] === roomId ? options.wallTap[1] : -1)
    if (p.drag) {
      const dash = svgEl(doc, 'rect', { x: r2(ox - 3), y: r2(oy - 3), width: r2(rm.cols * t + 6), height: r2(rm.rows * t + 6), rx: 4, class: 'fp-dash' }, svg)
      if (turn) dash.setAttribute('transform', turn)
    }
    if (names && rm.name) {
      const [lx, ly] = rm.label ?? [rm.cols / 2, rm.rows / 2]
      labels.push({ id: `_room${roomId}`, text: rm.name, x: ox + lx * t, y: oy + ly * t, roomId })
    }
  })
  const { markers, pinned } = options.pins ? drawPins(doc, svg, toPin, options.pins, options.picked ?? null) : { markers: [], pinned: [] }
  for (const { id, x, y } of markers) obstacles.push({ x: x - PIN_R, y: y - PIN_R, w: 2 * PIN_R, h: 2 * PIN_R, id })
  const plates: Box[] = []
  if (names) {
    const placed = plates
    const g2 = svgEl(doc, 'g', { class: 'fp-labels' }, svg)
    for (const lb of labels) {
      const w = Math.ceil(measure(lb.text, 14) + 14)
      const hgt = 22
      // Spots around the label point. Never on another name; if every spot covers a dot, the one that covers fewest.
      const tries: Array<readonly [number, number]> = [
        [0, 0], [0, -0.6], [0, 0.6], [-0.8, 0], [0.8, 0], [0, -1.2], [0, 1.2], [-1, -0.8], [1, 0.8],
        [-1, 0.8], [1, -0.8], [0, -1.8], [0, 1.8], [-1.6, 0], [1.6, 0], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5],
      ]
      // Among pins it takes more looking: every spot up to five label heights off, the nearest first.
      if (options.pins) {
        for (let dy = -5; dy <= 5; dy += 0.25) for (let dx = -5; dx <= 5; dx += 0.25) tries.push([dx * hgt / t, dy * hgt / t])
        tries.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
      }
      let best: Box | null = null
      let bestHits = Infinity
      for (const [dx, dy] of tries) {
        const cx = lb.x + dx * t
        const cy = lb.y + dy * t
        const cand = { x: cx - w / 2, y: cy - hgt / 2, w, h: hgt }
        if (cand.x < 2 || cand.y < 2 || cand.x + w > W - 2 || cand.y + hgt > H - 2) continue
        if (placed.some((p) => overlaps(cand, p))) continue
        const hits = obstacles.filter((ob) => overlaps(cand, ob)).length
        if (hits < bestHits) {
          best = cand
          bestHits = hits
        }
        if (!hits) break
      }
      if (!best) continue
      placed.push(best)
      const lg = svgEl(doc, 'g', { 'data-room': lb.roomId, opacity: options.highlight && options.highlight !== lb.roomId ? 0.6 : null }, g2)
      svgEl(doc, 'rect', { x: r2(best.x), y: r2(best.y), width: w, height: hgt, rx: 5, class: 'fp-plate' }, lg)
      svgText(doc, { x: r2(best.x + w / 2), y: r2(best.y + 15.5), 'text-anchor': 'middle', class: 'fp-room' }, lb.text, lg)
    }
  }
  const named = pinned.filter(({ id }) => id === options.picked || view.scale >= PIN_NAMES_SCALE)
  if (named.length) {
    placeLabels(doc, svg, named.map(({ id, thing, x, y }) => ({ id, text: thing.name, x, y })), [...obstacles, ...plates.map((plate) => ({ ...plate, id: '' }))],
      { x: 2, y: 2, w: W - 4, h: H - 4 }, 13, PIN_R + 2, measure)
  }
  const said = listWords(rooms.filter((p) => !p.ghost && p.room.name).map((p) => p.room.name))
  const marked = markers.length ? ` ${markers.length} ${markers.length === 1 ? 'thing' : 'things'} marked.` : ''
  svg.setAttribute('aria-label', options.alt ?? `Plan of ${options.place}${said ? `: ${said}` : ''}.${marked}`)
  return { svg, tile: t, width: W, height: H, offX, offY, markers }
}

/** Home's place plan in a `div.fp-footprint`. */
export function fpPlacePlan(doc: Document, rooms: readonly PlacedRoom[], options: PlacePlanOptions): HTMLElement {
  return h(doc, 'div', `fp-footprint ${options.thumb ? 'is-place-thumb' : 'is-place'}`, {}, [drawPlacePlan(doc, rooms, options).svg])
}

/* ------------------------------------------------------------ the empty plan (A06) */

/** The empty plan: a field of hairline dots, never tiles, so it can't be read as floor not seen. Hidden from readers. */
export function fpEmptyPlan(doc: Document, options: { width?: number, height?: number, step?: number } = {}): HTMLElement {
  const W = options.width ?? 379
  const H = options.height ?? 160
  const step = options.step ?? 16
  const svg = svgEl(doc, 'svg', { class: 'fp-footprint-svg', width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' })
  const cols = Math.floor((W - 16) / step)
  const rows = Math.floor((H - 16) / step)
  const x0 = (W - (cols - 1) * step) / 2
  const y0 = (H - (rows - 1) * step) / 2
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) svgEl(doc, 'circle', { cx: r2(x0 + c * step), cy: r2(y0 + r * step), r: 1, class: 'fp-emptydot' }, svg)
  }
  return h(doc, 'div', 'fp-footprint is-empty', {}, [svg])
}

/* ------------------------------------------------------------ the legend */

/** The legend: the three tile glyphs with their words, then the line about up. */
export function fpFootprintLegend(doc: Document): HTMLElement {
  const item = (kind: 'seen' | 'little' | 'unseen'): HTMLElement =>
    h(doc, 'div', 'fp-legend-item', {}, [h(doc, 'span', `fp-lg is-${kind}`, { 'aria-hidden': 'true' }), FOOTPRINT_LEGEND[kind]])
  return h(doc, 'div', 'fp-legend', {}, [
    h(doc, 'div', 'fp-legend-items', {}, [item('seen'), item('little'), item('unseen')]),
    h(doc, 'p', 'fp-legend-up fp-t-secondary', {}, [FOOTPRINT_LEGEND.up]),
  ])
}
