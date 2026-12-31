/**
 * The way back to scanning from the editor in the apps (src/viewer/shell-menu.ts). A shell has no address bar and iOS no
 * Back button, so the editor's top bar has to offer it, on screen at every size the apps run at.
 *
 * Run: npx playwright test --project=chromium-mock mock-editor-shell-back
 */
import { test, expect, type Page } from '@playwright/test'
import { SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { openScanPanel, openThingPanel, unfold } from './support/editor-page'
import { homeWorld, openSampleHome, sampleHome } from './support/sample-home'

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

/**
 * Types a new name for the Living room's scan and stays in the field, so the press on the arrow is what leaves it. The
 * server saves it once `ready` is done.
 */
async function typeScanName(page: Page, ready: () => Promise<void>): Promise<void> {
  const details = { scanId: 's-living', filename: 's-living.glb', name: 'Living room scan', notes: null, revision: 0 }
  await page.route(/\/worlds\/project-home\/scans\/s-living\/details(\?|$)/, async (route) => {
    if (route.request().method() === 'PUT') {
      await ready()
      Object.assign(details, { name: (route.request().postDataJSON() as { name: string }).name, revision: 1 })
    }
    await route.fulfill({ json: details })
  })
  await openSampleHome(page)
  await openScanPanel(page, { room: 'Living room' })
  await page.locator('#scan-details').click()
  await page.locator('.scan-details-form').getByLabel('Name').fill('Front room')
}

test('a name still on its way is saved before the page goes, and nothing is asked', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 })
  await asApp(page)
  await sampleHome(page)
  const order: string[] = []
  page.on('dialog', (dialog) => { order.push(dialog.message()); void dialog.accept() })
  await typeScanName(page, async () => {
    await new Promise((resolve) => { setTimeout(resolve, 800) })
    order.push('the name is saved')
  })
  await page.route((url) => url.pathname === '/', (route) => {
    order.push('the scanner opens')
    return route.fulfill({ contentType: 'text/html', body: '<title>Scanner</title>' })
  })
  // The person was asked nothing, so the page's own question stays on guard: what listens after the arrow hears the page go.
  await page.evaluate(() => { window.addEventListener('beforeunload', () => { sessionStorage.setItem('guard', 'heard') }) })
  await page.getByRole('link', { name: 'Scan: back to scanning' }).click()
  await expect(page).toHaveURL(/\/\?project=home$/)
  expect(order).toEqual(['the name is saved', 'the scanner opens'])
  expect(await page.evaluate(() => sessionStorage.getItem('guard'))).toBe('heard')
})

test('it asks once about a name that takes long to save, which still arrives when told to stay', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 })
  await asApp(page)
  await sampleHome(page)
  let save!: () => void
  const ready = new Promise<void>((resolve) => { save = resolve })
  await typeScanName(page, () => ready)
  const back = page.getByRole('link', { name: 'Scan: back to scanning' })
  const asked: string[] = []
  page.on('dialog', (dialog) => { asked.push(dialog.message()); void dialog.dismiss() })
  await back.click()
  await expect(page.locator('.fp-toast')).toHaveText('Saving…')
  // A second press while the first still waits asks nothing of its own.
  await back.click()
  await expect.poll(() => asked, { timeout: 15_000 }).toEqual(['A change is still being saved and may be lost. Go back to scanning anyway?'])
  await expect(page).toHaveURL(/viewer\.html|\/editor/)
  await expect(page.locator('.fp-toast')).toHaveCount(0)
  save()
  await expect(page.locator('.scan-details-status')).toHaveText('Saved.')
  await standInScanner(page)
  await back.click()
  await expect(page).toHaveURL(/\/\?project=home$/)
  expect(asked, 'and nothing once it is saved').toHaveLength(1)
})

test('a name the server never got is asked about, and stays in its field when told to stay', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 })
  await asApp(page)
  await sampleHome(page)
  await typeScanName(page, async () => {})
  await page.route(/\/worlds\/project-home\/scans\/s-living\/details(\?|$)/, (route) => route.request().method() === 'PUT' ? route.abort('connectionrefused') : route.fallback())
  const asked: string[] = []
  page.on('dialog', (dialog) => { asked.push(dialog.message()); void dialog.dismiss() })
  await page.getByRole('link', { name: 'Scan: back to scanning' }).click()
  await expect.poll(() => asked, { timeout: 15_000 }).toHaveLength(1)
  expect(asked[0]).toMatch(/Go back to scanning anyway\?$/)
  await expect(page).toHaveURL(/viewer\.html|\/editor/)
  await expect(page.locator('.scan-details-form').getByLabel('Name')).toHaveValue('Front room')
})

test('a change that loses to somebody else\'s on the way out is said before the page goes', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 })
  await asApp(page)
  await sampleHome(page)
  await page.route(/\/worlds\/project-home\/patches(\?|$)/, async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: [] })
    await new Promise((resolve) => { setTimeout(resolve, 500) })
    // Somebody else saved the same field just before.
    const { baseRevision: _, ...mine } = route.request().postDataJSON() as Record<string, unknown>
    const theirs = { ...mine, worldId: 'w', patchId: 'p-theirs', revision: 1, createdAt: new Date().toISOString() }
    return route.fulfill({ status: 409, json: { error: 'Changed.', conflicts: [theirs], revision: 1, world: { ...homeWorld(), patchRevision: 1, editPatches: [theirs] } } })
  })
  await openSampleHome(page)
  await openThingPanel(page, 'Sofa', { room: 'Living room' })
  await unfold(page, '#picked-thing', ['thing-more'])
  await page.locator('#details-input-brand').fill('Muuto')
  const back = page.getByRole('link', { name: 'Scan: back to scanning' })
  const asked: string[] = []
  page.on('dialog', (dialog) => { asked.push(dialog.message()); void dialog.dismiss() })
  await back.click()
  await expect.poll(() => asked, { timeout: 15_000 }).toHaveLength(1)
  expect(asked[0]).toMatch(/^Not saved\. Someone else .*Go back to scanning anyway\?$/)
  await expect(page).toHaveURL(/viewer\.html|\/editor/)
  await standInScanner(page)
  await back.click()
  await expect(page).toHaveURL(/\/\?project=home$/)
  expect(asked, 'and not again').toHaveLength(1)
})

test('a browser has Back, so its bar keeps the logo', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  await expect(page.locator('#shell-scan-link')).toHaveCount(0)
  await expect(page.locator('#bar-place > .editor-symbol')).toBeVisible()
})
