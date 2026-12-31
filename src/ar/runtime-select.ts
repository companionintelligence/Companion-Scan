import type { NativeARCapabilities } from './native-bridge.ts'

/**
 * Whether the scanner starts on the native AR runtime (ARKit on iOS, ARCore on Android)
 * instead of the web runtimes (webRuntimeOrder below). Kept pure so the rule is tested without
 * a device.
 *
 * The web runtimes keep their URL switches: `?ar=webxr` and `?ar=8thwall` never pick native,
 * whatever the device can do. Otherwise native wins whenever the native layer reports that a
 * session can start. A native session that fails to start falls back to the web runtimes inside
 * NativeARProvider.start(), so this choice is not final.
 */
export interface NativeRuntimeChoice {
  /** The `?ar=` query value, if any. */
  forced: string | null
  /** The native layer reported that an AR session can start on this device. */
  nativeSupported: boolean
}

export function preferNativeRuntime(choice: NativeRuntimeChoice): boolean {
  if (choice.forced === 'webxr' || choice.forced === '8thwall') return false
  return choice.nativeSupported
}

/**
 * The runtime a build forces when the page's URL names none. `VITE_AR_RUNTIME=8thwall` at build time makes
 * the 8th Wall engine the runtime, so the native runtime is never chosen (the Android 8th Wall APK).
 * `VITE_AR_RUNTIME=webxr` makes WebXR the only runtime: the native runtime is never chosen, and the bundle
 * leaves the 8th Wall engine out (the WebXR-only APK, docs/targets/android-webxr.md). Any other value, or no
 * value, forces nothing.
 */
export function buildForcedRuntime(buildValue: string | null | undefined): string | null {
  return buildValue === '8thwall' || buildValue === 'webxr' ? buildValue : null
}

/**
 * The runtime the page is forced into: the URL's `ar` value when it has one, else the build's
 * (buildForcedRuntime). A build that forces WebXR carries no 8th Wall engine, so there the URL cannot
 * pick 8th Wall, or anything other than WebXR.
 *
 * With neither, a PICO (`pico`, headsetImportsOnly in ../shared/pico.ts) gets WebXR alone. Its browser reports a refused
 * AR question as a session it does not support, so with 8th Wall behind WebXR a refusal would open 8th Wall's camera view.
 */
export function pageForcedRuntime(urlValue: string | null, buildValue: string | null | undefined, pico = false): string | null {
  const build = buildForcedRuntime(buildValue)
  return build === 'webxr' ? 'webxr' : urlValue ?? build ?? (pico ? 'webxr' : null)
}

/** How many times the page asks the native layer again while its answer still says 'checking'. */
export const NATIVE_RECHECKS = 5
/** The wait before each ask again, in ms. */
export const NATIVE_RECHECK_MS = 1000

/**
 * The native answer the runtime choice is made from. ARCore can still be checking at boot, and a 'checking'
 * answer is not final, so the page asks again: at most NATIVE_RECHECKS times, NATIVE_RECHECK_MS apart, and only
 * while the answer says so. A null answer (no native layer, or a failed call) ends the asks. Under `?ar=webxr`
 * or `?ar=8thwall` native is never chosen, so nothing is waited for.
 */
export async function settleNativeProbe(
  forced: string | null,
  first: NativeARCapabilities | null,
  probe: () => Promise<NativeARCapabilities | null>,
  sleep: (ms: number) => Promise<void>,
): Promise<NativeARCapabilities | null> {
  if (!preferNativeRuntime({ forced, nativeSupported: true })) return first
  let latest = first
  for (let asks = 0; latest?.checking === true && asks < NATIVE_RECHECKS; asks++) {
    await sleep(NATIVE_RECHECK_MS)
    latest = await probe()
  }
  return latest
}

/** The runtime the scanner starts on, and the status note for the web runtime when native was passed over. */
export interface NativeRuntimeDecision {
  native: boolean
  /** Set only when ARCore is not installed or needs an update: why native was passed over, for the 8th Wall status line. */
  note: string | null
}

/**
 * The runtime choice from the settled native answer. preferNativeRuntime() decides, as it always has. The note
 * names only the two states the user can fix, and only where native was open to the choice at all.
 */
export function chooseNativeRuntime(forced: string | null, probe: NativeARCapabilities | null): NativeRuntimeDecision {
  const native = probe !== null && preferNativeRuntime({ forced, nativeSupported: probe.supported })
  const why = probe?.engine === 'arcore' && !probe.supported ? probe.reason?.split('. ')[0] : undefined
  const note = why && preferNativeRuntime({ forced, nativeSupported: true }) ? `${why}, using 8th Wall` : null
  return { native, note }
}

/** The two runtimes a browser can scan with. */
export type WebRuntime = 'webxr' | '8thwall'

/**
 * The web runtimes in the order the scanner tries them. One client for every browser: where the browser has an
 * immersive AR session, which is the one that shows the room through (`immersiveAr`, isSessionSupported
 * ('immersive-ar')), WebXR goes first and 8th Wall stands behind it. Everywhere else, 8th Wall first.
 *
 * `?ar=webxr` is WebXR alone: such a page never loads the 8th Wall engine (index.html). `?ar=8thwall` is 8th Wall
 * first, with WebXR behind it, as it has been.
 */
export function webRuntimeOrder(forced: string | null, immersiveAr: boolean): WebRuntime[] {
  if (forced === 'webxr') return ['webxr']
  if (forced === '8thwall' || !immersiveAr) return ['8thwall', 'webxr']
  return ['webxr', '8thwall']
}

/**
 * Where a switch to the other runtime goes: the scanner, with every query parameter this page
 * has except `ar`, and `ar=webxr` or `ar=8thwall` when it switches to that runtime. `'default'` drops `ar`, which
 * lets the page choose (webRuntimeOrder).
 *
 * The switch used to go to '/?ar=webxr' or '/', so `?debug=pose`, `?project=`, `?world=` and the rest were lost
 * on the way, while webxr.html, the other entry to WebXR, carries them (its scannerUrl()) (FN-013). `ar` is set
 * last, as webxr.html sets it, so the switch always wins over an `ar` the page already had. The scanner's own switch
 * (#xr-mode-link) went with the rail in wave 29's 0008, so the scanner page no longer links with it.
 */
export function runtimeSwitchHref(search: string, target: WebRuntime | 'default'): string {
  const params = new URLSearchParams(search)
  params.delete('ar')
  if (target !== 'default') params.set('ar', target)
  const query = params.toString()
  return query ? `/?${query}` : '/'
}
