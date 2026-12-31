import type { Pose } from '../ar/provider.ts'
import { isUsablePose, rotate } from '../ar/scene-geometry.ts'
import type { ScaleMode } from '../world/scale-mode.ts'

const horizontal = (a: Pose['position'], b: Pose['position']) => Math.hypot(a.x - b.x, a.z - b.z)
const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/**
 * Pose-only prompts for a continuous room walk. Works with photos disabled.
 * A heading is a direction the camera held, never a photographed surface.
 * A return to the first heading and position is only a suggestion for overlap.
 */
export class ReturnPass {
  private run: string | null = null
  private epoch = -1
  private mode?: ScaleMode
  private start?: { position: Pose['position']; yaw: number }
  private previous?: Pose['position']
  private last = 0
  private pending = -1
  private since = 0
  private headings = new Set<number>()
  private awaySince?: number
  private left = false
  private backSince?: number
  private returned = false

  reset() {
    this.run = null
    this.headings.clear()
    this.pending = -1
    this.start = this.previous = undefined
    this.awaySince = this.backSince = undefined
    this.left = this.returned = false
  }

  observe(
    run: string | null,
    epoch: number,
    mode: ScaleMode | undefined,
    pose: Pose | null,
    ms: number,
    suggestTurns: boolean,
  ) {
    if (!run || !Number.isSafeInteger(epoch) || epoch < 0 || !Number.isFinite(ms) || !isUsablePose(pose)) {
      this.reset()
      return
    }
    const metric = mode === 'native-metric' || mode === 'webxr-metric'
    if (
      this.run !== run ||
      this.epoch !== epoch ||
      this.mode !== mode ||
      ms <= this.last ||
      ms - this.last > 2500 ||
      (metric && this.previous && horizontal(this.previous, pose.position) > 1.25)
    )
      this.reset()
    this.run = run
    this.epoch = epoch
    this.mode = mode
    this.last = ms
    this.previous = { ...pose.position }

    const ray = rotate(pose.rotation, { x: 0, y: 0, z: -1 })
    if (Math.abs(ray.y) > 0.35) {
      this.pending = -1
      this.backSince = this.awaySince = undefined
      return
    }
    const yaw = Math.atan2(ray.x, -ray.z)
    const start = (this.start ??= { position: this.previous, yaw })
    const offset = angle(yaw - start.yaw)
    const sector = Math.round((offset * 4) / Math.PI) & 7
    if (sector !== this.pending) {
      this.since = ms
      this.pending = sector
    }
    if (ms - this.since >= 600) this.headings.add(sector)

    const distance = horizontal(start.position, pose.position)
    if (metric && distance >= 1.5) {
      this.awaySince ??= ms
      if (ms - this.awaySince >= 600) this.left = true
    } else this.awaySince = undefined
    if (
      this.left &&
      !this.returned &&
      distance <= 0.55 &&
      Math.abs(pose.position.y - start.position.y) <= 0.5 &&
      Math.abs(offset) <= Math.PI / 12
    ) {
      this.backSince ??= ms
      if (ms - this.backSince >= 1500) this.returned = true
    } else this.backSince = undefined

    if (this.headings.size < 2) return
    if (this.left && !this.returned && this.headings.size >= 4) {
      if (distance > 0.55) return 'If clear, revisit your starting spot along the same path.'
      if (Math.abs(offset) > Math.PI / 12)
        return Math.abs(offset) > Math.PI * 0.9
          ? 'Turn slowly to face your first view.'
          : 'Turn ' + (offset > 0 ? 'left' : 'right') + ' toward your first view.'
      return Math.abs(pose.position.y - start.position.y) > 0.5
        ? 'Match the height of your first view.'
        : 'Pause to overlap your first view.'
    }
    // Used only without a photo guide. Stay silent on uncertain headings.
    if (metric && suggestTurns && this.headings.has(sector))
      for (let i = 1; i <= 4; i++) {
        const right = !this.headings.has((sector + i) & 7)
        if (right || !this.headings.has((sector - i) & 7)) {
          return 'Turn ' + (right ? 'right' : 'left') + ' slowly. Pause at the next corner.'
        }
      }
  }
}
