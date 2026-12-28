/** The QR page gets a fresh tab. Neither a Place URL nor a sign-in goes into that tab's URL. */
import { expect, test, type Page } from '@playwright/test'
import { PORTAL_ADDRESS_KEY, PORTAL_SESSION_KEY, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'

const LABEL = 'Sign in another device'
const SERVER = 'https://scan.example.invalid'
const PORTAL = 'https://portal.example.invalid'
test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/authenticate/whoami', route => route.fulfill({ json: { name: 'Ada' } }))
})

async function openAccount(page: Page) {
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).tap({ timeout: 30_000 })
  await page.locator('.fp-settings .fp-row-title').filter({ hasText: /^Account$/ }).tap({ timeout: 15_000 })
  return page.locator('.fp-set-account')
}

async function checkCompactHeader(page: Page): Promise<void> {
  const entry = page.locator('#start-pair')
  await expect(entry).toBeVisible({ timeout: 30_000 })
  await expect(entry).toHaveAccessibleName(LABEL)
  const box = (await entry.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  for (const id of ['#home-topbar .fp-brand', '#home-topbar .fp-bar-btn']) {
    const other = (await page.locator(id).boundingBox())!
    expect(box.x + box.width <= other.x || box.y + box.height <= other.y
      || other.x + other.width <= box.x || other.y + other.height <= box.y, id).toBe(true)
  }
}

test('the scanner and account open a fresh same-origin pairing tab and keep the scanner in place', async ({ page, context }) => {
  await context.route('**/pair.html*', route => route.fulfill({ contentType: 'text/html', body: '<title>Pair</title>' }))
  await page.goto('/?mock=xr8&from=here')
  const initial = page.url()
  for (const [width, height] of [[320, 568], [393, 852], [568, 320], [820, 1180]] as const) {
    await page.setViewportSize({ width, height })
    await checkCompactHeader(page)
  }
  await page.setViewportSize({ width: 320, height: 568 })
  const dialog = await openAccount(page)
  const link = dialog.getByRole('link', { name: LABEL })
  await expect(link).toHaveAttribute('href', '/pair.html')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  const [popup] = await Promise.all([context.waitForEvent('page'), link.tap()])
  await expect(popup).toHaveURL(new URL('/pair.html', initial).href)
  expect(await popup.evaluate(() => ({ referrer: document.referrer, isolated: window.opener === null })))
    .toEqual({ referrer: '', isolated: true })
  await popup.close()
  await expect(page).toHaveURL(initial)
  await expect(dialog).toBeVisible()
})

test('a browser without a session offers both sign-in paths during setup, leaving the regular link intact', async ({ page }) => {
  await page.route('**/authenticate/whoami', route => route.fulfill({ status: 401 }))
  await page.goto('/?mock=xr8&onboarding=1')
  await page.locator('#onboard-next-btn').tap()
  const section = page.locator('#ftue-status')
  await expect(section.getByRole('link', { name: LABEL })).toHaveAttribute('href', '/pair.html', { timeout: 30_000 })
  await expect(section.getByRole('link', { name: 'Enter sign-in code' })).toHaveAttribute('href', '/pair.html?enter=1')
  await expect(section.locator('.ftue-signin')).toHaveAttribute('href', /^\/authenticate\/oidc\?redirect=/)
  expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('the editor keeps sign-in separate from sharing a Place', async ({ page }) => {
  await mockTinyPlace(page, [{ id: 'loft', name: 'Loft', capturedAt: '2026-12-01T00:00:00.000Z' }])
  // The default Tiny Place has sign-in off.
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/authenticate/whoami', route => route.fulfill({ status: 401 }))
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  // On a phone Account is one of the two entries of the last button of the top bar.
  await page.locator('#rest-menu > summary').tap()
  await page.locator('#rest-menu [data-opens="account-menu"]').tap()
  const menu = page.locator('#account-menu .ed-menu')
  const entry = menu.getByRole('link', { name: LABEL })
  await expect(entry).toHaveAttribute('href', '/pair.html')
  await expect(menu.getByRole('link', { name: 'Enter sign-in code' })).toHaveAttribute('href', '/pair.html?enter=1')
  await entry.scrollIntoViewIfNeeded()
  await expect(entry).toBeInViewport({ ratio: 1 })
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.keyboard.press('Escape')
  await page.locator('#btn-share').tap()
  await expect(page.getByRole('dialog', { name: /^Share / })).toBeVisible()
  await expect(page.locator('#desk-sheets .cs-pair, #scanner-share-host .cs-pair')).toHaveCount(0)
})

for (const mode of ['guest', 'off', 'static'] as const) {
  test('no account pairing shortcut on ' + mode + ' pages', async ({ page }) => {
    if (mode !== 'guest') {
      await page.route('**/authenticate/status', route => mode === 'off' ? route.fulfill({ json: { enabled: false } })
        : route.fulfill({ contentType: 'text/html', body: '<title>Companion Scan</title>' }))
    }
    await page.goto('/?mock=xr8&onboarding=1' + (mode === 'guest' ? '&token=guest-place' : ''))
    await page.locator('#onboard-next-btn').tap()
    await expect(page.locator('#ftue-status .ftue-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('body')).toHaveAttribute('data-account', 'signed-in')
    await expect(page.locator('.cs-pair')).toHaveCount(0)
  })
}

test('the desktop app opens the configured HTTPS server externally', async ({ page }) => {
  await page.addInitScript(([key, server]) => {
    localStorage.setItem(key, server)
    const app = window as unknown as Record<string, unknown>
    app['__TAURI_INTERNALS__'] = {}
    app['__TAURI__'] = { opener: { openUrl: async (url: string) => { app['lastExternal'] = url } } }
  }, [SCAN_SERVER_KEY, SERVER] as const)
  await page.route(SERVER + '/**', route => {
    if (new URL(route.request().url()).pathname.startsWith('/authenticate/')) return route.fallback()
    return route.abort()
  })
  await page.goto('/?mock=xr8')
  await page.getByRole('button', { name: LABEL }).tap({ timeout: 30_000 })
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>)['lastExternal'])).toBe(SERVER + '/pair.html')
})

test('the phone app offers a camera action on first use and in Account, even with no server saved', async ({ page }) => {
  await page.addInitScript(([key, portal]) => {
    localStorage.setItem(key, portal)
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = {
      isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {},
    }
  }, [PORTAL_ADDRESS_KEY, PORTAL] as const)
  await page.route(PORTAL + '/**', route => route.abort())
  await page.goto('/?mock=xr8&firstrun=welcome')
  const scan = { name: 'Scan sign-in QR' }
  await expect(page.locator('.fp-welcome').getByRole('button', scan)).toBeVisible({ timeout: 30_000 })
  await page.goto('/?mock=xr8')
  const account = await openAccount(page)
  await expect(account.getByRole('button', scan)).toBeVisible()
  await expect(page.locator('#start-pair')).toHaveCount(0)
  await page.evaluate(() => {
    // WebKit can recreate the native wrapper between taps. Keep this fixture
    // stable so the denial comes from the stub on both engines.
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => { throw new Error('denied') } },
    })
  })
  await account.getByRole('button', scan).tap()
  const receiver = page.getByRole('dialog', { name: 'Sign in with a QR code' })
  await expect(receiver).toBeVisible()
  await expect(receiver.getByRole('alert')).toContainText('Camera unavailable')
  await receiver.getByRole('button', { name: 'Close' }).tap()
  await expect(account.getByRole('button', scan)).toBeVisible()
})

test.describe('XREAL account pairing', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android XR; XREAL; wv)', viewport: { width: 1363, height: 852 } })

  for (const camera of [true, false]) test(`Settings offers code entry and explains QR availability (camera ${camera})`, async ({ page }) => {
    await page.addInitScript(({ key, portal, camera }) => {
      localStorage.setItem(key, portal)
      Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } })
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: camera ? { getUserMedia: async () => {
          document.body.dataset['camera'] = 'requested'
          throw new Error('fixture camera unavailable')
        } } : undefined,
      })
    }, { key: PORTAL_ADDRESS_KEY, portal: PORTAL, camera })
    await page.route(PORTAL + '/**', route => route.abort())
    await page.goto('/?ar=webxr&onboarding=0')
    const account = await openAccount(page)
    const entry = account.getByRole('button', { name: camera ? 'Enter code or scan QR' : 'Enter sign-in code', exact: true })
    await entry.tap()
    const dialog = page.getByRole('dialog', { name: /Sign in with/ })
    const code = dialog.getByRole('button', { name: 'Use code' })
    const qr = dialog.getByRole('button', { name: 'Scan QR code' })
    await expect(code).toBeInViewport()
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
    if (camera) {
      await expect(qr).toBeInViewport()
      expect((await qr.boundingBox())!.y).toBe((await code.boundingBox())!.y)
      await qr.tap()
      await expect(page.locator('body')).toHaveAttribute('data-camera', 'requested')
      await expect(code).toBeEnabled()
    } else {
      await expect(qr).toHaveCount(0)
      await expect(dialog).toContainText('QR scanning is unavailable')
    }
  })
})

test('a paired phone can reopen QR or code from Account and cancel without signing out', async ({ page }) => {
  await page.addInitScript(([key, server]) => {
    localStorage.setItem(key, server)
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = {
      isNativePlatform: () => true, getPlatform: () => 'ios',
      Plugins: { Browser: { open: async ({ url }: { url: string }) => { document.body.dataset['opened'] = url } } },
    }
    // Keep the fake camera when WebKit recreates a mediaDevices wrapper.
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} })
    navigator.mediaDevices.getUserMedia = () => {
      document.body.dataset['requested'] = 'true'
      return new Promise<MediaStream>(() => {})
    }
  }, [SCAN_SERVER_KEY, SERVER] as const)
  const writes: string[] = []
  await page.route(SERVER + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'POST') writes.push(path)
    if (path === '/authenticate/pair/status') return route.fulfill({ json: { enabled: true } })
    if (path.startsWith('/authenticate/')) return route.fallback()
    return route.abort()
  })
  await page.goto('/?mock=xr8')
  await expect(page.locator('body')).toHaveAttribute('data-account', 'signed-in', { timeout: 30_000 })
  const account = await openAccount(page)
  await expect(account).toContainText('Ada')
  const root = page.locator('.fp-page.fp-settings').first()
  await expect(root.locator('.fp-row-title').filter({ hasText: /account/i })).toHaveText(['Account'])
  const manage = account.getByRole('button', { name: /Manage or delete account/ })
  await expect(manage).toContainText('Companion Hub')
  await expect(account.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  expect(await account.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('phone-account.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 393, height: 852 })
  await expect(account.getByRole('button', { name: 'Sign out', exact: true })).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath('account-access.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 320, height: 568 })
  await manage.tap()
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'https://hub.ci.computer/user-settings')
  const qr = account.getByRole('button', { name: 'Scan sign-in QR', exact: true })
  await account.getByRole('button', { name: 'Switch account', exact: true }).tap()
  const change = page.getByRole('dialog', { name: 'Switch account' })
  const cancel = change.getByRole('button', { name: 'Cancel', exact: true })
  const choices = ['Scan sign-in QR', 'Enter code', 'Change server'].map(name => change.getByRole('button', { name, exact: true }))
  // A pinned footer previously left only 24px for both instructions on this phone.
  for (const [width, height] of [[320, 568], [568, 320]] as const) {
    await page.setViewportSize({ width, height })
    await expect(change.getByText(new URL(SERVER).host)).toBeInViewport({ ratio: 1 })
    await expect(change.getByText(/match the numbers/i)).toBeInViewport({ ratio: 1 })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    for (const choice of choices) {
      if (width > height) await choice.scrollIntoViewIfNeeded()
      await expect(choice).toBeInViewport({ ratio: 1 })
      await expect(choice.locator('svg')).toHaveCount(1)
      await expect(cancel).toBeInViewport({ ratio: 1 })
    }
    if (width === 320) await page.screenshot({ path: test.info().outputPath('switch-account.png'), animations: 'disabled' })
  }
  await cancel.tap()
  await page.setViewportSize({ width: 320, height: 568 })
  await expect(qr).toBeVisible()
  await expect(page.locator('body')).not.toHaveAttribute('data-requested')
  await qr.tap()
  const dialog = page.getByRole('dialog', { name: 'Sign in with a QR code' })
  await expect(dialog).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-requested', 'true')
  await dialog.getByRole('button', { name: 'Cancel' }).tap()
  await account.getByRole('button', { name: 'Enter code', exact: true }).tap()
  const manual = page.getByRole('dialog', { name: 'Sign in with a code' })
  await expect(manual).toContainText(new URL(SERVER).host)
  await manual.getByRole('button', { name: 'Close' }).tap()
  await expect(account).toContainText('Ada')
  await expect(page.locator('body')).toHaveAttribute('data-account', 'signed-in')
  expect(writes.filter(path => path.startsWith('/authenticate/'))).toEqual([])
})

test('approved account switch replaces the previous Portal identity and refreshes Settings', async ({ page }) => {
  const portal = JSON.stringify({
    portal: PORTAL, scan: SERVER, device: 'urn:ci:device:test', account: 'Ada',
    accessToken: 'initial-access', refreshToken: 'initial-refresh', expiresAt: Date.now() + 3_600_000,
  })
  await page.addInitScript(items => {
    for (const [key, v] of Object.entries(items)) localStorage.setItem(key, v)
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} } })
  }, { [SCAN_SERVER_KEY]: SERVER, [PORTAL_SESSION_KEY]: portal })
  await page.route(PORTAL + '/**', route => route.abort())
  await page.route(SERVER + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/authenticate/whoami') {
      return route.fulfill({ json: { name: route.request().headers()['authorization'] === 'Bearer switched' ? 'Taylor' : 'Ada' } })
    }
    if (path === '/authenticate/pair/status') return route.fulfill({ json: { enabled: true } })
    if (path === '/authenticate/pair/join') return route.fulfill({ json: { deviceCode: 'B'.repeat(43), match: '123456', expiresIn: 60 } })
    if (path === '/authenticate/pair/token') return route.fulfill({ json: { token: 'switched', email: 'test@example.invalid' } })
    if (path === '/authenticate/status') return route.fallback()
    return route.abort()
  })
  await page.goto('/?mock=xr8')
  const account = await openAccount(page)
  await expect(account).toContainText('Ada')
  await account.getByRole('button', { name: 'Enter code', exact: true }).tap()
  const manual = page.getByRole('dialog', { name: 'Sign in with a code' })
  await manual.getByRole('textbox').fill('ABCD-EFGH')
  await manual.getByRole('button', { name: 'Use code' }).tap()
  await expect(manual).toContainText('123456')
  expect(await page.evaluate(key => localStorage.getItem(key), PORTAL_SESSION_KEY)).toBe(portal)
  await expect(manual).toBeHidden()
  await expect(account).toContainText('Taylor')
  expect(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), [PORTAL_SESSION_KEY, SHELL_SESSION_KEY])).toEqual([null, 'switched'])
})
