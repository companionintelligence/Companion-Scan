/**
 * The colour of the clock and icons in the Android app's status bar (#957).
 *
 * capacitor.config.ts sets them light (`SystemBars` style `DARK`), for the camera, the 3D view and today's screens, which
 * stay dark in both themes (./theme.ts). From WebView 140 Capacitor lets the page draw under the status bar, so in
 * light mode a redesigned page (`.fp-page`) puts its pale ground behind those light icons. This module sets dark icons
 * (`LIGHT`) while such a page is at the top of the screen and light ones (`DARK`) otherwise.
 *
 * Under an older WebView the page starts below the bar, which sits on the app's dark window: Capacitor then sets
 * `--safe-area-inset-top` to 0 on the root, and the icons stay light. The style is native state that outlives the page,
 * so a page that leaves puts it back to the configured `DARK` for the next one, which may not follow it.
 */
import { isAndroidShell } from '../shared/api-base.ts'

export type BarStyle = 'LIGHT' | 'DARK'

export interface SystemBarsPlugin {
  setStyle(options: { style: BarStyle }): Promise<void>
}

/** How long a burst of changes is gathered before the bar is checked again. */
export const SYSTEM_BARS_SETTLE_MS = 120

/**
 * The modal layers whose backdrop is clear (public/styles/app.css): a page's More menu and the line-up's match sheet.
 * The page they opened over still shows under the bar. While one is open that page can't be hit, so the bar keeps the
 * style it had.
 */
export const CLEAR_LAYERS = '.fp-menu-layer, .line-up-match-sheet'

/**
 * The style for what is under the status bar: dark icons only over a light-theme page the WebView draws beneath it.
 * `topInset` is the page's inset under the bar in CSS pixels, 0 when the page starts below it.
 */
export function barStyleFor(theme: string | null | undefined, underBar: Element | null, topInset: number): BarStyle {
  if (theme !== 'light' || !(topInset > 0)) return 'DARK'
  const surface = underBar?.closest('.fp-page, .fp-stage')
  return surface?.classList.contains('fp-page') ? 'LIGHT' : 'DARK'
}

/** Capacitor's SystemBars in the Android app, or null anywhere else. */
export function systemBarsPlugin(): SystemBarsPlugin | null {
  if (!isAndroidShell()) return null
  const plugins = (globalThis as { Capacitor?: { Plugins?: { SystemBars?: SystemBarsPlugin } } }).Capacitor?.Plugins
  return plugins?.SystemBars ?? null
}

type Win = Pick<Window, 'innerWidth' | 'setTimeout' | 'clearTimeout' | 'addEventListener' | 'removeEventListener'>

/**
 * Keeps the status bar's style in step with the page: now, and again whenever the theme, the insets or the screens on
 * top change. Returns a function that stops following. Outside the Android app it does nothing.
 */
export function followSystemBars(
  doc: Document = document,
  plugin: SystemBarsPlugin | null = systemBarsPlugin(),
  win: Win = window,
  Observer: typeof MutationObserver = globalThis.MutationObserver,
): () => void {
  if (!plugin || !Observer) return () => {}
  const root = doc.documentElement
  let current: BarStyle | null = null
  let timer: ReturnType<Win['setTimeout']> | null = null
  const set = (style: BarStyle): void => {
    if (style === current) return
    current = style
    void plugin.setStyle({ style }).catch(() => {
      // An older app without the plugin's setStyle keeps its configured style.
    })
  }
  const check = (): void => {
    timer = null
    // A point just inside the top edge: pages behind an open one are inert, so the hit is the screen on top.
    const underBar = doc.elementFromPoint(win.innerWidth / 2, 1)
    if (underBar?.closest(CLEAR_LAYERS)) return
    const inset = Number.parseFloat(root.style.getPropertyValue('--safe-area-inset-top')) || 0
    set(barStyleFor(root.getAttribute('data-theme'), underBar, inset))
  }
  const schedule = (): void => {
    if (timer === null) timer = win.setTimeout(check, SYSTEM_BARS_SETTLE_MS)
  }
  const observer = new Observer(schedule)
  // The theme, and the insets Capacitor writes on the root's style.
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'style'] })
  // Pages and screens opening, closing or being hidden. Inline styles below the root are left out: the camera's
  // overlays move every frame.
  if (doc.body) observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'inert'] })
  const leave = (): void => set('DARK')
  win.addEventListener('resize', schedule)
  win.addEventListener('pagehide', leave)
  // A page brought back from the back/forward cache left the bar at DARK.
  win.addEventListener('pageshow', schedule)
  check()
  return () => {
    observer.disconnect()
    if (timer !== null) win.clearTimeout(timer)
    win.removeEventListener('resize', schedule)
    win.removeEventListener('pagehide', leave)
    win.removeEventListener('pageshow', schedule)
  }
}
