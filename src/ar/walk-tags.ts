import type { StoredDetection } from '../scene/store.ts'
import type { ObjectBox, Vec3 } from '../world/types.ts'
import { isFiniteVec3, scale, uprightBoxAround } from './scene-geometry.ts'

/** Only the live scan owns these coordinates. No persisted data or photo references. */
export interface WalkTag {
  key: string
  /** The bucket key alone may be reused after removal. Never send either to Ask. */
  identity?: string
  name: string
  point: Vec3
  pinned: boolean
  highlighted?: boolean
  unsure: boolean
  box?: ObjectBox
  sceneId?: string
}

export type TagSource = () => WalkTag[]
const sources = new WeakMap<Document, TagSource>()
export function connectWalkTags(doc: Document, read: TagSource): void {
  sources.set(doc, read)
}
export function readWalkTags(doc: Document): WalkTag[] {
  return sources.get(doc)?.() ?? []
}

export function pinnedTag(d: Pick<StoredDetection, 'origin' | 'labelSource'>): boolean {
  return d.origin === 'user' || d.labelSource === 'user'
}

/** Render the enclosure of all eight corners in gravity-aligned axes. Preserve
 * the saved measurement. Only correct small floor penetrations, never drop a
 * shelf or a wall-mounted item onto the floor. */
export function uprightTagBox(box: ObjectBox | undefined, floorY?: number | null): ObjectBox | undefined {
  if (
    !box ||
    !isFiniteVec3(box.size) ||
    Math.min(box.size.x, box.size.y, box.size.z) <= 0 ||
    Math.max(box.size.x, box.size.y, box.size.z) > 20
  )
    return
  const pose = { position: box.center, rotation: box.rotation }
  const b = uprightBoxAround(pose, scale(box.size, -0.5), scale(box.size, 0.5))
  if (!b) return
  if (typeof floorY === 'number' && Number.isFinite(floorY)) {
    const gap = b.center.y - b.size.y / 2 - floorY
    if (gap < 0 && gap >= -0.12) b.center.y -= gap
  }
  return { ...b, basis: box.basis }
}

export function walkTag(key: string, d: StoredDetection, unsure: boolean): WalkTag | null {
  if (!isFiniteVec3(d.worldPos) || d.placement === 'fallback') return null
  return {
    key,
    identity: d.detectionId,
    name: d.label.slice(0, 60),
    point: { ...d.worldPos },
    pinned: pinnedTag(d),
    unsure,
    ...(d.obb ? { box: d.obb } : {}),
    ...(d.sceneObjectId ? { sceneId: d.sceneObjectId } : {}),
  }
}
