/**
 * Going to one of the editor's lists and panels, for the specs that open the editor: the left panel's Rooms, Things,
 * Scans, Photos and Notes, and the right panel's Project, Layers and Edit. It opens the panel first when it is closed.
 *
 * Scans belong to a room, so their list is there once a room is open. `room` names it. With none, the first room in the
 * list that has a scan is opened, which in a place with no rooms is the last row, No room set.
 */
import { expect, type Page } from '@playwright/test'

export type LeftList = 'rooms' | 'things' | 'scans' | 'photos' | 'notes'
export type RightTab = 'world' | 'layers' | 'edit'

const RIGHT_TABS: ReadonlySet<string> = new Set<RightTab>(['world', 'layers', 'edit'])

const collapsed = (page: Page, panel: string): Promise<boolean> =>
  page.locator(panel).evaluate((element) => element.classList.contains('collapsed'))

/** Opens the left panel when it is the rail, or a sheet that is down. */
export async function openLeftPanel(page: Page): Promise<void> {
  if (!await collapsed(page, '#sidebar')) return
  if (await page.locator('#sidebar-reopen-tab').isVisible() && !await collapsed(page, '#details-drawer'))
    await page.locator('#details-collapse-btn').click()
  await page.locator('#btn-panel:visible, #sidebar-reopen-tab:visible').first().click()
  await expect(page.locator('#sidebar')).not.toHaveClass(/collapsed/)
}

/** A panel opened from the rail closes as you go to a room or back. This opens it again the same way. */
async function openRailAgain(page: Page): Promise<void> {
  if (await collapsed(page, '#sidebar')) await page.locator('#home-rail button:visible, #sidebar-reopen-tab:visible').first().click()
}

export async function openRightPanel(page: Page): Promise<void> {
  if (await collapsed(page, '#details-drawer')) {
    // The mobile sheets occupy the same space. Close the front one by its own control first.
    if (await page.locator('#sidebar-close').isVisible() && !await collapsed(page, '#sidebar'))
      await page.locator('#sidebar-close').click()
    await page.locator('#details-reopen-tab').click()
  }
  await expect(page.locator('#details-drawer')).not.toHaveClass(/collapsed/)
}

/** Goes to a room from the list, by its name, or to the first with a scan. */
export async function openRoom(page: Page, room?: string): Promise<void> {
  await openLeftPanel(page)
  const home = page.locator('#home-here button').first()
  if (await home.isVisible()) await home.click()
  await openRailAgain(page)
  await page.locator('#sidebar-tabs [data-tab="rooms"]').click()
  const rows = page.locator('#rooms-list .ed-row')
  const row = room ? rows.filter({ hasText: room }) : rows.filter({ hasNotText: 'No scan yet.' })
  await row.first().locator('.ed-row-main').click({ timeout: 30_000 })
  await openRailAgain(page)
  await expect(page.locator('#sidebar-tabs [data-tab="scans"]')).toBeVisible()
}

export async function openEditorTab(page: Page, name: LeftList | RightTab, { room }: { room?: string } = {}): Promise<void> {
  if (RIGHT_TABS.has(name)) {
    await openRightPanel(page)
    await page.locator(`#details-tabs [data-tab="${name}"]`).click()
    return
  }
  await openLeftPanel(page)
  const tab = page.locator(`#sidebar-tabs [data-tab="${name}"]`)
  if (room || (name === 'scans' && !await tab.isVisible())) await openRoom(page, room)
  // A room has no Rooms tab: the way back to the home is above its name.
  else if (name === 'rooms' && !await tab.isVisible()) await page.locator('#home-here button').first().click()
  await openRailAgain(page)
  await tab.click()
}
