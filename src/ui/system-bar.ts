/**
 * The clock and battery at the top of the iOS app, in the colour that reads on what is under them.
 *
 * The app starts dark (mobile/capacitor.config.ts), so the shell draws them white. The pages follow the phone's light or
 * dark setting and the camera stays dark in both, so the page says which it is through Capacitor's SystemBars plugin.
 * Android draws its bars over the app's dark window and keeps the shell's style.
 */
import { appShell } from './platform-advice.ts'

/** What SystemBars.setStyle takes: DARK is for a dark ground (white text), LIGHT for a light one. */
export type BarStyle = 'DARK' | 'LIGHT'

interface SystemBarsPlugin { setStyle?: (options: { style: BarStyle }) => Promise<void> }

/** The style for a CSS colour as getComputedStyle writes it; null where it is see-through and says nothing. */
export function barStyleOver(color: string): BarStyle | null {
  const parts = /^rgba?\(([^)]+)\)$/.exec(color.trim())?.[1]?.split(/[\s,/]+/).filter(Boolean).map(Number)
  if (!parts || parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null
  if ((parts[3] ?? 1) < 0.5) return null
  const [r, g, b] = parts as [number, number, number]
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5 ? 'LIGHT' : 'DARK'
}

/** The style for what is drawn at the top of the page; null while a dialog's shade is over it, which changes nothing. */
export function barStyleNow(doc: Document): BarStyle | null {
  const view = doc.defaultView
  if (!view) return null
  let at: Element | null = doc.elementFromPoint(view.innerWidth / 2, 2)
  if (at?.closest('dialog, .fp-shade')) return null
  // The camera's own picture is behind a see-through page.
  if (at?.closest('.fp-stage')) return 'DARK'
  for (; at; at = at.parentElement) {
    const style = barStyleOver(view.getComputedStyle(at).backgroundColor)
    if (style) return style
  }
  return 'DARK'
}

/** Keeps the iOS app's clock readable as pages open and close and the theme changes. Does nothing elsewhere. */
export function followSystemBar(doc: Document = document): void {
  const plugin = (globalThis as { Capacitor?: { Plugins?: { SystemBars?: SystemBarsPlugin } } }).Capacitor?.Plugins?.SystemBars
  const view = doc.defaultView
  if (appShell() !== 'ios' || !plugin?.setStyle || !view) return
  let set: BarStyle | null = null
  let waiting = false
  const apply = (): void => {
    waiting = false
    const style = barStyleNow(doc)
    if (!style || style === set) return
    set = style
    void plugin.setStyle?.({ style }).catch(() => { set = null })
  }
  const soon = (): void => {
    if (waiting) return
    waiting = true
    view.requestAnimationFrame(apply)
  }
  // Pages, the camera and Home are children of the body, so nothing drawn during a walk runs this.
  const watch = new view.MutationObserver(soon)
  watch.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  watch.observe(doc.body, { childList: true })
  view.addEventListener('pageshow', soon)
  soon()
}
