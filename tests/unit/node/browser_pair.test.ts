/** Browser pairing uses the server's HttpOnly cookie and only shows validated approval addresses. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { browserChallenge, browserPairOptions, signInBrowser } from '../../../src/ui/browser-pair.ts'

const origin = 'https://scan.example.invalid'
const portal = 'https://portal.example.invalid'
const deviceCode = 'D'.repeat(43)
const invite = 'I'.repeat(43)
const approval = {
  mode: 'portal', interval: 5, expiresIn: 60, userCode: 'ABCDEFGH',
  verificationUriComplete: portal + '/device?user_code=ABCDEFGH',
}
const quick = { match: '000123', expiresIn: 30 }

test.beforeEach(t => {
  const page = {}
  Object.assign(globalThis, { window: { top: page, self: page }, location: { origin, search: '' } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'location') })
})

test('only a signed-out, top-level browser without a Place token gets the pairing choices', async t => {
  let who = 401
  let status: object = { enabled: true, portal }
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('whoami')
    ? new Response(null, { status: who }) : Response.json(status))
  assert.deepEqual(await browserPairOptions(), { portal })
  for (const bad of ['http://example.invalid', portal + '/', portal + '?code=123', 'https://user@portal.invalid']) {
    status = { enabled: true, portal: bad }
    assert.deepEqual(await browserPairOptions(), {})
  }
  for (who of [200, 403, 404, 500]) assert.equal(await browserPairOptions(), null)
  who = 401
  status = { enabled: false }
  assert.equal(await browserPairOptions(), null)
  status = { enabled: true }
  location.search = '?token=share'
  assert.equal(await browserPairOptions(), null)
  location.search = ''
  Object.assign(window, { top: {} })
  assert.equal(await browserPairOptions(), null)
})

test('verification URLs match the issuer, path and short code before a phone can see them', () => {
  assert.equal(browserChallenge(approval, { portal }, origin)?.approval?.url, approval.verificationUriComplete)
  assert.equal(browserChallenge(approval, {}, origin), null)
  assert.equal(browserChallenge(approval, { portal }, origin, 'server'), null)
  const local = { ...approval, mode: 'server', verificationUriComplete: origin + '/authenticate/device?user_code=ABCDEFGH' }
  assert.equal(browserChallenge(local, {}, origin)?.approval?.url, local.verificationUriComplete)
  for (const changed of [
    { userCode: 'ABCDEFG1' }, { userCode: 'AGHBCDEF' }, { mode: 'other' }, { expiresIn: 0 },
    { interval: 4 }, { interval: Infinity }, { verificationUriComplete: approval.verificationUriComplete + '&redirect=/here' },
    { verificationUriComplete: 'https://other.invalid/device?user_code=ABCDEFGH' },
  ]) assert.equal(browserChallenge({ ...approval, ...changed }, { portal }, origin), null)
  assert.equal(browserChallenge(quick, {}, origin)?.displayCode, '000123')
  assert.equal(browserChallenge({ ...quick, match: '123' }, {}, origin), null)
})

test('a portal request stays same-origin, waits the server interval and slows down after a 429', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const polls: number[] = []
  const statuses = [202, 429, 200]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.referrerPolicy, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(new Headers(init.headers).get('X-Scan-Pair'), '1')
    if (url === '/authenticate/pair/browser') {
      assert.deepEqual(JSON.parse(String(init.body)), { mode: 'portal' })
      return Response.json({ ...approval, deviceCode })
    }
    assert.equal(url, '/authenticate/pair/token')
    assert.deepEqual(JSON.parse(String(init.body)), { deviceCode })
    polls.push(Date.now())
    return Response.json({ ok: true }, { status: statuses.shift() })
  })
  const result = signInBrowser({ mode: 'portal' }, { portal }, new AbortController().signal, view => {
    assert.equal(view.displayCode, approval.userCode)
    assert.ok(!JSON.stringify(view).includes(deviceCode))
  })
  await turn()
  for (const step of [5000, 5000, 10000]) { t.mock.timers.tick(step); await turn() }
  await result
  assert.deepEqual(polls, [6000, 11000, 21000])
})

test('cancelling a camera or typed-code join retires its grant and never polls', async t => {
  const calls: string[] = []
  const stop = new AbortController()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url.endsWith('/join')) {
      assert.deepEqual(JSON.parse(String(init.body)), { invite, client: 'browser', routes: true, deviceName: 'Scan web browser' })
      return Response.json({ ...quick, deviceCode })
    }
    assert.equal(init.keepalive, true)
    return new Response(null, { status: 204 })
  })
  const result = signInBrowser({ invite }, {}, stop.signal, () => {})
  await turn()
  stop.abort()
  await result
  assert.deepEqual(calls, ['/authenticate/pair/join', '/authenticate/pair/cancel'])
})

test('the browser rejects malformed grants, refusals and responses containing only a native token', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  for (const [reply, status, error] of [
    [{ ...quick, deviceCode: 'bad' }, 200, 400], [{ ...quick, deviceCode }, 403, 403],
    [{ ...quick, deviceCode }, 200, 400], [{ ...quick, deviceCode, expiresIn: 1 }, 200, 410],
  ] as const) {
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/join')
      ? Response.json(reply) : Response.json({ token: 'native-only' }, { status }))
    const result = assert.rejects(signInBrowser({ invite }, {}, new AbortController().signal, () => {}), e => e === error)
    await turn()
    t.mock.timers.tick(2000)
    await result
    mock.mock.restore()
  }
})

test('an unreachable server leaves the normal scanner available', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.equal(await browserPairOptions(), null)
})

// A sign-in start is refused (429) by budgets that last up to five minutes: an address's codes and its browser sign-ins
// (server/device_sign_in.ts, server/qr_sign_in.ts). The pages must not say a minute is enough.
test('the sign-in pages ask for a few minutes after a 429, the budgets\' length', async () => {
  const { readFile } = await import('node:fs/promises')
  const { DEVICE_CODE_TTL_MS } = await import('../../../server/device_sign_in.ts')
  assert.equal(DEVICE_CODE_TTL_MS, 5 * 60_000)
  for (const file of ['src/ui/browser-pair-dialog.ts', 'src/pair/main.ts']) {
    const source = await readFile(new URL('../../../' + file, import.meta.url), 'utf8')
    const line = source.split('\n').find((text) => /429\)?[:)]?.*(return|show\()/.test(text) && /Wait/.test(text))
    assert.ok(line, file + ' has a 429 message')
    assert.match(line, /Wait a few minutes/, file)
  }
})
