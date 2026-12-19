import { test, expect } from '@playwright/test'
import { openEditorTab, openScanPanel } from './support/editor-page'
import { pipelineScreenshot } from './support/pipeline-screenshot'
import { openSplatTools, splatFixtureServed } from './support/splat-specs'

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
  await expect(review).toContainText('0 visible Gaussians in box')
  await pipelineScreenshot(page, 'splat-train', 'splat-object-empty.png')
  await select.selectOption('0')
  await crop.click()
  await expect(fold).toContainText('Isolated · sofa')
  await expect(crop).toHaveText('Full splat')
  await expect(review).toContainText(/[1-9][\d,]* visible Gaussians in box/)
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

test('retraining retires an open isolation preview until new detections arrive', async ({ page }) => {
  test.setTimeout(90_000)
  test.skip(!await splatFixtureServed('splat-fixture.splat-detect.manifest.json'), 'Run with test:box for the synthetic splat')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let notify: ((job: string) => void) | undefined
  await page.routeWebSocket('**/events*', socket => {
    notify = type => socket.send(JSON.stringify({
      type: 'world-job-update', job: { scanId: 'scan-splat-fixture', type, status: 'completed' },
    }))
  })
  let trained = false
  let detected = false
  await page.route('**/splat-fixture.splat-{train,detect}.manifest.json', async route => {
    const train = route.request().url().includes('splat-train')
    if (!(train ? trained : detected)) return route.continue()
    const response = await route.fetch()
    const createdAt = new Date(train ? 1000 : 2000).toISOString()
    const holdout = {
      heldOutFrames: 2, trainingFrames: 14, psnr: 21.2, ssim: 0.625, lpips: null,
      detail: { frameIndex: 8, row: 0, col: 0, meanErrorPct: 5.1, patchErrorPct: 12.4 },
    }
    await route.fulfill({ response, json: { ...await response.json(), createdAt, ...(train ? { holdout } : {}) } })
  })
  await page.goto('/viewer.html?world=default')
  await openEditorTab(page, 'scans')
  await page.locator('.scan-item', { hasText: 'splat-fixture' }).first().click()
  await openScanPanel(page)
  const review = page.locator('#splat-object-review')
  const fold = review.locator('summary')
  await expect(fold).toContainText('3 detected', { timeout: 30_000 })
  await fold.click()
  const crop = review.locator('[data-crop]')
  await crop.click()
  await expect(crop).toHaveText('Full splat')
  await expect.poll(() => typeof notify).toBe('function')
  trained = true
  const newMesh = page.waitForResponse(r => r.url().includes('splat-fixture.splat.ply?splatRun=1000'))
  notify!('splat-train')
  expect((await newMesh).ok()).toBeTruthy()
  await expect(fold).toContainText('Boxes unavailable', { timeout: 30_000 })
  await fold.click()
  await expect(review).toContainText('Run Detect objects again')
  await expect(crop).toBeHidden()
  await expect(review.locator('select option')).toHaveCount(0)
  await pipelineScreenshot(page, 'splat-train', 'splat-object-stale.png')
  detected = true
  notify!('splat-detect')
  await expect(fold).toContainText('3 detected', { timeout: 30_000 })
  await fold.click()
  await expect(crop).toHaveText('Isolate')
  await expect(crop).toBeEnabled()
  await openSplatTools(page)
  const stats = page.locator('#splat-layer-stats')
  await expect(stats).toContainText('View 9 · top, left')
  await expect(stats).toContainText('12.4% here, 5.1%')
  await expect(stats.locator('[aria-hidden=true] > span')).toHaveCount(16)
  await stats.scrollIntoViewIfNeeded()
  await pipelineScreenshot(page, 'splat-train', 'splat-photo-check.png')
  expect(errors).toEqual([])
})
