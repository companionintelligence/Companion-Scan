/**
 * A scan has a name and notes of its own, and a thing in it a note of its own: each is kept where it was written, and
 * Save Tags never claims to have saved when it had nothing to save.
 *
 * The editor selects a whole scan by itself when a Place opens. It used to offer the tag chips and the notes box for it,
 * and both dropped what was entered. Save Tags then answered "Saved".
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-scan-notes
 */
import { test, expect, type Page } from '@playwright/test'
import { TINY_SLUG, mockTinyPlace, openTinyPlace, tinyPlaceLoaded, type TinyPlace } from './support/tiny-place'
import { openEditorTab, openScanPanel } from './support/editor-page'

test.use({ serviceWorkers: 'block' })

const KITCHEN = { id: 'kitchen', name: 'Kitchen', capturedAt: '2026-11-01T10:00:00.000Z' }

async function openKitchen(page: Page): Promise<TinyPlace> {
  const place = await mockTinyPlace(page, [KITCHEN])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  return place
}

/** Pick the scan's first mesh, an object that can carry a note. */
async function pickObject(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('kitchen'))
  await expect(page.locator('#picked-thing')).toBeVisible()
}

async function writeNote(page: Page, note: string): Promise<void> {
  await page.click('#thing-add-note')
  await page.fill('#edit-notes', note)
  await page.click('#edit-save-notes')
}

test('a whole scan has its name and notes, and no tag or note of a thing', async ({ page }) => {
  const place = await openKitchen(page)
  await openScanPanel(page)
  await expect(page.locator('#thing-add-note')).toHaveCount(0)
  await expect(page.locator('#tag-grid')).toBeHidden()
  await page.click('#scan-details')
  await expect(page.locator('#scan-details-form').getByLabel('Notes')).toBeVisible()
  expect(place.patches).toEqual([])
})

test('a note in the Notes list is about the place, whatever is picked', async ({ page }) => {
  const place = await openKitchen(page)
  await openScanPanel(page)
  await page.locator('#home-here button').first().click()
  await openEditorTab(page, 'notes')
  await page.locator('#review-comment-input').fill('Check the window seal.')
  await page.click('#review-comment-submit')
  await expect.poll(() => place.comments).toEqual([{ body: 'Check the window seal.' }])
})

test('a thing in the scan takes a note, and its panel says it', async ({ page }) => {
  const place = await openKitchen(page)
  await pickObject(page)
  await expect(page.locator('#edit-notes')).toBeHidden()
  await writeNote(page, 'By the window.')
  await expect.poll(() => place.patches.length).toBe(1)
  await expect(page.locator('#edit-save-status')).toHaveText('Saved')
  await expect(page.locator('#picked-thing .ed-facts')).toContainText('By the window.')
  await expect(page.locator('#thing-add-note')).toHaveText('Change')
})

test('Save Tags says there is nothing to save, and posts nothing', async ({ page }) => {
  const place = await openKitchen(page)
  await page.click('#btn-flush-tags')
  await expect(page.locator('#btn-flush-tags')).toHaveText('Nothing to save')
  expect(place.patches).toEqual([])
  await expect(page.locator('#edit-save-status')).toBeEmpty()
})

test('Save Tags still sends a note that did not reach the server', async ({ page }) => {
  const place = await openKitchen(page)
  let failures = 1
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/patches(\\?.*)?$`), (route) => {
    if (route.request().method() === 'POST' && failures-- > 0) return route.fulfill({ status: 503, contentType: 'text/plain', body: 'down' })
    return route.fallback()
  })
  await pickObject(page)
  await writeNote(page, 'By the window.')
  await expect(page.locator('#edit-save-status')).toHaveText('Not saved. Save again to retry.')

  await page.click('#btn-flush-tags')
  await expect(page.locator('#btn-flush-tags')).toHaveText('Saved')
  expect(place.patches).toHaveLength(1)
})
