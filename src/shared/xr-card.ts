/**
 * The mark (`data-xr-card` on the page's root) while the scanner's card hangs in a headset's session
 * (src/ar/xr-session-panel.ts). A question the page asks then is read on that card, so it is worded for a headset.
 */
export const XR_CARD_KEY = 'xrCard'

export function xrCardShown(doc: Document): boolean {
  return doc.documentElement?.dataset?.[XR_CARD_KEY] === 'true'
}
