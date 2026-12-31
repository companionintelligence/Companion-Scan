/**
 * Whose photos a phone sends. What waits of a walk begun with no network stays with the account the walk was taken for
 * (src/capture/held-frames.ts), as its scan does (src/capture/scan-outbox.ts): it is not sent, claimed or deleted while
 * somebody else is signed in. Against the real server with sign-in on, because it is the server that gives a walk to
 * whoever opens it, and then refuses that walk's scan to everybody else.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/held_frames_account.test.ts
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { HeldFrames, type HeldRecord, type HeldStore, type HeldSummary } from '../../../src/capture/held-frames.ts'
import { createScanOutbox, UPLOAD_KEY_HEADER, type ScanBody, type ScanOutboxRecord, type ScanOutboxStore } from '../../../src/capture/scan-outbox.ts'
import { destinationGuard, placeOwnerHeaders, type ScanDestination } from '../../../src/shared/scan-destination.ts'
import { newServerSessionId } from '../../../src/shared/session-id.ts'
import { queueNoticeLines } from '../../../src/ui/queue-notice.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, type RunningServer } from '../server/server_core_harness.ts'

const ANNA = TEST_EMAIL
const BEN = 'ben@example.com'

let server: RunningServer
before(async () => { server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${ANNA},${BEN}` }) })
after(() => server?.stop())

/** The rows of one phone, which stay when somebody else signs in on it. */
function heldStore() {
  const rows = new Map<string, HeldRecord>()
  const store: HeldStore = {
    put: async (record) => { rows.set(record.id, record) },
    get: async (id) => rows.get(id),
    keys: async () => [...rows.keys()],
    delete: async (id) => { rows.delete(id) },
  }
  return { rows, store }
}

function outboxStore(): ScanOutboxStore {
  const rows = new Map<string, ScanOutboxRecord>()
  const bodies = new Map<string, ScanBody>()
  return {
    list: async () => [...rows.values()].map((row) => structuredClone(row)),
    add: async (row, body) => { rows.set(row.localId, structuredClone(row)); bodies.set(row.localId, structuredClone(body)) },
    body: async (id) => bodies.get(id) ?? null,
    put: async (row) => { rows.set(row.localId, structuredClone(row)) },
    dropBody: async (id) => { bodies.delete(id) },
    remove: async (id) => { rows.delete(id); bodies.delete(id) },
  }
}

/** The smallest file the server takes as a scan. */
function emptyGlb(): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 }).padEnd(76))
  const glb = new Uint8Array(20 + json.length)
  const view = new DataView(glb.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, glb.length, true)
  view.setUint32(12, json.length, true)
  view.setUint32(16, 0x4e4f534a, true)
  glb.set(json, 20)
  return glb
}

/** One phone with a native sign-in: its waiting photos, its waiting scans, and whoever is signed in on it. */
function phone() {
  const base = `http://127.0.0.1:${server.port}`
  const state = { bearer: null as string | null, online: true, consent: 'granted' as 'granted' | 'withdrawn', run: 'run-1' }
  const requests: string[] = []
  const send = (path: string, init: RequestInit = {}): Promise<Response> => {
    if (!state.online) return Promise.reject(new TypeError('Failed to fetch'))
    if (init.method === 'POST') requests.push(path)
    return fetch(new URL(path, base), { ...init, headers: { ...init.headers as Record<string, string>, ...(state.bearer ? { Authorization: `Bearer ${state.bearer}` } : {}) } })
  }
  const guard = destinationGuard({
    origin: () => base,
    ready: async () => {},
    session: () => { const token = state.bearer; return { signed: token !== null, current: () => token === state.bearer } },
    read: (path) => send(path),
  })
  const { rows, store } = heldStore()
  const summaries: HeldSummary[] = []
  const said: string[] = []
  let walk = Promise.resolve<ScanDestination | null>(null)
  const held = new HeldFrames({
    store,
    consent: () => state.consent,
    server: () => base,
    run: async () => state.run,
    url: (path) => path,
    fetch: send,
    account: { walk: () => walk, now: guard.prime, last: guard.capture },
    onChange: (summary) => {
      summaries.push(summary)
      const status = queueNoticeLines({ type: 'frames-held', ...summary })?.status
      if (status) said.push(status)
    },
  })
  const outbox = createScanOutbox({
    store: outboxStore(),
    verifyDestination: guard.verify,
    pendingDestination: guard.pending,
    destinationCurrent: guard.current,
    send: (body, filename, uploadKey, _progress, target) => {
      const form = new FormData()
      form.append('file', new Blob([body.glb as Uint8Array<ArrayBuffer>]), filename)
      form.append('metadata', body.metadata)
      return send('/upload-scan', { method: 'POST', headers: { ...placeOwnerHeaders(target), [UPLOAD_KEY_HEADER]: uploadKey }, body: form })
    },
    addRoom: async () => { throw new Error('no room in this test') },
    online: () => state.online,
    serverAnswers: async () => state.online,
    server: () => base,
    now: () => Date.now(),
    random: () => 0.5,
    notify: () => {},
    synced: () => {},
  })
  return {
    held, outbox, rows, state, requests, summaries, said, guard,
    signIn: async (email: string | null) => {
      state.bearer = email === null ? null : await companionSession(email)
      state.online = true
      await guard.prime()
    },
    /** Three photos, the close and the scan of a walk, with no server in reach unless `opened` names its session. */
    async takeWalk(opened?: string): Promise<string> {
      const sessionId = opened ?? newServerSessionId()
      state.online = false
      walk = guard.start()
      const to = await held.serverNow()
      for (let index = 0; index < 3; index++) {
        const image = new Blob([new Uint8Array(600).fill(index + 1)], { type: 'image/jpeg' })
        assert.equal(await held.holdFrame({ sessionId, index, image, meta: { index }, why: 'offline', server: to, ...(opened ? {} : { unopened: true }) }), 'held')
      }
      assert.equal(await held.holdFinalize(sessionId, { glbFilename: 'room.glb', pointCount: 1 }, to), true)
      const metadata = JSON.stringify({ scanName: 'room', sessionId, detectionCount: 0 })
      await outbox.capture({
        filename: 'room.glb', destination: await walk, sessionId, scanKey: null, autoSaved: false, objectIds: [],
        body: { glb: emptyGlb(), metadata, roomPlan: null, crops: [] },
      })
      return sessionId
    },
    /** What a sign-in, or the network, sets off. */
    async tryAll(): Promise<void> {
      state.online = true
      await held.send()
      await outbox.flush('retry')
    },
  }
}

/** The walk as the server has it: whose it is, how many photos it holds and whether it is closed. Null when it has none. */
async function walkOnServer(sessionId: string) {
  const reply = await server.get(`/sessions/${sessionId}`, { bearer: await companionSession(ANNA) })
  if (reply.status === 404) return null
  const record = reply.json<{ owner?: { sub: string }, keyframeIndices: number[], glbFilename?: string }>()
  return { owner: record.owner?.sub, photos: record.keyframeIndices.length, closedFor: record.glbFilename }
}

test('photos, close and scan of a walk begun offline wait for the account that took them, whoever signs in meanwhile', async () => {
  const shared = phone()
  await shared.signIn(ANNA)
  const id = await shared.takeWalk()
  assert.equal(shared.rows.size, 4)

  // Anna signs out and Ben signs in, on the same phone and server, with the app still open.
  await shared.signIn(null)
  await shared.signIn(BEN)
  await shared.tryAll()
  const underBen = { walk: await walkOnServer(id), sent: shared.requests.filter((path) => path !== '/upload-scan').length, waiting: shared.rows.size, shown: shared.summaries.at(-1)?.count }
  // Ben has what waits on this phone deleted, and turns photos off.
  const deleted = await shared.held.clear()
  underBen.waiting = shared.rows.size

  // Anna is back. Her walk is sent now, and only now, and the server takes her scan of it.
  await shared.signIn(null)
  await shared.signIn(ANNA)
  await shared.tryAll()
  const [scan] = await shared.outbox.list()
  assert.deepEqual(
    { underBen, deleted, walk: await walkOnServer(id), scan: scan?.state, waiting: shared.rows.size },
    {
      underBen: { walk: null, sent: 0, waiting: 4, shown: 0 },
      deleted: 0,
      walk: { owner: `sub-${ANNA}`, photos: 3, closedFor: 'room.glb' },
      scan: 'synced',
      waiting: 0,
    },
  )
})

test('photos kept with no account named go only for the account the server has their walk under', async () => {
  const shared = phone()
  await shared.signIn(ANNA)
  // As an earlier build kept them: the server opened the walk, and the rows say nothing of whose it is.
  const id = (await server.post('/sessions', {}, { bearer: shared.state.bearer! })).json<{ sessionId: string }>().sessionId
  await shared.takeWalk(id)
  for (const record of [...shared.rows.values()]) {
    shared.rows.delete(record.id)
    const unnamed = record.id.split('|').slice(0, 5).join('|')
    shared.rows.set(unnamed, { ...record, id: unnamed })
  }
  await shared.signIn(BEN)
  await shared.held.send()
  assert.deepEqual([shared.requests, shared.rows.size], [[], 4])
  await shared.signIn(ANNA)
  await shared.held.send()
  assert.deepEqual([await walkOnServer(id), shared.rows.size], [{ owner: `sub-${ANNA}`, photos: 3, closedFor: 'room.glb' }, 0])
})

test('a walk whose account nobody could check is sent for nobody, and the person is told so', async () => {
  const shared = phone()
  // The app is opened with no network: there is a sign-in on the phone, and no server to ask whose it is.
  shared.state.bearer = await companionSession(ANNA)
  const id = await shared.takeWalk()
  for (const key of shared.rows.keys()) assert.equal(key.split('|').slice(4).join('|'), `http://127.0.0.1:${server.port}|?`, 'which an earlier build takes for another server, and does not send to this one')
  const told = 'Camera frames kept on this device\n• Original account unknown, so they might not be sent'
  assert.deepEqual(shared.said, [told], 'from the first photo, and not again with each')
  await shared.held.send()
  assert.deepEqual(shared.said, [told], 'nor each minute without a network')
  await shared.signIn(null)
  await shared.held.send()
  assert.deepEqual([shared.said, shared.summaries.at(-1)?.why], [[told], 'account'], 'nor is a sign-in asked for, which would not send them')
  for (const account of [BEN, ANNA]) {
    await shared.signIn(account)
    await shared.tryAll()
    assert.deepEqual([await walkOnServer(id), shared.requests, shared.rows.size], [null, [], 4], account)
  }
  assert.equal(shared.summaries.at(-1)?.why, 'account')
  // The app is opened again, which deletes the photos. The close of a walk that nobody has goes with them.
  shared.state.run = 'run-2'
  await shared.held.send()
  assert.deepEqual([shared.requests, shared.rows.size], [[], 0])
})

test('turning photos off deletes what is one\'s own to delete, and what is another account\'s is neither deleted nor sent', async () => {
  const shared = phone()
  await shared.signIn(ANNA)
  const annas = await shared.takeWalk()
  await shared.signIn(BEN)
  const bens = await shared.takeWalk()
  assert.equal(shared.rows.size, 8)
  shared.state.online = true
  assert.equal(await shared.held.waitingCount(), 3, 'the question counts what the answer deletes')
  shared.state.consent = 'withdrawn'
  assert.equal(await shared.held.clear(), 3)
  const photosOf = (id: string): number => [...shared.rows.keys()].filter((key) => key.includes(`|frame|${id}.`)).length
  assert.deepEqual([photosOf(annas), photosOf(bens)], [3, 0])

  // The no counts for this phone, so nothing of hers goes while it stands, and all of it does once she says yes again.
  await shared.signIn(ANNA)
  await shared.held.send()
  assert.deepEqual([await walkOnServer(annas), photosOf(annas)], [null, 3])
  shared.state.consent = 'granted'
  await shared.held.send()
  assert.deepEqual(await walkOnServer(annas), { owner: `sub-${ANNA}`, photos: 3, closedFor: 'room.glb' })
})

test('with nobody signed in, whoever holds the phone can delete what waits on it', async () => {
  const shared = phone()
  await shared.signIn(ANNA)
  await shared.takeWalk()
  await shared.signIn(null)
  assert.equal(await shared.held.waitingCount(), 3)
  assert.equal(await shared.held.clear(), 3)
})

test('photos asked to be deleted are not sent while the server is asked who is signed in', async () => {
  const shared = phone()
  await shared.signIn(ANNA)
  const id = await shared.takeWalk()
  shared.state.online = true
  const clearing = shared.held.clear()
  await shared.held.send()
  assert.equal(await clearing, 3)
  assert.deepEqual(shared.requests.filter((path) => path.endsWith('/keyframes')), [])
  await shared.held.send()
  assert.equal((await walkOnServer(id))?.photos ?? 0, 0)
})
