/** Script only the reply and the sightings. Drive the actual scanner, AR marks, and sheet. */
import { test, expect, type Page } from '@playwright/test'
import { startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block', viewport: { width: 411, height: 915 }, isMobile: true, hasTouch: true })
test.beforeEach(withoutSavedPlaces)

async function place(page: Page, confidence: number, crowd = false) {
  await page.evaluate(({ confidence, crowd }) => {
    type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, captureIndex?: number }>): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
      { label: 'chair', x: 0, y: 1.3, z: -8, confidence, captureIndex: confidence < .5 ? 1 : 2 },
      { label: 'lamp', x: 0, y: crowd ? 1.3 : .5, z: -8 },
    ])
  }, { confidence, crowd })
}

async function ask(page: Page, action: string, crowd = false) {
  let sends = 0
  await page.route(/\/capture\/ask$/, route => {
    sends++
    return route.fulfill({ json: { answer: 'Review the chair.', actions: [{ id: 'guide' }, { id: 'find:chair' }] } })
  })
  await startArScan(page)
  await place(page, .28, crowd)
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await chat.getByRole('button', { name: 'What should I scan next?' }).tap()
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(page.locator('.fp-guide')).toBeHidden()
  await chat.getByRole('button', { name: action }).tap()
  await expect(chat).toBeHidden()
  return () => sends
}

test('guided rescan waits for a fresh sighting, then returns to the camera without sending a turn', async ({ page }) => {
  const sends = await ask(page, 'Guide rescan')
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await expect(guide).toContainText('Try another angle on the chair')
  await expect(page.locator('.fp-ar.is-companion-match[aria-label="chair"] .fp-ar-word')).toHaveText('chair?')
  await expect(page.locator('.fp-ar[aria-label="lamp"]')).not.toHaveClass(/is-companion-match/)
  await page.screenshot({ path: test.info().outputPath('before.png') })
  await place(page, .95)
  await expect(guide).toContainText('Unsure → clearer')
  await page.screenshot({ path: test.info().outputPath('after.png') })
  await guide.getByRole('button', { name: 'Next' }).tap()
  await expect(guide).toContainText('Tiles seen')
  await guide.getByRole('button', { name: 'Dismiss guide' }).tap()
  await expect(guide).toBeHidden()
  await expect(page.locator('.is-companion-match')).toHaveCount(0)
  expect(sends()).toBe(1)
})

test('find highlights a group, then lists only the requested kind', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const sends = await ask(page, 'Find chair', true)
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await expect(guide).toContainText('Tags · 1 → 1')
  await expect(page.locator('.fp-ar.is-companion-match .fp-ar-count')).toHaveText('2')
  await page.screenshot({ path: test.info().outputPath('group.png') })
  await guide.getByRole('button', { name: 'List' }).tap()
  const sheet = page.locator('dialog.fp-things-sheet[open]')
  await expect(sheet).toContainText(/chair/i)
  await expect(sheet).not.toContainText(/lamp/i)
  expect(sends()).toBe(1)
})
