/** The capture bar's More sheet, where the less used scan controls live. */
import type { Page } from '@playwright/test'

/** Open the More sheet if it is closed, so a control in it can be clicked. */
export async function openScanMore(page: Page): Promise<void> {
  const button = page.locator('#scan-more-btn')
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
}
