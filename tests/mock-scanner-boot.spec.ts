// Vite serves the entry and main as separate modules. Keep recovery independent
// of main and of an API server. Do not auto-reload a partially started camera.
import { test, expect } from '@playwright/test'
import { withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block' })
test.beforeEach(withoutSavedPlaces)

const main = /\/src\/main\.ts(?:\?.*)?$/
test('@rescan-replay a lost scanner module offers manual recovery before camera access', async ({ page }) => {
  let blocked = false
  // A single dropped connection may be retried transparently. Keep the
  // module unavailable through any retries until the manual reload.
  await page.route(main, route => {
    blocked = true
    return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Offline' })
  })
  await page.goto('/?mock=xr8')
  const retry = page.getByRole('button', { name: /Reload scanner/ })
  await expect(retry).toBeVisible({ timeout: 22_000 })
  expect(blocked).toBe(true)
  await expect(page.locator('#start-ar-btn')).toBeDisabled()
  await page.screenshot({ path: test.info().outputPath('reload.png') })
  await page.unroute(main)
  await retry.click()
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await expect(retry).toBeHidden()
})

test('@rescan-replay slow boot removes recovery once Scan is ready, even for a stale click', async ({ page }) => {
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  await page.route(main, async route => {
    await waiting
    await route.continue()
  }, { times: 1 })
  await page.goto('/?mock=xr8', { waitUntil: 'domcontentloaded' })
  const retry = page.locator('#retry-scanner-start')
  try {
    await expect(retry).toBeVisible({ timeout: 22_000 })
    // Emulate a pending tap dispatched in the same turn as handler installation,
    // before mutation observers have run. A real reload loses the window marker.
    await retry.evaluate(button => {
      const start = document.querySelector<HTMLButtonElement>('#start-ar-btn')!
      start.disabled = false
      if (!(button instanceof HTMLButtonElement)) throw new Error("Missing reload button")
      button.click()
      start.disabled = true
      document.documentElement.dataset['sameBoot'] = 'yes'
    })
  } finally { release() }
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await expect(retry).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-same-boot', 'yes')
})
