/**
 * A computer's browser that has said "Live scanning isn't available here" is held to it for the rest of the visit
 * (src/main.ts, NO_LIVE_HERE_SESSION_KEY). That page goes back to Home by loading the page again, so the mark lives in
 * sessionStorage. The next load reads it as the page loads and again after the device probe: Home then pins Use a
 * tripod and sets Whole home and Object apart, as on a phone whose walk failed. A phone or headset is never marked: a slow start there can work on a
 * second try (#719).
 *
 * main() touches the DOM when it loads, so node cannot import main.ts. As in wp-14-scanner-ui-boot.test.ts, the pieces
 * that decide something run here from main.ts's own text. Where they sit in the boot is read from the source.
 * footprint_home.test.ts draws the Home this leads to.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/desktop_no_live_here.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { deviceFromProbe, resolveCapture, withoutLiveCapture } from '../../../src/capture/capture-intent.ts'
import { NO_LIVE_HERE_SESSION_KEY } from '../../../src/shared/storage-keys.ts'
import { isComputerBrowser } from '../../../src/ui/platform-advice.ts'

const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
const mainBody = main.slice(main.indexOf('async function main() {'), main.indexOf('\n// ─── Helpers'))

/** A top-level function of main.ts, from its `function` line to the closing brace at column 0. */
function topLevelFunction(name: string): string {
  const from = main.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `main.ts declares ${name}`)
  return main.slice(from + 1, main.indexOf('\n}\n', from) + 3)
}

/** noLiveHereSaid() and rememberNoLiveHere() as main.ts has them, over `storage`. */
function mark(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const source = stripTypeScriptTypes(`${topLevelFunction('noLiveHereSaid')}\n${topLevelFunction('rememberNoLiveHere')}`)
  return new Function('sessionStorage', 'NO_LIVE_HERE_SESSION_KEY', `${source}\nreturn { said: noLiveHereSaid, remember: rememberNoLiveHere }`)(
    storage, NO_LIVE_HERE_SESSION_KEY,
  ) as { said(): boolean, remember(said: boolean): void }
}

function tab() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
    removeItem: (key: string) => { items.delete(key) },
  }
}

const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36'
const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.15 Mobile Safari/537.36'
const QUEST = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0 Chrome/147.0.7727.15 VR Safari/537.36'

test('the mark is kept for the tab and read back after a reload; a tab that cannot keep it offers Scan a room', () => {
  assert.equal(NO_LIVE_HERE_SESSION_KEY, 'companion-scan-no-live-here')
  const storage = tab()
  const before = mark(storage)
  assert.equal(before.said(), false, 'a new tab tries a walk')
  before.remember(true)
  assert.deepEqual([...storage.items], [['companion-scan-no-live-here', '1']])
  // The page loaded again reads the same tab's storage.
  const reloaded = mark(storage)
  assert.equal(reloaded.said(), true)
  reloaded.remember(false)
  assert.equal(reloaded.said(), false)
  assert.equal(storage.items.size, 0)

  const refusing = mark({
    getItem: () => { throw new DOMException('denied', 'SecurityError') },
    setItem: () => { throw new DOMException('full', 'QuotaExceededError') },
    removeItem: () => { throw new DOMException('denied', 'SecurityError') },
  })
  assert.doesNotThrow(() => refusing.remember(true))
  assert.doesNotThrow(() => refusing.remember(false))
  assert.equal(refusing.said(), false)
  // Per tab, never for the device: the next visit tries a walk again.
  assert.doesNotMatch(main, /localStorage\.\w+\(NO_LIVE_HERE_SESSION_KEY/)
})

test('"Live scanning isn\'t available here" on a computer\'s browser that offers no immersive-ar session is all that marks the tab', () => {
  const cantStart = topLevelFunction('showCantStart')
  assert.match(cantStart, /\n  if \(problem === 'no-live' && computerBrowser\) rememberNoLiveHere\(true\)\n/)
  assert.ok(cantStart.indexOf('rememberNoLiveHere(true)') < cantStart.indexOf('setTimeout('), 'as the page is asked for, before Home can be loaded again')
  assert.equal(main.split('rememberNoLiveHere(true)').length, 2, 'nothing else marks it')

  // Set as section 3 learns whether the browser offers an immersive-ar session, before any walk can end on that page.
  const rule = /\n  const immersiveArAdvertised = [^\n]+\n(?:  \/\/[^\n]*\n)*  computerBrowser = (!immersiveArAdvertised && isComputerBrowser\(document\))\n/.exec(mainBody)?.[1]
  assert.ok(rule, 'main() sets computerBrowser right after it asks')
  assert.ok(mainBody.indexOf('computerBrowser = ') < mainBody.indexOf('await startArPressed'))
  const computer = new Function('immersiveArAdvertised', 'isComputerBrowser', 'document', `return ${rule}`) as (advertised: boolean, check: typeof isComputerBrowser, doc: Document) => boolean
  const page = (userAgent: string, maxTouchPoints = 0) => ({ defaultView: { navigator: { userAgent, maxTouchPoints } } }) as unknown as Document
  assert.equal(computer(false, isComputerBrowser, page(LINUX_CHROME)), true, 'a computer')
  assert.equal(computer(true, isComputerBrowser, page(LINUX_CHROME)), false, 'a tablet on its desktop site, which can walk')
  assert.equal(computer(false, isComputerBrowser, page(ANDROID_PHONE, 5)), false, 'a phone: a slow start can work next time')
  assert.equal(computer(false, isComputerBrowser, page(QUEST)), false, 'a headset')
})

test('the next load holds Home to it after the probe, as a phone whose walk failed. A walk the address asked for goes on', () => {
  const probe = mainBody.indexOf('setCaptureDevice(deviceFromProbe(probeEnv))')
  const held = mainBody.indexOf("if (computerBrowser && !startPressed && noLiveHereSaid()) setStartButtonState('unavailable')")
  assert.ok(probe > 0 && held > probe, 'after the probe, which would otherwise offer the walk again')
  assert.ok(held < mainBody.indexOf("setAttribute('data-probe', 'settled')"), 'before the start screen reads as settled')
  assert.match(topLevelFunction('setStartButtonState'), /if \(state === 'unavailable'\) setCaptureDevice\(withoutLiveCapture\(captureDevice\)\)/)

  // What Home is drawn from (liveHere in main.ts): the probe of a computer's Chromium offers the walk, the mark takes it away.
  const live = (device: ReturnType<typeof deviceFromProbe>) => {
    const rec = resolveCapture('room', device)
    return [rec.best, ...rec.alternatives].some((plan) => plan.control === 'start-ar-btn')
  }
  const probed = deviceFromProbe({ secureContext: true, xr8Loaded: true, webxrApi: true, immersiveArAdvertised: false })
  assert.equal(live(probed), true)
  assert.equal(live(withoutLiveCapture(probed)), false)
})

test('a marked tab is held from the first moment Scan a room could be tapped, not only once the probe has run', () => {
  // Section 0 enables Scan a room seconds before section 3b probes. A tap in between would end on the same page again.
  const rule = /\n  const heldAtBoot = ([^\n]+)\n  if \(heldAtBoot\) setStartButtonState\('unavailable'\)\n/.exec(mainBody)?.[1]
  assert.ok(rule, 'section 0 holds a marked tab')
  // In the same task as the button is made ready, so no tap lands between the two.
  const ready = mainBody.indexOf("if (!desktopApp) setStartButtonState('ready')")
  const between = mainBody.slice(ready, mainBody.indexOf('const heldAtBoot = '))
  assert.ok(ready > 0 && between.length > 0, 'right after Scan a room is made ready')
  assert.doesNotMatch(between, /\bawait\b|\.then\(/)
  assert.ok(mainBody.indexOf('const heldAtBoot = ') < mainBody.indexOf('// ── 1. Store'), 'before the boot has anything to wait for')
  const held = new Function('desktopApp', 'openFirst', 'isComputerBrowser', 'document', 'noLiveHereSaid', `return ${rule}`) as
    (desktopApp: boolean, openFirst: { open: string } | null, check: typeof isComputerBrowser, doc: Document, said: () => boolean) => boolean
  const page = (userAgent: string, maxTouchPoints = 0) => ({ defaultView: { navigator: { userAgent, maxTouchPoints } } }) as unknown as Document
  assert.equal(held(false, null, isComputerBrowser, page(LINUX_CHROME), () => true), true, 'a computer whose tab is marked')
  assert.equal(held(false, null, isComputerBrowser, page(LINUX_CHROME), () => false), false, 'a computer whose tab is not')
  assert.equal(held(false, { open: 'walk' }, isComputerBrowser, page(LINUX_CHROME), () => true), false, 'Try again still walks')
  assert.equal(held(false, { open: 'tripod' }, isComputerBrowser, page(LINUX_CHROME), () => true), true, 'Tripod asked for')
  assert.equal(held(false, null, isComputerBrowser, page(ANDROID_PHONE, 5), () => true), false, 'a phone')
  assert.equal(held(true, null, isComputerBrowser, page(LINUX_CHROME), () => true), false, 'the desktop app keeps its own state')

  // The probe has the last word: a browser that offers an immersive-ar session after all gets Scan a room back.
  const probed = mainBody.indexOf("if (computerBrowser && !startPressed && noLiveHereSaid()) setStartButtonState('unavailable')")
  assert.match(mainBody.slice(probed), /^[^\n]+\n(?:    \/\/[^\n]*\n)*    else if \(heldAtBoot\) setStartButtonState\('ready'\)\n/)
})

test('a walk that tracks after all forgets the mark', () => {
  const verdict = topLevelFunction('applyPreflightVerdict')
  const ready = verdict.slice(verdict.indexOf("if (verdict.outcome === 'ready') {"))
  assert.match(ready.slice(0, ready.indexOf('return')), /page\?\.close\(\)\n(?:    \/\/[^\n]*\n)*    rememberNoLiveHere\(false\)\n/)
})
