/**
 * Desktop world-editor UI/UX flow screenshots (viewer.html).
 *
 * Drives the desktop editor through every structuring/processing surface and
 * saves to Playwright output. Set SCAN_SCREENSHOT_DIR=docs/ui-flow to refresh desktop/. These illustrate
 * ../docs/product/UX_FLOW.md Phases 2-4 (Structure / Process / Export-Share).
 *
 * Runs under the chromium-mock project. Needs Vite + the mock-engine server up with a seeded
 * default world (npm run gen:test-data && SERVER_URL=<api> npm run seed:test-data):
 *   VITE_URL=https://localhost:5174 API_URL=http://localhost:8100 \
 *     npx playwright test --project=chromium-mock mock-ui-desktop
 */
import { expect, test } from '@playwright/test'
import { openEditorTab, openPlaceSettings, openScanPanel, openView, unfold } from './support/editor-page'
import { uiFlowPath } from './support/pipeline-screenshot'

test.use({ viewport: { width: 1440, height: 900 } })

async function openEditor(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/viewer.html?world=default')
  await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
  // Wait for the world to populate the scan list, then let GLBs stream + camera fit. A world with no scans is the
  // missing seed this spec's header names, and fails here by name rather than screenshotting an empty editor.
  await page.waitForFunction(() => document.querySelectorAll('.scan-item').length > 0, undefined, { timeout: 30_000 })
  await page.waitForTimeout(3500)
}

test.describe('desktop editor flow screenshots', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test('01 editor overview', async ({ page }) => {
    page.on('pageerror', (err) => console.error('[page]', err))
    await openEditor(page)
    await page.screenshot({ path: uiFlowPath('desktop', '01-editor-overview.png') })
  })

  test("02 a room's scans", async ({ page }) => {
    await openEditor(page)
    await openEditorTab(page, 'scans')
    await page.screenshot({ path: uiFlowPath('desktop', '02-room-scans.png') })
  })

  test('03 the place settings', async ({ page }) => {
    await openEditor(page)
    await openPlaceSettings(page)
    await page.screenshot({ path: uiFlowPath('desktop', '03-place-settings.png') })
  })

  test('04 a scan, and what can be made from it', async ({ page }) => {
    await openEditor(page)
    await openScanPanel(page)
    await page.waitForTimeout(500)
    await page.screenshot({ path: uiFlowPath('desktop', '04-scan.png') })
  })

  test('05 the splat tools', async ({ page }) => {
    await openEditor(page)
    await openScanPanel(page)
    await unfold(page, '#details-panel')
    await page.locator('#splat-toolbox-section').scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    await page.screenshot({ path: uiFlowPath('desktop', '05-splat-toolbox.png') })
  })

  test('07 render modes (points, semantic)', async ({ page }) => {
    await openEditor(page)
    await openView(page)
    await page.selectOption('#view-mode-select', 'points')
    await expect(page.locator('#view-mode-select')).toHaveValue('points')
    await page.waitForTimeout(800)
    await page.screenshot({ path: uiFlowPath('desktop', '07-render-points.png') })
    await page.selectOption('#view-mode-select', 'semantic')
    await expect(page.locator('#view-mode-select')).toHaveValue('semantic')
    await page.waitForTimeout(800)
    await page.screenshot({ path: uiFlowPath('desktop', '08-render-semantic.png') })
    await page.selectOption('#view-mode-select', 'solid')
    await expect(page.locator('#view-mode-select')).toHaveValue('solid')
  })

  test('09 Measure tool', async ({ page }) => {
    await openEditor(page)
    await page.click('#btn-measure')
    await expect(page.locator('#btn-measure')).toHaveClass(/active/)
    await page.waitForTimeout(600)
    await page.screenshot({ path: uiFlowPath('desktop', '09-measure.png') })
  })

  test('10 Geomap drawer', async ({ page }) => {
    await openEditor(page)
    await openView(page)
    await page.check('#view-toggle-map')
    await expect(page.locator('#geomap-drawer')).toHaveClass(/geomap-open/)
    await page.waitForTimeout(1200)
    await page.screenshot({ path: uiFlowPath('desktop', '10-geomap.png') })
  })
})
