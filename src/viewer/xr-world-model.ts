/**
 * Pure model for the headset world editor (xr-world.html).
 *
 * No DOM and no three.js. The page (src/viewer/xr-world.ts) owns the scene and the
 * controllers; this file owns the decisions it makes with them: which label a
 * thumbstick flick lands on, how one stick push counts, where a gripped marker goes,
 * and which world a page opens. Kept apart so those rules run under node --test.
 *
 * The labels are the one tag menu's (TAG_MENU, src/shared/thing-categories.ts, wave 27
 * ticket 0004): Memory's categories as groups, each with the labels filed under it.
 * A headset steps the groups with the thumbstick and opens one with the trigger, then
 * steps that group's labels (tagGroupIndexOf, stepTagGroup, cycleLabel with a group's
 * labels). The session panel (src/ar/xr-session-panel.ts) reads the same rules.
 * LABEL_CHOICES, the short list the menu is built from, lives in that module now and is
 * re-exported here for the importers that read it from this one.
 *
 * Run: npm run test:xr-world-model
 */
import type { Vec3 } from '../world/types.ts'
import { LABEL_CHOICES, OTHER_LABEL, TAG_MENU } from '../shared/thing-categories.ts'

export { LABEL_CHOICES } from '../shared/thing-categories.ts'

function modulo(n: number, m: number): number {
  return ((n % m) + m) % m
}

/**
 * The label `step` places along `labels` (LABEL_CHOICES unless given: a TAG_MENU group's labels) from `current`,
 * wrapping at both ends. A label outside the list counts as sitting just before the first choice (a forward step lands
 * on the first) or just after the last (a backward step lands on the last).
 */
export function cycleLabel(current: string, step: number, labels: readonly string[] = LABEL_CHOICES): string {
  const count = labels.length
  const found = labels.indexOf(current)
  const from = found >= 0 ? found : step < 0 ? count : -1
  return labels[modulo(from + Math.trunc(step), count)]!
}

/**
 * The TAG_MENU group a label is filed under, as an index into the menu: where a headset's menu opens for a thing that
 * already has that label. `other`, and a label the menu does not have, open on the first group.
 */
export function tagGroupIndexOf(label: string | null | undefined): number {
  if (typeof label !== 'string' || label === OTHER_LABEL) return 0
  const found = TAG_MENU.findIndex((group) => group.labels.includes(label))
  return found >= 0 ? found : 0
}

/** The TAG_MENU group `step` places from group `group`, wrapping at both ends. */
export function stepTagGroup(group: number, step: number): number {
  return modulo(Math.trunc(group) + Math.trunc(step), TAG_MENU.length)
}

/** `position` moved by `delta`, as a new object. Neither argument is changed. */
export function moveThing(position: Vec3, delta: Vec3): Vec3 {
  return { x: position.x + delta.x, y: position.y + delta.y, z: position.z + delta.z }
}

/** Past this, a stick is pushed. Between the two thresholds the last state holds. */
export const STICK_PUSH = 0.6
/** Below this, the stick has come back to rest and may push again. */
export const STICK_RELEASE = 0.3

export type StickLatch = 'neutral' | 'up' | 'down'

export interface StickStep {
  /** -1 or 1 for one label step, 0 for none. */
  step: -1 | 0 | 1
  latch: StickLatch
}

/**
 * One thumbstick reading to at most one label step. `y` is gamepad axes[3]: negative
 * is the stick pushed up (forward), positive is pushed down. A push fires once, and
 * must come back below STICK_RELEASE before it can fire again, so holding the stick
 * does not run through the whole list.
 */
export function thumbstickStep(y: number, latch: StickLatch): StickStep {
  if (y <= -STICK_PUSH) return latch === 'up' ? { step: 0, latch } : { step: 1, latch: 'up' }
  if (y >= STICK_PUSH) return latch === 'down' ? { step: 0, latch } : { step: -1, latch: 'down' }
  if (Math.abs(y) < STICK_RELEASE) return { step: 0, latch: 'neutral' }
  return { step: 0, latch }
}

/**
 * The world a page opens. One rule for both editors, kept in ./world-rules.ts and re-exported here for the
 * importers that already read it from this module.
 */
export { worldSlugFrom } from './world-rules.ts'
