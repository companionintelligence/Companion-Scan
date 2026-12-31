import { test, expect } from '@playwright/test'

test('depth is a single-session choice, never enabled by the survey address', async ({ page }) => {
  test.setTimeout(65000)
  const sessions: string[] = []
  page.on('console', (m) => {
    if (m.text().startsWith('[webxr] session:')) sessions.push(m.text())
  })
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr&xrdepth=on')
  const choice = page.locator('#xr-depth-btn')
  await expect(choice).toBeVisible({ timeout: 30000 })
  await expect(choice).toHaveAttribute('aria-checked', 'false')
  await choice.click()
  await expect(choice).toHaveAttribute('aria-checked', 'true')
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr')
  await expect(choice).toBeVisible({ timeout: 30000 })
  await expect(choice).toHaveAttribute('aria-checked', 'false')
  await choice.click()
  // iwer supplies poses. Inject a flat 2 m wall in each tracked view,
  // without turning on the session survey or a real camera.
  await page.evaluate(() => {
    const seen = document.documentElement.dataset
    Object.defineProperty(XRFrame.prototype, 'getDepthInformation', {
      configurable: true,
      value: () => {
        seen.depthRead = 'yes'
        return {
          width: 192,
          height: 144,
          rawValueToMeters: 0.001,
          normDepthBufferFromNormView: { matrix: new DOMMatrix().toFloat32Array() },
          getDepthInMeters: () => 2,
        }
      },
    })
    new MutationObserver(() => {
      if (document.body.textContent?.includes('WebXR depth active')) seen.depthActive = 'yes'
    }).observe(document.body, { subtree: true, characterData: true, childList: true })
  })
  await page.locator('#start-ar-btn').click()
  await expect.poll(() => sessions.at(-1), { timeout: 20000 }).toContain('depth-sensing')
  await expect.poll(() => sessions.at(-1)).toContain('depth cpu-optimized/')
  await expect(page.locator('html')).toHaveAttribute('data-depth-read', 'yes', { timeout: 12000 })
  await expect(page.locator('html')).toHaveAttribute('data-depth-active', 'yes', { timeout: 12000 })
})
