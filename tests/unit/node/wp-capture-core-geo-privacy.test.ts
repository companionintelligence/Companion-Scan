/**
 * Wave 14, ticket 0004 (F-08, client side; FN-048, FN-049, FN-050) and wave 32, ticket 0003: what leaves the device about
 * where it is.
 *
 *  - The phone looks up no address. When the Scan server has a lookup, the person is asked once whether the server may
 *    use it (src/geo/geocode-consent.ts, in the basemap's pattern through src/geo/consent.ts). The export carries the
 *    answer. A no is kept and never asked again. A server with no lookup is asked nothing.
 *  - GeoTracker.stop() takes its orientation listeners off the window, and a later start() puts them back.
 *  - The session summary's altitude row claims no datum, and its upload never sends a client-local `local-` id.
 *
 * Positions and addresses here are placeholders, not anywhere in particular. Nothing reaches a network or a sensor.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-capture-core-geo-privacy.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addressAnswer, GeoTracker, type GeoFix } from '../../../src/geo/geo-tracker.ts'
import {
  GEOCODE_CONSENT_CARD_ID,
  GEOCODE_CONSENT_NO,
  GEOCODE_CONSENT_YES,
  addressLookupHost,
  askOnPage,
  geocodeConsentText,
  OPENCAGE_HOST,
  pageGeocodeConsent,
  saveGeocodeAnswer,
  savedGeocodeAnswer,
  type GeocodeConsent,
} from '../../../src/geo/geocode-consent.ts'
import { readConsent, type ConsentStorage } from '../../../src/geo/consent.ts'
import { BASEMAP_CONSENT_KEY, GEOCODE_CONSENT_KEY } from '../../../src/shared/storage-keys.ts'
import { readAnswer, writeAnswer } from '../../../src/geo/basemap-layer.ts'
import { altitudeCell, summaryUploadForm } from '../../../src/export/summary.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8')

// ── Stand-ins ────────────────────────────────────────────────────────────────

/** A placeholder position: not a real place. */
const PLACE = { lat: 10.000001, lng: 20.000001 }
/** The two routes a server's lookup can take (server/gis/scan_address.ts). */
const THROUGH_HUB = { provider: 'opencage', via: 'companion-hub' } as const
const DIRECT = { provider: 'opencage', via: 'direct' } as const

interface Tracker {
  snapshot(): GeoFix | null
  addressLookupAnswer(): boolean | null
  setAddressLookup(lookup: typeof THROUGH_HUB | typeof DIRECT | null): void
  _applyPosition(pos: { coords: { latitude: number; longitude: number; accuracy: number; altitude: number | null }; timestamp: number }): GeoFix
  _askAboutAddresses(): Promise<boolean | null>
}

function at(lng = PLACE.lng) {
  return { coords: { latitude: PLACE.lat, longitude: lng, accuracy: 5, altitude: null }, timestamp: 1_700_000_000_000 }
}

/** Records every request instead of making it. Since wave 32 the phone makes none about an address. */
function requests(t: TestContext): string[] {
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    sent.push(String(input))
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })
  return sent
}

/** A fix arrives, as the watch hands it over: the position, then the question if there is one to ask. */
function fixAt(geo: Tracker, lng = PLACE.lng): Promise<boolean | null> {
  geo._applyPosition(at(lng))
  return geo._askAboutAddresses()
}

/** A consent whose question the test answers. */
function consent(saved: boolean | null, answer: () => Promise<boolean>): GeocodeConsent & { asked: number } {
  const c = {
    asked: 0,
    answer: () => saved,
    ask: async () => {
      c.asked += 1
      return answer()
    },
  }
  return c
}

function memoryStorage(initial: Record<string, string> = {}): ConsentStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

// ── The address question ────────────────────────────────────────────────────

test('a server with no lookup: nothing is asked, nothing is sent and the export carries no answer', async (t) => {
  const sent = requests(t)
  const c = consent(null, async () => true)
  const geo = new GeoTracker({ geocodeConsent: c }) as unknown as Tracker
  await fixAt(geo)
  await fixAt(geo, PLACE.lng + 0.01)
  assert.equal(c.asked, 0)
  assert.deepEqual(sent, [])
  assert.equal(geo.addressLookupAnswer(), null)
  assert.deepEqual(addressAnswer(geo), {}, 'no geoAddressLookup in the sidecar')
})

test('not asked yet: the person is asked once and a no is what the export carries', async (t) => {
  const sent = requests(t)
  const c = consent(null, async () => false)
  const geo = new GeoTracker({ geocodeConsent: c, addressLookup: THROUGH_HUB }) as unknown as Tracker
  await Promise.all([fixAt(geo), fixAt(geo, PLACE.lng + 0.00001)])
  await fixAt(geo, PLACE.lng + 0.01)
  assert.equal(c.asked, 1, 'one question, however many fixes')
  assert.deepEqual(sent, [])
  assert.equal(geo.snapshot()?.address, null, 'the scan keeps its coordinates and has no address')
  assert.deepEqual(addressAnswer(geo), { geoAddressLookup: false })
})

test('a yes is asked once and goes with the scan while the phone sends its position to no one', async (t) => {
  const sent = requests(t)
  const c = consent(null, async () => true)
  const geo = new GeoTracker({ geocodeConsent: c, addressLookup: THROUGH_HUB }) as unknown as Tracker
  await Promise.all([fixAt(geo), fixAt(geo, PLACE.lng + 0.01)])
  assert.equal(c.asked, 1)
  assert.deepEqual(sent, [], 'the server looks the address up after upload, not the phone')
  assert.equal(geo.snapshot()?.address, null, 'nothing names the fix on the phone')
  assert.deepEqual(addressAnswer(geo), { geoAddressLookup: true })
})

test('a saved answer is not asked again', async (t) => {
  requests(t)
  const yes = consent(true, async () => false)
  const geo = new GeoTracker({ geocodeConsent: yes, addressLookup: DIRECT }) as unknown as Tracker
  assert.equal(await fixAt(geo), true)
  assert.equal(yes.asked, 0)
  const no = consent(false, async () => true)
  const geo2 = new GeoTracker({ geocodeConsent: no, addressLookup: DIRECT }) as unknown as Tracker
  assert.equal(await fixAt(geo2), false)
  assert.equal(no.asked, 0)
})

test('a question that fails is a no for the page, and is not asked again on it', async (t) => {
  requests(t)
  const broken = consent(null, async () => { throw new Error('no page') })
  const geo = new GeoTracker({ geocodeConsent: broken, addressLookup: THROUGH_HUB }) as unknown as Tracker
  await fixAt(geo)
  await fixAt(geo, PLACE.lng + 0.01)
  assert.equal(broken.asked, 1)
  assert.equal(geo.addressLookupAnswer(), false)
})

test('the server\'s report arriving during a walk asks then and another route is another question', async (t) => {
  requests(t)
  let page: boolean | null = null
  const c = { asked: 0, answer: () => null, ask: async () => { c.asked += 1; return (page = true) } }
  const geo = new GeoTracker({ geocodeConsent: c }) as unknown as Tracker
  await fixAt(geo)
  assert.equal(c.asked, 0, 'no lookup known yet')
  geo.setAddressLookup(THROUGH_HUB)
  await geo._askAboutAddresses()
  assert.equal(c.asked, 1, 'asked as soon as the report says there is a lookup')
  assert.equal(page, true)
  geo.setAddressLookup(THROUGH_HUB)
  await geo._askAboutAddresses()
  assert.equal(c.asked, 1, 'the same route is not asked again')
  geo.setAddressLookup(DIRECT)
  await geo._askAboutAddresses()
  assert.equal(c.asked, 2, 'a yes to the Hub\'s route is not a yes to a direct one')
  geo.setAddressLookup(null)
  assert.equal(geo.addressLookupAnswer(), null)
})

test('with no stand-in and no page to ask on, the default sends nothing and keeps no answer', async (t) => {
  const sent = requests(t)
  const geo = new GeoTracker({ addressLookup: THROUGH_HUB }) as unknown as Tracker
  await fixAt(geo)
  assert.deepEqual(sent, [])
})

test('the tracker\'s source holds no geocoder address and makes no request', () => {
  const source = read('src/geo/geo-tracker.ts')
  assert.doesNotMatch(source, /nominatim\.openstreetmap\.org\/reverse|NOMINATIM_URL/)
  assert.doesNotMatch(source, /\bfetch\(/)
})

// ── The card, and the answer it keeps ───────────────────────────────────────

class FakeElement {
  id = ''
  textContent: string | null = null
  style = { cssText: '' }
  attributes = new Map<string, string>()
  children: FakeElement[] = []
  parent: FakeElement | null = null
  listeners = new Map<string, Array<() => void>>()
  readonly tag: string
  constructor(tag: string) {
    this.tag = tag
  }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value) }
  addEventListener(type: string, fn: () => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  append(...nodes: FakeElement[]): void { for (const n of nodes) this.appendChild(n) }
  appendChild(node: FakeElement): FakeElement { node.parent = this; this.children.push(node); return node }
  remove(): void {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((c) => c !== this)
    this.parent = null
  }
  click(): void { for (const fn of this.listeners.get('click') ?? []) fn() }
  text(): string { return [this.textContent ?? '', ...this.children.map((c) => c.text())].join(' ') }
  find(predicate: (e: FakeElement) => boolean): FakeElement | null {
    if (predicate(this)) return this
    for (const c of this.children) {
      const hit = c.find(predicate)
      if (hit) return hit
    }
    return null
  }
}

function fakeDocument() {
  const body = new FakeElement('body')
  return {
    body,
    createElement: (tag: string) => new FakeElement(tag) as unknown as HTMLElement,
    getElementById: (id: string) => body.find((e) => e.id === id),
  }
}

const cardOf = (doc: ReturnType<typeof fakeDocument>) => doc.body.find((e) => e.id === GEOCODE_CONSENT_CARD_ID)
const buttonOf = (doc: ReturnType<typeof fakeDocument>, label: string) => doc.body.find((e) => e.tag === 'button' && e.textContent === label)

test('the card names the route and what a no keeps; a yes is saved for that route and the card goes', async () => {
  const doc = fakeDocument()
  const storage = memoryStorage()
  const page = pageGeocodeConsent({ storage, document: doc })
  assert.equal(page.answer(THROUGH_HUB), null)
  const asked = page.ask(THROUGH_HUB)
  const card = cardOf(doc)
  assert.ok(card, 'the question is on the page')
  assert.equal(card.attributes.get('role'), 'dialog')
  assert.match(card.text(), /your Scan server sends your position, rounded to about 11 m, to OpenCage's address lookup through Companion's cloud/)
  assert.match(card.text(), /keeps its coordinates and has no address/)
  assert.equal(card.className, 'geo-consent-card')
  const rule = /^\.geo-consent-card \{([^}]*)\}/m.exec(read('public/styles/app.css'))?.[1] ?? ''
  assert.match(rule, /position: fixed/)
  assert.ok(Number(/z-index: (\d+)/.exec(rule)?.[1]) > 900, 'above every layer the scanner draws, the start screen included')
  buttonOf(doc, GEOCODE_CONSENT_YES)!.click()
  assert.equal(await asked, true)
  assert.equal(cardOf(doc), null)
  assert.deepEqual(readConsent(storage, GEOCODE_CONSENT_KEY), { host: addressLookupHost(THROUGH_HUB), allowed: true })
  assert.equal(page.answer(THROUGH_HUB), true)
  assert.equal(page.answer(DIRECT), null, 'an answer belongs to the route it named')
})

test('the card names the host for a server with its own key and an answer given to Nominatim is asked again', () => {
  assert.match(geocodeConsentText(DIRECT), new RegExp(`to OpenCage's address lookup \\(${OPENCAGE_HOST.replace(/\./g, '\\.')}\\)`))
  assert.doesNotMatch(geocodeConsentText(THROUGH_HUB), /opencagedata/, 'through the Hub the phone\'s server, not OpenCage, is who it talks to')
  const storage = memoryStorage({ [GEOCODE_CONSENT_KEY]: JSON.stringify({ host: 'nominatim.openstreetmap.org', allowed: true }) })
  const page = pageGeocodeConsent({ storage, document: null })
  assert.equal(page.answer(THROUGH_HUB), null, 'the old yes was for another host')
  assert.equal(page.answer(DIRECT), null)
})

test('a no is saved too, and a second question while the card is up waits for the same answer', async () => {
  const doc = fakeDocument()
  const storage = memoryStorage()
  const page = pageGeocodeConsent({ storage, document: doc })
  const first = page.ask(DIRECT)
  const second = askOnPage(doc as never, DIRECT)
  assert.equal(doc.body.children.length, 1, 'one card')
  buttonOf(doc, GEOCODE_CONSENT_NO)!.click()
  assert.equal(await first, false)
  assert.equal(await second, false)
  assert.equal(savedGeocodeAnswer(storage, addressLookupHost(DIRECT)), false)
})

test('concurrent direct and Hub lookups cannot share an answer on the same page', async () => {
  for (const [first, next] of [[DIRECT, THROUGH_HUB], [THROUGH_HUB, DIRECT]] as const) {
    const doc = fakeDocument()
    const page = pageGeocodeConsent({ storage: memoryStorage(), document: doc })
    const shown = page.ask(first)
    const queued = page.ask(next)
    const duplicate = page.ask(next)
    assert.equal(doc.body.children.length, 1)
    assert.ok(cardOf(doc)?.text().includes(geocodeConsentText(first)))
    buttonOf(doc, GEOCODE_CONSENT_YES)!.click()
    assert.equal(await shown, true)
    assert.equal(page.answer(next), null, 'the first yes must not authorize a different route')
    assert.equal(doc.body.children.length, 1)
    assert.ok(cardOf(doc)?.text().includes(geocodeConsentText(next)))
    buttonOf(doc, GEOCODE_CONSENT_NO)!.click()
    assert.equal(await queued, false)
    assert.equal(await duplicate, false)
    assert.equal(page.answer(next), false)
    assert.equal(cardOf(doc), null)
  }
})

test('changing route during the question asks about the current destination without another GPS fix', async () => {
  const doc = fakeDocument()
  const page = pageGeocodeConsent({ storage: memoryStorage(), document: doc })
  const geo = new GeoTracker({ geocodeConsent: page, addressLookup: DIRECT }) as unknown as Tracker
  geo._applyPosition(at())
  const shown = geo._askAboutAddresses()
  await Promise.resolve()
  geo.setAddressLookup(THROUGH_HUB)
  buttonOf(doc, GEOCODE_CONSENT_YES)!.click()
  await shown
  await Promise.resolve()
  assert.deepEqual(addressAnswer(geo), {})
  assert.ok(cardOf(doc)?.text().includes(geocodeConsentText(THROUGH_HUB)))
  buttonOf(doc, GEOCODE_CONSENT_NO)!.click()
  assert.equal(await geo._askAboutAddresses(), false)
  assert.deepEqual(addressAnswer(geo), { geoAddressLookup: false })
})

test('no page to ask on answers no and saves nothing; blocked storage reads as not asked', async () => {
  const storage = memoryStorage()
  const page = pageGeocodeConsent({ storage, document: null })
  assert.equal(await page.ask(THROUGH_HUB), false)
  assert.equal(storage.data.size, 0)
  const blocked: ConsentStorage = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  assert.equal(savedGeocodeAnswer(blocked, addressLookupHost(THROUGH_HUB)), null)
  saveGeocodeAnswer(blocked, addressLookupHost(THROUGH_HUB), true) // does not throw
})

test('the geocoder\'s answer and the basemap\'s live under their own keys, in one shape', () => {
  const storage = memoryStorage()
  writeAnswer(storage, { host: 'tiles.example', allowed: true })
  saveGeocodeAnswer(storage, addressLookupHost(THROUGH_HUB), false)
  assert.deepEqual(readAnswer(storage), { host: 'tiles.example', allowed: true })
  assert.deepEqual(readConsent(storage, BASEMAP_CONSENT_KEY), { host: 'tiles.example', allowed: true })
  assert.equal(savedGeocodeAnswer(storage, addressLookupHost(THROUGH_HUB)), false)
  assert.notEqual(GEOCODE_CONSENT_KEY, BASEMAP_CONSENT_KEY)
  assert.equal(GEOCODE_CONSENT_KEY, 'companion-scan-geocode-consent')
})

// ── stop() ───────────────────────────────────────────────────────────────────

test('stop() takes both orientation listeners off the window, and a later start() puts them back (FN-050)', async (t) => {
  const listening = new Map<string, Set<unknown>>()
  const stub = (name: string, value: unknown): void => {
    const had = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    t.after(() => {
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as Record<string, unknown>)[name]
    })
  }
  stub('window', {
    addEventListener: (type: string, fn: unknown) => { listening.set(type, new Set([...(listening.get(type) ?? []), fn])) },
    removeEventListener: (type: string, fn: unknown) => { listening.get(type)?.delete(fn) },
  })
  stub('sessionStorage', { getItem: () => null, setItem: () => {} })
  let cleared = 0
  stub('navigator', { geolocation: { watchPosition: (_ok: unknown, fail: (e: { message: string }) => void) => { fail({ message: 'none' }); return 7 }, clearWatch: () => { cleared += 1 } } })
  t.mock.method(console, 'warn', () => {})
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const geo = new GeoTracker({ geocodeConsent: consent(false, async () => false) })
  await geo.start()
  assert.equal(listening.get('deviceorientation')?.size, 1)
  assert.equal(listening.get('deviceorientationabsolute')?.size, 1)
  geo.stop()
  assert.equal(cleared, 1)
  assert.equal(listening.get('deviceorientation')?.size, 0, 'nothing reads the sensor for a stopped tracker')
  assert.equal(listening.get('deviceorientationabsolute')?.size, 0)
  await geo.start()
  assert.equal(listening.get('deviceorientation')?.size, 1, 'a restart has a compass again')
  assert.equal(listening.get('deviceorientationabsolute')?.size, 1)
})

// ── The summary ──────────────────────────────────────────────────────────────

test('the altitude row says the datum is not known, instead of "above sea level"', () => {
  const cell = altitudeCell(41.6)
  assert.match(cell, /^42 m, datum unknown/)
  assert.doesNotMatch(cell, /ASL/)
  assert.doesNotMatch(read('src/export/summary.ts'), /m ASL/)
})

test('the summary upload sends the session id only when the server minted it, and always sends the file', async () => {
  const local = summaryUploadForm('# s', 'scan-summary.md', 'local-0f9e8d7c-6b5a-4321-8765-0123456789ab')
  assert.equal(local.has('sessionId'), false, 'a client-local id names no server session')
  assert.equal((local.get('file') as File).name, 'scan-summary.md')
  assert.equal(await (local.get('file') as File).text(), '# s')
  const minted = summaryUploadForm('# s', 'scan-summary.md', 'sess-0f9e8d7c-6b5a-4321-8765-0123456789ab')
  assert.equal(minted.get('sessionId'), 'sess-0f9e8d7c-6b5a-4321-8765-0123456789ab')
  for (const none of [undefined, null, '', 'session-1787174216556']) {
    assert.equal(summaryUploadForm('# s', 'f.md', none).has('sessionId'), false, String(none))
  }
  assert.match(read('src/export/summary.ts'), /const form = summaryUploadForm\(content, filename, store\.sessionId\)/)
})
