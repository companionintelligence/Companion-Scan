import { listenForCanvasTaps } from '../ar/canvas-taps.ts'
import { floorHit, floorMark, forgetFloorMark, rememberFloorMark } from '../ar/floor-mark.ts'
import type { SceneCapability } from '../ar/provider.ts'
import { castSceneRay } from '../spatial/scene-raycast.ts'
import type { SceneGraphSummary, Vec3 } from '../world/types.ts'
import { canvasPoint } from './add-tag.ts'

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
  canvas: EventTarget & Pick<HTMLElement, 'getBoundingClientRect'>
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
  let stop: (() => void) | null = null
  let saved: { key: string; scene: SceneCapability } | null = null

  function disarm() {
    if (!stop) return
    stop()
    stop = null
    deps.hint(null)
  }

  function placed() {
    return !!saved && saved.scene === deps.scene() && deps.hasTag(saved.key)
  }

  function reset() {
    if (saved) forgetFloorMark(saved.scene)
    if (stop || placed()) deps.toast('Tracking changed. Set the sync point again.')
    saved = null
    disarm()
  }

  function arm() {
    disarm()
    const why = deps.blocked()
    if (why) return deps.toast(why)
    const scene = deps.scene()
    const run = deps.run()
    const epoch = deps.epoch()
    if (!scene || !run) return deps.toast('Scan the floor first, then try again.')
    let origin: Vec3 | null = null
    let busy = false
    const hint = (line: string) => deps.hint(line, origin ? '2 / 2 · Direction' : '1 / 2 · Sync point')
    const active = () => {
      // A cancelled sample must never land in a newly armed walk or mode.
      if (stop !== unlisten) return false
      if (deps.run() !== run || deps.scene() !== scene || deps.epoch() !== epoch || deps.blocked()) {
        disarm()
        deps.toast('The walk changed. Set the sync point again.')
        return false
      }
      return true
    }
    const tap = async (x: number, y: number) => {
      const uv = canvasPoint(x, y, deps.canvas.getBoundingClientRect())
      if (!uv || busy || !active()) return
      busy = true
      try {
        const point = await deps.sample(uv.x, uv.y)
        if (!active()) return
        const room = scene.snapshot()
        const next = point && phoneFloorHit(room, epoch, point)
        if (!next) return hint('Scan the floor slowly. Hold still and tap a clear floor spot.')
        if (!origin) {
          origin = next.position
          return hint('Tap a second floor spot about 2 m away. Use the same direction on both devices.')
        }
        // The first plane may have been refitted or subsumed between taps.
        const first = phoneFloorHit(room, epoch, origin)
        if (!first) {
          origin = null
          return hint('Floor changed. Tap the first floor spot again.')
        }
        const mark = floorMark(first, next)
        if (!mark) return hint('Tap farther away, at least 50 cm from the first spot.')
        const result = await deps.store(mark.position, mark.label)
        if (!active()) {
          if ('key' in result) await deps.remove(result.key)
          return
        }
        if ('refused' in result) return hint(result.refused)
        const previous = placed() ? saved?.key : null
        rememberFloorMark(scene, mark)
        saved = { scene, key: result.key }
        disarm()
        deps.toast('Sync point set')
        if (previous && previous !== result.key) await deps.remove(previous)
      } catch {
        if (active()) hint('Couldn’t set the sync point. Hold still and try again.')
      } finally {
        busy = false
      }
    }
    const unlisten = listenForCanvasTaps(deps.canvas, (x, y) => { void tap(x, y) })
    stop = unlisten
    hint('Tap a floor spot you can find on both devices, like a tile corner.')
  }

  return { arm, disarm, reset, placed }
}
