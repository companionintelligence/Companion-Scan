/**
 * The badge that tells Companion Scan's builds apart on a home screen: the room, a little smaller, over a
 * coloured pill with a short word. scripts/generate-icons.mjs draws the icons from this.
 *
 * The letters are paths of our own, not a font, so an icon is the same on every machine that draws it.
 * README.md, "Builds", names each build and shows its icon.
 */

/** Each badged build: the word on its pill, the pill's colour and the letters' colour. */
export const BADGES = {
  'unity': { text: 'UNITY', fill: '#5f8a68', ink: '#ffffff' },
  '8thwall': { text: '8W', fill: '#7c4dff', ink: '#ffffff' },
  'webxr': { text: 'XR', fill: '#e8710a', ink: '#ffffff' },
  'quest': { text: 'QUEST', fill: '#1f6fd9', ink: '#ffffff' },
  'mapper': { text: 'MAP', fill: '#c2185b', ink: '#ffffff' },
  'web': { text: 'WEB', fill: '#eff0f0', ink: '#041620' },
  'editor': { text: 'EDIT', fill: '#ffc545', ink: '#041620' },
  'sessions': { text: 'VIEW', fill: '#546e7a', ink: '#ffffff' },
  'probe': { text: 'PROBE', fill: '#757575', ink: '#ffffff' },
}

// Each letter is [width, path]: the path of its strokes' centre lines, 8 units tall and `width` units wide.
// The stroke is 2 units wide with round ends, so a letter covers 10 units by width + 2.
const O = 'M2.9 0C4.7 0 5.8 1.7 5.8 4S4.7 8 2.9 8S0 6.3 0 4S1.1 0 2.9 0Z'
const GLYPHS = {
  '8': [4.8, 'M2.4 0C3.7 0 4.5 0.8 4.5 1.9S3.7 3.8 2.4 3.8S0.3 3 0.3 1.9S1.1 0 2.4 0Z'
    + 'M2.4 3.8C3.9 3.8 4.8 4.7 4.8 5.9S3.9 8 2.4 8S0 7.1 0 5.9S0.9 3.8 2.4 3.8Z'],
  'A': [6, 'M0 8L3 0L6 8M1.05 5.2H4.95'],
  'B': [5, 'M0 0V8H3C4.3 8 5 7.1 5 6S4.3 4 3 4H0M3 4C4.1 4 4.7 3.1 4.7 2S4.1 0 3 0H0'],
  'D': [5.4, 'M0 0H2.2C4.4 0 5.4 1.6 5.4 4S4.4 8 2.2 8H0Z'],
  'E': [4.6, 'M4.6 0H0V8H4.6M0 4H3.9'],
  'I': [0, 'M0 0V8'],
  'M': [7, 'M0 8V0L3.5 4.8L7 0V8'],
  'N': [5.6, 'M0 8V0L5.6 8V0'],
  'O': [5.8, O],
  'P': [5, 'M0 8V0H3C4.3 0 5 1 5 2.25S4.3 4.5 3 4.5H0'],
  'Q': [5.9, `${O}M3.5 5.6L5.9 8`],
  'R': [5.2, 'M0 8V0H3C4.3 0 5 1 5 2.2S4.3 4.4 3 4.4H0M2.9 4.4L5.2 8'],
  'S': [5, 'M4.7 1.3C4.2 0.5 3.4 0 2.5 0C1.2 0 0.2 0.8 0.2 2C0.2 3.3 1.3 3.7 2.6 4S5 4.8 5 6S3.9 8 2.5 8C1.4 8 0.5 7.5 0 6.7'],
  'T': [5.6, 'M0 0H5.6M2.8 0V8'],
  'U': [5.6, 'M0 0V5.3C0 7 1.2 8 2.8 8S5.6 7 5.6 5.3V0'],
  'V': [6, 'M0 0L3 8L6 0'],
  'W': [8, 'M0 0L2 8L4 2L6 8L8 0'],
  'X': [5.6, 'M0 0L5.6 8M5.6 0L0 8'],
  'Y': [5.8, 'M0 0L2.9 4.1L5.8 0M2.9 4.1V8'],
}
const STROKE = 2
const SPACE = 1.2

// The design, as shares of the icon's side: the room's width, and the pill over the room's foot. Together they
// are centred top to bottom as they show: the room's top is as far from the top edge as the pill's foot is from the
// bottom. The pill's outline is drawn in the colour behind it, so the foot that shows is the fill's, half an outline
// inside the pill's edge. The pill stays inside the middle of the icon, so a round launcher mask does not cut it.
const MARK_WIDTH = 0.7
const PILL_HEIGHT = 0.17
const PILL_OUTLINE = 0.012
// How far the pill comes up over the room's foot.
const PILL_OVER_MARK = 0.135
// The ink of scan-room.svg: 161.68 of its units wide and 156.76 tall, centred on (100, 100). The room is a little wider than
// it is tall, so its height share follows from its width share.
const SOURCE_MARK = { width: 161.68, height: 156.76, centre: 100 }
const MARK_HEIGHT = (MARK_WIDTH * SOURCE_MARK.height) / SOURCE_MARK.width
const DESIGN_HEIGHT = MARK_HEIGHT - PILL_OVER_MARK + PILL_HEIGHT - PILL_OUTLINE / 2
const MARGIN = (1 - DESIGN_HEIGHT) / 2
const MARK = { centreY: MARGIN + MARK_HEIGHT / 2 }
const PILL = { width: 0.44, height: PILL_HEIGHT, top: MARGIN + MARK_HEIGHT - PILL_OVER_MARK, outline: PILL_OUTLINE }

/** The word's paths, centred on (x, y), no taller than half the pill and no wider than most of it. */
function word(text, x, y, pillWidth, pillHeight, ink) {
  const letters = [...text].map((letter) => {
    if (!GLYPHS[letter]) throw new Error(`badges: no letter shape for "${letter}"`)
    return GLYPHS[letter]
  })
  const units = letters.reduce((sum, [width]) => sum + width + STROKE, 0) + SPACE * (letters.length - 1)
  const unit = Math.min((pillHeight * 0.52) / 10, (pillWidth * 0.82) / units)
  let left = x - (units * unit) / 2
  const paths = letters.map(([width, d]) => {
    const path = `<path transform="translate(${(left + (STROKE / 2) * unit).toFixed(3)} ${(y - 4 * unit).toFixed(3)}) scale(${unit.toFixed(5)})" d="${d}"/>`
    left += (width + STROKE + SPACE) * unit
    return path
  })
  return `<g fill="none" stroke="${ink}" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round">${paths.join('')}</g>`
}

/**
 * The badged icon as an SVG of `size` px, with no background. `mark` is scan-room.svg without its <svg>
 * wrapper. `inset` shrinks the whole design towards the centre, for the icons a launcher crops.
 */
export function badgedSvg(mark, name, size, background, inset = 1) {
  const badge = BADGES[name]
  if (!badge) throw new Error(`badges: no badge named "${name}"`)
  const scale = (MARK_WIDTH * size) / SOURCE_MARK.width
  const pill = { width: PILL.width * size, height: PILL.height * size, top: PILL.top * size }
  const shift = (size / 2) * (1 - inset)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<g transform="translate(${shift.toFixed(3)} ${shift.toFixed(3)}) scale(${inset.toFixed(5)})">`
    + `<g transform="translate(${(size / 2 - SOURCE_MARK.centre * scale).toFixed(3)} ${(MARK.centreY * size - SOURCE_MARK.centre * scale).toFixed(3)}) scale(${scale.toFixed(5)})">${mark}</g>`
    + `<rect x="${((size - pill.width) / 2).toFixed(3)}" y="${pill.top.toFixed(3)}" width="${pill.width.toFixed(3)}" height="${pill.height.toFixed(3)}"`
    + ` rx="${(pill.height / 2).toFixed(3)}" fill="${badge.fill}" stroke="${background}" stroke-width="${(PILL.outline * size).toFixed(3)}"/>`
    + word(badge.text, size / 2, pill.top + pill.height / 2, pill.width, pill.height, badge.ink)
    + '</g></svg>'
}
