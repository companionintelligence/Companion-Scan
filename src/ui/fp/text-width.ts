/**
 * How wide a line of text is in Manrope 600, the weight of every word the footprint draws (names, the 1 m bar, Paused,
 * room names). The footprint sizes its name plates from it (./footprint.ts).
 *
 * In a page where Manrope has loaded, the canvas measures the words, kerning included, as the design kit does. Before
 * the font loads, in Node and anywhere without a canvas, the widths come from the table below: Manrope 600's advance
 * widths for printable ASCII, measured in Chromium from public/fonts/manrope-latin-var.woff2 at 1000 px. Without
 * kerning a word can come out up to a pixel wider. A character outside the table counts as the table's average.
 */

/** Advance widths in thousandths of an em, for the characters U+0020 to U+007E in order. */
const ADVANCE = [
  200, 345, 442, 928, 615, 901, 663, 245, 444, 444, 456, 574, 291, 420, 287, 418,
  642, 422, 587, 572, 603, 584, 622, 523, 602, 622, 328, 331, 630, 750, 630, 544,
  911, 659, 625, 731, 691, 580, 517, 723, 710, 265, 489, 630, 526, 851, 707, 741,
  627, 741, 651, 644, 604, 714, 629, 963, 639, 593, 647, 418, 418, 418, 677, 660,
  523, 570, 608, 569, 609, 597, 371, 608, 615, 265, 276, 524, 265, 882, 615, 610,
  608, 609, 387, 536, 423, 615, 538, 791, 545, 549, 533, 439, 285, 439, 698,
]

const AVERAGE = 564

/** The width of `text` at `px` in Manrope 600, from the table alone. */
export function tableTextWidth(text: string, px: number): number {
  let units = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    units += code >= 32 && code <= 126 ? ADVANCE[code - 32]! : AVERAGE
  }
  return (units * px) / 1000
}

/** Measures a line of text at a size in px. */
export type MeasureText = (text: string, px: number) => number

interface CanvasLike {
  font: string
  measureText(text: string): { width: number }
}

let canvas: CanvasLike | null | undefined

function canvasFor(doc: Document): CanvasLike | null {
  if (canvas !== undefined) return canvas
  try {
    const el = doc.createElement('canvas') as HTMLCanvasElement
    canvas = typeof el.getContext === 'function' ? (el.getContext('2d') as CanvasLike | null) : null
  } catch {
    canvas = null
  }
  return canvas
}

/**
 * The measure the footprint uses in `doc`: the canvas once Manrope 600 is ready there, the table until then.
 */
export function manropeMeasure(doc: Document): MeasureText {
  return (text, px) => {
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts
    const font = `600 ${px}px Manrope`
    if (fonts && typeof fonts.check === 'function' && fonts.check(font)) {
      const ctx = canvasFor(doc)
      if (ctx) {
        ctx.font = `${font}, system-ui, sans-serif`
        return ctx.measureText(text).width
      }
    }
    return tableTextWidth(text, px)
  }
}
