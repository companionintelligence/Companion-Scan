/**
 * The way back to scanning from the editor in the apps (src/viewer/shell-menu.ts). A shell has no address bar and iOS no
 * Back button, so the editor's top bar has to offer it, on screen at every size the apps run at.
 *
 * Run: npx playwright test --project=chromium-mock mock-editor-shell-back
 */
import { test, expect, type Page } from '@playwright/test'
import { SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { openThingPanel, unfold } from './support/editor-page'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block', hasTouch: true })

async function asApp(page: Page): Promise<void> {
  await page.addInitScript((serverKey) => {
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} }
    localStorage.setItem(serverKey, location.origin)
  }, SCAN_SERVER_KEY)
}

/** The scanner's own page is not under test: stand in for it, so that only where the press goes counts. */
async function standInScanner(page: Page): Promise<void> {
  await page.route((url) => url.pathname === '/', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Scanner</title>' }))
}

for (const [name, size] of Object.entries({
  'an iPad': { width: 1366, height: 1024 }, 'an upright iPad': { width: 1024, height: 1366 },
  'an iPhone': { width: 390, height: 844 }, 'a small phone': { width: 360, height: 640 },
})) {
  test(`${name} goes back to scanning the open Place`, async ({ page }) => {
    await page.setViewportSize(size)
    await asApp(page)
    await sampleHome(page)
    await openSampleHome(page)
    const back = page.getByRole('link', { name: 'Scan: back to scanning' })
    await expect(back).toBeInViewport({ ratio: 1 })
    // A phone's bar has room for the arrow alone.
    await expect(back.getByText('Scan', { exact: true })).toBeVisible({ visible: size.width > 720 })
    const box = (await back.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    // It takes the logo's place and pushes nothing else off the bar.
    const name = page.locator('#toolbar-project-name')
    await expect(name).toHaveText('Home')
    expect(await name.evaluate((words) => words.scrollWidth <= words.clientWidth), 'the name of the Place is not cut off').toBe(true)
    const place = (await page.locator('#toolbar-project').boundingBox())!
    const find = (await page.locator('#find-box').boundingBox())!
    expect(place.x + place.width, 'Find is not over it').toBeLessThanOrEqual(find.x)
    await expect(page.locator('#btn-share')).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: test.info().outputPath('bar.png'), animations: 'disabled' })
    await standInScanner(page)
    await back.tap()
    await expect(page).toHaveURL(/\/\?project=home$/)
  })
}

test('it asks once before leaving a change that is not saved, and stays when told to', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 })
  await asApp(page)
  await sampleHome(page)
  await page.route(/\/worlds\/project-home\/patches(\?|$)/, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.abort('connectionrefused')))
  await openSampleHome(page)
  await openThingPanel(page, 'Sofa', { room: 'Living room' })
  await unfold(page, '#picked-thing', ['thing-more'])
  await page.locator('#details-input-brand').fill('Muuto')
  const back = page.getByRole('link', { name: 'Scan: back to scanning' })
  const asked: string[] = []
  let answer = false
  page.on('dialog', (dialog) => { asked.push(dialog.message()); void (answer ? dialog.accept() : dialog.dismiss()) })
  await back.click()
  await expect.poll(() => asked).toEqual(['1 change is not saved. Go back to scanning anyway?'])
  await expect(page).toHaveURL(/viewer\.html|\/editor/)
  answer = true
  await standInScanner(page)
  await back.click()
  await expect(page).toHaveURL(/\/\?project=home$/)
  expect(asked, 'and the page does not ask again as it goes').toHaveLength(2)
})

test('a browser has Back, so its bar keeps the logo', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  await expect(page.locator('#shell-scan-link')).toHaveCount(0)
  await expect(page.locator('#bar-place > .editor-symbol')).toBeVisible()
})
