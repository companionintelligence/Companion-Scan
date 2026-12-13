/**
 * A basemap the Scan server fetches for the pages (`proxiedFrom`, src/geo/tile-source.ts) on a map
 * (src/geo/basemap-layer.ts): the tiles are asked of the server, on its own origin, so the per-device
 * question about a third-party host is not asked, and the words name the provider the map comes from.
 * With sign-in on the server's tile route is behind its session guard, so a native shell's tiles carry
 * a URL token that is renewed while the map is open, and a browser page on another origin sends its
 * cookie (src/geo/tile-access.ts). A failed tile of the server's is asked for once more before it counts.
 * The server side is tests/unit/server/tile_proxy.test.ts.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-tiles.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { attachBasemap, TILE_RETRY_MS } from '../../../src/geo/basemap-layer.ts'
import { createTileAccess, TILE_TOKEN_KEY, TILE_TOKEN_SCOPE, type TileAccessEnv } from '../../../src/geo/tile-access.ts'
import { TILE_ERROR_RUN, type TileSample } from '../../../src/geo/tile-source.ts'
import type { UrlTokenLease } from '../../../src/shared/url-token.ts'

class FakeElement {
  tag: string
  children: FakeElement[] = []
  attributes = new Map<string, string>()
  className = ''
  /** The class list the status box sets its look with (public/styles/app.css), as tile_source.test.ts has it. */
  classList = {
    add: (...names: string[]) => { for (const n of names) if (!this.className.split(/\s+/).includes(n)) this.className = `${this.className} ${n}`.trim() },
  }
  textContent = ''
  type = ''
  constructor(tag: string) { this.tag = tag }
  setAttribute(name: string, value: string) { this.attributes.set(name, value) }
  addEventListener() { /* no events in these tests */ }
  appendChild(child: FakeElement) { this.children.push(child); return child }
  replaceChildren(...children: FakeElement[]) { this.children = children }
  remove() { /* the box leaving the map */ }
  words(): string { return [this.textContent, ...this.children.map((child) => child.words())].filter(Boolean).join(' | ') }
}

function fakeLeaflet() {
  const layers: Array<{ url: string; options: Record<string, unknown> }> = []
  const L = {
    tileLayer: (url: string, options: Record<string, unknown>) => {
      const layer = { url, options, addTo: () => layer, remove: () => undefined, on: () => layer }
      layers.push(layer)
      return layer
    },
    control: { attribution: () => ({ addTo: () => undefined }) },
    DomEvent: { disableClickPropagation: () => undefined },
  }
  return { L, layers }
}

function fakeMap() {
  const container = new FakeElement('div')
  return {
    container,
    options: { maxZoom: 21 },
    attributionControl: {},
    getContainer: () => container,
    getZoom: () => 18,
    getCenter: () => ({ lat: 51.5007, lng: -0.1246 }),
    whenReady: (fn: () => void) => fn(),
  }
}

/** A map tile: a different picture for each address. */
const mapTile = (url: string): TileSample => ({ status: 200, contentType: 'image/png', byteLength: 18_000, sha256: url.padEnd(64, '0').slice(0, 64), format: 'png', flat: false })

test('a basemap the Scan server fetches is drawn from the server\'s own address, with no question about the provider, and the words name the provider', async () => {
  const leaflet = fakeLeaflet()
  const map = fakeMap()
  const asked: string[] = []
  const stored: string[] = []
  const handle = attachBasemap({ L: leaflet.L as never, map: map as never }, {
    loadSettings: async () => ({
      basemap: { kind: 'raster', urlTemplate: '/map-tiles/{z}/{x}/{y}{r}', attribution: [{ text: 'Example Maps', href: 'https://maps.example.com/terms' }], maxZoom: 19, requiresKey: true, proxiedFrom: 'tiles.example.com' },
    }),
    fetchTile: async (url) => { asked.push(url); return mapTile(url) },
    storage: { getItem: () => null, setItem: (key) => { stored.push(key) } },
    ownOrigins: () => ['https://scan.example.org:5173'],
    serverUrl: (path) => `https://scan.example.org:5173${path}`,
    retina: () => true,
    document: { createElement: (tag: string) => new FakeElement(tag) } as never,
  })
  const status = await handle.settled()
  assert.deepEqual(status, { state: 'ready', host: 'tiles.example.com', checked: true })
  assert.equal(asked.length, 2, 'the check read two tiles')
  for (const url of asked) assert.match(url, /^https:\/\/scan\.example\.org:5173\/map-tiles\/18\/\d+\/\d+@2x$/, 'from the Scan server, never the provider')
  assert.equal(leaflet.layers.length, 1)
  assert.equal(leaflet.layers[0]!.url, 'https://scan.example.org:5173/map-tiles/{z}/{x}/{y}{r}', 'the layer keeps the placeholders for Leaflet to fill')
  assert.equal(leaflet.layers[0]!.options.maxNativeZoom, 19)
  assert.match(String(leaflet.layers[0]!.options.attribution), /Example Maps/, 'the provider\'s credit is on the map')
  assert.deepEqual(stored, [], 'no answer was asked for or kept: the provider never sees this device')
  assert.match(map.container.children[0]!.words(), /Map tiles from tiles\.example\.com/)
  handle.dispose()
})

test('a server that says it proxies may name only its own tile path: anything else is a setting that is not valid, and nothing is asked', async () => {
  const leaflet = fakeLeaflet()
  const map = fakeMap()
  const asked: string[] = []
  const handle = attachBasemap({ L: leaflet.L as never, map: map as never }, {
    loadSettings: async () => ({
      basemap: { kind: 'raster', urlTemplate: 'https://elsewhere.example.net/{z}/{x}/{y}.png', attribution: [{ text: 'Example Maps', href: 'https://maps.example.com/terms' }], proxiedFrom: 'tiles.example.com' },
    }),
    fetchTile: async (url) => { asked.push(url); return mapTile(url) },
    storage: null,
    ownOrigins: () => ['https://scan.example.org:5173'],
    serverUrl: (path) => `https://scan.example.org:5173${path}`,
    retina: () => false,
    document: { createElement: (tag: string) => new FakeElement(tag) } as never,
  })
  assert.deepEqual(await handle.settled(), { state: 'misconfigured', problem: 'bad-template' })
  assert.deepEqual(asked, [])
  assert.deepEqual(leaflet.layers, [])
  handle.dispose()
})

// ── Tiles behind the server's sign-in (src/geo/tile-access.ts) ─────────────────────────────────

/** A clock and its timers, run by hand: `advance` moves the clock and runs what fell due; `skip` moves it and runs nothing. */
function fakeClock() {
  let now = Date.parse('2026-12-05T12:00:00Z')
  let ids = 0
  const timers: Array<{ id: number; at: number; run: () => void }> = []
  return {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const id = ++ids
      timers.push({ id, at: now + ms, run })
      return id
    },
    clearTimer: (timer: unknown) => {
      const at = timers.findIndex((t) => t.id === timer)
      if (at >= 0) timers.splice(at, 1)
    },
    advance(ms: number) {
      now += ms
      for (const due of timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)) {
        timers.splice(timers.indexOf(due), 1)
        due.run()
      }
    },
    skip(ms: number) { now += ms },
    pending: () => timers.length,
  }
}

/** Lets the work a call started without awaiting it run on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A shell page whose server hands out tok-1, tok-2, … for five minutes each, to be asked again half a minute before they lapse. */
function shellEnv(clock: ReturnType<typeof fakeClock>) {
  const asked: string[] = []
  const answers = {
    next: (n: number): UrlTokenLease | null => ({ token: `tok-${n}`, renewAt: clock.now() + 270_000 }),
  }
  const env: TileAccessEnv = {
    nativeShell: () => true,
    pageOrigin: () => 'capacitor://localhost',
    lease: async (scope) => {
      asked.push(scope)
      return answers.next(asked.length)
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  }
  return { env, asked, answers }
}

const PROXIED = { urlTemplate: 'https://scan.example.org/map-tiles/{z}/{x}/{y}{r}', proxiedFrom: 'tiles.example.com' }

test('in a shell a proxied tile carries a URL token for /map-tiles/, asked for once and renewed before it lapses while the map is open', async () => {
  const clock = fakeClock()
  const { env, asked, answers } = shellEnv(clock)
  const access = createTileAccess(PROXIED, env)
  assert.equal(access.tokened, true)
  assert.equal(access.crossOrigin, 'anonymous', 'the token is the credential: the image asks for no cookie')
  assert.equal(access.credentials, 'same-origin')
  assert.equal(access.template, `https://scan.example.org/map-tiles/{z}/{x}/{y}{r}{${TILE_TOKEN_KEY}}`)
  await access.ready()
  assert.deepEqual(asked, [TILE_TOKEN_SCOPE], 'one token, for the folder: it covers every tile (urlTokenCovers)')
  assert.equal(TILE_TOKEN_SCOPE, '/map-tiles/')
  assert.equal(access.sign('https://scan.example.org/map-tiles/3/1/2'), 'https://scan.example.org/map-tiles/3/1/2?token=tok-1')
  assert.equal(access.tokenQuery(), '?token=tok-1')
  assert.equal(asked.length, 1, 'handed out again while it has time left')

  // Renewed at the time the lease named, by a timer: the next tile carries the new token, and an address made with the old one takes it.
  clock.advance(269_000)
  await settle()
  assert.equal(asked.length, 1)
  clock.advance(1_000)
  await settle()
  assert.equal(asked.length, 2)
  assert.equal(access.tokenQuery(), '?token=tok-2')
  assert.equal(access.sign('https://scan.example.org/map-tiles/3/1/2?token=tok-1'), 'https://scan.example.org/map-tiles/3/1/2?token=tok-2')

  // A renewal that gets nothing keeps the token held, which may have time left, and is tried again 15 s later.
  answers.next = () => null
  clock.advance(270_000)
  await settle()
  assert.equal(asked.length, 3)
  assert.equal(access.tokenQuery(), '?token=tok-2')
  clock.advance(14_000)
  await settle()
  assert.equal(asked.length, 3)
  answers.next = (n) => ({ token: `tok-${n}`, renewAt: clock.now() + 270_000 })
  clock.advance(1_000)
  await settle()
  assert.equal(asked.length, 4)
  assert.equal(access.tokenQuery(), '?token=tok-4')

  // Once its layer is gone nothing more is asked.
  access.dispose()
  assert.equal(clock.pending(), 0)
  clock.advance(600_000)
  await settle()
  assert.equal(asked.length, 4)
})

test('a renewal timer that a sleeping tab let slip is not waited for, and a token of a few seconds is not asked for in a loop', async () => {
  const clock = fakeClock()
  const { env, asked } = shellEnv(clock)
  const access = createTileAccess(PROXIED, env)
  await access.ready()
  // The tab slept past the renewal: its timer has not run. The first tile asked for after that asks at once.
  clock.skip(400_000)
  assert.equal(access.tokenQuery(), '?token=tok-1', 'the tile in hand goes with what is held')
  await settle()
  assert.equal(asked.length, 2)
  assert.equal(access.tokenQuery(), '?token=tok-2')
  access.dispose()

  // A session about to end gives a token already due for renewal: asked again no sooner than 5 s on.
  const short = fakeClock()
  const page = shellEnv(short)
  page.answers.next = (n) => ({ token: `short-${n}`, renewAt: short.now() - 1 })
  const quick = createTileAccess(PROXIED, page.env)
  await quick.ready()
  for (let i = 0; i < 5; i++) quick.tokenQuery()
  await settle()
  assert.equal(page.asked.length, 1)
  short.advance(4_999)
  await settle()
  assert.equal(page.asked.length, 1)
  short.advance(1)
  await settle()
  assert.equal(page.asked.length, 2)
  quick.dispose()
})

test('a shell that can get no token (sign-in off, or none offered) puts none in its tile addresses, and asks again only as tiles need one', async () => {
  const clock = fakeClock()
  const { env, asked, answers } = shellEnv(clock)
  answers.next = () => null
  const access = createTileAccess(PROXIED, env)
  await access.ready()
  assert.equal(access.tokenQuery(), '')
  assert.equal(access.sign('https://scan.example.org/map-tiles/3/1/2'), 'https://scan.example.org/map-tiles/3/1/2')
  assert.equal(clock.pending(), 0, 'no timer keeps asking a server that offers none')
  clock.skip(15_000)
  access.tokenQuery()
  await settle()
  assert.equal(asked.length, 2, 'a tile 15 s on asks again: a sign-in meanwhile is taken up')
})

test('in a browser the tiles carry the session cookie as the page\'s other requests do: credentialed CORS on another origin, nothing added on its own', () => {
  const clock = fakeClock()
  const browser = (pageOrigin: string): TileAccessEnv => ({
    nativeShell: () => false,
    pageOrigin: () => pageOrigin,
    lease: async () => { throw new Error('a browser asks for no URL token') },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  })
  const own = createTileAccess(PROXIED, browser('https://scan.example.org'))
  assert.deepEqual([own.crossOrigin, own.credentials, own.tokened, own.template], ['anonymous', 'same-origin', false, PROXIED.urlTemplate])
  const other = createTileAccess(PROXIED, browser('https://app.example.org'))
  assert.deepEqual([other.crossOrigin, other.credentials, other.tokened, other.template], ['use-credentials', 'include', false, PROXIED.urlTemplate])
  assert.equal(other.sign('https://scan.example.org/map-tiles/3/1/2'), 'https://scan.example.org/map-tiles/3/1/2')
  // A third-party host is never sent a cookie or a token, in a browser or a shell.
  const thirdParty = { urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png' }
  for (const env of [browser('https://app.example.org'), shellEnv(clock).env]) {
    const access = createTileAccess(thirdParty, env)
    assert.deepEqual([access.crossOrigin, access.credentials, access.tokened, access.template], ['anonymous', 'same-origin', false, thirdParty.urlTemplate])
  }
  assert.equal(clock.pending(), 0)
})

/**
 * Leaflet's own template fill (leaflet/src/core/Util.js), which reads `window` as it loads. Leaflet ships no types for its
 * source files, so the module is named through a variable: the compiler then takes its shape from the cast below.
 */
async function leafletTemplate(): Promise<(url: string, data: Record<string, unknown>) => string> {
  const page = globalThis as { window?: unknown }
  page.window ??= globalThis
  const source = 'leaflet/src/core/Util.js'
  const util = await import(source) as { template: (url: string, data: Record<string, unknown>) => string }
  return util.template
}

interface EventedLayer {
  url: string
  options: Record<string, unknown>
  removed: boolean
  addTo(): EventedLayer
  remove(): void
  on(type: string, listener: (event?: unknown) => void): EventedLayer
  fire(type: string, event?: unknown): void
}

/** Leaflet with layers that take listeners, as Leaflet's Evented does. */
function eventedLeaflet() {
  const layers: EventedLayer[] = []
  const L = {
    tileLayer: (url: string, options: Record<string, unknown>) => {
      const listeners = new Map<string, Array<(event?: unknown) => void>>()
      const layer: EventedLayer = {
        url,
        options,
        removed: false,
        addTo: () => layer,
        remove: () => { layer.removed = true },
        on: (type, listener) => { listeners.set(type, [...(listeners.get(type) ?? []), listener]); return layer },
        fire: (type, event) => { for (const listener of listeners.get(type) ?? []) listener(event) },
      }
      layers.push(layer)
      return layer
    },
    control: { attribution: () => ({ addTo: () => undefined }) },
    DomEvent: { disableClickPropagation: () => undefined },
  }
  return { L, layers }
}

/** The basemap of a server that fetches its tiles, attached in a shell whose server hands out tokens on `clock`. */
async function attachInShell(clock: ReturnType<typeof fakeClock>, tile: (url: string) => TileSample = mapTile) {
  const leaflet = eventedLeaflet()
  const map = fakeMap()
  const shell = shellEnv(clock)
  const checks: Array<{ url: string; credentials: RequestCredentials }> = []
  const later: Array<{ run: () => void; ms: number }> = []
  const handle = attachBasemap({ L: leaflet.L as never, map: map as never }, {
    loadSettings: async () => ({
      basemap: { kind: 'raster', urlTemplate: '/map-tiles/{z}/{x}/{y}', attribution: [{ text: 'Example Maps', href: 'https://maps.example.com/terms' }], maxZoom: 19, proxiedFrom: 'tiles.example.com' },
    }),
    fetchTile: async (url, credentials) => { checks.push({ url, credentials }); return tile(url) },
    storage: null,
    ownOrigins: () => ['https://scan.example.org'],
    serverUrl: (path) => `https://scan.example.org${path}`,
    tileAccess: (config) => createTileAccess(config, shell.env),
    later: (run, ms) => { later.push({ run, ms }) },
    retina: () => false,
    document: { createElement: (tag: string) => new FakeElement(tag) } as never,
  })
  const status = await handle.settled()
  return { handle, status, leaflet, map, shell, checks, later }
}

test('in a shell the check and every tile the layer asks for carry the token the page holds then; the check sends no cookie', async () => {
  const clock = fakeClock()
  const { handle, status, leaflet, shell, checks } = await attachInShell(clock)
  assert.deepEqual(status, { state: 'ready', host: 'tiles.example.com', checked: true })
  assert.equal(checks.length, 2)
  for (const { url, credentials } of checks) {
    assert.match(url, /^https:\/\/scan\.example\.org\/map-tiles\/18\/\d+\/\d+\?token=tok-1$/, 'the check reads the tiles as the layer will')
    assert.equal(credentials, 'same-origin')
  }
  const layer = leaflet.layers[0]!
  assert.equal(layer.url, `https://scan.example.org/map-tiles/{z}/{x}/{y}{${TILE_TOKEN_KEY}}`)
  assert.equal(layer.options.crossOrigin, 'anonymous')
  // Leaflet calls the option for each tile it makes: before the renewal the token held then, after it the new one.
  const fill = await leafletTemplate()
  const at = { z: 18, x: 130_981, y: 87_158 }
  assert.equal(fill(layer.url, { ...at, ...layer.options }), 'https://scan.example.org/map-tiles/18/130981/87158?token=tok-1')
  clock.advance(270_000)
  await settle()
  assert.equal(fill(layer.url, { ...at, ...layer.options }), 'https://scan.example.org/map-tiles/18/130981/87158?token=tok-2')
  assert.equal(shell.asked.length, 2)

  // The map closed: the renewals stop with its layer.
  handle.dispose()
  assert.equal(layer.removed, true)
  assert.equal(clock.pending(), 0)
})

test('a check the server refuses leaves no token being renewed: nothing is drawn, and nothing is asked until the person checks again', async () => {
  const clock = fakeClock()
  const refused = (): TileSample => ({ status: 401, contentType: 'application/json', byteLength: 60, sha256: null, format: null, flat: null })
  const { handle, status, leaflet } = await attachInShell(clock, refused)
  assert.equal(status.state, 'provider-problem')
  assert.deepEqual(leaflet.layers, [])
  assert.equal(clock.pending(), 0)
  handle.dispose()
})

test('a failed tile of the Scan server\'s is asked for once more, with the token held then, before it counts towards "stopped loading"', async () => {
  const clock = fakeClock()
  const { handle, leaflet, later } = await attachInShell(clock)
  const layer = leaflet.layers[0]!
  const image = (n: number) => ({ src: `https://scan.example.org/map-tiles/18/${n}/7?token=tok-1`, isConnected: true })
  const tiles = Array.from({ length: TILE_ERROR_RUN }, (_, n) => image(n))
  // A burst of failures (the server's fetch budget spent): each is put back for one retry, and none is counted.
  for (const tile of tiles) layer.fire('tileerror', { tile })
  assert.equal(handle.status().state, 'ready')
  assert.deepEqual(later.map((entry) => entry.ms), tiles.map(() => TILE_RETRY_MS))

  // Meanwhile the token was renewed, and one tile was panned off the map.
  clock.advance(270_000)
  await settle()
  tiles[2]!.isConnected = false
  for (const entry of later) entry.run()
  assert.equal(tiles[0]!.src, 'https://scan.example.org/map-tiles/18/0/7?token=tok-2', 'the same tile, with the token held now')
  assert.equal(tiles[1]!.src, 'https://scan.example.org/map-tiles/18/1/7?token=tok-2')
  assert.equal(tiles[2]!.src, 'https://scan.example.org/map-tiles/18/2/7?token=tok-1', 'a tile no longer on the map is not asked for')

  // A retry that fails too is counted; TILE_ERROR_RUN of them in a row is a provider problem, and a tile that loads clears it.
  for (const tile of tiles) layer.fire('tileerror', { tile })
  assert.equal(later.length, TILE_ERROR_RUN, 'no second retry')
  assert.equal(handle.status().state, 'provider-problem')
  layer.fire('tileload')
  assert.equal(handle.status().state, 'ready')
  handle.dispose()
})
