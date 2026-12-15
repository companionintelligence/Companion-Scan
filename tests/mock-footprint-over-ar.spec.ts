/**
 * The redesign's sheets, menus and toasts over a browser's AR session (src/ui/top-layer.ts). Chrome on Android shows the
 * page's body over the camera for a WebXR session and nothing that is in the top layer: a modal sheet would be open,
 * unseen and in the way of every tap. So over a session each one is part of the page.
 *
 * Headless Chromium has no such session, so the test makes the body the full-screen element, which is what the session
 * does and all the page goes by. That nothing is in the top layer is what is checked; that Chrome then shows it needs a
 * phone.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-over-ar
 */
import { test, expect, type Page } from '@playwright/test'
import { WALK_COPY } from '../src/ui/fp/walk-copy'
import { finishSheet } from './support/finish'
import { openScanMore } from './support/scan-more'
import { startArScan } from './support/start-scan'

test.use({ viewport: { width: 411, height: 960 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

interface Hooks {
  placeThings(things: Array<{ label: string, x: number, y: number, z: number }>): Promise<boolean>
}

const overSession = (page: Page): Promise<void> => page.evaluate(() => {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.body })
})
const inTopLayer = (page: Page): Promise<number> => page.evaluate(() => document.querySelectorAll(':modal, :popover-open').length)
/** Whether a tap in the middle of the element lands on it: nothing on the page is drawn over it. */
const onTop = (page: Page, selector: string): Promise<boolean> => page.locator(selector).last().evaluate((element) => {
  const box = element.getBoundingClientRect()
  return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
})
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

test('More, a question over it, Things with its menu and Finish are part of the page and their shades close them', async ({ page }) => {
  test.setTimeout(90_000)
  await startArScan(page)
  await page.evaluate((things) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(things), [{ label: 'cabinet', x: -0.6, y: 1.2, z: -8 }])
  await overSession(page)

  await openScanMore(page)
  const more = page.locator('dialog.fp-more-sheet')
  await expect(more).toBeVisible()
  await page.waitForTimeout(350)
  expect(await inTopLayer(page)).toBe(0)
  expect(await onTop(page, 'dialog.fp-more-sheet')).toBe(true)
  await shot(page, 'more-over-ar')

  // A second sheet: its shade covers the first.
  await more.locator('#stream-btn').click()
  const ask = page.locator('dialog.fp-ask-photos')
  await expect(ask).toBeVisible()
  await page.waitForTimeout(350)
  expect(await inTopLayer(page)).toBe(0)
  expect(await onTop(page, 'dialog.fp-ask-photos')).toBe(true)
  await expect(page.locator('.fp-shade')).toHaveCount(2)
  await page.mouse.click(200, 60)
  await expect(ask).toHaveCount(0)
  await expect(more, 'a tap on the second shade closes the question alone').toBeVisible()
  await page.waitForTimeout(350)
  await page.mouse.click(200, 60)
  await expect(more).toHaveCount(0)
  await expect(page.locator('.fp-shade')).toHaveCount(0)

  await page.locator('#things-btn').click()
  const things = page.locator('dialog.fp-things-sheet')
  await expect(things).toBeVisible()
  await page.waitForTimeout(350)
  await things.locator('.fp-walk-more').click()
  const menu = page.locator('dialog.fp-menu-layer')
  await expect(menu).toBeVisible()
  expect(await inTopLayer(page)).toBe(0)
  await menu.getByRole('menuitem', { name: WALK_COPY.remove }).click()
  await expect(menu).toHaveCount(0)
  const toast = page.locator('.fp-toast').last()
  await expect(toast).toContainText('Cabinet removed')
  expect(await inTopLayer(page)).toBe(0)
  expect(await onTop(page, '.fp-toast'), 'a toast shows over an open sheet').toBe(true)
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.fp-toast', { hasText: 'removed' })).toHaveCount(0)
  await things.locator('.fp-sheet-close').click()
  await expect(things).toHaveCount(0)

  await page.locator('#stop-scan-btn').click()
  await expect(finishSheet(page)).toBeVisible()
  await page.waitForTimeout(350)
  expect(await inTopLayer(page)).toBe(0)
  await shot(page, 'finish-over-ar')
  await finishSheet(page).getByLabel('Room name').fill('Office')
  await expect(finishSheet(page).getByRole('button', { name: 'Save room' })).toBeEnabled()
  await finishSheet(page).getByRole('button', { name: 'Keep scanning' }).click()
  await expect(finishSheet(page)).toHaveCount(0)
  await expect(page.locator('#camera-hud')).toBeVisible()
})
