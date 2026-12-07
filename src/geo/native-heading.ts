/**
 * Core Location's heading from the iOS shell, for the geo tracker (G31).
 *
 * The page's own compass is from magnetic north: `webkitCompassHeading` on an iPhone, the angles of an absolute
 * orientation event elsewhere (./compass-heading.ts). In the iOS shell the ScanAR plugin also answers `heading()` with
 * Core Location's `CLHeading` (mobile/ios/App/App/ScanARPlugin.swift, HeadingStream), whose `trueHeading` is from true
 * north once Core Location has a location to work the declination out from. This asks for it once a second and hands
 * each answer to `note` (GeoTracker.noteNativeHeading), which uses it while it is valid and fresh.
 *
 * A shell without the method (the Android plugin, an iOS build from before it) is never asked, and one that refuses the
 * call is not asked again: the page's own compass is used, as before.
 */
import type { NativeHeadingSample } from './compass-heading.ts'

/** What `heading()` answers. The three numbers are `CLHeading`'s, as Core Location gives them. */
export interface NativeHeadingAnswer extends Partial<NativeHeadingSample> {
  /**
   * False until Core Location has given a heading: the app has no location permission yet (the plugin never asks for
   * it; the page's own geolocation prompt does), the phone has no compass, or no heading has come in.
   */
  available: boolean
}

/** The part of the ScanAR plugin this reads (ScanARPlugin in src/ar/native-bridge.ts). */
export interface NativeHeadingPlugin {
  /** `{ stop: true }` stops Core Location's heading and location updates until the next call. */
  heading?(options?: { stop?: boolean }): Promise<NativeHeadingAnswer>
}

/** How often the shell is asked, ms. Its answer is the latest heading, so this is how stale a heading can be. Adopted, not measured. */
export const NATIVE_HEADING_POLL_MS = 1_000

/** The sample one answer gives, or null when it has none: not available, or a field missing. */
export function sampleFromAnswer(answer: NativeHeadingAnswer | null | undefined): NativeHeadingSample | null {
  if (!answer || answer.available !== true) return null
  const { trueHeading, magneticHeading, headingAccuracy } = answer
  if (typeof trueHeading !== 'number' || typeof magneticHeading !== 'number' || typeof headingAccuracy !== 'number') return null
  return { trueHeading, magneticHeading, headingAccuracy }
}

interface Timers {
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

/**
 * Asks the shell for its heading now and then every {@link NATIVE_HEADING_POLL_MS}, one call at a time, and hands each
 * answer to `note`. Returns the function that stops it: the asking ends, `note(null)` drops the last heading, and the
 * shell is told to stop Core Location's updates. Without a plugin, or with one that has no `heading()`, nothing runs.
 */
export function startNativeHeadingPoll(options: {
  plugin: NativeHeadingPlugin | null
  note: (sample: NativeHeadingSample | null) => void
  intervalMs?: number
  timers?: Timers
}): () => void {
  const plugin = options.plugin
  const heading = plugin?.heading
  if (!plugin || typeof heading !== 'function') return () => {}
  const timers: Timers = options.timers ?? {
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>),
  }
  let stopped = false
  let asking = false
  const ask = (): void => {
    if (stopped || asking) return
    asking = true
    heading.call(plugin).then(
      (answer) => {
        asking = false
        if (!stopped) options.note(sampleFromAnswer(answer))
      },
      // A shell that refuses the call has no heading to give: the page's own compass stays, and it is not asked again.
      () => {
        asking = false
        stop()
      },
    )
  }
  const timer = timers.setInterval(ask, options.intervalMs ?? NATIVE_HEADING_POLL_MS)
  function stop(): void {
    if (stopped) return
    stopped = true
    timers.clearInterval(timer)
    options.note(null)
    heading!.call(plugin, { stop: true }).catch(() => {})
  }
  ask()
  return stop
}
