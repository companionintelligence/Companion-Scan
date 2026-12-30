import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Hono } from 'hono'
import { OBSERVATIONS_PATH as root } from '../../../src/shared/field-observation.ts'
import { registerObservations } from '../../../server/observations/routes.ts'
import { ObservationStore } from '../../../server/observations/store.ts'

const example = {
  id: '776600aa-bbff-4411-8866-123456abcdef',
  capturedAt: 101,
  updatedAt: 120,
  title: 'Private garage',
  note: 'No sharing',
  room: 'Back door',
  project: 'For my eyes only',
  checklist: [
    { id: 'target', text: 'Photograph the hinge', review: 'needed' },
    { id: 'hide', text: 'Personal', review: 'needed' },
  ],
}
const ref = { id: example.id, updatedAt: example.updatedAt }

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-work-'))
  const store = new ObservationStore(dir)
  t.after(async () => {
    store.close()
    await rm(dir, { force: true, recursive: true })
  })
  let now = 1000
  const app = new Hono()
  const blocked = new Set<string>()
  registerObservations(app, {
    store,
    now: () => now,
    allowed: (email) => !blocked.has(email),
    owner: async (c) => {
      const sub = c.req.header('Actor')
      return sub ? { sub, email: sub + '@test.com' } : null
    },
    matches: (c, owner) => c.req.header('X-Scan-Owner') === owner.sub,
  })
  function call(actor: string, suffix: string, body?: unknown, account = actor) {
    return app.request(root + suffix, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Actor: actor, 'X-Scan-Owner': account, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }
  async function ok(actor: string, suffix: string, body?: unknown) {
    const r = await call(actor, suffix, body)
    assert.equal(r.status, 200, suffix)
    assert.match(r.headers.get('Cache-Control')!, /no-store/)
    return r.json() as Promise<any>
  }
  await ok('owner', '', example)
  return {
    dir,
    call,
    ok,
    store,
    blocked,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('one invitation grants one checklist row only. Revoke, replay, stale edits and account changes fail closed', async (t) => {
  const { call, ok, blocked, store } = await setup(t)
  assert.equal((await call('', '/team')).status, 401)
  assert.equal((await call('owner', '/team', undefined, 'other')).status, 403)
  const { code } = await ok('recipient', '/team/code', {})
  assert.equal((await ok('recipient', '/team/valid', { code })).valid, true)
  assert.equal((await ok('stranger', '/team/valid', { code })).valid, false)
  const request = { ...ref, code, taskId: 'target', text: 'Photograph the hinge' }
  assert.equal((await call('stranger', '/team/assign', request)).status, 409)
  assert.equal((await call('owner', '/team/assign', { ...request, updatedAt: 121 })).status, 409)
  assert.equal((await call('owner', '/team/assign', { ...request, text: 'unseen' })).status, 409)
  blocked.add('recipient@test.com')
  assert.equal((await call('owner', '/team/assign', request)).status, 409)
  blocked.clear()
  const { ticket } = await ok('owner', '/team/assign', request)
  assert.equal((await ok('recipient', '/team/valid', { code })).valid, false)
  store.close()
  assert.equal((await call('owner', '/team/assign', request)).status, 409)
  assert.deepEqual(await ok('stranger', '/team'), { sent: [], received: [] })
  assert.equal((await call('recipient', '/' + ref.id)).status, 404)
  const payload = await ok('recipient', '/team')
  assert.deepEqual(payload.received, [
    { ticket, text: 'Photograph the hinge', expires: 1000 + 7 * 86400000, reported: false },
  ])
  assert.equal((await call('stranger', '/team/report', { ticket })).status, 404)
  assert.equal((await call('owner', '/team/report', { ticket })).status, 404)
  blocked.add('owner@test.com')
  assert.deepEqual((await ok('recipient', '/team')).received, [])
  assert.equal((await call('recipient', '/team/report', { ticket })).status, 404)
  blocked.clear()
  await ok('recipient', '/team/report', { ticket })
  assert.equal((await ok('owner', '/team')).sent[0].reported, true)
  assert.deepEqual((await ok('owner', '/' + ref.id)).observation, example)
  assert.equal((await call('recipient', '/team/revoke', { ticket })).status, 404)
  await ok('owner', '/team/revoke', { ticket })
  assert.deepEqual((await ok('recipient', '/team')).received, [])
  assert.equal((await call('recipient', '/team/report', { ticket })).status, 404)
})

test('assignment codes expire, rotate, exclude self and become unusable after an edit or withdrawal', async (t) => {
  const { call, ok, advance } = await setup(t)
  const issue = async () => ({
    ...ref,
    taskId: 'target',
    text: 'Photograph the hinge',
    code: (await ok('recipient', '/team/code', {})).code,
  })
  const stale = await issue()
  const second = await issue()
  assert.equal((await call('owner', '/team/assign', stale)).status, 409)
  advance(600001)
  assert.equal((await call('owner', '/team/assign', second)).status, 409)
  assert.equal(
    (await call('owner', '/team/assign', { ...stale, code: (await ok('owner', '/team/code', {})).code })).status,
    409,
  )
  const grant = await issue()
  await ok('recipient', '/team/cancel', {})
  assert.equal((await call('owner', '/team/assign', grant)).status, 409)
  await ok('owner', '/team/assign', await issue())
  advance(7 * 86400000)
  assert.deepEqual((await ok('recipient', '/team')).received, [])
  await ok('owner', '/team/assign', await issue())
  await ok('owner', '?baseUpdatedAt=120', { ...example, updatedAt: 130 })
  assert.deepEqual((await ok('recipient', '/team')).received, [])
})

test('wall references are private, revision-bound and invalidated by replacement or deletion', async (t) => {
  const { ok, call, store } = await setup(t)
  const pin = { ...ref, source: 'a'.repeat(64), wall: 1, along: 0.7, up: 1.1 }
  assert.equal((await call('other', '/pins', pin)).status, 409)
  assert.equal((await call('owner', '/pins', { ...pin, source: 'invalid' })).status, 400)
  assert.equal((await call('owner', '/pins', { ...pin, wall: -1 })).status, 400)
  assert.equal((await call('owner', '/pins', { ...pin, along: '0.1' })).status, 400)
  assert.equal((await call('owner', '/pins', { ...pin, updatedAt: 100 })).status, 409)
  await ok('owner', '/pins', pin)
  assert.deepEqual((await ok('other', '/pins/list', { source: pin.source })).pins, [])
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [pin])
  store.close()
  await ok('owner', '/pins/remove', pin)
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [])
  await ok('owner', '/pins', pin)
  await ok('owner', '?baseUpdatedAt=120', { ...example, updatedAt: 140 })
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [])
  await ok('owner', '/pins', { ...pin, updatedAt: 140 })
  assert.ok(store.forget({ sub: 'owner', email: 'owner@test.com' }, ref.id, 140))
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [])
})

test('wall edits compare the previous point, limit plans per capture and return one plan only', async (t) => {
  const { call, ok } = await setup(t)
  const pin = { ...ref, source: '0'.repeat(64), wall: 1, along: 0.4, up: 0.7 }
  for (let i = 0; i < 8; i++) await ok('owner', '/pins', { ...pin, source: String(i).repeat(64) })
  assert.equal((await call('owner', '/pins', { ...pin, source: '8'.repeat(64) })).status, 409)
  assert.equal((await call('owner', '/pins/list', {})).status, 400)
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [pin])
  const moved = { ...pin, up: 1 }
  assert.equal((await call('owner', '/pins', moved)).status, 409)
  const move = { previous: pin, pin: moved }
  assert.equal((await call('other', '/pins/move', move)).status, 409)
  await ok('owner', '/pins/move', move)
  assert.equal((await call('owner', '/pins/move', move)).status, 409)
  assert.equal((await call('owner', '/pins/remove', pin)).status, 409)
  assert.deepEqual((await ok('owner', '/pins/list', { source: pin.source })).pins, [moved])
  await ok('owner', '/pins/remove', moved)
  await ok('owner', '/pins', { ...pin, source: '8'.repeat(64) })
})

test('the periodic sweep removes expired codes and task records even when nobody opens the inbox', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { ok, advance, dir } = await setup(t)
  const { code } = await ok('recipient', '/team/code', {})
  await ok('owner', '/team/assign', { ...ref, code, taskId: 'target', text: 'Photograph the hinge' })
  await ok('recipient', '/team/code', {})
  const db = new DatabaseSync(join(dir, '.field-observations', 'observations.sqlite'), { readOnly: true })
  try {
    const counts = () =>
      ['receiveCodes', 'tasks'].map((table) => db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n)
    assert.deepEqual(counts(), [1, 1])
    advance(600001)
    t.mock.timers.tick(60000)
    assert.deepEqual(counts(), [0, 1])
    advance(7 * 86400000)
    t.mock.timers.tick(60000)
    assert.deepEqual(counts(), [0, 0])
  } finally {
    db.close()
  }
})
