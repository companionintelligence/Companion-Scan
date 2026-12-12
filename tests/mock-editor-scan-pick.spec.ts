/**
 * The scan a person picks in the editor stays picked, and the job buttons name it.
 *
 * Once a Place's scans had all loaded, the editor selected the newest one to frame the first view, whatever had been
 * picked meanwhile. Train splat, Detect, Generate floor plan and the guided steps run on the selected scan, so the next
 * job went to another scan than the one picked.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-scan-pick
 */
import { test, expect, type Page } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'

test.use({ serviceWorkers: 'block' })

const KITCHEN = { id: 'kitchen', name: 'Kitchen', capturedAt: '2026-11-01T10:00:00.000Z' }
/** The newest capture: the one the editor selects when nothing has been picked. */
const HALLWAY = { id: 'hallway', name: 'Hallway', capturedAt: '2026-11-20T10:00:00.000Z' }

const row = (page: Page, name: string) => page.locator('.scan-item', { hasText: name })
const selected = (page: Page) => page.locator('.scan-item.active .scan-name')

test('with nothing picked, the newest scan is selected when the Place has loaded', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, HALLWAY])
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await expect(selected(page)).toHaveText('Hallway')
})

test('a scan picked while another is still loading stays picked, and its job runs on it', async ({ page }) => {
  const place = await mockTinyPlace(page, [KITCHEN, { ...HALLWAY, held: true }])
  await openTinyPlace(page, 2)
  await expect(row(page, 'Kitchen').locator('.scan-status')).toHaveText('Ready')
  await row(page, 'Kitchen').click()

  place.release('hallway')
  await tinyPlaceLoaded(page)
  await expect(row(page, 'Hallway').locator('.scan-status')).toHaveText('Ready')
  await expect(selected(page)).toHaveText('Kitchen')

  await page.click('.sidebar-tab[data-tab="layers"]')
  await page.click('#floor-plan-section > summary')
  await expect(page.locator('#job-target-plan')).toHaveText('Runs on the selected scan, Kitchen.')
  await page.click('#btn-floor-plan')
  await expect.poll(() => place.jobs.length).toBe(1)
  expect(place.jobs[0]).toMatchObject({ type: 'floor-plan', scanId: 'kitchen' })
})

test('a scan picked before its geometry arrived is shown when it does', async ({ page }) => {
  const place = await mockTinyPlace(page, [{ ...KITCHEN, held: true }, { ...HALLWAY, held: true }])
  await openTinyPlace(page, 2)
  await page.click('.sidebar-tab[data-tab="world"]')
  await expect(page.locator('#job-target-guided')).toBeHidden()
  await page.click('.sidebar-tab[data-tab="scans"]')
  await row(page, 'Kitchen').click()

  place.release('kitchen')
  place.release('hallway')
  await tinyPlaceLoaded(page)
  await expect(selected(page)).toHaveText('Kitchen')
  await page.click('.sidebar-tab[data-tab="edit"]')
  await expect(page.locator('#edit-obj-name')).toHaveText('Kitchen')
})

test('the line by the job buttons follows a thing picked in another scan', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, HALLWAY])
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await page.click('.sidebar-tab[data-tab="world"]')
  await expect(page.locator('#job-target-guided')).toHaveText('Runs on the selected scan, Hallway.')

  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('kitchen'))
  await page.click('.sidebar-tab[data-tab="world"]')
  await expect(page.locator('#job-target-guided')).toHaveText('Runs on the selected scan, Kitchen.')
  await page.click('[data-workflow="prepare"]')
  await expect(page.locator('#job-list')).not.toContainText('No jobs queued yet.')
})
