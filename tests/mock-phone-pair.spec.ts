/** Real QR renderer and decoder with a synthetic camera. All pairing responses and sessions are local stand-ins. */
import { expect, test, type Page } from '@playwright/test'
import { ANDROID_SCAN_MODE_KEY, PORTAL_ADDRESS_KEY, PORTAL_SESSION_KEY, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import { qrCodeSvg } from '../src/ui/qr-code'

const SERVER = 'https://scan.example.invalid:18443'
const INVITE = 'A'.repeat(43)
const DEVICE = 'B'.repeat(43)
const LINK = 'com.companionintelligence.scan://pair#' + INVITE
const MODULE = '/tests/support/phone-pair.ts'

test.use({ serviceWorkers: 'block', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true })

async function syntheticCamera(page: Page, value?: string) {
  await page.addInitScript(svg => {
    // Keep a stable test double. WebKit can recreate the native mediaDevices
    // wrapper between taps and discard an assignment to its getUserMedia.
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} })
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

test('a code for a server behind a Companion Hub\'s login says what that login waits for', async ({ page }) => {
  await phone(page, { fresh: true })
  // That login redirects a request with no sign-in. The page only sees the request fail, and the app's own HTTP reads the redirect.
  await page.route(SERVER + '/**', route => route.abort('failed'))
  await page.evaluate(() => {
    const { Capacitor } = window as unknown as { Capacitor: { Plugins: Record<string, unknown> } }
    Capacitor.Plugins['CapacitorHttp'] = { request: async (call: unknown) => {
      document.body.dataset['asked'] = JSON.stringify(call)
      return { status: 302, data: '' }
    } }
  })
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await page.getByLabel('Scan server address').fill(SERVER)
  await page.getByLabel(/8 letters/).fill('ABCD-EFGH')
  await page.getByRole('button', { name: 'Use code' }).tap()
  await expect(page.getByRole('alert')).toContainText('A Companion Hub does that until you sign in with your Companion Account.')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  expect(JSON.parse((await page.locator('body').getAttribute('data-asked'))!)).toMatchObject({ url: SERVER + '/authenticate/pair/status', headers: {}, disableRedirects: true })
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
})

test.describe('phone QR camera', () => {
  const start = (page: Page) => page.getByRole('button', { name: 'Scan sign-in QR' }).tap()

  async function ios(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { Capacitor: { getPlatform: () => string; Plugins: Record<string, unknown> } }
      w.Capacitor.getPlatform = () => 'ios'
      w.Capacitor.Plugins['ScanAR'] = {
        openSettings: async () => { document.body.dataset['settings'] = 'opened' },
      }
    })
  }

  test('iOS permission prompt can hide and restore the page before granting video', async ({ page }) => {
    const calls = await phone(page, { fresh: true, camera: SERVER + '/pair.html#' + INVITE })
    await ios(page)
    await page.evaluate(() => {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async options => {
        for (const hidden of [true, false]) {
          Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
          document.dispatchEvent(new Event('visibilitychange'))
        }
        return capture(options)
      }
    })
    await start(page)
    await expect(page.getByText('Use this Scan server on this phone?')).toBeVisible()
    await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
    expect(calls).toEqual([])
  })

  test('iOS denial opens Settings without automatically retrying the camera', async ({ page }) => {
    const calls = await phone(page)
    await ios(page)
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        document.body.dataset['requests'] = (document.body.dataset['requests'] ?? '') + '1'
        throw new DOMException('Denied', 'NotAllowedError')
      }
    })
    await start(page)
    await page.getByRole('button', { name: 'Open Settings' }).tap({ timeout: 4000 })
    await expect(page.locator('body')).toHaveAttribute('data-settings', 'opened')
    await expect(page.locator('body')).toHaveAttribute('data-requests', '1')
    await expect(page.getByLabel(/8 letters/)).toBeVisible()
    expect(calls).toEqual([])
  })

  test('playing without an image frees the camera and allows one explicit retry', async ({ page }) => {
    await page.clock.install()
    const calls = await phone(page, { fresh: true, camera: SERVER + '/pair.html#' + INVITE })
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = async function () {
        HTMLMediaElement.prototype.play = play
        Object.defineProperty(this, 'readyState', { value: 0 })
        this.dispatchEvent(new Event('playing'))
        document.body.dataset['playing'] = 'yes'
      }
    })
    await start(page)
    await expect(page.locator('body')).toHaveAttribute('data-playing', 'yes')
    await page.clock.fastForward(13_000)
    await expect(page.getByRole('alert')).toContainText('No camera image')
    await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
    await expect(page.getByLabel(/8 letters/)).toBeVisible()
    await page.getByRole('button', { name: 'Scan QR code' }).tap()
    await expect(page.getByText('Use this Scan server on this phone?')).toBeVisible()
    expect(calls).toEqual([])
  })

  test('backgrounding an active camera still releases it and returns to the code', async ({ page }) => {
    const calls = await phone(page)
    await ios(page)
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement('canvas')
        const stream = canvas.captureStream(10)
        const track = stream.getVideoTracks()[0]!
        const stop = track.stop.bind(track)
        track.stop = () => { stop(); document.body.dataset['camera'] = track.readyState }
        return stream
      }
    })
    await start(page)
    await page.getByLabel('QR scanner').evaluate(video => {
      if (!(video as HTMLVideoElement).srcObject) throw new Error('Expected active camera')
      Object.defineProperty(document, 'hidden', { value: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
    await expect(page.getByLabel(/8 letters/)).toBeVisible()
    expect(calls).toEqual([])
  })
})

test.describe('PICO 4 Ultra sign-in', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 14; PICO 4 Ultra; wv) Mobile VR' })

  const enter = (page: Page) => page.getByRole('button', { name: 'Enter code or scan QR', exact: true }).tap()
  const check = (page: Page) => page.getByRole('button', { name: 'Scan QR code', exact: true })

  for (const launch of ['Welcome', 'Home']) test(`code sign-in from ${launch} reaches the start prompt without a camera`, async ({ page, baseURL }) => {
    await page.routeWebSocket('**/*', () => {})
    await page.addInitScript(() => {
      Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } })
      navigator.mediaDevices.getUserMedia = async () => { document.body.dataset['camera'] = 'requested'; throw new Error() }
    })
    await page.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === 'https://localhost') {
        // Cold Vite starts can reset individual module sockets. Only retry
        // the local fixture's read, never a request to the pairing server.
        return route.fulfill({ response: await page.request.get(baseURL + url.pathname + url.search, { maxRetries: 2 }) })
      }
      if (url.origin !== SERVER) return route.abort()
      if (url.pathname === '/authenticate/pair/join') {
        expect(request.postDataJSON().invite).toBe('ABCD-EFGH')
        return route.fulfill({ json: { deviceCode: DEVICE, match: '012345', expiresIn: 60 } })
      }
      if (url.pathname === '/authenticate/pair/token') return route.fulfill({ json: { token: 'session-after' } })
      if (url.pathname === '/authenticate/whoami') return route.fulfill({ json: { sub: 'test', name: 'Ada' } })
      return route.fulfill({ status: 404, json: {} })
    })
    // A new Android app opens in Local mode, which asks for no server. In Hybrid mode, Home's Connect opens Welcome.
    if (launch === 'Home') await page.addInitScript(key => localStorage.setItem(key, 'hybrid'), ANDROID_SCAN_MODE_KEY)
    await page.goto('https://localhost/?ar=webxr' + (launch === 'Home' ? '&onboarding=0' : ''))
    if (launch === 'Home') await page.locator('.fp-home-banner').getByRole('button', { name: 'Connect', exact: true }).tap()
    await page.locator('.fp-welcome').getByRole('button', { name: 'Enter code or scan QR', exact: true }).tap()
    await expect(check(page)).toBeInViewport()
    await expect(check(page)).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Use code' })).toHaveClass(/cs-btn-primary/)
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
    await page.getByLabel('Scan server address').fill(SERVER)
    await page.getByLabel(/8 letters/).fill('abcdefgh')
    await page.getByRole('button', { name: 'Use code' }).tap()
    await expect(page.locator('.fp-first-room .fp-starts button').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
    expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBe(SERVER)
  })

  async function nativeCamera(page: Page, result: 'granted' | 'denied' | 'deferred') {
    await page.evaluate(result => {
      const w = window as unknown as { Capacitor: { Plugins: Record<string, unknown> }; grant: () => void }
      w.Capacitor.Plugins['ScanAR'] = {
        checkPermissions: async () => ({ camera: 'prompt' }),
        requestPermissions: async ({ permissions }: { permissions: string[] }) => {
          document.body.dataset['requested'] = permissions.join(',')
          if (result === 'deferred') await new Promise<void>(resolve => { w.grant = resolve })
          return { camera: result === 'deferred' ? 'granted' : result }
        },
        openSettings: async () => { document.body.dataset['settings'] = 'opened' },
      }
    }, result)
  }

  test('fresh install accepts an address and code without camera or prior server setup', async ({ page }) => {
    const calls = await phone(page, { fresh: true })
    await nativeCamera(page, 'denied')
    await page.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined }))
    await enter(page)
    await expect(check(page)).toHaveCount(0)
    await expect(page.getByRole('dialog')).toContainText('QR scanning is unavailable')
    const address = page.getByLabel('Scan server address')
    const submit = page.getByRole('button', { name: 'Use code' })
    await page.getByLabel(/8 letters/).fill('abcdefgh')
    for (const invalid of ['http://unsafe.example', SERVER + '/pair.html#code', new URL(page.url()).origin]) {
      await address.fill(invalid)
      await submit.tap()
      expect(await address.evaluate(el => (el as HTMLInputElement).validity.customError)).toBe(true)
    }
    expect(calls).toEqual([])
    await address.fill(new URL(SERVER).host)
    await submit.tap()
    await expect(page.getByText('012345')).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
    await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
    await expect(page.locator('body')).not.toHaveAttribute('data-requested')
    expect(calls[0]?.data).toMatchObject({ invite: 'ABCD-EFGH' })
    expect(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), [SCAN_SERVER_KEY, SHELL_SESSION_KEY]))
      .toEqual([SERVER, 'session-after'])
  })

  test('camera denial opens app settings and leaves code sign-in usable', async ({ page }) => {
    const calls = await phone(page, { fresh: true })
    await nativeCamera(page, 'denied')
    await enter(page)
    await page.getByLabel('Scan server address').fill(SERVER)
    await expect(page.locator('body')).not.toHaveAttribute('data-requested')
    await check(page).tap()
    await expect(page.locator('body')).toHaveAttribute('data-requested', 'camera')
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
    await expect(page.getByRole('alert')).toContainText('not granted')
    await page.getByRole('button', { name: 'Open Settings' }).tap()
    await expect(page.locator('body')).toHaveAttribute('data-settings', 'opened')
    await expect(page.getByLabel('Scan server address')).toHaveValue(SERVER)
    await page.getByLabel(/8 letters/).fill('ABCDEFGH')
    await page.getByRole('button', { name: 'Use code' }).tap()
    await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
    expect(calls[0]?.data).toMatchObject({ invite: 'ABCD-EFGH' })
  })

  test('an explicit grant still handles a missing video input without a dead QR retry', async ({ page }) => {
    await phone(page, { fresh: true })
    await nativeCamera(page, 'granted')
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No camera', 'NotFoundError') }
    })
    await enter(page)
    await check(page).tap()
    await expect(page.getByRole('alert')).toContainText('does not provide a camera')
    await expect(check(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Settings' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Use code' })).toBeEnabled()
  })

  test('switching to a code while permission is pending never opens the camera on a late grant', async ({ page }) => {
    await phone(page, { fresh: true })
    await nativeCamera(page, 'deferred')
    await enter(page)
    await check(page).tap()
    await page.getByRole('button', { name: 'Enter code instead' }).tap()
    await page.evaluate(() => (window as unknown as { grant(): void }).grant())
    await expect(page.getByLabel('Scan server address')).toBeVisible()
    await expect(page.locator('body')).not.toHaveAttribute('data-camera')
  })

  test('a WebView that never delivers a frame returns to manual sign-in', async ({ page }) => {
    await page.clock.install()
    await phone(page, { fresh: true })
    await nativeCamera(page, 'granted')
    await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => new Promise<MediaStream>(() => {}) })
    await enter(page)
    await check(page).tap()
    await expect(page.getByLabel('QR scanner')).toBeAttached()
    await page.clock.fastForward(13_000)
    await expect(page.getByRole('alert')).toContainText('No camera image')
    await expect(page.getByLabel('Scan server address')).toBeVisible()
  })

  test('an available camera decodes locally and cannot override a typed server', async ({ page }) => {
    const calls = await phone(page, { fresh: true, camera: SERVER + '/pair.html#' + INVITE })
    await nativeCamera(page, 'granted')
    await enter(page)
    await page.getByLabel('Scan server address').fill('other.example.invalid')
    await check(page).tap()
    await expect(page.locator('body')).toHaveAttribute('data-requested', 'camera')
    await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
    await expect(page.getByRole('alert')).toContainText('other.example.invalid')
    expect(calls).toEqual([])
    await page.getByLabel('Scan server address').fill('')
    await check(page).tap()
    await expect(page.getByText('Use this Scan server on this headset?')).toBeVisible()
    await page.getByRole('button', { name: 'Continue' }).tap()
    await expect(page.locator('body')).toHaveAttribute('data-finished', 'true')
    expect(calls[0]?.data).toMatchObject({ invite: INVITE })
  })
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

test('a refused Welcome QR offers a separate Portal code without sending the invitation or restarting the camera', async ({ page }) => {
  const portal = 'https://portal.example.invalid'
  await page.routeWebSocket('**/*', () => {})
  await page.addInitScript(({ key, portal }) => {
    localStorage.setItem(key, portal)
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} } })
  }, { key: PORTAL_ADDRESS_KEY, portal })
  await syntheticCamera(page, SERVER + '/pair.html#' + INVITE)
  await page.route(SERVER + '/**', route => route.fulfill({ status: 401, json: {} }))
  const approvals: string[] = []
  await page.route(portal + '/**', route => {
    if (!route.request().url().endsWith('/api/auth/device/code')) return route.abort()
    approvals.push(route.request().postData() ?? '')
    return route.fulfill({ json: {
      device_code: 'new-portal-grant', user_code: 'WDJBMJHT', expires_in: 300,
      verification_uri: portal + '/device', verification_uri_complete: portal + '/device?user_code=WDJBMJHT',
    } })
  })
  await page.goto('/?mock=xr8&firstrun=welcome')
  await page.locator('.fp-welcome').getByRole('button', { name: 'Scan sign-in QR' }).tap()
  const dialog = page.getByRole('dialog', { name: 'Sign in with a QR code' })
  await dialog.getByRole('button', { name: 'Continue' }).tap()
  await expect(dialog.getByRole('alert')).toContainText('Companion Account')
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
  expect(approvals).toHaveLength(0)
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { document.body.dataset['camera'] = 'reopened'; throw new Error('Unexpected camera') }
  })
  await dialog.getByRole('button', { name: 'Sign in with Companion Account' }).tap()
  await expect(page.locator('.fp-signin-code')).toHaveText('WDJB-MJHT')
  expect(approvals).toHaveLength(1)
  expect(approvals[0]).not.toContain(INVITE)
  expect(await page.evaluate(key => localStorage.getItem(key), SCAN_SERVER_KEY)).toBeNull()
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
})
