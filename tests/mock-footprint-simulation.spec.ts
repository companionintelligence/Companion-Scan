import { test, expect } from '@playwright/test'
import { ONBOARDING_KEY } from '../src/shared/storage-keys'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })

for (const [query, entry] of [['&firstrun=welcome', 'onboard'], ['&firstrun=1', 'first-room'], ['', 'start']] as const) {
  test(`Open a simulated room from ${entry} without carrying live parameters across`, async ({ page }) => {
    if (entry === 'start') await page.addInitScript(key => localStorage.setItem(key, '1'), ONBOARDING_KEY)
    await page.goto('/?mock=xr8' + query)
    const link = page.locator('#' + entry + '-simulation')
    await expect(link).toHaveAccessibleName('Try a simulated room')
    await link.click()
    await expect(page.locator('body')).toHaveAttribute('data-sim-ready', /.+/, { timeout: 30_000 })
    expect(new URL(page.url()).searchParams.has('mock')).toBe(false)
    await expect(page.locator('#sim-environment option')).toHaveCount(15)
    await expect(page.locator('#sim-export')).toBeEnabled()
    await expect(page.locator('#start-ar-btn, #camerafeed')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}
