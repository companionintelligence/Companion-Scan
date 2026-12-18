/**
 * Finish during a walk (wave 29's 0009, the design's A15 and A17): the sheet Finish opens over the camera, and Save room
 * on it. Specs that used to answer "Stop scanning?" end a walk through these.
 */
import { expect, type Locator, type Page } from '@playwright/test'

/** The Finish sheet while it is up (a closing sheet keeps `[open]` with `.is-closing`). */
export function finishSheet(page: Page): Locator {
  return page.locator('dialog.fp-finish-sheet[open]:not(.is-closing)')
}

/** Taps Finish on the camera and waits for its sheet. */
export async function openFinish(page: Page): Promise<Locator> {
  await page.locator('#stop-scan-btn').click()
  const sheet = finishSheet(page)
  await expect(sheet).toBeVisible()
  return sheet
}

/**
 * Finish, then save the room or object, typing `name` into its field first when given. Save now stands in while
 * photos are still being read. Resolves once the save has begun; the sheet then shows A17.
 */
export async function saveWalk(page: Page, options: { name?: string } = {}): Promise<Locator> {
  const sheet = await openFinish(page)
  if (options.name !== undefined) await sheet.getByLabel(/^(Room|Object) name$/).fill(options.name)
  await saveFrom(sheet)
  return sheet
}

/** Save the room or object (or Save now) on a Finish sheet already up. */
export async function saveFrom(sheet: Locator): Promise<void> {
  await sheet.locator('.fp-finish-actions').getByRole('button', { name: /^Save (room|object|now)$/ }).first().click()
}

/** Keep scanning: the sheet closes and the walk goes on. */
export async function keepScanning(page: Page): Promise<void> {
  const sheet = finishSheet(page)
  await sheet.getByRole('button', { name: 'Keep scanning', exact: true }).click()
  await expect(sheet).toHaveCount(0)
}
