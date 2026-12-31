/**
 * "Connect an AI agent" (agents.html, src/agents/agents-page.ts) in the app: the page is the app's own bundle there, so
 * it must read the Places from the Scan server set in the app and give agents that server's /api/mcp, not its own.
 *
 * A Capacitor shell is faked before any page script runs (as tests/mock-export-offline-shell.spec.ts does), with a
 * server address and a sign-in kept as the app keeps them. The server is a route on another origin that answers the
 * page's reads and the MCP calls of its connection test, with CORS headers as the Scan server sends them.
 *
 * Run: npx playwright test --project=chromium-mock mock-agents-page-app-server
 */
import { test, expect, type Route } from '@playwright/test'
import { MEMORY_GOES, MEMORY_KEEP_TERMS } from '../src/shared/memory-keep'

const SERVER = 'https://scan.example.test'
const SESSION = 'app-session-1'
const VIEW_KEY = 'viewer-facts-kitchen-1'

interface Seen { method: string; path: string; authorization: string | null; protocol: string | null; rpc: string | null }

async function answer(route: Route, seen: Seen[], place = 'kitchen'): Promise<void> {
  const request = route.request()
  const url = new URL(request.url())
  const cors = {
    'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  }
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
  const body = request.postData()
  const rpc = body ? JSON.parse(body) as { id: number; method: string } : null
  seen.push({
    method: request.method(),
    path: url.pathname,
    authorization: request.headers()['authorization'] ?? null,
    protocol: request.headers()['mcp-protocol-version'] ?? null,
    rpc: rpc?.method ?? null,
  })
  const json = (value: unknown, status = 200) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
  if (url.pathname === '/worlds') return json([{ shareSlug: 'kitchen', name: 'Kitchen', projectId: 'proj-kitchen', scanCount: 2 }])
  if (url.pathname === '/worlds/kitchen/members') {
    if (request.method() === 'POST') return json({ token: VIEW_KEY, member: { agentScope: 'facts', expiresAt: new Date(Date.now() + 86_400_000).toISOString() } }, 201)
    return json({ assigned: true, scans: 2, enabled: true, members: [] })
  }
  // As the Scan server answers a request with no key, agent access being on: its own 401, as a JSON-RPC error.
  if (url.pathname === '/api/mcp' && request.method() === 'GET') return json({ jsonrpc: '2.0', error: { code: -32001, message: 'Companion Scan needs a key.' }, id: null }, 401)
  if (url.pathname === '/api/mcp' && rpc) {
    const reply = (result: unknown) => json({ jsonrpc: '2.0', id: rpc.id, result })
    if (rpc.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'companion-scan', version: '0' } })
    if (rpc.method === 'tools/list') return reply({ tools: [{ name: 'describe_place' }] })
    if (rpc.method === 'tools/call') {
      return reply({ structuredContent: { place, objectCount: { value: 3 }, floorArea: { area: null }, seating: { seats: { value: 4 } } } })
    }
  }
  return json({ error: 'not found' }, 404)
}

/** One answer of that server, for a test with answers of its own. */
const reply = (route: Route, json: unknown, status = 200): Promise<void> => route.fulfill({
  status, json, headers: { 'Access-Control-Allow-Origin': route.request().headers()['origin'] ?? '*', 'Access-Control-Allow-Credentials': 'true' },
})

test.describe('the Connect an AI agent page in the Android app', () => {
  test.setTimeout(60_000)

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(({ server, session }) => {
      ;(window as unknown as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {},
      }
      localStorage.setItem('companion-scan-server', server)
      localStorage.setItem('companion-scan-shell-session', session)
    }, { server: SERVER, session: SESSION })
  })

  test('reads the Places from the server set in the app and gives agents its endpoint', async ({ page, baseURL }) => {
    const seen: Seen[] = []
    await page.route(`${SERVER}/**`, (route) => answer(route, seen))
    const ownOrigin = new URL(baseURL!).origin
    const askedOwnOrigin: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.origin === ownOrigin && /^\/(worlds|api\/mcp)/.test(url.pathname)) askedOwnOrigin.push(url.pathname)
    })

    await page.goto('/agents.html?world=kitchen&token=edit-kitchen-1')

    await expect(page.locator('#endpoint')).toHaveText(`${SERVER}/api/mcp`)
    await expect(page.locator('#places')).toContainText('Kitchen')
    await expect(page.locator('#places')).toContainText('2 scans')
    await expect(page.locator('#places input[type=radio]')).toBeChecked()
    await expect(page.locator('#copy-snippet')).toBeDisabled()
    // The setup holds the key, so there is none before Connect. Connect also tests the key.
    await expect(page.locator('#setup-part')).toBeHidden()
    await page.getByRole('button', { name: 'Connect' }).click()
    await expect(page.locator('#setup-part')).toBeVisible()
    await page.click('#reveal-snippet')
    await expect(page.locator('#client-snippet')).toContainText(`${SERVER}/api/mcp`)
    await expect(page.locator('#client-snippet')).toContainText(VIEW_KEY)

    // The reads carry the app's sign-in, as the editor's do.
    const reads = seen.filter((s) => s.path.startsWith('/worlds'))
    expect(reads.map((s) => s.path)).toEqual(expect.arrayContaining(['/worlds', '/worlds/kitchen/members']))
    for (const read of reads) expect(read.authorization).toBe(`Bearer ${SESSION}`)

    // Back opens the editor's own file: the app's bundle has no /editor rewrite.
    expect(await page.locator('#back-to-editor').getAttribute('href')).toBe('/viewer.html?world=kitchen&token=edit-kitchen-1')

    if (process.env['SHOTS']) {
      await page.click('#reveal-snippet')
      await page.screenshot({ fullPage: true, path: `${process.env['SHOTS']}/agents-connected.png` })
    }
    await expect(page.getByRole('button', { name: 'Test again' })).toBeVisible()
    await expect(page.locator('#test-result')).toContainText('Connected: 1 tools (describe_place).')
    await expect(page.locator('#test-result')).toContainText('Kitchen · no floor area yet · 3 positioned objects · seats 4')

    // The test asks as an agent does: with the Place's key, and the protocol version after initialize.
    const probes = seen.filter((s) => s.path === '/api/mcp' && s.method === 'GET')
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) expect(probe.authorization).toBeNull()
    const calls = seen.filter((s) => s.path === '/api/mcp' && s.method === 'POST')
    expect(calls.map((s) => s.rpc)).toEqual(['initialize', 'tools/list', 'tools/call'])
    for (const call of calls) expect(call.authorization).toBe(`Bearer ${VIEW_KEY}`)
    expect(calls.slice(1).map((s) => s.protocol)).toEqual(['2025-06-18', '2025-06-18'])

    expect(askedOwnOrigin).toEqual([])
  })

  test('offers the Place to Companion Memory first, and hides the key steps where the server takes no key', async ({ page }) => {
    let on = false
    const asked: string[] = []
    await page.route(`${SERVER}/**`, (route) => answer(route, []))
    await page.route((url) => url.origin === SERVER && /^\/(memory\/status|worlds\/kitchen\/memory-keep|api\/mcp)$/.test(url.pathname), (route) => {
      const request = route.request()
      const headers = {
        'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*', 'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, X-No-Queue',
      }
      const url = new URL(request.url())
      if (request.method() === 'OPTIONS') return route.fallback()
      if (url.pathname === '/api/mcp') return route.fulfill({ status: 404, headers, json: { error: 'Not found' } })
      if (url.pathname === '/memory/status') return route.fulfill({ headers, json: { enabled: true, baseUrl: 'https://memory.example.test' } })
      if (request.method() === 'POST') {
        asked.push(`${url.search} ${request.postData()}`)
        on = true
      }
      return route.fulfill({ headers, json: { on, again: on ? null : '2026-12-30T10:00:00.000Z', sent: on ? 2 : 0, incomplete: 0, others: 0, scans: 2 } })
    })
    await page.goto('/agents.html?world=kitchen&token=edit-kitchen-1')
    // The page asks as the phone does, and says that a yes to the older words is asked for again.
    await expect(page.locator('#memory-heading')).toHaveText('Send Kitchen to Companion Memory?')
    await expect(page.locator('#memory-line')).toContainText('Nothing goes until you turn it on again.')
    await expect(page.locator('#memory-line')).toContainText('to the Memory connected to this server (memory.example.test). Its owner gets:')
    await expect(page.locator('#memory-goes li')).toHaveText([...MEMORY_GOES])
    await expect(page.locator('#memory-stop')).toHaveText('Turn it off in Share at any time. Memory keeps what it has.')
    await expect(page.locator('#server-status')).toContainText('Other assistants are off on this server')
    await expect(page.locator('#client-tabs')).toBeHidden()
    await expect(page.locator('#connections-part')).toBeHidden()
    if (process.env['SHOTS']) await page.screenshot({ fullPage: true, path: `${process.env['SHOTS']}/agents-memory.png` })
    await page.getByRole('button', { name: 'Turn on' }).click()
    await expect(page.locator('#memory-heading')).toHaveText('Kitchen goes to Companion Memory')
    await expect(page.locator('#memory-line')).toContainText('All 2 scans are sent.')
    await expect(page.locator('#memory-goes li')).toHaveCount(0)
    await expect(page.locator('#memory-turn-on')).toBeHidden()
    expect(asked).toEqual([`?token=edit-kitchen-1 {"on":true,"terms":${MEMORY_KEEP_TERMS}}`])
  })

  test('Turn on waits until the card names the Place that was chosen, and is for that Place', async ({ page }) => {
    const asked: string[] = []
    let answered = Promise.resolve()
    let refused = Promise.resolve()
    await page.route(`${SERVER}/**`, (route) => answer(route, []))
    await page.route((url) => url.origin === SERVER && /^\/(worlds|worlds\/office\/members|memory\/status|worlds\/\w+\/memory-keep)$/.test(url.pathname), async (route) => {
      const { pathname } = new URL(route.request().url())
      const method = route.request().method()
      if (method === 'OPTIONS') return route.fallback()
      if (pathname === '/worlds') {
        return reply(route, ['Kitchen', 'Office'].map((name) => ({ shareSlug: name.toLowerCase(), name, projectId: `proj-${name}`, scanCount: 2 })))
      }
      if (pathname === '/worlds/office/members') return reply(route, { assigned: true, scans: 2, enabled: true, members: [] })
      if (pathname === '/memory/status') {
        await answered
        return reply(route, { enabled: true })
      }
      if (method === 'GET') return reply(route, { on: asked.includes(pathname) && pathname.includes('office'), sent: 0, scans: 2 })
      asked.push(pathname)
      if (pathname.includes('office')) return reply(route, { on: true, sent: 0, scans: 2 })
      await refused
      return reply(route, { error: 'Forbidden' }, 403)
    })
    const held = () => {
      let release = () => {}
      return { until: new Promise<void>((resolve) => { release = resolve }), release: () => release() }
    }
    await page.goto('/agents.html?world=kitchen')
    const heading = page.locator('#memory-heading')
    const turnOn = page.getByRole('button', { name: 'Turn on' })
    await expect(heading).toContainText('Kitchen')

    // Another Place is chosen while the server still refuses the first one, and it takes long to say how its Memory is.
    const [status, refusal] = [held(), held()]
    answered = status.until
    refused = refusal.until
    await turnOn.click()
    await page.locator('#places').getByText('Office').click()
    await expect(turnOn).toBeHidden()
    await expect(heading).toBeHidden()
    refusal.release()
    status.release()
    await expect(heading).toContainText('Office')
    await expect(page.locator('#memory-result')).toBeEmpty()
    await turnOn.click()
    await expect(turnOn).toBeHidden()
    await expect(heading).toContainText('Office')
    expect(asked).toEqual(['/worlds/kitchen/memory-keep', '/worlds/office/memory-keep'])
  })

  test('with agent access off, the owner can still revoke a key made before', async ({ page }) => {
    const members = [{ memberId: 'k1', label: 'Old laptop', agentScope: 'facts', expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString() }]
    const asked: string[] = []
    await page.route(`${SERVER}/**`, (route) => answer(route, []))
    await page.route((url) => url.origin === SERVER && /^\/(api\/mcp|worlds\/kitchen\/members.*)$/.test(url.pathname), (route) => {
      const { pathname } = new URL(route.request().url())
      if (route.request().method() === 'OPTIONS') return route.fallback()
      if (pathname === '/api/mcp') return reply(route, { error: 'Not found' }, 404)
      if (route.request().method() === 'POST') {
        asked.push(pathname)
        members.length = 0
        return reply(route, { revoked: true })
      }
      return reply(route, { assigned: true, scans: 2, enabled: false, canRevoke: true, members })
    })
    await page.goto('/agents.html?world=kitchen')
    await expect(page.locator('#server-status')).toContainText('Other assistants are off on this server')
    await expect(page.getByText('Old laptop')).toBeVisible()
    await expect(page.locator('#connections-hint')).toContainText('You can revoke connections below.')
    await expect(page.locator('#client-tabs')).toBeHidden()
    await expect(page.locator('#grant-create')).toBeHidden()
    if (process.env['SHOTS']) await page.screenshot({ fullPage: true, path: `${process.env['SHOTS']}/agents-off-connections.png` })
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Revoke' }).click()
    await expect(page.getByText('Connection revoked.')).toBeVisible()
    await expect(page.getByText('Old laptop')).toHaveCount(0)
    await expect(page.locator('#connections-hint'), 'nothing is left to revoke').toBeEmpty()
    expect(asked).toEqual(['/worlds/kitchen/members/k1/revoke'])
  })

  test('ChatGPT keeps the one-day facts key separate from the bridge command and chat URL', async ({ page }) => {
    const seen: Seen[] = []
    await page.route(`${SERVER}/**`, (route) => answer(route, seen))
    await page.goto('/agents.html?world=kitchen')
    await page.locator('#grant-scope').selectOption('spatial')
    await page.getByRole('tab', { name: 'ChatGPT' }).click()
    await expect(page.locator('#grant-scope')).toHaveValue('facts')
    await expect(page.locator('#grant-scope')).toBeDisabled()
    await expect(page.locator('#grant-days')).toHaveValue('1')
    await expect(page.locator('#grant-days')).toBeDisabled()
    await expect(page.locator('#test-connection')).toBeHidden()
    const granted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/members'))
    await page.click('#grant-create')
    expect((await granted).postDataJSON()).toEqual({ label: 'ChatGPT', days: 1, scope: 'facts' })
    await expect(page.locator('#copy-private-key')).toBeEnabled()
    await expect(page.locator('#reveal-snippet')).toBeHidden()
    await expect(page.locator('#client-steps')).toContainText('OAuth')
    await expect(page.locator('#client-snippet')).toContainText('SCAN_PLACE="kitchen"')
    await expect(page.locator('#client-snippet')).toContainText(`SCAN_MCP_URL="${SERVER}/api/mcp"`)
    await expect(page.locator('#client-snippet')).toContainText('SCAN_VIEWER_FILE')
    await expect(page.locator('#client-snippet')).not.toHaveClass(/masked/)
    await expect(page.locator('#client-snippet')).not.toContainText('?token=')
    await expect(page.locator('#questions li')).toHaveCount(1)
    await expect(page.locator('#questions')).toContainText('inventory')
    expect(await page.content()).not.toContain(VIEW_KEY)
    if (process.env['SHOTS']) await page.screenshot({ fullPage: true, path: `${process.env['SHOTS']}/chatgpt-web.png` })
    await page.setViewportSize({ width: 320, height: 680 })
    expect(await page.locator('#client-snippet').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await page.getByRole('tab', { name: 'Hermes' }).click()
    await expect(page.locator('#grant-days')).toBeEnabled()
    await expect(page.locator('#grant-scope')).toBeEnabled()
    await expect(page.locator('#grant-scope')).toHaveValue('spatial')
    await expect(page.locator('#copy-snippet')).toBeDisabled()
    // Another assistant needs a key of its own, so there is none to test yet.
    await expect(page.locator('#test-connection')).toBeHidden()
  })

  test('a reply about another Place cannot verify a connection', async ({ page }) => {
    await page.route(`${SERVER}/**`, (route) => answer(route, [], 'office'))
    await page.goto('/agents.html?world=kitchen')
    await page.click('#grant-create')
    await page.click('#test-connection')
    await expect(page.locator('#test-result')).toContainText('Could not verify access to Kitchen.')
    await expect(page.locator('#test-result .ok')).toHaveCount(0)
  })
})

test('unassigned scans require explicit filing before granting, and a retry reuses the same Place', async ({ page }) => {
  let created = 0
  let moved = 0
  let issued = 0
  await page.route('**/worlds', r => r.fulfill({ json: [{ shareSlug: 'default', name: 'Unassigned', scanCount: 1 }] }))
  await page.route('**/worlds/default/members', r => r.fulfill({ json: {
    enabled: true, canFile: true, members: [], assigned: false, scans: 1,
    inventory: [{ scanId: 's1', name: 'Quest Office', taggedPhotos: 15, capturedAt: null }],
  } }))
  await page.route('**/projects', r => {
    created++
    expect(r.request().postDataJSON()).toEqual({ name: 'Workshop' })
    return r.fulfill({ status: 201, json: { projectId: 'proj-123' } })
  })
  await page.route('**/projects/proj-123/scans/s1', r => {
    moved++
    expect(r.request().method()).toBe('PATCH')
    return r.fulfill({ status: moved === 1 ? 409 : 200, json: { ok: moved > 1 } })
  })
  await page.route('**/worlds/project-proj-123', r => r.fulfill({ json: { shareSlug: 'project-proj-123', name: 'Workshop', scans: [{}] } }))
  await page.route('**/worlds/project-proj-123/members', r => {
    if (r.request().method() === 'POST') issued++
    return r.fulfill({ json: { enabled: true, assigned: true, members: [], scans: 1 } })
  })
  await page.goto('/agents.html?world=default')
  await expect(page.locator('#grant-create')).toBeDisabled()
  await expect(page.getByLabel('Unassigned scan')).toContainText('Quest Office · 15 tagged photos')
  await page.getByLabel('New Place name').fill('Workshop')
  await page.getByRole('button', { name: 'Create Place and move scan' }).click()
  await page.getByRole('button', { name: 'Retry move' }).click()
  await page.waitForURL('**/agents.html?world=project-proj-123')
  await expect(page.locator('#grant-create')).toBeEnabled()
  expect([created, moved, issued]).toEqual([1, 2, 0])
})
