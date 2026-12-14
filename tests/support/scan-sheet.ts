/** The scan sheet (Objects, Export, Settings). */
import type { Page } from '@playwright/test'

export type ScanSheetTab = 'objects' | 'save' | 'settings'

/**
 * Open the scan sheet if it is closed, and show one of its tabs. It has no button during a walk on the phone since the
 * rail went (wave 29's 0008), until the Finish sheet and the Room page (0009, 0011): the dev build's hook opens it.
 */
export async function openScanSheet(page: Page, tab: ScanSheetTab = 'objects'): Promise<void> {
  const open = await page.locator('#side-panel').evaluate((el) => el.classList.contains('open'))
  if (!open) {
    // The hooks are installed partway through boot.
    await page.waitForFunction(() => typeof (window as unknown as { __playwright_hooks?: { openPanel?: unknown } }).__playwright_hooks?.openPanel === 'function')
    await page.evaluate((which) => (window as unknown as { __playwright_hooks: { openPanel(tab: string): void } }).__playwright_hooks.openPanel(which), tab)
  }
  await page.locator(`#panel-tab-${tab}`).click()
}
