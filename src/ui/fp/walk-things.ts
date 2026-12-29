/**
 * What the walk's Things sheet lists (the design's A13), and the names What is it? suggests. Pure, so the groups and
 * their order are tested without a browser.
 *
 * Three groups: the things found, Check these (finds the walk asks about, thingIsUnsure: the same ones whose camera name
 * has a question mark) and Spot not found (a thing left at the fallback depth, which the camera draws as a hollow ring).
 * A thing at the fallback depth is under Spot not found whether or not it is sure. Each group is newest found first, a
 * photo's finds and the things added by hand by one clock (newestFoundFirst).
 */
import type { WorldDetection } from '../../spatial/resolver.ts'
import { OTHER_LABEL, TAG_MENU_LABELS, tagMenuCategoryOf, type ThingCategory } from '../../shared/thing-categories.ts'
import { newestFoundFirst, thingIsUnsure } from '../detection-facts.ts'

export type WalkThingSource = Pick<WorldDetection, 'label' | 'confidence' | 'origin' | 'labelSource' | 'captureTimestamp' | 'foundAt'> & {
  description?: string
  placement?: string
  thumbnailDataUrl?: string
}

export interface WalkThingRow {
  key: string
  label: string
  description: string
  confidence: number
  photo: string | null
}

export interface WalkThingGroups {
  found: WalkThingRow[]
  check: WalkThingRow[]
  lost: WalkThingRow[]
  count: number
}

/** The walk's things in A13's groups. `only` keeps just the keys a count bubble stands for. */
export function walkThingGroups(
  entries: Iterable<readonly [string, WalkThingSource]>,
  low: number,
  only?: ReadonlySet<string>,
): WalkThingGroups {
  const groups: WalkThingGroups = { found: [], check: [], lost: [], count: 0 }
  const sorted = [...entries]
    .filter(([key]) => !only || only.has(key))
    .sort(([, a], [, b]) => newestFoundFirst(a, b))
  for (const [key, det] of sorted) {
    const row: WalkThingRow = {
      key,
      label: det.label,
      description: det.description?.trim() ?? '',
      confidence: det.confidence,
      photo: det.thumbnailDataUrl ?? null,
    }
    if (det.placement === 'fallback') groups.lost.push(row)
    else if (thingIsUnsure(det, low)) groups.check.push(row)
    else groups.found.push(row)
    groups.count += 1
  }
  return groups
}

/** How many suggestions What is it? shows under its field. */
export const MAX_SUGGESTIONS = 6

/**
 * What is it?'s suggestions: the tag menu's labels (TAG_MENU_LABELS, the labels the headset and the editor offer) that
 * start with what is typed, in the menu's order, at most MAX_SUGGESTIONS. The label is the menu's (lower case).
 */
export function nameSuggestions(typed: string): string[] {
  const start = typed.trim().toLowerCase()
  return TAG_MENU_LABELS.filter((label) => label !== OTHER_LABEL && label.startsWith(start)).slice(0, MAX_SUGGESTIONS)
}

/** The Memory category a name is filed under: a menu label's own, none for a typed name that is not one. */
export function nameCategory(label: string): ThingCategory | null {
  return tagMenuCategoryOf(label.trim().toLowerCase())
}
