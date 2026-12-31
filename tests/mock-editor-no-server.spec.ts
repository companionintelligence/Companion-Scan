/**
 * The editor in the desktop app with no Scan server, which the first dialog calls optional: once that is closed, the view
 * says that none is set and offers to set one or to open a room file, which needs none. The app's own files answer every
 * path here, as Tauri's do.
 *
 * Set SHOTS to a folder to save a picture.
 *
 * Run: npx playwright test --project=chromium-mock mock-editor-no-server
 */
import { test, expect } from '@playwright/test'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
test.setTimeout(120_000)

test('with no Scan server the editor says so, and what it offers works', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {} })
  await page.route((url) => /^\/(?:worlds|projects|scans|health|capabilities|authenticate)(?:\/|$)/.test(url.pathname), (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Companion Scan</title>' }))
  await page.goto('/viewer.html?mock=editor')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('A Scan server is optional.', { timeout: 30_000 })
  await dialog.getByRole('button', { name: 'Close' }).click()

  const placeholder = page.locator('#viewer-placeholder')
  await expect(placeholder).toContainText('No Scan server set', { timeout: 30_000 })
  await expect(placeholder).toContainText('Places and scans live on one.')
  await expect(placeholder.getByRole('button')).toHaveText(['Set a Scan server', 'Open a room file'])
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-no-server.png`, animations: 'disabled' })

  await placeholder.getByRole('button', { name: 'Set a Scan server' }).click()
  await expect(dialog.getByLabel('Scan server address')).toBeFocused()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await placeholder.getByRole('button', { name: 'Open a room file' }).click()
  await expect(page).toHaveURL(/\/explore\.html\?local=1$/)
})
