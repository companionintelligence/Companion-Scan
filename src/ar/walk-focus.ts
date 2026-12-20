import { rotateVector } from './xr-camera-model.ts'
import { isUsablePose, unitQuat } from './scene-geometry.ts'
import type { Pose } from './provider.ts'
import type { WalkTag } from './walk-tags.ts'

/** A nearby tag close to the optical axis, not eye tracking or proof of visibility.
 * Refuse ambiguous bearings, tentative labels and photo-only placements. */
export function centeredTag(tags: WalkTag[], pose: Pose): WalkTag | undefined {
  if (!isUsablePose(pose)) return
  const f = rotateVector(unitQuat(pose.rotation), { x: 0, y: 0, z: -1 })
  let center: WalkTag | undefined
  for (const tag of tags) {
    const dx = tag.point.x - pose.position.x
    const dy = tag.point.y - pose.position.y
    const dz = tag.point.z - pose.position.z
    const d = Math.hypot(dx, dy, dz)
    if (!(d >= .15 && d <= 10 && (dx * f.x + dy * f.y + dz * f.z) / d >= Math.cos(Math.PI / 36))) continue
    if (center || tag.unsure) return
    center = tag
  }
  return center
}

/** Selection is a ray hit or a single active Find. Only an explicit confirmation
 * can establish a held item. Keep IDs here and resolve against the live walk. */
export function walkFocus(scope: () => string | undefined, read: () => WalkTag[], pose: () => Pose | null) {
  let frame: string | undefined
  let picked: string | undefined
  let held: { key: string; name: string } | undefined
  function current() {
    const next = scope()
    if (next !== frame) {
      frame = next
      picked = undefined
      held = undefined
    }
    if (!frame) return []
    const tags = read()
    if (!tags.some(t => t.key === picked)) picked = undefined
    if (!tags.some(t => t.key === held?.key && t.name === held.name)) held = undefined
    return tags
  }
  function snapshot() {
    const tags = current()
    const matches = tags.filter(t => t.highlighted)
    const selected = tags.find(t => t.key === picked) ?? (matches.length === 1 ? matches[0] : undefined)
    const item = tags.find(t => t.key === held?.key)
    const view = tags.length ? pose() : null
    const centered = view && centeredTag(tags, view)
    const name = (t: WalkTag) => t.name.trim().toLowerCase()
    return {
      selectedKey: selected?.key, heldKey: item?.key,
      spatial: {
        ...(selected && { selected: name(selected) }),
        ...(item && { held: name(item) }),
        ...(centered && { lookingAt: name(centered) }),
      },
    }
  }
  return {
    snapshot,
    select(key?: string) { picked = current().find(t => t.key === key)?.key },
    hold(key: string) {
      const state = snapshot()
      if (state.heldKey || state.selectedKey !== key) return
      const tag = current().find(t => t.key === key)
      if (tag) held = { key, name: tag.name }
    },
    release() { held = undefined },
    trackingLost() { picked = undefined; held = undefined },
  }
}
export type WalkFocus = ReturnType<typeof walkFocus>
