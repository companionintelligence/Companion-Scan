/**
 * Wave 14, ticket 0003 (scanner-ui), F-15 and FN-003: the offline upload queue a native shell runs in its page,
 * because the apps have no service worker (src/page-upload-queue.ts).
 *
 * It is the worker's queue run by the page: the same SM-056 answer, the same records, ids, kinds and bounds. The
 * queue is driven here against an in-memory store and a fake network, and its constants are held equal to the
 * literals public/sw.js keeps (the worker is a classic script and cannot import them), read from the script the
 * way tests/unit/node/sw_offline_queue.test.ts reads it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-14-scanner-ui-page-queue.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { NO_QUEUE_HEADER, QUEUED_OFFLINE_HEADER, isQueuedOffline } from '../../../src/shared/offline-queue.ts'
import { OFFLINE_QUEUE_DB_NAME } from '../../../src/shared/storage-keys.ts'
import {
  HELD_SUFFIX,
  STALLED_SUFFIX,
  MAX_FLUSH_ATTEMPTS,
  MAX_HELD_AGE_MS,
  MAX_QUEUE_AGE_MS,
  MAX_QUEUE_ITEMS,
  QUEUE_KIND_NAMES,
  QUEUE_KIND_PREFIXES,
  QUEUE_STORE,
  RETRIABLE_FLUSH_STATUSES,
  SIGN_IN_STATUSES,
  answerOverdueUploads,
  createPageUploadQueue,
  describeQueueKinds,
  dropQueuedFrames,
  isReferencePhotoUpload,
  isStalledQueueId,
  overdueQueueIds,
  pageQueues,
  queueKindOfId,
  type QueueNotice,
  type QueueStore,
  type QueuedRequest,
} from '../../../src/page-upload-queue.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const SERVER = 'https://scan.example.test'

// ── The worker's literals ────────────────────────────────────────────────────────────────────────

const sw = vm.createContext({ self: { addEventListener() {} }, Request, Response, URL, Headers })
vm.runInContext(read('public/sw.js'), sw, { filename: 'public/sw.js' })
const fromWorker = <T>(expression: string) => JSON.parse(JSON.stringify(vm.runInContext(expression, sw))) as T

test('the page queue keeps the worker\'s bounds', () => {
  assert.equal(MAX_QUEUE_ITEMS, fromWorker<number>('MAX_QUEUE_ITEMS'))
  assert.equal(MAX_QUEUE_AGE_MS, fromWorker<number>('MAX_QUEUE_AGE_MS'))
  assert.equal(MAX_FLUSH_ATTEMPTS, fromWorker<number>('MAX_FLUSH_ATTEMPTS'))
  assert.deepEqual([...RETRIABLE_FLUSH_STATUSES], fromWorker<number[]>('RETRIABLE_FLUSH_STATUSES'))
  assert.deepEqual([...SIGN_IN_STATUSES], fromWorker<number[]>('SIGN_IN_STATUSES'))
  assert.equal(MAX_HELD_AGE_MS, fromWorker<number>('MAX_HELD_AGE_MS'))
  assert.equal(HELD_SUFFIX, fromWorker<string>('HELD_SUFFIX'))
  assert.equal(STALLED_SUFFIX, fromWorker<string>('STALLED_SUFFIX'))
})

test('the page queue names kinds as the worker does', () => {
  assert.deepEqual(QUEUE_KIND_PREFIXES.map((pair) => [...pair]), fromWorker<string[][]>('QUEUE_KIND_PREFIXES'))
  assert.deepEqual(JSON.parse(JSON.stringify(QUEUE_KIND_NAMES)), fromWorker<Record<string, string[]>>('QUEUE_KIND_NAMES'))
})

test('the page queue writes the worker\'s database and store', () => {
  assert.equal(fromWorker<string>('QUEUE_DB'), OFFLINE_QUEUE_DB_NAME)
  assert.equal(fromWorker<string>('QUEUE_STORE'), QUEUE_STORE)
})

test('the worker says what kind of write it queued (FN-011)', () => {
  assert.match(read('public/sw.js'), /type: 'offline-queued',\n\s+queueId,\n\s+url: request\.url,\n\s+method: request\.method,\n\s+kind: queueKindOfPath\(new URL\(request\.url\)\.pathname\),/)
})

// ── What is queued ───────────────────────────────────────────────────────────────────────────────

test('only the three writes whose callers read a queued answer are queued', () => {
  const none = new Headers()
  assert.equal(pageQueues('POST', '/upload-scan', none), true)
  assert.equal(pageQueues('POST', '/upload-summary', none), true)
  assert.equal(pageQueues('POST', '/sessions/s-1/finalize', none), true)
  assert.equal(pageQueues('post', '/upload-scan', none), true, 'method case does not matter')
  for (const [method, path, why] of [
    ['POST', '/projects', 'a Place create must be refused offline, and a shell cannot send the no-queue header'],
    ['PUT', '/projects/p-1', 'a Place change or frame'],
    ['POST', '/sessions', 'opening a keyframe session'],
    ['POST', '/sessions/s-1/keyframes', 'a camera frame: consent withdrawal reaches only the worker\'s queue'],
    ['POST', '/process-scan', 'its answer is waited for'],
    ['POST', '/ingest-video', 'too large for a count-bounded queue'],
    ['GET', '/upload-scan', 'a read'],
    ['POST', '/upload-scanner', 'another route'],
  ] as const) assert.equal(pageQueues(method, path, none), false, `${method} ${path}: ${why}`)
  assert.equal(pageQueues('POST', '/upload-scan', new Headers({ [NO_QUEUE_HEADER]: '1' })), false, 'the no-queue header is honoured')
})

// ── The queue, against a fake network and store ──────────────────────────────────────────────────

function memoryStore(): QueueStore & { rows: Map<string, QueuedRequest> } {
  const rows = new Map<string, QueuedRequest>()
  return {
    rows,
    keys: async () => [...rows.keys()],
    getAll: async () => [...rows.values()],
    put: async (record) => { rows.set(record.id, structuredClone(record)) },
    delete: async (id) => { rows.delete(id) },
  }
}

interface Rig {
  store: ReturnType<typeof memoryStore>
  notices: QueueNotice[]
  sent: Array<{ url: string, method: string, headers: Headers, body: string }>
  /** What the network does with the next request: answer a status, with `body` when the test sets one, or fail to connect. */
  network: { mode: 'down' | number, body?: string | null }
  clock: { now: number }
  queue: ReturnType<typeof createPageUploadQueue>
}

function rig(): Rig {
  const store = memoryStore()
  const notices: QueueNotice[] = []
  const sent: Rig['sent'] = []
  const network: Rig['network'] = { mode: 'down' }
  const clock = { now: 1_700_000_000_000 }
  let n = 0
  const queue = createPageUploadQueue({
    store,
    notify: (notice) => notices.push(notice),
    now: () => clock.now,
    random: () => `r${++n}`,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      sent.push({ url: request.url, method: request.method, headers: request.headers, body: await request.text() })
      if (network.mode === 'down') throw new TypeError('Failed to fetch')
      return new Response(network.body === undefined ? JSON.stringify({ filename: 'scan.glb' }) : network.body, { status: network.mode })
    },
  })
  return { store, notices, sent, network, clock, queue }
}

const upload = (r: Rig, body = 'glb-bytes', extra: Record<string, string> = {}) => r.queue.fetch(`${SERVER}/upload-scan`, {
  method: 'POST',
  body,
  headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer secret-token', ...extra },
})

test('offline, a queueable write is stored and answered with the worker\'s 202', async () => {
  const r = rig()
  const response = await upload(r)
  assert.equal(response.status, 202)
  assert.equal(response.headers.get(QUEUED_OFFLINE_HEADER), '1')
  assert.equal(isQueuedOffline(response), true, 'a caller reads it as not delivered, as it reads the worker\'s')
  const body = await response.json() as { ok: boolean, queuedOffline: boolean, queueId: string }
  assert.equal(body.ok, false)
  assert.equal(body.queuedOffline, true)
  const row = r.store.rows.get(body.queueId)
  assert.ok(row, 'stored under the id it answered with')
  assert.match(row.id, /^\d+-scan-r1$/, 'the worker\'s id format, with the kind')
  assert.equal(row.url, `${SERVER}/upload-scan`)
  assert.equal(new TextDecoder().decode(row.body), 'glb-bytes')
  assert.equal(row.attempts, 0)
  assert.deepEqual(r.notices, [{ type: 'offline-queued', queueId: row.id, url: `${SERVER}/upload-scan`, method: 'POST', kind: 'scan' }])
})

test('the token is never stored: the shell\'s fetch wrapper adds the current one to the replay', async () => {
  const r = rig()
  await upload(r)
  const [row] = [...r.store.rows.values()]
  assert.ok(row)
  assert.ok(!row.headers.some(([name]) => name.toLowerCase() === 'authorization'), 'no Authorization header in IndexedDB')
  assert.ok(row.headers.some(([name, value]) => name === 'content-type' && value === 'application/octet-stream'), 'other headers are kept')
})

test('a write that is not queued passes through untouched, and fails as it would have', async () => {
  const r = rig()
  await assert.rejects(r.queue.fetch(`${SERVER}/projects`, { method: 'POST', body: '{}' }), TypeError)
  await assert.rejects(r.queue.fetch(`${SERVER}/upload-scan`, { method: 'POST', body: 'x', headers: { [NO_QUEUE_HEADER]: '1' } }), TypeError)
  assert.equal(r.store.rows.size, 0)
  assert.deepEqual(r.notices, [])
})

test('online, a queueable write is simply sent', async () => {
  const r = rig()
  r.network.mode = 200
  const response = await upload(r)
  assert.equal(response.status, 200)
  assert.equal(isQueuedOffline(response), false)
  assert.equal(r.store.rows.size, 0)
})

test('a cancel is not a failure to send: an aborted write is not queued', async () => {
  const store = memoryStore()
  const queue = createPageUploadQueue({
    store,
    notify: () => {},
    fetch: async () => { throw new DOMException('The operation was aborted.', 'AbortError') },
  })
  await assert.rejects(queue.fetch(`${SERVER}/upload-summary`, { method: 'POST', body: 'x' }), { name: 'AbortError' })
  assert.equal(store.rows.size, 0)
})

test('a caller\'s timeout is a failure to send, and is queued', async () => {
  const store = memoryStore()
  const queue = createPageUploadQueue({
    store,
    notify: () => {},
    fetch: async () => { throw new DOMException('The operation timed out.', 'TimeoutError') },
  })
  const response = await queue.fetch(`${SERVER}/sessions/s-1/finalize`, { method: 'POST', body: '{}' })
  assert.equal(response.status, 202)
  assert.equal([...store.rows.keys()][0]?.split('-')[1], 'session')
})

test('a write the store refuses answers 507 with no queued header, and says so', async () => {
  const notices: QueueNotice[] = []
  const queue = createPageUploadQueue({
    store: { keys: async () => [], getAll: async () => [], put: async () => { throw new Error('QuotaExceededError') }, delete: async () => {} },
    notify: (notice) => notices.push(notice),
    fetch: async () => { throw new TypeError('Failed to fetch') },
  })
  const response = await queue.fetch(`${SERVER}/upload-scan`, { method: 'POST', body: 'x' })
  assert.equal(response.status, 507)
  assert.equal(isQueuedOffline(response), false, 'the caller reads the failure it is')
  assert.equal(notices[0]?.type, 'offline-queue-failed')
})

// ── The replay ───────────────────────────────────────────────────────────────────────────────────

test('a flush sends what is queued, oldest first, and deletes what the server took', async () => {
  const r = rig()
  await upload(r, 'first')
  r.clock.now += 1
  await r.queue.fetch(`${SERVER}/upload-summary`, { method: 'POST', body: 'second' })
  r.sent.length = 0
  r.notices.length = 0
  r.network.mode = 200
  await r.queue.flush()
  assert.deepEqual(r.sent.map((s) => s.body), ['first', 'second'])
  assert.equal(r.store.rows.size, 0)
  assert.deepEqual(r.notices.map((n) => n.type), ['offline-flushed', 'offline-flushed'])
  assert.ok(!r.sent[0]!.headers.has('authorization'), 'the replay carries no stored token')
})

test('a network failure during a flush ends the pass and counts nothing', async () => {
  const r = rig()
  await upload(r, 'a')
  r.clock.now += 1
  await upload(r, 'b')
  r.sent.length = 0
  await r.queue.flush()
  assert.equal(r.sent.length, 1, 'the pass stops at the first one that cannot be sent')
  assert.deepEqual([...r.store.rows.values()].map((row) => row.attempts), [0, 0])
})

test('a retriable status keeps the body and counts an attempt; the fifth sets it aside, kept, and asks the person', async () => {
  const r = rig()
  await upload(r)
  r.network.mode = 503
  for (let i = 1; i < MAX_FLUSH_ATTEMPTS; i++) {
    await r.queue.flush()
    assert.equal([...r.store.rows.values()][0]?.attempts, i)
    assert.equal([...r.store.rows.values()][0]?.lastError, '503')
  }
  r.notices.length = 0
  await r.queue.flush()
  const [row] = [...r.store.rows.values()]
  assert.ok(row, 'it is not deleted')
  assert.ok(isStalledQueueId(row.id), 'it is set aside')
  assert.equal(new TextDecoder().decode(row.body), 'glb-bytes', 'with its body')
  assert.ok(!r.notices.some((n) => n.type === 'offline-gave-up'), 'nothing says it was given up on')
  assert.deepEqual(r.notices.map((n) => n.type), ['offline-overdue'])
  assert.deepEqual([(r.notices[0] as { count: number }).count, (r.notices[0] as { what: string }).what], [1, '1 scan upload'])
  r.sent.length = 0
  r.network.mode = 200
  await r.queue.flush()
  assert.equal(r.sent.length, 0, 'not sent again by itself')
  for (const status of [401, 403, 408, 429]) {
    const again = rig()
    await upload(again)
    again.network.mode = status
    await again.queue.flush()
    assert.equal(again.store.rows.size, 1, `${status} keeps the body`)
  }
})

test('a permanent refusal drops the body under its own notice, not as a delivery', async () => {
  const r = rig()
  await upload(r)
  r.notices.length = 0
  r.network.mode = 413
  await r.queue.flush()
  assert.equal(r.store.rows.size, 0)
  assert.equal(r.notices[0]?.type, 'offline-rejected')
  assert.match((r.notices[0] as { message: string }).message, /too large/)
})

test('a proxy\'s 404 or 405 while the Scan app restarts keeps every write, and the server gets them once it is up', async () => {
  for (const [status, body] of [[404, '404 page not found\n'], [404, null], [404, '<h1>Not Found</h1>'], [405, 'Method Not Allowed']] as const) {
    const r = rig()
    await r.queue.fetch(`${SERVER}/sessions/s-1/finalize`, { method: 'POST', body: '{"glbFilename":"a.glb"}' })
    r.clock.now += 1
    await upload(r, 'scan')
    r.notices.length = 0
    r.network.mode = status
    r.network.body = body
    await r.queue.flush()
    assert.deepEqual([...r.store.rows.values()].map((row) => [new TextDecoder().decode(row.body), row.attempts, row.lastError]),
      [['{"glbFilename":"a.glb"}', 1, `${status}`], ['scan', 1, `${status}`]], `${status} ${body}: counted as a 502 is, and kept`)
    assert.deepEqual(r.notices.filter((n) => n.type === 'offline-rejected'), [], 'nobody is told that the server refused them')
    r.network.mode = 200
    r.network.body = undefined
    await r.queue.flush()
    assert.equal(r.store.rows.size, 0, `${status} ${body}: sent once the app is up`)
  }
})

test('the server\'s own 404 is still final: the write goes, and the person is told', async () => {
  const r = rig()
  await r.queue.fetch(`${SERVER}/sessions/s-1/finalize`, { method: 'POST', body: '{}' })
  r.notices.length = 0
  r.network.mode = 404
  r.network.body = JSON.stringify({ error: 'Session not found' })
  await r.queue.flush()
  assert.equal(r.store.rows.size, 0)
  assert.deepEqual(r.notices.map((n) => n.type), ['offline-rejected'])
})

test('one flush at a time: a flush asked for during a pass waits for it', async () => {
  const r = rig()
  await upload(r)
  r.sent.length = 0
  r.network.mode = 200
  await Promise.all([r.queue.flush(), r.queue.flush()])
  assert.equal(r.sent.length, 1, 'the request is replayed once')
})

// ── The bounds ───────────────────────────────────────────────────────────────────────────────────

test('over the item cap, the oldest are dropped first, and the notice names them by kind', async () => {
  const r = rig()
  for (let i = 0; i <= MAX_QUEUE_ITEMS; i++) {
    r.clock.now += 1
    await upload(r, `scan-${i}`)
  }
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS, 'one write past the cap made room for itself')
  const dropped = r.notices.filter((n) => n.type === 'offline-dropped')
  assert.equal(dropped.length, 1)
  assert.equal((dropped[0] as { message: string }).message, 'Dropped 1 scan upload — the offline queue is full.')
  const first = r.notices.find((n) => n.type === 'offline-queued') as { queueId: string }
  assert.deepEqual((dropped[0] as { ids: string[] }).ids, [first.queueId], 'and by the id its 202 gave')
  const bodies = [...r.store.rows.values()].map((row) => new TextDecoder().decode(row.body))
  assert.ok(!bodies.includes('scan-0'), 'the oldest went')
})

test('a write older than a day is not dropped when the next one is queued: it is kept, and the person is asked', async () => {
  const r = rig()
  await upload(r, 'old')
  r.clock.now += MAX_QUEUE_AGE_MS + 1
  await upload(r, 'new')
  assert.deepEqual([...r.store.rows.values()].map((row) => new TextDecoder().decode(row.body)).sort(), ['new', 'old'])
  assert.equal(r.notices.some((n) => n.type === 'offline-dropped'), false)
  const ask = r.notices.find((n) => n.type === 'offline-overdue') as { count: number, what: string, ids: string[] }
  assert.deepEqual([ask.count, ask.what], [1, '1 scan upload'])
  assert.deepEqual(ask.ids, ['1700000000000-scan-r1'])
})

test('an overdue scan upload is not dropped to make room either: the new write is refused', async () => {
  const r = rig()
  for (let i = 0; i < MAX_QUEUE_ITEMS; i++) {
    r.clock.now += 1
    await upload(r, `scan-${i}`)
  }
  r.clock.now += MAX_QUEUE_AGE_MS + MAX_QUEUE_ITEMS + 1
  r.notices.length = 0
  const reply = await upload(r, 'one-too-many')
  assert.equal(reply.status, 507)
  assert.equal(r.store.rows.size, MAX_QUEUE_ITEMS)
  assert.equal(r.notices.some((n) => n.type === 'offline-dropped'), false)
  assert.match((r.notices.find((n) => n.type === 'offline-queue-failed') as { message: string }).message, /none is deleted until you say so/)
})

test('only the person\'s answer deletes what the queue asked about; "revive" lets a stalled one be sent again, and nothing else', async () => {
  const r = rig()
  await upload(r, 'a')
  r.clock.now += 1
  await upload(r, 'b')
  r.network.mode = 503
  for (let i = 0; i < MAX_FLUSH_ATTEMPTS; i++) await r.queue.flush()
  const stalled = [...r.store.rows.keys()]
  assert.ok(stalled.every(isStalledQueueId), 'both are set aside')

  // "Keep waiting" and "Send now": the first is revived, the id loses its suffix and the tries start again.
  assert.equal(await answerOverdueUploads(r.store, [stalled[0]!], 'revive'), 1)
  assert.deepEqual([...r.store.rows.values()].map((row) => [isStalledQueueId(row.id), row.attempts]).sort(), [[false, 0], [true, 5]])
  // A record that is not stalled is left as it is, and one that has gone is skipped.
  assert.equal(await answerOverdueUploads(r.store, [stalled[0]!.slice(0, -'_stalled'.length), 'gone-stalled'], 'revive'), 0)
  r.network.mode = 200
  r.sent.length = 0
  await r.queue.flush()
  assert.deepEqual(r.sent.map((s) => s.body), ['a'], 'the revived one goes, the one still set aside waits')

  assert.equal(await answerOverdueUploads(r.store, [stalled[1]!], 'delete'), 1)
  assert.equal(r.store.rows.size, 0)
})

test('what waited is said again once the page is asked, even when the page starts offline, and not when nothing waits', async () => {
  const r = rig()
  await r.queue.reportOverdue()
  assert.deepEqual(r.notices, [], 'nothing waits, and nothing was said before')
  await upload(r, 'old')
  r.clock.now += MAX_QUEUE_AGE_MS + 1
  r.notices.length = 0
  await r.queue.reportOverdue()
  assert.deepEqual(r.notices.map((n) => n.type), ['offline-overdue'])
  r.store.rows.clear()
  await r.queue.reportOverdue()
  assert.equal((r.notices[1] as { count: number }).count, 0, 'withdrawn once it has gone')
  await r.queue.reportOverdue()
  assert.equal(r.notices.length, 2, 'and not said again')
})

test('the page and the worker read the same ids as overdue', () => {
  const now = 1_700_000_000_000
  const ids = [
    `${now - 1000}-scan-a`, `${now - MAX_QUEUE_AGE_MS - 1}-scan-b`, `${now - MAX_QUEUE_AGE_MS + 1}-scan-c`,
    `${now - MAX_QUEUE_AGE_MS - 1}-scan-d${HELD_SUFFIX}`, `${now - MAX_HELD_AGE_MS - 1}-scan-e${HELD_SUFFIX}`,
    `${now - 1000}-scan-f${STALLED_SUFFIX}`, `${now - 5}-place-g${STALLED_SUFFIX}`, 'not-an-id', `${now - MAX_QUEUE_AGE_MS - 1}-h`,
  ]
  const fromPage = overdueQueueIds(ids, now)
  const fromSw = vm.runInContext(`overdueQueueIds(${JSON.stringify(ids)}, ${now})`, sw) as string[]
  assert.deepEqual([...fromSw], fromPage)
  assert.deepEqual(fromPage, [
    `${now - MAX_HELD_AGE_MS - 1}-scan-e${HELD_SUFFIX}`, `${now - MAX_QUEUE_AGE_MS - 1}-h`, `${now - MAX_QUEUE_AGE_MS - 1}-scan-b`,
    `${now - 1000}-scan-f${STALLED_SUFFIX}`, `${now - 5}-place-g${STALLED_SUFFIX}`,
  ].sort(), 'a day for a plain one, 30 days for a held one, and a stalled one at any age')
})

test('kinds read from ids and named in a notice as the worker names them', () => {
  assert.equal(queueKindOfId('1700000000000-scan-abc'), 'scan')
  assert.equal(queueKindOfId('1700000000000-abc'), 'other', 'an id from before kinds were recorded')
  assert.equal(queueKindOfId('1700000000000-nonsense-abc'), 'other')
  assert.equal(describeQueueKinds(['1-scan-a', '2-scan-b', '3-summary-c']), '2 scan uploads and 1 scan summary')
})

// ── The install ──────────────────────────────────────────────────────────────────────────────────

test('source shape: the scanner runs it only where no worker can (a native shell, a build without the PWA, or a worker that cannot register), and flushes only as the writer', () => {
  const main = read('src/main.ts')
  const runs = main.indexOf('const runQueueHere = () => installPageUploadQueue({ flush: !readOnlyScanner, notify: showQueueNotice })')
  const pwa = main.indexOf('registerPWA({ flushQueue: !readOnlyScanner, withoutWorker: runQueueHere })')
  const native = main.indexOf('if (isNativeShell() || import.meta.env.VITE_DISABLE_PWA) runQueueHere()')
  assert.ok(runs > 0 && pwa > runs && native > pwa)
  assert.equal(main.split('installPageUploadQueue(').length, 2, 'installed in one place')
})

test('a Place\'s reference photo is never queued by the page, and one an earlier build queued is deleted unsent, by a flush or by the launch cleanup', async () => {
  const none = new Headers()
  assert.equal(pageQueues('POST', '/projects/p-1/frames/f-1/reference-photos', none), false)
  assert.equal(isReferencePhotoUpload({ method: 'POST', url: `${SERVER}/projects/p-1/frames/f-1/reference-photos` }), true)
  assert.equal(isReferencePhotoUpload({ method: 'POST', url: `${SERVER}/projects/p-1/reference-photos` }), true)
  assert.equal(isReferencePhotoUpload({ method: 'PUT', url: `${SERVER}/projects/p-1/reference-photos` }), false)
  assert.equal(isReferencePhotoUpload({ method: 'POST', url: `${SERVER}/projects/p-1/reference-photos-note` }), false)

  const row = (id: string, path: string, body: string): QueuedRequest => ({ id, url: `${SERVER}${path}`, method: 'POST', headers: [], body: new TextEncoder().encode(body).buffer as ArrayBuffer, createdAt: 0, attempts: 0 })
  const r = rig()
  r.store.rows.set('1700000000000-place-a', row('1700000000000-place-a', '/projects/p-1/reference-photos', 'jpeg'))
  r.store.rows.set('1700000000001-scan-b', row('1700000000001-scan-b', '/upload-scan', 'scan'))
  r.network.mode = 200
  await r.queue.flush()
  assert.deepEqual(r.sent.map((s) => s.body), ['scan'], 'the photo was not sent')
  assert.equal(r.store.rows.size, 0)

  const again = rig()
  again.store.rows.set('1700000000000-place-a', row('1700000000000-place-a', '/projects/p-1/frames/f-1/reference-photos', 'jpeg'))
  again.store.rows.set('1700000000002-session-c', row('1700000000002-session-c', '/sessions/s-1/keyframes', 'frame'))
  again.store.rows.set('1700000000003-place-d', { ...row('1700000000003-place-d', '/projects/p-1', 'rename'), method: 'PUT' })
  let asked = 0
  assert.equal(await dropQueuedFrames(again.store, async () => { asked++ }), 1, 'only the camera frame is counted')
  assert.deepEqual([...again.store.rows.keys()], ['1700000000003-place-d'], 'the photo and the frame go, and a Place change stays')
  assert.equal(asked, 1)
})
