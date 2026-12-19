import { floorMark, forgetFloorMark, rememberFloorMark, phoneFloorHit, MIN_SYNC_DISTANCE_M, type FloorMark } from '../ar/floor-mark.ts'
import type { SceneCapability } from '../ar/provider.ts'
import type { Vec3 } from '../world/types.ts'

export { phoneFloorHit }

interface PhoneSyncDeps {
  onArm?(): void
  scene(): SceneCapability | undefined
  run(): string | null
  epoch(): number
  blocked(): string | null
  sample(x: number, y: number): Promise<Vec3 | null>
  store(position: Vec3, label: string): Promise<{ key: string } | { refused: string }>
  hasTag(key: string): boolean
  remove(key: string): Promise<boolean>
  hint(text: string | null, title?: string): void
  toast(text: string): void
}

export function mountPhoneSync(deps: PhoneSyncDeps) {
  let session: { first: Vec3 | null; busy: boolean; scene: SceneCapability; epoch: number; run: string } | null = null
  let saved: { key: string; scene: SceneCapability; mark?: FloorMark } | null = null
  let lost = false
  let resumeReview: (() => void) | undefined

  function disarm() {
    if (!session) return
    session = null
    deps.hint(null)
    const resume = resumeReview
    resumeReview = undefined
    resume?.()
  }

  function currentTag() {
    return saved && saved.scene === deps.scene() && deps.hasTag(saved.key) ? saved.key : null
  }

  function placed() {
    return !lost && currentTag() !== null
  }

  function adopt(scene: SceneCapability, key: string, mark?: FloorMark) {
    saved = { scene, key, mark }
    lost = false
  }

  function clear() {
    resumeReview = undefined
    if (saved) forgetFloorMark(saved.scene)
    saved = null
    lost = false
    disarm()
  }

  function reset() {
    // Startup relocalization can end while the user is aiming for the first
    // time. No measurement exists yet, so stay in the guide instead of
    // bouncing back to Finish. Never carry over a tap or a stored mark.
    if (session && !saved && !session.first && !session.busy &&
        session.scene === deps.scene() && session.run === deps.run()) {
      session.epoch = deps.epoch()
      deps.hint('Find the floor edge again. Aim at your first spot.', '1 / 2 · Sync point')
      return
    }
    if (saved) forgetFloorMark(saved.scene)
    if (session || saved && !lost) {
      lost = true
      deps.toast('Tracking changed. Set the sync point again.')
    }
    // Keep only the editable tag's identity across a reset. A canceled
    // replacement leaves it alone, a confirmed one retires it.
    if (saved && currentTag() !== null) delete saved.mark
    else saved = null
    disarm()
  }

  function arm() {
    disarm()
    const why = deps.blocked()
    if (why) return deps.toast(why)
    const scene = deps.scene()
    const run = deps.run()
    if (!scene || !run) return deps.toast('Scan the floor first, then try again.')
    deps.onArm?.()
    session = { scene, run, epoch: deps.epoch(), first: null, busy: false }
    promptFirst()
  }

  function promptFirst() {
    deps.hint('Aim at a floor spot you can find again. Tap the ring or Place 1.', '1 / 2 · Sync point')
  }

  /** Stay in the current walk (including a return from Finish). A saved
   * pair remains untouched until both replacement measurements succeed. */
  function retake() {
    if (!session?.first || session.busy) return
    session.first = null
    promptFirst()
  }

  // Returning from Finish is a review, never a save. Cancellation, a reset
  // while aiming and a refused start return to the same draft too.
  function fromFinish(resume: () => void) {
    arm()
    if (session) resumeReview = resume
    else resume()
  }

  async function place() {
    const walk = session
    if (!walk || walk.busy) return
    const { scene, epoch, run } = walk
    const active = () => {
      if (session !== walk) return false
      if (deps.run() !== run || deps.scene() !== scene || deps.epoch() !== epoch || deps.blocked()) {
        disarm()
        deps.toast('The walk changed. Set the sync point again.')
        return false
      }
      return true
    }
    if (!active()) return
    const hint = (line: string) => deps.hint(line, walk.first ? '2 / 2 · Direction' : '1 / 2 · Sync point')
    walk.busy = true
    try {
      const point = await deps.sample(0.5, 0.5)
      if (!active()) return
      const room = scene.snapshot()
      const next = point && phoneFloorHit(room, epoch, point)
      if (!next) return hint('Hold still over clear floor and press again.')
      if (!walk.first) {
        walk.first = next.position
        return hint(`Point 1 set. Aim at least ${MIN_SYNC_DISTANCE_M * 100} cm away, ideally 2 m. Use the same order on both devices.`)
      }
      const first = phoneFloorHit(room, epoch, walk.first)
      if (!first) {
        walk.first = null
        return hint('Floor changed. Aim at the first spot again.')
      }
      const mark = floorMark(first, next)
      if (!mark) return hint(`Aim at least ${MIN_SYNC_DISTANCE_M * 100} cm from point 1.`)
      const result = await deps.store(mark.position, mark.label)
      if (!active()) {
        if ('key' in result) await deps.remove(result.key)
        return
      }
      if ('refused' in result) return hint(result.refused)
      const previous = currentTag()
      rememberFloorMark(scene, mark)
      adopt(scene, result.key, mark)
      disarm()
      deps.toast('Sync point set')
      if (previous && previous !== result.key) await deps.remove(previous)
    } catch {
      if (active()) hint('Couldn’t set the sync point. Hold still and try again.')
    } finally {
      walk.busy = false
    }
  }

  function needsCheck() {
    const mark = saved?.mark
    return !!mark && (mark.epoch !== deps.epoch() || !phoneFloorHit(saved!.scene.snapshot(), mark.epoch, mark.position))
  }

  function preview() {
    if (session) return { first: session.first, second: null, aiming: true, waiting: session.busy }
    const mark = saved?.mark
    if (!mark || !placed()) return null
    const { position, forward } = mark
    const second = { x: position.x + forward.x * 0.65, y: position.y, z: position.z + forward.z * 0.65 }
    return { first: position, second, aiming: false, waiting: false }
  }

  return {
    arm, fromFinish, disarm, reset, clear, placed, adopt, preview, place, retake, needsCheck,
    get key() { return lost ? null : currentTag() },
    get lost() { return lost || (!!saved && currentTag() === null) },
  }
}
