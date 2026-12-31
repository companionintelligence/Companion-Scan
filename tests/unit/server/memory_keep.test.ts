/** Scans that go to Companion Memory by themselves, once a person said yes for the Place (server/memory_keep.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { KEEP_VERSION, keepVersion, noteSent, scansDue, type KeepFacts } from '../../../server/memory_keep.ts'
import { parseJobRequest } from '../../../server/world/job_request.ts'
import { redactWorldForCaller } from '../../../server/world/world_access.ts'
import type { ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { serveFetch } from './http_server.ts'
import { builtWorldTokens, companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, type RunningServer } from './server_core_harness.ts'
import { glbOfLength } from './glb_header_bytes.ts'

const scan = (id: string) => ({ scanId: id, filename: `${id}.glb` }) as ScanManifest
const job = (fields: Partial<WorldJob>) => ({ jobId: 'j', type: 'optimize-scan', status: 'queued', ...fields }) as WorldJob
const world = (fields: Partial<WorldProject> = {}) => ({
  scans: [scan('a'), scan('b')], jobs: [], editPatches: [], memoryKeep: { by: null, at: '', sent: {} }, ...fields,
}) as unknown as WorldProject
const facts = (fields: Partial<KeepFacts> = {}): KeepFacts => ({
  elsewhere: [], sidecar: () => null, made: () => [], owner: () => null, going: () => false, lost: () => false, accounts: false, allowed: () => true, ...fields,
})
const ids = (w: WorldProject, f = facts()) => scansDue(w, f).map((due) => due.scan.scanId)

test('a scan is due once nobody else is waiting to work on it, and only where a person said yes', () => {
  assert.deepEqual(ids(world()), ['a', 'b'])
  assert.deepEqual(ids(world({ memoryKeep: undefined })), [])
  assert.deepEqual(ids(world({ jobs: [job({ payload: { filename: 'a.glb' } })] })), ['b'])
  assert.deepEqual(ids(world({ jobs: [job({ scanId: 'b', status: 'processing' })] })), ['a'])
  assert.deepEqual(ids(world({ jobs: [job({ scanId: 'b', status: 'completed' })] })), ['a', 'b'])
  // An upload's own job is filed under another world.
  assert.deepEqual(ids(world(), facts({ elsewhere: [job({ payload: { filename: 'a.glb' } })] })), ['b'])
  // A job nothing will run holds nothing back.
  assert.deepEqual(ids(world({ jobs: [job({ scanId: 'b' })] }), facts({ lost: () => true })), ['a', 'b'])
  assert.deepEqual(ids(world(), facts({ going: (s) => s.scanId === 'a' })), ['b'])
})

test('a scan another account made is never sent, nor any scan once the account that said yes has left', () => {
  const me = { sub: 'me', email: 'me@example.com' }
  const mine = world({ memoryKeep: { by: me, at: '', sent: {} } })
  const owner = (s: ScanManifest) => ({ owner: s.scanId === 'a' ? me : { sub: 'you', email: 'you@example.com' } })
  assert.deepEqual(ids(mine, facts({ accounts: true, owner })), ['a'])
  assert.deepEqual(ids(mine, facts({ accounts: true, owner: () => 'unknown' })), [])
  assert.deepEqual(ids(mine, facts({ accounts: true, owner, allowed: () => false })), [])
})

test('a version is sent once: an edit, a resave or another room makes a new one', () => {
  const w = world()
  const [due] = scansDue(w, facts())
  const pushed = job({ type: 'memory-push', scanId: 'a', status: 'completed', payload: { [KEEP_VERSION]: due!.version } })
  // A push with Memory not connected completes as a skip. Nothing arrived.
  assert.equal(noteSent(w, pushed), false)
  assert.equal(noteSent(w, { ...pushed, status: 'failed' }), false)
  assert.equal(noteSent(w, { ...pushed, artifacts: [{ type: 'memory-event', label: '' }] }), true)
  assert.deepEqual(ids(w), ['b'])
  assert.deepEqual(ids(w, facts({ sidecar: () => ({ replacements: 1 }) })), ['a', 'b'])
  // A floor plan or a splat made after the push goes too.
  assert.deepEqual(ids(w, facts({ made: (s) => (s.scanId === 'a' ? ['.floor-plan.json 10 1'] : []) })), ['a', 'b'])
  assert.notEqual(keepVersion(w, { ...scan('a'), areaId: 'kitchen' } as ScanManifest, null), due!.version)
})

test('the yes stays on the server, and a client cannot mark a push as the server\'s', () => {
  const w = world({ members: [], memoryKeep: { by: { sub: 'me', email: 'me@example.com' }, at: '', sent: {} } } as Partial<WorldProject>)
  assert.doesNotMatch(JSON.stringify(redactWorldForCaller(w, { member: null, session: false } as never)), /memoryKeep|me@example/)
  assert.equal(parseJobRequest({ type: 'memory-push', scanId: 'a', payload: { keepVersion: 'x' } }).ok, false)
})

// ── A running server and a stand-in Memory ───────────────────────────────────

async function memoryServer() {
  const got: string[] = []
  const state = { got, down: false, tries: 0 }
  const server = await serveFetch(async (request) => {
    const path = new URL(request.url).pathname
    if (path === '/files/upload') return Response.json([{ id: 'file' }])
    if (path !== '/v1/events') return Response.json({ ok: true })
    state.tries += 1
    if (state.down) return new Response('down', { status: 503 })
    const { events } = await request.json() as { events: { payload: { scan_id: string } }[] }
    for (const event of events) got.push(event.payload.scan_id)
    return Response.json({ ingested: events.length })
  })
  return { ...state, state, url: server.url, close: () => server.close() }
}

const project = { projectId: 'place', name: 'Home', createdAt: 1, updatedAt: 1, areas: [], floors: [] }
async function files(dirs: { scansDir: string; projectsFile: string }, owners: Record<string, string | null>) {
  await fs.writeFile(dirs.projectsFile, JSON.stringify([project]))
  for (const [name, email] of Object.entries(owners)) {
    await fs.writeFile(`${dirs.scansDir}/${name}.glb`, new Uint8Array(2048))
    await fs.writeFile(`${dirs.scansDir}/${name}.json`, JSON.stringify({ projectId: 'place', ...(email ? { owner: { sub: `sub-${email}`, email } } : {}) }))
  }
}
async function until(what: () => boolean | Promise<boolean>, server: RunningServer): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await what()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(`waited too long\n${server.log()}`)
}
const keep = '/worlds/project-place/memory-keep'
const jobs = '/worlds/project-place/jobs'
const idle = async (server: RunningServer, bearer: string) =>
  (await server.get(jobs, { bearer })).json<WorldJob[]>().every((row) => row.status !== 'queued' && row.status !== 'processing')

test('one yes sends what the Place has, then each later scan by itself, until it is turned off', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, (dirs) => files(dirs, { '1800000000000_a': null, '1800000000001_b': null }))
  t.after(() => server.stop())
  const { editor, viewer } = await builtWorldTokens(server, 'project-place')
  const bearer = editor!
  assert.equal((await server.post(keep, { on: true })).status, 401)
  assert.equal((await server.post(keep, { on: true }, { bearer: viewer! })).status, 403)
  assert.equal((await server.post(keep, { on: 'yes' }, { bearer })).status, 400)
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: false, sent: 0, scans: 2 })
  const work = () => server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  // Nobody said yes yet, so other work sends nothing.
  await work()
  await until(() => idle(server, bearer), server)
  assert.equal(memory.state.tries, 0)

  const yes = await server.post(keep, { on: true }, { bearer })
  assert.deepEqual(yes.json(), { on: true, queued: 2 }, yes.text)
  const sent = async () => (await server.get(keep, { bearer })).json<{ sent: number }>().sent
  await until(async () => await sent() === 2, server)
  assert.equal(memory.got.length, 2)
  // The same versions are not sent again.
  await work()
  await until(() => idle(server, bearer), server)
  assert.equal(memory.got.length, 2)

  const upload = async (name: string) => {
    const form = new FormData()
    form.append('file', new Blob([glbOfLength(2048)]), `${name}.glb`)
    form.append('metadata', JSON.stringify({ projectId: 'place' }))
    const reply = await server.request('POST', '/upload-scan', { body: form, bearer })
    assert.equal(reply.status, 200, reply.text)
  }
  await upload('kitchen')
  await until(() => memory.got.length === 3, server)

  assert.deepEqual((await server.post(keep, { on: false }, { bearer })).json(), { on: false, queued: 0 })
  await upload('bedroom')
  await until(() => idle(server, bearer), server)
  await work()
  await until(() => idle(server, bearer), server)
  assert.equal(memory.got.length, 3)
})

test('a Memory that is down is tried again with the Place\'s next job, not in a loop', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  memory.state.down = true
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, (dirs) => files(dirs, { '1800000000000_a': null }))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await server.post(keep, { on: true }, { bearer })
  await until(async () => memory.state.tries > 0 && await idle(server, bearer), server)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(memory.state.tries, 1)
  memory.state.down = false
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => memory.got.length === 1, server)
})

test('a server that starts again sends what a Memory that was away has not got', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  memory.state.down = true
  const env = { CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }
  const first = await startServer(env, (dirs) => files(dirs, { '1800000000000_a': null }))
  let stored = ''
  try {
    const bearer = (await builtWorldTokens(first, 'project-place')).editor!
    await first.post(keep, { on: true }, { bearer })
    await until(async () => memory.state.tries > 0 && await idle(first, bearer), first)
    stored = await fs.readFile(`${first.worldsDir}/project-place.json`, 'utf8')
  } finally {
    await first.stop()
  }
  memory.state.down = false
  const second = await startServer(env, async (dirs) => {
    await files(dirs, { '1800000000000_a': null })
    await fs.writeFile(`${dirs.worldsDir}/project-place.json`, stored)
  })
  t.after(() => second.stop())
  await until(() => memory.got.length === 1, second)
})

test('with sign-in on, only the scans of the account that said yes go', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const server = await startServer({ ...SIGN_IN_ON, CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' },
    (dirs) => files(dirs, { '1800000000000_mine': TEST_EMAIL, '1800000000001_theirs': 'other@example.com' }))
  t.after(() => server.stop())
  const bearer = await companionSession()
  const yes = await server.post(keep, { on: true }, { bearer })
  assert.deepEqual(yes.json(), { on: true, queued: 1 }, yes.text)
  await until(() => memory.got.length === 1, server)
  assert.match(memory.got[0]!, /mine/)
})

test('with no Memory connected it says how to connect one, and stays off', async (t) => {
  const server = await startServer({}, (dirs) => files(dirs, { '1800000000000_a': null }))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  const reply = await server.post(keep, { on: true }, { bearer })
  assert.equal(reply.status, 503)
  assert.match(reply.text, /Connect it from the Hub/)
  assert.equal((await server.get(keep, { bearer })).json<{ on: boolean }>().on, false)
})
