/**
 * The app's mark, for the welcome page (A01): the small isometric room the app's icon draws (public/brand-mark.svg, from
 * scripts/icon-source/scan-room.svg), so the screens and the icon change together. It carries the app's name for screen
 * readers only where no word sits beside it.
 */
import { h } from './dom.ts'

/** The mark at `size` px: the room's own ink fills the box, which the file draws inside a margin. */
export function fpMark(doc: Document, size: number, label = ''): HTMLElement {
  const mark = h(doc, 'span', 'fp-mark', {}, [h(doc, 'img', '', { src: '/brand-mark.svg', alt: label, draggable: 'false' })])
  mark.style.width = `${size}px`
  mark.style.height = `${size}px`
  return mark
}

/** The app's icon at `size` px, as the phone's home screen shows it (public/icon-192.png, from the same source). */
export function fpAppIcon(doc: Document, size: number, label = ''): HTMLElement {
  return h(doc, 'img', 'fp-app-icon', { src: '/icon-192.png', alt: label, width: String(size), height: String(size), draggable: 'false' })
}
