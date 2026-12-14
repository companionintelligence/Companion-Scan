/**
 * Settings (wave 29, docs/factory/29-footprint-redesign/0005) in Chromium at 411 x 960: Settings from Home's Settings
 * and Back to Home, Your server with Details, the server's warning states, Photos for 3D and Delete photos this phone
 * sent, Location, Appearance (Light at once and after a reload), Other devices and About's Developer tools. Settings
 * and Your server are drawn in the dark and the light theme. The words and each row's state are unit-tested in
 * tests/unit/node/footprint_settings.test.ts.
 *
 * The Scan server is answered here, so nothing leaves the machine. A dev server's origin is https://localhost:<port>,
 * so the server is called localhost.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-settings
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { KEYFRAME_CONSENT_KEY, KEYFRAME_SESSIONS_KEY, SUGGEST_NEAREST_KEY, THEME_KEY } from '../src/shared/storage-keys'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface ServerOptions {
  /** /health: answering with the model ready or failed, or not answering at all. */
  health?: 'ready' | 'failed' | 'none'
  memory?: { enabled: boolean, reachable?: boolean }
  /** Each DELETE /sessions/:id it was sent. */
  deleted?: string[]
}

/** The Scan server: an empty place, its health, Memory, sign-in off and a report with three stages ready. */
async function scanServer(page: Page, options: ServerOptions = {}): Promise<ServerOptions> {
  const state: ServerOptions = { health: 'ready', memory: { enabled: true, reachable: true }, deleted: [], ...options }
  await page.route('**/projects', (route: Route) => route.fulfill({
    json: [{ projectId: 'home', name: 'Home', floors: [], areas: [], createdAt: 1, updatedAt: 1 }],
  }))
  await page.route(/\/projects\/[^/]+\/world$/, (route: Route) => route.fulfill({ json: { scans: [], things: [], jobs: [], editPatches: [] } }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/health', (route: Route) => {
    if (state.health === 'none') return route.abort('connectionrefused')
    return route.fulfill({ json: { status: 'ok', version: '0.1.0', model: 'Ollama/qwen3-vl:4b', engineLoadState: state.health } })
  })
  await page.route('**/memory/status', (route: Route) => route.fulfill({ json: state.memory }))
  await page.route('**/authenticate/status', (route: Route) => route.fulfill({ json: { enabled: false } }))
  await page.route('**/authenticate/whoami', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({
    json: {
      pipelines: [
        { id: 'capture-inference', status: 'ready' },
        { id: 'lingbot-map-reconstruct', status: 'ready' },
        { id: 'floor-plan', status: 'ready' },
        { id: 'splat-train', status: 'missing' },
        { id: 'splat-detect', status: 'missing' },
      ],
    },
  }))
  await page.route(/\/sessions\/sess-[a-z0-9-]+/, (route: Route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    state.deleted!.push(new URL(route.request().url()).pathname.split('/')[2]! + new URL(route.request().url()).search)
    return route.fulfill({ json: { deleted: true, scans: [] } })
  })
  return state
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
}

async function openSettings(page: Page): Promise<void> {
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
}

const settings = (page: Page) => page.locator('.fp-page.fp-settings').last()
const row = (page: Page, title: string) => settings(page).locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: new RegExp(`^${title}$`) }) })

test.describe('Settings', () => {
  test.setTimeout(90_000)

  test('A31: Home\'s Settings opens Settings with every row. Back goes to Home', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    const page31 = settings(page)
    await expect(page31.locator('.fp-topbar')).toContainText('Home')
    await expect(page31.getByRole('heading', { level: 2 })).toHaveText('Your server')
    const server = page31.locator('.fp-set-server')
    await expect(server).toContainText('localhost')
    await expect(server.locator('.fp-pill')).toHaveText('Connected')
    await expect(server.locator('.fp-row-meta')).toHaveText('Naming things: Ready')
    await expect(row(page, 'Companion Memory')).toContainText('Connected')
    await expect(row(page, 'Photos for 3D')).toContainText('Sends photos to localhost while you walk, to build rooms in 3D.')
    await expect(page31.getByRole('switch', { name: 'Photos for 3D' })).toHaveAttribute('aria-checked', 'false')
    await expect(page31.getByRole('button', { name: 'Delete photos this phone sent' })).toBeVisible()
    // Sign-in is off on this server, so there is no account to show.
    await expect(row(page, 'Account')).toHaveCount(0)
    const titles = await page31.locator('.fp-set-group .fp-row-title').allTextContents()
    expect(titles).toEqual([
      'Location', 'Appearance', 'Where things get named', 'Help and tips', 'Privacy policy', 'Account and deletion',
      'Legal notices', 'Other devices', 'About',
    ])
    await expect(row(page, 'Appearance')).toContainText('Match phone')
    await expect(row(page, 'Where things get named')).toContainText('On localhost')

    await page31.locator('.fp-topbar').getByRole('button', { name: 'Home' }).click()
    await expect(page.locator('.fp-page.fp-settings')).toHaveCount(0)
    await expect(page.locator('#home-place-meta')).toBeVisible()
  })

  test('Your server: its host, Connected, naming, what it makes and Details, then Back to Settings', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await settings(page).locator('.fp-set-server').click()
    const server = settings(page)
    await expect(server.getByRole('heading', { level: 1 })).toHaveText('localhost')
    await expect(server.locator('.fp-set-host')).toHaveText(/^localhost:\d+$/)
    await expect(server.locator('.fp-set-status .fp-pill')).toHaveText('Connected')
    await expect(server).toContainText('Naming things: Ready')
    await expect(server).toContainText('Makes things with photos, rough plans, 3D models and floor plans. Not on localhost: photo-real 3D and deeper analysis.')
    // A browser's server is the page's own.
    await expect(server.getByRole('button', { name: 'Change server' })).toHaveCount(0)
    const details = server.getByRole('button', { name: 'Details' })
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await expect(server.locator('.fp-set-details-list')).toBeHidden()
    await details.click()
    await expect(details).toHaveAttribute('aria-expanded', 'true')
    const facts = server.locator('.fp-set-details-list .fp-row')
    await expect(facts).toHaveText([/Version\s*0\.1\.0/, /Model\s*Ollama\/qwen3-vl:4b/, /Sign-in\s*Off/])
    await page.keyboard.press('Escape')
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page.locator('.fp-page.fp-settings')).toHaveCount(1)
  })

  test('Naming things: Not working and Companion Memory: Not reachable say what still works', async ({ page }) => {
    await scanServer(page, { health: 'failed', memory: { enabled: true, reachable: false } })
    await openHome(page)
    await openSettings(page)
    await expect(settings(page).locator('.fp-set-server .fp-row-meta')).toHaveText('Naming things: Not working')
    const memory = settings(page).locator('.fp-set-memory')
    await expect(memory.locator('.fp-pill')).toHaveText('Not reachable')
    await expect(memory).toContainText('localhost can\'t reach your Memory right now. Sending to Memory waits until it can.')
    await settings(page).locator('.fp-set-server').click()
    await expect(settings(page)).toContainText('localhost can\'t name things right now. Scans still save. Things get named once it works again.')
  })

  test('A server that isn\'t answering says so. Try again reads it again', async ({ page }) => {
    const state = await scanServer(page, { health: 'none' })
    await openHome(page)
    await openSettings(page)
    const server = settings(page).locator('.fp-set-server')
    await expect(server.locator('.fp-pill')).toHaveText('Not answering')
    await expect(server).toContainText('localhost isn\'t answering.')
    await expect(row(page, 'Companion Memory')).toHaveCount(0)
    state.health = 'ready'
    await settings(page).getByRole('button', { name: 'Try again' }).click()
    await expect(server.locator('.fp-pill')).toHaveText('Connected')
    await expect(settings(page).getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })

  test('Photos for 3D records the yes and the no. Focus stays on the switch', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    const toggle = settings(page).getByRole('switch', { name: 'Photos for 3D' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(toggle).toBeFocused()
    expect(JSON.parse(await page.evaluate((key) => localStorage.getItem(key) ?? 'null', KEYFRAME_CONSENT_KEY))).toMatchObject({ state: 'granted' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(JSON.parse(await page.evaluate((key) => localStorage.getItem(key) ?? 'null', KEYFRAME_CONSENT_KEY))).toMatchObject({ state: 'withdrawn' })
  })

  test('Delete photos this phone sent counts the walks, says the scans go too and deletes each with its scans', async ({ page }) => {
    const state = await scanServer(page)
    await page.addInitScript((key) => {
      if (localStorage.getItem(key)) return
      const server = location.origin
      localStorage.setItem(key, JSON.stringify({ v: 2, entries: [{ id: 'sess-one', server }, { id: 'sess-two', server }], forgotten: 0 }))
    }, KEYFRAME_SESSIONS_KEY)
    await openHome(page)
    await openSettings(page)
    await settings(page).getByRole('button', { name: 'Delete photos this phone sent' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Delete the photos this phone sent?' })
    await expect(confirm).toContainText('This deletes the photos for 3D from the 2 walks this phone remembers sending to localhost. The scans made from them are deleted too. Walks this phone doesn\'t remember and walks from other phones aren\'t touched.')
    await expect(confirm.getByRole('button', { name: 'Keep them' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Delete photos and scans' }).click()
    await expect.poll(() => state.deleted).toEqual(['sess-one?withScans=1', 'sess-two?withScans=1'])
    await expect(page.locator('.fp-toast')).toBeVisible()
    expect(await page.evaluate((key) => localStorage.getItem(key), KEYFRAME_SESSIONS_KEY)).toBeNull()
  })

  test('Location: both switches start off and write their answers', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Location').click()
    const location = settings(page)
    await expect(location.getByRole('heading', { level: 1 })).toHaveText('Location')
    const suggest = location.getByRole('switch', { name: 'Suggest the nearest place' })
    const lookUp = location.getByRole('switch', { name: 'Look up street addresses' })
    await expect(location).toContainText('Uses this phone\'s location when you add or switch places.')
    await expect(location).toContainText('Sends an address you type to OpenStreetMap to find it on the map.')
    await expect(suggest).toHaveAttribute('aria-checked', 'false')
    await expect(lookUp).toHaveAttribute('aria-checked', 'false')
    await suggest.click()
    await expect(suggest).toHaveAttribute('aria-checked', 'true')
    expect(await page.evaluate((key) => localStorage.getItem(key), SUGGEST_NEAREST_KEY)).toBe('1')
    await lookUp.click()
    await expect(lookUp).toHaveAttribute('aria-checked', 'true')
  })

  test('Other devices and About\'s Developer tools', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Other devices').click()
    await expect(settings(page).locator('.fp-row-title')).toHaveText(['Scan for Quest', 'Scan Mapper', 'Companion Scan Editor'])
    await page.goBack()
    await row(page, 'About').click()
    await row(page, 'Developer tools').click()
    await expect(settings(page).locator('.fp-row-title')).toHaveText(['Camera check', 'Compass bench', 'Smoke page', 'Gimbal link', 'Auto photos'])
    await expect(settings(page).getByRole('switch', { name: 'Auto photos' })).toHaveAttribute('aria-checked', 'true')
  })
})

test.describe('Appearance', () => {
  test.use({ colorScheme: 'dark' })
  test.setTimeout(90_000)

  test('Light turns every page light at once and stays light after a restart', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Appearance').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await settings(page).getByRole('radio', { name: 'Light' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await page.evaluate((key) => localStorage.getItem(key), THEME_KEY)).toBe('light')
    const ground = await settings(page).evaluate((element) => getComputedStyle(element).backgroundColor)
    expect(ground).toBe('rgb(243, 250, 247)')
    await page.reload()
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await openSettings(page)
    await expect(row(page, 'Appearance')).toContainText('Light')
  })
})

for (const theme of ['dark', 'light'] as const) {
  test.describe(`Settings in the ${theme} theme`, () => {
    test.use({ colorScheme: theme })
    test.setTimeout(90_000)

    test(`Settings and Your server are drawn (${theme})`, async ({ page }, testInfo) => {
      await scanServer(page, { memory: { enabled: true, reachable: false } })
      await openHome(page)
      await openSettings(page)
      await expect(settings(page).locator('.fp-set-server .fp-pill')).toHaveText('Connected')
      await page.screenshot({ path: testInfo.outputPath(`a31-${theme}.png`) })
      await settings(page).locator('.fp-set-server').click()
      await expect(settings(page)).toContainText('Makes things with photos')
      await page.screenshot({ path: testInfo.outputPath(`a31b1-${theme}.png`) })
    })
  })
}
