/**
 * The canonical Living room, drawn still: the welcome page's art (A01). Ten by eight tiles of 22 px (5 x 4 m), the four
 * corners and the hole behind the desk not seen, two tiles by the window seen a little and four things with their
 * names: the TV, the lamp, the rug and the cabinet. No path, no you, no scale bar, no animation.
 *
 * The geometry is the design kit's footprint at its `art` preset; the names sit where the kit's label placer put them
 * in Manrope 600 at 13 px. The footprint itself (0006) draws live rooms; this is a picture of one. Built from numbers,
 * with classes for colour (public/styles/app.css, `.fp-art`), so the theme colours it and no markup is parsed.
 */
import { h } from './dom.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** What the drawing says to a screen reader. */
export const ROOM_ART_ALT = 'A floor plan of a room with a TV, a lamp, a rug and a cabinet on it.'

/** Tile size in px. */
const TILE = 22
const COLS = 10
const ROWS = 8
/** Width the names need past the room's right edge (the lamp's). */
export const ROOM_ART_WIDTH = 260
export const ROOM_ART_HEIGHT = ROWS * TILE

const UNSEEN: ReadonlyArray<readonly [number, number]> = [[0, 0], [9, 0], [0, 7], [9, 7], [4, 3]]
const LITTLE: ReadonlyArray<readonly [number, number]> = [[7, 0], [8, 0]]

/** Each thing's spot in tiles and its name plate as the kit placed it, in px. */
export const ROOM_ART_THINGS: ReadonlyArray<{ name: string, x: number, y: number, plate: { x: number, y: number, w: number } }> = [
  { name: 'tv', x: 2.0, y: 0.55, plate: { x: 52.5, y: 2.1, w: 25 } },
  { name: 'lamp', x: 9.4, y: 2.6, plate: { x: 215.3, y: 47.2, w: 43 } },
  { name: 'rug', x: 2.5, y: 5.7, plate: { x: 63.5, y: 115.4, w: 33 } },
  { name: 'cabinet', x: 5.0, y: 7.4, plate: { x: 118.5, y: 152.8, w: 60 } },
]

const round = (value: number): string => String(Math.round(value * 100) / 100)

function svgEl(doc: Document, tag: string, attrs: Record<string, string>, parent?: Element): Element {
  const el = doc.createElementNS(SVG_NS, tag)
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  parent?.append(el)
  return el
}

const has = (list: ReadonlyArray<readonly [number, number]>, c: number, r: number): boolean =>
  list.some(([x, y]) => x === c && y === r)

export function fpRoomArt(doc: Document): HTMLElement {
  const svg = svgEl(doc, 'svg', {
    class: 'fp-art-svg',
    width: String(ROOM_ART_WIDTH),
    height: String(ROOM_ART_HEIGHT),
    viewBox: `0 0 ${ROOM_ART_WIDTH} ${ROOM_ART_HEIGHT}`,
    role: 'img',
    'aria-label': ROOM_ART_ALT,
  })
  // Tiles: a 1 px gutter and 2 px corners at this size.
  const tiles = svgEl(doc, 'g', { class: 'fp-tiles' }, svg)
  const gut = 1
  const side = TILE - gut
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = c * TILE + gut / 2
      const y = r * TILE + gut / 2
      if (has(UNSEEN, c, r)) {
        svgEl(doc, 'rect', { x: round(x + 0.5), y: round(y + 0.5), width: round(side - 1), height: round(side - 1), rx: '2', class: 'fp-unseen' }, tiles)
      } else if (has(LITTLE, c, r)) {
        const half = side / 2
        svgEl(doc, 'rect', { x: round(x + half / 2), y: round(y + half / 2), width: round(half), height: round(half), rx: '1.5', class: 'fp-little' }, tiles)
      } else {
        svgEl(doc, 'rect', { x: round(x), y: round(y), width: round(side), height: round(side), rx: '2', class: 'fp-seen' }, tiles)
      }
    }
  }
  // Things: a 7 px dot in a 1.5 px ring of the tile colour.
  const things = svgEl(doc, 'g', { class: 'fp-things' }, svg)
  for (const thing of ROOM_ART_THINGS) {
    const cx = round(thing.x * TILE)
    const cy = round(thing.y * TILE)
    svgEl(doc, 'circle', { cx, cy, r: '5', class: 'fp-dot-ring' }, things)
    svgEl(doc, 'circle', { cx, cy, r: '3.5', class: 'fp-dot' }, things)
  }
  // Names on 20 px plates, lower case.
  const labels = svgEl(doc, 'g', { class: 'fp-labels' }, svg)
  for (const { name, plate } of ROOM_ART_THINGS) {
    svgEl(doc, 'rect', { x: round(plate.x), y: round(plate.y), width: String(plate.w), height: '20', rx: '4', class: 'fp-plate' }, labels)
    const text = svgEl(doc, 'text', { x: round(plate.x + 6), y: round(plate.y + 14.68), class: 'fp-name' }, labels)
    text.textContent = name
  }
  return h(doc, 'div', 'fp-art', {}, [svg])
}
