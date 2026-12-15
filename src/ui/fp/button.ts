/**
 * Buttons (the design's section 5). Primary is the one filled button per view; secondary is an outline; text is a
 * sage word (phthalo on light) with a 48 px target; danger text is red, on sheet surfaces only; the danger fill is for
 * the confirm sheet only. Busy shows a spinner and an -ing word; unavailable is a dashed outline with Muted words
 * and, when it isn't obvious why, a reason line. Never opacity.
 *
 * Busy and unavailable buttons stay focusable (`aria-disabled`, never `disabled`), so focus stays on a button that was
 * just pressed and a screen reader still reaches the reason. Their clicks stop at {@link guardClicks}.
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl, uid } from './dom.ts'

export type ButtonKind = 'primary' | 'secondary' | 'text' | 'danger-text' | 'danger'

export interface ButtonOptions {
  label: string
  kind?: ButtonKind
  icon?: LucideName
  /** 56 px on the camera, 52 on pages. */
  camera?: boolean
  /** Full width. */
  block?: boolean
  onClick?: (event: MouseEvent) => void
}

export function fpButton(doc: Document, options: ButtonOptions): HTMLButtonElement {
  const kind = options.kind ?? 'secondary'
  const classes = ['fp-btn', `is-${kind}`]
  if (options.camera) classes.push('is-camera')
  if (options.block) classes.push('is-block')
  const button = h(doc, 'button', classes.join(' '), { type: 'button' }, [
    options.icon ? iconEl(doc, options.icon) : null,
    h(doc, 'span', 'fp-btn-label', {}, [options.label]),
  ])
  button.dataset['label'] = options.label
  guardClicks(button)
  if (options.onClick) button.addEventListener('click', options.onClick)
  return button
}

/**
 * Stops a click on a busy or unavailable control before any listener added after this one hears it. Builders call it
 * before they add their own listeners.
 */
export function guardClicks(control: HTMLElement): void {
  control.addEventListener('click', (event) => {
    if (control.getAttribute('aria-disabled') !== 'true') return
    event.preventDefault()
    event.stopImmediatePropagation()
  })
}

/**
 * Busy: a spinner and the -ing word (Connecting, Saving, Sending) in place of the label, `aria-busy`, and no second
 * press. `null` puts the label back.
 */
export function setButtonBusy(doc: Document, button: HTMLButtonElement, busyLabel: string | null): void {
  const label = button.querySelector('.fp-btn-label')
  const spinner = button.querySelector('.fp-spin')
  if (busyLabel === null) {
    spinner?.remove()
    if (label) label.textContent = button.dataset['label'] ?? ''
    button.classList.remove('is-busy')
    button.removeAttribute('aria-busy')
    if (!button.classList.contains('is-unavailable')) button.removeAttribute('aria-disabled')
    return
  }
  if (!spinner) button.prepend(h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }))
  if (label) label.textContent = busyLabel
  button.classList.add('is-busy')
  button.setAttribute('aria-busy', 'true')
  button.setAttribute('aria-disabled', 'true')
}

/** Each button's reason line, found again here whether or not the caller has put it on the page yet. */
const reasons = new WeakMap<HTMLElement, HTMLElement>()

/**
 * Unavailable: dashed, Muted, and not pressable. A reason, when given, is a line under the button that the button
 * names with `aria-describedby`; `null` makes it available again. Returns the reason line, for the caller to place.
 */
export function setButtonUnavailable(doc: Document, button: HTMLButtonElement, reason: string | null | undefined): HTMLElement | null {
  const old = reasons.get(button) ?? null
  const dropReason = (): void => {
    old?.remove()
    reasons.delete(button)
    button.removeAttribute('aria-describedby')
  }
  if (reason === null) {
    button.classList.remove('is-unavailable')
    if (!button.classList.contains('is-busy')) button.removeAttribute('aria-disabled')
    dropReason()
    return null
  }
  button.classList.add('is-unavailable')
  button.setAttribute('aria-disabled', 'true')
  if (!reason) {
    dropReason()
    return null
  }
  if (old) {
    old.textContent = reason
    return old
  }
  const id = uid('fp-reason')
  button.setAttribute('aria-describedby', id)
  const line = h(doc, 'p', 'fp-btn-reason', { id }, [reason])
  reasons.set(button, line)
  return line
}
