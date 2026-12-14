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

const SERVER = 'https://scan.example.test'
const SESSION = 'app-session-1'
const VIEW_KEY = 'view-kitchen-1'

interface Seen { method: string; path: string; authorization: string | null; protocol: string | null; rpc: string | null }

async function answer(route: Route, seen: Seen[]): Promise<void> {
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
  if (url.pathname === '/worlds') return json([{ shareSlug: 'kitchen', name: 'Kitchen', scanCount: 2 }])
  if (url.pathname === '/worlds/kitchen/share') return json({ links: { viewer: `${SERVER}/viewer?world=kitchen&token=${VIEW_KEY}` } })
  // As the Scan server answers a request with no key, agent access being on: its own 401, as a JSON-RPC error.
  if (url.pathname === '/api/mcp' && request.method() === 'GET') return json({ jsonrpc: '2.0', error: { code: -32001, message: 'Companion Scan needs a key.' }, id: null }, 401)
  if (url.pathname === '/api/mcp' && rpc) {
    const reply = (result: unknown) => json({ jsonrpc: '2.0', id: rpc.id, result })
    if (rpc.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'companion-scan', version: '0' } })
    if (rpc.method === 'tools/list') return reply({ tools: [{ name: 'describe_place' }] })
    if (rpc.method === 'tools/call') {
      return reply({ structuredContent: { objectCount: { value: 3 }, floorArea: { area: null }, seating: { seats: { value: 4 } } } })
    }
  }
  return json({ error: 'not found' }, 404)
}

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
    await expect(page.locator('#places input[type=checkbox]')).toBeChecked()
    await page.click('#reveal-snippet')
    await expect(page.locator('#client-snippet')).toContainText(`${SERVER}/api/mcp`)
    await expect(page.locator('#client-snippet')).toContainText(VIEW_KEY)

    // The reads carry the app's sign-in, as the editor's do.
    const reads = seen.filter((s) => s.path.startsWith('/worlds'))
    expect(reads.map((s) => s.path)).toEqual(expect.arrayContaining(['/worlds', '/worlds/kitchen/share']))
    for (const read of reads) expect(read.authorization).toBe(`Bearer ${SESSION}`)

    // Back opens the editor's own file: the app's bundle has no /editor rewrite.
    expect(await page.locator('#back-to-editor').getAttribute('href')).toBe('/viewer.html?world=kitchen&token=edit-kitchen-1')

    await page.click('#test-connection')
    await expect(page.locator('#test-result')).toContainText('Connected: 1 tools (describe_place).')
    await expect(page.locator('#test-result')).toContainText('Kitchen: no floor area yet; 3 objects; seats 4.')

    // The test asks as an agent does: with the Place's key, and the protocol version after initialize.
    const calls = seen.filter((s) => s.path === '/api/mcp' && s.method === 'POST')
    expect(calls.map((s) => s.rpc)).toEqual(['initialize', 'tools/list', 'tools/call'])
    for (const call of calls) expect(call.authorization).toBe(`Bearer ${VIEW_KEY}`)
    expect(calls.slice(1).map((s) => s.protocol)).toEqual(['2025-06-18', '2025-06-18'])

    expect(askedOwnOrigin).toEqual([])
  })
})
