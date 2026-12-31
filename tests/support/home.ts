import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Opens Your places from Home's place name and returns the sheet.
 *
 * Home draws the place name, chevron and all, in section 0, but the switcher behind it is only made in section 1,
 * once the stores are open (`homeScreen` in src/main.ts). A tap before that is kept and opens the switcher then
 * (`switcherOwed`). The line under the name ("No rooms yet") is drawn by the switcher's own first render, so waiting
 * for it opens the sheet on a page that has read its places. A server with several places and none chosen has Choose a
 * place there instead, with no line.
 */
export async function openYourPlaces(page: Page, timeout = 30_000): Promise<Locator> {
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout })
  await expect(page.locator('#home-place-meta, #home-place-name:text-is("Choose a place")').filter({ visible: true }).first()).toBeVisible({ timeout })
  await page.locator('#start-screen .fp-place-switch').click()
  const places = page.getByRole('dialog', { name: 'Your places' })
  await expect(places).toBeVisible({ timeout })
  return places
}

/** Presses one of Home's ways to scan: the bar's own, or the one under More ways to scan. */
export async function pressWay(page: Page, way: string, options: { timeout?: number } = {}): Promise<void> {
  const button = page.locator(`#home-way-${way}`)
  const more = page.locator('#home-ways-more')
  await more.waitFor({ timeout: options.timeout ?? 30_000 })
  if (!await button.isVisible()) await more.click()
  await button.click()
}
