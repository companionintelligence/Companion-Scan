/**
 * GeoTracker's address rules (src/geo/geo-tracker.ts, F117) and how start() answers. Since wave 32 (ticket 0003) the
 * phone looks up no address: the Scan server names a scan after upload (server/gis/scan_address.ts). What is left here
 * is an address restored from an earlier session (it belongs to the cell it was looked up for) and what start()
 * answers. GPS and sessionStorage are stand-ins. Any request at all fails the test.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-e-geo-tracker.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { GeoTracker, type GeoFix } from '../../../src/geo/geo-tracker.ts'

/**
 * This device has said yes to the address question (src/geo/geocode-consent.ts) for a server with a lookup. A yes still
 * sends nothing from the phone; tests/unit/node/wp-capture-core-geo-privacy.test.ts tests the asking.
 */
const LOOKUPS_ALLOWED = { answer: (): boolean => true, ask: async (): Promise<boolean> => true }
const LOOKUP = { provider: 'opencage', via: 'companion-hub' } as const

interface FakePosition {
  coords: { latitude: number, longitude: number, accuracy: number, altitude: number | null }
  timestamp: number
}


const ROOM_A = { lat: 51.5, lng: -0.12 }
const ROOM_B = { lat: 51.6, lng: -0.3 }
function at(place: { lat: number, lng: number }, nudge = 0): FakePosition {
  return {
    coords: { latitude: place.lat + nudge, longitude: place.lng, accuracy: 5, altitude: null },
    timestamp: 1_700_000_000_000,
  }
}

/** Any request the phone makes fails the test: since wave 32 it asks no geocoder. */
function noFetch(t: TestContext): void {
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    throw new Error(`the phone made a request: ${String(input)}`)
  })
}

function stubGlobal(t: TestContext, name: string, value: unknown): void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  })
}

test('a fix restored from an earlier session keeps its address only while the first new fix is in the same cell', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const earlier: GeoFix = {
    lat: ROOM_A.lat,
    lng: ROOM_A.lng,
    accuracy: 5,
    altitudeM: null,
    bearing: null,
    fixedAt: '2026-01-01T00:00:00.000Z',
    address: 'Old Street, Old Town',
    displayAddress: 'Old Street, Old Town, Nowhere',
    addressComponents: { city: 'Old Town' },
  }
  stubGlobal(t, 'sessionStorage', { getItem: () => JSON.stringify(earlier), setItem: () => {} })
  stubGlobal(t, 'window', { addEventListener: () => {} })
  // The first fix each start() receives. The test sets it before each start.
  let firstFix: FakePosition = at(ROOM_A)
  stubGlobal(t, 'navigator', {
    geolocation: {
      watchPosition: (onFix: (pos: FakePosition) => void) => {
        onFix(firstFix)
        return 1
      },
      clearWatch: () => {},
    },
  })
  // start() arms an 8 s fallback timer. It is held here so the test ends at once.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  noFetch(t)

  // The same cell: about a metre from the restored fix, inside the same four-decimal cell.
  firstFix = at(ROOM_A, 0.00001)
  const same = await new GeoTracker({ geocodeConsent: LOOKUPS_ALLOWED, addressLookup: LOOKUP }).start()
  assert.equal(same?.address, 'Old Street, Old Town', 'the same room keeps the address it had')
  assert.equal(same?.displayAddress, 'Old Street, Old Town, Nowhere')
  assert.deepEqual(same?.addressComponents, { city: 'Old Town' })

  // A different cell: the restored address belongs to the place the fix came from, so it is cleared.
  firstFix = at(ROOM_B)
  const moved = await new GeoTracker({ geocodeConsent: LOOKUPS_ALLOWED, addressLookup: LOOKUP }).start()
  assert.equal(moved?.address, null, 'a new room starts without the old address')
  assert.equal(moved?.displayAddress, null)
  assert.equal(moved?.addressComponents, null)
})

/**
 * A GPS that has said nothing yet, as while a permission prompt is up. The test answers through what is returned, when
 * it likes. `stored` is what an earlier page of this tab kept.
 */
function silentGps(t: TestContext, stored: GeoFix | null) {
  t.mock.method(console, 'warn', () => {})
  stubGlobal(t, 'sessionStorage', { getItem: () => (stored ? JSON.stringify(stored) : null), setItem: () => {} })
  stubGlobal(t, 'window', { addEventListener: () => {} })
  const platform = { fix: (_: FakePosition) => {}, error: (_: { message: string; code?: number }) => {} }
  stubGlobal(t, 'navigator', {
    geolocation: {
      watchPosition: (onFix: typeof platform.fix, onError: typeof platform.error) => {
        platform.fix = onFix
        platform.error = onError
        return 1
      },
      clearWatch: () => {},
    },
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  noFetch(t)
  /** What `start()` has answered so far: undefined while it is still waiting. */
  const seen: { answer?: GeoFix | null } = {}
  const started = new GeoTracker({ geocodeConsent: LOOKUPS_ALLOWED, addressLookup: LOOKUP }).start().then((fix) => (seen.answer = fix))
  const wait = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((done) => setImmediate(done))
  }
  return { platform, seen, started, wait }
}

test('a permission prompt answered late still gives start() the fix', async (t) => {
  const gps = silentGps(t, null)
  await gps.wait(60_000)
  assert.equal(gps.seen.answer, undefined, 'silence is not "no fix": the caller draws the first answer once')

  gps.platform.fix(at(ROOM_A))
  assert.equal((await gps.started)?.lat, ROOM_A.lat)
})

test('a refusal given late answers start() with no fix', async (t) => {
  const gps = silentGps(t, null)
  await gps.wait(60_000)
  gps.platform.error({ message: 'User denied Geolocation' })
  assert.equal(await gps.started, null)
})

test('a timeout is not an answer: in the Android app it runs while the location prompt is up, then the fix comes', async (t) => {
  const gps = silentGps(t, null)
  await gps.wait(15_000)
  gps.platform.error({ message: 'Timeout expired', code: 3 })
  await gps.wait(0)
  assert.equal(gps.seen.answer, undefined, 'still waiting, as the watch is')

  gps.platform.fix(at(ROOM_A))
  assert.equal((await gps.started)?.lat, ROOM_A.lat)
})

for (const [code, what] of [[1, 'refused'], [2, 'off']] as const) {
  test(`a location that is ${what} still answers at once with no fix`, async (t) => {
    const gps = silentGps(t, null)
    gps.platform.error({ message: what, code })
    assert.equal(await gps.started, null)
  })
}

test('a fix this tab kept stands in for a GPS that stays silent for 8 s', async (t) => {
  const gps = silentGps(t, {
    lat: ROOM_B.lat,
    lng: ROOM_B.lng,
    accuracy: 5,
    altitudeM: null,
    bearing: null,
    fixedAt: '2026-01-01T00:00:00.000Z',
    address: null,
    displayAddress: null,
    addressComponents: null,
  })
  await gps.wait(7_999)
  assert.equal(gps.seen.answer, undefined)
  await gps.wait(1)
  assert.equal(gps.seen.answer?.lat, ROOM_B.lat)
})
