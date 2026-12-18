import { floorHit, floorMark, forgetFloorMark, rememberFloorMark } from '../ar/floor-mark.ts'
import type { SceneCapability } from '../ar/provider.ts'
import { castSceneRay } from '../spatial/scene-raycast.ts'
import type { SceneGraphSummary, Vec3 } from '../world/types.ts'
import type { FloorMark } from '../ar/floor-mark.ts'

/** Native hit tests can also report furniture, feature points or depth. Require
 * agreement with the actual floor polygon in the same tracking frame. */
export function phoneFloorHit(room: SceneGraphSummary, epoch: number, point: Vec3) {
  if (room.source !== 'arkit' && room.source !== 'arcore') return null
  if (room.floorY === null || !(Math.abs(point.y - room.floorY) <= 0.08)) return null
  const planes = room.planes.filter((p) => p.semanticLabel === 'floor' && p.epoch === epoch)
  const hit = castSceneRay({ ...room, planes, meshes: [], volumes: [] }, { ...point, y: point.y + 0.2 }, { x: 0, y: -1, z: 0 })
  return floorHit(room, hit)
}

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

  function disarm() {
    if (!session) return
    session = null
    deps.hint(null)
  }

  function placed() {
    return !!saved && saved.scene === deps.scene() && deps.hasTag(saved.key)
  }

  function adopt(scene: SceneCapability, key: string, mark?: FloorMark) {
    saved = { scene, key, mark }
    lost = false
  }

  function reset() {
    if (saved) forgetFloorMark(saved.scene)
    if (session || placed()) {
      lost = true
      deps.toast('Tracking changed. Set the sync point again.')
    }
    saved = null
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
    deps.hint('Aim the ring at a tile corner. Press Place point.', '1 / 2 · Sync point')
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
        return hint('Point 1 set. Aim at a second floor spot about 2 m away.')
      }
      const first = phoneFloorHit(room, epoch, walk.first)
      if (!first) {
        walk.first = null
        return hint('Floor changed. Aim at the first spot again.')
      }
      const mark = floorMark(first, next)
      if (!mark) return hint('Aim farther away, at least 50 cm from the first point.')
      const result = await deps.store(mark.position, mark.label)
      if (!active()) {
        if ('key' in result) await deps.remove(result.key)
        return
      }
      if ('refused' in result) return hint(result.refused)
      const previous = placed() ? saved?.key : null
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

  return { arm, disarm, reset, placed, adopt, preview, place, needsCheck, get lost() { return lost } }
}
