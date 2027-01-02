/**
 * Settings (wave 29, docs/factory/29-footprint-redesign/0005) in Chromium at 411 x 960: Settings from Home's Settings
 * and Back to Home, Your server with Details, the server's warning states, Photos for 3D and Delete photos this phone
 * sent, Location, Appearance (Light at once and after a reload), Other devices and About's Developer tools and the AI
 * model a browser downloads to name things itself. Then Home's
 * More and Place settings: each row's value, Place settings again on Back from the editor (not over what a tap opened
 * first), Name and Type saved, Delete place asked and done. Settings, Your server,
 * More and Place settings are drawn in the dark and the light theme. The words and each row's state are unit-tested in
 * tests/unit/node/footprint_settings.test.ts and tests/unit/node/footprint_place_settings.test.ts.
 *
 * The Scan server is answered here, so nothing leaves the machine. A dev server's origin is https://localhost:<port>,
 * so the server is called localhost.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-settings
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { AUTO_CAPTURE_KEY, KEYFRAME_CONSENT_KEY, KEYFRAME_SESSIONS_KEY, SUGGEST_NEAREST_KEY, THEME_KEY } from '../src/shared/storage-keys'
import { basemapFromEnv } from '../src/geo/tile-source.ts'
import { streetTile } from './support/vector-tile.ts'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface ServerOptions {
  /** /health: answering with the model ready or failed, or not answering at all. */
  health?: 'ready' | 'failed' | 'none'
  /** /capabilities: the report with three stages ready, or not answering at all. */
  capabilities?: 'ready' | 'none'
  /** /capabilities' `addressLookup`: none, as a server with no Hub and no OpenCage key reports it, unless a test sets one. */
  addressLookup?: { provider: 'opencage', via: 'companion-hub' | 'direct' } | null
  memory?: { enabled: boolean, reachable?: boolean }
  /** Each DELETE /sessions/:id it was sent. */
  deleted?: string[]
}

/** The Scan server: an empty place, its health, Memory, sign-in off and a report with three stages ready. */
async function scanServer(page: Page, options: ServerOptions = {}): Promise<ServerOptions> {
  const state: ServerOptions = { health: 'ready', capabilities: 'ready', memory: { enabled: true, reachable: true }, deleted: [], ...options }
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
  await page.route('**/capabilities?versions=0', (route: Route) => {
    if (state.capabilities === 'none') return route.abort('connectionrefused')
    return route.fulfill({
      json: {
        pipelines: [
          { id: 'capture-inference', status: 'ready' },
          { id: 'lingbot-map-reconstruct', status: 'ready' },
          { id: 'floor-plan', status: 'ready' },
          { id: 'splat-train', status: 'missing' },
          { id: 'splat-detect', status: 'missing' },
        ],
        addressLookup: state.addressLookup ?? null,
      },
    })
  })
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

  test('settings keep icon and text columns aligned as the viewport changes', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    const rows = settings(page).locator('.fp-row')
    await expect(rows.first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const width of [320, 393, 768]) {
      await page.setViewportSize({ width, height: 700 })
      // Settings redraws when the server's status arrives. Rows replaced during a reading measure 0, so read again.
      await expect(async () => {
        const layout = await rows.evaluateAll(items => items.map(item => ({
          title: Math.round(item.querySelector('.fp-row-title')!.getBoundingClientRect().left),
          icon: !!item.querySelector('.fp-row-lead svg'),
          overflow: item.scrollWidth - item.clientWidth,
          height: item.getBoundingClientRect().height,
        })))
        expect(layout.length).toBeGreaterThan(0)
        expect(new Set(layout.map(item => item.title)).size, JSON.stringify(layout)).toBe(1)
        for (const item of layout) {
          expect(item.icon).toBe(true)
          expect(item.overflow).toBeLessThanOrEqual(1)
          expect(item.height).toBeGreaterThanOrEqual(44)
        }
      }).toPass({ timeout: 5_000 })
    }
  })

  test('A31: Home\'s Settings opens Settings with every row. Back goes to Home', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    const page31 = settings(page)
    await expect(page31.locator('.fp-topbar')).toContainText('Home')
    await expect(page31.getByRole('heading', { level: 2 })).toHaveText(['Your server', 'This device', 'Help and privacy'])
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
      'Location', 'Appearance', 'Where things get named', 'Scan environment', 'Help and tips', 'Privacy policy', 'Manage or delete account',
      'Legal notices', 'Other devices', 'About',
    ])
    await expect(row(page, 'Appearance')).toContainText('Match phone')
    await expect(row(page, 'Where things get named')).toContainText('On localhost')

    await page31.locator('.fp-topbar').getByRole('button', { name: 'Home' }).click()
    await expect(page.locator('.fp-page.fp-settings')).toHaveCount(0)
    await expect(page.locator('#home-place-meta')).toBeVisible()
  })

  test('Scan environment guides the next capture, leaves upload consent alone and resets on reload', async ({ page }) => {
    await scanServer(page)
    await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
    await page.route('**/infer', (route) => route.fulfill({ json: [] }))
    await openHome(page)
    await openSettings(page)
    await expect(row(page, 'Scan environment')).toContainText('Home')
    await row(page, 'Scan environment').click()
    await row(page, 'Street').click()
    await expect(row(page, 'Street')).toHaveAttribute('aria-current', 'true')
    await settings(page).locator('.fp-topbar').getByRole('button', { name: 'Settings' }).click()
    await expect(row(page, 'Scan environment')).toContainText('Street')
    await expect(settings(page).getByRole('switch', { name: 'Photos for 3D' })).toHaveAttribute('aria-checked', 'false')
    await settings(page).locator('.fp-topbar').getByRole('button', { name: 'Home' }).click()
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    const [request] = await Promise.all([
      page.waitForRequest('**/infer', { timeout: 15_000 }),
      page.locator('#capture-btn').click(),
    ])
    expect(request.method()).toBe('POST')
    const body = new Response(new Uint8Array(request.postDataBuffer()!), { headers: { 'content-type': request.headers()['content-type']! } })
    const form = await body.formData()
    expect(form.get('profile')).toBe('street')
    expect(form.has('image')).toBe(true)
    await openHome(page)
    await openSettings(page)
    await expect(row(page, 'Scan environment')).toContainText('Home')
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
    await expect(memory).toContainText('localhost can\'t reach Companion Memory right now. Sending won\'t work until it can. Send again from Share once Memory is back.')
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
    const retry = settings(page).getByRole('button', { name: 'Try again' })
    await expect(retry.locator('.fp-row-lead svg')).toBeVisible()
    const textStart = (item: typeof retry) => item.locator('.fp-row-title').evaluate(node => node.getBoundingClientRect().left)
    expect(await textStart(retry)).toBe(await textStart(server))
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    state.health = 'ready'
    await retry.click()
    await expect(server.locator('.fp-pill')).toHaveText('Connected')
    await expect(settings(page).getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })

  test('A server that was down when the page opened says what it makes once it answers', async ({ page }) => {
    const state = await scanServer(page, { health: 'none', capabilities: 'none' })
    await openHome(page)
    await openSettings(page)
    const server = settings(page).locator('.fp-set-server')
    await expect(server.locator('.fp-pill')).toHaveText('Not answering')
    state.health = 'ready'
    state.capabilities = 'ready'
    await settings(page).getByRole('button', { name: 'Try again' }).click()
    await expect(server.locator('.fp-pill')).toHaveText('Connected')
    await server.click()
    await expect(settings(page)).toContainText('Makes things with photos, rough plans, 3D models and floor plans. Not on localhost: photo-real 3D and deeper analysis.')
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
    await expect(confirm).toContainText('This deletes the photos for 3D from the 2 walks this phone remembers sending to localhost. The scans made from them are deleted too. That includes photos and scans still waiting on this phone. Walks this phone doesn\'t remember and walks from other phones aren\'t touched.')
    await expect(confirm.getByRole('button', { name: 'Keep them' })).toBeFocused()
    await expect(confirm).toContainText('Companion Memory keeps any copy sent to it. Delete that there too, on its Memory page.')
    let listed = 0
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/projects' && state.deleted?.length === 2) listed += 1 })
    await confirm.getByRole('button', { name: 'Delete photos and scans' }).click()
    await expect.poll(() => state.deleted).toEqual(['sess-one?withScans=1', 'sess-two?withScans=1'])
    await expect.poll(() => listed, { message: 'Home reads its rooms again, without the deleted scans' }).toBeGreaterThan(0)
    await expect(page.locator('.fp-toast')).toBeVisible()
    expect(await page.evaluate((key) => localStorage.getItem(key), KEYFRAME_SESSIONS_KEY)).toBeNull()
  })

  test('Location: both switches start off and write their answers', async ({ page }) => {
    await scanServer(page, { addressLookup: { provider: 'opencage', via: 'companion-hub' } })
    await openHome(page)
    await openSettings(page)
    await row(page, 'Location').click()
    const location = settings(page)
    await expect(location.getByRole('heading', { level: 1 })).toHaveText('Location')
    const suggest = location.getByRole('switch', { name: 'Suggest the nearest place' })
    const lookUp = location.getByRole('switch', { name: 'Look up street addresses' })
    await expect(location).toContainText('When Scan knows where this phone is, a new place is saved there.')
    await expect(location).toContainText('Your Scan server sends a scan\'s position, rounded to about 11 m, to OpenCage through Companion\'s cloud, to name the street.')
    await expect(suggest).toHaveAttribute('aria-checked', 'false')
    await expect(lookUp).toHaveAttribute('aria-checked', 'false')
    await suggest.click()
    await expect(suggest).toHaveAttribute('aria-checked', 'true')
    expect(await page.evaluate((key) => localStorage.getItem(key), SUGGEST_NEAREST_KEY)).toBe('1')
    await lookUp.click()
    await expect(lookUp).toHaveAttribute('aria-checked', 'true')
  })

  test('Location: a server with no address lookup has no address switch', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Location').click()
    const location = settings(page)
    await expect(location.getByRole('switch', { name: 'Suggest the nearest place' })).toBeVisible()
    await expect(location.getByRole('switch', { name: 'Look up street addresses' })).toHaveCount(0)
  })

  test('Other devices and About\'s Developer tools in a phone browser', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
    }))
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Other devices').click()
    await expect(settings(page).locator('.fp-row-title')).toHaveText(['Scan for Quest', 'Scan Mapper', 'Companion Scan Editor'])
    await page.goBack()
    await row(page, 'About').click()
    await row(page, 'Developer tools').click()
    await expect(settings(page).locator('.fp-row-title')).toHaveText(['Camera check', 'Compass bench', 'Smoke page', 'Auto photos'])
    await expect(settings(page).getByRole('switch', { name: 'Auto photos' })).toHaveAttribute('aria-checked', 'true')
  })
})

test.describe('Settings behind a Companion Hub\'s login', () => {
  // The page's service worker would send the reload itself, past the login that is stood in for here.
  test.use({ serviceWorkers: 'block' })
  const LOGIN = 'https://hub.example.invalid/sign-in'

  /** The login is in front of every path of the site. A request with its cookie passes, and any other is sent to its page. */
  async function openPastLogin(page: Page, baseURL: string): Promise<void> {
    await scanServer(page)
    const site = new URL(baseURL).origin
    await page.route((url) => url.origin === site, (route) => (
      route.request().headers()['cookie']?.includes('made-up-hub-session') ? route.fallback() : route.fulfill({ status: 302, headers: { location: LOGIN } })
    ))
    await page.context().addCookies([{ name: 'made-up-hub-session', value: '1', url: site }])
    await openHome(page)
    await openSettings(page)
  }
  /** The page loads again, and the login answers that with its own. */
  const loadsThroughLogin = (page: Page) => page.waitForRequest((request) => request.url() === LOGIN && request.isNavigationRequest())

  test('a browser asks with its cookie. Once that session ends, Home and Settings say so and Sign in loads the page through the login', async ({ page, context, baseURL }) => {
    await openPastLogin(page, baseURL!)
    const server = settings(page).locator('.fp-set-server')
    await expect(server.locator('.fp-pill')).toHaveText('Connected')
    await settings(page).locator('.fp-topbar').getByRole('button', { name: 'Home' }).click()

    await context.clearCookies()
    // Home reads its server again when the browser is back online.
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    const card = page.locator('.fp-home-banner')
    await expect(card).toContainText('localhost asks you to sign in again.', { timeout: 15_000 })
    await expect(card.getByRole('button')).toHaveText(['Sign in'])
    await openSettings(page)
    await expect(server).toContainText('localhost asks you to sign in again.')
    await expect(row(page, 'Try again')).toHaveCount(0)
    const again = loadsThroughLogin(page)
    await row(page, 'Sign in').click()
    await again
  })

  test('Help and tips and Check capture setup say so too', async ({ page, context, baseURL }) => {
    await openPastLogin(page, baseURL!)
    await context.clearCookies()
    await row(page, 'Help and tips').click()
    const next = page.locator('#onboard-next-btn')
    await next.click()
    const help = page.locator('#ftue-status')
    await expect(help).toContainText('asks you to sign in again.')
    await expect(help.locator('.ftue-signin')).toHaveText('Sign in')
    await next.click()

    await openSettings(page)
    await row(page, 'Check capture setup').click()
    const setup = page.locator('.fp-pair-sheet')
    await expect(setup).toContainText('localhost asks you to sign in again.')
    const again = loadsThroughLogin(page)
    await setup.getByRole('button', { name: 'Sign in' }).click()
    await again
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

  test('The arrow keys move the choice and the focus stays on it', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await openSettings(page)
    await row(page, 'Appearance').click()
    await settings(page).getByRole('radio', { name: 'Match phone' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(settings(page).getByRole('radio', { name: 'Light' })).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(settings(page).getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
    await expect(settings(page).getByRole('radio', { name: 'Dark' })).toBeFocused()
    expect(await page.evaluate((key) => localStorage.getItem(key), THEME_KEY)).toBe('dark')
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

// ── A place's Details (A31's Place settings), a tab of Home ──────────────────────────────────────────────────────────────────

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const ROOMS = [['living', 'Living room'], ['kitchen', 'Kitchen'], ['hall', 'Hall'], ['bedroom', 'Bedroom']] as const

interface PlaceServer {
  /** The places the server lists, as it holds them now. */
  places: Array<Record<string, unknown>>
  /** Each PUT /projects/:id body. */
  puts: Array<Record<string, unknown>>
  /** Each DELETE, in order. */
  deletes: string[]
  /** Whether Home still has any scans on the server. */
  hasScans: boolean
}

const placeVersion = Date.parse('2026-12-05T10:00:00Z')

/**
 * The Scan server of the Settings tests with two places: Home, a home with four rooms, 44 things, two marks left in the
 * Kitchen and one alignment check to look at, then Workshop. It takes a whole-place PUT and deletes scans and places.
 */
async function placeServer(page: Page): Promise<PlaceServer> {
  await scanServer(page)
  const state: PlaceServer = {
    places: [
      {
        projectId: 'home',
        name: 'Home',
        placeType: 'building',
        placeKind: 'home',
        floors: [],
        areas: ROOMS.map(([areaId, name]) => ({ areaId, name, kind: 'room' })),
        spatialFrame: {
          version: 1,
          createdAt: '2026-12-01T10:00:00Z',
          method: 'two-point-ground',
          landmark: [0, 0, 0],
          headingMarker: [0, 0, 1.2],
          separationM: 1.2,
          toleranceM: 0.05,
          anchorBearingDeg: 0,
          frameId: 'frame-1',
        },
        createdAt: Date.parse('2026-12-01T10:00:00Z'),
        updatedAt: placeVersion,
      },
      {
        projectId: 'workshop', name: 'Workshop', placeKind: 'workshop', floors: [], areas: [],
        createdAt: Date.parse('2026-12-02T10:00:00Z'), updatedAt: Date.parse('2026-12-02T10:00:00Z'),
      },
    ],
    puts: [],
    deletes: [],
    hasScans: true,
  }
  const scans = ROOMS.map(([areaId], i) => ({
    scanId: `scan-${areaId}`,
    filename: `scan-${areaId}.glb`,
    areaId,
    // The Kitchen's walk is the first in the frame: the one that left the marks.
    capturedAt: areaId === 'kitchen' ? '2026-12-01T10:05:00Z' : `2026-12-0${i + 2}T10:00:00Z`,
    calibrationStatus: 'verified',
    calibrationFrameId: 'frame-1',
    localToWorld: IDENTITY,
  }))
  const things = Array.from({ length: 44 }, (_, i) => ({ thingId: `thing-${i}`, areaId: ROOMS[i % 4]![0] }))
  const check = {
    jobId: 'job-check',
    type: 'place-register',
    status: 'completed',
    scanId: 'scan-kitchen',
    artifacts: [{
      type: 'place-register-proposal',
      label: 'Alignment check',
      metadata: {
        proposal: { status: 'proposed', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.2, 0, 0, 1], score: 0.8, overlapFraction: 0.9, inlierResidualM: 0.03 },
        moving: { scanId: 'scan-kitchen', filename: 'scan-kitchen.glb', name: 'Kitchen', localToWorld: IDENTITY },
        reference: { scanId: 'scan-living', filename: 'scan-living.glb', name: 'Living room', localToWorld: IDENTITY },
      },
    }],
  }
  await page.route('**/projects', (route: Route) => route.fulfill({ json: state.places }))
  await page.route(/\/projects\/home\/world$/, (route: Route) => route.fulfill({
    json: state.places.some((place) => place.projectId === 'home') ? { scans, things, jobs: [check], editPatches: [] } : { scans: [], things: [], jobs: [], editPatches: [] },
  }))
  await page.route(/\/projects\/[^/]+$/, (route: Route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').pop()!
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as Record<string, unknown>
      state.puts.push(body)
      const { expectedUpdatedAt: _version, ...stored } = body
      const saved = { ...stored, updatedAt: placeVersion + state.puts.length }
      state.places = state.places.map((place) => (place.projectId === id ? saved : place))
      return route.fulfill({ json: saved })
    }
    if (request.method() === 'DELETE') {
      state.deletes.push(`/projects/${id}`)
      if (id === 'home' && state.hasScans) return route.fulfill({ status: 409, json: { scanCount: 4 } })
      state.places = state.places.filter((place) => place.projectId !== id)
      return route.fulfill({ json: { ok: true } })
    }
    return route.fallback()
  })
  await page.route(/\/scans\/scan-[a-z]+\.glb$/, (route: Route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    state.deletes.push(new URL(route.request().url()).pathname)
    return route.fulfill({ json: { ok: true } })
  })
  return state
}

const placeSettings = (page: Page) => page.locator('#home-details')
const placeRow = (page: Page, title: string) => placeSettings(page).locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: new RegExp(`^${title}$`) }) })

/** Home on the Home place: the app never picks a place itself, so the address names it. */
async function openPlace(page: Page): Promise<void> {
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 30_000 })
}

const tab = (page: Page, name: string) => page.locator('#home-switch').getByRole('radio', { name })

async function openPlaceSettings(page: Page): Promise<void> {
  await tab(page, 'Details').click()
  await expect(placeSettings(page)).toBeVisible()
}

async function showRooms(page: Page): Promise<void> {
  await tab(page, 'Rooms').click()
  await expect(page.locator('#home-tab-rooms')).toBeVisible()
}

/** Places, from the app's icon, and the menu beside a place. */
async function openPlaceMenu(page: Page, name: string): Promise<void> {
  await page.locator('#home-topbar .fp-brand').click()
  await page.getByRole('dialog', { name: 'Places' }).getByRole('button', { name: `More, ${name}` }).click()
  await expect(page.getByRole('menu')).toBeVisible()
}

test.describe('A place\'s Details', () => {
  test.setTimeout(90_000)

  test('Places: More beside a place holds Rename, Details and Delete. Escape closes it, back on More', async ({ page }) => {
    await placeServer(page)
    await openPlace(page)
    await openPlaceMenu(page, 'Home')
    await expect(page.getByRole('menuitem')).toHaveText(['Rename', 'Details', 'Delete'])
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused()
    for (const [width, height] of [[320, 568], [568, 200], [393, 852]] as const) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.getByRole('menu').evaluate(menu => {
        const box = menu.getBoundingClientRect()
        return Math.min(box.left, box.top, innerWidth - box.right, innerHeight - box.bottom)
      })).toBeGreaterThanOrEqual(11)
    }
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    const more = page.getByRole('button', { name: 'More, Home' })
    await expect(more).toBeFocused()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
  })

  test('Places renames and deletes a place that is not the open one, and opens one on its Details', async ({ page }) => {
    const state = await placeServer(page)
    await openPlace(page)
    const places = page.getByRole('dialog', { name: 'Places' })
    await openPlaceMenu(page, 'Workshop')
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const sheet = page.getByRole('dialog', { name: 'Name', exact: true })
    await expect(sheet.getByLabel('Name')).toHaveValue('Workshop')
    await sheet.getByLabel('Name').fill('Shed')
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toHaveCount(0)
    expect(state.puts).toHaveLength(1)
    expect(state.puts[0]).toMatchObject({ projectId: 'workshop', name: 'Shed' })
    await expect(places.locator('.fp-place-name')).toHaveText(['Home', 'Shed'])
    // The icon that opened the page puts it away.
    await places.locator('.fp-brand').click()
    await expect(places).toHaveCount(0)
    await expect(page.locator('#home-place-name')).toHaveText('Home')

    await openPlaceMenu(page, 'Shed')
    await page.getByRole('menuitem', { name: 'Details' }).click()
    await expect(places).toHaveCount(0)
    await expect(page.locator('#home-place-name')).toHaveText('Shed')
    await expect(placeRow(page, 'Name').locator('.fp-row-value')).toHaveText('Shed')

    await openPlaceMenu(page, 'Home')
    state.hasScans = false
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete Home?' }).getByRole('button', { name: 'Delete place' }).click()
    await expect(page.locator('.fp-toast').filter({ hasText: 'Home deleted.' })).toBeVisible()
    expect(state.deletes).toEqual(['/projects/home'])
    await expect(places.locator('.fp-place-name')).toHaveText(['Shed'])
    await expect(page.locator('#home-place-name')).toHaveText('Shed')
  })

  test('Places as a map: a pin for each place that has a position, the pressed one under it, the rest listed', async ({ page }) => {
    await placeServer(page)
    await page.route(/\/project-locations$/, (route: Route) => route.fulfill({ json: [
      { projectId: 'home', name: 'Home', lat: null, lng: null, address: null, capturedAt: null, scanCount: 4 },
      { projectId: 'workshop', name: 'Workshop', lat: 10.001, lng: 20.001, address: null, capturedAt: null, scanCount: 0 },
    ] }))
    await openPlace(page)
    await page.locator('#home-topbar .fp-brand').click()
    const places = page.getByRole('dialog', { name: 'Places' })
    await places.getByRole('radio', { name: 'Map' }).click()
    const pin = places.getByRole('button', { name: 'Workshop', exact: true })
    await expect(pin).toBeVisible({ timeout: 30_000 })
    const box = (await pin.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    await expect(places.getByRole('heading', { name: 'Not on the map' })).toBeVisible()
    await expect(places.locator('.fp-places-under .fp-place-name')).toHaveText(['Home'])
    await pin.click()
    await expect(places.locator('.fp-places-under .fp-place-name')).toHaveText(['Workshop', 'Home'])
    await places.locator('.fp-places-under .fp-place').first().click()
    await expect(places).toHaveCount(0)
    await expect(page.locator('#home-place-name')).toHaveText('Workshop')
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`the map of places has streets, in ${theme} colours, with their credit and nothing over them`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme })
      await placeServer(page)
      await page.route(/\/project-locations$/, (route: Route) => route.fulfill({ json: [
        { projectId: 'home', name: 'Home', lat: 10.001, lng: 20.001, address: null, capturedAt: null, scanCount: 4 },
      ] }))
      await page.route(/\/capabilities(\?|$)/, (route: Route) => route.fulfill({ json: { basemap: basemapFromEnv(() => 'portal') } }))
      const asked: string[] = []
      await page.route(/\/map-tiles\//, (route: Route) => {
        asked.push(new URL(route.request().url()).pathname)
        return route.fulfill({ contentType: 'application/vnd.mapbox-vector-tile', body: Buffer.from(streetTile()) })
      })
      await openPlace(page)
      await page.locator('#home-topbar .fp-brand').click()
      const places = page.getByRole('dialog', { name: 'Places' })
      await places.getByRole('radio', { name: 'Map' }).click()
      const map = places.locator('.fp-places-map')
      await expect(map.locator('canvas.leaflet-tile-loaded').first()).toBeVisible({ timeout: 30_000 })
      // The most common colour on the map is its land: light on a light page, dark on a dark one.
      const land = await map.locator('canvas.leaflet-tile-loaded').first().evaluate((el) => {
        const canvas = el as HTMLCanvasElement
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        const seen = new Map<string, number>()
        for (let i = 0; i < data.length; i += 4) {
          const colour = `${data[i]},${data[i + 1]},${data[i + 2]}`
          seen.set(colour, (seen.get(colour) ?? 0) + 1)
        }
        return { top: [...seen].sort((a, b) => b[1] - a[1])[0]![0].split(',').map(Number), colours: seen.size }
      })
      expect(land.colours, 'land, water and a road').toBeGreaterThan(3)
      if (theme === 'light') expect(Math.min(...land.top)).toBeGreaterThan(200)
      else expect(Math.max(...land.top)).toBeLessThan(80)
      await expect(map.getByRole('link', { name: 'Data from OpenStreetMap' })).toBeVisible()
      // The open place is under its map before anything is pressed.
      await expect(places.locator('.fp-places-under .fp-place-name')).toHaveText(['Home', 'Workshop'])
      await expect(map.locator('.geo-basemap-status')).toBeHidden()
      expect(asked.length).toBeGreaterThan(0)
      for (const path of asked) expect(Number(path.split('/')[2]), path).toBeLessThanOrEqual(14)
    })
  }

  test('Details holds every row with its value, and Rooms and Things open their tab', async ({ page }) => {
    await placeServer(page)
    await openPlace(page)
    await openPlaceSettings(page)
    const values = await placeSettings(page).locator('.fp-row').evaluateAll((rows) => rows.map((row) => [
      row.querySelector('.fp-row-title')?.textContent ?? '',
      row.querySelector('.fp-row-value')?.textContent ?? '',
    ]))
    expect(values.filter(([title]) => title !== 'Last scanned' && title !== 'Added')).toEqual([
      ['Name', 'Home'],
      ['Type', 'Home'],
      ['Address', 'Not set'],
      ['Notes', 'Add'],
      ['Rooms and floors', '4 rooms'],
      ['Things', '44'],
      ['Scans', '4'],
      ['On the map', 'Not on the map'],
      ['Part of a bigger place', 'None'],
      ['Marks', '2, left in Kitchen'],
      ['Suggested fixes', '1'],
      ['Use your own AI', ''],
      ['Delete place', ''],
    ])
    await expect(placeSettings(page).getByRole('heading', { level: 2 })).toHaveText(['What\'s here', 'Location', 'Lining up'])
    // Marks' value sits where the others' do, with no chevron after it.
    const right = (title: string) => placeRow(page, title).locator('.fp-row-value').evaluate((value) => Math.round(value.getBoundingClientRect().right))
    expect(await right('Marks')).toBe(await right('Suggested fixes'))
    await placeRow(page, 'Things').click()
    await expect(page.locator('#home-search')).toBeVisible()
    await expect(placeSettings(page)).toBeHidden()
    await openPlaceSettings(page)
    await placeRow(page, 'Rooms and floors').click()
    await expect(page.locator('#home-rooms')).toBeVisible()
    await expect(page.locator('#home-search')).toBeHidden()
  })

  test('Back from the editor opens Details again. A reload after a switch opens the place switched to', async ({ page }) => {
    await placeServer(page)
    // The editor isn't under test here: a page in its place, for Back to leave.
    await page.route(/\/editor\?/, (route: Route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Editor</title>' }))
    await openPlace(page)
    await openPlaceSettings(page)
    await placeRow(page, 'On the map').click()
    await page.waitForURL(/\/editor\?/)
    await page.goBack()
    await expect(placeRow(page, 'Rooms and floors')).toBeVisible({ timeout: 30_000 })
    // Both are taken off as Home reads them: `project=` left on would open Home on every later reload.
    const query = new URL(page.url()).searchParams
    expect.soft(query.has('placeSettings')).toBe(false)
    expect.soft(query.has('project')).toBe(false)
    await showRooms(page)
    await expect(placeSettings(page)).toBeHidden()
    await page.locator('#home-place-name').click()
    await page.getByRole('dialog', { name: 'Places' }).locator('.fp-place', { hasText: 'Workshop' }).click()
    await expect(page.locator('#home-place-name')).toHaveText('Workshop')
    await page.reload()
    await expect(page.locator('#home-place-name')).toHaveText('Workshop', { timeout: 30_000 })
    await expect(placeSettings(page)).toBeHidden()
  })

  test('A tap while Home still reads its place keeps Details from opening over what the tap opened', async ({ page }) => {
    await placeServer(page)
    // The place's world comes 3 s late, so Home is drawn and still reading when the tap lands.
    await page.route(/\/projects\/home\/world$/, async (route: Route) => {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      return route.fallback()
    })
    // The address Back from the editor loads (markPlaceSettingsBack).
    await page.goto('/?mock=xr8&project=home&placeSettings=1')
    await expect(page.locator('#home-place-name')).toHaveText('Home', { timeout: 30_000 })
    expect(await page.locator('#home-place-meta').textContent()).not.toBe('4 rooms. 44 things.')
    await page.locator('#home-place-name').tap()
    const places = page.getByRole('dialog', { name: 'Places' })
    await expect(places).toBeVisible()
    // The read lands. Details would have opened by now, under Places.
    await expect(page.locator('#home-place-meta')).toHaveText('4 rooms. 44 things.', { timeout: 30_000 })
    await page.waitForTimeout(1000)
    await expect(placeSettings(page)).toBeHidden()
    await expect(places).toBeVisible()
  })

  test('Back from the editor to Details skips Your first room on a phone that has not scanned yet', async ({ page }) => {
    await placeServer(page)
    // No mock and no walk yet: Home loaded any other way opens the first run over it.
    await page.goto('/?project=home')
    await expect(page.locator('.fp-page.fp-first-room')).toBeVisible({ timeout: 30_000 })
    // The address Back from the editor loads (markPlaceSettingsBack).
    await page.goto('/?project=home&placeSettings=1')
    await expect(placeRow(page, 'Rooms and floors')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.fp-page.fp-first-room')).toHaveCount(0)
  })

  test('Name saves the new name on the version it read. Home shows it', async ({ page }) => {
    const state = await placeServer(page)
    await openPlace(page)
    await openPlaceSettings(page)
    await placeRow(page, 'Name').click()
    const sheet = page.getByRole('dialog', { name: 'Name' })
    const field = sheet.getByLabel('Name')
    await expect(field).toHaveValue('Home')
    await field.fill('')
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toContainText('Give the place a name.')
    await field.fill('Cottage')
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toHaveCount(0)
    expect(state.puts).toHaveLength(1)
    expect(state.puts[0]).toMatchObject({ projectId: 'home', name: 'Cottage', placeKind: 'home', expectedUpdatedAt: placeVersion })
    expect(state.puts[0]).not.toHaveProperty('access')
    await expect(placeRow(page, 'Name').locator('.fp-row-value')).toHaveText('Cottage')
    await showRooms(page)
    await expect(page.locator('#home-place-name')).toHaveText('Cottage')
  })

  test('Address and Notes are typed on the phone and saved, and an emptied one is taken away', async ({ page }) => {
    const state = await placeServer(page)
    await openPlace(page)
    await openPlaceSettings(page)
    for (const [title, words] of [['Address', '1 Example Street'], ['Notes', 'Key under the mat']] as const) {
      await placeRow(page, title).click()
      const sheet = page.getByRole('dialog', { name: title })
      await sheet.getByLabel(title).fill(words)
      await sheet.getByRole('button', { name: 'Save' }).click()
      await expect(sheet).toHaveCount(0)
      await expect(placeRow(page, title).locator('.fp-row-meta')).toHaveText(words)
    }
    expect(state.puts[0]).toMatchObject({ projectId: 'home', address: '1 Example Street' })
    expect(state.puts[1]).toMatchObject({ address: '1 Example Street', notes: 'Key under the mat' })
    await placeRow(page, 'Notes').click()
    await page.getByRole('dialog', { name: 'Notes' }).getByLabel('Notes').fill('')
    await page.getByRole('dialog', { name: 'Notes' }).getByRole('button', { name: 'Save' }).click()
    await expect(placeRow(page, 'Notes').locator('.fp-row-value')).toHaveText('Add')
    expect(state.puts[2]).not.toHaveProperty('notes')
  })

  test('Type saves the chosen type', async ({ page }) => {
    const state = await placeServer(page)
    await openPlace(page)
    await openPlaceSettings(page)
    await placeRow(page, 'Type').click()
    const sheet = page.getByRole('dialog', { name: 'Type' })
    await expect(sheet.getByRole('button', { name: 'Home', pressed: true })).toBeVisible()
    await sheet.getByRole('button', { name: 'Rental' }).click()
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toHaveCount(0)
    expect(state.puts[0]).toMatchObject({ projectId: 'home', name: 'Home', placeKind: 'rental', expectedUpdatedAt: placeVersion })
    await expect(placeRow(page, 'Type').locator('.fp-row-value')).toHaveText('Rental')
  })

  test('Delete place keeps on cancel, preserves scans on conflict and only deletes the empty place', async ({ page }) => {
    const state = await placeServer(page)
    await openPlace(page)
    await openPlaceSettings(page)
    await placeRow(page, 'Delete place').click()
    const confirm = page.getByRole('alertdialog', { name: 'Delete Home?' })
    await expect(confirm).toContainText('Move or delete its scans and linked places first.')
    await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Keep it' }).click()
    await expect(confirm).toHaveCount(0)
    expect(state.deletes).toEqual([])

    await placeRow(page, 'Delete place').click()
    await page.getByRole('alertdialog', { name: 'Delete Home?' }).getByRole('button', { name: 'Delete place' }).click()
    await expect(page.locator('.fp-toast')).toContainText('Home still has scans.')
    expect(state.deletes).toEqual(['/projects/home'])
    await expect(placeSettings(page)).toBeVisible()

    // Another device moves every scan away. Home still lists them from the previous read.
    state.hasScans = false
    await placeRow(page, 'Delete place').click()
    await page.getByRole('alertdialog', { name: 'Delete Home?' }).getByRole('button', { name: 'Delete place' }).click()
    await expect(page.locator('.fp-toast').filter({ hasText: 'Home deleted.' })).toBeVisible()
    expect(state.deletes).toEqual(['/projects/home', '/projects/home'])
    await expect(placeSettings(page)).toBeHidden()
    await expect(page.locator('#home-place-name')).toHaveText('Workshop')
  })
})

test.describe('Where things get named, in a browser that can name things itself', () => {
  test.setTimeout(90_000)

  // WebKit's private contexts reject IndexedDB Blob writes, even for config.json.
  // Give this cache test a fresh, automatically removed profile with real storage.
  test.use({
    context: async ({ context, browser, browserName, baseURL, ignoreHTTPSErrors, serviceWorkers,
      viewport, deviceScaleFactor, isMobile, hasTouch }, use) => {
      if (browserName !== 'webkit') return use(context)
      const profile = await browser.browserType().launchPersistentContext('', {
        baseURL, ignoreHTTPSErrors, serviceWorkers, viewport, deviceScaleFactor, isMobile, hasTouch,
      })
      try {
        await use(profile)
      } finally {
        await profile.close()
      }
    },
  })

  test('the AI model is downloaded, kept over a reload and removed', async ({ page }, testInfo) => {
    await scanServer(page)
    // Headless Chromium has no WebGPU adapter. The page only asks whether there is one.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({}) } })
    })
    // The model in files of 300 KB. The decoder's weights, the last of them, wait for the test.
    const body = Buffer.alloc(300 * 1024, 7)
    let sendTheLast: () => void = () => undefined
    const last = new Promise<void>((resolve) => { sendTheLast = resolve })
    const fetched: string[] = []
    await page.route('**/models/**', async (route: Route) => {
      const url = route.request().url()
      if (route.request().method() === 'HEAD') return route.fulfill({ headers: { 'content-length': String(body.length) } })
      fetched.push(url.split('/').pop()!)
      if (url.endsWith('decoder_q4.onnx_data')) await last
      return route.fulfill({ body, contentType: 'application/octet-stream' })
    })
    await openHome(page)
    await openSettings(page)
    await row(page, 'Where things get named').click()
    const naming = settings(page)
    await expect(naming.locator('#fp-set-model')).toHaveText(/^This device needs the AI model before it can name things\. It's \d+ MB\.$/)
    await page.screenshot({ path: testInfo.outputPath('naming-absent.png'), animations: 'disabled' })
    expect(fetched, 'nothing downloads by itself').toEqual([])

    await naming.getByRole('button', { name: 'Download it' }).click()
    await expect.poll(() => fetched.at(-1)).toBe('decoder_q4.onnx_data')
    await expect(naming.getByRole('progressbar', { name: 'Downloading the AI model' })).toBeVisible()
    await expect(naming.locator('.fp-progress-meta')).toHaveText(/^\d MB of \d MB$/)
    await page.screenshot({ path: testInfo.outputPath('naming-downloading.png'), animations: 'disabled' })
    sendTheLast()
    await expect(naming.locator('#fp-set-model')).toHaveText(/^The AI model is on this device, \d MB\.$/)
    await page.screenshot({ path: testInfo.outputPath('naming-ready.png'), animations: 'disabled' })

    await page.reload()
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
    await openSettings(page)
    await row(page, 'Where things get named').click()
    const remove = settings(page).getByRole('button', { name: 'Remove it from this device' })
    await remove.click()
    await expect(settings(page).getByRole('button', { name: 'Download it' })).toBeVisible()
  })
})

for (const theme of ['dark', 'light'] as const) {
  test.describe(`Details in the ${theme} theme`, () => {
    test.use({ colorScheme: theme })
    test.setTimeout(90_000)

    test(`A place's menu and its Details are drawn (${theme})`, async ({ page }, testInfo) => {
      await placeServer(page)
      await openPlace(page)
      await openPlaceMenu(page, 'Home')
      await page.screenshot({ path: testInfo.outputPath(`a08-more-${theme}.png`), animations: 'disabled' })
      await page.getByRole('menuitem', { name: 'Details' }).click()
      await expect(placeRow(page, 'Suggested fixes')).toContainText('1')
      await page.screenshot({ path: testInfo.outputPath(`a31-place-${theme}.png`) })
    })
  })
}
