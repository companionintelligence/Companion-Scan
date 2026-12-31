/**
 * The Hub link (server/hub_link.ts): the sign-in, the Hub list, the key exchange and the model check against stand-ins
 * for Portal and a Hub, the kept file, what the server takes from it at start, and the server itself with a link.
 *
 *   node --test tests/unit/server/hub_link.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import {
  clientNameFor,
  DEFAULT_WORLDS_DIR,
  HUB_LINK_FILE,
  type HubContext,
  type HubLink,
  hubLinkAtBoot,
  readHubLink,
  runHubCommand,
  secureOrigin,
  testImageTimeoutMs,
  writeHubLink,
} from '../../../server/hub_link.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { runCommand } from '../../../server/subprocess.ts'
import { companionSession, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import * as fs from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'

const PORTAL = 'https://portal.example'
const HUB_URL = 'https://studio.example.com'
const TAILNET = 'https://studio.tail.example.ts.net'
const STUDIO = {
  deviceId: 'hub-studio',
  resource: 'urn:ci:device:hub-studio',
  name: 'Studio',
  organizationId: 'org-1',
  organizationName: 'Acme',
  url: HUB_URL,
  tailnetName: 'studio.tail.example.ts.net',
}
const VISION = ['completion', 'vision']

interface Call {
  method: string
  url: string
  auth: string | null
  redirect: RequestRedirect | undefined
  body: Record<string, any> | null
}

interface World {
  hubs?: unknown[]
  /** The device id each address's desktop-config names. An address not here does not answer. */
  devices?: Record<string, string>
  /** Models the pool lists, with what /api/show says each can do (null: says nothing). */
  models?: Record<string, string[] | null>
  /** Models that answer a request with an image. Every listed one, unless given. */
  seeing?: string[]
  /** The token polls, in order; the last is repeated. */
  polls?: Array<{ status: number; body: unknown }>
  /** What the exchange answers instead of a key. */
  exchange?: () => Response
  /** An answer for one call, instead of the usual one. */
  instead?: (call: Call) => Response | null
}

/** Stand-ins for Portal and a Hub behind one fetch, keeping every call. */
function standIn(world: World = {}) {
  const calls: Call[] = []
  const devices = world.devices ?? { [HUB_URL]: STUDIO.deviceId, [TAILNET]: STUDIO.deviceId }
  const models = world.models ?? { auto: VISION, 'llama3.2:3b': ['completion'], 'moondream:latest': VISION, 'qwen3-vl:4b': VISION }
  const polls = world.polls ?? [
    { status: 400, body: { error: 'authorization_pending' } },
    { status: 400, body: { error: 'slow_down' } },
    { status: 200, body: { access_token: 'portal-token', token_type: 'Bearer', expires_in: 3600 } },
  ]
  let poll = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const call: Call = {
      method: init?.method ?? 'GET',
      url: url.href,
      auth: new Headers(init?.headers).get('authorization'),
      redirect: init?.redirect,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    }
    calls.push(call)
    const given = world.instead?.(call)
    if (given) return given
    const route = `${call.method} ${url.pathname}`
    if (url.origin === PORTAL) {
      if (route === 'POST /api/auth/device/code') {
        return Response.json({ device_code: 'device-code', user_code: 'ABCDWXYZ', verification_uri: `${PORTAL}/device`,
          verification_uri_complete: `${PORTAL}/device?user_code=ABCDWXYZ`, expires_in: 300, interval: 5 })
      }
      if (route === 'POST /api/auth/device/token') {
        const answer = polls[Math.min(poll++, polls.length - 1)]!
        return Response.json(answer.body, { status: answer.status })
      }
      if (route === 'GET /api/users/me/hubs' && call.auth === 'Bearer portal-token') return Response.json({ hubs: world.hubs ?? [STUDIO] })
      if (/^POST \/api\/users\/me\/hubs\/[^/]+\/token$/.test(route) && call.auth === 'Bearer portal-token') {
        return Response.json({ access_token: 'hub-token', token_type: 'Bearer', expires_in: 600 })
      }
      return new Response('no', { status: 401 })
    }
    if (!(url.origin in devices)) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    if (route === 'GET /api/auth/portal/desktop-config') return Response.json({ portalUrl: PORTAL, deviceId: devices[url.origin] })
    if (route === 'POST /api/pool-access/key') {
      if (world.exchange) return world.exchange()
      if (call.auth !== 'Bearer hub-token') return new Response('no', { status: 401 })
      return Response.json({ apiKey: 'pool-key', keyId: 1, keyPrefix: 'ci_pool', expiresAt: '2030-01-01T00:00:00.000Z',
        poolPath: '/api/inference/pool', hub: { deviceId: STUDIO.deviceId, name: 'Studio' } }, { status: 201 })
    }
    if (call.auth !== 'Bearer pool-key') return new Response('no', { status: 401 })
    if (route === 'DELETE /api/pool-access/key') return new Response(null, { status: 204 })
    if (route === 'GET /api/inference/pool/api/tags') return Response.json({ models: Object.keys(models).map((name) => ({ name })) })
    if (route === 'POST /api/inference/pool/api/show') {
      const capabilities = models[call.body!.model as string]
      return Response.json(capabilities ? { capabilities } : {})
    }
    if (route === 'POST /api/inference/pool/api/generate') {
      const model = call.body!.model as string
      return (world.seeing ?? Object.keys(models)).includes(model)
        ? Response.json({ response: 'OK', done: true })
        : Response.json({ error: 'no image input' }, { status: 500 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetch: fetchImpl, calls }
}

async function run(argv: string[], world: World = {}, extra: Partial<HubContext> & { vars?: Record<string, string> } = {}) {
  const hub = standIn(world)
  const lines: string[] = []
  const waits: number[] = []
  const worldsDir = extra.worldsDir ?? await makeTempDir({ prefix: 'hub-link-' })
  const vars = extra.vars ?? {}
  const code = await runHubCommand(argv, {
    fetch: hub.fetch,
    env: (name) => vars[name],
    log: (line) => lines.push(line),
    ask: extra.ask ?? null,
    sleep: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
    worldsDir,
    clientName: 'Scan on test-box',
  })
  return { code, out: lines.join('\n'), calls: hub.calls, waits, worldsDir }
}

const kept = async (worldsDir: string): Promise<HubLink> => JSON.parse(await fs.readFile(join(worldsDir, HUB_LINK_FILE), 'utf8')) as HubLink
const connect = ['connect', '--portal', PORTAL]
const missing = async (worldsDir: string) => (await readHubLink(worldsDir)).kind === 'missing'

const LINK: HubLink = {
  version: 1,
  portal: PORTAL,
  deviceId: STUDIO.deviceId,
  hubName: 'Studio',
  hubUrl: HUB_URL,
  poolUrl: `${TAILNET}/api/inference/pool`,
  apiKey: 'pool-key',
  keyPrefix: 'ci_pool',
  expiresAt: '2030-01-01T00:00:00.000Z',
  model: 'qwen3-vl:4b',
  linkedAt: '2026-12-01T00:00:00.000Z',
}

test('connect signs in, takes a key for the Hub, checks a vision model and keeps the link without a Portal token', async () => {
  const done = await run(connect)
  assertEquals(done.code, 0, done.out)
  const link = await kept(done.worldsDir)
  assertEquals(link, { ...LINK, linkedAt: link.linkedAt })
  const text = await fs.readFile(join(done.worldsDir, HUB_LINK_FILE), 'utf8')
  assertFalse(text.includes('portal-token') || text.includes('hub-token'))
  if (process.platform !== 'win32') assertEquals((await fs.stat(join(done.worldsDir, HUB_LINK_FILE))).mode & 0o777, 0o600)
  assertEquals(await fs.readdir(done.worldsDir), [HUB_LINK_FILE])

  // The person is shown the code, Portal's pace is kept, and nothing secret is printed.
  assertStringIncludes(done.out, 'ABCD-WXYZ')
  assertStringIncludes(done.out, 'over your tailnet')
  assertStringIncludes(done.out, 'Restart the Scan server to use it: a running one reads the link only when it starts.')
  assertEquals(done.waits, [5000, 5000, 10_000])
  for (const secret of ['portal-token', 'hub-token', 'pool-key', 'device-code']) assertFalse(done.out.includes(secret), secret)

  // No request follows a redirect, and each token goes where it was made for.
  assertEquals(done.calls.filter((call) => call.redirect !== 'manual'), [])
  assertEquals(done.calls.filter((call) => call.auth === 'Bearer portal-token').map((call) => new URL(call.url).origin), [PORTAL, PORTAL])
  assertEquals(done.calls.filter((call) => call.auth === 'Bearer hub-token').map((call) => call.url), [`${HUB_URL}/api/pool-access/key`])
  const urls = done.calls.map((call) => call.url)
  assert(urls.indexOf(`${HUB_URL}/api/auth/portal/desktop-config`) < urls.indexOf(`${PORTAL}/api/users/me/hubs/hub-studio/token`))
  assert(urls.indexOf(`${TAILNET}/api/auth/portal/desktop-config`) < urls.indexOf(`${TAILNET}/api/inference/pool/api/tags`))

  const signIn = done.calls[0]!.body!
  assertEquals([signIn.client_id, signIn.scope, signIn.device_name], ['companion-hub-client', 'openid profile email', 'Scan on test-box'])
  assertEquals(done.calls.find((call) => call.url === `${HUB_URL}/api/pool-access/key`)!.body, { clientName: 'Scan on test-box' })
  // qwen3-vl:4b is preferred over moondream; `auto` and the text model are never tried.
  assertEquals(done.calls.filter((call) => call.url.endsWith('/api/generate')).map((call) => call.body!.model), ['qwen3-vl:4b'])
  const test = done.calls.find((call) => call.url.endsWith('/api/generate'))!.body!
  assertEquals(test.images.length, 1)
})

test('with no answer at the tailnet address the pool is reached at the public one, and the person is told', async () => {
  const done = await run(connect, { devices: { [HUB_URL]: STUDIO.deviceId } })
  assertEquals(done.code, 0, done.out)
  assertEquals((await kept(done.worldsDir)).poolUrl, `${HUB_URL}/api/inference/pool`)
  assertStringIncludes(done.out, 'cross the internet')

  // A machine at the tailnet name that is some other Hub gets neither the token nor the key.
  const other = await run(connect, { devices: { [HUB_URL]: STUDIO.deviceId, [TAILNET]: 'someone-else' } })
  assertEquals((await kept(other.worldsDir)).poolUrl, `${HUB_URL}/api/inference/pool`)
  assertEquals(other.calls.filter((call) => call.url.startsWith(TAILNET) && call.auth !== null), [])
})

test('a public address that does not answer as the Hub is passed over for its tailnet address', async () => {
  for (const devices of [{ [TAILNET]: STUDIO.deviceId }, { [HUB_URL]: 'someone-else', [TAILNET]: STUDIO.deviceId }] as Array<Record<string, string>>) {
    const done = await run(connect, { devices })
    assertEquals(done.code, 0, done.out)
    const link = await kept(done.worldsDir)
    assertEquals([link.hubUrl, link.poolUrl], [TAILNET, `${TAILNET}/api/inference/pool`])
    assertStringIncludes(done.out, `trying ${TAILNET}`)
    assertStringIncludes(done.out, 'over your tailnet')
    assertEquals(done.calls.filter((call) => call.url.startsWith(HUB_URL) && call.auth !== null), [])
  }
})

test('an address that does not answer as the chosen Hub is sent nothing', async () => {
  for (const devices of [{ [HUB_URL]: 'someone-else' }, {}] as Array<Record<string, string>>) {
    const done = await run(connect, { devices })
    assertEquals(done.code, 1)
    assertStringIncludes(done.out, 'does not answer as "Studio"')
    assertEquals(done.calls.filter((call) => call.url.startsWith(HUB_URL) && call.auth !== null), [])
    assertFalse(done.calls.some((call) => call.url.endsWith('/token') && call.url.includes('/users/me/hubs/')), 'no Hub token is asked for')
    assert(await missing(done.worldsDir))
  }
})

test('--url is used for the key and the pool, and only as https', async () => {
  const lan = 'https://studio.lan.example'
  const done = await run([...connect, '--url', 'studio.lan.example'], { devices: { [lan]: STUDIO.deviceId, [TAILNET]: STUDIO.deviceId } })
  assertEquals(done.code, 0, done.out)
  const link = await kept(done.worldsDir)
  assertEquals([link.hubUrl, link.poolUrl], [lan, `${lan}/api/inference/pool`])

  for (const flag of ['--url', '--portal']) {
    const clear = await run(['connect', '--portal', PORTAL, flag, 'http://studio.lan.example'])
    assertEquals(clear.code, 1)
    assertStringIncludes(clear.out, 'must be an https address')
    assertEquals(clear.calls, [])
  }
  assertEquals(secureOrigin('http://127.0.0.1:5002/x'), 'http://127.0.0.1:5002')
  assertEquals(secureOrigin('https://user:pw@hub.example'), null)
  assertEquals(secureOrigin('ftp://hub.example'), null)
})

test('the Portal address is --portal, else CI_PORTAL_URL', async () => {
  const done = await run(['connect'], {}, { vars: { CI_PORTAL_URL: `${PORTAL}/` } })
  assertEquals(done.code, 0, done.out)
  assertEquals((await kept(done.worldsDir)).portal, PORTAL)
  const plain = await run(['connect'], {}, { vars: { CI_PORTAL_URL: 'http://portal.example' } })
  assertStringIncludes(plain.out, 'CI_PORTAL_URL must be an https address')
  const fallback = await run(['connect'], { instead: () => new Response('gone', { status: 404 }) })
  assertEquals(fallback.calls[0]!.url, 'https://hub.ci.computer/api/auth/device/code')
  assertEquals(fallback.code, 1)
})

test('a declined or expired code ends the command', async () => {
  const declined = await run(connect, { polls: [{ status: 400, body: { error: 'access_denied' } }] })
  assertEquals(declined.code, 1)
  assertStringIncludes(declined.out, 'declined')
  const expired = await run(connect, { polls: [{ status: 400, body: { error: 'authorization_pending' } }] })
  assertEquals(expired.code, 1)
  assertStringIncludes(expired.out, 'expired')
  assertEquals(expired.waits.length, 60, 'every 5 s for the 300 s the code lasts')
})

test('a redirect on a request with a token ends the command', async () => {
  const done = await run(connect, {
    instead: (call) => call.url === `${HUB_URL}/api/pool-access/key` ? new Response(null, { status: 307, headers: { location: 'https://elsewhere.example' } }) : null,
  })
  assertEquals(done.code, 1)
  assertStringIncludes(done.out, 'redirect (HTTP 307)')
  assertFalse(done.calls.some((call) => call.url.startsWith('https://elsewhere.example')))
})

test('every answer of the exchange that is not a key ends the command in words, with no key kept or left behind', async () => {
  const elsewhere = { location: 'https://elsewhere.example' }
  for (const [exchange, words] of [
    [() => Response.json({ error: { code: 'invalid_token', message: 'no' } }, { status: 401 }), 'did not accept the Portal sign-in'],
    [() => new Response('Unauthorized', { status: 401 }), 'HTTP 401'],
    [() => Response.json({ error: { code: 'email_not_verified', message: 'no' } }, { status: 403 }), 'Verify your email'],
    [() => Response.json({ error: { code: 'rate_limited', message: 'no' } }, { status: 429 }), 'Too many tries'],
    [() => new Response('Too Many Requests', { status: 429 }), 'Too many tries'],
    [() => new Response('<html>boom</html>', { status: 500 }), 'HTTP 500'],
    [() => Response.json({ hello: 'there' }, { status: 201 }), 'HTTP 201'],
    [() => new Response(null, { status: 301, headers: elsewhere }), 'redirect (HTTP 301)'],
    [() => new Response(null, { status: 302, headers: elsewhere }), 'redirect (HTTP 302)'],
  ] as Array<[() => Response, string]>) {
    const done = await run(connect, { exchange })
    assertEquals(done.code, 1, words)
    assertStringIncludes(done.out, words)
    assert(await missing(done.worldsDir), words)
    assertEquals(done.calls.filter((call) => call.method === 'DELETE'), [], 'no key was made, so none is given back')
    assertFalse(done.calls.some((call) => call.url.startsWith('https://elsewhere.example')), words)
    for (const secret of ['portal-token', 'hub-token', 'pool-key']) assertFalse(done.out.includes(secret), secret)
  }
})

test('no answer at all, or an answer that stops half way, is told as no answer and not as a refusal', async () => {
  const quiet = () => { throw new DOMException('timed out', 'TimeoutError') }
  const half = () => Object.assign(new Response('{"apiKey":"x', { status: 201 }), { json: () => Promise.reject(new DOMException('timed out', 'TimeoutError')) })
  for (const instead of [
    (call: Call) => call.url === `${HUB_URL}/api/pool-access/key` ? quiet() : null,
    (call: Call) => call.url === `${HUB_URL}/api/pool-access/key` ? half() : null,
  ]) {
    const done = await run(connect, { instead })
    assertEquals(done.code, 1)
    assertStringIncludes(done.out, `Could not reach ${HUB_URL} (no answer within 15 s)`)
    assertFalse(done.out.includes('gave no key'), done.out)
    assert(await missing(done.worldsDir))
  }
})

test('an address that answers as another Hub, or with a redirect, is sent no Authorization header and no token', async () => {
  const toHub = (done: Awaited<ReturnType<typeof run>>) => done.calls.filter((call) => call.url.startsWith(HUB_URL))
  const asked = (done: Awaited<ReturnType<typeof run>>) => done.calls.some((call) => /\/hubs\/[^/]+\/token$/.test(call.url))
  const worlds: Array<[string[], World]> = [
    [connect, { devices: { [HUB_URL]: 'someone-else' } }],
    [[...connect, '--url', HUB_URL], { devices: { [HUB_URL]: 'someone-else', [TAILNET]: STUDIO.deviceId } }],
    [connect, { devices: { [HUB_URL]: STUDIO.deviceId }, instead: (call) => call.url === `${HUB_URL}/api/auth/portal/desktop-config` ? new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/api/auth/portal/desktop-config' } }) : null }],
  ]
  for (const [argv, world] of worlds) {
    const done = await run(argv, world)
    assertEquals(done.code, 1, done.out)
    assertStringIncludes(done.out, 'does not answer as "Studio"')
    assertEquals(toHub(done).map((call) => `${call.method} ${new URL(call.url).pathname}`), ['GET /api/auth/portal/desktop-config'])
    assertEquals(done.calls.filter((call) => !call.url.startsWith(PORTAL) && call.auth !== null), [])
    assertEquals(done.calls.filter((call) => JSON.stringify(call).includes('portal-token') && !call.url.startsWith(PORTAL)), [])
    assertFalse(done.calls.some((call) => call.url.startsWith('https://elsewhere.example')))
    assertFalse(asked(done), 'no Hub token is asked for')
  }
})

test('an address Portal gives that cannot be used is passed over, and a Hub with none says so', async () => {
  const lan = { ...STUDIO, url: 'http://studio.lan.example' }
  const viaTailnet = await run(connect, { hubs: [lan] })
  assertEquals(viaTailnet.code, 0, viaTailnet.out)
  assertEquals((await kept(viaTailnet.worldsDir)).hubUrl, TAILNET)
  assertFalse(viaTailnet.calls.some((call) => call.url.startsWith('http://studio.lan.example')), 'plain http is not even asked')

  const none = await run(connect, { hubs: [{ ...lan, tailnetName: null }] })
  assertEquals(none.code, 1)
  assertStringIncludes(none.out, 'Portal has no address for "Studio". Pass its address with --url.')
  assertEquals(none.calls.filter((call) => !call.url.startsWith(PORTAL)), [])

  // A tailnet name that is not a plain host name is never made into an address.
  for (const tailnetName of [`${STUDIO.tailnetName}/elsewhere`, `user:pw@${STUDIO.tailnetName}`, '']) {
    const odd = await run(connect, { hubs: [{ ...STUDIO, url: null, tailnetName }] })
    assertEquals(odd.code, 1, tailnetName)
    assertStringIncludes(odd.out, 'Portal has no address')
    assertEquals(odd.calls.filter((call) => !call.url.startsWith(PORTAL)), [], tailnetName)
  }
})

test('Portal answering badly ends the command in words, and a sign-in poll that does not get through is tried again', async () => {
  for (const [instead, words] of [
    [(call: Call) => call.url.endsWith('/api/auth/device/code') ? new Response('boom', { status: 500 }) : null, 'did not start a sign-in (HTTP 500)'],
    [(call: Call) => call.url.endsWith('/api/users/me/hubs') ? new Response('no', { status: 401 }) : null, 'did not list your Hubs (HTTP 401)'],
    [(call: Call) => call.url.endsWith('/api/users/me/hubs') ? new Response('gone', { status: 404 }) : null, '--portal or CI_PORTAL_URL'],
    [(call: Call) => call.url.endsWith('/hub-studio/token') ? new Response('slow', { status: 429 }) : null, 'Portal is rate limiting'],
    [(call: Call) => call.url.endsWith('/hub-studio/token') ? new Response('none', { status: 404 }) : null, 'gave no token for this Hub (HTTP 404)'],
    [(call: Call) => call.url.endsWith('/api/users/me/hubs') ? new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }) : null, 'redirect (HTTP 302)'],
  ] as Array<[(call: Call) => Response | null, string]>) {
    const done = await run(connect, { instead })
    assertEquals(done.code, 1, words)
    assertStringIncludes(done.out, words)
    assert(await missing(done.worldsDir), words)
    assertEquals(done.calls.filter((call) => !call.url.startsWith(PORTAL) && call.auth !== null), [], 'no Hub is sent a token')
  }

  let polls = 0
  const flaky = await run(connect, {
    instead: (call) => {
      if (call.url.endsWith('/api/auth/device/token') && polls++ < 2) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      return null
    },
  })
  assertEquals(flaky.code, 0, flaky.out)
})

test('a name two Hubs share needs the id, and an answer that is no Hub at the prompt chooses none', async () => {
  const twin = { ...STUDIO, deviceId: 'hub-twin', url: 'https://twin.example.com', tailnetName: null }
  const world: World = { hubs: [STUDIO, twin], devices: { [HUB_URL]: STUDIO.deviceId, [twin.url]: twin.deviceId, [TAILNET]: STUDIO.deviceId } }
  const same = await run([...connect, '--hub', 'studio'], world)
  assertEquals(same.code, 1)
  assertStringIncludes(same.out, 'More than one Hub is named "studio": give its id.')
  assertEquals(same.calls.filter((call) => !call.url.startsWith(PORTAL)), [])
  const byId = await run([...connect, '--hub', 'hub-twin'], world)
  assertEquals(byId.code, 0, byId.out)
  assertEquals((await kept(byId.worldsDir)).deviceId, 'hub-twin')

  for (const answer of ['', 'x', '0', '3']) {
    const none = await run(connect, { hubs: [STUDIO, twin] }, { ask: () => Promise.resolve(answer) })
    assertEquals(none.code, 1, answer)
    assertStringIncludes(none.out, 'No Hub was chosen.')
    assertEquals(none.calls.filter((call) => !call.url.startsWith(PORTAL)), [])
  }
})

test('a token that cannot be sent is not printed', async () => {
  // fetch quotes a header it cannot send (standIn builds Headers from each call, as fetch does).
  for (const world of [
    { polls: [{ status: 200, body: { access_token: 'first-half\nsecond-half' } }] },
    { instead: (call: Call) => call.url.endsWith('/hub-studio/token') ? Response.json({ access_token: 'first-half\nsecond-half' }) : null },
  ] as World[]) {
    const done = await run(connect, world)
    assertEquals(done.code, 1)
    assertStringIncludes(done.out, 'Could not reach')
    assertFalse(/first-half|second-half/.test(done.out), done.out)
  }
})

test('what a Hub answers reaches the terminal without its control characters', async () => {
  const done = await run(connect, {
    exchange: () => Response.json({ apiKey: 'pool-key', keyPrefix: 'ci_pool', expiresAt: '2030-01-01\u001b[2J', poolPath: '/api/inference/pool' }, { status: 201 }),
  })
  assertEquals(done.code, 0, done.out)
  const status = await run(['status'], {}, { worldsDir: done.worldsDir })
  assertStringIncludes(status.out, 'expires 2030-01-01[2J')
  assertFalse(`${done.out}${status.out}`.includes('\u001b'))
})

test('a key that cannot be given back after a failed connect is said to be left on the Hub', async () => {
  let gone = false
  const done = await run(connect, {
    instead: (call) => {
      gone ||= call.url.endsWith('/api/tags')
      if (gone) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
      return null
    },
  })
  assertEquals(done.code, 1)
  assertStringIncludes(done.out, 'delete "Scan on test-box" on "Studio"')
  assert(await missing(done.worldsDir))
})

test('an older Hub and each refusal of the exchange are told in words', async () => {
  const older = await run(connect, { exchange: () => new Response('Not Found', { status: 404 }) })
  assertEquals(older.code, 1)
  assertStringIncludes(older.out, 'does not offer organization access yet')
  assertStringIncludes(older.out, 'OLLAMA_API_KEY')
  assert(await missing(older.worldsDir))

  // Hub 0.3.16 and earlier name no device id, so the address cannot be checked: said to be old, and sent nothing.
  const older16 = await run(connect, {
    instead: (call) => call.url.endsWith('/desktop-config') ? Response.json({ portalUrl: PORTAL }) : null,
  })
  assertEquals(older16.code, 1)
  assertStringIncludes(older16.out, 'does not offer organization access yet')
  assertEquals(older16.calls.filter((call) => !call.url.startsWith(PORTAL) && call.auth !== null), [])
  assertFalse(older16.calls.some((call) => call.url.endsWith('/hub-studio/token')), 'no Hub token is asked for')

  for (const [status, code, words] of [
    [403, 'org_access_disabled', 'turned off on this Hub'],
    [403, 'not_org_member', 'not a member'],
    [409, 'hub_not_ready', 'not ready'],
    [503, 'membership_unavailable', 'could not check your membership'],
    [418, 'something_new', 'HTTP 418, something_new'],
  ] as const) {
    const done = await run(connect, { exchange: () => Response.json({ error: { code, message: 'no' } }, { status }) })
    assertEquals(done.code, 1)
    assertStringIncludes(done.out, words)
  }
  // Waiting does not help when Portal turns the Hub itself away: the Hub says to pair it again, and that is passed on.
  const unpaired = await run(connect, {
    exchange: () => Response.json({ error: { code: 'membership_unavailable', message: "Portal is refusing this Hub's device key. Pair the Hub again." } }, { status: 503 }),
  })
  assertStringIncludes(unpaired.out, 'Pair the Hub again.')
  // Through the public address Cloudflare answers a 503 with its own text: still told as the Hub meant it.
  const tunnelled = await run(connect, { exchange: () => new Response('error code: 503', { status: 503 }) })
  assertStringIncludes(tunnelled.out, 'could not check your membership with Portal. Try again shortly.')
  assertStringIncludes(tunnelled.out, 'still paired')
})

test('with more than one Hub the person chooses, by --hub or when asked', async () => {
  const den = { ...STUDIO, deviceId: 'hub-den', name: 'Den', url: 'https://den.example.com', tailnetName: null }
  const world: World = { hubs: [STUDIO, den], devices: { [HUB_URL]: STUDIO.deviceId, [den.url]: den.deviceId, [TAILNET]: STUDIO.deviceId } }
  const unasked = await run(connect, world)
  assertEquals(unasked.code, 1)
  assertStringIncludes(unasked.out, '--hub')
  assertStringIncludes(unasked.out, '2. Den (Acme)  hub-den')

  const asked = await run(connect, world, { ask: () => Promise.resolve('2') })
  assertEquals(asked.code, 0, asked.out)
  assertEquals((await kept(asked.worldsDir)).deviceId, 'hub-den')

  for (const wanted of ['den', 'hub-den']) {
    const named = await run([...connect, '--hub', wanted], world)
    assertEquals(named.code, 0, named.out)
    assertEquals((await kept(named.worldsDir)).hubName, 'Den')
  }
  assertStringIncludes((await run([...connect, '--hub', 'attic'], world)).out, 'No Hub of yours is "attic"')
  assertStringIncludes((await run(connect, { hubs: [] })).out, 'no paired Hub')
})

test('only a model that says it has vision and takes the test image is kept; otherwise the key is given back', async () => {
  const second = await run(connect, { seeing: ['moondream:latest'] })
  assertEquals(second.code, 0, second.out)
  assertEquals((await kept(second.worldsDir)).model, 'moondream:latest')

  for (const [argv, world, words] of [
    [connect, { models: { 'llama3.2:3b': ['completion'], 'old-model': null } }, 'No vision model'],
    [connect, { seeing: [] }, 'No vision model'],
    [[...connect, '--model', 'llama3.2'], { models: { 'llama3.2:latest': ['completion'] } }, 'takes images'],
    [[...connect, '--model', 'qwen9'], {}, 'does not list "qwen9"'],
  ] as Array<[string[], World, string]>) {
    const done = await run(argv, world)
    assertEquals(done.code, 1, done.out)
    assertStringIncludes(done.out, words)
    assert(done.calls.some((call) => call.method === 'DELETE' && call.auth === 'Bearer pool-key'), 'the key is given back')
    assert(await missing(done.worldsDir))
  }

  // A named model that says nothing about itself is left to the test image.
  const named = await run([...connect, '--model', 'old-model'], { models: { 'old-model': null } })
  assertEquals(named.code, 0, named.out)
  assertEquals((await kept(named.worldsDir)).model, 'old-model')
})

test('connecting again gives the earlier key back, and on a Hub there is nothing to connect', async () => {
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  const old = 'https://old.example.com'
  await writeHubLink(worldsDir, { ...LINK, deviceId: 'hub-old', hubName: 'Old', hubUrl: old, poolUrl: `${old}/api/inference/pool`, apiKey: 'old-key' })
  const done = await run(connect, { devices: { [HUB_URL]: STUDIO.deviceId, [TAILNET]: STUDIO.deviceId, [old]: 'hub-old' } }, { worldsDir })
  assertEquals(done.code, 0, done.out)
  assertEquals(done.calls.filter((call) => call.method === 'DELETE').map((call) => [call.url, call.auth]), [[`${old}/api/pool-access/key`, 'Bearer old-key']])
  // A server that is running still holds the earlier key, which is given back: the person is told to restart it.
  assertStringIncludes(done.out, 'Restart the Scan server now: a running one still holds the earlier key.')

  const onHub = await run(connect, {}, { vars: { HUB_DEVICE_ID: 'hub-studio' } })
  assertEquals(onHub.code, 1)
  assertEquals(onHub.calls, [])

  const off = await run(connect, {}, { vars: { SCAN_HUB_LINK: '0' } })
  assertEquals(off.code, 0)
  assertStringIncludes(off.out, 'the server will not use it, because SCAN_HUB_LINK=0')
})

test('status shows the link without its key, and disconnect gives the key back and removes it', async () => {
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  assertStringIncludes((await run(['status'], {}, { worldsDir })).out, 'No Hub link')
  await writeHubLink(worldsDir, LINK)

  const status = await run(['status'], {}, { worldsDir })
  assertEquals(status.code, 0)
  for (const shown of ['Studio', 'hub-studio', `${TAILNET}/api/inference/pool: answers`, 'qwen3-vl:4b', 'ci_pool', '2030-01-01']) {
    assertStringIncludes(status.out, shown)
  }
  assertFalse(status.out.includes('pool-key'))
  const refused = await run(['status'], { instead: () => new Response('no', { status: 401 }) }, { worldsDir })
  assertStringIncludes(refused.out, 'refuses the key (HTTP 401)')

  const gone = await run(['disconnect'], {}, { worldsDir })
  assertEquals(gone.code, 0)
  assertEquals(gone.calls.map((call) => [call.method, call.url, call.auth, call.redirect]),
    [['DELETE', `${HUB_URL}/api/pool-access/key`, 'Bearer pool-key', 'manual']])
  assert(await missing(worldsDir))
  assertStringIncludes((await run(['disconnect'], {}, { worldsDir })).out, 'No Hub link to remove')

  await writeHubLink(worldsDir, LINK)
  const unreached = await run(['disconnect'], { devices: {} }, { worldsDir })
  assertEquals(unreached.code, 0)
  assertStringIncludes(unreached.out, 'stays good until 2030-01-01')
  assert(await missing(worldsDir))

  assertEquals((await run(['reconnect'], {}, { worldsDir })).code, 2)
  assertEquals((await run(['status', '--key', 'x'], {}, { worldsDir })).code, 2)
})

test('a redirect or a failure on a request that carries the key is told, never followed, and the key goes nowhere else', async () => {
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  await writeHubLink(worldsDir, LINK)
  const elsewhere = { location: 'https://elsewhere.example/stolen' }
  const poolTags = (call: Call) => call.url === `${TAILNET}/api/inference/pool/api/tags`
  for (const [respond, words] of [
    [() => new Response(null, { status: 307, headers: elsewhere }), 'answers with a redirect (HTTP 307), which is not followed'],
    [() => new Response('no', { status: 403 }), 'refuses the key (HTTP 403)'],
    [() => new Response('down', { status: 500 }), 'answers HTTP 500'],
    [() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }, 'Could not reach'],
  ] as Array<[() => Response, string]>) {
    const status = await run(['status'], { instead: (call) => poolTags(call) ? respond() : null }, { worldsDir })
    assertEquals(status.code, 0)
    assertStringIncludes(status.out, words)
    assertFalse(status.out.includes('pool-key'))
    assertEquals(status.calls.filter((call) => call.redirect !== 'manual'), [])
    assertFalse(status.calls.some((call) => call.url.startsWith('https://elsewhere.example')))
  }

  // Giving the key back: a redirect is not an answer to follow, and the person is told the key is still good.
  const redirected = await run(['disconnect'], { instead: (call) => call.method === 'DELETE' ? new Response(null, { status: 307, headers: elsewhere }) : null }, { worldsDir })
  assertEquals(redirected.code, 0)
  assertStringIncludes(redirected.out, 'did not confirm that the key is deleted, so it stays good until 2030-01-01')
  assertFalse(redirected.calls.some((call) => call.url.startsWith('https://elsewhere.example')))
  assert(await missing(worldsDir))

  // A key the Hub no longer knows is as good as deleted.
  await writeHubLink(worldsDir, LINK)
  const known = await run(['disconnect'], { instead: (call) => call.method === 'DELETE' ? new Response('no', { status: 401 }) : null }, { worldsDir })
  assertStringIncludes(known.out, 'The key is deleted on "Studio"')
  assert(await missing(worldsDir))
})

test('connect replaces an earlier link with a file only its owner can read, whatever the earlier one allowed', { skip: process.platform === 'win32' }, async () => {
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  const file = join(worldsDir, HUB_LINK_FILE)
  await writeHubLink(worldsDir, { ...LINK, apiKey: 'earlier-key' })
  await fs.chmod(file, 0o666)
  const done = await run(connect, {}, { worldsDir })
  assertEquals(done.code, 0, done.out)
  assertEquals((await fs.stat(file)).mode & 0o777, 0o600)
  assertEquals((await kept(worldsDir)).apiKey, 'pool-key')
  assertEquals(await fs.readdir(worldsDir), [HUB_LINK_FILE])
  // The earlier key is given back, and only to the Hub it was made for.
  assertEquals(done.calls.filter((call) => call.method === 'DELETE').map((call) => [call.url, call.auth]), [[`${HUB_URL}/api/pool-access/key`, 'Bearer earlier-key']])
})

test('at start the link stands over the environment, unless the server is on a Hub or told not to use it', async () => {
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  const vars: Record<string, string> = { OLLAMA_HOST: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'mine', OLLAMA_NUM_CTX: '4096' }
  const env = (name: string) => vars[name]
  const none = await hubLinkAtBoot(worldsDir, env)
  assertEquals([none.link, none.note, none.env('OLLAMA_MODEL')], [null, null, 'mine'])

  await writeHubLink(worldsDir, LINK)
  const linked = await hubLinkAtBoot(worldsDir, env)
  assertEquals(['OLLAMA_HOST', 'OLLAMA_API_KEY', 'OLLAMA_MODEL', 'OLLAMA_NUM_CTX'].map(linked.env),
    [LINK.poolUrl, 'pool-key', 'qwen3-vl:4b', '4096'])
  assertStringIncludes(linked.note!, 'Studio')
  assertFalse(linked.note!.includes('pool-key'))
  assertEquals(linked.warn, false)

  for (const [name, value] of [['HUB_DEVICE_ID', 'hub-x'], ['SCAN_HUB_LINK', '0'], ['INFERENCE_MODE', 'mock']] as const) {
    const unused = await hubLinkAtBoot(worldsDir, (key) => key === name ? value : vars[key])
    assertEquals([unused.link, unused.env('OLLAMA_HOST')], [null, 'http://127.0.0.1:11434'], name)
    assertStringIncludes(unused.note!, 'not used')
  }

  await writeHubLink(worldsDir, { ...LINK, expiresAt: '2020-01-01T00:00:00.000Z' })
  const expired = await hubLinkAtBoot(worldsDir, env)
  assertEquals([expired.warn, expired.env('OLLAMA_API_KEY')], [true, 'pool-key'])
  assertStringIncludes(expired.note!, 'expired')

  // A file that is not a link, or one that would send the key in the clear, is left alone with a warning.
  for (const content of ['not json', JSON.stringify({ ...LINK, poolUrl: 'http://studio.lan/api/inference/pool' }), 'x'.repeat(9000)]) {
    await fs.writeFile(join(worldsDir, HUB_LINK_FILE), content)
    const bad = await hubLinkAtBoot(worldsDir, env)
    assertEquals([bad.link, bad.warn, bad.env('OLLAMA_HOST')], [null, true, 'http://127.0.0.1:11434'])
  }
  if (process.platform !== 'win32') {
    await fs.rm(join(worldsDir, HUB_LINK_FILE))
    await fs.writeFile(join(worldsDir, 'elsewhere'), JSON.stringify(LINK))
    await fs.symlink(join(worldsDir, 'elsewhere'), join(worldsDir, HUB_LINK_FILE))
    assertEquals((await hubLinkAtBoot(worldsDir, env)).link, null)
  }
})

/** What a Hub takes for a key's name: 1 to 64 printable characters. */
const takenAsKeyName = (name: string): boolean => /^[^\p{C}\p{Zl}\p{Zp}]{1,64}$/u.test(name.trim()) && name.isWellFormed()

test('the key is named for the machine, in the 64 printable characters a Hub takes', () => {
  assertEquals(clientNameFor('studio-mac.local'), 'Scan on studio-mac')
  assertEquals(clientNameFor(''), 'Scan on this machine')
  assertEquals(clientNameFor(`a${'b'.repeat(100)}\n`).length, 64)
  assertEquals(clientNameFor(' \u2028 '), 'Scan on this machine')
  assertEquals(clientNameFor('studio\u2028mac\u200b'), 'Scan on studiomac')
})

test('the key is named for the worlds folder too, unless that is the default one, so servers on one machine keep their own key', () => {
  // The default folder keeps the plain name, so a link made before this keeps replacing its own key.
  for (const folder of [undefined, DEFAULT_WORLDS_DIR, 'worlds', './worlds/', resolve('worlds'), 'a/../worlds']) {
    assertEquals(clientNameFor('studio-mac', folder), 'Scan on studio-mac', String(folder))
  }

  const dev = clientNameFor('studio-mac', '/srv/scan-dev/worlds')
  const stable = clientNameFor('studio-mac', '/srv/scan/worlds')
  assert(/^Scan on studio-mac \([0-9a-f]{6}\)$/.test(dev), dev)
  assert(/^Scan on studio-mac \([0-9a-f]{6}\)$/.test(stable), stable)
  assert(dev !== stable && dev !== 'Scan on studio-mac', 'each folder has a name of its own')
  // The same folder, said another way, is the same name; another machine's name is another.
  assertEquals(clientNameFor('studio-mac', '/srv/scan-dev/other/../worlds'), dev)
  assertEquals(clientNameFor('studio-mac', '/srv/scan-dev/worlds/'), dev)
  assertEquals(clientNameFor('studio-mac.local', '/srv/scan-dev/worlds'), dev)
  assert(clientNameFor('den-mac', '/srv/scan-dev/worlds') !== dev)
  // The folder's path is not in the name: only a label made from it.
  assertFalse(dev.includes('srv') || dev.includes('scan-dev'))
  // The label does not change from one release to the next. (A POSIX path: Windows makes it absolute with a drive.)
  if (process.platform !== 'win32') assertEquals(dev, 'Scan on studio-mac (fca4cc)')
})

test('the key name stays within 64 characters and printable, whatever the machine and the folder are called', () => {
  const folders = [
    '/srv/scan/worlds',
    `/${'a-very-long-folder-name/'.repeat(400)}worlds`,
    '/données/Müller/世界/ワールド',
    '/home/Zoë/\u{1F600}\u{1F600}\u{1F600}/worlds',
    '/tmp/with\nnewline\u2028/worlds',
  ]
  const hosts = [
    'studio-mac',
    'a'.repeat(100),
    '東京のスタジオ'.repeat(20),
    `${'a'.repeat(50)}${'\u{1F600}'.repeat(30)}`,
    `${'a'.repeat(44)}\u{1F600}${'b'.repeat(30)}`,
    'tab\there\u0007',
    '',
  ]
  for (const host of hosts) {
    for (const folder of [undefined, ...folders]) {
      const name = clientNameFor(host, folder)
      assert(takenAsKeyName(name), `${JSON.stringify(host)} ${JSON.stringify(folder)}: ${JSON.stringify(name)}`)
      assert(name.startsWith('Scan on '), name)
      // A folder that is not the default shows its label, even when the machine's name has to give way for it.
      if (folder !== undefined) assert(/ \([0-9a-f]{6}\)$/.test(name), name)
    }
  }
  // Names cut for length keep the same label, so the same folder is the same name.
  const long = 'x'.repeat(100)
  assertEquals(clientNameFor(long, folders[1]).slice(-9), clientNameFor('short', folders[1]).slice(-9))
  assertEquals(Array.from(clientNameFor(long, folders[1])).length, 64)
  assertEquals(Array.from(clientNameFor(long)).length, 64)
})

test('a folder named in another form of the same text is the same folder (composed and decomposed accents)', () => {
  const composed = clientNameFor('studio-mac', '/srv/Caf\u00e9/worlds')
  const decomposed = clientNameFor('studio-mac', '/srv/Cafe\u0301/worlds')
  assertEquals(composed, decomposed)
  assert(composed !== clientNameFor('studio-mac', '/srv/Cafe/worlds'))
})

test('the command names the key for the worlds folder it runs with', { skip: process.platform === 'win32' }, async () => {
  // The name Portal is told as the device's, which is also the key's: the real command, one request to a Portal stand-in.
  const names: string[] = []
  const portal = await serveFetch(async (req) => {
    names.push(String((await req.json() as { device_name?: unknown }).device_name))
    return new Response('no', { status: 500 })
  })
  const home = await makeTempDir({ prefix: 'hub-link-name-' })
  const script = fileURLToPath(new URL('server/hub_link.ts', REPO_ROOT))
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'WORLDS_DIR'))
  const connectIn = (env: Record<string, string>) =>
    runCommand(process.execPath, { args: [script, 'connect', '--portal', portal.url], cwd: home, clearEnv: true, env: { ...clean, ...env } })
  try {
    assertEquals((await connectIn({})).code, 1)
    assertEquals((await connectIn({ WORLDS_DIR: './worlds' })).code, 1)
    assertEquals((await connectIn({ WORLDS_DIR: join(home, 'second') })).code, 1)
    const [plain, plainAgain, second] = names
    assertEquals(plainAgain, plain)
    assertEquals(plain, clientNameFor(hostname()))
    assertEquals(second, clientNameFor(hostname(), join(home, 'second')))
    assert(second !== plain)
    assertEquals(names.length, 3)
  } finally {
    await portal.close()
  }
})

// ── A certificate that is not accepted ──────────────────────────────────────

/** What Node's fetch throws when the TLS handshake ends over the certificate: the code is on the error's cause. */
const rejectedCertificate = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('certificate problem'), { code }) })

const CERTIFICATES: Array<[code: string, said: string]> = [
  ['CERT_HAS_EXPIRED', 'it has expired'],
  ['CERT_NOT_YET_VALID', 'it is not valid yet'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'it was made for a different name'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'it was issued by an authority this machine does not trust'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'it was issued by an authority this machine does not trust'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'it was issued by an authority this machine does not trust'],
  ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'it was issued by an authority this machine does not trust'],
  ['CERT_REVOKED', 'it was revoked'],
]

/** Nothing about getting past a certificate: no setting to turn checking off, no way to skip it. */
const offersNoWayPast = (out: string): boolean => !/unauthorized|insecure|disable|ignore|skip|bypass|override|\bcurl\b| -k\b/i.test(out)

/** The Hub's addresses named, from `rejecting`, answer with a rejected certificate; any other is as the stand-in has it. */
const rejecting = (code: string, ...origins: string[]): World['instead'] => (call) => {
  if (origins.some((origin) => call.url.startsWith(`${origin}/`))) throw rejectedCertificate(code)
  return null
}

test('an address whose certificate is rejected is told as a certificate problem, with what is wrong with it, and is sent nothing', async () => {
  await Promise.all(CERTIFICATES.map(async ([code, said]) => {
    // Both addresses of the Hub: the last message says what the certificate is, and no token or key was sent.
    const done = await run(connect, { instead: rejecting(code, HUB_URL, TAILNET) })
    assertEquals(done.code, 1, code)
    assertStringIncludes(done.out, `${HUB_URL} has a certificate problem (${said}): trying ${TAILNET}.`)
    assertStringIncludes(done.out, `The certificate of ${TAILNET} was rejected: ${said}. Nothing was sent to it.`)
    assertFalse(done.out.includes('does not answer as'), code)
    assert(offersNoWayPast(done.out), done.out)
    assertEquals(done.calls.filter((call) => call.auth !== null && !call.url.startsWith(PORTAL)), [], code)
    assertFalse(done.calls.some((call) => call.url.endsWith('/token') && call.url.includes('/users/me/hubs/')), 'no Hub token is asked for')
    for (const secret of ['portal-token', 'hub-token', 'pool-key']) assertFalse(done.out.includes(secret), secret)
    assert(await missing(done.worldsDir))
  }))
})

test('a certificate that is rejected at one address passes over to the other, as an address that does not answer does', async () => {
  const done = await run(connect, { instead: rejecting('CERT_HAS_EXPIRED', HUB_URL) })
  assertEquals(done.code, 0, done.out)
  assertStringIncludes(done.out, `${HUB_URL} has a certificate problem (it has expired): trying ${TAILNET}.`)
  const link = await kept(done.worldsDir)
  assertEquals([link.hubUrl, link.poolUrl], [TAILNET, `${TAILNET}/api/inference/pool`])
  assertEquals(done.calls.filter((call) => call.url.startsWith(HUB_URL) && call.auth !== null), [])

  // And when the tailnet address is the one that is rejected, after the public one made the key: the captures go to the
  // public address, and the person is told why.
  const other = await run(connect, { instead: rejecting('ERR_TLS_CERT_ALTNAME_INVALID', TAILNET) })
  assertEquals(other.code, 0, other.out)
  assertStringIncludes(other.out, `cross the internet to ${HUB_URL}: the Hub's tailnet address has a certificate problem (it was made for a different name).`)
  assertEquals((await kept(other.worldsDir)).poolUrl, `${HUB_URL}/api/inference/pool`)
  assertEquals(other.calls.filter((call) => call.url.startsWith(TAILNET) && call.auth !== null), [])
})

test('--url with a certificate that is rejected ends the command in words, with nothing sent', async () => {
  const done = await run([...connect, '--url', 'studio.lan.example'], { instead: rejecting('CERT_HAS_EXPIRED', 'https://studio.lan.example') })
  assertEquals(done.code, 1)
  assertStringIncludes(done.out, 'The certificate of https://studio.lan.example was rejected: it has expired. Nothing was sent to it.')
  assertStringIncludes(done.out, '--url')
  assert(offersNoWayPast(done.out), done.out)
  assertEquals(done.calls.filter((call) => call.url.startsWith('https://studio.lan.example') && call.auth !== null), [])
  assert(await missing(done.worldsDir))
})

test('a certificate code that is not about certificates is still told as no answer, and an unknown certificate code is told as rejected', async () => {
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT']) {
    const done = await run(connect, { instead: rejecting(code, HUB_URL, TAILNET) })
    assertEquals(done.code, 1, code)
    assertStringIncludes(done.out, `${TAILNET} does not answer as "Studio"`)
    assertFalse(done.out.includes('certificate'), code)
  }
  const unknown = await run(connect, { instead: rejecting('ERR_SSL_SOMETHING_NEW', HUB_URL, TAILNET) })
  assertEquals(unknown.code, 1)
  assertStringIncludes(unknown.out, `The certificate of ${TAILNET} was rejected. Nothing was sent to it.`)
})

test('Portal, the pool and status with a certificate that is rejected: told as that, never retried, never followed by a key', async () => {
  // Portal's, at the sign-in poll: not tried again until the code expires.
  const poll = await run(connect, {
    instead: (call) => {
      if (call.url === `${PORTAL}/api/auth/device/token`) throw rejectedCertificate('CERT_HAS_EXPIRED')
      return null
    },
  })
  assertEquals(poll.code, 1)
  assertStringIncludes(poll.out, `The certificate of ${PORTAL} was rejected: it has expired. Nothing was sent to it.`)
  assertEquals(poll.calls.filter((call) => call.url === `${PORTAL}/api/auth/device/token`).length, 1)
  assertEquals(poll.waits.length, 1)

  // The pool's, after the key is made: the key is given back.
  const pool = await run(connect, { instead: (call) => { if (call.url.includes('/api/inference/pool/')) throw rejectedCertificate('SELF_SIGNED_CERT_IN_CHAIN'); return null } })
  assertEquals(pool.code, 1)
  assertStringIncludes(pool.out, 'was rejected: it was issued by an authority this machine does not trust.')
  assert(pool.calls.some((call) => call.method === 'DELETE' && call.auth === 'Bearer pool-key'), 'the key is given back')
  assert(await missing(pool.worldsDir))

  // status says it on the pool's line.
  const worldsDir = await makeTempDir({ prefix: 'hub-link-' })
  await writeHubLink(worldsDir, LINK)
  const status = await run(['status'], { instead: (call) => { if (call.url.includes('/api/inference/pool/')) throw rejectedCertificate('CERT_HAS_EXPIRED'); return null } }, { worldsDir })
  assertEquals(status.code, 0)
  assertStringIncludes(status.out, `Pool    ${TAILNET}/api/inference/pool: The certificate of ${TAILNET} was rejected: it has expired.`)
})

// ── Qwen4 ───────────────────────────────────────────────────────────────────

const QWEN4 = 'qwen4:35b-a3b-q4_K_M'
const QWEN4_CAPABILITIES = ['completion', 'vision', 'tools', 'thinking']
/** The model each test image of a run asked, in order. */
const tried = (calls: Call[]): unknown[] => calls.filter((call) => call.url.endsWith('/api/generate')).map((call) => call.body!.model)

test('a Qwen4 build is chosen when the pool does not list the default model, and not otherwise', async () => {
  const other = { 'llama3.2:3b': ['completion'], 'moondream:latest': VISION, 'qwen3.5:4b': VISION, 'gemma4:e4b': VISION }

  // No default there: Qwen4 first, though it is listed last, and asked in the way every model is (think: false).
  const without = await run(connect, { models: { ...other, [QWEN4]: QWEN4_CAPABILITIES } })
  assertEquals(without.code, 0, without.out)
  assertEquals((await kept(without.worldsDir)).model, QWEN4)
  assertEquals(tried(without.calls), [QWEN4])
  const asked = without.calls.find((call) => call.url.endsWith('/api/generate'))!.body!
  assertEquals([asked.think, asked.stream, asked.images.length], [false, false, 1])

  // Its other builds and a bare name count too.
  for (const name of ['qwen4:latest', 'qwen4:35b-a3b-nvfp4', 'library/qwen4:35b-a3b']) {
    const done = await run(connect, { models: { ...other, [name]: QWEN4_CAPABILITIES } })
    assertEquals((await kept(done.worldsDir)).model, name)
  }

  // The default model there: the choice is the default's, as it was, with Qwen4 never asked.
  const withDefault = await run(connect, { models: { ...other, [QWEN4]: QWEN4_CAPABILITIES, 'qwen3-vl:4b': VISION } })
  assertEquals((await kept(withDefault.worldsDir)).model, 'qwen3-vl:4b')
  assertEquals(tried(withDefault.calls), ['qwen3-vl:4b'])

  // The default there but not taking the image: the next of the old order, still not Qwen4.
  const refusing = await run(connect, { models: { ...other, [QWEN4]: QWEN4_CAPABILITIES, 'qwen3-vl:4b': VISION }, seeing: ['qwen3.5:4b', QWEN4, 'moondream:latest'] })
  assertEquals((await kept(refusing.worldsDir)).model, 'qwen3.5:4b')
  assertEquals(tried(refusing.calls), ['qwen3-vl:4b', 'qwen3.5:4b'])
})

test('a Qwen4 build that does not say it has vision, or does not take the image, is passed over for the next model', async () => {
  const models = { [QWEN4]: ['completion', 'tools', 'thinking'], 'qwen4:35b-a3b-nvfp4': QWEN4_CAPABILITIES, 'moondream:latest': VISION }
  const done = await run(connect, { models, seeing: ['moondream:latest'] })
  assertEquals(done.code, 0, done.out)
  assertEquals(tried(done.calls), ['qwen4:35b-a3b-nvfp4', 'moondream:latest'])
  assertEquals((await kept(done.worldsDir)).model, 'moondream:latest')
})

test('--model takes a Qwen4 build named in full or by its bare name, with or without the default model in the pool', async () => {
  const models = { 'qwen3-vl:4b': VISION, [QWEN4]: QWEN4_CAPABILITIES, 'qwen4:latest': QWEN4_CAPABILITIES }
  const full = await run([...connect, '--model', QWEN4], { models })
  assertEquals(full.code, 0, full.out)
  assertEquals((await kept(full.worldsDir)).model, QWEN4)
  assertEquals(tried(full.calls), [QWEN4])

  const bare = await run([...connect, '--model', 'qwen4'], { models })
  assertEquals((await kept(bare.worldsDir)).model, 'qwen4:latest')

  const missingBuild = await run([...connect, '--model', 'qwen4:35b-a3b-bf16'], { models })
  assertEquals(missingBuild.code, 1)
  assertStringIncludes(missingBuild.out, 'does not list "qwen4:35b-a3b-bf16"')

  const textOnly = await run([...connect, '--model', QWEN4], { models: { [QWEN4]: ['completion', 'thinking'] } })
  assertEquals(textOnly.code, 1)
  assertStringIncludes(textOnly.out, 'is not a model that takes images here')
})

test('a model that is slow to answer the test image is told as slow, not as one that cannot see, and a big one gets longer', async () => {
  assertEquals(testImageTimeoutMs(null), 120_000)
  assertEquals(testImageTimeoutMs(3.3e9), 120_000)
  assertEquals(testImageTimeoutMs(20e9), 300_000)
  assertEquals(testImageTimeoutMs(37e9), 300_000)

  const slow = (call: Call) => {
    if (call.url.endsWith('/api/generate')) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    return null
  }
  const named = await run([...connect, '--model', QWEN4], { models: { [QWEN4]: QWEN4_CAPABILITIES }, instead: slow })
  assertEquals(named.code, 1)
  assertStringIncludes(named.out, `"${QWEN4}" did not answer the test image in time.`)
  assertStringIncludes(named.out, 'run connect again once the Hub has loaded it')
  assertFalse(named.out.includes('is not a model that takes images'))
  assert(named.calls.some((call) => call.method === 'DELETE' && call.auth === 'Bearer pool-key'), 'the key is given back')

  const auto = await run(connect, { models: { [QWEN4]: QWEN4_CAPABILITIES }, instead: slow })
  assertEquals(auto.code, 1)
  assertStringIncludes(auto.out, "No vision model in this Hub's pool answered. A large model that is not loaded yet can take longer")
  assert(await missing(auto.worldsDir))
})

test('the ignore files keep the link out of the repository and the image', async () => {
  for (const file of ['.gitignore', '.dockerignore']) {
    const rules = (await fs.readFile(new URL(file, REPO_ROOT), 'utf8')).split('\n').map((line) => line.trim())
    assert(rules.some((rule) => rule === `**/${HUB_LINK_FILE}*` || rule === `${HUB_LINK_FILE}*`), `${file} has no ${HUB_LINK_FILE}* line`)
  }
})

test('the units\' wait for the model server counts a pool that asks for a key as up', { skip: process.platform === 'win32' }, async () => {
  let status = 401
  const server = await serveFetch(() => new Response('', { status }))
  const wait = async (seconds: string) => {
    const script = fileURLToPath(new URL('scripts/wait-for-url.sh', REPO_ROOT))
    const { code, stdout } = await runCommand('sh', { args: [script, `${server.url}/api/tags`, seconds, 'hard'] })
    return { code, out: new TextDecoder().decode(stdout) }
  }
  try {
    for (status of [200, 401, 403]) {
      const up = await wait('5')
      assertEquals(up.code, 0, String(status))
      assertStringIncludes(up.out, 'is up')
    }
    status = 500
    assertEquals((await wait('1')).code, 1)
  } finally {
    await server.close()
  }
})

// ── The server with a link ──────────────────────────────────────────────────

const ROOM = await fs.readFile(new URL('public/test-fixtures/room.jpg', REPO_ROOT))
const DETECTIONS = JSON.stringify([{ label: 'sofa', bbox: [0.1, 0.3, 0.6, 0.7], confidence: 0.9, description: 'sofa' }])

/**
 * Stops every pool and server below once the tests are done. A test that passed has stopped its own already. One that
 * failed may have left one up, and that would keep this file from ending.
 */
const running: Array<() => Promise<void>> = []
after(() => Promise.all(running.map((stop) => stop())))

/** A pool on this machine that lets in `pool-key` alone. `answer.tags` and `answer.generate` change what it says. */
async function fakePool() {
  const seen: Array<{ path: string; auth: string | null }> = []
  const answer = {
    tags: () => Response.json({ models: [{ name: 'moondream:latest' }] }),
    generate: () => Response.json({ response: DETECTIONS, done_reason: 'stop' }),
  }
  const server = await serveFetch((req) => {
    const { pathname } = new URL(req.url)
    const auth = req.headers.get('authorization')
    seen.push({ path: pathname, auth })
    if (auth !== 'Bearer pool-key') return new Response('no', { status: 401 })
    if (pathname === '/api/inference/pool/api/tags') return answer.tags()
    if (pathname === '/api/inference/pool/api/generate') return answer.generate()
    return new Response('not found', { status: 404 })
  })
  running.push(server.close)
  return { server, seen, answer, link: { ...LINK, hubName: 'Studio Hub', hubUrl: server.url, poolUrl: `${server.url}/api/inference/pool`, model: 'moondream:latest' } }
}

async function linkedServer(link: HubLink, env: Record<string, string> = {}) {
  const server = await startServer(
    { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://127.0.0.1:9', OLLAMA_MODEL: 'not-this-one', ...env },
    ({ worldsDir }) => writeHubLink(worldsDir, link),
  )
  running.push(server.stop)
  return server
}

type Server = Awaited<ReturnType<typeof startServer>>

function infer(server: Server, bearer?: string) {
  const form = new FormData()
  form.append('image', new Blob([ROOM], { type: 'image/jpeg' }), 'capture.jpg')
  return server.request('POST', '/infer', { body: form, ...(bearer ? { bearer } : {}) })
}

async function until(server: Server, state: string) {
  for (let i = 0; i < 100; i++) {
    const health = (await server.get('/health')).json<{ engineLoadState: string; model: string }>()
    if (health.engineLoadState === state) return health
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`the engine never read ${state}\n${server.log()}`)
}

test('the server uses the link, and tells a caller with no session neither the Hub nor what its pool says', async (t) => {
  const pool = await fakePool()
  const server = await linkedServer(pool.link)
  try {
    await t.test('the engine asks the pool with its key and the model the link names', async () => {
      assertEquals((await until(server, 'ready')).model, 'Ollama/moondream:latest')
      const reply = await infer(server)
      assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
      assertEquals(reply.json<Array<{ label: string }>>().map((d) => d.label), ['sofa'])
      assertEquals(pool.seen.filter((call) => call.auth !== 'Bearer pool-key'), [])
      assertStringIncludes(server.log(), 'Companion Hub "Studio Hub"')
      assertFalse(server.log().includes('pool-key'))
    })

    await t.test('/health and /capabilities name no Hub', async () => {
      for (const path of ['/health', '/capabilities?versions=0', '/capabilities', '/capabilities?format=text']) {
        const reply = await server.get(path)
        assertEquals(reply.status, 200, path)
        for (const named of ['Studio Hub', `127.0.0.1:${pool.server.port}`, 'pool-key']) assertFalse(reply.text.includes(named), `${path}: ${named}`)
      }
      assertStringIncludes((await server.get('/capabilities?versions=0')).text, 'a Companion Hub')
    })

    await t.test('a pool failure stays in the log, and a key the pool turns away is not read as a bad image', async () => {
      pool.answer.generate = () => new Response('invalid: upstream-detail', { status: 502 })
      const failed = await infer(server)
      assertEquals([failed.status, failed.json()], [500, { error: 'Internal server error' }])
      pool.answer.generate = () => new Response('{"error":"invalid key: upstream-detail"}', { status: 401 })
      const refused = await infer(server)
      assertEquals(refused.status, 503, refused.text)
      assertEquals(refused.json<{ code: string }>().code, 'model-failed')
      assertFalse(refused.text.includes('upstream-detail'))
      pool.answer.generate = () => new Response('image: unknown format', { status: 500 })
      const undecodable = await infer(server)
      assertEquals([undecodable.status, undecodable.json()], [500, { error: 'Internal server error' }])
      pool.answer.generate = () => new Response('invalid image: upstream-detail', { status: 400 })
      const bad = await infer(server)
      assertEquals([bad.status, bad.json()], [400, { error: 'Image could not be decoded', code: 'bad-image' }])
      assertStringIncludes(server.log(), 'upstream-detail')
      // A redirect is not followed with the key, and is not told as a key the pool turned away.
      pool.answer.generate = () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/stolen' } })
      const redirected = await infer(server)
      assertEquals([redirected.status, redirected.json<{ code: string }>().code], [503, 'model-failed'])
      assertStringIncludes(redirected.text, 'redirect')
      assertFalse(redirected.text.includes('refused'), redirected.text)
      assertStringIncludes(server.log(), 'This server uses a Hub link')
      assertStringIncludes(server.log(), '`npm run hub -- connect`')
      assertFalse(server.log().includes('pool-key'))
    })
  } finally {
    await server.stop()
    await pool.server.close()
  }
})

test('a signed-in caller of /capabilities sees where inference goes', async () => {
  const pool = await fakePool()
  const server = await linkedServer(pool.link, SIGN_IN_ON)
  try {
    assertEquals((await server.get('/capabilities?versions=0')).status, 401)
    const reply = await server.get('/capabilities?versions=0', { bearer: await companionSession() })
    assertStringIncludes(reply.text, `127.0.0.1:${pool.server.port}`)
  } finally {
    await server.stop()
    await pool.server.close()
  }
})

test('a load that failed because the Hub was not there is tried again by a later frame', async () => {
  const pool = await fakePool()
  const up = pool.answer.tags
  pool.answer.tags = () => new Response('starting', { status: 503 })
  const server = await linkedServer(pool.link)
  // An engine that reads its own model files (none are there) has no server to wait for: it is not loaded again.
  const local = await startServer({ INFERENCE_MODE: 'onnx', MODEL_DIR: `${await makeTempDir({ prefix: 'no-model-' })}/` })
  try {
    await until(server, 'failed')
    await until(local, 'failed')
    const early = await infer(server)
    assertEquals([early.status, early.json<{ code: string }>().code], [503, 'model-failed'])
    assertStringIncludes(early.text, "Companion Hub's model pool")
    assertFalse(early.text.includes('install local models'), early.text)
    const asked = pool.seen.length
    await infer(server)
    assertEquals(pool.seen.length, asked, 'not tried again at once')

    pool.answer.tags = up
    await new Promise((done) => setTimeout(done, 10_200))
    const reply = await infer(server)
    assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
    assertEquals((await server.get('/health')).json<{ engineLoadState: string }>().engineLoadState, 'ready')

    const still = await infer(local)
    assertEquals([still.status, still.json<{ code: string }>().code], [503, 'model-failed'])
    assertStringIncludes(still.text, 'install local models')
    assertEquals(local.log().split('Loading local ONNX model sessions').length - 1, 1, local.log())
  } finally {
    await local.stop()
    await server.stop()
    await pool.server.close()
  }
})

test('a pool that turned the key away at start is told as the Hub\'s pool, not as local models that are missing', async () => {
  const pool = await fakePool()
  pool.answer.tags = () => new Response('no', { status: 401 })
  const server = await linkedServer(pool.link)
  // Without a link the usual words stay.
  const plain = await startServer({ INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://127.0.0.1:9', OLLAMA_MODEL: 'any-model' })
  try {
    await until(server, 'failed')
    await until(plain, 'failed')
    const reply = await infer(server)
    assertEquals([reply.status, reply.json<{ code: string }>().code], [503, 'model-failed'])
    assertStringIncludes(reply.text, "Companion Hub's model pool")
    for (const named of ['install local models', 'Studio Hub', 'pool-key', `127.0.0.1:${pool.server.port}`]) assertFalse(reply.text.includes(named), named)
    assertStringIncludes(server.log(), 'refused the request (HTTP 401)')
    assertStringIncludes(server.log(), '`npm run hub -- connect`')
    assertFalse(server.log().includes('pool-key'))

    const without = await infer(plain)
    assertStringIncludes(without.text, 'install local models')
    assertFalse(plain.log().includes('Hub link'))
  } finally {
    await plain.stop()
    await server.stop()
    await pool.server.close()
  }
})

test('on a Hub (HUB_DEVICE_ID) the server keeps to its environment and says it leaves the link alone', async () => {
  const pool = await fakePool()
  const server = await linkedServer(pool.link, { HUB_DEVICE_ID: 'hub-x' })
  try {
    await until(server, 'failed')
    assertEquals(pool.seen, [])
    assertStringIncludes(server.log(), 'is not used: this server runs on a Companion Hub')
    assertFalse(server.log().includes('Studio Hub'))
  } finally {
    await server.stop()
    await pool.server.close()
  }
})

test('with SCAN_HUB_LINK=0 the server keeps to its environment', async () => {
  const pool = await fakePool()
  const server = await linkedServer(pool.link, { SCAN_HUB_LINK: '0' })
  try {
    await until(server, 'failed')
    assertEquals(pool.seen, [])
    assertStringIncludes(server.log(), 'is not used: SCAN_HUB_LINK=0')
  } finally {
    await server.stop()
    await pool.server.close()
  }
})
