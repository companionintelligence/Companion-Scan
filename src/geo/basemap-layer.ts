/**
 * The basemap on a Leaflet map: the part of src/geo/tile-source.ts that touches the page.
 *
 * Both maps call `attachBasemap` once the map exists and is on screen: the scanner drawer in
 * src/main.ts, and the editor's GeoMap in src/viewer/geomap.ts when its drawer is first opened.
 * Until then nothing is asked of any tile host. It reads the setting from the Scan server, and
 * then either draws tiles or says why not, in one small status box on the map:
 *
 *   turned off on the server                 pins on a blank canvas, and no box
 *   a setting that cannot be used            the same, and a line saying so
 *   a host that is not this app's own        one question per device, before any request
 *   an answer of yes                         one tile under the centre and one beside it are
 *                                            read and judged (judgeTiles); a notice is
 *                                            reported and no tile layer is made
 *   a tile that is not a known failure       the tile layer is added, with its credit as a
 *                                            link in Leaflet's attribution control
 *   tiles that stop loading afterwards       three failures in a row, with no tile loading
 *                                            between, are reported (TILE_ERROR_RUN); the next
 *                                            tile that loads clears the report. A tile the
 *                                            Scan server fetches is asked for once more
 *                                            first (TILE_RETRY_MS)
 *
 * The question is asked once for a host and kept in localStorage (BASEMAP_CONSENT_KEY), as one
 * answer for one host, so the scanner and the editor, one origin, share it. A tile host that is
 * the page's own origin or the Scan server's is this app's own, and is not asked about; so is a
 * provider the Scan server fetches the tiles from (`proxiedFrom`), whose tiles the page asks of
 * the server and which never sees this device. "Turn
 * off" in the status box withdraws a yes, whether the tiles are drawing or the host has refused
 * or stopped answering. A server that later names another host asks again.
 *
 * Vector tiles are drawn by ./vector-tiles.ts, loaded then; everything around them is the same.
 *
 * The server's own tile route is behind its sign-in, and a tile image carries no header, so the
 * check and the layer take their tile addresses and CORS mode from one `TileAccess`
 * (./tile-access.ts): a URL token in a native shell, the session cookie elsewhere.
 *
 * Nothing here throws into the map: a failure is a status.
 */
import { apiBase, apiCredentials, apiUrl } from '../shared/api-base.ts'
import { BASEMAP_CONSENT_KEY } from '../shared/storage-keys.ts'
import { browserConsentStorage, onConsent, readConsent, writeConsent, type ConsentAnswer, type ConsentStorage } from './consent.ts'
import { createTileAccess, TILE_TOKEN_KEY, type TileAccess } from './tile-access.ts'
import type { VectorTiles } from './vector-tiles.ts'
import {
  attributionHtml,
  basemapStatusText,
  judgeTiles,
  noBasemap,
  normalizeBasemap,
  TILE_ERROR_RUN,
  TILE_REFERRER_POLICY,
  tileHost,
  tileOrigin,
  tileSampleFromBytes,
  tileUrl,
  isVectorTile,
  tileXY,
  type BasemapConfig,
  type BasemapStatus,
  type TileSample,
} from './tile-source.ts'

type LeafletModule = typeof import('leaflet')
type LeafletMap = import('leaflet').Map
type LeafletGridLayer = import('leaflet').GridLayer
type LeafletTileLayerOptions = import('leaflet').TileLayerOptions

/**
 * Where the Scan server's answer comes from: the capability report it already serves, which
 * carries the basemap. `versions=0` is that route's cheap mode, no subprocess.
 */
export const BASEMAP_SETTINGS_PATH = '/capabilities?versions=0'

/** How long the Scan server has to send its settings. As long as the drawer allows /scan-locations; adopted, not measured (ADR 0005 rule 5). */
const SETTINGS_TIMEOUT_MS = 5_000
/** How long a tile host has to answer the check. Adopted, not measured (ADR 0005 rule 5). */
const CHECK_TIMEOUT_MS = 8_000
/** The largest body the check reads, as the server's proxy has it (TILE_MAX_BYTES): a body this big is not a tile. Adopted, not measured (ADR 0005 rule 5). */
const CHECK_MAX_BYTES = 4 << 20
/**
 * How long after a tile of the Scan server's own failed it is asked for once more, ms. The server refuses a tile it has no
 * fetch budget left for after waiting a few seconds (server/gis/tile_proxy.ts), and a shell's token can lapse while its tab
 * sleeps (./tile-access.ts); Leaflet never asks for a failed tile again, so without this it would stay a hole. Adopted,
 * not measured (ADR 0005 rule 5).
 */
export const TILE_RETRY_MS = 3_000

// ── The per-device answer ─────────────────────────────────────────────────────
//
// The answer's shape and its storage are ./consent.ts's, which the address question uses too, under its own
// key. They are exported from here as well, under the names this module has always given them.

export type { ConsentAnswer, ConsentStorage }

/** The saved answer to "show map tiles from this host?", or null when there is none, it is unreadable, or storage is blocked. */
export function readAnswer(storage: ConsentStorage | null): ConsentAnswer | null {
  return readConsent(storage, BASEMAP_CONSENT_KEY)
}

/** Saves the answer. Blocked storage (a private window) loses it: the page keeps it until it closes. */
export function writeAnswer(storage: ConsentStorage | null, answer: ConsentAnswer): void {
  writeConsent(storage, BASEMAP_CONSENT_KEY, answer)
}

// ── What the page supplies ────────────────────────────────────────────────────

/** Everything `attachBasemap` takes from the page, so a test can supply its own. */
export interface BasemapDeps {
  /** The Scan server's capability report. Rejects when it cannot be read. */
  loadSettings: () => Promise<unknown>
  /** Reads one tile for the check, with the `credentials` the layer's images have (`TileAccess`). Null when the host gave no answer. */
  fetchTile: (url: string, credentials: RequestCredentials) => Promise<TileSample | null>
  storage: ConsentStorage | null
  /** The origins that are this app's own: the page, and the Scan server. Their tiles are not asked about. */
  ownOrigins: () => string[]
  /**
   * A path on the Scan server as a whole address, for a basemap the server fetches itself (`proxiedFrom`): its template
   * is a path such as `/map-tiles/{z}/{x}/{y}`, and the braces must reach the tile layer as they are, so it is joined as text.
   */
  serverUrl: (path: string) => string
  /** How the tiles of `config` are asked for (./tile-access.ts): made once a basemap is checked, dropped with its layer. */
  tileAccess: (config: BasemapConfig) => TileAccess
  /** The tiles of a vector basemap (`openVectorTiles`), loaded when one is drawn. */
  vectorTiles: typeof openVectorTiles
  /** Runs `run` after `ms`: the one retry of a failed picture. */
  later: (run: () => void, ms: number) => void
  retina: () => boolean
  document: Document
}

/**
 * Reads one tile for the check, close to the way the map will: the same address, in CORS mode
 * with the credentials of the layer's images (by default those of an `anonymous` image: cookies for
 * the page's own origin and for no other host), and the page's origin as Referer under
 * TILE_REFERRER_POLICY. The default cache mode, so
 * the browser's HTTP cache and the provider's Cache-Control apply and the map can reuse the answer.
 * It is a `fetch`, so it does not send the image Accept list an image element does. Null when the
 * host cannot be reached in time or does not allow the page to read the answer (CORS), which the
 * page cannot tell apart.
 */
export async function fetchTileSample(url: string, credentials: RequestCredentials = 'same-origin'): Promise<TileSample | null> {
  try {
    const response = await fetch(url, {
      // What the layer's `crossOrigin` means for its images: with 'anonymous', no cookie goes to a third-party host, and
      // a tile route on the page's own origin gets the page's cookies; 'use-credentials' is 'include' (./tile-access.ts).
      credentials,
      referrerPolicy: TILE_REFERRER_POLICY,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    const contentType = response.headers.get('content-type')
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > CHECK_MAX_BYTES) {
      void response.body?.cancel().catch(() => undefined)
      return { status: response.status, contentType, byteLength: declared, sha256: null, format: null, flat: null }
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > CHECK_MAX_BYTES) {
      return { status: response.status, contentType, byteLength: bytes.byteLength, sha256: null, format: null, flat: null }
    }
    return await tileSampleFromBytes(bytes, { status: response.status, contentType })
  } catch {
    return null
  }
}

/** One vector tile's bytes, asked for as the check asks. Rejects for a refusal, or for bytes that are no tile. */
async function fetchVectorTile(url: string, credentials: RequestCredentials): Promise<Uint8Array> {
  const response = await fetch(url, { credentials, referrerPolicy: TILE_REFERRER_POLICY })
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!response.ok || !isVectorTile(bytes)) throw new Error(`No map tile (HTTP ${response.status})`)
  return bytes
}

/**
 * The vector tiles of a basemap that passed its check. `after` hears of each tile that came or did not, the Scan server's
 * own after one more try (TILE_RETRY_MS).
 */
export async function openVectorTiles(
  config: BasemapConfig,
  access: TileAccess,
  theme: 'light' | 'dark',
  after: (loaded: boolean) => void = () => undefined,
): Promise<VectorTiles> {
  const { createVectorTiles } = await import('./vector-tiles.ts')
  return createVectorTiles({
    maxZoom: config.maxZoom,
    theme,
    language: (globalThis.navigator?.language ?? 'en').split('-')[0]!,
    load: async (tile) => {
      // Signed each time: the second try may need a newer token than the first.
      const ask = () => fetchVectorTile(access.sign(tileUrl(config.urlTemplate, tile, false)), access.credentials)
      try {
        const bytes = await ask().catch(async (error: unknown) => {
          if (config.proxiedFrom === undefined) throw error
          await new Promise((resolve) => setTimeout(resolve, TILE_RETRY_MS))
          return await ask()
        })
        after(true)
        return bytes
      } catch (error) {
        after(false)
        throw error
      }
    },
  })
}

const browserStorage = browserConsentStorage

function defaultDeps(): BasemapDeps {
  return {
    loadSettings: async () => {
      const response = await fetch(apiUrl(BASEMAP_SETTINGS_PATH), {
        credentials: apiCredentials(),
        // The route says max-age=30. A person who pressed "Check again" after fixing the server
        // must not be told the old answer. This is the Scan server, not a tile host: its cache is ours to skip.
        cache: 'no-cache',
        signal: AbortSignal.timeout(SETTINGS_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    },
    fetchTile: fetchTileSample,
    tileAccess: (config) => createTileAccess(config),
    vectorTiles: openVectorTiles,
    later: (run, ms) => { setTimeout(run, ms) },
    storage: browserStorage(),
    ownOrigins: () => {
      const origins = [globalThis.location?.origin ?? '']
      try {
        const server = apiBase()
        if (server) origins.push(new URL(server).origin)
      } catch { /* an unreadable server address names no origin */ }
      return origins.filter(Boolean)
    },
    serverUrl: (path) => {
      const url = apiUrl(path)
      return url.startsWith('/') ? `${globalThis.location?.origin ?? ''}${url}` : url
    },
    retina: () => (globalThis.devicePixelRatio ?? 1) > 1,
    document: globalThis.document,
  }
}

/**
 * What the page supplies, for the map plane under the scans (src/viewer/map-plane-panel.ts): the same setting, the same
 * question and answer, and the same tile access as the 2D maps.
 */
export const browserBasemapDeps = defaultDeps

// ── The status box ────────────────────────────────────────────────────────────

interface Actions {
  allow(): void
  decline(): void
  retry(): void
}

// Top right: the corner both maps leave free. Leaflet's credit is bottom right, the drawer's own label is
// top left, and the editor's zoom buttons are top left. z-index 900 is above Leaflet's panes (200 to 700)
// and under its controls (1000).

/**
 * The buttons a state offers. "Turn off" appears only where a yes was asked for, and then in every
 * state that follows it: the tiles drawing, or the host refusing, limiting or not answering, where
 * "Check again" alone would only send it more requests.
 */
function buttonsFor(status: BasemapStatus, actions: Actions, revocable: boolean): Array<{ label: string; run: () => void }> {
  const turnOff = revocable ? [{ label: 'Turn off', run: actions.decline }] : []
  switch (status.state) {
    case 'needs-consent': return [{ label: 'Show map', run: actions.allow }, { label: 'Keep blank', run: actions.decline }]
    case 'declined': return [{ label: 'Show map', run: actions.allow }]
    case 'unavailable': return [{ label: 'Check again', run: actions.retry }]
    case 'provider-problem': return [{ label: 'Check again', run: actions.retry }, ...turnOff]
    case 'ready': return turnOff
    default: return []
  }
}

function createStatusBox(map: LeafletMap, L: LeafletModule, doc: Document) {
  const box = doc.createElement('div')
  box.className = 'cs-basemap-status'
  box.setAttribute('role', 'status')
  box.setAttribute('aria-live', 'polite')
  box.classList.add('geo-basemap-status')
  // Without this a press on the box is also a press on the map under it, and pans it.
  L.DomEvent?.disableClickPropagation(box)
  // That call stops presses, and marks the box so Leaflet skips a click on it, but Leaflet finds the mark
  // by walking up from the element clicked. A button that redraws the box has been removed by then, and
  // its click would reach the map. So the click is stopped here, on the box, which is still in place.
  box.addEventListener('click', (event) => event.stopPropagation())
  map.getContainer().appendChild(box)

  return {
    render(status: BasemapStatus, actions: Actions, revocable: boolean, proxied: boolean): void {
      const said = basemapStatusText(status)
      // The street map comes with the app: a person is told it is missing, and the reason goes to the console.
      const plain = proxied && status.state === 'provider-problem'
      if (plain) console.warn(`[basemap] ${said.headline}. ${said.detail}`)
      const { headline, detail } = plain ? { headline: 'Streets aren\u2019t loading', detail: '' } : said
      const lines: HTMLElement[] = []
      const title = doc.createElement('div')
      title.textContent = headline
      title.className = 'geo-basemap-title'
      lines.push(title)
      if (detail) {
        const more = doc.createElement('div')
        more.textContent = detail
        more.className = 'geo-basemap-more'
        lines.push(more)
      }
      const buttons = buttonsFor(status, actions, revocable)
      if (buttons.length > 0) {
        const row = doc.createElement('div')
        for (const { label, run } of buttons) {
          const button = doc.createElement('button')
          button.type = 'button'
          button.textContent = label
          button.className = 'geo-basemap-btn'
          button.addEventListener('click', run)
          row.appendChild(button)
        }
        lines.push(row)
      }
      // A map that is as it should be needs no box over its pins.
      box.hidden = status.state === 'none' || (proxied && (status.state === 'checking' || (status.state === 'ready' && status.checked)))
      box.className = `cs-basemap-status geo-basemap-status ${status.state === 'needs-consent' ? 'geo-basemap-status--card' : 'geo-basemap-status--pill'}`
      box.replaceChildren(...lines)
    },
    remove(): void {
      box.remove()
    },
  }
}

// ── The basemap ───────────────────────────────────────────────────────────────

export interface BasemapHandle {
  /** Where the basemap stands now. */
  status(): BasemapStatus
  /** Resolves with the state the latest run came to rest in: one that waits for no answer and no tile. */
  settled(): Promise<BasemapStatus>
  /** Removes the status box and the tile layer. */
  dispose(): void
}

/**
 * Puts the basemap on `map`, or says why it is not there. Call it once the map has a view and
 * is on screen. `overrides` replace what the page supplies, for tests.
 */
export function attachBasemap(host: { L: LeafletModule; map: LeafletMap }, overrides: Partial<BasemapDeps> = {}): BasemapHandle {
  const { L, map } = host
  const deps: BasemapDeps = { ...defaultDeps(), ...overrides }
  const box = createStatusBox(map, L, deps.document)

  let config: BasemapConfig = noBasemap()
  let layer: LeafletGridLayer | null = null
  /** How the latest check and its layer ask for tiles; its token renewals stop when the layer goes. */
  let access: TileAccess | null = null
  let status: BasemapStatus = { state: 'checking' }
  let revocable = false
  let generation = 0
  let disposed = false

  const show = (next: BasemapStatus): BasemapStatus => {
    if (!disposed) {
      status = next
      box.render(next, actions, revocable, config.proxiedFrom !== undefined)
    }
    return status
  }
  const hostOf = (): string => ('host' in status && status.host ? status.host : '')
  const removeLayer = (): void => {
    layer?.remove()
    layer = null
    access?.dispose()
    access = null
  }
  // A no for this host ends its tiles, whichever map on the device it was given on (./consent.ts).
  const stopListening = onConsent(deps.storage, BASEMAP_CONSENT_KEY, () => {
    const answer = readAnswer(deps.storage)
    if (!revocable || !answer || answer.allowed || answer.host !== hostOf()) return
    generation++
    removeLayer()
    show({ state: 'declined', host: answer.host })
  })

  /**
   * The check looked at two tiles once. This hears of every tile the map asks for afterwards, so a
   * provider that starts refusing, or a network that drops, is reported and not left as gaps.
   */
  const watch = (tileHostName: string, checked: boolean): ((loaded: boolean) => void) => {
    let failedInARow = 0
    return (loaded) => {
      if (loaded) {
        failedInARow = 0
        if (status.state === 'provider-problem' && status.problem === 'stalled') show({ state: 'ready', host: tileHostName, checked })
        return
      }
      if (status.state !== 'ready') return
      failedInARow += 1
      if (failedInARow >= TILE_ERROR_RUN) {
        show({ state: 'provider-problem', host: tileHostName, problem: 'stalled', requiresKey: config.requiresKey })
      }
    }
  }

  // The credit is shown in Leaflet's attribution control. A map made without one gets one,
  // so no tile is ever drawn without its credit link on screen.
  const needsCredit = (): void => {
    if (!map.attributionControl) L.control.attribution({ prefix: false }).addTo(map)
  }

  const addVectorLayer = async (tileHostName: string, checked: boolean, tiles: TileAccess, mine: number): Promise<void> => {
    const report = watch(tileHostName, checked)
    // The page a map is in may be light or dark: its own colours say which (public/styles/app.css).
    const theme = globalThis.getComputedStyle?.(map.getContainer()).colorScheme.includes('light') ? 'light' : 'dark'
    const vector = await deps.vectorTiles(config, tiles, theme, (loaded) => { if (mine === generation && !disposed) report(loaded) })
    if (mine !== generation || disposed) return
    needsCredit()
    layer = vector.layer(L, {
      attribution: attributionHtml(config.attribution),
      maxZoom: Math.max(config.maxZoom, map.options.maxZoom ?? 0),
    }).addTo(map)
  }

  const addLayer = (tileHostName: string, checked: boolean, tiles: TileAccess): void => {
    needsCredit()
    const options: LeafletTileLayerOptions & { [TILE_TOKEN_KEY]?: () => string } = {
      attribution: attributionHtml(config.attribution),
      // The map may zoom deeper than the provider serves; the layer then enlarges its deepest tiles.
      maxZoom: Math.max(config.maxZoom, map.options.maxZoom ?? 0),
      maxNativeZoom: config.maxZoom,
      referrerPolicy: TILE_REFERRER_POLICY,
      // Tile images are asked for in CORS mode, with the credentials the check used. For a third-party host
      // that is 'anonymous': left unset, the browser sends it the page's cookies with every tile; a host that
      // passed the check allows CORS reads. The Scan server's own route on another origin needs its session
      // cookie, so there it is 'use-credentials' (./tile-access.ts).
      crossOrigin: tiles.crossOrigin,
    }
    // In a shell every tile address ends in the URL token the page holds when Leaflet makes it.
    if (tiles.tokened) options[TILE_TOKEN_KEY] = () => tiles.tokenQuery()
    const added = L.tileLayer(tiles.template, options).addTo(map)
    layer = added

    // A failed tile of the Scan server's is asked for once more before it counts (TILE_RETRY_MS). The same image is
    // given the address it failed at again, with the token held then, so Leaflet's own load and error listeners on it
    // answer the retry: a load draws the tile, a second failure is counted below.
    const proxied = config.proxiedFrom !== undefined
    const retried = new WeakSet<object>()
    const retryLater = (event: { tile?: HTMLImageElement } | undefined): boolean => {
      const tile = event?.tile
      if (!proxied || !tile || retried.has(tile)) return false
      retried.add(tile)
      deps.later(() => {
        // Zoomed or panned away, or the layer gone: Leaflet took the image off the map, and nothing waits for it.
        if (layer !== added || !tile.isConnected) return
        tile.src = tiles.sign(tile.src)
      }, TILE_RETRY_MS)
      return true
    }

    const report = watch(tileHostName, checked)
    added.on('tileload', () => { if (layer === added) report(true) })
    added.on('tileerror', (event?: { tile?: HTMLImageElement }) => {
      if (layer === added && !retryLater(event)) report(false)
    })
  }

  const actions: Actions = {
    allow: () => {
      writeAnswer(deps.storage, { host: hostOf(), allowed: true })
      run = guarded()
    },
    // This map hears the no as the others do, and stops there.
    decline: () => writeAnswer(deps.storage, { host: hostOf(), allowed: false }),
    retry: () => {
      show({ state: 'checking' })
      run = guarded()
    },
  }

  /** Reads the tile under the centre and the one to its right, and judges them. */
  async function check(tileHostName: string, mine: number): Promise<BasemapStatus> {
    show({ state: 'checking', host: tileHostName })
    await new Promise<void>((resolve) => map.whenReady(() => resolve()))
    if (mine !== generation || disposed) return status
    // The check reads the tiles as the layer will: the same addresses, token and credentials.
    const tiles = deps.tileAccess(config)
    access?.dispose()
    access = tiles
    await tiles.ready()
    if (mine !== generation || disposed) return status
    const zoom = Math.max(1, Math.min(Math.round(map.getZoom()), config.maxZoom))
    const centre = map.getCenter()
    const { x, y } = tileXY(centre.lat, centre.lng, zoom)
    const beside = (x + 1) % 2 ** zoom
    const retina = deps.retina()
    const read = (tileX: number) => deps.fetchTile(tiles.sign(tileUrl(config.urlTemplate, { z: zoom, x: tileX, y }, retina)), tiles.credentials)
    const [first, second] = await Promise.all([read(x), beside === x ? Promise.resolve(null) : read(beside)])
    if (mine !== generation || disposed) return status
    const vector = config.kind === 'vector'
    const verdict = judgeTiles(first, second, vector ? 'vector' : 'raster')
    if (!verdict.ok) {
      // No layer: nothing more to renew a token for until the person checks again.
      if (access === tiles) removeLayer()
      return show({ state: 'provider-problem', host: tileHostName, problem: verdict.problem, httpStatus: verdict.httpStatus, requiresKey: config.requiresKey })
    }
    if (vector) await addVectorLayer(tileHostName, verdict.checked, tiles, mine)
    else addLayer(tileHostName, verdict.checked, tiles)
    if (mine !== generation || disposed) return status
    return show({ state: 'ready', host: tileHostName, checked: verdict.checked })
  }

  async function start(): Promise<BasemapStatus> {
    const mine = ++generation
    removeLayer()
    revocable = false
    let settings: unknown
    try {
      settings = await deps.loadSettings()
    } catch {
      return mine === generation ? show({ state: 'unavailable' }) : status
    }
    if (mine !== generation || disposed) return status
    if (typeof settings !== 'object' || settings === null) return show({ state: 'unavailable' })

    config = normalizeBasemap((settings as { basemap?: unknown }).basemap)
    if (config.problem) return show({ state: 'misconfigured', problem: config.problem })
    if (config.kind === 'none') return show({ state: 'none' })

    // Tiles the Scan server fetches are asked of the server, on its own origin, so the provider is not asked about here:
    // it never sees this device. The words still name the provider, which is where the map comes from.
    if (config.proxiedFrom !== undefined) config = { ...config, urlTemplate: deps.serverUrl(config.urlTemplate) }
    const tileHostName = config.proxiedFrom ?? tileHost(config.urlTemplate) ?? ''
    const origin = tileOrigin(config.urlTemplate)
    if (origin === null || !deps.ownOrigins().includes(origin)) {
      revocable = true
      const answer = readAnswer(deps.storage)
      if (answer?.host !== tileHostName) return show({ state: 'needs-consent', host: tileHostName })
      if (!answer.allowed) return show({ state: 'declined', host: tileHostName })
    }
    return await check(tileHostName, mine)
  }

  /** `start`, with an unexpected failure shown as a status and not thrown into the map. */
  function guarded(): Promise<BasemapStatus> {
    return start().catch(() => show({ state: 'unavailable' }))
  }

  let run: Promise<BasemapStatus> = guarded()
  return {
    status: () => status,
    settled: () => run,
    dispose: () => {
      disposed = true
      generation++
      stopListening()
      removeLayer()
      box.remove()
    },
  }
}
