import { test, expect } from '@playwright/test'
import { openEditorTab, openScanPanel } from './support/editor-page'
import { pipelineScreenshot } from './support/pipeline-screenshot'
import { splatFixtureServed } from './support/splat-specs'

test.use({ serviceWorkers: 'block' })
test('review detected objects in the loaded splat and restore the original without editing the scan', async ({ page }) => {
  test.setTimeout(90_000)
  test.skip(!await splatFixtureServed('splat-fixture.splat-detect.manifest.json'), 'Run with test:box for the synthetic splat')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/viewer.html?world=default')
  await openEditorTab(page, 'scans')
  await page.locator('.scan-item', { hasText: 'splat-fixture' }).first().click()
  await openScanPanel(page)
  const review = page.locator('#splat-object-review')
  const fold = review.locator('summary')
  await expect(fold).toContainText('3 detected', { timeout: 30_000 })
  await fold.click()
  const select = review.getByLabel('Detected object')
  await expect(select.locator('option')).toHaveText(['1 · sofa', '2 · table', '3 · lamp'])
  const writes: string[] = []
  page.on('request', (r) => {
    if (['PATCH', 'DELETE', 'PUT', 'POST'].includes(r.method()) && r.url().includes('/worlds/')) writes.push(r.method())
  })
  await select.selectOption('1')
  await expect(review).toContainText('1 detector hit · Peak score 0.50')
  await review.getByRole('button', { name: 'Focus' }).click()
  const crop = review.locator('[data-crop]')
  // The table is a false detection in empty space, away from the sofa and walls.
  await expect(crop).toBeDisabled()
  await expect(review).toContainText('no visible splat centers')
  await select.selectOption('0')
  await crop.click()
  await expect(fold).toContainText('Isolated · sofa')
  await expect(crop).toHaveText('Full splat')
  await pipelineScreenshot(page, 'splat-train', 'splat-object-isolated.png')
  await select.selectOption('1')
  await expect(crop).toBeDisabled()
  await expect(fold).toContainText('3 detected')
  await select.selectOption('0')
  await crop.click()
  await crop.click()
  await expect(fold).toContainText('3 detected')
  await crop.click()
  await fold.click()
  await expect(fold).toContainText('3 detected')
  await fold.click()
  await expect(crop).toHaveText('Isolate')
  await pipelineScreenshot(page, 'splat-train', 'splat-object-full.png')
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})
