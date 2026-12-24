import assert from 'node:assert/strict'
import test from 'node:test'
import { destinationGuard } from '../../../src/shared/scan-destination.ts'

function context() {
  const active = {
    origin: 'https://one.example.org',
    session: 'temporary-secret',
    subject: 'user-a',
    status: 200,
    enabled: true as boolean | undefined,
    offline: false,
    calls: 0,
  }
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
      return Response.json({ sub: active.subject, email: 'never-store@example.org' }, { status: active.status })
    },
  })
  return { active, guard }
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
