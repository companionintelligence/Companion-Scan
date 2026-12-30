/** Owner and recipient use the real pair page and QR codec, with a short-lived fake grant. */
import { test, expect, type Page } from '@playwright/test'
import jsQR from 'jsqr'

const invitation = 'Q'.repeat(43)
const match = '014527'
test.use({ serviceWorkers: 'block' })

async function decodeQr(page: Page) {
  // Decode the rendered pixels, including CSS scaling, rather than redrawing
  // the source SVG at a hard-coded size that bypasses the page layout.
  const png = await page.locator('#qr svg').screenshot({ scale: 'css' })
  const pixels = await page.evaluate(async src => {
    const image = new Image()
    image.src = src
    await image.decode()
    const canvas = document.createElement('canvas')
    // Limit the amount of image data transferred between the test and browser.
    canvas.width = canvas.height = 336
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0, 336, 336)
    return Array.from(context.getImageData(0, 0, 336, 336).data)
  }, 'data:image/png;base64,' + png.toString('base64'))
  return jsQR(new Uint8ClampedArray(pixels), 336, 336)?.data
}

test('enlarging, resizing and returning preserve the live QR and manual code', async ({ page }) => {
  const requests: string[] = []
  await page.route('**/authenticate/pair/*', route => {
    const action = new URL(route.request().url()).pathname.split('/').pop()!
    if (action === 'status') return route.fulfill({ json: { state: 'waiting' } })
    requests.push(action)
    return route.fulfill({ json: {
      invite: invitation, userCode: 'ABCD-EFGH', expiresIn: 180, email: 'tester@example.test',
    } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/pair.html')
  const link = new URL(page.url()).origin + '/pair.html#' + invitation
  const symbol = page.locator('#qr svg')
  const enlarge = page.getByRole('button', { name: 'Enlarge QR code' })
  const back = page.getByRole('button', { name: 'Back to instructions' })
  const check = async (minimum: number) => {
    await expect(symbol).toBeInViewport({ ratio: 1 })
    const box = (await symbol.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(minimum)
    expect(Math.abs(box.width - box.height)).toBeLessThan(1)
    expect(await decodeQr(page)).toBe(link)
    await expect(page.locator('#fallback')).toHaveText('ABCD-EFGH')
    await expect(page.locator('#time')).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await check(600)
  await enlarge.click()
  await check(800)
  await page.setViewportSize({ width: 320, height: 568 })
  await check(280)
  await page.keyboard.press('Escape')
  await expect(enlarge).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 720 })
  await check(450)
  await enlarge.click()
  await back.click()
  await expect(page.locator('#steps')).toBeVisible()
  expect(requests).toEqual(['start'])
})

test('signed out, sign in here to display a QR, or enter the letters from the other screen', async ({ page }) => {
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/authenticate/pair/start', route => route.fulfill({ status: 401 }))
  await page.goto('/pair.html')
  await expect(page.getByRole('link', { name: 'Sign in to show QR code' })).toHaveAttribute('href', '/authenticate/oidc?redirect=%2Fpair.html')
  await expect(page.locator('#qr svg')).toHaveCount(0)
  await page.getByText('Enter a code on this device').click()
  await page.fill('#code', 'invalid')
  await page.getByText('Continue').click()
  expect(await page.locator(':invalid#code').count()).toBe(1)
})

test.describe('behind another login, as on a Companion Hub', () => {
  /** That login lets this page through by its cookie, and sends a request without one to a page of its own. */
  async function guardedServer(page: Page, start: { status?: number, json?: unknown }, baseURL: string) {
    await page.context().addCookies([{ name: 'made-up-hub-session', value: '1', url: new URL(baseURL).origin }])
    await page.route('**/authenticate/pair/*', route => {
      const request = route.request()
      if (!request.headers()['cookie']?.includes('made-up-hub-session')) {
        return route.fulfill({ status: 302, headers: { location: 'https://hub.example.invalid/sign-in' } })
      }
      if (request.method() === 'GET') return route.fulfill({ json: { enabled: true } })
      return route.fulfill(request.url().endsWith('/start') ? start : { json: { state: 'waiting' } })
    })
    await page.goto('/pair.html')
  }
  const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)

  test('an app is sent to its own sign-in, and another browser gets the letters', async ({ page, baseURL }) => {
    await guardedServer(page, { json: { invite: invitation, userCode: 'ABCD-EFGH', expiresIn: 180, email: 'tester@example.test' } }, baseURL!)
    const steps = page.locator('#steps')
    await expect(steps).toContainText('Another login guards this server')
    await expect(steps.locator('li:visible')).toHaveText([/Sign in with Companion Account.*Use phone/, /Enter sign-in code/, /six digits/])
    await expect(page.locator('#qr svg')).toBeHidden()
    await expect(page.locator('#alternative')).toHaveText(/Letters for another browser\s*ABCD-EFGH/)

    // A browser that is past that login can read the QR. On a small screen both stay under the steps that say what they are for.
    await page.setViewportSize({ width: 320, height: 568 })
    expect(await fits(page)).toBe(true)
    const below = async () => (await page.locator('#invitation').boundingBox())!.y > (await steps.boundingBox())!.y
    expect(await below()).toBe(true)
    await page.getByRole('button', { name: 'Show a QR code for a browser' }).click()
    await expect(page.locator('#qr svg')).toBeVisible()
    expect(await decodeQr(page)).toBe(new URL(page.url()).origin + '/pair.html#' + invitation)
    expect(await below()).toBe(true)
    expect(await fits(page)).toBe(true)
  })

  test('signed out of Scan, the way into an app needs no sign-in here', async ({ page, baseURL }) => {
    await guardedServer(page, { status: 401 }, baseURL!)
    await expect(page.getByRole('link', { name: 'Sign in to show a code' })).toHaveAttribute('href', '/authenticate/oidc?redirect=%2Fpair.html')
    await expect(page.locator('#steps li:visible')).toHaveText([/Sign in with Companion Account.*Use phone/])
    await expect(page.locator('#message')).not.toContainText('QR')
    await expect(page.locator('#invitation')).toBeHidden()
  })
})

for (const mode of ['quick', 'server', 'portal']) {
  test(mode + ' keeps the same invitation when its active approval method is selected again', async ({ page }) => {
    const requests: string[] = []
    await page.route('**/authenticate/pair/*', route => {
      const action = new URL(route.request().url()).pathname.split('/').pop()!
      if (action === 'status') return route.fulfill({ json: { state: 'waiting' } })
      requests.push(action)
      if (action === 'deny') return route.fulfill({ status: 204 })
      return route.fulfill({ json: {
        mode, portal: 'https://portal.example.invalid', invite: invitation,
        userCode: 'ABCD-EFGH', expiresIn: 180, email: 'tester@example.test',
      } })
    })
    await page.goto('/pair.html?mode=' + mode)
    await page.locator('#methods [aria-current]').click()
    await expect(page.locator('#fallback')).toHaveText('ABCD-EFGH')
    expect(requests).toEqual(['start'])
    await expect(page.locator('#enter')).toBeHidden()
    await expect(page.locator('#steps')).toContainText('Keep this tab open')
    await expect(page.locator('#steps')).toContainText(/PICO, Android XR or XREAL.*Enter code or scan QR.*No camera needed.*Scan QR code/)
    await expect(page.locator('#server')).toHaveText(new URL(page.url()).host)
    await page.getByRole('button', { name: 'Enlarge QR code' }).click()
    // A restored tab must not expose its cancelled code or request a new one
    // that would silently invalidate the code on the current tab.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(page.locator('#qr svg')).toHaveCount(0)
    await expect(page.locator('#fallback')).toBeEmpty()
    await expect(page.getByRole('link', { name: 'Show a new QR code' })).toBeVisible()
    await expect.poll(() => requests).toEqual(['start', 'deny'])
  })
}

test('the computer explains when another tab has replaced a still-fresh code', async ({ page }) => {
  await page.route('**/authenticate/pair/start', route => route.fulfill({ json: {
    invite: invitation, userCode: 'ABCD-EFGH', expiresIn: 180, email: 'tester@example.test',
  } }))
  await page.route('**/authenticate/pair/status', route => route.fulfill({ status: 410 }))
  await page.goto('/pair.html')
  await expect(page.locator('#qr svg')).toBeVisible()
  await expect(page.locator('#message')).toContainText('another tab')
  await expect(page.locator('#qr svg')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Show a new QR code' })).toHaveAttribute('href', '/pair.html')
})

for (const approve of [true, false]) {
  test(approve ? 'QR leads to the scanner only after approval' : 'typed code can be declined on the computer', async ({ page, context }) => {
    let state = 'waiting'
    const phone = await context.newPage()
    await phone.setViewportSize({ width: 320, height: 568 })
    await context.route('**/authenticate/pair/*', async route => {
      const request = route.request()
      // Asked by the computer's page, which looks for another login in front of the server.
      if (request.method() === 'GET') return route.fulfill({ json: { enabled: true } })
      expect(request.method()).toBe('POST')
      expect(request.headers()['x-scan-pair']).toBe('1')
      const data = request.postDataJSON()
      switch (new URL(request.url()).pathname.split('/').pop()) {
        case 'start':
          return route.fulfill({ json: { invite: invitation, userCode: 'ABCD-EFGH', expiresIn: 180, email: 'test@example.invalid' } })
        case 'join':
          expect(data).toMatchObject({ invite: approve ? invitation : 'ABCD-EFGH', client: 'browser' })
          state = 'claimed'
          return route.fulfill({ json: { deviceCode: 'private', match, expiresIn: 180 } })
        case 'status':
          return route.fulfill({ json: { state, match, client: 'browser' } })
        case 'approve':
          expect(data).toEqual({ invite: invitation, match })
          state = 'approved'
          return route.fulfill({ json: { state } })
        case 'deny':
          state = 'cancelled'
          return route.fulfill({ status: 204 })
        case 'token':
          expect(data).toEqual({ deviceCode: 'private' })
          if (state === 'approved') state = 'done'
          return route.fulfill({ status: state === 'done' ? 200 : state === 'cancelled' ? 410 : 202, json: {} })
        default: return route.abort()
      }
    })
    await phone.route('**/scanner.html*', route => route.fulfill({ contentType: 'text/html', body: '<title>Scanner</title>' }))
    // The code page asks first whether sign-in is on (src/pair/main.ts), as a server that pairs answers.
    await phone.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
    await page.goto('/pair.html')
    await expect(page.getByText('ABCD-EFGH')).toBeVisible()
    await expect(page.getByText('Approve sign-in')).toHaveCount(0)
    const link = await decodeQr(page)
    expect(link).toBe(new URL(page.url()).origin + '/pair.html#' + invitation)
    if (approve) {
      await page.getByRole('button', { name: 'Enlarge QR code' }).click()
      await phone.goto(link!)
      await expect(phone.locator('#message')).toHaveText('Open Companion Scan and choose Scan sign-in QR to read the code on your computer. Or continue in this browser.')
      // An app's URL scheme can be claimed by any app, so the invitation leaves this page only in a request to this server.
      expect(await phone.evaluate(() => [...document.links].every(a => a.origin === location.origin))).toBe(true)
      expect(await phone.content()).not.toContain(invitation)
      expect(new URL(phone.url()).hash).toBe('')
      await phone.getByText('Use this browser').click()
    } else {
      await phone.goto('/pair.html?enter=1')
      await phone.fill('#code', 'abcd-efgh')
      await phone.getByText('Continue').click()
    }
    for (const p of [page, phone]) {
      await expect(p.locator('#match')).toHaveText('014 527')
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await expect(page.locator('#qr svg')).toHaveCount(0)
    await page.getByText(approve ? 'Approve sign-in' : 'Decline', { exact: true }).click()
    if (approve) {
      await expect(phone).toHaveURL(/scanner\.html\?world=default$/)
      await expect(page.getByRole('heading')).toHaveText('Device signed in')
    } else {
      await expect(phone.getByRole('heading')).toHaveText('This code is no longer active')
      await expect(page.getByRole('heading')).toHaveText('Sign-in cancelled')
    }
  })
}

for (const mode of ['server', 'portal']) {
  test('computer opens the matching ' + mode + ' approval page without a private code', async ({ page }) => {
    const portal = 'https://portal.example.invalid'
    const approval = (mode === 'server' ? '/authenticate/device' : portal + '/device') + '?user_code=QRSTMNPV'
    await page.route('**/authenticate/pair/start', route => {
      expect(route.request().postDataJSON()).toEqual({ mode })
      return route.fulfill({ json: { mode, invite: invitation, portal, userCode: 'ABCD-EFGH', expiresIn: 300, email: 'tester@example.test' } })
    })
    await page.route('**/authenticate/pair/status', route => route.fulfill({ json: {
      mode, state: 'claimed', userCode: 'QRSTMNPV', client: 'quest',
      verificationUriComplete: new URL(approval, page.url()).href,
    } }))
    await page.goto('/pair.html?mode=' + mode)
    await expect(page.locator('#methods')).toBeVisible()
    await expect(page.locator('#methods [aria-current]')).toHaveText(mode === 'server' ? 'Scan server' : 'CI-Portal')
    await expect(page.locator('#match')).toHaveText('QRST-MNPV')
    await expect(page.locator('#methods')).toBeHidden()
    await expect(page.locator('#qr svg')).toHaveCount(0)
    const link = page.getByRole('link', { name: mode === 'server' ? 'Open Scan server' : 'Open CI-Portal' })
    await expect(link).toHaveAttribute('href', new URL(approval, page.url()).href)
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(page.getByText('Approve sign-in')).toHaveCount(0)
  })
}

for (const [agent, guidance] of [
  ['Android OculusBrowser Quest 3', 'Open Scan for Quest and choose Scan QR to read the code on your computer.'],
  ['Android PICO Browser', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Android XR', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Android XREAL', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Android', 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer. In Scan WebXR choose Enter code or scan QR.'],
  ['iPhone', 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer.'],
] as const) {
  test('QR page names the app that reads the code on ' + agent + ' and links to no app', async ({ browser, baseURL }) => {
    const device = await browser.newPage({ baseURL, userAgent: agent, serviceWorkers: 'block', ignoreHTTPSErrors: true })
    try {
      await device.goto('/pair.html#' + invitation)
      await expect(device.locator('#message')).toHaveText(guidance + ' Or continue in this browser.')
      // Any app can claim a URL scheme. No link may leave this origin or carry the invitation.
      await expect(device.locator('#actions a')).toHaveCount(0)
      expect(await device.evaluate(() => [...document.links].every(a => a.origin === location.origin))).toBe(true)
      expect(await device.content()).not.toContain(invitation)
      expect(new URL(device.url()).hash).toBe('')
      await expect(device.getByText('Use this browser')).toBeVisible()
    } finally {
      await device.close()
    }
  })
}
