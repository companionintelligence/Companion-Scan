/**
 * Which app a scanner page runs in, for advice that depends on it (FN-009).
 *
 * The scanner chose its device advice by user agent. The iOS app's web view says iPhone, so the app was
 * told to use Safari or install HelloXR. The Android app's says Android, so it was told to use Chrome with
 * Play Services for AR. An app runs its own AR (ARKit or ARCore through its ScanAR plugin) and a browser
 * to switch to is no remedy there. The user agent is still the right reading in a browser, where it says which browser this is.
 *
 * The shell checks read what each shell injects before any page
 * script runs, so plain node can test it.
 */
import { isAndroidShell, isCapacitorShell, isDesktopShell, parseServerAddress } from '../shared/api-base.ts'
import { isPicoHeadset } from '../shared/pico.ts'

/** The app this page runs in, or null for a browser. */
export type AppShell = 'desktop' | 'ios' | 'android' | null

export function appShell(): AppShell {
  if (isDesktopShell()) return 'desktop'
  if (isAndroidShell()) return 'android'
  // isCapacitorShell() is true on Android too, which is answered above.
  if (isCapacitorShell()) return 'ios'
  return null
}

export { isPicoHeadset }

/** Copy hint only. Camera and tracking support come from the active session. */
export function isAndroidXrBrowser(ua: string): boolean {
  return /\b(?:XREAL(?:[ _-]?Aura)?|(?:Android|Galaxy)[ _-]?XR)\b/i.test(ua)
}

/**
 * Choose wording only. The dedicated Android WebXR bundle can have a generic WebView UA.
 * A phone browser also supports WebXR, so neither navigator.xr nor ?ar=webxr identifies a headset.
 */
export function headsetGuidance(doc: Document = globalThis.document): boolean {
  const ua = doc?.defaultView?.navigator?.userAgent ?? globalThis.navigator?.userAgent ?? ''
  if (isPicoHeadset(ua) || isAndroidXrBrowser(ua) || /\b(?:OculusBrowser|Quest[ _-]?[23]S?)\b/i.test(ua)) return true
  return isAndroidShell() && doc?.querySelector?.('meta[name="scan-ar-runtime"]')?.getAttribute('content') === 'webxr'
}

/** localhost:8787 resolves to the viewing device. Only a computer can host the gimbal service. */
export function offersGimbalLink(doc: Document): boolean {
  return isDesktopShell() || isComputerBrowser(doc)
}

/** A browser on a computer: no app around it, no headset, no phone or tablet. A walk is scanned on a phone. */
export function isComputerBrowser(doc: Document): boolean {
  if (isCapacitorShell() || isDesktopShell() || headsetGuidance(doc)) return false
  const nav = doc.defaultView?.navigator
  const ua = nav?.userAgent ?? ''
  const hints = (nav as (Navigator & { userAgentData?: { mobile?: boolean; platform?: string } }) | undefined)?.userAgentData
  if (hints?.mobile || /Android|iOS/.test(hints?.platform ?? '') || /Android|iPhone|iPad|iPod|Mobile|visionOS/i.test(ua)) return false
  // Safari on iPad can report the same desktop user agent as macOS.
  if (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1) return false
  return /Windows NT|Macintosh|X11|CrOS|Linux (?:x86_64|i686)/i.test(ua)
}

/**
 * Start a separate browser session with the headset's optional scene features.
 * Never forward app credentials, a pairing code, or any of the current page's parameters.
 */
export function picoBrowserUrl(shell: AppShell, base: string): string | null {
  if (shell !== 'android') return null
  const server = parseServerAddress(base, 'https://localhost')
  return server.ok ? server.origin + '/webxr.html?xrscene=on' : null
}
