/**
 * The canonical Living room, drawn still: the welcome page's art (A01). Ten by eight tiles of 22 px (5 x 4 m), the four
 * corners and the hole behind the desk not seen, two tiles by the window seen a little and four things with their
 * names: the TV, the lamp, the rug and the cabinet. No path, no you, no scale bar, no animation.
 *
 * It is the footprint (./footprint.ts) at its `art` preset, drawing the Living room of ./footprint-rooms.ts, so it is
 * the same room every other screen draws. Colours are the footprint's classes (public/styles/app.css).
 */
import { h } from './dom.ts'
import { drawFootprint } from './footprint.ts'
import { canonicalRoom } from './footprint-rooms.ts'

/** What the drawing says to a screen reader. */
export const ROOM_ART_ALT = 'A floor plan of a room with a TV, a lamp, a rug and a cabinet on it.'

/** Width the names need past the room's right edge (the lamp's). */
export const ROOM_ART_WIDTH = 260

/** The things drawn and named, in the order they are named. */
const SHOWN = ['tv', 'lamp', 'rug', 'cabinet'] as const

/** The names on the drawing, as the camera writes them. */
export const ROOM_ART_THINGS: ReadonlyArray<{ id: string, name: string }> = SHOWN.map((id) => {
  const thing = canonicalRoom('living').things!.find((th) => th.id === id)!
  return { id, name: thing.ar ?? thing.name.toLowerCase() }
})

export function fpRoomArt(doc: Document): HTMLElement {
  const { svg } = drawFootprint(doc, canonicalRoom('living'), {
    preset: 'art',
    width: ROOM_ART_WIDTH,
    only: SHOWN,
    names: SHOWN,
    alt: ROOM_ART_ALT,
  })
  svg.setAttribute('class', 'fp-footprint-svg fp-art-svg')
  return h(doc, 'div', 'fp-art', {}, [svg])
}
