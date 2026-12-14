/**
 * Area and angle measurement in the World Scan Editor: picking, the drawn outline and the panel. The geometry, the
 * units and the panel's words are in `./measure-area.ts`.
 *
 * It picks meshes and point clouds only, so a trained splat cannot be picked. It passes over anything not drawn (the
 * raycaster ignores `visible`), the splat renderer's quad at the origin, the transform gizmo, both tools' own overlays,
 * the placed-object markers, the alignment check preview and the RGB frame pictures. The distance tool (`./measure.ts`)
 * picks by the same rule, `isPickable`.
 *
 * `installAreaMeasure` wires the button, the panel, the viewport clicks and the keys by itself, so viewer.ts only hands
 * it the scene, the camera and the world's scans. The two measuring tools are never on together.
 *
 * Exposed as `window.__areaMeasureTool` in a dev build opened with `?mock=editor` only, like `__measureTool`.
 */
import * as THREE from 'three'
import { dragToleranceFor, isDragRelease, objectRenderable } from './editor.ts'
import {
  areaView,
  classifyPointScale,
  floorPlanRoomsView,
  formatAngle,
  formatArea,
  formatLength,
  measurePolygon,
  measureUnitFor,
  type AreaView,
  type PointSource,
  type PolygonMeasurement,
} from './measure-area.ts'
import type { EditPatch, ScanManifest } from '../world/types.ts'

const MARKER_RADIUS = 0.025
const POINTS_THRESHOLD = 0.06
const COLOR = 0x72ddd4
const CROSSED_COLOR = 0xff5c5c
/** How near point 1, in screen pixels, a click closes the outline. Wider under a finger. */
export const CLOSE_PX = 12
export const CLOSE_TOUCH_PX = 22
/** A pick this close to the point before it is the same corner clicked twice. Scene units. */
const SAME_POINT = 1e-4

export type ScanLookup = (scanId: string) => Pick<ScanManifest, 'scaleKind' | 'scaleMode'> | undefined

/** What the editor knows about moves and resizes of single objects inside a scan. */
export interface ObjectEdits {
  /** The Place's edit patches. A saved move or resize of an object is an `object` patch with a matrix. */
  editPatches: () => readonly EditPatch[]
  /** Whether this object has a move or resize that is not saved yet. */
  isUnsaved: (object: THREE.Object3D) => boolean
}

const NO_EDITS: ObjectEdits = { editPatches: () => [], isUnsaved: () => false }

// Meshes and point clouds the editor draws over a scan that are not its captured surface. The names are set by
// buildPanopticMarkers (./panoptic-layer.ts) and showGhost (./register-proposal.ts), the layers by viewer.ts: the photo
// planes, and the frustums, which hold the selected photo's plane (./frame-photos.ts).
const OVERLAY_NAMES = new Set(['panoptic-placed-objects', 'alignment check preview'])
const OVERLAY_LAYERS = new Set(['rgbFrames', 'cameraFrustums'])

export interface PickedPoint {
  position: THREE.Vector3
  source: PointSource
}

/** Whether a raycast hit is scan geometry a point may be put on. */
export function isPickable(object: THREE.Object3D): boolean {
  if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Points)) return false
  if (object.name === 'spark-renderer' || object.name.startsWith('measure-')) return false
  if (!objectRenderable(object)) return false
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (node.userData['measureOverlay']) return false
    if (OVERLAY_NAMES.has(node.name) || OVERLAY_LAYERS.has(String(node.userData['layerType']))) return false
    if ((node as { isTransformControlsRoot?: boolean }).isTransformControlsRoot) return false
  }
  return true
}

/**
 * Whether the hit object, or one above it inside the scan, has its own editor transform. Not judged from scales: an
 * optimized GLB carries dequantization scales on its own nodes. A saved patch is matched by the names the viewer
 * replays it by (findObjectByTargetId, viewer.ts). The scan root is not one of these: its scale is checked apart.
 */
function wasEdited(object: THREE.Object3D, root: THREE.Object3D, edits: ObjectEdits): boolean {
  const scan = [root.userData['scanId'], root.userData['filename']]
  const patched = new Set(edits.editPatches()
    .filter((p) => p.scope === 'object' && p.transform?.matrix && (!p.scanId || scan.includes(p.scanId)))
    .map((p) => p.targetId))
  for (let node: THREE.Object3D | null = object; node && node !== root; node = node.parent) {
    // `movedByHand`: stood where a person moved its Thing, in this scan or another (standMovedThings, viewer.ts).
    if (edits.isUnsaved(node) || node.userData['movedByHand']) return true
    const names: unknown[] = [node.userData['objectId'], node.userData['id'], node.name, node.uuid]
    if (names.some((name) => typeof name === 'string' && patched.has(name))) return true
  }
  return false
}

/** What is known about the geometry a hit landed on: its scan, its unit and whether it is a stand-in model. */
export function describeHit(object: THREE.Object3D, scanOf: ScanLookup, edits: ObjectEdits = NO_EDITS): PointSource {
  let root: THREE.Object3D | null = null
  let reconstruction = object.name === 'lingbot-map-points'
  let standIn = false
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (node.name === 'lingbot-map-points-group') reconstruction = true
    // The detail levels upgradeSemanticMeshes() (viewer.ts) draws in place of a detected object (./assets.ts).
    if (node.parent instanceof THREE.LOD && /^(medium|detailed)-/.test(node.name)) standIn = true
    if (node.userData['scope'] === 'scan-root') {
      root = node
      break
    }
  }
  const scanId = root ? String(root.userData['scanId'] ?? '') || null : null
  const rootScale = root ? root.getWorldScale(new THREE.Vector3()) : null
  const scan = scanId ? scanOf(scanId) : undefined
  const edited = root !== null && wasEdited(object, root, edits)
  return { scale: classifyPointScale({ reconstruction, scan, rootScale, edited }), scanId, standIn }
}

export type ClickOutcome = 'added' | 'closed' | 'missed' | 'repeated'

export interface Click {
  ndx: number
  ndy: number
  camera: THREE.Camera
  /** Size of the canvas in CSS pixels, to judge a click on point 1 in pixels. */
  width: number
  height: number
  closePx?: number
}

/** The outline being picked, drawn into the scene. No DOM. */
export class AreaMeasureTool {
  private _active = false
  private _closed = false
  private _missed = false
  private _picked: PickedPoint[] = []
  private _group: THREE.Group | null = null
  private _scene: THREE.Scene | null = null
  private _raycaster = new THREE.Raycaster()
  /** Called after every change to what is picked. */
  onChange: () => void = () => {}

  private readonly getScene: () => THREE.Scene | null
  private readonly scanOf: ScanLookup
  private readonly edits: ObjectEdits

  constructor(getScene: () => THREE.Scene | null, scanOf: ScanLookup, edits: ObjectEdits = NO_EDITS) {
    this.getScene = getScene
    this.scanOf = scanOf
    this.edits = edits
    this._raycaster.params.Points = { threshold: POINTS_THRESHOLD }
  }

  get active(): boolean {
    return this._active
  }

  get closed(): boolean {
    return this._closed
  }

  /** The last click hit no scan surface. */
  get missed(): boolean {
    return this._missed
  }

  get points(): readonly PickedPoint[] {
    return this._picked
  }

  /** The closed outline's numbers, or null until it is closed. */
  get measurement(): PolygonMeasurement | null {
    return this._closed ? measurePolygon(this._picked.map((p) => p.position)) : null
  }

  /** The page's pointer is a finger, so the prompts say "tap". */
  touch = false

  view(): AreaView {
    return areaView(this._picked.map((p) => p.position), this._picked.map((p) => p.source), this._closed, this.touch)
  }

  setActive(active: boolean): void {
    if (active === this._active) return
    this._active = active
    if (!active) this.clear()
    else this.onChange()
  }

  clear(): void {
    this._picked = []
    this._closed = false
    this._missed = false
    this._redraw()
  }

  /** Take the last point back. A closed outline is opened first, with all its points kept. */
  undo(): void {
    if (this._closed) this._closed = false
    else this._picked.pop()
    this._missed = false
    this._redraw()
  }

  /** Join the last point to the first. Needs three points. */
  close(): boolean {
    if (this._closed || this._picked.length < 3) return false
    this._closed = true
    this._missed = false
    this._redraw()
    return true
  }

  /** The scene was replaced (a Place switch): the picked points belong to the one that is gone. */
  syncScene(): void {
    if (this._scene && this._picked.length > 0 && this.getScene() !== this._scene) this.clear()
  }

  /** One viewport click in area mode. Null when the tool is off, so the editor handles the click itself. */
  handleClick(click: Click): ClickOutcome | null {
    if (!this._active) return null
    const scene = this.getScene()
    if (!scene) return null
    this.syncScene()
    if (!this._closed && this._picked.length >= 3 && this._nearFirst(click)) {
      this.close()
      return 'closed'
    }

    this._raycaster.setFromCamera(new THREE.Vector2(click.ndx, click.ndy), click.camera)
    const hit = this._raycaster.intersectObjects(scene.children, true).find((h) => isPickable(h.object))
    this._missed = !hit
    if (!hit) {
      this.onChange()
      return 'missed'
    }
    if (this._closed) {
      this._picked = []
      this._closed = false
    }
    const last = this._picked[this._picked.length - 1]
    if (last && last.position.distanceTo(hit.point) <= SAME_POINT) {
      this.onChange()
      return 'repeated'
    }
    this._picked.push({ position: hit.point.clone(), source: describeHit(hit.object, this.scanOf, this.edits) })
    this._scene = scene
    this._redraw()
    return 'added'
  }

  private _nearFirst(click: Click): boolean {
    const first = this._picked[0]!.position.clone().project(click.camera)
    if (first.z > 1) return false
    const dx = ((first.x - click.ndx) / 2) * click.width
    const dy = ((first.y - click.ndy) / 2) * click.height
    return Math.hypot(dx, dy) <= (click.closePx ?? CLOSE_PX)
  }

  private _redraw(): void {
    if (this._group) {
      this._group.removeFromParent()
      this._group.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
          obj.geometry.dispose()
          ;(obj.material as THREE.Material).dispose()
        }
      })
      this._group = null
    }
    const scene = this.getScene()
    if (scene && this._picked.length > 0) {
      const group = new THREE.Group()
      group.name = 'measure-area-overlay'
      group.userData['measureOverlay'] = true
      const color = (this.measurement?.crossings.length ?? 0) > 0 ? CROSSED_COLOR : COLOR
      for (const { position } of this._picked) {
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(MARKER_RADIUS, 12, 12),
          new THREE.MeshBasicMaterial({ color, depthTest: false }),
        )
        marker.name = 'measure-area-marker'
        marker.renderOrder = 10
        marker.position.copy(position)
        group.add(marker)
      }
      if (this._picked.length > 1) {
        const geometry = new THREE.BufferGeometry().setFromPoints(this._picked.map((p) => p.position))
        const material = new THREE.LineBasicMaterial({ color, depthTest: false })
        const line = this._closed ? new THREE.LineLoop(geometry, material) : new THREE.Line(geometry, material)
        line.name = 'measure-area-outline'
        line.renderOrder = 10
        group.add(line)
      }
      scene.add(group)
      this._group = group
      this._scene = scene
    }
    this.onChange()
  }
}

// ─── The page ────────────────────────────────────────────────────────────────

export interface AreaMeasureHost extends ObjectEdits {
  getScene: () => THREE.Scene | null
  getCamera: () => THREE.Camera
  /** The transform gizmo: a press on one of its handles is a gizmo gesture, not a pick. */
  getGizmo: () => { axis: string | null } | null
  scanOf: ScanLookup
  /** Set `window.__areaMeasureTool`. */
  testHooks: boolean
}

const element = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const found = document.getElementById(id)
  if (!found) throw new Error(`area measure: #${id} is not in the page`)
  return found as T
}

function lines(into: HTMLElement, text: readonly string[], className: string): void {
  into.append(...text.map((line) => {
    const row = document.createElement('div')
    row.className = className
    row.textContent = line
    return row
  }))
}

/** Wire the area tool to the editor page (viewer.html `#btn-measure-area`, `#measure-area-panel`). */
export function installAreaMeasure(host: AreaMeasureHost): AreaMeasureTool {
  const tool = new AreaMeasureTool(host.getScene, host.scanOf, host)
  tool.touch = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const viewport = element('viewport')
  const canvas = element<HTMLCanvasElement>('viewer-canvas')
  const button = element<HTMLButtonElement>('btn-measure-area')
  const distanceButton = element<HTMLButtonElement>('btn-measure')
  const panel = element('measure-area-panel')
  const status = element('measure-area-status')
  const results = element('measure-area-results')
  const closeButton = element<HTMLButtonElement>('measure-area-close')
  const undoButton = element<HTMLButtonElement>('measure-area-undo')
  const clearButton = element<HTMLButtonElement>('measure-area-clear')
  const floorPlan = element('measure-area-floor-plan')
  const planLink = element<HTMLAnchorElement>('floor-plan-download-json')

  let labels: Array<{ node: HTMLElement; at: THREE.Vector3 }> = []
  let frame = 0

  const render = (): void => {
    panel.hidden = !tool.active
    button.classList.toggle('active', tool.active)
    button.setAttribute('aria-pressed', String(tool.active))
    const view = tool.view()
    status.textContent = tool.missed ? `No scan surface under that ${tool.touch ? 'tap' : 'click'}. ` + view.status : view.status
    results.replaceChildren()
    lines(results, view.rows, 'measure-area-row')
    lines(results, view.warnings, 'measure-area-warning')
    lines(results, view.notes, 'measure-area-note')
    closeButton.disabled = tool.closed || tool.points.length < 3
    undoButton.disabled = tool.points.length === 0
    clearButton.disabled = tool.points.length === 0
    rebuildLabels()
  }

  /** Pills in the viewport: each point's number (with its angle once closed), and the area in the middle. */
  const rebuildLabels = (): void => {
    for (const { node } of labels) node.remove()
    labels = []
    const add = (text: string, at: THREE.Vector3, kind: string): void => {
      const node = document.createElement('div')
      node.className = `measure-area-label measure-area-label-${kind}`
      node.textContent = text
      viewport.appendChild(node)
      labels.push({ node, at })
    }
    const measurement = tool.measurement
    tool.points.forEach((point, i) => {
      const angle = measurement?.anglesDeg?.[i]
      add(angle === undefined ? `${i + 1}` : `${i + 1} · ${formatAngle(angle)}`, point.position, 'corner')
    })
    if (!measurement?.plane) return
    const unit = measureUnitFor(tool.points.map((p) => p.source))
    const middle = new THREE.Vector3().copy(measurement.plane.centroid)
    // The pill is read on its own, so an area that is only the projection's says so there too.
    const area = measurement.area === null ? null : formatArea(measurement.area, unit) + (measurement.nonPlanar ? ' (projected)' : '')
    add(area ?? `Perimeter ${formatLength(measurement.perimeter, unit)}`, middle, 'total')
    placeLabels()
  }

  const placeLabels = (): void => {
    const camera = host.getCamera()
    for (const { node, at } of labels) {
      const projected = at.clone().project(camera)
      node.classList.toggle('is-hidden', projected.z > 1)
      node.style.setProperty('--label-x', `${(projected.x * 0.5 + 0.5) * viewport.clientWidth}px`)
      node.style.setProperty('--label-y', `${(-projected.y * 0.5 + 0.5) * viewport.clientHeight}px`)
    }
  }

  // Runs only while the tool is on: the labels follow the camera, and a replaced scene drops the points.
  const tick = (): void => {
    if (!tool.active) return
    tool.syncScene()
    placeLabels()
    frame = requestAnimationFrame(tick)
  }

  // The floor plan the Layers tab has loaded for the selected scan, read from its own download link. Read only.
  // Null after a failed read: whatever comes next, another URL or none, replaces the message.
  let planShown: string | null = ''
  let planRead = 0
  const showFloorPlan = async (): Promise<void> => {
    const url = tool.active && !planLink.hidden ? planLink.href : ''
    if (url === planShown) return
    planShown = url
    const read = ++planRead
    floorPlan.hidden = true
    floorPlan.replaceChildren()
    if (!url) return
    const name = (planLink.getAttribute('download') ?? '').replace(/\.floor-plan\.json$/, '')
    let view = null
    try {
      const response = await fetch(url, { cache: 'no-cache' })
      if (!response.ok) throw new Error(`the server answered ${response.status}`)
      view = floorPlanRoomsView(await response.json())
      if (!view) throw new Error('the file is not a floor plan')
    } catch (error) {
      if (read !== planRead) return
      planShown = null
      lines(floorPlan, [`Could not read the floor plan: ${error instanceof Error ? error.message : String(error)}`], 'measure-area-warning')
      floorPlan.hidden = false
      return
    }
    if (read !== planRead) return
    lines(floorPlan, [name ? `Floor plan rooms: ${name}` : 'Floor plan rooms'], 'measure-area-heading')
    lines(floorPlan, view.rows, 'measure-area-row')
    lines(floorPlan, [view.note], 'measure-area-note')
    floorPlan.hidden = false
  }
  new MutationObserver(() => void showFloorPlan()).observe(planLink, { attributeFilter: ['href', 'hidden'] })

  const setActive = (active: boolean): void => {
    // The distance tool's own button turns it off, so its state and the HUD line stay its own business.
    if (active && distanceButton.classList.contains('active')) distanceButton.click()
    cancelAnimationFrame(frame)
    tool.setActive(active)
    if (active) tick()
    void showFloorPlan()
  }

  tool.onChange = render
  button.addEventListener('click', () => setActive(!tool.active))
  distanceButton.addEventListener('click', () => {
    if (tool.active) setActive(false)
  })
  closeButton.addEventListener('click', () => void tool.close())
  undoButton.addEventListener('click', () => tool.undo())
  clearButton.addEventListener('click', () => tool.clear())

  let press: { x: number; y: number; tolerancePx: number; closePx: number; onGizmo: boolean } | null = null
  // Bubble phase on the viewport: the gizmo's own listener on the canvas has run, so its `axis` is set.
  viewport.addEventListener('pointerdown', (event) => {
    press = {
      x: event.clientX,
      y: event.clientY,
      tolerancePx: dragToleranceFor(event.pointerType),
      closePx: event.pointerType === 'mouse' ? CLOSE_PX : CLOSE_TOUCH_PX,
      onGizmo: (host.getGizmo()?.axis ?? null) !== null,
    }
  })
  // Capture phase on the viewport: ahead of the editor's click handler on the canvas, which must not select in this mode.
  viewport.addEventListener('click', (event) => {
    if (!tool.active || event.target !== canvas) return
    event.stopPropagation()
    const down = press
    press = null
    if (down?.onGizmo || isDragRelease(down, { x: event.clientX, y: event.clientY }, down?.tolerancePx)) return
    const rect = canvas.getBoundingClientRect()
    tool.handleClick({
      ndx: ((event.clientX - rect.left) / rect.width) * 2 - 1,
      ndy: -((event.clientY - rect.top) / rect.height) * 2 + 1,
      camera: host.getCamera(),
      width: rect.width,
      height: rect.height,
      closePx: down?.closePx,
    })
  }, { capture: true })

  document.addEventListener('keydown', (event) => {
    if (!tool.active || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement | null
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, [role="dialog"], dialog')) return
    if (event.key === 'Enter' && !target?.closest?.('button, a, summary')) {
      if (tool.close()) event.preventDefault()
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      tool.undo()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (tool.points.length > 0) tool.clear()
      else setActive(false)
    }
  })

  if (host.testHooks) (window as unknown as { __areaMeasureTool: AreaMeasureTool }).__areaMeasureTool = tool
  return tool
}
