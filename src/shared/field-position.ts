import type { WallPin } from './field-work.ts'
import type { ReviewPlan } from './floor-plan-review.ts'

/** Two equal-looking plans cannot borrow one another's points. The fingerprint is
 * local to an account and destination and is never reused as a read credential. */
export async function wallSource(filename: string, revision: string) {
  if (!filename || !/^[a-f0-9]{64}$/.test(revision)) return ''
  const bytes = new TextEncoder().encode(JSON.stringify(['field-wall-v1', filename, revision]))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}

export function wallProfile(plan: ReviewPlan, index: number) {
  if (
    plan.frame !== 'scan' ||
    plan.units !== 'm' ||
    plan.upAxis !== 'y' ||
    plan.possibleMultipleLevels ||
    !Number.isInteger(index)
  )
    return null
  const w = plan.walls[index]
  if (!w) return null
  const bottom = w.bottomZ ?? plan.floorZ,
    top = w.topZ ?? plan.ceilingZ
  if (bottom == null || top == null) return null
  const length = Math.hypot(w.x2 - w.x1, w.y2 - w.y1)
  if (![bottom, top, length].every(Number.isFinite) || length < 0.01 || top <= bottom) return null
  return { length, bottom, height: top - bottom, w }
}

/** A person chooses the distances. Meeting the bounds is a geometric check only,
 * never a claim that an image camera or the depicted object was at this point. */
export function wallPoint(plan: ReviewPlan, source: string, pin: Pick<WallPin, 'source' | 'wall' | 'along' | 'up'>) {
  if (!source || source !== pin.source) return null
  const profile = wallProfile(plan, pin.wall)
  if (!profile) return null
  const { length, height, bottom, w } = profile
  if (
    ![pin.along, pin.up].every(Number.isFinite) ||
    pin.along < 0 ||
    pin.along > length ||
    pin.up < 0 ||
    pin.up > height
  )
    return null
  const f = pin.along / length
  return { x: w.x1 + f * (w.x2 - w.x1), y: bottom + pin.up, z: -(w.y1 + f * (w.y2 - w.y1)) }
}
