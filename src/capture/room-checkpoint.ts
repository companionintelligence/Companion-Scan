import { isUsablePose } from '../ar/scene-geometry.ts'
import { homeDoorCandidates, observedCrossing, side } from './home-door.ts'
import type { HomeStep } from './home-stitch.ts'

/** A segment number orders the walk. Crossing back starts another segment.
 * The stitcher, not a door ID, decides whether two segments are the same room. */
export class RoomCheckpoints {
  room = 1
  private crossed = -Infinity
  private history: HomeStep[] = []

  reset() {
    this.room = 1
    this.crossed = -Infinity
    this.interrupt()
  }

  interrupt() {
    this.history = []
  }

  advance(ms: number) {
    this.room++
    this.crossed = ms
    this.interrupt()
  }

  /** Reuse the stitcher's clearance, floor support and tracked crossing
   * checks. Reject ambiguous overlaps and debounce a jittery threshold. */
  observe(frame: Omit<HomeStep, 'room' | 'doorId'>): string | undefined {
    const { planes, pose, epoch, timestampMs: ms } = frame
    if (!isUsablePose(pose) || !Number.isFinite(ms) || !Number.isSafeInteger(epoch) || epoch < 0) {
      this.interrupt()
      return
    }
    const last = this.history.at(-1)
    if (last && (last.epoch !== epoch || ms <= last.timestampMs || ms - last.timestampMs > 1800))
      this.interrupt()
    let door: string | undefined
    if (this.history.length && ms - this.crossed >= 1800) {
      for (const candidate of homeDoorCandidates(planes, epoch)) {
        if (
          Math.abs(side(candidate, pose.position)) > 1.6 ||
          !this.history.some((s) => side(candidate, s.pose.position) * side(candidate, pose.position) < 0)
        )
          continue
        if (!observedCrossing(this.history, { ...frame, room: this.room + 1, doorId: candidate.id })) continue
        if (door) {
          this.interrupt()
          return
        }
        door = candidate.id
      }
    }
    if (door) this.advance(ms)
    this.history.push({ ...frame, room: this.room })
    if (this.history.length > 9) this.history.shift()
    return door
  }
}
