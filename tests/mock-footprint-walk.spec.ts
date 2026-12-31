/**
 * Things and More during a walk (wave 29, docs/factory/29-footprint-redesign/0008) in Chromium at 411 x 960, on the
 * mock 8th Wall engine: the Things sheet and its Check these, a dot's card and Remove with Undo, Add a thing from aim to
 * What is it?, More's rows, Pause photos, Discard scan and Back during a walk. Each state is screenshotted to the test's
 * output folder, to set beside the mockups (A12, A13, A14).
 *
 * The page's test hooks (`__playwright_hooks`, installed under ?mock= only) place things in front of the camera, as
 * tests/mock-footprint-camera.spec.ts does. The words, the groups and the rows are unit-tested in
 * tests/unit/node/footprint_walk.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-walk
 */
import { test, expect, type Page } from '@playwright/test'
import { WALK_COPY } from '../src/ui/fp/walk-copy'
import { startArScan, withoutSavedPlaces } from './support/start-scan'
import { openScanMore } from './support/scan-more'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface Hooks {
  placeThings(things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, fallback?: boolean }>): Promise<boolean>
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

/** Things in front of the mock camera (tests/mock-footprint-camera.spec.ts says where it stands). */
function place(page: Page, things: Parameters<Hooks['placeThings']>[0]): Promise<boolean> {
  return page.evaluate((list) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(list), things)
}

// A sheet that is closing keeps [open] while it falls.
const thingsSheet = (page: Page) => page.locator('dialog.fp-things-sheet[open]:not(.is-closing)')
const moreSheet = (page: Page) => page.locator('dialog.fp-more-sheet[open]:not(.is-closing)')
const toast = (page: Page) => page.locator('.fp-toast').last()

test.describe('Things and More during a walk', () => {
  test.setTimeout(90_000)
  test.beforeEach(withoutSavedPlaces)

  test('Things lists the finds, asks about the unsure one, and Yes moves it up', async ({ page }) => {
    await startArScan(page)
    await page.locator('#things-btn').click()
    await expect(thingsSheet(page).locator('.fp-sheet-title')).toHaveText('Things')
    await expect(thingsSheet(page)).toContainText('Nothing found yet.')
    await expect(thingsSheet(page)).toContainText(WALK_COPY.missing)
    await thingsSheet(page).locator('.fp-sheet-close').click()

    await place(page, [
      { label: 'cabinet', x: -0.6, y: 1.2, z: -8 },
      { label: 'toy', x: 0.6, y: 1.0, z: -8, confidence: 0.3 },
      { label: 'curtain', x: 0, y: 1.6, z: -8, fallback: true },
    ])
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 3')
    await page.locator('#things-btn').click()
    const sheet = thingsSheet(page)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('3 things so far')
    await expect(sheet.locator('.fp-walk-group')).toHaveText([WALK_COPY.checkThese, WALK_COPY.spotNotFound])
    const check = sheet.locator('.fp-row.is-check')
    await expect(check.locator('.fp-row-title')).toHaveText('Toy?')
    await expect(check).toContainText('Is it a toy?')
    await expect(sheet).toContainText(WALK_COPY.namedFromPhoto)
    await shot(page, 'A13-things-sheet')

    await check.getByRole('button', { name: WALK_COPY.yes }).click()
    await expect(sheet.locator('.fp-row.is-check')).toHaveCount(0)
    await expect(sheet.locator('.fp-walk-group')).toHaveText([WALK_COPY.spotNotFound])
    await expect(sheet.locator('.fp-row-title', { hasText: /^Toy$/ })).toBeVisible()
    // And on the camera: the name loses its question mark.
    await sheet.locator('.fp-sheet-close').click()
    await expect(page.locator('#camera-hud .fp-ar[data-key="toy:1"] .fp-ar-name')).not.toHaveClass(/is-unsure/)
  })

  test('a dot opens its card, and Remove takes the thing off until Undo puts it back', async ({ page }) => {
    await startArScan(page)
    await place(page, [{ label: 'lamp', x: 0, y: 1.3, z: -8 }])
    const lamp = page.locator('#camera-hud .fp-ar[data-key="lamp:0"]')
    await expect(lamp.locator('.fp-ar-dot')).toBeVisible({ timeout: 5_000 })
    await lamp.locator('.fp-ar-dot').click()
    const card = page.locator('dialog.fp-thing-card[open]')
    await expect(card.locator('.fp-sheet-title')).toHaveText('Lamp')
    await expect(card.locator('.fp-walk-card-line')).toHaveText(/ away$/)
    await shot(page, 'A12-thing-card')
    await card.getByRole('button', { name: WALK_COPY.remove }).click()
    await expect(toast(page)).toContainText('Lamp removed.')
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 0')
    await expect(lamp).toHaveCount(0)
    await toast(page).getByRole('button', { name: WALK_COPY.undo }).click()
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
    await expect(lamp.locator('.fp-ar-dot')).toBeVisible()
  })

  test('in the Things sheet, More then Remove takes a thing off and Undo on the toast over the sheet puts it back', async ({ page }) => {
    await startArScan(page)
    await place(page, [
      { label: 'vase', x: -0.6, y: 1.2, z: -8 },
      { label: 'lamp', x: 0, y: 1.3, z: -8 },
      { label: 'chair', x: 0.6, y: 1.0, z: -8 },
    ])
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 3')
    await page.locator('#things-btn').click()
    const sheet = thingsSheet(page)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('3 things so far')
    await sheet.getByRole('button', { name: 'More for Lamp' }).click()
    await page.locator('dialog.fp-menu-layer').getByRole('menuitem', { name: WALK_COPY.remove }).click()
    await expect(toast(page)).toContainText('Lamp removed.')
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
    // The sheet is still open and modal under the toast: Undo has to take the tap, not the row beneath it.
    await expect(sheet).toBeVisible()
    await toast(page).getByRole('button', { name: WALK_COPY.undo }).click()
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 3')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('3 things so far')
    await expect(sheet.locator('.fp-row-title', { hasText: /^Lamp$/ })).toBeVisible()
    await expect(page.locator('dialog.fp-menu-layer')).toHaveCount(0)
  })

  test('Rename asks What is it? with Save, and a renamed find is no longer one to check', async ({ page }) => {
    await startArScan(page)
    await place(page, [{ label: 'toy', x: 0.6, y: 1.0, z: -8, confidence: 0.3 }])
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
    await page.locator('#things-btn').click()
    const sheet = thingsSheet(page)
    await sheet.locator('.fp-row.is-check').getByRole('button', { name: WALK_COPY.rename }).click()
    const name = page.locator('dialog.fp-name-sheet[open]:not(.is-closing)')
    await expect(name.locator('.fp-sheet-title')).toHaveText(WALK_COPY.whatIsIt)
    const field = name.getByRole('textbox', { name: WALK_COPY.whatIsIt })
    await expect(field).toHaveValue('Toy')
    await field.fill('Toy box')
    await shot(page, 'A13-rename')
    await name.getByRole('button', { name: WALK_COPY.save }).click()
    await expect(name).toHaveCount(0)
    await expect(sheet.locator('.fp-row.is-check')).toHaveCount(0)
    await expect(sheet.locator('.fp-row-title', { hasText: /^Toy box$/ })).toBeVisible()
  })

  test('a count bubble opens the Things sheet on the things it stands for', async ({ page }) => {
    await startArScan(page)
    // Six jars on a shelf, close enough that their dots merge, and a lamp apart from them.
    await place(page, [
      ...Array.from({ length: 6 }, (_, i) => ({ label: `jar ${i + 1}`, x: 0.5 + (i % 3) * 0.04, y: 1.0 + Math.floor(i / 3) * 0.04, z: -8 })),
      { label: 'lamp', x: -1.2, y: 1.3, z: -8 },
    ])
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 7')
    const bubble = page.locator('#camera-hud .fp-ar[data-keys] .fp-ar-count').first()
    await expect(bubble).toBeVisible({ timeout: 5_000 })
    const count = Number((await bubble.textContent())?.trim())
    expect(count).toBeGreaterThan(1)
    await shot(page, 'A12-bubble')
    await bubble.click()
    const sheet = thingsSheet(page)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(`${count} things here`)
    await expect(sheet.locator('.fp-row-title', { hasText: /^Jar / })).toHaveCount(count)
    await expect(sheet.locator('.fp-row-title', { hasText: /^Lamp$/ })).toHaveCount(0)
  })

  test('Add a thing says the miss on the plate when the tap finds no surface, and keeps aiming', async ({ page }) => {
    await startArScan(page)
    await openScanMore(page)
    await moreSheet(page).locator('#add-thing-btn').click()
    const hud = page.locator('#camera-hud')
    await expect(hud).toHaveClass(/is-adding/)
    await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
    // The mock answers every tap with a surface; this one finds none.
    await page.evaluate(() => {
      const xr8 = (window as unknown as { XR8: { XrController: { hitTest: () => unknown[] } } }).XR8
      xr8.XrController.hitTest = () => []
    })
    const box = (await page.locator('#camerafeed').boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.6)
    await expect(hud.locator('.fp-coach-line')).toHaveText(WALK_COPY.miss, { timeout: 15_000 })
    await expect(hud).toHaveClass(/is-adding/)
    await expect(page.locator('dialog.fp-name-sheet[open]')).toHaveCount(0)
    await shot(page, 'A13-add-a-thing-miss')
    await hud.locator('.fp-cam-cancel').click()
    await expect(hud).not.toHaveClass(/is-adding/)
  })

  test('Add a thing aims, Cancel ends it, and a tap on a surface asks What is it? and adds the thing with Undo', async ({ page }) => {
    await startArScan(page)
    await openScanMore(page)
    await moreSheet(page).locator('#add-thing-btn').click()
    await expect(moreSheet(page)).toHaveCount(0)
    const hud = page.locator('#camera-hud')
    await expect(hud).toHaveClass(/is-adding/)
    await expect(hud.locator('.fp-coach-line')).toHaveText(WALK_COPY.plate)
    await expect(hud.locator('.fp-cam-aim')).toBeVisible()
    await shot(page, 'A13-add-a-thing')
    await hud.locator('.fp-cam-cancel').click()
    await expect(hud).not.toHaveClass(/is-adding/)

    // Hold the scripted camera still, so the tap's burst of hit tests reads one spot.
    await page.evaluate(() => (window as unknown as Record<string, { freezeAt(n: number): number }>)['XR8'].freezeAt(300))
    await openScanMore(page)
    await moreSheet(page).locator('#add-thing-btn').click()
    await expect(hud).toHaveClass(/is-adding/)
    // More is a modal dialog until it has fallen away: a tap before then lands on it, not on the camera.
    await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
    const canvas = page.locator('#camerafeed')
    const box = (await canvas.boundingBox())!
    // A touch, as on the phone: with touch emulated, a mouse click's pointer event is a touch one, which is left to
    // touchstart (src/ui/add-tag.ts), and touchstart never fires for it.
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.6)
    const name = page.locator('dialog.fp-name-sheet[open]')
    await expect(name).toBeVisible({ timeout: 15_000 })
    await expect(name.locator('.fp-sheet-title')).toHaveText(WALK_COPY.whatIsIt)
    const field = name.getByRole('textbox', { name: WALK_COPY.whatIsIt })
    await expect(field).toHaveAttribute('placeholder', WALK_COPY.nameIt)
    await field.fill('so')
    await expect(name.locator('.fp-chip').first()).toHaveText(/^So/)
    await shot(page, 'A13-what-is-it')
    await field.fill('Toy box')
    await name.getByRole('button', { name: WALK_COPY.add }).click()
    await expect(toast(page)).toContainText('Toy box added.')
    await expect(hud).not.toHaveClass(/is-adding/)
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
    await toast(page).getByRole('button', { name: WALK_COPY.undo }).click()
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 0')
  })

  test('More holds the walk\'s rows; Pause photos shows its pill, and Photos for 3D asks A04\'s question first', async ({ page }) => {
    await page.addInitScript(() => localStorage.removeItem('companion-scan-keyframe-consent'))
    await startArScan(page)
    await openScanMore(page)
    const more = moreSheet(page)
    await expect(more.locator('.fp-sheet-title')).toHaveText(WALK_COPY.more)
    await expect(more.locator('.fp-row-title')).toHaveText([WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.tips])
    await expect(more.locator('#person-capture-btn')).toHaveCount(0)
    await expect(more).toContainText(WALK_COPY.offForWalk)
    await expect(more.locator('#discard-scan-btn')).toHaveText(WALK_COPY.discard)
    await shot(page, 'A14-more-during-walk')

    await more.locator('#pause-photos-btn').click()
    await expect(more.locator('#pause-photos-btn')).toHaveAttribute('aria-checked', 'true')
    await more.locator('.fp-sheet-close').click()
    await expect(page.locator('#camera-hud .fp-cam-paused')).toBeVisible()
    await expect(page.locator('#camera-hud .fp-cam-paused')).toHaveText(WALK_COPY.photosPaused)
    await openScanMore(page)
    await moreSheet(page).locator('#pause-photos-btn').click()
    await expect(page.locator('#camera-hud .fp-cam-paused')).toBeHidden()

    await moreSheet(page).locator('#stream-btn').click()
    const ask = page.locator('dialog:has(#keyframe-consent-allow)')
    await expect(ask.locator('h2')).toHaveText('Send photos for 3D?')
    await expect(ask.locator('#keyframe-consent-allow')).toHaveText('Send photos for 3D')
    await expect(ask.locator('#keyframe-consent-decline')).toHaveText('Not now')
    await ask.locator('#keyframe-consent-decline').click()
    await expect(moreSheet(page).locator('#stream-btn')).toHaveAttribute('aria-checked', 'false')
  })

  test('Discard scan asks first, with Keep scanning in focus, and keeps the walk on a no', async ({ page }) => {
    await startArScan(page)
    await openScanMore(page)
    await moreSheet(page).locator('#discard-scan-btn').click()
    const confirm = page.locator('dialog.fp-confirm[open]')
    await expect(confirm.locator('.fp-sheet-title')).toHaveText(WALK_COPY.discardTitle)
    // Nothing was found and no photo for 3D was sent, so it names neither (#959).
    await expect(confirm.locator('.fp-confirm-body')).toHaveText('The walk is deleted from this phone.')
    await expect(confirm.getByRole('button', { name: WALK_COPY.keepScanning })).toBeFocused()
    await shot(page, 'A14c2-discard-this-scan')
    await confirm.getByRole('button', { name: WALK_COPY.keepScanning }).click()
    await expect(page.locator('#camera-hud')).toBeVisible()

    await openScanMore(page)
    await moreSheet(page).locator('#discard-scan-btn').click()
    await page.locator('dialog.fp-confirm[open]').getByRole('button', { name: WALK_COPY.discard }).click()
    // The walk is gone and the page is back on Home.
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
  })

  test('Back during a walk asks Leave this scan?, and Keep scanning leaves the walk running', async ({ page }) => {
    await startArScan(page)
    await page.goBack()
    const leave = page.locator('dialog.fp-leave-sheet[open]')
    await expect(leave.locator('.fp-sheet-title')).toHaveText(WALK_COPY.leaveTitle)
    await expect(leave).toContainText(WALK_COPY.leaveBody)
    await expect(leave.getByRole('button', { name: WALK_COPY.keepScanning })).toBeFocused()
    await shot(page, 'A14c1-leave-this-scan')
    await leave.getByRole('button', { name: WALK_COPY.keepScanning }).click()
    await expect(leave).toHaveCount(0)
    await expect(page.locator('#camera-hud')).toBeVisible()
    // Back again asks again: the layer stays under the walk.
    await page.goBack()
    await expect(page.locator('dialog.fp-leave-sheet[open]')).toBeVisible()
  })
})
