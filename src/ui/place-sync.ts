import { floorMark, rememberFloorMark, roomWithMark, type FloorMark } from '../ar/floor-mark.ts'
import type { SceneCapability } from '../ar/provider.ts'
import type { StoredDetection } from '../scene/store.ts'
import type { Vec3 } from '../world/types.ts'
import { phoneFloorHit } from './phone-sync.ts'

type Pair = { landmark: Vec3; headingMarker: Vec3 }
type Pending = { pair: Pair; epoch: number; run: string; scene: SceneCapability }

/** The actual taps matter. A fitted Place matrix can move the origin or rotate
 * the heading. Never turn an unchecked calibration or another walk into a tag. */
export function measuredPair(scene: SceneCapability, pair: Pair, epoch: number) {
  const room = scene.snapshot()
  const a = phoneFloorHit(room, epoch, pair.landmark)
  const b = phoneFloorHit(room, epoch, pair.headingMarker)
  return a && b ? floorMark(a, b) : null
}

export function finishMarkReady(scene: SceneCapability, epoch: number, tags: readonly StoredDetection[]) {
  const room = scene.snapshot()
  const mark = roomWithMark(scene, room, tags).syncAnchor
  return !!mark && mark.epoch === epoch && !!phoneFloorHit(room, epoch, mark.position)
}

/** Native floor tracking can start after the Place sheet closes. Retry only
 * the original two marks, and only until a deliberate edit, save or reset. */
export function placeSync(deps: {
  scene(): SceneCapability | undefined
  run(): string | null
  epoch(): number
  blocked(): boolean
  placed(): boolean
  store(position: Vec3, label: string): Promise<{ key: string } | { refused: string }>
  remove(key: string): Promise<boolean>
  adopt(scene: SceneCapability, key: string, mark: FloorMark): void
  notify(message: string): void
}) {
  let pending: Pending | undefined
  let busy = false
  let next = 0
  function cancel() { pending = undefined }
  function offer(pair: Pair, epoch: number) {
    cancel()
    const scene = deps.scene(), run = deps.run()
    if (!scene || !run || deps.placed() || epoch !== deps.epoch()) return
    pending = { scene, run, epoch, pair }
    next = 0
  }
  function current(p: Pending) {
    return pending === p && deps.run() === p.run && deps.scene() === p.scene &&
      deps.epoch() === p.epoch && !deps.placed()
  }
  async function check(now: number) {
    const p = pending
    if (!p || busy || now < next) return
    if (!current(p)) return cancel()
    if (deps.blocked()) return
    next = now + 500
    busy = true
    try {
      const mark = measuredPair(p.scene, p.pair, p.epoch)
      if (!mark) return
      const result = await deps.store(mark.position, mark.label)
      if (!current(p) || deps.blocked()) {
        if ('key' in result) await deps.remove(result.key)
        return
      }
      cancel()
      if ('refused' in result) return deps.notify(result.refused)
      rememberFloorMark(p.scene, mark)
      deps.adopt(p.scene, result.key, mark)
      deps.notify('Sync point set from your two floor marks')
    } catch {
      if (pending === p) {
        cancel()
        deps.notify('Set the sync point again before saving.')
      }
    } finally {
      busy = false
    }
  }
  return { cancel, offer, check }
}
