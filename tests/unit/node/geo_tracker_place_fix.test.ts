/**
 * Where a new place is made after a walk (src/geo/geo-tracker.ts, `placeFix`). Every walk ends with the page reloaded,
 * and nothing watches the position on Home, so the new page's tracker has no fix of its own. With Settings > Location >
 * Suggest the nearest place on, New place is made at the fix the walk kept in this tab's sessionStorage, while it is
 * recent. sessionStorage is a stand-in.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/geo_tracker_place_fix.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { GeoTracker, PLACE_FIX_MAX_AGE_MS, type GeoFix } from '../../../src/geo/geo-tracker.ts'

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

function keptInTab(t: TestContext, value: string | null): void {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: { getItem: (key: string) => (key === 'ci-xr-geo-fix' ? value : null), setItem: () => {} },
    configurable: true,
    writable: true,
  })
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'sessionStorage', had)
    else delete (globalThis as Record<string, unknown>).sessionStorage
  })
}

const tracker = () => new GeoTracker({ geocodeConsent: { answer: () => null, ask: async () => false }, now: () => NOW })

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
