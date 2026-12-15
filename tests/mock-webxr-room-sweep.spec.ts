import { expect, test } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys.ts'

test('the emulated Quest camera steers the room sweep guidance', async ({ page }, info) => {
  test.setTimeout(90_000)
  // IWER installs asynchronously and renders over the phone controls. Check the actual in-session panel as well.
  await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto('/?ar=webxr&mock=webxr&mockscene=room')
  await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.locator('#start-ar-btn').click()
  const hint = page.locator('#camera-hud .fp-coach-line')
  const panelHint = () => page.evaluate(() =>
    (window as Window & { __xrSessionPanel?: { state?: { sweepHint?: string } } }).__xrSessionPanel?.state?.sweepHint)
  const tilt = (degrees: number) => page.evaluate(deg => {
    const angle = deg * Math.PI / 360
    const device = (window as Window & { __iwerDevice?: import('iwer').XRDevice }).__iwerDevice
    if (!device) throw new Error('IWER device is missing')
    device.quaternion.set(Math.sin(angle), 0, 0, Math.cos(angle))
  }, degrees)
  for (const [degrees, instruction] of [[0, 'Tilt down'], [-46, 'Tilt up'], [46, 'corner']] as const) {
    await tilt(degrees)
    await expect(hint).toContainText(instruction, { timeout: 18_000 })
    await expect(hint).toBeVisible()
    await expect.poll(panelHint).toContain(instruction)
    await info.attach(instruction, { body: await page.screenshot(), contentType: 'image/png' })
  }
})
