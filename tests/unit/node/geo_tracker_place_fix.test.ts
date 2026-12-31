/**
 * Where a new place is made after a walk (src/geo/geo-tracker.ts, `placeFix`). Every walk ends with the page reloaded,
 * and nothing watches the position on Home, so the new page's tracker has no fix of its own. With Settings > Location >
 * Suggest the nearest place on, New place is made at the fix the walk kept in this tab's sessionStorage, until a while
 * after the walk ended. sessionStorage is a stand-in.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/geo_tracker_place_fix.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { GeoTracker, PLACE_FIX_MAX_AGE_MS, type GeoFix } from '../../../src/geo/geo-tracker.ts'
import { LOCATION_COPY } from '../../../src/ui/fp/settings-copy.ts'

const NOW = Date.parse('2026-12-25T10:00:00.000Z')

/** The fix a walk kept: where the browser said the phone was, with the compass bearing of that page. */
function walkFix(minutesAgo: number): GeoFix {
  return {
    lat: 31.5204,
    lng: 74.3587,
    accuracy: 10,
    altitudeM: null,
    bearing: 211,
    bearingReference: 'magnetic',
    fixedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    address: null,
    displayAddress: null,
    addressComponents: null,
  }
}

/** This tab's sessionStorage, holding `value` as the kept fix. `kept()` reads what it holds now. */
function keptInTab(t: TestContext, value: string | null): { kept(): string | null } {
  let held = value
  const had = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: {
      getItem: (key: string) => (key === 'ci-xr-geo-fix' ? held : null),
      setItem: (key: string, next: string) => { if (key === 'ci-xr-geo-fix') held = next },
      removeItem: (key: string) => { if (key === 'ci-xr-geo-fix') held = null },
    },
    configurable: true,
    writable: true,
  })
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'sessionStorage', had)
    else delete (globalThis as Record<string, unknown>).sessionStorage
  })
  return { kept: () => held }
}

const tracker = () => new GeoTracker({ geocodeConsent: { answer: () => null, ask: async () => false }, now: () => NOW })
const LIMIT_MINUTES = PLACE_FIX_MAX_AGE_MS / 60_000
const minutesAgo = (minutes: number) => NOW - minutes * 60_000

test('a place made on Home after a walk is made at the fix that walk kept', (t) => {
  keptInTab(t, JSON.stringify(walkFix(2)))
  const home = tracker()
  assert.equal(home.snapshot(), null, 'the reloaded page has no fix of its own')
  const fix = home.placeFix()
  assert.deepEqual([fix?.lat, fix?.lng, fix?.accuracy, fix?.fixedAt], [31.5204, 74.3587, 10, walkFix(2).fixedAt])
  // The bearing is where the phone pointed during the walk, in an earlier page: it says nothing about the new place.
  assert.deepEqual([fix?.bearing, fix?.bearingReference], [null, null])
})

test('a kept fix older than the limit, from the future, broken or missing makes a place with no position', (t) => {
  const limitMinutes = PLACE_FIX_MAX_AGE_MS / 60_000
  for (const [what, value] of [
    ['older than the limit', JSON.stringify(walkFix(limitMinutes + 1))],
    ['dated after now', JSON.stringify(walkFix(-5))],
    ['no date', JSON.stringify({ ...walkFix(1), fixedAt: 'never' })],
    ['no position', JSON.stringify({ ...walkFix(1), lat: null })],
    ['not JSON', '{'],
    ['nothing kept', null],
  ] as const) {
    keptInTab(t, value)
    assert.equal(tracker().placeFix(), null, what)
  }
  keptInTab(t, JSON.stringify(walkFix(limitMinutes)))
  assert.notEqual(tracker().placeFix(), null, 'a fix just at the limit still counts')
})

test('a walk longer than the limit, with its position read in its first minute, still places a new place made just after it', (t) => {
  // The walk began 25 minutes ago and read its position 24 minutes ago, in its first minute. It ended 2 minutes ago.
  keptInTab(t, JSON.stringify(walkFix(24)))
  const fix = tracker().placeFix(minutesAgo(2))
  assert.deepEqual([fix?.lat, fix?.lng, fix?.fixedAt], [31.5204, 74.3587, walkFix(24).fixedAt])
  assert.deepEqual([fix?.bearing, fix?.bearingReference], [null, null])
  assert.notEqual(tracker().placeFix(minutesAgo(LIMIT_MINUTES)), null, 'a walk that ended just at the limit still counts')
  assert.equal(tracker().placeFix(minutesAgo(LIMIT_MINUTES + 1)), null, 'a walk that ended longer ago than the limit')
})

test('the limit counts from the fix when the walk end is from before it or after now', (t) => {
  keptInTab(t, JSON.stringify(walkFix(LIMIT_MINUTES + 5)))
  for (const [what, endedAt] of [
    ['an end from before the fix was read', minutesAgo(LIMIT_MINUTES + 6)],
    ['an end after now', NOW + 60_000],
    ['no walk ended on this device', 0],
    ['an end that cannot be read', Number.NaN],
  ] as const) assert.equal(tracker().placeFix(endedAt), null, what)
  keptInTab(t, JSON.stringify(walkFix(2)))
  assert.notEqual(tracker().placeFix(minutesAgo(LIMIT_MINUTES + 30)), null, 'a recent fix still counts, whatever end came before it')
  keptInTab(t, JSON.stringify(walkFix(-5)))
  assert.equal(tracker().placeFix(minutesAgo(1)), null, 'a fix dated after now, whatever the end')
})

test('as a walk with no position of its own ends, the fix an earlier walk kept is dropped, so the new place is not made there', (t) => {
  // An earlier walk read its position 40 minutes ago and ended 35 minutes ago. This walk found none and ends now.
  const tab = keptInTab(t, JSON.stringify(walkFix(40)))
  assert.notEqual(tracker().placeFix(NOW), null, 'counted from this walk\'s end, the earlier fix would place it')
  tracker().forgetEarlierWalkFix(minutesAgo(35))
  assert.equal(tab.kept(), null)
  assert.equal(tracker().placeFix(NOW), null)
})

test('as a walk ends, a fix it read is kept: in this page, before a reload in the middle of the walk, or on the first walk', (t) => {
  // The walk before this one ended 30 minutes ago. This walk read its position 24 minutes ago.
  const tab = keptInTab(t, JSON.stringify(walkFix(24)))
  tracker().forgetEarlierWalkFix(minutesAgo(30))
  assert.equal(tab.kept(), JSON.stringify(walkFix(24)))
  tracker().forgetEarlierWalkFix(0)
  assert.equal(tab.kept(), JSON.stringify(walkFix(24)), 'no walk ended before this one')
  assert.notEqual(tracker().placeFix(NOW), null)
  for (const value of ['{', null]) {
    const unreadable = keptInTab(t, value)
    assert.doesNotThrow(() => tracker().forgetEarlierWalkFix(NOW))
    assert.equal(unreadable.kept(), value)
  }
})

test('both walk ends drop an earlier walk\'s fix first, then mark the end New place counts the kept fix from', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert(main.includes('newPlaceFix = () => (locationGranted ? geoTracker.placeFix(readWalkEndedHere()) : geoTracker.snapshot())'))
  assert(main.includes('  const markWalkEnded = (): void => {\n    geoTracker.forgetEarlierWalkFix(readWalkEndedHere())\n    markScanEnded()\n    markWalkEndedHere()\n  }\n'))
  // Keeping a walk (closeWalk) and discarding one both end it here. Only a walk kept before Apple's room screen marks the scan
  // ended earlier (captureRoomForScan), for the next start: the app can end there.
  assert.equal(main.match(/if \(!readOnlyScanner\) markWalkEnded\(\)\n/g)?.length, 2)
  assert.equal(main.match(/\bmarkScanEnded\(\)/g)?.length, 3, 'its definition, markWalkEnded and captureRoomForScan')
  assert.equal(main.match(/\bmarkWalkEndedHere\(\)/g)?.length, 2, 'its definition and markWalkEnded')
})

test('the walk end the kept fix counts from is this tab\'s, since the fix is too: a walk ended in another tab does not stretch it', () => {
  // SCAN_ENDED_AT_KEY is in localStorage, which every tab of the device shares. Read for the kept fix, another tab's walk
  // ending would put a new place where this tab walked an hour ago, or drop the fix this tab's walk is reading.
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert(!/placeFix\(readScanEndedAt\(\)\)|forgetEarlierWalkFix\(readScanEndedAt\(\)\)/.test(main))
  assert(main.includes('return Number(sessionStorage.getItem(WALK_ENDED_SESSION_KEY)) || 0'))
  assert(main.includes('sessionStorage.setItem(WALK_ENDED_SESSION_KEY, String(Date.now()))'))
})

test('the kept fix places a new place only while location is still allowed, the page\'s own fix also when it is not', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert(main.includes(".then(() => navigator.permissions?.query({ name: 'geolocation' }))"))
  assert(main.includes("const read = (): void => { locationGranted = status.state === 'granted' }"))
  assert(main.includes("status.addEventListener('change', read)"))
  assert(main.includes('(locationGranted ? geoTracker.placeFix(readWalkEndedHere()) : geoTracker.snapshot())'))
})

test('in the Android app New place uses the kept fix while Android allows location, though the web view says it was never asked', async () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('  let locationGranted = false\n')
  const watcher = stripTypeScriptTypes(main.slice(from, main.indexOf("  // Counted from this tab's last walk", from)))
  const doc = Object.assign(new EventTarget(), { hidden: false })
  let android = true
  const granted = new Function('document', 'navigator', 'isAndroidShell', 'locationAllowed', `${watcher}\nreturn () => locationGranted`)(
    doc, { permissions: { query: async () => Object.assign(new EventTarget(), { state: 'prompt' }) } }, () => true, async () => android,
  ) as () => boolean
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  await settle()
  assert.equal(granted(), true)
  // Taken away in Android's settings, which hides the page.
  android = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(granted(), false)
})

test('the phone check for location turns on what a walk and New place need, and expects no question from the walk (#967)', () => {
  const rows = readFileSync(new URL('../../../docs/testing/DEVICE_TESTING.md', import.meta.url), 'utf8').split('\n')
  const row = rows.find((line) => line.includes('`geoLat`') && line.includes('`geoPose`'))
  assert.ok(row, 'the row for location after a walk')
  // A walk starts positions only where location is allowed already (locationAllowed), so the row allows it first.
  const allowed = row.indexOf("in Android's settings")
  assert.ok(allowed > 0 && allowed < row.indexOf('**Scan a room**'))
  // Off at first, and without it New place has no position (newPlacePose).
  const suggest = row.indexOf(`**Settings > Location > ${LOCATION_COPY.suggest}**`)
  assert.ok(suggest > 0 && suggest < row.indexOf('**New place**'))
  assert.ok(row.includes(`Within ${LIMIT_MINUTES} minutes`))
})

test('a fix of this page wins over the kept one', async (t) => {
  t.mock.method(console, 'warn', () => {})
  keptInTab(t, JSON.stringify(walkFix(1)))
  const positions = {
    watch: (onPosition: (p: { coords: { latitude: number, longitude: number, accuracy: number, altitude: number | null }, timestamp: number }) => void) => {
      onPosition({ coords: { latitude: 51.5, longitude: -0.12, accuracy: 5, altitude: null }, timestamp: NOW })
      return () => {}
    },
  }
  const walk = new GeoTracker({ geocodeConsent: { answer: () => null, ask: async () => false }, positions, now: () => NOW })
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { value: { addEventListener: () => {}, removeEventListener: () => {} }, configurable: true, writable: true })
  t.after(() => {
    walk.stop()
    if (had) Object.defineProperty(globalThis, 'window', had)
    else delete (globalThis as Record<string, unknown>).window
  })
  await walk.start({ restore: false })
  assert.deepEqual([walk.placeFix()?.lat, walk.placeFix()?.lng], [51.5, -0.12])
})
