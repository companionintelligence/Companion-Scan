/** Browser pairing on the headset pages. No camera, XR runtime, Portal or signed-in account is required. */
import { expect, test, type Page } from '@playwright/test'
import { qrCodeSvg } from '../src/ui/qr-code'

const INVITE = 'A'.repeat(43)
const DEVICE = 'B'.repeat(43)
const PORTAL = 'https://portal.example.invalid'
const START = 'Sign in with QR or code'
test.use({ serviceWorkers: 'block', viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true })

async function setup(page: Page, options: {
  approval?: Promise<void>; noCamera?: boolean; xr?: boolean; signedIn?: boolean; off?: boolean
  noPortal?: boolean; invalid?: boolean; joinMode?: 'server' | 'portal'
} = {}) {
  const calls: { action: string; body: Record<string, unknown>; origin?: string; header?: string }[] = []
  let signedIn = options.signedIn
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: !options.off } }))
  await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ status: signedIn ? 200 : 401, json: signedIn ? { name: 'Ada', sub: 'xr-ada' } : {} }))
  await page.route('**/authenticate/pair/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const action = url.pathname.split('/').at(-1)!
    if (action === 'status') return route.fulfill({ status: options.off ? 404 : 200,
      json: { enabled: true, portal: options.noPortal ? undefined : PORTAL } })
    const body = req.postDataJSON()
    calls.push({ action, body, origin: req.headers()['origin'], header: req.headers()['x-scan-pair'] })
    if (action === 'cancel') return route.fulfill({ status: 204 })
    if (action === 'token') {
      await options.approval
      signedIn = true
      return route.fulfill({ json: { ok: true } })
    }
    const mode = action === 'browser' ? body.mode : options.joinMode
    const base = mode === 'portal' ? PORTAL + '/device' : url.origin + '/authenticate/device'
    return route.fulfill({ json: { expiresIn: 60, deviceCode: DEVICE,
      ...(mode ? { mode, interval: 5, userCode: 'ABCDEFGH', verificationUriComplete:
        (options.invalid ? 'https://other.example.invalid/device' : base) + '?user_code=ABCDEFGH' }
        : { match: '012345' }),
    } })
  })
  await page.addInitScript(({ noCamera, xr }) => {
    if (xr) Object.defineProperty(navigator, 'xr', { configurable: true, value: {
      isSessionSupported: async () => true,
      requestSession: () => { document.body.dataset['xrRequest'] = 'true'; throw new Error('No permission') },
    } })
    if (noCamera) Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
  }, { noCamera: options.noCamera, xr: options.xr })
  return calls
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await page.getByRole('button', { name: START }).tap({ timeout: 20_000 })
  await expect(page.getByRole('dialog', { name: /^Sign in (to Scan|with a code)$/ })).toBeVisible()
}

test('the narrow headset sign-in sheet fits and closes without starting XR or a login request', async ({ page }) => {
  const calls = await setup(page, { xr: true })
  await open(page, '/quest.html')
  const dialog = page.getByRole('dialog')
  const close = dialog.getByRole('button', { name: 'Close' })
  await expect(close).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: 'Scan sign-in QR' })).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  await expect(dialog.getByRole('textbox')).toHaveCount(0)
  await expect(dialog.getByRole('img')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'CI-Portal' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('quest-sign-in.png') })
  await dialog.getByRole('button', { name: 'Enter a code' }).tap()
  await expect(dialog).toHaveAccessibleName('Sign in with a code')
  await expect(dialog.getByLabel('Enter sign-in code')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: test.info().outputPath('quest-code.png') })
  await dialog.getByRole('button', { name: 'Back' }).tap()
  await dialog.getByRole('button', { name: 'Use my phone' }).tap()
  await expect(dialog).toHaveAccessibleName('Use my phone')
  await expect(dialog.getByRole('button', { name: 'CI-Portal' })).toBeVisible()
  await close.tap()
  await expect(dialog).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('quest-launch.png') })
  await expect(page.locator('body')).not.toHaveAttribute('data-xr-request')
  expect(calls).toEqual([])
})

async function camera(page: Page, wrong = false): Promise<void> {
  const origin = wrong ? 'https://other.example.invalid' : new URL(page.url()).origin
  await page.evaluate(svg => {
    navigator.mediaDevices.getUserMedia = async () => {
      document.body.dataset['camera'] = 'active'
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 500
      const stream = canvas.captureStream(10)
      const track = stream.getVideoTracks()[0]!
      const stop = track.stop.bind(track)
      track.stop = () => { stop(); document.body.dataset['camera'] = track.readyState }
      // WebKit can attach after the first frame. Keep the test camera active until Scan stops the track.
      const ctx = canvas.getContext('2d')!
      const draw = () => {
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, 500, 500)
        ctx.drawImage(image, 0, 0)
      }
      draw()
      const repeat = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(repeat)
        else draw()
      }, 100)
      return stream
    }
  }, qrCodeSvg(origin + '/pair.html#' + INVITE, { size: 500 }))
}

test('Quest browser stops the camera and returns to the same Place after approval', async ({ page }) => {
  // A real user reads the match before approving. An immediate mock reply
  // could dismiss the dialog while a busy XR host was still checking it.
  let approve!: () => void
  const approval = new Promise<void>(resolve => { approve = resolve })
  const calls = await setup(page, { xr: true, approval })
  await open(page, '/quest.html?world=my-room&debug=pose')
  const before = page.url()
  await camera(page)
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByText('012345')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
  await expect(page.locator('body')).not.toHaveAttribute('data-xr-request')
  expect(await page.locator('dialog').innerText()).not.toContain(DEVICE)
  approve()
  await expect.poll(() => calls.map(c => c.action)).toEqual(['join', 'token'])
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(before)
  expect(calls[0]!.body).toMatchObject({ client: 'browser', routes: true, invite: INVITE })
  for (const call of calls) {
    expect(call.origin).toBe(new URL(before).origin)
    expect(call.header).toBe('1')
  }
})

test('a QR from another Scan server is rejected without a join or navigation', async ({ page }) => {
  const calls = await setup(page)
  await open(page, '/webxr.html')
  await camera(page, true)
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByRole('alert')).toContainText(new URL(page.url()).host)
  await expect(page.locator('body')).toHaveAttribute('data-camera', 'ended')
  expect(calls).toEqual([])
})

test('a camera refusal leaves manual codes available and cancel stops polling', async ({ page }) => {
  const calls = await setup(page, { xr: true, noPortal: true })
  await open(page, '/webxr.html?world=loft')
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new Error('Denied') } })
  await page.getByRole('button', { name: 'Scan sign-in QR' }).tap()
  await expect(page.getByRole('alert')).toContainText('Camera unavailable')
  await expect(page.getByRole('button', { name: 'CI-Portal' })).toHaveCount(0)
  await page.getByLabel('Enter sign-in code').fill('abcd-efgh')
  await page.getByRole('button', { name: 'Continue' }).tap()
  await expect(page.getByText('012345')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => calls.map(c => c.action)).toEqual(['join', 'cancel'])
  expect(calls[0]?.body['invite']).toBe('ABCD-EFGH')
  expect(calls[1]?.body['deviceCode']).toBe(DEVICE)
  await expect(page.locator('body')).not.toHaveAttribute('data-xr-request')
})

for (const mode of ['server', 'portal'] as const) {
  test('a browser without camera or WebXR can show a phone approval QR via ' + mode, async ({ page }) => {
    const calls = await setup(page, { noCamera: true })
    await open(page, '/webxr.html')
    await expect(page.getByRole('button', { name: 'Scan sign-in QR' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Use my phone' }).tap()
    const label = mode === 'portal' ? 'CI-Portal' : 'Scan server'
    await page.getByRole('button', { name: label, exact: true }).tap()
    await expect(page.getByRole('img', { name: label + ' approval QR code' })).toBeVisible()
    await expect(page.getByText('ABCDEFGH')).toBeVisible()
    await expect(page.getByRole('dialog')).toContainText(mode === 'portal' ? PORTAL : new URL(page.url()).origin)
    expect(await page.locator('.cs-dialog-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(calls[0]!.body).toEqual({ mode })
    await expect.poll(() => calls.map(c => c.action), { timeout: 8000 }).toEqual(['browser', 'token'])
    await expect(page.locator('dialog')).toHaveCount(0)
  })
}

test('a typed portal invitation cannot direct phone approval to an unrelated server', async ({ page }) => {
  const calls = await setup(page, { noCamera: true, joinMode: 'portal', invalid: true })
  await open(page, '/quest.html')
  await page.getByLabel('Enter sign-in code').fill('ABCDEFGH')
  await page.getByRole('button', { name: 'Continue' }).tap()
  await expect(page.getByRole('alert')).toContainText('could not be verified')
  await expect(page.locator('.cs-browser-qr')).toHaveCount(0)
  await expect.poll(() => calls.map(c => c.action)).toEqual(['join', 'cancel'])
})

test('a signed-out browser can use the headset editor or open the scanner directly', async ({ page }) => {
  await setup(page, { noCamera: true })
  await open(page, '/xr-world.html')
  await open(page, '/?ar=webxr&mock=xr8')
  await expect(page.getByLabel('Enter sign-in code')).toBeVisible()
})

for (const state of ['guest', 'off', 'signed in'] as const) {
  test('WebXR keeps automatic forwarding for ' + state + ' visits', async ({ page }) => {
    await setup(page, { xr: true, signedIn: state === 'signed in', off: state === 'off' })
    await page.goto('/webxr.html?mock=xr8&world=room' + (state === 'guest' ? '&token=guest' : ''))
    // Wait for the scanner document before checking which account controls
    // it mounted. The XR mock can take longer on a busy simulator host.
    await page.waitForURL(url => url.pathname === '/' && url.searchParams.get('ar') === 'webxr'
      && url.searchParams.get('world') === 'room' && (state !== 'guest' || url.searchParams.get('token') === 'guest'),
      { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await expect(page.locator('body.page-scan')).toBeAttached()
    await expect(page.getByRole('button', { name: START })).toHaveCount(0)
  })
}
