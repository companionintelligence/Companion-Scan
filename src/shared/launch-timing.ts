/**
 * The phone apps' launch-timing line, for device row N-01 of the iOS review (A-06: the Simulator's first launch stayed
 * blank for over a minute, a relaunch drew the start screen in about 2 s).
 *
 * Logged once a page load, when the Start button becomes ready: how long after the page began loading it first painted
 * and the button became ready, which load this is, and the wall-clock time the page began. Safari's Web Inspector shows
 * it, and so does the device console of a debug build (`xcrun devicectl device process launch --console`), whose own
 * timestamps place the page against the app's launch. Time before the page began is the app's or WebKit's start, which
 * the page cannot see.
 *
 * Which load it is comes from two marks the line sets:
 *  - `first launch`: localStorage has no LAUNCHED_KEY, so no page has logged the line on this device since the app was
 *    installed or its data cleared.
 *  - `relaunch`: localStorage has it, and sessionStorage has no LAUNCH_SESSION_KEY. The WebView keeps sessionStorage
 *    across the reloads and page changes of one run of the app, and a relaunch starts it empty.
 *  - `page load`: sessionStorage has it, so an earlier page of this run logged the line: the scanner reloads after End
 *    scan, say, or the person comes back to it from the editor. That is not a launch, so it leaves LAUNCHED_KEY alone.
 *  - `launch`: storage could not say which.
 * The clock, the storages and the log are passed in, so it unit-tests without a browser.
 */
import { LAUNCHED_KEY, LAUNCH_SESSION_KEY } from './storage-keys.ts'

export interface LaunchClock {
  /** ms since the page began loading (performance.now()). */
  now: number
  /** When the page began loading, in epoch ms (performance.timeOrigin). */
  origin: number
  /** The first contentful paint, in ms since the page began, where the browser reports one. */
  firstPaint: number | null
}

type LaunchStorage = Pick<Storage, 'getItem' | 'setItem'>

/** Where the marks are kept. Each is a function, because reaching a storage can throw. */
export interface LaunchMarks {
  /** Kept across launches: LAUNCHED_KEY, in localStorage. */
  device: () => LaunchStorage | null
  /** Kept across the page loads of one run, and empty after a relaunch: LAUNCH_SESSION_KEY, in sessionStorage. */
  run: () => LaunchStorage | null
}

/** Which load the line reports. */
export type LaunchKind = 'first launch' | 'relaunch' | 'page load' | 'launch'

/** The page's own storages. */
export const PAGE_LAUNCH_MARKS: LaunchMarks = {
  device: () => globalThis.localStorage ?? null,
  run: () => globalThis.sessionStorage ?? null,
}

/** The line itself. */
export function launchTimingLine(clock: LaunchClock, kind: LaunchKind): string {
  const paint = clock.firstPaint === null ? 'no paint timing' : `first paint ${Math.round(clock.firstPaint)} ms`
  return `[launch] ${kind}: Start ready ${Math.round(clock.now)} ms after the page began loading `
    + `(${paint}; page began ${new Date(clock.origin).toISOString()})`
}

/** The page's own clock. */
export function pageLaunchClock(perf: Performance = performance): LaunchClock {
  const paint = perf.getEntriesByName?.('first-contentful-paint')[0]
  return { now: perf.now(), origin: perf.timeOrigin, firstPaint: paint ? paint.startTime : null }
}

/** Which load this is, from the marks, which it then sets. */
export function launchKind(marks: LaunchMarks): LaunchKind {
  let runMarked = false
  try {
    const run = marks.run()
    if (run) {
      if (run.getItem(LAUNCH_SESSION_KEY) !== null) return 'page load'
      run.setItem(LAUNCH_SESSION_KEY, '1')
      runMarked = true
    }
  } catch {
    // Without the run's mark, a later page of this run cannot be told from a relaunch.
  }
  try {
    const device = marks.device()
    if (device) {
      if (device.getItem(LAUNCHED_KEY) === null) {
        device.setItem(LAUNCHED_KEY, '1')
        return 'first launch'
      }
      return runMarked ? 'relaunch' : 'launch'
    }
  } catch {
    // A storage that throws cannot say which launch this is; the timing is still worth the line.
  }
  return 'launch'
}

/** Logs the line, sets the marks, and returns the line. */
export function logLaunchTiming(
  clock: LaunchClock = pageLaunchClock(),
  marks: LaunchMarks = PAGE_LAUNCH_MARKS,
  log: (line: string) => void = (line) => console.log(line),
): string {
  const line = launchTimingLine(clock, launchKind(marks))
  log(line)
  return line
}
