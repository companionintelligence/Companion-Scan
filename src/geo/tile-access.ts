/**
 * How the map's tile requests get past the Scan server's session guard when the server fetches the tiles itself
 * (`proxiedFrom`, src/geo/tile-source.ts): GET /map-tiles is one of the data routes server/main.ts puts behind
 * `requireScanSession` once sign-in is on. A tile is an image, which sends no Authorization header and only the
 * cookies its CORS mode allows, so what it needs depends on the page:
 *
 *  - A page on the server's own origin: its session cookie goes with every tile, as with any image of its own origin.
 *    Nothing is added.
 *  - A browser page on another origin (a build made with VITE_API_BASE): the cookie goes only with a credentialed CORS
 *    request, so the images are asked for with `crossOrigin: 'use-credentials'`, and a tile read with `fetch` uses
 *    `credentials: 'include'`, as the page's other requests to the server do (`apiCredentials`, src/shared/api-base.ts).
 *    The server's CORS answer allows credentials for the origins it allows (server/main.ts).
 *  - A native shell: its session is a Bearer header that only its fetch and XHR carry (src/shared/shell-sign-in.ts). So
 *    every tile address carries a URL token (A-03, src/shared/url-token.ts) for the folder `/map-tiles/`, which covers
 *    every tile (`urlTokenCovers`, server/portal_auth.ts). A token lasts a few minutes, so a new one is asked for before
 *    the held one lapses, for as long as the map is open (`urlTokenLease`).
 *
 * A basemap from a third-party host needs none of this: its addresses are used as they are, and its images go in CORS
 * mode without cookies. The check of a basemap, its tile layer, and anything else that reads the same tiles take their
 * addresses from one `TileAccess`, so each reads the tiles as the others do.
 */
import { isNativeShell, withTokenParameter } from '../shared/api-base.ts'
import { urlTokenLease, type UrlTokenLease } from '../shared/url-token.ts'
import { TILE_PROXY_PATH, tileOrigin, type BasemapConfig } from './tile-source.ts'

/** What the one URL token on every proxied tile covers: the tile route's folder. */
export const TILE_TOKEN_SCOPE = `${TILE_PROXY_PATH}/`

/**
 * The key of the tile layer's template that takes the token's part of the address (`?token=…`, or nothing). Leaflet fills
 * a key of its template from the layer's option of that name, and calls the option when it is a function, once per tile.
 */
export const TILE_TOKEN_KEY = 'tileToken'

/** The soonest one renewal follows another, ms: a token of a few seconds (a session about to end) is not asked for in a loop. */
const RENEW_MIN_GAP_MS = 5_000
/** How long after a renewal that got nothing it is tried again, ms. Adopted, not measured (ADR 0005 rule 5). */
const RENEW_RETRY_MS = 15_000

/** What a `TileAccess` reads from the page, so a test can supply its own. */
export interface TileAccessEnv {
  /** Whether the page is a native shell, whose session is a header no image can send. */
  nativeShell: () => boolean
  /** The page's own origin. */
  pageOrigin: () => string
  /** A URL token for `scope` and when to ask again (`urlTokenLease`), or null when there is none to be had. */
  lease: (scope: string) => Promise<UrlTokenLease | null>
  now: () => number
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
}

export function browserTileAccessEnv(): TileAccessEnv {
  return {
    nativeShell: isNativeShell,
    pageOrigin: () => globalThis.location?.origin ?? '',
    lease: (scope) => urlTokenLease(scope, 'get'),
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }
}

export interface TileAccess {
  /** The tile layer's template: the basemap's, ending in the `{tileToken}` key when its tiles carry a token. */
  readonly template: string
  /** The tile images' CORS mode. */
  readonly crossOrigin: 'anonymous' | 'use-credentials'
  /** The `credentials` of a `fetch` that reads a tile the way the images do. */
  readonly credentials: RequestCredentials
  /** Whether the tiles carry a URL token: a basemap the Scan server fetches, in a native shell. */
  readonly tokened: boolean
  /** What the `{tileToken}` key is filled with now: `?token=…`, or '' when the page holds no token. */
  tokenQuery(): string
  /** A tile's address as it is to be asked for now: with the token the page holds, when its tiles carry one. */
  sign(url: string): string
  /** Settles once the first token is held, or none could be had. Never rejects. */
  ready(): Promise<void>
  /** Stops renewing the token: the layer that used it is gone. */
  dispose(): void
}

/** The access for `config`'s tiles: `config.urlTemplate` is the address the page asks, the server's absolute one when proxied. */
export function createTileAccess(
  config: Pick<BasemapConfig, 'urlTemplate' | 'proxiedFrom'>,
  env: TileAccessEnv = browserTileAccessEnv(),
): TileAccess {
  const proxied = config.proxiedFrom !== undefined
  const tokened = proxied && env.nativeShell()
  const origin = tileOrigin(config.urlTemplate)
  const otherOrigin = proxied && !tokened && origin !== null && origin !== env.pageOrigin()
  const crossOrigin = otherOrigin ? 'use-credentials' : 'anonymous'
  const credentials: RequestCredentials = otherOrigin ? 'include' : 'same-origin'
  if (!tokened) {
    return {
      template: config.urlTemplate,
      crossOrigin,
      credentials,
      tokened,
      tokenQuery: () => '',
      sign: (url) => url,
      ready: () => Promise.resolve(),
      dispose: () => undefined,
    }
  }

  const separator = config.urlTemplate.includes('?') ? '&' : '?'
  let lease: UrlTokenLease | null = null
  let gotNothing = false
  let askedAt = Number.NEGATIVE_INFINITY
  let asking: Promise<void> | null = null
  let first: Promise<void> | null = null
  let timer: unknown = null
  let disposed = false

  /** When the next renewal is due: the held token's renewal time, or a while after one that got nothing. */
  const dueAt = (): number => (lease === null || gotNothing
    ? askedAt + RENEW_RETRY_MS
    : Math.max(lease.renewAt, askedAt + RENEW_MIN_GAP_MS))
  const schedule = (): void => {
    if (timer !== null) env.clearTimer(timer)
    timer = null
    // Kept fresh while a token is held. A page that never got one asks again when a tile needs it (`current`).
    if (disposed || lease === null) return
    timer = env.setTimer(() => {
      timer = null
      void renew()
    }, Math.max(0, dueAt() - env.now()))
  }
  const renew = (): Promise<void> => {
    if (asking) return asking
    askedAt = env.now()
    const run = env.lease(TILE_TOKEN_SCOPE)
      .catch(() => null)
      .then((got) => {
        if (disposed) return
        gotNothing = got === null
        // A renewal that got nothing keeps the held token: it may have time left, and no token is no better.
        if (got) lease = got
        schedule()
      })
      .finally(() => {
        if (asking === run) asking = null
      })
    asking = run
    return run
  }
  /** The token to put in an address now, asking for the next one when it is due (a timer can be late in a sleeping tab). */
  const current = (): string => {
    if (!disposed && asking === null && env.now() >= dueAt()) void renew()
    return lease?.token ?? ''
  }

  return {
    template: `${config.urlTemplate}{${TILE_TOKEN_KEY}}`,
    crossOrigin,
    credentials,
    tokened,
    tokenQuery: () => {
      const token = current()
      return token ? `${separator}token=${encodeURIComponent(token)}` : ''
    },
    sign: (url) => withTokenParameter(url, current() || null),
    // The first ask, or the one a tile started already: the check waits for it, so it reads tiles with the token.
    ready: () => (first ??= askedAt === Number.NEGATIVE_INFINITY ? renew() : (asking ?? Promise.resolve())),
    dispose: () => {
      disposed = true
      if (timer !== null) env.clearTimer(timer)
      timer = null
    },
  }
}
