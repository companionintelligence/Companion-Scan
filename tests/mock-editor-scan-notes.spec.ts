/**
 * With a whole scan selected, the Edit tab says where tags and notes belong, and Save Tags never claims to have saved
 * when it had nothing to save.
 *
 * The editor selects a whole scan by itself when a Place opens. Its Edit tab offered the tag chips and the notes box,
 * and both dropped what was entered: a scan holds no tag or note of its own. Save Tags then answered "Saved".
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-scan-notes
 */
import { test, expect, type Page } from '@playwright/test'
import { TINY_SLUG, mockTinyPlace, openTinyPlace, tinyPlaceLoaded, type TinyPlace } from './support/tiny-place'

test.use({ serviceWorkers: 'block' })

const KITCHEN = { id: 'kitchen', name: 'Kitchen', capturedAt: '2026-11-01T10:00:00.000Z' }

async function openWithScanSelected(page: Page): Promise<TinyPlace> {
  const place = await mockTinyPlace(page, [KITCHEN])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await page.click('.sidebar-tab[data-tab="edit"]')
  await expect(page.locator('#edit-obj-name')).toHaveText('Kitchen')
  return place
}

/** Pick the scan's first mesh, an object that can carry a note. */
async function pickObject(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('kitchen'))
  await expect(page.locator('#edit-notes')).toBeVisible()
}

test('a whole scan takes no tag or note, and says where they go', async ({ page }) => {
  const place = await openWithScanSelected(page)
  await expect(page.locator('#edit-notes')).toBeHidden()
  await expect(page.locator('#edit-save-notes')).toBeHidden()
  await expect(page.locator('#tag-grid')).toBeHidden()
  await expect(page.locator('#edit-clear-tag')).toBeHidden()
  await expect(page.locator('#edit-scan-notes-hint')).toContainText('Tags and notes belong to objects')

  await page.click('#edit-write-review-note')
  await expect(page.locator('#review-comment-input')).toBeFocused()
  await expect(page.locator('#review-comments-scope')).toHaveText('Kitchen')
  await page.locator('#review-comment-input').fill('Check the window seal.')
  await page.click('#review-comment-submit')
  await expect.poll(() => place.comments).toEqual([{ body: 'Check the window seal.', scanId: 'kitchen' }])
  expect(place.patches).toEqual([])
})

test('the review-note button reaches the box on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockTinyPlace(page, [KITCHEN])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  // A phone shows one sheet at a time, so the open one is shut and the tabs brought back before Edit is tapped.
  const collapsed = (id: string) => page.locator(id).evaluate((el) => el.classList.contains('collapsed'))
  if (!(await collapsed('#details-drawer'))) await page.click('#details-collapse-btn')
  if (await collapsed('#sidebar')) await page.click('#sidebar-reopen-tab')
  await page.click('.sidebar-tab[data-tab="edit"]')
  await page.click('#edit-write-review-note')
  await expect(page.locator('#review-comment-input')).toBeFocused()
  await expect(page.locator('#review-comment-input')).toBeInViewport()
})

test('an object in the scan still takes a note', async ({ page }) => {
  const place = await openWithScanSelected(page)
  await pickObject(page)
  await expect(page.locator('#edit-scan-notes-hint')).toBeHidden()
  await expect(page.locator('#tag-grid')).toBeVisible()
  await page.fill('#edit-notes', 'By the window.')
  await page.click('#edit-save-notes')
  await expect.poll(() => place.patches.length).toBe(1)
  await expect(page.locator('#edit-save-status')).toHaveText('Saved')
})

test('Save Tags says there is nothing to save, and posts nothing', async ({ page }) => {
  const place = await openWithScanSelected(page)
  await page.click('#btn-flush-tags')
  await expect(page.locator('#btn-flush-tags')).toHaveText('Nothing to save')
  expect(place.patches).toEqual([])
  await expect(page.locator('#edit-save-status')).toBeEmpty()
})

test('Save Tags still sends a note that did not reach the server', async ({ page }) => {
  const place = await openWithScanSelected(page)
  let failures = 1
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/patches(\\?.*)?$`), (route) => {
    if (route.request().method() === 'POST' && failures-- > 0) return route.fulfill({ status: 503, contentType: 'text/plain', body: 'down' })
    return route.fallback()
  })
  await pickObject(page)
  await page.fill('#edit-notes', 'By the window.')
  await page.click('#edit-save-notes')
  await expect(page.locator('#edit-save-status')).toHaveText('Not saved. Save again to retry.')

  await page.click('#btn-flush-tags')
  await expect(page.locator('#btn-flush-tags')).toHaveText('Saved')
  expect(place.patches).toHaveLength(1)
})
