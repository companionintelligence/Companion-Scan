/**
 * The map plane in the two editors (G26): the View toggle and the panel of the desktop editor's 3D view (viewer.html, from
 * src/viewer/viewer.ts), and the switch of the headset editor (xr-world.html, from src/viewer/xr-world.ts).
 *
 * The hub files only hand over what they own and call `frame()` before each draw; everything else is here, and every
 * decision is src/viewer/map-plane-model.ts's (tests/unit/node/wp-geo-map-plane.test.ts):
 *
 *  - The toggle is on by default in a Place whose georeference places the map, off by default where only a phone's fix does,
 *    and disabled where nothing does; its tooltip says which (`mapPlaneToggle`). Nothing is asked of the Scan server or of a
 *    tile host until the plane is shown.
 *  - The basemap is the 2D maps' (`PlaneBasemap`): the Scan server's setting, the device's own answer about a third-party host,
 *    and a check of two tiles. Its words and buttons are in the panel, and while tiles are drawn their credit is too, as links;
 *    in a headset session, where no page is on screen, the plane draws it on the floor ahead (`MapPlane.setCredit`).
 *  - While the plane is shown the camera's near plane is at least `MAP_PLANE_MIN_NEAR_M`, so the plane 3 cm under the floor
 *    does not show through it; the camera's own near plane comes back when the plane is hidden.
 *  - In the desktop editor the selected scan can be nudged against the map (`MapNudge`): moved along the floor and turned about
 *    the vertical, unsaved until Save, back with Revert, and saved through the map placement dialog's own route, so the dialog
 *    and the 3D view agree.
 */
import * as THREE from 'three'
import { browserBasemapDeps } from '../geo/basemap-layer.ts'
import { attributionHtml, tileUrl } from '../geo/tile-source.ts'
import { fetchScanGeoPose, saveScanGeoPose, type ScanGeoClientEnv } from '../world/scan-geo-client.ts'
import type { FootprintShape } from '../world/scan-geo.ts'
import type { WorldProject } from '../world/types.ts'
import { MapPlane, type MapPlaneTileSource } from './map-plane.ts'
import {
  MAP_PLANE_DEFAULT_OPACITY,
  MAP_PLANE_MIN_NEAR_M,
  MAP_PLANE_MIN_OPACITY,
  MapNudge,
  mapPlaneSetup,
  mapPlaneToggle,
  NUDGE_DEFAULT_STEP_M,
  NUDGE_STEPS_M,
  NUDGE_TURNS_DEG,
  PlaneBasemap,
  planeBasemapActions,
  planeBasemapWords,
  planeCreditText,
  planeOpacity,
  pressStarted,
  XR_MAP_BUTTON,
  type MapPlaneSetupResult,
  type MapPlaneToggle,
  type PlaneBasemapDeps,
  type PlaneTiles,
} from './map-plane-model.ts'

/** How the plane asks for tiles: the checked basemap's addresses, signed when it is asked, and its status counters. */
function sourceOf(tiles: PlaneTiles, basemap: PlaneBasemap): MapPlaneTileSource {
  return {
    url: (tile) => tiles.access.sign(tileUrl(tiles.config.urlTemplate, tile, false)),
    crossOrigin: tiles.access.crossOrigin,
    maxZoom: tiles.config.maxZoom,
    retry: tiles.config.proxiedFrom !== undefined,
    loaded: () => basemap.tileLoaded(),
    failed: () => basemap.tileFailed(),
  }
}

/** What both editors share: the plane, its basemap, the toggle for the Place, and the camera's near plane while it shows. */
class PlaneDriver {
  readonly plane: MapPlane
  readonly basemap: PlaneBasemap
  setup: MapPlaneSetupResult | null = null
  toggle: MapPlaneToggle = mapPlaneToggle(null, null)
  /** Called when the basemap's state changes, so the page redraws its words. */
  onChange: () => void = () => undefined
  private worldKey: string | null = null
  private slug: string | null = null
  /** The person's choice per Place, for this page: a Place they turned it off in stays off when they come back to it. */
  private readonly choices = new Map<string, boolean>()
  private started = false
  private tiles: PlaneTiles | null = null
  private source: MapPlaneTileSource | null = null
  private ownNear: number | null = null

  constructor(deps: PlaneBasemapDeps, anisotropy: number) {
    this.plane = new MapPlane({ anisotropy })
    this.basemap = new PlaneBasemap(deps)
    this.basemap.onChange = () => {
      this.syncSource()
      this.onChange()
    }
  }

  /** The world the view draws. True when it is another Place, or the Place's location changed: the plane is laid out again. */
  setWorld(world: WorldProject | null): boolean {
    const key = world
      ? JSON.stringify([world.shareSlug, world.georefVersion ?? null, world.georeference ?? null, world.originGeoPose ?? null, world.localFrame?.axes ?? null])
      : null
    if (key === this.worldKey) return false
    this.worldKey = key
    this.slug = world?.shareSlug ?? null
    this.setup = world ? mapPlaneSetup(world) : null
    this.plane.setSetup(this.setup?.ok ? this.setup.setup : null)
    this.started = false
    this.refresh()
    return true
  }

  /** The person turned the plane on or off in this Place. */
  choose(on: boolean): void {
    if (this.slug) this.choices.set(this.slug, on)
    this.refresh()
  }

  refresh(): void {
    this.toggle = mapPlaneToggle(this.setup, this.slug === null ? null : this.choices.get(this.slug) ?? null)
    this.plane.setVisible(this.toggle.on)
    // The basemap is read once the plane is first shown in a Place, and checked at that Place's origin.
    if (this.toggle.on && !this.started && this.setup?.ok) {
      this.started = true
      void this.basemap.start(this.setup.setup.earth.origin)
    }
    this.syncSource()
  }

  private syncSource(): void {
    const tiles = this.basemap.tiles
    if (tiles !== this.tiles) {
      this.tiles = tiles
      this.source = tiles ? sourceOf(tiles, this.basemap) : null
    }
    this.plane.setSource(this.source)
  }

  /** The checked basemap's credits, or none. */
  get credits(): ReadonlyArray<{ text: string; href: string }> {
    return this.tiles?.config.attribution ?? []
  }

  /** Holds the camera's near plane at `MAP_PLANE_MIN_NEAR_M` or more while the plane shows, and gives its own back after. */
  nearFor(camera: THREE.PerspectiveCamera): void {
    if (this.plane.visible) {
      this.ownNear ??= camera.near
      const near = Math.max(this.ownNear, MAP_PLANE_MIN_NEAR_M)
      if (camera.near !== near) {
        camera.near = near
        camera.updateProjectionMatrix()
      }
    } else if (this.ownNear !== null) {
      camera.near = this.ownNear
      this.ownNear = null
      camera.updateProjectionMatrix()
    }
  }
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The basemap's words and buttons, and the credit while tiles are drawn, into the elements a panel gives. */
function renderBasemap(
  driver: PlaneDriver,
  doc: Document,
  parts: { status: HTMLElement | null; actions: HTMLElement | null; credit: HTMLElement | null },
): void {
  const words = planeBasemapWords(driver.basemap.status)
  if (parts.status) parts.status.innerHTML = `<strong>${escapeText(words.headline)}</strong>${words.detail ? ` ${escapeText(words.detail)}` : ''}`
  if (parts.actions) {
    parts.actions.replaceChildren(...planeBasemapActions(driver.basemap.status, driver.basemap.revocable).map(({ action, label }) => {
      const button = doc.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.addEventListener('click', () => {
        if (action === 'allow') void driver.basemap.allow()
        else if (action === 'retry') void driver.basemap.retry()
        else driver.basemap.decline()
      })
      return button
    }))
  }
  if (parts.credit) {
    const drawing = driver.plane.drawingTiles && driver.credits.length > 0
    parts.credit.hidden = !drawing
    // The credits were checked to be https links and are escaped (`attributionHtml`), so a setting cannot put markup here.
    if (drawing) parts.credit.innerHTML = `Map: ${attributionHtml(driver.credits)}`
  }
}

/** The placement a scan root shows now, as the column-major 16 numbers the server's placements are. */
function shownOf(root: THREE.Object3D): number[] {
  root.updateMatrix()
  return root.matrix.toArray()
}

// ── The desktop editor ─────────────────────────────────────────────────────────────────────────────────────

/** What src/viewer/viewer.ts owns and the plane needs. Everything is read when it is used, so a Place switch needs no re-wiring. */
export interface EditorMapPlaneHost {
  scene(): THREE.Scene | null
  world(): WorldProject | null
  camera(): THREE.PerspectiveCamera | null
  renderer(): THREE.WebGLRenderer | null
  selectedScanId(): string | null
  scanRoot(scanId: string): THREE.Object3D | null
  /** A nudge moved a scan, not saved yet: show it there, and stand the gizmo on where it is now. */
  nudged(scanId: string, placement: number[]): void
  /** The server holds `placement` for the scan: what the map placement dialog calls after a save (`scanPlacedOnMap`). */
  placed(scanId: string, placement: number[]): void
  worldSlug(): string | null
  env(): ScanGeoClientEnv
  footprintOf(scanId: string): FootprintShape[]
}

export interface EditorMapPlane {
  /** Before each draw of the 3D view. */
  frame(): void
  /** The server holds `placement` for a scan, from a save here or on the map dialog: a nudge made before it ends. */
  scanPlaced(scanId: string, placement: number[]): void
}

const EDITOR_CSS = `
#map-plane-panel{position:absolute;right:14px;bottom:62px;z-index:1000001;width:256px;max-width:calc(100% - 28px);box-sizing:border-box;padding:8px 10px;border-radius:10px;background:rgba(8,28,38,0.92);border:1px solid rgba(255,255,255,0.12);color:#eff0f0;font:12px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;}
#map-plane-panel[hidden]{display:none;}
.map-plane-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:700;}
.map-plane-head label{display:flex;align-items:center;gap:6px;font-weight:400;color:rgba(239,240,240,0.8);}
.map-plane-head input{width:84px;accent-color:#72ddd4;}
.map-plane-status,.map-plane-credit,.map-plane-nudge-status{margin:4px 0 0;color:rgba(239,240,240,0.82);}
.map-plane-status strong{color:#fff;}
.map-plane-credit a{color:#72ddd4;}
.map-plane-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:5px;}
.map-plane-row:empty{display:none;}
#map-plane-panel button,#map-plane-panel select{min-height:26px;padding:0 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.26);background:rgba(255,255,255,0.08);color:#fff;font:inherit;font-weight:600;cursor:pointer;}
#map-plane-panel button[disabled]{opacity:0.45;cursor:default;}
#map-plane-panel button.map-plane-save{background:#72ddd4;color:#062029;border-color:#72ddd4;}
.map-plane-nudge{margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.1);}
.map-plane-nudge-status[data-tone="warn"]{color:#ffb74d;}
.map-plane-nudge-status[data-tone="error"]{color:#ff8a80;}
.map-plane-nudge-status[data-tone="ok"]{color:#8be0a4;}
@media (pointer: coarse){#map-plane-panel{font-size:14px;}#map-plane-panel button,#map-plane-panel select{min-height:44px;}}
`

/** The map plane of the desktop editor's 3D view, its View toggle (`#view-toggle-map-plane`) and its panel (`#map-plane-panel`). */
export function createEditorMapPlane(host: EditorMapPlaneHost, doc: Document = document): EditorMapPlane {
  let driver: PlaneDriver | null = null
  let panel: HTMLElement | null = null
  let toggleInput: HTMLInputElement | null = null
  let signature = ''
  let stepM = NUDGE_DEFAULT_STEP_M
  /** Each scan's nudge, while one is open or has something to say: a scan nudged and left unsaved keeps its draft. */
  const nudges = new Map<string, MapNudge>()
  const part = <T extends HTMLElement>(role: string): T | null => panel?.querySelector<T>(`[data-role="${role}"]`) ?? null

  function build(renderer: THREE.WebGLRenderer): PlaneDriver {
    const made = new PlaneDriver(browserBasemapDeps(), renderer.capabilities.getMaxAnisotropy())
    made.onChange = () => { signature = '' }
    const style = doc.createElement('style')
    style.textContent = EDITOR_CSS
    doc.head.appendChild(style)
    toggleInput = doc.getElementById('view-toggle-map-plane') as HTMLInputElement | null
    toggleInput?.addEventListener('change', () => {
      made.choose(toggleInput!.checked)
      signature = ''
    })
    panel = doc.getElementById('map-plane-panel')
    if (panel) {
      panel.setAttribute('aria-label', 'Map under the scans')
      panel.innerHTML = `
        <div class="map-plane-head"><span>Map under the scans</span>
          <label>Opacity <input type="range" min="${MAP_PLANE_MIN_OPACITY}" max="1" step="0.05" value="${MAP_PLANE_DEFAULT_OPACITY}" data-role="opacity" aria-label="Map opacity"></label></div>
        <p class="map-plane-status" data-role="status" role="status" aria-live="polite"></p>
        <div class="map-plane-row" data-role="actions"></div>
        <p class="map-plane-credit" data-role="credit" hidden></p>
        <div class="map-plane-nudge" data-role="nudge" hidden>
          <div class="map-plane-row"><button type="button" data-action="nudge-start">Nudge the selected scan on the map</button></div>
          <div data-role="nudge-controls" hidden>
            <div class="map-plane-row"><label>Step <select data-role="step" aria-label="Nudge step">${NUDGE_STEPS_M.map((m) => `<option value="${m}"${m === NUDGE_DEFAULT_STEP_M ? ' selected' : ''}>${m} m</option>`).join('')}</select></label></div>
            <div class="map-plane-row" aria-label="Move along the floor">
              <button type="button" data-move="0,1">North</button><button type="button" data-move="0,-1">South</button>
              <button type="button" data-move="-1,0">West</button><button type="button" data-move="1,0">East</button>
            </div>
            <div class="map-plane-row" aria-label="Turn about the vertical">
              ${NUDGE_TURNS_DEG.map((deg) => `<button type="button" data-turn="${deg}">${deg < 0 ? 'Left' : 'Right'} ${Math.abs(deg)}°</button>`).join('')}
            </div>
            <div class="map-plane-row">
              <button type="button" data-action="nudge-undo">Undo</button>
              <button type="button" data-action="nudge-revert">Revert</button>
              <button type="button" class="map-plane-save" data-action="nudge-save">Save</button>
            </div>
          </div>
          <p class="map-plane-nudge-status" data-role="nudge-status" role="status" aria-live="polite"></p>
        </div>`
      part<HTMLInputElement>('opacity')?.addEventListener('input', (event) => {
        made.plane.setOpacity(planeOpacity((event.target as HTMLInputElement).value))
      })
      part<HTMLSelectElement>('step')?.addEventListener('change', (event) => {
        const value = Number((event.target as HTMLSelectElement).value)
        if (NUDGE_STEPS_M.includes(value)) stepM = value
      })
      panel.addEventListener('click', (event) => {
        const button = (event.target as HTMLElement).closest('button')
        const scanId = host.selectedScanId()
        if (!button || !scanId) return
        if (button.dataset['action'] === 'nudge-start') void startNudge(scanId)
        else if (button.dataset['action'] === 'nudge-save') void saveNudge(scanId)
        else if (button.dataset['action'] === 'nudge-undo') show(scanId, nudges.get(scanId)?.undo() ?? null)
        else if (button.dataset['action'] === 'nudge-revert') show(scanId, nudges.get(scanId)?.revert() ?? null)
        else if (button.dataset['move']) {
          const [east, north] = button.dataset['move'].split(',').map(Number) as [number, number]
          show(scanId, nudges.get(scanId)?.move(east * stepM, north * stepM) ?? null)
        } else if (button.dataset['turn']) {
          show(scanId, nudges.get(scanId)?.turn(Number(button.dataset['turn'])) ?? null)
        }
      })
    }
    return made
  }

  function show(scanId: string, placement: number[] | null): void {
    if (placement) host.nudged(scanId, placement)
    signature = ''
  }

  async function startNudge(scanId: string): Promise<void> {
    const slug = host.worldSlug()
    if (!slug) return
    const nudge = nudges.get(scanId) ?? new MapNudge(scanId)
    nudges.set(scanId, nudge)
    nudge.words = { tone: '', text: 'Reading where the scan is…' }
    signature = ''
    const reply = await fetchScanGeoPose(slug, scanId, host.env())
    if (nudges.get(scanId) !== nudge || host.worldSlug() !== slug) return
    signature = ''
    if (!reply) {
      nudge.words = { tone: 'error', text: 'The Scan server did not say where this scan is. Check the connection and try again.' }
      return
    }
    const root = host.scanRoot(scanId)
    nudge.start(reply, host.footprintOf(scanId), root ? shownOf(root) : null)
  }

  async function saveNudge(scanId: string): Promise<void> {
    const slug = host.worldSlug()
    const nudge = nudges.get(scanId)
    if (!slug || !nudge) return
    signature = ''
    await nudge.save(
      (expectedRevision, anchor) => saveScanGeoPose(slug, scanId, expectedRevision, anchor, host.env()),
      (placement) => host.placed(scanId, placement),
    )
    signature = ''
  }

  function render(made: PlaneDriver): void {
    const selected = host.selectedScanId()
    const nudge = selected ? nudges.get(selected) ?? null : null
    const toggle = made.toggle
    const next = JSON.stringify([
      toggle, made.basemap.status, made.basemap.revocable, made.plane.drawingTiles, selected,
      nudge && [nudge.open, nudge.saving, nudge.changed(), nudge.editor?.canUndo() ?? false, nudge.words],
    ])
    if (next === signature) return
    signature = next
    if (toggleInput) {
      toggleInput.checked = toggle.on
      toggleInput.disabled = !toggle.enabled
      const row = toggleInput.closest('label')
      if (row) {
        row.title = toggle.title
        row.classList.toggle('is-disabled', !toggle.enabled)
      }
    }
    if (!panel) return
    panel.hidden = !toggle.on
    renderBasemap(made, doc, { status: part('status'), actions: part('actions'), credit: part('credit') })
    const section = part('nudge')
    if (section) section.hidden = selected === null
    const controls = part('nudge-controls')
    if (controls) controls.hidden = !nudge?.open
    const start = panel.querySelector<HTMLButtonElement>('[data-action="nudge-start"]')
    if (start) {
      start.hidden = !!nudge?.open
      start.disabled = !!nudge?.saving
    }
    const busy = !nudge?.open || nudge.saving
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-move], [data-turn]')) button.disabled = busy
    const undo = panel.querySelector<HTMLButtonElement>('[data-action="nudge-undo"]')
    if (undo) undo.disabled = busy || !nudge?.editor?.canUndo()
    for (const action of ['nudge-revert', 'nudge-save']) {
      const button = panel.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
      if (button) button.disabled = busy || !nudge?.changed()
    }
    const status = part('nudge-status')
    if (status) {
      status.textContent = nudge?.words.text ?? ''
      status.dataset['tone'] = nudge?.words.tone ?? ''
    }
  }

  return {
    frame() {
      const scene = host.scene()
      const camera = host.camera()
      const renderer = host.renderer()
      if (!scene || !camera || !renderer) return
      driver ??= build(renderer)
      const made = driver
      // A Place switch builds a new scene: the plane goes into it.
      if (made.plane.group.parent !== scene) scene.add(made.plane.group)
      if (made.setWorld(host.world())) {
        for (const nudge of nudges.values()) nudge.close()
        nudges.clear()
        signature = ''
      }
      made.refresh()
      made.nearFor(camera)
      const viewport = renderer.domElement.parentElement ?? renderer.domElement
      made.plane.update({ camera, fovYDeg: camera.fov, aspect: camera.aspect, heightPx: viewport.clientHeight || 600, farM: camera.far }, performance.now())
      const selected = host.selectedScanId()
      for (const [scanId, nudge] of nudges) {
        const root = host.scanRoot(scanId)
        const wasOpen = nudge.open
        if (!nudge.follow(root ? shownOf(root) : null) && wasOpen) signature = ''
        if (!nudge.open && !nudge.saving && scanId !== selected) nudges.delete(scanId)
      }
      render(made)
    },
    scanPlaced(scanId, placement) {
      nudges.get(scanId)?.placed(placement)
      signature = ''
    },
  }
}

// ── The headset editor ─────────────────────────────────────────────────────────────────────────────────────

export interface XrMapPlaneHost {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  /** The page's camera: in a session three gives it the headset's pose and field of view every frame. */
  camera: THREE.PerspectiveCamera
  /** Where the switch goes (`#xr-map`), or null for none. */
  container: HTMLElement | null
}

export interface XrMapPlane {
  /** The world the page opened. */
  setWorld(world: WorldProject): void
  /** Each frame, before the scene is drawn: the input sources are the controllers', for the thumbstick press in a session. */
  frame(inputSources: ReadonlyArray<XRInputSource | null>): void
}

// Rows of 48 px and text of 14 px or more: the headset browser's targets, as xr-world.html's own rows have.
const XR_CSS = `
.xr-map{margin-top:12px;border-top:1px solid var(--edge,rgba(239,240,240,0.18));padding-top:6px;}
.xr-map[hidden]{display:none;}
.xr-map-switch{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;font-size:15px;font-weight:700;cursor:pointer;}
.xr-map-switch input{width:28px;height:28px;accent-color:var(--accent,#72ddd4);cursor:pointer;}
.xr-map-switch input:disabled{cursor:not-allowed;}
.xr-map-opacity{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;font-size:14px;color:var(--ink-soft,rgba(248,250,252,0.7));}
.xr-map-opacity input{flex:1;max-width:220px;height:28px;accent-color:var(--accent,#72ddd4);}
.xr-map-status,.xr-map-credit,.xr-map-help{margin:4px 0;font-size:14px;line-height:1.5;color:var(--ink-soft,rgba(248,250,252,0.7));}
.xr-map-status strong,.xr-map-help strong{color:var(--ink,#eff0f0);}
.xr-map-credit a{color:var(--accent,#72ddd4);}
.xr-map-actions{display:flex;flex-wrap:wrap;gap:8px;}
.xr-map-actions:empty{display:none;}
.xr-map-actions button{min-height:48px;padding:0 16px;border-radius:999px;border:1px solid rgba(114,221,212,0.5);background:rgba(114,221,212,0.16);color:var(--accent,#72ddd4);font:inherit;font-size:15px;font-weight:700;cursor:pointer;}
`

/** The map plane of the headset editor, and its switch, opacity and words in the page's panel (`#xr-map`). */
export function createXrMapPlane(host: XrMapPlaneHost, doc: Document = document): XrMapPlane {
  const driver = new PlaneDriver(browserBasemapDeps(), host.renderer.capabilities.getMaxAnisotropy())
  host.scene.add(driver.plane.group)
  const container = host.container
  let signature = ''
  let held: boolean[] = []
  driver.onChange = () => { signature = '' }

  if (container) {
    const style = doc.createElement('style')
    style.textContent = XR_CSS
    doc.head.appendChild(style)
    container.classList.add('xr-map')
    container.innerHTML = `
      <label class="xr-map-switch"><span>Map under the scans</span><input type="checkbox" data-role="toggle"></label>
      <label class="xr-map-opacity">Opacity <input type="range" min="${MAP_PLANE_MIN_OPACITY}" max="1" step="0.05" value="${MAP_PLANE_DEFAULT_OPACITY}" data-role="opacity" aria-label="Map opacity"></label>
      <p class="xr-map-status" data-role="status" role="status" aria-live="polite"></p>
      <div class="xr-map-actions" data-role="actions"></div>
      <p class="xr-map-credit" data-role="credit" hidden></p>
      <p class="xr-map-help"><strong>Thumbstick press</strong> in VR shows or hides the map.</p>`
    container.querySelector<HTMLInputElement>('[data-role="toggle"]')?.addEventListener('change', (event) => {
      driver.choose((event.target as HTMLInputElement).checked)
      signature = ''
    })
    container.querySelector<HTMLInputElement>('[data-role="opacity"]')?.addEventListener('input', (event) => {
      driver.plane.setOpacity(planeOpacity((event.target as HTMLInputElement).value))
    })
  }

  function render(): void {
    if (!container) return
    const next = JSON.stringify([driver.toggle, driver.basemap.status, driver.basemap.revocable, driver.plane.drawingTiles])
    if (next === signature) return
    signature = next
    container.hidden = false
    const toggle = container.querySelector<HTMLInputElement>('[data-role="toggle"]')
    if (toggle) {
      toggle.checked = driver.toggle.on
      toggle.disabled = !driver.toggle.enabled
      const row = toggle.closest('label')
      if (row) row.title = driver.toggle.title
    }
    const status = container.querySelector<HTMLElement>('[data-role="status"]')
    if (!driver.toggle.on) {
      if (status) status.textContent = driver.toggle.title
      container.querySelector<HTMLElement>('[data-role="actions"]')?.replaceChildren()
      const credit = container.querySelector<HTMLElement>('[data-role="credit"]')
      if (credit) credit.hidden = true
      return
    }
    renderBasemap(driver, doc, {
      status,
      actions: container.querySelector('[data-role="actions"]'),
      credit: container.querySelector('[data-role="credit"]'),
    })
  }

  return {
    setWorld(world) {
      driver.setWorld(world)
      signature = ''
    },
    frame(inputSources) {
      const presenting = host.renderer.xr.isPresenting
      if (presenting) {
        const pressed = pressStarted(inputSources.map((source) => source?.gamepad?.buttons[XR_MAP_BUTTON]?.pressed === true), held)
        held = pressed.held
        if (pressed.fired && driver.toggle.enabled) driver.choose(!driver.toggle.on)
      } else {
        held = []
      }
      driver.refresh()
      const camera = host.camera
      // In a session three copies the headset's projection into the camera at each draw; its width over height is the
      // projection's. Read before `nearFor`, which rebuilds the projection from the page's own aspect when it moves the near plane.
      const projection = camera.projectionMatrix.elements
      const aspect = presenting && projection[0] ? projection[5]! / projection[0] : camera.aspect
      const eye = presenting ? (host.renderer.xr.getCamera().cameras[0] as { viewport?: THREE.Vector4 } | undefined)?.viewport : undefined
      const heightPx = eye?.w || host.renderer.domElement.clientHeight || 1000
      driver.nearFor(camera)
      driver.plane.setCredit(presenting && driver.plane.drawingTiles ? planeCreditText(driver.credits) || null : null)
      driver.plane.update({ camera, fovYDeg: camera.fov, aspect, heightPx, farM: camera.far }, performance.now())
      render()
    },
  }
}
