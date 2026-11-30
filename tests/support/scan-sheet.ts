/** The scan sheet (Objects, Export, Settings). */
import type { Page } from '@playwright/test'

export type ScanSheetTab = 'objects' | 'save' | 'settings'

/** Open the scan sheet if it is closed, and show one of its tabs. */
export async function openScanSheet(page: Page, tab: ScanSheetTab = 'objects'): Promise<void> {
  const open = await page.locator('#side-panel').evaluate((el) => el.classList.contains('open'))
  if (!open) await page.locator('#panel-toggle').click()
  await page.locator(`#panel-tab-${tab}`).click()
}
