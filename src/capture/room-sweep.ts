import type { Pose } from '../ar/provider'
import type { CaptureSubject } from './capture-intent'

export type MissingSweep = 'floor' | 'ceiling' | 'both'
export const SWEEP_HINT = {
  floor: 'Tilt down. Trace the floor edge.',
  ceiling: 'Tilt up. Trace the ceiling edge.',
  corners: 'Scan corners and furniture from both sides.',
} as const

const MIN_VERTICAL = Math.sin(35 * Math.PI / 180)
const HOLD_MS = 600
const MAX_GAP_MS = 1600 // Allow one late 750 ms scanner tick, never a backgrounded tab.

/**
 * Coach the direction of a sweep. A tracked tilt is not proof of a measured
 * plane, and pointing at a table or lamp must never certify a floor plan.
 */
export class RoomSweep {
  private epoch = -1
  private observed = false
  private floor = false
  private ceiling = false
  private pending = 0
  private since = 0
  private last = 0

  /** Keep the reminder through a pause, but don't infer a missed sweep from a camera with no usable pose. */
  get missing(): MissingSweep | null {
    if (!this.observed) return null
    if (!this.floor) return this.ceiling ? 'floor' : 'both'
    return this.ceiling ? null : 'ceiling'
  }

  reset(): void {
    this.observed = false
    this.epoch = -1
    this.floor = this.ceiling = false
    this.pending = 0
  }

  /** Pass null whenever pose recording is paused or tracking is unreliable. */
  observe(subject: CaptureSubject, rotation: Pose['rotation'] | null, epoch: number, ms: number): string {
    if (epoch !== this.epoch || subject === 'object' || subject === 'person') {
      this.reset()
      this.epoch = epoch
    }
    if (subject === 'object' || subject === 'person') return ''
    if (!rotation || !Number.isFinite(ms)) {
      this.pending = 0
      return ''
    }
    const { x, y, z, w } = rotation
    const norm2 = x*x + y*y + z*z + w*w
    if (!(norm2 > 1e-8 && Number.isFinite(norm2))) {
      this.pending = 0
      return ''
    }
    this.observed = true
    // World Y component of the camera's local -Z axis, independent of roll and yaw.
    const vertical = 2 * (w*x - y*z) / norm2
    const direction = vertical <= -MIN_VERTICAL ? -1 : vertical >= MIN_VERTICAL ? 1 : 0
    if (direction !== this.pending || ms <= this.last || ms - this.last > MAX_GAP_MS) {
      this.pending = direction
      this.since = ms
    }
    this.last = ms
    if (ms - this.since >= HOLD_MS) {
      if (direction < 0) this.floor = true
      if (direction > 0) this.ceiling = true
    }
    if (!this.floor) return SWEEP_HINT.floor
    if (!this.ceiling) return SWEEP_HINT.ceiling
    return SWEEP_HINT.corners
  }
}
