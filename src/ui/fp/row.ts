/**
 * List rows (the design's section 5). Leading: a 20 px icon, or a 48 px photo crop or footprint thumbnail. Title
 * 17/24 500, a Muted second line of up to two lines, pills under the title. Trailing: a chevron when it opens a page,
 * a value, a button with a word or a switch. 56 px, 72 with a thumbnail; the hairline starts under the text.
 * States: at rest, pressed, selected (a check and a word), unavailable (Muted, with a reason line).
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl, type Child } from './dom.ts'

export type RowTrailing =
  | { kind: 'chevron' }
  /** A value in Muted, with a chevron after it when the row opens a page (Appearance  Match phone  >). */
  | { kind: 'value', text: string, opens?: boolean }
  | { kind: 'check', text: string }
  | { kind: 'control', element: HTMLElement }

export interface RowOptions {
  title: string
  secondary?: string
  icon?: LucideName
  /** A 48 px photo crop or footprint thumbnail. */
  thumb?: HTMLElement
  pills?: readonly HTMLElement[]
  trailing?: RowTrailing
  /** Muted, with this reason under the title. */
  unavailable?: string
  /** The whole row is one button. Rows that hold their own control leave this out. */
  onClick?: () => void
}

export function fpRow(doc: Document, options: RowOptions): HTMLElement {
  const classes = ['fp-row']
  if (options.thumb) classes.push('has-thumb')
  else if (!options.icon) classes.push('no-lead')
  if (options.unavailable) classes.push('is-unavailable')
  if (options.trailing?.kind === 'check') classes.push('is-selected')

  const lead: Child = options.thumb
    ? h(doc, 'span', 'fp-row-thumb', {}, [options.thumb])
    : options.icon ? h(doc, 'span', 'fp-row-lead', {}, [iconEl(doc, options.icon)]) : null
  const main = h(doc, 'span', 'fp-row-main', {}, [
    h(doc, 'span', 'fp-row-title', {}, [options.title]),
    options.secondary ? h(doc, 'span', 'fp-row-meta', {}, [options.secondary]) : null,
    options.pills?.length ? h(doc, 'span', 'fp-row-pills', {}, [...options.pills]) : null,
    options.unavailable ? h(doc, 'span', 'fp-row-reason', {}, [options.unavailable]) : null,
  ])
  const trailing = rowTrailing(doc, options.trailing)

  if (options.onClick && !options.unavailable && options.trailing?.kind !== 'control') {
    const button = h(doc, 'button', classes.join(' '), { type: 'button' }, [lead, main, ...trailing])
    if (options.trailing?.kind === 'check') button.setAttribute('aria-current', 'true')
    button.addEventListener('click', () => options.onClick?.())
    return button
  }
  const row = h(doc, 'div', classes.join(' '), {}, [lead, main, ...trailing])
  if (options.unavailable) row.setAttribute('aria-disabled', 'true')
  return row
}

function rowTrailing(doc: Document, trailing: RowTrailing | undefined): Child[] {
  switch (trailing?.kind) {
    case 'chevron':
      return [h(doc, 'span', 'fp-row-trail', {}, [iconEl(doc, 'chevron-right')])]
    case 'value': {
      const value = h(doc, 'span', 'fp-row-value', {}, [trailing.text])
      return trailing.opens ? [value, h(doc, 'span', 'fp-row-trail', {}, [iconEl(doc, 'chevron-right')])] : [value]
    }
    case 'check':
      return [h(doc, 'span', 'fp-row-check', {}, [iconEl(doc, 'check', 16), trailing.text])]
    case 'control':
      return [trailing.element]
    default:
      return []
  }
}

/** A list of rows, hairlines between them: a `ul`, so a screen reader says how many there are. */
export function fpList(doc: Document, rows: readonly HTMLElement[], label?: string): HTMLElement {
  const items = rows.map((row) => h(doc, 'li', 'fp-list-item', {}, [row]))
  return h(doc, 'ul', 'fp-list', label ? { 'aria-label': label } : {}, items)
}
