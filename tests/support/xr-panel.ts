import { expect, type Page } from '@playwright/test'

type Vec3 = { x: number; y: number; z: number }
interface PanelHook {
  placed: boolean
  state: { mode: string; streaming: boolean; walk?: import('../../src/ar/xr-panel-layout').PanelWalk }
  buttons: Array<{ action: string; label: string; world: Vec3 | null }>
  pressed: string[]
}

/** The quaternion that turns -Z, the way a controller points, towards `d`. */
export function aimAt(d: Vec3): { x: number; y: number; z: number; w: number } {
  const len = Math.hypot(d.x, d.y, d.z)
  const b = { x: d.x / len, y: d.y / len, z: d.z / len }
  // From a = (0, 0, -1): the axis is a × b and the angle's half-turn form w = 1 + a·b.
  const q = { x: b.y, y: -b.x, z: 0, w: 1 - b.z }
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
}

export async function panel(page: Page): Promise<PanelHook | null> {
  return page.evaluate(() => (window as never as { __xrSessionPanel?: PanelHook }).__xrSessionPanel ?? null)
}

/** Points the given input from `origin` at the panel button for `action`, then presses and releases it. */
export async function pressButton(page: Page, action: string, input: 'controller' | 'hand'): Promise<void> {
  const hook = await panel(page)
  const target = hook?.buttons.find((b) => b.action === action)?.world
  expect(target, `the panel has a ${action} button with a place in the room`).toBeTruthy()
  const origin = { x: 0.15, y: 1.3, z: 0 }
  const q = aimAt({ x: target!.x - origin.x, y: target!.y - origin.y, z: target!.z - origin.z })
  await page.evaluate(async ({ origin, q, input }) => {
    const device = (window as never as { __iwerDevice: any }).__iwerDevice
    device.primaryInputMode = input
    const source = input === 'hand' ? device.hands.right : device.controllers.right
    source.position.set(origin.x, origin.y, origin.z)
    source.quaternion.set(q.x, q.y, q.z, q.w)
    // Give IWER a frame to track the new ray before dispatching select.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (input === 'hand') source.updatePinchValue(1)
    else source.updateButtonValue('trigger', 1)
  }, { origin, q, input })
  // The press is applied at the next frame start, which fires `select`; then let it go.
  await page.waitForTimeout(300)
  await page.evaluate((input) => {
    const device = (window as never as { __iwerDevice: any }).__iwerDevice
    if (input === 'hand') device.hands.right.updatePinchValue(0)
    else device.controllers.right.updateButtonValue('trigger', 0)
  }, input)
  await page.waitForTimeout(300)
}
