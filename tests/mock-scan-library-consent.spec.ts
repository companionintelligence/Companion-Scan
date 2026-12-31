import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { test, expect, type Page } from '@playwright/test'
import { CHATGPT_CALLBACK, CHATGPT_CLIENT, createChatBridge } from '../server/agent_mcp/chatgpt_bridge.ts'
import { createLibraryLogin } from '../server/agent_mcp/library_login.ts'

// Use two loopback sites and a real redirect chain so Chromium enforces
// SameSite, CSP, the form Origin and the one-use public link cookie.
test('library consent returns through the private account and public bridge in the same browser', async ({ page }) => {
  await consent(page, false)
})

test('a second Library tab cannot replace the first approval or lose its own', async ({ page }) => {
  await consent(page, true)
})

test('library consent offers photos and camera views separately, both off by default', async ({ page }) => {
  await consent(page, false, true)
})

async function consent(page: Page, retry: boolean, enablePhotos = false) {
  const steps: string[] = []
  let dispatch: (req: Request) => Promise<Response>
  const server = createServer(
    {
      key: readFileSync('tests/fixtures/tailscale-cert/valid-key.pem'),
      cert: readFileSync('tests/fixtures/tailscale-cert/valid-cert.pem'),
    },
    async (req, res) => {
      if (req.url === '/favicon.ico') return res.writeHead(204).end()
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const headers = new Headers()
      for (const key of ['cookie', 'origin', 'content-type']) {
        const value = req.headers[key]
        if (value) headers.set(key, String(value))
      }
      const response = await dispatch(
        new Request('https://' + req.headers.host + req.url, {
          method: req.method,
          headers,
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        }),
      )
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text())
    },
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback port')
    const origin = 'https://127.0.0.1:' + address.port
    const scanOrigin = 'https://localhost:' + address.port
    const { account, handlePrivate } = createLibraryLogin({
      origin,
      scanOrigin,
      scansDir: '/unused',
      loopback: 'http://127.0.0.1:18080',
      enablePhotos,
      enableSplats: true,
      fetchFn: async (_input, init) => {
        if (new Headers(init?.headers).get('cookie') !== 'cs_session=test') return new Response(null, { status: 401 })
        return Response.json({ via: 'session', sub: 'owner', email: 'owner@example.test' })
      },
    })
    const bridge = createChatBridge({ origin, account })
    await page
      .context()
      .addCookies([
        { url: scanOrigin, name: 'cs_session', value: 'test', sameSite: 'Lax', httpOnly: true, secure: true },
      ])
    dispatch = async (req) => {
      const url = new URL(req.url)
      steps.push(req.method + ' ' + url.pathname)
      if (url.origin === origin && req.headers.get('cookie')?.includes('cs_session'))
        return new Response('Cookie leaked')
      const res = await (url.origin === origin ? bridge.handle(req) : handlePrivate(req))
      if (url.pathname !== '/connected') return res
      // Intercept the terminal callback. Nothing leaves this computer.
      const callback = new URL(res.headers.get('location') ?? origin)
      const ok =
        res.status === 303 &&
        callback.origin + callback.pathname === CHATGPT_CALLBACK &&
        callback.searchParams.has('code')
      const clear = res.headers.get('set-cookie')
      return new Response(ok ? 'Approved ' + callback.searchParams.get('state') : 'Failed ' + res.status, {
        headers: clear ? { 'Set-Cookie': clear } : {},
      })
    }
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: CHATGPT_CLIENT,
      redirect_uri: CHATGPT_CALLBACK,
      state: 'browser',
      scope: 'scan.library',
      resource: origin + '/mcp',
      code_challenge_method: 'S256',
      code_challenge: 'A'.repeat(43),
    })
    await page.goto(origin + '/authorize?' + params)
    if (!enablePhotos) await expect(page.getByText('Photos are excluded.')).toBeVisible()
    if (retry) {
      const second = await page.context().newPage()
      params.set('state', 'retry')
      await second.goto(origin + '/authorize?' + params)
      await expect(second.getByText('Photos are excluded.')).toBeVisible()
      await page.getByRole('button', { name: 'Connect library' }).click()
      await expect(page.locator('body')).toHaveText('Approved browser', { timeout: 2000 })
      await second.getByRole('button', { name: 'Connect library' }).click()
      await expect(second.locator('body')).toHaveText('Approved retry')
      await second.close()
      expect(await page.context().cookies(origin)).toHaveLength(0)
      return
    }
    const camera = page.getByRole('checkbox', { name: /Allow 3D camera views on request/ })
    await expect(camera).not.toBeChecked()
    const photos = page.getByRole('checkbox', { name: /allow individual scan photos/i })
    if (enablePhotos) {
      await expect(photos).not.toBeChecked()
      await page.screenshot({ path: test.info().outputPath('library-consent.png'), fullPage: true })
    }
    await camera.check()
    await expect(camera).toBeChecked()
    if (enablePhotos) await expect(photos).not.toBeChecked()
    await page.getByRole('button', { name: 'Connect library' }).click()
    await expect(page.locator('body')).toHaveText('Approved browser')
    expect(steps).toEqual([
      'GET /authorize',
      'GET /authenticate/scan-library/',
      'POST /authenticate/scan-library/',
      'GET /connected',
    ])
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
