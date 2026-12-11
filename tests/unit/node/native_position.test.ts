/**
 * The iOS app's positions come from Core Location through the ScanAR plugin (src/geo/native-position.ts), not from the
 * web view's geolocation, which asks again naming "localhost". A stand-in for the plugin shows what the page asks of it.
 *
 * Run: npm run test:native-ar
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { nativePositions } from '../../../src/geo/native-position.ts'
import { GeoTracker, type Position, type PositionSource } from '../../../src/geo/geo-tracker.ts'

function stubGlobal(t: TestContext, name: string, value: unknown): void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, name, saved)
    else delete (globalThis as unknown as Record<string, unknown>)[name]
  })
}

/** A ScanAR plugin that records its calls and lets the test send its events. */
function fakePlugin() {
  const calls: string[] = []
  const listeners = new Map<string, (event: unknown) => void>()
  return {
    calls,
    send: (event: string, data: unknown) => listeners.get(event)?.(data),
    plugin: {
      // As the iOS bridge answers: the handle itself, not a promise of it (cap.addListener in native-bridge.js).
      addListener: (event: string, listener: (event: unknown) => void) => {
        calls.push(`listen ${event}`)
        listeners.set(event, listener)
        return { remove: async () => { calls.push(`remove ${event}`); listeners.delete(event) } }
      },
      startLocation: async () => { calls.push('startLocation') },
      stopLocation: async () => { calls.push('stopLocation') },
      removeAllListeners: async () => { calls.push('removeAllListeners') },
    },
  }
}

const inApp = (t: TestContext, plugin: unknown) =>
  stubGlobal(t, 'Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { ScanAR: plugin } })

const settled = () => new Promise((resolve) => setImmediate(resolve))

test('nativePositions: only an app whose plugin can watch the position has one', (t) => {
  assert.equal(nativePositions(), undefined, 'a browser')
  inApp(t, {})
  assert.equal(nativePositions(), undefined, 'the Android plugin')
})

test('nativePositions: it listens, then starts; positions come through, and stopping removes its own listeners only', async (t) => {
  const { plugin, calls, send } = fakePlugin()
  inApp(t, plugin)
  const positions: Position[] = []
  const errors: string[] = []
  const stop = nativePositions()!.watch((p) => positions.push(p), (e) => errors.push(e.message))
  await settled()
  assert.deepEqual(calls, ['listen location', 'listen locationError', 'startLocation'])
  send('location', { latitude: 1.5, longitude: 2.5, accuracy: 8, altitude: 30, timestamp: 1_000 })
  send('location', { latitude: 1.5, longitude: 2.5, accuracy: 9, timestamp: 2_000 })
  send('locationError', { code: 1, message: 'Location is off for this app.' })
  assert.deepEqual(positions, [
    { coords: { latitude: 1.5, longitude: 2.5, accuracy: 8, altitude: 30 }, timestamp: 1_000 },
    { coords: { latitude: 1.5, longitude: 2.5, accuracy: 9, altitude: null }, timestamp: 2_000 },
  ])
  assert.deepEqual(errors, ['Location is off for this app.'])
  stop()
  await settled()
  assert.deepEqual(calls.slice(3).sort(), ['remove location', 'remove locationError', 'stopLocation'])
})

test('GeoTracker: a position source replaces the web geolocation, and stop() stops it', async (t) => {
  t.mock.method(console, 'warn', () => {})
  stubGlobal(t, 'window', { addEventListener: () => {}, removeEventListener: () => {} })
  stubGlobal(t, 'sessionStorage', { getItem: () => null, setItem: () => {} })
  stubGlobal(t, 'navigator', { geolocation: { watchPosition: () => { throw new Error('the web view was asked') } } })
  let stopped = 0
  const source: PositionSource = {
    watch: (onPosition) => {
      onPosition({ coords: { latitude: 10, longitude: 20, accuracy: 5, altitude: null }, timestamp: 0 })
      return () => { stopped += 1 }
    },
  }
  const geo = new GeoTracker({ positions: source, geocodeConsent: { answer: () => false, ask: async () => false } })
  const fix = await geo.start()
  assert.equal(fix?.lat, 10)
  assert.equal(fix?.lng, 20)
  assert.equal(fix?.fixedAt, new Date(0).toISOString())
  geo.stop()
  assert.equal(stopped, 1)
})
