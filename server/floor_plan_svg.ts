/**
 * The floor plan drawn: an SVG of a FloorPlanFile, for the 'scene-planes' plan server/floor_plan.ts writes.
 *
 * A port of `render_svg` in scripts/floor_plan_worker.py, so the two plans look alike in the editor's Floor plan
 * section: the same background, 1-unit grid, mint room fill, dark wall strokes, dimension labels on the four longest
 * walls, scale bar and disclaimer. It adds what the worker cannot draw: doors and windows as gaps in their walls, and
 * every object of the scan, as its footprint when it has a box (solid when the box was measured, dashed when it was
 * estimated) or a dot, with its label beside it. Neither drawing assigns geographic north to the plan's v axis.
 *
 * Labels and names are a model's or a person's words, so every text is escaped, and characters XML 1.0 does not allow
 * are taken out: one would make the whole drawing unreadable. The drawing holds no script and no link; the artifact
 * route serves it under a sandbox policy as well.
 *
 * Node-API-free and pure, so a test can import it.
 */
import { labelDisplayCss } from '../src/shared/cv-palette.ts'
import type { FloorPlanFile } from '../src/world/types.ts'
import { rescanSide } from './plan_review.ts'

/** Pixels per plan unit for a room-sized plan, the worker's. A larger plan is drawn smaller (MAX_DRAWING_PX). */
const UNIT_PX = 100
/** Longest side of the drawing's plan area, in pixels: a plan wider than 24 units is scaled down to fit it. */
const MAX_DRAWING_PX = 2400
const PAD_PX = 60
/** Room around what is drawn, in plan units, so labels near the edge stay inside. */
const MARGIN = 0.5
/**
 * Most grid lines across the plan, near enough: a plan wider than this many units is gridded every 10, 100... units
 * instead of every unit (gridStep), and the loop that draws them never runs past it, whatever the plan holds.
 */
const MAX_GRID_LINES = 120

const METRIC_UNITS: ReadonlySet<string> = new Set(['m', 'm-estimated'])

/** `text` safe inside an SVG text node or attribute: markup escaped, and characters XML 1.0 forbids removed. */
export function escapeSvgText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const fixed = (n: number, digits = 1): string => n.toFixed(digits)

/** The plan's extent over everything it draws, with MARGIN around it; a 1-unit square when it draws nothing. */
export function planBounds(plan: Pick<FloorPlanFile, 'walls' | 'rooms' | 'openings' | 'objects'>): { u0: number; v0: number; u1: number; v1: number } {
  // Kept as it goes, not spread into Math.min: a spread of a few hundred thousand points overflows the stack.
  let u0 = Infinity
  let v0 = Infinity
  let u1 = -Infinity
  let v1 = -Infinity
  const add = (u: number, v: number) => {
    if (Number.isFinite(u) && Number.isFinite(v)) {
      u0 = Math.min(u0, u)
      v0 = Math.min(v0, v)
      u1 = Math.max(u1, u)
      v1 = Math.max(v1, v)
    }
  }
  for (const wall of plan.walls) {
    add(wall.x1, wall.y1)
    add(wall.x2, wall.y2)
  }
  for (const room of plan.rooms) for (const [u, v] of room.polygon) add(u, v)
  for (const opening of plan.openings ?? []) {
    add(opening.x1, opening.y1)
    add(opening.x2, opening.y2)
  }
  for (const object of plan.objects ?? []) {
    add(object.u, object.v)
    for (const [u, v] of object.footprint ?? []) add(u, v)
  }
  if (u0 === Infinity) return { u0: 0, v0: 0, u1: 1, v1: 1 }
  return { u0: u0 - MARGIN, v0: v0 - MARGIN, u1: u1 + MARGIN, v1: v1 + MARGIN }
}

/** The grid step for a plan `extent` units across: 1, or the power of ten that keeps it to MAX_GRID_LINES lines. */
export function gridStep(extent: number): number {
  return extent <= MAX_GRID_LINES ? 1 : 10 ** Math.ceil(Math.log10(extent / MAX_GRID_LINES))
}

/**
 * Where the grid lines between `lo` and `hi` go: each multiple of `step` from the one at or below `lo` to the last at
 * or below ceil(hi). Counted, not stepped by adding `step`, which stops moving once the numbers are large enough, and
 * never more than MAX_GRID_LINES + 3 of them.
 */
function gridLines(lo: number, hi: number, step: number): number[] {
  const first = Math.floor(lo / step)
  const count = Math.min(Math.floor(Math.ceil(hi) / step) - first, MAX_GRID_LINES + 2)
  const lines: number[] = []
  for (let i = 0; i <= count; i++) lines.push((first + i) * step)
  return lines
}

/** The SVG text of a plan. Deterministic: the same plan always gives the same text. */
export function renderFloorPlanSvg(plan: FloorPlanFile): string {
  const metric = METRIC_UNITS.has(plan.units)
  const unitSuffix = metric ? ' m' : ''
  const { u0, v0, u1, v1 } = planBounds(plan)
  const extent = Math.max(u1 - u0, v1 - v0, 1e-6)
  const scale = Math.min(UNIT_PX, MAX_DRAWING_PX / extent)
  const notes: string[] = []
  const review = plan.rooms.map(rescanSide).filter(side => side !== null)
  if (review.length) notes.push('Rescan the dashed orange edge from both ends.')
  const missing = plan.missingCoverage ?? []
  if (missing.includes('walls')) notes.push('Area unavailable. No floor outline was captured.')
  const surfaces = (['floor', 'ceiling'] as const).filter(name => missing.includes(name)).join(' and ')
  if (surfaces) notes.push(`Height unavailable. Scan more of the ${surfaces}.`)
  const width = Math.max(520, (u1 - u0) * scale + 2 * PAD_PX)
  const footer = (v1 - v0) * scale + 2 * PAD_PX
  const height = footer + 16 * (notes.length + 1)
  const X = (u: number) => (u - u0) * scale + PAD_PX
  // Plan v grows up the page; SVG y grows down.
  const Y = (v: number) => (v1 - v) * scale + PAD_PX
  const points = (polygon: Array<[number, number]>) => polygon.map(([u, v]) => `${fixed(X(u))},${fixed(Y(v))}`).join(' ')

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" font-family="Helvetica, Arial, sans-serif">`,
    `<rect width="${width.toFixed(0)}" height="${height.toFixed(0)}" fill="#fbfbf8"/>`,
  ]
  // Grid, one line per unit (every 10, 100... units when the plan is too large for that: gridStep).
  const step = gridStep(extent)
  for (const gu of gridLines(u0, u1, step)) {
    parts.push(`<line x1="${fixed(X(gu))}" y1="${fixed(Y(v0))}" x2="${fixed(X(gu))}" y2="${fixed(Y(v1))}" stroke="#e2e6e2" stroke-width="1"/>`)
  }
  for (const gv of gridLines(v0, v1, step)) {
    parts.push(`<line x1="${fixed(X(u0))}" y1="${fixed(Y(gv))}" x2="${fixed(X(u1))}" y2="${fixed(Y(gv))}" stroke="#e2e6e2" stroke-width="1"/>`)
  }
  // Rooms: translucent mint fill.
  for (const room of plan.rooms) {
    parts.push(`<polygon points="${points(room.polygon)}" fill="#8fe3bd" fill-opacity="0.35" stroke="#2f8f6b" stroke-width="1.5"/>`)
  }
  // Walls: dark strokes.
  for (const wall of plan.walls) {
    parts.push(
      `<line x1="${fixed(X(wall.x1))}" y1="${fixed(Y(wall.y1))}" x2="${fixed(X(wall.x2))}" y2="${fixed(Y(wall.y2))}" ` +
        'stroke="#23262b" stroke-width="6" stroke-linecap="round"/>',
    )
  }
  // Doors and windows: a gap in the wall, then the opening's own line (a door brown, a window a thin blue pair). An open
  // doorway is the gap alone.
  for (const opening of plan.openings ?? []) {
    const seg = `x1="${fixed(X(opening.x1))}" y1="${fixed(Y(opening.y1))}" x2="${fixed(X(opening.x2))}" y2="${fixed(Y(opening.y2))}"`
    parts.push(`<line class="opening-gap" ${seg} stroke="#fbfbf8" stroke-width="8"/>`)
    if (opening.doorless) continue
    parts.push(opening.kind === 'door'
      ? `<line class="door" ${seg} stroke="#a0522d" stroke-width="3"/>`
      : `<line class="window" ${seg} stroke="#3b82c4" stroke-width="5"/><line ${seg} stroke="#fbfbf8" stroke-width="2"/>`)
  }
  // Dimension labels on the longest walls. "m" only when the units are metres.
  for (const wall of [...plan.walls].sort((a, b) => b.lengthM - a.lengthM).slice(0, 4)) {
    const mx = (X(wall.x1) + X(wall.x2)) / 2
    const my = (Y(wall.y1) + Y(wall.y2)) / 2
    let angle = Math.atan2(Y(wall.y2) - Y(wall.y1), X(wall.x2) - X(wall.x1)) * 180 / Math.PI
    if (angle > 90 || angle < -90) angle += 180
    parts.push(
      `<text class="dimension" x="${fixed(mx)}" y="${fixed(my - 10)}" font-size="15" fill="#37414b" text-anchor="middle" ` +
        `transform="rotate(${fixed(angle)} ${fixed(mx)} ${fixed(my)})">${wall.lengthM.toFixed(2)}${unitSuffix}</text>`,
    )
  }
  // Objects: the footprint of a box (dashed when estimated), a dot at the plan point, and the label beside it.
  for (const object of plan.objects ?? []) {
    const colour = labelDisplayCss(object.label)
    if (object.footprint && object.footprint.length >= 3) {
      const dashed = object.footprintBasis === 'scene-volume' || object.footprintBasis === 'scene-mesh' ? '' : ' stroke-dasharray="4 3"'
      parts.push(
        `<polygon class="footprint" points="${points(object.footprint)}" fill="${colour}" fill-opacity="0.3" ` +
          `stroke="${colour}" stroke-width="1.5"${dashed}/>`,
      )
    }
    const x = X(object.u)
    const y = Y(object.v)
    parts.push(`<circle class="object" cx="${fixed(x)}" cy="${fixed(y)}" r="5" fill="${colour}" stroke="#23262b" stroke-width="1"/>`)
    const halo = 'stroke="#fbfbf8" stroke-width="3" paint-order="stroke"'
    parts.push(`<text class="object-label" x="${fixed(x + 8)}" y="${fixed(y - 6)}" font-size="13" fill="#23262b" ${halo}>${escapeSvgText(object.label)}</text>`)
    if (object.name && object.name.toLowerCase() !== object.label.toLowerCase()) {
      parts.push(`<text class="object-name" x="${fixed(x + 8)}" y="${fixed(y + 9)}" font-size="11" fill="#5b6670" ${halo}>${escapeSvgText(object.name)}</text>`)
    }
  }
  for (const segment of review) {
    parts.push('<polyline class="rescan-edge" points="' + points(segment) +
      '" stroke="#c94b12" stroke-width="7" stroke-dasharray="8 4" fill="none"><title>Check from both ends</title></polyline>')
  }
  // Scale bar: one grid step of the plan.
  const sx = PAD_PX
  const sy = footer - 24
  const bar = scale * step
  parts.push(`<line x1="${sx}" y1="${fixed(sy)}" x2="${fixed(sx + bar)}" y2="${fixed(sy)}" stroke="#23262b" stroke-width="3"/>`)
  parts.push(`<line x1="${sx}" y1="${fixed(sy - 5)}" x2="${sx}" y2="${fixed(sy + 5)}" stroke="#23262b" stroke-width="2"/>`)
  parts.push(`<line x1="${fixed(sx + bar)}" y1="${fixed(sy - 5)}" x2="${fixed(sx + bar)}" y2="${fixed(sy + 5)}" stroke="#23262b" stroke-width="2"/>`)
  const barText = metric ? `${step} m` : `${step} unit${step === 1 ? '' : 's'}`
  parts.push(`<text x="${fixed(sx + bar / 2)}" y="${fixed(sy - 8)}" font-size="13" fill="#37414b" text-anchor="middle">${barText}</text>`)
  notes.forEach((note, i) => parts.push(
    `<text class="coverage-note" x="${fixed(width - 12)}" y="${fixed(footer + i * 16)}" font-size="12" fill="#6b4a2f" text-anchor="end">${note}</text>`,
  ))
  parts.push(`<text x="${fixed(width - 12)}" y="${fixed(height - 12)}" font-size="11" fill="#55616c" text-anchor="end">${escapeSvgText(plan.disclaimer)}</text>`)
  parts.push('</svg>')
  return parts.join('\n')
}
