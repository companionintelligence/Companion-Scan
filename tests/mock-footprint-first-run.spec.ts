/**
 * The first run (wave 29, docs/factory/29-footprint-redesign/0003) in Chromium at 411 x 960: Welcome and connect (A01),
 * Sign in with Companion Account (A02), Type the address (A03) with every error, a typed server that asks for its own
 * sign-in (A02b), No server yet? and Your first room (A04) for each capability answer, with photos already answered and
 * with the camera primer, in the dark and the light theme. Both ways in reach the camera and the answer to the photos
 * question is written against the server. The words are unit-tested in tests/unit/node/footprint_first_run.test.ts.
 *
 * The phone is a faked Android app (window.Capacitor, no plugins), so the address typed in is the one the page talks
 * to, as in the app. The Portal and the Scan server are answered here: nothing leaves the machine and every name and
 * token is made up. `?firstrun=welcome` opens A01 whatever the server (the dev page is never an app bundle with none);
 * `?firstrun=1` opens the first run on the server this device holds.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-first-run
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { ANDROID_SCAN_MODE_KEY, KEPT_MODEL_NAMES_KEY, KEYFRAME_CONSENT_KEY, ONBOARDING_KEY, PORTAL_SESSION_KEY, SCAN_SERVER_KEY, SHELL_SIGN_IN_PENDING_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import { SERVER_PROBLEM_COPY, serverProblemText } from '../src/ui/fp/problem-copy'
import { CHECK_TEXT } from '../src/ui/server-setting'
import { pressWay } from './support/home'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const PORTAL = 'https://hub.ci.computer'
const ORIGIN = 'https://beta-red.capybara-ulmer.ts.net:18443'
const HOST = 'beta-red.capybara-ulmer.ts.net:18443'
const DEVICE = 'urn:ci:device:made-up-hub'

type Builds = 'yes' | 'no' | 'unknown'

/** An Android app with an optional stand-in browser, holding `items` in its web storage before any page script runs. */
async function androidApp(page: Page, items: Record<string, string> = {}, browser = false): Promise<void> {
  await page.addInitScript(({ kept, browser }) => {
    ;(window as unknown as Record<string, unknown>).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {},
    }
    // Install only the two plugins the shell sign-in uses. Both ends of the exchange stay on this machine.
    if (browser) {
      const testWindow = window as unknown as { Capacitor: { Plugins: object }; opened: string }
      Object.assign(testWindow.Capacitor.Plugins, {
        Browser: { open: async ({ url }: { url: string }) => { testWindow.opened = url }, close: async () => {} },
        App: { addListener: async (name: string, run: (event: { url: string }) => void) => {
          if (name === 'appUrlOpen') window.addEventListener('test-return', (e) => run({ url: (e as CustomEvent).detail }))
        } },
      })
    }
    for (const [key, value] of Object.entries(kept)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
    }
  }, { kept: items, browser })
}

/** A JSON answer the page may read across origins. */
function answer(route: Route, status: number, body: unknown): Promise<void> {
  const origin = route.request().headers()['origin']
  return route.fulfill({
    status,
    json: body,
    headers: origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {},
  })
}

interface ServerOptions {
  builds?: Builds
  /** What /health says: a Scan server, something else, or nothing at all. */
  health?: 'scan' | 'other' | 'none'
  /** Whether the server has sign-in on: whoami without a token is then 401. */
  signIn?: boolean
}

/** The Scan server at ORIGIN. Anything it is not asked about here answers 404. */
async function scanServer(page: Page, options: ServerOptions = {}): Promise<void> {
  const { builds = 'yes', health = 'scan', signIn = false } = options
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/health') {
      if (health === 'none') return route.abort('connectionrefused')
      return answer(route, 200, health === 'scan' ? { status: 'ok', model: 'made-up' } : { hello: 'a different app' })
    }
    if (url.pathname === '/authenticate/whoami') {
      if (route.request().headers()['authorization']) return answer(route, 200, { sub: 'made-up-user', name: 'Ada' })
      return answer(route, signIn ? 401 : 404, {})
    }
    if (url.pathname === '/capabilities') {
      if (builds === 'unknown') return answer(route, 503, {})
      const status = builds === 'yes' ? 'ready' : 'missing'
      return answer(route, 200, { pipelines: [{ id: 'ingest', status: 'ready' }, { id: 'lingbot-map-reconstruct', status }] })
    }
    return answer(route, 404, { error: 'not found' })
  })
}

/** A made-up access token addressed to DEVICE: no signature, which the app never checks. */
function accessToken(): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ aud: ['ci-web-xr-scan', DEVICE], name: 'Ada' })}.made-up`
}

/** The Portal: a code, a token poll that waits until `decide()` is called and the apps on the account. */
async function portal(page: Page, outcome: 'approved' | 'declined' = 'approved'): Promise<{ decide: () => void }> {
  let decided = false
  await page.route(`${PORTAL}/api/auth/device/code`, (route) => answer(route, 200, {
    device_code: 'made-up-device-code',
    user_code: 'WDJBMJHT',
    verification_uri: `${PORTAL}/device`,
    verification_uri_complete: `${PORTAL}/device?user_code=WDJBMJHT`,
    expires_in: 300,
    interval: 1,
  }))
  await page.route(`${PORTAL}/api/auth/device/token`, (route) => {
    if (!decided) return answer(route, 400, { error: 'authorization_pending' })
    if (outcome === 'declined') return answer(route, 400, { error: 'access_denied' })
    return answer(route, 200, { access_token: accessToken(), refresh_token: 'made-up-refresh', expires_in: 3600, token_type: 'Bearer' })
  })
  await page.route(`${PORTAL}/api/users/me/apps?**`, (route) => {
    const slug = new URL(route.request().url()).searchParams.get('slug')
    const apps = slug === 'ci-web-xr-scan'
      ? [{ url: ORIGIN, deviceName: 'beta-red', reach: 'tailnet', resource: DEVICE }]
      : [{ url: 'https://memory.capybara-ulmer.ts.net', deviceName: 'beta-red', reach: 'tailnet', resource: DEVICE }]
    return answer(route, 200, { apps })
  })
  return { decide: () => { decided = true } }
}

/**
 * A Companion Hub's login in front of the Scan server, which has sign-in off: both are a Hub's defaults
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). A request with a token passes. Any other is
 * redirected to the Hub's sign-in page, and that answer doesn't admit the app's page, so there the request just fails.
 * The app's own HTTP (Capacitor's plugin, stood in for here) reads the redirect. Call it after scanServer and androidApp.
 */
async function hubLogin(page: Page): Promise<{ native: string[] }> {
  const native: string[] = []
  await page.route(`${ORIGIN}/authenticate/whoami`, (route) => answer(route, 404, {}))
  await page.route(`${ORIGIN}/authenticate/status`, (route) => answer(route, 200, { enabled: false }))
  await page.route(`${ORIGIN}/**`, (route) => route.request().headers()['authorization'] ? route.fallback() : route.abort('failed'))
  await page.exposeFunction('nativeCall', (call: string) => { native.push(call) })
  await page.addInitScript((scan) => {
    const { Capacitor, nativeCall } = window as unknown as { Capacitor: { Plugins: object }, nativeCall: (call: string) => void }
    type Call = { url: string, method: string, headers: Record<string, string>, data?: string, disableRedirects?: boolean }
    Object.assign(Capacitor.Plugins, {
      CapacitorHttp: {
        request: async ({ url, method, headers, data, disableRedirects }: Call) => {
          if (new URL(url).origin === scan) {
            nativeCall(`${method} ${new URL(url).pathname} ${disableRedirects ? 'stays' : 'follows'} ${Object.keys(headers).some((name) => /^authorization$/i.test(name)) ? 'token' : 'no token'}`)
            return { status: 302, data: '' }
          }
          const reply = await fetch(url, { method, headers, body: data })
          return { status: reply.status, data: await reply.json() }
        },
      },
    })
  }, ORIGIN)
  return { native }
}

/** The keyframe sessions the page opens on the Scan server, as they are asked for. */
function sessionsOpened(page: Page): string[] {
  const opened: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${ORIGIN}/sessions`) opened.push(request.url())
  })
  return opened
}

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key)

/** The boot has wired the first run's Start (section 0 of main()), so a tap starts the walk. */
async function bootReady(page: Page): Promise<void> {
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
}

/** The camera runs: the start screen is gone, the first run with it and points come in. */
async function walking(page: Page): Promise<void> {
  await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.locator('.fp-page')).toHaveCount(0)
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 25_000 })
  expect(await stored(page, ONBOARDING_KEY)).toBe('1')
}

function consentRecord(page: Page): Promise<{ state: string, server: string, copyVersion: number } | null> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), KEYFRAME_CONSENT_KEY)
}

test.describe('the first run', () => {
  test.setTimeout(90_000)

  test('A01 says what the design says and No server yet? leads to the start screen without a server', async ({ page }) => {
    await page.goto('/?mock=xr8&firstrun=welcome')
    const welcome = page.locator('.fp-page.fp-welcome')
    await expect(welcome).toBeVisible({ timeout: 15_000 })
    await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('Scan a room in 3D')
    await expect(welcome.getByText('Walk around a room with your phone. Your own server names what\'s in it and keeps the scan.')).toBeVisible()
    await expect(welcome.getByRole('img', { name: 'A floor plan of a room with a TV, a lamp, a rug and a cabinet on it.' })).toBeVisible()
    await expect(welcome.getByRole('heading', { level: 2 })).toHaveText('Connect your server')
    await expect(welcome.getByRole('button', { name: 'Sign in with Companion Account' })).toBeVisible()
    await expect(welcome.getByText('Finds your server and Companion Memory on your account.')).toBeVisible()
    await expect(welcome.getByRole('button', { name: 'Type the address' })).toBeVisible()

    await welcome.getByRole('button', { name: 'No server yet?' }).click()
    const sheet = page.locator('.fp-sheet.fp-no-server')
    await expect(sheet.getByText('You need a server first')).toBeVisible()
    await expect(sheet.getByText('Companion Scan keeps your scans on a server you own. The quickest way to get one is Companion Hub. Install Companion Scan from its store, then come back here.')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'How to set one up' })).toBeVisible()
    await expect(sheet.getByText('Without a server, nothing gets named and nothing is built in 3D. Your scans wait on this phone until you connect.')).toBeVisible()
    await sheet.getByRole('button', { name: 'Try it without a server' }).click()

    await expect(page.locator('.fp-page:not(.fp-home)')).toHaveCount(0)
    await expect(page.locator('#start-screen')).toBeVisible()
    expect(await stored(page, ONBOARDING_KEY)).toBe('1')
  })

  test('A03 says what each refused address is and keeps the field as typed', async ({ page }) => {
    await androidApp(page)
    await scanServer(page)
    let health: ServerOptions['health'] = 'none'
    await page.route(`${ORIGIN}/health`, (route) => (
      health === 'none' ? route.abort('connectionrefused')
        : answer(route, 200, health === 'scan' ? { status: 'ok', model: 'made-up' } : { hello: 'a different app' })
    ))
    await page.goto('/?mock=xr8&firstrun=welcome')
    await page.getByRole('button', { name: 'Type the address' }).click()
    const sheet = page.locator('.fp-sheet.fp-address')
    await expect(sheet.getByText('Your server\'s address')).toBeVisible()
    const field = sheet.getByRole('textbox', { name: 'Address' })
    await expect(field).toBeFocused()
    await expect(field).toHaveAttribute('placeholder', 'scan.example.ts.net')
    const prefix = sheet.locator('.fp-input-prefix')
    await expect(prefix).toHaveText('https://')
    const help = sheet.getByText('It\'s in Companion Hub under Apps > Companion Scan.')
    await expect(help).toBeVisible()
    const connect = sheet.getByRole('button', { name: 'Connect' })

    // A pasted https:// folds into the prefix.
    await field.fill(ORIGIN)
    await expect(field).toHaveValue(HOST)

    // http: the prefix goes, so the field reads as typed and today's words say why.
    await field.fill('http://beta-red.capybara-ulmer.ts.net')
    await expect(prefix).toBeHidden()
    await connect.click()
    await expect(sheet.getByText('Use an https:// address. The app does not send your sign-in over plain http.')).toBeVisible()
    await expect(help).toBeHidden()
    await expect(field).toHaveAttribute('aria-invalid', 'true')

    // A page's address, pasted whole: the path is refused, not dropped.
    await field.fill(`${ORIGIN}/scanner.html`)
    await expect(prefix).toBeVisible()
    await connect.click()
    await expect(sheet.getByText('That isn\'t a web address. Check for a typo.')).toBeVisible()

    await field.fill(HOST)
    await connect.click()
    await expect(sheet.getByText('No answer from that address. Check it, then check that this phone is on the same network as the server.')).toBeVisible()

    health = 'other'
    await connect.click()
    await expect(sheet.getByText('Something answered, but it isn\'t a Companion Scan server. Check the address in Companion Hub.')).toBeVisible()
    // Nothing refused was kept.
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    await expect(page.locator('.fp-welcome')).toBeVisible()
  })

  test('the typed path: an address, Connect, then Start with photos for 3D opens the camera', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await androidApp(page)
    await scanServer(page, { builds: 'yes' })
    const opened = sessionsOpened(page)
    await page.goto('/?mock=xr8&firstrun=welcome')
    await bootReady(page)
    await page.getByRole('button', { name: 'Type the address' }).click()
    const sheet = page.locator('.fp-sheet.fp-address')
    await sheet.getByRole('textbox', { name: 'Address' }).fill(HOST)
    await sheet.getByRole('button', { name: 'Connect' }).click()

    const room = page.locator('.fp-page.fp-first-room')
    await expect(room).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fp-welcome')).toHaveCount(0)
    // Check immediately. Waiting for the toast to time out would miss it covering the consent copy.
    expect(await page.locator('.fp-toast-host').getByText('Connected to beta-red').count()).toBe(0)
    await expect(room.getByRole('status')).toHaveText('Connected to beta-red')
    await expect(room.getByText('beta-red can build 3D now.')).toBeVisible()
    for (const label of ['Start with photos for 3D', 'Start without them']) {
      await expect(room.getByRole('button', { name: label })).toBeInViewport({ ratio: 1 })
    }
    await expect(room.getByText(`They go only to ${HOST}.`, { exact: false })).toBeVisible()
    expect(await stored(page, SCAN_SERVER_KEY)).toBe(ORIGIN)

    await room.getByRole('button', { name: 'Start with photos for 3D' }).click()
    await walking(page)
    expect(await consentRecord(page)).toMatchObject({ state: 'granted', server: ORIGIN, copyVersion: 1 })
    // The yes reaches the scan the tap began: it streams to the server by default (D15).
    await expect.poll(() => opened.length, { timeout: 15_000, message: 'a keyframe session opened on the server' }).toBeGreaterThan(0)
  })

  test('Android private models survive relaunch, share only by request and delete only after confirmation', async ({ page, baseURL }) => {
    // A new Android app opens in Local mode, which has no Welcome page.
    await page.addInitScript((key) => localStorage.setItem(key, 'hybrid'), ANDROID_SCAN_MODE_KEY)
    await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ 'walk.glb': 'Office' })), KEPT_MODEL_NAMES_KEY)
    await page.addInitScript(() => {
      let files = [
        { name: 'walk.glb', bytes: 1024, createdAt: '2026-12-16T08:00:00Z' },
        { name: 'room-scan-partial-abc-20261216.glb', bytes: 6372, createdAt: '2026-12-16T08:00:10Z' },
      ]
      const calls: string[][] = []
      Object.assign(window, { modelActions: calls, Capacitor: {
        isNativePlatform: () => true, getPlatform: () => 'android',
        Plugins: { App: {
          addListener: (name: string, listener: (event: { canGoBack: boolean }) => void) => {
            if (name === 'backButton') Object.assign(window, { androidBack: () => listener({ canGoBack: false }) })
          },
          minimizeApp: async () => { calls.push(['minimize']) },
        }, ScanAR: {
          writeKeptFile: async () => { throw new Error('No new scan in this test') },
          listKeptFiles: async () => ({ files: [...files] }),
          shareKeptFiles: async ({ names }: { names: string[] }) => { calls.push(['share', ...names]) },
          deleteKeptFiles: async ({ names }: { names: string[] }) => { calls.push(['delete', ...names]); files = files.filter((file) => !names.includes(file.name)) },
        } },
      } })
    })
    const uploads: string[] = []
    await page.route('https://localhost/**', async (route) => {
      const url = new URL(route.request().url())
      if (route.request().method() === 'POST') {
        uploads.push(url.pathname)
        await route.abort()
        return
      }
      await route.fulfill({ response: await route.fetch({ url: `${new URL(baseURL!).origin}${url.pathname}${url.search}` }) })
    })
    const actions = () => page.evaluate(() => (window as unknown as { modelActions: string[][] }).modelActions)
    await page.goto('https://localhost/?mock=xr8&firstrun=welcome')
    await bootReady(page)
    await page.getByRole('button', { name: 'No server yet?' }).click()
    await expect(page.getByText('Scan without a server', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Try it without a server' }).click()
    const models = page.getByRole('button', { name: 'Saved scans on this phone (2)' })
    await expect(models).toBeVisible()
    await page.goto('https://localhost/?mock=xr8')
    await bootReady(page)
    await models.click()
    const row = page.locator('.kept-model')
    await expect(row).toHaveCount(2)
    await expect(row.first()).toContainText('Partial scan')
    await expect(row.first()).toContainText('6.2 KiB')
    await expect(row.last()).not.toContainText('Partial scan')
    await expect(row.last()).toContainText('1.0 KiB')
    await expect(row.last()).toContainText('Office · ')
    await expect(row.first()).not.toContainText('Office')
    const legacy = row.last()
    const back = () => page.evaluate(() => (window as unknown as { androidBack: () => void }).androidBack())
    await legacy.getByRole('button', { name: 'Delete' }).click()
    await expect(page.locator('#sheet-confirm')).toBeVisible()
    await back()
    await expect(page.locator('#sheet-confirm')).toHaveCount(0)
    await expect(legacy).toBeVisible()
    await back()
    await expect(row).toHaveCount(0)
    await expect(models).toBeVisible()
    // On Home there is nothing left to go back to: the app goes to the background.
    expect(await actions()).toEqual([])
    await back()
    expect((await actions()).splice(0)).toEqual([['minimize']])
    await page.evaluate(() => { (window as unknown as { modelActions: string[][] }).modelActions.length = 0 })
    await models.click()
    await expect(row).toHaveCount(2)
    expect(await actions()).toEqual([])
    await legacy.getByRole('button', { name: 'Share' }).click()
    await legacy.getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('button', { name: 'Keep it' }).click()
    await expect(legacy).toBeVisible()
    expect(await actions()).toEqual([['share', 'walk.glb', 'walk.roomplan.json']])
    await legacy.getByRole('button', { name: 'Delete' }).click()
    await page.locator('#sheet-confirm').click()
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Partial scan')
    expect(await actions()).toEqual([['share', 'walk.glb', 'walk.roomplan.json'], ['delete', 'walk.glb', 'walk.roomplan.json']])
    await row.getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Delete this partial scan?')).toBeVisible()
    await page.locator('#sheet-confirm').click()
    await expect(page.getByRole('button', { name: /(3D models|Saved scans) on this phone/ })).toBeHidden()
    await expect(row).toHaveCount(0)
    expect((await actions()).at(-1)).toEqual(['delete', 'room-scan-partial-abc-20261216.glb', 'room-scan-partial-abc-20261216.roomplan.json'])
    expect(uploads).toEqual([])
  })

  test('the first server opens the outbox without loading the page again, so the first walk is kept until it is sent', async ({ page, baseURL }) => {
    // The app's own bundle is https://localhost with no port. Only there does a page have no server at all, so the dev
    // page is served at that address, file by file.
    await androidApp(page)
    await page.route('https://localhost/**', async (route) => {
      const url = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: `${new URL(baseURL!).origin}${url.pathname}${url.search}` }) })
    })
    await scanServer(page)
    const outboxes = () => page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name).filter((name) => name === 'companion-scan-outbox').length)
    await page.goto('https://localhost/?mock=xr8&firstrun=welcome')
    await bootReady(page)
    await expect(page.locator('html')).toHaveClass(/scan-no-server/)
    expect(await outboxes(), 'nothing is kept for a server there is none of').toBe(0)

    await page.getByRole('button', { name: 'Type the address' }).click()
    const sheet = page.locator('.fp-sheet.fp-address')
    await sheet.getByRole('textbox', { name: 'Address' }).fill(HOST)
    await sheet.getByRole('button', { name: 'Connect' }).click()
    await expect(page.locator('.fp-page.fp-first-room')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('html')).not.toHaveClass(/scan-no-server/)
    await expect.poll(outboxes, { message: 'the outbox is open' }).toBe(1)
  })

  test('a fresh app sends the photos of its first walk, on the page that connected its first server', async ({ page, baseURL }) => {
    // Served as the app's own bundle, as above: only there does the page open in Local mode and leave it by connecting.
    await androidApp(page)
    await page.route('https://localhost/**', async (route) => {
      const url = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: `${new URL(baseURL!).origin}${url.pathname}${url.search}` }) })
    })
    await scanServer(page)
    const opened = sessionsOpened(page)
    await page.goto('https://localhost/?mock=xr8&firstrun=welcome')
    await bootReady(page)
    await page.getByRole('button', { name: 'Type the address' }).click()
    const sheet = page.locator('.fp-sheet.fp-address')
    await sheet.getByRole('textbox', { name: 'Address' }).fill(HOST)
    await sheet.getByRole('button', { name: 'Connect' }).click()
    await page.locator('.fp-page.fp-first-room').getByRole('button', { name: 'Start with photos for 3D' }).click()
    await walking(page)
    expect(await consentRecord(page)).toMatchObject({ state: 'granted', server: ORIGIN })
    await expect.poll(() => opened.length, { timeout: 15_000, message: 'a keyframe session opened on the server' }).toBeGreaterThan(0)
    // The panel has the row that turns them off and no longer says that nothing is uploaded.
    await expect(page.locator('#panel-footer #keyframe-consent-switch')).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('#panel-footer')).not.toContainText('No uploads')
    await expect(page.locator('#panel-footer')).toContainText('Send photos to your server')
  })

  test('A02b: a typed server with sign-in on asks which sign-in and Cancel leaves the welcome page', async ({ page }) => {
    await androidApp(page)
    await scanServer(page, { signIn: true })
    await page.goto('/?mock=xr8&firstrun=welcome')
    await page.getByRole('button', { name: 'Type the address' }).click()
    await page.locator('.fp-sheet.fp-address').getByRole('textbox', { name: 'Address' }).fill(HOST)
    await page.locator('.fp-sheet.fp-address').getByRole('button', { name: 'Connect' }).click()

    const sheet = page.locator('.fp-sheet.fp-server-sign-in')
    await expect(sheet.getByText('beta-red asks you to sign in.')).toBeVisible({ timeout: 15_000 })
    await expect(sheet.getByText(HOST, { exact: true })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Sign in with Companion Account' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Sign in at beta-red instead' })).toBeVisible()
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(page.locator('.fp-welcome')).toBeVisible()
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
  })

  async function typeHost(page: Page): Promise<void> {
    await page.goto('/?mock=xr8&firstrun=welcome')
    await page.getByRole('button', { name: 'Type the address' }).click()
    const sheet = page.locator('.fp-sheet.fp-address')
    await sheet.getByRole('textbox', { name: 'Address' }).fill(HOST)
    await sheet.getByRole('button', { name: 'Connect' }).click()
  }

  test('A03 keeps the form open when whoami is unavailable', async ({ page }) => {
    await androidApp(page)
    await scanServer(page)
    await page.route(`${ORIGIN}/authenticate/whoami`, (route) => answer(route, 503, {}))
    await typeHost(page)
    await expect(page.locator('.fp-sheet.fp-address')).toContainText('No answer from that address')
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
  })

  test('A02b leaves the server alone if no system browser can open', async ({ page }) => {
    await androidApp(page)
    await scanServer(page, { signIn: true })
    await typeHost(page)
    await page.getByRole('button', { name: 'Sign in at beta-red instead' }).click()
    await expect(page.getByText('Sign-in failed. Try again.')).toBeVisible()
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    await expect(page.locator('.fp-first-room')).toHaveCount(0)
  })

  test('A02b waits for the matching app return, supports cancel and only then connects to the protected Hub', async ({ page }) => {
    await androidApp(page, {}, true)
    await scanServer(page, { signIn: true })
    await page.route(`${ORIGIN}/health`, (route) => route.request().headers()['authorization']
      ? answer(route, 200, { status: 'ok', model: 'made-up' })
      : answer(route, 401, {}))
    await page.route(`${ORIGIN}/authenticate/status`, (route) => answer(route, 200, { enabled: true }))
    await page.route(`${ORIGIN}/authenticate/shell/exchange`, (route) => answer(route, 200, { token: 'fake-server-session' }))
    const start = async () => {
      await typeHost(page)
      await page.getByRole('button', { name: 'Sign in at beta-red instead' }).click({ timeout: 7_000 })
      await page.waitForFunction(() => !!(window as unknown as { opened: string }).opened, null, { timeout: 5_000 })
      const opened = new URL(await page.evaluate(() => (window as unknown as { opened: string }).opened))
      expect(opened.origin).toBe(ORIGIN)
      expect(opened.pathname).toBe('/authenticate/oidc')
      expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
      await expect(page.locator('.fp-first-room')).toHaveCount(0)
      return opened.searchParams.get('state')
    }
    const cancelled = await start()
    await page.getByRole('dialog', { name: 'Waiting for sign-in' }).getByRole('button', { name: 'Cancel' }).click()
    expect(await stored(page, SHELL_SIGN_IN_PENDING_KEY)).toBeNull()
    const state = await start()
    const returned = (s: string | null, letter: string) => page.evaluate((url) => {
      window.dispatchEvent(new CustomEvent('test-return', { detail: url }))
    }, `com.companionintelligence.scan://auth?code=${letter.repeat(43)}&state=${s}`)
    await returned(cancelled, 'A')
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    await returned(state, 'B')
    await expect(page.locator('.fp-first-room')).toBeVisible()
    expect(await stored(page, SCAN_SERVER_KEY)).toBe(ORIGIN)
    expect(await stored(page, SHELL_SESSION_KEY)).toBe('fake-server-session')
  })

  test('the sign-in path: a code, approval, the server found, Connect, then Start without them opens the camera', async ({ page }) => {
    await androidApp(page)
    await scanServer(page, { builds: 'no' })
    // The Hub's SSO protects /health. Only /authenticate/whoami with the Portal token has confirmed the server.
    await page.route(`${ORIGIN}/health`, (route) => route.request().headers()['authorization']
      ? answer(route, 200, { status: 'ok', model: 'made-up' })
      : answer(route, 401, {}))
    const approval = await portal(page)
    const opened = sessionsOpened(page)
    await page.goto('/?mock=xr8&firstrun=welcome')
    await bootReady(page)
    await page.getByRole('button', { name: 'Sign in with Companion Account' }).click()

    const signIn = page.locator('.fp-page.fp-signin')
    await expect(signIn.getByRole('heading', { level: 1 })).toHaveText('Sign in with Companion Account')
    await expect(signIn.locator('.fp-signin-code')).toHaveText('WDJB-MJHT', { timeout: 15_000 })
    await expect(signIn.getByText(/^Expires in [45]:\d\d$/)).toBeVisible()
    await expect(signIn.getByText('Open the sign-in page to approve this phone, or enter the code on another device at', { exact: false })).toBeVisible()
    await expect(signIn.getByText('hub.ci.computer/device.')).toBeVisible()
    await expect(signIn.getByRole('button', { name: 'Open sign-in page' })).toBeVisible()
    await expect(signIn.getByRole('button', { name: 'Copy code' })).toBeVisible()
    await expect(signIn.getByText('Waiting for approval')).toBeVisible()
    await expect(signIn.getByRole('button', { name: 'New code' })).toBeVisible()
    await expect(signIn.getByRole('button', { name: 'Back' })).toBeVisible()

    approval.decide()
    const found = page.locator('.fp-sheet.fp-found')
    await expect(found.getByText('Connect to beta-red?')).toBeVisible({ timeout: 15_000 })
    await expect(found.getByText(HOST, { exact: true })).toBeVisible()
    await expect(found.getByText('Found on your account, with Companion Memory. This phone sends its scans to your server. You choose if Memory gets them.')).toBeVisible()
    // Nothing connects before Connect.
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    await found.getByRole('button', { name: 'Connect' }).click()

    const room = page.locator('.fp-page.fp-first-room')
    await expect(room).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fp-signin')).toHaveCount(0)
    await expect(page.locator('.fp-welcome')).toHaveCount(0)
    expect(await stored(page, SCAN_SERVER_KEY)).toBe(ORIGIN)
    await expect(room.getByText('beta-red can\'t build 3D yet. It keeps the photos for later.')).toBeVisible()

    await room.getByRole('button', { name: 'Start without them' }).click()
    await walking(page)
    expect(await consentRecord(page)).toMatchObject({ state: 'withdrawn', server: ORIGIN })
    expect(opened, 'a no sends nothing').toEqual([])
  })

  test('the Hub sign-in explanation and both actions fit in landscape', async ({ page }) => {
    await androidApp(page)
    await scanServer(page)
    await hubLogin(page)
    await typeHost(page)
    const sheet = page.getByRole('dialog', { name: 'Sign in to connect to beta-red' })
    await expect(sheet).toHaveAccessibleDescription(CHECK_TEXT.redirected)
    await page.setViewportSize({ width: 720, height: 360 })
    await expect(sheet.getByText(HOST, { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(sheet.getByText(CHECK_TEXT.redirected)).toBeInViewport({ ratio: 1 })
    await expect(sheet.getByRole('button', { name: 'Sign in with Companion Account' })).toBeInViewport({ ratio: 1 })
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(page.locator('.fp-welcome')).toBeVisible()
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
  })

  test('signing in from a refused video keeps Connect open and leaves the old selection behind', async ({ page }) => {
    await androidApp(page, { [SCAN_SERVER_KEY]: ORIGIN, [SHELL_SESSION_KEY]: 'old-sign-in', [ONBOARDING_KEY]: '1' })
    await scanServer(page)
    await hubLogin(page)
    const approval = await portal(page)
    const home = { projectId: 'home', name: 'Home', floors: [], areas: [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' }], createdAt: 1, updatedAt: 1, revision: 1 }
    await page.route(`${ORIGIN}/projects`, (route) => answer(route, 200, [home]))
    await page.route(`${ORIGIN}/projects/home`, (route) => answer(route, 200, home))
    await page.route(`${ORIGIN}/projects/home/world`, (route) => answer(route, 200, { scans: [], things: [], jobs: [], editPatches: [], comments: [] }))
    await page.route(`${ORIGIN}/health`, (route) => route.request().headers()['authorization'] === 'Bearer old-sign-in'
      ? route.abort('failed') : route.fallback())
    let attempted = 0
    await page.route(`${ORIGIN}/ingest-video`, (route) => {
      attempted++
      return route.abort('failed')
    })
    await page.goto('/?mock=xr8&project=home')
    await pressWay(page, 'video')
    const picking = page.waitForEvent('filechooser')
    await page.locator('#upload-choose').click()
    await (await picking).setFiles({ name: 'kitchen.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(2048) })
    await page.locator('#upload-change-saves').click()
    await page.locator('#upload-room-name').fill('Kitchen')
    await page.locator('#upload-saves-done').click()
    await page.locator('#upload-send').click()
    const card = page.locator('#upload-sign-in')
    await expect(card).toContainText('choose the files again.')
    await card.getByRole('button', { name: 'Sign in' }).click()
    await page.locator('.fp-server-sign-in').getByRole('button', { name: 'Sign in with Companion Account' }).click()
    await expect(page.locator('.fp-signin-code')).toBeVisible()
    approval.decide()
    await page.locator('.fp-found').getByRole('button', { name: 'Connect' }).click({ timeout: 15_000 })
    await expect(page.locator('#upload')).toHaveCount(0)
    await expect.poll(() => stored(page, SHELL_SESSION_KEY)).toBeNull()
    await expect.poll(async () => JSON.parse((await stored(page, PORTAL_SESSION_KEY)) ?? '{}').scan).toBe(ORIGIN)
    expect(attempted).toBe(1)
  })

  test('on a Companion Hub with its defaults, a typed address leads to the account, which connects. Once that sign-in is gone, Home asks for it', async ({ page }) => {
    await androidApp(page)
    await scanServer(page)
    const hub = await hubLogin(page)
    const approval = await portal(page)
    await typeHost(page)

    const asks = page.locator('.fp-sheet.fp-server-sign-in')
    await expect(asks.getByText('Sign in to connect to beta-red')).toBeVisible({ timeout: 15_000 })
    await expect(asks.getByText(CHECK_TEXT.redirected)).toBeVisible()
    await expect(asks.getByRole('button')).toHaveText(['Sign in with Companion Account', 'Cancel'])
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    expect(hub.native, 'asked once more by the app itself').toEqual(['GET /health stays no token'])

    await asks.getByRole('button', { name: 'Sign in with Companion Account' }).click()
    approval.decide()
    const health = page.waitForRequest(`${ORIGIN}/health`)
    await page.locator('.fp-sheet.fp-found').getByRole('button', { name: 'Connect' }).click({ timeout: 15_000 })
    expect((await health).headers()['authorization']).toMatch(/^Bearer /)
    await expect(page.locator('.fp-page.fp-first-room')).toBeVisible({ timeout: 15_000 })
    expect(await stored(page, SCAN_SERVER_KEY)).toBe(ORIGIN)

    // Signed out of the account, or its sign-in ended: the server stays this phone's, and the Hub turns the app away.
    await page.evaluate(([session, onboarded]) => { localStorage.removeItem(session!); localStorage.setItem(onboarded!, '1') }, [PORTAL_SESSION_KEY, ONBOARDING_KEY])
    await page.goto('/?mock=xr8')
    const card = page.locator('.fp-home-banner')
    await expect(card).toContainText(serverProblemText({ kind: 'sign-in' }, 'beta-red'), { timeout: 20_000 })
    await card.getByRole('button', { name: SERVER_PROBLEM_COPY.signIn }).click()
    await expect(asks.getByRole('button')).toHaveText(['Sign in with Companion Account', 'Cancel'])
  })

  test('on a Companion Hub with its defaults, Settings names the account and signs it out, with no QR or code, which that login turns away', async ({ page }) => {
    await androidApp(page, {
      [SCAN_SERVER_KEY]: ORIGIN,
      [ONBOARDING_KEY]: '1',
      [PORTAL_SESSION_KEY]: JSON.stringify({
        portal: PORTAL, accessToken: accessToken(), refreshToken: 'made-up-refresh', expiresAt: Date.now() + 3_600_000, device: DEVICE,
        scan: ORIGIN, scanName: 'beta-red', account: 'Ada',
      }),
    })
    await scanServer(page)
    const hub = await hubLogin(page)
    await portal(page)
    await page.route(`${PORTAL}/api/auth/oauth2/revoke`, (route) => answer(route, 200, {}))
    await page.goto('/?mock=xr8')
    await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 })
    const settings = page.locator('.fp-page.fp-settings')
    await expect(settings.locator('.fp-set-server .fp-pill')).toHaveText('Connected')
    const row = settings.locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: /^Account$/ }) })
    await expect(row).toHaveText('Account')
    expect(hub.native, 'asked by the app itself, as pairing would ask').toEqual(['GET /authenticate/pair/status stays no token'])

    await row.click()
    const account = page.locator('.fp-page.fp-set-account')
    await expect(account.getByText('Signed in as Ada.')).toBeVisible()
    await expect(account.getByRole('button')).toHaveText(['Settings', /^Manage or delete account/, 'Sign out'])
    await account.getByRole('button', { name: 'Sign out' }).click()

    // The way back in is the account alone.
    await expect(account.getByRole('button')).toHaveText(['Settings', 'Sign in with Companion Account', /^Manage or delete account/])
    expect(await stored(page, PORTAL_SESSION_KEY)).toBeNull()
    await account.getByRole('button', { name: 'Sign in with Companion Account' }).click()
    await page.locator('.fp-sheet.fp-server-sign-in').getByRole('button', { name: 'Sign in with Companion Account' }).click()
    await expect(page.locator('.fp-signin-code')).toHaveText('WDJB-MJHT')
    await expect(page.locator('.fp-signin').getByRole('button', { name: 'Scan sign-in QR' })).toHaveCount(0)
  })

  test('on a Companion Hub with its defaults, Help and Check capture setup name the account, then ask for it once it is gone, with no QR or code', async ({ page }) => {
    await androidApp(page, {
      [SCAN_SERVER_KEY]: ORIGIN,
      [ONBOARDING_KEY]: '1',
      [PORTAL_SESSION_KEY]: JSON.stringify({
        portal: PORTAL, accessToken: accessToken(), refreshToken: 'made-up-refresh', expiresAt: Date.now() + 3_600_000, device: DEVICE,
        scan: ORIGIN, scanName: 'beta-red', account: 'Ada',
      }),
    })
    await scanServer(page)
    await hubLogin(page)
    await portal(page)
    await page.route(`${PORTAL}/api/auth/oauth2/revoke`, (route) => answer(route, 200, {}))
    await page.goto('/?mock=xr8')
    const open = async (row: string) => {
      await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 })
      await page.locator('.fp-page.fp-settings .fp-row').filter({ hasText: row }).click()
    }
    const capture = page.locator('.fp-pair-sheet')
    const account = capture.locator('.fp-pair-facts > div').filter({ has: page.locator('dt', { hasText: /^Account$/ }) }).locator('dd')
    await open('Check capture setup')
    await expect(account).toHaveText('Ada')
    await capture.getByRole('button', { name: 'Close' }).click()

    await open('Help and tips')
    await page.locator('#onboard-next-btn').click()
    const help = page.locator('#ftue-status')
    await expect(help.locator('li').filter({ hasText: 'Sign-in' })).toContainText('Signed in.')
    await help.getByRole('button', { name: 'Sign out' }).click()
    await expect(help).toContainText(serverProblemText({ kind: 'sign-in' }, HOST))
    await expect(help.getByRole('button')).toHaveText(['Change', 'Legal notices'])
    await help.getByText('Sign in with Companion Account').click()
    const window = page.locator('.cs-portal')
    await expect(window.locator('[data-part="code"]')).toHaveText('WDJB-MJHT')
    await expect(window.getByRole('button')).toHaveText(['Open sign-in page', 'Copy code', 'New code', 'Cancel'])
    await window.getByRole('button', { name: 'Cancel' }).click()
    await page.locator('#onboard-next-btn').click()

    await open('Check capture setup')
    await expect(capture).toContainText(serverProblemText({ kind: 'sign-in' }, 'beta-red'))
    await capture.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.locator('.fp-sheet.fp-server-sign-in').getByRole('button')).toHaveText(['Sign in with Companion Account', 'Cancel'])
  })

  for (const [status, explanation] of [
    [401, 'It does not take this sign-in yet'],
    [403, 'It does not let this account in'],
  ] as const) {
    test(`A02 keeps the current server when whoami returns ${status} even if health is public`, async ({ page }) => {
      await androidApp(page)
      await scanServer(page)
      await page.route(`${ORIGIN}/authenticate/whoami`, (route) => answer(route, status, {}))
      const approval = await portal(page)
      await page.goto('/?mock=xr8&firstrun=welcome')
      await page.getByRole('button', { name: 'Sign in with Companion Account' }).click()
      approval.decide()
      const error = page.locator('.fp-signin-error')
      await expect(error).toContainText(explanation, { timeout: 10_000 })
      await expect(error.getByRole('button', { name: 'New code' })).toBeVisible()
      await expect(error.getByRole('button', { name: 'Type the address' })).toBeVisible()
      await expect(page.locator('.fp-sheet.fp-found')).toHaveCount(0)
      expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
    })
  }

  test('A02 still verifies health when the server has no sign-in routes', async ({ page }) => {
    await androidApp(page)
    await scanServer(page, { health: 'other' })
    await page.route(`${ORIGIN}/authenticate/whoami`, (route) => answer(route, 404, {}))
    const approval = await portal(page)
    await page.goto('/?mock=xr8&firstrun=welcome')
    await page.getByRole('button', { name: 'Sign in with Companion Account' }).click()
    approval.decide()
    await page.locator('.fp-sheet.fp-found').getByRole('button', { name: 'Connect' }).click()
    await expect(page.locator('.fp-signin-error')).toContainText("it didn't answer from here")
    expect(await stored(page, SCAN_SERVER_KEY)).toBeNull()
  })

  test('a declined sign-in says so and offers a new code', async ({ page }) => {
    await androidApp(page)
    const approval = await portal(page, 'declined')
    await page.goto('/?mock=xr8&firstrun=welcome')
    await page.getByRole('button', { name: 'Sign in with Companion Account' }).click()
    const signIn = page.locator('.fp-page.fp-signin')
    await expect(signIn.locator('.fp-signin-code')).toHaveText('WDJB-MJHT', { timeout: 15_000 })
    approval.decide()
    await expect(signIn.getByText('The sign-in was declined. Get a new code to try again.')).toBeVisible({ timeout: 15_000 })
    await expect(signIn.getByRole('button', { name: 'New code' })).toBeVisible()
  })

  for (const [builds, get, server] of [
    ['yes', 'The room as a 3D model, the things in it with a photo of each and a plan of the floor.', 'beta-red can build 3D now.'],
    ['no', 'The things in the room with a photo of each, a rough plan of the floor and 3D dots.',
      'beta-red can\'t build 3D yet. It keeps the photos for later.'],
    ['unknown', 'The things in the room with a photo of each and a rough plan of the floor.',
      'beta-red didn\'t say if it builds 3D. It keeps the photos for later.'],
  ] as const) {
    test(`A04 for a server whose report says ${builds}`, async ({ page }) => {
      await androidApp(page, { [SCAN_SERVER_KEY]: ORIGIN })
      await scanServer(page, { builds })
      await page.goto('/?mock=xr8&firstrun=1')
      const room = page.locator('.fp-page.fp-first-room')
      await expect(room).toBeVisible({ timeout: 15_000 })
      await expect(room.getByRole('status')).toHaveText('Connected to beta-red')
      await expect(room.getByRole('heading', { level: 1 })).toHaveText('Your first room')
      await expect(room.locator('.fp-tips li')).toHaveText([
        'Hold your phone up', 'Walk slowly along the walls', 'Tilt down to the floor, then up to the ceiling',
      ])
      await expect(room.getByRole('heading', { name: 'You\'ll get' })).toBeVisible()
      await expect(room.getByText(get)).toBeVisible()
      await expect(room.getByRole('heading', { name: 'Send photos for 3D?' })).toBeVisible()
      await expect(room.getByText('While you walk, your phone sends camera photos and where it stood to your server, which builds the room in 3D from them. Photos can show people, screens and papers.')).toBeVisible()
      await expect(room.locator(`.fp-ask-server.is-${builds}`)).toHaveText(server)
      await expect(room.locator('.fp-ask-where')).toHaveText(`They go only to ${HOST}. To stop at any time, tap Sending on the camera. Photos already sent stay on your server until you delete them.`)
      const starts = room.getByRole('group', { name: 'Send photos for 3D?' }).getByRole('button')
      await expect(starts).toHaveText(['Start with photos for 3D', 'Start without them'])
      // The same style and the same size, so no is as easy as yes.
      const sizes = await starts.evaluateAll((buttons) => buttons.map((b) => [b.className, b.getBoundingClientRect().width, b.getBoundingClientRect().height]))
      expect(sizes[0]).toEqual(sizes[1])
      await expect(room.getByRole('button', { name: 'Other ways to scan' })).toBeVisible()
    })
  }

  test('A04 with photos already answered yes for this server: one line and one Start', async ({ page }) => {
    await androidApp(page, {
      [SCAN_SERVER_KEY]: ORIGIN,
      [KEYFRAME_CONSENT_KEY]: JSON.stringify({ state: 'granted', at: '2026-12-01T10:00:00.000Z', copyVersion: 1, server: ORIGIN }),
    })
    await scanServer(page)
    await page.goto('/?mock=xr8&firstrun=1')
    const room = page.locator('.fp-page.fp-first-room')
    await expect(room.getByText('Photos for 3D are on. Change it in Settings.')).toBeVisible({ timeout: 15_000 })
    await expect(room.locator('.fp-ask')).toHaveCount(0)
    await expect(room.locator('.fp-starts').getByRole('button')).toHaveText(['Start with photos for 3D'])
  })

  test('after the first run, a reload opens where an existing install does', async ({ page }) => {
    await androidApp(page, { [SCAN_SERVER_KEY]: ORIGIN })
    await scanServer(page)
    await page.goto('/?mock=xr8&firstrun=1')
    await bootReady(page)
    await page.getByRole('button', { name: 'Start with photos for 3D' }).click()
    await walking(page)
    await page.goto('/?mock=xr8&firstrun=welcome')
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fp-page:not(.fp-home)')).toHaveCount(0)
    await expect(page.locator('#onboarding-overlay')).toBeHidden()
  })
})

test.describe('the first run before the camera is allowed', () => {
  // The project grants the camera; a phone on its first run has not.
  test.use({ permissions: [] })

  test('A04 says the camera prompt comes next', async ({ page }) => {
    await androidApp(page, { [SCAN_SERVER_KEY]: ORIGIN })
    await scanServer(page)
    await page.goto('/?mock=xr8&firstrun=1')
    const room = page.locator('.fp-page.fp-first-room')
    await expect(room).toBeVisible({ timeout: 15_000 })
    await expect(room.locator('.fp-starts + .fp-primer')).toHaveText('Your phone asks to use the camera next.')
  })
})

for (const theme of ['dark', 'light'] as const) {
  test.describe(`the first run in the ${theme} theme`, () => {
    test.use({ colorScheme: theme })

    test(`A01 and A04 are drawn in the ${theme} theme and fit 411 px`, async ({ page }, testInfo) => {
      await androidApp(page, { [SCAN_SERVER_KEY]: ORIGIN })
      await scanServer(page)
      const fits = async (selector: string) => {
        const page_ = page.locator(selector)
        await expect(page_).toBeVisible({ timeout: 15_000 })
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        const width = await page_.evaluate((el) => {
          const body = el.querySelector('.fp-page-body') as HTMLElement
          return { scroll: body.scrollWidth, client: body.clientWidth, ground: getComputedStyle(el).backgroundColor }
        })
        expect(width.scroll, `${selector} has nothing wider than the screen`).toBeLessThanOrEqual(width.client)
        await page.screenshot({ path: testInfo.outputPath(`${selector.replace(/\W+/g, '-')}-${theme}.png`) })
        return width.ground
      }
      await page.goto('/?mock=xr8&firstrun=welcome')
      const welcome = await fits('.fp-page.fp-welcome')
      await page.goto('/?mock=xr8&firstrun=1')
      const room = await fits('.fp-page.fp-first-room')
      expect(welcome).toBe(room)
      // Mist in the light theme, the dark ground otherwise.
      if (theme === 'light') expect(welcome).toBe('rgb(243, 250, 247)')
      else expect(welcome).not.toBe('rgb(243, 250, 247)')
    })
  })
}
