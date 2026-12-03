/**
 * Whether a person clip (./clip-recorder.ts) can have the camera.
 *
 * A clip records a getUserMedia stream of its own (./clip-recorder.ts, "Why not the AR canvas"). The apps' native
 * runtime (src/ar/native.ts: ARKit in the iOS app, ARCore in the Android app) holds the phone's camera for its whole
 * session, so a second capture from the WebView either fails or takes the camera from the scan; no device run has
 * said which. The scanner therefore offers no person clip while that runtime has the scan: from the moment it is
 * chosen until, if its session cannot start, the web runtime takes over (activeRuntime() 'fallback'). From then on
 * a clip is what it is on the web (./clip-recorder.ts, "Camera contention"). Once ARKit has stopped a session under the
 * scan, or the room capture has ended it (NativeARProvider.sessionEnded), no session runs again in that scan, and the
 * reason says so.
 *
 * Pure and DOM-free, and apart from the recorder, so the scanner can mark its button without loading the recorder.
 */
import type { ARProvider } from '../ar/provider'
import type { NativeARCapabilities } from '../ar/native-bridge'

const ENGINE_NAMES: Partial<Record<NativeARCapabilities['engine'], string>> = { arkit: 'ARKit', arcore: 'ARCore' }

/** The reason after AR has stopped under the scan, with what the scanner's status line says then (src/main.ts). */
export const AR_STOPPED_REASON = 'Person capture is off: AR stopped. Tap Stop to save the scan.'

/**
 * Why a person clip cannot start with this provider, or null when it can. `engine` is the native engine the page
 * found (ScanAR.capabilities()), which the reason names. A provider without activeRuntime() is a web runtime.
 */
export function personClipBlocked(
  provider: ARProvider | null,
  engine: NativeARCapabilities['engine'] | null = null,
): string | null {
  const runtime = (provider as { activeRuntime?: () => string } | null)?.activeRuntime?.()
  if (runtime === undefined || runtime === 'fallback') return null
  if ((provider as { sessionEnded?: () => string | null } | null)?.sessionEnded?.()) return AR_STOPPED_REASON
  const name = (engine && ENGINE_NAMES[engine]) ?? "the phone's AR"
  return `Person capture is off while ${name} runs the scan: both need the camera`
}
