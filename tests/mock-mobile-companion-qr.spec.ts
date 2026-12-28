/** A phone may switch from Companion Account approval to a QR invitation without signing out. */
import { expect, test, type Page } from '@playwright/test'
import { PORTAL_ADDRESS_KEY, PORTAL_SESSION_KEY, PORTAL_SIGN_IN_PENDING_KEY, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'

const PORTAL = 'https://portal.example.invalid'
const SERVER = 'https://scan.example.invalid'
const pending = {
  portal: PORTAL, deviceCode: 'pending-test-grant', userCode: 'WDJBMJHT', interval: 60,
  verificationUri: PORTAL + '/device', verificationUriComplete: PORTAL + '/device?user_code=WDJBMJHT',
}
test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

async function setup(page: Page, platform: 'ios' | 'android' | 'browser', stored: Record<string, string> = {}) {
  await page.routeWebSocket('**/*', () => {})
  await page.route(PORTAL + '/**', route => route.abort())
  await page.route(SERVER + '/**', route => route.fulfill({ status: 401, json: {} }))
  await page.addInitScript(({ platform, items }) => {
    if (platform !== 'browser') {
      Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => platform, Plugins: {} } })
    }
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value)
    // Keep the fake camera when WebKit recreates a mediaDevices wrapper.
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} })
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset['camera'] = 'requested'
      throw new Error('Test camera unavailable')
    }
  }, { platform, items: { [PORTAL_ADDRESS_KEY]: PORTAL, ...stored } })
}

const read = (page: Page, key: string) => page.evaluate(k => localStorage.getItem(k), key)
const qr = (page: Page) => page.locator('.fp-signin').getByRole('button', { name: 'Scan sign-in QR' })
const welcome = '/?mock=xr8&firstrun=welcome'

test('iPhone switches a resumed Portal code to QR and offers manual entry if camera access fails', async ({ page }) => {
  await setup(page, 'ios', { [PORTAL_SIGN_IN_PENDING_KEY]: JSON.stringify({ ...pending, expiresAt: Date.now() + 300_000 }) })
  await page.goto(welcome)
  await expect(page.locator('.fp-signin-code')).toHaveText('WDJB-MJHT', { timeout: 30_000 })
  await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  await expect(qr(page)).toBeInViewport()
  await qr(page).tap()
  await expect(page.locator('.fp-signin')).toHaveCount(0)
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'requested')
  await expect(page.getByRole('button', { name: 'Use code' })).toBeVisible()
  expect(await read(page, PORTAL_SIGN_IN_PENDING_KEY)).toBeNull()
  await page.getByRole('button', { name: 'Close', exact: true }).tap()
  await expect(page.locator('.fp-welcome')).toBeVisible()
})

test('an unavailable Hub lookup offers QR without deleting the account or resuming an abandoned code', async ({ page }) => {
  const session = JSON.stringify({
    portal: PORTAL, scan: SERVER, device: 'urn:ci:device:test',
    accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3_600_000,
  })
  await setup(page, 'android', {
    [SCAN_SERVER_KEY]: SERVER, [PORTAL_SESSION_KEY]: session,
    [PORTAL_SIGN_IN_PENDING_KEY]: JSON.stringify({ ...pending, expiresAt: Date.now() + 300_000 }),
  })
  await page.goto(welcome)
  await expect(page.locator('.fp-signin-error')).toBeVisible({ timeout: 30_000 })
  await qr(page).tap()
  await expect(page.getByRole('button', { name: 'Use code' })).toBeVisible()
  expect(await read(page, PORTAL_SIGN_IN_PENDING_KEY)).toBeNull()
  expect(await read(page, PORTAL_SESSION_KEY)).toBe(session)
  expect(await read(page, SCAN_SERVER_KEY)).toBe(SERVER)
})

test('leaving a pending phone approval for QR does not clear a newer code', async ({ page }) => {
  const code = { ...pending, expiresAt: Date.now() + 300_000 }
  await setup(page, 'ios', { [PORTAL_SIGN_IN_PENDING_KEY]: JSON.stringify(code) })
  await page.goto(welcome)
  await expect(page.locator('.fp-signin-code')).toHaveText('WDJB-MJHT', { timeout: 30_000 })
  const newer = JSON.stringify({ ...code, deviceCode: 'newer-test-grant' })
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [PORTAL_SIGN_IN_PENDING_KEY, newer])
  await qr(page).tap()
  await expect(page.getByRole('button', { name: 'Use code' })).toBeVisible()
  expect(await read(page, PORTAL_SIGN_IN_PENDING_KEY)).toBe(newer)
})

test('switching to QR while asking for a code ignores a late Portal response', async ({ page }) => {
  await setup(page, 'android')
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const url = PORTAL + '/api/auth/device/code'
  await page.route(url, async route => {
    await paused
    await route.fulfill({ json: {
      device_code: pending.deviceCode, user_code: pending.userCode, expires_in: 300,
      verification_uri: pending.verificationUri, verification_uri_complete: pending.verificationUriComplete,
    } })
  })
  await page.goto(welcome)
  const asking = page.waitForRequest(url)
  await page.locator('.fp-welcome').getByRole('button', { name: 'Sign in with Companion Account' }).tap()
  await asking
  await qr(page).tap()
  const reply = page.waitForResponse(url)
  release()
  await (await reply).finished()
  await expect(page.getByRole('button', { name: 'Use code' })).toBeVisible()
  expect(await read(page, PORTAL_SIGN_IN_PENDING_KEY)).toBeNull()
})

for (const target of ['browser', 'headset'] as const) {
  test(`${target} keeps its existing Companion sign-in controls`, async ({ page }) => {
    await setup(page, target === 'browser' ? 'browser' : 'android')
    if (target === 'headset') await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android XR; XREAL; wv)' })
    })
    await page.goto(welcome)
    await page.locator('.fp-welcome').getByRole('button', { name: 'Sign in with Companion Account' }).tap()
    await expect(page.locator('.fp-signin-error')).toBeVisible()
    await expect(page.locator('.fp-signin [aria-haspopup="dialog"]')).toHaveCount(0)
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  })
}

for (const outcome of ['redirect', 'phone-redirect', 'refused', 'expired'] as const) {
  test(`Welcome handles invitation failure (${outcome}) without switching accounts or requesting the camera`, async ({ page }) => {
    await setup(page, 'android', { [SCAN_SERVER_KEY]: SERVER, [SHELL_SESSION_KEY]: 'before' })
    if (outcome === 'redirect') {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14; PICO 4 Ultra; wv)' })
      })
    }
    let requests = 0
    let redirected = false
    await page.route(PORTAL + '/redirect', route => { redirected = true; return route.abort() })
    await page.route(PORTAL + '/api/auth/device/code', route => {
      requests++
      return route.fulfill({ json: {
        device_code: pending.deviceCode, user_code: pending.userCode, expires_in: 300,
        verification_uri: pending.verificationUri, verification_uri_complete: pending.verificationUriComplete,
      } })
    })
    await page.route(SERVER + '/authenticate/pair/join', route => {
      if (outcome.endsWith('redirect')) return route.fulfill({ status: 302, headers: { Location: PORTAL + '/redirect' } })
      return route.fulfill({ status: outcome === 'expired' ? 410 : 401, json: {} })
    })
    await page.goto(welcome)
    if (outcome === 'phone-redirect') {
      // The native HTTP probe can identify a Hub login even when a web request only saw a failure.
      await page.evaluate(({ server, portal }) => {
        const { Capacitor } = window as unknown as { Capacitor: { Plugins: Record<string, unknown> } }
        type Call = { url: string, method: string, headers: Record<string, string>, data?: string }
        Capacitor.Plugins['CapacitorHttp'] = {
          request: async ({ url, method, headers, data }: Call) => {
            if (url === server + '/authenticate/pair/status') return { status: 302, data: '' }
            if (url !== portal + '/api/auth/device/code') return { status: 401, data: {} }
            const reply = await fetch(url, { method, headers, body: data })
            return { status: reply.status, data: await reply.json() }
          },
        }
      }, { server: SERVER, portal: PORTAL })
    }
    const manual = outcome === 'redirect' ? 'Enter code or scan QR' : 'Enter code'
    await page.locator('.fp-welcome').getByRole('button', { name: manual, exact: true }).tap()
    await page.getByLabel(/8 letters/).fill('abcdefgh')
    await page.getByRole('button', { name: 'Use code' }).tap()
    const error = page.locator('dialog [role="alert"]')
    const fallback = page.locator('dialog').getByRole('button', { name: 'Sign in with Companion Account' })
    await expect(error).toBeVisible()
    expect(requests).toBe(0)
    expect(redirected).toBe(false)
    if (outcome === 'expired') {
      await expect(error).toContainText('expired')
      await expect(fallback).toHaveCount(0)
      return
    }
    await expect(error).not.toContainText('expired')
    if (outcome === 'phone-redirect') await expect(error).toContainText('A Companion Hub')
    await expect(fallback).toBeInViewport()
    if (outcome === 'refused') {
      // Another approval can already be pending by the time the user chooses Portal.
      await page.evaluate(({ key, code }) => localStorage.setItem(key, JSON.stringify(code)), {
        key: PORTAL_SIGN_IN_PENDING_KEY, code: { ...pending, expiresAt: Date.now() + 300_000 },
      })
    }
    await fallback.tap()
    await expect(page.locator('dialog')).toHaveCount(0)
    await expect(page.locator('.fp-signin-code')).toHaveText('WDJB-MJHT')
    if (outcome === 'phone-redirect') await expect(qr(page)).toHaveCount(0)
    expect(requests).toBe(outcome === 'refused' ? 0 : 1)
    expect(JSON.parse((await read(page, PORTAL_SIGN_IN_PENDING_KEY))!).deviceCode).toBe(pending.deviceCode)
    expect(await read(page, SCAN_SERVER_KEY)).toBe(SERVER)
    expect(await read(page, SHELL_SESSION_KEY)).toBe('before')
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  })
}
