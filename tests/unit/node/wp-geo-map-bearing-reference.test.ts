/**
 * G31: every bearing that leaves the phone says which north it counts from, and the two norths are never mixed.
 *
 *  - Core Location's heading (the iOS shell's `heading()`): true north when Core Location has worked it out, magnetic
 *    otherwise, nothing when it is not valid (compassReadingFromNativeHeading, src/geo/compass-heading.ts).
 *  - The geo tracker uses it while it is fresh, and the page's own magnetic compass otherwise, and its fix says which
 *    (`bearingReference`). The compass pairing and the session seed keep to magnetic readings: the seed adds the
 *    declination itself and never takes a true one.
 *  - The poll that asks the shell (src/geo/native-heading.ts) asks nothing of a shell without the method, and stops for
 *    good when the shell refuses.
 *  - The export writes `geoBearingReference` beside `geoBearing`, in the sidecar and in the GLB's scene extras. The server
 *    reads it into the scan's GeoPose (`bearingReference`, server/main.ts `geoPoseFromMeta`), and the Memory push labels the
 *    heading it sends with it (`northReference`): true from the shell, magnetic from the page and from any older sidecar.
 *  - The phone's readouts say the north: the session summary's Compass Bearing row and the device needle's accessible name
 *    follow the fix; the frame heading is shown in the device needle's north (origin_lifecycle.test.ts runs it).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-bearing-reference.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  IOS_COMPASS_SIGMA_FLOOR_DEG,
  bearingReferenceOf,
  bearingWithNorth,
  compassReadingFromNativeHeading,
  type CompassReading,
  type NativeHeadingSample,
} from '../../../src/geo/compass-heading.ts'
import { GeoTracker, inFixNorth, NATIVE_HEADING_MAX_AGE_MS, type GeoFix } from '../../../src/geo/geo-tracker.ts'
import { sampleFromAnswer, startNativeHeadingPoll, type NativeHeadingAnswer } from '../../../src/geo/native-heading.ts'
import { GeoSessionSampler } from '../../../src/geo/session-seed.ts'
import { exportToGLB } from '../../../src/export/gltf.ts'
import { exportSessionSummary } from '../../../src/export/summary.ts'
import { DetectionStore } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { Pose } from '../../../src/ar/provider.ts'
import type { GeoPose, ScanManifest } from '../../../src/world/types.ts'
import { declinationDeg } from '../../../src/world/declination.ts'
import { configFromEnv, pushScanToMemory } from '../../../server/memory_push.ts'
import { captureBearingReference } from '../../../server/world/scan_locations.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

// ─── Core Location's heading ────────────────────────────────────────────────

test('a Core Location heading with a true heading is a reading from true north, with the iPhone floor on its uncertainty', () => {
  const reading = compassReadingFromNativeHeading({ trueHeading: 93.5, magneticHeading: 80.25, headingAccuracy: 10 })
  assert.deepEqual(reading, {
    headingDeg: 93.5,
    northReference: 'true',
    axis: 'unknown',
    source: 'ios-compass',
    accuracyDeg: 10,
    sigmaDeg: IOS_COMPASS_SIGMA_FLOOR_DEG,
  })
  assert.equal(compassReadingFromNativeHeading({ trueHeading: 10, magneticHeading: 0, headingAccuracy: 40 })?.sigmaDeg, 40)
})

test('without a location Core Location gives no true heading, and the reading is the magnetic one, labelled magnetic', () => {
  const reading = compassReadingFromNativeHeading({ trueHeading: -1, magneticHeading: 211, headingAccuracy: 15 })
  assert.equal(reading?.northReference, 'magnetic')
  assert.equal(reading?.headingDeg, 211)
})

test('a heading Core Location flags invalid, or a number that is none, is no reading', () => {
  const bad: Array<NativeHeadingSample | null | undefined> = [
    null,
    undefined,
    { trueHeading: 90, magneticHeading: 80, headingAccuracy: -1 },
    { trueHeading: 90, magneticHeading: 80, headingAccuracy: Number.NaN },
    { trueHeading: -1, magneticHeading: Number.NaN, headingAccuracy: 5 },
    { trueHeading: -1, magneticHeading: -1, headingAccuracy: 5 },
  ]
  for (const sample of bad) assert.equal(compassReadingFromNativeHeading(sample), null, JSON.stringify(sample))
  assert.equal(compassReadingFromNativeHeading({ trueHeading: 360, magneticHeading: 0, headingAccuracy: 5 })?.headingDeg, 0, '360 is north')
})

test('a bearing reads with its north, and one with no north said is magnetic, which every bearing before G31 was', () => {
  assert.equal(bearingWithNorth(359.6, 'true'), '0° true')
  assert.equal(bearingWithNorth(-90, 'magnetic'), '270° magnetic')
  assert.equal(bearingReferenceOf({ bearing: 12 }), 'magnetic')
  assert.equal(bearingReferenceOf({ bearing: 12, bearingReference: null }), 'magnetic')
  assert.equal(bearingReferenceOf({ bearing: 12, bearingReference: 'true' }), 'true')
  assert.equal(bearingReferenceOf({ bearing: null, bearingReference: 'true' }), null, 'no bearing, no north')
  assert.equal(bearingReferenceOf(null), null)
})

// ─── The geo tracker ────────────────────────────────────────────────────────

type Listener = (e: Record<string, unknown>) => void

function stubGlobal(t: TestContext, name: string, value: unknown): void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  t.after(() => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  })
}

/** A tracker started against stand-ins, with a fix in hand, a clock of the test's, and the window's orientation events. */
async function tracker(t: TestContext): Promise<{ geo: GeoTracker, emit: Listener, clock: { now: number } }> {
  t.mock.method(console, 'warn', () => {})
  const listeners: Listener[] = []
  stubGlobal(t, 'window', { addEventListener: (_type: string, fn: Listener) => { listeners.push(fn) }, removeEventListener: () => {} })
  stubGlobal(t, 'sessionStorage', { getItem: () => null, setItem: () => {} })
  stubGlobal(t, 'navigator', {
    geolocation: {
      watchPosition: (onFix: (pos: unknown) => void) => {
        onFix({ coords: { latitude: 51.5, longitude: -0.12, accuracy: 5, altitude: null }, timestamp: 1_700_000_000_000 })
        return 1
      },
      clearWatch: () => {},
    },
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const clock = { now: 50_000 }
  const geo = new GeoTracker({ now: () => clock.now, geocodeConsent: { answer: () => false, ask: async () => false } as never })
  await geo.start()
  // Each event reaches both listeners (absolute and plain), as a browser that fires both would.
  return { geo, emit: (e) => { for (const fn of listeners) fn(e) }, clock }
}

test('the fix carries the page compass as magnetic, and Core Location\'s true heading as true while it is fresh', async (t) => {
  const { geo, emit, clock } = await tracker(t)
  emit({ webkitCompassHeading: 100, webkitCompassAccuracy: 10 })
  assert.deepEqual([geo.snapshot()?.bearing, geo.snapshot()?.bearingReference], [100, 'magnetic'])

  const seen: Array<[number | null, unknown]> = []
  geo.onUpdate = (fix: GeoFix) => { seen.push([fix.bearing, fix.bearingReference]) }
  geo.noteNativeHeading({ trueHeading: 113, magneticHeading: 100, headingAccuracy: 10 })
  assert.deepEqual(seen, [[113, 'true']], 'the live fix says so at once')
  assert.deepEqual([geo.snapshot()?.bearing, geo.snapshot()?.bearingReference], [113, 'true'])
  assert.deepEqual(geo.heading, { bearingDeg: 113, reference: 'true' })

  // The pairing and the seed keep to the page's own reading, which is magnetic.
  assert.equal(geo.compassBearing, 100)
  assert.equal(geo.compassReading?.northReference, 'magnetic')

  clock.now += NATIVE_HEADING_MAX_AGE_MS + 1
  assert.equal(geo.nativeHeading, null, 'a heading the shell stopped sending goes')
  assert.deepEqual([geo.snapshot()?.bearing, geo.snapshot()?.bearingReference], [100, 'magnetic'], 'and the magnetic one is back, labelled')
})

test('a native heading taken away, or refused, leaves the page compass, and no compass leaves no north', async (t) => {
  const { geo, emit } = await tracker(t)
  geo.noteNativeHeading({ trueHeading: 50, magneticHeading: 40, headingAccuracy: 5 })
  assert.equal(geo.snapshot()?.bearingReference, 'true')
  geo.noteNativeHeading({ trueHeading: 50, magneticHeading: 40, headingAccuracy: -1 })
  assert.deepEqual([geo.snapshot()?.bearing, geo.snapshot()?.bearingReference], [null, null])
  emit({ webkitCompassHeading: 33 })
  geo.noteNativeHeading({ trueHeading: 50, magneticHeading: 40, headingAccuracy: 5 })
  geo.noteNativeHeading(null)
  assert.deepEqual([geo.snapshot()?.bearing, geo.snapshot()?.bearingReference], [33, 'magnetic'])
  geo.stop()
  assert.equal(geo.nativeHeading, null, 'stop() drops it')
})

test('the session seed adds the declination itself, so it never takes a reading from true north', () => {
  const reading = (northReference: 'magnetic' | 'true'): CompassReading =>
    ({ headingDeg: 90, northReference, axis: 'camera', source: 'android-absolute', accuracyDeg: null, sigmaDeg: null })
  const walk = (northReference: 'magnetic' | 'true') => {
    const clock = { ms: Date.parse('2026-12-06T09:50:00Z') }
    const seed = new GeoSessionSampler({ pairedCompass: () => ({ bearingDeg: 90, via: 'camera' }), compassReading: () => reading(northReference), now: () => clock.ms })
    const level = { position: { x: 0, y: 1.3, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    // Thirty steady seconds at 60 Hz: plenty for a bearing.
    for (let i = 0; i < 30 * 60; i++) {
      seed.onFrame(level, true, clock.ms)
      clock.ms += 16
    }
    return seed.exportFields({ ...FIX, bearing: 90 }, new Date('2026-12-06T10:00:00Z')).geoSession?.bearing ?? null
  }
  assert.notEqual(walk('magnetic'), null, 'magnetic samples make a bearing')
  assert.equal(walk('true'), null, 'true samples are not taken: they would be turned by the declination twice')
})

// ─── The poll ───────────────────────────────────────────────────────────────

function fakeTimers() {
  const ticks: Array<() => void> = []
  let cleared = 0
  return {
    timers: { setInterval: (fn: () => void) => { ticks.push(fn); return ticks.length }, clearInterval: () => { cleared++ } },
    tick: () => { for (const fn of ticks) fn() },
    get cleared() { return cleared },
  }
}
const settle = () => new Promise((done) => setImmediate(done))

test('the poll hands every answer over, one call at a time, and stopping it tells the shell', async () => {
  const notes: Array<NativeHeadingSample | null> = []
  const calls: Array<{ stop?: boolean } | undefined> = []
  const answers: NativeHeadingAnswer[] = [{ available: false }, { available: true, trueHeading: 12, magneticHeading: 2, headingAccuracy: 8 }]
  const clock = fakeTimers()
  const stop = startNativeHeadingPoll({
    plugin: { heading: async (options) => { calls.push(options); return answers.shift() ?? { available: false } } },
    note: (sample) => notes.push(sample),
    timers: clock.timers,
  })
  clock.tick()
  assert.equal(calls.length, 1, 'no second call while the first is out')
  await settle()
  clock.tick()
  await settle()
  assert.deepEqual(notes, [null, { trueHeading: 12, magneticHeading: 2, headingAccuracy: 8 }])
  stop()
  assert.equal(clock.cleared, 1)
  assert.deepEqual(calls.at(-1), { stop: true })
  assert.equal(notes.at(-1), null, 'the last heading is dropped')
})

test('a shell without heading() is never asked, and one that refuses is not asked again', async () => {
  const clock = fakeTimers()
  let asked = 0
  startNativeHeadingPoll({ plugin: null, note: () => assert.fail('nothing to note'), timers: clock.timers })
  startNativeHeadingPoll({ plugin: {}, note: () => assert.fail('nothing to note'), timers: clock.timers })
  clock.tick()
  const notes: unknown[] = []
  startNativeHeadingPoll({ plugin: { heading: async () => { asked++; throw new Error('not implemented') } }, note: (s) => notes.push(s), timers: clock.timers })
  await settle()
  clock.tick()
  await settle()
  assert.equal(asked, 2, 'the first call, and the stop that follows it')
  assert.deepEqual(notes, [null])
  assert.equal(clock.cleared, 1)
  assert.equal(sampleFromAnswer({ available: true, trueHeading: 1 }), null, 'an answer with a field missing is no sample')
})

// ─── The export ─────────────────────────────────────────────────────────────

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then((buf) => { this.result = buf; this.onloadend?.() }, (err) => this.onerror?.(err))
  }
}

/** Stubs the browser parts the export reads, once for the test, and returns what each export sent. */
function exportRig(t: TestContext): (geoFix: GeoFix | undefined) => Promise<{ metadata: Record<string, unknown>, extras: Record<string, unknown> }> {
  stubGlobal(t, 'FileReader', NodeFileReader)
  let glb: Uint8Array | null = null
  let metadata: Record<string, unknown> | null = null
  stubGlobal(t, 'fetch', async (_url: string, init?: RequestInit) => {
    const body = init?.body as FormData | undefined
    const file = body?.get('file')
    if (file instanceof Blob) glb = new Uint8Array(await file.arrayBuffer())
    const part = body?.get('metadata')
    if (typeof part === 'string') metadata = JSON.parse(part) as Record<string, unknown>
    return new Response(JSON.stringify({ filename: 'stored.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const store = { sessionId: 'sess-north', detections: new Map(), currentRunDetections: () => new Map(), serverSessionOfThisRun: null } as unknown as DetectionStore
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, -1])
  const cloud = {
    count: 3,
    toFloat32Array: () => positions,
    boundingBox: () => ({ min: { x: 0, y: 0, z: -1 }, max: { x: 1, y: 0, z: 0 } }),
    estimateFloorY: () => 0,
  } as unknown as PointCloud
  const pose: Pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  return async (geoFix) => {
    glb = null
    metadata = null
    await exportToGLB({ store, pointCloud: cloud, poseHistory: [pose, pose], ...(geoFix ? { geoFix } : {}) }, { download: false, upload: true })
    assert.ok(glb && metadata, 'the upload carried a GLB and its sidecar')
    const bytes = glb as Uint8Array
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true)))) as { scenes?: Array<{ extras?: Record<string, unknown> }> }
    return { metadata: metadata as Record<string, unknown>, extras: json.scenes?.[0]?.extras ?? {} }
  }
}

const FIX: GeoFix = {
  lat: 51.5, lng: -0.12, accuracy: 5, altitudeM: null, bearing: 211, fixedAt: '2026-12-06T10:00:00.000Z',
  address: null, displayAddress: null, addressComponents: null,
}

test('the export says which north geoBearing counts from, in the sidecar and the GLB, and says nothing without a bearing', async (t) => {
  const exportFix = exportRig(t)
  const web = await exportFix({ ...FIX, bearingReference: 'magnetic' })
  assert.deepEqual([web.metadata['geoBearing'], web.metadata['geoBearingReference']], [211, 'magnetic'])
  assert.deepEqual([web.extras['geoBearing'], web.extras['geoBearingReference']], [211, 'magnetic'])

  const shell = await exportFix({ ...FIX, bearing: 224, bearingReference: 'true' })
  assert.deepEqual([shell.metadata['geoBearing'], shell.metadata['geoBearingReference']], [224, 'true'])
  assert.deepEqual([shell.extras['geoBearing'], shell.extras['geoBearingReference']], [224, 'true'])

  const older = await exportFix(FIX)
  assert.equal(older.metadata['geoBearingReference'], 'magnetic', 'a fix that says no north is from the web compass: magnetic')

  const none = await exportFix({ ...FIX, bearing: null, bearingReference: null })
  assert.equal(none.metadata['geoBearingReference'], null)
  const nofix = await exportFix(undefined)
  assert.ok('geoBearingReference' in nofix.metadata, 'the key is always there, as the other geo keys are')
  assert.equal(nofix.metadata['geoBearingReference'], null)
})

test('the scan contract lists geoBearingReference, with the two norths it may take', () => {
  const contract = JSON.parse(read('tests/fixtures/scan-contract/scan-sidecar.json')) as { fields: Record<string, string>, values: Record<string, string[]> }
  assert.equal(contract.fields['geoBearingReference'], 'string|null?')
  assert.deepEqual(contract.values['geoBearingReference'], ['magnetic', 'true'])
})

test('the server names the two norths with the same words as the phone, from a module it can compile (no DOM types)', () => {
  // src/geo/compass-heading.ts reads DOM types, so `npm run typecheck:server` refuses a server module that imports it,
  // even for a type; src/world/declination.ts has the same union for the server, as src/world/georef.ts does for a floor.
  const unionIn = (path: string) => read(path).match(/^export type NorthReference = (.+)$/m)?.[1]
  assert.equal(unionIn('src/geo/compass-heading.ts'), "'magnetic' | 'true'")
  assert.equal(unionIn('src/world/declination.ts'), unionIn('src/geo/compass-heading.ts'), 'one set of words on both sides')
  // A scan's GeoPose carries the sidecar's north as `bearingReference`, with the same two words and null for no bearing.
  assert.match(read('src/world/types.ts'), new RegExp(`^  bearingReference\\?: ${unionIn('src/geo/compass-heading.ts')!.replace(/\|/g, '\\|')} \\| null$`, 'm'))
  const imports = [...read('server/world/scan_locations.ts').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
  assert.ok(imports.includes('../../src/world/declination.ts'), 'the route names its north from the DOM-free module')
  assert.deepEqual(imports.filter((path) => path.includes('/src/geo/')), [], 'and imports nothing from src/geo')
})

// ─── The Memory push and the session summary ────────────────────────────────

/**
 * server/main.ts's own reader of a sidecar's place and heading, `geoPoseFromMeta`, as the server runs it: its source with the
 * types erased (server/main.ts serves at import, so a test cannot import it), over its own `asNumber` and `asString`.
 */
function serverGeoPoseFromMeta(): (meta: Record<string, unknown>) => GeoPose {
  const main = read('server/main.ts')
  const fn = (signature: string) => {
    const start = main.indexOf(signature)
    assert.ok(start >= 0, `server/main.ts has \`${signature}\``)
    return main.slice(start, main.indexOf('\n}\n', start) + 2)
  }
  const source = stripTypeScriptTypes([fn('function asNumber('), fn('function asString('), fn('function geoPoseFromMeta(')].join('\n'))
  return new Function(`${source}\nreturn geoPoseFromMeta`)() as (meta: Record<string, unknown>) => GeoPose
}

/** The `location` block of the event `pushScanToMemory` sends for a scan with `geoPose`, against a Memory of the test's. */
async function pushedLocation(t: TestContext, geoPose: GeoPose): Promise<Record<string, unknown>> {
  t.mock.method(console, 'warn', () => {})
  const cfg = configFromEnv((key) => ({ CI_SERVER_URL: 'https://memory.example.org/api', CI_SERVER_TOKEN: 'test-key' } as Record<string, string>)[key])
  const missing = async (): Promise<never> => { throw Object.assign(new Error('not here'), { code: 'ENOENT' }) }
  type SentEvents = { events: Array<{ payload: { location: Record<string, unknown> } }> }
  let sent: SentEvents | null = null
  const scan = { scanId: 'scan-north', filename: '1700000000_kitchen.glb', name: 'Kitchen', status: 'ready', geoPose } as unknown as ScanManifest
  await pushScanToMemory(cfg, scan, {
    scansDir: '/scans-of-the-test',
    readFile: missing,
    readTextFile: missing,
    statFile: missing,
    fetch: async (input, init) => {
      assert.equal(String(input), 'https://memory.example.org/api/v1/events', 'no file to upload: only the event is sent')
      sent = JSON.parse(String(init?.body)) as SentEvents
      return new Response(JSON.stringify({ ingested: 1, duplicate: 0, rejected: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })
  // Set in the fetch above, which TypeScript's flow analysis does not follow into: read it as either.
  const body = sent as SentEvents | null
  assert.ok(body, 'the event was sent')
  return body.events[0]!.payload.location
}

test('the Memory push says the north of the capture heading it sends, as the sidecar does: true from the shell, magnetic from the page and from a sidecar before the field', async (t) => {
  const geoPoseFromMeta = serverGeoPoseFromMeta()
  // A placeholder place the repo's tests use; the sidecars are the ones the export writes for each fix.
  const at = { geoLat: 47.6062, geoLng: -122.3321, geoAccuracy: 6 }
  const shellFix: GeoFix = { ...FIX, bearing: 224.5, bearingReference: 'true' }
  const pageFix: GeoFix = { ...FIX, bearing: 211, bearingReference: 'magnetic' }
  const shell = { ...at, geoBearing: shellFix.bearing, geoBearingReference: bearingReferenceOf(shellFix) }
  const page = { ...at, geoBearing: pageFix.bearing, geoBearingReference: bearingReferenceOf(pageFix) }
  const older = { ...at, geoBearing: 211 }
  const strange = { ...at, geoBearing: 211, geoBearingReference: 'grid' }
  const none = { ...at, geoBearing: null, geoBearingReference: null }

  // The scan's GeoPose carries the sidecar's north, read by the same rule the location route reads it with.
  for (const meta of [shell, page, older, strange, none]) {
    assert.equal(geoPoseFromMeta(meta).bearingReference, captureBearingReference(meta), JSON.stringify(meta))
  }
  const location = async (meta: Record<string, unknown>) => {
    const sent = await pushedLocation(t, geoPoseFromMeta(meta))
    return [sent['device_heading_at_export'], sent['northReference'], sent['bearing']]
  }
  assert.deepEqual(await location(shell), [224.5, 'true', 224.5], 'Core Location\'s heading in the iOS shell is from true north, and says so')
  assert.deepEqual(await location(page), [211, 'magnetic', 211], 'the page\'s compass is magnetic')
  assert.deepEqual(await location(older), [211, 'magnetic', 211], 'a sidecar from before the field is the web compass\'s: magnetic')
  assert.deepEqual(await location(strange), [211, 'magnetic', 211], 'a north it does not know is not taken for true')
  assert.deepEqual(await location(none), [null, 'magnetic', null], 'no heading, and the label it always had')
  // A pose stored before the field (a world file from an older build) names no north: magnetic.
  const stored: GeoPose = { lat: 47.6062, lng: -122.3321, altitudeM: null, bearing: 77, accuracyM: 6 }
  assert.deepEqual((await pushedLocation(t, stored))['northReference'], 'magnetic')
})

/** Runs the Markdown summary against stand-ins for the document and fetch, as wp-ar-run-consumers.test.ts does, and returns each text. */
function summaryRig(t: TestContext): (geoFix: GeoFix) => Promise<string> {
  let markdown: Blob | null = null
  stubGlobal(t, 'document', { createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) })
  stubGlobal(t, 'fetch', async () => new Response('{"filename":"s.md"}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => {
    markdown = blob
    return 'blob:summary'
  })
  t.mock.method(URL, 'revokeObjectURL', () => {})
  const pointCloud = { count: 0, boundingBox: () => null } as unknown as PointCloud
  return async (geoFix) => {
    markdown = null
    await exportSessionSummary({ store: new DetectionStore(), pointCloud, poseHistory: [], captureCount: 0, geoFix })
    assert.ok(markdown, 'the summary was written')
    return await (markdown as Blob).text()
  }
}

test('the session summary gives the compass bearing with the north the fix names: true from the shell, magnetic from the page', async (t) => {
  const summary = summaryRig(t)
  const row = (text: string) => text.split('\n').find((line) => line.startsWith('| Compass Bearing |'))
  assert.equal(row(await summary({ ...FIX, bearing: 224.6, bearingReference: 'true' })), '| Compass Bearing | 225° true |')
  assert.equal(row(await summary({ ...FIX, bearing: 211.4, bearingReference: 'magnetic' })), '| Compass Bearing | 211° magnetic |')
  assert.equal(row(await summary(FIX)), '| Compass Bearing | 211° magnetic |', 'a fix that names no north is the web compass\'s')
  assert.equal(row(await summary({ ...FIX, bearing: 359.7, bearingReference: 'true' })), '| Compass Bearing | 0° true |', '360 reads 0')
  assert.equal(row(await summary({ ...FIX, bearing: null, bearingReference: null })), undefined, 'no bearing, no row')
})

// ─── The shell and the page ─────────────────────────────────────────────────

test('the iOS plugin answers heading() with CLHeading as it is, and never asks for location permission itself', () => {
  const swift = read('mobile/ios/App/App/ScanARPlugin.swift')
  assert.ok(swift.includes('CAPPluginMethod(name: "heading"'), 'heading is registered')
  assert.match(swift, /@objc func heading\(_ call: CAPPluginCall\)/)
  for (const key of ['available', 'trueHeading', 'magneticHeading', 'headingAccuracy']) assert.ok(swift.includes(`"${key}"`), `sends ${key}`)
  const stream = swift.slice(swift.indexOf('final class HeadingStream'))
  assert.match(stream, /startUpdatingHeading\(\)/)
  assert.match(stream, /startUpdatingLocation\(\)/, 'trueHeading needs location updates on the same manager')
  assert.doesNotMatch(stream, /request\w*Authorization/, 'the page\'s geolocation prompt asks, not this')
  assert.match(read('src/ar/native-bridge.ts'), /heading\?\(options\?: \{ stop\?: boolean \}\): Promise<NativeHeadingAnswer>/)
})

test('the phone starts the poll with its geo tracking, and reads the frame heading in the device compass\'s north', () => {
  const main = read('src/main.ts')
  assert.match(main, /startNativeHeadingPoll\(\{ plugin: scanARPlugin\(\), note: \(sample\) => geoTracker\.noteNativeHeading\(sample\) \}\)/)
  // The camera no longer draws the device needle (wave 29, ticket 0007), but its fix keeps the north the frame heading
  // is read in, and the row in Developer tools names that north (origin_lifecycle.test.ts runs both).
  assert.match(main, /deviceNeedleFix = \{ lat: fix\.lat, lng: fix\.lng, bearing: fix\.bearing, bearingReference: fix\.bearingReference \?\? null \}/)
  assert.match(main, /showFrameHeading\(bearingDeg === null \? null : inFixNorth\(bearingDeg, deviceNeedleFix, new Date\(\)\)\)/)
  assert.match(main, /frameHeadingLine = shown === null \? null : bearingWithNorth\(shown\.deg, shown\.north\)/)
})

// ─── The two needles, from one north ────────────────────────────────────────

test('the frame heading is drawn from the north the device needle turns from: turned to true with the declination at the fix when that is true, as it was measured otherwise', () => {
  // A placeholder place the repo's tests use, where magnetic north lies about 15 degrees east of true north, on a day WMM2025 covers.
  const at = { lat: 47.6062, lng: -122.3321 }
  const day = new Date('2026-12-06T12:00:00.000Z')
  const declination = declinationDeg(at.lat, at.lng, 0, day).declinationDeg!
  assert.ok(declination > 14 && declination < 16, `the model's declination there: ${declination}`)
  // The iOS shell: the device needle is Core Location's heading from true north, so the page compass's magnetic frame heading
  // is turned to true, true = magnetic + declination, east positive.
  const shell = { ...at, bearing: 250, bearingReference: 'true' as const }
  const turned = inFixNorth(235, shell, day)
  assert.equal(turned.north, 'true')
  assert.ok(Math.abs(turned.deg - (235 + declination)) < 1e-9, `${turned.deg}`)
  const wrapped = inFixNorth(350, shell, day)
  assert.ok(Math.abs(wrapped.deg - (350 + declination - 360)) < 1e-9, 'folded into [0, 360)')

  // The device needle is magnetic (a browser, or Core Location without a declination): the frame heading is drawn as measured.
  assert.deepEqual(inFixNorth(235, { ...shell, bearingReference: 'magnetic' }, day), { deg: 235, north: 'magnetic' })
  assert.deepEqual(inFixNorth(235, { ...at, bearing: 250 }, day), { deg: 235, north: 'magnetic' }, 'a fix that names no north is magnetic')
  assert.deepEqual(inFixNorth(235, { ...shell, bearing: null }, day), { deg: 235, north: 'magnetic' }, 'no bearing, so no north to follow')
  assert.deepEqual(inFixNorth(235, null, day), { deg: 235, north: 'magnetic' }, 'no fix')

  // A true device needle where the model has no declination: the frame heading stays magnetic and says so, the one gap.
  assert.deepEqual(inFixNorth(235, shell, new Date('2030-01-02T00:00:00.000Z')), { deg: 235, north: 'magnetic' }, 'a day after WMM2025')
  assert.deepEqual(inFixNorth(235, { ...shell, lat: 86, lng: 160 }, day), { deg: 235, north: 'magnetic' }, 'NOAA\'s blackout zone (declination.test.ts)')
  assert.deepEqual(inFixNorth(235, { ...shell, lat: 0, lng: 0 }, day), { deg: 235, north: 'magnetic' }, '(0, 0) is no place')
})
