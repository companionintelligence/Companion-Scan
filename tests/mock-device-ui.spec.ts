/** Small-screen editor and Scan server setup. No live Portal, account, or remote Scan server. */
import { expect, test, type Page } from '@playwright/test'
import { ANDROID_SCAN_MODE_KEY, PORTAL_ADDRESS_KEY, SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'
import { openScanPanel } from './support/editor-page'

test.setTimeout(120_000)
test.use({ serviceWorkers: 'block', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true })

const PORTAL = 'https://portal.example.invalid'
const SERVER = 'https://scan-on-a-long-hostname.example-device-pool.ts.net.invalid:12345'

test.beforeEach(async ({ page }) => {
  // page.route handles HTTP only. Keep the simulated phone's event stream and dev socket local too.
  await page.routeWebSocket('**/*', () => {})
})

async function phoneApp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = {
      isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {},
    }
  })
}

test('the short phone header leaves the title clear of pairing and Settings', async ({ page }) => {
  await page.route('**/authenticate/whoami', route => route.fulfill({ status: 401 }))
  await page.route('**/authenticate/pair/status', route => route.fulfill({ json: { enabled: true } }))
  await page.goto('/?mock=xr8')
  const bar = page.locator('#home-topbar')
  const pair = bar.getByRole('button', { name: 'Sign in with QR or code' })
  await expect(pair).toBeVisible({ timeout: 30_000 })
  const title = (await bar.locator('.fp-brand').boundingBox())!
  const action = (await pair.boundingBox())!
  const settings = (await bar.getByRole('button', { name: 'Settings' }).boundingBox())!
  expect(title.x + title.width).toBeLessThanOrEqual(action.x)
  expect(action.x + action.width).toBeLessThanOrEqual(settings.x)
  expect(settings.x + settings.width).toBeLessThanOrEqual(320)
})

async function freshPhone(page: Page, baseURL: string | undefined): Promise<void> {
  await phoneApp(page)
  // A new Android app opens in Local mode, which asks for no server.
  await page.addInitScript(values => values.forEach(([key, value]) => localStorage.setItem(key, value)),
    [[PORTAL_ADDRESS_KEY, PORTAL], [ANDROID_SCAN_MODE_KEY, 'hybrid']] as const)
  // A live-reload page has a server of its own. Serve the bundle at the same origin as the Android app instead.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://localhost') return route.abort()
    const response = await page.request.get(baseURL + url.pathname + url.search)
    return route.fulfill({ response })
  })
  await page.goto('https://localhost/?mock=xr8')
  const add = page.locator('#home-connect')
  await expect(add).toBeVisible({ timeout: 30_000 })
  await add.tap()
}

test('Add server on a fresh phone offers account discovery and keeps manual entry', async ({ page, baseURL }) => {
  await freshPhone(page, baseURL)
  const welcome = page.locator('.fp-welcome')
  await expect(welcome.getByRole('button', { name: 'Sign in with Companion Account' })).toBeVisible()
  await expect(welcome.getByRole('button', { name: 'Scan sign-in QR' })).toBeVisible()
  await welcome.getByRole('button', { name: 'Type the address' }).tap()
  const server = page.locator('.fp-sheet.fp-address')
  const field = server.getByRole('textbox', { name: 'Address' })
  await field.fill(SERVER)
  await expect(field).toHaveValue(new URL(SERVER).host)
  await server.getByRole('button', { name: 'Connect' }).tap()
  await expect(server).toContainText('No answer from that address')
  await expect(field).toHaveValue(new URL(SERVER).host)
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
})

test('an approved account finds the Hub tailnet server and asks before connecting', async ({ page, baseURL }) => {
  await freshPhone(page, baseURL)
  const resource = 'urn:ci:device:example-hub'
  const claims = Buffer.from(JSON.stringify({ aud: resource, name: 'Ada' })).toString('base64url')
  const token = 'mock.' + claims + '.mock'
  await page.route(PORTAL + '/api/auth/device/code', route => route.fulfill({ json: {
    device_code: 'stub-code', user_code: 'TESTCODE', verification_uri: PORTAL + '/device', expires_in: 300, interval: 1,
  } }))
  await page.route(PORTAL + '/api/auth/device/token', route => route.fulfill({ json: {
    access_token: token, refresh_token: 'mock-refresh', expires_in: 3600,
  } }))
  await page.route(PORTAL + '/api/users/me/apps?*', route => {
    const scan = new URL(route.request().url()).searchParams.get('slug') === 'ci-web-xr-scan'
    return route.fulfill({ json: { apps: scan ? [{ url: SERVER, deviceName: 'Test Hub', reach: 'tailnet', resource }] : [] } })
  })
  await page.route(SERVER + '/authenticate/whoami', route => route.fulfill({
    status: route.request().headers()['authorization'] === 'Bearer ' + token ? 200 : 401,
    json: { sub: 'test', name: 'Ada' },
  }))
  await page.getByRole('button', { name: 'Sign in with Companion Account' }).tap()
  const found = page.locator('.fp-sheet.fp-found')
  await expect(found.getByText(new URL(SERVER).host, { exact: true })).toBeVisible({ timeout: 20_000 })
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
  await found.getByRole('button', { name: 'Connect' }).tap()
  await expect(page.locator('.fp-first-room')).toBeVisible()
  await expect(page.locator('.fp-signin, .fp-welcome, .fp-found')).toHaveCount(0)
  await expect(page.locator('body')).toHaveAttribute('data-account', 'signed-in')
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBe(SERVER)
})

test('the editor loads the new server even if the dialog closes while it is testing', async ({ page }) => {
  await phoneApp(page)
  // Begin from the same loaded Place whether the local test server has no scans or several large homes.
  await mockTinyPlace(page, [{ id: 'loft', name: 'Loft', capturedAt: '2026-12-01T00:00:00.000Z' }])
  await page.route(SERVER + '/**', route => route.abort())
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(SERVER + '/health', async route => { await pending; await route.abort() })
  try {
    await openTinyPlace(page, 1)
    await tinyPlaceLoaded(page)
    const dialog = page.getByRole('dialog', { name: 'Scan server' })
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    const address = dialog.getByLabel('Scan server address')
    await address.fill('http://example.org')
    await dialog.getByRole('button', { name: 'Test', exact: true }).tap()
    await expect(address).toHaveAttribute('aria-invalid', 'true')
    await address.fill(SERVER)
    await expect(dialog.getByRole('status')).toBeEmpty()
    await dialog.getByRole('button', { name: 'Save' }).tap()
    await expect(address).toHaveJSProperty('readOnly', true)
    await expect(dialog.getByRole('status')).toContainText('Saved. Testing')
    const reload = page.waitForEvent('framenavigated', { predicate: f => f === page.mainFrame(), timeout: 30_000 })
    await Promise.all([reload, dialog.getByRole('button', { name: 'Close' }).tap()])
    await expect(page.locator('#account-menu .ed-menu')).toContainText(`Scan server: ${new URL(SERVER).host}`, { timeout: 30_000 })
    await expect(page.locator('.scan-item')).toHaveCount(0)
    await page.locator('#rest-menu > summary').tap()
    await page.locator('#rest-menu [data-opens="account-menu"]').tap()
    await expect(page.locator('#shell-server-link')).toBeVisible()
    expect(await page.locator('#account-menu .ed-menu').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  } finally {
    release()
  }
})

test('an empty Place\'s button, the sheets\' buttons and the top bar fit on phones', async ({ page }) => {
  await mockTinyPlace(page, [])
  await openTinyPlace(page, 0)
  await expect(page.locator('.placeholder-action')).toBeVisible({ timeout: 30_000 })
  await tinyPlaceLoaded(page)
  await expect(page.locator('#sidebar-reopen-tab')).toBeVisible({ timeout: 30_000 })
  for (const [width, height] of [[320, 568], [360, 640], [393, 852], [568, 320]] as const) {
    await page.setViewportSize({ width, height })
    const action = page.locator('.placeholder-action')
    // Centre and corners must reach the action itself, even beside the floating scale.
    expect.soft(await action.evaluate(el => {
      const { left, top, width, height } = el.getBoundingClientRect()
      return [0.1, 0.5, 0.9].every(x => [0.2, 0.8].every(y =>
        el.contains(document.elementFromPoint(left + width * x, top + height * y))))
    }), 'Scan this Place at ' + width).toBe(true)
    // With nothing picked there is no second sheet to open.
    await expect(page.locator('#details-reopen-tab')).toBeHidden()
    expect.soft(await page.locator('#top-toolbar').evaluate(el => el.scrollWidth - el.clientWidth), 'the top bar at ' + width).toBe(0)
    // An empty Place has a capture prompt instead of the tools. Show stays, with External splat in it.
    await expect(page.locator('#btn-plan')).toBeHidden()
    await expect(page.locator('#show-menu > summary')).toBeVisible()
  }
})

test('Show and the left panel\'s tabs fit on phones, tablets and computers', async ({ page }) => {
  await mockTinyPlace(page, [{ id: 'loft', name: 'Loft', capturedAt: '2026-12-01T00:00:00.000Z' }])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await page.locator('#sidebar-reopen-tab').tap()
  for (const [width, height] of [[320, 568], [393, 852], [820, 1180], [1366, 830]] as const) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('#sidebar-tabs .ed-tab:visible').first()).toBeVisible()
    await page.locator('#show-menu > summary').tap()
    const panel = page.locator('#show-panel')
    await expect(panel).toBeVisible()
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth), 'Show at ' + width).toBe(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => page.locator('#sidebar-tabs .ed-tab:visible').evaluateAll(labels =>
      labels.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent)
    ), { message: 'Uncut tab labels at ' + width }).toEqual([])
  }
})

test('a loaded Place keeps the list button in the tools, clear of the button for what is picked', async ({ page }) => {
  await mockTinyPlace(page, [{ id: 'loft', name: 'Loft', capturedAt: '2026-12-01T00:00:00.000Z' }])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await expect(page.locator('#tool-dock')).toBeVisible()
  // The second button names what is picked, so something has to be.
  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('loft'))
  await expect(page.locator('#details-reopen-tab')).toBeVisible()
  for (const [width, height] of [[320, 568], [360, 640], [393, 852], [568, 320]] as const) {
    await page.setViewportSize({ width, height })
    const details = (await page.locator('#details-reopen-tab').boundingBox())!
    const tools = (await page.locator('#tool-dock').boundingBox())!
    expect.soft(tools.y + tools.height <= details.y || tools.x + tools.width <= details.x, 'tools at ' + width).toBe(true)
    await expect(page.locator('#tool-dock > #sidebar-reopen-tab')).toBeInViewport({ ratio: 1 })
  }
})

test('a saved server accepts the short code on Your first room without opening the camera', async ({ page }) => {
  await phoneApp(page)
  await page.addInitScript(([key, server]) => {
    localStorage.setItem(key, server)
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset['asked'] = 'yes'
      throw new Error('camera off')
    }
  }, [SCAN_SERVER_KEY, SERVER] as const)
  const joined: unknown[] = []
  await page.route(SERVER + '/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/authenticate/whoami') return route.fulfill(request.headers()['authorization']
      ? { json: { sub: 'test', name: 'Ada' } } : { status: 401, json: {} })
    if (path === '/authenticate/pair/status') return route.fulfill({ json: { enabled: true } })
    if (path === '/authenticate/pair/join') {
      joined.push(request.postDataJSON().invite)
      return route.fulfill({ json: { deviceCode: 'B'.repeat(43), match: '012345', expiresIn: 60 } })
    }
    if (path === '/authenticate/pair/token') return route.fulfill({ json: { token: 'mock-session' } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto('/?mock=xr8&firstrun=1')
  const room = page.locator('.fp-first-room')
  const enter = room.getByRole('button', { name: 'Enter code' })
  await enter.tap({ timeout: 20_000 })
  const dialog = page.getByRole('dialog', { name: 'Sign in with a code' })
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await dialog.getByRole('textbox').fill('abcdefgh')
  await dialog.getByRole('button', { name: 'Use code' }).tap()
  await expect(dialog).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('body')).toHaveAttribute('data-account', 'signed-in')
  await expect(enter).toHaveCount(0)
  await expect(room.locator('.fp-starts button').first()).toBeVisible()
  await expect(page.locator('body')).not.toHaveAttribute('data-asked', 'yes')
  expect(joined).toEqual(['ABCD-EFGH'])
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBe(SERVER)
})

test('retrying the saved server clears the offline message without requiring a new save', async ({ page }) => {
  await phoneApp(page)
  await page.addInitScript(([key, server]) => localStorage.setItem(key, server), [SCAN_SERVER_KEY, SERVER] as const)
  let online = false
  await page.route(SERVER + '/**', route => {
    if (!online) return route.abort()
    const path = new URL(route.request().url()).pathname
    if (path === '/health') return route.fulfill({ json: { status: 'ok', model: 'test', engineLoadState: 'ready' } })
    if (path === '/authenticate/status' || path === '/authenticate/pair/status') return route.fulfill({ json: { enabled: true } })
    return route.fulfill({ status: 401 })
  })
  await page.goto('/?mock=xr8&onboarding=1')
  await page.locator('#onboard-next-btn').tap()
  const status = page.locator('#ftue-status')
  await expect(status).toContainText('did not answer', { timeout: 30_000 })
  const change = status.getByRole('button', { name: 'Change' })
  await change.tap()
  online = true
  await status.getByRole('button', { name: 'Test', exact: true }).tap()
  await expect(status).toContainText('A Scan server answered.')
  await expect(status).not.toContainText('did not answer')
  await status.getByRole('button', { name: 'Cancel' }).tap()
  await expect(status.getByRole('link', { name: 'Sign in with Companion Account' })).toBeVisible()
  await expect(status.getByRole('button', { name: 'Scan QR' })).toBeVisible()
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { document.body.dataset['asked'] = 'yes'; throw new Error('no camera') }
  })
  await status.getByRole('button', { name: 'Enter code' }).tap()
  const dialog = page.getByRole('dialog', { name: 'Sign in with a code' })
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Use code' })).toBeVisible()
  await expect(page.locator('body')).not.toHaveAttribute('data-asked', 'yes')
})

test('a scan\'s Advanced shows full quality tier names on phones and desktops', async ({ page }) => {
  await mockTinyPlace(page, [{ id: 'loft', name: 'Loft', capturedAt: '2026-12-01T00:00:00.000Z' }])
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await openScanPanel(page)
  const tiers = page.locator('#quality-stepper .quality-step-label')
  await expect(tiers).toHaveText(['Preview', 'Reconstructed', 'Photoreal'])
  for (const [width, height] of [[320, 568], [820, 1180], [1280, 720]] as const) {
    await page.setViewportSize({ width, height })
    await expect(tiers.first()).toBeVisible()
    await expect.poll(() => tiers.evaluateAll(labels => labels.filter(el =>
      el.scrollWidth > el.clientWidth || el.scrollHeight > Math.ceil(parseFloat(getComputedStyle(el).lineHeight))
    ).map(el => el.textContent)), { message: 'One line per tier at ' + width }).toEqual([])
  }
})

test('the desktop shell shows the entire empty Place title beside Scan and Hide panel', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {} })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/viewer.html')
  const title = page.locator('#toolbar-project-name')
  await expect(title).toHaveText('No Place open', { timeout: 30_000 })
  await expect(page.locator('#shell-scan-link')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  for (const width of [1440, 1100]) {
    await page.setViewportSize({ width, height: 960 })
    expect(await title.evaluate(el => el.scrollWidth - el.clientWidth), 'full title at ' + width).toBe(0)
    expect(await page.locator('#top-toolbar').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(page.locator('#btn-share')).toBeInViewport({ ratio: 1 })
  }
})

test('the scan menu meets the pinned bar so content cannot peek through the gap', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 842 })
  await page.route('**/projects', route => route.fulfill({ json: [] }))
  await page.goto('/?mock=xr8')
  const more = page.locator('#home-ways-more')
  await more.tap()
  const menu = page.locator('#home-ways-panel')
  const actions = page.locator('.fp-pinned.fp-home-actions')
  await expect(menu).toBeVisible()
  for (const [width, height] of [[412, 842], [1024, 768], [412, 480]] as const) {
    await page.setViewportSize({ width, height })
    const panel = (await menu.boundingBox())!
    const bar = (await actions.boundingBox())!
    expect(Math.abs(panel.y + panel.height - bar.y), 'menu meets bar at ' + width).toBeLessThanOrEqual(1)
    await expect(more).toBeInViewport({ ratio: 1 })
  }
  const last = menu.locator('#home-shared-room')
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  await more.tap()
  await expect(menu).toBeHidden()
})
