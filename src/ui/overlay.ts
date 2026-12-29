/**
 * AR overlay: the camera's names and dots (the design's "AR names and dots", A10 and A12) and the shutter.
 *
 * Each thing the walk placed gets a dot at its spot, projected through a camera built from the SLAM pose and the camera
 * intrinsics every frame. Three at most carry a name pill with the live distance, and each shrinks to its dot after
 * 3 s; dots that crowd merge into a count bubble; marks stay inside the image, off the HUD's glass. Where
 * they go is ./ar-marks.ts's; this class projects and draws.
 *
 * What draws a frame: on 8th Wall, a camera pipeline module, in step with the engine's render. On every
 * runtime, src/main.ts's frame loop (./frame-loop.ts) calls frame(), which draws whenever that module
 * has not drawn recently. So WebXR and native ARKit or ARCore sessions get marks too (F-13).
 *
 * The status line is not this class's. Every write to it goes through src/main.ts's
 * setupStatusOverlay(), and from there through ./status-line.ts.
 */
import * as THREE from 'three'
import { outlinePath } from './tag-outline.ts'
import { pinnedTag } from '../ar/walk-tags.ts'
import { trackingIsUsable } from '../ar/tracking-quality.ts'
import type { ARProvider } from '../ar/provider'
import type { RescanPatch } from '../capture/rescan-patches.ts'
import type { DetectionStore, StoredDetection } from '../scene/store'
import { cameraViewRect, ndcToScreen } from './pin-geometry'
import { pipelineDrewRecently } from './frame-loop.ts'
import { detectionFoundAt, thingIsUnsure } from './detection-facts.ts'
import { LOW_CONFIDENCE } from '../viewer/scan-health.ts'
import { ArMarkLayout, type ArThing, type Rect, type NameSide } from './ar-marks.ts'
import { collectFocus, turnHint } from './companion-focus.ts'

declare const XR8: {
  addCameraPipelineModule(mod: object): void
}

export type CaptureButtonCallback = () => Promise<void>

/** A thing more than 20 m away gets no mark. */
const MAX_PIN_DISTANCE_M = 20

interface Mark {
  el: HTMLDivElement
  transform?: string
}

interface Dot extends Mark {
  point: HTMLSpanElement
  side?: NameSide
  pill?: { name: HTMLSpanElement, words: HTMLSpanElement, dist: HTMLSpanElement }
}

function move(mark: Mark, x: number, y: number): void {
  // Direct transforms avoid inherited CSS variable updates on every dot,
  // label and hit area. Keep sub-pixel positions and skip unchanged frames.
  const transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
  if (mark.transform === transform) return
  mark.el.style.setProperty('transform', transform)
  mark.transform = transform
}

export class AROverlay {
  private container: HTMLElement
  private captureBtn: HTMLButtonElement
  /** The marks drawn, by thing, and the count bubbles, by the things they stand for. */
  private readonly dots = new Map<string, Dot>()
  private readonly bubbles = new Map<string, Mark>()
  private readonly layout = new ArMarkLayout()
  /** Reused Three.js camera — updated every frame from the SLAM pose */
  private _projCam: THREE.PerspectiveCamera | null = null
  /** performance.now() of the 8th Wall pipeline's last draw. Null until it has drawn, and on every other runtime. */
  private _lastPipelineMs: number | null = null
  /** While the phone has lost its place nothing can be pinned to the room, so no mark shows (A11c1). */
  private _suspended = false
  /** A thing removed with its Undo still on offer (src/main.ts): it has no mark until the removal is undone or done. */
  hidden: (key: string) => boolean = () => false
  /** Temporary camera focus. Never persist Companion matches as pinned tags. */
  private requested: ReadonlySet<string> = new Set()
  private readonly visible = new Set<string>()
  private direction?: string
  /** Temporary photo goal only. A hollow reticle never becomes a Thing. */
  patch?: RescanPatch
  private reticle?: Mark
  get focused(): ReadonlySet<string> { return this.requested }
  set focused(keys: ReadonlySet<string>) {
    if (keys.size !== this.requested.size || [...keys].some(key => !this.requested.has(key))) this.clearFeedback()
    this.requested = keys
  }
  get visibleFocus(): ReadonlySet<string> { return this.visible }
  get focusDirection(): string | undefined { return this.direction }

  private clearFeedback(): void {
    this.visible.clear()
    this.direction = undefined
  }
  private outline: SVGPathElement | null = null
  private outlineClip = ''
  private glass: HTMLElement[] | null = null
  private readonly worldPosition = new THREE.Vector3()
  private readonly projected = new THREE.Vector3()

  constructor(
    private readonly store: DetectionStore,
    private readonly use8thWall: boolean,
    private readonly provider: ARProvider,
  ) {
    // The camera's marks layer (src/ui/fp/camera.ts), under its glass; the overlay itself where there is no camera HUD.
    this.container = document.querySelector<HTMLElement>('#camera-hud .fp-cam-marks') ?? document.getElementById('ar-overlay')!
    this.captureBtn = document.getElementById('capture-btn') as HTMLButtonElement
  }

  mount(onCapture: CaptureButtonCallback): void {
    this.captureBtn.addEventListener('click', async () => {
      if (this.captureBtn.classList.contains('busy')) return
      try {
        await onCapture()
      } catch (error) {
        console.warn('[overlay] capture handler failed:', error)
      }
    })

    if (this.use8thWall) {
      // Hook into the 8th Wall pipeline instead of relying on XR8.Threejs.xrScene()
      // (the Threejs module is not loaded). We build the projection camera from
      // the SLAM pose captured in EighthWallProvider.
      const self = this
      XR8.addCameraPipelineModule({
        name: 'ci-scan-overlay-tick',
        onRender: () => {
          self._lastPipelineMs = performance.now()
          self.drawFrame(self._lastPipelineMs)
        },
      })
    }
  }

  /** Hides every mark while the coach says the phone lost its place, and shows them again after. */
  setSuspended(suspended: boolean): void {
    if (suspended === this._suspended) return
    this._suspended = suspended
    if (suspended) this.clearFeedback()
    this.container.classList.toggle('is-suspended', suspended)
  }

  /**
   * One frame of src/main.ts's frame loop, on every runtime. Draws the marks from the provider's pose,
   * unless the 8th Wall pipeline drew them within the last PIPELINE_GRACE_MS (./frame-loop.ts). With no
   * thing to place and none drawn, it does nothing, so an empty scan costs nothing per frame.
   */
  frame(nowMs: number = performance.now()): void {
    if (pipelineDrewRecently(this._lastPipelineMs, nowMs)) return
    this.drawFrame(nowMs)
  }

  private drawFrame(nowMs: number): void {
    // One snapshot per rendered frame. Checking the size through the store
    // separately used to copy every detection twice, even on pipeline frames.
    const dets = this._suspended ? null : this.store.currentRunDetections()
    const camera = dets && (dets.size || this.patch) ? this._buildCameraFromProvider() : null
    if (!camera || !dets) {
      // A latched last position is a bad hit target after a tracking loss.
      this.clearFeedback()
      if (this.reticle) this.reticle.el.hidden = true
      if (this.dots.size || this.bubbles.size) {
        this.outline?.setAttribute('d', '')
        this._draw([], [], null)
      }
      return
    }
    this.tickPins(camera, nowMs, dets)
  }

  /** Draw the marks through `camera`. frame() is the per-frame caller. This takes a camera a caller already has. */
  tick(camera: THREE.Camera): void {
    this.tickPins(camera, performance.now(), this._suspended ? new Map() : this.store.currentRunDetections())
  }

  /**
   * Builds (or updates) a Three.js PerspectiveCamera from the current SLAM pose.
   * Uses the camera intrinsics (FOV + aspect) read from processGpuResult.reality.
   */
  private _buildCameraFromProvider(): THREE.PerspectiveCamera | null {
    if (!this.provider.isTracking() || !trackingIsUsable(this.provider.trackingStatus?.() ?? 'UNKNOWN')) return null

    // Native provides a paired, age-checked display pose and projection.
    // Never fall back to the latched pose if that pair has expired.
    const read = this.provider.floorView
    const view = read?.call(this.provider)
    if (read && !view) return null
    const pose = view?.pose ?? this.provider.getPose()
    const fovY = this.provider.getCameraFovY()
    const aspect = this.provider.getCameraAspect()

    if (!this._projCam) {
      this._projCam = new THREE.PerspectiveCamera(fovY, aspect, 0.01, 1000)
    } else {
      this._projCam.fov = fovY
      this._projCam.aspect = aspect
      if (!view) this._projCam.updateProjectionMatrix()
    }

    if (view) {
      // Recover the off-axis projection in the same image as the floor
      // guide. A centred lens puts a tag to one side of its measured point.
      const { fx, fy, cx, cy, width, height } = view.intrinsics
      const p = this._projCam.projectionMatrix.elements
      p[0] = 2 * fx / width
      p[5] = 2 * fy / height
      p[8] = 1 - 2 * cx / width
      p[9] = 2 * cy / height - 1
      this._projCam.projectionMatrixInverse.copy(this._projCam.projectionMatrix).invert()
    }
    this._projCam.position.set(pose.position.x, pose.position.y, pose.position.z)
    this._projCam.quaternion.set(
      pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w,
    )
    this._projCam.updateMatrixWorld(true)
    return this._projCam
  }

  /** The camera controls are mounted before the first live frame. Read their
   * visible bounds together before writing any transforms. Do not search the
   * whole growing tree of dots and footprint tiles on every frame. */
  private _zoneGlass(): Rect[] {
    const hud = document.getElementById('camera-hud')
    if (!hud || hud.hidden) return []
    this.glass ??= Array.from(hud.querySelectorAll<HTMLElement>(
      '.fp-guide, .fp-cam-top, .fp-coach, .fp-cam-panel, .fp-cam-shutter, .fp-cam-well, .fp-sync-shortcut, .fp-cam-lined, .fp-cam-result',
    ))
    const avoid: Rect[] = []
    for (const el of this.glass) {
      if (el.hidden) continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) avoid.push(r)
    }
    return avoid
  }

  private tickPins(camera: THREE.Camera, nowMs: number, dets: ReadonlyMap<string, StoredDetection>): void {
    const w = window.innerWidth
    const h = window.innerHeight
    const canvas = document.getElementById('camerafeed')
    const view = cameraViewRect(canvas ? canvas.getBoundingClientRect() : null, { width: w, height: h })
    const image = { left: view.left, top: view.top, right: view.left + view.width, bottom: view.top + view.height }
    const camPos = camera.getWorldPosition(this.worldPosition)
    const proj = this.projected

    const things: ArThing[] = []
    for (const [key, det] of dets) {
      if (this.hidden(key)) continue
      const { x, y, z } = det.worldPos
      proj.set(x, y, z)
      const distance = camPos.distanceTo(proj)
      if (distance > MAX_PIN_DISTANCE_M) continue
      proj.project(camera)
      if (!Number.isFinite(proj.x + proj.y + proj.z) || Math.abs(proj.z) > 1 || Math.abs(proj.x) > 1 || Math.abs(proj.y) > 1) continue
      const screen = ndcToScreen(proj.x, proj.y, view)
      things.push({
        key,
        x: screen.x,
        y: screen.y,
        distance,
        name: det.label.toLowerCase(),
        // A tag placed by hand, an object of the room setup or a find a person confirmed: never a question mark.
        unsure: thingIsUnsure(det, LOW_CONFIDENCE),
        hollow: det.placement === 'fallback',
        pinned: pinnedTag(det) || this.focused.has(key),
        // The wall clock's time: captureTimestamp is the camera's for a photo's find and Date.now() for the room setup's.
        foundAt: detectionFoundAt(det) ?? 0,
      })
    }
    const avoid = this._zoneGlass()
    this.drawPatch(camera, view, avoid)
    const { dots, bubbles } = this.layout.layout(things, { width: w, height: h, image, avoid }, nowMs)
    if (this.focused.size) {
      // Read visibility before the DOM writes below. Sync and calibration can
      // hide the entire marks layer without dropping any stored detections.
      if (this._suspended || this.container.checkVisibility?.() === false) this.clearFeedback()
      else {
        collectFocus(this.visible, this.focused, dots, bubbles)
        this.direction = this.visible.size || this.use8thWall ? undefined : this.directionToFocus(camera, dets)
      }
    }
    // Restrict outlines to named, measured objects. Uncertain observations
    // keep a question mark without a guessed solid extent.
    const paths: string[] = []
    for (const dot of dots) {
      const d = dets.get(dot.key)
      if (!d?.obb || d.obb.basis === 'bbox-at-distance' || !dot.name || dot.name.unsure || dot.hollow) continue
      const path = outlinePath(d.obb,camera,view)
      if (path) paths.push(path)
    }
    if (paths.length && !this.outline) {
      const ns = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('class','fp-tag-outlines')
      svg.setAttribute('aria-hidden','true')
      this.outline = document.createElementNS(ns,'path')
      svg.append(this.outline)
      this.container.prepend(svg)
    }
    if (this.outline) {
      const svg = this.outline.ownerSVGElement
      if (svg && paths.length) {
        const clip = `inset(${image.top}px ${w - image.right}px ${h - image.bottom}px ${image.left}px)`
        if (this.outlineClip !== clip) {
          svg.style.clipPath = clip
          this.outlineClip = clip
        }
      }
      const path = paths.join('')
      if (this.outline.getAttribute('d') !== path) this.outline.setAttribute('d', path)
    }
    this._draw(dots, bubbles, dets)
  }

  private drawPatch(camera: THREE.Camera, view: ReturnType<typeof cameraViewRect>, avoid: Rect[]): void {
    const patch = this.patch
    if (!patch || this._suspended || this.use8thWall || patch.run !== this.store.arRunId ||
        (this.provider.getFrameEpoch?.() ?? patch.epoch) !== patch.epoch) {
      if (this.reticle) this.reticle.el.hidden = true
      return
    }
    const point = this.projected.copy(patch.point).project(camera)
    const { x, y } = ndcToScreen(point.x, point.y, view)
    if (!Number.isFinite(x + y + point.z) || Math.abs(point.z) > 1 ||
        Math.min(x - view.left, y - view.top, view.left + view.width - x, view.top + view.height - y) < 18 ||
        avoid.some(r => x > r.left - 18 && x < r.right + 18 && y > r.top - 18 && y < r.bottom + 18)) {
      if (this.reticle) this.reticle.el.hidden = true
      return
    }
    if (!this.reticle) {
      const el = document.createElement('div')
      el.className = 'fp-patch-reticle'
      el.setAttribute('aria-hidden', 'true')
      this.container.append(el)
      this.reticle = { el }
    }
    if (this.reticle.el.hidden) this.reticle.el.hidden = false
    move(this.reticle, x - 15, y - 15)
    avoid.push({ left: x - 18, top: y - 18, right: x + 18, bottom: y + 18 })
  }

  /** Prefer the smallest angular turn. Never point toward a guessed depth,
   * an object being removed, or a tag too far away to draw even after turning. */
  private directionToFocus(camera: THREE.Camera, dets: ReadonlyMap<string, StoredDetection>): string | undefined {
    let best = -Infinity
    let hint: string | undefined
    for (const key of this.focused) {
      const det = dets.get(key)
      if (!det || det.placement === 'fallback' || this.hidden(key)) continue
      const { x, y, z } = this.projected.copy(det.worldPos).applyMatrix4(camera.matrixWorldInverse)
      const distance = this.projected.length()
      if (!(distance > 0 && distance <= MAX_PIN_DISTANCE_M)) continue
      const alignment = -z / distance
      if (alignment <= best) continue
      const direction = turnHint(x, y, z, camera.projectionMatrix.elements)
      if (direction) { best = alignment; hint = direction }
    }
    return hint
  }

  private _draw(
    dots: ReturnType<ArMarkLayout['layout']>['dots'],
    bubbles: ReturnType<ArMarkLayout['layout']>['bubbles'],
    dets: ReadonlyMap<string, StoredDetection> | null,
  ): void {
    const seen = new Set<string>()
    for (const dot of dots) {
      seen.add(dot.key)
      let mark = this.dots.get(dot.key)
      if (!mark) {
        const el = document.createElement('div')
        el.className = 'fp-ar'
        el.dataset['key'] = dot.key
        el.setAttribute('role', 'button')
        const point = document.createElement('span')
        point.className = 'fp-ar-dot'
        el.append(point)
        this.container.append(el)
        mark = { el, point }
        this.dots.set(dot.key, mark)
      }
      move(mark, dot.x, dot.y)
      const { el, point } = mark
      const name = dets?.get(dot.key)?.label ?? ''
      if (el.getAttribute('aria-label') !== name) el.setAttribute('aria-label', name)
      point.classList.toggle('is-hollow', dot.hollow)
      el.classList.toggle('is-companion-match', this.focused.has(dot.key))
      if (!dot.name) {
        mark.pill?.name.remove()
        mark.pill = undefined
        continue
      }
      if (mark.side !== dot.name.side) {
        if (mark.side && mark.side !== 'right') el.classList.remove('is-' + mark.side)
        if (dot.name.side !== 'right') el.classList.add('is-' + dot.name.side)
        mark.side = dot.name.side
      }
      if (!mark.pill) {
        const pill = document.createElement('span')
        pill.className = 'fp-ar-name is-glass'
        const words = document.createElement('span')
        words.className = 'fp-ar-word'
        const dist = document.createElement('span')
        dist.className = 'fp-ar-dist'
        pill.append(words, dist)
        el.append(pill)
        mark.pill = { name: pill, words, dist }
      }
      const { name: pill, words, dist } = mark.pill
      pill.classList.toggle('is-unsure', dot.name.unsure)
      if (words.textContent !== dot.name.text) words.textContent = dot.name.text
      const hide = dot.name.distance === null
      if (dist.hidden !== hide) dist.hidden = hide
      const text = dot.name.distance ?? ''
      if (dist.textContent !== text) dist.textContent = text
    }
    for (const [key, mark] of this.dots) {
      if (seen.has(key)) continue
      mark.el.remove()
      this.dots.delete(key)
    }

    const bubbleKeys = new Set<string>()
    for (const bubble of bubbles) {
      bubbleKeys.add(bubble.key)
      let mark = this.bubbles.get(bubble.key)
      if (!mark) {
        const el = document.createElement('div')
        el.className = 'fp-ar'
        el.setAttribute('role', 'button')
        // The things it stands for, one key a line: a tap opens the Things sheet on them (A12).
        el.dataset['keys'] = bubble.keys.join('\n')
        const count = document.createElement('span')
        count.className = 'fp-ar-count is-glass'
        count.textContent = String(bubble.count)
        count.setAttribute('aria-label', `${bubble.count} things here`)
        el.append(count)
        this.container.append(el)
        mark = { el }
        this.bubbles.set(bubble.key, mark)
      }
      move(mark, bubble.x, bubble.y)
      mark.el.classList.toggle('is-companion-match', this.focused.size > 0 && bubble.keys.some(key => this.focused.has(key)))
    }
    for (const [key, mark] of this.bubbles) {
      if (bubbleKeys.has(key)) continue
      mark.el.remove()
      this.bubbles.delete(key)
    }
  }
}
