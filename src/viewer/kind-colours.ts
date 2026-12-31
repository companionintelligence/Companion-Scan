/**
 * The colour of each kind of thing in the 3D view: its outline, its label's dot and its surface under Colour > By kind.
 *
 * A kind the detections' own table knows (src/shared/cv-palette.ts, F-44) keeps that colour, so a chair is the blue it is in
 * the GLB. Any other kind takes one of a few colours by its name, always the same one. Green is left to plants. The walls,
 * the floor and the ceiling are slate, so the things stand out from them. Dark ones are lifted, as the view behind is dark.
 */
import { labelDisplayRgb, LABEL_DISPLAY_DEFAULT_RGB } from '../shared/cv-palette.ts'

/** What the room itself is drawn in, and anything with no kind. */
export const STRUCTURE_COLOUR = 0x8b9bb0

/** For the kinds the table has no colour for. */
const OTHERS: readonly number[] = [0xf48fb1, 0x9fa8ff, 0xffb74d, 0x4fc3f7, 0xce93d8, 0xff8a80, 0xffe082, 0x80d8ff]
const STRUCTURE = /(^|[^a-z])(wall|floor|ceiling|structural|column|ramp|stairs?|unknown|clutter)([^a-z]|$)/
const LEAST_LIGHT = 0.66

export function kindColour(kind: string | null | undefined): number {
  const word = String(kind ?? '').toLowerCase().replace(/[_-]+/g, ' ').trim()
  if (!word) return STRUCTURE_COLOUR
  const rgb = labelDisplayRgb(word)
  const known = rgb.some((value, i) => value !== LABEL_DISPLAY_DEFAULT_RGB[i])
  // A floor lamp is a lamp: only a word the table takes for the room, or doesn't know, is the room's.
  if (STRUCTURE.test(word) && (!known || /^(wall|floor|ceiling)$/.test(word))) return STRUCTURE_COLOUR
  if (known) return lifted(rgb)
  let sum = 0
  for (const letter of word) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
  return OTHERS[sum % OTHERS.length]!
}

export function kindCss(kind: string | null | undefined): string {
  return `#${kindColour(kind).toString(16).padStart(6, '0')}`
}

/** The same hue, light enough to be read on the dark view: mixed with white until it is. */
function lifted(rgb: readonly [number, number, number]): number {
  const light = (Math.max(...rgb) + Math.min(...rgb)) / 510
  const mix = light >= LEAST_LIGHT ? 0 : (LEAST_LIGHT - light) / (1 - light)
  const [r, g, b] = rgb.map((value) => Math.round(value + (255 - value) * mix)) as [number, number, number]
  return (r << 16) | (g << 8) | b
}
