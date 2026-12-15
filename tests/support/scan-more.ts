/** More during the walk (wave 29's A14, src/ui/fp/walk-sheets.ts), where the less used scan controls live. */
import { expect, type Page } from '@playwright/test'

/** Open More if it is shut, so a row in it can be clicked. */
export async function openScanMore(page: Page): Promise<void> {
  // A sheet that is closing keeps [open] while it falls: it is not the one to use.
  const sheet = page.locator('dialog.fp-more-sheet[open]:not(.is-closing)')
  if ((await sheet.count()) === 0) await page.locator('#scan-more-btn').click()
  await expect(sheet).toBeVisible()
}

/**
 * Photos for 3D's switch, `#stream-btn`. It lives in More while More is open and in a hidden holder while it is shut
 * (the headset panel presses it there), so this opens More first.
 */
export async function pressPhotosFor3d(page: Page): Promise<void> {
  await openScanMore(page)
  await page.locator('dialog.fp-more-sheet[open]:not(.is-closing) #stream-btn').click()
}

/** The History drawer. It has no button during a walk until the Room page (0011): the dev build's hook opens it. */
export async function openScanHistory(page: Page): Promise<void> {
  // The hooks are installed partway through boot.
  await page.waitForFunction(() => typeof (window as unknown as { __playwright_hooks?: { openHistory?: unknown } }).__playwright_hooks?.openHistory === 'function')
  await page.evaluate(() => (window as unknown as { __playwright_hooks: { openHistory(): Promise<void> } }).__playwright_hooks.openHistory())
  await expect(page.locator('#history-drawer')).toHaveClass(/open/)
}
