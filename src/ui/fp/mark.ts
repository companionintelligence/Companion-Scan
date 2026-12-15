/**
 * The design's reticle mark (decision 13), for the Home top bar: the app icon's geometry until #468 made the icon a
 * room (public/brand-mark.svg), drawn in the design's mark colours (--scan-mark and --scan-mark-dash), which switch
 * with the theme. It carries the app's name for screen readers only where no word sits beside it.
 */

const SVG_NS = 'http://www.w3.org/2000/svg'

const SCAN_LINES: ReadonlyArray<readonly [number, number, number]> = [
  [72.62, 60, 54.76], [63.82, 70, 72.36], [57.47, 80, 85.06], [54.07, 90, 91.86], [53.03, 100, 93.94],
  [54.5, 110, 91], [58.36, 120, 83.28], [65.39, 130, 69.22], [78.51, 140, 42.98],
]

const TICKS: ReadonlyArray<readonly [number, number, number, number]> = [
  [51.6, 53.9, 21.4, 4.2], [53.9, 51.6, 4.2, 21.4], [127, 53.9, 21.4, 4.2], [141.9, 51.6, 4.2, 21.4],
  [51.6, 141.9, 21.4, 4.2], [53.9, 127, 4.2, 21.4], [127, 141.9, 21.4, 4.2], [141.9, 127, 4.2, 21.4],
]

function node(doc: Document, tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag) as SVGElement
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value))
  return el
}

/** The mark at `size` px. Decorative (`aria-hidden`) unless `label` is given. */
export function fpMark(doc: Document, size: number, label?: string): SVGSVGElement {
  const svg = node(doc, 'svg', { class: 'fp-mark', width: size, height: size, viewBox: '18 18 164 164' }) as SVGSVGElement
  if (label) {
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', label)
  } else {
    svg.setAttribute('aria-hidden', 'true')
  }
  const lines = node(doc, 'g', { class: 'fp-mark-lines' })
  for (const [x, y, width] of SCAN_LINES) lines.append(node(doc, 'rect', { x, y, width, height: 1.8 }))
  const ticks = node(doc, 'g', { class: 'fp-mark-ticks' })
  for (const [x, y, width, height] of TICKS) ticks.append(node(doc, 'rect', { x, y, width, height }))
  svg.append(
    lines,
    node(doc, 'path', {
      class: 'fp-mark-ring',
      'fill-rule': 'evenodd',
      d: 'M18 100a82 82 0 1 0 164 0a82 82 0 1 0-164 0ZM28 100a72 72 0 1 0 144 0a72 72 0 1 0-144 0Z',
    }),
    node(doc, 'circle', { class: 'fp-mark-dash', cx: 100, cy: 100, r: 52, 'stroke-width': 6, 'stroke-dasharray': '22.46 18.38' }),
    ticks,
    node(doc, 'circle', { class: 'fp-mark-dot', cx: 100, cy: 100, r: 5.5 }),
  )
  return svg
}
