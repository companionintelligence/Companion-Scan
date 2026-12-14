/**
 * One way to show a state in the editor: an icon, a word and a tone. Colour is never the only carrier, and the icon
 * never the only name. Styled by `.status-chip` in public/styles/app.css.
 */
import { icon, type IconName } from '../ui/icons.ts'
import type { HealthState } from './scan-health.ts'

export type Tone = HealthState | 'busy' | 'off' | 'info'

export const TONE_ICONS: Record<Tone, IconName> = {
  ok: 'check',
  check: 'warning',
  problem: 'stop',
  unknown: 'help',
  busy: 'refresh',
  off: 'eye-off',
  info: 'info',
}

/** What each chip last showed, so that writing the same again touches nothing. */
const shown = new WeakMap<HTMLElement, string>()

/** Writes `tone` and `label` into an existing chip, so a row can change state without a new element. */
export function setStatusChip(chip: HTMLElement, tone: Tone, label: string, title = ''): void {
  const next = JSON.stringify([tone, label, title])
  if (shown.get(chip) === next) return
  shown.set(chip, next)
  chip.classList.add('status-chip')
  chip.setAttribute('data-tone', tone)
  chip.setAttribute('title', title)
  const doc = chip.ownerDocument
  const mark = doc.createElement('span')
  mark.className = 'status-chip-icon'
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = icon(TONE_ICONS[tone])
  const text = doc.createElement('span')
  text.className = 'status-chip-label'
  text.textContent = label
  chip.replaceChildren(mark, text)
}

export function statusChip(doc: Document, tone: Tone, label: string, title = ''): HTMLSpanElement {
  const chip = doc.createElement('span')
  setStatusChip(chip, tone, label, title)
  return chip
}
