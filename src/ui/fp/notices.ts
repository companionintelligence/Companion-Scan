/**
 * Three small blocks of words (the design's section 5).
 *
 * - The permission primer: a line, never a page, right above or below the native button that triggers the phone's
 *   prompt (Your phone asks to use the camera next.).
 * - The empty state: a 24 px Muted outline icon, what's missing, a nudge and at most one button, left-aligned.
 * - The error card: a fact, then a fix. In a page it is a sheet-coloured card with a red edge, a 20 px icon, the
 *   message at 17/24 and up to two actions; on Home the same card is the banner at the top, neutral for a state that
 *   isn't a failure (No server yet) and amber for one that waits on something. Red text never sits on Mist: the
 *   message is in Text colour and only the icon and the edge are red.
 */
import type { LucideName } from '../icons.ts'
import { fpButton } from './button.ts'
import { h, iconEl, uid } from './dom.ts'

export interface PrimerOptions {
  text: string
  icon?: LucideName
}

export function fpPrimer(doc: Document, options: PrimerOptions): HTMLElement {
  return h(doc, 'p', 'fp-primer', {}, [iconEl(doc, options.icon ?? 'camera', 16), options.text])
}

export interface EmptyOptions {
  icon: LucideName
  /** What's missing: No notes yet. */
  what: string
  /** A nudge: Notes are for you and the people you share Home with. */
  nudge?: string
  /** At most one button. */
  action?: HTMLElement
}

export function fpEmpty(doc: Document, options: EmptyOptions): HTMLElement {
  return h(doc, 'div', 'fp-empty', {}, [
    iconEl(doc, options.icon, 24),
    h(doc, 'p', 'fp-empty-what', {}, [options.what]),
    options.nudge ? h(doc, 'p', 'fp-empty-nudge', {}, [options.nudge]) : null,
    options.action ?? null,
  ])
}

export type ErrorTone = 'error' | 'neutral' | 'warn'

export interface ErrorCardOptions {
  /** The fact: beta-red didn't take the scan. */
  message: string
  /** What stays, or what to do: Photos and things stay on this phone. */
  note?: string
  /** Up to two: the fix, and a way around. */
  actions?: readonly HTMLElement[]
  icon?: LucideName
  /** The banner at the top of Home. */
  banner?: boolean
  tone?: ErrorTone
}

export function fpErrorCard(doc: Document, options: ErrorCardOptions): HTMLElement {
  const tone = options.tone ?? 'error'
  const classes = ['fp-error']
  if (options.banner) classes.push('is-banner')
  if (tone !== 'error') classes.push(`is-${tone}`)
  const icon = options.icon ?? (tone === 'warn' ? 'triangle-alert' : tone === 'neutral' ? 'info' : 'circle-alert')
  const actions = (options.actions ?? []).slice(0, 2)
  return h(doc, 'div', classes.join(' '), { role: tone === 'error' ? 'alert' : 'status' }, [
    iconEl(doc, icon),
    h(doc, 'div', 'fp-error-main', {}, [
      h(doc, 'p', 'fp-error-msg', {}, [options.message]),
      options.note ? h(doc, 'p', 'fp-error-note', {}, [options.note]) : null,
      actions.length ? h(doc, 'div', 'fp-error-actions', {}, actions) : null,
    ]),
  ])
}

/** A 16 px icon in Text before 15/21 words in Text: what sharing gives away (A29, A30). */
export function fpCaution(doc: Document, text: string, icon: LucideName = 'triangle-alert'): HTMLElement {
  return h(doc, 'p', 'fp-caution', {}, [iconEl(doc, icon, 16), h(doc, 'span', '', {}, [text])])
}

export interface DetailsCardOptions {
  message: string
  /** What the Details word shows: the server's own error, or its status. */
  details: string
  /** The words of the two buttons. */
  words: { tryAgain: string, details: string }
  /** Leave out where trying the same thing again can't help. */
  tryAgain?: () => void
  /** `neutral` for a state that is nobody's failure, as AI access being off (A30b). */
  tone?: ErrorTone
  /** The banner at the top of Home. */
  banner?: boolean
}

/** The error card of a send that failed (A27e3, A28): Try again and Details, which opens the error under them. */
export function fpDetailsCard(doc: Document, options: DetailsCardOptions): { element: HTMLElement, tryAgain: HTMLButtonElement | null, details: HTMLButtonElement, text: HTMLElement } {
  const text = h(doc, 'p', 'fp-error-note', { id: uid('fp-details') }, [options.details])
  text.hidden = true
  const run = options.tryAgain
  const tryAgain = run ? fpButton(doc, { label: options.words.tryAgain, kind: 'secondary', onClick: () => run() }) : null
  tryAgain?.classList.add('is-small')
  const details = fpButton(doc, { label: options.words.details, kind: 'text' })
  details.classList.add('fp-error-details')
  details.append(iconEl(doc, 'chevron-down', 18))
  details.setAttribute('aria-expanded', 'false')
  details.setAttribute('aria-controls', text.id)
  details.addEventListener('click', () => {
    text.hidden = !text.hidden
    details.setAttribute('aria-expanded', String(!text.hidden))
  })
  const element = fpErrorCard(doc, { message: options.message, actions: tryAgain ? [tryAgain, details] : [details], ...(options.tone ? { tone: options.tone } : {}), ...(options.banner ? { banner: true } : {}) })
  element.querySelector('.fp-error-main')?.append(text)
  return { element, tryAgain, details, text }
}
