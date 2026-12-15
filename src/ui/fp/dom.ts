/**
 * Element building for the redesign's components (wave 29, docs/factory/29-footprint-redesign/0002).
 *
 * Components set classes and attributes only: their look is in public/styles/app.css, and text a caller hands in is
 * always added as a text node. The one string parsed as markup is an icon's geometry, which is fixed (../icons.ts).
 */
import { LUCIDE_STROKE, lucideBody, type LucideName } from '../icons.ts'

export type Child = Node | string | null | undefined | false

const SVG_NS = 'http://www.w3.org/2000/svg'

/** An element with a class list, attributes and children. Strings become text nodes. */
export function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className = '',
  attrs: Record<string, string> = {},
  children: readonly Child[] = [],
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag)
  if (className) el.className = className
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
  append(doc, el, children)
  return el
}

/** Appends children, strings as text. */
export function append(doc: Document, parent: Element, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    parent.append(typeof child === 'string' ? doc.createTextNode(child) : child)
  }
}

/** A Lucide icon: 20 px in buttons, rows and bars, 16 px inline, 24 px in an empty state. Hidden from screen readers. */
export function iconEl(doc: Document, name: LucideName, size = 20): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg') as SVGSVGElement
  const attrs: Record<string, string> = {
    class: 'fp-icon',
    width: String(size),
    height: String(size),
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': String(LUCIDE_STROKE),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
    'data-icon': name,
  }
  for (const [attr, value] of Object.entries(attrs)) svg.setAttribute(attr, value)
  svg.innerHTML = lucideBody(name)
  return svg
}

let lastId = 0

/** A page-unique id, for aria-labelledby and aria-describedby. */
export function uid(prefix: string): string {
  lastId += 1
  return `${prefix}-${lastId}`
}

/** Sets or clears a class and its ARIA twin together, so a state never rests on one of them alone. */
export function setFlag(el: Element, className: string, on: boolean, aria?: string): void {
  el.classList.toggle(className, on)
  if (aria) el.setAttribute(aria, on ? 'true' : 'false')
}
