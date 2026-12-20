/**
 * The switch (the design's section 5): track 52 x 32, thumb 24, `role="switch"` with `aria-checked`. On shows a
 * check on the thumb. The row's words say what On does, so the switch is labelled by them. States: on, off, busy,
 * locked (Muted, with a reason line in the row, which the switch is described by).
 */
import { h, setFlag, uid } from './dom.ts'

export interface SwitchOptions {
  /** The words that say what On does, usually the row's title (`aria-labelledby` or this label). */
  label: string
  on?: boolean
  onChange?: (on: boolean) => void
}

export function fpSwitch(doc: Document, options: SwitchOptions): HTMLButtonElement {
  const button = h(doc, 'button', 'fp-switch', { type: 'button', role: 'switch', 'aria-label': options.label }, [
    h(doc, 'span', 'fp-switch-thumb', { 'aria-hidden': 'true' }),
  ])
  setSwitchOn(button, options.on ?? false)
  button.addEventListener('click', () => {
    if (button.classList.contains('is-busy') || button.classList.contains('is-locked')) return
    // WebKit can dispatch a tap without focusing the button. Let the settings
    // redraw find this control's key before onChange replaces the row.
    if (doc.activeElement !== button) button.focus({ preventScroll: true })
    const on = button.getAttribute('aria-checked') !== 'true'
    setSwitchOn(button, on)
    options.onChange?.(on)
  })
  return button
}

export function setSwitchOn(button: HTMLElement, on: boolean): void {
  setFlag(button, 'is-on', on, 'aria-checked')
}

/** Busy: the thumb spins while the change is being made. */
export function setSwitchBusy(button: HTMLElement, busy: boolean): void {
  button.classList.toggle('is-busy', busy)
  if (busy) button.setAttribute('aria-busy', 'true')
  else button.removeAttribute('aria-busy')
}

/** Locked: Muted and dashed; the row says why. */
export function setSwitchLocked(button: HTMLButtonElement, locked: boolean, reason?: HTMLElement): void {
  button.classList.toggle('is-locked', locked)
  if (!locked) {
    button.removeAttribute('aria-disabled')
    button.removeAttribute('aria-describedby')
    return
  }
  button.setAttribute('aria-disabled', 'true')
  if (reason) {
    reason.id ||= uid('fp-switch-reason')
    button.setAttribute('aria-describedby', reason.id)
  }
}
