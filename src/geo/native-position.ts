/**
 * The scanner's positions in the iOS app, from Core Location through the ScanAR plugin (ScanARPlugin+Location.swift).
 * The web view's own geolocation asks a second time there, naming "localhost", after the app's question. Elsewhere
 * (browsers, the desktop app, Android) this is undefined and GeoTracker reads the web's geolocation.
 */
import { scanARPlugin, type NativeListenerHandle } from '../ar/native-bridge.ts'
import type { PositionSource } from './geo-tracker.ts'

export function nativePositions(): PositionSource | undefined {
  const plugin = scanARPlugin()
  if (!plugin?.startLocation) return undefined
  return {
    watch(onPosition, onError) {
      let stopped = false
      const handles: Array<Promise<NativeListenerHandle>> = [
        plugin.addListener('location', (e) => {
          if (stopped) return
          onPosition({ coords: { latitude: e.latitude, longitude: e.longitude, accuracy: e.accuracy, altitude: e.altitude ?? null }, timestamp: e.timestamp })
        }),
        plugin.addListener('locationError', (e) => { if (!stopped) onError(e) }),
      ]
      // Listening first, so the first position is not sent before anyone hears it.
      void Promise.all(handles)
        .then(() => (stopped ? undefined : plugin.startLocation!()))
        .catch((error: unknown) => onError({ message: error instanceof Error ? error.message : String(error) }))
      return () => {
        stopped = true
        void plugin.stopLocation?.().catch(() => undefined)
        // Each listener on its own: removeAllListeners() would end the AR session too.
        // The phone's bridge returns the handle itself, not the promise the type declares (native-bridge.js).
        for (const handle of handles) void Promise.resolve(handle).then((h) => h.remove()).catch(() => undefined)
      }
    },
  }
}
