/**
 * The top bar (the design's section 5). Home: the reticle mark and Companion Scan on the left, Settings on the right.
 * Every other page: a Back button that names the parent (< Home) and actions with words (Share, More). The page's
 * title is its heading under the bar, never in it. States: at rest, scrolled (a hairline under it), offline (an
 * Offline pill on the right).
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl } from './dom.ts'
import { fpMark } from './mark.ts'
import { fpPill } from './pill.ts'

export interface BarAction {
  icon: LucideName
  label: string
  onClick: () => void
  /** A menu opens from it (More). */
  menu?: boolean
}

export type TopBarOptions =
  | { kind: 'home', actions?: readonly BarAction[] }
  | { kind: 'page', back: { label: string, onBack: () => void }, actions?: readonly BarAction[] }

/** An icon and a word in Text colour, 48 px tall. */
export function fpBarButton(doc: Document, action: BarAction, back = false): HTMLButtonElement {
  const button = h(doc, 'button', back ? 'fp-bar-btn is-back' : 'fp-bar-btn', { type: 'button' }, [
    iconEl(doc, action.icon),
    action.label,
  ])
  if (action.menu) button.setAttribute('aria-haspopup', 'menu')
  button.addEventListener('click', () => action.onClick())
  return button
}

export function fpTopBar(doc: Document, options: TopBarOptions): HTMLElement {
  const bar = h(doc, 'header', options.kind === 'home' ? 'fp-topbar' : 'fp-topbar is-page')
  if (options.kind === 'home') {
    bar.append(h(doc, 'div', 'fp-brand', {}, [fpMark(doc, 24), 'Companion Scan']))
  } else {
    const { label, onBack } = options.back
    bar.append(fpBarButton(doc, { icon: 'chevron-left', label, onClick: onBack }, true))
  }
  bar.append(h(doc, 'span', 'fp-spacer'))
  for (const action of options.actions ?? []) bar.append(fpBarButton(doc, action))
  return bar
}

/** Scrolled: the hairline under the bar shows once the page under it has moved. */
export function setTopBarScrolled(bar: HTMLElement, scrolled: boolean): void {
  bar.classList.toggle('is-scrolled', scrolled)
}

/** Offline: an Offline pill joins the right side, before the actions. */
export function setTopBarOffline(doc: Document, bar: HTMLElement, offline: boolean): void {
  const pill = bar.querySelector('.fp-topbar-offline')
  if (!offline) {
    pill?.remove()
    return
  }
  if (pill) return
  const added = fpPill(doc, { label: 'Offline', kind: 'neutral', icon: 'cloud-off' })
  added.classList.add('fp-topbar-offline')
  const spacer = bar.querySelector('.fp-spacer')
  if (spacer) spacer.after(added)
  else bar.append(added)
}
