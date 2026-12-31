/** Foreground-only position collection. No device, network, permission dialogs or real GPS. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test, { type TestContext } from 'node:test'
import { GeoTracker, type Position } from '../../../src/geo/geo-tracker.ts'
import type { GeocodeConsent } from '../../../src/geo/geocode-consent.ts'
import { nativePositions } from '../../../src/geo/native-position.ts'
import { startNativeHeadingPoll } from '../../../src/geo/native-heading.ts'
import { GeoSessionSampler } from '../../../src/geo/session-seed.ts'
import { androidLocationGranted, walkLocation } from '../../../src/geo/walk-location.ts'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
function stub(t: TestContext, name: string, value: unknown) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, name, prior)
    else Reflect.deleteProperty(globalThis, name)
  })
}

function fixture(t: TestContext, options: { ios?: boolean, allowed?: () => Promise<boolean>, consent?: GeocodeConsent } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.UTC(2026, 1, 1) })
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const win = new EventTarget()
  stub(t, 'window', win)
  stub(t, 'sessionStorage', {
    getItem: () => JSON.stringify({ lat: 89, lng: 86, bearing: 55 }),
    setItem: () => {},
  })
  const watches: Array<(p: Position) => void> = []
  const cleared: number[] = []
  stub(t, 'navigator', { geolocation: {
    watchPosition(ok: (p: Position) => void, _error: unknown, config: PositionOptions) {
      assert.equal(config.enableHighAccuracy, true)
      return watches.push(ok)
    },
    clearWatch(id: number) { cleared.push(id) },
  } })
  const calls: string[] = []
  const listeners = new Map<string, (data: unknown) => void>()
  const plugin = {
    addListener(name: string, fn: (data: unknown) => void) {
      listeners.set(name, fn)
      return { remove: async () => { if (listeners.get(name) === fn) listeners.delete(name) } }
    },
    async startLocation() { calls.push('start') },
    async stopLocation() { calls.push('stop') },
    async heading(params?: { stop?: boolean }) {
      calls.push(params?.stop ? 'endHeading' : 'heading')
      return { available: true, headingAccuracy: 3, trueHeading: 45, magneticHeading: 53 }
    },
  }
  stub(t, 'Capacitor', {
    isNativePlatform: () => true,
    getPlatform: () => options.ios ? 'ios' : 'android',
    Plugins: { ScanAR: options.ios ? plugin : {} },
  })
  const tracker = new GeoTracker({ positions: nativePositions(), geocodeConsent: options.consent ?? { answer: () => false, ask: async () => false } })
  const sampler = new GeoSessionSampler({ pairedCompass: () => null, compassReading: () => null })
  sampler.onFrame({ position: { x: 1, y: 1, z: 0 }, rotation: { w: 1, x: 0, y: 0, z: 0 } })
  tracker.onPosition = (fix, at) => sampler.noteFix(fix, at)
  let state!: (event: { isActive: boolean }) => void
  const walk = walkLocation({
    tracker, doc,
    app: { addListener: async (event, update) => {
      assert.equal(event, 'appStateChange')
      state = update
      return { remove: async () => {} }
    } },
    allowed: options.allowed ?? (async () => true),
    startHeading: () => startNativeHeadingPoll({ plugin: options.ios ? plugin : null, note: (sample) => tracker.noteNativeHeading(sample) }),
  })
  return {
    walk, tracker, watches, cleared, sampler, calls, listeners, win,
    focus(isActive: boolean) { state({ isActive }) },
    hide(hidden: boolean) { doc.hidden = hidden; doc.dispatchEvent(new Event('visibilitychange')) },
    position(latitude: number, accuracy: number): Position {
      return { coords: { latitude, longitude: 10, accuracy, altitude: null }, timestamp: Date.now() }
    },
  }
}

test('Android WebView waits for a walk and stops at Finish, preserving the best fresh fix for export', async (t) => {
  const f = fixture(t)
  await settle()
  assert.equal(f.watches.length, 0)
  f.walk.begin(Date.now())
  f.walk.begin(Date.now())
  await settle()
  assert.equal(f.watches.length, 1)
  assert.equal(f.tracker.snapshot(), null, 'the preceding visit cannot supply this scan')
  f.watches[0](f.position(20, 3))
  f.watches[0](f.position(21, 9))
  f.walk.review(true)
  f.watches[0](f.position(22, 1))
  assert.deepEqual(f.cleared, [1])
  assert.equal(f.tracker.snapshot()?.lat, 21, 'late fix ignored, map keeps last reading')
  assert.equal(f.sampler.exportFields(f.tracker.snapshot()).geoFix?.lat, 20)
  f.walk.end()
  f.walk.review(false)
  f.hide(true)
  f.hide(false)
  await settle()
  assert.equal(f.watches.length, 1, 'closing a saved scan cannot restart GPS')
})

/** What main.ts's locationAllowed() answers, for the web view's own answer (null: it has none) and Android's. */
function locationAllowed(phone: { page: PermissionState | null, android: boolean | null }): Promise<boolean> {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('\nasync function locationAllowed(')
  const source = stripTypeScriptTypes(main.slice(from + 1, main.indexOf('\n}\n', from) + 3))
  return new Function('navigator', 'isAndroidShell', 'scanARPlugin', 'androidLocationGranted', `${source}\nreturn locationAllowed()`)(
    phone.page === null ? {} : { permissions: { query: async () => ({ state: phone.page }) } },
    () => phone.android !== null,
    () => ({ locationGrant: async () => ({ granted: phone.android }) }),
    androidLocationGranted,
  ) as Promise<boolean>
}

test('a walk in the Android app records where it is while Android allows location, though the web view says it was never asked', async (t) => {
  const f = fixture(t, { allowed: () => locationAllowed({ page: 'prompt', android: true }) })
  f.walk.begin(Date.now())
  await settle()
  assert.equal(f.watches.length, 1, 'the walk reads positions')
  f.watches[0](f.position(20, 3))
  assert.equal(f.sampler.exportFields(f.tracker.snapshot()).geoFix?.lat, 20)
})

test('in the Android app only Android\'s answer counts, and anywhere else only the page\'s own', async () => {
  for (const page of ['granted', 'prompt', 'denied', null] as const) {
    assert.equal(await locationAllowed({ page, android: true }), true, `allowed, web view: ${page}`)
    assert.equal(await locationAllowed({ page, android: false }), false, `not allowed, web view: ${page}`)
    assert.equal(await locationAllowed({ page, android: null }), page === 'granted', `a browser: ${page}`)
  }
})

test('visibility and app state must both be active, and resuming or leaving review never renews the first minute', async (t) => {
  const f = fixture(t)
  f.walk.begin(Date.now())
  await settle()
  t.mock.timers.tick(10_000)
  f.focus(false)
  f.hide(true)
  f.focus(true)
  await settle()
  assert.equal(f.watches.length, 1)
  assert.deepEqual(f.cleared, [1])
  t.mock.timers.tick(20_000)
  f.hide(false)
  await settle()
  assert.equal(f.watches.length, 2)
  f.watches[0](f.position(34, 1))
  assert.equal(f.tracker.snapshot(), null, 'the previous listener is retired')
  f.walk.review(true)
  t.mock.timers.tick(20_000)
  f.walk.review(false)
  await settle()
  assert.equal(f.watches.length, 3)
  t.mock.timers.tick(9_999)
  assert.deepEqual(f.cleared, [1, 2])
  t.mock.timers.tick(1)
  assert.deepEqual(f.cleared, [1, 2, 3])
  f.hide(true)
  f.hide(false)
  await settle()
  assert.equal(f.watches.length, 3)
  f.win.dispatchEvent(Object.assign(new Event('deviceorientationabsolute'), { absolute: true, alpha: 270 }))
  assert.equal(f.tracker.compassBearing, 90, 'local magnetic calibration can continue')
  f.walk.end()
  assert.equal(f.tracker.compassBearing, null)
})

test('denied, unknown and late permissions start neither location nor true heading', async (t) => {
  const reply = Promise.withResolvers<boolean>()
  let checks = 0
  const f = fixture(t, { ios: true, allowed: async () => {
    checks++
    if (checks === 1) return false
    if (checks === 2) throw new Error('no permission API')
    return reply.promise
  } })
  f.walk.begin(Date.now())
  await settle()
  f.hide(true)
  f.hide(false)
  await settle()
  f.walk.review(true)
  f.walk.review(false)
  f.walk.end()
  reply.resolve(true)
  await settle()
  assert.equal(checks, 3)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.watches, [])
})

test('an address answer given after Finish is kept while no fix of the walk is sent anywhere', async (t) => {
  const reply = Promise.withResolvers<boolean>()
  let questions = 0
  const f = fixture(t, { consent: {
    answer: () => null,
    ask: () => { questions++; return reply.promise },
  } })
  f.tracker.setAddressLookup({ provider: 'opencage', via: 'companion-hub' })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  f.walk.begin(Date.now())
  await settle()
  f.watches[0](f.position(19, 3))
  await settle()
  assert.equal(questions, 1)
  f.walk.review(true)
  reply.resolve(true)
  await settle()
  assert.equal(f.tracker.addressLookupAnswer(), true, 'the answer goes with the scan')
  f.walk.review(false)
  await settle()
  f.watches[1](f.position(21, 4))
  await settle()
  assert.equal(questions, 1, 'asked once')
  assert.equal(fetch.mock.callCount(), 0, 'the server looks the address up after upload, not the phone')
})

test('iOS background stops both Core Location managers, ignores retired listeners and releases the restarted pair at expiry', async (t) => {
  const f = fixture(t, { ios: true })
  f.walk.begin(Date.now())
  await settle()
  const onFix = f.listeners.get('location')!
  const send = (latitude: number) => onFix({ latitude, longitude: 4, accuracy: 3, timestamp: Date.now() })
  send(18)
  assert.equal(f.tracker.snapshot()?.bearingReference, 'true')
  f.focus(false)
  send(19)
  await settle()
  assert.equal(f.listeners.size, 0)
  assert.deepEqual(f.calls, ['heading', 'start', 'stop', 'endHeading'])
  assert.equal(f.tracker.snapshot()?.lat, 18)
  assert.equal(f.tracker.snapshot()?.bearing, 45, 'review keeps the bearing last seen while active')
  const saved = f.sampler.exportFields(f.tracker.snapshot()).geoFix
  assert.equal(saved?.bearing, 45)
  assert.equal(saved?.bearingReference, 'true', 'a best-fix export must not relabel true north as magnetic')
  t.mock.timers.tick(59_500)
  f.focus(true)
  await settle()
  t.mock.timers.tick(500)
  await settle()
  assert.deepEqual(f.calls, ['heading', 'start', 'stop', 'endHeading', 'heading', 'start', 'endHeading', 'stop'])
  assert.deepEqual(f.watches, [], 'the web view never asks twice')
  assert.equal(f.listeners.size, 0)
})

test('the scanner wires first pose, review, exit and fail-closed native authorization', () => {
  const read = (path: string) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8')
  const main = read('src/main.ts')
  assert.match(main, /firstPose && geoSession.startedAt !== null && !readOnlyScanner && !endingScan && !arStopped\) locationWatch.begin/)
  assert.match(main, /async function stopScan\(\)[^}]*locationWatch.review\(true\)/)
  assert.match(main, /\['location', \(\) => locationWatch.end\(\)\]/)
  assert.match(main, /async function locationAllowed\(\)[^}]*locationPermitted\(\{ android: isAndroidShell\(\), bridge: scanARPlugin\(\), permissions: navigator\.permissions \}\)/)
  // On Android the page's own copy of the grant follows the app's, never the WebView's permission state (#967).
  assert.match(main, /if \(isAndroidShell\(\)\) \{[^}]*?const refresh = \(\): void => \{/)
  const swift = read('mobile/ios/App/App/ScanARPlugin.swift')
  assert.match(swift, /#selector\(suspendLocation\),\s+name: UIApplication.willResignActiveNotification/)
  assert.match(swift, /func suspendLocation\(\) \{\s+stopLocationFeed\(\)\s+headingStream\?\.stop\(\)/)
  const feed = read('mobile/ios/App/App/ScanARPlugin+Location.swift')
  assert.doesNotMatch(feed, /request\w*Authorization/)
  assert.match(feed, /guard UIApplication.shared.applicationState == .active/)
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml')
  assert.doesNotMatch(manifest, /ACCESS_BACKGROUND_LOCATION|FOREGROUND_SERVICE_LOCATION/)
  assert.match(manifest, /ACCESS_FINE_LOCATION/)
})

test('the Android grant check is read-only and fails closed on unknown or revoked grants', async () => {
  assert.equal(await androidLocationGranted(null), false)
  assert.equal(await androidLocationGranted({}), false)
  assert.equal(await androidLocationGranted({ locationGrant: async () => { throw Error('no bridge') } }), false)
  const bridge = { granted: true, async locationGrant() { return { granted: this.granted } } }
  assert.equal(await androidLocationGranted(bridge), true)
  bridge.granted = false
  assert.equal(await androidLocationGranted(bridge), false)
})

test('the Android app trusts its own grant, whatever the WebView\'s Permissions API says (#967)', async () => {
  const { locationPermitted } = await import('../../../src/geo/walk-location.ts')
  const answering = (state: PermissionState) => ({ query: async () => ({ state }) as PermissionStatus })
  const granted = { locationGrant: async () => ({ granted: true }) }
  const refused = { locationGrant: async () => ({ granted: false }) }
  // WebView 145 keeps answering `prompt` because the app never lets it keep the answer.
  assert.equal(await locationPermitted({ android: true, bridge: granted, permissions: answering('prompt') }), true)
  assert.equal(await locationPermitted({ android: true, bridge: refused, permissions: answering('granted') }), false)
  // WebView 124 has no Permissions API.
  assert.equal(await locationPermitted({ android: true, bridge: granted }), true)
  assert.equal(await locationPermitted({ android: true, bridge: null, permissions: answering('granted') }), false)
})

test('outside the Android app the browser\'s permission state decides and unknown counts as no', async () => {
  const { locationPermitted } = await import('../../../src/geo/walk-location.ts')
  const granted = { locationGrant: async () => ({ granted: true }) }
  const answering = (state: PermissionState) => ({ query: async () => ({ state }) as PermissionStatus })
  assert.equal(await locationPermitted({ android: false, bridge: null, permissions: answering('granted') }), true)
  assert.equal(await locationPermitted({ android: false, bridge: granted, permissions: answering('prompt') }), false)
  assert.equal(await locationPermitted({ android: false, bridge: granted, permissions: answering('denied') }), false)
  assert.equal(await locationPermitted({ android: false, bridge: granted }), false)
  assert.equal(await locationPermitted({ android: false, bridge: null, permissions: { query: async () => { throw Error('no geolocation') } } }), false)
})
