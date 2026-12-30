/**
 * Tags placed by hand. A person points at an object and names it: on the phone with the Add tag control (a tap on the
 * camera view, read through the hit test and the tap sampler, src/ui/add-tag.ts), or in a headset with the panel's "Add
 * tag here" (ADD_MANUAL_TAG_EVENT, src/shared/scan-events.ts). Either way src/main.ts stores it with
 * DetectionStore.addDetection, as a detection with:
 *  - origin 'user', labelSource 'user', placement 'manual', confidence 1 (a person said so; no model judged it);
 *  - worldPos where the tap or the ray hit, in the scan frame, and worldRot the camera's heading (yaw only), so its
 *    placeholder box in the GLB faces the way the person looked;
 *  - bbox the tapped point as a box of no size ([x, y, x, y], image fractions), or the centre of the view for a headset
 *    ray; the export then draws its smallest placeholder box;
 *  - the category it was filed under in the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket
 *    0004) as its `category` fact, in Memory's spelling and a person's (source 'user'): the one the sheet or the panel
 *    names, else the group the menu files its label under. No category for a label the menu files under none or does
 *    not have, unless one is named;
 *  - no description and no other facts until a person (or a later sighting, mergeDetections) gives them.
 *
 * Keyed `user:<uuid>`, so two tags with one label in one spot stay two. Later captures of the same object merge into
 * it (mergeDetections matches its label within DEDUP_RADIUS_M) and add facts where it has none; nothing replaces
 * what the person set or moves it.
 *
 * Pure apart from crypto.randomUUID for ids: no DOM, so tests/unit/node runs it.
 */
import type { Quat, Vec3 } from '../world/types.ts'
import { observationFromDetection } from '../spatial/resolver.ts'
import { isThingCategory, tagMenuCategoryOf, type ThingCategory } from '../shared/thing-categories.ts'
import type { WorldDetection } from '../spatial/resolver.ts'
import { cleanLabel, MAX_LABEL_CHARS } from '../shared/tag-limits.ts'

export const MANUAL_TAG_KEY_PREFIX = 'user:'

/**
 * A tag's label is a short name: the same 80 characters a fact's short text is held to. The one limit every client and
 * the server keep (src/shared/tag-limits.ts, TAM-11).
 */
export const MAX_TAG_LABEL_CHARS = MAX_LABEL_CHARS

/** The tag's label as stored: trimmed, single spaces, at most MAX_TAG_LABEL_CHARS. Null for one with no text. */
export function cleanTagLabel(raw: unknown): string | null {
  return cleanLabel(raw)
}

/** A fresh key for a tag placed by hand. */
export function manualTagKey(id: string = crypto.randomUUID()): string {
  return MANUAL_TAG_KEY_PREFIX + id
}

/**
 * The rotation about +Y alone that turns -Z towards where `rotation` looks: a camera's heading, with its pitch and roll
 * left out. Identity for a rotation that is missing, not finite, or looking straight up or down.
 */
export function headingOf(rotation: Quat | null | undefined): Quat {
  const identity = { x: 0, y: 0, z: 0, w: 1 }
  if (!rotation || ![rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite)) return identity
  const { x, y, z, w } = rotation
  // The camera's forward, -Z, rotated by the quaternion.
  const fx = -(2 * (x * z + w * y))
  const fz = -(1 - 2 * (x * x + y * y))
  if (Math.hypot(fx, fz) < 1e-6) return identity
  const yaw = Math.atan2(-fx, -fz)
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
}

export interface ManualTagInput {
  /** Where the tap or ray hit, scan frame, metres. */
  worldPos: Vec3
  label: string
  /** When it was placed, in milliseconds on the wall clock (Date.now()). */
  now: number
  sessionId: string
  /** The camera's rotation when the tag was placed: its heading becomes the tag's worldRot. */
  heading?: Quat | null
  /** Where on the view it was tapped, as image fractions (top-left origin), for a phone tap. */
  imagePoint?: { x: number; y: number }
  /** The scene plane or mesh the headset's ray hit, when it says. */
  sceneObjectId?: string
  /**
   * The Memory category the person filed it under from the tag menu. Absent: the group the menu files the label under
   * (tagMenuCategoryOf). Null: none, whatever the label.
   */
  category?: ThingCategory | null
}

/** The category a tag placed by hand is stored with: the one named (when it is Memory's), else its label's menu group. */
export function manualTagCategory(label: string, category?: ThingCategory | null): ThingCategory | null {
  if (category === null) return null
  if (category !== undefined) return isThingCategory(category) ? category : null
  return tagMenuCategoryOf(label)
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/** The detection a tag placed by hand is, or null for one with no usable label or position. */
export function manualTagDetection(input: ManualTagInput): WorldDetection | null {
  const label = cleanTagLabel(input.label)
  const p = input.worldPos
  if (!label || !p || ![p.x, p.y, p.z].every(Number.isFinite)) return null
  const worldPos = { x: p.x, y: p.y, z: p.z }
  const worldRot = headingOf(input.heading)
  const point = input.imagePoint && Number.isFinite(input.imagePoint.x) && Number.isFinite(input.imagePoint.y)
    ? { x: clamp01(input.imagePoint.x), y: clamp01(input.imagePoint.y) }
    : { x: 0.5, y: 0.5 }
  const raw = {
    label,
    confidence: 1,
    description: '',
    bbox: [point.x, point.y, point.x, point.y] as [number, number, number, number],
  }
  const category = manualTagCategory(label, input.category)
  return {
    ...raw,
    ...(category ? { facts: { category }, factSources: { category: 'user' as const } } : {}),
    detectionId: `det-user-${input.now}-${crypto.randomUUID().slice(0, 8)}`,
    observations: [observationFromDetection(raw, worldPos, worldRot, input.now, input.sessionId)],
    lastSeenAt: input.now,
    worldPos,
    worldRot,
    captureTimestamp: input.now,
    foundAt: input.now,
    origin: 'user',
    labelSource: 'user',
    placement: 'manual',
    ...(input.sceneObjectId ? { sceneObjectId: input.sceneObjectId } : {}),
  }
}
