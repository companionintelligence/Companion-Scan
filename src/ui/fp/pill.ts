/**
 * Status pills (the design's section 5): 28 px, a dot or a 16 px icon, then a word, never colour alone. Variants:
 * success (Connected, Lined up, Ready), warning (Not lined up, Waiting to send), info (Building), danger (Didn't build)
 * and neutral (Saved on this phone, Placed by hand). The camera's pills (Recording, Sending, Offline, Photos paused)
 * sit on the HUD glass. A pill that does something is a button with a 48 px target.
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl } from './dom.ts'

export type PillKind = 'success' | 'warning' | 'info' | 'danger' | 'neutral'

export interface PillOptions {
  label: string
  kind: PillKind
  /** A 16 px icon in place of the dot. */
  icon?: LucideName
  /** On the camera's HUD glass. */
  glass?: boolean
  /** The Recording pill: a red dot. */
  recording?: boolean
  /** Makes it a button. */
  onClick?: () => void
}

export function fpPill(doc: Document, options: PillOptions): HTMLElement {
  const classes = ['fp-pill', `is-${options.kind}`]
  if (options.icon) classes.push('has-icon')
  if (options.glass) classes.push('is-glass')
  if (options.recording) classes.push('is-rec')
  if (options.onClick) classes.push('is-tap')
  const lead = options.icon ? iconEl(doc, options.icon, 16) : h(doc, 'span', 'fp-pill-dot', { 'aria-hidden': 'true' })
  const words = h(doc, 'span', 'fp-pill-label', {}, [options.label])
  if (!options.onClick) return h(doc, 'span', classes.join(' '), {}, [lead, words])
  const button = h(doc, 'button', classes.join(' '), { type: 'button' }, [lead, words])
  button.addEventListener('click', () => options.onClick?.())
  return button
}
