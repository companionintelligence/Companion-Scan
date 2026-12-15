/**
 * A code to point another phone's camera at (A29's Show code and Scan into Home from another phone): the symbol on its
 * white plate with the mark in the middle. The symbol is src/ui/qr-code.ts's, at level Q: a quarter of it can be
 * missing, and the mark's disc covers about a fifteenth.
 */
import { qrCodeSvg } from '../qr-code.ts'
import { h } from './dom.ts'

/** The plate's edge in px, quiet zone included. */
export const CODE_PX = 216
/** The mark's disc as a share of the plate's edge. */
export const CODE_MARK_SHARE = 0.24

const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="100%" height="100%" aria-hidden="true">'
  + '<circle cx="100" cy="100" r="100" fill="#ffffff"/>'
  + '<g transform="translate(100 100) scale(0.98) translate(-100 -100)">'
  + '<path fill="#1fa89e" fill-rule="evenodd" d="M18 100a82 82 0 1 0 164 0a82 82 0 1 0-164 0ZM28 100a72 72 0 1 0 144 0a72 72 0 1 0-144 0Z"/>'
  + '<circle cx="100" cy="100" r="52" fill="none" stroke="#041620" stroke-width="7" stroke-dasharray="22.46 18.38"/>'
  + '<circle cx="100" cy="100" r="7" fill="#1fa89e"/></g></svg>'

/** `label` says what the code opens. Nothing of `value` is written on the page as text. */
export function fpCode(doc: Document, value: string, label: string): HTMLElement {
  const symbol = h(doc, 'span', 'fp-code-symbol')
  symbol.innerHTML = qrCodeSvg(value, { size: CODE_PX, level: 'Q', label })
  const mark = h(doc, 'span', 'fp-code-mark')
  mark.innerHTML = MARK
  return h(doc, 'div', 'fp-code-plate', {}, [h(doc, 'span', 'fp-code', {}, [symbol, mark])])
}
