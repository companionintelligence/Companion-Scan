/**
 * Going to one of the editor's lists and pages, for the specs that open the editor: the left panel's Rooms, Things,
 * Scans, Photos and Notes and what the right panel says of a thing, a scan or the place. It opens the panel first when it
 * is closed.
 *
 * Scans belong to a room, so their list is there once a room is open. `room` names it. With none, the first room in the
 * list that has a scan is opened, which in a place with no rooms is the last row, No room set.
 */
import { expect, type Locator, type Page } from '@playwright/test'

export type LeftList = 'rooms' | 'things' | 'scans' | 'photos' | 'notes'

const collapsed = (page: Page, panel: string): Promise<boolean> =>
  page.locator(panel).evaluate((element) => element.classList.contains('collapsed'))

/** Opens the left panel when it is the rail, or a sheet that is down. */
export async function openLeftPanel(page: Page): Promise<void> {
  // The boot HTML has a collapsed placeholder even when a desktop will start
  // open. Wait for createEditorPanels' first draw before deciding to toggle,
  // or its real Hide panel button can close the drawer between these reads.
  await page.locator('#sidebar-grip[aria-valuenow]').waitFor({ state: 'attached' })
  if (!await collapsed(page, '#sidebar')) return
  if (await page.locator('#sidebar-reopen-tab').isVisible() && !await collapsed(page, '#details-drawer'))
    await page.locator('#details-collapse-btn').click()
  await page.locator('#btn-panel:visible, #sidebar-reopen-tab:visible').first().click()
  await expect(page.locator('#sidebar')).not.toHaveClass(/collapsed/)
}

/** A panel opened from the rail closes as you go to a room or back. This opens it again the same way. */
async function openRailAgain(page: Page): Promise<void> {
  if (await collapsed(page, '#sidebar')) await page.locator('#home-rail [data-rail="rooms"]:visible, #sidebar-reopen-tab:visible').first().click()
}

/** Ask Companion's page of the left panel. */
export const askPage = (page: Page): Locator => page.getByRole('tabpanel', { name: 'Ask Companion' })

/** Opens it as a person would: its tab, or with the panel closed the rail's first button, or the bar's on a phone. */
export async function openAsk(page: Page): Promise<Locator> {
  await page.locator('#tab-btn-ask:visible, #home-rail [data-rail="ask"]:visible, #editor-companion button:visible').first().click()
  const chat = askPage(page)
  await expect(chat.getByRole('textbox', { name: 'Question' })).toBeEnabled()
  return chat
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
  // The rows that stand in for the rooms until the place is read open nothing.
  const rows = page.locator('#rooms-list .ed-row[data-room]')
  const row = room ? rows.filter({ hasText: room }) : rows.filter({ hasNotText: 'No scan yet.' })
  await row.first().locator('.ed-row-main').click({ timeout: 30_000 })
  await openRailAgain(page)
  await expect(page.locator('#sidebar-tabs [data-tab="scans"]')).toBeVisible()
}

export async function openEditorTab(page: Page, name: LeftList, { room }: { room?: string } = {}): Promise<void> {
  await openLeftPanel(page)
  const tab = page.locator(`#sidebar-tabs [data-tab="${name}"]`)
  if (room || (name === 'scans' && !await tab.isVisible())) await openRoom(page, room)
  // A room has no Rooms tab: the way back to the home is above its name.
  else if (name === 'rooms' && !await tab.isVisible()) await page.locator('#home-here button').first().click()
  await openRailAgain(page)
  await tab.click()
}

/** Opens folds that are closed, as a person would one by one: the named ones, or each under `root`. */
export const unfold = (page: Page, root: string, folds: readonly string[] | 'all' = 'all'): Promise<void> =>
  page.locator(root).evaluate((element, wanted) => {
    for (const fold of element.querySelectorAll('details')) if (wanted === 'all' || wanted.includes(fold.id)) fold.open = true
  }, folds)

/** What the right panel says of a scan, with Download and Advanced open: the scan picked already, or the first of a room's. */
export async function openScanPanel(page: Page, { room }: { room?: string } = {}): Promise<void> {
  const panel = page.locator('#picked-scan')
  if (room || !await panel.isVisible()) {
    await openEditorTab(page, 'scans', room ? { room } : {})
    const picked = page.locator('.scan-item.active:visible')
    await (await picked.count() > 0 ? picked : page.locator('.scan-item:visible')).first().locator('.scan-name').click()
  }
  await expect(panel).toBeVisible()
  await unfold(page, '#picked-scan', ['scan-download', 'scan-advanced'])
}

/** What the right panel says of a thing picked in the list of things. On a phone its sheet is brought up. */
export async function openThingPanel(page: Page, name: string, { room }: { room?: string } = {}): Promise<void> {
  await openEditorTab(page, 'things', room ? { room } : {})
  await page.locator('#things-list .ed-row-main', { hasText: name }).first().click()
  await showThingPanel(page)
}

/** The same for a thing that is picked already. */
export async function showThingPanel(page: Page): Promise<void> {
  if (await page.locator('#details-reopen-tab').isVisible()) await openRightPanel(page)
  await expect(page.locator('#picked-thing')).toBeVisible()
}

/** Renames the picked thing with the button at the foot of its panel. */
export async function renamePicked(page: Page, name: string): Promise<void> {
  await page.locator('#thing-rename').click()
  const ask = page.getByRole('dialog', { name: 'Rename' })
  await ask.getByLabel('Name').fill(name)
  await ask.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(ask).toBeHidden()
}

/** The place's settings, from its name in the top bar, with each of them open. */
export async function openPlaceSettings(page: Page): Promise<void> {
  if (!await page.locator('#picked-place').isVisible()) {
    await page.locator('#place-menu > summary').click()
    await page.locator('#place-menu-settings').click()
  }
  await expect(page.locator('#picked-place')).toBeVisible()
  await unfold(page, '#picked-place')
}

/** Show, beside the tools, with More layers and its other parts open. `closeShow` puts it away: it lies over the view. */
export async function openShow(page: Page): Promise<void> {
  const menu = page.locator('#show-menu')
  if (!await menu.evaluate((element) => (element as HTMLDetailsElement).open)) await menu.locator('> summary').click()
  await expect(menu).toHaveJSProperty('open', true)
  await unfold(page, '#show-menu')
  // The browser opens <details> before its toggle handler draws the switches.
  // An empty list also writes a key. Wait for that first paint before reading any values.
  await expect(menu.locator('#show-ticks')).toHaveAttribute('data-of', /.+/)
}

export async function closeShow(page: Page): Promise<void> {
  await page.locator('#show-menu > summary').click()
  await expect(page.locator('#show-menu')).toHaveJSProperty('open', false)
}

/** One switch of Show, by the name it has in the code (`ShowKey`, src/viewer/show-menu.ts). */
export const showSwitch = (page: Page, key: string) => page.locator(`#show-menu [data-show="${key}"]`)
