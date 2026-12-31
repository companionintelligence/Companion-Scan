/** Scans that go to Companion Memory by themselves, once a person said yes for the Place (server/memory_keep.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { KEEP_VERSION, keepVersion, noteSent, scansDue, type KeepFacts, type MemoryKeep } from '../../../server/memory_keep.ts'
import { parseJobRequest } from '../../../server/world/job_request.ts'
import { redactWorldForCaller } from '../../../server/world/world_access.ts'
import { MEMORY_KEEP_TERMS } from '../../../src/shared/memory-keep.ts'
import type { ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { serveFetch } from './http_server.ts'
import { builtWorldTokens, companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, type RunningServer } from './server_core_harness.ts'
import { glbOfLength } from './glb_header_bytes.ts'

const scan = (id: string) => ({ scanId: id, filename: `${id}.glb` }) as ScanManifest
const job = (fields: Partial<WorldJob>) => ({ jobId: 'j', type: 'optimize-scan', status: 'queued', ...fields }) as WorldJob
const said = (fields: Partial<MemoryKeep> = {}): MemoryKeep => ({ by: null, at: '', terms: MEMORY_KEEP_TERMS, to: 'memory-1', sent: {}, ...fields })
const world = (fields: Partial<WorldProject> = {}) => ({
  scans: [scan('a'), scan('b')], jobs: [], editPatches: [], memoryKeep: said(), ...fields,
}) as unknown as WorldProject
const facts = (fields: Partial<KeepFacts> = {}): KeepFacts => ({
  to: 'memory-1', elsewhere: [], sidecar: () => null, made: () => [], room: () => null, owner: () => null, going: () => false, lost: () => false,
  accounts: false, allowed: () => true, ...fields,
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

test('what the app saved in the middle of a walk is not sent: the walk goes once, as the person finished it', () => {
  const sidecar = (s: ScanManifest) => ({ autoSaved: s.scanId === 'a' })
  assert.deepEqual(ids(world(), facts({ sidecar })), ['b'])
})

test('a scan another account made is never sent, nor any scan once the account that said yes has left', () => {
  const me = { sub: 'me', email: 'me@example.com' }
  const mine = world({ memoryKeep: said({ by: me }) })
  const owner = (s: ScanManifest) => ({ owner: s.scanId === 'a' ? me : { sub: 'you', email: 'you@example.com' } })
  assert.deepEqual(ids(mine, facts({ accounts: true, owner })), ['a'])
  assert.deepEqual(ids(mine, facts({ accounts: true, owner: () => 'unknown' })), [])
  assert.deepEqual(ids(mine, facts({ accounts: true, owner, allowed: () => false })), [])
})

test('a yes covers the words it was given to and the Memory it named, and nothing else', () => {
  // The question before it named the photo-real 3D, what things are worth and the small photos in old scans.
  assert.deepEqual(ids(world({ memoryKeep: { by: null, at: '', sent: {} } as MemoryKeep })), [])
  assert.deepEqual(ids(world({ memoryKeep: said({ terms: MEMORY_KEEP_TERMS - 1 }) })), [])
  assert.deepEqual(ids(world(), facts({ to: 'memory-2' })), [])
})

/** A push that ended, as main.ts leaves it: the version it sent is in what it made. */
const pushed = (version: string, metadata: Record<string, unknown> = {}) => job({
  type: 'memory-push', scanId: 'a', status: 'completed', artifacts: [{ type: 'memory-event', label: '', metadata: { [KEEP_VERSION]: version, ...metadata } }],
})

test('a version is sent once: an edit, a resave, another room or its new name makes a new one', () => {
  const w = world()
  const [due] = scansDue(w, facts())
  // A push with Memory not connected completes as a skip. Nothing arrived.
  assert.equal(noteSent(w, { ...pushed(due!.version), artifacts: [{ type: 'memory-push-skip', label: '' }] }), false)
  assert.equal(noteSent(w, { ...pushed(due!.version), status: 'failed' }), false)
  assert.equal(noteSent(w, pushed(due!.version)), true)
  assert.deepEqual(ids(w), ['b'])
  assert.deepEqual(ids(w, facts({ room: () => 'Kitchen' })), ['a', 'b'])
  assert.deepEqual(ids({ ...w, georefVersion: 1 }), ['a', 'b'])
  assert.deepEqual(ids(w, facts({ sidecar: () => ({ replacements: 1 }) })), ['a', 'b'])
  // An address found after the push goes too, and so does a floor plan or a splat made after it.
  assert.deepEqual(ids({ ...w, scans: [{ ...scan('a'), geoPose: { address: '1 Some St' } } as ScanManifest, scan('b')] }), ['a', 'b'])
  assert.deepEqual(ids({ ...w, scans: [{ ...scan('a'), geoPose: { displayAddress: 'Some Town' } } as ScanManifest, scan('b')] }), ['a', 'b'])
  assert.deepEqual(ids(w, facts({ made: (s) => (s.scanId === 'a' ? ['.floor-plan.json 10 1'] : []) })), ['a', 'b'])
  assert.notEqual(keepVersion(w, { ...scan('a'), areaId: 'kitchen' } as ScanManifest, null), due!.version)
})

test('a permanently refused 3D file stays incomplete until a manual resend', () => {
  const w = world()
  const [due] = scansDue(w, facts())
  noteSent(w, pushed(due!.version, { leftOut: ['splat'] }))
  assert.deepEqual([w.memoryKeep!.sent, w.memoryKeep!.incomplete], [{}, { a: due!.version }])
  assert.deepEqual(ids(w), ['b'])
  // Sent again by hand, with its files.
  noteSent(w, pushed(due!.version))
  assert.deepEqual([w.memoryKeep!.sent, w.memoryKeep!.incomplete], [{ a: due!.version }, {}])
})

test('the yes stays on the server, and a client cannot mark a push as the server\'s', () => {
  const w = world({ members: [], memoryKeep: said({ by: { sub: 'me', email: 'me@example.com' } }) } as Partial<WorldProject>)
  assert.doesNotMatch(JSON.stringify(redactWorldForCaller(w, { member: null, session: false } as never)), /memoryKeep|me@example/)
  assert.equal(parseJobRequest({ type: 'memory-push', scanId: 'a', payload: { keepVersion: 'x' } }).ok, false)
})

// ── A running server and a stand-in Memory ───────────────────────────────────

async function memoryServer() {
  const got: string[] = []
  const events: { source_id: string; payload: { scan_id: string; glb_file_id: string | null } }[] = []
  const state = { got, events, down: false, noFiles: false, fileDown: false, uploads: 0, tries: 0 }
  const server = await serveFetch(async (request) => {
    const path = new URL(request.url).pathname
    if (path === '/files/upload') {
      state.uploads++
      if (state.fileDown) return new Response('unavailable', { status: 503 })
      return state.noFiles ? new Response('too big', { status: 413 }) : Response.json([{ id: 'file' }])
    }
    if (path !== '/v1/events') return Response.json({ ok: true })
    state.tries += 1
    if (state.down) return new Response('down', { status: 503 })
    const { events: [event] } = await request.json() as { events: typeof events }
    got.push(event!.payload.scan_id)
    // Memory drops an event whose source_id it has, as BulkIngestController does.
    const known = events.some((one) => one.source_id === event!.source_id)
    if (!known) events.push(event!)
    return Response.json(known ? { ingested: 0, duplicate: 1 } : { ingested: 1 })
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
const RECORD_LONG_WAITS = new URL('./record_long_waits.mjs', import.meta.url).href
const keep = '/worlds/project-place/memory-keep'
const YES = { on: true, terms: MEMORY_KEEP_TERMS }
const jobs = '/worlds/project-place/jobs'
const idle = async (server: RunningServer, bearer: string) =>
  (await server.get(jobs, { bearer })).json<WorldJob[]>().every((row) => row.status !== 'queued' && row.status !== 'processing')
/** How many scans the server counts as sent. It notes a push a moment after the push's job ends. */
const sentCount = async (server: RunningServer, bearer: string) => (await server.get(keep, { bearer })).json<{ sent: number }>().sent

test('one yes sends what the Place has, then each later scan by itself, until it is turned off', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, (dirs) => files(dirs, { '1800000000000_a': null, '1800000000001_b': null }))
  t.after(() => server.stop())
  const { editor, viewer } = await builtWorldTokens(server, 'project-place')
  const bearer = editor!
  assert.equal((await server.post(keep, YES)).status, 401)
  assert.equal((await server.post(keep, YES, { bearer: viewer! })).status, 403)
  assert.equal((await server.post(keep, { on: 'yes' }, { bearer })).status, 400)
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: false, again: null, sent: 0, incomplete: 0, others: 0, scans: 2 })
  const work = () => server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  // Nobody said yes yet, so other work sends nothing.
  await work()
  await until(() => idle(server, bearer), server)
  assert.equal(memory.state.tries, 0)

  const yes = await server.post(keep, YES, { bearer })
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
  await server.post(keep, YES, { bearer })
  await until(async () => memory.state.tries > 0 && await idle(server, bearer), server)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(memory.state.tries, 1)
  memory.state.down = false
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => memory.got.length === 1, server)
})

test('scans that Memory did not take together are tried again together, not each with a wait of its own', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  memory.state.down = true
  const server = await startServer({
    CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture', NODE_OPTIONS: `--import=${RECORD_LONG_WAITS}`,
    // Under ten minutes, so the only waits noted are the ones before the next try.
    WORLD_JOB_DEADLINE_MS: '599000',
  }, (dirs) => files(dirs, { '1800000000000_a': null, '1800000000001_b': null, '1800000000002_c': null }))
  t.after(() => server.stop())
  const waits = async () => (await fs.readFile(`${server.root}/long-waits.txt`, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number)
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await server.post(keep, YES, { bearer })
  await until(async () => memory.state.tries === 3 && (await waits()).length > 0 && await idle(server, bearer), server)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.deepEqual(await waits(), [10])
})

test('a save from the middle of a walk stays here and out of the count, and a person can still send it', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, async (dirs) => {
    await files(dirs, { '1800000000000_part': null, '1800000000001_walk': null })
    await fs.writeFile(`${dirs.scansDir}/1800000000000_part.json`, JSON.stringify({ projectId: 'place', autoSaved: true }))
  })
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  const count = async () => {
    const { sent, scans } = (await server.get(keep, { bearer })).json<{ sent: number; scans: number }>()
    return `${sent} of ${scans}`
  }
  assert.equal(await count(), '0 of 1')
  assert.deepEqual((await server.post(keep, YES, { bearer })).json(), { on: true, queued: 1 })
  await until(async () => memory.got.length === 1 && await idle(server, bearer), server)
  assert.match(memory.got[0]!, /walk/)
  await until(async () => await count() === '1 of 1', server)
  assert.equal((await server.post(jobs, { type: 'memory-push', scanId: 'scan-1800000000000_part' }, { bearer })).status, 202)
  await until(() => memory.got.length === 2, server)
  assert.match(memory.got[1]!, /part/)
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
    await first.post(keep, YES, { bearer })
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

test('with several accounts only the server\'s owner is asked, and only the owner\'s scans go', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const other = 'other@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${other}`, CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' },
    (dirs) => files(dirs, { '1800000000000_mine': TEST_EMAIL, '1800000000001_theirs': other }))
  t.after(() => server.stop())
  // The Memory is the one the person who set the server up connected. Another account would send its home to that person.
  const second = { bearer: await companionSession(other) }
  assert.deepEqual([(await server.get(keep, second)).status, (await server.post(keep, YES, second)).status], [403, 403])
  assert.equal((await server.get(keep, { token: (await builtWorldTokens(server, 'project-place')).editor! })).status, 403)
  const bearer = await companionSession()
  const yes = await server.post(keep, YES, { bearer })
  assert.deepEqual(yes.json(), { on: true, queued: 1 }, yes.text)
  await until(() => memory.got.length === 1, server)
  assert.match(memory.got[0]!, /mine/)
  await until(async () => await sentCount(server, bearer) === 1, server)
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: true, again: null, sent: 1, incomplete: 0, others: 1, scans: 2 })
})

test('a yes to the older words sends nothing after the update, and is asked again', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const env = { CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }
  const owners = { '1800000000000_a': null, '1800000000001_b': null }
  const first = await startServer(env, (dirs) => files(dirs, owners))
  let stored: WorldProject
  try {
    await builtWorldTokens(first, 'project-place')
    stored = JSON.parse(await fs.readFile(`${first.worldsDir}/project-place.json`, 'utf8'))
  } finally {
    await first.stop()
  }
  // As the version before left it: a yes with no terms, and a push it had not begun.
  stored.memoryKeep = { by: null, at: '2026-12-30T10:00:00.000Z', sent: {} } as MemoryKeep
  const at = new Date().toISOString()
  stored.jobs.push({
    jobId: 'queued-before', worldId: stored.worldId, type: 'memory-push', scanId: stored.scans[0]!.scanId, status: 'queued', capabilities: [],
    createdAt: at, updatedAt: at, payload: { [KEEP_VERSION]: '0123456789abcdef' },
  } as unknown as WorldJob)
  const server = await startServer(env, async (dirs) => {
    await files(dirs, owners)
    await fs.writeFile(`${dirs.worldsDir}/project-place.json`, JSON.stringify(stored))
  })
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await until(() => idle(server, bearer), server)
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => idle(server, bearer), server)
  assert.deepEqual(memory.got, [])
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: false, again: stored.memoryKeep.at, sent: 0, incomplete: 0, others: 0, scans: 2 })
  // An app that still shows the older words can't say yes for the person.
  assert.equal((await server.post(keep, { on: true }, { bearer })).status, 409)
  assert.deepEqual((await server.post(keep, YES, { bearer })).json(), { on: true, queued: 2 })
  await until(() => memory.got.length === 2, server)
})

test('a temporary model failure stays incomplete, schedules one retry, and recovers after the next job', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  memory.state.fileDown = true
  const server = await startServer({
    CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture', NODE_OPTIONS: `--import=${RECORD_LONG_WAITS}`, WORLD_JOB_DEADLINE_MS: '599000',
  }, (dirs) => files(dirs, { '1800000000000_a': null }))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await server.post(keep, YES, { bearer })
  const waits = () => fs.readFile(`${server.root}/long-waits.txt`, 'utf8').catch(() => '')
  await until(async () => !!await waits() && await idle(server, bearer), server)
  assert.equal(await waits(), '10\n')
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: true, again: null, sent: 0, incomplete: 1, retrying: 1, others: 0, scans: 1 })
  assert.equal(memory.state.uploads, 1)
  memory.state.fileDown = false
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(async () => await sentCount(server, bearer) === 1 && await idle(server, bearer), server)
  assert.deepEqual((await server.get(keep, { bearer })).json(), { on: true, again: null, sent: 1, incomplete: 0, others: 0, scans: 1 })
  assert.equal(memory.state.uploads, 2)
  assert.deepEqual(memory.state.events.map(event => event.payload.glb_file_id), [null, 'file'])
})

test('turning sharing off during a model retry stops the event and all subsequent requests', async (t) => {
  const paths: string[] = []
  let uploads = 0
  let resume!: () => void
  const hold = new Promise<void>(resolve => { resume = resolve })
  const memory = await serveFetch(async request => {
    const path = new URL(request.url).pathname
    paths.push(path)
    if (path === '/files/upload') {
      await request.arrayBuffer()
      if (++uploads === 1) return new Response(null, { status: 503 })
      await hold
      return Response.json([{ id: 'accepted' }])
    }
    return Response.json({ ingested: 1 })
  })
  t.after(() => memory.close())
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, dirs => files(dirs, { '1800000000000_a': null }))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await server.post(keep, YES, { bearer })
  await until(async () => (await server.get(keep, { bearer })).json<{ retrying?: number }>().retrying === 1, server)
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => uploads === 2, server)
  try {
    assert.equal((await server.post(keep, { on: false }, { bearer })).status, 200)
  } finally {
    resume()
  }
  await until(() => idle(server, bearer), server)
  assert.deepEqual(paths, ['/files/upload', '/v1/events', '/v1/ingest/finish', '/files/upload'])
})

test('a pending model retry still requires permission for the same owner, Memory and version', () => {
  const me = { sub: 'me', email: 'me@example.com' }
  const w = world({ scans: [scan('a')], memoryKeep: said({ by: me }) })
  const version = scansDue(w, facts())[0]!.version
  noteSent(w, pushed(version, { leftOut: ['glb'], retryFiles: true }))
  const restored = JSON.parse(JSON.stringify(w))
  assert.deepEqual(ids(restored), ['a'])
  assert.deepEqual(ids(restored, facts({ accounts: true, owner: () => ({ owner: { ...me, sub: 'them' } }) })), [])
  assert.deepEqual(ids(restored, facts({ accounts: true, owner: () => 'unknown' })), [])
  assert.deepEqual(ids(restored, facts({ to: 'elsewhere' })), [])
  assert.deepEqual(ids({ ...restored, memoryKeep: undefined }), [])
  noteSent(restored, pushed(version, { leftOut: ['glb'] }))
  assert.deepEqual(ids(restored), [])
  assert.deepEqual(ids(restored, facts({ made: () => ['.sog 8 1'] })), ['a'])
})

test('a scan counts as sent only as it is now and with its 3D files, and a person can send it again', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  memory.state.noFiles = true
  const owners = { '1800000000000_a': null, '1800000000001_b': null }
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, (dirs) => files(dirs, owners))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  const counts = async () => {
    const { on, again, sent, incomplete } = (await server.get(keep, { bearer })).json<Record<string, unknown>>()
    return { on, again, sent, incomplete }
  }
  /** Each of the `events` arrived and is counted. */
  const ended = async (events: number) => until(async () => {
    const { sent, incomplete = 0 } = await counts()
    return memory.got.length === events && await idle(server, bearer) && Number(sent) + Number(incomplete) === 2
  }, server)
  await server.post(keep, YES, { bearer })
  await ended(2)
  // Memory took both events and neither 3D model.
  assert.deepEqual(await counts(), { on: true, again: null, sent: 0, incomplete: 2 })

  memory.state.noFiles = false
  // Another ordinary job must not try the permanently rejected model.
  assert.deepEqual((await server.post(keep, YES, { bearer })).json(), { on: true, queued: 0 })
  assert.equal(memory.state.uploads, 2)
  const { scans } = (await server.get('/worlds/project-place', { bearer })).json<WorldProject>()
  for (const { scanId } of scans) assert.equal((await server.post(jobs, { type: 'memory-push', scanId }, { bearer })).status, 202)
  await ended(4)
  // A push by hand is counted a moment after its job ends.
  await until(async () => (await counts()).incomplete === 0, server)
  assert.deepEqual(await counts(), { on: true, again: null, sent: 2, incomplete: 0 })
  // Under the source_id it had, Memory would have dropped the event and its model.
  assert.deepEqual(memory.state.events.map((event) => event.payload.glb_file_id), [null, null, 'file', 'file'])

  // A change made after it was sent.
  const { scanId } = scans[0]!
  const patch = await server.post('/worlds/project-place/patches', { scope: 'object', scanId, targetId: `${scanId}/chair`, label: 'armchair' }, { bearer })
  assert.equal(patch.status, 200, patch.text)
  assert.deepEqual(await counts(), { on: true, again: null, sent: 1, incomplete: 0 })

  // Another Memory is connected. A Hub gives it the same address and another key. The yes was for the first one.
  const stored = await fs.readFile(`${server.worldsDir}/project-place.json`, 'utf8')
  const moved = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'another' }, async (dirs) => {
    await files(dirs, owners)
    await fs.writeFile(`${dirs.worldsDir}/project-place.json`, stored)
  })
  t.after(() => moved.stop())
  const { on, again } = (await moved.get(keep, { bearer })).json<Record<string, unknown>>()
  assert.deepEqual({ on, again }, { on: false, again: JSON.parse(stored).memoryKeep.at })
  assert.deepEqual((await moved.post(keep, YES, { bearer })).json(), { on: true, queued: 2 })
  await until(() => memory.got.length === 6, moved)
})

test('a walk that went before its solve made its 3D file is due again once it has one', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }, (dirs) => files(dirs, {}))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  await server.post(keep, YES, { bearer })
  const { sessionId } = (await server.post('/sessions', {}, { bearer })).json<{ sessionId: string }>()
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(64)], { type: 'image/jpeg' }), 'kf-00001.jpg')
  form.append('meta', JSON.stringify({ index: 1, timestamp: 3000 }))
  await server.request('POST', `/sessions/${sessionId}/keyframes`, { bearer, body: form })
  assert.equal((await server.post(`/sessions/${sessionId}/finalize`, { registerScan: true, projectId: 'place' }, { bearer })).status, 200)
  // Too short a walk to solve, so it starts no work that would send it.
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  const glbs = () => memory.state.events.map((event) => event.payload.glb_file_id)
  await until(async () => glbs().length === 1 && await idle(server, bearer), server)
  // What a solve does (_runColmapPosesJob): it writes the walk's own file, and its job ends.
  await fs.writeFile(`${server.scansDir}/${sessionId}.glb`, new Uint8Array(2048))
  await server.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => glbs().length === 2, server)
  assert.deepEqual(glbs(), [null, 'file'])
})

test('a yes for one account\'s scans ends when sign-in is turned off, and can be said again', async (t) => {
  const memory = await memoryServer()
  t.after(() => memory.close())
  const env = { CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'fixture' }
  const owners = { '1800000000000_mine': TEST_EMAIL, '1800000000001_theirs': 'other@example.com' }
  const first = await startServer({ ...SIGN_IN_ON, ...env }, (dirs) => files(dirs, owners))
  const session = await companionSession()
  let stored = ''
  try {
    assert.deepEqual((await first.post(keep, YES, { bearer: session })).json(), { on: true, queued: 1 })
    await until(async () => await sentCount(first, session) === 1, first)
    stored = await fs.readFile(`${first.worldsDir}/project-place.json`, 'utf8')
  } finally {
    await first.stop()
  }
  // The same settings with sign-in off. A session from before is still valid.
  const second = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ENABLED: '0', ...env }, async (dirs) => {
    await files(dirs, owners)
    await fs.writeFile(`${dirs.worldsDir}/project-place.json`, stored)
  })
  t.after(() => second.stop())
  const bearer = (await builtWorldTokens(second, 'project-place')).editor!
  await second.post(jobs, { type: 'thing-correspondence' }, { bearer })
  await until(() => idle(second, bearer), second)
  assert.equal(memory.got.length, 1)
  assert.equal((await second.get(keep, { bearer })).json<{ on: boolean }>().on, false)
  assert.equal((await second.post(keep, YES, { bearer: session, token: bearer })).status, 200)
  await until(() => memory.got.length === 2, second)
})

test('with no Memory connected it says how to connect one, and stays off', async (t) => {
  const server = await startServer({}, (dirs) => files(dirs, { '1800000000000_a': null }))
  t.after(() => server.stop())
  const bearer = (await builtWorldTokens(server, 'project-place')).editor!
  const reply = await server.post(keep, YES, { bearer })
  assert.equal(reply.status, 503)
  assert.match(reply.text, /Connect it from the Hub/)
  assert.equal((await server.get(keep, { bearer })).json<{ on: boolean }>().on, false)
})
