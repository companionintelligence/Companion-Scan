/**
 * AR overlay: the camera's names and dots (the design's "AR names and dots", A10 and A12) and the shutter.
 *
 * Each thing the walk placed gets a dot at its spot, projected through a camera built from the SLAM pose and the camera
 * intrinsics every frame. Three at most carry a name pill with the live distance, and each shrinks to its dot after
 * 3 s; dots that crowd merge into a count bubble; nothing sits in the top or bottom bands or on the HUD's glass. Where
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
import type { ARProvider } from '../ar/provider'
import type { DetectionStore, StoredDetection } from '../scene/store'
import { cameraViewRect, ndcToScreen } from './pin-geometry'
import { pipelineDrewRecently } from './frame-loop.ts'
import { thingIsUnsure } from './detection-facts.ts'
import { LOW_CONFIDENCE } from '../viewer/scan-health.ts'
import { ArMarkLayout, type ArThing, type Rect } from './ar-marks.ts'

declare const XR8: {
  addCameraPipelineModule(mod: object): void
}

export type CaptureButtonCallback = () => Promise<void>

/** A thing more than 20 m away gets no mark. */
const MAX_PIN_DISTANCE_M = 20

export class AROverlay {
  private container: HTMLElement
  private captureBtn: HTMLButtonElement
  /** The marks drawn, by thing, and the count bubbles, by the things they stand for. */
  private readonly dots = new Map<string, HTMLDivElement>()
  private readonly bubbles = new Map<string, HTMLDivElement>()
  private readonly layout = new ArMarkLayout()
  /** Reused Three.js camera — updated every frame from the SLAM pose */
  private _projCam: THREE.PerspectiveCamera | null = null
  /** performance.now() of the 8th Wall pipeline's last draw. Null until it has drawn, and on every other runtime. */
  private _lastPipelineMs: number | null = null
  /** While the phone has lost its place nothing can be pinned to the room, so no mark shows (A11c1). */
  private _suspended = false
  /** A thing removed with its Undo still on offer (src/main.ts): it has no mark until the removal is undone or done. */
  hidden: (key: string) => boolean = () => false
  /** Each drawn thing's name, for its mark's label: a tap on a mark opens its card (A12). */
  private outline: SVGPathElement | null = null
  private readonly names = new Map<string, string>()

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
          const cam = self._buildCameraFromProvider()
          if (cam) self.tickPins(cam)
        },
      })
    }
  }

  /** Hides every mark while the coach says the phone lost its place, and shows them again after. */
  setSuspended(suspended: boolean): void {
    if (suspended === this._suspended) return
    this._suspended = suspended
    this.container.classList.toggle('is-suspended', suspended)
  }

  /**
   * One frame of src/main.ts's frame loop, on every runtime. Draws the marks from the provider's pose,
   * unless the 8th Wall pipeline drew them within the last PIPELINE_GRACE_MS (./frame-loop.ts). With no
   * thing to place and none drawn, it does nothing, so an empty scan costs nothing per frame.
   */
  frame(nowMs: number = performance.now()): void {
    if (this.store.currentRunDetections().size === 0 && this.dots.size === 0 && this.bubbles.size === 0) return
    if (pipelineDrewRecently(this._lastPipelineMs, nowMs)) return
    const cam = this._buildCameraFromProvider()
    if (cam) this.tickPins(cam, nowMs)
  }

  /** Draw the marks through `camera`. frame() is the per-frame caller. This takes a camera a caller already has. */
  tick(camera: THREE.Camera): void {
    this.tickPins(camera)
  }

  /**
   * Builds (or updates) a Three.js PerspectiveCamera from the current SLAM pose.
   * Uses the camera intrinsics (FOV + aspect) read from processGpuResult.reality.
   */
  private _buildCameraFromProvider(): THREE.PerspectiveCamera | null {
    if (!this.provider.isTracking()) return null

    const pose   = this.provider.getPose()
    const fovY   = this.provider.getCameraFovY()
    const aspect = this.provider.getCameraAspect()

    if (!this._projCam) {
      this._projCam = new THREE.PerspectiveCamera(fovY, aspect, 0.01, 1000)
    } else {
      this._projCam.fov    = fovY
      this._projCam.aspect = aspect
      this._projCam.updateProjectionMatrix()
    }

    this._projCam.position.set(pose.position.x, pose.position.y, pose.position.z)
    this._projCam.quaternion.set(
      pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w,
    )
    this._projCam.updateMatrixWorld(true)
    return this._projCam
  }

  /** The HUD's glass that marks keep off, and the coach plate's foot. */
  private _zoneGlass(): { avoid: Rect[], coachBottom: number | null } {
    const avoid: Rect[] = []
    let coachBottom: number | null = null
    const hud = document.getElementById('camera-hud')
    if (!hud || hud.hidden) return { avoid, coachBottom }
    for (const el of hud.querySelectorAll<HTMLElement>('.fp-cam-top, .fp-coach, .fp-cam-panel, .fp-cam-shutter, .fp-cam-well')) {
      if (el.hidden) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      avoid.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom })
      if (el.classList.contains('fp-coach')) coachBottom = r.bottom
    }
    return { avoid, coachBottom }
  }

  private tickPins(camera: THREE.Camera, nowMs: number = performance.now()): void {
    const w = window.innerWidth
    const h = window.innerHeight
    // The camera canvas can be smaller than the viewport (contain fit). Marks map through its rect.
    const canvas = document.getElementById('camerafeed')
    const view = cameraViewRect(canvas ? canvas.getBoundingClientRect() : null, { width: w, height: h })
    const camPos = new THREE.Vector3()
    camera.getWorldPosition(camPos)
    const proj = new THREE.Vector3()
    // Read once a frame, from the live frame's detections only: an object an earlier run saved has a position in
    // that run's frame, so it gets no mark (see DetectionStore.currentRunDetections).
    const dets = this._suspended ? new Map<string, StoredDetection>() : this.store.currentRunDetections()

    const things: ArThing[] = []
    this.names.clear()
    for (const [key, det] of dets) {
      if (this.hidden(key)) continue
      this.names.set(key, det.label)
      const { x, y, z } = det.worldPos
      proj.set(x, y, z).project(camera)
      // Behind the camera (NDC z > 1)
      if (!Number.isFinite(proj.x + proj.y + proj.z) || proj.z > 1 || proj.z < -1) continue
      const screen = ndcToScreen(proj.x, proj.y, view)
      const distance = camPos.distanceTo(new THREE.Vector3(x, y, z))
      if (distance > MAX_PIN_DISTANCE_M) continue
      things.push({
        key,
        x: screen.x,
        y: screen.y,
        distance,
        name: det.label.toLowerCase(),
        // A tag placed by hand, an object of the room setup or a find a person confirmed: never a question mark.
        unsure: thingIsUnsure(det, LOW_CONFIDENCE),
        hollow: det.placement === 'fallback',
        pinned: pinnedTag(det),
        foundAt: det.captureTimestamp ?? 0,
      })
    }
    const glass = this._zoneGlass()
    const { dots, bubbles } = this.layout.layout(things, { width: w, height: h, ...glass }, nowMs)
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
      const path=paths.join('')
      if (this.outline.getAttribute('d') !== path) this.outline.setAttribute('d', path)
    }
    this._draw(dots, bubbles)
  }

  private _draw(dots: ReturnType<ArMarkLayout['layout']>['dots'], bubbles: ReturnType<ArMarkLayout['layout']>['bubbles']): void {
    const seen = new Set<string>()
    for (const dot of dots) {
      seen.add(dot.key)
      let el = this.dots.get(dot.key)
      if (!el) {
        el = document.createElement('div')
        el.className = 'fp-ar'
        el.dataset['key'] = dot.key
        el.setAttribute('role', 'button')
        const mark = document.createElement('span')
        mark.className = 'fp-ar-dot'
        el.append(mark)
        this.container.append(el)
        this.dots.set(dot.key, el)
      }
      el.style.setProperty('--x', `${dot.x.toFixed(1)}px`)
      el.style.setProperty('--y', `${dot.y.toFixed(1)}px`)
      const name = this.names.get(dot.key) ?? ''
      if (el.getAttribute('aria-label') !== name) el.setAttribute('aria-label', name)
      el.querySelector('.fp-ar-dot')?.classList.toggle('is-hollow', dot.hollow)
      el.classList.remove('is-left', 'is-above', 'is-below')
      let pill = el.querySelector<HTMLElement>('.fp-ar-name')
      if (!dot.name) {
        pill?.remove()
        continue
      }
      if (dot.name.side !== 'right') el.classList.add(`is-${dot.name.side}`)
      if (!pill) {
        pill = document.createElement('span')
        pill.className = 'fp-ar-name is-glass'
        const words = document.createElement('span')
        words.className = 'fp-ar-word'
        const dist = document.createElement('span')
        dist.className = 'fp-ar-dist'
        pill.append(words, dist)
        el.append(pill)
      }
      pill.classList.toggle('is-unsure', dot.name.unsure)
      const words = pill.querySelector('.fp-ar-word')
      if (words && words.textContent !== dot.name.text) words.textContent = dot.name.text
      const dist = pill.querySelector<HTMLElement>('.fp-ar-dist')
      if (dist) {
        dist.hidden = dot.name.distance === null
        const text = dot.name.distance ?? ''
        if (dist.textContent !== text) dist.textContent = text
      }
    }
    for (const [key, el] of this.dots) {
      if (seen.has(key)) continue
      el.remove()
      this.dots.delete(key)
    }

    const bubbleKeys = new Set<string>()
    for (const bubble of bubbles) {
      bubbleKeys.add(bubble.key)
      let el = this.bubbles.get(bubble.key)
      if (!el) {
        el = document.createElement('div')
        el.className = 'fp-ar'
        el.setAttribute('role', 'button')
        // The things it stands for, one key a line: a tap opens the Things sheet on them (A12).
        el.dataset['keys'] = bubble.keys.join('\n')
        const count = document.createElement('span')
        count.className = 'fp-ar-count is-glass'
        el.append(count)
        this.container.append(el)
        this.bubbles.set(bubble.key, el)
      }
      el.style.setProperty('--x', `${bubble.x.toFixed(1)}px`)
      el.style.setProperty('--y', `${bubble.y.toFixed(1)}px`)
      const count = el.querySelector('.fp-ar-count')
      if (count && count.textContent !== String(bubble.count)) {
        count.textContent = String(bubble.count)
        count.setAttribute('aria-label', `${bubble.count} things here`)
      }
    }
    for (const [key, el] of this.bubbles) {
      if (bubbleKeys.has(key)) continue
      el.remove()
      this.bubbles.delete(key)
    }
  }
}
