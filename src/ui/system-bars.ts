/**
 * The clock and icons of the phone's status bar: dark over a pale page, light over everything else (#957).
 *
 * Pale is a redesigned page (`.fp-page`) in the light theme (./theme.ts). The camera, the 3D view and the shade behind a
 * sheet are dark in either theme. The shells start with light icons (`SystemBars` in mobile/capacitor.config.ts) and keep
 * the last style they were given from one page to the next, so each page says its own as it loads.
 */
import { followSystemBar } from './system-bar.ts'
import { appShell } from './platform-advice.ts'
import { isAndroidShell } from '../shared/api-base.ts'

/** Capacitor names a style after the page: DARK is light icons. */
type BarStyle = 'DARK' | 'LIGHT'

interface SystemBars {
  setStyle(options: { style: BarStyle, bar: 'StatusBar' }): Promise<void>
}

/**
 * Whether the page reaches up under the status bar. On an iPhone it always does. On Android Capacitor writes the bar's
 * height here, or 0 with an older WebView, which it keeps below the bar: the app's own dark window lies behind that one.
 */
function reachesBar(root: HTMLElement): boolean {
  return !isAndroidShell() || parseFloat(root.style.getPropertyValue('--safe-area-inset-top')) > 0
}

/** The style for what lies under the bar now. Null keeps the last: a menu shades nothing, and hides the page from the hit test. */
export function barStyle(doc: Document): BarStyle | null {
  const root = doc.documentElement
  if (root.getAttribute('data-theme') !== 'light' || !reachesBar(root)) return 'DARK'
  const top = doc.elementFromPoint(root.clientWidth / 2, 1)
  if (top?.closest('.fp-menu-layer') || top?.closest('.line-up-match-sheet')) return null
  if (top?.closest('.fp-stage')) return 'DARK'
  return top?.closest('.fp-page') ? 'LIGHT' : 'DARK'
}

/** Two dark layers that are in the page from the start and open by a class alone: Help and tips, and Past scans. */
const BY_CLASS = ['onboarding-overlay', 'history-drawer']

/** Keeps the bar's icons readable while the page is open. Does nothing in a browser or on the desktop, which have no such bar. */
export function followSystemBars(doc: Document = document): void {
  const bars = (globalThis as { Capacitor?: { Plugins?: { SystemBars?: SystemBars } } }).Capacitor?.Plugins?.SystemBars
  if (!bars) return
  if (appShell() === 'ios' && doc.defaultView?.getComputedStyle) return followSystemBar(doc)
  let shown: BarStyle | null = null
  const show = (): void => {
    const style = barStyle(doc)
    if (!style || style === shown) return
    shown = style
    bars.setStyle({ style, bar: 'StatusBar' }).catch((error: unknown) => console.warn('[bars] the status bar keeps its icons:', error))
  }
  const changes = new MutationObserver(show)
  // The theme, the insets Capacitor writes, and the pages and sheets that come and go.
  changes.observe(doc.documentElement, { attributeFilter: ['data-theme', 'style'] })
  changes.observe(doc.body, { childList: true })
  for (const id of BY_CLASS) {
    const layer = doc.getElementById(id)
    if (layer) changes.observe(layer, { attributeFilter: ['class'] })
  }
  doc.defaultView?.addEventListener('resize', show)
  doc.defaultView?.addEventListener('pageshow', () => {
    shown = null
    show()
  })
  show()
}
