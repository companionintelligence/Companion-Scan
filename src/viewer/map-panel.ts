/**
 * The Room map panel: the schematic map (./schematic-map.ts) over the 3D view, top-down, with pan (a drag with one
 * pointer), zoom (the wheel or a trackpad, as far as it moved; a two-finger pinch; or the + and − buttons) and Fit. A
 * click on an object selects it, the same selection as a pick in the 3D view. In Add mode a click places a new object on
 * the floor there; the viewer asks for its name and saves it.
 *
 * The viewer owns the scans, the selection and the saves, and reaches this panel only through the MapPanelDeps it is
 * mounted with: it hands over the scans to draw each time the panel redraws.
 */
import type { Vec3 } from '../world/types.ts'
import { dragToleranceFor, isDragRelease } from './editor.ts'
import {
  buildSchematicMap,
  objectAt,
  panView,
  planPointAtPixel,
  scanForPoint,
  scanPointAt,
  schematicMapSvg,
  viewToFit,
  zoomView,
  type PlanPoint,
  type SchematicMap,
  type SchematicScanInput,
  type SchematicView,
} from './schematic-map.ts'

export type MapScope = 'selected' | 'all'

export interface MapPanelDeps {
  /** The scans to draw for this scope: only the selected one, or every scan shown in the 3D view. */
  inputs: (scope: MapScope) => SchematicScanInput[]
  /** The selected object's id, ringed on the map. */
  selectedId: () => string | null
  /** The scan a new object goes into when the map shows several, or null. */
  preferredScanId: () => string | null
  /** Selects an object the way a pick in the 3D view does. */
  select: (scanId: string, objectId: string) => void
  /** A click in Add mode: the point on that scan's floor, in its frame. */
  add: (scanId: string, position: Vec3) => void
  /** The panel opened or its scope changed: the viewer can fetch the floor plans of the scans it draws. */
  opened: (scope: MapScope) => void
}

export interface MapPanel {
  readonly isOpen: boolean
  open: (scope?: MapScope) => void
  close: () => void
  toggle: () => void
  /** Draws again from what the viewer holds now. `fit` frames the whole map. */
  refresh: (opts?: { fit?: boolean }) => void
  /** The model drawn last, for the test hooks. */
  readonly model: SchematicMap | null
  /** Where plan point `p` is drawn, in pixels from the map canvas's top left, or null while closed. For the test hooks. */
  pixelOf: (p: PlanPoint) => { x: number; y: number } | null
}

const ZOOM_STEP = 1.25

/** Zoom per pixel a wheel moved: a 100 px notch of a mouse wheel zooms about 1.22 times, near the buttons' step. */
const WHEEL_ZOOM_PER_PX = 0.002
/** A trackpad pinch comes as wheel events with ctrlKey, in smaller steps, so each pixel of it zooms more. */
const PINCH_ZOOM_PER_PX = 0.01
/** The pixels of a line and of a page, for a wheel event that counts in lines or pages (deltaMode 1 and 2). */
const LINE_PX = 16
const PAGE_PX = 400
/** The most one wheel event zooms either way. */
const MAX_WHEEL_STEP = 2

/**
 * How much one wheel event zooms the map (above 1 zooms in), or null when it is not a zoom: a sideways swipe has no
 * deltaY. The zoom follows how far the wheel or trackpad moved (deltaY, in pixels whatever deltaMode), so the dozens of
 * small events of a trackpad scroll or pinch zoom a little each instead of a full step each.
 */
export function wheelZoomFactor(event: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number | null {
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return null
  const px = event.deltaY * (event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? PAGE_PX : 1)
  const factor = Math.exp(-px * (event.ctrlKey ? PINCH_ZOOM_PER_PX : WHEEL_ZOOM_PER_PX))
  return Math.min(MAX_WHEEL_STEP, Math.max(1 / MAX_WHEEL_STEP, factor))
}

interface GesturePoint {
  x: number
  y: number
}

const midpoint = (a: GesturePoint, b: GesturePoint): GesturePoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/**
 * The map's pointer gestures without the DOM, each pointer tracked by its id. One pointer drags the view; a press that
 * hardly moved is a click. Two pinch it: the view zooms by how the distance between them changed, about their midpoint,
 * and pans as the midpoint moves. A second finger neither takes over the first one's press nor pans by the distance
 * between the two, and a press a second pointer joined is not a click. Points are pixels from the canvas's top left.
 */
export class MapGestures {
  private readonly pointers = new Map<number, GesturePoint>()
  /** The press that can still end as a click: one pointer alone, where it went down and how far it may travel. */
  private press: { id: number; x: number; y: number; tolerance: number } | null = null

  /** A pointer went down at (x, y). `tolerance` is how far it may move and still click (dragToleranceFor). */
  down(id: number, x: number, y: number, tolerance: number): void {
    this.pointers.set(id, { x, y })
    this.press = this.pointers.size === 1 ? { id, x, y, tolerance } : null
  }

  /** Pointer `id` moved to (x, y): the view after it, or null when the view does not change. */
  move(id: number, x: number, y: number, view: SchematicView): SchematicView | null {
    const pointer = this.pointers.get(id)
    if (!pointer) return null
    if (this.pointers.size === 1) {
      // Within the press's tolerance it can still be a click: nothing moves yet.
      if (this.press && !isDragRelease(this.press, { x, y }, this.press.tolerance)) return null
      this.press = null
      const next = panView(view, x - pointer.x, y - pointer.y)
      pointer.x = x
      pointer.y = y
      return next
    }
    if (this.pointers.size !== 2) return null
    const other = [...this.pointers.entries()].find(([key]) => key !== id)![1]
    const before = { mid: midpoint(pointer, other), distance: Math.hypot(pointer.x - other.x, pointer.y - other.y) }
    pointer.x = x
    pointer.y = y
    const mid = midpoint(pointer, other)
    const distance = Math.hypot(pointer.x - other.x, pointer.y - other.y)
    // The plan point under the old midpoint goes under the new one, and the view scales about it.
    const panned = panView(view, mid.x - before.mid.x, mid.y - before.mid.y)
    return before.distance > 0 && distance > 0 ? zoomView(panned, distance / before.distance, mid.x, mid.y) : panned
  }

  /** Pointer `id` went up at (x, y): true when that was a click (one pointer alone, and it hardly moved). */
  up(id: number, x: number, y: number): boolean {
    const press = this.press
    const tracked = this.pointers.delete(id)
    if (!tracked || !press || press.id !== id) return false
    this.press = null
    return !isDragRelease(press, { x, y }, press.tolerance)
  }

  /** Pointer `id` was cancelled (the browser took the gesture): it is dropped, and no click follows. */
  cancel(id: number): void {
    this.pointers.delete(id)
    this.press = null
  }
}

export function mountMapPanel(deps: MapPanelDeps): MapPanel {
  const panel = document.getElementById('schematic-map-panel')
  const canvas = document.getElementById('schematic-map-canvas')
  const status = document.getElementById('schematic-map-status')
  const notes = document.getElementById('schematic-map-notes')
  const scopeSelect = document.getElementById('schematic-map-scope') as HTMLSelectElement | null
  const addButton = document.getElementById('schematic-map-add') as HTMLButtonElement | null
  const toggleButton = document.getElementById('btn-schematic-map') as HTMLButtonElement | null
  let open = false
  let addMode = false
  let model: SchematicMap | null = null
  let view: SchematicView | null = null
  /** The scans the view was fitted to, so a different set fits again. */
  let fittedKey = ''
  let manualView = false
  let frame = 0

  const empty: MapPanel = { isOpen: false, open: () => {}, close: () => {}, toggle: () => {}, refresh: () => {}, model: null, pixelOf: () => null }
  if (!panel || !canvas) return empty

  const scope = (): MapScope => (scopeSelect?.value === 'all' ? 'all' : 'selected')
  const size = () => ({ width: Math.max(120, canvas.clientWidth), height: Math.max(120, canvas.clientHeight) })

  function setStatus(text: string): void {
    if (status) status.textContent = text
  }

  function statusText(): string {
    if (!model) return ''
    if (addMode) return 'Click the floor where the new object is. Esc cancels.'
    const count = model.objects.length
    const scans = model.scans.length
    if (scans === 0) return 'No scan to draw. Select a scan, or show one in the 3D view.'
    return `${count} ${count === 1 ? 'object' : 'objects'} on ${scans === 1 ? model.scans[0]!.name : `${scans} scans`}. Drag to pan, wheel to zoom, click an object to select it.`
  }

  function draw(): void {
    if (!open || !model || !view) return
    const { width, height } = size()
    // A plan and its notes can arrive after the objects, changing both bounds and available height.
    // Keep fitting until the first user gesture, then preserve the chosen zoom and centre.
    if (!manualView) Object.assign(view, viewToFit(model.bounds, width, height))
    view = { ...view, widthPx: width, heightPx: height, selectedId: deps.selectedId() }
    const title = model.scans.length === 1 ? `Room map of ${model.scans[0]!.name}` : 'Room map'
    canvas!.innerHTML = schematicMapSvg(model, view, title)
    setStatus(statusText())
    if (notes) {
      notes.replaceChildren(...model.notes.map((note) => {
        const line = document.createElement('div')
        line.textContent = note
        return line
      }))
      notes.hidden = model.notes.length === 0
    }
  }

  function scheduleDraw(): void {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      draw()
    })
  }

  function refresh(opts: { fit?: boolean } = {}): void {
    if (!open) return
    model = buildSchematicMap(deps.inputs(scope()))
    const key = model.scans.map((scan) => scan.scanId).join('|')
    const { width, height } = size()
    if (!view || opts.fit || key !== fittedKey) {
      view = { widthPx: width, heightPx: height, ...viewToFit(model.bounds, width, height) }
      manualView = false
      fittedKey = key
    }
    draw()
  }

  function setAddMode(on: boolean): void {
    addMode = on
    panel!.classList.toggle('is-adding', on)
    if (addButton) {
      addButton.setAttribute('aria-pressed', String(on))
      addButton.classList.toggle('active', on)
    }
    setStatus(statusText())
  }

  function setOpen(next: boolean, nextScope?: MapScope): void {
    if (nextScope && scopeSelect) scopeSelect.value = nextScope
    open = next
    panel!.hidden = !next
    toggleButton?.classList.toggle('active', next)
    toggleButton?.setAttribute('aria-pressed', String(next))
    if (!next) {
      panel!.classList.remove('is-expanded')
      setAddMode(false)
      return
    }
    deps.opened(scope())
    refresh({ fit: true })
  }

  // ── Pointer: a drag pans, two fingers pinch, a click selects (or places, in Add mode), the wheel zooms ──
  const gestures = new MapGestures()
  const canvasPoint = (event: PointerEvent | WheelEvent): GesturePoint => {
    const rect = canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  canvas.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const item = event.target instanceof Element ? event.target.closest<SVGGElement>('.map-object') : null
    const scanId = item?.dataset['scanId']
    const objectId = item?.dataset['objectId']
    if (!scanId || !objectId) return
    event.preventDefault()
    event.stopPropagation()
    deps.select(scanId, objectId)
    canvas.querySelector<SVGGElement>('.map-object.is-selected')?.focus()
  })
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    const at = canvasPoint(event)
    gestures.down(event.pointerId, at.x, at.y, dragToleranceFor(event.pointerType))
    canvas.setPointerCapture?.(event.pointerId)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!view) return
    const at = canvasPoint(event)
    const next = gestures.move(event.pointerId, at.x, at.y, view)
    if (!next) return
    manualView = true
    view = next
    scheduleDraw()
  })
  canvas.addEventListener('pointerup', (event) => {
    const at = canvasPoint(event)
    if (!gestures.up(event.pointerId, at.x, at.y) || !view || !model) return
    const point = planPointAtPixel(view, at.x, at.y)
    if (addMode) {
      const scan = scanForPoint(model, point, deps.preferredScanId())
      const position = scan ? scanPointAt(scan, point) : null
      if (!scan || !position) {
        setStatus('There is no scan floor here to place it on.')
        return
      }
      setAddMode(false)
      deps.add(scan.scanId, position)
      return
    }
    const hit = objectAt(model, point, view.metersPerPx * 9)
    if (hit) deps.select(hit.scanId, hit.id)
  })
  canvas.addEventListener('pointercancel', (event) => gestures.cancel(event.pointerId))
  canvas.addEventListener('wheel', (event) => {
    if (!view) return
    event.preventDefault()
    const factor = wheelZoomFactor(event)
    if (factor === null) return
    const at = canvasPoint(event)
    manualView = true
    view = zoomView(view, factor, at.x, at.y)
    scheduleDraw()
  }, { passive: false })

  const zoomCentre = (factor: number) => {
    if (!view) return
    manualView = true
    view = zoomView(view, factor, view.widthPx / 2, view.heightPx / 2)
    draw()
  }
  document.getElementById('schematic-map-zoom-in')?.addEventListener('click', () => zoomCentre(ZOOM_STEP))
  document.getElementById('schematic-map-zoom-out')?.addEventListener('click', () => zoomCentre(1 / ZOOM_STEP))
  document.getElementById('schematic-map-fit')?.addEventListener('click', () => refresh({ fit: true }))
  document.getElementById('schematic-map-close')?.addEventListener('click', () => setOpen(false))
  addButton?.addEventListener('click', () => setAddMode(!addMode))
  scopeSelect?.addEventListener('change', () => {
    deps.opened(scope())
    refresh({ fit: true })
  })
  toggleButton?.addEventListener('click', () => setOpen(!open))
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && addMode) {
      setAddMode(false)
      event.stopPropagation()
    }
  })
  new ResizeObserver(() => scheduleDraw()).observe(canvas)

  return {
    get isOpen() { return open },
    open: (nextScope) => setOpen(true, nextScope),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    refresh,
    get model() { return model },
    pixelOf: (p) => {
      if (!open || !view) return null
      return {
        x: (p.u - view.centerU) / view.metersPerPx + view.widthPx / 2,
        y: -(p.v - view.centerV) / view.metersPerPx + view.heightPx / 2,
      }
    },
  }
}
