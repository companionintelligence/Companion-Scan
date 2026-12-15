/**
 * The app's mark, for Home's top bar and the welcome page (A01): the room the app's icon draws (public/brand-mark.svg, from
 * scripts/icon-source/scan-room.svg), so the screens and the icon change together. The design drew the reticle the icon
 * was before #468. The owner chose the room on 2026-12-15 (decision 13). It carries the app's name for screen readers only
 * where no word sits beside it.
 */
import { h } from './dom.ts'

/** The mark at `size` px: the room's own ink fills the box, which the file draws inside a margin. */
export function fpMark(doc: Document, size: number, label = ''): HTMLElement {
  const mark = h(doc, 'span', 'fp-mark', {}, [h(doc, 'img', '', { src: '/brand-mark.svg', alt: label, draggable: 'false' })])
  mark.style.width = `${size}px`
  mark.style.height = `${size}px`
  return mark
}
