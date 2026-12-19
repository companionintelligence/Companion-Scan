/**
 * A short, contiguous sequence looking toward a common center. A capture cue only.
 * No semantic match, image coverage, or camera calibration is inferred from poses.
 * Uses the same limits as the Kotlin and Unity room guides.
 */
type Vector = { x: number, y: number, z: number }
export type ArcLens = {
  width: number, height: number, fovYDeg: number,
  fx?: number, fy?: number, cx?: number, cy?: number,
}
interface View {
  position: Vector
  ray: Vector
  at: number
  lens: ArcLens
  metric: boolean
}
export interface ArcProgress {
  views: number
  complete: boolean
  retry: boolean
  /** Eight candidates, still missing a well-spaced arc. */
  resample?: boolean
}

function usable(lens: ArcLens): boolean {
  const { width, height, fx, fy, cx, cy, fovYDeg } = lens
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return false
  if (fx === undefined && fy === undefined && cx === undefined && cy === undefined)
    return fovYDeg > 0 && fovYDeg < 180
  return fx !== undefined && fy !== undefined && cx !== undefined && cy !== undefined &&
    [fx, fy, cx, cy].every(Number.isFinite) && fx > 0 && fy > 0 && cx >= 0 && cx <= width && cy >= 0 && cy <= height
}

function sameLens(a: ArcLens, b: ArcLens): boolean {
  if (a.width !== b.width || a.height !== b.height) return false
  if (!a.fx || !b.fx) return !a.fx && !b.fx && Math.abs(b.fovYDeg - a.fovYDeg) <= 2
  // Allow small focus changes, but never join different crops or eyes.
  return Math.abs(b.fx / a.fx - 1) <= .03 && Math.abs(b.fy! / a.fy! - 1) <= .03 &&
    Math.abs(b.cx! - a.cx!) <= .03 * a.width && Math.abs(b.cy! - a.cy!) <= .03 * a.height
}

const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z
const radians = Math.PI / 180

function converges(views: View[]): boolean {
  const first = views[0], last = views[views.length - 1]
  if (last.at - first.at < 1500) return false
  // Intersect the two endpoint sight lines on the horizontal plane, then
  // check the full 3-D direction of EVERY view, including intermediate ones.
  const a = first.ray, b = last.ray
  const det = a.x * b.z - a.z * b.x
  if (Math.abs(det) < Math.sin(8 * radians) * Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z)) return false
  const dx = last.position.x - first.position.x, dz = last.position.z - first.position.z
  const t = (dx * b.z - dz * b.x) / det
  if (!(t > 0) || (first.metric && (t < .25 || t > 12))) return false
  const lateral = Math.abs(dx * a.z - dz * a.x) / Math.hypot(a.x, a.z)
  if (lateral < (first.metric ? .30 : .12 * t)) return false
  const length = Math.hypot(dx, dz)
  // Relative spacing works in both metric and arbitrary units. A jump across
  // 30% of the chord skips more than two evenly spaced intervals out of seven.
  // Keep a 5% separation between credited views so jitter cannot fill the arc.
  let progress = 0, credited = 0, distinct = 1
  for (const { position, ray } of views) {
    const x = position.x - first.position.x, z = position.z - first.position.z
    const along = (x * dx + z * dz) / (length * length)
    if (!Number.isFinite(along) || along < progress - .12 || along > progress + .30) return false
    if (along >= credited + .05) {
      credited = along
      distinct++
    }
    progress = Math.max(along, progress)
    const target = { x: t * a.x - x, y: t * a.y + first.position.y - position.y, z: t * a.z - z }
    const distance = Math.hypot(target.x, target.y, target.z)
    if (!(distance > 0) || dot(target, ray) < Math.cos(14 * radians) * distance) return false
  }
  return distinct >= 8
}

export class ViewArc {
  private samples: View[] = []
  private done = false
  private retry = false
  private active = false

  progress(): ArcProgress | undefined {
    if (!this.active) return undefined
    return {
      views: this.done ? 8 : Math.min(this.samples.length, 7), complete: this.done, retry: this.retry,
      ...(!this.done && this.samples.length >= 8 ? { resample: true } : {}),
    }
  }

  interrupt(): void {
    if (this.done) return
    if (this.samples.length >= 3) this.retry = true
    this.samples = []
  }

  accept(position: Vector, ray: Vector, metric: boolean, at?: number, lens?: ArcLens): void {
    if (this.done) return
    if (at === undefined || !Number.isFinite(at) || at < 0 || !lens || !usable(lens)) {
      this.interrupt()
      return
    }
    this.active = true
    if (Math.abs(ray.y) > .78) return this.interrupt()
    const previous = this.samples[this.samples.length - 1]
    if (previous) {
      const gapMs = at - previous.at
      const delta = Math.hypot(position.x - previous.position.x, position.y - previous.position.y, position.z - previous.position.z)
      if (previous.metric !== metric || gapMs <= 0 || gapMs > 2500 || !sameLens(this.samples[0].lens, lens) ||
          dot(ray, previous.ray) < Math.cos(20 * radians) || (metric && delta > .65)) {
        this.interrupt()
      } else if (gapMs < 180 || delta <= (metric ? .015 : 0)) return
    }
    this.samples.push({ position, ray, metric, at, lens: { ...lens } })
    if (this.samples.length > 16) this.samples.shift()
    if (this.samples.length >= 3) this.retry = false
    // A turn into an arc should be recoverable without an explicit restart.
    for (let i = this.samples.length - 8; i >= 0; i--) {
      if (converges(this.samples.slice(i))) {
        this.done = true
        break
      }
    }
  }
}
