/**
 * MeasureTool — two-click distance measurement for the World Scan Editor.
 *
 * Click two points on any scan geometry (meshes or point clouds) and a line is
 * drawn between them, labelled with the straight-line distance in the scene's
 * *world* units.
 *
 * **The unit is what the two points' scans say it is**, by the rule the area tool reads them with (./measure-area.ts):
 * "m" when both record metres, "≈ m" when the AR runtime estimated them, "units" for geometry known not to be metres
 * (a LingBot-Map cloud, a scan in the runtime's own unit, one resized or moved in the editor). A scan that records no
 * unit, which is most uncalibrated phone scans, reads "≈ m · unit not confirmed": likely metres, and not shown to be.
 *
 * Trained splats are not measurable: SparkJS's `SplatMesh` extends `SplatGenerator extends THREE.Object3D`, so the
 * filter in `handleClick` never returns one, and `attachSparkRenderer` suppresses ray hits against the compositor
 * mesh, whose triangles are only used to draw splats.
 *
 * Exposed as `window.__measureTool` for automated tests, in a dev build opened with `?mock=editor` only (viewer.ts).
 */
import * as THREE from 'three'
import { formatLength, measureUnitFor, type PointSource } from './measure-area.ts'
import { isPickable } from './measure-area-tool.ts'
import { aimRay } from './view-ray.ts'

const MARKER_RADIUS = 0.025
const POINTS_THRESHOLD = 0.06

/** What the label reads for a distance between two points, given what is known about each. */
export function distanceLabel(distance: number, sources: readonly (PointSource | null)[]): string {
  const known = sources.filter((source): source is PointSource => source !== null)
  if (known.length === 2) {
    const unit = measureUnitFor(known)
    if (unit !== 'units') return formatLength(distance, unit)
    const notMetres = known.some((source) => !['metric', 'estimated-metric', 'unrecorded', 'no-scan'].includes(source.scale))
    if (notMetres) return formatLength(distance, 'units')
  }
  return `${formatLength(distance, 'm-estimated')} · unit not confirmed`
}

export class MeasureTool {
  private _active = false
  private _points: THREE.Vector3[] = []
  private _sources: Array<PointSource | null> = []
  private _group: THREE.Group | null = null
  private _label: HTMLElement | null = null
  private _lastDistance: number | null = null
  private _missed = false
  private _raycaster = new THREE.Raycaster()
  /** The words the label and {@link label} use: the measured ones by default, the design's once viewer.ts has set them. */
  labelWords: (label: string) => string = (label) => label
  /** Where a picked point is put, when not where the click landed: on the floor in Plan (viewer.ts). */
  level: (point: THREE.Vector3) => THREE.Vector3 = (point) => point
  /** The ends' and the line's colour: the design's sage. */
  colour = 0xc5e8dc

  // Plain fields, not constructor parameter properties: Node's type stripping cannot load those. The unit tests in
  // tests/unit/node/measure_tool.test.ts load this file.
  private readonly getScene: () => THREE.Scene | null
  private readonly viewport: HTMLElement
  private readonly sourceOf: (object: THREE.Object3D) => PointSource | null

  constructor(
    getScene: () => THREE.Scene | null,
    viewport: HTMLElement,
    sourceOf: (object: THREE.Object3D) => PointSource | null = () => null,
  ) {
    this.getScene = getScene
    this.viewport = viewport
    this.sourceOf = sourceOf
    this._raycaster.params.Points = { threshold: POINTS_THRESHOLD }
  }

  get active(): boolean {
    return this._active
  }

  /**
   * Distance of the last completed measurement, in the scene's world units
   * (null when none). Metres only when both clicked points landed on geometry
   * that arrived metric — see the unit caveat in this file's header; the name
   * is kept because `window.__measureTool.lastDistanceM` is a published test
   * hook (tests/mock-editor-homes.spec.ts).
   */
  get lastDistanceM(): number | null {
    return this._lastDistance
  }

  /** The last tap hit nothing to measure on. */
  get missed(): boolean {
    return this._missed
  }

  /** How many points are down: 0, 1 or 2. */
  get pointCount(): number {
    return this._points.length
  }

  /** The finished distance in words, or null before the second point. */
  get label(): string | null {
    return this._lastDistance === null ? null : this.labelWords(distanceLabel(this._lastDistance, this._sources))
  }

  /** Takes the last point back. */
  undo(): void {
    if (this._points.length === 0) return
    const points = this._points.slice(0, -1)
    const sources = this._sources.slice(0, -1)
    this.clear()
    const scene = this.getScene()
    if (!scene) return
    points.forEach((point, index) => {
      this._points.push(point)
      this._sources.push(sources[index])
      this._draw(scene)
    })
    if (this._points.length === 2) this._lastDistance = this._points[0].distanceTo(this._points[1])
  }

  toggle(): boolean {
    this._active = !this._active
    if (!this._active) this.clear()
    return this._active
  }

  clear(): void {
    this._points = []
    this._sources = []
    this._lastDistance = null
    this._missed = false
    if (this._group) {
      this._group.removeFromParent()
      this._group.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
          obj.geometry.dispose()
        }
      })
      this._group = null
    }
    this._label?.remove()
    this._label = null
  }

  /**
   * Handle a viewport click at NDC coords.  Returns true when the click was
   * consumed by the tool (measure mode active and geometry was hit).
   */
  handleClick(ndx: number, ndy: number, camera: THREE.Camera): boolean {
    if (!this._active) return false
    const scene = this.getScene()
    if (!scene) return false
    this._syncScene()

    aimRay(this._raycaster, ndx, ndy, camera)
    // The area tool's rule for what a point may be put on. Among what it passes through is the move tool's invisible
    // plane, which stays in the scene once the gizmo has been used and sits in front of the floor.
    const hit = this._raycaster.intersectObjects(scene.children, true).find((h) => isPickable(h.object))
    this._missed = !hit
    if (!hit) return true // consume the click anyway in measure mode

    const point = this.level(hit.point.clone())
    if (this._points.length >= 2) this.clear()
    this._points.push(point)
    this._sources.push(this.sourceOf(hit.object))
    this._draw(scene)

    if (this._points.length === 2) {
      this._lastDistance = this._points[0].distanceTo(this._points[1])
    }
    return true
  }

  /** Re-project the distance label each frame (call from the render loop) */
  updateLabel(camera: THREE.Camera): void {
    this._syncScene()
    if (!this._label || this._points.length !== 2) return
    const mid = this._points[0].clone().add(this._points[1]).multiplyScalar(0.5)
    mid.project(camera)
    if (mid.z > 1) {
      this._label.classList.add('is-hidden')
      return
    }
    const w = this.viewport.clientWidth
    const h = this.viewport.clientHeight
    this._label.classList.remove('is-hidden')
    this._label.style.setProperty('--label-x', `${(mid.x * 0.5 + 0.5) * w}px`)
    this._label.style.setProperty('--label-y', `${(-mid.y * 0.5 + 0.5) * h}px`)
  }

  /**
   * The scene was replaced (a Place switch, initWorldScene in viewer.ts): the points, the line and the label belong to
   * the one that is gone. Without this a point left from the old Place paired with the next tap in the new one.
   */
  private _syncScene(): void {
    if (this._group && this._group.parent !== this.getScene()) this.clear()
  }

  private _draw(scene: THREE.Scene): void {
    if (!this._group) {
      this._group = new THREE.Group()
      this._group.name = 'measure-overlay'
      scene.add(this._group)
    }

    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(MARKER_RADIUS, 12, 12),
      new THREE.MeshBasicMaterial({ color: this.colour, depthTest: false }),
    )
    marker.name = 'measure-marker'
    marker.renderOrder = 10
    marker.position.copy(this._points[this._points.length - 1])
    this._group.add(marker)

    if (this._points.length === 2) {
      const geometry = new THREE.BufferGeometry().setFromPoints(this._points)
      const line = new THREE.Line(
        geometry,
        new THREE.LineBasicMaterial({ color: this.colour, depthTest: false }),
      )
      line.name = 'measure-line'
      line.renderOrder = 10
      this._group.add(line)

      const distance = this._points[0].distanceTo(this._points[1])
      this._label = document.createElement('div')
      this._label.id = 'measure-label'
      this._label.textContent = this.labelWords(distanceLabel(distance, this._sources))
      this._label.className = 'viewer-measure-label'
      this.viewport.appendChild(this._label)
    }
  }
}
