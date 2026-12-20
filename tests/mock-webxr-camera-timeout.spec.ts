import { expect, test } from '@playwright/test'
import { KEYFRAME_CONSENT_COPY_VERSION } from '../src/capture/keyframe-consent'
import { KEYFRAME_CONSENT_KEY } from '../src/shared/storage-keys'
import { finishSheet } from './support/finish'
import { capturePanel, panel, pressButton, watchPanelCanvas } from './support/xr-panel'

test.use({ serviceWorkers: 'block' })

test('Quest IWER keeps Finish available without opening a photo session when camera permission hangs', async ({ page }) => {
  test.setTimeout(90_000)
  const writes: string[] = []
  await page.route(/\/(?:sessions(?:\/[^?]*)?|upload-scan)(?:\?.*)?$/, route => {
    const request = route.request()
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname)
    return route.abort()
  })
  await watchPanelCanvas(page)
  await page.addInitScript(({ key, copyVersion }) => {
    // A previous walk permitted 3D uploads. This separate browser request
    // for pixels stays unanswered for the entire session, including exit.
    localStorage.setItem(key, JSON.stringify({
      state: 'granted', at: new Date().toISOString(), server: location.origin, copyVersion,
    }))
    const requests = Object.assign(window, { __cameraPrompts: 0 })
    navigator.mediaDevices.getUserMedia = () => {
      requests.__cameraPrompts++
      return new Promise<MediaStream>(() => {})
    }
  }, { key: KEYFRAME_CONSENT_KEY, copyVersion: KEYFRAME_CONSENT_COPY_VERSION })
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room&onboarding=0')
  await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
  await page.locator('#start-ar-btn').click()
  await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.camera), { timeout: 35_000 }).toBe('timeout')
  await expect.poll(async () => (await panel(page))?.placed).toBe(true)
  await expect.poll(async () => (await panel(page))?.state.walk?.things).toBeGreaterThanOrEqual(2)
  // A missing consent record or a grant scoped to another origin would
  // make the assertion about automatic uploads pass for the wrong reason.
  expect(await page.evaluate(async () => {
    const path = '/src/capture/keyframe-consent.ts'
    const { KeyframeConsent } = await import(/* @vite-ignore */ path) as typeof import('../src/capture/keyframe-consent')
    return new KeyframeConsent().granted
  })).toBe(true)
  expect((await panel(page))?.state.streaming).toBe(false)
  await expect(page.locator('#stream-btn')).toBeDisabled()
  await expect(page.locator('#capture-btn')).toBeDisabled()
  await expect.poll(async () => (await panel(page))?.state.walk?.coach).toContain('Finish')
  await capturePanel(page, 'quest-camera-timeout')
  await pressButton(page, 'more', 'controller')
  await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('more')
  const actions = (await panel(page))!.buttons.map(b => b.action)
  expect(actions).not.toContain('capture')
  expect(actions).not.toContain('toggle-scan')
  await pressButton(page, 'finish-scan', 'hand')
  await expect(finishSheet(page)).toBeVisible()
  await expect(finishSheet(page)).toContainText('Save what you have before restarting')
  await expect.poll(() => panel(page)).toBeNull()
  await expect(finishSheet(page).getByRole('button', { name: 'Save room' })).toBeEnabled()
  expect(await page.evaluate(() => (window as Window & { __cameraPrompts?: number }).__cameraPrompts)).toBe(1)
  expect(writes).toEqual([])
})
