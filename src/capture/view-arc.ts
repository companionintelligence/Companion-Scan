/**
 * A short, contiguous sequence looking toward a common center. A capture cue only.
 * The estimated center must project into each photo. This cannot prove object
 * identity, visibility through obstructions, or that training will succeed.
 * Uses the same limits as the Kotlin and Unity room guides.
 */
import { projectToFrame, type ProjectableFrame } from '../shared/frame-projection.ts'

type Vector = { x: number, y: number, z: number }
export type ArcLens = {
  width: number, height: number, fovYDeg: number,
  fx?: number, fy?: number, cx?: number, cy?: number,
}
interface View {
  pose: ProjectableFrame['pose']
  ray: Vector
  at: number
  intrinsics: ArcLens
  metric: boolean
}
type ArcCorrection = 'slower' | 'wider' | 'center' | 'spacing'
export interface ArcProgress {
  views: number
  complete: boolean
  retry: boolean
  /** Eight candidates, still missing a well-spaced arc. */
  resample?: boolean
  correction?: ArcCorrection
}

export function usableLens(lens: ArcLens): boolean {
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

function correctionFor(views: View[]): ArcCorrection | null {
  const first = views[0], last = views[views.length - 1]
  if (last.at - first.at < 1500) return 'slower'
  // Intersect the two endpoint sight lines on the horizontal plane, then
  // check the full 3-D direction of EVERY view, including intermediate ones.
  const a = first.ray, b = last.ray
  const start = first.pose.position
  const dx = last.pose.position.x - start.x, dz = last.pose.position.z - start.z
  const lateral = Math.abs(dx * a.z - dz * a.x) / Math.hypot(a.x, a.z)
  if (first.metric && lateral < .30) return 'wider'
  const det = a.x * b.z - a.z * b.x
  if (Math.abs(det) < Math.sin(8 * radians) * Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z)) return 'center'
  const t = (dx * b.z - dz * b.x) / det
  if (!(t > 0) || (first.metric && (t < .25 || t > 12))) return 'center'
  if (!first.metric && lateral < .12 * t) return 'wider'
  const target = { x: start.x + t * a.x, y: start.y + t * a.y, z: start.z + t * a.z }
  const length = Math.hypot(dx, dz)
  // Relative spacing works in both metric and arbitrary units. A jump across
  // 30% of the chord skips more than two evenly spaced intervals out of seven.
  // Keep a 5% separation between credited views so jitter cannot fill the arc.
  let progress = 0, credited = 0, distinct = 1
  for (const view of views) {
    const { position } = view.pose
    const x = position.x - start.x, z = position.z - start.z
    const along = (x * dx + z * dz) / (length * length)
    if (!Number.isFinite(along) || along < progress - .12 || along > progress + .30) return 'spacing'
    if (along >= credited + .05) {
      credited = along
      distinct++
    }
    progress = Math.max(along, progress)
    // A 14° cone alone can include points outside a cropped, rolled or zoomed
    // image. Use the editor's projection, without its metric room-depth limits.
    const pixel = projectToFrame(view, target, { nearM: Number.MIN_VALUE, farM: Infinity })
    const distance = Math.hypot(target.x - position.x, target.y - position.y, target.z - position.z)
    if (!pixel || !(pixel.depthM >= Math.cos(14 * radians) * distance)) return 'center'
  }
  return distinct >= 8 ? null : 'spacing'
}

export class ViewArc {
  private samples: View[] = []
  private done = false
  private retry = false
  private active = false
  private correction: ArcCorrection | null = null

  progress(): ArcProgress | undefined {
    if (!this.active) return undefined
    return {
      views: this.done ? 8 : Math.min(this.samples.length, 7), complete: this.done, retry: this.retry,
      ...(this.correction ? { resample: true, correction: this.correction } : {}),
    }
  }

  interrupt(): void {
    if (this.done) return
    if (this.samples.length >= 3) this.retry = true
    this.samples = []
    this.correction = null
  }

  accept(pose: View['pose'], ray: Vector, metric: boolean, at?: number, lens?: ArcLens): void {
    if (this.done) return
    if (at === undefined || !Number.isFinite(at) || at < 0 || !lens || !usableLens(lens)) {
      this.interrupt()
      return
    }
    this.active = true
    if (Math.abs(ray.y) > .78) return this.interrupt()
    const previous = this.samples[this.samples.length - 1]
    if (previous) {
      const gapMs = at - previous.at
      const p = pose.position, q = previous.pose.position
      const delta = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
      if (previous.metric !== metric || gapMs <= 0 || gapMs > 2500 || !sameLens(this.samples[0].intrinsics, lens) ||
          dot(ray, previous.ray) < Math.cos(20 * radians) || (metric && delta > .65)) {
        this.interrupt()
      } else if (gapMs < 180 || delta <= (metric ? .015 : 0)) return
    }
    this.samples.push({ pose: { position: { ...pose.position }, rotation: { ...pose.rotation } }, ray, metric, at, intrinsics: { ...lens } })
    if (this.samples.length > 16) this.samples.shift()
    if (this.samples.length >= 3) this.retry = false
    // Any contiguous suffix may pass. If none does, coach the latest eight
    // views so a corrected mistake doesn't keep driving the prompt.
    for (let i = 0; i <= this.samples.length - 8; i++) {
      this.correction = correctionFor(this.samples.slice(i))
      if (!this.correction) {
        this.done = true
        break
      }
    }
  }
}
