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

/**
 * Choose wording only. The dedicated Android WebXR bundle can have a generic WebView UA.
 * A phone browser also supports WebXR, so neither navigator.xr nor ?ar=webxr identifies a headset.
 */
export function headsetGuidance(doc: Document = globalThis.document): boolean {
  const ua = doc?.defaultView?.navigator?.userAgent ?? globalThis.navigator?.userAgent ?? ''
  if (isPicoHeadset(ua) || /\b(?:OculusBrowser|Quest[ _-]?[23]S?|XREAL|(?:Android|Galaxy)[ _-]XR)\b/i.test(ua)) return true
  return isAndroidShell() && doc?.querySelector?.('meta[name="scan-ar-runtime"]')?.getAttribute('content') === 'webxr'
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
