/**
 * Where the shells' dialogs open (src/ui/shell-dialog.ts). The editor resets every margin, which took away the
 * centring a browser gives a modal dialog: the Scan server dialog opened at the top left, its close button under an
 * iPhone's status bar. Headless Chromium has no keyboard, so the iOS case, where one shrinks only the visual
 * viewport, runs against a stand-in `visualViewport`.
 *
 * Run: npx playwright test --project=chromium-mock mock-shell-dialog
 */
import { test, expect, type Page } from '@playwright/test'

const WIDTH = 440
const HEIGHT = 956

test.use({ viewport: { width: WIDTH, height: HEIGHT }, isMobile: true, hasTouch: true })

/** Opens a dialog on the editor, as a shell does, and returns the box it takes. */
async function dialogBox(page: Page) {
  await page.goto('/viewer.html')
  await page.evaluate(async () => {
    const source = '/src/ui/shell-dialog.ts'
    const { openShellDialog } = await import(/* @vite-ignore */ source) as typeof import('../src/ui/shell-dialog')
    openShellDialog('Scan server', [document.createElement('input')])
  })
  const box = await page.getByRole('dialog', { name: 'Scan server' }).boundingBox()
  expect(box).not.toBeNull()
  return box!
}

test('a dialog opens in the middle of the screen', async ({ page }) => {
  const box = await dialogBox(page)
  expect(box.x + box.width / 2).toBeCloseTo(WIDTH / 2, 0)
  expect(box.y + box.height / 2).toBeCloseTo(HEIGHT / 2, 0)
})

test('over a WebXR AR session it is drawn in the page, with a shade, not in the top layer', async ({ page }) => {
  // The session's DOM overlay makes the body the full-screen element, which headless Chromium has no session to do.
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get(this: Document) { return this.body } })
  })
  const box = await dialogBox(page)
  expect(box.x + box.width / 2).toBeCloseTo(WIDTH / 2, 0)
  expect(box.y + box.height / 2).toBeCloseTo(HEIGHT / 2, 0)
  const dialog = page.getByRole('dialog', { name: 'Scan server' })
  expect(await dialog.evaluate((d) => d.matches(':modal'))).toBe(false)
  await expect(page.locator('.cs-shade')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('.cs-shade, dialog.cs-dialog')).toHaveCount(0)
})

test('with a keyboard over the lower screen, it opens in the middle of what is left', async ({ page }) => {
  const visible = 560
  await page.addInitScript((height) => {
    const visual = Object.assign(new EventTarget(), { height, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => visual })
  }, visible)
  const box = await dialogBox(page)
  expect(box.y + box.height / 2).toBeCloseTo(visible / 2, 0)
  expect(box.y + box.height).toBeLessThanOrEqual(visible)
})
