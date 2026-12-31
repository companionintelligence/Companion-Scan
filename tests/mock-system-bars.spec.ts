/**
 * The phone's status bar over the app's pages (#957, src/ui/system-bars.ts) in Chromium at 411 x 960, with a stand-in for
 * the app's SystemBars plugin: dark icons over Welcome, Home, Settings and Home's menu in light mode, and light ones over
 * a sheet's shade, a walk, dark mode and the editor. How the bar itself looks is Android's and iOS's, on a phone. The
 * rules are unit-tested in tests/unit/node/system_bars.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-system-bars
 */
import { test, expect, type Page } from '@playwright/test'
import { openYourPlaces } from './support/home'
import { openScanHistory } from './support/scan-more'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'light',
})

const HOME = { projectId: 'home', name: 'Home', floors: [], areas: [], createdAt: 1, updatedAt: 1 }

/** The app's status bar, which keeps every style it is given. `android`: the whole page is told it is the Android app. */
async function statusBar(page: Page, android = false): Promise<void> {
  await page.addInitScript((android) => {
    const styles: string[] = []
    Object.assign(window, {
      barStyles: styles,
      Capacitor: {
        ...(android ? { isNativePlatform: () => true, getPlatform: () => 'android' } : {}),
        Plugins: { SystemBars: { setStyle: ({ style }: { style: string }) => { styles.push(style); return Promise.resolve() } } },
      },
    })
  }, android)
}

const styles = (page: Page) => page.evaluate(() => (window as unknown as { barStyles: string[] }).barStyles)
/** Capacitor names a style after the page: LIGHT is dark icons. */
const icons = (page: Page) => expect.poll(async () => (await styles(page)).at(-1) === 'LIGHT' ? 'dark' : 'light')

test.describe('The status bar', () => {
  test.setTimeout(90_000)

  test('has dark icons over Home, its menu and Settings in light mode, and light ones over a sheet, a walk and in dark mode', async ({ page }) => {
    await statusBar(page)
    await page.route('**/projects', (route) => route.request().method() === 'GET' ? route.fulfill({ json: [HOME] }) : route.fallback())
    await page.route(/\/projects\/[^/]+\/world$/, (route) => route.fulfill({ json: { scans: [], things: [], jobs: [], editPatches: [] } }))
    await page.goto('/?mock=xr8&project=home')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await icons(page).toBe('dark')

    const places = await openYourPlaces(page)
    // Places is a full light page. Its action menu is transparent above the page.
    await icons(page).toBe('dark')
    const said = (await styles(page)).length
    await places.locator('.fp-place-more').first().click()
    await expect(page.locator('.fp-menu-layer[open]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.fp-menu-layer')).toHaveCount(0)
    await page.goBack()
    await expect(places).toBeHidden()
    await icons(page).toBe('dark')
    await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await icons(page).toBe('dark')
    expect((await styles(page)).length, 'the icons never blinked').toBe(said)

    await page.emulateMedia({ colorScheme: 'dark' })
    await icons(page).toBe('light')
    await page.emulateMedia({ colorScheme: 'light' })
    await icons(page).toBe('dark')

    await page.goBack()
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 30_000 })
    await icons(page).toBe('light')
  })

  test('gives Home its dark icons back when Help and tips or Past scans closes, both of which open by a class alone', async ({ page }) => {
    await statusBar(page)
    await page.route('**/projects', (route) => route.request().method() === 'GET' ? route.fulfill({ json: [HOME] }) : route.fallback())
    await page.route(/\/projects\/[^/]+\/world$/, (route) => route.fulfill({ json: { scans: [], things: [], jobs: [], editPatches: [] } }))
    await page.goto('/?mock=xr8&project=home')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await icons(page).toBe('dark')

    await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Help and tips' }).click()
    await expect(page.locator('#onboarding-overlay')).toBeVisible()
    await icons(page).toBe('light')
    await page.locator('#onboard-next-btn').click()
    await page.locator('#onboard-next-btn').click()
    await expect(page.locator('#onboarding-overlay')).toBeHidden()
    await icons(page).toBe('dark')

    await openScanHistory(page)
    await expect(page.locator('#history-drawer')).toHaveClass(/\bopen\b/)
    await icons(page).toBe('light')
    await page.keyboard.press('Escape')
    await expect(page.locator('#history-drawer')).not.toHaveClass(/\bopen\b/)
    await icons(page).toBe('dark')
  })

  test('follows the height Android gives it: an older WebView starts below the bar, on the app\'s dark window', async ({ page }) => {
    await statusBar(page, true)
    // As Capacitor's SystemBars writes it, in px.
    const bar = (height: number) => page.evaluate((px) => document.documentElement.style.setProperty('--safe-area-inset-top', `${px}px`), height)
    await page.goto('/?firstrun=welcome')
    await expect(page.locator('.fp-welcome')).toBeVisible({ timeout: 30_000 })
    await bar(0)
    await icons(page).toBe('light')
    await bar(24)
    await icons(page).toBe('dark')
  })

  test('takes its light icons back on the editor, which is dark in light mode too', async ({ page }) => {
    await statusBar(page)
    await page.goto('/viewer.html')
    await expect.poll(async () => (await styles(page))[0], { timeout: 30_000 }).toBe('DARK')
  })
})
