import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchPlaceList, resolveInitialPlace, type FrameSyncEnv } from '../../../src/project/frame-sync.ts'
import { listPlaces } from '../../../src/project/place-list.ts'
import { saveServerAddress } from '../../../src/shared/api-base.ts'
import { keepPortalSession, renewPortalSession } from '../../../src/shared/portal-session.ts'
import { keepShellSession } from '../../../src/shared/shell-session-store.ts'
import { PLACE_ACCESS_KEY } from '../../../src/shared/storage-keys.ts'
import { signOut } from '../../../src/shared/sign-out.ts'
import type { Project } from '../../../src/world/types.ts'

const project = (projectId: string, name: string) => ({
  projectId, name, createdAt: 1, updatedAt: 2, floors: [],
  areas: [{ areaId: 'a', name: 'Imported kitchen video', kind: 'room' }],
}) as Project

function fixture(t: import('node:test').TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const first = project('proj-a', 'Private place')
  const second = project('proj-b', 'Work')
  const pending = [{ projectId: 'pending', frame: {} }]
  const records = new Map([[first.projectId, first]])
  const store = {
    getProject: async (id: string) => records.get(id) ?? null,
    listProjects: async () => Array.from(records.values()),
    updateProject: async (p: Project) => { records.set(p.projectId, p) },
    listPendingFrames: async () => pending,
  } as never
  const wire = (fetchFn: typeof fetch, origin = 'https://scan.test') => ({
    fetchFn, url: (path: string) => origin + path, now: Date.now, online: () => true,
  }) satisfies FrameSyncEnv
  const read = (fetchFn: typeof fetch, origin?: string) => listPlaces(store, () => fetchPlaceList(wire(fetchFn, origin)))
  const failed = async (): Promise<Response> => { throw new TypeError('Hub login redirect or offline') }
  const offline = (origin?: string) => read(failed, origin)
  const load = (...places: Project[]) => read(async () => Response.json(places))
  const restore = async () => resolveInitialPlace({
    store, list: await fetchPlaceList(wire(failed)), queryProject: null,
    storedSelection: JSON.stringify({ projectId: first.projectId }), onQueryChoice: () => assert.fail('unexpected query'),
  })
  return { first, second, pending, records, read, offline, load, restore, values }
}

test('explicit sign-out locks both cached Home and the switcher through a redirect without deleting local work', async t => {
  const f = fixture(t)
  await f.load(f.first)
  assert.equal((await f.restore())?.name, 'Private place')
  assert.equal((await f.offline()).places.length, 1)
  await signOut({ fetchFn: async () => Response.json({}) })
  assert.deepEqual((await f.offline()).places, [])
  assert.equal(await f.restore(), null)
  assert.ok(f.records.has(f.first.projectId))
  assert.equal(f.pending.length, 1)
  await f.load(f.second)
  assert.deepEqual((await f.offline()).places.map(p => p.name), ['Work'])
  assert.equal(await f.restore(), null)
  await f.load(f.first)
  assert.equal((await f.restore())?.name, 'Private place')
})

test('a different server, empty list or auth refusal cannot disclose older server rooms offline', async t => {
  const f = fixture(t)
  await f.load(f.first)
  assert.deepEqual((await f.offline('https://other.test')).places, [])
  await f.load()
  assert.deepEqual((await f.offline()).places, [])
  for (const status of [401, 403]) {
    await f.load(f.first)
    assert.deepEqual((await f.read(async () => new Response(null, { status }))).places, [])
    assert.equal(await f.restore(), null)
  }
})

test('a successful list arriving after logout cannot unlock the mirror, even when logout failed', async t => {
  const f = fixture(t)
  await f.load(f.first)
  const response = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const late = f.read(async () => { started.resolve(); return response.promise })
  await started.promise
  await signOut({ fetchFn: async () => { throw new TypeError('offline') } })
  response.resolve(Response.json([f.first]))
  assert.deepEqual((await late).places, [])
  assert.equal(await f.restore(), null)
})

function native(t: import('node:test').TestContext) {
  const f = fixture(t)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Capacitor')
  Object.defineProperty(globalThis, 'Capacitor', {
    configurable: true, value: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Capacitor', previous)
    else Reflect.deleteProperty(globalThis, 'Capacitor')
  })
  assert.ok(saveServerAddress('https://scan.test'))
  return f
}

test('pairing a second account on the same server locks the first mirror and ignores an in-flight list', async t => {
  const f = native(t)
  assert.ok(await keepShellSession('https://scan.test', 'fixture-A'))
  await f.load(f.first)
  assert.equal((await f.restore())?.name, 'Private place')
  assert.doesNotMatch(f.values.get(PLACE_ACCESS_KEY) ?? '', /fixture-A|Private place/)
  const response = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const late = f.read(async () => { started.resolve(); return response.promise })
  await started.promise
  assert.ok(await keepShellSession('https://scan.test', 'fixture-B'))
  assert.equal(await f.restore(), null)
  await f.load(f.second)
  response.resolve(Response.json([f.first]))
  assert.deepEqual((await late).places, [])
  assert.deepEqual((await f.offline()).places.map(p => p.name), ['Work'])
})

test('replacing a Portal sign-in locks its mirror but normal token rotation retains offline access', async t => {
  const f = native(t)
  const portal = {
    portal: 'https://portal.test', scan: 'https://scan.test', device: null,
    accessToken: 'fixture-A', refreshToken: 'refresh-A', expiresAt: Date.now() + 3_600_000,
  }
  assert.ok(await keepPortalSession(portal))
  await f.load(f.first)
  assert.equal((await f.restore())?.name, 'Private place')
  assert.equal(await renewPortalSession({ transport: async () => ({
    status: 200, body: { access_token: 'rotated-A', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-next' },
  }) }), 'renewed')
  assert.equal((await f.restore())?.name, 'Private place')
  assert.ok(await keepPortalSession({ ...portal, accessToken: 'fixture-B', refreshToken: 'refresh-B' }))
  assert.equal(await f.restore(), null)
  assert.deepEqual((await f.offline()).places, [])
})

test('sign-out waits on the same cancellation as the account boundary event before revoking the session', async t => {
  native(t)
  const { stopNativeDeliveries } = await import('../../../src/shared/field-dispatch.ts')
  const gate = Promise.withResolvers<void>()
  let stops = 0
  let revocations = 0
  assert.ok(await keepShellSession('https://scan.test', 'fixture-A'))
  Reflect.get(globalThis, 'Capacitor').Plugins.ScanDelivery = {
    stage: async () => {},
    cancelAll: () => { stops++; return gate.promise },
  }
  const first = stopNativeDeliveries()
  const logout = signOut({ fetchFn: async () => { revocations++; return Response.json({}) } })
  assert.equal(stops, 1)
  assert.equal(revocations, 0)
  gate.resolve()
  assert.equal(await first, true)
  assert.equal((await logout).deliveryUnconfirmed, undefined)
  assert.equal(revocations, 1)
})

test('a failed native cancellation warns the owner but never retains their sign-in', async t => {
  native(t)
  assert.ok(await keepShellSession('https://scan.test', 'fixture-B'))
  Reflect.get(globalThis, 'Capacitor').Plugins.ScanDelivery = {
    stage: async () => {},
    cancelAll: async () => { throw Error('unavailable') },
  }
  const logout = await signOut({ fetchFn: async () => Response.json({}) })
  assert.equal(logout.deliveryUnconfirmed, true)
  assert.equal(logout.forgotten, true)
  assert.equal((await import('../../../src/shared/api-base.ts')).shellSessionToken() ?? null, null)
})

test('Android rotates the dispatch boundary on shell replacement and only on a matching session refusal', async t => {
  native(t)
  const { dropShellSession } = await import('../../../src/shared/shell-session-store.ts')
  let stops = 0
  Reflect.get(globalThis, 'Capacitor').Plugins.ScanDelivery = {
    stage: async () => {},
    cancelAll: async () => { stops++ },
  }
  assert.ok(await keepShellSession('https://scan.test', 'fixture-A'))
  assert.ok(await keepShellSession('https://scan.test', 'fixture-B'))
  assert.equal(stops, 2)
  await dropShellSession('fixture-A')
  assert.equal(stops, 2)
  await dropShellSession('fixture-B')
  assert.equal(stops, 3)
})

test('a sign-out or malformed native marker during preflight prevents a grant request', async t => {
  native(t)
  const { beginDelivery } = await import('../../../src/ui/fp/observation-delivery.ts')
  const gate = Promise.withResolvers<{generation:string}>()
  let stages = 0
  let current = true
  const bridge = {
    stage: async () => { stages++ },
    generation: () => gate.promise,
  }
  Reflect.get(globalThis,'Capacitor').Plugins.ScanDelivery = bridge
  const scope = {
    key: 'private', invalid: new AbortController(),
    owner: {subject:'one',server:'https://scan.test'},
    current: () => current,
  }
  const draft = {
    data: {id:crypto.randomUUID(), title:'Test', capturedAt:1, updatedAt:2, checklist:[]},
    queued:true, delivery:'a'.repeat(64),
  }
  const first = beginDelivery(scope,draft,'{}')
  await assert.rejects(beginDelivery(scope,draft,'{}'),/busy/)
  current = false
  gate.resolve({generation:crypto.randomUUID()})
  await assert.rejects(first,/Changed/)
  current = true
  bridge.generation = async () => ({generation:''})
  await assert.rejects(beginDelivery(scope,draft,'{}'),/Changed/)
  assert.equal(stages,0)
})
