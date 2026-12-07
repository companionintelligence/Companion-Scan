/**
 * The Place on map dialog (G29 of the 2026-12-04 review): the Place's own origin and heading on a north-up map at true scale, where
 * a person drags the origin, turns the Place about it, or types its numbers, and saves its location; with Clear location and the
 * History of its locations beside them.
 *
 * Everything it decides is ./place-georef-model.ts's and ./place-georef-history.ts's, which are tested without a browser; this
 * module only draws that state on a Leaflet map, in the TAM-8 dialog's look (./geo-placement-map.ts: its classes, its compass
 * rose, its ground grid when there are no tiles), and hands it the person's input:
 *
 *  - the origin handle (the Place frame's first marker) and the turn handle along its +Z axis, toward its second marker; buttons
 *    that nudge the origin and turn the Place by a step, for a keyboard or a hand that cannot drag;
 *  - the accuracy circle round the origin and the heading wedge, as wide as the heading's uncertainty;
 *  - the Place's scans where the draft would put them, each in the style of what it does (moves and turns with the Place, moved
 *    by hand, or held on the map), with a legend that says which is which;
 *  - the numbers: latitude, longitude, the TRUE heading with the magnetic reading beside it, the accuracies and where the numbers
 *    came from; undo and redo; Save as approximate and Confirm, the two saves of the Place location panel.
 *
 * Every request is the georeference client's (src/world/georef-client.ts): the Place read, the compass estimate, the save
 * (`PUT /projects/:id/georeference`, a compare-and-swap on the version read), and through ./place-georef-history.ts the clear and
 * the history. All of them are `/projects` routes, behind the server's session guard. A save the server took is handed to the
 * editor (`changed`) even when the dialog was closed while it was on its way, so the 3D view reads the world again.
 */
import type { BasemapHandle } from '../geo/basemap-layer.ts'
import { adoptGeoreferenceOutcome, fetchGeoreferenceSeed, fetchPlaceRecord, saveGeoreference, savedVersionOf } from '../world/georef-client.ts'
import type { FootprintShape } from '../world/scan-geo.ts'
import type { Project } from '../world/types.ts'
import { compassRoseSvg, ensureGeoPlacementStyle } from './geo-placement-map.ts'
import { groundGrid, headingWords, niceStepM } from './geo-placement-model.ts'
import { CONFIRM_LABEL, EARLIER_FRAME_TEXT, isEarlierFrame, SAVE_APPROXIMATE_LABEL, savedStatusText } from './georeference-form.ts'
import { HISTORY_LABEL, mountPlaceLocationHistory, type PlaceLocationHistory } from './place-georef-history.ts'
import {
  formatPlaceField,
  LEGACY_WORLD_TEXT,
  NO_PLACE_TEXT,
  notDrawnText,
  PLACE_ON_MAP_HINT,
  PLACE_ON_MAP_LABEL,
  PlaceGeorefEditor,
  ROLE_WORDS,
  scansOnDraft,
  sourceWords,
  startText,
  turnRadiusM,
  type PlaceGeorefField,
  type PlaceWorld,
  type ScanOnDraftRole,
} from './place-georef-model.ts'

type Leaflet = typeof import('leaflet')
type LeafletMap = import('leaflet').Map
type LayerGroup = import('leaflet').LayerGroup
type Marker = import('leaflet').Marker

export interface PlaceGeorefMapHost {
  /** The Place being edited, or null when the world has none. */
  projectId: () => string | null
  /** The Place's world as the editor holds it now: what places the scans the map draws. */
  world: () => PlaceWorld | null
  /** A scan's footprint in its own frame: its floor plan, else the rectangle of its bounds. Empty when it is not drawn. */
  footprintOf: (scanId: string) => FootprintShape[]
  /** A save, a clear or a revert reached the server: read the Place and its world again. */
  changed: () => void
}

export interface PlaceGeorefMap {
  open(): Promise<void>
  close(): void
  isOpen(): boolean
}

const FIELDS: readonly PlaceGeorefField[] = ['lat', 'lng', 'bearing', 'accuracy', 'bearingAccuracy']
/** One nudge of the origin, metres, and the turn steps, degrees. */
const NUDGE_M = 0.5
const TURN_STEPS_DEG = [-5, -1, 1, 5] as const
const GRID_TARGET_PX = 90

/** How each kind of scan is drawn: the legend's swatch and the outline share it. */
const ROLE_STYLE: Readonly<Record<ScanOnDraftRole, { color: string; dashArray?: string }>> = {
  follows: { color: '#72ddd4' },
  'by-hand': { color: '#eff0f0', dashArray: '6 4' },
  stays: { color: '#9aa5ab', dashArray: '2 4' },
}

/** The dialog's own rules, on top of the TAM-8 dialog's. No text under 12px; buttons a finger can hit. */
const CSS = `
.place-georef-warn{color:#ffb74d;}
.place-georef-legend{list-style:none;margin:0;padding:0;display:grid;gap:3px;font-size:12px;color:rgba(239,240,240,0.8);}
.place-georef-legend li{display:flex;align-items:center;gap:6px;}
.place-georef-swatch{flex:none;width:18px;height:0;border-top:2px solid #72ddd4;}
.place-georef-swatch[data-role="by-hand"]{border-top:2px dashed #eff0f0;}
.place-georef-swatch[data-role="stays"]{border-top:2px dotted #9aa5ab;}
.place-georef details summary{cursor:pointer;font-size:12px;font-weight:600;}
.place-georef .georef-history-list{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:8px;}
.place-georef .georef-history-row{display:grid;gap:2px;font-size:12px;}
.place-georef .georef-history-title{font-weight:600;}
.place-georef .georef-history-ended{color:rgba(239,240,240,0.72);}
@media (pointer: coarse){.place-georef button{min-height:44px;}}
`

export function createPlaceGeorefMap(host: PlaceGeorefMapHost, doc: Document = document): PlaceGeorefMap {
  let root: HTMLElement | null = null
  let mapEl: HTMLElement | null = null
  let form: HTMLFormElement | null = null
  let statusEl: HTMLElement | null = null
  let titleEl: HTMLElement | null = null
  let L: Leaflet | null = null
  let map: LeafletMap | null = null
  let drawn: LayerGroup | null = null
  let grid: LayerGroup | null = null
  let originHandle: Marker | null = null
  let turnHandle: Marker | null = null
  let roseEl: HTMLElement | null = null
  let basemap: BasemapHandle | null = null
  let editor: PlaceGeorefEditor | null = null
  /** The Place as the dialog read it: its record and its version are what a save, a clear and a revert name. */
  let place: Project | null = null
  let history: PlaceLocationHistory | null = null
  let opener: Element | null = null
  let generation = 0
  /** A save is on its way: the saves wait for it, and Close closes once it is answered (`closeWhenSaved`). */
  let saving = false
  let closeWhenSaved = false
  let dragging: 'origin' | 'turn' | null = null

  const part = <T extends HTMLElement = HTMLElement>(role: string) => root?.querySelector<T>(`[data-role="${role}"]`) ?? null
  const field = (name: string) => form?.elements.namedItem(name) as HTMLInputElement | null

  function say(text: string, tone: 'ok' | 'warn' | 'error' | '' = ''): void {
    if (!statusEl) return
    statusEl.textContent = text
    statusEl.dataset['tone'] = tone
  }

  function build(): void {
    if (root) return
    ensureGeoPlacementStyle(doc)
    const style = doc.createElement('style')
    style.textContent = CSS
    doc.head.appendChild(style)
    root = doc.createElement('div')
    root.className = 'geo-placement place-georef'
    root.hidden = true
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-labelledby', 'place-georef-title')
    // Fixed text only: every name, number and message is written with textContent below.
    root.innerHTML = `
      <div class="geo-placement-card">
        <div class="geo-placement-head">
          <h2 id="place-georef-title"></h2>
          <button type="button" data-action="close">Close</button>
        </div>
        <div class="geo-placement-body">
          <div class="geo-placement-map"></div>
          <form class="geo-placement-form" novalidate>
            <p class="geo-placement-note" data-role="hint"></p>
            <div class="geo-placement-note" data-role="saved" aria-live="polite"></div>
            <div class="geo-placement-note place-georef-warn" data-role="earlier" hidden></div>
            <label>Latitude (WGS84) <input name="lat" inputmode="decimal" autocomplete="off"></label>
            <label>Longitude (WGS84) <input name="lng" inputmode="decimal" autocomplete="off"></label>
            <label>Heading, degrees from true north <input name="bearing" inputmode="decimal" autocomplete="off"></label>
            <div class="geo-placement-note" data-role="magnetic" aria-live="polite"></div>
            <div class="geo-placement-row" aria-label="Turn the Place">
              ${TURN_STEPS_DEG.map((step) => `<button type="button" data-turn="${step}">${step < 0 ? 'Left' : 'Right'} ${Math.abs(step)}°</button>`).join('')}
            </div>
            <div class="geo-placement-row" aria-label="Move the origin ${NUDGE_M} m">
              <button type="button" data-nudge="0,1">North</button><button type="button" data-nudge="0,-1">South</button>
              <button type="button" data-nudge="-1,0">West</button><button type="button" data-nudge="1,0">East</button>
            </div>
            <label>Location accuracy, m <input name="accuracy" inputmode="decimal" autocomplete="off"></label>
            <label>Heading accuracy, degrees <input name="bearingAccuracy" inputmode="decimal" autocomplete="off"></label>
            <div class="geo-placement-note" data-role="source"></div>
            <div class="geo-placement-note place-georef-warn" data-role="height" hidden></div>
            <ul class="place-georef-legend" data-role="legend"></ul>
            <div class="geo-placement-note" data-role="not-drawn" hidden></div>
            <div class="geo-placement-status" role="status" aria-live="polite"></div>
            <div class="geo-placement-row">
              <button type="button" data-action="undo">Undo</button>
              <button type="button" data-action="redo">Redo</button>
            </div>
            <div class="geo-placement-row">
              <button type="button" class="geo-placement-save" data-action="save"></button>
              <button type="button" data-action="confirm"></button>
            </div>
            <div class="geo-placement-row">
              <button type="button" data-role="clear"></button>
            </div>
            <details data-role="history">
              <summary></summary>
              <p class="geo-placement-note" data-role="history-note" hidden></p>
              <ol class="georef-history-list" data-role="history-list"></ol>
            </details>
          </form>
        </div>
      </div>`
    doc.body.appendChild(root)
    mapEl = root.querySelector('.geo-placement-map')
    form = root.querySelector('.geo-placement-form')
    statusEl = root.querySelector('.geo-placement-status')
    titleEl = root.querySelector('#place-georef-title')
    titleEl!.textContent = PLACE_ON_MAP_LABEL
    part('hint')!.textContent = PLACE_ON_MAP_HINT
    root.querySelector('[data-action="save"]')!.textContent = SAVE_APPROXIMATE_LABEL
    root.querySelector('[data-action="confirm"]')!.textContent = CONFIRM_LABEL
    root.querySelector('[data-role="history"] summary')!.textContent = HISTORY_LABEL

    history = mountPlaceLocationHistory({
      projectId: host.projectId,
      place: () => place,
      busy: () => saving,
      hasDraft: () => editor?.changed() === true,
      // A clear or a revert moved the Place: the 3D view reads the world again, and the dialog starts again from the Place.
      changed: () => {
        host.changed()
        void reread()
      },
      say: (text, tone) => say(text, tone === 'error' ? 'error' : 'ok'),
    }, {
      clear: part<HTMLButtonElement>('clear')!,
      history: part<HTMLDetailsElement>('history')!,
      list: part('history-list')!,
      note: part('history-note')!,
    })

    root.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest('button')
      if (!button) return
      const action = button.dataset['action']
      if (action === 'close') {
        close()
        return
      }
      if (!editor) return
      if (action === 'undo') editor.undo()
      else if (action === 'redo') editor.redo()
      else if (action === 'save' || action === 'confirm') {
        void save(action === 'confirm')
        return
      } else if (button.dataset['turn']) editor.turnBy(Number(button.dataset['turn']))
      else if (button.dataset['nudge']) {
        const [east, north] = button.dataset['nudge'].split(',').map(Number) as [number, number]
        editor.moveBy(east * NUDGE_M, north * NUDGE_M)
      } else return
      render()
    })
    form!.addEventListener('change', (event) => {
      if (!editor) return
      const input = event.target as HTMLInputElement
      if (!(FIELDS as readonly string[]).includes(input.name)) return
      const problem = editor.setField(input.name as PlaceGeorefField, input.value)
      render()
      say(problem ?? '', problem ? 'warn' : '')
    })
    // Enter in a field takes the number (its change event); which of the two saves is meant is the person's to press.
    form!.addEventListener('submit', (event) => event.preventDefault())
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
      console.error('[place-georef] Leaflet load failed:', error)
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
      console.error('[place-georef] basemap failed:', error)
    }
  }

  function handleIcon(kind: 'origin' | 'turn') {
    return L!.divIcon({ className: '', html: `<div class="geo-placement-handle${kind === 'turn' ? ' turn' : ''}"></div>`, iconSize: [0, 0] })
  }

  /** The legend: one line for each kind of scan on the map, in its outline's style. */
  function renderLegend(roles: ReadonlySet<ScanOnDraftRole>): void {
    const legend = part('legend')
    if (!legend) return
    legend.replaceChildren(...(Object.keys(ROLE_WORDS) as ScanOnDraftRole[]).filter((role) => roles.has(role)).map((role) => {
      const item = doc.createElement('li')
      const swatch = doc.createElement('span')
      swatch.className = 'place-georef-swatch'
      swatch.dataset['role'] = role
      const words = doc.createElement('span')
      words.textContent = ROLE_WORDS[role]
      item.append(swatch, words)
      return item
    }))
  }

  /** The lines about the Place's saved record, which hold whether or not the editor could open. */
  function renderSaved(): void {
    const saved = part('saved')
    if (saved) saved.textContent = place ? savedStatusText(place.georeference) : ''
    const earlier = part('earlier')
    if (earlier) {
      earlier.textContent = place && isEarlierFrame(place) ? EARLIER_FRAME_TEXT : ''
      earlier.hidden = earlier.textContent === ''
    }
    history?.render()
  }

  /** Draws the draft: the scans, the circle, the wedge, the handles, the rose and the numbers. */
  function render(): void {
    renderSaved()
    const saveButton = root?.querySelector<HTMLButtonElement>('[data-action="save"]')
    const confirmButton = root?.querySelector<HTMLButtonElement>('[data-action="confirm"]')
    if (saveButton) saveButton.disabled = !editor || saving
    if (confirmButton) confirmButton.disabled = !editor || saving
    if (!editor || !map || !L || !drawn) return
    const draft = editor.draft
    const origin = { lat: draft.lat, lng: draft.lng }
    const placed = scansOnDraft(host.world(), draft, host.footprintOf)
    const radius = turnRadiusM(origin, placed.scans)
    drawn.clearLayers()
    L.circle([draft.lat, draft.lng], { radius: draft.accuracyM, color: '#72ddd4', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(drawn)
    L.polygon(editor.headingWedge(radius * 1.2).map((p) => [p.lat, p.lng] as [number, number]), { color: '#ffb74d', weight: 1, fillOpacity: 0.14, interactive: false }).addTo(drawn)
    const turnAt = editor.turnHandle(radius)
    L.polyline([[draft.lat, draft.lng], [turnAt.lat, turnAt.lng]], { color: '#ffb74d', weight: 2, interactive: false }).addTo(drawn)
    const roles = new Set<ScanOnDraftRole>()
    for (const scan of placed.scans) {
      roles.add(scan.role)
      const style = ROLE_STYLE[scan.role]
      if (scan.shapes.length === 0) {
        L.circleMarker([scan.origin.lat, scan.origin.lng], { radius: 3, color: style.color, weight: 2, fillOpacity: 0.6, interactive: false }).addTo(drawn)
        continue
      }
      for (const shape of scan.shapes) {
        const points = shape.points.map((p) => [p.lat, p.lng] as [number, number])
        const options = { color: style.color, weight: 2, interactive: false, ...(style.dashArray ? { dashArray: style.dashArray } : {}) }
        if (shape.kind === 'ring') L.polygon(points, { ...options, fillOpacity: scan.role === 'follows' ? 0.12 : 0.04 }).addTo(drawn)
        else L.polyline(points, options).addTo(drawn)
      }
    }
    renderLegend(roles)
    const notDrawn = part('not-drawn')
    if (notDrawn) {
      notDrawn.textContent = placed.legacy ? LEGACY_WORLD_TEXT : notDrawnText(placed.notDrawn)
      notDrawn.hidden = notDrawn.textContent === ''
    }

    if (!originHandle) {
      originHandle = L.marker([draft.lat, draft.lng], { draggable: true, icon: handleIcon('origin'), title: 'Drag to move the Place\'s origin', keyboard: true, zIndexOffset: 1000 }).addTo(map)
      originHandle.on('dragstart', () => { dragging = 'origin'; editor?.beginGesture() })
      originHandle.on('drag', () => {
        const at = originHandle!.getLatLng()
        editor?.moveOriginTo({ lat: at.lat, lng: at.lng })
        render()
      })
      originHandle.on('dragend', () => { dragging = null; editor?.endGesture(); render() })
    }
    if (!turnHandle) {
      turnHandle = L.marker([turnAt.lat, turnAt.lng], { draggable: true, icon: handleIcon('turn'), title: 'Drag to turn the Place', keyboard: true, zIndexOffset: 1000 }).addTo(map)
      turnHandle.on('dragstart', () => { dragging = 'turn'; editor?.beginGesture() })
      turnHandle.on('drag', () => {
        const at = turnHandle!.getLatLng()
        editor?.turnHandleTo({ lat: at.lat, lng: at.lng })
        render()
      })
      turnHandle.on('dragend', () => { dragging = null; editor?.endGesture(); render() })
    }
    if (dragging !== 'origin') originHandle.setLatLng([draft.lat, draft.lng])
    if (dragging !== 'turn') turnHandle.setLatLng([turnAt.lat, turnAt.lng])

    const magnetic = editor.magnetic()
    if (roseEl) roseEl.innerHTML = compassRoseSvg(magnetic.ok ? magnetic.declinationDeg : null)
    const magneticLine = part('magnetic')
    if (magneticLine) magneticLine.textContent = headingWords(draft.bearingDeg, magnetic)
    const source = part('source')
    if (source) source.textContent = `The numbers come from: ${sourceWords(draft.source)}`
    const height = part('height')
    if (height) {
      height.textContent = editor.heightNote()
      height.hidden = height.textContent === ''
    }
    const focused = doc.activeElement
    for (const name of FIELDS) {
      const input = field(name)
      if (input && input !== focused) input.value = formatPlaceField(name, draft)
    }
    const undo = root?.querySelector<HTMLButtonElement>('[data-action="undo"]')
    const redo = root?.querySelector<HTMLButtonElement>('[data-action="redo"]')
    if (undo) undo.disabled = !editor.canUndo()
    if (redo) redo.disabled = !editor.canRedo()
  }

  /** Puts the editor on the Place the dialog holds, or says why it cannot be. */
  function startEditor(estimate: Awaited<ReturnType<typeof fetchGeoreferenceSeed>>): boolean {
    if (!place || !map) return false
    const opened = PlaceGeorefEditor.open({ place, world: host.world(), estimate })
    if (!opened.ok) {
      editor = null
      clearDrawing()
      render()
      say(opened.message, 'warn')
      return false
    }
    editor = opened.editor
    map!.invalidateSize()
    map!.setView([editor.draft.lat, editor.draft.lng], 19)
    render()
    drawGrid()
    return true
  }

  function clearDrawing(): void {
    drawn?.clearLayers()
    originHandle?.remove()
    turnHandle?.remove()
    originHandle = null
    turnHandle = null
    dragging = null
  }

  /** Reads the Place again after a clear or a revert, and starts the editor from what it holds now. */
  async function reread(): Promise<void> {
    const projectId = host.projectId()
    if (!projectId || !root || root.hidden) return
    const mine = ++generation
    const [record, estimate] = await Promise.all([fetchPlaceRecord(projectId), fetchGeoreferenceSeed(projectId)])
    if (mine !== generation || !record) return
    place = record
    if (editor) {
      if (!editor.adopt(record, host.world())) startEditor(estimate)
      else render()
    } else startEditor(estimate)
  }

  async function save(confirmed: boolean): Promise<void> {
    const projectId = host.projectId()
    if (!editor || !place || !projectId || saving) return
    const built = editor.buildRecord(confirmed)
    if (!built.ok) {
      say(built.reasons.join(' '), 'error')
      return
    }
    saving = true
    render()
    say('Saving…')
    const mine = generation
    const sent = editor
    const copy = place
    let closing = false
    try {
      const outcome = await saveGeoreference(projectId, built.georeference, savedVersionOf(copy))
      adoptGeoreferenceOutcome(copy, outcome)
      // The world is read again after every answer that changed what the server holds, even when the dialog closed meanwhile.
      if (outcome.status === 'saved' || outcome.status === 'conflict') host.changed()
      if (mine !== generation || editor !== sent) return
      const words = sent.afterSave(outcome, confirmed, copy, host.world())
      closing = closeWhenSaved && outcome.status === 'saved'
      say(words.text, words.tone)
      void history?.reload()
    } finally {
      saving = false
      closeWhenSaved = false
      render()
    }
    if (closing) close()
  }

  async function open(): Promise<void> {
    build()
    const mine = ++generation
    opener = doc.activeElement
    editor = null
    place = null
    clearDrawing()
    root!.hidden = false
    titleEl!.textContent = PLACE_ON_MAP_LABEL
    render()
    const projectId = host.projectId()
    if (!projectId) {
      say(NO_PLACE_TEXT, 'warn')
      return
    }
    say('Reading the Place…')
    const [record, estimate, ready] = await Promise.all([fetchPlaceRecord(projectId), fetchGeoreferenceSeed(projectId), ensureMap()])
    if (mine !== generation) return
    if (!ready) {
      say('The map could not be loaded.', 'error')
      return
    }
    if (!record) {
      say('This Place could not be read. Check the connection and try again.', 'error')
      return
    }
    place = record
    titleEl!.textContent = `${PLACE_ON_MAP_LABEL}: ${record.name}`
    if (!startEditor(estimate)) return
    void startBasemap()
    say(startText(editor!.start), editor!.start === 'saved' ? '' : 'warn')
    field('lat')?.focus()
  }

  function close(): void {
    if (!root || root.hidden) return
    if (saving) {
      closeWhenSaved = true
      say('Saving… the dialog closes once the save is done.')
      return
    }
    if (editor?.canUndo() && editor.changed() && !globalThis.confirm?.('Close without saving the Place\'s location?')) return
    generation++
    root.hidden = true
    editor = null
    place = null
    clearDrawing()
    if (opener instanceof HTMLElement) opener.focus()
  }

  return { open, close, isOpen: () => !!root && !root.hidden }
}
