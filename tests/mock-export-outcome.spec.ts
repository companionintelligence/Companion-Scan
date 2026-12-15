/**
 * The Export button must report what actually happened.
 *
 * Regression: `exportManualScan()` caught its own errors and returned
 * `undefined`, so `SidePanel`'s `await this.onExport()` never threw and the
 * button read **"Exported"** for every path through it — a failed upload, a
 * cancelled export, and a genuine success were indistinguishable on screen.
 * The button's own "Export failed" branch was unreachable code.
 *
 * Since #92 there is a fourth case: an upload queued by the service worker is
 * not a failure, but it was being reported as "server sync failed" — which
 * teaches people to distrust a message that is usually wrong.
 *
 * Route `/upload-scan` to distinguish a retryable response from a permanent
 * rejection. Check the visible outcome and exercise the outbox on reconnect.
 *
 * Run: npx playwright test --project=chromium-mock mock-export-outcome
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { QUEUED_OFFLINE_HEADER } from '../src/shared/offline-queue'
import { startArScan } from './support/start-scan'
import { requireUsableInferenceEngine } from './support/inference-engine'
import { openScanSheet } from './support/scan-sheet'

test.use({
  // No service worker for this spec. Since the cert flag landed (#95) the
  // worker actually installs in chromium-mock, and /upload-scan is one of its
  // queueable prefixes — so the SW, not the page, issues the request.
  // `page.route` does not intercept service-worker-initiated requests, so the
  // routes below silently stopped firing and these tests started asserting
  // against the real server (which accepts the upload, hence "Exported").
  // These tests are about how the app maps an upload result to a label; the
  // worker is an unrelated intermediary, so block it and keep them exact.
  serviceWorkers: 'block',
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

/**
 * Scan until there is something worth exporting, then open the panel.
 *
 * A short mock scan lands at `needs-rescan`, so exporting raises the
 * low-quality confirm. Playwright dismisses dialogs by default — which is
 * itself the cancel path — so callers say which one they want.
 */
async function scanThenOpenPanel(page: Page, confirmLowQuality = true): Promise<void> {
  // The poll below waits 45 s for a detection that a server with no vision
  // engine can never produce. Say so in a second instead. See ./support/inference-engine.
  await requireUsableInferenceEngine()
  // The handler has to be registered before the navigation, so it is passed in
  // rather than attached here.
  await startArScan(page, { confirmLowQuality })
  await page.waitForTimeout(1_200)
  await page.click('#capture-btn')
  // The camera's Things button names this walk's count in its label, "Things, N".
  await expect
    .poll(async () => Number(/(\d+)$/.exec(await page.locator('#things-btn').getAttribute('aria-label') ?? '')?.[1] ?? '0'),
      { timeout: 45_000 })
    .toBeGreaterThan(0)
  await openScanSheet(page, 'save')
}

/** Click Export and return the label the button settles on. */
async function exportAndReadLabel(page: Page): Promise<string> {
  const btn = page.locator('#panel-export-glb-btn')
  await btn.click()
  // "Exporting..." is transient; wait for it to resolve to a verdict.
  await expect
    .poll(async () => await btn.textContent(), { timeout: 45_000 })
    .not.toMatch(/Exporting/)
  return (await btn.textContent()) ?? ''
}

/** Run the same pass as an online event and read this export's outcome, excluding any automatic snapshots. */
async function reconnect(page: Page) {
  return page.evaluate(async (path) => {
    // Use the module the page actually loaded. Vite can append a timestamp and a second instance has no outbox.
    const module = performance.getEntriesByType('resource').find((entry) => new URL(entry.name).pathname === path)?.name ?? path
    const { scanOutboxForCapture } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
    const outbox = scanOutboxForCapture()
    if (!outbox) throw new Error('The scanner did not open its outbox')
    await outbox.flush('online')
    return (await outbox.list()).filter((row) => !row.autoSaved).map(({ state, serverFilename }) => ({ state, serverFilename }))
  }, '/src/capture/scan-outbox-page.ts')
}

// On a slow device the automatic snapshot may arrive before the button is pressed.
// Give it its own response and count only the manual export and its retries.
async function routeManualExport(page: Page, respond: (route: Route) => Promise<void>): Promise<void> {
  await page.route('**/upload-scan', (route) => {
    const body = route.request().postDataBuffer()
    if (body?.includes('"autoSaved":true')) return route.fulfill({ json: { filename: 'autosave-room-scan.glb' } })
    return respond(route)
  })
}

test.describe('export outcome reporting', () => {
  test.setTimeout(150_000)

  test('HTTP 500 keeps the scan and retries the same upload on reconnect', async ({ page }) => {
    const keys: string[] = []
    await routeManualExport(page, (route) => {
      keys.push(route.request().headers()['idempotency-key'] ?? '')
      return keys.length === 1
        ? route.fulfill({ status: 500, body: 'server error' })
        : route.fulfill({ json: { filename: 'recovered.glb' } })
    })
    await scanThenOpenPanel(page)

    expect(await exportAndReadLabel(page)).toBe('Saved — will sync')
    await expect(page.locator('#export-view-link')).toBeHidden()
    const message = "Saved on this phone. The server didn't take the scan. We'll try again automatically."
    await expect(page.locator('#status-text')).toContainText(message)
    await expect(page.locator('#autosave-status')).toHaveText(message)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBeTruthy()
    expect(await reconnect(page)).toEqual([{ state: 'synced', serverFilename: 'recovered.glb' }])
    expect(keys).toEqual([keys[0], keys[0]])
  })

  for (const status of [400, 413]) {
    test(`HTTP ${status} keeps a local copy without retrying on reconnect`, async ({ page }) => {
      let uploads = 0
      await routeManualExport(page, (route) => {
        uploads++
        return route.fulfill({ status, body: status === 413 ? 'too large' : 'invalid scan' })
      })
      await scanThenOpenPanel(page)

      expect(await exportAndReadLabel(page)).toBe('Saved on device')
      const message = 'Server did not take the scan — it is kept on this phone'
      await expect(page.locator('#status-text')).toContainText(message)
      await expect(page.locator('#autosave-status')).toHaveText(message)
      await expect(page.locator('#export-view-link')).toBeHidden()
      expect(await reconnect(page)).toEqual([{ state: 'failed', serverFilename: null }])
      expect(uploads).toBe(1)
    })
  }

  test('a queued-offline upload reads as queued, not failed', async ({ page }) => {
    await page.route('**/upload-scan', (route) => route.fulfill({
      status: 202,
      headers: { 'Content-Type': 'application/json', [QUEUED_OFFLINE_HEADER]: '1' },
      body: JSON.stringify({ ok: false, queuedOffline: true, queueId: 'q1' }),
    }))
    await scanThenOpenPanel(page)

    const label = await exportAndReadLabel(page)
    expect(label).toContain('will sync')
    await expect(page.locator('#status-text')).toContainText('Syncs when you are back online')
    await expect(page.locator('#status-text')).not.toContainText('failed')
  })

  test('a real upload still reports success and reveals the editor link', async ({ page }) => {
    await page.route('**/upload-scan', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ filename: 'room-scan-test.glb' }),
    }))
    await scanThenOpenPanel(page)

    expect(await exportAndReadLabel(page)).toBe('Exported')
    await expect(page.locator('#export-view-link')).toBeVisible()
  })

  test('backing out of the low-quality confirm reads as cancelled, not exported', async ({ page }) => {
    // Nothing is written on this path. It reported "Exported" before, which is
    // the same lie as a failed upload wearing a success label.
    await scanThenOpenPanel(page, false)

    const label = await exportAndReadLabel(page)
    expect(label).toBe('Cancelled')
    await expect(page.locator('#status-text')).toContainText('Export cancelled')
    await expect(page.locator('#export-view-link')).toBeHidden()
  })
})
