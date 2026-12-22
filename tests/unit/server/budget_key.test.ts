/**
 * budget_key.test.ts: every per-address budget counts an IPv6 client by its /64 (server/public_gate.ts budgetKey).
 *
 * A network gives one host a whole /64 and the host may send from any address in it. Keyed on the address itself, one
 * host took as many budgets as it liked: four addresses filled the 32 device codes. Each budget is driven here through
 * the real routes (registerPortalAuth with app.request), with the peer's address in the request's bindings, as
 * @hono/node-server gives it. Four addresses of one /64 together get what one address gets, then 429; an address in the
 * next /64 still gets in. POST /client-logs lives in server/main.ts, which serves at import, so its wiring is read as
 * source. Run: node --test tests/unit/server/budget_key.test.ts
 */
import { Hono } from 'hono'
import * as fs from 'node:fs/promises'
import type os from 'node:os'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEVICE_CODE_TTL_MS } from '../../../server/device_sign_in.ts'
import { registerPortalAuth, SESSION_COOKIE, signSession } from '../../../server/portal_auth.ts'
import { PORTAL_PAIRING_PATH } from '../../../server/portal_pairing.ts'
import { budgetKey } from '../../../server/public_gate.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { assert, assertEquals } from './assert.ts'

const BASE = 'https://scan.example'
const SECRET = 'budget-key-test-secret'
const OWNER = 'owner@example.com'

/** Four addresses of one /64, written as a host or a proxy might write them. */
const ONE_SLASH_64 = ['2001:db8:1:2::a', '2001:DB8:1:2:0:0:0:B', '2001:db8:1:2:ffff:ffff:ffff:fffe', '2001:0db8:0001:0002:1:2:3:4']
/** An address in the next /64. */
const NEXT_SLASH_64 = '2001:db8:1:3::a'
/** One IPv4 address, whose budget is what one address gets. */
const ONE_IPV4 = '203.0.113.9'

// ── The key ─────────────────────────────────────────────────────────────────

test('budgetKey: the addresses of one /64 share a key, however they are written, and the next /64 has its own', () => {
  for (const address of ONE_SLASH_64) assertEquals(budgetKey(address), '2001:db8:1:2::/64', address)
  assertEquals(budgetKey(NEXT_SLASH_64), '2001:db8:1:3::/64')
  assertEquals(budgetKey('2001:db8::1'), '2001:db8::/64', 'zero groups inside the prefix')
  assertEquals(budgetKey('2001:db8:0:0:1::'), '2001:db8::/64', 'zero groups after it')
})

test('budgetKey: an IPv4-mapped IPv6 address counts as its IPv4 address, written either way', () => {
  assertEquals(budgetKey('::ffff:203.0.113.7'), '203.0.113.7')
  assertEquals(budgetKey('::ffff:cb00:7107'), '203.0.113.7')
  assertEquals(budgetKey('::FFFF:127.0.0.1'), '127.0.0.1')
  assertEquals(budgetKey('203.0.113.7'), '203.0.113.7', 'an IPv4 address is its own key')
})

test('budgetKey: a NAT64 or Teredo address counts as the IPv4 client it stands for, not as its translator\'s /64', () => {
  assertEquals(budgetKey('64:ff9b::203.0.113.7'), '203.0.113.7')
  assertEquals(budgetKey('64:ff9b::cb00:7108'), '203.0.113.8', 'the next IPv4 client of that translator has a key of its own')
  // RFC 4380's example: a client at 192.0.2.45 behind the relay 65.54.227.120.
  assertEquals(budgetKey('2001:0:4136:e378:8000:63bf:3fff:fdd2'), '192.0.2.45')
  assertEquals(budgetKey('64:ff9b:1::1'), '64:ff9b:1::/64', 'only the well-known /96 is read as NAT64')
})

// The interface list of a server on a home network with IPv6: its global address there, a link-local one and loopback.
const HOME_SERVER = {
  lo: [
    { address: '127.0.0.1', family: 'IPv4', internal: true },
    { address: '::1', family: 'IPv6', internal: true },
    // An address on loopback is no network other machines are on.
    { address: '2001:db8:9:9::1', family: 'IPv6', internal: true },
  ],
  eth0: [
    { address: '192.168.1.21', family: 'IPv4', internal: false },
    { address: '2001:db8:1:2::1', family: 'IPv6', internal: false },
    { address: 'fe80::1%eth0', family: 'IPv6', internal: false },
  ],
  tailscale0: [{ address: 'fd7a:115c:a1e0::4e33:a14', family: 'IPv6', internal: false }],
} as unknown as ReturnType<typeof os.networkInterfaces>

test('budgetKey: the devices of the /64 this machine has a global address in keep their own key, as on a private network', () => {
  for (const address of ONE_SLASH_64) assertEquals(budgetKey(address, HOME_SERVER), address, address)
  assertEquals(budgetKey(NEXT_SLASH_64, HOME_SERVER), '2001:db8:1:3::/64', 'a /64 the machine is not on still counts as one')
  assertEquals(budgetKey('2001:db8:9:9::a', HOME_SERVER), '2001:db8:9:9::/64', 'an address on loopback names no network')
  assertEquals(budgetKey('64:ff9b::203.0.113.7', HOME_SERVER), '203.0.113.7', 'a translated client keys as before')
  const away = { eth0: [{ address: '2001:db8:5:5::1', family: 'IPv6', internal: false }] } as unknown as ReturnType<typeof os.networkInterfaces>
  assertEquals(budgetKey(ONE_SLASH_64[0]!, away), '2001:db8:1:2::/64', 'on another network the same address counts as its /64')
  assertEquals(budgetKey(ONE_SLASH_64[0]!, {}), '2001:db8:1:2::/64', 'with no interfaces, as on a machine with no IPv6')
})

test('budgetKey: loopback and private addresses keep their own key, as before', () => {
  for (const address of ['::1', 'fe80::1', 'fe80::1%en0', 'fd7a:115c:a1e0::4e33:a14', 'fd7a:115c:a1e0::4e33:a15', 'fc00::1',
    '127.0.0.1', '10.0.0.1', '192.168.1.21', '100.83.10.20']) {
    assertEquals(budgetKey(address), address, address)
  }
})

test('budgetKey: what is not an address is its own key', () => {
  for (const value of ['unknown', '', 'not-an-address', '2001:db8::zz']) assertEquals(budgetKey(value), value, JSON.stringify(value))
})

// ── The routes ──────────────────────────────────────────────────────────────

interface TestApp {
  app: Hono
  /** The test's clock, in ms. */
  clock: { ms: number }
}

function makeApp(): TestApp {
  const clock = { ms: Date.now() }
  const app = new Hono()
  registerPortalAuth(app, {
    enabled: true, issuerUrl: 'https://portal.invalid', clientId: 'ci-web-xr-scan', publicBaseUrl: BASE,
    allowedEmails: [OWNER], jwksUri: '', audience: ['ci-web-xr-scan'], sessionSecret: SECRET, sessionTtlSec: 604800,
  }, { now: () => clock.ms, fetch: async () => new Response(null, { status: 404 }) })
  return { app, clock }
}

/** The bindings @hono/node-server gives a request from `address`: the Node request, whose socket is the peer. */
function from(address: string) {
  return { incoming: { socket: { remoteAddress: address } } }
}

type Send = (address: string) => Promise<Response>

/** The status of one request, with its body let go. */
async function statusOf(send: Send, address: string): Promise<number> {
  const res = await send(address)
  await res.body?.cancel()
  return res.status
}

/** How many requests one address gets before its first 429. */
async function oneAddressBudget(send: Send, address: string, most: number): Promise<number> {
  for (let i = 0; i <= most; i++) if ((await statusOf(send, address)) === 429) return i
  throw new Error(`${address} got ${most + 1} requests and no 429`)
}

/**
 * Sends from the four addresses of one /64 in turn. Together they get `budget` requests, what one address gets, and
 * then 429, each of them. An address in the next /64 is not refused. Keyed on the address, they got four budgets.
 */
async function assertOneBudgetPerSlash64(name: string, send: Send, budget: number): Promise<void> {
  assert(budget > 0, `${name}: one address gets some requests`)
  for (let i = 0; i < budget; i++) {
    const address = ONE_SLASH_64[i % ONE_SLASH_64.length]!
    const status = await statusOf(send, address)
    assert(status !== 429, `${name}: request ${i + 1} of ${budget}, from ${address}, is in the /64's budget (got 429)`)
  }
  for (const address of ONE_SLASH_64) {
    assertEquals(await statusOf(send, address), 429, `${name}: ${address} is refused once its /64 spent ${budget} requests`)
  }
  const next = await statusOf(send, NEXT_SLASH_64)
  assert(next !== 429, `${name}: the next /64 has a budget of its own (got ${next})`)
}

async function sessionCookie(sid = crypto.randomUUID()): Promise<string> {
  const token = await signSession({ sid, sub: 'owner-sub', email: OWNER, name: 'Owner', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

test('device codes (POST /authenticate/device/code): four addresses of one /64 share one address\'s budget', async () => {
  const t = makeApp()
  const send: Send = (address) =>
    Promise.resolve(t.app.request(`${BASE}/authenticate/device/code`, json({ client_id: 'companion-unity-scan' }), from(address)))
  const budget = await oneAddressBudget(send, ONE_IPV4, 32)
  // Its codes leave the pool of waiting codes (a 503 once full); its budget runs on.
  t.clock.ms += DEVICE_CODE_TTL_MS
  await assertOneBudgetPerSlash64('device codes', send, budget)
})

test('device codes through a trusted proxy: the forwarded addresses of one /64 share a budget, and the page shows each one', async () => {
  const t = makeApp()
  // A loopback peer is a trusted proxy, as Vite is: its X-Forwarded-For names the client (server/forwarded.ts).
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/device/code`,
    json({ client_id: 'companion-unity-scan' }, { 'x-forwarded-for': address }), from('127.0.0.1')))
  const budget = await oneAddressBudget(send, ONE_IPV4, 32)
  t.clock.ms += DEVICE_CODE_TTL_MS
  const first = await send(ONE_SLASH_64[0]!)
  assertEquals(first.status, 200, 'the first code of the /64')
  const { user_code: userCode } = await first.json() as { user_code: string }
  await assertOneBudgetPerSlash64('device codes, forwarded', send, budget - 1)
  // Only the budget's key changed: the approval page names the address the code was asked from.
  const page = await t.app.request(`${BASE}/authenticate/device?user_code=${userCode}`, { headers: { cookie: await sessionCookie() } },
    from('10.0.0.2'))
  assertEquals(page.status, 200, 'the consent page')
  const html = await page.text()
  assert(html.includes(`<dt>Asked from</dt><dd>${ONE_SLASH_64[0]}<br>`), 'the page names the address itself, not its /64')
})

test('device polls naming no code (POST /authenticate/device/token): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/device/token`, json({
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'x'.repeat(43), client_id: 'companion-unity-scan',
  }), from(address)))
  await assertOneBudgetPerSlash64('unknown device polls', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('the approval page (GET and POST /authenticate/device): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  let turn = 0
  // Loads and posts alternate: both are charged to the one page budget.
  const send: Send = (address) => Promise.resolve(turn++ % 2 === 0
    ? t.app.request(`${BASE}/authenticate/device`, {}, from(address))
    : t.app.request(`${BASE}/authenticate/device`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: '',
    }, from(address)))
  await assertOneBudgetPerSlash64('approval page', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('QR sign-in starts (POST /authenticate/pair/start): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const cookie = await sessionCookie()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/start`,
    json({}, { cookie, origin: BASE, 'x-scan-pair': '1' }), from(address)))
  await assertOneBudgetPerSlash64('QR starts', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('browser sign-ins (POST /authenticate/pair/browser): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/browser`,
    json({ mode: 'server' }, { origin: BASE, 'x-scan-pair': '1' }), from(address)))
  const budget = await oneAddressBudget(send, ONE_IPV4, 64)
  // Past the per-minute start budget and the codes' lifetime, so neither the pool nor the last minute is full.
  t.clock.ms += DEVICE_CODE_TTL_MS
  await assertOneBudgetPerSlash64('browser sign-ins', send, budget)
})

test('QR joins (POST /authenticate/pair/join): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/join`,
    json({ invite: 'x'.repeat(43), client: 'phone' }), from(address)))
  await assertOneBudgetPerSlash64('QR joins', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('QR polls (POST /authenticate/pair/token): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/token`,
    json({ deviceCode: 'x'.repeat(43) }), from(address)))
  await assertOneBudgetPerSlash64('QR polls', send, await oneAddressBudget(send, ONE_IPV4, 960))
})

test('QR polls naming a live code are never refused for the budget a stranger in the same /64 spent', async () => {
  const t = makeApp()
  const start = await t.app.request(`${BASE}/authenticate/pair/start`,
    json({}, { cookie: await sessionCookie(), origin: BASE, 'x-scan-pair': '1' }), from(ONE_IPV4))
  assertEquals(start.status, 200, 'the owner\'s QR')
  const { invite } = await start.json() as { invite: string }
  const join = await t.app.request(`${BASE}/authenticate/pair/join`, json({ invite, client: 'phone' }), from(ONE_SLASH_64[0]!))
  assertEquals(join.status, 200, 'the phone joins')
  const { deviceCode } = await join.json() as { deviceCode: string }
  const junk: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/token`,
    json({ deviceCode: 'x'.repeat(43) }), from(address)))
  await oneAddressBudget(junk, ONE_SLASH_64[1]!, 960)
  assertEquals(await statusOf(junk, ONE_SLASH_64[3]!), 429, 'junk from the /64 is refused once it spent the budget')
  const live = await t.app.request(`${BASE}/authenticate/pair/token`, json({ deviceCode }), from(ONE_SLASH_64[2]!))
  assertEquals(live.status, 202, 'the phone\'s own poll waits for approval, not 429')
})

test('QR browser starts whose grant fails give their place in the pool back', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/pair/browser`,
    json({ mode: 'server' }, { origin: BASE, 'x-scan-pair': '1' }), from(address)))
  // Twenty starts a minute from one address for four minutes, inside the invites' five: past the first twenty, the
  // device code budget turns each grant away. Kept, those starts would hold all 64 places.
  for (let minute = 0; minute < 4; minute++) {
    for (let i = 0; i < 20; i++) await statusOf(send, ONE_IPV4)
    t.clock.ms += 60_001
  }
  const start = await t.app.request(`${BASE}/authenticate/pair/start`,
    json({}, { cookie: await sessionCookie(), origin: BASE, 'x-scan-pair': '1' }), from(NEXT_SLASH_64))
  assertEquals(start.status, 200, 'a signed-in owner still gets a QR')
})

test('the pairing page (/authenticate/portal-pairing): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}${PORTAL_PAIRING_PATH}`, {}, from(address)))
  await assertOneBudgetPerSlash64('pairing page', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('shell exchanges naming no code (POST /authenticate/shell/exchange): four addresses of one /64 share one budget', async () => {
  const t = makeApp()
  const send: Send = (address) => Promise.resolve(t.app.request(`${BASE}/authenticate/shell/exchange`, json({}), from(address)))
  await assertOneBudgetPerSlash64('shell exchange', send, await oneAddressBudget(send, ONE_IPV4, 240))
})

test('POST /client-logs counts the connection\'s address by budgetKey', async () => {
  const main = await fs.readFile(fileURLToPath(new URL('server/main.ts', REPO_ROOT)), 'utf8')
  const start = main.indexOf("app.post('/client-logs'")
  assert(start > 0, 'main.ts registers POST /client-logs')
  const handler = main.slice(start, main.indexOf('\n})\n', start))
  assert(handler.includes('const ip = remoteAddressOf(c.env)'), 'the key is the connection\'s own address, never a header')
  assert(handler.includes('clientLogLimiter.allow(budgetKey(ip), now)'), 'the limiter counts it by budgetKey')
  assertEquals(handler.split('clientLogLimiter.allow(').length, 2, 'the limiter is charged once')
})
