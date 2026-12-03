/**
 * The phone apps' launch-timing line (src/shared/launch-timing.ts), which device row N-01 of the iOS review reads
 * (A-06): its words, the marks that tell a first launch, a relaunch and a later page of the same run apart, and where
 * src/main.ts logs it.
 *
 * Run: npm run test:mobile-config
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchKind, launchTimingLine, logLaunchTiming, pageLaunchClock, type LaunchMarks } from '../../../src/shared/launch-timing.ts'
import { LAUNCHED_KEY, LAUNCH_SESSION_KEY } from '../../../src/shared/storage-keys.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ORIGIN = Date.UTC(2026, 11, 2, 22, 33, 1, 123)

function memoryStorage(): Storage & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  } as unknown as Storage & { values: Map<string, string> }
}

/** A phone: localStorage, which outlives the app's runs, and the sessionStorage of the run going on. */
function phone() {
  const device = memoryStorage()
  let run = memoryStorage()
  const marks: LaunchMarks = { device: () => device, run: () => run }
  return {
    device,
    marks,
    get run() { return run },
    /** The app is quit and opened again: the WebView is a new one, with empty sessionStorage. */
    relaunch() { run = memoryStorage() },
  }
}

test('the line says which load it is, when Start was ready and the page painted, and when the page began', () => {
  const clock = { now: 1529.6, origin: ORIGIN, firstPaint: 411.7 }
  assert.equal(launchTimingLine(clock, 'first launch'),
    '[launch] first launch: Start ready 1530 ms after the page began loading (first paint 412 ms; page began 2026-12-02T22:33:01.123Z)')
  assert.match(launchTimingLine(clock, 'relaunch'), /^\[launch\] relaunch: Start ready 1530 ms/)
  assert.match(launchTimingLine(clock, 'page load'), /^\[launch\] page load: Start ready 1530 ms/)
  assert.match(launchTimingLine(clock, 'launch'), /^\[launch\] launch: Start ready 1530 ms/, 'storage that cannot say gives no claim')
  assert.match(launchTimingLine({ ...clock, firstPaint: null }, 'first launch'), /\(no paint timing; page began/)
})

test('a first launch, a relaunch, and the later pages of a run are told apart by two marks the line sets', () => {
  assert.equal(LAUNCHED_KEY, 'companion-scan-launched', 'frozen: renaming it makes every installed app report one more first launch')
  assert.equal(LAUNCH_SESSION_KEY, 'companion-scan-launch-session')
  const app = phone()
  const lines: string[] = []
  const load = () => logLaunchTiming({ now: 900, origin: ORIGIN, firstPaint: null }, app.marks, (line) => lines.push(line))

  load()
  assert.equal(app.device.values.get(LAUNCHED_KEY), '1')
  assert.equal(app.run.values.get(LAUNCH_SESSION_KEY), '1')
  // The scanner reloads after End scan, and the person comes back to it from the editor: the same run, the same WebView.
  load()
  load()
  app.relaunch()
  load()
  load()
  assert.deepEqual(lines.map((line) => line.split(':')[0]), [
    '[launch] first launch', '[launch] page load', '[launch] page load', '[launch] relaunch', '[launch] page load',
  ])
})

test('a later page of the run leaves the first-launch mark alone', () => {
  const app = phone()
  app.run.setItem(LAUNCH_SESSION_KEY, '1')
  assert.equal(launchKind(app.marks), 'page load')
  assert.equal(app.device.values.has(LAUNCHED_KEY), false, 'a page load is not a launch, so it does not use up the first one')
  app.relaunch()
  assert.equal(launchKind(app.marks), 'first launch')
})

test('storage that is missing or throws still gets the timing, with no claim it cannot back', () => {
  const clock = { now: 900, origin: ORIGIN, firstPaint: null }
  const throwing = { getItem: () => { throw new Error('SecurityError') }, setItem: () => undefined }
  const quiet = () => undefined
  assert.match(logLaunchTiming(clock, { device: () => throwing, run: () => throwing }, quiet), /^\[launch\] launch: Start ready 900 ms/)
  assert.match(logLaunchTiming(clock, { device: () => null, run: () => null }, quiet), /^\[launch\] launch: /)
  assert.match(logLaunchTiming(clock, { device: () => { throw new Error('SecurityError') }, run: () => null }, quiet), /^\[launch\] launch: /)
  // Without the run's mark a relaunch cannot be told from a reload, but a device that never logged is still at its first.
  const device = memoryStorage()
  assert.equal(launchKind({ device: () => device, run: () => null }), 'first launch')
  assert.equal(launchKind({ device: () => device, run: () => null }), 'launch')
  assert.equal(launchKind({ device: () => device, run: () => throwing }), 'launch')
})

test("the page's clock: performance.now(), its time origin, and the first contentful paint where there is one", () => {
  const perf = {
    now: () => 1200,
    timeOrigin: ORIGIN,
    getEntriesByName: (name: string) => (name === 'first-contentful-paint' ? [{ startTime: 300 }] : []),
  } as unknown as Performance
  assert.deepEqual(pageLaunchClock(perf), { now: 1200, origin: ORIGIN, firstPaint: 300 })
  const noPaint = { ...perf, now: () => 1200, timeOrigin: ORIGIN, getEntriesByName: () => [] } as unknown as Performance
  assert.equal(pageLaunchClock(noPaint).firstPaint, null)
})

test('the scanner logs it in the phone apps, as soon as Start is ready', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(main, /import \{ logLaunchTiming \} from '\.\/shared\/launch-timing'/)
  assert.match(main, /\n {2}if \(!desktopApp\) setStartButtonState\('ready'\)\n(?: {2}\/\/.*\n)* {2}if \(isNativeShell\(\) && !desktopApp\) logLaunchTiming\(\)\n/,
    'right after the button is made ready; the desktop app, whose button stays unavailable, and the web do not log it')
  assert.equal(main.match(/logLaunchTiming\(/g)?.length, 1, 'once per page load')
})
