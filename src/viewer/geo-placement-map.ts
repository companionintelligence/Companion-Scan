/**
 * The map placement editor (TAM-8 and the geo-map package of the 2026-12-04 review): one scan on a north-up map, at true scale,
 * where a person drags it into place, turns it to face the right way, or types its numbers, and saves.
 *
 * Everything it decides is src/viewer/geo-placement-model.ts's, which is tested without a browser; this module only draws that
 * state on a Leaflet map and hands it the person's input:
 *
 *  - the scan's footprint (its floor plan, else the rectangle of its bounds) through the placement the anchor gives, at true
 *    scale: every point goes through the exact ENU maths, so the footprint measures on the map what the room measures;
 *  - a move handle in the footprint's middle and a turn handle in front of it, which drag; buttons that nudge and turn by a step,
 *    for a keyboard or a hand that cannot drag;
 *  - the accuracy circle (`accuracyM` around the scan's origin) and the heading wedge (the heading, as wide as its uncertainty);
 *  - a compass rose: true north up, as the map is, and magnetic north where WMM2025 puts it today; Leaflet's metric scale bar;
 *  - the numbers: latitude, longitude, height with its datum, the TRUE heading with the magnetic reading beside it, the
 *    accuracies and where the numbers came from; undo and redo; save, a compare-and-swap on the revision the editor read.
 *
 * The basemap is the maps' own (src/geo/basemap-layer.ts: the Scan server's setting, its question for a third-party host, its
 * check of the tiles). Until tiles are drawing, and on an install with no basemap at all, the map shows a ground grid in round
 * metres instead (`groundGrid`), so true distances and north are still on screen and nothing fails for want of tiles.
 */
import type { BasemapHandle } from '../geo/basemap-layer.ts'
import { saveScanGeoPose, fetchScanGeoPose, type ScanGeoClientEnv } from '../world/scan-geo-client.ts'
import { offsetOnGround, type FootprintShape } from '../world/scan-geo.ts'
import type { ScanEarthAnchor } from '../world/types.ts'
import {
  formatField,
  GeoPlacementEditor,
  groundGrid,
  headingWords,
  niceStepM,
  saveDraft,
  type GeoPlacementField,
  type HeightDatumChoice,
} from './geo-placement-model.ts'

type Leaflet = typeof import('leaflet')
type LeafletMap = import('leaflet').Map
type LayerGroup = import('leaflet').LayerGroup
type Marker = import('leaflet').Marker

export interface GeoPlacementHost {
  /** The loaded world's share slug, or null when no Place is loaded. */
  worldSlug: () => string | null
  /** How the editor reaches the server: the page's fetch, and its paths with the page's access token. */
  env: () => ScanGeoClientEnv
  /** The scan's footprint in its own frame: its floor plan, else the rectangle of its bounds. Empty when nothing is loaded. */
  footprintOf: (scanId: string) => FootprintShape[]
  /** After a save: put the scan where the server placed it, and take the world again. */
  placed: (scanId: string, placement: number[]) => void
}

export interface GeoPlacementMap {
  open(scanId: string): Promise<void>
  close(): void
  isOpen(): boolean
}

const FIELDS: readonly GeoPlacementField[] = ['lat', 'lng', 'height', 'heading', 'accuracy', 'headingAccuracy']
/** One nudge, metres, and one turn step, degrees. */
const NUDGE_M = 0.5
const TURN_STEPS_DEG = [-5, -1, 1, 5] as const
/** The grid aims for a line about this many pixels apart. */
const GRID_TARGET_PX = 90

/** The dialog's look, shared with the Place on map dialog (./place-georef-map.ts), which uses the same classes. */
export const GEO_PLACEMENT_CSS = `
.geo-placement{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;background:rgba(2,12,18,0.62);}
.geo-placement[hidden]{display:none;}
.geo-placement-card{width:min(1100px,calc(100vw - 24px));height:min(760px,calc(100vh - 24px));display:flex;flex-direction:column;border-radius:12px;overflow:hidden;background:#0a222e;color:#eff0f0;border:1px solid rgba(114,221,212,0.35);font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;}
.geo-placement-head{display:flex;align-items:center;gap:12px;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.1);}
.geo-placement-head h2{flex:1;margin:0;font-size:15px;font-weight:700;}
.geo-placement-body{flex:1;display:flex;min-height:0;}
.geo-placement-map{flex:1;min-width:0;position:relative;background:#0a222e;}
.geo-placement-form{width:290px;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:8px;border-left:1px solid rgba(255,255,255,0.1);}
.geo-placement-form label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:rgba(239,240,240,0.8);}
.geo-placement-form input,.geo-placement-form select{min-height:32px;padding:0 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.22);background:rgba(255,255,255,0.06);color:#fff;font:inherit;}
.geo-placement-row{display:flex;flex-wrap:wrap;gap:6px;}
.geo-placement button{min-height:32px;padding:0 10px;border-radius:7px;border:1px solid rgba(255,255,255,0.26);background:rgba(255,255,255,0.08);color:#fff;font:inherit;font-weight:600;cursor:pointer;}
.geo-placement button[disabled]{opacity:0.45;cursor:default;}
.geo-placement button.geo-placement-save{background:#72ddd4;color:#062029;border-color:#72ddd4;}
.geo-placement-note{font-size:12px;color:rgba(239,240,240,0.72);}
.geo-placement-status{min-height:18px;font-size:12px;}
.geo-placement-status[data-tone="ok"]{color:#8be0a4;}
.geo-placement-status[data-tone="warn"]{color:#ffb74d;}
.geo-placement-status[data-tone="error"]{color:#ff8a80;}
.geo-placement-rose{position:absolute;left:10px;bottom:34px;z-index:900;width:64px;height:64px;pointer-events:none;}
.geo-placement-handle{width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#72ddd4;border:2px solid #062029;box-shadow:0 0 0 2px rgba(114,221,212,0.5);}
.geo-placement-handle.turn{background:#ffb74d;box-shadow:0 0 0 2px rgba(255,183,77,0.5);}
`

/** Puts the dialogs' stylesheet on the page once, however many of them are built. */
export function ensureGeoPlacementStyle(doc: Document): void {
  if (doc.getElementById('geo-placement-style')) return
  const style = doc.createElement('style')
  style.id = 'geo-placement-style'
  style.textContent = GEO_PLACEMENT_CSS
  doc.head.appendChild(style)
}

/** The compass rose of a north-up map: true north up, and magnetic north where WMM2025 puts it today, when it gives a figure. */
export function compassRoseSvg(declinationDeg: number | null): string {
  const magnetic = declinationDeg === null ? '' : `<g transform="rotate(${declinationDeg.toFixed(2)} 32 32)"><line x1="32" y1="32" x2="32" y2="9" stroke="#ffb74d" stroke-width="1.6" stroke-dasharray="3 2"/><text x="32" y="7" fill="#ffb74d" font-size="7" text-anchor="middle">MN</text></g>`
  return `<svg viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Compass: true north is up${declinationDeg === null ? '' : `, magnetic north ${Math.abs(declinationDeg).toFixed(1)} degrees ${declinationDeg >= 0 ? 'east' : 'west'}`}">`
    + '<circle cx="32" cy="32" r="22" fill="rgba(8,28,38,0.78)" stroke="rgba(255,255,255,0.35)"/>'
    + '<path d="M32 12 L37 32 L32 29 L27 32 Z" fill="#fff"/><path d="M32 52 L37 32 L32 35 L27 32 Z" fill="rgba(255,255,255,0.35)"/>'
    + '<text x="32" y="10" fill="#fff" font-size="8" font-weight="700" text-anchor="middle">N</text>'
    + magnetic + '</svg>'
}

export function createGeoPlacementMap(host: GeoPlacementHost, doc: Document = document): GeoPlacementMap {
  let root: HTMLElement | null = null
  let mapEl: HTMLElement | null = null
  let form: HTMLFormElement | null = null
  let statusEl: HTMLElement | null = null
  let titleEl: HTMLElement | null = null
  let magneticEl: HTMLElement | null = null
  let roseEl: HTMLElement | null = null
  let L: Leaflet | null = null
  let map: LeafletMap | null = null
  let drawn: LayerGroup | null = null
  let grid: LayerGroup | null = null
  let moveHandle: Marker | null = null
  let turnHandle: Marker | null = null
  let basemap: BasemapHandle | null = null
  let editor: GeoPlacementEditor | null = null
  let scanId: string | null = null
  let opener: Element | null = null
  let generation = 0
  /** A save is on its way: Save waits for it, and Close closes once it is answered (`closeWhenSaved`). */
  let saving = false
  let closeWhenSaved = false
  /** The handle being dragged: it stays under the pointer while the other follows the scan. */
  let dragging: 'move' | 'turn' | null = null

  const field = (name: string) => form?.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null

  function say(text: string, tone: 'ok' | 'warn' | 'error' | '' = ''): void {
    if (!statusEl) return
    statusEl.textContent = text
    statusEl.dataset['tone'] = tone
  }

  function build(): void {
    if (root) return
    ensureGeoPlacementStyle(doc)
    root = doc.createElement('div')
    root.className = 'geo-placement'
    root.hidden = true
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-labelledby', 'geo-placement-title')
    root.innerHTML = `
      <div class="geo-placement-card">
        <div class="geo-placement-head">
          <h2 id="geo-placement-title">Place on map</h2>
          <button type="button" data-action="close">Close</button>
        </div>
        <div class="geo-placement-body">
          <div class="geo-placement-map"></div>
          <form class="geo-placement-form" novalidate>
            <p class="geo-placement-note">Drag the middle handle to move the scan and the orange handle to turn it. The map is north-up and to scale.</p>
            <label>Latitude (WGS84) <input name="lat" inputmode="decimal" autocomplete="off"></label>
            <label>Longitude (WGS84) <input name="lng" inputmode="decimal" autocomplete="off"></label>
            <label>Height, m <input name="height" inputmode="decimal" autocomplete="off" placeholder="Kept as it is in the scene"></label>
            <label>Height measured from <select name="heightDatum">
              <option value="scene">Keep the scan's height in the Place</option>
            </select></label>
            <label>Heading, degrees from true north <input name="heading" inputmode="decimal" autocomplete="off"></label>
            <div class="geo-placement-note" data-role="magnetic" aria-live="polite"></div>
            <div class="geo-placement-row" aria-label="Turn">
              ${TURN_STEPS_DEG.map((step) => `<button type="button" data-turn="${step}">${step < 0 ? 'Left' : 'Right'} ${Math.abs(step)}°</button>`).join('')}
            </div>
            <div class="geo-placement-row" aria-label="Move ${NUDGE_M} m">
              <button type="button" data-nudge="0,1">North</button><button type="button" data-nudge="0,-1">South</button>
              <button type="button" data-nudge="-1,0">West</button><button type="button" data-nudge="1,0">East</button>
            </div>
            <label>Position accuracy, m <input name="accuracy" inputmode="decimal" autocomplete="off"></label>
            <label>Heading accuracy, degrees <input name="headingAccuracy" inputmode="decimal" autocomplete="off"></label>
            <label>The numbers come from <select name="source">
              <option value="map-click">This map</option>
              <option value="typed">Typed in</option>
              <option value="survey">A survey</option>
            </select></label>
            <div class="geo-placement-status" role="status" aria-live="polite"></div>
            <div class="geo-placement-row">
              <button type="button" data-action="undo">Undo</button>
              <button type="button" data-action="redo">Redo</button>
              <button type="submit" class="geo-placement-save">Save</button>
            </div>
          </form>
        </div>
      </div>`
    doc.body.appendChild(root)
    mapEl = root.querySelector('.geo-placement-map')
    form = root.querySelector('.geo-placement-form')
    statusEl = root.querySelector('.geo-placement-status')
    titleEl = root.querySelector('#geo-placement-title')
    magneticEl = root.querySelector('[data-role="magnetic"]')

    root.addEventListener('click', (event) => {
      const target = event.target as HTMLElement
      const button = target.closest('button')
      if (!button || !editor) {
        if (button?.dataset['action'] === 'close') close()
        return
      }
      if (button.dataset['action'] === 'close') close()
      else if (button.dataset['action'] === 'undo') { editor.undo(); render() }
      else if (button.dataset['action'] === 'redo') { editor.redo(); render() }
      else if (button.dataset['turn']) { editor.turnBy(Number(button.dataset['turn'])); render() }
      else if (button.dataset['nudge']) {
        const [east, north] = button.dataset['nudge'].split(',').map(Number) as [number, number]
        editor.moveCentreTo(offsetOnGround(editor.centre(), east * NUDGE_M, north * NUDGE_M))
        render()
      }
    })
    form!.addEventListener('change', (event) => {
      if (!editor) return
      const input = event.target as HTMLInputElement | HTMLSelectElement
      let problem: string | null = null
      if (input.name === 'heightDatum') problem = editor.setHeightDatum(input.value as HeightDatumChoice)
      else if (input.name === 'source') editor.setSource(input.value as ScanEarthAnchor['source'])
      else if ((FIELDS as readonly string[]).includes(input.name)) problem = editor.setField(input.name as GeoPlacementField, input.value)
      render()
      say(problem ?? '', problem ? 'warn' : '')
    })
    form!.addEventListener('submit', (event) => {
      event.preventDefault()
      void save()
    })
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      const typing = (event.target as HTMLElement).tagName === 'INPUT'
      if (!typing && editor && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) editor.redo()
        else editor.undo()
        render()
      }
    })
  }

  async function ensureMap(): Promise<boolean> {
    if (map && L) return true
    try {
      const [leaflet] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      L = leaflet
    } catch (error) {
      console.error('[geo-placement] Leaflet load failed:', error)
      return false
    }
    map = L.map(mapEl!, { zoomControl: true, maxZoom: 22, zoomSnap: 0.5 })
    L.control.scale({ metric: true, imperial: false, maxWidth: 160 }).addTo(map)
    drawn = L.layerGroup().addTo(map)
    grid = L.layerGroup().addTo(map)
    roseEl = doc.createElement('div')
    roseEl.className = 'geo-placement-rose'
    mapEl!.appendChild(roseEl)
    map.on('moveend zoomend resize', () => drawGrid())
    return true
  }

  /** The ground grid, drawn while no tiles are: true metres and north on a map with nothing under it. */
  function drawGrid(): void {
    if (!map || !L || !grid) return
    grid.clearLayers()
    if (basemap?.status().state === 'ready') return
    const size = map.getSize()
    if (size.x === 0 || size.y === 0) return
    const left = map.containerPointToLatLng([0, size.y / 2])
    const right = map.containerPointToLatLng([size.x, size.y / 2])
    const metresPerPixel = map.distance(left, right) / size.x
    const step = niceStepM(metresPerPixel * GRID_TARGET_PX)
    const centre = map.getCenter()
    for (const [a, b] of groundGrid({ lat: centre.lat, lng: centre.lng }, (size.x / 2) * metresPerPixel, (size.y / 2) * metresPerPixel, step)) {
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: 'rgba(255,255,255,0.14)', weight: 1, interactive: false }).addTo(grid)
    }
  }

  async function startBasemap(): Promise<void> {
    if (basemap || !map || !L) return
    try {
      const { attachBasemap } = await import('../geo/basemap-layer.ts')
      if (basemap || !map || !L) return
      basemap = attachBasemap({ L, map })
      drawGrid()
      await basemap.settled()
      drawGrid()
    } catch (error) {
      console.error('[geo-placement] basemap failed:', error)
    }
  }

  function handleIcon(kind: 'move' | 'turn') {
    return L!.divIcon({ className: '', html: `<div class="geo-placement-handle${kind === 'turn' ? ' turn' : ''}"></div>`, iconSize: [0, 0] })
  }

  function turnRadiusM(): number {
    if (!editor) return 5
    const centre = editor.centre()
    let far = 0
    for (const shape of editor.footprint()) {
      for (const p of shape.points) far = Math.max(far, map ? map.distance([centre.lat, centre.lng], [p.lat, p.lng]) : 0)
    }
    return Math.max(5, far + 3)
  }

  /** Draws the draft: the footprint, the circle, the wedge, the handles, the rose and the numbers. */
  function render(): void {
    if (!editor || !map || !L || !drawn) return
    const draft = editor.draft
    drawn.clearLayers()
    const radius = turnRadiusM()
    L.circle([draft.lat, draft.lng], { radius: draft.accuracyM, color: '#72ddd4', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(drawn)
    L.polygon(editor.headingWedge(radius * 1.4).map((p) => [p.lat, p.lng] as [number, number]), { color: '#ffb74d', weight: 1, fillOpacity: 0.18, interactive: false }).addTo(drawn)
    for (const shape of editor.footprint()) {
      const points = shape.points.map((p) => [p.lat, p.lng] as [number, number])
      if (shape.kind === 'ring') L.polygon(points, { color: '#72ddd4', weight: 2, fillOpacity: 0.12, interactive: false }).addTo(drawn)
      else L.polyline(points, { color: '#eff0f0', weight: 2, interactive: false }).addTo(drawn)
    }
    L.circleMarker([draft.lat, draft.lng], { radius: 4, color: '#062029', fillColor: '#ffffff', fillOpacity: 1, weight: 2, interactive: false }).addTo(drawn)

    const centre = editor.centre()
    const turnAt = editor.turnHandle(radius)
    if (!moveHandle) {
      moveHandle = L.marker([centre.lat, centre.lng], { draggable: true, icon: handleIcon('move'), title: 'Drag to move the scan', keyboard: true, zIndexOffset: 1000 }).addTo(map)
      moveHandle.on('dragstart', () => { dragging = 'move'; editor?.beginGesture() })
      moveHandle.on('drag', () => {
        const at = moveHandle!.getLatLng()
        editor?.moveCentreTo({ lat: at.lat, lng: at.lng })
        render()
      })
      moveHandle.on('dragend', () => { dragging = null; editor?.endGesture(); render() })
    }
    if (!turnHandle) {
      turnHandle = L.marker([turnAt.lat, turnAt.lng], { draggable: true, icon: handleIcon('turn'), title: 'Drag to turn the scan', keyboard: true, zIndexOffset: 1000 }).addTo(map)
      turnHandle.on('dragstart', () => { dragging = 'turn'; editor?.beginGesture() })
      turnHandle.on('drag', () => {
        const at = turnHandle!.getLatLng()
        editor?.turnHandleTo({ lat: at.lat, lng: at.lng })
        render()
      })
      turnHandle.on('dragend', () => { dragging = null; editor?.endGesture(); render() })
    }
    if (dragging !== 'move') moveHandle.setLatLng([centre.lat, centre.lng])
    if (dragging !== 'turn') turnHandle.setLatLng([turnAt.lat, turnAt.lng])

    const magnetic = editor.magnetic()
    if (roseEl) roseEl.innerHTML = compassRoseSvg(magnetic.ok ? magnetic.declinationDeg : null)
    if (magneticEl) magneticEl.textContent = headingWords(draft.headingDeg, magnetic)
    const focused = doc.activeElement
    for (const name of FIELDS) {
      const input = field(name) as HTMLInputElement | null
      if (input && input !== focused) input.value = formatField(name, draft)
    }
    const datum = field('heightDatum') as HTMLSelectElement | null
    if (datum) renderDatumChoices(datum)
    const source = field('source') as HTMLSelectElement | null
    if (source) source.value = draft.source
    const undo = root?.querySelector<HTMLButtonElement>('[data-action="undo"]')
    const redo = root?.querySelector<HTMLButtonElement>('[data-action="redo"]')
    if (undo) undo.disabled = !editor.canUndo()
    if (redo) redo.disabled = !editor.canRedo()
  }

  /**
   * The height datums the Place can use (`heightDatumChoices`): a height in any other is never applied to the scan, so the
   * select does not offer one. Rebuilt only when the choices change, so a select in use is not redrawn under the pointer.
   */
  function renderDatumChoices(select: HTMLSelectElement): void {
    if (!editor) return
    const choices = editor.heightDatumChoices()
    const key = choices.map((choice) => `${choice.value}:${choice.label}`).join('|')
    if (select.dataset['choices'] !== key) {
      select.dataset['choices'] = key
      select.replaceChildren(...choices.map((choice) => {
        const option = doc.createElement('option')
        option.value = choice.value
        option.textContent = choice.label
        return option
      }))
    }
    const draft = editor.draft
    select.value = draft.height === null ? 'scene' : draft.height.datum
  }

  async function save(): Promise<void> {
    const slug = host.worldSlug()
    if (!editor || !scanId || !slug || saving) return
    const problems = editor.problems()
    if (problems.length > 0) {
      say(problems.join(' '), 'error')
      return
    }
    say('Saving…')
    saving = true
    const mine = generation
    const sent = editor
    const id = scanId
    let closing = false
    try {
      // The scan is moved in the 3D view after every save the server took, even one whose dialog closed meanwhile.
      const { outcome, words } = await saveDraft(
        sent,
        (expectedRevision, anchor) => saveScanGeoPose(slug, id, expectedRevision, anchor, host.env()),
        (placement) => host.placed(id, placement),
      )
      if (mine !== generation || editor !== sent) return
      // A Close asked for while the save was on its way closes now that it is saved; on any other answer the dialog stays,
      // so the person reads why it was not.
      closing = closeWhenSaved && outcome.status === 'saved'
      render()
      say(words.text, words.tone)
    } finally {
      saving = false
      closeWhenSaved = false
    }
    if (closing) close()
  }

  async function open(id: string): Promise<void> {
    const slug = host.worldSlug()
    if (!slug) return
    build()
    const mine = ++generation
    opener = doc.activeElement
    scanId = id
    editor = null
    root!.hidden = false
    say('Reading where the scan is…')
    if (titleEl) titleEl.textContent = 'Place on map'
    const [reply, ready] = await Promise.all([fetchScanGeoPose(slug, id, host.env()), ensureMap()])
    if (mine !== generation) return
    if (!ready) {
      say('The map could not be loaded.', 'error')
      return
    }
    if (!reply) {
      say('The Scan server did not say where this scan is. Check the connection and try again.', 'error')
      return
    }
    if (titleEl) titleEl.textContent = `Place ${reply.name} on the map`
    const opened = GeoPlacementEditor.open(reply, host.footprintOf(id))
    if (!opened.ok) {
      say(opened.message, 'warn')
      return
    }
    editor = opened.editor
    map!.invalidateSize()
    const centre = editor.centre()
    map!.setView([centre.lat, centre.lng], 20)
    render()
    drawGrid()
    void startBasemap()
    const held = reply.anchor && reply.anchorHeld !== false
    say(held ? 'This scan is anchored on the map.' : reply.poseProblem?.message ?? 'Not anchored on the map yet: place it and save.', '')
    ;(field('lat') as HTMLInputElement | null)?.focus()
  }

  function close(): void {
    if (!root || root.hidden) return
    // While a save is on its way the question "close without saving?" would be wrong either way: wait for its answer.
    if (saving) {
      closeWhenSaved = true
      say('Saving… the editor closes once the save is done.')
      return
    }
    if (editor?.canUndo() && editor.unsaved() && !globalThis.confirm?.('Close without saving where the scan is?')) return
    generation++
    root.hidden = true
    editor = null
    scanId = null
    drawn?.clearLayers()
    moveHandle?.remove()
    turnHandle?.remove()
    moveHandle = null
    turnHandle = null
    dragging = null
    if (opener instanceof HTMLElement) opener.focus()
  }

  return { open, close, isOpen: () => !!root && !root.hidden }
}
