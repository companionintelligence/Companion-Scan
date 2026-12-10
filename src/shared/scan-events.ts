/**
 * Page events between the scanner's parts that must not import each other (the AR provider's headset panel and
 * the page in src/main.ts). Dispatched and heard on `window`.
 */
import type { Vec3 } from '../world/types.ts'
import type { ThingCategory } from './thing-categories.ts'

/**
 * A person placed a tag by hand from inside a headset session (the panel's "Add tag here", aimed with a
 * controller or hand ray at the scene). src/main.ts adds it to the store as a detection with origin 'user'.
 */
export const ADD_MANUAL_TAG_EVENT = 'scan:add-manual-tag'

export interface AddManualTagDetail {
  /** Where the ray hit, in the scan frame. */
  worldPos: Vec3
  /** A label from the panel's choices; the editor can rename it later. */
  label: string
  /** The Memory category of the tag menu group it was picked in (src/shared/thing-categories.ts TAG_MENU); null: none. */
  category?: ThingCategory | null
  /** The scene plane or mesh it was placed on, when there is one. */
  sceneObjectId?: string
}

export function dispatchAddManualTag(detail: AddManualTagDetail): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<AddManualTagDetail>(ADD_MANUAL_TAG_EVENT, { detail }))
}

export function onAddManualTag(listener: (detail: AddManualTagDetail) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: Event) => listener((event as CustomEvent<AddManualTagDetail>).detail)
  window.addEventListener(ADD_MANUAL_TAG_EVENT, handler)
  return () => window.removeEventListener(ADD_MANUAL_TAG_EVENT, handler)
}
