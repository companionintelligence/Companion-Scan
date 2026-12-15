/** Real QR renderer and decoder with a synthetic camera. All pairing responses and sessions are local stand-ins. */
import { expect, test, type Page } from '@playwright/test'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import { qrCodeSvg } from '../src/ui/qr-code'

const SERVER = 'https://scan.example.invalid:18443'
const INVITE = 'A'.repeat(43)
const DEVICE = 'B'.repeat(43)
const LINK = 'com.companionintelligence.scan://pair#' + INVITE
const MODULE = '/tests/support/phone-pair.ts'

test.use({ serviceWorkers: 'block', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true })

async function syntheticCamera(page: Page, value?: string) {
  await page.addInitScript(svg => {
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset['camera'] = 'requested'
      if (!svg) throw new Error('access denied')
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 500
      const stream = canvas.captureStream(10)
      const track = stream.getVideoTracks()[0]!
      const stop = track.stop.bind(track)
      track.stop = () => { stop(); document.body.dataset['camera'] = track.readyState }
      // Keep producing frames as a camera would. WebKit can drop a single frame drawn before video.play().
      const draw = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(draw)
        else canvas.getContext('2d')!.drawImage(image, 0, 0)
      }, 60)
      return stream
    }
  }, value ? qrCodeSvg(value, { size: 500 }) : '')
}

async function phone(page: Page, opts: { fresh?: boolean; camera?: string; link?: string; expired?: boolean; oldPortal?: boolean } = {}) {
  const calls: Array<{ action: string; data: unknown; authorization?: string }> = []
  await page.route(SERVER + '/**', async route => {
    const req = route.request()
    const action = new URL(req.url()).pathname.split('/').at(-1)!
    calls.push({ action, data: req.postDataJSON(), authorization: req.headers()['authorization'] })
    if (action === 'join') return route.fulfill({ json: { deviceCode: DEVICE, match: '012345', expiresIn: 60 } })
    if (action === 'cancel') return route.fulfill({ status: 204 })
    if (action !== 'token') return route.abort()
    if (opts.expired) return route.fulfill({ status: 410 })
    return route.fulfill({ json: { token: 'session-after', email: 'person@example.invalid' } })
  })
  await syntheticCamera(page, opts.camera)
  await page.goto('/404.html')
  await page.evaluate(async ({ module, serverKey, sessionKey, server, link, portalKey }) => {
    if (server) {
      localStorage.setItem(serverKey, server)
      if (portalKey) localStorage.setItem(portalKey, JSON.stringify({
        portal: 'https://portal.example.invalid', scan: server, device: 'urn:ci:device:test',
        accessToken: 'portal-before', refreshToken: 'refresh-before', expiresAt: Date.now() + 360_000,
      }))
      else localStorage.setItem(sessionKey, 'session-before')
    }
    document.body.replaceChildren()
    const w = window as unknown as Record<string, unknown>
    w['Capacitor'] = {
      isNativePlatform: () => true, getPlatform: () => 'android',
      Plugins: { App: {
        addListener: async (_event: string, handler: unknown) => { w['openURL'] = handler },
        getLaunchUrl: async () => link ? { url: link } : undefined,
      } },
    }
    const { initShellSignIn, scanPairButton, signOut, shellSessionReady, shellSessionToken } =
      await import(/* @vite-ignore */ module) as typeof import('./support/phone-pair')
    await initShellSignIn(ok => { document.body.dataset['finished'] = String(ok) })
    if (portalKey) {
      await shellSessionReady()
      if (shellSessionToken() !== 'portal-before') throw new Error('Expected the previous Portal sign-in')
      const cleared = await signOut({
        fetchFn: async () => new Response(null, { status: 204 }),
        transport: async () => ({ status: 200, body: {} }),
      })
      if (!cleared.portalTold || !cleared.serverTold || shellSessionToken()) throw new Error('Previous sign-in was not cleared')
    }
    document.body.append(scanPairButton(document))
  }, { module: MODULE, serverKey: SCAN_SERVER_KEY, sessionKey: SHELL_SESSION_KEY, server: opts.fresh ? '' : SERVER,
    link: opts.link, portalKey: opts.oldPortal ? PORTAL_SESSION_KEY : '' })
  return calls
}

test('a QR of the web invitation is decoded locally and only the grant is sent', async ({ page }) => {
  const calls = await phone(page, { camera: SERVER + '/pair.html#' + INVITE })
  await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByText('012345')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
  expect(await page.locator('dialog').innerText()).not.toContain(DEVICE)
  await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
  expect(await page.evaluate(key => localStorage.getItem(key), SHELL_SESSION_KEY)).toBe('session-after')
  expect(calls).toEqual([
    { action: 'join', data: { invite: INVITE, client: 'phone', deviceName: 'Scan for Android', routes: true }, authorization: undefined },
    { action: 'token', data: { deviceCode: DEVICE }, authorization: undefined },
  ])
})

test('a new phone shows the QR server before saving or sending anything', async ({ page }) => {
  const calls = await phone(page, { fresh: true, camera: SERVER + '/pair.html#' + INVITE })
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByText(new URL(SERVER).host)).toBeVisible()
  expect(calls).toHaveLength(0)
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
  await page.getByRole('button', { name: 'Continue' }).tap()
  await expect(page.getByText('012345')).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
  await page.getByRole('button', { name: 'Cancel' }).tap()
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
  await expect.poll(() => calls.map(c => c.action)).toEqual(['join', 'cancel'])
})

test('signing out of an earlier Portal session keeps the server ready for QR sign-in', async ({ page }) => {
  const calls = await phone(page, { oldPortal: true, camera: SERVER + '/pair.html#' + INVITE })
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
  expect(calls.map(c => c.authorization)).toEqual([undefined, undefined])
  const session = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [SCAN_SERVER_KEY, PORTAL_SESSION_KEY, SHELL_SESSION_KEY])
  expect(session).toEqual([SERVER, null, 'session-after'])
})

test('a QR for another server cannot change the chosen server or send a request', async ({ page }) => {
  const calls = await phone(page, { camera: 'https://other.example.invalid/pair.html#' + INVITE })
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByRole('alert')).toContainText(new URL(SERVER).host)
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBe(SERVER)
  expect(calls).toHaveLength(0)
})

test('camera denied, manual code, cancellation and sign-in preserved', async ({ page }) => {
  const calls = await phone(page)
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByRole('alert')).toContainText('Camera unavailable')
  await page.getByLabel(/8 letters/).fill('abcdefgh')
  await page.getByRole('button', { name: 'Use code' }).tap()
  await expect(page.getByText('012345')).toBeVisible()
  expect(calls[0]?.data).toMatchObject({ invite: 'ABCD-EFGH' })
  await page.getByRole('button', { name: 'Close' }).tap()
  await expect.poll(() => calls.map(c => c.action)).toEqual(['join', 'cancel'])
  expect(calls[1]?.data).toEqual({ deviceCode: DEVICE })
  expect(await page.evaluate(key => localStorage.getItem(key), SHELL_SESSION_KEY)).toBe('session-before')
})

test('cold and warm links never open the camera or submit without a tap', async ({ page }) => {
  const calls = await phone(page, { link: LINK, expired: true })
  const go = page.getByRole('button', { name: 'Continue' })
  await expect(go).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).tap()
  await page.evaluate((url) => (window as unknown as { openURL: (v: { url: string }) => void }).openURL({ url }), LINK.replace(INVITE, 'Z'.repeat(43)))
  await expect(go).toBeVisible()
  await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  expect(calls).toHaveLength(0)
  await go.tap()
  await expect(page.getByRole('alert')).toContainText('expired')
  expect(await page.evaluate(key => localStorage.getItem(key), SHELL_SESSION_KEY)).toBe('session-before')
})

for (const mode of ['server', 'portal'] as const) {
  const authority = mode === 'portal' ? 'CI-Portal' : 'Scan server'
  test(`a direct ${authority} approval displays its letters and keeps only the verified session`, async ({ page }) => {
    const unexpected = await phone(page, { link: LINK })
    const portal = 'https://hub.ci.computer'
    const audience = 'urn:ci:device:test'
    const claims = Buffer.from(JSON.stringify({ aud: [audience], name: 'Test' })).toString('base64url')
    const token = mode === 'portal' ? 'test.' + claims + '.mock' : 'verified-scan-session'
    const endpoint = mode === 'portal' ? portal + '/api/auth/device/' : SERVER + '/authenticate/device/'
    const steps: string[] = []
    await page.route(SERVER + '/authenticate/pair/*', route => {
      const request = route.request()
      const action = request.url().split('/').at(-1)!
      steps.push(action)
      expect(request.headers()['authorization']).toBeUndefined()
      if (action === 'join') {
        expect(request.postDataJSON().routes).toBe(true)
        return route.fulfill({ json: {
          deviceCode: DEVICE, expiresIn: 60, mode, ...(mode === 'portal' ? { portal, audience } : {}),
        } })
      }
      expect(request.postDataJSON()).toEqual({
        deviceCode: DEVICE, ...(action === 'link' ? { userCode: 'ABCD-EFGH' } : {}),
      })
      return route.fulfill({ status: action === 'token' ? 202 : 204 })
    })
    await page.route(endpoint + '*', route => {
      const request = route.request()
      expect(request.headers()['authorization']).toBeUndefined()
      const body = request.postDataJSON()
      expect(body.client_id).toBe('companion-unity-scan')
      if (request.url() === endpoint + 'code') {
        steps.push('issuer-code')
        return route.fulfill({ json: {
          device_code: 'issuer-private', user_code: 'ABCDEFGH', expires_in: 60, interval: 1,
          verification_uri: mode === 'portal' ? portal + '/device' : SERVER + '/authenticate/device',
        } })
      }
      steps.push('issuer-token')
      expect(body.device_code).toBe('issuer-private')
      return route.fulfill({ json: {
        access_token: token, token_type: 'Bearer', expires_in: 3600,
        ...(mode === 'portal' ? { refresh_token: 'refresh-after' } : {}),
      } })
    })
    await page.route(SERVER + '/authenticate/whoami', route => {
      steps.push('whoami')
      expect(route.request().headers()['authorization']).toBe('Bearer ' + token)
      return route.fulfill({ json: { email: 'person@example.invalid' } })
    })
    await page.getByRole('button', { name: 'Continue' }).tap()
    const dialog = page.locator('dialog')
    await expect(dialog).toContainText('Open ' + authority)
    await expect(dialog).toContainText('ABCD-EFGH')
    expect(await dialog.innerText()).not.toContain('issuer-private')
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
    expect(unexpected).toEqual([])
    expect(steps).toEqual(['join', 'issuer-code', 'link', 'token', 'issuer-token', 'whoami', 'finish'])
    const shell = await page.evaluate(key => localStorage.getItem(key), SHELL_SESSION_KEY)
    const kept = await page.evaluate(key => localStorage.getItem(key), PORTAL_SESSION_KEY)
    if (mode === 'portal') {
      expect(shell).toBeNull()
      // This fixture runs without a native key store. Production uses the platform plugin.
      expect(JSON.parse(kept!)).toMatchObject({ portal, scan: SERVER, device: audience, accessToken: token, refreshToken: 'refresh-after' })
    } else {
      expect(kept).toBeNull()
      expect(shell).toBe(token)
    }
  })
}

for (const typed of [false, true]) {
  test(typed ? 'a typed protected server pins QR and manual sign-in to that host'
    : 'Welcome returns from the QR scanner to the start prompt without starting the walk', async ({ page }) => {
    test.setTimeout(65_000)
    await page.routeWebSocket('**/*', () => {})
    await page.addInitScript(() => {
      ;(window as unknown as Record<string, unknown>)['Capacitor'] = {
        isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {},
      }
    })
    await syntheticCamera(page, (typed ? 'https://other.example.invalid' : SERVER) + '/pair.html#' + INVITE)
    const joins: unknown[] = []
    let sessions = 0
    await page.route(SERVER + '/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/health') return route.fulfill({ json: { status: 'ok', model: 'mock' } })
      if (path === '/authenticate/whoami') return route.fulfill(request.headers()['authorization']
        ? { json: { sub: 'test', name: 'Ada' } } : { status: 401, json: {} })
      if (path === '/authenticate/pair/join') {
        joins.push(request.postDataJSON().invite)
        return route.fulfill({ json: { deviceCode: DEVICE, match: '012345', expiresIn: 60 } })
      }
      if (path === '/authenticate/pair/token') return route.fulfill({ json: { token: 'session-after' } })
      if (path === '/sessions' && request.method() === 'POST') sessions++
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto('/?mock=xr8&firstrun=welcome')
    const welcome = page.locator('.fp-welcome')
    await expect(welcome).toBeVisible({ timeout: 30_000 })
    if (typed) {
      await welcome.getByRole('button', { name: 'Type the address' }).tap()
      await page.getByRole('textbox', { name: 'Address' }).fill(SERVER)
      await page.locator('.fp-address').getByRole('button', { name: 'Connect' }).tap()
    }
    const source = typed ? page.locator('.fp-server-sign-in') : welcome
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
    await source.getByRole('button', { name: 'Scan sign-in QR' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Sign in with a QR code' })
    if (typed) {
      await expect(dialog.getByRole('alert')).toContainText(new URL(SERVER).host)
      await dialog.getByLabel(/8 letters/).fill('ABCDEFGH')
    } else {
      await expect(dialog.getByText(new URL(SERVER).host)).toBeVisible()
    }
    await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
    expect(joins).toEqual([])
    expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
    await dialog.getByRole('button', { name: typed ? 'Use code' : 'Continue' }).tap()
    await expect(page.locator('.fp-first-room .fp-starts button').first()).toBeVisible({ timeout: 15_000 })
    await expect(dialog).toHaveCount(0)
    await expect(welcome).toHaveCount(0)
    expect(joins).toEqual([typed ? 'ABCD-EFGH' : INVITE])
    expect(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), [SCAN_SERVER_KEY, SHELL_SESSION_KEY]))
      .toEqual([SERVER, 'session-after'])
    expect(sessions).toBe(0)
  })
}
