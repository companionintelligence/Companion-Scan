/**
 * Share > Ask an AI from the editor. A browser opens the editor's agents page (agents.html) in a tab of its own, and the
 * editor stays in its tab. The desktop and phone apps have one window: the desktop app opens nothing for window.open
 * and Android loads the page in the editor's place. So there the Ask page opens over the editor, which stays as it was
 * under it, and its Back goes to Share again (#843).
 *
 * The apps are faked before any page script runs, against the stand-in Scan server of ./support/hub-server.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-editor-ask-ai
 */
import { test, expect, type Page } from '@playwright/test'
import { askTitle, SHARE_COPY } from '../src/ui/fp/share-copy'
import { actAsDesktop, actAsPhone, HUB_SLUG, startHubServer, type HubServer } from './support/hub-server'
import { openSampleHome, sampleHome } from './support/sample-home'
import { tinyPlaceLoaded } from './support/tiny-place'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
test.setTimeout(120_000)

async function shot(page: Page, name: string): Promise<void> {
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/${name}.png` })
}

let hub: HubServer | null = null
test.afterEach(async () => {
  await hub?.close()
  hub = null
})

test('in a browser, Ask an AI opens agents.html in a tab of its own and the editor stays in its tab', async ({ page, context }) => {
  await sampleHome(page)
  await openSampleHome(page)
  const editor = page.url()
  await page.locator('#btn-share').click()
  const opened = context.waitForEvent('page')
  await page.locator('#share-ask').click()
  const tab = await opened
  await tab.waitForURL('**/agents.html**')
  expect(new URL(tab.url()).pathname).toBe('/agents.html')
  await expect(page.locator('#ask-page')).toHaveCount(0)
  expect(page.url()).toBe(editor)
})

for (const [app, window] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 412, height: 860 }]] as const) {
  test(`in the ${app} app, Ask an AI opens over the editor, which stays as it was, and its Back goes to Share`, async ({ page, context }) => {
    await page.setViewportSize(window)
    const server = await startHubServer({ admitsPage: app === 'desktop' })
    hub = server
    await (app === 'desktop' ? actAsDesktop : actAsPhone)(page, server)
    const tabs: string[] = []
    context.on('page', (other) => { tabs.push(other.url()) })
    await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
    await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
    await tinyPlaceLoaded(page)
    const editor = page.url()

    await page.locator('#btn-share').click()
    await expect(page.locator('#share-sheet')).toBeVisible()
    // The editor's line says "here" in the apps too, as it does in a browser: the desktop app is not a phone.
    await expect(page.locator('#share-sheet .fp-caution:not(.fp-share-open)')).toHaveText(SHARE_COPY.cantSwitchOffHere)
    const before = server.asked.length
    await page.locator('#share-ask').click()
    const ask = page.locator('#ask-page')
    await expect(ask).toBeVisible()
    await expect(ask.locator('h1')).toHaveText(askTitle('Hub Place'))
    await page.waitForTimeout(400)
    await shot(page, `ask-${app}`)
    expect(page.url(), 'the editor was not left').toBe(editor)
    expect(tabs, 'no other window or tab').toEqual([])
    // It asks about the Place on screen, which the editor opened by its world's name.
    const asked = (): string[] => server.asked.slice(before).map(({ path }) => path).filter((path) => path.startsWith('/worlds/'))
    await expect.poll(asked).toContain(`/worlds/${HUB_SLUG}/share`)
    expect(asked().filter((path) => !path.startsWith(`/worlds/${HUB_SLUG}`))).toEqual([])
    // It is drawn as the scanner draws its pages: over the whole window, on the page's own ground.
    const ground = await ask.evaluate((element) => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return { position: style.position, background: style.backgroundColor, width: box.width, height: box.height }
    })
    expect(ground.position).toBe('fixed')
    expect(ground.background).not.toBe('rgba(0, 0, 0, 0)')
    expect([ground.width, ground.height]).toEqual([window.width, window.height])
    expect(await page.locator('#top-toolbar').evaluate((bar) => bar.closest('[inert]') !== null), 'the editor is behind it').toBe(true)

    await ask.locator('.fp-bar-btn.is-back').click()
    await expect(ask).toHaveCount(0)
    await expect(page.locator('#share-sheet')).toBeVisible()
    await expect(page.locator('.scan-item'), 'the Place is still open').toHaveCount(1)
    expect(await page.locator('#top-toolbar').evaluate((bar) => bar.closest('[inert]') === null), 'the editor takes taps again').toBe(true)
    expect(page.url()).toBe(editor)
  })
}

test('in the phone app, Android\'s Back closes Ask an AI over the editor and Share comes back', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 860 })
  const server = await startHubServer({ admitsPage: false })
  hub = server
  await actAsPhone(page, server)
  // Android's Back as the App plugin hands it over. The editor has a page behind it, so the WebView could go back.
  await page.addInitScript(() => {
    const w = window as unknown as { Capacitor: { Plugins: Record<string, unknown> }, androidBack?: () => void }
    w.Capacitor.Plugins['App'] = {
      addListener: (name: string, listener: (event: { canGoBack: boolean }) => void) => {
        if (name === 'backButton') w.androidBack = () => listener({ canGoBack: true })
      },
    }
  })
  await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  await tinyPlaceLoaded(page)
  const editor = page.url()

  await page.locator('#btn-share').click()
  await page.locator('#share-ask').click()
  const ask = page.locator('#ask-page')
  await expect(ask).toBeVisible()
  await page.evaluate(() => (window as unknown as { androidBack(): void }).androidBack())
  await expect(ask).toHaveCount(0)
  const share = page.locator('#share-sheet:not(.is-closing)')
  await expect(share).toBeVisible()
  expect(page.url(), 'the editor was not left').toBe(editor)

  // The next Back closes Share. The editor is still there under it.
  await page.evaluate(() => (window as unknown as { androidBack(): void }).androidBack())
  await expect(share).toHaveCount(0)
  await expect(page.locator('.scan-item'), 'the Place is still open').toHaveCount(1)
  expect(page.url()).toBe(editor)
})
