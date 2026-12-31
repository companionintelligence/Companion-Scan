import assert from 'node:assert/strict'
import test from 'node:test'
import { destinationGuard } from '../../../src/shared/scan-destination.ts'

/** What a reloaded page or a restarted app finds again. */
function tabStorage() {
  let value: string | null = null
  return { get: () => value, set: (server: string | null) => { value = server } }
}

function server() {
  return {
    origin: 'https://one.example.org',
    session: 'temporary-secret',
    scope: 'local-login-a',
    subject: 'user-a',
    status: 200,
    enabled: true as boolean | undefined,
    offline: false,
    calls: 0,
  }
}

function context(tab = tabStorage(), active = server()) {
  const guard = destinationGuard({
    origin: () => active.origin,
    session: () => {
      const token = active.session
      return { signed: !!token, current: () => token === active.session }
    },
    ready: () => Promise.resolve(),
    read: async (path) => {
      active.calls++
      if (active.offline) throw Error('offline')
      if (path === '/authenticate/status') return Response.json({ enabled: active.enabled })
      if (active.status === 204) {
        assert.equal(path, '/authenticate/whoami?optional=1')
        return new Response(null, { status: 204 })
      }
      return Response.json({ sub: active.subject, email: 'never-store@example.org' }, { status: active.status })
    },
    openServer: tab,
    loginScope: () => active.scope,
  })
  return { active, guard, tab }
}

/** The same tab after a reload: the same server and storage plus a guard that has heard nothing yet. */
function reloaded(before: { tab: ReturnType<typeof tabStorage>; active: ReturnType<typeof server> }) {
  return context(before.tab, before.active)
}

test('scans keep only the original server and subject through a sign-out, switch and reauthentication', async () => {
  const { active, guard } = context()
  const [original, shared] = await Promise.all([guard.prime(), guard.prime()])
  assert.deepEqual(original, { server: active.origin, subject: 'user-a' })
  assert.deepEqual(shared, original)
  assert.equal(active.calls, 1)
  assert.ok(original)
  active.offline = true
  assert.equal(await guard.verify(original), false)
  assert.deepEqual(guard.capture(), original)
  active.offline = false
  active.session = 'refreshed'
  assert.equal(guard.current(original), false)
  assert.equal(await guard.verify(original), true)
  active.origin = 'https://two.example.org'
  assert.equal(guard.capture(), null)
  const calls = active.calls
  assert.equal(await guard.verify(original), false)
  assert.equal(active.calls, calls)
  active.origin = original.server
  active.subject = 'user-b'
  assert.equal(await guard.verify(original), false)
  assert.equal(guard.current(original), false)
  active.status = 401
  assert.equal(await guard.prime(), null)
  assert.equal(guard.capture(), null)
  active.status = 200
  active.subject = 'user-a'
  assert.equal(await guard.verify(original), true)
  guard.forget()
  assert.equal(guard.capture(), null)
})

test('the outbox requires explicit proof of sign-in disabled, and rejects a later account', async () => {
  const { active, guard } = context()
  active.status = 404
  active.session = ''
  for (const enabled of [true, undefined]) {
    active.enabled = enabled
    assert.equal(await guard.prime(), null)
  }
  active.enabled = false
  const destination = await guard.prime()
  assert.deepEqual(destination, { server: active.origin, subject: null })
  assert.ok(destination)
  assert.equal(await guard.verify(destination), true)
  active.status = 200
  assert.equal(await guard.verify(destination), false)
})

test('an invalidated or delayed account read cannot bind a new capture', async () => {
  for (const change of ['logout', 'server', 'token']) {
    const { active, guard } = context()
    const pending = guard.prime()
    await Promise.resolve()
    if (change === 'logout') guard.forget()
    if (change === 'server') active.origin = 'https://two.example.org'
    if (change === 'token') active.session = 'another'
    assert.equal(await pending, null)
    assert.equal(guard.capture(), null)
  }
})

test('a browser account switch between Home and Start cannot bind a walk to the previous person', async () => {
  const { active, guard } = context()
  active.session = ''
  await guard.prime()
  active.subject = 'user-b'
  assert.equal((await guard.start())?.subject, 'user-b')
  active.offline = true
  assert.equal(await guard.start(), null)
})

test('only a previously verified native session can start a bound walk offline', async () => {
  const { active, guard } = context()
  const expected = await guard.prime()
  active.offline = true
  assert.deepEqual(await guard.start(), expected)
  active.session = 'new'
  assert.equal(await guard.start(), null)
})

test('a walk started with no answer keeps a server that said sign-in is off, as long as nothing changed since', async () => {
  const { active, guard } = context()
  active.session = ''
  active.status = 404
  active.enabled = false
  const open = await guard.prime()
  assert.deepEqual(open, { server: active.origin, subject: null })
  assert.ok(open)
  active.offline = true
  assert.deepEqual(await guard.start(), open)
  // Another server since, or a sign-out: the walk has no destination.
  active.origin = 'https://two.example.org'
  assert.equal(await guard.start(), null)
  active.origin = open.server
  assert.deepEqual(await guard.start(), open)
  guard.forget()
  assert.equal(await guard.start(), null)
})

test('an answer since that names no open server replaces it, so a later offline walk has no destination', async () => {
  for (const answer of [401, 500]) {
    const { active, guard } = context()
    active.session = ''
    active.status = 404
    active.enabled = false
    await guard.prime()
    active.status = answer
    assert.equal(await guard.prime(), null)
    active.offline = true
    assert.equal(await guard.start(), null, `after a ${answer}`)
  }
})

test('the open server a walk took offline is checked again before the scan goes', async () => {
  const { active, guard } = context()
  active.session = ''
  active.status = 404
  active.enabled = false
  await guard.prime()
  active.offline = true
  const taken = await guard.start()
  assert.ok(taken)
  assert.equal(await guard.verify(taken), false, 'no answer is not a yes')
  active.offline = false
  assert.equal(await guard.verify(taken), true)
  // The server turned sign-in on: the scan is not sent as the account now signed in.
  active.status = 200
  assert.equal(await guard.verify(taken), false)
})

test('a walk started offline after a reload keeps the server that said sign-in is off', async () => {
  const first = context()
  first.active.session = ''
  first.active.status = 404
  first.active.enabled = false
  const open = await first.guard.prime()
  assert.deepEqual(open, { server: first.active.origin, subject: null })
  first.active.offline = true
  assert.deepEqual(await first.guard.start(), open)
  // Saving the walk reloads the page, still offline: the next walk has the same server.
  const second = reloaded(first)
  const taken = await second.guard.start()
  assert.deepEqual(taken, open)
  assert.ok(taken)
  assert.equal(await second.guard.verify(taken), false, 'no answer is not a yes')
  second.active.offline = false
  assert.equal(await second.guard.verify(taken), true)
  // Only the origin is kept, never the session or an address of the person.
  assert.equal(second.tab.get(), first.active.origin)
})

test('the app closed and opened again while its open server is away still binds a walk to that server', async (t) => {
  // The module's own guard and storage, as the app has them: sessionStorage is empty after a restart, localStorage is not.
  const storage = () => {
    const kept = new Map<string, string>()
    return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } }
  }
  const kept = { fetch: globalThis.fetch, location: globalThis.location, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage }
  const put = (values: object) => {
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  t.after(() => put(kept))
  let away = false
  put({
    location: new URL('https://home.example'), localStorage: storage(), sessionStorage: storage(),
    fetch: async (url: string) => {
      if (away) throw Error('offline')
      return String(url).includes('/status') ? Response.json({ enabled: false }) : new Response(null, { status: 404 })
    },
  })
  const open = (run: number) => import(`../../../src/shared/scan-destination.ts?run=${run}`) as Promise<typeof import('../../../src/shared/scan-destination.ts')>
  const answer = { server: 'https://home.example', subject: null }
  assert.deepEqual(await (await open(1)).primeDestination(), answer)

  away = true
  put({ sessionStorage: storage() })
  const again = await open(2)
  assert.deepEqual(await again.startDestination(), answer)
  assert.deepEqual(again.unansweredDestination(), answer)
  assert.equal(await again.verifyDestination(answer), false, 'sent only once the server has answered')
  away = false
  assert.equal(await again.verifyDestination(answer), true)
})

test('a scan is listed while the server is away only where it has no accounts, and listing never lets it go', async () => {
  const first = context()
  first.active.session = ''
  first.active.status = 404
  first.active.enabled = false
  const open = await first.guard.prime()
  assert.ok(open)
  first.active.offline = true
  const { guard, active } = reloaded(first)
  assert.equal(await guard.prime(), null)
  assert.equal(guard.known(open), true)
  assert.equal(guard.current(open), false)
  assert.equal(await guard.verify(open), false)
  assert.equal(guard.known({ ...open, subject: 'user-a' }), false, 'an account\'s scan waits for its account')
  assert.equal(guard.known({ ...open, server: 'https://two.example.org' }), false)
  active.session = 'signed-in-since'
  assert.equal(guard.known(open), false)

  const account = context()
  const mine = await account.guard.prime()
  assert.ok(mine)
  assert.equal(account.guard.known(mine), true)
  account.active.offline = true
  assert.equal(reloaded(account).guard.known(mine), false)
  assert.equal(reloaded(account).guard.unanswered(), null)
})

test('a proxy that answers for a stopped server counts as no answer', async () => {
  for (const answer of [502, 503, 504, 520, 522, 527, 530]) {
    const first = context()
    first.active.session = ''
    first.active.status = 404
    first.active.enabled = false
    const open = await first.guard.prime()
    assert.ok(open)
    first.active.status = answer
    assert.equal(await first.guard.prime(), null)
    assert.deepEqual(await first.guard.start(), open, `after a ${answer}`)
    // The app closed and opened again, with the proxy still answering.
    const { guard, active } = reloaded(first)
    const taken = await guard.start()
    assert.deepEqual(taken, open, `opened again after a ${answer}`)
    assert.ok(taken)
    assert.equal(guard.known(taken), true)
    assert.equal(await guard.verify(taken), false, 'nothing is sent on a proxy\'s answer')
    active.status = 404
    assert.equal(await guard.verify(taken), true)
    // The server is back with sign-in on: the scan is held.
    active.status = 200
    assert.equal(await guard.verify(taken), false)
  }
})

test('a proxy\'s answer keeps a verified native account, and no other', async () => {
  const { active, guard } = context()
  const mine = await guard.prime()
  assert.ok(mine)
  active.status = 502
  assert.deepEqual(await guard.start(), mine)
  assert.equal(await guard.verify(mine), false)
  active.session = 'new'
  assert.equal(await guard.start(), null)
  // A browser's cookie can change without notice, so its account is never assumed.
  const browser = context()
  browser.active.session = ''
  await browser.guard.prime()
  browser.active.status = 502
  assert.equal(await browser.guard.start(), null)
})

test('a reloaded page does not take a server it was not told was open', async () => {
  // A signed-in account: nothing is kept, so a reload offline has no destination.
  const signed = context()
  signed.active.session = ''
  await signed.guard.prime()
  signed.active.offline = true
  assert.equal(await reloaded(signed).guard.start(), null)
  assert.equal(signed.tab.get(), null)
  // An answer since that names no open server replaces the kept one.
  for (const answer of [401, 500]) {
    const first = context()
    first.active.session = ''
    first.active.status = 404
    first.active.enabled = false
    await first.guard.prime()
    first.active.status = answer
    assert.equal(await first.guard.prime(), null)
    first.active.offline = true
    assert.equal(await reloaded(first).guard.start(), null, `after a ${answer}`)
  }
  // Another server since, or a sign-out (forget): nothing kept is used.
  const moved = context()
  moved.active.session = ''
  moved.active.status = 404
  moved.active.enabled = false
  await moved.guard.prime()
  moved.active.offline = true
  moved.active.origin = 'https://two.example.org'
  assert.equal(await reloaded(moved).guard.start(), null)
  moved.active.origin = 'https://one.example.org'
  moved.guard.forget()
  assert.equal(await reloaded(moved).guard.start(), null)
})

test('Hub-only walk ownership survives reload and token renewal but never crosses an interactive login', async () => {
  const setup = context()
  const { active, guard, tab } = setup
  active.status = 404
  active.enabled = false
  const walk = await guard.prime()
  assert.deepEqual(walk, { server: active.origin, subject: null, hubScope: active.scope })
  assert.ok(walk)
  const guest = { server: active.origin, subject: null }
  assert.equal(guard.current(guest), false)
  active.session = 'rotated'
  assert.equal(await guard.verify(walk), true)
  const next = reloaded(setup).guard
  assert.equal(await next.verify(walk), true)
  active.scope = 'local-login-b'
  assert.equal(next.current(walk), false)
  assert.equal(await next.verify(walk), false)
  assert.equal(await next.verify(guest), false)
  active.scope = ''
  assert.equal(await next.start(), null, 'no signed guest fallback without a local partition')
  tab.set(active.origin)
  active.offline = true
  assert.equal(await reloaded(setup).guard.start(), null)
})

test('an empty identity still requires explicit disabled sign-in and respects the local Hub login', async () => {
  const { active, guard } = context()
  active.status = 204
  for (const enabled of [true, undefined]) {
    active.enabled = enabled
    assert.equal(await guard.prime(), null)
  }
  active.enabled = false
  assert.deepEqual(await guard.prime(), { server: active.origin, subject: null, hubScope: active.scope })
  active.scope = 'changed'
  assert.equal(guard.capture(), null)
})
