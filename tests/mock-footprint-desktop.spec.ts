import { expect, test } from '@playwright/test'
import { keepScanning, openFinish } from './support/finish'
import { startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
test.beforeEach(withoutSavedPlaces)

test('desktop walk keeps actions together and restores focus after reviewing the room', async ({ page }) => {
  await startArScan(page)
  const hud = page.locator('#camera-hud')
  await expect(hud).toHaveAttribute('data-layout', 'overlay')
  const map = hud.locator('.fp-cam-panel')
  const shutter = hud.locator('#capture-btn')
  const things = hud.locator('#things-btn')
  const finish = hud.locator('#stop-scan-btn')
  const more = hud.locator('#scan-more-btn')
  for (const control of [map, shutter, things, finish, more]) {
    await expect(control).toBeInViewport({ ratio: 1 })
  }

  const [radar, photo, list, stop] = await Promise.all([map, shutter, things, finish].map(control => control.boundingBox()))
  if (!radar || !photo || !list || !stop) throw new Error('Missing camera control')
  expect(radar.height).toBeGreaterThan(radar.width)
  expect(radar.x + radar.width).toBeLessThan(photo.x)
  for (const [left, right] of [[photo, list], [list, stop]] as const) {
    const gap = right.x - (left.x + left.width)
    expect(gap).toBeGreaterThanOrEqual(4)
    expect(gap).toBeLessThanOrEqual(24)
    expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(1)
  }

  await page.screenshot({ path: test.info().outputPath('desktop-walk.png'), animations: 'disabled' })
  for (const [trigger, selector] of [[map, '.fp-cam-map'], [things, '.fp-things-sheet'], [more, '.fp-more-sheet']] as const) {
    await trigger.focus()
    await page.keyboard.press('Enter')
    const sheet = page.locator('dialog[open]' + selector)
    await expect(sheet).toBeVisible()
    if (selector === '.fp-cam-map') {
      await expect(sheet.locator('.fp-legend')).toBeInViewport({ ratio: 1 })
      await expect(sheet.locator('.fp-scale-bar')).toBeInViewport({ ratio: 1 })
    }
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
  await openFinish(page)
  await keepScanning(page)
  await expect(finish).toBeFocused()
})
