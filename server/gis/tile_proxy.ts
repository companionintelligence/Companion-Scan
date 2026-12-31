/**
 * The Scan server's tile proxy: `GET /map-tiles/:z/:x/:y` (G3 of the 2026-12-04 geo review).
 *
 * With `"proxy": true` in MAP_TILE_SOURCE the pages ask this server for their map tiles, on its own origin, and it asks the
 * provider (src/geo/tile-source.ts, "Through the Scan server"). What it sends and keeps follows the Compass GIS proxy
 * plan's rules for a tile route (COMPANION-COMPASS-GIS-PROXY-PLAN.md, "Recommended request path" and "Provider plan"):
 *
 *  - The provider's address comes from the setting only. A request names a zoom, a column, a row and whether it is a
 *    retina tile, each checked to be a tile the provider can have (`parseTileRequest`), and nothing else of it reaches
 *    the provider: no host, path, query, cookie, Authorization, Referer or client address. The provider is sent the
 *    filled-in address, this server's own User-Agent (TILE_PROXY_USER_AGENT) and an Accept for the kinds of tile the
 *    pages can read. A redirect is refused, so a provider cannot send this server anywhere else.
 *  - What the provider says about caching is followed (`cacheLifetimeS`): `no-store`, `no-cache` and `private` keep
 *    nothing (this cache is shared by everyone who uses the server), `s-maxage` or `max-age` or `Expires` say for how long,
 *    and with none of them a tile is kept for seven days, the floor the OSMF tile policy sets for clients that cannot
 *    read the headers. A tile that has already spent time in a cache on the way (`Age`) has that much less left (RFC 9111,
 *    4.2.3). Nothing is kept longer than 30 days, and the cache is small (TILE_CACHE_MAX_BYTES, least recently
 *    used out first). A tile that is out of date is fetched again; it is never served stale.
 *  - Nothing is fetched ahead of a request: no prefetch around a position and no bulk download. Requests for one tile at
 *    once share one fetch, and the provider is asked at most TILE_BUDGET_PER_SECOND times a second after a burst of
 *    TILE_BUDGET_BURST, so a page cannot turn this server into a firehose. A request over the budget waits its turn, in
 *    the order it came, for up to TILE_BUDGET_MAX_WAIT_MS: a map asks for a view's tiles at once, and an image the page
 *    is refused is never asked for again, so a refusal is a hole in the map. A provider's 429 holds every request until
 *    its Retry-After has passed.
 *  - Only a PNG, JPEG or WebP is served or kept, and never a tile the pages would call a provider's notice
 *    (`classifyTile`: the known key-required tile); the pages still judge every tile they draw.
 *
 * What the provider answers is what the page is told, in the status the basemap check reads (src/geo/tile-source.ts
 * `classifyTile`): a refusal (401, 403, 451), a limit (429) or a missing tile (404) as itself, anything else the provider
 * got wrong as 502, and no answer in time as 504. This server's own budget answers 503 with a Retry-After, only for a
 * request that would have to wait longer than TILE_BUDGET_MAX_WAIT_MS for its turn.
 *
 * Node-API-free (ADR 0004): server/main.ts hands in `fetch` and the disk store (server/gis/tile_cache_store.ts).
 */
import type { Context, Hono } from 'hono'
import {
  classifyTile,
  imageFormat,
  isVectorTile,
  sha256Hex,
  TILE_PROXY_PATH,
  tileUrl,
  type BasemapConfig,
  type ImageFormat,
  type TileKind,
  type TileSample,
} from '../../src/geo/tile-source.ts'

/** What this server calls itself to a tile provider. */
export const TILE_PROXY_USER_AGENT = 'Companion-Scan-tile-proxy/1.0'
/** How long a tile is kept when the provider says nothing: the OSMF tile policy's floor for a client that cannot read its headers. */
export const TILE_CACHE_DEFAULT_TTL_S = 7 * 24 * 60 * 60
/** The longest a tile is kept, whatever the provider says. Adopted, not measured (ADR 0005 rule 5). */
export const TILE_CACHE_MAX_TTL_S = 30 * 24 * 60 * 60
/** The disk the cache may use: about 3,000 tiles of 20 kB. Adopted, not measured (ADR 0005 rule 5). */
export const TILE_CACHE_MAX_BYTES = 64 * 1024 * 1024
/** The largest tile taken from a provider, as the pages' own check has it (CHECK_MAX_BYTES). A picture is tens of kilobytes; a vector tile of a city centre was 570 kB. */
export const TILE_MAX_BYTES = 4 << 20
/** How long a provider has to answer. Adopted, not measured (ADR 0005 rule 5). */
export const TILE_UPSTREAM_TIMEOUT_MS = 10_000
/** Provider requests allowed at once after a quiet spell, and per second after that: a map fills its view in a burst. Adopted, not measured (ADR 0005 rule 5). */
export const TILE_BUDGET_BURST = 64
export const TILE_BUDGET_PER_SECOND = 16
/**
 * The longest a request waits for its turn in the budget before it is refused, ms: at TILE_BUDGET_PER_SECOND that is
 * 80 tiles past the burst, about one more view of a large map. Adopted, not measured (ADR 0005 rule 5).
 */
export const TILE_BUDGET_MAX_WAIT_MS = 5_000
/** How long a 429 holds requests when the provider gives no Retry-After, and the longest any Retry-After holds them. Adopted, not measured. */
const DEFAULT_HOLD_S = 30
const MAX_HOLD_S = 300

/** A disk the cache keeps tiles on, by name. server/gis/tile_cache_store.ts is the one main.ts gives. */
export interface TileCacheStore {
  list(): Promise<Array<{ name: string; bytes: number }>>
  read(name: string): Promise<Uint8Array | null>
  write(name: string, bytes: Uint8Array): Promise<void>
  remove(name: string): Promise<void>
}

export interface TileProxyDeps {
  /** The provider setting, as `tileProxyFromEnv` reads it: a source with its https address. */
  upstream: BasemapConfig
  fetch: (url: string, init: RequestInit) => Promise<Response>
  /** Where tiles are kept. Null keeps none: every request is a fetch. */
  store: TileCacheStore | null
  now?: () => number
  /** Waits `ms`: a request's turn in the budget. A timer when absent. */
  sleep?: (ms: number) => Promise<void>
  maxCacheBytes?: number
  log?: (line: string) => void
}

export interface TileRequest {
  z: number
  x: number
  y: number
  retina: boolean
}

type TileFormat = ImageFormat | 'vector'

export type TileOutcome =
  | { kind: 'tile'; bytes: Uint8Array; format: TileFormat; maxAgeS: number; cache: 'hit' | 'miss' | 'coalesced' }
  | { kind: 'refused'; status: 401 | 403 | 404 | 429 | 451 | 502 | 503 | 504; error: string; retryAfterS?: number }

const CONTENT_TYPES: Readonly<Record<TileFormat, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', vector: 'application/vnd.mapbox-vector-tile' }
const EXTENSIONS: Readonly<Record<TileFormat, string>> = { png: 'png', jpeg: 'jpg', webp: 'webp', vector: 'mvt' }
const FORMATS_BY_EXTENSION: Readonly<Record<string, TileFormat>> = { png: 'png', jpg: 'jpeg', webp: 'webp', mvt: 'vector' }

/**
 * The tile a request names, or null when it is not one the provider can have: a zoom from 0 to the setting's deepest, a
 * column and row inside that zoom's grid, and `@2x` only when the provider's address has `{r}`. Digits only, so a request
 * can put nothing else into the provider's address.
 */
export function parseTileRequest(z: string, x: string, y: string, upstream: Pick<BasemapConfig, 'maxZoom' | 'urlTemplate'>): TileRequest | null {
  const row = /^(\d{1,8})(@2x)?$/.exec(y)
  if (!/^\d{1,2}$/.test(z) || !/^\d{1,8}$/.test(x) || !row) return null
  const zoom = Number(z)
  const column = Number(x)
  const rowNumber = Number(row[1])
  if (zoom > upstream.maxZoom) return null
  const tiles = 2 ** zoom
  if (column >= tiles || rowNumber >= tiles) return null
  const retina = row[2] !== undefined
  if (retina && !upstream.urlTemplate.includes('{r}')) return null
  return { z: zoom, x: column, y: rowNumber, retina }
}

/**
 * How long a shared cache may keep what a provider sent, in seconds, from its headers: 0 for `no-store`, `no-cache` and
 * `private`; else `s-maxage`, `max-age`, or `Expires` against the answer's `Date`; else TILE_CACHE_DEFAULT_TTL_S. Less the
 * answer's `Age`, the seconds it already spent in a cache on the way (RFC 9111, 4.2.3), when that is a whole number.
 * Never more than TILE_CACHE_MAX_TTL_S.
 */
export function cacheLifetimeS(headers: Headers, nowMs: number): number {
  const directives = new Map<string, string | null>()
  for (const part of (headers.get('cache-control') ?? '').toLowerCase().split(',')) {
    const [name, value] = part.split('=', 2).map((piece) => piece.trim())
    if (name) directives.set(name, value?.replace(/^"|"$/g, '') ?? null)
  }
  if (directives.has('no-store') || directives.has('no-cache') || directives.has('private')) return 0
  const seconds = (value: string | null | undefined): number | null => (value && /^\d+$/.test(value) ? Number(value) : null)
  const stated = seconds(directives.get('s-maxage')) ?? seconds(directives.get('max-age'))
  let lifetime: number
  if (stated !== null) {
    lifetime = stated
  } else if (headers.get('expires') !== null) {
    const expires = Date.parse(headers.get('expires')!)
    const date = Date.parse(headers.get('date') ?? '')
    // An Expires that does not parse is in the past (RFC 9111, 5.3).
    lifetime = Number.isFinite(expires) ? Math.floor((expires - (Number.isFinite(date) ? date : nowMs)) / 1000) : 0
  } else {
    lifetime = TILE_CACHE_DEFAULT_TTL_S
  }
  // An Age that is not a whole number of seconds is not one (RFC 9111, 5.1), and is ignored.
  const age = seconds(headers.get('age')?.trim())
  if (age !== null) lifetime -= age
  return Math.max(0, Math.min(TILE_CACHE_MAX_TTL_S, lifetime))
}

/** The seconds a 429's Retry-After asks for: a number of seconds or a date, within MAX_HOLD_S. */
function holdSeconds(retryAfter: string | null, nowMs: number): number {
  if (retryAfter !== null) {
    const trimmed = retryAfter.trim()
    const at = /^\d+$/.test(trimmed) ? Number(trimmed) : Math.ceil((Date.parse(trimmed) - nowMs) / 1000)
    if (Number.isFinite(at) && at > 0) return Math.min(MAX_HOLD_S, at)
  }
  return DEFAULT_HOLD_S
}

function cacheKey(tile: TileRequest): string {
  return `${tile.z}/${tile.x}/${tile.y}${tile.retina ? '@2x' : ''}`
}

/** The file a tile is kept in: its address and when it goes out of date, so the cache can be read back from the names. */
function entryName(tile: TileRequest, expiresAtS: number, format: TileFormat): string {
  return `${tile.z}-${tile.x}-${tile.y}${tile.retina ? '-2x' : ''}.${expiresAtS}.${EXTENSIONS[format]}`
}

const ENTRY_NAME = /^(\d{1,2})-(\d{1,8})-(\d{1,8})(-2x)?\.(\d{1,12})\.(png|jpg|webp|mvt)$/

interface CacheEntry {
  name: string
  bytes: number
  expiresAtMs: number
  format: TileFormat
}

/** Reads the body, up to `limit` bytes. Null when it is longer, or cannot be read. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel().catch(() => undefined)
    return null
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer())
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      parts.push(value)
    }
  } catch {
    return null
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  return bytes
}

export interface TileProxy {
  tile(request: TileRequest): Promise<TileOutcome>
  /** The bytes the cache holds now. */
  cachedBytes(): Promise<number>
}

export function createTileProxy(deps: TileProxyDeps): TileProxy {
  const kind: TileKind = deps.upstream.kind === 'vector' ? 'vector' : 'raster'
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const maxBytes = deps.maxCacheBytes ?? TILE_CACHE_MAX_BYTES
  const log = deps.log ?? (() => undefined)
  // Least recently used first: a hit moves its entry to the end.
  const entries = new Map<string, CacheEntry>()
  let heldBytes = 0
  let loading: Promise<void> | null = null
  const inFlight = new Map<string, Promise<TileOutcome>>()
  let tokens = TILE_BUDGET_BURST
  let refilledAt = now()
  let heldUntilMs = 0
  let writeFailureLogged = false

  /** Reads back what an earlier run kept, oldest first. A file this cache did not name (a write a crash cut short) is removed. */
  function loaded(): Promise<void> {
    loading ??= (async () => {
      if (!deps.store) return
      let listed: Array<{ name: string; bytes: number }> = []
      try {
        listed = await deps.store.list()
      } catch {
        return
      }
      const found: Array<[string, CacheEntry]> = []
      for (const { name, bytes } of listed) {
        const parts = ENTRY_NAME.exec(name)
        if (!parts) {
          if (name.endsWith('.tmp')) await deps.store.remove(name).catch(() => undefined)
          continue
        }
        const tile = { z: Number(parts[1]), x: Number(parts[2]), y: Number(parts[3]), retina: parts[4] !== undefined }
        found.push([cacheKey(tile), { name, bytes, expiresAtMs: Number(parts[5]) * 1000, format: FORMATS_BY_EXTENSION[parts[6]!]! }])
      }
      found.sort((a, b) => a[1].expiresAtMs - b[1].expiresAtMs)
      for (const [key, entry] of found) {
        const older = entries.get(key)
        if (older) {
          // Two files for one tile: the later one is kept.
          heldBytes -= older.bytes
          await deps.store.remove(older.name).catch(() => undefined)
        }
        entries.set(key, entry)
        heldBytes += entry.bytes
      }
    })()
    return loading
  }

  async function drop(key: string): Promise<void> {
    const entry = entries.get(key)
    if (!entry) return
    entries.delete(key)
    heldBytes -= entry.bytes
    await deps.store?.remove(entry.name).catch(() => undefined)
  }

  async function keep(tile: TileRequest, bytes: Uint8Array, format: TileFormat, lifetimeS: number): Promise<void> {
    if (!deps.store || lifetimeS <= 0 || bytes.byteLength > maxBytes) return
    const key = cacheKey(tile)
    await drop(key)
    while (heldBytes + bytes.byteLength > maxBytes && entries.size > 0) {
      await drop(entries.keys().next().value!)
    }
    const expiresAtS = Math.floor(now() / 1000) + lifetimeS
    const entry: CacheEntry = { name: entryName(tile, expiresAtS, format), bytes: bytes.byteLength, expiresAtMs: expiresAtS * 1000, format }
    try {
      await deps.store.write(entry.name, bytes)
    } catch (error) {
      if (!writeFailureLogged) log(`Tile cache: could not keep a tile (${error instanceof Error ? error.message : String(error)}); tiles are served without it.`)
      writeFailureLogged = true
      return
    }
    entries.set(key, entry)
    heldBytes += entry.bytes
  }

  /**
   * A turn in the budget: how long to wait for it, ms, or the seconds to come back after when it is further off than
   * TILE_BUDGET_MAX_WAIT_MS. The bucket goes below zero by the turns already promised, so each request waits behind the
   * ones before it and the provider is still asked no faster than the refill.
   */
  function reserveBudget(): { waitMs: number } | { retryAfterS: number } {
    const at = now()
    tokens = Math.min(TILE_BUDGET_BURST, tokens + ((at - refilledAt) / 1000) * TILE_BUDGET_PER_SECOND)
    refilledAt = at
    const waitMs = tokens >= 1 ? 0 : ((1 - tokens) / TILE_BUDGET_PER_SECOND) * 1000
    if (waitMs > TILE_BUDGET_MAX_WAIT_MS) return { retryAfterS: Math.max(1, Math.ceil((waitMs - TILE_BUDGET_MAX_WAIT_MS) / 1000)) }
    tokens -= 1
    return { waitMs }
  }

  /** The answer while a provider's 429 holds every request, or null. */
  function held(): TileOutcome | null {
    const at = now()
    return at < heldUntilMs
      ? { kind: 'refused', status: 429, error: 'The tile provider asked this server to wait.', retryAfterS: Math.ceil((heldUntilMs - at) / 1000) }
      : null
  }

  async function fetchTile(tile: TileRequest): Promise<TileOutcome> {
    const holding = held()
    if (holding) return holding
    const turn = reserveBudget()
    if ('retryAfterS' in turn) return { kind: 'refused', status: 503, error: 'Too many tile requests at once.', retryAfterS: turn.retryAfterS }
    if (turn.waitMs > 0) {
      await sleep(turn.waitMs)
      // A 429 that came while this one waited holds it too.
      const holdingNow = held()
      if (holdingNow) return holdingNow
    }

    let response: Response
    try {
      response = await deps.fetch(tileUrl(deps.upstream.urlTemplate, tile, tile.retina), {
        method: 'GET',
        headers: { 'User-Agent': TILE_PROXY_USER_AGENT, Accept: kind === 'vector' ? 'application/vnd.mapbox-vector-tile' : 'image/png,image/jpeg,image/webp;q=0.9' },
        redirect: 'error',
        signal: AbortSignal.timeout(TILE_UPSTREAM_TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      return timedOut
        ? { kind: 'refused', status: 504, error: 'The tile provider did not answer in time.' }
        : { kind: 'refused', status: 502, error: 'The tile provider could not be reached.' }
    }

    const { status } = response
    if (status < 200 || status >= 300) {
      void response.body?.cancel().catch(() => undefined)
      if (status === 429) {
        const holdS = holdSeconds(response.headers.get('retry-after'), now())
        heldUntilMs = now() + holdS * 1000
        log(`Tile provider answered 429: holding tile requests for ${holdS} s.`)
        return { kind: 'refused', status: 429, error: 'The tile provider is limiting requests.', retryAfterS: holdS }
      }
      if (status === 401 || status === 403 || status === 451) return { kind: 'refused', status, error: 'The tile provider refused the request.' }
      if (status === 404) return { kind: 'refused', status: 404, error: 'The tile provider has no such tile.' }
      return { kind: 'refused', status: 502, error: `The tile provider answered HTTP ${status}.` }
    }

    const bytes = await readCapped(response, TILE_MAX_BYTES)
    if (bytes === null) return { kind: 'refused', status: 502, error: 'The tile provider sent more than a tile.' }
    const format = kind === 'raster' ? imageFormat(bytes) : isVectorTile(bytes) ? 'vector' : null
    if (format === null) return { kind: 'refused', status: 502, error: `The tile provider did not send a ${kind === 'vector' ? 'vector tile' : 'PNG, JPEG or WebP image'}.` }
    const sample: TileSample = { status, contentType: response.headers.get('content-type'), byteLength: bytes.byteLength, sha256: await sha256Hex(bytes), format, flat: null }
    // A provider's notice is served, so the page's own check names it, and never kept.
    const lifetimeS = classifyTile(sample, kind).ok ? cacheLifetimeS(response.headers, now()) : 0
    await keep(tile, bytes, format, lifetimeS)
    return { kind: 'tile', bytes, format, maxAgeS: lifetimeS, cache: 'miss' }
  }

  return {
    async tile(tile) {
      await loaded()
      const key = cacheKey(tile)
      const entry = entries.get(key)
      if (entry && deps.store) {
        if (entry.expiresAtMs > now()) {
          const bytes = await deps.store.read(entry.name).catch(() => null)
          if (bytes !== null && bytes.byteLength === entry.bytes) {
            entries.delete(key)
            entries.set(key, entry)
            return { kind: 'tile', bytes, format: entry.format, maxAgeS: Math.floor((entry.expiresAtMs - now()) / 1000), cache: 'hit' }
          }
        }
        // Out of date, or gone from the disk: fetched again below.
        await drop(key)
      }
      const running = inFlight.get(key)
      if (running) {
        const shared = await running
        return shared.kind === 'tile' ? { ...shared, cache: 'coalesced' } : shared
      }
      const fetched = fetchTile(tile).finally(() => inFlight.delete(key))
      inFlight.set(key, fetched)
      return await fetched
    },
    async cachedBytes() {
      await loaded()
      return heldBytes
    },
  }
}

function respond(c: Context, outcome: TileOutcome): Response {
  if (outcome.kind === 'refused') {
    c.header('Cache-Control', 'no-store')
    if (outcome.retryAfterS !== undefined) c.header('Retry-After', String(outcome.retryAfterS))
    return c.json({ error: outcome.error }, outcome.status)
  }
  c.header('Content-Type', CONTENT_TYPES[outcome.format])
  c.header('X-Content-Type-Options', 'nosniff')
  // The browser keeps a tile as long as this server does, and no shared cache keeps it: with sign-in on it is a signed-in read.
  c.header('Cache-Control', outcome.maxAgeS > 0 ? `private, max-age=${outcome.maxAgeS}` : 'no-store')
  c.header('X-Tile-Cache', outcome.cache)
  return c.body(new Uint8Array(outcome.bytes))
}

/** Registers `GET /map-tiles/:z/:x/:y` (`:y` with `@2x` for a retina tile). Call it only when the setting asks for the proxy. */
export function registerTileProxyRoutes(app: Hono, deps: TileProxyDeps): TileProxy {
  const proxy = createTileProxy(deps)
  app.get(`${TILE_PROXY_PATH}/:z/:x/:y`, async (c) => {
    const tile = parseTileRequest(c.req.param('z'), c.req.param('x'), c.req.param('y'), deps.upstream)
    if (!tile) return respond(c, { kind: 'refused', status: 404, error: 'No such tile.' })
    return respond(c, await proxy.tile(tile))
  })
  return proxy
}
