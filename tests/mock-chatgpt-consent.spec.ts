import { test, expect } from '@playwright/test'
import { CHATGPT_CALLBACK, CHATGPT_CLIENT, createChatBridge } from '../server/agent_mcp/chatgpt_bridge.ts'

// A script posting Origin by hand missed the browser's no-referrer -> Origin:null behavior.
// Run Chromium's form, cookie, CSP and origin checks. Intercept every request before the network.
test('ChatGPT approval submits same-origin cookies and redirects only after local confirmation', async ({ page }) => {
  const origin = 'https://bridge.example'
  let approval = ''
  const bridge = createChatBridge({
    origin,
    upstream: 'https://scan.example/api/mcp',
    place: 'project-test',
    viewer: 'viewer-facts-00000000-0000-0000-0000-000000000000',
    onApproval: (id) => {
      approval = id
    },
  })
  const auth = new URLSearchParams({
    client_id: CHATGPT_CLIENT,
    redirect_uri: CHATGPT_CALLBACK,
    response_type: 'code',
    state: 'browser-test',
    scope: 'scan.inventory',
    resource: origin + '/mcp',
    code_challenge_method: 'S256',
    code_challenge: 'A'.repeat(43),
  })
  let matched = false
  await page.route('**/*', async (route) => {
    const r = route.request()
    const u = new URL(r.url())
    if (u.origin !== origin || !['/authorize', '/decision'].includes(u.pathname)) return route.abort()
    const headers = await r.allHeaders()
    const result = await bridge.handle(new Request(r.url(), { method: r.method(), headers, body: r.postData() }))
    if (u.pathname === '/decision') {
      const target = new URL(result.headers.get('location') ?? origin)
      matched =
        result.status === 303 &&
        headers['origin'] === origin &&
        target.origin + target.pathname === CHATGPT_CALLBACK &&
        target.searchParams.get('iss') === origin &&
        !!target.searchParams.get('code') &&
        target.searchParams.get('state') === 'browser-test'
      // Never navigate to the real ChatGPT host for this local regression test.
      return route.fulfill({ status: 200, contentType: 'text/plain', body: 'Callback intercepted' })
    }
    await route.fulfill({
      status: result.status,
      headers: Object.fromEntries(result.headers),
      body: await result.text(),
    })
  })
  await page.goto(origin + '/authorize?' + auth)
  await expect(page.locator('code')).toHaveText(approval)
  expect(bridge.approve(approval)).toBe(true)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText('Callback intercepted')).toBeVisible()
  expect(matched).toBe(true)
})
