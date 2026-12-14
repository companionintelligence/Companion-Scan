/**
 * Room chips (the design's section 5): a 40 px pill in a 48 px target, for room names on the Finish sheet, place
 * types and What is it? suggestions. Selected fills with the primary and shows a check, so selection never rests on
 * colour. Unavailable is dashed and Muted.
 */
import { guardClicks } from './button.ts'
import { h, setFlag } from './dom.ts'

export interface ChipOptions {
  label: string
  selected?: boolean
  unavailable?: boolean
  onClick?: () => void
}

export function fpChip(doc: Document, options: ChipOptions): HTMLButtonElement {
  const chip = h(doc, 'button', 'fp-chip', { type: 'button' }, [options.label])
  setChipSelected(chip, options.selected ?? false)
  if (options.unavailable) {
    chip.classList.add('is-unavailable')
    chip.setAttribute('aria-disabled', 'true')
  }
  guardClicks(chip)
  if (options.onClick) chip.addEventListener('click', () => options.onClick?.())
  return chip
}

export function setChipSelected(chip: HTMLElement, selected: boolean): void {
  setFlag(chip, 'is-selected', selected, 'aria-pressed')
}

/** A wrapping row of chips. */
export function fpChips(doc: Document, chips: readonly HTMLElement[], label: string): HTMLElement {
  return h(doc, 'div', 'fp-chips', { role: 'group', 'aria-label': label }, [...chips])
}
