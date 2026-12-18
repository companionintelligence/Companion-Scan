/**
 * The editor's top bar on a phone (docs/factory/31-editor-opening/0002). The place's name has the row and Find is an icon
 * beside More and Share. Used, the search takes the whole bar with Cancel beside it and keeps it while words are in it.
 * Cancel empties it and brings the name back. A computer's bar doesn't change.
 *
 *   VITE_URL=https://localhost:5232 npx playwright test --project=chromium-mock mock-editor-phone-search
 */
import { test, expect, type Page } from '@playwright/test'
import { openSampleHome, sampleHome, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

const PHONE = { width: 390, height: 844 }
const box = async (page: Page, selector: string) => {
  const rect = await page.locator(selector).boundingBox()
  return rect && { x: Math.round(rect.x), width: Math.round(rect.width) }
}

test.describe('the top bar on a phone', () => {
  test.setTimeout(120_000)
  test.use({ viewport: PHONE })

  test("the place's name has the row and Find is an icon", async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const find = await box(page, '#find-box')
    expect(find?.width).toBe(44)
    await expect(page.locator('#find-thing')).toHaveCSS('opacity', '0')
    await expect(page.locator('#find-cancel')).toBeHidden()
    // The name runs up to Find, More and Share.
    const place = await box(page, '#bar-place')
    expect(place!.x + place!.width).toBeLessThanOrEqual(find!.x)
    expect(place!.width).toBeGreaterThan(PHONE.width / 2)
  })

  test('a long name ends in an ellipsis and leaves Find, More and Share on the screen', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    // Only the bar's layout is asked about here, so the name is put straight into the bar.
    await page.locator('#toolbar-project-name').evaluate((name) => { name.textContent = "Grandma and Grandpa's lake house by the old mill road" })
    const name = await page.locator('#toolbar-project-name').evaluate((one) => ({ shown: one.clientWidth, all: one.scrollWidth }))
    expect(name.shown).toBeLessThan(name.all)
    for (const id of ['#find-box', '#rest-menu', '#btn-share']) {
      const rect = await box(page, id)
      expect(rect!.x + rect!.width, `${id} ends on the screen`).toBeLessThanOrEqual(PHONE.width)
    }
  })

  test('a tap on Find gives the search the whole bar, and Cancel puts the name back', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#find-box .ed-find').tap().catch(() => page.locator('#find-box .ed-find').click())
    await expect(page.locator('#find-thing')).toBeFocused()
    await expect(page.locator('#find-cancel')).toBeVisible()
    const bar = await box(page, '#top-toolbar')
    const used = await box(page, '#find-box')
    expect(used!.width).toBeGreaterThan(bar!.width - 40)
    await page.keyboard.type('lamp')
    await expect(page.locator('#find-results .ed-say')).toHaveText('1 thing called lamp')
    // The answers lie across the phone, clear of its edges, as its other menus do.
    expect(await box(page, '#find-results')).toEqual({ x: 12, width: PHONE.width - 24 })
    // Its answers are read with the keyboard away: the bar stays the search while words are in it.
    await page.locator('#find-thing').blur()
    await expect(page.locator('#find-cancel')).toBeVisible()
    await page.locator('#find-cancel').click()
    await expect(page.locator('#find-thing')).toHaveValue('')
    await expect(page.locator('#find-thing')).not.toBeFocused()
    await expect(page.locator('#find-cancel')).toBeHidden()
    expect((await box(page, '#find-box'))?.width).toBe(44)
  })

  test('Esc empties the box first, then puts the bar back', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#find-box .ed-find').click()
    await page.keyboard.type('sofa')
    await page.keyboard.press('Escape')
    await expect(page.locator('#find-thing')).toHaveValue('')
    await expect(page.locator('#find-cancel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('#find-cancel')).toBeHidden()
  })
})

test.describe("a computer's top bar", () => {
  test.setTimeout(120_000)

  for (const viewport of WINDOWS) {
    test(`is as it was at ${viewport.width} x ${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await sampleHome(page)
      await openSampleHome(page)
      await expect(page.locator('#find-thing')).toHaveCSS('opacity', '1')
      expect((await box(page, '#find-box'))!.width).toBeGreaterThan(200)
      await page.locator('#find-thing').fill('lamp')
      await expect(page.locator('#find-cancel')).toBeHidden()
    })
  }
})
