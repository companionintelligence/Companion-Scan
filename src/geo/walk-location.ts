import { SEED_FIX_WINDOW_S } from '../world/georef.ts'
import type { GeoTracker } from './geo-tracker.ts'

export interface LocationAppState {
  addListener(event: 'appStateChange', update: (state: { isActive: boolean }) => void): Promise<{ remove(): Promise<void> }>
}

/** One owner per scanner page. The first pose starts the clock, even if permission checks or review take time. */
export function walkLocation(options: {
  tracker: GeoTracker
  startHeading(): () => void
  allowed(): Promise<boolean>
  doc: Pick<Document, 'hidden' | 'addEventListener'>
  app?: LocationAppState
}) {
  const { tracker, doc } = options
  let until = 0
  let active = true
  let reviewing = false
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopHeading: (() => void) | undefined
  let listening = false

  function stopPositions(): void {
    clearTimeout(timer)
    stopHeading?.()
    stopHeading = undefined
    tracker.stopPositions()
  }

  function refresh(): void {
    const shouldListen = until !== 0 && active && !doc.hidden && !reviewing
    if (shouldListen === listening) return
    listening = shouldListen
    const run = ++generation
    if (!listening) {
      tracker.stop()
      stopPositions()
      return
    }
    void options.allowed().then((allowed) => {
      if (!allowed || run !== generation || doc.hidden) return
      const remaining = until - Date.now()
      if (remaining <= 0) {
        // Calibration still needs the page's magnetometer, which does not start a location service.
        tracker.startOrientation()
        return
      }
      timer = setTimeout(stopPositions, remaining)
      // iOS true north runs a second Core Location manager, so both must stop together.
      stopHeading = options.startHeading()
      return tracker.start({ restore: false, until })
    }).catch(() => {
      if (run === generation) stopPositions()
    })
  }

  doc.addEventListener('visibilitychange', refresh)
  // Capacitor can report an app transition before its WebView sends visibilitychange.
  if (options.app?.addListener) {
    void Promise.resolve(options.app.addListener('appStateChange', ({ isActive }) => {
      active = isActive
      refresh()
    })).catch(() => { /* document visibility remains available */ })
  }
  return {
    begin(startedAt: number) {
      if (until !== 0) return
      until = startedAt + SEED_FIX_WINDOW_S * 1_000
      refresh()
    },
    review(value: boolean) {
      reviewing = value
      refresh()
    },
    end() {
      until = 0
      refresh()
    },
  }
}

/**
 * Whether location is allowed now, so starting it shows no prompt. Unknown counts as no.
 *
 * In the Android app the app's own grant decides. The app answers the WebView's location question itself
 * (ScanWebChromeClient) and doesn't let the WebView keep that answer, so a WebView that has the Permissions API
 * (WebView 145 on Android 17) answers `prompt` however Android is set, and one that lacks it (WebView 124) can't say.
 * Everywhere else the browser's permission state decides.
 */
export async function locationPermitted(options: {
  android: boolean
  bridge: { locationGrant?(): Promise<{ granted: boolean }> } | null
  permissions?: Pick<Permissions, 'query'>
}): Promise<boolean> {
  if (options.android) return androidLocationGranted(options.bridge)
  try {
    const state = await options.permissions?.query({ name: 'geolocation' })
    return state?.state === 'granted'
  } catch {
    return false
  }
}

/** The Android app's own location grant. The bridge only reads an existing
 * foreground grant. A missing method or a failed native call cannot opt in. */
export async function androidLocationGranted(
  bridge: { locationGrant?(): Promise<{ granted: boolean }> } | null,
): Promise<boolean> {
  try {
    return (await bridge?.locationGrant?.())?.granted === true
  } catch {
    return false
  }
}
