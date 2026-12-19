import { expect, test, type Page } from '@playwright/test'
import { openLeftPanel, openRoom } from './editor-page'

/** Read the flag from the served build. A closed Add a room popover also hides
 * the button on an enabled build, so visibility alone cannot select the tests. */
export async function liveFeedEnabled(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    // @ts-expect-error Browser URL resolved by the Vite test server.
    const feature = await import('/src/rtc/feature.ts')
    return feature.WEBRTC_LIVE_ENABLED === true
  })
}

export async function skipUnlessLiveFeed(page: Page): Promise<void> {
  await page.goto('/404.html')
  test.skip(!await liveFeedEnabled(page), 'Enable VITE_ENABLE_WEBRTC_LIVE=true for live feed tests')
}

export async function openLiveMenu(page: Page): Promise<void> {
  await openLeftPanel(page)
  // In a Place, Add a room asks for a new name. Open an existing scan
  // instead. The RTC relay specs use empty worlds without a Place.
  if (await page.locator('#rooms-list .ed-row-main').first().isVisible()) {
    await openRoom(page)
    await page.locator('#home-here button', { hasText: 'More' }).click()
    await page.locator('#home-more button', { hasText: 'Scan again' }).click()
  } else {
    await page.locator('#btn-add-room').click()
  }
  await expect(page.locator('#add-room')).toBeVisible()
}
