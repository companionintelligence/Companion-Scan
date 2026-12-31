/**
 * The Scan server's tile proxy (G3 of the 2026-12-04 geo review): `"proxy": true` in MAP_TILE_SOURCE
 * (src/geo/tile-source.ts, `basemapFromEnv` and `tileProxyFromEnv`) and `GET /map-tiles/:z/:x/:y`
 * (server/gis/tile_proxy.ts), run in process over a fake provider, a fake clock and a disk held in memory.
 *
 * What is held here is what the Compass GIS proxy plan asks of a tile route: the provider's address
 * comes from the setting and never from the request, nothing of the visitor's request reaches the
 * provider, the provider's cache headers are followed, nothing is fetched that was not asked for,
 * and OpenStreetMap's own tile servers are not proxied.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { Hono, type MiddlewareHandler } from 'hono'
import {
  cacheLifetimeS,
  parseTileRequest,
  registerTileProxyRoutes,
  TILE_BUDGET_BURST,
  TILE_BUDGET_MAX_WAIT_MS,
  TILE_BUDGET_PER_SECOND,
  TILE_CACHE_DEFAULT_TTL_S,
  TILE_CACHE_MAX_TTL_S,
  TILE_PROXY_USER_AGENT,
  type TileCacheStore,
} from '../../../server/gis/tile_proxy.ts'
import {
  basemapFromEnv,
  type BasemapConfig,
  normalizeBasemap,
  tileProxyFromEnv,
} from '../../../src/geo/tile-source.ts'
import { configFromEnv, requireScanSession, signSession, signUrlToken } from '../../../server/portal_auth.ts'

const CREDIT = [{ text: 'Example Maps', href: 'https://maps.example.com/terms' }]
const KEYED = 'https://tiles.example.com/v1/{z}/{x}/{y}{r}.png?key=not-a-real-key'
const PLAIN = 'https://tiles.example.com/{z}/{x}/{y}.png'

const envOf = (value: unknown) => (name: string) => (name === 'MAP_TILE_SOURCE' ? JSON.stringify(value) : undefined)

/** A PNG's signature, then bytes that make each tile's picture its own. */
function png(seed: number, length = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (let i = 8; i < length; i++) bytes[i] = (seed * 31 + i) & 0xff
  return bytes
}

function memoryStore(): TileCacheStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  return {
    files,
    list: async () => [...files].map(([name, bytes]) => ({ name, bytes: bytes.byteLength })),
    read: async (name) => files.get(name) ?? null,
    write: async (name, bytes) => { files.set(name, new Uint8Array(bytes)) },
    remove: async (name) => { files.delete(name) },
  }
}

interface Call { url: string; init: RequestInit }

/** A provider that answers every tile with `answer(url)`, and records what it was sent. */
function provider(answer: (url: string) => Response | Promise<Response>) {
  const calls: Call[] = []
  return {
    calls,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return await answer(url)
    },
  }
}

/** A different picture for each address, as a real map has. */
const seedOf = (url: string) => [...url].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7)
const tileAnswer = (url: string, headers: Record<string, string> = { 'cache-control': 'max-age=86400' }) =>
  new Response(png(seedOf(url)), { status: 200, headers: { 'content-type': 'image/png', ...headers } })

function proxyApp(options: {
  upstream?: BasemapConfig
  answer?: (url: string) => Response | Promise<Response>
  store?: TileCacheStore | null
  clock?: { now: number }
  maxCacheBytes?: number
  /** The session guard, mounted in front of the route as server/main.ts mounts it once sign-in is on. */
  guard?: MiddlewareHandler
  /** A request's wait for its turn in the budget. */
  sleep?: (ms: number) => Promise<void>
} = {}) {
  const app = new Hono()
  if (options.guard) {
    app.use('/map-tiles', options.guard)
    app.use('/map-tiles/*', options.guard)
  }
  const upstream = options.upstream ?? tileProxyFromEnv(envOf({ urlTemplate: KEYED, attribution: CREDIT, maxZoom: 19, proxy: true }))!
  const fake = provider(options.answer ?? ((url) => tileAnswer(url)))
  const clock = options.clock ?? { now: Date.parse('2026-12-05T12:00:00Z') }
  const store = options.store === undefined ? memoryStore() : options.store
  const logged: string[] = []
  registerTileProxyRoutes(app, { upstream, fetch: fake.fetch, store, now: () => clock.now, sleep: options.sleep, maxCacheBytes: options.maxCacheBytes, log: (line) => logged.push(line) })
  return { app, calls: fake.calls, clock, store, logged }
}

test('with "proxy": true the pages are told the server\'s own path and the provider\'s host, and the server alone reads the address and its key', () => {
  const env = envOf({ urlTemplate: KEYED, attribution: CREDIT, maxZoom: 19, proxy: true })
  const view = basemapFromEnv(env)
  assertEquals(view, { kind: 'raster', urlTemplate: '/map-tiles/{z}/{x}/{y}{r}', attribution: CREDIT, maxZoom: 19, requiresKey: true, proxiedFrom: 'tiles.example.com' })
  assertFalse(JSON.stringify(view).includes('not-a-real-key'), 'the key never reaches a page')
  // What a page reads back from /capabilities is the same basemap: the check both ends share accepts it as it is.
  assertEquals(normalizeBasemap(JSON.parse(JSON.stringify(view))), view)
  assertEquals(tileProxyFromEnv(env)?.urlTemplate, KEYED)
  // A provider with no {r}: the pages never ask for a retina tile the provider does not have.
  assertEquals(basemapFromEnv(envOf({ urlTemplate: PLAIN, attribution: CREDIT, proxy: true })).urlTemplate, '/map-tiles/{z}/{x}/{y}')

  // Without the proxy nothing changes: the pages fetch from the provider, and the server has nothing to proxy.
  const direct = envOf({ urlTemplate: PLAIN, attribution: CREDIT })
  assertEquals(basemapFromEnv(direct).urlTemplate, PLAIN)
  assertEquals(basemapFromEnv(direct).proxiedFrom, undefined)
  assertEquals(tileProxyFromEnv(direct), null)
  assertEquals(tileProxyFromEnv(envOf({ urlTemplate: PLAIN, attribution: CREDIT, proxy: false })), null)
})

test('OpenStreetMap\'s own tile servers are not proxied, and a setting that is not this server\'s to write is refused', () => {
  for (const host of ['tile.openstreetmap.org', 'a.tile.openstreetmap.org', 'TILE.OpenStreetMap.org', 'tile.osm.org']) {
    const env = envOf({ urlTemplate: `https://${host}/{z}/{x}/{y}.png`, attribution: [{ text: '© OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' }], proxy: true })
    assertEquals(basemapFromEnv(env).problem, 'proxy-not-allowed', host)
    assertEquals(basemapFromEnv(env).kind, 'none', host)
    assertEquals(tileProxyFromEnv(env), null, host)
  }
  // The same host fetched by the pages themselves is the setting it always was: the OSMF policy is written for that.
  assertEquals(basemapFromEnv(envOf({ urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: CREDIT })).kind, 'raster')
  // A host that merely ends in the name is someone else's.
  assertEquals(basemapFromEnv(envOf({ urlTemplate: 'https://maptile.openstreetmap.org.example.com/{z}/{x}/{y}.png', attribution: CREDIT, proxy: true })).proxiedFrom, 'maptile.openstreetmap.org.example.com')

  assertEquals(basemapFromEnv(envOf({ urlTemplate: PLAIN, attribution: CREDIT, proxy: 'yes' })).problem, 'invalid')
  assertEquals(basemapFromEnv(envOf({ urlTemplate: '/map-tiles/{z}/{x}/{y}', attribution: CREDIT, proxiedFrom: 'tiles.example.com' })).problem, 'invalid')
  // A server's answer that says it proxies names its own path and nothing else, so it cannot point a page at another host.
  assertEquals(normalizeBasemap({ urlTemplate: PLAIN, attribution: CREDIT, proxiedFrom: 'tiles.example.com' }).problem, 'bad-template')
  assertEquals(normalizeBasemap({ urlTemplate: '/elsewhere/{z}/{x}/{y}', attribution: CREDIT, proxiedFrom: 'tiles.example.com' }).problem, 'bad-template')
  assertEquals(normalizeBasemap({ urlTemplate: '/map-tiles/{z}/{x}/{y}', attribution: CREDIT, proxiedFrom: 'tiles.example.com/path' }).problem, 'invalid')
})

test('a tile is fetched from the setting\'s address with this server\'s User-Agent and nothing of the visitor\'s request, then served from the cache', async () => {
  const { app, calls } = proxyApp()
  const first = await app.request('/map-tiles/16/32744/21792@2x', {
    headers: { Cookie: 'cscan_session=abc', Authorization: 'Bearer abc', Referer: 'https://scan.example.org:5173/editor', 'X-Forwarded-For': '192.0.2.7', 'User-Agent': 'Visitor/1.0' },
  })
  assertEquals(first.status, 200)
  assertEquals(first.headers.get('content-type'), 'image/png')
  assertEquals(first.headers.get('x-tile-cache'), 'miss')
  assertEquals(first.headers.get('cache-control'), 'private, max-age=86400')
  assertEquals(first.headers.get('x-content-type-options'), 'nosniff')
  assertEquals(calls.length, 1)
  assertEquals(calls[0]!.url, 'https://tiles.example.com/v1/16/32744/21792@2x.png?key=not-a-real-key')
  // Exactly two headers go to the provider, and neither is the visitor's.
  assertEquals(Object.fromEntries(new Headers(calls[0]!.init.headers)), { 'user-agent': TILE_PROXY_USER_AGENT, accept: 'image/png,image/jpeg,image/webp;q=0.9' })
  assertEquals(calls[0]!.init.redirect, 'error', 'a provider cannot send this server somewhere else')
  assertEquals(calls[0]!.init.credentials, undefined)

  const again = await app.request('/map-tiles/16/32744/21792@2x')
  assertEquals(again.status, 200)
  assertEquals(again.headers.get('x-tile-cache'), 'hit')
  assertEquals(new Uint8Array(await again.arrayBuffer()), new Uint8Array(await first.arrayBuffer()))
  assertEquals(calls.length, 1, 'the second request did not reach the provider')
})

test('only a tile the provider can have is asked for: the zoom, column and row are checked, and @2x only where the address has {r}', async () => {
  const { app, calls } = proxyApp()
  for (const path of ['/map-tiles/20/0/0', '/map-tiles/2/4/0', '/map-tiles/2/0/4', '/map-tiles/a/0/0', '/map-tiles/1/0/0.png', '/map-tiles/1/0/0@3x', '/map-tiles/1/-1/0', '/map-tiles/01x/0/0']) {
    const response = await app.request(path)
    assertEquals(response.status, 404, path)
  }
  assertEquals(calls.length, 0, 'none of them reached the provider')

  const plain = tileProxyFromEnv(envOf({ urlTemplate: PLAIN, attribution: CREDIT, maxZoom: 3, proxy: true }))!
  assertEquals(parseTileRequest('3', '7', '7', plain), { z: 3, x: 7, y: 7, retina: false })
  assertEquals(parseTileRequest('3', '7', '7@2x', plain), null, 'the provider has no retina tiles')
  assertEquals(parseTileRequest('4', '0', '0', plain), null, 'deeper than the provider serves: the map enlarges its deepest tiles instead')
})

test('requests for one tile at once share one fetch', async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const { app, calls } = proxyApp({ answer: async (url) => { await gate; return tileAnswer(url) } })
  const both = Promise.all([app.request('/map-tiles/5/3/4'), app.request('/map-tiles/5/3/4')])
  await new Promise((resolve) => setTimeout(resolve, 10))
  release()
  const [one, two] = await both
  assertEquals([one.status, two.status], [200, 200])
  assertEquals([one.headers.get('x-tile-cache'), two.headers.get('x-tile-cache')].sort(), ['coalesced', 'miss'])
  assertEquals(calls.length, 1)
})

test('what the provider answers is what the page is told, and a refusal or a page that is not a tile is never kept', async () => {
  let status = 403
  let body: BodyInit = 'Forbidden'
  let contentType = 'text/plain'
  const { app, calls, store } = proxyApp({ answer: () => new Response(body, { status, headers: { 'content-type': contentType } }) })
  assertEquals((await app.request('/map-tiles/4/1/1')).status, 403)
  status = 451
  assertEquals((await app.request('/map-tiles/4/1/1')).status, 451)
  status = 404
  assertEquals((await app.request('/map-tiles/4/1/1')).status, 404)
  status = 500
  const failed = await app.request('/map-tiles/4/1/1')
  assertEquals(failed.status, 502)
  assertMatch(((await failed.json()) as { error: string }).error, /HTTP 500/)
  // A captive portal's page, with a 200.
  status = 200
  body = '<html>Sign in to the Wi-Fi</html>'
  contentType = 'text/html'
  assertEquals((await app.request('/map-tiles/4/1/1')).status, 502)
  assertEquals(calls.length, 5, 'each was asked again: none was kept')
  assertEquals((store as ReturnType<typeof memoryStore>).files.size, 0)
})

test('a 429 holds every tile request until the provider\'s Retry-After has passed', async () => {
  let limited = true
  const { app, calls, clock, logged } = proxyApp({ answer: (url) => (limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : tileAnswer(url)) })
  const first = await app.request('/map-tiles/6/10/20')
  assertEquals(first.status, 429)
  assertEquals(first.headers.get('retry-after'), '120')
  limited = false
  clock.now += 60_000
  const held = await app.request('/map-tiles/6/11/20')
  assertEquals(held.status, 429)
  assertEquals(held.headers.get('retry-after'), '60')
  assertEquals(calls.length, 1, 'the held request was not sent')
  clock.now += 61_000
  assertEquals((await app.request('/map-tiles/6/11/20')).status, 200)
  assertEquals(calls.length, 2)
  assertMatch(logged.join('\n'), /holding tile requests for 120 s/)
})

test('the provider\'s cache headers say how long a tile is kept, and an out-of-date tile is fetched again, never served stale', async () => {
  const now = Date.parse('2026-12-05T12:00:00Z')
  const headers = (fields: Record<string, string>) => new Headers(fields)
  assertEquals(cacheLifetimeS(headers({}), now), TILE_CACHE_DEFAULT_TTL_S, 'no word from the provider: the OSMF floor of seven days')
  assertEquals(cacheLifetimeS(headers({ 'cache-control': 'public, max-age=3600' }), now), 3600)
  assertEquals(cacheLifetimeS(headers({ 'cache-control': 'max-age=3600, s-maxage=600' }), now), 600, 's-maxage is the shared cache\'s')
  assertEquals(cacheLifetimeS(headers({ 'cache-control': 'max-age=31536000' }), now), TILE_CACHE_MAX_TTL_S)
  for (const directive of ['no-store', 'no-cache', 'private, max-age=600']) {
    assertEquals(cacheLifetimeS(headers({ 'cache-control': directive }), now), 0, directive)
  }
  assertEquals(cacheLifetimeS(headers({ expires: 'Sat, 05 Dec 2026 13:00:00 GMT', date: 'Sat, 05 Dec 2026 12:30:00 GMT' }), now), 1800)
  assertEquals(cacheLifetimeS(headers({ expires: '0' }), now), 0, 'an Expires that does not parse is in the past')
  // A tile a cache on the way already held for a while has that much less left (RFC 9111, 4.2.3).
  assertEquals(cacheLifetimeS(headers({ 'cache-control': 'public, max-age=86400', age: '80000' }), now), 6400)
  assertEquals(cacheLifetimeS(headers({ 'cache-control': 'max-age=600', age: '900' }), now), 0, 'older than its lifetime: not kept')
  assertEquals(cacheLifetimeS(headers({ expires: 'Sat, 05 Dec 2026 13:00:00 GMT', date: 'Sat, 05 Dec 2026 12:30:00 GMT', age: '600' }), now), 1200)
  assertEquals(cacheLifetimeS(headers({ age: '3600' }), now), TILE_CACHE_DEFAULT_TTL_S - 3600)
  for (const age of ['soon', '-5', '1.5', '']) {
    assertEquals(cacheLifetimeS(headers({ 'cache-control': 'max-age=600', age }), now), 600, `an Age of "${age}" is not one`)
  }

  let cacheControl = 'max-age=60'
  const { app, calls, clock, store } = proxyApp({ answer: (url) => tileAnswer(url, { 'cache-control': cacheControl }) })
  assertEquals((await app.request('/map-tiles/7/1/2')).headers.get('cache-control'), 'private, max-age=60')
  clock.now += 30_000
  const half = await app.request('/map-tiles/7/1/2')
  assertEquals(half.headers.get('x-tile-cache'), 'hit')
  assertEquals(half.headers.get('cache-control'), 'private, max-age=30', 'the browser keeps it no longer than this server does')
  clock.now += 31_000
  assertEquals((await app.request('/map-tiles/7/1/2')).headers.get('x-tile-cache'), 'miss')
  assertEquals(calls.length, 2)
  assertEquals((store as ReturnType<typeof memoryStore>).files.size, 1, 'the out-of-date copy is gone from the disk')

  // The browser is told what is left, not the provider's whole lifetime.
  const aged = proxyApp({ answer: (url) => tileAnswer(url, { 'cache-control': 'max-age=600', age: '100' }) })
  assertEquals((await aged.app.request('/map-tiles/7/2/2')).headers.get('cache-control'), 'private, max-age=500')

  cacheControl = 'no-store'
  const unkept = await app.request('/map-tiles/7/3/3')
  assertEquals(unkept.status, 200)
  assertEquals(unkept.headers.get('cache-control'), 'no-store')
  assertEquals((await app.request('/map-tiles/7/3/3')).headers.get('x-tile-cache'), 'miss')
})

test('the cache stays under its size, least recently used out first, and is read back after a restart', async () => {
  const store = memoryStore()
  const clock = { now: Date.parse('2026-12-05T12:00:00Z') }
  const tile = 64
  const { app, calls } = proxyApp({ store, clock, maxCacheBytes: tile * 2 })
  await app.request('/map-tiles/8/1/1')
  await app.request('/map-tiles/8/1/2')
  // The first is used again, so the second is the least recently used when a third comes.
  assertEquals((await app.request('/map-tiles/8/1/1')).headers.get('x-tile-cache'), 'hit')
  await app.request('/map-tiles/8/1/3')
  assertEquals(store.files.size, 2)
  assertEquals([...store.files.keys()].map((name) => name.split('.')[0]).sort(), ['8-1-1', '8-1-3'])
  assertEquals(calls.length, 3)

  // A write a crash cut short, beside what was kept.
  store.files.set('8-1-9.1796558400.png.4242.tmp', png(9))
  const restarted = proxyApp({ store, clock, maxCacheBytes: tile * 2 })
  assertEquals((await restarted.app.request('/map-tiles/8/1/3')).headers.get('x-tile-cache'), 'hit')
  assertEquals(restarted.calls.length, 0)
  assertFalse(store.files.has('8-1-9.1796558400.png.4242.tmp'), 'the half-written file is removed')
})

test('a provider\'s notice tile is passed to the page, which names it, and never kept', async () => {
  const notice = new Uint8Array(readFileSync(new URL('../../fixtures/basemap/carto-key-required.png', import.meta.url)))
  const { app, calls, store } = proxyApp({ answer: () => new Response(notice, { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'max-age=86400' } }) })
  const response = await app.request('/map-tiles/3/1/1')
  assertEquals(response.status, 200)
  assertEquals(response.headers.get('cache-control'), 'no-store')
  assertEquals(new Uint8Array(await response.arrayBuffer()), notice)
  await app.request('/map-tiles/3/1/1')
  assertEquals(calls.length, 2)
  assertEquals((store as ReturnType<typeof memoryStore>).files.size, 0)
})

test('the provider is asked at most a burst at once, then a few a second: a request over that waits its turn, and only one that would wait too long is a 503', async () => {
  const waits: number[] = []
  const { app, calls, clock } = proxyApp({ store: null, sleep: async (ms) => { waits.push(ms) } })
  const zoom = 10
  for (let i = 0; i < TILE_BUDGET_BURST; i++) assertEquals((await app.request(`/map-tiles/${zoom}/${i}/0`)).status, 200)
  assertEquals(waits.length, 0, 'the burst is asked for at once')
  // The next ones, at the same moment, each wait behind the ones before: a sixteenth of a second more each, in order.
  const queued = (TILE_BUDGET_MAX_WAIT_MS / 1000) * TILE_BUDGET_PER_SECOND
  for (let i = 0; i < queued; i++) assertEquals((await app.request(`/map-tiles/${zoom}/${TILE_BUDGET_BURST + i}/0`)).status, 200)
  assertEquals(waits.length, queued)
  assertEquals(waits[0], 1000 / TILE_BUDGET_PER_SECOND)
  assertEquals(waits.at(-1), TILE_BUDGET_MAX_WAIT_MS)
  assert(waits.every((ms, i) => i === 0 || ms > waits[i - 1]!), 'first come, first served')
  // One more would wait past the limit: refused at once, told when to come back, and the provider is not asked.
  const over = await app.request(`/map-tiles/${zoom}/${TILE_BUDGET_BURST + queued}/0`)
  assertEquals(over.status, 503)
  assertEquals(over.headers.get('retry-after'), '1')
  assertEquals(over.headers.get('cache-control'), 'no-store')
  assertEquals(calls.length, TILE_BUDGET_BURST + queued)
  // A second on, the refill has moved the queue along: a request is taken again, behind the ones still waiting.
  clock.now += 1000
  assertEquals((await app.request(`/map-tiles/${zoom}/${TILE_BUDGET_BURST + queued}/0`)).status, 200)
  assertEquals(waits.at(-1), TILE_BUDGET_MAX_WAIT_MS - 1000 + 1000 / TILE_BUDGET_PER_SECOND)

  // A provider's 429 that comes while a request waits its turn holds that request too: it is not sent.
  const gates: Array<() => void> = []
  let limited = false
  const queue = proxyApp({
    store: null,
    sleep: () => new Promise<void>((resolve) => { gates.push(resolve) }),
    answer: (url) => (limited ? new Response('', { status: 429, headers: { 'retry-after': '30' } }) : tileAnswer(url)),
  })
  for (let i = 0; i < TILE_BUDGET_BURST; i++) await queue.app.request(`/map-tiles/${zoom}/${i}/1`)
  const first = queue.app.request(`/map-tiles/${zoom}/0/2`)
  const second = queue.app.request(`/map-tiles/${zoom}/1/2`)
  while (gates.length < 2) await new Promise((resolve) => setImmediate(resolve))
  limited = true
  gates[1]!()
  assertEquals((await second).status, 429)
  gates[0]!()
  const heldBack = await first
  assertEquals(heldBack.status, 429)
  assertEquals(heldBack.headers.get('retry-after'), '30')
  assertEquals(queue.calls.length, TILE_BUDGET_BURST + 1, 'the request held back by the 429 never reached the provider')

  const slow = proxyApp({ answer: () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) } })
  assertEquals((await slow.app.request('/map-tiles/1/0/0')).status, 504)
  const down = proxyApp({ answer: () => { throw new TypeError('fetch failed') } })
  assertEquals((await down.app.request('/map-tiles/1/0/0')).status, 502)
})

test('with sign-in on a tile needs a session: none is a 401, and a shell\'s Bearer or a URL token for the folder /map-tiles/ is let in', async () => {
  const email = 'person@example.org'
  const env: Record<string, string> = {
    PORTAL_OIDC_ENABLED: '1',
    OIDC_ISSUER_URL: 'https://portal.example.org',
    PORTAL_OIDC_ALLOWED_EMAILS: email,
    SESSION_SECRET: 'tile-proxy-test-secret',
  }
  const cfg = configFromEnv((name) => env[name])
  const { app, calls } = proxyApp({ guard: requireScanSession(cfg) as MiddlewareHandler })
  const nowS = Math.floor(Date.now() / 1000)
  const session = await signSession({ sub: 'user-1', email, exp: nowS + 3600 }, cfg.sessionSecret)
  const urlToken = (path: string, exp = nowS + 300) => signUrlToken({ typ: 'url', sub: 'user-1', email, path, use: 'get', exp }, cfg.sessionSecret)

  // An image of a shell or of a page on another origin, before this fix: no cookie, no header, no token.
  assertEquals((await app.request('/map-tiles/5/1/1', { headers: { Origin: 'capacitor://localhost' } })).status, 401)
  assertEquals(calls.length, 0, 'a refused request never reaches the provider')
  // The check's fetch in a shell carries the Bearer (src/shared/shell-sign-in.ts); the layer's images carry the URL token.
  assertEquals((await app.request('/map-tiles/5/1/1', { headers: { Authorization: `Bearer ${session}` } })).status, 200)
  const folder = await urlToken('/map-tiles/')
  for (const path of ['/map-tiles/5/1/1', '/map-tiles/12/2048/1361@2x', '/map-tiles/19/262143/0']) {
    assertEquals((await app.request(`${path}?token=${encodeURIComponent(folder)}`)).status, 200, `${path}: one token covers every tile`)
  }
  // Not a token of another scope, nor a lapsed one, nor the session itself in the URL (A-03).
  assertEquals((await app.request(`/map-tiles/5/1/1?token=${encodeURIComponent(await urlToken('/scans/'))}`)).status, 401)
  assertEquals((await app.request(`/map-tiles/5/1/1?token=${encodeURIComponent(await urlToken('/map-tiles/', nowS - 1))}`)).status, 401)
  assertEquals((await app.request(`/map-tiles/5/1/1?token=${encodeURIComponent(session)}`)).status, 401)
})

test('server/main.ts puts /map-tiles behind the session guard before it registers the tile route', () => {
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const guarded = /const SESSION_GUARDED_PATHS = \[([\s\S]*?)\]/.exec(main)?.[1] ?? ''
  assertMatch(guarded, /'\/map-tiles'/)
  const mounted = main.indexOf('app.use(`${path}/*`, sessionGuard)')
  const registered = main.indexOf('registerTileProxyRoutes(app, {')
  assert(mounted > 0 && registered > mounted, 'Hono runs middleware in the order it is added: the guard must come first')
})

test('a vector map\'s tiles are fetched, kept and served as they are, and anything else the provider sends is refused', async () => {
  const upstream = tileProxyFromEnv(() => undefined)!
  assertEquals(upstream.kind, 'vector')
  const tile = new Uint8Array([0x1a, 0x03, 0x0a, 0x01, 0x61])
  const { app, calls } = proxyApp({ upstream, answer: () => new Response(tile, { status: 200, headers: { 'cache-control': 'public, max-age=86400' } }) })
  for (const _ of [1, 2]) {
    const reply = await app.request('/map-tiles/14/2620/6332')
    assertEquals(reply.status, 200)
    assertEquals(reply.headers.get('content-type'), 'application/vnd.mapbox-vector-tile')
    assertEquals(new Uint8Array(await reply.arrayBuffer()), tile)
  }
  assertEquals(calls.map(({ url }) => url), ['https://hub.ci.computer/api/maps/tiles/14/2620/6332'], 'the second came from the cache')

  const page = proxyApp({ upstream, answer: () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }) })
  assertEquals((await page.app.request('/map-tiles/14/2620/6332')).status, 502)
  const picture = proxyApp({ upstream, answer: tileAnswer })
  assertEquals((await picture.app.request('/map-tiles/14/2620/6332')).status, 502)
})
