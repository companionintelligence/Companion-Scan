/**
 * The segmented control (the design's section 5): labels with optional decorative icons, at least a 44 px
 * target. The selected segment is raised with an outline and Text at 600; the others are Muted. A segment that isn't
 * there yet (a layer not built) is dashed and not pressable.
 *
 * It is one choice among a few, so screen readers get a radio group (`role="radiogroup"`, `aria-checked`), with the
 * arrow keys moving the choice.
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl, setFlag } from './dom.ts'

export interface SegmentOption {
  label: string
  icon?: LucideName
  unavailable?: boolean
}

export interface SegmentedOptions {
  /** What the segments choose between, for screen readers. */
  label: string
  options: readonly SegmentOption[]
  selected: number
  onChange?: (index: number) => void
}

export function fpSegmented(doc: Document, options: SegmentedOptions): HTMLElement {
  return fpSegments(doc, options).element
}

/** The same, for a page that moves the choice itself: `select` says nothing to `onChange`. */
export function fpSegments(doc: Document, options: SegmentedOptions): { element: HTMLElement, select(index: number): void } {
  const group = h(doc, 'div', 'fp-seg', { role: 'radiogroup', 'aria-label': options.label })
  let selected = options.selected
  const items = options.options.map((option, index) => {
    const item = h(doc, 'button', 'fp-seg-item', { type: 'button', role: 'radio' }, [
      option.icon ? iconEl(doc, option.icon, 16) : null, option.label,
    ])
    if (option.unavailable) {
      item.classList.add('is-unavailable')
      item.setAttribute('aria-disabled', 'true')
    }
    item.addEventListener('click', () => choose(index))
    return item
  })
  const choose = (index: number): void => {
    if (options.options[index]?.unavailable || index === selected) return
    select(index)
    options.onChange?.(index)
  }
  const select = (index: number): void => {
    selected = index
    items.forEach((item, at) => {
      setFlag(item, 'is-on', at === index, 'aria-checked')
      item.tabIndex = at === index ? 0 : -1
    })
  }
  // A radio group is one stop on Tab; the arrow keys (and Home and End) move to the next segment that is there and
  // choose it, wrapping at the ends.
  group.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    const open = items.map((_, at) => at).filter((at) => !options.options[at]?.unavailable)
    if (open.length === 0) return
    let next: number | undefined
    if (step !== undefined) {
      const from = open.indexOf(selected)
      next = open[((from < 0 ? 0 : from) + step + open.length) % open.length]
    } else if (event.key === 'Home') next = open[0]
    else if (event.key === 'End') next = open[open.length - 1]
    if (next === undefined) return
    event.preventDefault()
    choose(next)
    // Choosing may have drawn the page again (Settings does), with a new copy of the choice that took the focus. These
    // options are then off the page and keep no focus.
    const item = items[next]
    if (item?.isConnected) item.focus()
  })
  select(selected)
  group.append(...items)
  return { element: group, select }
}
