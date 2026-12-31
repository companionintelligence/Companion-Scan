/**
 * Wave 14, ticket 0003 (scanner-ui): the scanner boot (src/main.ts) and its start screen.
 *
 * main() touches the DOM when it loads, so node cannot import main.ts. As in desktop_engine_state.test.ts, the
 * pieces that decide something are run here from main.ts's own text against stand-ins, and the order of the boot
 * is read from the source:
 *
 *  - F-14 and FN-002: onboarding, the help button and the shell sign-in return are wired before main() can return,
 *    and the help button sits above the start screen;
 *  - F-16: an 8th Wall provider that fails, then a WebXR that fails, ends in the no-runtime path;
 *  - F-17: a read-only tab says why on the start screen;
 *  - FN-019: the desktop app's start screen says live capture needs a phone, from the start;
 *  - FN-009: device advice and the motion refusal are chosen per app before per browser;
 *  - F-06: the test hooks are installed only in a dev build or under ?mock=;
 *  - FN-012, FN-015, FN-017, FN-022, FN-028.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-14-scanner-ui-boot.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { engineExpected } from '../../../src/ar/engine-state.ts'
import { webRuntimeOrder } from '../../../src/ar/runtime-select.ts'
import { isClientId, isTakeId, newClientId, newTakeId } from '../../../src/shared/take-id.ts'
import {
  appShell,
  isComputerBrowser,
  isPicoHeadset,
  picoBrowserUrl,
} from '../../../src/ui/platform-advice.ts'
import { SHOW_AR_HELP_LINES, showArHelpWordsMax } from '../../support/startup-budget.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const main = read('src/main.ts')
const html = read('index.html')

/** The text of `source` from `from` up to, not including, `to`. */
function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from)
  assert.notEqual(start, -1, `main.ts has: ${from}`)
  const end = source.indexOf(to, start)
  assert.notEqual(end, -1, `main.ts has, after it: ${to}`)
  return source.slice(start, end)
}

/** A top-level function of main.ts, from its `function` line to the closing brace at column 0. */
function topLevelFunction(name: string): string {
  const from = [`\nfunction ${name}(`, `\nasync function ${name}(`].map((head) => main.indexOf(head)).find((at) => at !== -1) ?? -1
  assert.notEqual(from, -1, `main.ts declares ${name}`)
  const to = main.indexOf('\n}\n', from)
  return main.slice(from + 1, to + 3)
}

const mainBody = between(main, 'async function main() {', '\n// ─── Helpers')
const at = (needle: string) => {
  const index = mainBody.indexOf(needle)
  assert.notEqual(index, -1, `main() has: ${needle}`)
  return index
}
const insecureReturn = () => at('if (!window.isSecureContext) {')
const noRuntimeReturn = () => at("console.error('[main] No AR runtime available:', webxrFailure)")

// ── F-14: what has to work before the boot can give up ───────────────────────────────────────────

test('F-14: onboarding and the sign-in return are wired before main() can return', () => {
  const wired = at('wireOnboarding(onboarding, firstRunWelcome)')
  assert.ok(wired < insecureReturn(), 'before the insecure-context return')
  assert.ok(wired < noRuntimeReturn(), 'before the no-runtime return')
  const wire = topLevelFunction('wireOnboarding')
  assert.match(wire, /void initShellSignIn\(\(signedIn\) => \{/, 'the shell sign-in return')
  assert.match(wire, /const onboarded = !!localStorage\.getItem\(ONBOARDING_KEY\)/, 'a phone that finished onboarding sees neither')
  assert.match(wire, /else if \(onboarding === 'overlay'\) void runOnboarding\(\)/, 'the overlay on request, not awaited')
  assert.match(wire, /else \{\n\s+openFirstRun\(\{/, 'the first run otherwise, not awaited')
  assert.equal(main.split('void initShellSignIn(').length, 2, 'the sign-in return is wired once')
  assert.doesNotMatch(mainBody, /await runOnboarding/, 'the boot waits on nothing the overlay does')
})

test('F-14: Home paints under Settings and under the overlay its Help and tips opens, where the help button used to', () => {
  const css = readFileSync(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')
  const z = (selector: string) => {
    const rule = new RegExp(`\\.page-scan ${selector.replace(/\./g, '\\.')} \\{[^}]*?z-index: (\\d+)`).exec(css)
    assert.ok(rule, `app.css has a z-index for ${selector} on the scan page`)
    return Number(rule[1])
  }
  assert.ok(z('#start-screen.fp-page') < z('#onboarding-overlay'), 'the overlay opens over Home')
  assert.ok(z('#start-screen.fp-page') < z('.fp-page'), 'the redesign\'s other pages open over Home')
  const home = topLevelFunction('mountHomePage')
  assert.match(home, /settings: \(\) => \{ openHomeSettings\(\) \}/, 'Settings is a page (0005)')
  // Help and tips closes Settings first, so the overlay opens over Home (src/ui/fp/settings-screen.ts).
  assert.match(topLevelFunction('openHomeSettings'), /help: \(\) => \{ void runOnboarding\(\)/)
})

// ── F-16: the web runtimes, tried in order ───────────────────────────────────────────────────────

const FALLBACK = between(main, '    const order = webRuntimeOrder(forcedMode, immersiveArAdvertised)', '    provider = webRuntime') + '    provider = webRuntime'
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...names: string[]) => (...values: unknown[]) => Promise<Record<string, unknown>>

interface Boot {
  xr8Available: boolean
  eighthWall: () => Promise<unknown>
  webxr: () => Promise<unknown>
  desktopApp?: boolean
  xr8Load?: string
  /** The runtime the build forces (VITE_AR_RUNTIME), which the block hands to showArHelp. */
  buildRuntime?: string | null
  /** The browser says it has an immersive AR session (webRuntimeOrder). */
  immersive?: boolean
  forced?: string | null
  /** Scan a room was tapped before the boot gave up. */
  tapped?: boolean
  /** The page is a computer's browser (isComputerBrowser). */
  computer?: boolean
}

/** Stands in for FallbackARProvider: what it was built from. */
class StandInFallback {
  readonly first: unknown
  readonly next: () => Promise<unknown>
  constructor(first: unknown, next: () => Promise<unknown>) {
    this.first = first
    this.next = next
  }
}

async function runFallback(b: Boot) {
  const help: string[] = []
  const statuses: string[] = []
  let phoneAdvice = 0
  // The block returns from main() on a double failure, so it is run as the body of a function of its own.
  const block = stripTypeScriptTypes(`const block = async () => {\n${FALLBACK}\n}`)
  let preloads = 0
  const asked: unknown[] = []
  const said: string[] = []
  const next = async () => ({ kind: 'the runtime that takes over' })
  const run = new AsyncFunction(
    'xr8Available', 'createEighthWallProvider', 'createWebXRProvider', 'overlay', 'nativeChoice', 'forcedMode', 'xr8Load',
    'desktopApp', 'showArHelp', 'console', 'buildRuntime', 'immersiveArAdvertised', 'webRuntimeOrder', 'engineExpected',
    'isDesktopShell', 'FallbackARProvider', 'eighthWallLoaded', 'createEighthWallRuntime', 'preloadSlamChunk',
    'showCantStart', 'startTried', 'isComputerBrowser', 'showPhoneAdvice', 'document',
    `let use8thWall = false
     let arRuntimeError = null
     let arRuntimeProblem = 'no-live'
     let startPressed = ${String(b.tapped ?? false)}
     let provider = null
     ${block}
     await block()
     return { use8thWall, arRuntimeError, arRuntimeProblem, startPressed, provider }`,
  )
  const eighthWallLoaded = () => b.xr8Available
  const out = await run(
    b.xr8Available, b.eighthWall, (options: unknown) => { asked.push(options); return b.webxr() },
    { setStatus: (text: string) => { statuses.push(text) } },
    { note: null }, b.forced ?? null, b.xr8Load ?? (b.xr8Available ? 'ready' : 'absent'),
    b.desktopApp ?? false, (reason: string) => { help.push(reason) },
    { warn() {}, error() {} },
    b.buildRuntime ?? null,
    b.immersive ?? false, webRuntimeOrder, engineExpected,
    () => b.desktopApp ?? false, StandInFallback, eighthWallLoaded, next, () => { preloads++ },
    (problem: string) => { said.push(problem) },
    { native: null, browser: false },
    () => b.computer ?? false, () => { phoneAdvice++ }, {},
  )
  return { ...out, help, statuses, asked, preloads, next, eighthWallLoaded, said, phoneAdvice }
}

const fails = () => Promise.reject(new Error('no'))

test('F-16: 8th Wall fails, then WebXR fails: the reason reaches the start screen and arRuntimeError', async () => {
  const r = await runFallback({ xr8Available: true, eighthWall: fails, webxr: fails })
  assert.equal(r.arRuntimeError, 'AR not available on this device')
  assert.deepEqual(r.help, ['AR not available on this device'], 'showArHelp(reason): #ar-help and the Start button')
  assert.equal(r.provider, null, 'the boot returned before a provider was set')
  assert.equal(r.use8thWall, false)
  assert.deepEqual(r.said, [], 'nobody has tapped yet, so no page opens')
  assert.equal(r.arRuntimeProblem, 'no-live', 'and a tap would be told this phone can\'t scan as you walk')
})

test('0016: a tap that waited for the boot is answered by the page that says why and the next tap is heard', async () => {
  const r = await runFallback({ xr8Available: true, eighthWall: fails, webxr: fails, tapped: true })
  assert.deepEqual(r.said, ['no-live'])
  assert.equal(r.startPressed, false)
})

test('F-16: 8th Wall fails and WebXR works: the session runs on WebXR, and says so', async () => {
  const webxr = { kind: 'webxr' }
  const r = await runFallback({ xr8Available: true, eighthWall: fails, webxr: async () => webxr })
  assert.equal(r.provider, webxr)
  assert.equal(r.arRuntimeError, null)
  assert.equal(r.use8thWall, false)
  assert.deepEqual(r.statuses, ['✓ WebXR ready'])
})

test('F-16: 8th Wall works: WebXR is not asked', async () => {
  const eighthWall = { kind: '8thwall' }
  let asked = false
  const r = await runFallback({ xr8Available: true, eighthWall: async () => eighthWall, webxr: async () => { asked = true; return {} } })
  assert.equal(r.provider, eighthWall)
  assert.equal(r.use8thWall, true)
  assert.equal(asked, false)
})

test('an immersive AR browser starts on WebXR, with 8th Wall behind it and asked for nothing yet', async () => {
  const webxr = { kind: 'webxr' }
  let eighthWallMade = false
  const r = await runFallback({ xr8Available: true, immersive: true, eighthWall: async () => { eighthWallMade = true; return {} }, webxr: async () => webxr })
  const provider = r.provider as unknown as StandInFallback
  assert.ok(provider instanceof StandInFallback)
  assert.equal(provider.first, webxr)
  assert.equal(provider.next, r.next, 'what takes over is the 8th Wall runtime')
  assert.deepEqual(r.asked, [{ requireCameraImage: r.eighthWallLoaded }], 'a phone with no camera picture may be given up for 8th Wall')
  assert.equal(eighthWallMade, false)
  assert.equal(r.use8thWall, false)
  assert.deepEqual(r.statuses, ['✓ WebXR ready'])
})

test('an immersive AR browser in the desktop app has no engine behind WebXR, so nothing takes over', async () => {
  const webxr = { kind: 'webxr' }
  const r = await runFallback({ xr8Available: false, immersive: true, desktopApp: true, eighthWall: fails, webxr: async () => webxr })
  assert.equal(r.provider, webxr)
  assert.deepEqual(r.asked, [{}])
})

test('?ar=webxr is WebXR alone, and ?ar=8thwall starts on 8th Wall even where WebXR is supported', async () => {
  const webxr = { kind: 'webxr' }
  const forced = await runFallback({ xr8Available: false, immersive: true, forced: 'webxr', eighthWall: fails, webxr: async () => webxr })
  assert.equal(forced.provider, webxr)
  assert.deepEqual(forced.asked, [{}])
  const eighthWall = { kind: '8thwall' }
  const other = await runFallback({ xr8Available: true, immersive: true, forced: '8thwall', eighthWall: async () => eighthWall, webxr: fails })
  assert.equal(other.provider, eighthWall)
  assert.equal(other.preloads, 1, 'the SLAM chunk is asked for ahead of the start')
})

test('WebXR that cannot be made on an immersive AR browser gives way to 8th Wall', async () => {
  const eighthWall = { kind: '8thwall' }
  const r = await runFallback({ xr8Available: true, immersive: true, eighthWall: async () => eighthWall, webxr: fails })
  assert.equal(r.provider, eighthWall)
  assert.equal(r.use8thWall, true)
})

test('F-16: no engine and no WebXR: the ladder\'s reason, as before', async () => {
  const r = await runFallback({ xr8Available: false, xr8Load: 'timeout', eighthWall: fails, webxr: fails })
  assert.equal(r.arRuntimeError, 'The AR engine did not load in time\n• Reload the page to try again')
  // An engine that did not load says nothing of the phone: Scan a room stays and a tap on it offers Try again (0016).
  assert.deepEqual(r.help, [])
  assert.equal(r.arRuntimeProblem, 'didnt-start')
  assert.equal(r.phoneAdvice, 0, 'a phone is not told to open this on a phone')
  for (const xr8Load of ['timeout', 'failed']) {
    const computer = await runFallback({ xr8Available: false, xr8Load, eighthWall: fails, webxr: fails, computer: true })
    assert.deepEqual(computer.help, [], `${xr8Load}: Scan a room stays on a computer too`)
    assert.equal(computer.phoneAdvice, 1, `${xr8Load}: a computer is still told to scan on a phone`)
  }
})

test('FN-019: the desktop app keeps its own start-screen line when the runtime checks fail', async () => {
  const r = await runFallback({ xr8Available: false, eighthWall: fails, webxr: fails, desktopApp: true })
  assert.deepEqual(r.help, [], 'the desktop line from the top of main() stays')
  assert.equal(r.arRuntimeError, 'AR not available on this device', 'and the Place picker gate is still armed')
})

// ── The start screen's help line, per app ────────────────────────────────────────────────────────

function showArHelp(reason: string, shell: string | null, userAgent = 'Mozilla/5.0', buildRuntime: string | null = null, origin = 'https://scanner.invalid') {
  const help = { textContent: '', innerHTML: '', hidden: true }
  const labels: Array<string | undefined> = []
  new Function(
    'reason', 'buildRuntime', 'setStartButtonState', 'navigator', 'location', 'document', 'appShell', 'isPicoHeadset',
    stripTypeScriptTypes(`${topLevelFunction('phoneCaptureHint')}\n${topLevelFunction('showArHelp')}\nshowArHelp(reason, buildRuntime)`),
  )(
    reason,
    buildRuntime,
    (_state: string, label?: string) => { labels.push(label) },
    { userAgent },
    new URL(origin),
    { getElementById: (id: string) => (id === 'ar-help' ? help : null) },
    () => shell,
    isPicoHeadset,
  )
  return { labels, text: help.textContent || help.innerHTML, shown: !help.hidden }
}

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36'

test('PICO recovery recognises the headset without asking it to install ARCore', () => {
  for (const ua of ['Pico-emulator OS6.3.0', 'PICO 4 Ultra', 'PicoBrowser/3']) {
    assert.match(showArHelp('WebXR is not available here', 'android', ua, 'webxr').text, /Other ways to scan/)
  }
  assert.equal(isPicoHeadset(ANDROID), false)
  assert.equal(isPicoHeadset(IPHONE), false)
})

test('the PICO browser opens a new session on a bare HTTPS server origin, only from Android', () => {
  for (const shell of [null, 'ios', 'desktop'] as const) assert.equal(picoBrowserUrl(shell, 'https://scan.example'), null)
  for (const base of ['', 'https://localhost', 'http://scan.example', 'https://user:password@scan.example',
    'https://scan.example/path', 'https://scan.example?token=private', 'https://scan.example#secret']) {
    assert.equal(picoBrowserUrl('android', base), null)
  }
  assert.equal(picoBrowserUrl('android', 'https://scan.example:444/'), 'https://scan.example:444/webxr.html?xrscene=on')
})

test('FN-009: a phone app is told about its own AR, not about a browser to switch to', () => {
  const ios = showArHelp('AR not available on this device', 'ios', IPHONE)
  assert.equal(ios.text, 'Live capture needs an iPhone or iPad that supports ARKit.')
  assert.doesNotMatch(ios.text, /Safari|HelloXR/)
  const android = showArHelp('AR not available on this device', 'android', ANDROID)
  assert.equal(android.text, 'Live capture needs Google Play Services for AR on this phone.')
  assert.doesNotMatch(android.text, /Chrome/)
})

test("the Android app's WebXR-only build sends the reader to the browser, not to Google Play Services for AR", () => {
  // As the XREAL Aura showed on 2026-11-24: that build never starts ARCore, and the puck's WebView has no WebXR.
  const webxr = showArHelp('WebXR is not available here', 'android', ANDROID, 'webxr')
  assert.deepEqual(webxr.labels, ['WebXR is not available here'], 'the headline stays the Start button label')
  assert.equal(webxr.text, "To capture, open your Scan server's /webxr.html page in the browser.")
  assert.doesNotMatch(webxr.text, /Play Services|ARCore/)
  assert.ok(webxr.shown)
  // The ARCore build, and the 8th Wall build, keep their line.
  assert.equal(showArHelp('AR not available on this device', 'android', ANDROID, null).text, 'Live capture needs Google Play Services for AR on this phone.')
  assert.equal(showArHelp('AR not available on this device', 'android', ANDROID, '8thwall').text, 'Live capture needs Google Play Services for AR on this phone.')
  // The call site passes the build's runtime.
  assert.ok(main.includes('if (!desktopApp && !noLoad) showArHelp(reason, buildRuntime)'), 'main() hands showArHelp the build runtime')
})

// ── A computer whose browser could not scan as you walk ──────────────────────────────────────────

/** showPhoneAdvice() of main.ts on a page whose #ar-help starts as `help`. */
function showPhoneAdvice(help = { textContent: '', hidden: true }, origin = 'https://scanner.invalid') {
  new Function('document', 'location', `${stripTypeScriptTypes(topLevelFunction('phoneCaptureHint') + '\n' + topLevelFunction('showPhoneAdvice'))}\nshowPhoneAdvice()`)(
    { getElementById: (id: string) => (id === 'ar-help' ? help : null) },
    new URL(origin),
  )
  return help
}

const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36'
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

test('a computer is a desktop browser with no app around it; a phone, a tablet and a headset are not', () => {
  const page = (userAgent: string, maxTouchPoints = 0) => ({ defaultView: { navigator: { userAgent, maxTouchPoints } } }) as unknown as Document
  assert.equal(isComputerBrowser(page(LINUX_CHROME)), true)
  assert.equal(isComputerBrowser(page(MAC_SAFARI)), true)
  assert.equal(isComputerBrowser(page('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0')), true)
  assert.equal(isComputerBrowser(page(MAC_SAFARI, 5)), false, 'an iPad that reports a Mac')
  assert.equal(isComputerBrowser(page(IPHONE)), false)
  assert.equal(isComputerBrowser(page(ANDROID)), false)
  assert.equal(isComputerBrowser(page('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 OculusBrowser/40.0 Chrome/138.0 VR Safari/537.36')), false, 'a headset')
})

test('Home and AR help never send a phone to the desktop loopback address', () => {
  for (const origin of ['http://localhost:5173', 'https://scan.localhost', 'https://127.0.0.3', 'https://[::1]', 'https://0.0.0.0', 'http://192.168.1.5']) {
    const hint = showPhoneAdvice(undefined, origin)
    assert.equal(hint.hidden, false)
    assert.equal(hint.textContent, 'On your phone, open the HTTPS address of your Scan server.')
    assert.equal(showArHelp('No tracking', null, LINUX_CHROME, null, origin).text, hint.textContent)
  }
  const origin = 'https://scan.example:8443'
  assert.ok(showPhoneAdvice(undefined, origin).textContent.endsWith(origin))
  assert.ok(showArHelp('No tracking', null, LINUX_CHROME, null, origin).text.endsWith(origin))
})

test('on a computer, Home says to open Scan on a phone as the page loads and Scan a room stays', () => {
  assert.deepEqual(showPhoneAdvice(), { textContent: 'To capture live, open this on a phone: https://scanner.invalid', hidden: false })
  assert.deepEqual(showPhoneAdvice({ textContent: 'Reload the page to try again', hidden: false }), { textContent: 'Reload the page to try again', hidden: false }, 'a line already there stays')
  assert.doesNotMatch(topLevelFunction('showPhoneAdvice'), /setStartButtonState|setCaptureDevice/, 'the device is not marked: a slow start can work next time')
  // Once a browser engine is chosen. "Live scanning isn't available here" goes back to Home by loading the page again,
  // so a line written only when that page opened would be gone by then.
  assert.match(mainBody, /    provider = webRuntime\n(?:    \/\/[^\n]*\n)+    if \(!immersiveArAdvertised && isComputerBrowser\(document\)\) showPhoneAdvice\(\)\n  \}/, 'not where the browser offers an immersive-ar session: a tablet on its desktop site can walk')
  // An engine that did not load gives a computer no walk on a reload either.
  assert.match(mainBody, /if \(!desktopApp && !noLoad\) showArHelp\(reason, buildRuntime\)\n(?:      \/\/[^\n]*\n)*      if \(noLoad && isComputerBrowser\(document\)\) showPhoneAdvice\(\)\n/)
  assert.doesNotMatch(topLevelFunction('applyPreflightVerdict'), /showPhoneAdvice/, 'the first-frame watchdog still leaves the start screen alone')
  for (const origin of ['https://scanner.invalid', 'http://localhost:5173']) {
    const shown = showPhoneAdvice(undefined, origin).textContent
    assert.ok(SHOW_AR_HELP_LINES.some(({ line }) => line === shown), 'the line is the one the start screen budget counts')
  }
  // Home keeps the line among its extras, in its own colours: the start screen's light text was white on Home's white.
  assert.match(read('public/styles/app.css'), /\.page-scan \.fp-home-extras > \.scan-ar-help \{[^}]*color: var\(--muted-foreground\)/)
})

test('FN-009: a browser is still told by its user agent', () => {
  assert.match(showArHelp('AR not available on this device', null, IPHONE).text, /use the main scanner, or install <a href="https:\/\/apps\.apple\.com/)
  assert.equal(showArHelp('AR not available on this device', null, ANDROID).text, 'Live capture needs Chrome with Play Services for AR.')
})

test('FN-009: the app lines fit the start screen\'s budget for this line', () => {
  for (const line of ['Live capture needs an iPhone or iPad that supports ARKit.', 'Live capture needs Google Play Services for AR on this phone.', "To capture, open your Scan server's /webxr.html page in the browser."]) {
    assert.ok(line.split(/\s+/).length <= showArHelpWordsMax(), line)
  }
})

test('FN-019: the desktop app says live capture needs a phone, on the Start button and in #ar-help', () => {
  const reason = /const DESKTOP_NO_LIVE_CAPTURE = '([^']+)'/.exec(main)?.[1]
  assert.equal(reason, 'Live capture needs a phone')
  const screen = showArHelp(reason!, 'desktop')
  assert.deepEqual(screen.labels, ['Live capture needs a phone'])
  assert.equal(screen.text, 'The desktop app cannot capture. Scan on a phone.')
  assert.ok(screen.shown)
  const said = at('if (desktopApp) showArHelp(DESKTOP_NO_LIVE_CAPTURE)')
  assert.ok(said < insecureReturn(), 'before anything can return')
  assert.match(mainBody, /if \(!desktopApp\) setStartButtonState\('ready'\)/, 'and the Start button is not made ready again')
})

test('FN-009: appShell reads what each shell injects', () => {
  const g = globalThis as unknown as Record<string, unknown>
  try {
    assert.equal(appShell(), null, 'a browser')
    g['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => 'ios' }
    assert.equal(appShell(), 'ios')
    g['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => 'android' }
    assert.equal(appShell(), 'android')
    delete g['Capacitor']
    g['__TAURI_INTERNALS__'] = {}
    assert.equal(appShell(), 'desktop')
  } finally {
    delete g['Capacitor']
    delete g['__TAURI_INTERNALS__']
  }
})

// ── F-17: the read-only notice ───────────────────────────────────────────────────────────────────

test('F-17: a read-only tab says why on the start screen, from the start and on each refused tap', () => {
  const shown = at('if (readOnlyScanner) showStartScreenNotice(READ_ONLY_NOTICE)')
  assert.ok(shown < at('homeWays.upload = (kind, room) =>'), 'before the ways to scan are wired')
  assert.match(mainBody, /const showReadOnlyNotice = \(\) => \{\n\s+overlay\.setStatus\(READ_ONLY_NOTICE, 'sticky'\)\n\s+showStartScreenNotice\(READ_ONLY_NOTICE\)\n\s+\}/)
  assert.equal(main.split("const READ_ONLY_NOTICE = 'Scanner is open in another tab.").length, 2, 'one notice')
})

test('F-17: the start-screen line is written only while the start screen stands', () => {
  const run = (startScreen: boolean) => {
    const line = { textContent: '' }
    new Function('document', 'text', `${stripTypeScriptTypes(topLevelFunction('showStartScreenNotice'))}\nshowStartScreenNotice(text)`)(
      { getElementById: (id: string) => (id === 'start-screen' ? (startScreen ? {} : null) : id === 'upload-video-progress' ? line : null) },
      'Scanner is open in another tab.',
    )
    return line.textContent
  }
  assert.equal(run(true), 'Scanner is open in another tab.')
  assert.equal(run(false), '', 'once AR runs the status line is the place')
})

// ── F-06: the test hooks ─────────────────────────────────────────────────────────────────────────

test('F-06: the hooks are installed in a dev build or under ?mock=, and nowhere else', () => {
  const allowed = new Function('dev', 'search', `${stripTypeScriptTypes(topLevelFunction('testHooksAllowed'))}\nreturn testHooksAllowed(dev, search)`) as
    (dev: boolean, search: URLSearchParams) => boolean
  assert.equal(allowed(false, new URLSearchParams('')), false, 'a production page')
  assert.equal(allowed(false, new URLSearchParams('?project=p')), false)
  assert.equal(allowed(false, new URLSearchParams('?mock=xr8')), true, 'a mock spec')
  assert.equal(allowed(true, new URLSearchParams('')), true, 'the dev server tests/ar-scan.spec.ts drives')
  assert.match(mainBody, /if \(testHooksAllowed\(import\.meta\.env\.DEV, searchParams\) && typeof \(window as any\)\.__playwright_hooks === 'undefined'\) \{/)
})

// ── The smaller items ────────────────────────────────────────────────────────────────────────────

test('FN-012: a capture result gets the dialog\'s own title back after a server action renamed it', () => {
  const title = /const INFER_DIALOG_TITLE = '([^']+)'/.exec(main)?.[1]
  // The dialog is the camera's since wave 29 (src/ui/fp/camera.ts builds it).
  const camera = readFileSync(new URL('../../../src/ui/fp/camera.ts', import.meta.url), 'utf8')
  assert.ok(title && camera.includes(`{ id: 'infer-dialog-title' }, ['${title}']`), 'the markup\'s own title')
  const dialog = topLevelFunction('showInferDialog')
  assert.match(dialog, /if \(title\) title\.textContent = INFER_DIALOG_TITLE/)
  assert.ok(dialog.indexOf('INFER_DIALOG_TITLE') > dialog.indexOf('if (dets.length === 0) return'), 'only when there is a result to title')
})

test('FN-015: the starting Place is read where it is written: this tab\'s choice first, then the phone\'s last one', () => {
  // Home opens on the place last shown (docs/factory/29-footprint-redesign/0004), so a choice is kept for the next launch.
  assert.match(topLevelFunction('resolveInitialProject'), /const chosen = await startOn\(storedPlaceSelection\(\)\)/)
  assert.match(topLevelFunction('storedPlaceSelection'), /return sessionStorage\.getItem\(PLACE_SELECTION_SESSION_KEY\) \?\? localStorage\.getItem\(PLACE_SELECTION_SESSION_KEY\)/)
  const remember = topLevelFunction('rememberPlaceSelection')
  assert.match(remember, /sessionStorage\.setItem\(PLACE_SELECTION_SESSION_KEY, value\)\n\s+localStorage\.setItem\(PLACE_SELECTION_SESSION_KEY, value\)/)
})

test('the first walk keeps the Place that was picked or opened, and takes a room from its own scan link alone (#964)', () => {
  const source = stripTypeScriptTypes(between(mainBody, 'const chooseFirstDestination = ', '\n  /**'))
  const flat = { projectId: 'flat-1', areas: [{ areaId: 'all', name: 'Test flat', kind: 'site' }, { areaId: 'k-1', name: 'Kitchen', kind: 'room' }] }
  // The first run's Start calls it in the tap and again once the places are read.
  const start = (query: string, place: typeof flat | null) => new Function('searchParams', 'sessionStorage', 'PLACE_SELECTION_SESSION_KEY', 'place', `
    let selectedProject = place, selectedAreaId = null, walkRoomName = null
    ${source}
    chooseFirstDestination()
    chooseFirstDestination()
    return [selectedProject?.projectId ?? null, selectedAreaId, walkRoomName]`)(
    new URLSearchParams(query), { setItem: () => assert.fail('the kept choice is not written over') }, 'place', place)
  assert.deepEqual(start('', flat), ['flat-1', null, null])
  assert.deepEqual(start('project=flat-1&room=k-1', flat), ['flat-1', 'k-1', 'Kitchen'])
  assert.deepEqual(start('project=flat-1&room=all', flat), ['flat-1', null, null], 'the whole site is no room')
  assert.deepEqual(start('project=gone&room=k-1', flat), ['flat-1', null, null], 'a link to a place that is gone')
  assert.deepEqual(start('', null), [null, null, null], 'no place: the first save makes Home')
})

test('F-44, FN-014: the places are read through fetchPlaceList, and main.ts has no reader of its own', () => {
  assert.doesNotMatch(main, /function fetchProjects\(/)
  assert.doesNotMatch(main, /fetch\(apiUrl\('\/projects'\)\)/, 'no bare GET /projects')
  // Home and the switcher read the list through src/project/place-list.ts, whose one reader is fetchPlaceList.
  const list = readFileSync(new URL('../../../src/project/place-list.ts', import.meta.url), 'utf8')
  assert.match(list, /list: \(\) => ReturnType<typeof fetchPlaceList> = fetchPlaceList,/)
  assert.doesNotMatch(list, /fetch\(/, 'and no fetch of its own')
})

test('FN-022: the live feed is wired before the calibration; the camera-frame default and the probe log stay after it', () => {
  const calibrate = at('await calibrateScan()')
  assert.ok(at('if (WEBRTC_LIVE_ENABLED) {') < calibrate, 'the broadcaster')
  assert.ok(at('cameraFrames.autoStart()') > calibrate, 'the default stream starts once the calibration is settled')
  assert.ok(at('installProbeLog({') > calibrate, 'a probe tap is never a point the frame was built from')
})

test('FN-028, FN-108: a person clip is recorded and uploaded in a take, with this page\'s member id', () => {
  const mint = new Function('newTakeId', 'newClientId', 'console', `${stripTypeScriptTypes(topLevelFunction('mintClipTake'))}\nreturn mintClipTake`)(
    newTakeId, newClientId, { warn() {} },
  ) as (clientId: string | null) => { takeId: string, clientId: string } | null
  const first = mint(null)!
  assert.ok(isTakeId(first.takeId) && isClientId(first.clientId), 'ids the server accepts (server/main.ts validates both)')
  const second = mint(first.clientId)!
  assert.equal(second.clientId, first.clientId, 'one member id per page')
  assert.notEqual(second.takeId, first.takeId, 'a new take per recording')
  const noCrypto = new Function('newTakeId', 'newClientId', 'console', `${stripTypeScriptTypes(topLevelFunction('mintClipTake'))}\nreturn mintClipTake`)(
    () => { throw new TypeError('crypto.randomUUID is not a function') }, newClientId, { warn() {} },
  ) as (clientId: string | null) => unknown
  assert.equal(noCrypto(null), null, 'a browser that cannot mint ids sends the clip without a take, as before')
  // The engine names the phone's AR in the recorder's refusal (tests/unit/node/person_clip_camera.test.ts).
  assert.match(mainBody, /new ClipRecorder\(provider, \{ takeId: take\?\.takeId \?\? null, clientId: take\?\.clientId \?\? null, engine: clipEngine \}\)/)
  assert.match(mainBody, /takeId: take\?\.takeId \?\? null,\n\s+clientId: take\?\.clientId \?\? null,\n\s+onProgress:/, 'the upload names the same take')
})

test('FN-017: the dead CSS rule and the never-visible placeholders are gone, and Gimbal is a Developer tool', () => {
  assert.doesNotMatch(html, /#geo-accuracy\s*\{/)
  // The location chip went with the camera's compass (docs/factory/29-footprint-redesign/0007: the feature map's Cut).
  assert.doesNotMatch(html, /id="geo-address"|id="geo-coords"/)
  // The never-shown link went with the rail (0008); Settings > Developer tools opens Gimbal Control (0005).
  assert.doesNotMatch(html, /id="gimbal-link"/)
  assert.match(read('src/ui/fp/settings.ts'), /tool\(ABOUT_COPY\.gimbalLink, 'gimbal'\)/)
})
