import { expect, test } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys.ts'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'

test.use({ serviceWorkers: 'block' })
test('a local whole-home phone pass uses the shutter, checkpoints and exports private room folders', async ({
  page,
}) => {
  test.setTimeout(65000)
  await page.setViewportSize({ width: 390, height: 844 })
  const uploads: string[] = []
  await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.route('**/*', async (route) => {
    const r = route.request()
    if (r.method() === 'POST') {
      if (/infer|keyframes|upload-scan/.test(r.url())) uploads.push(new URL(r.url()).pathname)
      return route.fulfill({ status: 404 })
    }
    if (new URL(r.url()).pathname.endsWith('/xr8-mock.js')) {
      // Render the synthetic high-contrast chart in diffuse light so these
      // photos qualify for retention. Leave the app's quality filters intact.
      const response = await route.fetch()
      const body = (await response.text()).replace(
        'var imageData = feedCtx.getImageData',
        `
        feedCtx.fillStyle='rgba(130,130,130,.48)'
        feedCtx.fillRect(0,0,FEED_W,FEED_H)
        var imageData = feedCtx.getImageData`,
      )
      return route.fulfill({ response, body })
    }
    if (r.isNavigationRequest()) {
      const response = await route.fetch()
      return route.fulfill({
        response,
        body: (await response.text()).replace('<head>', '<head><meta name="scan-static-site" content="1">'),
      })
    }
    await route.continue()
  })
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30000 })
  await page.locator('#home-ways-more').click()
  await page.locator('#home-way-whole-home').click()
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]/, { timeout: 20000 })
  const tiles = page.locator('.fp-coach .fp-photo-tiles i')
  await expect(tiles).toHaveCount(0)
  await page.context().setOffline(true)
  await page.locator('#capture-btn').click()
  await expect(tiles).toHaveCount(12, { timeout: 8000 })
  await expect(page.locator('.fp-cam-sending')).toBeHidden()
  await expect(page.locator('.fp-coach-ctx')).toContainText('Room 1 · 1/30 views')
  await page.locator('.fp-cam-panel').click()
  const panel = page.locator('.fp-checkpoint')
  await expect(panel).toContainText('Room 1')
  const pass = panel.locator('.fp-room-pass')
  await expect(pass).toContainText('1 retained')
  await expect(pass.locator('[data-angles]')).toHaveCount(9)
  await panel.getByText('Start next room').click()
  await expect(panel).toContainText('Room 2')
  await expect(pass).toContainText('0/30 views · 0 retained')
  await expect(panel.locator('.fp-photo-detail')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.locator('#capture-btn').click()
  await expect(page.locator('.fp-coach .fp-photo-detail')).toBeVisible()
  await page.locator('.fp-cam-panel').click()
  const button = panel.getByRole('button', { name: 'Export private room photos' })
  await expect(button).toBeVisible()
  page.once('dialog', (dialog) => dialog.dismiss())
  await button.click()
  await expect(button).toBeEnabled()
  page.once('dialog', (dialog) => dialog.accept())
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), button.click()])
  const files = unzipSync(await readFile(await download.path()))
  const names = Object.keys(files)
  expect(names.filter((p) => p.endsWith('.jpg'))).toHaveLength(2)
  expect(names.filter((p) => p.endsWith('.json'))).toEqual([
    'walk-1/room-1-epoch-0/poses.json',
    'walk-1/room-2-epoch-0/poses.json',
  ])
  await page.context().setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: 'Review saved rooms' }).click({ timeout: 10000 })
  await expect(page.getByText(/Track 1 · Epoch 0 · Rooms 1, 2/)).toBeVisible()
  await page.getByRole('button', { name: 'Continue in room 3' }).click()
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]/, { timeout: 15000 })
  await page.locator('.fp-cam-panel').click()
  await expect(panel).toContainText('Earlier coordinates are unaligned. Room 3')
  await expect(pass).toContainText('0/30 views · 0 retained')
  await page.keyboard.press('Escape')
  await page.locator('#capture-btn').click()
  await expect(page.locator('.fp-coach .fp-photo-detail')).toBeVisible()
  await page.locator('.fp-cam-panel').click()
  page.once('dialog', (dialog) => dialog.accept())
  const [again] = await Promise.all([page.waitForEvent('download', { timeout: 6000 }), button.click()])
  const continued = unzipSync(await readFile(await again.path()))
  for (const name of names) expect(Buffer.compare(continued[name], files[name])).toBe(0)
  expect(Object.keys(continued).filter(name => name.endsWith('.json'))).toEqual([
    'walk-1/room-1-epoch-0/poses.json',
    'walk-1/room-2-epoch-0/poses.json',
    'walk-2/room-3-epoch-0/poses.json',
  ])
  expect(uploads).toEqual([])
})
