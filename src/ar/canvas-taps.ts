/**
 * A single tap on the AR canvas, read the one way the calibration card (./project-calibration.ts) and the re-anchor
 * banner (./reanchor-banner.ts) both read it (wave 14, ticket 0004; F-40, FN-037).
 *
 * One finger on a touchscreen fires `touchstart` and then `pointerdown` for the same tap, so `pointerdown` skips touch:
 * one tap is one call. A controller-driven runtime (WebXR's dom-overlay on a Quest) has no touchscreen and synthesizes
 * pointer events from a ray and a select, which is what `pointerdown` is kept for. A two-finger touch is a pinch or a
 * recenter elsewhere in this app, not a tap. Neither listener calls `preventDefault`: the tap is for whoever else
 * listens, and `touchstart` is passive.
 *
 * What a tap may do is each caller's to decide (a tap already in flight, tracking that is not good enough): this only says
 * where one landed.
 */

/**
 * The one finger a `touchstart` leaves on the element that listens, or null for none or for two. Only that element's own
 * fingers count (`targetTouches`): a thumb that rests on a card is not on the canvas and a WebView can go on listing a
 * touch that ended long ago. On a Fold7 (2026-12-15) one of those, on the bare page, made every tap read as two fingers.
 */
export function oneFinger(event: Event): { clientX: number; clientY: number } | null {
  const fingers = (event as TouchEvent).targetTouches
  return fingers?.length === 1 ? fingers[0] ?? null : null
}

/** Listens for single taps on `canvas` and calls `onTap` with the client coordinates of each. Returns the remover. */
export function listenForCanvasTaps(canvas: EventTarget, onTap: (clientX: number, clientY: number) => void): () => void {
  const onTouchStart = (event: Event): void => {
    const finger = oneFinger(event)
    if (finger) onTap(finger.clientX, finger.clientY)
  }
  const onPointerDown = (event: Event): void => {
    const pointer = event as PointerEvent
    if (pointer.pointerType === 'touch') return
    onTap(pointer.clientX, pointer.clientY)
  }
  canvas.addEventListener('touchstart', onTouchStart, { passive: true })
  canvas.addEventListener('pointerdown', onPointerDown)
  return () => {
    canvas.removeEventListener('touchstart', onTouchStart)
    canvas.removeEventListener('pointerdown', onPointerDown)
  }
}

/** Client coordinates as fractions of `element`'s box: 0,0 at its top left and 1,1 at its bottom right. */
export function fractionOfBox(element: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } }, clientX: number, clientY: number): { x: number; y: number } {
  const rect = element.getBoundingClientRect()
  return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height }
}
