/**
 * The top bar (the design's section 5). Home: the app's icon on the left, a button that opens Places, the view above every
 * place (./places.ts), and Settings as a gear on the right. Places has the same bar, with its title beside the icon.
 * Every other page: a Back button that names the parent (< Home) and actions with words (Share, More). The page's
 * title is its heading under the bar. States: at rest, scrolled (a hairline under it), offline (an
 * Offline pill on the right).
 */
import type { LucideName } from '../icons.ts'
import { h, iconEl } from './dom.ts'
import { fpAppIcon } from './mark.ts'
import { fpPill } from './pill.ts'

export interface BarAction {
  icon: LucideName
  label: string
  onClick: () => void
  /** A menu opens from it (More). */
  menu?: boolean
  /** The icon alone. The label is its name for a screen reader, for voice and under a mouse. */
  iconOnly?: boolean
}

export type TopBarOptions =
  | { kind: 'home', brand?: { label: string, onClick: () => void }, title?: HTMLElement, actions?: readonly BarAction[] }
  | { kind: 'page', back: { label: string, onBack: () => void }, actions?: readonly BarAction[] }

/** An icon and a word in Text colour, 48 px tall; or the icon alone, 48 px square. */
export function fpBarButton(doc: Document, action: BarAction, back = false): HTMLButtonElement {
  const button = h(doc, 'button', back ? 'fp-bar-btn is-back' : 'fp-bar-btn', { type: 'button' }, [
    iconEl(doc, action.icon),
    ...(action.iconOnly ? [] : [action.label]),
  ])
  if (action.iconOnly) {
    button.classList.add('is-icon', 'ci-icon-button')
    button.setAttribute('aria-label', action.label)
    button.title = action.label
  }
  if (action.menu) button.setAttribute('aria-haspopup', 'menu')
  button.addEventListener('click', () => action.onClick())
  return button
}

export function fpTopBar(doc: Document, options: TopBarOptions): HTMLElement {
  const bar = h(doc, 'header', options.kind === 'home' ? 'fp-topbar' : 'fp-topbar is-page')
  if (options.kind === 'home') {
    const { brand, title } = options
    if (brand) {
      const button = h(doc, 'button', 'fp-brand', { type: 'button', 'aria-label': `Companion Scan, ${brand.label}` }, [fpAppIcon(doc, 36)])
      button.addEventListener('click', () => brand.onClick())
      bar.append(button)
    } else {
      bar.append(h(doc, 'div', 'fp-brand', {}, [fpAppIcon(doc, 36, 'Companion Scan')]))
    }
    if (title) bar.append(title)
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
