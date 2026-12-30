/**
 * GeoMap — Leaflet-based map drawer for the 3D viewer.
 *
 * Shows a map panel (top-level overlay) with:
 *   - A basemap, only when the Scan server names a tile source (src/geo/tile-source.ts, drawn by
 *     src/geo/basemap-layer.ts). With none, which is the default, the pins sit on a blank canvas
 *     and the map says "No basemap configured"
 *   - A pin for every saved project with a known location
 *   - Clicking a pin switches the active project in the viewer
 *
 * Leaflet is bundled from npm and pulled in with a dynamic import, so the drawer
 * costs nothing until it is opened. Neither does the basemap: no tile host is asked for
 * anything until the drawer has been opened, and a host that is not this app's own is asked
 * about first. Offline, or with no tile source, the canvas is blank and the pins are still
 * placed correctly.
 */
import type { BasemapHandle } from '../geo/basemap-layer'
import { escapeHtml as escHtml } from './html.ts'
import { osmCreditHtml } from '../geo/osm-credit.ts'

export interface ProjectLocationEntry {
  projectId: string
  name: string
  lat: number | null
  lng: number | null
  address: string | null
  capturedAt: string | null
  scanCount: number
}

export type ProjectSelectCallback = (projectId: string) => void

/**
 * Load Leaflet from the bundle. Dynamic rather than static so the library lands in its
 * own lazily-fetched chunk — the drawer is behind a click, and an eager import would put
 * ~150 KB on the critical path of every page load.
 *
 * This replaced a CDN script-tag injector that resolved on the tag's *presence*
 * (`document.querySelector('script[data-leaflet]')`) rather than its execution. A tag
 * still in flight — or one that had already fired onerror — satisfied that selector, so
 * the loader resolved immediately and returned `window.L`, which was `undefined`, hidden
 * by an unchecked cast. Being same-origin now also makes it cacheable by the service
 * worker's staleWhileRevalidate, which a cross-origin URL never could be.
 */
async function loadLeaflet(): Promise<typeof import('leaflet')> {
  // The stylesheet is imported dynamically too, so it lands in the same lazy chunk
  // rather than on the entry's eager CSS. It replaces the CDN <link> index.html used
  // to carry, which is why deleting that tag does not leave the map unstyled.
  const [lib] = await Promise.all([
    import('leaflet'),
    import('leaflet/dist/leaflet.css'),
  ])
  return lib
}

export class GeoMap {
  private _container: HTMLElement | null = null
  private _mapEl: HTMLElement | null = null
  private _map: unknown = null  // Leaflet map instance (typed loosely to avoid bundle)
  private _L: typeof import('leaflet') | null = null
  private _markers: unknown[] = []
  private _locations: ProjectLocationEntry[] = []
  private _emptyEl: HTMLElement | null = null
  private _onSelect: ProjectSelectCallback | null = null
  private _open = false
  private _basemap: BasemapHandle | null = null

  get isOpen(): boolean { return this._open }

  set onProjectSelect(fn: ProjectSelectCallback) { this._onSelect = fn }

  /** Mount the drawer into the DOM (inserting before the given parent element) */
  mount(parentEl: HTMLElement): void {
    if (this._container) return
    this._container = this._buildDrawer()
    parentEl.appendChild(this._container)
  }

  toggle(): void {
    this._open ? this.close() : this.open()
  }

  open(): void {
    if (!this._container) return
    this._open = true
    this._container.classList.remove('is-hidden')
    // Trigger CSS transition
    requestAnimationFrame(() => {
      if (this._container) this._container.classList.add('geomap-open')
    })
    setTimeout(() => this._refreshMapSize(), 80)
    setTimeout(() => this._refreshMapSize(), 360)
    void this._startBasemap()
  }

  /**
   * Puts the basemap on the map, once the drawer is open and the map exists. Both are needed: a
   * closed drawer has no size, and no tile host should hear from a map nobody opened.
   */
  private async _startBasemap(): Promise<void> {
    if (this._basemap || !this._open || !this._map || !this._L) return
    try {
      const { attachBasemap } = await import('../geo/basemap-layer')
      if (this._basemap || !this._map || !this._L) return
      this._basemap = attachBasemap({ L: this._L, map: this._map as import('leaflet').Map })
    } catch (e) {
      console.error('[geomap] basemap load failed:', e)
    }
  }

  close(): void {
    if (!this._container) return
    this._open = false
    this._container.classList.remove('geomap-open')
    // Hide after transition
    setTimeout(() => {
      if (this._container && !this._open) this._container.classList.add('is-hidden')
    }, 320)
  }

  /**
   * Populate the map with one pin per project. The active project gets a
   * distinct marker so the map remains a reliable project switcher.
   */
  async updatePins(locations: ProjectLocationEntry[], activeProjectId: string | null): Promise<void> {
    if (!this._mapEl) return

    // Lazy-load Leaflet
    if (!this._L) {
      try {
        this._L = await loadLeaflet()
      } catch (e) {
        console.error('[geomap] Leaflet load failed:', e)
        this._setEmptyState(true, 'Map unavailable')
        return
      }
    }

    // `this._L` is only non-null when the import above resolved, so everything below
    // that dereferences it is inside the same guarded path.
    const L = this._L
    if (!L) { this._setEmptyState(true, 'Map unavailable'); return }
    const validLocs = locations.filter((location) => location.lat !== null && location.lng !== null
      && (location.lat !== 0 || location.lng !== 0))
    this._locations = validLocs

    if (!this._map) {
      const center: [number, number] = validLocs.length > 0
        ? [validLocs[0]!.lat!, validLocs[0]!.lng!]
        : [51.505, -0.09]  // London fallback

      this._map = L.map(this._mapEl!, {
        center,
        zoom: validLocs.length > 0 ? 17 : 10,
        maxZoom: 19,
        zoomControl: true,
      })
      void this._startBasemap()
    }

    // Clear existing markers
    for (const m of this._markers) {
      (m as import('leaflet').Marker).remove()
    }
    this._markers = []

    const bounds: [number, number][] = []

    for (const loc of validLocs) {
      const html = buildPinHtml(loc, loc.projectId === activeProjectId)

      const icon = L.divIcon({
        html,
        className: 'geomap-pin-wrapper',
        iconSize: [36, 36],
        iconAnchor: [18, 36],
        popupAnchor: [0, -40],
      })

      const popupContent = buildPopupHtml(loc)

      const marker = L.marker([loc.lat!, loc.lng!], { icon })
        .bindPopup(popupContent, { maxWidth: 240, className: 'geomap-popup' })
        .addTo(this._map as import('leaflet').Map)

      marker.on('click', () => {
        this._onSelect?.(loc.projectId)
      })

      this._markers.push(marker)
      bounds.push([loc.lat!, loc.lng!])
    }

    this._setEmptyState(bounds.length === 0)
    this._fitToPins()
    this._refreshMapSize()
  }

  // ── Private builders ────────────────────────────────────────────────────────

  private _refreshMapSize(): void {
    if (!this._map || !this._L) return
    const map = this._map as import('leaflet').Map
    map.invalidateSize()
    this._fitToPins()
  }

  private _fitToPins(): void {
    if (!this._map || this._locations.length === 0) return
    const map = this._map as import('leaflet').Map
    const bounds = this._locations.map(loc => [loc.lat!, loc.lng!] as [number, number])
    if (bounds.length === 1) {
      map.setView(bounds[0]!, 17)
    } else {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 18 })
    }
  }

  private _setEmptyState(empty: boolean, message = 'No place is on the map yet'): void {
    const countEl = document.getElementById('geomap-count')
    if (countEl) countEl.textContent = this._locations.length === 0 ? '' : `${this._locations.length} ${this._locations.length === 1 ? 'place' : 'places'}`
    if (!this._emptyEl) return
    this._emptyEl.classList.toggle('is-hidden', !empty)
    const msg = this._emptyEl.querySelector<HTMLElement>('[data-empty-message]')
    if (msg) msg.textContent = message
  }

  private _buildDrawer(): HTMLElement {
    const el = document.createElement('div')
    el.id = 'geomap-drawer'
    el.className = 'viewer-geomap-drawer is-hidden'

    // Header bar
    const header = document.createElement('div')
    header.className = 'viewer-geomap-header'
    header.innerHTML = `
      <h2>Street map</h2>
      <span id="geomap-count" class="ed-say"></span>
      <button id="geomap-close" class="ed-btn is-line is-small" type="button">Close</button>
    `

    // Map container
    this._mapEl = document.createElement('div')
    this._mapEl.className = 'viewer-geomap-map'

    this._emptyEl = document.createElement('div')
    this._emptyEl.id = 'geomap-empty'
    this._emptyEl.className = 'viewer-geomap-empty'
    this._emptyEl.innerHTML = `
      <strong data-empty-message>No place is on the map yet</strong>
      <p class="ed-say">A place gets there from its Place settings, under On the map.</p>
    `

    el.appendChild(header)
    el.appendChild(this._mapEl)
    el.appendChild(this._emptyEl)

    // Wire close button after appending to DOM
    setTimeout(() => {
      document.getElementById('geomap-close')?.addEventListener('click', () => this.close())
    }, 0)

    return el
  }
}

// ── HTML builders ──────────────────────────────────────────────────────────────

const PIN_COLORS = [
  '#c5e8dc', '#81c784', '#ff8a65', '#ce93d8', '#ffcc80',
  '#80deea', '#c5e1a5', '#fff176', '#ef9a9a', '#90caf9',
]

let _pinColorIdx = 0
const _projectColorCache = new Map<string, string>()

function pinColor(projectId: string): string {
  if (!_projectColorCache.has(projectId)) {
    _projectColorCache.set(projectId, PIN_COLORS[_pinColorIdx++ % PIN_COLORS.length]!)
  }
  return _projectColorCache.get(projectId)!
}

/** The pin palette is fixed, so a pin's colour is a class (viewer-geomap-swatch-N), not an inline style. */
function swatchClass(color: string): string {
  return `viewer-geomap-swatch-${Math.max(0, PIN_COLORS.indexOf(color))}`
}

/** A Place's pin: the first two letters of its name, escaped as the popup's name is (a name like `<!` is text). */
export function buildPinHtml(loc: ProjectLocationEntry, active: boolean): string {
  const color = pinColor(loc.projectId)
  const label = escHtml(loc.name.slice(0, 2).toUpperCase())
  return `
    <div class="geomap-pin ${active ? 'geomap-pin-active' : ''} ${swatchClass(color)}">
      <span class="viewer-geomap-pin-label">${label}</span>
    </div>
  `
}

/** A Place's popup. Its address is drawn whatever it holds: one that is not text must not stop the pins after it. */
export function buildPopupHtml(loc: ProjectLocationEntry): string {
  const color = pinColor(loc.projectId)
  const name = loc.name
  const date = loc.capturedAt ? new Date(loc.capturedAt).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : null

  const mapUrl = `https://maps.google.com/maps?q=${loc.lat!.toFixed(6)},${loc.lng!.toFixed(6)}`

  return `
    <div class="viewer-geomap-popup-body">
      <div class="viewer-geomap-popup-head">
        <div class="viewer-geomap-popup-dot ${swatchClass(color)}"></div>
        <div class="viewer-geomap-popup-name">${escHtml(name)}</div>
      </div>
      ${loc.address ? `<div class="viewer-geomap-popup-address">${escHtml(loc.address)}</div>${osmCreditHtml('viewer-geomap-popup-credit')}` : ''}
      <div class="viewer-geomap-popup-coords">
        ${loc.lat!.toFixed(5)}°, ${loc.lng!.toFixed(5)}°<br>
        ${date ? `${date}<br>` : ''}
        ${loc.scanCount} scan${loc.scanCount === 1 ? '' : 's'}
      </div>
      <a href="${mapUrl}" target="_blank" rel="noopener noreferrer"
         class="viewer-geomap-popup-link">
        Open in Google Maps
      </a>
    </div>
  `
}
