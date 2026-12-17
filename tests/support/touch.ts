/**
 * Fingers on the page, sent as the browser's own touch input (CDP `Input.dispatchTouchEvent`), so touch-action, the
 * page's scroll and its pinch-zoom act on them as they do on a phone. Chromium only, as the mock projects are.
 */
import type { CDPSession, Page } from '@playwright/test'

export interface Finger { x: number, y: number }

const at = (fingers: readonly Finger[]) => fingers.map((finger, id) => ({ x: Math.round(finger.x), y: Math.round(finger.y), id }))

async function send(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', fingers: readonly Finger[]): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at(fingers) })
}

/**
 * Puts `from` down together, moves each finger to its place in `to` in steps and lifts them. With `rest` they lie still
 * for that many milliseconds first, so what they scrolled stops where it is and doesn't glide on.
 */
export async function moveFingers(page: Page, from: readonly Finger[], to: readonly Finger[], { steps = 8, rest = 0 } = {}): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await send(cdp, 'touchStart', from)
  for (let step = 1; step <= steps; step++) {
    await send(cdp, 'touchMove', from.map((finger, id) => ({
      x: finger.x + ((to[id]!.x - finger.x) * step) / steps,
      y: finger.y + ((to[id]!.y - finger.y) * step) / steps,
    })))
    await page.waitForTimeout(16)
  }
  if (rest) {
    await page.waitForTimeout(rest)
    await send(cdp, 'touchMove', to)
  }
  await send(cdp, 'touchEnd', [])
  await cdp.detach()
}

/** Two fingers side by side about `middle`, from `apart` px between them to `to`. */
export function pinch(page: Page, middle: Finger, apart: number, to: number): Promise<void> {
  const pair = (gap: number): Finger[] => [{ x: middle.x - gap / 2, y: middle.y }, { x: middle.x + gap / 2, y: middle.y }]
  return moveFingers(page, pair(apart), pair(to))
}

/** Two quick taps of one finger on a spot. */
export async function doubleTap(page: Page, spot: Finger): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  for (let tap = 0; tap < 2; tap++) {
    await send(cdp, 'touchStart', [spot])
    await send(cdp, 'touchEnd', [])
    await page.waitForTimeout(60)
  }
  await cdp.detach()
}

/** How far the browser has zoomed the page itself: 1 when it hasn't. */
export const pageZoom = (page: Page): Promise<number> => page.evaluate(() => window.visualViewport?.scale ?? 1)
