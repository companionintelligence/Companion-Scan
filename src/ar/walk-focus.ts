import { rotateVector } from './xr-camera-model.ts'
import { isUsablePose, unitQuat } from './scene-geometry.ts'
import type { Pose } from './provider.ts'
import type { WalkTag } from './walk-tags.ts'
import type { Vec3 } from '../world/types.ts'

type Pinch = { side: 'left'|'right'; point: Vec3 }

/** Sample only tracked fingertips. A controller select and an emulated pose
 * cannot locate an object in a hand. Joint coordinates never leave the walk. */
export function pinches(frame: XRFrame, space: XRReferenceSpace, inputs: Iterable<XRInputSource>): Pinch[] {
  const result: Pinch[] = []
  if (!frame.getJointPose) return result
  for (const input of inputs) {
    const side = input.handedness
    if (!input.hand || side === 'none') continue
    try {
      const a = input.hand.get('index-finger-tip')
      const b = input.hand.get('thumb-tip')
      if (!a || !b) continue
      const tip = frame.getJointPose(a, space)
      const thumb = frame.getJointPose(b, space)
      if (!tip || !thumb || tip.emulatedPosition || thumb.emulatedPosition) continue
      const p = tip.transform.position, q = thumb.transform.position
      const gap = Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)
      if (gap > .001 && gap <= .035) result.push({ side, point: {
        x:(p.x+q.x)/2, y:(p.y+q.y)/2, z:(p.z+q.z)/2,
      } })
    } catch { /* Hand tracking can end before an input source disappears. */ }
  }
  return result
}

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
  let candidate: { key:string; name:string; side:Pinch['side']; since:number; last:number; at:number } | undefined
  function current() {
    const next = scope()
    if (next !== frame) {
      frame = next
      candidate = undefined
      picked = undefined
      held = undefined
    }
    if (!frame) return []
    const tags = read()
    if (!tags.some(t => t.key === picked)) picked = undefined
    if (!tags.some(t => t.key === held?.key && t.name === held.name)) held = undefined
    if (candidate && (performance.now() - candidate.at > 500 ||
      !tags.some(t => t.key === candidate?.key && t.name === candidate.name && !t.unsure))) candidate = undefined
    return tags
  }
  function observeHands(hands: Pinch[], ms: number) {
    const hand = hands[0]
    if (!hand || hands.length !== 1 || !Number.isFinite(ms)) { candidate = undefined; return }
    const near = current().filter(t => {
      const p = t.point, q = hand.point
      return Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z) <= .12
    })
    const item = near[0]
    if (!item || near.length !== 1 || item.unsure || (item.box &&
      Math.max(item.box.size.x,item.box.size.y,item.box.size.z) > .45)) { candidate = undefined; return }
    if (!candidate || candidate.key !== item.key || candidate.side !== hand.side ||
      ms <= candidate.last || ms - candidate.last > 450) {
      candidate = { key:item.key, name:item.name, side:hand.side, since:ms, last:ms, at:performance.now() }
    } else {
      candidate.last = ms
      candidate.at = performance.now()
    }
  }
  function snapshot() {
    const tags = current()
    const matches = tags.filter(t => t.highlighted)
    const selected = tags.find(t => t.key === picked) ?? (matches.length === 1 ? matches[0] : undefined)
    const item = tags.find(t => t.key === held?.key)
    const hint = !item && !selected && candidate && candidate.last - candidate.since >= 400 ? candidate : undefined
    const view = tags.length ? pose() : null
    const centered = view && centeredTag(tags, view)
    const name = (t: WalkTag) => t.name.trim().toLowerCase()
    return {
      selectedKey: selected?.key, centeredKey: centered?.key, heldKey: item?.key, suggestedKey:hint?.key, suggestedName:hint?.name,
      spatial: {
        ...(selected && { selected: name(selected) }),
        ...(item && { held: name(item) }),
        ...(centered && { lookingAt: name(centered) }),
      },
    }
  }
  return {
    snapshot, observeHands,
    select(key?: string) { picked = current().find(t => t.key === key)?.key },
    hold(key: string) {
      const state = snapshot()
      if (state.heldKey || (state.selectedKey ?? state.suggestedKey) !== key) return
      const tag = current().find(t => t.key === key)
      if (tag) held = { key, name: tag.name }
    },
    release() { held = undefined; candidate = undefined },
    trackingLost() { picked = undefined; held = undefined; candidate = undefined },
  }
}
export type WalkFocus = ReturnType<typeof walkFocus>
