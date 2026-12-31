/**
 * Regression tests for the first-run and scanner fixes from the UI review
 * (docs/audits/2026-11-02-companion-scan-review.md). Each one failed before its
 * fix: a blank new-place save said nothing under its own button, Back did not
 * exist, the side panel's top corner sat under the help button, the gimbal link
 * was visible to every visitor, and the first-run copy named a button that the
 * phone never shows.
 *
 * The Place picker and the start screen's editor card went with the start
 * screen (docs/factory/29-footprint-redesign/0004). Their two checks hold for
 * what replaced them: Back leaves Your places (the place switcher) without
 * starting a scan, and a blank New place save says why.
 */
import { test, expect } from '@playwright/test'
import { startArScan, withoutSavedPlaces } from './support/start-scan'
import { openScanSheet } from './support/scan-sheet'
import { openYourPlaces } from './support/home'

// A Place that another test left on the shared server must not open its alignment over the walk.
test.beforeEach(withoutSavedPlaces)

test('the scanner page has no gimbal link: Gimbal Control is a Developer tool', async ({ page }) => {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#gimbal-link')).toHaveCount(0)
})

test('the first-run copy names the prompt the phone shows', async ({ page }) => {
  await page.goto('/?mock=xr8&onboarding=1')
  const copy = page.locator('.onboard-step[data-step="0"] .onboard-desc')
  await expect(copy).toContainText('Your phone asks when you start')
  await expect(copy).not.toContainText('Tap Allow')
})

test('Back leaves Your places without starting a scan', async ({ page }) => {
  await page.goto('/?mock=xr8')
  const places = await openYourPlaces(page)
  await page.goBack()
  await expect(places).toHaveCount(0)
  // AR never started, so Home is still up.
  await expect(page.locator('#start-screen')).toBeVisible()
  await expect(page.locator('#start-ar-btn')).toBeVisible()
})

test('a blank new-place save explains itself under the name it needs', async ({ page }) => {
  await page.goto('/?mock=xr8')
  await openYourPlaces(page)
  await page.locator('#places-new').click()
  const form = page.getByRole('dialog', { name: 'New place' })
  await expect(form).toBeVisible({ timeout: 10_000 })
  await form.locator('#new-place-save').click()
  const name = form.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toHaveAccessibleDescription(/Give the place a name\./)
  await expect(form.getByText('Give the place a name.')).toBeVisible()
})

test('the scan sheet takes the taps in its own top corner, not what is beneath it', async ({ page }) => {
  await startArScan(page, { waitForPoints: false })
  await openScanSheet(page)
  const panel = page.locator('#side-panel')
  await expect(panel).toHaveClass(/open/, { timeout: 10_000 })
  // The sheet slides up over 0.3s. Measure only once it has landed.
  await expect.poll(() => panel.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight + 0.5)).toBe(true)
  const ownCorner = await panel.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return Boolean(document.elementFromPoint(box.right - 24, box.top + 24)?.closest('#side-panel'))
  })
  expect(ownCorner).toBe(true)
})

test('the first-run overlay is a labelled dialog and takes focus', async ({ page }) => {
  await page.goto('/?mock=xr8&onboarding=1')
  const overlay = page.locator('#onboarding-overlay')
  await expect(overlay).toHaveClass(/visible/, { timeout: 20_000 })
  await expect(overlay).toHaveAttribute('role', 'dialog')
  await expect(overlay).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('#onboard-next-btn')).toBeFocused()
})

test('the panel controls meet the 44px target floor', async ({ page }) => {
  await startArScan(page, { waitForPoints: false })
  await openScanSheet(page)
  await expect(page.locator('#side-panel')).toHaveClass(/open/, { timeout: 10_000 })
  const byTab = [
    ['objects', '.ci-icon-btn--sm[aria-label="Close panel"]'],
    ['objects', '.panel-tab'],
    ['save', '#panel-export-summary-btn'],
    ['settings', '#panel-footer .ci-toolbar-pill'],
  ] as const
  for (const [tab, selector] of byTab) {
    await openScanSheet(page, tab)
    const heights = await page.locator(selector).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
    expect(heights.length, selector).toBeGreaterThan(0)
    for (const h of heights) expect(h, selector).toBeGreaterThanOrEqual(44)
  }
})

test('a disabled export says why, and its button points at the reason', async ({ page }) => {
  await startArScan(page, { waitForPoints: false })
  await openScanSheet(page, 'save')
  await expect(page.locator('#panel-export-hint')).toBeVisible()
  await expect(page.locator('#panel-export-glb-btn')).toHaveAttribute('aria-describedby', 'panel-export-hint')
})
