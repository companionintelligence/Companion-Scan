/**
 * Zooming a plan: two fingers pinch it and drag it, one finger drags it once it is zoomed in and a double tap zooms to
 * the spot, or back to the whole plan. On a computer the trackpad's pinch or Ctrl with the wheel zooms and a drag moves.
 *
 * The plan is drawn again at each step (./footprint.ts, `view`) rather than stretched, so names and lines keep their size
 * and more names fit as the tiles grow. Only the plan zooms. A pinch anywhere else on a page is still the page's own
 * (WCAG 1.4.4, scripts/check-viewport-zoom.mjs) and while the whole plan shows one finger on it scrolls the page.
 */

/** Where a plan is looked at: a point at (px, py) of the whole drawing is drawn at (px * scale + x, py * scale + y). */
export interface PlanView {
  readonly scale: number
  readonly x: number
  readonly y: number
}

interface Point { x: number, y: number }
interface Size { w: number, h: number }

export const WHOLE_PLAN: PlanView = { scale: 1, x: 0, y: 0 }

/** A double tap zooms this much. */
export const DOUBLE_TAP_SCALE = 2.5
/** A tile, half a metre, is drawn no bigger than this. */
const TILE_MAX_PX = 96
const SCALE_MAX = 8
const SCALE_LEAST_MAX = 2
/** Two taps this close in time and place are a double tap. A finger that moved further than the slop did not tap. */
const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_PX = 30
const TAP_SLOP_PX = 8
/** Zoom per pixel of a trackpad pinch, which comes as wheel events with ctrlKey. */
const WHEEL_ZOOM_PER_PX = 0.01

/** The most a plan zooms in, from its tile's size when the whole plan shows. */
export function maxPlanScale(tilePx: number): number {
  return tilePx > 0 ? Math.min(SCALE_MAX, Math.max(SCALE_LEAST_MAX, TILE_MAX_PX / tilePx)) : 1
}

/** `view` with its edges kept outside the frame, so a plan can't be dragged out of sight. */
function kept(view: PlanView, size: Size): PlanView {
  if (view.scale <= 1.001) return WHOLE_PLAN
  const within = (at: number, length: number): number => Math.min(0, Math.max(length - length * view.scale, at))
  return { scale: view.scale, x: within(view.x, size.w), y: within(view.y, size.h) }
}

/** `view` zoomed by `factor` about `at` (px in the frame): what is under the fingers stays under them. */
export function zoomPlan(view: PlanView, factor: number, at: Point, size: Size, max: number): PlanView {
  const scale = Math.min(Math.max(max, 1), Math.max(1, view.scale * factor))
  const by = scale / view.scale
  return kept({ scale, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by }, size)
}

export function movePlan(view: PlanView, dx: number, dy: number, size: Size): PlanView {
  return kept({ scale: view.scale, x: view.x + dx, y: view.y + dy }, size)
}

/**
 * One plan's zoom. It outlives the drawing, which is made again as things are named or a wall is tapped: attach it to each
 * new element and it goes on as it was.
 */
export class PlanZoom {
  view: PlanView = WHOLE_PLAN
  private max = 1
  private frame: HTMLElement | null = null
  private redraw: () => void = () => {}
  private readonly fingers = new Map<number, Point>()
  private moved = false
  private lastTap: (Point & { at: number }) | null = null
  private queued = 0

  /** Says how big a tile was drawn, which sets how far the plan zooms. Call it after each drawing. */
  drawn(tilePx: number): void {
    this.max = maxPlanScale(tilePx / this.view.scale)
  }

  /** Back to the whole plan. The caller draws. */
  reset(): void {
    this.view = WHOLE_PLAN
    this.lastTap = null
    this.mark()
  }

  /**
   * Takes the gestures on `frame`, which holds the drawing alone and calls `redraw` when the view changes. The drawing is
   * replaced mid-gesture, so it takes no pointer itself (CSS): a finger whose element went would be lost.
   */
  attach(frame: HTMLElement, redraw: () => void): void {
    this.redraw = redraw
    if (this.frame === frame) return
    this.frame = frame
    this.fingers.clear()
    frame.classList.add('is-zoomable')
    this.mark()
    const mine = (): boolean => this.frame === frame
    const at = (event: MouseEvent): Point => {
      const box = this.drawingBox()
      return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) }
    }
    // A second finger makes it a pinch: held here, the page neither scrolls nor zooms with it.
    frame.addEventListener('touchstart', (event) => {
      if (mine() && event.targetTouches.length > 1 && event.cancelable) event.preventDefault()
    }, { passive: false })
    frame.addEventListener('pointerdown', (event) => {
      if (!mine() || event.button !== 0) return
      if (this.fingers.size === 0) this.moved = false
      this.fingers.set(event.pointerId, at(event))
      if (this.fingers.size > 1) this.moved = true
      if (event.pointerType === 'mouse') frame.setPointerCapture?.(event.pointerId)
    })
    frame.addEventListener('pointermove', (event) => {
      if (mine()) this.drag(event.pointerId, at(event))
    })
    frame.addEventListener('pointerup', (event) => {
      if (!mine() || !this.fingers.delete(event.pointerId) || this.moved || this.fingers.size > 0) return
      this.tap(at(event), event.timeStamp)
    })
    // The browser took the finger, to scroll the page.
    frame.addEventListener('pointercancel', (event) => {
      this.fingers.delete(event.pointerId)
    })
    // A drag or a pinch that ends over a wall is not a tap on it.
    frame.addEventListener('click', (event) => {
      if (!mine() || !this.moved) return
      this.moved = false
      event.stopImmediatePropagation()
    }, { capture: true })
    frame.addEventListener('wheel', (event) => {
      if (!mine() || !event.ctrlKey) return
      event.preventDefault()
      this.show(zoomPlan(this.view, Math.exp(-event.deltaY * WHEEL_ZOOM_PER_PX), at(event), this.size(), this.max))
    }, { passive: false })
  }

  /** The drawing's own box: a frame can be wider than it. */
  private drawingBox(): DOMRect | undefined {
    return (this.frame?.firstElementChild ?? this.frame)?.getBoundingClientRect()
  }

  private size(): Size {
    const box = this.drawingBox()
    return { w: box?.width ?? 0, h: box?.height ?? 0 }
  }

  private drag(id: number, now: Point): void {
    const was = this.fingers.get(id)
    if (!was) return
    const other = [...this.fingers].find(([key]) => key !== id)?.[1]
    if (!other) {
      // A finger that hasn't left its spot can still be a tap. One finger moves the plan only once it is zoomed in.
      if (!this.moved && Math.hypot(now.x - was.x, now.y - was.y) < TAP_SLOP_PX) return
      this.moved = true
      this.fingers.set(id, now)
      if (this.view.scale > 1) this.show(movePlan(this.view, now.x - was.x, now.y - was.y, this.size()))
      return
    }
    if (this.fingers.size > 2) return
    this.fingers.set(id, now)
    const apart = (a: Point): number => Math.hypot(a.x - other.x, a.y - other.y)
    const middle = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
    const size = this.size()
    // The middle of two fingers goes half as far as the one that moved.
    const moved = this.view.scale > 1 ? movePlan(this.view, (now.x - was.x) / 2, (now.y - was.y) / 2, size) : this.view
    this.show(apart(was) > 0 ? zoomPlan(moved, apart(now) / apart(was), middle, size, this.max) : moved)
  }

  private tap(spot: Point, at: number): void {
    const last = this.lastTap
    if (!last || at - last.at > DOUBLE_TAP_MS || Math.hypot(spot.x - last.x, spot.y - last.y) > DOUBLE_TAP_PX) {
      this.lastTap = { ...spot, at }
      return
    }
    this.lastTap = null
    this.show(this.view.scale > 1 ? WHOLE_PLAN : zoomPlan(WHOLE_PLAN, DOUBLE_TAP_SCALE, spot, this.size(), this.max))
  }

  private show(view: PlanView): void {
    if (view.scale === this.view.scale && view.x === this.view.x && view.y === this.view.y) return
    this.view = view
    this.mark()
    if (this.queued) return
    this.queued = requestAnimationFrame(() => {
      this.queued = 0
      this.redraw()
    })
  }

  /** Zoomed in, one finger is the plan's. The whole plan leaves it to the page. */
  private mark(): void {
    this.frame?.classList.toggle('is-zoomed', this.view.scale > 1)
  }
}
